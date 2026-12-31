import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type { Environment } from '@taucad/api-core';
import type { DatabaseService } from '@taucad/api-database';
import type { OwnerLockTransaction } from '@taucad/api-database/owner-lock';
import { projectDeletion } from '@taucad/api-database/schema';
import type { project } from '@taucad/api-database/schema';
import type { CommercialEntitlementsService } from '#entitlements/commercial-entitlements.js';
import { ProjectAccessService } from '#collaboration/project-access.service.js';
import type { PublicationRateLimiterService } from '@taucad/api-redis';
import { ProjectsController } from '#projects/projects.controller.js';
import { examplePrefixedId } from '@taucad/ids/testing';
import { idPrefix } from '@taucad/ids';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { projectIdPipe } from '#id-pipes.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

const projectIdOf = (seed: string) => projectIdSchema.parse(examplePrefixedId(idPrefix.project, seed));

type ListedRow = Pick<typeof project.$inferSelect, 'id' | 'ownerId' | 'name' | 'origin' | 'updatedAt'> & {
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- SQL left joins return null for an absent collaborator.
  role: string | null;
  deletionRequestedAt: (typeof projectDeletion.$inferSelect)['deletedAt'];
};

// Real lifecycle/access helpers run against typed dependency mocks. PostgreSQL
// lock serialization and SQL result semantics belong to the integration suite.
describe('ProjectsController', () => {
  const ownerId = testUserId('user-owner');
  const strangerId = testUserId('user-someone-else');
  const projectId = projectIdOf('w18connect');
  const dialect = new PgDialect();
  let rows: Array<{ ownerId: string; origin?: string; updatedAt?: Date; role?: 'read' | 'write' }>;
  let deletion: Pick<typeof projectDeletion.$inferSelect, 'ownerId' | 'deletedAt'> | undefined;
  let owned: number;
  let inserted: Array<typeof project.$inferInsert>;
  let updated: Array<Partial<typeof project.$inferInsert>>;
  let listRows: ListedRow[];
  let listCondition: SQL | undefined;
  let countCondition: SQL | undefined;
  let locks: unknown[][];
  let beforeProjectLock: () => void;
  let databaseService: DatabaseService;
  let controller: ProjectsController;
  let access: ProjectAccessService;
  const rateLimiter = mock<PublicationRateLimiterService>();
  const entitlements = mock<CommercialEntitlementsService>();
  const config = mock<ConfigService<Environment, true>>();

  beforeEach(() => {
    vi.resetAllMocks();
    rows = [];
    deletion = undefined;
    owned = 0;
    inserted = [];
    updated = [];
    listRows = [];
    listCondition = undefined;
    countCondition = undefined;
    locks = [];
    beforeProjectLock = () => undefined;
    config.get.mockReturnValue(true);
    rateLimiter.consumeDailyBudget.mockResolvedValue({ allowed: true, count: 1 });
    entitlements.getEntitlements.mockResolvedValue({
      canSyncFiles: true,
      canCreatePrivateShares: true,
      canUseProKernels: true,
    });
    const select = vi.fn().mockImplementation((projection?: Record<string, unknown>) => ({
      from: (table: unknown) => {
        const query = {
          leftJoin: () => query,
          where: (condition: SQL) => ({
            limit: async () => {
              if (table === projectDeletion) {
                return deletion ? [deletion] : [];
              }
              if (projection && 'value' in projection) {
                countCondition = condition;
                return [{ value: owned }];
              }
              return rows;
            },
            orderBy: async () => {
              listCondition = condition;
              return listRows;
            },
          }),
        };
        return query;
      },
    }));
    const transaction = mock<OwnerLockTransaction>({
      select,
      execute: vi.fn().mockImplementation(async (statement: SQL) => {
        locks.push(dialect.sqlToQuery(statement).params);
        if (locks.length === 2) {
          beforeProjectLock();
        }
        return [];
      }),
      insert: vi.fn().mockImplementation(() => ({
        values: async (values: typeof project.$inferInsert) => {
          // Every durable registration must hold the owner lock before the project lock.
          expect(locks.slice(-2)).toEqual([[ownerId], [projectId]]);
          inserted.push(values);
          rows = [{ ownerId: values.ownerId }];
        },
      })),
      update: vi.fn().mockImplementation(() => ({
        set: (values: Partial<typeof project.$inferInsert>) => ({
          where: async () => {
            updated.push(values);
          },
        }),
      })),
    });
    databaseService = Object.assign(mock<DatabaseService>(), {
      database: mock<DatabaseService['database']>({
        select,
        transaction: vi
          .fn()
          .mockImplementation(async (run: (value: OwnerLockTransaction) => Promise<unknown>) => run(transaction)),
      }),
    });
    access = new ProjectAccessService(databaseService);
    controller = new ProjectsController(databaseService, rateLimiter, entitlements, access, config);
  });

  it('should register a project after an earlier access lookup missed it', async () => {
    const missed = access.authorize(projectId, ownerId, 'owner');
    await expect(missed).rejects.toBeInstanceOf(NotFoundException);
    await expect(missed).rejects.toThrow('Project not found');
    await expect(controller.register(projectId, { name: 'Bracket' }, ownerId)).resolves.toEqual({ id: projectId });
    await expect(access.authorize(projectId, ownerId, 'owner')).resolves.toEqual({ projectId, ownerId, role: 'owner' });
  });

  it('should create the caller’s project row without a repository dependency', async () => {
    await expect(controller.register(projectId, { name: 'Bracket' }, ownerId)).resolves.toEqual({ id: projectId });
    expect(inserted).toEqual([{ id: projectId, ownerId, name: 'Bracket', origin: 'local-mirror' }]);
    expect(rateLimiter.consumeDailyBudget).toHaveBeenCalledOnce();
  });

  it('should default the name when none is supplied', async () => {
    await controller.register(projectId, {}, ownerId);
    expect(inserted).toEqual([{ id: projectId, ownerId, name: 'Untitled project', origin: 'local-mirror' }]);
  });

  it('should record a project linked to GitHub with its origin, and keep the origin of an existing row (B4)', async () => {
    await controller.register(projectId, { name: 'Linked', origin: 'github' }, ownerId);
    expect(inserted).toEqual([{ id: projectId, ownerId, name: 'Linked', origin: 'github' }]);
    await controller.register(projectId, { origin: 'local-mirror' }, ownerId);
    expect(inserted).toHaveLength(1);
  });

  it('should record that a project was made in Rev0, also on a row registered before Rev0 said so', async () => {
    await controller.register(projectId, { name: 'Bracket', origin: 'rev0' }, ownerId);
    expect(inserted).toEqual([{ id: projectId, ownerId, name: 'Bracket', origin: 'rev0' }]);
    const updatedAt = new Date('2026-12-28T13:30:00.000Z');
    rows = [{ ownerId, origin: 'local-mirror', updatedAt }];
    await controller.register(projectId, { origin: 'rev0' }, ownerId);
    expect(updated).toEqual([{ origin: 'rev0', updatedAt }]);
  });

  it.each([
    ['github', 'rev0'],
    ['rev0', 'rev0'],
    ['rev0', 'local-mirror'],
    ['rev0', undefined],
  ] as const)('should keep the origin %s of a row when %s is registered', async (origin, wanted) => {
    rows = [{ ownerId, origin }];
    await controller.register(projectId, { origin: wanted }, ownerId);
    expect(updated).toEqual([]);
  });

  it('should reject an unentitled caller before writing or spending registration budget', async () => {
    entitlements.getEntitlements.mockResolvedValue({
      canSyncFiles: false,
      canCreatePrivateShares: false,
      canUseProKernels: false,
    });
    const registration = controller.register(projectId, { name: 'Bracket' }, ownerId);
    await expect(registration).rejects.toBeInstanceOf(ForbiddenException);
    await expect(registration).rejects.toMatchObject({
      response: { code: 'GIT_SYNC_NOT_ENTITLED', message: 'Syncing files to the cloud is a paid plan feature.' },
    });
    expect(inserted).toEqual([]);
    expect(rateLimiter.consumeDailyBudget).not.toHaveBeenCalled();
    expect(databaseService.database.transaction).not.toHaveBeenCalled();
  });

  it('should leave an owner’s existing project unchanged on registration retry', async () => {
    rows = [{ ownerId }];
    await expect(controller.register(projectId, { name: 'Changed' }, ownerId)).resolves.toEqual({ id: projectId });
    expect(inserted).toEqual([]);
    expect(rateLimiter.consumeDailyBudget).toHaveBeenCalledOnce();
    expect(rateLimiter.consumeDailyBudget.mock.calls[0]?.[0].key).toBe(`project:register:${ownerId}`);
  });

  it('should hide another owner’s project before asking for a plan or spending budget', async () => {
    rows = [{ ownerId: strangerId }];
    const registration = controller.register(projectId, {}, ownerId);
    await expect(registration).rejects.toBeInstanceOf(NotFoundException);
    await expect(registration).rejects.toMatchObject({
      response: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' },
    });
    expect(inserted).toEqual([]);
    expect(entitlements.getEntitlements).not.toHaveBeenCalled();
    expect(rateLimiter.consumeDailyBudget).not.toHaveBeenCalled();
  });

  it('should answer 404 when another owner wins registration before the project lock', async () => {
    beforeProjectLock = () => {
      rows = [{ ownerId: strangerId }];
    };
    const registration = controller.register(projectId, {}, ownerId);
    await expect(registration).rejects.toBeInstanceOf(NotFoundException);
    await expect(registration).rejects.toMatchObject({
      response: { code: 'PROJECT_NOT_FOUND', message: 'Project not found' },
    });
    expect(locks).toEqual([[ownerId], [projectId]]);
    expect(inserted).toEqual([]);
  });

  it('should register a new project however many the account already owns', async () => {
    owned = 10_000;
    await expect(controller.register(projectId, { name: 'One more' }, ownerId)).resolves.toEqual({ id: projectId });
    expect(inserted).toEqual([expect.objectContaining({ id: projectId, ownerId, name: 'One more' })]);
    /* No project count is asked: the account holds as many projects as it likes. */
    expect(countCondition).toBeUndefined();
  });

  it('should refuse an exhausted daily budget before entering the write transaction', async () => {
    rateLimiter.consumeDailyBudget.mockResolvedValue({ allowed: false, count: 100 });
    const registration = controller.register(projectId, {}, ownerId);
    await expect(registration).rejects.toBeInstanceOf(HttpException);
    await expect(registration).rejects.toMatchObject({
      response: { code: 'PROJECT_REGISTRATION_RATE_LIMITED', message: 'Too many project registrations today' },
      status: HttpStatus.TOO_MANY_REQUESTS,
    });
    expect(inserted).toEqual([]);
    expect(databaseService.database.transaction).not.toHaveBeenCalled();
  });

  it.each(['../escape', '', 'repo/other'])(
    'should reject invalid repository id %j before any reads or writes',
    async (id) => {
      const registration = async () => controller.register(projectIdPipe.transform(id), {}, ownerId);
      await expect(registration()).rejects.toBeInstanceOf(BadRequestException);
      await expect(registration()).rejects.toMatchObject({
        response: { code: 'PROJECT_ID_INVALID', message: 'Not a project id' },
      });
      expect(databaseService.database.select).not.toHaveBeenCalled();
      expect(inserted).toEqual([]);
      expect(rateLimiter.consumeDailyBudget).not.toHaveBeenCalled();
    },
  );

  it.each(['read', 'write'] as const)(
    'should answer a %s collaborator without writes, entitlement checks or budget',
    async (role) => {
      rows = [{ ownerId: strangerId, role }];
      await expect(controller.register(projectId, { name: 'Member rename' }, ownerId)).resolves.toEqual({
        id: projectId,
      });
      expect(inserted).toEqual([]);
      expect(entitlements.getEntitlements).not.toHaveBeenCalled();
      expect(rateLimiter.consumeDailyBudget).not.toHaveBeenCalled();
      expect(databaseService.database.transaction).not.toHaveBeenCalled();
    },
  );

  it.each([null, new Date('2026-10-24T00:00:00.000Z')])(
    'should reject an owner’s registration with durable deletion progress %s',
    async (deletedAt) => {
      deletion = { ownerId, deletedAt };
      const registration = controller.register(projectId, {}, ownerId);
      await expect(registration).rejects.toBeInstanceOf(GoneException);
      await expect(registration).rejects.toMatchObject({
        response: { code: 'PROJECT_DELETED', message: 'This project has been deleted from the cloud.' },
      });
      expect(inserted).toEqual([]);
      expect(rateLimiter.consumeDailyBudget).not.toHaveBeenCalled();
      expect(entitlements.getEntitlements).not.toHaveBeenCalled();
    },
  );

  it('should hide deletion progress from a former collaborator even with cached access', async () => {
    rows = [{ ownerId: strangerId, role: 'write' }];
    await access.authorize(projectId, ownerId, 'read');
    deletion = { ownerId: strangerId, deletedAt: null };
    const registration = controller.register(projectId, {}, ownerId);
    await expect(registration).rejects.toBeInstanceOf(NotFoundException);
    await expect(registration).rejects.toThrow('Project not found');
    expect(inserted).toEqual([]);
    expect(rateLimiter.consumeDailyBudget).not.toHaveBeenCalled();
  });

  it('should recheck deletion intent after acquiring the owner and project locks', async () => {
    beforeProjectLock = () => {
      deletion = { ownerId, deletedAt: null };
    };
    const registration = controller.register(projectId, {}, ownerId);
    await expect(registration).rejects.toBeInstanceOf(GoneException);
    await expect(registration).rejects.toThrow('This project has been deleted from the cloud.');
    expect(locks).toEqual([[ownerId], [projectId]]);
    expect(inserted).toEqual([]);
  });

  it('should list owned and shared projects with roles and owner-only deletion capability', async () => {
    const bracket = {
      id: 'proj_ownerbracket00000',
      ownerId,
      name: 'Bracket',
      updatedAt: new Date('2026-09-13T02:00:00.000Z'),
      role: null,
      origin: 'local-mirror',
      deletionRequestedAt: null,
    };
    const hinge = {
      ...bracket,
      id: 'proj_ownerhinge0000000',
      name: 'Hinge',
      origin: 'rev0',
      updatedAt: new Date('2026-09-13T01:00:00.000Z'),
    };
    listRows = [bracket, hinge];
    await expect(controller.list(ownerId)).resolves.toEqual([
      {
        id: bracket.id,
        name: 'Bracket',
        updatedAt: bracket.updatedAt.toISOString(),
        role: 'owner',
        origin: 'local-mirror',
        canDeleteCloud: true,
        cloudState: 'active',
      },
      {
        id: hinge.id,
        name: 'Hinge',
        updatedAt: hinge.updatedAt.toISOString(),
        role: 'owner',
        origin: 'rev0',
        canDeleteCloud: true,
        cloudState: 'active',
      },
    ]);
    // These predicates preserve caller isolation, hide completed rows, and
    // retain pending rows only for their owner. PostgreSQL evaluates them in integration tests.
    if (!listCondition) {
      throw new Error('Missing project listing filter');
    }
    expect(dialect.sqlToQuery(listCondition)).toMatchObject({
      sql: '(("project"."owner_id" = $1 or "project_collaborator"."user_id" = $2) and "project_deletion"."deleted_at" is null and ("project_deletion"."requested_at" is null or "project"."owner_id" = $3))',
      params: [ownerId, ownerId, ownerId],
    });
    listRows = [
      { ...bracket, role: 'write' },
      { ...hinge, id: 'proj_strangerpart00000', ownerId: strangerId, name: 'Theirs' },
    ];
    await expect(controller.list(strangerId)).resolves.toEqual([
      {
        id: bracket.id,
        name: 'Bracket',
        updatedAt: bracket.updatedAt.toISOString(),
        role: 'write',
        origin: 'local-mirror',
        canDeleteCloud: false,
        cloudState: 'active',
      },
      {
        id: 'proj_strangerpart00000',
        name: 'Theirs',
        updatedAt: hinge.updatedAt.toISOString(),
        role: 'owner',
        origin: 'rev0',
        canDeleteCloud: true,
        cloudState: 'active',
      },
    ]);
    expect(dialect.sqlToQuery(listCondition).params).toEqual([strangerId, strangerId, strangerId]);
  });

  it('should expose the owner’s pending deletion as deleting', async () => {
    listRows = [
      {
        id: projectId,
        ownerId,
        name: 'Pending',
        updatedAt: new Date('2026-10-24T00:00:00.000Z'),
        role: null,
        origin: 'local-mirror',
        deletionRequestedAt: new Date('2026-10-24T00:00:00.000Z'),
      },
    ];
    await expect(controller.list(ownerId)).resolves.toEqual([
      {
        id: projectId,
        name: 'Pending',
        updatedAt: '2026-10-24T00:00:00.000Z',
        role: 'owner',
        origin: 'local-mirror',
        canDeleteCloud: true,
        cloudState: 'deleting',
      },
    ]);
  });

  it.each([false, undefined])(
    'should report false deletion capability when the admission flag is %s',
    async (enabled) => {
      const configuration = mock<ConfigService<Environment, true>>();
      configuration.get.mockImplementation((_key, defaultValue) => enabled ?? defaultValue);
      const disabled = new ProjectsController(databaseService, rateLimiter, entitlements, access, configuration);
      listRows = [
        {
          id: projectId,
          ownerId,
          name: 'Bracket',
          updatedAt: new Date('2026-10-24T00:00:00.000Z'),
          role: null,
          origin: 'local-mirror',
          deletionRequestedAt: null,
        },
      ];
      const listed = await disabled.list(ownerId);
      expect(listed[0]?.canDeleteCloud).toBe(false);
    },
  );

  it.each(['read', null, 'unexpected'])(
    'should never infer deletion capability from fallback display role %s',
    async (role) => {
      listRows = [
        {
          id: projectId,
          ownerId: strangerId,
          name: 'Shared',
          updatedAt: new Date('2026-10-24T00:00:00.000Z'),
          role,
          origin: 'local-mirror',
          deletionRequestedAt: null,
        },
      ];
      const listed = await controller.list(ownerId);
      expect(listed[0]).toMatchObject({ role: 'read', canDeleteCloud: false });
    },
  );
});
