import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fieldFrameBudgetMilliseconds,
  fieldStepRungs,
  fieldStepShare,
  governFieldFrame,
  holdFieldOnScreen,
  initialFieldGovernor,
  isFieldQuarantined,
  listenFieldQuarantine,
  needsFieldRestFrame,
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

  it('should report the budget missed at the lowest rung, and stay there', () => {
    const lowest = frames(initialFieldGovernor, [slow, slow, slow, slow]);
    expect(lowest).toMatchObject({ rung: fieldStepRungs.length - 1, isExhausted: false });
    const exhausted = frames(lowest, [slow, slow]);
    expect(exhausted.isExhausted).toBe(true);
    expect(
      frames(
        exhausted,
        Array.from({ length: 100 }, () => fast),
      ),
    ).toBe(exhausted);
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

describe('field frame at rest', () => {
  it('should march a moving frame at the rung and the frame at rest at the full cap', () => {
    const lowest = frames(initialFieldGovernor, [slow, slow, slow, slow]);

    expect(fieldStepShare(lowest, false)).toBe(fieldStepRungs.at(-1));
    expect(fieldStepShare(lowest, true)).toBe(1);
    expect(fieldStepShare({ ...lowest, isExhausted: true }, true)).toBe(1);
  });

  it('should ask for a frame at rest after a frame below the full cap only', () => {
    const lowered = frames(initialFieldGovernor, [slow, slow]);

    expect(needsFieldRestFrame(lowered, false)).toBe(true);
    // The frame at rest does not ask again, and a frame at the full cap is already complete.
    expect(needsFieldRestFrame(lowered, true)).toBe(false);
    expect(needsFieldRestFrame(initialFieldGovernor, false)).toBe(false);
  });
});
