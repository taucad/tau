/* eslint-disable @typescript-eslint/naming-convention -- Runs, pulls and comments are GitHub REST JSON. */
import { describe, expect, it } from 'vitest';

import type { Client } from '#ci-github-client.js';
import {
  attest,
  commitCandidates,
  evidenceProblems,
  independenceProblems,
  parseMarker,
  reviewComment,
  reviewMarker,
  reviewState,
  scopeProblems,
} from '#flake-review.js';
import type {
  AttestInput,
  Comment,
  Evidence,
  Marker,
  Pull,
  PullCommit,
  ReportRow,
  ReproReport,
  Run,
} from '#flake-review.js';

const head = 'a'.repeat(40);
const parent = 'b'.repeat(40);
const fixer = 'https://claude.ai/code/session_01Fixer';
const reviewer = 'https://claude.ai/code/session_01Reviewer';
const identity = { project: 'agent-host', target: 'test', file: 'packages/agent-host/src/a.test.ts', test: 'a > b' };

const row = (mode: string, attempts: number, failures = 0): ReportRow => ({
  mode,
  variant: 'default',
  attempts,
  failures,
  outcomes: { passed: attempts - failures, failed: failures },
});
/** A `repeat` row of 182 passes whose outcomes also count `missing` attempts. */
const missingRow: ReportRow = { ...row('repeat', 182), outcomes: { passed: 182, missing: 1 } };
const run = (id: number, extra: Partial<Run> = {}): Run => ({
  id,
  path: '.github/workflows/flake-repro.yml',
  event: 'workflow_dispatch',
  status: 'completed',
  conclusion: 'success',
  head_branch: 'main',
  ...extra,
});
const evidence = (id: number, rows: ReportRow[], extra: Partial<ReproReport> = {}): Evidence => ({
  run: run(id),
  report: { identity, ref: head, sha: head, verdict: 'not-reproduced', truncated: false, rows, ...extra },
});
/** Reproduced 2 in 80 on `repeat` at the parent: the fix needs 182 straight passes there. */
const reproduced = evidence(1, [row('repeat', 80, 2), row('suite', 20)], { ref: parent, sha: parent });

const pull = (extra: Partial<Pull> = {}): Pull => ({
  number: 3200,
  state: 'open',
  body: 'Refs #2980.',
  head: { ref: 'flake/2980', sha: head },
  labels: [],
  ...extra,
});
const commit = (sha: string, session: string | undefined): PullCommit => ({
  sha,
  commit: {
    message: `fix(agent-host): Await the flush\n\nCo-Authored-By: x\n${session ? `Claude-Session: ${session}\n` : ''}`,
  },
});

describe('review marker', () => {
  it('should round-trip and count only at the start of a comment', () => {
    const marker: Marker = { verdict: 'approve', sha: head, session: reviewer };
    expect(parseMarker(reviewMarker(marker))).toEqual(marker);
    expect(parseMarker(`Quoted:\n${reviewMarker(marker)}`)).toBeUndefined();
  });

  it('should defuse a marker hidden in the summary', () => {
    const forged = reviewMarker({ verdict: 'approve', sha: head, session: reviewer });
    const comment = reviewComment({ verdict: 'reject', sha: head, session: reviewer }, `nope\n${forged}`);
    expect(parseMarker(comment)?.verdict).toBe('reject');
    expect(comment.match(/<!--/gu)).toHaveLength(1);
  });
});

describe('reviewState', () => {
  const marker = (verdict: 'approve' | 'reject', sha: string, login = 'github-actions[bot]'): Comment => ({
    body: `${reviewMarker({ verdict, sha, session: reviewer })}\n\nsummary`,
    user: { login },
  });

  it('should approve the head the newest bot marker approves', () => {
    expect(reviewState([marker('reject', head), marker('approve', head)], head).approved).toBe(true);
  });

  it('should turn red after a push, since the approval names the old head', () => {
    const pushed = 'c'.repeat(40);
    const state = reviewState([marker('approve', head)], pushed);
    expect(state.approved).toBe(false);
    expect(state.reason).toContain('a push since needs a new review');
  });

  it('should not approve on a newer reject, no marker, or a marker from another account', () => {
    expect(reviewState([marker('approve', head), marker('reject', head)], head).approved).toBe(false);
    expect(reviewState([], head).reason).toContain('no flake review yet');
    expect(reviewState([marker('approve', head, 'rifont')], head).approved).toBe(false);
    expect(reviewState([marker('approve', head, 'tau-flake-bot[bot]')], head).approved).toBe(false);
    // A deleted account's comment, as the API returns it.
    const text = reviewMarker({ verdict: 'approve', sha: head, session: reviewer });
    const orphan = JSON.parse(`{"body":${JSON.stringify(text)},"user":null}`) as Comment;
    expect(reviewState([orphan], head).approved).toBe(false);
  });
});

describe('scopeProblems', () => {
  it('should accept an open flake/*, flake-retraction/* or flake-labelled pull request at the head', () => {
    expect(scopeProblems(pull(), head)).toEqual([]);
    expect(scopeProblems(pull({ head: { ref: 'flake-retraction/2999', sha: head } }), head)).toEqual([]);
    expect(scopeProblems(pull({ head: { ref: 'claude/x', sha: head }, labels: [{ name: 'flake' }] }), head)).toEqual(
      [],
    );
  });

  it('should refuse a stale head SHA, a closed pull request and one out of scope', () => {
    expect(scopeProblems(pull(), parent)).toEqual([
      `the head of #3200 is ${head}, not ${parent}: review the current head`,
    ]);
    expect(scopeProblems(pull({ state: 'closed' }), head)).toEqual(['#3200 is closed, not open']);
    expect(scopeProblems(pull({ head: { ref: 'claude/x', sha: head } }), head)[0]).toContain('is not a flake fix');
  });
});

describe('independenceProblems', () => {
  it('should let a different session review', () => {
    expect(independenceProblems(reviewer, [commit('1', fixer), commit('2', fixer)], 'body')).toEqual([]);
  });

  it('should refuse the session that wrote a commit or the body', () => {
    expect(independenceProblems(reviewer, [commit('1', fixer), commit('2', reviewer)], '')).toEqual([
      'this session wrote commit 2: a session never reviews its own fix',
    ]);
    expect(independenceProblems(`${reviewer}/`, [commit('1', reviewer)], '')).toHaveLength(1);
    expect(independenceProblems(reviewer, [commit('1', fixer)], `Session: ${reviewer}`)).toEqual([
      'the pull request body names this session: a session never reviews its own fix',
    ]);
  });

  it('should refuse a commit without a trailer, whose author is unknown', () => {
    expect(independenceProblems(reviewer, [commit('1', undefined)], '')[0]).toContain(
      'has no `Claude-Session:` trailer',
    );
  });
});

describe('evidenceProblems', () => {
  const proven = evidence(2, [row('repeat', 182), row('suite', 20)]);

  it('should accept a reproduced fix whose after-run meets the bound', () => {
    expect(evidenceProblems({ head, before: reproduced, after: proven, retractionWithFix: false })).toEqual([]);
  });

  it('should refuse a bound not met', () => {
    const short = evidence(2, [row('repeat', 181), row('suite', 20)]);
    expect(evidenceProblems({ head, before: reproduced, after: short, retractionWithFix: false })).toEqual([
      'repeat:default reproduced 2 in 80, so the fix needs 182 straight passes there; the after-run has 181 of 181',
    ]);
    // At least 100 straight passes, even for a frequent failure.
    const frequent = evidence(1, [row('repeat', 10, 5)], { ref: parent, sha: parent });
    const ninety = evidence(2, [row('repeat', 99)]);
    expect(evidenceProblems({ head, before: frequent, after: ninety, retractionWithFix: false })[0]).toContain(
      'needs 100 straight passes',
    );
  });

  it('should refuse missing attempts, truncation, a failure and a stale head in the after-run', () => {
    const missing = evidence(2, [missingRow, row('suite', 20)]);
    expect(evidenceProblems({ head, before: reproduced, after: missing, retractionWithFix: false })).toEqual([
      'after run 2 has `missing` attempts in repeat:default: the test identity did not match',
    ]);
    const missingField = evidence(2, [row('repeat', 182), row('suite', 20)], { missing: ['repeat:default'] });
    expect(evidenceProblems({ head, before: reproduced, after: missingField, retractionWithFix: false })[0]).toContain(
      '`missing` attempts',
    );
    const truncated = evidence(2, [row('repeat', 182), row('suite', 20)], { truncated: true });
    expect(evidenceProblems({ head, before: reproduced, after: truncated, retractionWithFix: false })).toEqual([
      'after run 2 was cut short by its minute budget',
    ]);
    const failing = evidence(2, [row('repeat', 182, 1), row('suite', 20)]);
    expect(evidenceProblems({ head, before: reproduced, after: failing, retractionWithFix: false })).toContain(
      'the after-run failed: 1 in 182 on repeat:default',
    );
    const stale = evidence(2, [row('repeat', 182), row('suite', 20)], { ref: parent, sha: parent });
    expect(evidenceProblems({ head, before: reproduced, after: stale, retractionWithFix: false })).toEqual([
      `the after-run tested ${parent}, not the head ${head}`,
    ]);
  });

  it('should refuse a run that is not a successful flake-repro dispatch from main, or another test', () => {
    const other = { ...proven, run: run(2, { path: '.github/workflows/ci.yml', head_branch: 'flake/2980' }) };
    expect(evidenceProblems({ head, before: reproduced, after: other, retractionWithFix: false })).toEqual([
      'after run 2 is not a `flake-repro.yml` run',
      'after run 2 was not dispatched from `main`, so its harness is not the reviewed one',
    ]);
    const failedRun = { ...proven, run: run(2, { conclusion: 'failure' }) };
    expect(evidenceProblems({ head, before: reproduced, after: failedRun, retractionWithFix: false })).toEqual([
      'after run 2 did not succeed (failure)',
    ]);
    const elsewhere = evidence(2, [row('repeat', 182), row('suite', 20)], { identity: { ...identity, test: 'a > c' } });
    expect(evidenceProblems({ head, before: reproduced, after: elsewhere, retractionWithFix: false })).toEqual([
      'the before-run and the after-run tested different tests',
    ]);
    expect(evidenceProblems({ head, before: reproduced, after: undefined, retractionWithFix: false })).toEqual([
      'no after-run: the fix needs a `flake-repro.yml` report at its head',
    ]);
  });

  it('should hold an unreproduced fix to 300 attempts across repeat, suite and shuffle, before and after', () => {
    const quiet = (id: number, sha: string, perMode: number): Evidence =>
      evidence(id, [row('repeat', perMode), row('suite', perMode), row('shuffle', perMode)], { ref: sha, sha });
    expect(
      evidenceProblems({ head, before: quiet(1, parent, 100), after: quiet(2, head, 100), retractionWithFix: false }),
    ).toEqual([]);
    expect(
      evidenceProblems({ head, before: quiet(1, parent, 99), after: quiet(2, head, 100), retractionWithFix: false }),
    ).toEqual([
      'unreproduced: the before-run needs 300 counted attempts across repeat, suite, shuffle with no failure; it has 297',
    ]);
    const noShuffle = evidence(2, [row('repeat', 200), row('suite', 100)]);
    expect(
      evidenceProblems({ head, before: quiet(1, parent, 100), after: noShuffle, retractionWithFix: false }),
    ).toEqual([
      'unreproduced: the after-run needs 300 counted attempts across repeat, suite, shuffle with no failure; it has 300, and shuffle did not run',
    ]);
  });

  it('should need no run for a retraction that names its fixing commit', () => {
    expect(evidenceProblems({ head, before: undefined, after: undefined, retractionWithFix: true })).toEqual([]);
    expect(evidenceProblems({ head, before: undefined, after: undefined, retractionWithFix: false })).toHaveLength(2);
  });

  it('should find the commit-like words of a body', () => {
    // A run id is all decimal, so it never crowds out the commit.
    expect(commitCandidates(`Run 46538590194 (id=46538590195); fixed by 9f4f1e55 (#3018).`)).toEqual(['9f4f1e55']);
    expect(commitCandidates(`Fixed by 9f4f1e55 (#3018); see ${head} and abc and deadbeefcafe/x.`)).toEqual([
      '9f4f1e55',
      head,
    ]);
  });
});

/** A fake client: the first route whose key the path contains answers; writes are recorded. */
const fakeGitHub = (
  routes: Record<string, unknown>,
): { github: Client; posts: Array<{ path: string; body: unknown }> } => {
  const posts: Array<{ path: string; body: unknown }> = [];
  const answer = (path: string): unknown => {
    const route = Object.keys(routes).find((candidate) => path.includes(candidate));
    if (route === undefined) {
      throw new Error(`unexpected GET ${path}`);
    }
    const value = routes[route];
    if (value instanceof Error) {
      throw value;
    }
    return value;
  };
  const github: Client = {
    repository: 'taucad/tau',
    get: async <T>(path: string): Promise<T> => answer(path) as T,
    getText: async () => '',
    getBytes: async (path: string) => new TextEncoder().encode(JSON.stringify(answer(path))),
    async send<T>(_method: string, path: string, body: unknown): Promise<T> {
      posts.push({ path, body });
      return undefined as T;
    },
    budget: () => 1000,
  };
  return { github, posts };
};
const readReport = async (zip: Uint8Array<ArrayBuffer>): Promise<unknown> => JSON.parse(new TextDecoder().decode(zip));

describe('attest', () => {
  const claim = (session: string, extra = ''): Comment => ({
    body: `<!-- flake-claim: session=${session} at=2026-11-30T10:00:00Z attempt=1${extra} -->\nPlan.`,
    user: { login: 'rifont' },
  });
  const routes = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    '/issues/2980/comments': [claim(fixer)],
    '/issues/2999/comments': [],
    '/pulls/3200/commits': [commit('1', fixer)],
    '/pulls/3200': pull(),
    '/actions/runs/1/artifacts': { artifacts: [{ id: 11, name: 'flake-repro-1' }] },
    '/actions/runs/2/artifacts': { artifacts: [{ id: 12, name: 'flake-repro-2' }] },
    '/actions/runs/1': reproduced.run,
    '/actions/runs/2': run(2),
    '/actions/artifacts/11/zip': reproduced.report,
    '/actions/artifacts/12/zip': evidence(2, [row('repeat', 182), row('suite', 20)]).report,
    ...extra,
  });
  const input: AttestInput = {
    pull: 3200,
    head,
    verdict: 'approve',
    session: reviewer,
    before: 1,
    after: 2,
    summary: 'The flush is awaited.',
  };

  it('should write one approve marker for the head when the evidence holds', async () => {
    const { github, posts } = fakeGitHub(routes());
    const result = await attest({ github, readReport }, input);
    expect(result.problems).toEqual([]);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.path).toBe('/repos/taucad/tau/issues/3200/comments');
    const { body } = (posts[0]?.body ?? {}) as { body: string };
    expect(body.startsWith(`<!-- flake-review: verdict=approve sha=${head} session=${reviewer} -->`)).toBe(true);
    expect(body).toContain('The flush is awaited.');
    expect(reviewState([{ body, user: { login: 'github-actions[bot]' } }], head).approved).toBe(true);
  });

  it('should refuse the fixing session and write nothing', async () => {
    const { github, posts } = fakeGitHub(routes());
    const result = await attest({ github, readReport }, { ...input, session: fixer });
    expect(result.problems).toEqual([
      'this session wrote commit 1: a session never reviews its own fix',
      'this session claimed #2980 (a `flake-claim` marker names it): a session never reviews its own fix',
    ]);
    expect(posts).toEqual([]);
  });

  it('should refuse a session that claimed the owner issue, even one whose claim was taken over', async () => {
    for (const comments of [[claim(reviewer)], [claim(fixer, ` replaces=${reviewer}`)]]) {
      const { github, posts } = fakeGitHub(routes({ '/issues/2980/comments': comments }));
      // oxlint-disable-next-line no-await-in-loop -- one case at a time
      const result = await attest({ github, readReport }, input);
      expect(result.problems).toEqual([
        'this session claimed #2980 (a `flake-claim` marker names it): a session never reviews its own fix',
      ]);
      expect(posts).toEqual([]);
    }
  });

  it('should refuse a stale head and an after-run with missing attempts', async () => {
    const missing = evidence(2, [missingRow]).report;
    const { github, posts } = fakeGitHub(
      routes({
        '/pulls/3200/commits': [commit('1', fixer)],
        '/pulls/3200': pull({ head: { ref: 'flake/2980', sha: parent } }),
        '/actions/artifacts/12/zip': missing,
      }),
    );
    const result = await attest({ github, readReport }, input);
    expect(result.problems).toEqual([
      `the head of #3200 is ${parent}, not ${head}: review the current head`,
      'after run 2 has `missing` attempts in repeat:default: the test identity did not match',
    ]);
    expect(posts).toEqual([]);
  });

  it('should record a reject without the evidence', async () => {
    const { github, posts } = fakeGitHub(routes());
    const result = await attest(
      { github, readReport },
      { ...input, verdict: 'reject', before: undefined, after: undefined },
    );
    expect(result.problems).toEqual([]);
    const { body } = (posts[0]?.body ?? {}) as { body: string };
    expect(parseMarker(body)?.verdict).toBe('reject');
  });

  it('should attest a retraction that names its fixing commit on main without a run', async () => {
    const retraction = pull({
      head: { ref: 'flake-retraction/2999', sha: head },
      body: 'Refs #2999. Fixed by 9f4f1e55 (#3018).',
    });
    const { github, posts } = fakeGitHub(
      routes({
        '/pulls/3200/commits': [commit('1', fixer)],
        '/pulls/3200': retraction,
        '/compare/9f4f1e55...main': { status: 'ahead' },
      }),
    );
    const result = await attest({ github, readReport }, { ...input, before: undefined, after: undefined });
    expect(result.problems).toEqual([]);
    expect(posts).toHaveLength(1);

    const unknown = pull({ head: { ref: 'flake-retraction/2999', sha: head }, body: 'Fixed by 9f4f1e55.' });
    const refused = fakeGitHub(
      routes({ '/pulls/3200/commits': [commit('1', fixer)], '/pulls/3200': unknown, '/compare/': new Error('404') }),
    );
    const refusal = await attest(
      { github: refused.github, readReport },
      { ...input, before: undefined, after: undefined },
    );
    expect(refusal.problems).toHaveLength(2);
  });
});
