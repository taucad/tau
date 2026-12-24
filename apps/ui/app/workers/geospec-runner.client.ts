import type { RunGeoSpecTestsRpcResult } from '@taucad/chat';
import { rpcClientErrorCode } from '@taucad/chat';
import {
  geoSpecDefaultMaxRunBudget,
  geoSpecDefaultRunBudget,
  geoSpecHostLimitProblem,
  resolveGeoSpecHostLimits,
  resolveGeoSpecRunBudget,
} from '@taucad/chat/constants';
import { createGeoSpecRunProgress, markGeoSpecRunTimeout } from '@taucad/agent-tools/geospec';
import type { GeoSpecRunProgress } from '@taucad/agent-tools/geospec';
import type { RpcGeoSpecClient } from '@taucad/chat/rpc';
import type { FileSystemBridgeConnection } from '@taucad/fs-bridge';
import type { UiRuntimeConfigInput } from '#runtime/ui-runtime.config.js';
import { createBrowserGeoSpecWorker } from '#services/browser-geospec-worker.js';
import type {
  GeoSpecRunnerStartPhase,
  GeoSpecRunnerWorkerRequest,
  GeoSpecRunnerWorkerResponse,
} from '#workers/geospec-runner.types.js';
import type { RuntimeIngestEntry } from '@taucad/telemetry/client';
import type { WorkerTelemetry } from '#telemetry/worker-forwarding.js';
import type { GeoSpecRequestId, GeoSpecSessionId } from '#workers/geospec-runner-ids.js';
import { generateGeoSpecRequestId, generateGeoSpecSessionId } from '#workers/geospec-runner-ids.js';

type CreateGeoSpecWorker = () => Worker;

export type GeoSpecWorkerRpcClientOptions = {
  openFileSystemBridge: () => FileSystemBridgeConnection;
  runtimeConfig: UiRuntimeConfigInput;
  /** Private optional Git candidate route; errors never change authored GeoSpec results. */
  candidateSync?: Readonly<{
    fetch: () => Promise<ReadonlyArray<Uint8Array<ArrayBuffer>>>;
    publish: (candidate: Uint8Array<ArrayBuffer>) => Promise<unknown>;
  }>;
  createWorker?: CreateGeoSpecWorker;
  /**
   * The host's run budget in milliseconds, raised per call to cover its
   * `testTimeout` and capped at `maxRunBudget`. A run that outlives it answers
   * `OPERATION_TIMEOUT` with the requirements it completed.
   */
  runnerTimeout?: number;
  /**
   * Host policy: the longest run budget and largest `testTimeout`, in
   * milliseconds. Defaults to {@link geoSpecDefaultMaxRunBudget}; a host
   * provisioned for longer verification raises it. A call above it is refused.
   */
  maxRunBudget?: number;
  /**
   * Host policy: the largest `workUnitLimit` a call, `loadModel` or `expectGeo`
   * may request. Defaults to GeoSpec's default authored maximum; a host
   * provisioned for larger claims raises it. A call above it is refused.
   */
  maxWorkUnitLimit?: number;
  /**
   * Runtime telemetry (FR-16): the page's context, handed to the runner, and the forward its entries return through.
   * Absent where the page would not record, so the runner maps nothing.
   */
  telemetry?: WorkerTelemetry;
  /**
   * Milliseconds one start attempt may take before its worker is terminated. A `runTests` call makes up to
   * {@link geoSpecStartAttempts} attempts.
   */
  initTimeout?: number;
  /** Milliseconds to wait after cooperative abort before hard-resetting the worker. */
  abortGrace?: number;
  /**
   * Milliseconds the worker may sit with no run before it is terminated with
   * its runtime, kernels and engine. The next run starts a fresh one.
   */
  idleTimeout?: number;
};

export type GeoSpecWorkerRpcClient = RpcGeoSpecClient & {
  /**
   * Start the runner worker ahead of the first run, so the start is not inside a `runTests` call. Does nothing when a
   * worker is started or starting, or after `close`. A failed warm-up is silent: the next `runTests` starts again.
   * A warmed worker no run uses is released after the idle window like any other.
   */
  warm(): void;
  close(): Promise<void>;
};

type PendingRun = {
  timeoutId?: ReturnType<typeof globalThis.setTimeout>;
  abortTimeoutId?: ReturnType<typeof globalThis.setTimeout>;
  signal?: AbortSignal;
  abortListener?: () => void;
  /** This call's run budget. Milliseconds. */
  runBudget: number;
  /** When the run was posted, then when the worker started it. `performance.now()` milliseconds. */
  budgetStartedAt: number;
  progress: GeoSpecRunProgress;
  /** The answer frozen when the budget expired; set only on budget expiry, never on cancellation. */
  expired?: Extract<RunGeoSpecTestsRpcResult, { success: true }>;
  resolve(result: RunGeoSpecTestsRpcResult): void;
};

/** Milliseconds to wait after cooperative abort before hard-resetting. */
const defaultAbortGrace = 5000;
/**
 * Milliseconds of no runs before the worker is released. Each worker holds a
 * full runtime (kernels, esbuild, WASM heaps that never shrink) beside the
 * editor's, so an idle one is the largest avoidable cost of a tab; a burst of
 * agent test runs stays well inside this window.
 */
const defaultIdleTimeout = 60_000;
/**
 * Milliseconds one start attempt may take. A start is more than a script fetch: the worker loads its implementation
 * graph, answers a filesystem bridge handshake, loads the GeoSpec engine, runner and config modules, connects a
 * runtime client of its own (which starts a kernel worker) and initializes the engine's WebAssembly
 * (`GeoSpecRunnerStartPhase`).
 *
 * Measured in `geospec-runner-start.browser.test.ts` (headless Chromium on a four-CPU cloud container against the
 * Vite dev server, four runs, 2026-11-29; other jobs shared the container and its load was not controlled): 4.2, 4.4,
 * 6.4 and 9.1 s. The runtime connect is the longest phase at 2.3 to 4.3 s, then the implementation graph at 1.2 to
 * 2.9 s and the engine at 0.3 to 1.2 s; the bridge and the three modules are under 0.2 s each. The earlier bound of
 * 10 s assumed hundreds of milliseconds, so a start beside a busy main thread and the agent's own kernel start ran
 * past it three times in a row (chat step economy review). This bound is about three times the slowest start
 * measured. No production figure exists yet; the timeout message names the last phase reached so the next one can be
 * read from a failed call.
 */
const defaultInitTimeout = 30_000;
/** Start attempts one `runTests` call makes: the first, and one host-side retry on a fresh worker. */
const geoSpecStartAttempts = 2;
/**
 * The longest a started `runTests` call can take before resolving: every
 * startup attempt timing out, or the last one succeeding at its bound, then
 * the host's longest run budget, then the abort grace. No outer RPC budget
 * bounds a browser-placed tool call, so this is the bound.
 *
 * @param maxRunBudget - The host's longest run budget. Milliseconds.
 * @returns The bound. Milliseconds.
 * @public
 */
export const geoSpecClientWorstCaseTimeout = (maxRunBudget: number = geoSpecDefaultMaxRunBudget): number =>
  geoSpecStartAttempts * defaultInitTimeout + maxRunBudget + defaultAbortGrace;

const errorResult = (message: string): RunGeoSpecTestsRpcResult => ({
  success: false,
  errorCode: rpcClientErrorCode.unknown,
  message,
});

const createTimeoutMessage = (runBudget: number): string => `GeoSpec run exceeded its ${runBudget} ms run budget.`;

const cancelledMessage = 'GeoSpec request cancelled.';
const clientClosedMessage = 'GeoSpec worker client closed.';

/** A start attempt that ran past its bound, as opposed to one the worker or the client ended. */
class GeoSpecStartTimeoutError extends Error {
  public override readonly name = 'GeoSpecStartTimeoutError';
}

/** No worker could be constructed at all (the desktop build refuses to): nothing a second attempt would change. */
class GeoSpecRunnerUnavailableError extends Error {
  public override readonly name = 'GeoSpecRunnerUnavailableError';
}

type StartPhaseMark = Readonly<{ phase: GeoSpecRunnerStartPhase; elapsed: number }>;

/** How far a start that timed out got: the phases its worker reported, with milliseconds since the attempt began. */
const describeStartPhases = (marks: readonly StartPhaseMark[]): string => {
  const last = marks.at(-1);
  if (last === undefined) {
    return 'no start phase reached: the worker script never answered';
  }
  const timeline = marks.map(({ phase, elapsed }) => `${phase} ${Math.round(elapsed)} ms`).join(', ');
  return `last start phase reached: ${last.phase} (${timeline})`;
};

/**
 * The answer when every start attempt failed. It carries no `retryable`, and says so in words, because a model that
 * reads only "failed" calls again and each call costs the full start bound twice.
 */
const startFailureResult = (error: unknown): RunGeoSpecTestsRpcResult => {
  const cause = error instanceof Error ? error.message : 'GeoSpec worker failed to start.';
  return {
    success: false,
    errorCode:
      error instanceof GeoSpecStartTimeoutError ? rpcClientErrorCode.operationTimeout : rpcClientErrorCode.unknown,
    message:
      `The GeoSpec test runner did not start after ${geoSpecStartAttempts} attempts. No test was run, so there is ` +
      'no verdict for the model or its tests. This is a host fault, not a fault in the project. Running the tests ' +
      `again in this turn will not help. Last start failure: ${cause}`,
  };
};

export const createGeoSpecWorkerRpcClient = (options: GeoSpecWorkerRpcClientOptions): GeoSpecWorkerRpcClient => {
  let worker: Worker | undefined;
  let sessionId: GeoSpecSessionId | undefined;
  let initializePromise: Promise<void> | undefined;
  let initializeRequestId: GeoSpecRequestId | undefined;
  let resolveInitialize: (() => void) | undefined;
  let rejectInitialize: ((error: Error) => void) | undefined;
  let closeRequestId: string | undefined;
  let resolveClose: (() => void) | undefined;
  let initTimeoutId: ReturnType<typeof globalThis.setTimeout> | undefined;
  /** The current start attempt: when it began (`performance.now()`) and the phases its worker has reported. */
  let startBeganAt = 0;
  let startPhases: StartPhaseMark[] = [];
  let idleTimeoutId: ReturnType<typeof globalThis.setTimeout> | undefined;
  let fileSystemBridge: FileSystemBridgeConnection | undefined;
  let closed = false;
  // ponytail: quarantine an oversized remote for this client session; reopening the project retries.
  let candidateFetchLimitReached = false;
  let candidateFetchInFlight: Promise<void> | undefined;
  let availableCandidates: ReadonlyArray<Uint8Array<ArrayBuffer>> = [];
  const pendingRuns = new Map<GeoSpecRequestId, PendingRun>();

  const hostLimits = resolveGeoSpecHostLimits({
    ...(options.maxRunBudget === undefined ? {} : { maxRunBudget: options.maxRunBudget }),
    ...(options.maxWorkUnitLimit === undefined ? {} : { maxWorkUnitLimit: options.maxWorkUnitLimit }),
  });
  const hostRunBudget = Math.min(options.runnerTimeout ?? geoSpecDefaultRunBudget, hostLimits.maxRunBudget);
  const initTimeout = options.initTimeout ?? defaultInitTimeout;
  const abortGrace = options.abortGrace ?? defaultAbortGrace;
  const idleTimeout = options.idleTimeout ?? defaultIdleTimeout;

  const requireSessionId = (): GeoSpecSessionId => {
    if (sessionId === undefined) {
      throw new Error('GeoSpec worker failed to initialize.');
    }
    return sessionId;
  };

  const clearPendingRun = (requestId: GeoSpecRequestId): void => {
    const pending = pendingRuns.get(requestId);
    if (!pending) {
      return;
    }
    globalThis.clearTimeout(pending.timeoutId);
    if (pending.abortTimeoutId) {
      globalThis.clearTimeout(pending.abortTimeoutId);
    }
    if (pending.abortListener) {
      pending.signal?.removeEventListener('abort', pending.abortListener);
    }
    pendingRuns.delete(requestId);
    armIdleTimeout();
  };

  const resolveRun = (requestId: GeoSpecRequestId, result: RunGeoSpecTestsRpcResult): void => {
    const pending = pendingRuns.get(requestId);
    if (!pending) {
      return;
    }
    const settledResult = pending.signal?.aborted ? errorResult(cancelledMessage) : result;
    clearPendingRun(requestId);
    pending.resolve(settledResult);
  };

  /**
   * Answer a run whose budget expired. The worker's own late answer stays
   * authoritative and is only marked; without one, the frozen progress answer
   * reports what completed.
   */
  const resolveExpiredRun = (requestId: GeoSpecRequestId, late?: RunGeoSpecTestsRpcResult): void => {
    const pending = pendingRuns.get(requestId);
    if (pending?.expired === undefined) {
      return;
    }
    const { expired } = pending;
    if (late?.success !== true) {
      resolveRun(requestId, expired);
      return;
    }
    const { success: _success, ...output } = late;
    resolveRun(requestId, {
      success: true,
      ...markGeoSpecRunTimeout(
        output,
        { budget: pending.runBudget, elapsed: expired.timeout?.elapsed ?? pending.runBudget },
        {
          ...(expired.timeout?.file === undefined ? {} : { file: expired.timeout.file }),
          ...(expired.timeout?.requirement === undefined ? {} : { requirement: expired.timeout.requirement }),
        },
      ),
    });
  };

  const publishCandidate = async (candidate: Uint8Array<ArrayBuffer>): Promise<void> => {
    try {
      await options.candidateSync?.publish(candidate);
    } catch {
      // Optional publication cannot change an authored result.
    }
  };

  const failAllPendingRuns = (message: string): void => {
    for (const [requestId, pending] of pendingRuns) {
      if (pending.expired !== undefined) {
        resolveExpiredRun(requestId);
        continue;
      }
      clearPendingRun(requestId);
      pending.resolve(errorResult(message));
    }
  };

  const clearInitialize = (): void => {
    if (initTimeoutId !== undefined) {
      globalThis.clearTimeout(initTimeoutId);
      initTimeoutId = undefined;
    }
    initializePromise = undefined;
    initializeRequestId = undefined;
    resolveInitialize = undefined;
    rejectInitialize = undefined;
  };

  const detachWorker = (): void => {
    worker?.removeEventListener('message', onMessage);
    worker?.removeEventListener('error', onError);
    globalThis.clearTimeout(idleTimeoutId);
    idleTimeoutId = undefined;
    fileSystemBridge?.dispose();
    fileSystemBridge = undefined;
    worker = undefined;
    sessionId = undefined;
    closeRequestId = undefined;
    resolveClose = undefined;
    clearInitialize();
  };

  const terminateWorker = (message: string, startError: Error = new Error(message)): void => {
    rejectInitialize?.(startError);
    failAllPendingRuns(message);
    worker?.terminate();
    detachWorker();
  };

  /** Release a worker that has no run in flight once it has stayed idle for the whole window. */
  function armIdleTimeout(): void {
    globalThis.clearTimeout(idleTimeoutId);
    idleTimeoutId = undefined;
    if (worker === undefined || pendingRuns.size > 0 || closed) {
      return;
    }
    idleTimeoutId = globalThis.setTimeout(() => {
      idleTimeoutId = undefined;
      if (pendingRuns.size === 0 && initializePromise === undefined) {
        worker?.terminate();
        detachWorker();
      }
    }, idleTimeout);
  }

  function onProgressMessage(message: Extract<GeoSpecRunnerWorkerResponse, { type: 'progress' }>): void {
    const pending = pendingRuns.get(message.requestId);
    if (pending === undefined || pending.expired !== undefined) {
      return;
    }
    pending.progress.apply(message.event);
    if (message.event.type === 'run-start' && pending.abortTimeoutId === undefined) {
      // A project config's testTimeout is known only to the worker, so the budget is re-resolved here.
      if (message.testTimeout !== undefined) {
        pending.runBudget = resolveGeoSpecRunBudget(hostRunBudget, message.testTimeout, hostLimits.maxRunBudget);
      }
      // Waiting behind an earlier run is not this run's work: its budget starts now.
      armRunBudget(message.requestId, pending);
    }
  }

  function onResultMessage(message: Extract<GeoSpecRunnerWorkerResponse, { type: 'result' }>): void {
    const pending = pendingRuns.get(message.requestId);
    if (pending?.expired !== undefined) {
      resolveExpiredRun(message.requestId, message.result);
      return;
    }
    const mayPublish =
      pending !== undefined &&
      !closed &&
      pending.abortTimeoutId === undefined &&
      !pending.signal?.aborted &&
      sessionId !== undefined;
    resolveRun(message.requestId, message.result);
    if (mayPublish && message.result.success) {
      for (const candidate of message.candidates ?? []) {
        void publishCandidate(candidate);
      }
    }
  }

  function onMessage(event: MessageEvent<GeoSpecRunnerWorkerResponse>): void {
    const message = event.data;

    if (message.type === 'telemetry') {
      /* Passed through unchanged; the page validates and the ingest admits. Fire-and-forget. */
      try {
        options.telemetry?.forward(message.entry as RuntimeIngestEntry);
      } catch {
        /* A lost forward is never retried. */
      }
      return;
    }

    if (message.type === 'start-phase') {
      if (message.requestId === initializeRequestId) {
        startPhases.push({ phase: message.phase, elapsed: performance.now() - startBeganAt });
      }
      return;
    }

    if (message.type === 'initialized') {
      if (message.requestId !== initializeRequestId) {
        return;
      }
      sessionId = message.sessionId;
      resolveInitialize?.();
      clearInitialize();
      return;
    }

    if (message.type === 'closed') {
      if (closeRequestId === undefined) {
        // Unsolicited close: the worker went away without a close() request, so
        // fail any in-flight runs instead of leaving their promises unresolved.
        terminateWorker('GeoSpec worker closed unexpectedly.');
        return;
      }
      if (message.requestId !== closeRequestId) {
        return;
      }
      resolveClose?.();
      detachWorker();
      return;
    }

    if (message.type === 'progress') {
      onProgressMessage(message);
      return;
    }

    if (message.type === 'result') {
      onResultMessage(message);
      return;
    }

    if (message.requestId === initializeRequestId) {
      rejectInitialize?.(new Error(message.message));
      worker?.terminate();
      detachWorker();
      return;
    }

    if (pendingRuns.get(message.requestId)?.expired !== undefined) {
      resolveExpiredRun(message.requestId);
      return;
    }
    resolveRun(message.requestId, errorResult(message.message));
  }

  function onError(event: ErrorEvent): void {
    const message = event.message || 'GeoSpec worker crashed.';
    terminateWorker(message);
  }

  const ensureInitialized = async (): Promise<GeoSpecSessionId> => {
    if (closed) {
      throw new Error('GeoSpec worker client is closed.');
    }
    if (sessionId !== undefined) {
      return sessionId;
    }
    if (initializePromise) {
      await initializePromise;
      return requireSessionId();
    }

    try {
      worker = (options.createWorker ?? createBrowserGeoSpecWorker)();
    } catch (error) {
      throw new GeoSpecRunnerUnavailableError(
        error instanceof Error ? error.message : 'GeoSpec worker is unavailable.',
      );
    }
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);

    fileSystemBridge = options.openFileSystemBridge();
    const { port: fileSystemPort } = fileSystemBridge;
    const nextSessionId = generateGeoSpecSessionId();
    const requestId = generateGeoSpecRequestId();
    initializeRequestId = requestId;

    initializePromise = new Promise<void>((resolve, reject) => {
      resolveInitialize = resolve;
      rejectInitialize = reject;
    });
    startBeganAt = performance.now();
    startPhases = [];
    initTimeoutId = globalThis.setTimeout(() => {
      const message = `GeoSpec worker initialization timed out after ${initTimeout}ms (${describeStartPhases(startPhases)}).`;
      terminateWorker(message, new GeoSpecStartTimeoutError(message));
    }, initTimeout);

    try {
      const request: GeoSpecRunnerWorkerRequest = {
        type: 'initialize',
        requestId,
        sessionId: nextSessionId,
        runtimeConfig: options.runtimeConfig,
        fileSystemPort,
        maxWorkUnitLimit: hostLimits.maxWorkUnitLimit,
        maxRunBudget: hostLimits.maxRunBudget,
        ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry.context }),
      };
      worker.postMessage(request, [fileSystemPort]);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'GeoSpec worker failed to start.';
      terminateWorker(message);
      throw new Error(message);
    }

    await initializePromise;
    return requireSessionId();
  };

  const hardResetRun = (requestId: GeoSpecRequestId, message: string): void => {
    if (pendingRuns.get(requestId)?.expired === undefined) {
      resolveRun(requestId, errorResult(message));
    } else {
      resolveExpiredRun(requestId);
    }
    terminateWorker(
      `GeoSpec worker was reset after another run in this session stopped (${message}); this run never finished. Re-run it.`,
    );
  };

  /** Cooperative abort for one run: stop its budget timer, ask the worker, hard-reset after the grace. */
  const abortRunRequest = ({
    requestId,
    activeWorker,
    activeSessionId,
    reason,
  }: Readonly<{
    requestId: GeoSpecRequestId;
    activeWorker: Worker;
    activeSessionId: GeoSpecSessionId;
    reason: string;
  }>): void => {
    const pending = pendingRuns.get(requestId);
    if (!pending || pending.abortTimeoutId !== undefined) {
      return;
    }
    globalThis.clearTimeout(pending.timeoutId);
    try {
      activeWorker.postMessage({
        type: 'abort',
        requestId: generateGeoSpecRequestId(),
        sessionId: activeSessionId,
        targetRequestId: requestId,
        reason,
      } satisfies GeoSpecRunnerWorkerRequest);
    } catch {
      hardResetRun(requestId, reason);
      return;
    }
    pending.abortTimeoutId = globalThis.setTimeout(() => {
      hardResetRun(requestId, reason);
    }, abortGrace);
  };

  /** (Re)start a run's budget from now; on expiry freeze its progress answer and abort it. */
  function armRunBudget(requestId: GeoSpecRequestId, pending: PendingRun): void {
    globalThis.clearTimeout(pending.timeoutId);
    pending.budgetStartedAt = performance.now();
    pending.timeoutId = globalThis.setTimeout(() => {
      const activeWorker = worker;
      const activeSessionId = sessionId;
      pending.expired = {
        success: true,
        ...pending.progress.timedOut({
          budget: pending.runBudget,
          elapsed: performance.now() - pending.budgetStartedAt,
        }),
      };
      if (activeWorker === undefined || activeSessionId === undefined) {
        resolveExpiredRun(requestId);
        return;
      }
      abortRunRequest({ requestId, activeWorker, activeSessionId, reason: createTimeoutMessage(pending.runBudget) });
    }, pending.runBudget);
  }

  /** Let a start nobody waits on any more finish quietly; a worker it leaves with no run idles out. */
  const settleUnwatched = async (start: Promise<string>): Promise<void> => {
    try {
      await start;
      armIdleTimeout();
    } catch {
      /* The failure belongs to no call: whoever starts next makes a fresh attempt. */
    }
  };

  /**
   * One start attempt, given up on as soon as `signal` aborts. The start itself is shared with other calls and is
   * left to finish.
   */
  const startOrAbort = async (signal: AbortSignal | undefined): Promise<GeoSpecSessionId | undefined> => {
    const start = ensureInitialized();
    if (signal === undefined) {
      return start;
    }
    let onAbort = (): void => undefined;
    const aborted = new Promise<undefined>((resolve) => {
      onAbort = () => {
        resolve(undefined);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const startedSessionId = await Promise.race([start, aborted]);
      if (startedSessionId === undefined) {
        void settleUnwatched(start);
      }
      return startedSessionId;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  };

  /**
   * Start the worker for one call: a first attempt, then one more on a fresh worker when it fails. A failed start
   * terminates its worker, so the retry begins from the HTTP and code caches the first attempt filled.
   */
  const startForRun = async (
    signal: AbortSignal | undefined,
  ): Promise<Readonly<{ sessionId: GeoSpecSessionId }> | Readonly<{ failure: RunGeoSpecTestsRpcResult }>> => {
    let lastError: unknown;
    for (let attempt = 0; attempt < geoSpecStartAttempts; attempt++) {
      if (closed) {
        // Before any attempt this is a call on a closed client; after one, the close is what failed it.
        return { failure: errorResult(attempt === 0 ? 'GeoSpec worker client is closed.' : clientClosedMessage) };
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- the retry starts only after the first attempt failed.
        const startedSessionId = await startOrAbort(signal);
        if (startedSessionId === undefined || signal?.aborted) {
          armIdleTimeout();
          return { failure: errorResult(cancelledMessage) };
        }
        return { sessionId: startedSessionId };
      } catch (error) {
        lastError = error;
        if (signal?.aborted) {
          return { failure: errorResult(cancelledMessage) };
        }
        if (error instanceof GeoSpecRunnerUnavailableError) {
          return { failure: errorResult(error.message) };
        }
      }
    }
    return { failure: closed ? errorResult(clientClosedMessage) : startFailureResult(lastError) };
  };

  const warm = (): void => {
    if (closed || sessionId !== undefined || initializePromise !== undefined) {
      return;
    }
    // A failed warm-up is silent: the next run makes its own attempts.
    void settleUnwatched(ensureInitialized());
  };

  const runTests: RpcGeoSpecClient['runTests'] = async (args, context) => {
    if (context?.signal?.aborted) {
      return errorResult(cancelledMessage);
    }
    const overLimit = geoSpecHostLimitProblem(args, hostLimits);
    if (overLimit !== undefined) {
      return { success: false, errorCode: rpcClientErrorCode.validationError, message: overLimit };
    }
    let candidateSharingEnabled = false;
    if (
      !closed &&
      !candidateFetchLimitReached &&
      candidateFetchInFlight === undefined &&
      options.candidateSync !== undefined
    ) {
      const sync = options.candidateSync;
      const fetchCandidates = async (): Promise<void> => {
        try {
          availableCandidates = await sync.fetch();
          candidateSharingEnabled = true;
        } catch (error) {
          if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'FETCH_LIMIT_EXCEEDED') {
            candidateFetchLimitReached = true;
          }
        } finally {
          candidateFetchInFlight = undefined;
        }
      };
      candidateFetchInFlight = fetchCandidates();
    }
    const started = await startForRun(context?.signal);
    if ('failure' in started) {
      return started.failure;
    }
    const activeSessionId = started.sessionId;

    if (!worker) {
      return errorResult('GeoSpec worker is not available.');
    }

    const activeWorker = worker;
    const requestId = generateGeoSpecRequestId();
    return new Promise<RunGeoSpecTestsRpcResult>((resolve) => {
      const abortListener = (): void => {
        abortRunRequest({ requestId, activeWorker, activeSessionId, reason: cancelledMessage });
      };
      const pending: PendingRun = {
        resolve,
        abortListener,
        runBudget: resolveGeoSpecRunBudget(hostRunBudget, args.testTimeout, hostLimits.maxRunBudget),
        budgetStartedAt: performance.now(),
        progress: createGeoSpecRunProgress(),
        ...(context?.signal ? { signal: context.signal } : {}),
      };
      pendingRuns.set(requestId, pending);
      armIdleTimeout();
      armRunBudget(requestId, pending);
      try {
        activeWorker.postMessage({
          type: 'run',
          requestId,
          sessionId: activeSessionId,
          args,
          candidates: candidateSharingEnabled && !closed ? availableCandidates : [],
          candidateSharingEnabled: candidateSharingEnabled && !closed,
        } satisfies GeoSpecRunnerWorkerRequest);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'GeoSpec worker failed to start a test run.';
        hardResetRun(requestId, message);
        return;
      }
      context?.signal?.addEventListener('abort', abortListener, { once: true });
      if (context?.signal?.aborted) {
        abortListener();
      }
    });
  };

  const close = async (): Promise<void> => {
    closed = true;
    rejectInitialize?.(new Error(clientClosedMessage));
    failAllPendingRuns(clientClosedMessage);

    if (!worker) {
      detachWorker();
      return;
    }

    const requestId = generateGeoSpecRequestId();
    closeRequestId = requestId;
    await new Promise<void>((resolve) => {
      resolveClose = resolve;
      const timeoutId = globalThis.setTimeout(() => {
        worker?.terminate();
        detachWorker();
        resolve();
      }, abortGrace);
      const previousResolveClose = resolveClose;
      resolveClose = () => {
        globalThis.clearTimeout(timeoutId);
        previousResolveClose();
      };
      try {
        worker?.postMessage({
          type: 'close',
          requestId,
          ...(sessionId ? { sessionId } : {}),
        } satisfies GeoSpecRunnerWorkerRequest);
      } catch {
        globalThis.clearTimeout(timeoutId);
        worker?.terminate();
        detachWorker();
        resolve();
      }
    });
  };

  return {
    runTests,
    warm,
    close,
  };
};
