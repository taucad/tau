import process from 'node:process';
import { randomBytes } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { entitlementsFromTier } from '@taucad/billing';
import type { DatabaseService } from '@taucad/api-database';
import { databaseReachable } from '@taucad/api-database/testing/database-reachable';
import { databaseServiceOn } from '@taucad/api-database/testing/together';
import {
  project,
  projectCollaborator,
  projectDeletion,
  projectGit,
  projectGitLfsObject,
  publication,
  user,
} from '@taucad/api-database/schema';
import type { ObjectStorageService } from '@taucad/api-object-storage';
import { ProjectAccessService } from '@taucad/api-projects/collaboration/project-access.service';
import type {
  CommercialEntitlements,
  CommercialEntitlementsService,
} from '@taucad/api-projects/entitlements/commercial-entitlements';
import type { PublicationRateLimiterService } from '@taucad/api-redis';
import { MemoryInFlightRegistry } from '@taucad/api-git-core/routing/in-flight';
import { RouteCache } from '@taucad/api-git-core/routing/route-cache';
import { RepositoryRouteGuard } from '@taucad/api-git-core/routing/route-guard';
import { freezeRoute, readRoute, unfreezeRoute } from '@taucad/api-git-core/routing/route-table';
import { storageMigrationIdSchema } from '@taucad/api-git-core/git-ids';
import type { RepositoryStore } from '@taucad/api-git-core/store/port';
import { succeedManifest } from '@taucad/api-git-core/store/manifest';
import type { Manifest } from '@taucad/api-git-core/store/manifest';
import { exampleId } from '@taucad/ids/testing';
import { generateProjectId } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import type { DurableEventsService } from '#api/durable-events/durable-events.service.js';
import { GitRepositoryService } from '#api/git/git.service.js';
import { recordCommit } from '#api/git/receipt-record.js';

/**
 * A git request asks PostgreSQL everything it needs in one round trip, and records a push in one more (Git
 * persistence W11). Against a real database, because the refusals and the writes are now decided by statements that
 * go out together: each refusal must be the one the separate questions gave, in the same order.
 */

const databaseUrl = process.env.DATABASE_URL;
const suffix = randomBytes(5).toString('hex');
const people = {
  owner: testUserId(`user_trip_owner-${suffix}`),
  writer: testUserId(`user_trip_writer-${suffix}`),
  reader: testUserId(`user_trip_reader-${suffix}`),
  stranger: testUserId(`user_trip_stranger-${suffix}`),
};
const migrationId = exampleId(storageMigrationIdSchema, 'mig_trip');

describe.skipIf(!(await databaseReachable(databaseUrl)))('one round trip per question', () => {
  const client = postgres(databaseUrl, { max: 2, prepare: true });
  const trips = vi.spyOn(client, 'batch');
  const databaseService = databaseServiceOn(client);
  const { database } = databaseService;
  const registry = new MemoryInFlightRegistry();
  const plan = { current: entitlementsFromTier('pro') as CommercialEntitlements };
  let projectId: ProjectId;

  const createService = (): GitRepositoryService =>
    new GitRepositoryService(
      databaseService as DatabaseService,
      mock<CommercialEntitlementsService>({ getProjectOwnerEntitlements: async () => plan.current }),
      mock<ObjectStorageService>(),
      new ProjectAccessService(databaseService as DatabaseService),
      mock<RepositoryStore>(),
      mock<PublicationRateLimiterService>(),
      mock<DurableEventsService>(),
      undefined,
      undefined,
      new RepositoryRouteGuard({
        routes: new RouteCache({ load: async (id, handle = database) => readRoute(handle, id) }),
        registry,
        options: { holdMilliseconds: 300, pollMilliseconds: 20 },
      }),
    );
  let service: GitRepositoryService;

  const ask = async (who: keyof typeof people, mode: 'read' | 'write') =>
    service.authorizeRequest({ projectId, userId: people[who], mode });
  const refusal = async (who: keyof typeof people, mode: 'read' | 'write'): Promise<unknown> => {
    try {
      const { request } = await ask(who, mode);
      request?.release();
      return 'admitted';
    } catch (error) {
      const { status, response } = error as { status: number; response: { code?: string } };
      return response.code === undefined ? status : `${String(status)} ${response.code}`;
    }
  };
  const answers = async () => ({
    ownerWrites: await refusal('owner', 'write'),
    writerWrites: await refusal('writer', 'write'),
    readerReads: await refusal('reader', 'read'),
    readerWrites: await refusal('reader', 'write'),
    strangerReads: await refusal('stranger', 'read'),
    strangerWrites: await refusal('stranger', 'write'),
  });

  beforeAll(async () => {
    await database
      .insert(user)
      .values(Object.values(people).map((id) => ({ id, name: 'Trip', email: `${id}@test.invalid` })));
  });
  afterAll(async () => {
    await database.delete(projectDeletion).where(eq(projectDeletion.ownerId, people.owner));
    await database.delete(user).where(inArray(user.id, Object.values(people)));
    await client.end();
  });
  beforeEach(async () => {
    /* Each case starts from an owner who stores nothing: the allowance is counted over all their projects. */
    await database.delete(project).where(eq(project.ownerId, people.owner));
    projectId = generateProjectId();
    plan.current = entitlementsFromTier('pro');
    service = createService();
    await database.insert(project).values({ id: projectId, ownerId: people.owner, name: 'trip', origin: 'github' });
    await database.insert(projectCollaborator).values([
      { projectId, userId: people.writer, role: 'write' },
      { projectId, userId: people.reader, role: 'read' },
    ]);
    trips.mockClear();
  });

  describe('admission', () => {
    it('answers a push with everything its grant carries, in one round trip', async () => {
      await database.insert(projectGit).values({ projectId, storageBytes: 100, lfsBytes: 23, derivedGeneration: 4 });

      const access = await ask('writer', 'write');

      expect(trips).toHaveBeenCalledTimes(1);
      expect(access).toMatchObject({
        ownerId: people.owner,
        role: 'write',
        callerId: people.writer,
        quotaAudience: 'collaborator',
        request: { forge: 'github', derivedGeneration: 4, storageAccountId: null, route: { store: 'r2' } },
      });
      expect(access.storageLimitBytes - access.remainingBytes).toBe(123);
      expect(registry.size).toBe(1);
      access.request?.release();
      expect(registry.size).toBe(0);
    });

    it('admits each member to what their role allows and tells a stranger there is no project', async () => {
      expect(await answers()).toEqual({
        ownerWrites: 'admitted',
        writerWrites: 'admitted',
        readerReads: 'admitted',
        readerWrites: '403 PROJECT_ROLE_INSUFFICIENT',
        strangerReads: '404 PROJECT_NOT_FOUND',
        strangerWrites: '404 PROJECT_NOT_FOUND',
      });
      expect(registry.size).toBe(0);
    });

    it('refuses a removed member on the very next request', async () => {
      expect(await refusal('writer', 'write')).toBe('admitted');
      await database.delete(projectCollaborator).where(eq(projectCollaborator.userId, people.writer));

      expect(await refusal('writer', 'write')).toBe('404 PROJECT_NOT_FOUND');
    });

    it('puts a deletion before everything, and tells only the owner of it', async () => {
      await database.insert(projectDeletion).values({ projectId, ownerId: people.owner, requestedBy: people.owner });
      plan.current = { ...plan.current, canSyncFiles: false };

      expect(await answers()).toEqual({
        ownerWrites: '410 PROJECT_DELETED',
        writerWrites: 404,
        readerReads: 404,
        readerWrites: 404,
        strangerReads: 404,
        strangerWrites: 404,
      });
    });

    it('refuses the plan and then the allowance, after the role and never for a read', async () => {
      await database.insert(projectGit).values({ projectId, storageBytes: 10 ** 15 });
      expect(await answers()).toMatchObject({
        ownerWrites: '413 GIT_QUOTA_EXCEEDED',
        writerWrites: '413 GIT_QUOTA_EXCEEDED',
        readerReads: 'admitted',
        readerWrites: '403 PROJECT_ROLE_INSUFFICIENT',
        strangerWrites: '404 PROJECT_NOT_FOUND',
      });

      plan.current = { ...plan.current, canSyncFiles: false };
      expect(await answers()).toMatchObject({
        ownerWrites: '403 GIT_SYNC_NOT_ENTITLED',
        writerWrites: '403 GIT_SYNC_NOT_ENTITLED',
        readerReads: 'admitted',
        readerWrites: '403 PROJECT_ROLE_INSUFFICIENT',
        strangerWrites: '404 PROJECT_NOT_FOUND',
      });
      expect(registry.size).toBe(0);
    });

    it('counts what the owner stores in every project against a push to one of them', async () => {
      const other = generateProjectId();
      await database.insert(project).values({ id: other, ownerId: people.owner, name: 'other' });
      await database.insert(projectGit).values({ projectId: other, storageBytes: 10 ** 15 });
      expect(await refusal('writer', 'write')).toBe('413 GIT_QUOTA_EXCEEDED');

      await database.delete(project).where(eq(project.id, other));
      expect(await refusal('writer', 'write')).toBe('admitted');
    });

    it('holds a frozen repository only for a caller with access, and admits it on the thaw', async () => {
      await freezeRoute(database, { projectId, migrationId, forMilliseconds: 60_000 });
      const startedAt = performance.now();
      expect(await refusal('stranger', 'write')).toBe('404 PROJECT_NOT_FOUND');
      expect(performance.now() - startedAt).toBeLessThan(250);
      expect(await refusal('owner', 'write')).toBe('429 GIT_REPOSITORY_FROZEN');
      expect(await refusal('reader', 'read')).toBe('429 GIT_REPOSITORY_FROZEN');
      expect(registry.size).toBe(0);

      const held = ask('owner', 'write');
      await unfreezeRoute(database, { projectId, migrationId });
      const access = await held;
      expect(access.request?.route).toEqual({ store: 'r2' });
      expect(registry.size).toBe(1);
      access.request?.release();
    });

    it('registers a push in flight before it reads the route, so a drain sees it or it sees the freeze', async () => {
      const seen: number[] = [];
      const together = databaseService.together.bind(databaseService);
      const watched = {
        ...databaseService,
        together: async (items: never) => {
          seen.push(registry.size);
          return together(items);
        },
      };
      const watchedService = createService();
      Reflect.set(watchedService, 'databaseService', watched);

      const access = await watchedService.authorizeRequest({ projectId, userId: people.owner, mode: 'write' });
      access.request?.release();

      expect(seen).toEqual([1]);
    });
  });

  describe('recording a push', () => {
    const hash = (fill: string) => fill.repeat(40);
    const object = (fill: string) => fill.repeat(64);
    const manifestAt = (generation: number, tagged?: string): Manifest => ({
      ...succeedManifest(undefined, {
        refs: {
          // eslint-disable-next-line @typescript-eslint/naming-convention -- ref names
          'refs/heads/main': { oid: hash('a') },
          // eslint-disable-next-line @typescript-eslint/naming-convention -- ref names
          ...(tagged === undefined ? {} : { 'refs/tags/v1': { oid: hash('f'), peeled: tagged } }),
        },
        packs: [],
        committedBy: people.owner,
      }),
      generation,
      packs: [{ bytes: generation * 100 }] as unknown as Manifest['packs'],
    });
    const record = async (manifest: Manifest, reachableLfsOids: readonly string[] = []) =>
      recordCommit(databaseService as DatabaseService, {
        projectId,
        ownerId: people.owner,
        manifest,
        reachableLfsOids,
      });
    const state = async () => {
      const [row] = await database.select().from(projectGit).where(eq(projectGit.projectId, projectId));
      return row && { generation: row.generation, derived: row.derivedGeneration, bytes: row.storageBytes };
    };
    const publish = async (fields: Partial<typeof publication.$inferInsert> = {}) =>
      database.insert(publication).values({
        id: `pub_${randomBytes(8).toString('hex')}`,
        projectId,
        ownerId: people.owner,
        tag: 'v1',
        revisionId: hash('b'),
        manifestKey: 'publications/v1.json',
        visibility: 'private',
        runtimePin: '1',
        kernels: [],
        entryPath: 'main.ts',
        title: 'v1',
        ...fields,
      } as typeof publication.$inferInsert);

    it('records the first push whole, in one round trip', async () => {
      expect(await record(manifestAt(1))).toBe('recorded');

      expect(trips).toHaveBeenCalledTimes(1);
      expect(await state()).toEqual({ generation: 1, derived: 1, bytes: 100 });
      const [row] = await database.select().from(projectGit).where(eq(projectGit.projectId, projectId));
      expect(row?.copyPendingSince).toBeInstanceOf(Date);
    });

    it('never goes backwards for a slower or repeated recorder', async () => {
      await record(manifestAt(3), [object('1')]);
      await database.insert(projectGitLfsObject).values({ projectId, oid: object('1'), sizeBytes: 5 });

      expect(await record(manifestAt(2), [])).toBe('recorded');
      expect(await record(manifestAt(3), [])).toBe('recorded');

      expect(await state()).toEqual({ generation: 3, derived: 3, bytes: 300 });
      const [row] = await database
        .select()
        .from(projectGitLfsObject)
        .where(eq(projectGitLfsObject.projectId, projectId));
      expect(row?.unreachableAt).toBeNull();
    });

    it('finishes a push whose generation was recorded and whose derivation was not', async () => {
      await database.insert(projectGit).values({ projectId, generation: 2, derivedGeneration: 1, storageBytes: 9 });

      expect(await record(manifestAt(2))).toBe('recorded');

      expect(await state()).toEqual({ generation: 2, derived: 2, bytes: 200 });
    });

    it('marks what the push left unreachable and clears what it reached again', async () => {
      const gone = new Date('2026-01-01T00:00:00Z');
      await database.insert(projectGitLfsObject).values([
        { projectId, oid: object('1'), sizeBytes: 1, unreachableAt: gone },
        { projectId, oid: object('2'), sizeBytes: 1 },
        { projectId, oid: object('3'), sizeBytes: 1, unreachableAt: gone },
      ]);

      await record(manifestAt(1), [object('1')]);

      const rows = await database
        .select()
        .from(projectGitLfsObject)
        .where(eq(projectGitLfsObject.projectId, projectId));
      const marks = new Map(rows.map((row) => [row.oid, row.unreachableAt]));
      expect(marks.get(object('1'))).toBeNull();
      expect(marks.get(object('2'))?.getTime()).toBeGreaterThan(gone.getTime());
      expect(marks.get(object('3'))).toEqual(gone);
    });

    it('writes nothing for a deleted project', async () => {
      await database.insert(projectDeletion).values({ projectId, ownerId: people.owner, requestedBy: people.owner });

      expect(await record(manifestAt(1))).toBe('deleted');
      expect(await state()).toBeUndefined();
    });

    it.each([
      { name: 'whose tag moved', fields: {}, tagged: hash('c'), recorded: 'publications_stale' },
      { name: 'never materialized', fields: { manifestKey: '' }, tagged: hash('b'), recorded: 'publications_stale' },
      { name: 'that is current', fields: {}, tagged: hash('b'), recorded: 'recorded' },
      { name: 'whose tag is absent', fields: {}, tagged: undefined, recorded: 'recorded' },
      { name: 'that was withdrawn', fields: { unpublishedAt: new Date() }, tagged: hash('c'), recorded: 'recorded' },
    ])(
      'leaves the derived generation behind only a stale publication: one $name',
      async ({ fields, tagged, recorded }) => {
        await publish(fields);
        await database.insert(projectGitLfsObject).values({ projectId, oid: object('1'), sizeBytes: 1 });

        expect(await record(manifestAt(1, tagged))).toBe(recorded);

        const isStale = recorded === 'publications_stale';
        expect(await state()).toEqual({ generation: 1, derived: isStale ? 0 : 1, bytes: isStale ? 0 : 100 });
        const [row] = await database
          .select()
          .from(projectGitLfsObject)
          .where(eq(projectGitLfsObject.projectId, projectId));
        expect(row?.unreachableAt === null).toBe(isStale);
      },
    );

    it('waits for the project’s lock, so a deletion that holds it is seen', async () => {
      const other = postgres(databaseUrl, { max: 1 });
      try {
        let recording: Promise<unknown> | undefined;
        await other.begin(async (transaction) => {
          await transaction`select pg_advisory_xact_lock(hashtextextended(${projectId}, 0))`;
          recording = record(manifestAt(1));
          await new Promise((resolve) => {
            setTimeout(resolve, 100);
          });
          await transaction`insert into project_deletion (project_id, owner_id, requested_by) values (${projectId}, ${people.owner}, ${people.owner})`;
        });
        expect(await recording).toBe('deleted');
        expect(await state()).toBeUndefined();
      } finally {
        await other.end();
      }
    });
  });
});
