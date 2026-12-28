import { Agent } from '@earendil-works/pi-agent-core';
import type { ActorOptions, AnyActorLogic } from 'xstate';
import type { AgentEvent, AgentMessage, AgentToolResult, StreamFn } from '@earendil-works/pi-agent-core';
import {
  createAssistantMessageEventStream,
  validateToolArguments,
  normalizeContext,
  getCurrentSystemPrompt,
  getCurrentTools,
} from '@earendil-works/pi-ai';
import type {
  Api,
  AssistantMessage,
  Context,
  Model,
  ModelCostRates,
  Models,
  StopReason,
  ToolCall,
  Usage,
} from '@earendil-works/pi-ai';
import type {
  AgentLiveEvent,
  AgentLiveEventPayload,
  DurableEventLog,
  HostRunSnapshot,
  HostToolDefinition,
  InvocationFunding,
  ModelInvocationBinding,
  ModelStreamEvent,
  MaterializedDocument,
  ModelTransport,
  ToolRegistry,
} from '#waist/ports.js';
import type {
  AgentLogEvent,
  AgentToolChoice,
  JsonObject,
  JsonValue,
  ModelProviderKind,
  ModelReasoningConfig,
  ProviderMessage,
  ProviderMessageMetadata,
  RunFailureDetail,
  RunLifecycleState,
  TurnContextSnapshot,
  TurnModelConfig,
  UserProviderMessage,
} from '#log/event-types.js';
import { isAbandonedTurn, isChatStateMessage, isPersonsMessage } from '#log/event-types.js';
import {
  createTurnContextSnapshot,
  createToolResultTrimmerMiddleware,
  skillsUpdateMessageId,
} from '#harness/cad-middleware.js';
import { omitAttachments, planAttachmentOmissions } from '#transport/document-payload.js';
import type { ClientContext, RecentSkillsPort } from '#harness/cad-middleware.js';
import { installCompaction, isCompactionSummaryRow, isPersonsContextMessage } from '#harness/compaction.js';
import type { CompactionOutcome, CompactionSummarizer } from '#harness/compaction.js';
import { agentHistory } from '#harness/agent-context.js';
import { composeModelCallMiddleware } from '#harness/model-call-middleware.js';
import type { ModelCallMiddleware } from '#harness/model-call-middleware.js';
import { createAgentSafeguards } from '#harness/safeguards.js';
import type { SafeguardOutcome, SafeguardThresholds } from '#harness/safeguards.js';
import {
  createSessionRecord,
  createProviderMetadataDiagnostic,
  createLiveMessageIdentityDiagnostic,
  createTransportFailureDiagnostic,
  createPortableId,
  hasFileRef,
  materializeAttachments,
  piMessageToProvider,
  providerMessageToPi,
  toJsonValue,
  toolInputToProvider,
  transportFailureOfRun,
} from '#harness/session-record.js';
import type { AttachmentReader, MessageIdentities, SessionLogEvent, SessionRecord } from '#harness/session-record.js';
import { createToolCallGate } from '#harness/tool-call-gate.js';
import { applyHostToolResult, createAgentTools, normalizeToolInput, toPiToolContent } from '#harness/tools.js';
import type { HostToolExecutionDetails, ToolResultSubstituter } from '#harness/tools.js';
import { createInterruptRecoveryMessage, shortHash } from '#harness/interrupt-recovery.js';
import { createEventLogRecentSkills } from '#harness/recent-skills.js';
import { withReadDedup } from '#harness/read-dedup.js';
import { createToolResultBatchBudget } from '#harness/tool-result-budget.js';
import { createOutputLimitRecoveryMessage } from '#harness/output-limit-recovery.js';
import { codedFailureDetail as codedFailure } from '#harness/coded-failure.js';
import { emptyChatLedger, foldChatLedger, isForeignInvocation, unresolvedInvocations } from '#log/chat-ledger.js';
import type { ChatLedger } from '#log/chat-ledger.js';
import { turnLabelsOf } from '#harness/turn-labels.js';
import { snapshotKernel } from '#log/snapshot-kernel.js';
import type { GatewayTurnLabels, InvocationResolution } from '#wire/gateway.js';
import type { RefusalCode } from '#wire/refusals.js';
import type { ModelAttemptId } from '#wire/ids.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { messageIdSchema, toolCallIdSchema, turnIdSchema } from '@taucad/project-core/chat-history-id';
import type { MessageId } from '@taucad/project-core/chat-history-id';
import { modelAttemptIdSchema } from '#wire/ids.js';
import type { ModelRouteId } from '@taucad/project-core/model-route-id';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';
import type { StoredRunId } from '#wire/stored-ids.js';
import { storedCreditOperationIdSchema } from '#wire/stored-ids.js';

const zeroUsage: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/**
 * The completion ceiling one turn asks the provider for.
 *
 * A ceiling is a limit, not a spend: the provider bills what it generates, and
 * on a reasoning model this budget has to cover thinking as well as the answer.
 * Exported so a harness can send what a real turn sends instead of restating
 * the number.
 *
 * @param ceiling - The route's own maximum output tokens.
 * @param requested - A per-call raise, bounded by that ceiling.
 * @param reasoning - The admitted reasoning controls; thinking shares the output budget.
 * @returns The `maxTokens` the provider request carries.
 * @public
 */
export const requestedMaxTokens = (
  ceiling: number,
  requested: number | undefined,
  reasoning?: ModelReasoningConfig,
): number => {
  const effort = reasoning?.effort;
  const baseline =
    reasoning === undefined ? 16_384 : effort === 'high' || effort === 'xhigh' || effort === 'max' ? 65_536 : 32_768;
  // Manual thinking needs answer headroom too; the route capability remains authoritative.
  return Math.min(requested ?? Math.max(baseline, (reasoning?.budgetTokens ?? 0) + 16_384), ceiling);
};

const modelFor = (options: AgentSessionModel): Model<Api> => ({
  id: options.id,
  name: options.id,
  // Keep durable replay on the same codec as the request. Claude is native;
  // OpenAI and xAI use Responses; the remaining compatible routes use chat.
  api:
    options.api ??
    (options.providerKind === 'anthropic'
      ? 'anthropic-messages'
      : options.providerKind === 'openai' || options.providerKind === 'xai'
        ? 'openai-responses'
        : 'openai-completions'),
  // Pi drops signed replay metadata when history moves between providers; the
  // gateway is execution placement, while providerKind is the model provider.
  provider: options.provider ?? options.providerKind ?? 'tau-gateway',
  baseUrl: '',
  reasoning: true,
  input: ['text', 'image'],
  cost: options.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: options.contextWindow,
  maxTokens: options.maxTokens ?? 8192,
});

/**
 * Tool results in the order the assistant called them: the log keeps completion order (EQ6), which a resumed history
 * reads back, and some wire families pair results to calls by position.
 *
 * @param messages - The history, as pi holds it.
 * @returns The history with each batch's results reordered to their calls' order.
 */
const inCallOrder = (messages: readonly AgentMessage[]): readonly AgentMessage[] => {
  const ordered = [...messages];
  for (let index = 0; index < ordered.length; index++) {
    const message = ordered[index];
    if (message?.role !== 'assistant') {
      continue;
    }
    const calls = message.content.flatMap((block) => (block.type === 'toolCall' ? [block.id] : []));
    let end = index + 1;
    while (ordered[end]?.role === 'toolResult') {
      end++;
    }
    const batch = ordered.slice(index + 1, end);
    const position = (result: AgentMessage): number =>
      result.role === 'toolResult' && calls.includes(result.toolCallId)
        ? calls.indexOf(result.toolCallId)
        : calls.length;
    ordered.splice(index + 1, batch.length, ...batch.toSorted((left, right) => position(left) - position(right)));
  }
  return ordered;
};

const providerHistory = (
  messages: readonly AgentMessage[],
  options: {
    readonly identities: MessageIdentities;
    readonly toolInputIds: Map<string, MessageId>;
    readonly createId: () => string;
  },
): ProviderMessage[] =>
  inCallOrder(messages.filter((message) => message.role !== 'system')).flatMap((message) => {
    const provider = piMessageToProvider(message, options.identities);
    if (message.role !== 'assistant') {
      return [provider];
    }
    const calls = message.content.flatMap((block) => {
      if (block.type !== 'toolCall') {
        return [];
      }
      const id = options.toolInputIds.get(block.id) ?? messageIdSchema.parse(options.createId());
      options.toolInputIds.set(block.id, id);
      return [
        toolInputToProvider({
          id,
          toolCallId: toolCallIdSchema.parse(block.id),
          toolName: block.name,
          input: normalizeToolInput(block.name, block.arguments),
        }),
      ];
    });
    return [provider, ...calls];
  });

/**
 * One committed turn's context and the user message it rides with (I2), read back from the turn's
 * `turn.history-projection-committed` row.
 *
 * @public
 */
export type CommittedTurnContext = Readonly<{
  anchorId: MessageId;
  context: TurnContextSnapshot;
  /**
   * The summaries the turn's own run recorded after its commit, oldest first: once compaction has evicted the turn's
   * message, its context rides after the last of these the history still holds, where that run's requests placed it.
   */
  summaryIds: readonly MessageId[];
}>;

/**
 * Every turn the chat committed, read over every device's rows.
 *
 * The rows are read by the history's own rule (XD3, `turnSaidAgain` in the reducer): a run's commit of a turn another
 * device already said for it changes nothing, and a later run's commit of the same message (a Retry after a rewind)
 * replaces the earlier one. Each turn also names the summaries its run recorded after the commit.
 *
 * @param events - The chat's rows in the history's order.
 * @returns The committed turns.
 * @internal
 */
export const committedTurnContexts = (events: readonly AgentLogEvent[]): readonly CommittedTurnContext[] => {
  type Turn = { readonly context: TurnContextSnapshot; readonly runId: string; readonly summaryIds: MessageId[] };
  const byAnchor = new Map<MessageId, Turn>();
  const known = new Set<string>();
  const copied = new Set<string>();
  const copiedKey = (runId: string, messageId: string): string => JSON.stringify([runId, messageId]);
  const saidAgain = (runId: string, message: ProviderMessage): boolean =>
    (copied.has(copiedKey(runId, message.id)) && isPersonsMessage(message)) ||
    (known.has(message.id) && isAbandonedTurn(message));
  for (const event of events) {
    switch (event.type) {
      case 'message.appended': {
        if (saidAgain(event.runId, event.message)) {
          break;
        }
        known.add(event.message.id);
        if (isAbandonedTurn(event.message)) {
          copied.add(copiedKey(event.runId, event.message.id));
        }
        break;
      }
      case 'turn.history-projection-committed': {
        if (saidAgain(event.runId, event.message)) {
          break;
        }
        known.add(event.message.id);
        byAnchor.set(event.message.id, { context: event.context, runId: event.runId, summaryIds: [] });
        break;
      }
      case 'history.compacted': {
        for (const turn of byAnchor.values()) {
          if (turn.runId === event.runId) {
            turn.summaryIds.push(event.summary.id);
          }
        }
        break;
      }
      default:
    }
  }
  return [...byAnchor].map(([anchorId, turn]) => ({
    anchorId,
    context: turn.context,
    summaryIds: turn.summaryIds,
  }));
};

/**
 * The chat's last committed turn context: the one the next turn pins its skills catalog to.
 *
 * @param events - The chat's rows in the history's order.
 * @returns The context, or `undefined` before the chat's first commit.
 * @internal
 */
export const lastCommittedTurnContext = (events: readonly AgentLogEvent[]): TurnContextSnapshot | undefined => {
  const row = events.findLast((event) => event.type === 'turn.history-projection-committed');
  return row?.type === 'turn.history-projection-committed' ? row.context : undefined;
};

/**
 * The newest skills note the request history carries: the catalog an earlier turn's context told the model, which the
 * next turn's note is compared against.
 *
 * @param messages - The request messages, with each committed turn's context attached.
 * @returns The note's text, or `undefined` when the pinned block is the catalog the history tells.
 * @internal
 */
export const carriedSkillsNote = (messages: readonly ProviderMessage[]): string | undefined => {
  const note = messages.findLast((message) => message.id === skillsUpdateMessageId);
  return typeof note?.content === 'string' ? note.content : undefined;
};

/**
 * The newest state note the request history carries: what an earlier turn's context told the model about the chat's
 * mode, testing and tool mask, which the next turn's note is compared against.
 *
 * @param messages - The request messages, with each committed turn's context attached.
 * @returns The note's text, or `undefined` when the history tells the model nothing but the defaults.
 * @internal
 */
export const carriedStateNote = (messages: readonly ProviderMessage[]): string | undefined => {
  const note = messages.findLast((message) => isChatStateMessage(message));
  return typeof note?.content === 'string' ? note.content : undefined;
};

/** The bytes of a context that reach a provider: role and content, never ids or metadata. */
const contextKey = (messages: readonly UserProviderMessage[]): string =>
  JSON.stringify(messages.map(({ role, content }) => ({ role, content })));

/**
 * An approval answer the host tells a new run before its user message (`prepareStart`): the turn's context goes
 * before it, so the context opens the turn and the answer sits between the context and the message.
 */
const opensTurn = (message: ProviderMessage): boolean =>
  message.role === 'user' &&
  message.metadata?.tauInternal?.['kind'] === 'approval-answer' &&
  message.metadata.tauInternal['opensTurn'] === true;

/**
 * Attach each committed turn's context to the history, immediately before that turn's user message (I2).
 *
 * The context is frozen: it is the one the turn's commit row recorded, placed where that turn's own requests placed
 * it, so every later request reproduces the earlier request's bytes through its last message (I1). A context whose
 * bytes equal the last one emitted is skipped, which bounds growth and says nothing stale: the newest snapshot sits
 * next to the newest message, and an unchanged one still describes the project. A turn committed after a compaction
 * summary rides with its post-compaction context (RA-S10). A turn whose user message compaction evicted rides right
 * after the last summary its own run recorded that the history still holds, where that run's requests placed it; a
 * turn whose message a later run's compaction evicted is summarised, and keeps no context.
 *
 * @param history - The durable history, as the request carries it.
 * @param turns - The chat's committed turns.
 * @returns The request messages.
 * @internal
 */
export const attachTurnContexts = (
  history: readonly ProviderMessage[],
  turns: readonly CommittedTurnContext[],
): ProviderMessage[] => {
  const present = new Set(history.map((message) => message.id));
  const byAnchor = new Map<string, TurnContextSnapshot>();
  const bySummary = new Map<string, TurnContextSnapshot>();
  for (const turn of turns) {
    if (present.has(turn.anchorId)) {
      byAnchor.set(turn.anchorId, turn.context);
      continue;
    }
    const summaryId = turn.summaryIds.findLast((id) => present.has(id));
    if (summaryId !== undefined) {
      bySummary.set(summaryId, turn.context);
    }
  }
  const out: ProviderMessage[] = [];
  let lastEmitted: string | undefined;
  let summarySeen = false;
  const emit = (context: TurnContextSnapshot, at: number): void => {
    const block = summarySeen ? context.postCompactionMessages : context.initialMessages;
    if (block.length === 0) {
      return;
    }
    const key = contextKey(block);
    if (key === lastEmitted) {
      return;
    }
    lastEmitted = key;
    out.splice(at, 0, ...block);
  };
  for (const message of history) {
    if (isCompactionSummaryRow(message)) {
      summarySeen = true;
      out.push(message);
      const evictedTurn = bySummary.get(message.id);
      if (evictedTurn !== undefined) {
        emit(evictedTurn, out.length);
      }
      continue;
    }
    const context = message.role === 'user' ? byAnchor.get(message.id) : undefined;
    if (context !== undefined) {
      let head = out.length;
      while (head > 0 && opensTurn(out[head - 1]!)) {
        head--;
      }
      emit(context, head);
    }
    out.push(message);
  }
  return out;
};

const hostTools = (context: Context): HostToolDefinition[] =>
  getCurrentTools(normalizeContext(context).messages).map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters as JsonObject,
  }));

const createPartial = (model: Model<Api>): AssistantMessage => ({
  role: 'assistant',
  content: [],
  api: model.api,
  provider: model.provider,
  model: model.id,
  usage: zeroUsage,
  stopReason: 'stop',
  timestamp: Date.now(),
});

type CreateTransportStreamOptions = {
  readonly transport: ModelTransport;
  /** The chat every request from this stream belongs to, for spend attribution. */
  readonly chatId?: ChatId | undefined;
  readonly providerKind?: ModelProviderKind | undefined;
  readonly reasoning?: ModelReasoningConfig | undefined;
  readonly identities: MessageIdentities;
  readonly toolInputIds: Map<string, MessageId>;
  readonly createId: () => string;
  /** The side table for the messages this request carries (D15). */
  readonly documents?: (() => ReadonlyMap<string, MaterializedDocument>) | undefined;
  /** This run's committed context: its system prompt, blocks and model row. */
  readonly committedContext?: (() => TurnContextSnapshot | undefined) | undefined;
  /** The chat's committed turns (I2): each context rides before its user message, frozen (I1). */
  readonly committedTurns?: (() => Promise<readonly CommittedTurnContext[]>) | undefined;
  readonly systemPromptBlocks?: (() => TurnContextSnapshot['systemPromptBlocks']) | undefined;
  readonly onLiveDelta?: ((event: AgentLiveEventPayload) => void) | undefined;
  readonly prestartTool?:
    // eslint-disable-next-line max-params -- The hook mirrors Pi's streamed tool-call lifecycle.
    | ((
        toolCall: ToolCall,
        contentIndex: number,
        messageId: MessageId,
        partial: AssistantMessage,
        signal: AbortSignal,
      ) => Promise<void>)
    | undefined;
  readonly prepareInvocation?:
    | ((purpose: 'generation' | 'compaction', modelId: ModelRouteId, signal: AbortSignal) => Promise<ModelAttemptId>)
    | undefined;
  readonly bindInvocation?:
    | ((attemptId: ModelAttemptId, metadata: ProviderMessageMetadata) => Promise<void>)
    | undefined;
  /**
   * The attempt id for a call no funded transport prepares (Q13): `${runId}:${attempt}:${n}`, so the API files it under
   * the run's trace (LI2, LI3) as it does a funded call's; `n` is random, so no two calls share an id. Absent, the
   * call takes `createId`.
   */
  readonly runAttemptId?: (() => Promise<ModelAttemptId>) | undefined;
  readonly invocationPurpose?: 'generation' | 'compaction' | undefined;
  /** The next generation step's turn labels (`x-tau-turn-step`, `x-tau-turn-gap`); asked once per generation call. */
  readonly turnLabels?: (() => Promise<GatewayTurnLabels>) | undefined;
  /** The kernel the run targets (`x-tau-kernel`, LW17), asked once per call; absent when the turn names none. */
  readonly kernel?: (() => string | undefined) | undefined;
  /** E9: the longest silence between transport events before the call fails `MODEL_STREAM_STALLED`. */
  readonly stallBound?: StreamStallBound | undefined;
  /** WP-10 step B: resolves once every row written so far is durable; the request is sent only after it. */
  readonly durable?: (() => Promise<void>) | undefined;
};

/** The timers a stall bound runs on: an actor's clock, so the incarnation's (or a `StepClock`) fits. @public */
export type HostClock = NonNullable<ActorOptions<AnyActorLogic>['clock']>;

/** The model-stream stall bound (E9) and the clock it runs on: the incarnation's, so a test steps it. @public */
export type StreamStallBound = Readonly<{ clock: HostClock; milliseconds: number }>;

/** Settles when `value` does, never rejecting. */
const settleQuietly = async (value: unknown): Promise<void> => {
  try {
    await value;
  } catch {
    /* Dropped by design: the caller already moved on. */
  }
};

type StallWatch<T> = Readonly<{
  iterator: AsyncIterator<T>;
  bound: StreamStallBound;
  onStall: () => void;
  /** A frozen process is forgiven once per stream (RV7-F1). */
  rearm: { used: boolean };
}>;

/** One event of a stall-bounded stream, or `MODEL_STREAM_STALLED` after a silence of the bound. */
const nextWithin = async <T>(watch: StallWatch<T>): Promise<IteratorResult<T>> => {
  const { iterator, bound, onStall, rearm } = watch;
  const { clock, milliseconds } = bound;
  const now = (): number => clock.now?.() ?? Date.now();
  const pending = iterator.next();
  /* A stalled call's late answer is dropped, not reported unhandled. */
  void settleQuietly(pending);
  let stallTimer: unknown;
  const stalled = new Promise<never>((_resolve, reject) => {
    const arm = (): void => {
      const due = now() + milliseconds;
      stallTimer = clock.setTimeout(() => {
        if (!rearm.used && now() - due >= milliseconds) {
          rearm.used = true;
          arm();
          return;
        }
        onStall();
        void settleQuietly(iterator.return?.());
        reject(
          Object.assign(new Error(`The model sent nothing for ${String(milliseconds / 1000)} s; resume the turn.`), {
            code: 'MODEL_STREAM_STALLED',
          }),
        );
      }, milliseconds);
    };
    arm();
  });
  try {
    return await Promise.race([pending, stalled]);
  } finally {
    clock.clearTimeout(stallTimer);
  }
};

/**
 * The waits between lookups of an attempt the gateway is still settling, about 15 s in all. Past them a run ends,
 * unless the gateway stated when it settles the attempt ({@link settlementPollCap}).
 */
const pendingAttemptWaits = [250, 500, 1000, 2000, 4000, 8000] as const;

/**
 * W2 (D2): past {@link pendingAttemptWaits}, an attempt whose last stated `settlesBy` is still ahead is asked about
 * again at this capped backoff until that instant. The bound is the gateway's statement, never this constant.
 */
const settlementPollCap = 8000;

/**
 * Read the `settlesBy` a pending answer states.
 *
 * @param resolution - The gateway's answer.
 * @returns Epoch milliseconds, or `undefined` when the answer is not pending or states no readable instant.
 */
const settlementInstant = (resolution: InvocationResolution): number | undefined => {
  if (resolution.status !== 'pending' || resolution.settlesBy === undefined) {
    return undefined;
  }
  const instant = Date.parse(resolution.settlesBy);
  return Number.isNaN(instant) ? undefined : instant;
};

/** Resolve after `milliseconds` on the clock, or reject with the signal's reason once it aborts. */
const waitOn = async (clock: HostClock, milliseconds: number, signal: AbortSignal): Promise<void> => {
  signal.throwIfAborted();
  let waitTimer: unknown;
  await new Promise<void>((resolve, reject) => {
    const abort = (): void => {
      clock.clearTimeout(waitTimer);
      reject(signal.reason instanceof Error ? signal.reason : new DOMException('The wait was aborted.', 'AbortError'));
    };
    waitTimer = clock.setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', abort, { once: true });
  });
};

/**
 * Ask about one earlier attempt until it settles, within {@link pendingAttemptWaits} (EQ1: Tau waits by itself), then,
 * while the gateway's last stated `settlesBy` is ahead, every {@link settlementPollCap} until that instant (W2, I3). An
 * answer without `settlesBy` (an older gateway) ends after the short waits, as before. A stopped run's call is still
 * settling at the gateway when the next message starts or the run resumes at once (StopSettlement); a run's first
 * step, its lost-reply retry and a Resume all wait here.
 *
 * `settlesBy` is a wall-clock instant, read against `Date.now()` at the first lookup; the time since is counted on the
 * clock: its `now` when it has one, and never less than the waits it has run, so a stepped or instant clock moves the
 * bound with its timers.
 *
 * @param input - The funded transport that asks the gateway, the earlier attempt, the clock the waits run on, and the
 *   signal that aborts the waits and the lookups.
 * @returns The last answer: `pending` or `unavailable` once the waits are spent and `settlesBy` is not ahead.
 */
export const settledInvocation = async ({
  funding,
  attemptId,
  clock,
  signal,
}: Readonly<{
  funding: Extract<InvocationFunding, { type: 'funded' }>;
  attemptId: ModelAttemptId;
  clock: HostClock;
  signal: AbortSignal;
}>): Promise<InvocationResolution> => {
  const clockNow = (): number => clock.now?.() ?? Date.now();
  const startedAt = Date.now();
  const started = clockNow();
  let waited = 0;
  const elapsed = (): number => Math.max(clockNow() - started, waited);
  const lookUp = async (): Promise<InvocationResolution> => funding.resolveInvocation({ attemptId, signal });
  /* The gateway's latest statement, as time since the first lookup; an `unavailable` answer does not withdraw it. */
  const boundAfter = (answer: InvocationResolution, previous: number | undefined): number | undefined => {
    const settlesBy = settlementInstant(answer);
    return settlesBy === undefined ? previous : settlesBy - startedAt;
  };
  const wait = async (milliseconds: number): Promise<void> => {
    await waitOn(clock, milliseconds, signal);
    waited += milliseconds;
  };
  const unsettled = (answer: InvocationResolution): boolean =>
    answer.status === 'pending' || answer.status === 'unavailable';
  let resolution = await lookUp();
  let bound = boundAfter(resolution, undefined);
  for (const shortWait of pendingAttemptWaits) {
    if (!unsettled(resolution)) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- each lookup follows the previous answer's wait.
    await wait(shortWait);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    resolution = await lookUp();
    bound = boundAfter(resolution, bound);
  }
  while (unsettled(resolution) && bound !== undefined && elapsed() < bound) {
    // oxlint-disable-next-line no-await-in-loop -- each lookup follows the previous answer's wait.
    await wait(Math.min(settlementPollCap, bound - elapsed()));
    // oxlint-disable-next-line no-await-in-loop -- as above.
    resolution = await lookUp();
    bound = boundAfter(resolution, bound);
  }
  return resolution;
};

/**
 * Bound the silence between a stream's events (E9, L4 D-105). A firing late by a whole bound means the process was
 * frozen, not the stream silent: it re-arms once (W4 T9, RV7-F1).
 *
 * @param events - The transport's events.
 * @param bound - The bound and its clock.
 * @param onStall - Aborts the transport's request before the stream fails.
 * @returns The events, failing `MODEL_STREAM_STALLED` after a silence of the bound.
 */
const stallBounded = <T>(events: AsyncIterable<T>, bound: StreamStallBound, onStall: () => void): AsyncIterable<T> => ({
  async *[Symbol.asyncIterator]() {
    const watch: StallWatch<T> = { iterator: events[Symbol.asyncIterator](), bound, onStall, rearm: { used: false } };
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- each event is bounded on its own.
      const next = await nextWithin(watch);
      if (next.done === true) {
        return;
      }
      yield next.value;
    }
  },
});

/** Whether Tau's gateway ledger funds this provider's calls on this transport. */
/**
 * D1, I1: a transport with a `deployment` is a root whose billing mode is chosen per run; only its run's
 * `deployment.forRun` transport makes calls. Refused before anything is prepared, so no prepared row is left behind.
 *
 * @param transport - The session's transport.
 */
const refuseRootTransport = (transport: ModelTransport): void => {
  if (transport.deployment !== undefined) {
    throw Object.assign(
      new Error('This model call was made on a transport whose billing mode no run has chosen; no call was made.'),
      { code: 'DEPLOYMENT_UNKNOWN' satisfies RefusalCode },
    );
  }
};

const isFunded = (transport: ModelTransport, providerKind: ModelProviderKind | undefined): boolean =>
  transport.funding.type === 'funded' && transport.funding.usesBillingAttempt(providerKind);

/**
 * The row that records one resolved attempt (W11 GI-R4): the charge of a terminal answer, or a void.
 *
 * @param attemptId - The resolved attempt.
 * @param resolution - The gateway's terminal or voided answer.
 * @returns The `model.invocation-settled` body.
 */
export const settledRowOf = (
  attemptId: ModelAttemptId,
  resolution: Extract<InvocationResolution, Readonly<{ status: 'terminal' | 'voided' }>>,
): SessionLogEvent =>
  resolution.status === 'voided'
    ? { type: 'model.invocation-settled', attemptId, outcome: 'voided' }
    : {
        type: 'model.invocation-settled',
        attemptId,
        outcome: resolution.outcome,
        operationId: resolution.operationId,
        chargedCreditAtoms: resolution.chargedCreditAtoms,
      };

/**
 * The account that funds a transport's calls (RV5-F2). A lookup that fails is coded `UNAUTHENTICATED`: the page asks
 * the person to sign in again, then resume.
 *
 * @param funding - The funded transport's facet.
 * @returns The funding principal, or `undefined` when it is unknown (a stamped attempt is then refused).
 */
export const fundingPrincipal = async (
  funding: Extract<InvocationFunding, Readonly<{ type: 'funded' }>>,
): Promise<string | undefined> => {
  try {
    return await funding.principal();
  } catch (error) {
    throw Object.assign(
      new Error('Tau could not tell which account funds model requests; sign in again, then resume.', {
        cause: error,
      }),
      { code: 'UNAUTHENTICATED' satisfies RefusalCode },
    );
  }
};

/** The run's current attempt, from its last stamped lifecycle row (W3); 1 before any. */
const attemptOf = (events: readonly AgentLogEvent[], runId: string): number => {
  const last = events.findLast((event) => event.runId === runId && event.type === 'run.lifecycle');
  return last?.type === 'run.lifecycle' && typeof last.attempt === 'number' ? last.attempt : 1;
};

/** A random decimal position for an unprepared call's attempt id (Q13): 53 bits, so ids do not collide. */
const randomPosition = (): string => {
  const [high = 0, low = 0] = crypto.getRandomValues(new Uint32Array(2));
  return String((high % 2 ** 21) * 2 ** 32 + low);
};

/** Adapt the W3 model transport into pi's provider event protocol. @public */
export const createTransportStreamFunction =
  (options: CreateTransportStreamOptions): StreamFn =>
  (model, context, streamOptions) => {
    const output = createAssistantMessageEventStream();
    const signal = streamOptions?.signal ?? new AbortController().signal;
    const messageId = messageIdSchema.parse(options.createId());
    const pump = async (): Promise<void> => {
      let partial = createPartial(model);
      let legacyActive: { readonly kind: 'text' | 'thinking'; readonly index: number } | undefined;
      let terminalReason: StopReason | undefined;
      let transportMetadata: ProviderMessageMetadata | undefined;
      let invocationMetadata: ProviderMessageMetadata | undefined;
      /*
       * WP-10 step A item 3: the attempt's `model.invocation-bound` row, queued in order when the gateway answers and
       * awaited before the attempt's message settles, not before the body's first read. The ledger needs only prepared
       * before bound (`chat-ledger.ts`, `reducer.ts`); a crash before it lands leaves a prepared attempt, which the next
       * generation step resolves by its deterministic key, as it resolves any attempt whose reply was lost.
       */
      let bound: Promise<Error | undefined> | undefined;
      let usageSettled = false;
      const reasoningTimings = new Map<number, { startedAtMs: number; endedAt?: number }>();
      output.push({ type: 'start', partial });

      const startReasoning = (contentIndex: number): number => {
        const startedAtMs = reasoningTimings.get(contentIndex)?.startedAtMs ?? Date.now();
        reasoningTimings.set(contentIndex, { startedAtMs });
        return startedAtMs;
      };

      const endReasoning = (contentIndex: number): number => {
        const timing = reasoningTimings.get(contentIndex) ?? { startedAtMs: Date.now() };
        const endedAt = Date.now();
        reasoningTimings.set(contentIndex, { ...timing, endedAt });
        return endedAt;
      };

      const metadataFor = (reason: StopReason): ProviderMessageMetadata | undefined => {
        const timings = [...reasoningTimings].map(([contentIndex, timing]) => ({
          contentIndex,
          startedAtMs: timing.startedAtMs,
          ...(timing.endedAt === undefined ? {} : { endedAtMs: timing.endedAt }),
        }));
        const metadata: ProviderMessageMetadata = {
          ...transportMetadata,
          ...(timings.length === 0 ? {} : { reasoningTimings: timings }),
          ...(reason === 'aborted' && !usageSettled
            ? { usageUnsettled: { type: 'tau.usage-unsettled', reason: 'aborted' } }
            : {}),
        };
        return Object.keys(metadata).length === 0 ? undefined : metadata;
      };

      const updateBlock = (index: number, block: AssistantMessage['content'][number]): void => {
        const content = [...partial.content];
        content[index] = block;
        partial = { ...partial, content };
      };

      const closeLegacyActive = (): void => {
        if (!legacyActive) {
          return;
        }
        const block = partial.content[legacyActive.index];
        if (legacyActive.kind === 'text' && block?.type === 'text') {
          options.onLiveDelta?.({
            type: 'text-end',
            messageId,
            contentIndex: legacyActive.index,
            content: block.text,
          });
          output.push({
            type: 'text_end',
            contentIndex: legacyActive.index,
            content: block.text,
            partial,
          });
        } else if (legacyActive.kind === 'thinking' && block?.type === 'thinking') {
          const timestamp = endReasoning(legacyActive.index);
          options.onLiveDelta?.({
            type: 'thinking-end',
            messageId,
            contentIndex: legacyActive.index,
            content: block.thinking,
            timestamp,
          });
          output.push({
            type: 'thinking_end',
            contentIndex: legacyActive.index,
            content: block.thinking,
            partial,
          });
        }
        legacyActive = undefined;
      };

      const assertBeforeTerminal = (eventType: ModelStreamEvent['type']): void => {
        if (terminalReason !== undefined) {
          throw new Error(`Model transport emitted ${eventType} after a completed event.`);
        }
      };

      try {
        /* An aborted run sends nothing more: pi's loop can ask again after a revoked tool answers (D13). */
        signal.throwIfAborted();
        refuseRootTransport(options.transport);
        const invocationPurpose = options.invocationPurpose ?? 'generation';
        const funded = isFunded(options.transport, options.providerKind);
        const attemptId =
          funded && options.prepareInvocation
            ? await options.prepareInvocation(invocationPurpose, modelRouteIdSchema.parse(model.id), signal)
            : ((await options.runAttemptId?.()) ?? modelAttemptIdSchema.parse(options.createId()));
        signal.throwIfAborted();
        const committedContext = options.committedContext?.();
        const committedTurns = (await options.committedTurns?.()) ?? [];
        const turn = invocationPurpose === 'generation' ? await options.turnLabels?.() : undefined;
        const kernel = options.kernel?.();
        signal.throwIfAborted();
        const documents = options.documents?.();
        /* WP-10 step B, the dispatch barrier: the prepared row, and every row before it, is durable before the request
         * leaves (ChatRunSlot.tla `dispatch`; without it a crash can lose a sent attempt's record). */
        await options.durable?.();
        signal.throwIfAborted();
        /* The transport's own signal: pi's abort reaches it, and so does the stall bound's. */
        const request = new AbortController();
        const forward = (): void => {
          request.abort(signal.reason);
        };
        signal.addEventListener('abort', forward, { once: true });
        const streamed = options.transport.stream({
          attemptId,
          ...(options.chatId === undefined ? {} : { chatId: options.chatId }),
          invocationPurpose,
          ...(turn === undefined ? {} : { turn }),
          ...(kernel === undefined ? {} : { kernel }),
          ...(funded
            ? {
                onInvocationBound: async (binding: ModelInvocationBinding) => {
                  invocationMetadata = {
                    tauInternal: { kind: 'billing-invocation', attemptId, operationId: binding.operationId },
                  };
                  /* Its failure is read below, after the stream, so it never goes unhandled meanwhile. */
                  bound = failureOf(options.bindInvocation?.(attemptId, invocationMetadata));
                },
              }
            : {}),
          modelId: modelRouteIdSchema.parse(model.id),
          modelCost: model.cost,
          providerKind: options.providerKind,
          reasoning: committedContext?.model?.reasoning ?? options.reasoning,
          maxTokens: requestedMaxTokens(
            model.maxTokens,
            streamOptions?.maxTokens,
            committedContext?.model?.reasoning ?? options.reasoning,
          ),
          contextWindow: model.contextWindow,
          systemPrompt: committedContext?.systemPrompt ?? getCurrentSystemPrompt(normalizeContext(context).messages),
          systemPromptBlocks: committedContext?.systemPromptBlocks ?? options.systemPromptBlocks?.(),
          /* I2: per-turn context never sits before history; each turn's rides before its own message. */
          messages: attachTurnContexts(providerHistory(context.messages as AgentMessage[], options), committedTurns),
          // A copy: the session's table grows with later turns while a transport may still hold this one.
          ...(documents === undefined || documents.size === 0 ? {} : { documents: new Map(documents) }),
          tools: hostTools(context),
          signal: request.signal,
        });
        const events =
          options.stallBound === undefined
            ? streamed
            : stallBounded(streamed, options.stallBound, () => {
                request.abort();
              });
        for await (const event of events) {
          assertBeforeTerminal(event.type);
          if (event.type === 'message-metadata') {
            transportMetadata = { ...transportMetadata, ...event.metadata };
            continue;
          }
          if (event.type === 'text-start') {
            updateBlock(event.contentIndex, { type: 'text', text: '' });
            options.onLiveDelta?.({
              type: 'text-start',
              messageId,
              contentIndex: event.contentIndex,
            });
            output.push({ type: 'text_start', contentIndex: event.contentIndex, partial });
            continue;
          }
          if (event.type === 'text-delta') {
            let index = event.contentIndex;
            if (index === undefined) {
              if (legacyActive?.kind === 'text') {
                index = legacyActive.index;
              } else {
                closeLegacyActive();
                index = partial.content.length;
                legacyActive = { kind: 'text', index };
              }
            }
            if (partial.content[index]?.type !== 'text') {
              updateBlock(index, { type: 'text', text: '' });
              options.onLiveDelta?.({ type: 'text-start', messageId, contentIndex: index });
              output.push({ type: 'text_start', contentIndex: index, partial });
            }
            const block = partial.content[index];
            if (block?.type === 'text') {
              updateBlock(index, {
                ...block,
                text: block.text + event.text,
              });
              options.onLiveDelta?.({
                type: 'text-delta',
                messageId,
                contentIndex: index,
                delta: event.text,
              });
              output.push({
                type: 'text_delta',
                contentIndex: index,
                delta: event.text,
                partial,
              });
            }
            continue;
          }
          if (event.type === 'text-end') {
            const block = partial.content[event.contentIndex];
            if (block?.type !== 'text') {
              throw new Error(`Model transport ended missing text block ${event.contentIndex}.`);
            }
            updateBlock(event.contentIndex, { ...block, text: event.content });
            options.onLiveDelta?.({
              type: 'text-end',
              messageId,
              contentIndex: event.contentIndex,
              content: event.content,
            });
            output.push({
              type: 'text_end',
              contentIndex: event.contentIndex,
              content: event.content,
              partial,
            });
            continue;
          }
          if (event.type === 'thinking-start') {
            updateBlock(event.contentIndex, { type: 'thinking', thinking: '' });
            const timestamp = startReasoning(event.contentIndex);
            options.onLiveDelta?.({
              type: 'thinking-start',
              messageId,
              contentIndex: event.contentIndex,
              timestamp,
            });
            output.push({ type: 'thinking_start', contentIndex: event.contentIndex, partial });
            continue;
          }
          if (event.type === 'thinking-delta') {
            let index = event.contentIndex;
            if (index === undefined) {
              if (legacyActive?.kind === 'thinking') {
                index = legacyActive.index;
              } else {
                closeLegacyActive();
                index = partial.content.length;
                legacyActive = { kind: 'thinking', index };
              }
            }
            if (partial.content[index]?.type !== 'thinking') {
              updateBlock(index, {
                type: 'thinking',
                thinking: '',
              });
              const timestamp = startReasoning(index);
              options.onLiveDelta?.({ type: 'thinking-start', messageId, contentIndex: index, timestamp });
              output.push({
                type: 'thinking_start',
                contentIndex: index,
                partial,
              });
            }
            const block = partial.content[index];
            if (block?.type === 'thinking') {
              updateBlock(index, {
                ...block,
                thinking: block.thinking + event.text,
              });
              options.onLiveDelta?.({
                type: 'thinking-delta',
                messageId,
                contentIndex: index,
                delta: event.text,
              });
              output.push({
                type: 'thinking_delta',
                contentIndex: index,
                delta: event.text,
                partial,
              });
            }
            continue;
          }
          if (event.type === 'thinking-end') {
            const block = partial.content[event.contentIndex];
            if (block?.type !== 'thinking') {
              throw new Error(`Model transport ended missing thinking block ${event.contentIndex}.`);
            }
            updateBlock(event.contentIndex, { ...block, thinking: event.content });
            const timestamp = endReasoning(event.contentIndex);
            options.onLiveDelta?.({
              type: 'thinking-end',
              messageId,
              contentIndex: event.contentIndex,
              content: event.content,
              timestamp,
            });
            output.push({
              type: 'thinking_end',
              contentIndex: event.contentIndex,
              content: event.content,
              partial,
            });
            continue;
          }
          if (event.type === 'thinking-signature') {
            const block = partial.content[event.contentIndex];
            if (block?.type !== 'thinking') {
              throw new Error(`Model transport signed missing thinking block ${event.contentIndex}.`);
            }
            updateBlock(event.contentIndex, { ...block, thinkingSignature: event.signature });
            output.push({
              type: 'thinking_delta',
              contentIndex: event.contentIndex,
              delta: '',
              partial,
            });
            continue;
          }
          if (event.type === 'tool-input-start' || event.type === 'tool-input-delta') {
            const contentIndex = event.contentIndex ?? partial.content.length;
            let block = partial.content[contentIndex];
            if (block?.type !== 'toolCall') {
              block = {
                type: 'toolCall',
                id: event.toolCallId,
                name: event.toolName,
                arguments: {},
              };
              updateBlock(contentIndex, block);
              options.onLiveDelta?.({
                type: 'tool-input-start',
                messageId,
                contentIndex,
                toolCallId: event.toolCallId,
                toolName: event.toolName,
              });
              output.push({ type: 'toolcall_start', contentIndex, partial });
            }
            if (event.type === 'tool-input-delta') {
              options.onLiveDelta?.({
                type: 'tool-input-delta',
                messageId,
                contentIndex,
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                delta: event.delta,
              });
              output.push({
                type: 'toolcall_delta',
                contentIndex,
                delta: event.delta,
                partial,
              });
            }
            continue;
          }
          if (event.type === 'tool-input') {
            closeLegacyActive();
            const existingIndex = partial.content.findIndex(
              (block) => block.type === 'toolCall' && block.id === event.toolCallId,
            );
            const contentIndex = event.contentIndex ?? (existingIndex === -1 ? partial.content.length : existingIndex);
            const existing = partial.content[contentIndex];
            const toolCall: ToolCall = {
              type: 'toolCall',
              id: event.toolCallId,
              name: event.toolName,
              arguments: toJsonValue(event.input) as ToolCall['arguments'],
              ...(event.thoughtSignature === undefined ? {} : { thoughtSignature: event.thoughtSignature }),
            };
            if (existing?.type !== 'toolCall') {
              updateBlock(contentIndex, { ...toolCall, arguments: {} });
              options.onLiveDelta?.({
                type: 'tool-input-start',
                messageId,
                contentIndex,
                toolCallId: event.toolCallId,
                toolName: event.toolName,
              });
              output.push({ type: 'toolcall_start', contentIndex, partial });
              const delta = JSON.stringify(event.input);
              options.onLiveDelta?.({
                type: 'tool-input-delta',
                messageId,
                contentIndex,
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                delta,
              });
              output.push({ type: 'toolcall_delta', contentIndex, delta, partial });
            }
            updateBlock(contentIndex, toolCall);
            options.onLiveDelta?.({
              type: 'tool-input-end',
              messageId,
              contentIndex,
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              input: event.input,
            });
            await options.prestartTool?.(toolCall, contentIndex, messageId, partial, signal);
            output.push({
              type: 'toolcall_end',
              contentIndex,
              toolCall,
              partial,
            });
            continue;
          }
          if (event.type === 'usage') {
            partial = { ...partial, usage: event.usage };
            usageSettled = true;
            continue;
          }
          closeLegacyActive();
          terminalReason = event.stopReason;
        }
        const unbound = await bound;
        if (unbound !== undefined) {
          throw unbound;
        }
        if (terminalReason === undefined) {
          throw new Error('Model transport ended without a completed event.');
        }
        if (terminalReason === 'pending') {
          throw new Error('Model transport cannot complete with a pending stop reason.');
        }
        const stopReason = terminalReason;
        partial = {
          ...partial,
          stopReason,
          diagnostics: [
            ...(partial.diagnostics ?? []),
            createLiveMessageIdentityDiagnostic(messageId, partial.timestamp),
          ],
          ...(stopReason === 'error' || stopReason === 'aborted'
            ? { errorMessage: `Model transport stopped with ${stopReason}.` }
            : {}),
        };
        if (invocationMetadata) {
          transportMetadata = { ...transportMetadata, ...invocationMetadata };
        }
        const durableMetadata = metadataFor(stopReason);
        if (durableMetadata) {
          partial = {
            ...partial,
            diagnostics: [
              ...(partial.diagnostics ?? []),
              createProviderMetadataDiagnostic(durableMetadata, partial.timestamp),
            ],
          };
          options.identities.set(partial, messageId, durableMetadata);
        }
        if (stopReason === 'error' || stopReason === 'aborted') {
          output.push({ type: 'error', reason: stopReason, error: partial });
        } else {
          output.push({ type: 'done', reason: stopReason, message: partial });
        }
      } catch (error) {
        if (invocationMetadata) {
          transportMetadata = { ...transportMetadata, ...invocationMetadata };
        }
        /* The bound row lands before the failed attempt's message does; the stream's own failure is the one told. */
        await bound;
        closeLegacyActive();
        const reason = signal.aborted ? 'aborted' : 'error';
        const diagnostic = createTransportFailureDiagnostic(error, Date.now());
        const failure: AssistantMessage = {
          ...partial,
          stopReason: reason,
          errorMessage: error instanceof Error ? error.message : String(error),
          diagnostics: [
            ...(partial.diagnostics ?? []),
            createLiveMessageIdentityDiagnostic(messageId, partial.timestamp),
            ...(diagnostic ? [diagnostic] : []),
          ],
        };
        const durableMetadata = metadataFor(reason);
        if (durableMetadata) {
          failure.diagnostics = [
            ...(failure.diagnostics ?? []),
            createProviderMetadataDiagnostic(durableMetadata, failure.timestamp),
          ];
          options.identities.set(failure, messageId, durableMetadata);
        }
        output.push({ type: 'error', reason, error: failure });
      }
    };
    void pump();
    return output;
  };

/**
 * What a pending write failed with, if it failed, as a promise that never rejects.
 *
 * @param pending - The write.
 * @returns Its failure, or `undefined` once it landed.
 */
const failureOf = async (pending: Promise<void> | undefined): Promise<Error | undefined> => {
  try {
    await pending;
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
};

const asMiddleware =
  (wrap: (base: StreamFn) => StreamFn): ModelCallMiddleware =>
  async (request, next) =>
    wrap(async (model, context, streamOptions) => next({ model, context, options: streamOptions }))(
      request.model,
      normalizeContext(request.context),
      request.options,
    );

const compactionModelsWithTransport = (options: {
  readonly transport: ModelTransport;
  /** The chat whose history this compaction summarises. */
  readonly chatId?: ChatId | undefined;
  readonly providerKind?: ModelProviderKind | undefined;
  readonly reasoning?: ModelReasoningConfig | undefined;
  readonly identities: MessageIdentities;
  readonly toolInputIds: Map<string, MessageId>;
  readonly createId: () => string;
  readonly prepareInvocation?: CreateTransportStreamOptions['prepareInvocation'];
  readonly runAttemptId?: CreateTransportStreamOptions['runAttemptId'];
  readonly bindInvocation?: CreateTransportStreamOptions['bindInvocation'];
  readonly kernel?: CreateTransportStreamOptions['kernel'];
  readonly durable?: CreateTransportStreamOptions['durable'];
  /** The session's side table, so a summarised document keeps its name (P32). */
  readonly documents: () => ReadonlyMap<string, MaterializedDocument>;
}): Models => {
  const models: Pick<Models, 'completeSimple'> = {
    completeSimple: async (model, context, streamOptions): Promise<AssistantMessage> => {
      let summary = '';
      let usage = zeroUsage;
      let stopReason: StopReason | undefined;
      const signal = streamOptions?.signal ?? new AbortController().signal;
      try {
        refuseRootTransport(options.transport);
        const funded = isFunded(options.transport, options.providerKind);
        const attemptId =
          funded && options.prepareInvocation
            ? await options.prepareInvocation('compaction', modelRouteIdSchema.parse(model.id), signal)
            : ((await options.runAttemptId?.()) ?? modelAttemptIdSchema.parse(options.createId()));
        signal.throwIfAborted();
        const documents = options.documents();
        const kernel = options.kernel?.();
        /* The dispatch barrier, as for a generation call. */
        await options.durable?.();
        signal.throwIfAborted();
        const stream = options.transport.stream({
          attemptId,
          ...(options.chatId === undefined ? {} : { chatId: options.chatId }),
          invocationPurpose: 'compaction',
          ...(kernel === undefined ? {} : { kernel }),
          ...(documents.size === 0 ? {} : { documents: new Map(documents) }),
          ...(funded
            ? {
                onInvocationBound: async (binding: ModelInvocationBinding) =>
                  options.bindInvocation?.(attemptId, {
                    tauInternal: { kind: 'billing-invocation', attemptId, operationId: binding.operationId },
                  }),
              }
            : {}),
          modelId: modelRouteIdSchema.parse(model.id),
          modelCost: model.cost,
          providerKind: options.providerKind,
          reasoning: options.reasoning,
          maxTokens: requestedMaxTokens(model.maxTokens, streamOptions?.maxTokens, options.reasoning),
          contextWindow: model.contextWindow,
          systemPrompt: getCurrentSystemPrompt(normalizeContext(context).messages),
          messages: providerHistory(context.messages as AgentMessage[], options),
          tools: [],
          signal,
        });
        for await (const event of stream) {
          if (stopReason !== undefined) {
            throw new Error('Compaction summary must complete exactly once with stop; received a post-terminal event.');
          }
          switch (event.type) {
            case 'text-delta': {
              summary += event.text;
              break;
            }
            case 'usage': {
              usage = event.usage;
              break;
            }
            case 'tool-input': {
              throw new Error('Compaction summary emitted a tool call.');
            }
            case 'completed': {
              stopReason = event.stopReason;
              break;
            }
            case 'message-metadata': {
              break;
            }
            case 'thinking-delta': {
              break;
            }
          }
        }
        if (stopReason !== 'stop' || !summary.trim()) {
          const detail =
            stopReason === undefined
              ? 'the stream ended prematurely'
              : stopReason === 'stop'
                ? 'the model returned an empty summary'
                : `received ${stopReason}`;
          return {
            role: 'assistant',
            content: [],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage,
            stopReason: stopReason === 'aborted' ? 'aborted' : 'error',
            errorMessage: `Compaction summary must complete exactly once with stop; ${detail}.`,
            timestamp: Date.now(),
          };
        }
        return {
          role: 'assistant',
          content: [{ type: 'text', text: summary }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage,
          stopReason: 'stop',
          timestamp: Date.now(),
        };
      } catch (error) {
        return {
          role: 'assistant',
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage,
          stopReason: signal.aborted ? 'aborted' : 'error',
          errorMessage: error instanceof Error ? error.message : String(error),
          timestamp: Date.now(),
        };
      }
    },
  };
  return models as Models;
};

/** Portable pi model identity used by the waist adapter. @public */
export type AgentSessionModel = {
  readonly id: string;
  readonly contextWindow: number;
  readonly maxTokens?: number | undefined;
  readonly cost?: ModelCostRates | undefined;
  readonly api?: Api | undefined;
  readonly provider?: string | undefined;
  readonly providerKind?: ModelProviderKind | undefined;
  readonly reasoning?: TurnModelConfig['reasoning'] | undefined;
};

/** Dependencies and host context needed to create one pi-backed session. @public */
export type CreateAgentSessionOptions = {
  readonly chatId: ChatId;
  readonly runId: StoredRunId;
  readonly leaderEpoch: string;
  readonly systemPrompt: string;
  readonly systemPromptBlocks?: TurnContextSnapshot['systemPromptBlocks'];
  readonly model: AgentSessionModel;
  readonly modelTransport: ModelTransport;
  readonly toolRegistry: ToolRegistry;
  readonly toolChoice?: AgentToolChoice | undefined;
  readonly allowedTools?: readonly string[] | undefined;
  readonly snapshot?: JsonValue | undefined;
  readonly contextMessages?: readonly UserProviderMessage[] | undefined;
  /**
   * The turn context the admission journaled (M1's intent row). Present, `prompt` commits it as is; absent, the session
   * composes it from the fields above.
   */
  readonly context?: TurnContextSnapshot | undefined;
  /** The model row selected at Resume (D21): used before the committed turn's model, so a switch takes effect. */
  readonly selection?: TurnModelConfig | undefined;
  readonly eventLog: DurableEventLog;
  /**
   * The owner's durable writer, when this session shares its log (I2).
   *
   * Absent, the session stamps its own positions off `eventLog`'s tail, which
   * is correct only while it is the log's one writer.
   */
  readonly appendEvent?: ((event: SessionLogEvent) => Promise<void>) | undefined;
  /** The owner's writer for rows that go together, with `appendEvent` (WP-10): one write and one flush. */
  readonly appendEvents?: ((events: readonly SessionLogEvent[]) => Promise<void>) | undefined;
  /**
   * WP-10 step B: resolves once every row the owner's writer took is durable, where that writer answers before (its rows'
   * order fixed). A model request, a tool's start and the attempt's outcome each wait for it; a rejection fails them.
   */
  readonly durable?: (() => Promise<void>) | undefined;
  /**
   * WP-11: the owner's incrementally folded ledger of this chat, with every row its writer took. Given, a step reads it
   * instead of folding the log from empty; the fold is a left fold, so both are the same ledger (`replayLog_append`).
   */
  readonly ledger?: (() => Promise<ChatLedger>) | undefined;
  readonly clientContext?: ClientContext | undefined;
  readonly recentSkills?: RecentSkillsPort | undefined;
  readonly substituteToolResult?: ToolResultSubstituter | undefined;
  readonly summarize?: CompactionSummarizer | undefined;
  readonly safeguardThresholds?: Partial<SafeguardThresholds> | undefined;
  readonly onSafeguardOutcome?: ((outcome: SafeguardOutcome) => Promise<void>) | undefined;
  readonly allowImageBlocks?: boolean | undefined;
  /**
   * Reads the bytes a durable `file-ref` names (D15). Absent, every reference
   * is treated as not yet arrived: omitted from the request with a warning.
   */
  readonly attachments?: AttachmentReader | undefined;
  readonly createId?: (() => string) | undefined;
  readonly now?: (() => Date) | undefined;
  /** The incarnation's clock, for the stream stall bound; the process's timers when absent. */
  readonly clock?: HostClock | undefined;
  /** E9: the longest silence between a model stream's events, 300 s by default (RA-Q3). */
  readonly streamStall?: number | undefined;
  readonly onCompaction?: ((outcome: CompactionOutcome) => void) | undefined;
  readonly onLiveEvent?: ((event: AgentLiveEvent) => void | Promise<void>) | undefined;
};

/**
 * How one run of the loop ended, as the session reports it to its owner (M1). The session never writes
 * `run.lifecycle`: its owner maps this outcome to the ending row (RA-R1).
 *
 * @public
 */
export type AgentRunOutcome = Readonly<{
  /** `aborted`: the owner stopped the loop, or the stream ended aborted. */
  outcome: 'completed' | 'failed' | 'aborted';
  failure?: RunFailureDetail | undefined;
}>;

/** Active pi session bound to Tau's portable waist; a driver its owner starts and stops (M1). @public */
export type AgentSession = {
  readonly agent: Agent;
  /**
   * Start mode: compact, commit the turn with its context, then run the loop. Resolves once the loop and every tool it
   * started have settled; it never rejects.
   *
   * @param message - The turn's user message.
   * @param onCommitted - Called once the commit row is durable, or the run ended before it.
   */
  prompt(message: UserProviderMessage, onCommitted?: () => void): Promise<AgentRunOutcome>;
  /** Continue mode: run the loop from the durable history. Resolves like {@link AgentSession.prompt}. */
  continue(): Promise<AgentRunOutcome>;
  /**
   * Queue steering on the live loop.
   *
   * @param message - The steering text.
   * @param id - The durable message id, `steer:<commandId>` for a keyed steer, so its owner can answer on its row.
   */
  steer(message: string, id?: MessageId): void;
  abort(): void;
  snapshot(): Promise<HostRunSnapshot>;
  close(): Promise<void>;
};

/**
 * The durable subset of a session model row: transport-only fields (`api`, `provider`) stay out of the log.
 *
 * @param model - The session's model row.
 * @returns The row a turn context records.
 */
const turnModelOf = (model: AgentSessionModel): TurnModelConfig => ({
  id: model.id,
  contextWindow: model.contextWindow,
  ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
  ...(model.providerKind === undefined ? {} : { providerKind: model.providerKind }),
  ...(model.cost === undefined ? {} : { cost: model.cost }),
  ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
});

/** A tool output as the log compares it: its content and outcome, not the moment pi stamped on its copy. */
const sameToolOutput = (left: ProviderMessage, right: ProviderMessage): boolean => {
  const { metadata: _left, ...leftFacts } = left;
  const { metadata: _right, ...rightFacts } = right;
  return JSON.stringify(leftFacts) === JSON.stringify(rightFacts);
};

const appendAgentEvent = async (options: {
  readonly event: AgentEvent;
  readonly record: SessionRecord;
  readonly toolInputIds: Map<string, MessageId>;
  /** The output each call recorded as it completed, keyed by its call id (EQ6). */
  readonly toolOutputs: Map<string, ProviderMessage>;
  readonly committedMessageIds: Set<string>;
  readonly createId: () => string;
}): Promise<void> => {
  const { event, record } = options;
  if (event.type === 'tool_execution_end') {
    /* One durable result per call as it completes (L4 D-103): pi builds the batch's result messages only after the
     * whole batch settles, so a crash would lose the completed ones. The message is pi's own shape. */
    const result = event.result as AgentToolResult<unknown> | undefined;
    const completed: AgentMessage = {
      role: 'toolResult',
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      content: result?.content ?? [],
      details: result?.details === undefined ? undefined : toJsonValue(result.details),
      isError: event.isError,
      timestamp: Date.now(),
    };
    const message = piMessageToProvider(completed, record.messages);
    await record.append({ type: 'message.appended', message });
    options.toolOutputs.set(event.toolCallId, message);
    options.committedMessageIds.add(message.id);
    return;
  }
  if (event.type === 'message_end') {
    const early = event.message.role === 'toolResult' ? options.toolOutputs.get(event.message.toolCallId) : undefined;
    if (early !== undefined) {
      record.messages.set(event.message, early.id);
    }
    const message = piMessageToProvider(event.message, record.messages);
    if (early !== undefined && sameToolOutput(early, message)) {
      return;
    }
    const committed = options.committedMessageIds.has(message.id);
    await record.append(
      committed
        ? { type: 'message.envelope-replaced', messageId: message.id, replacement: message }
        : { type: 'message.appended', message },
    );
    options.committedMessageIds.add(message.id);
    return;
  }
  if (event.type === 'tool_execution_start') {
    const id = options.toolInputIds.get(event.toolCallId) ?? messageIdSchema.parse(options.createId());
    options.toolInputIds.set(event.toolCallId, id);
    const message = toolInputToProvider({
      id,
      toolCallId: toolCallIdSchema.parse(event.toolCallId),
      toolName: event.toolName,
      input: normalizeToolInput(event.toolName, event.args),
    });
    const committed = options.committedMessageIds.has(id);
    await record.append(
      committed
        ? { type: 'message.envelope-replaced', messageId: id, replacement: message }
        : { type: 'message.appended', message },
    );
    options.committedMessageIds.add(id);
  }
};

/**
 * Recover the typed reason a terminal run failed.
 *
 * Prefers the coded transport refusal carried on the final assistant message's
 * diagnostics — the same shape {@link HostRunSnapshot.failure} exposes — and
 * falls back to pi's plain `errorMessage` for a failure that carried no code.
 */
const runFailureDetail = async (
  final: AgentMessage | undefined,
  record: SessionRecord,
  runId: StoredRunId,
): Promise<RunFailureDetail | undefined> => {
  const typed = transportFailureOfRun({ events: await record.events(), messages: await record.history(), runId });
  if (typed) {
    return typed;
  }
  const message = final?.role === 'assistant' ? final.errorMessage : undefined;
  return message === undefined || message === '' ? undefined : { message };
};

/** Bind pi's loop to the W1/W3/W4 waist without creating a second session log. @public */
export const createAgentSession = async (options: CreateAgentSessionOptions): Promise<AgentSession> => {
  const now = options.now ?? (() => new Date());
  const createId = options.createId ?? createPortableId;
  const writeChatAttachment = options.attachments?.write?.bind(options.attachments);
  const record = await createSessionRecord({
    log: options.eventLog,
    runId: options.runId,
    leaderEpoch: options.leaderEpoch,
    createId,
    now: () => now().toISOString(),
    ...(options.appendEvent ? { append: options.appendEvent } : {}),
    ...(options.appendEvents ? { appendAll: options.appendEvents } : {}),
    ...(writeChatAttachment === undefined
      ? {}
      : {
          writeAttachment: async (path: string, bytes: Uint8Array<ArrayBuffer>) =>
            writeChatAttachment(options.chatId, path, bytes),
        }),
  });
  /*
   * D15: durable rows name attachments; a model reads bytes. Each user message
   * that references one is materialised once, by id, into a transient copy that
   * pi holds in memory — the log is never rewritten — and every document read
   * joins the side table that travels on each request.
   */
  const materializedById = new Map<string, ProviderMessage>();
  const documents = new Map<string, MaterializedDocument>();
  const warnedAbsent = new Set<string>();
  const readAttachment = async (path: string): Promise<Uint8Array<ArrayBuffer> | undefined> =>
    options.attachments?.read(options.chatId, path);
  const materializeHistory = async (history: readonly ProviderMessage[]): Promise<ProviderMessage[]> => {
    /* Which attachments every device leaves out is decided from the rows, before any byte is read (I1). A row's
     * omissions grow in batches as the chat does, so the copy is keyed by them: a row whose omissions changed is
     * materialised again. */
    const omissions = planAttachmentOmissions(history);
    const keyOf = (message: ProviderMessage): string => {
      const omission = omissions.get(message.id);
      return omission === undefined
        ? message.id
        : `${message.id}#${[...omission.blocks].join(',')}#${[...omission.images].join(',')}`;
    };
    const pending = history.filter(
      (message) => !materializedById.has(keyOf(message)) && (hasFileRef(message) || omissions.has(message.id)),
    );
    const outcome = await materializeAttachments(
      pending.map((message) => {
        const omission = omissions.get(message.id);
        return omission === undefined ? message : omitAttachments(message, omission);
      }),
      readAttachment,
    );
    for (const [index, message] of outcome.messages.entries()) {
      materializedById.set(keyOf(pending[index]!), message);
    }
    for (const [hash, document] of outcome.documents) {
      documents.set(hash, document);
    }
    for (const path of outcome.absent) {
      if (!warnedAbsent.has(path)) {
        warnedAbsent.add(path);
        console.warn(
          `Chat ${options.chatId}: attachment ${path} is not available on this device; the model will not see it.`,
        );
      }
    }
    if (outcome.malformed > 0) {
      console.warn(
        `Chat ${options.chatId}: ${String(outcome.malformed)} malformed attachment row(s) omitted; the model will not see them.`,
      );
    }
    return history.map((message) => materializedById.get(keyOf(message)) ?? message);
  };
  /** What the chat's history tells the next turn's context about skills: the block it pins and the note it carries. */
  const skillsCarriage = async (): Promise<{
    readonly previousContext: TurnContextSnapshot | undefined;
    readonly carriedSkillsNote: string | undefined;
    readonly carriedStateNote: string | undefined;
  }> => {
    const rows = await record.rows();
    const carried = attachTurnContexts(await record.history(), committedTurnContexts(rows));
    return {
      previousContext: lastCommittedTurnContext(rows),
      carriedSkillsNote: carriedSkillsNote(carried),
      carriedStateNote: carriedStateNote(carried),
    };
  };
  const initialHistory = await record.history();
  const initialEvents = await record.events();
  const initialRows = await record.rows();
  const initialProjection = initialRows.findLast(
    (event) => event.runId === options.runId && event.type === 'turn.history-projection-committed',
  );
  /* A journaled admission's context is the one `prompt` commits: tool selection and model follow it from the start. */
  const projected =
    initialProjection?.type === 'turn.history-projection-committed' ? initialProjection.context : options.context;
  /* A Resume's selection replaces the committed model on every request of this attempt (L4 D-087). */
  let committedContext =
    projected === undefined || options.selection === undefined ? projected : { ...projected, model: options.selection };
  const effectiveModel: AgentSessionModel = options.selection ?? committedContext?.model ?? options.model;
  const model = modelFor(effectiveModel);
  const hydrateHistory = (history: readonly ProviderMessage[]): AgentMessage[] =>
    history.flatMap((message) => {
      if (hasFileRef(message)) {
        // Pi would stringify the reference into model-visible text; materialise first.
        throw new TypeError(`Message ${message.id} reached hydration with an unmaterialised file-ref.`);
      }
      const hydrated = providerMessageToPi(message, model, record.messages);
      return hydrated ? [hydrated] : [];
    });
  const projectHistory = async (): Promise<AgentMessage[]> =>
    hydrateHistory(await materializeHistory(await record.history()));
  const initialMessages = hydrateHistory(await materializeHistory(initialHistory));
  const committedMessageIds = new Set(initialHistory.map((message) => message.id));
  const toolOutputs = new Map<string, ProviderMessage>();
  const toolInputIds = new Map<string, MessageId>(
    initialHistory.flatMap((message) =>
      message.role === 'tool-input' ? [[message.toolCallId, message.id] as const] : [],
    ),
  );
  const safeguards = createAgentSafeguards({
    thresholds: options.safeguardThresholds,
    isPersonsMessage: (message) => isPersonsContextMessage(message, record.messages),
    recordOutcome: options.onSafeguardOutcome,
    nudgeSignatureOf: (message) => {
      const internal = record.messages.metadata(message)?.tauInternal;
      const anchorId = internal?.['anchorId'];
      return internal?.['kind'] === 'safeguard' && typeof anchorId === 'string' ? anchorId : undefined;
    },
    record: async (decision, reminder) => {
      if (decision.kind === 'terminate') {
        await record.append({
          type: 'safeguard.recorded',
          safeguardId: decision.signature,
          action: 'terminate',
          reason: decision.reason,
        });
        return;
      }
      if (reminder?.role !== 'user') {
        throw new TypeError('A safeguard nudge must commit the exact user reminder it delivers.');
      }
      /* A signature is reminded once per window, not once per chat: a later turn that repeats the loop is reminded
       * again, so the reminder's id is its own, and the signature stays its anchor. The id names the signature, which
       * can hold a long file path, by its hash, so it stays short; its random tail keeps it unique, and `anchorId`
       * keeps the whole signature. */
      const id = messageIdSchema.parse(`tau:safeguard:${await shortHash(decision.signature)}:${createId()}`);
      const metadata = {
        tauInternal: {
          kind: 'safeguard',
          anchorId: decision.signature,
          pruning: 'preserve-until-compaction',
        },
        timestamp: reminder.timestamp,
      } as const;
      record.messages.set(reminder, id, metadata);
      await record.append({
        type: 'safeguard.recorded',
        safeguardId: decision.signature,
        action: 'nudge',
        reason: decision.reminder,
        message: {
          id,
          role: 'user',
          content: toJsonValue(reminder.content),
          metadata,
        },
      });
    },
  });
  const toolChoice = committedContext?.toolChoice ?? options.toolChoice ?? 'auto';
  const allowedTools = committedContext?.allowedTools ?? options.allowedTools;
  const allowed = new Set(allowedTools ?? options.toolRegistry.list().map((tool) => tool.name));
  const selectedTools = new Set(
    toolChoice === 'none' || toolChoice === 'custom'
      ? toolChoice === 'custom'
        ? allowed
        : []
      : Array.isArray(toolChoice)
        ? (toolChoice as readonly string[]).filter((name) => allowed.has(name))
        : allowed,
  );
  /* R5: a re-read whose text an earlier visible read returned answers with a pointer to it. */
  const dedupedRegistry = withReadDedup(options.toolRegistry, async () => record.history());
  /* R4: one model response's calls share an aggregate result budget; each model request starts a fresh one. */
  const resultBatch = createToolResultBatchBudget();
  /* The model is told every tool the turn was granted, whatever the tool choice masks: the declared list is part of
   * the cached prefix and of what reasoning is bound to, so a mask that edited it would cost both on every toggle.
   * The mask holds where a call is made. */
  const toolRegistry: ToolRegistry = {
    list: () => options.toolRegistry.list().filter((tool) => allowed.has(tool.name)),
    invoke: async (invocation) => {
      if (selectedTools.has(invocation.toolName)) {
        return dedupedRegistry.invoke({ ...invocation, resultBudget: resultBatch.budget });
      }
      return {
        content: allowed.has(invocation.toolName)
          ? {
              errorCode: 'TOOL_DISABLED',
              message: `${invocation.toolName} is turned off for this chat. Do not call it again; continue without it, or tell the person what it would have done.`,
            }
          : { errorCode: 'TOOL_NOT_FOUND', message: `Unknown tool: ${invocation.toolName}` },
        isError: true,
      };
    },
  };
  type PrestartedToolResult =
    | { readonly ok: true; readonly value: AgentToolResult<HostToolExecutionDetails> }
    | { readonly ok: false; readonly error: unknown };
  const prestartedToolResults = new Map<
    string,
    { readonly toolName: string; readonly result: Promise<PrestartedToolResult> }
  >();
  const baseTools = createAgentTools({
    registry: toolRegistry,
    runId: options.runId,
    substitute: options.substituteToolResult,
  });
  /* One response's calls give the results of running them one at a time in the order written; two overlap only when
   * both are `shared` (`tool-call-gate.ts`). One gate for the run: a response's calls have all settled before the
   * next response's are admitted. */
  const toolCalls = createToolCallGate();
  /**
   * Admit one call to the run's gate and run it when every earlier call it may not overlap has settled.
   *
   * The call's place is taken synchronously, before the first `await`: both callers reach this in the order the
   * model wrote the calls (the stream loop awaits each prestart in turn, and pi invokes the wrappers below in one
   * synchronous pass), and that is the whole of what orders them. So nothing may be awaited before `admit`. The
   * durability wait belongs inside the admitted operation for the same reason: awaited first, a later call's wait
   * could finish before an earlier call's and overtake it.
   *
   * A stop that arrives while the call still waits withdraws it: the tool never runs, and the call is answered as
   * not applied, once, like any other result.
   */
  // eslint-disable-next-line max-params -- mirrors the four values of pi's tool invocation it wraps.
  const admitToolCall = async (
    tool: (typeof baseTools)[number],
    toolCallId: string,
    input: Parameters<(typeof baseTools)[number]['execute']>[1],
    signal: AbortSignal | undefined,
    onUpdate: Parameters<(typeof baseTools)[number]['execute']>[3],
  ): Promise<AgentToolResult<HostToolExecutionDetails>> => {
    const call = { started: false };
    try {
      return await toolCalls.admit(
        tool.gateMode,
        async () => {
          call.started = true;
          /* WP-10 step B: the call's rows are durable before the tool acts. */
          await options.durable?.();
          return tool.execute(toolCallId, input, signal, onUpdate);
        },
        signal,
      );
    } catch (error) {
      if (call.started || signal?.aborted !== true) {
        throw error;
      }
      const result = {
        content: {
          errorCode: 'USER_INTERRUPTED',
          message: 'Stopped before this call started. It was not applied.',
        },
        isError: true,
      };
      return { content: toPiToolContent(result.content), details: { ...result, substituted: false } };
    }
  };
  const tools: typeof baseTools = baseTools.map((tool) => ({
    ...tool,
    // eslint-disable-next-line max-params -- Pi's AgentTool contract supplies these four invocation values.
    execute: async (toolCallId, input, signal, onUpdate) => {
      const prestarted = prestartedToolResults.get(toolCallId);
      if (prestarted) {
        prestartedToolResults.delete(toolCallId);
        const settled = await prestarted.result;
        if (!settled.ok) {
          throw settled.error;
        }
        return settled.value;
      }
      /* Nothing is awaited before this: see `admitToolCall`. */
      return admitToolCall(tool, toolCallId, input, signal, onUpdate);
    },
  }));

  /**
   * Record every tool this turn started but pi never got to settle.
   *
   * A tool call is dispatched the moment the stream completes it, so a stream
   * that then fails leaves a tool that *ran* — pi ends the message without
   * executing any call, and the promise holding the result dies with the
   * session. Without this the resume fabricated `CLIENT_DISCONNECTED` for work
   * that was already done, and the model re-applied it. The turn is not over
   * until that work is: this awaits each one, exactly as the ordinary path
   * awaits a tool before recording its result.
   */
  const settlePrestartedTools = async (): Promise<void> => {
    for (const [toolCallId, prestarted] of prestartedToolResults) {
      // oxlint-disable-next-line no-await-in-loop -- the record's append discipline is serial by construction.
      const settled = await prestarted.result;
      const details = settled.ok ? settled.value.details : undefined;
      const message = piMessageToProvider(
        {
          role: 'toolResult',
          toolCallId,
          toolName: prestarted.toolName,
          content: settled.ok
            ? settled.value.content
            : [
                {
                  type: 'text',
                  text: settled.error instanceof Error ? settled.error.message : String(settled.error),
                },
              ],
          ...(details ? { details } : {}),
          isError: details?.isError ?? !settled.ok,
          timestamp: now().getTime(),
        },
        record.messages,
      );
      try {
        // oxlint-disable-next-line no-await-in-loop -- Results must be durable before another model request.
        await record.append({ type: 'message.appended', message });
      } catch (error) {
        throw Object.assign(
          new Error('Tau could not save a tool result. Resume to check the current project before continuing.', {
            cause: error,
          }),
          { code: 'TOOL_RESULT_PERSISTENCE_FAILED' satisfies RefusalCode },
        );
      }
      toolOutputs.set(toolCallId, message);
      committedMessageIds.add(message.id);
      prestartedToolResults.delete(toolCallId);
    }
  };
  /** The chat's ledger after this session's own rows: the owner's (WP-11), else folded from the log. */
  const ledgerNow = async (): Promise<ChatLedger> => {
    const events = await record.events();
    return options.ledger === undefined ? foldChatLedger(emptyChatLedger, events) : options.ledger();
  };
  const bindInvocation = async (attemptId: ModelAttemptId, metadata: ProviderMessageMetadata): Promise<void> => {
    const binding = metadata.tauInternal;
    if (binding?.['kind'] !== 'billing-invocation' || binding['attemptId'] !== attemptId) {
      return;
    }
    const parsedOperation = storedCreditOperationIdSchema.safeParse(binding['operationId']);
    if (!parsedOperation.success) {
      throw new TypeError('Tau gateway returned malformed invocation metadata.');
    }
    const operationId = parsedOperation.data;
    /* The ledger keeps the first binding of a prepared attempt, as the first bound row of this run's attempt id. */
    const ledger = await ledgerNow();
    const bound = ledger.invocations[attemptId]?.operationId;
    if (bound !== undefined && bound !== operationId) {
      throw new Error(`Model invocation ${attemptId} has a conflicting operation binding.`);
    }
    if (bound === undefined) {
      /* Bind is the only producer, and it always says `pending`; older readers still read the field (GI-R6). */
      await record.append({ type: 'model.invocation-bound', attemptId, operationId, status: 'pending' });
    }
  };
  /**
   * Prepare one funded call (RA-R11). A generation call first resolves every unresolved attempt in the chat and records
   * each answer (`model.invocation-settled`), so a lost reply's charge is durable before the next attempt
   * (ChargeAfterRecordedLoss, EQ1); a pending one ends the run `MODEL_ATTEMPT_PENDING`. The key is deterministic,
   * `${runId}:${attempt}:${position}`, so a repeat is replayed by the gateway, never dispatched again (I16).
   */
  const prepareInvocation = async (
    purpose: 'generation' | 'compaction',
    modelId: ModelRouteId,
    signal: AbortSignal,
  ): Promise<ModelAttemptId> => {
    const { funding } = options.modelTransport;
    if (funding.type !== 'funded') {
      throw new Error('An unfunded transport prepares no gateway attempt.');
    }
    const principal = await fundingPrincipal(funding);
    /* One compaction's summarizer calls are closed together by its `history.compacted` row: only a generation call
     * waits on the attempts before it (the gate's PrepareOnlyWhenResolved). */
    if (purpose === 'generation') {
      const ledger = await ledgerNow();
      const unresolved = unresolvedInvocations(ledger);
      /* Every attempt is checked before any is recorded: another account's attempt leaves the log untouched (RV5-F2). */
      const foreign = unresolved.find((attemptId) => isForeignInvocation(ledger.invocations[attemptId]!, principal));
      if (foreign !== undefined) {
        throw Object.assign(
          new Error(`Another account funded model request ${foreign}; sign in to that account to continue.`),
          { code: 'MODEL_ATTEMPT_OTHER_ACCOUNT' satisfies RefusalCode, details: { attemptId: foreign } },
        );
      }
      for (const attemptId of unresolved) {
        // oxlint-disable-next-line no-await-in-loop -- each answer is recorded before the next attempt is asked about.
        const resolution = await settledInvocation({
          funding,
          attemptId,
          clock: options.clock ?? globalThis,
          signal,
        });
        if (resolution.status === 'pending' || resolution.status === 'unavailable') {
          throw Object.assign(
            new Error(`The gateway has not finished model request ${attemptId}; resume the turn once it has.`),
            { code: 'MODEL_ATTEMPT_PENDING', details: { attemptId } },
          );
        }
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await record.append(settledRowOf(attemptId, resolution));
      }
    }
    const events = await record.events();
    const attempt = attemptOf(events, options.runId);
    const prefix = `${options.runId}:${String(attempt)}:`;
    const position = events.filter(
      (event) => event.type === 'model.invocation-prepared' && event.attemptId.startsWith(prefix),
    ).length;
    const attemptId = modelAttemptIdSchema.parse(`${prefix}${String(position)}`);
    await record.append({
      type: 'model.invocation-prepared',
      attemptId,
      purpose,
      modelId,
      ...(principal === undefined ? {} : { principal }),
    });
    return attemptId;
  };
  /* Q13: an unprepared call still names its run and attempt; the random position keeps every id distinct (I16). */
  const runAttemptId = async (): Promise<ModelAttemptId> =>
    modelAttemptIdSchema.parse(
      `${options.runId}:${String(attemptOf(await record.events(), options.runId))}:${randomPosition()}`,
    );
  /*
   * R1: the run's labels are read from the log once, at this session's first generation step, so a resumed run (on
   * this device or another) labels its steps the way the run that started them would have. Every later step of the
   * session is a continuation carrying the same turn gap, so one run's steps never straddle a bucket edge.
   */
  let runTurnLabels: GatewayTurnLabels | undefined;
  /* LW17: the run's kernel, from the snapshot its turn committed (a resumed run reads the same one), else the caller's. */
  const runKernel = (): string | undefined => snapshotKernel(committedContext?.snapshot ?? options.snapshot);
  const turnLabels = async (): Promise<GatewayTurnLabels> => {
    if (runTurnLabels !== undefined) {
      return { ...runTurnLabels, step: 'continuation' };
    }
    runTurnLabels = turnLabelsOf({ rows: await record.rows(), runId: options.runId, now: now().getTime() });
    return runTurnLabels;
  };
  const base = createTransportStreamFunction({
    transport: options.modelTransport,
    stallBound: {
      clock: options.clock ?? globalThis,
      milliseconds: options.streamStall ?? 300_000,
    },
    chatId: options.chatId,
    providerKind: effectiveModel.providerKind,
    reasoning: effectiveModel.reasoning,
    identities: record.messages,
    toolInputIds,
    createId,
    documents: () => documents,
    runAttemptId,
    ...(options.modelTransport.funding.type === 'funded' ? { prepareInvocation, bindInvocation } : {}),
    durable: options.durable,
    committedContext: () => committedContext,
    committedTurns: async () => committedTurnContexts(await record.rows()),
    turnLabels,
    kernel: runKernel,
    systemPromptBlocks: () => options.systemPromptBlocks,
    // eslint-disable-next-line max-params -- The hook mirrors Pi's streamed tool-call lifecycle.
    prestartTool: async (toolCall, contentIndex, messageId, partial, signal) => {
      if (prestartedToolResults.has(toolCall.id)) {
        return;
      }
      const tool = baseTools.find((candidate) => candidate.name === toolCall.name);
      /* A `sequential` tool puts something in front of the person or acts outside the project, so it does not start
       * while the response is still arriving, and neither does a tool that declares nothing: it is started when pi
       * runs the batch, after the message has ended. */
      if (!tool || tool.gateMode === 'sequential') {
        return;
      }
      /* Early admission never skips a call. A call written after one that was not started early is not started
       * early either: it would take its place at the gate ahead of the call it follows. */
      const followsHeldCall = partial.content
        .slice(0, contentIndex)
        .some((block) => block.type === 'toolCall' && !prestartedToolResults.has(block.id));
      if (followsHeldCall) {
        return;
      }
      let input: Parameters<typeof tool.execute>[1];
      try {
        const prepared = {
          ...toolCall,
          arguments: toJsonValue(
            tool.prepareArguments?.(toolCall.arguments) ?? toolCall.arguments,
          ) as ToolCall['arguments'],
        };
        input = validateToolArguments(tool, prepared);
      } catch {
        // Pi emits the canonical validation failure when it processes the final message.
        return;
      }
      record.messages.set(partial, messageId);
      const provider = piMessageToProvider(partial, record.messages);
      /* The block has not ended yet: a checkpoint row lets its live end (or the
       * message end's final row) close it, so the end time survives and a
       * reattach keeps later text (chat activity indicator closeout R9). */
      const assistant: ProviderMessage = {
        ...provider,
        metadata: {
          ...provider.metadata,
          tauInternal: { kind: 'stream-checkpoint', ...provider.metadata?.tauInternal, streamState: 'checkpoint' },
        },
      };
      const inputId = toolInputIds.get(toolCall.id) ?? messageIdSchema.parse(createId());
      toolInputIds.set(toolCall.id, inputId);
      const inputMessage = toolInputToProvider({
        id: inputId,
        toolCallId: toolCallIdSchema.parse(toolCall.id),
        toolName: toolCall.name,
        input: normalizeToolInput(toolCall.name, input),
      });
      /* The checkpoint and the tool's input are one batch: one write and one flush before the tool starts (HP-14). */
      await record.appendAll([
        committedMessageIds.has(messageId)
          ? { type: 'message.envelope-replaced', messageId, replacement: assistant }
          : { type: 'message.appended', message: assistant },
        committedMessageIds.has(inputId)
          ? { type: 'message.envelope-replaced', messageId: inputId, replacement: inputMessage }
          : { type: 'message.appended', message: inputMessage },
      ]);
      committedMessageIds.add(messageId);
      committedMessageIds.add(inputId);
      /* The call is admitted here, synchronously with the task below being created: after its input validated and
       * its rows were appended, so neither early return above leaves the gate held, and before anything else is
       * awaited, so a later call cannot take its place first. */
      // async-iife: bootstrap -- eager dispatch must settle without an unhandled rejection before Pi awaits it.
      const result = (async (): Promise<PrestartedToolResult> => {
        try {
          const value = await admitToolCall(
            tool,
            toolCall.id,
            input,
            signal,
            options.onLiveEvent
              ? (progress: AgentToolResult<HostToolExecutionDetails>) => {
                  const { details } = progress;
                  // async-iife: bootstrap -- Pi's progress callback cannot await a live subscriber.
                  void options.onLiveEvent?.({
                    type: 'tool-output-update',
                    chatId: options.chatId,
                    runId: options.runId,
                    messageId,
                    contentIndex,
                    toolCallId: toolCallIdSchema.parse(toolCall.id),
                    toolName: toolCall.name,
                    output: details.content,
                    isError: details.isError,
                  });
                }
              : undefined,
          );
          return { ok: true, value };
        } catch (error) {
          return { ok: false, error };
        }
      })();
      prestartedToolResults.set(toolCall.id, { toolName: toolCall.name, result });
    },
    /* Handed over synchronously, never awaited per delta: the launcher conflates it (WP-08). */
    onLiveDelta: options.onLiveEvent
      ? (event) => {
          // async-iife: bootstrap -- a live subscriber is a preview and never paces the model stream.
          void options.onLiveEvent?.({
            ...event,
            chatId: options.chatId,
            runId: options.runId,
          });
        }
      : undefined,
  });
  const agent = new Agent({
    streamFn: base,
    initialState: {
      model,
      systemPrompt: committedContext?.systemPrompt ?? options.systemPrompt,
      messages: initialMessages,
      tools,
    },
    afterToolCall: async (context) => applyHostToolResult(context),
    // Pi otherwise follows truncated tool batches with provisional failures. The host
    // must first persist eager tools' real results and make the recovery decision.
    finishTurn: ({ message }) => (message.stopReason === 'length' ? { action: 'end' } : undefined),
  });
  agent.prepareNextTurn = async () => {
    const reminder = await createInterruptRecoveryMessage({
      messages: await record.history(),
      timestamp: now().getTime(),
    });
    if (!reminder) {
      return undefined;
    }
    await record.append({ type: 'message.appended', message: reminder });
    const hydrated = providerMessageToPi(reminder, model, record.messages);
    return {
      context: {
        systemPrompt: agent.state.systemPrompt,
        messages: [...agent.state.messages, hydrated],
        tools: agent.state.tools,
      },
    };
  };
  const compaction = installCompaction({
    agent,
    record,
    projectHistory,
    contextWindow: effectiveModel.contextWindow,
    summarize: options.summarize,
    models: options.summarize
      ? undefined
      : compactionModelsWithTransport({
          transport: options.modelTransport,
          chatId: options.chatId,
          providerKind: effectiveModel.providerKind,
          reasoning: effectiveModel.reasoning,
          identities: record.messages,
          toolInputIds,
          createId,
          documents: () => documents,
          runAttemptId,
          ...(options.modelTransport.funding.type === 'funded' ? { prepareInvocation, bindInvocation } : {}),
          kernel: runKernel,
          durable: options.durable,
        }),
    settleDiscardedToolCalls: settlePrestartedTools,
    onCompaction: options.onCompaction,
    now: () => now().getTime(),
  });
  let abortRequested = false;
  /* Read through a call: an abort lands while the turn awaits, which narrowing cannot see. */
  const wasAbortRequested = (): boolean => abortRequested;
  const startLoop = agent.continue.bind(agent);
  /* Pi runs its loop under an abort controller it makes when the loop starts, so a Stop that landed before then has
   * nothing of pi's to abort: the loop would start regardless, send its request and run every tool the model called
   * (launch audit C-3). Every start of the loop passes this one check, in the tick pi registers its run; a Stop after
   * it reaches pi's controller. */
  const continueWithoutPreparation = async (): Promise<void> => {
    if (wasAbortRequested()) {
      return;
    }
    await startLoop();
  };
  /* A nudge the safeguards append joins the run's live context, not only the one request that first carried it:
   * the next request then reproduces this one byte for byte (I1) without waiting for the between-turn projection
   * to read the nudge back from the log, and pi's own state agrees with that log. */
  agent.prepareRequest = async ({ context }) => {
    const messages = await safeguards.transformContext(context.messages);
    if (messages === context.messages) {
      return undefined;
    }
    agent.state.messages = messages;
    return { context: { ...context, messages } };
  };
  agent.streamFunction = composeModelCallMiddleware(base, [
    asMiddleware(
      (next): StreamFn =>
        async (...request) => {
          resultBatch.reset();
          return next(...request);
        },
    ),
    asMiddleware(compaction.wrapStreamFn),
    createToolResultTrimmerMiddleware({
      allowImageBlocks: options.allowImageBlocks,
    }),
    asMiddleware(safeguards.wrapStreamFn),
  ]);

  let state: RunLifecycleState = 'admitted';
  /* A turn is named by its user message, or by its run when its history holds none. */
  let turnId = turnIdSchema.parse(initialHistory.findLast((message) => message.role === 'user')?.id ?? options.runId);
  let ran = false;
  let lastFinal: AgentMessage | undefined;
  const runAbortController = new AbortController();
  const aborted = (): AgentRunOutcome => ({ outcome: 'aborted' });
  const prepareStartOfTurn = async (): Promise<boolean> => {
    try {
      await compaction.prepareTurn(runAbortController.signal);
    } catch (error) {
      if (!runAbortController.signal.aborted) {
        throw error;
      }
      return false;
    }
    return !runAbortController.signal.aborted;
  };
  agent.continue = async () => {
    if (await prepareStartOfTurn()) {
      await continueWithoutPreparation();
    }
  };
  agent.subscribe(async (event) => {
    if (
      (event.type === 'tool_execution_end' && prestartedToolResults.has(event.toolCallId)) ||
      (event.type === 'message_end' &&
        event.message.role === 'toolResult' &&
        prestartedToolResults.has(event.message.toolCallId))
    ) {
      /* Pi's abort result is provisional while the already-dispatched tool still owns the real result. */
      return;
    }
    if (event.type === 'turn_end') {
      /* The batch is over, and whatever pi appends next belongs to a later step. A tool the stream dispatched that
       * pi then never ran (the run was stopped between the reply that made the call and its batch, where pi answers
       * the first call with a provisional result and skips the rest) records its own result now, directly after its
       * call. Left to the end of the loop it landed after the assistant row the stopped run writes next, and every
       * later request carried two results for the one call. */
      await settlePrestartedTools();
    }
    await appendAgentEvent({ event, record, toolInputIds, toolOutputs, committedMessageIds, createId });
    if (event.type === 'agent_end') {
      lastFinal = [...event.messages].reverse().find((message) => message.role === 'assistant');
    }
  });

  /**
   * Run one loop to its end and report it. Every tool the stream started early is settled first, on every outcome
   * (RA-R13), so the owner's ending row always follows the attempt's last tool result.
   */
  const settle = async (loop: () => Promise<boolean>): Promise<AgentRunOutcome> => {
    if (ran) {
      throw new Error(`Run ${options.runId}'s session already ran; its owner starts a new driver per attempt.`);
    }
    ran = true;
    let outcome: AgentRunOutcome;
    try {
      const recoveryPrefix = `output-limit:${options.runId}:${attemptOf(initialEvents, options.runId)}:`;
      const previousRecoveries = initialEvents.filter(
        (event) => event.type === 'safeguard.recorded' && event.safeguardId.startsWith(recoveryPrefix),
      );
      let recoveries = previousRecoveries.length;
      const previousRecovery = previousRecoveries.at(-1);
      const savedNoProgress =
        previousRecovery?.type === 'safeguard.recorded' && previousRecovery.action === 'nudge'
          ? previousRecovery.message.metadata?.tauInternal?.['noProgress']
          : undefined;
      let noProgress = typeof savedNoProgress === 'number' ? savedNoProgress : 0;
      const successfulOutputCount = (events: readonly AgentLogEvent[]): number =>
        events.filter(
          (event) =>
            event.type === 'message.appended' && event.message.role === 'tool-output' && !event.message.isError,
        ).length;
      // A reconstructed attempt must still credit tools saved after its last continuation checkpoint.
      let successfulOutputs = successfulOutputCount(
        previousRecovery ? initialEvents.slice(0, initialEvents.lastIndexOf(previousRecovery) + 1) : initialEvents,
      );
      let nextLoop = loop;
      for (;;) {
        let started: boolean;
        try {
          // oxlint-disable-next-line no-await-in-loop -- One logical run, serial provider invocations.
          started = await nextLoop();
        } finally {
          // oxlint-disable-next-line no-await-in-loop -- No continuation may race a tool's durable settlement.
          await settlePrestartedTools();
        }
        const final = lastFinal;
        const stop = final?.role === 'assistant' ? final.stopReason : undefined;
        if (!started || abortRequested || stop === 'aborted') {
          outcome = aborted();
        } else if (stop === 'error') {
          // oxlint-disable-next-line no-await-in-loop -- Resolve the terminal failure from this invocation's log.
          outcome = { outcome: 'failed', failure: await runFailureDetail(final, record, options.runId) };
        } else if (stop === 'length') {
          // oxlint-disable-next-line no-await-in-loop -- Progress comes from durable results, never a text promise.
          const completedTools = successfulOutputCount(await record.events());
          noProgress = completedTools > successfulOutputs ? 0 : noProgress + 1;
          successfulOutputs = completedTools;
          if (noProgress >= 3 || recoveries >= 8) {
            outcome = {
              outcome: 'failed',
              failure: {
                code: 'MODEL_OUTPUT_LIMIT',
                message:
                  'The model repeatedly reached its response limit. Your progress is saved. Resume to continue, or choose another model.',
                details: { recoveries, noProgress },
              },
            };
          } else {
            recoveries++;
            const safeguardId = `${recoveryPrefix}${recoveries}`;
            const message = createOutputLimitRecoveryMessage({ id: `tau:${safeguardId}`, noProgress });
            // oxlint-disable-next-line no-await-in-loop -- Persist the continuation and its bound before dispatch.
            await record.append({
              type: 'safeguard.recorded',
              safeguardId,
              action: 'nudge',
              reason: 'Continue the output-limited response from durable state.',
              message,
            });
            // oxlint-disable-next-line no-await-in-loop -- Replace provisional Pi tool failures with durable results.
            agent.state.messages = agentHistory(agent, await projectHistory());
            nextLoop = async () => {
              await agent.continue();
              return !wasAbortRequested();
            };
            continue;
          }
        } else {
          outcome = { outcome: 'completed' };
        }
        break;
      }
    } catch (error) {
      outcome = abortRequested ? aborted() : { outcome: 'failed', failure: codedFailure(error) };
    }
    /* WP-10 step B: the attempt's rows are durable before its outcome is told; if they cannot be, it did not complete. */
    try {
      await options.durable?.();
    } catch (error) {
      if (outcome.outcome === 'completed') {
        outcome = { outcome: 'failed', failure: codedFailure(error) };
      }
    }
    state = outcome.outcome === 'completed' ? 'completed' : outcome.outcome === 'failed' ? 'failed' : 'cancelled';
    return outcome;
  };

  return {
    agent,
    prompt: async (message, onCommitted) => {
      turnId = turnIdSchema.parse(message.id);
      let told = false;
      const tell = (): void => {
        if (!told) {
          told = true;
          onCommitted?.();
        }
      };
      try {
        return await settle(async () => {
          if (abortRequested) {
            return false;
          }
          const context =
            options.context ??
            (await createTurnContextSnapshot({
              chatId: options.chatId,
              systemPrompt: options.systemPrompt,
              systemPromptBlocks: options.systemPromptBlocks,
              model: turnModelOf(options.model),
              toolChoice: options.toolChoice,
              allowedTools: options.allowedTools,
              snapshot: options.snapshot,
              contextMessages: options.contextMessages,
              clientContext: options.clientContext,
              /* R2: with no host store, the chat's own event log is the record of its `use_skill` activations. */
              recentSkills: options.recentSkills ?? createEventLogRecentSkills(async () => record.events()),
              ...(await skillsCarriage()),
            }));
          if (!(await prepareStartOfTurn())) {
            return false;
          }
          /* R3: pi runs `prepareNextTurn` only after a completed turn, never before a run's first call, so a new
           * prompt after Stop would reach the model with interrupted tool results and no instruction to re-verify.
           * The reminder follows the stopped history and precedes the new prompt, as the resume path places it. */
          const reminder = await createInterruptRecoveryMessage({
            messages: await record.history(),
            timestamp: now().getTime(),
          });
          if (reminder) {
            await record.append({ type: 'message.appended', message: reminder });
          }
          const retainedHistory = await record.history();
          await record.append({
            type: 'turn.history-projection-committed',
            retainedMessageIds: retainedHistory.map((retained) => retained.id),
            message,
            context,
          });
          committedContext = context;
          state = 'running';
          tell();
          if (wasAbortRequested()) {
            return false;
          }
          agent.state.messages = agentHistory(
            agent,
            hydrateHistory(await materializeHistory(await record.history())),
            committedContext.systemPrompt,
          );
          await continueWithoutPreparation();
          return true;
        });
      } finally {
        tell();
      }
    },
    continue: async () =>
      settle(async () => {
        if (abortRequested) {
          return false;
        }
        state = 'running';
        if (!(await prepareStartOfTurn())) {
          return false;
        }
        await continueWithoutPreparation();
        return true;
      }),
    steer: (message, id) => {
      const steering: AgentMessage = { role: 'user', content: message, timestamp: now().getTime() };
      if (id !== undefined) {
        record.messages.set(steering, id);
      }
      agent.steer(steering);
    },
    abort: () => {
      abortRequested = true;
      runAbortController.abort();
      agent.abort();
    },
    snapshot: async () => {
      const messages = await record.history();
      const failure = transportFailureOfRun({ events: await record.events(), messages, runId: options.runId });
      return {
        chatId: options.chatId,
        runId: options.runId,
        turnId,
        state,
        messages,
        ...(failure ? { failure } : {}),
      };
    },
    close: async () => options.eventLog.close(),
  };
};
