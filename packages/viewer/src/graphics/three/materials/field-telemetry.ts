/**
 * The field presenter's renderer spans (blueprint section 4.9): compile time, first-frame time, frame time and the
 * march step cap at the governor's rung, texture bytes uploaded, seconds of continuous drawing, and quarantine after a
 * lost device (recorded where the
 * quarantine happens, in `field-guards.ts`). Each span is closed and recorded once per event; nothing is recorded per frame. Spans carry counts and
 * timings only, never a module hash, source or value.
 */

import { fieldLimits } from '@taucad/field-core';

import { fieldStepRungs } from '#graphics/three/materials/field-guards.js';
import { readFieldTextureBytesUploaded } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import { recordRendererSpan } from '#lib/renderer-telemetry.js';

/** One presenter's time on screen, summed until it leaves. */
type FieldSession = {
  readonly compileStartedAt: number;
  firstFrameAt: number | undefined;
  frames: number;
  frameMilliseconds: number;
  slowestFrameMilliseconds: number;
  drawingMilliseconds: number;
  lowestRung: number;
  textureBytesAtStart: number;
};

const sessions = new WeakMap<FieldPresenter, FieldSession>();

/**
 * The march step cap a rung allows, for the host's default cap.
 *
 * @param rung - Index into the governor's rungs.
 * @returns Steps per ray.
 */
const stepCapAt = (rung: number): number =>
  Math.max(1, Math.round(fieldLimits.defaultSteps * (fieldStepRungs[rung] ?? 1)));

/**
 * Begin timing a presenter's compile.
 *
 * @returns A token that {@link recordFieldCompile} closes.
 * @public
 */
export const startFieldCompile = (): Readonly<{ startedAt: number; textureBytes: number }> => ({
  startedAt: performance.now(),
  textureBytes: readFieldTextureBytesUploaded(),
});

/**
 * Record a compile once the GPU has given its verdict (`renderer.field-compile`): its duration, whether the module was
 * accepted, its texture count and the texel bytes uploaded meanwhile. An accepted presenter's session starts here.
 *
 * @param presenter - The presenter that was compiled.
 * @param compile - The token from {@link startFieldCompile}, the verdict and the program's texture count.
 * @public
 */
export const recordFieldCompile = (
  presenter: FieldPresenter,
  compile: Readonly<{ startedAt: number; textureBytes: number; ok: boolean; textures: number }>,
): void => {
  const now = performance.now();
  recordRendererSpan('renderer.field-compile', {
    startTime: compile.startedAt,
    duration: now - compile.startedAt,
    attributes: {
      ok: compile.ok,
      textures: compile.textures,
      textureBytesUploaded: readFieldTextureBytesUploaded() - compile.textureBytes,
    },
  });
  if (compile.ok) {
    sessions.set(presenter, {
      compileStartedAt: compile.startedAt,
      firstFrameAt: undefined,
      frames: 0,
      frameMilliseconds: 0,
      slowestFrameMilliseconds: 0,
      drawingMilliseconds: 0,
      lowestRung: 0,
      textureBytesAtStart: readFieldTextureBytesUploaded(),
    });
  }
};

/**
 * Note a frame that draws the presenter. The first records `renderer.field-first-frame`, timed from the start of its
 * compile.
 *
 * @param presenter - The presenter on screen.
 * @public
 */
export const noteFieldFrameDrawn = (presenter: FieldPresenter): void => {
  const session = sessions.get(presenter);
  if (session === undefined || session.firstFrameAt !== undefined) {
    return;
  }
  const now = performance.now();
  session.firstFrameAt = now;
  recordRendererSpan('renderer.field-first-frame', {
    startTime: session.compileStartedAt,
    duration: now - session.compileStartedAt,
  });
};

/**
 * Note the GPU time of one frame, as the frame governor measured it.
 *
 * @param presenter - The presenter on screen.
 * @param milliseconds - The frame's GPU time.
 * @public
 */
export const noteFieldFrameTime = (presenter: FieldPresenter, milliseconds: number): void => {
  const session = sessions.get(presenter);
  if (session === undefined) {
    return;
  }
  session.frames += 1;
  session.frameMilliseconds += milliseconds;
  session.slowestFrameMilliseconds = Math.max(session.slowestFrameMilliseconds, milliseconds);
};

/**
 * Note wall-clock time the field drew without pause because its clock played.
 *
 * @param presenter - The presenter on screen.
 * @param milliseconds - Time since the previous running frame.
 * @public
 */
export const noteFieldDrawing = (presenter: FieldPresenter, milliseconds: number): void => {
  const session = sessions.get(presenter);
  if (session !== undefined) {
    session.drawingMilliseconds += milliseconds;
  }
};

/**
 * Record a governor rung change (`renderer.field-governor`): the new rung, its march step cap, the frame time that
 * caused it and whether the lowest rung missed the budget.
 *
 * @param presenter - The presenter on screen.
 * @param change - The rung, the measured frame time and whether the governor is exhausted.
 * @public
 */
export const recordFieldRung = (
  presenter: FieldPresenter,
  change: Readonly<{ rung: number; frameMilliseconds: number; isExhausted: boolean }>,
): void => {
  const session = sessions.get(presenter);
  if (session !== undefined) {
    session.lowestRung = Math.max(session.lowestRung, change.rung);
  }
  recordRendererSpan('renderer.field-governor', {
    startTime: performance.now(),
    duration: change.frameMilliseconds,
    attributes: { rung: change.rung, stepCap: stepCapAt(change.rung), isExhausted: change.isExhausted },
  });
};

/**
 * Record a presenter's time on screen as it leaves (`renderer.field-session`): frames timed, their mean and slowest
 * GPU time, the lowest rung and its step cap, seconds of continuous drawing and texel bytes uploaded by later adopts.
 *
 * @param presenter - The presenter leaving the screen.
 * @public
 */
export const endFieldSession = (presenter: FieldPresenter): void => {
  const session = sessions.get(presenter);
  sessions.delete(presenter);
  if (session?.firstFrameAt === undefined) {
    return;
  }
  const now = performance.now();
  recordRendererSpan('renderer.field-session', {
    startTime: session.firstFrameAt,
    duration: now - session.firstFrameAt,
    attributes: {
      frames: session.frames,
      meanFrameMilliseconds: session.frames === 0 ? 0 : session.frameMilliseconds / session.frames,
      slowestFrameMilliseconds: session.slowestFrameMilliseconds,
      lowestRung: session.lowestRung,
      stepCap: stepCapAt(session.lowestRung),
      drawingSeconds: session.drawingMilliseconds / 1000,
      textureBytesUploaded: readFieldTextureBytesUploaded() - session.textureBytesAtStart,
    },
  });
};
