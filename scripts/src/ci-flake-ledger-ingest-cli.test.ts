/* eslint-disable @typescript-eslint/naming-convention -- Runs and compares are GitHub REST JSON. */
import { describe, expect, it } from 'vitest';

import { GitHubError } from '#ci-github-client.js';
import type { Client } from '#ci-github-client.js';
import {
  artifactPrefix,
  artifactRows,
  comparesFor,
  confirmCandidate,
  gateCutMinutes,
  isGateCut,
  isNightlyRun,
  isShadowArtifact,
  nightlyWorkflow,
  queueChain,
  shadowArtifactPrefix,
} from '#ci-flake-ledger-ingest-cli.js';
import { emptyState, ingestRun, parseOutcomes } from '#ci-flake-ledger-state.js';
import { narrowVariant } from '#ci-flake-quarantine-entry.js';
import type { IngestRun, LedgerState, LineageCandidate, OutcomeRow } from '#ci-flake-ledger-state.js';

/** A client that answers GETs from a map, records each path, and fails anything else with a 404. */
const fakeClient = (answers: Record<string, unknown>): { github: Client; paths: string[] } => {
  const paths: string[] = [];
  const github: Client = {
    repository: 'taucad/tau',
    budget: () => 100,
    get: async <T>(path: string): Promise<T> => {
      paths.push(path);
      if (!(path in answers)) {
        throw new GitHubError(path, 404);
      }
      return answers[path] as T;
    },
    getText: async (): Promise<string> => '',
    getBytes: async (): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array(),
    send: async <T>(): Promise<T> => {
      throw new Error('no writes');
    },
  };
  return { github, paths };
};

const commit = (prefix: string): string => prefix.padEnd(40, '0');
const main = commit('f20a7047');
const entry2922 = commit('c35ddc73');
const entry2909 = commit('883e39c9');
const entry2924 = commit('9d41db0d');
const failed2869 = commit('4ae99cac');
const passedBase = commit('bf85d545');
const passed2869 = commit('5e0b8c1d');

const id =
  'api-chat › src/chat.controller.json-schema.test.ts > chatTurnRequestSchema JSON Schema contract (R13) > agent field structure > should keep the cad agent branch contract stable (inline snapshot guards regressions)';

const queueRun = ({
  run,
  pr,
  base,
  head,
  at,
}: {
  run: number;
  pr: number;
  base: string;
  head: string;
  at: string;
}): IngestRun => ({
  id: run,
  event: 'merge_group',
  head_branch: `gh-readonly-queue/main/pr-${pr}-${base}`,
  head_sha: head,
  status: 'completed',
  conclusion: 'failure',
  created_at: at,
  updated_at: at,
  html_url: `https://github.com/taucad/tau/actions/runs/${run}`,
  run_attempt: 1,
});

const row = (run: number, state: 'passed' | 'failed', hash: string): OutcomeRow => ({
  id,
  run,
  kind: 'test',
  project: 'api-chat',
  target: 'test',
  targetKey: 'test',
  file: 'src/chat.controller.json-schema.test.ts',
  variant: { os: 'linux', arch: 'x64' },
  state,
  retryCount: 0,
  flaky: false,
  durationMs: 5,
  errors: state === 'failed' ? ['Error: Snapshot mismatched'] : [],
  hash,
  attempt: 1,
  job: 'affected-lane',
});

/**
 * The #2944 shape (taucad/tau#3083): the evicted #2922 entry and #2909 stacked on it failed the test, #2924's group
 * never ran it, and #2869's group on #2924 failed it. #2869's next group, without #2922, passed with the same diff.
 */
const ledger2944 = (): { state: LedgerState; candidate: LineageCandidate } => {
  const state = emptyState(new Date('2026-11-27T00:00:00Z'));
  for (const [run, pr, base, head] of [
    [45_900_000_001, 2922, main, entry2922],
    [45_900_000_002, 2909, entry2922, entry2909],
  ] as const) {
    ingestRun(state, {
      run: queueRun({ run, pr, base, head, at: '2026-11-27T00:30:00Z' }),
      rows: [row(run, 'failed', `h${pr}`)],
      artifacts: 1,
      rejected: 0,
    });
  }
  ingestRun(state, {
    run: queueRun({ run: 45_915_867_593, pr: 2869, base: entry2924, head: failed2869, at: '2026-11-27T00:50:00Z' }),
    rows: [row(45_915_867_593, 'failed', 'h1')],
    artifacts: 1,
    rejected: 0,
  });
  const { candidates } = ingestRun(state, {
    run: queueRun({ run: 45_918_825_121, pr: 2869, base: passedBase, head: passed2869, at: '2026-11-27T01:07:45Z' }),
    rows: [row(45_918_825_121, 'passed', 'h2')],
    artifacts: 1,
    rejected: 0,
  });
  const [candidate] = candidates;
  if (!candidate) {
    throw new Error('no lineage candidate');
  }
  return { state, candidate };
};

const prDiff = { files: [{ filename: 'apps/ui/app/chat.tsx', sha: 'aaa' }] };
const compare = (base: string, head: string): string => `/repos/taucad/tau/compare/${base}...${head}?per_page=300`;
const chainOf = (base: string, page = 1, left = 'main'): string =>
  `/repos/taucad/tau/compare/${left}...${base}?per_page=100&page=${page}`;

describe('confirmCandidate', () => {
  it('should leave the #2944 failure to the evicted entry two groups ahead of its base', async () => {
    const { state, candidate } = ledger2944();
    const { github, paths } = fakeClient({
      [chainOf(entry2924)]: { commits: [{ sha: entry2922 }, { sha: entry2909 }, { sha: entry2924 }] },
      [compare(entry2924, failed2869)]: prDiff,
      [compare(passedBase, passed2869)]: prDiff,
    });
    await expect(confirmCandidate(comparesFor(github, 'main'), state, candidate)).resolves.toBeUndefined();
    expect(state.identities[id]?.events).toEqual([]);
    // Inherited before any diff is compared.
    expect(paths).toEqual([chainOf(entry2924)]);
  });

  it('should record the pair when no group in the chain failed the test', async () => {
    const { state, candidate } = ledger2944();
    const { github } = fakeClient({
      [chainOf(entry2924)]: { commits: [{ sha: commit('aaaa0001') }, { sha: entry2924 }] },
      [compare(entry2924, failed2869)]: prDiff,
      [compare(passedBase, passed2869)]: prDiff,
    });
    await expect(confirmCandidate(comparesFor(github, 'main'), state, candidate)).resolves.toMatchObject({
      kind: 'lineage',
      failedRun: 45_915_867_593,
      run: 45_918_825_121,
    });
    expect(state.identities[id]?.events).toHaveLength(1);
  });

  it('should fall back to the direct base when the chain cannot be read', async () => {
    const { state, candidate } = ledger2944();
    const { github } = fakeClient({
      [compare(entry2924, failed2869)]: prDiff,
      [compare(passedBase, passed2869)]: prDiff,
    });
    await expect(confirmCandidate(comparesFor(github, 'main'), state, candidate)).resolves.toMatchObject({
      kind: 'lineage',
    });
  });
});

describe('queueChain', () => {
  it('should read the commits ahead of the branch once per base', async () => {
    const { github, paths } = fakeClient({
      [chainOf(entry2924)]: { commits: [{ sha: entry2922 }, { sha: entry2909 }, { sha: entry2924 }] },
    });
    const compares = comparesFor(github, 'main');
    await expect(queueChain(compares, entry2924)).resolves.toEqual([entry2922, entry2909, entry2924]);
    await expect(queueChain(compares, entry2924)).resolves.toEqual([entry2922, entry2909, entry2924]);
    expect(paths).toEqual([chainOf(entry2924)]);
  });

  it('should read every page of a long chain against one merge base, so a failed commit on page 2 is found', async () => {
    const { state, candidate } = ledger2944();
    const filler = Array.from({ length: 100 }, (_, index) => ({
      sha: commit(`f${index.toString(16).padStart(3, '0')}`),
    }));
    const { github, paths } = fakeClient({
      [chainOf(entry2924)]: { commits: filler, merge_base_commit: { sha: main } },
      [chainOf(entry2924, 2, main)]: { commits: [{ sha: entry2909 }, { sha: entry2924 }] },
    });
    const compares = comparesFor(github, 'main');
    await expect(queueChain(compares, entry2924)).resolves.toHaveLength(102);
    await expect(confirmCandidate(compares, state, candidate)).resolves.toBeUndefined();
    // Page 2 reads the merge base page 1 returned, not the branch, which may have moved.
    expect(paths).toEqual([chainOf(entry2924), chainOf(entry2924, 2, main)]);
  });

  it('should keep the pages read when a later page fails', async () => {
    const filler = Array.from({ length: 100 }, (_, index) => ({
      sha: commit(`f${index.toString(16).padStart(3, '0')}`),
    }));
    const { github } = fakeClient({ [chainOf(entry2924)]: { commits: filler, merge_base_commit: { sha: main } } });
    await expect(queueChain(comparesFor(github, 'main'), entry2924)).resolves.toEqual(filler.map(({ sha }) => sha));
  });
});

/*
 * The Windows unit rows (`windows-unit.yml`) upload `test-outcomes-windows-<row>`. Their rows carry the runner's own
 * `win32`, so a Windows history stays apart from the Linux lanes' for the same test: the live case is host
 * `src/revisions.release.test.ts`, which failed both attempts on Windows in merge-group runs 46548171623 and
 * 46552652605 while it passed on Linux.
 */
describe('Windows unit outcomes', () => {
  const windowsId =
    'host › src/revisions.release.test.ts > should refuse release when the pending queue cannot be written and keep the root usable';

  /** One line as the recorder writes it, every key present and an absent value `null`. */
  const line = (
    run: number,
    os: 'linux' | 'win32',
    outcome: { state: 'passed' | 'failed'; retryCount: number; flaky: boolean },
  ): string =>
    JSON.stringify({
      schema: 1,
      kind: 'test',
      id: windowsId,
      project: 'host',
      target: 'test',
      targetKey: 'test',
      file: 'src/revisions.release.test.ts',
      name: 'should refuse release when the pending queue cannot be written and keep the root usable',
      variant: { vitestProject: null, browser: null, os, arch: 'x64', flagState: null },
      ...outcome,
      durationMs: 900,
      errors: outcome.retryCount > 0 ? ['Error: Test timed out in 15000ms.'] : [],
      hash: 'h-host',
      run,
      attempt: 1,
      job: os === 'win32' ? 'unit' : 'affected-lane',
      sha: commit('a1'),
    });

  /** A run's artifacts as the ingestion reads them: a Windows row's and a Linux test lane's. */
  const runRows = (
    run: number,
    windows: { state: 'passed' | 'failed'; retryCount: number; flaky: boolean },
  ): OutcomeRow[] => {
    const linux = parseOutcomes(line(run, 'linux', { state: 'passed', retryCount: 0, flaky: false }), 'linux');
    const win32 = parseOutcomes(line(run, 'win32', windows), 'windows');
    expect([...linux.problems, ...win32.problems]).toEqual([]);
    // The Windows rows first, so a Linux pass on the same hash would close a Windows failure if variants merged.
    return [
      ...artifactRows('test-outcomes-windows-host', win32.rows),
      ...artifactRows('test-outcomes-test-3', linux.rows),
    ];
  };

  it('should ingest a Windows row under its own win32-x64 variant, gating, and never pair it with a Linux pass', () => {
    const state = emptyState(new Date('2026-12-01T00:00:00Z'));
    const failed = ingestRun(state, {
      run: queueRun({ run: 46_548_171_623, pr: 3150, base: main, head: commit('b1'), at: '2026-11-30T10:00:00Z' }),
      rows: runRows(46_548_171_623, { state: 'failed', retryCount: 1, flaky: false }),
      artifacts: 2,
      rejected: 0,
    });
    // Both attempts failed on Windows and the Linux row passed on the same hash: a Windows failure, not a flake.
    expect(failed.events).toEqual([]);
    const identity = state.identities[windowsId];
    expect(Object.keys(identity?.variants ?? {}).toSorted()).toEqual(['linux-x64', 'win32-x64']);
    expect(identity).toMatchObject({ executions: 2, failures: 1 });

    const retried = ingestRun(state, {
      run: queueRun({ run: 46_560_000_001, pr: 3160, base: main, head: commit('b2'), at: '2026-11-30T12:00:00Z' }),
      rows: runRows(46_560_000_001, { state: 'passed', retryCount: 1, flaky: true }),
      artifacts: 2,
      rejected: 0,
    });
    // The retried pass, and the Windows failure on the same hash closed by this Windows pass: both Windows events.
    expect(
      retried.events.map(({ id: event, event: { kind, variant, shadow } }) => [event, kind, variant, shadow]),
    ).toEqual([
      [windowsId, 'retry', 'win32-x64', undefined],
      [windowsId, 'same-hash', 'win32-x64', undefined],
    ]);
    // A quarantine of it would cover Windows alone: the test ran on Linux too and flaked only on Windows.
    const tracked = state.identities[windowsId];
    if (!tracked) {
      throw new Error('the Windows test is not tracked');
    }
    expect(narrowVariant(tracked, tracked.events)).toEqual({ os: 'win32' });
  });
});

describe('the staging candidate gate as a source (staging CD R5)', () => {
  const run = (
    startedAt: string,
    updatedAt: string,
    branch = 'main',
  ): { head_branch: string; created_at: string; run_started_at: string; updated_at: string } => ({
    head_branch: branch,
    created_at: '2026-12-02T00:10:00Z',
    run_started_at: startedAt,
    updated_at: updatedAt,
  });

  it('should list a cut, red, green or ended early by a red gate, and not a selection that cut nothing', () => {
    expect(gateCutMinutes).toBe(10);
    // Run 2060: gates for an hour, tagged.
    expect(isGateCut(run('2026-12-02T02:00:00Z', '2026-12-02T03:14:31Z'), 'main')).toBe(true);
    // A cut that a red shell row ended after 28 minutes (2008), or that a fail-fast job cancelled.
    expect(isGateCut(run('2026-12-02T00:20:00Z', '2026-12-02T00:48:00Z'), 'main')).toBe(true);
    // A selection that found a release build in flight (1997–2007): about a minute.
    expect(isGateCut(run('2026-12-02T00:20:00Z', '2026-12-02T00:21:10Z'), 'main')).toBe(false);
    // A pending run its group replaced never started.
    expect(isGateCut(run('2026-12-02T00:10:00Z', '2026-12-02T00:10:01Z'), 'main')).toBe(false);
  });

  it('should list only runs on the ledger branch', () => {
    expect(isGateCut(run('2026-12-02T02:00:00Z', '2026-12-02T03:14:31Z', 'claude/other'), 'main')).toBe(false);
  });
});

describe('shadow artifacts (CI flake strategy reset blueprint WP1)', () => {
  const row = { kind: 'test', id: 'a', state: 'passed' } as unknown as OutcomeRow;

  it('should mark rows from the shadow prefix, and from the name shadow rows carried before WP1, as shadow', () => {
    expect(artifactRows('shadow-test-outcomes-journey-chat-1', [row])[0]?.shadow).toBe(true);
    expect(artifactRows('test-outcomes-shadow-journey-chat-1', [row])[0]?.shadow).toBe(true);
    expect(artifactRows('test-outcomes-test-3', [row])[0]?.shadow).toBeUndefined();
  });

  it('should keep the shadow prefix outside the gating prefix the required gate downloads', () => {
    expect(isShadowArtifact('shadow-test-outcomes-journey-mobile-2')).toBe(true);
    expect(`${shadowArtifactPrefix}x`.startsWith(artifactPrefix)).toBe(false);
  });
});

describe('the nightly as a source (ring 2, WP5)', () => {
  it('should know a nightly run by its workflow file, and no other', () => {
    expect(nightlyWorkflow).toBe('e2e-nightly.yml');
    expect(isNightlyRun({ path: '.github/workflows/e2e-nightly.yml' })).toBe(true);
    expect(isNightlyRun({ path: '.github/workflows/ci.yml' })).toBe(false);
    expect(isNightlyRun({})).toBe(false);
  });

  it('should mark every row of a nightly run non-gating, whatever its artifact is called', () => {
    const rows = [{ id: 'a' }, { id: 'b' }] as unknown as OutcomeRow[];
    expect(artifactRows('test-outcomes-nightly-ui-e2e-test-e2e-journey-chat-1', rows, true)).toEqual([
      { id: 'a', shadow: true },
      { id: 'b', shadow: true },
    ]);
    expect(artifactRows('test-outcomes-e2e-ui-e2e', rows)).toEqual(rows);
  });
});
