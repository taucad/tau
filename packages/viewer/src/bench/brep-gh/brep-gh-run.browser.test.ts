/**
 * Hardware bench kit (W20): Gate GH's protocol, as the re-measure GH-2 defines it (principal architect ruling PA-4 § 1.5
 * and § 2). Declares the pass lines in the results before any measurement, times the shipped programs on every table in
 * two runs and two views, runs H2 to H7 beside them from the stored tables and GLBs, and returns one results file with the adapter's
 * description and limits and no project data (fixture names, counts and times only; no geometry, no table bytes).
 *
 * Measurement protocol (charter, Gate GH): 2,560 x 1,440 on desktop classes and the device's own size elsewhere; GPU
 * timestamp queries where the adapter offers them and submit-to-`onSubmittedWorkDone` otherwise; 200 frames after
 * warm-up, fewer where a row is clearly past its line (`brep-gh-rows.browser.test.ts`: the row says so); the mesh baseline is the same build's GLB drawn by the same host in the same page. The `dry-run` profile
 * runs every row with a few frames at small sizes: on a software adapter it proves the kit, never a frame time.
 */

// oxlint-disable no-await-in-loop -- Rows run one after another on one device: a row's frames must not overlap.
// oxlint-disable no-bitwise -- Ids are bit fields shared with the WGSL.

import { z } from 'zod';
import {
  CapsTooLargeError,
  DeviceLostError,
  cameraOf,
  createBenchHost,
  gridRungs,
  pixelRay,
} from '#bench/brep-gh/brep-gh-host.browser.test.js';
import type {
  BenchHost,
  BenchView,
  HostStartup,
  Readback,
  SectionPiece,
  TableTechnique,
} from '#bench/brep-gh/brep-gh-host.browser.test.js';
import {
  RowLimitError,
  dryBounds,
  hardwareBounds,
  p95LowerBound,
  packSamples,
  pause,
  planFrame,
  restEffectOf,
  rowMilliseconds,
  sampleRow,
} from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import type { FramePlan, WorkBounds } from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import {
  blockerOf,
  endDrawing,
  foreignFile,
  isDrawnIn,
  leftOutRows,
  memorySchema,
  memoryVersion,
  remember,
  resultsSchema,
  resultsVersion,
  rowStates,
  settleMemory,
  stateOf,
  withMemory,
} from '#bench/brep-gh/brep-gh-resume.js';
import type { BenchMemory, Pass, RowRecord, RowState, RowUse } from '#bench/brep-gh/brep-gh-resume.js';
import { curveTestsOf, workloadOf } from '#bench/brep-gh/brep-gh-workload.browser.test.js';
import { meshBaselineOf } from '#bench/brep-gh/brep-gh-glb.browser.test.js';
import {
  cpuFaceHit,
  evaluateProgram,
  layoutAgreement,
  relocateOutputs,
} from '#bench/brep-gh/brep-gh-cpu.browser.test.js';
import type { CpuFaceHit, CpuRay, ParametricArtifact } from '#bench/brep-gh/brep-gh-cpu.browser.test.js';
import type { BrepTablePackCounts } from '#graphics/three/materials/brep-table-pack.js';
import type { DecodedTable, PackedTable } from '#bench/brep-gh/brep-gh-table.browser.test.js';

/** The device classes of Gate GH. */
export const deviceClasses = ['HC1', 'HC2', 'HC3', 'HC4', 'HC5'] as const;

/** A device class of Gate GH. */
export type DeviceClass = (typeof deviceClasses)[number];

/** The measuring rules' version: a change that makes new rows unlike old ones raises it, and nothing resumes across it. */
export const benchProtocolVersion = 4;

/** The bench's profiles: the operator's `hardware` session, or a `dry-run` that proves the kit. */
export type BenchProfileName = 'hardware' | 'dry-run';

/**
 * The device class a run stands for, or an error before anything is measured: a run with no class has no frame line
 * and could only read FA or FC. A hardware session names HC1 to HC4; HC5, the software adapter, is the dry run.
 *
 * @param value - `BREP_GH_CLASS`, or the page's choice.
 * @param profile - The run's profile.
 * @returns The class.
 */
export const parseDeviceClass = (value: string | undefined, profile: BenchProfileName): DeviceClass => {
  const known = deviceClasses.find((deviceClass) => deviceClass === value);
  if (!known) {
    throw new Error(
      `BREP_GH_CLASS must be one of ${deviceClasses.join(', ')}; got ${value ? `"${value}"` : 'nothing'}`,
    );
  }
  if (profile === 'hardware' && known === 'HC5') {
    throw new Error('HC5 is the software adapter: run the dry run (viewer:bench:brep-gh:dry) instead');
  }
  return known;
};

/** The fixtures each measurement reads (charter: Gate GH's measurement table and the ladder). */
export const benchFixtures = {
  /**
   * GH-2's tables: every one of H1 and H3, what decides first. `wavy-vase`'s grids settle H3 alone; then the two tables
   * whose miss reverses PA-4 § 1.4; then the other tables that missed on 2026-12-22; then those that held.
   */
  gate: [
    'wavy-vase',
    'step-planetary-gearbox',
    'v8-engine',
    'heat-exchanger',
    'spur-gearbox',
    'helical-gear',
    'gridfinity-box',
    'bottle',
    'drinking-glass',
    'six-axis-arm',
    't-slot-rail',
    'lego',
    'hollow-box',
    'ibeam',
  ],
  h1: [
    'hollow-box',
    't-slot-rail',
    'ibeam',
    'lego',
    'gridfinity-box',
    'drinking-glass',
    'spur-gearbox',
    'six-axis-arm',
    'heat-exchanger',
    'v8-engine',
    'step-planetary-gearbox',
  ],
  h3: ['wavy-vase', 'helical-gear', 'bottle'],
  h4: [
    { fixture: 'gridfinity-box', cut: 'x', label: 'x = centre' },
    {
      fixture: 'gridfinity-box',
      cut: 'xy',
      label: 'quadrant x > centre, y > centre',
    },
    { fixture: 'drinking-glass', cut: 'x', label: 'x = centre' },
    { fixture: 'helical-gear', cut: 'z', label: 'z = centre' },
    { fixture: 'six-axis-arm', cut: 'x', label: 'x = centre' },
    { fixture: 'six-axis-arm', cut: 'z', label: 'z = centre' },
  ],
  h6: ['hollow-box', 'ibeam', 'drinking-glass'],
  h7: [
    'hollow-box',
    't-slot-rail',
    'ibeam',
    'lego',
    'gridfinity-box',
    'drinking-glass',
    'bottle',
    'wavy-vase',
    'helical-gear',
    'spur-gearbox',
    'six-axis-arm',
    'heat-exchanger',
    'v8-engine',
    'step-planetary-gearbox',
  ],
} as const;

/** The two S6 views (azimuth, elevation in degrees): front-above and back-below. */
export const benchViews = [
  { azimuth: 35, elevation: 28 },
  { azimuth: 215, elevation: -24 },
] as const;

/** GH-2's views: the whole model framed, and the same direction from half the eye distance. */
export const gateViews = ['framed', 'half'] as const;

/** One of {@link gateViews}. */
export type GateView = (typeof gateViews)[number];

/** GH-2 takes every row twice, on two devices with other work between them; both runs must pass. */
export const gateRuns = [1, 2] as const;

/** The lowest rung at which the half-distance view may hold its line (PA-4 § 1.5). */
const halfDistanceRung = 0.71;

/** What `BREP_GH_ONLY` may name; H1's rows are GH-2's. */
const measurementNames = ['GH2', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7'] as const;

/** Governor rungs (resolution scale per side) the frame rows descend through, after the field bench's scales. */
export const governorRungs = [1, 0.71, 0.5, 0.35] as const;

/** Where the bench gets its bytes: the vitest entry and the page each pass their own loader. */
export type FixtureSource = {
  table: (id: string) => Promise<Uint8Array<ArrayBuffer>>;
  glb: (id: string) => Promise<Uint8Array<ArrayBuffer>>;
  artifact: (id: string) => Promise<ParametricArtifact>;
};

/** Where a run keeps its results file and the adapter's memory: the machine's disk (the command) or the browser's storage (the page). */
export type BenchStore = {
  load: (name: string) => Promise<string | undefined>;
  /** Replaces the file whole; answers why the run should stop now, or nothing. */
  save: (name: string, text: string) => Promise<readonly string[]>;
};

/** What the operator chose. */
export type BenchOptions = {
  profile: BenchProfileName;
  deviceClass: DeviceClass;
  /** Drawing size of the frame rows; defaults to the class's (2,560 x 1,440 on desktop classes). */
  size?: { width: number; height: number };
  /** The display's refresh interval, measured by the caller (`requestAnimationFrame`). */
  displayIntervalMilliseconds?: number;
  /** Only these measurements (`GH2`, `H2` ... `H7`); all by default. */
  only?: readonly string[];
  /** Only these fixtures; all by default. */
  fixtures?: readonly string[];
  source: FixtureSource;
  userAgent: string;
  /** The measured code: rows of another commit are never resumed. */
  commit: string;
  store?: BenchStore;
  /** Also time Newton on H3's freeform fixtures, after everything else. PA-4 rejects it: these rows decide nothing. */
  newton?: boolean;
  /** Also time the hierarchy trace on H2's fixtures, last of all. PA-4 rejects it for display. */
  hierarchy?: boolean;
  /** Draw, last of all, the rows an earlier run ended in without a word or that raised a WebGPU error. */
  retry?: boolean;
  /** Stop before the first row past this many minutes. */
  budgetMinutes?: number;
  /** The preflight's warnings, for the file. */
  warnings?: readonly string[];
  /** The kit's own checks: other work bounds, a shorter wait after a loss, and a hook before each row's GPU work. */
  bounds?: WorkBounds;
  recoveryMilliseconds?: number;
  onRow?: (row: string, host: BenchHost) => void;
  /** Told before every wait that follows a row's work: how the row ended is saved by then. */
  onWait?: (after: 'work' | 'loss' | 'opening') => void;
  /** Told each technique before it is drawn. */
  onDraw?: (technique: string) => void;
  onProgress?: (line: string) => void;
};

const statsSchema = z.object({
  count: z.number().int().nonnegative(),
  median: z.number().optional(),
  p95: z.number().optional(),
  max: z.number().optional(),
});

/** Statistics of a sample of milliseconds. */
export type BenchStats = z.infer<typeof statsSchema>;

/** What D39 reads from a table before it is drawn, from the presenter's own pack: no view and no GPU in it. */
const staticCostSchema = z.object({
  /** The most trim curves any point of a face is tested against: those of the fullest band of a trim index. */
  curvesInFullestBand: z.number().int(),
  faces: z.number().int(),
  /** Faces drawn: one for each face of each drawn instance. */
  draws: z.number().int(),
  gridTriangles: z.number().int(),
});

/** A table's static cost (D39). */
export type StaticCost = z.infer<typeof staticCostSchema>;

const frameRowSchema = z.object({
  fixture: z.string(),
  /** `framed`: the whole model. `half`: the same direction from half the eye distance. */
  view: z.enum(gateViews),
  /** GH-2's run, 1 or 2; 1 for the rows of a measurement taken once. */
  run: z.number().int(),
  technique: z.string(),
  scale: z.number(),
  size: z.object({ width: z.number().int(), height: z.number().int() }),
  /** Measured frames; `plannedFrames` unless the row stopped early. */
  frames: z.number().int(),
  plannedFrames: z.number().int(),
  warmupFrames: z.number().int(),
  /**
   * How `milliseconds` was measured. `whole-frame`: the frame in one submission. `bands`: the frame as
   * `submissionsPerFrame` horizontal bands, one submission each, summed; the vertex work and each pass's load and store
   * repeat in every band, so the sum is at or above the whole frame's time, by about `repeatedMilliseconds`. `not-timed`: no frame of this size.
   */
  method: z.enum(['whole-frame', 'bands', 'not-timed']),
  submissionsPerFrame: z.number().int(),
  longestSubmissionMilliseconds: z.number().optional(),
  /** For `bands`: what the bands of a frame repeat, from a measured submission of one row of its pixels. */
  repeatedMilliseconds: z.number().optional(),
  /**
   * `measured`: every planned frame. `stopped-past-line`: no further frame could bring p95 under 1.5 times the
   * governor line. `stopped-row-time`: the row's time bound. `predicted-too-long`: smaller frames put a full one over
   * the frame bound. `device-lost`: the GPU device was lost in this row.
   * `cut-off`: a run ended in this row without a word (a crash, a power cut, a kill), or by hand twice: it is left out.
   * `gpu-error`: the device reported an uncaptured error in this row (`errors`), so its times settle nothing.
   */
  outcome: z.enum([
    'measured',
    'stopped-past-line',
    'stopped-row-time',
    'predicted-too-long',
    'device-lost',
    'cut-off',
    'gpu-error',
  ]),
  /**
   * For a row in bands or not `measured`: what the p95 of all planned frames, each in one submission, is not below.
   * From the measured frames' order statistics, less `repeatedMilliseconds`, or, for `predicted-too-long`, the time of the largest smaller frame drawn.
   */
  p95LowerBound: z.number().optional(),
  predictedMilliseconds: z.number().optional(),
  timing: z.enum(['timestamp-query', 'submitted-work-done']),
  /** Of the measured frames: for a row that stopped early, of those alone. */
  milliseconds: statsSchema,
  submittedMilliseconds: statsSchema,
  /**
   * Every frame of the row in the order drawn, in hundredths of a millisecond by the row's clock; an untimed frame
   * after a rest is marked `r` and is in no statistic (`unpackSamples` of brep-gh-rows.browser.test.ts).
   */
  samples: z.string().optional(),
  /** Set for a row with rests: what they did to its frames, and the p95 it would have with the untimed ones counted. */
  rests: z
    .object({
      count: z.number().int(),
      untimedMedian: z.number(),
      nextMedian: z.number(),
      p95Counted: z.number(),
    })
    .optional(),
  /** On the shipped programs' rows: what the time is to be read against (D39's budget). */
  staticCost: staticCostSchema.optional(),
});

/** One frame-time row. */
export type FrameRow = z.infer<typeof frameRowSchema>;

const lineSchema = z.object({
  measurement: z.string(),
  line: z.string(),
  value: z.number().optional(),
  /** Where the line is set: Gate GH's criteria table, or the principal architect's ruling. */
  source: z.enum(['charter', 'G2 ruling 19', 'PA-4']),
  decision: z.string(),
});

const mismatchSchema = z.object({
  tableOnly: z.number().int(),
  meshOnly: z.number().int(),
  otherFace: z.number().int(),
});

const correctnessSchema = z.object({
  fixture: z.string(),
  view: z.string(),
  coveredPixels: z.number().int(),
  /** A1: pixels more than one pixel from an id change in the mesh render whose id differs. */
  interiorMismatch: mismatchSchema,
  /** S6's count, interior in both renders: kept to compare with S6's 0 on 22 views. */
  s6InteriorMismatch: mismatchSchema,
  edgePixelMismatch: z.number().int(),
  /** Interior other-face pixels where the CPU hits both faces within A2's line: coincident faces, not counted in A1. */
  coincidentFaceTies: z.number().int(),
  /**
   * A1's mismatches by the CPU's reading: `tableFrame` where the table frame is wrong, `meshDeviation` where the CPU
   * confirms the table frame and the kernel's mesh departs from the exact faces by more than a pixel.
   */
  interiorAttribution: z.object({ tableFrame: z.number().int(), meshDeviation: z.number().int() }),
  /**
   * The evidence for each attributed A1 pixel (the first 32): its position, the two frames' ids and the CPU's own
   * distance along the pixel's ray to each named face (`null`: no exact hit), and whose error it is.
   */
  mismatchEvidence: z.array(
    z.object({
      x: z.number().int(),
      y: z.number().int(),
      tableId: z.number().int(),
      meshId: z.number().int(),
      cpuTableMillimetres: z.number().nullable(),
      cpuMeshMillimetres: z.number().nullable(),
      owner: z.enum(['table', 'mesh']),
    }),
  ),
  /** A4, on the mesh-interior mask; `meshDeviation` counts the differing samples the CPU gives to the mesh. */
  pick: z.object({
    samples: z.number().int(),
    interior: z.number().int(),
    interiorDiffer: z.number().int(),
    meshDeviation: z.number().int(),
  }),
  /** A2: CPU intersections from the ray's origin; `missed` pixels have no CPU hit on the face the GPU names. */
  depth: z.object({
    checked: z.number().int(),
    freeform: z.number().int(),
    missed: z.number().int(),
    unsupported: z.number().int(),
    maxMillimetres: z.number(),
    /** Freeform samples beside a depth jump of the mesh frame, a face's own silhouette: not in the line (PA-4 § 3). */
    silhouette: z.object({ checked: z.number().int(), maxMillimetres: z.number() }),
  }),
  /** Every pixel a grid drew: how far its drawn point, projected, is from the pixel's centre, in pixels (PA-5 § 3). */
  drawnPoint: z.object({ pixels: z.number().int(), maxOffsetPixels: z.number() }),
});

const standingSchema = z.enum(['holds', 'misses', 'open']);

/** How a row, a fixture or a set of fixtures stands against a line; `open` where nothing measured settles it. */
type Standing = z.infer<typeof standingSchema>;

/** One view of one run in {@link gateTableSchema}: the rung that settles it, and its 95th percentile. */
const gateReadingSchema = z.object({
  standing: standingSchema,
  scale: z.number().optional(),
  p95: z.number().optional(),
  /** Set where the row has no whole-frame p95: what it is not below. */
  p95LowerBound: z.number().optional(),
});

/**
 * Trim curves the shipped programs test, a view each: the mean over every pixel of the screen, background included
 * (PA-5 § 4), counted on the CPU over the analytic faces. PA-4's line of 20 is the framed view's; the half-distance view
 * is judged by its time alone.
 */
const curveTestsSchema = z.object({ framed: z.number(), half: z.number() });

/** GH-2 on one table: both views in both runs, beside the static cost D39's budget is fitted on. */
const gateTableSchema = z.object({
  fixture: z.string(),
  standing: standingSchema,
  staticCost: staticCostSchema.optional(),
  curveTests: curveTestsSchema.optional(),
  runs: z.array(z.object({ run: z.number().int(), framed: gateReadingSchema, half: gateReadingSchema })),
});

/** GH-2's reading of one table. */
export type GateTable = z.infer<typeof gateTableSchema>;

const rowStateSchema = z.enum(Object.keys(rowStates) as [RowState, ...RowState[]]);

const rowRecordSchema = z.object({
  state: z.union([rowStateSchema, z.literal('drawing')]),
  from: rowStateSchema.optional(),
  step: z.string(),
  fixture: z.string(),
  techniques: z.array(z.string()),
  reason: z.string().optional(),
  by: z.string().optional(),
  run: z.string().optional(),
});

/** The adapter's memory (`BenchMemory` of brep-gh-resume.ts), one small file for every commit and browser. */
const benchMemorySchema = z.object({
  schema: z.literal(memorySchema),
  version: z.literal(memoryVersion),
  adapter: z.string(),
  rows: z.record(z.string(), rowRecordSchema),
});

/** The results file's schema: one file for every run of one commit, adapter, browser and protocol. */
export const benchResultsSchema = z.object({
  schema: z.literal(resultsSchema),
  version: z.literal(resultsVersion),
  createdAt: z.string(),
  /** Taken after the lines are declared and immediately before the first measurement (H5's pipeline creation). */
  measuredFrom: z.string(),
  /** Set when nothing is pending. */
  finishedAt: z.string().optional(),
  source: z.object({ commit: z.string() }),
  profile: z.enum(['hardware', 'dry-run']),
  deviceClass: z.string(),
  userAgent: z.string(),
  /** Set when every frame time came from a software adapter: such a time decides nothing (D24, D25). */
  softwareAdapter: z.boolean(),
  adapter: z.object({
    vendor: z.string(),
    architecture: z.string(),
    device: z.string(),
    description: z.string(),
  }),
  features: z.array(z.string()),
  limits: z.record(z.string(), z.number()),
  timestampQuery: z.boolean(),
  display: z.object({ intervalMilliseconds: z.number().optional() }),
  protocol: z.object({
    size: z.object({ width: z.number().int(), height: z.number().int() }),
    correctnessSize: z.object({
      width: z.number().int(),
      height: z.number().int(),
    }),
    warmupFrames: z.number().int(),
    frames: z.number().int(),
    rungs: z.array(z.number()),
    timing: z.enum(['timestamp-query', 'submitted-work-done']),
    version: z.literal(benchProtocolVersion),
    /** `WorkBounds` of brep-gh-rows.browser.test.ts; a bound left out is none. */
    bounds: z.record(z.string(), z.number()),
  }),
  /** Every run that added rows to this file. */
  sessions: z.array(
    z.object({
      startedAt: z.string(),
      finishedAt: z.string().optional(),
      displayIntervalMilliseconds: z.number().optional(),
      rows: z.number().int(),
      /** Why the run ended before its steps did. */
      stopped: z.string().optional(),
      warnings: z.array(z.string()),
    }),
  ),
  /** Steps no later run takes again. */
  finished: z.array(z.string()),
  /** Steps of a whole session not measured yet. */
  pending: z.array(z.string()),
  /** Where each row stands (brep-gh-resume.ts): what a later run draws, leaves out, and why. */
  rows: z.record(z.string(), rowRecordSchema),
  /** Rows the GPU device was lost in; each run went on with a fresh device. */
  losses: z.array(z.object({ row: z.string(), at: z.string(), reason: z.string(), message: z.string() })),
  /** Uncaptured WebGPU errors, each against the row it came in: that row settles nothing, and the others stand. */
  errors: z.array(z.object({ row: z.string(), at: z.string(), message: z.string() })),
  /** What the GPU's rests did to the 95th percentiles, in words. */
  restEffect: z.array(z.string()),
  /** What explains the frame times, a fixture each, at full size on the framed view: counted on the CPU from the table. */
  workload: z.array(
    z.object({
      fixture: z.string(),
      facesByKind: z.record(z.string(), z.number().int()),
      parts: z.number().int(),
      trimCurves: z.object({ line: z.number().int(), arc: z.number().int(), bezier: z.number().int() }),
      trimCurvesPerFace: z.object({ mean: z.number(), max: z.number().int() }),
      proxyFragmentsPerPixel: z.number(),
      /** Without the trim index: what the bench's own proxies test and the shipped ones no longer do. */
      trimCurvesPerPixel: z.number(),
      topTenFacesShare: z.number(),
      /** The shipped programs' draws, and their ids against the mesh frame at the correctness size. */
      shipped: z.object({
        analyticDraws: z.number().int(),
        grids: z.number().int(),
        gridTriangles: z.number().int(),
        trimIndexFaces: z.number().int(),
        trimIndexBytes: z.number().int(),
        coveredPixels: z.number().int(),
        interiorMismatch: mismatchSchema,
        edgePixelMismatch: z.number().int(),
      }),
    }),
  ),
  /** Declared before the first measurement: `declaredAt` is at most `measuredFrom`. */
  lines: z.object({ declaredAt: z.string(), entries: z.array(lineSchema) }),
  /** GH-2's rows, H1's with them: the shipped programs on every table, twice, and the mesh frames beside them. */
  gate: z.array(frameRowSchema),
  /** What a pixel of each GH-2 view tests, a table each. */
  curveTests: z.array(curveTestsSchema.extend({ fixture: z.string() })),
  /** GH-2 read from `gate` and `curveTests`, a table each. */
  tables: z.array(gateTableSchema),
  h2: z.array(frameRowSchema),
  /**
   * The tile-list row (D37, G2 ruling 14), beside H2: its frames are H2's `tiles+grid16` rows (binning included in
   * each frame). Here, per fixture at full size, the compute binning alone (recorded on every adapter, no line: GH
   * rules), the lists' fill (adapter-independent) and, at the correctness size, the pixels whose id differs from the
   * proxies' frame, which walks no list.
   */
  tiles: z.array(
    z.object({
      fixture: z.string(),
      size: z.object({ width: z.number().int(), height: z.number().int() }),
      timing: z.enum(['timestamp-query', 'submitted-work-done']),
      binMilliseconds: statsSchema,
      tiles: z.number().int(),
      capacity: z.number().int(),
      meanEntries: z.number(),
      maxEntries: z.number().int(),
      emptyTiles: z.number().int(),
      overflowTiles: z.number().int(),
      coveredPixels: z.number().int(),
      /** Pixels whose id differs from the proxies', apart from coincident-face ties. */
      idPixelsDiffer: z.number().int(),
      /** Pixels whose ids differ where both frames hit within 0.05 mm (two coincident faces: neither is wrong). */
      coincidentFaceTies: z.number().int(),
    }),
  ),
  h3: z.array(frameRowSchema),
  h4: z.array(
    z.object({
      fixture: z.string(),
      cut: z.string(),
      plain: frameRowSchema,
      withCaps: frameRowSchema,
      meshWithCaps: frameRowSchema,
      capPixels: z.object({
        table: z.number().int(),
        mesh: z.number().int(),
        differ: z.number().int(),
      }),
    }),
  ),
  h5: z.object({
    modules: z.number().int(),
    pipelines: z.number().int(),
    coldMilliseconds: z.number(),
    cachedMilliseconds: z.number(),
    compilationMessages: z.array(z.string()),
    /** From `maxStorageBuffersInFragmentStage` where the adapter reports it, else the per-stage limit. */
    storageBuffersInFragment: z.boolean(),
    /** The shipped programs' own set, created after the measured one and in neither time above. */
    shipped: z.object({ modules: z.number().int(), pipelines: z.number().int(), milliseconds: z.number() }),
  }),
  h6: z.array(
    z.object({
      fixture: z.string(),
      slot: z.string(),
      /** What the step's frame draws: the bench's own proxies, without a trim index. Not the shipped programs. */
      technique: z.string(),
      steps: z.number().int(),
      guardFailures: z.number().int(),
      layoutWordError: z.number(),
      movedSegments: z.number().int(),
      /** Faces the version 1 writer made right-handed, whose words the program's are reflected into. */
      reflectedFaces: z.number().int(),
      boundsContain: z.boolean(),
      evaluateMilliseconds: statsSchema,
      uploadMilliseconds: statsSchema,
      frameMilliseconds: statsSchema,
      stepMilliseconds: statsSchema,
      /** Each step, as {@link frameRowSchema}'s `samples`. */
      stepSamples: z.string(),
      meshUploadAndFrameMilliseconds: statsSchema,
    }),
  ),
  h7: z.object({
    rows: z.array(correctnessSchema),
    atan2: z.array(
      z.object({
        y: z.number(),
        x: z.number(),
        builtin: z.number(),
        own: z.number(),
        expected: z.number(),
      }),
    ),
  }),
  /** A3: shader modules and pipelines created after warm-up, across every row, swap and cut. */
  a3: z.object({
    modulesAfterWarmup: z.number().int(),
    pipelinesAfterWarmup: z.number().int(),
  }),
  verdict: z.object({
    deviceClass: z.string(),
    outcome: z.string(),
    reasons: z.array(z.string()),
  }),
  skipped: z.array(
    z.object({
      measurement: z.string(),
      fixture: z.string().optional(),
      reason: z.string(),
    }),
  ),
});

/** The results file. */
export type BenchResults = z.infer<typeof benchResultsSchema>;

const percentile = (sorted: readonly number[], share: number): number =>
  sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)]!;

/** Median, 95th percentile and maximum of a sample. */
export const statsOf = (values: readonly number[]): BenchStats => {
  if (values.length === 0) {
    return { count: 0 };
  }
  const sorted = values.toSorted((a, b) => a - b);
  return {
    count: sorted.length,
    median: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    max: sorted.at(-1),
  };
};

/** The frame line of a class: GH-2's and H1's 95th percentile (charter, Gate GH decision criteria). */
const classFrameLine = (deviceClass: DeviceClass): number | undefined => {
  if (deviceClass === 'HC1' || deviceClass === 'HC2') {
    return 16.7;
  }
  if (deviceClass === 'HC3' || deviceClass === 'HC4') {
    return 33;
  }
  return undefined;
};

const governorLine = 50;
const depthLine = 0.05;

/**
 * The most a grid's drawn point may project from its pixel's centre, in pixels (PA-5 § 3). A rasterizer keeps at least 4
 * sub-pixel bits, so its corners move by at most 1/16 a side; past this the grid itself is misplaced, and A2, which
 * follows the drawn point, would not see it.
 */
const drawnPointLine = 1 / 8;

/** The `atan2` probe's inputs: the quadrant edges where a driver's builtin has gone wrong (X4). */
const atan2Inputs: Array<[number, number]> = [
  [0, -1],
  [0, 1],
  [1, 0],
  [-1, 0],
  [1, -1],
  [-1, -1],
  [1e-30, -1],
  [-1e-30, -1],
];

/** The `atan2` probe's tolerance against the CPU's 64-bit `Math.atan2`, in radians. */
const atan2Line = 1e-6;

/** The lines, as Gate GH's criteria table and the principal architect's rulings state them, declared before measuring. */
const declareLines = (deviceClass: DeviceClass): BenchResults['lines']['entries'] => {
  const frameLine = classFrameLine(deviceClass);
  const atMost = `p95 at most ${frameLine ?? 'n/a (HC5)'} ms`;
  return [
    {
      measurement: 'GH-2',
      line: `framed view, the shipped programs with grids: ${atMost} at full size; two runs, both pass`,
      value: frameLine,
      source: 'PA-4',
      decision:
        "D39, decided for each table: the table view may be a table's default when it holds both GH-2 lines; the budget over the static cost must admit no table that misses one",
    },
    {
      measurement: 'GH-2',
      line: `view at half the eye distance, the shipped programs with grids: ${atMost} at rung ${halfDistanceRung} or above; two runs, both pass`,
      value: frameLine,
      source: 'PA-4',
      decision: 'As the framed line; a table that misses it alone asks for tiles in the presenter (W45b)',
    },
    {
      measurement: 'H7',
      line: `A1 interior mismatches 0; A2 depth at most ${depthLine} mm on every view (on a grid, along the drawn point's own ray, which projects within ${drawnPointLine} pixel of the pixel's centre), with at least one sample checked and none missed; A4 interior pick samples that differ 0; the shaders' own atan2 within ${atan2Line} rad of the CPU on all ${atan2Inputs.length} probes`,
      value: 0,
      source: 'charter',
      decision: 'Blocks the class on a correctness failure, whatever the speed: FC',
    },
    {
      measurement: 'H1',
      line: `where no table holds GH-2's lines: some governor rung of the framed view keeps p95 at or under ${governorLine} ms on every analytic rung`,
      value: governorLine,
      source: 'charter',
      decision: 'FA (mesh at rest, table for edits), with H7 passing and the H6 edit comparison below',
    },
    {
      measurement: 'H3',
      line: `on every H3 fixture, the shipped grids hold GH-2's framed line (${atMost}); a fixed grid size stands in where they miss it`,
      value: frameLine,
      source: 'charter',
      decision:
        'The freeform technique at rest and while interacting (D22): a miss asks for a coarser interacting plan. FB (table-driven patches) when no table holds and this does',
    },
    {
      measurement: 'H2',
      line: "tile lists' p95 below the proxies' p95 at full size on the majority of the class's fixtures, both without a trim index and with the same grids; rows with Newton do not count",
      source: 'PA-4',
      decision: 'The analytic technique for the class (D22, D37): proxies stay unless this holds',
    },
    {
      measurement: 'H4',
      line: `the shipped programs' frame with caps, grids included: ${atMost}, decided for each table`,
      value: frameLine,
      source: 'PA-4',
      decision: 'Caps every frame for a table that holds it, otherwise at rest only (W42)',
    },
    {
      measurement: 'H5',
      line: 'cold creation of the fixed pipelines at most 250 ms; storage buffers bind in the fragment stage',
      value: 250,
      source: 'G2 ruling 19',
      decision: 'Whether warm-up may precede the first frame; storage buffers or data textures (W40)',
    },
    {
      measurement: 'H6',
      line: "a program-lane step beats the mesh path's whole edit. The kit tests the sufficient form: H6 step p95 below the mesh path's upload-and-frame p95, since the kernel's time is at least 0; otherwise the comparison needs the kernel's time",
      source: 'charter',
      decision: 'Part of the FA criterion; unresolved by the kit when the sufficient form does not hold',
    },
    {
      measurement: 'H6',
      line: "p95 of evaluation + upload + frame at most one display interval; the frame is the bench's own proxies', without a trim index, since the artifacts write that word block and not the shipped one",
      source: 'charter',
      decision:
        'One sample a display frame during a drag (holds) or throttled (fails) (W43); the shipped programs are not timed in a drag',
    },
  ];
};

const viewName = (index: number): string => `v${index + 1}`;

const sizeOfClass = (options: BenchOptions): { width: number; height: number } => {
  if (options.size !== undefined) {
    return options.size;
  }
  if (options.profile === 'dry-run') {
    return { width: 256, height: 144 };
  }
  return { width: 2560, height: 1440 };
};

const cutPieces = (cut: string, bounds: number[]): SectionPiece[] => {
  const centre = [0, 1, 2].map((axis) => (bounds[axis]! + bounds[axis + 3]!) / 2);
  const half = (axis: number): [number, number, number, number] => {
    const normal: [number, number, number] = [0, 0, 0];
    normal[axis] = 1;
    return [...normal, centre[axis]!];
  };
  if (cut === 'xy') {
    return [{ first: half(0), second: half(1) }];
  }
  return [{ first: half(cut === 'z' ? 2 : 0) }];
};

/** The id planes of two renders of one view. */
export type IdFrames = {
  table: Pick<Readback, 'width' | 'height' | 'id'>;
  mesh: Pick<Readback, 'width' | 'height' | 'id'>;
};

/**
 * Pixels within one pixel of an id change in the given renders. A1 and A4 take the mask from the kernel's own mesh
 * render alone (the charter's "more than 1 pixel from a boundary"); S6's reproduction count takes it from both.
 *
 * @param renders - One render, or both.
 * @returns 1 where a pixel is near an edge.
 */
const nearEdgeMask = (renders: ReadonlyArray<IdFrames['mesh']>): Uint8Array<ArrayBuffer> => {
  const { width, height } = renders[0]!;
  const near = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      for (let dy = -1; dy <= 1 && near[index] === 0; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
            continue;
          }
          const other = ny * width + nx;
          if (renders.some((render) => render.id[other] !== render.id[index])) {
            near[index] = 1;
            break;
          }
        }
      }
    }
  }
  return near;
};

type Mismatch = { tableOnly: number; meshOnly: number; otherFace: number };

const countMismatch = ({ table, mesh }: IdFrames, near: Uint8Array<ArrayBuffer>): Mismatch & { edge: number } => {
  const counts = { tableOnly: 0, meshOnly: 0, otherFace: 0, edge: 0 };
  for (let index = 0; index < table.id.length; index += 1) {
    const a = table.id[index]!;
    const b = mesh.id[index]!;
    if (a === b) {
      continue;
    }
    if (near[index] === 1) {
      counts.edge += 1;
    } else if (a !== 0 && b !== 0) {
      counts.otherFace += 1;
    } else if (a === 0) {
      counts.meshOnly += 1;
    } else {
      counts.tableOnly += 1;
    }
  }
  return counts;
};

/** A1 and A4 of one view, the mesh-interior mask A2 samples from, and the interior mismatch pixels. */
export type PixelAgreement = Pick<
  BenchResults['h7']['rows'][number],
  'coveredPixels' | 'interiorMismatch' | 's6InteriorMismatch' | 'edgePixelMismatch' | 'pick'
> & { meshNearEdge: Uint8Array<ArrayBuffer>; interiorMismatchPixels: number[] };

/**
 * A1 and A4 of one view: the table frame's face ids against the kernel's own mesh frame. A pixel is interior when no
 * id changes within one pixel of it in the mesh render, so an isolated wrong pixel, a hole or a thin wrong line in the
 * table frame counts. S6's two-render count (interior in both renders) is kept beside it for the reproduction.
 *
 * @param frames - The id planes of the table and mesh renders of one view.
 * @returns The counts and the mesh-interior mask.
 */
export const pixelAgreement = (frames: IdFrames): PixelAgreement => {
  const { table, mesh } = frames;
  const meshNearEdge = nearEdgeMask([mesh]);
  const { edge, ...interiorMismatch } = countMismatch(frames, meshNearEdge);
  const { edge: _s6Edge, ...s6InteriorMismatch } = countMismatch(frames, nearEdgeMask([table, mesh]));
  let coveredPixels = 0;
  for (let index = 0; index < table.id.length; index += 1) {
    coveredPixels += table.id[index] === 0 && mesh.id[index] === 0 ? 0 : 1;
  }
  const interiorMismatchPixels: number[] = [];
  for (let index = 0; index < table.id.length; index += 1) {
    if (table.id[index] !== mesh.id[index] && meshNearEdge[index] === 0) {
      interiorMismatchPixels.push(index);
    }
  }
  // A4: a pick on a 4-pixel grid, as the viewer makes it: one pixel of the id target.
  const pick = { samples: 0, interior: 0, interiorDiffer: 0, meshDeviation: 0 };
  for (let y = 2; y < table.height; y += 4) {
    for (let x = 2; x < table.width; x += 4) {
      const index = y * table.width + x;
      pick.samples += 1;
      if ((table.id[index] === 0 && mesh.id[index] === 0) || meshNearEdge[index] === 1) {
        continue;
      }
      pick.interior += 1;
      if (table.id[index] !== mesh.id[index]) {
        pick.interiorDiffer += 1;
      }
    }
  }
  return {
    coveredPixels,
    interiorMismatch,
    s6InteriorMismatch,
    edgePixelMismatch: edge,
    pick,
    meshNearEdge,
    interiorMismatchPixels,
  };
};

/**
 * Whether the mesh frame's depth jumps within one pixel of an interior pixel: a face's own silhouette, where one part of
 * it hides another and no id changes. Depths either side of a pixel lie on a line through its own to first order; at a
 * jump they miss it, by more than ten pixel widths (the presenter's own rows use the same rule, PA-4 § 3).
 *
 * @param mesh - The mesh frame.
 * @param view - Its view.
 * @param index - The pixel.
 * @returns True beside a jump.
 */
export const isAtDepthJump = (
  mesh: Pick<Readback, 'width' | 'height' | 'distance'>,
  view: BenchView,
  index: number,
): boolean => {
  const { forward, tanY } = cameraOf(view);
  const [x, y] = [index % mesh.width, Math.floor(index / mesh.width)];
  if (x === 0 || y === 0 || x === mesh.width - 1 || y === mesh.height - 1) {
    return false;
  }
  const depthAt = (dx: number, dy: number): number => {
    const { direction } = pixelRay(view, x + dx, y + dy);
    const along = direction[0]! * forward[0]! + direction[1]! * forward[1]! + direction[2]! * forward[2]!;
    return mesh.distance[(y + dy) * mesh.width + x + dx]! * along;
  };
  const depth = depthAt(0, 0);
  const pixel = (2 * tanY * depth) / mesh.height;
  return (
    [
      [1, 0],
      [0, 1],
      [1, 1],
      [1, -1],
    ] as const
  ).some(([dx, dy]) => Math.abs(depthAt(dx, dy) + depthAt(-dx, -dy) - 2 * depth) > 10 * pixel);
};

/**
 * How far the grids' drawn points project from the centres of the pixels that drew them.
 *
 * @param table - The table's `check` frame.
 * @param decoded - The table it drew.
 * @param view - Its view.
 * @returns The grids' pixels and the largest distance, in pixels.
 */
export const drawnPointOffset = (
  table: Pick<Readback, 'width' | 'height' | 'id' | 'drawn'>,
  decoded: DecodedTable,
  view: BenchView,
): BenchResults['h7']['rows'][number]['drawnPoint'] => {
  const { forward, right, up, tanX, tanY } = cameraOf(view);
  let pixels = 0;
  let maxOffsetPixels = 0;
  for (const [index, id] of table.id.entries()) {
    const face = id === 0 ? undefined : decoded.parts[(id - 1) >>> 16]?.faces[(id - 1) & 0xff_ff];
    if (face?.surface.kind !== 'bezierSet') {
      continue;
    }
    const along = (axis: readonly number[]): number =>
      table.drawn[index * 3]! * axis[0]! +
      table.drawn[index * 3 + 1]! * axis[1]! +
      table.drawn[index * 3 + 2]! * axis[2]!;
    const depth = along(forward);
    const x = (along(right) / (depth * tanX) + 1) * 0.5 * table.width;
    const y = (1 - along(up) / (depth * tanY)) * 0.5 * table.height;
    const offset = Math.hypot(x - (index % table.width) - 0.5, y - Math.floor(index / table.width) - 0.5);
    pixels += 1;
    // A point at or behind the eye, or none at all, projects nowhere: as far off as JSON can say.
    maxOffsetPixels = Math.max(maxOffsetPixels, depth > 0 && Number.isFinite(offset) ? offset : Number.MAX_VALUE);
  }
  return { pixels, maxOffsetPixels };
};

/** Most A2 samples a view takes, spread evenly over its interior face pixels. */
const depthSamples = 512;

/**
 * A1, A2 and A4 of one view: the table frame against the mesh frame, and the table's depth against the CPU.
 *
 * @param frames - The table and mesh readbacks of the view, the table's a `check` frame.
 * @param decoded - The table the frames drew.
 * @param view - The view (for each pixel's ray).
 * @returns The view's H7 row, without its names.
 */
export const compareViews = (
  { table, mesh }: { table: Readback; mesh: Readback },
  decoded: DecodedTable,
  view: BenchView,
): Omit<BenchResults['h7']['rows'][number], 'fixture' | 'view'> => {
  const { meshNearEdge, interiorMismatchPixels, ...agreement } = pixelAgreement({ table, mesh });
  // Each interior mismatch, read against the CPU's own intersections of the two faces with the pixel's ray. A depth
  // tie between coincident faces of the model (both hit within A2's line) is neither render's error: it is counted
  // apart and leaves A1 and A4. Every other mismatch stays in A1, attributed to the table frame (the CPU puts the
  // table's face elsewhere, or a face of the mesh where the table drew none) or to the mesh's own deviation from the
  // exact faces (the CPU confirms the table frame).
  const attribution = { tableFrame: 0, meshDeviation: 0 };
  const mismatchEvidence: BenchResults['h7']['rows'][number]['mismatchEvidence'] = [];
  const ties = new Set<number>();
  const meshOwned = new Set<number>();
  const cpuHit = (id: number, ray: CpuRay): CpuFaceHit | undefined => {
    const face = id === 0 ? undefined : decoded.parts[(id - 1) >>> 16]?.faces[(id - 1) & 0xff_ff];
    return face ? cpuFaceHit(face, ray) : undefined;
  };
  for (const index of interiorMismatchPixels) {
    const x = index % table.width;
    const y = Math.floor(index / table.width);
    const ray = pixelRay(view, x, y);
    const ofTable = cpuHit(table.id[index]!, ray);
    const ofMesh = cpuHit(mesh.id[index]!, ray);
    const tableDistance = ofTable?.kind === 'hit' ? ofTable.distance : undefined;
    const meshDistance = ofMesh?.kind === 'hit' ? ofMesh.distance : undefined;
    if (
      tableDistance !== undefined &&
      meshDistance !== undefined &&
      Math.abs(tableDistance - meshDistance) <= depthLine
    ) {
      ties.add(index);
      continue;
    }
    // The mesh's: a hole where the mesh's face has no exact hit, or the table's face hit with no nearer hit of the
    // mesh's face. Otherwise the table frame's.
    const ownedByMesh =
      table.id[index] === 0
        ? meshDistance === undefined
        : tableDistance !== undefined && (meshDistance === undefined || meshDistance >= tableDistance);
    if (ownedByMesh) {
      attribution.meshDeviation += 1;
      meshOwned.add(index);
    } else {
      attribution.tableFrame += 1;
    }
    if (mismatchEvidence.length < 32) {
      mismatchEvidence.push({
        x,
        y,
        tableId: table.id[index]!,
        meshId: mesh.id[index]!,
        cpuTableMillimetres: tableDistance ?? null,
        cpuMeshMillimetres: meshDistance ?? null,
        owner: ownedByMesh ? 'mesh' : 'table',
      });
    }
  }
  agreement.interiorMismatch.otherFace -= ties.size;
  const isPickSample = (index: number): boolean =>
    (index % table.width) % 4 === 2 && Math.floor(index / table.width) % 4 === 2;
  for (const index of ties) {
    agreement.pick.interiorDiffer -= isPickSample(index) ? 1 : 0;
  }
  for (const index of meshOwned) {
    agreement.pick.meshDeviation += isPickSample(index) ? 1 : 0;
  }
  // A2: interior pixels where both renders name the same face, sampled across the whole frame.
  const eligible: number[] = [];
  for (let index = 0; index < table.id.length; index += 1) {
    const id = table.id[index]!;
    if (id !== 0 && (id & 0x80_00_00_00) === 0 && id === mesh.id[index] && meshNearEdge[index] === 0) {
      eligible.push(index);
    }
  }
  const depth = {
    checked: 0,
    freeform: 0,
    missed: 0,
    unsupported: 0,
    maxMillimetres: 0,
    silhouette: { checked: 0, maxMillimetres: 0 },
  };
  const step = Math.max(1, eligible.length / depthSamples);
  for (let sample = 0; sample < Math.min(depthSamples, eligible.length); sample += 1) {
    const index = eligible[Math.floor(sample * step)]!;
    const id = table.id[index]!;
    const part = decoded.parts[(id - 1) >>> 16];
    const ordinal = (id - 1) & 0xff_ff;
    const face = part?.faces[ordinal];
    if (!face) {
      depth.unsupported += 1;
      continue;
    }
    const ray = pixelRay(view, index % table.width, Math.floor(index / table.width));
    if (face.surface.kind === 'bezierSet') {
      // The drawn point's own ray: a rasterizer's sub-pixel positions are not the grid's error.
      const point = [0, 1, 2].map((axis) => table.drawn[index * 3 + axis]!);
      const length = Math.hypot(point[0]!, point[1]!, point[2]!);
      ray.direction = point.map((value) => value / length);
    }
    const hit = cpuFaceHit(face, ray);
    if (hit.kind === 'unsupported') {
      depth.unsupported += 1;
      continue;
    }
    depth.freeform += hit.freeform ? 1 : 0;
    // No fixed grid bounds a ray's depth where it grazes the surface: the grids' own silhouettes are kept apart.
    const isSilhouette = hit.freeform && isAtDepthJump(mesh, view, index);
    if (hit.kind === 'miss') {
      depth.missed += isSilhouette ? 0 : 1;
      continue;
    }
    const into = isSilhouette ? depth.silhouette : depth;
    into.checked += 1;
    into.maxMillimetres = Math.max(into.maxMillimetres, Math.abs(hit.distance - table.distance[index]!));
  }
  return {
    ...agreement,
    coincidentFaceTies: ties.size,
    interiorAttribution: attribution,
    mismatchEvidence,
    depth,
    drawnPoint: drawnPointOffset(table, decoded, view),
  };
};

/** The bench's own error that ends a run early with its results kept: a budget, a machine line, too many losses. */
class StopRunError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'StopRunError';
  }
}

/** The most device losses a run goes on after. */
const lossesPerRun = 3;

const softwareAdapterPattern = /swiftshader|lavapipe|llvmpipe|warp|software/iu;

const adapterKey = ({ vendor, architecture, device, description }: BenchResults['adapter']): string =>
  [vendor, architecture, device, description].join('|');

/** A short, stable digest for a file name (FNV-1a, 32 bits). */
const digestOf = (text: string): string => {
  let hash = 0x81_1c_9d_c5;
  for (const character of text) {
    hash = Math.imul(hash ^ character.codePointAt(0)!, 0x01_00_01_93);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
};

/**
 * The results file's name. Everything that must be equal for two runs' rows to stand in one file is in it: profile,
 * class, commit, adapter, browser, size, frame counts, bounds and protocol version.
 *
 * @param results - A results file, or a new run's.
 * @returns The name.
 */
export const resultsFileName = (
  results: Pick<BenchResults, 'profile' | 'deviceClass' | 'source' | 'adapter' | 'userAgent' | 'protocol'>,
): string => {
  const commit = results.source.commit.replace(/^([\da-f]{12})[\da-f]*/u, '$1').replaceAll(/[^\w-]/gu, '-');
  const { size, correctnessSize, warmupFrames, frames, rungs, timing, bounds } = results.protocol;
  // Listed one by one: a file read back holds its keys in the schema's order, and must keep its name.
  const measured = [
    [size.width, size.height, correctnessSize.width, correctnessSize.height],
    [warmupFrames, frames, ...rungs],
    timing,
    Object.keys(bounds)
      .toSorted()
      .map((bound) => [bound, bounds[bound]]),
  ];
  const same = digestOf(JSON.stringify([adapterKey(results.adapter), results.userAgent, measured]));
  return `brep-gh-${results.profile}-${results.deviceClass}-${commit}-p${results.protocol.version}-${same}.json`;
};

/** The name of the adapter's memory: its rows are kept back whatever the commit, the browser or the class. */
export const memoryFileName = (adapter: BenchResults['adapter']): string =>
  `brep-gh-memory-${digestOf(adapterKey(adapter))}.json`;

/** The commit and browser of a run, for a row remembered from it. */
const runOf = ({ source, userAgent }: Pick<BenchResults, 'source' | 'userAgent'>): string => {
  const [browser = userAgent] = /(?:Edg|Firefox|(?:Headless)?Chrome|Version)\/[\d.]+/u.exec(userAgent) ?? [];
  return `commit ${source.commit.replace(/^([\da-f]{12})[\da-f]*/u, '$1')}, ${browser}`;
};

/** A saved file, or a plain error where this bench cannot go on in it. The file is never changed then. */
const loadSaved = async <T>(
  store: BenchStore | undefined,
  name: string,
  schema: z.ZodType<T>,
): Promise<T | undefined> => {
  const text = await store?.load(name);
  if (text === undefined) {
    return undefined;
  }
  const foreign = foreignFile(text);
  const parsed = foreign === undefined ? schema.safeParse(JSON.parse(text)) : undefined;
  if (!parsed?.success) {
    throw new Error(
      `The bench does not start: ${name} is ${foreign ?? 'damaged: it does not hold what the bench writes'}. It is left as it is. Move it away and run the same command again; rows that crashed in it are then not known`,
    );
  }
  return parsed.data;
};

/** A stage of the bench on one fixture (or on the adapter alone): the unit of the progress line. */
type Step = { id: string; run: () => Promise<void> };

/**
 * The stages in the order they run: GH-2's first run, what blocks the verdict, GH-2's second run, then what decides
 * less. Newton (`H3n`) and the hierarchy trace (`H2h`), both rejected by PA-4 and both in a row that lost the device on
 * 2026-12-22, run only when asked, last.
 */
export const stageOrder = ['GH2 run 1', 'H7', 'GH2 run 2', 'H4', 'H6', 'H3', 'H2', 'H3n', 'H2h'] as const;

const cutId = (fixture: string, label: string): string => `${fixture} (${label})`;

const gateStep = (run: number, fixture: string): string => `GH2 run ${run} ${fixture}`;

/**
 * Every step of a whole session, by stage, without the optional ones.
 *
 * @returns Step ids: the stage, then the fixture or cut.
 */
export const sessionSteps = (): string[] => [
  'H5',
  ...gateRuns.flatMap((run) => benchFixtures.gate.map((fixture) => gateStep(run, fixture))),
  'H7 atan2',
  ...benchFixtures.h7.map((fixture) => `H7 ${fixture}`),
  ...benchFixtures.h4.map(({ fixture, label }) => `H4 ${cutId(fixture, label)}`),
  ...benchFixtures.h6.map((fixture) => `H6 ${fixture}`),
  ...benchFixtures.h3.map((fixture) => `H3 ${fixture}`),
  ...benchFixtures.h1.map((fixture) => `H2 ${fixture}`),
];

/** The technique the viewer ships: the presenter's own programs with its trim index, freeform faces as its grids. */
const shippedTechnique = 'shipped+grids';

/** The bench's own programs for H2: no trim index in any, and one fixed grid size, so only the analytic walk differs. */
const comparedGrid = { freeform: 'grid', gridSize: 16 } as const;

const techniqueName = (which: 'table' | 'mesh', technique: TableTechnique | undefined, caps: boolean): string => {
  const suffix = caps ? '+caps' : '';
  if (which === 'mesh') {
    return `mesh${suffix}`;
  }
  if (technique?.analytic === 'shipped') {
    return `${shippedTechnique}${suffix}`;
  }
  const freeform = technique?.freeform === 'grid' ? `grid${technique.gridSize ?? 16}` : 'newton';
  return `${technique?.analytic ?? 'proxy'}+${freeform}${suffix}`;
};

/** Told how a row ended that left nothing measured, or what settles nothing. */
type RowEnd = (outcome: 'device-lost' | 'cut-off' | 'stopped-row-time' | 'gpu-error') => void;

/** What an error between two rows, or at start-up, is recorded against. */
const noRow = 'no row';

const boundsOf = (options: BenchOptions): WorkBounds =>
  options.bounds ?? (options.profile === 'dry-run' ? dryBounds : hardwareBounds);

/** A new run's results: everything known before the first row. */
const startResults = (
  options: BenchOptions,
  startup: HostStartup,
  started: { createdAt: string; lines: BenchResults['lines']; measuredFrom: string },
): BenchResults => {
  const dry = options.profile === 'dry-run';
  return {
    schema: resultsSchema,
    version: resultsVersion,
    ...started,
    source: { commit: options.commit },
    profile: options.profile,
    deviceClass: options.deviceClass,
    userAgent: options.userAgent,
    softwareAdapter: softwareAdapterPattern.test(
      `${startup.adapter.vendor} ${startup.adapter.architecture} ${startup.adapter.description}`,
    ),
    adapter: startup.adapter,
    features: startup.features,
    limits: startup.limits,
    timestampQuery: startup.timestampQuery,
    display: { intervalMilliseconds: options.displayIntervalMilliseconds },
    protocol: {
      version: benchProtocolVersion,
      size: sizeOfClass(options),
      correctnessSize: { width: 1024, height: 768 },
      warmupFrames: dry ? 1 : 20,
      frames: dry ? 2 : 200,
      rungs: dry ? [1, 0.71] : [...governorRungs],
      timing: startup.timestampQuery ? 'timestamp-query' : 'submitted-work-done',
      // JSON has no Infinity: a bound the dry run does not have is left out.
      bounds: Object.fromEntries(Object.entries(boundsOf(options)).filter(([, value]) => Number.isFinite(value))),
    },
    sessions: [],
    finished: [],
    pending: sessionSteps(),
    rows: {},
    losses: [],
    errors: [],
    restEffect: [],
    workload: [],
    gate: [],
    curveTests: [],
    tables: [],
    h2: [],
    tiles: [],
    h3: [],
    h4: [],
    h5: {
      modules: startup.modules,
      pipelines: startup.pipelines,
      coldMilliseconds: startup.coldMilliseconds,
      cachedMilliseconds: startup.cachedMilliseconds,
      compilationMessages: startup.compilationMessages,
      // Compatibility-mode adapters report a fragment-stage limit below the per-stage one.
      storageBuffersInFragment:
        (startup.limits['maxStorageBuffersInFragmentStage'] ??
          startup.limits['maxStorageBuffersPerShaderStage'] ??
          0) >= 3,
      shipped: startup.shipped,
    },
    h6: [],
    h7: { rows: [], atan2: [] },
    a3: { modulesAfterWarmup: 0, pipelinesAfterWarmup: 0 },
    verdict: { deviceClass: options.deviceClass, outcome: 'pending', reasons: [] },
    skipped: [
      {
        measurement: 'H7',
        fixture: 'bench-vise',
        reason: 'L10 is not in the committed fixtures (its GLB would take the kit over 10 MB)',
      },
      {
        measurement: 'H6',
        reason:
          "the mesh path's whole edit includes a kernel run, which the bench does not run; its GPU part is measured",
      },
      {
        measurement: 'H6',
        reason:
          "the shipped programs in a drag: a step's frame draws the bench's own proxies, without a trim index, and the shipped programs' rebuild of the index after an edit is in no time",
      },
    ],
  };
};

/** How long a device and its pipelines may take: a browser whose GPU process hangs never answers. */
const openMilliseconds = 120_000;

/** {@link createBenchHost}, or an error where the browser does not answer. */
const openHost = async (options: BenchOptions, measureCached: boolean): Promise<BenchHost> => {
  const { hungMilliseconds } = boundsOf(options);
  const opening = createBenchHost({ measureCached, hungMilliseconds });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, Math.max(openMilliseconds, hungMilliseconds), undefined);
  });
  const host = await Promise.race([opening, late]).finally(() => {
    clearTimeout(timer);
  });
  if (!host) {
    throw new Error('the browser did not open a GPU device in time');
  }
  return host;
};

/**
 * Run Gate GH's measurements, saving after every row, and return the results file: this run's rows with those of any
 * earlier run of the same commit, adapter, browser and protocol. A budget, a machine line or repeated device losses
 * end a run early with everything measured so far saved; the same command goes on from there.
 *
 * @param options - Profile, class, fixtures, store and progress.
 * @returns The results, whole or in part (`pending`).
 */
export const runBrepGhBench = async (options: BenchOptions): Promise<BenchResults> => {
  const unknown = (options.only ?? []).filter((name) => !(measurementNames as readonly string[]).includes(name));
  if (unknown.length > 0) {
    throw new Error(`Not a measurement: ${unknown.join(', ')}; one of ${measurementNames.join(', ')}`);
  }
  const createdAt = new Date().toISOString();
  const lines = {
    declaredAt: new Date().toISOString(),
    entries: declareLines(options.deviceClass),
  };
  // H5 is the first measurement: createBenchHost times the pipelines' creation.
  const measuredFrom = new Date().toISOString();
  const run: { host: BenchHost } = { host: await openHost(options, true) };
  try {
    const fresh = startResults(options, run.host.startup, { createdAt, lines, measuredFrom });
    const name = resultsFileName(fresh);
    const results = (await loadSaved(options.store, name, benchResultsSchema)) ?? fresh;
    const { adapter } = fresh;
    const memory: BenchMemory = (await loadSaved(options.store, memoryFileName(adapter), benchMemorySchema)) ?? {
      schema: memorySchema,
      version: memoryVersion,
      adapter: adapterKey(adapter),
      rows: {},
    };
    await measureWith(run, options, { results, name, memory });
    return results;
  } finally {
    run.host.destroy();
  }
};

/**
 * The measurements, in {@link stageOrder}, on the run's host; a lost device gets a fresh host, and so does GH-2's second
 * run.
 *
 * @param run - The run's host, replaced after a device loss.
 * @param options - Profile, class, fixtures, store and progress.
 * @param file - The results to add to, their file's name, and the adapter's memory.
 */
// oxlint-disable-next-line max-lines-per-function, max-statements -- GH-2 and H2 to H7, in order, over one host and one file.
const measureWith = async (
  run: { host: BenchHost },
  options: BenchOptions,
  { results, name, memory }: { results: BenchResults; name: string; memory: BenchMemory },
): Promise<void> => {
  const started = performance.now();
  const dry = options.profile === 'dry-run';
  const bounds = boundsOf(options);
  const { size, correctnessSize, warmupFrames, frames, rungs } = results.protocol;
  const usesFixture = (id: string): boolean => !options.fixtures || options.fixtures.includes(id);
  const minutes = (milliseconds: number): string => {
    const seconds = Math.round(milliseconds / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  };
  const budget = (options.budgetMinutes ?? Infinity) * 60_000;
  const thisRun = runOf({ source: { commit: options.commit }, userAgent: options.userAgent });
  let stepLabel = 'start';
  const say = (line: string): void => {
    const of = Number.isFinite(budget) ? ` of at most ${minutes(budget)}` : '';
    options.onProgress?.(`[${stepLabel} | ${minutes(performance.now() - started)}${of}] ${line}`);
  };

  // A3 over every host of every run: what this host created after start-up is added to what is already counted.
  const session: BenchResults['sessions'][number] = {
    startedAt: new Date().toISOString(),
    displayIntervalMilliseconds: options.displayIntervalMilliseconds,
    rows: 0,
    warnings: [...(options.warnings ?? [])],
  };
  results.sessions.push(session);
  const countedBefore = structuredClone(results.a3);
  const creationCount = (): { modules: number; pipelines: number } => {
    const counts = run.host.counts();
    return {
      modules: counts['createShaderModule'] ?? 0,
      pipelines:
        (counts['createRenderPipeline'] ?? 0) +
        (counts['createRenderPipelineAsync'] ?? 0) +
        (counts['createComputePipeline'] ?? 0) +
        (counts['createComputePipelineAsync'] ?? 0),
    };
  };
  let afterWarmup = creationCount();
  const countCreations = (): void => {
    const now = creationCount();
    results.a3 = {
      modulesAfterWarmup: countedBefore.modulesAfterWarmup + now.modules - afterWarmup.modules,
      pipelinesAfterWarmup: countedBefore.pipelinesAfterWarmup + now.pipelines - afterWarmup.pipelines,
    };
  };
  const save = async (): Promise<void> => {
    countCreations();
    results.pending = sessionSteps().filter((step) => !results.finished.includes(step));
    results.tables = gateTables(results);
    results.restEffect = restLines(results);
    results.verdict = verdictOf(results);
    session.finishedAt = new Date().toISOString();
    if (results.pending.length === 0) {
      results.finishedAt = session.finishedAt;
    }
    // The memory first: whatever ends the run between the two, no row is safer in it than in the results.
    const files = [
      [memoryFileName(results.adapter), memory],
      [name, results],
    ] as const;
    const stops = new Set<string>();
    for (const [file, content] of files) {
      const answer = await options.store?.save(file, `${JSON.stringify(content, undefined, 2)}\n`);
      for (const stop of answer ?? []) {
        stops.add(stop);
      }
    }
    if (stops.size > 0) {
      throw new StopRunError([...stops].join('; '));
    }
  };

  /** What the GPU works on now, and since when its row runs. */
  const watch: { technique: string | undefined; rowStarted: number } = { technique: undefined, rowStarted: 0 };

  type Loaded = { packed: PackedTable; bounds: number[] };
  let loadedTable: { id: string; loaded: Loaded } | undefined;
  let loadedShipped: { id: string; cost: StaticCost; counts: BrepTablePackCounts } | undefined;
  let loadedMesh: string | undefined;
  const loadTable = async (id: string): Promise<Loaded> => {
    if (loadedTable?.id === id) {
      return loadedTable.loaded;
    }
    const { packed } = await run.host.loadTable(await options.source.table(id));
    const loaded = { packed, bounds: packed.info.bounds };
    loadedTable = { id, loaded };
    return loaded;
  };
  const loadShipped = async (id: string): Promise<{ cost: StaticCost; counts: BrepTablePackCounts }> => {
    await loadTable(id);
    if (loadedShipped?.id === id) {
      return loadedShipped;
    }
    const counts = await run.host.loadShipped(await options.source.table(id));
    const { trimFullest, faces, draws, gridTriangles } = counts;
    loadedShipped = { id, counts, cost: { curvesInFullestBand: trimFullest, faces, draws, gridTriangles } };
    return loadedShipped;
  };
  const loadMesh = async (id: string): Promise<void> => {
    if (loadedMesh === id) {
      return;
    }
    const baseline = meshBaselineOf(await options.source.glb(id));
    // A device lost in the upload is the mesh's.
    watch.technique = 'mesh';
    await run.host.loadMesh(baseline);
    watch.technique = undefined;
    loadedMesh = id;
  };

  let lossesNow = 0;
  /** Errors of the run's host already recorded. */
  let seenErrors = 0;
  /** Records the uncaptured errors since the last call against a row, and says whether there were any. */
  const recordErrors = (against: string): boolean => {
    const messages = run.host.errors().slice(seenErrors);
    seenErrors += messages.length;
    const at = new Date().toISOString();
    results.errors.push(...messages.map((message) => ({ row: against, at, message })));
    for (const message of messages) {
      say(`${against}: WebGPU error: ${message}`);
    }
    return messages.length > 0;
  };
  /** Goes on with a fresh device: nothing of the old host is used again. */
  const renewHost = async (): Promise<void> => {
    recordErrors(noRow);
    // Opening a device may take minutes: nothing found so far waits for it.
    await save();
    seenErrors = 0;
    Object.assign(countedBefore, structuredClone(results.a3));
    afterWarmup = creationCount();
    run.host.destroy();
    loadedTable = undefined;
    loadedShipped = undefined;
    loadedMesh = undefined;
    options.onWait?.('opening');
    let host: BenchHost;
    try {
      host = await openHost(options, false);
    } catch (error) {
      throw new StopRunError(`no fresh device: ${String(error)}`);
    }
    if (adapterKey(host.startup.adapter) !== adapterKey(results.adapter)) {
      host.destroy();
      throw new StopRunError('the browser gives another adapter now: restart the browser or the machine');
    }
    run.host = host;
    afterWarmup = creationCount();
  };
  /** Goes on after a loss that is already saved. */
  const recover = async (): Promise<void> => {
    if (lossesNow >= lossesPerRun) {
      throw new StopRunError(`${lossesNow} device losses in one run`);
    }
    // Browsers refuse WebGPU, or fall back to software, after several GPU resets in a short time.
    options.onWait?.('loss');
    await pause(options.recoveryMilliseconds ?? (dry ? 100 : 15_000));
    await renewHost();
  };

  /** Every frame of every stage passes here: it says what is drawn, and ends a row past its time or under an error. */
  const watched = (technique: string): void => {
    if (run.host.errors().length > seenErrors) {
      // The row settles nothing any more, and its end is saved now, not after the frames it has left.
      throw new RowLimitError('stopped after a WebGPU error');
    }
    const milliseconds = performance.now() - watch.rowStarted;
    if (milliseconds > bounds.rowLimitMilliseconds) {
      throw new RowLimitError(`stopped after ${Math.round(milliseconds / 1000)} s, the longest a row may take`);
    }
    watch.technique = technique;
    options.onDraw?.(technique);
  };
  const draw: BenchHost['frame'] = async (which, view, frameOptions) => {
    watched(techniqueName(which, frameOptions?.technique, false));
    return run.host.frame(which, view, frameOptions);
  };

  let pass: Pass = 'ordinary';
  let currentStep = '';
  /** The lists a row's work adds to, but for frame rows: those record their own end. */
  const listsOf = (): unknown[][] => [
    results.curveTests,
    results.workload,
    results.tiles,
    results.h4,
    results.h6,
    results.h7.rows,
    results.h7.atan2,
  ];

  type Ending = { state: RowState; reason?: string; lost?: DeviceLostError };
  /** What the device has said against a row by now. */
  const deviceEnding = (id: string): Ending | undefined => {
    const lost = run.host.loss();
    const hasErrors = recordErrors(id);
    if (lost) {
      return { state: 'device-lost', reason: 'the GPU device was lost in this row', lost };
    }
    return hasErrors ? { state: 'gpu-error', reason: 'the device reported a WebGPU error in this row' } : undefined;
  };

  /** Draws a row under the watch and says how it ended: `done` where nothing speaks against it yet. */
  const attempt = async (id: string, work: () => Promise<void>): Promise<Ending> => {
    watch.technique = undefined;
    watch.rowStarted = performance.now();
    let ending: Ending = { state: 'done' };
    try {
      await work();
    } catch (error) {
      if (error instanceof RowLimitError) {
        ending = { state: 'over-time', reason: error.message };
      } else if (!(error instanceof DeviceLostError)) {
        throw error;
      }
    }
    return deviceEnding(id) ?? ending;
  };

  /** What a frame row says of an end; nothing for a row that is done, or that did not start. */
  const outcomes: Partial<Record<RowState, Parameters<RowEnd>[0]>> = {
    'device-lost': 'device-lost',
    'gpu-error': 'gpu-error',
    'over-time': 'stopped-row-time',
    crashed: 'cut-off',
    'stopped-twice': 'cut-off',
  };

  /**
   * Draws a row the file holds as `drawing`, and saves how it ended before any wait that follows: a stop or a crash in
   * the rest, the pause after a loss or the opening of a device finds the end in the file, not a row still drawing.
   */
  // oxlint-disable-next-line max-params -- As `row`, with the record it starts from.
  const drawRow = async (
    id: string,
    record: RowRecord,
    work: () => Promise<void>,
    onEnd: RowEnd | undefined,
  ): Promise<void> => {
    const before = listsOf().map((list) => list.length);
    const end = async ({ state, reason, lost }: Ending): Promise<void> => {
      if (lost !== undefined || state === 'gpu-error') {
        // What was found under a loss or an uncaptured error settles nothing.
        for (const [index, list] of listsOf().entries()) {
          list.splice(before[index]!);
        }
      }
      const outcome = outcomes[state];
      if (outcome) {
        onEnd?.(outcome);
      }
      // Read through a copy: `watched` sets it while the work runs.
      const { technique } = { ...watch };
      const techniques = lost && technique !== undefined ? [technique] : record.techniques;
      results.rows[id] = { ...record, state, reason, techniques };
      memory.rows = remember(memory.rows, id, results.rows[id], thisRun);
      // It ended here now, whatever another run's end of it was.
      results.rows = withMemory(results.rows, memory.rows);
      if (lost) {
        lossesNow += 1;
        results.losses.push({ row: id, at: new Date().toISOString(), reason: lost.reason, message: lost.message });
      }
      await save();
      if (lost) {
        say(`${id}: the GPU device was lost (${lost.message}); recorded`);
      }
      if (reason !== undefined) {
        say(`${id}: left out: ${reason}`);
      }
    };

    let ending = await attempt(id, work);
    session.rows += 1;
    if (ending.state !== 'done') {
      await end(ending);
    }
    if (!ending.lost) {
      // An error or a loss is reported a moment after the work it belongs to, at the latest once the GPU rested. Only
      // then is a row done: one the run ends in before that is drawn again after Ctrl-C and left out after a crash.
      options.onWait?.('work');
      await pause(bounds.restMilliseconds);
      const late = deviceEnding(id);
      if (late !== undefined || ending.state === 'done') {
        ending = late ?? ending;
        await end(ending);
      }
    }
    if (ending.lost) {
      await recover();
    }
  };

  /**
   * One row of the file, drawn where its state and the others' let this pass (`rowStates` of brep-gh-resume.ts): saved
   * as `drawing` before any GPU work and with its end after it. A lost device, a WebGPU error or the time limit ends the
   * row (`onEnd` may record it) and not the run.
   */
  // oxlint-disable-next-line max-params -- The row's name, what it draws, its work, and what to do at its end.
  const row = async (id: string, uses: RowUse, work: () => Promise<void>, onEnd?: RowEnd): Promise<void> => {
    const from = stateOf(results.rows, id);
    if (!isDrawnIn(results.rows, id, pass)) {
      // Its end came from outside its run: nothing has recorded it yet.
      if (from === 'crashed' || from === 'stopped-twice') {
        onEnd?.('cut-off');
      }
      return;
    }
    if (performance.now() - started > budget) {
      throw new StopRunError(`the time budget of ${options.budgetMinutes} minutes is spent`);
    }
    const record: RowRecord = { state: 'drawing', step: currentStep, ...uses, techniques: [...uses.techniques] };
    const blocker = blockerOf(results.rows, uses, pass);
    if (blocker) {
      const reason = `${blocker.technique} is not drawn on ${uses.fixture} again after ${blocker.by} (${blocker.state})`;
      results.rows[id] = { ...record, state: 'blocked', reason, by: blocker.by };
      session.rows += 1;
      await save();
      say(`${id}: left out: ${reason}`);
      return;
    }
    // An error between two rows is the one before's or the browser's own, never the next one's.
    recordErrors(noRow);
    results.rows[id] = { ...results.rows[id], ...record, from };
    memory.rows = remember(memory.rows, id, results.rows[id], thisRun);
    await save();
    options.onRow?.(id, run.host);
    await drawRow(id, record, work, onEnd);
  };

  const viewOf = (loadedBounds: number[], scale = 1, base: { width: number; height: number } = size): BenchView => ({
    ...benchViews[0],
    width: Math.max(1, Math.round(base.width * scale)),
    height: Math.max(1, Math.round(base.height * scale)),
    bounds: loadedBounds,
  });
  type FrameChoice = { technique?: TableTechnique; caps?: boolean };
  /** Climbs to a table frame's size and says how to draw it. */
  const planOf = async (view: BenchView, choice: FrameChoice): Promise<FramePlan> => {
    const at = (scale: number): BenchView => ({
      ...view,
      width: Math.max(1, Math.round(view.width * scale)),
      height: Math.max(1, Math.round(view.height * scale)),
    });
    return planFrame(
      view.width * view.height,
      {
        frame: async (scale, bands) => draw('table', at(scale), { ...choice, bands }),
        sliver: async (scale) => draw('table', at(scale), { ...choice, sliver: true }),
      },
      bounds,
    );
  };
  /** The bands of a frame that has to be drawn, or the end of its row where it is over the frame bound even in bands. */
  const bandsOf = async (view: BenchView, choice: FrameChoice): Promise<number> => {
    const plan = await planOf(view, choice);
    if (plan.kind === 'skip') {
      throw new RowLimitError(
        `a frame of about ${plan.predictedMilliseconds.toFixed(0)} ms is expected, over the longest allowed`,
      );
    }
    return plan.bands;
  };
  /** Draws one frame for its pixels, in bands where it is long. */
  const checkFrame = async (view: BenchView, choice: FrameChoice = {}): Promise<Readback> => {
    const bands = await bandsOf(view, choice);
    await draw('table', view, { ...choice, check: true, bands });
    return run.host.readback(view);
  };
  const meshFrame = async (view: BenchView, caps = false): Promise<Readback> => {
    await draw('mesh', view, { caps });
    return run.host.readback(view);
  };

  type RowOptions = FrameChoice & { which?: 'table' | 'mesh'; scale: number; view?: GateView; run?: number };
  /** A row nothing was timed for. */
  const emptyRow = (
    fixture: string,
    { which = 'table', technique, scale, caps = false, view = 'framed', run: gateRun = 1 }: RowOptions,
    fields: Pick<FrameRow, 'outcome'> & Partial<FrameRow>,
  ): FrameRow => ({
    fixture,
    view,
    run: gateRun,
    technique: techniqueName(which, technique, caps),
    scale,
    size: { width: Math.round(size.width * scale), height: Math.round(size.height * scale) },
    frames: 0,
    plannedFrames: frames,
    warmupFrames: 0,
    method: 'not-timed',
    submissionsPerFrame: 0,
    timing: results.protocol.timing,
    milliseconds: { count: 0 },
    submittedMilliseconds: { count: 0 },
    ...(technique?.analytic === 'shipped' && loadedShipped?.id === fixture ? { staticCost: loadedShipped.cost } : {}),
    ...fields,
  });
  const frameRow = async (fixture: string, rowOptions: RowOptions): Promise<FrameRow> => {
    const { which = 'table', technique, scale, caps = false } = rowOptions;
    const loaded = await loadTable(fixture);
    const view = { ...viewOf(loaded.bounds, scale), distance: rowOptions.view === 'half' ? 0.5 : 1 };
    const label = `${fixture}${rowOptions.view === 'half' ? ' at half the distance' : ''}`;
    const plan: FramePlan =
      which === 'mesh'
        ? { kind: 'draw', bands: 1, predictedMilliseconds: 0, fixedMilliseconds: 0 }
        : await planOf(view, { technique, caps });
    if (plan.kind === 'skip') {
      const skipped = emptyRow(fixture, rowOptions, {
        outcome: 'predicted-too-long',
        predictedMilliseconds: plan.predictedMilliseconds,
        p95LowerBound: plan.lowerBoundMilliseconds,
      });
      say(
        `${label} ${skipped.technique} x${scale}: not timed, about ${plan.predictedMilliseconds.toFixed(0)} ms a frame is expected; at least ${plan.lowerBoundMilliseconds.toFixed(1)} ms`,
      );
      return skipped;
    }
    let { bands } = plan;
    let drawn = 0;
    const repeatedMilliseconds = (): number => (bands - 1) * plan.fixedMilliseconds;
    const sampled = await sampleRow(
      async (warming) => {
        const timed = await draw(which, view, { technique, caps, bands });
        // The climb's guess was short: more bands, while no frame is measured yet.
        // Not after the first, which also pays for first use; never the mesh, whose frames are short.
        const isSettled = drawn > 0;
        drawn += 1;
        if (
          which === 'table' &&
          warming &&
          isSettled &&
          timed.longestSubmissionMilliseconds > 2 * bounds.submissionMilliseconds &&
          plan.fixedMilliseconds < bounds.submissionMilliseconds / 2
        ) {
          bands = Math.min(bounds.bands, bands * 2);
        }
        return timed;
      },
      { warmupFrames, frames, line: governorLine, bounds, repeatedMilliseconds },
    );
    const { timing, milliseconds } = rowMilliseconds(sampled.samples);
    const rests = restEffectOf(sampled);
    const outcomes = { 'past-line': 'stopped-past-line', 'row-time': 'stopped-row-time' } as const;
    const measured: FrameRow = {
      ...emptyRow(fixture, rowOptions, { outcome: sampled.stopped ? outcomes[sampled.stopped] : 'measured' }),
      size: { width: view.width, height: view.height },
      frames: sampled.samples.length,
      warmupFrames: sampled.warmupFrames,
      method: bands > 1 ? 'bands' : 'whole-frame',
      submissionsPerFrame: bands,
      longestSubmissionMilliseconds: Math.max(...sampled.samples.map((sample) => sample.longestSubmissionMilliseconds)),
      timing,
      milliseconds: statsOf(milliseconds),
      submittedMilliseconds: statsOf(sampled.samples.map((sample) => sample.submittedMilliseconds)),
      samples: packSamples(sampled),
      ...(rests ? { rests } : {}),
      ...(bands > 1 ? { repeatedMilliseconds: repeatedMilliseconds() } : {}),
      ...(sampled.stopped !== undefined || bands > 1
        ? { p95LowerBound: Math.max(0, (p95LowerBound(milliseconds, frames) ?? 0) - repeatedMilliseconds()) }
        : {}),
    };
    const how = bands > 1 ? `, ${bands} bands` : '';
    const stop = sampled.stopped ? `, stopped after ${measured.frames} frames` : '';
    say(`${label} ${measured.technique} x${scale}: p95 ${measured.milliseconds.p95?.toFixed(2)} ms${how}${stop}`);
    return measured;
  };

  /** A frame row of a stage's list, as a row of the file; a lost device leaves a row that says so. */
  const timedRow = async (
    stage: string,
    into: FrameRow[],
    [fixture, rowOptions]: [string, RowOptions],
  ): Promise<FrameRow | undefined> => {
    const technique = techniqueName(rowOptions.which ?? 'table', rowOptions.technique, rowOptions.caps ?? false);
    const { view = 'framed', run: gateRun = 1 } = rowOptions;
    const isThis = (entry: FrameRow): boolean =>
      entry.fixture === fixture &&
      entry.technique === technique &&
      entry.scale === rowOptions.scale &&
      entry.view === view &&
      entry.run === gateRun;
    const put = (entry: FrameRow): void => {
      const index = into.findIndex((other) => isThis(other));
      if (index !== -1) {
        into.splice(index, 1);
      }
      into.push(entry);
    };
    let measured: FrameRow | undefined;
    await row(
      `${stage} ${fixture} ${view === 'half' ? 'half ' : ''}${technique} x${rowOptions.scale}`,
      { fixture, techniques: [technique] },
      async () => {
        if (rowOptions.which === 'mesh') {
          await loadMesh(fixture);
        } else if (rowOptions.technique?.analytic === 'shipped') {
          await loadShipped(fixture);
        }
        measured = await frameRow(fixture, rowOptions);
        put(measured);
      },
      (outcome) => {
        // Times taken under a WebGPU error stay to be read, and settle nothing.
        const entry = { ...(measured ?? emptyRow(fixture, rowOptions, { outcome })), outcome };
        delete entry.p95LowerBound;
        put(entry);
      },
    );
    return into.find((entry) => isThis(entry));
  };

  /**
   * Rungs to measure: a dry run takes two; hardware descends until the table frame meets the governor line. A
   * technique that lost the device, or took a run down, on a fixture is not tried there again.
   */
  const tableRungs = async (
    stage: string,
    into: FrameRow[],
    [fixture, technique]: [fixture: string, technique: TableTechnique],
  ): Promise<void> => {
    for (const scale of rungs) {
      const measured = await timedRow(stage, into, [fixture, { technique, scale }]);
      if (blockerOf(results.rows, { fixture, techniques: [techniqueName('table', technique, false)] }, pass)) {
        break;
      }
      if (!dry && measured && againstLine(measured, governorLine) === 'holds') {
        break;
      }
    }
  };

  const newton: TableTechnique = { analytic: 'proxy', freeform: 'newton' };
  const proxy: TableTechnique = { analytic: 'proxy', ...comparedGrid };
  const hierarchy: TableTechnique = { analytic: 'hierarchy', ...comparedGrid };
  const tileTechnique: TableTechnique = { analytic: 'tiles', ...comparedGrid };
  const shipped: TableTechnique = { analytic: 'shipped', freeform: 'grid' };

  /** The curves a pixel tests in each of GH-2's views: counted on the CPU, no GPU work. */
  const curveTestsRow = async (fixture: string): Promise<void> => {
    const { packed } = await loadTable(fixture);
    const bytes = await options.source.table(fixture);
    const testsAt = (distance: number): number => curveTestsOf(bytes, { ...viewOf(packed.info.bounds), distance });
    const counted = { fixture, framed: testsAt(1), half: testsAt(0.5) };
    results.curveTests.push(counted);
    say(
      `${fixture}: ${counted.framed.toFixed(2)} curve tests a screen pixel framed, ${counted.half.toFixed(2)} at half the distance (analytic faces)`,
    );
  };

  /**
   * GH-2 on one table in one run: framed, down the governor's rungs until its line holds; then from half the distance,
   * at the rungs that count.
   */
  const gateRows = async (fixture: string, gateRun: number): Promise<void> => {
    const stage = `GH2 run ${gateRun}`;
    const frameLine = classFrameLine(results.deviceClass as DeviceClass);
    for (const view of gateViews) {
      for (const scale of view === 'half' ? halfRungs(results) : rungs) {
        const measured = await timedRow(stage, results.gate, [
          fixture,
          { technique: shipped, scale, view, run: gateRun },
        ]);
        const line = view === 'half' ? frameLine : governorLine;
        // A technique not drawn here any more says so once a view; its lower rungs are not listed one by one.
        const isBlocked = blockerOf(results.rows, { fixture, techniques: [shippedTechnique] }, pass) !== undefined;
        if (isBlocked || (!dry && measured && standingAt(measured, line) === 'holds')) {
          break;
        }
      }
    }
    if (gateRun === 1) {
      await row(`${stage} ${fixture} curve tests`, { fixture, techniques: [] }, async () => curveTestsRow(fixture));
    }
    // The same build's mesh frames, for the ratio: once.
    for (const view of gateRun === 1 ? gateViews : []) {
      await timedRow(stage, results.gate, [fixture, { which: 'mesh', scale: 1, view, run: gateRun }]);
    }
  };

  /** What explains a fixture's frame rows: its counts, and that the shipped frame draws the same faces as the mesh. */
  const workloadRow = async (fixture: string): Promise<void> => {
    const { packed, bounds: loadedBounds } = await loadTable(fixture);
    await loadMesh(fixture);
    const { counts } = await loadShipped(fixture);
    const check = viewOf(loadedBounds, 1, correctnessSize);
    const table = await checkFrame(check, { technique: shipped });
    const mesh = await meshFrame(check);
    const { coveredPixels, interiorMismatch, edgePixelMismatch } = pixelAgreement({ table, mesh });
    results.workload.push({
      fixture,
      ...workloadOf(packed.table, viewOf(loadedBounds)),
      shipped: {
        analyticDraws: counts.analyticDraws,
        grids: counts.grids,
        gridTriangles: counts.gridTriangles,
        trimIndexFaces: counts.trimIndexFaces,
        trimIndexBytes: counts.trimIndexBytes,
        coveredPixels,
        interiorMismatch,
        edgePixelMismatch,
      },
    });
    const { proxyFragmentsPerPixel, trimCurvesPerPixel, trimCurvesPerFace } = results.workload.at(-1)!;
    say(
      `${fixture}: ${proxyFragmentsPerPixel.toFixed(2)} proxy fragments a pixel, at most ${trimCurvesPerPixel.toFixed(0)} trim curves a pixel without the index, ${trimCurvesPerFace.max} in the largest face`,
    );
  };

  /** The tile-list row of a fixture: binning alone at full size, and the walk's ids against the proxies'. */
  const tileRow = async (fixture: string): Promise<BenchResults['tiles'][number]> => {
    const { bounds: loadedBounds } = await loadTable(fixture);
    const view = viewOf(loadedBounds);
    let last: Awaited<ReturnType<BenchHost['binTiles']>> | undefined;
    const sampled = await sampleRow(
      async () => {
        watched(techniqueName('table', tileTechnique, false));
        last = await run.host.binTiles(view);
        return last.timing;
      },
      { warmupFrames, frames, line: undefined, bounds },
    );
    const { timing, milliseconds } = rowMilliseconds(sampled.samples);
    const check = viewOf(loadedBounds, 1, correctnessSize);
    const unlisted = await checkFrame(check, { technique: proxy });
    const tiled = await checkFrame(check, { technique: tileTechnique });
    let coveredPixels = 0;
    let idPixelsDiffer = 0;
    let coincidentFaceTies = 0;
    for (let index = 0; index < unlisted.id.length; index += 1) {
      coveredPixels += unlisted.id[index] === 0 && tiled.id[index] === 0 ? 0 : 1;
      if (unlisted.id[index] !== tiled.id[index]) {
        const tie =
          unlisted.id[index] !== 0 &&
          tiled.id[index] !== 0 &&
          Math.abs(unlisted.distance[index]! - tiled.distance[index]!) <= depthLine;
        coincidentFaceTies += tie ? 1 : 0;
        idPixelsDiffer += tie ? 0 : 1;
      }
    }
    const tileResult = {
      fixture,
      size: { width: view.width, height: view.height },
      timing,
      binMilliseconds: statsOf(milliseconds),
      tiles: last!.tiles,
      capacity: last!.capacity,
      meanEntries: last!.meanEntries,
      maxEntries: last!.maxEntries,
      emptyTiles: last!.emptyTiles,
      overflowTiles: last!.overflowTiles,
      coveredPixels,
      idPixelsDiffer,
      coincidentFaceTies,
    };
    say(
      `tiles ${fixture}: bin p95 ${tileResult.binMilliseconds.p95?.toFixed(2)} ms, ${tileResult.meanEntries.toFixed(1)} mean / ${tileResult.maxEntries} max entries, ${tileResult.overflowTiles} overflowed, ${idPixelsDiffer} of ${coveredPixels} pixels differ from the proxies' (${coincidentFaceTies} coincident-face ties)`,
    );
    return tileResult;
  };

  const capRow = async (fixture: string, cut: string, label: string): Promise<void> => {
    try {
      const { bounds: loadedBounds } = await loadTable(fixture);
      await loadShipped(fixture);
      await loadMesh(fixture);
      run.host.setSection([]);
      const plain = await frameRow(fixture, { technique: shipped, scale: 1 });
      run.host.setSection(cutPieces(cut, loadedBounds));
      const withCaps = await frameRow(fixture, { technique: shipped, scale: 1, caps: true });
      const meshWithCaps = await frameRow(fixture, { which: 'mesh', scale: 1, caps: true });
      // Cap agreement at the correctness size (S7's A6 method, counted without its zoom rule).
      const view = viewOf(loadedBounds, 1, correctnessSize);
      const tableCaps = await checkFrame(view, { technique: shipped, caps: true });
      const meshCaps = await meshFrame(view, true);
      const capPixels = { table: 0, mesh: 0, differ: 0 };
      for (let index = 0; index < tableCaps.id.length; index += 1) {
        const inTable = (tableCaps.id[index]! & 0x80_00_00_00) !== 0;
        const inMesh = (meshCaps.id[index]! & 0x80_00_00_00) !== 0;
        capPixels.table += inTable ? 1 : 0;
        capPixels.mesh += inMesh ? 1 : 0;
        capPixels.differ += inTable === inMesh ? 0 : 1;
      }
      results.h4.push({ fixture, cut: label, plain, withCaps, meshWithCaps, capPixels });
      say(`${fixture} (${label}): ${capPixels.differ} of ${capPixels.mesh} cap pixels differ from the mesh's`);
    } catch (error) {
      // An adapter that cannot bind the counters for this size skips the cut; everything else still fails the run.
      if (!(error instanceof CapsTooLargeError)) {
        throw error;
      }
      results.skipped.push({ measurement: 'H4', fixture, reason: error.message });
    } finally {
      run.host.setSection([]);
    }
  };

  /** The drags of one fixture: its rows, or why there are none. */
  // oxlint-disable-next-line max-statements -- One drag, from the artifact's words to the frame.
  const dragRows = async (fixture: string): Promise<BenchResults['h6']> => {
    const skip = (reason: string): BenchResults['h6'] => {
      results.skipped.push({ measurement: 'H6', fixture, reason });
      return [];
    };
    const artifact = await options.source.artifact(fixture);
    const { packed, bounds: loadedBounds } = await loadTable(fixture);
    await loadMesh(fixture);
    const registers = new Float64Array(artifact.program.ins.length);
    const baseSlots = artifact.slots.map((slot) => slot.base);
    // The artifact addresses S6's word block; this block keeps S6's sections in place before the hierarchy, but its
    // tables are version 1 from the fork's extractor, which may start a loop at another edge and whose writer makes
    // left-handed frames right-handed. Relocate the segments and reflect the re-framed faces, then check that the
    // program at its base point reproduces the loaded words, so a drag writes into the right words.
    const base = evaluateProgram(artifact, baseSlots, registers);
    const relocated = relocateOutputs(artifact, packed.words, base.words);
    if (!relocated) {
      return skip(
        'no complete assignment of the faces and segments the artifact writes to this block, as they are or reflected',
      );
    }
    const { outputs, movedSegments, reflectedFaces } = relocated;
    const { maxError: layoutWordError, boundsContain } = layoutAgreement(outputs, packed.words, base.words);
    if (outputs.some((output) => output.word >= packed.info.words || packed.isFloat[output.word] !== 1)) {
      return skip('the artifact addresses words this block does not hold as floats');
    }
    if (layoutWordError > 1e-3) {
      return skip(
        `the artifact at its base point differs from the loaded words by ${layoutWordError.toExponential(2)} (relative)`,
      );
    }
    const view = viewOf(loadedBounds);
    const bands = await bandsOf(view, { technique: proxy });
    const first = Math.min(...outputs.map((output) => output.word));
    const last = Math.max(...outputs.map((output) => output.word));
    const block = new Float32Array(packed.words.slice(first, last + 1).buffer);
    const meshBaseline = meshBaselineOf(await options.source.glb(fixture));
    const meshCost: number[] = [];
    const rows: BenchResults['h6'] = [];
    // The block differs from the stored table while a drag runs: others must load it again.
    loadedTable = undefined;
    const slotsToDrag = artifact.slots.filter((entry) => entry.level === 'exact').slice(0, dry ? 1 : undefined);
    // The slots share one row's time.
    const slotMilliseconds = bounds.rowMilliseconds / slotsToDrag.length;
    for (const slot of slotsToDrag) {
      const slotIndex = artifact.slots.indexOf(slot);
      const steps = dry ? 3 : 60;
      const evaluate: number[] = [];
      const upload: number[] = [];
      const frame: number[] = [];
      const step: number[] = [];
      let guardFailures = 0;
      const dragStarted = performance.now();
      let taken = 0;
      while (taken < steps && performance.now() - dragStarted < slotMilliseconds) {
        taken += 1;
        const slots = [...baseSlots];
        // A drag from the base value to 20% above it, as X4's moves did.
        slots[slotIndex] = slot.base * (1 + (0.2 * taken) / steps);
        const stepStarted = performance.now();
        const result = evaluateProgram(artifact, slots, registers);
        for (const [outputIndex, output] of outputs.entries()) {
          block[output.word - first] = output.sign * result.words[outputIndex]!;
        }
        const evaluated = performance.now();
        if (!result.guardsHold) {
          // The kernel lane takes this step (I10); the bench records it and draws nothing.
          guardFailures += 1;
          continue;
        }
        watched(techniqueName('table', proxy, false));
        upload.push(await run.host.writeWords(first, new Uint32Array(block.buffer)));
        const timed = await draw('table', view, { technique: proxy, bands });
        evaluate.push(evaluated - stepStarted);
        frame.push(timed.gpuMilliseconds ?? timed.submittedMilliseconds);
        step.push(performance.now() - stepStarted);
      }
      // Restore the base words for the next slot.
      block.set(new Float32Array(packed.words.slice(first, last + 1).buffer));
      await run.host.writeWords(first, new Uint32Array(block.buffer));
      for (let index = 0; index < (dry ? 1 : 10); index += 1) {
        const stepStarted = performance.now();
        watched('mesh');
        await run.host.loadMesh(meshBaseline);
        await draw('mesh', view);
        meshCost.push(performance.now() - stepStarted);
      }
      loadedMesh = fixture;
      rows.push({
        fixture,
        slot: slot.name,
        technique: techniqueName('table', proxy, false),
        steps: taken,
        guardFailures,
        layoutWordError,
        movedSegments,
        reflectedFaces,
        boundsContain,
        evaluateMilliseconds: statsOf(evaluate),
        uploadMilliseconds: statsOf(upload),
        frameMilliseconds: statsOf(frame),
        stepMilliseconds: statsOf(step),
        stepSamples: step.map((value) => Math.round(value * 100)).join(' '),
        meshUploadAndFrameMilliseconds: statsOf(meshCost),
      });
      say(
        `${fixture} ${slot.name}: step p95 ${statsOf(step).p95?.toFixed(2)} ms (the bench's proxies, not the shipped programs)`,
      );
      await pause(bounds.restMilliseconds);
    }
    return rows;
  };

  const correctnessRow = async (fixture: string, index: number): Promise<void> => {
    const { packed, bounds: loadedBounds } = await loadTable(fixture);
    await loadShipped(fixture);
    await loadMesh(fixture);
    const view: BenchView = { ...benchViews[index]!, ...correctnessSize, bounds: loadedBounds };
    const table = await checkFrame(view, { technique: shipped });
    const mesh = await meshFrame(view);
    const compared = {
      fixture,
      view: viewName(index),
      ...compareViews({ table, mesh }, packed.table, view),
    };
    results.h7.rows.push(compared);
    if (compared.depth.checked === 0) {
      results.skipped.push({
        measurement: 'H7',
        fixture,
        reason: `A2 not measured on ${compared.view}: no sample checked (H7 cannot pass)`,
      });
    }
    say(
      `${fixture} ${compared.view}: interior ${compared.interiorMismatch.tableOnly}/${compared.interiorMismatch.meshOnly}/${compared.interiorMismatch.otherFace} (table ${compared.interiorAttribution.tableFrame}, mesh ${compared.interiorAttribution.meshDeviation}, ties ${compared.coincidentFaceTies}), pick ${compared.pick.interiorDiffer}, depth ${compared.depth.maxMillimetres.toExponential(2)} mm on ${compared.depth.checked} (${compared.depth.missed} missed, ${compared.depth.silhouette.checked} beside a silhouette)${compared.drawnPoint.pixels > 0 ? `, ${compared.drawnPoint.pixels} drawn points at most ${compared.drawnPoint.maxOffsetPixels.toFixed(4)} pixel from their pixels' centres` : ''}`,
    );
  };

  const isSelected = (...names: Array<(typeof measurementNames)[number]>): boolean =>
    !options.only || names.some((name) => options.only!.includes(name));
  const wants = (stage: (typeof stageOrder)[number]): boolean => {
    if (stage === 'H3n') {
      return (options.newton ?? false) && isSelected('H3');
    }
    if (stage === 'H2h') {
      return (options.hierarchy ?? false) && isSelected('H2');
    }
    return stage === 'GH2 run 1' || stage === 'GH2 run 2' ? isSelected('GH2', 'H1') : isSelected(stage);
  };
  const usesOf = (fixture: string, technique: TableTechnique, mesh: boolean): RowUse => ({
    fixture,
    techniques: [techniqueName('table', technique, false), ...(mesh ? ['mesh'] : [])],
  });
  const shippedAndMesh = (fixture: string): RowUse => usesOf(fixture, shipped, true);
  const tilesAndProxy = (fixture: string): RowUse => ({
    fixture,
    techniques: [techniqueName('table', tileTechnique, false), techniqueName('table', proxy, false)],
  });
  let isRenewed = false;
  const gateSteps = (gateRun: number): Step[] =>
    benchFixtures.gate
      .filter((id) => usesFixture(id))
      .map((fixture) => ({
        id: gateStep(gateRun, fixture),
        run: async () => {
          if (gateRun > 1 && !isRenewed) {
            // The second run is not the first one's warm device: every buffer and pipeline is made again.
            isRenewed = true;
            if (session.rows > 0) {
              await renewHost();
            }
          }
          await gateRows(fixture, gateRun);
        },
      }));
  const stages = new Map<(typeof stageOrder)[number], () => Step[]>([
    ['GH2 run 1', () => gateSteps(1)],
    ['GH2 run 2', () => gateSteps(2)],
    [
      'H7',
      () => [
        {
          id: 'H7 atan2',
          run: async () =>
            row('H7 atan2 probe', { fixture: 'atan2', techniques: [] }, async () => {
              const probe = await run.host.probeAtan2(atan2Inputs);
              results.h7.atan2.push(
                ...atan2Inputs.map(([y, x], index) => ({
                  y,
                  x,
                  builtin: probe[index]![0],
                  own: probe[index]![1],
                  expected: Math.atan2(y, x),
                })),
              );
            }),
        },
        ...benchFixtures.h7
          .filter((id) => usesFixture(id))
          .map((fixture) => ({
            id: `H7 ${fixture}`,
            run: async () => {
              for (const index of benchViews.keys()) {
                await row(`H7 ${fixture} ${viewName(index)}`, shippedAndMesh(fixture), async () =>
                  correctnessRow(fixture, index),
                );
              }
            },
          })),
      ],
    ],
    [
      'H3',
      () =>
        benchFixtures.h3
          .filter((id) => usesFixture(id))
          .map((fixture) => ({
            id: `H3 ${fixture}`,
            run: async () => {
              await row(`H3 ${fixture} workload`, shippedAndMesh(fixture), async () => workloadRow(fixture));
              for (const gridSize of gridRungs) {
                await timedRow('H3', results.h3, [
                  fixture,
                  { technique: { analytic: 'proxy', freeform: 'grid', gridSize }, scale: 1 },
                ]);
              }
            },
          })),
    ],
    [
      'H6',
      () =>
        benchFixtures.h6
          .filter((id) => usesFixture(id))
          .map((fixture) => ({
            id: `H6 ${fixture}`,
            run: async () =>
              row(`H6 ${fixture} drags`, usesOf(fixture, proxy, true), async () => {
                // H6's line is the display's interval: the one measured beside its rows.
                results.display.intervalMilliseconds = options.displayIntervalMilliseconds;
                results.h6.push(...(await dragRows(fixture)));
              }),
          })),
    ],
    [
      'H4',
      () =>
        benchFixtures.h4
          .filter((entry) => usesFixture(entry.fixture))
          .map(({ fixture, cut, label }) => ({
            id: `H4 ${cutId(fixture, label)}`,
            run: async () =>
              row(`H4 ${cutId(fixture, label)} cut`, shippedAndMesh(fixture), async () => capRow(fixture, cut, label)),
          })),
    ],
    [
      'H2',
      () =>
        benchFixtures.h1
          .filter((id) => usesFixture(id))
          .map((fixture) => ({
            id: `H2 ${fixture}`,
            run: async () => {
              await row(`H2 ${fixture} workload`, shippedAndMesh(fixture), async () => workloadRow(fixture));
              await timedRow('H2', results.h2, [fixture, { technique: tileTechnique, scale: 1 }]);
              await timedRow('H2', results.h2, [fixture, { technique: proxy, scale: 1 }]);
              await row(`H2 ${fixture} tile lists`, tilesAndProxy(fixture), async () => {
                results.tiles.push(await tileRow(fixture));
              });
            },
          })),
    ],
    // Newton on the freeform fixtures, last of all: the rows that lost the device on 2026-12-22.
    [
      'H3n',
      () =>
        benchFixtures.h3
          .filter((id) => usesFixture(id))
          .map((fixture) => ({
            id: `H3n ${fixture}`,
            run: async () => tableRungs('H3', results.h3, [fixture, newton]),
          })),
    ],
    [
      'H2h',
      () =>
        benchFixtures.h1
          .filter((id) => usesFixture(id))
          .map((fixture) => ({
            id: `H2h ${fixture}`,
            run: async () => tableRungs('H2', results.h2, [fixture, hierarchy]),
          })),
    ],
  ]);

  if (!results.finished.includes('H5')) {
    results.finished.push('H5');
  }
  const steps = stageOrder.filter((stage) => wants(stage)).flatMap((stage) => stages.get(stage)!());
  const already = steps.filter((step) => results.finished.includes(step.id)).length;
  // A row an earlier run left `drawing` is what that run ended in, whichever pass drew it.
  const crashed = endDrawing(results.rows, 'crash');
  // What crashed or lost the device on this adapter under another commit or browser is left out here too.
  memory.rows = settleMemory(memory.rows);
  results.rows = withMemory(results.rows, memory.rows);
  const elsewhere = Object.keys(results.rows).filter((id) => results.rows[id]!.run !== undefined);
  try {
    await save();
    for (const id of [...crashed, ...elsewhere]) {
      say(`${id}: left out: ${results.rows[id]!.reason}`);
    }
    say(`${steps.length} steps, ${already} already finished in ${name}`);
    for (const [index, step] of steps.entries()) {
      stepLabel = `${index + 1}/${steps.length} ${step.id}`;
      currentStep = step.id;
      if (!results.finished.includes(step.id)) {
        await step.run();
        results.finished.push(step.id);
        await save();
      }
    }
    // Last, and only when asked: the rows left out.
    pass = 'retry';
    const again = new Set(leftOutRows(results.rows).flatMap(({ step, isRetried }) => (isRetried ? [step] : [])));
    for (const step of options.retry ? steps.filter(({ id }) => again.has(id)) : []) {
      stepLabel = `again ${step.id}`;
      currentStep = step.id;
      // Open until its end: should the run stop here, the next one records what it stopped in.
      results.finished = results.finished.filter((id) => id !== step.id);
      await step.run();
      results.finished.push(step.id);
      await save();
    }
  } catch (error) {
    if (!(error instanceof StopRunError)) {
      throw error;
    }
    session.stopped = error.message;
    endDrawing(results.rows, 'undo');
    endDrawing(memory.rows, 'undo');
    try {
      await save();
    } catch (saveError) {
      // The machine line that stopped the run still answers the last save, which is written before it answers.
      if (!(saveError instanceof StopRunError)) {
        throw saveError;
      }
    }
    say(`stopped: ${error.message}. Everything measured is saved; the same command goes on from here`);
  }
};

/** The row's table-frame A1 pixels and its pick samples on them. */
const tableOwned = (row: BenchResults['h7']['rows'][number]): { pixels: number; picks: number } => {
  const { tableOnly, meshOnly, otherFace } = row.interiorMismatch;
  // Strict A1: every interior mismatch is the table frame's unless the CPU gives it to the mesh (its own deviation
  // from the exact faces); coincident-face ties are already out of these counts.
  return {
    pixels: tableOnly + meshOnly + otherFace - row.interiorAttribution.meshDeviation,
    picks: row.pick.interiorDiffer - row.pick.meshDeviation,
  };
};

/**
 * What H7 did not measure of what it was to: no rows, a short `atan2` probe, a view that covers no pixel or checks no A2
 * sample. None of it is a failure, and none of it is a pass.
 *
 * @param results - The measured results.
 * @returns One line a gap.
 */
const h7Gaps = ({ h7: { rows, atan2 } }: Pick<BenchResults, 'h7'>): string[] => [
  ...(rows.length === 0 ? ['H7 has no rows'] : []),
  ...(atan2.length === atan2Inputs.length
    ? []
    : [`H7's atan2 probe has ${atan2.length} of ${atan2Inputs.length} inputs`]),
  ...rows.flatMap((row) => [
    ...(row.coveredPixels === 0 ? [`${row.fixture} ${row.view}: no covered pixel`] : []),
    ...(row.depth.checked === 0 ? [`${row.fixture} ${row.view}: A2 not measured (no sample checked)`] : []),
  ]),
];

/**
 * What H7 measured wrong: each row needs A1 and A4 at 0 in the table frame (strict: every interior mismatch counts
 * unless the CPU's own intersection gives it to the mesh's deviation), and A2 with no miss and within the line; the
 * `atan2` probe needs its inputs within its line.
 *
 * @param results - The measured results.
 * @returns One line a failure.
 */
export const h7Failures = (results: Pick<BenchResults, 'h7'>): string[] => {
  const problems: string[] = [];
  const { rows, atan2 } = results.h7;
  for (const probe of atan2) {
    const error = Math.abs(probe.own - probe.expected);
    if (!(error < atan2Line)) {
      problems.push(`atan2(${probe.y}, ${probe.x}) is off by ${error}`);
    }
  }
  for (const row of rows) {
    const name = `${row.fixture} ${row.view}`;
    const { tableOnly, meshOnly, otherFace } = row.interiorMismatch;
    const owned = tableOwned(row);
    if (owned.pixels > 0) {
      const { tableFrame, meshDeviation } = row.interiorAttribution;
      problems.push(
        `${name}: A1 ${owned.pixels} pixels in the table frame (${tableOnly} table-only, ${meshOnly} mesh-only, ${otherFace} other-face; by the CPU: ${tableFrame} in the table frame, ${meshDeviation} the mesh's deviation)`,
      );
    }
    if (owned.picks > 0) {
      problems.push(`${name}: A4 ${owned.picks} interior pick samples differ in the table frame`);
    }
    if (row.depth.missed > 0) {
      problems.push(`${name}: A2 ${row.depth.missed} samples with no CPU hit on their face`);
    }
    if (!(row.depth.maxMillimetres <= depthLine)) {
      problems.push(`${name}: A2 ${row.depth.maxMillimetres} mm over ${depthLine} mm`);
    }
    if (!(row.drawnPoint.maxOffsetPixels <= drawnPointLine)) {
      problems.push(
        `${name}: a grid's drawn point projects ${row.drawnPoint.maxOffsetPixels} pixels from its pixel's centre, over ${drawnPointLine}`,
      );
    }
  }
  return problems;
};

/**
 * Why H7 does not pass, or nothing: an empty or partial H7 never passes.
 *
 * @param results - The measured results.
 * @returns One line a gap or a failure.
 */
export const h7Problems = (results: Pick<BenchResults, 'h7'>): string[] => [...h7Gaps(results), ...h7Failures(results)];

/**
 * What H7 found that does not fail it: each view's interior pixels the CPU gives to the mesh's own deviation from the
 * exact faces (the mesh's error, not the table's).
 *
 * @param results - The measured results.
 * @returns One line a finding.
 */
export const h7Notes = (results: Pick<BenchResults, 'h7'>): string[] => {
  const notes: string[] = [];
  for (const row of results.h7.rows) {
    if (row.interiorAttribution.meshDeviation > 0) {
      notes.push(
        `${row.fixture} ${row.view}: ${row.interiorAttribution.meshDeviation} interior pixels (${row.pick.meshDeviation} pick samples) are the mesh's deviation, confirmed by the CPU`,
      );
    }
  }
  return notes;
};

/**
 * Why the run itself is not valid, or nothing: A3 (no module or pipeline after start-up). An uncaptured WebGPU error is
 * its row's ({@link errorLines}), not the file's: every resume would carry it.
 *
 * @param results - The measured results.
 * @returns One line a problem.
 */
export const runProblems = (results: Pick<BenchResults, 'a3'>): string[] => {
  const problems: string[] = [];
  if (results.a3.modulesAfterWarmup > 0 || results.a3.pipelinesAfterWarmup > 0) {
    problems.push(
      `A3: ${results.a3.modulesAfterWarmup} modules and ${results.a3.pipelinesAfterWarmup} pipelines after start-up`,
    );
  }
  return problems;
};

/**
 * The uncaptured WebGPU errors, a line each, with the row each came in.
 *
 * @param results - The measured results.
 * @param since - Only those from this time on: a session's start.
 * @returns One line an error.
 */
export const errorLines = (results: Pick<BenchResults, 'errors'>, since = ''): string[] =>
  results.errors.filter(({ at }) => at >= since).map(({ row, message }) => `WebGPU error in ${row}: ${message}`);

/**
 * What the GPU's rests do to the 95th percentiles, from every row read against the class line (the shipped programs' of
 * GH-2, H3's grids and H4's frames with caps): how much slower the first frame after a rest is, whether the one after it
 * is back to the row's pace, and which rows would miss their line if the untimed frames counted.
 *
 * @param results - The measured results.
 * @returns The explanation, or nothing where no such row rested.
 */
export const restLines = (results: Pick<BenchResults, 'gate' | 'h3' | 'h4' | 'deviceClass' | 'protocol'>): string[] => {
  const read = [
    ...results.gate
      .filter((row) => isShipped(row))
      .map((row) => ({ row, name: `${row.fixture} ${row.view} x${row.scale} run ${row.run}` })),
    ...results.h3
      .filter((row) => row.technique.startsWith('proxy+grid'))
      .map((row) => ({ row, name: `H3 ${row.fixture} ${row.technique} x${row.scale}` })),
    ...results.h4.map(({ fixture, cut, withCaps }) => ({ row: withCaps, name: `H4 ${cutId(fixture, cut)} with caps` })),
  ];
  const rested = read.flatMap(({ row, name }) => {
    const { median } = row.milliseconds;
    return row.outcome !== 'gpu-error' && row.rests && median ? [{ row, name, rests: row.rests, median }] : [];
  });
  if (rested.length === 0) {
    return [];
  }
  const { burstMilliseconds = 0, restMilliseconds = 0 } = results.protocol.bounds;
  const ratios = rested.map(({ rests, median }) => rests.untimedMedian / median);
  const next = rested.map(({ rests, median }) => rests.nextMedian / median);
  const line = classFrameLine(results.deviceClass as DeviceClass);
  const turned = rested.filter(
    ({ row, rests }) => line !== undefined && standingAt(row, line) === 'holds' && rests.p95Counted > line,
  );
  const inTimes = (values: readonly number[]): string =>
    `${statsOf(values).median!.toFixed(2)} times (at most ${statsOf(values).max!.toFixed(2)})`;
  return [
    `Rests: the GPU rests ${restMilliseconds} ms after each ${burstMilliseconds} ms of work, and the first frame after a rest is drawn but not timed, so no p95 here includes it. Above about ${(burstMilliseconds / 20).toFixed(1)} ms a frame more than one frame in 20 follows a rest, so with those frames counted p95 would be theirs wherever they are slower`,
    `On the ${rested.length} rows of GH-2, H3 and H4 that rested, the untimed frame took ${inTimes(ratios)} its row's median and the timed frame after it ${inTimes(next)}: near 1 for the second means one untimed frame is enough`,
    ...(line === undefined
      ? []
      : [
          turned.length === 0
            ? `With the untimed frames counted, no row of GH-2, H3 or H4 would go from holding ${line} ms to missing it`
            : `With the untimed frames counted, these rows would miss ${line} ms and hold it without: ${turned
                .map(
                  ({ row, name, rests }) =>
                    `${name} (p95 ${row.milliseconds.p95!.toFixed(1)}, counted ${rests.p95Counted.toFixed(1)} ms)`,
                )
                .join(', ')}`,
        ]),
  ];
};

/**
 * A row against a line. A row in bands, that stopped early, or that was predicted too long to time, misses a line its
 * lower bound is over; a lost device, a row cut off or one with a WebGPU error settles nothing.
 *
 * @param row - The row.
 * @param line - Milliseconds.
 * @returns Its standing.
 */
export const againstLine = (row: FrameRow, line: number): Standing => {
  if (row.outcome === 'gpu-error') {
    return 'open';
  }
  const p95 = row.outcome === 'measured' ? row.milliseconds.p95 : undefined;
  if (p95 !== undefined && p95 <= line) {
    return 'holds';
  }
  const bound = row.p95LowerBound ?? p95;
  return bound !== undefined && bound > line ? 'misses' : 'open';
};

/** A row that may be missing, against a line the class may not have. */
const standingAt = (row: FrameRow | undefined, line: number | undefined): Standing =>
  row === undefined || line === undefined ? 'open' : againstLine(row, line);

/** Every one must hold: one miss settles it, whatever is open. */
const everyOf = (standings: readonly Standing[]): Standing => {
  if (standings.includes('misses')) {
    return 'misses';
  }
  return standings.length === 0 || standings.includes('open') ? 'open' : 'holds';
};

/** One is enough: a miss needs all `count` measured. */
const someOf = (standings: readonly Standing[], count: number): Standing => {
  if (standings.includes('holds')) {
    return 'holds';
  }
  return standings.length < count || standings.includes('open') ? 'open' : 'misses';
};

/** The rungs at which the half-distance view may hold its line. */
const halfRungs = (results: Pick<BenchResults, 'protocol'>): number[] =>
  results.protocol.rungs.filter((rung) => rung >= halfDistanceRung);

const isShipped = (row: FrameRow): boolean => row.technique === shippedTechnique;

/** One view in one run: the row that holds the line, or the last one down the rungs. */
const readView = (
  rows: readonly FrameRow[],
  line: number | undefined,
  rungs: readonly number[],
): GateTable['runs'][number]['framed'] => {
  const counted = rows.filter((row) => rungs.includes(row.scale)).toSorted((a, b) => b.scale - a.scale);
  const settling = counted.find((row) => standingAt(row, line) === 'holds') ?? counted.at(-1);
  return {
    standing: someOf(
      counted.map((row) => standingAt(row, line)),
      rungs.length,
    ),
    ...(settling
      ? { scale: settling.scale, p95: settling.milliseconds.p95, p95LowerBound: settling.p95LowerBound }
      : {}),
  };
};

/**
 * GH-2 read from the shipped programs' rows alone: a table holds when both views hold their line in both runs.
 *
 * @param results - The measured results.
 * @returns One reading a table, in the order they are measured.
 */
export const gateTables = (
  results: Pick<BenchResults, 'gate' | 'curveTests' | 'protocol' | 'deviceClass'>,
): GateTable[] => {
  const line = classFrameLine(results.deviceClass as DeviceClass);
  return benchFixtures.gate.map((fixture) => {
    const rows = results.gate.filter((row) => row.fixture === fixture && isShipped(row));
    const tests = results.curveTests.find((entry) => entry.fixture === fixture);
    const runs = gateRuns.map((run) => {
      const viewed = (view: GateView): FrameRow[] => rows.filter((row) => row.run === run && row.view === view);
      return {
        run,
        framed: readView(viewed('framed'), line, [1]),
        half: readView(viewed('half'), line, halfRungs(results)),
      };
    });
    return {
      fixture,
      standing: everyOf(runs.flatMap(({ framed, half }) => [framed.standing, half.standing])),
      staticCost: rows.find((row) => row.staticCost !== undefined)?.staticCost,
      ...(tests ? { curveTests: { framed: tests.framed, half: tests.half } } : {}),
      runs,
    };
  });
};

const inMilliseconds = ({ p95, p95LowerBound: bound, scale }: GateTable['runs'][number]['framed']): string => {
  if (bound !== undefined) {
    return `at least ${bound.toFixed(1)}`;
  }
  return p95 === undefined ? 'not measured' : `${p95.toFixed(1)}${scale === 1 ? '' : ` (x${scale})`}`;
};

/**
 * GH-2's tables as text: how each stands, its two views in both runs, and its static cost.
 *
 * @param results - The measured results.
 * @returns One line a table that has a row.
 */
export const gateLines = (results: Pick<BenchResults, 'gate' | 'curveTests' | 'protocol' | 'deviceClass'>): string[] =>
  gateTables(results).flatMap(({ fixture, standing, staticCost, curveTests, runs }) =>
    staticCost
      ? [
          `${fixture}: ${standing}; framed p95 ${runs.map(({ framed }) => inMilliseconds(framed)).join(' / ')} ms, half distance ${runs.map(({ half }) => inMilliseconds(half)).join(' / ')} ms; ${staticCost.curvesInFullestBand} curves in the fullest band, ${staticCost.faces} faces (${staticCost.draws} drawn), ${staticCost.gridTriangles} grid triangles${curveTests ? `; curve tests a screen pixel ${curveTests.framed.toFixed(1)} framed, ${curveTests.half.toFixed(1)} at half distance` : ''}`,
        ]
      : [],
  );

/** H1's governor line on the shipped programs: on every analytic rung, some rung of the framed view holds it, in each run. */
const readGovernor = (results: BenchResults): Standing =>
  everyOf(
    benchFixtures.h1.flatMap((fixture) =>
      gateRuns.map((run) =>
        someOf(
          results.gate
            .filter((row) => row.fixture === fixture && isShipped(row) && row.run === run && row.view === 'framed')
            .map((row) => againstLine(row, governorLine)),
          results.protocol.rungs.length,
        ),
      ),
    ),
  );

/** H3's line on each freeform fixture: the shipped grids framed in both runs, and any evaluated grid at all (for FB). */
const readH3 = (results: BenchResults, line: number | undefined): { shipped: Standing; some: Standing } => {
  const byFixture = benchFixtures.h3.map((fixture) => {
    const { runs } = gateTables(results).find((table) => table.fixture === fixture)!;
    const shipped = everyOf(runs.map(({ framed }) => framed.standing));
    const fixed = results.h3
      .filter((row) => row.fixture === fixture && row.scale === 1 && row.technique.startsWith('proxy+grid'))
      .map((row) => standingAt(row, line));
    return { shipped, some: someOf([shipped, ...fixed], gridRungs.length + 1) };
  });
  return {
    shipped: everyOf(byFixture.map(({ shipped }) => shipped)),
    some: everyOf(byFixture.map(({ some }) => some)),
  };
};

/** Whether one row's p95 is below another's; open where what was measured of them does not settle it. */
const isBelow = (row: FrameRow | undefined, other: FrameRow | undefined): Standing => {
  const range = (of: FrameRow | undefined): [low: number, high: number] => {
    const p95 = of?.outcome === 'measured' && of.method === 'whole-frame' ? of.milliseconds.p95 : undefined;
    return [of?.p95LowerBound ?? p95 ?? 0, p95 ?? Infinity];
  };
  const [[low, high], [otherLow, otherHigh]] = [range(row), range(other)];
  if (high < otherLow) {
    return 'holds';
  }
  return low >= otherHigh ? 'misses' : 'open';
};

/** H2's majority rule for a technique against another's rows at full size: G2 ruling 19, on tiles by PA-4 § 2. */
const readMajority = (
  results: BenchResults,
  technique: string,
  against: (fixture: string) => FrameRow | undefined,
): { standing: Standing; below: string[]; settled: number } => {
  const standings = benchFixtures.h1.map((fixture) => ({
    fixture,
    standing: isBelow(
      results.h2.find((row) => row.fixture === fixture && row.scale === 1 && row.technique === technique),
      against(fixture),
    ),
  }));
  const below = standings.filter(({ standing }) => standing === 'holds').map(({ fixture }) => fixture);
  const settled = standings.filter(({ standing }) => standing !== 'open').length;
  const half = standings.length / 2;
  const isLost = settled - below.length >= half;
  return { standing: below.length > half ? 'holds' : isLost ? 'misses' : 'open', below, settled };
};

/** H2 as reasons: tiles against the like-for-like proxies, which decides, and against the shipped programs. */
const h2Reasons = (results: BenchResults): string[] => {
  if (results.h2.length === 0) {
    return ['H2: not measured'];
  }
  const of = benchFixtures.h1.length;
  const proxies = (fixture: string): FrameRow | undefined =>
    results.h2.find((row) => row.fixture === fixture && row.scale === 1 && row.technique === 'proxy+grid16');
  const shipped = (fixture: string): FrameRow | undefined =>
    results.gate.find(
      (row) => row.fixture === fixture && row.scale === 1 && isShipped(row) && row.view === 'framed' && row.run === 1,
    );
  const tiles = readMajority(results, 'tiles+grid16', proxies);
  const indexed = readMajority(results, 'tiles+grid16', shipped);
  const hierarchy = readMajority(results, 'hierarchy+grid16', proxies);
  return [
    `H2 ${verbs[tiles.standing]}: tiles are below the proxies on ${tiles.below.length} of ${of} fixtures (${tiles.settled} settled), neither with a trim index`,
    `Tiles without an index are below the shipped programs with one on ${indexed.below.length} of ${of} fixtures (${indexed.settled} settled)${listed('below', indexed.below)}`,
    ...(hierarchy.settled > 0
      ? [
          `The hierarchy trace is below the proxies on ${hierarchy.below.length} of ${of} fixtures (${hierarchy.settled} settled)`,
        ]
      : []),
  ];
};

/** H4, a table each (PA-4 § 2): caps every frame where every cut's frame with caps holds the class line. */
const h4Reasons = (results: BenchResults, line: number | undefined): string[] =>
  [...new Set(benchFixtures.h4.map(({ fixture }) => fixture))].map((fixture) => {
    const cuts = benchFixtures.h4.filter((entry) => entry.fixture === fixture);
    const rows = results.h4.filter((entry) => entry.fixture === fixture);
    const standings = cuts.map(({ label }) => standingAt(rows.find(({ cut }) => cut === label)?.withCaps, line));
    const caps = { holds: 'caps every frame', misses: 'caps at rest only', open: 'not settled' }[everyOf(standings)];
    const times = rows.map(({ withCaps }) => withCaps.milliseconds.p95?.toFixed(1) ?? 'none').join(', ');
    const differ = rows.map(({ capPixels }) => `${capPixels.differ} of ${capPixels.mesh}`).join(', ');
    const left = leftOutRows(results.rows).filter((row) => row.id.startsWith('H4 ') && row.fixture === fixture);
    return `H4 ${fixture}: ${caps}${listed(
      'left out',
      left.map(({ id }) => id),
    )}${rows.length > 0 ? ` (p95 ${times} ms; cap pixels unlike the mesh's: ${differ})` : ''}`;
  });

const h7Missing = (results: BenchResults): string[] =>
  benchFixtures.h7.flatMap((fixture) =>
    benchViews.flatMap((_, index) =>
      results.h7.rows.some((row) => row.fixture === fixture && row.view === viewName(index))
        ? []
        : [`${fixture} ${viewName(index)}`],
    ),
  );

const listed = (what: string, names: readonly string[]): string =>
  names.length > 0 ? ` (${what}: ${names.join(', ')})` : '';

const verbs: Record<Standing, string> = { holds: 'holds', misses: 'misses', open: 'does not settle' };

const h6Missing = (results: BenchResults): string[] =>
  benchFixtures.h6.filter((fixture) => !results.h6.some((row) => row.fixture === fixture));

/** H6 against one display interval: one drag over it settles it, and it fits only where every fixture is measured. */
const h6Fit = (results: BenchResults): string => {
  const displayInterval = results.display.intervalMilliseconds ?? 16.7;
  const missing = h6Missing(results);
  const isOver = results.h6.some((row) => (row.stepMilliseconds.p95 ?? Infinity) > displayInterval);
  const unlessOver = missing.length > 0 ? 'incomplete against' : 'fits';
  const reading = isOver ? 'does not fit' : unlessOver;
  return `H6 ${reading} one display interval (${displayInterval.toFixed(1)} ms) (W43)${listed('not measured', missing)}`;
};

/**
 * The H6 edit comparison the kit can settle: a step whose p95 is below the mesh path's upload-and-frame p95 beats the
 * mesh path's whole edit, because the kernel's time is at least 0.
 */
const editComparison = (results: BenchResults): 'holds' | 'unresolved' | 'incomplete' => {
  if (h6Missing(results).length > 0) {
    return 'incomplete';
  }
  const holds = results.h6.every(
    (row) =>
      (row.stepMilliseconds.p95 ?? Infinity) < (row.meshUploadAndFrameMilliseconds.p95 ?? Number.NEGATIVE_INFINITY),
  );
  return holds ? 'holds' : 'unresolved';
};

/**
 * The rows no ordinary run draws again though they are not done, each with its reason.
 *
 * @param results - The measured results.
 * @returns One line a row.
 */
export const leftOutLines = ({ rows }: Pick<BenchResults, 'rows'>): string[] =>
  leftOutRows(rows).map(({ id, reason }) => `${id}: left out: ${reason}`);

/** What the gate reads beside its tables, a line each. */
const reasonsOf = (results: BenchResults): string[] => {
  const line = classFrameLine(results.deviceClass as DeviceClass);
  const missing = h7Missing(results);
  const h3 = readH3(results, line);
  const { h5 } = results;
  const isWarm = h5.coldMilliseconds <= 250 && h5.storageBuffersInFragment;
  return [
    missing.length === 0 ? 'H7 passes' : `H7 passes on what is measured${listed('open', missing)}`,
    ...gateLines(results),
    `H3 ${verbs[h3.shipped]}: the shipped grids within ${line ?? 'n/a'} ms, framed, on every freeform fixture in both runs`,
    ...h2Reasons(results),
    ...h4Reasons(results, line),
    `H5 ${isWarm ? 'holds' : 'misses'}: ${h5.coldMilliseconds.toFixed(0)} ms cold; storage buffers ${h5.storageBuffersInFragment ? 'bind' : 'do not bind'} in the fragment stage`,
    `H6: the edit comparison is ${editComparison(results)} by the kit (sufficient form, kernel time at least 0)${listed('not measured', h6Missing(results))}`,
    h6Fit(results),
    "H6 draws the bench's own proxies without a trim index: it says nothing of the shipped programs in a drag",
    ...results.losses.map((loss) => `The GPU device was lost on ${loss.row}`),
    ...errorLines(results),
    ...restLines(results),
    ...h7Notes(results),
  ];
};

/** {@link verdictOf} without the rows left out. */
// oxlint-disable-next-line complexity -- The criteria, one after another.
const readVerdict = (results: BenchResults): BenchResults['verdict'] => {
  const deviceClass = results.deviceClass as DeviceClass;
  if (results.softwareAdapter) {
    return {
      deviceClass,
      outcome: 'none: software adapter (HC5 reads the mesh view: D25, recommended)',
      reasons: ['Frame times from a software adapter decide nothing'],
    };
  }
  if (results.profile === 'dry-run') {
    return {
      deviceClass,
      outcome: 'none: dry run (two frames a row at small sizes decide nothing)',
      reasons: ['A dry run proves the kit; only the hardware profile reads a verdict'],
    };
  }
  const invalid = runProblems(results);
  if (invalid.length > 0) {
    return { deviceClass, outcome: 'invalid run', reasons: invalid };
  }
  const failures = h7Failures(results);
  if (failures.length > 0) {
    // The times stay readable: a fixed defect and H7 again may be all the class needs.
    return {
      deviceClass,
      outcome: 'FC: mesh only (H7 failed: the class is blocked)',
      reasons: [...failures, ...gateLines(results), ...restLines(results)],
    };
  }
  const reasons = reasonsOf(results);
  const read = (outcome: string): BenchResults['verdict'] => ({ deviceClass, outcome, reasons });
  const gaps = h7Gaps(results);
  if (gaps.length > 0 || h7Missing(results).length > 0) {
    return {
      deviceClass,
      outcome: `incomplete: H7 not measured${results.h7.rows.length > 0 ? ' on every view' : ''}`,
      reasons: [...gaps, ...reasons],
    };
  }
  const tables = gateTables(results);
  const named = (standing: Standing): string[] =>
    tables.filter((table) => table.standing === standing).map(({ fixture }) => fixture);
  const [held, missed, open] = [named('holds'), named('misses'), named('open')];
  if (open.length > 0) {
    return read(`incomplete: GH-2 not settled${listed('open', open)}`);
  }
  if (missed.length === 0) {
    return read('table view default for every measured table (D39)');
  }
  if (held.length > 0) {
    return read(
      `table view default for each table within a budget (D39): ${held.length} of ${tables.length} hold both lines in both runs; the budget must not admit ${missed.join(', ')}`,
    );
  }
  const governor = readGovernor(results);
  if (governor === 'open') {
    return read('incomplete: no table holds GH-2, and the governor rungs are not settled (FA, FB or FC)');
  }
  if (governor === 'holds') {
    const edit = editComparison(results);
    const outcome = 'FA: mesh at rest, table for edits';
    return read(edit === 'holds' ? outcome : `${outcome}, subject to the H6 edit comparison (${edit} by the kit)`);
  }
  const { some } = readH3(results, classFrameLine(deviceClass));
  if (some === 'open') {
    return read('incomplete: no table holds GH-2 or the governor line, and H3 is not settled (FB or FC)');
  }
  return read(some === 'holds' ? 'FB: table-driven patches' : 'FC: mesh only');
};

/**
 * The outcome for the class. H7 blocks it on a measured failure. Then GH-2 decides, from the shipped programs' rows
 * alone, a table each (PA-4 § 1.4, D39): the table view may be the default of the tables that hold both lines in both
 * runs. Where no table holds, Gate GH's criteria table goes on in its order: FA when some governor rung holds 50 ms on
 * every analytic rung, FB when an evaluated grid holds the class line on every freeform fixture, FC otherwise. A
 * criterion that nothing measured settles gives `incomplete`, never a miss, so FC is never read from a missing row. The
 * principal architect decides; this is the reading the results support. Whatever the outcome, its reasons name every row
 * left out.
 *
 * @param results - The measured results.
 * @returns Outcome and reasons.
 */
export const verdictOf = (results: BenchResults): BenchResults['verdict'] => {
  const verdict = readVerdict(results);
  return { ...verdict, reasons: [...verdict.reasons, ...leftOutLines(results)] };
};
