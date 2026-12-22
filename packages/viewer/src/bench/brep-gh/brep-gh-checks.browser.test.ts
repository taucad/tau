/**
 * Hardware bench kit (W20): checks of the bench's own reading, on planted inputs. They run before the bench in every
 * `bench:brep-gh` command (and alone with `bench:brep-gh:checks`): A1 and A4 count an isolated wrong pixel and a hole,
 * A2's CPU intersection starts from the ray's origin, an empty or partial H7 never passes, and the verdict follows
 * Gate GH's criteria table.
 */
import { describe, expect, it } from 'vitest';
import {
  againstLine,
  benchFixtures,
  benchProtocolVersion,
  compareViews,
  h7Notes,
  h7Problems,
  knownA1Defects,
  parseDeviceClass,
  pixelAgreement,
  resultsFileName,
  runProblems,
  statsOf,
  verdictOf,
} from '#bench/brep-gh/brep-gh-run.browser.test.js';
import type { BenchResults, FrameRow, IdFrames } from '#bench/brep-gh/brep-gh-run.browser.test.js';
import { hardwareBounds, p95LowerBound, planFrame, sampleRow } from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import type { FramePlan, RowSamples } from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import type { FrameTiming } from '#bench/brep-gh/brep-gh-host.browser.test.js';
import { hullArea, workloadOf } from '#bench/brep-gh/brep-gh-workload.browser.test.js';
import { cpuFaceHit } from '#bench/brep-gh/brep-gh-cpu.browser.test.js';
import { untrimmedFlag } from '#bench/brep-gh/brep-gh-table.browser.test.js';
import type { DecodedFace, DecodedTable, Frame, SurfaceRecord } from '#bench/brep-gh/brep-gh-table.browser.test.js';

// ------------------------------------------------------------------------------------------------------- A1 and A4

const size = 32;

/** A mesh frame with face 1 on the left half and face 2 on the right, and a table frame equal to it. */
const twoFaces = (): IdFrames & { table: { id: Uint32Array } } => {
  const mesh = new Uint32Array(size * size);
  for (let index = 0; index < mesh.length; index += 1) {
    mesh[index] = index % size < size / 2 ? 1 : 2;
  }
  return {
    mesh: { width: size, height: size, id: mesh },
    table: { width: size, height: size, id: Uint32Array.from(mesh) },
  };
};

const at = (x: number, y: number): number => y * size + x;

describe('A1 and A4 masks', () => {
  it('should agree on equal frames', () => {
    const result = pixelAgreement(twoFaces());

    expect(result.coveredPixels).toBe(size * size);
    expect(result.interiorMismatch).toEqual({
      tableOnly: 0,
      meshOnly: 0,
      otherFace: 0,
    });
    expect(result.pick.interior).toBeGreaterThan(0);
    expect(result.pick.interiorDiffer).toBe(0);
  });

  it('should count an isolated wrong pixel inside a mesh face, which S6 two-render mask misses', () => {
    const frames = twoFaces();
    frames.table.id[at(7, 13)] = 2;

    const result = pixelAgreement(frames);

    expect(result.interiorMismatch).toEqual({
      tableOnly: 0,
      meshOnly: 0,
      otherFace: 1,
    });
    expect(result.s6InteriorMismatch).toEqual({
      tableOnly: 0,
      meshOnly: 0,
      otherFace: 0,
    });
    expect(result.edgePixelMismatch).toBe(0);
  });

  it('should count a hole and a stray table pixel', () => {
    const frames = twoFaces();
    frames.table.id[at(5, 5)] = 0;
    const background = {
      width: size,
      height: size,
      id: new Uint32Array(size * size),
    };
    const stray = {
      width: size,
      height: size,
      id: new Uint32Array(size * size),
    };
    stray.id[at(20, 20)] = 1;

    expect(pixelAgreement(frames).interiorMismatch.meshOnly).toBe(1);
    expect(pixelAgreement({ table: stray, mesh: background }).interiorMismatch.tableOnly).toBe(1);
  });

  it('should count a wrong pick on the 4-pixel grid', () => {
    const frames = twoFaces();
    frames.table.id[at(10, 10)] = 2;

    expect(pixelAgreement(frames).pick.interiorDiffer).toBe(1);
  });

  it('should leave a mismatch beside a mesh boundary to the edge count', () => {
    const frames = twoFaces();
    frames.table.id[at(size / 2 - 1, 9)] = 2;

    const result = pixelAgreement(frames);

    expect(result.interiorMismatch).toEqual({
      tableOnly: 0,
      meshOnly: 0,
      otherFace: 0,
    });
    expect(result.edgePixelMismatch).toBe(1);
  });
});

// --------------------------------------------------------------------------------------------------------------- A2

const identity: Frame = {
  origin: [0, 0, 0],
  x: [1, 0, 0],
  y: [0, 1, 0],
  z: [0, 0, 1],
};

const faceOf = (surface: SurfaceRecord, box: DecodedFace['box'], flags = 0): DecodedFace => ({
  kind: 0,
  flags,
  ordinal: 0,
  colour: 0,
  box,
  surface,
  loops: [],
});

const down = (x: number, y: number, height: number): { eye: number[]; direction: number[] } => ({
  eye: [x, y, height],
  direction: [0, 0, -1],
});

describe('A2 CPU intersection from the ray origin', () => {
  it('should hit a plane inside its parameter box and miss outside it', () => {
    const plane = faceOf({ kind: 'plane', frame: identity }, [-10, 10, -10, 10]);

    expect(cpuFaceHit(plane, down(1, 2, 50))).toEqual({
      kind: 'hit',
      distance: 50,
      freeform: false,
    });
    expect(cpuFaceHit(plane, down(20, 2, 50))).toEqual({
      kind: 'miss',
      freeform: false,
    });
  });

  it("should take a cylinder's near root, and its far root only when the near one is outside the face", () => {
    const ray = { eye: [20, 0, 0], direction: [-1, 0, 0] };
    const whole = faceOf({ kind: 'cylinder', frame: identity, radius: 5 }, [0, 2 * Math.PI, -10, 10]);
    const backHalf = faceOf({ kind: 'cylinder', frame: identity, radius: 5 }, [Math.PI / 2, 1.5 * Math.PI, -10, 10]);

    expect(cpuFaceHit(whole, ray)).toMatchObject({
      kind: 'hit',
      distance: 15,
    });
    expect(cpuFaceHit(backHalf, ray)).toMatchObject({
      kind: 'hit',
      distance: 25,
    });
  });

  it('should march a torus from the ray origin to its first root', () => {
    const torus = faceOf({ kind: 'torus', frame: identity, major: 10, minor: 2 }, [0, 2 * Math.PI, 0, 2 * Math.PI]);
    const hit = cpuFaceHit(torus, { eye: [30, 0, 0], direction: [-1, 0, 0] });

    expect(hit.kind).toBe('hit');
    expect(hit.kind === 'hit' ? hit.distance : Number.NaN).toBeCloseTo(18, 9);
  });

  it('should intersect a curved Bézier patch by subdivision and Newton', () => {
    // Degree 2 in u along x with the middle row raised to z = 10, degree 1 in v along y: z(0, y) = 5.
    const controlPoints: number[] = [];
    for (const [x, z] of [
      [-5, 0],
      [0, 10],
      [5, 0],
    ] as const) {
      for (const y of [-5, 5]) {
        controlPoints.push(x, y, z, 1);
      }
    }
    const patch = faceOf(
      {
        kind: 'bezierSet',
        frame: identity,
        degreeU: 2,
        degreeV: 1,
        rational: false,
        patches: [{ box: [0, 1, 0, 1], controlPoints }],
      },
      [0, 1, 0, 1],
      untrimmedFlag,
    );
    const hit = cpuFaceHit(patch, down(0, 1, 30));

    expect(hit).toMatchObject({ kind: 'hit', freeform: true });
    expect(hit.kind === 'hit' ? hit.distance : Number.NaN).toBeCloseTo(25, 6);
    expect(cpuFaceHit(patch, down(8, 1, 30))).toEqual({
      kind: 'miss',
      freeform: true,
    });
  });
});

describe('A1 coincident faces', () => {
  const view = { azimuth: 35, elevation: 28, width: size, height: size, bounds: [-10, -10, -1, 10, 10, 1] };
  const tableOf = (second: Frame): DecodedTable =>
    ({
      parts: [
        {
          faces: [
            faceOf({ kind: 'plane', frame: identity }, [-1000, 1000, -1000, 1000]),
            faceOf({ kind: 'plane', frame: second }, [-1000, 1000, -1000, 1000]),
          ],
        },
      ],
    }) as unknown as DecodedTable;
  const readbacks = (): Parameters<typeof compareViews>[0] => {
    const mesh = new Uint32Array(size * size).fill(1);
    const table = Uint32Array.from(mesh);
    table[at(16, 16)] = 2;
    const distance = new Float32Array(size * size);
    const rgba = new Uint8ClampedArray(size * size * 4);
    return {
      table: { width: size, height: size, id: table, distance, rgba },
      mesh: { width: size, height: size, id: mesh, distance, rgba },
    };
  };

  it('should count a depth tie between coincident faces apart from A1', () => {
    const row = compareViews(readbacks(), tableOf(identity), view);

    expect(row.interiorMismatch.otherFace).toBe(0);
    expect(row.coincidentFaceTies).toBe(1);
  });

  it('should keep a wrong face that is not coincident in A1', () => {
    const row = compareViews(readbacks(), tableOf({ ...identity, origin: [0, 0, -5] }), view);

    expect(row.interiorMismatch.otherFace).toBe(1);
    expect(row.coincidentFaceTies).toBe(0);
    // The table drew the plane at z = -5 where the CPU hits the mesh's plane (z = 0) nearer: the table frame is wrong.
    expect(row.interiorAttribution).toEqual({ tableFrame: 1, meshDeviation: 0 });
  });
});

// ------------------------------------------------------------------------------------------- H7 and the verdict

const stats = (p95: number): FrameRow['milliseconds'] => ({
  count: 200,
  median: p95 / 2,
  p95,
  max: p95,
});

const frameRow = (fixture: string, [technique, scale]: [string, number], p95: number): FrameRow => ({
  fixture,
  view: 'v1',
  technique,
  scale,
  size: { width: 2560 * scale, height: 1440 * scale },
  frames: 200,
  plannedFrames: 200,
  warmupFrames: 20,
  method: 'whole-frame',
  submissionsPerFrame: 1,
  outcome: 'measured',
  timing: 'timestamp-query',
  milliseconds: stats(p95),
  submittedMilliseconds: stats(p95),
});

const goodRow = (fixture: string, view = 'v1'): BenchResults['h7']['rows'][number] => ({
  fixture,
  view,
  coveredPixels: 1000,
  interiorMismatch: { tableOnly: 0, meshOnly: 0, otherFace: 0 },
  s6InteriorMismatch: { tableOnly: 0, meshOnly: 0, otherFace: 0 },
  edgePixelMismatch: 3,
  coincidentFaceTies: 0,
  interiorAttribution: { tableFrame: 0, meshDeviation: 0 },
  mismatchEvidence: [],
  pick: { samples: 100, interior: 60, interiorDiffer: 0, meshDeviation: 0 },
  depth: {
    checked: 512,
    freeform: 0,
    missed: 0,
    unsupported: 0,
    maxMillimetres: 1e-4,
  },
});

const atan2Probes = [
  [0, -1],
  [0, 1],
  [1, 0],
  [-1, 0],
  [1, -1],
  [-1, -1],
  [1e-30, -1],
  [-1e-30, -1],
].map(([y, x]) => ({
  y: y!,
  x: x!,
  builtin: Math.atan2(y!, x!),
  own: Math.atan2(y!, x!),
  expected: Math.atan2(y!, x!),
}));

/** H1 of every analytic fixture: one time a rung. */
const h1Rows = (byScale: Record<number, number>, technique = 'proxy+newton'): FrameRow[] =>
  benchFixtures.h1.flatMap((fixture) =>
    Object.entries(byScale).map(([scale, p95]) => frameRow(fixture, [technique, Number(scale)], p95)),
  );

/** A passing HC1 run: H7 clean on every view, H1 at 10 ms on every analytic rung, no H3 or H6 rows. */
const results = (overrides: Partial<BenchResults> = {}): BenchResults => ({
  schema: 'tau.brep-gh-bench',
  version: 4,
  createdAt: '2026-12-17T00:00:00.000Z',
  measuredFrom: '2026-12-17T00:00:00.001Z',
  source: { commit: '0123456789abcdef0123456789abcdef01234567' },
  profile: 'hardware',
  deviceClass: 'HC1',
  userAgent: 'test',
  softwareAdapter: false,
  adapter: {
    vendor: 'test',
    architecture: 'test',
    device: 'test',
    description: 'test',
  },
  features: [],
  limits: {},
  timestampQuery: true,
  display: { intervalMilliseconds: 16.7 },
  protocol: {
    size: { width: 2560, height: 1440 },
    correctnessSize: { width: 1024, height: 768 },
    warmupFrames: 20,
    frames: 200,
    rungs: [1, 0.71, 0.5, 0.35],
    timing: 'timestamp-query',
    version: benchProtocolVersion,
    bounds: {},
  },
  sessions: [],
  finished: [],
  pending: [],
  starts: {},
  losses: [],
  workload: [],
  lines: { declaredAt: '2026-12-17T00:00:00.000Z', entries: [] },
  h1: [frameRow('hollow-box', ['mesh', 1], 1), ...h1Rows({ 1: 10 })],
  h2: [],
  tiles: [],
  h3: [],
  h4: [],
  h5: {
    modules: 4,
    pipelines: 14,
    coldMilliseconds: 100,
    cachedMilliseconds: 10,
    compilationMessages: [],
    storageBuffersInFragment: true,
    shipped: { modules: 1, pipelines: 2, milliseconds: 10 },
  },
  h6: [],
  h7: { rows: benchFixtures.h7.flatMap((fixture) => [goodRow(fixture), goodRow(fixture, 'v2')]), atan2: atan2Probes },
  a3: { modulesAfterWarmup: 0, pipelinesAfterWarmup: 0, uncapturedErrors: [] },
  verdict: { deviceClass: 'HC1', outcome: 'pending', reasons: [] },
  skipped: [],
  ...overrides,
});

const h6Row = (step: number, mesh: number): BenchResults['h6'][number] => ({
  fixture: 'hollow-box',
  slot: 'width',
  steps: 60,
  guardFailures: 0,
  layoutWordError: 0,
  movedSegments: 0,
  reflectedFaces: 0,
  boundsContain: true,
  evaluateMilliseconds: stats(0.1),
  uploadMilliseconds: stats(0.1),
  frameMilliseconds: stats(step),
  stepMilliseconds: stats(step),
  meshUploadAndFrameMilliseconds: stats(mesh),
});

const slowH1 = h1Rows({ 1: 90, 0.71: 80, 0.5: 70, 0.35: 60 });

const grids = (fixture: string, p95: number): FrameRow[] =>
  [8, 16, 32].map((cells) => frameRow(fixture, [`proxy+grid${cells}`, 1], p95));

describe('H7 completeness', () => {
  it('should pass a complete, clean H7', () => {
    expect(h7Problems(results())).toEqual([]);
    expect(runProblems(results())).toEqual([]);
  });

  it('should fail an empty H7, an empty atan2 probe, a blank frame and a view with no A2 sample', () => {
    const blank = { ...goodRow('lego'), coveredPixels: 0 };
    const unchecked = {
      ...goodRow('wavy-vase'),
      depth: { ...goodRow('wavy-vase').depth, checked: 0 },
    };

    expect(h7Problems(results({ h7: { rows: [], atan2: atan2Probes } }))).toContain('H7 has no rows');
    expect(h7Problems(results({ h7: { rows: [goodRow('lego')], atan2: [] } }))).toEqual([
      "H7's atan2 probe has 0 of 8 inputs",
    ]);
    expect(h7Problems(results({ h7: { rows: [blank], atan2: atan2Probes } }))).toEqual(['lego v1: no covered pixel']);
    expect(h7Problems(results({ h7: { rows: [unchecked], atan2: atan2Probes } }))).toEqual([
      'wavy-vase v1: A2 not measured (no sample checked)',
    ]);
  });

  it("should leave the mesh's CPU-confirmed deviation out of A1 and A4 and note it", () => {
    const meshOwned = {
      ...goodRow('bottle'),
      interiorMismatch: { tableOnly: 0, meshOnly: 30, otherFace: 7 },
      interiorAttribution: { tableFrame: 0, meshDeviation: 37 },
      pick: { samples: 100, interior: 60, interiorDiffer: 2, meshDeviation: 2 },
    };
    const run = results({ h7: { rows: [meshOwned], atan2: atan2Probes } });

    expect(h7Problems(run)).toEqual([]);
    expect(h7Notes(run)).toEqual([
      "bottle v1: 37 interior pixels (2 pick samples) are the mesh's deviation, confirmed by the CPU",
    ]);
  });

  it('should list a known table defect up to its recorded count, and fail one pixel more or another view', () => {
    const known = knownA1Defects[0]!;
    const row = (view: string, pixels: number): BenchResults['h7']['rows'][number] => ({
      ...goodRow(known.fixture),
      view,
      interiorMismatch: { tableOnly: 0, meshOnly: 0, otherFace: pixels },
      interiorAttribution: { tableFrame: pixels, meshDeviation: 0 },
    });
    const atCount = results({
      h7: { rows: [row(known.view, known.pixels)], atan2: atan2Probes },
    });

    expect(h7Problems(atCount)).toEqual([]);
    expect(h7Notes(atCount)).toHaveLength(1);
    expect(h7Notes(atCount)[0]).toContain('A1 known defect');
    expect(
      h7Problems(
        results({
          h7: { rows: [row(known.view, known.pixels + 1)], atan2: atan2Probes },
        }),
      ),
    ).toHaveLength(1);
    expect(
      h7Problems(
        results({
          h7: { rows: [row('v2', known.pixels)], atan2: atan2Probes },
        }),
      ),
    ).toHaveLength(1);
  });
});

describe('Verdict (Gate GH criteria)', () => {
  it('should read the table view default only with the H6 edit comparison settled', () => {
    expect(verdictOf(results()).outcome).toBe(
      'table view default, subject to the H6 edit comparison (not measured by the kit)',
    );
    expect(verdictOf(results({ h6: [h6Row(2, 3)] })).outcome).toBe('table view default');
    expect(verdictOf(results({ h6: [h6Row(4, 3)] })).outcome).toBe(
      'table view default, subject to the H6 edit comparison (unresolved by the kit)',
    );
  });

  it('should apply the H6 edit comparison to FA', () => {
    const h1 = h1Rows({ 1: 40 });

    expect(verdictOf(results({ h1, h6: [h6Row(2, 3)] })).outcome).toBe('FA: mesh at rest, table for edits');
    expect(verdictOf(results({ h1, h6: [h6Row(3, 3)] })).outcome).toBe(
      'FA: mesh at rest, table for edits, subject to the H6 edit comparison (unresolved by the kit)',
    );
  });

  it('should read FB only when H1 fails and every H3 fixture has a grid within the class line at full size', () => {
    const within = [...grids('bottle', 12), ...grids('helical-gear', 16)];
    const oneFits = [...grids('wavy-vase', 40), frameRow('wavy-vase', ['proxy+grid4', 1], 15)];

    expect(verdictOf(results({ h1: slowH1, h3: [...within, ...grids('wavy-vase', 15)] })).outcome).toBe(
      'FB: table-driven patches',
    );
    expect(verdictOf(results({ h1: slowH1, h3: [...within, ...oneFits] })).outcome).toBe('FB: table-driven patches');
    expect(verdictOf(results({ h1: slowH1, h3: [...within, ...grids('wavy-vase', 40)] })).outcome).toBe(
      'FC: mesh only',
    );
  });

  it('should call what nothing measured incomplete, never a miss', () => {
    const lowRung = frameRow('wavy-vase', ['proxy+grid16', 0.35], 12);
    const partGrids = [...grids('bottle', 12), ...grids('helical-gear', 16), lowRung];
    const lost: FrameRow = { ...frameRow('lego', ['proxy+newton', 1], 0), outcome: 'device-lost', frames: 0 };
    const withLoss = [...h1Rows({ 1: 10 }).filter((row) => row.fixture !== 'lego'), lost];

    expect(verdictOf(results({ h1: slowH1, h3: [] })).outcome).toBe(
      'incomplete: H1 misses both lines and H3 is not settled (FB or FC)',
    );
    expect(verdictOf(results({ h1: slowH1, h3: partGrids })).reasons.join('\n')).toContain('(open: wavy-vase)');
    expect(verdictOf(results({ h1: [] })).outcome).toBe('incomplete: H1 not settled at full size');
    expect(verdictOf(results({ h1: withLoss })).outcome).toBe('incomplete: H1 not settled at full size');
    expect(verdictOf(results({ h7: { rows: [goodRow('lego')], atan2: atan2Probes } })).outcome).toBe(
      'incomplete: H7 not measured on every view',
    );
  });

  it('should settle a miss by one fixture whatever another leaves open', () => {
    const h1 = slowH1.filter((row) => row.fixture !== 'lego');
    const h3 = benchFixtures.h3.flatMap((fixture) => grids(fixture, 12));

    expect(verdictOf(results({ h1, h3 })).outcome).toBe('FB: table-driven patches');
  });

  it('should read a row that stopped early by its lower bound', () => {
    const stopped = { ...frameRow('lego', ['proxy+newton', 1], 90), outcome: 'stopped-past-line' } as const;

    expect(againstLine({ ...stopped, p95LowerBound: 80 }, 50)).toBe('misses');
    expect(againstLine({ ...stopped, p95LowerBound: 40 }, 50)).toBe('open');
    expect(againstLine(frameRow('lego', ['proxy+newton', 1], 50), 50)).toBe('holds');
  });

  it('should read a row in bands without the vertex work its bands repeat', () => {
    const banded = { ...frameRow('lego', ['shipped+grids', 1], 400), method: 'bands' } as const;

    expect(againstLine({ ...banded, repeatedMilliseconds: 380, p95LowerBound: 20 }, 50)).toBe('open');
    expect(againstLine({ ...banded, repeatedMilliseconds: 100, p95LowerBound: 300 }, 50)).toBe('misses');
  });

  it('should read H1 from its declared technique and report the shipped one beside it', () => {
    const verdict = verdictOf(results({ h1: [...slowH1, ...h1Rows({ 1: 5 }, 'shipped+grids')] }));

    expect(verdict.outcome).not.toContain('table view default');
    expect(verdict.reasons.join('\n')).toContain(
      'the shipped technique at full size holds the class line on every analytic rung',
    );
  });

  it('should block the class on a wrong atan2 or an unmeasured A2, and refuse an invalid run', () => {
    const wrongAtan2 = atan2Probes.map((probe, index) => (index === 6 ? { ...probe, own: -probe.expected } : probe));
    const unchecked = {
      ...goodRow('wavy-vase'),
      depth: { ...goodRow('wavy-vase').depth, checked: 0 },
    };

    expect(verdictOf(results({ h7: { rows: [goodRow('lego')], atan2: wrongAtan2 } })).outcome).toBe(
      'FC: mesh only (H7 failed: the class is blocked)',
    );
    expect(verdictOf(results({ h7: { rows: [unchecked], atan2: atan2Probes } })).outcome).toBe(
      'FC: mesh only (H7 failed: the class is blocked)',
    );
    expect(verdictOf(results({ h7: { rows: [], atan2: [] } })).outcome).toBe('incomplete: H7 not measured');
    expect(
      verdictOf(
        results({
          a3: {
            modulesAfterWarmup: 0,
            pipelinesAfterWarmup: 0,
            uncapturedErrors: ['lost'],
          },
        }),
      ).outcome,
    ).toBe('invalid run');
  });

  it('should read nothing from a software adapter', () => {
    expect(verdictOf(results({ softwareAdapter: true })).outcome).toBe(
      'none: software adapter (HC5 reads the mesh view: D25, recommended)',
    );
  });

  it('should read nothing from a dry run on a hardware adapter', () => {
    expect(verdictOf(results({ profile: 'dry-run' })).outcome).toBe(
      'none: dry run (two frames a row at small sizes decide nothing)',
    );
  });
});

// ------------------------------------------------------------------------------------------- how a row is taken

const timing = (milliseconds: number): FrameTiming => ({
  gpuMilliseconds: milliseconds,
  submittedMilliseconds: milliseconds,
  longestSubmissionMilliseconds: milliseconds,
  submissions: 1,
});

describe('Rows', () => {
  it('should bound the p95 of all planned frames from the first ones', () => {
    const slow = Array.from({ length: 11 }, (_, index) => 100 + index);

    // The 190th of 200 is the 11th largest: 189 fast frames still to come cannot bring it under 100.
    expect(p95LowerBound(slow.slice(1), 200)).toBeUndefined();
    expect(p95LowerBound(slow, 200)).toBe(100);
    expect(statsOf([...slow, ...Array.from({ length: 189 }, () => 1)]).p95).toBe(100);
  });

  it('should stop a row that is clearly past its line, and take every frame of one that is not', async () => {
    const options = { warmupFrames: 20, frames: 200, line: 50, bounds: hardwareBounds, rest: async () => undefined };
    let drawn = 0;
    const row = async (milliseconds: number): Promise<RowSamples> =>
      sampleRow(
        async () => {
          drawn += 1;
          return timing(milliseconds);
        },
        { ...options, now: () => 0 },
      );

    const slow = await row(120);
    expect(slow.stopped).toBe('past-line');
    expect(slow.samples).toHaveLength(12);
    drawn = 0;
    const near = await row(60);
    expect(near.stopped).toBeUndefined();
    expect(drawn).toBe(220);
  });

  it('should rest the GPU after each burst', async () => {
    const rests: number[] = [];
    await sampleRow(async () => timing(100), {
      warmupFrames: 0,
      frames: 10,
      line: undefined,
      bounds: hardwareBounds,
      rest: async (milliseconds) => {
        rests.push(milliseconds);
      },
    });

    expect(rests).toEqual([50, 50, 50]);
  });

  it('should draw a cheap frame whole, a long one in bands, and skip one over the frame bound', async () => {
    const drawn: Array<[number, number]> = [];
    const plan = async (perPixel: number, base = 0): Promise<FramePlan> => {
      drawn.length = 0;
      return planFrame(
        1000,
        {
          frame: async (scale, bands) => {
            drawn.push([scale, bands]);
            return timing(bands * base + perPixel * 1000 * scale * scale);
          },
          sliver: async () => timing(base),
        },
        hardwareBounds,
      );
    };

    expect(await plan(0.1)).toMatchObject({ kind: 'draw', bands: 1 });
    // Mostly fixed cost: a fit through two sizes, not four times the last.
    expect(await plan(0.02, 90)).toMatchObject({ kind: 'draw', bands: 1 });
    const long = await plan(2);
    expect(long.kind === 'draw' ? long.bands : 0).toBeGreaterThanOrEqual(16);
    expect(drawn.at(-1)![1]).toBeGreaterThan(1);
    // Vertex work is most of it: bands would repeat it, so the frame is drawn whole, or not at all.
    expect(await plan(0.1, 600)).toMatchObject({ kind: 'draw', bands: 1 });
    expect(await plan(0.1, 1200)).toMatchObject({ kind: 'skip' });
    const skipped = await plan(40);
    expect(skipped).toMatchObject({ kind: 'skip', lowerBoundMilliseconds: 2500 });
    expect(drawn.map(([scale]) => scale)).toEqual([0.125, 0.125, 0.25]);
  });
});

describe('Workload', () => {
  it('should measure a hull and count the curves over a pixel', () => {
    expect(
      hullArea([
        [0, 0],
        [4, 0],
        [4, 3],
        [0, 3],
        [2, 1],
      ]),
    ).toBe(12);
    const line = { type: 'line', a: [0, 0], b: [1, 0] } as const;
    const face = faceOf({ kind: 'plane', frame: identity }, [-1, 1, -1, 1]);
    const table = {
      parts: [
        {
          faces: [{ ...face, loops: [{ outer: true, curves: [line, line, line, line] }] }],
          faceBoxes: [[-1, -1, -1, 1, 1, 1]],
        },
      ],
    } as unknown as DecodedTable;
    const counts = workloadOf(table, {
      azimuth: 0,
      elevation: 0,
      width: 100,
      height: 100,
      bounds: [-1, -1, -1, 1, 1, 1],
    });

    expect(counts.trimCurves).toEqual({ line: 4, arc: 0, bezier: 0 });
    expect(counts.proxyFragmentsPerPixel).toBeGreaterThan(0.2);
    expect(counts.proxyFragmentsPerPixel).toBeLessThan(1);
    expect(counts.trimCurvesPerPixel).toBeCloseTo(4 * counts.proxyFragmentsPerPixel, 9);
  });
});

describe('Results file', () => {
  it('should name one file for equal commit, adapter, browser and protocol, and another for any change', () => {
    const name = resultsFileName(results());

    expect(name).toMatch(/^brep-gh-hardware-HC1-0123456789ab-p2-[\da-f]{8}\.json$/u);
    expect(resultsFileName(results({ h1: [], display: {} }))).toBe(name);
    expect(resultsFileName(results({ source: { commit: 'f'.repeat(40) } }))).not.toBe(name);
    expect(resultsFileName(results({ source: { commit: `${'0'.repeat(40)}-dirty-12345678` } }))).toContain('-dirty-');
    expect(resultsFileName(results({ userAgent: 'other' }))).not.toBe(name);
    expect(resultsFileName(results({ adapter: { ...results().adapter, description: 'other' } }))).not.toBe(name);
  });
});

describe('Device class', () => {
  it('should refuse a missing, misspelt or software class on a hardware run', () => {
    expect(() => parseDeviceClass(undefined, 'hardware')).toThrow(/BREP_GH_CLASS must be one of/u);
    expect(() => parseDeviceClass('hc1', 'hardware')).toThrow(/got "hc1"/u);
    expect(() => parseDeviceClass('HC5', 'hardware')).toThrow(/dry run/u);
    expect(parseDeviceClass('HC2', 'hardware')).toBe('HC2');
    expect(parseDeviceClass('HC5', 'dry-run')).toBe('HC5');
  });
});
