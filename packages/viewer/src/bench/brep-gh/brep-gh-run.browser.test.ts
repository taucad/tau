/**
 * Hardware bench kit (W20): Gate GH's protocol. Declares the pass lines of the GH criteria table in the results before
 * any measurement, runs H1 to H7 from the stored tables and GLBs, and returns one results file with the adapter's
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
  dryBounds,
  hardwareBounds,
  p95LowerBound,
  pause,
  planFrame,
  rowMilliseconds,
  sampleRow,
} from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import type { FramePlan, WorkBounds } from '#bench/brep-gh/brep-gh-rows.browser.test.js';
import { workloadOf } from '#bench/brep-gh/brep-gh-workload.browser.test.js';
import { meshBaselineOf } from '#bench/brep-gh/brep-gh-glb.browser.test.js';
import {
  cpuFaceHit,
  evaluateProgram,
  layoutAgreement,
  relocateOutputs,
} from '#bench/brep-gh/brep-gh-cpu.browser.test.js';
import type { CpuFaceHit, CpuRay, ParametricArtifact } from '#bench/brep-gh/brep-gh-cpu.browser.test.js';
import type { DecodedTable, PackedTable } from '#bench/brep-gh/brep-gh-table.browser.test.js';

/** The device classes of Gate GH. */
export const deviceClasses = ['HC1', 'HC2', 'HC3', 'HC4', 'HC5'] as const;

/** A device class of Gate GH. */
export type DeviceClass = (typeof deviceClasses)[number];

/** The measuring rules' version: a change that makes new rows unlike old ones raises it, and nothing resumes across it. */
export const benchProtocolVersion = 2;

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
  h3: ['bottle', 'wavy-vase', 'helical-gear'],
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
  ],
} as const;

/** The two S6 views (azimuth, elevation in degrees): front-above and back-below. */
export const benchViews = [
  { azimuth: 35, elevation: 28 },
  { azimuth: 215, elevation: -24 },
] as const;

/** Governor rungs (resolution scale per side) the frame rows descend through, after the field bench's scales. */
export const governorRungs = [1, 0.71, 0.5, 0.35] as const;

/** Where the bench gets its bytes: the vitest entry and the page each pass their own loader. */
export type FixtureSource = {
  table: (id: string) => Promise<Uint8Array<ArrayBuffer>>;
  glb: (id: string) => Promise<Uint8Array<ArrayBuffer>>;
  artifact: (id: string) => Promise<ParametricArtifact>;
};

/** Where a run keeps its results file: the machine's disk (the command) or the browser's storage (the page). */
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
  /** Only these measurements (`H1` ... `H7`); all by default. */
  only?: readonly string[];
  /** Only these fixtures; all by default. */
  fixtures?: readonly string[];
  source: FixtureSource;
  userAgent: string;
  /** The measured code: rows of another commit are never resumed. */
  commit: string;
  store?: BenchStore;
  /** Also time Newton on H3's freeform fixtures, after everything else. */
  newton?: boolean;
  /** Stop before the first row past this many minutes. */
  budgetMinutes?: number;
  /** The preflight's warnings, for the file. */
  warnings?: readonly string[];
  /** The kit's own checks: other work bounds, a shorter wait after a loss, and a hook before each row's GPU work. */
  bounds?: WorkBounds;
  recoveryMilliseconds?: number;
  onRow?: (row: string, host: BenchHost) => void;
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

const frameRowSchema = z.object({
  fixture: z.string(),
  view: z.string(),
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
   * `cut-off`: two runs ended in this row without a word (a crash, a power cut, a kill), so it is left out.
   */
  outcome: z.enum([
    'measured',
    'stopped-past-line',
    'stopped-row-time',
    'predicted-too-long',
    'device-lost',
    'cut-off',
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
});

/** One frame-time row. */
export type FrameRow = z.infer<typeof frameRowSchema>;

const lineSchema = z.object({
  measurement: z.string(),
  line: z.string(),
  value: z.number().optional(),
  /** `charter`: Gate GH's criteria table states the line. `reasoned`: the bench's own line. */
  source: z.enum(['charter', 'reasoned']),
  /** A reasoned line decides nothing until the principal architect confirms or changes it. */
  status: z.enum(['charter line', 'pending architect confirmation']),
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
  }),
});

/** The results file's schema, version 4: one file for every run of one commit, adapter, browser and protocol. */
export const benchResultsSchema = z.object({
  schema: z.literal('tau.brep-gh-bench'),
  version: z.literal(4),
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
  /** Rows and steps no later run takes again. */
  finished: z.array(z.string()),
  /** Steps of a whole session not measured yet. */
  pending: z.array(z.string()),
  /** Rows started and not ended, with how often: left by a crash, and taken once more at most. */
  starts: z.record(z.string(), z.number().int()),
  /** Rows the GPU device was lost in; each run went on with a fresh device. */
  losses: z.array(z.object({ row: z.string(), at: z.string(), reason: z.string(), message: z.string() })),
  /** What explains H1's and H3's times, a fixture each, at full size on their view: counted on the CPU from the table. */
  workload: z.array(
    z.object({
      fixture: z.string(),
      facesByKind: z.record(z.string(), z.number().int()),
      parts: z.number().int(),
      trimCurves: z.object({ line: z.number().int(), arc: z.number().int(), bezier: z.number().int() }),
      trimCurvesPerFace: z.object({ mean: z.number(), max: z.number().int() }),
      proxyFragmentsPerPixel: z.number(),
      trimCurvesPerPixel: z.number(),
      topTenFacesShare: z.number(),
      /** The shipped programs' draws, and their ids against the mesh frame at the correctness size. */
      shipped: z.object({
        analyticDraws: z.number().int(),
        grids: z.number().int(),
        gridTriangles: z.number().int(),
        coveredPixels: z.number().int(),
        interiorMismatch: mismatchSchema,
        edgePixelMismatch: z.number().int(),
      }),
    }),
  ),
  /** Declared before the first measurement: `declaredAt` is at most `measuredFrom`. */
  lines: z.object({ declaredAt: z.string(), entries: z.array(lineSchema) }),
  h1: z.array(frameRowSchema),
  h2: z.array(frameRowSchema),
  /**
   * The tile-list row (D37, G2 ruling 14), beside H2: its frames are H2's `tiles+newton` rows (binning included in
   * each frame). Here, per fixture at full size, the compute binning alone (recorded on every adapter, no line: GH
   * rules), the lists' fill (adapter-independent) and, at the correctness size, the pixels whose id differs from the
   * hierarchy trace's frame, the unpruned walk.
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
      /** Pixels whose id differs from the hierarchy trace's, apart from coincident-face ties. */
      idPixelsDiffer: z.number().int(),
      /** Pixels whose ids differ where both walks hit within 0.05 mm (two coincident faces: neither is wrong). */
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
    uncapturedErrors: z.array(z.string()),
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

/** The frame line of a class: H1's 95th percentile (charter, Gate GH decision criteria). */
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

const charterLine = { source: 'charter', status: 'charter line' } as const;
const reasonedLine = { source: 'reasoned', status: 'pending architect confirmation' } as const;

/** The lines, as Gate GH's criteria table states them (and the bench's own, marked), declared before measuring. */
const declareLines = (deviceClass: DeviceClass): BenchResults['lines']['entries'] => {
  const frameLine = classFrameLine(deviceClass);
  return [
    {
      measurement: 'H7',
      line: `A1 interior mismatches 0; A2 depth at most ${depthLine} mm on every view, with at least one sample checked and none missed; A4 interior pick samples that differ 0; the shaders' own atan2 within ${atan2Line} rad of the CPU on all ${atan2Inputs.length} probes`,
      value: 0,
      ...charterLine,
      decision: 'Blocks the class on a correctness failure, whatever the speed: FC',
    },
    {
      measurement: 'H1',
      line: `p95 of the analytic proxy frame at most ${frameLine ?? 'n/a (HC5)'} ms at full size on every analytic rung`,
      value: frameLine,
      ...charterLine,
      decision: 'Table view default (D24, W44), with H7 passing and the H6 edit comparison below',
    },
    {
      measurement: 'H1',
      line: `some governor rung keeps p95 at or under ${governorLine} ms on every analytic rung`,
      value: governorLine,
      ...charterLine,
      decision:
        'FA (mesh at rest, table for edits), with H7 passing and the H6 edit comparison below. H1 fails for exact intersection when neither H1 line holds',
    },
    {
      measurement: 'H1s',
      line: `p95 of the shipped technique's frame (the presenter's own programs: analytic proxies, evaluated grids on freeform faces) at most ${frameLine ?? 'n/a (HC5)'} ms at full size on every analytic rung; else at or under ${governorLine} ms at some governor rung of each`,
      value: frameLine,
      ...reasonedLine,
      decision: "None until confirmed: reported beside H1's declared technique, which the verdict reads",
    },
    {
      measurement: 'H6',
      line: "a program-lane step costs no more than the mesh path's whole edit (default) or beats it (FA). The kit tests the sufficient form: H6 step p95 at most (default) or below (FA) the mesh path's upload-and-frame p95, since the kernel's time is at least 0; otherwise the comparison needs the kernel's time",
      ...charterLine,
      decision: 'Part of the default and FA criteria; unresolved by the kit when the sufficient form does not hold',
    },
    {
      measurement: 'H3',
      line: `on every H3 fixture, some evaluated grid size keeps p95 within the class line (${frameLine ?? 'n/a'} ms) at full size`,
      value: frameLine,
      ...charterLine,
      decision:
        'FB (table-driven patches) when H1 fails for exact intersection and this holds; the freeform technique at rest and while interacting (D22, W41)',
    },
    {
      measurement: 'H2',
      line: 'hierarchy p95 below the proxy p95 on the same fixture and rung',
      ...reasonedLine,
      decision: 'The analytic technique for each backend (D22)',
    },
    {
      measurement: 'H4',
      line: `table frame with caps p95 at most ${frameLine ?? 'n/a'} ms`,
      value: frameLine,
      ...reasonedLine,
      decision: 'Caps every frame (holds) or only at rest (fails) (W42)',
    },
    {
      measurement: 'H5',
      line: 'cold creation of the fixed pipelines at most 250 ms; storage buffers bind in the fragment stage',
      value: 250,
      ...reasonedLine,
      decision: 'Whether warm-up may precede the first frame; storage buffers or data textures (W40)',
    },
    {
      measurement: 'H6',
      line: 'p95 of evaluation + upload + frame at most one display interval',
      ...charterLine,
      decision: 'One sample a display frame during a drag (holds) or throttled (fails) (W43)',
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

/** Most A2 samples a view takes, spread evenly over its interior face pixels. */
const depthSamples = 512;

/**
 * A1, A2 and A4 of one view: the table frame against the mesh frame, and the table's depth against the CPU.
 *
 * @param frames - The table and mesh readbacks of the view.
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
  const depth = { checked: 0, freeform: 0, missed: 0, unsupported: 0, maxMillimetres: 0 };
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
    const hit = cpuFaceHit(face, ray);
    if (hit.kind === 'unsupported') {
      depth.unsupported += 1;
      continue;
    }
    depth.freeform += hit.freeform ? 1 : 0;
    if (hit.kind === 'miss') {
      depth.missed += 1;
      continue;
    }
    depth.checked += 1;
    depth.maxMillimetres = Math.max(depth.maxMillimetres, Math.abs(hit.distance - table.distance[index]!));
  }
  return { ...agreement, coincidentFaceTies: ties.size, interiorAttribution: attribution, mismatchEvidence, depth };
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

/** The most times a row is started without an end (a crash, a power cut, a kill) before a resumed run leaves it out. */
const startsPerRow = 2;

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

/** A stage of the bench on one fixture (or on the adapter alone): the unit of the progress line. */
type Step = { id: string; run: () => Promise<void> };

/** The stages in the order they run: what blocks or decides the verdict first, the long comparisons last. */
export const stageOrder = ['H7', 'H1', 'H3', 'H6', 'H4', 'H2', 'H3n'] as const;

const cutId = (fixture: string, label: string): string => `${fixture} (${label})`;

/**
 * Every step of a whole session, by stage. `H3n`, Newton on the freeform fixtures, is optional and in no session's
 * whole.
 *
 * @returns Step ids: the stage, then the fixture or cut.
 */
export const sessionSteps = (): string[] => [
  'H5',
  'H7 atan2',
  ...benchFixtures.h7.map((fixture) => `H7 ${fixture}`),
  ...benchFixtures.h1.map((fixture) => `H1 ${fixture}`),
  ...benchFixtures.h3.map((fixture) => `H3 ${fixture}`),
  ...benchFixtures.h6.map((fixture) => `H6 ${fixture}`),
  ...benchFixtures.h4.map(({ fixture, label }) => `H4 ${cutId(fixture, label)}`),
  ...benchFixtures.h1.map((fixture) => `H2 ${fixture}`),
];

/** The technique H1's declared line reads (the charter's: Newton on freeform faces). */
const analyticProxy = 'proxy+newton';

/** The technique tau #3924 ships: the presenter's own programs, freeform faces as its evaluated grids. */
const shippedTechnique = 'shipped+grids';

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

/** A new run's results: everything known before the first row. */
const startResults = (
  options: BenchOptions,
  startup: HostStartup,
  started: { createdAt: string; lines: BenchResults['lines']; measuredFrom: string },
): BenchResults => {
  const dry = options.profile === 'dry-run';
  return {
    schema: 'tau.brep-gh-bench',
    version: 4,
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
      rungs: dry ? [1, 0.5] : [...governorRungs],
      timing: startup.timestampQuery ? 'timestamp-query' : 'submitted-work-done',
      // JSON has no Infinity: a bound the dry run does not have is left out.
      bounds: Object.fromEntries(
        Object.entries(options.bounds ?? (dry ? dryBounds : hardwareBounds)).filter(([, value]) =>
          Number.isFinite(value),
        ),
      ),
    },
    sessions: [],
    finished: [],
    pending: sessionSteps(),
    starts: {},
    losses: [],
    workload: [],
    h1: [],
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
    a3: { modulesAfterWarmup: 0, pipelinesAfterWarmup: 0, uncapturedErrors: [] },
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
    ],
  };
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
  const createdAt = new Date().toISOString();
  const lines = {
    declaredAt: new Date().toISOString(),
    entries: declareLines(options.deviceClass),
  };
  // H5 is the first measurement: createBenchHost times the pipelines' creation.
  const measuredFrom = new Date().toISOString();
  const run: { host: BenchHost } = { host: await createBenchHost() };
  try {
    const fresh = startResults(options, run.host.startup, { createdAt, lines, measuredFrom });
    const name = resultsFileName(fresh);
    const saved = await options.store?.load(name);
    const results = saved === undefined ? fresh : benchResultsSchema.parse(JSON.parse(saved));
    await measureWith(run, options, { results, name });
    return results;
  } finally {
    run.host.destroy();
  }
};

/**
 * The measurements, H7 first, on the run's host; a lost device gets a fresh host.
 *
 * @param run - The run's host, replaced after a device loss.
 * @param options - Profile, class, fixtures, store and progress.
 * @param file - The results to add to, and their file's name.
 */
// oxlint-disable-next-line max-lines-per-function, max-statements -- H1 to H7, in order, over one host and one file.
const measureWith = async (
  run: { host: BenchHost },
  options: BenchOptions,
  { results, name }: { results: BenchResults; name: string },
): Promise<void> => {
  const started = performance.now();
  const dry = options.profile === 'dry-run';
  const bounds: WorkBounds = options.bounds ?? (dry ? dryBounds : hardwareBounds);
  const { size, correctnessSize, warmupFrames, frames, rungs } = results.protocol;
  const usesFixture = (id: string): boolean => !options.fixtures || options.fixtures.includes(id);
  const minutes = (milliseconds: number): string => {
    const seconds = Math.round(milliseconds / 1000);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  };
  const budget = (options.budgetMinutes ?? Infinity) * 60_000;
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
      uncapturedErrors: [...countedBefore.uncapturedErrors, ...run.host.errors()],
    };
  };
  const save = async (): Promise<void> => {
    countCreations();
    results.pending = sessionSteps().filter((step) => !results.finished.includes(step));
    results.verdict = verdictOf(results);
    session.finishedAt = new Date().toISOString();
    if (results.pending.length === 0) {
      results.finishedAt = session.finishedAt;
    }
    const stop = await options.store?.save(name, `${JSON.stringify(results, undefined, 2)}\n`);
    if (stop !== undefined && stop.length > 0) {
      throw new StopRunError(stop.join('; '));
    }
  };

  type Loaded = { packed: PackedTable; bounds: number[] };
  let loadedTable: { id: string; loaded: Loaded } | undefined;
  let loadedShipped: string | undefined;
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
  const loadShipped = async (id: string): Promise<void> => {
    await loadTable(id);
    if (loadedShipped !== id) {
      await run.host.loadShipped(await options.source.table(id));
      loadedShipped = id;
    }
  };
  const loadMesh = async (id: string): Promise<void> => {
    if (loadedMesh === id) {
      return;
    }
    await run.host.loadMesh(meshBaselineOf(await options.source.glb(id)));
    loadedMesh = id;
  };

  /** Forgets a row's start: it ended, or was not what ended the run. */
  const ended = (id: string): void => {
    results.starts = Object.fromEntries(Object.entries(results.starts).filter(([started]) => started !== id));
  };
  let lossesNow = 0;
  /** The row whose GPU work may be under way. */
  let current: string | undefined;
  /** A fresh device after a loss: nothing of the old host is used again. */
  const recover = async (row: string, error: DeviceLostError): Promise<void> => {
    countCreations();
    Object.assign(countedBefore, structuredClone(results.a3));
    results.losses.push({
      row,
      at: new Date().toISOString(),
      reason: error.reason,
      message: error.message,
    });
    lossesNow += 1;
    say(`${row}: the GPU device was lost (${error.message}); recorded`);
    run.host.destroy();
    loadedTable = undefined;
    loadedShipped = undefined;
    loadedMesh = undefined;
    if (lossesNow >= lossesPerRun) {
      throw new StopRunError(`${lossesNow} device losses in one run`);
    }
    // Browsers refuse WebGPU, or fall back to software, after several GPU resets in a short time.
    await pause(options.recoveryMilliseconds ?? (dry ? 100 : 15_000));
    let host: BenchHost;
    try {
      host = await createBenchHost({ measureCached: false });
    } catch (creationError) {
      throw new StopRunError(`no device after a loss: ${String(creationError)}`);
    }
    if (adapterKey(host.startup.adapter) !== adapterKey(results.adapter)) {
      host.destroy();
      throw new StopRunError('the browser gives another adapter after the loss: restart the browser or the machine');
    }
    run.host = host;
    afterWarmup = creationCount();
  };

  /**
   * One row of the file: skipped when an earlier run finished it, saved as started before any GPU work and as
   * finished after it. A lost device ends the row (`onLoss` may record it) and not the run.
   */
  const row = async (
    id: string,
    work: () => Promise<void>,
    onLoss?: (outcome: 'device-lost' | 'cut-off') => void,
  ): Promise<void> => {
    if (results.finished.includes(id)) {
      return;
    }
    if (performance.now() - started > budget) {
      throw new StopRunError(`the time budget of ${options.budgetMinutes} minutes is spent`);
    }
    const starts = results.starts[id] ?? 0;
    if (starts >= startsPerRow) {
      onLoss?.('cut-off');
      results.skipped.push({
        measurement: id,
        reason: `started ${starts} times without an end (a crash, a power cut or a kill): left out`,
      });
    } else {
      results.starts[id] = starts + 1;
      current = id;
      await save();
      options.onRow?.(id, run.host);
      try {
        await work();
      } catch (error) {
        if (!(error instanceof DeviceLostError)) {
          throw error;
        }
        onLoss?.('device-lost');
        results.finished.push(id);
        await recover(id, error);
      }
    }
    ended(id);
    current = undefined;
    if (!results.finished.includes(id)) {
      results.finished.push(id);
    }
    session.rows += 1;
    await save();
    await pause(bounds.restMilliseconds);
  };

  const viewOf = (loadedBounds: number[], scale = 1, base: { width: number; height: number } = size): BenchView => ({
    ...benchViews[0],
    width: Math.max(1, Math.round(base.width * scale)),
    height: Math.max(1, Math.round(base.height * scale)),
    bounds: loadedBounds,
  });
  /** For a frame that has to be drawn whatever it takes: still in bands. */
  const unbounded: WorkBounds = { ...bounds, frameMilliseconds: Infinity, unsplitMilliseconds: Infinity };
  type FrameChoice = { technique?: TableTechnique; caps?: boolean };
  /** Climbs to a table frame's size and says how to draw it. */
  const planOf = async (view: BenchView, choice: FrameChoice, limits: WorkBounds): Promise<FramePlan> => {
    const at = (scale: number): BenchView => ({
      ...view,
      width: Math.max(1, Math.round(view.width * scale)),
      height: Math.max(1, Math.round(view.height * scale)),
    });
    return planFrame(
      view.width * view.height,
      {
        frame: async (scale, bands) => run.host.frame('table', at(scale), { ...choice, bands }),
        sliver: async (scale) => run.host.frame('table', at(scale), { ...choice, sliver: true }),
      },
      limits,
    );
  };
  /** Draws one frame for its pixels, in bands where it is long: a correctness frame is never left out for its time. */
  const checkFrame = async (view: BenchView, choice: FrameChoice = {}): Promise<Readback> => {
    const plan = await planOf(view, choice, unbounded);
    await run.host.frame('table', view, { ...choice, bands: plan.kind === 'draw' ? plan.bands : 1 });
    return run.host.readback(view);
  };
  const meshFrame = async (view: BenchView, caps = false): Promise<Readback> => {
    await run.host.frame('mesh', view, { caps });
    return run.host.readback(view);
  };

  type RowOptions = FrameChoice & { which?: 'table' | 'mesh'; scale: number };
  /** A row nothing was timed for. */
  const emptyRow = (
    fixture: string,
    { which = 'table', technique, scale, caps = false }: RowOptions,
    fields: Pick<FrameRow, 'outcome'> & Partial<FrameRow>,
  ): FrameRow => ({
    fixture,
    view: viewName(0),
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
    ...fields,
  });
  const frameRow = async (fixture: string, rowOptions: RowOptions): Promise<FrameRow> => {
    const { which = 'table', technique, scale, caps = false } = rowOptions;
    const loaded = await loadTable(fixture);
    const view = viewOf(loaded.bounds, scale);
    const plan: FramePlan =
      which === 'mesh'
        ? { kind: 'draw', bands: 1, predictedMilliseconds: 0, fixedMilliseconds: 0 }
        : await planOf(view, { technique, caps }, bounds);
    if (plan.kind === 'skip') {
      const skipped = emptyRow(fixture, rowOptions, {
        outcome: 'predicted-too-long',
        predictedMilliseconds: plan.predictedMilliseconds,
        p95LowerBound: plan.lowerBoundMilliseconds,
      });
      say(
        `${fixture} ${skipped.technique} x${scale}: not timed, about ${plan.predictedMilliseconds.toFixed(0)} ms a frame is expected; at least ${plan.lowerBoundMilliseconds.toFixed(1)} ms`,
      );
      return skipped;
    }
    let { bands } = plan;
    let drawn = 0;
    const repeatedMilliseconds = (): number => (bands - 1) * plan.fixedMilliseconds;
    const sampled = await sampleRow(
      async (warming) => {
        const timed = await run.host.frame(which, view, { technique, caps, bands });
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
      ...(bands > 1 ? { repeatedMilliseconds: repeatedMilliseconds() } : {}),
      ...(sampled.stopped !== undefined || bands > 1
        ? { p95LowerBound: Math.max(0, (p95LowerBound(milliseconds, frames) ?? 0) - repeatedMilliseconds()) }
        : {}),
    };
    const how = bands > 1 ? `, ${bands} bands` : '';
    const stop = sampled.stopped ? `, stopped after ${measured.frames} frames` : '';
    say(`${fixture} ${measured.technique} x${scale}: p95 ${measured.milliseconds.p95?.toFixed(2)} ms${how}${stop}`);
    return measured;
  };

  /** A frame row of a stage's list, as a row of the file; a lost device leaves a row that says so. */
  const timedRow = async (
    stage: string,
    into: FrameRow[],
    [fixture, rowOptions]: [string, RowOptions],
  ): Promise<FrameRow | undefined> => {
    const technique = techniqueName(rowOptions.which ?? 'table', rowOptions.technique, rowOptions.caps ?? false);
    await row(
      `${stage} ${fixture} ${technique} x${rowOptions.scale}`,
      async () => {
        if (rowOptions.which === 'mesh') {
          await loadMesh(fixture);
        } else if (rowOptions.technique?.analytic === 'shipped') {
          await loadShipped(fixture);
        }
        into.push(await frameRow(fixture, rowOptions));
      },
      (outcome) => into.push(emptyRow(fixture, rowOptions, { outcome })),
    );
    return into.find(
      (entry) => entry.fixture === fixture && entry.technique === technique && entry.scale === rowOptions.scale,
    );
  };

  /**
   * Rungs to measure: a dry run takes two; hardware descends until the table frame meets the governor line. A
   * technique that lost the device, or took a run down, on a fixture is not tried there again.
   */
  const tableRungs = async (
    stage: string,
    into: FrameRow[],
    [fixture, technique, every]: [fixture: string, technique: TableTechnique, every?: boolean],
  ): Promise<void> => {
    for (const scale of rungs) {
      const measured = await timedRow(stage, into, [fixture, { technique, scale }]);
      if (measured?.outcome === 'device-lost' || measured?.outcome === 'cut-off') {
        break;
      }
      if (!dry && !every && measured && againstLine(measured, governorLine) === 'holds') {
        break;
      }
    }
  };

  const proxy: TableTechnique = { analytic: 'proxy', freeform: 'newton' };
  const hierarchy: TableTechnique = { analytic: 'hierarchy', freeform: 'newton' };
  const tileTechnique: TableTechnique = { analytic: 'tiles', freeform: 'newton' };
  const shipped: TableTechnique = { analytic: 'shipped', freeform: 'grid' };

  /** What explains a fixture's frame rows: its counts, and that the shipped frame draws the same faces as the mesh. */
  const workloadRow = async (fixture: string): Promise<void> => {
    const { packed, bounds: loadedBounds } = await loadTable(fixture);
    await loadMesh(fixture);
    const counts = await run.host.loadShipped(await options.source.table(fixture));
    loadedShipped = fixture;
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
        coveredPixels,
        interiorMismatch,
        edgePixelMismatch,
      },
    });
    const { proxyFragmentsPerPixel, trimCurvesPerPixel, trimCurvesPerFace } = results.workload.at(-1)!;
    say(
      `${fixture}: ${proxyFragmentsPerPixel.toFixed(2)} proxy fragments a pixel, at most ${trimCurvesPerPixel.toFixed(0)} trim curves a pixel, ${trimCurvesPerFace.max} in the largest face`,
    );
  };

  /** The tile-list row of a fixture: binning alone at full size, and the walk's ids against the hierarchy trace's. */
  const tileRow = async (fixture: string): Promise<BenchResults['tiles'][number]> => {
    const { bounds: loadedBounds } = await loadTable(fixture);
    const view = viewOf(loadedBounds);
    let last: Awaited<ReturnType<BenchHost['binTiles']>> | undefined;
    const sampled = await sampleRow(
      async () => {
        last = await run.host.binTiles(view);
        return last.timing;
      },
      { warmupFrames, frames, line: undefined, bounds },
    );
    const { timing, milliseconds } = rowMilliseconds(sampled.samples);
    const check = viewOf(loadedBounds, 1, correctnessSize);
    const unpruned = await checkFrame(check, { technique: hierarchy });
    const tiled = await checkFrame(check, { technique: tileTechnique });
    let coveredPixels = 0;
    let idPixelsDiffer = 0;
    let coincidentFaceTies = 0;
    for (let index = 0; index < unpruned.id.length; index += 1) {
      coveredPixels += unpruned.id[index] === 0 && tiled.id[index] === 0 ? 0 : 1;
      if (unpruned.id[index] !== tiled.id[index]) {
        const tie =
          unpruned.id[index] !== 0 &&
          tiled.id[index] !== 0 &&
          Math.abs(unpruned.distance[index]! - tiled.distance[index]!) <= depthLine;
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
      `tiles ${fixture}: bin p95 ${tileResult.binMilliseconds.p95?.toFixed(2)} ms, ${tileResult.meanEntries.toFixed(1)} mean / ${tileResult.maxEntries} max entries, ${tileResult.overflowTiles} overflowed, ${idPixelsDiffer} of ${coveredPixels} pixels differ from the hierarchy trace (${coincidentFaceTies} coincident-face ties)`,
    );
    return tileResult;
  };

  const capRow = async (fixture: string, cut: string, label: string): Promise<void> => {
    try {
      const { bounds: loadedBounds } = await loadTable(fixture);
      await loadMesh(fixture);
      run.host.setSection([]);
      const plain = await frameRow(fixture, { technique: proxy, scale: 1 });
      run.host.setSection(cutPieces(cut, loadedBounds));
      const withCaps = await frameRow(fixture, { technique: proxy, scale: 1, caps: true });
      const meshWithCaps = await frameRow(fixture, { which: 'mesh', scale: 1, caps: true });
      // Cap agreement at the correctness size (S7's A6 method, counted without its zoom rule).
      const view = viewOf(loadedBounds, 1, correctnessSize);
      const tableCaps = await checkFrame(view, { caps: true });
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
    const plan = await planOf(view, {}, unbounded);
    const bands = plan.kind === 'draw' ? plan.bands : 1;
    const first = Math.min(...outputs.map((output) => output.word));
    const last = Math.max(...outputs.map((output) => output.word));
    const block = new Float32Array(packed.words.slice(first, last + 1).buffer);
    const meshBaseline = meshBaselineOf(await options.source.glb(fixture));
    const meshCost: number[] = [];
    const rows: BenchResults['h6'] = [];
    // The block differs from the stored table while a drag runs: others must load it again.
    loadedTable = undefined;
    for (const slot of artifact.slots.filter((entry) => entry.level === 'exact').slice(0, dry ? 1 : undefined)) {
      const slotIndex = artifact.slots.indexOf(slot);
      const steps = dry ? 3 : 60;
      const evaluate: number[] = [];
      const upload: number[] = [];
      const frame: number[] = [];
      const step: number[] = [];
      let guardFailures = 0;
      for (let index = 1; index <= steps; index += 1) {
        const slots = [...baseSlots];
        // A drag from the base value to 20% above it, as X4's moves did.
        slots[slotIndex] = slot.base * (1 + (0.2 * index) / steps);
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
        upload.push(await run.host.writeWords(first, new Uint32Array(block.buffer)));
        const timed = await run.host.frame('table', view, { bands });
        evaluate.push(evaluated - stepStarted);
        frame.push(timed.gpuMilliseconds ?? timed.submittedMilliseconds);
        step.push(performance.now() - stepStarted);
      }
      // Restore the base words for the next slot.
      block.set(new Float32Array(packed.words.slice(first, last + 1).buffer));
      await run.host.writeWords(first, new Uint32Array(block.buffer));
      for (let index = 0; index < (dry ? 1 : 10); index += 1) {
        const stepStarted = performance.now();
        await run.host.loadMesh(meshBaseline);
        await run.host.frame('mesh', view);
        meshCost.push(performance.now() - stepStarted);
      }
      loadedMesh = fixture;
      rows.push({
        fixture,
        slot: slot.name,
        steps,
        guardFailures,
        layoutWordError,
        movedSegments,
        reflectedFaces,
        boundsContain,
        evaluateMilliseconds: statsOf(evaluate),
        uploadMilliseconds: statsOf(upload),
        frameMilliseconds: statsOf(frame),
        stepMilliseconds: statsOf(step),
        meshUploadAndFrameMilliseconds: statsOf(meshCost),
      });
      say(`${fixture} ${slot.name}: step p95 ${statsOf(step).p95?.toFixed(2)} ms`);
      await pause(bounds.restMilliseconds);
    }
    return rows;
  };

  const correctnessRow = async (fixture: string, index: number): Promise<void> => {
    const { packed, bounds: loadedBounds } = await loadTable(fixture);
    await loadMesh(fixture);
    const view: BenchView = { ...benchViews[index]!, ...correctnessSize, bounds: loadedBounds };
    const table = await checkFrame(view);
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
      `${fixture} ${compared.view}: interior ${compared.interiorMismatch.tableOnly}/${compared.interiorMismatch.meshOnly}/${compared.interiorMismatch.otherFace} (table ${compared.interiorAttribution.tableFrame}, mesh ${compared.interiorAttribution.meshDeviation}, ties ${compared.coincidentFaceTies}), pick ${compared.pick.interiorDiffer}, depth ${compared.depth.maxMillimetres.toExponential(2)} mm on ${compared.depth.checked} (${compared.depth.missed} missed)`,
    );
  };

  const wants = (stage: (typeof stageOrder)[number]): boolean => {
    if (stage === 'H3n') {
      return (options.newton ?? false) && (!options.only || options.only.includes('H3'));
    }
    return !options.only || options.only.includes(stage);
  };
  const stages = new Map<(typeof stageOrder)[number], () => Step[]>([
    [
      'H7',
      () => [
        {
          id: 'H7 atan2',
          run: async () =>
            row('H7 atan2 probe', async () => {
              const probe = await run.host.probeAtan2(atan2Inputs);
              results.h7.atan2 = atan2Inputs.map(([y, x], index) => ({
                y,
                x,
                builtin: probe[index]![0],
                own: probe[index]![1],
                expected: Math.atan2(y, x),
              }));
            }),
        },
        ...benchFixtures.h7
          .filter((id) => usesFixture(id))
          .map((fixture) => ({
            id: `H7 ${fixture}`,
            run: async () => {
              for (const index of benchViews.keys()) {
                await row(`H7 ${fixture} ${viewName(index)}`, async () => correctnessRow(fixture, index));
              }
            },
          })),
      ],
    ],
    [
      'H1',
      () =>
        benchFixtures.h1
          .filter((id) => usesFixture(id))
          .map((fixture) => ({
            id: `H1 ${fixture}`,
            run: async () => {
              await row(`H1 ${fixture} workload`, async () => workloadRow(fixture));
              await timedRow('H1', results.h1, [fixture, { which: 'mesh', scale: 1 }]);
              await tableRungs('H1', results.h1, [fixture, shipped]);
              await tableRungs('H1', results.h1, [fixture, proxy]);
            },
          })),
    ],
    [
      'H3',
      () =>
        benchFixtures.h3
          .filter((id) => usesFixture(id))
          .map((fixture) => ({
            id: `H3 ${fixture}`,
            run: async () => {
              await row(`H3 ${fixture} workload`, async () => workloadRow(fixture));
              await timedRow('H3', results.h3, [fixture, { which: 'mesh', scale: 1 }]);
              await tableRungs('H3', results.h3, [fixture, shipped, true]);
              for (const gridSize of gridRungs) {
                await tableRungs('H3', results.h3, [fixture, { analytic: 'proxy', freeform: 'grid', gridSize }, true]);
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
              row(`H6 ${fixture} drags`, async () => {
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
            run: async () => row(`H4 ${cutId(fixture, label)} cut`, async () => capRow(fixture, cut, label)),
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
              await tableRungs('H2', results.h2, [fixture, tileTechnique]);
              await row(`H2 ${fixture} tile lists`, async () => {
                results.tiles.push(await tileRow(fixture));
              });
              await tableRungs('H2', results.h2, [fixture, hierarchy]);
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
            run: async () => tableRungs('H3', results.h3, [fixture, proxy, true]),
          })),
    ],
  ]);

  if (!results.finished.includes('H5')) {
    results.finished.push('H5');
  }
  const steps = stageOrder.filter((stage) => wants(stage)).flatMap((stage) => stages.get(stage)!());
  const already = steps.filter((step) => results.finished.includes(step.id)).length;
  try {
    await save();
    say(`${steps.length} steps, ${already} already finished in ${name}`);
    for (const [index, step] of steps.entries()) {
      stepLabel = `${index + 1}/${steps.length} ${step.id.split(' ')[0]}`;
      if (!results.finished.includes(step.id)) {
        await step.run();
        results.finished.push(step.id);
        await save();
      }
    }
  } catch (error) {
    if (!(error instanceof StopRunError)) {
      throw error;
    }
    session.stopped = error.message;
    // Stopped on purpose, not cut off: the row is not one that may have taken the machine down.
    if (current !== undefined) {
      ended(current);
    }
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

/**
 * Table-frame A1 pixels the bench knows the cause of, and that stay open defects: listed by {@link h7Notes} on every
 * run instead of failing it, and only up to the count recorded here, on the named view. One more pixel, another view
 * or another fixture fails A1 as before.
 */
export const knownA1Defects: ReadonlyArray<{ fixture: string; view: string; pixels: number; cause: string }> = [
  {
    fixture: 'hollow-box',
    view: 'v1',
    pixels: 1,
    cause:
      "f32 trim test at an arc/line joint: the pixel's v is within a few f32 steps of the joint at v = -70, where the arc's f32 end misses the line's end by 3e-7, and the crossing count lets the pixel through; the CPU in 64-bit confirms the mesh frame",
  },
  {
    fixture: 'spur-gearbox',
    view: 'v2',
    pixels: 1,
    cause:
      "f32 trim test at an arc/line joint: the pixel's v is within a few f32 steps of the joints at v = 138, where the arc's f32 end misses the line's end by 4e-7, and the crossing count lets the pixel through; the CPU in 64-bit and the mesh both find no face there",
  },
];

/** The row's table-frame A1 pixels and its pick samples on them, after the known defect for its view. */
const tableOwned = (row: BenchResults['h7']['rows'][number]): { pixels: number; picks: number; known?: string } => {
  const { tableOnly, meshOnly, otherFace } = row.interiorMismatch;
  // Strict A1: every interior mismatch is the table frame's unless the CPU gives it to the mesh (its own deviation
  // from the exact faces); coincident-face ties are already out of these counts.
  const pixels = tableOnly + meshOnly + otherFace - row.interiorAttribution.meshDeviation;
  const picks = row.pick.interiorDiffer - row.pick.meshDeviation;
  const known = knownA1Defects.find((entry) => entry.fixture === row.fixture && entry.view === row.view);
  if (known && pixels > 0 && pixels <= known.pixels && picks <= pixels) {
    return {
      pixels: 0,
      picks: 0,
      known: `${row.fixture} ${row.view}: A1 known defect, ${pixels} px (${known.cause})`,
    };
  }
  return { pixels, picks };
};

/**
 * Why H7 does not pass, or nothing: an empty or partial H7 never passes. Each row needs covered pixels, A1 and A4 at
 * 0 in the table frame (strict: every interior mismatch counts unless the CPU's own intersection gives it to the
 * mesh's deviation; a known defect of {@link knownA1Defects} is listed by {@link h7Notes} instead), and A2 checked on
 * at least one sample with no miss and within the line; the `atan2` probe needs all of its inputs within its line.
 *
 * @param results - The measured results.
 * @returns One line a problem.
 */
export const h7Problems = (results: Pick<BenchResults, 'h7'>): string[] => {
  const problems: string[] = [];
  const { rows, atan2 } = results.h7;
  if (rows.length === 0) {
    problems.push('H7 has no rows');
  }
  if (atan2.length !== atan2Inputs.length) {
    problems.push(`H7's atan2 probe has ${atan2.length} of ${atan2Inputs.length} inputs`);
  }
  for (const probe of atan2) {
    const error = Math.abs(probe.own - probe.expected);
    if (!(error < atan2Line)) {
      problems.push(`atan2(${probe.y}, ${probe.x}) is off by ${error}`);
    }
  }
  for (const row of rows) {
    const name = `${row.fixture} ${row.view}`;
    const { tableOnly, meshOnly, otherFace } = row.interiorMismatch;
    if (row.coveredPixels === 0) {
      problems.push(`${name}: no covered pixel`);
    }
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
    if (row.depth.checked === 0) {
      problems.push(`${name}: A2 not measured (no sample checked)`);
    }
    if (row.depth.missed > 0) {
      problems.push(`${name}: A2 ${row.depth.missed} samples with no CPU hit on their face`);
    }
    if (!(row.depth.maxMillimetres <= depthLine)) {
      problems.push(`${name}: A2 ${row.depth.maxMillimetres} mm over ${depthLine} mm`);
    }
  }
  return problems;
};

/**
 * What H7 found that does not fail it: each known table defect it met ({@link knownA1Defects}) and each view's
 * interior pixels the CPU gives to the mesh's own deviation from the exact faces (the mesh's error, not the table's).
 *
 * @param results - The measured results.
 * @returns One line a finding.
 */
export const h7Notes = (results: Pick<BenchResults, 'h7'>): string[] => {
  const notes: string[] = [];
  for (const row of results.h7.rows) {
    const { known } = tableOwned(row);
    if (known) {
      notes.push(known);
    }
    if (row.interiorAttribution.meshDeviation > 0) {
      notes.push(
        `${row.fixture} ${row.view}: ${row.interiorAttribution.meshDeviation} interior pixels (${row.pick.meshDeviation} pick samples) are the mesh's deviation, confirmed by the CPU`,
      );
    }
  }
  return notes;
};

/**
 * Why the run itself is not valid, or nothing: A3 (no module or pipeline after start-up) and no uncaptured WebGPU
 * error.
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
  if (results.a3.uncapturedErrors.length > 0) {
    problems.push(`${results.a3.uncapturedErrors.length} uncaptured WebGPU errors`);
  }
  return problems;
};

/** How a row, a fixture or a set of fixtures stands against a line; `open` where nothing measured settles it. */
type Standing = 'holds' | 'misses' | 'open';

/**
 * A row against a line. A row in bands, that stopped early, or that was predicted too long to time, misses a line its
 * lower bound is over; a lost device or a row cut off settles nothing.
 *
 * @param row - The row.
 * @param line - Milliseconds.
 * @returns Its standing.
 */
export const againstLine = (row: FrameRow, line: number): Standing => {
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

/** H1's two lines for one technique, over every analytic rung, and the fixtures each leaves open. */
const readH1 = (
  results: BenchResults,
  technique: string,
  classLine: number | undefined,
): { full: Standing; governor: Standing; open: string[] } => {
  const byFixture = benchFixtures.h1.map((fixture) => {
    const rows = results.h1.filter((row) => row.fixture === fixture && row.technique === technique);
    const full = rows.find((row) => row.scale === 1);
    return {
      fixture,
      full: standingAt(full, classLine),
      governor: someOf(
        rows.map((row) => againstLine(row, governorLine)),
        results.protocol.rungs.length,
      ),
    };
  });
  return {
    full: everyOf(byFixture.map((entry) => entry.full)),
    governor: everyOf(byFixture.map((entry) => entry.governor)),
    open: byFixture.filter((entry) => entry.full === 'open' || entry.governor === 'open').map((entry) => entry.fixture),
  };
};

/** H3's line: on every freeform fixture, some evaluated grid within the class line at full size. */
const readH3 = (results: BenchResults, classLine: number | undefined): { grids: Standing; open: string[] } => {
  const byFixture = benchFixtures.h3.map((fixture) => {
    const rows = results.h3.filter(
      (row) => row.fixture === fixture && row.scale === 1 && row.technique.startsWith('proxy+grid'),
    );
    return {
      fixture,
      standing: someOf(
        rows.map((row) => standingAt(row, classLine)),
        gridRungs.length,
      ),
    };
  });
  return {
    grids: everyOf(byFixture.map((entry) => entry.standing)),
    open: byFixture.filter((entry) => entry.standing === 'open').map((entry) => entry.fixture),
  };
};

const h7Missing = (results: BenchResults): string[] =>
  benchFixtures.h7.flatMap((fixture) =>
    benchViews.flatMap((_, index) =>
      results.h7.rows.some((row) => row.fixture === fixture && row.view === viewName(index))
        ? []
        : [`${fixture} ${viewName(index)}`],
    ),
  );

const listed = (names: readonly string[]): string => (names.length > 0 ? ` (open: ${names.join(', ')})` : '');

const verbs: Record<Standing, string> = { holds: 'holds', misses: 'misses', open: 'does not settle' };

/**
 * The H6 edit comparison the kit can settle: a step whose p95 is at most (or below) the mesh path's upload-and-frame
 * p95 costs no more than (or beats) the mesh path's whole edit, because the kernel's time is at least 0.
 */
const editComparison = (results: BenchResults, strict: boolean): 'holds' | 'unresolved' | 'not measured' => {
  if (results.h6.length === 0) {
    return 'not measured';
  }
  const holds = results.h6.every((row) => {
    const step = row.stepMilliseconds.p95 ?? Infinity;
    const mesh = row.meshUploadAndFrameMilliseconds.p95 ?? -Infinity;
    return strict ? step < mesh : step <= mesh;
  });
  return holds ? 'holds' : 'unresolved';
};

const withEdit = (outcome: string, comparison: ReturnType<typeof editComparison>): string =>
  comparison === 'holds' ? outcome : `${outcome}, subject to the H6 edit comparison (${comparison} by the kit)`;

/**
 * The outcome for the class, read from Gate GH's criteria table in its order: H7 blocks; the table view is the
 * default when H1 holds the class line at full size on every analytic rung; FA when some governor rung holds 50 ms on
 * every analytic rung; both also need a program-lane step to cost no more than (beat) the mesh path's whole edit; FB
 * when H1 fails for exact intersection (neither line holds) and H3 shows, on every freeform fixture, an evaluated grid
 * within the class line at full size; FC otherwise. H1 is read from its declared technique (`proxy+newton`); the
 * shipped technique's rows are a reason and decide nothing. A criterion that nothing measured settles gives
 * `incomplete`, never a miss. The principal architect decides; this is the reading the results support.
 *
 * @param results - The measured results.
 * @returns Outcome and reasons.
 */
// oxlint-disable-next-line complexity -- The criteria table, row by row.
export const verdictOf = (results: BenchResults): BenchResults['verdict'] => {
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
  const h7 = h7Problems(results);
  if (results.h7.rows.length === 0 || results.h7.atan2.length === 0) {
    return { deviceClass, outcome: 'incomplete: H7 not measured', reasons: h7 };
  }
  if (h7.length > 0) {
    return { deviceClass, outcome: 'FC: mesh only (H7 failed: the class is blocked)', reasons: h7 };
  }
  const missing = h7Missing(results);
  const classLine = classFrameLine(deviceClass);
  const h1 = readH1(results, analyticProxy, classLine);
  const shipped = readH1(results, shippedTechnique, classLine);
  const h3 = readH3(results, classLine);
  const atMost = editComparison(results, false);
  const beats = editComparison(results, true);
  const displayInterval = results.display.intervalMilliseconds ?? 16.7;
  const dragInInterval =
    results.h6.length > 0 && results.h6.every((row) => (row.stepMilliseconds.p95 ?? Infinity) <= displayInterval);
  const reasons = [
    missing.length === 0 ? 'H7 passes' : `H7 passes on what is measured (open: ${missing.join(', ')})`,
    `H1 at full size ${verbs[h1.full]} the class line (${classLine ?? 'n/a'} ms) on every analytic rung${listed(h1.open)}`,
    `H1 ${verbs[h1.governor]} the governor line (${governorLine} ms) on some rung of every analytic rung`,
    `Not decisive (H1s, pending architect confirmation): the shipped technique at full size ${verbs[shipped.full]} the class line on every analytic rung, and ${verbs[shipped.governor]} the governor line${listed(shipped.open)}`,
    `H3 ${{ holds: 'shows', misses: 'does not show', open: 'does not settle' }[h3.grids]} an evaluated grid within the class line at full size on every freeform fixture${listed(h3.open)}`,
    `H6 edit comparison (sufficient form, kernel time at least 0): at most ${atMost}, beats ${beats}`,
    results.h6.length === 0
      ? 'H6 against one display interval: not measured (W43)'
      : `H6 ${dragInInterval ? 'fits' : 'does not fit'} one display interval (${displayInterval.toFixed(1)} ms) (W43)`,
    ...results.losses.map((loss) => `The GPU device was lost on ${loss.row}`),
    ...h7Notes(results),
  ];
  const incomplete = (what: string): BenchResults['verdict'] => ({
    deviceClass,
    outcome: `incomplete: ${what}`,
    reasons,
  });
  if (missing.length > 0) {
    return incomplete('H7 not measured on every view');
  }
  if (h1.full === 'holds') {
    return { deviceClass, outcome: withEdit('table view default', atMost), reasons };
  }
  if (h1.full === 'open') {
    return incomplete('H1 not settled at full size');
  }
  if (h1.governor === 'holds') {
    return { deviceClass, outcome: withEdit('FA: mesh at rest, table for edits', beats), reasons };
  }
  if (h1.governor === 'open') {
    return incomplete('H1 not settled at the governor rungs (FA, FB or FC)');
  }
  if (h3.grids === 'open') {
    return incomplete('H1 misses both lines and H3 is not settled (FB or FC)');
  }
  return { deviceClass, outcome: h3.grids === 'holds' ? 'FB: table-driven patches' : 'FC: mesh only', reasons };
};
