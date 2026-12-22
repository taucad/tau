/**
 * `remotes.ts` is the whole remotes model both legs read, so its rows are here
 * rather than inside one leg's adapter suite (testing policy: the owning module
 * carries its own).
 *
 * The table that matters is {@link refPatternIsHostLocal}'s: it is asked about
 * *patterns*, and a rule written against the prefix instead of the expansion
 * refuses `+refs/heads/*:refs/remotes/tau/*` — the ordinary fetch refspec.
 */

import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRevisionHttpClient } from '#http-client.js';
import { projectIdSchema } from '@taucad/project-core/project-id';

import {
  createGitRemoteTransport,
  gitProxyUrl,
  gitRemoteUrlProblem,
  isGithubRemoteUrl,
  isHostLocalRef,
  isTauApiUrl,
  lfsRemoteUnsupportedMessage,
  refPatternIsHostLocal,
  publishFailureMessage,
  publishOverHttp,
  readRemoteStorageOverHttp,
  registerProjectFailureMessage,
  registerProjectOverHttp,
  registerProjectRefusal,
  remoteCarriesLargeObjects,
  remoteKindOf,
  remoteRefusalSaid,
  remoteOf,
  remoteTrackingRef,
  remoteTransportError,
  tauCatalogueUrl,
  tauRemoteName,
  tauRemoteProjectId,
  tauRemoteUrl,
} from '#remotes.js';
import type { GitRemoteCredential, RemoteTransportContext } from '#remotes.js';
import type { PublishPublicationActorInput } from '#publish.types.js';
/* The two W4 rows assert the *consequence* of the code, not only the code: a
   terminal class is what stops `sync.machine` retrying, and that classifier is
   the machine's, not this module's. */
import {
  commitRefusalMarker,
  incompleteRepositoryMarker,
  isCommitRefusal,
  isCeilingRefusal,
  isStorageRefusal,
  quotaRefusalMarker,
  refusalCodeLineDetail,
  withoutQuotaMarker,
} from '#refusal-markers.js';
import { syncFailureReason } from '#sync.machine.js';
import { RevisionPortError } from '#revision-port.js';
import { revisionId } from '#algorithms/index.js';
import { exampleProjectId } from '#test/example-ids.js';

const p1 = projectIdSchema.parse('proj_A1b2C3d4E5f6G7h8I9j0K');
const p2 = projectIdSchema.parse('proj_Z9y8X7w6V5u4T3s2R1q0P');
describe('remotes', () => {
  it('reads the kind from the reserved name, never from the URL', () => {
    expect(remoteKindOf(tauRemoteName)).toBe('tau');
    expect(remoteKindOf('origin')).toBe('git');
    /* A GitHub URL under the reserved name is still the Tau remote, and the Tau
     * API's own URL under `origin` is still a git remote: a host that was
     * configured with another API origin reads the same answer. */
    expect(remoteOf('tau', 'https://github.com/acme/parts.git')).toStrictEqual({
      name: 'tau',
      url: 'https://github.com/acme/parts.git',
      provider: 'github',
      kind: 'tau',
    });
    expect(remoteOf('origin', 'https://api.tau.new/v1/git/p1.git').kind).toBe('git');
  });

  it('builds the smart-HTTP URL a stock git clone is given, with or without a trailing slash', () => {
    expect(tauRemoteUrl('https://api.tau.new', p1)).toBe(`https://api.tau.new/v1/git/${p1}.git`);
    expect(tauRemoteUrl('https://api.tau.new/', p1)).toBe(`https://api.tau.new/v1/git/${p1}.git`);
    expect(tauRemoteUrl('https://api.tau.new///', p1)).toBe(`https://api.tau.new/v1/git/${p1}.git`);
  });

  it("finds a Tau repository's catalogue on the API's own origin, and no other remote's", () => {
    const api = 'https://api.tau.new/';
    expect(tauCatalogueUrl(api, `https://api.tau.new/v1/git/${p1}.git`)).toBe(
      `https://api.tau.new/v1/projects/${p1}/git/catalogue`,
    );
    expect(tauCatalogueUrl('https://tau.test/api', `https://tau.test/api/v1/git/${p2}.git/`)).toBe(
      `https://tau.test/api/v1/projects/${p2}/git/catalogue`,
    );
    expect(tauCatalogueUrl(undefined, `https://api.tau.new/v1/git/${p1}.git`)).toBeUndefined();
    expect(tauCatalogueUrl(api, 'https://github.com/acme/parts.git')).toBeUndefined();
    expect(tauCatalogueUrl(api, `https://evil.test/v1/git/${p1}.git`)).toBeUndefined();
    expect(tauCatalogueUrl(api, `https://api.tau.new/elsewhere/v1/git/${p1}.git`)).toBeUndefined();
    expect(tauCatalogueUrl(api, `https://api.tau.new/v1/git/${p1}.git?x=1`)).toBeUndefined();
  });

  it("names the project of this deployment's own repository URL, whatever the remote is called (OQ11)", () => {
    const api = 'https://api.tau.new/';
    expect(tauRemoteProjectId(api, `https://api.tau.new/v1/git/${p1}.git`)).toBe(p1);
    expect(tauRemoteProjectId('https://tau.test/api', `https://tau.test/api/v1/git/${p2}.git/`)).toBe(p2);
    expect(tauRemoteProjectId(undefined, `https://api.tau.new/v1/git/${p1}.git`)).toBeUndefined();
    expect(tauRemoteProjectId(api, `https://evil.test/v1/git/${p1}.git`)).toBeUndefined();
    expect(tauRemoteProjectId(api, `https://api.tau.new/elsewhere/v1/git/${p1}.git`)).toBeUndefined();
    expect(tauRemoteProjectId(api, `https://api.tau.new/v1/git/${p1}.git?x=1`)).toBeUndefined();
    expect(tauRemoteProjectId(api, 'git@github.com:acme/parts.git')).toBeUndefined();
  });

  it('names no project for a repository segment that is not a project id, such as a working copy key', () => {
    const api = 'https://api.tau.new/';
    expect(tauRemoteProjectId(api, 'https://api.tau.new/v1/git/p1.git')).toBeUndefined();
    expect(tauRemoteProjectId(api, 'https://api.tau.new/v1/git/wc_A1b2C3d4E5f6G7h8I9j0K.git')).toBeUndefined();
    expect(tauCatalogueUrl(api, 'https://api.tau.new/v1/git/wc_A1b2C3d4E5f6G7h8I9j0K.git')).toBeUndefined();
  });

  it('never offers a host-local ref to a remote (W3a R4)', () => {
    for (const ref of [
      'refs/tau/owners/o1',
      'refs/tau/workspaces/w1',
      'refs/tau/revisions/r1',
      'refs/tau/transactions/t1',
      'refs/tau/retention/records/r1',
      'refs/tau/head',
      'refs/remotes/tau/main',
    ]) {
      expect(isHostLocalRef(ref)).toBe(true);
    }
    /* The record set is the half the design *does* push (D14, A15, A30), and a
     * conflict line travels like any branch (charter D14). */
    for (const ref of [
      'refs/heads/main',
      'refs/heads/conflicts/main/device-a',
      'refs/heads/sync/tau/main',
      'refs/tags/v1',
      'refs/tau/chats/c1',
      'refs/tau/evidence/e1',
      'refs/tau/artifacts/a1',
    ]) {
      expect(isHostLocalRef(ref)).toBe(false);
    }
  });

  it('refuses only the refspec patterns that address a Tau-managed namespace', () => {
    const answers = [
      'refs/heads/*',
      'refs/heads/main',
      'refs/heads/sync',
      'refs/tags/*',
      'refs/tau/chats/*',
      'refs/remotes/tau/*',
      'refs/tau/*',
      'refs/tau/owners/*',
      'refs/*',
    ].map((pattern) => [pattern, refPatternIsHostLocal(pattern)] as const);

    expect(answers).toStrictEqual([
      /* The ordinary fetch refspec. */
      ['refs/heads/*', false],
      ['refs/heads/main', false],
      ['refs/heads/sync', false],
      ['refs/tags/*', false],
      ['refs/tau/chats/*', false],
      // Where a fetch writes: naming it is the point, not an attack.
      ['refs/remotes/tau/*', false],
      ['refs/tau/*', true],
      ['refs/tau/owners/*', true],
      // A pattern wide enough to cover a managed namespace is refused whole.
      ['refs/*', true],
    ]);
  });

  it('lands a fetched ref in git’s own remote-tracking layout', () => {
    expect(remoteTrackingRef('tau', 'refs/heads/main')).toBe('refs/remotes/tau/main');
    expect(remoteTrackingRef('tau', 'refs/tags/v1')).toBe('refs/remotes/tau/tags/v1');
    expect(remoteTrackingRef('tau', 'refs/tau/chats/c1')).toBe('refs/remotes/tau/tau/chats/c1');
  });

  /*
   * The browser's routing rule (S34, P17, W11b review Q2).
   *
   * The `HttpClient` sets whatever its resolvers return, so this predicate is
   * the whole guard between "the Tau session goes to Tau" and "the remote's own
   * credential goes to the remote".
   */
  it('tells Tau’s own API origin from every other remote', () => {
    const api = 'https://api.tau.new';

    expect(isTauApiUrl(api, 'https://api.tau.new/v1/git/p1.git/info/refs?service=git-upload-pack')).toBe(true);
    expect(isTauApiUrl('https://api.tau.new/', 'https://api.tau.new/v1/git/proxy')).toBe(true);
    expect(isTauApiUrl(api, 'https://github.com/owner/repository.git')).toBe(false);
    // A host that merely starts with the origin's text is a different origin.
    expect(isTauApiUrl(api, 'https://api.tau.new.example.com/v1/git/p1.git')).toBe(false);
    expect(isTauApiUrl(api, 'http://api.tau.new/v1/git/p1.git')).toBe(false);
    expect(isTauApiUrl(api, 'not a url')).toBe(false);
  });

  it('sends a third-party request to the API’s git proxy with the remote URL encoded', () => {
    expect(gitProxyUrl('https://api.tau.new/', 'https://github.com/o/r.git/info/refs?service=git-upload-pack')).toBe(
      'https://api.tau.new/v1/git/proxy?url=https%3A%2F%2Fgithub.com%2Fo%2Fr.git%2Finfo%2Frefs%3Fservice%3Dgit-upload-pack',
    );
    // The remote's own query survives as one opaque parameter value.
    expect(
      new URL(gitProxyUrl('https://api.tau.new', 'https://github.com/o/r.git/git-receive-pack')).searchParams.get(
        'url',
      ),
    ).toBe('https://github.com/o/r.git/git-receive-pack');
  });

  it('answers the origin question the same way for case, default port and lookalikes', () => {
    const api = 'https://api.tau.new';

    /* `URL.origin` lowercases the host and drops the default port, so these are
     * the same origin and the predicate says so without a normaliser. */
    expect(isTauApiUrl(api, 'https://API.tau.new:443/v1/git/p1.git')).toBe(true);
    expect(isTauApiUrl(api, 'HTTPS://api.tau.new/v1/git/p1.git')).toBe(true);
    // A different port is a different origin, and so is a path that only looks like one.
    expect(isTauApiUrl(api, 'https://api.tau.new:8443/x')).toBe(false);
    expect(isTauApiUrl(api, 'https://evil.com/https://api.tau.new/x')).toBe(false);
  });

  it('knows which remotes the GitHub sign-in is the credential for', () => {
    expect(isGithubRemoteUrl('https://github.com/owner/repository.git')).toBe(true);
    expect(isGithubRemoteUrl('https://www.github.com/owner/repository.git')).toBe(true);
    expect(isGithubRemoteUrl('https://gitlab.com/owner/repository.git')).toBe(false);
    expect(isGithubRemoteUrl('https://github.com.example.com/owner/repository.git')).toBe(false);
    expect(isGithubRemoteUrl('')).toBe(false);
  });

  it('refuses the four addresses the proxy would refuse, while the person is still typing', () => {
    expect(gitRemoteUrlProblem('https://github.com/owner/repository.git')).toBeUndefined();
    expect(gitRemoteUrlProblem('github.com/owner/repository.git')).toContain('https://');
    expect(gitRemoteUrlProblem('http://github.com/owner/repository.git')).toContain('https');
    expect(gitRemoteUrlProblem('https://user:token@github.com/owner/repository.git')).toContain('password');
    expect(gitRemoteUrlProblem('https://github.com/')).toContain('repository');
    // Two more of the proxy's own refusals, brought forward (review R8).
    expect(gitRemoteUrlProblem('https://github.com/o/r.git?access_token=gho_x')).toContain('token');
    expect(gitRemoteUrlProblem('https://localhost/o/r.git')).toContain('private network');
  });

  /* Ruling P50 (W18 DEF-3): the operator relaxation moves the scheme and the
     address, and nothing else. The default is the row above. */
  it('accepts a local git http-backend only when the host allows private addresses', () => {
    const local = 'http://127.0.0.1:5014/two-client.git';
    expect(gitRemoteUrlProblem(local)).toContain('https');
    expect(gitRemoteUrlProblem(local, {})).toContain('https');
    expect(gitRemoteUrlProblem(local, { allowPrivate: false })).toContain('https');

    expect(gitRemoteUrlProblem(local, { allowPrivate: true })).toBeUndefined();
    expect(gitRemoteUrlProblem('http://dev.localhost:5014/o/r.git', { allowPrivate: true })).toBeUndefined();
    // Everything refused for another reason stays refused.
    expect(gitRemoteUrlProblem('http://user:token@127.0.0.1:5014/o/r.git', { allowPrivate: true })).toContain(
      'password',
    );
    expect(gitRemoteUrlProblem('http://127.0.0.1:5014/', { allowPrivate: true })).toContain('repository');
    expect(gitRemoteUrlProblem('ftp://127.0.0.1/o/r.git', { allowPrivate: true })).toContain('https');
  });

  it('lets only Tau Cloud carry a project’s large objects (P20)', () => {
    expect(remoteCarriesLargeObjects(remoteOf('tau', 'https://api.tau.new/v1/git/p1.git'))).toBe(true);
    expect(remoteCarriesLargeObjects(remoteOf('origin', 'https://git.example/o/r.git'))).toBe(false);
    /* C34: the provider decides, so a GitHub remote answers the same wherever it is asked. */
    expect(remoteCarriesLargeObjects(remoteOf('origin', 'https://github.com/o/r.git', { provider: 'github' }))).toBe(
      true,
    );
    // The refusal names files, never a count (D16, AC16).
    expect(lfsRemoteUnsupportedMessage(['models/housing.step', 'models/bracket.step'])).toBe(
      'Large files can’t be backed up to this Git host: models/bracket.step, models/housing.step. Back up to Tau instead, or remove them from the project.',
    );
  });
});

/*
 * The two credentials, and the wall between them (charter W12, S34, P17).
 *
 * `createRevisionHttpClient` sets whatever its resolvers return and guards
 * nothing itself (W11b review Q2), so this factory *is* the guard. The rows
 * below are what make its three claims facts: Tau's own origin is reached
 * directly with no proxy header; a third-party origin is reached through the
 * proxy and carries the credential **minted for that origin and no other**
 * (review R1); and nothing is reached at all before routing is known.
 */
describe('remoteTransportError', () => {
  /* W13d: a 429 is a wait the remote names, and only a 429 carries one. */
  it('carries a 429’s Retry-After as its wait, a bounded default without one, and no wait on a 503', () => {
    const limited = { data: { statusCode: 429, response: '{"code":"GIT_RATE_LIMITED","message":"Too many"}' } };
    const stderr = 'error: RPC failed; HTTP 429 curl 22 The requested URL returned error: 429';

    expect(remoteTransportError(limited, { remote: tauRemoteName, retryAfter: '12' })).toMatchObject({
      code: 'REMOTE_UNAVAILABLE',
      retryAfterMilliseconds: 12_000,
    });
    expect(remoteTransportError(new Error(stderr), { remote: tauRemoteName, stderr }).retryAfterMilliseconds).toBe(
      30_000,
    );
    expect(
      remoteTransportError({ data: { statusCode: 503, response: '' } }, { remote: tauRemoteName, retryAfter: '5' })
        .retryAfterMilliseconds,
    ).toBeUndefined();
  });

  /* Hosted Remote Storage DW2: a repository frozen past the API's hold answers 429 with
   * `Retry-After: 1`, in the text/plain body stock git prints. That is a 1 s wait here, not the
   * 5 s doubling a 503 gets, which is what keeps a migration's freeze invisible (W10 Finding 5). */
  it('waits the freeze answer’s one second, as it does any 429', () => {
    const frozen = { data: { statusCode: 429, response: 'This repository is being moved; retry in a moment.\n' } };

    expect(remoteTransportError(frozen, { remote: tauRemoteName, retryAfter: '1' })).toMatchObject({
      code: 'REMOTE_UNAVAILABLE',
      retryAfterMilliseconds: 1000,
    });
  });

  /* D66: a repository transferred out of the App's reach answers 403 in plain
   * text; Tau replaced that with "didn’t accept Tau’s saved sign-in". */
  it('keeps GitHub’s plain-text refusal as the sentence, and ignores an HTML error page', () => {
    const refused = (response: string): RevisionPortError =>
      remoteTransportError(
        Object.assign(new Error('HTTP Error: 403 Forbidden'), { data: { statusCode: 403, response } }),
        {
          remote: 'github-1',
        },
      );

    expect(refused('Write access to repository not granted.\n')).toMatchObject({
      code: 'REMOTE_FORBIDDEN',
      message: 'Write access to repository not granted.',
    });
    expect(refused('<!DOCTYPE html><html>…</html>').message).toBe(
      'The connected GitHub account can’t open this repository.',
    );
  });

  /* W7.3 review: GitHub's 403 to a live token is the repository's access withdrawn, which no reconnect restores. */
  it('classes a GitHub 403 as access withdrawn, and only an expired token or a 401 as a credential to grant again', () => {
    const answer = (statusCode: number, response: string, context: Partial<RemoteTransportContext> = {}) =>
      remoteTransportError(
        Object.assign(new Error(`HTTP Error: ${String(statusCode)}`), { data: { statusCode, response } }),
        { remote: 'github-1', ...context },
      ).code;

    expect(answer(403, 'Repository access blocked.\n')).toBe('REMOTE_FORBIDDEN');
    expect(answer(403, '', { authenticate: 'Bearer error="invalid_token"' })).toBe('REMOTE_REAUTHORIZATION_REQUIRED');
    expect(answer(403, 'The token has expired.\n')).toBe('REMOTE_REAUTHORIZATION_REQUIRED');
    expect(answer(403, '{"code":"GITHUB_RECONNECT_REQUIRED","message":"Reconnect GitHub."}')).toBe(
      'REMOTE_REAUTHORIZATION_REQUIRED',
    );
    expect(answer(401, 'Bad credentials')).toBe('REMOTE_REAUTHORIZATION_REQUIRED');
    /* Another host's 403 is still a credential its person can grant again. */
    expect(answer(403, 'Forbidden', { remote: 'origin' })).toBe('REMOTE_REAUTHORIZATION_REQUIRED');
  });

  /* D77: GitHub answers a revoked grant with a sentence about passwords. */
  it('does not show a remote’s 401 body for a credential Tau minted', () => {
    const error = remoteTransportError(
      Object.assign(new Error('HTTP Error: 401 Unauthorized'), {
        data: {
          statusCode: 401,
          response: 'Invalid username or token. Password authentication is not supported for Git operations.\n',
        },
      }),
      { remote: 'github-1' },
    );

    expect(error).toMatchObject({
      code: 'REMOTE_REAUTHORIZATION_REQUIRED',
      message: 'GitHub didn’t accept Tau’s saved sign-in. Connect GitHub again in Tau.',
    });
  });

  /* D94: an *Advanced HTTPS* remote is anonymous by design, so a host that
   * answers a missing or private repository with 401 (GitLab does) refused no
   * saved credential — there is none. */
  it('does not blame saved credentials an anonymous remote never had', () => {
    const error = remoteTransportError(
      Object.assign(new Error('HTTP Error: 401 Unauthorized'), {
        data: { statusCode: 401, response: 'HTTP Basic: Access denied.\n' },
      }),
      { remote: 'origin' },
    );

    expect(error).toMatchObject({
      code: 'REMOTE_REAUTHORIZATION_REQUIRED',
      message: 'This Git host asked for a sign-in Tau doesn’t have, or there’s no repository at this address.',
    });
  });

  /* Contract §4: the server refuses a rewind or a deletion on *every* ref
   * family from its `pre-receive` hook, which answers over the sideband and
   * never with an HTTP status — so the status rule alone read a refusal every
   * retry would repeat as an outage the next one would clear. */
  it('reads a sideband refusal with no HTTP status as a rejection, in the server’s own words', () => {
    const stderr = [
      'remote: Tau: refused refs/tau/chats/abc — it does not fast-forward 1a2b3c4d',
      'To https://api.tau.build/v1/git/p1.git',
      ' ! [remote rejected] refs/tau/chats/abc -> refs/tau/chats/abc (pre-receive hook declined)',
      "error: failed to push some refs to 'https://api.tau.build/v1/git/p1.git'",
    ].join('\n');

    const refusal = remoteTransportError(new Error(stderr), { remote: tauRemoteName, stderr });

    expect(refusal.code).toBe('REMOTE_REJECTED');
    // N4: the sentence is surfaced, never replaced with one of Tau's own.
    expect(refusal.message).toBe('Tau: refused refs/tau/chats/abc — it does not fast-forward 1a2b3c4d');
  });

  /*
   * D20's ceiling refusal arrives the same way — on the sideband, with no HTTP
   * status — but it is a quota answer, not a rule the caller broke, so it must
   * reach the machine as `quota` and not offer "Sync now" again. It is told
   * apart by the marker the hook opens with (`ceilingRefusalMarker`,
   * `apps/libs/api-git-core/src/git.constants.ts`), and the remote's own sentence and
   * file list are still what the caller reads (NI13, N4).
   */
  it('reads the ceiling refusal on the sideband as a quota answer, with the file list intact', () => {
    const stderr = [
      'remote: Tau: repository size limit exceeded — this push needs 4080 bytes more than this repository may hold.',
      'remote: Tau: the largest files it adds are:',
      'remote:   huge.bin (5000 bytes)',
      'remote: Tau: nothing was written.',
      'To https://api.tau.build/v1/git/p1.git',
      ' ! [remote rejected] refs/heads/main -> refs/heads/main (pre-receive hook declined)',
    ].join('\n');

    const refusal = remoteTransportError(new Error(stderr), { remote: tauRemoteName, stderr });

    expect(refusal.code).toBe('REMOTE_QUOTA_EXCEEDED');
    expect(syncFailureReason(refusal)).toBe('quota');
    expect(refusal.message).toContain('Tau: repository size limit exceeded');
    expect(refusal.message).toContain('huge.bin (5000 bytes)');
  });

  /*
   * D17: the plan's own refusal comes the same way, with the caller's sentence
   * and the largest files, and is the same kind of answer: a quota, whose one
   * action depends on who is asking, never *Sync now*.
   */
  it('should read the plan-quota refusal on the sideband as a quota answer, sentence and files intact', () => {
    const stderr = [
      'remote: Tau: storage quota exceeded — this push needs 4080 bytes more than the plan allows.',
      'remote: Tau: This push needs more room than your 1 GB storage plan has left, so it was not backed up.',
      'remote: Tau: the largest files it adds are:',
      'remote: Tau:   scan.stl (5000 bytes)',
      'remote: Tau: nothing was written.',
      'To https://api.tau.build/v1/git/p1.git',
      ' ! [remote rejected] refs/heads/main -> refs/heads/main (pre-receive hook declined)',
    ].join('\n');

    const refusal = remoteTransportError(new Error(stderr), { remote: tauRemoteName, stderr });

    expect(refusal.code).toBe('REMOTE_QUOTA_EXCEEDED');
    expect(syncFailureReason(refusal)).toBe('quota');
    expect(refusal.message).toContain('your 1 GB storage plan');
    expect(refusal.message).toContain('scan.stl (5000 bytes)');
  });

  it('should spell the quota marker the way the API prints it, and file only storage answers as storage', () => {
    expect(quotaRefusalMarker).toBe('Tau: storage quota exceeded');
    expect(isStorageRefusal('Tau: repository size limit exceeded — …')).toBe(true);
    expect(isStorageRefusal('Tau: refused refs/heads/main — it does not fast-forward')).toBe(false);
    expect(isStorageRefusal(undefined)).toBe(false);
    /* F2: the ceiling is the one storage refusal no plan clears. */
    expect(isCeilingRefusal('Tau: repository size limit exceeded — …')).toBe(true);
    expect(isCeilingRefusal(`${quotaRefusalMarker}\nTau: …`)).toBe(false);
    expect(isCeilingRefusal(undefined)).toBe(false);
  });

  /* D18: a Git remote that cannot hold large objects is not a plan problem,
   * so the class that offers *Upgrade* must not claim it. */
  it('should classify a large-object refusal on a Git remote apart from the storage plan', () => {
    const refusal = new RevisionPortError('LFS_REMOTE_UNSUPPORTED', lfsRemoteUnsupportedMessage(['huge.step']));

    expect(syncFailureReason(refusal)).toBe('largeFiles');
  });

  /* D22, L6-F8: a manifest naming a pack the store does not hold is repaired
   * only by an operator, so it is terminal on both legs — and the 503s that
   * clear on their own keep their retry. */
  it.each([
    [
      'the browser leg’s JSON envelope',
      Object.assign(new Error('HTTP Error: 500 Internal Server Error'), {
        data: {
          statusCode: 500,
          response: JSON.stringify({
            code: 'GIT_REPOSITORY_INCOMPLETE',
            error: `${incompleteRepositoryMarker}; Tau is repairing it.`,
          }),
        },
      }),
      undefined,
    ],
    [
      'the native leg’s text/plain sentence',
      new Error('git push failed'),
      [
        `remote: ${incompleteRepositoryMarker}; Tau is repairing it.`,
        "fatal: unable to access 'https://api.tau.build/v1/git/p1.git/': The requested URL returned error: 500",
      ].join('\n'),
    ],
  ])('files an incomplete repository from %s as damaged, never as unavailable', (_, thrown, stderr) => {
    const refusal = remoteTransportError(thrown, {
      remote: tauRemoteName,
      ...(stderr === undefined ? {} : { stderr }),
    });

    expect(refusal.code).toBe('REMOTE_DAMAGED');
    expect(syncFailureReason(refusal)).toBe('damaged');
    expect(refusal.message).toContain(incompleteRepositoryMarker);
  });

  /* I8, M4 review M2 (a): git that could not start is its own class, so the page never shows the host's sentence. */
  it('files an engine that could not start as engineWaiting, never as unknown or offline', () => {
    const refusal = new RevisionPortError(
      'ENGINE_UNAVAILABLE',
      'Native Git could not start; waiting before trying again.',
    );

    expect(syncFailureReason(refusal)).toBe('engineWaiting');
  });

  /* A commit the hosted remote refuses names its fix, and the person sees that sentence, not a class of Tau's. */
  it('keeps the remote’s sentence for a refused commit, fix and address included, and marks it a commit refusal', () => {
    const sentence = `${commitRefusalMarker} 0123456789ab — Tau did not record it. Commit with your Tau identity to back it up.`;
    const address = 'Tau: your Tau no-reply address is user_1@users.noreply.tau.new.';
    const refusal = remoteTransportError(new Error('git push failed'), {
      remote: tauRemoteName,
      stderr: [`remote: ${sentence}`, `remote: ${address}`, 'remote: error: hook declined'].join('\n'),
    });

    expect(refusal.code).toBe('REMOTE_REJECTED');
    expect(refusal.message).toBe(`${sentence} ${address}`);
    expect(isCommitRefusal(refusal.message)).toBe(true);
    expect(remoteRefusalSaid('pre-receive hook declined', [sentence, address])).toBe(`${sentence} ${address}`);
    /* The marker is the server's own spelling (`commitRefusalMarker` in api-git-core). */
    expect(commitRefusalMarker).toBe('Tau: refused commit');
    expect(isCommitRefusal('Tau: refused refs/heads/main — it does not fast-forward.')).toBe(false);
    expect(isCommitRefusal(undefined)).toBe(false);
  });

  /* Tier 2a (R-1): the hook's `Tau-Code:` line is a key, never part of the sentence, on either leg; with no such line nothing changes. */
  it('leaves the hook’s code line out of the refusal’s sentence on both legs', () => {
    const sentence = 'Tau: refused refs/heads/main — it does not fast-forward abc; fetch and merge first.';
    const refusal = remoteTransportError(new Error('git push failed'), {
      remote: tauRemoteName,
      stderr: [
        'remote: Tau-Code: GIT_PUSH_NOT_FAST_FORWARD',
        `remote: ${sentence}`,
        'remote: error: hook declined',
      ].join('\n'),
    });

    expect(refusal).toMatchObject({ code: 'REMOTE_REJECTED', message: sentence });
    expect(remoteRefusalSaid('pre-receive hook declined', ['Tau-Code: GIT_PUSH_NOT_FAST_FORWARD', sentence])).toBe(
      sentence,
    );
    expect(refusalCodeLineDetail('Tau-Code: GIT_PUSH_FILE_TOO_LARGE models/a.step')).toBe(
      'GIT_PUSH_FILE_TOO_LARGE models/a.step',
    );
    expect(refusalCodeLineDetail(sentence)).toBeUndefined();
    /* A storage refusal behind a code line is still filed by its marker. */
    const storage = remoteTransportError(new Error('git push failed'), {
      remote: tauRemoteName,
      stderr: ['remote: Tau-Code: GIT_PUSH_QUOTA', `remote: ${quotaRefusalMarker} — this push needs 1 byte more.`].join(
        '\n',
      ),
    });
    expect(storage).toMatchObject({
      code: 'REMOTE_QUOTA_EXCEEDED',
      message: `${quotaRefusalMarker} — this push needs 1 byte more.`,
    });
  });

  /* Tier 2a (R-2): the quota marker in front of a large-file sentence is a key. */
  it('reads a large-file sentence without the quota marker in front of it', () => {
    expect(withoutQuotaMarker(`${quotaRefusalMarker} — This push needs more room.`)).toBe('This push needs more room.');
    expect(withoutQuotaMarker(`${quotaRefusalMarker}: This push needs more room.`)).toBe('This push needs more room.');
    expect(withoutQuotaMarker('This push needs more room.')).toBe('This push needs more room.');
    expect(withoutQuotaMarker(quotaRefusalMarker)).toBe('');
  });

  it('keeps a 503 race-lost and an unmarked 500 retryable', () => {
    for (const [statusCode, code] of [
      [503, 'GIT_PUSH_RACE_LOST'],
      [500, 'INTERNAL_SERVER_ERROR'],
    ] as const) {
      const thrown = Object.assign(new Error(`HTTP Error: ${String(statusCode)}`), {
        data: { statusCode, response: JSON.stringify({ code, error: 'Try again shortly.' }) },
      });

      expect(remoteTransportError(thrown, { remote: tauRemoteName }).code).toBe('REMOTE_UNAVAILABLE');
    }
  });

  it('leaves a sideband refusal without the ceiling marker a plain rejection', () => {
    const stderr = [
      'remote: Tau: refused refs/heads/main — Tau never deletes a ref; retention is decided on the server.',
      ' ! [remote rejected] refs/heads/main -> refs/heads/main (pre-receive hook declined)',
    ].join('\n');

    const refusal = remoteTransportError(new Error(stderr), { remote: tauRemoteName, stderr });

    expect(refusal.code).toBe('REMOTE_REJECTED');
    expect(syncFailureReason(refusal)).toBe('rejected');
  });

  /* Rule 19: a browser request always sends `Origin`, so the API answers with
   * its JSON envelope, whose sentence is `error` (`HttpExceptionFilter`); only
   * git-lfs's batch body names it `message`. Reading `message` alone rendered
   * the generic class sentence for every browser refusal but the one whose
   * copy happens to coincide. */
  it('surfaces the server’s sentence from the API envelope’s `error` field', () => {
    const sentence = 'You have reached the 3-project limit of your plan.';
    const thrown = Object.assign(new Error('HTTP Error: 403 Forbidden'), {
      data: {
        statusCode: 403,
        response: JSON.stringify({
          error: sentence,
          code: 'PROJECT_LIMIT_REACHED',
          statusCode: 403,
          path: '/v1/git/p1.git/git-receive-pack',
          requestId: 'r1',
        }),
      },
    });

    const refusal = remoteTransportError(thrown, { remote: tauRemoteName });

    expect(refusal.code).toBe('REMOTE_FORBIDDEN');
    expect(refusal.message).toBe(sentence);
  });

  it('still prefers `message` where a body carries one, as git-lfs batch refusals do', () => {
    const thrown = Object.assign(new Error('HTTP Error: 413'), {
      data: {
        statusCode: 413,
        response: JSON.stringify({ code: 'GIT_QUOTA_EXCEEDED', message: 'Tau Cloud storage is full.', error: 'x' }),
      },
    });

    expect(remoteTransportError(thrown, { remote: tauRemoteName }).message).toBe('Tau Cloud storage is full.');
  });

  /* W4: the hosted remote answers `410 GIT_REPOSITORY_DELETED` for a project it
   * has tombstoned (charter NI12). Without a ladder row it fell through to
   * `REMOTE_UNAVAILABLE`, which `sync.machine` retries — so a sync loop kept
   * asking a deleted project for its refs forever. It joins 404's terminal
   * class, and the server's own sentence is what says which of the two it was. */
  it('reads a tombstoned project as terminally not found, in the server’s own words', () => {
    const sentence = 'This project has been deleted.';
    const thrown = Object.assign(new Error('HTTP Error: 410 Gone'), {
      data: {
        statusCode: 410,
        response: JSON.stringify({ error: sentence, code: 'GIT_REPOSITORY_DELETED', statusCode: 410 }),
      },
    });

    const refusal = remoteTransportError(thrown, { remote: tauRemoteName });

    expect(refusal.code).toBe('REMOTE_NOT_FOUND');
    expect(refusal.message).toBe(sentence);
    /* The point of the row: `notFound` is terminal, so nothing retries it. */
    expect(syncFailureReason(refusal)).toBe('notFound');
  });

  /* W4: `422 GIT_PUSH_NOT_COMMITTABLE` is the commit protocol refusing the refs
   * themselves — loose objects, or packs that failed the connectivity check.
   * A re-push reproduces it, so it is a rejection in the server's words rather
   * than the retryable outage `REMOTE_UNAVAILABLE` made it. */
  it('reads an uncommittable push as a rejection carrying the server’s sentence', () => {
    const sentence = 'the lease holds 3 loose objects; committing would name refs whose objects are in no pack';
    const thrown = Object.assign(new Error('HTTP Error: 422'), {
      data: {
        statusCode: 422,
        response: JSON.stringify({ error: sentence, code: 'GIT_PUSH_NOT_COMMITTABLE', statusCode: 422 }),
      },
    });

    const refusal = remoteTransportError(thrown, { remote: tauRemoteName });

    expect(refusal.code).toBe('REMOTE_REJECTED');
    expect(refusal.message).toBe(sentence);
    expect(syncFailureReason(refusal)).toBe('rejected');
  });

  /* D11: the git proxy refuses to carry a credential across a redirect and says
   * so with a typed 409. That is a moved repository, not an outage to retry. */
  it('reads the proxy’s refused credentialed redirect as a moved repository', () => {
    const body = {
      statusCode: 409,
      code: 'GIT_PROXY_REDIRECTED_CREDENTIAL',
      error: 'The repository moved; confirm its new location before sending the credential there',
      location: 'https://github.com/octo/renamed.git/info/refs',
    };
    const thrown = Object.assign(new Error('HTTP Error: 409 Conflict'), {
      data: { statusCode: 409, response: JSON.stringify(body) },
    });

    const refusal = remoteTransportError(thrown, { remote: 'origin' });

    expect(refusal.code).toBe('REMOTE_MOVED');
    expect(refusal.message).toBe(body.error);
    expect(syncFailureReason(refusal)).toBe('moved');
    /* Any other 409 is still the retryable class. */
    const other = Object.assign(new Error('HTTP Error: 409 Conflict'), {
      data: { statusCode: 409, response: JSON.stringify({ code: 'SOMETHING_ELSE' }) },
    });
    expect(remoteTransportError(other, { remote: 'origin' }).code).toBe('REMOTE_UNAVAILABLE');
  });

  it('still reads a failure with neither a status nor a server sentence as unreachable', () => {
    const stderr = "fatal: unable to access 'https://api.tau.build/v1/git/p1.git/': Could not resolve host";

    expect(remoteTransportError(new Error(stderr), { remote: tauRemoteName, stderr }).code).toBe('ENGINE_FAILED');
  });
});

describe('createGitRemoteTransport', () => {
  const apiBaseUrl = 'https://api.tau.test';
  const github = 'https://github.com';
  const credential = 'Bearer gho_third_party';
  const held =
    (value: GitRemoteCredential): (() => GitRemoteCredential) =>
    () =>
      value;

  /** Records what actually reached the network, which is the only honest witness. */
  const recordFetch = (): Array<{ url: string; headers: Headers }> => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      calls.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        headers: new Headers(init?.headers),
      });
      return new Response(new Uint8Array(), { status: 200 });
    });
    return calls;
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('never sends the proxy header to Tau’s own origin, and never proxies its URL', async () => {
    const calls = recordFetch();
    const client = createRevisionHttpClient({
      credentials: 'include',
      ...createGitRemoteTransport(held({ apiBaseUrl, origin: github, authorization: credential })),
    });
    const tauUrl = `${apiBaseUrl}/v1/git/p1.git/info/refs?service=git-upload-pack`;

    await client.request({ url: tauUrl });

    expect(calls[0]?.url).toBe(tauUrl);
    expect(calls[0]?.headers.get('x-tau-proxy-authorization')).toBeNull();
  });

  it('sends a third-party request through the proxy, with the remote’s credential and no Tau session', async () => {
    const calls = recordFetch();
    const client = createRevisionHttpClient({
      credentials: 'include',
      /* A browser host passes no `authorization` at all: the Tau session is the
       * cookie, which the browser scopes to the API origin for us. */
      ...createGitRemoteTransport(held({ apiBaseUrl, origin: github, authorization: credential })),
    });

    await client.request({ url: 'https://github.com/o/r.git/info/refs?service=git-receive-pack' });

    const [call] = calls;
    expect(call?.url).toBe(
      `${apiBaseUrl}/v1/git/proxy?url=https%3A%2F%2Fgithub.com%2Fo%2Fr.git%2Finfo%2Frefs%3Fservice%3Dgit-receive-pack`,
    );
    expect(call?.headers.get('x-tau-proxy-authorization')).toBe(credential);
    // The Tau session never travels as a header, and never to a third party.
    expect(call?.headers.get('authorization')).toBeNull();
  });

  /*
   * Review R1, the defect this attempt exists for: within one page session a
   * person connects GitHub, disconnects, and connects GitLab. A credential
   * bound to "not Tau" would be handed to gitlab.com through the proxy, which
   * forwards it as `Authorization`.
   */
  it('never offers a credential minted for one remote to the next one', async () => {
    const calls = recordFetch();
    let current: GitRemoteCredential = { apiBaseUrl, origin: github, authorization: credential };
    const client = createRevisionHttpClient({ ...createGitRemoteTransport(() => current) });

    await client.request({ url: 'https://github.com/o/r.git/info/refs' });
    expect(calls[0]?.headers.get('x-tau-proxy-authorization')).toBe(credential);

    /* Disconnect, then connect a different host. The page sends a frame for the
     * new remote; nothing about the old one survives it. */
    current = { apiBaseUrl, origin: 'https://gitlab.com' };
    await client.request({ url: 'https://gitlab.com/o/r.git/info/refs' });

    expect(calls[1]?.url).toBe(`${apiBaseUrl}/v1/git/proxy?url=https%3A%2F%2Fgitlab.com%2Fo%2Fr.git%2Finfo%2Frefs`);
    expect(calls[1]?.headers.get('x-tau-proxy-authorization')).toBeNull();

    /* Even while the GitHub credential is still the held one — a frame that has
     * not arrived yet — a different origin gets nothing. */
    current = { apiBaseUrl, origin: github, authorization: credential };
    await client.request({ url: 'https://gitlab.com/o/r.git/git-receive-pack' });

    expect(calls[2]?.headers.get('x-tau-proxy-authorization')).toBeNull();
  });

  it('reads a session that can no longer mint a credential as *Reconnect*, and only for its own remote', () => {
    const transport = createGitRemoteTransport(
      held({ apiBaseUrl, origin: github, unavailable: 'Your GitHub connection needs renewing.' }),
    );

    expect(() => transport.proxyAuthorization('https://github.com/o/r.git/git-receive-pack')).toThrow(
      'Your GitHub connection needs renewing.',
    );
    // A remote GitHub has nothing to do with is not *Reconnect GitHub* (review R1).
    expect(transport.proxyAuthorization('https://gitlab.com/o/r.git/git-receive-pack')).toBeUndefined();
    expect(transport.proxyAuthorization(`${apiBaseUrl}/v1/git/p1.git/git-receive-pack`)).toBeUndefined();
  });

  it('reaches nothing at all before the page has said which origin is Tau’s', async () => {
    recordFetch();
    const client = createRevisionHttpClient({ ...createGitRemoteTransport(() => undefined) });

    await expect(client.request({ url: 'https://github.com/o/r.git/info/refs' })).rejects.toThrow(
      'has not been told where the Tau API is',
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

/**
 * W5b: a collaborator pressing *Connect* (D27).
 *
 * `PUT /v1/projects/:id` needs `owner`, so a `write` collaborator reaching it
 * is answered `403 PROJECT_ROLE_INSUFFICIENT` — a class this ladder had no rung
 * for, which made it fall through to "Try again" on a refusal that retrying
 * cannot fix.
 */
describe('registerProjectFailureMessage', () => {
  it('tells a collaborator the owner alone backs a project up', () => {
    expect(registerProjectFailureMessage(403, 'PROJECT_ROLE_INSUFFICIENT', 'Forbidden')).toBe(
      'Only the project owner can back this project up to the cloud.',
    );
  });

  it('keeps the classes it already answered', () => {
    expect(registerProjectFailureMessage(403, 'GIT_SYNC_NOT_ENTITLED')).toBe(
      'Syncing files to the cloud is a paid plan feature.',
    );
    expect(registerProjectFailureMessage(404)).toBe('This project isn’t in the cloud for this account.');
    expect(registerProjectFailureMessage(500)).toBe('Couldn’t start backing up this project. Try again.');
  });

  it('says a 403 it does not name in the server’s own sentence, never "Try again"', () => {
    expect(registerProjectFailureMessage(403, 'SOME_NEW_REFUSAL', 'This account can’t back up right now.')).toBe(
      'This account can’t back up right now.',
    );
    expect(registerProjectFailureMessage(410, 'PROJECT_DELETED', 'This project has been deleted from the cloud.')).toBe(
      'This project has been deleted from the cloud.',
    );
    expect(registerProjectFailureMessage(403, 'FORBIDDEN', 'Forbidden resource')).toBe(
      'Couldn’t start backing up this project. Try again.',
    );
  });
});

describe('registerProjectRefusal', () => {
  it.each([
    { status: 401, code: undefined, portCode: 'REMOTE_UNAUTHORIZED', reason: 'unauthorized' },
    { status: 403, code: 'GIT_SYNC_NOT_ENTITLED', portCode: 'REMOTE_NOT_ENTITLED', reason: 'notEntitled' },
    { status: 403, code: 'PROJECT_ROLE_INSUFFICIENT', portCode: 'REMOTE_FORBIDDEN', reason: 'forbidden' },
    { status: 404, code: 'PROJECT_NOT_FOUND', portCode: 'REMOTE_NOT_FOUND', reason: 'notFound' },
    { status: 410, code: 'PROJECT_DELETED', portCode: 'REMOTE_NOT_FOUND', reason: 'notFound' },
    { status: 429, code: 'PROJECT_REGISTRATION_RATE_LIMITED', portCode: 'REMOTE_UNAVAILABLE', reason: 'unknown' },
  ] as const)('classes a $status $code as $portCode', ({ status, code, portCode, reason }) => {
    const refusal = registerProjectRefusal(status, code);

    expect(refusal).toBeInstanceOf(RevisionPortError);
    expect(refusal.code).toBe(portCode);
    expect(refusal.status).toBe(status);
    expect(refusal.message).toBe(registerProjectFailureMessage(status, code));
    expect(syncFailureReason(refusal)).toBe(reason);
  });
});

/**
 * W10.5: one publish-refusal ladder for both compositions.
 *
 * The browser worker and the Node daemon each carried their own copy, and they
 * disagreed: the worker answered 401 with *Sign in to publish this project.*
 * and had a rung for a version too large to share, while the daemon answered
 * 401 with a `TAU_AUTH_TOKEN` hint and had no 413 rung at all — so the same
 * response produced a different sentence depending on which host asked (C6).
 */
describe('publishFailureMessage', () => {
  const rows: ReadonlyArray<readonly [status: number, code: string | undefined, message: string]> = [
    [401, undefined, 'Sign in to publish this project.'],
    [401, 'ENTITLEMENT_REQUIRED', 'Sign in to publish this project.'],
    [403, 'ENTITLEMENT_REQUIRED', 'Private links need the Pro plan.'],
    [400, 'MISSING_ENTRY_PATH', 'This version does not contain the file this project opens with.'],
    [413, undefined, 'This version is larger than a shared link may be.'],
    [400, 'PAYLOAD_TOO_LARGE', 'This version is larger than a shared link may be.'],
    [500, undefined, 'Couldn’t publish this version. Try again.'],
    [429, 'SOMETHING_NEW', 'Couldn’t publish this version. Try again.'],
  ];

  it.each(rows)('answers %i/%s with one sentence for every host', (status, code, message) => {
    expect(publishFailureMessage(status, code)).toBe(message);
  });
});

/**
 * The two legs differ by their credential and by nothing else (W10.5).
 *
 * A browser worker has the document's cookie and a terminal has a bearer token;
 * both reach the same endpoint, read the same body and raise the same sentence,
 * which is what makes one function the right shape for the pair.
 */
describe('the Tau Cloud publish and register legs', () => {
  const capture = (
    status: number,
    body: unknown,
  ): Readonly<{ calls: RequestInit[]; urls: string[]; restore: () => void }> => {
    const calls: RequestInit[] = [];
    const urls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(input instanceof Request ? input.url : input.toString());
      calls.push(init ?? {});
      return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    return {
      calls,
      urls,
      restore: () => {
        globalThis.fetch = original;
      },
    };
  };

  const draft = {
    revisionId: 'r1',
    projectId: exampleProjectId('p1'),
    tag: 'v1',
  } as unknown as PublishPublicationActorInput;

  it('raises the same refusal for the same response on the cookie and the bearer leg', async () => {
    const refused = capture(413, {});
    try {
      await expect(publishOverHttp('https://api.test', { kind: 'cookie' }, draft)).rejects.toThrow(
        'This version is larger than a shared link may be.',
      );
      await expect(
        publishOverHttp('https://api.test', { kind: 'bearer', authorization: 'Bearer t' }, draft),
      ).rejects.toThrow('This version is larger than a shared link may be.');
    } finally {
      refused.restore();
    }
  });

  it('carries the document cookie on one leg and the bearer header on the other', async () => {
    const answered = capture(200, {
      id: 'pub_a00000000000000000000',
      share: { id: 'shr_1', url: 'https://tau.new/s/tau~shr_1', visibility: 'private' },
    });
    try {
      await publishOverHttp('https://api.test/', { kind: 'cookie' }, draft);
      await publishOverHttp('https://api.test', { kind: 'bearer', authorization: 'Bearer t' }, draft);

      expect(answered.urls).toEqual(['https://api.test/v1/publications', 'https://api.test/v1/publications']);
      expect(answered.calls[0]?.credentials).toBe('include');
      expect((answered.calls[0]?.headers ?? {}) as Record<string, string>).not.toHaveProperty('Authorization');
      expect(answered.calls[1]?.credentials).toBeUndefined();
      expect((answered.calls[1]?.headers ?? {}) as Record<string, string>).toHaveProperty('Authorization', 'Bearer t');
    } finally {
      answered.restore();
    }
  });

  it('sends the stable-link body and reads the link and its setting from the answer', async () => {
    const answered = capture(201, {
      id: 'pub_a00000000000000000000',
      urls: { share: 'https://tau.new/s/tau~shr_1' },
      share: { id: 'shr_1', url: 'https://tau.new/s/tau~shr_1', visibility: 'public' },
      version: { tag: 'v3' },
    });
    try {
      /* Fields the machine carries for itself never reach the API, even when a caller passes them. */
      const input: PublishPublicationActorInput & Readonly<{ note: string; isAutoNamed: boolean }> = {
        projectId: exampleProjectId('p1'),
        projectName: 'Bracket',
        tag: 'v3',
        revisionId: revisionId('r1'),
        entryPath: 'main.ts',
        description: 'A wall bracket',
        note: 'first',
        isAutoNamed: true,
      };
      const output = await publishOverHttp('https://api.test', { kind: 'cookie' }, input);

      expect(output).toStrictEqual({
        publicationId: 'pub_a00000000000000000000',
        url: 'https://tau.new/s/tau~shr_1',
        visibility: 'public',
      });
      const sentBody = answered.calls[0]?.body;
      expect(typeof sentBody).toBe('string');
      expect(JSON.parse(sentBody as string)).toStrictEqual({
        projectId: exampleProjectId('p1'),
        projectName: 'Bracket',
        tag: 'v3',
        revisionId: 'r1',
        entryPath: 'main.ts',
        description: 'A wall bracket',
      });
    } finally {
      answered.restore();
    }
  });

  it('sends the default a new link takes only when the draft names one', async () => {
    const answered = capture(201, {
      id: 'pub_a00000000000000000000',
      share: { id: 'shr_1', url: 'https://tau.new/s/tau~shr_1', visibility: 'public' },
    });
    try {
      await publishOverHttp(
        'https://api.test',
        { kind: 'cookie' },
        {
          projectId: exampleProjectId('p1'),
          projectName: 'Bracket',
          tag: 'v3',
          revisionId: revisionId('r1'),
          entryPath: 'main.ts',
          defaultVisibility: 'public',
        },
      );

      const sentBody = answered.calls[0]?.body;
      expect(typeof sentBody).toBe('string');
      expect(JSON.parse(sentBody as string)).toStrictEqual({
        projectId: exampleProjectId('p1'),
        projectName: 'Bracket',
        tag: 'v3',
        revisionId: 'r1',
        entryPath: 'main.ts',
        defaultVisibility: 'public',
      });
    } finally {
      answered.restore();
    }
  });

  it('sends the thumbnail as base64, and leaves out one the API would refuse the publish for', async () => {
    const answered = capture(201, {
      id: 'pub_a00000000000000000000',
      share: { id: 'shr_1', url: 'https://tau.new/s/tau~shr_1', visibility: 'public' },
    });
    try {
      /* Longer than one encoding part, with every byte value. */
      const picture = Uint8Array.from({ length: 70_000 }, (_, index) => index % 256);
      await publishOverHttp('https://api.test', { kind: 'cookie' }, { ...draft, thumbnail: picture });
      await publishOverHttp(
        'https://api.test',
        { kind: 'cookie' },
        { ...draft, thumbnail: new Uint8Array(1024 * 1024 + 1) },
      );

      const [sent, oversized] = answered.calls.map(
        (call) => JSON.parse(call.body as string) as { readonly thumbnail?: string },
      );
      expect(sent?.thumbnail).toBe(Buffer.from(picture).toString('base64'));
      expect(oversized).not.toHaveProperty('thumbnail');
    } finally {
      answered.restore();
    }
  });

  it('publishes without the thumbnail when it cannot be encoded', async () => {
    const answered = capture(201, {
      id: 'pub_a00000000000000000000',
      share: { id: 'shr_1', url: 'https://tau.new/s/tau~shr_1', visibility: 'public' },
    });
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const encode = vi.spyOn(String, 'fromCodePoint').mockImplementation(() => {
      throw new RangeError('Maximum call stack size exceeded');
    });
    try {
      await publishOverHttp('https://api.test', { kind: 'cookie' }, { ...draft, thumbnail: new Uint8Array(200_000) });

      expect(JSON.parse(answered.calls[0]?.body as string)).not.toHaveProperty('thumbnail');
      expect(warned).toHaveBeenCalledOnce();
    } finally {
      encode.mockRestore();
      warned.mockRestore();
      answered.restore();
    }
  });

  /* A browser worker's stack is a fraction of a page's, and that worker is where the app publishes. */
  it('encodes a full-size thumbnail within the stack of a worker', async () => {
    const worker = new Worker(
      `const { parentPort } = require('node:worker_threads');
       import(${JSON.stringify(import.meta.resolve('uint8array-extras'))}).then(({ uint8ArrayToBase64 }) =>
         parentPort.postMessage(uint8ArrayToBase64(new Uint8Array(1024 * 1024)).length));`,
      { eval: true, resourceLimits: { stackSizeMb: 0.5 } },
    );
    try {
      const [length] = (await once(worker, 'message')) as [number];
      expect(length).toBe(Math.ceil((1024 * 1024) / 3) * 4);
    } finally {
      await worker.terminate();
    }
  });

  it('refuses an answer without a cloud link', async () => {
    const answered = capture(201, { id: 'pub_a00000000000000000000', urls: { share: 'https://tau.new/s/tau~pub-1' } });
    try {
      await expect(publishOverHttp('https://api.test', { kind: 'cookie' }, draft)).rejects.toThrow(
        'Couldn’t create the link. Try again.',
      );
    } finally {
      answered.restore();
    }
  });

  it('registers a project on either leg and raises the shared register ladder', async () => {
    const refused = capture(403, { code: 'PROJECT_ROLE_INSUFFICIENT', message: 'Forbidden' });
    try {
      await expect(
        registerProjectOverHttp('https://api.test', { kind: 'cookie' }, { id: p1, name: 'Alpha' }),
      ).rejects.toThrow('Only the project owner can back this project up to the cloud.');
      await expect(
        registerProjectOverHttp(
          'https://api.test',
          { kind: 'bearer', authorization: 'Bearer t' },
          { id: p1, name: undefined },
        ),
      ).rejects.toMatchObject({
        code: 'REMOTE_FORBIDDEN',
        status: 403,
        message: 'Only the project owner can back this project up to the cloud.',
      });

      expect(refused.urls).toEqual([`https://api.test/v1/projects/${p1}`, `https://api.test/v1/projects/${p1}`]);
      expect(refused.calls[0]?.body).toBe(JSON.stringify({ name: 'Alpha' }));
      expect(refused.calls[1]?.body).toBe(JSON.stringify({}));
    } finally {
      refused.restore();
    }
  });

  /* The API's envelope names its sentence `error`: a refusal the ladder does not name is still said in it. */
  it('reads the sentence of a refusal from the API envelope’s `error` field', async () => {
    const refused = capture(403, { error: 'This account can’t back up right now.', code: 'SOME_NEW_REFUSAL' });
    try {
      await expect(
        registerProjectOverHttp('https://api.test', { kind: 'cookie' }, { id: p1, name: 'Alpha' }),
      ).rejects.toMatchObject({ code: 'REMOTE_FORBIDDEN', message: 'This account can’t back up right now.' });
    } finally {
      refused.restore();
    }
  });

  /* B4c: a GitHub-linked project says so when it registers, so the push check admits commits Tau did not record. */
  it('should send the GitHub origin with the registration of a linked project', async () => {
    const answered = capture(200, {});
    try {
      await registerProjectOverHttp(
        'https://api.test',
        { kind: 'cookie' },
        { id: p1, name: 'Alpha', origin: 'github' },
      );

      expect(answered.calls[0]?.body).toBe(JSON.stringify({ name: 'Alpha', origin: 'github' }));
    } finally {
      answered.restore();
    }
  });

  /* D18: the Sync region's figure, from the owner-scoped usage route. */
  it('should read the owner’s usage as bytes used of the allowance, on either leg', async () => {
    const answered = capture(200, { storageBytes: 300, lfsBytes: 40, storageLimitBytes: 1024 });
    try {
      expect(await readRemoteStorageOverHttp('https://api.test/', { kind: 'cookie' }, p1)).toStrictEqual({
        used: 340,
        quota: 1024,
      });
      await readRemoteStorageOverHttp('https://api.test', { kind: 'bearer', authorization: 'Bearer t' }, p1);

      expect(answered.urls).toEqual([
        `https://api.test/v1/projects/${p1}/usage`,
        `https://api.test/v1/projects/${p1}/usage`,
      ]);
      expect(answered.calls[0]?.credentials).toBe('include');
      expect((answered.calls[1]?.headers ?? {}) as Record<string, string>).toHaveProperty('Authorization', 'Bearer t');
    } finally {
      answered.restore();
    }
  });

  it('should read retained packs as their own figure, outside what is used', async () => {
    const answered = capture(200, { storageBytes: 300, lfsBytes: 40, storageLimitBytes: 1024, retainedBytes: 500 });
    try {
      expect(await readRemoteStorageOverHttp('https://api.test', { kind: 'cookie' }, p1)).toStrictEqual({
        used: 340,
        quota: 1024,
        retained: 500,
      });
    } finally {
      answered.restore();
    }
  });

  it('should draw no figure for a collaborator, a plan that cannot sync or an answer it cannot read', async () => {
    for (const [status, body] of [
      [403, { code: 'PROJECT_ROLE_INSUFFICIENT' }],
      [200, { storageBytes: 0, lfsBytes: 0, storageLimitBytes: 0 }],
      [200, { storageBytes: '1' }],
    ] as const) {
      const answered = capture(status, body);
      try {
        // oxlint-disable-next-line no-await-in-loop -- one stubbed answer at a time.
        expect(await readRemoteStorageOverHttp('https://api.test', { kind: 'cookie' }, p1)).toBeUndefined();
      } finally {
        answered.restore();
      }
    }
  });
});
