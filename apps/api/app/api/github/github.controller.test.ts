/* eslint-disable @typescript-eslint/naming-convention -- fixtures preserve environment variable names. */
import { HttpException, HttpStatus, Logger, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { mock, mockDeep } from 'vitest-mock-extended';
import { GithubController } from '#api/github/github.controller.js';
import { GithubGistController } from '#api/github/github-gist.controller.js';
import { GithubGistService } from '#api/github/github-gist.service.js';
import { GithubSigningKeysService } from '#api/github/github-signing-keys.service.js';
import { GithubService } from '#api/github/github.service.js';
import { AuthGuard, SessionResolver } from '@taucad/api-auth';
import { fakeSessionResolver, testAuthSession, testAuthUser } from '@taucad/api-auth/testing';
import type { FakeSessionLookup } from '@taucad/api-auth/testing';
import type { Environment } from '@taucad/api-core';
import { corsBaseConfiguration } from '@taucad/api-core/constants/cors';
import type { DatabaseService } from '@taucad/api-database';
import { HttpExceptionFilter } from '#filters/http-exception.filter.js';
import type { RedisService } from '@taucad/api-redis';

/** A connection id as the API mints them: a UUID. */
const connectionOne = '0b9c6f1e-2a4d-4f7b-9e8a-3c5d7e9f1a2b';

const frontend = 'https://tau.test';
const configured: Partial<Environment> = {
  GITHUB_REPOSITORY_APP_CLIENT_ID: 'client-id',
  GITHUB_REPOSITORY_APP_CLIENT_SECRET: 'client-secret',
  GITHUB_REPOSITORY_APP_CALLBACK_URL: 'https://api.tau.test/v1/github/callback',
  GITHUB_REPOSITORY_APP_SLUG: 'tau-test',
  GITHUB_REPOSITORY_CONNECTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
  GITHUB_REPOSITORY_CONNECTION_KEY_VERSION: 1,
  TAU_FRONTEND_URL: frontend,
};
const instant = new Date('2026-09-23T00:00:00.000Z');
const signedIn = {
  user: testAuthUser({
    id: 'tau-user',
    name: 'Tau',
    email: 'tau@test.invalid',
    emailVerified: true,
    createdAt: instant,
    updatedAt: instant,
    image: null,
  }),
  session: testAuthSession({
    id: 'session-1',
    userId: 'tau-user',
    token: 'test-session',
    expiresAt: new Date('2027-01-01T00:00:00.000Z'),
    createdAt: instant,
    updatedAt: instant,
    ipAddress: null,
    userAgent: null,
  }),
};

const withApp = async (
  environment: Partial<Environment>,
  run: (context: {
    app: NestFastifyApplication;
    getSession: Mock<FakeSessionLookup>;
    github: GithubService;
    gists: ReturnType<typeof mock<GithubGistService>>;
  }) => Promise<void>,
): Promise<void> => {
  const config = mock<ConfigService<Environment, true>>();
  config.get.mockImplementation((key: keyof Environment) => environment[key]);
  const redis = mockDeep<RedisService>();
  redis.client.set.mockResolvedValue('OK');
  redis.client.getdel.mockResolvedValue(null);
  const github = new GithubService(config, mockDeep<DatabaseService>(), redis);
  const gists = mock<GithubGistService>();
  const getSession = vi.fn<FakeSessionLookup>();
  getSession.mockResolvedValue(null);
  const module = await Test.createTestingModule({
    controllers: [GithubController, GithubGistController],
    providers: [
      Reflector,
      AuthGuard,
      { provide: SessionResolver, useValue: fakeSessionResolver(getSession) },
      { provide: ConfigService, useValue: config },
      { provide: GithubService, useValue: github },
      { provide: GithubSigningKeysService, useValue: mockDeep<GithubSigningKeysService>() },
      { provide: GithubGistService, useValue: gists },
    ],
  }).compile();
  const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableCors({ ...corsBaseConfiguration, origin: true });
  app.enableVersioning({ type: VersioningType.URI });
  try {
    await app.init();
    await run({ app, getSession, github, gists });
  } finally {
    await app.close();
  }
};

beforeAll(() => {
  Logger.overrideLogger(false);
});

describe('GithubController over HTTP', () => {
  it('should reach authentication (401, not a 400 body error) for bodiless token, remove and cancel requests', async () => {
    await withApp(configured, async ({ app, github }) => {
      const token = vi.spyOn(github, 'token');
      const remove = vi.spyOn(github, 'remove');
      const cancel = vi.spyOn(github, 'cancel');

      const responses = await Promise.all([
        app.inject({ method: 'POST', url: `/v1/github/connections/${connectionOne}/token` }),
        app.inject({ method: 'DELETE', url: `/v1/github/connections/${connectionOne}` }),
        app.inject({ method: 'DELETE', url: '/v1/github/connection-attempts/00000000-0000-4000-8000-000000000001' }),
      ]);

      expect(responses.map((response) => [response.statusCode, response.json<{ code: string }>().code])).toStrictEqual([
        [401, 'UNAUTHORIZED'],
        [401, 'UNAUTHORIZED'],
        [401, 'UNAUTHORIZED'],
      ]);
      expect(token).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();
    });
  });

  it('should refuse a token request without a repository and operation', async () => {
    await withApp(configured, async ({ app, getSession, github }) => {
      getSession.mockResolvedValue(signedIn);
      const token = vi
        .spyOn(github, 'token')
        .mockResolvedValue({ accessToken: 'app-token', expiresAt: instant.toISOString(), generation: 2 });

      const response = await app.inject({ method: 'POST', url: `/v1/github/connections/${connectionOne}/token` });

      expect(response.statusCode).toBe(400);
      expect(token).not.toHaveBeenCalled();
    });
  });

  it('should answer a signed-in disconnect and attempt cancel with 204 and no body', async () => {
    await withApp(configured, async ({ app, getSession, github }) => {
      getSession.mockResolvedValue(signedIn);
      const remove = vi.spyOn(github, 'remove').mockResolvedValue();
      const cancel = vi.spyOn(github, 'cancel').mockResolvedValue();
      const attemptId = '00000000-0000-4000-8000-000000000001';

      const [removed, cancelled] = await Promise.all([
        app.inject({ method: 'DELETE', url: `/v1/github/connections/${connectionOne}` }),
        app.inject({ method: 'DELETE', url: `/v1/github/connection-attempts/${attemptId}` }),
      ]);

      expect([removed.statusCode, removed.body, cancelled.statusCode, cancelled.body]).toStrictEqual([
        204,
        '',
        204,
        '',
      ]);
      expect(remove).toHaveBeenCalledWith('tau-user', connectionOne);
      expect(cancel).toHaveBeenCalledWith('tau-user', 'session-1', attemptId);
    });
  });

  it.each([
    {},
    { attemptId: 7 },
    { attemptId: '' },
    { attemptId: 'attempt-1' },
    { attemptId: `${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}` },
  ])('should refuse completion with 400 GITHUB_COMPLETION_INVALID when the body is %j', async (body) => {
    await withApp(configured, async ({ app, getSession, github }) => {
      getSession.mockResolvedValue(signedIn);
      const complete = vi.spyOn(github, 'complete');

      const response = await app.inject({ method: 'POST', url: '/v1/github/connections/complete', payload: body });

      expect([response.statusCode, response.json<{ code: string }>().code]).toStrictEqual([
        400,
        'GITHUB_COMPLETION_INVALID',
      ]);
      expect(complete).not.toHaveBeenCalled();
    });
  });

  it('should refuse to cancel a malformed attempt with 400 GITHUB_COMPLETION_INVALID', async () => {
    await withApp(configured, async ({ app, getSession, github }) => {
      getSession.mockResolvedValue(signedIn);
      const cancel = vi.spyOn(github, 'cancel');

      const response = await app.inject({ method: 'DELETE', url: '/v1/github/connection-attempts/attempt-1' });

      expect([response.statusCode, response.json<{ code: string }>().code]).toStrictEqual([
        400,
        'GITHUB_COMPLETION_INVALID',
      ]);
      expect(cancel).not.toHaveBeenCalled();
    });
  });

  it('should answer 503 GITHUB_CONNECTION_UNAVAILABLE for the configuration probe when the App is unconfigured', async () => {
    await withApp({ TAU_FRONTEND_URL: frontend }, async ({ app, getSession }) => {
      getSession.mockResolvedValue(signedIn);

      const response = await app.inject({ method: 'GET', url: '/v1/github/configuration' });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: 'GITHUB_CONNECTION_UNAVAILABLE' });
    });
  });

  it.each([
    [{ returnTo: 5 }, 'RETURN_LOCATION_INVALID'],
    [{ returnTo: ['/import'] }, 'RETURN_LOCATION_INVALID'],
    [{ returnTo: '/\\evil.example' }, 'RETURN_LOCATION_INVALID'],
    [{ returnTo: '//evil.example' }, 'RETURN_LOCATION_INVALID'],
    [{ returnTo: '/import', completionMode: 'popup' }, 'GITHUB_COMPLETION_MODE_INVALID'],
  ])('should refuse the start body %j with 400 %s', async (payload, code) => {
    await withApp(configured, async ({ app, getSession }) => {
      getSession.mockResolvedValue(signedIn);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/github/connections/start',
        headers: { origin: frontend },
        payload,
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code });
    });
  });

  it.each([['https://evil.example'], [undefined]])(
    'should refuse a start from origin %s with 400 ORIGIN_INVALID before starting an attempt',
    async (origin) => {
      await withApp(configured, async ({ app, getSession, github }) => {
        getSession.mockResolvedValue(signedIn);
        const start = vi.spyOn(github, 'start');

        const response = await app.inject({
          method: 'POST',
          url: '/v1/github/connections/start',
          headers: origin === undefined ? {} : { origin },
        });

        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({ code: 'ORIGIN_INVALID' });
        expect(start).not.toHaveBeenCalled();
      });
    },
  );

  it.each([
    { client: 'desktop', origin: undefined, completionMode: 'app', status: 201, code: undefined },
    {
      client: 'desktop',
      origin: undefined,
      completionMode: 'desktop-poll',
      status: 400,
      code: 'GITHUB_COMPLETION_MODE_INVALID',
    },
    {
      client: 'desktop',
      origin: undefined,
      completionMode: undefined,
      status: 400,
      code: 'GITHUB_COMPLETION_MODE_INVALID',
    },
    { client: 'desktop', origin: 'https://evil.example', completionMode: 'app', status: 400, code: 'ORIGIN_INVALID' },
    {
      client: 'desktop',
      origin: 'app://tau',
      completionMode: 'app',
      status: 400,
      code: 'GITHUB_COMPLETION_MODE_INVALID',
    },
    { client: 'desktop', origin: 'app://tau', completionMode: 'desktop-poll', status: 201, code: undefined },
    { client: 'web', origin: undefined, completionMode: 'app', status: 400, code: 'ORIGIN_INVALID' },
    { client: 'web', origin: frontend, completionMode: 'app', status: 400, code: 'GITHUB_COMPLETION_MODE_INVALID' },
  ] as const)(
    'should answer a $client client from origin $origin asking for completion $completionMode with $status $code',
    async ({ client, origin, completionMode, status, code }) => {
      await withApp(configured, async ({ app, getSession }) => {
        getSession.mockResolvedValue({ ...signedIn, client });

        const response = await app.inject({
          method: 'POST',
          url: '/v1/github/connections/start',
          headers: origin === undefined ? {} : { origin },
          payload: { completionMode },
        });

        expect(response.statusCode).toBe(status);
        expect(response.json<{ code?: string }>().code).toBe(code);
      });
    },
  );

  it('should hand the proof of an app completion to the service', async () => {
    await withApp(configured, async ({ app, getSession, github }) => {
      getSession.mockResolvedValue({ ...signedIn, client: 'desktop' });
      const complete = vi
        .spyOn(github, 'complete')
        .mockResolvedValue({ id: connectionOne, subject: 42, login: 'octo', generation: 1 });
      const attemptId = '00000000-0000-4000-8000-000000000001';

      await app.inject({
        method: 'POST',
        url: '/v1/github/connections/complete',
        payload: { attemptId, proof: 'the-proof' },
      });

      expect(complete).toHaveBeenCalledExactlyOnceWith('tau-user', 'session-1', attemptId, 'the-proof');
    });
  });

  it.each([
    ['desktop', 201],
    ['web', 400],
  ] as const)('should answer a %s client that sets write access without an origin with %i', async (client, status) => {
    await withApp(configured, async ({ app, getSession, github }) => {
      getSession.mockResolvedValue({ ...signedIn, client });
      vi.spyOn(github, 'setRepositoryWrite').mockResolvedValue({ writeEnabled: true });

      const response = await app.inject({
        method: 'POST',
        url: `/v1/github/connections/${connectionOne}/repositories/7/write`,
        payload: { enabled: true },
      });

      expect(response.statusCode).toBe(status);
    });
  });

  it('should start a bodiless request with the default return location', async () => {
    await withApp(configured, async ({ app, getSession }) => {
      getSession.mockResolvedValue(signedIn);

      const response = await app.inject({
        method: 'POST',
        url: '/v1/github/connections/start',
        headers: { origin: frontend },
      });

      expect(response.statusCode).toBe(201);
      const body = response.json<{ attemptId: string; authorizationUrl: string }>();
      expect(new URL(body.authorizationUrl).origin).toBe('https://github.com');
      expect(body.attemptId).toMatch(/^[0-9a-f-]{36}$/u);
    });
  });

  it.each([
    [`/v1/github/callback?error=access_denied&state=${'s'.repeat(32)}`, 'GITHUB_CONSENT_DENIED'],
    ['/v1/github/callback', 'GITHUB_CALLBACK_EXPIRED'],
    [`/v1/github/callback?state=${'s'.repeat(32)}&code=${'c'.repeat(32)}`, 'GITHUB_CALLBACK_EXPIRED'],
  ])('should redirect the signed-out callback %s to the completion page with %s', async (url, code) => {
    await withApp(configured, async ({ app }) => {
      const response = await app.inject({ method: 'GET', url });

      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe(`${frontend}/github/complete?error=${code}`);
      expect(response.body).toBe('');
    });
  });

  it('should route the repository and single-branch lookups by stable id', async () => {
    await withApp(configured, async ({ app, getSession, github }) => {
      getSession.mockResolvedValue(signedIn);
      const repository = vi.spyOn(github, 'repository').mockResolvedValue({ id: 7 });
      const branch = vi.spyOn(github, 'branch').mockResolvedValue({ name: 'feature/x', head: 'c'.repeat(40) });

      const [byId, byName, invalidId] = await Promise.all([
        app.inject({ method: 'GET', url: `/v1/github/repositories/7?connectionId=${connectionOne}` }),
        app.inject({
          method: 'GET',
          url: `/v1/github/repositories/7/branch?connectionId=${connectionOne}&name=feature%2Fx`,
        }),
        app.inject({ method: 'GET', url: `/v1/github/repositories/seven?connectionId=${connectionOne}` }),
      ]);

      expect(byId.json()).toStrictEqual({ id: 7 });
      expect(byName.json()).toStrictEqual({ name: 'feature/x', head: 'c'.repeat(40) });
      expect(repository).toHaveBeenCalledWith('tau-user', connectionOne, 7);
      expect(branch).toHaveBeenCalledWith('tau-user', connectionOne, 7, 'feature/x');
      expect(invalidId.statusCode).toBe(400);
      expect(invalidId.json()).toMatchObject({ code: 'GITHUB_ID_INVALID' });
    });
  });

  /* D61: a missing connection id reached the database as `undefined` and answered 500. */
  it.each([
    '/v1/github/installations',
    '/v1/github/repositories?installationId=7',
    '/v1/github/repositories/7/branches',
    '/v1/github/repositories/7?connectionId=',
    '/v1/github/repositories/7?connectionId=a&connectionId=b',
  ])('should refuse %s without one connection id with 400', async (url) => {
    await withApp(configured, async ({ app, getSession }) => {
      getSession.mockResolvedValue(signedIn);

      const response = await app.inject({ method: 'GET', url });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: 'GITHUB_CONNECTION_REQUIRED' });
    });
  });

  /* Every stored connection is keyed by a UUID the API minted: any other value names none (ID9d). */
  it.each([
    ['GET', '/v1/github/installations?connectionId=connection-1'],
    ['GET', '/v1/github/repositories/7?connectionId=connection-1'],
    ['GET', '/v1/github/repositories/7/tree?connectionId=connection-1&head=' + 'a'.repeat(40)],
    ['GET', '/v1/github/connections/connection-1/repositories/7/access'],
  ] as const)(
    'should answer %s %s with 401 GITHUB_CONNECTION_NOT_FOUND, as an unknown connection',
    async (method, url) => {
      await withApp(configured, async ({ app, getSession, github }) => {
        getSession.mockResolvedValue(signedIn);
        const token = vi.spyOn(github, 'token');

        const response = await app.inject({ method, url });

        expect(response.statusCode).toBe(401);
        expect(response.json()).toMatchObject({ code: 'GITHUB_CONNECTION_NOT_FOUND' });
        expect(token).not.toHaveBeenCalled();
      });
    },
  );

  /* The service refused a bad branch name or tree head before it looked the connection up; the controller keeps that
   * order for a connection value that names none (ID9d). */
  it.each([
    ['/v1/github/repositories/7/branch?connectionId=connection-1&name=..', 'GITHUB_BRANCH_INVALID'],
    ['/v1/github/repositories/7/tree?connectionId=connection-1&head=not-a-head', 'GITHUB_HEAD_INVALID'],
  ])('should refuse %s with 400 %s before the unknown connection', async (url, code) => {
    await withApp(configured, async ({ app, getSession, github }) => {
      getSession.mockResolvedValue(signedIn);
      const token = vi.spyOn(github, 'token');

      const response = await app.inject({ method: 'GET', url });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code });
      expect(token).not.toHaveBeenCalled();
    });
  });

  it('should answer a disconnect of a value that names no connection with 204, removing nothing', async () => {
    await withApp(configured, async ({ app, getSession, github }) => {
      getSession.mockResolvedValue(signedIn);
      const remove = vi.spyOn(github, 'remove').mockResolvedValue();

      const response = await app.inject({ method: 'DELETE', url: '/v1/github/connections/connection-1' });

      expect([response.statusCode, response.body]).toStrictEqual([204, '']);
      expect(remove).not.toHaveBeenCalled();
    });
  });

  it('should expose the retry estimate of a rate-limited answer to the cross-origin client', async () => {
    await withApp(configured, async ({ app, getSession, github }) => {
      getSession.mockResolvedValue(signedIn);
      vi.spyOn(github, 'installations').mockRejectedValue(
        new HttpException(
          { code: 'GITHUB_RATE_LIMITED', message: 'GitHub rate limit reached.', retryAfterSeconds: 12 },
          HttpStatus.TOO_MANY_REQUESTS,
        ),
      );

      const response = await app.inject({
        method: 'GET',
        url: `/v1/github/installations?connectionId=${connectionOne}`,
        headers: { origin: frontend },
      });

      expect(response.statusCode).toBe(429);
      expect(response.headers['retry-after']).toBe('12');
      expect(String(response.headers['access-control-expose-headers']).split(/,\s*/u)).toContain('retry-after');
    });
  });
});

describe('GitHub Gist HTTP capability boundary', () => {
  it('should require a session for every Gist endpoint', async () => {
    await withApp(configured, async ({ app, gists }) => {
      for (const [method, path] of [
        ['GET', 'capability'],
        ['POST', 'use'],
        ['POST', 'mutate'],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- each route must independently enforce authentication.
        const response = await app.inject({ method, url: `/v1/github/gists/${path}` });
        expect(response.statusCode).toBe(401);
      }
      expect(gists.capability).not.toHaveBeenCalled();
      expect(gists.setEnabled).not.toHaveBeenCalled();
      expect(gists.mutate).not.toHaveBeenCalled();
    });
  });

  it.each([undefined, 'https://untrusted.test'])('should refuse Gist mutations from origin %s', async (origin) => {
    await withApp(configured, async ({ app, getSession, gists }) => {
      getSession.mockResolvedValue(signedIn);
      const response = await app.inject({
        method: 'POST',
        url: '/v1/github/gists/mutate',
        headers: origin === undefined ? {} : { origin },
        payload: { action: 'delete', id: 'abc' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json<{ code: string }>().code).toBe('ORIGIN_INVALID');
      expect(gists.mutate).not.toHaveBeenCalled();
    });
  });

  it('should reject caller credentials and arbitrary provider paths', async () => {
    await withApp(configured, async ({ app, getSession, gists }) => {
      getSession.mockResolvedValue(signedIn);
      const response = await app.inject({
        method: 'POST',
        url: '/v1/github/gists/mutate',
        headers: { origin: frontend },
        payload: { action: 'delete', id: '../other', accessToken: 'caller-token' },
      });
      expect(response.statusCode).toBe(400);
      expect(gists.mutate).not.toHaveBeenCalled();
    });
  });

  it.each([frontend, 'app://tau'])(
    'should route a valid gesture from %s with the authenticated user and no-store',
    async (origin) => {
      await withApp(configured, async ({ app, getSession, gists }) => {
        getSession.mockResolvedValue(signedIn);
        gists.mutate.mockResolvedValue({ id: 'abc', history: [], html_url: 'https://gist.github.com/abc' });
        const response = await app.inject({
          method: 'POST',
          url: '/v1/github/gists/mutate',
          headers: { origin },
          payload: { action: 'delete', id: 'abc', revision: 'a'.repeat(40) },
        });
        expect(response.statusCode).toBe(201);
        expect(response.headers['cache-control']).toBe('no-store');
        expect(gists.mutate).toHaveBeenCalledWith('tau-user', expect.any(Headers), {
          action: 'delete',
          id: 'abc',
          revision: 'a'.repeat(40),
        });
      });
    },
  );
});
