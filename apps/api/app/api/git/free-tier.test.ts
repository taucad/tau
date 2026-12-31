import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { FastifyReply } from 'fastify';
import { entitlementsFromTier, storageLimitBytesByTier } from '@taucad/billing';
import type { DatabaseService } from '@taucad/api-database';
import { stubbedTogether } from '@taucad/api-database/testing/together';
import { project, projectDeletion } from '@taucad/api-database/schema';
import type { ObjectStorageService } from '@taucad/api-object-storage';
import { ProjectAccessService } from '@taucad/api-projects/collaboration/project-access.service';
import type { ProjectRole } from '@taucad/api-projects/collaboration/project-access.service';
import type { DurableEventsService } from '#api/durable-events/durable-events.service.js';
import type {
  CommercialEntitlements,
  CommercialEntitlementsService,
} from '@taucad/api-projects/entitlements/commercial-entitlements';
import { GitLfsService } from '#api/git/git-lfs.service.js';
import { GitRepositoryService } from '#api/git/git.service.js';
import type { RepositoryStore } from '@taucad/api-git-core/store/port';
import { UsageController } from '#api/git/usage.controller.js';
import type { PublicationRateLimiterService } from '@taucad/api-redis';
import { examplePrefixedId, exampleId } from '@taucad/ids/testing';
import { idPrefix } from '@taucad/ids';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { userIdSchema } from '@taucad/types/user-id';

const projectIdOf = (seed: string) => projectIdSchema.parse(examplePrefixedId(idPrefix.project, seed));

/**
 * Charter W8 (D16–D18): the free tier backs up to a 1 GiB account allowance,
 * and every refusal and meter quotes that one figure. Each row starts from the
 * entitlement the billing projection would answer, so the plan is part of what
 * is tested rather than stubbed around.
 */

const gib = 1024 ** 3;
const projectId = projectIdOf('w8');
const ownerId = testUserId('user_owner');

/**
 * One Hosted Remote whose owner is on `tier` with `usedBytes` stored, seen by
 * a caller with `role`.
 */
const hostedRemote = ({
  entitlements,
  role = 'owner',
  usedBytes = 0,
}: {
  entitlements: CommercialEntitlements;
  role?: ProjectRole;
  usedBytes?: number;
}) => {
  const access = mock<ProjectAccessService>({
    authorize: vi.fn(async () => ({ projectId, ownerId, role })),
    readAccess: vi.fn(async () => ({ projectId, ownerId, role })),
    decide: ProjectAccessService.prototype.decide,
  });
  // An active reservation on the default account; keep the real lifecycle checks in the quota path.
  const database = {
    select: () => ({
      from: (table: unknown) => ({
        leftJoin: () => ({ where: () => ({ limit: async () => [{ storageAccountId: null }] }) }),
        where: () => ({
          limit: async () => {
            if (table === projectDeletion) {
              return [];
            }
            if (table === project) {
              return [{ storageAccountId: null }];
            }
            throw new Error('Unexpected free-tier fixture query');
          },
        }),
      }),
    }),
  } as unknown as DatabaseService['database'];
  const repositories = new GitRepositoryService(
    Object.assign(mock<DatabaseService>(), { database, together: stubbedTogether(database) }),
    mock<CommercialEntitlementsService>({
      getEntitlements: vi.fn(async () => entitlements),
      getProjectOwnerEntitlements: vi.fn(async () => entitlements),
    }),
    mock<ObjectStorageService>(),
    access,
    mock<RepositoryStore>(),
    mock<PublicationRateLimiterService>(),
    mock<DurableEventsService>(),
  );
  vi.spyOn(repositories, 'readOwnerUsage').mockResolvedValue({
    storageBytes: usedBytes,
    lfsBytes: 0,
    retainedBytes: 0,
  });
  return { access, repositories };
};

/** An Enterprise plan whose override turns sync off: the one plan that cannot sync. */
const syncOff = (): CommercialEntitlements => ({ ...entitlementsFromTier('enterprise'), canSyncFiles: false });

/**
 * An LFS upload batch the reservation refuses: `files` did not fit into what
 * the owner's plan had left.
 */
const refusedBatch = async (
  repositories: GitRepositoryService,
  userId: string,
  files: ReadonlyArray<{ oid: string; size: number }>,
) => {
  const access = await repositories.authorize({ projectId, userId: exampleId(userIdSchema, userId), mode: 'write' });
  vi.spyOn(repositories, 'reserveLfsObjects').mockResolvedValue({
    status: 'quota',
    shortfallBytes: files.reduce((total, file) => total + file.size, 0) - access.remainingBytes,
    remainingBytes: access.remainingBytes,
    files,
  });
  const lfs = new GitLfsService(mock<ObjectStorageService>(), repositories, mock<DatabaseService>());
  return lfs.batch({
    access,
    operation: 'upload',
    objects: files,
    authorization: 'Bearer token',
    endpoint: 'https://api.test/v1/git/proj_w8.git/info/lfs/objects',
  });
};

const oid = (fill: string): string => fill.repeat(64);

describe('free tier on the Hosted Remote (D16)', () => {
  it('should admit a free owner’s push under 1 GiB with the 1 GiB allowance as its bound', async () => {
    const { repositories } = hostedRemote({ entitlements: entitlementsFromTier('free'), usedBytes: 200 * 1024 ** 2 });

    const access = await repositories.authorize({ projectId, userId: ownerId, mode: 'write' });

    expect(access.storageLimitBytes).toBe(gib);
    expect(access.remainingBytes).toBe(gib - 200 * 1024 ** 2);
    expect(access.quotaAudience).toBe('owner');
  });

  it('should refuse a push from an owner whose plan cannot sync, whatever the allowance', async () => {
    const { repositories } = hostedRemote({ entitlements: syncOff() });

    await expect(repositories.authorize({ projectId, userId: ownerId, mode: 'write' })).rejects.toMatchObject({
      status: 403,
      response: expect.objectContaining({ code: 'GIT_SYNC_NOT_ENTITLED' }) as unknown,
    });
  });

  it('should leave a self-hosted server at its own allowance with no plan to sell', async () => {
    const { repositories } = hostedRemote({
      entitlements: {
        canSyncFiles: true,
        canCreatePrivateShares: true,
        canUseProKernels: true,
        storageLimitBytes: 5 * gib,
      },
    });

    const access = await repositories.authorize({ projectId, userId: ownerId, mode: 'write' });

    expect(access.storageLimitBytes).toBe(5 * gib);
    expect(access.quotaAudience).toBe('ownerAtTopTier');
  });
});

describe('quota refusal (D17)', () => {
  const overflowing = [
    { oid: oid('a'), size: 4096 },
    { oid: oid('b'), size: 100 * 1024 ** 2 },
    { oid: oid('c'), size: 90 * 1024 ** 2 },
  ];

  it('should refuse a free owner past 1 GiB with 413, the 1 GB plan and the largest files first', async () => {
    const { repositories } = hostedRemote({ entitlements: entitlementsFromTier('free'), usedBytes: 900 * 1024 ** 2 });

    const refused = await refusedBatch(repositories, ownerId, overflowing);

    expect(refused.status).toBe(413);
    if (refused.status !== 413) {
      return;
    }
    expect(refused.body.code).toBe('GIT_LFS_QUOTA_EXCEEDED');
    expect(refused.body.message).toBe(
      'This push needs more room than your 1 GB storage plan has left, so it was not backed up.',
    );
    expect(refused.body.files.map((file) => file.oid)).toStrictEqual([oid('b'), oid('c'), oid('a')]);
  });

  it('should direct a write collaborator to the owner and quote no plan', async () => {
    const { repositories } = hostedRemote({
      entitlements: entitlementsFromTier('free'),
      role: 'write',
      usedBytes: 900 * 1024 ** 2,
    });

    const refused = await refusedBatch(repositories, 'user_collaborator', overflowing);

    expect(refused.status).toBe(413);
    if (refused.status !== 413) {
      return;
    }
    expect(refused.body.message).toBe(
      "This push needs more room than the project owner's storage plan has left, so it was not backed up. Ask the owner to make room.",
    );
    expect(refused.body.files).toHaveLength(3);
  });

  it('should tell an owner on the top tier to remove files rather than upgrade', async () => {
    const { repositories } = hostedRemote({
      entitlements: entitlementsFromTier('enterprise'),
      usedBytes: storageLimitBytesByTier.enterprise - 1024,
    });

    const refused = await refusedBatch(repositories, ownerId, overflowing);

    expect(refused.status).toBe(413);
    expect(refused.status === 413 ? refused.body.message : '').toBe(
      'This push needs more room than your 1 TB storage plan has left, so it was not backed up. Remove or stop tracking the largest files to make room.',
    );
  });

  it('should answer a push to a full allowance with 413 in the caller’s sentence', async () => {
    const { repositories } = hostedRemote({ entitlements: entitlementsFromTier('free'), usedBytes: gib });

    await expect(repositories.authorize({ projectId, userId: ownerId, mode: 'write' })).rejects.toMatchObject({
      status: 413,
      response: expect.objectContaining({
        code: 'GIT_QUOTA_EXCEEDED',
        message: 'This push needs more room than your 1 GB storage plan has left, so it was not backed up.',
      }) as unknown,
    });
  });
});

const usageRoute = (
  access: ProjectAccessService,
  repositories: GitRepositoryService,
  allowed = true,
): UsageController => {
  const limiter = mock<PublicationRateLimiterService>();
  limiter.consumeWindowBudget.mockResolvedValue({ allowed, count: allowed ? 1 : 31, retryAfterSeconds: 17 });
  return new UsageController(access, repositories, limiter);
};

describe('usage route (D18)', () => {
  /* RV-W8 F8: a looping client spends its own window, before any database read. */
  it('should refuse a caller past its window with 429 and Retry-After, reading nothing', async () => {
    const { access, repositories } = hostedRemote({ entitlements: entitlementsFromTier('free') });
    const read = vi.spyOn(repositories, 'readStorageAllowance');
    const reply = mock<FastifyReply>();

    await expect(usageRoute(access, repositories, false).usage(projectId, ownerId, reply)).rejects.toMatchObject({
      status: 429,
    });
    expect(reply.header).toHaveBeenCalledWith('retry-after', '17');
    expect(access.authorize).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it('should answer the owner the figures a later 413 quotes', async () => {
    const { access, repositories } = hostedRemote({
      entitlements: entitlementsFromTier('free'),
      usedBytes: 340 * 1024 ** 2,
    });
    vi.spyOn(repositories, 'readOwnerUsage').mockResolvedValue({
      storageBytes: 300 * 1024 ** 2,
      lfsBytes: 40 * 1024 ** 2,
      retainedBytes: 12 * 1024 ** 2,
    });

    const usage = await usageRoute(access, repositories).usage(projectId, ownerId, mock<FastifyReply>());

    expect(usage).toStrictEqual({
      storageBytes: 300 * 1024 ** 2,
      lfsBytes: 40 * 1024 ** 2,
      retainedBytes: 12 * 1024 ** 2,
      storageLimitBytes: gib,
    });
    expect(access.authorize).toHaveBeenCalledWith(projectId, ownerId, 'owner');
  });

  it('should never charge retained packs against the allowance', async () => {
    const { repositories } = hostedRemote({ entitlements: entitlementsFromTier('free') });
    vi.spyOn(repositories, 'readOwnerUsage').mockResolvedValue({
      storageBytes: 100 * 1024 ** 2,
      lfsBytes: 0,
      retainedBytes: 5 * gib,
    });

    const access = await repositories.authorize({ projectId, userId: ownerId, mode: 'write' });

    expect(access.remainingBytes).toBe(gib - 100 * 1024 ** 2);
  });

  it('should answer an allowance of 0 while the plan cannot sync', async () => {
    const { access, repositories } = hostedRemote({ entitlements: syncOff() });

    const usage = await usageRoute(access, repositories).usage(projectId, ownerId, mock<FastifyReply>());

    expect(usage.storageLimitBytes).toBe(0);
  });
});
