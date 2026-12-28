import type { ModelCostRates, StopReason, Usage } from '@earendil-works/pi-ai';
import type { ModelAttemptId, CommandId, InterruptId } from '#wire/ids.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { messageIdSchema } from '@taucad/project-core/chat-history-id';
import type { MessageId, ToolCallId, TurnId } from '@taucad/project-core/chat-history-id';
import type { CheckoutId, TreeId } from '@taucad/project-core/checkout-id';
import type { CreditOperationId } from '@taucad/project-core/credit-operation-id';
import type { ModelRouteId } from '@taucad/project-core/model-route-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import type { RevisionId } from '@taucad/project-core/revision-id';
import type { Stored, StoredRunId } from '#wire/stored-ids.js';

/** A JSON object that is safe to persist in the session log. @public */
export type JsonObject = { readonly [key: string]: JsonValue };

/** A JSON value that is safe to persist in the session log. @public */
// oxlint-disable-next-line typescript/no-restricted-types -- JSON null is a durable wire value; undefined is not valid JSON.
export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;

/** Provider-neutral prompt-cache marker retained with a turn projection. @public */
export type PromptCacheControl = {
  readonly type: 'ephemeral';
  readonly scope?: 'global' | undefined;
};

/** One ordered system-prompt block retained beside pi's string prompt. @public */
export type ModelSystemPromptBlock = {
  readonly type: 'text';
  readonly text: string;
  readonly cacheControl?: PromptCacheControl | undefined;
};

/** Provider metadata retained for byte-faithful replay. @public */
export type ProviderMessageMetadata = {
  readonly [key: string]: JsonValue | Usage | StopReason | undefined;
  readonly api?: string | undefined;
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  readonly responseModel?: string | undefined;
  readonly responseId?: string | undefined;
  /** The reasoning level the reply ran at, when the level is carried in the transcript: the next request replays it. */
  readonly reasoningLevel?: string | undefined;
  /** Replayed reasoning blocks the provider reports it left out because their prefix changed. Tau's replay rule leaves
   * such a block out first, so a positive count is a prefix change the rule did not see. */
  readonly reasoningDroppedByProvider?: number | undefined;
  /** Provider-declared message phase. Missing or unrecognized values are not progress. */
  readonly phase?: string | undefined;
  /** Latest provider-declared reasoning summary, preserved separately from the full thought. */
  readonly reasoningSummary?: string | undefined;
  readonly diagnostics?: readonly JsonValue[] | undefined;
  readonly usage?: Usage | undefined;
  readonly stopReason?: StopReason | undefined;
  readonly errorMessage?: string | undefined;
  readonly timestamp?: number | undefined;
  readonly substituted?: boolean | undefined;
  readonly tauInternal?: JsonObject | undefined;
};

/**
 * A content-addressed attachment a durable message references rather than inlines.
 *
 * `path` is relative to the directory that owns the log (`attachments/<sha256>.<ext>`),
 * so the same row resolves in every checkout of the chat. Bytes are read back at
 * materialisation; the durable row never carries them. The legacy inline
 * `{ type: 'image', mimeType, data }` block stays readable forever (D14).
 *
 * `byteLength` is optional (P29): a writer that has the size records it, and a
 * writer that does not — a draft hydrated from a record, whose file part carries
 * no size — omits it rather than fabricating one. No reader requires it;
 * materialisation and render both resolve the bytes themselves.
 *
 * @public
 */
export type FileRefContentBlock = {
  readonly type: 'file-ref';
  readonly path: string;
  readonly mimeType: string;
  readonly byteLength?: number;
  readonly filename?: string;
};

type MessageBase = {
  readonly id: MessageId;
  readonly content: JsonValue;
  readonly metadata?: ProviderMessageMetadata;
};

/** A provider-normalized user message. @public */
export type UserProviderMessage = MessageBase & { readonly role: 'user' };

/** A provider-normalized assistant message. @public */
export type AssistantProviderMessage = MessageBase & { readonly role: 'assistant' };

/** One file, and optionally one line, a tool call named. @public */
export type ToolCallLocation = {
  readonly path: string;
  readonly line?: number | undefined;
};

/**
 * The emitter's own tool-call facts, retained beside Tau's dispatch identity.
 *
 * One vocabulary for both emitters (N11): a Tau-dispatched call and an
 * external agent's call record the same fields, so a client renders them with
 * one projection and no second tool namespace exists. `toolCallId` is the
 * *emitter's* id — an ACP `tool_call.toolCallId`, say — which is why it is
 * recorded here rather than conflated with the message's own `toolCallId`.
 *
 * `kind` and `status` stay strings: their vocabularies belong to the protocol
 * that produced them and extend without Tau's involvement, and D14 keeps an
 * older reader able to read a newer writer's value.
 *
 * @public
 */
export type ToolCallProjection = {
  /** The emitter's own call id. */
  readonly toolCallId: ToolCallId;
  /** What the call does, in the emitter's vocabulary (`read`, `edit`, …). */
  readonly kind?: string | undefined;
  /** Human-readable summary the emitter chose. */
  readonly title?: string | undefined;
  /** Where the call had reached when this message was recorded. */
  readonly status?: string | undefined;
  /** Files the call named. */
  readonly locations?: readonly ToolCallLocation[] | undefined;
  /** Presentation blocks the emitter rendered, verbatim. */
  readonly content?: JsonValue | undefined;
  /**
   * The emitter's *programmatic* tool name, when it has one.
   *
   * `title` is a human sentence an agent composed ("List files in 'src'"); this
   * is the identity a client can switch on. ACP's own `ToolCall.name` is
   * experimental and neither shipping adapter sets it, so a projection
   * recovers this from wherever the emitter actually put it.
   */
  readonly nativeName?: string | undefined;
  /**
   * The emitter's `_meta`, verbatim.
   *
   * D14: the log preserves facts it has no field for. `_meta` is where both
   * ACP adapters put their vendor identity, so dropping it would make the
   * emitter's own tool name unrecoverable from the durable record.
   */
  readonly meta?: JsonValue | undefined;
};

/** A complete tool-call input retained before dispatch. @public */
export type ToolInputProviderMessage = MessageBase & {
  readonly role: 'tool-input';
  readonly toolCallId: ToolCallId;
  readonly toolName: string;
  readonly call?: ToolCallProjection | undefined;
};

/** A complete tool result retained after dispatch. @public */
export type ToolOutputProviderMessage = MessageBase & {
  readonly role: 'tool-output';
  readonly toolCallId: ToolCallId;
  readonly toolName: string;
  readonly isError: boolean;
  readonly call?: ToolCallProjection | undefined;
};

/** A stable-id provider message reconstructed by the event-log reducer. @public */
export type ProviderMessage =
  | UserProviderMessage
  | AssistantProviderMessage
  | ToolInputProviderMessage
  | ToolOutputProviderMessage;

/**
 * Whether a message is the person's own words: a user message that carries no Tau-internal kind, or an external
 * agent's turn (whose marker only names the session it went to). A user message Tau makes for its own bookkeeping — an
 * approval answer, client memory, a stream checkpoint, an external tool's result, a billing invocation — is not.
 *
 * @param message - One message of a transcript.
 * @returns Whether it is what the person said.
 * @public
 */
export const isPersonsMessage = (message: ProviderMessage): boolean =>
  message.role === 'user' && isPersonsMetadata(message.metadata);

/**
 * Whether a user row's metadata leaves it the person's words: it carries no Tau-internal kind, or one that marks the
 * person's own message (an external agent's turn, or a turn its run abandoned). The one kind rule `isPersonsMessage`
 * and the model's context (`isPersonsContextMessage`) both read.
 *
 * @param metadata - A user row's durable metadata, if any.
 * @returns Whether the row is what the person said.
 * @internal
 */
export const isPersonsMetadata = (metadata: ProviderMessageMetadata | undefined): boolean => {
  const kind = metadata?.tauInternal?.['kind'];
  return kind === undefined || kind === 'external-agent' || kind === abandonedTurnKind;
};

/**
 * The Tau-internal kind of a person's message that joins the history as data because its run settled before it
 * committed the turn (XD3): the run failed, or another device found it abandoned. The ledger reads the run's turn as
 * committed, and the history keeps one copy however many devices append it. A message that already carries a kind (an
 * external agent's turn) keeps it, and is marked `abandoned` beside it instead.
 *
 * @internal
 */
export const abandonedTurnKind = 'abandoned-turn';

/**
 * The person's message of a run that settles before committing its turn, as the row that says it (XD3).
 *
 * An external agent's turn keeps its marker, the session it names included, so the handoff still credits that session
 * with it; the copy is told apart by `abandoned`.
 *
 * @param message - The message the run was admitted with, or its newest envelope.
 * @returns The same message, marked {@link abandonedTurnKind} or, when it has a kind, `abandoned`.
 * @internal
 */
export const abandonedTurnOf = (message: UserProviderMessage): UserProviderMessage => {
  const internal = message.metadata?.tauInternal;
  return {
    ...message,
    metadata: {
      ...message.metadata,
      tauInternal:
        internal?.['kind'] === undefined ? { ...internal, kind: abandonedTurnKind } : { ...internal, abandoned: true },
    },
  };
};

/**
 * Whether a message is a person's turn appended as its run settled ({@link abandonedTurnOf}).
 *
 * @param message - One message of a transcript.
 * @returns Whether it is marked {@link abandonedTurnKind}, or `abandoned`.
 * @internal
 */
export const isAbandonedTurn = (message: ProviderMessage): boolean =>
  message.role === 'user' &&
  (message.metadata?.tauInternal?.['kind'] === abandonedTurnKind ||
    message.metadata?.tauInternal?.['abandoned'] === true);

/**
 * The Tau-internal kind of the context message that states a chat's settings ({@link chatStateMessage}).
 *
 * @internal
 */
export const chatStateKind = 'chat-state';

/**
 * The context message that tells the model what a chat's settings are: its mode, its testing switch, its tool mask.
 *
 * A client renders the system prompt and declares the tools for the chat's defaults and never edits either for a
 * setting, because both are part of the provider's cached prefix and of what replayed reasoning is bound to. It says
 * the settings here instead, in `contextMessages`, on every turn. The host adds the message to a turn's context only
 * when its text differs from the newest one the conversation carries, and leaves a note of the defaults out of a
 * chat that carries none, so a setting is said once, where it changed.
 *
 * @param note - The settings as text, a whole statement that supersedes any earlier one, and whether they are the
 * defaults.
 * @returns The message for an admission's `contextMessages`.
 * @public
 *
 * @example <caption>A chat switched to plan mode</caption>
 * ```typescript
 * import { chatStateMessage } from '@taucad/agent-host';
 *
 * const contextMessages = [
 *   chatStateMessage({ text: '<system-reminder>Plan mode is on: write a plan, edit nothing.</system-reminder>', isDefault: false }),
 * ];
 * ```
 */
export const chatStateMessage = (note: Readonly<{ text: string; isDefault: boolean }>): UserProviderMessage => ({
  id: messageIdSchema.parse('tau:chat-state'),
  role: 'user',
  content: note.text,
  metadata: { tauInternal: { kind: chatStateKind, ...(note.isDefault ? { default: true } : {}) } },
});

/**
 * Whether a message is a chat's state note ({@link chatStateMessage}).
 *
 * @param message - One message of a transcript or of an admission's context.
 * @returns Whether it is marked {@link chatStateKind}.
 * @internal
 */
export const isChatStateMessage = (message: ProviderMessage): boolean =>
  message.role === 'user' && message.metadata?.tauInternal?.['kind'] === chatStateKind;

/** Catalog provider identities accepted by the portable host. @public */
export const modelProviderKinds = [
  'openai',
  'anthropic',
  'ollama',
  'vertexai',
  'cerebras',
  'together',
  'morph',
  'xai',
  'moonshot',
  'tau',
] as const;

/** Catalog provider identity used to select an honest provider wire. @public */
export type ModelProviderKind = (typeof modelProviderKinds)[number];

/** A row's identity: its term and its position in the term. @public */
export type RowKey = Readonly<{ leaderEpoch: string; sequence: number }>;

/** Fields shared by every version-one event-log record. @public */
export type LogEventBase = {
  readonly version: 1;
  /** The term's identity; with `sequence`, the row's key. */
  readonly leaderEpoch: string;
  readonly sequence: number;
  readonly recordedAt: string;
  readonly runId: StoredRunId;
  /**
   * The term's integer epoch: above every epoch in the log on the term's first (claiming) append, and repeated by the
   * term's later rows (D5). Absent on legacy rows, which count as epoch 0.
   */
  readonly epoch?: number | undefined;
  /** The command that wrote the row; the ledger's applied set is folded from it (D15). */
  readonly commandId?: Stored<CommandId> | undefined;
  /**
   * The run attempt a lifecycle or settlement row belongs to, from 1. A legacy row without one (or with 0) takes the
   * attempt its position implies.
   */
  readonly attempt?: number | undefined;
};

/** Appends one stable-id message to provider history. @public */
export type MessageAppendedEvent = LogEventBase & {
  readonly type: 'message.appended';
  readonly message: ProviderMessage;
};

/** Durable measurements for one compaction attempt. @public */
export type CompactionTrace = {
  readonly lane: 'start_of_turn' | 'between_turn' | 'overflow';
  readonly tier: 'tool_result_clearing' | 'summarization';
  readonly tokensBefore: number;
  readonly tokensAfter: number;
  readonly cleared: number;
  readonly evicted: number;
  readonly summarizerAttempts: number;
  // oxlint-disable-next-line typescript/no-restricted-types -- Null is the durable JSON value for an attempted summarizer with no reported usage.
  readonly summarizerUsage: Usage | null;
  readonly summarizerError?: string | undefined;
  readonly summary?: 'generated' | 'placeholder' | undefined;
  readonly overBudget?: boolean | undefined;
  readonly discardedOverflowError?: string | undefined;
  /**
   * The fixed per-call overhead the pass measured from its anchor (the last retained usage-bearing assistant): later
   * admissions carry it past the summary until a newer assistant re-measures it (RA-S10).
   */
  readonly anchor?: { readonly messageId: MessageId; readonly tokens: number } | undefined;
};

/** Replaces one durable provider envelope without moving its message. @public */
export type MessageEnvelopeReplacedEvent = LogEventBase & {
  readonly type: 'message.envelope-replaced';
  readonly messageId: MessageId;
  readonly replacement: ProviderMessage;
  readonly details?: CompactionTrace | undefined;
};

/** Evicts compacted messages and inserts their summary at the first eviction position. @public */
export type HistoryCompactedEvent = LogEventBase & {
  readonly type: 'history.compacted';
  readonly evictedMessageIds: readonly MessageId[];
  readonly summary: ProviderMessage;
  readonly details?: CompactionTrace | undefined;
};

/** User action that admits a new turn. @public */
export type RunTrigger = 'submit' | 'retry' | 'edit' | 'regenerate';

/** Rewinds provider history to an unchanged prefix before a replacement turn. @public */
export type HistoryRewoundEvent = LogEventBase & {
  readonly type: 'history.rewound';
  readonly trigger: Exclude<RunTrigger, 'submit'>;
  readonly retainedMessageIds: readonly MessageId[];
};

/** Replaces snapshot-context content by stable message id. @public */
export type SnapshotContextRefreshedEvent = LogEventBase & {
  readonly type: 'snapshot-context.refreshed';
  readonly messageId: MessageId;
  readonly content: JsonValue;
};

/** Records a safeguard decision independently of provider history. @public */
export type SafeguardRecordedEvent = LogEventBase &
  (
    | {
        readonly type: 'safeguard.recorded';
        readonly safeguardId: string;
        readonly action: 'nudge';
        readonly reason: string;
        readonly message: UserProviderMessage;
      }
    | {
        readonly type: 'safeguard.recorded';
        readonly safeguardId: string;
        readonly action: 'terminate';
        readonly reason: string;
      }
  );

/** Records an interrupt request or resolution. @public */
export type InterruptRecordedEvent = LogEventBase & {
  readonly type: 'interrupt.recorded';
  readonly interruptId: InterruptId;
  readonly phase: 'requested' | 'resolved';
  readonly reason: string;
  readonly payload?: JsonValue;
};

/**
 * A recalled approval, spent durably before the effect it approves (D23, I13).
 *
 * The host writes `spent` inside a tool's `recall` and waits for it to persist before the tool is told the answer, so
 * a host that dies after the tool started its effect and before the call's output row leaves the answer spent: the
 * next incarnation never recalls it again. `released` hands the answer back when the recalling call threw, so it
 * produced no output and a retry recalls it rather than asking twice. A crash before `released` lands keeps it spent.
 *
 * @public
 */
export type ApprovalSpentEvent = LogEventBase & {
  readonly type: 'approval.spent';
  readonly phase: 'spent' | 'released';
  /** The interrupt whose answer was recalled. */
  readonly interruptId: InterruptId;
  /** The call that recalled it. */
  readonly toolCallId: ToolCallId;
  /** The key the call recalled under. */
  readonly approvalKey: string;
};

/**
 * The host-attested settlement of one turn, as the chat's own log carries it
 * (A4, D9, S9).
 *
 * The host — never the agent and never the client — records what a turn wrote,
 * so the fact reaches the client the way every other durable fact does: one
 * record in the chat's log, replayed on every reattach. **One schema on every
 * host**: `turn.machine` emits the same settlement in the browser worker, the
 * daemon, the Electron utility and the cloud, so a revision card is projected
 * from one shape wherever the turn ran.
 *
 * @public
 */
export type TurnFinalizedLogEvent = LogEventBase & {
  readonly type: 'turn.finalized';
  /** Stable user-message id of the turn this revision records. */
  readonly turnId: TurnId;
  readonly runId: StoredRunId;
  readonly chatId: ChatId;
  readonly projectId: Stored<ProjectId>;
  /** The checkout the turn ran on; absent when the host could not name one. */
  readonly checkoutId?: Stored<CheckoutId> | undefined;
  /** Absent when the turn changed nothing, so nothing was minted (I5). */
  readonly revisionId?: Stored<RevisionId> | undefined;
  /** The branch the checkout tracks, absent when it is detached. */
  readonly branch?: string | undefined;
  /** Paths that differ between the revision's first parent and the revision. */
  readonly changedPaths: readonly string[];
  /** Object id of the recorded **tree**, not of the revision that carries it. */
  readonly treeId?: Stored<TreeId> | undefined;
  readonly trigger: 'turn';
  /** Every lease on the checkout when the turn was placed (AC9). */
  readonly runIds: readonly StoredRunId[];
};

/** Host-confirmed first versioned file change through an admitted attempt's tools. @public */
export type TurnChangedLogEvent = LogEventBase & {
  readonly type: 'turn.changed';
  readonly turnId: TurnId;
  readonly chatId: ChatId;
  readonly attempt: number;
  readonly checkoutId: Stored<CheckoutId>;
};

/** A turn whose writes could not be merged into the checkout it ran on. @public */
export type TurnConflictedLogEvent = LogEventBase & {
  readonly type: 'turn.conflicted';
  readonly turnId: TurnId;
  readonly runId: StoredRunId;
  readonly chatId: ChatId;
  readonly checkoutId?: Stored<CheckoutId> | undefined;
};

/** A turn that ran and ended without a revision: no outcome is silent. @public */
export type TurnFailedLogEvent = LogEventBase & {
  readonly type: 'turn.failed';
  readonly turnId: TurnId;
  readonly runId: StoredRunId;
  readonly chatId: ChatId;
  readonly checkoutId?: Stored<CheckoutId> | undefined;
  readonly reason: string;
  /** Why, as a code the page phrases; `reason` is the diagnostic. */
  readonly code?: string | undefined;
};

/** A durable run lifecycle state. @public */
export type RunLifecycleState = 'admitted' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

/** Storage guarantee attached to the first lifecycle marker for each run. @public */
export const storageDurabilityClasses = [
  'exclusive-append',
  'stream-append',
  'transactional-rewrite',
  'ephemeral',
] as const;

/** Storage guarantee attached to the first lifecycle marker for each run. @public */
export type StorageDurabilityClass = (typeof storageDurabilityClasses)[number];

/** Provider-visible tool selection committed with one admission. @public */
export type AgentToolChoice = 'none' | 'auto' | 'any' | 'custom' | readonly string[];

/** Provider reasoning controls frozen with one admitted model row. @public */
export type ModelReasoningConfig = {
  readonly effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | undefined;
  readonly summary?: 'auto' | 'concise' | 'detailed' | undefined;
  readonly display?: 'summarized' | 'omitted' | undefined;
  readonly budgetTokens?: number | undefined;
  /**
   * The provider reads this model's effort from the transcript. Tau then appends the level as a turn of its own and
   * holds the request field still, so an effort change keeps the provider's prompt cache. A catalog fact per model;
   * absent, the effort rides the request field.
   */
  readonly effortInTranscript?: boolean | undefined;
  /**
   * What the provider does with a replayed reasoning block whose prefix changed since it was minted: `drop` leaves
   * it out and reports it, `refuse` fails the request. Set only for a model whose provider takes the control;
   * absent, nothing is sent and the provider's own default applies.
   */
  readonly replayBinding?: 'drop' | 'refuse' | undefined;
};

/** Model selection committed with one admission so takeover can resume it exactly. @public */
export type TurnModelConfig = {
  readonly id: string;
  readonly contextWindow: number;
  readonly maxTokens?: number | undefined;
  readonly providerKind?: ModelProviderKind | undefined;
  readonly cost?: ModelCostRates | undefined;
  readonly reasoning?: ModelReasoningConfig | undefined;
};

/**
 * The one durable shape every terminal-run reason uses.
 *
 * A coded transport refusal fills `code` and `status` too, and `details` when
 * the gateway attached structured fields; a host-level throw carries only
 * `message`. Older logs recorded either nothing or a bare `{ message }`, both
 * of which still parse.
 *
 * @public
 */
export type RunFailureDetail = {
  /** User-safe reason. */
  readonly message: string;
  /** Stable transport/gateway refusal code when the failure carried one. */
  readonly code?: string | undefined;
  /** HTTP status when the transport received one. */
  readonly status?: number | undefined;
  /**
   * Structured fields the coded refusal carried, such as an
   * `INSUFFICIENT_CREDIT` denial's required and available credit atoms.
   */
  readonly details?: Record<string, unknown> | undefined;
};

/**
 * Where a run's turn is placed: the placement of record, carried by attempt 1's `running` row (D9). The turn-settlement
 * work package owns its meaning; the log only carries it.
 *
 * @public
 */
export type TurnPlacement = {
  readonly checkoutId: Stored<CheckoutId>;
  readonly branch?: string | undefined;
  readonly baseRevisionId?: Stored<RevisionId> | undefined;
  readonly mode: 'direct' | 'candidate';
};

/** Records a run lifecycle transition. @public */
export type RunLifecycleEvent = LogEventBase & {
  readonly type: 'run.lifecycle';
  readonly state: RunLifecycleState;
  /** Attempt 1's `running` row only: the placement of record. A placement on any other row is ignored. */
  readonly placement?: TurnPlacement | undefined;
  readonly storageDurability?: StorageDurabilityClass | undefined;
  readonly detail?: RunFailureDetail | undefined;
  /**
   * The billing mode the run started under (`funded` or `unfunded`, D1, I3), on the `admitted` row, or on a `running`
   * row of a run admitted without one. Every attempt of the run keeps it. A string, not a union, for the reason
   * `stopReason` states: a value this build does not know is carried, and the run is refused rather than re-asked.
   */
  readonly deployment?: string | undefined;
  /**
   * Why the executor stopped, in its own vocabulary, on a terminal marker.
   *
   * A string, not a union: an external runner's reasons belong to the protocol
   * that produced them (ACP's `max_tokens`, `refusal`, `max_turn_requests`) and
   * extend without Tau's involvement, and D14 keeps an older reader able to read
   * a newer writer's value. It *narrows* {@link RunLifecycleState}, which cannot
   * say why a turn ended short, and never replaces it (V6).
   */
  readonly stopReason?: string | undefined;
};

/**
 * A live run's liveness signal (XD3, cross-device run fence): the device that holds the run appends one while the run
 * is admitted, running, or paused and held by an open session there, at most once per `runHeartbeatMilliseconds`, so
 * its newest `recordedAt` keeps advancing and the chat's ref keeps changing for every other device to see.
 *
 * It carries nothing else and changes nothing: no run bookkeeping, no history, no projection reads it. Only the fence
 * reads its `recordedAt`, through the run's newest row.
 *
 * @public
 */
export type RunHeartbeatEvent = LogEventBase & {
  readonly type: 'run.heartbeat';
};

/** Records one Tau-gateway invocation identity before any provider request. @public */
export type ModelInvocationPreparedEvent = LogEventBase & {
  readonly type: 'model.invocation-prepared';
  readonly attemptId: ModelAttemptId;
  readonly purpose: 'generation' | 'compaction';
  readonly modelId: ModelRouteId;
  /** The opaque account that funded the call; only that account may resolve it (RV5-F2). */
  readonly principal?: string | undefined;
};

/** Binds a prepared gateway attempt to the API-owned financial operation. @public */
export type ModelInvocationBoundEvent = LogEventBase & {
  readonly type: 'model.invocation-bound';
  readonly attemptId: ModelAttemptId;
  readonly operationId: Stored<CreditOperationId>;
  readonly status: 'pending' | 'terminal' | 'unavailable';
};

/**
 * The gateway's answer for one prepared model invocation (W11, D19), recorded by the host.
 *
 * Readers ship before any writer emits it (D16, CL-S12). A voided key was never admitted, so that branch carries no
 * operation and no charge. `chargedCreditAtoms` is a decimal string of credit atoms, `'0'` unless settled.
 *
 * @public
 */
export type ModelInvocationSettledEvent = LogEventBase & {
  readonly type: 'model.invocation-settled';
  readonly attemptId: ModelAttemptId;
} & (
    | {
        readonly outcome: 'settled' | 'released' | 'absorbed';
        readonly operationId: Stored<CreditOperationId>;
        readonly chargedCreditAtoms: string;
      }
    | { readonly outcome: 'voided' }
  );

/** Commits the exact retained history prefix and the next user message at turn start. @public */
export type TurnContextSnapshot = {
  readonly version: 1;
  readonly systemPrompt: string;
  readonly systemPromptBlocks?: readonly ModelSystemPromptBlock[] | undefined;
  readonly model?: TurnModelConfig | undefined;
  readonly toolChoice?: AgentToolChoice | undefined;
  readonly allowedTools?: readonly string[] | undefined;
  readonly snapshot?: JsonValue | undefined;
  readonly initialMessages: readonly UserProviderMessage[];
  readonly postCompactionMessages: readonly UserProviderMessage[];
};

/** Commits one user turn together with the exact model context derived for it. @public */
export type TurnHistoryProjectionCommittedEvent = LogEventBase & {
  readonly type: 'turn.history-projection-committed';
  readonly retainedMessageIds: readonly MessageId[];
  readonly message: UserProviderMessage;
  readonly context: TurnContextSnapshot;
};

/** Versioned vocabulary for one JSON object in the durable event log. @public */
export type AgentLogEvent =
  | MessageAppendedEvent
  | MessageEnvelopeReplacedEvent
  | HistoryCompactedEvent
  | HistoryRewoundEvent
  | SnapshotContextRefreshedEvent
  | SafeguardRecordedEvent
  | InterruptRecordedEvent
  | ApprovalSpentEvent
  | TurnChangedLogEvent
  | TurnFinalizedLogEvent
  | TurnConflictedLogEvent
  | TurnFailedLogEvent
  | RunLifecycleEvent
  | RunHeartbeatEvent
  | ModelInvocationPreparedEvent
  | ModelInvocationBoundEvent
  | ModelInvocationSettledEvent
  | TurnHistoryProjectionCommittedEvent;
