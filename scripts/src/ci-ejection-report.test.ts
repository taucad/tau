/* eslint-disable @typescript-eslint/naming-convention -- Runs, jobs and timelines are GitHub REST JSON. */
import { describe, expect, it } from 'vitest';

import {
  buildEjectionReport,
  ejectionsOf,
  failedLane,
  laneOf,
  machineryFailure,
  renderEjectionReport,
  runPullRequest,
} from '#ci-ejection-report.js';
import type { PullHistory, TimelineEvent } from '#ci-ejection-report.js';
import type { WorkflowJob, WorkflowRun } from '#ci-queue-health.js';

const sha = (n: number): string => String(n).padStart(40, '0');
const window = { from: '2026-12-02T03:00:00.000Z', to: '2026-12-09T03:00:00.000Z' };

const run = (id: number, pr: number, createdAt: string): WorkflowRun => ({
  id,
  event: 'merge_group',
  head_branch: `gh-readonly-queue/main/pr-${pr}-${sha(id)}`,
  status: 'completed',
  conclusion: 'cancelled',
  created_at: createdAt,
  updated_at: createdAt,
  html_url: '',
});

const job = (name: string, conclusion: string, failedStep = 'Run the lane'): WorkflowJob => ({
  id: name.length,
  name,
  status: 'completed',
  conclusion,
  created_at: '2026-12-04T06:00:00Z',
  started_at: '2026-12-04T06:00:00Z',
  completed_at: '2026-12-04T06:10:00Z',
  steps: conclusion === 'failure' ? [{ name: failedStep, conclusion: 'failure' }] : [],
});

const event = (name: string, at: string): TimelineEvent => ({ event: name, created_at: at });

const failedRun = (
  id: number,
  { pr, at, lane = 'Windows unit / Windows unit (host)' }: { pr: number; at: string; lane?: string | undefined },
) => ({
  run: run(id, pr, at),
  jobs: [job(lane, 'failure'), job('Run affected tasks', 'failure'), job('Fail fast (windows)', 'failure')],
});

describe('the ejection report helpers', () => {
  it('should read the pull request of a merge-group run and the lane of a job', () => {
    expect(runPullRequest(run(1, 3466, window.from))).toBe(3466);
    expect(laneOf('Windows unit / Windows unit (revisions 2/3)')).toBe('Windows unit');
    expect(laneOf('Browser end-to-end (ui-e2e test:e2e:filesystem-scenarios)')).toBe(
      'Browser end-to-end (ui-e2e test:e2e:filesystem-scenarios)',
    );
    expect(laneOf('Affected (test-3)')).toBe('Affected');
  });

  it('should charge a run to its first failed lane, else to the gate, and call a gate-only or setup failure machinery', () => {
    expect(failedLane(failedRun(1, { pr: 1, at: window.from }).jobs)).toBe('Windows unit');
    const gateOnly = [job('Run affected tasks', 'failure'), job('Shadow end-to-end (x)', 'failure')];
    expect(failedLane(gateOnly)).toBe('Gate (Run affected tasks)');
    expect(machineryFailure(gateOnly)).toBe(true);
    expect(machineryFailure([job('Browser end-to-end (a)', 'failure', 'Install Playwright browsers')])).toBe(true);
    expect(machineryFailure(failedRun(1, { pr: 1, at: window.from }).jobs)).toBe(false);
  });
});

describe('the ejections of a pull request', () => {
  const paired = new Set<number>();

  it('should class a removal put back with no push as unrelated, and one pushed first as real', () => {
    const history: PullHistory = {
      pullRequest: 3466,
      runs: [
        failedRun(10, { pr: 3466, at: '2026-12-09T01:00:00Z' }),
        failedRun(11, { pr: 3466, at: '2026-12-09T01:25:00Z' }),
      ],
      timeline: [
        event('added_to_merge_queue', '2026-12-09T00:59:00Z'),
        event('removed_from_merge_queue', '2026-12-09T01:20:00Z'),
        event('added_to_merge_queue', '2026-12-09T01:21:00Z'),
        event('removed_from_merge_queue', '2026-12-09T01:35:00Z'),
        { event: 'committed', committer: { date: '2026-12-09T01:40:00Z' } },
        event('added_to_merge_queue', '2026-12-09T01:45:00Z'),
      ],
    };

    expect(ejectionsOf(history, { window, paired })).toEqual([
      expect.objectContaining({ run: 10, class: 'unrelated', reason: 'put back unchanged', lane: 'Windows unit' }),
      expect.objectContaining({ run: 11, class: 'real' }),
    ]);
  });

  it('should skip a landing, a removal with no failed run in flight, and count a run once', () => {
    const history: PullHistory = {
      pullRequest: 1,
      runs: [
        failedRun(20, { pr: 1, at: '2026-12-04T00:00:00Z' }),
        { run: run(21, 1, '2026-12-05T00:00:00Z'), jobs: [] },
      ],
      timeline: [
        event('added_to_merge_queue', '2026-12-03T23:59:00Z'),
        event('removed_from_merge_queue', '2026-12-04T00:30:00Z'),
        event('added_to_merge_queue', '2026-12-04T00:31:00Z'),
        event('removed_from_merge_queue', '2026-12-04T02:00:00Z'),
        event('added_to_merge_queue', '2026-12-04T23:59:00Z'),
        event('removed_from_merge_queue', '2026-12-05T00:20:00Z'),
        event('merged', '2026-12-05T00:21:00Z'),
      ],
    };

    expect(ejectionsOf(history, { window, paired }).map((entry) => entry.run)).toEqual([20]);
  });

  it('should class a pushed ejection the ledger paired as unrelated, and one with nothing after it as open', () => {
    const history: PullHistory = {
      pullRequest: 2,
      runs: [
        failedRun(30, { pr: 2, at: '2026-12-08T00:00:00Z' }),
        failedRun(31, { pr: 2, at: '2026-12-08T01:00:00Z' }),
      ],
      timeline: [
        event('added_to_merge_queue', '2026-12-07T23:59:00Z'),
        event('removed_from_merge_queue', '2026-12-08T00:26:00Z'),
        event('head_ref_force_pushed', '2026-12-08T00:30:00Z'),
        event('added_to_merge_queue', '2026-12-08T00:59:00Z'),
        event('removed_from_merge_queue', '2026-12-08T01:20:00Z'),
      ],
    };

    expect(ejectionsOf(history, { window, paired: new Set([30]) }).map((entry) => entry.class)).toEqual([
      'unrelated',
      'open',
    ]);
  });
});

describe('the report', () => {
  it('should give unrelated ejections per 100 landings by lane, and alert at 4', () => {
    const histories: PullHistory[] = [1, 2, 3, 4, 5].map((pr) => ({
      pullRequest: pr,
      runs: [
        failedRun(100 + pr, {
          pr,
          at: '2026-12-04T00:00:00Z',
          lane: pr === 5 ? 'Shell conformance / Shell conformance on WIN-X64' : undefined,
        }),
      ],
      timeline: [
        event('added_to_merge_queue', '2026-12-03T23:00:00Z'),
        event('removed_from_merge_queue', '2026-12-04T00:20:00Z'),
        event('added_to_merge_queue', '2026-12-04T00:21:00Z'),
      ],
    }));
    const merged = Array.from({ length: 100 }, (_, index) => ({ number: index, merged_at: '2026-12-05T00:00:00Z' }));

    const report = buildEjectionReport({
      window,
      histories,
      merged: [...merged, { number: 999, merged_at: '2026-11-01T00:00:00Z' }],
    });

    expect(report).toMatchObject({ landings: 100, unrelated: 5, rate: 5, alert: true });
    expect(report.lanes).toEqual([
      { lane: 'Windows unit', unrelated: 4, real: 0 },
      { lane: 'Shell conformance', unrelated: 1, real: 0 },
    ]);
    expect(renderEjectionReport(report, 'taucad/tau')).toContain('**5.0** (5 unrelated ejections, 100 landings');
    expect(buildEjectionReport({ window, histories: histories.slice(0, 3), merged }).alert).toBe(false);
  });
});
