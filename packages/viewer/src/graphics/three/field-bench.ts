/**
 * The field render bench (WGSL field render performance blueprint, "Hardware Measurement Plan", work package FP-0): it
 * loads each field into Tau's presenter on a WebGPU renderer and drives the scripted scenarios without a person, at
 * each viewport and forced scale, then returns one report in the schema below. Debug-only: the dev route
 * `/__debug/field-bench` downloads it as JSON, and the `verify-browser` rows run a small matrix on SwiftShader.
 *
 * A forced scale draws the canvas at that share of its drawing-buffer size per side (`setPixelRatio`), which stands in
 * for the trace viewport FP-3 will scale. Hover toggles draw one emphasis pass through the presenter's own overlay
 * variant on the toggled frames. Nothing here changes how the viewer draws a field.
 */

// oxlint-disable no-await-in-loop -- The bench draws one frame after another: each waits for the GPU's last.

import {
  AmbientLight,
  DirectionalLight,
  Group,
  MeshBasicMaterial,
  PerspectiveCamera,
  Scene,
  Vector2,
  Vector3,
} from 'three';
import type { Material } from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { fieldLimits } from '@taucad/field-core';
import { z } from 'zod';
import { createFieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import { createFieldFrameClock, hasFieldTimestamps } from '#graphics/three/materials/field-frame-timing.js';
import type { FieldFrameClock, FieldFrameTiming } from '#graphics/three/materials/field-frame-timing.js';
import {
  fieldFrameBudgetMilliseconds,
  fieldFrameBudgetShare,
  fieldTraceScale,
  governFieldFrame,
  initialFieldGovernor,
} from '#graphics/three/materials/field-guards.js';
import { getModelOwnMaterials } from '#graphics/three/materials/model-own-materials.js';
import type { FieldBenchField, FieldBenchSlot } from '#graphics/three/field-bench-fixtures.js';

/**
 * The scripted scenarios of the hardware measurement plan.
 *
 * @public
 */
export const fieldBenchScenarios = ['orbit', 'scrub-global', 'scrub-local', 'playback', 'hover', 'soak'] as const;

/**
 * A scripted scenario: a 120-frame orbit, a 120-frame scrub of a global or a local slot, clock playback, hover toggles,
 * or the playback soak.
 *
 * @public
 */
export type FieldBenchScenario = (typeof fieldBenchScenarios)[number];

/**
 * The forced trace scales of the plan; `free` lets the governor run.
 *
 * @public
 */
export const fieldBenchScales = [1, 0.71, 0.5, 0.35, 0.25, 'free'] as const;

/**
 * The presenter variants the bench compares: `presenter` traces with every ray starting at 0 (the plain march), `cone`
 * runs the cone prepass first (FP-4), for a field that bounds its distance only.
 *
 * @public
 */
export const fieldBenchVariants = ['presenter', 'cone'] as const;

/**
 * A presenter variant of the bench.
 *
 * @public
 */
export type FieldBenchVariant = (typeof fieldBenchVariants)[number];

/**
 * Whether a name is a bench variant, for a matrix read from outside (a page's query).
 *
 * @param name - The name.
 * @returns `true` for `presenter` or `cone`.
 * @public
 */
export const isFieldBenchVariant = (name: string): name is FieldBenchVariant =>
  (fieldBenchVariants as readonly string[]).includes(name);

/** Statistics of a sample; members other than the count are absent for an empty sample. */
const statsSchema = z.object({
  count: z.number().int().nonnegative(),
  median: z.number().optional(),
  p95: z.number().optional(),
  p99: z.number().optional(),
  max: z.number().optional(),
});

const viewportSchema = z.object({
  name: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  ratio: z.number().positive(),
});

const rowSchema = z.object({
  field: z.string(),
  scenario: z.enum(fieldBenchScenarios),
  /** The plain march (`presenter`) or the cone prepass before it (`cone`); FP-5 adds the grid. */
  variant: z.enum(fieldBenchVariants),
  viewport: viewportSchema,
  scale: z.union([z.number().positive(), z.literal('free')]),
  drawingBuffer: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
  frames: z.number().int().nonnegative(),
  timing: z.enum(['timestamp-query', 'submitted-work-done']),
  /** Milliseconds: the passes that marched the field, the whole frame, and each labelled pass. */
  gpu: z.object({ trace: statsSchema, frame: statsSchema, passes: z.record(z.string(), statsSchema) }),
  /** Milliseconds between presented frames, from the frame callback's timestamps. */
  intervals: z.object({
    all: statsSchema,
    overOneAndHalf: z.number().int().nonnegative(),
    longest: z.number().optional(),
    first: z.number().optional(),
  }),
  governor: z.object({
    scalePerFrame: z.array(z.number()),
    exhaustedFrames: z.number().int().nonnegative(),
    resourceLimit: z.boolean(),
  }),
  /** Absent until FP-3's banded settle exists. */
  settleMilliseconds: z.number().optional(),
  marchesPerFrame: statsSchema,
  allocations: z.object({
    texturesCreated: z.number().int().nonnegative(),
    textureBytes: z.number().int().nonnegative(),
    canvasReconfigurations: z.number().int().nonnegative(),
  }),
  soak: z
    .array(z.object({ minute: z.number(), traceMilliseconds: z.number().optional(), scale: z.number() }))
    .optional(),
});

const pipelineSchema = z.object({
  field: z.string(),
  variant: z.enum(fieldBenchVariants),
  containingModule: z.number().int().nonnegative(),
  firstLoadMilliseconds: z.number(),
  warmMilliseconds: z.number(),
});

/**
 * The report's schema, version 1. One row per field, scenario, viewport and scale.
 *
 * @public
 */
export const fieldBenchReportSchema = z.object({
  schema: z.literal('tau.field-bench'),
  version: z.literal(1),
  createdAt: z.string(),
  userAgent: z.string(),
  adapter: z.object({ vendor: z.string(), architecture: z.string(), description: z.string() }),
  timestampQuery: z.boolean(),
  display: z.object({
    width: z.number(),
    height: z.number(),
    ratio: z.number(),
    intervalMilliseconds: z.number().optional(),
  }),
  budget: z.object({ share: z.number(), traceMilliseconds: z.number().optional(), governorMilliseconds: z.number() }),
  stepCap: z.number().int().positive(),
  pipelines: z.array(pipelineSchema),
  rows: z.array(rowSchema),
  /** A scenario a field cannot run, or a variant it cannot run (then `scenario` is absent). */
  skipped: z.array(
    z.object({
      field: z.string(),
      variant: z.enum(fieldBenchVariants),
      scenario: z.enum(fieldBenchScenarios).optional(),
      reason: z.string(),
    }),
  ),
});

/**
 * The bench report.
 *
 * @public
 */
export type FieldBenchReport = z.infer<typeof fieldBenchReportSchema>;

/**
 * One row of the report.
 *
 * @public
 */
export type FieldBenchRow = z.infer<typeof rowSchema>;

/**
 * A viewport of the matrix: CSS size and device pixel ratio.
 *
 * @public
 */
export type FieldBenchViewport = z.infer<typeof viewportSchema>;

/**
 * Statistics of one sample.
 *
 * @public
 */
export type FieldBenchStats = z.infer<typeof statsSchema>;

/**
 * The matrix to run. Counts and durations default to the hardware plan's.
 *
 * @public
 */
export type FieldBenchOptions = Readonly<{
  canvas: HTMLCanvasElement;
  fields: readonly FieldBenchField[];
  viewports?: readonly FieldBenchViewport[];
  scales?: ReadonlyArray<(typeof fieldBenchScales)[number]>;
  scenarios?: readonly FieldBenchScenario[];
  /** The presenter variants, each run over the whole matrix (both by default). */
  variants?: readonly FieldBenchVariant[];
  /** Frames of an orbit and of each scrub (120). */
  dragFrames?: number;
  /** Hover toggles (100). */
  hoverToggles?: number;
  /** Milliseconds of clock playback (10 s). */
  playbackMilliseconds?: number;
  /** Milliseconds of the playback soak (5 min). */
  soakMilliseconds?: number;
  /** Called after each row, for a progress line. */
  onRow?: (row: FieldBenchRow, done: number, total: number) => void;
  /** Stops the run after the current row. */
  signal?: AbortSignal;
}>;

/**
 * The plan's three viewports for this display: 1,280 x 720 at ratio 1, the display's own size at its ratio (capped
 * at 2), and 3,840 x 2,160 where the display is that large.
 *
 * @param display - The display's CSS size and device pixel ratio.
 * @returns The viewports.
 * @public
 */
export const planFieldBenchViewports = (
  display: Readonly<{ width: number; height: number; ratio: number }>,
): FieldBenchViewport[] => {
  const viewports: FieldBenchViewport[] = [
    { name: '1280x720@1', width: 1280, height: 720, ratio: 1 },
    {
      name: 'device',
      width: Math.max(1, Math.round(display.width)),
      height: Math.max(1, Math.round(display.height)),
      ratio: Math.min(display.ratio, 2),
    },
  ];
  if (display.width * display.ratio >= 3840 && display.height * display.ratio >= 2160) {
    viewports.push({ name: '3840x2160@1', width: 3840, height: 2160, ratio: 1 });
  }
  return viewports;
};

/**
 * Median, 95th and 99th percentile and maximum of a sample, nearest rank.
 *
 * @param values - The sample; values that are not finite are left out.
 * @returns Its statistics; only the count for an empty sample.
 * @public
 */
export const summarizeFieldBench = (values: readonly number[]): FieldBenchStats => {
  const sorted = values.filter((value) => Number.isFinite(value)).toSorted((a, b) => a - b);
  if (sorted.length === 0) {
    return { count: 0 };
  }
  const rank = (share: number): number => sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)]!;
  return { count: sorted.length, median: rank(0.5), p95: rank(0.95), p99: rank(0.99), max: sorted.at(-1)! };
};

/** A native WebGPU handle; Three's declarations omit the native types. */
type GpuHandle = Readonly<Record<string, unknown>>;
type PipelineDescriptor = { vertex?: { module?: GpuHandle }; fragment?: { module?: GpuHandle } };
type TextureDescriptor = {
  size: number[] | { width: number; height?: number; depthOrArrayLayers?: number };
  format: string;
};
/** The device calls the bench counts. */
type LedgerDevice = {
  createShaderModule: (descriptor: { code: string }) => GpuHandle;
  createRenderPipeline: (descriptor: PipelineDescriptor) => unknown;
  createRenderPipelineAsync: (descriptor: PipelineDescriptor) => Promise<unknown>;
  createTexture: (descriptor: TextureDescriptor) => unknown;
  adapterInfo?: Partial<Record<'vendor' | 'architecture' | 'description', string>>;
};
type CanvasContext = { configure: (options: unknown) => void };

const bytesPerTexel = (format: string): number => {
  if (format.startsWith('rgba32')) {
    return 16;
  }
  if (format.startsWith('rgba16') || format.startsWith('rg32')) {
    return 8;
  }
  if (format.startsWith('rg8') || format.startsWith('r16')) {
    return 2;
  }
  return format.startsWith('r8') ? 1 : 4;
};

const textureBytes = (descriptor: TextureDescriptor): number => {
  const size = Array.isArray(descriptor.size)
    ? descriptor.size
    : [descriptor.size.width, descriptor.size.height ?? 1, descriptor.size.depthOrArrayLayers ?? 1];
  return (size[0] ?? 1) * (size[1] ?? 1) * (size[2] ?? 1) * bytesPerTexel(descriptor.format);
};

type Ledger = Readonly<{
  counts: { textures: number; textureBytes: number; reconfigurations: number; pipelines: number };
  mark: (marker: string | undefined) => void;
  reset: () => void;
  restore: () => void;
}>;

/**
 * Count textures, canvas reconfigurations and pipelines that contain a module (a shader module whose code holds the
 * marker), until restored.
 *
 * @param device - The renderer's device.
 * @param context - The canvas's WebGPU context.
 * @returns The ledger.
 */
const createLedger = (device: LedgerDevice, context: CanvasContext | undefined): Ledger => {
  const counts = { textures: 0, textureBytes: 0, reconfigurations: 0, pipelines: 0 };
  const marked = new WeakSet<GpuHandle>();
  let marker: string | undefined;
  const original = {
    createShaderModule: device.createShaderModule,
    createRenderPipeline: device.createRenderPipeline,
    createRenderPipelineAsync: device.createRenderPipelineAsync,
    createTexture: device.createTexture,
  };
  const configure = context?.configure;
  const containsModule = (descriptor: PipelineDescriptor): boolean =>
    [descriptor.vertex?.module, descriptor.fragment?.module].some(
      (module) => module !== undefined && marked.has(module),
    );
  device.createShaderModule = (descriptor) => {
    const module = original.createShaderModule.call(device, descriptor);
    if (marker !== undefined && descriptor.code.includes(marker)) {
      marked.add(module);
    }
    return module;
  };
  device.createRenderPipeline = (descriptor) => {
    counts.pipelines += containsModule(descriptor) ? 1 : 0;
    return original.createRenderPipeline.call(device, descriptor);
  };
  device.createRenderPipelineAsync = async (descriptor) => {
    counts.pipelines += containsModule(descriptor) ? 1 : 0;
    return original.createRenderPipelineAsync.call(device, descriptor);
  };
  device.createTexture = (descriptor) => {
    counts.textures += 1;
    counts.textureBytes += textureBytes(descriptor);
    return original.createTexture.call(device, descriptor);
  };
  if (context !== undefined && configure !== undefined) {
    context.configure = (options) => {
      counts.reconfigurations += 1;
      configure.call(context, options);
    };
  }
  return {
    counts,
    mark(next) {
      marker = next;
    },
    reset() {
      counts.textures = 0;
      counts.textureBytes = 0;
      counts.reconfigurations = 0;
    },
    restore() {
      Object.assign(device, original);
      if (context !== undefined && configure !== undefined) {
        context.configure = configure;
      }
    },
  };
};

const nextFrame = async (): Promise<number> =>
  new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });

/**
 * A triangle wave over one drag: from, to and back.
 *
 * @param slot - The slot and its range.
 * @param share - How far through the drag, from 0 to 1.
 * @returns The slot's value.
 */
const sweep = (slot: FieldBenchSlot, share: number): number =>
  slot.from + (slot.to - slot.from) * (1 - Math.abs(2 * share - 1));

type Stage = Readonly<{ renderer: WebGPURenderer; scene: Scene; camera: PerspectiveCamera; group: Group }>;

/**
 * A WebGPU renderer, lights, a camera and the group that scales module millimetres to metres, as the viewer places a
 * field.
 *
 * @param canvas - The canvas to draw on.
 * @returns The stage.
 */
const createStage = async (canvas: HTMLCanvasElement): Promise<Stage> => {
  const renderer = new WebGPURenderer({ canvas, antialias: false });
  await renderer.init();
  if (Reflect.get(renderer.backend, 'isWebGPUBackend') !== true) {
    renderer.dispose();
    throw new Error('The field bench needs WebGPU; this browser started Three on WebGL.');
  }
  const scene = new Scene();
  scene.add(new AmbientLight(0xff_ff_ff, 0.6));
  const sun = new DirectionalLight(0xff_ff_ff, 2);
  sun.position.set(1, -1, 2);
  scene.add(sun);
  const group = new Group();
  group.scale.setScalar(0.001);
  scene.add(group);
  const camera = new PerspectiveCamera(35, 1, 0.001, 10);
  camera.up.set(0, 0, 1);
  return { renderer, scene, camera, group };
};

/**
 * Place the camera on the orbit circle of a field at an angle, in world metres.
 *
 * @param stage - The stage.
 * @param field - The field and its view.
 * @param angle - Radians around the field's vertical axis.
 */
const aim = (stage: Stage, field: FieldBenchField, angle: number): void => {
  const target = new Vector3(...field.view.target).multiplyScalar(0.001);
  const radius = field.view.radius * 0.001;
  stage.camera.position.set(
    target.x + radius * Math.cos(angle) * 0.8,
    target.y + radius * Math.sin(angle) * 0.8,
    target.z + radius * 0.6,
  );
  stage.camera.lookAt(target);
  stage.camera.updateMatrixWorld(true);
};

/**
 * Size the canvas for a viewport at a scale.
 *
 * @param stage - The stage.
 * @param viewport - The viewport.
 * @param scale - The share of the drawing buffer per side.
 */
const fit = (stage: Stage, viewport: FieldBenchViewport, scale: number): void => {
  stage.renderer.setPixelRatio(viewport.ratio * scale);
  stage.renderer.setSize(viewport.width, viewport.height, false);
  stage.camera.aspect = viewport.width / viewport.height;
  stage.camera.updateProjectionMatrix();
};

type FrameRecord = Readonly<{ frameInterval: number | undefined; timing: FieldFrameTiming | undefined }>;
type DrawnFrame = Readonly<{ at: number; timing: FieldFrameTiming | undefined }>;

type RunContext = Readonly<{
  stage: Stage;
  presenter: FieldPresenter;
  variant: FieldBenchVariant;
  field: FieldBenchField;
  clock: FieldFrameClock;
  overlay: Material | undefined;
}>;

/**
 * Draw one frame on the next frame callback: the scene pass, and the emphasis pass when hovered, then measure it.
 *
 * @param context - The field on the stage.
 * @param isHovered - Whether the frame draws the emphasis pass.
 * @returns The frame callback's timestamp and the frame's timing.
 */
const drawFrame = async (context: RunContext, isHovered: boolean): Promise<DrawnFrame> => {
  const at = await nextFrame();
  const { renderer, scene, camera } = context.stage;
  context.clock.setPass('scene');
  renderer.autoClear = true;
  renderer.render(scene, camera);
  if (isHovered && context.overlay !== undefined) {
    const { mesh } = context.presenter;
    const base = mesh.material;
    mesh.material = context.overlay;
    context.clock.setPass('emphasis');
    renderer.autoClear = false;
    renderer.render(scene, camera);
    renderer.autoClear = true;
    mesh.material = base;
  }
  return { at, timing: await context.clock.measure() };
};

type ScenarioCounts = Readonly<{
  dragFrames: number;
  hoverToggles: number;
  playbackMilliseconds: number;
  soakMilliseconds: number;
}>;

/**
 * Draw the frames of a scrub: the slot sweeps its range and back, then the committed values return.
 *
 * @param context - The field on the stage.
 * @param slot - The slot, or `undefined` for none.
 * @param steps - The frames.
 * @returns The frames drawn.
 */
const scrub = async (context: RunContext, slot: FieldBenchSlot | undefined, steps: number): Promise<DrawnFrame[]> => {
  const frames: DrawnFrame[] = [];
  if (slot === undefined) {
    return frames;
  }
  for (let index = 0; index < steps; index += 1) {
    context.presenter.writeValues({ [slot.name]: sweep(slot, index / Math.max(1, steps - 1)) });
    frames.push(await drawFrame(context, false));
  }
  context.presenter.writeValues(context.field.program.uniforms.values);
  return frames;
};

/**
 * Draw the frames of clock playback for a duration, at least one.
 *
 * @param context - The field on the stage.
 * @param duration - Milliseconds of playback.
 * @returns The frames drawn.
 */
const play = async (context: RunContext, duration: number): Promise<DrawnFrame[]> => {
  const frames: DrawnFrame[] = [];
  const started = performance.now();
  let elapsed = 0;
  while (elapsed < duration || frames.length === 0) {
    context.presenter.setTime(elapsed / 1000);
    frames.push(await drawFrame(context, false));
    elapsed = performance.now() - started;
  }
  context.presenter.setTime(undefined);
  return frames;
};

/**
 * The frames of one scenario: what each frame changes before it is drawn, and whether it is hovered.
 *
 * @param context - The field on the stage.
 * @param scenario - The scenario.
 * @param counts - Its frame counts and durations.
 * @returns The frames drawn.
 */
const runScenario = async (
  context: RunContext,
  scenario: FieldBenchScenario,
  counts: ScenarioCounts,
): Promise<DrawnFrame[]> => {
  const frames: DrawnFrame[] = [];
  switch (scenario) {
    case 'orbit': {
      for (let index = 0; index < counts.dragFrames; index += 1) {
        aim(context.stage, context.field, (2 * Math.PI * index) / counts.dragFrames);
        frames.push(await drawFrame(context, false));
      }
      return frames;
    }
    case 'scrub-global': {
      return scrub(context, context.field.scrub.global, counts.dragFrames);
    }
    case 'scrub-local': {
      return scrub(context, context.field.scrub.local, counts.dragFrames);
    }
    case 'hover': {
      for (let index = 0; index < counts.hoverToggles; index += 1) {
        frames.push(await drawFrame(context, index % 2 === 0));
      }
      return frames;
    }
    case 'playback': {
      return play(context, counts.playbackMilliseconds);
    }
    case 'soak': {
      return play(context, counts.soakMilliseconds);
    }
  }
};

/**
 * Each frame's interval from the one before it, and its timing.
 *
 * @param frames - The frames drawn.
 * @returns The records.
 */
const recordFrames = (frames: readonly DrawnFrame[]): FrameRecord[] =>
  frames.map((frame, index) => ({
    frameInterval: index === 0 ? undefined : frame.at - frames[index - 1]!.at,
    timing: frame.timing,
  }));

/**
 * The GPU times of each labelled pass.
 *
 * @param timings - The frames' timings.
 * @returns Statistics per pass label.
 */
const summarizePasses = (timings: readonly FieldFrameTiming[]): Record<string, FieldBenchStats> => {
  const passes = new Map<string, number[]>();
  for (const pass of timings.flatMap((timing) => timing.passes)) {
    if (pass.milliseconds !== undefined) {
      passes.set(pass.label, [...(passes.get(pass.label) ?? []), pass.milliseconds]);
    }
  }
  return Object.fromEntries([...passes].map(([label, values]) => [label, summarizeFieldBench(values)]));
};

/**
 * The governor run over the frames' trace times, as the viewer runs it after each frame.
 *
 * @param timings - The frames' timings.
 * @param scale - The scale every frame ran at.
 * @param frames - The number of frames.
 * @returns The governor's columns.
 */
const governFrames = (
  timings: readonly FieldFrameTiming[],
  scale: number,
  frames: number,
): FieldBenchRow['governor'] => {
  let governor = initialFieldGovernor;
  let exhaustedFrames = 0;
  for (const timing of timings) {
    governor = governFieldFrame(governor, timing.traceMilliseconds);
    exhaustedFrames += governor.isExhausted ? 1 : 0;
  }
  return {
    scalePerFrame: Array.from({ length: frames }, () => scale),
    exhaustedFrames,
    resourceLimit: exhaustedFrames > 0,
  };
};

/**
 * The measured columns of a row.
 *
 * @param records - The frames.
 * @param scale - The scale every frame ran at.
 * @param displayInterval - The display's frame interval in milliseconds.
 * @returns The row's frame, GPU, interval, governor and march columns.
 */
const summarizeRow = (
  records: readonly FrameRecord[],
  scale: number,
  displayInterval: number | undefined,
): Pick<FieldBenchRow, 'gpu' | 'intervals' | 'governor' | 'marchesPerFrame' | 'frames'> => {
  const timings = records.flatMap((record) => (record.timing === undefined ? [] : [record.timing]));
  const frameIntervals = records.flatMap((record) =>
    record.frameInterval === undefined ? [] : [record.frameInterval],
  );
  const slowInterval = displayInterval === undefined ? Infinity : 1.5 * displayInterval;
  return {
    frames: records.length,
    gpu: {
      trace: summarizeFieldBench(timings.map((timing) => timing.traceMilliseconds)),
      frame: summarizeFieldBench(timings.map((timing) => timing.frameMilliseconds)),
      passes: summarizePasses(timings),
    },
    intervals: {
      all: summarizeFieldBench(frameIntervals),
      overOneAndHalf: frameIntervals.filter((frameInterval) => frameInterval > slowInterval).length,
      ...(frameIntervals.length === 0 ? {} : { longest: Math.max(...frameIntervals), first: frameIntervals[0]! }),
    },
    governor: governFrames(timings, scale, records.length),
    marchesPerFrame: summarizeFieldBench(timings.map((timing) => timing.marches)),
  };
};

/**
 * The soak's trace time and scale at minutes 0, 1, 3 and 5 of a five-minute run, scaled to its length: the median of
 * ten frames around each point.
 *
 * @param records - The soak's frames.
 * @param soakMilliseconds - The soak's length.
 * @param scale - The scale every frame ran at.
 * @returns The four windows.
 */
const soakWindows = (records: readonly FrameRecord[], soakMilliseconds: number, scale: number): FieldBenchRow['soak'] =>
  [0, 1, 3, 5].map((minute) => {
    const share = minute / 5;
    const centre = Math.round(share * (records.length - 1));
    const trace = summarizeFieldBench(
      records
        .slice(Math.max(0, centre - 5), centre + 5)
        .flatMap((record) => (record.timing === undefined ? [] : [record.timing.traceMilliseconds])),
    ).median;
    return {
      minute: (share * soakMilliseconds) / 60_000,
      scale,
      ...(trace === undefined ? {} : { traceMilliseconds: trace }),
    };
  });

/**
 * The display's frame interval, the median of 30 idle frame callbacks.
 *
 * @returns Milliseconds.
 */
const measureDisplayInterval = async (): Promise<number | undefined> => {
  const stamps: number[] = [];
  for (let index = 0; index < 31; index += 1) {
    stamps.push(await nextFrame());
  }
  return summarizeFieldBench(stamps.slice(1).map((stamp, index) => stamp - stamps[index]!)).median;
};

/**
 * Why a field cannot run a scenario.
 *
 * @param field - The field.
 * @param scenario - The scenario.
 * @returns The reason, or `undefined` when it can.
 */
const skipReason = (field: FieldBenchField, scenario: FieldBenchScenario): string | undefined => {
  if (
    (scenario === 'scrub-global' && field.scrub.global === undefined) ||
    (scenario === 'scrub-local' && field.scrub.local === undefined)
  ) {
    return 'The field has no such slot.';
  }
  if ((scenario === 'playback' || scenario === 'soak') && field.program.time === undefined) {
    return 'The field declares no clock.';
  }
  return undefined;
};

type FieldRun = Readonly<{ context: RunContext; pipeline: z.infer<typeof pipelineSchema>; dispose: () => void }>;

/**
 * Compile a field at the canvas's current size (first load, then a second presenter of the same module for the warm
 * cache), draw its first frames, and start its frame clock.
 *
 * @param stage - The stage.
 * @param ledger - The device ledger.
 * @param run - The field to load and the presenter variant to load it in.
 * @returns The field on the stage, its pipeline row and its disposal.
 */
const loadField = async (
  stage: Stage,
  ledger: Ledger,
  run: Readonly<{ field: FieldBenchField; variant: FieldBenchVariant }>,
): Promise<FieldRun> => {
  const { field, variant } = run;
  const options = { sceneCap: false, conePrepass: variant === 'cone' } as const;
  aim(stage, field, 0);
  ledger.mark(field.program.module.entries.field);
  const pipelinesBefore = ledger.counts.pipelines;
  const loadStarted = performance.now();
  const presenter = createFieldPresenter(field.program, options);
  stage.group.add(presenter.mesh);
  stage.group.updateMatrixWorld(true);
  presenter.setModuleToWorld(stage.group.matrixWorld);
  await stage.renderer.compileAsync(presenter.mesh, stage.camera, stage.scene);
  const firstLoadMilliseconds = performance.now() - loadStarted;
  const warmStarted = performance.now();
  const warm = createFieldPresenter(field.program, options);
  stage.group.add(warm.mesh);
  warm.setModuleToWorld(stage.group.matrixWorld);
  await stage.renderer.compileAsync(warm.mesh, stage.camera, stage.scene);
  const warmMilliseconds = performance.now() - warmStarted;
  stage.group.remove(warm.mesh);
  warm.dispose();
  const overlayBase = new MeshBasicMaterial({ color: 0x33_99_ff, transparent: true, opacity: 0.35 });
  const overlay = getModelOwnMaterials(presenter.mesh)?.basic(overlayBase);
  const clock = createFieldFrameClock(stage.renderer, presenter.mesh);
  const context: RunContext = { stage, presenter, variant, field, clock, overlay };
  // The first frames build the remaining pipelines (the emphasis variant among them); they are not measured.
  await drawFrame(context, true);
  await drawFrame(context, false);
  return {
    context,
    pipeline: {
      field: field.name,
      variant,
      containingModule: ledger.counts.pipelines - pipelinesBefore,
      firstLoadMilliseconds,
      warmMilliseconds,
    },
    dispose() {
      clock.dispose();
      overlay?.dispose();
      overlayBase.dispose();
      stage.group.remove(presenter.mesh);
      presenter.dispose();
    },
  };
};

type PlannedRow = Readonly<{
  scenario: FieldBenchScenario;
  viewport: FieldBenchViewport;
  scale: (typeof fieldBenchScales)[number];
}>;

/**
 * Run one row: size the canvas, draw one unmeasured frame, then the scenario with the ledger counting.
 *
 * @param run - The field on the stage.
 * @param ledger - The device ledger.
 * @param row - The row's scenario, viewport and scale, the counts and the display interval.
 * @returns The row.
 */
const runRow = async (
  run: FieldRun,
  ledger: Ledger,
  row: PlannedRow & Readonly<{ counts: ScenarioCounts; displayInterval: number | undefined }>,
): Promise<FieldBenchRow> => {
  const { stage, field, clock } = run.context;
  const scale = row.scale === 'free' ? fieldTraceScale : row.scale;
  fit(stage, row.viewport, scale);
  aim(stage, field, 0);
  await drawFrame(run.context, false);
  ledger.reset();
  const records = recordFrames(await runScenario(run.context, row.scenario, row.counts));
  const buffer = stage.renderer.getDrawingBufferSize(new Vector2());
  return {
    field: field.name,
    scenario: row.scenario,
    variant: run.context.variant,
    viewport: row.viewport,
    scale: row.scale,
    drawingBuffer: { width: buffer.x, height: buffer.y },
    timing: clock.method,
    ...summarizeRow(records, scale, row.displayInterval),
    allocations: {
      texturesCreated: ledger.counts.textures,
      textureBytes: ledger.counts.textureBytes,
      canvasReconfigurations: ledger.counts.reconfigurations,
    },
    ...(row.scenario === 'soak' ? { soak: soakWindows(records, row.counts.soakMilliseconds, scale) } : {}),
  };
};

/**
 * The rows a field runs: each scenario at each viewport and scale, except the soak, which runs once at the last
 * viewport with the governor free.
 *
 * @param scenarios - The scenarios.
 * @param viewports - The viewports.
 * @param scales - The scales.
 * @returns The rows' scenario, viewport and scale.
 */
const planRows = (
  scenarios: readonly FieldBenchScenario[],
  viewports: readonly FieldBenchViewport[],
  scales: ReadonlyArray<(typeof fieldBenchScales)[number]>,
): PlannedRow[] =>
  scenarios.flatMap((scenario): PlannedRow[] =>
    scenario === 'soak'
      ? [{ scenario, viewport: viewports.at(-1)!, scale: 'free' }]
      : viewports.flatMap((viewport) => scales.map((scale) => ({ scenario, viewport, scale }))),
  );

/**
 * Run the matrix and return the report. Each field is compiled once per variant; every row draws that presenter.
 *
 * @param options - The canvas, the fields and the matrix.
 * @returns The report, which {@link fieldBenchReportSchema} accepts.
 * @public
 */
export const runFieldBench = async (options: FieldBenchOptions): Promise<FieldBenchReport> => {
  const display = { width: screen.width, height: screen.height, ratio: devicePixelRatio };
  const viewports = options.viewports ?? planFieldBenchViewports(display);
  const counts: ScenarioCounts = {
    dragFrames: options.dragFrames ?? 120,
    hoverToggles: options.hoverToggles ?? 100,
    playbackMilliseconds: options.playbackMilliseconds ?? 10_000,
    soakMilliseconds: options.soakMilliseconds ?? 300_000,
  };
  const plan = planRows(options.scenarios ?? fieldBenchScenarios, viewports, options.scales ?? fieldBenchScales);
  const stage = await createStage(options.canvas);
  const device = Reflect.get(stage.renderer.backend, 'device') as LedgerDevice;
  const ledger = createLedger(device, options.canvas.getContext('webgpu') as unknown as CanvasContext | undefined);
  const timestampQuery = hasFieldTimestamps(stage.renderer);
  const displayInterval = await measureDisplayInterval();
  const rows: FieldBenchRow[] = [];
  const skipped: FieldBenchReport['skipped'] = [];
  const pipelines: FieldBenchReport['pipelines'] = [];
  const variants = options.variants ?? fieldBenchVariants;
  const total = options.fields.length * variants.length * plan.length;
  const isStopped = (): boolean => options.signal?.aborted === true;
  try {
    const runs = options.fields.flatMap((field) => variants.map((variant) => ({ field, variant })));
    for (const { field, variant } of runs) {
      // Stop takes effect before the next load, not only before the next row.
      if (isStopped()) {
        break;
      }
      if (variant === 'cone' && field.program.distance.quality !== 'bound') {
        skipped.push({
          field: field.name,
          variant,
          reason: 'The field has no distance bound: the cone prepass runs for bounded fields only.',
        });
        continue;
      }
      fit(stage, viewports[0]!, 1);
      const run = await loadField(stage, ledger, { field, variant });
      pipelines.push(run.pipeline);
      try {
        for (const planned of plan) {
          if (isStopped()) {
            break;
          }
          const reason = skipReason(field, planned.scenario);
          const row =
            reason === undefined ? await runRow(run, ledger, { ...planned, counts, displayInterval }) : undefined;
          if (row !== undefined) {
            rows.push(row);
            options.onRow?.(row, rows.length, total);
          } else if (
            !skipped.some(
              (each) => each.field === field.name && each.variant === variant && each.scenario === planned.scenario,
            )
          ) {
            skipped.push({ field: field.name, variant, scenario: planned.scenario, reason: reason ?? '' });
          }
        }
      } finally {
        run.dispose();
      }
    }
  } finally {
    ledger.restore();
    stage.renderer.dispose();
  }
  return fieldBenchReportSchema.parse({
    schema: 'tau.field-bench',
    version: 1,
    createdAt: new Date().toISOString(),
    userAgent: navigator.userAgent,
    adapter: {
      vendor: device.adapterInfo?.vendor ?? '',
      architecture: device.adapterInfo?.architecture ?? '',
      description: device.adapterInfo?.description ?? '',
    },
    timestampQuery,
    display: { ...display, ...(displayInterval === undefined ? {} : { intervalMilliseconds: displayInterval }) },
    budget: {
      share: fieldFrameBudgetShare,
      governorMilliseconds: fieldFrameBudgetMilliseconds,
      ...(displayInterval === undefined ? {} : { traceMilliseconds: fieldFrameBudgetShare * displayInterval }),
    },
    stepCap: fieldLimits.defaultSteps,
    pipelines,
    rows,
    skipped,
  } satisfies FieldBenchReport);
};
