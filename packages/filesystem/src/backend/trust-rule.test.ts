// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Bytes } from '@taucad/utils/hash';
import { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { realmOwnerLockPrefix } from '#backend/uncommitted-changesets.js';
import { exactPathKey } from '#backend/trust-table.js';
import type { TrustRow, TrustTable } from '#backend/trust-table.js';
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
  measureFiles,
  ruleFiles,
  trustAnswer,
  trustContextOf,
  trustRootOf,
} from '#backend/trust-rule.js';
import type { RuleFile, TrustContext } from '#backend/trust-rule.js';
import { withWriteScope } from '#write-seam.js';
import { workerTimings } from '#worker-timings.js';
import { checkoutIdSchema, treeIdSchema } from '@taucad/project-core/checkout-id';
import {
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

  it('does not trust a row recorded while the rule read, though it matches the disk', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    await save(world, 'proj/b.ts', 'bbbb');
    const pass = statPass(world, ['a.ts', 'b.ts']);

    const result = await trustAnswer({
      context: world.context,
      root: 'proj',
      files: async () => {
        /* A save lands after the rows were first read and its record commits before the stat pass ends. */
        await save(world, 'proj/a.ts', 'AAAA');
        return pass();
      },
    });

    expect(result.trusted.map(({ path }) => path)).toEqual(['b.ts']);
    expect(result.untrusted).toEqual([{ path: 'a.ts', reason: 'newer-row' }]);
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

  it('reads rules 1 and 2 again before it answers: an unmarked writer seen after the rows voids the answer', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const marks = world.table.marks.bind(world.table);
    let release: (() => Promise<void>) | undefined;
    vi.spyOn(world.table, 'marks').mockImplementation(async (root) => {
      release = await holdLock(unmarkedLockName, 'shared');
      return marks(root);
    });

    const result = await trustAnswer({
      context: world.context,
      root: 'proj',
      files: statPass(world, ['a.ts']),
    });
    await release?.();

    expect(result.trusted).toEqual([]);
    expect(result.untrusted).toEqual([{ path: 'a.ts', reason: 'unmarked-writer' }]);
  });

  it('trusts nothing when the table cannot be read', async () => {
    const world = await newWorld();
    await save(world, 'proj/a.ts', 'aaaa');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(world.table, 'rows').mockRejectedValue(new Error('blocked'));

    expect(await untrustedOf(answer(world))).toEqual([{ path: 'a.ts', reason: 'unmarked-writer' }]);
  });
});

describe('the root a path is in', () => {
  it('keys a checkout’s tree, a project directory, or the provider, as the write seam does', () => {
    expect(trustRootOf('project-directories', 'proj/src/a.ts')).toBe('proj');
    expect(trustRootOf('project-directories', '.tau/checkouts/p/c/src/a.ts')).toBe('.tau/checkouts/p/c');
    expect(trustRootOf('project-directories', '')).toBeUndefined();
    expect(trustRootOf('project-directories', '.tau-staging/x')).toBeUndefined();
    expect(trustRootOf('project-directories', 'tau-node-modules/x')).toBeUndefined();
    expect(trustRootOf('project', 'src/a.ts')).toBe('');
  });
});

describe('a measure (the reader protocol)', () => {
  it('reads both ids, and passes the table’s refusal through, counted', async () => {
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
        recorded: false,
      },
      { path: 'gone.ts', recorded: false },
    ]);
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
  it('answers its root’s trusted entries after the stat compare, and passes the table’s refusals through', async () => {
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
          recorded: false,
        }),
      ]);
      await expect(view.answered!(checkoutIdSchema.parse('live'))).resolves.toBeUndefined();
      await expect(
        view.keepAnswered!({
          checkoutId: checkoutIdSchema.parse('live'),
          treeId: treeIdSchema.parse('a'.repeat(40)),
          epoch: answer.epoch,
          version: answer.version,
          head: undefined,
          rules: 'rules',
          ignores: 'ignores',
        }),
      ).resolves.toBe(false);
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
});
