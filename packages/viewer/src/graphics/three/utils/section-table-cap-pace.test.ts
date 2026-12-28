import { describe, expect, it } from 'vitest';
import { createTableCapPace } from '#graphics/three/utils/section-table-cap-pace.js';

const feed = (pace: ReturnType<typeof createTableCapPace>, times: readonly number[]): void => {
  for (const time of times) {
    pace.add(time);
  }
};

describe('the pace of table caps', () => {
  it('should draw caps in every frame while one slow frame in thirty is all there is', () => {
    const pace = createTableCapPace();
    feed(pace, [...Array.from({ length: 29 }, () => 16), 40]);
    expect(pace.isAtRestOnly()).toBe(false);
  });

  it('should wait for rest once the 95th percentile is over a frame, and stay so until it is reset', () => {
    const pace = createTableCapPace();
    feed(pace, [...Array.from({ length: 28 }, () => 10), 17, 17]);
    expect(pace.isAtRestOnly()).toBe(true);
    feed(
      pace,
      Array.from({ length: 60 }, () => 5),
    );
    expect(pace.isAtRestOnly()).toBe(true);
    pace.reset();
    expect(pace.isAtRestOnly()).toBe(false);
  });

  it('should wait until nothing has moved for a while, however many frames are drawn meanwhile', () => {
    const pace = createTableCapPace();
    expect(pace.waitFor('a', 0)).toBe(0);
    feed(
      pace,
      Array.from({ length: 30 }, () => 40),
    );
    expect(pace.waitFor('b', 1000)).toBe(100);
    expect(pace.waitFor('b', 1016)).toBe(84);
    expect(pace.waitFor('c', 1050)).toBe(100);
    expect(pace.waitFor('c', 1149)).toBe(1);
    expect(pace.waitFor('c', 1150)).toBe(0);
  });
});
