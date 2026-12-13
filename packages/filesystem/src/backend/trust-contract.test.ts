// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exactPathKey, openTrustTable } from '#backend/trust-table.js';
import type { TrustRow, TrustTable } from '#backend/trust-table.js';

/**
 * The E1b-1 contract's table: an E1a row or `roots` record still reads and is written over without losing a field,
 * including the answered rows an E1b build stored (STO-25 R-1 removed their reader).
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

describe('E1a rows and records under the E1b contract', () => {
  it('reads a row an E1b build stored with ids, and drops them when a record rewrites it (D4)', async () => {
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
      heldIds: { blobOid: 'd'.repeat(40) },
    };
    await putRaw(name, 'rows', [withIds]);
    await putRaw(name, 'roots', [{ root: 'root-a', version: 1 }]);
    await expect(table.row('root-a', 'main.ts')).resolves.toEqual(withIds);
    await expect(table.rows('root-a')).resolves.toEqual([withIds]);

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
    expect(read).not.toHaveProperty('heldIds');
  });

  it('recovers a dead mark over a row an E1b build stored with ids, dropping them (D4)', async () => {
    const { table, name } = await newTable();
    await putRaw(name, 'rows', [
      {
        root: 'root-a',
        path: 'main.ts',
        size: 3,
        mtimeMs: 10,
        version: 1,
        epoch: 0,
        origin: 'edit',
        ids: { blobOid: 'b'.repeat(40) },
        heldIds: { sha256: 'c'.repeat(64) },
      },
    ]);
    await putRaw(name, 'roots', [{ root: 'root-a', version: 1 }]);

    const [dead] = await table.mark({
      realm: 'realm-dead',
      requests: [{ root: 'root-a', paths: ['main.ts'], prefixes: [] }],
      origin: 'edit',
    });
    await expect(
      table.recover({
        mark: dead!,
        rows: [{ root: 'root-a', path: 'main.ts', stat: { size: 5, mtimeMs: 12 } }],
        prefixes: [],
        settled: ['main.ts'],
      }),
    ).resolves.toBe(true);

    const read = await table.row('root-a', 'main.ts');
    expect(read).toMatchObject({ size: 5, mtimeMs: 12, version: 2 });
    expect(read).not.toHaveProperty('ids');
    expect(read).not.toHaveProperty('heldIds');
    await expect(table.marks('root-a')).resolves.toEqual([]);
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
    await expect(table.rows('root-a')).resolves.toEqual([legacyRow]);
  });

  it('keeps an answered row an E1b build stored on the roots record across a record and a recovery', async () => {
    const { table, name } = await newTable();
    const stored = {
      root: 'root-a',
      version: 4,
      answered: {
        live: {
          checkoutId: 'live',
          treeId: 'a'.repeat(40),
          epoch: 0,
          version: 1,
          head: undefined,
          rules: 'rules-fingerprint',
          ignores: 'ignore-context',
          entries: 'entries-digest',
        },
      },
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
