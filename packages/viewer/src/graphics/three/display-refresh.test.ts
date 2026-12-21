import { describe, expect, it } from 'vitest';
import { createDisplayRefresh } from '#graphics/three/display-refresh.js';

const feed = (refresh: ReturnType<typeof createDisplayRefresh>, intervals: readonly number[]): void => {
  for (const refreshInterval of intervals) {
    refresh.observe(refreshInterval);
  }
};

describe('createDisplayRefresh', () => {
  it('should read 120 Hz through dropped frames, which only lengthen intervals', () => {
    const refresh = createDisplayRefresh();
    const refreshPeriod = 1000 / 120;
    feed(
      refresh,
      Array.from({ length: 60 }, (_, index) =>
        index % 10 < 3 ? refreshPeriod * 2 : refreshPeriod + (index % 3) * 0.1,
      ),
    );
    expect(refresh.hz()).toBe(120);
  });

  it('should report what the page gets under an energy saver, and keep an unusual rate as measured', () => {
    const saver = createDisplayRefresh();
    feed(
      saver,
      Array.from({ length: 20 }, () => 1000 / 30),
    );
    expect(saver.hz()).toBe(30);
    const unusual = createDisplayRefresh();
    feed(
      unusual,
      Array.from({ length: 20 }, () => 1000 / 110),
    );
    expect(unusual.hz()).toBe(110);
  });

  it('should change a known rate only once two evaluations agree, and ignore stalls and doubled callbacks', () => {
    const refresh = createDisplayRefresh();
    feed(
      refresh,
      Array.from({ length: 20 }, () => 1000 / 60),
    );
    let changes = 0;
    refresh.subscribe(() => {
      changes++;
    });
    feed(
      refresh,
      Array.from({ length: 20 }, () => 0.5),
    );
    feed(
      refresh,
      Array.from({ length: 20 }, () => 500),
    );
    expect(refresh.hz()).toBe(60);
    feed(
      refresh,
      Array.from({ length: 60 }, () => 1000 / 144),
    );
    expect(refresh.hz()).toBe(144);
    expect(changes).toBe(1);
  });

  it('should measure a burst of animation frames once however many callers ask', async () => {
    const callbacks: Array<(timestamp: number) => void> = [];
    const refresh = createDisplayRefresh({
      requestFrame: (callback) => callbacks.push(callback),
    });
    const first = refresh.measure();
    const second = refresh.measure();
    for (let frame = 0; frame < 40; frame++) {
      callbacks.shift()!(frame * (1000 / 75));
    }
    expect(callbacks).toHaveLength(0);
    await expect(first).resolves.toBe(75);
    await expect(second).resolves.toBe(75);
  });
});
