/**
 * The file-manager host's composition (app state orchestration charter D4, D6; plan § 4 A1b; rows S17 to S19, S28,
 * S37).
 *
 * {@link createFileManagerHost} closes over what the host's machine must not hold: the shared worker, which the
 * `sharedWorker` child writes as `rootFiles` connects and replaces it (D4), and the workspace telemetry built from the
 * analytics port. It builds every file-manager actor with its root, its backend and the shared worker as input, in
 * place of a `setRoot` and a `resolveInitialBackend` after mount, and owns none of them (D6): `rootFiles` is the
 * runtime's child and the others are leases. An actor built for Home while the backend resolves waits as `pending`,
 * and its builder sends it the backend when the host emits `homeBackendResolved`.
 */
import { createActor, createAsyncLogic, createCallbackLogic } from 'xstate';
import { Topic } from '@taucad/events';
import type { Actor, ActorOptions, ActorRefFrom, AnyActorLogic, EventObject, InputFrom, SnapshotFrom } from 'xstate';
import type { FileSystemBackend } from '@taucad/types';
import { getHomeStorageBackend } from '@taucad/files-ui/filesystem/handle-store';
import type { HomeStorageBackend } from '@taucad/files-ui/filesystem/handle-store';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import type { Analytics } from '#hooks/use-analytics.js';
import { fileManagerMachine, releaseFileManagerResources } from '#machines/file-manager.machine.js';
import type { FileManagerRef } from '#machines/file-manager.machine.types.js';
import { fileManagerHostMachine } from '#runtime/file-manager-host.machine.js';
import { isDesktopTarget } from '#lib/build-target.js';
import { isDesktopSafeMode } from '#runtime/root-configuration.js';
import type { HomeBackendOutcome } from '#runtime/file-manager-host.machine.js';
import { buildWorkspaceTelemetry } from '#utils/workspace-telemetry.utils.js';

/** A file-manager actor the host built. @public */
export type FileManagerActor = Actor<typeof fileManagerMachine>;

/** The host's ref, as the runtime spawned it. @public */
export type FileManagerHostRef = ActorRefFrom<typeof fileManagerHostMachine>;

/** What a file-manager actor is built for. @public */
export type FileManagerSpec = Readonly<
  {
    rootDirectory: string;
    /** The working copy the root serves, by its route key. */
    routeKey?: WorkingCopyId;
    shouldInitializeOnStart?: boolean;
  } & (
    | {
        /** Home's engine, which the host resolves once; the actor waits as `pending` until it does. */
        backend: 'home';
      }
    | { backend: FileSystemBackend }
  )
>;

/** What the host takes from the runtime's options. @public */
export type FileManagerHostPorts = Readonly<{
  /** The product analytics client the workspace telemetry captures through (D15). */
  analytics: Analytics;
  /** Read the Home engine selection; `getHomeStorageBackend` by default. */
  loadHomeBackend?: () => Promise<HomeStorageBackend>;
  /**
   * The engine Home starts on when the read misses its deadline: `node` on the desktop, whose Home is node by build;
   * none on the web, which guesses nothing (row S37) and shows the retry instead. The build's by default.
   */
  deadlineBackend?: HomeStorageBackend;
  /**
   * This page load is in safe mode (D0): every file manager the host builds configures Home alone. The web's
   * `?safe=1` passes it; the desktop shell's `tau.safeMode` sets it by default.
   */
  safeMode?: boolean;
}>;

/** How long the Home read may take before the start stops waiting on it (blueprint D3, B31). Milliseconds. @public */
export const homeBackendDeadlineMilliseconds = 20_000;

/** The failure a missed Home read reports on the web, where nothing may stand in for it. @public */
export const homeBackendDeadlineMessage = "Tau's Home storage selection did not answer in time.";

/** The tree options a built actor shares with the runtime. @public */
export type FileManagerBuildOptions = Pick<ActorOptions<AnyActorLogic>, 'clock' | 'inspect' | 'onRejectedEvent'>;

/** The host's composition. @public */
export type FileManagerHost = Readonly<{
  /** The machine with its backend read and worker watch provided: the runtime's `fileManagerHost` child. */
  logic: typeof fileManagerHostMachine;
  /**
   * The input of `rootFiles`, which the runtime spawns from {@link fileManagerMachine}.
   *
   * @param options - `idle` leaves it unconnected, for a runtime whose page renders no file manager.
   * @returns The input.
   */
  rootFilesInput: (options?: Readonly<{ idle?: boolean }>) => InputFrom<typeof fileManagerMachine>;
  /** The shared worker `rootFiles` holds, once it has one. */
  sharedWorker: () => Worker | undefined;
  /**
   * Listen for the shared worker changing: `rootFiles` connecting, losing its worker, or replacing it (A6c).
   *
   * @param listener - Called after each change, with the new worker or `undefined`.
   * @returns The unsubscribe.
   */
  onSharedWorker: (listener: (worker: Worker | undefined) => void) => () => void;
  /**
   * Build an unstarted file-manager actor for `spec`.
   *
   * @param host - The running host, read for the backend and listened to while it resolves.
   * @param spec - The root, the project and the backend.
   * @param options - The runtime's clock, inspector and rejected-event hook.
   * @returns The actor, and the release of its wait for the backend.
   */
  build: (
    host: FileManagerHostRef,
    spec: FileManagerSpec,
    options: FileManagerBuildOptions,
  ) => Readonly<{ actor: FileManagerActor; dispose: () => void }>;
}>;

/**
 * Compose a file-manager host.
 *
 * @param ports - The analytics client and the Home backend read.
 * @returns The host's logic, the `rootFiles` input, the shared worker and the builder.
 * @public
 */
export function createFileManagerHost({
  analytics,
  loadHomeBackend = getHomeStorageBackend,
  ...ports
}: FileManagerHostPorts): FileManagerHost {
  const safeMode = ports.safeMode === true || isDesktopSafeMode();
  const deadlineBackend = 'deadlineBackend' in ports ? ports.deadlineBackend : isDesktopTarget() ? 'node' : undefined;
  let sharedWorker: Worker | undefined;
  const sharedWorkerChanges = new Topic<Worker | undefined>({ name: 'fileManagerHost.sharedWorker' });
  const setSharedWorker = (worker: Worker | undefined): void => {
    if (worker === sharedWorker) {
      return;
    }
    sharedWorker = worker;
    sharedWorkerChanges.emit(worker);
  };
  const telemetry = buildWorkspaceTelemetry(analytics);

  const loadBackend = createAsyncLogic<HomeBackendOutcome>({
    run: async ({ signal }) => {
      /* A read that never settles (a database open that fires no event, B31) must not hold the start: at the
       * deadline the desktop starts Home on node, its engine by build, and the web guesses nothing and offers the
       * retry (row S37). The bound is page time, not the runtime's clock, which stays free of timers until a session
       * arms one. */
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<HomeBackendOutcome>((resolve) => {
        timer = setTimeout(() => {
          resolve(
            deadlineBackend === undefined
              ? { status: 'failed', message: homeBackendDeadlineMessage }
              : { status: 'resolved', backend: deadlineBackend },
          );
        }, homeBackendDeadlineMilliseconds);
      });
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
      });
      const read = (async (): Promise<HomeBackendOutcome> => {
        try {
          return { status: 'resolved', backend: await loadHomeBackend() };
        } catch (error) {
          /* Keep the page mounted and offer the retry; never select a fallback engine. */
          return { status: 'failed', message: error instanceof Error ? error.message : String(error) };
        }
      })();
      try {
        return await Promise.race([read, deadline]);
      } finally {
        clearTimeout(timer);
      }
    },
  });

  const watchSharedWorker = createCallbackLogic<EventObject, { rootFiles: FileManagerRef }>(({ input }) => {
    const observe = (snapshot: SnapshotFrom<typeof fileManagerMachine>): void => {
      setSharedWorker(snapshot.context.worker);
    };
    const subscription = input.rootFiles.subscribe(observe);
    observe(input.rootFiles.getSnapshot());
    return () => {
      subscription.unsubscribe();
      setSharedWorker(undefined);
    };
  });

  const inputFor = (
    spec: FileManagerSpec,
    backend: FileSystemBackend | undefined,
    worker: Worker | undefined,
  ): InputFrom<typeof fileManagerMachine> => ({
    rootDirectory: spec.rootDirectory,
    shouldInitializeOnStart: spec.shouldInitializeOnStart ?? true,
    routeKey: spec.routeKey,
    sharedWorker: worker,
    onExternalPollTelemetry: telemetry.workspaceExternalPoll,
    onRootSkipped: telemetry.workspaceRootSkipped,
    safeMode,
    ...(backend === undefined ? { backendResolution: 'pending' } : { initialBackend: backend }),
  });

  return {
    logic: fileManagerHostMachine.provide({
      actors: { loadHomeBackend: loadBackend, sharedWorker: watchSharedWorker },
    }),
    rootFilesInput: ({ idle = false } = {}) =>
      inputFor({ rootDirectory: '/', backend: 'home', shouldInitializeOnStart: !idle }, undefined, undefined),
    sharedWorker: () => sharedWorker,
    onSharedWorker: (listener) => sharedWorkerChanges.subscribe(listener),
    build: (host, spec, options) => {
      const resolved = spec.backend === 'home' ? selectHomeBackend(host.getSnapshot()) : spec.backend;
      const actor = createActor(fileManagerMachine, { ...options, input: inputFor(spec, resolved, sharedWorker) });
      /* The store stops the actor before it disposes, and `stop()` runs no `exit`: release what the stopped actor's
       * context still holds, its own worker among it. */
      const release = (): void => {
        releaseFileManagerResources(actor.getSnapshot().context);
      };
      if (resolved !== undefined) {
        return { actor, dispose: release };
      }
      /* Built while Home resolves: the host's emit is this actor's `resolveInitialBackend` (row S17). */
      const subscription = host.on('homeBackendResolved', ({ backend }) => {
        subscription.unsubscribe();
        actor.send({ type: 'resolveInitialBackend', backend });
      });
      return {
        actor,
        dispose: () => {
          subscription.unsubscribe();
          release();
        },
      };
    },
  };
}

/** The host's snapshot. @public */
export type FileManagerHostSnapshot = SnapshotFrom<typeof fileManagerHostMachine>;

/**
 * Home's engine, once the host resolved it.
 *
 * @param snapshot - The host's snapshot.
 * @returns The engine, or `undefined` while it resolves or after it failed.
 * @public
 */
export const selectHomeBackend = (snapshot: FileManagerHostSnapshot): HomeStorageBackend | undefined =>
  snapshot.matches('resolved') ? snapshot.context.backend : undefined;

/**
 * Why Home's engine could not be read, when it could not.
 *
 * @param snapshot - The host's snapshot.
 * @returns The failure's message, or `undefined` unless the host is in `failed`.
 * @public
 */
export const selectHomeBackendFailure = (snapshot: FileManagerHostSnapshot): string | undefined =>
  snapshot.matches('failed') ? snapshot.context.error : undefined;

/**
 * Whether the shared file-manager worker is up: `rootFiles`' own, never a report another actor could forge (MC-R15).
 *
 * @param snapshot - `rootFiles`' snapshot.
 * @returns Whether `rootFiles` holds a worker.
 * @public
 */
export const selectSharedWorkerPresent = (snapshot: SnapshotFrom<typeof fileManagerMachine>): boolean =>
  snapshot.context.worker !== undefined;

/**
 * The host's first fault, if any (D23).
 *
 * @param snapshot - The host's snapshot.
 * @returns The fault's message.
 * @public
 */
export const selectFileManagerHostFault = (snapshot: FileManagerHostSnapshot): string | undefined =>
  snapshot.context.fault;
