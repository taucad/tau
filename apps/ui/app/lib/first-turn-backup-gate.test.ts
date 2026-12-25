import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  firstTurnBackupDeadline,
  firstTurnBackupHold,
  holdFirstTurnBackup,
  releaseFirstTurnBackup,
} from '#lib/first-turn-backup-gate.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const projNone = routeKeyFixture('proj_none');
const projStreamed = routeKeyFixture('proj_streamed');
const projSilent = routeKeyFixture('proj_silent');
const projTwice = routeKeyFixture('proj_twice');
const projOther = routeKeyFixture('proj_other');

describe('first-turn backup gate (WP-12 step 5)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should hold nothing for a project it was never asked to hold', () => {
    expect(firstTurnBackupHold(projNone)).toBeUndefined();
  });

  it('should let the backup go when the first turn streams', async () => {
    holdFirstTurnBackup(projStreamed);
    const settled = vi.fn();
    const watch = async (): Promise<void> => {
      await firstTurnBackupHold(projStreamed);
      settled();
    };
    void watch();
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).not.toHaveBeenCalled();
    releaseFirstTurnBackup(projStreamed);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledOnce();
    expect(firstTurnBackupHold(projStreamed)).toBeUndefined();
  });

  it('should let the backup go at the deadline when the first turn never streams', async () => {
    holdFirstTurnBackup(projSilent);
    const settled = vi.fn();
    const watch = async (): Promise<void> => {
      await firstTurnBackupHold(projSilent);
      settled();
    };
    void watch();
    await vi.advanceTimersByTimeAsync(firstTurnBackupDeadline - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledOnce();
    expect(firstTurnBackupHold(projSilent)).toBeUndefined();
  });

  it('should keep the first hold when asked twice, and ignore a release with nothing held', async () => {
    holdFirstTurnBackup(projTwice);
    const first = firstTurnBackupHold(projTwice);
    holdFirstTurnBackup(projTwice);
    expect(firstTurnBackupHold(projTwice)).toBe(first);
    releaseFirstTurnBackup(projOther);
    expect(firstTurnBackupHold(projTwice)).toBe(first);
    releaseFirstTurnBackup(projTwice);
    await vi.advanceTimersByTimeAsync(0);
    expect(firstTurnBackupHold(projTwice)).toBeUndefined();
  });
});
