import type { ChatId } from '@taucad/project-core/chat-id';
import type { ChatName } from '@taucad/project-core/stored-chat-id';
import { filesystemSourceIdentity } from '@taucad/ui-core/services/filesystem-source-identity';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import type { PartialDeep } from 'type-fest';
import type { Chat } from '@taucad/chat';
import { useProjectManager } from '#hooks/use-project-manager.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import { isUnownedChatObservation } from '@taucad/ui-core/lib/chat-observation-guard';
import { hostChatIdOf } from '#services/agent-chat-id.js';
import type { ChatWorkingCopy, CreatedChat } from '@taucad/project-library/types/chat-storage.types';
import { chatQueryKeyOf, chatWorkingCopyOf } from '@taucad/project-library/types/project-library.types';
import type { ChatHistoricalUsage, ChatSessionStore } from '#services/chat-session-store.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

/** Keep an observation slot until its host read settles, without holding every project log open. */
const waitForUsageProjection = async ({
  store,
  chatId,
  projectId,
  signal,
}: {
  store: ChatSessionStore;
  chatId: ChatId;
  projectId: WorkingCopyId;
  signal: AbortSignal;
}): Promise<boolean> =>
  new Promise((resolve) => {
    let unsubscribe = (): void => undefined;
    const finish = (ready: boolean): void => {
      clearTimeout(usageWaitTimeout);
      unsubscribe();
      signal.removeEventListener('abort', check);
      resolve(ready);
    };
    const check = (): void => {
      /* This working copy's chat (project identity W8). */
      const attachment = store.getAttachmentStatus({ routeKey: projectId, chatId });
      if (signal.aborted || attachment === 'refused' || attachment === 'lost') {
        finish(false);
      } else if (store.historicalUsageReady(chatId, projectId)) {
        finish(true);
      }
    };
    const usageWaitTimeout = setTimeout(() => {
      finish(false);
    }, 15_000);
    unsubscribe = store.subscribeProjection(chatId, check);
    signal.addEventListener('abort', check, { once: true });
    check();
  });

/**
 * Stop the session of a chat being deleted. A chat stored under an id the chat id kind refuses never had one, and is
 * removed from its record alone (branded ids ID2: listed and deletable).
 */
const removeChatSession = async (
  store: ChatSessionStore,
  routeKey: WorkingCopyId,
  storedChatId: string,
): Promise<void> => {
  const chatId = hostChatIdOf(storedChatId);
  if (chatId !== undefined) {
    await store.removeChat(routeKey, chatId);
  }
};

/** Projected host-log usage, computed only for views that request it. */
export function useProjectChatUsage(
  resourceId: WorkingCopyId,
  chatIds: readonly ChatId[],
  enabled = true,
): ReadonlyMap<string, ChatHistoricalUsage> {
  const store = useChatSessionStore();
  const [usage, setUsage] = useState<ReadonlyMap<string, ChatHistoricalUsage>>(() => new Map());

  useEffect(() => {
    if (!enabled || !resourceId) {
      return;
    }
    let stopped = false;
    const controller = new AbortController();
    let active = 0;
    const activeIds = new Set<ChatId>();
    const readingIds = new Set<ChatId>();
    const dirtyIds = new Set<ChatId>();
    const pending = new Set<ChatId>();
    const retries = new Map<ChatId, ReturnType<typeof setTimeout>>();
    async function load(chatId: ChatId): Promise<void> {
      let release = (): void => undefined;
      let complete = false;
      try {
        release = store.observe(chatId, resourceId);
        const ready = await waitForUsageProjection({ store, chatId, projectId: resourceId, signal: controller.signal });
        if (controller.signal.aborted || !ready) {
          return;
        }
        readingIds.add(chatId);
        const summary = await store.getHistoricalUsage({ routeKey: resourceId, chatId });
        if (!stopped && !dirtyIds.has(chatId)) {
          complete = true;
          setUsage((previous) => {
            if (previous.get(chatId) === summary) {
              return previous;
            }
            return new Map(previous).set(chatId, summary);
          });
        }
      } catch (error) {
        console.warn('[Chat] historical usage could not be read', chatId, error);
      } finally {
        readingIds.delete(chatId);
        release();
        active--;
        activeIds.delete(chatId);
        if (!stopped) {
          if (dirtyIds.delete(chatId)) {
            pending.add(chatId);
          }
          pump();
          if (!complete && !pending.has(chatId) && !activeIds.has(chatId)) {
            const retry = setTimeout(() => {
              retries.delete(chatId);
              enqueue(chatId);
            }, 1000);
            retries.set(chatId, retry);
          }
        }
      }
    }
    function pump(): void {
      while (active < 4 && pending.size > 0) {
        const chatId = pending.values().next().value!;
        pending.delete(chatId);
        active++;
        activeIds.add(chatId);
        void load(chatId);
      }
    }
    const enqueue = (chatId: ChatId): void => {
      const retry = retries.get(chatId);
      if (retry !== undefined) {
        clearTimeout(retry);
        retries.delete(chatId);
      }
      if (activeIds.has(chatId)) {
        if (readingIds.has(chatId)) {
          dirtyIds.add(chatId);
        }
        return;
      }
      pending.add(chatId);
      pump();
    };
    const unsubscribers = chatIds.map((chatId) =>
      store.subscribeProjection(chatId, () => {
        enqueue(chatId);
      }),
    );
    for (const chatId of chatIds) {
      if (!isUnownedChatObservation(chatId)) {
        enqueue(chatId);
      }
    }
    return () => {
      stopped = true;
      controller.abort();
      for (const retry of retries.values()) {
        clearTimeout(retry);
      }
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
    };
  }, [chatIds, enabled, resourceId, store]);

  return usage;
}

/**
 * The chats of one working copy, and the writes on them. Every chat call names that copy, never a chat id alone
 * (project identity blueprint, audit row 24).
 *
 * @param project - The working copy: a listed row's keys, or a project route's key.
 * @param options - Archived chats too, and whether to list at all.
 * @returns The chats and their writes.
 */
// oxlint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- let types be inferred
export function useChats(
  project: WorkingCopyId | ChatWorkingCopy,
  options?: { includeDeleted?: boolean; enabled?: boolean },
) {
  const resourceId = chatQueryKeyOf(project);
  const queryClient = useQueryClient();
  const includeDeleted = options?.includeDeleted ?? false;
  const {
    getChatsForResource,
    getMetadataObservationError,
    refreshFilesystemObservations,
    getChat: getChatInManager,
    createChat: createChatInManager,
    updateChat: updateChatInManager,
    applyGeneratedChatName: applyGeneratedChatNameInManager,
    patchChat: patchChatInManager,
    softDeleteChat: softDeleteChatInManager,
    deleteChat: deleteChatInManager,
    purgeChat: purgeChatInManager,
    isLoading: isWorkerLoading,
  } = useProjectManager();
  const chatSessions = useChatSessionStore();

  const {
    data: chats = [],
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['chats', resourceId, filesystemSourceIdentity(getChatsForResource), { includeDeleted }],
    async queryFn({ signal }) {
      const records = await getChatsForResource(chatWorkingCopyOf(project).workingCopyId, { includeDeleted });
      signal.throwIfAborted();
      return records;
    },
    enabled: options?.enabled !== false && !isWorkerLoading && Boolean(resourceId),
  });

  const createChat = useCallback(
    async (
      chatData: Omit<Chat, 'id' | 'resourceId' | 'createdAt' | 'updatedAt' | 'recencyAt'>,
    ): Promise<CreatedChat> => {
      const { workingCopyId, projectId } = chatWorkingCopyOf(project);
      const newChat = await createChatInManager(workingCopyId, projectId, chatData);
      void queryClient.invalidateQueries({ queryKey: ['chats', resourceId] });
      void queryClient.invalidateQueries({ queryKey: ['all-chats'] });
      return newChat;
    },
    [createChatInManager, project, resourceId, queryClient],
  );

  const updateChat = useCallback(
    async (chatId: ChatName, update: PartialDeep<Chat>): Promise<Chat | undefined> => {
      const updatedChat = await updateChatInManager(chatWorkingCopyOf(project).workingCopyId, chatId, update);
      if (updatedChat) {
        void queryClient.invalidateQueries({ queryKey: ['chats', resourceId] });
        void queryClient.invalidateQueries({ queryKey: ['all-chats'] });
        void queryClient.invalidateQueries({ queryKey: ['chat', chatId] });
      }
      return updatedChat;
    },
    [updateChatInManager, project, resourceId, queryClient],
  );

  const deleteChat = useCallback(
    async (chatId: ChatName): Promise<void> => {
      // A live composer must stop writing before its record is removed, or it writes the record back (D11).
      await removeChatSession(chatSessions, chatWorkingCopyOf(project).workingCopyId, chatId);
      await deleteChatInManager(chatWorkingCopyOf(project).workingCopyId, chatId);
      void queryClient.invalidateQueries({ queryKey: ['chats', resourceId] });
      void queryClient.invalidateQueries({ queryKey: ['all-chats'] });
      void queryClient.invalidateQueries({ queryKey: ['chat', chatId] });
    },
    [chatSessions, deleteChatInManager, project, resourceId, queryClient],
  );

  const purgeChat = useCallback(
    async (chatId: ChatName): Promise<void> => {
      await removeChatSession(chatSessions, chatWorkingCopyOf(project).workingCopyId, chatId);
      await purgeChatInManager(chatWorkingCopyOf(project).workingCopyId, chatId);
      void queryClient.invalidateQueries({ queryKey: ['chats', resourceId] });
      void queryClient.invalidateQueries({ queryKey: ['all-chats'] });
      void queryClient.invalidateQueries({ queryKey: ['chat', chatId] });
    },
    [chatSessions, purgeChatInManager, project, resourceId, queryClient],
  );

  const updateChatName = useCallback(
    async (chatId: ChatName, name: string): Promise<Chat | undefined> => {
      const updatedChat = await patchChatInManager(chatWorkingCopyOf(project).workingCopyId, chatId, 'name', name);
      if (updatedChat) {
        void queryClient.invalidateQueries({ queryKey: ['chats', resourceId] });
        void queryClient.invalidateQueries({ queryKey: ['all-chats'] });
        void queryClient.invalidateQueries({ queryKey: ['chat', chatId] });
      }
      return updatedChat;
    },
    [patchChatInManager, project, resourceId, queryClient],
  );

  const applyGeneratedChatName = useCallback(
    async (chatId: ChatId, name: string): Promise<Chat | undefined> => {
      const updatedChat = await applyGeneratedChatNameInManager(chatWorkingCopyOf(project).workingCopyId, chatId, name);
      if (updatedChat) {
        void queryClient.invalidateQueries({ queryKey: ['chats', resourceId] });
        void queryClient.invalidateQueries({ queryKey: ['all-chats'] });
        void queryClient.invalidateQueries({ queryKey: ['chat', chatId] });
      }
      return updatedChat;
    },
    [applyGeneratedChatNameInManager, project, resourceId, queryClient],
  );

  const patchChat = useCallback(
    async <K extends keyof Chat>(chatId: ChatName, key: K, value: Chat[K]): Promise<Chat | undefined> => {
      const updatedChat = await patchChatInManager(chatWorkingCopyOf(project).workingCopyId, chatId, key, value);
      if (updatedChat) {
        void queryClient.invalidateQueries({ queryKey: ['chats', resourceId] });
        void queryClient.invalidateQueries({ queryKey: ['all-chats'] });
        void queryClient.invalidateQueries({ queryKey: ['chat', chatId] });
      }
      return updatedChat;
    },
    [patchChatInManager, project, resourceId, queryClient],
  );

  const restoreChat = useCallback(
    async (chatId: ChatName): Promise<Chat | undefined> => patchChat(chatId, 'deletedAt', undefined),
    [patchChat],
  );

  const softDeleteChat = useCallback(
    async (chatId: ChatName): Promise<Chat | undefined> => {
      await removeChatSession(chatSessions, chatWorkingCopyOf(project).workingCopyId, chatId);
      const updatedChat = await softDeleteChatInManager(chatWorkingCopyOf(project).workingCopyId, chatId);
      void queryClient.invalidateQueries({ queryKey: ['chats', resourceId] });
      void queryClient.invalidateQueries({ queryKey: ['all-chats'] });
      void queryClient.invalidateQueries({ queryKey: ['chat', chatId] });
      return updatedChat;
    },
    [chatSessions, softDeleteChatInManager, project, resourceId, queryClient],
  );

  const getChat = useCallback(
    async (chatId: ChatName): Promise<Chat | undefined> =>
      getChatInManager(chatWorkingCopyOf(project).workingCopyId, chatId),
    [getChatInManager, project],
  );

  return {
    chats,
    isLoading,
    error: getMetadataObservationError(resourceId) ?? (error instanceof Error ? error.message : undefined),
    retry: async (): ReturnType<typeof refetch> => {
      refreshFilesystemObservations();
      return refetch();
    },
    getChat,
    createChat,
    updateChat,
    patchChat,
    applyGeneratedChatName,
    softDeleteChat,
    deleteChat,
    purgeChat,
    restoreChat,
    updateChatName,
  };
}
