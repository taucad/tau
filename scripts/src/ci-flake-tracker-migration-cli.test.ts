/* eslint-disable @typescript-eslint/naming-convention -- GitHub REST fields. */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GitHubError } from '#ci-github-client.js';
import type { Client } from '#ci-github-client.js';
import {
  closeMoved,
  copyBody,
  copyIssue,
  homeIssues,
  main,
  moveBranch,
  movedMarker,
  planMoves,
  proposeMoves,
  readCopies,
} from '#ci-flake-tracker-migration-cli.js';
import { movedFromMarker } from '#ci-flake-tracker.js';

type Request = { readonly repository: string; readonly method: string; readonly path: string; readonly body?: unknown };

/** A client answering from `routes` (the first key the path contains; a function gets the path), recording requests. */
const fake = (repository: string, requests: Request[], routes: Record<string, unknown> = {}): Client => {
  const answer = (method: string, path: string): unknown => {
    const key = Object.keys(routes).find((candidate) => `${method} ${path}`.includes(candidate));
    if (key === undefined) {
      throw new GitHubError(`${method} ${path}`, 404);
    }
    const route = routes[key];
    return typeof route === 'function' ? (route as (path: string) => unknown)(path) : route;
  };
  return {
    repository,
    budget: () => 1000,
    get: async <T>(path: string): Promise<T> => {
      requests.push({ repository, method: 'GET', path });
      return answer('GET', path) as T;
    },
    getText: async () => '',
    getBytes: async () => new Uint8Array(),
    send: async <T>(method: string, path: string, body: unknown): Promise<T> => {
      requests.push({ repository, method, path, body });
      return answer(method, path) as T;
    },
  };
};

const entry = (issue: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  test: `src/a.test.ts > a ${issue}`,
  owner: 'rifont',
  issue,
  ...extra,
  class: 'unreproduced',
  created: '2026-12-09',
  expires: '2026-12-23',
  evidence: 'two flake events',
});

const fileOf = (path: string, entries: unknown[]): { path: string; text: string } => ({
  path,
  text: `${JSON.stringify({ $schema: '../../tools/vitest-ci/quarantine.schema.json', entries }, undefined, 2)}\n`,
});

const authors = new Set(['tau-flake-bot[bot]', 'github-actions[bot]']);
const where = { repository: 'taucad/tau', tracker: 'taucad/tau-brain' };

describe('the move of the owner issues to the flake tracker (ruling O4)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('should do nothing without the tracker token', async () => {
    vi.stubEnv('FLAKE_TRACKER_TOKEN', '');
    vi.stubEnv('GITHUB_TOKEN', '');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const fetch = vi.spyOn(globalThis, 'fetch');

    expect(await main(['--summary', ''])).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('No FLAKE_TRACKER_TOKEN: no owner issue is moved to the tracker.');
    log.mockRestore();
    fetch.mockRestore();
  });

  it('should point only the entries whose issue has a copy at it, keeping every other entry and field', () => {
    const quarantines = [
      fileOf('packages/host/quarantine.json', [entry(3234), entry(3283), entry(21, { tracker: 'taucad/tau-brain' })]),
      fileOf('apps/ui/quarantine.json', [entry(3173)]),
    ];

    expect([...homeIssues(quarantines, 'taucad/tau')]).toEqual([3234, 3283, 3173]);
    const { files, moves } = planMoves(
      quarantines,
      new Map([
        [3234, 40],
        [21, 99],
      ]),
      where,
    );

    expect(moves).toEqual([
      { path: 'packages/host/quarantine.json', test: 'src/a.test.ts > a 3234', from: 3234, to: 40 },
    ]);
    expect(files).toHaveLength(1);
    const written = JSON.parse(files[0]?.text ?? '{}') as { $schema: string; entries: Array<Record<string, unknown>> };
    expect(written.$schema).toBe('../../tools/vitest-ci/quarantine.schema.json');
    expect(written.entries).toEqual([
      { ...entry(40), test: 'src/a.test.ts > a 3234', tracker: 'taucad/tau-brain' },
      entry(3283),
      entry(21, { tracker: 'taucad/tau-brain' }),
    ]);
    // `tracker` sits beside `issue`, as a new entry writes it.
    expect(Object.keys(written.entries[0] ?? {})).toEqual([
      'test',
      'owner',
      'issue',
      'tracker',
      'class',
      'created',
      'expires',
      'evidence',
    ]);
    // The same `main` gives the same branch; a changed file a new one.
    expect(moveBranch(files)).toBe(moveBranch(planMoves(quarantines, new Map([[3234, 40]]), where).files));
    expect(moveBranch(files)).not.toBe(moveBranch(planMoves(quarantines, new Map([[3234, 41]]), where).files));
    expect(moveBranch(files)).toMatch(/^flake-tracker\/[\da-f]{12}$/u);
  });

  it('should find each copy by its marker, written by the automation, and copy an issue once with its labels', async () => {
    const requests: Request[] = [];
    const tracker = fake('taucad/tau-brain', requests, {
      'GET /repos/taucad/tau-brain/issues?': [
        { number: 5, body: `${movedFromMarker('taucad/tau', 3113)}\nMoved`, user: { login: 'tau-flake-bot[bot]' } },
        { number: 6, body: movedFromMarker('taucad/tau', 3113), user: { login: 'tau-flake-bot[bot]' } },
        // A person's issue and a pull request do not count.
        { number: 7, body: movedFromMarker('taucad/tau', 3156), user: { login: 'someone' } },
        {
          number: 8,
          body: movedFromMarker('taucad/tau', 3173),
          user: { login: 'tau-flake-bot[bot]' },
          pull_request: {},
        },
      ],
      // The tracker lacks `flake:needs-operator` and has `flake`.
      'GET /repos/taucad/tau-brain/labels/flake%3A': () => {
        throw new GitHubError('GET label', 404);
      },
      'GET /repos/taucad/tau-brain/labels/flake': { name: 'flake' },
      'POST /repos/taucad/tau-brain/labels': {},
      'POST /repos/taucad/tau-brain/issues': { number: 9 },
    });

    expect(await readCopies(tracker, 'taucad/tau', authors)).toEqual(new Map([[3113, 5]]));

    const issue = {
      number: 3156,
      title: 'Flaky regression: cli-e2e › a',
      body: '<!-- flake-identity: abc -->\n\n## What flakes',
      labels: [{ name: 'flake' }, { name: 'flake:needs-operator', color: 'b60205', description: 'With the operator' }],
    };
    const labels = new Set<string>();
    expect(await copyIssue(tracker, issue, { repository: 'taucad/tau', labels })).toBe(9);

    const writes = requests.filter((request) => request.method === 'POST');
    expect(writes.map((request) => request.path)).toEqual([
      '/repos/taucad/tau-brain/labels',
      '/repos/taucad/tau-brain/issues',
    ]);
    expect(writes[0]?.body).toEqual({
      name: 'flake:needs-operator',
      color: 'b60205',
      description: 'With the operator',
    });
    expect(writes[1]?.body).toEqual({
      title: 'Flaky regression: cli-e2e › a',
      body: copyBody('taucad/tau', issue),
      labels: ['flake', 'flake:needs-operator'],
    });
    const body = copyBody('taucad/tau', issue);
    expect(body.split('\n').slice(0, 2)).toEqual([
      '<!-- flake-moved-from: taucad/tau#3156 -->',
      'Moved from taucad/tau#3156 (https://github.com/taucad/tau/issues/3156) by the flake ledger (ruling O4).',
    ]);
    // The identity marker stays, so the entry step links the copy to its test.
    expect(body).toContain('<!-- flake-identity: abc -->');
    expect(labels).toEqual(new Set(['flake', 'flake:needs-operator']));
  });

  it('should comment once and close a moved issue as not planned, and leave a closed one alone', async () => {
    const requests: Request[] = [];
    const home = fake('taucad/tau', requests, {
      'GET /repos/taucad/tau/issues/3581/comments': [{ body: movedMarker, user: { login: 'tau-flake-bot[bot]' } }],
      'GET /repos/taucad/tau/issues/3582/comments': [{ body: movedMarker, user: { login: 'someone' } }],
      'GET /repos/taucad/tau/issues/3581': { number: 3581, state: 'open' },
      'GET /repos/taucad/tau/issues/3582': { number: 3582, state: 'open' },
      'GET /repos/taucad/tau/issues/3113': { number: 3113, state: 'closed' },
      'POST /repos/taucad/tau/issues/3582/comments': {},
      'PATCH /repos/taucad/tau/issues/': {},
    });

    expect(await closeMoved(home, 3581, authors)).toBe('Closed #3581 as moved.');
    expect(await closeMoved(home, 3582, authors)).toBe('Closed #3582 as moved.');
    expect(await closeMoved(home, 3113, authors)).toBe('#3113 is already closed.');

    expect(
      requests.filter((request) => request.method !== 'GET').map((request) => `${request.method} ${request.path}`),
    ).toEqual([
      'PATCH /repos/taucad/tau/issues/3581',
      'POST /repos/taucad/tau/issues/3582/comments',
      'PATCH /repos/taucad/tau/issues/3582',
    ]);
    expect(requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      state: 'closed',
      state_reason: 'not_planned',
    });
    const note = requests.find((request) => request.method === 'POST')?.body as { body: string };
    expect(note.body).toContain("Moved to Tau's private CI tracker");
    expect(note.body).not.toContain('tau-brain');
  });

  it('should open the pointer pull request with auto-merge, and close one that main left behind', async () => {
    const quarantines = [fileOf('packages/host/quarantine.json', [entry(3234)])];
    const { files, moves } = planMoves(quarantines, new Map([[3234, 40]]), where);
    const branch = moveBranch(files);
    const requests: Request[] = [];
    const home = fake('taucad/tau', requests, {
      'matching-refs/heads/flake-tracker': [{ ref: 'refs/heads/flake-tracker/000000000000', object: { sha: 'old' } }],
      'pulls?state=all&per_page=10&head=taucad%3Aflake-tracker%2F000000000000': [{ number: 3600, state: 'open' }],
      'PATCH /repos/taucad/tau/pulls/3600': {},
      'GET /repos/taucad/tau/git/commits/base-sha': { tree: { sha: 'tree' } },
      'POST /repos/taucad/tau/git/trees': { sha: 'new-tree' },
      'POST /repos/taucad/tau/git/commits': { sha: 'commit' },
      'POST /repos/taucad/tau/git/refs': {},
      'POST /repos/taucad/tau/pulls': { number: 3601, node_id: 'PR_1' },
      'POST /graphql': {},
    });

    const outcome = await proposeMoves(home, {
      files,
      moves,
      base: 'main',
      baseSha: 'base-sha',
      tracker: 'taucad/tau-brain',
      problems: [],
    });

    expect(outcome).toEqual([
      'Closed #3600: `main` has changed since `flake-tracker/000000000000` was pushed.',
      `Pushed \`${branch}\`.`,
      'Opened #3601.',
      'Enabled squash auto-merge.',
    ]);
    const pull = requests.find((request) => request.path === '/repos/taucad/tau/pulls')?.body as {
      title: string;
      head: string;
      body: string;
    };
    expect(pull.title).toBe('test(root): Point 1 quarantine entry at the flake tracker');
    expect(pull.head).toBe(branch);
    expect(pull.body).toContain(
      '| `packages/host/quarantine.json` | `src/a.test.ts > a 3234` | #3234 | taucad/tau-brain#40 |',
    );
    // No closing keyword: the issue here closes through the ledger once the pointer lands.
    expect(pull.body).not.toMatch(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?) #/iu);
  });

  it('should leave an open pointer pull request, and not reopen one someone closed', async () => {
    const quarantines = [fileOf('packages/host/quarantine.json', [entry(3234)])];
    const { files, moves } = planMoves(quarantines, new Map([[3234, 40]]), where);
    const branch = moveBranch(files);
    const proposal = { files, moves, base: 'main', baseSha: 'base-sha', tracker: 'taucad/tau-brain', problems: [] };
    const routes = (state: string): Record<string, unknown> => ({
      'matching-refs/heads/flake-tracker': [{ ref: `refs/heads/${branch}`, object: { sha: 'sha' } }],
      [`GET /repos/taucad/tau/git/ref/heads/${branch}`]: { object: { sha: 'sha' } },
      'pulls?state=all': [{ number: 3601, state }],
    });

    const openRequests: Request[] = [];
    expect(await proposeMoves(fake('taucad/tau', openRequests, routes('open')), proposal)).toEqual([
      `\`${branch}\` is open as #3601.`,
    ]);
    const closedRequests: Request[] = [];
    expect(await proposeMoves(fake('taucad/tau', closedRequests, routes('closed')), proposal)).toEqual([
      `\`${branch}\`'s pull request was closed; it is not reopened.`,
    ]);
    expect([...openRequests, ...closedRequests].every((request) => request.method === 'GET')).toBe(true);
  });
});
