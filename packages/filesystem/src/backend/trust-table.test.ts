// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryProvider } from '#backend/memory-provider.js';
import { withCrossTabLocks } from '#cross-tab-coordinator.js';
import { tauPathPolicy } from '#path-registry.js';
import {
  exactPathKey,
  keyedPath,
  openTrustTable,
  readRootId,
  registerRealm,
  setPathTokenFold,
  trustDeadlineMilliseconds,
} from '#backend/trust-table.js';
import type { MarkRequest, PathKey, TrustMark, TrustTable } from '#backend/trust-table.js';
import { workerTimings } from '#worker-timings.js';
import { bindTrust, withWriteScope } from '#write-seam.js';

const folded: PathKey = { case: 'folded', normalization: 'folded' };
let databaseSequence = 0;

const newTable = (): TrustTable => openTrustTable(`tau-fs-trust-test-${databaseSequence++}`)!;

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
  table.mark({ realm: 'realm-dead', requests: [request], origin: 'edit', key: exactPathKey });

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

  it('should mark a file delete by its path and remove its row when recorded', async () => {
    const { provider, table } = boundProject();
    await write(provider, 'gone.ts', 'x');
    let during: TrustMark[] = [];

    await withWriteScope(provider, { paths: ['gone.ts'] }, async () => {
      during = await openMarks(table, provider);
      await provider.unlink('gone.ts');
    });

    expect(during[0]?.paths).toEqual(['gone.ts']);
    expect(await table.rows(await rootIdOf(provider))).toEqual([]);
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
    const { provider, table } = boundProject();
    await write(provider, 'part.ts', 'old');
    let markedDuringWrite: TrustMark[] = [];

    /* The writer's realm dies inside the write: nothing after the mark runs, so its mark is what a reader finds. */
    await withWriteScope(provider, { paths: ['part.ts'] }, async () => {
      markedDuringWrite = await openMarks(table, provider);
    });

    expect(markedDuringWrite.map(({ paths }) => paths)).toEqual([['part.ts']]);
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
    /* Every row under either prefix is gone, so each path there is measured, never answered from an old row. */
    expect(await table.rows(root)).toEqual([]);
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
    /* The late mark is open and nothing recorded it: the path stays untrusted until it is measured. */
    expect(marks.map(({ paths }) => paths)).toEqual([['main.ts']]);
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
    const table = newTable();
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
    const table = newTable();

    expect(await table.chooseKey(undefined)).toEqual({ key: folded, tokens: folded, trusted: false });
    expect(await table.chooseKey(exactPathKey)).toEqual({ key: exactPathKey, tokens: exactPathKey, trusted: true });
    expect(await table.chooseKey(undefined)).toEqual({ key: exactPathKey, tokens: exactPathKey, trusted: true });
  });

  it('should keep the recorded key and turn trust off when the probe disagrees, folding tokens on either reading', async () => {
    const table = newTable();
    await table.chooseKey({ case: 'folded', normalization: 'exact' });

    expect(await table.chooseKey({ case: 'exact', normalization: 'folded' })).toEqual({
      key: { case: 'folded', normalization: 'exact' },
      tokens: folded,
      trusted: false,
    });
  });

  it('should let a deletion of the database through, and write the realm row again on its next mark', async () => {
    const name = `tau-fs-trust-test-${databaseSequence++}`;
    const table = openTrustTable(name)!;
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
    expect(await rowPaths(table, await rootIdOf(provider))).toEqual(['main.ts']);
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
