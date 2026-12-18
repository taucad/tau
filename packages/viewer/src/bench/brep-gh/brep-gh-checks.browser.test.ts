/**
 * Hardware bench kit (W20): checks of the bench's own reading, on planted inputs. They run before the bench in every
 * `bench:brep-gh` command (and alone with `bench:brep-gh:checks`): A1 and A4 count an isolated wrong pixel and a hole,
 * A2's CPU intersection starts from the ray's origin, an empty or partial H7 never passes, and the verdict follows
 * Gate GH's criteria table.
 */
import { describe, expect, it } from 'vitest';
import {
  compareViews,
  h7Notes,
  h7Problems,
  knownA1Defects,
  parseDeviceClass,
  pixelAgreement,
  runProblems,
  verdictOf,
} from '#bench/brep-gh/brep-gh-run.browser.test.js';
import type { BenchResults, FrameRow, IdFrames } from '#bench/brep-gh/brep-gh-run.browser.test.js';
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
  timing: 'timestamp-query',
  milliseconds: stats(p95),
  submittedMilliseconds: stats(p95),
});

const goodRow = (fixture: string): BenchResults['h7']['rows'][number] => ({
  fixture,
  view: 'v1',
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

/** A passing HC1 run: H7 clean, H1 at 10 ms on two analytic rungs, no H3 or H6 rows. */
const results = (overrides: Partial<BenchResults> = {}): BenchResults => ({
  schema: 'tau.brep-gh-bench',
  version: 3,
  createdAt: '2026-12-17T00:00:00.000Z',
  measuredFrom: '2026-12-17T00:00:00.001Z',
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
  },
  lines: { declaredAt: '2026-12-17T00:00:00.000Z', entries: [] },
  h1: [
    frameRow('hollow-box', ['mesh', 1], 1),
    frameRow('hollow-box', ['proxy+newton', 1], 10),
    frameRow('ibeam', ['proxy+newton', 1], 10),
  ],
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
  },
  h6: [],
  h7: { rows: [goodRow('hollow-box'), goodRow('bottle')], atan2: atan2Probes },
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

const slowH1 = [frameRow('hollow-box', ['proxy+newton', 1], 90), frameRow('hollow-box', ['proxy+newton', 0.35], 60)];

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
    const h1 = [frameRow('hollow-box', ['proxy+newton', 1], 40)];

    expect(verdictOf(results({ h1, h6: [h6Row(2, 3)] })).outcome).toBe('FA: mesh at rest, table for edits');
    expect(verdictOf(results({ h1, h6: [h6Row(3, 3)] })).outcome).toBe(
      'FA: mesh at rest, table for edits, subject to the H6 edit comparison (unresolved by the kit)',
    );
  });

  it('should read FB only when H1 fails and every H3 fixture has a grid within the class line at full size', () => {
    const bottleGrid = frameRow('bottle', ['proxy+grid16', 1], 12);
    const vaseGridLowRung = frameRow('wavy-vase', ['proxy+grid16', 0.35], 12);
    const vaseGrid = frameRow('wavy-vase', ['proxy+grid8', 1], 15);

    expect(verdictOf(results({ h1: slowH1, h3: [bottleGrid, vaseGridLowRung] })).outcome).toBe('FC: mesh only');
    expect(verdictOf(results({ h1: slowH1, h3: [bottleGrid, vaseGrid] })).outcome).toBe('FB: table-driven patches');
    expect(verdictOf(results({ h1: slowH1, h3: [] })).outcome).toBe('FC: mesh only');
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

describe('Device class', () => {
  it('should refuse a missing, misspelt or software class on a hardware run', () => {
    expect(() => parseDeviceClass(undefined, 'hardware')).toThrow(/BREP_GH_CLASS must be one of/u);
    expect(() => parseDeviceClass('hc1', 'hardware')).toThrow(/got "hc1"/u);
    expect(() => parseDeviceClass('HC5', 'hardware')).toThrow(/dry run/u);
    expect(parseDeviceClass('HC2', 'hardware')).toBe('HC2');
    expect(parseDeviceClass('HC5', 'dry-run')).toBe('HC5');
  });
});
