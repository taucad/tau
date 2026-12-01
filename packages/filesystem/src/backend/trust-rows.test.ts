// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { CanaryStore } from '#backend/canary.js';
import { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import {
  exactPathKey,
  isTombstone,
  liveRows,
  openTrustTable,
  trustDeadlineMilliseconds,
} from '#backend/trust-table.js';
import type { MarkRequest, PathKey, RowFlag, RowIds, TrustMark, TrustTable } from '#backend/trust-table.js';
import { entryIdsKey } from '#entry-ids.js';
import { applyChangesetToProvider } from '#changeset-provider.js';
import { treeWriteOriginKey } from '#tree-write.js';
import { applyBatchWithPrimitives, noteUnsettledEntries } from '#backend/batch.js';
import type { BatchEntry, Changeset } from '#changeset.js';
import { batchWriteScope, bindTrust, recoverOwner, rootOf, trustBindingOf, withWriteScope } from '#write-seam.js';
import type { OpenWriteScope } from '#write-seam.js';

/*
 * STO-25 E1b-1, rows carry ids and the measure (Tau Brain `runs/e1b/plan.md`): the ids a writer hands the write seam
 * reach its rows, a mark records what each path's write does so recovery records a dead realm's finished delete, and
 * tombstones read as no file and are compacted. The measured record and the answered row are in
 * `trust-contract.test.ts`.
 */

let databaseSequence = 0;

/** A fresh table with its `origin` record made, as registration makes it; opened first, so it commits first. */
const newTable = (): TrustTable => {
  const table = openTrustTable(`tau-fs-trust-rows-${databaseSequence++}`)!;
  void table.chooseKey(exactPathKey);
  return table;
};

/** A memory provider that is one project, bound to a fresh table as `realm`. */
const boundProject = (
  realm = 'realm-a',
  key: PathKey = exactPathKey,
): { provider: MemoryProvider; table: TrustTable } => {
  const provider = new MemoryProvider();
  const table = openTrustTable(`tau-fs-trust-rows-${databaseSequence++}`)!;
  void table.chooseKey(key);
  bindTrust(provider, {
    table,
    realm,
    key,
    layout: 'project',
    policy: tauPathPolicy,
    storageRootKey: 'memory:rows',
  });
  return { provider, table };
};

const rootIdOf = async (provider: MemoryProvider): Promise<string> => {
  const id = await provider.readFile('.tau/index/root-id', 'utf8');
  return id.trim();
};

const write = async (provider: MemoryProvider, path: string, content: string): Promise<void> =>
  withWriteScope(provider, { paths: [path] }, async () => provider.writeFile(path, content));

/** Every row path of a root, by its id. */
const rowPaths = async (table: TrustTable, root: string): Promise<string[]> => {
  const rows = await table.rows(root);
  return rows.map(({ path }) => path);
};

/** Open a mark for a realm that died before it recorded. */
const deadMark = async (table: TrustTable, request: MarkRequest): Promise<TrustMark[]> =>
  table.mark({ realm: 'realm-dead', requests: [request], origin: 'edit' });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A row's flag, or `undefined` with none. */
const flagOf = async (table: TrustTable, root: string, path: string): Promise<RowFlag | undefined> => {
  const row = await table.row(root, path);
  return row?.flag;
};

/** A row's ids, or `undefined` with none. */
const idsOf = async (table: TrustTable, root: string, path: string): Promise<RowIds | undefined> => {
  const row = await table.row(root, path);
  return row?.ids;
};

/** Root `r`'s row paths, each with its version. */
const versionsOf = async (table: TrustTable): Promise<Array<[string, number]>> => {
  const rows = await table.rows('r');
  return rows.map(({ path, version }) => [path, version]);
};

/** Ids with neither id, as untyped storage might hold them: a writer's handover never records them. */
// oxlint-disable-next-line tau-lint/id-declaration -- the malformed value ruling 20 refuses, which no type admits.
const neither = JSON.parse('{}') as RowIds;

/** STO-25 E1b-1: tombstones read as no file, and are compacted below the oldest open mark. */
describe('E1b-1: tombstones', () => {
  /** One record of `rows` in root `r` through its own mark, as the seam makes it. */
  const recordRows = async (table: TrustTable, rows: ReadonlyArray<Readonly<{ path: string; file: boolean }>>) => {
    const own = await table.mark({
      realm: 'realm-a',
      requests: [{ root: 'r', paths: rows.map(({ path }) => path), prefixes: [] }],
      origin: 'edit',
    });
    await table.record({
      own,
      rows: rows.map(({ path, file }) => ({ root: 'r', path, ...(file ? { stat: { size: 1, mtimeMs: 1 } } : {}) })),
      prefixes: [],
    });
  };

  it('reads a tombstone as no file and keeps a flagged absent row', async () => {
    const table = newTable();
    await recordRows(table, [
      { path: 'a.ts', file: true },
      { path: 'b.ts', file: false },
    ]);
    const [dead] = await deadMark(table, { root: 'r', paths: ['c.ts'], prefixes: [] });
    await table.recover({
      mark: dead!,
      rows: [{ root: 'r', path: 'c.ts', flag: { reason: 'possibly-incomplete' } }],
      prefixes: [],
      settled: ['c.ts'],
    });

    const rows = await table.rows('r');
    expect(rows.map(({ path }) => path)).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(liveRows(rows).map(({ path }) => path)).toEqual(['a.ts', 'c.ts']);
  });

  it('compacts at a removal the tombstones no open mark is older than, keeping the ones it writes', async () => {
    const table = newTable();
    await recordRows(
      table,
      ['a.ts', 'b.ts', 'c.ts', 'd.ts'].map((path) => ({ path, file: true })),
    );
    await recordRows(table, [{ path: 'a.ts', file: false }]);
    /* A dead writer's mark opened at version 2: a later tombstone may still tell its recovery a path was removed. */
    const [dead] = await deadMark(table, { root: 'r', paths: ['x.ts'], prefixes: [] });
    await recordRows(table, [{ path: 'b.ts', file: false }]);
    await recordRows(table, [{ path: 'c.ts', file: false }]);

    expect(await versionsOf(table)).toEqual([
      ['b.ts', 3],
      ['c.ts', 4],
      ['d.ts', 1],
    ]);

    await table.recover({ mark: dead!, rows: [], prefixes: [], settled: ['x.ts'] });
    await recordRows(table, [{ path: 'd.ts', file: false }]);

    expect(await versionsOf(table)).toEqual([['d.ts', 5]]);
  });

  it('never compacts at a record that removes nothing', async () => {
    const table = newTable();
    await recordRows(table, [{ path: 'a.ts', file: false }]);
    await recordRows(table, [{ path: 'b.ts', file: true }]);

    expect(await rowPaths(table, 'r')).toEqual(['a.ts', 'b.ts']);
  });
});

/** STO-25 E1b-1: a mark carries what its write does, and recovery records a dead realm's finished delete. */
describe('E1b-1: a dead realm’s finished delete', () => {
  /** A dead realm's mark of `p.ts`, naming its operation when given. */
  const deadWrite = async (
    table: TrustTable,
    root: string,
    operation?: 'delete' | 'write' | 'append',
  ): Promise<TrustMark[]> =>
    deadMark(table, {
      root,
      paths: ['p.ts'],
      prefixes: [],
      ...(operation === undefined ? {} : { operations: { 'p.ts': operation } }),
    });

  it('names each path’s operation on a batch’s scope, and none for a path two entries name differently', () => {
    const bytes = new TextEncoder().encode('x');

    expect(
      batchWriteScope([
        { op: 'write', path: 'a.ts', data: bytes },
        { op: 'append', path: 'log.txt', data: bytes },
        { op: 'delete', path: 'gone.ts', kind: 'file' },
        { op: 'delete', path: 'dir', kind: 'dir', recursive: true },
        { op: 'mkdir', path: 'made' },
        { op: 'move', from: 'from.ts', to: 'to.ts' },
        { op: 'append', path: 'twice.ts', data: bytes },
        { op: 'delete', path: 'twice.ts', kind: 'file' },
      ]),
    ).toEqual({
      paths: ['a.ts', 'log.txt', 'gone.ts', 'made', 'twice.ts', 'twice.ts'],
      prefixes: ['dir', 'from.ts', 'to.ts'],
      operations: { 'a.ts': 'write', 'log.txt': 'append', 'gone.ts': 'delete' },
    });
  });

  it('records a delete whose target is gone as a removal, never flagged', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'p.ts', 'old');
    const root = await rootIdOf(provider);
    await deadWrite(table, root, 'delete');
    await provider.unlink('p.ts');

    await expect(recoverOwner(provider, 'realm-dead', new Set())).resolves.toEqual({ removable: [], open: false });

    const row = await table.row(root, 'p.ts');
    expect(row).toEqual(expect.objectContaining({ size: -1, version: 2 }));
    expect(isTombstone(row!)).toBe(true);
    expect(await table.marks(root)).toEqual([]);
  });

  it('measures a delete whose target is still there, as before', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'p.ts', 'old');
    const root = await rootIdOf(provider);
    await deadWrite(table, root, 'delete');

    await recoverOwner(provider, 'realm-dead', new Set());

    const stat = await provider.stat('p.ts');
    expect(await table.row(root, 'p.ts')).toEqual(
      expect.objectContaining({ size: stat.size, mtimeMs: stat.mtimeMs, version: 2 }),
    );
    expect(await flagOf(table, root, 'p.ts')).toBeUndefined();
  });

  it.each([
    ['no operation, its target gone', undefined, 'gone'],
    ['a write, its target gone', 'write', 'gone'],
    ['a write, its target emptied', 'write', 'empty'],
    ['an append, its target gone', 'append', 'gone'],
    ['a delete, its target emptied', 'delete', 'empty'],
  ] as const)('flags a dead mark of %s, as before', async (_case, operation, left) => {
    const { provider, table } = boundProject();
    await write(provider, 'p.ts', 'old');
    const root = await rootIdOf(provider);
    await deadWrite(table, root, operation);
    await (left === 'gone' ? provider.unlink('p.ts') : provider.writeFile('p.ts', ''));

    await recoverOwner(provider, 'realm-dead', new Set());

    expect(await flagOf(table, root, 'p.ts')).toEqual({ reason: 'possibly-incomplete' });
  });

  it('flags a finished delete that another realm’s open mark overtook: its write may be what emptied the path', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'p.ts', 'old');
    const root = await rootIdOf(provider);
    await deadWrite(table, root, 'delete');
    await table.mark({ realm: 'realm-live', requests: [{ root, paths: ['p.ts'], prefixes: [] }], origin: 'edit' });
    await provider.unlink('p.ts');

    await recoverOwner(provider, 'realm-dead', new Set());

    expect(await flagOf(table, root, 'p.ts')).toEqual({ reason: 'possibly-incomplete' });
  });

  it('leaves undecided a finished delete while its owner’s staging holds a file no note names, as before', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'p.ts', 'old');
    const root = await rootIdOf(provider);
    await deadWrite(table, root, 'delete');
    await provider.unlink('p.ts');

    await expect(recoverOwner(provider, 'realm-dead', new Set(['unnamed']))).resolves.toEqual({
      removable: [],
      open: true,
    });
    expect(await table.marks(root)).toEqual([expect.objectContaining({ paths: ['p.ts'] })]);
  });

  it.each([
    ['before', false],
    ['after', true],
  ])(
    'P8 (delete): a writer that dies after its delete’s mark, %s the delete, is recovered to the disk',
    async (_case, deleted) => {
      const { provider, table } = boundProject('realm-dying');
      await write(provider, 'p.ts', 'old');
      const root = await rootIdOf(provider);
      const marked = Promise.withResolvers<void>();
      const entries = [{ op: 'delete', path: 'p.ts', kind: 'file' }] as const;

      /* The realm dies inside its write: nothing after the mark ever runs. */
      void withWriteScope(provider, batchWriteScope([...entries]), async () => {
        if (deleted) {
          await provider.unlink('p.ts');
        }
        marked.resolve();
        await new Promise<never>(() => {
          // The realm is gone.
        });
      });
      await marked.promise;
      expect(await table.marks(root)).toEqual([expect.objectContaining({ operations: { 'p.ts': 'delete' } })]);

      await recoverOwner(provider, 'realm-dying', new Set());

      const row = await table.row(root, 'p.ts');
      expect(row?.flag).toBeUndefined();
      expect(row?.size).toBe(deleted ? -1 : 3);
      expect(await table.marks(root)).toEqual([]);
    },
  );
});

/** STO-25 E1b-1: the ids a writer hands the seam reach its rows, and the open scope tells its committed version. */
describe('E1b-1: ids into rows', () => {
  const blobOid = 'b'.repeat(40);
  const sha256 = 'c'.repeat(64);

  it('puts a scope’s entry ids in the rows of the files it leaves, never in a tombstone, never as neither id', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'gone.ts', 'x');
    const root = await rootIdOf(provider);

    await withWriteScope(
      provider,
      {
        paths: ['a.ts', 'big.bin', 'gone.ts', 'none.ts'],
        [entryIdsKey]: {
          'a.ts': { blobOid },
          'big.bin': { sha256 },
          'gone.ts': { blobOid },
          'none.ts': neither,
        },
      },
      async () => {
        await provider.writeFile('a.ts', 'a');
        await provider.writeFile('big.bin', 'big');
        await provider.writeFile('none.ts', 'n');
        await provider.unlink('gone.ts');
      },
    );

    const rows = await table.rows(root);
    const ids = Object.fromEntries(rows.map(({ path, ids: named }) => [path, named]));
    expect(ids).toEqual({ 'a.ts': { blobOid }, 'big.bin': { sha256 }, 'gone.ts': undefined, 'none.ts': undefined });
  });

  it('puts a checked write’s digest in its destination’s row once it applied or found it so, and nothing else', async () => {
    const { provider, table } = boundProject();
    const checked = async (status: string, digest?: string): Promise<void> => {
      await withWriteScope(provider, { paths: ['a.ts'], digestOf: 'a.ts' }, async () => {
        await provider.writeFile('a.ts', status);
        return { status, ...(digest === undefined ? {} : { sha256: digest }) };
      });
    };

    await checked('applied', sha256);
    const root = await rootIdOf(provider);
    expect(await idsOf(table, root, 'a.ts')).toEqual({ sha256 });
    await checked('conflict', sha256);
    expect(await idsOf(table, root, 'a.ts')).toBeUndefined();
    await checked('unchanged', sha256);
    expect(await idsOf(table, root, 'a.ts')).toEqual({ sha256 });
    await checked('applied');
    expect(await idsOf(table, root, 'a.ts')).toBeUndefined();
  });

  it('tells the open scope each root’s committed version once its record committed', async () => {
    const { provider } = boundProject();
    await write(provider, 'a.ts', 'a');
    const root = await rootIdOf(provider);
    let open: OpenWriteScope | undefined;

    await withWriteScope(provider, { paths: ['a.ts'] }, async (scope) => {
      open = scope;
      await provider.writeFile('a.ts', 'b');
    });

    expect(open?.committed).toEqual(new Map([[root, 2]]));
  });
});

/** STO-25 E1b-1, for E1b-2's trust rule: the seam's binding and roots, and one root read in one transaction. */
describe('E1b-1: what the trust rule reads', () => {
  it('hands out a bound provider’s binding, and none for a provider not bound', () => {
    const { provider, table } = boundProject();

    expect(trustBindingOf(provider)).toMatchObject({
      table,
      realm: 'realm-a',
      key: exactPathKey,
      layout: 'project',
      storageRootKey: 'memory:rows',
      provider,
    });
    expect(trustBindingOf(new MemoryProvider())).toBeUndefined();
  });

  it('types the bound provider as the canary store, so rule 2 reads its canary with no cast', () => {
    const { provider } = boundProject();
    const store: CanaryStore | undefined = trustBindingOf(provider)?.provider;

    expectTypeOf(trustBindingOf(provider)!.provider).toExtend<CanaryStore>();
    expect(store).toBe(provider);
  });

  it.each([
    ['project', 'src/a.ts', ''],
    ['project-directories', 'proj/src/a.ts', 'proj'],
    ['project-directories', '.tau/staging/x', undefined],
    ['project-directories', 'tau-node-modules/x.d.ts', undefined],
    ['project', '.tau/checkouts/p/c/src/a.ts', '.tau/checkouts/p/c'],
  ] as const)('puts a %s path %s in root %s', (layout, path, root) => {
    expect(rootOf(layout, path)).toBe(root);
  });

  it('reads a root’s rows, tombstones included, its marks, its version and the epoch in one snapshot', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'a.ts', 'a');
    await write(provider, 'gone.ts', 'g');
    await withWriteScope(provider, { paths: ['gone.ts'] }, async () => provider.unlink('gone.ts'));
    const root = await rootIdOf(provider);
    const [dead] = await deadMark(table, { root, paths: ['b.ts'], prefixes: [] });

    const snapshot = await table.snapshot(root);

    expect(snapshot).toEqual({
      rows: await table.rows(root),
      marks: [dead],
      version: 3,
      epoch: 0,
    });
    expect(liveRows(snapshot.rows).map(({ path }) => path)).toEqual(['a.ts']);
    await expect(table.snapshot('no-root')).resolves.toEqual({ rows: [], marks: [], version: 0, epoch: 0 });
  });

  it('answers no epoch for a table with no origin record', async () => {
    const table = openTrustTable(`tau-fs-trust-rows-${databaseSequence++}`)!;

    await expect(table.snapshot('r')).resolves.toEqual({ rows: [], marks: [], version: 0, epoch: undefined });
  });
});

/** The independent review of #3249 (E1b-1): each finding's red test, and one per defence. */
describe('E1b-1 review', () => {
  const encoder = new TextEncoder();

  it('F3: a keyed path two spellings name with a write and a delete carries no operation, so recovery stays conservative', async () => {
    const folded: PathKey = { case: 'folded', normalization: 'exact' };
    const { provider, table } = boundProject('realm-dying', folded);
    await write(provider, 'P.ts', 'old');
    const root = await rootIdOf(provider);
    const entries = [
      { op: 'write', path: 'P.ts', data: encoder.encode('new') },
      { op: 'delete', path: 'p.ts', kind: 'file' },
    ] as const;
    const marked = Promise.withResolvers<void>();
    /* The realm dies inside the write of `P.ts`, which left the path absent; the delete never ran. */
    void withWriteScope(provider, batchWriteScope([...entries]), async () => {
      await provider.unlink('P.ts');
      marked.resolve();
      await new Promise<never>(() => {
        // The realm is gone.
      });
    });
    await marked.promise;

    const [mark] = await table.marks(root);
    expect(mark?.operations).toBeUndefined();
    await recoverOwner(provider, 'realm-dying', new Set());
    expect(await flagOf(table, root, 'p.ts')).toEqual({ reason: 'possibly-incomplete' });
  });

  /** Realm B dies inside a write of `d/x.ts` that emptied it; realm A marks `d` as a file to delete and dies first. */
  const directoryNamedAsFile = async (): Promise<{ provider: MemoryProvider; table: TrustTable; root: string }> => {
    const { provider, table } = boundProject('realm-live');
    await write(provider, 'd/x.ts', 'old');
    const root = await rootIdOf(provider);
    await table.mark({ realm: 'realm-b', requests: [{ root, paths: ['d/x.ts'], prefixes: [] }], origin: 'edit' });
    await provider.writeFile('d/x.ts', '');
    await table.mark({
      realm: 'realm-a',
      requests: [{ root, paths: ['d'], prefixes: [], operations: { d: 'delete' } }],
      origin: 'edit',
    });
    return { provider, table, root };
  };

  it('F4 (pre-existing): a recovered mark on a path that is now a directory never masks an older dead mark under it', async () => {
    const { provider, table, root } = await directoryNamedAsFile();

    await recoverOwner(provider, 'realm-a', new Set());
    await recoverOwner(provider, 'realm-b', new Set());

    expect(await flagOf(table, root, 'd/x.ts')).toEqual({ reason: 'possibly-incomplete' });
  });

  it('F4 (a): leaves a mark naming a path that is now a directory undecided, writing no row there', async () => {
    const { provider, table, root } = await directoryNamedAsFile();

    await expect(recoverOwner(provider, 'realm-a', new Set())).resolves.toEqual({ removable: [], open: true });

    expect(await table.row(root, 'd')).toBeUndefined();
    expect(await table.marks(root)).toEqual(
      expect.arrayContaining([expect.objectContaining({ realm: 'realm-a', paths: ['d'] })]),
    );
  });

  it('N1: records no row at a directory a write names, so an older mark under it is still recovered', async () => {
    const { provider, table } = boundProject('realm-live');
    await write(provider, 'd/x.ts', 'old');
    const root = await rootIdOf(provider);
    await table.mark({ realm: 'realm-b', requests: [{ root, paths: ['d/x.ts'], prefixes: [] }], origin: 'edit' });
    await provider.writeFile('d/x.ts', '');
    /* A mkdir of `d`, which exists: its record finds a directory there and writes no row for it. */
    await withWriteScope(provider, batchWriteScope([{ op: 'mkdir', path: 'd', recursive: true }]), async () =>
      provider.mkdir('d', { recursive: true }),
    );
    expect(await table.row(root, 'd')).toBeUndefined();

    await recoverOwner(provider, 'realm-b', new Set());

    expect(await flagOf(table, root, 'd/x.ts')).toEqual({ reason: 'possibly-incomplete' });
  });

  it('N2: raises the root version and lists the tombstone of a record that removes a prefix no mark or row names', async () => {
    const table = newTable();
    const own = await table.mark({
      realm: 'a',
      requests: [{ root: 'r', paths: ['c.ts'], prefixes: ['d'] }],
      origin: 'edit',
    });
    /* `c.ts` did not apply: unsettled, so `own` is not passed and no row names `r`. */
    await table.record({ own: [], rows: [], prefixes: [{ root: 'r', prefix: 'd' }] });

    expect(own).toHaveLength(1);
    expect(await table.row('r', 'd')).toMatchObject({ size: -1, version: 1 });
    const snapshot = await table.snapshot('r');
    expect(snapshot.version).toBe(1);
  });

  it('F4 (b): a prefix removal’s tombstone on an ancestor still settles an older mark under it', async () => {
    const { provider, table } = boundProject('realm-live');
    await write(provider, 'd/x.ts', 'old');
    const root = await rootIdOf(provider);
    await table.mark({ realm: 'realm-b', requests: [{ root, paths: ['d/x.ts'], prefixes: [] }], origin: 'edit' });
    await withWriteScope(provider, { paths: [], prefixes: ['d'] }, async () => {
      await provider.unlink('d/x.ts');
      await provider.rmdir('d');
    });
    expect(await table.row(root, 'd')).toMatchObject({ size: -1 });

    await recoverOwner(provider, 'realm-b', new Set());

    expect(await table.row(root, 'd/x.ts')).toBeUndefined();
    expect(await table.marks(root)).toEqual([]);
  });

  it('F5: compacts a 20k-row root by reading only its listed tombstones, and a mark naming nothing holds no floor', async () => {
    const table = newTable();
    const files = Array.from({ length: 20_000 }, (_, index) => ({
      root: 'r',
      path: `f/${index}.ts`,
      stat: { size: 1, mtimeMs: 1 },
    }));
    await table.record({ own: [], rows: files, prefixes: [] });
    /* A mark kept only for the staged copy its note names: it names no path once a record took its path out. */
    const [kept] = await deadMark(table, { root: 'r', paths: ['k.ts'], prefixes: [] });
    await table.note({ mark: kept!, path: 'k.ts', note: { size: 1, staged: 'copy' } });
    await table.record({ own: [], rows: [{ root: 'r', path: 'k.ts', stat: { size: 1, mtimeMs: 1 } }], prefixes: [] });
    expect(await table.marks('r')).toEqual([expect.objectContaining({ paths: [] })]);
    for (let index = 0; index < 10; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one removal at a time.
      await table.record({ own: [], rows: [{ root: 'r', path: `f/${index}.ts` }], prefixes: [] });
    }
    const getAll = vi.spyOn(IDBObjectStore.prototype, 'getAll');
    const cursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor');
    const started = performance.now();

    await table.record({ own: [], rows: [{ root: 'r', path: 'f/10.ts' }], prefixes: [] });

    expect(performance.now() - started).toBeLessThan(trustDeadlineMilliseconds);
    expect(getAll.mock.contexts.filter((store) => (store as IDBObjectStore).name === 'rows')).toEqual([]);
    expect(cursor).not.toHaveBeenCalled();
    const rows = await table.rows('r');
    expect(rows.filter((row) => isTombstone(row)).map(({ path }) => path)).toEqual(['f/10.ts']);
    expect(rows).toHaveLength(20_000 + 1 - 10);
  }, 60_000);

  it('F6: reads each root’s marks once for a measure of many paths, and still refuses the marked ones', async () => {
    const table = newTable();
    await table.mark({ realm: 'realm-b', requests: [{ root: 'r', paths: [], prefixes: ['src'] }], origin: 'edit' });
    const records = ['r', 's'].flatMap((root) =>
      Array.from({ length: 50 }, (_, index) => ({
        token: { root, path: `${index % 2 === 0 ? 'src' : 'lib'}/${index}.ts`, epoch: 0, version: undefined },
        stat: { size: 1, mtimeMs: 1 },
        ids: { blobOid: 'b'.repeat(40) },
      })),
    );
    const getAll = vi.spyOn(IDBIndex.prototype, 'getAll');

    const recorded = await table.recordMeasured!({ records });

    expect(getAll).toHaveBeenCalledTimes(2);
    expect(recorded).toEqual(records.map(({ token }) => token.root === 's' || token.path.startsWith('lib/')));
  });

  it('F7: never records an empty id, by a measure or a writer’s handover', async () => {
    const { provider, table } = boundProject();
    await expect(
      table.recordMeasured!({
        records: [
          {
            token: { root: 'r', path: 'a.ts', epoch: 0, version: undefined },
            stat: { size: 1, mtimeMs: 1 },
            ids: { sha256: '' },
          },
        ],
      }),
    ).resolves.toEqual([false]);

    await withWriteScope(provider, { paths: ['a.ts'], [entryIdsKey]: { 'a.ts': { blobOid: '' } } }, async () =>
      provider.writeFile('a.ts', 'a'),
    );

    expect(await idsOf(table, await rootIdOf(provider), 'a.ts')).toBeUndefined();
  });

  it('F7: tells no committed version for a record that commits only after its deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const provider = new MemoryProvider();
    const gate = Promise.withResolvers<void>();
    let committed = false;
    const table = {
      ...newTable(),
      mark: async ({ realm, requests, origin }): Promise<TrustMark[]> =>
        requests.map((request, index) => ({ ...request, realm, origin, sequence: index, version: 0 })),
      record: async (): Promise<ReadonlyMap<string, number>> => {
        await gate.promise;
        committed = true;
        return new Map([['root', 1]]);
      },
    } satisfies TrustTable;
    await provider.writeFile('.tau/index/root-id', 'root');
    bindTrust(provider, {
      table,
      realm: 'realm-a',
      key: exactPathKey,
      layout: 'project',
      policy: tauPathPolicy,
      storageRootKey: 'memory:rows',
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let open: OpenWriteScope | undefined;

    const saved = withWriteScope(provider, { paths: ['a.ts'] }, async (scope) => {
      open = scope;
      await provider.writeFile('a.ts', 'a');
    });
    await vi.advanceTimersByTimeAsync(trustDeadlineMilliseconds);
    await saved;
    gate.resolve();
    await vi.runAllTimersAsync();
    vi.useRealTimers();

    expect(committed).toBe(true);
    expect(open?.committed).toBeUndefined();
  });

  it('F7: a record of a path with no file never keeps ids on its tombstone', async () => {
    const table = newTable();

    await table.record({
      own: [],
      rows: [{ root: 'r', path: 'a.ts', ids: { blobOid: 'b'.repeat(40) } }],
      prefixes: [],
    });

    const row = await table.row('r', 'a.ts');
    expect(row).toMatchObject({ size: -1 });
    expect(row).not.toHaveProperty('ids');
  });

  it('measures a path found with no row only while the root version the reader noted holds', async () => {
    const table = newTable();
    const token = { root: 'r', path: 'a.ts', epoch: 0, version: undefined, rootVersion: 0 };
    const measured = { token, stat: { size: 1, mtimeMs: 1 }, ids: { blobOid: 'b'.repeat(40) } };
    /* A file made and removed again while the reader measured: the row is gone, the root's version has moved. */
    await table.record({ own: [], rows: [{ root: 'r', path: 'a.ts', stat: { size: 1, mtimeMs: 1 } }], prefixes: [] });
    await table.record({ own: [], rows: [{ root: 'r', path: 'b.ts' }], prefixes: [] });
    await table.record({ own: [], rows: [{ root: 'r', path: 'a.ts' }], prefixes: [] });
    await table.record({ own: [], rows: [{ root: 'r', path: 'c.ts' }], prefixes: [] });
    expect(await table.row('r', 'a.ts')).toBeUndefined();

    await expect(table.recordMeasured!({ records: [measured] })).resolves.toEqual([false]);
    await expect(
      table.recordMeasured!({ records: [{ ...measured, token: { ...token, rootVersion: 4 } }] }),
    ).resolves.toEqual([true]);
  });
});

describe('E1b-1 review P1: a prefix this realm saw applied', () => {
  it('clears a move’s debt whose record failed, though its target holds files: the move resolved', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'a/x.ts', 'x');
    const root = await rootIdOf(provider);
    vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await withWriteScope(provider, batchWriteScope([{ op: 'move', from: 'a', to: 'b' }]), async () =>
      provider.rename('a', 'b'),
    );
    expect(await table.marks(root)).toEqual([expect.objectContaining({ prefixes: ['a', 'b'] })]);
    await write(provider, 'other.ts', 'o');

    expect(await table.marks(root)).toEqual([]);
    expect(await table.row(root, 'b')).toMatchObject({ size: -1 });
  });
});

/** The re-review of round 4 (E1b-1 R1, R3): a refused entry settles; a recovered prefix's removal stays whole. */
describe('E1b-1 review R1 and R3', () => {
  it('R1: closes the mark of a refused, non-recursive rmdir of a non-empty directory, writing no tombstone', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'd/x.ts', 'x');
    const root = await rootIdOf(provider);
    const entries: BatchEntry[] = [{ op: 'delete', path: 'd', kind: 'dir' }];

    const [receipt] = await withWriteScope(provider, batchWriteScope(entries), async () =>
      noteUnsettledEntries(provider, entries, await applyBatchWithPrimitives(provider, entries)),
    );

    expect(receipt?.outcome).toBe('failed');
    expect(await table.marks(root)).toEqual([]);
    expect(await table.row(root, 'd')).toBeUndefined();
    expect(await table.row(root, 'd/x.ts')).toMatchObject({ size: 1 });
    /* And a later start finds nothing of it left to recover. */
    await recoverOwner(provider, 'realm-a', new Set());
    expect(await table.marks(root)).toEqual([]);
  });

  it('R1: closes the mark of a move refused because its destination exists', async () => {
    const { provider, table } = boundProject();
    await withWriteScope(provider, { paths: ['a.ts', 'b.ts'] }, async () => {
      await provider.writeFile('a.ts', 'a');
      await provider.writeFile('b.ts', 'b');
    });
    const root = await rootIdOf(provider);
    const entries: BatchEntry[] = [{ op: 'move', from: 'a.ts', to: 'b.ts' }];

    const [receipt] = await withWriteScope(provider, batchWriteScope(entries), async () =>
      noteUnsettledEntries(provider, entries, await applyBatchWithPrimitives(provider, entries)),
    );

    expect(receipt?.outcome).toBe('failed');
    expect(await table.marks(root)).toEqual([]);
    expect(liveRows(await table.rows(root)).map(({ path }) => path)).toEqual(['a.ts', 'b.ts']);
  });

  it('R1: keeps an uncertain entry’s prefix open, and settles this realm’s refused one as its debt clears', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'd/x.ts', 'x');
    await write(provider, 'e/y.ts', 'y');
    const root = await rootIdOf(provider);
    const entries: BatchEntry[] = [
      { op: 'delete', path: 'd', kind: 'dir' },
      { op: 'delete', path: 'e', kind: 'dir' },
    ];
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await withWriteScope(provider, batchWriteScope(entries), async () =>
      noteUnsettledEntries(provider, entries, [
        { outcome: 'failed', error: Object.assign(new Error('ENOTEMPTY'), { code: 'ENOTEMPTY' }) },
        { outcome: 'uncertain', error: new Error('lost') },
      ]),
    );

    /* Its record clears its debt at once: the refused `d` settles with no tombstone; the uncertain `e` still holds files,
     * so it stays, also after a later record. */
    await write(provider, 'other.ts', 'o');
    expect(await table.marks(root)).toEqual([expect.objectContaining({ prefixes: ['e'] })]);
    expect(await table.row(root, 'd')).toBeUndefined();
  });

  it('R3 (accepted limitation, E1b-1F): a resolved debt’s prefix removal hides a dead mark opened under it after the move', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'a/x.ts', 'x');
    const root = await rootIdOf(provider);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const record = vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
    await withWriteScope(provider, batchWriteScope([{ op: 'move', from: 'a', to: 'b' }]), async () =>
      provider.rename('a', 'b'),
    );
    record.mockRestore();
    /* Another realm records b/z.ts after the move, then a third realm dies inside a write that empties it. */
    await provider.writeFile('b/z.ts', 'zzz');
    const own = await table.mark({
      realm: 'realm-d',
      requests: [{ root, paths: ['b/z.ts'], prefixes: [] }],
      origin: 'edit',
    });
    await table.record({ own, rows: [{ root, path: 'b/z.ts', stat: { size: 3, mtimeMs: 1 } }], prefixes: [] });
    await deadMark(table, { root, paths: ['b/z.ts'], prefixes: [] });
    await provider.writeFile('b/z.ts', '');

    /* This realm's next record clears its debt: `b` is removed whole at a raised version, the later row with it, as
     * round 4 does (review round 6), which keeps a moved-away file from coming back (S1). The dead mark opened under `b`
     * after the move is then settled without recovery: the accepted limitation E1b-1F's subtree measure lifts. */
    await write(provider, 'other.ts', 'o');
    expect(await table.row(root, 'b')).toMatchObject({ size: -1 });
    expect(await table.row(root, 'b/z.ts')).toBeUndefined();

    await recoverOwner(provider, 'realm-dead', new Set());
    expect(await flagOf(table, root, 'b/z.ts')).toBeUndefined();
    expect(await table.marks(root)).toEqual([]);
  });
});

/** CodeRabbit's review of #3249, checked in code: a skipped entry, and a file replaced by a directory in one scope. */
describe('E1b-1 review: skipped entries and a file made a directory', () => {
  it('records no removal of a tree write’s later-phase prefix that its halted changeset skipped (bare route)', async () => {
    const name = `tau-fs-trust-rows-${databaseSequence++}`;
    const table = openTrustTable(name)!;
    await table.chooseKey(exactPathKey);
    const provider = new MemoryProvider();
    bindTrust(provider, {
      table,
      realm: 'realm-a',
      key: exactPathKey,
      layout: 'project',
      policy: tauPathPolicy,
      storageRootKey: 'memory:rows',
    });
    await write(provider, 'taken.ts', 'mine');
    await write(provider, 'd/x.ts', 'x');
    const root = await rootIdOf(provider);
    /* The tree write's row, as E4c opens it: this realm owns `pull-1` at generation 1. */
    const request = indexedDB.open(name, 1);
    const database = await new Promise<IDBDatabase>((resolve) => {
      request.addEventListener('success', () => {
        resolve(request.result);
      });
    });
    const current = await table.snapshot(root);
    const transaction = database.transaction(['roots'], 'readwrite');
    transaction
      .objectStore('roots')
      .put({ root, version: current.version, treeWrite: { id: 'pull-1', owner: 'realm-a', generation: 1 } });
    await new Promise((resolve) => {
      transaction.addEventListener('complete', resolve);
    });
    database.close();

    const receipt = await applyChangesetToProvider(provider, {
      entries: [
        { op: 'write', path: 'taken.ts', data: 'theirs', create: true },
        { op: 'delete', path: 'd', recursive: true, phase: 1 },
      ],
      [treeWriteOriginKey]: { treeWrite: 'pull-1', generation: 1 },
    } as Changeset);

    expect(receipt.entries.map(({ outcome }) => outcome)).toEqual(['failed', 'skipped']);
    expect(await table.row(root, 'd')).toBeUndefined();
    expect(await table.row(root, 'd/x.ts')).toMatchObject({ size: 1 });
  });

  it('removes a file’s row when one scope deletes the file and makes a directory of its name', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'd', 'file');
    const root = await rootIdOf(provider);
    const entries: BatchEntry[] = [
      { op: 'delete', path: 'd', kind: 'file' },
      { op: 'mkdir', path: 'd' },
    ];

    await withWriteScope(provider, batchWriteScope(entries), async () => {
      await provider.unlink('d');
      await provider.mkdir('d');
    });

    /* The file's row is gone (its removal, at the file row's own version, is compacted at once: no mark is older). */
    const row = await table.row(root, 'd');
    expect(row === undefined || (isTombstone(row) && row.version === 1)).toBe(true);
    expect(liveRows(await table.rows(root)).map(({ path }) => path)).not.toContain('d');
  });

  it('writes nothing at a directory whose row is a tombstone already, so a prefix removal’s tombstone stays', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'd/x.ts', 'x');
    const root = await rootIdOf(provider);
    /* An older dead mark under `d`: the prefix tombstone is what settles it, so compaction keeps it. */
    await deadMark(table, { root, paths: ['d/y.ts'], prefixes: [] });
    await withWriteScope(provider, { paths: [], prefixes: ['d'] }, async () => {
      await provider.unlink('d/x.ts');
      await provider.rmdir('d');
    });
    const removed = await table.row(root, 'd');

    await withWriteScope(provider, batchWriteScope([{ op: 'mkdir', path: 'd' }]), async () => provider.mkdir('d'));

    expect(removed).toMatchObject({ size: -1 });
    expect(await table.row(root, 'd')).toEqual(removed);
  });
});

/** The re-review of round 6 (E1b-1 T1, T2). */
describe('E1b-1 review T1 and T2', () => {
  it('T1: a mkdir over a directory whose path still has a stale file row never hides an older dead mark under it', async () => {
    const { provider, table } = boundProject('realm-live');
    await write(provider, 'd', 'file');
    const root = await rootIdOf(provider);
    /* Realm A marks d, deletes the file, makes a directory there and dies before it records. */
    await table.mark({ realm: 'realm-a', requests: [{ root, paths: ['d'], prefixes: [] }], origin: 'edit' });
    await provider.unlink('d');
    await provider.mkdir('d');
    /* Its recovery leaves d undecided (F4(a)): the live file row at d stays. */
    await recoverOwner(provider, 'realm-a', new Set());
    expect(await table.row(root, 'd')).toMatchObject({ size: 4 });
    /* Realm B writes d/x, then dies inside a write that emptied it. */
    await write(provider, 'd/x.ts', 'old');
    await table.mark({ realm: 'realm-b', requests: [{ root, paths: ['d/x.ts'], prefixes: [] }], origin: 'edit' });
    await provider.writeFile('d/x.ts', '');
    /* The person makes d (it exists): the record finds a live file row at a directory and writes its removal. */
    const entries: BatchEntry[] = [{ op: 'mkdir', path: 'd', recursive: true }];
    const [receipt] = await withWriteScope(provider, batchWriteScope(entries), async () =>
      noteUnsettledEntries(provider, entries, await applyBatchWithPrimitives(provider, entries)),
    );

    expect(receipt?.outcome).toBe('applied');
    /* The stale file row is cleared, and nothing newer than it lands at d. */
    const cleared = await table.row(root, 'd');
    expect(cleared === undefined || (isTombstone(cleared) && cleared.version === 1)).toBe(true);
    await recoverOwner(provider, 'realm-b', new Set());
    expect(await flagOf(table, root, 'd/x.ts')).toEqual({ reason: 'possibly-incomplete' });
  });

  it('T2: an edit changeset whose later phase is skipped never tells another writer’s open scope', async () => {
    const { provider } = boundProject();
    await write(provider, 'taken.ts', 'mine');
    await write(provider, 'd/x.ts', 'x');

    const unsettled = await withWriteScope(provider, { paths: [], prefixes: ['d'] }, async (open) => {
      const receipt = await applyChangesetToProvider(provider, {
        entries: [
          { op: 'write', path: 'taken.ts', data: 'theirs', create: true },
          { op: 'delete', path: 'd', recursive: true, phase: 1 },
        ],
      });
      expect(receipt.entries.map(({ outcome }) => outcome)).toEqual(['failed', 'skipped']);
      return open.unsettled;
    });

    expect(unsettled).toBeUndefined();
  });
});

/** The re-review of round 7: a directory's removal never clears a flag. */
describe('E1b-1 review: a flagged row at a path made a directory', () => {
  it('keeps the flag, and the staged copy it names, when its path becomes a directory', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'd', 'file');
    const root = await rootIdOf(provider);
    /* A dead realm's replace of d was flagged with its copy kept. */
    const [dead] = await deadMark(table, { root, paths: ['d'], prefixes: [] });
    await table.recover({
      mark: dead!,
      rows: [
        {
          root,
          path: 'd',
          stat: { size: 4, mtimeMs: 1 },
          flag: { reason: 'possibly-incomplete', owner: 'realm-dead', staged: 'copy' },
        },
      ],
      prefixes: [],
      settled: ['d'],
      retain: true,
    });
    const flagged = await table.row(root, 'd');

    await withWriteScope(
      provider,
      batchWriteScope([
        { op: 'delete', path: 'd', kind: 'file' },
        { op: 'mkdir', path: 'd' },
      ]),
      async () => {
        await provider.unlink('d');
        await provider.mkdir('d');
      },
    );

    expect(await table.row(root, 'd')).toEqual(flagged);
    const kept = await table.keptBy('realm-dead');
    expect(kept.map(({ flag }) => flag?.staged)).toEqual(['copy']);
  });
});
