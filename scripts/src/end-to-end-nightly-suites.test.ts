/* eslint-disable @typescript-eslint/naming-convention -- Runs and jobs are GitHub REST JSON. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

import {
  alertDays,
  daysRed,
  fixOrDeleteDays,
  judgeNightly,
  missingHours,
  ownerLink,
  readOwners,
  suiteHistory,
  suiteOf,
  suiteResults,
  suiteTable,
} from '#end-to-end-nightly-suites.js';
import type { NightlyJob, RunWithJobs } from '#end-to-end-nightly-suites.js';

const root = resolve(import.meta.dirname, '../..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

type Step = {
  readonly name?: string;
  readonly run?: string;
  readonly env?: Record<string, string>;
};
type Job = {
  readonly name?: string;
  readonly if?: string;
  readonly needs?: readonly string[];
  readonly steps?: readonly Step[];
  readonly permissions?: Record<string, string>;
};
type Workflow = {
  readonly on: Record<string, unknown>;
  readonly jobs: Record<string, Job>;
};
type Target = {
  readonly dependsOn?: readonly unknown[];
  readonly metadata?: Record<string, unknown>;
};
type Project = {
  readonly name: string;
  readonly targets: Record<string, Target>;
};

const nightly = load(read('.github/workflows/e2e-nightly.yml')) as Workflow;
const projectOf = (path: string): Project => JSON.parse(read(path)) as Project;

const job = (name: string, conclusion: string | undefined = 'success', status = 'completed'): NightlyJob => ({
  name,
  status,
  conclusion,
  html_url: `https://github.com/taucad/tau/actions/runs/1/job/${name.length}`,
});
const night = (day: number, jobs: readonly NightlyJob[], extra: Partial<RunWithJobs['run']> = {}): RunWithJobs => ({
  run: {
    id: day,
    event: 'schedule',
    status: 'completed',
    conclusion: 'failure',
    created_at: `2026-12-${String(day).padStart(2, '0')}T07:41:00Z`,
    html_url: `https://github.com/taucad/tau/actions/runs/${day}`,
    head_branch: 'main',
    ...extra,
  },
  jobs,
});

describe('e2e nightly suites (ring 2, WP5)', () => {
  it('should group a sharded suite and its chat log validation, and leave the machinery out', () => {
    expect(suiteOf('Browser end-to-end (ui-e2e test:e2e 5/12)')).toBe('ui-e2e test:e2e');
    expect(suiteOf('Browser end-to-end (desktop-e2e test:e2e:chat)')).toBe('desktop-e2e test:e2e:chat');
    expect(suiteOf('Validate chat logs (ui-e2e test:e2e:timing-budgets)')).toBe('ui-e2e test:e2e:timing-budgets');
    expect(suiteOf('Cloud-build load tier')).toBe('Cloud-build load tier');
    expect(suiteOf('Plan nightly suites')).toBeUndefined();
    expect(suiteOf('Report the nightly suites')).toBeUndefined();
    expect(suiteOf('Timing-budget baseline')).toBeUndefined();
  });

  it('should fail a suite when any of its jobs failed, timed out or was cancelled', () => {
    const results = suiteResults([
      job('Browser end-to-end (ui-e2e test:e2e 1/2)'),
      job('Browser end-to-end (ui-e2e test:e2e 2/2)', 'cancelled'),
      job('Browser end-to-end (desktop-e2e test:e2e:chat)'),
      job('Cloud-build load tier', 'skipped'),
      job('Consumer parity (W22)', undefined, 'in_progress'),
    ]);
    expect(Object.fromEntries([...results].map(([suite, { result }]) => [suite, result]))).toEqual({
      'ui-e2e test:e2e': 'failed',
      'desktop-e2e test:e2e:chat': 'passed',
      'Cloud-build load tier': 'skipped',
      'Consumer parity (W22)': 'running',
    });
  });

  it('should date a red streak from its oldest failure since the last green night, and skip nights without the suite', () => {
    const chat = 'Browser end-to-end (desktop-e2e test:e2e:chat)';
    const runs = [
      night(30, [job(chat, 'failure')]),
      night(29, []),
      night(28, [job(chat, 'failure')]),
      night(27, [job(chat, 'skipped')]),
      night(26, [job(chat, 'timed_out')]),
      night(25, [job(chat)]),
      night(24, [job(chat, 'failure')]),
    ];
    const [history] = suiteHistory(runs);
    expect(history).toMatchObject({
      suite: 'desktop-e2e test:e2e:chat',
      result: 'failed',
      redSince: '2026-12-26T07:41:00Z',
      lastGreen: '2026-12-25T07:41:00Z',
    });
    expect(daysRed(history!, new Date('2026-12-30T18:30:00Z'))).toBe(4);
    const [green] = suiteHistory([night(30, [job(chat)]), night(29, [job(chat, 'failure')])]);
    expect(green).toMatchObject({
      suite: 'desktop-e2e test:e2e:chat',
      result: 'passed',
      lastGreen: '2026-12-30T07:41:00Z',
    });
    expect(green).not.toHaveProperty('redSince');
    expect(daysRed(green!, new Date('2026-12-30T18:30:00Z'))).toBe(0);
  });

  describe('the watchdog rows', () => {
    const owners = {
      'desktop-e2e test:e2e:chat': 'taucad/tau-brain#313',
      'ui-e2e test:e2e': 'taucad/tau-brain#315',
    };
    const plan = job('Plan nightly suites');
    const chat = 'Browser end-to-end (desktop-e2e test:e2e:chat)';

    it('should alert when no scheduled run was created in 26 hours', () => {
      expect(missingHours).toBe(26);
      const [row] = judgeNightly([night(10, [plan])], owners, new Date('2026-12-11T09:42:00Z'));
      expect(row).toMatchObject({ name: 'E2E nightly', state: 'missing' });
      expect(judgeNightly([], owners, new Date('2026-12-11T09:42:00Z'))[0]?.state).toBe('missing');
      expect(judgeNightly([night(10, [plan])], owners, new Date('2026-12-11T09:40:00Z'))[0]?.state).toBe('ok');
    });

    it('should alert when the run did not complete its suites, and wait for one in progress', () => {
      const now = new Date('2026-12-10T18:30:00Z');
      expect(judgeNightly([night(10, [job('Plan nightly suites', 'failure')])], owners, now)[0]?.state).toBe('failed');
      expect(judgeNightly([night(10, [plan], { conclusion: 'cancelled' })], owners, now)[0]?.state).toBe('failed');
      expect(
        judgeNightly([night(10, [plan], { status: 'in_progress', conclusion: undefined })], owners, now)[0]?.state,
      ).toBe('pending');
      // Red suites alone are the nightly working: the run row stays ok.
      expect(judgeNightly([night(10, [plan, job(chat, 'failure')])], owners, now)[0]?.state).toBe('ok');
    });

    it('should report a suite red under 14 days, alert from day 14, and call the fix-or-delete decision from day 30', () => {
      expect([alertDays, fixOrDeleteDays]).toEqual([14, 30]);
      const runs = (days: number): RunWithJobs[] =>
        Array.from({ length: days + 1 }, (_, index) => ({
          ...night(1, [plan, job(chat, 'failure')]),
          run: {
            ...night(1, []).run,
            id: index,
            created_at: new Date(Date.parse('2027-01-31T07:41:00Z') - index * 24 * 60 * 60 * 1000).toISOString(),
          },
        }));
      const now = new Date('2027-01-31T18:30:00Z');
      const suiteRow = (days: number) => judgeNightly(runs(days), owners, now).find((row) => row.name.includes('chat'));
      expect(suiteRow(13)).toMatchObject({ state: 'red' });
      expect(suiteRow(13)?.detail).toContain('alerts from day 14');
      expect(suiteRow(14)).toMatchObject({ state: 'failed' });
      expect(suiteRow(14)?.detail).toContain('owner taucad/tau-brain#313; fix or delete by 2027-02-16');
      expect(suiteRow(30)).toMatchObject({ state: 'failed' });
      expect(suiteRow(30)?.detail).toContain('past the 30-day fix-or-delete rule');
    });

    it('should alert for a suite with no owner, red or green, and stay quiet for a green owned suite', () => {
      const now = new Date('2026-12-10T18:30:00Z');
      const rows = judgeNightly(
        [night(10, [plan, job(chat), job('Browser end-to-end (viewer test:e2e:new)')])],
        owners,
        now,
      );
      expect(rows.map((row) => [row.name, row.state])).toEqual([
        ['E2E nightly', 'ok'],
        ['E2E nightly suite viewer test:e2e:new', 'failed'],
      ]);
    });
  });

  it('should write one table row per suite, red first, with its owner linked', () => {
    const table = suiteTable(
      suiteHistory([
        night(10, [
          job('Browser end-to-end (ui-e2e test:e2e 1/12)', 'failure'),
          job('Browser end-to-end (desktop-e2e test:e2e:chat)'),
        ]),
      ]),
      { 'ui-e2e test:e2e': 'taucad/tau-brain#315' },
      new Date('2026-12-12T18:30:00Z'),
    );
    const lines = table.split('\n');
    expect(lines[0]).toContain('1 of 2 suites green');
    expect(lines[4]).toContain('| `ui-e2e test:e2e` | [failed]');
    expect(lines[4]).toContain(
      '| 2 d (since 2026-12-10) | none | [taucad/tau-brain#315](https://github.com/taucad/tau-brain/issues/315) |',
    );
    expect(lines[5]).toContain('| `desktop-e2e test:e2e:chat` | [passed]');
    expect(lines[5]).toContain('| **none** |');
    expect(ownerLink('someone')).toBe('someone');
  });
});

describe('e2e-nightly.yml (ring 2, WP5)', () => {
  it('should run on a daily schedule again, and on dispatch (ruling O2)', () => {
    const schedule = nightly.on['schedule'] as ReadonlyArray<{
      readonly cron: string;
    }>;
    expect(schedule).toEqual([{ cron: '41 7 * * *' }]);
    expect(nightly.on).toHaveProperty('workflow_dispatch');
  });

  const nightlySuites = (path: string): string[] => {
    const project = projectOf(path);
    const target = project.targets['test:e2e:nightly'];
    expect(target?.metadata?.['jobPerDependency'], path).toBe(true);
    return (target?.dependsOn ?? []).map((dependency) => `${project.name} ${String(dependency)}`);
  };

  /** The 18 red or slow shadow rows the blueprint's "Shadow rows today" table sends to ring 2. */
  const ringTwoRows = [
    'desktop-e2e test:e2e:chat',
    'desktop-e2e test:e2e:print',
    'desktop-e2e test:e2e:project-recovery',
    'desktop-e2e test:e2e:project-workbench',
    'desktop-e2e test:e2e:reattach',
    'desktop-e2e test:e2e:two-client-browser',
    'desktop-e2e test:e2e:two-client-continue',
    'desktop-e2e test:e2e:two-client-live',
    'ui-e2e test:e2e:browser-host-chat',
    'ui-e2e test:e2e:journey-chat-1',
    'ui-e2e test:e2e:journey-chat-3',
    'ui-e2e test:e2e:journey-mobile-1',
    'ui-e2e test:e2e:journey-mobile-2',
    'ui-e2e test:e2e:journey-mobile-3',
    'ui-e2e test:e2e:journey-project-2',
    'ui-e2e test:e2e:journey-project-3',
    'ui-e2e test:e2e:journey-project-4',
    'ui-e2e test:e2e:journey-shell-2',
  ];
  /** The four ring 1 rows that went red there (dispatch 48272637397) and followed them, each with its own owner. */
  const redInRingOne = [
    'desktop-e2e test:e2e:sync-refusals',
    'ui-e2e test:e2e:journey-viewer-3',
    'viewer test:e2e:post-processing-antialias',
    'viewer test:e2e:viewer-resize',
  ];
  const projectFiles = ['apps/desktop-e2e/project.json', 'apps/ui-e2e/project.json', 'packages/viewer/project.json'];

  it('should run the 22 ring-2 rows, the timing budgets and the filesystem scenarios as nightly rows, out of the shadow lane', () => {
    const suites = projectFiles.flatMap((path) => nightlySuites(path));
    expect(suites.sort()).toEqual(
      [
        ...ringTwoRows,
        ...redInRingOne,
        'ui-e2e test:e2e:timing-budgets',
        'ui-e2e test:e2e:filesystem-scenarios',
      ].sort(),
    );
    for (const path of projectFiles) {
      const project = projectOf(path);
      const shadow = (project.targets['test:e2e:shadow']?.dependsOn ?? []).map(
        (dependency) => `${project.name} ${String(dependency)}`,
      );
      for (const row of [...ringTwoRows, ...redInRingOne]) {
        expect(shadow, row).not.toContain(row);
      }
    }
  });

  it("should name each row that left ring 1 red, with its owner issue, in its project's nightly description", async () => {
    const owners = await readOwners(root);
    for (const row of redInRingOne) {
      const [name = '', target = ''] = row.split(' ');
      const path = projectFiles.find((file) => projectOf(file).name === name) ?? '';
      const described = projectOf(path).targets['test:e2e:nightly']?.metadata?.['description'];
      const description = typeof described === 'string' ? described : '';
      expect(description, row).toContain(target.replace(/^test:e2e:/u, ''));
      expect(description, row).toContain(owners[row] ?? 'no owner');
      // The whole row moved: testing policy § 16.6 lists no held-out file for it.
      expect(description, row).toContain('no file is held out');
    }
  });

  it('should give every suite the nightly plans or runs as a job one owner, and name no other suite', async () => {
    const owners = await readOwners(root);
    // The residue the plan lists besides the nightly rows (in neither test:e2e:queue nor test:e2e:shadow).
    const residue = ['ui-e2e test:e2e', 'ui-e2e test:e2e:browser-host', 'desktop-e2e test:e2e'];
    const fixedJobs = ['cloud-load', 'consumer-parity', 'runtime-e2e-darwin'].map((id) => nightly.jobs[id]?.name ?? id);
    const suites = [...projectFiles.flatMap((path) => nightlySuites(path)), ...residue, ...fixedJobs];
    expect(Object.keys(owners).sort()).toEqual([...new Set(suites)].sort());
    for (const [suite, owner] of Object.entries(owners)) {
      expect(owner, suite).toMatch(/^taucad\/tau(?:-brain)?#\d+$/u);
    }
  });

  it('should assert the filesystem scenarios wall-clock gates, and upload outcome rows the ledger reads as non-gating', () => {
    const steps = nightly.jobs['e2e']?.steps ?? [];
    const run = steps.find((step) => step.name === 'Run the end-to-end suite');
    expect(run?.env?.['TAU_FS_SCENARIO_WALL_CLOCK']).toBe('assert');
    const upload = steps.find((step) => step.name === 'Upload test outcomes') as
      | (Step & { readonly with?: Record<string, string> })
      | undefined;
    expect(upload?.with?.['name']).toBe(['test-outcomes-nightly-', '$', '{{ matrix.suite.slug }}'].join(''));
    expect(upload?.with?.['path']).toBe('out/test-results/*/*.outcomes.jsonl');
  });

  it('should report every suite once every job ends, whatever their result', () => {
    const { report } = nightly.jobs;
    expect(report?.if).toBe('always()');
    expect([...(report?.needs ?? [])].sort()).toEqual(
      Object.keys(nightly.jobs)
        .filter((id) => id !== 'report')
        .sort(),
    );
    expect(report?.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(report?.steps?.at(-1)?.run).toBe(
      'node scripts/src/end-to-end-nightly-suites.ts --run "$RUN_ID" --summary "$GITHUB_STEP_SUMMARY"',
    );
  });
});

describe('chat log validation of a nightly row', () => {
  const steps = nightly.jobs['e2e']?.steps ?? [];
  const named = (name: string): (Step & { readonly id?: string; readonly if?: string }) | undefined =>
    steps.find((step) => step.name === name);

  it('should validate a row only when it captured a chat log, as its shadow row was, and a whole suite always', () => {
    const find = named('Find the captured chat logs');
    expect(find?.id).toBe('chat-logs');
    expect(find?.env?.['ROW']).toBe(['$', '{{ matrix.suite.row }}'].join(''));
    expect(find?.run).toContain('if [ "$ROW" = true ] && ! find "out/test-results/chat-logs/$PROJECT"');
    for (const name of ['Setup formal toolchains', 'Validate captured chat logs']) {
      expect(named(name)?.if, name).toBe("always() && steps.chat-logs.outputs.validate == 'true'");
    }
    const plan = nightly.jobs['plan']?.steps?.find((step) => step.name === 'List the end-to-end suites')?.run ?? '';
    expect(plan).toContain('"$([ "$target" = test:e2e:nightly ] && echo true || echo false)"');
  });
});
