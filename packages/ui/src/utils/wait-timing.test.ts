import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detailDelayMilliseconds,
  indicatorEntranceMilliseconds,
  indicatorDelayMilliseconds,
  indicatorMinimumMilliseconds,
  settledTiming,
  skeletonDelayMilliseconds,
  slowWaitMilliseconds,
  waitingTiming,
  waitPercentAt,
  waitPhaseAt,
  waitProgressTiming,
} from '#utils/wait-timing.js';

describe('the wait timing ladder', () => {
  it('should hold the blueprint constants', () => {
    expect([indicatorDelayMilliseconds, indicatorMinimumMilliseconds, slowWaitMilliseconds]).toEqual([
      300, 500, 10_000,
    ]);
  });

  it('should hold the skeleton mark at 300 ms and the detail mark at 1,000 ms', () => {
    expect([skeletonDelayMilliseconds, detailDelayMilliseconds]).toEqual([300, 1000]);
  });

  it('should hide the indicator at 299 ms and show it at 300 ms', () => {
    expect(waitPhaseAt({ elapsed: 299 })).toBe('hidden');
    expect(waitPhaseAt({ elapsed: 300 })).toBe('shown');
  });

  it('should turn slow at 10,000 ms', () => {
    expect(waitPhaseAt({ elapsed: 9999 })).toBe('shown');
    expect(waitPhaseAt({ elapsed: 10_000 })).toBe('slow');
  });

  it('should never show the indicator for content that arrives at 200 ms', () => {
    for (const elapsed of [0, 200, 299, 300, 800, 12_000]) {
      expect(waitPhaseAt({ elapsed, settledAt: 200 }), `${elapsed} ms`).toBe('hidden');
    }
  });

  it('should keep the indicator to 800 ms for content that arrives at 400 ms', () => {
    expect(waitPhaseAt({ elapsed: 400, settledAt: 400 })).toBe('shown');
    expect(waitPhaseAt({ elapsed: 799, settledAt: 400 })).toBe('shown');
    expect(waitPhaseAt({ elapsed: 800, settledAt: 400 })).toBe('hidden');
  });

  it('should drop a shown indicator at once when it has already served its minimum', () => {
    expect(waitPhaseAt({ elapsed: 900, settledAt: 900 })).toBe('hidden');
    expect(waitPhaseAt({ elapsed: 11_000, settledAt: 11_000 })).toBe('hidden');
  });
});

describe('the indicator timing', () => {
  it('should measure a running wait from its start, not from the mount', () => {
    expect(waitingTiming({ startedAt: 0, now: 0 })).toEqual({
      state: 'waiting',
      skeletonDelay: '300ms',
      revealDelay: '300ms',
      detailDelay: '1000ms',
      slowDelay: '10000ms',
      entrance: '150ms',
    });
    expect(waitingTiming({ startedAt: 0, now: 200 })).toMatchObject({
      skeletonDelay: '100ms',
      revealDelay: '100ms',
      detailDelay: '800ms',
      slowDelay: '9800ms',
    });
    expect(waitingTiming({ startedAt: 2000, now: 2500 })).toMatchObject({ revealDelay: '-200ms', slowDelay: '9500ms' });
  });

  it('should take the server-rendered delays from navigation start through --wait-offset', () => {
    expect(waitingTiming({ startedAt: 0 })).toEqual({
      state: 'waiting',
      skeletonDelay: 'calc(300ms + var(--wait-offset, 0ms))',
      revealDelay: 'calc(300ms + var(--wait-offset, 0ms))',
      detailDelay: 'calc(1000ms + var(--wait-offset, 0ms))',
      slowDelay: 'calc(10000ms + var(--wait-offset, 0ms))',
      entrance: '150ms',
    });
  });

  it('should count the slow mark from the last progress, so a wait whose numbers move is never slow', () => {
    // Progress at 9,000 ms moves the slow mark to 19,000 ms; the reveal and the detail keep the wait's start.
    expect(waitingTiming({ startedAt: 0, now: 9500, progressedAt: 9000 })).toMatchObject({
      revealDelay: '-9200ms',
      detailDelay: '-8500ms',
      slowDelay: '9500ms',
    });
    // Progress recorded before the wait's start counts from the start.
    expect(waitingTiming({ startedAt: 2000, now: 2000, progressedAt: 1000 })).toMatchObject({ slowDelay: '10000ms' });
  });

  it('should hold a shown indicator for the rest of its minimum, and no longer', () => {
    expect(settledTiming({ settledAt: 200 })).toEqual({ state: 'idle' });
    expect(settledTiming({ settledAt: 300 })).toEqual({ state: 'holding', hideDelay: '500ms', isSlow: false });
    expect(settledTiming({ settledAt: 400 })).toEqual({ state: 'holding', hideDelay: '400ms', isSlow: false });
    expect(settledTiming({ settledAt: 800 })).toEqual({ state: 'idle' });
  });

  it('should count the minimum from when a late-mounted indicator became visible', () => {
    // Mounted 1,200 ms into the wait, so visible from 1,200 ms; content at 1,300 ms holds it to 1,700 ms.
    expect(settledTiming({ settledAt: 1300, shownAt: 1200 })).toEqual({
      state: 'holding',
      hideDelay: '400ms',
      isSlow: false,
    });
    expect(waitPhaseAt({ elapsed: 1699, settledAt: 1300, shownAt: 1200 })).toBe('shown');
    expect(waitPhaseAt({ elapsed: 1700, settledAt: 1300, shownAt: 1200 })).toBe('hidden');
    // Before it became visible it is hidden, while running and once content beat it.
    expect(waitPhaseAt({ elapsed: 1100, shownAt: 1200 })).toBe('hidden');
    expect(waitPhaseAt({ elapsed: 1100, settledAt: 1150, shownAt: 1200 })).toBe('hidden');
    expect(waitPhaseAt({ elapsed: 1200, shownAt: 1200 })).toBe('shown');
    expect(settledTiming({ settledAt: 1460, shownAt: 1450 })).toEqual({
      state: 'holding',
      hideDelay: '490ms',
      isSlow: false,
    });
  });

  it('should keep the slow words through a hold that starts after the slow mark', () => {
    // Mounted 9,800 ms in, slow from 10,000 ms, settled at 10,100 ms: held to 10,300 ms with the slow words.
    expect(settledTiming({ settledAt: 10_100, shownAt: 9800 })).toEqual({
      state: 'holding',
      hideDelay: '200ms',
      isSlow: true,
    });
    expect(waitPhaseAt({ elapsed: 10_200, settledAt: 10_100, shownAt: 9800 })).toBe('slow');
    expect(waitPhaseAt({ elapsed: 10_300, settledAt: 10_100, shownAt: 9800 })).toBe('hidden');
  });

  it('should hold an indicator that a new wait took over until the minimum it already owed', () => {
    // Showing since 200 ms before this wait started: content 100 ms in holds it to 300 ms.
    expect(waitPhaseAt({ elapsed: 0, shownAt: -200 })).toBe('shown');
    expect(settledTiming({ settledAt: 100, shownAt: -200 })).toEqual({
      state: 'holding',
      hideDelay: '200ms',
      isSlow: false,
    });
  });

  it('should start a wait that takes over a showing indicator already revealed', () => {
    expect(waitingTiming({ startedAt: 10_300, now: 10_300, isShowing: true })).toMatchObject({
      revealDelay: '-150ms',
      slowDelay: '10000ms',
    });
  });
});

describe('the percentage of a step nobody can measure', () => {
  const step = { from: 10, to: 50, startedAt: 1000, halfway: 2000 };

  it('should start where the step starts, be half way at its halfway time and never reach its end', () => {
    expect(waitPercentAt(step, 1000)).toBe(10);
    expect(waitPercentAt(step, 3000)).toBe(30);
    expect(waitPercentAt(step, 7000)).toBe(40);
    expect(waitPercentAt(step, 10_000_000)).toBe(49);
    /* A clock that reads before the step began shows its start. */
    expect(waitPercentAt(step, 0)).toBe(10);
  });

  it('should only ever move forward', () => {
    const shown = Array.from({ length: 600 }, (_, index) => waitPercentAt(step, 1000 + index * 250));
    expect(shown).toEqual(shown.toSorted((left, right) => left - right));
  });

  it('should show no more than 99% while the wait runs', () => {
    expect(waitPercentAt({ from: 90, to: 100, startedAt: 0, halfway: 100 }, 10_000_000)).toBe(99);
    expect(waitPercentAt({ from: 100, to: 100, startedAt: 0, halfway: 0 }, 0)).toBe(99);
  });

  it('should stand still for a measured step', () => {
    expect(waitPercentAt({ from: 42, to: 42, startedAt: 0, halfway: 0 }, 60_000)).toBe(42);
    expect(waitProgressTiming({ from: 42, to: 42, startedAt: 0, halfway: 0 }, 500)).toMatchObject({
      first: 42,
      last: 42,
      duration: '0ms',
    });
  });

  it('should draw the same percentages in CSS as it says at any moment', () => {
    const timing = waitProgressTiming(step, 1600);
    expect(timing).toMatchObject({ first: 10, last: 49, climbDelay: '-600ms', duration: '78000ms' });
    const marks = [...timing.easing.matchAll(/([\d.]+) ([\d.]+)% ([\d.]+)%/gu)].map((mark) =>
      mark.slice(1).map(Number),
    );
    expect(marks).toHaveLength(40);
    for (const [output, from, to] of marks) {
      const middle = 1000 + (((from! + to!) / 2) * 78_000) / 100;
      expect(waitPercentAt(step, middle)).toBe(10 + Math.round(output! * 39));
    }
  });

  it('should count from navigation start before hydration', () => {
    expect(waitProgressTiming({ ...step, startedAt: 0 }).climbDelay).toBe('calc(0ms + var(--wait-offset, 0ms))');
  });
});

describe('the wait utilities in tokens.css', () => {
  const tokens = readFileSync(join(import.meta.dirname, '../styles/tokens.css'), 'utf8');

  it('should fall back to the constants, so the ladder has one owner', () => {
    expect(tokens).toContain(
      `animation: wait-reveal var(--wait-entrance, ${indicatorEntranceMilliseconds}ms) ease-out var(--wait-reveal-delay, ${indicatorDelayMilliseconds}ms) both;`,
    );
    expect(tokens).toContain(`var(--wait-slow-delay, ${slowWaitMilliseconds}ms) both;`);
    expect(tokens).toContain(
      `animation: wait-reveal var(--wait-entrance, ${indicatorEntranceMilliseconds}ms) ease-out var(--wait-skeleton-delay, ${skeletonDelayMilliseconds}ms) both;`,
    );
    expect(tokens).toContain(
      `animation: wait-appear 0.01ms linear var(--wait-detail-delay, ${detailDelayMilliseconds}ms) both;`,
    );
  });
});
