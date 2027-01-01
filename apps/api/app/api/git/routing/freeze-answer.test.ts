import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { buffer } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { VersioningType } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { AuthGuard } from '@taucad/api-auth';
import type { DatabaseService } from '@taucad/api-database';
import { stubbedTogether } from '@taucad/api-database/testing/together';
import { project, projectDeletion } from '@taucad/api-database/schema';
import { HttpExceptionFilter } from '#filters/http-exception.filter.js';
import { ShutdownService } from '@taucad/api-lifecycle/shutdown';
import type { MetricsService } from '@taucad/api-observability/metrics';
import type { ProjectAccessService } from '@taucad/api-projects/collaboration/project-access.service';
import type { DurableEventsService } from '#api/durable-events/durable-events.service.js';
import type { CommercialEntitlementsService } from '@taucad/api-projects/entitlements/commercial-entitlements';
import { GitController } from '#api/git/git.controller.js';
import { GitLfsService } from '#api/git/git-lfs.service.js';
import { GitRepositoryService } from '#api/git/git.service.js';
import type { GitAccess } from '#api/git/git.service.js';
import { registerGitContentTypeParsers } from '#api/git/git-transport.js';
import { MemoryInFlightRegistry } from '@taucad/api-git-core/routing/in-flight';
import { RepositoryRouteGuard } from '@taucad/api-git-core/routing/route-guard';
import { defaultRoute } from '@taucad/api-git-core/routing/route';
import type { RepositoryRoute } from '@taucad/api-git-core/routing/route';
import { commitLease } from '@taucad/api-git-core/store/commit';
import { commitFence } from '@taucad/api-git-core/store/fence';
import { hydrateLease } from '@taucad/api-git-core/store/lease';
import { repositoryLocator } from '@taucad/api-git-core/store/locator';
import { decodeManifest } from '@taucad/api-git-core/store/manifest';
import type { RepositoryStore } from '@taucad/api-git-core/store/port';
import { StorageGitService } from '@taucad/api-git-core/worker/storage-git.service';
import { loopbackExecutor, loopbackReceiptChannel } from '@taucad/api-git-core/testing/loopback-executor';
import { PublicationRateLimiterService } from '@taucad/api-redis';
import type { ObjectStorageService } from '@taucad/api-object-storage';
import { createMemoryRepositoryStore } from '@taucad/api-git-core/testing/publication-lease.fixture';
import { examplePrefixedId, exampleId } from '@taucad/ids/testing';
import { idPrefix } from '@taucad/ids';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { repositoryIdOfProject } from '@taucad/api-git-core/project-repository-id';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { gitCallerIdSchema, storageMigrationIdSchema } from '@taucad/api-git-core/git-ids';

const projectIdOf = (seed: string) => projectIdSchema.parse(examplePrefixedId(idPrefix.project, seed));

const ownerId = testUserId('user_dw2');
const projectId = projectIdOf('dw2');

/* eslint-disable @typescript-eslint/naming-convention -- process environment names */
const gitEnvironment = {
  PATH: process.env['PATH'] ?? '/usr/bin:/bin',
  HOME: '/nonexistent',
  LANG: 'C',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  TAU_GIT_PUSH_ADMITTED: '1',
} as unknown as NodeJS.ProcessEnv;
/* eslint-enable @typescript-eslint/naming-convention -- end of the process environment map */

const access: GitAccess = {
  projectId,
  ownerId,
  role: 'owner',
  callerId: exampleId(gitCallerIdSchema, ownerId),
  remainingBytes: 10 * 1024 ** 3,
  storageLimitBytes: 10 * 1024 ** 3,
};

const roomyBudget = {
  consumeWindowBudget: async () => ({
    allowed: true,
    count: 1,
    retryAfterSeconds: 1,
  }),
} as unknown as PublicationRateLimiterService;

/**
 * The three reads the request path makes before a commit: the deletion check,
 * the storage account and the derived generation, which is always caught up
 * here so no derivation runs.
 */
const databaseStub = (): DatabaseService => {
  /* oxlint-disable typescript/promise-function-async -- a Drizzle builder is awaitable and chainable */
  const select = (): unknown => ({
    from: (table: unknown) => ({
      where: () =>
        Object.assign(Promise.resolve([]), {
          limit: async (): Promise<unknown[]> =>
            table === projectDeletion
              ? []
              : table === project
                ? [{ storageAccountId: null }]
                : [{ generation: 1000, derivedGeneration: 1000 }],
        }),
    }),
  });
  /* oxlint-enable typescript/promise-function-async -- end of the builder stub */
  const database = {
    select,
    transaction: async (run: (transaction: unknown) => Promise<unknown>): Promise<unknown> =>
      run({ execute: async (): Promise<void> => undefined, select }),
  };
  return { database, together: stubbedTogether(database) } as unknown as DatabaseService;
};

const recordingMetrics = (): {
  metrics: MetricsService;
  admissions: ReturnType<typeof vi.fn>;
} => {
  const admissions = vi.fn();
  const instrument = (): Record<string, ReturnType<typeof vi.fn>> => ({
    add: vi.fn(),
    record: vi.fn(),
    addCallback: vi.fn(),
  });
  const metrics = new Proxy({} as Record<string | symbol, unknown>, {
    get: (target, name) => {
      if (name === 'gitAdmissions') {
        return { add: admissions };
      }
      target[name] ??= instrument();
      return target[name];
    },
  }) as unknown as MetricsService;
  return { metrics, admissions };
};

/** A guard over a route this suite sets, with the cache in the way exactly as deployed. */
const guardOver = (
  route: () => RepositoryRoute,
  options: {
    holdMilliseconds?: number;
    authoritative?: () => RepositoryRoute;
  } = {},
): RepositoryRouteGuard =>
  new RepositoryRouteGuard({
    routes: {
      lookup: async () => route(),
      lookupAuthoritative: async () => (options.authoritative ?? route)(),
      lookupIn: async () => (options.authoritative ?? route)(),
      knownFrozen: () => false,
    },
    registry: new MemoryInFlightRegistry(),
    ...(options.holdMilliseconds === undefined ? {} : { options: { holdMilliseconds: options.holdMilliseconds } }),
  });

const createService = (
  store: RepositoryStore,
  routes: RepositoryRouteGuard,
  metrics: MetricsService = recordingMetrics().metrics,
): GitRepositoryService => {
  /* DC1: the API forwards every RPC to an in-process tau-storage service. */
  const worker = new StorageGitService({ store, receipts: loopbackReceiptChannel(), metrics });
  /* DA3: a 1 TiB stand-in disk, so a push's quarantine reservation never meets the runner's free space. */
  worker.leaseReservationFloorBytes = 1024;
  worker.readLeaseDiskFreeBytes = async () => 1024 ** 4;
  return new GitRepositoryService(
    databaseStub(),
    {
      getEntitlements: async () => ({ tier: 'pro', canSyncFiles: true }),
    } as unknown as CommercialEntitlementsService,
    mock<ObjectStorageService>({
      account: { id: 'tau-default' },
    } as unknown as ObjectStorageService),
    {
      authorize: async () => ({ projectId, ownerId, role: 'owner' }),
    } as unknown as ProjectAccessService,
    store,
    roomyBudget,
    mock<DurableEventsService>(),
    new ShutdownService(),
    metrics,
    routes,
    loopbackExecutor(worker),
  );
};

const frozen: RepositoryRoute = {
  store: 'r2',
  frozenAt: new Date(),
  frozenUntil: new Date(Date.now() + 10 * 60_000),
  migrationId: exampleId(storageMigrationIdSchema, 'mig_dw2'),
};

const scratch: string[] = [];
const store = createMemoryRepositoryStore();
const locator = repositoryLocator({ ownerId, projectId: repositoryIdOfProject(projectId) });

beforeAll(async () => {
  const client = mkdtempSync(path.join(tmpdir(), 'tau-dw2-client-'));
  scratch.push(client);
  const run = (...args: readonly string[]): void => {
    execFileSync('git', ['-c', 'user.name=DW2', '-c', 'user.email=dw2@tau.test', ...args], {
      cwd: client,
      env: gitEnvironment,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  };
  run('init', '--quiet', '--initial-branch=main', '.');
  writeFileSync(path.join(client, 'main.scad'), 'cube(10);\n');
  run('add', '.');
  run('commit', '--quiet', '-m', 'first revision');
  for (const line of ['a', 'b', 'c']) {
    run('branch', `conflicts/main/device-${line}`);
  }
  const lease = await hydrateLease({ store, locator });
  try {
    run(
      'push',
      lease.directory,
      'main',
      'refs/heads/conflicts/main/device-a',
      'refs/heads/conflicts/main/device-b',
      'refs/heads/conflicts/main/device-c',
    );
    await commitLease({ store, lease, committedBy: ownerId });
  } finally {
    await lease.dispose();
  }
}, 60_000);

afterAll(() => {
  for (const directory of scratch) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('the freeze answer over HTTP (DW2)', () => {
  it('holds a fetch and a push to a frozen repository for about 5 s, then answers 429 with Retry-After: 1', async () => {
    const service = createService(
      store,
      guardOver(() => frozen),
    );
    vi.spyOn(service, 'authorizeRequest').mockResolvedValue(access);
    const moduleRef = await Test.createTestingModule({
      controllers: [GitController],
      providers: [
        { provide: GitRepositoryService, useValue: service },
        { provide: GitLfsService, useValue: {} },
        { provide: PublicationRateLimiterService, useValue: roomyBudget },
        {
          provide: ConfigService,
          useValue: { get: () => 'https://api.tau.test' },
        },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext): boolean => {
          context.switchToHttp().getRequest<{ user?: unknown }>().user = {
            id: ownerId,
          };
          return true;
        },
      })
      .compile();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.enableVersioning({ type: VersioningType.URI });
    registerGitContentTypeParsers(app.getHttpAdapter().getInstance());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    try {
      const startedAt = performance.now();
      const [fetch, push] = await Promise.all([
        app.inject({
          method: 'GET',
          url: `/v1/git/${projectId}.git/info/refs?service=git-upload-pack`,
        }),
        app.inject({
          method: 'POST',
          url: `/v1/git/${projectId}.git/git-receive-pack`,
          headers: { 'content-type': 'application/x-git-receive-pack-request' },
          payload: Buffer.from('0000'),
        }),
      ]);
      const elapsed = performance.now() - startedAt;

      for (const answer of [fetch, push]) {
        expect(answer.statusCode).toBe(429);
        expect(answer.headers['retry-after']).toBe('1');
        /* Stock git prints a text/plain body (N6), so the sentence reaches a CLI user. */
        expect(answer.headers['content-type']).toMatch(/^text\/plain/u);
        expect(answer.body).toMatch(/being moved/u);
      }
      expect(elapsed).toBeGreaterThanOrEqual(4900);
      expect(elapsed).toBeLessThan(7000);
    } finally {
      await app.close();
    }
  }, 30_000);
});

describe('the manifest-served advertisement under the route guard (DB1, DW2)', () => {
  it('holds a frozen repository before its manifest is read, then answers the freeze 429', async () => {
    const watched = createMemoryRepositoryStore();
    const reads = vi.spyOn(watched, 'readManifest');
    const service = createService(
      watched,
      guardOver(() => frozen, { holdMilliseconds: 200 }),
    );

    for (const service_ of ['git-upload-pack', 'git-receive-pack'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each service is held in turn
      await expect(service.advertiseRefs(access, service_)).rejects.toMatchObject({
        status: 429,
        response: { code: 'GIT_REPOSITORY_FROZEN', retryAfterSeconds: 1 },
      });
    }
    expect(reads).not.toHaveBeenCalled();
  });

  it('counts a served advertisement in flight until it answers, so a drain waits for it', async () => {
    const watched = createMemoryRepositoryStore();
    const registry = new MemoryInFlightRegistry();
    const { promise: gate, resolve: open } = Promise.withResolvers<undefined>();
    const { promise: reading, resolve: started } = Promise.withResolvers<undefined>();
    const read = watched.readManifest.bind(watched);
    vi.spyOn(watched, 'readManifest').mockImplementation(async (...args) => {
      started(undefined);
      await gate;
      return read(...args);
    });
    const service = createService(
      watched,
      new RepositoryRouteGuard({
        routes: {
          lookup: async () => defaultRoute,
          lookupAuthoritative: async () => defaultRoute,
          lookupIn: async () => defaultRoute,
          knownFrozen: () => false,
        },
        registry,
      }),
    );

    const advertised = service.advertiseRefs(access, 'git-upload-pack');
    await reading;
    expect(await registry.countRegisteredBefore({ projectId }, new Date(Date.now() + 1000))).toBe(1);
    open(undefined);
    await advertised;
    expect(registry.size).toBe(0);
  });
});

describe('the route guard inside the git service (DW1, DW2)', () => {
  it('holds before a lease is admitted, so a frozen repository costs no disk slot or hydrate', async () => {
    const { metrics, admissions } = recordingMetrics();
    const service = createService(
      store,
      guardOver(() => frozen, { holdMilliseconds: 200 }),
      metrics,
    );

    await expect(service.advertiseRefs(access, 'git-upload-pack')).rejects.toMatchObject({
      status: 429,
      response: { code: 'GIT_REPOSITORY_FROZEN', retryAfterSeconds: 1 },
    });
    expect(admissions).not.toHaveBeenCalled();
  });

  it('serves a repository with no route exactly as before', async () => {
    const service = createService(
      store,
      guardOver(() => defaultRoute),
    );
    const advertisement = Buffer.from(await service.advertiseRefs(access, 'git-upload-pack')).toString('latin1');
    expect(advertisement).toContain('refs/heads/main');
  }, 60_000);

  it('refuses a commit on a fenced manifest while the route is frozen, though this Machine’s cache is stale', async () => {
    const fenced = createMemoryRepositoryStore();
    const fencedLocator = repositoryLocator({ ownerId, projectId: repositoryIdOfProject(projectId) });
    /* Copy the seeded repository, then fence it: the migrator's step 3. */
    const read = await store.readManifest(locator);
    for await (const object of store.listObjects(locator, '')) {
      const bytes = new Uint8Array(await buffer(await store.getObject(locator, object.key)));
      await fenced.putObject(fencedLocator, object.key, bytes, {
        contentLength: bytes.byteLength,
        sha256: '',
      });
    }
    await fenced.commitManifest(fencedLocator, read!.manifest, 'absent');
    const fence = await commitFence({ store: fenced, locator: fencedLocator });

    /* The cache says unfrozen (stale); Postgres says frozen. */
    const service = createService(
      fenced,
      guardOver(() => defaultRoute, { authoritative: () => frozen }),
    );
    await expect(
      service.removeRef({
        access,
        ref: 'refs/heads/conflicts/main/device-a',
        committedBy: ownerId,
      }),
    ).rejects.toMatchObject({
      status: 429,
      response: { code: 'GIT_REPOSITORY_FROZEN' },
    });

    const after = await fenced.readManifest(fencedLocator);
    expect(decodeManifest(after!.manifest).generation).toBe(fence.manifest.generation);
  }, 60_000);

  it('answers a race lost while the repository is frozen with the freeze answer, not a 503', async () => {
    const losing: RepositoryStore = {
      ...store,
      commitManifest: async () => 'lost',
    };
    const service = createService(
      losing,
      guardOver(() => defaultRoute, { authoritative: () => frozen }),
    );

    await expect(
      service.removeRef({
        access,
        ref: 'refs/heads/conflicts/main/device-b',
        committedBy: ownerId,
      }),
    ).rejects.toMatchObject({
      status: 429,
      response: { code: 'GIT_REPOSITORY_FROZEN', retryAfterSeconds: 1 },
    });
  }, 60_000);

  it('still answers a race lost to another push as the retryable 503 it was', async () => {
    const losing: RepositoryStore = {
      ...store,
      commitManifest: async () => 'lost',
    };
    const service = createService(
      losing,
      guardOver(() => defaultRoute),
    );

    await expect(
      service.removeRef({
        access,
        ref: 'refs/heads/conflicts/main/device-c',
        committedBy: ownerId,
      }),
    ).rejects.toMatchObject({
      status: 503,
      response: { code: 'GIT_PUSH_RACE_LOST' },
    });
  }, 60_000);
});
