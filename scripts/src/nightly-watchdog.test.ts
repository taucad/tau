import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

import {
  alertPayload,
  cadenceAlertUid,
  cadenceVerdicts,
  candidateRunNumber,
  judge,
  judgeCandidates,
  judgeDebt,
  judgeLedgerJob,
  ledgerJobVerdict,
  readAllRuns,
  judgeNeverQuarantine,
  judgeQuarantine,
  judgeRuns,
  judgeStagingCadence,
  maxAge,
  nightlyVerdicts,
  scheduledWorkflows,
  judgeInbox,
  judgeMain,
  judgeQuarantinePulls,
  mainAlertUid,
  parseInboxVerdicts,
} from '#nightly-watchdog.js';
import type {
  CandidateRun,
  MainRun,
  LedgerRun,
  OpenPull,
  RunJob,
  ScheduledRun,
  ScheduledWorkflow,
  Verdict,
} from '#nightly-watchdog.js';
import { emptyState } from '#ci-flake-ledger-state.js';
import type { FlakeEvent, IdentityState, LedgerState } from '#ci-flake-ledger-state.js';
import type { WorkspaceProject } from '#ci-flake-quarantine-entry.js';
import type { InboxIssue } from '#ci-flake-metrics-inbox.js';
import { identityMarker } from '#flake-regression.js';

const now = new Date('2026-11-08T18:30:00Z');
const daily: ScheduledWorkflow = { file: 'e2e-nightly.yml', name: 'E2E nightly', crons: ['23 13 * * *'] };
const weekly: ScheduledWorkflow = { file: 'pin-freshness.yml', name: 'Pin freshness', crons: ['17 6 * * 1'] };
const run = (createdAt: string, status: string, conclusion: string | undefined): ScheduledRun => ({
  status,
  conclusion,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
  created_at: createdAt,
  // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
  html_url: 'https://github.com/taucad/tau/actions/runs/1',
});

describe('nightly watchdog', () => {
  it('should allow a daily cron 36 hours and a weekly cron 8 days', () => {
    expect(maxAge(daily.crons)).toBe(36 * 60 * 60 * 1000);
    expect(maxAge(weekly.crons)).toBe(8 * 24 * 60 * 60 * 1000);
  });

  it('should pass a successful or skipped run in its window', () => {
    expect(judge(daily, run('2026-11-08T13:23:00Z', 'completed', 'success'), now).state).toBe('ok');
    expect(judge(daily, run('2026-11-08T13:23:00Z', 'completed', 'skipped'), now).state).toBe('ok');
  });

  it('should fail a red or cancelled run', () => {
    expect(judge(daily, run('2026-11-08T13:23:00Z', 'completed', 'failure'), now).state).toBe('failed');
    expect(judge(daily, run('2026-11-08T13:23:00Z', 'completed', 'cancelled'), now).state).toBe('failed');
  });

  it('should report a run still in progress as pending', () => {
    expect(judge(daily, run('2026-11-08T13:23:00Z', 'in_progress', undefined), now).state).toBe('pending');
  });

  it('should report a missing or stale scheduled run', () => {
    expect(judge(daily, undefined, now).state).toBe('missing');
    expect(judge(daily, run('2026-11-07T06:23:00Z', 'completed', 'success'), now).state).toBe('missing');
    expect(judge(weekly, run('2026-11-02T04:17:00Z', 'completed', 'success'), now).state).toBe('ok');
  });

  it('should build one alert per day that names each problem', () => {
    const payload = alertPayload(
      [judge(daily, run('2026-11-08T13:23:00Z', 'completed', 'failure'), now), judge(weekly, undefined, now)],
      now,
      'https://github.com/taucad/tau/actions/runs/9',
    );
    expect(payload.alert_uid).toBe('tau-nightly-2026-11-08');
    expect(payload.title).toBe('2 Tau nightly workflows need attention');
    expect(payload.message).toContain('E2E nightly (e2e-nightly.yml): failed, failure');
    expect(payload.message).toContain('Pin freshness (pin-freshness.yml): missing');
  });

  it('should find every scheduled workflow in the repository, including itself', async () => {
    const found = await scheduledWorkflows(resolve(import.meta.dirname, '../../.github/workflows'));
    const files = found.map((workflow) => workflow.file);
    expect(files).toEqual(expect.arrayContaining(['nightly-watchdog.yml', 'release-gate.yml']));
    // Retired nightlies (§ 5b): the release gate and the drift check replace them, so the watchdog skips them.
    expect(files).not.toContain('formal-nightly.yml');
    expect(files).not.toContain('shell-conformance.yml');
    // The e2e nightly is scheduled again (ring 2, ruling O2) and judged by its suites (`nightlyVerdicts`).
    expect(files).toContain('e2e-nightly.yml');
  });

  describe('a workflow scheduled more than once a day (release gate, C3)', () => {
    const gate: ScheduledWorkflow = {
      file: 'release-gate.yml',
      name: 'Release gate',
      crons: ['17 2 * * *', '23 10 * * *', '47 21 * * *'],
    };

    it('should watch the release gate as a daily scheduled workflow', async () => {
      const found = await scheduledWorkflows(resolve(import.meta.dirname, '../../.github/workflows'));
      expect(found.find((workflow) => workflow.file === 'release-gate.yml')).toMatchObject({
        name: 'Release gate',
        crons: gate.crons,
      });
      expect(maxAge(gate.crons)).toBe(36 * 60 * 60 * 1000);
    });

    it('should report a red run of the last 24 h even when a newer run passed or is running', () => {
      const red = judgeRuns(
        gate,
        [
          run('2026-11-08T10:23:00Z', 'completed', 'success'),
          run('2026-11-08T02:17:00Z', 'completed', 'failure'),
          run('2026-11-07T21:47:00Z', 'completed', 'success'),
        ],
        now,
      );
      expect(red.state).toBe('failed');
      expect(red.detail).toContain('failure');
      expect(
        judgeRuns(
          gate,
          [
            run('2026-11-08T10:23:00Z', 'in_progress', undefined),
            run('2026-11-08T02:17:00Z', 'completed', 'cancelled'),
          ],
          now,
        ).state,
      ).toBe('failed');
    });

    it('should judge by the newest run when nothing in the last 24 h was red', () => {
      const runs = [
        run('2026-11-08T10:23:00Z', 'completed', 'success'),
        run('2026-11-08T02:17:00Z', 'completed', 'skipped'),
        run('2026-11-07T10:23:00Z', 'completed', 'failure'),
      ];
      expect(judgeRuns(gate, runs, now).state).toBe('ok');
      expect(judgeRuns(gate, [run('2026-11-08T10:23:00Z', 'completed', 'failure')], now).state).toBe('failed');
      expect(judgeRuns(gate, [], now).state).toBe('missing');
      expect(judgeRuns(daily, [run('2026-11-08T13:23:00Z', 'in_progress', undefined)], now).state).toBe('pending');
    });
  });

  describe('drift check (WD-1b)', () => {
    // `drift-check.yml` waits for every workflow it dispatches and fails on a red one, so its own newest scheduled
    // run being green and recent covers both "it ran in the last 36 h" and "every dispatch it made is green".
    it('should watch the drift check as a daily scheduled workflow', async () => {
      const found = await scheduledWorkflows(resolve(import.meta.dirname, '../../.github/workflows'));
      const drift = found.find((workflow) => workflow.file === 'drift-check.yml');
      expect(drift).toMatchObject({ name: 'Drift check', crons: ['17 6 * * *'] });
      expect(maxAge(drift!.crons)).toBe(36 * 60 * 60 * 1000);
    });

    it('should report a missing drift run, and a drift run whose dispatch was red', () => {
      const drift: ScheduledWorkflow = { file: 'drift-check.yml', name: 'Drift check', crons: ['17 6 * * *'] };
      // Synthetic: the newest drift run is 37 h old, so the check did not run in its window.
      expect(judge(drift, run('2026-11-07T05:30:00Z', 'completed', 'success'), now).state).toBe('missing');
      expect(judge(drift, undefined, now).state).toBe('missing');
      expect(judge(drift, run('2026-11-08T06:20:00Z', 'completed', 'failure'), now).state).toBe('failed');
      expect(judge(drift, run('2026-11-08T06:20:00Z', 'completed', 'success'), now).state).toBe('ok');
    });
  });

  describe('candidate shell and packaged gates (WD-1a, WD-1c)', () => {
    const candidate = (number: number, createdAt: string): CandidateRun => ({
      id: number * 10,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
      run_number: number,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
      created_at: createdAt,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
      html_url: `https://github.com/taucad/tau/actions/runs/${number * 10}`,
    });
    const job = (name: string, conclusion: string | undefined, status = 'completed'): RunJob => ({
      name,
      status,
      conclusion,
    });
    const greenShell = [
      job('Shell gate / Shell conformance on LNX-U', 'success'),
      job('Shell gate / Shell conformance on MAC-A', 'success'),
    ];
    const greenPackaged = [job('Packaged desktop gate / Packaged desktop end-to-end (darwin-arm64)', 'success')];
    const green = [...greenShell, ...greenPackaged];

    it('should read the build number from a candidate tag', () => {
      expect(candidateRunNumber('desktop-staging@0.4.1-staging.953')).toBe(953);
      expect(candidateRunNumber('desktop@0.4.1')).toBeUndefined();
    });

    it('should pass a recent candidate whose gate jobs are green', () => {
      const verdicts = judgeCandidates({
        tags: ['desktop-staging@0.4.1-staging.953'],
        runs: [candidate(953, '2026-11-08T03:17:00Z')],
        jobsOf: () => green,
        now,
      });
      expect(verdicts.map((verdict) => [verdict.workflow.name, verdict.state])).toEqual([
        ['Candidate shell gate', 'ok'],
        ['Candidate packaged gate', 'ok'],
      ]);
    });

    it('should fail a recent candidate whose gate is red, cancelled or absent', () => {
      const runs = [
        candidate(951, '2026-11-08T01:00:00Z'),
        candidate(952, '2026-11-08T02:00:00Z'),
        candidate(953, '2026-11-08T03:00:00Z'),
      ];
      const jobs: Record<number, readonly RunJob[]> = {
        9510: [job('Shell gate / Shell conformance on LNX-U', 'failure'), job('Packaged desktop gate', 'skipped')],
        9520: [job('Shell gate / Shell conformance on MAC-X', 'cancelled'), ...greenPackaged],
        9530: [job('Tag the staging desktop candidate', 'success')],
      };
      const verdicts = judgeCandidates({
        tags: [
          'desktop-staging@0.4.1-staging.951',
          'desktop-staging@0.4.1-staging.952',
          'desktop-staging@0.4.1-staging.953',
        ],
        runs,
        jobsOf: (run) => jobs[run.id] ?? [],
        now,
      });
      expect(verdicts.map((verdict) => verdict.state)).toEqual([
        'failed',
        'failed',
        'failed',
        'ok',
        'failed',
        'failed',
      ]);
      expect(verdicts[1]?.detail).toContain('packaged desktop gate not green (skipped)');
      expect(verdicts[4]?.detail).toContain('no gate jobs');
    });

    it('should fail a recent candidate whose shell gate is green but whose packaged gate is red or absent (WD-1c)', () => {
      const runs = [candidate(961, '2026-11-08T01:00:00Z'), candidate(962, '2026-11-08T02:00:00Z')];
      const jobs: Record<number, readonly RunJob[]> = {
        9610: [...greenShell, job('Packaged desktop gate / Packaged desktop end-to-end (darwin-arm64)', 'failure')],
        9620: greenShell,
      };
      const verdicts = judgeCandidates({
        tags: ['desktop-staging@0.4.1-staging.961', 'desktop-staging@0.4.1-staging.962'],
        runs,
        jobsOf: (run) => jobs[run.id] ?? [],
        now,
      });
      expect(verdicts.map((verdict) => [verdict.workflow.name, verdict.state])).toEqual([
        ['Candidate shell gate', 'ok'],
        ['Candidate packaged gate', 'failed'],
        ['Candidate shell gate', 'ok'],
        ['Candidate packaged gate', 'failed'],
      ]);
      expect(verdicts[1]?.detail).toContain('packaged desktop gate not green (failure)');
      expect(verdicts[3]?.detail).toContain('packaged desktop gate not green (no gate jobs)');
    });

    it('should flag a synthetic candidate tag that no release run cut', () => {
      const verdicts = judgeCandidates({
        tags: ['desktop-staging@0.4.1-staging.999'],
        runs: [candidate(953, '2026-11-08T03:17:00Z')],
        jobsOf: () => green,
        now,
      });
      expect(verdicts.map((verdict) => verdict.state)).toEqual(['missing']);
      expect(verdicts[0]?.detail).toContain('no release run cut it');
    });

    it('should ignore candidates older than 36 hours and tags of runs outside the listed page', () => {
      const verdicts = judgeCandidates({
        tags: ['desktop-staging@0.4.1-staging.900', 'desktop-staging@0.4.1-staging.950'],
        runs: [candidate(950, '2026-11-06T03:17:00Z'), candidate(953, '2026-11-08T03:17:00Z')],
        jobsOf: () => [],
        now,
      });
      expect(verdicts).toEqual([]);
    });
  });

  describe('desktop staging cadence (staging CD R1)', () => {
    // A run's id is its number here, so the jobs tables below are keyed by run number.
    const cut = (number: number, createdAt: string, outcome: string): CandidateRun => ({
      id: number,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
      run_number: number,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
      created_at: createdAt,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
      html_url: `https://github.com/taucad/tau/actions/runs/${number}`,
      status: outcome === 'in_progress' ? 'in_progress' : 'completed',
      ...(outcome === 'in_progress' ? {} : { conclusion: outcome }),
    });
    const job = (name: string, conclusion: string | undefined, status = 'completed'): RunJob => ({
      name,
      status,
      conclusion,
    });
    const redRehearsal = [
      job('Select the staging desktop candidate', 'success'),
      job('Shell gate / Shell conformance on LNX-U (stock ubuntu guest)', 'success'),
      job('Packaged desktop gate / Packaged desktop end-to-end (darwin-arm64)', 'success'),
      job("Rehearsal gate / Rehearsal over the base release's profile (T-REH.2)", 'failure'),
      job('Tag the staging desktop candidate', 'skipped'),
    ];
    const redShell = [
      job('Select the staging desktop candidate', 'success'),
      job('Shell gate / Shell conformance on LNX-D (stock debian guest)', 'failure'),
      job('Packaged desktop gate', 'skipped'),
      job('Tag the staging desktop candidate', 'skipped'),
    ];
    // A green CI run while a release build is in flight: the selection runs, every gate is skipped.
    const noCut = [job('Select the staging desktop candidate', 'success'), job('Shell gate', 'skipped')];
    const tags = ['desktop-staging@0.6.0-staging.1984', 'desktop-staging@0.6.0-staging.1995'];

    it('should fail when no tag is newer than 12 hours and two or more cuts after it failed', () => {
      const runs = [
        cut(1995, '2026-11-08T00:00:00Z', 'success'),
        cut(2008, '2026-11-08T06:00:00Z', 'failure'),
        cut(2040, '2026-11-08T12:00:00Z', 'failure'),
        cut(2041, '2026-11-08T13:00:00Z', 'success'),
      ];
      const jobs: Record<number, readonly RunJob[]> = {
        2008: redShell,
        2040: redRehearsal,
        2041: noCut,
      };
      const verdict = judgeStagingCadence({
        tags,
        runs,
        jobsOf: (run) => jobs[run.id] ?? [],
        now,
      });
      expect(verdict.workflow.name).toBe('Desktop staging cadence');
      expect(verdict.state).toBe('failed');
      expect(verdict.detail).toBe(
        'no tag for 18 h (newest desktop-staging@0.6.0-staging.1995); 2 cuts failed since in the last 36 h, newest 2040 red in Rehearsal gate',
      );
      expect(verdict.url).toBe('https://github.com/taucad/tau/actions/runs/2040');
    });

    it('should pass a recent tag, a single failed cut, a quiet day and runs that never cut', () => {
      const judgeWith = (runs: readonly CandidateRun[], jobs: Record<number, readonly RunJob[]>): string =>
        judgeStagingCadence({
          tags,
          runs,
          jobsOf: (run) => jobs[run.id] ?? [],
          now,
        }).state;
      // Tagged 6 h ago, two cuts failed since: not yet a stall.
      expect(
        judgeWith(
          [
            cut(1995, '2026-11-08T12:30:00Z', 'success'),
            cut(2008, '2026-11-08T14:00:00Z', 'failure'),
            cut(2009, '2026-11-08T15:00:00Z', 'failure'),
          ],
          { 2008: redShell, 2009: redShell },
        ),
      ).toBe('ok');
      // Tagged 18 h ago, one failed cut: the next green push retries.
      expect(
        judgeWith([cut(1995, '2026-11-08T00:30:00Z', 'success'), cut(2008, '2026-11-08T06:00:00Z', 'failure')], {
          2008: redShell,
        }),
      ).toBe('ok');
      // Tagged 18 h ago, nothing merged since.
      expect(judgeWith([cut(1995, '2026-11-08T00:30:00Z', 'success')], {})).toBe('ok');
      // Failed selections that never started a gate, and a cut still running, are not failed cuts.
      expect(
        judgeWith(
          [
            cut(1995, '2026-11-08T00:30:00Z', 'success'),
            cut(2008, '2026-11-08T06:00:00Z', 'failure'),
            cut(2009, '2026-11-08T07:00:00Z', 'cancelled'),
            cut(2010, '2026-11-08T08:00:00Z', 'in_progress'),
          ],
          {
            2008: [job('Select the staging desktop candidate', 'failure')],
            2009: [],
            2010: redShell,
          },
        ),
      ).toBe('ok');
    });

    it('should count a cut a red gate ended early (R7) and name the gate that failed, not those it cancelled', () => {
      const failFast = [
        job('Select the staging desktop candidate', 'success'),
        job('Shell gate / Shell conformance on LNX-U (stock ubuntu guest)', 'success'),
        job("Rehearsal gate / Rehearsal over the base release's profile (T-REH.2)", 'failure'),
        job('Packaged desktop gate / Packaged desktop end-to-end (darwin-arm64)', 'cancelled'),
        job('End the cut on a red rehearsal gate', 'success'),
        job('Tag the staging desktop candidate', 'skipped'),
      ];
      const runs = [
        cut(1995, '2026-11-08T00:00:00Z', 'success'),
        cut(2008, '2026-11-08T06:00:00Z', 'cancelled'),
        cut(2040, '2026-11-08T12:00:00Z', 'cancelled'),
      ];
      const jobs: Record<number, readonly RunJob[]> = { 2008: failFast, 2040: failFast };
      const verdict = judgeStagingCadence({ tags, runs, jobsOf: (run) => jobs[run.id] ?? [], now });
      expect(verdict.state).toBe('failed');
      expect(verdict.detail).toContain('2 cuts failed since in the last 36 h, newest 2040 red in Rehearsal gate');
      expect(verdict.detail).not.toContain('Packaged desktop gate');
    });

    it('should count cuts that failed in the 36-hour window when the newest tag is older than every listed run', () => {
      const runs = [
        cut(2100, '2026-11-06T00:00:00Z', 'failure'),
        cut(2101, '2026-11-08T01:00:00Z', 'failure'),
        cut(2102, '2026-11-08T02:00:00Z', 'cancelled'),
      ];
      const jobs: Record<number, readonly RunJob[]> = {
        2100: redShell,
        2101: redShell,
        2102: redRehearsal,
      };
      const verdict = judgeStagingCadence({
        tags,
        runs,
        jobsOf: (run) => jobs[run.id] ?? [],
        now,
      });
      expect(verdict.state).toBe('failed');
      expect(verdict.detail).toBe(
        'no tag for over 66 h (newest desktop-staging@0.6.0-staging.1995); 2 cuts failed since in the last 36 h, newest 2102 red in Rehearsal gate',
      );
    });
  });

  describe('the 6-hourly cadence-only run (staging CD R2)', () => {
    it('should keep only the staging cadence row and alert under its own daily id', () => {
      const cadence = judgeStagingCadence({ tags: [], runs: [], jobsOf: () => [], now });
      const gateRow: Verdict = { workflow: daily, state: 'failed', detail: 'failure' };
      expect(cadenceVerdicts([gateRow, cadence])).toEqual([cadence]);
      expect(cadenceAlertUid(now)).toBe('tau-staging-cadence-2026-11-08');
      expect(cadenceAlertUid(now)).not.toBe(alertPayload([gateRow], now, '').alert_uid);
    });

    it('should run cadence-only from the 6-hourly crons and everything from the 18:30 one', () => {
      const workflow = load(
        readFileSync(resolve(import.meta.dirname, '../../.github/workflows/nightly-watchdog.yml'), 'utf8'),
      ) as {
        readonly on: { readonly schedule: ReadonlyArray<{ readonly cron: string }> };
        readonly jobs: { readonly watch: { readonly steps: ReadonlyArray<{ readonly env?: Record<string, string> }> } };
      };
      expect(workflow.on.schedule.map((entry) => entry.cron)).toEqual(['30 18 * * *', '47 0,6,12 * * *', '13 * * * *']);
      const env = workflow.jobs.watch.steps.find((step) => step.env?.['CADENCE_ONLY'])?.env;
      expect(env?.['CADENCE_ONLY']).toContain("github.event.schedule == '47 0,6,12 * * *' && '--cadence-only'");
      expect(env?.['MAIN_ONLY']).toContain("github.event.schedule == '13 * * * *' && '--main-only'");
    });
  });

  describe('flake quarantine expiry (FQ-9)', () => {
    const entry = (expiryDay: string, renewed = false): Record<string, unknown> => ({
      test: 'src/store.test.ts > store > should keep the order',
      issue: 12,
      expires: expiryDay,
      ...(renewed ? { renewal: { by: 'rifont', on: '2026-12-01' } } : {}),
    });
    const file = (entries: unknown[]): { path: string; text: string } => ({
      path: 'packages/host/quarantine.json',
      text: JSON.stringify({ entries }),
    });

    it('should page for an entry on its expiry day and every day after, and not before', () => {
      const verdicts = judgeQuarantine(
        [file([entry('2026-12-04'), entry('2026-12-01', true), entry('2026-12-05'), 'not an entry'])],
        '2026-12-04',
      );

      expect(verdicts.map((verdict) => [verdict.state, verdict.detail])).toEqual([
        [
          'failed',
          'src/store.test.ts > store > should keep the order (owner issue #12) expires today: the flake ledger removes the entry and the test gates again; the operator may renew it once, to 28 days',
        ],
        [
          'failed',
          'src/store.test.ts > store > should keep the order (owner issue #12) expired on 2026-12-01: the flake ledger removes the entry and the test gates again',
        ],
      ]);
      expect(verdicts[0]).toMatchObject({
        workflow: { file: 'packages/host/quarantine.json', name: 'Flake quarantine expiry' },
        url: 'https://github.com/taucad/tau/issues/12',
      });
    });

    it('should name and link an owner issue on the flake tracker (ruling O4)', () => {
      const [verdict] = judgeQuarantine(
        [file([{ ...entry('2026-12-04'), tracker: 'taucad/tau-brain' }])],
        '2026-12-04',
      );
      expect(verdict?.detail).toContain('(owner issue taucad/tau-brain#12)');
      expect(verdict?.url).toBe('https://github.com/taucad/tau-brain/issues/12');
    });

    it('should read nothing from a malformed quarantine.json', () => {
      expect(judgeQuarantine([{ path: 'a/quarantine.json', text: 'not json' }], '2026-12-04')).toEqual([]);
    });
  });

  describe('flake ledger job (FQ-11)', () => {
    const ledgerRun = (createdAt: string, conclusion: string, event = 'workflow_run'): LedgerRun => ({
      ...run(createdAt, 'completed', conclusion),
      event,
    });

    it('should pass when no ledger run of the last 24 h failed', () => {
      expect(judgeLedgerJob([], now)).toMatchObject({ state: 'ok', workflow: { file: 'flake-ledger.yml' } });
      // Older than 24 h, a scheduled run (the scheduled-workflow row reports it) and a replaced run.
      expect(
        judgeLedgerJob(
          [
            ledgerRun('2026-11-07T10:00:00Z', 'failure'),
            ledgerRun('2026-11-08T04:41:00Z', 'failure', 'schedule'),
            ledgerRun('2026-11-08T12:00:00Z', 'cancelled'),
          ],
          now,
        ).state,
      ).toBe('ok');
    });

    it('should fail on a red or timed-out ledger run of the last 24 h, linking the newest', () => {
      const verdict = judgeLedgerJob(
        [ledgerRun('2026-11-08T09:00:00Z', 'failure'), ledgerRun('2026-11-08T12:00:00Z', 'timed_out')],
        now,
      );
      expect(verdict.state).toBe('failed');
      expect(verdict.detail).toMatch(/^2 red ledger runs in the last 24 h \(newest timed_out\)/u);
      expect(verdict.url).toBe('https://github.com/taucad/tau/actions/runs/1');
      expect(judgeLedgerJob([ledgerRun('2026-11-08T12:00:00Z', 'startup_failure')], now).state).toBe('failed');
    });

    it('should report a ledger run listing it cannot read as a failed row, not stop the report', async () => {
      const failed = await ledgerJobVerdict(async () => {
        throw new Error('GitHub API 503');
      }, now);
      expect(failed).toMatchObject({
        workflow: { file: 'flake-ledger.yml' },
        state: 'failed',
        detail: "the ledger job's runs could not be read: GitHub API 503",
      });
      const read = await ledgerJobVerdict(async () => [ledgerRun('2026-11-08T12:00:00Z', 'success')], now);
      expect(read.state).toBe('ok');
    });

    it('should read every page of the ledger runs, and fail closed when a listing stops short of its count', async () => {
      const page = (count: number, total: number): { total_count: number; workflow_runs: LedgerRun[] } => ({
        // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
        total_count: total,
        // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
        workflow_runs: Array.from({ length: count }, () => ledgerRun('2026-11-08T12:00:00Z', 'success')),
      });
      expect(await readAllRuns(async (number) => page(number === 1 ? 100 : 20, 120))).toHaveLength(120);
      expect(await readAllRuns(async () => page(0, 0))).toEqual([]);
      // A page past the end reports a total of 0: the first page's count still decides.
      await expect(readAllRuns(async (number) => (number === 1 ? page(100, 150) : page(0, 0)))).rejects.toThrow(
        'the listing ended at 100 of 150 runs',
      );
      // The API returns at most 1,000 results for a filtered listing.
      await expect(readAllRuns(async () => page(100, 1500))).rejects.toThrow('at or over the listing cap of 1000');
      await expect(readAllRuns(async () => page(100, 1000))).rejects.toThrow('1000 ledger runs in a day');
      expect(await readAllRuns(async (number) => page(number <= 9 ? 100 : 99, 999))).toHaveLength(999);
    });
  });

  describe('flake quarantine debt (FQ-11)', () => {
    const file = (path: string, count: number): { path: string; text: string } => ({
      path,
      text: JSON.stringify({ entries: Array.from({ length: count }, (_, index) => ({ test: `t${index}` })) }),
    });

    it('should pass below both caps and name the fullest file', () => {
      const verdict = judgeDebt([file('apps/ui/quarantine.json', 3), file('apps/ui-e2e/quarantine.json', 7)]);
      expect(verdict).toMatchObject({
        state: 'ok',
        detail: '10 of 20 entries in the workspace; fullest apps/ui-e2e/quarantine.json 7 of 8',
      });
      expect(judgeDebt([]).detail).toBe('0 of 20 entries in the workspace');
    });

    it('should page when a project or the workspace is at its cap', () => {
      const project = judgeDebt([file('apps/ui-e2e/quarantine.json', 8)]);
      expect(project.state).toBe('failed');
      expect(project.detail).toContain('; apps/ui-e2e/quarantine.json 8 of 8: a new qualifying flake is refused');
      const workspace = judgeDebt([0, 1, 2, 3].map((index) => file(`libs/p${index}/quarantine.json`, 5)));
      expect(workspace.state).toBe('failed');
      expect(workspace.detail).toMatch(/^the quarantine debt is full: 20 of 20 entries in the workspace: /u);
      expect(judgeDebt([{ path: 'a/quarantine.json', text: 'not json' }]).state).toBe('ok');
    });
  });

  describe('never-quarantine flake (FQ-11)', () => {
    const projects = new Map<string, WorkspaceProject>([
      ['api', { name: 'api', root: 'apps/api', tags: [] }],
      ['ui', { name: 'ui', root: 'apps/ui', tags: [] }],
    ]);
    const event = (at: string, shadow = false): FlakeEvent => ({
      kind: 'same-hash',
      at,
      run: 2,
      attempt: 1,
      failedRun: 1,
      failedAttempt: 1,
      variant: 'linux-x64',
      execution: 1,
      ...(shadow ? { shadow: true } : {}),
    });
    const identity = (project: string, file: string, events: FlakeEvent[]): IdentityState => ({
      project,
      targetKey: 'test',
      file,
      firstSeen: '2026-11-01T00:00:00Z',
      lastSeen: '2026-11-08T00:00:00Z',
      lastFailure: '2026-11-08T00:00:00Z',
      executions: 10,
      failures: 1,
      retriedPasses: 0,
      passStreak: 0,
      variants: {},
      events,
      openFailures: [],
      passHashes: [],
      failureShas: [],
      aliases: [],
    });
    const state = (identities: Record<string, IdentityState>): LedgerState => ({ ...emptyState(now), identities });

    it('should page on a gating flake event of the last 24 h of a never-quarantine test', () => {
      const verdicts = judgeNeverQuarantine(
        state({
          'api › src/billing/charge.test.ts > charge > should charge once': identity(
            'api',
            'src/billing/charge.test.ts',
            [event('2026-11-08T10:00:00Z')],
          ),
          // Quarantinable: the entry rule handles it.
          'ui › src/viewer.test.ts > viewer > should render': identity('ui', 'src/viewer.test.ts', [
            event('2026-11-08T10:00:00Z'),
          ]),
          // Older than 24 h, a shadow row's event, a project the checkout lacks.
          'api › src/auth/old.test.ts > a': identity('api', 'src/auth/old.test.ts', [event('2026-11-07T10:00:00Z')]),
          'api › src/auth/shadow.test.ts > a': identity('api', 'src/auth/shadow.test.ts', [
            event('2026-11-08T10:00:00Z', true),
          ]),
          'gone › src/auth/x.test.ts > a': identity('gone', 'src/auth/x.test.ts', [event('2026-11-08T10:00:00Z')]),
        }),
        projects,
        { now },
      );
      expect(verdicts).toEqual([
        {
          workflow: { file: 'flake-ledger', name: 'Never-quarantine flake', crons: [] },
          state: 'failed',
          detail:
            'api › src/billing/charge.test.ts > charge > should charge once (money (billing)): 1 flake event in the last 24 h, failing run 1: it keeps gating; the agent owes a class within 24 hours',
        },
      ]);
    });

    describe('paging only when escalated or unclaimed after two hours (W9)', () => {
      const id = 'api › src/billing/charge.test.ts > charge > should charge once';
      const flaky = state({ [id]: identity('api', 'src/billing/charge.test.ts', [event('2026-11-08T10:00:00Z')]) });
      const issue = (labels: string[], createdAt: string, comments: InboxIssue['comments'] = []): InboxIssue => ({
        number: 3113,
        state: 'open',
        createdAt,
        labels: ['flake', ...labels],
        body: `${identityMarker(id)}\nowner issue`,
        comments,
      });
      const claim = (at: string): InboxIssue['comments'][number] => ({
        body: `<!-- flake-claim: session=https://claude.ai/code/session_a at=${at} attempt=1 -->`,
        author: 'rifont',
        at,
      });
      const verdictOf = (issues: InboxIssue[]): { state: string; detail: string } => {
        const [verdict] = judgeNeverQuarantine(flaky, projects, { now, issues });
        return { state: verdict?.state ?? '', detail: verdict?.detail ?? '' };
      };

      it('should not page while a new issue waits less than two hours for its claim', () => {
        expect(verdictOf([issue([], '2026-11-08T17:00:00Z')])).toMatchObject({
          state: 'ok',
          detail: expect.stringContaining("waiting for the fixer's next run (#3113, unclaimed 1.5 h)") as unknown,
        });
      });

      it('should page an issue unclaimed for more than two hours', () => {
        expect(verdictOf([issue([], '2026-11-08T16:00:00Z')])).toMatchObject({
          state: 'failed',
          detail: expect.stringContaining('unclaimed for 2.5 h (#3113)') as unknown,
        });
      });

      it('should not page an issue the agent holds, and page one whose claim lapsed two hours ago', () => {
        expect(
          verdictOf([issue(['flake:in-progress'], '2026-11-08T10:00:00Z', [claim('2026-11-08T15:00:00Z')])]),
        ).toMatchObject({
          state: 'ok',
          detail: expect.stringContaining('claimed by the flake agent (#3113') as unknown,
        });
        expect(verdictOf([issue(['flake:awaiting-review'], '2026-11-08T10:00:00Z')]).state).toBe('ok');
        // Claimed at 10:00, expired at 16:00, unclaimed since: 2.5 h.
        expect(
          verdictOf([issue(['flake:in-progress'], '2026-11-08T09:00:00Z', [claim('2026-11-08T10:00:00Z')])]),
        ).toMatchObject({ state: 'failed', detail: expect.stringContaining('unclaimed for 2.5 h') as unknown });
      });

      it('should page an escalated issue at once', () => {
        expect(verdictOf([issue(['flake:needs-operator'], '2026-11-08T18:00:00Z')])).toMatchObject({
          state: 'failed',
          detail: expect.stringContaining('escalated to the operator (#3113, `flake:needs-operator`)') as unknown,
        });
      });

      it('should page a flake with no open owner issue two hours after its event, and not before', () => {
        expect(verdictOf([{ ...issue([], '2026-11-08T17:00:00Z'), state: 'closed' }])).toMatchObject({
          state: 'failed',
          detail: expect.stringContaining('no open owner issue 8.5 h after the event') as unknown,
        });
        const fresh = state({
          [id]: identity('api', 'src/billing/charge.test.ts', [event('2026-11-08T17:30:00Z')]),
        });
        expect(judgeNeverQuarantine(fresh, projects, { now, issues: [] })[0]?.state).toBe('ok');
      });
    });

    it('should report a healthy row with no such event or no ledger state', () => {
      expect(judgeNeverQuarantine(state({}), projects, { now })).toMatchObject([{ state: 'ok' }]);
      expect(judgeNeverQuarantine(undefined, projects, { now })).toMatchObject([
        { state: 'ok', detail: 'no ledger state yet' },
      ]);
    });
  });
});

describe('the inbox job hand-off (ruling O4)', () => {
  const workflow = load(
    readFileSync(resolve(import.meta.dirname, '../../.github/workflows/nightly-watchdog.yml'), 'utf8'),
  ) as {
    readonly jobs: Record<
      string,
      {
        readonly if?: string;
        readonly needs?: string;
        readonly environment?: unknown;
        readonly permissions?: Record<string, string>;
        readonly outputs?: Record<string, string>;
        readonly steps: ReadonlyArray<{
          readonly id?: string;
          readonly run?: string;
          readonly with?: Record<string, string>;
          readonly env?: Record<string, string>;
        }>;
      }
    >;
  };

  it('should pass the rows it reads back unchanged', () => {
    const rows: Verdict[] = [
      { workflow: { file: 'flake inbox', name: 'Flake issue unclaimed', crons: [] }, state: 'ok', detail: 'none' },
      {
        workflow: { file: 'flake-ledger', name: 'Never-quarantine flake', crons: [] },
        state: 'failed',
        detail: 'escalated',
        url: 'https://github.com/taucad/tau-brain/issues/3',
      },
    ];
    expect(parseInboxVerdicts(JSON.stringify(rows))).toEqual(rows);
  });

  it('should page for every inbox row when the job did not report', () => {
    for (const text of ['', 'not json', '[]', '[{"state":"ok"}]']) {
      const rows = parseInboxVerdicts(text);
      expect(rows.map((row) => [row.workflow.name, row.state])).toEqual([
        ['Never-quarantine flake', 'failed'],
        ['Flake issue unclaimed', 'failed'],
        ['Flake claim expired', 'failed'],
      ]);
    }
  });

  it('should read the issues in the flake-bot environment and alert from ci-alerts', () => {
    const { inbox, watch } = workflow.jobs;
    expect(inbox?.environment).toEqual({ name: 'flake-bot', deployment: false });
    expect(inbox?.permissions).toEqual({ contents: 'read', issues: 'read' });
    expect(inbox?.if).toContain("github.event.schedule != '47 0,6,12 * * *'");
    const mint = inbox?.steps.find((step) => step.id === 'flake-tracker');
    expect(mint?.with).toMatchObject({ repositories: 'tau-brain', 'permission-issues': 'read' });
    expect(inbox?.steps.find((step) => step.id === 'inbox')?.run).toContain('--inbox-verdicts "$GITHUB_OUTPUT"');
    expect(inbox?.outputs?.['verdicts']).toBe(`\${{ steps.inbox.outputs.verdicts }}`);
    expect(watch?.needs).toBe('inbox');
    expect(watch?.if).toBe(`\${{ !cancelled() }}`);
    expect(watch?.environment).toBe('ci-alerts');
    expect(watch?.permissions?.['issues']).toBeUndefined();
    const env = watch?.steps.find((step) => step.env?.['INBOX_VERDICTS'])?.env;
    expect(env?.['INBOX_VERDICTS']).toBe(`\${{ needs.inbox.outputs.verdicts }}`);
  });
});

describe('the flake inbox rows (W10)', () => {
  const inboxNow = new Date('2026-11-30T12:00:00Z');
  const issue = (number: number, overrides: Partial<InboxIssue> = {}): InboxIssue => ({
    number,
    url: `https://github.com/taucad/tau/issues/${number}`,
    state: 'open',
    createdAt: '2026-11-30T09:00:00Z',
    labels: ['flake'],
    body: '',
    comments: [],
    ...overrides,
  });
  const claim = (at: string): InboxIssue['comments'][number] => ({
    body: `<!-- flake-claim: session=https://claude.ai/code/session_x at=${at} attempt=1 -->`,
    author: 'rifont',
    at,
  });
  const failed = (issues: InboxIssue[]): Array<[string, string]> =>
    judgeInbox(issues, inboxNow)
      .filter((verdict) => verdict.state === 'failed')
      .map((verdict) => [verdict.workflow.name, verdict.detail]);

  it('should report one healthy row per kind when nothing is stuck', () => {
    expect(judgeInbox([issue(1)], inboxNow).map((verdict) => [verdict.workflow.name, verdict.state])).toEqual([
      ['Flake issue unclaimed', 'ok'],
      ['Flake claim expired', 'ok'],
    ]);
  });

  it('should flag a claimable issue unclaimed for more than 6 hours, and not one that waited less', () => {
    expect(
      failed([issue(1, { createdAt: '2026-11-30T05:00:00Z' }), issue(2, { createdAt: '2026-11-30T07:00:00Z' })]),
    ).toEqual([
      ['Flake issue unclaimed', '#1 has waited 7.0 h for a claim: the fixer task is not running or not claiming'],
    ]);
    // Attempt 2 waits from the fixer's report after its first claim.
    expect(
      failed([
        issue(3, {
          createdAt: '2026-11-28T00:00:00Z',
          labels: ['flake', 'flake:attempt-2'],
          comments: [
            claim('2026-11-30T01:00:00Z'),
            { body: 'Attempt 1 failed.', author: 'rifont', at: '2026-11-30T03:00:00Z' },
          ],
        }),
      ]),
    ).toEqual([
      ['Flake issue unclaimed', '#3 has waited 9.0 h for a claim: the fixer task is not running or not claiming'],
    ]);
    // An issue in review, verifying or with the operator is not claimable.
    expect(failed([issue(4, { createdAt: '2026-11-01T00:00:00Z', labels: ['flake', 'flake:verifying'] })])).toEqual([]);
  });

  it('should flag an in-progress claim that expired more than 12 hours ago, and not a live one', () => {
    const held = (at: string): InboxIssue =>
      issue(6, { createdAt: '2026-11-28T00:00:00Z', labels: ['flake', 'flake:in-progress'], comments: [claim(at)] });
    // Claimed 19 h ago: expired 13 h ago. The issue is also claimable, so it has waited 13 h for a claim.
    expect(failed([held('2026-11-29T17:00:00Z')])).toEqual([
      ['Flake issue unclaimed', '#6 has waited 13.0 h for a claim: the fixer task is not running or not claiming'],
      [
        'Flake claim expired',
        "#6's claim by https://claude.ai/code/session_x expired 13.0 h ago and nobody took it over",
      ],
    ]);
    // Expired 11 h ago: not yet.
    expect(failed([held('2026-11-29T19:00:00Z')]).map(([name]) => name)).toEqual(['Flake issue unclaimed']);
    // Live.
    expect(failed([held('2026-11-30T10:00:00Z')])).toEqual([]);
  });

  it('should flag every kind when the inbox cannot be read', () => {
    expect(judgeInbox(undefined, inboxNow).map((verdict) => verdict.state)).toEqual(['failed', 'failed']);
  });
});

describe('the stuck quarantine pull request row (CI flake strategy reset WP4)', () => {
  const pull = (number: number, ref: string, createdAt: string): OpenPull => ({
    number,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
    created_at: createdAt,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
    html_url: `https://github.com/taucad/tau/pull/${number}`,
    head: { ref },
  });

  it('should flag a flake ledger pull request open for more than two hours, and nothing else', () => {
    const verdicts = judgeQuarantinePulls(
      [
        pull(3258, 'flake-quarantine/2026-12-02', '2026-11-08T12:00:00Z'),
        pull(3300, 'flake-release/3156', '2026-11-08T17:00:00Z'),
        pull(3301, 'feature/flake-quarantine', '2026-11-01T00:00:00Z'),
      ],
      now,
    );

    expect(verdicts).toEqual([
      expect.objectContaining({ state: 'failed', url: 'https://github.com/taucad/tau/pull/3258' }),
    ]);
    expect(verdicts[0]?.detail).toContain('open 6.5 h');
  });

  it('should report a healthy row with none, and a problem when the pull requests cannot be read', () => {
    expect(judgeQuarantinePulls([], now)).toEqual([expect.objectContaining({ state: 'ok' })]);
    expect(judgeQuarantinePulls(undefined, now)).toEqual([expect.objectContaining({ state: 'failed' })]);
  });
});

describe('the e2e nightly (ring 2, WP5)', () => {
  const workflow: ScheduledWorkflow = {
    file: 'e2e-nightly.yml',
    name: 'E2E nightly',
    crons: ['41 7 * * *'],
  };

  it('should report each of the nightly rows under the workflow file, and alert only on failed and missing ones', async () => {
    const verdicts = await nightlyVerdicts(workflow, async () => [
      {
        name: 'E2E nightly',
        state: 'ok',
        detail: 'ran',
        url: 'https://example.test/1',
      },
      {
        name: 'E2E nightly suite ui-e2e test:e2e',
        state: 'red',
        detail: 'red for 3 days',
      },
      {
        name: 'E2E nightly suite desktop-e2e test:e2e:chat',
        state: 'failed',
        detail: 'red for 15 days',
      },
    ]);
    expect(verdicts.map((verdict) => [verdict.workflow.file, verdict.workflow.name, verdict.state])).toEqual([
      ['e2e-nightly.yml', 'E2E nightly', 'ok'],
      ['e2e-nightly.yml', 'E2E nightly suite ui-e2e test:e2e', 'red'],
      ['e2e-nightly.yml', 'E2E nightly suite desktop-e2e test:e2e:chat', 'failed'],
    ]);
    expect(
      alertPayload(
        verdicts.filter((verdict) => verdict.state === 'failed'),
        new Date(),
        'u',
      ).message,
    ).toContain('desktop-e2e test:e2e:chat');
  });

  it('should alert when the nightly cannot be read, rather than stop the report', async () => {
    const verdicts = await nightlyVerdicts(workflow, async () => {
      throw new Error('GitHub API 502');
    });
    expect(verdicts).toEqual([
      {
        workflow,
        state: 'failed',
        detail: "the nightly's runs could not be read: GitHub API 502",
      },
    ]);
  });
});

describe('the red main row (hourly main-only run)', () => {
  const at = new Date('2026-12-10T13:30:00Z');
  const ci = (
    id: number,
    createdAt: string,
    { conclusion, status = 'completed' }: { readonly conclusion?: string; readonly status?: string },
  ): MainRun => ({
    id,
    status,
    conclusion,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
    created_at: createdAt,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
    html_url: `https://github.com/taucad/tau/actions/runs/${id}`,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub REST field.
    head_sha: `${id}`.padEnd(40, '0'),
  });
  // The 2026-12-10 streak: green at 00:40, red from the 00:57 merge on, a cancelled and a running run on top.
  const runs = [
    ci(5, '2026-12-10T13:20:00Z', { status: 'in_progress' }),
    ci(4, '2026-12-10T13:10:00Z', { conclusion: 'cancelled' }),
    ci(3, '2026-12-10T12:48:00Z', { conclusion: 'failure' }),
    ci(2, '2026-12-10T00:57:00Z', { conclusion: 'failure' }),
    ci(1, '2026-12-10T00:40:00Z', { conclusion: 'success' }),
  ];

  it('should alert when main has been red for more than an hour, naming the newest red run and its jobs', () => {
    const verdict = judgeMain(runs, ['Standalone projects / Standalone projects (npm)'], at);
    expect(verdict.workflow.file).toBe('ci.yml');
    expect(verdict).toMatchObject({
      state: 'failed',
      detail:
        'red for 12.6 h over 2 pushes, since 200000000; newest 300000000 red in Standalone projects / Standalone projects (npm). A red main blocks the automatic staging release.',
      url: 'https://github.com/taucad/tau/actions/runs/3',
    });
  });

  it('should not alert within the first hour, nor when the newest decided run passed', () => {
    expect(judgeMain(runs, [], new Date('2026-12-10T01:30:00Z')).state).toBe('pending');
    expect(judgeMain([ci(6, '2026-12-10T13:25:00Z', { conclusion: 'success' }), ...runs], [], at).state).toBe('ok');
  });

  it('should alert when the runs cannot be read', () => {
    expect(judgeMain(undefined, [], at).state).toBe('failed');
  });

  it('should keep one alert id per red streak', () => {
    expect(mainAlertUid(runs)).toBe('tau-main-red-2');
    expect(mainAlertUid([ci(7, '2026-12-10T14:00:00Z', { conclusion: 'failure' }), ...runs])).toBe('tau-main-red-2');
    expect(
      mainAlertUid([
        ci(9, '2026-12-11T09:00:00Z', { conclusion: 'failure' }),
        ci(8, '2026-12-11T08:00:00Z', { conclusion: 'success' }),
        ...runs,
      ]),
    ).toBe('tau-main-red-9');
  });
});
