import process from 'node:process';
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { eq, inArray } from 'drizzle-orm';
import { Redis } from 'ioredis';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { entitlementsFromTier } from '@taucad/billing';
import type { DatabaseService } from '@taucad/api-database';
import { databaseReachable } from '@taucad/api-database/testing/database-reachable';
import { databaseServiceOn } from '@taucad/api-database/testing/together';
import { project, projectCollaborator, projectGit, user } from '@taucad/api-database/schema';
import { OwnerInFlightGate } from '@taucad/api-git-core/admission/owner-in-flight';
import {
  developmentPublicKeysJson,
  developmentSigningKeyJson,
} from '@taucad/api-git-core/forwarding/contract/development-keys';
import { parsePublicKeys, parseSigningKey } from '@taucad/api-git-core/forwarding/contract/keys';
import { signReceipt } from '@taucad/api-git-core/forwarding/contract/receipt';
import type { GitExecutor } from '@taucad/api-git-core/forwarding/git-executor';
import { redisPendingRecords } from '@taucad/api-git-core/forwarding/pending-records';
import type { PendingRecords } from '@taucad/api-git-core/forwarding/pending-records';
import { memoryReceiptLedger } from '@taucad/api-git-core/forwarding/receipt-ledger';
import { storageMigrationIdSchema } from '@taucad/api-git-core/git-ids';
import { repositoryIdOfProject } from '@taucad/api-git-core/project-repository-id';
import { MemoryInFlightRegistry } from '@taucad/api-git-core/routing/in-flight';
import { RouteCache } from '@taucad/api-git-core/routing/route-cache';
import { RepositoryRouteGuard } from '@taucad/api-git-core/routing/route-guard';
import { freezeRoute, readRoute, unfreezeRoute } from '@taucad/api-git-core/routing/route-table';
import { encodeManifest, succeedManifest } from '@taucad/api-git-core/store/manifest';
import type { Manifest } from '@taucad/api-git-core/store/manifest';
import type { RepositoryStore } from '@taucad/api-git-core/store/port';
import { ShutdownService } from '@taucad/api-lifecycle/shutdown';
import type { ObjectStorageService } from '@taucad/api-object-storage';
import { ProjectAccessService } from '@taucad/api-projects/collaboration/project-access.service';
import type {
  CommercialEntitlements,
  CommercialEntitlementsService,
} from '@taucad/api-projects/entitlements/commercial-entitlements';
import type { PublicationRateLimiterService } from '@taucad/api-redis';
import { exampleId } from '@taucad/ids/testing';
import { generateProjectId } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { testUserId } from '@taucad/types/testing/user-id.fixture';
import type { UserId } from '@taucad/types/user-id';
import type { DurableEventsService } from '#api/durable-events/durable-events.service.js';
import { DeriveScheduler } from '#api/git/forwarding/derive-scheduler.js';
import { GitRepositoryService } from '#api/git/git.service.js';

/**
 * A push is answered before it is recorded, and a request's reads start before its sign-in ends (Git persistence
 * W11). Against a real database and a real Redis: what each shortcut must not change is what is asserted here.
 */

const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
const suffix = randomBytes(5).toString('hex');
const people = {
  owner: testUserId(`user_first_owner-${suffix}`),
  reader: testUserId(`user_first_reader-${suffix}`),
  stranger: testUserId(`user_first_stranger-${suffix}`),
};
const receiptKey = parseSigningKey(developmentSigningKeyJson('receipt'), 'receipt');
const digest = (bytes: Uint8Array<ArrayBuffer>) => createHash('sha256').update(bytes).digest('hex');

const redisReachable = async (): Promise<boolean> => {
  const probe = new Redis(redisUrl, { lazyConnect: true, retryStrategy: () => null });
  probe.on('error', () => undefined);
  try {
    await probe.connect();
    return true;
  } catch {
    return false;
  } finally {
    probe.disconnect();
  }
};

/** A promise and what settles it. */
const gate = () => Promise.withResolvers<void>();
const isPending = async (work: Promise<unknown>): Promise<boolean> => {
  const waited = new Promise((resolve) => {
    setTimeout(resolve, 60, 'pending');
  });
  return (await Promise.race([work, waited])) === 'pending';
};

describe.skipIf(!(await databaseReachable(databaseUrl)) || !(await redisReachable()))('answering a push first', () => {
  const client = postgres(databaseUrl, { max: 3, prepare: true });
  const redis = new Redis(redisUrl);
  const databaseService = databaseServiceOn(client);
  const { database } = databaseService;
  const marks = redisPendingRecords(redis);
  let projectId: ProjectId;
  let registry: MemoryInFlightRegistry;
  let shutdown: ShutdownService;
  /** What the store holds, and what its next reads wait for. */
  let stored: Uint8Array<ArrayBuffer>;
  let storeGate: Promise<void> | undefined;
  const readManifest = vi.fn<RepositoryStore['readManifest']>();
  const announced = vi.fn();
  let slots: number;

  const manifestAt = (generation: number, tagged: boolean): Manifest => ({
    ...succeedManifest(undefined, {
      refs: {
        // eslint-disable-next-line @typescript-eslint/naming-convention -- ref names
        'refs/heads/main': { oid: String(generation).repeat(40).slice(0, 40) },
        // eslint-disable-next-line @typescript-eslint/naming-convention -- ref names
        ...(tagged ? { 'refs/tags/v1': { oid: 'f'.repeat(40) } } : {}),
      },
      packs: [{ key: `packs/${randomBytes(20).toString('hex')}.pack`, bytes: generation * 100, indexStored: true }],
      committedBy: people.owner,
    }),
    generation,
  });

  const receiptOf = (bytes: Uint8Array<ArrayBuffer>, manifest: Manifest, kind: 'commit' | 'repair'): string =>
    signReceipt(
      {
        rid: randomBytes(16).toString('hex'),
        kind,
        owner: people.owner,
        project: repositoryIdOfProject(projectId),
        generation: manifest.generation,
        incarnation: manifest.incarnation,
        manifestSha256: digest(bytes),
        movedRefs: [{ ref: 'refs/heads/main', after: manifest.refs['refs/heads/main']?.oid }],
        materializedTags: [],
        reachableLfsOids: [],
      },
      { key: receiptKey },
    );

  /** Tau-storage: each push stores the next generation; a derive answers from what is stored. */
  let generation: number;
  let current: Manifest;
  let pushesTag: boolean;
  const executor = {
    receivePack: async () => {
      generation += 1;
      current = manifestAt(generation, pushesTag);
      stored = encodeManifest(current);
      const ref = pushesTag ? 'refs/tags/v1' : 'refs/heads/main';
      return {
        report: new Uint8Array(Buffer.from(`000eunpack ok\n0019ok ${ref}\n0000`)),
        receipt: receiptOf(stored, current, 'commit'),
        bodyBytes: 100,
        historyBefore: true,
      };
    },
    derive: async () => ({ receipt: receiptOf(stored, current, 'repair') }),
  } as unknown as GitExecutor;

  const createService = (pending: PendingRecords = marks): GitRepositoryService =>
    new GitRepositoryService(
      databaseService as DatabaseService,
      mock<CommercialEntitlementsService>({
        getProjectOwnerEntitlements: async () => entitlementsFromTier('pro') as CommercialEntitlements,
      }),
      { account: { id: 'default' } } as unknown as ObjectStorageService,
      new ProjectAccessService(databaseService as DatabaseService),
      mock<RepositoryStore>({ readManifest }),
      mock<PublicationRateLimiterService>({
        consumeWindowBudget: async () => ({ allowed: true, count: 1, retryAfterSeconds: 1 }),
      }),
      mock<DurableEventsService>({ appendRevision: announced }),
      shutdown,
      undefined,
      new RepositoryRouteGuard({
        routes: new RouteCache({ load: async (id, handle = database) => readRoute(handle, id) }),
        registry,
        options: { holdMilliseconds: 2000, pollMilliseconds: 20 },
      }),
      executor,
      {
        keys: parsePublicKeys(developmentPublicKeysJson('receipt'), 'receipt'),
        ledger: memoryReceiptLedger(),
      },
      new OwnerInFlightGate({
        cap: {
          acquire: async () => {
            slots += 1;
            return {
              admitted: true,
              release: () => {
                slots -= 1;
              },
            };
          },
        },
      } as unknown as ConstructorParameters<typeof OwnerInFlightGate>[0]),
      pending,
    );
  let service: GitRepositoryService;

  const push = async (on = service) => {
    const access = await on.authorizeRequest({ projectId, userId: people.owner, mode: 'write' });
    return on.receivePack({ access, committedBy: people.owner, body: Readable.from([]), gzipped: false });
  };
  const row = async () => {
    const [held] = await database.select().from(projectGit).where(eq(projectGit.projectId, projectId));
    return held && { generation: held.generation, derived: held.derivedGeneration, bytes: held.storageBytes };
  };
  const marked = async () => {
    const held = await marks.overdue(1000, 0);
    return held.filter((mark) => mark.projectId === projectId);
  };

  beforeAll(async () => {
    await database
      .insert(user)
      .values(Object.values(people).map((id) => ({ id, name: 'First', email: `${id}@test.invalid` })));
  });
  afterAll(async () => {
    await database.delete(user).where(inArray(user.id, Object.values(people)));
    await client.end();
    redis.disconnect();
  });
  beforeEach(async () => {
    await database.delete(project).where(eq(project.ownerId, people.owner));
    projectId = generateProjectId();
    await database.insert(project).values({ id: projectId, ownerId: people.owner, name: 'first' });
    await database.insert(projectCollaborator).values({ projectId, userId: people.reader, role: 'read' });
    registry = new MemoryInFlightRegistry();
    shutdown = new ShutdownService();
    slots = 0;
    generation = 0;
    pushesTag = false;
    storeGate = undefined;
    announced.mockReset();
    readManifest.mockReset();
    readManifest.mockImplementation(async () => {
      await storeGate;
      return { manifest: stored, token: 'token' } as unknown as Awaited<ReturnType<RepositoryStore['readManifest']>>;
    });
    service = createService();
  });

  afterEach(async () => {
    const held = await marked();
    await Promise.all(held.map(async (mark) => marks.clear(mark)));
  });

  describe('the record after the answer', () => {
    it('answers while the store still holds the check, and records once it passed', async () => {
      const check = gate();
      storeGate = check.promise;

      await push();

      expect(await row()).toBeUndefined();
      expect(await marked()).toHaveLength(1);
      /* A drain and the owner's cap still count the push. */
      expect(registry.size).toBe(1);
      expect(slots).toBe(1);

      check.resolve();
      await service.settled();
      expect(await row()).toEqual({ generation: 1, derived: 1, bytes: 100 });
      expect(announced).toHaveBeenCalledTimes(1);
      expect(await marked()).toHaveLength(0);
      expect(registry.size).toBe(0);
      expect(slots).toBe(0);
    });

    it('has the project’s next request wait for it, so quota and generation are the push’s', async () => {
      const check = gate();
      storeGate = check.promise;
      await push();

      const next = service.authorizeRequest({ projectId, userId: people.owner, mode: 'write' });
      expect(await isPending(next)).toBe(true);
      check.resolve();

      const access = await next;
      expect(access.request?.derivedGeneration).toBe(1);
      expect(access.storageLimitBytes - access.remainingBytes).toBe(100);
      access.request?.release();
    });

    it('records a second push after the first', async () => {
      await push();
      await push();
      await service.settled();

      expect(await row()).toEqual({ generation: 2, derived: 2, bytes: 200 });
    });

    it('holds the answer of a push that moves a tag until it is recorded', async () => {
      pushesTag = true;
      const check = gate();
      storeGate = check.promise;

      const answer = push();
      expect(await isPending(answer)).toBe(true);
      check.resolve();
      await answer;

      expect(await row()).toMatchObject({ generation: 1, derived: 1 });
    });

    it('holds the answer when the mark is not durable', async () => {
      const unmarked = createService({ ...marks, mark: async () => undefined });
      const check = gate();
      storeGate = check.promise;

      const answer = push(unmarked);
      expect(await isPending(answer)).toBe(true);
      check.resolve();
      await answer;

      expect(await row()).toMatchObject({ generation: 1 });
    });

    it('records nothing for a receipt the stored manifest does not justify, and keeps the mark', async () => {
      readManifest.mockImplementation(
        async () =>
          ({ manifest: encodeManifest(manifestAt(1, true)), token: 'token' }) as unknown as Awaited<
            ReturnType<RepositoryStore['readManifest']>
          >,
      );

      await push();
      await service.settled();

      expect(await row()).toBeUndefined();
      expect(announced).not.toHaveBeenCalled();
      expect(await marked()).toHaveLength(1);
    });

    it('keeps a stopping process waiting for the record', async () => {
      const check = gate();
      storeGate = check.promise;
      await push();
      shutdown.stop();

      expect(await shutdown.settled(Date.now() + 50)).toBeGreaterThan(0);
      check.resolve();
      expect(await shutdown.settled(Date.now() + 5000)).toBe(0);
      expect(await row()).toMatchObject({ generation: 1 });
    });

    it('repairs a push whose process died before the record, from its mark', async () => {
      /* The dead process: its check never ends, and nothing of it is shared with the next one. */
      const never = gate();
      storeGate = never.promise;
      await push();
      storeGate = undefined;
      const survivor = createService();
      const scheduler = new DeriveScheduler(
        { background: database } as unknown as DatabaseService,
        survivor,
        undefined,
        { ...marks, overdue: async () => marked() },
      );

      await scheduler.scan({ graceSeconds: 0 });

      expect(await row()).toEqual({ generation: 1, derived: 1, bytes: 100 });
      expect(await marked()).toHaveLength(0);
    });

    it('leaves a mark alone until a push can no longer be running', async () => {
      const mark = await marks.mark(projectId);

      const overdue = await marks.overdue(1000);
      expect(overdue.filter((held) => held.projectId === projectId)).toEqual([]);
      expect(await marked()).toEqual([mark]);
      await marks.clear(mark!);
      expect(await marked()).toEqual([]);
    });
  });

  describe('reads beside sign-in', () => {
    const request = () => ({}) as unknown as IncomingMessage;
    const asking = (userId: UserId, mode: 'read' | 'write' = 'read') => ({ projectId, userId, mode });
    /** Has the service learn where the repository is, as an earlier request does. */
    const learn = async () => {
      const access = await service.authorizeRequest(asking(people.owner));
      access.request?.release();
      readManifest.mockClear();
    };

    beforeEach(() => {
      stored = encodeManifest(manifestAt(1, false));
    });

    it('hands the reads to the same caller, with the manifest', async () => {
      await learn();
      const batches = vi.spyOn(client, 'batch');
      const raw = request();
      service.startRequest(raw, asking(people.owner), true);

      const access = await service.authorizeRequest(asking(people.owner), raw);
      service.abandonRequest(raw);

      expect(batches).toHaveBeenCalledTimes(1);
      batches.mockRestore();
      expect(readManifest).toHaveBeenCalledTimes(1);
      expect(await access.request?.manifest).toBeDefined();
      expect(registry.size).toBe(1);
      access.request?.release();
    });

    it.each(['stranger', 'reader'] as const)(
      'decides for the %s who signed in, not for the expected owner',
      async (who) => {
        await learn();
        const raw = request();
        service.startRequest(raw, asking(people.owner, 'write'), true);

        await expect(service.authorizeRequest(asking(people[who], 'write'), raw)).rejects.toMatchObject({
          response: { code: who === 'stranger' ? 'PROJECT_NOT_FOUND' : 'PROJECT_ROLE_INSUFFICIENT' },
        });
        service.abandonRequest(raw);
        await service.settled();

        expect(registry.size).toBe(0);
      },
    );

    it('drops the reads of a request that was never admitted', async () => {
      await learn();
      const admitted = request();
      const refused = request();
      service.startRequest(admitted, asking(people.owner), true);
      service.startRequest(refused, asking(people.stranger), true);

      service.abandonRequest(admitted);
      service.abandonRequest(refused);
      await service.settled();

      expect(registry.size).toBe(0);
    });

    it('raises the refusal to the caller who takes it', async () => {
      const raw = request();
      service.startRequest(raw, asking(people.stranger), true);

      await expect(service.authorizeRequest(asking(people.stranger), raw)).rejects.toMatchObject({
        response: { code: 'PROJECT_NOT_FOUND' },
      });
    });

    it('does not use a manifest read before a freeze ended', async () => {
      await learn();
      const migrationId = exampleId(storageMigrationIdSchema, 'mig_first');
      await freezeRoute(database, { projectId, migrationId, forMilliseconds: 60_000 });
      const raw = request();
      service.startRequest(raw, asking(people.owner), true);
      const held = service.authorizeRequest(asking(people.owner), raw);
      expect(await isPending(held)).toBe(true);
      await unfreezeRoute(database, { projectId, migrationId });

      const access = await held;

      expect(access.request?.manifest).toBeUndefined();
      access.request?.release();
    });
  });
});
