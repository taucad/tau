/**
 * One browser-safe launcher for every process (W6 RH-S2, guide option one-launcher): the portable host core over a
 * platform's {@link ChatStore}. The daemon, the desktop utility and the resident browser worker build it the same
 * way; only the store differs.
 *
 * Always-on is the defining property: `start` and `resume` return once the admission is durable, and the run then
 * continues with zero attached clients. Run execution is independent of a connection's lifetime (D17).
 *
 * Reads never create a chat, take a lock or assume leadership (RH-R1): `read` and `attach` read the log's bytes as
 * they are, unless this process already writes the chat, whose host then answers the long poll from its writer.
 */

import { sameSourceHealth } from '#log/projection-facts.js';
import type { ProjectionSourceHealth } from '#log/projection-facts.js';
import { isOrphaned } from '#host/chat-run.machine.js';
import { createTauAgentHost } from '#host/tau-agent-host.js';
import type { ExternalAgentPort, ExternalRunKind } from '#host/external-agent.js';
import type { CreateTauAgentHostOptions, TauAgentHost } from '#host/tau-agent-host.js';
import { externalTurnOf, latestTurnId } from '#host/run-history.js';
import { createPortableId, transportFailureOfRun } from '#harness/session-record.js';
import { v1Batch } from '#log/event-log-appender.js';
import type { EventLogAppender, EventLogBatch, EventLogBatchOutcome } from '#log/event-log-appender.js';
import { EventLogError } from '#log/event-log-error.js';
import { emptyChatLedger, foldChatLedger } from '#log/chat-ledger.js';
import type { ChatLedger } from '#log/chat-ledger.js';
import type { AgentLogEvent, JsonValue } from '#log/event-types.js';
import type {
  AgentLiveEvent,
  SourceLiveEvent,
  DurableEventLog,
  HostRunSnapshot,
  InterruptRequest,
  ModelTransport,
  ToolRegistry,
} from '#waist/ports.js';
import type { CommandAnswer, HostCommand } from '#wire/commands.schema.js';
import { catchUpRequestSchema } from '#wire/frames.schema.js';
import type { CatchUpFrame, CatchUpInput, ReadAnswer, ReadInput } from '#wire/frames.schema.js';
import type { RefusalCode } from '#wire/refusals.js';
import { chatStoreBinding, requireChatPathSegment } from '#launchers/chat-store.js';
import { createLiveConflater } from '#launchers/live-conflater.js';
import type { LiveConflater } from '#launchers/live-conflater.js';
import { createLiveTail, liveTailProcessBytes, processLiveTailPool } from '#launchers/live-tail.js';
import { createReplayView, isBytePrefix } from '#launchers/replay-view.js';
import type { ReplayView } from '#launchers/replay-view.js';
import type { ChatStore, ChatWriterOpen, LeadershipPort } from '#launchers/chat-store.js';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import { generatePlacementRequestId } from '@taucad/project-core/placement-request-id';
import type { CommandId } from '#wire/ids.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import type { StoredRunId } from '#wire/stored-ids.js';

/**
 * Whether this host may admit a Tau run (RH-R13): only `unpaired` refuses, with `HOST_NOT_PAIRED`. `principal` is the
 * account the gateway charges, when the composition root knows it; the funded transport answers `principal()` from it
 * (W11 GI-Q6).
 *
 * @public
 */
export type CredentialState =
  | Readonly<{ mode: 'unpaired' }>
  | Readonly<{ mode: 'paired'; bearer: string; principal?: string | undefined }>
  | Readonly<{ mode: 'session'; principal?: string | undefined }>;

/**
 * The account a credential names, for a funded transport's `principal()`.
 *
 * @param state - The credential now.
 * @returns The account id, or `undefined` when unpaired or unknown.
 * @public
 */
export const credentialPrincipal = (state: CredentialState): string | undefined =>
  state.mode === 'unpaired' ? undefined : state.principal;

/** Options for {@link createAgentLauncher}. @public */
export type AgentLauncherOptions = Readonly<{
  /** The platform half: `createNodeChatStore` or `createBrowserChatStore`. */
  chats: ChatStore;
  modelTransport: ModelTransport;
  /** Read at every Tau admission; never captured (RH-R13). */
  credential: () => CredentialState;
  /** Default system prompt; one admission may override it. */
  systemPrompt: string;
  systemPromptBlocks?: CreateTauAgentHostOptions['systemPromptBlocks'];
  /** Default model row for a Tau `start` that names none; omit it and such a start is refused. */
  model?: CreateTauAgentHostOptions['model'];
  /** Tools visible to every run. */
  toolRegistry: ToolRegistry;
  /** External agents; omit and a `start` naming one is refused `EXTERNAL_AGENT_UNAVAILABLE`. */
  externalAgents?: ExternalAgentPort | undefined;
  /** Which device this host is: stamped on external turns' markers (`CreateTauAgentHostOptions.deviceId`). */
  deviceId?: CreateTauAgentHostOptions['deviceId'];
  createId?: (() => string) | undefined;
  clientContext?: CreateTauAgentHostOptions['clientContext'];
  /**
   * W8's placement port for this project (TS-S4, TS-S5): when given, every attempt is placed, settled and acknowledged
   * (RA-R12), each attempt runs on its grant's tools, and the launcher reconciles the chats whose leases it holds when
   * it opens and on each `leaseHeld` fact (RH-R16).
   */
  turnPlacement?: CreateTauAgentHostOptions['placement'];
  /** The host's timers (M1's idle eviction and bounds); the defaults when absent. */
  delays?: CreateTauAgentHostOptions['delays'];
  /**
   * How long, in milliseconds, before this launcher asks again for the claim of a chat whose log still shows a run no
   * driver holds; each further ask waits twice as long, up to {@link driverlessRetryCeiling} times this.
   * {@link driverlessRetryMilliseconds} when absent.
   */
  driverlessRetry?: number | undefined;
  /** The clock every incarnation runs on; the process's timers when absent. */
  clock?: CreateTauAgentHostOptions['clock'];
  /**
   * The monotonic clock every incarnation times liveness on (`CreateTauAgentHostOptions.monotonicNow`): a live run's
   * quiet time and publish cadence, and a paused run's hold. Give it with {@link clock} so the hold and the heartbeat
   * timers that test it run on the same clock; `performance.now()` when absent.
   */
  monotonicNow?: CreateTauAgentHostOptions['monotonicNow'];
  /**
   * Whether this launcher admits the run a `start` or `resume` names, read per command. While it answers `false` (a
   * host draining its live runs before it closes, T3), the command is refused `HOST_CLOSED`, unless it is a re-send of one already
   * applied or its chat has a live run, which the host answers as ever (`replayed`, `CHAT_RUN_LIVE`). Another tab that
   * forwarded it keeps it for this host's release or a successor (M2, C11); a client of this host is answered. Every
   * other verb is served.
   */
  admitting?: ((run: Readonly<{ chatId: ChatId; runId: StoredRunId }>) => boolean) | undefined;
  /**
   * Told each time a chat this process leads becomes quiescent (`true`) or stops being so (`false`), after the
   * leadership has heard it (`CreateTauAgentHostOptions.onChatQuiescent`). A run's rows are settled here when it is
   * `true`: what an observer reads them at. It runs synchronously in the host; what it throws is logged, never the
   * host's.
   */
  onChatQuiescent?: ((chatId: ChatId, quiescent: boolean) => void) | undefined;
  /**
   * HA4 (HA0's `claim.refused`): told each time a claim after the leadership's grant is refused, with the code (a claim
   * that threw is `HOST_FAULT`); a closing host's `HOST_CLOSED` is not reported. It runs synchronously in the host;
   * what it throws is logged, never the host's.
   */
  onClaimRefused?: ((chatId: ChatId, code: string) => void) | undefined;
}>;

/** A running launcher: one per project, in any process. @public */
export type AgentLauncher = {
  /** The assembled host, for callers that need the lifecycle surface directly. */
  readonly host: TauAgentHost;
  /** Answer one keyed command (SC-R4–SC-R9); a refusal is an answer with a code, never a throw. */
  execute(command: HostCommand): Promise<CommandAnswer>;
  /** One long-poll read (SC-R14). It never creates a chat, takes no lock and assumes no leadership (RH-R1). */
  read(input: ReadInput): Promise<ReadAnswer>;
  /**
   * Open an external agent's session for a chat ahead of its turn (chat performance WP-18). Like a read it creates no
   * chat, takes no lock and assumes no leadership; best effort, so it answers once asked, opened or not.
   */
  prewarm(input: Readonly<{ chatId: ChatId; agent: ExternalRunKind }>): Promise<void>;
  /**
   * One bounded page of this device's own rows, answered at once: from this process's writer while it holds one, else
   * from the log's bytes as they are. Like {@link AgentLauncher.read} it takes no lock and assumes no leadership
   * (RH-R1), so it is how an observer reads a chat, whether or not a run of it is live.
   */
  readEvents(
    input: Readonly<{ chatId: ChatId; cursor: number; limit: number; maxBytes?: number | undefined }>,
  ): Promise<EventLogBatch>;
  /** Immutable provisional catch-up pages followed by exact current-byte validation; cancellation releases the lease. */
  catchUp(input: CatchUpInput): AsyncIterable<CatchUpFrame>;
  /** Read the current leadership actor only; never requests a lock or sends a chat command. */
  stoppability(chatId: ChatId): 'stoppable' | 'other-build' | 'background-window';
  /** Ephemeral model deltas for one chat, bounded per subscriber (SC-R15). */
  liveEvents(input: Readonly<{ chatId: ChatId; signal: AbortSignal }>): AsyncIterable<SourceLiveEvent>;
  /** Unresolved approval requests for one run. */
  pendingInterrupts(runId: StoredRunId): Promise<readonly InterruptRequest[]>;
  /**
   * The runs this launcher admitted, by chat: every `start` and `resume` it ran, whether a client or another tab sent
   * it. It resolves once each one under way has its answer, so a run that was refused, or whose admission threw, is not
   * among them. A drain follows them (T3). A copy.
   */
  admittedRuns(): Promise<ReadonlyMap<ChatId, ReadonlySet<string>>>;
  close(): Promise<void>;
};

/**
 * Unmergeable events a subscriber may leave unread before it is dropped (RH-A24). Deltas of one block merge (WP-08),
 * so only boundaries count. A subscriber this far behind has stopped reading; it re-reads from its cursor, which is
 * what the durable log is for.
 */
const fanOutQueueLimit = 1024;

/**
 * Read a stream as an async iterable through its reader: WebKit's `ReadableStream` has no `Symbol.asyncIterator`, and
 * the launcher runs in browser workers. Returning early cancels the stream.
 *
 * @param stream - The stream to read.
 * @returns Its chunks, in order.
 * @internal
 */
export const iterateStream = async function* <Chunk>(stream: ReadableStream<Chunk>): AsyncGenerator<Chunk> {
  const reader = stream.getReader();
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one chunk at a time, by construction.
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
};

/** What a new subscriber is sent first (D5): the chat's live tail, and the calls whose input deltas it is not sent. */
type FanOutTail<Event> = (chatId: ChatId) => Readonly<{
  events: readonly Event[];
  withheldInputs: ReadonlySet<string>;
}>;

/**
 * The relay of one subscriber of a chat another worker may hold (D7): it gates what the subscriber is sent and puts the
 * holder's tail on its stream when the holder answers.
 */
type FanOutRelay<Event extends { readonly chatId: ChatId }> = (
  chatId: Event['chatId'],
  sink: Readonly<{ replay: (events: readonly Event[], withheldInputs: ReadonlySet<string>) => void }>,
  sent: readonly Event[],
) => Readonly<{ admit: (event: Event) => boolean; close: () => void }> | undefined;

/**
 * The call a `tool-input-*` event belongs to.
 *
 * @param event - A live event.
 * @returns Its call id, or `undefined` when it is not a tool input event.
 */
const inputCallOf = (event: { readonly type: string }): string | undefined =>
  event.type.startsWith('tool-input-') && 'toolCallId' in event && typeof event.toolCallId === 'string'
    ? event.toolCallId
    : undefined;

/**
 * A multi-subscriber fan-out of live deltas, one chat per subscriber, that never blocks the producer (SC-R15). Each
 * subscriber has its own conflation buffer (WP-08): a delta is merged into the one before it while that subscriber's
 * window is open or it has not read its last event, so a slow reader costs merged text, not queued events.
 *
 * The live stream is resumable (D5): a new subscriber is sent the chat's tail, while it fits the budget, in the step
 * that registers it, ahead of its conflation buffer, so the tail's events are a few entries whatever their size and
 * never merge with a live delta.
 * While its tail is sent (within `liveTailSubscriberBytes`, 49,152 bytes), a call whose input was streaming when it
 * joined is sent none of that call's input deltas, only its end; a subscriber sent no tail is sent the input deltas as
 * before the tail existed.
 *
 * On a worker that relays another's run (D7) each subscriber also has a relay, which says which published events it is
 * sent and puts the holder's tail on its stream, behind what it was already sent, with the calls whose input deltas
 * that tail withholds.
 */
const createFanOut = <Event extends { readonly chatId: ChatId; readonly type: string }>(
  own: (chatId: ChatId) => () => void,
  options: Readonly<{
    now?: (() => number) | undefined;
    tail?: FanOutTail<Event> | undefined;
    relay?: FanOutRelay<Event> | undefined;
  }> = {},
) => {
  const { now, tail, relay } = options;
  const subscribers = new Map<
    ReadableStreamDefaultController<Event>,
    {
      chatId: ChatId;
      conflater: LiveConflater<Event>;
      withheldInputs: Set<string>;
      gate: ReturnType<FanOutRelay<Event>>;
      close: (reason?: Error) => void;
    }
  >();
  let closed = false;
  const drop = (controller: ReadableStreamDefaultController<Event>, reason?: Error): void => {
    subscribers.get(controller)?.close(reason);
  };
  /* An unbounded buffer would grow this process's heap for every boundary of a run nobody consumes. */
  const offer = (
    controller: ReadableStreamDefaultController<Event>,
    conflater: LiveConflater<Event>,
    event: Event,
  ): boolean => {
    conflater.push(event);
    if (conflater.size <= fanOutQueueLimit) {
      return true;
    }
    drop(controller, new Error('This subscriber fell too far behind; reattach from its cursor.'));
    return false;
  };
  return {
    publish: (event: Event): void => {
      for (const [controller, { chatId, conflater, withheldInputs, gate }] of subscribers) {
        if (chatId !== event.chatId || gate?.admit(event) === false) {
          continue;
        }
        const call = withheldInputs.size === 0 ? undefined : inputCallOf(event);
        if (call !== undefined && withheldInputs.has(call)) {
          if (event.type === 'tool-input-delta') {
            continue;
          }
          withheldInputs.delete(call);
        }
        offer(controller, conflater, event);
      }
    },
    subscribe: (signal: AbortSignal, chatId: ChatId): AsyncIterable<Event> => {
      let cleanup = (): void => undefined;
      let wake = (): void => undefined;
      const receive = async function* (): AsyncGenerator<Event> {
        const stream = new ReadableStream<Event>({
          start(controller) {
            if (closed || signal.aborted) {
              controller.close();
              return;
            }
            const release = own(chatId);
            /* The tail goes first, in this step, so nothing published after it can overtake it. */
            const replayed = tail?.(chatId);
            for (const event of replayed?.events ?? []) {
              controller.enqueue(event);
            }
            let active = true;
            const conflater = createLiveConflater<Event>({
              /* A subscriber whose connection died throws on `enqueue`; it must never fail the run it only watched. */
              deliver: (event) => {
                try {
                  controller.enqueue(event);
                } catch {
                  drop(controller);
                }
              },
              /* Only while the reader has taken what it was given; otherwise the buffer merges. */
              canDeliver: () => active && (controller.desiredSize ?? 0) > 0,
              ...(now === undefined ? {} : { now }),
            });
            const close = (reason?: Error): void => {
              if (!active) {
                return;
              }
              /* A clean end hands over what is buffered first; a failure drops it with the stream. */
              if (reason === undefined) {
                conflater.flush();
              }
              active = false;
              conflater.close();
              gate?.close();
              subscribers.delete(controller);
              try {
                if (reason === undefined) {
                  controller.close();
                } else {
                  controller.error(reason);
                }
              } catch {
                /* A `drop` or the fan-out's close already ended this controller. */
              }
              signal.removeEventListener('abort', abort);
              release();
            };
            const abort = (): void => {
              close();
            };
            cleanup = close;
            wake = () => {
              conflater.ready();
            };
            const withheldInputs = new Set(replayed?.withheldInputs);
            /* The holder's answer follows what this subscriber was relayed before it, through the same buffer. */
            /* This worker's own tail, sent above, counts as relayed: a later answer that lacks it leaves a gap. */
            const gate = relay?.(
              chatId,
              {
                replay: (events, withheld) => {
                  for (const call of withheld) {
                    withheldInputs.add(call);
                  }
                  /* Behind what it was already buffered, and bounded as a published event is. */
                  for (const event of events) {
                    if (!offer(controller, conflater, event)) {
                      return;
                    }
                  }
                },
              },
              replayed?.events ?? [],
            );
            subscribers.set(controller, { chatId, conflater, withheldInputs, gate, close });
            signal.addEventListener('abort', abort, { once: true });
          },
          pull: () => {
            wake();
          },
          cancel: () => {
            cleanup();
          },
        });
        yield* iterateStream(stream);
      };
      const iterator = receive();
      return {
        [Symbol.asyncIterator]: () => ({
          next: async () => iterator.next(),
          return: async () => {
            // Wake a parked next before the generator queues its return behind that read.
            cleanup();
            return iterator.return(undefined);
          },
        }),
      };
    },
    close: (): void => {
      closed = true;
      for (const { close } of subscribers.values()) {
        close();
      }
    },
  };
};

/**
 * How long the launcher waits before it asks again for the claim of a chat whose log still shows a run no driver
 * holds, in milliseconds. The first ask is made at once.
 *
 * @internal
 */
export const driverlessRetryMilliseconds = 1000;

/** The longest wait between two such asks, as a multiple of {@link driverlessRetryMilliseconds}. @internal */
export const driverlessRetryCeiling = 32;

const refused = (commandId: CommandId, code: RefusalCode | string, message: string): CommandAnswer => ({
  commandId,
  generation: 0,
  status: 'refused',
  effect: 'not-applied',
  code,
  message,
});

type SourceObservation = {
  ready: Promise<void>;
  failure: AbortSignal;
  failed: boolean;
  references: number;
  retained: boolean;
  close(): void;
};

type ChatView = ReplayView;

/**
 * The chat's run as a read sees it, the same projection `describeRun` answers.
 *
 * @param chatId - The chat.
 * @param view - Its read-only view.
 * @returns The run, or `undefined` when the chat has none.
 */
const runOf = async (chatId: ChatId, view: ChatView): Promise<HostRunSnapshot | undefined> => {
  const runId = view.ledger.currentRunId;
  if (runId === undefined) {
    return undefined;
  }
  const events = await view.log.read();
  const messages = await view.log.messages();
  const entry = view.ledger.runs[runId];
  const failure = transportFailureOfRun({ events, messages, runId }) ?? entry?.failure;
  return {
    chatId,
    runId,
    turnId: entry?.turnId ?? latestTurnId(messages, runId),
    state: entry?.lifecycle ?? 'admitted',
    messages,
    ...(failure ? { failure } : {}),
  };
};

/**
 * Assemble one always-on agent launcher over a platform's chat store.
 *
 * @param options - The store, transport, credential, prompt, model and tools.
 * @returns A launcher answering the agent wire's verbs and reads.
 * @public
 *
 * @example <caption>A Node launcher over one workspace</caption>
 * ```typescript
 * import { createGatewayModelTransport } from '@taucad/agent-host';
 * import type { DeploymentModeAnswer, ToolRegistry } from '@taucad/agent-host';
 * import { createAgentLauncher } from '@taucad/agent-host/launcher';
 * import { createNodeChatStore } from '@taucad/agent-host/node';
 *
 * declare const toolRegistry: ToolRegistry;
 * // The API's deployment answer for the gateway's origin (`GET /v1/deployment`), fetched and cached by the host.
 * declare const deployment: (signal: AbortSignal) => Promise<DeploymentModeAnswer>;
 * const launcher = createAgentLauncher({
 *   chats: createNodeChatStore({ workspaceRoot: process.cwd() }),
 *   modelTransport: createGatewayModelTransport({ baseUrl: 'https://api.tau.new/', billing: { deployment } }),
 *   credential: () => ({ mode: 'session' }),
 *   systemPrompt: 'You are Tau.',
 *   toolRegistry,
 * });
 * await launcher.close();
 * ```
 */
export const createAgentLauncher = (options: AgentLauncherOptions): AgentLauncher => {
  const binding = chatStoreBinding(options.chats);
  /* A writer's open reads the other devices' segments under the admission's own bound (round 27). */
  const writerOpen: ChatWriterOpen = { segmentReadMilliseconds: options.delays?.segmentRefresh };
  const createId = options.createId ?? createPortableId;
  const liveOwners = new Map<ChatId, number>();
  /** The live blocks of the chats this process writes that the page's fold has not closed (D5). */
  /* The process cap holds across every launcher of this realm: a browser worker makes one per project. */
  const liveTail = createLiveTail({ pool: processLiveTailPool });
  const live = createFanOut<SourceLiveEvent>(
    (chatId) => {
      liveOwners.set(chatId, (liveOwners.get(chatId) ?? 0) + 1);
      cancelRetirement(chatId);
      return () => {
        const remaining = (liveOwners.get(chatId) ?? 1) - 1;
        if (remaining > 0) {
          liveOwners.set(chatId, remaining);
        } else {
          liveOwners.delete(chatId);
          pruneReplay();
          retireOversized(chatId);
        }
      };
    },
    {
      now: options.monotonicNow,
      tail: (chatId) => liveTail.snapshot(chatId),
      relay: (chatId, sink, sent) => leading.port?.relayLive?.(chatId, sink, sent),
    },
  );
  /** Chats whose writer this process holds open: their reads are the host's long poll. */
  const writers = new Set<ChatId>();
  const writerGenerations = new Map<ChatId, string>();
  const replay = new Map<ChatId, ReplayView>();
  const pinned = new Map<ReplayView, number>();
  const acquiring = new Map<ChatId, Promise<ReplayView>>();
  const observations = new Map<ChatId, SourceObservation>();
  const activeReads = new Map<ChatId, number>();
  const retirements = new Map<ChatId, ReturnType<typeof setTimeout>>();
  const replayChatLimit = 32;
  /* One limit for the replay views and the live tails (D5). */
  const replayByteLimit = liveTailProcessBytes;
  /** Milliseconds. */
  const oversizedReplayIdle = 2000;
  /** A writer M2's `readView` opened, handed to the chat's next incarnation (one open, one read: RH-R9). */
  const views = new Map<ChatId, Promise<EventLogAppender>>();
  /**
   * Reads parked on a chat this process does not write. A `writer` wake continues the long poll on this process's
   * writer; a `reroute` wake (the chat's holder changed) answers at once, so the reader's next read is routed anew.
   */
  const parked = new Map<ChatId, Set<(reason: 'writer' | 'reroute' | 'source') => void>>();
  /**
   * The read passes over a chat's bytes in flight, and the wakes during them: a pass a wake overtook answers instead of
   * parking past it. An entry lives only while a pass does.
   */
  const passes = new Map<ChatId, { count: number; wakes: number; sourceWakes: number }>();
  /**
   * Chats whose log shows a run no driver here holds, whose claim this launcher has asked for (RH-R1, RH-R15): how
   * often, and the wait before the next ask while one runs. A claim that cannot end the run leaves the log as it was
   * (storage still refuses the row, another process holds the writer), so the ask is repeated for as long as something
   * reads the chat, each time after twice the wait.
   */
  const driverless = new Map<ChatId, { asks: number; waiting: ReturnType<typeof setTimeout> | undefined }>();
  const driverlessRetry = options.driverlessRetry ?? driverlessRetryMilliseconds;
  const stopped = new AbortController();
  let closed = false;
  let closing: Promise<void> | undefined;
  /* Set once the leadership binding exists; the host's callbacks before then have no chat to report. */
  const leading: { port?: LeadershipPort } = {};
  /** The leader's posts to other tabs, conflated as one more subscriber: at most one per block per window (WP-08). */
  const broadcast = createLiveConflater<SourceLiveEvent>({
    deliver: (event) => {
      leading.port?.liveEvent(event);
    },
    ...(options.monotonicNow === undefined ? {} : { now: options.monotonicNow }),
  });

  const wakeReads = (chatId: ChatId, reason: 'writer' | 'reroute' | 'source' = 'writer'): void => {
    const pass = passes.get(chatId);
    if (pass !== undefined) {
      pass.wakes += 1;
      if (reason === 'source') {
        pass.sourceWakes += 1;
      }
    }
    const waiting = parked.get(chatId);
    parked.delete(chatId);
    for (const wake of waiting ?? []) {
      wake(reason);
    }
  };

  const cancelRetirement = (chatId: ChatId): void => {
    const timer = retirements.get(chatId);
    if (timer !== undefined) {
      clearTimeout(timer);
      retirements.delete(chatId);
    }
  };

  const dropObservation = (chatId: ChatId): void => {
    cancelRetirement(chatId);
    const observation = observations.get(chatId);
    if (observation === undefined) {
      return;
    }
    observation.retained = false;
    if (observation.references === 0) {
      observations.delete(chatId);
      acquiring.delete(chatId);
      observation.close();
    }
  };

  const pruneReplay = (): void => {
    // Active readers are additive to the inactive normal budget; one idle oversized view is retained separately.
    // The existing exact-owner idle timer retires that last view; pruning must not bypass it.
    let idleOversized: ChatId | undefined;
    for (const [key, entry] of replay) {
      if (
        entry.bytes.byteLength > replayByteLimit &&
        !pinned.has(entry) &&
        (activeReads.get(key) ?? 0) === 0 &&
        !liveOwners.has(key)
      ) {
        if (idleOversized !== undefined) {
          replay.delete(idleOversized);
          dropObservation(idleOversized);
        }
        idleOversized = key;
      }
    }
    const counted = [...replay].filter(
      ([key, entry]) =>
        entry.bytes.byteLength <= replayByteLimit &&
        !pinned.has(entry) &&
        (activeReads.get(key) ?? 0) === 0 &&
        !liveOwners.has(key),
    );
    let retained = counted.reduce((total, [, entry]) => total + entry.bytes.byteLength, 0);
    let sources = counted.length;
    for (const [key, entry] of counted) {
      if (sources <= replayChatLimit && retained <= replayByteLimit) {
        break;
      }
      replay.delete(key);
      dropObservation(key);
      retained -= entry.bytes.byteLength;
      sources--;
    }
  };

  // Retirement bounds inactive oversized retention; time never proves source equality.
  const retireOversized = (chatId: ChatId): void => {
    cancelRetirement(chatId);
    const current = replay.get(chatId);
    if (
      closed ||
      current === undefined ||
      current.bytes.byteLength <= replayByteLimit ||
      (activeReads.get(chatId) ?? 0) > 0 ||
      liveOwners.has(chatId) ||
      acquiring.has(chatId)
    ) {
      return;
    }
    const owner = observations.get(chatId);
    const timer = setTimeout(() => {
      if (retirements.get(chatId) !== timer) {
        return;
      }
      retirements.delete(chatId);
      if (
        replay.get(chatId) === current &&
        observations.get(chatId) === owner &&
        (activeReads.get(chatId) ?? 0) === 0 &&
        !liveOwners.has(chatId) &&
        !acquiring.has(chatId)
      ) {
        replay.delete(chatId);
        dropObservation(chatId);
      }
    }, oversizedReplayIdle);
    retirements.set(chatId, timer);
  };

  const acquireObservation = (chatId: ChatId): SourceObservation => {
    const prior = observations.get(chatId);
    if (prior !== undefined && !prior.failed) {
      prior.references++;
      return prior;
    }
    const controller = new AbortController();
    const failure = new AbortController();
    let release: (() => void) | undefined;
    const observation: SourceObservation = {
      ready: Promise.resolve(),
      failure: failure.signal,
      failed: false,
      references: 1,
      retained: false,
      close: () => {
        controller.abort();
        release?.();
        release = undefined;
      },
    };
    observations.set(chatId, observation);
    const fail = (): void => {
      if (!controller.signal.aborted) {
        observation.failed = true;
        failure.abort();
        if (observations.get(chatId) === observation) {
          replay.delete(chatId);
          acquiring.delete(chatId);
          wakeReads(chatId, 'source');
          dropObservation(chatId);
        }
      }
    };
    const observe = async (): Promise<void> => {
      try {
        const unsubscribe = await binding.observeBytes!(chatId, {
          signal: controller.signal,
          onChange: () => {
            if (!controller.signal.aborted && observations.get(chatId) === observation) {
              wakeReads(chatId, 'source');
            }
          },
          onError: fail,
        });
        if (controller.signal.aborted) {
          unsubscribe();
        } else {
          release = unsubscribe;
        }
      } catch {
        fail();
      }
    };
    observation.ready = observe();
    return observation;
  };

  const openEventLog = async (chatId: ChatId): Promise<DurableEventLog> => {
    requireChatPathSegment(chatId);
    const handed = views.get(chatId);
    views.delete(chatId);
    if (handed === undefined && leading.port?.opensWriter(chatId) === false) {
      /* RH-R1: only a claim opens the writer. Anything else that reads through the host once the chat was relinquished
       * (an observer's page read, a read parked across the relinquish) is refused here, rather than taking the chat's
       * exclusive handle where no relinquish closes it and every later claim is refused `WRITER_LOCKED`. */
      throw new EventLogError(
        'LOG_CLOSED',
        `This process does not hold chat ${chatId}'s writer, which opens only under the chat's lock. Read the chat through the launcher.`,
      );
    }
    const log = await (handed ?? binding.openWriter(chatId, writerOpen));
    writers.add(chatId);
    const generation = createPortableId();
    writerGenerations.set(chatId, generation);
    liveTail.begin(chatId, generation);
    acquiring.delete(chatId);
    replay.delete(chatId);
    dropObservation(chatId);
    wakeReads(chatId);
    /* The binding's durability class, stated on the run's admission (W3 §11). */
    const stated = (candidate: AgentLogEvent): AgentLogEvent =>
      candidate.type === 'run.lifecycle' && candidate.state === 'admitted'
        ? { ...candidate, storageDurability: binding.durability }
        : candidate;
    /* After a fence the writer's live events are still published, and the tail keeps none of them (D5). Only this
     * writer's generation: a closed writer's late `LOG_FENCED` (a `durable()` answered after the chat's next writer
     * opened) leaves the next writer's tail alone. */
    const fenced = (): void => {
      if (writerGenerations.get(chatId) === generation) {
        liveTail.kill(chatId, 'fenced');
      }
      leading.port?.fenced(chatId);
    };
    /*
     * A term's first append is its claim once the rows' order is fixed (ChatRunSlot.tla `Put` sets `claimed`). The
     * tail retires what each appended row closes; a row the batch did not append retires nothing (D5).
     */
    const told = (candidates: readonly AgentLogEvent[], batch: EventLogBatchOutcome): EventLogBatchOutcome => {
      liveTail.retire(chatId, candidates, batch.outcomes);
      const last = batch.outcomes.findLast((outcome) => outcome.appended);
      if (last !== undefined) {
        leading.port?.appended(chatId, last.endCursor);
      }
      if ((batch.failure as { readonly code?: unknown } | undefined)?.code === 'LOG_FENCED') {
        fenced();
      }
      return batch;
    };
    return {
      ...(log.appendMany === undefined
        ? {}
        : {
            appendMany: async (candidates: readonly AgentLogEvent[]) =>
              told(candidates, await log.appendMany!(candidates.map((candidate) => stated(candidate)))),
          }),
      ...(log.appendOrdered === undefined
        ? {}
        : {
            appendOrdered: async (candidates: readonly AgentLogEvent[]) =>
              told(candidates, await log.appendOrdered!(candidates.map((candidate) => stated(candidate)))),
          }),
      ...(log.durable === undefined
        ? {}
        : {
            durable: async () => {
              try {
                await log.durable!();
              } catch (error) {
                if ((error as { readonly code?: unknown }).code === 'LOG_FENCED') {
                  fenced();
                }
                throw error;
              }
            },
          }),
      append: async (candidate: AgentLogEvent) => {
        try {
          const outcome = await log.append(stated(candidate));
          liveTail.retire(chatId, [candidate], [outcome]);
          if (outcome.appended) {
            leading.port?.appended(chatId, outcome.endCursor);
          }
          return outcome;
        } catch (error) {
          if ((error as { readonly code?: unknown }).code === 'LOG_FENCED') {
            fenced();
          }
          throw error;
        }
      },
      read: async () => log.read(),
      readBatch: async (input) => log.readBatch(input),
      /* The chat's history over every device's segment; `read` above stays this device's rows (XD1). */
      messages: async () => log.messages(),
      ...(log.rows === undefined ? {} : { rows: log.rows.bind(log) }),
      historyIntact: async () => log.historyIntact(),
      anomalies: async () => log.anomalies(),
      ...(log.refresh === undefined ? {} : { refresh: log.refresh.bind(log) }),
      /* Other devices' unsettled runs, which the cross-device run fence reads (XD3). */
      ...(log.foreignRuns === undefined ? {} : { foreignRuns: log.foreignRuns.bind(log) }),
      /* When another device last wrote the chat: a turn after it opens a new term (XD1). */
      ...(log.stampAfterRead === undefined ? {} : { stampAfterRead: log.stampAfterRead.bind(log) }),
      ...(log.foreignWroteSinceTermBegan === undefined
        ? {}
        : { foreignWroteSinceTermBegan: log.foreignWroteSinceTermBegan.bind(log) }),
      ...(log.historyUnknown === undefined ? {} : { historyUnknown: log.historyUnknown.bind(log) }),
      /* Whether another device said this device's run's turn and went on past it (XD3). */
      ...(log.runTakenOver === undefined ? {} : { runTakenOver: log.runTakenOver.bind(log) }),
      close: async () => {
        writers.delete(chatId);
        writerGenerations.delete(chatId);
        /* After a close nothing is published, so nothing is kept (D5). */
        liveTail.kill(chatId, 'closed');
        await log.close();
      },
    };
  };

  const host: TauAgentHost = createTauAgentHost({
    systemPrompt: options.systemPrompt,
    ...(options.systemPromptBlocks ? { systemPromptBlocks: options.systemPromptBlocks } : {}),
    ...(options.model ? { model: options.model } : {}),
    modelTransport: options.modelTransport,
    toolRegistry: options.toolRegistry,
    openEventLog,
    attachments: binding.attachments,
    createId,
    ...(options.clientContext === undefined ? {} : { clientContext: options.clientContext }),
    ...(options.externalAgents ? { externalRunners: { acp: options.externalAgents } } : {}),
    ...(options.deviceId === undefined ? {} : { deviceId: options.deviceId }),
    ...(options.turnPlacement === undefined ? {} : { placement: options.turnPlacement }),
    ...(options.delays === undefined ? {} : { delays: options.delays }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.monotonicNow === undefined ? {} : { monotonicNow: options.monotonicNow }),
    onLiveEvent: (event: AgentLiveEvent) => {
      const sourceGeneration = writerGenerations.get(event.chatId);
      if (sourceGeneration === undefined) {
        return;
      }
      const qualified = { ...event, sourceGeneration };
      /* Only the writer's path feeds the tail; `publishLive` republishes another worker's frames and keeps none. */
      liveTail.observe(qualified);
      live.publish(qualified);
      if (leading.port !== undefined) {
        broadcast.push(qualified);
      }
    },
    onChatQuiescent: (chatId, quiescent) => {
      leading.port?.quiescent(chatId, quiescent);
      try {
        options.onChatQuiescent?.(chatId, quiescent);
      } catch (error) {
        console.error('[agent-launcher] a quiescence observer threw', chatId, error);
      }
    },
  });

  /** HA4 (H32): each chat's claim under way. An attach that asked for it answers `takeover` from its outcome. */
  const claiming = new Map<ChatId, ReturnType<TauAgentHost['claim']>>();
  /** HA4 (H32): the chats whose last claim here was refused; a claim that opens clears it. */
  const refusedClaims = new Set<ChatId>();
  /* Review round 2: a refused term retries its claim each second; only its first refusal is reported. */
  const reportedRefusals = new Set<ChatId>();
  /** The runs this launcher admitted, by chat (T3). ponytail: kept for the launcher's life; a drain re-reads them. */
  const admitted = new Map<ChatId, Set<string>>();
  /** The counted admissions not yet answered, which `admittedRuns` waits for (W6.r1 round 5). */
  const answering = new Set<Promise<unknown>>();

  /**
   * T3: while draining, whether this admission goes to the host rather than being refused `HOST_CLOSED`: its command
   * was already applied, or the chat's current run is admitted or running. The host answers either as it would
   * otherwise; this reads the ledger only and does not say which answer that is.
   */
  const answeredAsEver = async (chatId: ChatId, commandId: CommandId): Promise<boolean> => {
    const ledger = await host.ledger(chatId);
    const lifecycle = ledger.currentRunId === undefined ? undefined : ledger.runs[ledger.currentRunId]?.lifecycle;
    return ledger.applied[commandId] !== undefined || lifecycle === 'admitted' || lifecycle === 'running';
  };

  /**
   * Run one command in this process. A settlement record travels as a keyed pseudo-command, so the chat's writer
   * appends it wherever that writer is (another tab's, through M2). Deleted with W8's host-appended settlement.
   */
  const runHere = async (command: HostCommand): Promise<CommandAnswer> => {
    if (command.type === 'start' || command.type === 'resume') {
      const { chatId, runId } = command.payload;
      if (options.admitting?.({ chatId, runId }) === false && !(await answeredAsEver(chatId, command.commandId))) {
        return refused(
          command.commandId,
          'HOST_CLOSED' satisfies RefusalCode,
          'This project host is closing and starts no new run. Send the message again once the project is open.',
        );
      }
      /* Counted before it runs, so a drain that begins meanwhile waits for its answer (T3); dropped if it is refused
       * or its admission throws. */
      const runs = admitted.get(chatId) ?? new Set<string>();
      const counted = !runs.has(runId);
      admitted.set(chatId, runs.add(runId));
      const answered = (async () => {
        let admittedHere = false;
        try {
          const answer = await host.command(command);
          admittedHere = answer.status !== 'refused';
          return answer;
        } finally {
          if (counted && !admittedHere) {
            runs.delete(runId);
            if (runs.size === 0 && admitted.get(chatId) === runs) {
              admitted.delete(chatId);
            }
          }
        }
      })();
      answering.add(answered);
      try {
        return await answered;
      } finally {
        answering.delete(answered);
      }
    }
    return host.command(command);
  };

  const port: LeadershipPort = binding.leadership({
    openView: async (chatId) => {
      const opening = views.get(chatId) ?? binding.openWriter(chatId, writerOpen);
      views.set(chatId, opening);
      try {
        const log = await opening;
        const ledger = foldChatLedger(emptyChatLedger, await log.read());
        return { kind: 'read', epoch: ledger.maxEpoch + 1 };
      } catch (error) {
        if (views.get(chatId) === opening) {
          views.delete(chatId);
        }
        const { code } = error as { readonly code?: unknown };
        if (code === 'WRITER_LOCKED') {
          return { kind: 'refused', code };
        }
        throw error;
      }
    },
    dropView: async (chatId) => {
      const opening = views.get(chatId);
      views.delete(chatId);
      const log = await opening?.catch(() => undefined);
      await log?.close();
    },
    assume: (chatId, epoch) => {
      host.assumeLeadership(chatId, epoch);
    },
    claim: async (chatId) => {
      const answer = host.claim(chatId);
      claiming.set(chatId, answer);
      const refusedWith = (code: string, message: string): string => {
        refusedClaims.add(chatId);
        /* The binding retries a closing incarnation's refusal and lets the lock go on any other (HA4). */
        if (code !== 'HOST_CLOSED' && !reportedRefusals.has(chatId)) {
          reportedRefusals.add(chatId);
          console.error('[agent-launcher] a claim was refused', chatId, code, message);
          try {
            options.onClaimRefused?.(chatId, code);
          } catch (error) {
            console.error('[agent-launcher] a claim refusal observer threw', chatId, error);
          }
        }
        return code;
      };
      let claim: Awaited<typeof answer>;
      try {
        claim = await answer;
      } catch (error) {
        /* Review N5: a claim that threw opened nothing either, so an attach reports no takeover of it. */
        refusedWith('HOST_FAULT', error instanceof Error ? error.message : String(error));
        throw error;
      } finally {
        if (claiming.get(chatId) === answer) {
          claiming.delete(chatId);
        }
      }
      if (!('refused' in claim)) {
        refusedClaims.delete(chatId);
        reportedRefusals.delete(chatId);
        return undefined;
      }
      return refusedWith(claim.refused.code, claim.refused.message);
    },
    claimEnded: (chatId) => {
      reportedRefusals.delete(chatId);
    },
    relinquish: async (chatId) => {
      reportedRefusals.delete(chatId);
      await host.relinquish(chatId);
      wakeReads(chatId, 'reroute');
    },
    execute: async (command) => runHere(command),
    read: async (input) => readLocal(input),
    writing: (chatId) => writers.has(chatId),
    wakeReads: (chatId) => {
      wakeReads(chatId, 'reroute');
    },
    publishLive: (event) => {
      live.publish(event);
    },
    liveTail: (chatId) => {
      /* D7: what this process buffered for other tabs is posted before the tail it is read behind. */
      broadcast.flush();
      return liveTail.snapshot(chatId);
    },
  });
  leading.port = port;

  const view = async (chatId: ChatId): Promise<ChatView> => {
    cancelRetirement(chatId);
    const underway = acquiring.get(chatId);
    if (underway !== undefined) {
      return underway;
    }
    const source = observations.get(chatId);
    const acquire = async (): Promise<ReplayView> => {
      const bytes = await binding.readBytes(chatId);
      if (acquiring.get(chatId) !== acquisition || observations.get(chatId) !== source || source?.failed === true) {
        return createReplayView(bytes, createPortableId());
      }
      const prior = replay.get(chatId);
      const prefix = prior !== undefined && isBytePrefix(prior.bytes, bytes);
      const current = prefix
        ? prior.bytes.byteLength === bytes.byteLength
          ? prior
          : prior.extend(bytes)
        : createReplayView(bytes, createPortableId());
      if (!closed && observations.get(chatId) === source) {
        replay.delete(chatId);
        replay.set(chatId, current);
        const observation = observations.get(chatId);
        if (observation !== undefined) {
          observation.retained = true;
        }
        pruneReplay();
      }
      return current;
    };
    const acquisition = acquire();
    acquiring.set(chatId, acquisition);
    try {
      return await acquisition;
    } finally {
      if (acquiring.get(chatId) === acquisition) {
        acquiring.delete(chatId);
        retireOversized(chatId);
      }
    }
  };

  /* RH-R16, TS-R16: a lease the placement names is a chat to reconcile, queuing for its lock (`wait`). At open: every
   * held lease; then each `leaseHeld` fact, for this launcher's life. */
  const placing = new AbortController();
  /* A lease names its chat as text (`PlacedAttemptKey`): one whose chat is no chat id is left alone, and only it. */
  const reconcileLeased = (chatId: string): void => {
    const parsed = chatIdSchema.safeParse(chatId);
    if (parsed.success) {
      port.reconcile(parsed.data, { wait: true });
      return;
    }
    console.warn(
      `[agent-host] A lease names chat ${JSON.stringify(chatId)}, which is no chat id; it is left as it is.`,
    );
  };
  const reconcileHeld = async (turnPlacement: NonNullable<AgentLauncherOptions['turnPlacement']>): Promise<void> => {
    const answer = await turnPlacement.reconcile({ requestId: generatePlacementRequestId() });
    if (answer.status !== 'refused') {
      for (const chatId of new Set(answer.held.map((held) => held.key.chatId))) {
        reconcileLeased(chatId);
      }
    }
    for await (const fact of turnPlacement.settlements({ signal: placing.signal })) {
      if (fact.kind === 'leaseHeld') {
        reconcileLeased(fact.key.chatId);
      }
    }
  };
  if (options.turnPlacement !== undefined) {
    const { turnPlacement } = options;
    // async-iife: bootstrap -- the placement listen lives as long as this launcher; `close` aborts it.
    void (async (): Promise<void> => {
      try {
        await reconcileHeld(turnPlacement);
      } catch (error) {
        /* A dead session ends the listen; the next session's launcher reconciles again. */
        if (!placing.signal.aborted) {
          console.error('[agent-launcher] the placement listen ended', error);
        }
      }
    })();
  }

  /** The chat's run has a driver, or has ended: nothing is owed an ask, and the next orphan starts its waits anew. */
  const driven = (chatId: ChatId): void => {
    clearTimeout(driverless.get(chatId)?.waiting);
    driverless.delete(chatId);
  };

  /**
   * RH-R1: a verb that finds a run no driver here holds asks for the chat's claim, which abandons the run once it holds
   * the chat's lock and writes nothing while another tab leads. Every pass over the bytes asks, not only the first to
   * name the chat: a run that began after it loses its driver too, when its leader tab dies while this one watches, or
   * when its log refuses a write for a reason that is not a fence and its incarnation closes. An ask the wait since the
   * last one has not passed is skipped unless `always` (an attach); the wait's end wakes the chat's parked reads, whose
   * next pass asks again.
   */
  const checkDriver = (chatId: ChatId, ledger: ChatLedger, always: boolean): boolean => {
    /* M1's own predicate (RH-R9): a paused external run and its pending interrupts are orphans too. */
    if (!isOrphaned(ledger) || writers.has(chatId)) {
      driven(chatId);
      return false;
    }
    const asked = driverless.get(chatId);
    if (asked?.waiting === undefined && !closed) {
      const entry: { asks: number; waiting: ReturnType<typeof setTimeout> | undefined } = {
        asks: (asked?.asks ?? 0) + 1,
        waiting: undefined,
      };
      entry.waiting = setTimeout(
        () => {
          entry.waiting = undefined;
          wakeReads(chatId, 'source');
        },
        driverlessRetry * Math.min(2 ** (entry.asks - 1), driverlessRetryCeiling),
      ); // Bound: driverlessRetryMilliseconds, doubled per ask up to driverlessRetryCeiling.
      /* A wait never keeps a daemon's process open at shutdown (Node's timers). */
      (entry.waiting as { unref?: () => void } | undefined)?.unref?.();
      driverless.set(chatId, entry);
    } else if (!always) {
      return false;
    }
    port.reconcile(chatId, { wait: true });
    return true;
  };

  /**
   * RH-R1: `attach` is a read. Its answer is the chat as the log holds it and this process's role. `takeover` says
   * that the log shows a run no driver here holds, so this attach asked M2 for the chat's claim; that claim, not the
   * attach, writes the run's outcome (`RUN_ABANDONED`) once it wins the chat's lock, and writes nothing while another
   * tab leads. A caller that sees it keeps watching the chat for that outcome. H32 (HA4): where a claim is under way,
   * `takeover` is that claim's own answer, and none is reported while the chat's last claim here was refused, so a
   * second process refused by the writer that drives the run never reports a takeover of it.
   */
  const attach = async (commandId: CommandId, chatId: ChatId): Promise<CommandAnswer> => {
    const chat = await view(chatId);
    const asked = checkDriver(chatId, chat.ledger, true);
    const claim = asked ? claiming.get(chatId) : undefined;
    const driverless =
      claim === undefined
        ? asked && !refusedClaims.has(chatId)
        : await claim.then(
            (answer) => 'takeover' in answer && answer.takeover,
            () => false,
          );
    const run = await runOf(chatId, chat);
    return {
      commandId,
      generation: chat.ledger.maxEpoch,
      status: 'applied',
      effect: 'not-applied',
      details: {
        ...(run === undefined ? {} : { snapshot: run as unknown as JsonValue }),
        takeover: driverless,
        endCursor: chat.ledger.position.cursor,
        role: port.role(chatId).role,
      },
    };
  };

  /** RH-R13: a Tau admission needs a credential; reads and external-agent turns do not. */
  const notPaired = async (command: HostCommand): Promise<boolean> => {
    if (options.credential().mode !== 'unpaired') {
      return false;
    }
    if (command.type === 'start') {
      return command.payload.config?.agent === undefined;
    }
    if (command.type === 'resume') {
      const chat = await view(command.payload.chatId);
      const events = await chat.log.read();
      return externalTurnOf(events) === undefined;
    }
    return false;
  };

  const execute = async (command: HostCommand): Promise<CommandAnswer> => {
    if (closed) {
      return refused(command.commandId, 'HOST_CLOSED', 'The Tau agent launcher is closed.');
    }
    const { chatId } = command.payload;
    try {
      requireChatPathSegment(chatId);
    } catch (error) {
      return refused(command.commandId, 'STORAGE_PATH_INVALID', error instanceof Error ? error.message : String(error));
    }
    if (command.type === 'attach') {
      return attach(command.commandId, chatId);
    }
    if (await notPaired(command)) {
      return refused(
        command.commandId,
        'HOST_NOT_PAIRED' satisfies RefusalCode,
        'This Tau host is not paired with your account, so it cannot start a Tau run. Pair it (the `tau serve` terminal shows a code), then send the message again. Reading chats and external agents keep working.',
      );
    }
    return port.execute(chatId, command, async (epoch) => {
      if (typeof epoch === 'number') {
        host.assumeLeadership(chatId, epoch);
      }
      return runHere(command);
    });
  };

  /** Park until this process writes the chat, its holder changes, the reader lets go, or the launcher closes. */
  const park = async (chatId: ChatId, signal: AbortSignal | undefined): Promise<'writer' | 'reroute' | 'source'> =>
    new Promise<'writer' | 'reroute' | 'source'>((resolve) => {
      if (signal?.aborted) {
        resolve('reroute');
        return;
      }
      const waiting = parked.get(chatId) ?? new Set<(reason: 'writer' | 'reroute' | 'source') => void>();
      parked.set(chatId, waiting);
      const aborted = (): void => {
        wake('reroute');
      };
      const wake = (reason: 'writer' | 'reroute' | 'source'): void => {
        waiting.delete(wake);
        if (waiting.size === 0 && parked.get(chatId) === waiting) {
          parked.delete(chatId);
        }
        signal?.removeEventListener('abort', aborted);
        resolve(reason);
      };
      waiting.add(wake);
      signal?.addEventListener('abort', aborted, { once: true });
    });

  /** A read this process serves: from its writer when it has one, else from the bytes as they are. */
  const readCurrent = async (input: ReadInput, health: { failed: boolean }): Promise<ReadAnswer> => {
    const { signal, ...request } = input;
    const { chatId } = request;
    const sourceFailed = (): boolean => health.failed;
    for (;;) {
      if (sourceFailed()) {
        return { status: 'refused', chatId, reason: 'unreadable' };
      }
      if (writers.has(chatId)) {
        const sourceGeneration = writerGenerations.get(chatId)!;
        if ((input.cursor > 0 || input.sourceGeneration !== undefined) && input.sourceGeneration !== sourceGeneration) {
          return { status: 'refused', chatId, reason: 'identity-mismatch', expected: { sourceGeneration } };
        }
        // oxlint-disable-next-line no-await-in-loop -- the writer owns the long poll for this iteration.
        const answer = await host.read(
          input.sourceGeneration === sourceGeneration ? input : { ...input, sourceHealth: undefined },
        );
        return answer.status === 'batch' ? { ...answer, sourceGeneration } : answer;
      }
      const pass = passes.get(chatId) ?? { count: 0, wakes: 0, sourceWakes: 0 };
      passes.set(chatId, pass);
      pass.count += 1;
      const woken = pass.wakes;
      const sourceWoken = pass.sourceWakes;
      let answer: Awaited<ReturnType<ChatView['log']['readBatch']>>;
      let sourceGeneration: string;
      let sourceHealth: ProjectionSourceHealth;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one pass over the bytes per wake.
        const chat = await view(chatId);
        // A writer admitted while acquisition was suspended owns the answer, including an initially empty source.
        if (writers.has(chatId)) {
          continue;
        }
        sourceGeneration = chat.generation;
        sourceHealth = chat.sourceHealth;
        if ((input.cursor > 0 || input.sourceGeneration !== undefined) && input.sourceGeneration !== sourceGeneration) {
          return { status: 'refused', chatId, reason: 'identity-mismatch', expected: { sourceGeneration } };
        }
        checkDriver(chatId, chat.ledger, false);
        // oxlint-disable-next-line no-await-in-loop -- the view answers at once.
        answer = await chat.log.readBatch(request);
      } finally {
        pass.count -= 1;
        if (pass.count === 0) {
          passes.delete(chatId);
        }
      }
      if (sourceFailed()) {
        return { status: 'refused', chatId, reason: 'unreadable' };
      }
      if (answer.status === 'refused') {
        return { status: 'refused', chatId, reason: answer.reason, expected: answer.expected };
      }
      const batch: ReadAnswer = {
        status: 'batch',
        chatId,
        sourceGeneration,
        sourceHealth,
        cursor: answer.cursor,
        nextCursor: answer.nextCursor,
        endCursor: answer.endCursor,
        events: [...answer.events],
      };
      /* Routing changes answer now so the next read can find the new holder. A source-only wake must instead
       * reacquire an empty captured prefix: the appended rows may have arrived after its bytes were read. */
      if (
        answer.events.length > 0 ||
        input.sourceGeneration !== sourceGeneration ||
        !sameSourceHealth(input.sourceHealth, sourceHealth) ||
        closed ||
        signal?.aborted === true ||
        pass.wakes - woken !== pass.sourceWakes - sourceWoken
      ) {
        return batch;
      }
      if (pass.sourceWakes !== sourceWoken) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- the park is the long poll.
      if ((await park(chatId, signal)) === 'reroute') {
        return batch;
      }
    }
  };

  const readObserved = async (input: ReadInput): Promise<ReadAnswer> => {
    if (binding.observeBytes === undefined || writers.has(input.chatId) || input.signal?.aborted === true) {
      return readCurrent(input, { failed: false });
    }
    const observation = acquireObservation(input.chatId);
    const controller = new AbortController();
    const ended = Promise.withResolvers<void>();
    const failure = Promise.withResolvers<void>();
    const failed = (): void => {
      failure.resolve();
    };
    observation.failure.addEventListener('abort', failed, { once: true });
    if (observation.failure.aborted) {
      failed();
    }
    const abort = (): void => {
      controller.abort();
      ended.resolve();
    };
    input.signal?.addEventListener('abort', abort, { once: true });
    stopped.signal.addEventListener('abort', abort, { once: true });
    // Cancellation before observation cannot fabricate a generation-qualified health batch.
    const cancelled = (): never => {
      throw new DOMException('The read was aborted before an authoritative observation.', 'AbortError');
    };

    const unavailable = (): ReadAnswer => ({ status: 'refused', chatId: input.chatId, reason: 'unreadable' });
    const finishAborted = async (): Promise<ReadAnswer> => {
      await ended.promise;
      return cancelled();
    };
    const finishFailed = async (): Promise<ReadAnswer> => {
      await failure.promise;
      return unavailable();
    };
    try {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- Observer acquisition invokes external callbacks which can abort after the initial guard.
      if (stopped.signal.aborted || input.signal?.aborted) {
        abort();
      }
      await Promise.race([observation.ready, ended.promise, failure.promise]);
      if (observation.failed) {
        return unavailable();
      }
      if (controller.signal.aborted) {
        return cancelled();
      }
      return await Promise.race([
        readCurrent({ ...input, signal: controller.signal }, observation),
        finishAborted(),
        finishFailed(),
      ]);
    } catch (error) {
      if (controller.signal.aborted) {
        throw error;
      }
      if (observations.get(input.chatId) === observation) {
        replay.delete(input.chatId);
        dropObservation(input.chatId);
      }
      return unavailable();
    } finally {
      observation.failure.removeEventListener('abort', failed);
      abort();
      observation.references--;
      if (!observation.retained || observation.failed) {
        if (observations.get(input.chatId) === observation) {
          dropObservation(input.chatId);
        } else if (observation.references === 0) {
          observation.close();
        }
      }
      input.signal?.removeEventListener('abort', abort);
      stopped.signal.removeEventListener('abort', abort);
    }
  };

  const readLocal = async (input: ReadInput): Promise<ReadAnswer> => {
    if (input.signal?.aborted) {
      throw new DOMException('The read was aborted.', 'AbortError');
    }
    const { chatId } = input;
    cancelRetirement(chatId);
    activeReads.set(chatId, (activeReads.get(chatId) ?? 0) + 1);
    try {
      return await readObserved(input);
    } finally {
      const remaining = (activeReads.get(chatId) ?? 1) - 1;
      if (remaining === 0) {
        activeReads.delete(chatId);
        pruneReplay();
        retireOversized(chatId);
      } else {
        activeReads.set(chatId, remaining);
      }
    }
  };

  const catchUp = async function* (input: CatchUpInput): AsyncGenerator<CatchUpFrame> {
    const { signal, ...request } = input;
    const { chatId, limit, maxBytes } = catchUpRequestSchema.parse(request);
    requireChatPathSegment(chatId);
    const refusal = (
      reason: 'writer-owned' | 'capacity-exceeded' | 'identity-mismatch' | 'unreadable',
    ): CatchUpFrame => ({ type: 'refused', answer: { status: 'refused', chatId, reason } });
    if (closed) {
      throw Object.assign(new Error('The Tau agent launcher is closed.'), {
        code: 'HOST_CLOSED' satisfies RefusalCode,
      });
    }
    if (signal?.aborted) {
      return;
    }
    if (writers.has(chatId) || port.role(chatId).role === 'follower') {
      yield refusal('writer-owned');
      return;
    }
    const observation = binding.observeBytes === undefined ? undefined : acquireObservation(chatId);
    const ended = Promise.withResolvers<void>();
    const pass = passes.get(chatId) ?? { count: 0, wakes: 0, sourceWakes: 0 };
    passes.set(chatId, pass);
    pass.count++;
    let captured: ReplayView | undefined;
    let proof: ReplayView | undefined;
    const captureReleased = (): boolean => captured === undefined;
    let pinnedCapture = false;
    let released = false;
    const aborted = (): boolean => signal?.aborted === true || stopped.signal.aborted;
    const unavailable = (): boolean => observation?.failed === true || observations.get(chatId) !== observation;
    const release = (): void => {
      if (released) {
        return;
      }
      released = true;
      if (captured !== undefined && pinnedCapture) {
        const references = (pinned.get(captured) ?? 1) - 1;
        if (references === 0) {
          pinned.delete(captured);
        } else {
          pinned.set(captured, references);
        }
      }
      captured = undefined;
      proof = undefined;
      signal?.removeEventListener('abort', stop);
      stopped.signal.removeEventListener('abort', stop);
      observation?.failure.removeEventListener('abort', stop);
      pass.count--;
      if (pass.count === 0) {
        passes.delete(chatId);
      }
      if (observation !== undefined) {
        observation.references--;
        if (!observation.retained || observation.failed) {
          if (observations.get(chatId) === observation) {
            dropObservation(chatId);
          } else if (observation.references === 0) {
            observation.close();
          }
        }
      }
      const remaining = (activeReads.get(chatId) ?? 1) - 1;
      if (remaining === 0) {
        activeReads.delete(chatId);
        pruneReplay();
        retireOversized(chatId);
      } else {
        activeReads.set(chatId, remaining);
      }
    };
    const stop = (): void => {
      ended.resolve();
      release();
    };
    signal?.addEventListener('abort', stop, { once: true });
    stopped.signal.addEventListener('abort', stop, { once: true });
    observation?.failure.addEventListener('abort', stop, { once: true });
    activeReads.set(chatId, (activeReads.get(chatId) ?? 0) + 1);
    cancelRetirement(chatId);
    const acquireCurrent = async (): Promise<ReplayView | undefined> => {
      if (aborted() || unavailable() || writers.has(chatId)) {
        return undefined;
      }
      const current = await Promise.race([view(chatId), ended.promise.then(() => undefined)]);
      if (current === undefined || aborted() || unavailable() || writers.has(chatId)) {
        return undefined;
      }
      checkDriver(chatId, current.ledger, false);
      return current;
    };
    try {
      await Promise.race([observation?.ready ?? Promise.resolve(), ended.promise]);
      const openingWakes = pass.sourceWakes;
      captured = await acquireCurrent();
      // One follow-up includes an acknowledged opening wake; a finite capture never waits for source quiescence.
      if (captured !== undefined && openingWakes !== pass.sourceWakes) {
        captured = await acquireCurrent();
      }
      if (aborted()) {
        return;
      }
      if (captured === undefined) {
        yield refusal(writers.has(chatId) ? 'identity-mismatch' : 'unreadable');
        return;
      }
      if (!pinned.has(captured)) {
        const normal = [...pinned.keys()].filter((current) => current.bytes.byteLength <= replayByteLimit);
        const normalBytes = normal.reduce((sum, current) => sum + current.bytes.byteLength, 0);
        const exceeds =
          captured.bytes.byteLength > replayByteLimit
            ? [...pinned.keys()].some((current) => current.bytes.byteLength > replayByteLimit)
            : normal.length >= replayChatLimit || normalBytes + captured.bytes.byteLength > replayByteLimit;
        if (exceeds) {
          if (replay.get(chatId) === captured && !liveOwners.has(chatId) && (activeReads.get(chatId) ?? 0) <= 1) {
            replay.delete(chatId);
            dropObservation(chatId);
          }
          captured = undefined;
          yield refusal('capacity-exceeded');
          return;
        }
      }
      pinned.set(captured, (pinned.get(captured) ?? 0) + 1);
      pinnedCapture = true;
      const sourceGeneration = captured.generation;
      const position = { ...captured.ledger.position, sourceGeneration };
      let cursor = 0;
      while (cursor < position.cursor) {
        if (aborted()) {
          return;
        }
        if (unavailable() || captureReleased()) {
          yield refusal('unreadable');
          return;
        }
        if (writers.has(chatId)) {
          yield refusal('identity-mismatch');
          return;
        }
        const answer = captured.projectionBatch({ chatId, cursor, limit, maxBytes });
        if (aborted()) {
          return;
        }
        yield { type: 'page', answer };
        cursor = answer.nextCursor;
      }
      // This fresh byte acquisition and exact prefix comparison linearize validation; later wakes belong to the next read.
      proof = await acquireCurrent();
      if (aborted()) {
        return;
      }
      if (unavailable()) {
        yield refusal('unreadable');
        return;
      }
      if (
        writers.has(chatId) ||
        proof === undefined ||
        captureReleased() ||
        proof.generation !== sourceGeneration ||
        proof.ledger.position.cursor < position.cursor ||
        !isBytePrefix(captured.bytes, proof.bytes)
      ) {
        yield refusal('identity-mismatch');
        return;
      }
      yield {
        type: 'validated',
        position,
        observedEndCursor: proof.ledger.position.cursor,
        health: captured.sourceHealth,
      };
    } catch {
      if (!aborted()) {
        yield refusal('unreadable');
      }
    } finally {
      release();
      ended.resolve();
    }
  };

  return {
    host,
    execute,
    catchUp,
    read: async (input) => {
      if (closed) {
        throw Object.assign(new Error('The Tau agent launcher is closed.'), {
          code: 'HOST_CLOSED' satisfies RefusalCode,
        });
      }
      requireChatPathSegment(input.chatId);
      return port.read(input, async () => readLocal(input));
    },
    prewarm: async ({ chatId, agent }) => {
      requireChatPathSegment(chatId);
      if (closed) {
        return;
      }
      /* The log's bytes as they are: a writer's newest rows may be missing, which only costs the prewarm a reopen. */
      const chat = await view(chatId);
      const history = await chat.log.read();
      await host.prewarmExternal({ chatId, agent, history });
    },
    readEvents: async ({ chatId, cursor, limit, maxBytes }) => {
      if (closed) {
        throw Object.assign(new Error('The Tau agent launcher is closed.'), {
          code: 'HOST_CLOSED' satisfies RefusalCode,
        });
      }
      requireChatPathSegment(chatId);
      if (writers.has(chatId)) {
        try {
          return await host.readEvents({ chatId, cursor, limit, maxBytes });
        } catch (error) {
          /* The writer closed under this read (the chat was relinquished): its rows are the bytes now. */
          if ((error as { readonly code?: unknown }).code !== ('LOG_CLOSED' satisfies RefusalCode)) {
            throw error;
          }
        }
      }
      const chat = await view(chatId);
      return v1Batch(await chat.log.readBatch({ cursor, limit, maxBytes }));
    },
    stoppability: (chatId) => port.stoppability(chatId),
    liveEvents: ({ chatId, signal }) => live.subscribe(signal, chatId),
    admittedRuns: async () => {
      /* A start counted while the last ones were answered is waited for too (W6.r2 L1). */
      while (answering.size > 0) {
        // oxlint-disable-next-line no-await-in-loop -- each pass waits for what the one before it could not see.
        await Promise.allSettled(answering);
      }
      return new Map([...admitted].map(([chatId, runs]) => [chatId, new Set(runs)]));
    },
    pendingInterrupts: async (runId) => host.pendingInterrupts(runId),
    /* One close: a concurrent second call awaits the first rather than resolving early. A close that failed is let
     * go, so the next call tries again (W6.r1 round 4). */
    close: async () => {
      closing ??= (async () => {
        closed = true;
        stopped.abort();
        for (const timer of retirements.values()) {
          clearTimeout(timer);
        }
        retirements.clear();
        for (const { waiting } of driverless.values()) {
          clearTimeout(waiting);
        }
        driverless.clear();
        for (const observation of observations.values()) {
          observation.close();
        }
        observations.clear();
        replay.clear();
        writerGenerations.clear();
        liveTail.close();
        placing.abort();
        /* Every step runs whatever an earlier one threw: a leadership close that fails must still let the host close
         * its chat writers, or the lock outlives this launcher and the next host for the project is refused
         * `WRITER_LOCKED` until the process exits. */
        const failures: unknown[] = [];
        const settle = async (step: () => Promise<unknown>): Promise<void> => {
          try {
            await step();
          } catch (error) {
            failures.push(error);
          }
        };
        broadcast.flush();
        broadcast.close();
        await settle(async () => port.close());
        await settle(async () => host.close());
        const unclaimed = [...views.values()];
        views.clear();
        await Promise.allSettled(
          unclaimed.map(async (opening) => {
            const log = await opening;
            await log.close();
          }),
        );
        for (const chatId of parked.keys()) {
          wakeReads(chatId);
        }
        live.close();
        if (failures.length === 1) {
          throw failures[0];
        }
        if (failures.length > 1) {
          throw new AggregateError(failures, 'The Tau agent launcher could not close every part.');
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
