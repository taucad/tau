import { createHash, randomBytes } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getEnvironment } from '@taucad/api-core';
import { storageTombstone, user } from '@taucad/api-database/schema';
import * as schema from '@taucad/api-database/schema';
import { assertDestructiveTestBucketAllowed } from '@taucad/api-object-storage/testing/destructive-test-bucket-guard';
import { ObjectStorageService } from '@taucad/api-object-storage';
import { StorageModule } from '@taucad/api-object-storage/module';
import { repositoryLocator } from '@taucad/api-git-core/store/locator';
import { encodeManifest, succeedManifest } from '@taucad/api-git-core/store/manifest';
import type { RepositoryLocator, RepositoryStore } from '@taucad/api-git-core/store/port';
import { S3RepositoryStore } from '@taucad/api-git-core/store/s3-repository-store';
import {
  maxPurgeObjectsWithoutConfirmation,
  purgeTombstonedTenants as streamTombstonedTenants,
} from '#maintenance/purge.js';

import { databaseReachable } from '@taucad/api-database/testing/database-reachable';
import { testRepositoryId } from '@taucad/api-git-core/testing/project-repository-id.fixture';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

const purgeTombstonedTenants = async (...args: Parameters<typeof streamTombstonedTenants>) =>
  Array.fromAsync(streamTombstonedTenants(...args));

/**
 * S5 and S10 on MinIO and PostgreSQL: a tombstoned tenant's prefixes are
 * removed after the ruled window, immediately on a verified erasure, never
 * without a tombstone, and never unbounded without an explicit confirmation.
 *
 * The suite needs `pnpm infra:up` (MinIO and PostgreSQL) and a migrated
 * database: `storage_tombstone` is the gate the whole job turns on, and
 * mocking it away would test the mock.
 */

// === harness =============================================================

const databaseUrl = process.env.DATABASE_URL;

const shortLivedClient = (): postgres.Sql => postgres(databaseUrl, { max: 1, prepare: false });

describe.skipIf(!(await databaseReachable(databaseUrl)))('tenant purge', () => {
  let moduleRef: TestingModule;
  let driver: ObjectStorageService;
  let store: S3RepositoryStore;
  let client: postgres.Sql;
  let database: ReturnType<typeof drizzle<typeof schema>>;
  const owners: string[] = [];

  /** A tenant holding one repository (manifest + two packs) and one LFS object. */
  const seedTenant = async (): Promise<{ locator: RepositoryLocator; objects: number; bytes: number }> => {
    const locator = repositoryLocator({
      ownerId: testUserId(`user-w6p-${randomBytes(6).toString('hex')}`),
      projectId: testRepositoryId(`proj-${randomBytes(6).toString('hex')}`),
    });
    owners.push(locator.ownerId);

    for (const name of ['pack-a', 'pack-b']) {
      const body = new Uint8Array(new ArrayBuffer(16));
      // oxlint-disable-next-line no-await-in-loop -- two fixture objects, written in order
      await store.putObject(locator, `packs/${name}-${randomBytes(4).toString('hex')}.pack`, body, {
        contentLength: body.byteLength,
        sha256: createHash('sha256').update(body).digest('base64'),
      });
    }

    const manifest = succeedManifest(undefined, { refs: {}, packs: [], committedBy: 'seed' });
    await store.commitManifest(locator, encodeManifest(manifest), 'absent');

    const lfs = new Uint8Array(new ArrayBuffer(8));
    await driver.putBlob({
      namespace: 'tenants',
      key: `${locator.ownerId}/lfs/${locator.projectId}/objects/${randomBytes(8).toString('hex')}`,
      body: lfs,
      contentType: 'application/octet-stream',
      tier: 'private',
    });

    // Two packs of 16 bytes, one manifest and one 8-byte LFS object.
    const listed = await objectsWithBytes(locator.ownerId);
    return { locator, objects: listed.length, bytes: listed.reduce((total, object) => total + object.bytes, 0) };
  };

  const seedTombstone = async (ownerId: string, args: { purgeAfter: Date; erasure?: boolean }): Promise<void> => {
    await database
      .insert(storageTombstone)
      .values({ ownerId, purgeAfter: args.purgeAfter, erasure: args.erasure ?? false });
  };

  const objectsWithBytes = async (ownerId: string): Promise<Array<{ key: string; bytes: number }>> => {
    const listed: Array<{ key: string; bytes: number }> = [];
    for await (const object of driver.listObjects({
      namespace: 'tenants',
      keyPrefix: `${ownerId}/`,
      tier: 'private',
    })) {
      listed.push({ key: object.key, bytes: object.bytes });
    }
    return listed.sort((left, right) => (left.key < right.key ? -1 : 1));
  };

  const objectsUnder = async (ownerId: string): Promise<string[]> => {
    const listed = await objectsWithBytes(ownerId);
    return listed.map((object) => object.key);
  };

  const tombstoneRow = async (ownerId: string): Promise<typeof storageTombstone.$inferSelect | undefined> =>
    database.query.storageTombstone.findFirst({ where: eq(storageTombstone.ownerId, ownerId) });

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ validate: getEnvironment, isGlobal: true }), StorageModule],
    }).compile();

    driver = moduleRef.get(ObjectStorageService);
    assertDestructiveTestBucketAllowed(driver.bucketFor('private'), 'the W6 purge suite');
    store = new S3RepositoryStore(driver);
    client = shortLivedClient();
    database = drizzle(client, { schema });
  }, 60_000);

  afterAll(async () => {
    await Promise.all(
      owners.map(async (ownerId) =>
        driver.deleteEntirePrefixForPurgeJob({ namespace: 'tenants', keyPrefix: `${ownerId}/`, tier: 'private' }),
      ),
    );
    if (owners.length > 0) {
      await database.delete(storageTombstone).where(inArray(storageTombstone.ownerId, owners));
      await database.delete(user).where(inArray(user.id, owners));
    }
    await client.end();
  }, 60_000);

  it('should remove every prefix of a tenant whose window has passed', async () => {
    const { locator, objects } = await seedTenant();
    await seedTombstone(locator.ownerId, { purgeAfter: new Date(Date.now() - 1000) });

    const outcomes = await purgeTombstonedTenants({ database, driver, ownerIds: owners });

    const outcome = outcomes.find((candidate) => candidate.ownerId === locator.ownerId);
    expect(outcome?.status).toBe('purged');
    expect(outcome?.plan?.objects).toBe(objects);
    expect(await objectsUnder(locator.ownerId)).toStrictEqual([]);
  }, 120_000);

  it('should still remove the objects under a key segment that is not a repository id, fencing only the others', async () => {
    const { locator, objects } = await seedTenant();
    const stray = `${locator.ownerId}/repos/not.an.id/manifest`;
    await driver.putBlob({
      namespace: 'tenants',
      key: stray,
      body: new Uint8Array(new ArrayBuffer(4)),
      contentType: 'application/octet-stream',
      tier: 'private',
    });
    await seedTombstone(locator.ownerId, { purgeAfter: new Date(Date.now() - 1000) });

    const outcomes = await purgeTombstonedTenants({ database, driver, ownerIds: owners });

    const outcome = outcomes.find((candidate) => candidate.ownerId === locator.ownerId);
    expect(outcome?.status).toBe('purged');
    expect(outcome?.plan?.objects).toBe(objects + 1);
    expect(outcome?.plan?.projectIds).toStrictEqual([locator.projectId]);
    expect(await objectsUnder(locator.ownerId)).toStrictEqual([]);
  }, 120_000);

  it('should record what it removed on the tombstone row', async () => {
    const { locator, bytes } = await seedTenant();
    await seedTombstone(locator.ownerId, { purgeAfter: new Date(Date.now() - 1000) });

    await purgeTombstonedTenants({ database, driver, ownerIds: owners });

    const row = await tombstoneRow(locator.ownerId);
    expect(row?.purgedAt).toBeInstanceOf(Date);
    expect(row?.purgedObjects).toBe(4);
    expect(row?.purgedBytes).toBe(bytes);
    expect(await objectsUnder(locator.ownerId)).toStrictEqual([]);
  }, 120_000);

  it('should leave a tenant whose window has not passed untouched', async () => {
    const { locator } = await seedTenant();
    await seedTombstone(locator.ownerId, { purgeAfter: new Date(Date.now() + 60_000) });
    const before = await objectsUnder(locator.ownerId);

    const outcomes = await purgeTombstonedTenants({ database, driver, ownerIds: owners });

    expect(outcomes.some((candidate) => candidate.ownerId === locator.ownerId)).toBe(false);
    expect(await objectsUnder(locator.ownerId)).toStrictEqual(before);
  }, 120_000);

  it('should purge a verified erasure immediately, before its window', async () => {
    const { locator } = await seedTenant();
    await seedTombstone(locator.ownerId, { purgeAfter: new Date(Date.now() + 60_000), erasure: true });

    await purgeTombstonedTenants({ database, driver, ownerIds: owners });

    expect(await objectsUnder(locator.ownerId)).toStrictEqual([]);
  }, 120_000);

  it('should refuse a tenant above the object bound without an explicit confirmation', async () => {
    const { locator } = await seedTenant();
    await seedTombstone(locator.ownerId, { purgeAfter: new Date(Date.now() - 1000) });
    const before = await objectsUnder(locator.ownerId);

    const outcomes = await purgeTombstonedTenants({ database, driver, ownerIds: owners, objectBound: 1 });

    expect(outcomes.find((candidate) => candidate.ownerId === locator.ownerId)?.status).toBe('refused');
    expect(await objectsUnder(locator.ownerId)).toStrictEqual(before);
  }, 120_000);

  it('should purge above the bound once that owner is confirmed', async () => {
    const { locator } = await seedTenant();
    await seedTombstone(locator.ownerId, { purgeAfter: new Date(Date.now() - 1000) });

    const outcomes = await purgeTombstonedTenants({
      database,
      driver,
      ownerIds: owners,
      objectBound: 1,
      confirmOwnerId: locator.ownerId,
    });

    expect(outcomes.find((candidate) => candidate.ownerId === locator.ownerId)?.status).toBe('purged');
    expect(await objectsUnder(locator.ownerId)).toStrictEqual([]);
  }, 120_000);

  it('should plan without deleting under a dry run', async () => {
    const { locator, objects } = await seedTenant();
    await seedTombstone(locator.ownerId, { purgeAfter: new Date(Date.now() - 1000) });
    const before = await objectsUnder(locator.ownerId);

    const outcomes = await purgeTombstonedTenants({ database, driver, ownerIds: owners, dryRun: true });

    const outcome = outcomes.find((candidate) => candidate.ownerId === locator.ownerId);
    expect(outcome?.status).toBe('planned');
    expect(outcome?.plan?.objects).toBe(objects);
    expect(outcome?.plan?.prefixes).toStrictEqual([`${locator.ownerId}/repos/`, `${locator.ownerId}/lfs/`]);
    expect(await objectsUnder(locator.ownerId)).toStrictEqual(before);
  }, 120_000);

  it('should tombstone every manifest while its bytes are still present', async () => {
    const { locator } = await seedTenant();
    await seedTombstone(locator.ownerId, { purgeAfter: new Date(Date.now() - 1000) });
    const observed: Array<{ ownerId: string; projectId: string; objects: number }> = [];

    // The fence only helps an in-flight lease if it lands *before* the bytes go
    // (NI12), so the wrapper records what the store still held at that moment.
    const fencing: RepositoryStore = {
      capabilities: store.capabilities,
      readManifest: async (target) => store.readManifest(target),
      // oxlint-disable-next-line max-params -- the port's putObject signature, delegated verbatim
      putObject: async (target, key, body, options) => store.putObject(target, key, body, options),
      getObject: async (target, key, range) => store.getObject(target, key, range),
      listObjects: (target, prefix) => store.listObjects(target, prefix),
      deleteObjects: async (target, keys) => store.deleteObjects(target, keys),
      commitManifest: async (target, next, expected) => {
        const present = await objectsUnder(target.ownerId);
        observed.push({ ownerId: target.ownerId, projectId: target.projectId, objects: present.length });
        return store.commitManifest(target, next, expected);
      },
    };

    await purgeTombstonedTenants({ database, driver, ownerIds: owners, store: fencing });

    expect(observed.filter((entry) => entry.ownerId === locator.ownerId)).toStrictEqual([
      { ownerId: locator.ownerId, projectId: locator.projectId, objects: 4 },
    ]);
    expect(await objectsUnder(locator.ownerId)).toStrictEqual([]);
  }, 120_000);

  it('should skip a tombstoned owner whose user row is still live', async () => {
    const { locator } = await seedTenant();
    await database
      .insert(user)
      .values({ id: locator.ownerId, name: 'Live owner', email: `${locator.ownerId}@example.invalid` });
    await seedTombstone(locator.ownerId, { purgeAfter: new Date(Date.now() - 1000) });
    const before = await objectsUnder(locator.ownerId);

    const outcomes = await purgeTombstonedTenants({ database, driver, ownerIds: owners });

    expect(outcomes.find((candidate) => candidate.ownerId === locator.ownerId)?.status).toBe('live-owner');
    expect(await objectsUnder(locator.ownerId)).toStrictEqual(before);
    const row = await tombstoneRow(locator.ownerId);
    expect(row?.purgedAt).toBeNull();
  }, 120_000);

  it('should refuse an owner id that is not a storable identifier', async () => {
    const ownerId = 'not.a.storable.id';
    owners.push(ownerId);
    const body = new Uint8Array(new ArrayBuffer(8));
    await driver.putBlob({
      namespace: 'tenants',
      key: `${ownerId}/repos/proj/packs/pack.pack`,
      body,
      contentType: 'application/octet-stream',
      tier: 'private',
    });
    await seedTombstone(ownerId, { purgeAfter: new Date(Date.now() - 1000) });

    const outcomes = await purgeTombstonedTenants({ database, driver, ownerIds: owners });

    expect(outcomes.find((candidate) => candidate.ownerId === ownerId)?.status).toBe('refused');
    expect(await objectsUnder(ownerId)).toHaveLength(1);
  }, 120_000);

  it('should cap an oversized plan without losing totals and fence all repositories when explicitly confirmed', async () => {
    const { locator } = await seedTenant();
    const second = 'proj-second';
    await driver.putBlob({
      namespace: 'tenants',
      key: `${locator.ownerId}/repos/${second}/packs/fixture`,
      body: Uint8Array.of(1, 2, 3),
      contentType: 'application/octet-stream',
      tier: 'private',
    });
    await seedTombstone(locator.ownerId, { purgeAfter: new Date(0) });
    const before = await objectsWithBytes(locator.ownerId);
    const commit = vi.spyOn(store, 'commitManifest');
    const remove = vi.spyOn(driver, 'deleteBlobs');
    try {
      const refused = await purgeTombstonedTenants({
        database,
        driver,
        store,
        ownerIds: [locator.ownerId],
        objectBound: 1,
      });
      expect(refused[0]?.status).toBe('refused');
      expect(refused[0]?.plan?.projectIds).toHaveLength(1);
      expect(refused[0]?.plan?.projectIdsTruncated).toBe(true);
      expect(refused[0]?.plan?.objects).toBe(before.length);
      expect(refused[0]?.plan?.bytes).toBe(before.reduce((sum, object) => sum + object.bytes, 0));
      expect(commit).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      const confirmed = await purgeTombstonedTenants({
        database,
        driver,
        store,
        ownerIds: [locator.ownerId],
        objectBound: 1,
        confirmOwnerId: locator.ownerId,
      });
      expect(confirmed[0]?.status).toBe('purged');
      expect(confirmed[0]?.plan?.projectIdsTruncated).toBe(false);
      expect(commit.mock.calls.map(([target]) => target.projectId).sort()).toEqual([locator.projectId, second].sort());
      expect(Math.max(...commit.mock.invocationCallOrder)).toBeLessThan(Math.min(...remove.mock.invocationCallOrder));
      expect(await objectsUnder(locator.ownerId)).toEqual([]);
    } finally {
      commit.mockRestore();
      remove.mockRestore();
    }
  }, 120_000);

  // 70,000 tombstones against the shared Postgres: about 60 s alone, nearly twice that beside the other API projects.
  it('should page more than the SQL parameter limit of live tombstones and reach a later eligible owner', async () => {
    const prefix = `backlog-${randomBytes(6).toString('hex')}`;
    const ids = Array.from({ length: 70_000 }, (_, index) => `${prefix}-${String(index).padStart(5, '0')}`);
    const eligible = `${prefix}-z`;
    const selected = [...ids, eligible];
    try {
      // One statement per table: the backlog is the subject, not hundreds of fixture round trips.
      await database.execute(sql`
        insert into ${user} (id, name, email)
        select id, 'Backlog control', id || '@example.invalid'
        from (
          select ${prefix}::text || '-' || lpad(index::text, 5, '0') as id
          from generate_series(0, ${ids.length - 1}::integer) as index
        ) as backlog
      `);
      await database.execute(sql`
        insert into ${storageTombstone} (owner_id, purge_after)
        select ${prefix}::text || '-' || lpad(index::text, 5, '0'), to_timestamp(0)
        from generate_series(0, ${ids.length - 1}::integer) as index
        union all
        select ${eligible}::text, to_timestamp(0)
      `);
      let live = 0;
      let purged = 0;
      for await (const outcome of streamTombstonedTenants({ database, driver, store, ownerIds: selected })) {
        if (outcome.status === 'live-owner') {
          live += 1;
        }
        if (outcome.ownerId === eligible && outcome.status === 'purged') {
          purged += 1;
        }
      }
      expect(live).toBe(70_000);
      expect(purged).toBe(1);
      const purgedRow = await tombstoneRow(eligible);
      const liveRow = await tombstoneRow(ids[0]!);
      expect(purgedRow?.purgedAt).toBeInstanceOf(Date);
      expect(liveRow?.purgedAt).toBeNull();
    } finally {
      await database.execute(sql`delete from ${storageTombstone} where owner_id like ${prefix}::text || '-%'`);
      await database.execute(sql`delete from ${user} where id like ${prefix}::text || '-%'`);
    }
  }, 300_000);

  it('should bound the default plan at the charter constant', () => {
    expect(maxPurgeObjectsWithoutConfirmation).toBe(10_000);
  });

  /* D31, that no application module calls prefix deletion, is `apps/api/app/maintenance-isolation.test.ts`. */
});
