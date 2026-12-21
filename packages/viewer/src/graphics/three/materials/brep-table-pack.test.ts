// @vitest-environment node
/* oxlint-disable no-bitwise -- The host block's grid words pack two 16-bit halves. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { faceKind, readFaceTable } from '@taucad/brep-table-core';
import {
  brepGridMaxSplit,
  brepGridSplit,
  loadBrepTable,
  packBrepTable,
} from '#graphics/three/materials/brep-table-pack.js';
import {
  brepHostDrawWords,
  brepHostGridWords,
  brepHostTransformWords,
} from '#graphics/three/materials/brep-table-wgsl.js';

const fixtures = fileURLToPath(new URL('../../../../../core/brep-table/src/fixtures/', import.meta.url));

const bench = fileURLToPath(new URL('../../../bench/brep-gh/fixtures/', import.meta.url));

const read = (path: string): Uint8Array<ArrayBuffer> => new Uint8Array(gunzipSync(readFileSync(`${fixtures}${path}`)));
const readBench = (name: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(gunzipSync(readFileSync(`${bench}${name}.table.bin.gz`)));

const loaded = (path: string) => {
  const load = loadBrepTable(read(path));
  if (!load.ok) {
    throw new Error(load.refusal.detail);
  }
  return load.pack;
};

describe('loadBrepTable', () => {
  it('should pack the surface block unchanged and one draw for each analytic face of each drawn instance', () => {
    const pack = loaded('tables/hollow-box.tft1.gz');

    expect([...pack.words.subarray(0, pack.wordCount)]).toEqual([...pack.table.surfaceBlock]);
    expect(pack.counts).toEqual({
      faces: 19,
      draws: 19,
      analyticDraws: 19,
      grids: 0,
      gridLevels: [0, 0, 0, 0, 0],
      deferredFaces: 0,
      instances: 1,
      drawnInstances: 1,
    });
    expect(pack.host[0]).toBe(19);
    expect([...pack.host.subarray(pack.host[2], pack.host[2]! + brepHostDrawWords)]).toEqual([0, 0, 0, 0]);
  });

  it('should leave out operand instances and write each transform with its inverse', () => {
    const booleans = loaded('corpus/positive/booleans-control.tft1.gz');
    const posed = loaded('corpus/positive/posed-instance.tft1.gz');

    expect(booleans.counts.instances).toBe(3);
    expect(booleans.counts.drawnInstances).toBe(1);
    expect(posed.counts).toMatchObject({ draws: 12, drawnInstances: 2 });
    // Transform then inverse: the composition is the identity at a sample point.
    const floats = new Float32Array(posed.host.buffer);
    const base = posed.host[3]! + brepHostTransformWords;
    const apply = (at: number, p: readonly number[]): number[] =>
      [0, 1, 2].map(
        (axis) =>
          floats[at + axis]! * p[0]! +
          floats[at + 3 + axis]! * p[1]! +
          floats[at + 6 + axis]! * p[2]! +
          floats[at + 9 + axis]!,
      );
    const point = [1, 2, 3];
    const there = apply(base, point);

    expect(there).not.toEqual(point);
    for (const [axis, value] of apply(base + 12, there).entries()) {
      expect(value).toBeCloseTo(point[axis]!, 5);
    }
  });

  it.each(['magic-invalid', 'face-kind-unknown', 'loop-open', 'section-out-of-range'])(
    'should refuse %s with BREP_TABLE_INVALID and the first code of the validator',
    (name) => {
      const load = loadBrepTable(read(`corpus/negative/${name}.tft1.gz`));

      expect(load.ok).toBe(false);
      expect(load.ok ? undefined : load.refusal.code).toBe('BREP_TABLE_INVALID');
      expect(load.ok ? undefined : load.refusal.detail).toMatch(/^TABLE_/u);
      expect(load.ok ? undefined : load.refusal.detail).toBe(load.ok ? undefined : load.refusal.issues[0]?.code);
    },
  );

  it('should refuse a table over the host budget with TABLE_OVER_BUDGET', () => {
    const load = loadBrepTable(read('tables/hollow-box.tft1.gz'), {
      budgetBytes: 1024,
    });

    expect(load.ok ? undefined : load.refusal).toMatchObject({
      code: 'TABLE_OVER_BUDGET',
      detail: 'TABLE_OVER_BUDGET',
    });
  });

  it('should budget the bound size of the word block, a power of two, not the bytes in use', () => {
    const bytes = read('tables/hollow-box.tft1.gz');
    const { words, table } = loaded('tables/hollow-box.tft1.gz');

    expect(words.byteLength).toBeGreaterThan(table.surfaceBlock.byteLength);
    expect(loadBrepTable(bytes, { budgetBytes: table.surfaceBlock.byteLength }).ok).toBe(false);
    expect(loadBrepTable(bytes, { limits: { maxStorageBufferBindingSize: table.surfaceBlock.byteLength } }).ok).toBe(
      false,
    );
    expect(loadBrepTable(bytes, { limits: { maxBufferSize: words.byteLength - 4 } }).ok).toBe(false);
    expect(loadBrepTable(bytes, { budgetBytes: words.byteLength }).ok).toBe(true);
  });

  it.each([
    [
      'no storage buffer in the fragment stage',
      { maxStorageBuffersPerShaderStage: 8, maxStorageBuffersInFragmentStage: 0 },
    ],
    ['one in the vertex stage', { maxStorageBuffersPerShaderStage: 8, maxStorageBuffersInVertexStage: 1 }],
    ['one a stage', { maxStorageBuffersPerShaderStage: 1 }],
  ])('should refuse a device with %s with TABLE_OVER_BUDGET, so the mesh view stays', (_, limits) => {
    const load = loadBrepTable(read('tables/hollow-box.tft1.gz'), { limits });

    expect(load.ok ? undefined : load.refusal.detail).toBe('TABLE_OVER_BUDGET');
  });

  it('should accept a device with two storage buffers in each stage', () => {
    const load = loadBrepTable(read('tables/hollow-box.tft1.gz'), {
      limits: {
        maxStorageBuffersPerShaderStage: 8,
        maxStorageBuffersInVertexStage: 2,
        maxStorageBuffersInFragmentStage: 2,
        maxStorageBufferBindingSize: 128 * 2 ** 20,
      },
    });

    expect(load.ok).toBe(true);
  });

  it.each([
    ['gridfinity-box', 118, 4],
    ['bottle', 58, 2],
    ['wavy-vase', 3, 28],
    ['helical-gear', 8, 192],
  ])(
    'should pack %s with its analytic draws first, then its Bézier sets with their evaluated grids (W41)',
    (name, analytic, bezier) => {
      const load = loadBrepTable(readBench(name));
      if (!load.ok) {
        throw new Error(load.refusal.message);
      }
      const { host, counts, table } = load.pack;
      const faces = table.words(0, 'faces');
      const kindOf = (draw: number): number => faces[host[host[2]! + draw * brepHostDrawWords + 2]! * 16]!;

      expect(counts).toMatchObject({ analyticDraws: analytic, draws: analytic + bezier, deferredFaces: 0 });
      expect(host[4]).toBe(analytic);
      expect(Array.from({ length: counts.draws }, (_, draw) => kindOf(draw) === faceKind.bezierSet)).toEqual(
        Array.from({ length: counts.draws }, (_, draw) => draw >= analytic),
      );
      // Every grid names a Bézier-set draw, a patch of its record, and a cell inside its split.
      expect(host[5]).toBe(counts.grids);
      expect(host[6]! + counts.grids * brepHostGridWords).toBe(host.length);
      const surfaces = table.words(0, 'surfaces');
      const covered = new Set<number>();
      for (let grid = 0; grid < counts.grids; grid++) {
        const [draw, patch, cell, split] = host.subarray(host[6]! + grid * brepHostGridWords);
        const face = host[host[2]! + draw! * brepHostDrawWords + 2]!;
        const [su, sv] = [split! & 0xff_ff, split! >>> 16];
        covered.add(draw!);

        expect(draw).toBeGreaterThanOrEqual(analytic);
        expect(patch).toBeLessThan(surfaces[faces[face * 16 + 1]! + 15]!);
        expect([cell! & 0xff_ff, cell! >>> 16]).toSatisfy(([i, j]: number[]) => i! < su && j! < sv);
      }
      expect(covered.size).toBe(bezier);
      // Level by level: the host block's level counts add up, and a face's grids all sit in one level's range.
      expect([...host.subarray(7, 12)]).toEqual(counts.gridLevels);
      expect(counts.gridLevels.reduce((sum, count) => sum + count, 0)).toBe(counts.grids);
    },
  );

  it('should split a flat patch once and a bent one more, within the chord and the cap', () => {
    // One degree (2, 1) patch: a parabolic arch 100 mm across, 50 mm high, extruded 10 mm in y; then the same flat.
    const record = (height: number): { words: Uint32Array; floats: Float32Array } => {
      const floats = new Float32Array(16 + 4 + 4 * 6);
      floats.set([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
      const words = new Uint32Array(floats.buffer);
      words.set([2, 1, 0, 1], 12);
      floats.set([0, 1, 0, 1], 16);
      const poles = [
        [0, 0, 0],
        [50, 0, height],
        [100, 0, 0],
        [0, 10, 0],
        [50, 10, height],
        [100, 10, 0],
      ];
      for (const [index, pole] of poles.entries()) {
        floats.set([...pole, 1], 20 + index * 4);
      }
      return { words, floats };
    };
    const flat = record(0);
    const arch = record(100);

    const low = record(0.1);

    // Flat: one cell. The 0.1 mm arch: |S''| = 2 · |2 · 0.1 mm| = 0.4 mm, cells ≥ sqrt(0.4 / (4 · 0.01)) = 3.2, so the
    // 4-cell level and no split.
    expect(brepGridSplit(flat.words, flat.floats, 0, 0.01)).toEqual([1, 1, 1]);
    expect(brepGridSplit(low.words, low.floats, 0, 0.01)).toEqual([4, 1, 1]);
    // The 100 mm arch: |S''| = 400 mm, cells ≥ 100, so 7 sub-patches of 16 cells along u.
    expect(brepGridSplit(arch.words, arch.floats, 0, 0.01)).toEqual([16, 7, 1]);
    expect(brepGridSplit(arch.words, arch.floats, 0, 1e-9)).toEqual([16, brepGridMaxSplit, 1]);
  });

  it('should build the grids of the largest freeform bench tables within 16 ms a structure', () => {
    const timings: Record<string, number> = {};
    for (const name of ['wavy-vase', 'helical-gear', 'spur-gearbox', 'heat-exchanger']) {
      const read = readFaceTable(readBench(name));
      if (!read.ok) {
        throw new Error(name);
      }
      packBrepTable(read.value);
      const started = performance.now();
      for (let round = 0; round < 5; round++) {
        packBrepTable(read.value);
      }
      timings[name] = (performance.now() - started) / 5;
    }

    // The whole pack (the block copies, draws, transforms and the grid split), well within the charter's 16 ms.
    expect(Math.max(...Object.values(timings))).toBeLessThan(16);
  });

  it('should refuse a parametric artifact until the artifact reader reads it', () => {
    const bytes = new Uint8Array(32);
    new DataView(bytes.buffer).setUint32(0, 0x30_41_50_54, true);

    expect(loadBrepTable(bytes).ok).toBe(false);
  });

  it('should repack to the same blocks', () => {
    const pack = loaded('tables/drinking-glass.tft1.gz');
    const again = packBrepTable(pack.table);

    expect([...again.host]).toEqual([...pack.host]);
    expect(pack.counts.draws).toBe(9);
  });
});
