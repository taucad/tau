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
  /**
   * The longest submission allowed where bands do not help, because the vertex work, which every band repeats, is most
   * of the frame. A frame over it is not timed.
   */
  unsplitMilliseconds: number;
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
  /** A submission that has not answered after this long is hung: the device is given up as lost. */
  hungMilliseconds: number;
  /** No row of any stage starts another frame after this long: what it measured is left out, and the run goes on. */
  rowLimitMilliseconds: number;
}>;

/** The bounds of a hardware session. */
export const hardwareBounds: WorkBounds = {
  submissionMilliseconds: 250,
  frameMilliseconds: 5000,
  unsplitMilliseconds: 1000,
  rowMilliseconds: 30_000,
  warmupMilliseconds: 1000,
  minimumWarmupFrames: 3,
  minimumFrames: 12,
  clearlyPast: 1.5,
  burstMilliseconds: 250,
  restMilliseconds: 50,
  bands: 64,
  // Ten times the longest submission allowed.
  hungMilliseconds: 10_000,
  // Three timed frames of a cut (H4), each its climb, warm-up and 30 s, fit up to about 3 s a frame. A slower cut is
  // left out (`over-time`), and the verdict names it.
  rowLimitMilliseconds: 180_000,
};

/** The dry run's: every row is drawn whatever a software adapter takes for it. */
export const dryBounds: WorkBounds = {
  ...hardwareBounds,
  submissionMilliseconds: 4000,
  frameMilliseconds: Infinity,
  unsplitMilliseconds: Infinity,
  rowMilliseconds: Infinity,
  hungMilliseconds: 300_000,
  rowLimitMilliseconds: 900_000,
};

/** A row that would hold the GPU past its bounds: it ends with nothing recorded but the reason. */
export class RowLimitError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RowLimitError';
  }
}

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
  | Readonly<{
      kind: 'draw';
      bands: number;
      predictedMilliseconds: number;
      /** What each band costs before its fragments (vertex work, load and store), so what bands repeat. */
      fixedMilliseconds: number;
    }>
  | Readonly<{
      kind: 'skip';
      predictedMilliseconds: number;
      /** The measured time of the largest smaller frame drawn: the full frame draws at least its work. */
      lowerBoundMilliseconds: number;
    }>;

type Point = Readonly<{ pixels: number; milliseconds: number }>;

/**
 * The time to expect of a frame of `pixels`, from smaller ones: the line through the last two with half as much again
 * on its slope, and never more than fragment work in proportion to the pixels.
 *
 * @param points - Smaller frames, by size.
 * @param pixels - The frame's pixels.
 * @param fixed - The part known not to grow with the pixels.
 * @returns Milliseconds; 0 when nothing smaller was drawn.
 */
export const predictFrame = (points: readonly Point[], pixels: number, fixed = 0): number => {
  const last = points.at(-1);
  if (!last) {
    return 0;
  }
  const still = Math.min(fixed, last.milliseconds);
  const proportional = still + (last.milliseconds - still) * (pixels / last.pixels);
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
 * Bands that keep each submission within the bound, twice as many as an even split of the fragment work: a model fills
 * the middle bands. One where the fixed part leaves no room for it: bands would only repeat that part.
 *
 * @param milliseconds - The frame's expected time.
 * @param fixed - The part each band repeats.
 * @param bounds - The run's bounds.
 * @returns The bands.
 */
export const bandsFor = (milliseconds: number, fixed: number, bounds: WorkBounds): number => {
  const room = bounds.submissionMilliseconds - fixed;
  return milliseconds <= bounds.submissionMilliseconds || room < bounds.submissionMilliseconds / 2
    ? 1
    : Math.min(bounds.bands, Math.ceil((2 * (milliseconds - fixed)) / room));
};

/** How a climb draws: a frame at a fraction of its sides, in bands, or one row of its pixels alone. */
export type ClimbDraw = Readonly<{
  frame: (scale: number, bands: number) => Promise<FrameTiming>;
  /** One submission of the frame clipped to its first row of pixels: what every band costs before its fragments. */
  sliver: (scale: number) => Promise<FrameTiming>;
}>;

/**
 * Climbs to a frame's size and decides how to draw it.
 *
 * @param pixels - The full frame's pixels.
 * @param draw - Draws the smaller frames.
 * @param bounds - The run's bounds.
 * @returns How to draw the full frame, or why not to.
 */
export const planFrame = async (pixels: number, draw: ClimbDraw, bounds: WorkBounds): Promise<FramePlan> => {
  const points: Point[] = [];
  let fixed: number | undefined;
  type Choice = { predicted: number; bands: number; isTooLong: boolean };
  const choose = async (size: number, drawnScale: number): Promise<Choice> => {
    let predicted = predictFrame(points, size, fixed);
    if (predicted > bounds.submissionMilliseconds && fixed === undefined) {
      const timed = await draw.sliver(drawnScale);
      fixed = timed.gpuMilliseconds ?? timed.submittedMilliseconds;
      predicted = predictFrame(points, size, fixed);
    }
    const bands = bandsFor(predicted, fixed ?? 0, bounds);
    const isTooLong = predicted > (bands === 1 ? bounds.unsplitMilliseconds : bounds.frameMilliseconds);
    return { predicted, bands, isTooLong };
  };
  let drawnScale: number = climbScales[0];
  for (const scale of climbScales) {
    const size = pixels * scale * scale;
    const { bands, isTooLong } = await choose(size, drawnScale);
    if (isTooLong) {
      break;
    }
    if (points.length === 0) {
      // A program's first frame also pays for what the driver makes on first use: that is no frame's time.
      await draw.frame(scale, bands);
    }
    const timed = await draw.frame(scale, bands);
    drawnScale = scale;
    // A frame in bands stands for the whole one without the part its bands repeat.
    const milliseconds = Math.max(
      timed.longestSubmissionMilliseconds,
      timed.submittedMilliseconds - (bands - 1) * (fixed ?? 0),
    );
    points.push({ pixels: size, milliseconds });
  }
  const { predicted, bands, isTooLong } = await choose(pixels, drawnScale);
  return isTooLong
    ? { kind: 'skip', predictedMilliseconds: predicted, lowerBoundMilliseconds: points.at(-1)!.milliseconds }
    : { kind: 'draw', bands, predictedMilliseconds: predicted, fixedMilliseconds: fixed ?? 0 };
};

/** Why a row has fewer frames than planned. */
export type StopReason = 'past-line' | 'row-time';

/** A row's samples. */
export type RowSamples = Readonly<{
  samples: FrameTiming[];
  /** The untimed frame drawn after each rest, and the index of the sample taken next. Not in any statistic. */
  untimed: ReadonlyArray<Readonly<{ before: number; timing: FrameTiming }>>;
  warmupFrames: number;
  stopped: StopReason | undefined;
}>;

/** The untimed frames' milliseconds by a row's clock. One the GPU gave no time for is left out, not timed by the other. */
const untimedBy = (
  untimed: RowSamples['untimed'],
  clock: 'timestamp-query' | 'submitted-work-done',
): Array<{ before: number; milliseconds: number }> =>
  untimed.flatMap(({ before, timing }) => {
    const milliseconds = clock === 'timestamp-query' ? timing.gpuMilliseconds : timing.submittedMilliseconds;
    return milliseconds === undefined ? [] : [{ before, milliseconds }];
  });

/** The nearest-rank percentile of some numbers, or undefined of none. */
const percentileOf = (values: readonly number[], share: number): number | undefined =>
  values.toSorted((a, b) => a - b)[Math.max(0, Math.ceil(share * values.length) - 1)];

/** What the rests of a row did to its frames: the untimed frames beside the timed ones. */
export type RestEffect = Readonly<{
  count: number;
  /** Median of the untimed frames, each the first after a rest. */
  untimedMedian: number;
  /** Median of the first timed frame after each rest: near the row's own median where one untimed frame is enough. */
  nextMedian: number;
  /** The 95th percentile the row would have with the untimed frames counted. */
  p95Counted: number;
}>;

/**
 * Reads a row's rests.
 *
 * @param row - The row's samples.
 * @returns The effect, or undefined for a row with no rest among its measured frames.
 */
export const restEffectOf = ({ samples, untimed }: Pick<RowSamples, 'samples' | 'untimed'>): RestEffect | undefined => {
  const { timing, milliseconds } = rowMilliseconds(samples);
  const rested = untimedBy(untimed, timing);
  if (rested.length === 0) {
    return undefined;
  }
  const after = rested.map((frame) => frame.milliseconds);
  return {
    count: rested.length,
    untimedMedian: percentileOf(after, 0.5)!,
    nextMedian: percentileOf(
      rested.map(({ before }) => milliseconds[before]!),
      0.5,
    )!,
    p95Counted: percentileOf([...milliseconds, ...after], 0.95)!,
  };
};

/**
 * A row's frames as one line of text: hundredths of a millisecond in the order drawn, an untimed frame after a rest
 * marked `r`. A results file is rewritten after every row, and one number a line would make most of it.
 *
 * @param row - The row's samples.
 * @returns The text.
 */
export const packSamples = ({ samples, untimed }: Pick<RowSamples, 'samples' | 'untimed'>): string => {
  const { timing, milliseconds } = rowMilliseconds(samples);
  const rested = new Map(untimedBy(untimed, timing).map((frame) => [frame.before, frame.milliseconds]));
  const inHundredths = (value: number): string => String(Math.round(value * 100));
  return milliseconds
    .flatMap((value, index) => {
      const after = rested.get(index);
      return after === undefined ? [inHundredths(value)] : [`r${inHundredths(after)}`, inHundredths(value)];
    })
    .join(' ');
};

/**
 * Reads {@link packSamples}' text back.
 *
 * @param text - The text.
 * @returns Every frame drawn, in milliseconds, and whether it is one of the row's samples.
 */
export const unpackSamples = (text: string): Array<{ milliseconds: number; isTimed: boolean }> =>
  text
    .split(' ')
    .filter(Boolean)
    .map((frame) => ({ milliseconds: Number(frame.replace('r', '')) / 100, isTimed: !frame.startsWith('r') }));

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
 * Takes a row: warm-up frames, then up to `frames` measured ones. A GPU that rested may draw its next frame slower
 * (lower clocks, cold caches), and from about 13 ms a frame more than one frame in 20 follows a rest: the 95th
 * percentile would then be the rest's, not the program's. So the first frame after each rest is drawn and not timed.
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
    /** Of each frame's time, what its bands repeat: taken off before a row is called past its line. */
    repeatedMilliseconds?: () => number;
    now?: () => number;
    rest?: (milliseconds: number) => Promise<void>;
  }>,
): Promise<RowSamples> => {
  const { bounds, frames, line } = options;
  const now = options.now ?? ((): number => performance.now());
  const rest = options.rest ?? pause;
  const gpu = { burst: 0, isRested: false };
  const one = async (warming: boolean): Promise<FrameTiming> => {
    const timing = await draw(warming);
    gpu.burst += timing.submittedMilliseconds;
    gpu.isRested = gpu.burst >= bounds.burstMilliseconds;
    if (gpu.isRested) {
      gpu.burst = 0;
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
  const untimed: Array<{ before: number; timing: FrameTiming }> = [];
  const measuring = now();
  while (samples.length < frames) {
    if (gpu.isRested) {
      // Its work counts towards the next rest, which never comes before the timed frame.
      const timing = await draw(false);
      gpu.burst += timing.submittedMilliseconds;
      untimed.push({ before: samples.length, timing });
    }
    samples.push(await one(false));
    if (samples.length < bounds.minimumFrames || samples.length === frames) {
      continue;
    }
    const bound = p95LowerBound(rowMilliseconds(samples).milliseconds, frames);
    const repeated = options.repeatedMilliseconds?.() ?? 0;
    if (line !== undefined && bound !== undefined && bound - repeated > line * bounds.clearlyPast) {
      return { samples, untimed, warmupFrames, stopped: 'past-line' };
    }
    if (now() - measuring > bounds.rowMilliseconds) {
      return { samples, untimed, warmupFrames, stopped: 'row-time' };
    }
  }
  return { samples, untimed, warmupFrames, stopped: undefined };
};
