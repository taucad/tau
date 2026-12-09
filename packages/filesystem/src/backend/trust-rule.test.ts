// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Bytes } from '@taucad/utils/hash';
import { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { realmOwnerLockPrefix } from '#backend/uncommitted-changesets.js';
import { exactPathKey } from '#backend/trust-table.js';
import type { TrustMark, TrustRow, TrustSnapshot, TrustTable } from '#backend/trust-table.js';
import {
  canaryDirectories,
  committedCanary,
  releaseUnmarkedHolds,
  resetEpoch,
  unmarkedLockName,
} from '#backend/canary.js';
import {
  flaggedPaths,
  gitBlobOid,
  indexMarks,
  markNames,
  measureFiles,
  ruleFiles,
  trustAnswer,
  trustContextOf,
} from '#backend/trust-rule.js';
import type { RuleFile, TrustAnswer, TrustContext } from '#backend/trust-rule.js';
import { withWriteScope } from '#write-seam.js';
import { ProjectIndex } from '#project-index/project-index.js';
import { ProjectIndexes } from '#project-index/project-indexes.js';
import { workerTimings } from '#worker-timings.js';
import type { WorkspaceFileService } from '#workspace-file-service.js';
import { checkoutIdSchema, treeIdSchema } from '@taucad/project-core/checkout-id';
import {
  bindRealm,
  bindSeeded,
  idsOf,
  newSeededTable,
  newTrustWorld,
  projRootId,
  putRows,
  recordingIds,
  seedTrustReader,
  trustedOf,
  trustService,
  untrustedOf,
} from '#testing/trust-rows.js';

/*
 * STO-25 E1b-2: the trust rule (Tau Brain `research/filesystem-speed-unified-design.md`, End state A, "Trust rule"),
 * against rows seeded with ids as E1b-1's record will write them. Each test names what it holds.
 */

const encoder = new TextEncoder();

/** One project, `proj`, on a memory storage root, bound to a table whose records carry ids. */
type World = Readonly<{
  storage: MemoryProvider;
  table: TrustTable;
  name: string;
  context: TrustContext;
}>;

const newWorld = async (): Promise<World> => {
  const storage = new MemoryProvider();
  const { table, name } = await newSeededTable();
  await resetEpoch({ table, store: storage });
  const recording = recordingIds({ table, name, storage });
  bindSeeded(storage, {
    table: recording,
    realm: 'realm-live',
    key: exactPathKey,
    layout: 'project-directories',
    policy: tauPathPolicy,
    storageRootKey: 'memory:trust-rule',
  });
  /* The table the binding holds: a spy on it is a spy on what the rule reads. */
  return {
    storage,
    table: recording,
    name,
    context: trustContextOf(storage, 'on')!,
  };
};

const save = async ({ storage }: World, path: string, content: string): Promise<void> =>
  withWriteScope(storage, { paths: [path] }, async () => storage.writeFile(path, content));

const rootId = async ({ storage }: World): Promise<string> => projRootId(storage);

/** The stat pass over `paths`, as the view's index answers it. */
const statPass =
  ({ storage, context }: World, paths: readonly string[]) =>
  async (): Promise<readonly RuleFile[]> => {
    const entries = await Promise.all(
      paths.map(async (path) => {
        const stat = await storage.stat(`proj/${path}`).catch(() => undefined);
        return stat === undefined ? [] : [{ path, size: stat.size, mtimeMs: stat.mtimeMs }];
      }),
    );
    return ruleFiles(context, 'proj', entries.flat());
  };

const answer = async (world: World, paths: readonly string[] = ['a.ts']) =>
  trustAnswer({
    context: world.context,
    root: 'proj',
    files: statPass(world, paths),
  });

const rowOf = async (world: World, path: string): Promise<TrustRow> =>
  (await world.table.row(await rootId(world), path))!;

const holdLock = async (name: string, mode: LockMode = 'exclusive'): Promise<() => Promise<void>> => {
  const release = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const done = navigator.locks.request(name, { mode }, async () => {
    held.resolve();
    await release.promise;
  });
  await held.promise;
  return async () => {
    release.resolve();
    await done;
  };
};

const unmarkedHeld = async (): Promise<boolean> => {
  const { held = [] } = await navigator.locks.query();
  return held.some(({ name }) => name === unmarkedLockName);
};

let restoreReader: () => void = () => undefined;

beforeEach(() => {
  restoreReader = seedTrustReader();
});

afterEach(async () => {
  restoreReader();
  releaseUnmarkedHolds();
  vi.restoreAllMocks();
  await vi.waitFor(async () => {
    expect(await unmarkedHeld()).toBe(false);
  });
});

describe('the trust rule', () => {
  it('trusts a recorded file whose row carries ids, with the row’s stat, version and ids', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    const row = await rowOf(world, 'proj/a.ts');

    const result = await answer(world);

    expect(result.untrusted).toEqual([]);
    expect(result.trusted).toEqual([
      {
        path: 'a.ts',
        size: 4,
        mtimeMs: row.mtimeMs,
        version: row.version,
        ids: await idsOf(encoder.encode('aaaa')),
      },
    ]);
    expect(result).toMatchObject({
      epoch: await world.table.epoch(),
      version: row.version,
    });
  });

  it.each([
    ['an owner lock held with no realms row', async () => holdLock(`${realmOwnerLockPrefix}stranger-realm`)],
    ['the unmarked lock held shared', async () => holdLock(unmarkedLockName, 'shared')],
  ])('trusts nothing while %s', async (_name, hold) => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    expect(await trustedOf(answer(world))).toHaveLength(1);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const release = await hold();
    try {
      const result = await answer(world);
      expect(result.trusted).toEqual([]);
      expect(result.untrusted).toEqual([{ path: 'a.ts', reason: 'unmarked-writer' }]);
    } finally {
      await release();
    }
  });

  it.each(canaryDirectories)('trusts nothing once the canary is removed from %s', async (directory) => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    expect(await trustedOf(answer(world))).toHaveLength(1);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await world.storage.unlink(`${directory}/${(await committedCanary(world.table))!}`);

    expect(await trustedOf(answer(world))).toEqual([]);
    /* Rows recorded before the removal stay untrusted after the reset it starts: they are of the older epoch. */
    await vi.waitFor(async () => {
      expect(await world.table.epoch()).toBe(2);
    });
    expect(await untrustedOf(answer(world))).toEqual([{ path: 'a.ts', reason: 'epoch' }]);
  });

  it('never trusts a flagged row, though its stat matches and it carries ids', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    const row = await rowOf(world, 'proj/a.ts');
    await putRows(world.name, [{ ...row, flag: { reason: 'possibly-incomplete' } }]);

    const result = await answer(world);

    expect(result.trusted).toEqual([]);
    expect(result.untrusted).toEqual([{ path: 'a.ts', reason: 'flagged' }]);
  });

  it('reads a tombstone as no file, whether on the path or on a newer removal of an ancestor', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    await save(world, 'proj/src/b.ts', 'bbbb');
    const a = await rowOf(world, 'proj/a.ts');
    const b = await rowOf(world, 'proj/src/b.ts');
    await putRows(world.name, [
      { ...a, size: -1, mtimeMs: -1, ids: undefined },
      {
        ...b,
        path: 'proj/src',
        size: -1,
        mtimeMs: -1,
        version: b.version + 1,
        ids: undefined,
      },
    ]);

    const result = await answer(world, ['a.ts', 'src/b.ts']);

    expect(result.trusted).toEqual([]);
    expect(result.untrusted).toEqual([
      { path: 'a.ts', reason: 'tombstone' },
      { path: 'src/b.ts', reason: 'tombstone' },
    ]);
  });

  it('names why each other path is not trusted: another epoch, a stat mismatch, no ids, no row', async () => {
    const world = await newWorld();
    for (const path of ['epoch.ts', 'stat.ts', 'bare.ts', 'kept.ts']) {
      // oxlint-disable-next-line no-await-in-loop -- one save at a time.
      await save(world, `proj/${path}`, 'aaaa');
    }
    const epochRow = await rowOf(world, 'proj/epoch.ts');
    const bareRow = await rowOf(world, 'proj/bare.ts');
    const { ids: _ids, ...withoutIds } = bareRow;
    await putRows(world.name, [{ ...epochRow, epoch: epochRow.epoch - 1 }, withoutIds]);
    await world.storage.writeFile('proj/stat.ts', 'aaaaa');
    await world.storage.writeFile('proj/new.ts', 'n');

    const result = await answer(world, ['epoch.ts', 'stat.ts', 'bare.ts', 'kept.ts', 'new.ts']);

    expect(result.trusted.map(({ path }) => path)).toEqual(['kept.ts']);
    expect(result.untrusted).toEqual([
      { path: 'epoch.ts', reason: 'epoch' },
      { path: 'stat.ts', reason: 'stat' },
      { path: 'bare.ts', reason: 'no-ids' },
      { path: 'new.ts', reason: 'no-row' },
    ]);
  });

  it('does not trust a path an open mark names, by its path or by a prefix above it', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    await save(world, 'proj/src/b.ts', 'bbbb');
    await save(world, 'proj/c.ts', 'cccc');
    const root = await rootId(world);
    await world.table.register('realm-other');
    await world.table.mark({
      realm: 'realm-other',
      requests: [{ root, paths: ['proj/a.ts'], prefixes: ['proj/src'] }],
      origin: 'edit',
    });

    const result = await answer(world, ['a.ts', 'src/b.ts', 'c.ts']);

    expect(result.trusted.map(({ path }) => path)).toEqual(['c.ts']);
    expect(result.untrusted).toEqual([
      { path: 'a.ts', reason: 'marked' },
      { path: 'src/b.ts', reason: 'marked' },
    ]);
  });

  it('does not trust a row whose write was marked when the rule began and recorded while it read', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    await save(world, 'proj/b.ts', 'bbbb');
    const pass = statPass(world, ['a.ts', 'b.ts']);
    /* A save opens its mark before the rule starts, and writes and records while the stat pass runs. */
    const go = Promise.withResolvers<void>();
    const marked = Promise.withResolvers<void>();
    const writing = withWriteScope(world.storage, { paths: ['proj/a.ts'] }, async () => {
      marked.resolve();
      await go.promise;
      await world.storage.writeFile('proj/a.ts', 'AAAA');
    });
    await marked.promise;

    const result = await trustAnswer({
      context: world.context,
      root: 'proj',
      files: async () => {
        go.resolve();
        await writing;
        return pass();
      },
    });

    expect(result.trusted.map(({ path }) => path)).toEqual(['b.ts']);
    expect(result.untrusted).toEqual([{ path: 'a.ts', reason: 'newer-row' }]);
  });

  it('does not list a deleted path, and lists a path made again over its tombstone as a tombstone', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    await save(world, 'proj/b.ts', 'bbbb');
    await withWriteScope(world.storage, { paths: ['proj/a.ts', 'proj/b.ts'] }, async () => {
      await world.storage.unlink('proj/a.ts');
      await world.storage.unlink('proj/b.ts');
    });
    const removed = await rowOf(world, 'proj/a.ts');
    expect(removed.size).toBe(-1);

    /* Deleted: no file, so not judged at all. */
    const deleted = await answer(world, ['a.ts', 'b.ts']);
    expect(deleted.trusted).toEqual([]);
    expect(deleted.untrusted).toEqual([]);

    /* Made again by a writer the table did not see: a file over a tombstone. */
    await world.storage.writeFile('proj/b.ts', 'bbbb');
    const remade = await answer(world, ['a.ts', 'b.ts']);
    expect(remade.trusted).toEqual([]);
    expect(remade.untrusted).toEqual([{ path: 'b.ts', reason: 'tombstone' }]);
  });

  it('lets go of a table read that does not answer when the caller aborts', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    const controller = new AbortController();
    /* The snapshot never answers; the caller gives up while it is pending. */
    vi.spyOn(world.table, 'snapshot').mockImplementation(async () => {
      controller.abort(new Error('closed'));
      return new Promise<TrustSnapshot>(() => {
        /* A read that never answers. */
      });
    });

    const answering = trustAnswer({
      context: world.context,
      root: 'proj',
      files: statPass(world, ['a.ts']),
      signal: controller.signal,
    });

    await expect(answering).rejects.toThrow('closed');
  });

  it('judges 20,000 files against a mark naming 20,000 paths well within a second', () => {
    const paths = Array.from({ length: 20_000 }, (_, index) => `proj/src/d${String(index % 100)}/f${String(index)}.ts`);
    const mark: TrustMark = {
      root: 'r',
      realm: 'x',
      sequence: 1,
      paths: paths.map((path) => `${path}.other`),
      prefixes: ['proj/elsewhere'],
      origin: 'edit',
      version: 1,
    };
    const started = performance.now();
    const index = indexMarks([mark]);
    expect(paths.filter((path) => markNames(index, path))).toEqual([]);
    expect(markNames(indexMarks([{ ...mark, prefixes: ['proj/src/d7'] }]), 'proj/src/d7/f7.ts')).toBe(true);
    expect(markNames(indexMarks([{ ...mark, prefixes: [''] }]), 'proj/a.ts')).toBe(true);
    expect(markNames(indexMarks([{ ...mark, paths: ['proj/src'] }]), 'proj/src/d7/f7.ts')).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('trusts nothing of a root with no id (rule 1), nor once its id changed between the reads', async () => {
    const world = await newWorld();
    await world.storage.mkdir('proj', { recursive: true });
    await world.storage.writeFile('proj/a.ts', 'aaaa');
    expect(await untrustedOf(answer(world))).toEqual([{ path: 'a.ts', reason: 'other-root' }]);

    await save(world, 'proj/a.ts', 'aaaa');
    const result = await trustAnswer({
      context: world.context,
      root: 'proj',
      files: async () => {
        /* The root is removed and made again: its new id keys no row. */
        await world.storage.writeFile('proj/.tau/index/root-id', 'another-incarnation');
        return statPass(world, ['a.ts'])();
      },
    });
    expect(result.trusted).toEqual([]);
    expect(result.untrusted).toEqual([{ path: 'a.ts', reason: 'unmarked-writer' }]);
  });

  /*
   * Both hook the snapshot's read of the rows, after the first read of rules 1 and 2. At the rebase onto E1b-1 they
   * hook `snapshot` instead.
   */
  it('reads rules 1 and 2 again before it answers: an unmarked writer seen after the rows voids the answer', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const snapshot = world.table.snapshot.bind(world.table);
    let release: (() => Promise<void>) | undefined;
    vi.spyOn(world.table, 'snapshot').mockImplementationOnce(async (root) => {
      const read = await snapshot(root);
      release = await holdLock(unmarkedLockName, 'shared');
      return read;
    });

    try {
      const result = await trustAnswer({ context: world.context, root: 'proj', files: statPass(world, ['a.ts']) });

      expect(release).toBeDefined();
      expect(result.trusted).toEqual([]);
      expect(result.untrusted).toEqual([{ path: 'a.ts', reason: 'unmarked-writer' }]);
    } finally {
      await release?.();
    }
  });

  it('reads the epoch again before it answers: an unmarked rewrite and a reset after the snapshot void the answer', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const snapshot = world.table.snapshot.bind(world.table);
    let struck = false;
    vi.spyOn(world.table, 'snapshot').mockImplementationOnce(async (root) => {
      const read = await snapshot(root);
      struck = true;
      /* Once the snapshot has its epoch: a realm with no table rewrites the file at the same size and mtime, ends,
       * and a reset plants a new canary, so rule 2 holds again at a newer epoch. */
      const unmarked = bindRealm({ storage: world.storage, policy: tauPathPolicy }, 'realm-unmarked');
      await withWriteScope(unmarked, { paths: ['proj/a.ts'] }, async () => unmarked.writeFile('proj/a.ts', 'bbbb'));
      releaseUnmarkedHolds();
      await vi.waitFor(async () => {
        expect(await unmarkedHeld()).toBe(false);
      });
      expect(await resetEpoch({ table: world.table, store: world.storage })).toBe(true);
      return read;
    });

    const result = await trustAnswer({ context: world.context, root: 'proj', files: statPass(world, ['a.ts']) });

    expect(struck).toBe(true);
    await expect(world.storage.readFile('proj/a.ts', 'utf8')).resolves.toBe('bbbb');
    expect(result.trusted).toEqual([]);
  });

  it('trusts nothing when the table cannot be read', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(world.table, 'snapshot').mockRejectedValue(new Error('blocked'));

    expect(await untrustedOf(answer(world))).toEqual([{ path: 'a.ts', reason: 'unmarked-writer' }]);
  });
});

describe('a measure (the reader protocol)', () => {
  it('reads and hashes a few files at a time, and answers them in order', async () => {
    const world = await newWorld();
    const paths = Array.from({ length: 13 }, (_, index) => `f${String(index)}.ts`);
    for (const path of paths) {
      // oxlint-disable-next-line no-await-in-loop -- one save at a time.
      await save(world, `proj/${path}`, path);
    }
    let reading = 0;
    let most = 0;
    const read: Pick<MemoryProvider, 'stat' | 'readFile'> = {
      stat: world.storage.stat.bind(world.storage),
      readFile: (async (path: string) => {
        reading += 1;
        most = Math.max(most, reading);
        await new Promise((resolve) => {
          setTimeout(resolve, 5);
        });
        reading -= 1;
        return world.storage.readFile(path);
      }) as MemoryProvider['readFile'],
    };

    const measured = await measureFiles({
      context: world.context,
      root: 'proj',
      read,
      files: paths.map((path) => ({ path, providerPath: `proj/${path}` })),
    });

    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(4);
    expect(measured.map(({ path }) => path)).toEqual(paths);
    expect(measured.every(({ recorded }) => recorded)).toBe(true);
  });

  it('neither hashes nor records a file whose read the caller gave up during', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    const controller = new AbortController();
    const recordMeasured = vi.spyOn(world.table, 'recordMeasured');
    const digest = vi.spyOn(crypto.subtle, 'digest');
    const read: Pick<MemoryProvider, 'stat' | 'readFile'> = {
      stat: world.storage.stat.bind(world.storage),
      readFile: (async (path: string) => {
        const bytes = await world.storage.readFile(path);
        controller.abort(new Error('closed'));
        return bytes;
      }) as MemoryProvider['readFile'],
    };

    await expect(
      measureFiles({
        context: world.context,
        root: 'proj',
        read,
        files: [{ path: 'a.ts', providerPath: 'proj/a.ts' }],
        signal: controller.signal,
      }),
    ).rejects.toThrow('closed');
    expect(digest).not.toHaveBeenCalled();
    expect(recordMeasured).not.toHaveBeenCalled();
  });

  it('hands the record the caller’s signal with the deadline’s, so an abort while it records commits no row', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    const controller = new AbortController();
    let given: AbortSignal | undefined;
    vi.spyOn(world.table, 'recordMeasured').mockImplementationOnce(async ({ records, signal }) => {
      controller.abort(new Error('closed'));
      given = signal;
      return records.map(() => false);
    });

    await measureFiles({
      context: world.context,
      root: 'proj',
      read: world.storage,
      files: [{ path: 'a.ts', providerPath: 'proj/a.ts' }],
      signal: controller.signal,
    });

    expect(given?.aborted).toBe(true);
  });

  it('reads both ids and records them, and passes the table’s refusal through, counted', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    const refusals = (): number => workerTimings.summarize(0).counters['trust.measure-refused']?.total ?? 0;
    const before = refusals();

    const measured = await measureFiles({
      context: world.context,
      root: 'proj',
      read: world.storage,
      files: [
        { path: 'a.ts', providerPath: 'proj/a.ts' },
        { path: 'gone.ts', providerPath: 'proj/gone.ts' },
      ],
    });

    const stat = await world.storage.stat('proj/a.ts');
    expect(measured).toEqual([
      {
        path: 'a.ts',
        stat: { size: 4, mtimeMs: stat.mtimeMs },
        ids: await idsOf(encoder.encode('aaaa')),
        recorded: true,
      },
      { path: 'gone.ts', recorded: false },
    ]);
    expect(refusals() - before).toBe(0);

    /* A record the table refuses (its epoch, row version or marks moved) is passed through, and counted. */
    vi.spyOn(world.table, 'recordMeasured').mockResolvedValueOnce([false]);
    const [refused] = await measureFiles({
      context: world.context,
      root: 'proj',
      read: world.storage,
      files: [{ path: 'a.ts', providerPath: 'proj/a.ts' }],
    });
    expect(refused?.recorded).toBe(false);
    expect(refusals() - before).toBe(1);
  });

  it('notes the epoch and the row version before it reads, and says which records the table kept', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    const row = await rowOf(world, 'proj/a.ts');
    const recordMeasured = vi.fn(async ({ records }: { records: readonly unknown[] }) => records.map(() => true));
    const context = {
      ...world.context,
      table: { ...world.context.table, recordMeasured },
    };

    const [measured] = await measureFiles({
      context,
      root: 'proj',
      read: world.storage,
      files: [{ path: 'a.ts', providerPath: 'proj/a.ts' }],
    });

    expect(measured?.recorded).toBe(true);
    expect(recordMeasured).toHaveBeenCalledWith(
      expect.objectContaining({
        records: [
          {
            token: {
              root: await rootId(world),
              path: 'proj/a.ts',
              epoch: await world.table.epoch(),
              version: row.version,
            },
            stat: { size: 4, mtimeMs: row.mtimeMs },
            ids: await idsOf(encoder.encode('aaaa')),
          },
        ],
      }),
    );
  });

  it('reads a file again when it changed under the read, and gives up typed when it keeps changing', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    let reads = 0;
    const read: Pick<MemoryProvider, 'stat' | 'readFile'> = {
      stat: world.storage.stat.bind(world.storage),
      readFile: (async (path: string) => {
        reads += 1;
        await world.storage.writeFile(path, 'a'.repeat(4 + reads));
        return world.storage.readFile(path);
      }) as MemoryProvider['readFile'],
    };

    await expect(
      measureFiles({
        context: world.context,
        root: 'proj',
        read,
        files: [{ path: 'a.ts', providerPath: 'proj/a.ts' }],
      }),
    ).rejects.toMatchObject({ code: 'EAGAIN' });
    expect(reads).toBe(3);
  });
});

describe('the flagged paths (ruling 4)', () => {
  it('lists each flagged row under the view, its reason and whether a staged copy is kept', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    await save(world, 'proj/b.ts', 'bbbb');
    await save(world, 'proj/c.ts', 'cccc');
    const a = await rowOf(world, 'proj/a.ts');
    const b = await rowOf(world, 'proj/b.ts');
    await putRows(world.name, [
      { ...a, flag: { reason: 'possibly-incomplete' } },
      {
        ...b,
        flag: {
          reason: 'possibly-incomplete',
          owner: 'realm-dead',
          staged: 'sibling',
        },
      },
    ]);

    await expect(flaggedPaths({ context: world.context, root: 'proj', base: 'proj' })).resolves.toEqual([
      { path: 'a.ts', reason: 'possibly-incomplete', kept: false },
      { path: 'b.ts', reason: 'possibly-incomplete', kept: true },
    ]);
  });
});

describe('the blob id', () => {
  it('is git’s', async () => {
    await expect(gitBlobOid(new Uint8Array())).resolves.toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
    await expect(gitBlobOid(encoder.encode('hello\n'))).resolves.toBe('ce013625030ba8dba906f756967f9e9ca394464a');
    await expect(sha256Bytes(encoder.encode('hello\n'))).resolves.toBe(
      '5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03',
    );
  });
});

describe('the rooted view with trust on', () => {
  it('answers its root’s trusted entries after the stat compare, at the root’s version, and keeps an answered row', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await withWriteScope(world.live, { paths: ['proj/a.ts'] }, async () => world.live.writeFile('proj/a.ts', 'aaaa'));
    await withWriteScope(world.live, { paths: ['proj/src/b.ts'] }, async () =>
      world.live.writeFile('proj/src/b.ts', 'bbbb'),
    );
    const rows = await world.table.rows(await projRootId(world.storage));
    const flaggedRow = rows.find(({ path }) => path === 'proj/src/b.ts')!;
    await putRows(world.name, [{ ...flaggedRow, flag: { reason: 'possibly-incomplete' } }]);
    const service = trustService(world);
    try {
      const view = service.createRootedFileSystem('/proj', undefined, {
        placeholders: 'raw',
      });

      const answer = await view.trustedEntries!({
        admits: (path) => !path.startsWith('.tau'),
      });

      expect(answer.trusted.map(({ path, ids }) => [path, ids])).toEqual([
        ['a.ts', await idsOf(encoder.encode('aaaa'))],
      ]);
      expect(answer.untrusted).toEqual([{ path: 'src/b.ts', reason: 'flagged' }]);
      await expect(view.flagged!()).resolves.toEqual([
        { path: 'src/b.ts', reason: 'possibly-incomplete', kept: false },
      ]);
      await expect(view.measure!(['a.ts'])).resolves.toEqual([
        expect.objectContaining({
          path: 'a.ts',
          ids: await idsOf(encoder.encode('aaaa')),
          recorded: true,
        }),
      ]);
      await expect(view.answered!(checkoutIdSchema.parse('live'))).resolves.toBeUndefined();
      const row = {
        checkoutId: checkoutIdSchema.parse('live'),
        treeId: treeIdSchema.parse('a'.repeat(40)),
        epoch: answer.epoch,
        version: answer.version,
        head: undefined,
        rules: 'rules',
        ignores: 'ignores',
        entries: 'entries',
      };
      /* At the answer's version, which is the root's, the table keeps it; at another it does not. */
      await expect(view.keepAnswered!({ ...row, version: answer.version + 1 })).resolves.toBe(false);
      await expect(view.keepAnswered!(row)).resolves.toBe(true);
      await expect(view.answered!(checkoutIdSchema.parse('live'))).resolves.toMatchObject({ version: answer.version });
    } finally {
      service.dispose();
    }
  });

  it('sees a file written outside the index since it last looked: the stat compare runs first', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await withWriteScope(world.live, { paths: ['proj/a.ts'] }, async () => world.live.writeFile('proj/a.ts', 'aaaa'));
    const service = trustService(world);
    try {
      const view = service.createRootedFileSystem('/proj');
      const admits = (path: string): boolean => !path.startsWith('.tau');
      expect(await trustedOf(view.trustedEntries!({ admits }))).toHaveLength(1);
      /* A rewrite the index never heard of, of another size: only a fresh stat sees it. */
      await world.storage.writeFile('proj/a.ts', 'aaaaaaaa');

      expect(await untrustedOf(view.trustedEntries!({ admits }))).toEqual([{ path: 'a.ts', reason: 'stat' }]);
    } finally {
      service.dispose();
    }
  });

  it('takes exactly one snapshot of the table per answer, though the stat compare finds racy paths (E1b-2P)', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    /* As OPFS declares: a root whose mtimes are trustworthy keeps facts, so a compare can find them racy. */
    Object.defineProperty(world.storage, 'capabilities', {
      value: { ...world.storage.capabilities, trustworthyMtime: true },
    });
    await withWriteScope(world.live, { paths: ['proj/a.ts'] }, async () => world.live.writeFile('proj/a.ts', 'aaaa'));
    const service = trustService(world);
    try {
      const view = service.createRootedFileSystem('/proj');
      const admits = (path: string): boolean => !path.startsWith('.tau');
      /* Measured within the racy window of its write: the compare finds it racy, and a vouch for it would read the
       * rule a second time. */
      await view.facts!(['a.ts'], { digests: ['blobOid'] });
      const snapshot = vi.spyOn(world.table, 'snapshot');

      const answer = await view.trustedEntries!({ admits });

      expect(answer.trusted.map(({ path }) => path)).toEqual(['a.ts']);
      expect(snapshot).toHaveBeenCalledTimes(1);
    } finally {
      service.dispose();
    }
  });

  it('never answers from a cold index’s open whose walk began before the rule read its marks (E1b-2P)', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await withWriteScope(world.live, { paths: ['proj/a.ts'] }, async () => world.live.writeFile('proj/a.ts', 'aaaa'));
    await withWriteScope(world.live, { paths: ['proj/src/b.ts'] }, async () =>
      world.live.writeFile('proj/src/b.ts', 'bbbb'),
    );
    const service = trustService(world);
    const steps: string[] = [];
    /* The open's walk lists `proj` (a.ts as it is now), then waits in `proj/src` until the gate opens. */
    const gate = Promise.withResolvers<void>();
    const gated = Promise.withResolvers<void>();
    const list = world.storage.readdirWithStats.bind(world.storage);
    let held = false;
    vi.spyOn(world.storage, 'readdirWithStats').mockImplementation(async (path) => {
      const listed = await list(path);
      if (path === 'proj/src' && !held) {
        held = true;
        steps.push('walk listed a.ts, waits');
        gated.resolve();
        await gate.promise;
      }
      return listed;
    });
    /* The second answer's read of the open marks: the point its stat pass must come after. */
    const marks = world.table.marks.bind(world.table);
    const secondMarks = Promise.withResolvers<void>();
    let markReads = 0;
    vi.spyOn(world.table, 'marks').mockImplementation(async (root) => {
      const read = await marks(root);
      markReads += 1;
      if (markReads === 2) {
        steps.push('second answer read its marks');
        secondMarks.resolve();
      }
      return read;
    });
    try {
      const view = service.createRootedFileSystem('/proj');
      const admits = (path: string): boolean => !path.startsWith('.tau');
      /* The first answer starts the index's open, whose walk the second joins. */
      const first = view.trustedEntries!({ admits });
      await gated.promise;
      /* A rewrite the index never hears of, of another size, after the walk listed it and before the second answer
       * read its marks: only a stat pass after those reads sees it. */
      await world.storage.writeFile('proj/a.ts', 'aaaaaaaa');
      steps.push('a.ts rewritten');
      const second = view.trustedEntries!({ admits });
      await secondMarks.promise;
      gate.resolve();
      steps.push('walk released');
      const [, answer] = await Promise.all([first, second]);

      expect(steps).toEqual([
        'walk listed a.ts, waits',
        'a.ts rewritten',
        'second answer read its marks',
        'walk released',
      ]);
      expect(answer.trusted.map(({ path }) => path)).toEqual(['src/b.ts']);
      expect(answer.untrusted).toEqual([{ path: 'a.ts', reason: 'stat' }]);
    } finally {
      gate.resolve();
      service.dispose();
    }
  });
  /** The service's Project Indexes and the first index `ready` answered, captured as `ready` is called. */
  const capturingIndexes = (): (() => Promise<Readonly<{ indexes: ProjectIndexes; index: ProjectIndex }>>) => {
    const { ready } = ProjectIndexes.prototype;
    let first: Readonly<{ indexes: ProjectIndexes; index: Promise<ProjectIndex> }> | undefined;
    vi.spyOn(ProjectIndexes.prototype, 'ready').mockImplementation(async function (
      this: ProjectIndexes,
      ...arguments_
    ) {
      const index = ready.apply(this, arguments_);
      first ??= { indexes: this, index };
      return index;
    });
    return async () => ({ indexes: first!.indexes, index: await first!.index });
  };

  /**
   * A warm root, `a.ts` and `src/b.ts` recorded, an older walk held in `proj/src` after it listed `a.ts`, and `a.ts`
   * then rewritten at another size where no mark records it (rule 4 alone guards it). The older walk is released once
   * the answer (the `marksRead`th read of the open marks) has read its marks.
   */
  const warmRace = async (
    marksRead: number,
    run: (
      input: Readonly<{
        view: ReturnType<WorkspaceFileService['createRootedFileSystem']>;
        admits: (path: string) => boolean;
      }>,
    ) => Readonly<{ older: Promise<unknown>; answer: () => Promise<TrustAnswer> }>,
  ): Promise<Readonly<{ steps: string[]; answer: TrustAnswer }>> => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await withWriteScope(world.live, { paths: ['proj/a.ts'] }, async () => world.live.writeFile('proj/a.ts', 'aaaa'));
    await withWriteScope(world.live, { paths: ['proj/src/b.ts'] }, async () =>
      world.live.writeFile('proj/src/b.ts', 'bbbb'),
    );
    const service = trustService(world);
    const steps: string[] = [];
    const gate = Promise.withResolvers<void>();
    try {
      const view = service.createRootedFileSystem('/proj');
      const admits = (path: string): boolean => !path.startsWith('.tau');
      /* Warm: the index is open and complete. */
      expect(await trustedOf(view.trustedEntries!({ admits }))).toHaveLength(2);
      const gated = Promise.withResolvers<void>();
      const list = world.storage.readdirWithStats.bind(world.storage);
      let held = false;
      vi.spyOn(world.storage, 'readdirWithStats').mockImplementation(async (path) => {
        const listed = await list(path);
        if (path === 'proj/src' && !held) {
          held = true;
          steps.push('older walk listed a.ts, waits');
          gated.resolve();
          await gate.promise;
        }
        return listed;
      });
      const marks = world.table.marks.bind(world.table);
      let reads = 0;
      vi.spyOn(world.table, 'marks').mockImplementation(async (root) => {
        const read = await marks(root);
        reads += 1;
        if (reads === marksRead) {
          steps.push('answer read its marks', 'older walk released');
          gate.resolve();
        }
        return read;
      });
      const begin = ProjectIndex.prototype.beginObservation;
      let begun = 0;
      vi.spyOn(ProjectIndex.prototype, 'beginObservation').mockImplementation(function (this: ProjectIndex) {
        begun += 1;
        steps.push(begun === 1 ? 'older walk began' : 'fresh walk began');
        return begin.apply(this);
      });
      const merge = ProjectIndex.prototype.completeObservation;
      let merges = 0;
      vi.spyOn(ProjectIndex.prototype, 'completeObservation').mockImplementation(function (
        this: ProjectIndex,
        ...arguments_
      ) {
        merges += 1;
        steps.push(merges === 1 ? 'older walk merged' : 'fresh walk merged');
        return merge.apply(this, arguments_);
      });
      const { statTree } = ProjectIndex.prototype;
      vi.spyOn(ProjectIndex.prototype, 'statTree').mockImplementation(function (this: ProjectIndex, ...arguments_) {
        steps.push('answer read the index');
        return statTree.apply(this, arguments_);
      });
      const { older, answer: answering } = run({ view, admits });
      await gated.promise;
      await world.storage.writeFile('proj/a.ts', 'aaaaaaaa');
      steps.push('a.ts rewritten');
      const answer = await answering();
      await older;
      return { steps, answer };
    } finally {
      gate.resolve();
      service.dispose();
    }
  };

  /* The answer's own walk begins only once the older one has merged, so nothing listed before its marks merges last. */
  const raced = [
    'older walk began',
    'older walk listed a.ts, waits',
    'a.ts rewritten',
    'answer read its marks',
    'older walk released',
    'older walk merged',
    'fresh walk began',
    'fresh walk merged',
  ];

  it('never answers from an older walk on a warm index: it waits for that walk, then lists (E1b-2P)', async () => {
    const { steps, answer } = await warmRace(1, ({ view, admits }) => ({
      /* A cut's compare, begun before the answer read its marks. */
      older: view.compareIndex!(),
      answer: async () => view.trustedEntries!({ admits }),
    }));

    expect(steps).toEqual([...raced, 'answer read the index']);
    expect(answer.trusted.map(({ path }) => path)).toEqual(['src/b.ts']);
    expect(answer.untrusted).toEqual([{ path: 'a.ts', reason: 'stat' }]);
  });

  it('never answers from another answer’s older walk on a warm index: it waits for it, then lists (E1b-2P)', async () => {
    const { steps, answer } = await warmRace(2, ({ view, admits }) => ({
      /* Two answers at once: the first's fresh walk is the older one. */
      older: view.trustedEntries!({ admits }),
      answer: async () => view.trustedEntries!({ admits }),
    }));

    expect(steps.filter((step) => step !== 'answer read the index')).toEqual(raced);
    expect(steps.at(-1)).toBe('answer read the index');
    expect(answer.trusted.map(({ path }) => path)).toEqual(['src/b.ts']);
    expect(answer.untrusted).toEqual([{ path: 'a.ts', reason: 'stat' }]);
  });

  it('never trusts an old row under a directory a later stat found while the answer’s walk was in flight (E1b-2P)', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await withWriteScope(world.live, { paths: ['proj/d/f.ts'] }, async () =>
      world.live.writeFile('proj/d/f.ts', 'ffff'),
    );
    const service = trustService(world);
    const walked = Promise.withResolvers<void>();
    const walk = Promise.withResolvers<void>();
    const refreshing = Promise.withResolvers<void>();
    const refresh = Promise.withResolvers<void>();
    const steps: string[] = [];
    try {
      const view = service.createRootedFileSystem('/proj');
      const admits = (path: string): boolean => !path.startsWith('.tau');
      const captured = capturingIndexes();
      expect(await trustedOf(view.trustedEntries!({ admits }))).toHaveLength(1);
      const { indexes, index } = await captured();
      /* A rewrite of another size that no mark records: only a stat pass after the answer's marks sees it. */
      await world.storage.writeFile('proj/d/f.ts', 'ffffffff');
      let listings = 0;
      const list = world.storage.readdirWithStats.bind(world.storage);
      vi.spyOn(world.storage, 'readdirWithStats').mockImplementation(async (path) => {
        const listed = await list(path);
        if (path === 'proj/d') {
          listings += 1;
          if (listings === 1) {
            steps.push('answer’s walk listed d/f.ts, waits');
            walked.resolve();
            await walk.promise;
          } else {
            steps.push('a later stat found d a directory');
            refreshing.resolve();
            await refresh.promise;
          }
        }
        return listed;
      });

      const answering = view.trustedEntries!({ admits });
      await walked.promise;
      /* A notice for `d`: the next index read stats it (a later-begun observation), then lists it, held. */
      index.invalidate('d');
      const later = indexes.ready('/proj');
      await refreshing.promise;
      walk.resolve();
      const answer = await answering;
      refresh.resolve();
      await later;

      expect(steps).toEqual(['answer’s walk listed d/f.ts, waits', 'a later stat found d a directory']);
      expect(answer.trusted).toEqual([]);
      expect(answer.untrusted).toEqual([{ path: 'd/f.ts', reason: 'stat' }]);
    } finally {
      walk.resolve();
      refresh.resolve();
      service.dispose();
    }
  });

  it('never trusts a row from a facts measure that read before the answer and recorded during its walk (E1b-2P)', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await withWriteScope(world.live, { paths: ['proj/a.ts'] }, async () => world.live.writeFile('proj/a.ts', 'aaaa'));
    await withWriteScope(world.live, { paths: ['proj/src/b.ts'] }, async () =>
      world.live.writeFile('proj/src/b.ts', 'bbbb'),
    );
    const service = trustService(world);
    const steps: string[] = [];
    const reading = Promise.withResolvers<void>();
    const read = Promise.withResolvers<void>();
    const walking = Promise.withResolvers<void>();
    const walk = Promise.withResolvers<void>();
    try {
      const view = service.createRootedFileSystem('/proj');
      const admits = (path: string): boolean => !path.startsWith('.tau');
      expect(await trustedOf(view.trustedEntries!({ admits }))).toHaveLength(2);
      const readFile = MemoryProvider.prototype.readFile.bind(world.storage);
      vi.spyOn(world.storage, 'readFile').mockImplementation((async (path: string, ...rest: ['utf8']) => {
        const bytes = await readFile(path, ...rest);
        if (path === 'proj/a.ts' && steps.length === 0) {
          steps.push('measure read a.ts at 4 bytes, waits');
          reading.resolve();
          await read.promise;
        }
        return bytes;
      }) as MemoryProvider['readFile']);
      const list = world.storage.readdirWithStats.bind(world.storage);
      let armed = false;
      vi.spyOn(world.storage, 'readdirWithStats').mockImplementation(async (path) => {
        const listed = await list(path);
        if (path === 'proj' && armed) {
          armed = false;
          steps.push('answer’s walk listed a.ts at 8 bytes, waits');
          walking.resolve();
          await walk.promise;
        }
        return listed;
      });

      const measuring = view.facts!(['a.ts'], { digests: ['blobOid'] });
      await reading.promise;
      /* A rewrite of another size that no mark records, which a compare then merges. */
      await world.storage.writeFile('proj/a.ts', 'aaaaaaaa');
      await view.compareIndex!();
      steps.push('a.ts rewritten and compared');
      armed = true;
      const answering = view.trustedEntries!({ admits });
      await walking.promise;
      read.resolve();
      await measuring;
      steps.push('measure ended');
      walk.resolve();
      const answer = await answering;

      expect(steps).toEqual([
        'measure read a.ts at 4 bytes, waits',
        'a.ts rewritten and compared',
        'answer’s walk listed a.ts at 8 bytes, waits',
        'measure ended',
      ]);
      expect(answer.trusted.map(({ path }) => path)).toEqual(['src/b.ts']);
      expect(answer.untrusted).toEqual([{ path: 'a.ts', reason: 'stat' }]);
    } finally {
      read.resolve();
      walk.resolve();
      service.dispose();
    }
  });

  it('never trusts an old row for a file rewritten at its size when a read ends its pending mark during the walk (E1b-2P)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await withWriteScope(world.live, { paths: ['proj/a.ts'] }, async () => world.live.writeFile('proj/a.ts', 'aaaa'));
    const service = trustService(world);
    try {
      const view = service.createRootedFileSystem('/proj');
      const admits = (path: string): boolean => !path.startsWith('.tau');
      const captured = capturingIndexes();
      expect(await trustedOf(view.trustedEntries!({ admits }))).toHaveLength(1);
      const { indexes, index } = await captured();
      index.markPending('a.ts', { oid: 'f'.repeat(64), size: 1234 });
      /* A rewrite at the same size and a later mtime that no mark records: rule 4 alone guards it. */
      vi.setSystemTime(1_001_000);
      await world.storage.writeFile('proj/a.ts', 'zzzz');
      const steps: string[] = [];
      const list = world.storage.readdirWithStats.bind(world.storage);
      vi.spyOn(world.storage, 'readdirWithStats').mockImplementation(async (path) => {
        const listed = await list(path);
        if (path === 'proj') {
          /* A read of a.ts finds no pointer: the pending mark ends while the answer's walk is in flight. */
          indexes.endPending('/proj/a.ts');
          steps.push('pending mark ended during the walk');
        }
        return listed;
      });

      const answer = await view.trustedEntries!({ admits });

      expect(steps).toEqual(['pending mark ended during the walk']);
      expect(answer.trusted).toEqual([]);
      expect(answer.untrusted).toEqual([{ path: 'a.ts', reason: 'stat' }]);
    } finally {
      vi.useRealTimers();
      service.dispose();
    }
  });

  it('keeps a file in the answer, untrusted, when a notice lands during the walk and its re-stat fails other than absent (E1b-2P)', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await withWriteScope(world.live, { paths: ['proj/a.ts'] }, async () => world.live.writeFile('proj/a.ts', 'aaaa'));
    await withWriteScope(world.live, { paths: ['proj/b.ts'] }, async () => world.live.writeFile('proj/b.ts', 'bbbb'));
    const service = trustService(world);
    try {
      const view = service.createRootedFileSystem('/proj');
      const admits = (path: string): boolean => !path.startsWith('.tau');
      const captured = capturingIndexes();
      expect(await trustedOf(view.trustedEntries!({ admits }))).toHaveLength(2);
      const { index } = await captured();
      const list = world.storage.readdirWithStats.bind(world.storage);
      vi.spyOn(world.storage, 'readdirWithStats').mockImplementation(async (path) => {
        const listed = await list(path);
        if (path === 'proj') {
          index.invalidate('b.ts');
        }
        return listed;
      });
      const stat = world.storage.stat.bind(world.storage);
      const failures: string[] = [];
      vi.spyOn(world.storage, 'stat').mockImplementation(async (path) => {
        if (path === 'proj/b.ts' && failures.length === 0) {
          failures.push(path);
          throw new DOMException('busy', 'NotReadableError');
        }
        return stat(path);
      });

      const answer = await view.trustedEntries!({ admits });

      expect(failures).toEqual(['proj/b.ts']);
      /* Kept, and not trusted: the notice says it may have changed after the walk listed it. */
      expect(answer.trusted.map(({ path }) => path)).toEqual(['a.ts']);
      expect(answer.untrusted).toEqual([{ path: 'b.ts', reason: 'stat' }]);
    } finally {
      service.dispose();
    }
  });

  it('answers for a file another tab created whose notice lands while the answer lists and re-reads it (E1b-2P)', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await withWriteScope(world.live, { paths: ['proj/a.ts'] }, async () => world.live.writeFile('proj/a.ts', 'aaaa'));
    const service = trustService(world);
    try {
      const view = service.createRootedFileSystem('/proj');
      const admits = (path: string): boolean => !path.startsWith('.tau');
      const captured = capturingIndexes();
      expect(await trustedOf(view.trustedEntries!({ admits }))).toHaveLength(1);
      const { index } = await captured();
      /* Another tab creates c.ts, marked and recorded. */
      const other = bindRealm({ storage: world.storage, policy: tauPathPolicy }, 'realm-other', { table: world.table });
      await withWriteScope(other, { paths: ['proj/c.ts'] }, async () => other.writeFile('proj/c.ts', 'cccc'));
      /* Its notice lands while the answer's walk lists the root, and again while the answer re-reads c.ts. */
      const notices: string[] = [];
      const list = world.storage.readdirWithStats.bind(world.storage);
      vi.spyOn(world.storage, 'readdirWithStats').mockImplementation(async (path) => {
        const listed = await list(path);
        if (path === 'proj') {
          index.invalidate('c.ts');
          notices.push('during the walk');
        }
        return listed;
      });
      const stat = world.storage.stat.bind(world.storage);
      vi.spyOn(world.storage, 'stat').mockImplementation(async (path) => {
        const read = await stat(path);
        if (path === 'proj/c.ts' && notices.length === 1) {
          index.invalidate('c.ts');
          notices.push('during the re-read');
        }
        return read;
      });

      const answer = await view.trustedEntries!({ admits });

      expect(notices).toEqual(['during the walk', 'during the re-read']);
      expect([...answer.trusted, ...answer.untrusted].map(({ path }) => path).toSorted()).toEqual(['a.ts', 'c.ts']);
    } finally {
      service.dispose();
    }
  });
});

describe('the recording table (test support)', () => {
  it('answers what the table’s record answers: the root versions it committed', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    const root = await rootId(world);
    const [mark] = await world.table.mark({
      realm: 'realm-live',
      requests: [{ root, paths: ['proj/a.ts'], prefixes: [] }],
      origin: 'edit',
    });
    const stat = await world.storage.stat('proj/a.ts');

    const committed = await world.table.record({
      own: [mark!],
      rows: [{ root, path: 'proj/a.ts', stat: { size: stat.size, mtimeMs: stat.mtimeMs } }],
      prefixes: [],
    });

    const { version } = await world.table.snapshot(root);
    expect(committed).toEqual(new Map([[root, version]]));
  });
});
