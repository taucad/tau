import { describe, expect, it, vi } from 'vitest';
import { createDisplayRefresh, frameDivisor, pacedFrameRate } from '#graphics/three/display-refresh.js';
import { createFramePacer } from '#graphics/three/frame-pacer.js';

vi.mock('@react-three/fiber', () => ({ addEffect: () => () => undefined }));

/** Simulates a display: each refresh runs the animation-frame callbacks queued before it. */
const display = (hz: number) => {
  let queue: Array<(timestamp: number) => void> = [];
  let refreshes = 0;
  const requestFrame = (callback: (timestamp: number) => void): number => queue.push(callback);
  return {
    requestFrame,
    cancelFrame: () => {
      queue = [];
    },
    /** Runs one refresh and returns its timestamp. */
    refresh(): number {
      const timestamp = ++refreshes * (1000 / hz);
      const due = queue;
      queue = [];
      for (const callback of due) {
        callback(timestamp);
      }
      return timestamp;
    },
  };
};

describe('frame pacing', () => {
  it.each([
    [60, 1, 60],
    [75, 1, 75],
    [85, 2, 43],
    [90, 2, 45],
    [120, 2, 60],
    [144, 2, 72],
    [165, 3, 55],
    [240, 4, 60],
  ])('should draw a 60 fps cap on %s Hz every %s refreshes, at %s fps', (hz, divisor, rate) => {
    expect(frameDivisor('60', hz)).toBe(divisor);
    expect(pacedFrameRate('60', hz)).toBe(rate);
    expect(frameDivisor('native', hz)).toBe(1);
    expect(pacedFrameRate('native', hz)).toBe(hz);
  });

  it('should draw on every refresh when the refresh rate is unknown', () => {
    expect(frameDivisor('60', undefined)).toBe(1);
    expect(pacedFrameRate('60', undefined)).toBeUndefined();
  });

  it.each([2, 3, 4])('should ask the render loop once per %s refreshes, never twice between', (divisor) => {
    const screen = display(144);
    const refresh = createDisplayRefresh();
    const pacer = createFramePacer({ ...screen, refresh });
    const invalidate = vi.fn();
    pacer.request(divisor, 0, invalidate);
    pacer.request(divisor, 0, invalidate);
    for (let wait = 1; wait < divisor - 1; wait++) {
      screen.refresh();
      expect(invalidate).not.toHaveBeenCalled();
    }
    screen.refresh();
    expect(invalidate).toHaveBeenCalledOnce();
    screen.refresh();
    expect(invalidate).toHaveBeenCalledOnce();
  });

  it('should ask for the next refresh directly at a divisor of 1, and drop a pending wait on cancel', () => {
    const screen = display(120);
    const pacer = createFramePacer({ ...screen, refresh: createDisplayRefresh() });
    const invalidate = vi.fn();
    pacer.request(1, 0, invalidate);
    expect(invalidate).toHaveBeenCalledOnce();
    invalidate.mockClear();
    pacer.request(3, 0, invalidate);
    pacer.cancel();
    screen.refresh();
    screen.refresh();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('should tell the refresh estimate the period it waits out', () => {
    const screen = display(144);
    const refresh = createDisplayRefresh();
    const pacer = createFramePacer({ ...screen, refresh });
    let frameTime = 0;
    for (let frame = 0; frame < 30; frame++) {
      pacer.request(2, frameTime, () => undefined);
      screen.refresh();
      frameTime = screen.refresh();
    }
    expect(refresh.hz()).toBe(144);
  });
});
