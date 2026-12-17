import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ConfigService } from '@nestjs/config';
import type { Environment } from '@taucad/api-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import { inArray } from 'drizzle-orm';
import postgres from 'postgres';
import * as schema from '@taucad/api-database/schema';
import { project, projectCollaborator, user } from '@taucad/api-database/schema';
import type { DatabaseService } from '@taucad/api-database';
import { databaseReachable } from '@taucad/api-database/testing/database-reachable';
import { ProjectAccessService } from '#collaboration/project-access.service.js';
import type { CommercialEntitlementsService } from '#entitlements/commercial-entitlements.js';
import type { PublicationRateLimiterService } from '@taucad/api-redis';
import { ProjectsController } from '#projects/projects.controller.js';
import { examplePrefixedId } from '@taucad/ids/testing';
import { idPrefix } from '@taucad/ids';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

/**
 * FX2 (E2E-F defect C) against a real PostgreSQL: *Connect Tau Cloud* always
 * registers, so a collaborator opening a shared project sends
 * `PUT /v1/projects/:id` for an id somebody else owns. A member is answered as
 * a registration would be and nothing is written or spent; a stranger keeps
 * the ruling-P55 `404`.
 *
 * Needs `pnpm infra:up` and a migrated database in `DATABASE_URL`.
 */
const databaseUrl = process.env.DATABASE_URL;

describe.skipIf(!(await databaseReachable(databaseUrl)))('PUT /v1/projects/:id by a member (FX2)', () => {
  const suffix = randomBytes(5).toString('hex');
  const ownerId = testUserId(`user-fx2-owner-${suffix}`);
  const writerId = testUserId(`user-fx2-writer-${suffix}`);
  const readerId = testUserId(`user-fx2-reader-${suffix}`);
  const strangerId = testUserId(`user-fx2-stranger-${suffix}`);
  const newcomerId = testUserId(`user-fx2-newcomer-${suffix}`);
  const projectId = projectIdSchema.parse(examplePrefixedId(idPrefix.project, `fxs${suffix}x`));
  const newProjectId = projectIdSchema.parse(examplePrefixedId(idPrefix.project, `fxf${suffix}x`));
  /** Collaborators need no plan (D27); only the owner and the would-be owners hold one. */
  const entitled = new Set<string>([ownerId, strangerId, newcomerId]);
  let client: ReturnType<typeof postgres>;
  let controller: ProjectsController;
  /** Daily-budget units spent, by rate-limiter key. */
  let spent: Map<string, number>;

  /**
   * The stored rows as PostgreSQL prints them, every column included, so "changes
   * nothing" is a byte comparison rather than a list of fields someone chose.
   *
   * @returns The project row and its collaborator rows as record text.
   */
  const stored = async (): Promise<string[]> => {
    const rows = await client<Array<{ row: string }>>`
      SELECT p::text AS row FROM project p WHERE p.id = ${projectId}
      UNION ALL
      (SELECT c::text FROM project_collaborator c WHERE c.project_id = ${projectId} ORDER BY c.user_id)`;
    return rows.map(({ row }) => row);
  };

  beforeAll(async () => {
    client = postgres(databaseUrl, { max: 2, prepare: false });
    const database = drizzle(client, { schema });
    await database.insert(user).values(
      [ownerId, writerId, readerId, strangerId, newcomerId].map((id) => ({
        id,
        name: id,
        email: `${id}@tau.test`,
        emailVerified: true,
      })),
    );
    await database
      .insert(project)
      .values({ id: projectId, ownerId, name: 'Shared bracket', description: 'Owner text' });
    await database.insert(projectCollaborator).values([
      { projectId, userId: writerId, role: 'write', invitedBy: ownerId },
      { projectId, userId: readerId, role: 'read', invitedBy: ownerId },
    ]);

    const databaseService = Object.assign(mock<DatabaseService>(), { database });
    controller = new ProjectsController(
      databaseService,
      mock<PublicationRateLimiterService>({
        consumeDailyBudget: vi.fn<PublicationRateLimiterService['consumeDailyBudget']>(async ({ key }) => {
          const count = (spent.get(key) ?? 0) + 1;
          spent.set(key, count);
          return { allowed: true, count };
        }),
      }),
      mock<CommercialEntitlementsService>({
        getEntitlements: async (userId: string) => ({
          canSyncFiles: entitled.has(userId),
          canCreatePrivateShares: entitled.has(userId),
          canUseProKernels: entitled.has(userId),
        }),
      }),
      new ProjectAccessService(databaseService),
      mock<ConfigService<Environment, true>>({ get: vi.fn().mockReturnValue(false) }),
    );
  }, 60_000);

  beforeEach(() => {
    spent = new Map();
  });

  afterAll(async () => {
    /* Cascades to both projects and the collaborator rows. */
    await drizzle(client, { schema })
      .delete(user)
      .where(inArray(user.id, [ownerId, writerId, readerId, strangerId, newcomerId]));
    await client.end();
  }, 60_000);

  it.each([
    ['write', writerId],
    ['read', readerId],
  ])('answers a %s collaborator as registered and changes nothing', async (_role, memberId) => {
    const before = await stored();

    await expect(controller.register(projectId, { name: 'Renamed by a member' }, memberId)).resolves.toEqual({
      id: projectId,
    });

    expect(await stored()).toEqual(before);
    /* Neither the member's allowance nor the owner's: this was not a registration. */
    expect(spent).toEqual(new Map());
  });

  it('refuses a caller with no relation to the project with 404, as before', async () => {
    const before = await stored();

    await expect(controller.register(projectId, { name: 'Taken' }, strangerId)).rejects.toMatchObject({
      response: { code: 'PROJECT_NOT_FOUND' },
    });

    expect(await stored()).toEqual(before);
    expect(spent).toEqual(new Map());
  });

  it('still re-registers for the owner, spending the owner’s own allowance', async () => {
    await expect(controller.register(projectId, { name: 'Shared bracket' }, ownerId)).resolves.toEqual({
      id: projectId,
    });

    expect(spent).toEqual(new Map([[`project:register:${ownerId}`, 1]]));
  });

  it('registers a new id under the caller', async () => {
    await expect(controller.register(newProjectId, { name: 'Fresh' }, newcomerId)).resolves.toEqual({
      id: newProjectId,
    });

    const [row] = await client<Array<{ ownerId: string; name: string }>>`
      SELECT owner_id AS "ownerId", name FROM project WHERE id = ${newProjectId}`;
    expect(row).toEqual({ ownerId: newcomerId, name: 'Fresh' });
    expect(spent).toEqual(new Map([[`project:register:${newcomerId}`, 1]]));
  });
});
