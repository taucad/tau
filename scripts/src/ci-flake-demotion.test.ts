/* eslint-disable @typescript-eslint/naming-convention -- Runs are GitHub REST JSON. */
import { describe, expect, it } from 'vitest';

import {
  brokenDeadline,
  brokenTests,
  ejectionOf,
  firstAttemptFailures,
  isBroken,
  meetsEjectionRule,
  recentEjections,
  runLineages,
} from '#ci-flake-demotion.js';
import { emptyState, ingestRun } from '#ci-flake-ledger-state.js';
import type { FlakeEvent, IngestRun, LedgerState, OutcomeRow } from '#ci-flake-ledger-state.js';
import { planEntries } from '#ci-flake-quarantine-entry.js';
import type { WorkspaceProject } from '#ci-flake-quarantine-entry.js';

const sha = (n: number): string => String(n).padStart(40, '0');

const latency =
  'ui-e2e › src/filesystem.scenario.ts > filesystem scenarios > S19.save: the save lands while grep runs (≤ 100 ms)';
const masked = 'cli-e2e › src/mcp.integration.test.ts > tau mcp > should stop every thread within the shutdown grace';

const projects = new Map<string, WorkspaceProject>([
  ['ui-e2e', { name: 'ui-e2e', root: 'apps/ui-e2e', tags: [] }],
  ['cli-e2e', { name: 'cli-e2e', root: 'apps/cli-e2e', tags: [] }],
]);

type Run = { readonly id: number; readonly attempt?: number; readonly at: string; readonly pr?: number };

const ingestable = (run: Run): IngestRun => ({
  id: run.id,
  event: run.pr === undefined ? 'push' : 'merge_group',
  head_branch: run.pr === undefined ? 'main' : `gh-readonly-queue/main/pr-${run.pr}-${sha(run.id - 1)}`,
  head_sha: sha(run.id),
  status: 'completed',
  conclusion: 'success',
  created_at: run.at,
  updated_at: run.at,
  html_url: `https://github.com/taucad/tau/actions/runs/${run.id}`,
  run_attempt: run.attempt ?? 1,
});

const row = (
  id: string,
  run: Run,
  outcome: { state: 'passed' | 'failed'; flaky?: boolean; hash?: string; shadow?: boolean },
): OutcomeRow => {
  const [project = '', rest = ''] = id.split(' › ');
  return {
    kind: 'test',
    id,
    project,
    target: project === 'ui-e2e' ? 'test:e2e:filesystem-scenarios' : 'test:scenarios',
    targetKey: project === 'ui-e2e' ? 'test:e2e:filesystem-scenarios' : 'test:scenarios',
    file: rest.split(' > ')[0],
    variant: { os: 'linux', arch: 'x64', ...(project === 'ui-e2e' ? { browser: 'chromium' } : {}) },
    state: outcome.state,
    retryCount: outcome.state === 'failed' || outcome.flaky ? 1 : 0,
    flaky: outcome.flaky ?? false,
    durationMs: 10,
    errors: outcome.state === 'failed' || outcome.flaky ? ['AssertionError: S19.save is red: 105.2 vs 100'] : [],
    hash: outcome.hash ?? `h${run.id}`,
    run: run.id,
    attempt: run.attempt ?? 1,
    ...(outcome.shadow ? { shadow: true } : {}),
  };
};

const ingest = (state: LedgerState, run: Run, rows: readonly OutcomeRow[]): void => {
  ingestRun(state, { run: ingestable(run), rows, artifacts: 1, rejected: 0 });
};

/**
 * `S19.save` as the ledger saw it: it passes on most runs, then fails both attempts in a merge-group run of a pull
 * request, which is ejected and passes the test on the re-run of the same run (same Nx task hash).
 */
const ejectAndPass = (state: LedgerState, run: Run & { pr: number }, options: { shadow?: boolean } = {}): void => {
  const hash = `ejected-${run.id}`;
  ingest(state, run, [row(latency, run, { state: 'failed', hash, ...options })]);
  ingest(state, { ...run, attempt: 2 }, [row(latency, { ...run, attempt: 2 }, { state: 'passed', hash, ...options })]);
};

const passes = (state: LedgerState, { from, count, at }: { from: number; count: number; at: string }): void => {
  for (let index = 0; index < count; index += 1) {
    const run = { id: from + index, at, pr: 900 + index };
    ingest(state, run, [row(latency, run, { state: 'passed' })]);
  }
};

describe('the ejection rule', () => {
  it('should count a gating same-hash or lineage pair of a merge-group failure as an ejection of that pull request', () => {
    const lineages = new Map([[7, 'pr-3318']]);
    const event: FlakeEvent = {
      kind: 'same-hash',
      at: '2026-12-04T06:15:07Z',
      run: 8,
      attempt: 1,
      failedRun: 7,
      failedAttempt: 1,
      variant: 'linux-x64',
      execution: 43,
    };

    expect(ejectionOf(event, lineages)).toMatchObject({ pullRequest: 3318, run: 7 });
    expect(ejectionOf({ ...event, failedLineage: 'pr-3407' }, lineages)?.pullRequest).toBe(3407);
    expect(ejectionOf({ ...event, kind: 'retry' }, lineages)).toBeUndefined();
    expect(ejectionOf({ ...event, shadow: true }, lineages)).toBeUndefined();
    expect(ejectionOf({ ...event, failedLineage: 'push:main' }, lineages)).toBeUndefined();
    expect(ejectionOf({ ...event, failedRun: 9 }, lineages)).toBeUndefined();
  });

  it('should quarantine a test that ejected two pull requests in seven days, whatever the entry rule says', () => {
    const state = emptyState(new Date('2026-12-01T00:00:00Z'));
    ejectAndPass(state, { id: 100, at: '2026-12-04T06:00:00Z', pr: 3318 });
    // 93 executions between the two ejections: the entry rule (2 in 80, 3 in 230) does not fire.
    passes(state, { from: 200, count: 93, at: '2026-12-05T00:00:00Z' });
    ejectAndPass(state, { id: 400, at: '2026-12-07T09:30:00Z', pr: 3407 });

    const identity = state.identities[latency];
    expect(identity?.events.map((event) => event.failedLineage)).toEqual(['pr-3318', 'pr-3407']);
    expect(identity && meetsEjectionRule(identity, runLineages(state), new Date('2026-12-07T10:00:00Z'))).toBe(true);
    expect(identity && meetsEjectionRule(identity, runLineages(state), new Date('2026-12-12T00:00:00Z'))).toBe(false);

    const plan = planEntries({ state, projects, quarantines: [], pending: [], today: '2026-12-07' });

    expect(plan.admitted.map((planned) => planned.id)).toEqual([latency]);
    expect(plan.admitted[0]?.entry.evidence).toContain(
      'ejected taucad/tau#3318, taucad/tau#3407 from the merge queue in 7 days',
    );
  });

  it('should never propose a test whose title says it is only reported: the title changes with the run', () => {
    const state = emptyState(new Date('2026-12-01T00:00:00Z'));
    ejectAndPass(state, { id: 100, at: '2026-12-04T06:00:00Z', pr: 3318 });
    ejectAndPass(state, { id: 400, at: '2026-12-07T09:30:00Z', pr: 3407 });
    const reported = `${latency} [wall-clock: reported only]`;
    const { [latency]: identity, ...rest } = state.identities;
    state.identities = identity ? { ...rest, [reported]: identity } : rest;

    const plan = planEntries({ state, projects, quarantines: [], pending: [], today: '2026-12-07' });

    expect(plan.admitted).toEqual([]);
    expect(plan.refused.find((refusal) => refusal.id === reported)?.kind).toBe('reported-only');
  });

  it('should not count one pull request twice, a shadow row, or ejections more than seven days apart', () => {
    const state = emptyState(new Date('2026-11-20T00:00:00Z'));
    ejectAndPass(state, { id: 100, at: '2026-11-20T06:00:00Z', pr: 1 });
    ejectAndPass(state, { id: 101, at: '2026-11-20T07:00:00Z', pr: 1 });
    ejectAndPass(state, { id: 102, at: '2026-11-21T07:00:00Z', pr: 2 }, { shadow: true });
    passes(state, { from: 200, count: 100, at: '2026-11-25T00:00:00Z' });
    ejectAndPass(state, { id: 400, at: '2026-11-28T09:00:00Z', pr: 3 });
    const identity = state.identities[latency];
    const now = new Date('2026-11-28T10:00:00Z');

    expect(identity && recentEjections(identity, runLineages(state), now).map((entry) => entry.pullRequest)).toEqual([
      3,
    ]);
    expect(identity && meetsEjectionRule(identity, runLineages(state), now)).toBe(false);
    // It still meets the entry rule (three gating events in 230), but not through ejections.
    const [planned] = planEntries({ state, projects, quarantines: [], pending: [], today: '2026-11-28', now }).admitted;
    expect(planned?.ejections).toBeUndefined();
  });
});

describe('the broken guard', () => {
  const retriedRuns = (state: LedgerState, count: number, from = 1000): void => {
    for (let index = 0; index < count; index += 1) {
      const run = {
        id: from + index,
        at: `2026-12-${String(1 + Math.floor(index / 4)).padStart(2, '0')}T12:00:00Z`,
        pr: index,
      };
      ingest(state, run, [row(masked, run, { state: 'passed', flaky: true })]);
    }
  };

  it('should report a test whose first attempt failed 20 times running as broken, with a seven-day deadline', () => {
    const state = emptyState(new Date('2026-12-01T00:00:00Z'));
    retriedRuns(state, 19);
    expect(state.identities[masked] && isBroken(state.identities[masked])).toBe(false);

    retriedRuns(state, 1, 2000);
    const identity = state.identities[masked];

    expect(identity?.firstAttemptFailures).toBe(20);
    expect(identity?.brokenSince).toBe('2026-12-01T12:00:00Z');
    expect(brokenTests(state, new Date('2026-12-05T00:00:00Z'))).toEqual([
      expect.objectContaining({ id: masked, firstAttemptFailures: 20, deadline: '2026-12-08', overdue: false }),
    ]);
    expect(brokenTests(state, new Date('2026-12-09T00:00:00Z'))[0]?.overdue).toBe(true);
    expect(brokenDeadline('2026-12-01T12:00:00Z')).toBe('2026-12-08');
  });

  it('should refuse to quarantine a broken test as a flake, and end it on a clean first-attempt pass', () => {
    const state = emptyState(new Date('2026-12-01T00:00:00Z'));
    retriedRuns(state, 24);

    const plan = planEntries({ state, projects, quarantines: [], pending: [], today: '2026-12-07' });

    expect(plan.admitted).toEqual([]);
    expect(plan.refused.find((refusal) => refusal.id === masked)?.kind).toBe('broken');

    const run = { id: 5000, at: '2026-12-08T00:00:00Z', pr: 5000 };
    ingest(state, run, [row(masked, run, { state: 'passed' })]);

    expect(state.identities[masked]?.firstAttemptFailures).toBe(0);
    expect(state.identities[masked]?.brokenSince).toBeUndefined();
    expect(brokenTests(state, new Date('2026-12-08T00:00:00Z'))).toEqual([]);
  });

  it('should read a state written before the count from the executions its events and open failures name', () => {
    const events = Array.from(
      { length: 20 },
      (_, index): FlakeEvent => ({
        kind: 'retry',
        at: '2026-12-01T00:00:00Z',
        run: index,
        attempt: 1,
        failedRun: index,
        failedAttempt: 1,
        variant: 'linux-x64',
        execution: 31 + index,
      }),
    );
    const before = { executions: 50, events, openFailures: [], passStreak: 0 };

    expect(firstAttemptFailures(before)).toBe(20);
    expect(firstAttemptFailures({ ...before, executions: 51, passStreak: 1 })).toBe(0);
    expect(firstAttemptFailures({ ...before, firstAttemptFailures: 3 })).toBe(3);
  });
});
