/* eslint-disable @typescript-eslint/naming-convention -- Runs are GitHub REST JSON. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { emptyState, ingestRun, parseOutcomes, parseState, serializeState } from '#ci-flake-ledger-state.js';
import type { IngestRun, LedgerState, OutcomeRow } from '#ci-flake-ledger-state.js';
import { stateBranch } from '#ci-flake-ledger-store.js';
import { GitHubError } from '#ci-github-client.js';
import type { Client } from '#ci-github-client.js';
import { entryBranchPrefix } from '#ci-flake-quarantine-entry.js';
import { expiryBranchPrefix, releaseBranchPrefix } from '#ci-flake-quarantine-release.js';
import {
  closedByWorkflowMarker,
  heldSectionOf,
  maximumBodyCharacters,
  promotionBody,
  promotionBranch,
  promotionBranchPrefix,
  promotionTitle,
  proposalAction,
  proposalKeys,
  proposalsOf,
  propose,
  readyRows,
  rowsMarker,
  rowsOfBody,
} from '#ci-shadow-rows-promote-cli.js';
import type { Proposal, ReadyRow } from '#ci-shadow-rows-promote-cli.js';
import {
  countShadowRun,
  maximumHistory,
  meetsShadowBar,
  promoteProjectJson,
  queueTarget,
  recordShadowTimings,
  renderShadowMarkdown,
  retainShadowRows,
  shadowBar,
  shadowRowKey,
  shadowRowsOf,
  shadowTarget,
  shadowTimingsOf,
  streakFromHistory,
} from '#ci-shadow-rows.js';
import type { ShadowRow, ShadowRowState } from '#ci-shadow-rows.js';

const journeyA: ShadowRow = {
  project: 'ui-e2e',
  target: 'test:e2e:journey-a',
  projectFile: 'apps/ui-e2e/project.json',
};
const journeyB: ShadowRow = {
  project: 'react-e2e',
  target: 'test:e2e:journey-b',
  projectFile: 'apps/react-e2e/project.json',
};
const registry = [journeyB, journeyA];

const run = (id: number, attempt = 1): IngestRun => ({
  id,
  event: 'merge_group',
  head_branch: `gh-readonly-queue/main/pr-${id}-${'a'.repeat(40)}`,
  head_sha: id.toString(16).padStart(40, '0'),
  status: 'completed',
  conclusion: 'success',
  created_at: new Date(Date.UTC(2026, 10, 1) + (id - 2000) * 3_600_000).toISOString(),
  updated_at: new Date(Date.UTC(2026, 10, 1) + (id - 2000) * 3_600_000 + 1_800_000).toISOString(),
  html_url: `https://github.com/taucad/tau/actions/runs/${id}`,
  run_attempt: attempt,
});

/*
 * The fixture: 170 merge-queue runs (2001 to 2170) of two shadow rows, as the outcome rows their jobs upload.
 * `ui-e2e:test:e2e:journey-a` runs in every run; `react-e2e:test:e2e:journey-b` in every even run but 2062.
 *
 * | Run  | journey-a                                                           | journey-b      |
 * | ---- | ------------------------------------------------------------------- | -------------- |
 * | 2021 | a test failed on Firefox                                            |                |
 * | 2031 | did not run (only a `host` unit test ran)                           |                |
 * | 2032 | a module failed (no test failed)                                    | passed         |
 * | 2040 | a test passed on its recorded retry                                 | passed         |
 * | 2061 | its rows are replays of run 2050, restored from the cache           |                |
 * | 2062 | attempt 1 failed on Firefox, attempt 2 (a re-run) passed            | did not run    |
 * | 2090 | ran as two shards (`:shard-1`, `:shard-2`), both passed             | passed         |
 * | 2095 | passed; a `host` unit test failed in the same run                   |                |
 * | 2150 | passed                                                              | a test failed  |
 * | else | passed                                                              | passed if even |
 *
 * The hand count, journey-a: runs counted are 2001–2030 (30), 2032 (1), 2033–2060 (28), 2062 at two attempts (2) and
 * 2063–2170 (108): 169. The last failure is 2062 attempt 1; after it, 2062 attempt 2 and 2063–2170 pass: 1 + 108 =
 * 109 consecutive passing runs, none of them with a retried pass (the one in 2040 is before the last failure). The count
 * reached 100 at 2161 (2062 attempt 2 is the first, 2063 + 98 = 2161 the hundredth).
 *
 * journey-b: the even runs 2002–2170 are 85, less 2062: 84 counted. The last failure is 2150; 2152–2170 are 10 even
 * runs, all passing: 10.
 */
const fixtureRows = (): OutcomeRow[] => {
  const parsed = parseOutcomes(
    readFileSync(resolve(import.meta.dirname, 'fixtures/shadow-rows/runs.outcomes.jsonl'), 'utf8'),
    'shadow-rows',
  );
  expect(parsed.problems).toEqual([]);
  return parsed.rows;
};

/** The fixture as the ledger reads it: one run's artifacts at a time, in run order, with the run at its attempt. */
const fixtureRuns = (): Array<{ run: IngestRun; rows: OutcomeRow[] }> => {
  const byRun = new Map<number, OutcomeRow[]>();
  const rows = fixtureRows();
  for (const row of rows) {
    // A replayed row carries the run that executed it; it was uploaded by the run of its hash (`h<run>`).
    const uploadedBy = Number(row.hash?.slice(1));
    byRun.set(uploadedBy, [...(byRun.get(uploadedBy) ?? []), row]);
  }
  return [...byRun.entries()]
    .sort(([a], [b]) => a - b)
    .map(([id, runRows]) => ({ run: run(id, Math.max(...runRows.map((row) => row.attempt ?? 1))), rows: runRows }));
};

const ingestFixture = (upTo = Number.POSITIVE_INFINITY): LedgerState => {
  const state = emptyState(new Date('2026-11-01T00:00:00Z'));
  for (const { run: ingest, rows } of fixtureRuns().filter((entry) => entry.run.id <= upTo)) {
    countShadowRun(state, { run: ingest, rows, registry });
    ingestRun(state, { run: ingest, rows, artifacts: 1, rejected: 0 });
  }
  return state;
};

/**
 * An independent recount straight from the fixture rows, for one row: each (run, attempt) of the row's own rows is a
 * run, failed if any of them failed; the streak is the passing runs after the last failed one.
 */
const recount = (rows: readonly OutcomeRow[], row: ShadowRow): { runs: number; streak: number } => {
  const verdicts = new Map<string, boolean>();
  for (const entry of rows) {
    const uploadedBy = Number(entry.hash?.slice(1));
    if (entry.project !== row.project || !entry.target.startsWith(row.target) || entry.run !== uploadedBy) {
      continue;
    }
    const key = `${String(entry.run).padStart(8, '0')}.${entry.attempt}`;
    verdicts.set(key, (verdicts.get(key) ?? true) && entry.state === 'passed');
  }
  const ordered = [...verdicts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, passed]) => passed);
  return { runs: ordered.length, streak: ordered.length - (ordered.lastIndexOf(false) + 1) };
};

const rowState = (state: LedgerState, key: string): ShadowRowState => {
  const found = state.shadowRows?.[key];
  if (!found) {
    throw new Error(`${key} is not counted`);
  }
  return found;
};

describe('shadow rows in the flake ledger', () => {
  it('should count a shadow row to the same number as a hand count over the same runs', () => {
    const state = ingestFixture();
    const a = rowState(state, 'ui-e2e:test:e2e:journey-a');
    const b = rowState(state, 'react-e2e:test:e2e:journey-b');
    // The hand count of the fixture table above.
    expect({ runs: a.runs, streak: a.streak }).toEqual({ runs: 169, streak: 109 });
    expect({ runs: b.runs, streak: b.streak }).toEqual({ runs: 84, streak: 10 });
    // The same runs recounted from the rows alone, and from the history the state keeps.
    const rows = fixtureRows();
    expect(recount(rows, journeyA)).toEqual({ runs: 169, streak: 109 });
    expect(recount(rows, journeyB)).toEqual({ runs: 84, streak: 10 });
    expect(streakFromHistory(a.history)).toBe(109);
    expect(streakFromHistory(b.history)).toBe(10);
    expect(a.lastFailure).toMatchObject({ run: 2062, attempt: 1, passed: false });
    expect(b.lastFailure).toMatchObject({
      run: 2150,
      passed: false,
      failed: ['react-e2e › src/journey-b.spec.ts > journey b > should sign in'],
    });
    expect(meetsShadowBar(a)).toBe(true);
    expect(meetsShadowBar(b)).toBe(false);
  });

  it('should reach the bar on the hundredth consecutive passing run and not before', () => {
    expect(rowState(ingestFixture(2160), 'ui-e2e:test:e2e:journey-a').streak).toBe(shadowBar - 1);
    expect(meetsShadowBar(rowState(ingestFixture(2160), 'ui-e2e:test:e2e:journey-a'))).toBe(false);
    expect(rowState(ingestFixture(2161), 'ui-e2e:test:e2e:journey-a').streak).toBe(shadowBar);
    expect(meetsShadowBar(rowState(ingestFixture(2161), 'ui-e2e:test:e2e:journey-a'))).toBe(true);
  });

  it('should reset on a failed test or module, pass a retried test, and leave a run the row missed alone', () => {
    const history = (upTo: number): ShadowRowState => rowState(ingestFixture(upTo), 'ui-e2e:test:e2e:journey-a');
    expect(history(2020).streak).toBe(20);
    expect(history(2021)).toMatchObject({ streak: 0, lastFailure: { run: 2021, tests: 4 } });
    expect(history(2030).streak).toBe(9);
    // 2031: the row did not run.
    expect(history(2031)).toMatchObject({ streak: 9, runs: 30 });
    // 2032: a module row failed and no test did.
    expect(history(2032).lastFailure).toMatchObject({ run: 2032, failed: ['ui-e2e › src/journey-a.spec.ts'] });
    expect(history(2032).streak).toBe(0);
    // 2040: a retried pass passes, and is counted beside the streak.
    expect(history(2040)).toMatchObject({ streak: 8, streakRetried: 1 });
    expect(history(2040).history.at(-1)).toMatchObject({ run: 2040, passed: true, retried: 1 });
    // 2061: replayed rows are not a run of the row.
    expect(history(2061).runs).toBe(history(2060).runs);
    // 2062: a re-run attempt is a run of its own.
    expect(history(2062).history.slice(-2)).toMatchObject([
      { run: 2062, attempt: 1, passed: false },
      { run: 2062, attempt: 2, passed: true },
    ]);
    // 2090: two shards of one target in one attempt are one run.
    expect(history(2090).history.at(-1)).toMatchObject({ run: 2090, tests: 2, passed: true });
    expect(history(2090).runs - history(2089).runs).toBe(1);
    // 2095: another project's failure in the same run is not the row's.
    expect(history(2095).history.at(-1)).toMatchObject({ run: 2095, passed: true });
  });

  it('should count an attempt once, keep a bounded history and survive the state round trip', () => {
    const state = ingestFixture();
    const before = structuredClone(state.shadowRows);
    const [last] = fixtureRuns().slice(-1);
    if (!last) {
      throw new Error('no runs');
    }
    // The ledger records the attempt as ingested, so a second read of the same run counts nothing.
    expect(countShadowRun(state, { run: last.run, rows: last.rows, registry })).toEqual([]);
    expect(state.shadowRows).toEqual(before);
    expect(rowState(state, 'ui-e2e:test:e2e:journey-a').history).toHaveLength(maximumHistory);
    expect(parseState(serializeState(state)).shadowRows).toEqual(state.shadowRows);
    // A state with no shadow rows serializes as it did before FQ-13.
    expect(serializeState(emptyState(new Date('2026-11-01T00:00:00Z')))).not.toContain('shadowRows');
  });

  it('should time a row only in the runs its count passed, though every shadow job concluded green', () => {
    const state = ingestFixture();
    // Both rows' jobs concluded green in every run (`continue-on-error`), whatever their suites did.
    const jobs = [
      {
        id: 1,
        name: 'Plan affected lanes',
        status: 'completed',
        conclusion: 'success',
        created_at: '2026-11-01T00:00:00Z',
        started_at: '2026-11-01T00:00:10Z',
        completed_at: '2026-11-01T00:01:00Z',
      },
      ...registry.map((row, index) => ({
        id: 10 + index,
        name: `Shadow end-to-end (${row.project} ${row.target})`,
        status: 'completed',
        conclusion: 'success',
        created_at: '2026-11-01T00:01:00Z',
        started_at: '2026-11-01T00:02:00Z',
        completed_at: '2026-11-01T00:11:00Z',
      })),
    ];
    // 2062 at attempt 2 (its re-run passed journey-a; journey-b did not run), 2150 (journey-b failed), 2152 (both passed).
    for (const ingest of [run(2062, 2), run(2150), run(2152)]) {
      recordShadowTimings(state, { run: ingest, timings: shadowTimingsOf(ingest, { jobs, registry }) });
    }
    const timed = (key: string): number[] => (rowState(state, key).timings ?? []).map((timing) => timing.run);
    expect(timed('ui-e2e:test:e2e:journey-a')).toEqual([2062, 2150, 2152]);
    expect(timed('react-e2e:test:e2e:journey-b')).toEqual([2152]);
  });

  it('should drop the count of a row that is no longer a shadow row', () => {
    const state = ingestFixture(2010);
    expect(retainShadowRows(state, [journeyA])).toEqual(['react-e2e:test:e2e:journey-b']);
    expect(Object.keys(state.shadowRows ?? {})).toEqual(['ui-e2e:test:e2e:journey-a']);
  });

  it('should report each row against the bar', () => {
    const state = ingestFixture();
    const markdown = renderShadowMarkdown(state, { rows: registry, problems: ['x: y'] });
    expect(markdown).toContain('| react-e2e:test:e2e:journey-b | 10 | 0 | 84 | run 2150 (2026-11-07)');
    expect(markdown).toContain(
      '| ui-e2e:test:e2e:journey-a | 109 | 0 | 169 | run 2062 (2026-11-03): ui-e2e › src/journey-a.spec.ts > journey a > should open a project | yes |',
    );
    expect(markdown).toContain('- x: y');
    expect(renderShadowMarkdown(state, { rows: [], problems: [] })).toContain(
      `No project lists a suite in \`${shadowTarget}\``,
    );
  });
});

describe('the shadow-row registry', () => {
  it('should read the rows from test:e2e:shadow and refuse a suite that is not a target or already gates', () => {
    const registered = shadowRowsOf([
      {
        file: 'apps/ui-e2e/project.json',
        config: {
          name: 'ui-e2e',
          targets: {
            'test:e2e:a': {},
            'test:e2e:b': {},
            [queueTarget]: { dependsOn: ['test:e2e:b'] },
            [shadowTarget]: { dependsOn: ['test:e2e:a', 'test:e2e:b', 'test:e2e:missing', 7] },
          },
        },
      },
      { file: 'libs/x/project.json', config: { name: 'x', targets: { test: {} } } },
    ]);
    expect(registered.rows).toEqual([
      { project: 'ui-e2e', target: 'test:e2e:a', projectFile: 'apps/ui-e2e/project.json' },
    ]);
    expect(registered.problems).toEqual([
      'ui-e2e:test:e2e:b is in both test:e2e:shadow and test:e2e:queue',
      'ui-e2e:test:e2e:shadow depends on "test:e2e:missing", which is not a target of ui-e2e',
      'ui-e2e:test:e2e:shadow depends on 7, which is not a target of ui-e2e',
    ]);
  });

  it("should read the workspace's shadow rows as the project files list them, each suite in one list", async () => {
    const { readShadowRegistry } = await import('#ci-shadow-rows.js');
    const root = resolve(import.meta.dirname, '../..');
    const workspace = await readShadowRegistry(root);
    // No entry is refused, so none is also a gating suite (ruling 7: a suite is in one list or the other).
    expect(workspace.problems).toEqual([]);
    // Membership is the project files': a promotion moves a suite to test:e2e:queue and this follows it.
    type Targets = Record<string, { readonly dependsOn?: readonly unknown[] } | undefined>;
    const files = [
      'apps/desktop-e2e/project.json',
      'apps/ui-e2e/project.json',
      'packages/viewer/project.json',
      'packages/workbench-panes/project.json',
      'apps/ui/project.json',
    ];
    const listed = files.map((file) => {
      const config = JSON.parse(readFileSync(resolve(root, file), 'utf8')) as { name: string; targets: Targets };
      const names = (target: string): string[] =>
        (config.targets[target]?.dependsOn ?? []).filter((entry): entry is string => typeof entry === 'string');
      // `test:e2e:main`: ring 1's wide set (CI flake strategy reset WP7), suites that left the gate.
      return {
        file,
        project: config.name,
        shadow: names(shadowTarget),
        queue: names(queueTarget),
        nightly: names('test:e2e:nightly'),
        main: names('test:e2e:main'),
      };
    });
    expect(workspace.rows).toEqual(
      listed
        .flatMap(({ file, project, shadow }) => shadow.map((target) => ({ project, target, projectFile: file })))
        .sort((a, b) => shadowRowKey(a).localeCompare(shadowRowKey(b))),
    );
    expect(new Set(workspace.rows.map((row) => row.projectFile))).toEqual(
      new Set(listed.filter(({ shadow }) => shadow.length > 0).map(({ file }) => file)),
    );
    // The DC-25 and DC-27 suites are each a shadow row, a gating one, a ring 1 one or a nightly one (ring 2, WP5),
    // exactly one (DC-26's viewer rows: the shadow lane test).
    const [desktop, ui] = listed;
    const placed = (entry: typeof ui, target: string): number =>
      Number(entry?.shadow.includes(target)) +
      Number(entry?.queue.includes(target)) +
      Number(entry?.nightly.includes(target)) +
      Number(entry?.main.includes(target));
    for (const target of [
      'test:e2e:service-worker',
      'test:e2e:browser-host-chat',
      'test:e2e:browser-host-isolated-workspace',
      'test:e2e:browser-agent-host-1',
      'test:e2e:browser-agent-host-2',
      'test:e2e:browser-agent-host-3',
    ]) {
      expect(placed(ui, target), `ui-e2e:${target}`).toBe(1);
    }
    const journeys = [...(ui?.shadow ?? []), ...(ui?.queue ?? []), ...(ui?.nightly ?? []), ...(ui?.main ?? [])].filter(
      (target) => target.startsWith('test:e2e:journey-'),
    );
    expect(journeys.length).toBeGreaterThanOrEqual(15);
    for (const target of [
      'test:e2e:chat',
      'test:e2e:onboarding',
      'test:e2e:print',
      'test:e2e:project-quit',
      'test:e2e:project-recovery',
      'test:e2e:project-workbench',
      'test:e2e:reattach',
      'test:e2e:shared-folder',
      'test:e2e:sync-refusals',
      'test:e2e:two-client-browser',
      'test:e2e:two-client-continue',
      'test:e2e:two-client-live',
    ]) {
      expect(placed(desktop, target), `desktop-e2e:${target}`).toBe(1);
    }
  });
});

describe('the promotion pull request', () => {
  const project = `{
  "name": "ui-e2e",
  "targets": {
    "test:e2e:queue": {
      "executor": "nx:noop",
      "dependsOn": ["test:e2e:adaptive", "test:e2e:deploy-skew"],
      "metadata": {
        "description": "The gate."
      }
    },
    "test:e2e:shadow": {
      "executor": "nx:noop",
      "dependsOn": ["test:e2e:journey-a", "test:e2e:journey-c"],
      "metadata": {
        "description": "On probation."
      }
    }
  }
}
`;

  it('should move only the suite from test:e2e:shadow to test:e2e:queue, keeping the layout', () => {
    expect(promoteProjectJson(project, 'test:e2e:journey-a')).toBe(
      project
        .replace(
          '["test:e2e:adaptive", "test:e2e:deploy-skew"]',
          '["test:e2e:adaptive", "test:e2e:deploy-skew", "test:e2e:journey-a"]',
        )
        .replace('["test:e2e:journey-a", "test:e2e:journey-c"]', '["test:e2e:journey-c"]'),
    );
  });

  it('should break a list that no longer fits in 120 columns one entry a line, as oxfmt does', () => {
    const long = project.replace(
      '["test:e2e:adaptive", "test:e2e:deploy-skew"]',
      '["test:e2e:adaptive", "test:e2e:daemon-host", "test:e2e:deploy-skew", "test:e2e:development"]',
    );
    expect(promoteProjectJson(long, 'test:e2e:journey-a')).toContain(`      "dependsOn": [
        "test:e2e:adaptive",
        "test:e2e:daemon-host",
        "test:e2e:deploy-skew",
        "test:e2e:development",
        "test:e2e:journey-a"
      ],`);
  });

  it('should create test:e2e:queue when the project has none, and leave an empty shadow list', () => {
    const withoutQueue = `{
  "name": "react-e2e",
  "targets": {
    "test:e2e:shadow": {
      "executor": "nx:noop",
      "dependsOn": ["test:e2e:journey-b"]
    }
  }
}
`;
    const edited = promoteProjectJson(withoutQueue, 'test:e2e:journey-b');
    const parsed = JSON.parse(edited) as { targets: Record<string, { executor?: string; dependsOn?: string[] }> };
    expect(parsed.targets[queueTarget]).toMatchObject({ executor: 'nx:noop', dependsOn: ['test:e2e:journey-b'] });
    expect(parsed.targets[shadowTarget]?.dependsOn).toEqual([]);
    expect(edited.indexOf(`"${queueTarget}"`)).toBeLessThan(edited.indexOf(`"${shadowTarget}"`));
    expect(edited).toContain(
      `  "targets": {\n    "test:e2e:queue": {\n      "executor": "nx:noop",\n      "dependsOn": ["test:e2e:journey-b"],`,
    );
  });

  it('should name a proposal branch that no existing branch can block', () => {
    // Git cannot create `refs/heads/a/b` while `refs/heads/a` exists (or the reverse): a ref is a file or a
    // directory, not both. A proposal branch under `flake-ledger/` failed every `POST git/refs` with 422.
    const branches = [stateBranch, 'main', 'production'];
    const prefixes = [promotionBranchPrefix, entryBranchPrefix, releaseBranchPrefix, expiryBranchPrefix];
    const ancestors = (name: string): string[] =>
      name
        .split('/')
        .slice(0, -1)
        .map((_, index, parts) => parts.slice(0, index + 1).join('/'));
    for (const prefix of prefixes) {
      expect(prefix, prefix).toMatch(/^[\w.-]+\/$/u);
      for (const branch of branches) {
        expect(ancestors(`${prefix}x`), prefix).not.toContain(branch);
        expect(branch.startsWith(prefix), branch).toBe(false);
      }
      for (const other of prefixes.filter((entry) => entry !== prefix)) {
        expect(other.startsWith(prefix), `${other} under ${prefix}`).toBe(false);
      }
    }
    // The project's name is one path segment below the prefix, whatever it holds.
    for (const row of [journeyA, { project: 'ui/e2e' }, { project: 'flake-ledger' }]) {
      const branch = promotionBranch(row);
      expect(branch.startsWith(promotionBranchPrefix), branch).toBe(true);
      expect(branch.slice(promotionBranchPrefix.length), branch).toMatch(/^[\w.-]+$/u);
      for (const existing of branches) {
        expect(ancestors(branch), branch).not.toContain(existing);
      }
    }
  });

  it("should give a created test:e2e:queue the shadow rows' lane, and refuse a queue in another lane (DC-27)", () => {
    const desktop = `{
  "name": "desktop-e2e",
  "targets": {
    "test:e2e:shadow": {
      "executor": "nx:noop",
      "dependsOn": ["test:e2e:onboarding", "test:e2e:project"],
      "metadata": {
        "description": "On probation.",
        "lane": "desktop"
      }
    }
  }
}
`;
    type Parsed = {
      targets: Record<string, { dependsOn?: string[]; metadata?: { lane?: string; description?: string } }>;
    };
    const once = promoteProjectJson(desktop, 'test:e2e:onboarding');
    const created = (JSON.parse(once) as Parsed).targets[queueTarget];
    expect(created?.dependsOn).toEqual(['test:e2e:onboarding']);
    expect(created?.metadata?.lane).toBe('desktop');
    expect(created?.metadata?.description).toContain(
      'when the desktop lane selects a project or the entry changes a file',
    );
    expect(created?.metadata?.description).not.toContain('merge queue whenever this project is affected');
    // The next promotion joins the queue the first one created, in the same lane.
    const twice = JSON.parse(promoteProjectJson(once, 'test:e2e:project')) as Parsed;
    expect(twice.targets[queueTarget]?.dependsOn).toEqual(['test:e2e:onboarding', 'test:e2e:project']);
    expect(twice.targets[shadowTarget]?.dependsOn).toEqual([]);
    // A queue that gates on every entry would make a promoted row gate where it never ran.
    const unlaned = desktop.replace(
      '"test:e2e:shadow": {',
      '"test:e2e:queue": {\n      "executor": "nx:noop",\n      "dependsOn": []\n    },\n    "test:e2e:shadow": {',
    );
    expect(() => promoteProjectJson(unlaned, 'test:e2e:onboarding')).toThrow(
      'test:e2e:shadow names lane "desktop" and test:e2e:queue names lane "none"',
    );
    // The ui-e2e project names no lane on either target, and its rows gate whenever it is affected.
    expect(JSON.parse(promoteProjectJson(project, 'test:e2e:journey-a')).targets[queueTarget].metadata).toEqual({
      description: 'The gate.',
    });
  });

  it('should refuse a suite that is not a shadow row', () => {
    expect(() => promoteProjectJson(project, 'test:e2e:adaptive')).toThrow(
      'test:e2e:adaptive is not in test:e2e:shadow',
    );
  });

  it('should propose the rows only at the bar, with the runs each counted', () => {
    const state = ingestFixture();
    const ready = readyRows(registry, state.shadowRows);
    expect(ready.map(({ row }) => row)).toEqual([journeyA]);
    const proposals = proposalsOf(registry, ready);
    // One proposal per project file that lists a shadow row; journey-b's project has none at the bar.
    expect(proposals.map(({ projectFile, rows }) => [projectFile, rows.length])).toEqual([
      ['apps/react-e2e/project.json', 0],
      ['apps/ui-e2e/project.json', 1],
    ]);
    const proposal = proposals[1];
    if (!proposal) {
      throw new Error('no proposal');
    }
    expect(promotionBranch(proposal)).toBe('shadow-promote/ui-e2e');
    expect(promotionTitle(proposal)).toBe('test(ui-e2e): Gate test:e2e:journey-a in the merge queue');
    const body = promotionBody(proposal, { repository: 'taucad/tau' });
    expect(body).toContain('met the Q1 bar of 100 consecutive passing runs');
    expect(body).toContain('`ui-e2e:test:e2e:journey-a` passed 109 consecutive runs');
    expect(body).toContain('is not merged automatically');
    expect(body).toContain('`ui-e2e:test:e2e:journey-a`: the 109 runs counted');
    expect(body).toContain('| [2062](https://github.com/taucad/tau/actions/runs/2062/attempts/2) | 2 |');
    expect(body).not.toContain('| [2062](https://github.com/taucad/tau/actions/runs/2062/attempts/1)');
    expect(body.match(/^\| \[\d+\]/gmu)).toHaveLength(109);
    expect(rowsOfBody(body)).toEqual(['ui-e2e:test:e2e:journey-a']);
    // The workflow token's pull request starts no CI, so the reviewer reruns it; the flake bot's starts CI itself.
    expect(body).toContain('close and reopen it to run CI');
    const appBody = promotionBody(proposal, { repository: 'taucad/tau', startsCi: true });
    expect(appBody).toContain('is not merged automatically');
    expect(appBody).toContain('CI runs on it: review it, then enable auto-merge.');
    expect(appBody).not.toContain('close and reopen');
    expect(readyRows(registry, ingestFixture(2160).shadowRows)).toEqual([]);
  });

  it('should batch every row of a project at the bar into one proposal, titled within 72 characters', () => {
    const state = ingestFixture();
    const journeyState = state.shadowRows?.[shadowRowKey(journeyA)];
    if (!journeyState) {
      throw new Error('no state');
    }
    const journeyC: ShadowRow = { ...journeyA, target: 'test:e2e:journey-c' };
    const desktopRow: ShadowRow = {
      project: 'desktop-e2e',
      target: 'test:e2e:onboarding',
      projectFile: 'apps/desktop-e2e/project.json',
    };
    const ready = [journeyC, desktopRow, journeyA].map((row) => ({ row, state: journeyState }));
    const proposals = proposalsOf([journeyA, journeyC, desktopRow], ready);
    expect(proposals.map((entry) => [entry.project, entry.rows.map(({ row }) => row.target)])).toEqual([
      ['desktop-e2e', ['test:e2e:onboarding']],
      ['ui-e2e', ['test:e2e:journey-a', 'test:e2e:journey-c']],
    ]);
    const [, ui] = proposals;
    if (!ui) {
      throw new Error('no proposal');
    }
    expect(promotionTitle(ui)).toBe('test(ui-e2e): Gate 2 shadow rows in the merge queue');
    expect(
      promotionTitle({
        project: 'ui-e2e',
        projectFile: '',
        rows: [{ row: { ...journeyA, target: `test:e2e:${'x'.repeat(40)}` }, state: journeyState }],
      }).length,
    ).toBeLessThanOrEqual(72);
    const body = promotionBody(ui, { repository: 'taucad/tau' });
    expect(body).toContain('These 2 shadow rows of `ui-e2e` met the Q1 bar');
    expect(body.match(/<details>/gu)).toHaveLength(2);
    expect(rowsOfBody(body)).toEqual(['ui-e2e:test:e2e:journey-a', 'ui-e2e:test:e2e:journey-c']);
    // Both moves land in one edit of the one file.
    let edited = project;
    for (const { row } of ui.rows) {
      edited = promoteProjectJson(edited, row.target);
    }
    const parsed = JSON.parse(edited) as { targets: Record<string, { dependsOn?: string[] }> };
    expect(parsed.targets[shadowTarget]?.dependsOn).toEqual([]);
    expect(parsed.targets[queueTarget]?.dependsOn).toEqual([
      'test:e2e:adaptive',
      'test:e2e:deploy-skew',
      'test:e2e:journey-a',
      'test:e2e:journey-c',
    ]);
  });

  it('should read back the rows a body names, and nothing from a body without the marker', () => {
    expect(rowsOfBody(`text\n${rowsMarker(['b:x', 'a:y'])}\nmore`)).toEqual(['a:y', 'b:x']);
    expect(rowsOfBody('a body a human rewrote')).toBeUndefined();
    expect(rowsOfBody(undefined)).toBeUndefined();
  });

  it.each([
    { when: 'no pull request yet', keys: ['a'], existing: undefined, kind: 'open' },
    { when: 'nothing at the bar and none open', keys: [], existing: undefined, kind: 'none' },
    {
      when: 'the open one lists the same rows',
      keys: ['a', 'b'],
      existing: { open: true, merged: false, rows: ['a', 'b'] },
      kind: 'keep',
    },
    {
      when: 'another row reached the bar',
      keys: ['a', 'b'],
      existing: { open: true, merged: false, rows: ['a'] },
      kind: 'update',
    },
    {
      when: 'a row of the open one failed since',
      keys: ['a'],
      existing: { open: true, merged: false, rows: ['a', 'b'] },
      kind: 'update',
    },
    {
      when: 'no row of the open one is at the bar',
      keys: [],
      existing: { open: true, merged: false, rows: ['a'] },
      kind: 'withdraw',
    },
    {
      when: 'the open one has no marker',
      keys: ['a'],
      existing: { open: true, merged: false, rows: undefined },
      kind: 'keep',
    },
    {
      when: 'the last one was merged',
      keys: ['b'],
      existing: { open: false, merged: true, rows: ['a'] },
      kind: 'open',
    },
    {
      when: 'this workflow closed one of the same rows',
      keys: ['a'],
      existing: { open: false, merged: false, closedByWorkflow: true, rows: ['a'] },
      kind: 'open',
    },
    {
      when: 'a human closed one of the same rows',
      keys: ['a'],
      existing: { open: false, merged: false, rows: ['a', 'b'] },
      kind: 'declined',
    },
    {
      when: 'a row reached the bar after a human closed one',
      keys: ['a', 'c'],
      existing: { open: false, merged: false, rows: ['a'] },
      kind: 'open',
    },
    {
      when: 'nothing at the bar after a merge',
      keys: [],
      existing: { open: false, merged: true, rows: ['a'] },
      kind: 'none',
    },
  ] as const)('should decide when $when', ({ keys, existing, kind }) => {
    const proposal = existing ? { number: 7, url: 'u', ...existing } : undefined;
    expect(proposalAction(keys, proposal)).toEqual({ kind });
  });
});

describe('proposing a promotion through the REST API', () => {
  type Call = { readonly method: string; readonly path: string; readonly body?: unknown };
  const ready = (): ReadyRow[] => {
    const state = ingestFixture().shadowRows?.[shadowRowKey(journeyA)];
    if (!state) {
      throw new Error('no state');
    }
    return [journeyA, { ...journeyA, target: 'test:e2e:journey-c' }].map((row) => ({ row, state }));
  };
  const projectText = JSON.stringify(
    {
      name: 'ui-e2e',
      targets: {
        'test:e2e:journey-a': {},
        'test:e2e:journey-c': {},
        [shadowTarget]: { executor: 'nx:noop', dependsOn: ['test:e2e:journey-a', 'test:e2e:journey-c'] },
      },
    },
    undefined,
    2,
  );
  /** A canned REST answer, typed as the caller asks. */
  const answer = <T>(value: unknown): T => value as T;
  /** A GitHub that holds `pulls` from the project's branch (newest first) and `branch` when it exists. */
  const fake = (options: {
    readonly pulls?: ReadonlyArray<Record<string, unknown>>;
    readonly branch?: boolean;
    readonly forbidPulls?: boolean;
  }): { github: Client; calls: Call[] } => {
    const calls: Call[] = [];
    const github: Client = {
      repository: 'taucad/tau',
      budget: () => 100,
      get: async <T>(path: string): Promise<T> => {
        calls.push({ method: 'GET', path });
        if (path.startsWith('/repos/taucad/tau/pulls?')) {
          const pulls: Array<Record<string, unknown>> = (options.pulls ?? []).map((pull) => ({
            base: { ref: 'main' },
            ...pull,
          }));
          return answer<T>(
            path.includes('state=open') ? pulls.filter((pull) => pull['state'] === 'open') : pulls.slice(0, 1),
          );
        }
        if (path === '/repos/taucad/tau/git/ref/heads/main') {
          return answer<T>({ object: { sha: 'tip' } });
        }
        if (path === '/repos/taucad/tau/git/ref/heads/shadow-promote/ui-e2e') {
          if (options.branch === true) {
            return answer<T>({ object: { sha: 'old' } });
          }
          throw new GitHubError(`GET ${path}`, 404);
        }
        if (path === '/repos/taucad/tau/git/commits/tip') {
          return answer<T>({ tree: { sha: 'tree' } });
        }
        throw new Error(`unexpected GET ${path}`);
      },
      getText: async (path: string): Promise<string> => {
        calls.push({ method: 'GET', path });
        return projectText;
      },
      getBytes: async () => {
        throw new Error('unexpected');
      },
      send: async <T>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body: unknown): Promise<T> => {
        calls.push({ method, path, body });
        if (method === 'POST' && path === '/repos/taucad/tau/pulls') {
          if (options.forbidPulls === true) {
            throw new GitHubError(`POST ${path}`, 403);
          }
          return answer<T>({ number: 42, html_url: 'https://github.com/taucad/tau/pull/42' });
        }
        return answer<T>({ sha: `${path.split('/').pop() ?? ''}-sha` });
      },
    };
    return { github, calls };
  };
  const proposal = (): Proposal => ({ project: 'ui-e2e', projectFile: 'apps/ui-e2e/project.json', rows: ready() });
  const writes = (calls: readonly Call[]): string[] =>
    calls.filter(({ method }) => method !== 'GET').map(({ method, path }) => `${method} ${path}`);
  const input = { base: 'main', dryRun: false, startsCi: true };

  it('should open one pull request for every row of the project, on its branch, and never merge it', async () => {
    const { github, calls } = fake({});
    const outcome = await propose(github, { ...input, proposal: proposal() });
    expect(outcome.line).toBe(
      '`ui-e2e`: opened #42 (https://github.com/taucad/tau/pull/42) for `ui-e2e:test:e2e:journey-a`, `ui-e2e:test:e2e:journey-c`',
    );
    expect(writes(calls)).toEqual([
      'POST /repos/taucad/tau/git/blobs',
      'POST /repos/taucad/tau/git/trees',
      'POST /repos/taucad/tau/git/commits',
      'POST /repos/taucad/tau/git/refs',
      'POST /repos/taucad/tau/pulls',
    ]);
    const blob = calls.find(({ path }) => path.endsWith('/git/blobs'))?.body as { content: string };
    const edited = JSON.parse(blob.content) as { targets: Record<string, { dependsOn?: string[] }> };
    expect(edited.targets[queueTarget]?.dependsOn).toEqual(['test:e2e:journey-a', 'test:e2e:journey-c']);
    expect(edited.targets[shadowTarget]?.dependsOn).toEqual([]);
    expect(calls.find(({ path }) => path.endsWith('/git/refs'))?.body).toEqual({
      ref: 'refs/heads/shadow-promote/ui-e2e',
      sha: 'commits-sha',
    });
    const pull = calls.find(({ method, path }) => method === 'POST' && path.endsWith('/pulls'))?.body as {
      head: string;
      title: string;
      body: string;
    };
    expect(pull.head).toBe('shadow-promote/ui-e2e');
    expect(pull.title).toBe('test(ui-e2e): Gate 2 shadow rows in the merge queue');
    expect(rowsOfBody(pull.body)).toEqual(['ui-e2e:test:e2e:journey-a', 'ui-e2e:test:e2e:journey-c']);
    // The head filter names the owner, as the pulls listing requires.
    expect(calls[0]?.path).toContain(`head=${encodeURIComponent('taucad:shadow-promote/ui-e2e')}`);
    expect(calls.some(({ path }) => /merge/u.test(path))).toBe(false);
  });

  it('should leave an open proposal of the same rows alone', async () => {
    // The body as the workflow opened it: the rows, and an empty held section.
    const { github, calls } = fake({
      branch: true,
      pulls: [
        {
          number: 9,
          html_url: 'u',
          state: 'open',
          merged_at: null,
          body: promotionBody(proposal(), { repository: 'taucad/tau', startsCi: true }),
        },
      ],
    });
    const outcome = await propose(github, { ...input, proposal: proposal() });
    expect(outcome.line).toContain('#9 proposes');
    expect(writes(calls)).toEqual([]);
  });

  it('should bring the held rows of a kept proposal up to date, and write nothing when they are', async () => {
    const [first] = ready();
    if (!first) {
      throw new Error('no row');
    }
    const held = [
      {
        row: { ...first.row, target: 'test:e2e:journey-z' },
        measure: { samples: 30, endP90: 15.2, jobP90: 9, held: ['p90 end +15.2 min, over +14'] },
      },
    ];
    const withHeld: Proposal = { ...proposal(), held };
    const stale = fake({
      branch: true,
      pulls: [{ number: 9, html_url: 'u', state: 'open', merged_at: null, body: rowsMarker(proposalKeys(withHeld)) }],
    });
    const outcome = await propose(stale.github, { ...input, proposal: withHeld });
    expect(outcome.line).toContain('#9 proposes');
    expect(outcome.line).toContain('held rows brought up to date');
    expect(writes(stale.calls)).toEqual(['PATCH /repos/taucad/tau/pulls/9']);
    const rewritten = stale.calls.at(-1)?.body as { body: string } | undefined;
    expect(rewritten?.body).toContain(
      '| `ui-e2e:test:e2e:journey-z` | 30 | 15.2 | 9.0 | p90 end +15.2 min, over +14 |',
    );
    expect(rowsOfBody(rewritten?.body)).toEqual(proposalKeys(withHeld));
    // A held row dropped since: the old section, a longer one, is stale even though it starts with the new one.
    const dropped = fake({
      branch: true,
      pulls: [
        {
          number: 9,
          html_url: 'u',
          state: 'open',
          merged_at: null,
          body: promotionBody(
            { ...withHeld, held: [...held, { ...held[0]!, row: { ...first.row, target: 'test:e2e:journey-zz' } }] },
            { repository: 'taucad/tau' },
          ),
        },
      ],
    });
    await propose(dropped.github, { ...input, proposal: withHeld });
    expect(writes(dropped.calls)).toEqual(['PATCH /repos/taucad/tau/pulls/9']);
    const refreshed = dropped.calls.at(-1)?.body as { body: string } | undefined;
    expect(heldSectionOf(refreshed?.body ?? '')).toContain('journey-z`');
    expect(heldSectionOf(refreshed?.body ?? '')).not.toContain('journey-zz');
    // Up to date already: nothing is written.
    const current = fake({
      branch: true,
      pulls: [{ number: 9, html_url: 'u', state: 'open', merged_at: null, body: rewritten?.body }],
    });
    await propose(current.github, { ...input, proposal: withHeld });
    expect(writes(current.calls)).toEqual([]);
  });

  it('should update an open proposal of other rows in place: force its branch, then rewrite its title and body', async () => {
    const { github, calls } = fake({
      branch: true,
      pulls: [
        { number: 9, html_url: 'u9', state: 'open', merged_at: null, body: rowsMarker(['ui-e2e:test:e2e:journey-a']) },
      ],
    });
    const outcome = await propose(github, { ...input, proposal: proposal() });
    expect(outcome.line).toBe(
      '`ui-e2e`: updated #9 (u9) in place for `ui-e2e:test:e2e:journey-a`, `ui-e2e:test:e2e:journey-c`',
    );
    // No close, no new pull request and no comment: one proposal per project, whatever the set does (D18).
    expect(writes(calls)).toEqual([
      'POST /repos/taucad/tau/git/blobs',
      'POST /repos/taucad/tau/git/trees',
      'POST /repos/taucad/tau/git/commits',
      'PATCH /repos/taucad/tau/git/refs/heads/shadow-promote/ui-e2e',
      'PATCH /repos/taucad/tau/pulls/9',
    ]);
    expect(calls.find(({ path }) => path.endsWith('/refs/heads/shadow-promote/ui-e2e'))?.body).toEqual({
      sha: 'commits-sha',
      force: true,
    });
    const rewritten = calls.find(({ path }) => path.endsWith('/pulls/9'))?.body as Record<string, string> | undefined;
    expect(Object.keys(rewritten ?? {}).sort()).toEqual(['body', 'title']);
    expect(rewritten?.['title']).toBe('test(ui-e2e): Gate 2 shadow rows in the merge queue');
    expect(rowsOfBody(rewritten?.['body'])).toEqual(['ui-e2e:test:e2e:journey-a', 'ui-e2e:test:e2e:journey-c']);
    expect(rewritten?.['body']).not.toContain(closedByWorkflowMarker);
    expect(rewritten?.['body']).toContain('the workflow moves this branch to a new commit on the tip of `main`');
    // The next run reads the rewritten body back as the same rows, and leaves it alone.
    const next = fake({
      branch: true,
      pulls: [{ number: 9, html_url: 'u9', state: 'open', merged_at: null, body: rewritten?.['body'] }],
    });
    await propose(next.github, { ...input, proposal: proposal() });
    expect(writes(next.calls)).toEqual([]);
  });

  it('should refresh the branch of a merged proposal and propose afresh', async () => {
    const { github, calls } = fake({
      branch: true,
      pulls: [
        { number: 9, html_url: 'u', state: 'closed', merged_at: '2026-11-30T00:00:00Z', body: rowsMarker(['x']) },
      ],
    });
    await propose(github, { ...input, proposal: proposal() });
    expect(writes(calls)).toContain('PATCH /repos/taucad/tau/git/refs/heads/shadow-promote/ui-e2e');
    expect(writes(calls)).not.toContain('PATCH /repos/taucad/tau/pulls/9');
    expect(writes(calls)).toContain('POST /repos/taucad/tau/pulls');
  });

  it('should propose nothing a human declined, and withdraw an open proposal whose rows left the bar', async () => {
    const declined = fake({
      branch: true,
      pulls: [
        { number: 9, html_url: 'u', state: 'closed', merged_at: null, body: rowsMarker(proposalKeys(proposal())) },
      ],
    });
    const kept = await propose(declined.github, { ...input, proposal: proposal() });
    expect(kept.line).toContain('closed unmerged');
    expect(writes(declined.calls)).toEqual([]);
    const withdrawn = fake({
      branch: true,
      pulls: [
        { number: 9, html_url: 'u', state: 'open', merged_at: null, body: rowsMarker(['ui-e2e:test:e2e:journey-a']) },
      ],
    });
    const outcome = await propose(withdrawn.github, { ...input, proposal: { ...proposal(), rows: [] } });
    expect(outcome.line).toContain('closed #9');
    expect(writes(withdrawn.calls)).toEqual([
      'POST /repos/taucad/tau/issues/9/comments',
      'PATCH /repos/taucad/tau/pulls/9',
    ]);
  });

  it('should propose again rows whose proposal this workflow closed, unlike rows a human declined', async () => {
    const reopened = fake({
      branch: true,
      pulls: [
        {
          number: 9,
          html_url: 'u',
          state: 'closed',
          merged_at: null,
          body: `${rowsMarker(proposalKeys(proposal()))}\n${closedByWorkflowMarker}\n`,
        },
      ],
    });
    const outcome = await propose(reopened.github, { ...input, proposal: proposal() });
    expect(outcome.line).toContain('opened #42');
    expect(writes(reopened.calls)).toContain('POST /repos/taucad/tau/pulls');
  });

  it('should leave the branch alone while it has an open pull request into another base', async () => {
    const { github, calls } = fake({
      branch: true,
      pulls: [{ number: 5, html_url: 'u', state: 'open', merged_at: null, body: '', base: { ref: 'production' } }],
    });
    const outcome = await propose(github, { ...input, proposal: proposal() });
    expect(outcome.line).toContain('#5 proposes `shadow-promote/ui-e2e` into `production`');
    expect(writes(calls)).toEqual([]);
  });

  it('should keep the body within the GitHub limit however many rows reach the bar, with every row marked', () => {
    const [first] = ready();
    if (!first) {
      throw new Error('no row');
    }
    const many: Proposal = {
      project: 'ui-e2e',
      projectFile: 'apps/ui-e2e/project.json',
      rows: Array.from({ length: 12 }, (_, index) => ({
        row: { ...first.row, target: `test:e2e:journey-${String(index).padStart(2, '0')}` },
        state: first.state,
      })),
    };
    const body = promotionBody(many, { repository: 'taucad/tau' });
    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(rowsOfBody(body)).toHaveLength(12);
    // The tables that fit are kept; the rest point to the ledger.
    expect(body.match(/<details>/gu)?.length).toBeGreaterThan(0);
    expect(body).toContain("are its `history` in the ledger's `shadowRows`");
  });

  it('should shorten a body over the limit to one line a row, and refuse one that cannot fit before writing', async () => {
    const [first] = ready();
    if (!first) {
      throw new Error('no row');
    }
    const rowsOf = (count: number, width: number): Proposal => ({
      project: 'ui-e2e',
      projectFile: 'apps/ui-e2e/project.json',
      rows: Array.from({ length: count }, (_, index) => ({
        row: { ...first.row, target: `test:e2e:${String(index).padStart(width, '0')}` },
        state: first.state,
      })),
    });
    // Every row's summary line alone is over the limit here, so each row keeps a short line and the runs stay in the ledger.
    const many = promotionBody(rowsOf(300, 4), { repository: 'taucad/tau' });
    expect(many.length).toBeLessThanOrEqual(maximumBodyCharacters);
    expect(rowsOfBody(many)).toHaveLength(300);
    expect(many).not.toContain('<details>');
    expect(many).toContain('`ui-e2e:test:e2e:0299`: 109 consecutive passing runs');
    // Too many rows even for that: the run fails before it closes a pull request or moves a branch.
    const tooMany = rowsOf(1000, 200);
    expect(() => promotionBody(tooMany, { repository: 'taucad/tau' })).toThrow("GitHub's limit is 65536");
    const { github, calls } = fake({
      branch: true,
      pulls: [{ number: 9, html_url: 'u', state: 'open', merged_at: null, body: rowsMarker(['x']) }],
    });
    await expect(propose(github, { ...input, proposal: tooMany })).rejects.toThrow("GitHub's limit is 65536");
    expect(writes(calls)).toEqual([]);
  });

  it('should close a proposal whose body is at the limit within it, marked as closed by the workflow', async () => {
    expect(maximumBodyCharacters + closedByWorkflowMarker.length + 2).toBeLessThanOrEqual(65_536);
    const full = `${rowsMarker(['ui-e2e:test:e2e:journey-a'])}${'x'.repeat(65_536)}`.slice(0, 65_536);
    const { github, calls } = fake({
      branch: true,
      pulls: [{ number: 9, html_url: 'u', state: 'open', merged_at: null, body: full }],
    });
    await propose(github, { ...input, proposal: { ...proposal(), rows: [] } });
    const closing = calls.find(({ method, path }) => method === 'PATCH' && path.endsWith('/pulls/9'))?.body as
      | { body: string }
      | undefined;
    expect(closing?.body.length).toBeLessThanOrEqual(65_536);
    expect(closing?.body).toContain(closedByWorkflowMarker);
  });

  it('should write nothing on a dry run, and keep the branch when workflows may not open pull requests', async () => {
    const dry = fake({});
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const planned = await propose(dry.github, { ...input, dryRun: true, proposal: proposal() });
      expect(planned.line).toContain('(dry run)');
      expect(writes(dry.calls)).toEqual([]);
      const forbidden = fake({ forbidPulls: true });
      const pushed = await propose(forbidden.github, { ...input, proposal: proposal() });
      expect(pushed.line).toContain('open it by hand');
      // The operator gets the body, marker included, to open it with.
      expect(log.mock.calls.flat().some((line) => rowsOfBody(String(line)) !== undefined)).toBe(true);
      expect(writes(forbidden.calls)).toContain('POST /repos/taucad/tau/git/refs');
    } finally {
      log.mockRestore();
    }
  });
});
