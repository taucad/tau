import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fieldLimits } from '@taucad/field-core';

import {
  holdFieldOnScreen,
  quarantineFieldsOnScreen,
  releaseFieldQuarantine,
} from '#graphics/three/materials/field-guards.js';
import type { FieldPresenter } from '#graphics/three/materials/field-presenter.node.js';
import {
  endFieldSession,
  noteFieldDrawing,
  noteFieldFrameDrawn,
  noteFieldFrameTime,
  recordFieldCompile,
  recordFieldRung,
  startFieldCompile,
} from '#graphics/three/materials/field-telemetry.js';
import { clearRendererSpans, rendererSpans } from '#lib/renderer-telemetry.js';

/** The spans recorded so far, as name, start, duration and attributes without the span id. */
const recorded = () =>
  rendererSpans().map(({ name, startTime, duration, detail }) => {
    const { spanId: _spanId, ...attributes } = detail!;
    return { name, startTime, duration, attributes };
  });

/** A stand-in presenter: the spans key their sessions by identity only. */
const newPresenter = (): FieldPresenter => Object.create(null) as FieldPresenter;

describe('field renderer spans', () => {
  let now = 0;

  beforeEach(() => {
    clearRendererSpans();
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearRendererSpans();
  });

  it('should time a presenter from compile to first frame to leaving, with frame time, rung and drawing', () => {
    const presenter = newPresenter();
    const compile = startFieldCompile();
    now = 1040;
    recordFieldCompile(presenter, { ...compile, ok: true, textures: 2 });
    now = 1056;
    noteFieldFrameDrawn(presenter);
    noteFieldFrameDrawn(presenter);
    noteFieldFrameTime(presenter, 10);
    noteFieldFrameTime(presenter, 70);
    recordFieldRung(presenter, { rung: 1, frameMilliseconds: 70, isExhausted: false });
    noteFieldDrawing(presenter, 16);
    noteFieldDrawing(presenter, 17);
    now = 3056;
    endFieldSession(presenter);
    // A presenter's session ends once.
    endFieldSession(presenter);

    expect(recorded()).toEqual([
      {
        name: 'renderer.field-compile',
        startTime: 1000,
        duration: 40,
        attributes: { ok: true, textures: 2, textureBytesUploaded: 0 },
      },
      { name: 'renderer.field-first-frame', startTime: 1000, duration: 56, attributes: {} },
      {
        name: 'renderer.field-governor',
        startTime: 1056,
        duration: 70,
        attributes: { rung: 1, stepCap: fieldLimits.defaultSteps / 2, isExhausted: false },
      },
      {
        name: 'renderer.field-session',
        startTime: 1056,
        duration: 2000,
        attributes: {
          frames: 2,
          meanFrameMilliseconds: 40,
          slowestFrameMilliseconds: 70,
          lowestRung: 1,
          stepCap: fieldLimits.defaultSteps / 2,
          drawingSeconds: 0.033,
          textureBytesUploaded: 0,
        },
      },
    ]);
  });

  it('should record a refused compile and no session for it', () => {
    const presenter = newPresenter();
    recordFieldCompile(presenter, { ...startFieldCompile(), ok: false, textures: 0 });
    noteFieldFrameDrawn(presenter);
    endFieldSession(presenter);

    expect(recorded().map(({ name, attributes }) => ({ name, attributes }))).toEqual([
      { name: 'renderer.field-compile', attributes: { ok: false, textures: 0, textureBytesUploaded: 0 } },
    ]);
  });

  it('should record a quarantine with the loss reason and module count, and its release, never a module hash', () => {
    const releaseA = holdFieldOnScreen('module-a');
    const releaseB = holdFieldOnScreen('module-b');
    quarantineFieldsOnScreen('unknown');
    releaseFieldQuarantine('module-a');
    releaseFieldQuarantine('module-b');
    releaseA();
    releaseB();
    // Nothing on screen: nothing to quarantine and nothing recorded.
    quarantineFieldsOnScreen('unknown');

    expect(recorded().map(({ name, attributes }) => ({ name, attributes }))).toEqual([
      { name: 'renderer.field-quarantine', attributes: { reason: 'unknown', modules: 2 } },
      { name: 'renderer.field-quarantine-release', attributes: {} },
      { name: 'renderer.field-quarantine-release', attributes: {} },
    ]);
    expect(JSON.stringify(rendererSpans())).not.toContain('module-');
  });
});
