import { hostChatIdOf } from '#services/agent-chat-id.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';
import { useSelector } from '@xstate/react';
import type { Chat as ChatEntity, MyUIMessage } from '@taucad/chat';
import type { ChatRecord } from '@taucad/chat/schemas';
import { useProjectChatUsage } from '#hooks/use-chats.js';
import { useChatRecords } from '#hooks/use-chat-records.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import { useModels } from '#hooks/use-models.js';
import type { ResolvedModel } from '#hooks/use-models.js';
import { useProject } from '#hooks/use-project.js';
import { chatStatusLabel, selectSessionChatStatus } from '#hooks/use-sidebar-status.js';
import type { ChatSidebarStatus } from '#hooks/use-sidebar-status.js';
import type { ChatSidebarState } from '@taucad/chat-ui/types/chat-sidebar.types';
import type { ChatHistoricalUsage, ChatKey, ChatSession, ChatSessionStore } from '#services/chat-session-store.js';
import { getChatRecencyAt } from '@taucad/chat-ui/utils/chat-recency.utils';
import type { CreditOperationId } from '@taucad/project-core/credit-operation-id';

export type AgentProjectionState = 'waiting' | 'running' | 'error' | 'idle';

/**
 * Durable fields that do not currently belong to the Chat row. A future
 * server-backed projection can supply these without changing the Agents pane
 * or moving execution ownership out of {@link ChatSessionStore}.
 */
export type AgentProjectionMetadata = {
  readonly workspace?: string;
  readonly branch?: string;
};

/** Serializable, read-only view model rendered by the Agents workbench pane. */
export type AgentProjection = {
  readonly chatId: ChatId;
  readonly name: string;
  readonly state: AgentProjectionState;
  readonly focused: boolean;
  readonly lastActivityAt: number;
  readonly model: {
    readonly id: string;
    readonly name: string;
    readonly family: ResolvedModel['family'];
    readonly provider: string;
  };
  readonly workspace: string;
  /** The checkout's line; `undefined` until a turn has landed on one, never a guessed `main` (I6). */
  readonly branch: string | undefined;
  readonly pendingApprovalCount: number;
  /**
   * Funded Tau operations this chat's turns were charged through.
   *
   * The projection stays serializable and price-free: the pane reads each
   * operation's authoritative receipt, so no local catalog multiplication can
   * reach a user-facing amount (B4 R2).
   */
  readonly operationIds: readonly CreditOperationId[];
  readonly unread: boolean;
  readonly detail?: string;
};

export type UseAgentProjectionsOptions = {
  readonly workspaceLabel?: string;
  readonly metadataByChatId?: Readonly<Record<string, AgentProjectionMetadata>>;
  readonly enabled?: boolean;
};

export type AgentProjectionsView = {
  readonly agents: readonly AgentProjection[];
  readonly isLoading: boolean;
  readonly error?: string;
  readonly retry: () => Promise<unknown>;
};

type AgentProjectionInput = {
  readonly chat: ChatEntity | ChatRecord;
  /** The chat's id as the agent host takes it; a chat stored under an id the kind refuses has no projection. */
  readonly chatId: ChatId;
  readonly history?: ChatHistoricalUsage;
  readonly session?: ChatSession;
  /**
   * What the chat is doing, through the sidebar's one selector (turn reduction TD4), for a chat with a session; its
   * `unread` is the store's answer (PV-S8). Absent for a listed chat without one, which reads `idle`, as built.
   */
  readonly status?: ChatSidebarStatus;
  readonly focusedChatId?: ChatId;
  readonly defaultModel: ResolvedModel;
  readonly resolveModel: (id: string) => ResolvedModel;
  readonly defaultWorkspace: string;
  readonly metadata?: AgentProjectionMetadata;
};

const emptyMetadataByChatId: Readonly<Record<string, AgentProjectionMetadata>> = {};

/**
 * The pane's four-state vocabulary, folded from the sidebar's one selector (D32, turn reduction TD4).
 *
 * There is no second derivation (R12): `selectProjectedChatStatus` is the one
 * thing that says what a chat is doing, this only coarsens its ten states into
 * the four this pane's rail draws, and the row's detail is the sidebar's own
 * sentence so both surfaces say the same words.
 *
 * Ponytail: a chat with no session is `idle`, full stop. A project session
 * owns a session for every one of its open chats, so the only rows without one
 * are in a project that is not live — and a closed project has no agent
 * running. A refusal with no run reads `error` once the log is read, as the
 * chat's card shows it (TD4 rule 3).
 */
const paneState: Readonly<Record<ChatSidebarState, AgentProjectionState>> = {
  idle: 'idle',
  queued: 'running',
  working: 'running',
  tool: 'running',
  approval: 'waiting',
  question: 'waiting',
  reconnecting: 'waiting',
  done: 'idle',
  failed: 'error',
  stopped: 'idle',
};

/**
 * What a chat with a session is doing, through the sidebar's one selector (turn reduction TD4): its log as last read,
 * the page's own turn and Stop, and its saved error. A listed chat without a session stays `idle`, as built.
 */
const chatStatusOf = (store: ChatSessionStore, chatId: ChatKey): ChatSidebarStatus | undefined =>
  selectSessionChatStatus(store, chatId);

const lastMessageActivityAt = (messages: readonly MyUIMessage[], fallback: number): number => {
  let lastActivityAt = fallback;
  for (const message of messages) {
    lastActivityAt = Math.max(lastActivityAt, message.metadata?.createdAt ?? fallback);
  }
  return lastActivityAt;
};

const usageOperationIds = (messages: readonly MyUIMessage[]): CreditOperationId[] => {
  const ids = new Set<CreditOperationId>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === 'data-usage' && part.data.operationId !== undefined) {
        ids.add(part.data.operationId);
      }
    }
  }
  return [...ids].sort();
};

/** Pure projection builder used by the hook and contract tests. */
export const buildAgentProjection = (input: AgentProjectionInput): AgentProjection => {
  const {
    chat,
    chatId,
    history,
    session,
    status,
    focusedChatId,
    defaultModel,
    resolveModel,
    defaultWorkspace,
    metadata,
  } = input;
  const messages = session?.messages ?? ('messages' in chat ? chat.messages : []);
  const persistedSnapshot = session?.persistenceActorRef.getSnapshot();
  const activeExecution = persistedSnapshot?.context.activeExecution ?? chat.activeExecution;
  const activeModelId = activeExecution?.kind === 'tau' ? activeExecution.model : defaultModel.id;
  const model = activeModelId === defaultModel.id ? defaultModel : resolveModel(activeModelId);
  const detail = status === undefined ? undefined : chatStatusLabel(status);
  const liveRun =
    status !== undefined && (paneState[status.state] === 'running' || paneState[status.state] === 'waiting');
  const liveMessages = history === undefined || liveRun ? messages : [];
  const liveOperationIds = usageOperationIds(liveMessages);

  return {
    chatId,
    name: chat.name,
    state: status === undefined ? 'idle' : paneState[status.state],
    focused: chatId === focusedChatId,
    lastActivityAt:
      history === undefined
        ? lastMessageActivityAt(messages, getChatRecencyAt(chat))
        : Math.max(history.lastActivityAt, chat.createdAt, lastMessageActivityAt(liveMessages, 0)),
    model: {
      id: model.id,
      name: model.name,
      family: model.family,
      provider: model.provider.name,
    },
    workspace: metadata?.workspace ?? defaultWorkspace,
    /* No chat has a branch of its own: turns attach to the chat's checkout and
     * never create one (A29, S11). The row shows the checkout's branch, which
     * the machine carries once a turn has landed on one. */
    branch: metadata?.branch ?? status?.branch,
    pendingApprovalCount: status?.pendingApprovalCount ?? 0,
    operationIds:
      history === undefined ? liveOperationIds : [...new Set([...history.operationIds, ...liveOperationIds])].sort(),
    /* The store's unread answer, from the chat's log and its read receipt (D9, PV-S8) — never a second answer (I26). */
    unread: chatId !== focusedChatId && status?.unread === true,
    ...(detail === undefined ? {} : { detail }),
  };
};

const statePriority: Readonly<Record<AgentProjectionState, number>> = {
  waiting: 0,
  running: 1,
  error: 2,
  idle: 3,
};

export const sortAgentProjections = (agents: readonly AgentProjection[]): AgentProjection[] =>
  [...agents].sort(
    (left, right) =>
      statePriority[left.state] - statePriority[right.state] ||
      Number(right.focused) - Number(left.focused) ||
      right.lastActivityAt - left.lastActivityAt ||
      left.chatId.localeCompare(right.chatId),
  );

/* This working copy's chat (project identity W8): a chat id another copy also holds is never read as that copy's. */
const chatOf = (routeKey: string, chatId: ChatId): ChatKey => ({ routeKey, chatId });

const liveProjectionSnapshot = (store: ChatSessionStore, routeKey: string, chatIds: readonly ChatId[]): string =>
  JSON.stringify(
    chatIds.map((chatId) => {
      const session = store.get(chatOf(routeKey, chatId));
      if (!session) {
        return [chatId, 'parked'];
      }
      const persistenceSnapshot = session.persistenceActorRef.getSnapshot();
      const tail = session.messages.at(-1);
      return [
        chatId,
        chatStatusOf(store, chatOf(routeKey, chatId)),
        persistenceSnapshot.context.activeExecution,
        tail?.id,
        tail?.metadata?.createdAt,
        tail === undefined ? [] : usageOperationIds([tail]),
      ];
    }),
  );

/**
 * Projects every durable project chat plus any live store-owned state. The
 * subscription is project-wide: background chat updates wake this pane even
 * when their React chat view is not mounted.
 */
export const useAgentProjections = (options?: UseAgentProjectionsOptions): AgentProjectionsView => {
  const { routeKey, editorRef } = useProject();
  const { chats, isLoading, error, retry } = useChatRecords(routeKey, { enabled: options?.enabled });
  const store = useChatSessionStore();
  const { selectedModel, resolveModel } = useModels();
  const focusedChatId = useSelector(editorRef, (state) => state.context.focusedChatId);
  /* The pane shows the chats an agent can run: one stored under an id the chat id kind refuses stays in the sidebar. */
  const agentChats = useMemo(
    () =>
      chats.flatMap((chat) => {
        const chatId = hostChatIdOf(chat.id);
        return chatId === undefined ? [] : [{ chat, chatId }];
      }),
    [chats],
  );
  const chatIds = useMemo(() => agentChats.map(({ chatId }) => chatId), [agentChats]);
  const usage = useProjectChatUsage(routeKey, chatIds, options?.enabled);
  const metadataByChatId = options?.metadataByChatId ?? emptyMetadataByChatId;
  const defaultWorkspace = options?.workspaceLabel ?? 'Current workspace';

  const subscribe = useCallback(
    (listener: () => void) => {
      let sessionCleanups: Array<() => void> = [];

      const bindSessions = (): void => {
        for (const cleanup of sessionCleanups) {
          cleanup();
        }
        sessionCleanups = [];
        for (const chatId of chatIds) {
          const session = store.get(chatOf(routeKey, chatId));
          if (!session) {
            continue;
          }
          const actorSubscription = session.persistenceActorRef.subscribe(listener);
          const stateSubscription = session.stateActorRef.subscribe(listener);
          const unsubscribeChat = store.subscribeChat(chatId, listener);
          /* TD4 rule 4, rule 1's ledger read and rule 3's retirement come from the chat's log. */
          const unsubscribeProjection = store.subscribeProjection(chatId, listener);
          sessionCleanups.push(() => {
            actorSubscription.unsubscribe();
            stateSubscription.unsubscribe();
            unsubscribeChat();
            unsubscribeProjection();
          });
        }
      };

      bindSessions();
      const unsubscribeMembership = store.subscribeMembership(() => {
        bindSessions();
        listener();
      });
      const unsubscribeUnread = store.subscribeUnread(listener);
      return () => {
        unsubscribeMembership();
        unsubscribeUnread();
        for (const cleanup of sessionCleanups) {
          cleanup();
        }
      };
    },
    [chatIds, routeKey, store],
  );

  /*
   * P66: the pane reads the value, never a key it then re-derives from.
   *
   * This used to be `useMemo(build, [..., liveSnapshot, ...])` over a JSON key
   * the callback never read — and React Compiler infers a memo's dependencies
   * from what the callback reads, so the key was dropped and the pane froze on
   * whatever the store said first. The projections are the snapshot now, held
   * stable while the store's settled key is unchanged; the closure is rebuilt
   * when React's own inputs move, which is the other half of the same bailout.
   */
  const build = useCallback(
    (): readonly AgentProjection[] =>
      sortAgentProjections(
        agentChats.map(({ chat, chatId }) =>
          buildAgentProjection({
            chat,
            chatId,
            history: usage.get(chatId),
            session: store.get(chatOf(routeKey, chatId)),
            status: chatStatusOf(store, chatOf(routeKey, chatId)),
            focusedChatId,
            defaultModel: selectedModel,
            resolveModel,
            defaultWorkspace,
            metadata: metadataByChatId[chat.id],
          }),
        ),
      ),
    [
      agentChats,
      defaultWorkspace,
      focusedChatId,
      metadataByChatId,
      routeKey,
      resolveModel,
      selectedModel,
      store,
      usage,
    ],
  );
  const cache = useRef<{ build: typeof build; key: string; value: readonly AgentProjection[] } | undefined>(undefined);
  const getSnapshot = useCallback(() => {
    /* Stable while the store's settled key and React's own inputs are
     * unchanged — `build`'s identity is the second half, and it moves exactly
     * when what it reads does. */
    const key = liveProjectionSnapshot(store, routeKey, chatIds);
    if (cache.current?.key !== key || cache.current.build !== build) {
      cache.current = { build, key, value: build() };
    }
    return cache.current.value;
  }, [build, chatIds, routeKey, store]);
  const agents = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  return { agents, isLoading, error, retry };
};
