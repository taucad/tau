import { desktopFieldSampling } from '@taucad/files-ui/filesystem/desktop-bridge';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import { createModuleWorker } from '@taucad/ui-core/lib/worker-factory';
import { desktopFieldSamplingChannels } from '@taucad/types/desktop-field-sampling';

/** The port and worker seams, injectable for tests. */
export type DesktopFieldSamplingOptions = Readonly<{
  /** Await the next kernel utility's channel relayed into this document. */
  awaitPort?: () => Promise<MessagePort>;
  /** The dedicated worker that samples on this window's GPU; `onCodeLoadFailure` lets the next channel start another. */
  createWorker?: (onCodeLoadFailure: () => void) => Worker;
}>;

/** The relayed-port listener, loaded only on the desktop build; each call listens before it returns. */
const loadRelayedPort = async (): Promise<() => Promise<MessagePort>> => {
  const { awaitElectronRelayedPort } = await loadCode(async () => import('@taucad/runtime/electron/renderer'), {
    optional: true,
  });
  return async () => awaitElectronRelayedPort(desktopFieldSamplingChannels.port, () => true);
};

const fieldSamplerWorker = (onCodeLoadFailure: () => void): Worker =>
  createModuleWorker(
    () => new Worker(new URL('../workers/field-sampler.worker.ts', import.meta.url), { type: 'module' }),
    { name: 'field-sampler', onCodeLoadFailure },
  );

/**
 * Serve field sampling from this window on Tau Desktop (go-live FLD-5): the kernel utilities have no WebGPU, so their
 * WGSL mesher opens each job on this window's GPU. Main brokers one direct channel per utility; each arrives here as a
 * relayed port and goes to one dedicated worker, which starts with the first channel and samples off the main thread.
 *
 * @param options - Test seams.
 * @returns Stop serving: the worker ends, which closes every channel and refuses the utilities' open jobs.
 */
export const serveDesktopFieldSampling = (options: DesktopFieldSamplingOptions = {}): (() => void) => {
  const bridge = desktopFieldSampling();
  if (bridge === undefined) {
    return () => undefined;
  }
  const createWorker = options.createWorker ?? fieldSamplerWorker;
  let stopped = false;
  let worker: Worker | undefined;
  /** Channels waiting for the worker to run; `undefined` once it does. A port sent to a worker that never runs never closes. */
  let held: MessagePort[] | undefined;
  let stopServing: (() => void) | undefined;

  /** Close every held channel, which refuses its utility's open jobs. */
  const closeHeld = (): void => {
    for (const port of held ?? []) {
      port.close();
    }
    held = undefined;
  };
  const start = (): Worker => {
    // It never ran: refuse what waits for it, and let the next channel start a new worker rather than ask this one again.
    const fail = (): void => {
      if (worker === started && held !== undefined) {
        started.terminate();
        worker = undefined;
        closeHeld();
      }
    };
    const started = createWorker(fail);
    held = [];
    // An error thrown while its module runs is not a code load failure, so the factory does not report it.
    started.addEventListener('error', fail);
    started.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
      if (worker !== started || (data as { readonly kind?: unknown } | undefined)?.kind !== 'ready') {
        return;
      }
      for (const port of held ?? []) {
        started.postMessage({ kind: 'port' }, [port]);
      }
      held = undefined;
    });
    return started;
  };
  const accept = (port: MessagePort): void => {
    if (stopped) {
      port.close();
      return;
    }
    worker ??= start();
    if (held === undefined) {
      worker.postMessage({ kind: 'port' }, [port]);
    } else {
      held.push(port);
    }
  };
  const next = async (awaitPort: () => Promise<MessagePort>): Promise<void> => {
    if (stopped) {
      return;
    }
    const pending = awaitPort();
    // Listen before offering to serve, so the first channel cannot arrive unheard.
    stopServing ??= bridge.serve();
    accept(await pending);
    await next(awaitPort);
  };
  const run = async (): Promise<void> => {
    let { awaitPort } = options;
    try {
      awaitPort ??= await loadRelayedPort();
    } catch {
      // The relay never loaded: this window does not serve, and the utilities refuse meshes with GPU_UNAVAILABLE.
      return;
    }
    await next(awaitPort);
  };
  // async-iife: bootstrap -- the accept loop lives as long as this window serves.
  void run();

  return () => {
    stopped = true;
    stopServing?.();
    closeHeld();
    worker?.terminate();
    worker = undefined;
  };
};
