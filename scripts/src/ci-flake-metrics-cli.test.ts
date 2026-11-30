/* eslint-disable @typescript-eslint/naming-convention -- Responses are GitHub REST JSON. */
import { describe, expect, it } from 'vitest';

import { GitHubError } from '#ci-github-client.js';
import type { Client } from '#ci-github-client.js';
import { dashboardMarker, metricRows, renderDashboard } from '#ci-flake-metrics.js';
import { readInboxInputs, readLandings, readOwnerIssues, readUsage, writeDashboard } from '#ci-flake-metrics-cli.js';
import { escalationMarker, escalationReasonMarker } from '#ci-flake-metrics-inbox.js';
import type { InboxIssue } from '#ci-flake-metrics-inbox.js';

/** A read-only client that answers each path from `routes` (the first prefix that matches) and records the calls. */
const fakeClient = (routes: ReadonlyArray<[string, unknown]>): Client & { calls: string[] } => {
  const calls: string[] = [];
  return {
    repository: 'taucad/tau',
    calls,
    async get<T>(path: string): Promise<T> {
      calls.push(path);
      const route = routes.find(([prefix]) => path.startsWith(prefix));
      if (!route) {
        throw new Error(`unexpected ${path}`);
      }
      return route[1] as T;
    },
    getText: async () => '',
    getBytes: async () => new Uint8Array(),
    send: async () => {
      throw new Error('read only');
    },
    budget: () => 100,
  };
};

const window = { from: '2026-11-19T00:00:00Z', to: '2026-11-26T00:00:00Z' };

describe('flake quarantine metrics readers (FQ-11)', () => {
  it('should read the released and operator issues of the last 30 days with their automation comments only', async () => {
    const github = fakeClient([
      [
        '/repos/taucad/tau/issues?state=all&labels=flake%3Areleased&since=2026-10-27T00:00:00.000Z',
        [
          {
            number: 7,
            labels: [{ name: 'flake' }, { name: 'flake:released' }],
          },
          { number: 9, labels: ['flake:released'], pull_request: {} },
        ],
      ],
      [
        '/repos/taucad/tau/issues?state=all&labels=flake%3Aneeds-operator',
        [
          {
            number: 7,
            labels: [{ name: 'flake' }, { name: 'flake:released' }],
          },
          { number: 3, labels: [{}] },
        ],
      ],
      [
        '/repos/taucad/tau/issues/7/comments',
        [
          { body: 'bot', user: { login: 'tau-flake-bot[bot]', type: 'Bot' } },
          { body: 'person', user: { login: 'someone', type: 'User' } },
          { body: 'another app', user: { login: 'coderabbitai[bot]', type: 'Bot' } },
          { body: 'workflow token', user: { login: 'github-actions[bot]', type: 'Bot' } },
        ],
      ],
      ['/repos/taucad/tau/issues/3/comments', []],
    ]);
    expect(await readOwnerIssues(github, '2026-11-26')).toEqual([
      { number: 3, labels: [], comments: [] },
      { number: 7, labels: ['flake', 'flake:released'], comments: ['bot', 'workflow token'] },
    ]);
  });

  it('should read the pull requests merged in the window and their first enqueue, stopping at the window', async () => {
    const github = fakeClient([
      [
        '/repos/taucad/tau/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=1',
        [
          {
            number: 3,
            merged_at: '2026-11-25T00:00:00Z',
            updated_at: '2026-11-25T00:00:00Z',
          },
          // Closed without merging.
          { number: 2, merged_at: null, updated_at: '2026-11-24T00:00:00Z' },
          {
            number: 4,
            merged_at: '2026-11-21T00:00:00Z',
            updated_at: '2026-11-22T00:00:00Z',
          },
          // Merged before the window.
          {
            number: 1,
            merged_at: '2026-11-10T00:00:00Z',
            updated_at: '2026-11-10T00:00:00Z',
          },
          ...Array.from({ length: 96 }, (_, index) => ({
            number: 100 + index,
            merged_at: null,
            updated_at: '2026-11-01T00:00:00Z',
          })),
        ],
      ],
      [
        '/repos/taucad/tau/issues/3/events',
        [
          { event: 'added_to_merge_queue', created_at: '2026-11-24T23:00:00Z' },
          { event: 'added_to_merge_queue', created_at: '2026-11-24T22:00:00Z' },
          { event: 'labeled', created_at: '2026-11-24T21:00:00Z' },
        ],
      ],
      ['/repos/taucad/tau/issues/4/events', []],
    ]);
    expect(await readLandings(github, window)).toEqual([
      {
        number: 3,
        mergedAt: '2026-11-25T00:00:00Z',
        firstEnqueuedAt: '2026-11-24T22:00:00Z',
      },
      {
        number: 4,
        mergedAt: '2026-11-21T00:00:00Z',
        firstEnqueuedAt: undefined,
      },
    ]);
    // One page: it held a pull request updated before the window.
    expect(github.calls.filter((call) => call.includes('/pulls?'))).toHaveLength(1);
  });

  it('should sum the runner minutes of every stress and agent run in the window', async () => {
    const job = (started: string, completed: string): Record<string, unknown> => ({
      id: 1,
      name: 'repro',
      status: 'completed',
      conclusion: 'success',
      created_at: started,
      started_at: started,
      completed_at: completed,
    });
    const github = fakeClient([
      [
        '/repos/taucad/tau/actions/workflows/flake-repro.yml/runs?created=2026-11-19T00:00:00Z..2026-11-26T00:00:00Z&per_page=100',
        { total_count: 1, workflow_runs: [{ id: 11 }] },
      ],
      [
        '/repos/taucad/tau/actions/workflows/flake-regression.yml/runs?created=',
        { total_count: 1, workflow_runs: [{ id: 12 }] },
      ],
      [
        // Two pages of jobs: every page is read.
        '/repos/taucad/tau/actions/runs/11/jobs?filter=all&per_page=100&page=1',
        { total_count: 2, jobs: [job('2026-11-20T10:00:00Z', '2026-11-20T10:30:00Z')] },
      ],
      [
        '/repos/taucad/tau/actions/runs/11/jobs?filter=all&per_page=100&page=2',
        { total_count: 2, jobs: [job('2026-11-20T10:00:00Z', '2026-11-20T10:15:00Z')] },
      ],
      [
        '/repos/taucad/tau/actions/runs/12/jobs',
        { total_count: 1, jobs: [job('2026-11-21T10:00:00Z', '2026-11-21T10:05:00Z')] },
      ],
    ]);
    expect(await readUsage(github, window)).toEqual({
      runs: 2,
      runnerMinutes: 50,
      invalid: { runs: 0, runnerMinutes: 0 },
    });
  });

  it('should count the failed repro runs whose report was invalid, and the minutes they spent (W1, W10)', async () => {
    const job = {
      id: 1,
      name: 'repro',
      status: 'completed',
      conclusion: 'failure',
      created_at: '2026-11-20T10:00:00Z',
      started_at: '2026-11-20T10:00:00Z',
      completed_at: '2026-11-20T10:20:00Z',
    };
    const github = fakeClient([
      [
        '/repos/taucad/tau/actions/workflows/flake-repro.yml/runs?created=',
        {
          total_count: 3,
          workflow_runs: [
            { id: 21, conclusion: 'failure' },
            { id: 22, conclusion: 'failure' },
            { id: 23, conclusion: 'success' },
          ],
        },
      ],
      ['/repos/taucad/tau/actions/workflows/flake-regression.yml/runs?created=', { total_count: 0, workflow_runs: [] }],
      ['/repos/taucad/tau/actions/runs/21/artifacts', { artifacts: [{ id: 210, name: 'flake-repro-21' }] }],
      ['/repos/taucad/tau/actions/runs/22/artifacts', { artifacts: [{ id: 220, name: 'flake-repro-22' }] }],
      ['/repos/taucad/tau/actions/runs/2', { total_count: 1, jobs: [job] }],
    ]);
    const reports = new Map<number, unknown>([
      [210, { verdict: 'invalid' }],
      [220, { verdict: 'reproduced' }],
    ]);
    let read = 0;
    const usage = await readUsage(
      // The artifact's id stands in for its zip.
      { ...github, getBytes: async (path) => new Uint8Array([Number(/artifacts\/(\d+)\//u.exec(path)?.[1])]) },
      window,
      async (zip) => {
        read += 1;
        return reports.get(zip[0] ?? 0);
      },
    );
    expect(usage).toEqual({ runs: 3, runnerMinutes: 60, invalid: { runs: 1, runnerMinutes: 20 } });
    // Only the failed runs' reports are read.
    expect(read).toBe(2);
  });

  it('should read the inbox, the review markers on flake pull requests and the refused reviews (W10)', async () => {
    const github = fakeClient([
      [
        '/repos/taucad/tau/issues?state=open&labels=flake&',
        [
          {
            number: 5,
            state: 'open',
            created_at: '2026-11-20T00:00:00Z',
            labels: [{ name: 'flake' }, { name: 'flake:awaiting-review' }],
          },
          { number: 6, state: 'open', created_at: '2026-11-21T00:00:00Z', labels: ['flake'], pull_request: {} },
        ],
      ],
      [
        '/repos/taucad/tau/issues?state=all&labels=flake&since=2026-11-19T00:00:00Z',
        [
          {
            number: 4,
            state: 'closed',
            created_at: '2026-11-18T00:00:00Z',
            closed_at: '2026-11-22T00:00:00Z',
            labels: [],
          },
        ],
      ],
      [
        '/repos/taucad/tau/issues/5/events',
        [{ event: 'labeled', created_at: '2026-11-25T00:00:00Z', label: { name: 'flake:awaiting-review' } }],
      ],
      [
        '/repos/taucad/tau/issues/5/comments',
        [{ body: 'hello', user: { login: 'rifont' }, created_at: '2026-11-20T01:00:00Z' }],
      ],
      ['/repos/taucad/tau/issues/4/comments', []],
      [
        '/repos/taucad/tau/issues?state=all&labels=flake%3Aawaiting-review',
        [{ number: 9, pull_request: {} }, { number: 5 }],
      ],
      ['/repos/taucad/tau/issues?state=all&labels=flake%3Areviewed', [{ number: 9, pull_request: {} }]],
      [
        '/repos/taucad/tau/issues/9/comments',
        [
          {
            body: '<!-- flake-review: verdict=approve sha=abc session=s -->',
            user: { login: 'github-actions[bot]' },
            created_at: '2026-11-24T00:00:00Z',
          },
        ],
      ],
      [
        '/repos/taucad/tau/actions/workflows/flake-review.yml/runs?',
        {
          total_count: 2,
          workflow_runs: [
            { id: 1, conclusion: 'failure' },
            { id: 2, conclusion: 'success' },
          ],
        },
      ],
    ]);
    const inbox = await readInboxInputs(github, window);
    expect(inbox.issues.map((issue) => [issue.number, issue.state, issue.stateSince])).toEqual([
      [4, 'closed', undefined],
      [5, 'open', '2026-11-25T00:00:00Z'],
    ]);
    expect(inbox.issues[1]?.comments).toEqual([
      { body: 'hello', author: 'rifont', at: '2026-11-20T01:00:00Z', url: undefined },
    ]);
    expect(inbox.reviews).toEqual([{ verdict: 'approve', at: '2026-11-24T00:00:00Z' }]);
    expect(inbox.refused).toBe(1);
  });
});

describe('the flake inbox dashboard (W12, no digest)', () => {
  const automation = new Set(['tau-flake-bot[bot]', 'github-actions[bot]']);
  type Request = { readonly method: string; readonly path: string; readonly body?: unknown };

  /** A client whose GETs answer from `routes` (a missing label answers 404) and whose writes are recorded. */
  const writableClient = (routes: ReadonlyArray<[string, unknown]>): { github: Client; writes: Request[] } => {
    const writes: Request[] = [];
    const github: Client = {
      repository: 'taucad/tau',
      budget: () => 100,
      async get<T>(path: string): Promise<T> {
        const route = routes.find(([prefix]) => path.startsWith(prefix));
        if (!route) {
          throw new GitHubError(`GET ${path}`, 404);
        }
        return route[1] as T;
      },
      getText: async () => '',
      getBytes: async () => new Uint8Array(),
      async send<T>(method: string, path: string, body: unknown): Promise<T> {
        writes.push({ method, path, body });
        const created: unknown = { number: 3200 };
        return created as T;
      },
    };
    return { github, writes };
  };
  const listing = '/repos/taucad/tau/issues?state=all&labels=flake%3Adashboard';
  const body = (at: string, extra = ''): string =>
    `${dashboardMarker}\n# Flake inbox\n\nThe flake ledger rewrites this issue. Last rewritten ${at}.\n${extra}`;
  const bot = { login: 'github-actions[bot]' };

  it('should open the dashboard with its label when none exists, and never assign or comment', async () => {
    const { github, writes } = writableClient([[listing, []]]);

    const outcome = await writeDashboard(github, body('2026-11-30T12:00Z'), automation);

    expect(writes.map((write) => [write.method, write.path])).toEqual([
      ['POST', '/repos/taucad/tau/labels'],
      ['POST', '/repos/taucad/tau/issues'],
    ]);
    expect(writes[1]?.body).toEqual({
      title: 'Flake inbox',
      body: body('2026-11-30T12:00Z'),
      labels: ['flake:dashboard'],
    });
    expect(outcome).toBe('Opened dashboard #3200. The REST API cannot pin it: pin it once by hand.');
  });

  it('should rewrite only the body of the open dashboard, and only when more than its time changed', async () => {
    const open = { number: 3200, state: 'open', body: body('2026-11-30T11:00Z'), user: bot };

    const same = writableClient([[listing, [open]]]);
    expect(await writeDashboard(same.github, body('2026-11-30T12:00Z'), automation)).toBe(
      'Dashboard #3200 is current.',
    );
    expect(same.writes).toEqual([]);

    const changed = writableClient([[listing, [open]]]);
    await writeDashboard(changed.github, body('2026-11-30T12:00Z', 'new 1'), automation);
    expect(changed.writes).toEqual([
      { method: 'PATCH', path: '/repos/taucad/tau/issues/3200', body: { body: body('2026-11-30T12:00Z', 'new 1') } },
    ]);
  });

  it('should leave a dashboard someone closed closed, and ignore one a person wrote', async () => {
    const closed = writableClient([[listing, [{ number: 3200, state: 'closed', body: body('x'), user: bot }]]]);
    expect(await writeDashboard(closed.github, body('y'), automation)).toContain('is closed: not rewritten');
    expect(closed.writes).toEqual([]);

    const forged = writableClient([
      [listing, [{ number: 3201, state: 'open', body: body('x'), user: { login: 'someone' } }]],
      ['/repos/taucad/tau/labels/', {}],
    ]);
    await writeDashboard(forged.github, body('y'), automation);
    expect(forged.writes.map((write) => [write.method, write.path])).toEqual([['POST', '/repos/taucad/tau/issues']]);
  });

  it('should show the inbox, what waits on the operator, what left and the headline, with no mention', () => {
    const window = { from: '2026-11-23T12:00:00Z', to: '2026-11-30T12:00:00Z' };
    const issue = (number: number, overrides: Partial<InboxIssue>): InboxIssue => ({
      number,
      url: `https://github.com/taucad/tau/issues/${number}`,
      title: `Flaky test ${number}`,
      state: 'open',
      createdAt: '2026-11-30T06:00:00Z',
      labels: ['flake'],
      body: '',
      comments: [],
      ...overrides,
    });
    const issues = [
      issue(3113, {}),
      issue(2999, {
        // A title is untrusted text: it must not mention anyone.
        title: 'Flaky @rifont `x` test',
        labels: ['flake', 'flake:needs-operator'],
        stateSince: '2026-11-30T10:00:00Z',
        comments: [
          {
            body: `${escalationMarker}\n${escalationReasonMarker('attempts')}\n@rifont **Wanted from you:** ...`,
            author: 'tau-flake-bot[bot]',
            at: '2026-11-30T10:05:00Z',
          },
        ],
      }),
      issue(2980, { state: 'closed', closedAt: '2026-11-29T00:00:00Z', labels: ['flake', 'flake:released'] }),
    ];
    const inbox = { issues, reviews: [], refused: 0, automation };
    const rows = metricRows({ window, today: '2026-11-30', issues: [], inbox });

    const rendered = renderDashboard({ rows, inbox, window, repository: 'taucad/tau' });

    expect(rendered.startsWith(dashboardMarker)).toBe(true);
    // Outside inert code spans, nothing can mention anyone.
    expect(rendered.replaceAll(/`[^`]*`/gu, '')).not.toContain('@');
    expect(rendered).toContain(
      '**Headline: share released without a human:** no release or expiry in the last 30 days',
    );
    expect(rendered).toContain('## Inbox (2 open)');
    expect(rendered).toContain('| new | 1 | [#3113](https://github.com/taucad/tau/issues/3113), 6.0 h |');
    expect(rendered).toContain('| needs operator | 1 | [#2999](https://github.com/taucad/tau/issues/2999), 2.0 h |');
    expect(rendered).toContain(
      "- [#2999](https://github.com/taucad/tau/issues/2999) `Flaky @rifont 'x' test`: attempts, 2.0 h",
    );
    expect(rendered).toContain(
      '- [#2980](https://github.com/taucad/tau/issues/2980) `Flaky test 2980`: released 2026-11-29',
    );
    expect(rendered).toContain('| Escalations to the operator, by reason | 1: attempts 1 |');
    expect(rendered).not.toContain('not measured here');
  });
});
