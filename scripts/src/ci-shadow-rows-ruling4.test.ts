/* eslint-disable @typescript-eslint/naming-convention -- Runs and jobs are GitHub REST JSON. */
import { describe, expect, it } from 'vitest';

import { emptyState, ingestRun, parseState, serializeState } from '#ci-flake-ledger-state.js';
import type { IngestRun, LedgerState, OutcomeRow } from '#ci-flake-ledger-state.js';
import { isRingOneRun, runsToTime } from '#ci-flake-ledger-ingest-cli.js';
import type { WorkflowJob } from '#ci-queue-health.js';
import { applyRuling4, promotionBody, proposalsOf } from '#ci-shadow-rows-promote-cli.js';
import type { ReadyRow } from '#ci-shadow-rows-promote-cli.js';
import {
  countShadowRun,
  dropFailedShadowTimings,
  maximumTimedRuns,
  maximumTimings,
  measureRuling4,
  percentile90,
  recordShadowTimings,
  ruling4,
  shadowRunPassed,
  shadowTimingsOf,
} from '#ci-shadow-rows.js';
import type { ShadowRow, ShadowRowState, ShadowRunRecord, ShadowTiming } from '#ci-shadow-rows.js';

/*
 * Ruling 4 of the CI decomposition global review (an e2e row's job takes at most 12 min and ends by +14 min), as the
 * flake ledger measures it for the shadow rows and the promotion CLI applies it before proposing a row.
 */

const onboarding: ShadowRow = {
  project: 'desktop-e2e',
  target: 'test:e2e:onboarding',
  projectFile: 'apps/desktop-e2e/project.json',
};
const journey: ShadowRow = {
  project: 'ui-e2e',
  target: 'test:e2e:journey-chat-4',
  projectFile: 'apps/ui-e2e/project.json',
};

const run = (id: number, overrides: Partial<IngestRun> = {}): IngestRun => ({
  id,
  event: 'merge_group',
  head_branch: `gh-readonly-queue/main/pr-${id}-${'a'.repeat(40)}`,
  head_sha: id.toString(16).padStart(40, '0'),
  status: 'completed',
  conclusion: 'success',
  created_at: new Date(Date.UTC(2026, 10, 30) + id * 60_000).toISOString(),
  updated_at: new Date(Date.UTC(2026, 10, 30) + id * 60_000 + 1_200_000).toISOString(),
  html_url: `https://github.com/taucad/tau/actions/runs/${id}`,
  run_attempt: 1,
  ...overrides,
});

const at = (minutes: number): string => new Date(Date.UTC(2026, 10, 30, 10) + minutes * 60_000).toISOString();
const job = (
  name: string,
  minutes: { readonly created: number; readonly started: number; readonly completed: number },
  conclusion = 'success',
): WorkflowJob => ({
  id: minutes.created * 1000 + minutes.completed,
  name,
  status: 'completed',
  conclusion,
  created_at: at(minutes.created),
  started_at: at(minutes.started),
  completed_at: at(minutes.completed),
});

const rowState = (row: ShadowRow, timings: ShadowTiming[] = [], history: ShadowRunRecord[] = []): ShadowRowState => ({
  project: row.project,
  target: row.target,
  firstSeen: at(0),
  lastSeen: at(0),
  runs: 120,
  streak: 110,
  streakRetried: 0,
  history,
  timings,
});

/** The row's count of run `id`: passed, unless `failed`. */
const record = (id: number, passed = true, attempt = 1): ShadowRunRecord => ({
  run: id,
  attempt,
  at: run(id).updated_at,
  passed,
  tests: 1,
  retried: 0,
  failed: passed ? [] : ['desktop-e2e › src/onboarding.spec.ts > onboarding > should sign in'],
});

/** One outcome row of the onboarding row's test in run `id`, as the shadow job's artifact carries it. */
const outcome = (id: number, state: 'passed' | 'failed', flaky = false): OutcomeRow => ({
  kind: 'test',
  id: 'desktop-e2e › src/onboarding.spec.ts > onboarding > should sign in',
  project: onboarding.project,
  target: onboarding.target,
  targetKey: onboarding.target,
  variant: { vitestProject: 'electron', os: 'linux', arch: 'x64' },
  state,
  retryCount: flaky || state === 'failed' ? 1 : 0,
  flaky,
  durationMs: 60_000,
  errors: [],
  run: id,
  attempt: 1,
  job: 'e2e-shadow',
  shadow: true,
});

const timings = (ends: readonly number[], job = 6): ShadowTiming[] =>
  ends.map((end, index) => ({ run: 5000 + index, attempt: 1, at: at(index), end, job }));

describe("the ledger's shadow-row timings (ruling 4)", () => {
  it("should time each registered row's green job from the run's first created job", () => {
    const jobs = [
      job('Plan affected lanes', { created: 0, started: 0.2, completed: 1.6 }),
      job('Affected (build-1)', { created: 0.1, started: 2, completed: 9 }),
      job('Shadow end-to-end (desktop-e2e test:e2e:onboarding)', { created: 1.7, started: 4.5, completed: 11.25 }),
      job(
        'Shadow end-to-end (ui-e2e test:e2e:journey-chat-4)',
        { created: 1.7, started: 4, completed: 10 },
        'cancelled',
      ),
      job('Shadow end-to-end (ui-e2e test:e2e:not-registered)', { created: 1.7, started: 4, completed: 10 }),
    ];
    const measured = shadowTimingsOf(run(7), { jobs, registry: [onboarding, journey] });
    expect([...measured.entries()]).toEqual([
      ['desktop-e2e:test:e2e:onboarding', { run: 7, attempt: 1, at: run(7).updated_at, end: 11.25, job: 6.75 }],
    ]);
    expect(shadowTimingsOf(run(8), { jobs: [], registry: [onboarding] }).size).toBe(0);
  });

  it('should record a run once per row, keep the newest timings and runs, and skip a row with no count yet', () => {
    const counted = Array.from({ length: maximumTimings + 20 }, (_, index) => record(index + 1));
    const state: LedgerState = {
      ...emptyState(new Date(at(0))),
      shadowRows: { 'desktop-e2e:test:e2e:onboarding': rowState(onboarding, [], counted) },
    };
    const timing = (id: number): ShadowTiming => ({ run: id, attempt: 1, at: run(id).updated_at, end: 10, job: 6 });
    const recorded = recordShadowTimings(state, {
      run: run(1),
      timings: new Map([
        ['desktop-e2e:test:e2e:onboarding', timing(1)],
        ['ui-e2e:test:e2e:journey-chat-4', timing(1)],
      ]),
    });
    expect(recorded).toBe(1);
    expect(state.shadowRows?.['ui-e2e:test:e2e:journey-chat-4']).toBeUndefined();
    // The same run again records nothing new.
    expect(
      recordShadowTimings(state, { run: run(1), timings: new Map([['desktop-e2e:test:e2e:onboarding', timing(1)]]) }),
    ).toBe(0);
    // Measured out of order (a backfill of older runs), kept in completion order and bounded.
    for (let id = maximumTimings + 20; id >= 2; id -= 1) {
      recordShadowTimings(state, { run: run(id), timings: new Map([['desktop-e2e:test:e2e:onboarding', timing(id)]]) });
    }
    const kept = state.shadowRows?.['desktop-e2e:test:e2e:onboarding']?.timings ?? [];
    expect(kept).toHaveLength(maximumTimings);
    expect(kept.map((entry) => entry.run)).toEqual(Array.from({ length: maximumTimings }, (_, index) => index + 21));
    for (let id = 100; id < 100 + maximumTimedRuns + 10; id += 1) {
      recordShadowTimings(state, { run: run(id), timings: new Map() });
    }
    expect(state.shadowTimedRuns).toHaveLength(maximumTimedRuns);
    expect(state.shadowTimedRuns?.[0]).toBe(110);
  });

  it("should take no timing from a green job whose suite failed, as the row's count decides it", () => {
    // The job and its suite step continue on error, so a failing suite's job concludes green, after each failing test
    // ran to its timeout on each attempt (desktop chat: about 25 min failing against 8.6 passing).
    const state = emptyState(new Date(at(0)));
    const jobs = [
      job('Plan affected lanes', { created: 0, started: 0.2, completed: 1.6 }),
      job('Shadow end-to-end (desktop-e2e test:e2e:onboarding)', { created: 1.7, started: 4.5, completed: 30 }),
    ];
    const runs = [
      { id: 1, rows: [outcome(1, 'passed')] },
      { id: 2, rows: [outcome(2, 'failed'), outcome(2, 'failed')] },
      // A test that passed on its recorded retry passes the count, so its run is timed too.
      { id: 3, rows: [outcome(3, 'passed', true)] },
    ];
    for (const { id, rows } of runs) {
      countShadowRun(state, { run: run(id), rows, registry: [onboarding] });
      ingestRun(state, { run: run(id), rows, artifacts: 1, rejected: 0 });
      expect(shadowTimingsOf(run(id), { jobs, registry: [onboarding] }).size).toBe(1);
      recordShadowTimings(state, { run: run(id), timings: shadowTimingsOf(run(id), { jobs, registry: [onboarding] }) });
    }
    const row = state.shadowRows?.['desktop-e2e:test:e2e:onboarding'];
    expect(row?.history.map((entry) => [entry.run, entry.passed])).toEqual([
      [1, true],
      [2, false],
      [3, true],
    ]);
    expect(row?.timings?.map((entry) => entry.run)).toEqual([1, 3]);
    // Every run is measured once, the failed one included, so it is not read again.
    expect(state.shadowTimedRuns).toEqual([1, 2, 3]);
  });

  it("should read the count of a timing's run at its attempt, else the run's newest attempt", () => {
    const row = { history: [record(1, false, 1), record(1, true, 2), record(2)], lastFailure: record(9, false) };
    expect(shadowRunPassed(row, { run: 1, attempt: 1 })).toBe(false);
    expect(shadowRunPassed(row, { run: 1, attempt: 2 })).toBe(true);
    // The run was re-run at attempt 3 without the row's job: its job, and count, are attempt 2's.
    expect(shadowRunPassed(row, { run: 1, attempt: 3 })).toBe(true);
    expect(shadowRunPassed(row, { run: 2, attempt: 1 })).toBe(true);
    // The newest failure is read even once the history no longer holds it.
    expect(shadowRunPassed(row, { run: 9, attempt: 1 })).toBe(false);
    expect(shadowRunPassed(row, { run: 7, attempt: 1 })).toBeUndefined();
  });

  it('should drop the timings recorded from runs the count failed, once, and keep the ones it has no record of', () => {
    const polluted = [
      { run: 1, attempt: 1, at: at(1), end: 10, job: 8.6 },
      { run: 2, attempt: 1, at: at(2), end: 26, job: 25 },
      { run: 3, attempt: 1, at: at(3), end: 10, job: 8.6 },
      { run: 4, attempt: 1, at: at(4), end: 11, job: 9 },
    ];
    const state: LedgerState = {
      ...emptyState(new Date(at(0))),
      shadowRows: {
        'desktop-e2e:test:e2e:onboarding': rowState(onboarding, polluted, [record(1), record(2, false), record(3)]),
        'ui-e2e:test:e2e:journey-chat-4': { ...rowState(journey), timings: undefined },
      },
    };
    expect(dropFailedShadowTimings(state)).toBe(1);
    expect(state.shadowRows?.['desktop-e2e:test:e2e:onboarding']?.timings?.map((entry) => entry.run)).toEqual([
      1, 3, 4,
    ]);
    expect(state.shadowRows?.['ui-e2e:test:e2e:journey-chat-4']?.timings).toBeUndefined();
    expect(dropFailedShadowTimings(state)).toBe(0);
  });

  it('should round-trip the timings, and read a state written before them', () => {
    const state: LedgerState = {
      ...emptyState(new Date(at(0))),
      shadowRows: { 'desktop-e2e:test:e2e:onboarding': rowState(onboarding, timings([10, 11])) },
      shadowTimedRuns: [9, 3],
    };
    const read = parseState(serializeState(state));
    expect(read.shadowRows?.['desktop-e2e:test:e2e:onboarding']?.timings).toEqual(timings([10, 11]));
    expect(read.shadowTimedRuns).toEqual([3, 9]);
    const old = { ...emptyState(new Date(at(0))), shadowRows: { k: { ...rowState(onboarding), timings: undefined } } };
    const legacy = parseState(serializeState(old));
    expect(legacy.shadowTimedRuns).toBeUndefined();
    expect(measureRuling4(legacy.shadowRows?.['k'] ?? {}).held).toEqual(['0 samples, fewer than 20']);
  });

  it('should time the ingested green merge-group runs not timed yet, newest first, at most the limit', () => {
    const state = emptyState(new Date(at(0)));
    const runs = [
      run(1),
      run(2),
      run(3, { conclusion: 'failure' }),
      run(4, { event: 'push', head_branch: 'main' }),
      run(5),
      run(6),
    ];
    for (const entry of runs.filter((candidate) => candidate.id !== 6)) {
      ingestRun(state, { run: entry, rows: [], artifacts: 0, rejected: 0 });
    }
    state.shadowTimedRuns = [2];
    // 6 is not ingested yet, 3 failed, 4 is a push, 2 was timed: 5 then 1.
    expect(runsToTime(state, { listed: runs, limit: 10 }).map((entry) => entry.id)).toEqual([5, 1]);
    expect(runsToTime(state, { listed: runs, limit: 1 }).map((entry) => entry.id)).toEqual([5]);
  });

  it('should time the ingested ring 1 runs too, red ones included, since the shadow rows run there (WP6)', () => {
    const state = emptyState(new Date(at(0)));
    const ringOne = {
      event: 'push',
      head_branch: 'main',
      path: '.github/workflows/main-e2e.yml',
    };
    const runs = [
      run(1, ringOne),
      run(2, { ...ringOne, conclusion: 'failure' }),
      run(3, {
        event: 'push',
        head_branch: 'main',
        path: '.github/workflows/ci.yml',
      }),
      run(4, { ...ringOne, event: 'workflow_dispatch' }),
    ];
    for (const entry of runs) {
      ingestRun(state, { run: entry, rows: [], artifacts: 0, rejected: 0 });
    }
    // A ci.yml push run holds no shadow row: 4, 2 and 1.
    expect(runsToTime(state, { listed: runs, limit: 10 }).map((entry) => entry.id)).toEqual([4, 2, 1]);
    expect(isRingOneRun({ path: '.github/workflows/main-e2e.yml@refs/heads/main' })).toBe(true);
    expect(isRingOneRun({ path: '.github/workflows/ci.yml' })).toBe(false);
    expect(isRingOneRun({})).toBe(false);
  });
});

describe('ruling 4 before a promotion', () => {
  it('should take the p90 by linear interpolation, as the queue-health measurements do', () => {
    expect(percentile90([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe(9.1);
    expect(percentile90([7])).toBe(7);
    expect(Number.isNaN(percentile90([]))).toBe(true);
  });

  it.each([
    { when: 'p90 end is exactly +14.0', ends: Array.from({ length: 20 }, () => 14), job: 6, held: [] },
    {
      when: 'p90 end is over +14',
      ends: Array.from({ length: 20 }, () => 14.01),
      job: 6,
      held: ['p90 end +14.01 min, over +14'],
    },
    { when: 'p90 job is exactly 12.0', ends: Array.from({ length: 20 }, () => 10), job: 12, held: [] },
    {
      when: 'p90 job is over 12',
      ends: Array.from({ length: 20 }, () => 10),
      job: 12.5,
      held: ['p90 job 12.5 min, over 12'],
    },
    {
      when: 'there are 19 samples',
      ends: Array.from({ length: 19 }, () => 10),
      job: 6,
      held: ['19 samples, fewer than 20'],
    },
  ])('should hold a row or let it through when $when', ({ ends, job: minutes, held }) => {
    expect(measureRuling4({ timings: timings(ends, minutes) }).held).toEqual(held);
  });

  it('should propose only the rows within the bound, and list the held ones with their numbers in the body', () => {
    // 20 runs: 17 end by +12, three late ones put the p90 over +14.
    const late = timings([...Array.from({ length: 17 }, () => 12), 15, 15.5, 16]);
    const ready: ReadyRow[] = [
      { row: journey, state: rowState(journey, timings(Array.from({ length: 25 }, () => 11))) },
      { row: { ...journey, target: 'test:e2e:journey-project-1' }, state: rowState(journey, late) },
      { row: { ...journey, target: 'test:e2e:journey-viewer-6' }, state: rowState(journey, timings([10, 11])) },
      { row: onboarding, state: rowState(onboarding, late) },
    ];
    const { promote, held } = applyRuling4(ready);
    expect(promote.map(({ row }) => row.target)).toEqual(['test:e2e:journey-chat-4']);
    expect(held.map(({ row, measure }) => [row.target, measure.held])).toEqual([
      ['test:e2e:journey-project-1', ['p90 end +15.05 min, over +14']],
      ['test:e2e:journey-viewer-6', ['2 samples, fewer than 20']],
      ['test:e2e:onboarding', ['p90 end +15.05 min, over +14']],
    ]);
    const proposals = proposalsOf([journey, onboarding], promote, held);
    expect(proposals.map(({ project, rows, held: kept }) => [project, rows.length, kept?.length])).toEqual([
      ['desktop-e2e', 0, 1],
      ['ui-e2e', 1, 2],
    ]);
    const ui = proposals[1];
    if (!ui) {
      throw new Error('no proposal');
    }
    const body = promotionBody(ui, { repository: 'taucad/tau' });
    expect(body).toContain('### Held by ruling 4');
    expect(body).toContain('| `ui-e2e:test:e2e:journey-project-1` | 20 | 15.1 | 6.0 | p90 end +15.05 min, over +14 |');
    expect(body).toContain('| `ui-e2e:test:e2e:journey-viewer-6` | 2 | 10.9 | 6.0 | 2 samples, fewer than 20 |');
    // The marker names only the proposed rows, so a held row never counts as proposed.
    expect(body).toContain('<!-- shadow-promote rows: ui-e2e:test:e2e:journey-chat-4 -->');
    expect(ruling4).toEqual({ maximumEndMinutes: 14, maximumJobMinutes: 12, minimumSamples: 20 });
  });
});
