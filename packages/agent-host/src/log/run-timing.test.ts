import { describe, expect, it } from 'vitest';
import { runTimingScaleOf } from '#log/run-timing.js';

describe('runTimingScaleOf', () => {
  it('should take a factor in (0, 1]', () => {
    expect(runTimingScaleOf('0.05')).toBe(0.05);
    expect(runTimingScaleOf('1')).toBe(1);
  });

  it('should treat anything else as 1, so the bounds can only shrink', () => {
    for (const raw of [undefined, '', '0', '-1', '2', 'fast', 'NaN']) {
      expect(runTimingScaleOf(raw)).toBe(1);
    }
  });
});
