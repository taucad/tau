/* eslint-disable @typescript-eslint/naming-convention -- GitHub REST fields and environment variable names. */
import type { QuarantineEntry } from '@taucad/vitest-ci/quarantine';
import { describe, expect, it } from 'vitest';

import type { Client } from '#ci-github-client.js';
import { withIssue } from '#ci-flake-quarantine-entry-cli.js';
import { issueRef, movedFrom, movedFromMarker, trackerRepository, trackerRouting } from '#ci-flake-tracker.js';

type Request = { readonly repository: string; readonly method: string; readonly path: string };

/** A client that records each request and answers from `answer`. */
const fake = (repository: string, requests: Request[], answer: (path: string) => unknown = () => ({})): Client => ({
  repository,
  budget: () => 100,
  get: async <T>(path: string): Promise<T> => {
    requests.push({ repository, method: 'GET', path });
    return answer(path) as T;
  },
  getText: async (path) => {
    requests.push({ repository, method: 'GET', path });
    return '';
  },
  getBytes: async () => new Uint8Array(),
  send: async <T>(method: string, path: string): Promise<T> => {
    requests.push({ repository, method, path });
    return answer(path) as T;
  },
});

describe('the flake tracker (ruling O4)', () => {
  it('should send issue lists, new issues and labels to the tracker, and learn the issues it answers with', async () => {
    const requests: Request[] = [];
    const home = fake('taucad/tau', requests);
    const tracker = fake('taucad/tau-brain', requests, (path) =>
      path.includes('/issues?') ? [{ number: 12 }, { number: 13, pull_request: {} }] : { number: 14 },
    );
    const routing = trackerRouting(home, tracker);
    const github = routing.client;

    expect(github.repository).toBe('taucad/tau');
    await github.get('/repos/taucad/tau/issues?state=open&labels=flake');
    await github.send('POST', '/repos/taucad/tau/issues', { title: 'flake' });
    await github.get('/repos/taucad/tau/labels/flake');
    await github.send('POST', '/repos/taucad/tau/issues/12/comments', { body: 'note' });
    await github.send('PATCH', '/repos/taucad/tau/issues/14', { state: 'closed' });
    // Code, branches and pull requests stay on the repository.
    await github.get('/repos/taucad/tau/git/ref/heads/flake-ledger');

    expect(requests.map(({ repository, method, path }) => `${repository} ${method} ${path}`)).toEqual([
      'taucad/tau-brain GET /repos/taucad/tau-brain/issues?state=open&labels=flake',
      'taucad/tau-brain POST /repos/taucad/tau-brain/issues',
      'taucad/tau-brain GET /repos/taucad/tau-brain/labels/flake',
      'taucad/tau-brain POST /repos/taucad/tau-brain/issues/12/comments',
      'taucad/tau-brain PATCH /repos/taucad/tau-brain/issues/14',
      'taucad/tau GET /repos/taucad/tau/git/ref/heads/flake-ledger',
    ]);
    // A tracker pull request in an issue list is not an owner issue.
    expect(routing.locate(13)).toBeUndefined();
    expect(routing.ref(12)).toBe('taucad/tau-brain#12');
  });

  it("should keep an older entry's issue and a pull request on the repository, and refuse an unknown number", async () => {
    const requests: Request[] = [];
    const home = fake('taucad/tau', requests, (path) => (path.includes('/pulls?') ? [{ number: 3501 }] : {}));
    const tracker = fake('taucad/tau-brain', requests);
    const routing = trackerRouting(home, tracker, {
      entries: [
        { test: 'a', issue: 3173 },
        { test: 'b', issue: 21, tracker: 'taucad/tau-brain' },
      ],
      notes: ['Owner issue: taucad/tau#3193.'],
    });
    const github = routing.client;

    await github.send('POST', '/repos/taucad/tau/issues/3173/comments', {});
    await github.send('POST', '/repos/taucad/tau/issues/3193/labels', {});
    await github.send('POST', '/repos/taucad/tau/issues/21/comments', {});
    await github.get('/repos/taucad/tau/pulls?state=all&head=taucad:flake-release/x');
    await github.send('POST', '/repos/taucad/tau/issues/3501/comments', {});

    expect(requests.map(({ repository, path }) => `${repository} ${path}`)).toEqual([
      'taucad/tau /repos/taucad/tau/issues/3173/comments',
      'taucad/tau /repos/taucad/tau/issues/3193/labels',
      'taucad/tau-brain /repos/taucad/tau-brain/issues/21/comments',
      'taucad/tau /repos/taucad/tau/pulls?state=all&head=taucad:flake-release/x',
      'taucad/tau /repos/taucad/tau/issues/3501/comments',
    ]);
    await expect(github.get('/repos/taucad/tau/issues/9/comments')).rejects.toThrow('refusing to guess');
    expect(() => {
      routing.learnEntries([{ issue: 21 }]);
    }).toThrow('claimed by both');
    expect(routing.ref(3173)).toBe('#3173');
  });

  it("should know the issue a tracker issue was moved from as the repository's", async () => {
    const requests: Request[] = [];
    const home = fake('taucad/tau', requests);
    const tracker = fake('taucad/tau-brain', requests, (path) =>
      path.endsWith('/issues/40') ? { number: 40, body: `${movedFromMarker('taucad/tau', 3234)}\nMoved` } : [],
    );
    const routing = trackerRouting(home, tracker, { entries: [{ issue: 40, tracker: 'taucad/tau-brain' }] });

    await expect(routing.client.get('/repos/taucad/tau/issues/3234/timeline')).rejects.toThrow('refusing to guess');
    await routing.client.get('/repos/taucad/tau/issues/40');
    await routing.client.get('/repos/taucad/tau/issues/3234/timeline');

    expect(requests.map(({ repository, path }) => `${repository} ${path}`)).toEqual([
      'taucad/tau-brain /repos/taucad/tau-brain/issues/40',
      'taucad/tau /repos/taucad/tau/issues/3234/timeline',
    ]);
    expect(routing.locate(3234)).toBe('taucad/tau');
    expect(movedFrom(movedFromMarker('taucad/tau', 3234), 'taucad/tau-brain')).toBeUndefined();
  });

  it('should leave every request on the repository without a tracker token', async () => {
    const requests: Request[] = [];
    const home = fake('taucad/tau', requests);
    const routing = trackerRouting(home, undefined);

    expect(routing.client).toBe(home);
    expect(routing.tracker).toBe('taucad/tau');
    expect(trackerRepository({})).toBeUndefined();
    expect(trackerRepository({ FLAKE_TRACKER_TOKEN: 'set' })).toBe('taucad/tau-brain');
    expect(trackerRepository({ FLAKE_TRACKER_TOKEN: 'set', FLAKE_TRACKER_REPOSITORY: 'acme/issues' })).toBe(
      'acme/issues',
    );
  });

  it('should name the tracker on a new entry, beside its issue', () => {
    const entry: QuarantineEntry = {
      test: 'src/a.test.ts > a',
      owner: 'rifont',
      issue: 0,
      class: 'unreproduced',
      created: '2026-12-09',
      expires: '2026-12-23',
      evidence: 'two flake events',
    };

    expect(Object.keys(withIssue(entry, 21, { repository: 'taucad/tau', tracker: 'taucad/tau-brain' }))).toEqual([
      'test',
      'owner',
      'issue',
      'tracker',
      'class',
      'created',
      'expires',
      'evidence',
    ]);
    expect(withIssue(entry, 3173, { repository: 'taucad/tau', tracker: 'taucad/tau' })).not.toHaveProperty('tracker');
    expect(issueRef('taucad/tau-brain', 'taucad/tau', 3490)).toBe('taucad/tau#3490');
    expect(issueRef('taucad/tau', 'taucad/tau', 3490)).toBe('#3490');
  });
});
