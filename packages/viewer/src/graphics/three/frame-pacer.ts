/**
 * Paces a self-driven animation (kinematic playback) on the display's refresh: a frame on every `divisor`-th refresh,
 * never between two. A timer cannot do this: it is not locked to the refresh, so on a 144 Hz display a 60 fps timer
 * alternates 72 and 48 frames a second, and on 75 Hz any late callback halves the rate. Only whole divisors pace
 * evenly.
 */
import { addEffect } from '@react-three/fiber';
import { displayRefresh } from '#graphics/three/display-refresh.js';
import type { DisplayRefresh } from '#graphics/three/display-refresh.js';

let frameTimestamp: number | undefined;
let timestampUsers = 0;
let removeTimestampEffect: (() => void) | undefined;

/**
 * Follow the render loop's animation-frame timestamp, so motion is stepped by refresh time rather than by when a
 * frame's callbacks happen to run.
 *
 * @returns Stops following it once every caller has.
 * @public
 */
export function retainFrameTimestamps(): () => void {
  if (timestampUsers++ === 0) {
    removeTimestampEffect = addEffect((timestamp) => {
      frameTimestamp = timestamp;
    });
  }
  let isReleased = false;
  return () => {
    if (isReleased) {
      return;
    }
    isReleased = true;
    if (--timestampUsers === 0) {
      removeTimestampEffect?.();
      removeTimestampEffect = undefined;
      frameTimestamp = undefined;
    }
  };
}

/**
 * The current render-loop frame's animation-frame timestamp, or the time now when none is followed.
 *
 * @returns Milliseconds on the `performance.now()` clock.
 * @public
 */
export const readFrameTimestamp = (): number => frameTimestamp ?? performance.now();

/** @public */
export type FramePacer = Readonly<{
  /**
   * From inside a frame at `frameTime`, request the frame `divisor` refreshes later. A request while one is pending
   * does nothing.
   */
  request: (divisor: number, frameTime: number, invalidate: () => void) => void;
  /** Drop a pending request. */
  cancel: () => void;
}>;

/** @public */
export type FramePacerOptions = Readonly<{
  requestFrame?: (callback: (timestamp: number) => void) => number;
  cancelFrame?: (handle: number) => void;
  refresh?: DisplayRefresh;
}>;

/**
 * Create a pacer. A divisor of 1 asks the render loop for its next frame directly. A larger one waits out the
 * refreshes between on animation frames, which also tell the refresh-rate estimate the display's period, then asks.
 *
 * @param options - The animation-frame scheduler and the estimate to feed; the window's by default.
 * @returns The pacer.
 * @public
 */
export function createFramePacer(options: FramePacerOptions = {}): FramePacer {
  const requestFrame = options.requestFrame ?? ((callback) => requestAnimationFrame(callback));
  const cancelFrame =
    options.cancelFrame ??
    ((handle) => {
      cancelAnimationFrame(handle);
    });
  const refresh = options.refresh ?? displayRefresh;
  let pending: number | undefined;
  return {
    request(divisor, frameTime, invalidate) {
      if (pending !== undefined) {
        return;
      }
      if (divisor <= 1) {
        invalidate();
        return;
      }
      // The render loop draws on the refresh after the one that asks, so the last of `divisor - 1` waits asks.
      let waits = divisor - 1;
      let previous = frameTime;
      const wait = (timestamp: number): void => {
        refresh.observe(timestamp - previous);
        previous = timestamp;
        if (--waits > 0) {
          pending = requestFrame(wait);
          return;
        }
        pending = undefined;
        invalidate();
      };
      pending = requestFrame(wait);
    },
    cancel() {
      if (pending !== undefined) {
        cancelFrame(pending);
        pending = undefined;
      }
    },
  };
}
