/**
 * `acpSession` — one vendor ACP session, from the adapter's spawn to its exit (W10 EA-S5).
 *
 * One child per key (`${agentId}:${chatId}`) of the parent `acpSessions`. It
 * restores the session (resume, else load, else create), lends itself to one
 * turn at a time, and closes through **one ladder**: `session/close` when the
 * agent advertises it (E13), SIGTERM to the adapter's process group, SIGKILL
 * after E17, and the E18 backstop, which kills again before it ends the state
 * (EA-R7). A cancel is settled, not assumed: the turn is answered after the
 * vendor's own answer or, past E22, from `closed`, after SIGKILL (EA-R8).
 *
 * The machine is pure. Its effects are four provided actors:
 * - `adapterConnection` (root): the adapter's process group and ACP
 *   connection; frames in and out, SIGTERM and SIGKILL on command.
 * - `lentTurn` (`busy`): the lent turn's seams — the MCP binding, the log
 *   projection (its text checkpoint is E23), approvals, logins, file requests,
 *   and `remember`. The seams are looked up by request id, so no function
 *   enters context (MC-R5).
 * - `publishSkills` (`starting`): the skill publication's directories.
 * - `persistPresentation` (`idle.persisting`): one presentation write between turns.
 *
 * Reports go to `parentRef` (MC-R11) or, with no parent, are emitted: `opened`,
 * `turnEnded` and, from the final state, `closed`.
 */

import { permissionReadbackCapability, supportsPermissionReadback } from '#acp/provider-permission.js';
import type { GrokQuestionRequest, GrokQuestionResponse } from '#acp/grok-questions.js';
import { withGrokModels } from '#acp/grok-models.js';
import { modeDecisionOf, modeOptionOf, modeValuesOf, planModeId, withoutPlanModes } from '#acp/acp-modes.js';
import { knownModelsField, knownModelsOf, listedModelsOf, modelStepOf } from '#acp/acp-model-resolution.js';
import { carriesReplyStyle, replyStyleSessionField } from '#acp/reply-style.js';
import type { ModeDecision } from '#acp/acp-modes.js';
import { createAsyncLogic, createCallbackLogic, setup, types } from 'xstate';
import type { AnyActorRef } from 'xstate';
import type {
  AgentRequestParamsByMethod,
  AgentRequestResponsesByMethod,
  ClientRequestParamsByMethod,
  ClientRequestResponsesByMethod,
  ContentBlock,
  McpServer,
  SessionConfigOption,
  SessionUpdate,
  Usage as AcpUsage,
} from '@agentclientprotocol/sdk';

import type { JsonObject, JsonValue } from '@taucad/agent-host';
import type { AcpSessionId, AgentHostId, ExternalAgentStop, MessageId } from '@taucad/agent-host/wire';

import {
  advertised,
  airSessionFailureOf,
  asJson,
  asRecord,
  authRequiredCode,
  claudeLimitReset,
  clientCapabilities,
  codexLimitReset,
  confirmedConfiguration,
  emptySessionPresentation,
  isPresent,
  limitWithReset,
  loginOf,
  modelChoice,
  presentationAfter,
  promptUsageOf,
  protocolVersion,
  providerSentence,
  recoverableSessionLoss,
  agentsDirectoryOf,
  agentsSkillsDirectoryOf,
} from '#acp/session.js';
import type { AcpAgentFacts, AcpLimitReset, AcpSessionFailure, AcpSessionPresentation } from '#acp/session.js';
import type { AcpAdapter } from '#acp/registry.js';
import {
  grokAutoAvailability,
  grokControlOptions,
  grokControlsSupported,
  grokPermissionConfigId,
  grokPermissionMetadata,
  grokPermissionModeOf,
  grokPermissionNotification,
  grokPlanningConfigId,
  grokPlanningRequest,
} from '#acp/grok-controls.js';
import type { GrokNotification } from '#acp/grok-notifications.js';
import { grokFailureOf } from '#acp/grok-notifications.js';
import { grokPromptUsageOf } from '#acp/grok-usage.js';
import type { GrokPromptUsage } from '#acp/grok-usage.js';
import {
  busyContextSchema,
  closingContextSchema,
  childContextSchema as contextSchema,
  childEventSchemas as eventSchemas,
  parseAcpSessionId,
  reportSchemas,
} from '#acp/acp-machine-schemas.js';
import type { AcpBusyContext, AcpSessionContext, AcpSessionEvent } from '#acp/acp-machine-schemas.js';
import type { AcpRequestId } from '#host-ids.js';

/** E16: milliseconds the adapter has to spawn, initialize and restore before it is closed. */
export const acpStartTimeout = 30_000;
/** E13: milliseconds `session/close` is waited on before the ladder signals the group. */
export const sessionCloseTimeout = 2000;
/** E17: milliseconds from SIGTERM to SIGKILL of the adapter's process group. */
export const acpKillGrace = 2000;
/** E18: milliseconds `closing.terminating` may last; its handler kills again, then ends it. */
export const acpTerminateBackstop = 5000;
/** E22: milliseconds a cancelled turn waits for the vendor to settle its outstanding call. */
export const acpCancelSettleTimeout = 2000;
/**
 * E42: milliseconds the host's own drain may take in `busy.flushing`, and again in `busy.recording`, before the turn
 * ends from `closed`. With E22 before it and the close ladder after it (E13, E18), a stopped turn is answered within
 * 29 s whatever the vendor or the host's storage does: inside the 30 s the agent host gives a Tau driver to stop.
 */
export const acpDrainTimeout = 10_000;

/** The `AcpSessions.tla` action a transition refines (MC-R27). */
export type AcpSessionsAction =
  | 'Prewarm'
  | 'Acquire'
  | 'Opened'
  | 'Bound'
  | 'PromptAnswered'
  | 'TurnEnded'
  | 'IdleExpired'
  | 'CloseChat'
  | 'AdapterExited'
  | 'Cancel'
  | 'CancelBinding'
  | 'CancelSettled'
  | 'CancelTimedOut'
  | 'DrainTimedOut'
  | 'Dequeued'
  | 'CancelQueued'
  /** A step that leaves the spec's abstraction unchanged (the spec's `Stutter`). */
  | 'Stutter'
  /** A path the spec does not model: a fault, an adapter crash, a vendor refusal (the spec's `Unmodelled`). */
  | 'Unmodelled';

/** A refusal or failure, JSON-safe, as a run records it. */
export type AcpFailure = {
  readonly code: string;
  readonly message: string;
  readonly details?: JsonObject | undefined;
  readonly login?: JsonObject | undefined;
};

/** How a lent turn ended. */
export type AcpTurnResult =
  | { readonly ok: true; readonly stopReason: string; readonly title?: string | undefined }
  | { readonly ok: false; readonly failure: AcpFailure };

/** One turn lent to a resting (or opening) child. */
export type AcpLend = {
  /** `${runId}:${attempt}` (D15): the settlement and every cancel name it. */
  readonly requestId: AcpRequestId;
  readonly model?: string | undefined;
  readonly configuration?: Readonly<Record<string, string | boolean>> | undefined;
  /** The prompt for the session the record names, and for any other (a fresh one carries Tau's context). */
  readonly prompt: {
    readonly reattached?: readonly ContentBlock[] | undefined;
    readonly fresh?: readonly ContentBlock[] | undefined;
  };
  /** The chat's record as the turn read it: its session id, title and limit. */
  readonly record?: JsonObject | undefined;
};

/** What a child is spawned with, besides its first lend. */
export type AcpOpening = {
  /** Admitted placement identity; configuration never crosses hosts. */
  readonly hostId?: AgentHostId | undefined;
  readonly adapter: AcpAdapter;
  readonly cwd: string;
  readonly mcpServers: readonly McpServer[];
  /** The session the record names, to resume or load. */
  readonly acpSessionId?: AcpSessionId | undefined;
  readonly priorUsage?: AcpUsage | undefined;
  readonly limit?: AcpLimitReset | undefined;
  /** The chat's replaceable `acp-session` envelope. */
  readonly sessionMessageId: MessageId;
  readonly sessionCommitted: boolean;
  /** The record named a directory this child does not run in (r1 risk 7). */
  readonly cwdMoved?: boolean | undefined;
  /** The revision mode the opening turn runs in, recorded on the record. */
  readonly mode?: string | undefined;
  /** Whether a fresh start appends a notice to the chat (the port does; `openAcpSession` does not). */
  readonly notices: boolean;
  /** The MCP capability this child's server list carries; each lend binds it (EA-R6). */
  readonly capabilityToken?: string | undefined;
  /**
   * The chat's ACP session record, for a child opened with no turn (a prewarm): its stored mode pick is set at open
   * (R6), so the session never rests in the settings default it opened in. A turn brings its own record.
   */
  readonly record?: JsonObject | undefined;
  /**
   * Model ids the host's discovery listed for this agent (R8). An id in this set, or in the record's known set, that
   * is missing from a session's list is treated as a short list: the session is reopened before the turn is refused.
   */
  readonly knownModels?: readonly string[] | undefined;
};

/** Input of {@link acpSessionMachine}. */
export type AcpSessionInput = {
  readonly key: string;
  readonly parentRef?: AnyActorRef | undefined;
  readonly opening: AcpOpening;
  readonly lend?: AcpLend | undefined;
};

/** A failed ACP call, as the connection saw it. */
export type AcpCallError = {
  readonly message: string;
  readonly code?: string | number | undefined;
  readonly details?: JsonObject | undefined;
  readonly stderr: string;
};

/** The agent methods a child calls. */
export type AcpCallMethod =
  | 'initialize'
  | 'session/new'
  | 'session/load'
  | 'session/resume'
  | 'session/set_config_option'
  | 'session/set_mode'
  | 'session/prompt'
  | 'session/close';

/** A settled call's result, by method. */
export type AcpAnswer = {
  [M in AcpCallMethod]: { readonly method: M; readonly result: AgentRequestResponsesByMethod[M] };
}[AcpCallMethod];

/** The client methods an agent calls on a child. */
type AcpStandardVendorMethod =
  | 'session/request_permission'
  | 'fs/read_text_file'
  | 'fs/write_text_file'
  | 'elicitation/create';

/** Client methods supported by the turn, including Grok questions. */
export type AcpVendorMethod = AcpStandardVendorMethod | '_x.ai/ask_user_question';

export type AcpVendorRequest =
  | {
      [M in AcpStandardVendorMethod]: { readonly method: M; readonly params: ClientRequestParamsByMethod[M] };
    }[AcpStandardVendorMethod]
  | { readonly method: '_x.ai/ask_user_question'; readonly params: GrokQuestionRequest };

/** Each supported request's response at the connection boundary. */
export type AcpVendorResponses = Pick<ClientRequestResponsesByMethod, AcpStandardVendorMethod> & {
  readonly '_x.ai/ask_user_question': GrokQuestionResponse;
};

/** A vendor request's answer: its result, or a refusal. */
export type AcpVendorAnswer =
  | { readonly result: AcpVendorResponses[AcpVendorMethod] }
  | { readonly error: { readonly message: string; readonly code: string } };

/** Input of the `adapterConnection` actor. */
export type AcpConnectionInput = { readonly adapter: AcpAdapter; readonly cwd: string };

/** Commands the connection receives. */
export type AcpConnectionCommand =
  | {
      [M in AcpCallMethod]: {
        readonly type: 'call';
        readonly id: string;
        readonly method: M;
        readonly params: AgentRequestParamsByMethod[M];
      };
    }[AcpCallMethod]
  | { readonly type: 'notify'; readonly method: 'session/cancel'; readonly params: { readonly sessionId: string } }
  | ({ readonly type: 'notify' } & ReturnType<typeof grokPermissionNotification>)
  | ({ readonly type: 'respond'; readonly id: string } & AcpVendorAnswer)
  | { readonly type: 'terminate' }
  | { readonly type: 'kill' };

/** Input of the `lentTurn` actor. */
export type AcpLentTurnInput = {
  readonly permissionReadback?: boolean | undefined;
  readonly requestId: AcpRequestId;
  readonly key: string;
  readonly adapter: AcpAdapter;
  readonly cwd: string;
  readonly skillDirectories: readonly string[];
  readonly sessionMessageId: MessageId;
  readonly sessionCommitted: boolean;
  readonly presentation: AcpSessionPresentation;
  readonly priorUsage?: AcpUsage | undefined;
  readonly tauMcp: boolean;
  readonly capabilityToken?: string | undefined;
  /** The first lend after an open: the record written first, and the notice a fresh start owes the reader. */
  readonly opening?: { readonly record: JsonObject; readonly notice?: string | undefined } | undefined;
};

/** Commands the lent turn receives. */
export type AcpLentTurnCommand =
  | { readonly type: 'update'; readonly update: SessionUpdate }
  | { readonly type: 'grokNotification'; readonly notification: GrokNotification }
  | { readonly type: 'sessionState'; readonly presentation: AcpSessionPresentation }
  | ({ readonly type: 'serve'; readonly id: string } & AcpVendorRequest)
  | { readonly type: 'loginComplete'; readonly elicitationId: string }
  | {
      readonly type: 'flush';
      readonly report?:
        | {
            readonly usage?: AcpUsage | undefined;
            readonly model?: string | undefined;
            readonly grokUsage?: GrokPromptUsage | undefined;
          }
        | undefined;
    }
  | { readonly type: 'record'; readonly record: JsonObject; readonly required: boolean };

/** Input of the `persistPresentation` actor. */
export type AcpPresentationInput = {
  readonly key: string;
  readonly agentId: string;
  readonly sessionMessageId: MessageId;
  readonly sessionCommitted: boolean;
  readonly presentation: AcpSessionPresentation;
};

/** A report to the parent. */
export type AcpSessionReport =
  | { readonly type: 'opened'; readonly key: string }
  | {
      readonly type: 'turnEnded';
      readonly key: string;
      readonly requestId: AcpRequestId;
      readonly outcome: AcpTurnResult;
      /** False when the child closes after this turn. */
      readonly resting: boolean;
    }
  | { readonly type: 'closed'; readonly key: string; readonly failure: AcpFailure | undefined };

type Report = AcpSessionReport;
type ProbeReport = {
  readonly type: 'modelProbed';
  readonly requestId: AcpRequestId | undefined;
  readonly configOptions: readonly SessionConfigOption[] | undefined;
  readonly failure: AcpFailure | undefined;
};

/* What the pure helpers enqueue: sends to the two invoked children or the parent, and reports. */
type Enqueue = {
  sendTo(target: 'connection', event: AcpConnectionCommand): void;
  sendTo(target: 'lentTurn', event: AcpLentTurnCommand): void;
  sendTo(target: AnyActorRef, event: Report): void;
  emit(event: Report | ProbeReport): void;
  raise(
    event: { readonly type: 'killDue' },
    options: { readonly id: string } & Readonly<Record<'delay', number>> /* E17: acpKillGrace */,
  ): void;
  raise(event: Extract<AcpSessionEvent, { readonly type: 'sessionUpdate' }>): void;
};

/*
 * The machine's handlers name their parameters: an inline handler's are expanded from the whole
 * setup, once per handler, which overflows declaration emit (TS7056; xstate-policy K-17).
 */
type On<K extends AcpSessionEvent['type'], C = AcpSessionContext> = Readonly<{
  context: C;
  event: Extract<AcpSessionEvent, Readonly<{ type: K }>>;
}>;
type Held<C = AcpSessionContext> = Readonly<{ context: C }>;
type Faulted<C = AcpSessionContext> = Readonly<{ context: C; event: Readonly<{ error: unknown }> }>;
type ClosingContext = AcpSessionContext & { readonly deferred?: Report | undefined };

/**
 * Events a state takes on purpose without a transition (MC-R17).
 *
 * @internal
 */
export const acpSessionIgnoredEvents = {
  acpSession: [
    ['busy.cancelling', 'cancel'],
    ['busy.flushing', 'cancel'],
    ['busy.recording', 'cancel'],
    ['closing', 'cancel'],
    ['closing', 'close'],
    ['*', 'grokNotification'],
    ['*', 'grokSettings'],
    ['*', 'grokModels'],
  ],
} as const satisfies Readonly<Record<string, ReadonlyArray<readonly [state: string, eventType: string]>>>;

/**
 * `{ to, meta }` (MC-R27), typed as its transition function.
 * ponytail: alpha.59's `setup` types omit the `{ to, meta }` form the runtime takes (k9); drop the cast when xstate types it.
 *
 * @param tla - The `AcpSessions.tla` action the transition refines.
 * @param to - The transition function.
 * @returns The transition, carrying its static meta.
 * @internal
 */
export const refines = <F>(tla: AcpSessionsAction, to: F): F =>
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- see above.
  ({ meta: { tla }, to }) as unknown as F;

const tell = (context: AcpSessionContext, enq: Enqueue, report: Report): void => {
  if (context.parentRef === undefined) {
    enq.emit(report);
  } else {
    enq.sendTo(context.parentRef, report);
  }
};

/* Ask the agent one thing; the state waits on this id. */
const ask = <M extends AcpCallMethod>(
  context: AcpSessionContext,
  enq: Enqueue,
  { method, params }: { readonly method: M; readonly params: AgentRequestParamsByMethod[M] },
) => {
  const id = String(context.calls);
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- `M` is one member of the correlated command union.
  enq.sendTo('connection', { type: 'call', id, method, params } as AcpConnectionCommand);
  return { calls: context.calls + 1, pending: id };
};

const respond = (enq: Enqueue, id: string, answer: AcpVendorAnswer): void => {
  enq.sendTo('connection', { type: 'respond', id, ...answer });
};

const answers = (context: AcpSessionContext, id: string): boolean => context.pending === id;

/* An empty list that stays mutable under `as const` returns. */
const none: string[] = [];

const failed = (failure: AcpFailure): AcpTurnResult => ({ ok: false, failure });

const cancelled: AcpFailure = {
  code: 'EXTERNAL_AGENT_CANCELLED',
  message: 'The external agent turn was cancelled.',
};

/**
 * The thrown form of a failure, as a run records it.
 *
 * @param failure - The JSON-safe failure.
 * @returns An error carrying its code and details.
 * @internal
 */
export const failureError = (failure: AcpFailure): Error =>
  Object.assign(new Error(failure.message), {
    code: failure.code,
    ...(failure.details === undefined ? {} : { details: failure.details }),
    ...(failure.login === undefined ? {} : { login: failure.login }),
  });

/**
 * The failure an error thrown by a seam stands for: its own code, or a generic stop.
 *
 * @param error - Whatever the seam threw.
 * @param adapter - The agent the turn ran on.
 * @returns The failure to record.
 * @internal
 */
export const failureOfError = (error: unknown, adapter: Pick<AcpAdapter, 'id' | 'displayName'>): AcpFailure => {
  const code = asRecord(error)?.['code'];
  const message = error instanceof Error ? error.message : String(error);
  if (typeof code === 'string') {
    const details = asRecord(asRecord(error)?.['details']);
    return {
      code,
      message,
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- a coded Tau error carries JSON details.
      ...(details === undefined ? {} : { details: details as JsonObject }),
    };
  }
  const details: ExternalAgentStop = {
    agentId: adapter.id,
    failure: { category: 'internal', title: message, actions: ['retry'] },
  };
  return {
    code: 'EXTERNAL_AGENT_FAILED',
    message: `${adapter.displayName} stopped unexpectedly: ${message}`,
    details: asJson(details) as JsonObject,
  };
};

/*
 * Codex refuses a model the account's login cannot run only in prose ("The 'x'
 * model is not supported when using Codex with a ChatGPT account."); no AIR
 * category or code marks it, and retrying it can never succeed.
 */
const modelRefused = (text: string): boolean => /\bmodel is not supported\b/iu.test(text);

const authRequired = (context: AcpSessionContext): AcpFailure => ({
  code: 'EXTERNAL_AGENT_AUTH_REQUIRED',
  message: `${context.adapter.id} is not logged in. Sign in to it on the machine running this agent, then try again.`,
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the login is a JSON record.
  login: asJson(loginOf(context.adapter, context.facts.authMethods)) as JsonObject,
});

/*
 * A refusal the user can act on, or the vendor failure that is left over.
 *
 * A Tau code *is* the answer; JSON-RPC `-32000` is the logged-out case; the rest
 * is a genuine failure whose stderr tail rides beside it as diagnostics.
 */
const failureOfCall = (context: AcpSessionContext, error: AcpCallError): AcpFailure => {
  if (typeof error.code === 'string') {
    return { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
  }
  if (error.code === authRequiredCode) {
    return authRequired(context);
  }
  const details: ExternalAgentStop = {
    agentId: context.adapter.id,
    failure: { category: 'internal', title: error.message, actions: ['retry'] },
    ...(error.stderr === '' ? {} : { diagnostics: error.stderr }),
  };
  if (modelRefused(error.message)) {
    return { code: 'EXTERNAL_AGENT_MODEL_UNAVAILABLE', message: error.message };
  }
  return {
    code: 'EXTERNAL_AGENT_FAILED',
    message: `${context.adapter.displayName} stopped unexpectedly: ${error.message}`,
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the stop is a JSON record.
    details: asJson(details) as JsonObject,
  };
};

const exitFailure = (context: AcpSessionContext, stderr: string): AcpFailure =>
  failureOfCall(context, { message: 'the adapter exited', stderr });

/*
 * The coded failure for a stop the agent classified itself (AIR `sessionFailure`).
 * A limit carries its reset while it is still ahead of `at`; Codex's reset is held
 * like Claude's so the record carries it past this stop (W10 F8).
 */
const stopped = (
  context: AcpSessionContext,
  stop: AcpSessionFailure,
  { meta, at }: { readonly meta: unknown; readonly at: number },
): { readonly failure: AcpFailure; readonly limit: AcpLimitReset | undefined } => {
  if (stop.category === 'access') {
    return { failure: authRequired(context), limit: context.limit };
  }
  const title = providerSentence(stop.title);
  const limit = codexLimitReset(meta) ?? context.limit;
  const reset = limitWithReset(stop) ? limit : undefined;
  const details: ExternalAgentStop = {
    agentId: context.adapter.id,
    failure: { category: stop.category, title, actions: stop.actions },
    ...(reset && reset.resetsAt * 1000 > at ? reset : {}),
  };
  return {
    failure: {
      code:
        stop.category === 'limit'
          ? 'EXTERNAL_AGENT_LIMIT_REACHED'
          : modelRefused(title)
            ? 'EXTERNAL_AGENT_MODEL_UNAVAILABLE'
            : 'EXTERNAL_AGENT_FAILED',
      message: title,
      // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the stop is a JSON record.
      details: asJson(details) as JsonObject,
    },
    limit,
  };
};

const unavailable = (message: string): AcpFailure => ({ code: 'EXTERNAL_AGENT_UNAVAILABLE', message });

/* The directories and Grok's plugin roots every lifecycle call names. */
const lifecycleDirectories = (context: AcpSessionContext) => {
  const capabilities = context.facts.agentCapabilities;
  const supportsDirectories = advertised(capabilities?.sessionCapabilities?.additionalDirectories);
  const supportsPluginDirectories = context.pluginDirectories;
  const { directories } = context;
  return {
    ...(supportsDirectories && directories.length > 0 ? { additionalDirectories: [...directories] } : {}),
    ...(supportsPluginDirectories || context.grokControls
      ? {
          _meta: {
            /* Tau's revision host owns the working tree for both resume and load. */
            'x.ai/restore_code': false,
            ...(context.grokControls
              ? grokPermissionMetadata(
                  grokPermissionModeOf(context.opening?.configuration?.[grokPermissionConfigId]) ?? 'ask',
                )
              : {}),
            ...(directories.length > 0
              ? { pluginDirs: directories.map((directory) => agentsDirectoryOf(directory)) }
              : {}),
          },
        }
      : {}),
  };
};

/* A capability the agent lacks, or `undefined` when it can host this session. */
const refusalOf = (context: AcpSessionContext): AcpFailure | undefined => {
  const { facts, adapter } = context;
  if (facts.protocolVersion !== protocolVersion) {
    return unavailable(
      `${adapter.id} speaks ACP version ${String(facts.protocolVersion)}; this Tau Host speaks ${String(protocolVersion)}. Update one of them.`,
    );
  }
  const capabilities = facts.agentCapabilities;
  if (
    context.directories.length > 0 &&
    !advertised(capabilities?.sessionCapabilities?.additionalDirectories) &&
    !context.pluginDirectories
  ) {
    return unavailable(`${adapter.id} does not support ACP additional directories required for Tau skills.`);
  }
  if (
    context.mcpServers.some((server) => 'type' in server && server.type === 'http') &&
    capabilities?.mcpCapabilities?.http !== true
  ) {
    return unavailable(`${adapter.id} does not support the HTTP MCP server required by Tau.`);
  }
  return undefined;
};

type Rung = 'resuming' | 'loading' | 'creating';

/* The restore ladder as a total choice (W2 form c): resume, else load, else create. */
const restore = (
  context: AcpSessionContext,
  enq: Enqueue,
  { from, patch = {} }: { readonly from: Rung; readonly patch?: Partial<AcpSessionContext> },
) => {
  const next = { ...context, ...patch };
  const capabilities = next.facts.agentCapabilities;
  const sessionId = next.acpSessionId;
  const params = { cwd: next.cwd, mcpServers: [...next.mcpServers], ...lifecycleDirectories(next) };
  if (sessionId !== undefined && from === 'resuming' && advertised(capabilities?.sessionCapabilities?.resume)) {
    return {
      target: '#opening.resuming',
      context: { ...patch, ...ask(next, enq, { method: 'session/resume', params: { sessionId, ...params } }) },
    } as const;
  }
  if (sessionId !== undefined && from !== 'creating' && capabilities?.loadSession === true) {
    return {
      target: '#opening.loading',
      context: { ...patch, ...ask(next, enq, { method: 'session/load', params: { sessionId, ...params } }) },
    } as const;
  }
  /* Never a silent fresh start: `contextLost` appends the notice once. */
  return {
    target: '#opening.creating',
    context: {
      ...patch,
      contextLost: sessionId !== undefined,
      priorUsage: undefined,
      ...ask(next, enq, { method: 'session/new', params }),
    },
  } as const;
};

type SessionAnswer = Pick<AgentRequestResponsesByMethod['session/new'], 'configOptions' | 'modes'>;

/* Preserve adapter-owned choices across vendor model/reasoning refreshes. */
const withGrokControls = (
  context: AcpSessionContext,
  options: readonly SessionConfigOption[] | undefined,
  selection: Readonly<Record<string, string | boolean>> = {},
): readonly SessionConfigOption[] | undefined => {
  if (!context.grokControls) {
    return options;
  }
  const value = (id: string) =>
    selection[id] ?? context.configOptions?.find((option) => option.id === id)?.currentValue;
  return [
    ...(options ?? []).filter((option) => option.id !== grokPermissionConfigId && option.id !== grokPlanningConfigId),
    ...grokControlOptions({
      permission: grokPermissionModeOf(value(grokPermissionConfigId)) ?? 'ask',
      autoAvailable: context.grokAutoAvailable,
    }),
  ];
};

/* The options the menu shows: no plan values (PR5). */
const presented = (options: readonly SessionConfigOption[] | undefined): JsonValue[] =>
  withoutPlanModes(options ?? []).map((option) => asJson(option));

/*
 * The pick stored for the chat (R4): this child's, once a turn of it decided, else the chat's record. A record from
 * before R4 stored only a marker (`defaultModeId`), never the value, so it holds no pick and the chat returns to
 * Tau's default.
 */
const storedPickOf = (context: AcpSessionContext, lent: AcpLend | undefined): string | undefined =>
  context.modePick === undefined ? stringField(lent?.record, 'modePick') : (context.modePick ?? undefined);

/*
 * The mode this turn runs in (PR5, R4), from the session's mode option. Grok's `auto` is offered only once Grok
 * reports it enabled; a value set this turn that did not hold (`refused`) is not offered again this turn. A mode
 * the turn names is the person's pick; a turn that names none uses the stored pick, else Tau's default — never the
 * session's current value, which a fresh child sets from its settings and a model switch clamps.
 */
const modeDecision = (
  context: AcpSessionContext,
  lent: AcpLend | undefined,
  refused: readonly string[] = none,
): ModeDecision | undefined => {
  const option = modeOptionOf(context.configOptions);
  if (option === undefined) {
    return undefined;
  }
  const grokAutoUnverified =
    context.grokControls && option.id === grokPermissionConfigId && context.grokAutoAvailable !== true;
  return modeDecisionOf({
    option,
    offered: modeValuesOf(option).filter(
      (value) => !(grokAutoUnverified && value === 'auto') && !refused.includes(value),
    ),
    named: lent?.configuration?.[option.id],
    stored: storedPickOf(context, lent),
    preference: context.adapter.defaultModePreference,
  });
};

/* Whether a mode decision is sent as a config option (Grok's permission control goes by notification instead). */
const setsMode = (context: AcpSessionContext, mode: ModeDecision | undefined): mode is ModeDecision =>
  mode !== undefined && !(context.grokControls && mode.configId === grokPermissionConfigId);

/* The session the restore ladder answered with, as context. */
const adopt = (context: AcpSessionContext, sessionId: AcpSessionId, answer: SessionAnswer) => {
  const listed = answer.configOptions ?? undefined;
  /* A model list pushed before this answer is the newer one: the answer may hold only the built-in models. */
  const configOptions = withGrokControls(
    context,
    (context.grokModels && withGrokModels(listed, context.grokModels)) ?? listed,
  );
  const modeId = answer.modes?.currentModeId ?? context.presentation.modeId;
  return {
    acpSessionId: sessionId,
    configOptions,
    knownModels: [...knownModelsOf({ discovered: context.knownModels, listed: listedModelsOf(configOptions) })],
    presentation: {
      ...context.presentation,
      sessionId,
      configOptions: presented(configOptions),
      ...(modeId === undefined ? {} : { modeId }),
      ...(isPresent(answer.modes)
        ? {
            modes: answer.modes.availableModes
              .filter((mode) => mode.id !== planModeId || mode.id === modeId)
              .map((mode) => asJson(mode)),
          }
        : {}),
    },
  };
};

const stringField = (record: JsonObject | undefined, name: string): string | undefined => {
  const value = record?.[name];
  return typeof value === 'string' ? value : undefined;
};

const usageState = (usage: AcpUsage): JsonObject => ({
  totalTokens: usage.totalTokens,
  inputTokens: usage.inputTokens,
  outputTokens: usage.outputTokens,
  ...(typeof usage.thoughtTokens === 'number' ? { thoughtTokens: usage.thoughtTokens } : {}),
  ...(typeof usage.cachedReadTokens === 'number' ? { cachedReadTokens: usage.cachedReadTokens } : {}),
  ...(typeof usage.cachedWriteTokens === 'number' ? { cachedWriteTokens: usage.cachedWriteTokens } : {}),
});

/* The reply-style mark of a record: the child's own session once a prompt of it carried the block, else the mark the
 * record already has, so a whole record never drops it. */
const replyStyleMarkOf = (context: AcpSessionContext, prior: JsonObject | undefined): JsonObject => {
  const marked = context.replyStyled === true ? context.acpSessionId : stringField(prior, replyStyleSessionField);
  return marked === undefined ? {} : { [replyStyleSessionField]: marked };
};

/* Until this child decides the mode, the chat's stored pick stands (an opening, cancelled or failed record keeps it). */
const recordedPickOf = (context: AcpSessionContext, prior: JsonObject | undefined): AcpSessionContext['modePick'] => {
  if (context.modePick !== undefined) {
    return context.modePick;
  }
  const priorPick = prior?.['modePick'];
  return typeof priorPick === 'string' || priorPick === null ? priorPick : undefined;
};

/* The confirmed options but the mode, which is intent kept as `modePick`: in `config` it would come back as a pick (R4). */
const recordedConfigOf = (context: AcpSessionContext): Readonly<Record<string, string | boolean>> => {
  const modeId = modeOptionOf(context.configOptions)?.id;
  return Object.fromEntries(
    Object.entries(confirmedConfiguration(context.configOptions)).filter(([id]) => id !== modeId),
  );
};

/**
 * The chat's ACP session record, whole (W10 EA-R9).
 *
 * The host reads the newest marker that names a session (`externalSessionOf`),
 * so a partial record on a later turn would read back as the opening turn's
 * stale one (F7, F8). What the session owns is its current value; a title it
 * has not re-proposed is carried from the record, and a lifted limit is written
 * as `null` because `remember` merges. The reply-style mark is the session this
 * child sent the block to, else the one the record already names.
 *
 * @param context - The child.
 * @param lent - The turn whose record this is.
 * @returns The record `remember` writes.
 * @internal
 */
export const sessionRecordOf = (context: AcpSessionContext, lent: AcpLend): JsonObject => {
  const prior = lent.record;
  const modePick = recordedPickOf(context, prior);
  const model = modelChoice(context.configOptions)?.currentValue ?? lent.model;
  const config = recordedConfigOf(context);
  const knownModels = knownModelsOf({ record: prior, listed: context.knownModels });
  const title = context.presentation.title ?? stringField(prior, 'title');
  const { limit } = context;
  return {
    acpSessionId: context.acpSessionId ?? '',
    ...(context.presentation.hostId === undefined ? {} : { hostId: context.presentation.hostId }),
    acpPromptedRequestId: context.promptedRequestId ?? null,
    ...replyStyleMarkOf(context, prior),
    cwd: context.cwd,
    ...(context.mode === undefined ? {} : { mode: context.mode }),
    ...(modePick === undefined ? {} : { modePick }),
    ...(model === undefined ? {} : { model }),
    config,
    ...(knownModels.length === 0 ? {} : { [knownModelsField]: [...knownModels] }),
    ...(context.priorUsage === undefined ? {} : { acpPriorUsage: usageState(context.priorUsage) }),
    ...(title === undefined ? {} : { title }),
    ...(limit === undefined
      ? asRecord(prior?.['limit']) === undefined
        ? {}
        : { limit: null }
      : { limit: { resetsAt: limit.resetsAt, ...(limit.window === undefined ? {} : { window: limit.window }) } }),
  };
};

/*
 * Whether this agent accepts an image prompt block.
 *
 * The advertisement is authoritative except for native Grok. Its `initialize`
 * builds prompt capabilities with only embedded context
 * (`PromptCapabilities::new().embedded_context(true)` in xai-org/grok-build
 * `acp_agent.rs`), so `image` stays false. `parse_prompt` still accepts
 * `ContentBlock::Image`, and `image_describe` sends those bytes to a
 * vision-capable Grok model; a failed describe fails the turn instead of
 * dropping the image. Audio is not on that path. The registry already refuses
 * a Grok CLI older than 1.0.52, which is that reader.
 */
const acceptsImage = (context: AcpSessionContext): boolean =>
  context.facts.agentCapabilities?.promptCapabilities?.image === true || context.adapter.id === 'grok';

/*
 * The prompt blocks this agent can actually receive (V12): media it cannot read
 * is refused, never silently dropped; text resources degrade to text.
 */
const sendable = (context: AcpSessionContext, blocks: readonly ContentBlock[]): ContentBlock[] | AcpFailure => {
  const promptCapabilities = context.facts.agentCapabilities?.promptCapabilities;
  const media = blocks.find(
    (block) =>
      (block.type === 'image' && !acceptsImage(context)) ||
      (block.type === 'audio' && promptCapabilities?.audio !== true),
  );
  const refuse = (what: string): AcpFailure => ({
    code: 'EXTERNAL_AGENT_CONTENT_UNSUPPORTED',
    message: `${context.adapter.id} cannot read ${what}, so this turn was not sent. Describe it in text, or run it on an agent that can.`,
  });
  if (media) {
    return refuse(`${media.type} content`);
  }
  if (promptCapabilities?.embeddedContext === true) {
    return [...blocks];
  }
  if (blocks.some((block) => block.type === 'resource' && 'blob' in block.resource)) {
    return refuse('embedded binary content');
  }
  return blocks.map((block) =>
    block.type === 'resource' && 'text' in block.resource
      ? { type: 'text', text: `[${block.resource.uri}]\n${block.resource.text}` }
      : block,
  );
};

/* The prompt for this lend, or the refusal a restart's ambiguity earns. */
const promptOf = (context: AcpSessionContext, lent: AcpLend): readonly ContentBlock[] | AcpFailure => {
  const reattached = context.acpSessionId === stringField(lent.record, 'acpSessionId');
  const prompt = reattached ? lent.prompt.reattached : lent.prompt.fresh;
  return (
    prompt ?? {
      code: 'EXTERNAL_AGENT_RECOVERY_UNKNOWN',
      message: "Tau could not reopen the agent's earlier session, so this turn cannot continue where it stopped.",
    }
  );
};

type ConfigStep =
  | {
      readonly configId: string;
      readonly params: AgentRequestParamsByMethod['session/set_config_option'];
      /** The mode value this set asserts, so a value that does not hold is refused for the rest of the turn. */
      readonly mode?: string | undefined;
    }
  | { readonly configId: string; readonly modeId: 'default' }
  | { readonly failure: AcpFailure }
  | { readonly reopen: true }
  | undefined;

/* Whether this child can reopen its session for a fresh model list: close it, then resume it (R8). */
const canReopen = (context: AcpSessionContext): boolean =>
  context.acpSessionId !== undefined &&
  advertised(context.facts.agentCapabilities?.sessionCapabilities?.close) &&
  advertised(context.facts.agentCapabilities?.sessionCapabilities?.resume);

/* Mode values set this turn that the session does not report: the agent refused them (R6). */
const refusedModes = (context: AcpBusyContext): readonly string[] => {
  const current = modeOptionOf(context.configOptions)?.currentValue;
  return context.modeTried.filter((value) => value !== current);
};

/* `session/set_config_option` for one select or boolean value. */
const setParams = (
  sessionId: string,
  configId: string,
  value: string | boolean,
): AgentRequestParamsByMethod['session/set_config_option'] =>
  typeof value === 'boolean' ? { sessionId, configId, type: 'boolean', value } : { sessionId, configId, value };

/*
 * The next `session/set_config_option` this turn needs, a reopen, a refusal, or none.
 * Refused, never ignored: the alternative is billing the person's account for a
 * model they did not choose. Each option is set at most once per turn. The
 * model goes first, exact and read back (R8, R9, `#acp/acp-model-resolution`),
 * because it decides which modes are offered and the adapter clamps the mode
 * when it switches; the mode is then `modeDecision`'s (PR5, R4), asserted every
 * turn whatever the session reports (R6: the CLI can leave a mode on its own),
 * and no option is left in a plan value.
 */
// oxlint-disable-next-line eslint/complexity -- one ordered pass over model, configuration, mode and planning.
const configStep = (context: AcpBusyContext): ConfigStep => {
  const { lent, configured } = context;
  const { model, configuration } = lent;
  const { adapter, configOptions } = context;
  const sessionId = context.acpSessionId ?? '';
  if (model !== undefined) {
    const step = modelStepOf({
      agentId: adapter.id,
      wanted: model,
      options: configOptions,
      attempted: configured.includes(modelChoice(configOptions)?.configId ?? ''),
      known: knownModelsOf({ discovered: context.knownModels, record: lent.record }),
      reopens: context.modelReopens,
      canReopen: canReopen(context),
    });
    if (step.kind === 'refuse') {
      return { failure: step.failure };
    }
    if (step.kind === 'reopen') {
      return { reopen: true };
    }
    if (step.kind === 'set') {
      return { configId: step.configId, params: { sessionId, configId: step.configId, value: step.value } };
    }
  }
  const mode = modeDecision(context, lent, refusedModes(context));
  for (const [configId, value] of Object.entries(configuration ?? {})) {
    if (configId === mode?.configId || (context.grokControls && configId === grokPlanningConfigId)) {
      continue;
    }
    if (context.grokControls && configId === grokPermissionConfigId) {
      if (grokPermissionModeOf(value) === undefined) {
        return { failure: unavailable(`Grok does not currently offer ${configId}=${String(value)}.`) };
      }
      continue;
    }
    const option = configOptions?.find((candidate) => candidate.id === configId);
    if (option?.category === 'model' && model !== undefined && value !== model) {
      return {
        failure: {
          code: 'EXTERNAL_AGENT_CONFIG_UNAVAILABLE',
          message: `${adapter.id} received conflicting model selections: ${model} and ${String(value)}.`,
        },
      };
    }
    const accepted =
      option?.type === 'boolean'
        ? typeof value === 'boolean'
        : option?.type === 'select' &&
          typeof value === 'string' &&
          option.options.some((entry) =>
            ('options' in entry ? entry.options : [entry]).some((candidate) => candidate.value === value),
          );
    if (!accepted || !option) {
      return {
        failure: {
          code: 'EXTERNAL_AGENT_CONFIG_UNAVAILABLE',
          message: `${adapter.id} does not offer configuration ${configId}=${String(value)}.`,
        },
      };
    }
    /* A plan value is off Tau's menu: a stale one is never applied. */
    if (value !== planModeId && option.currentValue !== value && !configured.includes(option.id)) {
      return { configId: option.id, params: setParams(sessionId, option.id, value) };
    }
  }
  if (setsMode(context, mode) && !context.modeTried.includes(mode.value)) {
    return { configId: mode.configId, params: setParams(sessionId, mode.configId, mode.value), mode: mode.value };
  }
  /* Any other select left in a plan value (Codex's collaboration mode) moves to its first other value. */
  for (const option of configOptions ?? []) {
    if (
      option.type === 'select' &&
      option.category !== 'model' &&
      option.id !== mode?.configId &&
      option.id !== grokPlanningConfigId &&
      option.currentValue === planModeId &&
      !configured.includes(option.id)
    ) {
      const other = modeValuesOf(option).find((value) => value !== planModeId);
      if (other !== undefined) {
        return { configId: option.id, params: setParams(sessionId, option.id, other) };
      }
    }
  }
  if (context.grokControls && !configured.includes(grokPlanningConfigId)) {
    return { configId: grokPlanningConfigId, modeId: 'default' };
  }
  return undefined;
};

/* The fold every `session/update` gets, whatever state it lands in. */
const folded = (context: AcpSessionContext, update: SessionUpdate) => {
  const configOptions = withGrokControls(
    context,
    update.sessionUpdate === 'config_option_update' ? update.configOptions : context.configOptions,
  );
  return {
    presentation: {
      ...presentationAfter(context.presentation, update),
      ...(configOptions === undefined ? {} : { configOptions: presented(configOptions) }),
    },
    configOptions,
    ...(update.sessionUpdate === 'usage_update' ? { limit: claudeLimitReset(context.limit, update._meta) } : {}),
  };
};

const grokSettingsAfter = (context: AcpSessionContext, params: JsonObject) => {
  const grokAutoAvailable = grokAutoAvailability(context.grokAutoAvailable, params);
  const configOptions = withGrokControls({ ...context, grokAutoAvailable }, context.configOptions);
  return {
    grokAutoAvailable,
    configOptions,
    presentation: {
      ...context.presentation,
      ...(configOptions === undefined ? {} : { configOptions: presented(configOptions) }),
    },
  };
};

const ownUpdate = (context: AcpSessionContext, sessionId: string): boolean =>
  context.acpSessionId === undefined || sessionId === context.acpSessionId;

/* A vendor request with no lent turn to serve it: the answer ACP expects. */
const refuseVendor = (enq: Enqueue, id: string, request: AcpVendorRequest): void => {
  switch (request.method) {
    case 'session/request_permission': {
      respond(enq, id, { result: { outcome: { outcome: 'cancelled' } } });
      return;
    }
    case '_x.ai/ask_user_question': {
      respond(enq, id, { result: { outcome: 'cancelled' } });
      return;
    }
    case 'elicitation/create': {
      respond(enq, id, { result: { action: 'decline' } });
      return;
    }
    default: {
      respond(enq, id, {
        error: {
          message: 'This ACP filesystem request has no active session turn.',
          code: 'EXTERNAL_AGENT_INVALID_SESSION',
        },
      });
    }
  }
};

const sessionOf = (request: AcpVendorRequest): string | undefined =>
  'sessionId' in request.params && typeof request.params.sessionId === 'string' ? request.params.sessionId : undefined;

const lend = (lent: AcpLend) =>
  ({
    target: '#busy',
    context: {
      lent,
      grokFailure: undefined,
      outcome: undefined,
      configured: none,
      modeTried: none,
      modelReopens: 0,
      promptedRequestId: undefined,
      permissions: none,
      report: undefined,
      answered: undefined,
      closeAfter: false,
      deferEnd: false,
      opening: undefined,
      queued: undefined,
    },
  }) as const;

/* The open answered: report it, then lend the opening turn or rest. */
const reportOpened = (context: AcpSessionContext, enq: Enqueue, patch: Partial<AcpSessionContext>) => {
  tell(context, enq, { type: 'opened', key: context.key });
  const next = { ...patch, pending: undefined, fresh: true };
  if (context.opening === undefined) {
    return { target: '#idle', context: next } as const;
  }
  const lent = lend(context.opening);
  return { target: lent.target, context: { ...next, ...lent.context } } as const;
};

/*
 * The open answered (R6). A child opened with no turn (a prewarm) sets its mode now — the stored pick, else Tau's
 * default — so it never rests in the settings default its CLI opened in, which the composer would show. A child
 * opened for a turn configures in that turn, at once.
 */
const opened = (context: AcpSessionContext, enq: Enqueue, patch: Partial<AcpSessionContext>) => {
  const next = { ...context, ...patch };
  const mode = context.opening === undefined ? modeDecision(next, undefined) : undefined;
  if (!setsMode(next, mode) || next.acpSessionId === undefined) {
    return reportOpened(context, enq, patch);
  }
  return {
    target: '#opening.configuring',
    context: {
      ...patch,
      ...ask(next, enq, {
        method: 'session/set_config_option',
        params: setParams(next.acpSessionId, mode.configId, mode.value),
      }),
    },
  } as const;
};

/* Enter the close ladder: `session/close` when advertised, then the group signals. */
const close = (context: AcpSessionContext, enq: Enqueue, patch: Partial<AcpSessionContext & { deferred: Report }>) => {
  const next = { ...context, ...patch };
  if (next.exited) {
    return { target: '#closed', context: patch } as const;
  }
  const sessionId = next.acpSessionId;
  if (
    sessionId !== undefined &&
    next.presentation.sessionId !== undefined &&
    advertised(next.facts.agentCapabilities?.sessionCapabilities?.close)
  ) {
    return {
      target: '#closing.ending',
      context: { ...patch, ...ask(next, enq, { method: 'session/close', params: { sessionId } }) },
    } as const;
  }
  return { target: '#closing.terminating', context: { ...patch, pending: undefined } } as const;
};

/* Answer a lend still waiting in `idle` as cancelled; true when there was one. */
const dropQueued = (context: AcpSessionContext, enq: Enqueue): boolean => {
  if (context.queued === undefined) {
    return false;
  }
  tell(context, enq, {
    type: 'turnEnded',
    key: context.key,
    requestId: context.queued.requestId,
    outcome: failed(cancelled),
    resting: true,
  });
  return true;
};

/* An open that will not finish: answer its turn at once and close (no vendor turn, no binding). */
const abandonOpen = (context: AcpSessionContext, enq: Enqueue, failure: AcpFailure) => {
  if (context.opening !== undefined) {
    tell(context, enq, {
      type: 'turnEnded',
      key: context.key,
      requestId: context.opening.requestId,
      outcome: failed(failure),
      resting: false,
    });
  }
  return close(context, enq, { failure, opening: undefined, exited: context.exited });
};

/* Answer every permission request still waiting on the person: `cancelled`, as ACP requires. */
const cancelPermissions = (context: AcpBusyContext, enq: Enqueue): void => {
  for (const id of context.permissions) {
    respond(enq, id, { result: { outcome: { outcome: 'cancelled' } } });
  }
};

/* Drain the turn: the projection, then the binding, then the record (EA-R6, EA-R9). */
const flush = (
  context: AcpBusyContext,
  enq: Enqueue,
  patch: Partial<AcpBusyContext> & { readonly outcome: AcpTurnResult },
) => {
  cancelPermissions(context, enq);
  enq.sendTo('lentTurn', { type: 'flush', report: patch.report ?? context.report });
  return { target: 'flushing', context: { ...patch, permissions: none, pending: undefined } } as const;
};

/* End the turn: report it now, or from `closed` once the ladder has killed the group. */
const endTurn = (context: AcpBusyContext, enq: Enqueue, outcome: AcpTurnResult) => {
  const report: Report = {
    type: 'turnEnded',
    key: context.key,
    requestId: context.lent.requestId,
    outcome,
    resting: !context.closeAfter,
  };
  if (context.deferEnd) {
    return close(context, enq, { deferred: report });
  }
  tell(context, enq, report);
  return context.closeAfter ? close(context, enq, {}) : ({ target: '#idle', context: {} } as const);
};

/*
 * A close under a lent turn: the chat is done with this session, so the ladder starts
 * now while the turn still drains and is answered (SIGTERM, then SIGKILL after acpKillGrace).
 */
const ladder = (enq: Enqueue): void => {
  enq.sendTo('connection', { type: 'terminate' });
  enq.raise({ type: 'killDue' }, { id: 'killDue', delay: acpKillGrace });
};

/*
 * The host's own drain did not answer within acpDrainTimeout (E42): a flush or a session record waits on storage, a
 * vendor file request or a tool dispatch that never settles. What the turn committed stays; the turn ends as a
 * timed-out cancel does, from `closed` once the ladder has killed the group, so the chat is not left lent to a turn
 * nothing will end. A turn the vendor completed is recorded failed, since its last rows may not be durable; a stopped
 * or failed turn keeps its own outcome.
 */
const drainTimedOut = (context: AcpBusyContext, enq: Enqueue) => {
  ladder(enq);
  return endTurn(
    { ...context, closeAfter: true, deferEnd: true },
    enq,
    context.outcome?.ok === true
      ? failed({
          code: 'EXTERNAL_AGENT_FAILED',
          message: `Tau Host could not finish recording the ${context.adapter.displayName} turn within ${String(acpDrainTimeout / 1000)} seconds.`,
        })
      : (context.outcome ?? failed(cancelled)),
  );
};

/* A cancel (or a close) while the vendor is working on the turn. */
const cancelTurn = (context: AcpBusyContext, enq: Enqueue, closeAfter: boolean) => {
  enq.sendTo('connection', {
    type: 'notify',
    method: 'session/cancel',
    params: { sessionId: context.acpSessionId ?? '' },
  });
  cancelPermissions(context, enq);
  return {
    target: 'cancelling',
    context: {
      /* The call the vendor still owes; `cancelling` waits for it. */
      pending: context.pending,
      outcome: failed(cancelled),
      permissions: none,
      closeAfter: closeAfter || context.closeAfter,
    },
  } as const;
};

/* One config step: a refusal, a reopen (R8), or the next set. */
const configure = (
  next: AcpBusyContext,
  enq: Enqueue,
  { patch, step }: { readonly patch: Partial<AcpBusyContext>; readonly step: NonNullable<ConfigStep> },
) => {
  if ('failure' in step) {
    return flush(next, enq, { ...patch, outcome: failed(step.failure) });
  }
  if ('reopen' in step) {
    /* R8: a short list. Close the vendor session and resume it, so the CLI lists its models afresh. */
    return {
      target: 'reopening',
      context: {
        ...patch,
        modelReopens: next.modelReopens + 1,
        ...ask(next, enq, { method: 'session/close', params: { sessionId: next.acpSessionId ?? '' } }),
      },
    } as const;
  }
  return {
    target: 'configuring',
    context: {
      ...patch,
      configured: [...next.configured, step.configId],
      ...('mode' in step && step.mode !== undefined ? { modeTried: [...next.modeTried, step.mode] } : {}),
      ...ask(
        next,
        enq,
        'modeId' in step
          ? grokPlanningRequest(next.acpSessionId ?? '', step.modeId)
          : { method: 'session/set_config_option', params: step.params },
      ),
    },
  } as const;
};

/* The first config call this turn needs, or the prompt itself. */
const configureOrPrompt = (context: AcpBusyContext, enq: Enqueue, given: Partial<AcpBusyContext> = {}) => {
  /* R4: the pick is stored as soon as the turn names it, so a turn that fails before its prompt still keeps it. */
  const pick = modeDecision({ ...context, ...given }, context.lent)?.pick;
  const patch = pick === undefined ? given : { ...given, modePick: pick };
  const next = { ...context, ...patch };
  const step = configStep(next);
  return step === undefined ? promptTurn(next, enq, patch) : configure(next, enq, { patch, step });
};

/* Every option is configured: send the prompt. */
const promptTurn = (next: AcpBusyContext, enq: Enqueue, patch: Partial<AcpBusyContext>) => {
  const prompt = promptOf(next, next.lent);
  const blocks = 'code' in prompt ? prompt : sendable(next, prompt);
  /* Read off the lent blocks: an agent with no embedded context is sent the same text without its resource. */
  const sendsReplyStyle = !('code' in prompt) && carriesReplyStyle(prompt);
  if ('code' in blocks) {
    return flush(next, enq, { ...patch, outcome: failed(blocks) });
  }
  /* PR5: Auto when Grok offers it, else the person's pick, else Ask; never an unverified Auto. */
  const mode = modeDecision(next, next.lent, refusedModes(next));
  const selectedPermission =
    (mode?.configId === grokPermissionConfigId ? grokPermissionModeOf(mode.value) : undefined) ?? 'ask';
  /* R4: once a turn decided, the pick is stored; `null` says this chat has none. */
  const modePick = mode === undefined ? next.modePick : (mode.pick ?? null);
  const configOptions = withGrokControls(next, next.configOptions, { [grokPermissionConfigId]: selectedPermission });
  const presentation = {
    ...next.presentation,
    ...(configOptions === undefined ? {} : { configOptions: presented(configOptions) }),
  };
  if (next.grokControls) {
    /* Explicit every turn, including Ask: warm resume metadata cannot downgrade. */
    enq.sendTo('connection', { type: 'notify', ...grokPermissionNotification(selectedPermission) });
    enq.sendTo('lentTurn', { type: 'sessionState', presentation });
  }
  return {
    target: 'prompting',
    context: {
      ...patch,
      configOptions,
      presentation,
      modePick,
      promptedRequestId: next.lent.requestId,
      /* The block is sent once a vendor session: this prompt carries it, so the record marks this session. */
      ...(sendsReplyStyle ? { replyStyled: true } : {}),
      ...ask(next, enq, {
        method: 'session/prompt',
        params: {
          sessionId: next.acpSessionId ?? '',
          prompt: blocks,
          ...(next.adapter.id === 'grok' ? { _meta: { promptId: next.lent.requestId } } : {}),
        },
      }),
    },
  } as const;
};

const noticeOf = (context: AcpSessionContext): string | undefined => {
  if (!context.notices || !(context.contextLost || context.cwdMoved)) {
    return undefined;
  }
  return context.cwdMoved
    ? `${context.adapter.id} moved to a different Tau checkout, so it is starting a new session in that tree. Its earlier conversation remains in this chat but is not in the new agent session.`
    : `${context.adapter.id} could not restore this chat's earlier session, so it is starting a new one. Everything before this point is missing from its own context.`;
};

/*
 * The two `onDone` transitions, typed apart: alpha.59 gives an invoke's `onDone` no contextual type
 * inside a generic call, so `refines` infers them from their own signatures (k9).
 */
const skillsPublished = (
  { context, event }: { readonly context: AcpSessionContext; readonly event: { readonly output: readonly string[] } },
  enq: Enqueue,
) => {
  const directories: string[] = [...event.output];
  return {
    target: 'initializing',
    context: {
      directories,
      ...ask(context, enq, {
        method: 'initialize',
        params: {
          protocolVersion,
          // Grok's delegated reader is text-only even for images/PDFs. Keep its
          // native multimodal reader. Grok currently couples native reads and writes.
          clientCapabilities:
            context.adapter.id === 'grok'
              ? { ...clientCapabilities, fs: { readTextFile: false, writeTextFile: false } }
              : clientCapabilities,
          clientInfo: { name: 'tau-host', version: '1' },
          // Grok scopes runtime permission updates by its vendor origin metadata.
          ...(context.adapter.id === 'grok' ? { _meta: { clientIdentifier: 'tau-host', clientVersion: '1' } } : {}),
          ...(context.adapter.id === 'codex'
            ? { _meta: { 'tau/permissionPersistence': permissionReadbackCapability } }
            : {}),
        },
      }),
    },
  } as const;
};

const presentationPersisted = ({ context }: { readonly context: AcpSessionContext }) => afterPersist(context);

const machineDefinition = setup({
  schemas: {
    context: contextSchema,
    input: types<AcpSessionInput>(),
    events: eventSchemas,
    emitted: reportSchemas,
    tags: types<'lent' | 'resting'>(),
    transitionMeta: types<{ tla: AcpSessionsAction }>(),
    children: {
      connection: types<AnyActorRef>(),
      lentTurn: types<AnyActorRef>(),
    },
  },
  /* The whole tree, so targets are checked; the lent turn exists only in `busy` (MC-R26). */
  states: {
    opening: {
      id: 'opening',
      states: {
        starting: { states: { publishing: {}, initializing: {} } },
        resuming: {},
        loading: {},
        creating: {},
        configuring: {},
      },
    },
    busy: {
      id: 'busy',
      schemas: { context: busyContextSchema },
      states: {
        binding: {},
        configuring: {},
        reopening: {},
        prompting: {},
        cancelling: {},
        flushing: {},
        recording: {},
      },
    },
    idle: { id: 'idle', states: { resting: {}, probing: {}, persisting: {} } },
    closing: {
      id: 'closing',
      schemas: { context: closingContextSchema },
      states: { ending: {}, terminating: { states: { signalled: {}, killed: {} } } },
    },
    closed: { id: 'closed', type: 'final', schemas: { context: closingContextSchema } },
  },
  actors: {
    adapterConnection: createCallbackLogic<AcpConnectionCommand, AcpConnectionInput>(({ sendBack }) => {
      sendBack({ type: 'adapterExited', stderr: 'acpSession: the adapterConnection actor was not provided.' });
      return () => undefined;
    }),
    lentTurn: createCallbackLogic<AcpLentTurnCommand, AcpLentTurnInput>(({ sendBack }) => {
      sendBack({ type: 'lentFailed', failure: unavailable('acpSession: the lentTurn actor was not provided.') });
      return () => undefined;
    }),
    publishSkills: createAsyncLogic<readonly string[], undefined>({
      run: async () => [],
    }),
    persistPresentation: createAsyncLogic<void, AcpPresentationInput>({
      run: async () => undefined,
    }),
  },
});

const acpSessionMachineDefinition = machineDefinition.createMachine({
  id: 'acpSession',
  version: '5',
  context: ({ input }: Readonly<{ input: AcpSessionInput }>) => ({
    key: input.key,
    parentRef: input.parentRef,
    adapter: input.opening.adapter,
    cwd: input.opening.cwd,
    mcpServers: input.opening.mcpServers,
    ...(input.opening.capabilityToken === undefined ? {} : { capabilityToken: input.opening.capabilityToken }),
    ...(input.opening.mode === undefined ? {} : { mode: input.opening.mode }),
    /* A prewarm's record names the chat's pick, set at open (R6); a turn's record is read when it is lent. */
    ...(typeof input.opening.record?.['modePick'] === 'string' ? { modePick: input.opening.record['modePick'] } : {}),
    knownModels: [...knownModelsOf({ discovered: input.opening.knownModels, record: input.opening.record })],
    notices: input.opening.notices,
    cwdMoved: input.opening.cwdMoved ?? false,
    sessionMessageId: input.opening.sessionMessageId,
    sessionCommitted: input.opening.sessionCommitted,
    directories: [],
    facts: { protocolVersion, agentCapabilities: undefined, authMethods: [], agentInfo: undefined },
    pluginDirectories: false,
    grokControls: false,
    ...(input.opening.acpSessionId === undefined ? {} : { acpSessionId: input.opening.acpSessionId }),
    contextLost: false,
    fresh: false,
    configOptions: undefined,
    presentation: {
      ...emptySessionPresentation,
      ...(input.opening.hostId === undefined ? {} : { hostId: input.opening.hostId }),
    },
    priorUsage: input.opening.priorUsage,
    limit: input.opening.limit,
    calls: 0,
    exited: false,
    stderr: '',
    ...(input.lend === undefined ? {} : { opening: input.lend }),
    dirty: false,
    stale: false,
  }),
  invoke: {
    id: 'connection',
    src: 'adapterConnection',
    input: ({ context }: Held) => ({ adapter: context.adapter, cwd: context.cwd }),
  },
  /*
   * A fault (MC-R12): a transition threw. The turn in hand is answered with it, and the child
   * closes through the ladder, whose connection cleanup kills the group.
   */
  onError: refines('Unmodelled', ({ context, event }: Faulted, enq: Enqueue) => {
    const failure = failureOfError(event.error, context.adapter);
    /* Root context is any state's: only `busy` holds a lent turn (MC-R26). */
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- read, not narrowed, across per-state context.
    const requestId = (context as Partial<AcpBusyContext>).lent?.requestId ?? context.opening?.requestId;
    if (requestId !== undefined) {
      tell(context, enq, { type: 'turnEnded', key: context.key, requestId, outcome: failed(failure), resting: false });
    }
    return close(context, enq, { failure, opening: undefined });
  }),
  /* Anything a state does not take for itself. */
  on: {
    probeModel: refines('Stutter', ({ event }: On<'probeModel'>, enq: Enqueue) => {
      enq.emit({
        type: 'modelProbed',
        requestId: event.requestId,
        configOptions: undefined,
        failure: { code: 'CHAT_RUN_LIVE', message: 'This ACP session is not idle for model discovery.' },
      });
      return {};
    }),
    /* An answer nobody waits on: the state that asked has moved on (MC-R18). */
    callSettled: refines('Stutter', () => ({})),
    /* E17 after a cancel bound: SIGKILL the group, whatever state the child is in by now. */
    killDue: refines('Stutter', (_args: unknown, enq: Enqueue) => {
      enq.sendTo('connection', { type: 'kill' });
      return {};
    }),
    sessionUpdate: refines('Stutter', ({ context, event }: On<'sessionUpdate'>) =>
      ownUpdate(context, event.sessionId) ? { context: folded(context, event.update) } : {},
    ),
    /*
     * Grok's own model-list push stands for the `config_option_update` it never sends: raised as one,
     * so every state folds, persists or forwards it exactly as that update. Kept for an open still
     * waiting on its answer, which has no model option to refresh yet.
     */
    grokModels: refines('Stutter', ({ context, event }: On<'grokModels'>, enq: Enqueue) => {
      const configOptions = withGrokModels(context.configOptions, event.models);
      if (configOptions !== undefined) {
        enq.raise({
          type: 'sessionUpdate',
          sessionId: context.acpSessionId ?? '',
          update: { sessionUpdate: 'config_option_update', configOptions },
        });
      }
      return { context: { grokModels: event.models } };
    }),
    /* No active prompt owns these replayed/late vendor events. */
    grokNotification: refines('Stutter', () => ({})),
    grokSettings: refines('Stutter', ({ context, event }: On<'grokSettings'>) => {
      if (context.adapter.id !== 'grok') {
        return {};
      }
      return { context: grokSettingsAfter(context, event.params) };
    }),
    vendorRequest: refines('Stutter', ({ event }: On<'vendorRequest'>, enq: Enqueue) => {
      refuseVendor(enq, event.id, event.request);
      return {};
    }),
    elicitationComplete: refines('Stutter', () => ({})),
    /* Stale answers of a lent turn that has already ended. */
    vendorAnswered: refines('Stutter', () => ({})),
    lentReady: refines('Stutter', () => ({})),
    lentFailed: refines('Stutter', () => ({})),
    flushed: refines('Stutter', () => ({})),
    recorded: refines('Stutter', () => ({})),
    lend: refines('Stutter', ({ context, event }: On<'lend'>, enq: Enqueue) => {
      /* Unreachable while the parent is correct: it lends only a resting child. */
      tell(context, enq, {
        type: 'turnEnded',
        key: context.key,
        requestId: event.lend.requestId,
        outcome: failed({ code: 'CHAT_RUN_LIVE', message: 'This chat already has a turn in its ACP session.' }),
        resting: true,
      });
      return {};
    }),
  },
  initial: 'opening',
  states: {
    /* No vendor turn and no binding exist yet, so a cancel or an exit answers the opening turn at once. */
    opening: {
      id: 'opening',
      on: {
        /* WP-18: a prewarm, opened with no turn, adopts the turn that arrives while it opens; that turn prompts once
         * the session is open. A child opened for a turn already holds one. */
        lend: refines('Acquire', ({ context, event }: On<'lend'>, enq: Enqueue) => {
          if (context.opening === undefined) {
            return { context: { opening: event.lend } };
          }
          tell(context, enq, {
            type: 'turnEnded',
            key: context.key,
            requestId: event.lend.requestId,
            outcome: failed({ code: 'CHAT_RUN_LIVE', message: 'This chat already has a turn in its ACP session.' }),
            resting: true,
          });
          return {};
        }),
        cancel: refines('Cancel', ({ context }: On<'cancel'>, enq: Enqueue) => abandonOpen(context, enq, cancelled)),
        close: refines('Cancel', ({ context }: On<'close'>, enq: Enqueue) => abandonOpen(context, enq, cancelled)),
        adapterExited: refines('AdapterExited', ({ context, event }: On<'adapterExited'>, enq: Enqueue) =>
          abandonOpen({ ...context, stderr: event.stderr, exited: true }, enq, exitFailure(context, event.stderr)),
        ),
      },
      initial: 'starting',
      states: {
        starting: {
          /* E16: acpStartTimeout bounds spawn, initialize and the skill publication. */
          timeout: acpStartTimeout,
          onTimeout: refines('Cancel', ({ context }: Held, enq: Enqueue) =>
            abandonOpen(context, enq, {
              code: 'EXTERNAL_AGENT_FAILED',
              message: `${context.adapter.displayName} did not start within ${String(acpStartTimeout / 1000)} seconds.`,
            }),
          ),
          initial: 'publishing',
          states: {
            publishing: {
              invoke: {
                src: 'publishSkills',
                onDone: refines('Stutter', skillsPublished),
                onError: refines('Unmodelled', ({ context, event }: Faulted, enq: Enqueue) =>
                  abandonOpen(context, enq, failureOfError(event.error, context.adapter)),
                ),
              },
            },
            initializing: {
              on: {
                callSettled: refines('Stutter', ({ context, event }: On<'callSettled'>, enq: Enqueue) => {
                  if (!answers(context, event.id)) {
                    return {};
                  }
                  if ('error' in event.answer) {
                    return abandonOpen(context, enq, failureOfCall(context, event.answer.error));
                  }
                  if (event.answer.method !== 'initialize') {
                    return {};
                  }
                  const initialized = event.answer.result;
                  const facts: AcpAgentFacts = {
                    protocolVersion: initialized.protocolVersion,
                    agentCapabilities: initialized.agentCapabilities,
                    authMethods: initialized.authMethods ?? [],
                    agentInfo: initialized.agentInfo ?? undefined,
                    permissionReadback: supportsPermissionReadback(
                      context.adapter,
                      initialized._meta?.['tau/permissionPersistence'],
                    ),
                  };
                  const pluginDirectories = initialized._meta?.['x.ai/pluginDirs'] === true;
                  const grokControls = grokControlsSupported(context.adapter.id, initialized._meta ?? undefined);
                  const next = { ...context, facts, pluginDirectories, grokControls };
                  const refusal = refusalOf(next);
                  return refusal === undefined
                    ? restore(next, enq, { from: 'resuming', patch: { facts, pluginDirectories, grokControls } })
                    : abandonOpen(next, enq, refusal);
                }),
              },
            },
          },
        },

        /* The restore ladder (EA-S5): a recoverable loss moves to the next rung; success opens. */
        resuming: {
          on: {
            callSettled: refines('Opened', ({ context, event }: On<'callSettled'>, enq: Enqueue) => {
              if (!answers(context, event.id)) {
                return {};
              }
              if ('error' in event.answer) {
                return recoverableSessionLoss(event.answer.error)
                  ? restore(context, enq, { from: 'loading' })
                  : abandonOpen(context, enq, failureOfCall(context, event.answer.error));
              }
              /* `restore` asks to resume only a session the record names. */
              return event.answer.method === 'session/resume' && context.acpSessionId !== undefined
                ? opened(context, enq, adopt(context, context.acpSessionId, event.answer.result))
                : {};
            }),
          },
        },
        loading: {
          on: {
            callSettled: refines('Opened', ({ context, event }: On<'callSettled'>, enq: Enqueue) => {
              if (!answers(context, event.id)) {
                return {};
              }
              if ('error' in event.answer) {
                return recoverableSessionLoss(event.answer.error)
                  ? restore(context, enq, { from: 'creating' })
                  : abandonOpen(context, enq, failureOfCall(context, event.answer.error));
              }
              /* `restore` asks to load only a session the record names. */
              return event.answer.method === 'session/load' && context.acpSessionId !== undefined
                ? opened(context, enq, adopt(context, context.acpSessionId, event.answer.result))
                : {};
            }),
          },
        },
        creating: {
          on: {
            callSettled: refines('Opened', ({ context, event }: On<'callSettled'>, enq: Enqueue) => {
              if (!answers(context, event.id)) {
                return {};
              }
              if ('error' in event.answer) {
                return abandonOpen(context, enq, failureOfCall(context, event.answer.error));
              }
              if (event.answer.method !== 'session/new') {
                return {};
              }
              /* The agent mints the session id; one no ACP session id parses could never be resumed or recorded. */
              const sessionId = parseAcpSessionId(event.answer.result.sessionId);
              return sessionId === undefined
                ? abandonOpen(
                    context,
                    enq,
                    failureOfCall(context, {
                      message: 'session/new answered with a session id Tau cannot read',
                      stderr: '',
                    }),
                  )
                : opened(context, enq, adopt(context, sessionId, event.answer.result));
            }),
          },
        },
        /* R6: a prewarm sets its mode before it reports open; a refusal leaves it to the first turn. */
        configuring: {
          on: {
            callSettled: refines('Opened', ({ context, event }: On<'callSettled'>, enq: Enqueue) => {
              if (!answers(context, event.id)) {
                return {};
              }
              if ('error' in event.answer || event.answer.method !== 'session/set_config_option') {
                return reportOpened(context, enq, {});
              }
              const configOptions = withGrokControls(context, event.answer.result.configOptions) ?? [];
              return reportOpened(context, enq, {
                configOptions,
                presentation: { ...context.presentation, configOptions: presented(configOptions) },
              });
            }),
          },
        },
      },
    },

    busy: {
      id: 'busy',
      tags: ['lent'],
      invoke: {
        id: 'lentTurn',
        src: 'lentTurn',
        input: ({ context }: Held<AcpBusyContext>) => ({
          requestId: context.lent.requestId,
          key: context.key,
          adapter: context.adapter,
          permissionReadback: context.facts.permissionReadback,
          cwd: context.cwd,
          skillDirectories: context.directories.map((directory) => agentsSkillsDirectoryOf(directory)),
          sessionMessageId: context.sessionMessageId,
          sessionCommitted: context.sessionCommitted,
          presentation: context.presentation,
          ...(context.priorUsage === undefined ? {} : { priorUsage: context.priorUsage }),
          tauMcp: context.mcpServers.some((server) => server.name === 'tau'),
          ...(context.capabilityToken === undefined ? {} : { capabilityToken: context.capabilityToken }),
          ...(context.fresh
            ? { opening: { record: sessionRecordOf(context, context.lent), notice: noticeOf(context) } }
            : {}),
        }),
      },
      on: {
        grokSettings: refines('Stutter', ({ context, event }: On<'grokSettings', AcpBusyContext>, enq: Enqueue) => {
          if (context.adapter.id !== 'grok') {
            return {};
          }
          const patch = grokSettingsAfter(context, event.params);
          enq.sendTo('lentTurn', { type: 'sessionState', presentation: patch.presentation });
          return { context: patch };
        }),
        grokNotification: refines(
          'Stutter',
          ({ context, event }: On<'grokNotification', AcpBusyContext>, enq: Enqueue) => {
            const { notification } = event;
            if (
              context.adapter.id !== 'grok' ||
              context.outcome !== undefined ||
              notification.sessionId !== context.acpSessionId ||
              notification._meta?.isReplay === true ||
              context.promptedRequestId !== context.lent.requestId ||
              (notification._meta?.promptId !== undefined && notification._meta.promptId !== context.lent.requestId)
            ) {
              return {};
            }
            enq.sendTo('lentTurn', { type: 'grokNotification', notification });
            const failure = grokFailureOf(notification.update);
            return failure ? { context: { grokFailure: { ...failure, severity: 'error' } } } : {};
          },
        ),
        sessionUpdate: refines('Stutter', ({ context, event }: On<'sessionUpdate', AcpBusyContext>, enq: Enqueue) => {
          if (!ownUpdate(context, event.sessionId)) {
            return {};
          }
          enq.sendTo('lentTurn', { type: 'update', update: event.update });
          const patch = folded(context, event.update);
          if (
            event.update.sessionUpdate === 'config_option_update' ||
            event.update.sessionUpdate === 'current_mode_update'
          ) {
            enq.sendTo('lentTurn', { type: 'sessionState', presentation: patch.presentation });
          }
          return { context: patch };
        }),
        vendorAnswered: refines('Stutter', ({ context, event }: On<'vendorAnswered', AcpBusyContext>, enq: Enqueue) => {
          if (event.permission && !context.permissions.includes(event.id)) {
            /* Already answered `cancelled` (MC-R18). */
            return {};
          }
          respond(enq, event.id, event.answer);
          return { context: { permissions: context.permissions.filter((id) => id !== event.id) } };
        }),
        elicitationComplete: refines(
          'Stutter',
          ({ event }: On<'elicitationComplete', AcpBusyContext>, enq: Enqueue) => {
            enq.sendTo('lentTurn', { type: 'loginComplete', elicitationId: event.elicitationId });
            return {};
          },
        ),
      },
      initial: 'binding',
      states: {
        /* The binding is activated and, after an open, the record and its notice are written. */
        binding: {
          on: {
            /* Bound: the binding is live, so the prompt goes out and a cancel from here is `session/cancel`. */
            lentReady: refines('Bound', ({ context }: On<'lentReady', AcpBusyContext>, enq: Enqueue) =>
              configureOrPrompt(context, enq, { fresh: false }),
            ),
            lentFailed: refines('Unmodelled', ({ context, event }: On<'lentFailed', AcpBusyContext>, enq: Enqueue) =>
              flush(context, enq, { outcome: failed(event.failure) }),
            ),
            adapterExited: refines(
              'Unmodelled',
              ({ context, event }: On<'adapterExited', AcpBusyContext>, enq: Enqueue) =>
                exitBusy(context, enq, event.stderr),
            ),
            close: refines('Cancel', ({ context }: On<'close', AcpBusyContext>, enq: Enqueue) => {
              ladder(enq);
              return flush(context, enq, { outcome: failed(cancelled), closeAfter: true });
            }),
            /* Before any prompt: no `session/cancel`, the turn ends resting (W10-F1). */
            cancel: refines('CancelBinding', ({ context }: On<'cancel', AcpBusyContext>, enq: Enqueue) =>
              flush(context, enq, { outcome: failed(cancelled) }),
            ),
            vendorRequest: refines(
              'Stutter',
              ({ context, event }: On<'vendorRequest', AcpBusyContext>, enq: Enqueue) => {
                if (event.request.method.startsWith('fs/') && sessionOf(event.request) === context.acpSessionId) {
                  enq.sendTo('lentTurn', { type: 'serve', id: event.id, ...event.request });
                } else {
                  refuseVendor(enq, event.id, event.request);
                }
                return {};
              },
            ),
          },
        },
        configuring: {
          on: {
            callSettled: refines('Stutter', ({ context, event }: On<'callSettled', AcpBusyContext>, enq: Enqueue) => {
              if (!answers(context, event.id)) {
                return {};
              }
              if ('error' in event.answer) {
                /* R6: a refused mode is not offered again this turn; the decision falls to the next one. */
                return context.configured.at(-1) === modeOptionOf(context.configOptions)?.id &&
                  event.answer.method === 'session/set_config_option'
                  ? configureOrPrompt(context, enq, { pending: undefined })
                  : flush(context, enq, { outcome: failed(failureOfCall(context, event.answer.error)) });
              }
              if (event.answer.method === 'session/set_mode') {
                /* Tau only ever sends Grok's `default` (Build) planning mode (PR5). */
                const mode = 'default';
                const configOptions = withGrokControls(context, context.configOptions);
                const presentation = {
                  ...context.presentation,
                  modeId: mode,
                  configOptions: presented(configOptions),
                };
                enq.sendTo('lentTurn', { type: 'sessionState', presentation });
                return configureOrPrompt(context, enq, { configOptions, presentation, pending: undefined });
              }
              if (event.answer.method !== 'session/set_config_option') {
                return {};
              }
              const configOptions = withGrokControls(context, event.answer.result.configOptions) ?? [];
              const presentation = {
                ...context.presentation,
                configOptions: presented(configOptions),
              };
              enq.sendTo('lentTurn', { type: 'sessionState', presentation });
              return configureOrPrompt(context, enq, { configOptions, presentation, pending: undefined });
            }),
            cancel: refines('Cancel', ({ context }: On<'cancel', AcpBusyContext>, enq: Enqueue) =>
              cancelTurn(context, enq, false),
            ),
            close: refines('Cancel', ({ context }: On<'close', AcpBusyContext>, enq: Enqueue) => {
              ladder(enq);
              return cancelTurn(context, enq, true);
            }),
            adapterExited: refines(
              'Unmodelled',
              ({ context, event }: On<'adapterExited', AcpBusyContext>, enq: Enqueue) =>
                exitBusy(context, enq, event.stderr),
            ),
            vendorRequest: refines('Stutter', ({ context, event }: On<'vendorRequest', AcpBusyContext>, enq: Enqueue) =>
              serve(context, enq, event),
            ),
          },
        },
        /*
         * R8: the model this turn wants is missing from a short list but known. `session/close` ends the vendor
         * session in this adapter and `session/resume` starts it again, which makes the CLI list its models afresh;
         * the turn then configures again, at most `maxModelReopens` times.
         */
        reopening: {
          on: {
            callSettled: refines('Stutter', ({ context, event }: On<'callSettled', AcpBusyContext>, enq: Enqueue) => {
              if (!answers(context, event.id)) {
                return {};
              }
              if ('error' in event.answer) {
                return flush(context, enq, { outcome: failed(failureOfCall(context, event.answer.error)) });
              }
              const sessionId = context.acpSessionId;
              if (sessionId === undefined) {
                return {};
              }
              if (event.answer.method === 'session/close') {
                return {
                  context: ask(context, enq, {
                    method: 'session/resume',
                    params: {
                      sessionId,
                      cwd: context.cwd,
                      mcpServers: [...context.mcpServers],
                      ...lifecycleDirectories(context),
                    },
                  }),
                };
              }
              if (event.answer.method !== 'session/resume') {
                return {};
              }
              const adopted = adopt(context, sessionId, event.answer.result);
              enq.sendTo('lentTurn', { type: 'sessionState', presentation: adopted.presentation });
              return configureOrPrompt(context, enq, {
                ...adopted,
                pending: undefined,
                configured: none,
                modeTried: none,
              });
            }),
            cancel: refines('Cancel', ({ context }: On<'cancel', AcpBusyContext>, enq: Enqueue) =>
              cancelTurn(context, enq, false),
            ),
            close: refines('Cancel', ({ context }: On<'close', AcpBusyContext>, enq: Enqueue) => {
              ladder(enq);
              return cancelTurn(context, enq, true);
            }),
            adapterExited: refines(
              'Unmodelled',
              ({ context, event }: On<'adapterExited', AcpBusyContext>, enq: Enqueue) =>
                exitBusy(context, enq, event.stderr),
            ),
            vendorRequest: refines('Stutter', ({ context, event }: On<'vendorRequest', AcpBusyContext>, enq: Enqueue) =>
              serve(context, enq, event),
            ),
          },
        },
        prompting: {
          on: {
            callSettled: refines(
              'PromptAnswered',
              ({ context, event }: On<'callSettled', AcpBusyContext>, enq: Enqueue) => {
                if (!answers(context, event.id)) {
                  return {};
                }
                if ('error' in event.answer) {
                  const ended = context.grokFailure
                    ? stopped(context, context.grokFailure, { meta: undefined, at: event.at })
                    : undefined;
                  return flush(context, enq, {
                    outcome: failed(ended?.failure ?? failureOfCall(context, event.answer.error)),
                    ...(ended ? { limit: ended.limit } : {}),
                  });
                }
                if (event.answer.method !== 'session/prompt') {
                  return {};
                }
                const answered = event.answer.result;
                /* Read back, not echoed: the model the agent actually finished on (V6). */
                const model = modelChoice(context.configOptions)?.currentValue ?? context.lent.model;
                const usage = promptUsageOf(answered, context.adapter.id, context.priorUsage);
                const report = {
                  usage,
                  model,
                  ...(context.adapter.id === 'grok' ? { grokUsage: grokPromptUsageOf(answered._meta) } : {}),
                };
                /* A typed failure ends the turn `end_turn`: the stop reason alone would
                 * record a usage limit as a completed turn. */
                const stop = airSessionFailureOf(answered._meta);
                const ended = stop ? stopped(context, stop, { meta: answered._meta, at: event.at }) : undefined;
                return flush(context, enq, {
                  report,
                  answered: usage,
                  outcome: ended ? failed(ended.failure) : { ok: true, stopReason: answered.stopReason },
                  ...(ended ? { limit: ended.limit } : {}),
                });
              },
            ),
            cancel: refines('Cancel', ({ context }: On<'cancel', AcpBusyContext>, enq: Enqueue) =>
              cancelTurn(context, enq, false),
            ),
            close: refines('Cancel', ({ context }: On<'close', AcpBusyContext>, enq: Enqueue) => {
              ladder(enq);
              return cancelTurn(context, enq, true);
            }),
            adapterExited: refines(
              'Unmodelled',
              ({ context, event }: On<'adapterExited', AcpBusyContext>, enq: Enqueue) =>
                exitBusy(context, enq, event.stderr),
            ),
            vendorRequest: refines('Stutter', ({ context, event }: On<'vendorRequest', AcpBusyContext>, enq: Enqueue) =>
              serve(context, enq, event),
            ),
          },
        },
        /* E22: the vendor has acpCancelSettleTimeout to settle its outstanding call. */
        cancelling: {
          timeout: acpCancelSettleTimeout,
          /* The vendor ignored `session/cancel`: the ladder starts now, while the turn drains (EA-R8).
           * SIGTERM to the group, and SIGKILL after acpKillGrace; the turn is answered from `closed`. */
          onTimeout: refines('CancelTimedOut', ({ context }: Held<AcpBusyContext>, enq: Enqueue) => {
            ladder(enq);
            return flush(context, enq, {
              outcome: context.outcome ?? failed(cancelled),
              closeAfter: true,
              deferEnd: true,
            });
          }),
          on: {
            close: refines('Stutter', (_args: unknown, enq: Enqueue) => {
              ladder(enq);
              return { context: { closeAfter: true } };
            }),
            adapterExited: refines(
              'Unmodelled',
              ({ context, event }: On<'adapterExited', AcpBusyContext>, enq: Enqueue) =>
                exitBusy(context, enq, event.stderr),
            ),
            callSettled: refines(
              'CancelSettled',
              ({ context, event }: On<'callSettled', AcpBusyContext>, enq: Enqueue) =>
                answers(context, event.id)
                  ? flush(context, enq, { outcome: context.outcome ?? failed(cancelled) })
                  : {},
            ),
          },
        },
        /* E42: the host's own drain has acpDrainTimeout; see `drainTimedOut`. */
        flushing: {
          timeout: acpDrainTimeout,
          onTimeout: refines('DrainTimedOut', ({ context }: Held<AcpBusyContext>, enq: Enqueue) =>
            drainTimedOut(context, enq),
          ),
          on: {
            flushed: refines('Stutter', ({ context, event }: On<'flushed', AcpBusyContext>, enq: Enqueue) => {
              const outcome: AcpTurnResult =
                context.outcome?.ok === true
                  ? event.failure === undefined
                    ? { ...context.outcome, ...(event.title === undefined ? {} : { title: event.title }) }
                    : failed(event.failure)
                  : (context.outcome ?? failed(cancelled));
              /* Advance only once the report is durable: a failed append must not make
               * the next turn under-report its usage. */
              const priorUsage =
                event.failure === undefined ? (context.answered ?? context.priorUsage) : context.priorUsage;
              const next = { ...context, priorUsage };
              enq.sendTo('lentTurn', {
                type: 'record',
                record: sessionRecordOf(next, context.lent),
                required: outcome.ok,
              });
              return { target: 'recording', context: { outcome, priorUsage } };
            }),
            vendorAnswered: refines('Stutter', ({ event }: On<'vendorAnswered', AcpBusyContext>, enq: Enqueue) => {
              if (!event.permission) {
                respond(enq, event.id, event.answer);
              }
              return {};
            }),
            close: refines('Stutter', (_args: unknown, enq: Enqueue) => {
              ladder(enq);
              return { context: { closeAfter: true } };
            }),
            adapterExited: refines('Unmodelled', ({ event }: On<'adapterExited', AcpBusyContext>) => ({
              context: { exited: true, stderr: event.stderr, closeAfter: true },
            })),
          },
        },
        /* E42 again: the session record is one more write that may not answer. */
        recording: {
          timeout: acpDrainTimeout,
          onTimeout: refines('DrainTimedOut', ({ context }: Held<AcpBusyContext>, enq: Enqueue) =>
            drainTimedOut(context, enq),
          ),
          on: {
            close: refines('Stutter', (_args: unknown, enq: Enqueue) => {
              ladder(enq);
              return { context: { closeAfter: true } };
            }),
            adapterExited: refines('Unmodelled', ({ event }: On<'adapterExited', AcpBusyContext>) => ({
              context: { exited: true, stderr: event.stderr, closeAfter: true },
            })),
            recorded: refines('TurnEnded', ({ context, event }: On<'recorded', AcpBusyContext>, enq: Enqueue) =>
              endTurn(
                context,
                enq,
                event.failure !== undefined && context.outcome?.ok === true
                  ? failed(event.failure)
                  : (context.outcome ?? failed(cancelled)),
              ),
            ),
          },
        },
      },
    },

    idle: {
      id: 'idle',
      tags: ['resting'],
      on: {
        close: refines('CloseChat', ({ context }: On<'close'>, enq: Enqueue) => close(context, enq, {})),
        adapterExited: refines('AdapterExited', ({ event }: On<'adapterExited'>) => ({
          target: 'closed',
          context: { exited: true, stderr: event.stderr },
        })),
        /* A lend waiting on a presentation write is cancelled before it prompts; otherwise the turn already ended. */
        cancel: refines('Cancel', ({ context }: On<'cancel'>, enq: Enqueue) =>
          dropQueued(context, enq) ? { context: { queued: undefined } } : {},
        ),
      },
      initial: 'resting',
      states: {
        resting: {
          on: {
            probeModel: refines('Stutter', ({ context, event }: On<'probeModel'>, enq: Enqueue) => {
              const choice = modelChoice(context.configOptions);
              if (!choice?.values.includes(event.model) || choice.currentValue === event.model) {
                enq.emit({
                  type: 'modelProbed',
                  requestId: event.requestId,
                  configOptions: choice?.values.includes(event.model) ? context.configOptions : undefined,
                  failure: undefined,
                });
                return {};
              }
              return {
                target: 'probing',
                context: {
                  probeRequestId: event.requestId,
                  ...ask(context, enq, {
                    method: 'session/set_config_option',
                    params: { sessionId: context.acpSessionId ?? '', configId: choice.configId, value: event.model },
                  }),
                },
              };
            }),
            /* A failed presentation write is retried first (`persisting` serves or refuses the lend). */
            lend: refines('Acquire', ({ context, event }: On<'lend'>) =>
              context.stale ? { target: 'persisting', context: { queued: event.lend } } : lend(event.lend),
            ),
            sessionUpdate: refines('Stutter', ({ context, event }: On<'sessionUpdate'>) =>
              ownUpdate(context, event.sessionId)
                ? { target: 'persisting', context: folded(context, event.update) }
                : {},
            ),
          },
        },
        probing: {
          on: {
            lend: refines('Acquire', ({ context, event }: On<'lend'>, enq: Enqueue) => {
              if (context.queued !== undefined) {
                tell(context, enq, {
                  type: 'turnEnded',
                  key: context.key,
                  requestId: event.lend.requestId,
                  outcome: failed({ code: 'CHAT_RUN_LIVE', message: 'This chat already has a queued ACP turn.' }),
                  resting: true,
                });
                return {};
              }
              return { context: { queued: event.lend } };
            }),
            callSettled: refines('Stutter', ({ context, event }: On<'callSettled'>, enq: Enqueue) => {
              if (!answers(context, event.id)) {
                return {};
              }
              if ('error' in event.answer) {
                enq.emit({
                  type: 'modelProbed',
                  requestId: context.probeRequestId,
                  configOptions: undefined,
                  failure: failureOfCall(context, event.answer.error),
                });
                const next = context.queued === undefined ? undefined : lend(context.queued);
                return next === undefined
                  ? { target: 'resting', context: { pending: undefined, probeRequestId: undefined } }
                  : {
                      target: next.target,
                      context: { ...next.context, pending: undefined, probeRequestId: undefined },
                    };
              }
              if (event.answer.method !== 'session/set_config_option') {
                return {};
              }
              const configOptions = withGrokControls(context, event.answer.result.configOptions) ?? [];
              enq.emit({
                type: 'modelProbed',
                requestId: context.probeRequestId,
                configOptions,
                failure: undefined,
              });
              const patch = {
                pending: undefined,
                probeRequestId: undefined,
                configOptions,
                presentation: { ...context.presentation, configOptions: presented(configOptions) },
              };
              const next = context.queued === undefined ? undefined : lend(context.queued);
              return next === undefined
                ? { target: 'resting', context: patch }
                : { target: next.target, context: { ...next.context, ...patch } };
            }),
          },
        },
        /* One presentation write in flight; a newer state and a lend wait for it. */
        persisting: {
          invoke: {
            src: 'persistPresentation',
            input: ({ context }: Held) => ({
              key: context.key,
              agentId: context.adapter.id,
              sessionMessageId: context.sessionMessageId,
              sessionCommitted: context.sessionCommitted,
              presentation: context.presentation,
            }),
            onDone: refines('Dequeued', presentationPersisted),
            onError: refines('Stutter', ({ context, event }: Faulted, enq: Enqueue) => {
              if (context.queued !== undefined) {
                /* The owed write failed again: the lend is refused with its cause, and the child rests. */
                tell(context, enq, {
                  type: 'turnEnded',
                  key: context.key,
                  requestId: context.queued.requestId,
                  outcome: failed(failureOfError(event.error, context.adapter)),
                  resting: true,
                });
              }
              return { target: 'resting', context: { stale: true, dirty: false, queued: undefined } };
            }),
          },
          on: {
            lend: refines('Acquire', ({ event }: On<'lend'>) => ({ context: { queued: event.lend } })),
            sessionUpdate: refines('Stutter', ({ context, event }: On<'sessionUpdate'>) =>
              ownUpdate(context, event.sessionId) ? { context: { ...folded(context, event.update), dirty: true } } : {},
            ),
          },
        },
      },
    },

    closing: {
      id: 'closing',
      on: {
        adapterExited: refines('AdapterExited', ({ event }: On<'adapterExited'>) => ({
          target: 'closed',
          context: { exited: true, stderr: event.stderr },
        })),
      },
      initial: 'ending',
      states: {
        /* E13: `session/close` has sessionCloseTimeout before the group is signalled. */
        ending: {
          timeout: sessionCloseTimeout,
          onTimeout: refines('Stutter', () => ({ target: 'terminating', context: { pending: undefined } })),
          on: {
            callSettled: refines('Stutter', ({ context, event }: On<'callSettled'>) =>
              answers(context, event.id) ? { target: 'terminating', context: { pending: undefined } } : {},
            ),
          },
        },
        /* E18: acpTerminateBackstop; its handler kills the group again before the state ends. */
        terminating: {
          timeout: acpTerminateBackstop,
          onTimeout: refines('AdapterExited', (_args: unknown, enq: Enqueue) => {
            enq.sendTo('connection', { type: 'kill' });
            return { target: '#closed' };
          }),
          initial: 'signalled',
          states: {
            /* E17: SIGTERM to the group, then acpKillGrace before SIGKILL. */
            signalled: {
              entry: (_args: unknown, enq: Enqueue) => {
                enq.sendTo('connection', { type: 'terminate' });
              },
              timeout: acpKillGrace,
              onTimeout: refines('Stutter', () => ({ target: 'killed' })),
            },
            killed: {
              entry: (_args: unknown, enq: Enqueue) => {
                enq.sendTo('connection', { type: 'kill' });
              },
            },
          },
        },
      },
    },

    closed: {
      id: 'closed',
      type: 'final',
      entry: ({ context }: Held<ClosingContext>, enq: Enqueue) => {
        if (context.deferred !== undefined) {
          tell(context, enq, context.deferred);
        }
        tell(context, enq, { type: 'closed', key: context.key, failure: context.failure });
      },
    },
  },
});

type AcpSessionMachineDefinition = typeof acpSessionMachineDefinition;

/**
 * The type of {@link acpSessionMachine}, named so declarations reference it rather than inline it.
 *
 * @internal
 */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type, typescript/consistent-type-definitions -- an interface, not a type alias: declarations reference it by name, where an alias is expanded into every transition of this machine and of any machine that holds it (K-17, TS7056)
export interface AcpSessionMachine extends AcpSessionMachineDefinition {}

/**
 * One vendor ACP session: restore, the lent turn, cancel, and the close ladder (W10 EA-S5).
 *
 * @internal
 */
export const acpSessionMachine: AcpSessionMachine = acpSessionMachineDefinition;

/* The adapter died under a lent turn: it fails, drains, and the child closes. */
function exitBusy(context: AcpBusyContext, enq: Enqueue, stderr: string) {
  return flush({ ...context, exited: true }, enq, {
    exited: true,
    stderr,
    closeAfter: true,
    outcome: context.outcome ?? failed(exitFailure(context, stderr)),
  });
}

/* A presentation write settled: write again if a newer one arrived, then serve a waiting lend. */
function afterPersist(context: AcpSessionContext) {
  const patch = { sessionCommitted: true, dirty: false, stale: false, queued: undefined };
  if (context.dirty) {
    return { target: '#idle.persisting', reenter: true, context: { ...patch, queued: context.queued } } as const;
  }
  if (context.queued !== undefined) {
    const lent = lend(context.queued);
    return { target: lent.target, context: { ...patch, ...lent.context } } as const;
  }
  return { target: '#idle.resting', context: patch } as const;
}

/* Serve a vendor request of the lent turn: approvals and logins while the vendor works, files too. */
function serve(
  context: AcpBusyContext,
  enq: Enqueue,
  { id, request }: { readonly id: string; readonly request: AcpVendorRequest },
) {
  const sessionId = sessionOf(request);
  if (sessionId !== undefined && sessionId !== context.acpSessionId) {
    refuseVendor(enq, id, request);
    return {};
  }
  enq.sendTo('lentTurn', { type: 'serve', id, ...request });
  return request.method === 'session/request_permission'
    ? { context: { permissions: [...context.permissions, id] } }
    : {};
}
