// @vitest-environment node
/*
 * The 16 ms line of the host build (BRep WGSL blueprint, W41) from cold. This file is its own worker and its first test
 * loads its first table, so the browser's compiler has seen none of the code that chooses the grids, as on a page's
 * first table.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  brepTableSliceMilliseconds,
  loadBrepTable,
  loadBrepTableInSlices,
} from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTableLoad } from '#graphics/three/materials/brep-table-pack.js';
import { bezierRecord, bezierTable, sweptNet } from '#graphics/three/materials/brep-table.test-utils.js';

/** A worm gear's shape: 150 faces of 560 degree (6, 3) patches, 2.35 million poles, one grid a patch. */
const manyPatches = (): Uint8Array<ArrayBuffer> => {
  const net = sweptNet(0.002);
  const nets = Array.from({ length: 560 }, () => net);
  return new Uint8Array(bezierTable(bezierRecord([6, 3], nets).words, 150).bytes);
};

/** This thread's CPU time in milliseconds: what the build costs, without what else the machine runs. */
const threadMilliseconds = (): number => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

describe('loadBrepTableInSlices', () => {
  it('should hold the thread for less than 16 ms a slice on a first table of 84,000 patches', () => {
    const bytes = manyPatches();
    const waiting: Array<() => void> = [];
    const onLoad = vi.fn<(load: BrepTableLoad) => void>();
    const later = (resume: () => void): (() => void) => {
      waiting.push(resume);
      return () => undefined;
    };

    // The first slice reads and validates, then stops: that is longer than a slice for 40 MB.
    loadBrepTableInSlices(bytes, {}, onLoad, {
      now: threadMilliseconds,
      later,
    });
    const slices: number[] = [];
    for (let resume = waiting.pop(); resume !== undefined; resume = waiting.pop()) {
      const started = threadMilliseconds();
      resume();
      slices.push(threadMilliseconds() - started);
    }
    console.info(`84,000 patches, slices from cold: ${slices.map((slice) => slice.toFixed(1)).join(' ')} ms`);

    expect(onLoad).toHaveBeenCalledOnce();
    const load = onLoad.mock.calls[0]![0];
    expect(load.ok && load.pack.counts.grids).toBe(84_000);
    expect(slices.length).toBeGreaterThan(1);
    expect(Math.max(...slices)).toBeLessThan(16);
  });

  it('should load a table that fits one slice before it returns, to the same pack as loadBrepTable', () => {
    const bytes = new Uint8Array(bezierTable(bezierRecord([6, 3], [sweptNet(1), sweptNet(2)]).words, 3).bytes);
    const onLoad = vi.fn<(load: BrepTableLoad) => void>();
    const later = vi.fn<(resume: () => void) => () => void>();
    loadBrepTableInSlices(bytes, {}, onLoad, { now: () => 0, later });
    const [load, whole] = [onLoad.mock.calls[0]![0], loadBrepTable(bytes)];

    expect(later).not.toHaveBeenCalled();
    expect(load.ok && whole.ok && [load.pack.host, load.pack.words, load.pack.counts]).toEqual(
      whole.ok && [whole.pack.host, whole.pack.words, whole.pack.counts],
    );
  });

  it('should drop a load cancelled between two slices', () => {
    const bytes = new Uint8Array(bezierTable(bezierRecord([6, 3], [sweptNet(1)]).words, 3).bytes);
    const onLoad = vi.fn<(load: BrepTableLoad) => void>();
    // Every reading of the clock is a slice later, so every step waits for the next frame.
    let clock = 0;
    const waiting = new Set<() => void>();
    const cancel = loadBrepTableInSlices(bytes, {}, onLoad, {
      now() {
        clock += brepTableSliceMilliseconds;
        return clock;
      },
      later(resume) {
        waiting.add(resume);
        return () => waiting.delete(resume);
      },
    });
    expect(waiting.size).toBe(1);
    cancel();

    expect(waiting.size).toBe(0);
    expect(onLoad).not.toHaveBeenCalled();
  });

  it('should report a load that throws in a later slice as a refusal, and stop', () => {
    const bytes = new Uint8Array(bezierTable(bezierRecord([6, 3], [sweptNet(1)]).words, 3).bytes);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onLoad = vi.fn<(load: BrepTableLoad) => void>();
    let clock = 0;
    const waiting: Array<() => void> = [];
    loadBrepTableInSlices(bytes, {}, onLoad, {
      now() {
        clock += brepTableSliceMilliseconds;
        return clock;
      },
      later(resume) {
        waiting.push(resume);
        return () => undefined;
      },
    });
    expect(onLoad).not.toHaveBeenCalled();

    // The table is read and validated; the machine then has no memory for its blocks.
    const failure = new RangeError('Array buffer allocation failed');
    const allocate = vi.spyOn(globalThis, 'Uint32Array').mockImplementation(function fail() {
      throw failure;
    });
    try {
      for (let resume = waiting.pop(); resume !== undefined; resume = waiting.pop()) {
        resume();
      }
    } finally {
      allocate.mockRestore();
    }

    expect(onLoad).toHaveBeenCalledOnce();
    expect(onLoad.mock.calls[0]![0]).toMatchObject({
      ok: false,
      refusal: { code: 'BREP_TABLE_LOAD_FAILED', message: 'loading it failed: Array buffer allocation failed' },
    });
    expect(logged).toHaveBeenCalledWith(expect.any(String), failure);
    logged.mockRestore();
  });
});
