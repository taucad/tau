// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { applyChangesetToProvider } from '#changeset-provider.js';
import type { Changeset } from '#changeset.js';
import { entryIdsKey } from '#entry-ids.js';
import { releaseUnmarkedHolds, resetEpoch } from '#backend/canary.js';
import { gitBlobOid } from '#backend/trust-rule.js';
import { soleWrites } from '#tree-write.js';
import type { MarkRequest, TrustTable } from '#backend/trust-table.js';
import { bindSeeded, newSeededTable, projRootId, trustStorageRootKey } from '#testing/trust-rows.js';
import { ChangeEventBus } from '#change-event-bus.js';
import { MountTable } from '#mount-table.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { WorkspaceFileService } from '#workspace-file-service.js';

/*
 * STO-25 E1b-2, from the E1b-1 review: what a changeset hands the write seam on each route.
 * - F1: each path's operation reaches its mark, so recovery records a dead realm's finished delete as a removal; a path
 *   two entries name with different operations gets none.
 * - F2: the ids a tree write's entries write (`entryIdsKey`, keyed by entry path as `@taucad/revisions`' apply-tree sends
 *   them) reach the rows, on the authority route (keys rekeyed to provider paths) and on the bare-provider route (keys
 *   already provider paths). A key that names no entry is dropped: an id is lost, never put on another file.
 */

const encoder = new TextEncoder();

/** One storage with `proj`, its table (not a recording one: the rows carry only the ids the seam was handed). */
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

describe('F2: the ids a changeset carries reach the rows, held until its writer confirms them (E1b-VI)', () => {
  it('on the authority route, keyed by the view’s entry paths as apply-tree sends them', async () => {
    const { storage, table, service } = await newWorld();
    try {
      const blobOid = await gitBlobOid(encoder.encode('one\n'));
      const changeset: Changeset = {
        entries: [
          { op: 'write', path: 'main.ts', data: 'one\n' },
          { op: 'write', path: 'src/other.ts', data: 'other\n' },
        ],
      };
      /* A key that names no entry of the changeset: dropped, never put on another file. */
      Object.assign(changeset, {
        [entryIdsKey]: { 'main.ts': { blobOid }, 'missing.ts': { blobOid: 'f'.repeat(40) } },
      });

      await service.createRootedFileSystem('/proj').apply!(changeset);

      const root = await projRootId(storage);
      const main = await table.row(root, 'proj/main.ts');
      expect(main).toMatchObject({ heldIds: { blobOid } });
      expect(main?.ids).toBeUndefined();
      const other = await table.row(root, 'proj/src/other.ts');
      expect(other?.ids ?? other?.heldIds).toBeUndefined();
      await expect(table.row(root, 'proj/missing.ts')).resolves.toBeUndefined();
    } finally {
      service.dispose();
    }
  });

  it('on the bare-provider route, keyed by provider paths, trimmed as the seam keys them', async () => {
    const { storage, table, service } = await newWorld();
    try {
      const one = await gitBlobOid(encoder.encode('one\n'));
      const two = await gitBlobOid(encoder.encode('two\n'));
      const changeset: Changeset = {
        entries: [
          { op: 'write', path: 'proj/main.ts', data: 'one\n' },
          { op: 'write', path: 'proj/two.ts', data: 'two\n' },
          { op: 'write', path: 'proj/three.ts', data: 'three\n' },
        ],
      };
      Object.assign(changeset, {
        [entryIdsKey]: { '/proj/main.ts': { blobOid: one }, 'proj/two.ts': { blobOid: two } },
      });

      await applyChangesetToProvider(storage, changeset);

      const root = await projRootId(storage);
      await expect(table.row(root, 'proj/main.ts')).resolves.toMatchObject({ heldIds: { blobOid: one } });
      await expect(table.row(root, 'proj/two.ts')).resolves.toMatchObject({ heldIds: { blobOid: two } });
      const three = await table.row(root, 'proj/three.ts');
      expect(three?.ids ?? three?.heldIds).toBeUndefined();
    } finally {
      service.dispose();
    }
  });

  it('drops an entry’s ids when a removal or a move in the same changeset names its path, on both routes', async () => {
    const { storage, table, service } = await newWorld();
    try {
      const blobOid = await gitBlobOid(encoder.encode('one\n'));
      await service.writeFile('/proj/src/old.ts', 'old\n');
      /* Authority route: the subtree is removed, then the file written: its path is under the removal's prefix. */
      const viaView: Changeset = {
        entries: [
          { op: 'delete', path: 'src', recursive: true, phase: 0 },
          { op: 'write', path: 'src/a.ts', data: 'one\n', phase: 1 },
        ],
      };
      Object.assign(viaView, { [entryIdsKey]: { 'src/a.ts': { blobOid } } });
      await service.createRootedFileSystem('/proj').apply!(viaView);

      /* Bare route: the file is written, then moved over by another: its path is a move's end. */
      const bare: Changeset = {
        entries: [
          { op: 'write', path: 'proj/b.ts', data: 'one\n', phase: 0 },
          { op: 'write', path: 'proj/c.ts', data: 'two\n', phase: 0 },
          { op: 'move', from: 'proj/c.ts', to: 'proj/b.ts', replace: true, phase: 1 },
        ],
      };
      Object.assign(bare, { [entryIdsKey]: { 'proj/b.ts': { blobOid } } });
      await applyChangesetToProvider(storage, bare);

      const root = await projRootId(storage);
      await expect(storage.readFile('proj/src/a.ts', 'utf8')).resolves.toBe('one\n');
      await expect(storage.readFile('proj/b.ts', 'utf8')).resolves.toBe('two\n');
      const viewRow = await table.row(root, 'proj/src/a.ts');
      const bareRow = await table.row(root, 'proj/b.ts');
      expect(viewRow?.ids ?? viewRow?.heldIds).toBeUndefined();
      expect(bareRow?.ids ?? bareRow?.heldIds).toBeUndefined();
    } finally {
      service.dispose();
    }
  });

  it('hands ids only to a path whose only entry, by path or under a prefix, is a write', () => {
    const data = encoder.encode('x');
    expect([
      ...soleWrites([
        { op: 'write', path: '/p/a.ts', data },
        { op: 'write', path: 'p/b.ts', data },
        { op: 'append', path: 'p/b.ts', data },
        { op: 'write', path: 'p/c.ts', data },
        { op: 'write', path: 'p/c.ts', data },
        { op: 'write', path: 'p/d/e.ts', data },
        { op: 'delete', path: 'p/d', kind: 'dir' },
        { op: 'write', path: 'p/f.ts', data },
        { op: 'move', from: 'p/f.ts', to: 'p/g.ts' },
        { op: 'write', path: 'p/h.ts', data },
        { op: 'delete', path: 'p/h.ts', kind: 'file' },
        { op: 'append', path: 'p/i.ts', data },
      ]),
    ]).toEqual(['p/a.ts']);
    expect([
      ...soleWrites([
        { op: 'write', path: 'p/a.ts', data },
        { op: 'delete', path: '' },
      ]),
    ]).toEqual([]);
  });
});
