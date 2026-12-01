// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Bytes } from '@taucad/utils/hash';
import { tauPathPolicy } from '#path-registry.js';
import { recoverOwner, withWriteScope } from '#write-seam.js';
import { realmOwnerLockPrefix } from '#backend/uncommitted-changesets.js';
import { canaryDirectories, releaseUnmarkedHolds, resetEpoch, unmarkedLockName } from '#backend/canary.js';
import type { TrustMode } from '#backend/trust-switch.js';
import { trustAnswer, ruleFiles, trustContextOf } from '#backend/trust-rule.js';
import type { MemoryProvider } from '#backend/memory-provider.js';
import { bindRealm, newTrustWorld, projRootId, seedTrustReader } from '#testing/trust-rows.js';
import type { TrustWorld } from '#testing/trust-rows.js';

/*
 * STO-25 E1b-2: the filesystem half of the equivalence oracle (Tau Brain `research/filesystem-speed-unified-design.md`,
 * End state A, "Property-test interleavings": "for every path the trust rule would answer without a read, the row's
 * ids equal the hash of the bytes on disk"). E1a's oracle (`trust-properties.test.ts`) modelled the rule; this one
 * runs the rule itself (`trustAnswer`) over random interleavings of every writer the table must see or see voided, with
 * rows that carry ids as E1b-1's record writes them. The revisions half (the tree id against a full walk) is E1b-3's.
 *
 * Every write lands at one instant and keeps the file's size, so stat never tells a write apart (P16): the marks, the
 * canary and the locks carry the result alone.
 */

const paths = ['a.ts', 'b.ts', 'src/c.ts'] as const;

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

/** A seeded generator (Park and Miller's), so a failing interleaving is replayed by its seed. */
const generator = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
};

type Run = Readonly<{
  world: TrustWorld;
  mode: TrustMode;
  random: () => number;
  unmarked: MemoryProvider;
  dead: string[];
}>;

const pick = <Item>(run: Run, items: readonly Item[]): Item => items[Math.floor(run.random() * items.length)]!;

const content = (run: Run): string => Array.from({ length: 4 }, () => pick(run, [...'abcdefgh'])).join('');

const save = async (provider: MemoryProvider, path: string, data: string): Promise<void> =>
  withWriteScope(provider, { paths: [path] }, async () => provider.writeFile(path, data));

const unmarkedHeld = async (): Promise<boolean> => {
  const { held = [] } = await navigator.locks.query();
  return held.some(({ name }) => name === unmarkedLockName);
};

/** A tab on a build without the protocol: its owner lock, unregistered; the sweep of one directory; a write; exit. */
const olderBuild = async (run: Run, path: string): Promise<void> => {
  const { storage } = run.world;
  const exit = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const done = navigator.locks.request(`${realmOwnerLockPrefix}older-${String(run.random())}`, async () => {
    held.resolve();
    await exit.promise;
  });
  await held.promise;
  try {
    const sweeps = pick(run, canaryDirectories);
    for (const entry of await storage.readdir(sweeps).catch((): string[] => [])) {
      // oxlint-disable-next-line no-await-in-loop -- one entry at a time, as the old sweep does.
      await storage.unlink(`${sweeps}/${entry}`).catch(async () => storage.rmdir(`${sweeps}/${entry}`));
    }
    await storage.writeFile(path, content(run));
  } finally {
    exit.resolve();
    await done;
  }
};

const act = async (run: Run, step: Step, path: string): Promise<void> => {
  const { table, storage, live } = run.world;
  switch (step) {
    case 'save': {
      return save(live, path, content(run));
    }
    case 'save, its record failing': {
      vi.spyOn(table, 'record').mockRejectedValueOnce(new Error('quota'));
      return save(live, path, content(run));
    }
    case 'unmarked save': {
      return save(run.unmarked, path, content(run));
    }
    case 'unmarked realm ends': {
      releaseUnmarkedHolds();
      return vi.waitFor(async () => {
        expect(await unmarkedHeld()).toBe(false);
      });
    }
    case 'writer dies after its mark': {
      const root = await projRootId(storage);
      const realm = `realm-dead-${String(run.dead.length)}`;
      run.dead.push(realm);
      await table.register(realm);
      await table.mark({
        realm,
        requests: [{ root, paths: [path], prefixes: [] }],
        origin: 'edit',
      });
      return storage.writeFile(path, content(run));
    }
    case 'recovery of a dead writer': {
      if (run.dead.length > 0) {
        await recoverOwner(live, pick(run, run.dead), new Set());
      }
      return undefined;
    }
    case 'older build runs alone': {
      return olderBuild(run, path);
    }
    case 'reset': {
      await resetEpoch({ table, store: storage });
      return undefined;
    }
  }
};

/**
 * The oracle, through the real rule: every path the rule trusts has a row whose SHA-256 is the bytes' on disk now.
 * With the switch off the view offers no trust method, so nothing is answered.
 */
const oracle = async (run: Run): Promise<Readonly<{ answered: number; stale: readonly string[] }>> => {
  const { storage, live } = run.world;
  const context = trustContextOf(live, run.mode);
  if (context === undefined) {
    return { answered: 0, stale: [] };
  }
  const answer = await trustAnswer({
    context,
    root: 'proj',
    files: async () => {
      const entries = await Promise.all(
        paths.map(async (path) => {
          const stat = await storage.stat(`proj/${path}`).catch(() => undefined);
          return stat?.type === 'file' ? [{ path, size: stat.size, mtimeMs: stat.mtimeMs }] : [];
        }),
      );
      return ruleFiles(context, 'proj', entries.flat());
    },
  });
  const stale = await Promise.all(
    answer.trusted.map(async ({ path, ids }) => {
      const bytes = await storage.readFile(`proj/${path}`);
      const disk = await sha256Bytes(bytes);
      return ids.sha256 === disk ? [] : [path];
    }),
  );
  return { answered: answer.trusted.length, stale: stale.flat() };
};

const interleave = async (
  mode: TrustMode,
  seed: number,
  length: number,
): Promise<Readonly<{ violations: readonly string[]; answered: number }>> => {
  const world = await newTrustWorld({ policy: tauPathPolicy });
  const run: Run = {
    world,
    mode,
    random: generator(seed),
    unmarked: bindRealm(world, 'realm-unmarked'),
    dead: [],
  };
  const trace: string[] = [];
  const violations: string[] = [];
  let answered = 0;
  await save(world.live, 'proj/a.ts', 'init');
  for (let index = 0; index < length; index += 1) {
    const step = pick(run, weighted);
    const path = `proj/${pick(run, paths)}`;
    trace.push(`${step} ${path}`);
    // oxlint-disable-next-line no-await-in-loop -- one step at a time, in the interleaving's order.
    await act(run, step, path);
    // oxlint-disable-next-line no-await-in-loop -- the oracle reads the state each step left.
    const outcome = await oracle(run);
    answered += outcome.answered;
    violations.push(
      ...outcome.stale.map(
        (stale) =>
          `${mode}, seed ${String(seed)}, step ${String(index)}: ${stale} trusted with ids not the disk's, after ${trace.join(' → ')}`,
      ),
    );
  }
  return { violations, answered };
};

let restoreReader: () => void = () => undefined;

afterEach(async () => {
  restoreReader();
  releaseUnmarkedHolds();
  vi.restoreAllMocks();
  await vi.waitFor(async () => {
    expect(await unmarkedHeld()).toBe(false);
  });
});

describe.each(['off', 'on'] as const)('the equivalence oracle with trust %s (filesystem half)', (mode) => {
  it('never trusts a row whose ids are not the bytes on disk, whichever writer wrote them', async () => {
    restoreReader = seedTrustReader();
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const violations: string[] = [];
    let answered = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      // oxlint-disable-next-line no-await-in-loop -- one interleaving at a time: they share the origin's locks.
      const outcome = await interleave(mode, seed, 40);
      violations.push(...outcome.violations);
      answered += outcome.answered;
      releaseUnmarkedHolds();
      // oxlint-disable-next-line no-await-in-loop -- the next interleaving starts with the lock free.
      await vi.waitFor(async () => {
        expect(await unmarkedHeld()).toBe(false);
      });
    }

    expect(violations).toEqual([]);
    if (mode === 'on') {
      /* Not vacuous: rows were answered from, between the steps that voided them. */
      expect(answered).toBeGreaterThan(50);
    } else {
      expect(answered).toBe(0);
    }
  }, 60_000);
});
