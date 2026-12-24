/**
 * The Tau agent's permission mode on desktop (blueprint D19, D25, W9): one chat's mode and the Settings default, read
 * from and written to the services host through {@link desktopPermissions}. The host's answer is the only state; a
 * failed write leaves the last answer showing and reads the host again.
 *
 * R12: a read is retried and goes stale, so one early failure (a folder whose trust had not settled, a host still
 * starting) never pins a mode for the session; a read that still fails says so through `unavailable` rather than
 * showing Ask as if it were the setting; and a new chat's seed is retried, then reported, never dropped in silence.
 */

import { useSyncExternalStore } from 'react';
import { Topic } from '@taucad/events';
import type { ChatId } from '@taucad/project-core/chat-id';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from '@taucad/ui/components/sonner';

import { desktopPermissions } from '@taucad/files-ui/filesystem/desktop-permissions';
import type { PermissionChat, PermissionMode } from '@taucad/files-ui/filesystem/desktop-permissions';
import { desktopWorkspaceRoot } from '#lib/agent-host-placement.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

const permissionKeys = {
  all: ['permission-mode'] as const,
  chat: (projectId: WorkingCopyId | '', chatId: string) => ['permission-mode', 'chat', projectId, chatId] as const,
  default: ['permission-mode', 'default'] as const,
};

/** How long an answer stands before a mount or a refocus reads the host again: another window may have changed it. */
const permissionModeStaleMilliseconds = 5000;
/** Reads and seeds try this many times in all before they report a failure. */
const permissionAttempts = 3;
/** The wait before the next attempt grows by this much each time. */
const permissionRetryMilliseconds = 250;

const retryDelay = (attempt: number): number => permissionRetryMilliseconds * (attempt + 1);

/** Shared by both reads: retried, and stale soon enough that another window's change is read back. */
const permissionQueryOptions = {
  staleTime: permissionModeStaleMilliseconds,
  retry: permissionAttempts - 1,
  retryDelay,
} as const;

/* A seed settles outside React; a mounted chat whose mode it changed reads it again. */
const chatSeeded = new Topic<void>({ name: 'PermissionMode.chatSeeded' });
/* How many seeds have landed per chat: a mounted chat keys its read on it, so a seed's landing starts a fresh read. */
const seedCounts = new Map<string, number>();
const seedKeyOf = (projectId: WorkingCopyId | '', chatId: string): string => `${projectId}\n${chatId}`;
const subscribeSeeds = (listener: () => void): (() => void) => chatSeeded.subscribe(listener);

/** The store's identity for a chat: the project's folder on this computer, never its `tau.json` id. */
const chatOf = async (projectId: WorkingCopyId, chatId: ChatId): Promise<PermissionChat> => ({
  projectRoot: await desktopWorkspaceRoot(projectId),
  chatId,
});

/** @public */
export type PermissionModeState = Readonly<{
  /** Undefined while loading, where the selector does not apply, and when the host could not answer. */
  mode: PermissionMode | undefined;
  /** The host could not answer after its retries (an untrusted folder, a host that is down): show that, not Ask. */
  isUnavailable: boolean;
  /** Ask the host again. */
  retry: () => void;
  /** Bypass needs `confirmed` (RQ2). Resolves with the mode in force after the write. */
  setMode: (mode: PermissionMode, confirmed: boolean) => Promise<PermissionMode>;
  isSaving: boolean;
}>;

/**
 * One chat's permission mode. Only a desktop chat on a project stored on this computer has one.
 *
 * @public
 * @param projectId - The chat's project.
 * @param chatId - The chat.
 * @returns The mode and its setter.
 */
export function useChatPermissionMode(
  projectId: WorkingCopyId | undefined,
  chatId: ChatId | undefined,
): PermissionModeState {
  const bridge = desktopPermissions();
  const queryClient = useQueryClient();
  const enabled = bridge !== undefined && projectId !== undefined && chatId !== undefined;
  const key = permissionKeys.chat(projectId ?? '', chatId ?? '');
  const seeds = useSyncExternalStore(
    subscribeSeeds,
    () => seedCounts.get(seedKeyOf(projectId ?? '', chatId ?? '')) ?? 0,
    () => 0,
  );
  const { data, isError, refetch } = useQuery({
    queryKey: [...key, seeds],
    enabled,
    queryFn: async () => bridge!.chatMode(await chatOf(projectId!, chatId!)),
    ...permissionQueryOptions,
  });
  /*
   * The chat a save is for travels with it, fixed when the save is asked for: a save that runs after the composer has
   * moved to another chat still writes, and caches, the chat it was asked for.
   */
  const { mutateAsync, isPending } = useMutation({
    mutationFn: async ({
      mode,
      confirmed,
      target,
    }: {
      mode: PermissionMode;
      confirmed: boolean;
      target: Readonly<{ projectId: WorkingCopyId; chatId: ChatId }> | undefined;
    }) => {
      if (bridge === undefined || target === undefined) {
        throw new Error('This chat has no permission mode.');
      }
      return bridge.setChatMode(await chatOf(target.projectId, target.chatId), mode, confirmed);
    },
    onSuccess: (mode, { target }) => {
      if (target !== undefined) {
        queryClient.setQueryData(
          [
            ...permissionKeys.chat(target.projectId, target.chatId),
            seedCounts.get(seedKeyOf(target.projectId, target.chatId)) ?? 0,
          ],
          mode,
        );
      }
    },
    /* A failed write reads the host again, so the control shows what is stored, not what was last guessed. */
    onError: (_error, { target }) => {
      if (target !== undefined) {
        void queryClient.invalidateQueries({ queryKey: permissionKeys.chat(target.projectId, target.chatId) });
      }
    },
  });
  const target = enabled ? { projectId, chatId } : undefined;
  return {
    mode: enabled ? data : undefined,
    isUnavailable: enabled && isError && data === undefined,
    retry: () => {
      void refetch();
    },
    setMode: async (mode, confirmed) => mutateAsync({ mode, confirmed, target }),
    isSaving: isPending,
  };
}

/**
 * The Settings default new chats copy. Undefined off desktop.
 *
 * @public
 * @returns The default and its setter.
 */
export function useDefaultPermissionMode(): PermissionModeState {
  const bridge = desktopPermissions();
  const queryClient = useQueryClient();
  const { data, isError, refetch } = useQuery({
    queryKey: permissionKeys.default,
    enabled: bridge !== undefined,
    queryFn: async () => bridge!.defaultMode(),
    ...permissionQueryOptions,
  });
  const { mutateAsync, isPending } = useMutation({
    mutationFn: async ({ mode, confirmed }: { mode: PermissionMode; confirmed: boolean }) => {
      if (bridge === undefined) {
        throw new Error('This build has no permission default.');
      }
      return bridge.setDefaultMode(mode, confirmed);
    },
    onSuccess: (mode) => {
      queryClient.setQueryData(permissionKeys.default, mode);
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: permissionKeys.default });
    },
  });
  return {
    mode: bridge === undefined ? undefined : data,
    isUnavailable: bridge !== undefined && isError && data === undefined,
    retry: () => {
      void refetch();
    },
    setMode: async (mode, confirmed) => mutateAsync({ mode, confirmed }),
    isSaving: isPending,
  };
}

/**
 * Copy the Settings default into a chat just created on this computer (R12). The host is asked up to three times, since
 * a folder admitted a moment ago can still be settling; a seed that still fails is reported, because the chat then
 * reads Ask whatever the default says. A project not stored on this computer has no permission mode and is skipped.
 *
 * @public
 * @param projectId - The new chat's project.
 * @param chatId - The new chat.
 * @returns The chat's mode, or `undefined` when the seed was skipped or failed.
 */
export const seedChatPermission = async (
  projectId: WorkingCopyId,
  chatId: ChatId,
): Promise<PermissionMode | undefined> => {
  const bridge = desktopPermissions();
  if (bridge === undefined) {
    return undefined;
  }
  let chat: PermissionChat;
  try {
    chat = await chatOf(projectId, chatId);
  } catch {
    /* Not stored on disk: the Tau agent's permission mode does not apply. */
    return undefined;
  }
  for (let attempt = 0; attempt < permissionAttempts; attempt += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one attempt at a time, each after the last failed.
      const mode = await bridge.seedChat(chat);
      const seedKey = seedKeyOf(projectId, chatId);
      seedCounts.set(seedKey, (seedCounts.get(seedKey) ?? 0) + 1);
      chatSeeded.emit(undefined);
      return mode;
    } catch {
      if (attempt < permissionAttempts - 1) {
        // oxlint-disable-next-line no-await-in-loop -- the wait between attempts.
        await new Promise((resolve) => {
          setTimeout(resolve, retryDelay(attempt));
        });
      }
    }
  }
  toast.warning('Tau could not apply your default permissions to this chat', {
    description: 'It asks before each widening. Change it from the chat’s Permission menu.',
  });
  return undefined;
};

/**
 * Drop a deleted chat's entry, so it never outlives the chat. Best effort, like the seed.
 *
 * @public
 * @param projectId - The chat's project.
 * @param chatId - The deleted chat.
 * @returns Once the host answered or the removal was skipped.
 */
export const removeChatPermission = async (projectId: WorkingCopyId, chatId: ChatId): Promise<void> => {
  const bridge = desktopPermissions();
  if (bridge === undefined) {
    return;
  }
  try {
    await bridge.removeChat(await chatOf(projectId, chatId));
  } catch {
    /* The project is gone or the host is down. Chat ids are never reused, so a stale entry is never read again. */
  }
};
