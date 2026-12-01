// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { exactPathKey, isTombstone, liveRows, openTrustTable } from '#backend/trust-table.js';
import type { MarkRequest, RowFlag, RowIds, TrustMark, TrustTable } from '#backend/trust-table.js';
import { entryIdsKey } from '#entry-ids.js';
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
const boundProject = (realm = 'realm-a'): { provider: MemoryProvider; table: TrustTable } => {
  const provider = new MemoryProvider();
  const table = newTable();
  bindTrust(provider, {
    table,
    realm,
    key: exactPathKey,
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
