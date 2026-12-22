/* eslint-disable @typescript-eslint/naming-convention -- Runs are GitHub REST JSON. */
import { describe, expect, it } from 'vitest';

import {
  cutMinutes,
  decideRecut,
  isCut,
  maxCutsPerSha,
  quietHours,
  redGates,
  releasedSha,
} from '#desktop-staging-recut.js';
import type { RecutJob, RecutRun } from '#desktop-staging-recut.js';

const sha = 'bfc1189d04760651d9e5e0c9fb7cca57e1e7301c';
const now = new Date('2026-11-22T12:00:00Z');
const self = 9000;

const run = (
  id: number,
  fields: Partial<RecutRun> & { readonly created_at: string; readonly minutes?: number },
): RecutRun => {
  const { minutes = 60, ...rest } = fields;
  return {
    id,
    run_number: id,
    event: 'workflow_run',
    status: 'completed',
    conclusion: 'failure',
    run_started_at: rest.created_at,
    updated_at: new Date(Date.parse(rest.created_at) + minutes * 60 * 1000).toISOString(),
    run_attempt: 1,
    ...rest,
  };
};
const scheduled = (id: number, created_at: string): RecutRun =>
  run(id, { created_at, event: 'schedule', conclusion: 'success', minutes: 1 });

describe('desktop staging re-cut (staging CD R6)', () => {
  it('should tell a cut from a selection that cut nothing by its wall time', () => {
    expect(cutMinutes).toBe(10);
    expect(isCut(run(1, { created_at: '2026-11-22T00:00:00Z', minutes: 28 }))).toBe(true);
    expect(isCut(run(2, { created_at: '2026-11-22T00:00:00Z', minutes: 1 }))).toBe(false);
    expect(isCut(run(3, { created_at: '2026-11-22T00:00:00Z', status: 'in_progress' }))).toBe(false);
    expect(isCut(run(4, { created_at: '2026-11-22T00:00:00Z', minutes: 15, conclusion: 'skipped' }))).toBe(false);
  });

  it('should read the released commit from the selection log', () => {
    expect(releasedSha(`2026-12-02T02:00:01Z Releasing ${sha}, the newest main commit with green CI.`)).toBe(sha);
    expect(releasedSha('Desktop staging candidate in flight')).toBeUndefined();
  });

  it('should keep the gate jobs that made a cut red, not those a fail-fast cancel ended', () => {
    const jobs: RecutJob[] = [
      {
        id: 1,
        name: 'Shell gate / Shell conformance on MAC-X (macos-26-intel)',
        status: 'completed',
        conclusion: 'failure',
      },
      {
        id: 2,
        name: 'Packaged desktop gate / Packaged desktop end-to-end (darwin-arm64)',
        status: 'completed',
        conclusion: 'cancelled',
      },
      {
        id: 3,
        name: 'Shell gate / Shell conformance on LNX-U (stock ubuntu guest)',
        status: 'completed',
        conclusion: 'success',
      },
      { id: 4, name: 'Tag the staging desktop candidate', status: 'completed', conclusion: 'skipped' },
    ];
    // A failed gate makes the fail-fast jobs (R7) cancel the gates beside it: only the failed one is a cause.
    expect(redGates(jobs).map((job) => job.id)).toEqual([1]);
    // With no failed gate, the cancelled ones (a lost runner, the job time limit) are the causes.
    expect(redGates(jobs.filter((job) => job.id !== 1)).map((job) => job.id)).toEqual([2]);
  });

  it('should re-cut a red candidate once nothing but the hourly decisions started for two hours', () => {
    expect(quietHours).toBe(2);
    // Cut 1703 failed on 2026-11-21 and nothing cut again for 44 hours.
    const red = run(1703, { created_at: '2026-11-21T12:30:00Z' });
    const runs = [red, scheduled(8990, '2026-11-22T10:23:00Z'), scheduled(8999, '2026-11-22T11:23:00Z')];
    expect(decideRecut({ self, runs, newestCut: { run: red, sha, redLostRunner: [false] }, cutsOn: 1, now })).toEqual(
      expect.objectContaining({ action: 'cut', sha }),
    );
    // A run that started an hour ago (a selection that found nothing affected) is not quiet yet.
    const recent = [...runs, run(1704, { created_at: '2026-11-22T11:00:00Z', conclusion: 'success', minutes: 1 })];
    expect(
      decideRecut({ self, runs: recent, newestCut: { run: red, sha, redLostRunner: [false] }, cutsOn: 1, now }).action,
    ).toBe('none');
  });

  it('should rerun, once, a cut whose every red gate lost its runner', () => {
    const lost = run(2045, { created_at: '2026-11-22T11:30:00Z' });
    const decision = decideRecut({
      self,
      runs: [lost],
      newestCut: { run: lost, sha, redLostRunner: [true] },
      cutsOn: 1,
      now,
    });
    expect(decision).toEqual(expect.objectContaining({ action: 'rerun', sha, run: 2045 }));
    // A second attempt, or a red gate that failed on its own, is never rerun.
    const second = { ...lost, run_attempt: 2 };
    expect(
      decideRecut({ self, runs: [second], newestCut: { run: second, sha, redLostRunner: [true] }, cutsOn: 1, now })
        .action,
    ).not.toBe('rerun');
    expect(
      decideRecut({ self, runs: [lost], newestCut: { run: lost, sha, redLostRunner: [true, false] }, cutsOn: 1, now })
        .action,
    ).not.toBe('rerun');
  });

  it('should never give a commit more than two cut attempts', () => {
    expect(maxCutsPerSha).toBe(2);
    const red = run(1703, { created_at: '2026-11-21T12:30:00Z' });
    for (const redLostRunner of [[false], [true]]) {
      expect(decideRecut({ self, runs: [red], newestCut: { run: red, sha, redLostRunner }, cutsOn: 2, now })).toEqual({
        action: 'none',
        reason: `${sha} already has 2 cut attempts (at most 2)`,
      });
    }
  });

  it('should stand aside while any run is queued or in progress, a manual dispatch included', () => {
    const red = run(1703, { created_at: '2026-11-21T12:30:00Z' });
    const dispatch = run(1705, {
      created_at: '2026-11-22T11:50:00Z',
      event: 'workflow_dispatch',
      status: 'in_progress',
      conclusion: undefined,
    });
    const decision = decideRecut({
      self,
      runs: [red, dispatch, { ...scheduled(self, '2026-11-22T11:59:00Z'), status: 'in_progress' }],
      newestCut: { run: red, sha, redLostRunner: [true] },
      cutsOn: 1,
      now,
    });
    expect(decision).toEqual({ action: 'none', reason: 'a run is in flight: 1705 (workflow_dispatch, in_progress)' });
  });

  it('should do nothing after a green cut, with no cut, or when the commit is unknown', () => {
    const green = run(2060, { created_at: '2026-11-22T02:00:00Z', conclusion: 'success' });
    expect(
      decideRecut({ self, runs: [green], newestCut: { run: green, sha, redLostRunner: [] }, cutsOn: 1, now }).action,
    ).toBe('none');
    expect(decideRecut({ self, runs: [], cutsOn: 0, now }).action).toBe('none');
    const red = run(1703, { created_at: '2026-11-21T12:30:00Z' });
    expect(
      decideRecut({ self, runs: [red], newestCut: { run: red, sha: undefined, redLostRunner: [] }, cutsOn: 0, now })
        .action,
    ).toBe('none');
  });
});
