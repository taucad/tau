/**
 * In-call cancellation for PicoVoxel builds (BP-8): each build opens an epoch on its session's interrupt words, and a
 * cancel of that epoch stops a running offset, voxelize or mesh call at its next check instead of after it returns.
 *
 * The words belong to the module, not the session: every session one runtime made shares them and one epoch counter,
 * so a build opens its own epoch. Opening an epoch moves the cancel word up to the one before it, so a late cancel of
 * an earlier build's epoch never reaches a later build, and a build need not stop listening for its abort. The build's abort signal cancels its epoch,
 * which lands between calls on any host. A stop inside a call needs a cancel from another thread while the worker is
 * blocked in it: on the multi artifact the words live in shared memory, and `words` is what that thread is handed.
 */
import { createInterrupt } from 'picovoxel/interrupt';
import type { InterruptWords, PicoInterrupt } from 'picovoxel/interrupt';
import { checkAbort } from '@taucad/runtime/kernel';
import type { Pico } from 'picovoxel';

/** One build's interrupt epoch on its session's module. */
export type BuildInterrupt = {
  /** The module's interrupt words, for a thread that cancels while the build's thread is blocked in a call. */
  readonly words: InterruptWords;
  /** True when `words` is shared memory, so a cancel from another thread stops a call in flight. */
  readonly shared: boolean;
  /** The epoch the build's interruptible calls capture. */
  readonly epoch: number;
};

/** One interrupt control per module: its words and epoch counter are the module's. */
const controls = new WeakMap<Pico['module'], PicoInterrupt>();

/**
 * Open an interrupt epoch for one build on `session`'s module and cancel it when `signal` aborts.
 *
 * @param session - Any session of the module the build runs on; every session of that module shares its words.
 * @param signal - Aborts when a newer render supersedes the build.
 * @returns The build's epoch and its words.
 */
export const beginBuildInterrupt = (session: Pico, signal: AbortSignal): BuildInterrupt => {
  let control = controls.get(session.module);
  if (control === undefined) {
    control = createInterrupt(session);
    controls.set(session.module, control);
  }
  const epoch = control.begin();
  const opened = control;
  const cancel = (): void => {
    opened.cancel(epoch);
  };
  if (signal.aborted) {
    cancel();
  } else {
    signal.addEventListener('abort', cancel, { once: true });
  }
  return { words: control.words, shared: control.shared, epoch };
};

/**
 * Whether `error` is a PicoVoxel call stopped through its epoch.
 *
 * @param error - A thrown value.
 * @returns True for a `PicoError` with code `PICO_INTERRUPTED`.
 */
export const isInterrupted = (error: unknown): boolean =>
  error instanceof Error && error.name === 'PicoError' && (error as { code?: unknown }).code === 'PICO_INTERRUPTED';

/**
 * Run one PicoVoxel call and report a stop through its build's epoch as the framework reports a superseded render:
 * the framework's own check throws its cancellation error. An interrupt it does not name is rethrown as a failure.
 *
 * @param call - The routed facade call.
 * @returns What `call` returns.
 */
export const stoppedAsSuperseded = <Value>(call: () => Value): Value => {
  try {
    return call();
  } catch (error) {
    if (isInterrupted(error)) {
      checkAbort();
    }
    throw error;
  }
};
