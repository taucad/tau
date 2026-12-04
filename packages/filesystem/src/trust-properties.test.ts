// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  canaryDirectories,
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
 * | P23 | `backend/canary.test.ts` "P23 (reset part)…". The measure's half (a reader's record refused at a changed epoch) needed E1b's reader protocol, which STO-25's close-out (D3) deleted with the rest of trust from rows: no reader records a row |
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
