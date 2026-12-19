import { describe, expect, it } from 'vitest';
import { judgeCase, lowerBounds, median, noteVersionStatus, reachedAt, startingBounds } from '#support/slow-link.js';
import type { VersionTimeline } from '#support/slow-link.js';

describe('the slow-link row’s decision rule (offline PWA blueprint OW3)', () => {
  it('should take the median of an odd and an even sample, and none of an empty one', () => {
    expect(median([30, 10, 20])).toBe(20);
    expect(median([40, 10, 30, 20])).toBe(25);
    expect(median([])).toBeUndefined();
  });

  it('should allow 10 s over a baseline under 40 s', () => {
    expect(judgeCase('batch', [30_000], [20_000])).toMatchObject({ allowed: 10_000, passes: true });
    expect(judgeCase('batch', [30_001], [20_000])).toMatchObject({ passes: false });
  });

  it('should allow 25 % over a baseline above 40 s', () => {
    expect(judgeCase('batch', [75_000], [60_000])).toMatchObject({ allowed: 15_000, passes: true });
    expect(judgeCase('batch', [75_001], [60_000])).toMatchObject({ passes: false });
  });

  it('should fail a case or a baseline whose opens never drew the canvas', () => {
    expect(judgeCase('batch', [], [20_000]).passes).toBe(false);
    expect(judgeCase('batch', [20_000], []).passes).toBe(false);
  });

  it('should lower the bounds in 30 s steps, 30 s apart, down to 60 and 30 s', () => {
    const steps = [];
    for (let bounds = lowerBounds(startingBounds); bounds !== undefined; bounds = lowerBounds(bounds)) {
      steps.push(bounds);
    }
    expect(steps).toStrictEqual([
      { abort: 120, noNewFetch: 90 },
      { abort: 90, noNewFetch: 60 },
      { abort: 60, noNewFetch: 30 },
    ]);
  });

  it('should keep the first time each status of a version was seen', () => {
    const timeline: VersionTimeline = new Map();
    noteVersionStatus(timeline, { versionId: '1', status: 'installing', at: 10 });
    noteVersionStatus(timeline, { versionId: '1', status: 'installing', at: 20 });
    noteVersionStatus(timeline, { versionId: '1', status: 'installed', at: 30 });
    expect(reachedAt(timeline, '1', 'installing')).toBe(10);
    expect(reachedAt(timeline, '1', 'installed')).toBe(30);
    expect(reachedAt(timeline, '1', 'activated')).toBeUndefined();
  });
});
