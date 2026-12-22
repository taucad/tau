/**
 * Hardware bench kit (W20): how one frame row is taken without losing the device or holding the machine. A row first
 * climbs from an eighth of its size, so a frame too long for one submission is known before it is drawn at full size
 * and is drawn in bands; its samples stop once no further frame could bring the 95th percentile back under a line it
 * is clearly past; and the GPU rests between bursts. Pure of WebGPU: the host draws, this decides.
 */

// oxlint-disable no-await-in-loop -- One frame at a time: a row's frames must not overlap.

import type { FrameTiming } from '#bench/brep-gh/brep-gh-host.browser.test.js';

/** What bounds the GPU work of a run. Written into the results file (`protocol.bounds`). */
export type WorkBounds = Readonly<{
  /** A frame predicted to take longer than this is drawn in bands, each its own submission. */
  submissionMilliseconds: number;
  /** A frame predicted to take longer than this, even in bands, is not timed: its row records a lower bound. */
  frameMilliseconds: number;
  /** A row stops after this long, when it has {@link WorkBounds.minimumFrames}. */
  rowMilliseconds: number;
  /** Warm-up frames stop after this long, when there were {@link WorkBounds.minimumWarmupFrames}. */
  warmupMilliseconds: number;
  minimumWarmupFrames: number;
  /** The fewest measured frames of a row that stops early. */
  minimumFrames: number;
  /** A row is clearly past its line when its 95th percentile must end above this many times the line. */
  clearlyPast: number;
  /** The GPU rests after this much work, for {@link WorkBounds.restMilliseconds}. */
  burstMilliseconds: number;
  restMilliseconds: number;
  /** The most bands of a frame. */
  bands: number;
}>;

/** The bounds of a hardware session. */
export const hardwareBounds: WorkBounds = {
  submissionMilliseconds: 250,
  frameMilliseconds: 5000,
  rowMilliseconds: 30_000,
  warmupMilliseconds: 1000,
  minimumWarmupFrames: 3,
  minimumFrames: 12,
  clearlyPast: 1.5,
  burstMilliseconds: 250,
  restMilliseconds: 50,
  bands: 64,
};

/** The dry run's: every row is drawn whatever a software adapter takes for it. */
export const dryBounds: WorkBounds = {
  ...hardwareBounds,
  submissionMilliseconds: 4000,
  frameMilliseconds: Infinity,
  rowMilliseconds: Infinity,
};

/** Waits, letting the browser and the rest of the machine use the GPU. */
export const pause = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const percentileRank = (count: number): number => Math.ceil(0.95 * count);

/**
 * The value the 95th percentile of `planned` frames cannot end below, whatever the frames still to come take: with
 * nearest rank `r`, the `planned - r + 1`-th largest value so far, since more frames only raise it.
 *
 * @param samples - Milliseconds so far.
 * @param planned - Frames the row was to take.
 * @returns The bound, or undefined while too few frames are in.
 */
export const p95LowerBound = (samples: readonly number[], planned: number): number | undefined => {
  const nthLargest = planned - percentileRank(planned) + 1;
  return samples.length < nthLargest ? undefined : samples.toSorted((a, b) => b - a)[nthLargest - 1];
};

/** What the climb decided for a row. */
export type FramePlan =
  | Readonly<{ kind: 'draw'; bands: number; predictedMilliseconds: number }>
  | Readonly<{
      kind: 'skip';
      predictedMilliseconds: number;
      /** The measured time of the largest smaller frame drawn: the full frame draws at least its work. */
      lowerBoundMilliseconds: number;
    }>;

type Point = Readonly<{ pixels: number; milliseconds: number }>;

/**
 * The time to expect of a frame of `pixels`, from smaller ones: the line through the last two with half as much again
 * on its slope, and never more than cost in proportion to the pixels.
 *
 * @param points - Smaller frames, by size.
 * @param pixels - The frame's pixels.
 * @returns Milliseconds; 0 when nothing smaller was drawn.
 */
export const predictFrame = (points: readonly Point[], pixels: number): number => {
  const last = points.at(-1);
  if (!last) {
    return 0;
  }
  const proportional = last.milliseconds * (pixels / last.pixels);
  const before = points.at(-2);
  if (!before) {
    return proportional;
  }
  const slope = Math.max(0, (last.milliseconds - before.milliseconds) / (last.pixels - before.pixels));
  return Math.min(proportional, last.milliseconds + 1.5 * slope * (pixels - last.pixels));
};

/** The climb's sizes, as fractions of the row's sides. */
export const climbScales = [0.125, 0.25, 0.5] as const;

/**
 * Bands that keep each submission within the bound, twice as many as an even split: a model fills the middle bands.
 *
 * @param milliseconds - The frame's expected time.
 * @param bounds - The run's bounds.
 * @returns The bands.
 */
export const bandsFor = (milliseconds: number, bounds: WorkBounds): number =>
  milliseconds <= bounds.submissionMilliseconds
    ? 1
    : Math.min(bounds.bands, Math.ceil((2 * milliseconds) / bounds.submissionMilliseconds));

/**
 * Climbs to a frame's size and decides how to draw it.
 *
 * @param pixels - The full frame's pixels.
 * @param draw - Draws the frame at a fraction of its sides, in bands.
 * @param bounds - The run's bounds.
 * @returns How to draw the full frame, or why not to.
 */
export const planFrame = async (
  pixels: number,
  draw: (scale: number, bands: number) => Promise<FrameTiming>,
  bounds: WorkBounds,
): Promise<FramePlan> => {
  const points: Point[] = [];
  for (const scale of climbScales) {
    const size = pixels * scale * scale;
    const predicted = predictFrame(points, size);
    if (predicted > bounds.frameMilliseconds) {
      break;
    }
    const { submittedMilliseconds } = await draw(scale, bandsFor(predicted, bounds));
    points.push({ pixels: size, milliseconds: submittedMilliseconds });
  }
  const predictedMilliseconds = predictFrame(points, pixels);
  return predictedMilliseconds > bounds.frameMilliseconds
    ? { kind: 'skip', predictedMilliseconds, lowerBoundMilliseconds: points.at(-1)!.milliseconds }
    : { kind: 'draw', bands: bandsFor(predictedMilliseconds, bounds), predictedMilliseconds };
};

/** Why a row has fewer frames than planned. */
export type StopReason = 'past-line' | 'row-time';

/** A row's samples. */
export type RowSamples = Readonly<{
  samples: FrameTiming[];
  warmupFrames: number;
  stopped: StopReason | undefined;
}>;

/** Milliseconds of a row by its clock: GPU timestamps when every frame has one, submit-to-done otherwise. */
export const rowMilliseconds = (
  samples: readonly FrameTiming[],
): { timing: 'timestamp-query' | 'submitted-work-done'; milliseconds: number[] } => {
  const gpu = samples.map((sample) => sample.gpuMilliseconds).filter((value) => value !== undefined);
  return gpu.length === samples.length && gpu.length > 0
    ? { timing: 'timestamp-query', milliseconds: gpu }
    : { timing: 'submitted-work-done', milliseconds: samples.map((sample) => sample.submittedMilliseconds) };
};

/**
 * Takes a row: warm-up frames, then up to `frames` measured ones.
 *
 * @param draw - Draws one frame; told whether it is a warm-up frame.
 * @param options - Frame counts, the largest line the row is read against, the bounds, and a test's clock.
 * @returns The samples and why they stopped.
 */
export const sampleRow = async (
  draw: (warming: boolean) => Promise<FrameTiming>,
  options: Readonly<{
    warmupFrames: number;
    frames: number;
    line: number | undefined;
    bounds: WorkBounds;
    now?: () => number;
    rest?: (milliseconds: number) => Promise<void>;
  }>,
): Promise<RowSamples> => {
  const { bounds, frames, line } = options;
  const now = options.now ?? ((): number => performance.now());
  const rest = options.rest ?? pause;
  let burst = 0;
  const one = async (warming: boolean): Promise<FrameTiming> => {
    const timing = await draw(warming);
    burst += timing.submittedMilliseconds;
    if (burst >= bounds.burstMilliseconds) {
      burst = 0;
      await rest(bounds.restMilliseconds);
    }
    return timing;
  };
  const started = now();
  let warmupFrames = 0;
  while (
    warmupFrames < options.warmupFrames &&
    (warmupFrames < bounds.minimumWarmupFrames || now() - started < bounds.warmupMilliseconds)
  ) {
    await one(true);
    warmupFrames += 1;
  }
  const samples: FrameTiming[] = [];
  const measuring = now();
  while (samples.length < frames) {
    samples.push(await one(false));
    if (samples.length < bounds.minimumFrames || samples.length === frames) {
      continue;
    }
    const bound = p95LowerBound(rowMilliseconds(samples).milliseconds, frames);
    if (line !== undefined && bound !== undefined && bound > line * bounds.clearlyPast) {
      return { samples, warmupFrames, stopped: 'past-line' };
    }
    if (now() - measuring > bounds.rowMilliseconds) {
      return { samples, warmupFrames, stopped: 'row-time' };
    }
  }
  return { samples, warmupFrames, stopped: undefined };
};
