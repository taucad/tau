import { isFeatureEnabled } from '#flags/feature-flags.js';
import { recordChannelDiagnostic } from '#db/channel-diagnostics.js';
import { pageTelemetry } from '#telemetry/runtime-telemetry.js';
import type { PageTelemetryContext } from '#telemetry/page-telemetry.js';
import type { FileSystemBridgeConnection } from '@taucad/fs-bridge';
import type { SourceLiveEvent, AgentLogEvent, Channel, StorageDurabilityClass } from '@taucad/agent-host';
import { isGatewayProviderKind } from '@taucad/agent-host';
import { connectAgentWorkerChannel, createAgentChannelClient } from '@taucad/agent-host/channel-client';
import { agentWireLimits } from '@taucad/agent-host/wire';
import type {
  AgentChannelAdmissionConfig,
  CatchUpFrame,
  CatchUpInput,
  ChatId,
  CommandAnswer,
  HostCommand,
  ReadAnswer,
  ReadRequest,
  StoredRunId,
} from '@taucad/agent-host/wire';
import { Topic } from '@taucad/events';
import { readBuildRelease } from '#lib/build-identity.js';
import { reportForwardedClaimRefusal } from '#lib/chat-read-reporting.js';
import type { ProjectFileSystemConfig } from '@taucad/files-ui/filesystem/handle-store';
import type { UiRuntimeConfigInput } from '#runtime/ui-runtime.config.js';
import type {
  AgentHostAdmissionConfig,
  AgentHostCapabilityReport,
  AgentHostExternalAgent,
  AgentHostExternalContext,
  AgentHostModel,
  AgentHostWorkerProtocol,
} from '#workers/agent-host.contract.js';
import {
  agentHostWorkerProtocolSchemas,
  createAgentHostCapabilityReport,
  parseAgentHostWorkerConnect,
} from '#workers/agent-host.contract.js';
import type { AgentHostTransport } from '@taucad/chat-ui/services/agent-host-transport';
import { createDaemonAgentHostTransport } from '@taucad/chat-ui/services/daemon-agent-host-client';
import { agentHostWorkerName, createBrowserAgentWorker } from '#services/browser-agent-worker.js';
import { markDeviceViewFieldsSet } from '#workbench-records/view-fields-set.js';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import { isWorkerCodeLoadFailure } from '@taucad/ui-core/lib/worker-factory';
import { workerReplacement, workerReplacementBound } from '#lib/worker-realm-recovery.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { generateAgentHostSessionId, generateAgentPageId, generateProjectHostId } from '#workers/agent-host-ids.js';
import type { ProjectHostId } from '#workers/agent-host-ids.js';
import type { CheckoutId } from '@taucad/project-core/checkout-id';

/** The host a provide was sent for; `undefined` when it failed before it was sent. */
type PostedHost = ProjectHostId | undefined;

/** The page's telemetry context for a provided host, only when the page would record its entries. */
const telemetryContextOf = (
  context: PageTelemetryContext | undefined,
): Readonly<{ telemetry?: PageTelemetryContext }> => (context === undefined ? {} : { telemetry: context });

export type BrowserAgentHostCapability = AgentHostCapabilityReport;

/** Whether the browser agent host can route the selected provider through Tau's gateway. */
export const isBrowserAgentHostProviderKind = isGatewayProviderKind;

/** Additive flag seam for W3-PROJ: no route opts in unless this returns supported. */
export const getBrowserAgentHostCapability = (
  durability: StorageDurabilityClass = 'exclusive-append',
): BrowserAgentHostCapability => {
  const fileHandlePrototype =
    typeof FileSystemFileHandle === 'undefined'
      ? undefined
      : (FileSystemFileHandle.prototype as FileSystemFileHandle & { createSyncAccessHandle?: unknown });
  return createAgentHostCapabilityReport(
    {
      worker: typeof Worker !== 'undefined',
      webLocks: typeof navigator !== 'undefined' && 'locks' in navigator,
      broadcastChannel: typeof BroadcastChannel !== 'undefined',
      opfs:
        typeof navigator !== 'undefined' &&
        'storage' in navigator &&
        typeof navigator.storage.getDirectory === 'function',
      syncAccessHandle: typeof fileHandlePrototype?.createSyncAccessHandle === 'function',
    },
    durability,
  );
};

type BrowserAgentHostCapabilityProbeOptions = {
  /** The worker factory, for tests; the document's resident worker otherwise. */
  readonly createWorker?: (() => Worker) | undefined;
  readonly durability?: StorageDurabilityClass | undefined;
};

/** Page-side liveness bound on a worker that keeps alive every second (T9 E3, E4). Milliseconds. */
const workerLivenessTimeout = 3500;
/**
 * How many times an unresponsive retirement may double the next worker's bound (3.5 s up to 28 s, D-UI-23).
 *
 * A replacement re-reads every open chat log; one blocked past the bound by that replay would be replaced again
 * and re-read them again.
 */
const maxLivenessDoublings = 3;
/** Milliseconds a worker must stay up for its retirement to count as a fresh failure rather than a repeat. */
const livenessStrikeWindow = 60_000;

const defaultCapabilityProbes = new Map<StorageDurabilityClass, Promise<BrowserAgentHostCapability>>();

/**
 * Probe the dedicated-worker capability placement needs before admission (RH-S10): the resident worker answers
 * `capabilities` on its control channel without opening a project host, bounded by the channel's liveness bound.
 *
 * @param options - The durability class to probe, and a worker factory for tests.
 * @returns The capability report; a worker that cannot answer reports no sync access handle.
 */
export const probeBrowserAgentHostCapability = async (
  options: BrowserAgentHostCapabilityProbeOptions = {},
): Promise<BrowserAgentHostCapability> => {
  const durability = options.durability ?? 'exclusive-append';
  const staticReport = getBrowserAgentHostCapability(durability);
  const withoutSync = createAgentHostCapabilityReport({ ...staticReport.checks, syncAccessHandle: true }, durability);
  if (!withoutSync.supported) {
    return staticReport;
  }
  const probe = async (): Promise<BrowserAgentHostCapability> => {
    try {
      return await residentAgentWorker(options.createWorker).capabilities(durability);
    } catch {
      return createAgentHostCapabilityReport({ ...staticReport.checks, syncAccessHandle: false }, durability);
    }
  };
  if (options.createWorker !== undefined) {
    return probe();
  }
  const memo = defaultCapabilityProbes.get(durability) ?? probe();
  defaultCapabilityProbes.set(durability, memo);
  return memo;
};

export class AgentHostWorkerError extends Error {
  public readonly code: string;
  /** The refusal's own fields, when the owner answered with some. */
  public readonly details?: Readonly<Record<string, unknown>> | undefined;

  public constructor(code: string, message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = 'AgentHostWorkerError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export type AgentHostClientOptions = {
  readonly openFileSystemBridge: () => FileSystemBridgeConnection;
  readonly openProjectRootBridge: () => FileSystemBridgeConnection;
  readonly computeMode?: 'off' | 'memory' | 'durable' | undefined;
  readonly openComputeStorePort?: (() => MessagePort) | undefined;
  /**
   * A port into the file-manager worker's revision root for this project, which backs the `revisions` tool. The
   * composition passes it only once that project's revision client has opened (RV9-F1); without it the tool is absent.
   */
  readonly openRevisionsPort?: (() => MessagePort | undefined) | undefined;
  /**
   * This end of a placement session brokered into the file-manager worker's revision root (`connectPlacement`, W8
   * TS-S5), asked for at every provide, so a replaced host gets a new session. A provide it answers `undefined` for is
   * refused `REVISIONS_UNAVAILABLE`: no turn runs unplaced (D13).
   */
  readonly openPlacementPort: () => MessagePort | undefined;
  readonly projectStorage: ProjectFileSystemConfig;
  readonly durability: StorageDurabilityClass;
  readonly authority: { readonly projectId: WorkingCopyId; readonly workspaceId: CheckoutId };
  readonly gatewayBaseUrl: string;
  readonly systemPrompt: string;
  readonly systemPromptBlocks: AgentHostAdmissionConfig['systemPromptBlocks'];
  /** Absent while the model catalog is unavailable; see `AgentHostWorkerInitializeRequest.model`. */
  readonly model?: AgentHostModel | undefined;
  readonly runtimeConfig: UiRuntimeConfigInput;
  readonly testingEnabled?: boolean | undefined;
  /** The worker factory, for tests; the document's resident worker otherwise. */
  readonly createWorker?: (() => Worker) | undefined;
  /**
   * The signed-in account the session cookie funds, read at every provide (W11 GI-Q6). By default the session's user,
   * read once per worker (R21); `undefined` when nobody is signed in or the session cannot be read.
   */
  readonly principal?: (() => Promise<string | undefined>) | undefined;
};

/** One read of the session: its user, and whether the auth server answered (a failed read is not kept). */
type SessionRead = Readonly<{ principal: string | undefined; answered: boolean }>;

/**
 * Counts the session changes this document heard: the auth client signing in, signing out or changing the session, and
 * the page shown again (when another tab may have). A worker's session read from an earlier count is read again.
 */
let sessionChanges = 0;
let watchingSignal = false;
let watchingPage = false;

/** Count the session changes from the first read on: the triggers Better Auth's own session refetch listens to. */
const watchSession = (signal: { listen: (listener: () => void) => unknown } | undefined): void => {
  if (!watchingSignal && signal !== undefined) {
    watchingSignal = true;
    signal.listen(() => {
      sessionChanges += 1;
    });
  }
  if (!watchingPage && typeof document !== 'undefined') {
    watchingPage = true;
    const page = document;
    page.addEventListener('visibilitychange', () => {
      if (page.visibilityState === 'visible') {
        sessionChanges += 1;
      }
    });
  }
};

/** The signed-in user, as the auth client reads the session; no user when there is none or it cannot be read. */
const readSession = async (): Promise<SessionRead> => {
  try {
    const { authClient } = await loadCode(async () => {
      const { authClient } = await import('#lib/auth-client.js');
      return { authClient };
    });
    watchSession(authClient.$store.atoms['$sessionSignal']);
    const { data, error } = await authClient.getSession();
    return { principal: data?.user.id, answered: error === null };
  } catch {
    return { principal: undefined, answered: false };
  }
};

/** One read of a chat's durable rows from the reader's own position (SC-R11, SC-R12). */
export type AgentHostReadInput = {
  readonly chatId: ChatId;
  readonly cursor: number;
  /** The key of the row at `cursor - 1`, so an owner can refuse a reader on another history. */
  readonly last?: ReadRequest['last'] | undefined;
  /** Opaque incarnation of the authoritative bytes returned by the preceding batch. */
  readonly sourceGeneration?: ReadRequest['sourceGeneration'] | undefined;
  /** Exact host health observed with the preceding source and position. */
  readonly sourceHealth?: ReadRequest['sourceHealth'] | undefined;
};

/**
 * The transport-agnostic host client. One projection renders a run whether it
 * came from the dedicated browser worker or from a paired daemon's socket.
 *
 * @public
 */
export type AgentHostClient = {
  /** Execute one already-keyed command; the sender owns its id and any re-send decision. */
  hostCommand(command: HostCommand): Promise<CommandAnswer>;
  /** One read of the chat's durable rows; a refusal means the reader resets to cursor 0, never a clamp. */
  read(input: AgentHostReadInput): Promise<ReadAnswer>;
  /** One immutable capture; pages remain provisional until its final validation marker. */
  catchUp(input: CatchUpInput): AsyncIterable<CatchUpFrame>;
  /**
   * Follow one chat's durable rows from `cursor`: one outstanding long-poll read at a time (SC-R14).
   * ponytail: rows are handed over one by one, in the push shape the page projection folds; W9 replaces it.
   *
   * `onEnded` hears the follow stop for any reason but its own unsubscribe, with the error that stopped it when one
   * did: no later row reaches `listener`.
   * `position` is the row's cursor in the log; it restarts at 0 when the follow starts over (SC-R12).
   */
  subscribe(
    input: AgentHostReadInput,
    listener: (chatId: ChatId, event: AgentLogEvent, position?: number) => void,
    onEnded?: (error?: unknown) => void,
    /** The exact read batch or refusal, for a projection that owns the cursor. */
    onAnswer?: (answer: ReadAnswer) => ReadRequest['last'] | void,
  ): () => void;
  /**
   * Read-only, non-durable preview for one chat; it never admits, retries, or settles a run. `onEnded` hears it stop as
   * `subscribe`'s does.
   */
  subscribeLive(
    chatId: ChatId,
    listener: (chatId: ChatId, event: SourceLiveEvent) => void,
    onEnded?: (error?: unknown) => void,
  ): () => void;
  close(): Promise<void>;
};

/** Static + dynamic at minimum; the workspace block rides between them when it has content. */
const hasCacheablePromptBlocks = (blocks: readonly unknown[]): boolean => blocks.length >= 2;

const toWorkerError = (error: unknown, fallbackCode: string): AgentHostWorkerError => {
  if (error instanceof AgentHostWorkerError) {
    return error;
  }
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return new AgentHostWorkerError(
    typeof code === 'string' ? code : fallbackCode,
    error instanceof Error ? error.message : String(error),
  );
};

/** Read through a call, so a check after an `await` is not narrowed by the one before it. */
const isAborted = (signal: AbortSignal): boolean => signal.aborted;

/**
 * Project the page's admission config onto the wire's (drift items 2, 3).
 *
 * `testingEnabled` does not travel: a host's tool registry is its own (the
 * worker takes it at initialization, a daemon from its CLI). `model` does: the
 * wire field is optional so a headless daemon can run on its own default, but a
 * page that has picked a model expects that model.
 */
/** Project the page's explicit Tau admission onto the host command wire. @public */
export const wireAdmissionConfig = (config: AgentHostAdmissionConfig): AgentChannelAdmissionConfig => ({
  systemPrompt: config.systemPrompt,
  // Copied out of their readonly tuples; the wire shape is mutable by construction.
  systemPromptBlocks: [...config.systemPromptBlocks] as AgentChannelAdmissionConfig['systemPromptBlocks'],
  /* The page types any catalog provider; the wire names the gateway's, and the owner refuses the rest as unreadable. */
  model: config.model as AgentChannelAdmissionConfig['model'],
  toolChoice: typeof config.toolChoice === 'string' ? config.toolChoice : [...config.toolChoice],
  allowedTools: [...config.allowedTools],
  ...(config.snapshot === undefined ? {} : { snapshot: config.snapshot }),
  /* Client-authored payloads are deeply `readonly`; the wire shape is deeply
   * mutable. Same values, opposite variance — copied in, asserted once. */
  ...(config.contextPayload === undefined
    ? {}
    : { contextPayload: config.contextPayload as AgentChannelAdmissionConfig['contextPayload'] }),
  ...(config.contextMessages === undefined
    ? {}
    : { contextMessages: [...config.contextMessages] as AgentChannelAdmissionConfig['contextMessages'] }),
});

/**
 * The admission an external-agent turn carries (W4-ACP): the agent selector in
 * `config.agent`, and what the client *composed* (V12) — the CAD system prompt,
 * the skill index and the editor snapshot. Nothing a Tau turn negotiates
 * travels; `toolChoice` is required by the wire and inert here.
 */
/** Project an external agent's explicit selector and context onto the host command wire. @public */
export const externalAdmissionConfig = (
  agent: AgentHostExternalAgent,
  context: AgentHostExternalContext | undefined,
): AgentChannelAdmissionConfig => ({
  agent: { ...agent, ...(agent.config === undefined ? {} : { config: { ...agent.config } }) },
  systemPrompt: context?.systemPrompt ?? '',
  toolChoice: 'auto',
  /* Same values, opposite variance — see {@link wireAdmissionConfig}. */
  ...(context?.contextPayload === undefined
    ? {}
    : { contextPayload: context.contextPayload as AgentChannelAdmissionConfig['contextPayload'] }),
  ...(context?.snapshot === undefined ? {} : { snapshot: context.snapshot }),
});

/**
 * The one agent-host client, over any transport.
 *
 * Nothing here knows whether it is talking to a dedicated worker or to a
 * daemon's socket: keyed commands, pulled reads, and close are properties of
 * the host protocol. The caller owns each gesture's command id and retry.
 *
 * @param transport - The wire to drive.
 * @returns A client whose answers the projection cannot distinguish by origin.
 * @public
 */
export const createAgentHostClient = (transport: AgentHostTransport): AgentHostClient => {
  const streamSubscriptions = new Set<AbortController>();
  let closed = false;
  let transportFailure: AgentHostWorkerError | undefined;

  const offTransportClose = transport.onClose?.((reason) => {
    transportFailure ??= new AgentHostWorkerError(reason.code, reason.message);
  });
  const guarded = async <Value>(operation: () => Promise<Value>, fallbackCode: string): Promise<Value> => {
    if (closed) {
      throw new AgentHostWorkerError('CLIENT_CLOSED', 'Agent host client is closed.');
    }
    if (transportFailure) {
      throw transportFailure;
    }
    try {
      await transport.ready;
      return await operation();
    } catch (error) {
      throw toWorkerError(error, fallbackCode);
    }
  };

  const read = async (input: AgentHostReadInput, signal?: AbortSignal): Promise<ReadAnswer> =>
    guarded(
      async () =>
        transport.read({
          chatId: input.chatId,
          cursor: input.cursor,
          ...(input.last === undefined ? {} : { last: input.last }),
          ...(input.sourceGeneration === undefined ? {} : { sourceGeneration: input.sourceGeneration }),
          ...(input.sourceHealth === undefined ? {} : { sourceHealth: input.sourceHealth }),
          limit: agentWireLimits.batchRows,
          maxBytes: agentWireLimits.batchBytes,
          ...(signal === undefined ? {} : { signal }),
        }),
      'WORKER_PROTOCOL_FAILED',
    );

  /** Run one consumer for as long as its subscription lives; a failure other than the unsubscribe is the client's. */
  const consume = (run: (signal: AbortSignal) => Promise<void>, onEnded?: (error?: unknown) => void): (() => void) => {
    const operation = new AbortController();
    streamSubscriptions.add(operation);
    const drive = async (): Promise<void> => {
      /* What stopped the stream, for its owner: a host whose code cannot load is told apart from a lost connection. */
      let failure: unknown;
      try {
        await transport.ready;
        await run(operation.signal);
      } catch (error) {
        failure = error;
        if (!operation.signal.aborted && !(error instanceof AgentHostWorkerError && error.code === 'LEADERSHIP_LOST')) {
          transportFailure ??= toWorkerError(error, 'WORKER_STREAM_FAILED');
        }
      } finally {
        streamSubscriptions.delete(operation);
        if (!operation.signal.aborted) {
          onEnded?.(failure);
        }
      }
    };
    void drive();
    return () => {
      operation.abort();
    };
  };

  const follow: AgentHostClient['subscribe'] = (...parameters) => {
    const [
      { chatId, cursor: from, last: initialLast, sourceGeneration: initialGeneration, sourceHealth: initialHealth },
      listener,
      onEnded,
      onAnswer,
    ] = parameters;
    return consume(async (signal) => {
      let cursor = from;
      let last = initialLast;
      let sourceGeneration = initialGeneration;
      let sourceHealth = initialHealth;
      while (!signal.aborted) {
        // oxlint-disable-next-line no-await-in-loop -- one outstanding long-poll read per chat (SC-R14).
        const answer = await read({ chatId, cursor, last, sourceGeneration, sourceHealth }, signal);
        if (isAborted(signal)) {
          return;
        }
        const projectedLast = onAnswer?.(answer);
        if (answer.status === 'refused') {
          if (answer.reason === 'cursor-ahead' || answer.reason === 'identity-mismatch') {
            // SC-R12: never a clamp; the reader starts over, and the projection drops rows it already holds.
            cursor = 0;
            last = undefined;
            sourceGeneration = undefined;
            sourceHealth = undefined;
            continue;
          }
          throw new AgentHostWorkerError(
            answer.reason === 'owner-fenced' ? 'LEADERSHIP_LOST' : 'COMMAND_UNREADABLE',
            `The agent host refused to read chat ${chatId} (${answer.reason}).`,
          );
        }
        // SC-R13: a batch that does not start at this reader's cursor is read again.
        if (answer.cursor !== cursor) {
          continue;
        }
        for (const [index, event] of answer.events.entries()) {
          // ponytail: rows cross the wire unparsed; W9's projection reads them through the ledger's tolerant reader.
          listener(chatId, event as AgentLogEvent, cursor + index);
        }
        cursor = answer.nextCursor;
        last = projectedLast ?? last;
        sourceGeneration = answer.sourceGeneration;
        sourceHealth = answer.sourceHealth;
      }
    }, onEnded);
  };

  const disposeSubscriptions = (): void => {
    for (const subscription of streamSubscriptions) {
      subscription.abort();
    }
    streamSubscriptions.clear();
    offTransportClose?.();
  };

  return {
    hostCommand: async (command) => guarded(async () => transport.execute(command), 'WORKER_PROTOCOL_FAILED'),
    read: async (input) => read(input),
    catchUp: async function* catchUp(input) {
      const operation = new AbortController();
      const signal = input.signal === undefined ? operation.signal : AbortSignal.any([operation.signal, input.signal]);
      streamSubscriptions.add(operation);
      const release = (): void => {
        streamSubscriptions.delete(operation);
      };
      signal.addEventListener('abort', release, { once: true });
      try {
        await guarded(async () => transport.ready, 'WORKER_PROTOCOL_FAILED');
        signal.throwIfAborted();
        for await (const frame of transport.catchUp({ ...input, signal })) {
          signal.throwIfAborted();
          yield frame;
        }
      } catch (error) {
        if (!signal.aborted) {
          throw toWorkerError(error, 'WORKER_STREAM_FAILED');
        }
      } finally {
        signal.removeEventListener('abort', release);
        release();
      }
    },
    subscribe: follow,
    subscribeLive: (chatId, listener, onEnded) =>
      consume(async (signal) => {
        for await (const event of transport.liveEvents(chatId, signal)) {
          listener(chatId, event);
        }
      }, onEnded),
    async close() {
      if (closed) {
        return;
      }
      closed = true;
      /* Closing a client only detaches it (D17): the host keeps running what it started. */
      disposeSubscriptions();
      transport.close();
    },
  };
};

/** One worker incarnation and its control channel, with the project hosts provided to it. */
type Incarnation = {
  readonly worker: Worker;
  readonly channel: Channel<AgentHostWorkerProtocol>;
  readonly ready: Promise<void>;
  /** The host incarnation each project has in this worker; one provide at a time, which concurrent connects share. */
  readonly provided: Map<WorkingCopyId, Promise<ProjectHostId>>;
  /** Each host incarnation's current bridges, disposed when that host is replaced, released or rebridged, or the worker dies. */
  readonly bridges: Map<string, () => void>;
  /**
   * Host incarnations released or replaced and still draining their runs (T3), by `hostId`: they keep their bridges,
   * and take fresh ones on a rebridge, until their release answers.
   */
  readonly retiring: Map<ProjectHostId, Readonly<{ projectId: WorkingCopyId; options: AgentHostClientOptions }>>;
  /** This worker's session read, shared by its provides until the session changes (R21). */
  session?: Readonly<{ changes: number; read: Promise<SessionRead> }> | undefined;
  dead: boolean;
  /** The worker's code failed to load (FP10): this realm can never load it, so the next use starts a new worker. */
  codeLoadFailure?: unknown;
};

/** What a project's clients last gave for it (how to open its bridges, and its defaults), and how many are open. */
type ProjectRegistration = { options: AgentHostClientOptions; clients: number };

/** When the page showed a live run's model text, on the page's clock (T10). @public */
export type BrowserRunPresentation = Readonly<{
  projectId: WorkingCopyId;
  chatId: ChatId;
  runId: StoredRunId;
  at: number;
}>;

/** The account's rating of one run, on the page's clock (T12). @public */
export type BrowserRunRating = Readonly<{
  projectId: WorkingCopyId;
  chatId: ChatId;
  runId: StoredRunId;
  value: 'positive' | 'negative';
  at: number;
}>;

/** A browser host's answer to a rating (chat reconnect D11). @public */
export type BrowserRatingAnswer = 'held' | 'pending';

/** The document's resident agent-host worker (RH-S8), as the page drives it. @internal */
export type ResidentAgentWorker = Readonly<{
  /**
   * Open one stream on the project's host, providing the host first when this worker has none. `closed` reports that
   * the client asking has closed, which ends its attempts (W6.r1 round 3).
   */
  connect: (projectId: WorkingCopyId, closed?: () => boolean) => Promise<MessagePort>;
  capabilities: (durability: StorageDurabilityClass) => Promise<BrowserAgentHostCapability>;
  /** Inspect an already-open project's leadership actor, without booting a worker or taking a lock. */
  stoppability: (
    projectId: WorkingCopyId,
    chatId: ChatId,
  ) => Promise<'stoppable' | 'other-build' | 'background-window'>;
  /** Tell an already-open project's host that the page showed a live run's model text at `at`; never boots a worker. */
  presented: (presentation: BrowserRunPresentation) => Promise<void>;
  /**
   * Tell an already-open project's host that the account rated a run; never boots a worker. Answers `held` once the
   * host settled it, and `pending` when no host of the project is open or the host could not settle it (D11).
   */
  rated: (rating: BrowserRunRating) => Promise<BrowserRatingAnswer>;
  /** Hear each time a project's host opens in this worker, so what waited for one is delivered (D11). */
  onHostOpened: (listener: (opened: Pick<BrowserRunRating, 'projectId'>) => void) => () => void;
  /** Tell a running worker that a composer took focus, so its hosts refresh the deployment answer (C7); never boots one. */
  composerFocused: () => Promise<void>;
  /** Start the worker and wait for its `init`, with no project host (WP-12 step 3); a running one is left as it is. */
  prewarm: () => Promise<void>;
  /**
   * Count one client of a project and remember its latest bridges and defaults. The returned release, called once,
   * sends `release` for the project's host when it was the last client (T3, RH-R4).
   */
  acquire: (options: AgentHostClientOptions) => () => void;
  /** Swap fresh bridges into every open project host, as after a file-manager restart; no host closes (RV1-F1). */
  reprovide: () => Promise<void>;
  recover: (projectId: WorkingCopyId) => Promise<void>;
}>;

/**
 * The page's side of the resident worker: one worker per document, replaced when W4's liveness bound expires on its
 * control channel or it closes with a code (RH-R14). A Worker `error` event is logged only (D-088). The replacement
 * is started on the next use, re-sent `init`, and given every project host again as its clients redial; each client's
 * outbox re-sends its unanswered commands by key.
 *
 * @param createWorker - Creates the worker.
 * @returns The page-side handle.
 */
const createResidentAgentWorker = (createWorker: () => Worker): ResidentAgentWorker => {
  const tabId = generateAgentPageId();
  /* By route key (`authority.projectId`): one registration and one provided host per working copy (audit row 22). */
  const projects = new Map<string, ProjectRegistration>();
  let current: Incarnation | undefined;
  /** The agent host's last code load failure, kept for a use after the page took the worker's failures over (FP10). */
  let lastCodeLoadFailure: unknown;
  const recovering = new Map<string, Promise<void>>();
  /* Each provide's host id once the provide is sent, by the provide's own promise (STO-25 SP6). */
  const postedHostIds = new WeakMap<Promise<ProjectHostId>, Promise<PostedHost>>();
  const recoveryWanted = new Set<string>();
  /* Consecutive retirements for missed keepalives; each one doubles the next worker's bound (D-UI-23). */
  let unresponsiveRetirements = 0;
  /* Who hears a project's host open (D11). */
  const hostOpened = new Topic<Pick<BrowserRunRating, 'projectId'>>({ name: 'agent-host-opened' });

  const retire = (live: Incarnation, reason: string): void => {
    if (live.dead) {
      return;
    }
    live.dead = true;
    if (current === live) {
      current = undefined;
    }
    console.warn('[agent-host] the resident worker is gone; the next use starts another', reason);
    /* Terminate before starting another, and dispose every bridge the old one held (RH-R14). */
    live.channel.close();
    live.worker.terminate();
    for (const dispose of live.bridges.values()) {
      dispose();
    }
    live.bridges.clear();
  };

  const boot = (): Incarnation => {
    const worker = createWorker();
    const { port1, port2 } = new MessageChannel();
    const sessionId = generateAgentHostSessionId();
    worker.postMessage(parseAgentHostWorkerConnect({ type: 'agent-host/connect', sessionId, port: port1 }), [port1]);
    const bootedAt = Date.now();
    const channel = connectAgentWorkerChannel<AgentHostWorkerProtocol>(port2, {
      sessionKey: sessionId,
      protocolSchemas: agentHostWorkerProtocolSchemas,
      label: 'agent-host-main',
      livenessTimeout: workerLivenessTimeout * 2 ** Math.min(unresponsiveRetirements, maxLivenessDoublings),
    });
    worker.addEventListener('error', (event: Event) => {
      const thrown: unknown = (event as Partial<ErrorEvent>).error;
      const { message } = event as Partial<ErrorEvent>;
      /* Its script failed to load (a bare `error` event, with neither message nor error), or `loadCode` inside it
       * reported a failed import (FP10): the worker can never load that code again, so it is retired now and the next
       * use starts a new one. An uncaught error in a running worker is only logged (D-088). */
      const isBare = thrown === undefined && (message === undefined || message === '');
      if (isBare || isWorkerCodeLoadFailure(thrown)) {
        live.codeLoadFailure ??=
          thrown ?? new AgentHostWorkerError('WORKER_LOAD_FAILED', 'The agent host worker did not load.');
        lastCodeLoadFailure = live.codeLoadFailure;
        retire(live, 'WORKER_LOAD_FAILED');
        return;
      }
      console.error('[agent-host] resident worker error', message);
    });
    const live: Incarnation = {
      worker,
      channel,
      ready: (async (): Promise<void> => {
        await channel.call('init', { tabId });
      })(),
      provided: new Map(),
      bridges: new Map(),
      retiring: new Map(),
      dead: false,
    };
    /* Runtime telemetry (FR-14): the host's and the GeoSpec runner's entries, recorded by this page's one reporter. */
    channel.onNotify('telemetry', ({ entry }) => {
      /* HA4: a refused claim is a chat-read report, not a runtime entry. */
      if (!reportForwardedClaimRefusal(entry)) {
        pageTelemetry()?.recordForwarded(entry);
      }
    });
    /* `arrange_workbench` set leaves in a view: the device's exceptions live in this page's storage (BD7). */
    channel.onNotify('viewFieldsSet', (set) => {
      markDeviceViewFieldsSet(set);
    });
    channel.onNotify('rebridgeRequested', ({ projectId, hostId }) => {
      if (current !== live || live.dead) {
        return;
      }
      recoveryWanted.add(projectId);
      // async-iife: bootstrap -- worker notifications have no caller; recovery is tracked by rebridgeIn.
      void (async () => {
        try {
          await recoverProject(live, { projectId, hostId });
        } catch (error) {
          recordChannelDiagnostic({
            event: 'placement.recovery-failed',
            tabId,
            workerId: sessionId,
            projectId,
            hostId,
          });
          console.warn('[agent-host] Project connection recovery failed', { projectId, hostId, error });
        }
      })();
    });
    recordChannelDiagnostic({ event: 'worker.opened', tabId, workerId: sessionId });
    channel.onClose((info) => {
      recordChannelDiagnostic({ event: 'worker.closed', tabId, workerId: sessionId, ...info });
      if (info.code === 'PEER_UNRESPONSIVE') {
        unresponsiveRetirements = Date.now() - bootedAt > livenessStrikeWindow ? 1 : unresponsiveRetirements + 1;
      }
      retire(live, info.code);
    });
    if (typeof document !== 'undefined') {
      const report = (): void => {
        recordChannelDiagnostic({
          event: 'page.visibility',
          tabId,
          workerId: sessionId,
          visible: document.visibilityState === 'visible',
        });
        if (!live.dead) {
          // async-iife: bootstrap -- a visibility report is best effort; a dead worker is retired by its channel.
          void (async (): Promise<void> => {
            try {
              await channel.call('visibility', { visible: document.visibilityState === 'visible' });
            } catch {
              /* The worker is going; its replacement is told on boot. */
            }
          })();
        }
      };
      const hidden = (): void => {
        recordChannelDiagnostic({ event: 'page.hidden', tabId, workerId: sessionId });
      };
      const shown = (): void => {
        recordChannelDiagnostic({ event: 'page.shown', tabId, workerId: sessionId });
      };
      if ('window' in globalThis) {
        globalThis.addEventListener('pagehide', hidden);
        globalThis.addEventListener('pageshow', shown);
      }
      document.addEventListener('visibilitychange', report);
      channel.onClose(() => {
        document.removeEventListener('visibilitychange', report);
        if ('window' in globalThis) {
          globalThis.removeEventListener('pagehide', hidden);
          globalThis.removeEventListener('pageshow', shown);
        }
      });
      report();
    }
    return live;
  };

  const incarnation = async (): Promise<Incarnation> => {
    /* FP10: once the page's recovery has the agent host's code failures, no later use starts another worker past the
     * bound; the card offers Reload. */
    if (current === undefined && lastCodeLoadFailure !== undefined && !workerReplacement(agentHostWorkerName).replace) {
      throw new AgentHostWorkerError(
        'WORKER_LOAD_FAILED',
        lastCodeLoadFailure instanceof Error ? lastCodeLoadFailure.message : 'The agent host worker did not load.',
      );
    }
    current ??= boot();
    const live = current;
    try {
      await live.ready;
    } catch (error) {
      retire(live, 'init failed');
      throw toWorkerError(error, 'WORKER_PROTOCOL_FAILED');
    }
    return live;
  };

  const registrationOf = (projectId: WorkingCopyId): AgentHostClientOptions => {
    const registration = projects.get(projectId);
    if (registration === undefined) {
      throw new AgentHostWorkerError('PROJECT_HOST_UNAVAILABLE', `No client registered project ${projectId}.`);
    }
    return registration.options;
  };

  /** Open the bridges one host incarnation is given: both filesystems, and the compute store when durable. */
  const openBridges = (options: AgentHostClientOptions, renewPlacement = true) => {
    const computeMode = options.computeMode ?? 'memory';
    const bridge = options.openFileSystemBridge();
    let projectRootBridge: FileSystemBridgeConnection;
    try {
      projectRootBridge = options.openProjectRootBridge();
    } catch (error) {
      bridge.dispose();
      throw error;
    }
    const dispose = (): void => {
      bridge.dispose();
      projectRootBridge.dispose();
    };
    let computeStorePort: MessagePort | undefined;
    let placementPort: MessagePort | undefined;
    let revisionsPort: MessagePort | undefined;
    try {
      computeStorePort = computeMode === 'durable' ? options.openComputeStorePort?.() : undefined;
      revisionsPort = options.openRevisionsPort?.();
      placementPort = renewPlacement ? options.openPlacementPort() : undefined;
      if (renewPlacement && placementPort === undefined) {
        throw Object.assign(new Error('The project revision root is not open.'), { code: 'REVISIONS_UNAVAILABLE' });
      }
    } catch (error) {
      dispose();
      computeStorePort?.close();
      placementPort?.close();
      revisionsPort?.close();
      throw error;
    }
    if (computeMode === 'durable' && !computeStorePort) {
      dispose();
      placementPort?.close();
      revisionsPort?.close();
      throw new AgentHostWorkerError(
        'COMPUTE_AUTHORITY_UNAVAILABLE',
        'Durable compute requires the project authority.',
      );
    }
    return {
      computeMode,
      fileSystemPort: bridge.port,
      projectRootPort: projectRootBridge.port,
      computeStorePort,
      placementPort,
      revisionsPort,
      transferables: [
        bridge.port,
        projectRootBridge.port,
        ...(computeStorePort ? [computeStorePort] : []),
        ...(placementPort ? [placementPort] : []),
        ...(revisionsPort ? [revisionsPort] : []),
      ],
      dispose,
    };
  };

  /**
   * The session's user for a provide in `live`: one read per worker, which every provide in it shares, read again once
   * the session changed (R21). A read the auth server did not answer is not kept, so the next provide reads again.
   */
  const sessionPrincipalIn = async (live: Incarnation): Promise<SessionRead> => {
    const cached = live.session;
    if (cached?.changes === sessionChanges) {
      return cached.read;
    }
    const session = { changes: sessionChanges, read: readSession() };
    live.session = session;
    const read = await session.read;
    if (!read.answered && live.session === session) {
      live.session = undefined;
    }
    return read;
  };

  /** Give the live worker a new host incarnation for the project, with fresh bridges (RH-R4). */
  const provideTo = async (
    live: Incarnation,
    projectId: WorkingCopyId,
    /** Told the host id once the provide is on the wire, ahead of its answer. */
    onPosted: (hostId: ProjectHostId) => void,
  ): Promise<ProjectHostId> => {
    const options = registrationOf(projectId);
    const { principal, answered } =
      options.principal === undefined
        ? await sessionPrincipalIn(live)
        : { principal: await options.principal(), answered: true };
    const {
      computeMode,
      fileSystemPort,
      projectRootPort,
      computeStorePort,
      placementPort,
      revisionsPort,
      transferables,
      dispose,
    } = openBridges(options);
    if (placementPort === undefined) {
      throw new Error('Placement bridge was not opened.');
    }
    const hostId = generateProjectHostId();
    live.bridges.set(hostId, dispose);
    try {
      const answering = live.channel.call('provide', {
        value: {
          projectId,
          hostId,
          fileSystemPort,
          projectRootPort,
          computeMode,
          computeStorePort,
          revisionsPort,
          placementPort,
          projectStorage: options.projectStorage,
          authority: options.authority,
          machinesEnabled: isFeatureEnabled('machines'),
          gatewayBaseUrl: options.gatewayBaseUrl,
          systemPrompt: options.systemPrompt,
          systemPromptBlocks: options.systemPromptBlocks,
          model: options.model,
          runtimeConfig: options.runtimeConfig,
          testingEnabled: options.testingEnabled,
          ...(principal === undefined ? {} : { principal }),
          /* No principal from an unanswered read is not "signed out": the host leaves a rating pending (D11). */
          ...(answered ? {} : ({ sessionUnread: true } as const)),
          release: readBuildRelease(),
          ...telemetryContextOf(pageTelemetry()?.workerContext()),
        },
        transferables,
      });
      /* The provide is sent (or queued to send) in call order. The worker serves a project's control calls in the order
       * they were sent, so a connect sent from here on is answered after this provide settles: from the host it
       * opened, or `needs` when it failed, and the connect then reports this provide's error (STO-25 SP6). */
      onPosted(hostId);
      const answer = await answering;
      /* The replaced incarnation drains its runs on its own bridges (T3); only its bridges go, once it has closed, so a
       * late close never takes the new host's (I31, RH-A26). */
      if (answer.replaced !== undefined) {
        void retireIn(live, { projectId, hostId: answer.replaced }, options);
      }
      return hostId;
    } catch (error) {
      live.bridges.delete(hostId);
      dispose();
      revisionsPort?.close();
      placementPort.close();
      throw toWorkerError(error, 'WORKER_PROTOCOL_FAILED');
    }
  };

  /**
   * The project's host in this worker: the provide in flight or done, or a new one. A failed provide is forgotten.
   * Not `async`: the promise returned is the provide's own, which keys its posted host id.
   */
  // oxlint-disable-next-line typescript/promise-function-async -- the returned promise is the provide's own, its key.
  const openingIn = (live: Incarnation, projectId: WorkingCopyId): Promise<ProjectHostId> => {
    const existing = live.provided.get(projectId);
    if (existing !== undefined) {
      return existing;
    }
    /* The host id once the provide is sent; `undefined` when the provide failed before it was, and its error speaks. */
    const posted = Promise.withResolvers<PostedHost>();
    const opening = provideTo(live, projectId, posted.resolve);
    postedHostIds.set(opening, posted.promise);
    live.provided.set(projectId, opening);
    // async-iife: bootstrap -- forget a provide that failed, so the next use provides again; its caller sees the error.
    void (async (): Promise<void> => {
      try {
        await opening;
        hostOpened.emit({ projectId });
      } catch {
        posted.resolve(undefined);
        if (live.provided.get(projectId) === opening) {
          live.provided.delete(projectId);
        }
      }
    })();
    return opening;
  };

  /**
   * Release one host incarnation in the live worker, which answers once the host drained its runs and closed (T3);
   * only then do its bridges go. Until then it is rebridged with the rest (W6.r1 round 3).
   */
  const retireIn = async (
    live: Incarnation,
    { projectId, hostId }: Readonly<{ projectId: WorkingCopyId; hostId: ProjectHostId }>,
    options: AgentHostClientOptions,
  ): Promise<void> => {
    live.retiring.set(hostId, { projectId, options });
    try {
      await live.channel.call('release', { projectId, hostId });
    } catch {
      /* The worker is gone and was retired with every bridge. */
    }
    live.retiring.delete(hostId);
    live.bridges.get(hostId)?.();
    live.bridges.delete(hostId);
  };

  /**
   * Swap fresh bridges into the host the project has now (RV1-F1). The worker answers `needs` for a host that is gone,
   * and those bridges are disposed; a swapped host's previous bridges go only once the worker holds the new ones.
   */
  const rebridgeIn = async (
    live: Incarnation,
    target: Readonly<{ projectId: WorkingCopyId; hostId: ProjectHostId; onlyIfNeeded?: boolean }>,
    options: AgentHostClientOptions,
  ): Promise<void> => {
    const { projectId, hostId } = target;
    const existing = recovering.get(hostId);
    if (existing !== undefined) {
      return existing;
    }
    const perform = async (): Promise<void> => {
      if (target.onlyIfNeeded) {
        const status = await live.channel.call('status', { projectId });
        if (status.hostId !== hostId || status.needsRebridge !== true) {
          return;
        }
      }
      if (live.dead) {
        return;
      }
      const active = live.provided.get(projectId);
      const renewPlacement = active === undefined ? live.retiring.has(hostId) : (await active) === hostId;
      // A pending provide may have been released while we waited; it must not fence its successor.
      if (live.provided.get(projectId) !== active) {
        return;
      }
      const bridges = openBridges(options, renewPlacement);
      const {
        fileSystemPort,
        projectRootPort,
        computeStorePort,
        placementPort,
        revisionsPort,
        transferables,
        dispose,
      } = bridges;
      try {
        const answer = await live.channel.call('rebridge', {
          value: { projectId, hostId, fileSystemPort, projectRootPort, computeStorePort, placementPort, revisionsPort },
          transferables,
        });
        if (answer.status === 'rebridged') {
          const previous = live.bridges.get(hostId);
          live.bridges.set(hostId, dispose);
          previous?.();
          recoveryWanted.delete(projectId);
          return;
        }
      } catch (error) {
        dispose();
        computeStorePort?.close();
        placementPort?.close();
        revisionsPort?.close();
        throw toWorkerError(error, 'WORKER_PROTOCOL_FAILED');
      }
      dispose();
    };
    const pending = perform();
    recovering.set(hostId, pending);
    try {
      await pending;
    } finally {
      if (recovering.get(hostId) === pending) {
        recovering.delete(hostId);
      }
    }
  };

  const recoverProject = async (
    live: Incarnation,
    { projectId, hostId }: Readonly<{ projectId: WorkingCopyId; hostId: ProjectHostId }>,
  ): Promise<void> => {
    const opening = live.provided.get(projectId);
    if (live.dead) {
      return;
    }
    if (opening === undefined) {
      const retiring = live.retiring.get(hostId);
      if (retiring !== undefined) {
        await rebridgeIn(live, { projectId, hostId }, retiring.options);
      }
      return;
    }
    if ((await opening) !== hostId || !projects.has(projectId)) {
      return;
    }
    await rebridgeIn(live, { projectId, hostId, onlyIfNeeded: true }, registrationOf(projectId));
  };

  /** Release the project's host in the live worker, by incarnation, then dispose that host's bridges (T3, I31). */
  const releaseHost = async (projectId: WorkingCopyId, options: AgentHostClientOptions): Promise<void> => {
    const live = current;
    const opening = live?.provided.get(projectId);
    if (live === undefined || opening === undefined) {
      return;
    }
    /* Forgotten first: a client that comes next provides a new incarnation instead of connecting to this one. */
    live.provided.delete(projectId);
    let hostId: ProjectHostId;
    try {
      hostId = await opening;
    } catch {
      /* The provide failed and disposed its bridges. */
      return;
    }
    await retireIn(live, { projectId, hostId }, options);
  };

  /**
   * One attempt to open a stream on the project's host in this worker: the port, or `undefined` when the worker
   * answered `needs` (the host it named is gone) and the caller should provide again.
   */
  const connectIn = async (live: Incarnation, projectId: WorkingCopyId): Promise<MessagePort | undefined> => {
    const opening = openingIn(live, projectId);
    /* Connect as soon as the provide is sent, not once it answered: the worker answers the connect only after that
     * provide settled, from the host it opened, so the page waits one round trip instead of two (STO-25 SP6). */
    const hostId = (await postedHostIds.get(opening)) ?? (await opening);
    const { port1, port2 } = new MessageChannel();
    const answer = await live.channel
      .call('connect', { value: { projectId, hostId, port: port1 }, transferables: [port1] })
      .catch(async (error: unknown) => {
        port2.close();
        /* A provide that failed is what this connect met: its error wins. */
        await opening;
        throw toWorkerError(error, 'WORKER_PROTOCOL_FAILED');
      });
    if (answer.status !== 'connected') {
      port2.close();
    }
    /* The provide answered before this connect did; a failed one is this connect's failure, as it always was. */
    try {
      await opening;
    } catch (error) {
      port2.close();
      throw error;
    }
    if (answer.status === 'connected') {
      return port2;
    }
    /* Forget only the incarnation this `needs` named: a newer one another client provided meanwhile stays. */
    if (live.provided.get(projectId) === opening) {
      live.provided.delete(projectId);
    }
    return undefined;
  };

  return {
    acquire: (options) => {
      const { projectId } = options.authority;
      const registration = projects.get(projectId);
      if (registration === undefined) {
        projects.set(projectId, { options, clients: 1 });
      } else {
        registration.options = options;
        registration.clients += 1;
      }
      let released = false;
      return () => {
        const open = projects.get(projectId);
        if (released || open === undefined) {
          return;
        }
        released = true;
        open.clients -= 1;
        if (open.clients > 0) {
          return;
        }
        projects.delete(projectId);
        /* A client's close never waits on the worker; `releaseHost` settles on its own. */
        void releaseHost(projectId, open.options);
      };
    },
    connect: async (projectId, closed = () => false) => {
      for (let attempt = 0, replacements = 0; ; attempt += 1) {
        /* A closed client provides nothing more: its late provide would replace the host another client runs on. */
        if (closed()) {
          throw new AgentHostWorkerError('PROJECT_HOST_UNAVAILABLE', `The client of project ${projectId} closed.`);
        }
        // oxlint-disable-next-line no-await-in-loop -- a worker that lost the host is given it again.
        const live = await incarnation();
        try {
          // oxlint-disable-next-line no-await-in-loop -- see above.
          const port = await connectIn(live, projectId);
          if (port !== undefined) {
            return port;
          }
        } catch (error) {
          /* FP10: the worker's code failed to load. A new worker is a new realm, so it is replaced, within the page's
           * bound and backoff; past them the page's own recovery has it, and the error, with its code, is the card's. */
          if (live.codeLoadFailure === undefined && !isWorkerCodeLoadFailure(error)) {
            throw error;
          }
          live.codeLoadFailure ??= error;
          lastCodeLoadFailure = live.codeLoadFailure;
          retire(live, 'WORKER_LOAD_FAILED');
          const replacement = workerReplacement(agentHostWorkerName);
          replacements += 1;
          if (!replacement.replace || replacements >= workerReplacementBound) {
            /* The worker's own report names the module that failed; the error this connect met may only be the
             * channel the retired worker closed. */
            const failure = live.codeLoadFailure instanceof Error ? live.codeLoadFailure : error;
            throw new AgentHostWorkerError(
              'WORKER_LOAD_FAILED',
              failure instanceof Error ? failure.message : 'The agent host worker did not load.',
            );
          }
          if (replacement.replacementDelay > 0) {
            // oxlint-disable-next-line no-await-in-loop -- the backoff before the next worker.
            await new Promise((resolve) => {
              setTimeout(resolve, replacement.replacementDelay);
            });
          }
          continue;
        }
        if (attempt > 0) {
          throw new AgentHostWorkerError(
            'PROJECT_HOST_UNAVAILABLE',
            `The agent host could not open project ${projectId}.`,
          );
        }
      }
    },
    capabilities: async (durability) => {
      const live = await incarnation();
      return live.channel.call('capabilities', { durability });
    },
    stoppability: async (projectId, chatId) => {
      const live = current;
      if (live === undefined || live.dead) {
        return 'background-window';
      }
      await live.ready;
      return live.channel.call('runStoppability', { projectId, chatId });
    },
    presented: async (presentation) => {
      const live = current;
      if (live === undefined || live.dead) {
        return;
      }
      await live.ready;
      await live.channel.call('runPresented', presentation);
    },
    rated: async (rating) => {
      const live = current;
      const opening = live?.provided.get(rating.projectId);
      if (live === undefined || live.dead || opening === undefined) {
        return 'pending';
      }
      await live.ready;
      await opening;
      return (await live.channel.call('runRated', rating)) === 'held' ? 'held' : 'pending';
    },
    onHostOpened: (listener) => hostOpened.subscribe(listener),
    composerFocused: async () => {
      const live = current;
      if (live === undefined || live.dead) {
        return;
      }
      await live.ready;
      await live.channel.call('composerFocus', {});
    },
    prewarm: async () => {
      await incarnation();
    },
    recover: async (projectId) => {
      const live = current;
      const opening = live?.provided.get(projectId);
      if (!recoveryWanted.has(projectId) || live === undefined || opening === undefined || live.dead) {
        return;
      }
      await recoverProject(live, { projectId, hostId: await opening });
    },
    reprovide: async () => {
      const live = current;
      if (live === undefined || live.dead) {
        return;
      }
      await Promise.allSettled([
        ...[...live.provided].map(async ([projectId, opening]) =>
          rebridgeIn(live, { projectId, hostId: await opening }, registrationOf(projectId)),
        ),
        ...[...live.retiring].map(async ([hostId, { projectId, options }]) =>
          rebridgeIn(live, { projectId, hostId }, options),
        ),
      ]);
    },
  };
};

const residents = new WeakMap<() => Worker, ResidentAgentWorker>();

/**
 * The document's resident agent-host worker, started on first use (RH-S8).
 *
 * @param createWorker - The worker factory; tests pass their own and get their own resident.
 * @returns The resident worker for that factory.
 * @internal
 */
export const residentAgentWorker = (createWorker: () => Worker = createBrowserAgentWorker): ResidentAgentWorker => {
  const existing = residents.get(createWorker);
  if (existing !== undefined) {
    return existing;
  }
  const created = createResidentAgentWorker(createWorker);
  residents.set(createWorker, created);
  return created;
};

/**
 * Swap fresh bridges into every project host of the document's resident worker, after the file manager reconnects
 * (RV1-F1): a host whose bridges died with the old file-manager worker carries on over the new ones, runs included.
 *
 * @returns Once every open project host was answered.
 */
export const reprovideAgentHostProjects = async (): Promise<void> => residentAgentWorker().reprovide();

/** Inspect an existing browser host's chat leadership for a truthful pre-close prompt. @public */
export const readBrowserRunStoppability = async (
  projectId: WorkingCopyId,
  chatId: ChatId,
): Promise<'stoppable' | 'other-build' | 'background-window'> => residentAgentWorker().stoppability(projectId, chatId);

/**
 * Tell a browser project's host that the page showed a live run's model text (T10). Best effort: a closed host or a
 * failed call loses only this one time, never the run's other facts.
 *
 * @public
 */
export const noteBrowserRunPresented = async (presentation: BrowserRunPresentation): Promise<void> =>
  residentAgentWorker().presented(presentation);

/**
 * Tell a browser project's host that the account rated a run (T12). The host reports it at once under the feedback
 * grant and answers `held` once settled; `pending` when no host of the project is open or it could not settle it, so
 * the page delivers the rating again when the project's host next opens (chat reconnect D11).
 *
 * @public
 */
export const noteBrowserRunRated = async (rating: BrowserRunRating): Promise<BrowserRatingAnswer> =>
  residentAgentWorker().rated(rating);

/**
 * Hear each time a browser project's host opens in the document's resident worker; never boots a worker.
 *
 * @param listener - Called with the project whose host opened.
 * @returns The unsubscribe.
 * @public
 */
export const onBrowserAgentHostOpened = (
  listener: (opened: Pick<BrowserRunRating, 'projectId'>) => void,
): (() => void) => residentAgentWorker().onHostOpened(listener);

/**
 * Tell the document's agent-host worker, when one is running, that a composer took focus: a send may follow, so each
 * open project host refreshes its deployment answer now rather than at admission (C7). Best effort; never boots a
 * worker and never rejects.
 *
 * @public
 */
export const noteBrowserComposerFocused = async (): Promise<void> => {
  try {
    await residentAgentWorker().composerFocused();
  } catch {
    /* A closing worker loses only this hint; admission still refreshes an expired answer. */
  }
};

/**
 * Start the document's agent-host worker ahead of a new project's first turn (WP-12 step 3): its script loads and its
 * `init` answers while the project is created and its route opens, so the first `connect` finds it running. Best
 * effort and idempotent; never rejects. A worker whose code fails to load is retired as on any use, and the turn's own
 * `connect` reports it.
 *
 * @public
 */
export const prewarmBrowserAgentHost = async (): Promise<void> => {
  try {
    await residentAgentWorker().prewarm();
  } catch {
    /* The first real use starts or reports the worker. */
  }
};

/**
 * Keep a browser project's existing host provided while its route is live. Short-lived command and observer clients
 * still close independently; the returned release ends the host only after the project session closes.
 *
 * @param options - The first real browser-host options for this project.
 * @returns An idempotent release of the project binding's host reference.
 */
export const retainBrowserAgentHostProject = (options: AgentHostClientOptions): (() => void) =>
  residentAgentWorker(options.createWorker).acquire(options);

/**
 * The resident-worker transport: one stream on the project's host per client, over the agent channel client, whose
 * outbox re-sends unanswered commands by key after a redial (SC-R6, SC-R7).
 *
 * @param options - Everything the worker needs to open this project's host.
 * @returns A transport over one stream of the resident worker.
 */
const createAgentHostWorkerTransport = (options: AgentHostClientOptions): AgentHostTransport => {
  const capability = createAgentHostCapabilityReport(
    { ...getBrowserAgentHostCapability(options.durability).checks, syncAccessHandle: true },
    options.durability,
  );
  if (!capability.supported) {
    throw new AgentHostWorkerError(capability.reason, `Browser agent host is unavailable: ${capability.reason}`);
  }
  if (options.model !== undefined && !isBrowserAgentHostProviderKind(options.model.providerKind)) {
    throw new AgentHostWorkerError(
      'MODEL_PROVIDER_UNSUPPORTED',
      `Browser host does not speak the ${options.model.providerKind} provider wire.`,
    );
  }
  if (!hasCacheablePromptBlocks(options.systemPromptBlocks)) {
    throw new AgentHostWorkerError(
      'PROMPT_BLOCKS_REQUIRED',
      'Browser host requires at least the static and dynamic system prompt blocks.',
    );
  }
  const resident = residentAgentWorker(options.createWorker);
  const release = resident.acquire(options);
  const { projectId } = options.authority;
  let closed = false;
  const client = createAgentChannelClient({
    connect: async () => resident.connect(projectId, () => closed),
    livenessTimeout: workerLivenessTimeout,
    sessionKey: `agent-host:${projectId}`,
  });
  const transport = createDaemonAgentHostTransport(client);
  return {
    ...transport,
    execute: async (command) => {
      await resident.recover(projectId);
      return transport.execute(command);
    },
    close: () => {
      closed = true;
      transport.close();
      release();
    },
    worker: {
      /* A stream's close is the channel's own (D17); nothing to ask the worker. */
      close: async () => undefined,
    },
  };
};

/**
 * Main-thread client for one project's host in the document's resident agent-host worker.
 *
 * @param options - Bridge, model and prompt configuration for the project.
 * @returns A host client over one stream of the resident worker.
 * @public
 */
export const createBrowserAgentHostClient = (options: AgentHostClientOptions): AgentHostClient =>
  createAgentHostClient(createAgentHostWorkerTransport(options));
