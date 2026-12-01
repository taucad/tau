// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { checkoutIdSchema, treeIdSchema } from '@taucad/project-core/checkout-id';
import { exactPathKey, openTrustTable } from '#backend/trust-table.js';
import type { AnsweredRow, MeasuredRecord, RootRecord, TrustRow, TrustTable } from '#backend/trust-table.js';
import { engineOf, trustEnabled, trustEngines } from '#backend/trust-switch.js';
import type { TrustEngine, TrustMode } from '#backend/trust-switch.js';
import { createWorkspaceFileService } from '#testing/workspace-service-harness.js';

/**
 * The E1b contract: types and refusing stubs only. Nothing calls the new members yet, every stub refuses or answers
 * "off", and an E1a row or `roots` record still reads and is written over without losing a field.
 */

let databaseSequence = 0;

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
};

describe('the trust table stubs (E1b contract)', () => {
  it('refuses every measured record', async () => {
    const { table } = await newTable();
    const record: MeasuredRecord = {
      token: { root: 'root-a', path: 'main.ts', epoch: 0, version: undefined },
      stat: { size: 3, mtimeMs: 1 },
      ids: { blobOid: 'b'.repeat(40) },
    };
    await expect(table.recordMeasured!({ records: [record, record] })).resolves.toEqual([false, false]);
    await expect(table.recordMeasured!({ records: [] })).resolves.toEqual([]);
    await expect(table.row('root-a', 'main.ts')).resolves.toBeUndefined();
  });

  it('answers no answered row and keeps none', async () => {
    const { table, name } = await newTable();
    await putRaw(name, 'roots', [{ root: 'root-a', version: 1 }]);
    await expect(table.keepAnswered!({ root: 'root-a', row: answeredRow })).resolves.toBe(false);
    await expect(table.answered!('root-a', answeredRow.checkoutId)).resolves.toBeUndefined();
    await expect(getRaw(name, 'roots', 'root-a')).resolves.toEqual({
      root: 'root-a',
      version: 1,
    });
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
