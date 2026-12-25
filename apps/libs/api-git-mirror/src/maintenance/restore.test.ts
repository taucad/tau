import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { Database, OwnerLockTransaction } from '@taucad/api-database/owner-lock';
import { getEnvironment } from '@taucad/api-core';
import { assertDestructiveTestBucketAllowed } from '@taucad/api-object-storage/testing/destructive-test-bucket-guard';
import { ObjectStorageService } from '@taucad/api-object-storage';
import { StorageModule } from '@taucad/api-object-storage/module';
import { commitLease, commitTombstone } from '@taucad/api-git-core/store/commit';
import { hydrateLease } from '@taucad/api-git-core/store/lease';
import { repositoryLocator } from '@taucad/api-git-core/store/locator';
import { decodeManifest } from '@taucad/api-git-core/store/manifest';
import type { Manifest } from '@taucad/api-git-core/store/manifest';
import {
  incompressibleClient,
  largePackMebibytes,
  measureGrowth,
  mebibytes,
  recordMeasurement,
  streamedGrowthBoundMebibytes,
} from '@taucad/api-git-core/store/pack-memory.fixture';
import type { RepositoryLocator, RepositoryStore } from '@taucad/api-git-core/store/port';
import { S3RepositoryStore } from '@taucad/api-git-core/store/s3-repository-store';
import { restoreRepository } from '#maintenance/restore.js';
import { testRepositoryId } from '@taucad/api-git-core/testing/project-repository-id.fixture';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import { exampleId } from '@taucad/ids/testing';
import { storageAccountIdSchema } from '@taucad/api-object-storage/storage-ids';

/**
 * S6/S10, proven locally: a repository is rebuilt into the primary from a
 * manifest and the packs it names held in a **second bucket alone**, with a
 * fresh incarnation and a higher generation, and the primary's own bytes are
 * never removed. The same code DG1 points at B2; only the source account
 * changes.
 *
 * The source bucket is `tau-content-restore` on the same local MinIO. W8 adds
 * it to `infra/docker-compose.yml`'s bootstrap; until then this suite creates
 * it, which is idempotent.
 */

// === harness =============================================================

// The storage-only suite uses an active lifecycle; deletion refusal has its own database test.
vi.mock('@taucad/api-database/project-lifecycle', () => ({ assertActiveProjectLocked: async () => undefined }));
const database = mock<Database>();
database.transaction.mockImplementation(async (run) => run(mock<OwnerLockTransaction>()));

const restoreBucket = 'tau-content-restore';

const scratchDirectories: string[] = [];

const scratch = (label: string): string => {
  const directory = mkdtempSync(path.join(tmpdir(), `tau-w6-${label}-`));
  scratchDirectories.push(directory);
  return directory;
};

/* eslint-disable @typescript-eslint/naming-convention -- process environment names */
const admitted = (): NodeJS.ProcessEnv => {
  const environment: Record<string, string> = {
    PATH: process.env['PATH'] ?? '/usr/bin:/bin',
    HOME: tmpdir(),
    LANG: 'C',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    TAU_GIT_PUSH_ADMITTED: '1',
  };
  return environment as NodeJS.ProcessEnv;
};
/* eslint-enable @typescript-eslint/naming-convention -- end of the process environment map */

// A developer's global git config (e.g. `commit.gpgsign`) must not reach fixture commits: signing
// through a busy gpg-agent fails intermittently under parallel test load.
/* eslint-disable @typescript-eslint/naming-convention -- process environment names */
const isolatedGit = {
  PATH: process.env['PATH'] ?? '/usr/bin:/bin',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
} as unknown as NodeJS.ProcessEnv;
/* eslint-enable @typescript-eslint/naming-convention -- end of the process environment map */

const git = (cwd: string, ...args: readonly string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: isolatedGit });

/** A client repository with `main` and an annotated tag, the shape a Tau project pushes. */
const newClient = (): { directory: string; revise: (n: number) => void } => {
  const directory = scratch('client');
  git(directory, 'init', '--quiet', '--initial-branch=main', '.');
  git(directory, 'config', 'user.name', 'W6');
  git(directory, 'config', 'user.email', 'w6@tau.test');
  const revise = (n: number): void => {
    writeFileSync(path.join(directory, 'main.scad'), `cube(${String(n)});\n`);
    git(directory, 'add', '.');
    git(directory, 'commit', '--quiet', '-m', `rev ${String(n)}`);
  };
  revise(1);
  git(directory, 'tag', '-a', 'v1', '-m', 'v1');
  return { directory, revise };
};

describe('repository restore from a second bucket', () => {
  let moduleRef: TestingModule;
  let primaryDriver: ObjectStorageService;
  let sourceDriver: ObjectStorageService;
  let primary: S3RepositoryStore;
  let source: S3RepositoryStore;
  const written: RepositoryLocator[] = [];

  const newRepository = (): RepositoryLocator => {
    const locator = repositoryLocator({
      ownerId: testUserId(`user-w6-${randomBytes(6).toString('hex')}`),
      projectId: testRepositoryId(`proj-${randomBytes(6).toString('hex')}`),
    });
    written.push(locator);
    return locator;
  };

  /** Pushes `client` into a lease over `store` and commits it, as the write path does. */
  const pushAndCommit = async (store: S3RepositoryStore, locator: RepositoryLocator, client: string): Promise<void> => {
    const lease = await hydrateLease({ store, locator, parentDirectory: scratch('lease') });
    try {
      execFileSync('git', ['push', lease.directory, 'main', 'v1'], {
        cwd: client,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: admitted(),
      });
      await commitLease({ store, lease, committedBy: 'user_w6' });
    } finally {
      await lease.dispose();
    }
  };

  const readManifest = async (store: S3RepositoryStore, locator: RepositoryLocator): Promise<Manifest | undefined> => {
    const read = await store.readManifest(locator);
    return read === undefined ? undefined : decodeManifest(read.manifest);
  };

  const packKeys = async (store: S3RepositoryStore, locator: RepositoryLocator): Promise<string[]> => {
    const keys: string[] = [];
    for await (const object of store.listObjects(locator, 'packs/')) {
      keys.push(object.key);
    }
    return keys.sort();
  };

  /** `for-each-ref` over a lease hydrated from `store`, plus a strict fsck. */
  const hydrateAndVerify = async (store: S3RepositoryStore, locator: RepositoryLocator): Promise<string> => {
    const lease = await hydrateLease({ store, locator, parentDirectory: scratch('verify') });
    try {
      git(lease.directory, 'fsck', '--strict', '--no-progress');
      return git(lease.directory, 'for-each-ref', '--format=%(refname) %(objectname) %(*objectname)');
    } finally {
      await lease.dispose();
    }
  };

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ validate: getEnvironment, isGlobal: true }), StorageModule],
    }).compile();

    primaryDriver = moduleRef.get(ObjectStorageService);
    assertDestructiveTestBucketAllowed(primaryDriver.bucketFor('private'), 'the W6 restore suite');

    const client = new S3Client({
      region: primaryDriver.account.region,
      endpoint: primaryDriver.account.endpoint,
      forcePathStyle: primaryDriver.account.forcePathStyle,
      credentials: primaryDriver.account.credentials,
    });
    try {
      // eslint-disable-next-line @typescript-eslint/naming-convention -- the S3 wire shape
      await client.send(new CreateBucketCommand({ Bucket: restoreBucket }));
    } catch {
      // Already there: the bucket is the suite's precondition, not its subject.
    } finally {
      client.destroy();
    }

    sourceDriver = primaryDriver.forAccount({
      ...primaryDriver.account,
      id: exampleId(storageAccountIdSchema, 'tau-restore-source'),
      bucket: restoreBucket,
    });
    primary = new S3RepositoryStore(primaryDriver);
    source = new S3RepositoryStore(sourceDriver);
  }, 60_000);

  afterAll(async () => {
    /*
     * The primary is an allowlisted disposable bucket, so its prefixes go in one
     * call. `tau-content-restore` is allowlisted too since W8 (compose creates
     * it), but the source side stays cleaned key by key through the port: the
     * suite proves restore reads through the port alone, and the cleanup should
     * not depend on a prefix delete the port does not expose.
     */
    await Promise.all(
      written.map(async (locator) =>
        primaryDriver.deleteEntirePrefixForPurgeJob({
          namespace: 'tenants',
          keyPrefix: `${locator.ownerId}/`,
          tier: 'private',
        }),
      ),
    );
    await Promise.all(
      written.map(async (locator) => {
        const keys = ['manifest.json', ...(await packKeys(source, locator))];
        await source.deleteObjects(locator, keys);
      }),
    );
    for (const directory of scratchDirectories) {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it('should rebuild a repository into an empty primary from the source bucket alone', async () => {
    const locator = newRepository();
    const client = newClient();
    await pushAndCommit(source, locator, client.directory);
    const sourceManifest = await readManifest(source, locator);

    const result = await restoreRepository({ database, source, primary, locator, operator: 'rifont' });

    expect(await readManifest(primary, locator)).toStrictEqual(result.manifest);
    expect(result.manifest.generation).toBe((sourceManifest?.generation ?? 0) + 1);
    expect(result.manifest.incarnation).not.toBe(sourceManifest?.incarnation);
    expect(result.manifest.committedBy).toBe('restore:rifont');
    expect(result.manifest.earlierPushes).toBeNull();
    expect(result.manifest.refs).toStrictEqual(sourceManifest?.refs);
    expect(await hydrateAndVerify(primary, locator)).toBe(await hydrateAndVerify(source, locator));
  }, 120_000);

  it('should roll a populated primary forward without deleting its own bytes', async () => {
    const locator = newRepository();
    const sourceClient = newClient();
    sourceClient.revise(2);
    sourceClient.revise(3);
    await pushAndCommit(source, locator, sourceClient.directory);
    const sourceManifest = await readManifest(source, locator);

    const primaryClient = newClient();
    await pushAndCommit(primary, locator, primaryClient.directory);
    const before = await readManifest(primary, locator);
    const bytesBefore = await packKeys(primary, locator);

    const result = await restoreRepository({ database, source, primary, locator, operator: 'rifont' });

    expect(result.manifest.generation).toBe(Math.max(before?.generation ?? 0, sourceManifest?.generation ?? 0) + 1);
    expect(result.manifest.incarnation).not.toBe(before?.incarnation);
    expect(result.manifest.incarnation).not.toBe(sourceManifest?.incarnation);
    expect(result.manifest.refs).toStrictEqual(sourceManifest?.refs);
    // The primary's superseded packs are still there: restore never deletes (NI4).
    expect(await packKeys(primary, locator)).toStrictEqual(expect.arrayContaining(bytesBefore));
    // And they are marked retired, so they get the retention window rather than the orphan threshold.
    const markers: string[] = [];
    for await (const object of primary.listObjects(locator, 'retired/')) {
      markers.push(object.key);
    }
    expect(markers.map((key) => key.replace(/^retired\/\d+-/u, 'packs/')).sort()).toStrictEqual(
      (before?.packs ?? []).map((pack) => pack.key).sort(),
    );
    expect(await hydrateAndVerify(primary, locator)).toBe(await hydrateAndVerify(source, locator));
  }, 120_000);

  it('should write the restored packs under fresh keys the source never used', async () => {
    const locator = newRepository();
    await pushAndCommit(source, locator, newClient().directory);
    const sourceManifest = await readManifest(source, locator);

    const result = await restoreRepository({ database, source, primary, locator, operator: 'rifont' });

    const sourceKeys = new Set((sourceManifest?.packs ?? []).map((pack) => pack.key));
    const primaryKeys = new Set(await packKeys(primary, locator));
    for (const pack of result.manifest.packs) {
      expect(sourceKeys.has(pack.key)).toBe(false);
      // W2's committer stores an index beside every pack, so the restore carries it.
      expect(pack.indexStored).toBe(true);
      expect(primaryKeys.has(`${pack.key.slice(0, -'.pack'.length)}.idx`)).toBe(true);
    }
  }, 120_000);

  it('should refuse a source pack whose bytes do not match its key', async () => {
    const locator = newRepository();
    await pushAndCommit(source, locator, newClient().directory);
    const sourceManifest = await readManifest(source, locator);
    const corrupted = sourceManifest?.packs[0]?.key ?? '';
    const body = new Uint8Array(new ArrayBuffer(32));

    await sourceDriver.putBlob({
      namespace: 'tenants',
      key: `${locator.ownerId}/repos/${locator.projectId}/${corrupted}`,
      body,
      contentType: 'application/octet-stream',
      tier: 'private',
      checksumSha256: createHash('sha256').update(body).digest('base64'),
    });

    await expect(restoreRepository({ database, source, primary, locator, operator: 'rifont' })).rejects.toThrow(
      corrupted,
    );
    expect(await readManifest(primary, locator)).toBeUndefined();
  }, 120_000);

  it('should refuse a source that answers the upload read with bytes other than the ones it verified', async () => {
    const locator = newRepository();
    await pushAndCommit(source, locator, newClient().directory);
    const sourceManifest = await readManifest(source, locator);
    const packKey = sourceManifest?.packs[0]?.key ?? '';
    let reads = 0;
    // The first read is the verified one; the second, which is uploaded, has one byte flipped.
    const shifting: RepositoryStore = {
      capabilities: source.capabilities,
      readManifest: async (target) => source.readManifest(target),
      commitManifest: async (target, next, expected) => source.commitManifest(target, next, expected),
      // oxlint-disable-next-line max-params -- the port's own signature
      putObject: async (target, key, body, options) => source.putObject(target, key, body, options),
      getObject: async (target, key, range) => {
        const stream = await source.getObject(target, key, range);
        if (key !== packKey) {
          return stream;
        }
        reads += 1;
        if (reads === 1) {
          return stream;
        }
        const chunks: Array<Uint8Array<ArrayBuffer>> = [];
        for await (const chunk of stream) {
          chunks.push(chunk as Uint8Array<ArrayBuffer>);
        }
        const bytes = new Uint8Array(Buffer.concat(chunks));
        bytes[0] = ((bytes[0] ?? 0) + 1) % 256;
        return Readable.from([bytes]);
      },
      listObjects: (target, prefix) => source.listObjects(target, prefix),
      deleteObjects: async (target, keys) => source.deleteObjects(target, keys),
    };

    await expect(
      restoreRepository({ database, source: shifting, primary, locator, operator: 'rifont' }),
    ).rejects.toThrow();

    expect(reads).toBe(2);
    expect(await readManifest(primary, locator)).toBeUndefined();
    expect(await packKeys(primary, locator)).toStrictEqual([]);
  }, 120_000);

  it(`should restore a ${String(largePackMebibytes)} MiB pack with retained memory growth under ${String(streamedGrowthBoundMebibytes)} MiB`, async () => {
    const locator = newRepository();
    await pushAndCommit(source, locator, incompressibleClient(scratch('large-client'), largePackMebibytes));
    const sourceManifest = await readManifest(source, locator);

    const { result, growth } = await measureGrowth(async () =>
      restoreRepository({ database, source, primary, locator, operator: 'rifont' }),
    );
    recordMeasurement(
      `da4 restore pack=${String(largePackMebibytes)}MiB retained heap+arrayBuffers peak growth=${mebibytes(growth.heapAndBuffers)}MiB rss peak growth=${mebibytes(growth.rss)}MiB`,
    );

    expect(result.manifest.refs).toStrictEqual(sourceManifest?.refs);
    expect(growth.heapAndBuffers).toBeLessThan(streamedGrowthBoundMebibytes * 1024 * 1024);
    const restored = await packKeys(primary, locator);
    expect(restored.filter((key) => key.endsWith('.pack'))).toHaveLength(1);
  }, 600_000);

  it('should refuse to restore over a tombstoned primary', async () => {
    const locator = newRepository();
    await pushAndCommit(source, locator, newClient().directory);
    const primaryClient = newClient();
    await pushAndCommit(primary, locator, primaryClient.directory);
    await commitTombstone({ store: primary, locator, committedBy: 'test' });

    await expect(restoreRepository({ database, source, primary, locator, operator: 'rifont' })).rejects.toThrow(
      /tombstoned/u,
    );
  }, 120_000);
});
