/**
 * Hardware bench kit (W20): Gate GH's protocol. Declares the pass lines of the GH criteria table in the results before
 * any measurement, runs H1 to H7 from the stored tables and GLBs, and returns one results file with the adapter's
 * description and limits and no project data (fixture names, counts and times only; no geometry, no table bytes).
 *
 * Measurement protocol (charter, Gate GH): 2,560 x 1,440 on desktop classes and the device's own size elsewhere; GPU
 * timestamp queries where the adapter offers them and submit-to-`onSubmittedWorkDone` otherwise; 200 frames after
 * warm-up; the mesh baseline is the same build's GLB drawn by the same host in the same page. The `dry-run` profile
 * runs every row with a few frames at small sizes: on a software adapter it proves the kit, never a frame time.
 */

// oxlint-disable no-await-in-loop -- Rows run one after another on one device: a row's frames must not overlap.
// oxlint-disable no-bitwise -- Ids are bit fields shared with the WGSL.

import { z } from 'zod';
import { createBenchHost, gridRungs, pixelRay } from '#bench/brep-gh/brep-gh-host.browser.test.js';
import type {
  BenchHost,
  BenchView,
  FrameTiming,
  Readback,
  SectionPiece,
  TableTechnique,
} from '#bench/brep-gh/brep-gh-host.browser.test.js';
import { meshBaselineOf } from '#bench/brep-gh/brep-gh-glb.browser.test.js';
import {
  evaluateProgram,
  exactDistance,
  layoutAgreement,
  relocateOutputs,
} from '#bench/brep-gh/brep-gh-cpu.browser.test.js';
import type { ParametricArtifact } from '#bench/brep-gh/brep-gh-cpu.browser.test.js';
import type { DecodedTable, PackedTable } from '#bench/brep-gh/brep-gh-table.browser.test.js';

/** The device classes of Gate GH. */
export const deviceClasses = ['HC1', 'HC2', 'HC3', 'HC4', 'HC5'] as const;

/** A device class of Gate GH. */
export type DeviceClass = (typeof deviceClasses)[number];

/** The bench's profiles: the operator's `hardware` session, or a `dry-run` that proves the kit. */
export type BenchProfileName = 'hardware' | 'dry-run';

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

/** What the operator chose. */
export type BenchOptions = {
  profile: BenchProfileName;
  deviceClass: DeviceClass | 'unspecified';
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
  frames: z.number().int(),
  timing: z.enum(['timestamp-query', 'submitted-work-done']),
  milliseconds: statsSchema,
  submittedMilliseconds: statsSchema,
});

/** One frame-time row. */
export type FrameRow = z.infer<typeof frameRowSchema>;

const lineSchema = z.object({
  measurement: z.string(),
  line: z.string(),
  value: z.number().optional(),
  source: z.enum(['charter', 'reasoned']),
  decision: z.string(),
});

const correctnessSchema = z.object({
  fixture: z.string(),
  view: z.string(),
  coveredPixels: z.number().int(),
  interiorMismatch: z.object({
    tableOnly: z.number().int(),
    meshOnly: z.number().int(),
    otherFace: z.number().int(),
  }),
  edgePixelMismatch: z.number().int(),
  pick: z.object({
    samples: z.number().int(),
    interior: z.number().int(),
    interiorDiffer: z.number().int(),
  }),
  depth: z.object({
    checked: z.number().int(),
    skippedFreeform: z.number().int(),
    maxMillimetres: z.number(),
  }),
});

/** The results file's schema, version 1. */
export const benchResultsSchema = z.object({
  schema: z.literal('tau.brep-gh-bench'),
  version: z.literal(1),
  createdAt: z.string(),
  finishedAt: z.string().optional(),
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
  }),
  /** Declared before the first measurement; `declaredAt` precedes every row's time. */
  lines: z.object({ declaredAt: z.string(), entries: z.array(lineSchema) }),
  h1: z.array(frameRowSchema),
  h2: z.array(frameRowSchema),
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
    storageBuffersInFragment: z.boolean(),
  }),
  h6: z.array(
    z.object({
      fixture: z.string(),
      slot: z.string(),
      steps: z.number().int(),
      guardFailures: z.number().int(),
      layoutWordError: z.number(),
      movedSegments: z.number().int(),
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
const classFrameLine = (deviceClass: DeviceClass | 'unspecified'): number | undefined => {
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

/** The lines, as the GH criteria table states them, declared before any measurement. */
const declareLines = (deviceClass: DeviceClass | 'unspecified'): BenchResults['lines']['entries'] => {
  const frameLine = classFrameLine(deviceClass);
  return [
    {
      measurement: 'H1',
      line: `p95 of the table frame at most ${frameLine ?? 'n/a (HC5 or no class)'} ms on every analytic rung`,
      value: frameLine,
      source: 'charter',
      decision: 'The default view for the class (D24, W44): table view first when H7 passes and this holds',
    },
    {
      measurement: 'H1',
      line: 'some governor rung keeps p95 at or under 50 ms',
      value: governorLine,
      source: 'charter',
      decision: 'FA: mesh at rest, table for edits, when the line above fails',
    },
    {
      measurement: 'H2',
      line: 'hierarchy p95 below the proxy p95 on the same fixture and rung',
      source: 'reasoned',
      decision: 'The analytic technique for each backend (D22)',
    },
    {
      measurement: 'H3',
      line: `grid p95 within the class line (${frameLine ?? 'n/a'} ms) where Newton's is not`,
      value: frameLine,
      source: 'charter',
      decision: 'The freeform technique at rest and while interacting (D22, W41); FB when H1 fails and this holds',
    },
    {
      measurement: 'H4',
      line: `table frame with caps p95 at most ${frameLine ?? 'n/a'} ms`,
      value: frameLine,
      source: 'reasoned',
      decision: 'Caps every frame (holds) or only at rest (fails) (W42)',
    },
    {
      measurement: 'H5',
      line: 'cold creation of the fixed pipelines at most 250 ms; storage buffers bind in the fragment stage',
      value: 250,
      source: 'reasoned',
      decision: 'Whether warm-up may precede the first frame; storage buffers or data textures (W40)',
    },
    {
      measurement: 'H6',
      line: 'p95 of evaluation + upload + frame at most one display interval',
      source: 'charter',
      decision: 'One sample a display frame during a drag (holds) or throttled (fails) (W43)',
    },
    {
      measurement: 'H7',
      line: `A1 interior mismatches 0; A2 depth at most ${depthLine} mm; A4 interior pick samples that differ 0`,
      value: 0,
      source: 'charter',
      decision: 'Blocks the class on a correctness failure, whatever the speed',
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

type Loaded = { packed: PackedTable; bounds: number[] };

/** Interior pixels: no id change within one pixel in either render (S6). */
const nearEdgeMask = (a: Readback, b: Readback): Uint8Array<ArrayBuffer> => {
  const { width, height } = a;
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
          if (a.id[other] !== a.id[index] || b.id[other] !== b.id[index]) {
            near[index] = 1;
            break;
          }
        }
      }
    }
  }
  return near;
};

const faceOfId = (table: DecodedTable, id: number): DecodedTable['parts'][number]['faces'][number] | undefined =>
  table.parts[(id - 1) >>> 16]?.faces[(id - 1) & 0xff_ff];

/** A1, A2 and A4 of one view: the table frame against the mesh frame, and the table's depth against the CPU. */
const compareViews = (
  { table, mesh }: { table: Readback; mesh: Readback },
  decoded: DecodedTable,
  view: BenchView,
): Omit<BenchResults['h7']['rows'][number], 'fixture' | 'view'> => {
  const near = nearEdgeMask(table, mesh);
  let covered = 0;
  let tableOnly = 0;
  let meshOnly = 0;
  let otherFace = 0;
  let edgePixelMismatch = 0;
  for (let index = 0; index < table.id.length; index += 1) {
    const a = table.id[index]!;
    const b = mesh.id[index]!;
    if (a === 0 && b === 0) {
      continue;
    }
    covered += 1;
    if (a === b) {
      continue;
    }
    if (near[index] === 1) {
      edgePixelMismatch += 1;
    } else if (a !== 0 && b !== 0) {
      otherFace += 1;
    } else if (a === 0) {
      meshOnly += 1;
    } else {
      tableOnly += 1;
    }
  }
  // A4: a pick on a 4-pixel grid, as the viewer makes it: one pixel of the id target.
  const pick = { samples: 0, interior: 0, interiorDiffer: 0 };
  for (let y = 2; y < table.height; y += 4) {
    for (let x = 2; x < table.width; x += 4) {
      const index = y * table.width + x;
      pick.samples += 1;
      if ((table.id[index] === 0 && mesh.id[index] === 0) || near[index] === 1) {
        continue;
      }
      pick.interior += 1;
      if (table.id[index] !== mesh.id[index]) {
        pick.interiorDiffer += 1;
      }
    }
  }
  // A2: up to 512 interior table pixels on an even stride, against the CPU intersection of the named face.
  const depth = { checked: 0, skippedFreeform: 0, maxMillimetres: 0 };
  const stride = Math.max(1, Math.floor(table.id.length / 4096));
  for (let index = 0; index < table.id.length && depth.checked + depth.skippedFreeform < 512; index += stride) {
    const id = table.id[index]!;
    if (id === 0 || (id & 0x80_00_00_00) !== 0 || near[index] === 1) {
      continue;
    }
    const face = faceOfId(decoded, id);
    if (!face) {
      continue;
    }
    const ray = pixelRay(view, index % table.width, Math.floor(index / table.width));
    const exact = exactDistance(face, ray, table.distance[index]!);
    if (exact === undefined) {
      depth.skippedFreeform += 1;
      continue;
    }
    depth.checked += 1;
    depth.maxMillimetres = Math.max(depth.maxMillimetres, Math.abs(exact - table.distance[index]!));
  }
  return {
    coveredPixels: covered,
    interiorMismatch: { tableOnly, meshOnly, otherFace },
    edgePixelMismatch,
    pick,
    depth,
  };
};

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

/**
 * Run Gate GH's measurements and return the results file.
 *
 * @param options - Profile, class, fixtures and progress.
 * @returns The results.
 */
// oxlint-disable-next-line max-lines-per-function, max-statements, complexity -- The protocol, H1 to H7 in order.
export const runBrepGhBench = async (options: BenchOptions): Promise<BenchResults> => {
  const createdAt = new Date().toISOString();
  const say = options.onProgress ?? ((): void => undefined);
  const dry = options.profile === 'dry-run';
  const size = sizeOfClass(options);
  const correctnessSize = { width: 1024, height: 768 };
  const warmupFrames = dry ? 1 : 20;
  const frames = dry ? 2 : 200;
  const wants = (measurement: string): boolean => !options.only || options.only.includes(measurement);
  const usesFixture = (id: string): boolean => !options.fixtures || options.fixtures.includes(id);
  const lines = {
    declaredAt: new Date().toISOString(),
    entries: declareLines(options.deviceClass),
  };

  const host: BenchHost = await createBenchHost();
  const { startup } = host;
  const softwareAdapter = /swiftshader|lavapipe|llvmpipe|warp|software/iu.test(
    `${startup.adapter.vendor} ${startup.adapter.architecture} ${startup.adapter.description}`,
  );
  const timing = startup.timestampQuery ? 'timestamp-query' : 'submitted-work-done';
  const results: BenchResults = {
    schema: 'tau.brep-gh-bench',
    version: 1,
    createdAt,
    profile: options.profile,
    deviceClass: options.deviceClass,
    userAgent: options.userAgent,
    softwareAdapter,
    adapter: startup.adapter,
    features: startup.features,
    limits: startup.limits,
    timestampQuery: startup.timestampQuery,
    display: { intervalMilliseconds: options.displayIntervalMilliseconds },
    protocol: {
      size,
      correctnessSize,
      warmupFrames,
      frames,
      rungs: dry ? [1, 0.5] : [...governorRungs],
      timing,
    },
    lines,
    h1: [],
    h2: [],
    h3: [],
    h4: [],
    h5: {
      modules: startup.modules,
      pipelines: startup.pipelines,
      coldMilliseconds: startup.coldMilliseconds,
      cachedMilliseconds: startup.cachedMilliseconds,
      compilationMessages: startup.compilationMessages,
      storageBuffersInFragment: (startup.limits['maxStorageBuffersPerShaderStage'] ?? 0) >= 3,
    },
    h6: [],
    h7: { rows: [], atan2: [] },
    a3: {
      modulesAfterWarmup: 0,
      pipelinesAfterWarmup: 0,
      uncapturedErrors: [],
    },
    verdict: {
      deviceClass: options.deviceClass,
      outcome: 'pending',
      reasons: [],
    },
    skipped: [],
  };
  const creationCount = (): { modules: number; pipelines: number } => {
    const counts = host.counts();
    return {
      modules: counts['createShaderModule'] ?? 0,
      pipelines:
        (counts['createRenderPipeline'] ?? 0) +
        (counts['createRenderPipelineAsync'] ?? 0) +
        (counts['createComputePipeline'] ?? 0) +
        (counts['createComputePipelineAsync'] ?? 0),
    };
  };
  const afterWarmup = creationCount();

  let loadedTable: { id: string; loaded: Loaded } | undefined;
  let loadedMesh: string | undefined;
  const loadTable = async (id: string): Promise<Loaded> => {
    if (loadedTable?.id === id) {
      return loadedTable.loaded;
    }
    const { packed } = await host.loadTable(await options.source.table(id));
    const loaded = { packed, bounds: packed.info.bounds };
    loadedTable = { id, loaded };
    return loaded;
  };
  const loadMesh = async (id: string): Promise<void> => {
    if (loadedMesh === id) {
      return;
    }
    await host.loadMesh(meshBaselineOf(await options.source.glb(id)));
    loadedMesh = id;
  };

  type RowOptions = {
    technique?: TableTechnique;
    scale: number;
    caps?: boolean;
  };
  const frameRow = async (
    fixture: string,
    which: 'table' | 'mesh',
    { technique, scale, caps = false }: RowOptions,
  ): Promise<FrameRow> => {
    const { bounds } = await loadTable(fixture);
    const view: BenchView = {
      ...benchViews[0],
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
      bounds,
    };
    const samples: FrameTiming[] = [];
    for (let frame = 0; frame < warmupFrames + frames; frame += 1) {
      const timed = await host.frame(which, view, { technique, caps });
      if (frame >= warmupFrames) {
        samples.push(timed);
      }
    }
    const gpu = samples.map((sample) => sample.gpuMilliseconds).filter((value) => value !== undefined);
    const submitted = samples.map((sample) => sample.submittedMilliseconds);
    const techniqueName =
      which === 'mesh'
        ? 'mesh'
        : `${technique?.analytic ?? 'proxy'}+${technique?.freeform === 'grid' ? `grid${technique.gridSize ?? 16}` : 'newton'}`;
    const row: FrameRow = {
      fixture,
      view: viewName(0),
      technique: caps ? `${techniqueName}+caps` : techniqueName,
      scale,
      size: { width: view.width, height: view.height },
      frames,
      timing: gpu.length === samples.length && gpu.length > 0 ? 'timestamp-query' : 'submitted-work-done',
      milliseconds: statsOf(gpu.length === samples.length && gpu.length > 0 ? gpu : submitted),
      submittedMilliseconds: statsOf(submitted),
    };
    say(`${row.fixture} ${row.technique} x${scale}: p95 ${row.milliseconds.p95?.toFixed(2)} ms`);
    return row;
  };

  /** Rungs to measure: a dry run takes two; hardware descends until the table frame meets the governor line. */
  const tableRungs = async (fixture: string, technique: TableTechnique, into: FrameRow[]): Promise<void> => {
    if (dry) {
      for (const scale of [1, 0.5]) {
        into.push(await frameRow(fixture, 'table', { technique, scale }));
      }
      return;
    }
    const classLine = classFrameLine(options.deviceClass) ?? governorLine;
    for (const scale of governorRungs) {
      const row = await frameRow(fixture, 'table', { technique, scale });
      into.push(row);
      const p95 = row.milliseconds.p95 ?? Infinity;
      if ((scale === 1 && p95 <= classLine) || p95 <= governorLine) {
        break;
      }
    }
  };

  const proxy: TableTechnique = { analytic: 'proxy', freeform: 'newton' };
  if (wants('H1') || wants('H2')) {
    for (const fixture of benchFixtures.h1.filter((id) => usesFixture(id))) {
      await loadMesh(fixture);
      if (wants('H1')) {
        results.h1.push(await frameRow(fixture, 'mesh', { scale: 1 }));
        await tableRungs(fixture, proxy, results.h1);
      }
      if (wants('H2')) {
        await tableRungs(fixture, { analytic: 'hierarchy', freeform: 'newton' }, results.h2);
      }
    }
  }

  if (wants('H3')) {
    for (const fixture of benchFixtures.h3.filter((id) => usesFixture(id))) {
      await loadMesh(fixture);
      results.h3.push(await frameRow(fixture, 'mesh', { scale: 1 }));
      for (const scale of dry ? [1, 0.5] : governorRungs) {
        results.h3.push(await frameRow(fixture, 'table', { technique: proxy, scale }));
        for (const gridSize of gridRungs) {
          results.h3.push(
            await frameRow(fixture, 'table', {
              technique: { analytic: 'proxy', freeform: 'grid', gridSize },
              scale,
            }),
          );
        }
      }
    }
  }

  if (wants('H4')) {
    for (const { fixture, cut, label } of benchFixtures.h4.filter((entry) => usesFixture(entry.fixture))) {
      const { bounds } = await loadTable(fixture);
      await loadMesh(fixture);
      host.setSection([]);
      const plain = await frameRow(fixture, 'table', {
        technique: proxy,
        scale: 1,
      });
      host.setSection(cutPieces(cut, bounds));
      const withCaps = await frameRow(fixture, 'table', {
        technique: proxy,
        scale: 1,
        caps: true,
      });
      const meshWithCaps = await frameRow(fixture, 'mesh', {
        scale: 1,
        caps: true,
      });
      // Cap agreement at the correctness size (S7's A6 method, counted without its zoom rule).
      const view: BenchView = { ...benchViews[0], ...correctnessSize, bounds };
      await host.frame('table', view, { caps: true });
      const tableCaps = await host.readback(view);
      await host.frame('mesh', view, { caps: true });
      const meshCaps = await host.readback(view);
      const capPixels = { table: 0, mesh: 0, differ: 0 };
      for (let index = 0; index < tableCaps.id.length; index += 1) {
        const inTable = (tableCaps.id[index]! & 0x80_00_00_00) !== 0;
        const inMesh = (meshCaps.id[index]! & 0x80_00_00_00) !== 0;
        capPixels.table += inTable ? 1 : 0;
        capPixels.mesh += inMesh ? 1 : 0;
        capPixels.differ += inTable === inMesh ? 0 : 1;
      }
      host.setSection([]);
      results.h4.push({
        fixture,
        cut: label,
        plain,
        withCaps,
        meshWithCaps,
        capPixels,
      });
    }
  }

  if (wants('H6')) {
    for (const fixture of benchFixtures.h6.filter((id) => usesFixture(id))) {
      const artifact = await options.source.artifact(fixture);
      const { packed, bounds } = await loadTable(fixture);
      await loadMesh(fixture);
      const registers = new Float64Array(artifact.program.ins.length);
      const baseSlots = artifact.slots.map((slot) => slot.base);
      // The artifact addresses S6's word block; this block keeps S6's sections in place before the hierarchy, but its
      // tables come from the fork's extractor, which may start a loop at another edge. Relocate the segments, then
      // check that the program at its base point reproduces the loaded words, so a drag writes into the right words.
      const base = evaluateProgram(artifact, baseSlots, registers);
      const relocated = relocateOutputs(artifact, packed.words, base.words);
      if (!relocated) {
        results.skipped.push({
          measurement: 'H6',
          fixture,
          reason: 'a segment the artifact writes has no match in this block',
        });
        continue;
      }
      const { outputs, movedSegments } = relocated;
      const { maxError: layoutWordError, boundsContain } = layoutAgreement(outputs, packed.words, base.words);
      if (outputs.some((output) => output.word >= packed.info.words || packed.isFloat[output.word] !== 1)) {
        results.skipped.push({
          measurement: 'H6',
          fixture,
          reason: 'the artifact addresses words this block does not hold as floats',
        });
        continue;
      }
      if (layoutWordError > 1e-3) {
        results.skipped.push({
          measurement: 'H6',
          fixture,
          reason: `the artifact at its base point differs from the loaded words by ${layoutWordError.toExponential(2)} (relative)`,
        });
        continue;
      }
      const view: BenchView = { ...benchViews[0], ...size, bounds };
      const first = Math.min(...outputs.map((output) => output.word));
      const last = Math.max(...outputs.map((output) => output.word));
      const block = new Float32Array(packed.words.slice(first, last + 1).buffer);
      const meshCost: number[] = [];
      const meshBaseline = meshBaselineOf(await options.source.glb(fixture));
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
          const started = performance.now();
          const result = evaluateProgram(artifact, slots, registers);
          for (const [outputIndex, output] of outputs.entries()) {
            block[output.word - first] = result.words[outputIndex]!;
          }
          const evaluated = performance.now();
          if (!result.guardsHold) {
            // The kernel lane takes this step (I10); the bench records it and draws nothing.
            guardFailures += 1;
            continue;
          }
          upload.push(await host.writeWords(first, new Uint32Array(block.buffer)));
          const timed = await host.frame('table', view);
          evaluate.push(evaluated - started);
          frame.push(timed.gpuMilliseconds ?? timed.submittedMilliseconds);
          step.push(performance.now() - started);
        }
        // Restore the base words for the next slot.
        block.set(new Float32Array(packed.words.slice(first, last + 1).buffer));
        await host.writeWords(first, new Uint32Array(block.buffer));
        for (let index = 0; index < (dry ? 1 : 10); index += 1) {
          const started = performance.now();
          await host.loadMesh(meshBaseline);
          await host.frame('mesh', view);
          meshCost.push(performance.now() - started);
        }
        loadedMesh = fixture;
        results.h6.push({
          fixture,
          slot: slot.name,
          steps,
          guardFailures,
          layoutWordError,
          movedSegments,
          boundsContain,
          evaluateMilliseconds: statsOf(evaluate),
          uploadMilliseconds: statsOf(upload),
          frameMilliseconds: statsOf(frame),
          stepMilliseconds: statsOf(step),
          meshUploadAndFrameMilliseconds: statsOf(meshCost),
        });
        say(`H6 ${fixture} ${slot.name}: step p95 ${statsOf(step).p95?.toFixed(2)} ms`);
      }
      // The block now differs from the stored table only in restored words; reload it before others read it.
      loadedTable = undefined;
    }
  }

  if (wants('H7')) {
    const probe = await host.probeAtan2(atan2Inputs);
    results.h7.atan2 = atan2Inputs.map(([y, x], index) => ({
      y,
      x,
      builtin: probe[index]![0],
      own: probe[index]![1],
      expected: Math.atan2(y, x),
    }));
    for (const fixture of benchFixtures.h7.filter((id) => usesFixture(id))) {
      const { packed, bounds } = await loadTable(fixture);
      await loadMesh(fixture);
      for (const [index, angles] of benchViews.entries()) {
        const view: BenchView = { ...angles, ...correctnessSize, bounds };
        await host.frame('table', view);
        const table = await host.readback(view);
        await host.frame('mesh', view);
        const mesh = await host.readback(view);
        const row = {
          fixture,
          view: viewName(index),
          ...compareViews({ table, mesh }, packed.table, view),
        };
        results.h7.rows.push(row);
        say(
          `H7 ${fixture} ${row.view}: interior ${row.interiorMismatch.tableOnly}/${row.interiorMismatch.meshOnly}/${row.interiorMismatch.otherFace}, pick ${row.pick.interiorDiffer}, depth ${row.depth.maxMillimetres.toExponential(2)} mm`,
        );
      }
    }
  }

  for (const measurement of ['H1', 'H2', 'H3', 'H4', 'H6', 'H7']) {
    if (!wants(measurement)) {
      results.skipped.push({
        measurement,
        reason: 'not selected for this run',
      });
    }
  }
  if (options.fixtures) {
    results.skipped.push({
      measurement: 'all',
      reason: `fixtures limited to ${options.fixtures.join(', ')}`,
    });
  }
  results.skipped.push({
    measurement: 'H7',
    fixture: 'bench-vise',
    reason: 'L10 is not in the committed fixtures (its GLB would take the kit over 10 MB)',
  });
  results.skipped.push({
    measurement: 'H6',
    reason: "the mesh path's whole edit includes a kernel run, which the bench does not run; its GPU part is measured",
  });

  const after = creationCount();
  results.a3 = {
    modulesAfterWarmup: after.modules - afterWarmup.modules,
    pipelinesAfterWarmup: after.pipelines - afterWarmup.pipelines,
    uncapturedErrors: host.errors(),
  };
  results.verdict = verdictOf(results, options.deviceClass);
  results.finishedAt = new Date().toISOString();
  host.destroy();
  return results;
};

/**
 * The outcome for the class, read from the declared lines (charter, Gate GH decision criteria). The principal
 * architect decides; this is the reading the results support.
 *
 * @param results - The measured results.
 * @param deviceClass - The class the run stands for.
 * @returns Outcome and reasons.
 */
export const verdictOf = (results: BenchResults, deviceClass: DeviceClass | 'unspecified'): BenchResults['verdict'] => {
  const reasons: string[] = [];
  if (results.softwareAdapter) {
    return {
      deviceClass,
      outcome: 'none: software adapter (HC5 is ruled by D25: the mesh view)',
      reasons: ['Frame times from a software adapter decide nothing'],
    };
  }
  const correctness = results.h7.rows.every(
    (row) =>
      row.interiorMismatch.tableOnly + row.interiorMismatch.meshOnly + row.interiorMismatch.otherFace === 0 &&
      row.pick.interiorDiffer === 0 &&
      row.depth.maxMillimetres <= depthLine,
  );
  if (!correctness || results.h7.rows.length === 0) {
    reasons.push(results.h7.rows.length === 0 ? 'H7 did not run' : 'H7 failed: the class is blocked');
    return { deviceClass, outcome: 'FC: mesh only', reasons };
  }
  const classLine = classFrameLine(deviceClass);
  const fullRows = results.h1.filter((row) => row.technique !== 'mesh' && row.scale === 1);
  const meetsDefault =
    classLine !== undefined &&
    fullRows.length > 0 &&
    fullRows.every((row) => (row.milliseconds.p95 ?? Infinity) <= classLine);
  const fixtures = new Set(results.h1.filter((row) => row.technique !== 'mesh').map((row) => row.fixture));
  const meetsGovernor =
    fixtures.size > 0 &&
    [...fixtures].every((fixture) =>
      results.h1.some(
        (row) =>
          row.fixture === fixture && row.technique !== 'mesh' && (row.milliseconds.p95 ?? Infinity) <= governorLine,
      ),
    );
  const displayInterval = results.display.intervalMilliseconds ?? 16.7;
  const dragInInterval =
    results.h6.length > 0 && results.h6.every((row) => (row.stepMilliseconds.p95 ?? Infinity) <= displayInterval);
  reasons.push(
    `H1 at full size ${meetsDefault ? 'meets' : 'misses'} the class line (${classLine ?? 'n/a'} ms)`,
    `H1 ${meetsGovernor ? 'meets' : 'misses'} the governor line (${governorLine} ms) on some rung for every fixture`,
    `H6 ${dragInInterval ? 'fits' : 'does not fit'} one display interval (${displayInterval.toFixed(1)} ms)`,
    "H6's comparison with the mesh path's whole edit needs the kernel's time, measured outside this kit",
  );
  if (meetsDefault) {
    return {
      deviceClass,
      outcome: 'table view default (subject to the H6 edit comparison)',
      reasons,
    };
  }
  if (meetsGovernor) {
    return {
      deviceClass,
      outcome: 'FA: mesh at rest, table for edits',
      reasons,
    };
  }
  const gridsWithin =
    classLine !== undefined &&
    results.h3.some((row) => row.technique.includes('grid') && (row.milliseconds.p95 ?? Infinity) <= classLine);
  if (gridsWithin) {
    return { deviceClass, outcome: 'FB: table-driven patches', reasons };
  }
  return { deviceClass, outcome: 'FC: mesh only', reasons };
};
