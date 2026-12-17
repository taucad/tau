/**
 * The field presenter's renderer spans (blueprint section 4.9): compile time, first-frame time, frame time and the
 * march step cap at the governor's rung, texture bytes uploaded, seconds of continuous drawing, and quarantine after a
 * lost device (recorded where the quarantine happens, in `field-guards.ts`). The performance blueprint's FP-0 adds the
 * trace time (GPU time of the passes that marched the field) with the method that measured it, the trace's resolution
 * scale and the marches per frame. Each span is closed and recorded once per event; nothing is recorded per frame.
 * Spans carry counts and timings only, never a module hash, source or value.
 */

import { fieldLimits } from '@taucad/field-core';

import type { FieldFrameTiming, FieldTimingMethod } from '#graphics/three/materials/field-frame-timing.js';
import { readFieldTextureBytesUploaded } from '#graphics/three/materials/field-presenter.node.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import { recordRendererSpan } from '#lib/renderer-telemetry.js';
import { fieldTraceScale } from '#graphics/three/materials/field-guards.js';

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
  timing: FieldTimingMethod | undefined;
  traceMilliseconds: number;
  slowestTraceMilliseconds: number;
  scale: number;
  marches: number;
  mostMarches: number;
};

const sessions = new WeakMap<FieldPresenter, FieldSession>();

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
      timing: undefined,
      traceMilliseconds: 0,
      slowestTraceMilliseconds: 0,
      scale: 0,
      marches: 0,
      mostMarches: 0,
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
 * Note one measured frame, as the frame governor's clock measured it: its GPU time, the trace time, the trace's
 * resolution scale and the marches it drew.
 *
 * @param presenter - The presenter on screen.
 * @param frame - The frame's timing and the scale its trace ran at.
 * @public
 */
export const noteFieldFrameTime = (
  presenter: FieldPresenter,
  frame: Pick<FieldFrameTiming, 'method' | 'frameMilliseconds' | 'traceMilliseconds' | 'marches'> &
    Readonly<{ scale: number }>,
): void => {
  const session = sessions.get(presenter);
  if (session === undefined) {
    return;
  }
  session.frames += 1;
  session.frameMilliseconds += frame.frameMilliseconds;
  session.slowestFrameMilliseconds = Math.max(session.slowestFrameMilliseconds, frame.frameMilliseconds);
  session.timing = frame.method;
  session.traceMilliseconds += frame.traceMilliseconds;
  session.slowestTraceMilliseconds = Math.max(session.slowestTraceMilliseconds, frame.traceMilliseconds);
  session.scale += frame.scale;
  session.marches += frame.marches;
  session.mostMarches = Math.max(session.mostMarches, frame.marches);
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
 * Record a governor change (`renderer.field-governor`): the new rung, its march step cap, the trace time that caused
 * it with the method that measured it, the trace's scale, and whether the governor is exhausted (set, or cleared by a
 * run of frames within budget).
 *
 * @param presenter - The presenter on screen.
 * @param change - The rung, the measured trace time, its method and scale, and whether the governor is exhausted.
 * @public
 */
export const recordFieldRung = (
  presenter: FieldPresenter,
  change: Readonly<{
    rung: number;
    frameMilliseconds: number;
    isExhausted: boolean;
    timing: FieldTimingMethod;
    scale: number;
  }>,
): void => {
  const session = sessions.get(presenter);
  if (session !== undefined) {
    session.lowestRung = Math.max(session.lowestRung, change.rung);
  }
  recordRendererSpan('renderer.field-governor', {
    startTime: performance.now(),
    duration: change.frameMilliseconds,
    attributes: {
      rung: change.rung,
      stepCap: fieldLimits.defaultSteps,
      isExhausted: change.isExhausted,
      timing: change.timing,
      traceMilliseconds: change.frameMilliseconds,
      scale: change.scale,
    },
  });
};

/**
 * Record a presenter's time on screen as it leaves (`renderer.field-session`): frames timed, their mean and slowest
 * GPU time, the mean and slowest trace time and the method that measured them, the mean trace scale, the mean and most
 * marches per frame, the lowest rung and its step cap, seconds of continuous drawing and texel bytes uploaded by later
 * adopts.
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
      stepCap: fieldLimits.defaultSteps,
      drawingSeconds: session.drawingMilliseconds / 1000,
      textureBytesUploaded: readFieldTextureBytesUploaded() - session.textureBytesAtStart,
      ...(session.timing === undefined ? {} : { timing: session.timing }),
      traceMilliseconds: session.frames === 0 ? 0 : session.traceMilliseconds / session.frames,
      slowestTraceMilliseconds: session.slowestTraceMilliseconds,
      scale: session.frames === 0 ? fieldTraceScale : session.scale / session.frames,
      marchesPerFrame: session.frames === 0 ? 0 : session.marches / session.frames,
      mostMarchesPerFrame: session.mostMarches,
    },
  });
};
