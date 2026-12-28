import type { EventLogAppender } from '#log/event-log-appender.js';
import type { ModelCostRates, StopReason, Usage } from '@earendil-works/pi-ai';
import type {
  JsonObject,
  JsonValue,
  LogEventBase,
  ModelReasoningConfig,
  ModelProviderKind,
  ModelSystemPromptBlock,
  ProviderMessage,
  RunLifecycleState,
  TurnConflictedLogEvent,
  TurnFailedLogEvent,
  TurnFinalizedLogEvent,
  TurnPlacement,
} from '#log/event-types.js';
import type { GatewayTurnLabels, InvocationResolution } from '#wire/gateway.js';
import type { PlacementRequestId } from '@taucad/project-core/placement-request-id';
import type { ModelAttemptId, InterruptId } from '#wire/ids.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import type { LeasedRunName, MessageId, ToolCallId, TurnId } from '@taucad/project-core/chat-history-id';
import type { CheckoutId } from '@taucad/project-core/checkout-id';
import type { CreditOperationId } from '@taucad/project-core/credit-operation-id';
import type { ModelRouteId } from '@taucad/project-core/model-route-id';
import type { Stored, StoredRunId } from '#wire/stored-ids.js';

/** W1: ordered, durable event-log port owned by the active host. @public */
export type DurableEventLog = EventLogAppender;

/**
 * How one call of a tool runs beside the other calls of its response.
 *
 * - `shared`: may overlap any other `shared` call. For a tool that changes nothing another call can observe.
 * - `exclusive`: runs alone, at its place in the order the model wrote the calls.
 * - `sequential`: as `exclusive`, and it never starts while its response is still arriving, nor does any call written
 *   after it. For a tool that puts something in front of the person or acts outside the project, which must not have
 *   run when the response is then stopped.
 *
 * @public
 */
export type HostToolExecutionMode = 'shared' | 'exclusive' | 'sequential';

/** Canonical tool definition presented to a model or harness. @public */
export type HostToolDefinition = {
  /** Stable tool name. */
  readonly name: string;
  /** Model-facing purpose and usage boundary. */
  readonly description: string;
  /** JSON Schema object for tool input. */
  readonly inputSchema: JsonObject;
  /**
   * How a call runs beside the other calls of its response. The host gives a response's calls the results they
   * would have if run one at a time in the order written: a call starts when every earlier call it may not overlap
   * has settled, and two calls overlap only when both are `shared`. `sequential` when absent, so a tool that says
   * nothing is never assumed safe to overlap or to start early.
   *
   * It is data on the definition, not a registry method, so a registry rebuilt from `list` and `invoke` keeps it.
   */
  readonly executionMode?: HostToolExecutionMode | undefined;
};

/** One normalized streaming event from the model transport. @public */
export type ModelStreamEvent =
  | { readonly type: 'text-start'; readonly contentIndex: number }
  | { readonly type: 'text-delta'; readonly contentIndex?: number | undefined; readonly text: string }
  | { readonly type: 'text-end'; readonly contentIndex: number; readonly content: string }
  | { readonly type: 'thinking-start'; readonly contentIndex: number }
  | {
      readonly type: 'thinking-delta';
      readonly contentIndex?: number | undefined;
      readonly text: string;
    }
  | { readonly type: 'thinking-end'; readonly contentIndex: number; readonly content: string }
  | { readonly type: 'thinking-signature'; readonly contentIndex: number; readonly signature: string }
  | {
      readonly type: 'message-metadata';
      readonly metadata: NonNullable<ProviderMessage['metadata']>;
    }
  | {
      readonly type: 'tool-input-start';
      readonly contentIndex?: number | undefined;
      readonly toolCallId: ToolCallId;
      readonly toolName: string;
    }
  | {
      readonly type: 'tool-input-delta';
      readonly contentIndex: number;
      readonly toolCallId: ToolCallId;
      readonly toolName: string;
      readonly delta: string;
    }
  | {
      readonly type: 'tool-input';
      readonly contentIndex?: number | undefined;
      readonly toolCallId: ToolCallId;
      readonly toolName: string;
      readonly input: JsonValue;
      readonly thoughtSignature?: string | undefined;
    }
  | { readonly type: 'usage'; readonly usage: Usage }
  | { readonly type: 'completed'; readonly stopReason: StopReason };

/** Non-durable model output projected only while its run is live. @public */
type AgentLiveEventBase = {
  readonly chatId: ChatId;
  readonly runId: StoredRunId;
  readonly messageId: MessageId;
  readonly contentIndex: number;
};

/** Non-durable model output projected only while its run is live. @public */
export type AgentLiveEvent =
  | (AgentLiveEventBase & { readonly type: 'text-start'; readonly phase?: string | undefined })
  | (AgentLiveEventBase & {
      readonly type: 'text-delta';
      /** Explicit provider message phase; absent means unknown. */
      readonly phase?: string | undefined;
      readonly delta: string;
      /** UTF-16 offset in this block, for reconciliation with durable checkpoints. */
      readonly offset?: number | undefined;
    })
  | (AgentLiveEventBase & { readonly type: 'text-end'; readonly content: string; readonly phase?: string | undefined })
  | (AgentLiveEventBase & {
      readonly type: 'thinking-start';
      readonly timestamp?: number | undefined;
      readonly reasoningSummary?: string | undefined;
    })
  | (AgentLiveEventBase & {
      readonly type: 'thinking-delta';
      /** Latest provider-declared reasoning summary, never inferred from thought formatting. */
      readonly reasoningSummary?: string | undefined;
      readonly delta: string;
      /** UTF-16 offset in this block, for reconciliation with durable checkpoints. */
      readonly offset?: number | undefined;
    })
  | (AgentLiveEventBase & {
      readonly type: 'thinking-end';
      readonly reasoningSummary?: string | undefined;
      readonly content: string;
      readonly timestamp?: number | undefined;
    })
  | (AgentLiveEventBase & {
      readonly type: 'tool-input-start';
      readonly toolCallId: ToolCallId;
      readonly toolName: string;
    })
  | (AgentLiveEventBase & {
      readonly type: 'tool-input-delta';
      readonly toolCallId: ToolCallId;
      readonly toolName: string;
      readonly delta: string;
    })
  | (AgentLiveEventBase & {
      readonly type: 'tool-input-end';
      readonly toolCallId: ToolCallId;
      readonly toolName: string;
      readonly input: JsonValue;
    })
  | (AgentLiveEventBase & {
      readonly type: 'tool-output-update';
      readonly toolCallId: ToolCallId;
      readonly toolName: string;
      readonly output: JsonValue;
      readonly isError: boolean;
    });

/** One live event before its chat/run identity is attached. @public */
export type AgentLiveEventPayload = AgentLiveEvent extends infer Event
  ? Event extends AgentLiveEvent
    ? Omit<Event, 'chatId' | 'runId'>
    : never
  : never;

/** Complete input for one model stream. @public */
export type ModelStreamRequest = {
  /** Durable caller identity for this one Tau gateway invocation. */
  readonly attemptId: ModelAttemptId;
  /**
   * The chat this invocation belongs to, for the gateway's spend attribution.
   * Per request rather than per transport: one transport serves every chat in a
   * worker. Absent when the caller has no chat identity to give.
   */
  readonly chatId?: ChatId | undefined;
  /** Why this distinct provider invocation exists. */
  readonly invocationPurpose: 'generation' | 'compaction';
  /**
   * Which step of its user turn a generation is, and the pause before the turn, for the gateway's turn-step series.
   * Sent as the `x-tau-turn-step` and `x-tau-turn-gap` headers, never in the body, so the prompt bytes and the
   * billing request digest are the same with or without it. Absent on a compaction and from a caller that does not
   * track turns; the gateway then records no turn labels for the call.
   */
  readonly turn?: GatewayTurnLabels | undefined;
  /**
   * The kernel the run targets, for the gateway's `x-tau-kernel` label (LW17): read from the turn's snapshot, so it is
   * per run while the composition's other labels are per host. An observability label only, sent as a header and only
   * when the composition names its host. Absent when the snapshot names no kernel.
   */
  readonly kernel?: string | undefined;
  /** Called after the response header is validated and before its stream is consumed. */
  readonly onInvocationBound?: ((binding: ModelInvocationBinding) => Promise<void>) | undefined;
  /** Gateway or local-provider model identity. */
  readonly modelId: ModelRouteId;
  /** Catalog pricing in dollars per million tokens. */
  readonly modelCost?: ModelCostRates | undefined;
  /** Catalog-resolved provider identity; transports must reject unsupported wires. */
  readonly providerKind?: ModelProviderKind | undefined;
  /** Effective catalog reasoning controls frozen at admission. */
  readonly reasoning?: ModelReasoningConfig | undefined;
  /** Requested output-token ceiling; the gateway clamps it to the catalog and remaining context. */
  readonly maxTokens?: number | undefined;
  /** Catalog context window of the selected model, in tokens. */
  readonly contextWindow?: number | undefined;
  /** System instruction supplied before provider history. */
  readonly systemPrompt: string;
  /** Optional cache-aware structure for the same prompt; pi continues to consume `systemPrompt`. */
  readonly systemPromptBlocks?: readonly ModelSystemPromptBlock[] | undefined;
  /** Provider-normalized history rebuilt from W1. */
  readonly messages: readonly ProviderMessage[];
  /**
   * Documents whose bytes this request carries, keyed by the lowercase hex
   * SHA-256 each `⟃tau:document:<sha256>⟄` sentinel text block in `messages`
   * names (D15). A transport replaces every sentinel with its provider's native
   * document block and must refuse a sentinel it cannot resolve (D21). Absent
   * when no message references a document.
   */
  readonly documents?: ReadonlyMap<string, MaterializedDocument> | undefined;
  /** Canonical tools available for this request. */
  readonly tools: readonly HostToolDefinition[];
  /** Cancels provider work and transport reads. */
  readonly signal: AbortSignal;
};

/**
 * One document's bytes, read for a single model request and never persisted (D15).
 *
 * @public
 */
export type MaterializedDocument = {
  /** The document's bytes, base64-encoded without a `data:` prefix. */
  readonly data: string;
  /** The media type the durable `file-ref` recorded, e.g. `application/pdf`. */
  readonly mediaType: string;
  /** The user-facing name the durable `file-ref` recorded, when it recorded one. */
  readonly filename?: string | undefined;
};

/** Input for one invocation resolution. The signal cancels the lookup, not the attempt. @public */
export type InvocationResolutionRequest = {
  /** The prepared attempt's id, the gateway's attempt key. */
  readonly attemptId: ModelAttemptId;
  /** Cancels the lookup; a `TimeoutError` reason answers `unavailable`, any other reason rethrows. */
  readonly signal: AbortSignal;
};

/**
 * Whether this transport's calls are funded by Tau's gateway ledger (library-API §11: one facet, not optional methods).
 * A self-host transport is `unfunded`; the host refuses a chat whose attempts were funded elsewhere
 * (`MODEL_ATTEMPT_OTHER_ACCOUNT`) and never resolves them.
 *
 * @public
 */
export type InvocationFunding =
  | { readonly type: 'unfunded' }
  | {
      readonly type: 'funded';
      /** Whether this provider/model selection uses Tau's funded gateway. */
      usesBillingAttempt(providerKind: ModelProviderKind | undefined): boolean;
      /**
       * Two-way lookup: the gateway voids an unknown key before answering `voided` (GI-R3). A sign-in failure throws
       * `UNAUTHENTICATED` as `stream` does; an answer this build cannot read throws `MALFORMED_RESPONSE`.
       */
      resolveInvocation(request: InvocationResolutionRequest): Promise<InvocationResolution>;
      /**
       * The signed-in account the gateway charges (W7 RA-S11, `MODEL_ATTEMPT_OTHER_ACCOUNT`); `undefined` means
       * unknown, so the host cannot check the attempt's account.
       */
      principal(): Promise<string | undefined>;
    };

/**
 * The billing mode one run starts under, recorded on its `run.lifecycle` row as `deployment` and kept by every attempt
 * of the run (I3). @public
 */
export type RunBillingMode = 'funded' | 'unfunded';

/**
 * What a host's deployment port answers for the transport's API origin (D1). `unfunded` only for an explicit answer
 * (I2); `unknown` for anything else, which ends the run `DEPLOYMENT_UNKNOWN` before any model call (I1). @public
 */
export type DeploymentModeAnswer = RunBillingMode | 'unknown';

/**
 * A transport whose billing layer is chosen per run from the API's deployment answer (D1). The run's owner resolves the
 * mode at admission, records it, and drives the run on {@link ModelDeployment.forRun}'s transport. @public
 */
export type ModelDeployment = {
  /**
   * Ask the host's deployment port, bounded at 10 s. A port that throws, answers outside the vocabulary, passes the
   * bound or is stopped through `signal` answers `unknown`.
   */
  resolve(signal?: AbortSignal): Promise<DeploymentModeAnswer>;
  /** The transport every call of a run under this mode uses; it carries no `deployment` of its own. */
  forRun(mode: RunBillingMode): ModelTransport;
};

/** W3: bearer/local model boundary with normalized streaming and usage. @public */
export type ModelTransport = {
  /** Whether Tau's gateway ledger funds this transport's calls, and how an attempt is resolved (GI-S4, RA-S11). */
  readonly funding: InvocationFunding;
  /**
   * Present when the billing layer follows the deployment answer per run (D1). Such a transport's own `funding` is the
   * funded facet, so attempts an earlier funded run left are still resolved; its own `stream` refuses
   * `DEPLOYMENT_UNKNOWN`, since a call is made only on a run's {@link ModelDeployment.forRun} transport.
   */
  readonly deployment?: ModelDeployment | undefined;
  /** Start one provider stream. */
  stream(request: ModelStreamRequest): AsyncIterable<ModelStreamEvent>;
};

/**
 * The API-owned operation a funded call was bound to, read off the accepted response. Bind is its only producer, so
 * it carries no status: the bound row writes `pending` for older readers (GI-R6, gi-surface-trim). @public
 */
export type ModelInvocationBinding = {
  readonly operationId: Stored<CreditOperationId>;
};

/** Input for one direct in-host tool dispatch. @public */
export type HostToolInvocation = {
  /** Stable model-issued tool-call identity. */
  readonly toolCallId: ToolCallId;
  /** Registered tool name. */
  readonly toolName: string;
  /** Validated tool input. */
  readonly input: JsonValue;
  /** Cancels the active tool operation. */
  readonly signal: AbortSignal;
  /** Forward a genuine partial result produced by the executing registry. */
  readonly onUpdate?: ((result: HostToolResult) => void) | undefined;
  /**
   * The run this call serves, when one owns it.
   *
   * A registry that roots a turn somewhere other than the host's own workspace
   * — a candidate revision's checkout (V19) — has no other way to tell which
   * turn is calling: one registry serves every concurrent run. Absent for a
   * dispatch that belongs to no Tau run, such as an MCP call from an external
   * adapter, which is served at the workspace root.
   */
  readonly runId?: StoredRunId | undefined;
  /**
   * Ask the person for a durable approval, or read the one they already gave (D5).
   *
   * Optional, unlike the rest of the invocation: one registry serves runs under
   * hosts that cannot pause a run — an API-coordinated run, an MCP call from an
   * external adapter — and a tool that needs consent under such a host hands
   * its record back `awaiting-approval` for the person to answer in Tau's own
   * surface, rather than failing or, worse, proceeding.
   */
  readonly approve?: HostToolApproval | undefined;
  /**
   * The share of the current batch's aggregate tool-result budget this call may spend (regression review R4).
   *
   * A session sets it so a fan-out of parallel calls cannot put more than the batch budget into context at once. A
   * registry that can retain a complete result where the model can read it back asks `admit` for the result's size,
   * and on refusal retains the result and `charge`s only the preview it returns. Absent, only the registry's own
   * per-tool limits apply.
   */
  readonly resultBudget?: HostToolResultBudget | undefined;
};

/**
 * One batch's aggregate tool-result budget, in serialized characters (regression review R4).
 *
 * @public
 */
export type HostToolResultBudget = {
  /**
   * Reserve room for a result of this size.
   *
   * @param characters - The result's serialized length.
   * @returns `true` when it fits and is now counted; `false` when it would overrun the batch, and nothing is counted.
   */
  admit(characters: number): boolean;
  /**
   * Count characters that are going into context regardless, such as the preview of a retained result.
   *
   * @param characters - The serialized length that reaches the model.
   */
  charge(characters: number): void;
};

/**
 * One durable approval a tool asks of the person before an effect it must not
 * take alone — a physical print, a paid job (D5).
 *
 * Under a Tau host the request is the run's native durable interrupt: asking
 * records `interrupt.recorded` and pauses the run, which ends this attempt (D10,
 * TS-R10), so the call never returns an answer; it rejects as the attempt is
 * aborted. The person's decision resolves the interrupt and reaches the
 * registry's `answerApproval` at once; the run continues as its next attempt,
 * which is told the answer, and a call asking again under the same key reads it
 * through `recall`. A denial ends the paused run (`resolved`, `cancelled`).
 *
 * The whole resolution, not just its outcome: a request that offered options is
 * answered by one of them, and re-deriving the choice from `approved` would
 * substitute the host's guess for the human's decision.
 *
 * A host that asks through another app (an MCP client's form) rejects with code
 * `APPROVAL_UNAVAILABLE` when that app could not ask: no person answered, so the
 * tool hands its record back `awaiting-approval`, as under a host without one.
 *
 * @public
 */
export type HostToolApproval = ((request: {
  /** Names what is being approved across attempts: the next attempt recalls it by this key. */
  readonly key?: string | undefined;
  readonly prompt: string;
  readonly payload?: JsonObject | undefined;
}) => Promise<InterruptResolution>) & {
  /**
   * The person's answer to this run's request under `key`, until a call recalls it: the recalling call spends it.
   *
   * @param key - The key the request was asked under.
   * @returns The payload that was asked and its resolution, or `undefined` when none is waiting to be used.
   */
  readonly recall?: ((key: string) => Promise<HostToolApprovalRecord | undefined>) | undefined;
};

/** A resolved approval a tool asked for, as its next attempt recalls it. @public */
export type HostToolApprovalRecord = Readonly<{
  /** The payload the request carried. */
  payload: JsonObject;
  resolution: InterruptResolution;
}>;

/** Normalized result of one tool dispatch. @public */
export type HostToolResult = {
  /** Complete JSON-safe tool output retained by W1. */
  readonly content: JsonValue;
  /** Whether the tool completed with a model-visible failure. */
  readonly isError: boolean;
  /**
   * The recalled approval this call used (D5). The host sets it and records it on the call's output row, so one
   * answer is spent by the call that recalled it and by no other.
   */
  readonly approval?: Readonly<{ interruptId: InterruptId }> | undefined;
};

/**
 * A person's answer to an approval a registry's tool asked for (D5), as the host hands it back to that registry.
 *
 * @public
 */
export type HostToolApprovalAnswer = Readonly<{
  /** The tool that asked. */
  toolName: string;
  /** The payload its request carried. */
  payload: JsonObject;
  /** The answer: `approved`, `denied`, or `cancelled` with the run. */
  resolution: InterruptResolution;
}>;

/** W4: canonical schemas plus direct environment-owned tool dispatch. @public */
export type ToolRegistry = {
  /**
   * Act on the person's answer to an approval one of these tools asked for (D5).
   *
   * The host calls it when the answer is recorded (`resolve-interrupt`, or `cancel` of the paused run), so what the
   * tool guards (a print request) follows the chat's answer whether or not the run continues. It must be idempotent:
   * the answer may also reach the tool through `recall` when the run continues.
   */
  readonly answerApproval?: ((answer: HostToolApprovalAnswer) => Promise<void>) | undefined;
  /** Return every tool currently visible to the run. */
  list(): readonly HostToolDefinition[];
  /** Validate and dispatch one tool invocation. */
  invoke(invocation: HostToolInvocation): Promise<HostToolResult>;
};

/** Durable interrupt or approval request presented outside the harness. @public */
export type InterruptRequest = {
  /** Stable interrupt identity. */
  readonly interruptId: InterruptId;
  /** Run paused by this interrupt. */
  readonly runId: StoredRunId;
  /** Reason the host paused. */
  readonly kind: 'approval' | 'operator' | 'safeguard';
  /** User-facing request text. */
  readonly prompt: string;
  /** Optional structured context for the presenter. */
  readonly payload?: JsonValue | undefined;
};

/** Durable resolution supplied to a paused run. @public */
export type InterruptResolution = {
  /** Interrupt being resolved. */
  readonly interruptId: InterruptId;
  /** Operator or policy decision. */
  readonly outcome: 'approved' | 'denied' | 'cancelled';
  /**
   * The exact option the decider chose, when the request offered a list.
   *
   * An outcome is not a choice: an ACP permission request may offer both
   * "allow once" and "allow always", and re-deriving one from `approved`
   * substitutes the host's guess for the human's decision.
   */
  readonly optionId?: string | undefined;
  /** Optional structured response. */
  readonly payload?: JsonValue | undefined;
};

/** Immutable identity and current state of one admitted run. @public */
export type HostRun = {
  /** Conversation identity whose workspace log owns the run. */
  readonly chatId: ChatId;
  /** Client-generated execution identity. */
  readonly runId: StoredRunId;
  /** User-message identity that serves as the turn id. */
  readonly turnId: TurnId;
  /** Current durable lifecycle state. */
  readonly state: RunLifecycleState;
};

/** Structured model-transport refusal retained on a failed run. @public */
export type HostRunFailure = {
  /** Stable transport/provider refusal code. */
  readonly code: string;
  /** User-safe failure detail. */
  readonly message: string;
  /** HTTP status when the transport received one. */
  readonly status?: number | undefined;
  /**
   * Structured fields the refusal carried, such as an `INSUFFICIENT_CREDIT`
   * denial's required and available credit atoms. Owned by the code, so it
   * travels opaquely to whichever surface renders the refusal.
   */
  readonly details?: Record<string, unknown> | undefined;
};

/** Browser-safe snapshot returned by the run host. @public */
export type HostRunSnapshot = HostRun & {
  /** Current provider history rebuilt from the event log. */
  readonly messages: readonly ProviderMessage[];
  /** Typed model refusal, when the failed run originated at the transport boundary. */
  readonly failure?: HostRunFailure | undefined;
};

/**
 * One attempt of one agent run against one checkout (I9, D15). `turnId` is the user message id. The run is a run name: a
 * run id, or the legacy run id a run an earlier build admitted carries (`req_…`), whose lease still settles. @public
 */
export type TurnAttemptKey = Readonly<{ chatId: ChatId; turnId: TurnId; runId: LeasedRunName; attempt: number }>;

/**
 * An attempt key as the placement answers it. The placement stores the key in its lease records and `@taucad/revisions`
 * parses their chat, turn and run ids, but a placement across a channel answers them as text, so they are text here: a
 * consumer reads them against the attempt it asked about, or parses them and leaves the one lease that does not parse.
 *
 * @public
 */
export type PlacedAttemptKey = {
  readonly [Field in keyof TurnAttemptKey]: Field extends 'chatId' | 'turnId' | 'runId'
    ? string
    : TurnAttemptKey[Field];
};

/** What every verb that addresses one attempt takes: the request id every answer echoes (D14), and the key. @public */
export type TurnAttemptInput = Readonly<{ requestId: PlacementRequestId; key: TurnAttemptKey }>;

/** `admit`: lease the attempt, pre-mint a dirty base, and hand out its tools. @public */
export type TurnAdmitInput = TurnAttemptInput &
  Readonly<{
    /** The person's placement choice (TS-R12). Absent: the chat record's checkout, then the live one. */
    checkoutId?: Stored<CheckoutId> | undefined;
    /** The text of the person's request, which titles the attempt's result in History (Q9). */
    request?: string | undefined;
  }>;

/** `complete`: settle the attempt. `cut` is true for every attempt that executed, whatever its outcome (TS-R11). @public */
export type TurnCompleteInput = TurnAttemptInput & Readonly<{ cut: boolean }>;

/** `reconcile`: list the lease records of the project, or of one chat. @public */
export type TurnReconcileInput = Readonly<{ requestId: PlacementRequestId; chatId?: ChatId | undefined }>;

/** `publish`: record one chat's log in its ref now, so the other devices see its run (XD3). @public */
export type TurnPublishInput = Readonly<{ requestId: PlacementRequestId; chatId: ChatId }>;

/** `settlements`: a listen that replays every unacknowledged fact on subscribe. @public */
export type TurnSettlementsInput = Readonly<{ signal: AbortSignal }>;

/**
 * Where an attempt runs (TS-S0's `TurnPlacement`, renamed so it does not collide with the log's placement record,
 * which this package already exports as `TurnPlacement`). The record part is what attempt 1's `running` row stores.
 *
 * @public
 */
export type TurnPlacementGrant = TurnPlacement &
  Readonly<{
    /** Where the attempt's files are rooted in this host's namespace (an external agent's cwd). */
    root: string;
    /** The attempt's tools over that root. `complete`, `abandon` and the session fence revoke them. */
    tools: ToolRegistry;
  }>;

/** One settlement row as the port publishes it: a `turn.*` body keyed by run and attempt. @public */
export type TurnSettlementRow = Readonly<{ runId: StoredRunId; attempt: number }> &
  (
    | Omit<TurnFinalizedLogEvent, keyof LogEventBase>
    | Omit<TurnConflictedLogEvent, keyof LogEventBase>
    | (Omit<TurnFailedLogEvent, keyof LogEventBase> & Readonly<{ code?: string | undefined }>)
  );

/** A settlement row as the placement answers it: its chat and turn ids are text, as in {@link PlacedAttemptKey}. @public */
export type PlacedSettlementRow = TurnSettlementRow extends infer Row
  ? Row extends unknown
    ? Omit<Row, 'chatId' | 'turnId'> & Pick<PlacedAttemptKey, 'chatId' | 'turnId'>
    : never
  : never;

/**
 * An answer to one port request. A refusal is data; a dead session rejects instead. Its `requestId` echoes the
 * request's.
 *
 * @public
 */
export type TurnPlacementAnswer<Result extends Record<string, unknown>, Code extends string> =
  | (Readonly<{ requestId: PlacementRequestId; status: 'applied' | 'replayed' }> & Result)
  | Readonly<{
      requestId: PlacementRequestId;
      status: 'refused';
      code: Code;
      /** Names the recovery. */
      message: string;
      details?: Readonly<Record<string, unknown>> | undefined;
    }>;

/** What the root publishes. Delivery is at least once; M1's append is idempotent per key (TS-R18). @public */
export type TurnPlacementFact =
  /** The admitted tools changed a versioned file in this attempt. */
  | Readonly<{ kind: 'changed'; key: PlacedAttemptKey; checkoutId: Stored<CheckoutId> }>
  | Readonly<{ kind: 'settled'; key: PlacedAttemptKey; row: PlacedSettlementRow }>
  /** A lease this session did not admit refused one of its operations (TS-R16, TS-R17). */
  | Readonly<{ kind: 'leaseHeld'; key: PlacedAttemptKey; checkoutId: Stored<CheckoutId> }>;

type NoResult = Readonly<Record<never, never>>;

/**
 * The host's placement and settlement port (D9, TS-S0 consumer-port). One instance per project (I23). M1 drives its
 * order: `admit` after the intent row, `complete` after the ending row, `abandon` at the stop bound and on fencing,
 * `acknowledge` after the `turn.*` row. Function-typed properties, so an adapter's drifted input is caught.
 *
 * @public
 */
export type TurnPlacementPort = Readonly<{
  admit: (
    input: TurnAdmitInput,
  ) => Promise<
    TurnPlacementAnswer<
      Readonly<{ placement: TurnPlacementGrant }>,
      | 'CHECKOUT_UNKNOWN'
      | 'BRANCH_UNAVAILABLE'
      | 'CHECKOUT_CONFLICT'
      | 'BASE_CUT_FAILED'
      | 'TURN_ALREADY_LEASED'
      | 'REVISIONS_UNAVAILABLE'
      | 'SESSION_FENCED'
    >
  >;
  complete: (
    input: TurnCompleteInput,
  ) => Promise<
    TurnPlacementAnswer<NoResult, 'TURN_UNKNOWN' | 'CUT_FAILED' | 'LEASE_HELD_ELSEWHERE' | 'SESSION_FENCED'>
  >;
  abandon: (input: TurnAttemptInput) => Promise<TurnPlacementAnswer<NoResult, 'TURN_UNKNOWN' | 'SESSION_FENCED'>>;
  reconcile: (
    input: TurnReconcileInput,
  ) => Promise<
    TurnPlacementAnswer<
      Readonly<{ held: ReadonlyArray<Readonly<{ key: PlacedAttemptKey; checkoutId: Stored<CheckoutId> }>> }>,
      'REVISIONS_UNAVAILABLE' | 'SESSION_FENCED'
    >
  >;
  settlements: (input: TurnSettlementsInput) => AsyncIterable<TurnPlacementFact>;
  acknowledge: (
    input: TurnAttemptInput,
  ) => Promise<TurnPlacementAnswer<NoResult, 'LEASE_HELD_ELSEWHERE' | 'REVISIONS_BUSY' | 'SESSION_FENCED'>>;
  /**
   * Record the chat's log in its ref now, for a live run (XD3), so another device that syncs sees the run is still
   * live. An offline remote queues the push. Refused `CHAT_NOT_SHARED` where the project syncs with no remote: no other
   * device reads the chat, and the host then writes no `run.heartbeat` row, which builds older than XD3 read as an
   * opaque row of the run. Absent on an older session.
   */
  publish?:
    | ((input: TurnPublishInput) => Promise<TurnPlacementAnswer<NoResult, 'SESSION_FENCED' | 'CHAT_NOT_SHARED'>>)
    | undefined;
  /**
   * Pull the project's remote now (XD3, rounds 18 and 19): another device's run on the chat has been quiet here a
   * while, and only pulls show whether it stayed quiet there (`foreignRunStanding`). Answered once asked,
   * not once pulled. Refused `CHAT_NOT_SHARED` where this device cannot pull the chat (round 27: chat sync is off, the
   * project has no remote, or this device has no record identity to read chats with): no pull can then show the run
   * abandoned, so it no longer holds the chat here. Absent on an older session, which pulls only when it opens, pushes
   * or hears the remote move.
   */
  pull?:
    | ((input: TurnPublishInput) => Promise<TurnPlacementAnswer<NoResult, 'SESSION_FENCED' | 'CHAT_NOT_SHARED'>>)
    | undefined;
}>;

/** A launcher live delta qualified by its emitting writer incarnation. @public */
export type SourceLiveEvent = AgentLiveEvent & { readonly sourceGeneration: string };
