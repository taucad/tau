// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { exactPathKey, isTombstone, openTrustTable } from '#backend/trust-table.js';
import type { TrustRow, TrustTable } from '#backend/trust-table.js';
import { applyChangesetToProvider } from '#changeset-provider.js';
import type { ChangesetEntry } from '#changeset.js';
import { encoder } from '#testing/workspace-service-harness.js';
import { withCrossTabLocks } from '#cross-tab-coordinator.js';
import { bindTrust, recoverOwner, withWriteScope } from '#write-seam.js';
import { treeWriteExpectedKey } from '#tree-write.js';
import { realmOwnerLockPrefix } from '#backend/uncommitted-changesets.js';
import {
  bindRealm,
  idsOf,
  newTrustWorld,
  projRootId,
  ruleAnswer,
  seedIds,
  seedTrustReader,
  trustedOf,
  trustService,
  trustStorageRootKey,
  untrustedOf,
} from '#testing/trust-rows.js';
import type { TrustWorld } from '#testing/trust-rows.js';
import {
  canaryDirectories,
  committedCanary,
  noUnmarkedWriter,
  releaseUnmarkedHolds,
  resetEpoch,
  unmarkedLockName,
} from '#backend/canary.js';

/*
 * STO-25 E1a's property suite (Tau Brain `research/filesystem-speed-unified-design.md`, End state A, "Property-test
 * interleavings"; the E1a exit names P1–P17, P23, P28–P30 and P33–P35). Most properties are proven where the code that
 * holds them is tested; this file indexes those tests and adds the ones no test proved. Each test here was shown red
 * under a mutation that breaks its property (the lane's report names each).
 *
 * | Property | Test |
 * | --- | --- |
 * | P1 | `tree-write.test.ts` "should write nothing of a changeset whose replaced file changed since the capture (P1)"; `revisions/src/apply-tree.precondition.test.ts` "should stop a replacement with a checkout conflict and change no path of its changeset (P1)" |
 * | P2 | `tree-write.test.ts` "should remove nothing of a changeset whose removed file changed since the capture (P2)"; `revisions/src/apply-tree.precondition.test.ts` "should stop a removal with a checkout conflict and remove no path of its changeset (P2)" |
 * | P3 | `tree-write.test.ts` "should land a changeset whose files are as it captured them, and then refuse a save of the old digest (P3)" |
 * | P4 | Here: "P4: a stale row never answers the precondition" |
 * | P5 | Built in lane E1a-P5 (branch `claude/project-thread-a4094a-e1a-p5`): an expected-absent precondition for a created path. The seam refusal is E4c's `landed(path)` |
 * | P6 | `backend/opfs-append.test.ts` "never cuts back appends a live writer made after its record failed (P6)" and "clears 49 append debts newest first at its next record of another file, the file whole and unflagged (P6)"; `backend/trust-table.test.ts` "P6 (record part)…"; the reader's side: `backend/opfs-replace.test.ts` "never touches a live realm’s staged files or marks"; the record-failure part also in the oracle |
 * | P7 | `backend/trust-table.test.ts` "P7 (mark part): a mark not answered by its deadline leaves the write unmarked, and a late mark stays as debt"; the reader's side as P6 |
 * | P8 | `backend/opfs-replace.test.ts` "recovery of a replace killed at each step, by owner lock" (each engine, each step); `backend/trust-table.test.ts` "P8 (mark part)…" and "P8 (recovery part)…" |
 * | P9 | `backend/trust-table.test.ts` "P9 (record part)…" (both) and "P9 (token part)…"; here: "P9: a recovery never acts on a path a live writer holds" |
 * | P10 | `backend/trust-table.test.ts` "P10 (mark part)…" and "P10 (recovery part)…" |
 * | P11 | `backend/canary.test.ts` "P11/P16: an unmarked writer holds the lock; the reset neither runs nor queues, then runs once it is free" and "rule 2 fails while the unmarked lock is held shared, though the canary is present (fix round 1)" |
 * | P12 | `backend/canary.test.ts` "P12: an unmarked writer waits only for a reset in progress, then removes its new canary" |
 * | P13 | `backend/canary.test.ts` "P13: two unmarked writers together are both admitted; two resets together raise one epoch per reset" |
 * | P14 | `backend/canary.test.ts` "P14: a reset whose epoch transaction fails leaves no canary matching the table epoch" |
 * | P15 | `backend/canary.test.ts` "P15/P16 (a)…", "P15/P16 (b)…", "P15/P16 (c)…" |
 * | P16 | The same three, and P11's, on the memory backend with a same-size rewrite; also the oracle (every rewrite keeps size and mtime) |
 * | P17 | `backend/canary.test.ts` "P17: a realm on an older protocol than the table saves…"; `backend/trust-table.test.ts` "P17: …it marks and records nothing" |
 * | P23 | `backend/canary.test.ts` "P23 (reset part)…". The measure's half (a reader's record refused at a changed epoch) moves to E1b's exit by the design's amendment of fix round 1: it needs the reader protocol's record, which E1b builds |
 * | P28 | `backend/opfs-append.test.ts` "an append killed at each step, recovered by owner lock (P28)" and "the append rule (P28)" |
 * | P29 | `backend/canary.test.ts` "P29: a reset whose epoch transaction never completes releases at the deadline; ten unmarked saves raise no epoch" |
 * | P30 | `backend/opfs-replace.test.ts` "a replace whose staged write finds no space" (in place, refused untouched, tree write refused) "flags the path as possibly incomplete when its writer dies after the write, before its record (P30)" and "flags an in-place edit that %s the file, killed between its write and its truncate, at a coarse mtime (P30)"; `backend/trust-table.test.ts` "flags a dead write in place whether or not its stat still matches its row…" |
 * | P33 | `backend/canary.test.ts` "P33: a build without the protocol that sweeps %s runs alone and exits; rule 2 fails until a reset" (both directories) |
 * | P34 | `backend/opfs-replace.test.ts` "the next start’s sweep recovers a dead realm before it removes its staging (P34)"; over a file no row records (lane E1a-R2): "keeps the sibling and flags a file no row records once the epoch moved since its note, never recording it absent", "flags a file no row records whose target and sibling are both absent", "keeps a sibling the provider answers $outcome for, with $target" (mismatch, unsupported) and "%s since recovery found it empty (target-written)" |
 * | P35 | `backend/trust-table.test.ts` "P35: the folded key on an engine that folds names" |
 * | Oracle | Here: "the oracle over random interleavings": its steps produce P6's failed record, P8's death after the mark, P11's held unmarked lock against a reset, P16's same-size rewrites and P33's older build alone. P7, P9, P10, P12–P15 and P17 are not among its steps |
 */

let databaseSequence = 0;

/** Names the bound providers' path tokens. */
const storageRootKey = 'memory:properties';

/** A fresh table with its `origin` record, as registration makes it. */
const newTable = async (): Promise<TrustTable> => {
  const table = openTrustTable(`tau-fs-properties-${String(databaseSequence++)}`)!;
  await table.chooseKey(exactPathKey);
  return table;
};

/** A memory provider that is one project, bound to `table` as `realm`. */
const bound = (table: TrustTable, realm: string, provider = new MemoryProvider()): MemoryProvider => {
  bindTrust(provider, {
    table,
    realm,
    key: exactPathKey,
    layout: 'project',
    policy: tauPathPolicy,
    storageRootKey,
  });
  return provider;
};

const rootIdOf = async (provider: MemoryProvider): Promise<string> => {
  const id = await provider.readFile('.tau/index/root-id', 'utf8');
  return id.trim();
};

const save = async (provider: MemoryProvider, path: string, content: string): Promise<void> =>
  withWriteScope(provider, { paths: [path] }, async () => provider.writeFile(path, content));

const unmarkedHeld = async (): Promise<boolean> => {
  const { held = [] } = await navigator.locks.query();
  return held.some(({ name }) => name === unmarkedLockName);
};

afterEach(async () => {
  releaseUnmarkedHolds();
  vi.restoreAllMocks();
  /* A reset a read of rule 2 started runs on: let it let go before the next test asks for the lock. */
  await vi.waitFor(async () => {
    expect(await unmarkedHeld()).toBe(false);
  });
});

describe('P4: the precondition measures a path whose row is not trusted', () => {
  it('P4: a stale row never answers the precondition, even when size and mtime are unchanged', async () => {
    /* Every write lands at one instant, so a rewrite of the same size leaves the stat its row recorded. */
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const table = await newTable();
    const provider = bound(table, 'realm-p4');
    await save(provider, 'main.ts', 'aaaa');
    const root = await rootIdOf(provider);
    const [row] = await table.rows(root);
    /* A writer the table cannot see rewrites the file at the same size, after the tree write captured `aaaa`. */
    await provider.writeFile('main.ts', 'bbbb');
    const stat = await provider.stat('main.ts');
    expect({ size: stat.size, mtimeMs: stat.mtimeMs }).toEqual({ size: row?.size, mtimeMs: row?.mtimeMs });

    const expected = { [treeWriteExpectedKey]: { content: encoder.encode('aaaa'), mode: '100644' } };
    const entry: ChangesetEntry = { op: 'write', path: 'main.ts', data: 'cccc', ...expected };
    const receipt = await applyChangesetToProvider(provider, { entries: [entry] });

    expect(receipt.entries[0]).toMatchObject({ outcome: 'failed', error: { code: 'ECHANGED' } });
    await expect(provider.readFile('main.ts', 'utf8')).resolves.toBe('bbbb');
  });
});

describe('P9: recovery of a dead writer’s mark races a new writer on the path', () => {
  it('P9: a recovery never acts on a path a live writer holds; the later record removes the older mark', async () => {
    const table = await newTable();
    const provider = bound(table, 'realm-p9');
    await save(provider, 'p.ts', 'old');
    const root = await rootIdOf(provider);
    await table.register('realm-dead');
    await table.mark({ realm: 'realm-dead', requests: [{ root, paths: ['p.ts'], prefixes: [] }], origin: 'edit' });
    /* The dead writer wrote, and died before its record. */
    await provider.writeFile('p.ts', 'dead writer');
    const [before] = await table.rows(root);

    /* A new writer holds the path's token, as the pipeline takes it, and is inside its write when the recovery runs. */
    const inside = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const writing = withCrossTabLocks([`${storageRootKey}:p.ts`], async () =>
      withWriteScope(provider, { paths: ['p.ts'] }, async () => {
        inside.resolve();
        await finish.promise;
        await provider.writeFile('p.ts', 'new writer, longer');
      }),
    );
    await inside.promise;

    const recovered = await recoverOwner(provider, 'realm-dead', new Set());

    /* The token is held: the recovery skipped the mark without waiting, wrote no row and kept the mark. */
    expect(recovered).toEqual({ removable: [], open: true });
    expect(await table.rows(root)).toEqual([before]);
    const open = await table.marks(root);
    expect(open.filter(({ realm }) => realm === 'realm-dead')).toHaveLength(1);

    finish.resolve();
    await writing;

    /* The later record removed the path from the older mark, and the row is the disk's. */
    expect(await table.marks(root)).toEqual([]);
    const stat = await provider.stat('p.ts');
    expect(await table.rows(root)).toEqual([
      expect.objectContaining<Partial<TrustRow>>({ path: 'p.ts', size: stat.size, mtimeMs: stat.mtimeMs }),
    ]);
    await expect(recoverOwner(provider, 'realm-dead', new Set())).resolves.toEqual({ removable: [], open: false });
  });
});

/**
 * A view of `storage` bound to the table as `realm`, or, without a table, bound to write unmarked. Bindings live on the
 * instance, so each realm gets its own view of the one storage.
 */
const realmView = (storage: MemoryProvider, realm: string, table?: TrustTable): MemoryProvider => {
  const slots = new Map<symbol, unknown>();
  const view = new Proxy(storage, {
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
  bindTrust(view, {
    ...(table === undefined ? {} : { table }),
    realm,
    key: exactPathKey,
    layout: 'project-directories',
    policy: tauPathPolicy,
    storageRootKey,
  });
  return view;
};

/** A seeded generator (Park and Miller's), so a failing interleaving is replayed by its seed. */
const generator = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
};

const steps = [
  'save',
  'save, its record failing',
  'unmarked save',
  'unmarked realm ends',
  'writer dies after its mark',
  'recovery of a dead writer',
  'older build runs alone',
  'reset',
] as const;
type Step = (typeof steps)[number];
/* Saves and resets come more often than the steps that void trust, so rows are answered from between them. */
const weighted: readonly Step[] = [...steps, 'save', 'save', 'save', 'reset', 'unmarked realm ends'];
const paths = ['proj/a.ts', 'proj/b.ts', 'proj/src/c.ts'] as const;

/** One project's storage, its table, and the realms that write it. */
type World = Readonly<{
  seed: number;
  random: () => number;
  storage: MemoryProvider;
  table: TrustTable;
  live: MemoryProvider;
  unmarked: MemoryProvider;
  dead: string[];
  /** Per path, the root's highest row version when the path was last written: a row at or below it is older. */
  writtenAt: Map<string, number>;
}>;

const pick = <Item>(world: World, items: readonly Item[]): Item => items[Math.floor(world.random() * items.length)]!;

const rootId = async ({ storage }: World): Promise<string | undefined> => {
  try {
    const id = await storage.readFile('proj/.tau/index/root-id', 'utf8');
    return id.trim();
  } catch {
    return undefined;
  }
};

/** Note the root's highest version, then write. */
const writing = async (world: World, path: string, write: (content: string) => Promise<void>): Promise<void> => {
  const root = await rootId(world);
  const rows = root === undefined ? [] : await world.table.rows(root);
  world.writtenAt.set(path, Math.max(-1, ...rows.map(({ version }) => version)));
  await write(Array.from({ length: 4 }, () => pick(world, [...'abcdefgh'])).join(''));
};

/** A tab on a build without the protocol: its owner lock, unregistered; the sweep of one directory; a write; exit. */
const olderBuild = async (world: World, path: string, name: string): Promise<void> => {
  const exit = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  void navigator.locks.request(`${realmOwnerLockPrefix}${name}`, async () => {
    held.resolve();
    await exit.promise;
  });
  await held.promise;
  const sweeps = pick(world, canaryDirectories);
  const entries = await world.storage.readdir(sweeps).catch((): string[] => []);
  for (const entry of entries) {
    // oxlint-disable-next-line no-await-in-loop -- one entry at a time, as the old sweep does.
    await world.storage.unlink(`${sweeps}/${entry}`).catch(async () => world.storage.rmdir(`${sweeps}/${entry}`));
  }
  await writing(world, path, async (content) => world.storage.writeFile(path, content));
  exit.resolve();
};

/** Run one step of the interleaving. */
const act = async (world: World, step: Step, path: string): Promise<void> => {
  const { table, storage, live, unmarked, dead } = world;
  switch (step) {
    case 'save': {
      return writing(world, path, async (content) => save(live, path, content));
    }
    case 'save, its record failing': {
      vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
      return writing(world, path, async (content) => save(live, path, content));
    }
    case 'unmarked save': {
      return writing(world, path, async (content) => save(unmarked, path, content));
    }
    case 'unmarked realm ends': {
      releaseUnmarkedHolds();
      return vi.waitFor(async () => {
        expect(await unmarkedHeld()).toBe(false);
      });
    }
    case 'writer dies after its mark': {
      const root = (await rootId(world))!;
      const realm = `realm-dead-${String(dead.length)}`;
      dead.push(realm);
      await table.register(realm);
      await table.mark({ realm, requests: [{ root, paths: [path], prefixes: [] }], origin: 'edit' });
      return writing(world, path, async (content) => storage.writeFile(path, content));
    }
    case 'recovery of a dead writer': {
      if (dead.length > 0) {
        await recoverOwner(live, pick(world, dead), new Set());
      }
      return undefined;
    }
    case 'older build runs alone': {
      return olderBuild(
        world,
        path,
        `older-${String(world.seed)}-${String(world.writtenAt.size)}-${String(world.random())}`,
      );
    }
    case 'reset': {
      await resetEpoch({ table, store: storage });
      return undefined;
    }
  }
};

/**
 * The oracle: each row the trust rule would answer from without a read (rule 2, the row at the table's epoch, no open
 * mark naming its path or an ancestor, its stat equal to the disk's) was recorded after the last write to its path.
 *
 * @returns How many rows it would answer from, and the description of each that is older than its path's last write.
 */
const oracle = async (world: World): Promise<Readonly<{ answered: number; stale: readonly string[] }>> => {
  const { table, storage, writtenAt } = world;
  const root = (await rootId(world))!;
  const [epoch, rule2, rows, marks] = await Promise.all([
    table.epoch(),
    noUnmarkedWriter({ table, store: storage }),
    table.rows(root),
    table.marks(root),
  ]);
  const files = rows.filter((row) => !isTombstone(row));
  const stats = await Promise.all(files.map(async ({ path }) => storage.stat(path).catch(() => undefined)));
  const trusted = files.filter((row, index) => {
    const named = marks.some(
      ({ paths: marked, prefixes }) =>
        marked.includes(row.path) ||
        prefixes.some((prefix) => prefix === '' || row.path === prefix || row.path.startsWith(`${prefix}/`)),
    );
    const stat = stats[index];
    return rule2 && row.epoch === epoch && !named && stat?.size === row.size && stat.mtimeMs === row.mtimeMs;
  });
  return {
    answered: trusted.length,
    stale: trusted.filter((row) => row.version <= (writtenAt.get(row.path) ?? -1)).map(({ path }) => path),
  };
};

/**
 * One interleaving of every writer the table must see, or see voided (End state A, "Why it is sound, by writer"), on
 * one project, with the oracle read after each step. E1a's rows carry stat, not ids, so "recorded after" is the row's
 * version against the root's highest version when its path was last written. Every write lands at one instant and keeps
 * the file's size, so stat never tells a write apart: the marks, the canary and the locks carry the result alone (P16).
 */
const interleave = async (
  seed: number,
  length: number,
): Promise<Readonly<{ violations: readonly string[]; answered: number }>> => {
  const storage = new MemoryProvider();
  const table = await newTable();
  await resetEpoch({ table, store: storage });
  const world: World = {
    seed,
    random: generator(seed),
    storage,
    table,
    live: realmView(storage, 'realm-live', table),
    unmarked: realmView(storage, 'realm-unmarked'),
    dead: [],
    writtenAt: new Map(),
  };
  const trace: string[] = [];
  const violations: string[] = [];
  let answered = 0;
  await save(world.live, 'proj/a.ts', 'init');
  for (let index = 0; index < length; index += 1) {
    const step = pick(world, weighted);
    const path = pick(world, paths);
    trace.push(`${step} ${path}`);
    // oxlint-disable-next-line no-await-in-loop -- one step at a time, in the interleaving's order.
    await act(world, step, path);
    // oxlint-disable-next-line no-await-in-loop -- the oracle reads the state each step left.
    const outcome = await oracle(world);
    answered += outcome.answered;
    violations.push(
      ...outcome.stale.map(
        (path) =>
          `seed ${String(seed)}, step ${String(index)}: ${path} answered from a row recorded before its last write, after ${trace.join(' → ')}`,
      ),
    );
  }
  return { violations, answered };
};

describe('the oracle over random interleavings (P6, P8, P11, P16, P33)', () => {
  it('never answers a path from a row recorded before its last write, whichever writer wrote it', async () => {
    /* Every write lands at one instant, so a rewrite of the same size leaves the stat its row recorded (P16). */
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const violations: string[] = [];
    let answered = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      // oxlint-disable-next-line no-await-in-loop -- one interleaving at a time: they share the origin's locks.
      const outcome = await interleave(seed, 40);
      violations.push(...outcome.violations);
      answered += outcome.answered;
      releaseUnmarkedHolds();
      // oxlint-disable-next-line no-await-in-loop -- the next interleaving starts with the lock free.
      await vi.waitFor(async () => {
        expect(await unmarkedHeld()).toBe(false);
      });
    }

    expect(violations).toEqual([]);
    /* Not vacuous: rows were answered from, between the steps that voided them. */
    expect(answered).toBeGreaterThan(50);
  }, 60_000);
});

/*
 * Trust on (STO-25 E1b-2): the same properties with the trust rule answering from rows, through the real rule
 * (`backend/trust-rule.ts`) and the authority's precondition. Rows carry ids as E1b-1's record will write them
 * (`#testing/trust-rows.js` seeds them), and the switch is read with a Chromium engine.
 *
 * | Property | Test |
 * | --- | --- |
 * | P4 | "P4 (trust on): …" (both) |
 * | P9 | "P9 (trust on): …" |
 * | P11–P17, P33, P35 | "P11 (trust on): …" to "P35 (trust on): …", each through `trustAnswer` |
 * | Precondition | "a trusted row answers…", "rule 2 flips…", "the bare route…" (ruling 7) |
 */

const at = (
  content: string,
): Record<typeof treeWriteExpectedKey, { content: Uint8Array<ArrayBuffer>; mode: string }> => ({
  [treeWriteExpectedKey]: { content: encoder.encode(content), mode: '100644' },
});

/** How many reads of `path` came before its first write: the precondition's, not the record's read-back. */
const readsBefore = (
  reads: { mock: { calls: unknown[][]; invocationCallOrder: number[] } },
  writes: { mock: { calls: unknown[][]; invocationCallOrder: number[] } },
  path: string,
): number => {
  const written = writes.mock.calls.findIndex(([at]) => at === path);
  const firstWrite = written === -1 ? Infinity : writes.mock.invocationCallOrder[written]!;
  return reads.mock.calls.filter(([at], index) => at === path && reads.mock.invocationCallOrder[index]! < firstWrite)
    .length;
};

const trustedPaths = async (world: TrustWorld, paths: readonly string[]): Promise<string[]> => {
  const trusted = await trustedOf(ruleAnswer(world, paths));
  return trusted.map(({ path }) => path);
};

/** A tab on a build without the protocol: its owner lock unregistered, its sweep of one staging directory. */
const olderTab = async (
  storage: MemoryProvider,
  sweeps: (typeof canaryDirectories)[number],
): Promise<() => Promise<void>> => {
  const exit = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const name = `${realmOwnerLockPrefix}older-${String(Math.random())}`;
  const done = navigator.locks.request(name, async () => {
    held.resolve();
    await exit.promise;
  });
  await held.promise;
  for (const entry of await storage.readdir(sweeps).catch((): string[] => [])) {
    // oxlint-disable-next-line no-await-in-loop -- one entry at a time, as the old sweep does.
    await storage.unlink(`${sweeps}/${entry}`).catch(async () => storage.rmdir(`${sweeps}/${entry}`));
  }
  return async () => {
    exit.resolve();
    await done;
  };
};

describe('trust on (E1b-2)', () => {
  let restoreReader: () => void = () => undefined;
  beforeEach(() => {
    restoreReader = seedTrustReader();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    restoreReader();
  });

  it('P4 (trust on): an unmarked rewrite at the same size and mtime voids the row, so the authority measures', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await save(world.live, 'proj/a.ts', 'aaaa');
    expect(await trustedPaths(world, ['a.ts'])).toEqual(['a.ts']);
    /* A realm that cannot use the table rewrites the file: it removes the canary, as every unmarked writer does. */
    await save(bindRealm(world, 'realm-unmarked'), 'proj/a.ts', 'bbbb');
    const service = trustService(world);
    try {
      const receipt = await service.createRootedFileSystem('/proj').apply!({
        entries: [{ op: 'write', path: 'a.ts', data: 'cccc', ...at('aaaa') }],
      });

      expect(receipt.entries[0]).toMatchObject({
        outcome: 'failed',
        error: { code: 'ECHANGED' },
      });
      await expect(world.storage.readFile('proj/a.ts', 'utf8')).resolves.toBe('bbbb');
    } finally {
      service.dispose();
    }
  });

  it('P4 (trust on): a path a dead writer’s open mark names is measured, though its stat is unchanged', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await save(world.live, 'proj/a.ts', 'aaaa');
    const root = await projRootId(world.storage);
    await world.table.register('realm-dead');
    await world.table.mark({
      realm: 'realm-dead',
      requests: [{ root, paths: ['proj/a.ts'], prefixes: [] }],
      origin: 'edit',
    });
    await world.storage.writeFile('proj/a.ts', 'bbbb');
    const service = trustService(world);
    try {
      const receipt = await service.createRootedFileSystem('/proj').apply!({
        entries: [{ op: 'write', path: 'a.ts', data: 'cccc', ...at('aaaa') }],
      });

      expect(receipt.entries[0]).toMatchObject({
        outcome: 'failed',
        error: { code: 'ECHANGED' },
      });
      await expect(world.storage.readFile('proj/a.ts', 'utf8')).resolves.toBe('bbbb');
    } finally {
      service.dispose();
    }
  });

  it('a trusted row answers the precondition without reading the file, and the write lands', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await save(world.live, 'proj/a.ts', 'aaaa');
    const service = trustService(world);
    try {
      const reads = vi.spyOn(world.storage, 'readFile');
      const writes = vi.spyOn(world.storage, 'writeFile');
      const receipt = await service.createRootedFileSystem('/proj').apply!({
        entries: [{ op: 'write', path: 'a.ts', data: 'cccc', ...at('aaaa') }],
      });

      expect(receipt.entries[0]).toMatchObject({ outcome: 'applied' });
      expect(readsBefore(reads, writes, 'proj/a.ts')).toBe(0);
      await expect(world.storage.readFile('proj/a.ts', 'utf8')).resolves.toBe('cccc');
    } finally {
      service.dispose();
    }
  });

  it('a trusted row whose ids differ from the expected file answers changed, with no read', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await save(world.live, 'proj/a.ts', 'bbbb');
    const service = trustService(world);
    try {
      const reads = vi.spyOn(world.storage, 'readFile');
      const receipt = await service.createRootedFileSystem('/proj').apply!({
        entries: [{ op: 'write', path: 'a.ts', data: 'cccc', ...at('aaaa') }],
      });

      expect(receipt.entries[0]).toMatchObject({
        outcome: 'failed',
        error: { code: 'ECHANGED' },
      });
      expect(reads.mock.calls.filter(([path]) => path === 'proj/a.ts')).toEqual([]);
      await expect(world.storage.readFile('proj/a.ts', 'utf8')).resolves.toBe('bbbb');
    } finally {
      service.dispose();
    }
  });

  /**
   * A row that says the path holds `aaaa` while the disk holds `bbbb` at the same size and mtime: a row the rule would
   * believe, so a test can see whether the precondition asked it or measured.
   */
  const lyingRow = async (world: TrustWorld): Promise<void> => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    await save(world.live, 'proj/a.ts', 'bbbb');
    const root = await projRootId(world.storage);
    await seedIds({
      table: world.table,
      name: world.name,
      root,
      storage: world.storage,
      ids: async () => idsOf(encoder.encode('aaaa')),
    });
  };

  it('rule 2 flips between the precondition and the write: the path is measured and no stale write lands', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await lyingRow(world);
    const service = trustService(world);
    const marks = world.table.marks.bind(world.table);
    let release: (() => void) | undefined;
    /* An unmarked writer starts once the precondition read the marks, after its first read of rule 2. */
    vi.spyOn(world.table, 'marks').mockImplementationOnce(async (root) => {
      const held = Promise.withResolvers<void>();
      const exit = Promise.withResolvers<void>();
      void navigator.locks.request(unmarkedLockName, { mode: 'shared' }, async () => {
        held.resolve();
        await exit.promise;
      });
      await held.promise;
      release = exit.resolve;
      return marks(root);
    });
    try {
      const receipt = await service.createRootedFileSystem('/proj').apply!({
        entries: [{ op: 'write', path: 'a.ts', data: 'cccc', ...at('aaaa') }],
      });

      expect(receipt.entries[0]).toMatchObject({
        outcome: 'failed',
        error: { code: 'ECHANGED' },
      });
      await expect(world.storage.readFile('proj/a.ts', 'utf8')).resolves.toBe('bbbb');
    } finally {
      release?.();
      service.dispose();
    }
  });

  it('without the flip, the same row answers the precondition: the authority asked the row, not the disk', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await lyingRow(world);
    const service = trustService(world);
    try {
      const receipt = await service.createRootedFileSystem('/proj').apply!({
        entries: [{ op: 'write', path: 'a.ts', data: 'cccc', ...at('aaaa') }],
      });

      expect(receipt.entries[0]).toMatchObject({ outcome: 'applied' });
    } finally {
      service.dispose();
    }
  });

  it('the bare route never answers a precondition from a row (ruling 7): a trusted row still measures', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await lyingRow(world);
    expect(await trustedPaths(world, ['a.ts'])).toEqual(['a.ts']);

    const receipt = await applyChangesetToProvider(world.live, {
      entries: [{ op: 'write', path: 'proj/a.ts', data: 'cccc', ...at('aaaa') }],
    });

    expect(receipt.entries[0]).toMatchObject({
      outcome: 'failed',
      error: { code: 'ECHANGED' },
    });
    await expect(world.storage.readFile('proj/a.ts', 'utf8')).resolves.toBe('bbbb');
  });

  it('P9 (trust on): a path a live writer holds is not trusted mid-write; its record makes it trusted again', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await save(world.live, 'proj/p.ts', 'old');
    const root = await projRootId(world.storage);
    await world.table.register('realm-dead');
    await world.table.mark({
      realm: 'realm-dead',
      requests: [{ root, paths: ['proj/p.ts'], prefixes: [] }],
      origin: 'edit',
    });
    await world.storage.writeFile('proj/p.ts', 'dead writer');
    const inside = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const writing = withCrossTabLocks([`${trustStorageRootKey}:proj/p.ts`], async () =>
      withWriteScope(world.live, { paths: ['proj/p.ts'] }, async () => {
        inside.resolve();
        await finish.promise;
        await world.live.writeFile('proj/p.ts', 'new writer, longer');
      }),
    );
    try {
      await inside.promise;

      await recoverOwner(world.live, 'realm-dead', new Set());
      expect(await untrustedOf(ruleAnswer(world, ['p.ts']))).toEqual([{ path: 'p.ts', reason: 'marked' }]);
    } finally {
      finish.resolve();
      await writing;
    }
    const [trusted] = await trustedOf(ruleAnswer(world, ['p.ts']));
    expect(trusted?.ids).toEqual(await idsOf(encoder.encode('new writer, longer')));
  });

  it('P11/P16 (trust on): an unmarked same-size rewrite holds the lock; nothing is trusted, before or after its reset', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await save(world.live, 'proj/a.ts', 'aaaa');
    expect(await trustedPaths(world, ['a.ts'])).toEqual(['a.ts']);

    await save(bindRealm(world, 'realm-unmarked'), 'proj/a.ts', 'bbbb');
    expect(await resetEpoch({ table: world.table, store: world.storage })).toBe(false);
    expect(await trustedPaths(world, ['a.ts'])).toEqual([]);

    releaseUnmarkedHolds();
    await vi.waitFor(async () => {
      expect(await unmarkedHeld()).toBe(false);
    });
    /* The next read of rule 2 starts the reset the free lock allows. */
    await vi.waitFor(async () => {
      expect(await trustedPaths(world, ['a.ts'])).toEqual([]);
      expect(await world.table.epoch()).toBe(2);
    });
    expect(await untrustedOf(ruleAnswer(world, ['a.ts']))).toEqual([{ path: 'a.ts', reason: 'epoch' }]);
  });

  it('P12 (trust on): an unmarked writer that waited out a reset removes its new canary; nothing is trusted', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await save(world.live, 'proj/a.ts', 'aaaa');
    const registered = world.table.registered.bind(world.table);
    const reached = Promise.withResolvers<void>();
    const inside = Promise.withResolvers<void>();
    vi.spyOn(world.table, 'registered').mockImplementationOnce(async (...arguments_) => {
      reached.resolve();
      await inside.promise;
      return registered(...arguments_);
    });
    const resetting = resetEpoch({ table: world.table, store: world.storage });
    await reached.promise;
    const writing = save(bindRealm(world, 'realm-unmarked'), 'proj/b.ts', 'b');
    inside.resolve();
    expect(await resetting).toBe(true);
    const planted = await committedCanary(world.table);
    expect(planted).toBeDefined();
    await writing;

    /* The writer removed the canary the reset it waited for had just planted, from both staging directories. */
    for (const directory of canaryDirectories) {
      // oxlint-disable-next-line no-await-in-loop -- one directory, then the other.
      expect(await world.storage.exists(`${directory}/${planted!}`)).toBe(false);
    }
    expect(await trustedPaths(world, ['a.ts'])).toEqual([]);
  });

  it('P13 (trust on): two resets together raise one epoch each; a save after them is trusted at the last', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    const resets = await Promise.all([
      resetEpoch({ table: world.table, store: world.storage }),
      resetEpoch({ table: world.table, store: world.storage }),
    ]);
    expect(await world.table.epoch()).toBe(1 + resets.filter(Boolean).length);
    await save(world.live, 'proj/a.ts', 'aaaa');

    const answer = await ruleAnswer(world, ['a.ts']);
    expect(answer.trusted.map(({ path }) => path)).toEqual(['a.ts']);
    expect(answer.epoch).toBe(await world.table.epoch());
  });

  it('P14 (trust on): a reset whose epoch transaction fails leaves nothing trusted', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await save(world.live, 'proj/a.ts', 'aaaa');
    /* The committed canary goes, as an older build's sweep takes it; the reset that follows fails to commit. */
    await olderTab(world.storage, '.tau-staging').then(async (exit) => exit());
    vi.spyOn(world.table, 'raiseEpoch').mockRejectedValue(new Error('aborted'));

    expect(await resetEpoch({ table: world.table, store: world.storage })).toBe(false);
    expect(await trustedPaths(world, ['a.ts'])).toEqual([]);
  });

  it.each([
    ['(a) lives through the lock read', false],
    ['(b) is gone by the lock read, having written', true],
  ])('P15/P16 %s (trust on): no row recorded before its last write is trusted', async (_name, exits) => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await save(world.live, 'proj/a.ts', 'aaaa');
    const exit = await olderTab(world.storage, '.tau/staging');
    await world.storage.writeFile('proj/a.ts', 'bbbb');
    if (exits) {
      await exit();
    }

    expect(await trustedPaths(world, ['a.ts'])).toEqual([]);
    if (exits) {
      await vi.waitFor(async () => {
        expect(await world.table.epoch()).toBe(2);
      });
      expect(await untrustedOf(ruleAnswer(world, ['a.ts']))).toEqual([{ path: 'a.ts', reason: 'epoch' }]);
    } else {
      expect(await resetEpoch({ table: world.table, store: world.storage })).toBe(false);
      expect(await trustedPaths(world, ['a.ts'])).toEqual([]);
      await exit();
    }
  });

  it('P15/P16 (c) (trust on): one that starts after the planting removes the new canary, so nothing is trusted', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    const registered = world.table.registered.bind(world.table);
    const reached = Promise.withResolvers<void>();
    const planted = Promise.withResolvers<void>();
    vi.spyOn(world.table, 'registered')
      .mockImplementationOnce(registered)
      .mockImplementationOnce(async (...arguments_) => {
        reached.resolve();
        await planted.promise;
        return registered(...arguments_);
      });
    const resetting = resetEpoch({ table: world.table, store: world.storage });
    await reached.promise;
    await olderTab(world.storage, '.tau/staging').then(async (exit) => exit());
    planted.resolve();
    expect(await resetting).toBe(true);
    await save(world.live, 'proj/a.ts', 'aaaa');

    expect(await trustedPaths(world, ['a.ts'])).toEqual([]);
  });

  it('P17 (trust on): a realm on an older protocol than the table saves; trust is void', async () => {
    const world = await newTrustWorld({ policy: tauPathPolicy });
    await save(world.live, 'proj/a.ts', 'aaaa');
    const older = bindRealm(world, 'realm-older', {
      table: {
        ...world.table,
        mark: async () => {
          throw new Error('The trust table speaks protocol 2; this build speaks 1.');
        },
      },
    });

    await save(older, 'proj/b.ts', 'b');

    await expect(world.storage.readFile('proj/b.ts', 'utf8')).resolves.toBe('b');
    expect(await trustedPaths(world, ['a.ts', 'b.ts'])).toEqual([]);
  });

  it.each(canaryDirectories)(
    'P33 (trust on): a build that sweeps %s runs alone and exits; no row recorded before its last write is trusted',
    async (directory) => {
      vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
      const world = await newTrustWorld({ policy: tauPathPolicy });
      await save(world.live, 'proj/a.ts', 'aaaa');
      const exit = await olderTab(world.storage, directory);
      await world.storage.writeFile('proj/a.ts', 'bbbb');
      await exit();

      expect(await trustedPaths(world, ['a.ts'])).toEqual([]);
      await vi.waitFor(async () => {
        expect(await world.table.epoch()).toBe(2);
      });
      expect(await trustedPaths(world, ['a.ts'])).toEqual([]);
    },
  );

  it('P35 (trust on): with the folded key, a listing that returns the other spelling finds the one row', async () => {
    const world = await newTrustWorld({
      policy: tauPathPolicy,
      key: { case: 'folded', normalization: 'folded' },
    });
    await save(world.live, 'proj/part.step', 'part');

    /* (a) The listing returns `Part.step`: one row, keyed by the fold, describes it, and no rename is read. */
    const answer = await ruleAnswer(world, ['part.step'], () => 'Part.step');
    expect(answer.untrusted).toEqual([]);
    expect(answer.trusted.map(({ path }) => path)).toEqual(['Part.step']);

    /* (b) An older tab alive: nothing is trusted while it lives (rule 2). */
    const exit = await olderTab(world.storage, '.tau/staging');
    expect(await trustedOf(ruleAnswer(world, ['part.step']))).toEqual([]);
    await exit();
  });
});
