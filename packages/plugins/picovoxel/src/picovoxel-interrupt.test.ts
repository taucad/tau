/* oxlint-disable typescript/no-unsafe-assignment -- Vitest asymmetric matchers are typed as any. */
/**
 * BP-8: a build's interrupt epoch on real PicoVoxel modules. Its abort cancels the epoch, so the next interruptible
 * call stops at its first check; on the multi artifact a cancel from another thread stops a call in flight, keeps the
 * operand unchanged, and leaves the next call's bytes equal to an uninterrupted one.
 */
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPicoRuntime as createSerialRuntime } from 'picovoxel';
import { createPicoRuntime as createMultiRuntime } from 'picovoxel/multi';
import type { Pico, PicoRuntime, Voxels } from 'picovoxel';
import { beginBuildInterrupt, isInterrupted } from '#picovoxel-interrupt.js';

const interrupted = expect.objectContaining({ name: 'PicoError', code: 'PICO_INTERRUPTED' });

/**
 * The digest of one grid's VDB bytes, with the header's fresh UUID (bytes 21 to 57) zeroed.
 *
 * @param pico - The session that holds the grid.
 * @param voxels - The grid.
 * @returns A SHA-256 hex digest.
 */
const digest = (pico: Pico, voxels: Voxels): string => {
  const file = pico.createVdb();
  try {
    file.add(voxels);
    const bytes = file.toBytes();
    bytes.fill(0, 21, 57);
    return createHash('sha256').update(bytes).digest('hex');
  } finally {
    file.dispose();
  }
};

describe('picovoxel build interrupt (serial)', () => {
  let runtime: PicoRuntime;
  let pico: Pico;

  beforeAll(async () => {
    runtime = await createSerialRuntime();
    pico = await runtime.createPico({ voxelSize: 1 });
  });

  afterAll(() => {
    pico.dispose();
    runtime.dispose();
  });

  it('should cancel the epoch when the build aborts, so its next interruptible call stops and keeps its operand', () => {
    const sphere = pico.createVoxels({ shape: 'sphere', radius: 4 });
    const before = digest(pico, sphere);
    const controller = new AbortController();
    beginBuildInterrupt(pico, controller.signal);
    controller.abort();
    expect(() => sphere.offset({ distance: 1 })).toThrow(interrupted);
    expect(digest(pico, sphere)).toBe(before);
    sphere.dispose();
  });

  it('should cancel at once for a build that starts aborted', () => {
    const sphere = pico.createVoxels({ shape: 'sphere', radius: 4 });
    beginBuildInterrupt(pico, AbortSignal.abort());
    expect(() => sphere.offset({ distance: 1 })).toThrow(interrupted);
    sphere.dispose();
  });

  it('should leave a later build running when an earlier build aborts after it began', () => {
    const sphere = pico.createVoxels({ shape: 'sphere', radius: 4 });
    const earlier = new AbortController();
    const earlierBuild = beginBuildInterrupt(pico, earlier.signal);
    const later = beginBuildInterrupt(pico, new AbortController().signal);
    // One module, one set of words: the later build opens the next epoch on them.
    expect(later.words).toEqual(earlierBuild.words);
    expect(later.epoch).toBe(earlierBuild.epoch + 1);
    // The earlier build's listener is still attached; its late cancel never reaches the later epoch.
    earlier.abort();
    sphere.offset({ distance: 1 }).dispose();
    sphere.dispose();
  });

  it('should report serial words as unshared, so a cancel lands only between calls', () => {
    const interrupt = beginBuildInterrupt(pico, new AbortController().signal);
    expect(interrupt.shared).toBe(false);
  });

  it('should recognise only a PicoError with code PICO_INTERRUPTED', () => {
    expect(isInterrupted(Object.assign(new Error('stopped'), { name: 'PicoError', code: 'PICO_INTERRUPTED' }))).toBe(
      true,
    );
    expect(isInterrupted(Object.assign(new Error('full'), { name: 'PicoError', code: 'PICO_OUT_OF_MEMORY' }))).toBe(
      false,
    );
    expect(isInterrupted(Object.assign(new Error('stopped'), { code: 'PICO_INTERRUPTED' }))).toBe(false);
    expect(isInterrupted({ name: 'PicoError', code: 'PICO_INTERRUPTED' })).toBe(false);
  });
});

describe('picovoxel build interrupt (multi)', () => {
  let runtime: PicoRuntime;
  let pico: Pico;

  beforeAll(async () => {
    runtime = await createMultiRuntime();
    pico = await runtime.createPico({ voxelSize: 0.5 });
  });

  afterAll(() => {
    pico.dispose();
    runtime.dispose();
  });

  it('should stop a running offset from another thread, keep its operand, and rerun it to the uninterrupted bytes', async () => {
    const sphere = pico.createVoxels({ shape: 'sphere', radius: 25 });
    const before = digest(pico, sphere);
    const interrupt = beginBuildInterrupt(pico, new AbortController().signal);
    expect(interrupt.shared).toBe(true);
    // The canceller waits on `start`, which this thread raises just before the call, then cancels the build's epoch
    // through the shared words while this thread is blocked in the call.
    const start = new Int32Array(new SharedArrayBuffer(4));
    const canceller = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads');
       import(workerData.url).then(({ cancelInterrupt }) => {
         parentPort.postMessage('ready');
         Atomics.wait(workerData.start, 0, 0);
         cancelInterrupt(workerData.words, workerData.epoch);
         parentPort.postMessage('cancelled');
       });`,
      {
        eval: true,
        workerData: {
          url: import.meta.resolve('picovoxel/interrupt'),
          words: interrupt.words,
          epoch: interrupt.epoch,
          start,
        },
      },
    );
    const messages: string[] = [];
    const cancelled = new Promise<void>((resolve) => {
      canceller.on('message', (message: string) => {
        messages.push(message);
        if (message === 'cancelled') {
          resolve();
        }
      });
    });
    await expect.poll(() => messages).toContain('ready');

    Atomics.store(start, 0, 1);
    Atomics.notify(start, 0);
    const stoppedAt = performance.now();
    expect(() => sphere.offset({ distance: 3 })).toThrow(interrupted);
    /** Milliseconds. */
    const stopped = performance.now() - stoppedAt;
    await cancelled;
    await canceller.terminate();
    expect(digest(pico, sphere)).toBe(before);

    // A new build's epoch is not cancelled: the same call runs to completion, and its bytes equal a cold run's.
    beginBuildInterrupt(pico, new AbortController().signal);
    const fullAt = performance.now();
    const rerun = sphere.offset({ distance: 3 });
    /** Milliseconds. */
    const full = performance.now() - fullAt;
    const cold = pico.createVoxels({ shape: 'sphere', radius: 25 });
    const reference = cold.offset({ distance: 3 });
    expect(digest(pico, rerun)).toBe(digest(pico, reference));
    // The stop landed inside the call, not after it.
    expect(stopped).toBeLessThan(full / 2);
    for (const grid of [sphere, rerun, cold, reference]) {
      grid.dispose();
    }
  }, 120_000);
});
