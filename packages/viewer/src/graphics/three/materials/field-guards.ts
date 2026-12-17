/**
 * The field presenter's guards (blueprint sections 4.4 and 4.11): quarantine after a lost GPU device, and the frame
 * governor that trades march steps for time.
 *
 * Quarantine is page-wide, like the WebGPU loss record in `graphics-backend.ts`: a module that was on screen when the
 * device was lost may have caused it, and every viewer on the page would draw it again on the next device. Only a
 * person's explicit choice presents it again.
 */

import { recordRendererSpan } from '#lib/renderer-telemetry.js';

/** Module hashes drawn on some canvas now, with how many presenters hold each. */
const onScreen = new Map<string, number>();
const quarantined = new Set<string>();
const listeners = new Set<() => void>();

const notify = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

/**
 * Record that a presenter of `moduleHash` is on screen until the returned release runs.
 *
 * @param moduleHash - The module on screen.
 * @returns The release.
 * @public
 */
export function holdFieldOnScreen(moduleHash: string): () => void {
  onScreen.set(moduleHash, (onScreen.get(moduleHash) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    const count = (onScreen.get(moduleHash) ?? 1) - 1;
    if (count > 0) {
      onScreen.set(moduleHash, count);
    } else {
      onScreen.delete(moduleHash);
    }
  };
}

/**
 * Quarantine every module on screen: the GPU device was lost while they were drawn. Records `renderer.field-quarantine`
 * with the loss reason and the number of modules (blueprint section 4.9).
 *
 * @param reason - The reason the browser gave for the loss (`GPUDeviceLostInfo.reason`).
 * @public
 */
export function quarantineFieldsOnScreen(reason: string): void {
  if (onScreen.size === 0) {
    return;
  }
  for (const moduleHash of onScreen.keys()) {
    quarantined.add(moduleHash);
  }
  recordRendererSpan('renderer.field-quarantine', {
    startTime: performance.now(),
    duration: 0,
    attributes: { reason, modules: onScreen.size },
  });
  notify();
}

/**
 * Whether a module is quarantined.
 *
 * @param moduleHash - The module.
 * @returns `true` when it must not be presented without a person's choice.
 * @public
 */
export function isFieldQuarantined(moduleHash: string): boolean {
  return quarantined.has(moduleHash);
}

/**
 * Present a quarantined module again, at a person's request.
 *
 * @param moduleHash - The module.
 * @public
 */
export function releaseFieldQuarantine(moduleHash: string): void {
  if (quarantined.delete(moduleHash)) {
    recordRendererSpan('renderer.field-quarantine-release', { startTime: performance.now(), duration: 0 });
    notify();
  }
}

/**
 * Listen for quarantine changes, in the shape `useSyncExternalStore` takes.
 *
 * @param listener - Called after each change.
 * @returns The stop function.
 * @public
 */
export function listenFieldQuarantine(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The governor's rungs. They count how far the frame time is over budget; the last rung that still misses it pauses
 * the clock and reports `RESOURCE_LIMIT`. No rung changes the step cap: a ray's budget never depends on the frame time,
 * so a slow frame draws the same surface as a fast one (owner ruling 2026-12-16). Which lever a rung will apply
 * (render resolution or nothing) waits on hardware measurements. The values are the step shares the rungs applied
 * before, kept so the coverage rows can still march at those caps.
 *
 * @public
 */
export const fieldStepRungs = [1, 0.5, 0.25] as const;

/**
 * Milliseconds of GPU work one field frame may take before the governor steps down.
 *
 * @public
 */
export const fieldFrameBudgetMilliseconds = 50;

/**
 * The share of the display interval the field's trace may take once the governor holds the display rate (blueprint
 * section 2, "Budget"): the rest is the scene pass and post-processing. Work package FP-0 only reports it (the bench and
 * the telemetry); the governor still exhausts at {@link fieldFrameBudgetMilliseconds} until FP-3 gives it the scale
 * lever, because without a lever a tighter budget would only pause the clock sooner.
 *
 * @public
 */
export const fieldFrameBudgetShare = 0.6;

/**
 * The trace's resolution scale per side. FP-0 measures and reports it; the trace still runs at full resolution, so it
 * is always 1 until FP-3 makes it the governor's lever.
 *
 * @public
 */
export const fieldTraceScale = 1;

/**
 * Consecutive frames within budget that clear an exhausted governor (acceptance review bug B3): the `RESOURCE_LIMIT`
 * issue clears and frames are governed again. Within budget, not fast: a field that recovered only to the edge of the
 * budget clears too, and two more frames over it exhaust it again.
 *
 * @public
 */
export const fieldFramesToClearExhausted = 30;

/**
 * Milliseconds after a presenter starts drawing or the canvas resizes during which the governor times nothing: those
 * frames carry pipeline builds and target reallocations, not the field's steady cost (acceptance review bug B3).
 *
 * @public
 */
export const fieldGovernorQuietMilliseconds = 500;

/** Consecutive frames over budget that step down a rung. */
const slowFramesToStepDown = 2;
/** Consecutive frames under a quarter of the budget that step back up. */
const fastFramesToStepUp = 60;

/**
 * The frame governor's state for one module.
 *
 * @public
 */
export type FieldGovernor = Readonly<{
  /** Index into {@link fieldStepRungs}. */
  rung: number;
  slowFrames: number;
  /** Fast frames toward the next rung up; while exhausted, frames within budget toward clearing it. */
  fastFrames: number;
  /**
   * The lowest rung missed the budget: the clock pauses and the module reports `RESOURCE_LIMIT`, until
   * {@link fieldFramesToClearExhausted} consecutive frames within budget clear it.
   */
  isExhausted: boolean;
}>;

/**
 * A governor at the full step cap.
 *
 * @public
 */
export const initialFieldGovernor: FieldGovernor = { rung: 0, slowFrames: 0, fastFrames: 0, isExhausted: false };

/**
 * An exhausted governor after one measured frame: a run of frames within budget clears it, any slow frame restarts it.
 *
 * @param state - The exhausted governor.
 * @param frameMilliseconds - The frame's trace time.
 * @returns The governor after it.
 */
const governExhaustedFrame = (state: FieldGovernor, frameMilliseconds: number): FieldGovernor => {
  if (frameMilliseconds > fieldFrameBudgetMilliseconds) {
    return state.fastFrames === 0 && state.slowFrames === 0 ? state : { ...state, slowFrames: 0, fastFrames: 0 };
  }
  const fastFrames = state.fastFrames + 1;
  return fastFrames < fieldFramesToClearExhausted
    ? { ...state, slowFrames: 0, fastFrames }
    : { ...state, slowFrames: 0, fastFrames: 0, isExhausted: false };
};

/**
 * The governor after one measured frame. Pure.
 *
 * @param state - The governor before the frame.
 * @param frameMilliseconds - The GPU time of the passes that marched the field in the frame.
 * @returns The governor after it.
 * @public
 */
export function governFieldFrame(state: FieldGovernor, frameMilliseconds: number): FieldGovernor {
  if (state.isExhausted) {
    return governExhaustedFrame(state, frameMilliseconds);
  }
  if (frameMilliseconds > fieldFrameBudgetMilliseconds) {
    const slowFrames = state.slowFrames + 1;
    if (slowFrames < slowFramesToStepDown) {
      return { ...state, slowFrames, fastFrames: 0 };
    }
    const isLast = state.rung === fieldStepRungs.length - 1;
    return isLast
      ? { ...state, slowFrames: 0, fastFrames: 0, isExhausted: true }
      : { rung: state.rung + 1, slowFrames: 0, fastFrames: 0, isExhausted: false };
  }
  if (frameMilliseconds < fieldFrameBudgetMilliseconds / 4 && state.rung > 0) {
    const fastFrames = state.fastFrames + 1;
    return fastFrames < fastFramesToStepUp
      ? { ...state, slowFrames: 0, fastFrames }
      : { rung: state.rung - 1, slowFrames: 0, fastFrames: 0, isExhausted: false };
  }
  return state.slowFrames === 0 && state.fastFrames === 0 ? state : { ...state, slowFrames: 0, fastFrames: 0 };
}

/**
 * Whether the governor times a frame drawn at `now`: not within {@link fieldGovernorQuietMilliseconds} of the
 * presenter's first frame or the canvas's last resize. Pure.
 *
 * @param now - When the frame was drawn (`performance.now()`).
 * @param quietSince - When the presenter started drawing or the canvas last resized, whichever is later.
 * @returns `true` when the frame's time feeds the governor.
 * @public
 */
export const isFieldFrameGoverned = (now: number, quietSince: number): boolean =>
  now - quietSince >= fieldGovernorQuietMilliseconds;
