// @vitest-environment node
/* oxlint-disable no-bitwise -- The host block's grid words pack two 16-bit halves. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { faceKind, readFaceTable } from '@taucad/brep-table-core';
import {
  brepGridMaxSplit,
  brepGridMaxTriangles,
  brepGridSplit,
  planBrepGrids,
} from '#graphics/three/materials/brep-table-grids.js';
import { drawnInstancesOf, loadBrepTable, packBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import { bezierRecord, bezierTable, polygonTable, sweptNet } from '#graphics/three/materials/brep-table.test-utils.js';
import {
  brepGridLevels,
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
      gridLevels: brepGridLevels.map(() => 0),
      gridTriangles: 0,
      gridCappedFaces: 0,
      gridError: 0,
      // One of its faces has more than eight trim curves (16); its fullest band lists ten.
      trimIndexFaces: 1,
      trimIndexBytes: pack.trims[0]!.offset * 4 + pack.trims[0]!.capacity * 4,
      trimFullest: 10,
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
    expect(
      loadBrepTable(bytes, {
        limits: { maxStorageBufferBindingSize: table.surfaceBlock.byteLength },
      }).ok,
    ).toBe(false);
    expect(loadBrepTable(bytes, { limits: { maxBufferSize: words.byteLength - 4 } }).ok).toBe(false);
    expect(loadBrepTable(bytes, { budgetBytes: words.byteLength }).ok).toBe(true);
  });

  it.each([
    [
      'no storage buffer in the fragment stage',
      {
        maxStorageBuffersPerShaderStage: 8,
        maxStorageBuffersInFragmentStage: 0,
      },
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

      expect(counts).toMatchObject({
        analyticDraws: analytic,
        draws: analytic + bezier,
        deferredFaces: 0,
      });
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
      // Every face holds its chord, at most 0.005 mm, and the counts add up.
      expect(counts.gridCappedFaces).toBe(0);
      expect(counts.gridError).toBeLessThanOrEqual(0.005);
      expect(counts.gridLevels.reduce((sum, count) => sum + count, 0)).toBe(counts.grids);
    },
  );

  it('should split a flat patch once and a bent one more, within the chord and the cap', () => {
    // One degree (2, 1) patch: a parabolic arch 100 mm across, extruded 10 mm in y; then the same flat.
    const arch = (height: number): ReturnType<typeof bezierRecord> =>
      bezierRecord(
        [2, 1],
        [
          [0, 10].flatMap((y) =>
            [
              [0, 0],
              [50, height],
              [100, 0],
            ].map(([x, z]) => [x!, y, z!, 1] as const),
          ),
        ],
      );
    const split = (height: number, chord: number) => {
      const { words, floats } = arch(height);
      return brepGridSplit(words, floats, 0, { chord });
    };

    expect(split(0, 0.01)).toEqual({ cells: [1, 1], su: 1, sv: 1, error: 0 });
    // |S''| = 2 · |2 · height|, and the error is |S''| / (8 n²): 0.1 mm asks for 2.2 cells, 100 mm for 71.
    expect(split(0.1, 0.01)).toMatchObject({ cells: [4, 1], su: 1, sv: 1 });
    expect(split(100, 0.01)).toMatchObject({ cells: [16, 1], su: 5, sv: 1 });
    // At the cap the grid misses its chord, and says by how much.
    const capped = split(100, 1e-9);
    expect(capped).toMatchObject({
      cells: [16, 1],
      su: brepGridMaxSplit,
      sv: 1,
    });
    expect(capped.error).toBeCloseTo(400 / 8 / (16 * brepGridMaxSplit) ** 2, 12);
  });

  /** A deterministic stream in [0, 1) (mulberry32). */
  const randomFrom = (seed: number): (() => number) => {
    let state = seed;
    return () => {
      state = Math.trunc(state + 0x6d_2b_79_f5);
      let mixed = Math.imul(state ^ (state >>> 15), state | 1);
      mixed ^= Math.trunc(mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61));
      return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
    };
  };

  /** A point of a net's surface at local `(s, r)`, in f64. */
  const pointAt = (record: ReturnType<typeof bezierRecord>, s: number, r: number): number[] => {
    const [degreeU, degreeV] = [record.words[12]!, record.words[13]!];
    const basis = (degree: number, t: number): number[] => {
      let choose = 1;
      return Array.from({ length: degree + 1 }, (_, index) => {
        const value = choose * t ** index * (1 - t) ** (degree - index);
        choose = (choose * (degree - index)) / (index + 1);
        return value;
      });
    };
    const [a, b] = [basis(degreeU, s), basis(degreeV, r)];
    const sum = [0, 0, 0, 0];
    for (const [j, along] of b.entries()) {
      for (const [i, across] of a.entries()) {
        for (let axis = 0; axis < 4; axis++) {
          sum[axis]! += along * across * record.floats[20 + (j * (degreeU + 1) + i) * 4 + axis]!;
        }
      }
    }
    return [0, 1, 2].map((axis) => sum[axis]! / sum[3]!);
  };

  /** The largest distance over many samples between the surface and the grid's triangle at the same parameter. */
  const sampledError = (
    record: ReturnType<typeof bezierRecord>,
    { cells, su, sv }: ReturnType<typeof brepGridSplit>,
    random: () => number,
  ): number => {
    const [nu, nv] = [cells[0] * su, cells[1] * sv];
    let worst = 0;
    for (let sample = 0; sample < 400; sample++) {
      const [x, y] = [random() * nu, random() * nv];
      const [i, j] = [Math.floor(x), Math.floor(y)];
      const [fx, fy] = [x - i, y - j];
      const corner = (di: number, dj: number): number[] => pointAt(record, (i + di) / nu, (j + dj) / nv);
      // The grid's diagonal runs from (0, 0) to (1, 1).
      const [low, middle, high] = [corner(0, 0), fx > fy ? corner(1, 0) : corner(0, 1), corner(1, 1)];
      const [major, minor] = [Math.max(fx, fy), Math.min(fx, fy)];
      const on = low.map((value, axis) => value * (1 - major) + middle[axis]! * (major - minor) + high[axis]! * minor);
      const surface = pointAt(record, x / nu, y / nv);
      worst = Math.max(worst, Math.hypot(...on.map((value, axis) => value - surface[axis]!)));
    }
    return worst;
  };

  it('should split a flat patch whose weights are uneven, where a trim is drawn by its parameter', () => {
    // Evenly spaced poles in a plane with weights 1, 1, 9: the surface is flat, its parameter is not linear in space.
    const record = bezierRecord(
      [2, 1],
      [[0, 10].flatMap((y) => [1, 1, 9].map((weight, index) => [index * 50, y, 0, weight] as const))],
    );
    const chord = 0.01;
    const split = brepGridSplit(record.words, record.floats, 0, { chord });
    const oneCell = sampledError(record, { cells: [1, 1], su: 1, sv: 1, error: 0 }, randomFrom(1));

    expect(oneCell).toBeGreaterThan(10);
    expect(split.error).toBeLessThanOrEqual(chord);
    expect(sampledError(record, split, randomFrom(1))).toBeLessThanOrEqual(chord);
  });

  it.each([false, true])(
    'should bound the same-parameter error of random polynomial and rational patches (refined: %s)',
    (isRefined) => {
      const random = randomFrom(41);
      let tightest = 0;
      for (let round = 0; round < 120; round++) {
        const degrees = [1 + Math.floor(random() * 6), 1 + Math.floor(random() * 4)] as const;
        const isRational = round % 2 === 1;
        const net = Array.from({ length: (degrees[0] + 1) * (degrees[1] + 1) }, (_, pole) => {
          const [i, j] = [pole % (degrees[0] + 1), Math.floor(pole / (degrees[0] + 1))];
          return [
            100 + (20 * i) / degrees[0] + random() * 4,
            (20 * j) / degrees[1] + random() * 4,
            random() * 8,
            isRational ? 0.5 + random() * 2 : 1,
          ] as const;
        });
        const record = bezierRecord(degrees, [net]);
        const split = brepGridSplit(record.words, record.floats, 0, {
          chord: 0.05,
          isRefined,
        });
        const sampled = sampledError(record, split, random);

        // The f32 poles and the f64 evaluation agree to far below the margin of 1e-5 mm.
        expect(sampled).toBeLessThanOrEqual(split.error + 1e-5);
        tightest = Math.max(tightest, sampled / split.error);
      }

      // The bound is not vacuous: some patch comes close to it.
      expect(tightest).toBeGreaterThan(0.3);
    },
  );

  it.each([0.001, 1, 100])('should hold the chord at the scale a part is drawn at, %s times', (scale) => {
    const table = bezierTable(bezierRecord([6, 3], [sweptNet(4)]).words, 1);
    const plan = (scales: readonly number[]) =>
      planBrepGrids(
        table,
        scales.map((value) => ({ part: 0, scale: value })),
      );
    const transform = table.floats(-1, 'instances').subarray(4, 13);
    for (let index = 0; index < 9; index++) {
      transform[index]! *= scale;
    }

    // The scale is read from the instance's transform; the error is the scene's.
    expect(drawnInstancesOf(table)).toEqual([{ instance: 0, part: 0, scale: Math.fround(scale) }]);
    const { counts } = packBrepTable(table);
    expect(counts.gridCappedFaces).toBe(0);
    expect(counts.gridError).toBeGreaterThan(0);
    expect(counts.gridError).toBeLessThanOrEqual(0.005);
    // A part drawn at two scales takes the grid of the larger.
    expect(plan([scale, scale / 2]).parts).toEqual(plan([scale]).parts);
  });

  it('should refuse a table whose grids are over the triangle budget, before it allocates them', () => {
    // Degree (2, 2) domes 20 m high, at the cap both ways: 2 · 1,024² triangles a patch, 9 patches over 2²³.
    const dome = Array.from({ length: 9 }, (_, pole) => {
      const [i, j] = [pole % 3, Math.floor(pole / 3)];
      return [i * 1000, j * 1000, i === 1 || j === 1 ? 20_000 : 0, 1] as const;
    });
    const over = bezierTable(
      bezierRecord(
        [2, 2],
        Array.from({ length: 9 }, () => dome),
      ).words,
      1,
    );
    const under = bezierTable(bezierRecord([2, 2], [dome]).words, 1);
    const load = loadBrepTable(new Uint8Array(over.bytes));

    expect(planBrepGrids(over, drawnInstancesOf(over)).triangles).toBeGreaterThan(brepGridMaxTriangles);
    expect(load.ok ? undefined : load.refusal.code).toBe('TABLE_OVER_BUDGET');
    expect(load.ok ? undefined : load.refusal.message).toContain('triangles');
    // One such patch is within the budget and drawn over its chord: the pack reports the face and by how much.
    const { counts } = packBrepTable(under);
    expect(counts.gridCappedFaces).toBe(1);
    expect(counts.gridError).toBeGreaterThan(0.005);
    expect(loadBrepTable(new Uint8Array(under.bytes)).ok).toBe(true);
  });

  it('should refuse a table whose host block alone is over the budget', () => {
    // The word block is small and the grids of its bent faces are many.
    const table = bezierTable(bezierRecord([6, 3], [sweptNet(40)]).words, 64);
    const { words, host } = packBrepTable(table);

    expect(host.byteLength).toBeGreaterThan(words.byteLength);
    const load = loadBrepTable(new Uint8Array(table.bytes), {
      budgetBytes: words.byteLength,
    });
    expect(load.ok ? undefined : load.refusal.code).toBe('TABLE_OVER_BUDGET');
    expect(load.ok ? undefined : load.refusal.message).toContain('host block');
  });

  it('should drop the trim indices of a table whose host block is over the budget only with them', () => {
    // 145 instances of a ten-sided face: a host block just under 4,096 words, and an index that takes it over.
    const { bytes } = polygonTable(10, 145);
    const whole = loadBrepTable(new Uint8Array(bytes));
    const tight = loadBrepTable(new Uint8Array(bytes), { budgetBytes: 4096 * 4 });
    if (!whole.ok || !tight.ok) {
      throw new Error('refused');
    }

    expect(whole.pack.counts.trimIndexFaces).toBe(1);
    expect(whole.pack.host.length).toBeGreaterThan(4096);
    expect(tight.pack.host.length).toBeLessThanOrEqual(4096);
    expect(tight.pack.host[7]).toBe(0);
    // Every curve of the face is then tested at every pixel, and the counts say so.
    expect(tight.pack.counts).toMatchObject({ trimIndexFaces: 0, trimIndexBytes: 0, trimFullest: 10 });
  });

  it('should build the grids of the largest freeform bench tables within 16 ms a structure', () => {
    const timings: Record<string, number> = {};
    for (const name of ['wavy-vase', 'helical-gear', 'spur-gearbox', 'heat-exchanger']) {
      const table = readFaceTable(readBench(name));
      if (!table.ok) {
        throw new Error(name);
      }
      packBrepTable(table.value);
      const started = process.threadCpuUsage();
      for (let round = 0; round < 5; round++) {
        packBrepTable(table.value);
      }
      // This thread's time: the machine's other work is not the build's.
      const { user, system } = process.threadCpuUsage(started);
      timings[name] = (user + system) / 1000 / 5;
    }

    // The whole pack (the block copies, draws, transforms and the grid split), well within the charter's 16 ms.
    expect(Math.max(...Object.values(timings))).toBeLessThan(16);
  });

  it('should pack the table of a parametric artifact, and answer the pack on screen for the same table', () => {
    const plain = loaded('corpus/positive/cube.tft1.gz');
    const bytes = read('artifact/positive/traced-cube.tpa0.gz');
    const alone = loadBrepTable(bytes);
    const second = loadBrepTable(bytes, { shown: plain });

    expect(alone).toMatchObject({ ok: true, artifact: { capability: 'traced' }, pack: { words: plain.words } });
    expect(alone.ok && alone.pack.host).toEqual(plain.host);
    expect(second.ok && second.pack).toBe(plain);
    expect(second.ok && second.artifact?.capability).toBe('traced');
    // Another table on screen, or one whose words a drag has changed since, is judged by its committed words.
    const other = loadBrepTable(bytes, { shown: loaded('tables/hollow-box.tft1.gz') });
    expect(other.ok && other.pack.words).toEqual(plain.words);
    plain.words.fill(7, 100, 200);
    const during = loadBrepTable(bytes, { shown: plain });
    expect(during.ok && during.pack).toBe(plain);
  });

  it('should refuse a parametric artifact its reader refuses, with the first code', () => {
    const load = loadBrepTable(read('artifact/negative/program-invalid.tpa0.gz'));

    expect(load).toMatchObject({ ok: false, refusal: { code: 'BREP_TABLE_INVALID', detail: 'PROGRAM_INVALID' } });
  });

  it('should repack to the same blocks', () => {
    const pack = loaded('tables/drinking-glass.tft1.gz');
    const again = packBrepTable(pack.table);

    expect([...again.host]).toEqual([...pack.host]);
    expect(pack.counts.draws).toBe(9);
  });
});
