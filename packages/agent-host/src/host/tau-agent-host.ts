/**
 * The portable Tau host (W7): one M1 incarnation per chat serves every command, and this module provides its
 * services — the chat logs and their one append chain, admission and resume preparation, and the drivers (the pi
 * session and the external runners). The legacy verbs are thin adapters over `command`, kept only for their
 * remaining callers.
 */

import { sameSourceHealth } from '#log/projection-facts.js';
import { waitFor } from 'xstate';

import { createTurnContextSnapshot } from '#harness/cad-middleware.js';
import type { ClientContext } from '#harness/cad-middleware.js';
import { codedFailureDetail } from '#harness/coded-failure.js';
import { createInterruptRecoveryMessage, interruptedToolOutput, shortHash } from '#harness/interrupt-recovery.js';
import { createOutputLimitRecoveryMessage } from '#harness/output-limit-recovery.js';
import {
  attachTurnContexts,
  carriedSkillsNote,
  carriedStateNote,
  committedTurnContexts,
  createAgentSession,
  fundingPrincipal,
  lastCommittedTurnContext,
  settledInvocation,
  settledRowOf,
} from '#harness/session.js';
import type {
  AgentRunOutcome,
  AgentSession,
  AgentSessionModel,
  HostClock,
  CreateAgentSessionOptions,
} from '#harness/session.js';
import { createPortableId, transportFailureOfRun } from '#harness/session-record.js';
import type { ChatRunServices, DriverHandle, DriverReport } from '#host/chat-run-effects.js';
import type { ChatRunKind, ChatRunOutcomeEvent, ChatRunRow } from '#host/chat-run-events.js';
import { createChatRunRegistry } from '#host/chat-run-registry.js';
import type { ChatRunRefusal } from '#host/chat-run-registry.js';
import type { ExternalAgentPort, ExternalRunKind, TauAgentAdmissionConfig } from '#host/external-agent.js';
import { startExternalTurn } from '#host/external-turn.driver.js';
import {
  carriedPlace,
  externalMarker,
  externalSessionOf,
  externalTurnKind,
  externalTurnOf,
  failureMarkerClearance,
  isInterruptPayload,
  isJsonObject,
  latestTurnId,
  openToolCalls,
  selectedHostOf,
} from '#host/run-history.js';
import {
  chatRunState,
  emptyChatLedger,
  foldChatLedger,
  foldPhysicalChatLedger,
  gateRows,
  isForeignInvocation,
  isRepeatSettlement,
  stampRows,
  unresolvedInvocations,
} from '#log/chat-ledger.js';
import type { ChatLedger, LogRowBody } from '#log/chat-ledger.js';
import { v1Batch } from '#log/event-log-appender.js';
import { runTimingScale } from '#log/run-timing.js';
import {
  foreignRunStaleMilliseconds,
  foreignRunStanding,
  isAbandonedForeignRun,
  liveForeignRun,
} from '#log/foreign-runs.js';
import type { ForeignRun } from '#log/foreign-runs.js';
import type { EventLogAppendOutcome, EventLogBatch, EventLogBatchOutcome } from '#log/event-log-appender.js';
import { reduceEventLog } from '#log/reducer.js';
import type {
  AgentLogEvent,
  JsonObject,
  JsonValue,
  ProviderMessage,
  RunTrigger,
  TurnContextSnapshot,
  TurnModelConfig,
  UserProviderMessage,
} from '#log/event-types.js';
import { abandonedTurnOf } from '#log/event-types.js';
import { segmentRefreshMilliseconds } from '#log/segments.js';
import type {
  AgentLiveEvent,
  DurableEventLog,
  HostRunSnapshot,
  InterruptRequest,
  HostToolApproval,
  HostToolApprovalRecord,
  InterruptResolution,
  ModelTransport,
  RunBillingMode,
  ToolRegistry,
  TurnAttemptKey,
  TurnPlacementPort,
} from '#waist/ports.js';
import type { AgentChannelAdmissionConfig } from '#wire/admission.schema.js';
import type { CommandAnswer, CommandPayload, HostCommand } from '#wire/commands.schema.js';
import type { ReadAnswer, ReadInput } from '#wire/frames.schema.js';
import type { InvocationResolution } from '#wire/gateway.js';
import { refusalOf } from '#wire/refusals.js';
import type { RefusalCode } from '#wire/refusals.js';
import { turnSettlementSchema } from '#wire/settlement.schema.js';
import { generatePlacementRequestId } from '@taucad/project-core/placement-request-id';
import { commandIdFrom, generateCommandId, interruptIdSchema, startCommandIdOf } from '#wire/ids.js';
import type { CommandId, InterruptId, SegmentDeviceId } from '#wire/ids.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import { messageIdSchema, runIdSchema, turnIdOf, turnIdSchema } from '@taucad/project-core/chat-history-id';
import type { MessageId, RunId, ToolCallId, TurnId } from '@taucad/project-core/chat-history-id';
import type { StoredRunId } from '#wire/stored-ids.js';
import { readStored } from '@taucad/ids';
import { storedCommandIdSchema } from '#wire/stored-ids.js';

/** One client-generated turn admitted to the portable host. @public */
type TauAgentTurnRequestBase = {
  readonly chatId: ChatId;
  readonly runId: RunId;
  readonly message: UserProviderMessage;
  readonly config?: TauAgentAdmissionConfig | undefined;
  /** The gesture's key, stamped on the admission's rows so a re-send answers from the applied set (D15). */
  readonly commandId?: CommandId | undefined;
};

/** A command's key, for the host verbs a keyed command drives (D15, SC-R7). @public */
export type CommandKey = Readonly<{ commandId?: CommandId | undefined }>;

/** Trigger-aware admission with an explicit retained prefix for rewind operations. @public */
export type TauAgentTurnRequest = TauAgentTurnRequestBase &
  (
    | { readonly trigger: 'submit'; readonly retainedMessageIds?: never }
    | {
        readonly trigger: Exclude<RunTrigger, 'submit'>;
        readonly retainedMessageIds: readonly MessageId[];
      }
  );

/** Dependencies shared by every run created by one portable host. @public */
export type CreateTauAgentHostOptions = {
  readonly systemPrompt: string;
  readonly systemPromptBlocks?: CreateAgentSessionOptions['systemPromptBlocks'];
  /**
   * Default model row for turns whose admission names none. Optional: a host
   * whose every client sends its own row configures no fallback, and a `start`
   * that then names none is refused with `HOST_MODEL_UNAVAILABLE` rather than
   * run against a made-up model.
   */
  readonly model?: AgentSessionModel | undefined;
  readonly modelTransport: ModelTransport;
  readonly toolRegistry: ToolRegistry;
  /**
   * Opens the project-root `.tau/chats/<chatId>/events.jsonl` appender.
   *
   * Two views of one chat (XD1): `read`/`readBatch` are this device's own rows, which every run decision reads — run
   * ids, sequences, leadership epochs, admission and resume markers, approvals — and `messages` is the chat's history
   * over every device's segment, which is what the model is given and what a turn's history rows are checked against.
   */
  readonly openEventLog: (chatId: ChatId) => Promise<DurableEventLog>;
  readonly createId?: (() => string) | undefined;
  readonly createLeaderEpoch?: (() => string) | undefined;
  /** The wall clock: what rows and cross-device stamps say, and nothing this host times itself by. */
  readonly now?: (() => Date) | undefined;
  /**
   * This process's monotonic clock, in milliseconds (#1097): every liveness interval the host keeps (quiet time, time
   * since publish, a paused run's hold, a "not shared" answer's age, the pull ask's spacing) is measured on it, so a
   * wall clock that steps (a VM resume, an NTP step, a manual change) never pauses or hurries a live run's heartbeat.
   * `performance.now()` when absent.
   */
  readonly monotonicNow?: (() => number) | undefined;
  readonly clientContext?:
    | CreateAgentSessionOptions['clientContext']
    | (() => Promise<ClientContext | undefined> | ClientContext | undefined);
  readonly recentSkills?: CreateAgentSessionOptions['recentSkills'];
  readonly substituteToolResult?: CreateAgentSessionOptions['substituteToolResult'];
  readonly summarize?: CreateAgentSessionOptions['summarize'];
  readonly safeguardThresholds?: CreateAgentSessionOptions['safeguardThresholds'];
  readonly onSafeguardOutcome?: CreateAgentSessionOptions['onSafeguardOutcome'];
  readonly allowImageBlocks?: CreateAgentSessionOptions['allowImageBlocks'];
  /** Reads the chat attachment bytes each run materialises (D15). */
  readonly attachments?: CreateAgentSessionOptions['attachments'];
  readonly onCompaction?: CreateAgentSessionOptions['onCompaction'];
  readonly onLiveEvent?: ((event: AgentLiveEvent) => void | Promise<void>) | undefined;
  /**
   * External runners by run kind (today: `acp` on a daemon).
   *
   * One routing point for every placement: `admit` dispatches on
   * `config.agent.kind` before it composes a Tau admission, and `resume`
   * reconnects from the marker the admission wrote. A kind with no runner is
   * refused at admission, never silently downgraded to a Tau turn.
   */
  readonly externalRunners?: Readonly<Record<string, ExternalAgentPort>> | undefined;
  /**
   * Which device this host is, stable across restarts and renames: the record device its chat segment is synced under,
   * read when an external turn is admitted or resumed, because only the host's store knows it. Stamped on every
   * external turn's marker, so a vendor session is told apart from another device's that shares its host id (every
   * desktop places its own agents as `desktop`), and only this device's records restore a session here. It travels
   * in synced rows, so it is never a machine name or an account (EQ10(a)); `undefined` stamps no device.
   */
  readonly deviceId?: (() => Promise<SegmentDeviceId | undefined>) | undefined;
  /**
   * W8's placement port: every attempt is placed, settled and acknowledged (RA-R12). A host without one only reads: it
   * refuses every `start` and `resume` `REVISIONS_UNAVAILABLE` before any row, so no run edits unplaced (D13).
   */
  readonly placement?: TurnPlacementPort | undefined;
  /**
   * How many times one live run re-prepares a funded call whose reply was lost in transit (EQ1: a bound on repeated
   * charges, not a consent). Default 1; a further loss ends the run with the transport's resumable code.
   */
  readonly lostReplyRetries?: number | undefined;
  /**
   * The host's timers, in milliseconds: M1's idle eviction, driver stop bound and cut retry, and the model-stream stall
   * bound (E9, 300 s).
   */
  readonly delays?:
    | Readonly<{
        idleEviction?: number;
        driverStopBound?: number;
        cutRetry?: number;
        streamStall?: number;
        /** How long a live run's chat may go without a row before a heartbeat is written; {@link runHeartbeatMilliseconds}. */
        runHeartbeat?: number;
        /** How long a paused run's heartbeats continue; {@link pausedRunHoldMilliseconds}. */
        pausedRunHold?: number;
        /** How long a command waits for a chat's closing incarnation before `WRITER_LOCKED`; ten seconds. */
        closingWait?: number;
        /** How long an admission waits to read the segments; {@link segmentRefreshMilliseconds}. */
        segmentRefresh?: number;
      }>
    | undefined;
  /** The clock every incarnation and its stream stall bound run on; the process's timers when absent. */
  readonly clock?: HostClock | undefined;
  /**
   * Told each time a chat's incarnation becomes quiescent: no run executing, no command in flight and no settlement
   * awaiting `acknowledge` (`true`), and each time it stops being so (`false`). The launcher's leadership releases the
   * chat's lock once it is quiescent and nothing is in flight (W6 RH-R8).
   */
  readonly onChatQuiescent?: ((chatId: ChatId, quiescent: boolean) => void) | undefined;
};

/** Complete browser-safe lifecycle surface assembled over the W1-W5 ports. @public */
export type TauAgentHost = {
  /**
   * Answer one keyed command (SC-R4–SC-R9). Never rejects: every refusal is a coded answer. Applied answers are given
   * only once the command's rows are durable (I18).
   */
  command(input: HostCommand): Promise<CommandAnswer>;
  /** Commit and execute one new user turn; resolves once the run ended. A legacy verb over {@link TauAgentHost.command}, kept for W7's host tests; it goes with them. */
  admit(request: TauAgentTurnRequest): Promise<readonly ProviderMessage[]>;
  /** Rebuild one chat from its event log and continue a non-terminal run. A legacy verb over {@link TauAgentHost.command}, kept for W7's host tests; it goes with them. */
  resume(chatId: ChatId, key?: CommandKey): Promise<readonly ProviderMessage[]>;
  /**
   * Wait until a concurrently started admission is durable and return its projection.
   *
   * Name the run when the answer has to be about *that* run — acknowledging a
   * `start`, for instance. A chat holds one reservation at a time, so asking
   * only by chat could be answered with a different run's snapshot while this
   * command's own rejection went unobserved. Omit it to ask the chat-level
   * question "is an admission under way here at all?", which is what a takeover
   * gate needs.
   *
   * Legacy: `command` answers a start once its admission is durable. Its last product caller is the v1 wire session
   * (`agent-wire-v1-session.ts`); it goes with that session.
   *
   * @param chatId - The chat being asked about.
   * @param runId - The run whose admission to wait for, when the caller has one.
   */
  waitForAdmission(chatId: ChatId, runId?: StoredRunId): Promise<HostRunSnapshot | undefined>;
  /**
   * Record a non-terminal run whose executing host is gone as abandoned (I4).
   *
   * What a takeover does instead of resuming: resuming re-asks the provider for
   * a turn nobody requested — a second full-price call, whose reply the open
   * transcript drops and whose completion mints no revision, because the lease
   * it needed died with the document. Recording states the fact and stops;
   * `RUN_ABANDONED` is resumable, so the person's own *Resume* continues it.
   *
   * A paused run is not marked: it is waiting on a person, not on a host, and
   * its pending interrupt is what should be republished. A run this host is
   * itself driving is not marked either.
   *
   * Legacy: a claim opens the chat's M1 incarnation, which abandons an orphan (RA-R9, RH-R9); only W7's host tests
   * still call this.
   *
   * @param chatId - The chat whose current run may be abandoned.
   * @returns The chat's run projection after the record, or `undefined` when it has no run.
   */
  markAbandoned(chatId: ChatId): Promise<HostRunSnapshot | undefined>;
  /** Abort an active run, durably pause it, and wait through the W5 port. A legacy verb over {@link TauAgentHost.command}, kept for W7's host tests; it goes with them. */
  interrupt(request: InterruptRequest & { readonly runId: RunId } & CommandKey): Promise<InterruptResolution>;
  /** Resolve a W5 request from an external presenter; settles once the resolution row is durable (SC-R9). A legacy verb over {@link TauAgentHost.command}, kept for W7's host tests; it goes with them. */
  resolveInterrupt(resolution: InterruptResolution & { readonly runId: RunId } & CommandKey): Promise<void>;
  /** Return unresolved W5 requests for one run. */
  pendingInterrupts(runId: StoredRunId): Promise<readonly InterruptRequest[]>;
  /** Queue steering on an active run. A legacy verb over {@link TauAgentHost.command}; nothing calls it any more. */
  steer(input: { readonly runId: RunId; readonly message: string }): Promise<void>;
  /** Cancel an active run without creating an approval request, then wait out its settlement. A legacy verb over {@link TauAgentHost.command}, kept for W7's host tests; it goes with them. */
  cancel(input: { readonly runId: RunId } & CommandKey): Promise<void>;
  /** Rebuild the current run projection from W1, refusing `NO_RUN_ADMITTED` when there is none. */
  snapshot(chatId: ChatId): Promise<HostRunSnapshot>;
  /** The same projection as {@link TauAgentHost.snapshot}, answering `undefined` rather than refusing. */
  describeRun(chatId: ChatId): Promise<HostRunSnapshot | undefined>;
  /** The chat's ledger: its applied set, generation and runs (W3), for the command owner. */
  ledger(chatId: ChatId): Promise<ChatLedger>;
  /**
   * One long-poll read (SC-R14): a batch as soon as a row exists after `cursor`, else wait for the next append or the
   * signal. Refuses rather than clamps (SC-R12); a fenced chat answers `owner-fenced`.
   */
  read(input: ReadInput): Promise<ReadAnswer>;
  /** Read one bounded event batch for follower projection (the version-1 clamp; W6's follower forwarding). */
  readEvents(input: {
    readonly chatId: ChatId;
    readonly cursor: number;
    readonly limit: number;
    /** Serialized-byte budget for the page; unbounded by bytes when absent. */
    readonly maxBytes?: number | undefined;
  }): Promise<EventLogBatch>;
  /**
   * Lead one chat at `epoch`, the log's highest epoch plus one as the leader read it (D5, W6 RH-S3). Clears a
   * relinquished chat's fence; the next incarnation's first append claims the term, conditional on that read.
   */
  assumeLeadership(chatId: ChatId, epoch: number): void;
  /**
   * Open the chat's incarnation and wait until it serves: its opening abandons a run no driver holds and reconciles
   * before any command (W6 RH-R9, W7 RA-R9). The claim, never a read, writes those rows.
   */
  claim(chatId: ChatId): Promise<Readonly<{ takeover: boolean }> | Readonly<{ refused: ChatRunRefusal }>>;
  /** Abort one chat and close its cached appender after leadership loss. */
  relinquish(chatId: ChatId): Promise<void>;
  /**
   * Open an external agent's session for a chat before its turn (chat performance WP-18), from the session the chat's
   * rows name for this device. Best effort: a host without that runner, or a runner that opens nothing, answers
   * without effect, and the turn opens its own session.
   */
  prewarmExternal(
    input: Readonly<{ chatId: ChatId; agent: ExternalRunKind; history: readonly AgentLogEvent[] }>,
  ): Promise<void>;
  /**
   * Close an idle chat's log, releasing its writer lock, and drop its ledger; the next use reopens and refolds
   * (L2a D18). A chat with a run under way is refused `CHAT_RUN_LIVE`: its idle policy and close barrier are its
   * owner's (W6, W7).
   */
  evictChat(chatId: ChatId): Promise<void>;
  /** Stop active work and close every opened appender. */
  close(): Promise<void>;
};

/** A chat's log, its ledger, its one append chain, and the attempts whose drivers may still write (RA-R6). */
/**
 * One dispatch of a command (rounds 17 and 22): the log it refreshed, so it is not refreshed again within it; whether it
 * was admitted before reaching the registry; and the admission it was given, which keys what it proposed and carried.
 */
type Dispatch = { refreshed?: DurableEventLog; admitted?: true; admission?: number };

type ChatStore = {
  log?: Promise<DurableEventLog> | undefined;
  /** A Resume's wait on its open model attempts (W2): a Stop for that run aborts it, as Stop aborts a run's own wait. */
  resumeWait?: Readonly<{ runId: string; stop: AbortController }> | undefined;
  ledger?: ChatLedger | undefined;
  /** Every write and every open/close of this chat, in order: one sequence counter, one fold (I2). */
  chain: Promise<unknown>;
  /** `${runId}:${attempt}` of each attempt whose driver's gate is open. */
  live: Set<string>;
  /** The live incarnation's outcome channel: a driver's rows advance its ledger (RA-R7). */
  deliver?: ((event: ChatRunOutcomeEvent) => void) | undefined;
  /** The deliveries to M1 still waiting on a flush or on a delivery before them (WP-10 step B, {@link inOrder}). */
  outbox?: Promise<void> | undefined;
  readers: Set<() => void>;
  /** The run kind whose runner may hold a session open for this chat (V2). */
  externalKind?: string | undefined;
  /** The ledger the host's close left: a read after close answers from it and opens nothing (L2a D14). */
  final?: ChatLedger | undefined;
  /**
   * The term this host last wrote the chat under, and when on the monotonic clock: a heartbeat writes only under a term
   * already claimed.
   */
  wrote?: Readonly<{ leaderEpoch: string; at: number }> | undefined;
  /** The armed heartbeat (XD3): the incarnation it was armed for, and how to cancel it. */
  heartbeat?: Readonly<{ deliver: ChatStore['deliver']; cancel: () => void }> | undefined;
  /** When this host last paused the chat's run under its current term, on the monotonic clock: its hold's start (XD3). */
  pausedAt?: number | undefined;
  /** When this host last asked the placement to publish the chat's ref for its live run, on the monotonic clock (XD3). */
  publishedAt?: number | undefined;
  /**
   * What the placement last said about the chat reaching another device (XD3): shared, or not shared until a moment
   * one heartbeat interval after it said so (on the monotonic clock); unknown before the first answer and once that
   * moment has passed.
   */
  sharing?: Readonly<{ shared: true } | { shared: false; until: number }> | undefined;
  /** The run whose start already asked the placement about sharing, so it is asked once per run. */
  sharingAsked?: string | undefined;
  /**
   * The terms this host opened for the chat while its incarnation stayed open (XD1, rounds 18 and 19; {@link ChatTerms}).
   * A command admitted after this device read another device's rows proposes one before its rows
   * ({@link termAdmission}), whether or not the incarnation holds its run's slot, so nothing waits on a close; its run's
   * first row makes it the chat's term, and a command answered otherwise withdraws it.
   */
  terms?: ChatTerms | undefined;
  /**
   * The rows admitted commands' runs' first batches carry (round 20, {@link commandAdmission}): the turns of the
   * abandoned foreign runs each command goes on past. The run's first batch that is no lone heartbeat and has a place
   * for them ({@link carriedPlace}, round 21) spends its entry; a command answered otherwise withdraws its own.
   */
  carried?: readonly CarriedTurns[] | undefined;
  /**
   * When this host last asked the placement to pull, on the monotonic clock, for another device's run that awaits one
   * (XD3, round 18).
   */
  pullAskedAt?: number | undefined;
  /**
   * Whether that ask found this device able to pull the chat (round 27): `false` once the placement answered it
   * `CHAT_NOT_SHARED`, until it is asked again.
   */
  pulls?: boolean | undefined;
};

/**
 * How long a live run's chat may go without a row before its host writes a `run.heartbeat`: one minute (XD3).
 *
 * The cross-device run fence reads a foreign run's newest row against a ten-minute bound (`foreignRunStaleMilliseconds`),
 * so a run that writes nothing for a while — a long tool call, a paused run waiting on its person — must still show it
 * is alive. While the chat's incarnation is open here and its run is admitted, running or paused, a minute with no
 * row writes one heartbeat under the incarnation's term and asks the placement to record the chat's ref
 * (`TurnPlacementPort.publish`). A run that keeps writing rows needs no heartbeat, but its rows reach the other devices
 * only through a publish: while it is live, the chat is published at least once an interval whenever rows were
 * written since the last publish. A host that closes, or whose incarnation ends, writes none, and the run goes stale on
 * the other devices like any run whose device went away. An automated run may shrink it with the run timing factor
 * (`#log/run-timing.ts`), which shrinks the staleness bound alike.
 *
 * @public
 */
export const runHeartbeatMilliseconds = 60_000 * runTimingScale;

/**
 * How long a paused run keeps holding its chat for the other devices: thirty minutes from its pause (XD3). A paused run waits on a person, who may never
 * come back to it; past this its heartbeats stop, and the other devices free the chat one staleness bound
 * (`foreignRunStaleMilliseconds`) later, so a forgotten pause costs a bounded number of rows, commits and pushes.
 * An idle incarnation's eviction (`idleEviction`) can end the hold sooner.
 *
 * @public
 */
export const pausedRunHoldMilliseconds = 30 * 60 * 1000;

/** A command admitted across devices: a turn's start, a Resume, or an approval of a paused run's request. @internal */
export type AdmissionVerb = 'start' | 'resume' | 'approve';

/** How {@link termAdmission} admits a command. @internal */
export type TermAdmission = 'taken-over' | 'new-term' | 'same-term';

/**
 * How a command that runs or continues a run is admitted across devices (XD1, XD3, round 17; `admission` in
 * ChatLedger.lean, T10). An approval lets the paused run's tool act at once, so it continues the run: it is refused
 * `RUN_TAKEN_OVER` once another device said the run's turn and went on past it, and is otherwise admitted exactly as a
 * Resume is. Any of them, after this device read another device's rows since its incarnation's term began, is admitted
 * under a new term that starts after those rows, never the old one, whose rows would merge ahead of them.
 *
 * @internal
 * @param verb - Which command is admitted: a start, a Resume or an approval.
 * @param facts - `takenOver`: another device took the run over (`runTakenOver`); `foreignWrote`: another device wrote
 *   since the term began (`foreignWroteSinceTermBegan`).
 * @returns Refused, under a new term, or under the term the incarnation holds.
 */
export const termAdmission = (
  verb: AdmissionVerb,
  facts: Readonly<{ takenOver: boolean; foreignWrote: boolean }>,
): TermAdmission => {
  if (verb === 'approve' && facts.takenOver) {
    return 'taken-over';
  }
  return facts.foreignWrote ? 'new-term' : 'same-term';
};

/**
 * The term an admitted command's rows are written under (round 18; `rowsTerm` in ChatLedger.lean, T10): under a new
 * term, one opened for them now, else the term the chat's incarnation holds. Whatever the incarnation holds, its run's
 * slot included, is no input: a new term never waits on a close and never falls back to the old term.
 *
 * @internal
 * @param admitted - How the command was admitted ({@link termAdmission}).
 * @param held - The term the incarnation holds.
 * @param open - Opens a new term.
 * @returns The term the command's rows go under.
 */
export const rowsTermOf = (admitted: TermAdmission, held: string, open: () => string): string =>
  admitted === 'new-term' ? open() : held;

/** Another device's unsettled run as an admission reads it (`Passed` in ChatLedger.lean, T13). @internal */
export type PassedRun = Readonly<{ runId: StoredRunId; abandoned: boolean; said: boolean; words: boolean }>;

/** What {@link commandAdmission} answers. @internal */
export type CommandAdmission =
  | Readonly<{ refused: 'RUN_TAKEN_OVER' | 'RUN_ACTIVE_ON_ANOTHER_DEVICE' }>
  | Readonly<{ admitted: Exclude<TermAdmission, 'taken-over'>; says: readonly string[] }>;

/**
 * The one admission of every command that starts or continues a run (round 20; `admit` in ChatLedger.lean, T13): a
 * start, a Resume and an approval alike. It checks where the run and the other devices' runs stand, decides the term
 * ({@link termAdmission}), and names each abandoned foreign run the command goes on past whose turn no device said yet:
 * the command's run's first batch says each one's turn, so every device then reads that run taken over.
 *
 * @internal
 * @param verb - The command.
 * @param facts - `takenOver` and `foreignWrote` as for {@link termAdmission}; `foreign`: the other devices' unsettled
 *   runs.
 * @returns Refused, or admitted with its term and the runs whose turns it says.
 */
export const commandAdmission = (
  verb: AdmissionVerb,
  facts: Readonly<{ takenOver: boolean; foreignWrote: boolean; foreign: readonly PassedRun[] }>,
): CommandAdmission => {
  const admitted = termAdmission(verb, facts);
  if (admitted === 'taken-over') {
    return { refused: 'RUN_TAKEN_OVER' };
  }
  return facts.foreign.some((run) => !run.abandoned)
    ? { refused: 'RUN_ACTIVE_ON_ANOTHER_DEVICE' }
    : { admitted, says: facts.foreign.filter((run) => run.words && !run.said).map((run) => run.runId) };
};

/** A term this host opened in place of its incarnation's own (`replaces`). @internal */
export type TermOpening = Readonly<{ replaces: string; leaderEpoch: string }>;

/**
 * A term an admitted command proposed for its run's rows (round 19), keyed by the admission that proposed it (round 22):
 * never by the command's id, which a re-sent copy of the command shares. @internal
 */
export type TermProposal = TermOpening & Readonly<{ admission: number; runId: StoredRunId }>;

/**
 * A chat's terms on this host while its incarnation stays open (round 19; `Terms` in ChatLedger.lean, T12). `opened`:
 * the term this host opened in place of the incarnation's, which a row written under it made the chat's. `proposed`:
 * the terms admitted commands opened for their runs' rows ({@link rowsTermOf}), each the chat's only once the first of
 * those rows is written under it ({@link termsAfterWrite}); a command answered otherwise withdraws its own
 * ({@link termsAfterAnswer}). So a refused command leaves no trace, and the chat's term, which a heartbeat writes
 * under only once this host wrote under it, never moves away from the term a live run wrote under without a row.
 *
 * @internal
 */
export type ChatTerms = Readonly<{
  opened?: TermOpening | undefined;
  proposed?: readonly TermProposal[] | undefined;
}>;

/**
 * The chat's term now (`Terms.term`): the one this host opened in place of the incarnation's, else the incarnation's.
 * A proposal is no part of it.
 *
 * @internal
 * @param terms - The chat's terms.
 * @param held - The incarnation's term.
 * @returns The term.
 */
export const chatTermOf = (terms: ChatTerms, held: string): string =>
  terms.opened?.replaces === held ? terms.opened.leaderEpoch : held;

/**
 * The entry a batch takes (`Terms.taken`, `carriedTaken`): the first for a run the batch writes a row of that is no
 * heartbeat.
 */
const takenBy = <Entry extends Readonly<{ runId: string }>>(
  entries: readonly Entry[] | undefined,
  rows: readonly ChatRunRow[],
): Entry | undefined =>
  entries?.find((entry) => rows.some((row) => row.runId === entry.runId && row.body.type !== 'run.heartbeat'));

/** What a batch's write decided as it began (round 20; `Terms.finish`'s `begun`): its term, and the proposal it commits. @internal */
export type TermWrite = Readonly<{ held: string; leaderEpoch: string; taken?: TermProposal | undefined }>;

/**
 * The term a batch is written under (`Terms.rowsTerm`), decided once as its write begins: the term proposed for its
 * run, else the chat's term.
 *
 * @internal
 * @param terms - The chat's terms.
 * @param held - The incarnation's term.
 * @param rows - The batch.
 * @returns The decision, which {@link termsAfterWrite} commits.
 */
export const termWriteOf = (terms: ChatTerms, held: string, rows: readonly ChatRunRow[]): TermWrite => {
  const taken = takenBy(
    terms.proposed?.filter((proposal) => proposal.replaces === held),
    rows,
  );
  return { held, leaderEpoch: taken?.leaderEpoch ?? chatTermOf(terms, held), taken };
};

/**
 * The chat's terms once a batch is written (`Terms.finish`): exactly what its write decided as it began
 * ({@link termWriteOf}), whatever was proposed or withdrawn while it was written. The proposal it was written under is
 * the chat's term; nothing else changes.
 *
 * @internal
 * @param terms - The chat's terms now.
 * @param write - The decision.
 * @returns The terms.
 */
export const termsAfterWrite = (terms: ChatTerms, { held, taken }: TermWrite): ChatTerms =>
  taken === undefined
    ? terms
    : {
        opened: { replaces: held, leaderEpoch: taken.leaderEpoch },
        proposed: terms.proposed?.filter((proposal) => proposal !== taken),
      };

/**
 * The rows an admitted command's run's first batch carries (round 20; `Carried` in ChatLedger.lean, T13), keyed by the
 * admission that derived them (round 22), never by the command's id. @internal
 */
export type CarriedTurns = Readonly<{ admission: number; runId: StoredRunId; says: readonly ChatRunRow[] }>;

/**
 * Whether a run has its person's turn still to say (round 23, `placeAhead` in ChatLedger.lean, T16): the ledger holds no
 * commit of it and the history no message of it. A turn's admission and the commit that says it are separate batches, so
 * the run's next message past any batch before that commit is the person's turn, a say ({@link carriedPlace}).
 *
 * @param ledger - The chat's ledger before the batch.
 * @param runId - The run that writes the batch.
 * @param history - The history the batch lands after.
 * @returns Whether the run's turn is still ahead.
 */
export const turnAheadOf = (ledger: ChatLedger, runId: StoredRunId, history: readonly ProviderMessage[]): boolean => {
  const entry = ledger.runs[runId];
  /* A turn is named by its user message's id: compared as text, so no message is parsed again. */
  const turnId: string | undefined = entry?.turnId;
  return entry?.committed !== true && !history.some((message) => message.id === turnId);
};

/**
 * What a batch carries (`carriedTaken`): the first entry for a run the batch writes a row of that is no heartbeat. The
 * batch spends it only where it has a place for it ({@link carriedPlace}, round 21); one with none keeps it for the
 * run's next batch (`CarryOp.hold` in ChatLedger.lean).
 *
 * @internal
 * @param carried - What admitted commands carry.
 * @param rows - The batch.
 * @returns The entry the batch spends.
 */
export const carriedBy = (
  carried: readonly CarriedTurns[] | undefined,
  rows: readonly ChatRunRow[],
): CarriedTurns | undefined => takenBy(carried, rows);

/**
 * The chat's terms once a command is answered (`Terms.step`, `answer`): one answered other than applied withdraws the
 * terms its admission proposed that none of its rows were written under, and no other admission's (round 22). A
 * replayed command was never admitted here, so its answer withdraws nothing.
 *
 * @internal
 * @param terms - The chat's terms.
 * @param admission - The command's admission, none for a command this host did not admit.
 * @param applied - Whether it was applied.
 * @returns The terms.
 */
export const termsAfterAnswer = (terms: ChatTerms, admission: number | undefined, applied: boolean): ChatTerms =>
  applied || admission === undefined || terms.proposed === undefined
    ? terms
    : { ...terms, proposed: terms.proposed.filter((proposal) => proposal.admission !== admission) };

/**
 * What admitted commands carry once a command is answered (`carryStep`, `answer`): one answered other than applied
 * withdraws its own admission's entry, and no other admission's (round 22). A replayed command was never admitted
 * here, so its answer withdraws nothing (`t15_replay_no_change` in ChatLedgerProofs.lean).
 *
 * @internal
 * @param carried - What admitted commands carry.
 * @param admission - The command's admission, none for a command this host did not admit.
 * @param applied - Whether it was applied.
 * @returns What they carry now.
 */
export const carriedAfterAnswer = (
  carried: readonly CarriedTurns[],
  admission: number | undefined,
  applied: boolean,
): readonly CarriedTurns[] =>
  applied || admission === undefined ? carried : carried.filter((entry) => entry.admission !== admission);

const liveRunStates: ReadonlySet<string> = new Set(['admitted', 'running', 'paused']);

/**
 * What admitted commands carry once one row of a batch lands (`carryStep`, `write` and `settle`): the entry the batch
 * spends is gone, and a row that settles its run drops every entry for that run (round 22), even one the batch had no
 * place for (a Stop while the approved call is open): nothing writes that run's rows again, and the chat's next
 * admission derives the turns it goes on past afresh (`t15_settle_drops`).
 *
 * @internal
 * @param carried - What admitted commands carry.
 * @param spent - The entry the batch spends, if it had a place for it.
 * @param row - The row that landed.
 * @returns What they carry now.
 */
export const carriedAfterRow = (
  carried: readonly CarriedTurns[],
  spent: CarriedTurns | undefined,
  row: Readonly<{ runId: StoredRunId; type: string; state?: string }>,
): readonly CarriedTurns[] => {
  const settles = row.type === 'run.lifecycle' && row.state !== undefined && !liveRunStates.has(row.state);
  return spent === undefined && !settles
    ? carried
    : carried.filter((entry) => entry !== spent && !(settles && entry.runId === row.runId));
};

/**
 * The text of a person's request, for the title of the History entry its turn records (Q9): the message's text
 * blocks, joined, trimmed. Placement shortens it; `undefined` when the message holds no text (an image alone).
 */
const requestTextOf = (message: UserProviderMessage | undefined): string | undefined => {
  const { content } = message ?? {};
  const blocks = typeof content === 'string' ? [content] : Array.isArray(content) ? content : [];
  const text = blocks
    .map((block) =>
      typeof block === 'string'
        ? block
        : typeof block === 'object' && block !== null && !Array.isArray(block) && block['type'] === 'text'
          ? typeof block['text'] === 'string'
            ? block['text']
            : ''
          : '',
    )
    .join('')
    .trim();
  return text.length === 0 ? undefined : text;
};

type AdmissionRecord = Readonly<{
  kind: ChatRunKind;
  trigger: RunTrigger;
  turnId: TurnId;
  message: UserProviderMessage;
  selection?: TurnModelConfig;
  context?: TurnContextSnapshot;
  rewind?: Readonly<{ trigger: Exclude<RunTrigger, 'submit'>; retainedMessageIds: readonly MessageId[] }>;
  agent?: ExternalRunKind;
  config?: TauAgentAdmissionConfig;
  state?: JsonObject;
  checkoutId?: string;
}>;

const attemptKeyOf = (key: TurnAttemptKey): string => `${key.runId}:${String(key.attempt)}`;

/** The turn an admission row admitted, when the row is one. */
const admittedTurnIdOf = (event: AgentLogEvent): string | undefined =>
  event.type === 'run.lifecycle' && event.state === 'admitted'
    ? (event as AgentLogEvent & { readonly admission?: AdmissionRecord }).admission?.turnId
    : undefined;

/** A reply lost in transit: the transport's own failure, or a stalled stream. Not a refusal the gateway decided. */
const isLostReply = (ended: AgentRunOutcome): boolean => {
  const code = ended.outcome === 'failed' ? ended.failure?.code : undefined;
  return code !== undefined && (refusalOf(code).owner === 'transport' || code === 'MODEL_STREAM_STALLED');
};

const coded = (code: string, message: string, fields: Readonly<Record<string, unknown>> = {}): Error =>
  Object.assign(new Error(message), { code, ...fields });

/**
 * A run the log names, read as a run id. A run admitted before run ids had their own prefix holds a `req_` id, which is
 * no run id (operator ruling OQ-B5): a command about it is refused here, never sent.
 */
const storedRunId = (runId: string): RunId => {
  const parsed = runIdSchema.safeParse(runId);
  if (!parsed.success) {
    throw coded(
      'COMMAND_UNREADABLE' satisfies RefusalCode,
      `Run ${runId} was recorded by an earlier version of Tau and cannot continue. Send the message again as a new turn.`,
    );
  }
  return parsed.data;
};

/**
 * The billing mode a run recorded (I3): the `deployment` of its first `run.lifecycle` row that names one, so a later row
 * can never change it. A value this build does not know reads as recorded, so the run is never re-asked under another
 * mode.
 */
const recordedDeploymentOf = (events: readonly AgentLogEvent[], runId: string): string | undefined =>
  (
    events.find(
      (event) =>
        event.runId === runId &&
        event.type === 'run.lifecycle' &&
        typeof (event as { readonly deployment?: unknown }).deployment === 'string',
    ) as (AgentLogEvent & { readonly deployment?: string }) | undefined
  )?.deployment;

/**
 * Ask a deployment-following transport for a run's billing mode, as the field its admitting or reopening
 * `run.lifecycle` row records (D1, I3). Nothing is recorded for a transport with no deployment, or for an unknown
 * answer: the run's driver then ends it `DEPLOYMENT_UNKNOWN` before any call (I1).
 */
const deploymentFieldOf = async (
  transport: ModelTransport,
  stop?: AbortSignal,
): Promise<Readonly<{ deployment?: RunBillingMode }>> => {
  /* Bounded by the transport (10 s, then `unknown`), and by the run's Stop where its owner holds one. */
  const answer = await transport.deployment?.resolve(stop);
  return answer === 'funded' || answer === 'unfunded' ? { deployment: answer } : {};
};

/**
 * The transport one run's calls use (I1, I3): a deployment-following transport's own for the run's recorded mode, and
 * any other transport as it is, unless the run recorded `funded` and that transport cannot fund it. A mode this build
 * cannot read refuses the run whatever the transport.
 */
const runTransportOf = (transport: ModelTransport, events: readonly AgentLogEvent[], runId: string): ModelTransport => {
  const recorded = recordedDeploymentOf(events, runId);
  if (recorded !== undefined && recorded !== 'funded' && recorded !== 'unfunded') {
    throw coded(
      'DEPLOYMENT_UNKNOWN' satisfies RefusalCode,
      'This run was started under a billing mode this build cannot read; update Tau, then resume.',
    );
  }
  if (transport.deployment === undefined) {
    if (recorded === 'funded' && transport.funding.type !== 'funded') {
      throw coded(
        'DEPLOYMENT_UNKNOWN' satisfies RefusalCode,
        "This run's model calls are funded, and this Tau host cannot fund them, so it made none; resume it in a Tau build that can.",
      );
    }
    return transport;
  }
  if (recorded === undefined) {
    throw coded(
      'DEPLOYMENT_UNKNOWN' satisfies RefusalCode,
      "Tau could not learn whether this chat's model calls are funded, so it made none; resume once Tau is reachable.",
    );
  }
  return transport.deployment.forRun(recorded);
};

/** The durable subset of a session model row. */
const turnModelOf = (model: AgentSessionModel): TurnModelConfig => ({
  id: model.id,
  contextWindow: model.contextWindow,
  ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
  ...(model.providerKind === undefined ? {} : { providerKind: model.providerKind }),
  ...(model.cost === undefined ? {} : { cost: model.cost }),
  ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
});

/** The wire's admission onto the host's: host defaults fill what the client omitted. */
const admissionConfigOf = (
  config: AgentChannelAdmissionConfig | undefined,
  fallback: Readonly<{ systemPrompt: string }>,
): TauAgentAdmissionConfig => ({
  systemPrompt: config?.systemPrompt ?? fallback.systemPrompt,
  ...(config?.systemPromptBlocks ? { systemPromptBlocks: config.systemPromptBlocks } : {}),
  ...(config?.model ? { model: config.model } : {}),
  toolChoice: config?.toolChoice ?? 'auto',
  ...(config?.allowedTools ? { allowedTools: config.allowedTools } : {}),
  ...(config?.snapshot === undefined ? {} : { snapshot: config.snapshot }),
  ...(config?.contextPayload ? { clientContext: config.contextPayload } : {}),
  ...(config?.contextMessages ? { contextMessages: config.contextMessages } : {}),
  ...(config?.agent
    ? {
        agent: {
          kind: config.agent.kind,
          id: config.agent.id,
          ...(config.agent.model ? { model: config.agent.model } : {}),
          ...(config.agent.config ? { config: config.agent.config } : {}),
        },
      }
    : {}),
});

/** Settles when `promise` does, never rejecting: a queue link one failure does not wedge. */
const absorbed = async (promise: Promise<unknown>): Promise<void> => {
  try {
    await promise;
  } catch {
    /* The caller of the link observes the failure; the queue does not. */
  }
};

/** A driver built asynchronously: M1 may abort or decide before it exists, and the calls wait for it. */
const deferredDriver = (build: Promise<DriverHandle>, report: (report: DriverReport) => void): DriverHandle => {
  let handle: DriverHandle | undefined;
  let aborted = false;
  const queued: Array<(ready: DriverHandle) => void> = [];
  const settle = async (): Promise<void> => {
    let ready: DriverHandle;
    try {
      ready = await build;
    } catch (error) {
      report({ type: 'agentEnded', outcome: aborted ? 'aborted' : 'failed', failure: codedFailureDetail(error) });
      return;
    }
    handle = ready;
    for (const call of queued.splice(0)) {
      call(ready);
    }
  };
  void settle();
  const via = (call: (ready: DriverHandle) => void): void => {
    if (handle === undefined) {
      queued.push(call);
    } else {
      call(handle);
    }
  };
  return {
    steer: (commandId, message) => {
      via((ready) => {
        ready.steer(commandId, message);
      });
    },
    abort: (reason) => {
      aborted = true;
      via((ready) => {
        ready.abort(reason);
      });
    },
    decide: (resolution) => {
      via((ready) => {
        ready.decide(resolution);
      });
    },
  };
};

/**
 * Append one batch to a chat's log under `leaderEpoch`: stamped against the ledger, checked by the pure gate (RA-R6),
 * and appended one row at a time, skipping a settlement the ledger already holds (TS-R18). A keyed steer's message row
 * carries its command id (RA-R10). Every writer of the host goes through it, M1's settlement rows included; the Lean
 * model's `hostSettle` is this function over one settlement row.
 *
 * @param input - The chat, its log and ledger, the term and time the rows are stamped with, and a hook per landed row.
 * @returns The ledger after the batch.
 * @internal
 */
export const appendChatRows = async (
  input: Readonly<{
    chatId: ChatId;
    log: Pick<DurableEventLog, 'append' | 'appendMany' | 'appendOrdered'>;
    ledger: ChatLedger;
    leaderEpoch: string;
    recordedAt: string;
    rows: readonly ChatRunRow[];
    onAppended?: (row: AgentLogEvent, ledger: ChatLedger) => void;
    /**
     * WP-10 step B: answer once the rows' order is fixed, before they are durable, where the log can (`appendOrdered`).
     * The caller then acts on them only after `durable` (ChatRunSlot.tla `Put`, then `Synced`).
     */
    ordered?: boolean;
  }>,
): Promise<ChatLedger> => {
  const { chatId, log, leaderEpoch, recordedAt, rows } = input;
  let { ledger } = input;
  let scratch = ledger;
  const stamped = rows.map((row) => {
    const steer =
      row.body.type === 'message.appended' && row.body.message.id.startsWith('steer:')
        ? readStored(storedCommandIdSchema, row.body.message.id.slice('steer:'.length))
        : undefined;
    const commandId = row.commandId ?? steer;
    const [event] = stampRows({
      ledger: scratch,
      leaderEpoch,
      runId: row.runId,
      recordedAt,
      ...(commandId === undefined ? {} : { commandId }),
      bodies: [row.body],
    });
    scratch = foldChatLedger(scratch, [event]);
    return event!;
  });
  /* PrepareOnlyWhenResolved is on: every writer records a resolved attempt before the next is prepared (RA-S11). */
  const gated = gateRows(ledger, stamped);
  if (!gated.ok) {
    const row = stamped[gated.row]!;
    throw coded(
      gated.code,
      gated.code === 'CHAT_RUN_LIVE'
        ? `Chat ${chatId} has a ${chatRunState(ledger)} run; send the command again after it ends.`
        : `Run ${row.runId} cannot record ${row.type === 'run.lifecycle' ? `"${row.state}"` : row.type} (${gated.code}).`,
      { effect: 'not-applied', ...(gated.code === 'RUN_ID_TAKEN' ? { runId: row.runId } : {}) },
    );
  }
  const failed = (error: unknown, effect: 'not-applied' | 'unknown'): Error =>
    Object.assign(error instanceof Error ? error : new Error(String(error)), { effect });
  let landed = 0;
  const land = (row: AgentLogEvent, outcome: EventLogAppendOutcome): void => {
    if (outcome.appended) {
      ledger = foldChatLedger(ledger, [row]);
      landed += 1;
      input.onAppended?.(row, ledger);
    }
  };
  if (log.appendMany === undefined) {
    for (const row of stamped) {
      if (isRepeatSettlement(ledger, row)) {
        continue;
      }
      let outcome: EventLogAppendOutcome;
      try {
        // oxlint-disable-next-line no-await-in-loop -- W1 event ordering requires sequential durable appends.
        outcome = await log.append(row);
      } catch (error) {
        throw failed(error, landed === 0 ? 'not-applied' : 'unknown');
      }
      land(row, outcome);
    }
    return ledger;
  }
  /*
   * WP-10 step A: the batch is one write and one flush. A repeat settlement is skipped as the per-row loop skips it,
   * against the ledger with the batch's earlier rows folded in. Each landed row is folded and announced once the batch
   * is durable, or, `ordered`, once its order is fixed (step B).
   */
  let held = ledger;
  const kept = stamped.filter((row) => {
    if (isRepeatSettlement(held, row)) {
      return false;
    }
    held = foldChatLedger(held, [row]);
    return true;
  });
  let batch: EventLogBatchOutcome;
  try {
    batch =
      input.ordered === true && log.appendOrdered !== undefined
        ? await log.appendOrdered(kept)
        : await log.appendMany(kept);
  } catch (error) {
    throw failed(error, 'not-applied');
  }
  for (const [index, outcome] of batch.outcomes.entries()) {
    land(kept[index]!, outcome);
  }
  if (batch.failure !== undefined) {
    throw failed(batch.failure, landed === 0 && batch.known ? 'not-applied' : 'unknown');
  }
  return ledger;
};

/** The most characters of answered interrupt ids an approval answer's message id names before it names their hash. */
const answerAnchorIdBound = 256;

/**
 * What the person answered to the approvals this run paused on since it last ran (D5, GM.r1 H2), as one reminder the
 * continued attempt reads. The paused call's own output only says the run paused (TS-R10 ends the attempt before any
 * answer exists), so without this the model saw a failed call and nothing else.
 *
 * A denial or a Stop ends the run with no attempt left to tell, so the chat's next run is told instead (`ended`): its
 * calls ask again, because a recalled answer never crosses runs.
 *
 * @param events - The chat's rows.
 * @param runId - The run being continued, or the ended run the next one follows.
 * @param at - The reminder's time, and whether it is for the next run after `runId` ended.
 * @returns The reminder, or `undefined` when no approval was answered since the run's last attempt.
 */
const approvalAnswers = async (
  events: readonly AgentLogEvent[],
  runId: string,
  at: Readonly<{ timestamp: number; ended?: boolean }>,
): Promise<UserProviderMessage | undefined> => {
  const { timestamp, ended = false } = at;
  const asked = new Map<string, Readonly<{ prompt: string; toolName: string; toolCallId: string }>>();
  let answers: Array<Readonly<{ interruptId: string; line: string }>> = [];
  for (const row of events) {
    if (row.runId !== runId) {
      continue;
    }
    if (row.type === 'run.lifecycle' && row.state === 'running') {
      /* Answered before this attempt ran: that attempt was already told. */
      answers = [];
    } else if (row.type === 'interrupt.recorded' && isJsonObject(row.payload)) {
      const { context, prompt, outcome } = row.payload;
      if (row.phase === 'requested' && isJsonObject(context) && typeof context['approvalTool'] === 'string') {
        asked.set(row.interruptId, {
          prompt: typeof prompt === 'string' ? prompt : '',
          toolName: context['approvalTool'],
          toolCallId: typeof context['approvalCall'] === 'string' ? context['approvalCall'] : '',
        });
      } else if (row.phase === 'resolved' && typeof outcome === 'string' && asked.has(row.interruptId)) {
        const { prompt: question, toolName, toolCallId } = asked.get(row.interruptId)!;
        answers.push({
          interruptId: row.interruptId,
          line: `- ${outcome}: "${question}" (your call ${toolCallId} to ${toolName})`,
        });
      }
    }
  }
  if (answers.length === 0) {
    return undefined;
  }
  const anchorId = answers.map(({ interruptId }) => interruptId).join(':');
  return {
    /* Its answers name it: by their ids while those are short, and by a hash of them past `answerAnchorIdBound`, so
     * hundreds of answers still give a short id that no other set of answers shares; `anchorId` keeps them all. */
    id: messageIdSchema.parse(
      `tau:approval-answer:${anchorId.length > answerAnchorIdBound ? `sha256:${await shortHash(anchorId)}` : anchorId}`,
    ),
    role: 'user',
    content: [
      '<system-reminder>',
      ended
        ? "The last run paused for the person's approval, and they answered:"
        : "The run paused for the person's approval, and they answered:",
      ...answers.map(({ line }) => line),
      ended
        ? 'That run has ended, so its answers do not carry into this one: a call that needs approval asks again.'
        : 'The tool has their answer: call it again with the same input to continue from it; it does not ask again.',
      '</system-reminder>',
    ].join('\n'),
    metadata: {
      tauInternal: {
        kind: 'approval-answer',
        anchorId,
        pruning: 'preserve-until-compaction',
        /* Told to a new run before its message: the turn's context goes before it (`attachTurnContexts`). */
        ...(ended ? { opensTurn: true } : {}),
      },
      timestamp,
    },
  };
};

/**
 * Assemble Tau's portable host: one M1 incarnation per chat (W7), over the chat logs, the pi session driver and the
 * external runners.
 *
 * @param options - Browser-safe host dependencies.
 * @returns One reusable host bound to the injected ports.
 * @public
 */
export const createTauAgentHost = (options: CreateTauAgentHostOptions): TauAgentHost => {
  const createId = options.createId ?? createPortableId;
  const createInterruptId = (): InterruptId => interruptIdSchema.parse(createId());
  const now = options.now ?? (() => new Date());
  /** Liveness is timed here, never on {@link now}: {@link CreateTauAgentHostOptions.monotonicNow}. */
  const elapsed = options.monotonicNow ?? (() => performance.now());
  const stores = new Map<ChatId, ChatStore>();
  const deferredLogCloses = new Map<
    string,
    {
      owners: number;
      drop: boolean;
      dropping: boolean;
      done: PromiseWithResolvers<void>;
      failure?: unknown;
    }
  >();
  const approvalScans = new Set<Readonly<{ chatId: ChatId; done: Promise<void> }>>();
  /** Every run id this host has seen → its chat, for the verbs that name only a run. */
  const runChats = new Map<string, ChatId>();
  /*
   * WP-11 item 4 (HP-04): the client context the admission asked for, kept for the same run's first driver, so a turn
   * asks the client once. A resume, a later attempt and an admission that never starts a driver ask again.
   */
  const admittedClientContexts = new Map<string, ClientContext | undefined>();
  const clientContextOnce = async (
    runId: string,
    ask: () => Promise<ClientContext | undefined> | ClientContext | undefined,
  ): Promise<ClientContext | undefined> => {
    const asked = await ask();
    admittedClientContexts.delete(runId);
    admittedClientContexts.set(runId, asked);
    /* Admissions refused after this point leave theirs; the oldest go first. */
    for (const stale of admittedClientContexts.keys()) {
      if (admittedClientContexts.size <= 16) {
        break;
      }
      admittedClientContexts.delete(stale);
    }
    return asked;
  };
  const takeAdmittedClientContext = (runId: string, mode: string): ClientContext | undefined => {
    const kept = admittedClientContexts.get(runId);
    admittedClientContexts.delete(runId);
    return mode === 'start' ? kept : undefined;
  };
  /** Each chat's start or resume in flight, for {@link TauAgentHost.waitForAdmission}. */
  const admissions = new Map<string, Readonly<{ runId?: string; answer: Promise<CommandAnswer> }>>();
  /** Host-shaped admissions the legacy `admit` hands `prepareAdmission` beside its command. */
  const legacyConfigs = new Map<string, TauAgentAdmissionConfig>();
  let closed = false;
  /* Set once the close has begun dropping every chat's log: a writer opened after it would never be closed, and its
   * lock would refuse every later host for the chat `WRITER_LOCKED` until the process exits. */
  let logsReleased = false;
  let closing: Promise<void> | undefined;

  const createTerm = options.createLeaderEpoch ?? createPortableId;
  /**
   * The chat's term now ({@link chatTermOf}): the one this host opened in place of the incarnation's and wrote under
   * ({@link rehome}), else the incarnation's own. A term only proposed is no part of it.
   */
  const termOf = (chatId: ChatId): string | undefined => {
    const held = registry.termOf(chatId);
    return held === undefined ? undefined : chatTermOf(stores.get(chatId)?.terms ?? {}, held);
  };

  const storeOf = (chatId: ChatId): ChatStore => {
    let store = stores.get(chatId);
    if (store === undefined) {
      store = { chain: Promise.resolve(), live: new Set(), readers: new Set() };
      stores.set(chatId, store);
    }
    return store;
  };

  const assertOpen = (): void => {
    if (closed) {
      throw coded('HOST_CLOSED' satisfies RefusalCode, 'The Tau agent host is closed.');
    }
  };

  /** A closed host needs the durable rows in memory; an external tool callback may outlive its close. */
  const drainApprovalScans = async (chatId?: ChatId): Promise<void> => {
    const pending: Array<Promise<void>> = [];
    for (const scan of approvalScans) {
      if (chatId === undefined || scan.chatId === chatId) {
        pending.push(scan.done);
      }
    }
    await Promise.all(pending);
  };

  /** Concurrent retirements keep their registry fences independent; the final owner closes the shared log. */
  const deferLogClose = async (chatId: ChatId): Promise<(drop: boolean) => Promise<void>> => {
    let state = deferredLogCloses.get(chatId);
    if (state?.dropping) {
      await state.done.promise;
      if (closed) {
        return async () => undefined;
      }
      return deferLogClose(chatId);
    }
    if (state === undefined) {
      state = { owners: 0, drop: false, dropping: false, done: Promise.withResolvers<void>() };
      deferredLogCloses.set(chatId, state);
    }
    state.owners++;
    return async (drop) => {
      state.drop ||= drop;
      state.owners--;
      if (state.owners === 0) {
        state.dropping = true;
        try {
          if (state.drop) {
            await drainApprovalScans(chatId);
            await serial(chatId, async () => dropLog(chatId));
          }
        } catch (error) {
          state.failure = error;
        } finally {
          state.done.resolve();
          deferredLogCloses.delete(chatId);
        }
      }
      await state.done.promise;
      if ('failure' in state) {
        throw state.failure;
      }
    };
  };

  const waitForChatTeardown = (chatId: ChatId): Promise<void> | undefined => {
    if (!deferredLogCloses.has(chatId)) {
      return undefined;
    }
    const wait = async (): Promise<void> => {
      for (;;) {
        const pending = deferredLogCloses.get(chatId);
        if (pending === undefined) {
          return;
        }
        // oxlint-disable-next-line no-await-in-loop -- a later teardown may start before this waiter resumes.
        await pending.done.promise;
      }
    };
    return wait();
  };

  /** Run `work` after everything already queued on the chat; a failure does not wedge the queue. */
  /**
   * WP-10 step B: M1 hears of a driver's rows only once they are durable, and of everything in the order it happened
   * (ChatRunSlot.tla: `complete`, `acknowledge`, a steer's answer and `quiescent` each wait for `Synced`). A delivery
   * waits for its rows' flush and for every delivery before it; with nothing waiting, it is made at once. A failed
   * flush drops its delivery: the log is poisoned or fenced, the ledger is refolded on the next open, and the driver's
   * next write or barrier fails its attempt.
   *
   * @param store - The chat.
   * @param durable - The flush the delivery waits for, if any.
   * @param send - The delivery.
   */
  const inOrder = (store: ChatStore, durable: Promise<void> | undefined, send: () => void): void => {
    const prior = store.outbox;
    if (prior === undefined && durable === undefined) {
      send();
      return;
    }
    const slot: { mine?: Promise<void> } = {};
    // async-iife: bootstrap -- a delivery queues behind the ones before it; nothing awaits it.
    slot.mine = (async () => {
      try {
        await prior;
        if (durable !== undefined) {
          try {
            await durable;
          } catch {
            store.ledger = undefined;
            return;
          }
        }
        send();
      } finally {
        if (store.outbox === slot.mine) {
          store.outbox = undefined;
        }
      }
    })();
    store.outbox = slot.mine;
  };

  /** Until no delivery to M1 waits on a flush for this chat ({@link inOrder}); a failed flush drops, never rejects. */
  const drained = async (chatId: ChatId): Promise<void> => {
    const pending = (): Promise<void> | undefined => stores.get(chatId)?.outbox;
    for (let waiting = pending(); waiting !== undefined; waiting = pending()) {
      // oxlint-disable-next-line no-await-in-loop -- a delivery queued meanwhile is waited for too.
      await waiting;
    }
  };

  const serial = async <Result>(chatId: ChatId, work: () => Promise<Result>): Promise<Result> => {
    const store = storeOf(chatId);
    const previous = store.chain;
    const run = async (): Promise<Result> => {
      await previous;
      return work();
    };
    const result = run();
    store.chain = absorbed(result);
    return result;
  };

  const logOf = async (chatId: ChatId): Promise<DurableEventLog> => {
    const store = storeOf(chatId);
    if (store.log === undefined) {
      if (logsReleased) {
        throw coded('HOST_CLOSED' satisfies RefusalCode, 'The Tau agent host is closed.');
      }
      const opened = options.openEventLog(chatId);
      store.log = opened;
      const forget = async (): Promise<void> => {
        try {
          await opened;
        } catch {
          if (store.log === opened) {
            store.log = undefined;
          }
        }
      };
      void forget();
    }
    return store.log;
  };

  const readRows = async (chatId: ChatId): Promise<readonly AgentLogEvent[]> => {
    const log = await logOf(chatId);
    return log.read();
  };

  /** Settle a promise nobody reads, so its rejection is not reported as unhandled. */
  const settleQuietly = async (pending: Promise<unknown>): Promise<void> => {
    try {
      await pending;
    } catch {
      /* Answered elsewhere: the race already took the outcome. */
    }
  };

  /**
   * Approvals a call of this host recalled, by run and interrupt: spent the moment a call recalls one, so two
   * parallel calls under one key never both use one answer (GM.r1 L4). The `approval.spent` row the recall writes
   * before answering, and the output row's `approval` mark, are the durable spend a later incarnation reads (D23).
   *
   * ponytail: grows by one entry per recalled approval for the host's life; drop a run's entries when it settles if
   * a host ever serves enough approvals for that to matter.
   */
  const recalledApprovals = new Set<string>();

  /**
   * A tool's resolved approval under `key` in this run, until a call uses it (D5).
   *
   * The request row names the key and the tool; the answer is the `resolved` row of the same interrupt. The call that
   * recalls an answer spends it: an `approval.spent` row (D23), then its output row (`metadata.approval`), and this
   * host remembers the recall, so a later call under the same key asks again rather than reusing one decision twice
   * (GM.r1 M1). A `released` row hands back an answer whose recalling call threw.
   */
  const recallApproval = async (
    { chatId, runId }: Readonly<{ chatId: ChatId; runId: string }>,
    key: string,
  ): Promise<HostToolApprovalRecord | undefined> => {
    const rows = await readRows(chatId);
    const asked = new Map<string, JsonObject>();
    const answered: HostToolApprovalRecord[] = [];
    const spent = new Set<string>();
    for (const row of rows) {
      if (row.runId !== runId) {
        continue;
      }
      if (row.type === 'message.appended' && row.message.role === 'tool-output') {
        const approval: unknown = row.message.metadata?.['approval'];
        if (typeof approval === 'object' && approval !== null && 'interruptId' in approval) {
          spent.add(String(approval.interruptId));
        }
      } else if (row.type === 'approval.spent') {
        if (row.phase === 'spent') {
          spent.add(row.interruptId);
        } else {
          spent.delete(row.interruptId);
        }
      } else if (row.type === 'interrupt.recorded' && isJsonObject(row.payload)) {
        const { context } = row.payload;
        if (row.phase === 'requested' && isJsonObject(context) && context['approvalKey'] === key) {
          const { approvalKey: _key, approvalTool: _tool, approvalCall: _call, ...payload } = context;
          asked.set(row.interruptId, payload);
        } else if (row.phase === 'resolved' && asked.has(row.interruptId)) {
          const { outcome, optionId, response } = row.payload;
          if (outcome === 'approved' || outcome === 'denied' || outcome === 'cancelled') {
            answered.push({
              payload: asked.get(row.interruptId)!,
              resolution: {
                interruptId: row.interruptId,
                outcome,
                ...(typeof optionId === 'string' ? { optionId } : {}),
                ...(response === undefined ? {} : { payload: response }),
              },
            });
          }
        }
      }
    }
    const found = answered.findLast(
      ({ resolution }) =>
        !spent.has(resolution.interruptId) && !recalledApprovals.has(`${runId}/${resolution.interruptId}`),
    );
    if (found !== undefined) {
      /* Claimed after the read, with no await between: a parallel call's recall sees it spent (GM.r1 L4). */
      recalledApprovals.add(`${runId}/${found.resolution.interruptId}`);
    }
    return found;
  };

  /**
   * Hand the chat's answers to the tools that asked (D5, GM.r1 H2): after a `resolve-interrupt` or a `cancel` is
   * applied, each approval request that command's own rows answered goes to the registry's `answerApproval`, so what
   * the tool guards follows the person's answer whether or not the run continues. A Stop hands over only the requests
   * it cancelled, never an earlier approval. The registry is idempotent, so an answer handed over twice settles once.
   * A hand-over lost to a crash or a throwing registry is reconciled when the run continues: an applied `resume`
   * hands over every answered request of its run (without `commandId`).
   *
   * @param chatId - The chat the command named.
   * @param runId - The run it named.
   * @param selection - The command whose answers to hand over, or none for every answer of the run, and the log-read barrier.
   */
  const answerApprovals = async (
    chatId: ChatId,
    runId: string,
    selection: Readonly<{ commandId: CommandId | undefined; scanned: () => void }>,
  ): Promise<void> => {
    const { answerApproval } = options.toolRegistry;
    if (answerApproval === undefined) {
      return;
    }
    const asked = new Map<string, Readonly<{ toolName: string; payload: JsonObject }>>();
    const rows = await readRows(chatId);
    selection.scanned();
    for (const row of rows) {
      if (row.runId !== runId || row.type !== 'interrupt.recorded' || !isJsonObject(row.payload)) {
        continue;
      }
      const { context } = row.payload;
      if (row.phase === 'requested' && isJsonObject(context) && typeof context['approvalTool'] === 'string') {
        const { approvalKey: _key, approvalTool: toolName, approvalCall: _call, ...payload } = context;
        asked.set(row.interruptId, { toolName, payload });
      } else if (
        row.phase === 'resolved' &&
        asked.has(row.interruptId) &&
        (selection.commandId === undefined || row.commandId === selection.commandId)
      ) {
        const { outcome, optionId, response } = row.payload;
        if (outcome === 'approved' || outcome === 'denied' || outcome === 'cancelled') {
          // oxlint-disable-next-line no-await-in-loop -- one tool's answer at a time, in the order the chat gave them.
          await answerApproval({
            ...asked.get(row.interruptId)!,
            resolution: {
              interruptId: row.interruptId,
              outcome,
              ...(typeof optionId === 'string' ? { optionId } : {}),
              ...(response === undefined ? {} : { payload: response }),
            },
          });
        }
      }
    }
  };

  /**
   * The approval a Tau attempt's tool asks through (D5): the run's native durable interrupt.
   *
   * Asking sends the chat's own `interrupt` command, keyed by the tool call, as a person's operator interrupt would:
   * M1 aborts this attempt's driver and records `interrupt.recorded` and `paused` as its ending (running.tau, D10,
   * TS-R10). The call therefore never answers; it rejects saying the run paused for the person, which is what its
   * output row tells the model. The decision resolves the interrupt; the next attempt is told the answer and the
   * tool's `recall` finds it.
   *
   * A recalled answer is spent durably before the tool is told it (D23, I13): the `approval.spent` row is appended
   * through the attempt's own gated chain and persisted, so a host that dies after the tool's effect started and
   * before its output row cannot let the next incarnation recall the same answer. A spend that cannot be written
   * (the attempt already ended) releases the claim and fails the call before any effect.
   *
   * @param key - The attempt the tool runs in.
   * @param invocation - The tool call asking.
   * @param append - The attempt's gated row writer.
   * @returns The approval for that call, the recalled approval it used, if any, and how to hand it back.
   */
  const approvalFor = (
    key: TurnAttemptKey,
    invocation: Readonly<{ toolCallId: ToolCallId; toolName: string; signal: AbortSignal }>,
    append: (bodies: readonly LogRowBody[]) => Promise<void>,
  ): Readonly<{ approve: HostToolApproval; spent: () => InterruptId | undefined; release: () => Promise<void> }> => {
    let spent: Readonly<{ interruptId: InterruptId; approvalKey: string }> | undefined;
    const spendRow = (phase: 'spent' | 'released', claim: NonNullable<typeof spent>): LogRowBody => ({
      type: 'approval.spent',
      phase,
      interruptId: claim.interruptId,
      toolCallId: invocation.toolCallId,
      approvalKey: claim.approvalKey,
    });
    const recall = async (approvalKey: string): Promise<HostToolApprovalRecord | undefined> => {
      if (spent !== undefined) {
        /* One call spends at most one answer: a second recall asks again. */
        return undefined;
      }
      const record = await recallApproval(key, approvalKey);
      if (record === undefined) {
        return undefined;
      }
      const claim = { interruptId: record.resolution.interruptId, approvalKey };
      try {
        await append([spendRow('spent', claim)]);
      } catch (error) {
        recalledApprovals.delete(`${key.runId}/${claim.interruptId}`);
        throw error;
      }
      spent = claim;
      return record;
    };
    const release = async (): Promise<void> => {
      const claim = spent;
      if (claim === undefined) {
        return;
      }
      spent = undefined;
      /* Durable first: a crash before the release lands keeps the answer spent, never usable twice. */
      await append([spendRow('released', claim)]);
      recalledApprovals.delete(`${key.runId}/${claim.interruptId}`);
    };
    const approve = async (request: Parameters<HostToolApproval>[0]): Promise<InterruptResolution> => {
      if (request.key !== undefined) {
        const prior = await recall(request.key);
        if (prior !== undefined) {
          return prior.resolution;
        }
      }
      const { signal } = invocation;
      const aborted = Promise.withResolvers<never>();
      const onAbort = (): void => {
        aborted.reject(new Error(`The run paused for the person's approval: ${request.prompt}`));
      };
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const ask = async (): Promise<never> => {
        const answer = await execute({
          type: 'interrupt',
          /* One key per tool call of an attempt, so asking again answers from the applied set. */
          commandId: await commandIdFrom(`approval:${key.runId}/${String(key.attempt)}/${invocation.toolCallId}`),
          payload: {
            chatId: key.chatId,
            runId: storedRunId(key.runId),
            interruptId: createInterruptId(),
            kind: 'approval',
            prompt: request.prompt,
            payload: {
              ...request.payload,
              ...(request.key === undefined ? {} : { approvalKey: request.key }),
              approvalTool: invocation.toolName,
              approvalCall: invocation.toolCallId,
            },
          },
        });
        const refused = refusal(answer);
        if (refused) {
          throw refused;
        }
        /* Applied: M1 is ending this attempt, and the abort answers the call. */
        return aborted.promise;
      };
      const answered = ask();
      try {
        return await Promise.race([aborted.promise, answered]);
      } finally {
        signal.removeEventListener('abort', onAbort);
        /* The loser of the race settles later with nobody listening. */
        void settleQuietly(answered);
        void settleQuietly(aborted.promise);
      }
    };
    return { approve: Object.assign(approve, { recall }), spent: () => spent?.interruptId, release };
  };

  /** A Tau attempt's tools, each call carrying its approval and marking the recalled one it used (D5). */
  const approvingTools = (
    key: TurnAttemptKey,
    tools: ToolRegistry,
    append: (bodies: readonly LogRowBody[]) => Promise<void>,
  ): ToolRegistry => ({
    list: () => tools.list(),
    invoke: async (invocation) => {
      const { approve, spent, release } = approvalFor(key, invocation, append);
      let result: Awaited<ReturnType<ToolRegistry['invoke']>>;
      try {
        result = await tools.invoke({ ...invocation, approve });
      } catch (error) {
        /* The call produced no output, so its claim is released and a retry recalls the approval rather than asking. */
        await release().catch(() => undefined);
        throw error;
      }
      const interruptId = spent();
      return interruptId === undefined ? result : { ...result, approval: { interruptId } };
    },
  });

  /**
   * Keep a live run's chat moving for the other devices (XD3, {@link runHeartbeatMilliseconds}). Armed by every write;
   * each tick writes a heartbeat when the chat has gone a full interval without a row, and otherwise publishes rows written
   * since the last publish once an interval has passed since it, then re-arms while the run is
   * live, the incarnation that wrote under the term is still the chat's, and the host is open.
   *
   * @param chatId - The chat.
   */
  const heartbeatInterval = options.delays?.runHeartbeat ?? runHeartbeatMilliseconds;
  /*
   * XD3: ask the placement to record the chat's ref; a publish that fails is the next heartbeat's to repeat. Records
   * whether the chat reaches another device: shared only on an applied publish; not shared when the placement refuses
   * `CHAT_NOT_SHARED` or has no publish verb at all (that answer stands for one heartbeat interval); unknown after a
   * fence or a failure, which writes no heartbeat either and is asked again the next interval.
   */
  const publishChat = async (store: ChatStore, chatId: ChatId): Promise<boolean> => {
    const notShared = (): boolean => {
      store.sharing = { shared: false, until: elapsed() + heartbeatInterval };
      return false;
    };
    const publish = options.placement?.publish;
    if (publish === undefined) {
      return notShared();
    }
    let answer: Awaited<ReturnType<typeof publish>>;
    try {
      answer = await publish({ requestId: generatePlacementRequestId(), chatId });
    } catch {
      /* No answer says nothing about sharing: unknown, so no heartbeat, and asked again the next interval. */
      store.sharing = undefined;
      return false;
    }
    if (answer.status === 'refused' && answer.code === 'CHAT_NOT_SHARED') {
      return notShared();
    }
    if (answer.status !== 'applied' && answer.status !== 'replayed') {
      /* A fenced session says nothing about sharing either (an offline remote still answers `applied`). */
      store.sharing = undefined;
      return false;
    }
    store.sharing = { shared: true };
    return true;
  };
  /**
   * What the placement last said about sharing (XD3): `shared`; `not-shared` while that answer is under an interval
   * old; `recheck` once it is older (a remote may have been added); `unknown` before any answer, or after a fence or a
   * failure.
   */
  const sharingOf = (store: ChatStore): 'shared' | 'not-shared' | 'recheck' | 'unknown' => {
    const { sharing } = store;
    if (sharing === undefined) {
      return 'unknown';
    }
    if (sharing.shared) {
      return 'shared';
    }
    return elapsed() < sharing.until ? 'not-shared' : 'recheck';
  };
  const pausedHold = options.delays?.pausedRunHold ?? pausedRunHoldMilliseconds;
  /** Whether the chat's current run is paused here and still inside its hold (XD3). */
  const pauseHeld = (store: ChatStore | undefined): boolean =>
    store?.ledger !== undefined &&
    chatRunState(store.ledger) === 'paused' &&
    store.pausedAt !== undefined &&
    elapsed() - store.pausedAt < pausedHold;
  /**
   * The run a heartbeat may be written for now, under which term, or `undefined` when none may: the host is open, the
   * chat's incarnation is the one that armed it and its log is open, its run is live, and this host already wrote the
   * chat under the incarnation's term. A heartbeat never opens a term (RA-R9: that is a person's command's to claim),
   * so an old paused chat that is only reopened writes nothing. A paused run is held for
   * {@link pausedRunHoldMilliseconds} from its pause, and no longer.
   *
   * @param store - The chat's state.
   * @param chatId - The chat.
   * @param deliver - The incarnation that armed the heartbeat.
   * @returns The run and term, or `undefined`.
   */
  const heartbeatTarget = (
    store: ChatStore,
    chatId: ChatId,
    deliver: ChatStore['deliver'],
  ): Readonly<{ runId: StoredRunId; leaderEpoch: string }> | undefined => {
    const { ledger, wrote } = store;
    const runId = ledger?.currentRunId;
    const leaderEpoch = termOf(chatId);
    const state = ledger === undefined ? 'none' : chatRunState(ledger);
    const held = state !== 'paused' || pauseHeld(store);
    return closed ||
      deliver === undefined ||
      store.deliver !== deliver ||
      store.log === undefined ||
      runId === undefined ||
      leaderEpoch === undefined ||
      wrote?.leaderEpoch !== leaderEpoch ||
      !liveRunStates.has(state) ||
      !held
      ? undefined
      : { runId, leaderEpoch };
  };
  const armHeartbeat = (chatId: ChatId, heartbeatDelay?: number): void => {
    const store = storeOf(chatId);
    const { deliver } = store;
    if (closed || deliver === undefined) {
      return;
    }
    /* One heartbeat per chat, for its current incarnation: one an older incarnation armed is replaced, never kept. */
    if (store.heartbeat !== undefined) {
      if (store.heartbeat.deliver === deliver) {
        return;
      }
      store.heartbeat.cancel();
    }
    /* Asked once at the run's start, so its first heartbeat already knows whether the chat is shared. */
    const starting = heartbeatTarget(store, chatId, deliver);
    if (store.sharing === undefined && starting !== undefined && store.sharingAsked !== starting.runId) {
      store.sharingAsked = starting.runId;
      void publishChat(store, chatId);
    }
    const clock: HostClock = options.clock ?? globalThis;
    const tick = async (): Promise<void> => {
      if (store.heartbeat?.deliver === deliver) {
        store.heartbeat = undefined;
      }
      const target = heartbeatTarget(store, chatId, deliver);
      if (target === undefined) {
        return;
      }
      /* HA-I10: the writer's marker stays fresh on every tick, shared or not, outside `serial` and before any publish,
       * so a held chain or a hung publish never delays it. Fire and forget; a failed touch only ages the marker. */
      const touch = async (): Promise<void> => {
        try {
          const log = await store.log;
          await log?.touch?.();
        } catch {
          /* A failed touch only ages the marker. */
        }
      };
      void touch();
      /* A held chain or a hung recheck stalls this tick and so the next: the marker keeps its cadence meanwhile. */
      const touchingWhile = async <T>(work: Promise<T>): Promise<T> => {
        let timer: unknown;
        /* Only while the chat still has a live run to mark: a settled or closed one stops touching. */
        const again = (): void => {
          if (!closed && heartbeatTarget(store, chatId, deliver) !== undefined) {
            void touch();
            arm();
          }
        };
        const arm = (): void => {
          timer = clock.setTimeout(again, heartbeatInterval); // Bound: runHeartbeatMilliseconds.
          (timer as { unref?: () => void } | undefined)?.unref?.();
        };
        arm();
        try {
          return await work;
        } finally {
          clock.clearTimeout(timer);
        }
      };
      const { wrote } = store;
      /* What this tick decided on: a heartbeat is written only if no row lands before it does. */
      const decided = wrote;
      const at = elapsed();
      const quiet = wrote?.leaderEpoch === target.leaderEpoch ? at - wrote.at : heartbeatInterval;
      if (quiet < heartbeatInterval) {
        /* Rows were written within the interval, so no heartbeat; those rows are published on the same cadence, or a
         * busy run's chat would reach the other devices only when it settles and look stale there (XD3). A tick that
         * publishes them waits a whole interval for the next, so a heartbeat never publishes again moments later: the
         * newest row is then at most two intervals old, far inside the staleness bound. */
        const sincePublish = store.publishedAt === undefined ? heartbeatInterval : at - store.publishedAt;
        const unpublished = wrote !== undefined && (store.publishedAt === undefined || wrote.at > store.publishedAt);
        if (unpublished && sincePublish >= heartbeatInterval) {
          store.publishedAt = at;
          void publishChat(store, chatId);
          armHeartbeat(chatId);
          return;
        }
        const nextPublish = unpublished ? heartbeatInterval - sincePublish : heartbeatInterval;
        armHeartbeat(chatId, Math.min(heartbeatInterval - quiet, nextPublish));
        return;
      }
      /*
       * A heartbeat row is this run's liveness, and only a definite "not shared" (`CHAT_NOT_SHARED`, a project with no
       * remote) stops it: no other device reads the chat, and builds older than XD3 read the row as opaque. Unknown
       * (no answer yet, a fence, a failure) writes the row and publishes it, so publish trouble never makes a live run
       * look gone elsewhere. The chat is asked at the run's start (`armHeartbeat`), and a "not shared" is asked again
       * once an interval old, by that tick's one publish, before its row; no tick publishes twice.
       */
      const sharing = sharingOf(store);
      if (sharing === 'not-shared') {
        store.publishedAt = elapsed();
        armHeartbeat(chatId);
        return;
      }
      /* A recheck publishes first, and its answer decides this tick's row: shared or unknown writes it, unpublished
       * until the next tick, so the tick still publishes once. */
      const rechecked = sharing === 'recheck';
      if (rechecked) {
        store.publishedAt = elapsed();
        await touchingWhile(publishChat(store, chatId));
        if (sharingOf(store) === 'not-shared') {
          armHeartbeat(chatId);
          return;
        }
      }
      const heartbeat: LogRowBody = { type: 'run.heartbeat' };
      try {
        /* Checked again inside the chat's chain: a settlement or a `closeLog` queued ahead of this row wins, and a
         * closed log is never reopened for a heartbeat. */
        const committed = await touchingWhile(
          serial(chatId, async () => {
            const current = heartbeatTarget(store, chatId, deliver);
            /* A row written while this tick waited (for the chain, or for a recheck's answer) is the run's liveness
             * already, and its write armed the next tick: this one writes and publishes nothing, so two ticks never
             * both publish. */
            if (current === undefined || store.wrote !== decided) {
              return undefined;
            }
            return write(chatId, current.leaderEpoch, [{ runId: current.runId, body: heartbeat }]);
          }),
        );
        if (committed === undefined) {
          return;
        }
        inOrder(store, undefined, () => {
          if (store.deliver === deliver) {
            deliver({ type: 'rowsCommitted', ledger: committed.ledger, messageIds: committed.messageIds });
          }
        });
        /* Fire and forget: an offline remote queues the push, and an older session has no such verb. */
        if (!rechecked) {
          store.publishedAt = elapsed();
          void publishChat(store, chatId);
        }
      } catch {
        /* A fenced or closed log ends the heartbeat with the incarnation that wrote it. */
        return;
      }
      armHeartbeat(chatId);
    };
    /* The interval, or what is left of it since the chat's last row. */
    const timer: unknown = clock.setTimeout(() => {
      void tick();
    }, heartbeatDelay ?? heartbeatInterval); // Bound: runHeartbeatMilliseconds.
    /* A liveness signal never keeps a process open: a daemon that is shutting down exits on time (Node's timers). */
    (timer as { unref?: () => void } | undefined)?.unref?.();
    store.heartbeat = {
      deliver,
      cancel: () => {
        clock.clearTimeout(timer);
        store.heartbeat = undefined;
      },
    };
  };

  /**
   * This device for an external turn (round 27): what its marker is stamped with and whose records restore a session.
   * A host with no device provider stamps none and restores as it always has. A host given one that cannot read its
   * device (it answers none, or fails) fails closed: restoring without it would pass over this device's own stamped
   * sessions for an older unstamped one, and its marker, unstamped, would be restored by every device.
   *
   * @returns The device, `undefined` where no provider is configured, or `unreadable`.
   */
  const deviceOf = async (): Promise<Readonly<{ deviceId: SegmentDeviceId | undefined }> | 'unreadable'> => {
    if (options.deviceId === undefined) {
      return { deviceId: undefined };
    }
    try {
      const deviceId = await options.deviceId();
      return deviceId === undefined ? 'unreadable' : { deviceId };
    } catch {
      return 'unreadable';
    }
  };
  /** An external start's device: one that cannot be read refuses it `REVISIONS_UNAVAILABLE` (`wait`), before any row. */
  const deviceForExternalTurn = async (): Promise<Readonly<{ deviceId: SegmentDeviceId | undefined }>> => {
    const device = await deviceOf();
    if (device === 'unreadable') {
      throw coded(
        'REVISIONS_UNAVAILABLE' satisfies RefusalCode,
        'This device’s identity for its chats could not be read, so the external agent was not started; send it again.',
      );
    }
    return device;
  };
  /**
   * The session an external run resumes on: the newest this device's records name for the agent and its host, else the
   * run's own admission's. Where this device cannot be read, the run's own turn's record, which its own device wrote,
   * else its admission's: never another turn's, whose device is then unknown.
   */
  const resumedSession = async (
    events: readonly AgentLogEvent[],
    run: Readonly<{
      agentId: string;
      agent: ExternalRunKind;
      admission: Readonly<{ turnId?: TurnId | undefined; state?: JsonObject | undefined }> | undefined;
    }>,
  ): Promise<JsonObject | undefined> => {
    const { agentId, agent, admission } = run;
    const host = selectedHostOf(agent);
    if (!host.readable) {
      /* A stored selector whose host this build cannot read names another host's session, never this one's. */
      return undefined;
    }
    const { hostId } = host;
    const device = await deviceOf();
    const externalMessageId = externalTurnOf(events)?.messageId;
    const turnId = admission?.turnId ?? (externalMessageId === undefined ? undefined : turnIdOf(externalMessageId));
    const remembered =
      device === 'unreadable'
        ? turnId === undefined
          ? undefined
          : externalSessionOf(events, agentId, { hostId, turnId })
        : externalSessionOf(events, agentId, { hostId, deviceId: device.deviceId });
    return remembered ?? admission?.state;
  };
  /**
   * Ask the placement to pull the project's remote now (XD3, rounds 18 and 19), and answer whether this device can pull
   * the chat at all (round 27). Another device's run on the chat has been quiet here a while, and only pulls show
   * whether it stayed quiet there for the staleness bound (`foreignRunStanding`). At most once a heartbeat interval per
   * chat, on the monotonic clock; between asks the last answer stands. The ask is answered once made, not
   * once pulled, and waited for within the admission's segment bound: what the pull brings, the next command reads.
   *
   * A placement that cannot pull the chat (chat sync off, no remote, no record identity) answers `CHAT_NOT_SHARED`: no
   * pull evidence can then come, so the run cannot move here and no longer holds the chat. A placement with no pull
   * verb, or one fenced, failing or not answering in time, is taken to pull, and the run keeps holding the chat.
   *
   * @param chatId - The chat.
   * @returns Whether this device can pull the chat.
   */
  const askPull = async (chatId: ChatId): Promise<boolean> => {
    const store = storeOf(chatId);
    const pull = options.placement?.pull;
    const asked = elapsed();
    const since = store.pullAskedAt === undefined ? heartbeatInterval : asked - store.pullAskedAt;
    if (pull === undefined) {
      return true;
    }
    if (since < heartbeatInterval) {
      return store.pulls ?? true;
    }
    store.pullAskedAt = asked;
    let pulls = true;
    try {
      const answer = await withinSegmentBound(pull({ requestId: generatePlacementRequestId(), chatId }));
      pulls = !(answer?.status === 'refused' && answer.code === 'CHAT_NOT_SHARED');
    } catch {
      /* Unanswered or failing: no evidence this device cannot pull, so the run keeps holding the chat. */
    }
    store.pulls = pulls;
    return pulls;
  };

  /*
   * Read what sync brought once per dispatch of a command: the term check and the admission that follow one `execute`
   * share one refresh. A re-send of the same command (a `wait` refusal asks for exactly that) is a new dispatch and
   * reads again. Entries live only while their dispatch does.
   */
  const dispatches = new Map<string, Dispatch>();
  /** Each command a dispatch sent on to the registry, until its answer settles: a copy of it is a replay (round 22). */
  const reachedCommands = new Map<string, Promise<CommandAnswer>>();
  const releaseReached = async (commandId: CommandId, sent: Promise<CommandAnswer>): Promise<void> => {
    await absorbed(sent);
    if (reachedCommands.get(commandId) === sent) {
      reachedCommands.delete(commandId);
    }
  };
  /** A replay's answer (SC-R8, as the registry gives it): its original's, marked replayed where that applied durably. */
  const replayOf = async (original: Promise<CommandAnswer>): Promise<CommandAnswer> => {
    const settled = await original;
    return settled.status === 'applied' && settled.effect === 'durable' ? { ...settled, status: 'replayed' } : settled;
  };
  /**
   * End one dispatch's entry once its command is answered: when the registry's answer settles, or at once for a
   * command answered before it reached the registry (superseded by a Stop, refused by a check).
   */
  const releaseDispatch = async (
    commandId: CommandId,
    dispatch: Dispatch,
    answer: Promise<CommandAnswer> | undefined,
  ): Promise<void> => {
    if (answer !== undefined) {
      await absorbed(answer);
    }
    if (dispatches.get(commandId) === dispatch) {
      dispatches.delete(commandId);
    }
  };
  /** An admission's segment read, once per dispatch, and always bounded ({@link boundedRefresh}). */
  const refreshFor = async (log: DurableEventLog, commandId: CommandId): Promise<void> => {
    const dispatch = dispatches.get(commandId);
    if (dispatch?.refreshed === log) {
      return;
    }
    await boundedRefresh(log);
    if (dispatch !== undefined) {
      dispatch.refreshed = log;
    }
  };
  /*
   * Each chat's commands, in the order they arrive, until each has reached the registry: whatever a command awaits
   * first (a term check, an approval's fence) the commands behind it wait for. A Stop does not wait: it is applied at
   * once, and the commands still waiting when it arrives are refused `COMMAND_SUPERSEDED`. The newest command's turn; a
   * command with none ahead adds no wait.
   */
  const dispatchOrder = new Map<string, Promise<void>>();
  /** Each chat's Stops so far: a command that waited on its checks across one is superseded, not run. */
  const stops = new Map<string, number>();
  /** Whether the chat's open incarnation already wrote under the term it holds: only such a term can be stale. */
  const wroteUnderTerm = (chatId: ChatId): boolean => {
    const leaderEpoch = termOf(chatId);
    return leaderEpoch !== undefined && stores.get(chatId)?.wrote?.leaderEpoch === leaderEpoch;
  };
  /*
   * Admitted under a new term, propose it for the command's run's rows, now and synchronously (rounds 18 and 19,
   * {@link rowsTermOf}, {@link ChatTerms}): the run's first row is written under it and makes it the chat's term, and a
   * command answered other than applied withdraws it ({@link withdrawTerm}), so a refused command leaves the chat's
   * term, and a live run's heartbeats, as they were. Nothing is closed, so it holds whatever the incarnation holds (an
   * external agent waiting on its person keeps its slot), nothing behind it waits on a close, and the command's rows
   * never land under the old term.
   */
  const rehome = (
    chatId: ChatId,
    admitted: TermAdmission,
    { admission, runId, says = [] }: Pick<TermProposal, 'admission' | 'runId'> & { says?: readonly ChatRunRow[] },
  ): void => {
    const store = storeOf(chatId);
    if (says.length > 0) {
      store.carried = [...(store.carried ?? []), { admission, runId, says }];
    }
    const held = registry.termOf(chatId);
    if (held === undefined) {
      return;
    }
    const leaderEpoch = rowsTermOf(admitted, held, createTerm);
    if (leaderEpoch !== held) {
      store.terms = {
        ...store.terms,
        proposed: [...(store.terms?.proposed ?? []), { replaces: held, leaderEpoch, admission, runId }],
      };
    }
  };
  /**
   * A command's answer: one other than applied withdraws what its own admission proposed and carried
   * ({@link termsAfterAnswer}, {@link carriedAfterAnswer}; round 22), and nothing of another admission's, a replayed
   * command's original included. A dispatch this host did not admit (a replay) withdraws nothing.
   */
  const withdrawAdmission = async (
    chatId: ChatId,
    dispatch: Dispatch,
    answer: Promise<CommandAnswer> | undefined,
  ): Promise<void> => {
    const applied = await (answer ?? Promise.resolve(undefined)).then(
      (settled) => settled?.status === 'applied',
      () => false,
    );
    const store = stores.get(chatId);
    if (store?.terms !== undefined) {
      store.terms = termsAfterAnswer(store.terms, dispatch.admission, applied);
    }
    if (store?.carried !== undefined) {
      store.carried = carriedAfterAnswer(store.carried, dispatch.admission, applied);
    }
  };
  /** Each admission's own key (round 22): a re-sent command shares its original's id, never its admission. */
  let admissionCount = 0;
  /**
   * The one cross-device admission of every command that starts or continues a run (round 20, {@link commandAdmission};
   * `admit` in ChatLedger.lean, T13): a start, a Resume and an approval. After this dispatch's read of what sync brought
   * (every admission's bounded, round 26: it runs in the chat's dispatch turn), it checks the run's and the other devices' runs' standing, decides the term and proposes
   * a new one ({@link rehome}), and hands the command's run's first batch with a place for them ({@link carriedPlace})
   * the turn of every abandoned foreign run it goes on past, so every device reads that run taken over whichever command
   * passed it.
   *
   * The cross-device run fence (XD3): another device's synced segment holds a run it has not settled, and that run is
   * not abandoned, so nothing runs on the chat until it settles. A run is never moved between devices while it is in
   * flight (OQ-N21: refuse or interrupt-and-seal; this host refuses). The refusal is a `wait`: the same command is
   * admitted once sync brings that run's settlement, or once pulls found its segment as it is for more than
   * {@link foreignRunStaleMilliseconds}. A run quiet here a while awaits such pulls, so the refusal asks the placement
   * for one ({@link askPull}), unless it cannot pull the chat at all. An approval of a run another device took over is refused `RUN_TAKEN_OVER`.
   *
   * A new term for a turn another device's turn came between (XD1): an incarnation keeps one term while it stays open,
   * and a term's rows merge together, ordered by the term's start (CL-R14), so a command admitted after this
   * incarnation wrote under its term and read another device's rows since is written under a new term that starts
   * after them. What "since" means is what this host read, not when the other device's clock says it wrote.
   *
   * It fails closed: a check that fails with anything but a decision refuses the command with a `wait` code, the read's
   * own when it has one, else `SEGMENTS_UNREADABLE`. Nothing is forwarded unchecked.
   *
   * @param chatId - The chat.
   * @param log - Its log.
   * @param command - The command, its run and verb, and its dispatch, which keeps the admission it is given.
   */
  const admitAcross = async (
    chatId: ChatId,
    log: DurableEventLog,
    command: Readonly<{ commandId: CommandId; runId: StoredRunId; verb: AdmissionVerb; dispatch: Dispatch }>,
  ): Promise<void> => {
    const { dispatch } = command;
    let runs: readonly ForeignRun[] = [];
    let admitted: CommandAdmission;
    let at = 0;
    let pulls = true;
    try {
      await refreshFor(log, command.commandId);
      const takenOver = command.verb === 'approve' && (await log.runTakenOver?.(command.runId)) === true;
      /* An unread segment may hold a live run: `foreignRuns` rejects `SEGMENTS_UNREADABLE` (`wait`), never answers none. */
      runs = takenOver ? [] : ((await log.foreignRuns?.()) ?? []);
      const foreignWrote = wroteUnderTerm(chatId) && (await log.foreignWroteSinceTermBegan?.()) === true;
      at = now().getTime();
      const asked = at;
      pulls = runs.some((run) => foreignRunStanding(run, asked).awaitsPull) ? await askPull(chatId) : true;
      admitted = commandAdmission(command.verb, {
        takenOver,
        foreignWrote,
        foreign: runs.map((run) => ({
          runId: run.runId,
          abandoned: isAbandonedForeignRun(run, asked, { pulls }),
          said: run.takenOver === true,
          words: run.words !== undefined,
        })),
      });
    } catch (error) {
      const { code, message } = codedFailureDetail(error);
      if (code !== undefined && refusalOf(code).retry === 'wait') {
        throw error;
      }
      throw coded(
        'SEGMENTS_UNREADABLE' satisfies RefusalCode,
        `Whether another device is running this chat could not be checked, so nothing was run: ${message}`,
        { details: { unchecked: code ?? 'uncoded' } },
      );
    }
    if ('refused' in admitted) {
      if (admitted.refused === 'RUN_TAKEN_OVER') {
        throw coded(
          'RUN_TAKEN_OVER' satisfies RefusalCode,
          'Another device found this paused turn abandoned and went on with the chat, so its request can no longer be approved here. Deny it, then send what you want next.',
        );
      }
      const held = liveForeignRun(runs, at, { pulls })!;
      throw coded(
        'RUN_ACTIVE_ON_ANOTHER_DEVICE' satisfies RefusalCode,
        `Chat ${chatId} is running on another device; send this again once that run finishes.`,
        {
          details: {
            deviceId: held.deviceId,
            runId: held.runId,
            state: held.state,
            lastRecordedAt: new Date(held.lastRecordedAt).toISOString(),
            /* The earliest a pull can show it abandoned: one that finds nothing newer after this. */
            staleAt: new Date(held.observedAt + foreignRunStaleMilliseconds).toISOString(),
          },
        },
      );
    }
    const passed = new Set(admitted.says);
    admissionCount += 1;
    dispatch.admission = admissionCount;
    rehome(chatId, admitted.admitted, {
      admission: admissionCount,
      runId: command.runId,
      says: runs.flatMap((run): ChatRunRow[] =>
        passed.has(run.runId) && run.words !== undefined
          ? [{ runId: run.runId, body: { type: 'message.appended', message: abandonedTurnOf(run.words) } }]
          : [],
      ),
    });
  };

  /**
   * A start's or a Resume's admission ({@link admitAcross}), once per dispatch. Where the chat's incarnation already
   * wrote under its term, it runs before the command reaches the registry ({@link admitBeforeRegistry}): the commands
   * behind it wait for it, and a Stop supersedes it. A first command is reserved synchronously and admitted here, as the
   * registry prepares it.
   */
  const admitOnce = async (
    chatId: ChatId,
    log: DurableEventLog,
    command: Readonly<{ commandId: CommandId; runId: StoredRunId; verb: AdmissionVerb }>,
  ): Promise<void> => {
    const dispatch = dispatches.get(command.commandId) ?? {};
    if (dispatch.admitted !== true) {
      await admitAcross(chatId, log, { ...command, dispatch });
    }
  };
  const admitBeforeRegistry = (
    command: Readonly<{
      commandId: CommandId;
      type: 'start' | 'resume';
      payload: Readonly<{ chatId: ChatId; runId: StoredRunId }>;
    }>,
    dispatch: Dispatch,
  ): Promise<CommandAnswer | undefined> | undefined => {
    const opened = stores.get(command.payload.chatId)?.log;
    return opened === undefined || !wroteUnderTerm(command.payload.chatId)
      ? undefined
      : admitOpened(command, dispatch, opened);
  };
  const admitOpened = async (
    command: Parameters<typeof admitBeforeRegistry>[0],
    dispatch: Dispatch,
    opened: Promise<DurableEventLog>,
  ): Promise<CommandAnswer | undefined> => {
    const { chatId, runId } = command.payload;
    try {
      await admitAcross(chatId, await opened, { commandId: command.commandId, runId, verb: command.type, dispatch });
      dispatch.admitted = true;
      return undefined;
    } catch (error) {
      if (opened !== stores.get(chatId)?.log) {
        /* The log closed meanwhile: the registry opens the chat again and admits the command as it prepares it. */
        return undefined;
      }
      const { code, message, details } = codedFailureDetail(error);
      return {
        commandId: command.commandId,
        generation: storeOf(chatId).ledger?.maxEpoch ?? 0,
        status: 'refused',
        effect: 'not-applied',
        code: code ?? ('SEGMENTS_UNREADABLE' satisfies RefusalCode),
        message,
        ...(details === undefined ? {} : { details }),
      };
    }
  };

  /**
   * Wait for `work` at most the admission's segment bound: past it, the wait is refused `SEGMENTS_UNREADABLE` (`wait`)
   * and the chat's dispatch turn is released (round 26). The work itself goes on; nothing that waits behind it in the
   * log's write queue is held by it (round 27).
   */
  const withinSegmentBound = async <Result>(work: Promise<Result> | undefined): Promise<Result | undefined> => {
    if (work === undefined) {
      return undefined;
    }
    const clock: HostClock = options.clock ?? globalThis;
    const expired = Promise.withResolvers<'expired'>();
    const timer: unknown = clock.setTimeout(() => {
      expired.resolve('expired');
    }, options.delays?.segmentRefresh ?? segmentRefreshMilliseconds); // Bound: segmentRefreshMilliseconds.
    (timer as { unref?: () => void } | undefined)?.unref?.();
    const settled = async (): Promise<Readonly<{ result: Result }>> => ({ result: await work });
    try {
      const first = await Promise.race([settled(), expired.promise]);
      if (first === 'expired') {
        throw Object.assign(new Error('The other devices’ copies of this chat could not be read in time.'), {
          code: 'SEGMENTS_UNREADABLE' satisfies RefusalCode,
        });
      }
      return first.result;
    } finally {
      clock.clearTimeout(timer);
    }
  };
  /** An admission's segment read, bounded ({@link withinSegmentBound}): one that does not finish in time is unreadable. */
  const boundedRefresh = async (log: DurableEventLog): Promise<void> => {
    await withinSegmentBound(log.refresh?.());
  };
  /**
   * The cross-device admission of an approval (XD3, round 17). An approval lets the paused run's tool act on it at
   * once: it continues the run, so it is admitted as a Resume is ({@link termAdmission}), after a bounded read of the
   * other devices' segments and before any row. It is refused `RUN_TAKEN_OVER` once another device found the run
   * abandoned, said its turn and went on past it: the tool would act on a project that device has changed since, and
   * its rows would land beside that device's turn. It is refused while another device holds the chat, since a pause
   * stops holding it after {@link pausedRunHoldMilliseconds}. Admitted after this device read another device's rows
   * since its incarnation's term began, it is written under a new term that starts after them. A denial or a
   * cancellation ends the paused run and is never refused.
   *
   * Round 22: a segment that cannot be read refuses it `SEGMENTS_UNREADABLE` (`wait`) inside the pause's own hold too.
   * Another device judges this run abandoned on its own pulls of the remote's copy of this segment, and this host
   * cannot know when its heartbeats last reached that copy (a publish is answered once queued, not once pushed), so no
   * part of the hold is one in which no other device could have found it abandoned and gone on past it in that very
   * segment (`t15_unread_refused` in ChatLedgerProofs.lean).
   *
   * @param approval - The approval's command, the chat its paused run belongs to, and that run.
   * @param dispatch - The approval's dispatch, which keeps its admission.
   * @returns The refusal, or `undefined` to apply it.
   */
  const admitApproval = async (
    { commandId, chatId, runId }: Readonly<{ commandId: CommandId; chatId: ChatId; runId: StoredRunId }>,
    dispatch: Dispatch,
  ): Promise<CommandAnswer | undefined> => {
    const store = storeOf(chatId);
    const refused = (code: string, message: string, details: Record<string, unknown> | undefined): CommandAnswer => ({
      commandId,
      generation: store.ledger?.maxEpoch ?? 0,
      status: 'refused',
      effect: 'not-applied',
      code,
      message,
      ...(details === undefined ? {} : { details }),
    });
    try {
      /* Open or not, the log is read: a takeover is in the segments, whether or not a driver waits here. */
      const log = await logOf(chatId);
      await admitAcross(chatId, log, { commandId, runId, verb: 'approve', dispatch });
      return undefined;
    } catch (error) {
      const { code, message, details } = codedFailureDetail(error);
      /* Fail closed (round 20): a log that does not open, or any failure that is not a decision, refuses retryably. */
      if (code === undefined || (code !== 'RUN_TAKEN_OVER' && refusalOf(code).retry !== 'wait')) {
        return refused('SEGMENTS_UNREADABLE' satisfies RefusalCode, message, { unchecked: code ?? 'uncoded' });
      }
      return refused(
        code,
        code === 'RUN_ACTIVE_ON_ANOTHER_DEVICE'
          ? `${message} This paused turn stopped holding the chat, and another device has taken it over; deny the request or resume the turn once that run finishes.`
          : message,
        details,
      );
    }
  };

  const messagesOf = async (chatId: ChatId): ReturnType<DurableEventLog['messages']> => {
    const log = await logOf(chatId);
    return log.messages();
  };

  const readBatchOf = async (
    chatId: ChatId,
    request: Parameters<DurableEventLog['readBatch']>[0],
  ): ReturnType<DurableEventLog['readBatch']> => {
    const log = await logOf(chatId);
    return log.readBatch(request);
  };

  const ledgerOf = async (chatId: ChatId): Promise<ChatLedger> => {
    const store = storeOf(chatId);
    if (store.ledger !== undefined) {
      return store.ledger;
    }
    const log = await logOf(chatId);
    const read = foldPhysicalChatLedger(emptyChatLedger, await log.read());
    // `read` returns rows only; a quarantined line the ledger never saw still breaks the history (CL-S2).
    const folded = (await log.historyIntact()) ? read : { ...read, historyIntact: false };
    store.ledger = folded;
    for (const runId of Object.keys(folded.runs)) {
      runChats.set(runId, chatId);
    }
    return folded;
  };

  /**
   * Whether the chat's durable ledger records the command applied, read before this host admits it (round 23): from
   * the ledger as loaded ({@link ledgerOf}), never only from what happens to be in memory, since an idle eviction, a
   * fenced log, a reopen or a restart unloads it, and a copy read against nothing ran full admission. A command this
   * host does not admit itself before the registry (a start or resume on a chat whose log is not open) is left to the
   * registry, which reads the ledger as it opens the chat and answers a copy `replayed`. A log that does not open reads
   * as nothing applied: admission then fails closed.
   *
   * @param chatId - The chat the command is ordered in.
   * @param command - The command, a copy of an applied one or not.
   * @returns Whether it is applied: at once when the ledger is loaded or need not be.
   */
  const appliedDurably = (chatId: ChatId, command: HostCommand): boolean | Promise<boolean> => {
    const store = storeOf(chatId);
    const applied = (ledger: ChatLedger | undefined): boolean => ledger?.applied[command.commandId] !== undefined;
    const admitsHere =
      store.log !== undefined || (command.type === 'resolve-interrupt' && command.payload.outcome === 'approved');
    /* Answered at once when nothing need be loaded: a start's reservation is synchronous with its command. */
    const loaded = async (): Promise<boolean> => {
      try {
        return applied(await ledgerOf(chatId));
      } catch {
        return false;
      }
    };
    return store.ledger !== undefined || !admitsHere ? applied(store.ledger) : loaded();
  };

  const dropLog = async (chatId: ChatId): Promise<void> => {
    const store = storeOf(chatId);
    const { log } = store;
    if (closed) {
      store.final = store.ledger ?? store.final;
    }
    store.log = undefined;
    store.ledger = undefined;
    const opened = await log?.catch(() => undefined);
    await opened?.close();
  };

  const wake = (store: ChatStore): void => {
    for (const reader of new Set(store.readers)) {
      reader();
    }
  };

  /** Resolves on the chat's next durable row, the host closing, or `signal`. */
  const nextRow = (chatId: ChatId, signal?: AbortSignal): Readonly<{ promise: Promise<void>; release(): void }> => {
    const waiting = Promise.withResolvers<void>();
    const store = storeOf(chatId);
    const release = (): void => {
      store.readers.delete(release);
      signal?.removeEventListener('abort', release);
      waiting.resolve();
    };
    store.readers.add(release);
    signal?.addEventListener('abort', release, { once: true });
    if (signal?.aborted) {
      release();
    }
    return { promise: waiting.promise, release };
  };

  /* D13: a run edits only through its placement's lease, so a host with no placement runs none. */
  const refuseUnplaced = (): void => {
    if (options.placement === undefined) {
      throw coded(
        'REVISIONS_UNAVAILABLE' satisfies RefusalCode,
        'This host has no revision placement, so it cannot run an agent turn. Open the project and send again.',
        { effect: 'not-applied' },
      );
    }
  };

  /**
   * The person's turns a batch says as data (XD3). A run that settles `failed` before it committed its turn appends
   * the message it was admitted with in the same batch, just before its `failed` row, whichever incarnation settles it:
   * its own driver, or the next one abandoning it as an orphan. The ledger then reads that turn as committed, so a
   * Resume does not commit it again, and every copy of it merges as one in the history (`abandonedTurnOf`). The turns
   * of other devices' runs a command goes on past are its admission's ({@link admitAcross}), carried by its run's first
   * batch with a place for them ({@link carriedPlace}).
   */
  const withFailedTurns = async (
    log: DurableEventLog,
    ledger: ChatLedger,
    rows: readonly ChatRunRow[],
  ): Promise<readonly ChatRunRow[]> => {
    const said = new Set<string>();
    for (const row of rows) {
      if (row.body.type === 'turn.history-projection-committed') {
        said.add(row.runId);
      }
    }
    const unsaid = (row: ChatRunRow): boolean =>
      row.body.type === 'run.lifecycle' &&
      row.body.state === 'failed' &&
      ledger.runs[row.runId]?.kind === 'tau' &&
      ledger.runs[row.runId]?.committed === false &&
      !said.has(row.runId);
    if (!rows.some((row) => unsaid(row))) {
      return rows;
    }
    const events = await log.read();
    return rows.flatMap((row): ChatRunRow[] => {
      const message = unsaid(row) ? admittedRowOf(events, row.runId)?.admission?.message : undefined;
      if (message === undefined) {
        return [row];
      }
      said.add(row.runId);
      return [{ runId: row.runId, body: { type: 'message.appended', message: abandonedTurnOf(message) } }, row];
    });
  };

  /**
   * Write one batch, inside the chat's chain ({@link appendChatRows}): under the incarnation's term, or under the term
   * this host opened in its place ({@link rehome}). What the batch's term and carried rows are is decided once, as the
   * write begins ({@link termWriteOf}, {@link carriedBy}), and its first landed row commits exactly that decision
   * ({@link termsAfterWrite}; round 20, `Terms.finish` in ChatLedger.lean, T12): a term proposed or withdrawn off the
   * chain while the batch is written changes neither the term it is written under nor what it commits. The carried rows
   * go at their place in the batch ({@link carriedPlace}; round 21, T14), never between a call and its output nor before
   * the batch's own rewind.
   */
  // eslint-disable-next-line max-params -- `ordered` is the one switch between a driver's write and the host's own.
  const write = async (
    chatId: ChatId,
    incarnationTerm: string,
    rows: readonly ChatRunRow[],
    ordered = false,
  ): Promise<Readonly<{ ledger: ChatLedger; messageIds: readonly MessageId[]; durable?: Promise<void> }>> => {
    const store = storeOf(chatId);
    const messageIds: MessageId[] = [];
    const decided = termWriteOf(store.terms ?? {}, incarnationTerm, rows);
    const { leaderEpoch } = decided;
    const carried = carriedBy(store.carried, rows);
    try {
      const log = await logOf(chatId);
      /* The hybrid clock (XD1): after every term start the history read, never past its bound ahead of this clock. */
      const at = now().getTime();
      const stamped = (await log.stampAfterRead?.(at)) ?? at;
      const prior = await ledgerOf(chatId);
      const own = await withFailedTurns(log, prior, rows);
      /*
       * Round 21: the carried turns go where the history leaves no tool call open, after every rewind the batch holds
       * ({@link carriedPlace}), so they never part a call from its output and the batch's own rewind never cuts them.
       * Round 23: or where a say comes next, which leaves the open calls to the adapter anyway; a run whose person's
       * turn is not yet said says it next ({@link turnAheadOf}), so that turn stays last, after them. A batch with no
       * such place carries them to the run's next one.
       */
      const history = carried === undefined ? undefined : await log.messages();
      const place =
        carried === undefined || history === undefined
          ? undefined
          : carriedPlace(
              history,
              own.map((row) => row.body),
              turnAheadOf(prior, carried.runId, history),
            );
      const ledger = await appendChatRows({
        chatId,
        log,
        ledger: prior,
        leaderEpoch,
        recordedAt: new Date(stamped).toISOString(),
        rows: place === undefined ? own : [...own.slice(0, place), ...carried!.says, ...own.slice(place)],
        ordered,
        onAppended: (row, ledger) => {
          store.ledger = ledger;
          /* The batch's first row commits what its write decided (rounds 19 and 20). */
          store.terms = termsAfterWrite(store.terms ?? {}, decided);
          if (store.carried !== undefined) {
            store.carried = carriedAfterRow(store.carried, place === undefined ? undefined : carried, row);
          }
          store.wrote = { leaderEpoch, at: elapsed() };
          if (row.type === 'run.lifecycle' && row.state === 'paused') {
            store.pausedAt = elapsed();
          }
          runChats.set(row.runId, chatId);
          if (row.type === 'message.appended') {
            messageIds.push(row.message.id);
          }
          wake(store);
        },
      });
      armHeartbeat(chatId);
      /* Asked now, so it covers exactly the rows written so far. */
      const durable = ordered ? log.durable?.() : undefined;
      return { ledger, messageIds, ...(durable === undefined ? {} : { durable }) };
    } catch (error) {
      if (codedFailureDetail(error).code === 'LOG_FENCED') {
        // The log moved under this writer: the next incarnation rereads it (RA-A9).
        store.ledger = undefined;
      }
      throw error;
    }
  };

  /** A driver's rows: refused once M1 closed its attempt's gate, then handed to M1's ledger (RA-R6, RA-R7). */
  const driverAppender =
    ({
      chatId,
      key,
      leaderEpoch,
      gated = true,
    }: Readonly<{ chatId: ChatId; key: TurnAttemptKey; leaderEpoch: string; gated?: boolean }>) =>
    async (bodies: readonly LogRowBody[]): Promise<void> => {
      const store = storeOf(chatId);
      /* L2a D14: no row reaches a chat whose host closed or whose incarnation ended; nothing reopens its log. */
      assertOpen();
      const { deliver } = store;
      if (deliver === undefined || (gated && !store.live.has(attemptKeyOf(key)))) {
        throw coded(
          'RUN_NOT_LIVE' satisfies RefusalCode,
          `Run ${key.runId}'s attempt ${String(key.attempt)} has ended.`,
        );
      }
      if (bodies.some((body) => body.type === 'turn.changed')) {
        throw coded(
          'FRAME_UNREADABLE' satisfies RefusalCode,
          'Turn-change proof is written by the placement authority, not by an agent.',
        );
      }
      /* WP-10 step B: the driver goes on once the rows' order is fixed; M1 hears of them once they are durable. */
      const committed = await serial(chatId, async () =>
        write(
          chatId,
          leaderEpoch,
          bodies.map((body) => ({ runId: key.runId, body })),
          true,
        ),
      );
      /* The incarnation's own channel: it drops the outcome if the incarnation stopped meanwhile (RV4). */
      inOrder(store, committed.durable, () => {
        deliver({ type: 'rowsCommitted', ledger: committed.ledger, messageIds: committed.messageIds });
      });
    };

  const closeExternalChat = async (chatId: ChatId): Promise<void> => {
    const store = storeOf(chatId);
    const kind = store.externalKind;
    if (kind === undefined) {
      return;
    }
    store.externalKind = undefined;
    await options.externalRunners?.[kind]?.closeChat?.(chatId);
  };

  const admittedRowOf = (
    events: readonly AgentLogEvent[],
    runId: string,
  ): (AgentLogEvent & { readonly admission?: AdmissionRecord }) | undefined =>
    events.find((event) => event.runId === runId && event.type === 'run.lifecycle' && event.state === 'admitted') as
      | (AgentLogEvent & { readonly admission?: AdmissionRecord })
      | undefined;

  /**
   * Resolve every unresolved model attempt in the chat before a Resume prepares anything (RA-S11, EQ1): each terminal
   * or voided answer becomes a settled row; a pending one is asked again within the run's waits (a Resume right after
   * Stop finds the cut call still settling, StopSettlement; until the gateway's `settlesBy` when it states one, W2),
   * then refuses `MODEL_ATTEMPT_PENDING`; a Stop during the wait (`stop`) refuses it the same way at once, and the held
   * cancel then stops the paused run. An attempt another account funded (or any, on an unfunded transport) refuses
   * `MODEL_ATTEMPT_OTHER_ACCOUNT` before any lookup, and is neither voided nor recorded (RV5-F2).
   */
  const resolveInvocations = async (ledger: ChatLedger, stop: AbortSignal): Promise<LogRowBody[]> => {
    const open = unresolvedInvocations(ledger);
    if (open.length === 0) {
      return [];
    }
    const { funding } = options.modelTransport;
    if (funding.type !== 'funded') {
      throw coded(
        'MODEL_ATTEMPT_OTHER_ACCOUNT' satisfies RefusalCode,
        "Another account funded this chat's last model request; sign in to that account to continue it.",
        { details: { attemptId: open[0]! } },
      );
    }
    const principal = await fundingPrincipal(funding);
    const foreign = open.find((attemptId) => isForeignInvocation(ledger.invocations[attemptId]!, principal));
    if (foreign !== undefined) {
      throw coded(
        'MODEL_ATTEMPT_OTHER_ACCOUNT' satisfies RefusalCode,
        "Another account funded this chat's last model request; sign in to that account to continue it.",
        { details: { attemptId: foreign } },
      );
    }
    const rows: LogRowBody[] = [];
    for (const attemptId of open) {
      let resolution: InvocationResolution;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one lookup at a time, in preparation order.
        resolution = await settledInvocation({ funding, attemptId, clock: options.clock ?? globalThis, signal: stop });
      } catch (error) {
        if (!stop.aborted) {
          throw error;
        }
        /* Stopped while it waited: refused as a Resume the gateway has not answered is. */
        resolution = { status: 'pending' };
      }
      if (resolution.status === 'pending' || resolution.status === 'unavailable') {
        throw coded(
          'MODEL_ATTEMPT_PENDING' satisfies RefusalCode,
          "The gateway has not finished this chat's last model request; resume once it has.",
          { details: { attemptId } },
        );
      }
      rows.push(settledRowOf(attemptId, resolution) as LogRowBody);
    }
    return rows;
  };

  // ── M1's services (RA-R7) ────────────────────────────────────────────────────────────────────────

  const services: ChatRunServices = {
    openLog: async ({ chatId, deliver }) =>
      serial(chatId, async () => {
        const store = storeOf(chatId);
        /* Every incarnation refolds (MC-R5): a stale writer may have appended since the last one read. */
        store.ledger = undefined;
        const ledger = await ledgerOf(chatId);
        store.deliver = deliver;
        const runId = ledger.currentRunId;
        const repair: ChatRunRow[] = [];
        if (runId !== undefined) {
          const opened = await logOf(chatId);
          const events = await opened.read();
          const admitted = admittedRowOf(events, runId);
          const rewind = admitted?.admission?.rewind;
          if (
            rewind !== undefined &&
            !events.some((event) => event.runId === runId && event.type === 'history.rewound')
          ) {
            /* Split admission (L2a D7): the intent landed without its rewind; the journaled rewind finishes it. */
            repair.push({ runId, body: { type: 'history.rewound', ...rewind } });
          }
        }
        /* Model attempts (GI-R10): each answered attempt is recorded now; a pending one waits for the next claim or
         * Resume, and an attempt another account funded is never asked about (Resume refuses it, RV5-F2). */
        const { funding } = options.modelTransport;
        const unresolved = unresolvedInvocations(ledger);
        if (funding.type === 'funded' && unresolved.length > 0) {
          /* The account is asked only when there is something to resolve; an account it cannot read resolves
           * nothing now, as a pending lookup does (Resume refuses it UNAUTHENTICATED). */
          const principal = await fundingPrincipal(funding).catch(() => null);
          const own =
            principal === null
              ? []
              : unresolved.filter((attemptId) => !isForeignInvocation(ledger.invocations[attemptId]!, principal));
          for (const attemptId of own) {
            // oxlint-disable-next-line no-await-in-loop -- one lookup at a time, in preparation order.
            const resolution = await funding
              .resolveInvocation({ attemptId, signal: new AbortController().signal })
              .catch(() => undefined);
            if (resolution?.status === 'terminal' || resolution?.status === 'voided') {
              repair.push({
                runId: ledger.invocations[attemptId]!.runId,
                body: settledRowOf(attemptId, resolution) as LogRowBody,
              });
            }
          }
        }
        return { ledger, repair };
      }),
    append: async ({ chatId, leaderEpoch, rows, ends }) => {
      /* TS-S9: M1 writes a settlement only in the one shape, attempt and code included; nothing of the batch lands. */
      const unwritable = rows.find(
        ({ runId, body }) =>
          (body.type === 'turn.finalized' || body.type === 'turn.conflicted' || body.type === 'turn.failed') &&
          !turnSettlementSchema.safeParse({ ...body, runId }).success,
      );
      if (unwritable !== undefined) {
        throw coded(
          'EVENT_INVALID' satisfies RefusalCode,
          `This settlement for run ${unwritable.runId} is not in the settlement shape.`,
        );
      }
      const store = storeOf(chatId);
      if (ends !== undefined) {
        /* The gate closes before the ending batch is queued: a driver row queued after it is refused (RA-R6). */
        store.live.delete(attemptKeyOf(ends));
      }
      return serial(chatId, async () => write(chatId, leaderEpoch, rows));
    },
    prepareAdmission: async ({ chatId, commandId, payload }) => {
      refuseUnplaced();
      const start = payload as unknown as CommandPayload<'start'>;
      const config =
        legacyConfigs.get(commandId) ?? admissionConfigOf(start.config, { systemPrompt: options.systemPrompt });
      legacyConfigs.delete(commandId);
      const log = await logOf(chatId);
      /* Whatever sync brought since the log opened joins the history this turn is given (XD1). */
      await admitOnce(chatId, log, { commandId, runId: start.runId, verb: 'start' });
      const events = await log.read();
      const { agent } = config;
      if (agent !== undefined) {
        const port = options.externalRunners?.[agent.kind];
        if (port === undefined) {
          throw coded(
            'EXTERNAL_AGENT_UNAVAILABLE' satisfies RefusalCode,
            `This Tau host runs no ${agent.kind} agents.`,
          );
        }
        const inventory = port.list?.();
        if (inventory && !inventory.includes(agent.id)) {
          throw coded(
            'EXTERNAL_AGENT_UNAVAILABLE' satisfies RefusalCode,
            `This Tau host cannot start the ${agent.id} agent.`,
          );
        }
      }
      /* A history with nothing in it has nothing to rewind, so a rewinding trigger is a first turn. */
      let rewind: AdmissionRecord['rewind'];
      if (start.trigger !== 'submit') {
        const messages = await log.messages();
        if (messages.length > 0) {
          /* The rewind point is the turn the caller names; the prefix it keeps is this log's own (F2). */
          const rewindTo = messages.findIndex((message) => message.id === start.message.id);
          /* A turn this log admitted whose run ended before ever recording its message (a session that could not rebuild
           * its history) left nothing to rewind: its retry keeps the whole history. The page names its own messages
           * (an assistant reply by its run id), so its prefix cannot be compared with this log's here. */
          const unrecorded =
            rewindTo === -1 &&
            events.some((event) => admittedTurnIdOf(event) === start.message.id) &&
            !events.some(
              (event) =>
                (event.type === 'message.appended' || event.type === 'turn.history-projection-committed') &&
                event.message.id === start.message.id,
            );
          const retained = unrecorded ? messages.map((message) => message.id) : (start.retainedMessageIds ?? []);
          if (
            rewindTo === -1 &&
            (retained.length > messages.length || retained.some((id, index) => messages[index]?.id !== id))
          ) {
            throw coded(
              'HISTORY_PREFIX_INVALID',
              'Retry/edit/regenerate must retain an unchanged strict history prefix.',
            );
          }
          rewind = {
            trigger: start.trigger,
            retainedMessageIds: rewindTo === -1 ? retained : messages.slice(0, rewindTo).map((message) => message.id),
          };
        }
      }
      const request = requestTextOf(start.message);
      const base = {
        trigger: start.trigger,
        turnId: turnIdOf(start.message.id),
        message: start.message,
        ...(rewind === undefined ? {} : { rewind }),
        ...(start.checkoutId === undefined ? {} : { checkoutId: start.checkoutId }),
      };
      const intent = (
        admission: AdmissionRecord,
        deployment: Readonly<{ deployment?: RunBillingMode }> = {},
      ): LogRowBody[] => [
        { type: 'run.lifecycle', state: 'admitted', admission, ...deployment } as unknown as LogRowBody,
        ...(rewind === undefined ? [] : [{ type: 'history.rewound', ...rewind } satisfies LogRowBody]),
      ];
      if (agent !== undefined) {
        /* The chat's own session (VSC3). A rewind keeps the selection and drops the vendor session, which holds a
         * turn Tau has just retracted. */
        const { deviceId } = await deviceForExternalTurn();
        const host = selectedHostOf(agent);
        const remembered = host.readable
          ? externalSessionOf(events, agent.id, { hostId: host.hostId, deviceId })
          : undefined;
        let state: JsonObject | undefined = remembered;
        if (rewind !== undefined) {
          await closeExternalChat(chatId);
          if (remembered) {
            const { acpSessionId: _retired, ...carried } = remembered;
            state = carried;
          }
        }
        const marked: UserProviderMessage = {
          ...start.message,
          metadata: {
            ...start.message.metadata,
            tauInternal: {
              ...agent,
              kind: externalTurnKind,
              runKind: agent.kind,
              agentId: agent.id,
              ...(deviceId === undefined ? {} : { deviceId }),
            },
          },
        };
        return {
          kind: 'external',
          turnId: turnIdOf(start.message.id),
          intent: intent({
            kind: 'external',
            ...base,
            agent,
            config,
            ...(state === undefined ? {} : { state }),
          } as AdmissionRecord),
          start: [{ type: 'message.appended', message: marked }],
          ...(start.checkoutId === undefined ? {} : { checkoutId: start.checkoutId }),
          ...(request === undefined ? {} : { request }),
        };
      }
      const model = config.model ?? options.model;
      if (model === undefined) {
        throw coded('HOST_MODEL_UNAVAILABLE', 'This Tau host configures no model; the admission must name one.');
      }
      const clientContext =
        config.clientContext ??
        (typeof options.clientContext === 'function'
          ? await clientContextOnce(start.runId, options.clientContext)
          : options.clientContext);
      /* Journaled (RA-R3): a restart before the turn commits replays exactly this admission. */
      const rows = log.rows === undefined ? events : await log.rows();
      const carried = attachTurnContexts(await log.messages(), committedTurnContexts(rows));
      const context = await createTurnContextSnapshot({
        chatId,
        systemPrompt: config.systemPrompt,
        systemPromptBlocks: config.systemPromptBlocks ?? options.systemPromptBlocks,
        model: turnModelOf(model),
        toolChoice: config.toolChoice,
        allowedTools: config.allowedTools,
        snapshot: config.snapshot,
        contextMessages: config.contextMessages,
        clientContext,
        recentSkills: options.recentSkills,
        previousContext: lastCommittedTurnContext(rows),
        carriedSkillsNote: carriedSkillsNote(carried),
        carriedStateNote: carriedStateNote(carried),
      });
      /* The chat's last run ended on answers no attempt was told (a denial, a Stop): this run is told first. */
      const lastRunId = events.findLast(
        (row) => row.type === 'run.lifecycle' && row.state === 'admitted' && row.runId !== start.runId,
      )?.runId;
      const told =
        rewind === undefined && lastRunId !== undefined
          ? await approvalAnswers(events, lastRunId, { timestamp: now().getTime(), ended: true })
          : undefined;
      /* D1, I3: the run's billing mode is asked once, here, and recorded on its admission. */
      const deployment = await deploymentFieldOf(options.modelTransport);
      return {
        kind: 'tau',
        turnId: turnIdOf(start.message.id),
        intent: intent({ kind: 'tau', ...base, selection: turnModelOf(model), context }, deployment),
        start: told === undefined ? [] : [{ type: 'message.appended', message: told }],
        ...(start.checkoutId === undefined ? {} : { checkoutId: start.checkoutId }),
        ...(request === undefined ? {} : { request }),
      };
    },
    prepareResume: async ({ chatId, commandId, runId, payload }) => {
      refuseUnplaced();
      const resume = payload as unknown as CommandPayload<'resume'>;
      const log = await logOf(chatId);
      await admitOnce(chatId, log, { commandId, runId, verb: 'resume' });
      const ledger = await ledgerOf(chatId);
      const entry = ledger.runs[runId];
      const events = await log.read();
      const store = storeOf(chatId);
      const resumeWait = { runId, stop: new AbortController() };
      store.resumeWait = resumeWait;
      let settled: LogRowBody[];
      try {
        settled = await resolveInvocations(ledger, resumeWait.stop.signal);
      } finally {
        if (store.resumeWait === resumeWait) {
          store.resumeWait = undefined;
        }
      }
      const selection = resume.selection === undefined ? {} : { selection: resume.selection };
      /* The next attempt's result is titled by the request the run was admitted with (Q9). */
      const admitted = requestTextOf(admittedRowOf(events, runId)?.admission?.message);
      const request = admitted === undefined ? {} : { request: admitted };
      const running = { type: 'run.lifecycle', state: 'running', ...selection } as unknown as LogRowBody;
      if (entry?.kind === 'external' || externalTurnOf(events) !== undefined) {
        return {
          kind: 'external',
          turnId: entry?.turnId ?? turnIdSchema.parse(runId),
          mode: 'continue',
          intent: [running, ...settled],
          ...request,
        };
      }
      /* I3: a run keeps the mode it recorded; one admitted with none (an earlier build, or an unknown answer) is asked
       * now and records it on this reopening row. */
      const reopening = async (): Promise<LogRowBody> => {
        if (recordedDeploymentOf(events, runId) !== undefined) {
          return running;
        }
        /* A Stop while the answer is asked ends the ask (`unknown`), as it ends the wait on an attempt (W2). */
        store.resumeWait = resumeWait;
        try {
          const deployment = await deploymentFieldOf(options.modelTransport, resumeWait.stop.signal);
          return { type: 'run.lifecycle', state: 'running', ...selection, ...deployment } as unknown as LogRowBody;
        } finally {
          if (store.resumeWait === resumeWait) {
            store.resumeWait = undefined;
          }
        }
      };
      if (entry?.committed !== true && admittedRowOf(events, runId)?.admission !== undefined) {
        /* The turn never committed: the journaled admission is replayed (RA-R3). */
        return {
          kind: 'tau',
          turnId: entry?.turnId ?? turnIdSchema.parse(runId),
          mode: 'start',
          intent: [await reopening(), ...settled],
          ...request,
        };
      }
      const recovery: LogRowBody[] = [...settled];
      let history = await log.messages();
      if (entry?.lifecycle === 'failed') {
        const cleared = failureMarkerClearance(history);
        if (cleared?.type === 'history.rewound') {
          const retained = new Set(cleared.retainedMessageIds);
          history = history.filter((message) => retained.has(message.id));
        } else if (cleared?.type === 'message.envelope-replaced') {
          history = history.map((message) => (message.id === cleared.messageId ? cleared.replacement : message));
        }
        if (cleared) {
          recovery.push(cleared);
        }
      }
      const missing = openToolCalls(history);
      /* Never rerun: a call with no output row is recorded `interrupted` (D23, I13). */
      const disconnected = missing.map(
        (call): ProviderMessage =>
          interruptedToolOutput({ id: messageIdSchema.parse(createId()), ...call, timestamp: now().getTime() }),
      );
      recovery.push(...disconnected.map((message): LogRowBody => ({ type: 'message.appended', message })));
      const reminder = await createInterruptRecoveryMessage({
        messages: [...history, ...disconnected],
        timestamp: now().getTime(),
      });
      if (missing.length > 0 && !reminder) {
        throw coded('HISTORY_INVALID', 'Interrupted tool history could not produce a recovery reminder.');
      }
      if (reminder) {
        recovery.push({ type: 'message.appended', message: reminder });
      }
      const answered = await approvalAnswers(events, runId, { timestamp: now().getTime() });
      if (answered) {
        recovery.push({ type: 'message.appended', message: answered });
      }
      const tail = history.at(-1);
      const outputLimited = tail?.role === 'assistant' && tail.metadata?.stopReason === 'length';
      if (outputLimited) {
        recovery.push({
          type: 'message.appended',
          message: createOutputLimitRecoveryMessage({
            id: `tau:output-limit-resume:${runId}:${entry?.attempt ?? 0}`,
            noProgress: 0,
          }),
        });
      }
      /* The tail already answers the turn: the attempt ends with no call, and no mode is asked for. */
      const complete =
        entry?.failure?.code !== 'USER_STOPPED' &&
        !outputLimited &&
        !reminder &&
        !answered &&
        tail?.role === 'assistant';
      return {
        kind: 'tau',
        turnId: entry?.turnId ?? latestTurnId(history, runId),
        mode: complete ? 'complete' : 'continue',
        /* `running` first, so the command's cursor is the reopening row (ChatRunSlot.tla resume; W7.r1). */
        intent: [complete ? running : await reopening(), ...recovery],
        ...request,
      };
    },
    startDriver: ({ key, kind, mode, leaderEpoch, report: reportNow, grant }) => {
      const { chatId, runId } = key;
      const store = storeOf(chatId);
      /* A driver's report follows its rows to M1: never ahead of a delivery still waiting on a flush (WP-10 step B). */
      const report: typeof reportNow = (event) => {
        inOrder(store, undefined, () => {
          reportNow(event);
        });
      };
      store.live.add(attemptKeyOf(key));
      const append = driverAppender({ chatId, key, leaderEpoch });
      const opening = logOf(chatId);
      const capturedLog = store.log;
      const capturedDeliver = store.deliver;
      const publishLive = (event: AgentLiveEvent): void | Promise<void> => {
        if (
          closed ||
          store.log !== capturedLog ||
          capturedDeliver === undefined ||
          store.deliver !== capturedDeliver ||
          !store.live.has(attemptKeyOf(key))
        ) {
          return;
        }
        return options.onLiveEvent?.(event);
      };
      if (kind === 'external') {
        return deferredDriver(
          (async () => {
            const log = await opening;
            const events = await log.read();
            const admission = admittedRowOf(events, runId)?.admission;
            const marker = externalTurnOf(events)?.marker;
            const agentId = admission?.agent?.id ?? marker?.agentId;
            const runKind = admission?.agent?.kind ?? marker?.runKind ?? 'acp';
            const port = options.externalRunners?.[runKind];
            if (agentId === undefined || port === undefined) {
              throw coded(
                'EXTERNAL_AGENT_UNAVAILABLE' satisfies RefusalCode,
                `This Tau host runs no ${runKind} agents.`,
              );
            }
            store.externalKind = runKind;
            const agent: ExternalRunKind = admission?.agent ?? { kind: runKind, id: agentId };
            /* The session this chat reached, not the one its admission asked for: `remember` replaces the user
             * message's envelope, which only the reducer's view carries. */
            const state =
              mode === 'start' ? admission?.state : await resumedSession(events, { agentId, agent, admission });
            const remember = async (remembered: JsonObject): Promise<void> => {
              const current = externalTurnOf(await log.read());
              const message =
                current && reduceEventLog(await log.read()).findLast((entry) => entry.id === current.messageId);
              if (!message) {
                return;
              }
              await append([
                {
                  type: 'message.envelope-replaced',
                  messageId: message.id,
                  replacement: {
                    ...message,
                    metadata: {
                      ...message.metadata,
                      tauInternal: {
                        ...externalMarker(message),
                        kind: externalTurnKind,
                        runKind,
                        agentId,
                        ...remembered,
                      },
                    },
                  },
                },
              ]);
            };
            return startExternalTurn({
              port,
              turn: {
                agentId,
                agent,
                chatId,
                runId,
                attempt: key.attempt,
                ...(grant === undefined ? {} : { root: grant.root }),
                ...(mode === 'start' && admission?.message ? { message: admission.message } : {}),
                ...(mode === 'start' && admission?.config ? { config: admission.config } : {}),
                ...(state === undefined ? {} : { state }),
                history: events,
                /* Every device's turns, merged: the runner hands its agent those its session has not seen. */
                transcript: await log.messages(),
                append,
                /* Session state the agent reports between prompts outlives the attempt: not gated by it (VSC3). */
                appendSession: driverAppender({ chatId, key, leaderEpoch, gated: false }),
                publishLive: async (event) => {
                  await publishLive({ ...event, chatId, runId });
                },
                remember,
              },
              createInterruptId,
              append,
              report,
            });
          })(),
          report,
        );
      }
      return deferredDriver(
        (async () => {
          const log = await opening;
          const events = await log.read();
          const admission = admittedRowOf(events, runId)?.admission;
          const resumed = events.findLast(
            (event) => event.runId === runId && event.type === 'run.lifecycle' && event.state === 'running',
          ) as (AgentLogEvent & { readonly selection?: TurnModelConfig }) | undefined;
          const selection = mode === 'start' ? undefined : resumed?.selection;
          const committed = events.findLast(
            (event) => event.runId === runId && event.type === 'turn.history-projection-committed',
          );
          const model =
            selection ??
            (mode === 'start' ? admission?.selection : undefined) ??
            (committed?.type === 'turn.history-projection-committed' ? committed.context.model : undefined) ??
            options.model ??
            admission?.selection;
          if (model === undefined) {
            throw coded('HOST_MODEL_UNAVAILABLE', 'This Tau host configures no model; the admission must name one.');
          }
          const clientContext =
            typeof options.clientContext === 'function'
              ? (takeAdmittedClientContext(runId, mode) ?? (await options.clientContext()))
              : options.clientContext;
          /* D1, I3: every call of this attempt uses the transport of the mode the run recorded; none, and the run ends
           * DEPLOYMENT_UNKNOWN here, before any call (I1). */
          const modelTransport = runTransportOf(options.modelTransport, events, runId);
          const build = async (first: boolean): Promise<AgentSession> =>
            createAgentSession({
              chatId,
              runId,
              leaderEpoch,
              systemPrompt: admission?.context?.systemPrompt ?? options.systemPrompt,
              systemPromptBlocks: options.systemPromptBlocks,
              model,
              modelTransport,
              /* The attempt's tools, as W8 granted them over its checkout (RA-R12); the host's without placement. */
              toolRegistry: approvingTools(key, grant?.tools ?? options.toolRegistry, append),
              eventLog: log,
              /* I2: the session's rows go through the chat's one chain, gated by its attempt (RA-R6). */
              appendEvent: async (event) => append([event as LogRowBody]),
              appendEvents: async (events) => append(events as LogRowBody[]),
              /* WP-10 step B: the driver's rows answer once ordered; its request, tools and outcome wait for this. */
              ...(log.durable === undefined ? {} : { durable: async () => log.durable!() }),
              /* WP-11: the chat's one incrementally folded ledger, which every row of this chain updates. */
              ledger: async () => ledgerOf(chatId),
              ...(first && mode === 'start' && admission?.context !== undefined ? { context: admission.context } : {}),
              ...(selection === undefined ? {} : { selection }),
              clientContext,
              recentSkills: options.recentSkills,
              substituteToolResult: options.substituteToolResult,
              summarize: options.summarize,
              safeguardThresholds: options.safeguardThresholds,
              onSafeguardOutcome: options.onSafeguardOutcome,
              allowImageBlocks: options.allowImageBlocks,
              attachments: options.attachments,
              createId,
              now,
              onCompaction: options.onCompaction,
              onLiveEvent: publishLive,
              clock: options.clock,
              streamStall: options.delays?.streamStall,
            });
          let session = await build(true);
          let stopped = false;
          /* Read through a call: `abort` lands between the loop's awaits, which narrowing cannot see. */
          const isStopped = (): boolean => stopped;
          const { funding } = modelTransport;
          const funded = funding.type === 'funded' && funding.usesBillingAttempt(model.providerKind);
          /* EQ1, charge and proceed: a funded reply lost in transit is retried in this live run, at most
           * `lostReplyRetries` times. The next attempt's prepare resolves and records the lost one first
           * (ChargeAfterRecordedLoss); a further loss ends the run with the transport's resumable code. */
          const drive = async (): Promise<AgentRunOutcome> => {
            const message = admission?.message;
            let ended =
              mode === 'start' && message !== undefined ? await session.prompt(message) : await session.continue();
            if (!funded) {
              return ended;
            }
            for (let retries = options.lostReplyRetries ?? 1; retries > 0; retries--) {
              if (stopped || !isLostReply(ended)) {
                break;
              }
              /* A stop can land at any await below: no funded call leaves after it (W7.r1 finding 5). */
              // oxlint-disable-next-line no-await-in-loop -- the failure marker is cleared before the step continues.
              const cleared = failureMarkerClearance(await log.messages());
              if (cleared && !isStopped()) {
                // oxlint-disable-next-line no-await-in-loop -- as above.
                await append([cleared]);
              }
              if (isStopped()) {
                break;
              }
              // oxlint-disable-next-line no-await-in-loop -- one session per try.
              session = await build(false);
              if (isStopped()) {
                session.abort();
                break;
              }
              // oxlint-disable-next-line no-await-in-loop -- as above.
              ended = await session.continue();
            }
            return ended;
          };
          const reportEnding = async (): Promise<void> => {
            let ended: AgentRunOutcome;
            try {
              ended = await drive();
            } catch (error) {
              report({
                type: 'agentEnded',
                outcome: stopped ? 'aborted' : 'failed',
                failure: codedFailureDetail(error),
              });
              return;
            }
            report({
              type: 'agentEnded',
              outcome: ended.outcome,
              ...(ended.failure === undefined ? {} : { failure: ended.failure }),
            });
          };
          void reportEnding();
          return {
            steer: (commandId: CommandId, text: string) => {
              session.steer(text, messageIdSchema.parse(`steer:${commandId}`));
            },
            abort: () => {
              stopped = true;
              session.abort();
            },
            decide: () => undefined,
          };
        })(),
        report,
      );
    },
    closeLog: async (chatId) => {
      const store = storeOf(chatId);
      store.deliver = undefined;
      store.heartbeat?.cancel();
      store.live.clear();
      await closeExternalChat(chatId).catch(() => undefined);
      if (!closed && !deferredLogCloses.has(chatId)) {
        await serial(chatId, async () => dropLog(chatId));
      }
    },
    ...(options.placement === undefined ? {} : { placement: options.placement }),
  };

  const registry = createChatRunRegistry({
    services,
    createTerm,
    ...(options.delays === undefined ? {} : { delays: options.delays }),
    ...(options.clock === undefined ? {} : { actorOptions: { clock: options.clock } }),
    ...(options.onChatQuiescent === undefined ? {} : { onQuiescent: options.onChatQuiescent }),
  });

  /** Wait until the chat's incarnation holds no slot: its attempt ended, was recorded and settled. */
  const slotReleased = async (chatId: ChatId): Promise<void> => {
    const actor = registry.actorOf(chatId);
    if (actor !== undefined) {
      await waitFor(actor, (snapshot) => snapshot.status !== 'active' || !snapshot.hasTag('slotHeld')).catch(
        () => undefined,
      );
    }
  };

  const refusal = (answer: CommandAnswer | ChatRunRefusal): Error | undefined =>
    answer.status === 'refused'
      ? coded(answer.code, answer.message, {
          ...answer.details,
          ...(answer.effect === 'unknown' ? { effect: 'unknown' } : {}),
        })
      : undefined;

  const describeRun = async (chatId: ChatId): Promise<HostRunSnapshot | undefined> => {
    assertOpen();
    const ledger = await ledgerOf(chatId);
    const runId = ledger.currentRunId;
    /* R2 (D19): a run with no lifecycle record is not a run; nothing is inferred as `admitted`. */
    if (runId === undefined) {
      return undefined;
    }
    const log = await logOf(chatId);
    const events = await log.read();
    /* The incremental, tolerant history: reading never fails a chat, even one it refuses to run (D16). */
    const messages = await log.messages();
    const entry = ledger.runs[runId];
    /* This run's own assistant diagnostic first, then its lifecycle record (F1). */
    const failure =
      entry?.failure?.code === 'USER_STOPPED'
        ? entry.failure
        : (transportFailureOfRun({ events, messages, runId }) ?? entry?.failure);
    return {
      chatId,
      runId,
      turnId: entry?.turnId ?? latestTurnId(messages, runId),
      state: entry?.lifecycle ?? 'admitted',
      messages,
      ...(failure ? { failure } : {}),
    };
  };

  const snapshot = async (chatId: ChatId): Promise<HostRunSnapshot> => {
    const described = await describeRun(chatId);
    if (!described) {
      throw coded('NO_RUN_ADMITTED' satisfies RefusalCode, `Chat ${chatId} has no admitted run to describe.`);
    }
    return described;
  };

  const chatOfRun = (runId: string): ChatId => {
    const chatId = runChats.get(runId);
    if (chatId === undefined) {
      throw coded('RUN_NOT_LIVE' satisfies RefusalCode, `Run ${runId} is not active.`);
    }
    return chatId;
  };

  const execute = async (command: HostCommand): Promise<CommandAnswer> => {
    const teardown = waitForChatTeardown(command.payload.chatId);
    if (teardown !== undefined) {
      await teardown;
    }
    if (closed) {
      return {
        commandId: command.commandId,
        generation: 0,
        status: 'refused',
        effect: 'not-applied',
        code: 'HOST_CLOSED',
        message: 'The Tau agent host is closed.',
      };
    }
    if (command.type === 'attach') {
      const { chatId } = command.payload;
      const claim = await registry.claim(chatId);
      if ('refused' in claim) {
        return { ...claim.refused, commandId: command.commandId };
      }
      const ledger = await ledgerOf(chatId);
      const run = await describeRun(chatId);
      return {
        commandId: command.commandId,
        generation: ledger.maxEpoch,
        status: 'applied',
        effect: 'not-applied',
        details: {
          ...(run === undefined ? {} : { snapshot: run as unknown as JsonValue }),
          takeover: claim.takeover,
          endCursor: ledger.position.cursor,
        },
      };
    }
    if (command.type === 'cancel') {
      /* W2: a Stop for a run whose Resume waits on the gateway ends that wait now; a replayed cancel never does. */
      const store = stores.get(command.payload.chatId);
      const waiting = store?.resumeWait;
      if (waiting?.runId === command.payload.runId && store?.ledger?.applied[command.commandId] === undefined) {
        waiting.stop.abort(new DOMException('The run was stopped.', 'AbortError'));
      }
    }
    if (command.type === 'start') {
      /* Known before any row, so a legacy cancel of a reserving run finds its chat. */
      runChats.set(command.payload.runId, command.payload.chatId);
    }
    /* One dispatch of this command: what it refreshes is not refreshed again within it, and only within it. */
    const dispatch: Dispatch = {};
    const ordered = command.payload.chatId;
    let answer: Promise<CommandAnswer>;
    if (command.type === 'cancel') {
      /* A Stop never waits behind another command's checks: it is applied at once, and supersedes them. */
      stops.set(ordered, (stops.get(ordered) ?? 0) + 1);
      answer = registry.execute(command);
    } else {
      const stopsSeen = stops.get(ordered) ?? 0;
      const superseded = (): CommandAnswer | undefined =>
        (stops.get(ordered) ?? 0) === stopsSeen
          ? undefined
          : {
              commandId: command.commandId,
              generation: storeOf(ordered).ledger?.maxEpoch ?? 0,
              status: 'refused',
              effect: 'not-applied',
              code: 'COMMAND_SUPERSEDED',
              message: 'A Stop for this chat arrived while this command waited on its checks, so it was not run.',
            };
      const ahead = dispatchOrder.get(ordered);
      const turn = Promise.withResolvers<void>();
      dispatchOrder.set(ordered, turn.promise);
      const admits = command.type === 'start' || command.type === 'resume';
      /*
       * The dispatch's entry is registered, and its release set up, before anything can answer the command early; a
       * copy of a command another dispatch registered leaves that dispatch's entry alone until it is known to be no
       * replay, when the other's entry is stale (round 22).
       */
      const register = (replaces: boolean): boolean => {
        if (admits && (replaces || !dispatches.has(command.commandId))) {
          dispatches.set(command.commandId, dispatch);
          return true;
        }
        return false;
      };
      let registered = register(false);
      let reached: Promise<CommandAnswer> | undefined;
      try {
        if (ahead !== undefined) {
          await ahead;
        }
        /* WP-10 step B: M1 decides on every row a reader could already see, so the deliveries still waiting on a flush
         * land first; a client that saw a paused row and approved at once is not refused for M1 not knowing it yet. */
        if (stores.get(ordered)?.outbox !== undefined) {
          await drained(ordered);
        }
        /*
         * Round 22: a copy of a command this host already sent on (in flight, or applied durably) is a replay. It is
         * never admitted: it reads nothing, proposes and carries nothing, and its answer withdraws nothing, so the
         * original's term and the turns it carries stand (`t15_replay_no_change`). It shares the original's answer.
         */
        const original = reachedCommands.get(command.commandId);
        if (original !== undefined) {
          answer = replayOf(original);
          return await answer;
        }
        const applied = appliedDurably(ordered, command);
        if (applied === true || (applied !== false && (await applied))) {
          answer = registry.execute(command);
          return await answer;
        }
        registered = register(true) || registered;
        const admitting = admits ? admitBeforeRegistry(command, dispatch) : undefined;
        if (admitting !== undefined) {
          const held = await admitting;
          const stopped = superseded();
          if (stopped !== undefined || held !== undefined) {
            return stopped ?? held!;
          }
        }
        if (command.type === 'resolve-interrupt' && command.payload.outcome === 'approved') {
          const held = await admitApproval({ commandId: command.commandId, ...command.payload }, dispatch);
          const stopped = superseded();
          if (stopped !== undefined || held !== undefined) {
            return stopped ?? held!;
          }
        }
        const stopped = superseded();
        if (stopped !== undefined) {
          return stopped;
        }
        reached = registry.execute(command);
        answer = reached;
        reachedCommands.set(command.commandId, reached);
        void releaseReached(command.commandId, reached);
      } finally {
        turn.resolve();
        if (dispatchOrder.get(ordered) === turn.promise) {
          dispatchOrder.delete(ordered);
        }
        if (registered) {
          void releaseDispatch(command.commandId, dispatch, reached);
        }
        /* A command refused or superseded, here or by the registry, leaves no term behind (rounds 19 and 22). */
        void withdrawAdmission(ordered, dispatch, reached);
      }
    }
    if (command.type === 'resolve-interrupt' || command.type === 'cancel' || command.type === 'resume') {
      const { chatId, runId } = command.payload;
      const scanned = Promise.withResolvers<void>();
      const scan = { chatId, done: scanned.promise };
      approvalScans.add(scan);
      const finishScan = (): void => {
        scanned.resolve();
        approvalScans.delete(scan);
      };
      /* A resume reconciles every answer of its run; an answer or a Stop hands over only what its own rows resolved. */
      const answeredBy = command.type === 'resume' ? undefined : command.commandId;
      const answerTools = async (): Promise<void> => {
        try {
          const applied = await answer;
          if (applied.status === 'applied') {
            await answerApprovals(chatId, runId, { commandId: answeredBy, scanned: finishScan });
          }
        } catch (error) {
          console.error('[agent-host] a tool could not act on the answer to its approval', chatId, runId, error);
        } finally {
          finishScan();
        }
      };
      /* Not awaited: an approved print uploads before it answers, and the command answers when its rows are durable. */
      void answerTools();
    }
    if (command.type === 'start' || command.type === 'resume') {
      const entry = { runId: command.payload.runId, answer };
      admissions.set(command.payload.chatId, entry);
      const release = async (): Promise<void> => {
        await absorbed(answer);
        if (admissions.get(command.payload.chatId) === entry) {
          admissions.delete(command.payload.chatId);
        }
      };
      void release();
    }
    return answer;
  };

  /*
   * Read inside the chat's chain: a batch is written, then flushed, and its rows fold into the ledger only once the
   * flush returns, so a read beside the chain could find a resolution in the log while the ledger still held its
   * interrupt pending. Behind every write already begun, the ledger and the rows agree.
   */
  const pendingInterrupts = async (runId: StoredRunId): Promise<readonly InterruptRequest[]> => {
    const chatId = runChats.get(runId);
    if (chatId === undefined) {
      return [];
    }
    const { pending, events } = await serial(chatId, async () => {
      const ledger = await ledgerOf(chatId);
      const held = ledger.runs[runId]?.pendingInterrupts ?? {};
      return { pending: held, events: Object.keys(held).length === 0 ? [] : await readRows(chatId) };
    });
    if (Object.keys(pending).length === 0) {
      return [];
    }
    return events.flatMap((event): InterruptRequest[] =>
      event.runId === runId &&
      event.type === 'interrupt.recorded' &&
      event.phase === 'requested' &&
      pending[event.interruptId] !== undefined &&
      isInterruptPayload(event.payload)
        ? [
            {
              interruptId: event.interruptId,
              runId,
              kind: event.payload.kind,
              prompt: event.payload.prompt,
              ...(event.payload.context === undefined ? {} : { payload: event.payload.context }),
            },
          ]
        : [],
    );
  };

  return {
    command: execute,
    admit: async (request) => {
      assertOpen();
      const commandId = request.commandId ?? startCommandIdOf(request.runId);
      if (request.config !== undefined) {
        legacyConfigs.set(commandId, request.config);
      }
      const answer = await execute({
        type: 'start',
        commandId,
        payload: {
          chatId: request.chatId,
          runId: request.runId,
          message: request.message,
          trigger: request.trigger,
          ...(request.trigger === 'submit' ? {} : { retainedMessageIds: [...request.retainedMessageIds] }),
        },
      });
      legacyConfigs.delete(commandId);
      const refused = refusal(answer);
      if (refused) {
        throw refused;
      }
      const actor = registry.actorOf(request.chatId);
      if (request.config?.agent === undefined) {
        await slotReleased(request.chatId);
      } else if (actor !== undefined) {
        /* An external admission answers once its turn is running: the runner owns it from there. */
        await waitFor(actor, (snapshot) => snapshot.status !== 'active' || !snapshot.matches('reserving')).catch(
          () => undefined,
        );
      }
      if (registry.isFenced(request.chatId)) {
        throw coded('LEADERSHIP_LOST' satisfies RefusalCode, `This host no longer leads chat ${request.chatId}.`);
      }
      return messagesOf(request.chatId);
    },
    resume: async (chatId, key) => {
      assertOpen();
      const teardown = waitForChatTeardown(chatId);
      if (teardown !== undefined) {
        await teardown;
      }
      assertOpen();
      const ledger = await ledgerOf(chatId);
      const current = ledger.currentRunId;
      if (current === undefined) {
        if (ledger.position.cursor === 0) {
          throw coded('NO_RUN_ADMITTED' satisfies RefusalCode, `Chat ${chatId} has no durable session log.`);
        }
        return messagesOf(chatId);
      }
      const runId = storedRunId(current);
      const answer = await execute({
        type: 'resume',
        commandId: key?.commandId ?? generateCommandId(),
        payload: { chatId, runId },
      });
      const refused = refusal(answer);
      if (refused && answer.status === 'refused' && answer.code !== 'RESUME_UNAVAILABLE') {
        throw refused;
      }
      if (answer.status === 'applied' && answer.effect === 'durable' && ledger.runs[runId]?.kind !== 'external') {
        await slotReleased(chatId);
      }
      return messagesOf(chatId);
    },
    waitForAdmission: async (chatId, runId) => {
      assertOpen();
      const pending = admissions.get(chatId);
      if (pending !== undefined && (runId === undefined || pending.runId === runId)) {
        const answer = await pending.answer;
        return answer.status === 'refused' ? undefined : describeRun(chatId);
      }
      const actor = registry.actorOf(chatId);
      const live = actor?.getSnapshot().hasTag('slotHeld') === true;
      if (!live) {
        return undefined;
      }
      const described = await describeRun(chatId);
      return runId === undefined || described?.runId === runId ? described : undefined;
    },
    markAbandoned: async (chatId) => {
      assertOpen();
      const teardown = waitForChatTeardown(chatId);
      if (teardown !== undefined) {
        await teardown;
      }
      assertOpen();
      /* Opening the chat's incarnation abandons an orphan as its term's claim (RA-R9). */
      const claim = await registry.claim(chatId);
      if ('refused' in claim) {
        throw refusal(claim.refused) ?? coded('HOST_FAULT', 'The chat could not be claimed.');
      }
      return describeRun(chatId);
    },
    interrupt: async ({ commandId, ...request }) => {
      assertOpen();
      const chatId = chatOfRun(request.runId);
      const answer = await execute({
        type: 'interrupt',
        commandId: commandId ?? generateCommandId(),
        payload: {
          chatId,
          runId: request.runId,
          interruptId: request.interruptId,
          kind: request.kind,
          prompt: request.prompt,
          ...(request.payload === undefined ? {} : { payload: request.payload }),
        },
      });
      const refused = refusal(answer);
      if (refused) {
        throw refused;
      }
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- waits row by row for the person's decision.
        const ledger = await ledgerOf(chatId);
        const resolution = ledger.runs[request.runId]?.lastResolution;
        if (resolution?.interruptId === request.interruptId) {
          return resolution;
        }
        if (closed) {
          throw coded('HOST_CLOSED' satisfies RefusalCode, 'The Tau agent host is closed.');
        }
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await nextRow(chatId).promise;
      }
    },
    resolveInterrupt: async ({ runId, commandId, ...resolution }) => {
      assertOpen();
      const chatId = runChats.get(runId);
      if (chatId === undefined) {
        throw coded(
          'INTERRUPT_NOT_PENDING' satisfies RefusalCode,
          `Interrupt ${resolution.interruptId} is not pending on run ${runId}: it was already resolved, cancelled with the run, or never issued.`,
        );
      }
      const answer = await execute({
        type: 'resolve-interrupt',
        commandId: commandId ?? generateCommandId(),
        payload: {
          chatId,
          runId,
          interruptId: resolution.interruptId,
          outcome: resolution.outcome,
          ...(resolution.optionId === undefined ? {} : { optionId: resolution.optionId }),
          ...(resolution.payload === undefined ? {} : { payload: resolution.payload }),
        },
      });
      const refused = refusal(answer);
      if (refused) {
        throw refused;
      }
    },
    pendingInterrupts,
    steer: async ({ runId, message }) => {
      assertOpen();
      const answer = await execute({
        type: 'steer',
        commandId: generateCommandId(),
        payload: { chatId: chatOfRun(runId), runId, message },
      });
      const refused = refusal(answer);
      if (refused) {
        throw refused;
      }
    },
    cancel: async ({ runId, commandId }) => {
      assertOpen();
      const chatId = runChats.get(runId);
      if (chatId === undefined) {
        return;
      }
      const answer = await execute({
        type: 'cancel',
        commandId: commandId ?? generateCommandId(),
        payload: { chatId, runId },
      });
      if (answer.status === 'refused' && (answer.code === 'HOST_CLOSED' || answer.code === 'LEADERSHIP_LOST')) {
        throw refusal(answer) ?? coded('HOST_FAULT', 'The cancel was refused.');
      }
    },
    snapshot,
    describeRun,
    ledger: async (chatId) => {
      if (!closed) {
        // A retired writer must release its lock before this read can reopen the log.
        return serial(chatId, async () => ledgerOf(chatId));
      }
      /* A closed host still answers a final read from the ledger its close left, so its caller settles what the
       * close drained; it never reopens the log (L2a D14). */
      const final = stores.get(chatId)?.final;
      if (final === undefined) {
        assertOpen();
      }
      return final!;
    },
    read: async ({ signal, ...request }) => {
      assertOpen();
      signal?.throwIfAborted();
      const { chatId } = request;
      for (;;) {
        if (registry.isFenced(chatId)) {
          return { status: 'refused', chatId, reason: 'owner-fenced' };
        }
        /* SC-R14: register the wake before reading, so a row appended while the read is in flight is not missed. */
        const woken = nextRow(chatId, signal);
        try {
          // The existing chat queue owns append/dropLog as well as this bounded observation; parking stays outside it.
          // oxlint-disable-next-line no-await-in-loop -- a long poll re-observes after each wake.
          const answer = await serial(chatId, async (): Promise<ReadAnswer> => {
            signal?.throwIfAborted();
            const log = await logOf(chatId);
            const ledger = await ledgerOf(chatId);
            const batch = await log.readBatch(request);
            if (batch.status === 'refused') {
              return { status: 'refused', chatId, reason: batch.reason, expected: batch.expected };
            }
            const [intact, anomalies] = await Promise.all([log.historyIntact(), log.anomalies()]);
            return {
              status: 'batch',
              chatId,
              cursor: batch.cursor,
              nextCursor: batch.nextCursor,
              endCursor: batch.endCursor,
              events: [...batch.events],
              sourceHealth: {
                historyIntact: ledger.historyIntact && intact,
                newerHistory: ledger.newerHistory,
                quarantined: anomalies.some((anomaly) => anomaly.kind === 'quarantined'),
              },
            };
          });
          if (
            answer.status === 'refused' ||
            answer.events.length > 0 ||
            !sameSourceHealth(request.sourceHealth, answer.sourceHealth) ||
            closed ||
            signal?.aborted
          ) {
            return answer;
          }
          // oxlint-disable-next-line no-await-in-loop -- one park per empty read.
          await woken.promise;
        } finally {
          woken.release();
        }
      }
    },
    readEvents: async ({ chatId, cursor, limit, maxBytes }) => {
      // The version-1 wire's read: a cursor past the end is clamped here, and only here (CL-R7).
      return v1Batch(await readBatchOf(chatId, { cursor, limit, maxBytes }));
    },
    assumeLeadership: (chatId, epoch) => {
      assertOpen();
      /* The term id stays unique per incarnation; its integer epoch is the ledger's, stamped at the claim (W3). */
      registry.assume(chatId, `${String(epoch)}:${createId()}`);
    },
    claim: async (chatId) => {
      const teardown = waitForChatTeardown(chatId);
      if (teardown !== undefined) {
        await teardown;
      }
      if (closed) {
        return {
          refused: {
            generation: 0,
            status: 'refused',
            effect: 'not-applied',
            code: 'HOST_CLOSED',
            message: 'The Tau agent host is closed.',
          },
        };
      }
      return registry.claim(chatId);
    },
    prewarmExternal: async ({ chatId, agent, history }) => {
      const port = options.externalRunners?.[agent.kind];
      if (closed || port?.prewarm === undefined || port.list?.().includes(agent.id) === false) {
        return;
      }
      const state = await resumedSession(history, { agentId: agent.id, agent, admission: undefined });
      /* Relinquishing or closing the chat closes what the prewarm opened, as it does a turn's session. */
      storeOf(chatId).externalKind = agent.kind;
      await port.prewarm({ agentId: agent.id, agent, chatId, history, ...(state === undefined ? {} : { state }) });
    },
    relinquish: async (chatId) => {
      if (closed) {
        await closing;
        return;
      }
      const finish = await deferLogClose(chatId);
      let drop = false;
      try {
        await registry.relinquish(chatId);
        wake(storeOf(chatId));
        await closeExternalChat(chatId).catch(() => undefined);
        drop = true;
      } finally {
        await finish(drop);
      }
    },
    evictChat: async (chatId) => {
      assertOpen();
      const finish = await deferLogClose(chatId);
      let drop = false;
      try {
        await registry.evict(chatId);
        drop = true;
      } finally {
        await finish(drop);
      }
    },
    /* One close: a concurrent second call awaits the first rather than resolving early. A close that failed is let
     * go, so the next call tries again (W6.r1 round 4). */
    close: async () => {
      closing ??= (async () => {
        closed = true;
        for (const store of stores.values()) {
          store.heartbeat?.cancel();
        }
        /* The logs are dropped whatever the steps before them threw: a writer left open holds the chat's lock for
         * the process's life, and every later host for the chat is refused `WRITER_LOCKED`. */
        let failure: { readonly error: unknown } | undefined;
        try {
          await registry.close();
          await Promise.allSettled([...deferredLogCloses.values()].map(async ({ done }) => done.promise));
          await drainApprovalScans();
        } catch (error) {
          failure = { error };
        }
        for (const store of stores.values()) {
          wake(store);
        }
        await Promise.allSettled([...stores.keys()].map(async (chatId) => closeExternalChat(chatId)));
        logsReleased = true;
        await Promise.allSettled([...stores.keys()].map(async (chatId) => serial(chatId, async () => dropLog(chatId))));
        if (failure !== undefined) {
          throw failure.error;
        }
      })();
      const attempt = closing;
      try {
        await attempt;
      } catch (error) {
        if (closing === attempt) {
          closing = undefined;
        }
        throw error;
      }
    },
  };
};
