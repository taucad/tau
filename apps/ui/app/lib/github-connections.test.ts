import { githubConnectionIdSchema, githubAttemptIdSchema } from '@taucad/types/github-connection-id';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GithubRequestError,
  githubConnectReturn,
  githubConnections,
  githubErrorMessage,
  githubSetupReturn,
  safeReturnPath,
} from '#lib/github-connections.js';

const connectionOne = githubConnectionIdSchema.parse('00000000-0000-4000-8000-00000000000c');

const token = { accessToken: 'test-access', expiresAt: '2026-09-23T12:00:00.000Z', generation: 1 };
const repository = {
  id: 30,
  name: 'part',
  fullName: 'octo/part',
  owner: { id: 10, login: 'octo', avatarUrl: null, type: 'User' },
  visibility: 'private',
  access: 'write',
  archived: false,
  disabled: false,
  description: null,
  defaultBranch: 'main',
  htmlUrl: 'https://github.com/octo/part',
  cloneUrl: 'https://github.com/octo/part.git',
};

const headersOf = (fetch: ReturnType<typeof vi.fn>): Headers => {
  const init = fetch.mock.lastCall?.[1] as RequestInit | undefined;
  return new Headers(init?.headers);
};

describe('githubConnections', () => {
  let fetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should name the repository and operation on token requests and omit content-type on deletes', async () => {
    fetch.mockResolvedValueOnce(Response.json(token));
    await githubConnections.token(connectionOne, { repositoryId: 30, operation: 'read' });
    expect(fetch.mock.lastCall?.[1]).toMatchObject({
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({ repositoryId: 30, operation: 'read' }),
    });
    expect(headersOf(fetch).get('content-type')).toBe('application/json');

    /* The API answers both deletes 204 with no body. */
    fetch.mockResolvedValueOnce(new Response(undefined, { status: 204 }));
    await expect(githubConnections.remove(connectionOne)).resolves.toBeUndefined();
    expect(fetch.mock.lastCall?.[1]).toMatchObject({ method: 'DELETE' });
    expect(headersOf(fetch).has('content-type')).toBe(false);

    fetch.mockResolvedValueOnce(new Response(undefined, { status: 204 }));
    await expect(
      githubConnections.cancel(githubAttemptIdSchema.parse('5c9b4a3e-3f5e-4a8e-9a55-7f7ad8f0a3a1')),
    ).resolves.toBeUndefined();
    expect(fetch.mock.lastCall?.[1]).toMatchObject({ method: 'DELETE' });
    expect(headersOf(fetch).has('content-type')).toBe(false);
  });

  it('should send a JSON content-type when a body is sent', async () => {
    fetch.mockResolvedValueOnce(
      Response.json({
        attemptId: '5c9b4a3e-3f5e-4a8e-9a55-7f7ad8f0a3a1',
        authorizationUrl: 'https://github.com/login',
      }),
    );
    await githubConnections.start('/import');
    expect(headersOf(fetch).get('content-type')).toBe('application/json');
  });

  it('should read one repository and one branch by exact name', async () => {
    fetch.mockResolvedValueOnce(Response.json(repository));
    await expect(githubConnections.repository(connectionOne, 30)).resolves.toEqual(repository);
    expect(String(fetch.mock.lastCall?.[0])).toMatch(
      /\/v1\/github\/repositories\/30\?connectionId=00000000-0000-4000-8000-00000000000c$/u,
    );

    const branch = { name: 'feature/deep', head: 'a'.repeat(40) };
    fetch.mockResolvedValueOnce(Response.json(branch));
    await expect(githubConnections.branch(connectionOne, 30, 'feature/deep')).resolves.toEqual(branch);
    expect(String(fetch.mock.lastCall?.[0])).toMatch(
      /\/v1\/github\/repositories\/30\/branch\?connectionId=00000000-0000-4000-8000-00000000000c&name=feature%2Fdeep$/u,
    );
  });

  it('should throw a typed error whose message is a sentence, never the raw code', async () => {
    fetch.mockResolvedValueOnce(Response.json({ code: 'GITHUB_CONNECTION_UNAVAILABLE' }, { status: 503 }));
    const error: unknown = await githubConnections.configuration().catch((error: unknown) => error);

    expect(error).toBeInstanceOf(GithubRequestError);
    expect(error).toMatchObject({ status: 503, code: 'GITHUB_CONNECTION_UNAVAILABLE' });
    expect(githubErrorMessage(error)).toBe("GitHub connection isn't set up on this deployment.");
    expect(githubErrorMessage(error)).not.toContain('GITHUB_');
  });
});

describe('a removed GitHub account (R23)', () => {
  let fetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("should say what reconnecting does where a project's backup credential is minted", async () => {
    fetch.mockResolvedValueOnce(Response.json({ code: 'GITHUB_CONNECTION_NOT_FOUND' }, { status: 401 }));
    const error: unknown = await githubConnections
      .token(connectionOne, { repositoryId: 30, operation: 'read' })
      .catch((error: unknown) => error);

    expect(error).toMatchObject({ status: 401, code: 'GITHUB_CONNECTION_NOT_FOUND' });
    expect(githubErrorMessage(error)).toBe('Reconnect GitHub to back up this project.');
  });

  it('should send a linked import to the account list, not to the backup', async () => {
    fetch.mockResolvedValueOnce(Response.json({ code: 'GITHUB_CONNECTION_NOT_FOUND' }, { status: 401 }));
    const error: unknown = await githubConnections
      .token(connectionOne, { repositoryId: 30, operation: 'read', purpose: 'import' })
      .catch((error: unknown) => error);

    expect(error).toMatchObject({ status: 401, code: 'GITHUB_CONNECTION_NOT_FOUND' });
    expect(githubErrorMessage(error)).toBe(
      'This GitHub account is no longer connected. Refresh and choose another account.',
    );
  });

  it('should send the repository picker to its own account list', async () => {
    fetch.mockResolvedValueOnce(Response.json({ code: 'GITHUB_CONNECTION_NOT_FOUND' }, { status: 401 }));
    const error: unknown = await githubConnections.installations(connectionOne).catch((error: unknown) => error);

    expect(githubErrorMessage(error)).toBe(
      'This GitHub account is no longer connected. Refresh and choose another account.',
    );
  });
});

describe('return paths remembered across GitHub', () => {
  let fetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    globalThis.sessionStorage.clear();
  });

  it('should forget the setup return once it is taken (R10)', () => {
    githubSetupReturn.remember('/w/home/part');

    expect(githubSetupReturn.take()).toBe('/w/home/part');
    expect(githubSetupReturn.take()).toBeUndefined();
  });

  it('should remember where a browser connection returns, for a fresh attempt (R24)', async () => {
    const started = { attemptId: '5c9b4a3e-3f5e-4a8e-9a55-7f7ad8f0a3a1', authorizationUrl: 'https://github.com/login' };
    fetch.mockResolvedValueOnce(Response.json(started));
    await githubConnections.start('/w/home/part');

    expect(githubConnectReturn.read()).toBe('/w/home/part');

    /* The desktop app polls for its own attempt; this tab never returns from it. */
    fetch.mockResolvedValueOnce(Response.json(started));
    await githubConnections.start('/w/home/other', 'desktop-poll');

    expect(githubConnectReturn.read()).toBe('/w/home/part');
  });
});

describe('githubErrorMessage', () => {
  it('should fall back by status for an unknown code', () => {
    expect(githubErrorMessage(new GithubRequestError(429, 'SOMETHING_NEW'))).toMatch(/rate limit/u);
    expect(githubErrorMessage(new GithubRequestError(502, undefined))).toMatch(/unavailable right now/u);
  });

  it('should map a coded error from another layer and hide unknown messages', () => {
    expect(githubErrorMessage(Object.assign(new Error('raw'), { code: 'GIT_PROXY_UPSTREAM_FAILED' }))).toBe(
      "Tau couldn't reach the Git host. Try again shortly.",
    );
    expect(githubErrorMessage(new TypeError('Failed to fetch'))).toMatch(/Couldn’t reach Tau/u);
    expect(githubErrorMessage(new Error('Not Found - https://docs.github.com'))).toBe(
      'The GitHub request failed. Try again.',
    );
  });
});

describe('githubErrorMessage prototype keys (R-U7)', () => {
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('should fall back for the code %s', (code) => {
    expect(githubErrorMessage({ code })).toBe('The GitHub request failed. Try again.');
    expect(new GithubRequestError(400, code).message).toBe('The GitHub request failed. Try again.');
  });
});

describe('safeReturnPath (R-U1)', () => {
  it.each([
    ['/import', '/import'],
    ['/w/home/p?tab=sync#remote', '/w/home/p?tab=sync#remote'],
    ['/a/../import', '/import'],
  ])('should keep the same-origin path %s', (value, expected) => {
    expect(safeReturnPath(value)).toBe(expected);
  });

  it.each([
    ['a tab', '/\t/evil.com'],
    ['a line feed', '/\n/evil.com'],
    ['a carriage return', '/\r/evil.com'],
    ['a protocol-relative URL', '//evil.com'],
    ['a backslash host', String.raw`/\evil.com`],
    ['a path that resolves to a protocol-relative URL', '/..//evil.com'],
    ['an absolute URL', 'https://evil.com/'],
    ['a relative path', 'import'],
    ['nothing', undefined],
  ])('should refuse %s', (_label, value) => {
    expect(safeReturnPath(value)).toBeUndefined();
  });
});
