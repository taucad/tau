/* oxlint-disable new-cap -- NestJS decorators are factories */
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Controller, Delete, Get, HttpCode, Module, Param, Post, Req, VersioningType } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyRequest } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { hostDeviceOf, SessionResolver, UseAuth, User } from '@taucad/api-auth';
import type { AuthSession, AuthUser } from '@taucad/api-auth';
import { fakeSessionResolver } from '@taucad/api-auth/testing';
import type { UserId } from '@taucad/types/user-id';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { DatabaseService } from '@taucad/api-database';
import { HttpExceptionFilter } from '#filters/http-exception.filter.js';
import type { GitRepositoryService } from '#api/git/git.service.js';
import type { RecentCallers } from '#api/git/recent-callers.js';
import { GitBasicAuthMiddleware, registerGitContentTypeParsers } from '#api/git/git-transport.js';
import { mintHostGitCredential } from '@taucad/api-hosts';
import { generateProjectId } from '@taucad/project-core/project-id';

/*
 * The third credential kind end to end through the real middleware and the
 * real `AuthGuard` (D21, I10): stub handlers stand in for the git and project
 * controllers, so what is proved is who gets past authentication, and as whom.
 */

const ownerId = 'user-owner';
const ownerSession = 'owner-session-token';
const hostDeviceId = 'agent_cloud';
const boundProject = generateProjectId();
const siblingProject = generateProjectId();
const pushCredential = mintHostGitCredential();

/** The row the database answers for the presented push credential; empty once the device is revoked. */
let deviceRows: Array<{ id: string; ownerId: string; cloudProjectId: string }> = [];
/** Set to make the credential lookup itself fail, as a database outage does. */
let databaseFailure: Error | undefined;

const whoAmI = (userId: string, request: FastifyRequest) => ({
  userId,
  viaDevice: hostDeviceOf(request.raw)?.deviceId,
});

@Controller({ path: 'git', version: '1' })
@UseAuth()
class StubGitController {
  @Get(':repo/info/refs')
  public infoRefs(@Param('repo') _repository: string, @User('id') userId: string, @Req() request: FastifyRequest) {
    return whoAmI(userId, request);
  }

  @Post(':repo/git-receive-pack')
  @HttpCode(200)
  public receivePack(@Param('repo') _repository: string, @User('id') userId: string, @Req() request: FastifyRequest) {
    return whoAmI(userId, request);
  }

  @Post(':repo/info/lfs/locks/verify')
  @HttpCode(200)
  public verifyLocks(
    @Param('repo') _repository: string,
    @User('id') userId: string,
    @Req() request: FastifyRequest<{ Body: unknown }>,
  ) {
    return { ...whoAmI(userId, request), body: request.body };
  }

  @Delete(':repo/refs')
  public removeRef(@Param('repo') _repository: string, @User('id') userId: string, @Req() request: FastifyRequest) {
    return whoAmI(userId, request);
  }
}

@Controller({ path: 'projects', version: '1' })
@UseAuth()
class StubProjectsController {
  @Get()
  public list(@User('id') userId: string) {
    return { userId };
  }
}

@Module({
  controllers: [StubGitController, StubProjectsController],
  providers: [
    {
      provide: SessionResolver,
      /* Sessions only: a push credential is nobody to better-auth. */
      useValue: fakeSessionResolver(({ headers }) =>
        headers.authorization === `Bearer ${ownerSession}`
          ? { user: mock<AuthUser>({ id: testUserId(ownerId) }), session: mock<AuthSession>() }
          : null,
      ),
    },
    {
      provide: DatabaseService,
      useValue: {
        database: {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => {
                  if (databaseFailure !== undefined) {
                    throw databaseFailure;
                  }
                  return deviceRows;
                },
              }),
            }),
          }),
        },
      },
    },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
  ],
})
class TransportTestModule implements NestModule {
  public configure(consumer: MiddlewareConsumer): void {
    consumer.apply(GitBasicAuthMiddleware).forRoutes(StubGitController);
  }
}

let app: NestFastifyApplication;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [TransportTestModule] }).compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  app.enableVersioning({ type: VersioningType.URI });
  registerGitContentTypeParsers(app.getHttpAdapter().getInstance());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  deviceRows = [{ id: hostDeviceId, ownerId, cloudProjectId: boundProject }];
  databaseFailure = undefined;
});

/** Stock git's own spelling: HTTP Basic, the credential as the password. */
const basic = (password: string): string => `Basic ${Buffer.from(`x-access-token:${password}`).toString('base64')}`;

describe('GitBasicAuthMiddleware — a cloud host push credential (D21)', () => {
  it('should admit the credential on its own project as the owner via its device', async () => {
    const advertisement = await app.inject({
      method: 'GET',
      url: `/v1/git/${boundProject}.git/info/refs?service=git-receive-pack`,
      headers: { authorization: basic(pushCredential) },
    });
    /* The bearer form is what the host's native port sends (`http.extraHeader`). */
    const push = await app.inject({
      method: 'POST',
      url: `/v1/git/${boundProject}.git/git-receive-pack`,
      headers: { authorization: `Bearer ${pushCredential}` },
    });

    expect(advertisement.statusCode).toBe(200);
    expect(advertisement.json()).toEqual({ userId: ownerId, viaDevice: hostDeviceId });
    expect(push.statusCode).toBe(200);
    expect(push.json()).toEqual({ userId: ownerId, viaDevice: hostDeviceId });
  });

  it('should answer 404 on a sibling project of the same owner', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/v1/git/${siblingProject}.git/info/refs?service=git-upload-pack`,
      headers: { authorization: basic(pushCredential) },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'PROJECT_NOT_FOUND' });
  });

  /* M2-fix review m6: git-lfs's own media type through Fastify, and the allow-list entry for a host credential. */
  it('should carry a git-lfs locks/verify request with its media type, as the owner via its device', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/v1/git/${boundProject}.git/info/lfs/locks/verify`,
      headers: { authorization: basic(pushCredential), 'content-type': 'application/vnd.git-lfs+json' },
      payload: JSON.stringify({ ref: { name: 'refs/heads/main' } }),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      userId: ownerId,
      viaDevice: hostDeviceId,
      body: { ref: { name: 'refs/heads/main' } },
    });
  });

  it('should refuse the owner-only ref removal, since the credential yields write and never owner', async () => {
    const response = await app.inject({
      method: 'DELETE',
      url: `/v1/git/${boundProject}.git/refs?name=refs/tags/v1`,
      headers: { authorization: `Bearer ${pushCredential}` },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'PROJECT_ROLE_INSUFFICIENT' });
  });

  it('should be refused by a route the git transport does not front', async () => {
    const bearer = await app.inject({
      method: 'GET',
      url: '/v1/projects',
      headers: { authorization: `Bearer ${pushCredential}` },
    });
    const apiKey = await app.inject({ method: 'GET', url: '/v1/projects', headers: { 'x-api-key': pushCredential } });

    expect(bearer.statusCode).toBe(401);
    expect(apiKey.statusCode).toBe(401);
  });

  it('should fail the next push once deprovisioning revoked the device', async () => {
    deviceRows = [];

    const response = await app.inject({
      method: 'POST',
      url: `/v1/git/${boundProject}.git/git-receive-pack`,
      headers: { authorization: `Bearer ${pushCredential}` },
    });

    expect(response.statusCode).toBe(401);
  });

  it('should answer a retryable 503 when the credential lookup fails, rather than hang', async () => {
    databaseFailure = new Error('connection terminated');

    const response = await app.inject({
      method: 'POST',
      url: `/v1/git/${boundProject}.git/git-receive-pack`,
      headers: { authorization: `Bearer ${pushCredential}` },
    });

    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBe('5');
    expect(response.json()).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });

  it('should keep the owner own session a plain push with no device', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/v1/git/${siblingProject}.git/git-receive-pack`,
      headers: { authorization: basic(ownerSession) },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ userId: ownerId });
  });
});

describe('GitBasicAuthMiddleware — reads started beside sign-in', () => {
  const caller = testUserId(ownerId);
  const started = async (method: string, url: string, recalled: UserId | undefined) => {
    const repositories = mock<GitRepositoryService>();
    const recentCallers = mock<RecentCallers>({ recall: () => recalled });
    const middleware = new GitBasicAuthMiddleware(mock<DatabaseService>(), recentCallers, repositories);
    const request = { method, url, headers: { authorization: 'Bearer s' } } as unknown as IncomingMessage;
    // oxlint-disable-next-line unicorn/prefer-event-target -- a Node response is an EventEmitter
    const response = new EventEmitter() as unknown as ServerResponse;
    const next = vi.fn();
    await middleware.use(request, response, next);
    expect(next).toHaveBeenCalledTimes(1);
    return { repositories, request, response };
  };

  it.each([
    { method: 'GET', endpoint: 'info/refs?service=git-upload-pack', mode: 'read', advertises: true },
    { method: 'GET', endpoint: 'info/refs?service=git-receive-pack', mode: 'write', advertises: true },
    { method: 'POST', endpoint: 'git-upload-pack', mode: 'read', advertises: false },
    { method: 'POST', endpoint: 'git-receive-pack', mode: 'write', advertises: false },
  ])(
    'starts $method $endpoint as the recent caller, and ends it with the response',
    async ({ method, endpoint, mode, advertises }) => {
      const { repositories, request, response } = await started(
        method,
        `/v1/git/${boundProject}.git/${endpoint}`,
        caller,
      );

      expect(repositories.startRequest).toHaveBeenCalledExactlyOnceWith(
        request,
        { projectId: boundProject, userId: caller, mode },
        advertises,
      );
      response.emit('close');
      expect(repositories.abandonRequest).toHaveBeenCalledExactlyOnceWith(request);
    },
  );

  it.each([
    { name: 'a caller nobody remembers', method: 'POST', endpoint: 'git-receive-pack', recalled: undefined },
    { name: 'the audited removal', method: 'DELETE', endpoint: 'refs', recalled: caller },
    { name: 'an LFS batch', method: 'POST', endpoint: 'info/lfs/objects/batch', recalled: caller },
    { name: 'an unnamed service', method: 'GET', endpoint: 'info/refs', recalled: caller },
  ])('starts nothing for $name', async ({ method, endpoint, recalled }) => {
    const { repositories } = await started(method, `/v1/git/${boundProject}.git/${endpoint}`, recalled);

    expect(repositories.startRequest).not.toHaveBeenCalled();
  });
});
