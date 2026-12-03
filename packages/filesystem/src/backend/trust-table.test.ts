// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryProvider } from '#backend/memory-provider.js';
import { withCrossTabLocks } from '#cross-tab-coordinator.js';
import { tauPathPolicy } from '#path-registry.js';
import { OPFSProvider } from '#backend/opfs-provider.js';
import { createMockRootHandle } from '#testing/mock-handle-factory.js';
import {
  exactPathKey,
  foldedToken,
  keyedPath,
  openTrustTable,
  readRootId,
  registerRealm,
  setPathTokenFold,
  trustDeadlineMilliseconds,
} from '#backend/trust-table.js';
import type { MarkRequest, PathKey, TrustMark, TrustTable } from '#backend/trust-table.js';
import { workerTimings } from '#worker-timings.js';
import { noteUnsettledEntries } from '#backend/batch.js';
import { bindTrust, isVersionedRootPath, marksCover, recoverOwner, withWriteScope } from '#write-seam.js';

const folded: PathKey = { case: 'folded', normalization: 'folded' };
let databaseSequence = 0;

/**
 * A table with its `origin` record made, as registration makes it: a record is refused without one. The transaction
 * is opened before any other on the connection, so it commits first.
 */
const seeded = (table: TrustTable): TrustTable => {
  void table.chooseKey(exactPathKey);
  return table;
};

/** A fresh table, seeded unless `seed` is false (registration's own tests make the record). */
const newTable = (seed = true): TrustTable => {
  const table = openTrustTable(`tau-fs-trust-test-${databaseSequence++}`)!;
  return seed ? seeded(table) : table;
};

/** A memory provider that is one project, bound to a fresh table. */
const boundProject = (
  options: Readonly<{ table?: TrustTable; key?: PathKey; realm?: string }> = {},
): { provider: MemoryProvider; table: TrustTable } => {
  const provider = new MemoryProvider();
  const table = options.table ?? newTable();
  bindTrust(provider, {
    table,
    realm: options.realm ?? 'realm-a',
    key: options.key ?? exactPathKey,
    layout: 'project',
    policy: tauPathPolicy,
    storageRootKey: 'memory:test',
  });
  return { provider, table };
};

/** A memory provider that resolves every spelling of a name to one file, as WebKit on case-insensitive macOS does. */
const foldingProvider = (): MemoryProvider => {
  const inner = new MemoryProvider();
  const folds = new Set(['writeFile', 'readFile', 'stat', 'mkdir', 'exists']);
  return new Proxy(inner, {
    get: (target, property, receiver) => {
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' && typeof property === 'string' && folds.has(property)
        ? async (path: string, ...rest: unknown[]): Promise<unknown> =>
            Reflect.apply(value, target, [keyedPath(folded, path), ...rest])
        : value;
    },
  });
};

const rootIdOf = async (provider: MemoryProvider, root = ''): Promise<string> => {
  const id = await provider.readFile(`${root === '' ? '' : `${root}/`}.tau/index/root-id`, 'utf8');
  return id.trim();
};

const write = async (provider: MemoryProvider, path: string, content: string): Promise<void> =>
  withWriteScope(provider, { paths: [path] }, async () => provider.writeFile(path, content));

/** Every row path of a root, by its id. */
const rowPaths = async (table: TrustTable, root: string): Promise<string[]> => {
  const rows = await table.rows(root);
  return rows.map(({ path }) => path);
};

/** Every open mark of a root, by its id. */
const openMarks = async (table: TrustTable, provider: MemoryProvider): Promise<TrustMark[]> =>
  table.marks(await rootIdOf(provider));

/** Open a mark for a realm that died before it recorded. */
const deadMark = async (table: TrustTable, request: MarkRequest): Promise<TrustMark[]> =>
  table.mark({ realm: 'realm-dead', requests: [request], origin: 'edit' });

const pause = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

/** How far each counter moves from now on. */
const countsFrom = (): ((counter: 'trust.debt' | 'trust.unmarked') => number) => {
  const total = (counter: 'trust.debt' | 'trust.unmarked'): number =>
    workerTimings.summarize(0).counters[counter]?.total ?? 0;
  const before = { 'trust.debt': total('trust.debt'), 'trust.unmarked': total('trust.unmarked') };
  return (counter) => total(counter) - before[counter];
};

afterEach(() => {
  setPathTokenFold(undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * STO-25 E1a sub-lane 2: the trust table's rows and marks, registration and `root-id` (Tau Brain
 * `research/filesystem-speed-unified-design.md`, End state A). Each property names the part of it this sub-lane owns;
 * recovery, the canary, the reset and the precondition land in later sub-lanes.
 */
describe('trust table rows and marks', () => {
  it('should open a mark naming the path before the write, then record its row and remove the mark', async () => {
    const { provider, table } = boundProject();
    let during: TrustMark[] = [];

    await withWriteScope(provider, { paths: ['main.ts'] }, async () => {
      during = await openMarks(table, provider);
      await provider.writeFile('main.ts', 'export {};');
    });

    const root = await rootIdOf(provider);
    const stat = await provider.stat('main.ts');
    expect(during).toEqual([
      { root, realm: 'realm-a', sequence: 1, paths: ['main.ts'], prefixes: [], origin: 'edit', version: 0 },
    ]);
    expect(await table.marks(root)).toEqual([]);
    expect(await table.rows(root)).toEqual([
      { root, path: 'main.ts', size: 10, mtimeMs: stat.mtimeMs, version: 1, epoch: 0, origin: 'edit' },
    ]);
  });

  it('should raise the root version with each record and carry it into the next mark', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'a.ts', 'a');
    let during: TrustMark[] = [];

    await withWriteScope(provider, { paths: ['b.ts'] }, async () => {
      during = await openMarks(table, provider);
      await provider.writeFile('b.ts', 'bb');
    });

    expect(during.map(({ version }) => version)).toEqual([1]);
    const rows = await table.rows(await rootIdOf(provider));
    expect(rows.map(({ path, version }) => [path, version])).toEqual([
      ['a.ts', 1],
      ['b.ts', 2],
    ]);
  });

  it('should mark a file delete by its path and leave a tombstone row stamped with its version when recorded', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'gone.ts', 'x');
    let during: TrustMark[] = [];

    await withWriteScope(provider, { paths: ['gone.ts'] }, async () => {
      during = await openMarks(table, provider);
      await provider.unlink('gone.ts');
    });

    expect(during[0]?.paths).toEqual(['gone.ts']);
    expect(await table.rows(await rootIdOf(provider))).toEqual([
      expect.objectContaining({ path: 'gone.ts', size: -1, mtimeMs: -1, version: 2 }),
    ]);
  });

  it('should leave unversioned paths unmarked', async () => {
    const { provider, table } = boundProject();
    await provider.writeFile('kept.ts', 'k');
    await write(provider, 'kept.ts', 'k2');

    await withWriteScope(provider, { paths: ['.git/HEAD', '.tau/cache/x'] }, async () => {
      await provider.writeFile('.git/HEAD', 'ref: refs/heads/main\n');
      await provider.writeFile('.tau/cache/x', 'x');
    });

    expect(await rowPaths(table, await rootIdOf(provider))).toEqual(['kept.ts']);
  });

  it('P8 (mark part): a writer that dies after its mark leaves the mark open, naming its paths', async () => {
    const name = `tau-fs-trust-test-${databaseSequence++}`;
    const { provider } = boundProject({ table: seeded(openTrustTable(name)!) });
    await write(provider, 'part.ts', 'old');
    const root = await rootIdOf(provider);
    let marked: (() => void) | undefined;
    const markOpen = new Promise<void>((resolve) => {
      marked = resolve;
    });

    /* The writer's realm dies inside its write: the write never settles, so nothing after the mark ever runs. */
    void withWriteScope(provider, { paths: ['part.ts'] }, async () => {
      await provider.writeFile('part.ts', 'ne');
      marked?.();
      await new Promise<never>(() => {
        // The realm is gone.
      });
    });
    await markOpen;

    /* Another tab's connection finds the mark, and the row the writer had before. */
    const reader = openTrustTable(name)!;
    const marks = await reader.marks(root);
    const rows = await reader.rows(root);
    expect(marks.map(({ realm, paths }) => [realm, paths])).toEqual([['realm-a', ['part.ts']]]);
    expect(rows.map(({ size, version }) => [size, version])).toEqual([[3, 1]]);
  });

  it('P9 (record part): a later record removes the recorded path from an older mark and keeps its other paths', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'seed.ts', 's');
    const root = await rootIdOf(provider);
    /* A dead realm's mark over two paths, and one over a single path. */
    await deadMark(table, { root, paths: ['a.ts', 'b.ts'], prefixes: [] });
    await deadMark(table, { root, paths: ['a.ts'], prefixes: [] });

    await write(provider, 'a.ts', 'a');

    const marks = await table.marks(root);
    expect(marks.map(({ realm, paths }) => [realm, paths])).toEqual([['realm-dead', ['b.ts']]]);
  });

  it('P9 (record part): a later record removes an older mark whose notes name no staged sibling (an append)', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'log.txt', 'one\n');
    const root = await rootIdOf(provider);
    const [mark] = await deadMark(table, { root, paths: ['log.txt'], prefixes: [] });
    await table.note({ mark: mark!, path: 'log.txt', note: { prior: 4, size: 9 } });

    await write(provider, 'log.txt', 'two\n');

    expect(await table.marks(root)).toEqual([]);
  });

  it('P9 (token part): two writers to one path are serialised by its token, and each record removes its mark', async () => {
    const { provider, table } = boundProject();
    const order: string[] = [];
    const save = async (content: string): Promise<void> =>
      withCrossTabLocks(['memory:test:p.ts'], async () =>
        withWriteScope(provider, { paths: ['p.ts'] }, async () => {
          order.push(`start ${content}`);
          await provider.writeFile('p.ts', content);
          await pause(5);
          order.push(`end ${content}`);
        }),
      );

    await Promise.all([save('one'), save('two!')]);

    const root = await rootIdOf(provider);
    expect(order).toEqual(['start one', 'end one', 'start two!', 'end two!']);
    expect(await table.marks(root)).toEqual([]);
    const rows = await table.rows(root);
    expect(rows.map(({ size }) => size)).toEqual([4]);
  });

  it('P10 (mark part): a directory operation marks its prefix; a record of one path under it keeps the prefix mark', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'src/a.ts', 'a');
    await write(provider, 'src/deep/b.ts', 'b');
    const root = await rootIdOf(provider);
    await deadMark(table, { root, paths: [], prefixes: ['src'] });
    await write(provider, 'src/a.ts', 'a2');
    const older = await table.marks(root);
    expect(older.map(({ prefixes }) => prefixes)).toEqual([['src']]);

    let during: TrustMark[] = [];
    await withWriteScope(provider, { paths: [], prefixes: ['src', 'lib'] }, async () => {
      const open = await table.marks(root);
      during = open.filter(({ realm }) => realm === 'realm-a');
      await provider.rename('src', 'lib');
    });

    expect(during.map(({ prefixes }) => prefixes)).toEqual([['src', 'lib']]);
    /* Every row under either prefix is gone, so each path there is measured, never answered from an old row; each
     * prefix keeps one tombstone, stamped with the removal's version. */
    const rows = await table.rows(root);
    expect(rows.map(({ path, size }) => [path, size])).toEqual([
      ['lib', -1],
      ['src', -1],
    ]);
  });

  it('P6 (record part): a record that fails leaves the mark open as debt, and the write stands', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'log.txt', 'one\n');
    const root = await rootIdOf(provider);
    vi.spyOn(table, 'record').mockRejectedValue(new Error('quota'));
    const counted = countsFrom();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    for (let index = 0; index < 3; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each append in order.
      await withWriteScope(provider, { paths: ['log.txt'] }, async () => provider.appendFile('log.txt', 'more\n'));
    }

    expect(await provider.readFile('log.txt', 'utf8')).toBe('one\nmore\nmore\nmore\n');
    const debt = await table.marks(root);
    expect(debt.map(({ paths }) => paths)).toEqual([['log.txt'], ['log.txt'], ['log.txt']]);
    expect(counted('trust.debt')).toBe(3);
  });

  it('P7 (mark part): a mark not answered by its deadline leaves the write unmarked, and a late mark stays as debt', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const provider = new MemoryProvider();
    const marks: TrustMark[] = [];
    let release: (() => void) | undefined;
    const table = {
      ...newTable(),
      mark: async ({ realm, requests, origin }): Promise<TrustMark[]> => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        const opened = requests.map((request, index) => ({ ...request, realm, origin, sequence: index, version: 0 }));
        marks.push(...opened);
        return opened;
      },
      record: vi.fn(async () => undefined),
    } satisfies TrustTable;
    await provider.writeFile('.tau/index/root-id', 'root');
    bindTrust(provider, {
      table,
      realm: 'realm-a',
      key: exactPathKey,
      layout: 'project',
      policy: tauPathPolicy,
      storageRootKey: 'memory:test',
    });
    const counted = countsFrom();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const saved = write(provider, 'main.ts', 'saved');
    await vi.advanceTimersByTimeAsync(trustDeadlineMilliseconds);
    await saved;
    release?.();
    await vi.runAllTimersAsync();

    expect(await provider.readFile('main.ts', 'utf8')).toBe('saved');
    expect(counted('trust.unmarked')).toBe(1);
    /* The late mark is open and nothing recorded it: the path stays untrusted until it is measured, and it is debt. */
    expect(marks.map(({ paths }) => paths)).toEqual([['main.ts']]);
    expect(counted('trust.debt')).toBe(1);
    expect(table.record).not.toHaveBeenCalled();
  });

  it('P17: a realm on an older protocol than the table saves; it marks and records nothing', async () => {
    const name = `tau-fs-trust-test-${databaseSequence++}`;
    const table = openTrustTable(name)!;
    await table.register('realm-new');
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.addEventListener('success', () => {
        const transaction = request.result.transaction('origin', 'readwrite');
        transaction.objectStore('origin').put({ epoch: 0, protocol: 2, key: exactPathKey }, 'origin');
        transaction.addEventListener('complete', () => {
          request.result.close();
          resolve();
        });
        transaction.addEventListener('error', () => {
          reject(new Error('The origin record could not be seeded.'));
        });
      });
    });
    const { provider } = boundProject({ table });
    const counted = countsFrom();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await write(provider, 'main.ts', 'saved');

    const root = await rootIdOf(provider);
    expect(await provider.readFile('main.ts', 'utf8')).toBe('saved');
    expect(counted('trust.unmarked')).toBe(1);
    expect(await table.marks(root)).toEqual([]);
    expect(await table.rows(root)).toEqual([]);
  });
});

describe('root-id', () => {
  it('should make a root id once, under its lock, when two writers find none together', async () => {
    const provider = new MemoryProvider();

    const ids = await Promise.all(
      Array.from({ length: 4 }, async () =>
        readRootId({ provider, lockName: 'tau-fs-root-id:memory:test/p', root: 'p', create: true }),
      ),
    );

    expect(new Set(ids).size).toBe(1);
    expect(await rootIdOf(provider, 'p')).toBe(ids[0]);
  });

  it('should key rows by root id, so a recreated root finds none of the old rows', async () => {
    const table = newTable();
    const { provider } = boundProject({ table });
    await write(provider, 'main.ts', 'a');
    const old = await rootIdOf(provider);

    const recreated = boundProject({ table }).provider;
    await write(recreated, 'main.ts', 'a');

    expect(await rootIdOf(recreated)).not.toBe(old);
    expect(await table.rows(await rootIdOf(recreated))).toHaveLength(1);
    expect(await table.rows(old)).toHaveLength(1);
  });

  it('should drop the root rows, marks and version on the removal of the whole root, and never make an id for it', async () => {
    const table = newTable();
    const provider = new MemoryProvider();
    bindTrust(provider, {
      table,
      realm: 'realm-a',
      key: exactPathKey,
      layout: 'project-directories',
      policy: tauPathPolicy,
      storageRootKey: 'memory:root',
    });
    await write(provider, 'proj/main.ts', 'a');
    const root = await rootIdOf(provider, 'proj');
    await deadMark(table, { root, paths: ['proj/other.ts'], prefixes: [] });

    await withWriteScope(provider, { paths: [], prefixes: ['proj'], origin: 'remove-root' }, async () =>
      provider.applyBatch([{ op: 'delete', path: 'proj', kind: 'dir', recursive: true }]),
    );
    await provider.mkdir('husk/.tau', { recursive: true });
    await withWriteScope(provider, { paths: [], prefixes: ['husk'], origin: 'remove-root' }, async () => {
      await provider.rmdir('husk/.tau');
      await provider.rmdir('husk');
    });

    expect(await table.rows(root)).toEqual([]);
    expect(await table.marks(root)).toEqual([]);
    expect(await provider.exists('husk')).toBe(false);
  });
});

describe('registration', () => {
  it('should write the realm row before taking the owner lock, then record the probed key', async () => {
    const table = newTable(false);
    const steps: string[] = [];
    const { register } = table;
    vi.spyOn(table, 'register').mockImplementation(async (realm) => {
      await register(realm);
      steps.push('realm row');
    });

    const choice = await registerRealm({
      table,
      realm: 'realm-a',
      holdOwner: async () => {
        steps.push('owner lock');
      },
      probe: async () => {
        steps.push('probe');
        return folded;
      },
    });

    expect(steps).toEqual(['realm row', 'owner lock', 'probe']);
    expect(choice).toEqual({ key: folded, tokens: folded, trusted: true });
  });

  it('should keep the recorded key when the probe cannot run, and turn trust off when none was recorded', async () => {
    const table = newTable(false);

    expect(await table.chooseKey(undefined)).toEqual({ key: folded, tokens: folded, trusted: false });
    expect(await table.chooseKey(exactPathKey)).toEqual({ key: exactPathKey, tokens: exactPathKey, trusted: true });
    expect(await table.chooseKey(undefined)).toEqual({ key: exactPathKey, tokens: exactPathKey, trusted: true });
  });

  it('should keep the recorded key and turn trust off when the probe disagrees, folding tokens on either reading', async () => {
    const table = newTable(false);
    await table.chooseKey({ case: 'folded', normalization: 'exact' });

    expect(await table.chooseKey({ case: 'exact', normalization: 'folded' })).toEqual({
      key: { case: 'folded', normalization: 'exact' },
      tokens: folded,
      trusted: false,
    });
  });

  it('should let a deletion of the database through, and write the realm row again on its next mark', async () => {
    const name = `tau-fs-trust-test-${databaseSequence++}`;
    const table = seeded(openTrustTable(name)!);
    await table.register('realm-a');
    const { provider } = boundProject({ table });
    await write(provider, 'main.ts', 'a');

    await new Promise<void>((resolve, reject) => {
      const deletion = indexedDB.deleteDatabase(name);
      deletion.addEventListener('success', () => {
        resolve();
      });
      deletion.addEventListener('blocked', () => {
        reject(new Error('The deletion waited on an open connection.'));
      });
    });
    await write(provider, 'main.ts', 'b');

    const realms = await new Promise<unknown[]>((resolve) => {
      const request = indexedDB.open(name);
      request.addEventListener('success', () => {
        const read = request.result.transaction('realms').objectStore('realms').getAll();
        read.addEventListener('success', () => {
          request.result.close();
          resolve(read.result as unknown[]);
        });
      });
    });
    expect(realms).toEqual([{ owner: 'realm-a', protocol: 1 }]);
    /* A cleared database has no epoch: the record is refused (sub-lane 3), so the write's mark stays open as debt. */
    const root = await rootIdOf(provider);
    expect(await rowPaths(table, root)).toEqual([]);
    const marks = await table.marks(root);
    expect(marks.map(({ paths }) => paths)).toEqual([['main.ts']]);
  });

  it('should decide case and normalisation separately', () => {
    expect(keyedPath({ case: 'folded', normalization: 'exact' }, 'Café/Part.step')).toBe('café/part.step');
    expect(keyedPath({ case: 'exact', normalization: 'folded' }, 'Café/Part.step')).toBe('Café/Part.step');
    expect(keyedPath(exactPathKey, 'Café/Part.step')).toBe('Café/Part.step');
  });
});

describe('P35: the folded key on an engine that folds names', () => {
  it('(a) serialises two spellings of one file by the folded token, and one row describes the file', async () => {
    setPathTokenFold(folded);
    const table = newTable();
    const provider = foldingProvider();
    bindTrust(provider, {
      table,
      realm: 'realm-a',
      key: folded,
      layout: 'project',
      policy: tauPathPolicy,
      storageRootKey: 'memory:test',
    });
    const order: string[] = [];
    const save = async (spelling: string, token: string): Promise<void> =>
      withCrossTabLocks([token], async () =>
        withWriteScope(provider, { paths: [spelling] }, async () => {
          order.push(`start ${spelling}`);
          await provider.writeFile(spelling, spelling);
          await pause(5);
          order.push(`end ${spelling}`);
        }),
      );

    await Promise.all([save('Part.step', 'memory:test:Part.step'), save('part.step', 'memory:test:part.step')]);
    await Promise.all([save('é.step', 'memory:test:é.step'), save('é.step', 'memory:test:é.step')]);

    expect(order).toEqual([
      'start Part.step',
      'end Part.step',
      'start part.step',
      'end part.step',
      'start é.step',
      'end é.step',
      'start é.step',
      'end é.step',
    ]);
    expect(await rowPaths(table, await rootIdOf(provider))).toEqual(['part.step', 'é.step']);
  });

  it('(b) takes the folded tokens sorted by folded name, then the exact tokens in the old order, under distinct names', async () => {
    setPathTokenFold(folded);
    const requested: string[] = [];
    const request = navigator.locks.request.bind(navigator.locks);
    vi.spyOn(navigator.locks, 'request').mockImplementation((async (name: string, ...rest: unknown[]) => {
      requested.push(name);
      return (request as (...arguments_: unknown[]) => Promise<unknown>)(name, ...rest);
    }) as LockManager['request']);

    await withCrossTabLocks(['root:Zeta.ts', 'root:alpha.ts', { token: 'root:', shared: true }], async () => undefined);

    expect(requested).toEqual([
      'tau-fs-path-fold:root:',
      'tau-fs-path-fold:root:alpha.ts',
      'tau-fs-path-fold:root:zeta.ts',
      'tau-fs-write:root:',
      'tau-fs-write:root:Zeta.ts',
      'tau-fs-write:root:alpha.ts',
    ]);
  });

  it('(b) excludes an older tab that locks only the exact token of the same spelling', async () => {
    const order: string[] = [];
    let releaseOlder: (() => void) | undefined;
    const older = navigator.locks.request('tau-fs-write:root:part.step', async () => {
      order.push('older holds');
      await new Promise<void>((resolve) => {
        releaseOlder = resolve;
      });
      order.push('older releases');
    });
    await vi.waitFor(() => {
      expect(order).toEqual(['older holds']);
    });
    setPathTokenFold(folded);

    const newer = withCrossTabLocks(['root:part.step'], async () => {
      order.push('newer writes');
    });
    await pause(5);
    releaseOlder?.();
    await Promise.all([older, newer]);

    expect(order).toEqual(['older holds', 'older releases', 'newer writes']);
  });
});

/** A second realm's view of the same storage: the same files, its own write scopes and binding. */
const realmView = (storage: MemoryProvider): MemoryProvider => {
  const slots = new Map<symbol, unknown>();
  return new Proxy(storage, {
    get: (target, property) => {
      if (typeof property === 'symbol' && slots.has(property)) {
        return slots.get(property);
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value as (...arguments_: unknown[]) => unknown).bind(target) : value;
    },
    set: (target, property, value) => {
      if (typeof property === 'symbol') {
        slots.set(property, value);
        return true;
      }
      return Reflect.set(target, property, value, target);
    },
  });
};

/** Bind a provider that holds project directories. */
const bindDirectories = (
  provider: MemoryProvider,
  options: Readonly<{ table?: TrustTable; realm?: string; key?: PathKey }> = {},
): void => {
  bindTrust(provider, {
    ...(options.table === undefined ? {} : { table: options.table }),
    realm: options.realm ?? 'realm-a',
    key: options.key ?? exactPathKey,
    layout: 'project-directories',
    policy: tauPathPolicy,
    storageRootKey: 'memory:root',
  });
};

/** The `origin` record of a table's database, read as another connection would. */
const originRecord = async (name: string): Promise<unknown> =>
  new Promise((resolve) => {
    const request = indexedDB.open(name);
    request.addEventListener('success', () => {
      const read = request.result.transaction('origin').objectStore('origin').get('origin');
      read.addEventListener('success', () => {
        request.result.close();
        resolve(read.result);
      });
    });
  });

const removeRoot = async (provider: MemoryProvider, root: string): Promise<void> =>
  withWriteScope(provider, { paths: [], prefixes: [root], origin: 'remove-root' }, async () => {
    await provider.applyBatch([{ op: 'delete', path: root, kind: 'dir', recursive: true }]);
  });

/**
 * The first review's fixes (STO-25 E1a sub-lane 2, fix round 1), one scenario each, red before the fix.
 */
describe('fix round 1', () => {
  it('fix 1: a realm marks a root another realm removed and made again under its new id, not a cached dead one', async () => {
    const storage = new MemoryProvider();
    const table = newTable();
    const first = realmView(storage);
    const second = realmView(storage);
    bindDirectories(first, { table, realm: 'realm-1' });
    bindDirectories(second, { table, realm: 'realm-2' });
    await write(first, 'proj/main.ts', 'aaaa');
    const old = await rootIdOf(storage, 'proj');
    await removeRoot(second, 'proj');
    await write(second, 'proj/main.ts', 'bbbb');
    const current = await rootIdOf(storage, 'proj');
    let during: TrustMark[] = [];

    await withWriteScope(first, { paths: ['proj/main.ts'] }, async () => {
      during = await table.marks(current);
      await first.writeFile('proj/main.ts', 'cccc');
    });

    expect(current).not.toBe(old);
    expect(during.map(({ realm, paths }) => [realm, paths])).toEqual([['realm-1', ['proj/main.ts']]]);
    const rows = await table.rows(current);
    expect(rows.map(({ path, version }) => [path, version])).toEqual([['proj/main.ts', 2]]);
    expect(await table.rows(old)).toEqual([]);
  });

  it('fix 1: a scope nested in the removal of a root with no id never makes one', async () => {
    const table = newTable();
    const provider = new MemoryProvider();
    await provider.writeFile('proj/src/a.ts', 'old');
    bindDirectories(provider, { table });
    let madeMidRemoval = true;

    await withWriteScope(provider, { paths: [], prefixes: ['proj'], origin: 'remove-root' }, async () => {
      /* As `_clearProjectDirectoryContents` does through `applyUnlocked`: an edit-origin batch inside the removal. */
      await withWriteScope(provider, { paths: [], prefixes: ['proj/src'] }, async () =>
        provider.applyBatch([{ op: 'delete', path: 'proj/src', kind: 'dir', recursive: true }]),
      );
      madeMidRemoval = await provider.exists('proj/.tau/index/root-id');
      await provider.applyBatch([{ op: 'delete', path: 'proj', kind: 'dir', recursive: true }]);
    });
    await write(provider, 'proj/main.ts', 'new');

    expect(madeMidRemoval).toBe(false);
    expect(await rowPaths(table, await rootIdOf(provider, 'proj'))).toEqual(['proj/main.ts']);
  });

  it('fix 1: a checkout tree removed by a prefix scope and made again gets a fresh id on disk', async () => {
    const table = newTable();
    const provider = new MemoryProvider();
    bindDirectories(provider, { table });
    const tree = '.tau/checkouts/proj/c1';
    await write(provider, `${tree}/main.ts`, 'a');
    const old = await rootIdOf(provider, tree);

    await withWriteScope(provider, { paths: [], prefixes: [tree] }, async () =>
      provider.applyBatch([{ op: 'delete', path: tree, kind: 'dir', recursive: true }]),
    );
    await write(provider, `${tree}/main.ts`, 'b');

    const current = await rootIdOf(provider, tree);
    expect(current).not.toBe(old);
    expect(await rowPaths(table, current)).toEqual([`${tree}/main.ts`]);
  });

  it('fix 1: a removal whose mark misses its deadline leaves no cached id behind', async () => {
    const table = newTable();
    const provider = new MemoryProvider();
    bindDirectories(provider, { table });
    await write(provider, 'proj/a.ts', 'a');
    const old = await rootIdOf(provider, 'proj');
    vi.spyOn(table, 'mark').mockRejectedValueOnce(new Error('deadline'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await removeRoot(provider, 'proj');
    await write(provider, 'proj/b.ts', 'b');

    const current = await rootIdOf(provider, 'proj');
    expect(current).not.toBe(old);
    expect(await rowPaths(table, current)).toEqual(['proj/b.ts']);
  });

  it('fix 2: a write that throws records nothing, leaves its own mark as debt and another realm mark untouched', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'p.ts', 'old');
    const root = await rootIdOf(provider);
    await deadMark(table, { root, paths: ['p.ts'], prefixes: [] });
    const [before] = await table.rows(root);
    const counted = countsFrom();

    await expect(
      withWriteScope(provider, { paths: ['p.ts'] }, async () => {
        await provider.writeFile('p.ts', 'torn');
        throw new Error('writeAll made invalid progress');
      }),
    ).rejects.toThrow('invalid progress');

    const marks = await table.marks(root);
    expect(marks.map(({ realm, paths }) => [realm, paths])).toEqual([
      ['realm-a', ['p.ts']],
      ['realm-dead', ['p.ts']],
    ]);
    expect(await table.rows(root)).toEqual([before]);
    expect(counted('trust.debt')).toBe(1);
    expect(counted('trust.unmarked')).toBe(0);
  });

  it('fix 3: a mark never writes the origin key, so a failed probe pins nothing', async () => {
    const name = `tau-fs-trust-test-${databaseSequence++}`;
    const table = openTrustTable(name)!;
    const failed = await registerRealm({
      table,
      realm: 'realm-1',
      holdOwner: async () => undefined,
      probe: async () => undefined,
    });
    await deadMark(table, { root: 'r', paths: ['a.ts'], prefixes: [] });

    expect(failed?.trusted).toBe(false);
    expect(await originRecord(name)).toBeUndefined();
    expect(await table.chooseKey(exactPathKey)).toEqual({ key: exactPathKey, tokens: exactPathKey, trusted: true });
  });

  it('fix 3: a realm bound without the table marks and records nothing, and counts every versioned write', async () => {
    const provider = new MemoryProvider();
    bindDirectories(provider);
    const counted = countsFrom();

    await write(provider, 'proj/a.ts', 'a');
    await write(provider, 'proj/.git/HEAD', 'ref: refs/heads/main\n');

    expect(counted('trust.unmarked')).toBe(1);
    expect(counted('trust.debt')).toBe(0);
    expect(await provider.exists('proj/.tau/index/root-id')).toBe(false);
    expect(marksCover(provider, 'proj/a.ts')).toBe(false);
  });

  it('fix 3: registration that fails after the realm row returns no choice', async () => {
    const table = newTable(false);
    vi.spyOn(table, 'chooseKey').mockRejectedValue(new Error('aborted'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(
      await registerRealm({
        table,
        realm: 'realm-1',
        holdOwner: async () => undefined,
        probe: async () => exactPathKey,
      }),
    ).toBeUndefined();
  });

  it('fix 3: an OPFS realm whose probe cannot run is bound untrusted for its life and counts its writes', async () => {
    const root = createMockRootHandle() as unknown as FileSystemDirectoryHandle;
    const open = root.getDirectoryHandle.bind(root);
    /* The staging directory cannot be made, so the row-key probe cannot run. */
    Object.assign(root, {
      getDirectoryHandle: async (name: string, options?: FileSystemGetDirectoryOptions) =>
        name === '.tau' && options?.create === true
          ? Promise.reject(new DOMException('refused', 'InvalidStateError'))
          : open(name, options),
    });
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => root }, locks: navigator.locks });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const provider = new OPFSProvider({ trustPolicy: tauPathPolicy });
    await provider.initialize();
    const counted = countsFrom();

    await withWriteScope(provider, { paths: ['proj/a.ts'] }, async () => provider.writeFile('proj/a.ts', 'a'));

    vi.unstubAllGlobals();
    expect(counted('trust.unmarked')).toBe(1);
    expect(await originRecord('tau-fs-trust')).toBeUndefined();
    expect(await provider.exists('proj/.tau/index/root-id')).toBe(false);
  });

  it('fix 5: a record past its deadline does not commit after the locks are released', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const provider = new MemoryProvider();
    let gate: (() => void) | undefined;
    let committed = false;
    const table = {
      ...newTable(),
      mark: async ({ realm, requests, origin }): Promise<TrustMark[]> =>
        requests.map((request, index) => ({ ...request, realm, origin, sequence: index, version: 0 })),
      record: async ({ signal }): Promise<undefined> => {
        await new Promise<void>((resolve) => {
          gate = resolve;
        });
        signal?.throwIfAborted();
        committed = true;
        return undefined;
      },
    } satisfies TrustTable;
    await provider.writeFile('.tau/index/root-id', 'root');
    bindTrust(provider, {
      table,
      realm: 'realm-a',
      key: exactPathKey,
      layout: 'project',
      policy: tauPathPolicy,
      storageRootKey: 'memory:test',
    });
    const counted = countsFrom();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const saved = write(provider, 'main.ts', 'saved');
    await vi.advanceTimersByTimeAsync(trustDeadlineMilliseconds);
    await saved;
    gate?.();
    await vi.runAllTimersAsync();

    expect(committed).toBe(false);
    expect(counted('trust.debt')).toBe(1);
  });

  it('fix 5: a record whose deadline already passed opens no transaction', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'a.ts', 'a');
    const root = await rootIdOf(provider);
    const [mark] = await deadMark(table, { root, paths: ['a.ts'], prefixes: [] });
    const cancelled = new AbortController();
    cancelled.abort();

    await expect(
      table.record({ own: [mark!], rows: [{ root, path: 'a.ts' }], prefixes: [], signal: cancelled.signal }),
    ).rejects.toThrow();

    expect(await rowPaths(table, root)).toEqual(['a.ts']);
    expect(await table.marks(root)).toHaveLength(1);
  });

  it('fix 6: rows keep spellings apart that lower case keeps apart, while tokens fold them', async () => {
    const table = newTable();
    const { provider } = boundProject({ table, key: folded });

    await write(provider, 'Straße.ts', 'a');
    await write(provider, 'STRASSE.ts', 'b');
    await write(provider, 'ﬁle.ts', 'c');
    await write(provider, 'file.ts', 'd');

    expect(await rowPaths(table, await rootIdOf(provider))).toEqual(['file.ts', 'strasse.ts', 'straße.ts', 'ﬁle.ts']);
    expect(foldedToken(folded, 'Straße.ts')).toBe(foldedToken(folded, 'STRASSE.ts'));
    expect(foldedToken(folded, 'ﬁle.ts')).toBe(foldedToken(folded, 'file.ts'));
  });

  it('fix 7: the derived node_modules directory gets no marks, no rows and no root id', async () => {
    const table = newTable();
    const provider = new MemoryProvider();
    bindDirectories(provider, { table });
    const counted = countsFrom();

    await write(provider, 'tau-node-modules/pkg/index.d.ts', 'export {};');

    expect(isVersionedRootPath(tauPathPolicy, 'tau-node-modules/pkg/index.d.ts')).toBe(false);
    expect(await provider.exists('tau-node-modules/.tau/index/root-id')).toBe(false);
    expect(counted('trust.unmarked')).toBe(0);
  });
});

/**
 * The second review's fixes (STO-25 E1a sub-lane 2, fix round 2), one scenario each, red before the fix.
 */
describe('fix round 2', () => {
  it('fix 1 (R2): a root id whose making outlives its deadline is not written after the root is removed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const provider = new MemoryProvider();
    bindDirectories(provider, { table: newTable() });
    const mkdir = provider.mkdir.bind(provider);
    let release: (() => void) | undefined;
    vi.spyOn(provider, 'mkdir').mockImplementation(async (path, options) => {
      if (path === 'proj/.tau/index') {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return mkdir(path, options);
    });
    const counted = countsFrom();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const saved = write(provider, 'proj/main.ts', 'saved');
    await vi.advanceTimersByTimeAsync(trustDeadlineMilliseconds);
    await saved;
    expect(counted('trust.unmarked')).toBe(1);
    await removeRoot(provider, 'proj');
    release?.();
    await vi.runAllTimersAsync();

    expect(await provider.exists('proj/main.ts')).toBe(false);
    expect(await provider.exists('proj/.tau/index/root-id')).toBe(false);
  });

  it('fix round 3 (R2): a root id mkdir that finishes after the root is removed does not make the root again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const provider = new MemoryProvider();
    bindDirectories(provider, { table: newTable() });
    const mkdir = provider.mkdir.bind(provider);
    let release: (() => void) | undefined;
    vi.spyOn(provider, 'mkdir').mockImplementation(async (path, options) => {
      if (release === undefined && path.startsWith('proj/.tau')) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return mkdir(path, options);
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const saved = write(provider, 'proj/main.ts', 'saved');
    await vi.advanceTimersByTimeAsync(trustDeadlineMilliseconds);
    await saved;
    await removeRoot(provider, 'proj');
    release?.();
    await vi.runAllTimersAsync();

    expect(await provider.exists('proj')).toBe(false);
  });

  it('fix 2: a record whose signal aborts while its transaction is still open does not commit', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'a.ts', 'a');
    await write(provider, 'b.ts', 'b');
    const root = await rootIdOf(provider);
    await deadMark(table, { root, paths: ['a.ts', 'b.ts'], prefixes: [] });
    const own = await table.mark({
      realm: 'realm-a',
      requests: [{ root, paths: ['a.ts'], prefixes: [] }],
      origin: 'edit',
    });
    const deadline = new AbortController();
    const { put } = IDBObjectStore.prototype;
    /* The record's last request lands after its body returned: the deadline passes while it commits. */
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      ...input: Parameters<IDBObjectStore['put']>
    ) {
      const request = put.apply(this, input);
      if ((input[0] as Partial<TrustMark>).realm === 'realm-dead') {
        request.addEventListener('success', () => {
          deadline.abort();
        });
      }
      return request;
    });

    await expect(
      table.record({
        own,
        rows: [{ root, path: 'a.ts', stat: { size: 9, mtimeMs: 9 } }],
        prefixes: [],
        signal: deadline.signal,
      }),
    ).rejects.toThrow();

    vi.restoreAllMocks();
    const rows = await table.rows(root);
    expect(rows.find(({ path }) => path === 'a.ts')?.size).toBe(1);
    const marks = await table.marks(root);
    expect(marks.map(({ realm, paths }) => [realm, paths])).toEqual([
      ['realm-a', ['a.ts']],
      ['realm-dead', ['a.ts', 'b.ts']],
    ]);
  });

  it('fix 2: a record that commits after its deadline passed is not counted as debt', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const provider = new MemoryProvider();
    let gate: (() => void) | undefined;
    let committed = false;
    const table = {
      ...newTable(),
      mark: async ({ realm, requests, origin }): Promise<TrustMark[]> =>
        requests.map((request, index) => ({ ...request, realm, origin, sequence: index, version: 0 })),
      record: async (): Promise<undefined> => {
        await new Promise<void>((resolve) => {
          gate = resolve;
        });
        committed = true;
        return undefined;
      },
    } satisfies TrustTable;
    await provider.writeFile('.tau/index/root-id', 'root');
    bindTrust(provider, {
      table,
      realm: 'realm-a',
      key: exactPathKey,
      layout: 'project',
      policy: tauPathPolicy,
      storageRootKey: 'memory:test',
    });
    const counted = countsFrom();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const saved = write(provider, 'main.ts', 'saved');
    await vi.advanceTimersByTimeAsync(trustDeadlineMilliseconds);
    await saved;
    gate?.();
    await vi.runAllTimersAsync();

    expect(committed).toBe(true);
    expect(counted('trust.debt')).toBe(0);
  });
});

/**
 * STO-25 E1a sub-lane 5: recovery by owner lock, the realm's own debt cleared at its next successful record, and the
 * record made before the scope closes.
 */
describe('sub-lane 5: recovery and debt', () => {
  it('records a write before its scope closes, so its mark still names the path while the row is written', async () => {
    const { provider, table } = boundProject();
    const { record } = table;
    let covered: boolean | undefined;
    vi.spyOn(table, 'record').mockImplementation(async (input) => {
      covered = marksCover(provider, 'p.ts');
      return record(input);
    });

    await write(provider, 'p.ts', 'one');

    expect(covered).toBe(true);
    expect(marksCover(provider, 'p.ts')).toBe(false);
  });

  it('clears its debt at its next successful record: the path measured under its token, its row written', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'a.txt', 'one');
    const root = await rootIdOf(provider);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
    await write(provider, 'a.txt', 'longer');
    expect(await table.marks(root)).toHaveLength(1);

    await write(provider, 'b.txt', 'two');

    expect(await table.marks(root)).toEqual([]);
    const stat = await provider.stat('a.txt');
    expect(await table.rows(root)).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'a.txt', size: stat.size, mtimeMs: stat.mtimeMs })]),
    );
  });

  it('leaves a debt whose path token is held for a later record, never waiting on it', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'a.txt', 'one');
    const root = await rootIdOf(provider);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
    await write(provider, 'a.txt', 'longer');
    const granted = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    void navigator.locks.request('tau-fs-write:memory:test:a.txt', async () => {
      granted.resolve();
      await held.promise;
    });
    await granted.promise;

    await write(provider, 'b.txt', 'two');
    expect(await table.marks(root)).toHaveLength(1);

    held.resolve();
    await write(provider, 'c.txt', 'three');
    expect(await table.marks(root)).toEqual([]);
  });

  it('P8 (recovery part): a dead writer’s mark is measured and recorded, and removed in the same transaction', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'p.ts', 'old');
    const root = await rootIdOf(provider);
    await deadMark(table, { root, paths: ['p.ts'], prefixes: [] });
    /* The dead writer wrote, and died before its record. */
    await provider.writeFile('p.ts', 'new and longer');

    await expect(recoverOwner(provider, 'realm-dead', new Set())).resolves.toEqual({ removable: [], open: false });

    const stat = await provider.stat('p.ts');
    expect(await table.rows(root)).toEqual([
      expect.objectContaining({ path: 'p.ts', size: stat.size, mtimeMs: stat.mtimeMs }),
    ]);
    expect(await table.marks(root)).toEqual([]);
  });

  it('P10 (recovery part): a dead directory operation’s prefix mark drops every row under it, so each is measured', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'dir/a.ts', 'a');
    await write(provider, 'keep.ts', 'k');
    const root = await rootIdOf(provider);
    await deadMark(table, { root, paths: [], prefixes: ['dir'] });

    /* While the directory still holds files, the removal may never have run: the prefix stays in the mark, which keeps
     * every path under it untrusted until it is measured (E1b-1 review P1). */
    await expect(recoverOwner(provider, 'realm-dead', new Set())).resolves.toEqual({ removable: [], open: true });
    expect(await rowPaths(table, root)).toEqual(['dir/a.ts', 'keep.ts']);
    expect(await table.marks(root)).toEqual([expect.objectContaining({ prefixes: ['dir'] })]);

    /* Once the directory is gone, the removal ran: its rows go, and its prefix keeps one tombstone. */
    await provider.unlink('dir/a.ts');
    await provider.rmdir('dir');
    await recoverOwner(provider, 'realm-dead', new Set());

    expect(await rowPaths(table, root)).toEqual(['dir', 'keep.ts']);
    const directory = await table.row(root, 'dir');
    expect(directory?.size).toBe(-1);
    expect(await table.marks(root)).toEqual([]);
  });

  it('leaves a dead tree write’s mark to whoever resumes it: nothing measured or recorded', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'p.ts', 'old');
    const root = await rootIdOf(provider);
    const [before] = await table.rows(root);
    await table.mark({ realm: 'realm-dead', requests: [{ root, paths: ['p.ts'], prefixes: [] }], origin: 'pull-1' });
    await provider.writeFile('p.ts', 'half');

    await expect(recoverOwner(provider, 'realm-dead', new Set())).resolves.toEqual({ removable: [], open: true });

    expect(await table.rows(root)).toEqual([before]);
    expect(await table.marks(root)).toHaveLength(1);
  });

  it('flags a dead write in place whether or not its stat still matches its row: stat cannot prove it whole (P30)', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'same.ts', 'old');
    await write(provider, 'torn.ts', 'old');
    const root = await rootIdOf(provider);
    for (const path of ['same.ts', 'torn.ts']) {
      // oxlint-disable-next-line no-await-in-loop -- one dead mark per path.
      const [mark] = await deadMark(table, { root, paths: [path], prefixes: [] });
      // oxlint-disable-next-line no-await-in-loop -- noted as its writer would have.
      await table.note({ mark: mark!, path, note: { size: 3, inPlace: true } });
    }
    await provider.writeFile('torn.ts', 'ne');

    await recoverOwner(provider, 'realm-dead', new Set());

    const rows = await table.rows(root);
    expect(rows.find(({ path }) => path === 'same.ts')?.flag).toEqual({ reason: 'possibly-incomplete' });
    expect(rows.find(({ path }) => path === 'torn.ts')?.flag).toEqual({ reason: 'possibly-incomplete' });
    expect(await table.marks(root)).toEqual([]);
  });

  it('answers undefined for an owner the table never registered, so its staging is left as it is', async () => {
    const { provider } = boundProject();

    await expect(recoverOwner(provider, 'realm-unknown', new Set())).resolves.toBeUndefined();
  });
});

/** Round 4: what a batch entry that did not apply leaves the record of a scope (lows N5 and N6). */
describe('a scope with an entry that did not apply', () => {
  it('keeps a removal of the whole root whose delete did not apply as debt, never dropping the root (N5)', async () => {
    const table = newTable();
    const provider = new MemoryProvider();
    bindTrust(provider, {
      table,
      realm: 'realm-a',
      key: exactPathKey,
      layout: 'project-directories',
      policy: tauPathPolicy,
      storageRootKey: 'memory:root',
    });
    await write(provider, 'proj/main.ts', 'a');
    const root = await rootIdOf(provider, 'proj');
    vi.spyOn(table, 'recover').mockRejectedValue(new Error('The table refused the recovery.'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const entries = [{ op: 'delete', path: 'proj', kind: 'dir', recursive: true }] as const;
    await withWriteScope(provider, { paths: [], prefixes: ['proj'], origin: 'remove-root' }, async () =>
      noteUnsettledEntries(provider, entries, [{ outcome: 'uncertain', error: new Error('part removed') }]),
    );

    const kept = await table.rows(root);
    expect(kept.map(({ path }) => path)).toEqual(['proj/main.ts']);
    const debts = await table.marks(root);
    expect(debts.map(({ prefixes }) => prefixes)).toEqual([['proj']]);
  });

  it('records neither leg of a move that did not apply (N6)', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'a.ts', 'a');
    await write(provider, 'b.ts', 'b');
    const root = await rootIdOf(provider);
    const before = await table.rows(root);
    vi.spyOn(table, 'recover').mockRejectedValue(new Error('The table refused the recovery.'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const entries = [{ op: 'move', from: 'a.ts', to: 'b.ts', replace: true }] as const;
    await withWriteScope(provider, { paths: ['a.ts', 'b.ts'] }, async () => {
      await provider.writeFile('b.ts', 'half');
      return noteUnsettledEntries(provider, entries, [{ outcome: 'uncertain', error: new Error('moved part way') }]);
    });

    expect(await table.rows(root)).toEqual(before);
    const debts = await table.marks(root);
    expect(debts.map(({ paths }) => [...paths].sort())).toEqual([['a.ts', 'b.ts']]);
  });
});
