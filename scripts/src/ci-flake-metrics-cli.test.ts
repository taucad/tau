/* eslint-disable @typescript-eslint/naming-convention -- Responses are GitHub REST JSON. */
import { describe, expect, it } from 'vitest';

import type { Client } from '#ci-github-client.js';
import { readInboxInputs, readLandings, readOwnerIssues, readUsage } from '#ci-flake-metrics-cli.js';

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
