import { isStreamingMachines } from '@taucad/desktop-services-host/streaming-machines';
import type { StreamingMachine } from '@taucad/desktop-services-host/streaming-machines';
import type { MachineQuitDecision } from '@taucad/types/desktop';
import { servicesQuestionIdSchema } from '@taucad/types/desktop-ids';
import type { QuitAttemptId, AgentHostHoldId } from '@taucad/types/desktop-ids';
/**
 * The singleton services-utility broker (work item E2, second half).
 *
 * The kernel broker (`registerElectronRuntimeMain`) forks one utility *per
 * client*; the services utility is the opposite shape — exactly one process
 * for the whole app, handing out one `MessagePortMain` per concern. That is
 * substrate invariant 4 read literally: one port per concern, never a
 * multiplexer, so a wedged filesystem stream cannot stall an agent run.
 */

import { realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import type { MessageChannelMain, MessagePortMain, UtilityProcess } from 'electron';
import type { MachineBindingOutcome, MachineCeremonyId } from '@taucad/runtime/machine';
import type { DesktopKernelPreparation, DesktopKernelProgress } from '@taucad/types/desktop-native-kernels';
import type { StoredProjectId } from '@taucad/project-core/stored-project-id';

/** Concerns the services utility serves, one dedicated port each. */
export const servicesConcerns = ['nodeFs', 'agentHost', 'runtimeFileSystem', 'machines', 'terminal'] as const;

/**
 * A concern the renderer may ask for a port to.
 *
 * `agentHost` is launcher 2 (ruling C3): the portable agent host's Node
 * launcher, bound to the utility's leg of the channel by `serveAgentChannel`.
 * It is also the only concern that carries a context — the workspace root the
 * launcher is scoped to — which main validates against the granted-root
 * registry before minting anything.
 */
export type ServicesConcern = (typeof servicesConcerns)[number];

/** Concerns a renderer may request directly. */
export const rendererServicesConcerns: ReadonlyArray<ServicesConcern | 'exactMeasurement'> = [
  'nodeFs',
  'agentHost',
  'exactMeasurement',
  'machines',
];

/**
 * The native completion of one binding ceremony (D10).
 *
 * `accessCode` is the LAN secret the person typed; absent, the utility reuses
 * the printer's saved code while its certificate still matches. The utility
 * pins the endpoint the provider connects to, so `address` is carried for
 * older renderers and ignored.
 */
export type MachineBindingCompletion = Readonly<{
  ceremonyId: MachineCeremonyId;
  address?: string;
  accessCode?: string;
}>;

/**
 * The broker's shutdown admission refusing a new concern.
 *
 * Typed so main can answer it as the intended lifecycle refusal it is, apart
 * from a concern that failed to connect.
 */
export class ServicesQuiescingError extends Error {
  public constructor() {
    super('The services broker is quiescing and accepts no new concerns.');
    this.name = 'ServicesQuiescingError';
  }
}

/** Observable result of the bounded services-host drain. */
export type ServicesQuiesceOutcome =
  | Readonly<{ status: 'quiesced' }>
  | Readonly<{ status: 'timeout' }>
  | Readonly<{ status: 'no-utility' }>
  | Readonly<{ status: 'host-exited' }>
  | Readonly<{ status: 'failed'; message: string }>
  /* Refused before anything closed (Q-streamed-host); the broker serves again and a later quit asks again. */
  | Readonly<{ status: 'streaming'; machines: readonly StreamingMachine[] }>
  | Readonly<{ status: 'streaming-unknown'; message: string }>;

/** Options for {@link createServicesBroker}. */
export type ServicesBrokerOptions = {
  /** Built utility entry: `services-host.js` beside the main bundle. */
  readonly utilityEntry: string;
  /** Allowlisted environment for the fork. */
  readonly env: NodeJS.ProcessEnv;
  /** `utilityProcess.fork`. */
  readonly fork: (
    entry: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv; serviceName: string },
  ) => UtilityProcess;
  /** `MessageChannelMain` constructor. */
  readonly createChannel: () => MessageChannelMain;
  /** Mint one main-admitted, OS-isolated runtime connection. */
  readonly connectRuntime: (context: Readonly<Record<string, string>>) => {
    readonly port: MessagePortMain;
    readonly closed: Promise<unknown>;
    dispose(): void;
  };
  /** Open one separately supervised geometry-runner port for an admitted root. */
  readonly connectGeometry?: (
    input: Readonly<{
      root: string;
      context: Readonly<Record<string, string>>;
      stillAuthorized: () => boolean;
    }>,
  ) => MessagePortMain;
  /**
   * Prepare a native kernel for the agent's `prepare_kernel` (W6 phase 2): the same preparation the viewer's first-use
   * download runs, which a second caller joins. Absent, the utility's `prepare_kernel` answers that it cannot.
   */
  readonly prepareNativeKernel?: (
    kernel: string,
    onProgress: (progress: DesktopKernelProgress) => void,
  ) => Promise<DesktopKernelPreparation>;
  /** Recheck queued/active geometry suites whenever a main-owned root grant changes. */
  readonly revokeGeometry?: () => void;
  /** Called once for each freshly forked utility, for diagnostics attachment. */
  readonly onSpawn?: (utility: UtilityProcess) => void;
  /** Diagnostics sink. */
  readonly log?: (level: 'info' | 'warn' | 'error', event: string, detail?: unknown) => void;
  /** A utility frame the broker does not own, such as a permission answer (W9); true when it was consumed. */
  readonly onUtilityFrame?: (frame: Readonly<Record<string, unknown>>) => boolean;
};

/** The singleton services utility, seen from main. */
export type ServicesBroker = {
  /**
   * Open one dedicated port for a concern and return the renderer's leg.
   *
   * `context` rides the same frame as the port because it scopes *that*
   * connection — a second `agentHost` port for another workspace root is a
   * second connection, never a re-configuration of the first.
   */
  connect(concern: ServicesConcern, context?: Readonly<Record<string, string>>): MessagePortMain;
  /** Retain launcher 2 for one renderer project session. */
  retainAgentHost(
    input: Readonly<{ workspaceRoot: string; projectId: StoredProjectId; attachmentId: AgentHostHoldId }>,
  ): void;
  /** Release one hold and await shutdown when it was the last. */
  releaseAgentHost(
    input: Readonly<{ workspaceRoot: string; projectId: StoredProjectId; attachmentId: AgentHostHoldId }>,
    boundMilliseconds: number,
  ): Promise<void>;
  /**
   * Complete one binding ceremony in the utility and await its outcome.
   *
   * Not a control frame: a secret is never replayed onto a fresh fork.
   */
  completeMachineBinding(input: MachineBindingCompletion, boundMilliseconds: number): Promise<MachineBindingOutcome>;
  /**
   * The machines a streamed run is feeding now, by name, so quit can refuse before anything is quiesced
   * (Q-streamed-host). No utility, no stream. From this question the utility starts no machine job until it closes or
   * {@link ServicesBroker.resumeMachineStarts} calls the quit off, so an empty answer still holds once the renderer
   * has quiesced.
   *
   * @param boundMilliseconds - How long to wait for the utility's answer before rejecting.
   * @returns The machines' names.
   */
  streamingMachines(boundMilliseconds: number, attemptId: QuitAttemptId): Promise<readonly StreamingMachine[]>;
  /**
   * How many human Terminal sessions the utility holds now (T15), so quit can ask before it stops them. No utility, no
   * session. Asked for a quit attempt, the utility also holds new shell starts until
   * {@link ServicesBroker.resumeMachineStarts} calls the quit off or quiesce stops every Terminal, so the count cannot
   * grow before the sessions are stopped.
   *
   * @param boundMilliseconds - How long to wait for the utility's answer before rejecting.
   * @param attemptId - The quit attempt asking, which holds starts; absent, the question only reads.
   * @returns The utility's own session count.
   */
  terminalSessions(boundMilliseconds: number, attemptId?: QuitAttemptId): Promise<number>;
  /** Quit was called off after {@link ServicesBroker.streamingMachines}: the utility starts machine jobs again. */
  resumeMachineStarts(attemptId: QuitAttemptId): void;
  /** Recover only after utility teardown has actually settled; never kill a pending save. */
  recover(attemptId: QuitAttemptId, boundMilliseconds: number): Promise<void>;
  /**
   * The same answer as {@link ServicesBroker.streamingMachines}, holding nothing: what keeps the computer awake
   * while a program streams. No utility, no stream; it never forks one.
   *
   * @param boundMilliseconds - How long to wait for the utility's answer before rejecting.
   * @returns The machines' names.
   */
  peekStreamingMachines(boundMilliseconds: number): Promise<readonly string[]>;
  /** Send a control frame (root admission, credential updates) to the utility. */
  post(message: unknown): void;
  /** Send one request frame to the utility, forking it if needed; never replayed onto a later fork (W9). */
  send(message: Readonly<Record<string, unknown> & { type: string }>): void;
  /**
   * Relay one rating to the utility's open project host and answer with that host's answer (chat reconnect D11):
   * `held` once its feedback reporter settled it, else `pending`. No utility, a quiescing broker and a utility that
   * exits first answer `pending`; it never forks one, since a fresh utility has no open host. Unbounded here: the page
   * bounds its own wait, and the host's answer is bounded by its reporter's.
   *
   * @param rating - The rating, as main checked it.
   * @returns The host's answer.
   */
  rateRun(rating: Readonly<Record<string, unknown>>): Promise<'held' | 'pending'>;
  /** Whether a directory contains a retained, running or closing project host. */
  hasActiveDirectory(directory: string): boolean;
  /** Original project identity retained for an admitted execution root. */
  computeProjectRoot(executionRoot: string): string | undefined;
  /**
   * Ask the utility to settle every project it serves, and wait (W19, D31).
   *
   * Quit used to reach `dispose()` directly, which kills the utility: the
   * launcher closes that record the close revision and await W13's
   * `awaitSyncSettled` never finished. This is the one round trip that lets
   * them. Main owns the bound and preserves timeout, failure, and host-exit as
   * non-success outcomes before forced disposal.
   *
   * @param boundMilliseconds - How long to wait before cutting.
   * @param options - `quitIfStreamingUnknown`: the person chose to quit although Tau could not tell whether a program
   *   is streaming to a machine.
   * @returns What ended the wait.
   */
  quiesce(boundMilliseconds: number, options?: MachineQuitDecision): Promise<ServicesQuiesceOutcome>;
  /** Terminate the utility. */
  dispose(): Promise<void>;
};

/**
 * Open the lazily started services broker.
 *
 * @param options - Utility entry, environment, and Electron seams.
 * @returns The broker.
 */
export const createServicesBroker = (options: ServicesBrokerOptions): ServicesBroker => {
  const log = options.log ?? ((): void => undefined);
  /* Control frames sent before the first `connect()` would be dropped, so the
   * latest of each kind is replayed onto every fork — the utility's root
   * allowlist and credential must survive a crash without the app re-deriving
   * them. Keyed by `type` so an hourly token refresh replaces rather than
   * accumulates. */
  const controlFrames = new Map<string, unknown>();
  const runtimeContexts = new Map<string, Readonly<Record<string, string>>>();
  /* Project owner attached to the context actually admitted after port transfer. */
  const admittedProjectIds = new WeakMap<Readonly<Record<string, string>>, string | undefined>();
  const projectIds = new Map<string, string>();
  /* Turn checkouts the utility registered, kept apart from the project contexts
   * `connect()` owns: a candidate turn's kernel and GeoSpec tools must reach the
   * tree its file tools write (V19). The registration lives for as long as some
   * turn holds the checkout — the tree itself outlives them, until an explicit
   * discard. The separate set is what makes a release frame unable to evict a
   * project. */
  const checkoutContexts = new Set<string>();
  const runtimeLeases = new Map<string, ReturnType<ServicesBrokerOptions['connectRuntime']>>();
  const runtimeLeaseClosures = new Map<string, Promise<void>>();
  const projectAttachments = new Map<string, Set<string>>();
  /* Monotone per root for the broker's life, never deleted on release (L6 N3):
   * a release that outlived its deadline may still be closing in the utility,
   * and a restarted count would hand the next adoption that release's number,
   * letting the stale release delete the new session's launcher. */
  const attachmentGenerations = new Map<string, number>();
  const releaseWaiters = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
  const bindingWaiters = new Map<string, ReturnType<typeof Promise.withResolvers<MachineBindingOutcome>>>();
  let bindingRequest = 0;
  const streamingWaiters = new Map<string, ReturnType<typeof Promise.withResolvers<readonly StreamingMachine[]>>>();
  let streamingRequest = 0;
  const terminalWaiters = new Map<string, ReturnType<typeof Promise.withResolvers<number>>>();
  let terminalRequest = 0;
  /* Each rating is keyed to the utility it was posted to: only that utility answers it, and its exit or teardown
   * answers it `pending` whether or not it is still current. */
  const ratingWaiters = new Map<
    string,
    Readonly<{ owner: UtilityProcess; answer: ReturnType<typeof Promise.withResolvers<'held' | 'pending'>> }>
  >();
  let ratingRequest = 0;
  /** Answer `pending` every rating waiting on `owner`, or every rating without one: its utility is gone, so the page
   * delivers it again. */
  const answerRatingsPending = (owner?: UtilityProcess): void => {
    for (const [requestId, waiter] of ratingWaiters) {
      if (owner === undefined || waiter.owner === owner) {
        ratingWaiters.delete(requestId);
        waiter.answer.resolve('pending');
      }
    }
  };
  /* Roots with a release in flight, by how many. `releaseAgentHost` awaits the
   * utility, and a window that remounts inside that wait re-adopts the project
   * under the attachment id that is releasing. */
  const releasingRoots = new Map<string, number>();
  let releaseRequest = 0;
  let utility: UtilityProcess | undefined;
  let acceptingConnections = true;
  let quiescence: Promise<ServicesQuiesceOutcome> | undefined;
  let utilityTeardown = false;
  let utilityInFlight = false;
  let utilitySettled: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  let quitOwner: { attemptId: QuitAttemptId; utility: UtilityProcess | undefined } | undefined;
  let settleQuiescence: ((outcome: ServicesQuiesceOutcome) => void) | undefined;
  let disposal: Promise<void> | undefined;

  /**
   * Ask the utility which machines a streamed run is feeding. `machines-streaming` is quit's question and holds
   * starts; `machines-streaming-peek` only reads. No utility, no stream.
   */
  const askStreaming = async (
    type: 'machines-streaming' | 'machines-streaming-peek',
    boundMilliseconds: number,
    attemptId?: QuitAttemptId,
  ): Promise<readonly StreamingMachine[]> => {
    const spawned = utility;
    if (type === 'machines-streaming' && attemptId !== undefined) {
      quitOwner = { attemptId, utility: spawned };
    }
    if (spawned === undefined) {
      return [];
    }
    streamingRequest += 1;
    /* Quit's question is asked under its attempt's id, which the services host then holds machine starts for. */
    const requestId = servicesQuestionIdSchema.parse(attemptId ?? `machines-streaming-${String(streamingRequest)}`);
    const pending = Promise.withResolvers<readonly StreamingMachine[]>();
    streamingWaiters.set(requestId, pending);
    const bound = setTimeout(() => {
      pending.reject(new Error('The desktop machine host did not say whether a program is streaming.'));
    }, boundMilliseconds);
    bound.unref();
    try {
      spawned.postMessage({ type, requestId });
      return await pending.promise;
    } finally {
      clearTimeout(bound);
      streamingWaiters.delete(requestId);
    }
  };

  /** Ask the utility how many Terminal sessions it holds; it answers from the sessions it serves, nothing else. */
  const askTerminalSessions = async (boundMilliseconds: number, attemptId?: QuitAttemptId): Promise<number> => {
    const spawned = utility;
    if (spawned === undefined) {
      return 0;
    }
    terminalRequest += 1;
    const requestId = servicesQuestionIdSchema.parse(`terminal-sessions-${String(terminalRequest)}`);
    const pending = Promise.withResolvers<number>();
    terminalWaiters.set(requestId, pending);
    const bound = setTimeout(() => {
      pending.reject(new Error('The desktop shell service did not say whether a Terminal is running.'));
    }, boundMilliseconds);
    bound.unref();
    try {
      spawned.postMessage({ type: 'terminal-sessions', requestId, ...(attemptId === undefined ? {} : { attemptId }) });
      return await pending.promise;
    } finally {
      clearTimeout(bound);
      terminalWaiters.delete(requestId);
    }
  };

  const isStrictDescendant = (parent: string, candidate: string): boolean => {
    const child = relative(parent, candidate);
    return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
  };
  const canonicalRoot = (root: string): string => {
    const absolute = resolve(root);
    try {
      return realpathSync.native(absolute);
    } catch {
      return absolute;
    }
  };

  const releaseRuntimeLeases = (): void => {
    for (const lease of runtimeLeases.values()) {
      lease.dispose();
    }
    runtimeLeases.clear();
  };

  /**
   * Forget every checkout the utility registered.
   *
   * Only the utility that registered a checkout releases it, so one that dies
   * mid-turn leaves a root that is admissible forever and a tree that is
   * already gone with its turn. The project contexts `connect()` owns are kept:
   * the next fork re-registers them from its own concern frame (5-review S4).
   */
  const forgetCheckoutContexts = (): void => {
    for (const workspaceRoot of checkoutContexts) {
      runtimeContexts.delete(workspaceRoot);
    }
    checkoutContexts.clear();
    options.revokeGeometry?.();
  };

  /**
   * Register or release one turn checkout as a runtime root.
   *
   * A candidate turn's kernel and GeoSpec tools must reach the tree its file
   * tools write (V19). A settlement releases the registration, not the tree:
   * only an explicit discard removes a checkout. The grant is
   * still main's: a checkout is admissible only inside Tau's configured
   * per-project checkout directory, and only a checkout registered here is
   * releasable — a release naming the project would silently disarm every later
   * runtime request for it.
   *
   * @param type - The frame's type, register or release.
   * @param frame - The frame the utility sent.
   */
  const applyRuntimeContextFrame = (type: string, frame: Record<string, unknown>): void => {
    const { projectRoot, workspaceRoot } = frame;
    if (typeof workspaceRoot !== 'string' || typeof projectRoot !== 'string') {
      return;
    }
    const canonicalWorkspaceRoot = canonicalRoot(workspaceRoot);
    const canonicalProjectRoot = canonicalRoot(projectRoot);
    if (type === 'runtime-context-release') {
      if (checkoutContexts.delete(canonicalWorkspaceRoot)) {
        runtimeContexts.delete(canonicalWorkspaceRoot);
        options.revokeGeometry?.();
      }
      return;
    }
    const projectContext = runtimeContexts.get(canonicalProjectRoot);
    const projectId = projectIds.get(canonicalProjectRoot);
    const projectCheckouts =
      projectId === undefined
        ? canonicalProjectRoot
        : resolve(join(dirname(canonicalProjectRoot), '.tau', 'checkouts', projectId));
    if (
      projectContext === undefined ||
      projectId === undefined ||
      !isStrictDescendant(projectCheckouts, canonicalWorkspaceRoot)
    ) {
      log('warn', 'services.runtime-context-refused', { workspaceRoot });
      return;
    }
    runtimeContexts.set(canonicalWorkspaceRoot, { ...projectContext, projectRoot: canonicalWorkspaceRoot });
    checkoutContexts.add(canonicalWorkspaceRoot);
    options.revokeGeometry?.();
  };

  const handleUtilityMessage = (spawned: UtilityProcess, frame: unknown): void => {
    if (!frame || typeof frame !== 'object') {
      return;
    }
    if (options.onUtilityFrame?.(frame as Record<string, unknown>) === true) {
      return;
    }
    const { requestId, type, workspaceRoot } = frame as Record<string, unknown>;
    if ((type === 'agent-host-released' || type === 'agent-host-release-failed') && typeof requestId === 'string') {
      const pending = releaseWaiters.get(requestId);
      if (pending !== undefined) {
        releaseWaiters.delete(requestId);
        if (type === 'agent-host-released') {
          pending.resolve();
        } else {
          pending.reject(new Error('The desktop agent host could not release this project.'));
        }
      }
      return;
    }
    if (
      (type === 'machine-binding-completed' || type === 'machine-binding-complete-failed') &&
      typeof requestId === 'string'
    ) {
      const pending = bindingWaiters.get(requestId);
      if (pending !== undefined) {
        bindingWaiters.delete(requestId);
        const record = frame as Record<string, unknown>;
        if (type === 'machine-binding-completed') {
          pending.resolve(record['outcome'] as MachineBindingOutcome);
        } else {
          const failure = new Error(
            typeof record['message'] === 'string'
              ? record['message']
              : 'The desktop machine host could not complete this binding.',
          );
          /* The host's typed refusal code travels with it, so the renderer never reads one out of a message. */
          pending.reject(
            typeof record['code'] === 'string' ? Object.assign(failure, { code: record['code'] }) : failure,
          );
        }
      }
      return;
    }
    if (type === 'machines-streaming-answered' && typeof requestId === 'string') {
      if (utility !== spawned) {
        return;
      }
      const { machines } = frame as Record<string, unknown>;
      const waiter = streamingWaiters.get(requestId);
      if (isStreamingMachines(machines)) {
        waiter?.resolve(machines);
      } else {
        waiter?.reject(new Error('The machine host returned an invalid streaming assessment.'));
      }
      return;
    }
    if (type === 'agent-host-rating-answered' && typeof requestId === 'string') {
      const waiter = ratingWaiters.get(requestId);
      if (waiter?.owner !== spawned) {
        return;
      }
      ratingWaiters.delete(requestId);
      waiter.answer.resolve((frame as Record<string, unknown>)['answer'] === 'held' ? 'held' : 'pending');
      return;
    }
    if (type === 'terminal-sessions-answered' && typeof requestId === 'string') {
      if (utility !== spawned) {
        return;
      }
      const { sessions } = frame as Record<string, unknown>;
      const waiter = terminalWaiters.get(requestId);
      if (typeof sessions === 'number' && Number.isSafeInteger(sessions) && sessions >= 0) {
        waiter?.resolve(sessions);
      } else {
        waiter?.reject(new Error('The desktop shell service returned an invalid Terminal count.'));
      }
      return;
    }
    if (type === 'quiesce-refused') {
      if (utility !== spawned) {
        return;
      }
      const record = frame as Record<string, unknown>;
      const { machines, message } = record;
      utilityTeardown = false;
      utilityInFlight = false;
      utilitySettled?.resolve();
      /* Nothing closed in the utility: serve again, and let the next quit ask again. */
      quiescence = undefined;
      acceptingConnections = true;
      settleQuiescence?.(
        record['reason'] === 'streaming' && isStreamingMachines(machines)
          ? { status: 'streaming', machines }
          : {
              status: 'streaming-unknown',
              message: typeof message === 'string' ? message : 'Tau could not tell whether a program is streaming.',
            },
      );
      return;
    }
    if (type === 'quiesced' || type === 'quiesce-failed') {
      if (utility !== spawned) {
        return;
      }
      utilityInFlight = false;
      utilitySettled?.resolve();
      settleQuiescence?.(
        type === 'quiesced'
          ? { status: 'quiesced' }
          : {
              status: 'failed',
              message:
                typeof (frame as Record<string, unknown>)['message'] === 'string'
                  ? ((frame as Record<string, unknown>)['message'] as string)
                  : 'The services host failed to quiesce.',
            },
      );
      return;
    }
    if (type === 'runtime-context-register' || type === 'runtime-context-release') {
      if (utility === spawned) {
        applyRuntimeContextFrame(type, frame as Record<string, unknown>);
      }
      return;
    }
    if (type === 'runtime-port-release' && typeof requestId === 'string') {
      if (utility !== spawned) {
        return;
      }
      runtimeLeases.get(requestId)?.dispose();
      runtimeLeases.delete(requestId);
      return;
    }
    if (
      type === 'geometry-port-request' &&
      typeof requestId === 'string' &&
      requestId.length > 0 &&
      requestId.length <= 128
    ) {
      const context = typeof workspaceRoot === 'string' ? runtimeContexts.get(canonicalRoot(workspaceRoot)) : undefined;
      if (
        utility !== spawned ||
        !acceptingConnections ||
        context === undefined ||
        typeof workspaceRoot !== 'string' ||
        options.connectGeometry === undefined
      ) {
        spawned.postMessage({
          type: 'geometry-port-refused',
          requestId,
          message: 'Main refused an unadmitted GeoSpec runner root.',
        });
        return;
      }
      try {
        const rootKey = canonicalRoot(workspaceRoot);
        const port = options.connectGeometry({
          root: workspaceRoot,
          context,
          stillAuthorized: () =>
            acceptingConnections && utility === spawned && runtimeContexts.get(rootKey) === context,
        });
        spawned.postMessage({ type: 'geometry-port', requestId }, [port]);
      } catch (error) {
        spawned.postMessage({
          type: 'geometry-port-refused',
          requestId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }
    if (
      type === 'native-kernel-prepare' &&
      typeof requestId === 'string' &&
      requestId.length > 0 &&
      requestId.length <= 128
    ) {
      const { kernel } = frame as Record<string, unknown>;
      const answer = (outcome: DesktopKernelPreparation): void => {
        if (utility === spawned) {
          spawned.postMessage({ type: 'native-kernel-prepared', requestId, outcome });
        }
      };
      if (utility !== spawned || typeof kernel !== 'string' || options.prepareNativeKernel === undefined) {
        answer({
          status: 'failed',
          kernel: typeof kernel === 'string' ? kernel : '',
          code: 'PREPARE_KERNEL_FAILED',
          message: 'Tau main refused a kernel preparation from a superseded services utility.',
        });
        return;
      }
      const { prepareNativeKernel } = options;
      // async-iife: bootstrap -- the utility waits on the answer frame, not on this handler.
      void (async () => {
        try {
          answer(
            await prepareNativeKernel(kernel, (progress) => {
              if (utility === spawned) {
                spawned.postMessage({ type: 'native-kernel-progress', requestId, progress });
              }
            }),
          );
        } catch (error) {
          answer({
            status: 'failed',
            kernel,
            code: 'PREPARE_KERNEL_FAILED',
            message: error instanceof Error ? error.message : String(error),
          });
        }
      })();
      return;
    }
    if (
      type !== 'runtime-port-request' ||
      typeof requestId !== 'string' ||
      requestId.length === 0 ||
      requestId.length > 128 ||
      typeof workspaceRoot !== 'string'
    ) {
      return;
    }
    const context = runtimeContexts.get(canonicalRoot(workspaceRoot));
    /* Each refusal says which of the four it is: these are the ones a person
     * actually meets now that the utility count is no longer a policy, and the
     * agent's tool error is the only place they are read. */
    const refuse = (message: string): void => {
      spawned.postMessage({ type: 'runtime-port-refused', requestId, message });
    };
    if (!acceptingConnections) {
      refuse('The desktop services broker is quiescing and connects no new runtimes.');
      return;
    }
    if (utility !== spawned) {
      refuse('A superseded services utility asked for a runtime port.');
      return;
    }
    if (!context) {
      refuse(`The desktop shell has not admitted ${workspaceRoot} as a runtime root.`);
      return;
    }
    if (runtimeLeases.has(requestId)) {
      refuse('A live runtime lease already holds this request identity.');
      return;
    }
    const lease = options.connectRuntime(context);
    runtimeLeases.set(requestId, lease);
    const cleanup = (async (): Promise<void> => {
      await lease.closed;
      if (runtimeLeases.get(requestId) === lease) {
        runtimeLeases.delete(requestId);
      }
      runtimeLeaseClosures.delete(requestId);
    })();
    runtimeLeaseClosures.set(requestId, cleanup);
    try {
      spawned.postMessage({ type: 'runtime-port', requestId }, [lease.port]);
    } catch (error) {
      runtimeLeases.delete(requestId);
      lease.dispose();
      throw error;
    }
  };

  const ensure = (): UtilityProcess => {
    if (utility === undefined && quitOwner !== undefined) {
      throw new ServicesQuiescingError();
    }
    if (utility) {
      return utility;
    }
    const spawned = options.fork(options.utilityEntry, [], {
      env: options.env,
      serviceName: 'tau-services-host',
    });
    /* No restart policy by ruling: a dead utility is simply forgotten, and the
     * next `connect()` forks a fresh one. Nothing here retries on its own. */
    spawned.on('exit', () => {
      answerRatingsPending(spawned);
      if (utility === spawned) {
        utility = undefined;
        settleQuiescence?.({ status: 'host-exited' });
        releaseRuntimeLeases();
        forgetCheckoutContexts();
        for (const pending of releaseWaiters.values()) {
          pending.reject(new Error('The desktop services host exited while releasing a project.'));
        }
        releaseWaiters.clear();
        for (const pending of bindingWaiters.values()) {
          pending.reject(new Error('The desktop services host exited while binding a machine.'));
        }
        bindingWaiters.clear();
      }
    });
    spawned.on('message', (message: unknown) => {
      try {
        handleUtilityMessage(spawned, message);
      } catch (error) {
        log('error', 'services.runtime-port-failed', error);
        const requestId = (message as { readonly requestId?: unknown } | undefined)?.requestId;
        if (typeof requestId === 'string') {
          /* The reason travels with the refusal: without it the agent's tool
           * error says only that main refused, and why — a utility cap, an
           * unadmitted root — stays in main's log where no client can read it. */
          spawned.postMessage({
            type: 'runtime-port-refused',
            requestId,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    });
    options.onSpawn?.(spawned);
    utility = spawned;
    for (const frame of controlFrames.values()) {
      spawned.postMessage(frame);
    }
    log('info', 'services.forked');
    return spawned;
  };

  return {
    connect(concern, context) {
      if (!acceptingConnections) {
        throw new ServicesQuiescingError();
      }
      let concernContext = context;
      if (concern === 'agentHost' && context?.['workspaceRoot']) {
        const projectRoot = canonicalRoot(context['workspaceRoot']);
        if (context['projectId'] !== undefined) {
          projectIds.set(projectRoot, context['projectId']);
        }
        const generation = attachmentGenerations.get(projectRoot);
        if (generation !== undefined) {
          concernContext = { ...context, attachmentGeneration: String(generation) };
        }
      }
      /* Registered only once the utility has accepted the port: a refused
       * concern must not leave a runtime context claiming this root. */
      const projectContext =
        concern === 'agentHost' && context?.['workspaceRoot']
          ? (() => {
              const projectRoot = canonicalRoot(context['workspaceRoot']);
              const prior = runtimeContexts.get(projectRoot);
              const computeMode = context['computeMode'] ?? 'off';
              return {
                key: projectRoot,
                value:
                  prior?.['projectRoot'] === projectRoot &&
                  prior['computeProjectRoot'] === projectRoot &&
                  prior['computeMode'] === computeMode &&
                  prior['definition'] === 'default' &&
                  admittedProjectIds.get(prior) === projectIds.get(projectRoot)
                    ? prior
                    : { projectRoot, computeProjectRoot: projectRoot, computeMode, definition: 'default' },
              } as const;
            })()
          : undefined;
      const channel = options.createChannel();
      try {
        ensure().postMessage(
          { type: 'concern', concern, ...(concernContext === undefined ? {} : { context: concernContext }) },
          [channel.port2],
        );
      } catch (error) {
        channel.port1.close();
        channel.port2.close();
        throw error;
      }
      if (projectContext) {
        admittedProjectIds.set(projectContext.value, projectIds.get(projectContext.key));
        if (runtimeContexts.get(projectContext.key) !== projectContext.value) {
          runtimeContexts.set(projectContext.key, projectContext.value);
          options.revokeGeometry?.();
        }
      }
      log('info', 'services.concern-connected', { concern });
      return channel.port1;
    },
    hasActiveDirectory(directory) {
      const parent = canonicalRoot(directory);
      return [...runtimeContexts.keys(), ...projectAttachments.keys(), ...releasingRoots.keys()].some(
        (root) => root === parent || root.startsWith(parent + sep),
      );
    },
    retainAgentHost(input) {
      const root = canonicalRoot(input.workspaceRoot);
      const attachments = projectAttachments.get(root) ?? new Set<string>();
      /* A retain during a release is a new adoption even under the same id: the
       * generation is what lets the utility refuse the release it outran. */
      if (!attachments.has(input.attachmentId) || releasingRoots.has(root)) {
        attachmentGenerations.set(root, (attachmentGenerations.get(root) ?? 0) + 1);
      }
      attachments.add(input.attachmentId);
      projectAttachments.set(root, attachments);
      projectIds.set(root, input.projectId);
    },
    async releaseAgentHost(input, boundMilliseconds) {
      const root = canonicalRoot(input.workspaceRoot);
      const attachments = projectAttachments.get(root);
      if (attachments === undefined || !attachments.has(input.attachmentId)) {
        return;
      }
      /* Dropped now, not after the wait: this holder is gone whatever the
       * utility answers, and a retain that lands inside the wait re-adds its
       * own id — deleting afterwards would take that re-adoption's id away, or,
       * when the wait returns early, leave this one held forever. */
      attachments.delete(input.attachmentId);
      if (attachments.size > 0) {
        return;
      }
      const generation = attachmentGenerations.get(root);
      const spawned = utility;
      if (spawned === undefined) {
        projectAttachments.delete(root);
        runtimeContexts.delete(root);
        options.revokeGeometry?.();
        projectIds.delete(root);
        return;
      }
      releaseRequest += 1;
      const requestId = `agent-host-release-${String(releaseRequest)}`;
      const pending = Promise.withResolvers<void>();
      releaseWaiters.set(requestId, pending);
      spawned.postMessage({
        type: 'agent-host-release',
        requestId,
        workspaceRoot: root,
        projectId: input.projectId,
        ...(generation === undefined ? {} : { attachmentGeneration: generation }),
      });
      let releaseTimeout: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_resolve, reject) => {
        releaseTimeout = setTimeout(() => {
          reject(new Error('The desktop agent host release timed out.'));
        }, boundMilliseconds);
        releaseTimeout.unref();
      });
      releasingRoots.set(root, (releasingRoots.get(root) ?? 0) + 1);
      try {
        await Promise.race([pending.promise, deadline]);
      } finally {
        /* Whatever the utility answered — including a timeout or a refusal,
         * where main stops waiting for good — the last holder is already gone,
         * so main's grant must go with it. Keeping it left
         * `computeProjectRoot` answering for a root nobody holds, and minted
         * runtime ports off it.
         *
         * The one exception is a moved generation: the project was retained
         * again while this release was in flight, and dropping the grant now
         * would strand the launcher that re-adoption is already using. */
        if (attachmentGenerations.get(root) === generation) {
          projectAttachments.delete(root);
          runtimeContexts.delete(root);
          options.revokeGeometry?.();
          projectIds.delete(root);
        }
        const releasing = (releasingRoots.get(root) ?? 1) - 1;
        if (releasing === 0) {
          releasingRoots.delete(root);
        } else {
          releasingRoots.set(root, releasing);
        }
        if (releaseTimeout !== undefined) {
          clearTimeout(releaseTimeout);
        }
        releaseWaiters.delete(requestId);
      }
    },
    async completeMachineBinding(input, boundMilliseconds) {
      if (!acceptingConnections) {
        throw new Error('The services broker is quiescing and completes no bindings.');
      }
      bindingRequest += 1;
      const requestId = `machine-binding-${String(bindingRequest)}`;
      const pending = Promise.withResolvers<MachineBindingOutcome>();
      bindingWaiters.set(requestId, pending);
      let bindingTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        ensure().postMessage({ type: 'machine-binding-complete', requestId, ...input });
        const deadline = new Promise<never>((_resolve, reject) => {
          bindingTimeout = setTimeout(() => {
            reject(new Error('The desktop machine binding timed out.'));
          }, boundMilliseconds);
          bindingTimeout.unref();
        });
        return await Promise.race([pending.promise, deadline]);
      } finally {
        if (bindingTimeout !== undefined) {
          clearTimeout(bindingTimeout);
        }
        bindingWaiters.delete(requestId);
      }
    },
    async streamingMachines(boundMilliseconds, attemptId) {
      return askStreaming('machines-streaming', boundMilliseconds, attemptId);
    },
    async terminalSessions(boundMilliseconds, attemptId) {
      return askTerminalSessions(boundMilliseconds, attemptId);
    },
    async peekStreamingMachines(boundMilliseconds) {
      const machines = await askStreaming('machines-streaming-peek', boundMilliseconds);
      return machines.map(({ name }) => name);
    },
    resumeMachineStarts(attemptId) {
      if (quitOwner?.attemptId !== attemptId) {
        return;
      }
      utility?.postMessage({ type: 'machines-resume', attemptId });
      quitOwner = undefined;
    },
    async recover(attemptId, boundMilliseconds) {
      if (quitOwner?.attemptId !== attemptId) {
        throw new Error('The quit attempt changed.');
      }
      if (utilitySettled === undefined) {
        utility?.postMessage({ type: 'machines-resume', attemptId });
      } else {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            utilitySettled.promise,
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => {
                reject(new Error('Projects are still settling. Retry recovery when saving finishes.'));
              }, boundMilliseconds);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        if (utilityTeardown) {
          if (utility !== undefined) {
            answerRatingsPending(utility);
          }
          utility?.kill();
          utility = undefined;
          releaseRuntimeLeases();
          forgetCheckoutContexts();
          projectAttachments.clear();
          attachmentGenerations.clear();
        } else {
          utility?.postMessage({ type: 'machines-resume', attemptId });
        }
      }
      quitOwner = undefined;
      quiescence = undefined;
      utilitySettled = undefined;
      utilityInFlight = false;
      utilityTeardown = false;
      acceptingConnections = true;
    },
    send(message) {
      if (!acceptingConnections) {
        throw new Error('The services broker is quiescing and sends no requests.');
      }
      ensure().postMessage(message);
    },
    async rateRun(rating) {
      const spawned = utility;
      if (!acceptingConnections || spawned === undefined) {
        return 'pending';
      }
      ratingRequest += 1;
      const requestId = `agent-host-rating-${String(ratingRequest)}`;
      const pending = Promise.withResolvers<'held' | 'pending'>();
      ratingWaiters.set(requestId, { owner: spawned, answer: pending });
      try {
        spawned.postMessage({ ...rating, type: 'agent-host-rated', requestId });
        return await pending.promise;
      } finally {
        ratingWaiters.delete(requestId);
      }
    },
    post(message) {
      const { type } = message as { type?: unknown };
      if (typeof type !== 'string') {
        throw new TypeError('A services control frame must carry a string `type`.');
      }
      controlFrames.set(type, message);
      utility?.postMessage(message);
    },
    computeProjectRoot(executionRoot) {
      return runtimeContexts.get(canonicalRoot(executionRoot))?.['computeProjectRoot'];
    },

    // oxlint-disable-next-line typescript/promise-function-async -- Promise identity is the repeated-close contract.
    quiesce(boundMilliseconds, quit) {
      if (quit !== undefined && (quitOwner?.attemptId !== quit.attemptId || quitOwner.utility !== utility)) {
        return Promise.resolve({
          status: 'streaming-unknown',
          message: 'The machine host changed. Review quitting again.',
        });
      }
      acceptingConnections = false;
      options.revokeGeometry?.();
      if (quiescence !== undefined) {
        return quiescence;
      }
      const spawned = utility;
      if (!spawned) {
        quiescence = Promise.resolve({ status: 'no-utility' });
        return quiescence;
      }
      const settled = Promise.withResolvers<ServicesQuiesceOutcome>();
      if (!utilityInFlight) {
        utilitySettled = Promise.withResolvers<void>();
      }
      const settlement = utilitySettled;
      utilityInFlight = true;
      utilityTeardown = true;
      let finished = false;
      settleQuiescence = (outcome): void => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(bound);
        settleQuiescence = undefined;
        settled.resolve(outcome);
      };
      const bound = setTimeout(() => {
        settleQuiescence?.({ status: 'timeout' });
        quiescence = undefined;
      }, boundMilliseconds);
      bound.unref();
      /* A dead utility cannot prove that its projects settled. */
      spawned.on('exit', () => {
        if (utilitySettled !== settlement) {
          return;
        }
        utilityInFlight = false;
        utilitySettled?.resolve();
        settleQuiescence?.({ status: 'host-exited' });
      });
      try {
        spawned.postMessage({ type: 'quiesce', ...quit });
      } catch {
        settleQuiescence({ status: 'host-exited' });
      }
      quiescence = settled.promise;
      return quiescence;
    },

    // oxlint-disable-next-line typescript/promise-function-async -- Promise identity is the repeated-close contract.
    dispose() {
      acceptingConnections = false;
      disposal ??= (async (): Promise<void> => {
        const closures = [...runtimeLeaseClosures.values()];
        releaseRuntimeLeases();
        forgetCheckoutContexts();
        projectAttachments.clear();
        attachmentGenerations.clear();
        for (const pending of releaseWaiters.values()) {
          pending.reject(new Error('The desktop services broker was disposed.'));
        }
        releaseWaiters.clear();
        for (const pending of bindingWaiters.values()) {
          pending.reject(new Error('The desktop services broker was disposed.'));
        }
        bindingWaiters.clear();
        answerRatingsPending();
        settleQuiescence?.({ status: 'host-exited' });
        utility?.kill();
        utility = undefined;
        await Promise.allSettled(closures);
        runtimeLeaseClosures.clear();
      })();
      return disposal;
    },
  };
};
