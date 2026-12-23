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
  errorLines,
  drawnPointOffset,
  gateLines,
  gateTables,
  h7Notes,
  isAtDepthJump,
  h7Problems,
  parseDeviceClass,
  pixelAgreement,
  resultsFileName,
  restLines,
  runProblems,
  statsOf,
  verdictOf,
} from '#bench/brep-gh/brep-gh-run.browser.test.js';
import type { BenchResults, FrameRow, IdFrames } from '#bench/brep-gh/brep-gh-run.browser.test.js';
import {
  hardwareBounds,
  p95LowerBound,
  packSamples,
  planFrame,
  restEffectOf,
  rowMilliseconds,
  sampleRow,
  unpackSamples,
} from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import type { FramePlan, RowSamples } from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import { cameraOf, pixelRay } from '#bench/brep-gh/brep-gh-host.browser.test.js';
import type { FrameTiming } from '#bench/brep-gh/brep-gh-host.browser.test.js';
import { decodeTable } from '#bench/brep-gh/brep-gh-tft1.browser.test.js';
import { committedFixtures } from '#bench/brep-gh/brep-gh-fixtures.browser.test.js';
import { curveTestsOf, hullArea, workloadOf } from '#bench/brep-gh/brep-gh-workload.browser.test.js';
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

describe('A2 beside a silhouette', () => {
  it("should find a depth jump inside one face, and not that face's slope", () => {
    const view = { azimuth: 0, elevation: 0, width: size, height: size, bounds: [-10, -10, -10, 10, 10, 10] };
    const frame = (depthAt: (x: number) => number): Parameters<typeof isAtDepthJump>[0] => ({
      width: size,
      height: size,
      distance: Float32Array.from({ length: size * size }, (_, index) => depthAt(index % size)),
    });
    const jumping = frame((x) => (x < 16 ? 60 : 80));

    expect([14, 15, 16, 17].map((x) => isAtDepthJump(jumping, view, at(x, 16)))).toEqual([false, true, true, false]);
    expect(
      isAtDepthJump(
        frame((x) => 60 + x),
        view,
        at(16, 16),
      ),
    ).toBe(false);
    expect(isAtDepthJump(jumping, view, at(0, 16))).toBe(false);
  });
});

describe("A grid's drawn points", () => {
  const view = { azimuth: 35, elevation: 28, width: 64, height: 32, bounds: [-10, -10, -10, 10, 10, 10] };
  const grid = { parts: [{ faces: [{ surface: { kind: 'bezierSet' } }] }] } as unknown as DecodedTable;
  /** Every pixel a grid's, each point 50 mm along its own ray, but one drawn where a ray `moved` pixels right goes. */
  const drawnAt = (moved: number): number => {
    const pixels = view.width * view.height;
    const drawn = new Float32Array(pixels * 3);
    for (let index = 0; index < pixels; index += 1) {
      const isMoved = index === 10 * view.width + 7;
      const x = (index % view.width) + (isMoved ? moved : 0);
      const { direction } = pixelRay(view, x, Math.floor(index / view.width));
      drawn.set(
        direction.map((value) => value * 50),
        index * 3,
      );
    }
    const frame = { width: view.width, height: view.height, id: new Uint32Array(pixels).fill(1), drawn };
    const offset = drawnPointOffset(frame, grid, view);

    expect(offset.pixels).toBe(pixels);
    return offset.maxOffsetPixels;
  };

  it('should be measured from the pixel centre, on every pixel', () => {
    expect(drawnAt(0)).toBeLessThan(1e-4);
    expect(drawnAt(0.1)).toBeCloseTo(0.1, 4);
    expect(drawnAt(-0.5)).toBeCloseTo(0.5, 4);
  });

  it('should be as far off as can be behind the eye, and not looked for on an analytic face', () => {
    const behind = cameraOf(view).forward.map((value) => -value);
    const frame = { width: 1, height: 1, id: Uint32Array.of(1), drawn: Float32Array.from(behind) };
    const plane = { parts: [{ faces: [{ surface: { kind: 'plane' } }] }] } as unknown as DecodedTable;

    expect(drawnPointOffset(frame, grid, view).maxOffsetPixels).toBe(Number.MAX_VALUE);
    expect(drawnPointOffset(frame, plane, view)).toEqual({ pixels: 0, maxOffsetPixels: 0 });
  });

  it('should fail H7 above 1/8 pixel', () => {
    const at = (maxOffsetPixels: number): string[] =>
      h7Problems(
        results({
          h7: { rows: [{ ...goodRow('bottle'), drawnPoint: { pixels: 9, maxOffsetPixels } }], atan2: atan2Probes },
        }),
      );

    expect(at(0.125)).toEqual([]);
    expect(at(0.13)).toEqual([
      "bottle v1: a grid's drawn point projects 0.13 pixels from its pixel's centre, over 0.125",
    ]);
  });
});

describe('Curve tests a pixel', () => {
  it("should be the trim index's counts of 2026-12-22 on v8-engine, in both views", { timeout: 60_000 }, async () => {
    const bytes = await committedFixtures.table('v8-engine');
    const { bounds } = decodeTable(bytes).table.header;
    const testsAt = (distance: number): number =>
      curveTestsOf(bytes, { azimuth: 35, elevation: 28, width: 2560, height: 1440, distance, bounds });

    expect(testsAt(1)).toBeCloseTo(6.65, 1);
    expect(testsAt(0.5)).toBeCloseTo(26.72, 1);
  });

  it('should stand in the line of its table, and leave its standing alone', () => {
    const run = results({ curveTests: [{ fixture: 'v8-engine', framed: 6.65, half: 26.72 }] });

    expect(gateLines(run).find((line) => line.startsWith('v8-engine'))).toContain(
      'curve tests a screen pixel 6.7 framed, 26.7 at half distance',
    );
    expect(gateTables(run).find(({ fixture }) => fixture === 'v8-engine')?.standing).toBe('holds');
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
    const drawn = new Float32Array(size * size * 3);
    const rgba = new Uint8ClampedArray(size * size * 4);
    return {
      table: { width: size, height: size, id: table, distance, drawn, rgba },
      mesh: { width: size, height: size, id: mesh, distance, drawn, rgba },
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
  view: 'framed',
  run: 1,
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
    silhouette: { checked: 0, maxMillimetres: 0 },
  },
  drawnPoint: { pixels: 0, maxOffsetPixels: 0 },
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

const cost = { curvesInFullestBand: 12, faces: 30, draws: 30, gridTriangles: 0 };

const halfHeld: Readonly<Record<number, number>> = { 1: 10 };

/** GH-2's rows of one table: its framed and half-distance p95, a rung each, the same in both runs. */
const gateRows = (
  fixture: string,
  framed: Record<number, number>,
  half: Record<number, number> = halfHeld,
): FrameRow[] =>
  [1, 2].flatMap((run) =>
    Object.entries({ framed, half }).flatMap(([view, rungs]) =>
      Object.entries(rungs).map(([scale, p95]) => ({
        ...frameRow(fixture, ['shipped+grids', Number(scale)], p95),
        run,
        view: view as FrameRow['view'],
        staticCost: cost,
      })),
    ),
  );

/** GH-2 with every table at 10 ms but those given. */
const gate = (others: Record<string, FrameRow[]> = {}): FrameRow[] =>
  benchFixtures.gate.flatMap((fixture) => others[fixture] ?? gateRows(fixture, { 1: 10 }));

/** GH-2 where no table holds a line, at these framed times. */
const slowGate = (framed: Record<number, number>): FrameRow[] =>
  benchFixtures.gate.flatMap((fixture) => gateRows(fixture, framed, { 1: 90, 0.71: 80 }));

/** A passing HC2 run: H7 clean on every view, GH-2 at 10 ms on every table, nothing else measured. */
const results = (overrides: Partial<BenchResults> = {}): BenchResults => ({
  schema: 'tau.brep-gh-bench',
  version: 9,
  createdAt: '2026-12-17T00:00:00.000Z',
  measuredFrom: '2026-12-17T00:00:00.001Z',
  source: { commit: '0123456789abcdef0123456789abcdef01234567' },
  profile: 'hardware',
  deviceClass: 'HC2',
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
  rows: {},
  losses: [],
  errors: [],
  restEffect: [],
  workload: [],
  curveTests: [],
  lines: { declaredAt: '2026-12-17T00:00:00.000Z', entries: [] },
  gate: gate(),
  tables: [],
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
  a3: { modulesAfterWarmup: 0, pipelinesAfterWarmup: 0 },
  verdict: { deviceClass: 'HC2', outcome: 'pending', reasons: [] },
  skipped: [],
  ...overrides,
});

const h6Row = (step: number, mesh: number, fixture = 'hollow-box'): BenchResults['h6'][number] => ({
  fixture,
  slot: 'width',
  technique: 'proxy+grid16',
  stepSamples: '',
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

/** H6 on every fixture. */
const h6Rows = (step: number, mesh: number): BenchResults['h6'] =>
  benchFixtures.h6.map((fixture) => h6Row(step, mesh, fixture));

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
});

const outcomeOf = (overrides: Partial<BenchResults>): string => verdictOf(results(overrides)).outcome;

describe('Verdict (Gate GH, GH-2)', () => {
  it('should give every table the table view where all hold both lines in both runs', () => {
    expect(outcomeOf({})).toBe('table view default for every measured table (D39)');
    // Rung 0.71 is enough at half the distance, and only there.
    const close = gate({ 'v8-engine': gateRows('v8-engine', { 1: 16.7 }, { 1: 30, 0.71: 16.7 }) });
    expect(outcomeOf({ gate: close })).toBe('table view default for every measured table (D39)');
  });

  it('should decide a table each: one miss, in one view or one run, keeps that table out', () => {
    const framed = gateRows('v8-engine', { 1: 17, 0.71: 9 });
    const half = gateRows('heat-exchanger', { 1: 10 }, { 1: 30, 0.71: 17 });
    const once = gateRows('wavy-vase', { 1: 10 }).map((row) =>
      row.run === 2 && row.view === 'framed' ? { ...row, milliseconds: stats(18) } : row,
    );
    const run = results({ gate: gate({ 'v8-engine': framed, 'heat-exchanger': half, 'wavy-vase': once }) });

    expect(gateTables(run).filter(({ standing }) => standing !== 'holds')).toHaveLength(3);
    expect(verdictOf(run).outcome).toBe(
      'table view default for each table within a budget (D39): 11 of 14 hold both lines in both runs; the budget must not admit wavy-vase, v8-engine, heat-exchanger',
    );
    expect(verdictOf(run).reasons).toContain(
      'v8-engine: misses; framed p95 17.0 / 17.0 ms, half distance 10.0 / 10.0 ms; 12 curves in the fullest band, 30 faces (30 drawn), 0 grid triangles',
    );
    expect(verdictOf(run).reasons.join('\n')).toContain('H3 misses');
  });

  it('should read only the shipped programs', () => {
    const newton = benchFixtures.gate.map((fixture) => frameRow(fixture, ['proxy+newton', 1], 500));

    expect(outcomeOf({ gate: [...newton, ...gate()] })).toBe('table view default for every measured table (D39)');
    expect(outcomeOf({ gate: newton })).toContain('incomplete: GH-2 not settled');
  });

  it('should call what nothing measured incomplete, never a miss and never FC', () => {
    const lost: FrameRow = { ...frameRow('lego', ['shipped+grids', 1], 0), outcome: 'device-lost', frames: 0 };
    const oneRun = gateRows('lego', { 1: 10 }).filter((row) => row.run === 1);
    const notHalf = gateRows('lego', { 1: 10 }, { 1: 30 });

    expect(outcomeOf({ gate: [] })).toContain('incomplete: GH-2 not settled (open: wavy-vase, step-planetary-gearbox');
    for (const rows of [[], [lost], oneRun, notHalf]) {
      expect(outcomeOf({ gate: gate({ lego: rows }) })).toBe('incomplete: GH-2 not settled (open: lego)');
      expect(outcomeOf({ gate: [...slowGate({ 1: 90 }).filter((row) => row.fixture !== 'lego'), ...rows] })).toBe(
        'incomplete: GH-2 not settled (open: lego)',
      );
    }
    expect(outcomeOf({ h7: { rows: [goodRow('lego')], atan2: atan2Probes } })).toBe(
      'incomplete: H7 not measured on every view',
    );
  });

  it('should settle a table by one miss whatever its other rows leave open', () => {
    const rows = gateRows('lego', { 1: 20 }).filter((row) => row.run === 1 && row.view === 'framed');

    expect(outcomeOf({ gate: gate({ lego: rows }) })).toContain('the budget must not admit lego');
  });

  it('should go on to FA, FB and FC only where no table holds and every row is measured', () => {
    const slow = slowGate({ 1: 90, 0.71: 80, 0.5: 70, 0.35: 60 });
    const coarse = benchFixtures.h3.flatMap((fixture) => grids(fixture, 12));

    expect(outcomeOf({ gate: slowGate({ 1: 90, 0.71: 40 }), h6: h6Rows(2, 3) })).toBe(
      'FA: mesh at rest, table for edits',
    );
    expect(outcomeOf({ gate: slowGate({ 1: 40 }), h6: h6Rows(3, 3) })).toBe(
      'FA: mesh at rest, table for edits, subject to the H6 edit comparison (unresolved by the kit)',
    );
    expect(outcomeOf({ gate: slowGate({ 1: 90 }) })).toBe(
      'incomplete: no table holds GH-2, and the governor rungs are not settled (FA, FB or FC)',
    );
    expect(outcomeOf({ gate: slow })).toBe(
      'incomplete: no table holds GH-2 or the governor line, and H3 is not settled (FB or FC)',
    );
    expect(outcomeOf({ gate: slow, h3: coarse })).toBe('FB: table-driven patches');
    expect(outcomeOf({ gate: slow, h3: coarse.map((row) => ({ ...row, milliseconds: stats(40) })) })).toBe(
      'FC: mesh only',
    );
  });

  it('should read H2 by the majority of the fixtures, on tiles, without Newton rows', () => {
    const h2 = (tilesBelow: number): FrameRow[] =>
      benchFixtures.h1.flatMap((fixture, index) => [
        frameRow(fixture, ['tiles+grid16', 1], index < tilesBelow ? 5 : 15),
        frameRow(fixture, ['proxy+grid16', 1], 10),
        frameRow(fixture, ['proxy+newton', 1], 1),
      ]);
    const reasons = (rows: FrameRow[]): string => verdictOf(results({ h2: rows })).reasons.join('\n');

    expect(reasons(h2(6))).toContain('H2 holds: tiles are below the proxies on 6 of 11 fixtures (11 settled)');
    expect(reasons(h2(5))).toContain('H2 misses: tiles are below the proxies on 5 of 11 fixtures (11 settled)');
    expect(reasons(h2(5).slice(0, 15))).toContain(
      'H2 does not settle: tiles are below the proxies on 5 of 11 fixtures (5 settled)',
    );
    expect(reasons([])).toContain('H2: not measured');
  });

  it('should decide H4 a table each, by the worst of its cuts', () => {
    const cut = (fixture: string, label: string, p95: number): BenchResults['h4'][number] => ({
      fixture,
      cut: label,
      plain: frameRow(fixture, ['shipped+grids', 1], 5),
      withCaps: frameRow(fixture, ['shipped+grids+caps', 1], p95),
      meshWithCaps: frameRow(fixture, ['mesh+caps', 1], 1),
      capPixels: { table: 1, mesh: 1, differ: 0 },
    });
    const h4 = benchFixtures.h4
      .filter(({ fixture }) => fixture !== 'helical-gear')
      .map(({ fixture, cut: axis, label }) => cut(fixture, label, fixture === 'six-axis-arm' && axis === 'z' ? 20 : 9));
    const { reasons } = verdictOf(results({ h4 }));

    expect(reasons).toContain(
      "H4 gridfinity-box: caps every frame (p95 9.0, 9.0 ms; cap pixels unlike the mesh's: 0 of 1, 0 of 1)",
    );
    expect(reasons).toContain(
      "H4 six-axis-arm: caps at rest only (p95 9.0, 20.0 ms; cap pixels unlike the mesh's: 0 of 1, 0 of 1)",
    );
    expect(reasons).toContain('H4 helical-gear: not settled');
  });

  it('should read a row that stopped early by its lower bound', () => {
    const stopped = { ...frameRow('lego', ['shipped+grids', 1], 90), outcome: 'stopped-past-line' } as const;

    expect(againstLine({ ...stopped, p95LowerBound: 80 }, 50)).toBe('misses');
    expect(againstLine({ ...stopped, p95LowerBound: 40 }, 50)).toBe('open');
    expect(againstLine(frameRow('lego', ['shipped+grids', 1], 50), 50)).toBe('holds');
  });

  it('should read a row in bands without the vertex work its bands repeat', () => {
    const banded = { ...frameRow('lego', ['shipped+grids', 1], 400), method: 'bands' } as const;

    expect(againstLine({ ...banded, repeatedMilliseconds: 380, p95LowerBound: 20 }, 50)).toBe('open');
    expect(againstLine({ ...banded, repeatedMilliseconds: 100, p95LowerBound: 300 }, 50)).toBe('misses');
  });

  it('should block the class on a wrong atan2, not on an unmeasured A2, and refuse an invalid run', () => {
    const wrongAtan2 = atan2Probes.map((probe, index) => (index === 6 ? { ...probe, own: -probe.expected } : probe));
    const unchecked = {
      ...goodRow('wavy-vase'),
      depth: { ...goodRow('wavy-vase').depth, checked: 0 },
    };

    expect(verdictOf(results({ h7: { rows: [goodRow('lego')], atan2: wrongAtan2 } })).outcome).toBe(
      'FC: mesh only (H7 failed: the class is blocked)',
    );
    expect(verdictOf(results({ h7: { rows: [unchecked], atan2: atan2Probes } })).outcome).toBe(
      'incomplete: H7 not measured on every view',
    );
    expect(verdictOf(results({ h7: { rows: [], atan2: [] } })).outcome).toBe('incomplete: H7 not measured');
    expect(
      verdictOf(
        results({
          a3: {
            modulesAfterWarmup: 0,
            pipelinesAfterWarmup: 1,
          },
        }),
      ).outcome,
    ).toBe('invalid run');
  });

  it('should hold a WebGPU error against its row alone', () => {
    const errors = [{ row: 'GH2 run 2 lego shipped+grids x1', at: '2026-12-23T00:00:00.000Z', message: 'planted' }];
    const failed = gateRows('lego', { 1: 10 }).map(
      (row): FrameRow => (row.run === 2 && row.view === 'framed' ? { ...row, outcome: 'gpu-error' } : row),
    );
    const run = results({ gate: gate({ lego: failed }), errors });

    expect(runProblems(run)).toEqual([]);
    expect(verdictOf(run).outcome).toBe('incomplete: GH-2 not settled (open: lego)');
    expect(verdictOf(run).reasons).toContain('WebGPU error in GH2 run 2 lego shipped+grids x1: planted');
    // Measured again without one, the table holds: the error was the row's.
    expect(outcomeOf({ errors })).toBe('table view default for every measured table (D39)');
    // A later run's own check does not count it.
    expect(errorLines(run, '2026-12-23T00:00:01.000Z')).toEqual([]);
    expect(againstLine({ ...frameRow('lego', ['shipped+grids', 1], 90), outcome: 'gpu-error' }, 50)).toBe('open');
  });

  it('should call H6 incomplete where a fixture is missing, never a pass', () => {
    const h6 = h6Rows(2, 3).slice(0, 1);
    const reasonsOf = (rows: BenchResults['h6']): string => verdictOf(results({ h6: rows })).reasons.join('\n');

    for (const rows of [[], h6]) {
      expect(outcomeOf({ gate: slowGate({ 1: 40 }), h6: rows })).toBe(
        'FA: mesh at rest, table for edits, subject to the H6 edit comparison (incomplete by the kit)',
      );
    }
    expect(reasonsOf(h6)).toContain(
      'H6 incomplete against one display interval (16.7 ms) (W43) (not measured: ibeam, drinking-glass)',
    );
    // One drag over the interval settles that line, whatever is missing.
    expect(reasonsOf([h6Row(20, 30)])).toContain('H6 does not fit one display interval');
    expect(reasonsOf(h6Rows(2, 3))).toContain('H6 fits one display interval (16.7 ms) (W43)\n');
  });

  it('should name an H4 cut left out over the time limit', () => {
    const { fixture, label } = benchFixtures.h4[0];
    const id = `H4 ${fixture} (${label}) cut`;
    const reason = 'stopped after 181 s, the longest a row may take';
    const rows: BenchResults['rows'] = {
      [id]: { state: 'over-time', step: `H4 ${fixture} (${label})`, fixture, techniques: ['shipped+grids'], reason },
    };
    const { reasons } = verdictOf(results({ rows }));

    expect(reasons).toContain(`H4 ${fixture}: not settled (left out: ${id})`);
    expect(reasons).toContain(`${id}: left out: ${reason}`);
  });

  it('should name the rows left out whatever the outcome', () => {
    const rows: BenchResults['rows'] = {
      'H7 lego v1': {
        state: 'crashed',
        step: 'H7 lego',
        fixture: 'lego',
        techniques: ['shipped+grids'],
        reason: 'a crash',
      },
    };
    const outcomes: Array<Partial<BenchResults>> = [
      {},
      { h7: { rows: [], atan2: [] } },
      { h7: { rows: [goodRow('lego')], atan2: atan2Probes.map((probe) => ({ ...probe, own: 9 })) } },
      { a3: { modulesAfterWarmup: 1, pipelinesAfterWarmup: 0 } },
      { softwareAdapter: true },
      { profile: 'dry-run' },
    ];
    const verdicts = outcomes.map((overrides) => verdictOf(results({ ...overrides, rows })));

    expect(new Set(verdicts.map(({ outcome }) => outcome)).size).toBe(outcomes.length);
    for (const { reasons } of verdicts) {
      expect(reasons.filter((reason) => reason === 'H7 lego v1: left out: a crash')).toHaveLength(1);
    }
  });

  it('should say that H6 does not time the shipped programs', () => {
    expect(verdictOf(results({ h6: [h6Row(2, 3)] })).reasons).toContain(
      "H6 draws the bench's own proxies without a trim index: it says nothing of the shipped programs in a drag",
    );
  });

  it('should ask H7 of every table GH-2 decides', () => {
    expect([...benchFixtures.h7].toSorted()).toEqual([...benchFixtures.gate].toSorted());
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
    // The frame after each rest is drawn as well, and is not one of the 200.
    expect(near.samples).toHaveLength(200);
    expect(drawn).toBe(220 + near.untimed.length);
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

    // 100 ms frames: three, then one untimed and two timed ones between rests.
    expect(rests).toEqual([50, 50, 50, 50]);
  });

  /** A row of 16 ms frames on a GPU that draws the first frame after a rest 10% slower. */
  const slowAfterRest = async (): Promise<RowSamples> => {
    let isRested = false;
    return sampleRow(
      async () => {
        const milliseconds = isRested ? 17.6 : 16;
        isRested = false;
        return timing(milliseconds);
      },
      {
        warmupFrames: 20,
        frames: 200,
        line: 50,
        bounds: hardwareBounds,
        now: () => 0,
        rest: async () => {
          isRested = true;
        },
      },
    );
  };

  it('should leave the frame after a rest out of p95, and say what it would have done', async () => {
    const row = await slowAfterRest();
    const { milliseconds } = rowMilliseconds(row.samples);

    expect(milliseconds).toHaveLength(200);
    expect(statsOf(milliseconds).p95).toBe(16);
    expect(row.untimed.length).toBeGreaterThan(10);
    expect(restEffectOf(row)).toEqual({
      count: row.untimed.length,
      untimedMedian: 17.6,
      nextMedian: 16,
      p95Counted: 17.6,
    });

    const rested: FrameRow = {
      ...frameRow('wavy-vase', ['shipped+grids', 1], 16),
      milliseconds: statsOf(milliseconds),
      rests: restEffectOf(row),
    };
    const lines = restLines(
      results({
        gate: [rested],
        protocol: { ...results().protocol, bounds: { burstMilliseconds: 250, restMilliseconds: 50 } },
      }),
    );
    expect(lines[1]).toContain(
      "the untimed frame took 1.10 times (at most 1.10) its row's median and the timed frame after it 1.00 times",
    );
    expect(lines[2]).toBe(
      'With the untimed frames counted, these rows would miss 16.7 ms and hold it without: wavy-vase framed x1 run 1 (p95 16.0, counted 17.6 ms)',
    );
    expect(restLines(results())).toEqual([]);

    // H3's and H4's rows are read against the same line.
    const others = restLines(
      results({
        gate: [],
        h3: [{ ...rested, technique: 'proxy+grid16' }],
        h4: [
          {
            fixture: 'lego',
            cut: 'z',
            plain: rested,
            withCaps: { ...rested, technique: 'shipped+grids+caps' },
            meshWithCaps: rested,
            capPixels: { table: 1, mesh: 1, differ: 0 },
          },
        ],
      }),
    );
    expect(others[1]).toContain('On the 2 rows of GH-2, H3 and H4 that rested');
    expect(others[2]).toContain('H3 wavy-vase proxy+grid16 x1 (p95 16.0, counted 17.6 ms)');
    expect(others[2]).toContain('H4 lego (z) with caps (p95 16.0, counted 17.6 ms)');
  });

  it("should leave out an untimed frame the row's clock has no time for", () => {
    const row = {
      samples: [timing(16), timing(16)],
      untimed: [
        { before: 0, timing: { ...timing(40), gpuMilliseconds: undefined } },
        { before: 1, timing: timing(18) },
      ],
    };

    expect(packSamples(row)).toBe('1600 r1800 1600');
    expect(restEffectOf(row)).toMatchObject({ count: 1, untimedMedian: 18 });
    expect(restEffectOf({ ...row, untimed: row.untimed.slice(0, 1) })).toBeUndefined();
  });

  it('should time every other frame where one alone is a burst', async () => {
    const row = await sampleRow(async () => timing(400), {
      warmupFrames: 3,
      frames: 5,
      line: undefined,
      bounds: hardwareBounds,
      rest: async () => undefined,
    });

    expect(row.samples).toHaveLength(5);
    expect(row.untimed.map(({ before }) => before)).toEqual([0, 1, 2, 3, 4]);
  });

  it('should keep every frame in a line of text', async () => {
    const row = await slowAfterRest();
    const text = packSamples(row);
    const frames = unpackSamples(text);

    expect(text).toMatch(/^1600 (?:r?\d+ ?)+$/u);
    // 200 frames in about a kilobyte.
    expect(text.length).toBeLessThan(1200);
    expect(frames.filter(({ isTimed }) => isTimed).map(({ milliseconds }) => milliseconds)).toEqual(
      rowMilliseconds(row.samples).milliseconds,
    );
    expect(frames.filter(({ isTimed }) => !isTimed)).toHaveLength(row.untimed.length);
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

    expect(name).toMatch(/^brep-gh-hardware-HC2-0123456789ab-p4-[\da-f]{8}\.json$/u);
    expect(resultsFileName(results({ gate: [], display: {} }))).toBe(name);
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
