// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readFaceTable } from '@taucad/brep-table-core';
import { loadBrepTable, packBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import { brepHostDrawWords, brepHostTransformWords } from '#graphics/three/materials/brep-table-wgsl.js';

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
    ['gridfinity-box', 4],
    ['bottle', 2],
  ])(
    'should refuse %s, whose drawn faces include kinds no program here draws, with TABLE_FACE_KIND_UNSUPPORTED (I7)',
    (name, deferred) => {
      const bytes = readBench(name);
      const load = loadBrepTable(bytes);
      const table = readFaceTable(bytes);

      expect(load.ok).toBe(false);
      // A host-level code, reported as itself (PA-2, question 4).
      expect(load.ok ? undefined : load.refusal).toMatchObject({
        code: 'TABLE_FACE_KIND_UNSUPPORTED',
        detail: 'TABLE_FACE_KIND_UNSUPPORTED',
        issues: [{ code: 'TABLE_FACE_KIND_UNSUPPORTED', part: 0 }],
      });
      // The packer alone still packs the analytic faces, for the rows that judge them against the kernel mesh.
      expect(table.ok ? packBrepTable(table.value).counts.deferredFaces : undefined).toBe(deferred);
    },
  );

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
