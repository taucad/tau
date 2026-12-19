/**
 * The display's refresh rate as the page sees it, estimated from animation-frame intervals. The web has no API for the
 * refresh rate; `requestAnimationFrame` generally runs once per display refresh, so consecutive callbacks are one
 * refresh period apart. A dropped frame only lengthens an interval, so the estimate reads a low percentile. It is the
 * rate the browser gives the page, which an energy saver can lower, and so the right rate to pace frames by.
 */
import type { ViewerFrameRateLimit } from '#graphics/graphics-settings.js';

/** Refresh rates displays commonly run at. An estimate within 3% of one is taken as it. Hertz. */
const commonRates = [24, 30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 170, 180, 200, 240, 280, 360] as const;

/** Intervals kept for the estimate: about one second at 60 Hz. */
const windowSize = 60;

/** Intervals the estimate needs before it is trusted. */
const minimumSamples = 20;

/** Animation frames one measurement runs. */
const measurementFrames = 40;

/** Intervals outside these bounds are not refresh periods (a second callback in one frame, or a stall). Milliseconds. */
const shortestInterval = 2;
const longestInterval = 100;

/** The low percentile of the intervals read as the period: dropped frames only lengthen intervals. */
const periodPercentile = 0.2;

/** @public */
export type DisplayRefresh = Readonly<{
  /** The estimated refresh rate in hertz, or `undefined` until enough frames were seen. */
  hz: () => number | undefined;
  /** Record the time between two consecutive animation-frame callbacks. Milliseconds. */
  observe: (refreshInterval: number) => void;
  /** Run a short burst of animation frames and resolve with the estimate after it. */
  measure: () => Promise<number | undefined>;
  /** Call `listener` whenever the estimate changes. */
  subscribe: (listener: () => void) => () => void;
}>;

/** @public */
export type DisplayRefreshOptions = Readonly<{
  requestFrame?: (callback: (timestamp: number) => void) => number;
}>;

const snapToCommonRate = (hz: number): number => {
  for (const rate of commonRates) {
    if (Math.abs(rate - hz) <= rate * 0.03) {
      return rate;
    }
  }
  return Math.round(hz);
};

/**
 * Create a refresh-rate estimator.
 *
 * @param options - The animation-frame scheduler; the window's by default.
 * @returns The estimator.
 * @public
 */
export function createDisplayRefresh(options: DisplayRefreshOptions = {}): DisplayRefresh {
  const requestFrame = options.requestFrame ?? ((callback) => requestAnimationFrame(callback));
  const intervals: number[] = [];
  const listeners = new Set<() => void>();
  let next = 0;
  let sinceEvaluation = 0;
  let estimate: number | undefined;
  /** An estimate changes only once two evaluations agree, so one burst of stalls does not flip the pacing. */
  let candidate: number | undefined;
  let measuring: Promise<number | undefined> | undefined;

  const evaluate = (isTrusted: boolean): void => {
    sinceEvaluation = 0;
    if (intervals.length < minimumSamples) {
      return;
    }
    const sorted = intervals.toSorted((left, right) => left - right);
    const refreshPeriod = sorted[Math.floor((sorted.length - 1) * periodPercentile)]!;
    const hz = snapToCommonRate(1000 / refreshPeriod);
    if (hz === estimate) {
      candidate = undefined;
      return;
    }
    if (!isTrusted && candidate !== hz) {
      candidate = hz;
      return;
    }
    candidate = undefined;
    estimate = hz;
    for (const listener of listeners) {
      listener();
    }
  };

  const observe = (refreshInterval: number): void => {
    if (!(refreshInterval >= shortestInterval && refreshInterval <= longestInterval)) {
      return;
    }
    intervals[next] = refreshInterval;
    next = (next + 1) % windowSize;
    if (++sinceEvaluation >= minimumSamples) {
      evaluate(estimate === undefined);
    }
  };

  const measure = async (): Promise<number | undefined> => {
    measuring ??= new Promise<number | undefined>((resolve) => {
      let remaining = measurementFrames;
      let previous: number | undefined;
      const step = (timestamp: number): void => {
        if (previous !== undefined) {
          observe(timestamp - previous);
        }
        previous = timestamp;
        if (--remaining > 0) {
          requestFrame(step);
          return;
        }
        evaluate(true);
        measuring = undefined;
        resolve(estimate);
      };
      requestFrame(step);
    });
    return measuring;
  };

  return {
    hz: () => estimate,
    observe,
    measure,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The page's one refresh-rate estimator: every canvas in a window draws on the same display.
 *
 * @public
 */
export const displayRefresh: DisplayRefresh = createDisplayRefresh();

/** The capped frame rate. Hertz. */
const cappedRate = 60;

/**
 * How many display refreshes each paced frame spans: 1 at Native; at 60 fps, the whole divisor whose rate comes
 * closest to 60, the faster one on a tie (85 Hz draws every second refresh, at 42.5; 120 Hz every second; 144 Hz every
 * second, at 72; 165 Hz every third, at 55).
 *
 * @param limit - The frame rate setting.
 * @param hz - The display's refresh rate, if known.
 * @returns The divisor, at least 1.
 * @public
 */
export const frameDivisor = (limit: ViewerFrameRateLimit, hz: number | undefined): number => {
  if (limit === 'native' || hz === undefined) {
    return 1;
  }
  const below = Math.max(1, Math.floor(hz / cappedRate));
  const above = below + 1;
  return Math.abs(hz / above - cappedRate) < Math.abs(hz / below - cappedRate) ? above : below;
};

/**
 * The frame rate a setting gives on a display.
 *
 * @param limit - The frame rate setting.
 * @param hz - The display's refresh rate, if known.
 * @returns Frames a second, or `undefined` when the refresh rate is unknown.
 * @public
 */
export const pacedFrameRate = (limit: ViewerFrameRateLimit, hz: number | undefined): number | undefined =>
  hz === undefined ? undefined : Math.round(hz / frameDivisor(limit, hz));
