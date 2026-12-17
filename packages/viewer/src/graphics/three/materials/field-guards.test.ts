import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fieldFrameBudgetMilliseconds,
  fieldFramesToClearExhausted,
  fieldGovernorQuietMilliseconds,
  fieldStepRungs,
  governFieldFrame,
  holdFieldOnScreen,
  initialFieldGovernor,
  isFieldFrameGoverned,
  isFieldQuarantined,
  listenFieldQuarantine,
  quarantineFieldsOnScreen,
  releaseFieldQuarantine,
} from '#graphics/three/materials/field-guards.js';
import type { FieldGovernor } from '#graphics/three/materials/field-guards.js';

const slow = fieldFrameBudgetMilliseconds + 1;
const fast = fieldFrameBudgetMilliseconds / 8;

const frames = (state: FieldGovernor, milliseconds: readonly number[]): FieldGovernor => {
  let next = state;
  for (const each of milliseconds) {
    next = governFieldFrame(next, each);
  }
  return next;
};

describe('field quarantine', () => {
  afterEach(() => {
    releaseFieldQuarantine('a');
    releaseFieldQuarantine('b');
  });

  it('should quarantine the modules on screen when the device is lost, and nothing that had left', () => {
    const releaseA = holdFieldOnScreen('a');
    const releaseB = holdFieldOnScreen('b');
    releaseB();
    const listener = vi.fn();
    const stop = listenFieldQuarantine(listener);

    quarantineFieldsOnScreen('unknown');
    expect(isFieldQuarantined('a')).toBe(true);
    expect(isFieldQuarantined('b')).toBe(false);
    expect(listener).toHaveBeenCalledOnce();

    // Only a person's choice draws it again.
    releaseFieldQuarantine('a');
    expect(isFieldQuarantined('a')).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    releaseA();
  });

  it('should keep a module held while any presenter of it is on screen', () => {
    const first = holdFieldOnScreen('a');
    const second = holdFieldOnScreen('a');
    first();
    first();
    quarantineFieldsOnScreen('unknown');
    expect(isFieldQuarantined('a')).toBe(true);
    second();
  });
});

describe('field frame governor', () => {
  it('should step down a rung after two frames over budget, not one', () => {
    expect(frames(initialFieldGovernor, [slow]).rung).toBe(0);
    expect(frames(initialFieldGovernor, [slow, fast, slow]).rung).toBe(0);
    expect(frames(initialFieldGovernor, [slow, slow]).rung).toBe(1);
    expect(fieldStepRungs[1]).toBe(0.5);
  });

  it('should report the budget missed at the lowest rung', () => {
    const lowest = frames(initialFieldGovernor, [slow, slow, slow, slow]);
    expect(lowest).toMatchObject({ rung: fieldStepRungs.length - 1, isExhausted: false });
    expect(frames(lowest, [slow, slow]).isExhausted).toBe(true);
  });

  // Acceptance review bug B3: the exhausted state was sticky. Rows: frames after exhaustion -> whether it still holds.
  const exhausted = frames(initialFieldGovernor, [slow, slow, slow, slow, slow, slow]);
  const run = (length: number, milliseconds: number): number[] => Array.from({ length }, () => milliseconds);
  it.each([
    { frames: [], isExhausted: true, label: 'no frames' },
    { frames: run(fieldFramesToClearExhausted - 1, fast), isExhausted: true, label: 'one fast frame short of the run' },
    { frames: run(fieldFramesToClearExhausted, fast), isExhausted: false, label: 'a run of fast frames' },
    {
      frames: run(fieldFramesToClearExhausted, fieldFrameBudgetMilliseconds),
      isExhausted: false,
      label: 'a run of frames exactly at the budget',
    },
    {
      frames: [...run(fieldFramesToClearExhausted - 1, fast), slow, ...run(fieldFramesToClearExhausted - 1, fast)],
      isExhausted: true,
      label: 'a slow frame that restarts the run',
    },
    {
      frames: [...run(fieldFramesToClearExhausted - 1, fast), slow, ...run(fieldFramesToClearExhausted, fast)],
      isExhausted: false,
      label: 'a full run after the slow frame',
    },
    { frames: run(100, slow), isExhausted: true, label: 'only slow frames' },
  ])('should leave the exhausted state only after a run of in-budget frames: $label', (row) => {
    expect(exhausted.isExhausted).toBe(true);
    expect(frames(exhausted, row.frames).isExhausted).toBe(row.isExhausted);
  });

  it('should exhaust again after clearing when two more frames miss the budget, at the lowest rung', () => {
    const cleared = frames(exhausted, run(fieldFramesToClearExhausted, fast));
    expect(cleared).toEqual({ rung: fieldStepRungs.length - 1, slowFrames: 0, fastFrames: 0, isExhausted: false });
    expect(frames(cleared, [slow]).isExhausted).toBe(false);
    expect(frames(cleared, [slow, slow]).isExhausted).toBe(true);
  });

  it('should time no frame within the quiet window after a start or a resize', () => {
    expect(isFieldFrameGoverned(1000, 1000)).toBe(false);
    expect(isFieldFrameGoverned(1000 + fieldGovernorQuietMilliseconds - 1, 1000)).toBe(false);
    expect(isFieldFrameGoverned(1000 + fieldGovernorQuietMilliseconds, 1000)).toBe(true);
  });

  it('should step back up after a long run of fast frames', () => {
    const lowered = frames(initialFieldGovernor, [slow, slow]);
    expect(
      frames(
        lowered,
        Array.from({ length: 59 }, () => fast),
      ).rung,
    ).toBe(1);
    expect(
      frames(
        lowered,
        Array.from({ length: 60 }, () => fast),
      ).rung,
    ).toBe(0);
    // A frame within budget but not fast keeps the rung and restarts the count.
    expect(frames(lowered, [...Array.from({ length: 59 }, () => fast), fieldFrameBudgetMilliseconds, fast]).rung).toBe(
      1,
    );
  });

  it('should keep the same state object while nothing changes', () => {
    expect(governFieldFrame(initialFieldGovernor, fast)).toBe(initialFieldGovernor);
  });
});

describe('field step cap', () => {
  it('should never let the frame governor change the step cap', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../react/field-mesh.tsx'), 'utf8');
    const calls = [...source.matchAll(/setStepShare\(([^)]*)\)/gu)].map((match) => match[1]);

    expect(calls).toEqual(['1']);
  });
});
