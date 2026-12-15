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
 * The governor's rungs: the share of the step cap each allows. The last rung that still misses the budget ends the
 * march at the `RESOURCE_LIMIT` issue.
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
 * Milliseconds with no new frame after which a field drawn below the full step cap draws one more frame at the full
 * cap: the governor trades steps for time while the view moves, and the picture that stays on screen is complete.
 *
 * @public
 */
export const fieldRestMilliseconds = 250;

/**
 * The share of the step cap one frame marches with: the governor's rung, or the full cap for the frame drawn once the
 * view comes to rest.
 *
 * @param state - The governor applied to the frame.
 * @param isRestFrame - Whether this is the frame drawn at rest.
 * @returns The share, from 0 to 1.
 * @public
 */
export function fieldStepShare(state: FieldGovernor, isRestFrame: boolean): number {
  return isRestFrame ? 1 : (fieldStepRungs[state.rung] ?? 1);
}

/**
 * Whether a frame drawn with `state` leaves a picture that needs a frame at rest: one below the full step cap.
 *
 * @param state - The governor applied to the frame.
 * @param isRestFrame - Whether the frame was itself the frame at rest.
 * @returns `true` when the view should draw again at the full cap once no frame follows for
 * {@link fieldRestMilliseconds}.
 * @public
 */
export function needsFieldRestFrame(state: FieldGovernor, isRestFrame: boolean): boolean {
  return !isRestFrame && fieldStepShare(state, false) < 1;
}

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
  fastFrames: number;
  /** The lowest rung missed the budget: the clock pauses and the module reports `RESOURCE_LIMIT`. */
  isExhausted: boolean;
}>;

/**
 * A governor at the full step cap.
 *
 * @public
 */
export const initialFieldGovernor: FieldGovernor = { rung: 0, slowFrames: 0, fastFrames: 0, isExhausted: false };

/**
 * The governor after one measured frame. Pure.
 *
 * @param state - The governor before the frame.
 * @param frameMilliseconds - The frame's GPU time.
 * @returns The governor after it.
 * @public
 */
export function governFieldFrame(state: FieldGovernor, frameMilliseconds: number): FieldGovernor {
  if (state.isExhausted) {
    return state;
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
