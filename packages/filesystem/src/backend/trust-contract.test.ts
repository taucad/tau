// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Bytes } from '@taucad/utils/hash';
import { checkoutIdSchema, treeIdSchema } from '@taucad/project-core/checkout-id';
import { revisionId } from '@taucad/project-core/revision-id';
import { exactPathKey, openTrustTable } from '#backend/trust-table.js';
import { MemoryProvider } from '#backend/memory-provider.js';
import { resetEpoch } from '#backend/canary.js';
import { tauPathPolicy } from '#path-registry.js';
import { bindTrust, withWriteScope } from '#write-seam.js';
import type { AnsweredRow, MeasuredRecord, RootRecord, RowIds, TrustRow, TrustTable } from '#backend/trust-table.js';
import { engineOf, trustEnabled, trustEngines } from '#backend/trust-switch.js';
import type { TrustEngine, TrustMode } from '#backend/trust-switch.js';
import { createWorkspaceFileService } from '#testing/workspace-service-harness.js';

/**
 * The E1b contract, as E1b-1 builds the table's members: measured records and answered rows. An E1a row or `roots`
 * record still reads and is written over without losing a field.
 */

let databaseSequence = 0;

afterEach(() => {
  vi.restoreAllMocks();
});

const newTable = async (): Promise<{ table: TrustTable; name: string }> => {
  const name = `tau-fs-trust-contract-${databaseSequence++}`;
  const table = openTrustTable(name)!;
  await table.chooseKey(exactPathKey);
  return { table, name };
};

/** Write records straight into one of the table's stores, as an E1a build or a newer one would have left them. */
const putRaw = async (name: string, store: string, records: readonly unknown[]): Promise<void> => {
  const request = indexedDB.open(name, 1);
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('open failed'));
    });
  });
  try {
    const transaction = database.transaction([store], 'readwrite');
    for (const record of records) {
      transaction.objectStore(store).put(record);
    }
    await new Promise<void>((resolve, reject) => {
      transaction.addEventListener('complete', () => {
        resolve();
      });
      transaction.addEventListener('error', () => {
        reject(transaction.error ?? new Error('put failed'));
      });
    });
  } finally {
    database.close();
  }
};

const getRaw = async (name: string, store: string, key: IDBValidKey): Promise<unknown> => {
  const request = indexedDB.open(name, 1);
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('open failed'));
    });
  });
  try {
    const read = database.transaction([store], 'readonly').objectStore(store).get(key);
    return await new Promise((resolve, reject) => {
      read.addEventListener('success', () => {
        resolve(read.result);
      });
      read.addEventListener('error', () => {
        reject(read.error ?? new Error('get failed'));
      });
    });
  } finally {
    database.close();
  }
};

const answeredRow: AnsweredRow = {
  checkoutId: checkoutIdSchema.parse('live'),
  treeId: treeIdSchema.parse('a'.repeat(40)),
  epoch: 0,
  version: 1,
  head: undefined,
  rules: 'rules-fingerprint',
  ignores: 'ignore-context',
  entries: 'entries-digest',
};

/** A measure of `path`'s file whose noted epoch and row version are given. */
const measured = (path: string, token: Partial<MeasuredRecord['token']> = {}): MeasuredRecord => ({
  token: { root: 'root-a', path, epoch: 0, version: undefined, ...token },
  stat: { size: 3, mtimeMs: 1 },
  ids: { blobOid: 'b'.repeat(40), sha256: 'c'.repeat(64) },
});

/** One record of `paths` by `realm`, through its own mark, as the seam makes it. */
const recordPaths = async (table: TrustTable, paths: readonly string[], realm = 'realm-a'): Promise<void> => {
  const own = await table.mark({
    realm,
    requests: [{ root: 'root-a', paths, prefixes: [] }],
    origin: 'edit',
  });
  await table.record({
    own,
    rows: paths.map((path) => ({
      root: 'root-a',
      path,
      stat: { size: 1, mtimeMs: 1 },
    })),
    prefixes: [],
  });
};

describe('measured records (E1b-1)', () => {
  it('records a measure at its noted epoch and row version, stamped at the root version, which it does not raise', async () => {
    const { table, name } = await newTable();
    await recordPaths(table, ['a.ts', 'b.ts']);
    const noted = await table.row('root-a', 'a.ts');

    await expect(
      table.recordMeasured!({
        records: [measured('a.ts', { version: noted!.version }), measured('new.ts')],
      }),
    ).resolves.toEqual([true, true]);

    expect(await table.row('root-a', 'a.ts')).toEqual({
      root: 'root-a',
      path: 'a.ts',
      size: 3,
      mtimeMs: 1,
      version: 1,
      epoch: 0,
      origin: 'edit',
      ids: { blobOid: 'b'.repeat(40), sha256: 'c'.repeat(64) },
    });
    expect(await table.row('root-a', 'new.ts')).toMatchObject({
      version: 1,
      origin: 'measure',
      ids: { sha256: 'c'.repeat(64) },
    });
    await expect(getRaw(name, 'roots', 'root-a')).resolves.toEqual({
      root: 'root-a',
      version: 1,
    });
  });

  it('refuses a measure once a record moved the path’s version, or the epoch moved', async () => {
    const { table } = await newTable();
    await recordPaths(table, ['a.ts']);
    const noted = await table.row('root-a', 'a.ts');
    await recordPaths(table, ['a.ts'], 'realm-b');

    await expect(
      table.recordMeasured!({
        records: [measured('a.ts', { version: noted!.version }), measured('fresh.ts', { epoch: 1 })],
      }),
    ).resolves.toEqual([false, false]);
    expect(await table.row('root-a', 'a.ts')).not.toHaveProperty('ids');
    expect(await table.row('root-a', 'fresh.ts')).toBeUndefined();
  });

  it.each([
    ['its path', { paths: ['src/a.ts'], prefixes: [] }, true],
    ['an ancestor prefix', { paths: [], prefixes: ['src'] }, true],
    ['the whole root', { paths: [], prefixes: [''] }, false],
    ['an ancestor made by name', { paths: ['src'], prefixes: [] }, true],
  ])('refuses a measure while an open mark names %s', async (_case, named, other) => {
    const { table } = await newTable();
    await table.mark({
      realm: 'realm-b',
      requests: [{ root: 'root-a', ...named }],
      origin: 'edit',
    });

    await expect(
      table.recordMeasured!({
        records: [measured('src/a.ts'), measured('lib/a.ts')],
      }),
    ).resolves.toEqual([false, other]);
    expect(await table.row('root-a', 'src/a.ts')).toBeUndefined();
  });

  it('never measures over a flagged row, so only a write or the person clears a flag', async () => {
    const { table } = await newTable();
    const [dead] = await table.mark({
      realm: 'realm-dead',
      requests: [{ root: 'root-a', paths: ['a.ts'], prefixes: [] }],
      origin: 'edit',
    });
    await table.recover({
      mark: dead!,
      rows: [
        {
          root: 'root-a',
          path: 'a.ts',
          stat: { size: 3, mtimeMs: 1 },
          flag: { reason: 'possibly-incomplete' },
        },
      ],
      prefixes: [],
      settled: ['a.ts'],
    });
    const flagged = await table.row('root-a', 'a.ts');

    await expect(
      table.recordMeasured!({
        records: [measured('a.ts', { version: flagged!.version })],
      }),
    ).resolves.toEqual([false]);
    expect(await table.row('root-a', 'a.ts')).toEqual(flagged);
  });

  it('refuses a measure that names neither id (ruling 20)', async () => {
    const { table } = await newTable();

    await expect(
      table.recordMeasured!({
        // oxlint-disable-next-line tau-lint/id-declaration -- the malformed value ruling 20 refuses, which no type admits.
        records: [{ ...measured('a.ts'), ids: JSON.parse('{}') as RowIds }],
      }),
    ).resolves.toEqual([false]);
    await expect(table.recordMeasured!({ records: [] })).resolves.toEqual([]);
  });
});

describe('P23 (measure part)', () => {
  it('refuses the record of a measure across a reset that a same-size, same-mtime rewrite by a tab without the protocol forced', async () => {
    const { table } = await newTable();
    const provider = new MemoryProvider();
    bindTrust(provider, {
      table,
      realm: 'realm-a',
      key: exactPathKey,
      layout: 'project',
      policy: tauPathPolicy,
      storageRootKey: 'memory:p23',
    });
    expect(await resetEpoch({ table, store: provider })).toBe(true);
    /* One clock reading for every write, so the rewrite keeps the mtime as well as the size. */
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    await withWriteScope(provider, { paths: ['a.ts'] }, async () => provider.writeFile('a.ts', 'one'));
    const stored = await provider.readFile('.tau/index/root-id', 'utf8');
    const root = stored.trim();

    /* The reader notes the epoch and the row's version before its first stat, then stats, reads and hashes. */
    const recorded = await table.row(root, 'a.ts');
    const token = { root, path: 'a.ts', epoch: await table.epoch(), version: recorded?.version };
    const { size, mtimeMs } = await provider.stat('a.ts');
    const ids = { sha256: await sha256Bytes(await provider.readFile('a.ts')) };
    /* A tab without the protocol starts (its sweep removes a canary), rewrites the file at the same size and mtime, and
     * closes; a reset then raises the epoch. */
    for (const name of await provider.readdir('.tau-staging')) {
      // oxlint-disable-next-line no-await-in-loop -- one entry at a time, as the old sweep does.
      await provider.unlink(`.tau-staging/${name}`);
    }
    await provider.writeFile('a.ts', 'two');
    expect(await provider.stat('a.ts')).toMatchObject({ size, mtimeMs });
    expect(await resetEpoch({ table, store: provider })).toBe(true);

    await expect(table.recordMeasured!({ records: [{ token, stat: { size, mtimeMs }, ids }] })).resolves.toEqual([
      false,
    ]);
    expect(await table.row(root, 'a.ts')).not.toHaveProperty('ids');

    /* Measured again in the new epoch, the row names what the file holds now. */
    const now = { sha256: await sha256Bytes(await provider.readFile('a.ts')) };
    await expect(
      table.recordMeasured!({
        records: [{ token: { ...token, epoch: await table.epoch() }, stat: { size, mtimeMs }, ids: now }],
      }),
    ).resolves.toEqual([true]);
    expect(await table.row(root, 'a.ts')).toMatchObject({ ids: now });
  });
});

describe('answered rows (E1b-1)', () => {
  it('keeps an answered row only while the root version is the row’s, and reads it back parsed', async () => {
    const { table, name } = await newTable();
    await putRaw(name, 'roots', [
      {
        root: 'root-a',
        version: 1,
        treeWrite: { id: 'pull-1', owner: 'r', generation: 2 },
      },
    ]);

    await expect(table.keepAnswered!({ root: 'root-a', row: answeredRow })).resolves.toBe(true);
    await expect(table.answered!('root-a', answeredRow.checkoutId)).resolves.toEqual(answeredRow);
    await expect(getRaw(name, 'roots', 'root-a')).resolves.toEqual({
      root: 'root-a',
      version: 1,
      treeWrite: { id: 'pull-1', owner: 'r', generation: 2 },
      answered: { [answeredRow.checkoutId]: answeredRow },
    });

    await recordPaths(table, ['a.ts']);
    await expect(
      table.keepAnswered!({
        root: 'root-a',
        row: { ...answeredRow, treeId: treeIdSchema.parse('d'.repeat(40)) },
      }),
    ).resolves.toBe(false);
    await expect(table.answered!('root-a', answeredRow.checkoutId)).resolves.toEqual(answeredRow);
    await expect(table.answered!('root-b', answeredRow.checkoutId)).resolves.toBeUndefined();
  });

  it('keeps an answered row as parsed, with nothing beyond its fields (review F7)', async () => {
    const { table, name } = await newTable();
    const extended = { ...answeredRow, version: 0, extra: 'not a field' };

    await expect(table.keepAnswered!({ root: 'root-a', row: extended })).resolves.toBe(true);

    await expect(getRaw(name, 'roots', 'root-a')).resolves.toEqual({
      root: 'root-a',
      version: 0,
      answered: { [answeredRow.checkoutId]: { ...answeredRow, version: 0 } },
    });
  });

  it.each([
    ['a tree id that fails its schema', { treeId: 'not/a tree' }],
    ['a head that fails the revision id check', { head: '../HEAD' }],
    ['another checkout’s id', { checkoutId: 'other' }],
    ['no rules fingerprint', { rules: undefined }],
    ['a version that is not a count', { version: '1' }],
    ['no trusted-entries digest (ruling 25)', { entries: undefined }],
    ['an empty trusted-entries digest (ruling 25)', { entries: '' }],
  ])('reads a stored row with %s as no answered row (ruling 18)', async (_case, damage) => {
    const { table, name } = await newTable();
    await putRaw(name, 'roots', [
      {
        root: 'root-a',
        version: 1,
        answered: { [answeredRow.checkoutId]: { ...answeredRow, ...damage } },
      },
    ]);

    await expect(table.answered!('root-a', answeredRow.checkoutId)).resolves.toBeUndefined();
  });

  it('reads a stored head that passes the revision id check', async () => {
    const { table, name } = await newTable();
    const head = revisionId('e'.repeat(40));
    await putRaw(name, 'roots', [
      {
        root: 'root-a',
        version: 1,
        answered: { [answeredRow.checkoutId]: { ...answeredRow, head } },
      },
    ]);

    await expect(table.answered!('root-a', answeredRow.checkoutId)).resolves.toEqual({ ...answeredRow, head });
  });
});

describe('the trust switch stubs (E1b contract)', () => {
  it('allows Blink only', () => {
    expect(trustEngines).toEqual({
      blink: true,
      gecko: false,
      webkit: false,
      unknown: false,
    });
    expect(Object.entries(trustEngines).filter(([, allowed]) => allowed)).toEqual([['blink', true]]);
  });

  it('is off for every input and names no engine', () => {
    const modes: TrustMode[] = ['off', 'on'];
    const engines = Object.keys(trustEngines) as TrustEngine[];
    for (const mode of modes) {
      for (const engine of engines) {
        expect(trustEnabled({ mode, engine, registered: true, webLocks: true })).toBe(false);
      }
    }
    expect(engineOf('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0')).toBe(
      'unknown',
    );
    expect(engineOf(undefined)).toBe('unknown');
  });
});

describe('E1a rows and records under the E1b contract', () => {
  it("drops a row's ids when a record of its path carries none", async () => {
    const { table, name } = await newTable();
    const withIds = {
      root: 'root-a',
      path: 'main.ts',
      size: 3,
      mtimeMs: 10,
      version: 1,
      epoch: 0,
      origin: 'edit',
      ids: { blobOid: 'b'.repeat(40), sha256: 'c'.repeat(64) },
    };
    await putRaw(name, 'rows', [withIds]);
    await putRaw(name, 'roots', [{ root: 'root-a', version: 1 }]);

    const [own] = await table.mark({
      realm: 'realm-a',
      requests: [{ root: 'root-a', paths: ['main.ts'], prefixes: [] }],
      origin: 'edit',
    });
    await table.record({
      own: [own!],
      rows: [{ root: 'root-a', path: 'main.ts', stat: { size: 4, mtimeMs: 11 } }],
      prefixes: [],
    });

    const read = await table.row('root-a', 'main.ts');
    expect(read).toMatchObject({ size: 4, mtimeMs: 11, version: 2 });
    expect(read).not.toHaveProperty('ids');
  });

  it('reads an E1a-shaped row that carries no ids', async () => {
    const { table, name } = await newTable();
    const legacyRow = {
      root: 'root-a',
      path: 'main.ts',
      size: 3,
      mtimeMs: 10,
      version: 1,
      epoch: 0,
      origin: 'edit',
    };
    await putRaw(name, 'rows', [legacyRow]);

    const read: TrustRow | undefined = await table.row('root-a', 'main.ts');
    expect(read).toEqual(legacyRow);
    expect(read?.ids).toBeUndefined();
    await expect(table.rows('root-a')).resolves.toEqual([legacyRow]);
  });

  it('keeps an answered row on the roots record across a record and a recovery', async () => {
    const { table, name } = await newTable();
    const stored: RootRecord = {
      root: 'root-a',
      version: 4,
      answered: { [answeredRow.checkoutId]: answeredRow },
    };
    await putRaw(name, 'roots', [stored]);

    const [own] = await table.mark({
      realm: 'realm-a',
      requests: [{ root: 'root-a', paths: ['main.ts'], prefixes: [] }],
      origin: 'edit',
    });
    await table.record({
      own: [own!],
      rows: [{ root: 'root-a', path: 'main.ts', stat: { size: 1, mtimeMs: 2 } }],
      prefixes: [],
    });
    await expect(getRaw(name, 'roots', 'root-a')).resolves.toEqual({
      ...stored,
      version: 5,
    });

    const [dead] = await table.mark({
      realm: 'realm-dead',
      requests: [{ root: 'root-a', paths: ['other.ts'], prefixes: [] }],
      origin: 'edit',
    });
    await table.recover({
      mark: dead!,
      rows: [{ root: 'root-a', path: 'other.ts' }],
      prefixes: [],
      settled: ['other.ts'],
    });
    await expect(getRaw(name, 'roots', 'root-a')).resolves.toEqual({
      ...stored,
      version: 6,
      tombstones: ['other.ts'],
    });
  });

  it('writes a mark without operations as E1a did, and keeps operations a request names', async () => {
    const { table } = await newTable();
    const [plain] = await table.mark({
      realm: 'realm-a',
      requests: [{ root: 'root-a', paths: ['a.ts'], prefixes: [] }],
      origin: 'edit',
    });
    expect(plain).not.toHaveProperty('operations');

    const [named] = await table.mark({
      realm: 'realm-a',
      requests: [
        {
          root: 'root-a',
          paths: ['b.ts'],
          prefixes: [],
          operations: { 'b.ts': 'delete' },
        },
      ],
      origin: 'edit',
    });
    await table.note({ mark: named!, path: 'b.ts', note: { size: 0 } });
    const open = await table.marks('root-a');
    expect(open.find(({ paths }) => paths.includes('b.ts'))?.operations).toEqual({ 'b.ts': 'delete' });
  });
});

describe('the rooted view under the E1b contract', () => {
  it('leaves every trust member undefined', async () => {
    const { service } = await createWorkspaceFileService();
    try {
      for (const view of [
        service.createRootedFileSystem('/'),
        service.createRootedFileSystem('/', undefined, { placeholders: 'raw' }),
      ]) {
        expect(view.trustedEntries).toBeUndefined();
        expect(view.measure).toBeUndefined();
        expect(view.answered).toBeUndefined();
        expect(view.keepAnswered).toBeUndefined();
        expect(view.flagged).toBeUndefined();
      }
    } finally {
      service.dispose();
    }
  });
});
