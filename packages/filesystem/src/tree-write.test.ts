// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { sha256Bytes } from '@taucad/utils/hash';
import { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { exactPathKey, openTrustTable, TreeWriteRefusedError } from '#backend/trust-table.js';
import type { TreeWriteRow, TrustTable } from '#backend/trust-table.js';
import { applyChangesetToProvider } from '#changeset-provider.js';
import type { Changeset, ChangesetEntry } from '#changeset.js';
import { createWorkspaceFileService, encoder } from '#testing/workspace-service-harness.js';
import type { WorkspaceHarness } from '#testing/workspace-service-harness.js';
import type { RootedFileSystem } from '#rooted-views.js';
import { workerTimings } from '#worker-timings.js';
import { bindTrust, marksCover, withWriteScope } from '#write-seam.js';
import { treeWriteExpectedKey, treeWriteOriginKey } from '#tree-write.js';

/*
 * STO-25 E1a sub-lane 4 (Tau Brain `research/filesystem-speed-unified-design.md`, revision 8): a tree write's origin
 * on its changeset, checked against the `treeWrite` row in the mark's transaction, and its precondition in place of
 * the move-aside (writer protocol step 3; properties P1–P3).
 */

/** An entry conditional on the file its tree write captured at its path. */
const expecting = (entry: ChangesetEntry, content: string, mode: '100644' | '100755' = '100644'): ChangesetEntry => {
  const precondition = { [treeWriteExpectedKey]: { content: encoder.encode(content), mode } };
  return { ...entry, ...precondition };
};

/** A changeset that names a tree write by its id and generation. */
const ofTreeWrite = (entries: readonly ChangesetEntry[], treeWrite: string, generation: number): Changeset => {
  const origin = { [treeWriteOriginKey]: { treeWrite, generation } };
  return { entries, ...origin };
};

const applyOf = (rooted: RootedFileSystem): NonNullable<RootedFileSystem['apply']> => rooted.apply!.bind(rooted);

describe('a tree write’s precondition, through the authority', () => {
  let context: WorkspaceHarness;

  afterEach(() => {
    context.service.dispose();
  });

  it('should write nothing of a changeset whose replaced file changed since the capture (P1)', async () => {
    context = await createWorkspaceFileService();
    const rooted = context.service.createRootedFileSystem('/');
    await rooted.writeFile('main.ts', 'old');
    await rooted.writeFile('other.ts', 'old other');
    /* The save lands after the tree write's capture. */
    await rooted.writeFile('main.ts', 'saved');

    const receipt = await applyOf(rooted)({
      entries: [
        expecting({ op: 'write', path: 'other.ts', data: 'new other' }, 'old other'),
        expecting({ op: 'write', path: 'main.ts', data: 'new' }, 'old'),
        { op: 'write', path: 'added.ts', data: 'added', create: true },
      ],
    });

    expect(receipt.entries.map(({ outcome }) => outcome)).toEqual(['skipped', 'failed', 'skipped']);
    expect(receipt.entries[1]?.error).toMatchObject({ code: 'ECHANGED' });
    await expect(rooted.readFile('main.ts', 'utf8')).resolves.toBe('saved');
    await expect(rooted.readFile('other.ts', 'utf8')).resolves.toBe('old other');
    await expect(rooted.exists('added.ts')).resolves.toBe(false);
  });

  it('should remove nothing of a changeset whose removed file changed since the capture (P2)', async () => {
    context = await createWorkspaceFileService();
    const rooted = context.service.createRootedFileSystem('/');
    await rooted.writeFile('gone.ts', 'saved');
    await rooted.writeFile('also-gone.ts', 'old too');

    const receipt = await applyOf(rooted)({
      entries: [
        expecting({ op: 'delete', path: 'also-gone.ts', kind: 'file' }, 'old too'),
        expecting({ op: 'delete', path: 'gone.ts', kind: 'file' }, 'old'),
      ],
    });

    expect(receipt.entries.map(({ outcome }) => outcome)).toEqual(['skipped', 'failed']);
    await expect(rooted.readFile('gone.ts', 'utf8')).resolves.toBe('saved');
    await expect(rooted.readFile('also-gone.ts', 'utf8')).resolves.toBe('old too');
  });

  it('should refuse a changed mode, and a file that is gone, as a change', async () => {
    context = await createWorkspaceFileService();
    const rooted = context.service.createRootedFileSystem('/');
    await rooted.writeFile('run.sh', 'echo');

    const moded = await applyOf(rooted)({
      entries: [expecting({ op: 'write', path: 'run.sh', data: 'echo 2' }, 'echo', '100755')],
    });
    const gone = await applyOf(rooted)({
      entries: [expecting({ op: 'write', path: 'absent.ts', data: 'x' }, 'old')],
    });

    expect(moded.entries[0]).toMatchObject({ outcome: 'failed', error: { code: 'ECHANGED' } });
    expect(gone.entries[0]).toMatchObject({ outcome: 'failed', error: { code: 'ECHANGED' } });
    await expect(rooted.exists('absent.ts')).resolves.toBe(false);
  });

  it('should land a changeset whose files are as it captured them, and then refuse a save of the old digest (P3)', async () => {
    context = await createWorkspaceFileService();
    const rooted = context.service.createRootedFileSystem('/');
    await rooted.writeFile('main.ts', 'old');
    await rooted.writeFile('gone.ts', 'old gone');

    const receipt = await applyOf(rooted)({
      entries: [
        expecting({ op: 'write', path: 'main.ts', data: 'target' }, 'old'),
        expecting({ op: 'delete', path: 'gone.ts', kind: 'file' }, 'old gone'),
      ],
    });
    /* The save was made from the old bytes and arrives after the landing: its digest precondition fails (D17). */
    const save = await context.service.writeFileChecked({
      path: '/main.ts',
      data: 'saved',
      preconditions: [{ path: '/main.ts', expectedSha256: await sha256Bytes(encoder.encode('old')) }],
    });

    expect(receipt.state).toBe('applied');
    expect(save.status).toBe('conflict');
    await expect(rooted.readFile('main.ts', 'utf8')).resolves.toBe('target');
    await expect(rooted.exists('gone.ts')).resolves.toBe(false);
  });
});

describe('a tree write’s precondition on a bare provider', () => {
  it('should write nothing of a changeset whose file changed, and land one whose files did not', async () => {
    const provider = new MemoryProvider();
    await provider.writeFile('main.ts', 'saved');
    await provider.writeFile('other.ts', 'old other');

    const stopped = await applyChangesetToProvider(provider, {
      entries: [
        expecting({ op: 'write', path: 'other.ts', data: 'new other' }, 'old other'),
        expecting({ op: 'write', path: 'main.ts', data: 'new' }, 'old'),
      ],
    });
    const landed = await applyChangesetToProvider(provider, {
      entries: [expecting({ op: 'write', path: 'other.ts', data: 'new other' }, 'old other')],
    });

    expect(stopped.entries.map(({ outcome }) => outcome)).toEqual(['skipped', 'failed']);
    expect(stopped.entries[1]?.error).toMatchObject({ code: 'ECHANGED' });
    await expect(provider.readFile('main.ts', 'utf8')).resolves.toBe('saved');
    expect(landed.state).toBe('applied');
    await expect(provider.readFile('other.ts', 'utf8')).resolves.toBe('new other');
  });
});

let databaseSequence = 0;

/** A fresh table with its `origin` record, as registration makes it, and its database's name. */
const newTable = async (): Promise<{ table: TrustTable; name: string }> => {
  const name = `tau-fs-tree-write-test-${String(databaseSequence++)}`;
  const table = openTrustTable(name)!;
  await table.chooseKey(exactPathKey);
  return { table, name };
};

/** A memory provider that is one project, bound to `table` as `realm`. */
const bound = (table: TrustTable, realm: string, provider = new MemoryProvider()): MemoryProvider => {
  bindTrust(provider, {
    table,
    realm,
    key: exactPathKey,
    layout: 'project',
    policy: tauPathPolicy,
    storageRootKey: 'memory:test',
  });
  return provider;
};

/** The root id a bound provider's first mark made. */
const rootIdOf = async (provider: MemoryProvider): Promise<string> => {
  const id = await provider.readFile('.tau/index/root-id', 'utf8');
  return id.trim();
};

/**
 * Open a root's `treeWrite` row, as E4c will at `treeReady` or when a pull's apply begins: written straight into the
 * table's `roots` store, since nothing in E1a opens one.
 */
const openRow = async (name: string, root: string, row: TreeWriteRow): Promise<void> => {
  const request = indexedDB.open(name, 1);
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('open failed'));
    });
  });
  const transaction = database.transaction('roots', 'readwrite');
  const store = transaction.objectStore('roots');
  const read = store.get(root);
  read.addEventListener('success', () => {
    store.put({ version: 0, ...(read.result as Record<string, unknown> | undefined), root, treeWrite: row });
  });
  await new Promise<void>((resolve, reject) => {
    transaction.addEventListener('complete', () => {
      resolve();
    });
    transaction.addEventListener('error', () => {
      reject(transaction.error ?? new Error('put failed'));
    });
  });
  database.close();
};

const unmarkedSince = (): (() => number) => {
  const total = (): number => workerTimings.summarize(0).counters['trust.unmarked']?.total ?? 0;
  const before = total();
  return () => total() - before;
};

/* Design revision 8, "Where a write's origin comes from": refused before it writes, from any realm. */
describe('a tree write’s origin', () => {
  it('should refuse a changeset naming a tree write no row holds, before it writes', async () => {
    const { table } = await newTable();
    const provider = bound(table, 'realm-a');
    await withWriteScope(provider, { paths: ['seed.ts'] }, async () => provider.writeFile('seed.ts', 'seed'));
    const unmarked = unmarkedSince();

    const receipt = await applyChangesetToProvider(
      provider,
      ofTreeWrite([{ op: 'write', path: 'main.ts', data: 'tree' }], 'pull-1', 1),
    );

    expect(receipt.entries[0]).toMatchObject({ outcome: 'failed' });
    expect(receipt.entries[0]?.error).toBeInstanceOf(TreeWriteRefusedError);
    await expect(provider.exists('main.ts')).resolves.toBe(false);
    expect(await table.marks(await rootIdOf(provider))).toEqual([]);
    expect(unmarked()).toBe(0);
  });

  it('should refuse a realm that is not the row’s owner, and an owner at another generation, from any realm', async () => {
    const { table, name } = await newTable();
    const owner = bound(table, 'realm-a');
    await withWriteScope(owner, { paths: ['seed.ts'] }, async () => owner.writeFile('seed.ts', 'seed'));
    const root = await rootIdOf(owner);
    await openRow(name, root, { id: 'pull-1', owner: 'realm-a', generation: 2 });
    /* Another realm over the same root: a second tab's provider, bound to the same table, reads the same root id. */
    const other = bound(table, 'realm-b');
    await other.mkdir('.tau/index', { recursive: true });
    await other.writeFile('.tau/index/root-id', root);
    const unmarked = unmarkedSince();

    const attempts = [
      { provider: other, generation: 2 },
      { provider: owner, generation: 1 },
      { provider: owner, generation: 3 },
    ];
    for (const { provider, generation } of attempts) {
      // oxlint-disable-next-line no-await-in-loop -- each attempt is its own changeset.
      const receipt = await applyChangesetToProvider(
        provider,
        ofTreeWrite([{ op: 'write', path: 'main.ts', data: 'tree' }], 'pull-1', generation),
      );
      expect(receipt.entries[0]?.error).toBeInstanceOf(TreeWriteRefusedError);
    }
    const named = await applyChangesetToProvider(
      owner,
      ofTreeWrite([{ op: 'write', path: 'main.ts', data: 'tree' }], 'pull-0', 2),
    );

    expect(named.entries[0]?.error).toBeInstanceOf(TreeWriteRefusedError);
    await expect(owner.exists('main.ts')).resolves.toBe(false);
    await expect(other.exists('main.ts')).resolves.toBe(false);
    expect(await table.marks(root)).toEqual([]);
    expect(unmarked()).toBe(0);
  });

  it('should mark and record the owner’s changeset at its generation under the tree write’s origin', async () => {
    const { table, name } = await newTable();
    const provider = bound(table, 'realm-a');
    await withWriteScope(provider, { paths: ['seed.ts'] }, async () => provider.writeFile('seed.ts', 'seed'));
    const root = await rootIdOf(provider);
    await openRow(name, root, { id: 'pull-1', owner: 'realm-a', generation: 2 });
    let covered: boolean | undefined;
    const observed = new Proxy(provider, {
      get: (target, property, receiver) =>
        property === 'applyBatch'
          ? undefined
          : property === 'writeFile'
            ? async (path: string, data: string) => {
                covered = marksCover(target, path);
                await target.writeFile(path, data);
              }
            : (Reflect.get(target, property, receiver) as unknown),
    });
    const unmarked = unmarkedSince();

    const receipt = await applyChangesetToProvider(
      observed,
      ofTreeWrite([{ op: 'write', path: 'main.ts', data: 'tree' }], 'pull-1', 2),
    );

    expect(receipt.state).toBe('applied');
    expect(covered).toBe(true);
    expect(unmarked()).toBe(0);
    const rows = await table.rows(root);
    expect(rows.find(({ path }) => path === 'main.ts')?.origin).toBe('pull-1');
    /* The record keeps the row it raised the version beside. */
    await openRow(name, root, { id: 'pull-1', owner: 'realm-a', generation: 2 });
    const again = await applyChangesetToProvider(
      provider,
      ofTreeWrite([{ op: 'write', path: 'main.ts', data: 'tree 2' }], 'pull-1', 2),
    );
    expect(again.state).toBe('applied');
  });

  it('should keep the treeWrite row across a record of an edit', async () => {
    const { table, name } = await newTable();
    const provider = bound(table, 'realm-a');
    await withWriteScope(provider, { paths: ['seed.ts'] }, async () => provider.writeFile('seed.ts', 'seed'));
    const root = await rootIdOf(provider);
    await openRow(name, root, { id: 'pull-1', owner: 'realm-a', generation: 1 });

    await withWriteScope(provider, { paths: ['edit.ts'] }, async () => provider.writeFile('edit.ts', 'edit'));
    const receipt = await applyChangesetToProvider(
      provider,
      ofTreeWrite([{ op: 'write', path: 'main.ts', data: 'tree' }], 'pull-1', 1),
    );

    expect(receipt.state).toBe('applied');
  });

  it('should refuse a tree write through an authority’s rooted view, its origin carried through', async () => {
    const { table, name } = await newTable();
    const context = await createWorkspaceFileService();
    try {
      bound(table, 'realm-b', context.provider as MemoryProvider);
      const rooted = context.service.createRootedFileSystem('/');
      await rooted.writeFile('seed.ts', 'seed');
      const rootId = await rooted.readFile('.tau/index/root-id', 'utf8');
      const root = rootId.trim();
      await openRow(name, root, { id: 'pull-1', owner: 'realm-a', generation: 1 });

      await expect(
        applyOf(rooted)(ofTreeWrite([{ op: 'write', path: 'main.ts', data: 'tree' }], 'pull-1', 1)),
      ).rejects.toBeInstanceOf(TreeWriteRefusedError);
      await expect(rooted.exists('main.ts')).resolves.toBe(false);
    } finally {
      context.service.dispose();
    }
  });

  it('should refuse a tree write on a bound realm that cannot use the table', async () => {
    const provider = new MemoryProvider();
    bindTrust(provider, {
      realm: 'realm-a',
      key: exactPathKey,
      layout: 'project',
      policy: tauPathPolicy,
      storageRootKey: 'memory:test',
    });
    const unmarked = unmarkedSince();

    const receipt = await applyChangesetToProvider(
      provider,
      ofTreeWrite([{ op: 'write', path: 'main.ts', data: 'tree' }], 'pull-1', 1),
    );

    expect(receipt.entries[0]?.error).toBeInstanceOf(TreeWriteRefusedError);
    await expect(provider.exists('main.ts')).resolves.toBe(false);
    expect(unmarked()).toBe(0);
  });
});
