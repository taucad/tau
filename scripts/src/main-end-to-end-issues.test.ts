/* eslint-disable @typescript-eslint/naming-convention -- GitHub REST JSON fields. */
import { describe, expect, it } from 'vitest';

import type { Client } from '#ci-github-client.js';
import { markerAuthors } from '#ci-github-client.js';
import { trackerRouting } from '#ci-flake-tracker.js';
import {
  failuresInLog,
  issueTitle,
  maximumWrites,
  runMarker,
  suiteMarker,
  suiteOf,
  suitesOf,
  trackSuites,
} from '#main-end-to-end-issues.js';
import type { RunContext, RunJob } from '#main-end-to-end-issues.js';

/*
 * Ring 1's suite issues (CI flake strategy reset, "Recommended architecture": one private issue per red suite). The
 * workflow job is pinned in `main-end-to-end-workflow.test.ts`.
 */

const sha = 'a'.repeat(40);
const base = 'b'.repeat(40);
const context: RunContext = { repositoryUrl: 'https://github.com/taucad/tau', run: 900, attempt: 1, sha, base };
const authors = markerAuthors('tau-flake-bot[bot]');
const bot = { login: 'tau-flake-bot[bot]' };

const job = (id: number, name: string, conclusion = 'success'): RunJob => ({
  id,
  name,
  status: 'completed',
  conclusion,
  html_url: `https://github.com/taucad/tau/actions/runs/900/job/${id}`,
});

/** A Vitest Browser log as `nx run-many --outputStyle=stream` writes it into an Actions log. */
const vitestLog = [
  '2026-12-09T09:47:15.5758242Z \u001B[1m\u001B[95mui-e2e:\u001B[39m\u001B[22m \u001B[41m\u001B[1m FAIL \u001B[22m\u001B[49m \u001B[30m\u001B[43m chromium \u001B[49m\u001B[39m src/section-view-contour-fill.spec.ts\u001B[2m > \u001B[22mSection view contour fill regression\u001B[2m > \u001B[22mkeeps Flower Attachment generated contour outlines visible in webgl\u001B[2m (initial run, 1st retry)\u001B[22m',
  '2026-12-09T09:47:15.5761822Z ui-e2e: AssertionError: webgl: Flower generated contour outlines should survive final canvas composition: expected 31 to be greater than 45',
  '2026-12-09T09:47:15.5849837Z ui-e2e:  FAIL   chromium  src/section-view-contour-fill.spec.ts > Section view contour fill regression > keeps Flower Attachment generated contour outlines visible in webgpu (initial run, 1st retry)',
  // The summary repeats a failure; it is listed once.
  '2026-12-09T09:47:16.0000000Z ui-e2e:  FAIL   chromium  src/section-view-contour-fill.spec.ts > Section view contour fill regression > keeps Flower Attachment generated contour outlines visible in webgpu (initial run, 1st retry)',
  '2026-12-09T09:47:16.1000000Z ##[error]Process completed with exit code 1.',
].join('\n');

type Request = { readonly repository: string; readonly method: string; readonly path: string; readonly body?: unknown };
type Issue = { number: number; title?: string; body?: string; user?: { login: string }; pull_request?: unknown };
type Comment = { body: string; user: { login: string } };

type State = { issues: Issue[]; comments: Record<number, Comment[]>; logs?: Record<number, string> };

/** A repository's issues API over in-memory issues, comments and job logs, recording each request. */
const repositoryFake = (repository: string, requests: Request[], state: State): Client => ({
  repository,
  budget: () => 100,
  get: async <T>(path: string): Promise<T> => {
    requests.push({ repository, method: 'GET', path });
    const comments = /\/issues\/(\d+)\/comments\?/u.exec(path);
    if (comments) {
      return (path.endsWith('page=1') ? (state.comments[Number(comments[1])] ?? []) : []) as T;
    }
    if (/\/issues\?/u.test(path)) {
      return (path.endsWith('page=1') ? state.issues : []) as T;
    }
    throw new Error(`unexpected GET ${path}`);
  },
  getText: async (path) => {
    requests.push({ repository, method: 'GET', path });
    return state.logs?.[Number(/\/jobs\/(\d+)\/logs$/u.exec(path)?.[1])] ?? '';
  },
  getBytes: async () => new Uint8Array(),
  send: async <T>(method: string, path: string, body: unknown): Promise<T> => {
    requests.push({ repository, method, path, body });
    if (method === 'POST' && path.endsWith('/issues')) {
      const fields: Record<string, unknown> = typeof body === 'object' && body !== null ? { ...body } : {};
      const created: Record<string, unknown> = { number: 500 + state.issues.length, ...fields };
      return created as T;
    }
    const empty: Record<string, unknown> = {};
    return empty as T;
  },
});

const bodyOf = (request: Request | undefined): string => (request?.body as { body?: string } | undefined)?.body ?? '';

describe('ring 1 suites', () => {
  it('should name a suite by its job without the called workflow or the shard, and leave the machinery out', () => {
    expect(suiteOf('Shadow end-to-end (ui-e2e test:e2e:journey-viewer-3)')).toBe(
      'Shadow end-to-end (ui-e2e test:e2e:journey-viewer-3)',
    );
    expect(suiteOf('Windows unit / Windows unit (revisions 2/3)')).toBe('Windows unit (revisions)');
    expect(suiteOf('Windows unit / Windows unit (host)')).toBe('Windows unit (host)');
    expect(suiteOf('Shell conformance / Shell conformance on LNX-D (stock debian guest)')).toBe(
      'Shell conformance on LNX-D (stock debian guest)',
    );
    for (const machinery of [
      'Plan the ring 1 rows',
      'Report',
      'Track red suites',
      'Windows unit / Select the Windows unit rows',
      'Shell conformance / Select the shell rows',
    ]) {
      expect(suiteOf(machinery), machinery).toBeUndefined();
    }
  });

  it('should call a suite red when any shard failed or timed out, green when all passed, and skip one still running', () => {
    const suites = suitesOf([
      job(1, 'Plan the ring 1 rows', 'failure'),
      job(2, 'Windows unit / Windows unit (revisions 1/3)'),
      job(3, 'Windows unit / Windows unit (revisions 2/3)', 'failure'),
      job(4, 'Windows unit / Windows unit (host)'),
      job(5, 'Shadow end-to-end (desktop-e2e test:e2e:onboarding)', 'cancelled'),
      { id: 6, name: 'Main end-to-end (ui-e2e test:e2e:journey-chat-4)', status: 'in_progress' },
      job(7, `Shadow end-to-end (${['$', '{{ matrix.suite.label }}'].join('')})`, 'skipped'),
    ]);
    expect(suites.map(({ suite, red }) => [suite, red])).toEqual([
      ['Shadow end-to-end (desktop-e2e test:e2e:onboarding)', true],
      ['Windows unit (host)', false],
      ['Windows unit (revisions)', true],
    ]);
  });

  it("should read the failing tests from a row's log, and a timed-out step's error when no test failed", () => {
    expect(failuresInLog(vitestLog)).toEqual({
      tests: [
        'src/section-view-contour-fill.spec.ts > Section view contour fill regression > keeps Flower Attachment generated contour outlines visible in webgl',
        'src/section-view-contour-fill.spec.ts > Section view contour fill regression > keeps Flower Attachment generated contour outlines visible in webgpu',
      ],
      errors: [],
    });
    const timedOut = [
      '2026-12-09T09:43:48.6522239Z desktop-e2e:  RUN  v5.1.2 /home/runner/work/tau/tau/apps/desktop-e2e',
      "2026-12-09T10:42:21.6419235Z ##[error]The action 'Run the end-to-end suite' has timed out after 60 minutes.",
    ].join('\n');
    expect(failuresInLog(timedOut)).toEqual({
      tests: [],
      errors: ["The action 'Run the end-to-end suite' has timed out after 60 minutes."],
    });
  });
});

describe('ring 1 suite issues', () => {
  const red = job(11, 'Shadow end-to-end (ui-e2e test:e2e:journey-viewer-3)', 'failure');
  const redSuite = 'Shadow end-to-end (ui-e2e test:e2e:journey-viewer-3)';

  it('should open one issue per red suite on the tracker, with its marker, run, range and failing tests', async () => {
    const requests: Request[] = [];
    const home = repositoryFake('taucad/tau', requests, { issues: [], comments: {}, logs: { 11: vitestLog } });
    const tracker = repositoryFake('taucad/tau-brain', requests, { issues: [], comments: {} });
    const routing = trackerRouting(home, tracker);
    const result = await trackSuites({
      github: routing.client,
      logOf: async (id) => home.getText(`/repos/taucad/tau/actions/jobs/${id}/logs`),
      suites: suitesOf([red, job(12, 'Windows unit / Windows unit (host)')]),
      context,
      authors,
    });

    expect(result.opened).toEqual([{ suite: redSuite, issue: 500 }]);
    // No issue is opened or touched for a green suite without one.
    expect(result.cleared).toEqual([]);
    const created = requests.find((request) => request.method === 'POST');
    expect(created?.repository).toBe('taucad/tau-brain');
    expect(created?.path).toBe('/repos/taucad/tau-brain/issues');
    const issue = created?.body as { title: string; body: string };
    expect(issue.title).toBe(issueTitle(redSuite));
    expect(issue.body).toContain(suiteMarker(redSuite));
    expect(issue.body).toContain(runMarker(900, 1));
    expect(issue.body).toContain('https://github.com/taucad/tau/actions/runs/900');
    expect(issue.body).toContain(`https://github.com/taucad/tau/compare/${base}...${sha}`);
    expect(issue.body).toContain('keeps Flower Attachment generated contour outlines visible in webgpu');
    expect(issue.body).toContain('https://github.com/taucad/tau/actions/runs/900/job/11');
    // Nothing is written on taucad/tau: its log is read there, the issue goes to the tracker.
    expect(requests.filter((request) => request.repository === 'taucad/tau').map((request) => request.method)).toEqual([
      'GET',
    ]);
  });

  it('should comment on the open issue of a red suite once per run, and ignore an issue another author marked', async () => {
    const requests: Request[] = [];
    const state: State = {
      issues: [
        { number: 40, body: `${suiteMarker(redSuite)}\nposing`, user: { login: 'someone' } },
        { number: 41, body: `${suiteMarker(redSuite)}\n${runMarker(800, 1)}`, user: bot },
        { number: 42, body: suiteMarker(redSuite), user: bot, pull_request: {} },
      ],
      comments: {},
    };
    const tracker = repositoryFake('taucad/tau-brain', requests, state);
    const home = repositoryFake('taucad/tau', requests, { issues: [], comments: {}, logs: { 11: vitestLog } });
    const input = {
      github: trackerRouting(home, tracker).client,
      logOf: async () => vitestLog,
      suites: suitesOf([red]),
      context,
      authors,
    };
    const first = await trackSuites(input);
    expect(first.commented).toEqual([{ suite: redSuite, issue: 41 }]);
    expect(first.opened).toEqual([]);
    const comment = requests.find((request) => request.method === 'POST');
    expect(comment?.path).toBe('/repos/taucad/tau-brain/issues/41/comments');
    expect(bodyOf(comment)).toContain(runMarker(900, 1));
    expect(bodyOf(comment)).toContain(`${base.slice(0, 12)}...${sha.slice(0, 12)}`);

    // A rerun of the job for the same attempt writes nothing more; a comment by another author does not count.
    state.comments[41] = [
      { body: runMarker(900, 2), user: { login: 'someone' } },
      { body: bodyOf(comment), user: bot },
    ];
    requests.length = 0;
    const again = await trackSuites(input);
    expect(again.commented).toEqual([]);
    expect(requests.filter((request) => request.method === 'POST')).toEqual([]);
  });

  it('should note once that a tracked suite is green again, and not again until it was red in between', async () => {
    const requests: Request[] = [];
    const suite = 'Windows unit (host)';
    const state: State = {
      issues: [{ number: 7, body: `${suiteMarker(suite)}\n${runMarker(800, 1)}`, user: bot }],
      comments: {},
    };
    const tracker = repositoryFake('taucad/tau-brain', requests, state);
    const home = repositoryFake('taucad/tau', requests, { issues: [], comments: {} });
    const input = {
      github: trackerRouting(home, tracker).client,
      logOf: async () => '',
      suites: suitesOf([job(12, 'Windows unit / Windows unit (host)')]),
      context,
      authors,
    };
    const first = await trackSuites(input);
    expect(first.cleared).toEqual([{ suite, issue: 7 }]);
    const note = requests.find((request) => request.method === 'POST');
    expect(note?.path).toBe('/repos/taucad/tau-brain/issues/7/comments');
    expect(bodyOf(note)).toContain('**Green** again');

    state.comments[7] = [{ body: bodyOf(note), user: bot }];
    const stillGreen = await trackSuites({ ...input, context: { ...context, run: 901 } });
    expect(stillGreen.cleared).toEqual([]);
    state.comments[7].push({ body: runMarker(902, 1), user: bot });
    const greenAgain = await trackSuites({ ...input, context: { ...context, run: 903 } });
    expect(greenAgain.cleared).toEqual([{ suite, issue: 7 }]);
  });

  it('should keep every issue on the repository itself without a tracker token, and write nothing on a dry run', async () => {
    const requests: Request[] = [];
    const home = repositoryFake('taucad/tau', requests, { issues: [], comments: {} });
    const routing = trackerRouting(home, undefined);
    const input = { github: routing.client, logOf: async () => vitestLog, suites: suitesOf([red]), context, authors };
    await trackSuites(input);
    expect(requests.find((request) => request.method === 'POST')?.path).toBe('/repos/taucad/tau/issues');

    requests.length = 0;
    const dry = await trackSuites({ ...input, dryRun: true });
    expect(dry.opened).toEqual([{ suite: redSuite, issue: 0 }]);
    expect(requests.filter((request) => request.method !== 'GET')).toEqual([]);
  });

  it('should defer the suites past the write limit to the next run', async () => {
    const requests: Request[] = [];
    const home = repositoryFake('taucad/tau', requests, { issues: [], comments: {} });
    const jobs = Array.from({ length: maximumWrites + 2 }, (_, index) =>
      job(100 + index, `Shadow end-to-end (ui-e2e test:e2e:row-${String(index).padStart(2, '0')})`, 'failure'),
    );
    const result = await trackSuites({
      github: trackerRouting(home, undefined).client,
      logOf: async () => '',
      suites: suitesOf(jobs),
      context,
      authors,
    });
    expect(result.opened).toHaveLength(maximumWrites);
    expect(result.deferred).toEqual([
      'Shadow end-to-end (ui-e2e test:e2e:row-12)',
      'Shadow end-to-end (ui-e2e test:e2e:row-13)',
    ]);
  });
});
