/**
 * ChatSessionStore
 *
 * Vanilla, dual-lifetime store that owns the long-lived per-chat objects:
 * the chat's log projection and session actor, the `chatPersistenceMachine` actor, and the
 * `draftMachine` actor. React components subscribe but never own — every
 * lifetime survives subtree unmount/remount cycles, eliminating the class of
 * "headless component reuse" races that plagued the prior `<ChatInstance>`
 * design (load wipes in-flight messages, persist dropped while loading,
 * draft state leaking across chats, cross-chat persist mis-targeting).
 *
 * Lifetime ownership:
 * - `acquire(chatId, projectId)` / `release(chatId)` track React views only; the
 *   caller names the chat's project (PV-S4).
 * - An active run retains the session independently of a view, so navigation
 *   cannot release a run this session dispatched.
 * - A session is disposed only when its final view and active run are both
 *   released.
 *
 * Subscriptions:
 * - `subscribeMembership` wakes on first acquire / final release per chatId.
 * - `subscribeChat(chatId, listener)` wakes on the underlying `Chat`'s
 *   messages/status/error callbacks (mirrored via the `~register*Callback`
 *   APIs) — scoped per chatId so a token streaming into chat A never wakes
 *   subscribers bound to chat B.
 *
 * Dependencies are given at construction (A2): the app runtime passes the
 * project library's ports, and the record client and watch through the
 * library's file facade, which notifies when the root worker is replaced.
 * `setDependencies` swaps them at once.
 */

import type { ChatStatus } from 'ai';
import { desktopAgentHostId, agentHostIdSchema } from '@taucad/project-core/agent-host-id';
import { replaceEqualDeep } from '@tanstack/react-query';
import { Topic } from '@taucad/events';
import { ObservationService } from '@taucad/fs-client/observation-service';
import type { ObservationRead, ObservationWatch } from '@taucad/fs-client/observation-service';
import type { WatchEvent } from '@taucad/filesystem';
import { createActor, createAsyncLogic, waitFor } from 'xstate';
import type { Actor, ActorOptions, AnyActorLogic } from 'xstate';
import type { ChatError } from '@taucad/types';
import type { CadAgentExecution, Chat as ChatEntity, ChatStartupRequest, MyUIMessage } from '@taucad/chat';
import type { AgentHostId } from '@taucad/project-core/agent-host-id';
import { admitMessage, createToolPartAdmissionCache } from '@taucad/chat/schemas/tool-part-admission';
import type { ToolPartDemotion } from '@taucad/chat/schemas/tool-part-admission';
import type { ToolPartUnreadableContext } from '#lib/chat-part-reporting.js';
import { randomUuid } from '@taucad/utils/id';
import { idPrefix } from '@taucad/types/constants';
import { chatRecordsPath } from '@taucad/revisions';
import { getErrno } from '@taucad/utils/error';
import { sendHostCommand } from '#chat-clients/_internal/host-command.js';
import { releaseFirstTurnBackup } from '#lib/first-turn-backup-gate.js';
import type { CommandRefusal } from '#chat-clients/_internal/host-command.js';
import { isUnownedChatObservation } from '@taucad/ui-core/lib/chat-observation-guard';
import { isWorkerCodeLoadFailure } from '@taucad/ui-core/lib/worker-factory';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import type { MachineActors } from '@taucad/ui-core/lib/xstate.lib';
import { fromSafeAsync, waitUnlessGone } from '@taucad/ui-core/lib/xstate.lib';
import { daemonPlacementOf } from '#lib/agent-host-placement.js';
import { chatReadReporter } from '#lib/chat-read-reporting.js';
import { settleQueuedSend } from '#lib/queued-send-outcome.js';
import type { QueuedSendOutcome } from '#lib/queued-send-outcome.js';
import { chatSessionMachine, selectChatGesture, selectChatTurn } from '#machines/chat-session.machine.js';
import type {
  ChatLogAtGesture,
  ChatRequest,
  ChatSessionActorRef,
  ChatSyncState,
  ChatTurn,
  ChatTurnGesture,
  ChatTurnRelease,
} from '#machines/chat-session.machine.js';
import type { ProjectSessionActorRef } from '#machines/project-session.machine.js';
import { chatPersistenceMachine } from '@taucad/chat-ui/hooks/chat-persistence.machine';
import { buildDraftMessage, draftMachine } from '@taucad/chat-ui/hooks/draft.machine';
import {
  createComposerRecordActor,
  draftHydrationOf,
  draftPersistenceFor,
  flushRecord,
  stopWhenWritesSettle,
} from '@taucad/chat-ui/hooks/composer-record';
import type { ComposerRecordRef } from '@taucad/chat-ui/hooks/composer-record';
import { composerRecordPaths, createComposerRecordStore } from '@taucad/chat-ui/db/composer-record-store';
import { readChatPlacementsShared, writeChatPlacement } from '@taucad/chat-ui/db/chat-placements';
import type { ComposerRecord, ComposerRecordClient } from '@taucad/chat-ui/db/composer-record-store';
import {
  chatPlacementOf,
  isDeviceRelativeHostId,
  portableExecutionOf,
  withChatPlacement,
} from '@taucad/chat-ui/utils/chat-execution';
import { createChatAttachmentStore } from '@taucad/chat-ui/db/attachment-store';
import { attachmentReferencesOf } from '@taucad/chat-ui/utils/message-attachments';
import type { StoredAttachmentRef } from '@taucad/chat-ui/utils/attachment.utils';
import type { DraftAttachmentBytes } from '#components/comments/prepare-annotated-send.js';
import { deferredRecordStore, referencedAttachments, removeRecord } from '#services/chat-session-store-composer.js';
import type { ComposerBinding, UnreadRecord } from '#services/chat-session-store-composer.js';
import { resizeImageActor } from '#hooks/attachment-image.actor.js';
import { clearLedger } from '@taucad/chat-ui/services/rpc-ledger';
import { parseAdmissionFailureForPersistence, parseErrorForPersistence } from '@taucad/chat-ui/utils/error.utils';
import { waitLineOf } from '@taucad/chat-ui/utils/chat-error-card';
import { buildEditedUserMessage, buildUserMessage, composeDraftText } from '#utils/chat.utils.js';
import { hostAttachment } from '#chat-clients/_internal/host-attachment.js';
import type { HostAttachmentStatus } from '#chat-clients/_internal/host-attachment.js';
import type { AgentHostClient } from '#services/agent-host-client.js';
import {
  ChatTurnUnpublishedError,
  admitChatTurn,
  chatTurnAdmit,
  clearChatTurnServices,
} from '#chat-clients/_internal/chat-host-binding.js';
import type { ChatTurnAdmissionInput, ChatTurnAdmitted } from '#chat-clients/_internal/chat-host-binding.js';
import type { CommitCancelledDraftRestoreInput } from '@taucad/project-library/types/chat-storage.types';
import { ENV } from '#environment.config.js';
import { subscribeRunElsewhere } from '#hooks/run-elsewhere-clock.js';
import {
  autoResumePlanOf,
  autoResumeStillAnswers,
  commandRefusalOf,
  refusalOfGesture,
} from '#utils/run-auto-resume-plan.js';
import type { AutoResumePlan } from '#utils/run-auto-resume-plan.js';
import {
  canAutoResumeModelPending,
  lookUpModelAttempt,
  nextProviderUnavailableRetry,
  nextRateLimitRetry,
  recordModelPendingAutoResume,
  recordProviderUnavailableAutoResume,
  recordRateLimitAutoResume,
} from '@taucad/chat-ui/utils/run-auto-resume';
import {
  chatProjectionLogic,
  selectAttentionRow,
  selectCaughtUp,
  selectCurrentRun,
  selectOpenInterrupts,
  selectRunElsewhereAwaitsPull,
  selectRunPhase,
  selectTranscript,
  selectTranscriptSource,
  isRetractedRun,
} from '#machines/chat-projection.logic.js';
import type {
  ChatProjection,
  ChatProjectionReadAnswer,
  TranscriptProjection,
  ChatRunPhase as ProjectedRunPhase,
} from '#machines/chat-projection.logic.js';
import { chatPulledAtFileName, pulledQuietOf, runHeartbeatMilliseconds, segmentDeviceIdOf } from '@taucad/agent-host';
import type { AgentLiveEvent, ChatLedger, RowKey } from '@taucad/agent-host';
import {
  generateCommandId,
  generateMessageId,
  messageIdSchema,
  generateRunId,
  refusalOf,
  runIdSchema,
  startCommandIdOf,
  interruptIdSchema,
} from '@taucad/agent-host/wire';
import type {
  ChatId,
  CommandAnswer,
  CommandId,
  HostCommand,
  RunId,
  InterruptId,
  StoredRunId,
} from '@taucad/agent-host/wire';
import type { ChatStartupRequestId } from '@taucad/project-core/chat-id';
import { commandableChatIdOf, hostChatIdOf } from '#services/agent-chat-id.js';
import type { OwnSegmentSource, OwnSegmentVerdict } from '#services/chat-own-segment-source.js';
import { buildTurnGroups } from '#routes/w.$workspace.$project/chat-turn-groups.js';
import { findLatestTaskList } from '@taucad/chat-ui/utils/task-list-source';
import type { TaskList } from '@taucad/chat-ui/utils/task-list-source';
import { createChatMessageQueueStore, chatMessageQueuePath } from '@taucad/chat-ui/db/chat-message-queue-store';
import {
  createPendingSendsStore,
  movePendingSends,
  outboxTab,
  pendingSendsPath,
  whenOutboxTabGone,
} from '@taucad/chat-ui/db/pending-sends';
import type {
  ChatMessageQueueIntent,
  ChatMessageQueueRecord,
  ChatMessageQueueStore,
  QueuedChatMessage,
  QueuedStartCommand,
  QueueLock,
} from '@taucad/chat-ui/db/chat-message-queue-store';
import { createChatMessageQueueActor } from '@taucad/chat-ui/machines/chat-message-queue.machine';
import { isAfterRunUnseen, selectDepartingSend, selectOutboxGate } from '#services/outbox-gate.js';
import type { OutboxGate, OutboxReadiness } from '#services/outbox-gate.js';
import type { ChatMessageQueueActor, QueueAdvanceResult } from '@taucad/chat-ui/machines/chat-message-queue.machine';
import { commandInvocation } from '@taucad/chat-ui/utils/at-reference.utils';
import { logFacts, presentationErrorFacts } from '#services/chat-presentation-diagnostics.js';
import { selectVisibleChatStatus } from '#services/chat-visible-status.js';
import { ChatRatings } from '#services/chat-rating.js';
import { withChatRatingLock } from '@taucad/chat-ui/db/chat-rating-store';
import type { CreditOperationId } from '@taucad/project-core/credit-operation-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import type { MessageId } from '@taucad/project-core/chat-history-id';
import type { ModelAttemptId } from '@taucad/project-core/model-attempt-id';
import { routeIdOrUndefined } from '@taucad/project-library/types/project-library.types';

/** Retries of a transiently failed watch or transcript before it is latched as failed, per run. */

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * Closures the store needs from the project manager. Stored in a single
 * object so `setDependencies` is one atomic swap (no torn reads if a render
 * mid-acquire updates one closure at a time).
 */
/**
 * Whether the person can see the page: visible and focused. A host with no
 * document (a test, a daemon) counts as active. The one attention predicate
 * the store and the focused-chat hook share (R3).
 *
 * @returns `true` when the document is visible and focused, or absent.
 */
export const isDocumentActive = (): boolean =>
  typeof document === 'undefined' || (document.visibilityState === 'visible' && document.hasFocus());

/**
 * What asked a chat's run to stop. The host records a cancel as `USER_STOPPED` when the turn was kept, and as
 * `TURN_WITHDRAWN` when the person's own Stop took back a turn not kept yet; the origin is logged beside the cancel's
 * command id, the one way to tell which gesture a ledger's stop row came from.
 *
 * @public
 */
export type StopOrigin =
  | 'stop-button'
  | 'stop-shortcut'
  | 'close-chat'
  | 'new-turn'
  | 'project-close'
  /* The composer cancelled a send it replays (Escape or an edit) after the send reached the outbox. */
  | 'composer-cancel';

/** What a send taken back becomes: offered back to the composer (Stop), or dropped, since the composer holds it. */
type WithdrawalDisposition = 'offer' | 'drop';

/* Renderer console reaches the desktop log, where it lines up with the ledger's cancel row by command id. */
const logStop = (command: HostCommand, origin: StopOrigin | undefined): void => {
  logFacts('info', '[ChatSessionStore] host cancel', {
    ...command.payload,
    commandId: command.commandId,
    ...(origin === undefined ? {} : { origin }),
  });
};

/**
 * The chat-record writes of one working copy: what {@link ChatSessionDeps.chatRecordsOf} returns for a project route.
 *
 * @public
 */
export type ChatRecordWrites = {
  patchChat: <K extends keyof ChatEntity>(
    chatId: ChatId,
    key: K,
    value: ChatEntity[K],
  ) => Promise<ChatEntity | undefined>;
  touchChatRecency: (chatId: ChatId, requestedAt: number) => Promise<ChatEntity | undefined>;
  consumeChatStartupRequest: (chatId: ChatId, requestId: ChatStartupRequestId) => Promise<ChatEntity | undefined>;
  commitCancelledDraftRestore: (
    chatId: ChatId,
    input: CommitCancelledDraftRestoreInput,
  ) => Promise<ChatEntity | undefined>;
};

/*
 * Every chat-record port names the project route its chat's session was opened under: the working copy that holds the
 * chat (project identity blueprint, audit row 24). A chat is never looked up by its id alone, so a read that names no
 * project reads nothing.
 */
export type ChatSessionDeps = {
  getChat: (chatId: ChatId, projectId?: WorkingCopyId) => Promise<ChatEntity | undefined>;
  /** The record writes of the working copy a project route names. */
  chatRecordsOf: (projectId: WorkingCopyId) => ChatRecordWrites;
  /**
   * The worker filesystem client. It reaches the Home workspace's
   * `/.tau/composers` records and each project's `.tau/chats` attachments from
   * any route (D1, D13).
   */
  client: ComposerRecordClient & SegmentStatClient;
  /**
   * The device-relative placement a chat record written before placement moved to the device still names (XD2), when
   * `accept` holds for it: this device adopts it into its own placements record. The chat record keeps it (no device
   * can prove the host is its own) until a write of the chat's execution supersedes it.
   */
  adoptLegacyChatPlacement?:
    | ((
        chatId: ChatId,
        projectId: WorkingCopyId | undefined,
        accept: (hostId: AgentHostId) => Promise<boolean>,
      ) => Promise<AgentHostId | undefined>)
    | undefined;
  /** Whether a device-relative placement names a host this device can reach now. Absent: none can. */
  isPlacementOnThisDevice?: ((hostId: AgentHostId) => Promise<boolean>) | undefined;
  /**
   * {@link ChatSessionDeps.isPlacementOnThisDevice} as far as it is known without waiting: `undefined` while it would
   * have to ask the network. A chat's load then holds the placement and applies it once the answer comes. Absent: the
   * load waits for the answer.
   */
  isPlacementOnThisDeviceNow?: ((hostId: AgentHostId) => boolean | undefined) | undefined;
  /**
   * Hear when what this tab can reach may have changed (a loopback daemon handed to it later), so a held placement is
   * checked again. Returns an unsubscribe.
   */
  onPlacementReachabilityChanged?: ((listener: () => void) => () => void) | undefined;
  queueLock?: QueueLock;
  /**
   * Ask a project's revisions to pull its remote now (XD3, round 18): another device's run on one of its chats awaits
   * a pull to show whether it stayed quiet. Answers whether this device can pull the chat at all, as the placement's
   * pull answers it (round 27): `false` where it was refused `CHAT_NOT_SHARED`. Absent: nothing is asked, and the run
   * holds until a pull happens anyway.
   */
  pullRemote?: ((projectId: WorkingCopyId, chatId: ChatId) => Promise<boolean>) | undefined;
  /** Acknowledged observation through the root owning the chat records. */
  watchRecordFile?: (
    path: string,
    listener: (event: WatchEvent) => void,
    options?: { recursive?: boolean },
  ) => ObservationWatch;
};

/** This device's placement for a chat when this tab can reach it now, else `undefined`: local placement (XD2). */
const reachablePlacement = async (
  deps: Pick<ChatSessionDeps, 'isPlacementOnThisDevice'>,
  placement: AgentHostId | undefined,
): Promise<AgentHostId | undefined> => {
  if (placement === undefined) {
    return undefined;
  }
  const reachable = await deps.isPlacementOnThisDevice?.(placement).catch(() => false);
  return reachable === true ? placement : undefined;
};

/** A chat row with this device's placement put back on its execution. */
const placeChat = (chat: ChatEntity, placement: AgentHostId | undefined): ChatEntity => {
  const activeExecution = withChatPlacement(chat.activeExecution, placement);
  return activeExecution === chat.activeExecution ? chat : { ...chat, activeExecution };
};

/**
 * What this page knows of a chat beyond its log (turn reduction TD4): its own overlay on what the log says.
 *
 * @public
 */
export type ChatPageFacts = Readonly<{
  /** The log as last read (TD1): what rules 3 and 4 read; `undefined` before the session's first read. */
  projection: ChatProjection | undefined;
  /** Rule 1: this page's sidebar Stop is pending and still has something to stop in this log. */
  stopped: boolean;
  /** Rule 2: the page's turn is being admitted or awaits its run, its host-wait leg narrowed for the row. */
  queued: boolean;
  /** The page's turn is being admitted or awaits its run, as the chat's status and the composer read it. */
  awaiting: boolean;
  /** The chat's saved error, as its card reads it: live across tabs (TQ2 C). */
  error: ChatError | undefined;
}>;

export type ChatSession = {
  readonly chatId: ChatId;
  /**
   * The working copy's chat this session is (audit row 22): pass it in place of the chat id to address this session
   * while another copy of the project holds the same chat.
   */
  readonly key: ChatKey;
  readonly persistenceActorRef: Actor<typeof chatPersistenceMachine>;
  readonly draftActorRef: Actor<typeof draftMachine>;
  /**
   * This chat's composer record on this device (D2): draft, edits, tool choice,
   * mode and this device's placement for the chat (XD2). A surface mounts
   * `useComposerRecordToasts` on it.
   */
  readonly composerRecordRef: ComposerRecordRef;
  readonly messageQueueRef: ChatMessageQueueActor;
  /**
   * The displayed transcript: the fold of the chat's log, with the accepted gesture and the unsent seed (T2). While a
   * D-UI-10 announcement is pending it is the transcript last announced, so a reader woken by another topic (the
   * projection's) sees it change at most every 50 ms.
   */
  readonly messages: readonly MyUIMessage[];
  /**
   * The transcript's load state (I21): `loaded` with the turns it shows, `empty` only once its load has settled with
   * none, and `loading` until then. Read it with {@link selectChatTranscript}.
   */
  readonly transcript: ChatTranscriptState;
  /**
   * This chat's state in the agent-state vocabulary (D32, S45).
   *
   * The store keeps the chat's projection and its persistence; the
   * machine is the one derivation of what the person is told — every row of
   * the architecture's agent-state table is one of its states. The sidebar
   * (W20) and the Agents pane read this, never the flags behind it.
   */
  /* A root the store creates at acquire and stops at dispose (PV-S5, L3 D10): never swapped, so a view that
   * subscribed once stays subscribed to the chat's machine. */
  readonly stateActorRef: ChatSessionActorRef;
};

/** A transcript's load state (I21): empty is not loading. */
export type ChatTranscriptState = 'loading' | 'loaded' | 'empty';

/**
 * The transcript state a view reads for a chat: a chat with no session is still loading.
 *
 * @param session - The chat's session, if it is acquired.
 * @returns Its transcript's load state.
 */
export const selectChatTranscript = (session: ChatSession | undefined): ChatTranscriptState =>
  session?.transcript ?? 'loading';

type MessagePresentation = {
  readonly messagesById: ReadonlyMap<string, MyUIMessage>;
  readonly order: readonly string[];
  readonly groups: ReturnType<typeof buildTurnGroups>;
  readonly agentInvocations: string;
  /** The chat's latest task list from any agent: the one the transcript draws as its task card. */
  readonly latestTaskList: TaskList | undefined;
};

export type CachedMessagePresentation = MessagePresentation & {
  /** The transcript this index was built from; the fold keeps a message's identity while it is unchanged. */
  readonly messages: readonly MyUIMessage[];
};

/** A gesture the host accepted (`durable`) before the page folded its run's first row (T2, accepted gesture). */
type AcceptedGesture = Readonly<{
  runId: StoredRunId;
  request: Extract<ChatRequest, { kind: 'send' | 'edit' | 'regenerate' }>;
}>;

/**
 * Show an accepted gesture the log does not hold yet, as a pure step over the folded transcript: a send appends its
 * message, an edit truncates at its message and replaces it, a regenerate truncates after the last user message.
 *
 * @param messages - The folded transcript.
 * @param request - The accepted gesture.
 * @returns The transcript with the gesture applied.
 */
const applyAcceptedGesture = (
  messages: readonly MyUIMessage[],
  request: AcceptedGesture['request'],
): readonly MyUIMessage[] => {
  switch (request.kind) {
    case 'send': {
      return messages.some((message) => message.id === request.message.id) ? messages : [...messages, request.message];
    }
    case 'edit': {
      const index = messages.findIndex((message) => message.id === request.messageId);
      return index === -1 ? messages : [...messages.slice(0, index), editedMessage(messages[index]!, request)];
    }
    case 'regenerate': {
      return messages.slice(0, messages.findLastIndex((message) => message.role === 'user') + 1);
    }
  }
};

const noViews: ChatProjection['views'] = Object.freeze({});
const noMessages: readonly MyUIMessage[] = Object.freeze([]);
const invocationsByMessage = new WeakMap<MyUIMessage, ReadonlySet<string>>();

/* Display admission (chat tool part isolation R3): each part and message object is admitted once (TPI-7). */
const toolPartAdmission = { cache: createToolPartAdmissionCache() };
/* Each demoted part, by the identity it was received with, is reported once. */
const reportedDemotions = new WeakSet();

/**
 * Send one `chat.tool_part_unreadable` report. The reporter loads with the first demotion, off Home's critical path;
 * a report that cannot be loaded or sent never disturbs the transcript.
 */
const sendDemotionReport = async (
  received: ToolPartDemotion['received'],
  context: Omit<ToolPartUnreadableContext, 'tool' | 'toolKind'>,
): Promise<void> => {
  try {
    const { reportToolPartUnreadable, toolPartLabel } = await loadCode(
      async () => import('#lib/chat-part-reporting.js'),
      { optional: true },
    );
    await reportToolPartUnreadable({ ...toolPartLabel(received), ...context });
  } catch {
    // Reporting is best effort: the demoted part is already shown.
  }
};

/**
 * Report a demotion once per received part: its allowlisted tool, state, reason, ids and schema keys, never its
 * content (TPI-5).
 */
const reportDemotion = (
  chatId: string | undefined,
  messageId: string,
  demotion: ToolPartDemotion & Readonly<{ partIndex: number }>,
): void => {
  const identity: unknown = demotion.received;
  if (typeof identity !== 'object' || identity === null || reportedDemotions.has(identity)) {
    return;
  }
  reportedDemotions.add(identity);
  void sendDemotionReport(demotion.received, {
    partState: demotion.partState,
    ...(chatId === undefined ? {} : { chatId }),
    messageId,
    ...(demotion.toolCallId === undefined ? {} : { toolCallId: demotion.toolCallId }),
    partIndex: demotion.partIndex,
    reason: demotion.reason,
    issues: demotion.issues,
  });
};

/**
 * A message as the transcript shows it: each tool part invalid for its state demoted to the `output-error` form
 * every card renders (TPI-2). Display only: the fold, the host log and the outgoing transcript keep the original.
 */
const admitForDisplay = (message: MyUIMessage, chatId: string | undefined): MyUIMessage => {
  const admission = admitMessage(message, toolPartAdmission);
  for (const demotion of admission.demotions) {
    reportDemotion(chatId, message.id, demotion);
  }
  return admission.message;
};

/**
 * Index a displayed transcript for its renderers, keeping the previous index's order and invocations while they are
 * equal. Keyed on the transcript's identity: the fold returns a new transcript whenever a message changes. Every
 * message passes the display admission gate here, the one place every displayed message passes.
 *
 * @param received - The displayed transcript, as the fold holds it.
 * @param cached - The index of the previous transcript.
 * @param chatId - The chat, for the reports of demoted parts.
 * @returns The index of this one.
 * @internal
 */
export const presentMessages = (
  received: readonly MyUIMessage[],
  cached?: CachedMessagePresentation,
  chatId?: ChatEntity['id'],
): CachedMessagePresentation => {
  if (cached?.messages === received) {
    return cached;
  }
  const messages = received.map((message) => admitForDisplay(message, chatId));
  const order = messages.map((message) => message.id);
  const invocations = new Set<string>();
  for (const message of messages) {
    let own = invocationsByMessage.get(message);
    if (own === undefined) {
      own = invocationsOf([message]);
      invocationsByMessage.set(message, own);
    }
    for (const invocation of own) {
      invocations.add(invocation);
    }
  }
  const agentInvocations = [...invocations].join('\n');
  return {
    messages: received,
    messagesById: new Map(messages.map((message) => [message.id, message])),
    order:
      cached !== undefined && cached.order.length === order.length && cached.order.every((id, at) => id === order[at])
        ? cached.order
        : order,
    groups: buildTurnGroups(messages),
    agentInvocations: cached?.agentInvocations === agentInvocations ? cached.agentInvocations : agentInvocations,
    /* Once per transcript change, for the whole chat: every message's renderer reads this one answer. */
    latestTaskList: findLatestTaskList(messages),
  };
};

export type ChatHistoricalUsage = Readonly<{
  operationIds: readonly CreditOperationId[];
  lastActivityAt: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  parts: number;
}>;

const emptyHistoricalUsage: ChatHistoricalUsage = {
  operationIds: [],
  lastActivityAt: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  parts: 0,
};

const inactiveProjectionLimit = 4;
const inactiveProjectionWeightLimit = 16 * 1024 * 1024;
/** Milliseconds between chat message notifications while a stream writes (D-UI-10). */
const chatMessagesThrottle = 50;
/** How long a hidden document waits to publish live-only changes, which no animation frame would publish. */
const hiddenLiveInterval = 1000;
/** One frame's wait where there are no animation frames at all (a test document, a server render). */
const frameInterval = 16;

/** The next animation frame while the document is visible; a timer while it is hidden or has no frames. */
const nextFrame = (callback: () => void): (() => void) => {
  const hidden = (globalThis.document as Document | undefined)?.visibilityState === 'hidden';
  if (hidden || typeof requestAnimationFrame === 'undefined') {
    const timer = setTimeout(callback, hidden ? hiddenLiveInterval : frameInterval);
    return () => {
      clearTimeout(timer);
    };
  }
  const handle = requestAnimationFrame(callback);
  return () => {
    cancelAnimationFrame(handle);
  };
};

/** Whether a projection snapshot differs from the last published one only in its live preview. */
const changesOnlyLive = (previous: ChatProjection, next: ChatProjection): boolean => {
  if (previous.live === next.live) {
    return false;
  }
  for (const key of Object.keys(next) as Array<keyof ChatProjection>) {
    if (key !== 'live' && previous[key] !== next[key]) {
      return false;
    }
  }
  for (const key of Object.keys(previous) as Array<keyof ChatProjection>) {
    if (key !== 'live' && !(key in next)) {
      return false;
    }
  }
  return true;
};
/** How often, and from how long a first wait, a taken-back request asks the outbox again before the person is told. */
const takeBackRetries = 3;
const takeBackRetryDelay = 250;
/** A send the host refused with an owner wait is sent again after 250 ms, doubling to 30 s (RH-R17, PERF-5). */
const hostWaitFirstDelay = 250;
const hostWaitLongestDelay = 30_000;

/**
 * HA-I8: how long a transient cause must hold before the chat says "Reconnecting…" (Rule 17). A debounce on the cause
 * facts, never a silence detector. Milliseconds.
 */
export const reconnectingCueMilliseconds = 2000;

/**
 * A local chat's lost live overlay is dialled again on an own read no sooner than this after its loss, doubling per
 * loss to {@link overlayRedialLongestMilliseconds}; a subscription resets it. Milliseconds.
 */
export const overlayRedialFirstMilliseconds = 250;
export const overlayRedialLongestMilliseconds = 30_000;
/** A subscription that held this long resets the overlay's redial backoff; one dropped sooner keeps backing off. */
export const overlayHeldMilliseconds = 2000;

/**
 * HA-I4: how long a queued command may wait on a `wait` code before that code's line shows; it stays queued after.
 * ponytail: one value, as the still-closing bound that `WRITER_LOCKED` waits on (`closingWait`) is ten seconds too.
 * Milliseconds.
 */
export const outboxWaitLineMilliseconds = 10_000;

/**
 * HA-I4: the queued command's outcome by the retry class of the code it met. Any host answer ends a command, except a
 * `wait` code's, which keeps it queued to be sent again by its id. A connection that failed past the command's bound
 * lost the answer: that is `wait` too, and the log's `applied[commandId]` resolves it on the next pass.
 *
 * @param commandId - The command.
 * @param outcome - Its answer, or what its send threw.
 * @returns The refusal to wait on, or `undefined` when the outcome ends the command (a throw that is not a wait
 *   rethrows at the caller).
 */
const outboxWaitOf = (
  commandId: CommandId,
  outcome: CommandAnswer | { readonly thrown: unknown },
): CommandRefusal | undefined => {
  if (!('thrown' in outcome)) {
    return outcome.status === 'refused' && refusalOf(outcome.code).retry === 'wait' ? outcome : undefined;
  }
  const code = getErrno(outcome.thrown);
  return code !== undefined && refusalOf(code).retry === 'wait'
    ? { commandId, generation: 0, status: 'refused', effect: 'unknown', code, message: String(outcome.thrown) }
    : undefined;
};

/** Approximate retained representation weight, bounded at retirement rather than during streaming. */
const projectionWeight = (projection: ChatProjection): number => {
  const pending: unknown[] = [projection];
  const seen = new Set<unknown>();
  let weight = 0;
  while (pending.length > 0 && weight <= inactiveProjectionWeightLimit) {
    const value = pending.pop();
    if (typeof value === 'string') {
      weight += value.length * 2;
    } else if (typeof value === 'object' && value !== null) {
      if (seen.has(value)) {
        continue;
      }
      seen.add(value);
      weight += 32;
      const record = value as Record<string, unknown>;
      for (const key in record) {
        if (Object.hasOwn(record, key)) {
          weight += key.length * 2 + 8;
          if (weight > inactiveProjectionWeightLimit) {
            break;
          }
          pending.push(record[key]);
        }
      }
    } else {
      weight += 8;
    }
  }
  return weight;
};

const usageOf = (messages: readonly MyUIMessage[]): ChatHistoricalUsage => {
  if (messages.length === 0) {
    return emptyHistoricalUsage;
  }
  const ids = new Set<CreditOperationId>();
  let lastActivityAt = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let parts = 0;
  for (const message of messages) {
    lastActivityAt = Math.max(lastActivityAt, message.metadata?.createdAt ?? 0);
    for (const part of message.parts) {
      if (part.type === 'data-usage') {
        parts++;
        inputTokens += part.data.inputTokens;
        outputTokens += part.data.outputTokens;
        cacheReadTokens += part.data.cacheReadTokens;
        cacheWriteTokens += part.data.cacheWriteTokens;
        if (part.data.operationId !== undefined) {
          ids.add(part.data.operationId);
        }
      }
    }
  }
  return {
    operationIds: [...ids].sort(),
    lastActivityAt,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    parts,
  };
};

const emptyMessagePresentation: MessagePresentation = {
  messagesById: new Map(),
  order: Object.freeze([]),
  groups: buildTurnGroups([]),
  agentInvocations: '',
  latestTaskList: undefined,
};

const invocationsOf = (messages: readonly MyUIMessage[]): Set<string> => {
  const invocations = new Set<string>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === 'data-acp-session') {
        for (const command of part.data.commands) {
          invocations.add(commandInvocation(command.name));
        }
      }
    }
  }
  return invocations;
};

// ---------------------------------------------------------------------------
// Module-scoped singletons / helpers
// ---------------------------------------------------------------------------

const missingClient = async (): Promise<never> => {
  throw new Error('ChatSessionStore: client not provided');
};

/**
 * The user message being edited, rebuilt by the one builder. It keeps the
 * original's id and metadata, refreshes `createdAt` and `status` and re-derives
 * its references from the edited text; the turn's agent config travels in
 * `body.agent`, never in message metadata.
 */
function editedMessage(original: MyUIMessage, request: Extract<ChatRequest, { kind: 'edit' }>): MyUIMessage {
  return buildEditedUserMessage(original, {
    text: request.content,
    ...(request.attachments === undefined ? {} : { attachments: request.attachments }),
    ...(request.references === undefined ? {} : { references: request.references }),
    ...(request.annotations === undefined ? {} : { annotations: request.annotations }),
  });
}

// ---------------------------------------------------------------------------
// ChatSessionStore
// ---------------------------------------------------------------------------

/**
 * The transcript's load state (I21). Turns shown are `loaded`, so the first turns and `loaded` arrive in one snapshot
 * (U19). With none, it is `empty` only once its load has settled, which latches: a materialization of the log applied
 * or failed, the host refused the read for good, or this tab created the chat empty. A lost read is retried, so it
 * stays `loading` (U7).
 */
const transcriptOf = (session: Pick<InternalSession, 'messages' | 'transcriptSettled'>): ChatTranscriptState => {
  if (session.messages.length > 0) {
    return 'loaded';
  }
  return session.transcriptSettled ? 'empty' : 'loading';
};

type InternalSession = ChatSession & {
  readonly messageQueueStore: ChatMessageQueueStore;
  readonly messageQueueObservation: ObservationService<void>;
  /**
   * The outbox entry leaving for a turn of its own: nothing runs ahead of it, so the thread shows it as sent and the
   * queue strip leaves it out ({@link selectDepartingSend}).
   */
  departing: QueuedChatMessage | undefined;
  /** The transcript with {@link InternalSession.departing} appended, kept while neither changes. */
  departingView:
    | Readonly<{ base: readonly MyUIMessage[]; message: MyUIMessage; messages: readonly MyUIMessage[] }>
    | undefined;
  /** The outbox's record as this page last read it: the gate reads its handover receipt. */
  outboxRecord: ChatMessageQueueRecord | undefined;
  /**
   * A departing send the host accepted. The accepted gesture shows it until the log has its run; it is still
   * *departing* (the cue reads it as starting, and it cannot be edited) only until the log has its request (`logged`),
   * and a Stop aims at its run until that run ends.
   */
  handedOff: Readonly<{ queueId: MessageId; message: MyUIMessage; runId: StoredRunId; logged?: true }> | undefined;
  dispatchTask: Promise<void> | undefined;
  /** The chat's machine as the root this store started; `stateActorRef` is the same actor. */
  readonly chatRoot: Actor<typeof chatSessionMachine>;
  /** React/view consumers currently observing this session. */
  viewRefcount: number;
  /** Original durable startup id; a later Start may supersede it with another id. */
  seedRequestId: ChatStartupRequestId | undefined;
  /** The durable startup user row, kept until the host log includes it. */
  seedMessage: MyUIMessage | undefined;
  /** Only an applied foreign read after hydration may authorize seed dispatch. */
  seedRemoteReadVersion: number | undefined;
  /** A fresh check found no local log bytes, whose empty host read otherwise parks. */
  seedLocalLogEmpty: boolean;
  /** A composer pick held while an own run is unsettled (HA-I7); the queue waits for it, not for the settlement. */
  deferredPick?: symbol | undefined;
  seedLocalLogCheck: Promise<Uint8Array<ArrayBuffer>> | undefined;
  /** The retained session owns one lease on the shared local/foreign log observation. */
  observationRelease: (() => void) | undefined;
  /** Durable seed waiting for the focused admission and project connector to publish. */
  pendingSeedGesture: ChatTurnGesture | undefined;
  commandAbort: AbortController | undefined;
  /**
   * The displayed source (T2): this device's views and overlay as of the last projection caught up with its read
   * answered, and other devices' views as of their last completed scan. Each advances on its own authority.
   */
  displayedOwn: ChatProjection | undefined;
  displayedRemote: ChatProjection['remote'];
  /** The fold of the displayed source, and the transcript shown from it with the gesture and seed. */
  displayedFold: readonly MyUIMessage[];
  displayedMessages: Readonly<{
    fold: readonly MyUIMessage[];
    gesture: AcceptedGesture | undefined;
    seed: MyUIMessage | undefined;
    messages: readonly MyUIMessage[];
  }>;
  acceptedGesture: AcceptedGesture | undefined;
  /** The transcript last announced, the one subscribers last heard, and the D-UI-10 throttle that announces the next. */
  announcedMessages: readonly MyUIMessage[];
  publishedMessages: readonly MyUIMessage[];
  announceTimer: ReturnType<typeof setTimeout> | undefined;
  announcePending: boolean;
  /** The log's transcript shown with authority (or its read failed) for this session: an empty one is settled (I21). */
  transcriptSettled: boolean;
  /** An empty transcript applied while the scan of other devices' history was pending; it settles once that scan has. */
  transcriptAwaitsForeignScan: boolean;
  commandInFlight: boolean;
  /**
   * The run of the turn L3 released while its command was still out, cleared with `commandInFlight`: a Stop pressed
   * meanwhile is aimed at it, as the store's copy of the command aimed it (TD5). A turn an earlier release let go
   * leaves it unset.
   */
  runRefusedWithCommandOut: StoredRunId | undefined;
  /** The seed's start asked for its turn and no dispatch, admission end or L3 refusal has followed (TD5). */
  seedAwaitsDispatch: boolean;
  /**
   * The turn's run was let go, with nothing awaited: a pause, an end not above the turn's attempt, any end while the
   * log is faulted (L1 does not run then), or another run current. Until the next dispatch the turn holds nothing and
   * names no run to the store's readers, as at W6b (TD5).
   */
  turnRunLetGo: boolean;
  /** The Stop this page is carrying out, until nothing is left to wait for ({@link PendingStop}). */
  stop: PendingStop | undefined;
  /** The gate the outbox last waited on, for its diagnostic (logged once per change). */
  queueHold: string | undefined;
  /** A storage invalidation waits for host settlement. */
  refreshDeferred: boolean;
  /**
   * The run this page asked its host to take back (`cancel.withdraw`). Its request comes back to this composer when the
   * log shows the host took it back (`TURN_WITHDRAWN`), however the Stop itself settled meanwhile: the keyed cancel may
   * land after this page let go of it.
   */
  takeBackRunId: StoredRunId | undefined;
  /** The stopped or refused send being offered back to the composer: it is no longer queued, so the strip omits it. */
  offering: MessageId | undefined;
  /** The prepared send the host last refused with an owner wait, sent again by its key once its backoff runs out. */
  hostWait: HostWait | undefined;
  /**
   * R1 (HA-I4): the queued entry whose command was prepared for another placement than the one this page reaches now,
   * so it is never replayed here; it waits for the person's Remove or *Send here instead*.
   */
  pinnedElsewhere?: Readonly<{ queueId: MessageId; placement: string }>;
  /** The live run this page saw before it had model text, so its first text can be timed (T10). */
  presentationWatch: string | undefined;
  /** The newest live run whose first model text this page has timed, or found already showing (T10). */
  presentedRunId: StoredRunId | undefined;
  status: ChatStatus;
  /** The awaiting fact the sidebar row last read (TD4 rule 2), so `#refreshStatus` wakes it when only that moved. */
  rowAwaits: boolean;
  /**
   * The log as last read (turn reduction TD1): the projection while the chat's log is read, and otherwise the last one
   * for which it was, kept across a lost read, a stopped attachment and a projection reset. `undefined` before the
   * session's first read.
   */
  lastRead: ChatProjection | undefined;
  /** The project this chat belongs to, from its caller (PV-S4, L3 D9); never from focus. */
  readonly projectId: WorkingCopyId;
  /** The chat machine's turn emits, subscribed once when its root is created. */
  turnSubscriptions: Array<{ unsubscribe: () => void }>;
  /** Read the chat's waits now (`#bindChatWaits`); bound with the root. */
  offerChatWaits: () => void;
  /**
   * The chat's record store and project. Known at acquire (PV-S4); a reacquired chat's I/O waits only for its released
   * predecessor's drain (D7).
   */
  composer: Promise<ComposerBinding>;
  /** Composer work that must reach the record before its actor stops (a cancelled-draft restore). */
  composerWork: Set<Promise<unknown>>;
  /** Cleanups for the per-chat subscriptions wired up at session creation. */
  dispose: () => void;
};

export type ChatSessionLivenessSnapshot = Readonly<{
  projects: Readonly<Record<string, readonly string[]>>;
  chats: Readonly<
    Record<
      string,
      Readonly<{
        projectId: WorkingCopyId | undefined;
        status: ChatStatus;
        phase: ProjectedRunPhase;
        machineState: unknown;
        activeRunId: StoredRunId | undefined;
      }>
    >
  >;
}>;

type ChatSessionLivenessDebugGlobal = typeof globalThis & {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- fixed debug bridge read by browser E2E.
  __TAU_CHAT_SESSION_LIVENESS__?: () => ChatSessionLivenessSnapshot;
};

/**
 * The text a message puts in — or took out of — the composer.
 *
 * The draft's own `loadMessage` keeps the first text part and nothing else, so
 * this is the same string on the way back (I5).
 */
const composedText = (message: MyUIMessage): string => message.parts.find((part) => part.type === 'text')?.text ?? '';

/**
 * What a message says and carries, comparable whatever order its parts were built in. The text is taken in its composed
 * form, so a draft built from the editor's raw text compares equal to the message sent from it.
 */
const compositionOf = (message: MyUIMessage): string =>
  JSON.stringify([
    composeDraftText(composedText(message)),
    message.parts.flatMap((part) => (part.type === 'file' ? [part.url] : [])),
  ]);

/**
 * Whether the composer still holds exactly what a sent message took out of it.
 *
 * The draft is the editor's raw text and the message is the composed one, so the two are compared in the composed
 * form. Comparing them raw left every draft with a trailing newline or space in the composer after it was queued, where
 * a second Enter sent it again.
 */
const draftIsOf = (draftText: string, message: MyUIMessage): boolean =>
  composeDraftText(draftText) === composedText(message);

/**
 * Park a send after the person's Stop: it leaves only by their Send now. A steer it carried was this send's own way out
 * and is spent, so the gate never reads it as Send now.
 *
 * @param item - The outbox entry.
 * @returns The entry, held.
 */
const parkSend = (item: QueuedChatMessage): QueuedChatMessage => {
  const { steer: _spent, ...rest } = item;
  return { ...rest, held: true };
};

/**
 * Mark a send to hand the turn over from one live run: Send now, or a send that interrupts. The cancel names only that
 * run, so a run that ends first lets the send go as an ordinary one and a successor is never stopped (D9).
 *
 * @param item - The outbox entry.
 * @param chatId - Its chat.
 * @param runId - The run the person saw running.
 * @returns The entry, steering.
 */
/**
 * Whether a refused steer found its run already ended: `RUN_NOT_LIVE`, or `CHAT_RUN_LIVE` naming another run that has
 * since started. Either way nothing was stopped, and the steer must not be retargeted.
 */
/** An answer of "applied with nothing to do" that names its run admitted or running (HA4 review N1, TD3 row 5). */
const namesRunLive = (answer: CommandAnswer): boolean =>
  answer.status === 'applied' &&
  answer.effect === 'not-applied' &&
  (answer.details['state'] === 'admitted' || answer.details['state'] === 'running');

/**
 * The run the log names, as a command names it. A run an earlier version of Tau recorded carries a request id no
 * command accepts (branded ids OQ-B5): it is history only, so no command is sent about it.
 *
 * @param runId - The run id the log holds.
 * @returns The run id, or `undefined` for a run no command can name.
 */
const commandableRunId = (runId: string): RunId | undefined => runIdSchema.safeParse(runId).data;

/**
 * The run a chat's startup request starts: the request id's body under the run prefix, so a reload re-sends the same
 * start for the same request. A startup request of another shape (one an earlier version minted under the `req_`
 * prefix) never reaches here: the chat's record reader keeps it but loads the chat with the history error and no
 * pending first message, and only that message lets a seed be sent.
 *
 * @param request - The chat's startup request, whose id is `csr_` and 21 letters or digits.
 * @returns The run it starts, the same for the same request.
 */
export const startupRunIdOf = ({ id }: Pick<ChatStartupRequest, 'id'>): RunId =>
  runIdSchema.parse(`${idPrefix.run}_${id.slice(idPrefix.chatStartupRequest.length + 1)}`);

const steerTargetEnded = (answer: CommandAnswer, runId: StoredRunId): boolean =>
  answer.status === 'refused' &&
  (answer.code === 'RUN_NOT_LIVE' ||
    (answer.code === 'CHAT_RUN_LIVE' && answer.details?.['runId'] !== undefined && answer.details['runId'] !== runId));

const withSteer = (item: QueuedChatMessage, chatId: ChatId, runId: RunId): QueuedChatMessage => ({
  ...item,
  steer: {
    type: 'cancel',
    commandId: generateCommandId(),
    /* The send takes the turn over: the host records a handoff, never the person's Stop. */
    payload: { chatId, runId, supersede: true },
  },
});

/** A send taken back before any host applied its command: the command is dropped, and a later send mints its own. */
const unprepared = (item: QueuedChatMessage): QueuedChatMessage => {
  const { command: _refused, commandPlacement: _placement, ...rest } = item;
  return rest;
};

/**
 * A prepared send the chat's host refused with an owner wait (PERF-5): nothing was applied, its command stays in the
 * outbox, and it is sent again by the same key once `due`.
 */
type HostWait = Readonly<{
  queueId: MessageId;
  commandId: CommandId;
  runId: StoredRunId;
  /** Refusals of this command in a row, which set the next backoff. */
  attempt: number;
  /** The backoff ran out, so the outbox may send it again. */
  due: boolean;
  /** What the chat says while the send waits, once it has waited {@link outboxWaitLineMilliseconds} (HA-I4). */
  sentence: string;
  lineShown: boolean;
  /** Its code has no line of its own (a transport or handoff code, or a lost answer): a "Reconnecting…" cause. */
  cue: boolean;
  timer: ReturnType<typeof setTimeout>;
  /** Shows a lined code's line at the bound; kept across this command's re-sends. */
  line: ReturnType<typeof setTimeout> | undefined;
}>;

/**
 * What a send that waits for its host reads as (PERF-5): a `wait` code with a line of its own in the HA5 code table
 * (`waitLineOf`) says that line after {@link outboxWaitLineMilliseconds}, and never "Reconnecting…". Every other `wait`
 * code (the transport and handoff codes) and an answer lost past its bound show no line: the cue applies (HA-I8).
 */
const hostWaitSentence = (refusal: CommandRefusal): string | undefined => waitLineOf(refusal.code);

/** R1's fact: a remote placement's read was lost or refused and has not attached since (its retries included), outside R6. */
const unreadable = (observed: ObservedChat): boolean =>
  observed.ownStart === undefined && observed.residual === undefined && observed.status !== 'attached';

/** A host's refusal as a thrown error that keeps its code, so its card (`cardOf`) words it with its action (HA5 I1). */
const refusalError = (answer: Readonly<{ code: string; message: string }>): Error =>
  Object.assign(new Error(answer.message), { code: answer.code });

/**
 * A Stop this page is carrying out, from the press until nothing is left to wait for. One value, so letting go of it
 * (`#releaseStop`) clears every part at once and no part outlives the Stop.
 */
type PendingStop = Readonly<{
  /** The gesture that pressed it, logged with the cancel; only the person's own Stop takes a send back. */
  origin: StopOrigin;
  /**
   * The departing send being taken back before the host has it: nothing delivers it while its removal waits for the
   * delivery lock.
   */
  withdrawing: MessageId | undefined;
  /**
   * The run this Stop must end once the log has it: a send taken back, prepared or handed over when Stop was pressed,
   * or the command then in flight. Otherwise the log's current run when the cancel goes out.
   */
  target: StoredRunId | undefined;
  /** The run whose cancel was sent, so a reattach or a log update never sends it twice. */
  sent: StoredRunId | undefined;
  /** The cancel command this Stop sent: its answer settles this Stop and never a later one for the same run. */
  cancelId: CommandId | undefined;
  /**
   * What the log showed when the sidebar's Stop was pressed (turn reduction TD4 rule 1): read only by
   * {@link ChatSessionStore.getChatPageFacts}, so a targeted sidebar Stop reads "Stopped" while the log still shows its
   * target or the run current at the press, and follows any other run. Written by a `close-chat` press and by a turn
   * request made over one; every other write keeps it.
   */
  over: StopOver | undefined;
}>;

/**
 * The stamp of TD4 rule 1. `run` names the log's current run at the press (`undefined`: the log held none); `deferred`
 * is a press before the session's first read, which matches until that read stamps it; `request` is a turn requested
 * over the Stop, which matches nothing.
 */
type StopOver =
  | Readonly<{ kind: 'run'; runId: ChatLedger['currentRunId'] }>
  | Readonly<{ kind: 'deferred' }>
  | Readonly<{ kind: 'request' }>;

/** A turn requested over a sidebar Stop: the Stop's words end there (TD4 rule 1, its third writer). */
const requestedOver: StopOver = Object.freeze({ kind: 'request' });

/** A sidebar Stop pressed before the session's first read: matched until that read stamps it (TD4 rule 1). */
const deferredOver: StopOver = Object.freeze({ kind: 'deferred' });

/**
 * An answer this page received for a command that started no run (TD3 rows 3 to 5), or a queued send that a deleted
 * chat's stopped queue no longer sends (`gone`, as L2's).
 */
type CommandOutcome = Readonly<{
  cause: 'refused' | 'nothing' | 'gone';
  commandId: HostCommand['commandId'] | undefined;
}>;

/** A pending Stop no new request can re-aim (TD2): in a take-back, or aimed at a named run. */
const fixedStop = (session: Pick<InternalSession, 'stop'>): boolean =>
  session.stop?.withdrawing !== undefined || session.stop?.target !== undefined;

/** The run whose cancel the session's Stop has sent, read afresh: an awaited answer may find the Stop let go. */
const sentCancel = (session: Pick<InternalSession, 'stop'>): string | undefined => session.stop?.cancelId;

/** Whether the composer holds nothing the person wrote, so a returned send may take it. */
const isComposerEmpty = (session: Pick<InternalSession, 'draftActorRef'>): boolean => {
  const draft = session.draftActorRef.getSnapshot().context;
  return draft.draftText === '' && draft.draftAttachments.length === 0;
};

/** Two log rows are the same row (EQ3: no ordering across devices is needed). */
const sameRowKey = (left: RowKey, right: RowKey): boolean =>
  left.leaderEpoch === right.leaderEpoch && left.sequence === right.sequence;

/** The chat's machine is admitting a gesture, holds a turn, or holds a gesture (TD1's `open` tag, MC-R28). */
const isOpen = (snapshot: ReturnType<ChatSessionActorRef['getSnapshot']>): boolean => snapshot.hasTag('open');

/** The two phases that OPEN a run and keep its project busy (I24); every other phase settles one. */
const opensRun = (phase: ProjectedRunPhase): boolean => phase === 'admitted' || phase === 'running';

/** How long a lost or refused host read may last before HA0 reports what it leaves the person with. Milliseconds. */
export const chatReadLossBoundMilliseconds = 10_000;

/** The connection failures `sendHostCommand` retries; one thrown past its bound leaves a command's effect unknown. */
const peerLossCodes: ReadonlySet<string> = new Set(['PEER_UNRESPONSIVE', 'PEER_GONE', 'PEER_CLOSED', 'CHANNEL_CLOSED']);
const retainsLiveRun = (phase: ProjectedRunPhase): boolean => opensRun(phase) || phase === 'paused';

/** A stamp written after the press (TD4 rule 1): the log's current run when it is not live, otherwise none. */
const laterStamp = (projection: ChatProjection): StopOver => {
  const run = selectCurrentRun(projection);
  /* The ledger makes a run current only at its first lifecycle row, so its phase is set; `none` as `selectRunPhase`
   * reads it. */
  return { kind: 'run', runId: run === undefined || retainsLiveRun(run.lifecycle ?? 'none') ? undefined : run.runId };
};

/** A run that has ended in the ledger: completed, failed or cancelled (a pause is not an end). */
const hasEnded = (lifecycle: string | undefined): boolean =>
  lifecycle === 'completed' || lifecycle === 'failed' || lifecycle === 'cancelled';

/* The `revision` region's three facts, as the project's route last reported them. */
const sendRevisionFacts = (ref: ChatSessionActorRef, facts: ChatRevisionFacts): void => {
  ref.send({ type: 'dirtyChanged', dirty: facts.dirty });
  ref.send({ type: 'syncState', state: facts.sync });
  if (facts.branch !== undefined) {
    ref.send({ type: 'turnFinalized', branch: facts.branch });
  }
};

/**
 * How a store creates its chat roots (MC-R4): the chat-session logic, and the clock, inspector and rejected-event
 * hook every root it creates takes. Production passes none; tests pass the harness.
 *
 * @public
 */
export type ChatSessionStoreOptions = Pick<ActorOptions<AnyActorLogic>, 'clock' | 'inspect' | 'onRejectedEvent'> &
  Readonly<{
    chatSession?: typeof chatSessionMachine;
    /**
     * Schedules the frame that publishes live-only projection changes (WP-06 frame clock, `LiveOverlay.tla`
     * `FrameClock`); returns a cancel. Defaults to the next animation frame, or a 1 s timer while the document is hidden.
     */
    frame?: (callback: () => void) => () => void;
    /**
     * The closures the store calls, given at construction (A2): the app runtime passes the project library's ports.
     * Without them the store's defaults throw until `setDependencies`.
     */
    dependencies?: Omit<ChatSessionDeps, 'client' | 'watchRecordFile'>;
    /**
     * The record client and watch the store reads its records through, which change when the root worker is replaced:
     * the store takes the current pair now and on each notice, as a `setDependencies` with a new client does.
     */
    files?: Readonly<{
      get: () => Pick<ChatSessionDeps, 'client' | 'watchRecordFile'> | undefined;
      subscribe: (listener: () => void) => () => void;
    }>;
    /**
     * The project the person is on, as focus says it (A7b): each time focus arrives at a project, its chats are bound
     * to its live session again. Focus never names a chat's project: its caller does (PV-S4, L3 D9).
     */
    focusedProject?: Readonly<{
      get: () => WorkingCopyId | undefined;
      subscribe: (listener: () => void) => () => void;
    }>;
    /**
     * Every live project's session, as the registry holds them (A7c): each run reports to the project that ran it (R2),
     * and a session that joins late is told which of its chats already have a run in flight, so `busy` still counts
     * them. The chats' machines are roots this store owns (PV-S5, L3 D10).
     */
    projectSessions?: Readonly<{
      get: () => LiveProjectSessions;
      subscribe: (listener: () => void) => () => void;
    }>;
  }>;

/** The live project sessions by project id, as the sessions registry holds them (A7c). @public */
export type LiveProjectSessions = Readonly<Record<string, ProjectSessionActorRef>>;

/** The revision facts one project's chats show (the project's route reports them). @public */
export type ChatRevisionFacts = Readonly<{
  dirty: boolean;
  sync: ChatSyncState;
  branch?: string;
}>;

/** A connection identity, distinct from an unknown connection or implicit browser placement. */
const connectionPlacement = (placement: { hostId?: string } | undefined): string | undefined =>
  placement === undefined ? undefined : placement.hostId === undefined ? 'browser' : `host:${placement.hostId}`;

type ObservedChat = {
  /** The copy's chat this observes ({@link ChatKey}); its route key is {@link ObservedChat.projectId}. */
  readonly key: ChatKey;
  projectId: WorkingCopyId;
  refs: number;
  attachment?: Actor<typeof hostAttachment>;
  /** Placement of that live connection, not the chat's desired execution. */
  placement?: { hostId: ReturnType<typeof daemonPlacementOf> };
  /** That live connection's client, which commands borrow while it is attached (WP-12 step 6, HP-06). */
  client?: ConnectedHostClient;
  /**
   * Settles once that attachment's connect has answered, or the attachment is stopped first (#2297). Until then its
   * placement is unknown, not different: a placement change waits for it before it moves the reader.
   */
  connecting?: Readonly<{ settled: Promise<void>; settle: () => void }>;
  /**
   * The host read's verified state, for a placement whose files this device does not hold (residual R1; HA3 rewrites
   * it). A local placement has none (HA2): its read is the own source's ({@link ObservedChat.ownCurrent}), and its
   * host carries only the live overlay ({@link ObservedChat.subscribed}).
   */
  status: 'unknown' | 'attached' | 'lost' | 'refused';
  /**
   * The remote read's last loss was residual R6 (a revoked or no longer paired computer), until a read attaches again.
   * The attachment keeps retrying it (D17 lives there since HA3); this is only what the chat can say.
   */
  residual?: 'R6';
  /**
   * A local placement's live overlay is subscribed (`true`), or was and is now waiting (`false`); `undefined` before
   * its first subscription. The next own read past {@link ObservedChat.overlayRedialAt} starts a waiting one again.
   */
  subscribed?: boolean;
  /**
   * Losses of the overlay since a subscription last held {@link overlayHeldMilliseconds}, and the monotonic time before
   * which it is not dialled again; `subscribedAt` is when the current subscription began.
   */
  overlayLosses?: number;
  subscribedAt?: number;
  overlayRedialAt?: number;
  /** The overlay's last loss was a coded terminal cause, not a transient one: no "Reconnecting…" over it (HA-I8). */
  overlayTerminal?: boolean;
  /** HA-I8's cause facts have held since this timer started; at {@link reconnectingCueMilliseconds} the cue shows. */
  cueTimer?: ReturnType<typeof setTimeout>;
  /** R1 holds once a remote read has stayed lost or refused for {@link reconnectingCueMilliseconds} (HA5 I6). */
  unreachable?: boolean;
  unreachableTimer?: ReturnType<typeof setTimeout>;
  cue?: boolean;
  /** Armed by a loss that is not a leadership handoff; reports it if it outlasts {@link chatReadLossBoundMilliseconds}. */
  lossReport?: ReturnType<typeof setTimeout>;
  /**
   * The agent host's code failed to load past the page's worker bound when this chat's read last met it (FP10). It
   * stays failed for the page's life, so the chat shows it whenever its session can ({@link ChatSessionStore}).
   */
  hostLoadFailure?: unknown;
  /** Whether this device reads the chat's own segment from the file (HA1): decided by the source's first pass. */
  local?: Promise<boolean>;
  /** The own segment source, while the chat is local. */
  source?: OwnSegmentSource;
  /** The source's last pass held the file: read authority that no host loss takes away (HA-I2). */
  ownCurrent?: boolean;
  /**
   * The projection's reset the own source last published into as `current`: the chat counts as read while the
   * projection keeps that reset. A transient `missing` or `not-a-chat` keeps it; only `deleted` or a stop clears it.
   */
  ownResetVersion?: number;
  /** Live (re)subscriptions on a local placement, and the one the settler last sent `attach` for (HA-I5). */
  subscriptions?: number;
  settledFor?: number;
  /** The watch on the chat's own files that wakes the source when another tab or app writes them (HA-I1). */
  ownWatch?: ObservationWatch;
  /** When the own watch was last registered: a watch that closes is registered again at most once a poll. */
  ownWatchAt?: number;
  /** The own source start in flight or running: a newer start or a stop replaces it, and an older one stands down. */
  ownStart?: symbol;
  /** Settles the pending start's locality as not local when it is stopped before its first verdict. */
  ownDecide?: (local: boolean) => void;
  /** A restart (a pick) of a chat whose own run was unsettled: it stays unsettled until the new start decides. */
  ownHeldUnsettled?: boolean;
  /** The own source's last pass found this device's saved log missing under rows it had shown (R8). */
  ownMissing?: boolean;
};

/**
 * Wait until the chat's log attachment knows where it is connected, or has none (#2297). A connect that answers or
 * fails, or an attachment stopped first, settles the wait, and a later attachment is waited for in turn.
 *
 * @param current - Reads the chat's observation now; it may be replaced while this waits.
 * @param signal - Abandons the wait once the attachment it waits for settles.
 * @returns Once no attachment is still connecting.
 */
const waitForAttachmentPlacement = async (
  current: () => ObservedChat | undefined,
  signal: AbortSignal,
): Promise<void> => {
  for (let observed = current(); observed?.connecting !== undefined; observed = current()) {
    // oxlint-disable-next-line no-await-in-loop -- each wait is for the attachment current after the one before it.
    await observed.connecting.settled;
    signal.throwIfAborted();
  }
};

/** The run IDs a Close prompt can truthfully promise to stop, and the work it cannot. @public */
export type ProjectClosePlan = Readonly<{
  stoppableRunCount: number;
  stoppableChatIds: readonly ChatId[];
  liveChatIds: readonly ChatId[];
  continuingRuns: ReadonlyArray<
    Readonly<{
      id: string;
      label: string;
      reason: 'other-build' | 'background-window';
    }>
  >;
}>;

/**
 * How a connect routes: by the chat's stored records (HA-I7), or to this build's own host (`inPage`, HA-I5's stale-run
 * `attach`).
 *
 * @public
 */
export type HostRoute = Readonly<{ inPage?: true }>;

/** One connection a project's connector opened for a chat. */
type ConnectedHostClient = Pick<AgentHostClient, 'read' | 'catchUp' | 'subscribe' | 'hostCommand' | 'close'> & {
  placement?: { hostId: ReturnType<typeof daemonPlacementOf> };
};

type ProjectHostConnector = Readonly<{
  connect: (chatId: ChatId, route?: HostRoute) => Promise<ConnectedHostClient>;
  /**
   * Where `connect` would dial for this chat now, or `undefined` when it would refuse. A command borrows the chat's
   * attachment only when this names the attachment's host; without it every command dials its own connection.
   */
  placement?: (chatId: ChatId) => Promise<{ hostId: ReturnType<typeof daemonPlacementOf> } | undefined>;
  stoppability?: (chatId: ChatId) => Promise<'stoppable' | 'other-build' | 'background-window'>;
  /** The page showed a live run's model text at `at` (T10); best effort, and only the project's host reports it. */
  presented?: (chatId: ChatId, runId: StoredRunId, at: number) => Promise<void>;
}>;

/** A client that may say when a file last changed on this device (the worker filesystem's metadata-only stat). */
type SegmentStatClient = Readonly<{
  stat?: ((path: string) => Promise<Readonly<{ mtimeMs?: number | undefined }>>) | undefined;
}>;

/**
 * When a segment last changed on this device, its modification time (XD3, round 17): the agent host's reader reads the
 * same file's, so the page and the fence measure another device's run from the one time. None without a stat or a
 * modification time; the run is then measured from when this page first read it.
 */
const receivedAtOf = async (client: SegmentStatClient, path: string): Promise<Readonly<{ receivedAt?: number }>> => {
  const mtimeMs = await client
    .stat?.(path)
    .then((stat) => stat.mtimeMs)
    .catch(() => undefined);
  return mtimeMs === undefined || mtimeMs <= 0 ? {} : { receivedAt: mtimeMs };
};

/** What a lookup asks about; `''` while no attempt is pending. */
type AttemptLookupInput = Readonly<{ attemptId: ModelAttemptId | '' }>;

/* The attempt route, asked with the page's session cookie while a chat waits on a pending model attempt (RA-R1). */
const modelAttemptLookup = createAsyncLogic<'settled' | 'waiting', AttemptLookupInput>({
  run: async ({ input, signal }) => {
    if (input.attemptId === '') {
      return 'waiting';
    }
    const answer = await lookUpModelAttempt({ apiBaseUrl: ENV.TAU_API_URL, attemptId: input.attemptId, signal });
    signal.throwIfAborted();
    return answer;
  },
});

/**
 * Whether an automatic resume's wait may still resume the run, and the ledger entry that spends it: checked again
 * when the wait ends, so a failed attempt is never resumed twice by this page.
 *
 * @param plan - The wait that ended.
 * @param now - The current time, in epoch milliseconds.
 * @returns Whether the run was resumed on the ledger.
 */
const spendAutoResume = (plan: AutoResumePlan, now: number): boolean => {
  const { runId, attempt } = plan;
  switch (plan.kind) {
    case 'rateLimit': {
      if (nextRateLimitRetry(runId, attempt) === undefined) {
        return false;
      }
      recordRateLimitAutoResume(runId, attempt);
      return true;
    }
    case 'providerUnavailable': {
      if (nextProviderUnavailableRetry(runId, attempt) === undefined) {
        return false;
      }
      recordProviderUnavailableAutoResume(runId, attempt);
      return true;
    }
    case 'modelPending': {
      if (!canAutoResumeModelPending(runId, attempt, now)) {
        return false;
      }
      recordModelPendingAutoResume(runId, attempt);
      return true;
    }
  }
};

/**
 * A chat as this store holds it: one working copy's chat (project identity blueprint, audit row 22). Two copies of one
 * project hold the same chat ids, so each session, observation and projection is held per copy, the route key its chat
 * is acquired or observed under. Keys are interned by {@link ChatKeys}, so one copy's chat is one key and a map holds
 * it by identity; a key is not a string, so it is never passed where a chat id is meant.
 */
export type ChatKey = Readonly<{ routeKey: string; chatId: ChatId }>;

/** The one key of each copy's chat, kept for the store's lifetime (a few strings per chat this tab has held). */
class ChatKeys {
  readonly #keys = new Map<ChatId, Map<string, ChatKey>>();

  public of(routeKey: string, chatId: ChatId): ChatKey {
    let copies = this.#keys.get(chatId);
    if (copies === undefined) {
      copies = new Map();
      this.#keys.set(chatId, copies);
    }
    let key = copies.get(routeKey);
    if (key === undefined) {
      key = Object.freeze({ routeKey, chatId });
      copies.set(routeKey, key);
    }
    return key;
  }
}

/** A map of copies' chats that also answers which copy last added a chat id ({@link ChatSessionStore.#keyOf}). */
class ChatKeyed<V> extends Map<ChatKey, V> {
  readonly #copies = new Map<string, ChatKey[]>();

  public override set(key: ChatKey, value: V): this {
    if (!this.has(key)) {
      this.#copies.set(key.chatId, [...(this.#copies.get(key.chatId) ?? []), key]);
    }
    return super.set(key, value);
  }

  public override delete(key: ChatKey): boolean {
    const copies = this.#copies.get(key.chatId)?.filter((copy) => copy !== key) ?? [];
    if (copies.length === 0) {
      this.#copies.delete(key.chatId);
    } else {
      this.#copies.set(key.chatId, copies);
    }
    return super.delete(key);
  }

  public override clear(): void {
    this.#copies.clear();
    super.clear();
  }

  /** The copy that most recently added this chat id and still holds it. */
  public latest(chatId: string): ChatKey | undefined {
    return this.#copies.get(chatId)?.at(-1);
  }
}

export class ChatSessionStore {
  /**
   * This device's ratings (T12, chat reconnect D11): the record on the Home filesystem and its delivery to each
   * project's hosts, owned by `chat-rating.ts`. The store keeps nothing of a rating; it only reaches the client.
   */
  public readonly ratings = new ChatRatings({
    client: () => this.#deps.client,
    lock: async (name, task) => (this.#deps.queueLock ?? withChatRatingLock)(name, task),
  });
  /*
   * Keyed by working copy and chat (audit row 22, {@link ChatKey}): two copies of one project hold the same chat ids,
   * and each copy's chat has its own session, observation, projection, reads, created-empty fact and focus. A call that
   * names the copy (`acquire`, `observe`, `removeChat`, `noteCreatedEmpty`, `focusChat`, `blurChat`, and `get`,
   * `release`, `getProjection` and `receiveHostReadAnswer` when given one) addresses that copy's chat, as does every host
   * command's answer. A call that names only the chat addresses the copy that holds it, or, while two copies hold it,
   * the copy whose session, else observation, else projection was added last ({@link ChatSessionStore.#keyOf}): the
   * chat the person most recently opened. Listeners (`subscribeChat`, `subscribeProjection`, `subscribeDraftReturned`)
   * stay per chat id: they hear every copy's change, as a reader re-reads its snapshot, and go with the last copy that
   * opens or observes the chat. Two copies have distinct keys since W7, and share chat ids only when one is a byte copy
   * of the other (held from the cloud until the person chooses). Since W8, whose per-copy rows open two copies side by
   * side on purpose, the views (`active-chat-provider`, `use-chat`, `use-agent-projections`, the turn host) read by
   * their session's `key`, so a view of one copy never reads the other copy's chat, and the turn admission and the RPC
   * ledger are keyed by it and go with that copy's session.
   */
  readonly #chatKeys = new ChatKeys();
  readonly #sessions = new ChatKeyed<InternalSession>();
  readonly #observed = new ChatKeyed<ObservedChat>();
  readonly #projectHostConnectors = new Map<string, ProjectHostConnector>();
  /** Attachment clients a command failed on; commands dial their own connection instead (WP-12 step 6). */
  readonly #retiredCommandClients = new WeakSet<ConnectedHostClient>();
  /** Steer commands this page has started to send; a composer cancel never takes their entry back. */
  readonly #handedSteers = new Set<string>();
  readonly #remoteReadVersions = new Map<ChatKey, number>();
  readonly #remoteReadCompletedVersions = new Map<ChatKey, number>();
  /** The scan version that last ended, read or failed: an empty transcript waits for it (I21). */
  readonly #remoteReadEndedVersions = new Map<ChatKey, number>();
  /** The scan version that last ended by failing: nothing was read for it. */
  readonly #remoteReadFailedVersions = new Map<ChatKey, number>();
  readonly #remoteHistoryPresence = new WeakMap<NonNullable<ChatProjection['remote']>['views'], boolean>();
  readonly #remoteObservations = new Map<ChatKey, ObservationService<void>>();
  readonly #projectRunKeys = new Map<string, string>();
  readonly #projectRunVersions = new Map<string, number>();
  readonly #chatSessionLogic: typeof chatSessionMachine;
  readonly #rootOptions: Pick<ActorOptions<AnyActorLogic>, 'clock' | 'inspect' | 'onRejectedEvent'>;
  /** The last revision facts each project reported, replayed to a chat root created after them. */
  readonly #revisionFacts = new Map<string, ChatRevisionFacts>();
  /**
   * Every live project's session, keyed by project (R2).
   *
   * One field would mean a run that settles after the person navigates away
   * reports to whichever project is on screen, and the project that actually
   * ran it stays `busy` forever — never idle-closable, never a budget
   * candidate, *Close* asking for the life of the document.
   */
  readonly #projectSessions = new Map<WorkingCopyId, ProjectSessionActorRef>();
  /** One unread record per project (D2, D9), kept for the store's lifetime. */
  readonly #unreadRecords = new Map<string, UnreadRecord>();
  /**
   * A released chat's record actor, still writing. A reacquired session reads
   * its record only after this settles, so it never reads what is about to be
   * overwritten.
   */
  readonly #composerDrains = new Map<ChatKey, Promise<void>>();
  /** Live owners pin projections; a bounded inactive cache preserves recent warm navigation. */
  readonly #projections = new ChatKeyed<Actor<typeof chatProjectionLogic>>();
  /** The pending frame of each chat whose projection holds a live-only change not yet published (WP-06). */
  readonly #projectionFrames = new Map<ChatKey, () => void>();
  readonly #frame: (callback: () => void) => () => void;
  readonly #inactiveProjections = new ChatKeyed<{
    projectId: WorkingCopyId;
    actor: Actor<typeof chatProjectionLogic>;
    weight: number;
  }>();
  readonly #deletedProjections = new WeakSet<Actor<typeof chatProjectionLogic>>();
  /**
   * A remote placement's host read answer, not the projection's initially empty cursor, proves this chat's log was
   * checked. A local placement's proof is its own source's file read ({@link ChatSessionStore.#logRead}).
   */
  readonly #answeredLogReads = new Set<ChatKey>();
  /** Chats whose HA-I5 stale-run `attach` to this build's own host is in flight: one at a time. */
  readonly #inPageAttaching = new Set<ChatKey>();
  /**
   * Chats this tab created empty whose log has not answered yet: a session for one, the first or one re-created after a
   * dispose, starts with its transcript settled `empty` (I21).
   */
  readonly #createdEmpty = new Set<ChatKey>();
  /** Display eligibility for the existing validated projection; never command or read authority. */
  readonly #validatedDisplays = new WeakMap<
    Actor<typeof chatProjectionLogic>,
    Readonly<{
      views: ChatProjection['views'];
      remote: ChatProjection['remote'];
      resetVersion: number;
      sourceGeneration: string | undefined;
    }>
  >();
  /** The copy's chat the person has in front of them (R3, audit row 22); only it counts as attended. */
  #focusedChat: ChatKey | undefined;
  readonly #membershipTopic = new Topic<void>({ name: 'ChatSessionStore.membership' });
  /** Any chat's unread answer may have moved (PV-S8). */
  readonly #unreadTopic = new Topic<void>({ name: 'ChatSessionStore.unread' });
  readonly #chatTopics = new Map<string, Topic<void>>();
  /** Per-chat listeners told when a stopped send's message is back in the composer. */
  readonly #draftReturnTopics = new Map<string, Topic<void>>();
  readonly #messagePresentations = new Map<ChatKey, CachedMessagePresentation>();
  readonly #historicalUsage = new Map<ChatKey, Readonly<{ projection: ChatProjection; result: ChatHistoricalUsage }>>();
  #foreignReadsActive = 0;
  readonly #foreignReadWaiters: Array<() => void> = [];
  /** Readers of one chat's projection (PV-S9). */
  readonly #projectionTopics = new Map<string, Topic<void>>();
  #snapshot: readonly string[] = [];
  /**
   * Coalesces membership notifications onto a microtask so an `acquire`/
   * `release` triggered during another component's render (e.g. the React
   * `useChatSession` lazy initializer) never schedules a `setState` on a
   * concurrently-rendering subscriber. Without this, `<ProjectChatRpcBindings>`'s
   * `useSyncExternalStore` would wake mid-render of `<SessionBackedActiveChatProvider>`
   * and React would log the "Cannot update a component while rendering a
   * different component" warning. Snapshot mutation stays synchronous so
   * `getSnapshot` callers always observe the latest membership.
   */
  #membershipNotifyScheduled = false;
  // Default deps throw until construction or `setDependencies` supplies them.
  // Stored as a single object so swaps are atomic (no torn reads).
  #deps: ChatSessionDeps = {
    async getChat() {
      throw new Error('ChatSessionStore: getChat not provided');
    },
    chatRecordsOf() {
      throw new Error('ChatSessionStore: chatRecordsOf not provided');
    },
    client: {
      readFile: missingClient,
      writeFile: missingClient,
      exists: missingClient,
      readdir: missingClient,
      unlink: missingClient,
      rmdir: missingClient,
    },
  };

  public constructor(options: ChatSessionStoreOptions = {}) {
    const { chatSession, dependencies, files, focusedProject, frame, projectSessions, ...rootOptions } = options;
    this.#frame = frame ?? nextFrame;
    if (dependencies !== undefined) {
      this.#deps = { ...this.#deps, ...dependencies };
    }
    if (files !== undefined) {
      const current = (): Partial<Pick<ChatSessionDeps, 'client' | 'watchRecordFile'>> => files.get() ?? {};
      this.#deps = { ...this.#deps, ...current() };
      files.subscribe(() => {
        this.setDependencies({ ...this.#deps, ...current() });
      });
    }
    /* One admission per chat; the project-scoped connector owns log attachment. */
    this.#chatSessionLogic =
      chatSession ??
      chatSessionMachine.provide({
        actors: {
          /* The unpublished admission is the page's own refusal: stamped here, where the gesture and the error are both
           * in hand (TD4 rule 3). The turn host's refusals are stamped by the host and pass through. */
          admitTurn: fromSafeAsync<ChatTurnAdmitted, ChatTurnAdmissionInput>(async ({ input, signal }) => {
            try {
              return await admitChatTurn(input, signal);
            } catch (error) {
              if (error instanceof ChatTurnUnpublishedError) {
                this.#refuseUnpublishedAdmission(input, error);
              }
              throw error;
            }
          }),
          lookUpModelAttempt: modelAttemptLookup,
        },
      });
    this.#rootOptions = rootOptions;
    if (projectSessions !== undefined) {
      const follow = (): void => {
        const live = projectSessions.get();
        for (const projectId of this.#projectSessions.keys()) {
          if (live[projectId] === undefined) {
            this.#bindProjectSession(projectId, undefined);
          }
        }
        for (const [key, ref] of Object.entries(live)) {
          const projectId = routeIdOrUndefined(key);
          if (projectId !== undefined && this.#projectSessions.get(projectId) !== ref) {
            this.#bindProjectSession(projectId, ref);
          }
        }
      };
      follow();
      projectSessions.subscribe(follow);
    }
    if (focusedProject !== undefined) {
      let focused = focusedProject.get();
      this.#bindFocusedProject(focused);
      focusedProject.subscribe(() => {
        const next = focusedProject.get();
        if (next !== focused) {
          focused = next;
          this.#bindFocusedProject(next);
        }
      });
    }
    // E2E reads the same owner that drives the sidebar. Keeping this bridge
    // debug-only makes a liveness failure report the store's cache facts
    // and the project actors' run sets instead of guessing from labels.
    if (Reflect.has(globalThis, 'window') && ENV.TAU_DEBUG) {
      (globalThis as ChatSessionLivenessDebugGlobal).__TAU_CHAT_SESSION_LIVENESS__ = () => this.getLivenessSnapshot();
    }
  }

  /** Debug-only projection of the facts that authoritatively drive `busy`. */
  public getLivenessSnapshot(): ChatSessionLivenessSnapshot {
    return {
      projects: Object.fromEntries(
        [...this.#projectSessions].map(([projectId, ref]) => [projectId, [...ref.getSnapshot().context.runs]]),
      ),
      chats: Object.fromEntries(
        [...this.#sessions].map(([key, session]) => {
          const state = session.stateActorRef.getSnapshot();
          const projection = this.#projectionContext(key);
          return [
            key.chatId,
            {
              projectId: session.projectId,
              status: session.status,
              phase: projection === undefined ? 'none' : selectRunPhase(projection),
              machineState: state.value,
              activeRunId: selectChatTurn(state)?.runId,
            },
          ];
        }),
      ),
    };
  }

  /**
   * Update the closures the store invokes on behalf of every session. Safe to
   * call on every render — closures are read through `this.#deps` at call
   * time, so swapping never tears in-flight work.
   */
  /**
   * Ask the chat's project to pull its remote now (XD3, round 18), for another device's run on the chat that awaits a
   * pull (`selectRunElsewhereAwaitsPull`). What the pull brings reaches the projection as any sync does, and so does
   * its answer (round 27): where this device cannot pull the chat, no pull can show the run abandoned, so it no longer
   * holds the chat (`selectRunElsewhere`), as the host's fence reads the same answer. A pull that fails is no evidence
   * that this device cannot pull.
   *
   * @param chatId - The chat.
   * @returns Once the pull has answered.
   */
  public async requestRemotePull(chatId: ChatId | ChatKey): Promise<void> {
    const key = this.#keyOf(chatId);
    const projectId = this.#sessions.get(key)?.projectId ?? this.#observed.get(key)?.projectId;
    const pull = this.#deps.pullRemote;
    if (projectId === undefined || pull === undefined) {
      return;
    }
    const pulls = await pull(projectId, key.chatId).catch(() => true);
    this.#projections.get(key)?.send({ type: 'pulls', pulls });
  }

  public setDependencies(deps: ChatSessionDeps): void {
    const replaced = deps.client !== this.#deps.client || deps.watchRecordFile !== this.#deps.watchRecordFile;
    this.#deps = deps;
    if (replaced) {
      for (const [key, observation] of this.#remoteObservations) {
        observation.dispose();
        this.#invalidateRemoteRead(key);
      }
      this.#remoteObservations.clear();
      // The provider mirrors ports during render; native acquisition happens
      // after that pass and captures the final capability incarnation.
      queueMicrotask(() => {
        for (const [key, chat] of this.#observed) {
          this.#startRemoteObservation(key, chat.projectId);
        }
        for (const [key, chat] of this.#sessions) {
          this.#startRemoteObservation(key, chat.projectId);
        }
        /* The own watch follows the same capability incarnation (HA-I1). */
        for (const [key, chat] of this.#observed) {
          if (chat.source !== undefined) {
            this.#watchOwnFiles(key.chatId, chat);
            chat.source.wake();
          }
        }
      });
    }
  }

  /** Observe a listed chat's log without acquiring its SDK transcript or composer. @public */
  public observe(chatId: ChatId, projectId: WorkingCopyId): () => void {
    // The registration probe, and a chat this tab already crashed on, is not owned by one project.
    if (isUnownedChatObservation(chatId)) {
      return () => undefined;
    }
    /* This copy's chat (audit row 22): another copy observing the same chat id holds another key. */
    const key = this.#keyOf(chatId, projectId);
    this.#inactiveProjections.delete(key);
    const existing = this.#observed.get(key);
    const observed: ObservedChat = existing ?? { key, projectId, refs: 0, status: 'unknown' };
    observed.refs += 1;
    if (existing === undefined) {
      this.#observed.set(key, observed);
      this.#projectionOf(key);
      if (!this.#startRemoteObservation(key, projectId)) {
        void this.#refreshRemoteSegmentsSafely(chatId, projectId);
      }
      observed.local = this.#startOwnSource(key, observed);
      this.#startObservedAttachment(key, observed);
      this.#notifyMembership();
    }
    return () => {
      observed.refs -= 1;
      if (observed.refs > 0 || this.#observed.get(key) !== observed) {
        return;
      }
      this.#stopObservedAttachment(key, observed);
      this.#stopOwnSource(observed);
      this.#observed.delete(key);
      clearTimeout(observed.cueTimer);
      clearTimeout(observed.unreachableTimer);
      this.#stopRemoteObservationIfUnused(key);
      if (!this.#sessions.has(key)) {
        this.#historicalUsage.delete(key);
      }
      this.#retireProjection(key, projectId);
      this.#notifyMembership();
      this.#refreshProjectRuns(projectId);
    };
  }

  /** IDs whose projection is observed for this project, including unopened chats. @public */
  public observedChatIdsOf(projectId: WorkingCopyId): readonly ChatId[] {
    return [...this.#observed].filter(([, chat]) => chat.projectId === projectId).map(([key]) => key.chatId);
  }

  /** Refold fetched foreign log files into the one transcript projection; never cache their bytes in chat.json. @public */
  public async refreshRemoteSegments(chatId: ChatId, projectId: WorkingCopyId): Promise<void> {
    const key = this.#keyOf(chatId, projectId);
    const observation = this.#remoteObservations.get(key);
    if (observation === undefined) {
      await this.#readRemoteSegments(key, projectId);
      return;
    }
    observation.invalidate();
    await new Promise<void>((resolve, reject) => {
      let unsubscribe = (): void => undefined;
      const check = (): void => {
        const snapshot = observation.getSnapshot();
        if (snapshot.status === 'ready' || snapshot.status === 'closed') {
          unsubscribe();
          resolve();
        } else if (snapshot.status === 'error') {
          unsubscribe();
          reject(new Error(snapshot.error));
        }
      };
      unsubscribe = observation.subscribe(check);
      check();
    });
  }

  /** Publish the active project's real W6 connector to every listed chat. @public */
  public publishProjectHostConnector(
    projectId: WorkingCopyId,
    connect: ProjectHostConnector['connect'],
    extras: Pick<ProjectHostConnector, 'placement' | 'stoppability' | 'presented'> = {},
  ): () => void {
    const connector = { connect, ...extras };
    this.#projectHostConnectors.set(projectId, connector);
    this.#projectRunKeys.delete(projectId);
    this.#refreshProjectRuns(projectId);
    for (const [key, observed] of this.#observed) {
      if (observed.projectId !== projectId) {
        continue;
      }
      this.#stopObservedAttachment(key, observed);
      this.#projectionTopics.get(key.chatId)?.emit();
      this.#startObservedAttachment(key, observed);
    }
    for (const session of this.#sessions.values()) {
      if (session.projectId === projectId) {
        this.startPendingSeed(session.key);
        /* A Stop pressed while no host was attached owes its cancel; one already sent is not sent again. */
        if (
          session.stop !== undefined &&
          session.stop.sent === undefined &&
          session.stop.withdrawing === undefined &&
          !session.commandInFlight
        ) {
          void this.#cancelSessionRun(session);
        }
      }
    }
    return () => {
      if (this.#projectHostConnectors.get(projectId) !== connector) {
        return;
      }
      this.#projectHostConnectors.delete(projectId);
      this.#projectRunKeys.delete(projectId);
      this.#refreshProjectRuns(projectId);
      for (const [key, observed] of this.#observed) {
        if (observed.projectId === projectId) {
          this.#stopObservedAttachment(key, observed);
        }
      }
      for (const chatId of this.observedChatIdsOf(projectId)) {
        this.#projectionTopics.get(chatId)?.emit();
      }
    };
  }

  /**
   * Resolve a listed chat's execution as this device places it, without acquiring its SDK session.
   *
   * @public
   */
  public async getChatExecution(chatId: ChatId | ChatKey): Promise<CadAgentExecution | undefined> {
    const settings = await this.getChatHostSettings(chatId);
    return settings?.activeExecution;
  }

  /**
   * Read a listed chat's host bootstrap choices without acquiring an SDK session.
   *
   * The execution is the chat record's, with this device's own placement for the chat (its composer record) put
   * back on it, so the read connector observes the host this device runs the chat on.
   *
   * @public
   */
  public async getChatHostSettings(
    chatId: ChatId | ChatKey,
    route?: HostRoute,
  ): Promise<Pick<ChatEntity, 'activeExecution' | 'activeKernel' | 'kernelPreference'> | undefined> {
    const key = this.#keyOf(chatId);
    /* HA-I5's stale-run `attach` goes to this build's own host, whatever the records say. */
    const inPage = route?.inPage === true;
    const session = this.#sessions.get(key);
    /* The project it is open or observed in names the chat's working copy; with neither, nothing is read. */
    const projectId = session?.projectId ?? this.#observed.get(key)?.projectId;
    if (projectId === undefined) {
      return undefined;
    }
    const chat = await this.#deps.getChat(key.chatId, projectId);
    if (chat === undefined) {
      return undefined;
    }
    /* An open session's placement is the newest: its composer record write may not have landed yet. While an own run
     * is unsettled the pick is deferred (HA-I7), so the stored records still name the run's executor. */
    const live = session?.persistenceActorRef.getSnapshot().context;
    const placement = inPage
      ? undefined
      : live?.activeChatId === key.chatId &&
          !live.isLoadingChat &&
          live.loadError === undefined &&
          !this.#ownRunUnsettled(key)
        ? chatPlacementOf(live.activeExecution)
        : /* This device's placement is its working copy's composer record: the route, never the record's project (I3). */
          await this.#storedPlacement(projectId, key.chatId);
    return {
      activeExecution: withChatPlacement(chat.activeExecution, placement),
      activeKernel: chat.activeKernel,
      kernelPreference: chat.kernelPreference,
    };
  }

  /** Cancel the log's current run, including an unopened listed chat; no SDK session is acquired. @public */
  public async cancelProjectedRun(chatId: ChatId | ChatKey): Promise<'stopped' | 'continuing' | 'absent'> {
    const key = this.#keyOf(chatId);
    const projection = this.#projectionContext(key);
    if (projection === undefined || !selectCaughtUp(projection)) {
      return 'absent';
    }
    const run = selectCurrentRun(projection);
    const runId = run === undefined ? undefined : commandableRunId(run.runId);
    if (run === undefined || runId === undefined || !opensRun(selectRunPhase(projection))) {
      return 'absent';
    }
    if (run.opaque || projection.ledger.newerHistory) {
      return 'continuing';
    }
    const projectId = this.#sessions.get(key)?.projectId ?? this.#observed.get(key)?.projectId;
    const connector = projectId === undefined ? undefined : this.#projectHostConnectors.get(projectId);
    if (connector === undefined) {
      throw new Error(`Chat ${key.chatId} has no live host connector.`);
    }
    const command: HostCommand = {
      type: 'cancel',
      commandId: generateCommandId(),
      payload: { chatId: commandableChatIdOf(key.chatId), runId },
    };
    logStop(command, 'project-close');
    const answer = await this.#sendHostCommandFor(key)(async () => this.#connectForCommand(key, connector), command);
    if (answer.status === 'refused') {
      if (
        answer.code === 'LEADER_VERSION_MISMATCH' ||
        answer.code === 'WRITER_LOCKED' ||
        answer.code === 'RUN_UNREADABLE'
      ) {
        return 'continuing';
      }
      throw refusalError(answer);
    }
    return 'stopped';
  }

  /**
   * Add a message to the chat's running Tau turn, which reads it before its next step.
   *
   * Only a native run takes steering; an external agent's turn refuses it.
   *
   * @param chatId - The chat.
   * @param message - The text to add.
   * @returns `true` when the host accepted the message into the running turn.
   * @public
   */
  public async steerProjectedRun(chatId: ChatId | ChatKey, message: string): Promise<boolean> {
    const key = this.#keyOf(chatId);
    const projection = this.#projectionContext(key);
    if (projection === undefined || !selectCaughtUp(projection)) {
      return false;
    }
    const run = selectCurrentRun(projection);
    const runId = run === undefined ? undefined : commandableRunId(run.runId);
    if (run?.kind !== 'tau' || runId === undefined || !opensRun(selectRunPhase(projection))) {
      return false;
    }
    const projectId = this.#sessions.get(key)?.projectId ?? this.#observed.get(key)?.projectId;
    const connector = projectId === undefined ? undefined : this.#projectHostConnectors.get(projectId);
    if (connector === undefined) {
      return false;
    }
    const answer = await this.#sendHostCommandFor(key)(async () => this.#connectForCommand(key, connector), {
      type: 'steer',
      commandId: generateCommandId(),
      payload: { chatId: commandableChatIdOf(key.chatId), runId, message },
    });
    return answer.status !== 'refused';
  }

  /** Answer only an interrupt the caught-up host log still holds, including after reload. @public */
  public async respondToProjectedApproval(
    chatId: ChatId | ChatKey,
    interruptId: InterruptId,
    decision: Readonly<{
      approved: boolean;
      reason?: string;
      optionId?: string;
    }>,
  ): Promise<boolean> {
    const key = this.#keyOf(chatId);
    const projection = this.#projectionContext(key);
    if (projection === undefined || !selectCaughtUp(projection)) {
      return false;
    }
    const run = selectCurrentRun(projection);
    const runId = run === undefined ? undefined : commandableRunId(run.runId);
    if (run === undefined || runId === undefined || selectOpenInterrupts(projection)[interruptId] === undefined) {
      return false;
    }
    const projectId = this.#sessions.get(key)?.projectId ?? this.#observed.get(key)?.projectId;
    const connector = projectId === undefined ? undefined : this.#projectHostConnectors.get(projectId);
    if (connector === undefined) {
      throw new Error(`Chat ${key.chatId} has no live host connector.`);
    }
    const answer = await this.#sendHostCommandFor(key)(async () => this.#connectForCommand(key, connector), {
      type: 'resolve-interrupt',
      commandId: generateCommandId(),
      payload: {
        chatId: commandableChatIdOf(key.chatId),
        runId,
        interruptId: interruptIdSchema.parse(interruptId),
        outcome: decision.approved ? 'approved' : 'denied',
        ...(decision.optionId === undefined ? {} : { optionId: decision.optionId }),
        ...(decision.reason === undefined ? {} : { payload: { reason: decision.reason } }),
      },
    });
    if (answer.status === 'refused') {
      throw refusalError(answer);
    }
    if (answer.effect !== 'durable') {
      return false;
    }
    if (decision.approved && run.kind === 'tau') {
      const resumed = await this.#sendHostCommandFor(key)(async () => this.#connectForCommand(key, connector), {
        type: 'resume',
        commandId: generateCommandId(),
        payload: { chatId: commandableChatIdOf(key.chatId), runId },
      });
      if (resumed.status === 'refused' && resumed.code !== 'INTERRUPT_PENDING') {
        throw refusalError(resumed);
      }
    }
    return true;
  }

  /** Classify every observed live run before Close asks, without sending a command or taking a lock. @public */
  public async getProjectClosePlan(projectId: WorkingCopyId): Promise<ProjectClosePlan> {
    const version = (this.#projectRunVersions.get(projectId) ?? 0) + 1;
    this.#projectRunVersions.set(projectId, version);
    const connector = this.#projectHostConnectors.get(projectId);
    const entries = await Promise.all(
      this.observedChatIdsOf(projectId).map(async (chatId) => {
        const key = this.#keyOf(chatId, projectId);
        const projection = this.#projectionContext(key);
        if (projection === undefined || !selectCaughtUp(projection) || !opensRun(selectRunPhase(projection))) {
          return undefined;
        }
        const run = selectCurrentRun(projection);
        if (run === undefined) {
          return undefined;
        }
        const reason =
          run.opaque || projection.ledger.newerHistory
            ? 'other-build'
            : await connector?.stoppability?.(chatId).catch((): 'background-window' => 'background-window');
        const current = this.#projectionContext(key);
        if (
          current === undefined ||
          !selectCaughtUp(current) ||
          !opensRun(selectRunPhase(current)) ||
          selectCurrentRun(current)?.runId !== run.runId
        ) {
          return undefined;
        }
        if (reason === 'stoppable') {
          return { chatId, runId: run.runId, reason };
        }
        const chat = await this.#deps.getChat(chatId, projectId).catch(() => undefined);
        return {
          chatId,
          runId: run.runId,
          reason: reason ?? 'background-window',
          label: chat?.name.length ? chat.name : `Chat ${chatId}`,
        };
      }),
    );
    const live = entries.filter((entry) => entry !== undefined);
    const stoppable = live.filter((entry) => entry.reason === 'stoppable');
    const plan = {
      stoppableRunCount: stoppable.length,
      stoppableChatIds: stoppable.map((entry) => entry.chatId),
      liveChatIds: live.map((entry) => entry.chatId),
      continuingRuns: live.flatMap((entry) =>
        entry.reason === 'stoppable' ? [] : [{ id: entry.runId, label: entry.label, reason: entry.reason }],
      ),
    };
    if (this.#projectRunVersions.get(projectId) === version) {
      this.#publishProjectRunPlan(projectId, plan);
    }
    return plan;
  }

  /** Refresh an idle live transcript from the host projection, never from chat-record metadata. */
  public async refreshFromStorage(chatId: ChatId | ChatKey): Promise<void> {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (session === undefined) {
      return;
    }
    const source = this.#projectionContext(key);
    if (
      session.status !== 'ready' ||
      session.commandInFlight ||
      (source !== undefined && retainsLiveRun(selectRunPhase(source)))
    ) {
      session.refreshDeferred = true;
      return;
    }
    session.refreshDeferred = false;
    await this.#refreshRemoteSegmentsSafely(key.chatId, session.projectId);
    if (this.#sessions.get(key) !== session) {
      return;
    }
    const projection = this.#projectionContext(key);
    if (
      projection !== undefined &&
      selectCaughtUp(projection) &&
      !retainsLiveRun(selectRunPhase(projection)) &&
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- A dispatch can change status while the storage await is pending.
      session.status === 'ready' &&
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- Admission can begin while the storage await is pending.
      !session.commandInFlight
    ) {
      this.#presentTranscript(session, projection);
    }
  }

  /** Record one accepted user action independently of transcript persistence. */
  public async touchChatRecency(chatId: ChatId | ChatKey, requestedAt: number): Promise<ChatEntity | undefined> {
    const key = this.#keyOf(chatId);
    /* The recency of the chat in the working copy it is open or observed in; with neither, there is none to touch. */
    const projectId = this.#sessions.get(key)?.projectId ?? this.#observed.get(key)?.projectId;
    if (projectId === undefined) {
      return undefined;
    }
    /* Its callers touch it and move on (a taken gesture, a resume): a write that fails is reported, never unhandled. */
    try {
      return await this.#deps.chatRecordsOf(projectId).touchChatRecency(key.chatId, requestedAt);
    } catch (error) {
      console.warn('[ChatSessionStore] chat recency could not be recorded', key.chatId, error);
      return undefined;
    }
  }

  /**
   * Retain one chat and bind its state actor to its owning live project.
   *
   * @param chatId - Chat to hydrate.
   * @param projectId - The chat's project, from its caller: focus never names it (PV-S4, L3 D9).
   * @returns The retained chat session.
   */
  public acquire(chatId: ChatId, projectId: WorkingCopyId): ChatSession {
    /* One session per working copy (audit row 22): this copy's chat, whatever another copy holds under its id. */
    const key = this.#keyOf(chatId, projectId);
    this.#inactiveProjections.delete(key);
    const existing = this.#sessions.get(key);
    if (existing) {
      existing.viewRefcount += 1;
      existing.offerChatWaits();
      return existing;
    }

    const session = this.#createSession(key, projectId);
    this.#sessions.set(key, session);
    session.messageQueueRef.start();
    session.observationRelease = this.observe(chatId, projectId);
    // A read the host refused before this session existed answers nothing more: the load has settled (I21).
    if (this.#observed.get(key)?.status === 'refused') {
      this.#latchUnreadTranscript(session);
    }
    // A retained sidebar observation may already be caught up and emit no new answer.
    this.#syncProjection(key);
    // Nor will a foreign watch that closed before this session existed: its load may already have settled (I21).
    this.#latchIfForeignScanLost(key);
    // The root bound before the session was registered; its first read of the chat's waits is now.
    session.offerChatWaits();
    this.#refreshSnapshot();
    this.#notifyMembership();
    return session;
  }

  public release(chatId: ChatId | ChatKey): void {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (!session) {
      return;
    }
    session.viewRefcount -= 1;
    // An unviewed chat resumes nothing on its own: its wait ends unspent, and is offered again on return.
    session.offerChatWaits();
    this.#disposeIfUnreferenced(session);
  }

  /**
   * Prepare a warm view handoff using the existing metadata and projected transcript owners.
   * Cold or incomplete log projections keep their existing loading behavior; a failed read is
   * also a completed handoff, preserving the existing metadata error and transcript warning behavior.
   *
   * @param chatId - An acquired destination chat.
   * @param signal - Cancels a superseded view without retaining its metadata subscription.
   */
  public async preparePresentation(chatId: ChatId | ChatKey, signal: AbortSignal): Promise<void> {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (session === undefined) {
      return;
    }
    try {
      await waitFor(session.persistenceActorRef, (snapshot) => !snapshot.context.isLoadingChat, { signal });
    } catch (error) {
      if (!signal.aborted) {
        logFacts('warn', '[ChatSessionStore] handoff metadata could not be prepared', {
          chatId: key.chatId,
          ...presentationErrorFacts(error),
        });
      }
    }
  }

  /**
   * Note a chat this tab has just created with no messages, before it is opened: its transcript is `empty` at once
   * rather than `loading` until its log answers (I21, plan A12). A later log answer with turns still shows them.
   *
   * @param routeKey - The working copy that created it: the route key its sessions open under (audit row 22).
   * @param chatId - The new chat.
   * @public
   */
  public noteCreatedEmpty(routeKey: string, chatId: ChatId): void {
    const key = this.#keyOf(chatId, routeKey);
    const session = this.#sessions.get(key);
    if (session === undefined) {
      this.#createdEmpty.add(key);
    } else {
      this.#latchTranscriptSettled(session);
    }
  }

  public get(chatId: ChatId | ChatKey): ChatSession | undefined {
    const key = this.#keyOf(chatId);
    return this.#sessions.get(key);
  }

  /**
   * The chat's transcript as the fold has it now, ahead of the throttled `messages` subscribers see (D-UI-10). For a
   * gesture's admission and checks, which must not act on a transcript up to one throttle window old.
   *
   * @param chatId - A chat with a live session.
   * @returns Its folded transcript, or none without a session.
   * @public
   */
  public getCurrentTranscript(chatId: ChatId | ChatKey): readonly MyUIMessage[] {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    return session === undefined ? [] : this.#displayedTranscript(session);
  }

  /** Stable structural and command selections, rebuilt from message identity: any message the fold changed is new. */
  public getMessagePresentation(chatId: ChatId | ChatKey): MessagePresentation {
    const key = this.#keyOf(chatId);
    const messages = this.#sessions.get(key)?.messages;
    if (messages === undefined) {
      return emptyMessagePresentation;
    }
    const cached = this.#messagePresentations.get(key);
    const next = presentMessages(messages, cached, key.chatId);
    this.#messagePresentations.set(key, next);
    return next;
  }

  public list(): readonly string[] {
    return this.#snapshot;
  }

  public subscribeMembership(listener: () => void): () => void {
    return this.#membershipTopic.subscribe(listener);
  }

  public subscribeChat(chatId: ChatId, listener: () => void): () => void {
    return this.#addPerChatListener({ bucket: this.#chatTopics, namePrefix: 'chat', chatId, listener });
  }

  /**
   * The chat's projection of its log (PV-S9), for a render-safe read through `useSyncExternalStore`.
   *
   * @param chatId - The chat.
   * @returns Its projection, or `undefined` before this page read any of its log.
   * @public
   */
  public getProjection(chatId: ChatId | ChatKey): ChatProjection | undefined {
    const key = this.#keyOf(chatId);
    return this.#projectionContext(key);
  }

  /**
   * Derive exact usage from the merged host log's fold (T3), cached per projected snapshot. The fold is synchronous, so
   * a summary is the log's as of this call; a deleted chat has none.
   */
  public async getHistoricalUsage(chatId: ChatId | ChatKey): Promise<ChatHistoricalUsage> {
    const key = this.#keyOf(chatId);
    const actor = this.#projections.get(key);
    if (actor !== undefined && this.#deletedProjections.has(actor)) {
      throw new Error('Chat usage projection superseded.');
    }
    const projection = this.#projectionContext(key);
    if (projection === undefined || !selectCaughtUp(projection)) {
      return usageOf(this.#sessions.get(key)?.messages ?? []);
    }
    const cached = this.#historicalUsage.get(key);
    if (
      cached !== undefined &&
      cached.projection.views === projection.views &&
      cached.projection.remote?.digest === projection.remote?.digest
    ) {
      return cached.result;
    }
    const result = usageOf(selectTranscript(projection));
    this.#historicalUsage.set(key, { projection, result });
    return result;
  }

  /** Fold one host read answer; the attachment and deterministic test readers share this projection ingress. @internal */
  public receiveHostReadAnswer(chatId: ChatId | ChatKey, answer: ChatProjectionReadAnswer): void {
    const key = this.#keyOf(chatId);
    const currentActor = this.#projections.get(key);
    const deleted = currentActor !== undefined && this.#deletedProjections.has(currentActor);
    const cursor = this.#projectionContext(key)?.ledger.position.cursor ?? 0;
    if (
      answer.status === 'batch' &&
      !deleted &&
      answer.cursor === cursor &&
      answer.nextCursor === cursor + answer.events.length &&
      answer.endCursor >= answer.nextCursor
    ) {
      this.#answeredLogReads.add(key);
      const observed = this.#observed.get(key);
      /* A local placement keeps no attachment state (HA2): its read is the own source's. */
      if (observed !== undefined && observed.ownStart === undefined) {
        observed.status = 'attached';
      }
    } else if (answer.status === 'refused') {
      const actor = this.#projections.get(key);
      if (actor !== undefined) {
        this.#validatedDisplays.delete(actor);
      }
      this.#answeredLogReads.delete(key);
      const session = this.#sessions.get(key);
      if (session !== undefined) {
        session.seedLocalLogEmpty = false;
        session.seedLocalLogCheck = undefined;
      }
      const observed = this.#observed.get(key);
      if (observed !== undefined && observed.ownStart === undefined) {
        observed.status = answer.reason === 'unreadable' ? 'refused' : 'lost';
      }
      if (answer.reason === 'unreadable' && session !== undefined && observed?.ownStart === undefined) {
        // Nothing answers a refused read: its load has settled, and a later reattach does not unsettle it. A local
        // placement has no such latch (HA2): its own source reads the file again on the next wake.
        this.#latchUnreadTranscript(session);
        this.#releaseRefusedRun(session);
      }
    }
    this.#foldHostAnswer(key, answer);
    this.#latchIfForeignScanLost(key);
    /* R1's hold follows the read's status even when the answer leaves the projection as it was (HA5 I6). */
    this.#refreshReconnecting(key);
    /* An answer that folds nothing new still makes the log read (TD1). */
    const answered = this.#sessions.get(key);
    if (answered !== undefined) {
      this.#noteLogRead(answered);
    }
    // A verified empty batch can leave the reducer unchanged while establishing read authority.
    if (answer.status === 'batch' && answer.events.length === 0) {
      this.#syncProjection(key);
      this.#unreadTopic.emit();
    }
    this.startPendingSeed(key);
  }

  /** Fold one live model event as the host attachment does; the ingress for deterministic readers. @internal */
  public receiveHostLiveEvent(chatId: ChatId | ChatKey, event: AgentLiveEvent): void {
    const key = this.#keyOf(chatId);
    this.#projectionOf(key).send({ type: 'live', event });
  }

  /**
   * Whether this page has read the chat's log, never a run lifecycle. A local placement keeps no attachment state
   * (HA2): it reads `attached` once its own source read the file (HA-I1), and `unknown` before; only a remote
   * placement's host read is ever `lost` or `refused`. ponytail: kept for its readers outside the store, which ask only
   * whether the log was read; it goes with them.
   *
   * @public
   */
  public getAttachmentStatus(chatId: ChatId | ChatKey): ObservedChat['status'] {
    const key = this.#keyOf(chatId);
    const observed = this.#observed.get(key);
    if (observed?.ownStart !== undefined) {
      return this.#logRead(key) ? 'attached' : 'unknown';
    }
    return observed?.status ?? 'unknown';
  }

  /**
   * Residual R6 on a remote placement: its computer was revoked (4003) or is no longer paired (`HOST_NOT_PAIRED`),
   * so only pairing it again lets the chat go on. Held from that loss until a read attaches; the read keeps retrying.
   *
   * @public
   */
  public getRemoteResidual(chatId: ChatId | ChatKey): 'R6' | undefined {
    const key = this.#keyOf(chatId);
    return this.#observed.get(key)?.residual;
  }

  /**
   * Residual R1: the computer a remote placement's latest turns are on, while this device cannot read them (its read
   * was lost or refused). `undefined` for a local placement, before a first read, while attached, and under R6.
   *
   * @param chatId - The chat.
   * @returns The computer (its host id when the connection named one), or `undefined`.
   * @public
   */
  public getUnreachableComputer(chatId: ChatId | ChatKey): Readonly<{ hostId: AgentHostId | undefined }> | undefined {
    const key = this.#keyOf(chatId);
    const observed = this.#observed.get(key);
    return observed?.unreachable === true && unreadable(observed) ? { hostId: observed.placement?.hostId } : undefined;
  }

  /**
   * Residual R8: this device's saved log of a chat it had shown is missing while its record is present (HA-I3a).
   *
   * @param chatId - The chat.
   * @returns `R8`, or `undefined`.
   * @public
   */
  public getOwnResidual(chatId: ChatId | ChatKey): 'R8' | undefined {
    const key = this.#keyOf(chatId);
    return this.#observed.get(key)?.ownMissing === true ? 'R8' : undefined;
  }

  /**
   * Whether this device reads the chat from its own files (HA-I1), so reading it needs no other computer.
   *
   * @param chatId - The chat.
   * @returns `true` for a local placement's own source.
   * @public
   */
  public readsLocally(chatId: ChatId | ChatKey): boolean {
    const key = this.#keyOf(chatId);
    return this.#observed.get(key)?.ownStart !== undefined;
  }

  /**
   * The host this chat's connection reaches: where its runs ran and its refusals came from, whatever the composer is
   * set to since, as the stored records route it (HA-I7). `undefined` before a connection, while a remote read is not
   * attached, or on this page's own host. ponytail: approvals and cancels route through the connector by those records,
   * not by this; it stays for its reader outside the store.
   *
   * @public
   */
  public getAttachedHostId(chatId: ChatId | ChatKey): AgentHostId | undefined {
    const key = this.#keyOf(chatId);
    return this.#connectedPlacement(key)?.hostId;
  }

  /** Exact usage can be read only after both the host log and foreign segments reached this projection. */
  public historicalUsageReady(chatId: ChatId, projectId: WorkingCopyId): boolean {
    const key = this.#keyOf(chatId, projectId);
    const projection = this.#projectionContext(key);
    return (
      this.#observed.get(key)?.projectId === projectId &&
      this.#logRead(key) &&
      this.#remoteReadCompletedVersions.get(key) === this.#remoteReadVersions.get(key) &&
      projection !== undefined &&
      selectCaughtUp(projection)
    );
  }

  /**
   * Wake a reader each time the chat's projection folds a batch.
   *
   * @param chatId - The chat.
   * @param listener - Called on each change.
   * @returns Unsubscribe.
   * @public
   */
  public subscribeProjection(chatId: ChatId, listener: () => void): () => void {
    return this.#addPerChatListener({ bucket: this.#projectionTopics, namePrefix: 'projection', chatId, listener });
  }

  /**
   * Capture the run a send was made against before asynchronous message preparation begins: the terminal run it may
   * follow, or, for a send that interrupts, the live run it hands the turn over from.
   *
   * @param chatId - The chat.
   * @param options - `interrupt`: the send stops the live run and is sent now rather than queued behind it.
   * @returns The intent.
   * @public
   */
  public captureMessageQueueIntent(
    chatId: ChatId | ChatKey,
    options?: Readonly<{ interrupt?: boolean }>,
  ): ChatMessageQueueIntent {
    const key = this.#keyOf(chatId);
    const projection = this.#projectionContext(key);
    if (projection === undefined || projection.fault !== undefined || !selectCaughtUp(projection)) {
      return {};
    }
    const run = selectCurrentRun(projection);
    if (run?.lifecycle === 'cancelled' || run?.lifecycle === 'failed') {
      return { afterTerminalRunId: run.runId };
    }
    const steerRunId = run === undefined ? undefined : commandableRunId(run.runId);
    return options?.interrupt === true && steerRunId !== undefined && retainsLiveRun(selectRunPhase(projection))
      ? { steerRunId }
      : {};
  }

  /**
   * Ask this chat's session actor for a turn.
   *
   * Every verb goes through here, and through nothing else: the actor owns the
   * lease, the run id and the settlement, so it is the only thing that can
   * refuse a second turn while one is live (V1, V2). The actor is a root the
   * store created at acquire, so a gesture is taken whatever route effects have
   * run (PV-S5).
   *
   * @param chatId - The chat the person acted on.
   * @param gesture - What they did.
   * @param options - `signal` aborts a send until it is in the chat's queue: once aborted, it is not queued, or is
   *   taken out again under the queue's lock before anything is woken to deliver it, and the draft is left as it is.
   * @public
   */
  public async requestTurn(
    chatId: ChatId | ChatKey,
    gesture: ChatTurnGesture,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<void> {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (!session) {
      return;
    }
    if (gesture.kind !== 'send') {
      await this.#requestTurn(session, gesture);
      return;
    }
    const { afterTerminalRunId, steerRunId } = gesture.queueIntent ?? this.captureMessageQueueIntent(key);
    const execution = gesture.execution ?? (await this.getChatExecution(key));
    const item: QueuedChatMessage = {
      id: messageIdSchema.parse(gesture.message.id),
      requestId: gesture.requestId ?? generateRunId(),
      message: gesture.message,
      ...(afterTerminalRunId === undefined ? {} : { afterTerminalRunId }),
      ...(execution === undefined ? {} : { execution }),
    };
    /* Read anew at each step: the person can cancel while any of the awaits below is pending. */
    const isCancelled = (): boolean => options?.signal?.aborted === true;
    if (isCancelled()) {
      settleQueuedSend(options?.signal, 'cancelled');
      return;
    }
    /* Set by the write when it queued this send (a holder: the write's callback runs inside the await). */
    const queuedHere = { value: false };
    let record = await session.messageQueueStore.update((current) => {
      if (this.#sessions.get(key) !== session || session.messageQueueRef.getSnapshot().status !== 'active') {
        throw new Error('This chat is no longer open. Your message has not been sent.');
      }
      /* Under the queue's lock: a send cancelled while it waited for the lock is never queued. */
      if (isCancelled() || current.items.some((entry) => entry.id === item.id)) {
        return current;
      }
      queuedHere.value = true;
      /* A send that interrupts carries Send now's steer from its first write, so no delivery can take it unsteered.
       * While another entry is already being prepared, admitted or steered, it waits its turn like any send. */
      const { sendingId } = session.messageQueueRef.getSnapshot().context;
      const isSteering =
        steerRunId !== undefined &&
        !this.#isAdmittingTurn(session) &&
        !current.items.some(
          (entry) => entry.id === sendingId || entry.command !== undefined || entry.steer !== undefined,
        );
      return {
        ...current,
        items: [...current.items, isSteering ? withSteer(item, commandableChatIdOf(key.chatId), steerRunId) : item],
      };
    });
    if (isCancelled()) {
      if (!queuedHere.value) {
        settleQueuedSend(options?.signal, 'cancelled');
        return;
      }
      /* Cancelled after its write. The write is the outbox's as soon as it lands (its watcher wakes delivery before this
       * await returns), so the entry is taken back as Stop takes back a send no host has been handed, or under the
       * delivery lock while it is still unsent; a plain removal raced a delivery already under way (staging
       * re-check 7). Past that, it went: the page never says it was cancelled. */
      this.#loadOutbox(session, record);
      const outcome = await this.#takeBackWrittenSend(session, item.id);
      settleQueuedSend(options?.signal, outcome);
      if (outcome === 'cancelled') {
        return;
      }
      record = session.outboxRecord ?? record;
    } else {
      /* Past here a cancel no longer reaches the send. */
      settleQueuedSend(options?.signal, 'sent');
    }
    /* The thread or the strip shows it from the write on, even while a delivery elsewhere holds the outbox. */
    this.#loadOutbox(session, record);
    const draft = session.draftActorRef.getSnapshot().context;
    if (draft.draftText === '' || draftIsOf(draft.draftText, gesture.message)) {
      session.draftActorRef.send({ type: 'clearDraft' });
      try {
        await this.releaseDraftAttachments(key);
      } catch (error) {
        console.warn('[ChatSessionStore] draft attachments could not be released', error);
      }
    }
    session.messageQueueRef.send({ type: 'retry' });
  }

  /**
   * STO-25 E2d: the outbox a Send made before the chat binds goes to: the route's chat's queue when the route names
   * one, else the project's pending record (`pending-sends.ts`). The input lane reaches it only through here, so its
   * chunk holds no part of the outbox.
   *
   * @param projectId - The project.
   * @param chatId - The route's chat, if it names one.
   * @returns The record's store and path.
   * @public
   */
  public earlyOutbox(
    projectId: WorkingCopyId,
    chatId: ChatId | undefined,
  ): Readonly<{ store: ChatMessageQueueStore; path: string }> {
    const { client, queueLock } = this.#deps;
    return chatId === undefined
      ? { store: createPendingSendsStore(client, projectId, queueLock), path: pendingSendsPath(projectId) }
      : {
          store: createChatMessageQueueStore(client, chatMessageQueuePath(projectId, chatId), queueLock),
          path: chatMessageQueuePath(projectId, chatId),
        };
  }

  /**
   * STO-25 E2d: write a Send made before the chat binds to its early outbox ({@link earlyOutbox}), as a new message with
   * its own request id, the id its start command will carry.
   *
   * @param projectId - The project.
   * @param chatId - The route's chat, if it names one.
   * @param text - What the person sent.
   * @returns The record after the write.
   * @public
   */
  public async queueEarlySend(
    projectId: WorkingCopyId,
    chatId: ChatId | undefined,
    text: string,
  ): Promise<ChatMessageQueueRecord> {
    const message = buildUserMessage({ text });
    return this.earlyOutbox(projectId, chatId).store.enqueue({
      id: message.id,
      requestId: generateRunId(),
      message,
      /* The pending record names the sending tab: another open tab's chat never takes it. */
      ...(chatId === undefined ? { tab: outboxTab() } : {}),
    });
  }

  /**
   * STO-25 E2d: watch an early outbox's record ({@link earlyOutbox}), across tabs.
   *
   * @param path - The record's path.
   * @param listener - Told of each change.
   * @returns The disposal, or `undefined` without a watch.
   * @public
   */
  public watchEarlyOutbox(path: string, listener: () => void): (() => void) | undefined {
    const watch = this.#deps.watchRecordFile?.(path, listener);
    return watch === undefined
      ? undefined
      : () => {
          watch.dispose();
        };
  }

  /**
   * STO-25 E2d: move the project's pending record into the chat `focusedChat` bound (`movePendingSends`), skipping what
   * the chat's ledger already applied when its projection has caught up, and wake that chat's outbox.
   *
   * @param projectId - The project.
   * @param chatId - The chat `focusedChat` bound.
   * @returns Whether anything was stamped for this chat.
   * @public
   */
  public async movePendingSends(projectId: WorkingCopyId, chatId: ChatId): Promise<boolean> {
    const key = this.#keyOf(chatId, projectId);
    const projection = this.#projectionContext(key);
    const ledger = projection !== undefined && selectCaughtUp(projection) ? projection.ledger : undefined;
    const { client, queueLock } = this.#deps;
    const moved = await movePendingSends(client, {
      projectId,
      chatId,
      ...(queueLock === undefined ? {} : { lock: queueLock }),
      ...(ledger === undefined ? {} : { isApplied: (id: string) => ledger.applied[id] !== undefined }),
      tab: outboxTab(),
    });
    if (moved !== undefined) {
      this.refreshMessageQueue(key);
    }
    return moved !== undefined;
  }

  /**
   * STO-25 E2d: the other tabs whose unstamped Sends wait in the project's pending record: this tab's move takes them
   * only once each tab is gone ({@link whenSendTabGone}).
   *
   * @param projectId - The project.
   * @returns Their tab ids, each once.
   * @public
   */
  public async pendingSendTabs(projectId: WorkingCopyId): Promise<readonly string[]> {
    const own = outboxTab();
    const { items } = await this.earlyOutbox(projectId, undefined).store.read();
    return [
      ...new Set(
        items.flatMap((item) =>
          item.movingTo === undefined && item.tab !== undefined && item.tab !== own ? [item.tab] : [],
        ),
      ),
    ];
  }

  /**
   * STO-25 E2d: settle once a tab is gone (its tab lock is released); the grant is the event, no timer.
   *
   * @param tab - The tab, as a pending Send names it.
   * @returns When it is gone.
   * @public
   */
  public async whenSendTabGone(tab: string): Promise<void> {
    await whenOutboxTabGone(tab);
  }

  /** Wake the durable outbox after admission or host history becomes available. */
  public refreshMessageQueue(chatId: ChatId | ChatKey): void {
    const key = this.#keyOf(chatId);
    const actor = this.#sessions.get(key)?.messageQueueRef;
    if (actor?.getSnapshot().status === 'active') {
      actor.send({ type: 'refresh' });
    }
    // A newly published admission lets the chat's automatic resume be offered.
    this.#sessions.get(key)?.offerChatWaits();
  }

  /** Retry a retained delivery with its original command identity. */
  public retryMessageQueue(chatId: ChatId | ChatKey): void {
    const key = this.#keyOf(chatId);
    if (this.#deps.watchRecordFile !== undefined) {
      this.#sessions.get(key)?.messageQueueObservation.refresh();
    }
    this.#sessions.get(key)?.messageQueueRef.send({ type: 'retry' });
  }

  /** Edit or remove an unsent entry under the same lock used by delivery. */
  public async editQueuedMessage(chatId: ChatId | ChatKey, id: MessageId, text: string | undefined): Promise<void> {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (session === undefined) {
      return;
    }
    await session.messageQueueStore.exclusive(async () =>
      session.messageQueueStore.change(id, (item) =>
        text === undefined
          ? undefined
          : {
              ...item,
              message: {
                ...item.message,
                parts: [{ type: 'text', text }, ...item.message.parts.filter((part) => part.type !== 'text')],
              },
            },
      ),
    );
    session.messageQueueRef.send({ type: 'retry' });
  }

  /**
   * Residual R1's *Send here instead* (HA-I4, AR3-9): the chat runs on this device's own Tau from now on, and the
   * entry is sent here as a new command. Its prepared command, if any, may already have reached the computer it was
   * pinned to, and that log is not this one, so the entry takes a new id rather than replaying the old one.
   *
   * @param chatId - The chat.
   * @param id - The queued entry.
   * @param execution - This device's own execution for the chat.
   * @public
   */
  public async sendQueuedMessageHere(
    chatId: ChatId | ChatKey,
    id: string,
    execution: CadAgentExecution,
  ): Promise<void> {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (session === undefined) {
      return;
    }
    session.persistenceActorRef.send({ type: 'setActiveExecution', execution });
    const record = await session.messageQueueStore.exclusive(async () =>
      session.messageQueueStore.update((current) => ({
        ...current,
        items: current.items.map((item) =>
          item.id === id ? { ...unprepared(item), requestId: generateRunId(), execution } : item,
        ),
      })),
    );
    this.#loadOutbox(session, record);
    session.messageQueueRef.send({ type: 'retry' });
  }

  /**
   * Residual R1's *Remove*: the entry leaves the outbox, prepared or not. A prepared one was pinned to a computer this
   * page cannot reach, so nothing here is sending it; whether that computer applied it is that computer's log's.
   *
   * @param chatId - The chat.
   * @param id - The queued entry.
   * @public
   */
  public async discardQueuedMessage(chatId: ChatId | ChatKey, id: string): Promise<void> {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (session === undefined) {
      return;
    }
    const record = await session.messageQueueStore.exclusive(async () =>
      session.messageQueueStore.update((current) => ({
        ...current,
        items: current.items.filter((item) => item.id !== id),
      })),
    );
    this.#loadOutbox(session, record);
    session.messageQueueRef.send({ type: 'retry' });
  }

  /**
   * Residual R1 for a queued entry (HA-I4): the entry prepared for another placement than the one this page reaches,
   * with that placement's host id (`undefined` when the placement is not a computer this page can name).
   *
   * @param chatId - The chat.
   * @returns The entry and its computer, or `undefined`.
   * @public
   */
  public pinnedElsewhereOf(
    chatId: ChatId | ChatKey,
  ): Readonly<{ queueId: MessageId; hostId: AgentHostId | undefined }> | undefined {
    const key = this.#keyOf(chatId);
    const pinned = this.#sessions.get(key)?.pinnedElsewhere;
    return pinned === undefined
      ? undefined
      : {
          queueId: pinned.queueId,
          hostId: pinned.placement.startsWith('host:')
            ? agentHostIdSchema.safeParse(pinned.placement.slice('host:'.length)).data
            : undefined,
        };
  }

  /** Move one unsent entry before another, or to the end, preserving its identity. */
  public async moveQueuedMessage(
    chatId: ChatId | ChatKey,
    id: MessageId,
    beforeId: MessageId | undefined,
  ): Promise<void> {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (session === undefined) {
      return;
    }
    await session.messageQueueStore.move(id, beforeId);
    session.messageQueueRef.send({ type: 'refresh' });
  }

  /** Persist an explicit interruption targeted only at the run the person observed. */
  public async steerQueuedMessage(chatId: ChatId | ChatKey, id: MessageId): Promise<void> {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    const projection = this.#projectionContext(key);
    if (session === undefined || projection === undefined || !selectCaughtUp(projection)) {
      throw new Error('Wait for this chat to reconnect before sending.');
    }
    const run = selectCurrentRun(projection);
    const steerTarget = run === undefined ? undefined : commandableRunId(run.runId);
    /* Only a live run an earlier version recorded refuses the steer: one that has ended needs no stop, as none would. */
    if (run !== undefined && steerTarget === undefined && !hasEnded(run.lifecycle)) {
      throw new Error('The current turn was recorded by an earlier version of Tau and cannot be stopped from here.');
    }
    await session.messageQueueStore.exclusive(async () =>
      session.messageQueueStore.update((record) => {
        if (record.items.some((entry) => entry.command !== undefined || entry.steer !== undefined)) {
          throw new Error('Wait for the current message to finish sending.');
        }
        return {
          ...record,
          items: record.items.map((entry) =>
            entry.id === id ? withSteer(entry, commandableChatIdOf(key.chatId), steerTarget ?? entry.requestId) : entry,
          ),
        };
      }),
    );
    session.messageQueueRef.send({ type: 'retry' });
  }

  /**
   * Start a loaded seed only after a fresh, caught-up host read and both command dependencies are live.
   *
   * @param chatId - The chat whose durable startup intent was loaded.
   * @public
   */
  public startPendingSeed(chatId: ChatId | ChatKey): void {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (session?.pendingSeedGesture === undefined) {
      return;
    }
    const observed = this.#observed.get(key);
    if (observed?.hostLoadFailure !== undefined) {
      /* The read this seed waits for met an agent host this page can never load, before this session could say so. */
      void this.#showHostLoadFailure(session, observed.hostLoadFailure);
      return;
    }
    const projection = this.#projectionContext(key);
    if (
      session.seedRemoteReadVersion !== this.#remoteReadVersions.get(key) ||
      projection === undefined ||
      projection.fault !== undefined ||
      this.#observed.get(key)?.status === 'refused' ||
      this.#observed.get(key)?.status === 'lost' ||
      !selectCaughtUp(projection)
    ) {
      return;
    }
    if (selectTranscriptSource(projection, { withRetracted: true }).some((view) => view.user !== undefined)) {
      const { seedRequestId } = session;
      session.pendingSeedGesture = undefined;
      session.seedRequestId = undefined;
      session.seedMessage = undefined;
      if (seedRequestId !== undefined) {
        void this.#clearAcceptedSeed(key.chatId, session.projectId, seedRequestId);
      }
      this.#presentTranscript(session, projection);
      return;
    }
    if (chatTurnAdmit(key) === undefined || this.#projectHostConnectors.get(session.projectId) === undefined) {
      return;
    }
    if (!this.#logRead(key) && !session.seedLocalLogEmpty) {
      const attachment = this.#observed.get(key)?.attachment;
      if (attachment !== undefined && session.seedLocalLogCheck === undefined) {
        const path = `/projects/${session.projectId}/${chatRecordsPath(key.chatId)}/events.jsonl`;
        const check = this.#deps.client.readFile(path);
        session.seedLocalLogCheck = check;
        void this.#finishSeedLocalLogCheck(session, attachment, check);
      }
      return;
    }
    const gesture = session.pendingSeedGesture;
    session.pendingSeedGesture = undefined;
    session.seedAwaitsDispatch = true;
    /* The seed is a turn request like any other: it clears the chat's saved error in every tab (TQ2 C). */
    session.persistenceActorRef.send({ type: 'turnRequested' });
    this.#stampTurnRequest(session);
    session.stateActorRef.send({ type: 'requestTurn', gesture, log: this.#logAtGesture(session) });
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /**
   * Tell one project's chats what its revision status says (the `revision` region of each chat's machine).
   *
   * ponytail: forwarded by the store until PV-S14 replaces it with selects on the revision client.
   *
   * @param projectId - The project whose status moved.
   * @param facts - Its dirty, sync and branch facts.
   * @public
   */
  public setRevisionFacts(projectId: WorkingCopyId, facts: ChatRevisionFacts): void {
    /* Each fact re-enters its region and announces the chat's status, so the same facts again tell no chat. */
    const stored = this.#revisionFacts.get(projectId);
    if (replaceEqualDeep(stored, facts) === stored) {
      return;
    }
    this.#revisionFacts.set(projectId, facts);
    for (const session of this.#sessions.values()) {
      if (session.projectId === projectId) {
        sendRevisionFacts(session.stateActorRef, facts);
      }
    }
  }

  /**
   * The chat machines of one project's live chats, for its sidebar row and Agents pane.
   *
   * @param projectId - The project.
   * @returns Each live chat's machine by chat id.
   * @public
   */
  public chatRootsOf(projectId: WorkingCopyId): ReadonlyMap<ChatId, ChatSessionActorRef> {
    return new Map(
      [...this.#sessions.values()]
        .filter((session) => session.projectId === projectId)
        .map((session) => [session.chatId, session.stateActorRef]),
    );
  }

  /**
   * Say which chat the person has in front of them (R3). Every sidebar row holds
   * a view of its chat, so a view is not attention: only the focused chat, in an
   * active document, is attended when a turn ends.
   *
   * @param routeKey - The working copy whose chat it is: the route key its session is open under (audit row 22).
   * @param chatId - The focused chat.
   * @public
   */
  public focusChat(routeKey: string, chatId: ChatId): void {
    this.#focusedChat = this.#keyOf(chatId, routeKey);
  }

  /**
   * Stop treating a chat as focused, unless another chat has taken focus since.
   *
   * @param routeKey - The working copy whose chat it is.
   * @param chatId - The chat that lost focus.
   * @public
   */
  public blurChat(routeKey: string, chatId: ChatId): void {
    if (this.#focusedChat === this.#keyOf(chatId, routeKey)) {
      this.#focusedChat = undefined;
    }
  }

  /**
   * Tell the store the person is looking at a chat, so it is read through its newest attention row (S45, §5.8): the
   * project's record takes that row as the chat's receipt, and a legacy unread mark is cleared (D9).
   *
   * @param chatId - The chat in front of the person.
   * @public
   */
  public markViewed(chatId: ChatId | ChatKey): void {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (session !== undefined) {
      this.#writeReceipt(session.projectId, key.chatId, this.#knownAttention(key));
    }
  }

  /**
   * The id of the send the thread shows as leaving for its own turn, which the queue strip leaves out
   * ({@link selectDepartingSend}), until the log has its request. Changes notify {@link ChatSessionStore.subscribeChat}.
   *
   * @param chatId - The chat.
   * @returns The departing message's id, or `undefined` when nothing is leaving.
   * @public
   */
  public departingSendOf(chatId: ChatId | ChatKey): MessageId | undefined {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    const handedOff = session?.handedOff;
    return session?.departing?.id ?? (handedOff?.logged === true ? undefined : handedOff?.queueId);
  }
  /**
   * The id of the send the queue strip leaves out: the departing send ({@link ChatSessionStore.departingSendOf}), or a
   * stopped or refused send on its way back to the composer. Changes notify {@link ChatSessionStore.subscribeChat}.
   *
   * @param chatId - The chat.
   * @returns The entry's id, or `undefined`.
   * @public
   */
  public unqueuedSendOf(chatId: ChatId | ChatKey): MessageId | undefined {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    return this.departingSendOf(key) ?? session?.stop?.withdrawing ?? session?.offering;
  }

  /**
   * What the chat says while a send waits for its host (PERF-5): queued, why, and when it goes.
   *
   * @param chatId - The chat.
   * @returns The sentence, or `undefined` when no send waits.
   * @public
   */
  public hostWaitOf(chatId: ChatId | ChatKey): string | undefined {
    const key = this.#keyOf(chatId);
    const wait = this.#sessions.get(key)?.hostWait;
    return wait?.lineShown === true ? wait.sentence : undefined;
  }

  /**
   * Hear each time a stopped send's message is put back in this chat's composer, so the composer can take focus.
   *
   * @param chatId - The chat.
   * @param listener - Called after the composer holds the message again.
   * @returns The unsubscribe.
   * @public
   */
  public subscribeDraftReturned(chatId: ChatId, listener: () => void): () => void {
    return this.#addPerChatListener({ bucket: this.#draftReturnTopics, namePrefix: 'draftReturned', chatId, listener });
  }

  /**
   * Stop this chat's run, through the one dispatcher that owns it (P63).
   *
   * *Stop* in the sidebar and *Stop* in the composer use the same projected run
   * identity and send a keyed host cancel. The host log confirms its outcome;
   * nothing local settles the run.
   *
   * @param chatId - The chat whose run should stop.
   * @param origin - The gesture that asked, logged with the cancel.
   * @public
   */
  public stopRun(chatId: ChatId | ChatKey, origin: StopOrigin): void {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (session === undefined) {
      return;
    }
    this.#stopSession(session, origin);
    if (origin === 'close-chat') {
      /* Every sidebar Stop, whatever else it did, withdraws an edit, regenerate or continue still being admitted, as
       * the machine's `close` did (turn reduction TD4, difference 6). The id-less form is taken only in `admitting`,
       * so after a take-back, or over a turn, it changes nothing. */
      session.stateActorRef.send({ type: 'withdrawTurn' });
    }
  }

  /**
   * What this page knows of a chat that its log does not say (turn reduction TD4): the sidebar row, the Agents pane and
   * the composer read what a chat is doing from the projection (`selectProjectedChatStatus`), with these facts as
   * the page's overlay. Subscribers of {@link ChatSessionStore.subscribeChat} and of the session's machine and
   * persistence actor hear each change.
   *
   * @param key - The copy's chat.
   * @returns The page's facts, or `undefined` when the chat has no session on this page.
   * @public
   */
  public getChatPageFacts(key: ChatKey): ChatPageFacts | undefined {
    const session = this.#sessions.get(this.#keyOf(key));
    if (session === undefined) {
      return undefined;
    }
    const projection = this.#logAsLastRead(session);
    const admitting = this.#isAdmittingTurn(session);
    return {
      projection,
      stopped: this.#sidebarStopShows(session, projection),
      queued: admitting || this.#rowAwaitsRun(session, projection),
      awaiting: admitting || this.#awaitsRun(session),
      error: session.persistenceActorRef.getSnapshot().context.persistedError,
    };
  }

  /**
   * The chat's status (T3): its run phase, else the command this page sent and whose run its log does not hold yet.
   * Subscribers of {@link ChatSessionStore.subscribeChat} hear each change.
   *
   * @param chatId - The chat.
   * @returns `submitted`, `streaming` or `ready`.
   * @public
   */
  public getChatStatus(chatId: ChatId | ChatKey): ChatStatus {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    return selectVisibleChatStatus(this.#projectionContext(key), session !== undefined && this.#awaitsRun(session));
  }

  /**
   * Whether the chat says "Reconnecting…" (HA-I8, Rule 17): a transient cause has held for
   * {@link reconnectingCueMilliseconds}. Never in a `paused` phase, and never for an idle chat or a healthy run.
   *
   * @param chatId - The chat.
   * @returns Whether the cue shows.
   * @public
   */
  public isReconnecting(chatId: ChatId | ChatKey): boolean {
    const key = this.#keyOf(chatId);
    return this.#observed.get(key)?.cue === true;
  }

  /** A user Stop is awaiting its host-confirmed terminal row. @public */
  public isStopping(chatId: ChatId | ChatKey): boolean {
    const key = this.#keyOf(chatId);
    return this.#sessions.get(key)?.stop !== undefined;
  }

  /**
   * Whether this chat is unread on this device (§5.8, LT01): its log's newest attention row is not the one its read
   * receipt names. A legacy unread mark is a receipt that matches no row. Until this page has read the chat's log,
   * the legacy mark alone answers (D9).
   *
   * @param chatId - A chat with a live session or an observed sidebar row.
   * @returns Whether the chat has something the person has not seen.
   * @public
   */
  public isUnread(chatId: ChatId | ChatKey): boolean {
    const key = this.#keyOf(chatId);
    const projectId = this.#chatProjectId(key);
    const record = projectId === undefined ? undefined : this.#unreadRecords.get(projectId);
    if (record === undefined) {
      return false;
    }
    const projection = this.#projectionContext(key);
    if (projection === undefined || !selectCaughtUp(projection) || !this.#hasTranscriptAuthority(key, projection)) {
      return record.legacy.has(key.chatId);
    }
    const attention = selectAttentionRow(projection);
    const receipt = record.readThrough.get(key.chatId);
    return attention !== undefined && (receipt === undefined || !sameRowKey(receipt, attention));
  }

  /**
   * Whether the project's record still holds this chat's legacy unread mark (D9). Once the chat's log is read, a mark
   * on a log with no attention row no longer makes the chat unread, but the mark stays in the record, and the next page
   * answers from it until that page has read the log. `markViewed` clears it.
   *
   * @param chatId - A chat with a live session or an observed sidebar row.
   * @returns Whether a loaded record marks the chat.
   * @public
   */
  public hasUnreadMark(chatId: ChatId | ChatKey): boolean {
    const key = this.#keyOf(chatId);
    const projectId = this.#chatProjectId(key);
    return projectId !== undefined && this.#unreadRecords.get(projectId)?.legacy.has(key.chatId) === true;
  }

  /**
   * Wake a reader when any chat's unread answer may have moved: a record loaded, a receipt written, an attention row
   * arrived.
   *
   * @param listener - Called on each change.
   * @returns Unsubscribe.
   * @public
   */
  public subscribeUnread(listener: () => void): () => void {
    return this.#unreadTopic.subscribe(listener);
  }

  /**
   * Stop a chat's live composer record before the chat is deleted (D11).
   *
   * The record actor drains its in-flight write, removes the record, and ends
   * in `removed`, so a patch that arrives later — a debounced keystroke, a
   * restore — is dropped instead of writing the deleted record back. The chat's
   * unread entry is cleared with it. A chat with no live session has no actor to
   * stop; the chat store removes its record file either way.
   *
   * @param routeKey - The working copy deleting it: the route key its sessions are opened under.
   * @param chatId - The chat being deleted.
   * @public
   */
  public async removeChat(routeKey: string, chatId: ChatId): Promise<void> {
    /* This copy's chat: another copy of the project holds the same chat ids under other keys, and keeps them. */
    const key = this.#keyOf(chatId, routeKey);
    this.#invalidateDeletedProjection(key);
    const deleting = this.#sessions.get(key);
    deleting?.messageQueueRef.stop();
    deleting?.commandAbort?.abort();
    // A released chat's record may still be landing its last write; removing under it would bring the file back.
    await this.#composerDrains.get(key);
    const session = this.#sessions.get(key);
    if (session === undefined) {
      return;
    }
    this.#forgetReceipt(session.projectId, chatId);
    session.messageQueueRef.stop();
    await session.messageQueueStore.remove();
    await removeRecord(session.composerRecordRef);
  }

  /**
   * The actor that owns a project's unread record, for surfacing its write and
   * read failures (G2).
   *
   * @param projectId - The project whose unread record is wanted.
   * @returns The running record actor.
   * @public
   */
  public unreadRecordRef(projectId: WorkingCopyId): ComposerRecordRef {
    return this.#unreadRecord(projectId).ref;
  }

  /**
   * Hand every composer's unwritten state to its record and wait until none
   * is on the wire (R9). Drafts flush their debounce first, so the patch they
   * send is the one the record then writes; a record waiting out a retry is
   * written now; a released chat's last write is waited for.
   *
   * @public
   */
  public async flushComposerRecords(): Promise<void> {
    const sessions = [...this.#sessions.values()];
    await Promise.all(
      sessions.map(async (session) => {
        session.draftActorRef.send({ type: 'flushNow' });
        await waitUnlessGone(
          session.draftActorRef,
          (state) => state.matches({ inputSaving: 'idle' }) && state.matches({ editSaving: 'idle' }),
        );
      }),
    );
    await Promise.all([
      ...sessions.map(async (session) => flushRecord(session.composerRecordRef)),
      ...[...this.#unreadRecords.values()].map(async (unread) => flushRecord(unread.ref)),
      ...this.#composerDrains.values(),
    ]);
  }

  /**
   * Stop every live composer record of a project before its records are
   * removed (D11), so a late unread decision or keystroke cannot recreate
   * `unread.json` or a chat record under the deleted project.
   *
   * @param projectId - The project being permanently deleted.
   * @public
   */
  public async removeProject(projectId: WorkingCopyId): Promise<void> {
    const chatIds = new Set([
      ...[...this.#inactiveProjections].filter(([, entry]) => entry.projectId === projectId).map(([id]) => id),
      ...[...this.#observed].filter(([, entry]) => entry.projectId === projectId).map(([id]) => id),
      ...[...this.#sessions].filter(([, entry]) => entry.projectId === projectId).map(([id]) => id),
    ]);
    for (const chatId of chatIds) {
      this.#invalidateDeletedProjection(chatId);
      const session = this.#sessions.get(chatId);
      session?.messageQueueRef.stop();
      session?.commandAbort?.abort();
    }
    // Ponytail: waits on every released chat's drain, not only this project's; drains are one write long.
    await Promise.all(this.#composerDrains.values());
    const sessions = [...this.#sessions.values()].filter((session) => session.projectId === projectId);
    await Promise.all([
      ...sessions.map(async (session) => {
        session.messageQueueRef.stop();
        await session.messageQueueStore.remove();
        await removeRecord(session.composerRecordRef);
      }),
      // Kept in the map once removed: a later decision for this project reaches the terminal actor and is dropped.
      removeRecord(this.#unreadRecord(projectId).ref),
    ]);
  }

  /**
   * Copy a draft's attachments into the chat's own directory before they are
   * sent (D18). Resolves only when every blob is durable there.
   *
   * @param chatId - The chat about to send.
   * @param attachments - The draft's attachments, stored beside its record.
   * @throws When any attachment cannot be copied; nothing should be sent then.
   * @public
   */
  public async promoteDraftAttachments(
    chatId: ChatId | ChatKey,
    attachments: readonly StoredAttachmentRef[],
  ): Promise<void> {
    const key = this.#keyOf(chatId);
    if (attachments.length === 0) {
      return;
    }
    const session = this.#sessions.get(key);
    if (session === undefined) {
      throw new Error(`ChatSessionStore: cannot send attachments from inactive chat ${key.chatId}`);
    }
    const { record, chatAttachments } = await session.composer;
    const copies = await Promise.allSettled(
      // `copyTo` skips a blob the chat already holds, so an edit re-referencing a sent attachment moves nothing.
      attachments.map(async (attachment) => record.attachments.copyTo(chatAttachments, attachment)),
    );
    const failure = copies.find((copy) => copy.status === 'rejected');
    if (failure !== undefined) {
      /* Nothing is taken back (PV-R12, L4 D-108): the blobs are content-addressed, so another tab's send may already
       * name what this one copied. ponytail: orphaned blobs live until the chat is deleted; add a sweep over log
       * file-refs and composer records if storage matters. */
      throw failure.reason instanceof Error
        ? failure.reason
        : new Error('Attachment promotion failed.', { cause: failure.reason });
    }
  }

  /**
   * The bytes behind a chat's draft attachments: what a send reads an annotated image from and stores its flattened
   * copy into, beside the draft's record.
   *
   * @param chatId - The chat about to send.
   * @returns The draft's attachment bytes.
   * @throws When the chat has no active session.
   * @public
   */
  public draftAttachmentBytes(chatId: ChatId | ChatKey): DraftAttachmentBytes {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (session === undefined) {
      throw new Error(`ChatSessionStore: cannot read attachments of inactive chat ${key.chatId}`);
    }
    return {
      async read(attachment) {
        const { record, chatAttachments } = await session.composer;
        // An edit's originals were promoted with the message they were sent in, so they live with the chat.
        return (await record.attachments.read(attachment)) ?? chatAttachments.read(attachment);
      },
      async put(bytes, mediaType, filename) {
        const { record } = await session.composer;
        return record.attachments.put(bytes, mediaType, filename);
      },
    };
  }

  /**
   * Unlink the draft-stage bytes nothing in the composer references any more,
   * once a send has cleared the draft (D11, "Send").
   *
   * @param chatId - The chat that just sent.
   * @public
   */
  public async releaseDraftAttachments(chatId: ChatId | ChatKey): Promise<void> {
    const key = this.#keyOf(chatId);
    const session = this.#sessions.get(key);
    if (session === undefined) {
      return;
    }
    const binding = await session.composer;
    await binding.record.attachments.retainOnly(referencedAttachments(session.draftActorRef.getSnapshot().context));
  }

  #stopSession(session: InternalSession, origin: StopOrigin): void {
    const { key } = session;
    /* A take-back already under way finishes as it started: a second Stop, or closing the chat, adds nothing to it. */
    if (session.stop?.withdrawing !== undefined) {
      return;
    }
    /* Only the person's own Stop takes a send back, the sidebar's included (turn reduction W6b, D9); closing a project, or
     * a new turn, lets it go out. */
    const personal = origin === 'stop-button' || origin === 'stop-shortcut' || origin === 'close-chat';
    if (personal && !session.commandInFlight) {
      const withdrawal = this.#withdrawDepartingSend(session, origin);
      if (withdrawal !== undefined) {
        void withdrawal;
        return;
      }
    }
    /* A send its host refused with a wait never ran: Stop takes it back between its re-sends. */
    if (personal && !session.commandInFlight && session.hostWait !== undefined) {
      void this.#takeBackWaitingSend(session, origin);
      return;
    }
    /* The run to end: the command awaiting its host answer, or a send prepared or handed over but not yet a live run
     * here. Otherwise the log's current run. */
    const { departing, handedOff } = session;
    const target = session.commandInFlight
      ? (this.#turnRun(session) ?? this.#refusedReadCommandRun(session))
      : departing?.command === undefined
        ? handedOff?.runId
        : departing.requestId;
    session.stop = {
      origin,
      withdrawing: undefined,
      target: target ?? session.stop?.target,
      sent: session.stop?.sent,
      cancelId: session.stop?.cancelId,
      over: origin === 'close-chat' ? this.#pressStamp(session, target) : session.stop?.over,
    };
    this.#chatTopics.get(key.chatId)?.emit();
    if (!session.commandInFlight) {
      void this.#cancelSessionRun(session);
    }
  }

  /**
   * Whether the chat's log is read (turn reduction TD1): its own log was read as of the projection's current reset, or a
   * host answered, and the projection has no fault and is caught up; or the log is known empty. `selectCaughtUp` alone
   * is not the predicate: a new projection reads as caught up before its first answer.
   */
  #isLogRead(session: InternalSession, projection: ChatProjection | undefined): projection is ChatProjection {
    return (
      projection !== undefined &&
      ((this.#logRead(session.key) && projection.fault === undefined && selectCaughtUp(projection)) ||
        session.seedLocalLogEmpty)
    );
  }

  /** The log as last read (TD1): the projection while the log is read, else the last one for which it was. */
  #logAsLastRead(session: InternalSession): ChatProjection | undefined {
    const projection = this.#projectionContext(session.key);
    return this.#isLogRead(session, projection) ? projection : session.lastRead;
  }

  /**
   * Keep the log as last read, at every place the read can begin to hold: a projection snapshot, a host's answer, an own
   * source's pass and a log known empty. At the session's first read a sidebar Stop pressed before it is stamped
   * (TD4 rule 1, its second writer).
   */
  #noteLogRead(session: InternalSession, release = true): void {
    const projection = this.#projectionContext(session.key);
    if (!this.#isLogRead(session, projection) || session.lastRead === projection) {
      return;
    }
    const first = session.lastRead === undefined;
    session.lastRead = projection;
    if (first && session.stop?.over?.kind === 'deferred') {
      session.stop = { ...session.stop, over: laterStamp(projection) };
    }
    this.#chatTopics.get(session.chatId)?.emit();
    /* The log became read: a gesture held for it is admitted or its run asked to stop (TD2). A snapshot runs the
     * release itself, after it lets go of a Stop aimed at an ended run. */
    if (release) {
      this.#releaseTurn(session);
    }
  }

  /**
   * The stamp a `close-chat` press writes (TD4 rule 1). Before the first read every press defers it to that read. A
   * press that computes its own target, is untargeted, or finds no stamp takes the log's current run. A press that only
   * inherits the pending Stop's target keeps the stamp, unless a turn request wrote it: then it takes the current run
   * only when that run is not live.
   */
  #pressStamp(session: InternalSession, computedTarget: string | undefined): StopOver {
    const read = this.#logAsLastRead(session);
    if (read === undefined) {
      return deferredOver;
    }
    const pending = session.stop;
    const inherits = computedTarget === undefined && pending?.target !== undefined;
    if (!inherits || pending.over === undefined) {
      return { kind: 'run', runId: selectCurrentRun(read)?.runId };
    }
    return pending.over.kind === 'request' ? laterStamp(read) : pending.over;
  }

  /** A turn requested over a sidebar Stop ends its words (TD4 rule 1), tested before the request reaches the machine. */
  #stampTurnRequest(session: InternalSession): void {
    if (session.stop?.origin === 'close-chat') {
      session.stop = { ...session.stop, over: requestedOver };
      this.#chatTopics.get(session.chatId)?.emit();
    }
  }

  /** Save an admission refused because no turn host published it, as the gesture's refusal (TF5, TD4 rule 3). */
  #refuseUnpublishedAdmission(input: ChatTurnAdmissionInput, error: ChatTurnUnpublishedError): void {
    const session = this.#sessions.get(this.#keyOf(input.chatId, input.routeKey));
    if (session === undefined) {
      return;
    }
    session.persistenceActorRef.send({
      type: 'setPersistedError',
      error: refusalOfGesture(parseAdmissionFailureForPersistence(error), {
        kind: input.gesture.kind,
        projection: this.#logAsLastRead(session),
        createId: randomUuid,
      }),
    });
  }

  /**
   * TD4 rule 1: this page's sidebar Stop is pending and still has something to stop in the log as last read. In a
   * take-back; targeted, while the log's current run is its target or the run current at the press; untargeted, until
   * its cancel's run has ended in the ledger.
   */
  #sidebarStopShows(session: InternalSession, projection: ChatProjection | undefined): boolean {
    const { stop } = session;
    if (stop?.origin !== 'close-chat') {
      return false;
    }
    if (stop.withdrawing !== undefined) {
      return true;
    }
    if (stop.target === undefined) {
      return stop.sent === undefined || !hasEnded(projection?.ledger.runs[stop.sent]?.lifecycle);
    }
    if (projection === undefined) {
      return stop.over?.kind === 'deferred';
    }
    const current = selectCurrentRun(projection)?.runId;
    return current === stop.target || (stop.over?.kind === 'run' && stop.over.runId === current);
  }

  /**
   * TD4 rule 2's awaiting fact for the sidebar row: `#awaitsRun`, with its host-wait leg narrowed to a waited command
   * this page holds, while the log's current run is not live and the ledger does not hold the command's run. A host wait
   * with no command held reads the log, as the build's idle machine did.
   */
  #rowAwaitsRun(session: InternalSession, projection: ChatProjection | undefined): boolean {
    const wait = session.hostWait;
    if (session.commandInFlight || wait === undefined) {
      return this.#awaitsRun(session);
    }
    /* Only the host-wait leg is narrowed: a wait on another page's entry leaves this page's own command's legs. */
    if (this.#heldTurn(session)?.request.command?.commandId !== wait.commandId) {
      return this.#commandAwaitsRun(session);
    }
    const run = projection === undefined ? undefined : selectCurrentRun(projection);
    return (
      (run === undefined || !retainsLiveRun(run.lifecycle ?? 'none')) &&
      projection?.ledger.runs[wait.runId] === undefined
    );
  }

  /**
   * The copy's chat a call addresses (audit row 22): the named copy's, or, for a call that names only the chat, the copy
   * whose session, else observation, else projection was added last. A chat no copy holds gets a key no map holds.
   *
   * @param chatId - The chat.
   * @param routeKey - The copy, when the caller names it.
   * @returns The chat's key.
   */
  #keyOf(chatId: ChatId | ChatKey, routeKey?: string): ChatKey {
    if (typeof chatId !== 'string') {
      /* Interned again: a key a caller built is the store's own key for the same copy and chat. */
      return this.#chatKeys.of(chatId.routeKey, chatId.chatId);
    }
    if (routeKey !== undefined) {
      return this.#chatKeys.of(routeKey, chatId);
    }
    return (
      this.#sessions.latest(chatId) ??
      this.#observed.latest(chatId) ??
      this.#projections.latest(chatId) ??
      this.#inactiveProjections.latest(chatId) ??
      this.#chatKeys.of('', chatId)
    );
  }

  /** Bind the focused project's chats to its live session again, as focus arrives there (A7b). */
  #bindFocusedProject(projectId: WorkingCopyId | undefined): void {
    if (projectId === undefined) {
      return;
    }
    this.#bindProjectSession(projectId, this.#projectSessions.get(projectId));
  }

  /* Bind one live project's session as the registry reports it, or forget it when it closes (A7c). */
  #bindProjectSession(projectId: WorkingCopyId, ref: ProjectSessionActorRef | undefined): void {
    if (ref === undefined) {
      this.#projectSessions.delete(projectId);
    } else {
      this.#projectSessions.set(projectId, ref);
      this.#projectRunKeys.delete(projectId);
      this.#refreshProjectRuns(projectId);
    }
  }

  async #readForeignSegment(path: string, client = this.#deps.client): Promise<Uint8Array<ArrayBuffer>> {
    if (this.#foreignReadsActive < 4) {
      this.#foreignReadsActive++;
    } else {
      await new Promise<void>((resolve) => {
        this.#foreignReadWaiters.push(resolve);
      });
    }
    try {
      return await client.readFile(path);
    } finally {
      const next = this.#foreignReadWaiters.shift();
      if (next === undefined) {
        this.#foreignReadsActive--;
      } else {
        next();
      }
    }
  }

  /**
   * The connection one command attempt goes out on (WP-12 step 6, HP-06). While the chat's attachment is attached on
   * the host `connect` would dial now, the command borrows that attachment's client: its channel already re-sends an
   * unanswered command by its key, so a borrowed send is the same keyed send without a second connection's settings
   * read, roots sync, capability probe and hello. The borrowed close does nothing; the attachment owns the client.
   * Any failure on a borrowed client retires it for commands, so the retry in {@link sendHostCommand} dials afresh.
   * Otherwise, or when the connector cannot say where it would dial, the command dials its own connection as before.
   *
   * @param key - The chat the command is for.
   * @param connector - The chat's project connector.
   * @returns A client whose `close` the caller calls, as it would a dialled one.
   */
  async #connectForCommand(key: ChatKey, connector: ProjectHostConnector): Promise<ConnectedHostClient> {
    const observed = this.#observed.get(key);
    const client = observed?.client;
    if (
      observed === undefined ||
      client === undefined ||
      connector.placement === undefined ||
      !this.#lendsCommands(observed, client, connector)
    ) {
      return connector.connect(key.chatId);
    }
    const wanted = await connector.placement(key.chatId);
    /* Read again: the attachment may have moved or dropped while the placement was read. */
    if (
      wanted === undefined ||
      !this.#lendsCommands(observed, client, connector) ||
      wanted.hostId !== observed.placement?.hostId
    ) {
      return connector.connect(key.chatId);
    }
    const retired = this.#retiredCommandClients;
    return {
      ...client,
      placement: observed.placement,
      hostCommand: async (command) => {
        try {
          return await client.hostCommand(command);
        } catch (error) {
          retired.add(client);
          /* The attachment closed its client under this command: nothing was answered, so the key is sent again on a
           * connection of its own, as after any closed channel. */
          if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'CLIENT_CLOSED') {
            throw Object.assign(new Error('The chat attachment closed under a command.', { cause: error }), {
              code: 'CHANNEL_CLOSED',
            });
          }
          throw error;
        }
      },
      close: async () => undefined,
    };
  }

  /**
   * Whether `client` is still the attached connection of `observed`, on `connector`, and no command failed on it. A
   * local placement keeps no attachment status (HA2): its connection is attached while its live overlay is subscribed.
   */
  #lendsCommands(observed: ObservedChat, client: ConnectedHostClient, connector: ProjectHostConnector): boolean {
    return (
      observed.client === client &&
      (observed.ownStart === undefined ? observed.status === 'attached' : observed.subscribed === true) &&
      !this.#retiredCommandClients.has(client) &&
      this.#projectHostConnectors.get(observed.projectId) === connector
    );
  }

  /** Pin a prepared message before transmission so a lost acknowledgement cannot replay on another host. */
  async #connectQueuedCommand(
    session: InternalSession,
    connector: ProjectHostConnector,
    { queueId, signal }: { queueId: MessageId; signal: AbortSignal },
  ): ReturnType<ProjectHostConnector['connect']> {
    const client = await this.#connectForCommand(session.key, connector);
    try {
      signal.throwIfAborted();
      const destination = connectionPlacement(client.placement);
      await session.messageQueueStore.update((record) => {
        const item = record.items.find((entry) => entry.id === queueId);
        if (item?.command === undefined) {
          throw new Error('Queued message is no longer awaiting delivery.');
        }
        if (item.commandPlacement !== undefined && item.commandPlacement !== destination) {
          /* R1 (HA-I4): the person removes it or sends it here under a new id; it is never replayed elsewhere. */
          this.#pinElsewhere(session, { queueId, placement: item.commandPlacement });
          throw new Error("The latest turns are on another computer. They'll appear here when it's back online.");
        }
        if (destination === undefined || item.commandPlacement === destination) {
          return record;
        }
        return {
          ...record,
          items: record.items.map((entry) =>
            entry.id === queueId ? { ...entry, commandPlacement: destination } : entry,
          ),
        };
      });
      signal.throwIfAborted();
      return client;
    } catch (error) {
      await client.close();
      throw error;
    }
  }

  /** One serial outbox advancement; the session machine still owns turn admission. */
  async #advanceMessageQueue(
    session: InternalSession,
    signal: AbortSignal,
    canDeliver: boolean,
  ): Promise<QueueAdvanceResult> {
    return session.messageQueueStore.exclusive(async () => {
      let record = await session.messageQueueStore.read();
      signal.throwIfAborted();
      const projection = this.#projectionContext(session.key);
      if (projection === undefined || projection.fault !== undefined || !selectCaughtUp(projection)) {
        this.#loadOutbox(session, record, false);
        return this.#holdQueue(session, record.items, 'log-not-caught-up');
      }
      const observedPlacement = connectionPlacement(this.#connectedPlacement(session.key));
      for (const entry of record.items) {
        if (entry.command !== undefined && projection.ledger.applied[entry.command.commandId] !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- each acknowledgement reads the preceding durable queue state.
          record = await session.messageQueueStore.acknowledge(entry.id, entry.command.commandId, observedPlacement);
        } else if (
          entry.command === undefined &&
          entry.steer === undefined &&
          projection.ledger.applied[startCommandIdOf(entry.requestId)] !== undefined
        ) {
          /* STO-25 E2d: an unprepared send whose start (keyed by its run, the request id) the log already applied, from another
           * tab or before a crash, ends here; delivering it again would start a second turn. */
          // oxlint-disable-next-line no-await-in-loop -- each removal reads the preceding durable queue state.
          record = await session.messageQueueStore.update((current) => ({
            ...current,
            items: current.items.filter((item) => item.id !== entry.id),
          }));
        }
      }
      /* Loaded after the acknowledgements, so a command the log already applied is never drawn twice. */
      this.#loadOutbox(session, record, false);
      const connector = this.#projectHostConnectors.get(session.projectId);
      const gate = this.#outboxGate(session, record, {
        deliverable: canDeliver,
        host: connector !== undefined,
        turnHost: chatTurnAdmit(session.key) !== undefined,
        commandInFlight: session.commandInFlight,
        admitting: this.#isAdmittingTurn(session),
        chatLoading: session.persistenceActorRef.getSnapshot().context.isLoadingChat,
        hostWaiting: session.hostWait !== undefined && !session.hostWait.due,
      });
      /* The gate names why it holds (`no-host` included) before a missing host is read as nothing to do. */
      if (gate.kind === 'hold') {
        return this.#holdQueue(session, record.items, gate.reason);
      }
      /* Difference 8 (turn reduction TD1): a send is handed to the machine only over a log it has read quiet, so it
       * waits in the queue before the session's first read, and after a reset over a run last read live. The read's
       * own snapshot refreshes the queue. */
      if (gate.kind === 'deliver' && this.#logAtGesture(session) !== 'quiet') {
        return this.#holdQueue(session, record.items, 'log-not-caught-up');
      }
      /* HA-I7: a pick held for an unsettled own run is applied, writes and mark, before the head may leave (AR5-4). */
      if (session.deferredPick !== undefined) {
        return this.#holdQueue(session, record.items, 'pick-deferred');
      }
      if (gate.kind === 'empty' || connector === undefined) {
        return this.#holdQueue(session, record.items, 'empty');
      }
      const { item } = gate;
      if (gate.kind === 'replay' && item.command !== undefined) {
        session.queueHold = undefined;
        session.messageQueueRef.send({ type: 'loaded', items: record.items, sendingId: item.id });
        let acceptingPlacement: string | undefined;
        const { commandId } = item.command;
        const unknownEffect = (tags: Readonly<Record<string, string>>): void => {
          chatReadReporter.report('outbox.unknown-effect', { chatId: session.chatId, occurrence: commandId, tags });
        };
        /* TD3: an answer this page receives releases the turn in its step, and ends the host wait by its command id. */
        let released = false;
        try {
          let answer: Awaited<ReturnType<typeof sendHostCommand>>;
          try {
            answer = await this.#sendHostCommandFor(session.key)(
              async () => {
                const client = await this.#connectQueuedCommand(session, connector, { queueId: item.id, signal });
                acceptingPlacement = connectionPlacement(client.placement);
                return client;
              },
              item.command,
              { signal },
            );
          } catch (error) {
            /* U21: the connection kept failing past the command's bound, so whether it was applied is unknown. */
            const code = getErrno(error);
            if (code !== undefined && peerLossCodes.has(code)) {
              unknownEffect({ reason: 'peer-lost', code });
            }
            const lost = outboxWaitOf(commandId, { thrown: error });
            if (lost === undefined) {
              throw error;
            }
            answer = lost;
          }
          if (answer.status === 'refused' && answer.effect === 'unknown') {
            /* U8: the bounded re-send ran out with the effect still unknown. */
            unknownEffect({ reason: 'unknown-effect', code: answer.code });
          }
          /* HA-I4: a `wait` keeps the item to send again by its id; its effect, if unknown, is the log's to resolve. */
          const wait = outboxWaitOf(commandId, answer);
          if (wait !== undefined) {
            this.#holdForHost(session, { queueId: item.id, command: item.command, refusal: wait });
            return this.#holdQueue(session, record.items, 'host-wait');
          }
          /* `never`, `resume` and `reauth` end the item with the code's card. */
          if (answer.status === 'refused') {
            /* HA5 (I1): the chat's card words the code with its action; the strip says only that it was not sent. */
            const parsed = parseErrorForPersistence(refusalError(answer));
            session.persistenceActorRef.send({
              type: 'setPersistedError',
              /* NEW-1: stamped with where the log stood, so only a later run retires it, not the run before it. */
              error: commandRefusalOf(parsed, {
                requestId: commandId,
                runId: item.command.payload.runId,
                commandType: item.command.type,
                kind: 'send',
                projection: this.#projectionContext(session.key),
              }),
            });
            /* TD3 row 3 on a replay: the entry stays prepared and the strip offers Retry, as built. */
            released = true;
            this.#releaseTurn(session, { cause: 'refused', commandId });
            throw Object.assign(new Error('Your message wasn’t sent.'), { code: answer.code });
          }
          if (answer.effect !== 'durable' && !namesRunLive(answer)) {
            /* HA-I4 (HA4, `QueuePlacement`'s `AnswerNoop`): applied with nothing to do, and the answer names no run live.
             * The item ends with no receipt and no run, so it is never sent again and nothing waits on it; a Stop aimed
             * at its run has nothing to stop (TD3 row 5). */
            if (session.stop?.target === item.command.payload.runId) {
              this.#releaseStop(session);
            }
            released = true;
            this.#releaseTurn(session, { cause: 'nothing', commandId });
            const after = await session.messageQueueStore.end(item.id, commandId);
            this.#loadOutbox(session, after, false);
            return { items: after.items, status: 'changed' };
          }
          /* TD3 row 5, the answer naming the run live: acknowledged as an accepted command is, so the receipt keeps
           * the release's L2 off and the gate's `after-run-unseen` hold on until this page's log shows the run. */
        } catch (error) {
          /* No run started, so a Stop waiting for this replay's run has nothing to wait for. */
          if (session.stop?.target === item.command.payload.runId) {
            this.#releaseStop(session);
          }
          /* TD3 row 4 on a replay: released to `idle` with nothing stamped; the strip carries the error with Retry. An
           * abort is no outcome (row 9). */
          if (!released && !signal.aborted) {
            this.#releaseTurn(session, { cause: 'nothing', commandId });
          }
          throw error;
        }
        if (session.departing?.id === item.id) {
          /* Accepted: the thread keeps the request through the accepted gesture until its run folds, as a dispatch
           * does, so it never leaves both the thread and the strip while its turn starts. */
          session.acceptedGesture = {
            runId: item.command.payload.runId,
            request: { kind: 'send', message: item.message, queueId: item.id },
          };
          this.#presentTranscript(session, this.#projectionContext(session.key));
        }
        this.#endHostWait(session);
        const after = await session.messageQueueStore.acknowledge(item.id, item.command.commandId, acceptingPlacement);
        this.#handOff(session, { queueId: item.id, message: item.message, runId: item.command.payload.runId });
        this.#loadOutbox(session, after, false);
        return { items: after.items, status: 'changed' };
      }
      if (gate.kind === 'steer' && item.steer !== undefined) {
        signal.throwIfAborted();
        const { steer } = item;
        const connect = async (): Promise<ConnectedHostClient> => this.#connectForCommand(session.key, connector);
        /* From here the steer may reach the host, so a composer cancel no longer takes the entry back. */
        this.#handedSteers.add(steer.commandId);
        let answer = await this.#sendHostCommandFor(session.key)(connect, steer, { signal });
        if (answer.status === 'refused' && answer.code === 'COMMAND_UNREADABLE' && 'supersede' in steer.payload) {
          /* A host older than `supersede` refuses the field and applies nothing: the same cancel without it still
           * hands over, though that host records the old run as a Stop. */
          signal.throwIfAborted();
          answer = await this.#sendHostCommandFor(session.key)(
            connect,
            { ...steer, payload: { chatId: steer.payload.chatId, runId: steer.payload.runId } },
            { signal },
          );
        }
        if (answer.status === 'refused' && steerTargetEnded(answer, steer.payload.runId)) {
          /* The run ended before the cancel arrived (another may have started since): nothing was stopped. The log's
           * next change wakes the gate, which sends the entry as an ordinary send or holds it behind the new run. */
          return this.#holdQueue(session, record.items, 'steer-target-ended');
        }
        if (answer.status === 'refused') {
          throw new Error(`Could not steer: ${answer.message}`);
        }
        return this.#holdQueue(session, record.items, 'steered');
      }
      signal.throwIfAborted();
      session.queueHold = undefined;
      session.messageQueueRef.send({ type: 'loaded', items: record.items, sendingId: item.id });
      session.dispatchTask = undefined;
      await this.#requestTurn(
        session,
        {
          kind: 'send',
          message: item.message,
          queueId: item.id,
          requestId: item.requestId,
          ...(item.execution === undefined ? {} : { execution: item.execution }),
        },
        false,
      );
      if (session.stop?.withdrawing === item.id) {
        /* A Stop during admission took it back: it is held under this lock once this advance lets go. */
        return { items: record.items, status: 'waiting' };
      }
      if (
        this.#currentDispatch(session) === undefined &&
        session.stateActorRef.getSnapshot().matches({ run: 'refused' })
      ) {
        return this.#refuseQueuedSend(session, item);
      }
      await this.#currentDispatch(session);
      const after = await session.messageQueueStore.read();
      this.#loadOutbox(session, after, false);
      if (session.hostWait?.queueId === item.id) {
        return this.#holdQueue(session, after.items, 'host-wait');
      }
      const unpinned = after.items.find((entry) => entry.id === item.id);
      if (unpinned !== undefined && unpinned.command === undefined) {
        /* The host refused it and applied nothing (H-1): a refused send, as an admission refusal is. */
        return this.#refuseQueuedSend(session, unpinned);
      }
      return after.items.some((entry) => entry.id === item.id)
        ? {
            items: after.items,
            status: 'blocked',
            error: 'Message saved, but Tau couldn’t confirm it was delivered. Try again.',
          }
        : { items: after.items, status: 'changed' };
    });
  }

  /** Record (or clear) the queued message the store holds because its computer cannot be reached (R1). */
  #pinElsewhere(session: InternalSession, pinned: InternalSession['pinnedElsewhere']): void {
    if (
      session.pinnedElsewhere?.queueId === pinned?.queueId &&
      session.pinnedElsewhere?.placement === pinned?.placement
    ) {
      return;
    }
    session.pinnedElsewhere = pinned;
    this.#projectionTopics.get(session.chatId)?.emit();
    this.#chatTopics.get(session.chatId)?.emit();
  }

  /**
   * The outbox as this page just read it: the strip's rows and the record the gate reads its receipt from.
   *
   * @param session - The chat.
   * @param record - The outbox as read.
   * @param keepSending - Whether the entry this page is delivering stays marked as sending while it is still queued.
   * Only the advance itself, which decides what is sending, passes `false`.
   */
  #loadOutbox(session: InternalSession, record: ChatMessageQueueRecord, keepSending = true): void {
    session.outboxRecord = record;
    const pinned = session.pinnedElsewhere;
    if (
      pinned !== undefined &&
      !record.items.some((entry) => entry.id === pinned.queueId && entry.commandPlacement === pinned.placement)
    ) {
      /* Removed, sent here under a new id, or delivered where it was pinned: nothing is pinned elsewhere now. */
      this.#pinElsewhere(session, undefined);
    }
    const wait = session.hostWait;
    if (
      wait !== undefined &&
      !record.items.some((entry) => entry.id === wait.queueId && entry.command?.commandId === wait.commandId)
    ) {
      /* Delivered, acknowledged or taken back elsewhere: nothing is left to send again. */
      this.#endHostWait(session);
    }
    const { sendingId } = session.messageQueueRef.getSnapshot().context;
    const sending =
      keepSending && sendingId !== undefined && record.items.some((entry) => entry.id === sendingId)
        ? { sendingId }
        : {};
    session.messageQueueRef.send({ type: 'loaded', items: record.items, ...sending });
    this.#releaseTurn(session);
  }

  /**
   * The outbox's gate for this chat ({@link selectOutboxGate}).
   *
   * @param session - The chat.
   * @param record - The outbox's record.
   * @param readiness - This page's readiness to deliver, or `undefined` to ask only whether work is ahead of the head.
   * @returns The gate.
   */
  #outboxGate(
    session: InternalSession,
    record: Pick<ChatMessageQueueRecord, 'items' | 'afterRunId' | 'afterPlacement' | 'rebasedPlacement'>,
    readiness: OutboxReadiness | undefined,
  ): OutboxGate {
    const projection = this.#projectionContext(session.key);
    const known = projection !== undefined && projection.fault === undefined && selectCaughtUp(projection);
    const caught = known ? projection : undefined;
    const run = caught === undefined ? undefined : selectCurrentRun(caught);
    const observedPlacement = connectionPlacement(this.#connectedPlacement(session.key));
    return selectOutboxGate({
      items: record.items,
      caughtUp: caught !== undefined,
      readiness,
      live: isOpen(session.stateActorRef.getSnapshot()),
      run: caught === undefined || run === undefined ? undefined : { runId: run.runId, phase: selectRunPhase(caught) },
      afterRunUnseen: caught !== undefined && isAfterRunUnseen(record, caught.ledger, observedPlacement),
      withdrawing: session.stop?.withdrawing,
    });
  }

  /**
   * The outbox waits: log once per change which gate holds its head, so a queue that waits with nothing visibly
   * running names its reason in the console and in replays.
   */
  #holdQueue(session: InternalSession, items: readonly QueuedChatMessage[], reason: string): QueueAdvanceResult {
    const hold = items.length === 0 ? undefined : reason;
    if (hold !== undefined && hold !== session.queueHold) {
      const projection = this.#projectionContext(session.key);
      const run = projection === undefined ? undefined : selectCurrentRun(projection);
      logFacts('info', '[ChatSessionStore] queue held', {
        chatId: session.chatId,
        reason: hold,
        queued: items.length,
        runId: run?.runId,
        phase: projection === undefined ? undefined : selectRunPhase(projection),
        machine: session.stateActorRef.getSnapshot().value,
      });
    }
    session.queueHold = hold;
    return { items, status: 'waiting' };
  }

  /**
   * The host refused a prepared send with an owner wait (PERF-5, RH-R17): its writer is a paused tab, is changing
   * hands, or its host is closing. Nothing was applied, so the outbox keeps the command and sends it again by its key,
   * 250 ms later and doubling to 30 s, for as long as the wait lasts. Meanwhile the chat reads as queued, says why,
   * and offers Stop, which takes the send back ({@link ChatSessionStore.#takeBackWaitingSend}).
   */
  #holdForHost(
    session: InternalSession,
    {
      queueId,
      command,
      refusal,
    }: Readonly<{ queueId: MessageId; command: QueuedStartCommand; refusal: CommandRefusal }>,
  ): void {
    const previous = session.hostWait;
    const same = previous?.commandId === command.commandId ? previous : undefined;
    const attempt = same === undefined ? 0 : same.attempt + 1;
    clearTimeout(previous?.timer);
    if (same === undefined) {
      clearTimeout(previous?.line);
    }
    const timer = setTimeout(
      () => {
        this.#hostWaitRanOut(session, timer);
      },
      Math.min(hostWaitFirstDelay * 2 ** attempt, hostWaitLongestDelay),
    );
    const sentence = hostWaitSentence(refusal);
    const lined = sentence !== undefined;
    if (!lined) {
      clearTimeout(same?.line);
    }
    const line = lined
      ? (same?.line ??
        setTimeout(() => {
          const current = session.hostWait;
          if (this.#sessions.get(session.key) === session && current !== undefined && current.line === line) {
            session.hostWait = { ...current, lineShown: true };
            this.#chatTopics.get(session.chatId)?.emit();
          }
        }, outboxWaitLineMilliseconds))
      : undefined;
    session.hostWait = {
      queueId,
      commandId: command.commandId,
      runId: command.payload.runId,
      attempt,
      due: false,
      sentence: sentence ?? '',
      lineShown: lined && (same?.lineShown ?? false),
      cue: !lined,
      timer,
      line,
    };
    this.#refreshReconnecting(session.key);
    if (previous?.commandId !== command.commandId || previous.sentence !== session.hostWait.sentence) {
      logFacts('info', '[ChatSessionStore] send waits for its host', {
        chatId: session.chatId,
        queueId,
        code: refusal.code,
      });
      this.#chatTopics.get(session.chatId)?.emit();
    }
    this.#refreshStatus(session);
    const { stop } = session;
    if (stop?.target === command.payload.runId && stop.withdrawing === undefined) {
      /* A Stop pressed while the send was out: nothing ran, so the person's own Stop takes it back. */
      if (stop.origin === 'stop-button' || stop.origin === 'stop-shortcut' || stop.origin === 'close-chat') {
        void this.#takeBackWaitingSend(session, stop.origin);
      } else {
        this.#releaseStop(session);
      }
    }
  }

  /** A waiting send's backoff ran out: the outbox may send it again. */
  #hostWaitRanOut(session: InternalSession, timer: ReturnType<typeof setTimeout>): void {
    const current = session.hostWait;
    if (this.#sessions.get(session.key) !== session || current?.timer !== timer) {
      return;
    }
    session.hostWait = { ...current, due: true };
    session.messageQueueRef.send({ type: 'retry' });
  }

  /** The send no longer waits for its host: delivered, acknowledged, taken back or gone. */
  #endHostWait(session: InternalSession): void {
    const wait = session.hostWait;
    if (wait === undefined) {
      return;
    }
    clearTimeout(wait.timer);
    clearTimeout(wait.line);
    session.hostWait = undefined;
    this.#refreshReconnecting(session.key);
    this.#refreshStatus(session);
    this.#chatTopics.get(session.chatId)?.emit();
  }

  /**
   * An admission refused this send (credits, a model it cannot reach, a missing host), so nothing was sent. The chat's
   * banner says why. A lone send with an empty composer is held and offered back to it, as a refused send always has
   * been (I5), so a retry is the person's own Send and never a second copy of the same request; if the composer takes
   * new text before the offer lands, the composer keeps it and the send stays held. A send the composer cannot take
   * because it already holds new text, or one with others queued behind it, keeps its place, blocked: the queue's
   * order never changes, and the strip offers Retry with the reason, which a held row would not show.
   */
  async #refuseQueuedSend(session: InternalSession, item: QueuedChatMessage): Promise<QueueAdvanceResult> {
    /* The chat's card says why when the refusal is its saved error (TF5); the strip names only what did not happen. */
    const reason = session.persistenceActorRef.getSnapshot().context.persistedError;
    if (isComposerEmpty(session)) {
      const after = await session.messageQueueStore.update((record) =>
        record.items.length === 1 && record.items[0]?.id === item.id && record.items[0].command === undefined
          ? { ...record, items: [parkSend(record.items[0])] }
          : record,
      );
      this.#loadOutbox(session, after, false);
      const parked = after.items[0];
      if (after.items.length === 1 && parked?.id === item.id && parked.held === true) {
        void this.#offerToComposer(session, parked);
        return { items: after.items, status: 'waiting' };
      }
    }
    const current = await session.messageQueueStore.read();
    this.#loadOutbox(session, current, false);
    return {
      items: current.items,
      status: 'blocked',
      /* The chat's failure region says why (with the parsed failure, once): the strip names only what did not happen.
       * The reason is the failure as recorded, a coded one as raw JSON (staging re-check 7). */
      error: reason === undefined ? 'This message wasn’t sent. Try again.' : 'This message wasn’t sent.',
    };
  }

  /**
   * Drop the command a refused send was pinned to (H-1). Only that command: an entry that has since been prepared again
   * or delivered is left as it is. A failed write leaves the pin, which the outbox shows as undelivered, as before.
   */
  async #unpinRefusedSend(session: InternalSession, queueId: MessageId, commandId: string): Promise<void> {
    try {
      await session.messageQueueStore.update((record) =>
        record.items.some((item) => item.id === queueId && item.command?.commandId === commandId)
          ? {
              ...record,
              items: record.items.map((item) =>
                item.id === queueId && item.command?.commandId === commandId ? unprepared(item) : item,
              ),
            }
          : record,
      );
    } catch (error) {
      console.warn('[ChatSessionStore] a refused send could not be unpinned', session.chatId, error);
    }
  }

  #currentDispatch(session: InternalSession): Promise<void> | undefined {
    return session.dispatchTask;
  }

  #invalidateRemoteRead(key: ChatKey): void {
    this.#remoteReadVersions.set(key, (this.#remoteReadVersions.get(key) ?? 0) + 1);
  }

  #startRemoteObservation(key: ChatKey, projectId: WorkingCopyId): boolean {
    const watch = this.#deps.watchRecordFile;
    if (watch === undefined) {
      return false;
    }
    if (this.#remoteObservations.has(key)) {
      return true;
    }
    const relativeDirectory = `${chatRecordsPath(key.chatId)}/events`;
    const directory = `/projects/${projectId}/${relativeDirectory}`;
    /* The directory itself or one above it, as the watch spells paths (project-relative) or absolutely. */
    const holdsDirectory = (path: string): boolean =>
      path === '' ||
      path === relativeDirectory ||
      relativeDirectory.startsWith(`${path}/`) ||
      path === directory ||
      directory.endsWith(`/${path}`) ||
      directory.startsWith(`${path}/`);
    const observation = new ObservationService<void>({
      resource: directory,
      watch: (invalidate, reset) => {
        let active = true;
        const registration = watch(
          directory,
          (event) => {
            if (!active) {
              return;
            }
            if (event.type === 'reset') {
              const projection = this.#projections.get(key);
              if (projection !== undefined) {
                this.#validatedDisplays.delete(projection);
              }
              reset();
              return;
            }
            const paths = event.type === 'rename' ? [event.oldPath, event.newPath] : [event.path];
            // This is the foreign segment directory, not the owned events.jsonl
            // writer or chat.json metadata. A summary, deletion or rename of it or of
            // any ancestor also refolds it, and so does a pull that brought nothing
            // new (XD3, round 18).
            if (
              paths.some(
                (path) =>
                  path.endsWith('.jsonl') ||
                  path.endsWith(`/${chatPulledAtFileName}`) ||
                  path === chatPulledAtFileName ||
                  holdsDirectory(path),
              )
            ) {
              invalidate();
            }
          },
          { recursive: true },
        );
        return {
          ready: registration.ready,
          closed: registration.closed,
          dispose() {
            active = false;
            registration.dispose();
          },
        };
      },
      invalidate: () => {
        this.#invalidateRemoteRead(key);
      },
      read: async (fence) => {
        await this.#readRemoteSegments(key, projectId, fence);
      },
    });
    this.#remoteObservations.set(key, observation);
    observation.subscribe(() => {
      // A disposed observation was replaced or released; its successor's scan is the one an empty transcript waits for.
      if (!observation.isDisposed) {
        this.#resumeTranscriptAfterForeignScan(key);
        this.#latchIfForeignScanLost(key);
      }
    });
    observation.acquire();
    return true;
  }

  /**
   * Where the scan of the history other devices wrote for a chat stands. Until it has read, an empty local log does not
   * show the chat empty (I21); a scan that failed, or a watch that closed before it read, settles the load.
   */
  #foreignScanState(key: ChatKey): 'pending' | 'read' | 'failed' {
    const version = this.#remoteReadVersions.get(key);
    const observation = this.#remoteObservations.get(key);
    if (observation !== undefined && !observation.isDisposed) {
      switch (observation.getSnapshot().status) {
        case 'registering':
        case 'pending': {
          return 'pending';
        }
        case 'ready': {
          return 'read';
        }
        // A watch that closed reads nothing more, and closing invalidated its last read: the lane cannot present it.
        case 'error':
        case 'closed': {
          return 'failed';
        }
      }
    }
    if (version === undefined) {
      return 'read';
    }
    if (this.#remoteReadEndedVersions.get(key) !== version) {
      return 'pending';
    }
    return this.#remoteReadFailedVersions.get(key) === version ? 'failed' : 'read';
  }

  /** Settle an empty transcript that waited for the scan of other devices' history, once that scan has ended. */
  #resumeTranscriptAfterForeignScan(key: ChatKey): void {
    const session = this.#sessions.get(key);
    if (session?.transcriptAwaitsForeignScan !== true) {
      return;
    }
    const scan = this.#foreignScanState(key);
    if (scan === 'pending') {
      return;
    }
    const projection = this.#projectionContext(key);
    if (scan === 'read') {
      // A log that has not caught up is not settled yet: its catch-up materializes and settles it, unless the host
      // refused the read, and nothing will catch it up.
      if (projection === undefined || !selectCaughtUp(projection)) {
        if (this.#observed.get(key)?.status !== 'refused') {
          return;
        }
        session.transcriptAwaitsForeignScan = false;
        this.#latchTranscriptSettled(session);
        return;
      }
      // Present what the scan brought: a new materialization settles the transcript, with or without turns.
      this.#presentTranscript(session, projection);
    }
    session.transcriptAwaitsForeignScan = false;
    this.#latchTranscriptSettled(session);
  }

  /**
   * Settle a chat whose local log has answered while the watch of other devices' history has ended without a read
   * that counts, so the lane cannot present the log. Nothing will until the client is replaced, so the load has settled
   * (I21).
   */
  #latchIfForeignScanLost(key: ChatKey): void {
    const session = this.#sessions.get(key);
    if (
      session === undefined ||
      session.transcriptSettled ||
      this.#displayedTranscript(session).length > 0 ||
      !this.#logRead(key) ||
      this.#foreignScanState(key) !== 'failed'
    ) {
      return;
    }
    // A local log the lane can still present settles through its own materialization.
    // A page that is not the log's end is not settled yet; nor is a log the lane can still present.
    const projection = this.#projectionContext(key);
    if (projection === undefined || !selectCaughtUp(projection) || this.#hasDisplayAuthority(key, projection)) {
      return;
    }
    session.transcriptAwaitsForeignScan = false;
    this.#latchTranscriptSettled(session);
  }

  #stopRemoteObservationIfUnused(key: ChatKey): void {
    if (this.#observed.has(key) || this.#sessions.has(key)) {
      return;
    }
    this.#remoteObservations.get(key)?.dispose();
    this.#remoteObservations.delete(key);
    this.#invalidateRemoteRead(key);
  }

  async #refreshRemoteSegmentsSafely(chatId: ChatId, projectId: WorkingCopyId): Promise<void> {
    try {
      await this.refreshRemoteSegments(chatId, projectId);
    } catch (error) {
      console.warn('[ChatSessionStore] foreign chat log could not be read', chatId, error);
    }
  }

  /**
   * Recompute which outbox entry the thread shows as sent ({@link selectDepartingSend}) and tell views when it moved.
   * A send a Stop is taking back is never shown again, even while its removal is still being written.
   */
  #refreshDeparting(session: InternalSession): void {
    if (this.#sessions.get(session.key) !== session) {
      return;
    }
    const queue = session.messageQueueRef.getSnapshot();
    /* Entries and receipt from one read: every record the strip draws passes through `#loadOutbox` first. */
    const record = session.outboxRecord;
    const gate = record === undefined ? undefined : this.#outboxGate(session, record, undefined);
    const departing =
      queue.status === 'active' && record !== undefined && gate !== undefined
        ? selectDepartingSend({ ...queue.context, items: record.items }, gate)
        : undefined;
    /* While the log as last read shows a live run (after a reset over a run read live), the gate's `deliver` item stays
     * a queued row, as the build's `machine-live` left it; a replayed entry and the one being sent stay departing. */
    const read = this.#logAsLastRead(session);
    const behindLive =
      gate?.kind === 'deliver' &&
      departing?.id === gate.item.id &&
      departing.id !== queue.context.sendingId &&
      read !== undefined &&
      retainsLiveRun(selectRunPhase(read));
    const shown = behindLive ? undefined : departing;
    if (shown?.id === session.departing?.id && shown?.message === session.departing?.message) {
      return;
    }
    session.departing = shown;
    this.#messagePresentations.delete(session.key);
    this.#chatTopics.get(session.chatId)?.emit();
  }

  /**
   * Take back a send the host has not been handed yet (send/queue/stop lifecycle F2).
   *
   * Nothing ran, so nothing is cancelled: the admission is abandoned, the outbox entry is removed under the delivery
   * lock, and only once the removal is confirmed does the message go back to the composer, as if it had never been
   * sent. Until then the Stop stays pressed. If another page delivered the send first, the Stop cancels the run it
   * started instead, so the request is never both sent and back in the composer. A send whose command is already
   * prepared or in flight is not this: it is stopped like any run.
   *
   * @param session - The chat.
   * @param origin - The gesture that asked.
   * @param disposition - Whether the send goes back to the composer (Stop) or is dropped (the composer holds it).
   * @returns The withdrawal, settling to what became of the send, or `undefined` when the Stop was not this, so a run
   *   is cancelled instead.
   */
  #withdrawDepartingSend(
    session: InternalSession,
    origin: StopOrigin,
    disposition: WithdrawalDisposition = 'offer',
  ): Promise<QueuedSendOutcome> | undefined {
    const { departing } = session;
    if (departing === undefined || departing.command !== undefined || session.stop?.withdrawing !== undefined) {
      return undefined;
    }
    const snapshot = session.stateActorRef.getSnapshot();
    const held = selectChatGesture(snapshot);
    const admitting =
      snapshot.matches({ run: 'admitting' }) &&
      held?.kind === 'send' &&
      (held.queueId ?? held.message.id) === departing.id;
    /* Past admission the command is being prepared: only a cancel can stop it now. */
    if (!admitting && (isOpen(snapshot) || session.commandInFlight)) {
      return undefined;
    }
    logFacts('info', '[ChatSessionStore] queued send withdrawn', {
      chatId: session.chatId,
      messageId: departing.id,
      origin,
    });
    session.stop = {
      origin,
      withdrawing: departing.id,
      target: departing.requestId,
      sent: undefined,
      cancelId: undefined,
      over: session.stop?.over,
    };
    if (admitting) {
      session.stateActorRef.send({ type: 'withdrawTurn', queueId: departing.id });
    }
    this.#refreshDeparting(session);
    this.#chatTopics.get(session.chatId)?.emit();
    return this.#finishWithdrawal(session, departing, { disposition });
  }

  /**
   * Take back a send the composer cancelled after its queue write: as Stop takes back the departing send, or, for one
   * still queued behind other work, by removing it under the delivery lock while it is unsent. The composer kept its
   * text, so nothing is offered back.
   *
   * @returns `cancelled` when no host was handed it, else `sent`.
   */
  async #takeBackWrittenSend(session: InternalSession, id: string): Promise<QueuedSendOutcome> {
    this.#refreshDeparting(session);
    if (session.departing?.id === id) {
      return (await this.#withdrawDepartingSend(session, 'composer-cancel', 'drop')) ?? 'sent';
    }
    /* A holder: the write's callback runs inside the await. */
    const taken = { removed: false };
    try {
      const after = await session.messageQueueStore.exclusive(async () =>
        session.messageQueueStore.update((current) => {
          const entry = current.items.find((candidate) => candidate.id === id);
          if (entry === undefined || entry.command !== undefined || this.#steerHandedOver(session, entry)) {
            return current;
          }
          taken.removed = true;
          return { ...current, items: current.items.filter((candidate) => candidate.id !== id) };
        }),
      );
      if (this.#sessions.get(session.key) === session) {
        this.#loadOutbox(session, after);
      }
    } catch (error) {
      console.warn('[ChatSessionStore] a cancelled send could not be taken back', session.chatId, error);
      return 'sent';
    }
    logFacts('info', '[ChatSessionStore] queued send cancelled', {
      chatId: session.chatId,
      messageId: id,
      removed: taken.removed,
    });
    return taken.removed ? 'cancelled' : 'sent';
  }

  /**
   * Whether an outbox entry was never handed to a host, so a Stop may take it back. A steered send counts: the gate
   * delivers it only after its steer's run ended. So does a prepared send whose every answer was an owner wait, read
   * under the delivery lock, where no re-send of it is out, while the log holds no run of it (PERF-5).
   */
  #steerHandedOver(session: InternalSession, entry: QueuedChatMessage): boolean {
    if (entry.steer === undefined) {
      return false;
    }
    const { commandId } = entry.steer;
    return (
      this.#handedSteers.has(commandId) || this.#projectionContext(session.key)?.ledger.applied[commandId] !== undefined
    );
  }

  #unsent(session: InternalSession, item: QueuedChatMessage, waited: HostWait | undefined): boolean {
    if (item.command === undefined) {
      return true;
    }
    if (waited === undefined) {
      return false;
    }
    /* Not whether the wait still stands: a replay refused for good or thrown ends it by its command id (TD2), and the
     * send is still taken back. */
    return (
      item.command.commandId === waited.commandId &&
      this.#projectionContext(session.key)?.ledger.runs[waited.runId] === undefined
    );
  }

  /** The turn a taken-back waiting send held ends with nothing placed: the chat holds nothing afterwards. */
  #letGoOfWaitingTurn(session: InternalSession, waited: HostWait): void {
    this.#endHostWait(session);
    session.stateActorRef.send({ type: 'withdrawTurn', queueId: waited.queueId });
    /* After the machine let go of the turn, so the status its subscribers hear reads it (TD5). */
    this.#refreshStatus(session);
    this.#scheduleDisposalIfUnheld(session);
  }

  /**
   * Take back a send that waits for its host (PERF-5). Every answer so far applied nothing, and under the delivery
   * lock no re-send is out, so the command is dropped and the send is offered to the composer, as a send stopped
   * during admission is ({@link ChatSessionStore.#finishWithdrawal}). The thread and the strip leave it out meanwhile.
   */
  async #takeBackWaitingSend(session: InternalSession, origin: StopOrigin): Promise<void> {
    const wait = session.hostWait;
    const entry = session.outboxRecord?.items.find((item) => item.id === wait?.queueId);
    if (wait === undefined || entry === undefined) {
      this.#releaseStop(session);
      return;
    }
    logFacts('info', '[ChatSessionStore] waiting send withdrawn', {
      chatId: session.chatId,
      messageId: entry.id,
      origin,
    });
    session.stop = {
      origin,
      withdrawing: entry.id,
      target: wait.runId,
      sent: undefined,
      cancelId: undefined,
      over: session.stop?.over,
    };
    this.#refreshDeparting(session);
    this.#chatTopics.get(session.chatId)?.emit();
    await this.#finishWithdrawal(session, entry, { waited: wait });
  }

  /**
   * Offer a withdrawn send back to the composer. Under the delivery lock, so no page is handing it over meanwhile, it
   * stays at the head of the outbox, held, and so does the work queued behind it: as behind a stopped run, that goes
   * out only with Send now. Then the composer is offered it ({@link ChatSessionStore.#offerToComposer}).
   */
  async #finishWithdrawal(
    session: InternalSession,
    departing: QueuedChatMessage,
    {
      waited,
      disposition = 'offer',
    }: { readonly waited?: HostWait; readonly disposition?: WithdrawalDisposition } = {},
  ): Promise<QueuedSendOutcome> {
    let record: ChatMessageQueueRecord;
    try {
      record = await session.messageQueueStore.exclusive(async () =>
        session.messageQueueStore.update((current) => {
          if (!current.items.some((item) => item.id === departing.id && this.#unsent(session, item, waited))) {
            return current;
          }
          /* Dropped: the composer kept the text, and the work queued behind it goes on as it would have. */
          if (disposition === 'drop') {
            return { ...current, items: current.items.filter((item) => item.id !== departing.id) };
          }
          return {
            ...current,
            items: current.items.map((item) =>
              item.id === departing.id
                ? parkSend(unprepared(item))
                : item.command === undefined && item.steer === undefined
                  ? parkSend(item)
                  : item,
            ),
          };
        }),
      );
    } catch (error) {
      /* Nothing changed: the Stop did not land, so it is let go and offered again, and the send goes on as it was. */
      console.warn('[ChatSessionStore] a withdrawn send could not be held', session.chatId, error);
      this.#releaseStop(session);
      this.#refreshDeparting(session);
      return 'sent';
    }
    if (this.#sessions.get(session.key) === session) {
      this.#loadOutbox(session, record);
    }
    const kept = record.items.find((item) => item.id === departing.id);
    let outcome: QueuedSendOutcome = 'sent';
    if (disposition === 'drop' && kept === undefined && record.afterRunId !== departing.requestId) {
      /* Taken out under the delivery lock before any host was handed it. */
      if (waited !== undefined) {
        this.#letGoOfWaitingTurn(session, waited);
      }
      this.#releaseStop(session);
      outcome = 'cancelled';
    } else if (disposition === 'offer' && kept?.held === true && kept.command === undefined) {
      if (waited !== undefined) {
        this.#letGoOfWaitingTurn(session, waited);
      }
      await this.#offerToComposer(session, kept);
      this.#releaseStop(session);
      outcome = 'cancelled';
    } else if (disposition === 'offer' && (kept !== undefined || record.afterRunId === departing.requestId)) {
      /* Another page prepared or handed it over first: its run is the one to stop, whenever the log has it. */
      if (session.stop?.withdrawing === departing.id) {
        session.stop = { ...session.stop, withdrawing: undefined };
      }
      void this.#cancelSessionRun(session, departing.requestId);
    } else {
      /* Removed from another page, or (dropped) already handed over: nothing is left to stop here. The composer's
       * cancel says nothing then, and Stop stays the person's. */
      this.#releaseStop(session);
    }
    this.#refreshDeparting(session);
    if (session.messageQueueRef.getSnapshot().status === 'active') {
      session.messageQueueRef.send({ type: 'refresh' });
    }
    return outcome;
  }

  /**
   * The host took back a request this page stopped (`TURN_WITHDRAWN`): its run holds the old identity, so it comes back
   * as a fresh send at the head of the outbox, held, and is then offered to the composer
   * ({@link ChatSessionStore.#offerToComposer}). As with a withdrawal, the person stopped, so every unprepared,
   * unsteered send queued behind it is held until Send now, and a new send goes ahead of them.
   *
   * @param session - The chat.
   * @param message - The request the host took back.
   */
  async #returnTakenBack(session: InternalSession, message: MyUIMessage, attempt = 0): Promise<void> {
    const id = generateMessageId();
    const entry: QueuedChatMessage = {
      id,
      requestId: generateRunId(),
      message: { ...message, id },
      held: true,
    };
    try {
      const record = await session.messageQueueStore.update((current) => ({
        ...current,
        items: [
          entry,
          ...current.items.map((item) =>
            item.command === undefined && item.steer === undefined ? parkSend(item) : item,
          ),
        ],
      }));
      if (this.#sessions.get(session.key) === session) {
        this.#loadOutbox(session, record);
      }
    } catch (error) {
      /* It cannot be kept: an empty composer takes it directly. One that holds new text keeps it, and the outbox is
       * asked again before the person is told, since the thread no longer shows the request. */
      console.warn('[ChatSessionStore] a taken-back send could not be kept in the outbox', session.chatId, error);
      if (await this.#restoreStoppedDraft(session, message)) {
        this.#draftReturnTopics.get(session.chatId)?.emit();
        return;
      }
      if (attempt < takeBackRetries && this.#sessions.get(session.key) === session) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, takeBackRetryDelay * 2 ** attempt);
        });
        await this.#returnTakenBack(session, message, attempt + 1);
        return;
      }
      const text = message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
      session.persistenceActorRef.send({
        type: 'setPersistedError',
        error: parseErrorForPersistence(new Error(`The stopped message could not be saved. It read: ${text}`)),
      });
      return;
    }
    await this.#offerToComposer(session, entry);
  }

  /**
   * Offer a send that did not go out back to the composer, so it is never in no place at all.
   *
   * The send is already held in the outbox, where only the person's Send now moves it. An empty composer takes it, and
   * only then does the outbox let go of it; a composer that took new text meanwhile keeps that text, and the send stays
   * held in the strip. Either way it is in one place, and never lost.
   *
   * @param session - The chat.
   * @param entry - The held outbox entry.
   * @returns Whether the composer took it.
   */
  async #offerToComposer(session: InternalSession, entry: QueuedChatMessage): Promise<boolean> {
    if (this.#sessions.get(session.key) !== session) {
      return false;
    }
    session.offering = entry.id;
    this.#chatTopics.get(session.chatId)?.emit();
    const transfer = this.#transferToComposer(session, entry);
    session.composerWork.add(transfer);
    try {
      const taken = await transfer;
      if (taken) {
        this.#draftReturnTopics.get(session.chatId)?.emit();
      }
      return taken;
    } catch (error) {
      console.warn('[ChatSessionStore] a returned send could not reach the composer', session.chatId, error);
      return false;
    } finally {
      session.composerWork.delete(transfer);
      if (session.offering === entry.id) {
        session.offering = undefined;
        this.#chatTopics.get(session.chatId)?.emit();
      }
    }
  }

  /**
   * Move a parked send into the composer. Its bytes are copied first, outside the delivery lock: a copy is idempotent,
   * and a send whose bytes did not all copy stays parked, where the chat's own copies still serve its Send now. Then,
   * under the lock that delivery and Send now take, so no page sends it meanwhile, only a send still parked here comes
   * back, and the outbox lets go of it only once the composer's own record holds it.
   *
   * @returns Whether the composer took it.
   */
  async #transferToComposer(session: InternalSession, entry: QueuedChatMessage): Promise<boolean> {
    if (!(await this.#retainAttachments(session, entry.message))) {
      return false;
    }
    return session.messageQueueStore.exclusive(async () => {
      const current = await session.messageQueueStore.read();
      const parked = current.items.find((item) => item.id === entry.id);
      if (
        parked?.held !== true ||
        parked.command !== undefined ||
        parked.steer !== undefined ||
        this.#sessions.get(session.key) !== session ||
        !isComposerEmpty(session)
      ) {
        return false;
      }
      if (!(await this.#writeDraft(session, parked.message))) {
        return false;
      }
      try {
        const record = await session.messageQueueStore.update((current) => ({
          ...current,
          items: current.items.filter((item) => item.id !== entry.id),
        }));
        if (this.#sessions.get(session.key) === session) {
          this.#loadOutbox(session, record);
        }
      } catch (error) {
        /* The composer has it, and the outbox still holds it until Send now: the person sees it twice, never zero. */
        console.warn('[ChatSessionStore] a returned send could not leave the outbox', session.chatId, error);
      }
      return true;
    });
  }

  /**
   * The departing send is the host's from here: it has a turn of its own. The log may already have folded its request,
   * or even its end, while the acknowledgement was written, so the handoff is reconciled with it at once.
   */
  #handOff(
    session: InternalSession,
    { queueId, message, runId }: Readonly<{ queueId: MessageId; message: MyUIMessage; runId: StoredRunId }>,
  ): void {
    if (session.departing?.id !== queueId) {
      return;
    }
    session.handedOff = { queueId, message, runId };
    const projection = this.#projectionContext(session.key);
    if (projection !== undefined) {
      this.#settleHandedOff(session, projection);
    }
  }

  /**
   * The request the thread showed as departing has a turn of its own from here: once the log has it, its run's rows
   * describe it, and once that run has ended, a Stop no longer aims at it.
   */
  #settleHandedOff(session: InternalSession, projection: ChatProjection): void {
    const { handedOff } = session;
    if (handedOff === undefined) {
      return;
    }
    const lifecycle = projection.ledger.runs[handedOff.runId]?.lifecycle;
    if (lifecycle === 'completed' || lifecycle === 'failed' || lifecycle === 'cancelled') {
      session.handedOff = undefined;
      this.#chatTopics.get(session.chatId)?.emit();
    } else if (handedOff.logged !== true && projection.views[handedOff.runId]?.user !== undefined) {
      /* The log has the request: the run's own rows describe it from here, and it can be edited like any other. */
      session.handedOff = { ...handedOff, logged: true };
      this.#chatTopics.get(session.chatId)?.emit();
    }
  }

  /**
   * Send the Stop's cancel, once and to the right run.
   *
   * @param session - The chat.
   * @param target - A run the Stop must cancel once the log has it (a send prepared or handed over when Stop was
   *   pressed); by default the command this page dispatched, else the log's current run.
   * @param accepted - The host just accepted this page's command for the run, so an ended attempt this page's log
   *   still shows is the one before it (a resume shares its run id), not proof that nothing runs.
   */
  async #cancelSessionRun(session: InternalSession, target?: StoredRunId, accepted = false): Promise<void> {
    if (session.stop === undefined) {
      return;
    }
    if (target !== undefined) {
      session.stop = { ...session.stop, target };
    }
    const { stop } = session;
    const projected = this.#projectionContext(session.key);
    const runId =
      stop.target ??
      this.#turnRun(session) ??
      /* Never the log's current run while a command is out: the Stop is the command's (TD5). */
      (session.commandInFlight
        ? this.#refusedReadCommandRun(session)
        : projected === undefined
          ? undefined
          : selectCurrentRun(projected)?.runId);
    const entry = runId === undefined ? undefined : projected?.ledger.runs[runId];
    const lifecycle = entry?.lifecycle;
    const cancelRunId = runId === undefined ? undefined : commandableRunId(runId);
    if (
      runId === undefined ||
      cancelRunId === undefined ||
      (!accepted && (lifecycle === 'completed' || lifecycle === 'failed' || lifecycle === 'cancelled'))
    ) {
      /* Nothing live to cancel: a Stop over a run that already ended must not wait for an end that came before it,
       * nor send a cancel the host can only refuse. A run an earlier version of Tau recorded takes no command. */
      this.#releaseStop(session);
      return;
    }
    if (stop.sent === runId) {
      return;
    }
    const connector = this.#projectHostConnectors.get(session.projectId);
    if (connector === undefined || (stop.target !== undefined && entry === undefined)) {
      /* Owed: a live run whose host is not attached yet, or a handed-over send the log has not shown yet. The cancel
       * is sent when the host attaches (`publishProjectHostConnector`) or the run reaches the log (`#syncProjection`).
       * The Stop stays pressed until then. */
      return;
    }
    const command: HostCommand = {
      type: 'cancel',
      commandId: generateCommandId(),
      payload: {
        chatId: commandableChatIdOf(session.chatId),
        runId: cancelRunId,
        /* The person's own Stop takes the request back when the turn was not kept yet (`TURN_WITHDRAWN`), into an
         * empty composer only: with new text there, the request stays in the thread as an ordinary stop. */
        ...((stop.origin === 'stop-button' || stop.origin === 'stop-shortcut') && isComposerEmpty(session)
          ? { withdraw: true }
          : {}),
      },
    };
    session.stop = { ...stop, sent: runId, cancelId: command.commandId };
    /* The sidebar row reads an untargeted Stop's `sent` run (TD4 rule 1): this write can change its words. */
    this.#chatTopics.get(session.chatId)?.emit();
    if ('withdraw' in command.payload) {
      session.takeBackRunId = runId;
    }
    logStop(command, stop.origin);
    let failure: Error | undefined;
    try {
      let answer = await this.#sendHostCommandFor(session.key)(
        async () => this.#connectForCommand(session.key, connector),
        command,
      );
      if (answer.status === 'refused' && answer.code === 'COMMAND_UNREADABLE' && 'withdraw' in command.payload) {
        if (!this.#ownsLiveAttempt(session, { cancelId: command.commandId, runId, attempt: entry?.attempt })) {
          /* The Stop settled, or its run ended and resumed, while the host refused: the retry is no longer the
           * person's, and it must not stop an attempt nobody asked to stop. */
          return;
        }
        /* A host older than `withdraw` refuses the field and applies nothing: the same cancel without it still stops
         * the run, which then keeps its request in the thread. */
        answer = await this.#sendHostCommandFor(session.key)(
          async () => this.#connectForCommand(session.key, connector),
          {
            ...command,
            payload: { chatId: command.payload.chatId, runId: command.payload.runId },
          },
        );
      }
      if (answer.status === 'refused' && answer.code === 'RUN_NOT_LIVE') {
        /* The run ended before the cancel arrived: the Stop has nothing left to do, and nothing went wrong. */
        if (sentCancel(session) === command.commandId) {
          this.#releaseStop(session);
        }
        return;
      }
      if (answer.status === 'refused') {
        failure = refusalError(answer);
      }
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
    if (failure !== undefined && sentCancel(session) === command.commandId) {
      /* The cancel did not land: let go of the Stop so the composer offers it again, rather than waiting for an end
       * nothing asked for. */
      logFacts('warn', '[ChatSessionStore] stop did not reach the host', {
        chatId: session.chatId,
        runId,
        reason: failure.message,
      });
      session.persistenceActorRef.send({
        type: 'setPersistedError',
        error: commandRefusalOf(parseErrorForPersistence(failure), {
          requestId: command.commandId,
          runId,
          commandType: 'cancel',
          kind: 'stop',
          projection: this.#projectionContext(session.key),
        }),
      });
      this.#releaseStop(session);
    }
  }

  /** Whether the cancel `cancelId` is still the pending Stop's, and the attempt it aimed at is still the live one. */
  #ownsLiveAttempt(
    session: InternalSession,
    { cancelId, runId, attempt }: Readonly<{ cancelId: CommandId; runId: StoredRunId; attempt: number | undefined }>,
  ): boolean {
    if (sentCancel(session) !== cancelId) {
      return false;
    }
    const entry = this.#projectionContext(session.key)?.ledger.runs[runId];
    return (
      entry === undefined ||
      ((attempt === undefined || entry.attempt === attempt) &&
        entry.lifecycle !== 'completed' &&
        entry.lifecycle !== 'failed' &&
        entry.lifecycle !== 'cancelled')
    );
  }

  /** A Stop that has nothing left to wait for: the composer leaves `stopping`. The turn's levels are read again (TD2). */
  #releaseStop(session: InternalSession): void {
    if (session.stop !== undefined) {
      session.stop = undefined;
      this.#chatTopics.get(session.chatId)?.emit();
      this.#releaseTurn(session);
    }
  }

  /**
   * The log at a gesture (TD1): `unknown` before the session's first read, and while that log's current run is live and
   * a fixed Stop is pending (`stop.withdrawing` or `stop.target`, which a new request cannot re-aim); otherwise `live`
   * or `quiet` by the current run of the log as last read.
   */
  #logAtGesture(session: InternalSession): ChatLogAtGesture {
    const read = this.#logAsLastRead(session);
    if (read === undefined) {
      return 'unknown';
    }
    if (!retainsLiveRun(selectRunPhase(read))) {
      return 'quiet';
    }
    return fixedStop(session) ? 'unknown' : 'live';
  }

  /**
   * L2's facts (TD2): no command of this chat is in flight from this page, the caught-up ledger holds neither the turn's
   * run nor its command, the outbox as last loaded holds no entry prepared with the turn's command, and its receipt does
   * not name the turn's run as handed over and still unseen.
   */
  #outboxGone(session: InternalSession, turn: ChatTurn, caught: ChatProjection): boolean {
    const commandId = turn.request.command?.commandId;
    const record = session.outboxRecord;
    if (session.commandInFlight || record === undefined) {
      return false;
    }
    if (caught.ledger.runs[turn.runId] !== undefined) {
      return false;
    }
    if (commandId !== undefined && caught.ledger.applied[commandId] !== undefined) {
      return false;
    }
    if (record.items.some((item) => item.command !== undefined && item.command.commandId === commandId)) {
      return false;
    }
    const observedPlacement = connectionPlacement(this.#connectedPlacement(session.key));
    return !(record.afterRunId === turn.runId && isAfterRunUnseen(record, caught.ledger, observedPlacement));
  }

  /**
   * The one sender of `turnReleased`, `logQuiet`, `logLive` and `logRefused` (chat session turn reduction TD2). Every
   * rule is a level read again at each run: on every caught-up projection snapshot and when the log becomes read, after
   * the store's handler of each machine transition, at every load of the outbox record, when the chat's read is refused
   * for good, and at every `#releaseStop`. An answer this page received is handed in as `outcome` (TD3) and releases the
   * turn in the same step; it also ends a host wait for its command, with or without a turn.
   *
   * @param session - The chat.
   * @param outcome - An answer this page received for a command: refused for good, or applied with nothing to do.
   */
  #releaseTurn(session: InternalSession, outcome?: CommandOutcome): void {
    if (this.#sessions.get(session.key) !== session) {
      return;
    }
    const machine = session.stateActorRef;
    if (machine.getSnapshot().status !== 'active') {
      return;
    }
    if (outcome !== undefined) {
      this.#sendRelease(session, outcome);
    }
    const turn = selectChatTurn(machine.getSnapshot());
    const projection = this.#projectionContext(session.key);
    const caught =
      projection !== undefined && projection.fault === undefined && selectCaughtUp(projection) ? projection : undefined;
    if (turn !== undefined && caught !== undefined) {
      /* L1: the turn's run ended in the ledger above the turn's attempt (a pause is not an end). */
      const run = caught.ledger.runs[turn.runId];
      if (run !== undefined && hasEnded(run.lifecycle) && run.attempt > turn.attempt) {
        this.#sendRelease(session, { cause: 'ended', runId: turn.runId, attempt: run.attempt });
      } else if (turn.request.queueId !== undefined && this.#outboxGone(session, turn, caught)) {
        /* L2: the queued send's command left the outbox with no run, and no page sends it any more. */
        this.#sendRelease(session, { cause: 'gone', commandId: turn.request.command?.commandId });
      }
    }
    const snapshot = machine.getSnapshot();
    /* L3: the chat's read is refused for good; a dispatched turn and any held gesture are refused with it. */
    if (
      this.#observed.get(session.key)?.status === 'refused' &&
      (snapshot.matches({ run: 'dispatched' }) || snapshot.matches({ run: 'holding' }))
    ) {
      const wait = session.hostWait;
      if (wait !== undefined && wait.commandId === turn?.request.command?.commandId) {
        this.#endHostWait(session);
      }
      /* The turn L3 releases with its command out keeps that command's run as a Stop's target (TD5). */
      if (session.commandInFlight && selectChatTurn(snapshot) !== undefined) {
        session.runRefusedWithCommandOut = this.#turnRun(session);
      }
      session.seedAwaitsDispatch = false;
      machine.send({ type: 'logRefused' });
      return;
    }
    if (!snapshot.matches({ run: { holding: 'log' } })) {
      return;
    }
    const read = this.#logAsLastRead(session);
    if (read === undefined) {
      return;
    }
    if (!retainsLiveRun(selectRunPhase(read))) {
      /* L4: the log as last read is quiet: the held gesture is admitted. */
      machine.send({ type: 'logQuiet' });
      return;
    }
    if (snapshot.matches({ run: { holding: { log: 'unread' } } }) && !fixedStop(session)) {
      /* L5: the log's run is live and no fixed Stop is pending: ask it to stop, once. */
      machine.send({ type: 'logLive' });
    }
  }

  /**
   * Tell the machine of one release (TD2). The host wait for the released command ends in the same step, with or without
   * a turn.
   */
  #sendRelease(session: InternalSession, release: ChatTurnRelease): void {
    const turn = selectChatTurn(session.stateActorRef.getSnapshot());
    const commandId =
      release.cause === 'ended'
        ? turn?.runId === release.runId
          ? turn.request.command?.commandId
          : undefined
        : release.commandId;
    const wait = session.hostWait;
    if (wait !== undefined && commandId !== undefined && wait.commandId === commandId) {
      this.#endHostWait(session);
    }
    session.stateActorRef.send({ type: 'turnReleased', ...release });
    /* After the machine let go of the turn, so the status its subscribers hear reads it (TD5). */
    this.#refreshStatus(session);
    this.#scheduleDisposalIfUnheld(session);
  }

  async #finishSeedLocalLogCheck(
    session: InternalSession,
    attachment: Actor<typeof hostAttachment>,
    check: Promise<Uint8Array<ArrayBuffer>>,
  ): Promise<void> {
    let empty = false;
    let failure: unknown;
    try {
      const bytes = await check;
      empty = bytes.byteLength === 0;
    } catch (error) {
      const code = getErrno(error);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        empty = true;
      } else {
        failure = error;
      }
    }
    if (
      session.seedLocalLogCheck !== check ||
      session.pendingSeedGesture === undefined ||
      this.#sessions.get(session.key) !== session ||
      this.#observed.get(session.key)?.attachment !== attachment
    ) {
      return;
    }
    session.seedLocalLogCheck = undefined;
    if (failure !== undefined) {
      console.warn('[ChatSessionStore] local chat log could not be checked', session.chatId, failure);
      session.persistenceActorRef.send({
        type: 'setPersistedError',
        error: parseErrorForPersistence(
          failure instanceof Error ? failure : new Error('Local chat log could not be checked.', { cause: failure }),
        ),
      });
    }
    if (empty) {
      session.seedLocalLogEmpty = true;
      this.#noteLogRead(session);
      this.startPendingSeed(session.key);
    }
  }

  /**
   * Start reading the chat's own segment from the file (HA1, HA-I1), where this device holds the chat's files and the
   * chat is placed here: the browser and desktop placements, and a device-relative `tau serve` (`origin`, `loopback:`)
   * whose log this device already holds rows of, as one sharing the folder does. A paired computer, a remote daemon
   * or an external agent keeps the host read whatever the folder holds (residual R1).
   *
   * @param key - The observed chat.
   * @param observed - Its observation.
   * @returns Whether the chat is local: decided by the source's first pass, which must hold the file (`current`);
   *   any other first verdict stops the source and keeps the host read, so a chat is never left with neither.
   */
  async #startOwnSource(key: ChatKey, observed: ObservedChat): Promise<boolean> {
    const start = Symbol('own-start');
    observed.ownStart = start;
    /* Read through a call: a newer start or a stop lands across each await. */
    const superseded = (): boolean => observed.ownStart !== start || this.#observed.get(key) !== observed;
    /* Not local: this start, unless a newer one replaced it, leaves nothing pending. */
    const notLocal = (): false => {
      if (!superseded()) {
        observed.ownStart = undefined;
        observed.ownHeldUnsettled = undefined;
        /* A pick waiting on the run this start held unsettled (HA-I7) waits no longer. */
        this.#projectionTopics.get(key.chatId)?.emit();
        /* Not local: an overlay lost while this start decided is the host read again, with its retry (remote). */
        this.#overlayIsRemote(key, observed);
      }
      return false;
    };
    const directory = `/projects/${observed.projectId}/${chatRecordsPath(key.chatId)}`;
    const { client } = this.#deps;
    const held = async (path: string): Promise<boolean> => {
      try {
        return await client.exists(path);
      } catch {
        return false;
      }
    };
    /* ponytail: a directory of foreign segments alone (no own log, no record) keeps the host read. The foreign scan
     * already reads those segments with no host (HA-I1 holds for every turn they carry), so the own source would add
     * only an empty own segment's authority, which no record vouches for there (HA0 row 18 is green on this path). */
    const [ownLog, record] = await Promise.all([held(`${directory}/events.jsonl`), held(`${directory}/chat.json`)]);
    if (superseded() || (!ownLog && !record)) {
      return notLocal();
    }
    let settings: Awaited<ReturnType<ChatSessionStore['getChatHostSettings']>>;
    try {
      settings = await this.getChatHostSettings(key);
    } catch {
      settings = undefined;
    }
    const execution = settings?.activeExecution;
    const host = execution === undefined ? undefined : daemonPlacementOf(execution);
    const placedHere =
      execution === undefined ||
      (execution.kind === 'tau' &&
        (host === undefined || host === desktopAgentHostId || (ownLog && isDeviceRelativeHostId(host))));
    /* A chat stored under an id the agent host refuses has no log this page reads as a host's. */
    const chatId = hostChatIdOf(key.chatId);
    if (superseded() || !placedHere || chatId === undefined) {
      return notLocal();
    }
    const { createOwnSegmentSource } = await loadCode(async () => import('#services/chat-own-segment-source.js'));
    if (superseded()) {
      return false;
    }
    const first = Promise.withResolvers<boolean>();
    let decided = false;
    observed.ownDecide = first.resolve;
    observed.source = createOwnSegmentSource({
      chatId,
      directory,
      client: () => this.#deps.client,
      projection: {
        getSnapshot: () => this.#projectionOf(key).getSnapshot(),
        send: (event) => {
          this.#projectionOf(key).send(event);
        },
      },
      onVerdict: (verdict) => {
        if (superseded()) {
          return;
        }
        if (!decided) {
          decided = true;
          observed.ownDecide = undefined;
          observed.ownHeldUnsettled = undefined;
          const local = verdict === 'current' || verdict === 'deleted';
          if (!local) {
            this.#stopOwnSource(observed);
            this.#projectionTopics.get(key.chatId)?.emit();
          }
          first.resolve(local);
          if (!local) {
            this.#overlayIsRemote(key, observed);
            return;
          }
          this.#watchOwnFiles(key.chatId, observed);
        }
        this.#ownVerdict(key, observed, verdict);
      },
      onRewrite: () => {
        chatReadReporter.report('own.rewrite', {
          chatId: key.chatId,
          occurrence: `${key.chatId}:own:${String(this.#projectionContext(key)?.ledger.position.cursor ?? 0)}`,
          tags: { reason: 'shrink' },
        });
      },
      onStaleRun: () => {
        if (!superseded()) {
          this.#attachInPage(key, observed);
        }
      },
    });
    return first.promise;
  }

  /**
   * Watch the chat's `chat.json` for the session's life (TQ2 C): a change and a `reset` (the watch lost events) each
   * cause one read, which tells the session's persistence actor `recordChanged`, so a refusal saved or cleared in
   * another tab shows here at once. The outbox's kind of watch, wrapped as the outbox's is. A watch that closes or fails
   * is refreshed once when it had stayed registered for at least a second, the floor the own files' watch uses; one that
   * cannot stay open is not re-opened in a loop, and the tab keeps its last read until the chat's next load. Where the
   * store is given no `watchRecordFile` nothing is watched.
   *
   * @returns The release, called at the session's disposal.
   */
  #watchChatRecord(
    projectId: WorkingCopyId,
    chatId: ChatId,
    persistence: Pick<ChatSession['persistenceActorRef'], 'send'>,
  ): () => void {
    const { watchRecordFile } = this.#deps;
    if (watchRecordFile === undefined) {
      return () => undefined;
    }
    const path = `/projects/${projectId}/${chatRecordsPath(chatId)}/chat.json`;
    const observation = new ObservationService<void>({
      resource: path,
      watch: (invalidate: () => void, reset: () => void) =>
        watchRecordFile(path, (event) => {
          if (event.type === 'reset') {
            reset();
          } else {
            invalidate();
          }
        }),
      read: async (fence) => {
        if (fence.isCurrent()) {
          persistence.send({ type: 'recordChanged' });
        }
      },
    });
    const lease = observation.acquire();
    let registeredAt = performance.now();
    const unsubscribe = lease.subscribe(() => {
      const { status } = lease.getSnapshot();
      if ((status === 'closed' || status === 'error') && performance.now() - registeredAt >= 1000) {
        registeredAt = performance.now();
        lease.refresh();
      }
    });
    return () => {
      unsubscribe();
      lease.release();
    };
  }

  /**
   * Another tab or app writing the chat's own files (a shared folder's `tau serve`) wakes the source, as the host's
   * watch of its log woke the host read; the foreign segments have their own watch. Any event wakes it, a reset
   * included. A watch that closes wakes it too and is registered again; one that closes within a second of opening is
   * left to the source's next current read, so a watch that cannot stay open is not re-opened in a loop.
   */
  #watchOwnFiles(chatId: ChatId, observed: ObservedChat): void {
    observed.ownWatch?.dispose();
    const registeredAt = performance.now();
    observed.ownWatchAt = registeredAt;
    const watch = this.#deps.watchRecordFile?.(`/projects/${observed.projectId}/${chatRecordsPath(chatId)}`, () => {
      observed.source?.wake();
    });
    observed.ownWatch = watch;
    const dropped = async (): Promise<void> => {
      try {
        await watch?.closed;
      } catch {
        /* A watch that failed is closed too. */
      }
      if (observed.ownWatch === watch && watch !== undefined) {
        observed.ownWatch = undefined;
        if (observed.source !== undefined && performance.now() - registeredAt >= 1000) {
          this.#watchOwnFiles(chatId, observed);
        }
        observed.source?.wake();
      }
    };
    void dropped();
  }

  #stopOwnSource(observed: ObservedChat): void {
    observed.ownStart = undefined;
    observed.ownResetVersion = undefined;
    observed.ownDecide?.(false);
    observed.ownDecide = undefined;
    observed.source?.stop();
    observed.source = undefined;
    observed.ownWatch?.dispose();
    observed.ownWatch = undefined;
  }

  /** What the own source's pass decided (HA-I3a): read authority, the deleted state, or nothing new. */
  #ownVerdict(key: ChatKey, observed: ObservedChat, verdict: OwnSegmentVerdict): void {
    if (this.#observed.get(key) !== observed) {
      return;
    }
    if ((verdict === 'missing') !== (observed.ownMissing === true)) {
      observed.ownMissing = verdict === 'missing' || undefined;
      this.#projectionTopics.get(key.chatId)?.emit();
    }
    /* `unreadable` keeps the authority it had: a failed read is retried, and the file still holds the chat. */
    if (verdict !== 'unreadable') {
      const wasCurrent = observed.ownCurrent === true;
      observed.ownCurrent = verdict === 'current';
      if (wasCurrent && !observed.ownCurrent) {
        /* A pick waiting on this source's run (HA-I7) waits no longer, nor does the cue on its overlay. */
        this.#projectionTopics.get(key.chatId)?.emit();
        this.#refreshReconnecting(key);
      }
    }
    if (verdict === 'deleted') {
      observed.ownResetVersion = undefined;
      this.#stopOwnSource(observed);
      this.#invalidateDeletedProjection(key);
      return;
    }
    /* `missing` keeps the turns shown (R8's line is HA5's); `unreadable` keeps them and reads again. */
    if (verdict !== 'current') {
      return;
    }
    observed.ownResetVersion = this.#projectionContext(key)?.resetVersion;
    if (observed.ownWatch === undefined && performance.now() - (observed.ownWatchAt ?? -Infinity) >= 1000) {
      this.#watchOwnFiles(key.chatId, observed);
    }
    observed.attachment?.send({ type: 'own-read' });
    this.#resumeOverlay(key, observed);
    this.#refreshReconnecting(key);
    this.#syncProjection(key);
    this.#unreadTopic.emit();
    this.#latchIfForeignScanLost(key);
    this.startPendingSeed(key);
    this.#settle(key, observed);
  }

  /**
   * Whether this page read the chat's own log: from the file on a local placement (HA-I1), as of the projection's
   * current reset (a reset the store sends waits for the source's next pass), else a host answer.
   */
  #logRead(key: ChatKey): boolean {
    const actor = this.#projections.get(key);
    if (actor === undefined || this.#deletedProjections.has(actor)) {
      return false;
    }
    const observed = this.#observed.get(key);
    return (
      (observed?.ownResetVersion !== undefined &&
        observed.ownResetVersion === this.#projectionContext(key)?.resetVersion) ||
      this.#answeredLogReads.has(key)
    );
  }

  /** The placement the chat's connection reached: a local placement's is kept across an overlay loss (HA-I2). */
  #connectedPlacement(key: ChatKey): ObservedChat['placement'] {
    const observed = this.#observed.get(key);
    return observed?.ownStart !== undefined || observed?.status === 'attached' ? observed.placement : undefined;
  }

  /**
   * Whether the chat's own segment, read from the file, shows a run that has not settled (HA-I5, HA-I7). A chat this
   * device does not read from the file (a remote host's) never does: its pick is not deferred on a host that may be gone.
   */
  #ownRunUnsettled(key: ChatKey): boolean {
    const projection = this.#projectionContext(key);
    const observed = this.#observed.get(key);
    /* A restarting source (a pick) of a chat that was local keeps its unsettled run until the new start decides. */
    const own =
      observed?.ownCurrent === true || (observed?.ownStart !== undefined && observed.ownHeldUnsettled === true);
    return own && projection !== undefined && selectCaughtUp(projection) && retainsLiveRun(selectRunPhase(projection));
  }

  /** Resolve once the chat's own run has settled; reject when `signal` aborts (a newer pick). */
  async #ownRunSettled(key: ChatKey, signal: AbortSignal): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let unsubscribe = (): void => undefined;
      const check = (): void => {
        if (signal.aborted) {
          unsubscribe();
          reject(signal.reason as Error);
        } else if (!this.#ownRunUnsettled(key)) {
          unsubscribe();
          resolve();
        }
      };
      unsubscribe = this.subscribeProjection(key.chatId, check);
      signal.addEventListener('abort', check, { once: true });
      check();
    });
  }

  /**
   * HA-I5: on open and on every live (re)subscribe, send `attach` once while the own segment shows an unsettled run.
   * It routes as every command does, by the stored records (HA-I7); the host's `checkDriver` decides.
   */
  #settle(key: ChatKey, observed: ObservedChat): void {
    const subscription = observed.subscriptions ?? 0;
    const connector = this.#projectHostConnectors.get(observed.projectId);
    if (
      subscription === 0 ||
      observed.settledFor === subscription ||
      observed.ownCurrent !== true ||
      connector === undefined ||
      !this.#ownRunUnsettled(key)
    ) {
      return;
    }
    observed.settledFor = subscription;
    void this.#sendAttach(key, async () => connector.connect(key.chatId));
  }

  /** Send `attach` for a chat; its answer is the host's to act on, and a failure is the next trigger's to repeat. */
  async #sendAttach(key: ChatKey, connect: () => ReturnType<ProjectHostConnector['connect']>): Promise<void> {
    /* A chat stored under an id the agent host refuses has no log a host could hold. */
    const chatId = hostChatIdOf(key.chatId);
    if (chatId === undefined) {
      return;
    }
    try {
      await this.#sendHostCommandFor(key)(connect, {
        type: 'attach',
        commandId: generateCommandId(),
        payload: { chatId },
      });
    } catch {
      /* HA-I5 sends again on the next open, (re)subscribe or stale poll. */
    }
  }

  /**
   * HA-I5's stale span completed: `attach` on this build's own host, whatever the record says; one at a time. The
   * source paces the re-sends (`inPageAttachBackoffMilliseconds`).
   */
  #attachInPage(key: ChatKey, observed: ObservedChat): void {
    const connector = this.#projectHostConnectors.get(observed.projectId);
    if (connector === undefined || this.#inPageAttaching.has(key)) {
      return;
    }
    this.#inPageAttaching.add(key);
    const attach = async (): Promise<void> => {
      try {
        await this.#sendAttach(key, async () => connector.connect(key.chatId, { inPage: true }));
      } finally {
        this.#inPageAttaching.delete(key);
      }
    };
    void attach();
  }

  /**
   * Every command goes through here: an answer whose cursor reaches the fold's end wakes the own source.
   *
   * @param key - The copy's chat the command is sent for (audit row 22): its answer reaches that copy, never another
   * copy that holds the same chat id.
   * @returns The command sender for that copy's chat, as `sendHostCommand` takes a command.
   */
  #sendHostCommandFor(key: ChatKey): typeof sendHostCommand {
    return async (connect, command, options) =>
      this.#answerHostCommand(key, await sendHostCommand(connect, command, options));
  }

  #answerHostCommand(key: ChatKey, answer: CommandAnswer): CommandAnswer {
    const observed = this.#observed.get(key);
    if (observed !== undefined && answer.status !== 'refused') {
      /* The host answers: a waiting overlay is dialled on the next own read, not after its backoff. */
      observed.overlayRedialAt = undefined;
    }
    const { cursor } = answer as { readonly cursor?: unknown };
    const projection = this.#projectionContext(key);
    if (typeof cursor === 'number' && projection !== undefined && cursor >= projection.ledger.position.cursor) {
      observed?.source?.wake();
    }
    return answer;
  }

  #stopObservedAttachment(key: ChatKey, observed: ObservedChat): void {
    clearTimeout(observed.lossReport);
    observed.lossReport = undefined;
    this.#answeredLogReads.delete(key);
    if (observed.subscribed === true) {
      observed.subscribed = false;
    }
    const session = this.#sessions.get(key);
    if (session !== undefined) {
      session.seedLocalLogEmpty = false;
      session.seedLocalLogCheck = undefined;
    }
    observed.attachment?.stop();
    observed.attachment = undefined;
    observed.placement = undefined;
    observed.client = undefined;
    observed.connecting?.settle();
    observed.connecting = undefined;
    observed.status = 'unknown';
    this.#refreshReconnecting(key);
  }

  /**
   * Fold one host read answer, reporting `own.rewrite` when the fold resets the own projection (HA0): the host said
   * the reader is ahead or of another identity, or a version-1 host clamped. Every host read answer reaches the
   * projection here (facts pages fold inside the attachment's capture, which keeps the reset version); a reset the
   * store sends itself does not pass here, so it is not reported.
   *
   * @param key - The chat the answer is for.
   * @param answer - The host's read answer.
   */
  #foldHostAnswer(key: ChatKey, answer: ChatProjectionReadAnswer): void {
    const before = this.#projectionContext(key);
    this.#projectionOf(key).send({ type: 'batch', answer });
    const after = this.#projectionContext(key);
    if (before === undefined || after === undefined || after.resetVersion === before.resetVersion) {
      return;
    }
    const reason =
      answer.status === 'refused'
        ? answer.reason
        : before.ledger.position.sourceGeneration !== undefined &&
            'sourceGeneration' in answer &&
            answer.sourceGeneration !== before.ledger.position.sourceGeneration
          ? 'identity-mismatch'
          : 'clamped';
    chatReadReporter.report('own.rewrite', {
      chatId: key.chatId,
      occurrence: `${key.chatId}:${String(after.resetVersion)}`,
      tags: { reason },
    });
  }

  /**
   * HA0: report what a lost or refused host read leaves the person with, once the loss has lasted
   * {@link chatReadLossBoundMilliseconds}; the caller passes no leadership handoff (`owner-fenced`). A session that never
   * displayed its own segment is a cold, hidden transcript (once per session); a caught-up own run still open is an
   * unsettled orphan candidate (once per run). Reporting only: nothing here changes what the store does.
   *
   * @param key - The chat whose host read was lost or refused.
   * @param observed - Its observation, whose attachment met the loss.
   * @param reason - Why the read ended, as a bounded tag.
   */
  #armLossReport(key: ChatKey, observed: ObservedChat, reason: string): void {
    if (observed.lossReport !== undefined) {
      return;
    }
    const tags = { reason };
    observed.lossReport = setTimeout(() => {
      observed.lossReport = undefined;
      if (this.#observed.get(key) !== observed || (observed.status !== 'lost' && observed.status !== 'refused')) {
        return;
      }
      const session = this.#sessions.get(key);
      if (session !== undefined && session.displayedOwn === undefined) {
        chatReadReporter.report('chat.read.cold-hidden', { chatId: key.chatId, occurrence: session, tags });
      }
      const projection = this.#projectionContext(key);
      const run =
        projection !== undefined && selectCaughtUp(projection) && opensRun(selectRunPhase(projection))
          ? selectCurrentRun(projection)
          : undefined;
      if (run !== undefined) {
        chatReadReporter.report('run.unsettled.own', { chatId: key.chatId, occurrence: run.runId, tags });
      }
    }, chatReadLossBoundMilliseconds); // Bound: chatReadLossBoundMilliseconds.
  }

  /**
   * FP10: the host this chat reads from cannot load its code in this page, and the page has stopped replacing its
   * worker (the resident worker reports `WORKER_LOAD_FAILED` only past its bound). A held turn waits for that very read
   * (a seed starts only after one, {@link ChatSessionStore.startPendingSeed}), so it would wait unseen whenever the read
   * met the failure before the turn's own command did, or before the chat had loaded and could hold an error. The chat
   * shows the failure as a command's would be shown, once its load is done: its card offers Reload, never Try again.
   *
   * @param session - The chat whose host attachment met the failure.
   * @param error - The failure, with its code.
   */
  async #showHostLoadFailure(session: InternalSession, error: unknown): Promise<void> {
    /* A chat still loading takes no error, and its load sets the chat's own: the failure goes once the load is done. */
    await waitUnlessGone(session.persistenceActorRef, (snapshot) => !snapshot.context.isLoadingChat);
    if (
      this.#sessions.get(session.key) !== session ||
      // The worker loaded while the chat did: R9 is already past.
      this.#observed.get(session.key)?.hostLoadFailure === undefined ||
      session.persistenceActorRef.getSnapshot().context.persistedError?.code === 'WORKER_LOAD_FAILED'
    ) {
      return;
    }
    const failure =
      error instanceof Error
        ? error
        : Object.assign(new Error('The agent host worker did not load.'), { code: 'WORKER_LOAD_FAILED' });
    session.persistenceActorRef.send({ type: 'setPersistedError', error: parseErrorForPersistence(failure) });
  }

  /** The host's code loaded after all: R9 no longer holds, and the chat drops the card it saved for it. */
  #clearHostLoadFailure(key: ChatKey, observed: ObservedChat): void {
    observed.hostLoadFailure = undefined;
    const persistence = this.#sessions.get(key)?.persistenceActorRef;
    if (persistence?.getSnapshot().context.persistedError?.code === 'WORKER_LOAD_FAILED') {
      persistence.send({ type: 'clearPersistedError' });
    }
  }

  /**
   * A local placement's live overlay met `event` (HA2). Reading never needed it (HA-I2), so the chat's read keeps its
   * authority and no attachment state is kept: a loss leaves the overlay waiting, and the chat's next own read starts
   * it again ({@link ChatSessionStore.#resumeOverlay}), with no timer of its own (D17's local branch is gone).
   */
  #overlayStatus(
    key: ChatKey,
    { observed, attachment }: Readonly<{ observed: ObservedChat; attachment: Actor<typeof hostAttachment> }>,
    event: HostAttachmentStatus,
  ): void {
    if (event.type === 'attachment.attached') {
      this.#clearHostLoadFailure(key, observed);
      return;
    }
    if (observed.subscribed === true) {
      observed.subscribed = false;
    }
    /* Transient: an uncoded end, or a `wait`-class code; a thrown cause without one (a non-durable root, no config)
     * or a `never` code is terminal and has its own residual. */
    const code = getErrno(event.error);
    observed.overlayTerminal = code === undefined ? event.error !== undefined : refusalOf(code).retry !== 'wait';
    const held =
      observed.subscribedAt !== undefined && performance.now() - observed.subscribedAt >= overlayHeldMilliseconds;
    observed.subscribedAt = undefined;
    const losses = held ? 0 : (observed.overlayLosses ?? 0);
    observed.overlayLosses = losses + 1;
    observed.overlayRedialAt =
      performance.now() + Math.min(overlayRedialFirstMilliseconds * 2 ** losses, overlayRedialLongestMilliseconds);
    if (event.type === 'attachment.lost' && isWorkerCodeLoadFailure(event.error)) {
      /* FP10: this page cannot load the host's code; the overlay is not started again for the page's life. */
      observed.hostLoadFailure = event.error;
      const session = this.#sessions.get(key);
      if (session !== undefined) {
        void this.#showHostLoadFailure(session, event.error);
      }
    }
    queueMicrotask(() => {
      if (observed.attachment === attachment) {
        attachment.stop();
        observed.attachment = undefined;
        observed.client = undefined;
      }
    });
    this.#refreshReconnecting(key);
  }

  /**
   * Start a waiting live overlay again: the publisher of its wait is the own read (HA-I9), paced by the overlay's
   * redial backoff (250 ms doubling to 30 s per loss, reset by a subscription), so a host that keeps failing is not
   * dialled on every read.
   */
  #resumeOverlay(key: ChatKey, observed: ObservedChat): void {
    if (
      this.#observed.get(key) === observed &&
      observed.attachment === undefined &&
      observed.hostLoadFailure === undefined &&
      performance.now() >= (observed.overlayRedialAt ?? -Infinity)
    ) {
      this.#startObservedAttachment(key, observed);
    }
  }

  /** The chat is not local after all: its overlay is the remote host read, whose retry is the attachment's (D17). */
  #overlayIsRemote(key: ChatKey, observed: ObservedChat): void {
    observed.overlayLosses = undefined;
    observed.subscribedAt = undefined;
    observed.overlayRedialAt = undefined;
    observed.overlayTerminal = undefined;
    queueMicrotask(() => {
      this.#resumeOverlay(key, observed);
    });
  }

  /**
   * HA-I8's cause facts: the outbox head re-sends after a lost answer or a `wait` code with no line of its own
   * (`waitLineOf`), or a local
   * chat's live overlay that was subscribed waits again for a transient cause while its own run is unsettled. Never in
   * a `paused` phase (an approval or a question), on a cold open's first connect, or over a coded terminal cause.
   */
  #reconnectingCause(key: ChatKey, observed: ObservedChat): boolean {
    const projection = this.#projectionContext(key);
    const phase = projection !== undefined && selectCaughtUp(projection) ? selectRunPhase(projection) : undefined;
    if (phase === 'paused') {
      return false;
    }
    if (this.#sessions.get(key)?.hostWait?.cue === true) {
      return true;
    }
    return (
      observed.ownCurrent === true &&
      observed.subscribed === false &&
      observed.overlayTerminal !== true &&
      observed.hostLoadFailure === undefined &&
      phase !== undefined &&
      opensRun(phase)
    );
  }

  /**
   * Follow R1's fact as the cue follows its causes: a remote read lost for less than {@link reconnectingCueMilliseconds}
   * is the HA3 retry's to heal, so the line waits that long and never flashes over a brief loss. ponytail: the same
   * bound as the cue, not a timeouts row of its own.
   */
  #refreshUnreachable(key: ChatKey, observed: ObservedChat): void {
    const announce = (unreachable: boolean): void => {
      if ((observed.unreachable === true) !== unreachable) {
        observed.unreachable = unreachable;
        this.#projectionTopics.get(key.chatId)?.emit();
      }
    };
    if (!unreadable(observed)) {
      clearTimeout(observed.unreachableTimer);
      observed.unreachableTimer = undefined;
      announce(false);
      return;
    }
    /* The loss starts the hold; a retry's `unknown` keeps it running, and only a read that attaches ends it. */
    const lost = observed.status === 'lost' || observed.status === 'refused';
    if (observed.unreachable === true || observed.unreachableTimer !== undefined || !lost) {
      return;
    }
    observed.unreachableTimer = setTimeout(() => {
      observed.unreachableTimer = undefined;
      if (this.#observed.get(key) === observed && unreadable(observed)) {
        announce(true);
      }
    }, reconnectingCueMilliseconds); // Bound: reconnectingCueMilliseconds.
  }

  /** Follow the cause facts: the cue shows once they have held for {@link reconnectingCueMilliseconds}. */
  #refreshReconnecting(key: ChatKey): void {
    const observed = this.#observed.get(key);
    if (observed === undefined) {
      return;
    }
    this.#refreshUnreachable(key, observed);
    const announce = (cue: boolean): void => {
      if ((observed.cue === true) !== cue) {
        observed.cue = cue;
        this.#projectionTopics.get(key.chatId)?.emit();
        this.#chatTopics.get(key.chatId)?.emit();
      }
    };
    if (!this.#reconnectingCause(key, observed)) {
      clearTimeout(observed.cueTimer);
      observed.cueTimer = undefined;
      announce(false);
      return;
    }
    if (observed.cue === true || observed.cueTimer !== undefined) {
      return;
    }
    observed.cueTimer = setTimeout(() => {
      observed.cueTimer = undefined;
      if (this.#observed.get(key) === observed && this.#reconnectingCause(key, observed)) {
        announce(true);
      }
    }, reconnectingCueMilliseconds); // Bound: reconnectingCueMilliseconds.
  }

  #startObservedAttachment(key: ChatKey, observed: ObservedChat): void {
    const connector = this.#projectHostConnectors.get(observed.projectId);
    /* A chat stored under an id the agent host refuses is shown from its record; no host reads it. */
    const chatId = hostChatIdOf(key.chatId);
    if (connector === undefined || chatId === undefined) {
      return;
    }
    let settle = (): void => undefined;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const connecting = { settled, settle };
    const attachment = createActor(hostAttachment, {
      input: {
        chatId,
        local: async () => observed.local ?? false,
        onSubscribed: () => {
          observed.subscriptions = (observed.subscriptions ?? 0) + 1;
          observed.subscribed = true;
          observed.subscribedAt = performance.now();
          observed.overlayRedialAt = undefined;
          observed.overlayTerminal = undefined;
          this.#refreshReconnecting(key);
          this.#settle(key, observed);
        },
        onLive: () => {
          observed.source?.wake();
        },
        connect: async () => {
          try {
            const client = await connector.connect(key.chatId);
            if (observed.attachment === attachment) {
              const moved = observed.placement?.hostId !== client.placement?.hostId;
              observed.placement = client.placement;
              observed.client = client;
              if (moved) {
                /* `getAttachedHostId` readers follow the projection topic. */
                this.#projectionTopics.get(key.chatId)?.emit();
              }
            }
            return client;
          } finally {
            if (observed.connecting === connecting) {
              observed.connecting = undefined;
            }
            settle();
          }
        },
        projection: {
          getSnapshot: () => this.#projectionOf(key).getSnapshot(),
          send: (event) => {
            if (event.type === 'batch') {
              this.receiveHostReadAnswer(key, event.answer);
            } else {
              /* The project's first turn is streaming, so its model request was answered (WP-12 step 5). */
              if (event.type === 'live') {
                releaseFirstTurnBackup(observed.projectId);
              }
              this.#projectionOf(key).send(event);
            }
          },
        },
        onStatus: (event) => {
          if (observed.attachment !== attachment) {
            return;
          }
          if (this.#deletedProjections.has(this.#projectionOf(key))) {
            /* A deleted chat is read no more: its attachment stops rather than retry its loss. */
            if (event.type !== 'attachment.attached') {
              queueMicrotask(() => {
                if (observed.attachment === attachment) {
                  attachment.stop();
                  observed.attachment = undefined;
                }
              });
            }
            return;
          }
          /* An own source running or deciding: the chat is (or may be) local, so this is the live overlay alone. */
          if (observed.ownStart !== undefined) {
            this.#overlayStatus(key, { observed, attachment }, event);
            return;
          }
          observed.status =
            event.type === 'attachment.attached'
              ? 'attached'
              : event.type === 'attachment.refused'
                ? 'refused'
                : 'lost';
          if (event.type !== 'attachment.attached') {
            this.#answeredLogReads.delete(key);
          }
          if (event.residual !== undefined) {
            observed.residual = event.residual;
          }
          this.#refreshUnreachable(key, observed);
          this.#projectionTopics.get(key.chatId)?.emit();
          if (event.type === 'attachment.attached') {
            clearTimeout(observed.lossReport);
            observed.lossReport = undefined;
            observed.residual = undefined;
            this.#clearHostLoadFailure(key, observed);
            this.#syncProjection(key);
            return;
          }
          const session = this.#sessions.get(key);
          if (event.reason !== 'owner-fenced') {
            /* A bounded tag: a refusal's reason, a failure's code, or a fixed sentence; never an error's message. */
            const reason =
              event.type === 'attachment.refused'
                ? `refused:${event.reason ?? 'unknown'}`
                : (getErrno(event.error) ?? (event.error === undefined ? (event.reason ?? 'lost') : 'error'));
            this.#armLossReport(key, observed, reason);
          }
          if (event.type === 'attachment.lost' && isWorkerCodeLoadFailure(event.error)) {
            observed.hostLoadFailure = event.error;
            if (session !== undefined) {
              void this.#showHostLoadFailure(session, event.error);
            }
          }
          if (event.type === 'attachment.refused') {
            if (session !== undefined) {
              this.#latchUnreadTranscript(session);
              this.#releaseRefusedRun(session);
            }
            queueMicrotask(() => {
              if (observed.attachment === attachment) {
                attachment.stop();
                observed.attachment = undefined;
                observed.client = undefined;
              }
            });
          }
          /* A lost remote read retries inside the attachment (D17, `remoteReadRetryMilliseconds`), with no give-up. */
        },
      },
      ...this.#rootOptions,
    });
    observed.attachment = attachment;
    observed.connecting = connecting;
    attachment.start();
    this.startPendingSeed(key);
  }

  /** This project's unread record actor, created and read on first use. */
  /**
   * The body of {@link ChatSessionStore.requestTurn}, by session.
   *
   * @param session - The chat that acted.
   * @param gesture - What the person did.
   */
  async #requestTurn(session: InternalSession, gesture: ChatTurnGesture, settleComposer = true): Promise<void> {
    /* The banner belongs to the request lifecycle, and the gesture is what
     * clears it — the dispatch is an admission away. */
    session.persistenceActorRef.send({ type: 'turnRequested' });
    const owner = session.stateActorRef;
    /* Read before the send: the slot this gesture is about to overwrite. */
    const displaced = selectChatGesture(owner.getSnapshot());
    /* Before the send: its hold can ask a Stop of its own, which takes the sidebar Stop's origin (TD4 rule 1). */
    this.#stampTurnRequest(session);
    owner.send({ type: 'requestTurn', gesture, log: this.#logAtGesture(session) });
    if (selectChatGesture(owner.getSnapshot()) !== gesture) {
      /* The chat was disposed under the gesture: its stopped root takes nothing, so the composer keeps the message. */
      if (settleComposer) {
        await this.#settleComposer(session, gesture, displaced);
      }
      return;
    }
    /* S01: the composer stays busy until the turn is admitted or refused, so a
     * send does not look finished while its checkout is still being leased.
     * The owner says when that is; nothing here polls it. A gesture queued
     * behind a live turn never enters `admitting`, and frees the composer at
     * once. */
    const admitting = (): boolean => owner.getSnapshot().matches({ run: 'admitting' });
    if (admitting()) {
      await new Promise<void>((resolve) => {
        const settle = (): void => {
          /* Resolved before the unsubscribe it closes over, so an observer
           * called back during `subscribe` itself still settles this promise. */
          resolve();
          subscription.unsubscribe();
        };
        const subscription = owner.subscribe({
          next: () => {
            if (!admitting()) {
              settle();
            }
          },
          /* An actor stopped mid-admission never emits again, and this promise
           * is what the composer's editable lock waits on: without this the
           * editor stayed read-only until reload (T3-D11). */
          complete: settle,
          error: settle,
        });
      });
    }
    if (settleComposer) {
      await this.#settleComposer(session, gesture, displaced);
    }
  }

  /**
   * Say what the composer holds now that this gesture has been answered (I5).
   *
   * One writer, one decision, at the one point where the answer is known — the
   * clear, the restore *and* the release of the draft-stage bytes, because a
   * release decided anywhere else can only race the restore. A `send`'s message
   * is in the transcript only once it dispatches, so until then the composer is
   * its only copy; clearing it at the top of `sendMessage` meant every way a
   * gesture could fail to become a turn — an unbound owner, a displaced
   * one-slot queue, a refused admission — deleted what the person wrote. The
   * chat holds one gesture, so the composer holds the one send that is *not*
   * it: the gesture it displaced (ruling E2), or this gesture back again when
   * nothing took it.
   *
   * @param session - The chat whose composer this is.
   * @param gesture - The gesture just requested.
   * @param displaced - The gesture it replaced in the chat's one slot, if any.
   */
  async #settleComposer(
    session: InternalSession,
    gesture: ChatTurnGesture,
    displaced: ChatTurnGesture | undefined,
  ): Promise<void> {
    /* Only what this gesture took out of the composer is the composer's to
     * clear or write over. A gesture can be answered a long time after it was
     * made — its admission waits for the route to publish one — and by then the
     * person may have typed the next message into the same box. Neither the
     * clear nor a returning message may land on that. */
    const { draftText } = session.draftActorRef.getSnapshot().context;
    if (gesture.kind === 'send' && draftText !== '' && !draftIsOf(draftText, gesture.message)) {
      return;
    }
    /* An `edit` and a `regenerate` rewind to a message the transcript still
     * holds, so nothing the person wrote is lost when one is displaced. */
    const returning = displaced?.kind === 'send' ? displaced.message : undefined;
    if (returning !== undefined) {
      await this.#restoreDraftMessage(session, returning);
      return;
    }
    const held = session.stateActorRef.getSnapshot();
    if (gesture.kind === 'send' && selectChatTurn(held) === undefined && selectChatGesture(held) === undefined) {
      /* Nothing took it: the admission refused it and the chat is holding
       * nothing, where the banner says why and the message comes back rather
       * than vanishing with the turn that never started (I5). */
      await this.#restoreDraftMessage(session, gesture.message);
      return;
    }
    if (gesture.kind === 'send') {
      session.draftActorRef.send({ type: 'clearDraft' });
    }
    /* Nothing was handed back, so the draft-stage bytes this gesture promoted
     * are the composer's to let go of (D11, "Send"). Never fatal to the
     * gesture: an unreleased blob is reclaimed by the next `retainOnly`, and
     * nothing the person sent is affected. */
    try {
      await this.releaseDraftAttachments(session.key);
    } catch (error) {
      console.warn('[ChatSessionStore] draft attachments could not be released', error);
    }
  }

  /**
   * Put one send's message back in the composer, bytes included (I5).
   *
   * Its attachments were promoted into the chat's own directory when the
   * gesture was taken, and the draft-stage copies released with the draft — so
   * restoring the message alone gave back chips whose bytes the composer can no
   * longer read or re-send. The chat directory is where they live now, so that
   * is where they are re-retained from.
   *
   * @param session - The chat whose composer this is.
   * @param message - The user message coming back.
   * @param onlyIfEmpty - Do not overwrite text the person entered while a Stop was settling.
   */
  async #restoreDraftMessage(session: InternalSession, message: MyUIMessage, onlyIfEmpty = false): Promise<boolean> {
    if (!(await this.#retainAttachments(session, message))) {
      /* The chips come back either way; the person can re-attach what the
       * composer cannot read. Losing the text as well would be worse. */
      console.warn('[ChatSessionStore] a returned message\u2019s attachments could not be re-retained');
    }
    if (onlyIfEmpty && !isComposerEmpty(session)) {
      return false;
    }
    this.#loadDraft(session, message);
    return true;
  }

  /**
   * Re-retain a returning message's attachments from the chat's directory into the composer's (I5).
   *
   * @returns Whether every one of them is the composer's now.
   */
  async #retainAttachments(session: InternalSession, message: MyUIMessage): Promise<boolean> {
    // The originals of flattened images come back too, so the returned draft can be drawn again.
    const attachments = attachmentReferencesOf(message);
    if (attachments.length === 0) {
      return true;
    }
    try {
      const binding = await session.composer;
      const copies = await Promise.allSettled(
        attachments.map(async (attachment) => {
          if (await binding.record.attachments.has(attachment)) {
            return;
          }
          await binding.chatAttachments.copyTo(binding.record.attachments, attachment);
        }),
      );
      return copies.every((copy) => copy.status === 'fulfilled');
    } catch (error) {
      console.warn('[ChatSessionStore] the composer could not be reached for returned attachments', error);
      return false;
    }
  }

  /**
   * Let go of a restored draft the outbox already holds (PERF-8).
   *
   * A send writes two files: the outbox first, so a reload can never lose it, and then the composer's cleared draft.
   * A reload between the two restores the composer with the very message the strip shows as queued, and the next
   * thing typed is appended to it. The restored draft is let go when an outbox entry composes the same text and
   * attachments and the person has not touched the composer since it was restored. A draft whose send was already
   * delivered is kept: the outbox no longer names it, and the composer keeping a copy loses nothing. So is one equal to
   * a held entry, which may be on its way into the composer ({@link ChatSessionStore.#transferToComposer}): letting
   * the draft go then could lose both copies, where keeping it only shows the message twice.
   *
   * @param session - The chat whose composer was restored.
   * @param draft - The draft its record held.
   */
  async #dropQueuedDraft(session: InternalSession, draft: MyUIMessage): Promise<void> {
    let outbox: ChatMessageQueueRecord;
    try {
      outbox = await session.messageQueueStore.read();
    } catch (error) {
      console.warn('[ChatSessionStore] the outbox could not be read to settle a restored draft', session.chatId, error);
      return;
    }
    const restored = session.draftActorRef.getSnapshot().context;
    const composed = compositionOf(buildDraftMessage(restored.draftText, restored.draftAttachments));
    if (
      this.#sessions.get(session.key) !== session ||
      restored.touched.draft ||
      composed !== compositionOf(draft) ||
      !outbox.items.some((entry) => entry.held !== true && compositionOf(entry.message) === composed)
    ) {
      return;
    }
    session.draftActorRef.send({ type: 'clearDraft' });
    try {
      await this.releaseDraftAttachments(session.key);
    } catch (error) {
      console.warn('[ChatSessionStore] draft attachments could not be released', error);
    }
  }

  /** Put a message in the composer wholesale: it replaces the draft's text and attachments rather than adding to them. */
  #loadDraft(session: InternalSession, message: MyUIMessage): void {
    session.draftActorRef.send({ type: 'loadDraftFromMessageTransient', draft: message });
    const draft = session.draftActorRef.getSnapshot().context;
    session.composerRecordRef.send({
      type: 'patch',
      fields: { draft: buildDraftMessage(draft.draftText, draft.draftAttachments, draft.draftAnnotations) },
    });
  }

  /**
   * Put a message in the composer and wait for the composer's record to hold it.
   *
   * @returns Whether the record's write landed; a failed one keeps retrying on its own curve.
   */
  async #writeDraft(session: InternalSession, message: MyUIMessage): Promise<boolean> {
    this.#loadDraft(session, message);
    await flushRecord(session.composerRecordRef);
    const written = session.composerRecordRef.getSnapshot();
    return written.status === 'active' && written.matches({ writes: 'idle' }) && written.context.attempt === 0;
  }

  /**
   * Hold the composer through an asynchronously confirmed empty Stop.
   *
   * @returns Whether the composer took the message; a composer that took new text meanwhile keeps it.
   */
  async #restoreStoppedDraft(session: InternalSession, message: MyUIMessage): Promise<boolean> {
    const restore = this.#restoreDraftMessage(session, message, true);
    session.composerWork.add(restore);
    try {
      return await restore;
    } catch (error) {
      console.warn('[ChatSessionStore] stopped draft could not be restored', session.chatId, error);
      return false;
    } finally {
      session.composerWork.delete(restore);
    }
  }

  /**
   * Carry out what the chat's session actor admitted.
   *
   * The turn is the actor's; the *request* — one host command and its stop —
   * is this store's. This is the one wire between
   * them, so a dispatch can no longer originate anywhere else.
   *
   * @param session - The chat whose actor was just (re)bound.
   */
  #bindTurnEmits(session: InternalSession): void {
    for (const subscription of session.turnSubscriptions) {
      subscription.unsubscribe();
    }
    const { stateActorRef } = session;
    /* The admission is a reference on the session (`#isAdmittingTurn`), and the
     * moment it ends is the only moment that reference is released — a chat
     * whose last view unmounted mid-admission is never asked about again. */
    let admitting = this.#isAdmittingTurn(session);
    session.turnSubscriptions = [
      /* The chat's own waits (audit R5): the machine holds them on the store's clock, the store carries them out. */
      stateActorRef.on('remotePullDue', () => {
        void this.requestRemotePull(session.key);
      }),
      ...this.#bindChatWaits(session),
      stateActorRef.on('startTurnRequest', ({ request }) => {
        /* Recency counts a taken gesture: a refused one never gets here (L3 D16, LT08). */
        void this.touchChatRecency(
          session.key,
          request.kind === 'send' ? (request.message.metadata?.createdAt ?? Date.now()) : Date.now(),
        );
        session.dispatchTask = this.#dispatchTurn(session, request);
      }),
      stateActorRef.on('stopTurnRequest', () => {
        this.stopRun(session.key, 'new-turn');
      }),
      stateActorRef.subscribe(() => {
        const admits = this.#isAdmittingTurn(session);
        const ended = admitting && !admits;
        admitting = admits;
        /* Difference 13: an admission that ended with no turn (refused, unpublished, withdrawn) holds nothing unless a
         * command is in flight (TD2). */
        if (ended && selectChatTurn(session.stateActorRef.getSnapshot()) === undefined) {
          session.seedAwaitsDispatch = false;
        }
        if (ended) {
          this.#disposeIfUnreferenced(session);
        }
        /* After the store's own handlers of the transition: `commandInFlight` is set by the dispatch's start, so a turn
         * just taken is never released by L2 before its prepare write (TD2). */
        this.#releaseTurn(session);
        /* A release sent while the machine was still taking the turn (the dispatch's refusal) commits here, after the
         * status its sender read: read it again once the machine has let go (TD5). It emits only on a change, and only
         * for a session still open: the disposal above may have just closed it. */
        if (this.#sessions.get(session.key) === session) {
          this.#refreshStatus(session);
        }
      }),
    ];
  }

  /**
   * Offer the chat's machine what it waits out on its own (audit R5), from the facts the chat's views read: the
   * automatic resume its visible failure allows (`autoResumePlanOf`), and whether another device's run awaits pulls
   * (`selectRunElsewhereAwaitsPull`, re-read at the moments that changes with the clock alone). Nothing here depends on
   * a card or a composer being mounted.
   *
   * @param session - The chat whose root was just bound.
   * @returns The subscriptions, ended with the session.
   */
  #bindChatWaits(session: InternalSession): Array<{ unsubscribe: () => void }> {
    const { chatId, stateActorRef } = session;
    let offered: string | undefined;
    /* The wait this page resumed: its card stays until the failure it answered leaves (`autoResume.resuming`). */
    let resumed: AutoResumePlan | undefined;
    let departed = false;
    let awaitsPull = false;
    const live = (): boolean =>
      this.#sessions.get(session.key) === session && stateActorRef.getSnapshot().status === 'active';
    /* Only a viewed chat that can admit a turn resumes on its own: a resume needs both to land (audit R5). */
    const canResume = (): boolean => session.viewRefcount > 0 && chatTurnAdmit(session.key) !== undefined;
    const offerAutoResume = (): void => {
      if (!live()) {
        return;
      }
      const source = {
        projection: this.getProjection(session.key),
        attachmentStatus: this.getAttachmentStatus(session.key),
        persistedError: session.persistenceActorRef.getSnapshot().context.persistedError,
      };
      const plan = canResume() ? autoResumePlanOf(source, Date.now()) : undefined;
      if (
        plan === undefined &&
        resumed !== undefined &&
        resumed.key === offered &&
        autoResumeStillAnswers(resumed, source)
      ) {
        return;
      }
      resumed = undefined;
      if (plan?.key === offered) {
        return;
      }
      offered = plan?.key;
      stateActorRef.send(plan === undefined ? { type: 'autoResumeWithdrawn' } : { type: 'autoResumeOffered', plan });
    };
    const autoResumeDue = stateActorRef.on('autoResumeDue', ({ plan }) => {
      if (!live() || plan.key !== offered) {
        return;
      }
      if (!canResume() || !spendAutoResume(plan, Date.now())) {
        offered = undefined;
        stateActorRef.send({ type: 'autoResumeWithdrawn' });
        return;
      }
      resumed = plan;
      departed = false;
      /* After this emit settles, so the gesture is admitted rather than queued behind it, and its refusal is heard. */
      queueMicrotask(() => {
        void this.#resumeAutomatically(session.key, endRefusedResume);
      });
    });
    /*
     * A resume refused at admission or at dispatch, or by a gesture held over it, puts the turn in `refused` on the
     * same visible failure: the wait ends, spent, and the card offers Resume again. A resume that reached the host
     * leaves `refused` and waits for its run to report instead.
     */
    const endRefusedResume = (): void => {
      if (
        resumed === undefined ||
        !live() ||
        this.#isAdmittingTurn(session) ||
        !stateActorRef.getSnapshot().matches({ run: 'refused' })
      ) {
        return;
      }
      resumed = undefined;
      offered = undefined;
      stateActorRef.send({ type: 'autoResumeWithdrawn' });
    };
    const watchResume = stateActorRef.subscribe(() => {
      if (resumed === undefined) {
        return;
      }
      if (!stateActorRef.getSnapshot().matches({ run: 'refused' })) {
        departed = true;
      } else if (departed) {
        endRefusedResume();
      }
    });
    const offerPull = (): void => {
      if (!live()) {
        return;
      }
      const projection = this.getProjection(session.key);
      const awaits = projection !== undefined && selectRunElsewhereAwaitsPull(projection, Date.now());
      if (awaits === awaitsPull) {
        return;
      }
      awaitsPull = awaits;
      stateActorRef.send(
        awaits
          ? { type: 'runElsewhereAwaitsPull', heartbeatMilliseconds: runHeartbeatMilliseconds }
          : { type: 'runElsewherePullSettled' },
      );
    };
    const unsubscribeChat = this.subscribeChat(chatId, offerAutoResume);
    const unsubscribeProjection = this.subscribeProjection(chatId, offerAutoResume);
    const persistence = session.persistenceActorRef.subscribe(offerAutoResume);
    const unsubscribePull = subscribeRunElsewhere(this, session.key, offerPull);
    session.offerChatWaits = () => {
      offerAutoResume();
      offerPull();
    };
    return [
      autoResumeDue,
      watchResume,
      { unsubscribe: unsubscribeChat },
      { unsubscribe: unsubscribeProjection },
      persistence,
      { unsubscribe: unsubscribePull },
    ];
  }

  /**
   * Resume a chat whose automatic resume's wait ended, then let its waits hear how the resume settled (audit R5).
   *
   * @param key - The chat.
   * @param settled - Called once the resume is admitted, held or refused.
   */
  async #resumeAutomatically(key: ChatKey, settled: () => void): Promise<void> {
    try {
      await this.requestTurn(key, { kind: 'continue' });
    } finally {
      settled();
    }
  }

  /** Dispatch one admitted command; its run reaches the transcript through the projection alone (T3). */
  async #dispatchTurn(session: InternalSession, request: ChatRequest): Promise<void> {
    /* A dispatch ends the seed's wait for one, whatever it then does (TD5). */
    session.seedAwaitsDispatch = false;
    if (request.queueId !== undefined && session.messageQueueRef.getSnapshot().status !== 'active') {
      /* The chat's queue was stopped (it was deleted): the send goes nowhere, as L2's queued send that no page sends any
       * more, so the turn is released here and holds nothing (TD5). */
      this.#releaseTurn(session, { cause: 'gone', commandId: request.command?.commandId });
      return;
    }
    const { command } = request;
    const connector = this.#projectHostConnectors.get(session.projectId);
    if (command === undefined || connector === undefined || (command.type !== 'start' && command.type !== 'resume')) {
      /* Stamped as the gesture's refusal, so the row and the card read it after a reload too (TD4 rule 3). */
      session.persistenceActorRef.send({
        type: 'setPersistedError',
        error: refusalOfGesture(
          parseErrorForPersistence(new Error('This chat has no admitted host command or live connector.')),
          {
            kind: request.kind,
            projection: this.#logAsLastRead(session),
            createId: randomUuid,
          },
        ),
      });
      /* TD3 row 3: no command or connector, so the turn is released, refused, in this step. */
      this.#releaseTurn(session, { cause: 'refused', commandId: command?.commandId });
      return;
    }
    session.commandInFlight = true;
    session.runRefusedWithCommandOut = undefined;
    session.turnRunLetGo = false;
    /* A Stop left from an earlier turn ends here; one aimed at this very request is carried out once it is accepted. */
    if (session.stop?.target !== command.payload.runId) {
      this.#releaseStop(session);
    }
    this.#refreshStatus(session);
    session.commandAbort?.abort();
    const abort = new AbortController();
    session.commandAbort = abort;
    /* The host durably accepted the command: from here its run exists, whatever this page fails to do next. */
    let accepted = false;
    try {
      if (request.queueId !== undefined && command.type === 'start') {
        const prepared = await session.messageQueueStore.update((record) => {
          if (!record.items.some((item) => item.id === request.queueId)) {
            throw new Error('Queued message is no longer available.');
          }
          return {
            ...record,
            items: record.items.map((item) => (item.id === request.queueId ? { ...item, command } : item)),
          };
        });
        abort.signal.throwIfAborted();
        /* The loaded record holds the prepared entry from here, which keeps the release's L2 off (TD2). */
        this.#loadOutbox(session, prepared);
      }
      let acceptingPlacement: string | undefined;
      /* Each connection is one try of the command; after a single try, a `not-applied` refusal proves it wrote nothing. */
      let tries = 0;
      let answer: CommandAnswer;
      try {
        answer = await this.#sendHostCommandFor(session.key)(
          async () => {
            tries += 1;
            const client =
              request.queueId === undefined
                ? await this.#connectForCommand(session.key, connector)
                : await this.#connectQueuedCommand(session, connector, {
                    queueId: request.queueId,
                    signal: abort.signal,
                  });
            acceptingPlacement = connectionPlacement(client.placement);
            return client;
          },
          command,
          { signal: abort.signal },
        );
      } catch (error) {
        /* A queued Start whose answer was lost past its bound waits as a `wait` code does (HA-I4). */
        const lost =
          request.queueId !== undefined && command.type === 'start'
            ? outboxWaitOf(command.commandId, { thrown: error })
            : undefined;
        if (lost === undefined) {
          throw error;
        }
        answer = lost;
      }
      if (session.commandAbort !== abort || abort.signal.aborted) {
        return;
      }
      session.commandInFlight = false;
      session.runRefusedWithCommandOut = undefined;
      this.#refreshStatus(session);
      /* HA-I4: a queued Start's command stays in the outbox on a `wait`, which sends it again by its key: the chat
       * holds the turn meanwhile. */
      const wait =
        request.queueId !== undefined && command.type === 'start' ? outboxWaitOf(command.commandId, answer) : undefined;
      if (wait !== undefined && request.queueId !== undefined && command.type === 'start') {
        this.#holdForHost(session, { queueId: request.queueId, command, refusal: wait });
        return;
      }
      if (answer.status === 'refused') {
        if (
          request.queueId !== undefined &&
          command.type === 'start' &&
          answer.effect === 'not-applied' &&
          tries === 1 &&
          refusalOf(answer.code).retry !== 'wait'
        ) {
          /* H-1: the host's one answer says it applied nothing and will not take this command as it is, so the send is
           * no longer pinned to it and the outbox treats it as a refused send (`#refuseQueuedSend`), which the person can
           * edit, delete or send again. A `wait` refusal keeps its key: the same command is sent again once it clears. */
          await this.#unpinRefusedSend(session, request.queueId, command.commandId);
        }
        throw refusalError(answer);
      }
      if (this.#sessions.get(session.key) !== session) {
        /* No run started here, so a Stop deferred to this command has nothing to wait for. */
        this.#releaseStop(session);
        return;
      }
      if (answer.effect !== 'durable') {
        /* No run started, so a Stop deferred to this command has nothing to wait for. */
        this.#releaseStop(session);
        /* TD3 row 5: applied with nothing to do releases the turn, unless the answer names its run live (HA4 N1);
         * then the run's end in the ledger does (L1). A queued send's entry stays prepared, as built, and its replay
         * is answered by the same row. */
        if (!namesRunLive(answer)) {
          this.#releaseTurn(session, { cause: 'nothing', commandId: command.commandId });
        }
        return;
      }
      accepted = true;
      this.#endHostWait(session);
      if (command.type === 'start' && request.kind !== 'continue') {
        session.acceptedGesture = { runId: command.payload.runId, request };
        this.#presentTranscript(session, this.#projectionContext(session.key));
      }
      if (request.queueId !== undefined) {
        await session.messageQueueStore.acknowledge(request.queueId, command.commandId, acceptingPlacement);
        if (session.commandAbort !== abort) {
          return;
        }
        abort.signal.throwIfAborted();
        if (request.kind === 'send') {
          this.#handOff(session, { queueId: request.queueId, message: request.message, runId: command.payload.runId });
        }
      }
      const { seedRequestId } = session;
      if (seedRequestId !== undefined && command.type === 'start') {
        session.seedRequestId = undefined;
        session.pendingSeedGesture = undefined;
        if (session.seedMessage?.id !== command.payload.message.id) {
          session.seedMessage = undefined;
          this.#presentTranscript(session, this.#projectionContext(session.key));
        }
        void this.#clearAcceptedSeed(session.chatId, session.projectId, seedRequestId);
      }
      // The Stop callback can flip this while the command awaits its host answer.
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- Stop mutates from another callback during the awaited command.
      if (session.stop !== undefined) {
        await this.#cancelSessionRun(session, undefined, true);
        return;
      }
      if (command.type === 'resume') {
        // The accepted command can answer before the follower folds its new running row: its run stays held.
        this.#syncProjection(session.key);
        return;
      }
      if (
        request.kind === 'edit' &&
        !this.#displayedTranscript(session).some((message) => message.id === request.messageId)
      ) {
        throw new Error('That message is no longer in this chat, so it cannot be edited.');
      }
    } catch (error) {
      if (abort.signal.aborted || session.commandAbort !== abort) {
        return;
      }
      this.#refreshStatus(session);
      if (session.acceptedGesture?.runId === command.payload.runId) {
        session.acceptedGesture = undefined;
        this.#presentTranscript(session, this.#projectionContext(session.key));
      }
      const parsed = parseErrorForPersistence(error instanceof Error ? error : new Error(String(error)));
      session.persistenceActorRef.send({
        type: 'setPersistedError',
        /* NEW-1: stamped with where the log stood, so a refused Start shows over the run before it until a later run. */
        error: commandRefusalOf(parsed, {
          requestId: command.commandId,
          runId: command.payload.runId,
          commandType: command.type,
          kind: request.kind,
          projection: this.#projectionContext(session.key),
        }),
      });
      /* TD3 rows 3 and 4 on the first dispatch: released, refused, stamped above. */
      this.#releaseTurn(session, { cause: 'refused', commandId: command.commandId });
      if (accepted && session.stop !== undefined) {
        /* The host accepted it and only this page's bookkeeping failed: the run exists, so the Stop still ends it. */
        void this.#cancelSessionRun(session, command.payload.runId, true);
      } else {
        /* The command failed, so a Stop deferred to it has nothing to wait for. */
        this.#releaseStop(session);
      }
    } finally {
      if (session.commandAbort === abort) {
        session.commandInFlight = false;
        session.runRefusedWithCommandOut = undefined;
        session.commandAbort = undefined;
        if (this.#observed.get(session.key)?.status === 'refused') {
          /* A command answered after its chat's log read was refused: nothing will fold its run here. */
          this.#releaseRefusedRun(session);
        } else {
          this.#refreshStatus(session);
          this.#scheduleDisposalIfUnheld(session);
        }
      }
    }
  }

  /**
   * Wire a new chat root and start it: its turn emits, where its turns run, the project's revision facts, and a
   * run of this chat that outlived its previous view.
   *
   * @param session - The chat whose root was just created.
   */
  #startChatRoot(session: InternalSession): void {
    this.#bindTurnEmits(session);
    session.chatRoot.start();
    session.offerChatWaits();
    const facts = this.#revisionFacts.get(session.projectId);
    if (facts !== undefined) {
      sendRevisionFacts(session.stateActorRef, facts);
    }
    this.#syncProjection(session.key);
  }

  /** The chat's projection, created and started on its first answer. */
  #projectionOf(key: ChatKey): Actor<typeof chatProjectionLogic> {
    const existing = this.#projections.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const projection = createActor(chatProjectionLogic, this.#rootOptions);
    this.#projections.set(key, projection);
    let attention: RowKey | undefined;
    let published: ChatProjection | undefined;
    /* The frame clock (WP-06, `LiveOverlay.tla` `FrameClock`): a snapshot that changes only the live preview is
     * published from the next frame, so a burst of port messages handled behind a busy main thread wakes readers once.
     * Any other change publishes at once, with whatever live change was waiting (`DurableAtOnce`, `FrameAtomic`). */
    const publish = (context: ChatProjection): void => {
      const pendingFrame = this.#projectionFrames.get(key);
      if (pendingFrame !== undefined) {
        pendingFrame();
        this.#projectionFrames.delete(key);
      }
      if (published === context) {
        return;
      }
      if (published !== undefined && published.resetVersion !== context.resetVersion) {
        this.#answeredLogReads.delete(key);
        this.#validatedDisplays.delete(projection);
        const session = this.#sessions.get(key);
        if (session !== undefined) {
          session.seedLocalLogEmpty = false;
          session.seedLocalLogCheck = undefined;
        }
        const observed = this.#observed.get(key);
        if (observed?.status === 'attached') {
          observed.status = 'lost';
        }
      }
      published = context;
      const nextAttention = selectCaughtUp(context) ? selectAttentionRow(context) : attention;
      if (nextAttention !== attention) {
        attention = nextAttention;
        this.#attentionMoved(key);
      }
      this.#syncProjection(key);
      this.#refreshReconnecting(key);
      this.#projectionTopics.get(key.chatId)?.emit();
    };
    projection.subscribe(({ context }) => {
      if (published === undefined || !changesOnlyLive(published, context)) {
        publish(context);
        return;
      }
      if (this.#projectionFrames.has(key)) {
        return;
      }
      /* A scheduler may run the callback before it returns (tests publish at once); nothing is left to cancel then. */
      const frame = { ran: false };
      const cancel = this.#frame(() => {
        frame.ran = true;
        this.#projectionFrames.delete(key);
        if (this.#projections.get(key) === projection) {
          publish(projection.getSnapshot().context);
        }
      });
      if (!frame.ran) {
        this.#projectionFrames.set(key, cancel);
      }
    });
    projection.start();
    return projection;
  }

  #projectionContext(key: ChatKey): ChatProjection | undefined {
    return this.#projections.get(key)?.getSnapshot().context;
  }

  /**
   * Hand the chat's page and its project what the chat's projection says (G02–G04), and run the turn's release on it
   * (turn reduction TD2). Nothing here reads the SDK's status or the transcript, and nothing of the run is copied into
   * the chat's machine.
   *
   * @param key - The chat whose projection moved, or whose machine was just created.
   */
  #syncProjection(key: ChatKey): void {
    const session = this.#sessions.get(key);
    const projection = this.#projectionContext(key);
    const projectId = session?.projectId ?? this.#observed.get(key)?.projectId;
    const actor = this.#projections.get(key);
    if (actor !== undefined && projection !== undefined) {
      const retained = this.#validatedDisplays.get(actor);
      if (
        retained !== undefined &&
        (retained.views !== projection.views ||
          retained.remote?.views !== projection.remote?.views ||
          retained.resetVersion !== projection.resetVersion ||
          retained.sourceGeneration !== projection.ledger.position.sourceGeneration)
      ) {
        this.#validatedDisplays.delete(actor);
      }
      if (
        selectCaughtUp(projection) &&
        this.#hasTranscriptAuthority(key, projection) &&
        this.#foreignDisplayReady(key, projection)
      ) {
        this.#validatedDisplays.set(actor, {
          views: projection.views,
          remote: projection.remote,
          resetVersion: projection.resetVersion,
          sourceGeneration: projection.ledger.position.sourceGeneration,
        });
      }
    }
    if (projectId !== undefined) {
      this.#refreshProjectRuns(projectId);
    }
    if (session === undefined || projection === undefined) {
      return;
    }
    this.#noteLogRead(session, false);
    this.#refreshStatus(session);
    if (!retainsLiveRun(selectRunPhase(projection))) {
      this.refreshMessageQueue(key);
    }
    this.#refreshDeparting(session);
    this.#presentTranscript(session, projection);
    const run = selectCaughtUp(projection) ? selectCurrentRun(projection) : undefined;
    const phase = selectRunPhase(projection);
    const view = run === undefined ? undefined : projection.views[run.runId];
    if (run !== undefined && view !== undefined && opensRun(phase) && !run.opaque) {
      this.#timePresentation(session, run.runId);
    }
    const takenBack = session.takeBackRunId === undefined ? undefined : projection.ledger.runs[session.takeBackRunId];
    if (
      session.takeBackRunId !== undefined &&
      (takenBack?.lifecycle === 'completed' ||
        takenBack?.lifecycle === 'failed' ||
        takenBack?.lifecycle === 'cancelled')
    ) {
      const stopped = projection.views[session.takeBackRunId];
      session.takeBackRunId = undefined;
      /* This page's Stop took back a turn the agent had not kept: the host recorded it (`TURN_WITHDRAWN`), every page
       * leaves it out of the thread (`isRetractedRun`), and the request goes back to this composer. A host too old to
       * take a turn back stopped it plainly, and the request stays in the thread. */
      if (stopped?.user !== undefined && isRetractedRun(stopped)) {
        void this.#returnTakenBack(session, stopped.user);
      }
    }
    this.#settleHandedOff(session, projection);
    /* The run this Stop waits for has ended. While a command awaits its host answer or a take-back its removal, those
     * decide instead: an ended attempt in this log may be the one before an accepted resume. */
    const aimed =
      session.stop?.target === undefined ? undefined : projection.ledger.runs[session.stop.target]?.lifecycle;
    if (
      session.stop !== undefined &&
      session.stop.withdrawing === undefined &&
      !session.commandInFlight &&
      /* A Stop aimed at a run reads that run's end, even when a later run is already current in this log. */
      (session.stop.target === undefined
        ? run !== undefined && !opensRun(phase) && phase !== 'paused'
        : aimed === 'completed' || aimed === 'failed' || aimed === 'cancelled')
    ) {
      this.#releaseStop(session);
    }
    /* A Stop owed to a handed-over send: its run has reached the log. */
    if (
      session.stop?.target !== undefined &&
      session.stop.sent === undefined &&
      !session.commandInFlight &&
      projection.ledger.runs[session.stop.target] !== undefined
    ) {
      void this.#cancelSessionRun(session);
    }
    /* After the Stop aimed at an ended run was let go, so a Stop the release asks for names the run now live (TD2). */
    if (selectCaughtUp(projection)) {
      this.#releaseTurn(session);
    }
    const held = this.#heldTurn(session);
    if (
      held !== undefined &&
      run !== undefined &&
      (held.runId !== run.runId || !opensRun(phase)) &&
      !this.#awaitsRun(session)
    ) {
      /* The turn's run paused (ACP can continue the same attempt after approval), ended at an attempt not above the
       * turn's (L1 has already run, so an end above it released the turn), ended at any attempt while the log is
       * faulted (L1 does not run then), or another run is current: it is let go until the next dispatch. */
      session.turnRunLetGo = true;
    }
    this.#scheduleDisposalIfUnheld(session);
    if (
      session.refreshDeferred &&
      selectCaughtUp(projection) &&
      !retainsLiveRun(phase) &&
      session.status === 'ready' &&
      !session.commandInFlight
    ) {
      void this.refreshFromStorage(key);
    }
  }

  /**
   * Time when the page first shows a live run's model text (T10): the frame after the displayed transcript first shows
   * text in the run's answer, while the page is visible. This is the UI's clock, kept apart from the API's model-text
   * time; it reads the fold (T3), not any one component, and a run that was already streaming or ended before this
   * page saw it is not timed, so replayed history never counts as shown.
   */
  #timePresentation(session: InternalSession, runId: StoredRunId): void {
    if (session.presentedRunId === runId) {
      return;
    }
    /* The run's answer is its tail: the segment a steering input opened, else the run's own message. */
    const answerId = this.#projectionContext(session.key)?.views[runId]?.segmentId ?? runId;
    const hasText = this.#displayedTranscript(session).some(
      (message) =>
        message.id === answerId &&
        message.role === 'assistant' &&
        message.parts.some((part) => part.type === 'text' && part.text !== ''),
    );
    if (!hasText) {
      session.presentationWatch = runId;
      return;
    }
    session.presentedRunId = runId;
    if (session.presentationWatch !== runId) {
      return;
    }
    const presented = this.#projectHostConnectors.get(session.projectId)?.presented;
    if (presented === undefined || typeof requestAnimationFrame === 'undefined') {
      return;
    }
    requestAnimationFrame(() => {
      if (document.visibilityState === 'visible') {
        void presented(session.chatId, runId, Date.now());
      }
    });
  }

  /**
   * The displayed transcript (T2, I-1): the fold of the displayed source, plus the accepted gesture the log does not
   * hold yet, plus the unsent seed. Each source advances only on its own authority, so a reset, a reread or a cold
   * read in pages shows the last displayed source until its successor has authority, and no content is compared.
   */
  #displayedTranscript(session: InternalSession): readonly MyUIMessage[] {
    const projection = this.#projectionContext(session.key);
    if (projection !== undefined && this.#sessions.get(session.key) === session) {
      /* A display validated before a release stays displayable while a fresh capture is held. */
      const validated = this.#hasDisplayAuthority(session.key, projection);
      if (selectCaughtUp(projection) && (validated || this.#hasTranscriptAuthority(session.key, projection))) {
        session.displayedOwn = projection;
      }
      if (validated || this.#foreignDisplayReady(session.key, projection)) {
        session.displayedRemote = projection.remote;
      }
    }
    const own = session.displayedOwn;
    const source: TranscriptProjection = {
      views: own?.views ?? noViews,
      ...(own?.live === undefined ? {} : { live: own.live }),
      ...(session.displayedRemote === undefined ? {} : { remote: session.displayedRemote }),
    };
    const fold = selectTranscript(source, session.displayedFold);
    session.displayedFold = fold;
    const gesture =
      session.acceptedGesture !== undefined && own?.views[session.acceptedGesture.runId] === undefined
        ? session.acceptedGesture
        : undefined;
    const seed = session.seedMessage;
    const shown = session.displayedMessages;
    if (shown.fold === fold && shown.gesture === gesture && shown.seed === seed) {
      return shown.messages;
    }
    let messages = gesture === undefined ? fold : applyAcceptedGesture(fold, gesture.request);
    if (seed !== undefined && !messages.some((message) => message.role === 'user')) {
      messages = [...messages, seed];
    }
    session.displayedMessages = { fold, gesture, seed, messages };
    return messages;
  }

  /**
   * Announce the displayed transcript when it changed, leading and trailing at most every 50 ms (D-UI-10), and settle
   * its load state from authority (I21): once this device's log is caught up with its read answered, or other
   * devices' history is all the chat has.
   */
  #presentTranscript(session: InternalSession, projection: ChatProjection | undefined): void {
    const messages = this.#displayedTranscript(session);
    if (
      session.acceptedGesture !== undefined &&
      session.displayedOwn?.views[session.acceptedGesture.runId] !== undefined
    ) {
      session.acceptedGesture = undefined;
    }
    if (
      projection !== undefined &&
      session.displayedOwn === projection &&
      this.#hasDisplayAuthority(session.key, projection)
    ) {
      /* The seed is the startup request's until the current log holds a user turn (T3): the fold of the projection
       * with authority says, never one kept from before a reset. */
      if (session.seedMessage !== undefined && session.displayedFold.some((message) => message.role === 'user')) {
        session.seedMessage = undefined;
      }
      this.#settleTranscript(session, messages);
    }
    if (messages === session.announcedMessages) {
      return;
    }
    session.announcedMessages = messages;
    this.#announce(session);
  }

  /** Wake the chat's subscribers, leading and trailing at most every 50 ms (D-UI-10). */
  #announce(session: InternalSession): void {
    if (session.announceTimer !== undefined) {
      session.announcePending = true;
      return;
    }
    session.publishedMessages = session.announcedMessages;
    this.#chatTopics.get(session.chatId)?.emit();
    session.announceTimer = setTimeout(() => {
      session.announceTimer = undefined;
      if (session.announcePending) {
        session.announcePending = false;
        this.#announce(session);
      }
    }, chatMessagesThrottle);
  }

  /** Initial empty cursors prove nothing; foreign history requires its completed authoritative scan. */
  #hasTranscriptAuthority(key: ChatKey, projection: ChatProjection): boolean {
    const actor = this.#projections.get(key);
    if (actor !== undefined && this.#deletedProjections.has(actor)) {
      return false;
    }
    if (this.#logRead(key)) {
      return true;
    }
    const views = projection.remote?.views;
    if (
      views === undefined ||
      !this.#remoteReadCompletedVersions.has(key) ||
      this.#remoteReadCompletedVersions.get(key) !== this.#remoteReadVersions.get(key)
    ) {
      return false;
    }
    let present = this.#remoteHistoryPresence.get(views);
    if (present === undefined) {
      present = Object.keys(views).length > 0;
      this.#remoteHistoryPresence.set(views, present);
    }
    return present;
  }

  /** Local proof cannot certify foreign views while their current authoritative scan is pending. */
  #foreignDisplayReady(key: ChatKey, projection: ChatProjection): boolean {
    const completed = this.#remoteReadCompletedVersions.get(key);
    return (
      projection.remote === undefined || (completed !== undefined && completed === this.#remoteReadVersions.get(key))
    );
  }

  /** Retain validated presentation during private refresh without authorizing current operations. */
  #hasDisplayAuthority(key: ChatKey, projection: ChatProjection): boolean {
    const actor = this.#projections.get(key);
    const current = actor?.getSnapshot().context;
    if (
      actor === undefined ||
      this.#deletedProjections.has(actor) ||
      current === undefined ||
      current.views !== projection.views ||
      current.remote?.views !== projection.remote?.views ||
      current.resetVersion !== projection.resetVersion ||
      current.ledger.position.sourceGeneration !== projection.ledger.position.sourceGeneration
    ) {
      return false;
    }
    if (this.#hasTranscriptAuthority(key, current) && this.#foreignDisplayReady(key, current)) {
      return true;
    }
    const retained = this.#validatedDisplays.get(actor);
    return (
      retained !== undefined &&
      selectCaughtUp(current) &&
      retained.views === current.views &&
      retained.remote?.views === current.remote?.views &&
      retained.resetVersion === current.resetVersion &&
      retained.sourceGeneration === current.ledger.position.sourceGeneration
    );
  }

  /**
   * Mark the transcript settled (I21). Views read it in the snapshot that carries the applied turns.
   */
  #settleTranscript(session: InternalSession, messages: readonly MyUIMessage[]): void {
    // The log has answered: from now on it, not the creation, says whether the chat is empty.
    this.#createdEmpty.delete(session.key);
    // An empty transcript settles only from the whole chat: other devices' history read, and this device's log answered.
    if (messages.length === 0 && (this.#foreignScanState(session.key) !== 'read' || !this.#logRead(session.key))) {
      this.#latchUnreadTranscript(session);
      return;
    }
    session.transcriptAwaitsForeignScan = false;
    this.#latchTranscriptSettled(session);
  }

  /**
   * Settle a transcript whose read failed or was refused, unless the scan of other devices' history may still bring
   * turns: then it waits for that scan (I21).
   */
  #latchUnreadTranscript(session: InternalSession): void {
    this.#createdEmpty.delete(session.key);
    if (this.#displayedTranscript(session).length === 0 && this.#foreignScanState(session.key) === 'pending') {
      session.transcriptAwaitsForeignScan = true;
      return;
    }
    session.transcriptAwaitsForeignScan = false;
    this.#latchTranscriptSettled(session);
  }

  /** Settle the transcript (I21), notifying its views once. */
  #latchTranscriptSettled(session: InternalSession): void {
    if (session.transcriptSettled) {
      return;
    }
    session.transcriptSettled = true;
    this.#chatTopics.get(session.chatId)?.emit();
  }

  async #clearAcceptedSeed(chatId: ChatId, projectId: WorkingCopyId, requestId: ChatStartupRequestId): Promise<void> {
    try {
      await this.#deps.chatRecordsOf(projectId).consumeChatStartupRequest(chatId, requestId);
    } catch (error) {
      console.warn('[ChatSessionStore] accepted seed intent could not be cleared', chatId, error);
    }
  }

  /** Refresh one project's run snapshot only when its projected run identities or classifications moved. */
  #refreshProjectRuns(projectId: WorkingCopyId): void {
    const owner = this.#projectSessions.get(projectId);
    if (owner === undefined) {
      return;
    }
    const runKey = this.observedChatIdsOf(projectId)
      .map((chatId) => {
        const projection = this.#projectionContext(this.#keyOf(chatId, projectId));
        const run = projection === undefined || !selectCaughtUp(projection) ? undefined : selectCurrentRun(projection);
        return [chatId, run?.runId, run?.lifecycle, run?.opaque, projection?.ledger.newerHistory].join(':');
      })
      .join('|');
    if (this.#projectRunKeys.get(projectId) === runKey) {
      return;
    }
    this.#projectRunKeys.set(projectId, runKey);
    const liveChatIds = this.observedChatIdsOf(projectId).filter((chatId) => {
      const projection = this.#projectionContext(this.#keyOf(chatId, projectId));
      return projection !== undefined && selectCaughtUp(projection) && opensRun(selectRunPhase(projection));
    });
    this.#publishProjectRunPlan(projectId, {
      liveChatIds,
      stoppableChatIds: [],
      stoppableRunCount: 0,
      continuingRuns: [],
    });
    void this.#classifyProjectRuns(projectId);
  }

  async #classifyProjectRuns(projectId: WorkingCopyId): Promise<void> {
    try {
      await this.getProjectClosePlan(projectId);
    } catch (error) {
      console.warn('[ChatSessionStore] project run classification failed', projectId, error);
    }
  }

  #publishProjectRunPlan(projectId: WorkingCopyId, plan: ProjectClosePlan): void {
    const owner = this.#projectSessions.get(projectId);
    if (owner === undefined) {
      return;
    }
    const { runs } = owner.getSnapshot().context;
    const { stoppableRuns = [] } = owner.getSnapshot().context;
    if (
      runs.length === plan.liveChatIds.length &&
      runs.every((chatId, index) => chatId === plan.liveChatIds[index]) &&
      stoppableRuns.length === plan.stoppableChatIds.length &&
      stoppableRuns.every((chatId, index) => chatId === plan.stoppableChatIds[index])
    ) {
      return;
    }
    owner.send({ type: 'projectedRunsChanged', runs: plan.liveChatIds, stoppableRuns: plan.stoppableChatIds });
  }

  /**
   * The project a chat belongs to on this page: its session's, or, for a chat a sidebar row only observes (D-UI-06),
   * its observation's. Unread is answered for both, so a row is never read through a session it does not hold.
   */
  #chatProjectId(key: ChatKey): string | undefined {
    return this.#sessions.get(key)?.projectId ?? this.#observed.get(key)?.projectId;
  }

  /** The chat's newest attention row, once this page holds its whole log; `undefined` while it is unknown. */
  #knownAttention(key: ChatKey): RowKey | undefined {
    const projection = this.#projectionContext(key);
    return projection === undefined || !selectCaughtUp(projection) || !this.#hasTranscriptAuthority(key, projection)
      ? undefined
      : selectAttentionRow(projection);
  }

  /**
   * An attention row arrived. A chat the person is looking at is read through it at once (R3), so it never shows
   * unread; any other chat's unread answer moved, so its readers wake.
   */
  #attentionMoved(key: ChatKey): void {
    const session = this.#sessions.get(key);
    if (session !== undefined && this.#focusedChat === key && isDocumentActive()) {
      this.#writeReceipt(session.projectId, key.chatId, this.#knownAttention(key));
      return;
    }
    this.#unreadTopic.emit();
  }

  /**
   * Record that the person has seen a chat through `attention`, and clear its legacy mark (§5.8). Writes only what
   * moved; before the record is read, the clear is always written so the read cannot bring the mark back.
   */
  #writeReceipt(projectId: WorkingCopyId, chatId: string, attention: RowKey | undefined): void {
    const record = this.#unreadRecord(projectId);
    const receipt = record.readThrough.get(chatId);
    const moves = attention !== undefined && (receipt === undefined || !sameRowKey(receipt, attention));
    const clears = record.legacy.has(chatId) || !record.loaded;
    if (!moves && !clears) {
      return;
    }
    record.legacy.delete(chatId);
    if (moves) {
      record.readThrough.set(chatId, attention);
    }
    if (!record.loaded) {
      record.changedBeforeLoad.add(chatId);
    }
    record.ref.send({
      type: 'patch',
      fields: {
        ...(clears ? { unread: { [chatId]: false } } : {}),
        ...(moves ? { readThrough: { [chatId]: attention } } : {}),
      },
    });
    this.#unreadTopic.emit();
  }

  /** Drop a deleted chat's receipt and mark (D11). */
  #forgetReceipt(projectId: WorkingCopyId, chatId: string): void {
    const record = this.#unreadRecord(projectId);
    record.legacy.delete(chatId);
    record.readThrough.delete(chatId);
    if (!record.loaded) {
      record.changedBeforeLoad.add(chatId);
    }
    record.ref.send({ type: 'patch', fields: { unread: { [chatId]: false }, readThrough: { [chatId]: false } } });
    this.#unreadTopic.emit();
  }

  #unreadRecord(projectId: WorkingCopyId): UnreadRecord {
    const existing = this.#unreadRecords.get(projectId);
    if (existing) {
      return existing;
    }
    const ref = createComposerRecordActor(
      createComposerRecordStore(this.#deps.client, composerRecordPaths.unread(projectId)),
    );
    const unread: UnreadRecord = {
      ref,
      readThrough: new Map(),
      legacy: new Set(),
      changedBeforeLoad: new Set(),
      loaded: false,
    };
    ref.on('recordLoaded', ({ record }) => {
      unread.loaded = true;
      const stored: Pick<ComposerRecord, 'unread' | 'readThrough'> = record === 'absent' ? {} : record;
      for (const chatId of Object.keys(stored.unread ?? {})) {
        if (!unread.changedBeforeLoad.has(chatId)) {
          unread.legacy.add(chatId);
        }
      }
      for (const [chatId, key] of Object.entries(stored.readThrough ?? {})) {
        if (!unread.changedBeforeLoad.has(chatId)) {
          unread.readThrough.set(chatId, key);
        }
      }
      unread.changedBeforeLoad.clear();
      this.#unreadTopic.emit();
    });
    this.#unreadRecords.set(projectId, unread);
    ref.start();
    return unread;
  }

  /** Hand a binding over only after a released predecessor's writes have landed. */
  async #afterComposerDrain(key: ChatKey, binding: ComposerBinding): Promise<ComposerBinding> {
    await this.#composerDrains.get(key);
    return binding;
  }

  /** Let a released chat's restore and in-flight write land, then stop its record actor. */
  async #drainComposer(session: InternalSession, drained: PromiseWithResolvers<void>): Promise<void> {
    try {
      await Promise.allSettled(session.composerWork);
      await stopWhenWritesSettle(session.composerRecordRef);
    } finally {
      drained.resolve();
      if (this.#composerDrains.get(session.key) === drained.promise) {
        this.#composerDrains.delete(session.key);
      }
    }
  }

  #createSession(key: ChatKey, projectId: WorkingCopyId): InternalSession {
    // Defensive alias so actor closures always read through `this.#deps` (the latest provider snapshot).
    const depsRef = (): ChatSessionDeps => this.#deps;

    // oxlint-disable-next-line eslint/prefer-const -- initialised only after the actor/chat callbacks that close over it are constructed.
    let session: InternalSession;
    const displayed = (): readonly MyUIMessage[] => this.#displayedTranscript(session);

    /* The project is the caller's (PV-S4), so the composer binds now; only a released predecessor's drain is awaited. */
    const { client } = depsRef();
    this.#unreadRecord(projectId);
    const composer = this.#afterComposerDrain(key, {
      projectId,
      record: createComposerRecordStore(client, composerRecordPaths.chat(projectId, key.chatId)),
      chatAttachments: createChatAttachmentStore(client, projectId, key.chatId),
    });
    const recordStore = deferredRecordStore(composer);
    const composerRecordRef = createComposerRecordActor(recordStore);
    const messageQueueStore = createChatMessageQueueStore(
      client,
      chatMessageQueuePath(projectId, key.chatId),
      depsRef().queueLock,
    );
    const messageQueueObservation = new ObservationService<void>({
      resource: messageQueueStore.path,
      ...(depsRef().watchRecordFile === undefined
        ? {}
        : {
            watch: (invalidate: () => void, reset: () => void) =>
              depsRef().watchRecordFile!(messageQueueStore.path, (event) => {
                if (event.type === 'reset') {
                  reset();
                } else {
                  invalidate();
                }
              }),
          }),
      read: async (fence) => {
        if (fence.isCurrent()) {
          messageQueueRef.send({ type: 'refresh' });
        }
      },
    });
    const messageQueueRef = createChatMessageQueueActor(
      { chatId: key.chatId, projectId },
      {
        advance: async (signal, canDeliver) => this.#advanceMessageQueue(session, signal, canDeliver),
        watch: () => {
          if (depsRef().watchRecordFile === undefined) {
            return () => undefined;
          }
          const lease = messageQueueObservation.acquire();
          const unsubscribe = lease.subscribe(() => {
            const observed = lease.getSnapshot();
            if (observed.status === 'error' || observed.status === 'closed') {
              messageQueueRef.send({
                type: 'watchFailed',
                error: observed.error ?? 'Lost the connection to your queued messages. Try again.',
              });
            }
          });
          return () => {
            unsubscribe();
            lease.release();
          };
        },
      },
      this.#rootOptions,
    );

    const readChatRow = async (id: ChatId): Promise<ChatEntity | undefined> => depsRef().getChat(id, projectId);

    /*
     * XD2: a record written before placement moved to the device can name a device-relative host (`origin`, a
     * `loopback:` daemon). It is relative to a device no tab can prove it is, so it is never removed from the synced
     * record by adopting it: each device that reaches a host of that name adopts it into its own placements record,
     * and the record keeps it until a write of the chat's execution supersedes it. Read from the record
     * the load already read, and asked without the network: only a host known unreachable is declined.
     */
    const legacyPlacementOf = async (): Promise<AgentHostId | undefined> => {
      const deps = depsRef();
      try {
        return await deps.adoptLegacyChatPlacement?.(key.chatId, projectId, async (hostId) =>
          deps.isPlacementOnThisDeviceNow === undefined
            ? (await deps.isPlacementOnThisDevice?.(hostId)) === true
            : deps.isPlacementOnThisDeviceNow(hostId) !== false,
        );
      } catch {
        /* Local placement is always reachable: a legacy pin that cannot be read reads as local. */
        return undefined;
      }
    };
    const adoptInto = async (chatId: ChatId, placement: AgentHostId): Promise<void> => {
      await writeChatPlacement({ client: depsRef().client, routeKey: projectId, chatId, placement });
    };
    /* Assigned once the persistence actor exists; the load only calls it after its first await. */
    let settleAfterLoad: (placement: AgentHostId, adopting: ChatId | undefined) => Promise<void> = async () =>
      undefined;
    const placementOnOpen = async (
      storedChat: ChatEntity,
    ): Promise<Readonly<{ placement: AgentHostId | undefined; adopting: boolean }>> => {
      const placements = await readChatPlacementsShared(depsRef().client, projectId);
      const placement = placements[storedChat.id];
      if (placement !== undefined) {
        return { placement, adopting: false };
      }
      const legacy = await legacyPlacementOf();
      return { placement: legacy, adopting: legacy !== undefined };
    };
    /*
     * The placement this tab runs the chat on at load, never waiting on the network. Known reachable: applied (and an
     * adopted legacy host written to this device's placements record). Known unreachable: this device's own placement
     * is held and the chat runs locally; a legacy host is another device's, and the chat simply runs locally. Not
     * known yet (the origin's discovery still out): applied, so admission waits for that host rather than running
     * here, and settled once the answer comes.
     */
    const placementAtLoad = async (
      chatId: ChatId,
      placement: AgentHostId | undefined,
      adopting: boolean,
    ): Promise<Readonly<{ applied: AgentHostId | undefined; held: AgentHostId | undefined }>> => {
      const deps = depsRef();
      if (placement === undefined) {
        return { applied: undefined, held: undefined };
      }
      const known =
        deps.isPlacementOnThisDeviceNow === undefined
          ? (await reachablePlacement(deps, placement)) === placement
          : deps.isPlacementOnThisDeviceNow(placement);
      if (known === undefined) {
        void settleAfterLoad(placement, adopting ? chatId : undefined);
        return { applied: placement, held: undefined };
      }
      if (known) {
        if (adopting) {
          void adoptInto(key.chatId, placement);
        }
        return { applied: placement, held: undefined };
      }
      return { applied: undefined, held: adopting ? undefined : placement };
    };
    const persistenceActorRef = createActor(
      chatPersistenceMachine.provide({
        actors: {
          loadChatActor: createAsyncLogic({
            run: async ({ input, signal }) => {
              const storedChat = await readChatRow(input.chatId);
              /* The chat record never holds this device's placement (XD2): its placements record does. */
              const opened = storedChat === undefined ? undefined : await placementOnOpen(storedChat);
              /* A placement this tab cannot reach is held, not applied: the chat runs locally and the composer says so.
               * The persistence context holds it from here; it is the one copy. */
              const { applied: reachable, held: heldPlacement } = await placementAtLoad(
                input.chatId,
                opened?.placement,
                opened?.adopting === true,
              );
              signal.throwIfAborted();
              /* The persistence context holds the execution this device runs the chat on (XD2). */
              const loadedChat = storedChat === undefined ? undefined : placeChat(storedChat, reachable);
              if (this.#sessions.get(key) !== session) {
                return { chat: undefined };
              }

              if (!loadedChat) {
                session.draftActorRef.send({ type: 'initializeFromChat' });

                return { chat: undefined };
              }

              /* The record holds no transcript (P26), only the startup request's pending user row. Whether the log
               * already holds that turn is for a fresh read of the log to say (`startPendingSeed`), never for a fold
               * this session may have shown from an earlier projection (T4). */
              const lastMessage = loadedChat.messages.at(-1);
              const { startupRequest } = loadedChat;
              const isEligibleStartupRequest =
                startupRequest !== undefined &&
                lastMessage?.role === 'user' &&
                lastMessage.id === startupRequest.messageId &&
                lastMessage.metadata?.status === 'pending';
              if (startupRequest && isEligibleStartupRequest) {
                /* A previous session's projection cannot settle this intent:
                 * only a read from the current host generation can. */
                const observed = this.#observed.get(key);
                if (observed !== undefined) {
                  this.#stopObservedAttachment(key, observed);
                }
                this.#answeredLogReads.delete(key);
                session.seedRemoteReadVersion = undefined;
                session.seedLocalLogEmpty = false;
                session.seedLocalLogCheck = undefined;
                /* Nor can a fold this session showed from it: the seed shows alone until the fresh read has authority. */
                session.displayedOwn = undefined;
                session.displayedRemote = undefined;
                this.#projectionOf(key).send({ type: 'reset' });
                if (observed !== undefined) {
                  this.#startObservedAttachment(key, observed);
                  observed.source?.wake();
                }
                /* Keep the exact intent until Start is durably accepted. A
                 * reload between this load and host acknowledgement must
                 * resend the same command id and prompt. */
                session.draftActorRef.send({ type: 'initializeFromChat' });
                const seedGesture: ChatTurnGesture = {
                  kind: 'regenerate',
                  execution: loadedChat.activeExecution,
                  requestId: startupRunIdOf(startupRequest),
                };
                session.pendingSeedGesture = seedGesture;
                session.seedRequestId = startupRequest.id;
                session.seedMessage = lastMessage;
                this.#presentTranscript(session, this.#projectionContext(key));
                void this.#refreshRemoteSegmentsSafely(input.chatId, session.projectId);
                this.startPendingSeed(key);
                if (loadedChat.error !== undefined) {
                  /* The seed is being retried, so an older refusal leaves the record, in every tab (TQ2 C). A clear the
                   * seed's own request sends inside this load is ignored, so the load clears it; a refusal of the seed
                   * made during this write is held by the persistence machine and written at the load's end. A failed
                   * write leaves the record as it was, as a failed clear does. */
                  await depsRef()
                    .chatRecordsOf(projectId)
                    .patchChat(input.chatId, 'error', undefined)
                    .catch(() => undefined);
                }
                return { chat: { ...loadedChat, error: undefined }, heldPlacement };
              }

              session.draftActorRef.send({ type: 'initializeFromChat' });
              return { chat: loadedChat, heldPlacement };
            },
          }),
          persistErrorActor: createAsyncLogic({
            run: async ({ input }) => {
              await depsRef().chatRecordsOf(projectId).patchChat(input.chatId, 'error', input.error);
            },
          }),
          clearErrorActor: createAsyncLogic({
            run: async ({ input }) => {
              await depsRef().chatRecordsOf(projectId).patchChat(input.chatId, 'error', undefined);
            },
          }),
          /* TQ2 C: the record's saved error, read again whenever `chat.json` changes in any tab. */
          readErrorActor: createAsyncLogic({
            run: async ({ input }) => {
              const row = await readChatRow(input.chatId);
              return { chatId: input.chatId, error: row?.error };
            },
          }),
          /* The chat owns intent; the device owns placement (XD2). `chat.json` takes the portable execution, and a
           * placement that names a host only on this device is this chat's composer record on this device. Every
           * change of where the chat runs comes here, a pick or this tab's reach (round 19): only a pick is written,
           * and every change moves the log observer and marks the queued commands. */
          persistActiveExecutionActor: createAsyncLogic({
            run: async ({ input, signal }) => {
              /* HA-I7: the whole pick waits while an own run is unsettled: both writes, the observer restart and the
               * queue mark, released when the run settles and only then. The queue wakes after all of it (AR5-4). */
              const apply = async (): Promise<void> => {
                /*
                 * Written on every change, never compared with a cached copy: another tab may have changed the record. A
                 * local choice in a tab that could not reach this device's placement leaves it for the tab that can.
                 */
                if (input.persist) {
                  const placement = chatPlacementOf(input.activeExecution);
                  if (placement !== undefined || input.heldPlacement === undefined) {
                    await writeChatPlacement({
                      client: depsRef().client,
                      routeKey: projectId,
                      chatId: input.chatId,
                      placement,
                    });
                  }
                  /* The chat store writes it portable: a device-relative host never reaches the synced record. */
                  await depsRef()
                    .chatRecordsOf(projectId)
                    .patchChat(input.chatId, 'activeExecution', input.activeExecution);
                }
                signal.throwIfAborted();
                if (this.#sessions.get(key) !== session) {
                  return;
                }
                // Commands resolve the persisted placement for each turn. Its
                // long-lived log subscription must follow the same host change.
                // An attachment still connecting has an unknown placement, not a
                // different one: restarting it would drop the live text its
                // connection already carries for a run under way (#2297), so the
                // move waits for its answer and compares then.
                await waitForAttachmentPlacement(() => this.#observed.get(key), signal);
                if (this.#sessions.get(key) !== session) {
                  return;
                }
                const observed = this.#observed.get(key);
                if (
                  observed?.placement !== undefined &&
                  input.activeExecution !== undefined &&
                  observed.placement.hostId === daemonPlacementOf(input.activeExecution)
                ) {
                  return;
                }
                // A destination-specific grant keeps a cancelled switch from
                // releasing the old host's fence. Unknown prepared commands remain
                // blocked even if the initial attachment has not connected yet.
                const destination =
                  observed?.placement === undefined || input.activeExecution === undefined
                    ? undefined
                    : connectionPlacement({ hostId: daemonPlacementOf(input.activeExecution) });
                await session.messageQueueStore.update((record) => {
                  const items = record.items.map((item) =>
                    item.command !== undefined && item.commandPlacement === undefined
                      ? { ...item, commandPlacement: 'unconfirmed' }
                      : item,
                  );
                  if (
                    destination === undefined ||
                    record.afterRunId === undefined ||
                    record.afterPlacement !== undefined ||
                    items.some((item) => item.command !== undefined || item.steer !== undefined)
                  ) {
                    return items.every((item, index) => item === record.items[index]) ? record : { ...record, items };
                  }
                  return { ...record, rebasedPlacement: destination };
                });
                signal.throwIfAborted();
                if (observed !== undefined) {
                  /* The pick may move the chat off this device (a paired computer) or onto it: locality is decided
                   * again, so the new placement's turns are read where they are written (HA-I1). */
                  const heldUnsettled = this.#ownRunUnsettled(key);
                  this.#stopOwnSource(observed);
                  observed.ownCurrent = undefined;
                  observed.ownHeldUnsettled = heldUnsettled || undefined;
                  this.#stopObservedAttachment(key, observed);
                  /* A new route: its overlay starts fresh, with no backoff or cue carried from the old one. */
                  observed.subscribed = undefined;
                  observed.subscribedAt = undefined;
                  observed.overlayLosses = undefined;
                  observed.overlayRedialAt = undefined;
                  observed.overlayTerminal = undefined;
                  this.#projectionTopics.get(input.chatId)?.emit();
                  observed.local = this.#startOwnSource(key, observed);
                  this.#startObservedAttachment(key, observed);
                }
              };
              if (!this.#ownRunUnsettled(key)) {
                await apply();
                return;
              }
              /* This pick's own mark: a newer pick that aborts this one sets its own, which this one must not lift. */
              const pick = Symbol('pick');
              session.deferredPick = pick;
              try {
                await this.#ownRunSettled(key, signal);
                await apply();
              } finally {
                if (session.deferredPick === pick) {
                  session.deferredPick = undefined;
                  this.refreshMessageQueue(key);
                }
              }
            },
          }),
          persistActiveKernelActor: createAsyncLogic({
            run: async ({ input }) => {
              await depsRef().chatRecordsOf(projectId).patchChat(input.chatId, 'activeKernel', input.activeKernel);
            },
          }),
          persistKernelPreferenceActor: createAsyncLogic({
            run: async ({ input }) => {
              await depsRef()
                .chatRecordsOf(projectId)
                .patchChat(input.chatId, 'kernelPreference', input.kernelPreference);
            },
          }),
        } satisfies Partial<MachineActors<typeof chatPersistenceMachine>>,
      }),
      {
        input: {
          activeChatId: key.chatId,
        },
        ...this.#rootOptions,
      },
    );

    const draftActorRef = createActor(
      draftMachine.provide({
        actors: {
          ...draftPersistenceFor(composerRecordRef, recordStore),
          resizeImageActor,
        } satisfies Partial<MachineActors<typeof draftMachine>>,
      }),
      { ...this.#rootOptions, input: {} },
    );
    // Subscribed before the record actor starts, so its read cannot resolve unheard (D7).
    const recordLoadedSubscription = composerRecordRef.on('recordLoaded', ({ record }) => {
      draftActorRef.send({ type: 'hydrateDraft', ...draftHydrationOf(record) });
      if (record !== 'absent' && record.draft !== undefined && record.draft.parts.length > 0) {
        void this.#dropQueuedDraft(session, record.draft);
      }
    });

    persistenceActorRef.start();
    const releaseChatRecordWatch = this.#watchChatRecord(projectId, key.chatId, persistenceActorRef);
    draftActorRef.start();
    composerRecordRef.start();
    /* A held placement becomes this tab's once it can reach it, as when a loopback daemon is handed to it (XD2). */
    const heldNow = (): AgentHostId | undefined => persistenceActorRef.getSnapshot().context.heldPlacement;
    /* A placement applied at load before its reach was known: kept (and an adopted legacy host recorded) once the
     * answer says this tab reaches it; otherwise this device's own placement is held and a legacy one let go. */
    settleAfterLoad = async (placement: AgentHostId, adopting: ChatId | undefined): Promise<void> => {
      const reachable = (await reachablePlacement(depsRef(), placement)) === placement;
      await waitFor(persistenceActorRef, (snapshot) => !snapshot.context.isLoadingChat).catch(() => undefined);
      /* Either answer applies only while the chat still runs on that placement: a pick made meanwhile wins. */
      const { activeExecution } = persistenceActorRef.getSnapshot().context;
      if (chatPlacementOf(activeExecution) !== placement) {
        return;
      }
      if (reachable) {
        if (adopting !== undefined) {
          await adoptInto(adopting, placement);
        }
        return;
      }
      persistenceActorRef.send({
        type: 'placementUnreachable',
        execution: portableExecutionOf(activeExecution)!,
        ...(adopting === undefined ? { heldPlacement: placement } : {}),
      });
    };
    const applyHeldPlacement = async (held: AgentHostId): Promise<void> => {
      if ((await reachablePlacement(depsRef(), held)) !== held || heldNow() !== held) {
        return;
      }
      const placed = withChatPlacement(persistenceActorRef.getSnapshot().context.activeExecution, held);
      if (placed !== undefined) {
        persistenceActorRef.send({ type: 'placementReachable', execution: placed });
      }
    };
    const unsubscribeReachability = depsRef().onPlacementReachabilityChanged?.(() => {
      const held = heldNow();
      if (held !== undefined) {
        void applyHeldPlacement(held);
      }
    });
    /*
     * A reach change heard before a placement was held found nothing to apply: each time one becomes held, it is
     * checked against reach as it is now, so a change during the load or its settling is never lost.
     */
    let lastHeld = heldNow();
    const heldSubscription = persistenceActorRef.subscribe((snapshot) => {
      const held = snapshot.context.heldPlacement;
      if (held !== lastHeld) {
        lastHeld = held;
        if (held !== undefined) {
          void applyHeldPlacement(held);
        }
      }
    });

    // oxlint-disable-next-line eslint/prefer-const -- assigned after the session exists, which its callbacks read.
    let departingSubscriptions: ReadonlyArray<{ unsubscribe: () => void }> = [];
    // oxlint-disable-next-line eslint/prefer-const -- assigned after `session.dispose` captures it so immediate actor emissions cannot observe a partial session.
    let lifecycleSubscription: { unsubscribe: () => void } | undefined;
    let loading: 'before' | 'loading' | 'loaded' = 'before';
    const chatRoot = createActor(this.#chatSessionLogic, {
      ...this.#rootOptions,
      input: { chatId: key.chatId, projectId },
    });
    session = {
      chatId: key.chatId,
      key,
      get messages() {
        // ponytail: an idle read refolds, so a change no announcement covers still shows (as before D-UI-10 reads).
        const base = session.announceTimer === undefined ? displayed() : session.publishedMessages;
        /* A send leaving for its own turn is shown until the host accepts it; the accepted gesture shows it after. */
        const message = session.departing?.message;
        if (message === undefined) {
          return base;
        }
        const view = session.departingView;
        if (view?.base === base && view.message === message) {
          return view.messages;
        }
        /* Wherever the transcript already holds it, even behind a later request, it is shown once. */
        const messages = base.some((entry) => entry.id === message.id) ? base : [...base, message];
        session.departingView = { base, message, messages };
        return messages;
      },
      get transcript() {
        return transcriptOf(session);
      },
      projectId,
      chatRoot,
      stateActorRef: chatRoot,
      persistenceActorRef,
      draftActorRef,
      composerRecordRef,
      messageQueueRef,
      messageQueueStore,
      messageQueueObservation,
      departing: undefined,
      departingView: undefined,
      outboxRecord: undefined,
      handedOff: undefined,
      dispatchTask: undefined,
      composer,
      composerWork: new Set(),
      viewRefcount: 1,
      seedRequestId: undefined,
      seedMessage: undefined,
      seedRemoteReadVersion: undefined,
      seedLocalLogEmpty: false,
      seedLocalLogCheck: undefined,
      observationRelease: undefined,
      pendingSeedGesture: undefined,
      commandAbort: undefined,
      displayedOwn: undefined,
      displayedRemote: undefined,
      displayedFold: noMessages,
      displayedMessages: { fold: noMessages, gesture: undefined, seed: undefined, messages: noMessages },
      acceptedGesture: undefined,
      announcedMessages: noMessages,
      publishedMessages: noMessages,
      announceTimer: undefined,
      announcePending: false,
      transcriptSettled: this.#createdEmpty.has(key),
      transcriptAwaitsForeignScan: false,
      commandInFlight: false,
      runRefusedWithCommandOut: undefined,
      seedAwaitsDispatch: false,
      turnRunLetGo: false,
      stop: undefined,
      queueHold: undefined,
      refreshDeferred: false,
      takeBackRunId: undefined,
      offering: undefined,
      hostWait: undefined,
      presentationWatch: undefined,
      presentedRunId: undefined,
      status: 'ready',
      rowAwaits: false,
      lastRead: undefined,
      turnSubscriptions: [],
      offerChatWaits: () => undefined,
      dispose: () => {
        unsubscribeReachability?.();
        releaseChatRecordWatch();
        heldSubscription.unsubscribe();
        for (const subscription of departingSubscriptions) {
          subscription.unsubscribe();
        }
        messageQueueRef.stop();
        session.observationRelease?.();
        session.observationRelease = undefined;
        for (const subscription of session.turnSubscriptions) {
          subscription.unsubscribe();
        }
        session.turnSubscriptions = [];
        recordLoadedSubscription.unsubscribe();
        session.commandAbort?.abort();
        clearTimeout(session.hostWait?.timer);
        clearTimeout(session.hostWait?.line);
        session.hostWait = undefined;
        this.#refreshReconnecting(session.key);
        clearTimeout(session.announceTimer);
        session.announceTimer = undefined;
        lifecycleSubscription?.unsubscribe();
      },
    };

    /* What the thread shows as sent moves with the outbox, the chat's machine and the log (`#refreshDeparting`). */
    departingSubscriptions = [
      messageQueueRef.subscribe(() => {
        this.#refreshDeparting(session);
      }),
      chatRoot.subscribe(() => {
        this.#refreshDeparting(session);
      }),
    ];

    lifecycleSubscription = persistenceActorRef.subscribe((snapshot) => {
      if (loading === 'before' && snapshot.context.isLoadingChat) {
        loading = 'loading';
      } else if (loading === 'loading' && !snapshot.context.isLoadingChat) {
        loading = 'loaded';
        this.#syncProjection(session.key);
      }
    });

    /* The chat's machine is a root this store owns (PV-S5, L3 D10): a chat's fault never reaches its project, and
     * the machine exists before any route effect registers the project session. */
    this.#startChatRoot(session);

    // Kick off chat hydration only after the session record exists. The load
    // actor may dispatch a startup run, whose non-view hold must be able to
    // reference the fully initialised session.
    persistenceActorRef.send({ type: 'setActiveChatId', chatId: key.chatId });

    return session;
  }

  /**
   * A command this page sent that its log does not show as a run yet: in flight, a Start whose run is unfolded, or a
   * Resume whose run has not reopened (a later attempt, or its attempt running again after a native pause).
   */
  #awaitsRun(session: InternalSession): boolean {
    /* A send waiting for its host reads as on its way, with Stop to take it back. */
    if (session.commandInFlight || session.hostWait !== undefined) {
      return true;
    }
    return this.#commandAwaitsRun(session);
  }

  /**
   * `#awaitsRun`'s command legs, read from the machine's turn (TD5): a Start whose run is unfolded, or a Resume whose
   * run the ledger holds at the turn's attempt and not open.
   */
  #commandAwaitsRun(session: InternalSession): boolean {
    const turn = this.#heldTurn(session);
    const command = turn?.request.command;
    /* A refused read folds nothing more, so the run a command waits for would never arrive. */
    if (
      (command?.type !== 'start' && command?.type !== 'resume') ||
      this.#observed.get(session.key)?.status === 'refused'
    ) {
      return false;
    }
    const run = this.#projectionContext(session.key)?.ledger.runs[command.payload.runId];
    if (command.type === 'start') {
      return run === undefined;
    }
    return (
      run !== undefined && run.attempt === turn?.attempt && run.lifecycle !== 'admitted' && run.lifecycle !== 'running'
    );
  }

  /** Tell the chat's subscribers when its status moved (T3): the status callback of a stream no longer does. */
  #refreshStatus(session: InternalSession): void {
    const status = this.getChatStatus(session.key);
    /* The sidebar row reads the awaiting fact itself (TD4 rule 2), which can move under an unchanged `streaming`. */
    const rowAwaits = this.#rowAwaitsRun(session, this.#logAsLastRead(session));
    if (session.status !== status || session.rowAwaits !== rowAwaits) {
      session.status = status;
      session.rowAwaits = rowAwaits;
      this.#chatTopics.get(session.chatId)?.emit();
    }
  }

  /**
   * Let go of the run a command holds once the chat's log read is refused for good: that log folds nothing more, so
   * the run would never arrive, and the held session could never be disposed (a later reattach must not revive it).
   */
  #releaseRefusedRun(session: InternalSession): void {
    this.#refreshStatus(session);
    this.#scheduleDisposalIfUnheld(session);
    /* L3: the turn and any held gesture are refused with the read (TD3 row 10). */
    this.#releaseTurn(session);
  }

  /**
   * The session's hold against disposal (TD2, TD5): a command in flight; or the machine's turn until its run is let go
   * (`turnRunLetGo`, set only by a caught-up snapshot while nothing is awaited: a pause, an end not above the turn's
   * attempt, any end while the log is faulted, or another run current); or a gesture held while the seed awaits its
   * dispatch. The turn stays across a pause; only the marker lets it go, as the store let go of its watched run only
   * there.
   */
  #holdsRun(session: InternalSession): boolean {
    if (session.commandInFlight) {
      return true;
    }
    if (selectChatTurn(session.stateActorRef.getSnapshot()) === undefined) {
      return this.#holdsSeedGesture(session);
    }
    return !session.turnRunLetGo;
  }

  /**
   * The run of the command in flight whose turn L3 released (TD5): a Stop stays that command's, owed until the log shows
   * its run. After a release that named the command first (L1, an outcome) there is none, and the Stop reads the log.
   */
  #refusedReadCommandRun(session: InternalSession): StoredRunId | undefined {
    return session.commandInFlight ? session.runRefusedWithCommandOut : undefined;
  }

  /**
   * A gesture the machine holds in `holding.log`, with no turn yet, while the seed's start awaits its dispatch: the seed's
   * own, or one that replaced it. It holds the session until L4 admits it or L3 refuses it (TD5). At W6b the seed's
   * start held it until L4 dispatched it or L3 refused it, unless a `#scheduleRunReleaseIfTerminal` call with no
   * watched run and no command out dropped it first (a replay outcome's release, a waiting send's take-back); keeping
   * it until L4 or L3 is the accepted seed residual, a difference from the build and from W6b alike. With no seed
   * awaiting, a held gesture holds nothing.
   */
  #holdsSeedGesture(session: InternalSession): boolean {
    return session.seedAwaitsDispatch && session.stateActorRef.getSnapshot().matches({ run: { holding: 'log' } });
  }

  /**
   * The machine's turn as the store's readers take it (TD5): none once its run was let go (a pause, an end not above the
   * turn's attempt, any end while the log is faulted, or another run current) until the next dispatch, as the deleted
   * copy of the command was cleared then.
   */
  #heldTurn(session: InternalSession): ChatTurn | undefined {
    return session.turnRunLetGo ? undefined : selectChatTurn(session.stateActorRef.getSnapshot());
  }

  /** The run the held turn dispatches: a Start's or a Resume's, else none. */
  #turnRun(session: InternalSession): StoredRunId | undefined {
    const command = this.#heldTurn(session)?.request.command;
    return command?.type === 'start' || command?.type === 'resume' ? command.payload.runId : undefined;
  }

  /** Dispose an unviewed session once nothing holds it, after the current step. */
  #scheduleDisposalIfUnheld(session: InternalSession): void {
    queueMicrotask(() => {
      this.#disposeIfUnreferenced(session);
    });
  }

  /**
   * Whether this session's actor is taking a turn right now.
   *
   * An active admission is a reference on the session until its answer lands.
   * A seed still waiting for the focused route is durable on the chat row and
   * holds no session: reacquisition can start it with its original command id.
   *
   * @param session - The chat to ask about.
   * @returns Whether its actor is in `run.admitting`.
   */
  #isAdmittingTurn(session: InternalSession): boolean {
    return session.stateActorRef.getSnapshot().matches({ run: 'admitting' });
  }

  #disposeIfUnreferenced(session: InternalSession): void {
    if (
      session.viewRefcount > 0 ||
      this.#holdsRun(session) ||
      this.#isAdmittingTurn(session) ||
      this.#sessions.get(session.key) !== session
    ) {
      return;
    }

    session.dispose();
    session.persistenceActorRef.stop();
    // A debounced keystroke is handed to the record before the draft stops, and the record outlives it until written.
    session.draftActorRef.send({ type: 'flushNow' });
    session.draftActorRef.stop();
    const drained = Promise.withResolvers<void>();
    this.#composerDrains.set(session.key, drained.promise);
    void this.#drainComposer(session, drained);
    session.chatRoot.stop();
    this.#sessions.delete(session.key);
    this.#stopRemoteObservationIfUnused(session.key);
    this.#messagePresentations.delete(session.key);
    if (!this.#observed.has(session.key)) {
      this.#historicalUsage.delete(session.key);
    }
    /* Turn admission and the RPC ledger are the copy's own (project identity W8): they go with its session. Listeners
     * are per chat id (audit row 22) and go with the last copy that holds it. */
    clearChatTurnServices(session.key);
    clearLedger(session.key);
    if (this.#sessions.latest(session.chatId) === undefined && this.#observed.latest(session.chatId) === undefined) {
      this.#disposeChatTopics(session.chatId);
    }
    this.#retireProjection(session.key, session.projectId);
    this.#refreshSnapshot();
    this.#notifyMembership();
  }

  #invalidateDeletedProjection(key: ChatKey): void {
    // A deleted chat's created-empty fact goes with it, projection or not (its projection may already be evicted).
    this.#createdEmpty.delete(key);
    const actor = this.#projections.get(key);
    if (actor === undefined) {
      return;
    }
    this.#deletedProjections.add(actor);
    const observed = this.#observed.get(key);
    if (observed !== undefined) {
      observed.status = 'lost';
    }
    this.#answeredLogReads.delete(key);
    this.#validatedDisplays.delete(actor);
    this.#historicalUsage.delete(key);
    this.#messagePresentations.delete(key);
    if (!this.#sessions.has(key) && !this.#observed.has(key)) {
      this.#evictProjection(key, actor);
    }
  }

  #evictProjection(key: ChatKey, actor: Actor<typeof chatProjectionLogic>): void {
    if (this.#projections.get(key) !== actor) {
      return;
    }
    this.#inactiveProjections.delete(key);
    actor.stop();
    this.#projectionFrames.get(key)?.();
    this.#projectionFrames.delete(key);
    this.#projections.delete(key);
    this.#answeredLogReads.delete(key);
    this.#validatedDisplays.delete(actor);
    this.#messagePresentations.delete(key);
    this.#historicalUsage.delete(key);
    this.#stopRemoteObservationIfUnused(key);
    this.#remoteReadCompletedVersions.delete(key);
    this.#remoteReadEndedVersions.delete(key);
    this.#remoteReadFailedVersions.delete(key);
  }

  #retireProjection(key: ChatKey, projectId: WorkingCopyId): void {
    if (this.#sessions.has(key) || this.#observed.has(key)) {
      return;
    }
    const actor = this.#projections.get(key);
    if (actor === undefined) {
      return;
    }
    const projection = actor.getSnapshot().context;
    if (this.#deletedProjections.has(actor) || !selectCaughtUp(projection)) {
      this.#evictProjection(key, actor);
      return;
    }
    const weight = projectionWeight(projection);
    if (weight > inactiveProjectionWeightLimit) {
      this.#evictProjection(key, actor);
      return;
    }
    this.#inactiveProjections.delete(key);
    this.#inactiveProjections.set(key, { projectId, actor, weight });
    let total = [...this.#inactiveProjections.values()].reduce((sum, entry) => sum + entry.weight, 0);
    while (this.#inactiveProjections.size > inactiveProjectionLimit || total > inactiveProjectionWeightLimit) {
      const oldest = this.#inactiveProjections.entries().next().value;
      if (oldest === undefined) {
        break;
      }
      total -= oldest[1].weight;
      this.#evictProjection(oldest[0], oldest[1].actor);
    }
  }

  #addPerChatListener({
    bucket,
    namePrefix,
    chatId,
    listener,
  }: {
    bucket: Map<string, Topic<void>>;
    namePrefix: string;
    chatId: ChatId;
    listener: () => void;
  }): () => void {
    let topic = bucket.get(chatId);
    if (!topic) {
      topic = new Topic<void>({ name: `ChatSessionStore.${namePrefix}[${chatId}]` });
      bucket.set(chatId, topic);
    }
    const unsubscribe = topic.subscribe(listener);
    return () => {
      unsubscribe();
      if (topic.size === 0 && bucket.get(chatId) === topic) {
        bucket.delete(chatId);
        topic.dispose();
      }
    };
  }

  #disposeChatTopics(chatId: string): void {
    this.#chatTopics.get(chatId)?.dispose();
    this.#chatTopics.delete(chatId);
  }

  #refreshSnapshot(): void {
    this.#snapshot = [...this.#sessions.keys()].map((key) => key.chatId);
  }

  #notifyMembership(): void {
    if (this.#membershipNotifyScheduled) {
      return;
    }
    this.#membershipNotifyScheduled = true;
    queueMicrotask(() => {
      this.#membershipNotifyScheduled = false;
      this.#membershipTopic.emit();
    });
  }

  /**
   * A project's placements, read once for every chat a pass asks about and read again after any placement write
   * (`readChatPlacementsShared`).
   *
   * @param projectId - The project.
   * @returns Each chat id → its placement on this device.
   */
  async #placementsOf(projectId: WorkingCopyId): Promise<Readonly<Record<string, AgentHostId>>> {
    return readChatPlacementsShared(this.#deps.client, projectId);
  }

  /** This device's stored placement for a chat, when this tab reaches it (XD2). */
  async #storedPlacement(projectId: WorkingCopyId, chatId: string): Promise<AgentHostId | undefined> {
    const placements = await this.#placementsOf(projectId);
    return reachablePlacement(this.#deps, placements[chatId]);
  }

  async #readRemoteSegments(key: ChatKey, projectId: WorkingCopyId, fence?: ObservationRead): Promise<void> {
    if (this.#observed.get(key)?.projectId !== projectId && this.#sessions.get(key)?.projectId !== projectId) {
      return;
    }
    const version = (this.#remoteReadVersions.get(key) ?? 0) + 1;
    this.#remoteReadVersions.set(key, version);
    let failed = false;
    try {
      await this.#readRemoteSegmentsAt({ chatId: key.chatId, projectId, version, fence });
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      if (this.#remoteReadVersions.get(key) === version) {
        this.#remoteReadEndedVersions.set(key, version);
        if (failed) {
          this.#remoteReadFailedVersions.set(key, version);
        } else {
          this.#remoteReadFailedVersions.delete(key);
        }
        this.#resumeTranscriptAfterForeignScan(key);
        this.#latchIfForeignScanLost(key);
      }
    }
  }

  async #readRemoteSegmentsAt(scan: {
    readonly chatId: ChatId;
    readonly projectId: WorkingCopyId;
    readonly version: number;
    readonly fence: ObservationRead | undefined;
  }): Promise<void> {
    const { chatId, projectId, version, fence } = scan;
    const key = this.#keyOf(chatId, projectId);
    const { client } = this.#deps;
    const directory = `/projects/${projectId}/${chatRecordsPath(chatId)}/events`;
    let entries: string[];
    try {
      entries = await client.readdir(directory);
    } catch (error) {
      if (getErrno(error) !== 'ENOENT' && getErrno(error) !== 'ENOTDIR') {
        throw error;
      }
      entries = [];
    }
    /* The device a segment names, as every agent host reads it (`segmentDeviceIdOf`): the run elsewhere is that device. */
    const named = entries.flatMap((name) => {
      const deviceId = segmentDeviceIdOf(name);
      return deviceId === undefined ? [] : [{ name, deviceId }];
    });
    /*
     * This device's record of its pulls of the chat, as the agent host's reader reads it (XD3, rounds 18 and 19): read
     * before the segments, since sync records a pull only once the segments it brought are written, and its quiet
     * counts only for a segment of the very size it names.
     */
    const record = entries.includes(chatPulledAtFileName)
      ? await client.readFile(`${directory}/${chatPulledAtFileName}`).catch(() => undefined)
      : undefined;
    const segments = await Promise.all(
      named.map(async ({ name, deviceId }) => {
        const bytes = await this.#readForeignSegment(`${directory}/${name}`, client);
        const pulledQuiet = pulledQuietOf(record, name, bytes.byteLength);
        return {
          deviceId,
          bytes,
          ...(await receivedAtOf(client, `${directory}/${name}`)),
          ...(pulledQuiet === undefined ? {} : { pulledQuiet }),
        };
      }),
    );
    if (
      this.#remoteReadVersions.get(key) === version &&
      this.#deps.client === client &&
      (fence === undefined || fence.isCurrent()) &&
      (this.#observed.get(key)?.projectId === projectId || this.#sessions.get(key)?.projectId === projectId)
    ) {
      this.#remoteReadCompletedVersions.set(key, version);
      const before = this.#projectionContext(key);
      this.#projectionOf(key).send({ type: 'remote', segments, at: Date.now() });
      // A rescan that finds the same foreign history leaves the reducer unchanged, yet it is what makes the local
      // log displayable again: a turn logged while it was out was held back, and nothing else would present it.
      if (this.#projectionContext(key) === before) {
        this.#syncProjection(key);
      }
      const session = this.#sessions.get(key);
      if (session?.pendingSeedGesture !== undefined) {
        session.seedRemoteReadVersion = version;
        this.startPendingSeed(key);
      }
    }
  }
}
