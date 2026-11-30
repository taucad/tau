/**
 * The trust table's rows, marks and registration (STO-25 E1a sub-lane 2; Tau Brain
 * `research/filesystem-speed-unified-design.md`, End state A: "Where it lives", the writer protocol's mark and record,
 * and registration).
 *
 * One IndexedDB database, `tau-fs-trust`, with five stores:
 * - `rows`, keyed by root id and path: what a writer last recorded for a file (size, mtime, the root's version, the
 *   origin's epoch, the write's origin).
 * - `marks`, keyed by root id, realm and sequence: the paths, or directory prefixes, a lock set is about to write, and
 *   the root's version when it opened. A mark stays open until its writer records, and a record removes its paths from
 *   every older mark. A mark left open is the realm's debt: its paths are not to be trusted until they are measured.
 * - `realms`, keyed by owner id: the protocol each realm speaks.
 * - `origin`, one record: the epoch, the table's protocol and the row key chosen at registration.
 * - `roots`, keyed by root id: the root's version counter, raised by each record.
 *
 * Nothing here is trusted yet: E1b reads the rows. The canary, the unmarked lock and the reset (which raises the epoch)
 * belong to later sub-lanes; until then the epoch is the one the origin record was made with.
 *
 * A root's id is `<root>/.tau/index/root-id`, made once. OPFS has no exclusive create, so a realm that finds none makes
 * it under the Web Lock `tau-fs-root-id:<storage root>/<root>`.
 *
 * @module
 */
import { randomUuid } from '@taucad/utils/id';
import { joinRelativePath } from '@taucad/utils/path';
import type { FileSystemProvider } from '#types.js';
import { isNotFoundError } from '#workspace-errors.js';

/** The protocol this build speaks. A table whose protocol is newer marks nothing for it (P17). @internal */
export const trustProtocol = 1;

/**
 * How long a mark or record may take before the writer stops waiting for it (the design's provisional table deadline).
 * Expiry only ever removes trust: a mark that completes late is left open, as debt.
 *
 * @internal
 */
export const trustDeadlineMilliseconds = 1000;

/**
 * Where a write came from: a person's or an agent's edit, a tree write (by its id and the generation it holds), or the
 * removal of the whole root. A tree write's origin is carried to the seam by sub-lane 4; until then every write is an
 * edit or a removal.
 *
 * @internal
 */
export type WriteOrigin = 'edit' | 'remove-root' | Readonly<{ treeWrite: string; generation: number }>;

/** How rows, marks and path tokens spell a path: each axis exact, or folded as the engine folds it. @internal */
export type PathKey = Readonly<{ case: 'exact' | 'folded'; normalization: 'exact' | 'folded' }>;

/** The key of an engine that keeps every spelling apart. @internal */
export const exactPathKey: PathKey = { case: 'exact', normalization: 'exact' };

/**
 * A path as a key spells it.
 *
 * @internal
 * @param key - The key.
 * @param path - A provider path.
 * @returns Its keyed spelling.
 */
export const keyedPath = (key: PathKey, path: string): string => {
  const normalized = key.normalization === 'folded' ? path.normalize('NFC') : path;
  return key.case === 'folded' ? normalized.toUpperCase().toLowerCase() : normalized;
};

/** One recorded file. @internal */
export type TrustRow = Readonly<{
  root: string;
  path: string;
  size: number;
  mtimeMs: number;
  version: number;
  epoch: number;
  origin: string;
}>;

/** One open mark. @internal */
export type TrustMark = Readonly<{
  root: string;
  realm: string;
  sequence: number;
  paths: readonly string[];
  prefixes: readonly string[];
  origin: string;
  /** The root's version when the mark was opened. */
  version: number;
}>;

/** What one root's mark names, in keyed paths. @internal */
export type MarkRequest = Readonly<{ root: string; paths: readonly string[]; prefixes: readonly string[] }>;

/** One path's record: its stat, or none when the path holds no file. @internal */
export type RowChange = Readonly<{ root: string; path: string; stat?: Readonly<{ size: number; mtimeMs: number }> }>;

type OriginRecord = { epoch: number; protocol: number; key?: PathKey };

/** What registration chose for this realm. @internal */
export type KeyChoice = Readonly<{
  /** The key rows and marks use: the one recorded in `origin`, or the probe's when none was. */
  key: PathKey;
  /** The fold path tokens take: folded on every axis that a reading folds or that no reading decided. */
  tokens: PathKey;
  /** False when the probe could not run and no key was recorded, or when it disagreed with the recorded one. */
  trusted: boolean;
}>;

/** The table's transactions. @internal */
export type TrustTable = Readonly<{
  /** Write the realm's `realms` row. */
  register: (realm: string) => Promise<void>;
  /** Record the probe's key in `origin` when none is, and say what the realm uses. */
  chooseKey: (probed: PathKey | undefined) => Promise<KeyChoice>;
  /**
   * Open one mark per request, in one transaction, for `realm` and its write's `origin`; refused when the table's
   * protocol is newer. A table with no `origin` record takes `key` as its key.
   */
  mark: (
    input: Readonly<{ realm: string; requests: readonly MarkRequest[]; origin: string; key: PathKey }>,
  ) => Promise<TrustMark[]>;
  /**
   * In one transaction: raise each root's version, write and remove rows, remove the rows under each prefix, remove
   * the writer's marks, and remove the recorded paths from every other mark of those roots.
   */
  record: (
    own: readonly TrustMark[],
    rows: readonly RowChange[],
    prefixes: ReadonlyArray<Readonly<{ root: string; prefix: string }>>,
  ) => Promise<void>;
  /** Remove a root's rows, marks and version. */
  dropRoot: (root: string) => Promise<void>;
  /** Every row of a root. */
  rows: (root: string) => Promise<TrustRow[]>;
  /** Every open mark of a root. */
  marks: (root: string) => Promise<TrustMark[]>;
}>;

const settle = async <Result>(request: IDBRequest<Result>): Promise<Result> =>
  new Promise((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('IndexedDB request failed.'));
    });
  });

const committed = async (transaction: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    transaction.addEventListener('complete', () => {
      resolve();
    });
    transaction.addEventListener('error', () => {
      reject(transaction.error ?? new Error('IndexedDB transaction failed.'));
    });
    transaction.addEventListener('abort', () => {
      reject(transaction.error ?? new Error('IndexedDB transaction aborted.'));
    });
  });

const sameKey = (left: PathKey, right: PathKey): boolean =>
  left.case === right.case && left.normalization === right.normalization;

/** Exact only when some reading decided the axis and every reading that did says exact. */
const tokenAxis = (axis: keyof PathKey, ...readings: ReadonlyArray<PathKey | undefined>): 'exact' | 'folded' => {
  const decided = readings.filter((reading) => reading !== undefined);
  return decided.length > 0 && decided.every((reading) => reading[axis] === 'exact') ? 'exact' : 'folded';
};

const markId = (mark: Pick<TrustMark, 'root' | 'realm' | 'sequence'>): [string, string, number] => [
  mark.root,
  mark.realm,
  mark.sequence,
];

/**
 * The trust table in IndexedDB, or `undefined` where the realm has none.
 *
 * @internal
 * @param databaseName - The database.
 * @returns The table.
 */
export const openTrustTable = (databaseName = 'tau-fs-trust'): TrustTable | undefined => {
  if (typeof indexedDB === 'undefined') {
    return undefined;
  }
  let opened: Promise<IDBDatabase> | undefined;
  const database = async (): Promise<IDBDatabase> => {
    opened ??= (async () => {
      const request = indexedDB.open(databaseName, 1);
      request.addEventListener('upgradeneeded', () => {
        const created = request.result;
        created.createObjectStore('rows', { keyPath: ['root', 'path'] });
        created.createObjectStore('marks', { keyPath: ['root', 'realm', 'sequence'] }).createIndex('root', 'root');
        created.createObjectStore('realms', { keyPath: 'owner' });
        created.createObjectStore('origin');
        created.createObjectStore('roots', { keyPath: 'root' });
      });
      const connection = await settle(request);
      /* A newer build's upgrade, or a deletion, must not wait on this tab: let go, and open afresh next time. */
      connection.addEventListener('versionchange', () => {
        connection.close();
        opened = undefined;
      });
      return connection;
    })();
    try {
      return await opened;
    } catch (error) {
      opened = undefined;
      throw error;
    }
  };
  /** One transaction: its body's reads are awaited in order, and it resolves once the transaction commits. */
  const run = async <Result>(
    stores: readonly string[],
    mode: IDBTransactionMode,
    body: (transaction: IDBTransaction) => Promise<Result>,
  ): Promise<Result> => {
    const connection = await database();
    const transaction = connection.transaction(stores, mode);
    const done = committed(transaction);
    try {
      const result = await body(transaction);
      await done;
      return result;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // Already finished.
      }
      try {
        await done;
      } catch {
        // The abort this caused.
      }
      throw error;
    }
  };
  let sequence = 0;
  const rowsUnder = (root: string, prefix?: string): IDBKeyRange =>
    prefix === undefined
      ? IDBKeyRange.bound([root, ''], [root, '￿'])
      : IDBKeyRange.bound([root, `${prefix}/`], [root, `${prefix}/￿`]);
  return {
    register: async (realm) =>
      run(['realms'], 'readwrite', async (transaction) => {
        transaction.objectStore('realms').put({ owner: realm, protocol: trustProtocol });
      }),
    chooseKey: async (probed) =>
      run(['origin'], 'readwrite', async (transaction) => {
        const store = transaction.objectStore('origin');
        const stored = (await settle(store.get('origin'))) as OriginRecord | undefined;
        const recorded = stored?.key;
        if (recorded === undefined && probed !== undefined) {
          store.put({ epoch: stored?.epoch ?? 0, protocol: stored?.protocol ?? trustProtocol, key: probed }, 'origin');
        }
        return {
          key: recorded ?? probed ?? { case: 'folded', normalization: 'folded' },
          tokens: {
            case: tokenAxis('case', recorded, probed),
            normalization: tokenAxis('normalization', recorded, probed),
          },
          trusted: probed === undefined ? recorded !== undefined : recorded === undefined || sameKey(recorded, probed),
        };
      }),
    mark: async ({ realm, requests, origin, key }) =>
      run(['origin', 'realms', 'roots', 'marks'], 'readwrite', async (transaction) => {
        const originStore = transaction.objectStore('origin');
        const stored = (await settle(originStore.get('origin'))) as OriginRecord | undefined;
        if (stored !== undefined && stored.protocol > trustProtocol) {
          throw new Error(`The trust table speaks protocol ${stored.protocol}; this build speaks ${trustProtocol}.`);
        }
        if (stored === undefined) {
          originStore.put({ epoch: 0, protocol: trustProtocol, key }, 'origin');
        }
        /* A cleared database lost the realm's row: write it again. */
        const realms = transaction.objectStore('realms');
        if ((await settle(realms.get(realm))) === undefined) {
          realms.put({ owner: realm, protocol: trustProtocol });
        }
        const marks: TrustMark[] = [];
        for (const request of requests) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, read in order.
          const root = (await settle(transaction.objectStore('roots').get(request.root))) as
            | { version: number }
            | undefined;
          sequence += 1;
          const mark: TrustMark = { ...request, realm, sequence, origin, version: root?.version ?? 0 };
          transaction.objectStore('marks').put(mark);
          marks.push(mark);
        }
        return marks;
      }),
    record: async (own, rows, prefixes) =>
      run(['origin', 'roots', 'rows', 'marks'], 'readwrite', async (transaction) => {
        const stored = (await settle(transaction.objectStore('origin').get('origin'))) as OriginRecord | undefined;
        const epoch = stored?.epoch ?? 0;
        const roots = transaction.objectStore('roots');
        const rowStore = transaction.objectStore('rows');
        const markStore = transaction.objectStore('marks');
        const touched = new Set([...own.map(({ root }) => root), ...rows.map(({ root }) => root)]);
        const versions = new Map<string, number>();
        for (const root of touched) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, read in order.
          const current = (await settle(roots.get(root))) as { version: number } | undefined;
          const version = (current?.version ?? 0) + 1;
          roots.put({ root, version });
          versions.set(root, version);
        }
        for (const { root, prefix } of prefixes) {
          rowStore.delete([root, prefix]);
          rowStore.delete(rowsUnder(root, prefix));
        }
        const origins = new Map(own.map((mark) => [mark.root, mark.origin]));
        for (const { root, path, stat } of rows) {
          if (stat === undefined) {
            rowStore.delete([root, path]);
          } else {
            rowStore.put({
              root,
              path,
              size: stat.size,
              mtimeMs: stat.mtimeMs,
              version: versions.get(root)!,
              epoch,
              origin: origins.get(root) ?? 'edit',
            } satisfies TrustRow);
          }
        }
        const mine = new Set(own.map((mark) => markId(mark).join('\0')));
        for (const mark of own) {
          markStore.delete(markId(mark));
        }
        for (const root of touched) {
          const recorded = new Set(rows.filter((row) => row.root === root).map(({ path }) => path));
          // oxlint-disable-next-line no-await-in-loop -- one transaction, read in order.
          const open = (await settle(markStore.index('root').getAll(root))) as TrustMark[];
          for (const mark of open) {
            const paths = mark.paths.filter((path) => !recorded.has(path));
            if (mine.has(markId(mark).join('\0')) || paths.length === mark.paths.length) {
              continue;
            }
            /* An older mark keeps its other paths; a prefix mark is not removed by a record of one path under it. */
            if (paths.length === 0 && mark.prefixes.length === 0) {
              markStore.delete(markId(mark));
            } else {
              markStore.put({ ...mark, paths });
            }
          }
        }
      }),
    dropRoot: async (root) =>
      run(['roots', 'rows', 'marks'], 'readwrite', async (transaction) => {
        transaction.objectStore('rows').delete(rowsUnder(root));
        transaction.objectStore('roots').delete(root);
        const markStore = transaction.objectStore('marks');
        for (const key of await settle(markStore.index('root').getAllKeys(root))) {
          markStore.delete(key);
        }
      }),
    rows: async (root) =>
      run(['rows'], 'readonly', async (transaction) =>
        settle(transaction.objectStore('rows').getAll(rowsUnder(root))),
      ) as Promise<TrustRow[]>,
    marks: async (root) =>
      run(['marks'], 'readonly', async (transaction) =>
        settle(transaction.objectStore('marks').index('root').getAll(root)),
      ) as Promise<TrustMark[]>,
  };
};

/**
 * Settle `work`, or reject at the table's deadline; the work itself is left to finish.
 *
 * @internal
 * @param work - A table transaction.
 * @returns What it resolves to.
 */
export const withinTrustDeadline = async <Result>(work: Promise<Result>): Promise<Result> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error('The trust table did not answer before its deadline.'));
        }, trustDeadlineMilliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** The fold this realm's path tokens take, once registration chose it: none until then. */
let tokenFold: PathKey | undefined;

/**
 * The fold this realm's path tokens take beside their exact names, or `undefined` when they take none.
 *
 * @internal
 * @returns The fold.
 */
export const pathTokenFold = (): PathKey | undefined => tokenFold;

/**
 * Set the fold this realm's path tokens take (registration sets it; a test resets it).
 *
 * @internal
 * @param fold - The fold, or `undefined` for exact tokens only.
 */
export const setPathTokenFold = (fold: PathKey | undefined): void => {
  tokenFold = fold === undefined || sameKey(fold, exactPathKey) ? undefined : fold;
};

/**
 * Register this realm: its `realms` row first, then its owner lock, then the key, chosen by a probe the engine answers
 * and recorded in `origin`.
 *
 * @internal
 * @param input - The table; this realm's owner id; what takes the realm's owner lock; and the probe, which reads the
 *   key from the engine, or `undefined` when it cannot run.
 * @returns What registration chose, or `undefined` when the realm could not register.
 */
export const registerRealm = async ({
  table,
  realm,
  holdOwner,
  probe,
}: Readonly<{
  table: TrustTable;
  realm: string;
  holdOwner: () => Promise<void>;
  probe: () => Promise<PathKey | undefined>;
}>): Promise<KeyChoice | undefined> => {
  let registered = true;
  try {
    await withinTrustDeadline(table.register(realm));
  } catch (error) {
    registered = false;
    console.warn('[filesystem] The realm could not register in the trust table; it writes unmarked.', error);
  }
  await holdOwner();
  if (!registered) {
    return undefined;
  }
  try {
    const choice = await withinTrustDeadline(table.chooseKey(await probe()));
    setPathTokenFold(choice.tokens);
    return choice;
  } catch (error) {
    console.warn('[filesystem] The realm could not choose its row key; it writes unmarked.', error);
    return undefined;
  }
};

/** Where a root keeps its id, relative to the root. */
const rootIdPath = '.tau/index/root-id';

/**
 * A root's id, read from `<root>/.tau/index/root-id`; made when absent and `create` is set, under the root's
 * `tau-fs-root-id:` Web Lock and read again under it.
 *
 * @internal
 * @param input - The root's provider; its `tau-fs-root-id:` lock; its provider path; and whether to make an id it
 *   lacks.
 * @returns The id, or `undefined` when the root has none and none was made.
 */
export const readRootId = async ({
  provider,
  lockName,
  root,
  create,
}: Readonly<{
  provider: Pick<FileSystemProvider, 'readFile' | 'writeFile' | 'mkdir'>;
  lockName: string;
  root: string;
  create: boolean;
}>): Promise<string | undefined> => {
  const path = joinRelativePath(root, rootIdPath);
  const read = async (): Promise<string | undefined> => {
    try {
      const content = await provider.readFile(path, 'utf8');
      const id = content.trim();
      return id === '' ? undefined : id;
    } catch (error) {
      if (isNotFoundError(error)) {
        return undefined;
      }
      throw error;
    }
  };
  const existing = await read();
  if (existing !== undefined || !create) {
    return existing;
  }
  const make = async (): Promise<string> => {
    const again = await read();
    if (again !== undefined) {
      return again;
    }
    const id = randomUuid();
    await provider.mkdir(joinRelativePath(root, '.tau/index'), { recursive: true });
    await provider.writeFile(path, id);
    return id;
  };
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  return locks === undefined ? make() : locks.request(lockName, { mode: 'exclusive' }, make);
};
