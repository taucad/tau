// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { releaseUnmarkedHolds, resetEpoch } from '#backend/canary.js';
import type { MarkRequest, TrustTable } from '#backend/trust-table.js';
import { bindSeeded, newSeededTable, trustStorageRootKey } from '#testing/trust-rows.js';
import { ChangeEventBus } from '#change-event-bus.js';
import { MountTable } from '#mount-table.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { WorkspaceFileService } from '#workspace-file-service.js';

/*
 * STO-25 E1b-2, from the E1b-1 review: what a changeset hands the write seam on each route.
 * - F1: each path's operation reaches its mark, so recovery records a dead realm's finished delete as a removal; a path
 *   two entries name with different operations gets none.
 */

const encoder = new TextEncoder();

/** One storage with `proj` and its table. */
const newWorld = async (): Promise<
  Readonly<{ storage: MemoryProvider; table: TrustTable; service: WorkspaceFileService }>
> => {
  const storage = new MemoryProvider();
  const { table } = await newSeededTable();
  await resetEpoch({ table, store: storage });
  bindSeeded(storage, {
    table,
    realm: 'realm-scopes',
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
    providerRegistry: new ProviderRegistry({ databasePrefix: `tau-trust-scopes-${String(Math.random())}` }),
    resourceQueue: new ResourceQueue(),
    eventBus: new ChangeEventBus(),
    mountTable,
    policy: tauPathPolicy,
  });
  return { storage, table, service };
};

/** The operations each mark the table opened named, by keyed path. */
const markedOperations = (table: TrustTable): (() => ReadonlyArray<MarkRequest['operations']>) => {
  const mark = vi.spyOn(table, 'mark');
  return () => mark.mock.calls.flatMap(([input]) => input.requests.map(({ operations }) => operations));
};

afterEach(() => {
  releaseUnmarkedHolds();
  vi.restoreAllMocks();
});

describe('F1: each path’s operation reaches its mark', () => {
  it('the authority route (service.unlink, _applyLocked) writes the delete operation on its mark', async () => {
    const { table, service } = await newWorld();
    try {
      await service.writeFile('/proj/a.ts', 'aaaa');
      const operations = markedOperations(table);

      await service.unlink('/proj/a.ts');

      expect(operations()).toEqual([{ 'proj/a.ts': 'delete' }]);
    } finally {
      service.dispose();
    }
  });

  it('a checked write marks its path `write`, and a checked delete marks it `delete`', async () => {
    const { table, service } = await newWorld();
    try {
      const operations = markedOperations(table);

      await service.writeFileChecked({
        path: '/proj/a.ts',
        data: 'aaaa',
        preconditions: [{ path: '/proj/a.ts', expected: null }],
      });
      await service.deleteFileChecked({
        path: '/proj/a.ts',
        preconditions: [{ path: '/proj/a.ts', expected: encoder.encode('aaaa') }],
      });

      expect(operations()).toEqual([{ 'proj/a.ts': 'write' }, { 'proj/a.ts': 'delete' }]);
    } finally {
      service.dispose();
    }
  });

  it('a path two entries of one changeset name with different operations gets none; the others keep theirs', async () => {
    const { table, service } = await newWorld();
    try {
      const operations = markedOperations(table);

      await service.createRootedFileSystem('/proj').apply!({
        entries: [
          { op: 'write', path: 'a.ts', data: 'aaaa', phase: 0 },
          { op: 'append', path: 'a.ts', data: 'more', phase: 1 },
          { op: 'write', path: 'b.ts', data: 'bbbb', phase: 0 },
        ],
      });

      expect(operations()).toEqual([{ 'proj/b.ts': 'write' }]);
    } finally {
      service.dispose();
    }
  });
});
