import { waitPercentAt } from '@taucad/ui/utils/wait-timing';
import { describe, expect, it } from 'vitest';
import { advanceViewerProgress, openingProgress } from '#routes/w.$workspace.$project/viewer-wait-progress.js';
import type {
  ViewerProgress,
  ViewerWaitGroup,
  ViewerWaitStep,
} from '#routes/w.$workspace.$project/viewer-wait-progress.js';

type Move = Readonly<{ at: number; step: ViewerWaitStep; measured?: number }>;

/** The percentage as each step begins, and just before the next one does. */
function walk(group: ViewerWaitGroup, moves: readonly Move[]): readonly number[] {
  let progress: ViewerProgress | undefined;
  return moves.flatMap(({ at, step, measured }) => {
    const before = progress === undefined ? [] : [waitPercentAt(progress.step, at)];
    progress = advanceViewerProgress(progress, { group, step, measured, at });
    return [...before, waitPercentAt(progress.step, at)];
  });
}

const isRising = (shown: readonly number[]): boolean =>
  shown.every((percent, index) => index === 0 || percent >= shown[index - 1]!);

describe('a viewer’s percentage', () => {
  it('should run through one open without going back or claiming the end, for a project already here', () => {
    const shown = walk('open', [
      { at: 0, step: 'opening' },
      { at: 900, step: 'starting' },
      { at: 2400, step: 'bundling' },
      { at: 3000, step: 'evaluating' },
      { at: 9000, step: 'viewing' },
      { at: 11_000, step: 'drawing' },
      { at: 60_000, step: 'drawing' },
    ]);

    expect(isRising(shown)).toBe(true);
    expect(shown[0]).toBe(0);
    expect(shown.at(-1)).toBe(99);
  });

  it('should stand a download where its bytes are, and give the build the rest', () => {
    const shown = walk('open', [
      { at: 0, step: 'opening' },
      { at: 500, step: 'downloading', measured: 0 },
      { at: 4000, step: 'downloading', measured: 0.5 },
      { at: 8000, step: 'downloading', measured: 1 },
      { at: 8100, step: 'preparing' },
      { at: 9000, step: 'starting' },
      { at: 12_000, step: 'evaluating' },
    ]);

    expect(shown[4]).toBe(25);
    expect(shown[6]).toBe(40);
    expect(shown[10]).toBe(50);
    expect(isRising(shown)).toBe(true);
  });

  it('should hold still for a transfer that starts its count again, and for a step the open has passed', () => {
    const shown = walk('open', [
      { at: 0, step: 'downloading', measured: 0.8 },
      { at: 1000, step: 'downloading', measured: 0.1 },
      { at: 2000, step: 'evaluating' },
      { at: 5000, step: 'viewing' },
      { at: 6000, step: 'evaluating' },
      { at: 7000, step: 'opening' },
    ]);

    expect(shown.slice(0, 3)).toEqual([34, 34, 34]);
    expect(isRising(shown)).toBe(true);
  });

  it('should carry an unmeasured download on from where it had climbed once its size is known', () => {
    const shown = walk('open', [
      { at: 0, step: 'downloading' },
      { at: 4000, step: 'downloading', measured: 0.1 },
      { at: 5000, step: 'downloading', measured: 0.9 },
    ]);

    expect(shown).toEqual([10, 25, 25, 25, 37]);
  });

  it('should keep the same progress while nothing moves, so nothing is drawn again', () => {
    const first = advanceViewerProgress(undefined, { group: 'build', step: 'evaluating', measured: undefined, at: 0 });

    expect(advanceViewerProgress(first, { group: 'build', step: 'evaluating', measured: undefined, at: 900 })).toBe(
      first,
    );
  });

  it('should count a build, or a download of the model’s files, after the open from its own start', () => {
    expect(walk('build', [{ at: 0, step: 'starting' }])).toEqual([0]);
    expect(walk('files', [{ at: 0, step: 'files', measured: 0.25 }])).toEqual([25]);

    const files = advanceViewerProgress(undefined, { group: 'files', step: 'files', measured: 0.9, at: 0 });
    const build = advanceViewerProgress(files, { group: 'build', step: 'starting', measured: undefined, at: 100 });
    expect(waitPercentAt(build.step, 100)).toBe(0);
  });

  it('should continue the step every surface that draws the open first counts in', () => {
    const step = openingProgress(200);
    const progress = advanceViewerProgress(
      { group: 'open', hasFetched: false, step },
      { group: 'open', step: 'opening', measured: undefined, at: 700 },
    );

    expect(progress.step).toBe(step);
  });
});
