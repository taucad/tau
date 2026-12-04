// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { applyChangesetToProvider } from '#changeset-provider.js';
import type { Changeset } from '#changeset.js';
import { entryIdsKey } from '#entry-ids.js';
import { releaseUnmarkedHolds, resetEpoch } from '#backend/canary.js';
import { gitBlobOid, ruleFiles, trustAnswer, trustContextOf } from '#backend/trust-rule.js';
import type { TrustTable } from '#backend/trust-table.js';
import { bindSeeded, newSeededTable, projRootId, seedTrustReader, trustStorageRootKey } from '#testing/trust-rows.js';
import { ChangeEventBus } from '#change-event-bus.js';
import { MountTable } from '#mount-table.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { WorkspaceFileService } from '#workspace-file-service.js';

/*
 * STO-25 E1b-2, from the re-review (F2): an entry's ids must never describe bytes a later entry of its changeset changed,
 * on either route, nor reach the rule as trusted ids that are not the disk's.
 */

const encoder = new TextEncoder();

const newWorld = async (): Promise<
  Readonly<{ storage: MemoryProvider; table: TrustTable; service: WorkspaceFileService }>
> => {
  const storage = new MemoryProvider();
  const { table } = await newSeededTable();
  await resetEpoch({ table, store: storage });
  bindSeeded(storage, {
    table,
    realm: 'realm-review',
    key: { case: 'exact', normalization: 'exact' },
    layout: 'project-directories',
    policy: tauPathPolicy,
    storageRootKey: trustStorageRootKey,
  });
  const mountTable = new MountTable();
  mountTable.mount('/proj', storage, {
    class: 'authored',
    backend: 'memory',
    storageRootKey: trustStorageRootKey,
    providerBasePath: 'proj',
  });
  const service = new WorkspaceFileService({
    providerRegistry: new ProviderRegistry({ databasePrefix: `tau-trust-review-${String(Math.random())}` }),
    resourceQueue: new ResourceQueue(),
    eventBus: new ChangeEventBus(),
    mountTable,
    policy: tauPathPolicy,
  });
  return { storage, table, service };
};

afterEach(() => {
  releaseUnmarkedHolds();
  vi.restoreAllMocks();
});

const diskOid = async (storage: MemoryProvider, path: string): Promise<string> =>
  gitBlobOid(await storage.readFile(path));

describe('F2 review: ids never outlive the bytes they name', () => {
  it('authority route: a write with ids, then an append to the same path in the same changeset', async () => {
    const { storage, table, service } = await newWorld();
    try {
      const blobOid = await gitBlobOid(encoder.encode('aaaa'));
      const changeset: Changeset = {
        entries: [
          { op: 'write', path: 'a.ts', data: 'aaaa', phase: 0 },
          { op: 'append', path: 'a.ts', data: 'more', phase: 1 },
        ],
      };
      Object.assign(changeset, { [entryIdsKey]: { 'a.ts': { blobOid } } });

      await service.createRootedFileSystem('/proj').apply!(changeset);

      const root = await projRootId(storage);
      const row = await table.row(root, 'proj/a.ts');
      expect(await storage.readFile('proj/a.ts', 'utf8')).toBe('aaaamore');
      /* The row's stat is the disk's; so must its ids be, or carry none. */
      if (row?.ids?.blobOid !== undefined) {
        expect(row.ids.blobOid).toBe(await diskOid(storage, 'proj/a.ts'));
      }
    } finally {
      service.dispose();
    }
  });

  it('bare route: a write with ids, then an append to the same path in the same changeset', async () => {
    const { storage, table, service } = await newWorld();
    try {
      const blobOid = await gitBlobOid(encoder.encode('aaaa'));
      const changeset: Changeset = {
        entries: [
          { op: 'write', path: 'proj/a.ts', data: 'aaaa', phase: 0 },
          { op: 'append', path: 'proj/a.ts', data: 'more', phase: 1 },
        ],
      };
      Object.assign(changeset, { [entryIdsKey]: { 'proj/a.ts': { blobOid } } });

      await applyChangesetToProvider(storage, changeset);

      const root = await projRootId(storage);
      const row = await table.row(root, 'proj/a.ts');
      expect(await storage.readFile('proj/a.ts', 'utf8')).toBe('aaaamore');
      if (row?.ids?.blobOid !== undefined) {
        expect(row.ids.blobOid).toBe(await diskOid(storage, 'proj/a.ts'));
      }
    } finally {
      service.dispose();
    }
  });

  it('bare route: ids on a path whose only entry is an append are not recorded', async () => {
    const { storage, table, service } = await newWorld();
    try {
      await applyChangesetToProvider(storage, { entries: [{ op: 'write', path: 'proj/a.ts', data: 'aaaa' }] });
      const changeset: Changeset = { entries: [{ op: 'append', path: 'proj/a.ts', data: 'more' }] };
      Object.assign(changeset, {
        [entryIdsKey]: { 'proj/a.ts': { blobOid: await gitBlobOid(encoder.encode('more')) } },
      });

      await applyChangesetToProvider(storage, changeset);

      const root = await projRootId(storage);
      const row = await table.row(root, 'proj/a.ts');
      if (row?.ids?.blobOid !== undefined) {
        expect(row.ids.blobOid).toBe(await diskOid(storage, 'proj/a.ts'));
      }
    } finally {
      service.dispose();
    }
  });

  it("the rule then answers the bare-route row with ids that are not the disk's", async () => {
    const restore = seedTrustReader();
    const { storage, service } = await newWorld();
    try {
      const changeset: Changeset = {
        entries: [
          { op: 'write', path: 'proj/a.ts', data: 'aaaa', phase: 0 },
          { op: 'append', path: 'proj/a.ts', data: 'more', phase: 1 },
        ],
      };
      Object.assign(changeset, {
        [entryIdsKey]: { 'proj/a.ts': { blobOid: await gitBlobOid(encoder.encode('aaaa')) } },
      });
      await applyChangesetToProvider(storage, changeset);
      const context = trustContextOf(storage, 'on')!;
      const answer = await trustAnswer({
        context,
        root: 'proj',
        files: async () => {
          const stat = await storage.stat('proj/a.ts');
          return ruleFiles(context, 'proj', [{ path: 'a.ts', size: stat.size, mtimeMs: stat.mtimeMs }]);
        },
      });
      const disk = await diskOid(storage, 'proj/a.ts');
      for (const { ids } of answer.trusted) {
        expect(ids.blobOid).toBe(disk);
      }
    } finally {
      restore();
      service.dispose();
    }
  });
});
