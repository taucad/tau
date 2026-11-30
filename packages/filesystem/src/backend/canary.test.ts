// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUuid } from '@taucad/utils/id';
import { MemoryProvider } from '#backend/memory-provider.js';
import { OPFSProvider } from '#backend/opfs-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { createMockRootHandle } from '#testing/mock-handle-factory.js';
import { realmOwnerLockPrefix } from '#backend/uncommitted-changesets.js';
import { isWorkspaceMutationError } from '#workspace-errors.js';
import { exactPathKey, openTrustTable, registerRealm, trustDeadlineMilliseconds } from '#backend/trust-table.js';
import type { TrustRow, TrustTable } from '#backend/trust-table.js';
import {
  canaryDirectories,
  canaryEpochFloor,
  canaryPresent,
  committedCanary,
  noUnmarkedWriter,
  plantCanary,
  releaseUnmarkedHolds,
  resetEpoch,
  resetUnlessCanary,
  unmarkedLockName,
} from '#backend/canary.js';
import { bindTrust, withWriteScope, withWriteScopes } from '#write-seam.js';

let databaseSequence = 0;

const pause = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

/** Whether the canary the table committed is in both staging directories. */
const committedPresent = async (table: TrustTable, storage: MemoryProvider): Promise<boolean> =>
  canaryPresent(storage, await committedCanary(table));

/** A fresh table whose origin record is made, at `floor` when given. */
const newTable = async (floor?: number): Promise<TrustTable> => {
  const table = openTrustTable(`tau-fs-canary-test-${databaseSequence++}`)!;
  await table.chooseKey(exactPathKey, floor);
  return table;
};

/** A provider holding project directories, bound to `table` (or, without one, bound to write unmarked). */
const bound = (storage: MemoryProvider, realm: string, table?: TrustTable): MemoryProvider => {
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
    storageRootKey: 'memory:canary',
  });
  return view;
};

/** A view of `storage` whose `writeFile` runs `before` first: a stall or a failure for chosen paths. */
const withWriteFile = (storage: MemoryProvider, before: (path: string) => Promise<void>): MemoryProvider =>
  new Proxy(storage, {
    get: (target, property) => {
      if (property === 'writeFile') {
        return async (path: string, data: string): Promise<void> => {
          await before(path);
          await target.writeFile(path, data);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value as (...arguments_: unknown[]) => unknown).bind(target) : value;
    },
  });

const save = async (provider: MemoryProvider, path: string, content: string): Promise<void> =>
  withWriteScope(provider, { paths: [path] }, async () => provider.writeFile(path, content));

const rowOf = async (table: TrustTable, storage: MemoryProvider, path: string): Promise<TrustRow> => {
  const id = await storage.readFile(`${path.split('/')[0]!}/.tau/index/root-id`, 'utf8');
  const rows = await table.rows(id.trim());
  return rows.find((row) => row.path === path)!;
};

/** The oracle: would the trust rule's rules 2 and 3 (epoch part) let this row answer without a read now? */
const trustedNow = async (table: TrustTable, storage: MemoryProvider, row: TrustRow): Promise<boolean> =>
  row.epoch === (await table.epoch()) && (await noUnmarkedWriter({ table, store: storage }));

/**
 * A tab on a build without the protocol: it takes its owner lock, then sweeps the one staging directory its build
 * sweeps (removing every entry not a live owner's, a canary among them), and writes as it likes until it exits.
 */
const olderBuild = async (
  storage: MemoryProvider,
  sweeps: (typeof canaryDirectories)[number],
): Promise<{ exit: () => Promise<void> }> => {
  let exit: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    void navigator.locks.request(`${realmOwnerLockPrefix}older-${randomUuid()}`, async () => {
      resolve();
      await new Promise<void>((resolve) => {
        exit = resolve;
      });
    });
  });
  await held;
  for (const name of await storage.readdir(sweeps).catch(() => [])) {
    // oxlint-disable-next-line no-await-in-loop -- one entry at a time, as the old sweep does.
    await storage.unlink(`${sweeps}/${name}`).catch(async () => storage.rmdir(`${sweeps}/${name}`));
  }
  return {
    exit: async () => {
      exit?.();
      await vi.waitFor(async () => {
        const { held: now = [] } = await navigator.locks.query();
        expect(now.some(({ name }) => name?.startsWith(`${realmOwnerLockPrefix}older-`))).toBe(false);
      });
    },
  };
};

const gate = (): { wait: Promise<void>; open: () => void } => {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
};

const unmarkedHeld = async (): Promise<boolean> => {
  const { held = [] } = await navigator.locks.query();
  return held.some(({ name }) => name === unmarkedLockName);
};

afterEach(async () => {
  releaseUnmarkedHolds();
  vi.useRealTimers();
  vi.restoreAllMocks();
  /* A reset a read of rule 2 started runs on: let it let go before the next test asks for the lock. */
  await vi.waitFor(async () => {
    expect(await unmarkedHeld()).toBe(false);
  });
});

/**
 * STO-25 E1a sub-lane 3: the canary in both staging directories, the unmarked lock and the reset (Tau Brain
 * `research/filesystem-speed-unified-design.md`, End state A: "Where it lives", "A writer that cannot use the table",
 * "Raising the epoch" and rule 2). Each test names the property it holds; trust itself is E1b's, so the oracle is rule
 * 2 with the row's epoch.
 */
describe('the canary and its epoch', () => {
  it('starts a new table at an epoch no canary an older table left can match', async () => {
    const storage = new MemoryProvider();
    await plantCanary(storage, 'canary-7-old', { directories: ['.tau/staging'] });
    await plantCanary(storage, 'canary-3-old', { directories: ['.tau-staging'] });
    const table = openTrustTable(`tau-fs-canary-test-${databaseSequence++}`)!;

    await registerRealm({
      table,
      realm: 'realm-a',
      holdOwner: async () => undefined,
      probe: async () => exactPathKey,
      epochFloor: async () => canaryEpochFloor(storage),
    });

    const epoch = await table.epoch();
    expect(epoch).toBe(8);
    expect(await committedPresent(table, storage)).toBe(false);
  });

  it('plants the next epoch in both staging directories, commits it and removes the older canaries', async () => {
    const storage = new MemoryProvider();
    const table = await newTable(4);
    await plantCanary(storage, 'canary-4-old');

    expect(await resetEpoch({ table, store: storage })).toBe(true);

    expect(await table.epoch()).toBe(5);
    const committed = await committedCanary(table);
    expect(committed).toMatch(/^canary-5-/u);
    for (const directory of canaryDirectories) {
      // oxlint-disable-next-line no-await-in-loop -- each directory in turn.
      expect(await storage.readdir(directory)).toEqual([committed]);
    }
    expect(await noUnmarkedWriter({ table, store: storage })).toBe(true);
  });

  it('resets on registration only when the epoch has no canary', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();

    expect(await resetUnlessCanary({ table, store: storage })).toBe(true);
    expect(await resetUnlessCanary({ table, store: storage })).toBe(false);
    expect(await table.epoch()).toBe(1);
  });
});

describe('the unmarked lock', () => {
  it('a writer that cannot use the table holds the lock shared and removes the canary from both directories', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    await resetEpoch({ table, store: storage });
    const writer = bound(storage, 'realm-unmarked');

    await save(writer, 'proj/a.ts', 'a');

    expect(await storage.readFile('proj/a.ts', 'utf8')).toBe('a');
    expect(await unmarkedHeld()).toBe(true);
    for (const directory of canaryDirectories) {
      // oxlint-disable-next-line no-await-in-loop -- each directory in turn.
      expect(await storage.readdir(directory)).toEqual([]);
    }
    expect(await noUnmarkedWriter({ table, store: storage })).toBe(false);
  });

  it('refuses the write, typed and with the file untouched, when a canary cannot be removed', async () => {
    const storage = new MemoryProvider();
    await storage.mkdir('proj', { recursive: true });
    await storage.writeFile('proj/a.ts', 'old');
    await plantCanary(storage, 'canary-1-old');
    const writer = bound(storage, 'realm-refused');
    const unlink = storage.unlink.bind(storage);
    vi.spyOn(storage, 'unlink').mockImplementation(async (path) =>
      path.includes('canary-') ? Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' })) : unlink(path),
    );

    const refused = await save(writer, 'proj/a.ts', 'new').catch((error: unknown) => error);

    expect(isWorkspaceMutationError(refused)).toBe(true);
    expect(await storage.readFile('proj/a.ts', 'utf8')).toBe('old');
  });

  it('keeps the lock until the next successful table transaction, then lets a reset raise the epoch', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    await resetEpoch({ table, store: storage });
    const writer = bound(storage, 'realm-missed', table);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const mark = table.mark.bind(table);
    vi.spyOn(table, 'mark').mockRejectedValueOnce(new Error('refused'));

    await save(writer, 'proj/a.ts', 'a');
    expect(await unmarkedHeld()).toBe(true);
    expect(await resetEpoch({ table, store: storage })).toBe(false);
    vi.mocked(table.mark).mockImplementation(mark);

    await save(writer, 'proj/b.ts', 'b');

    await vi.waitFor(async () => {
      expect(await table.epoch()).toBe(2);
    });
    expect(await unmarkedHeld()).toBe(false);
    expect(await committedPresent(table, storage)).toBe(true);
  });
});

describe('the reset and its interleavings', () => {
  it('P11/P16: an unmarked writer holds the lock; the reset neither runs nor queues, then runs once it is free', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    await resetEpoch({ table, store: storage });
    const marked = bound(storage, 'realm-marked', table);
    await save(marked, 'proj/a.ts', 'a');
    const before = await rowOf(table, storage, 'proj/a.ts');
    const writer = bound(storage, 'realm-missed', table);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const mark = table.mark.bind(table);
    vi.spyOn(table, 'mark').mockRejectedValueOnce(new Error('refused'));

    /* P16: the unmarked rewrite keeps the size; stat equality is not what voids the row. */
    await save(writer, 'proj/a.ts', 'b');

    const started = performance.now();
    expect(await resetEpoch({ table, store: storage })).toBe(false);
    expect(performance.now() - started).toBeLessThan(trustDeadlineMilliseconds / 2);
    const { pending = [] } = await navigator.locks.query();
    expect(pending).toEqual([]);
    expect(await trustedNow(table, storage, before)).toBe(false);

    vi.mocked(table.mark).mockImplementation(mark);
    await save(writer, 'proj/c.ts', 'c');
    await vi.waitFor(async () => {
      expect(await table.epoch()).toBe(2);
    });
    expect(await noUnmarkedWriter({ table, store: storage })).toBe(true);
    expect(await trustedNow(table, storage, before)).toBe(false);
  });

  it('P12: an unmarked writer waits only for a reset in progress, then removes its new canary', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    const inside = gate();
    const reached = gate();
    const registered = table.registered.bind(table);
    vi.spyOn(table, 'registered').mockImplementationOnce(async (...arguments_) => {
      reached.open();
      await inside.wait;
      return registered(...arguments_);
    });
    const resetting = resetEpoch({ table, store: storage });
    await reached.wait;
    const writer = bound(storage, 'realm-unmarked');

    let written = false;
    const writing = (async () => {
      await save(writer, 'proj/a.ts', 'a');
      written = true;
    })();
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(written).toBe(false);
    inside.open();
    expect(await resetting).toBe(true);
    await writing;

    expect(await table.epoch()).toBe(1);
    expect(await committedPresent(table, storage)).toBe(false);
    expect(await noUnmarkedWriter({ table, store: storage })).toBe(false);

    /* A second unmarked writer never waits behind a reset that has not started: the reset does not queue. */
    expect(await resetEpoch({ table, store: storage })).toBe(false);
    await save(bound(storage, 'realm-second'), 'proj/b.ts', 'b');
    expect(await storage.readFile('proj/b.ts', 'utf8')).toBe('b');
  });

  it('P13: two unmarked writers together are both admitted; two resets together raise one epoch per reset', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();

    const resets = await Promise.all([resetEpoch({ table, store: storage }), resetEpoch({ table, store: storage })]);
    expect(await table.epoch()).toBe(resets.filter(Boolean).length);
    await resetEpoch({ table, store: storage });
    expect(await table.epoch()).toBe(resets.filter(Boolean).length + 1);

    await Promise.all([
      save(bound(storage, 'realm-one'), 'proj/a.ts', 'a'),
      save(bound(storage, 'realm-two'), 'proj/b.ts', 'b'),
    ]);
    expect(await storage.readFile('proj/a.ts', 'utf8')).toBe('a');
    expect(await storage.readFile('proj/b.ts', 'utf8')).toBe('b');
  });

  it('P14: a reset whose epoch transaction fails leaves no canary matching the table epoch', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(table, 'raiseEpoch').mockRejectedValueOnce(new Error('aborted'));

    expect(await resetEpoch({ table, store: storage })).toBe(false);

    expect(await table.epoch()).toBe(0);
    expect(await committedPresent(table, storage)).toBe(false);
    expect(await unmarkedHeld()).toBe(false);
    expect(await noUnmarkedWriter({ table, store: storage })).toBe(false);
  });

  it('P15/P16 (a): a build without the protocol that started before the planting and lives through the lock read stops the reset', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    await resetEpoch({ table, store: storage });
    await save(bound(storage, 'realm-marked', table), 'proj/a.ts', 'a');
    const before = await rowOf(table, storage, 'proj/a.ts');
    const older = await olderBuild(storage, '.tau/staging');
    await storage.writeFile('proj/a.ts', 'b');

    expect(await resetEpoch({ table, store: storage })).toBe(false);

    expect(await table.epoch()).toBe(1);
    expect(await trustedNow(table, storage, before)).toBe(false);
    await older.exit();
  });

  it('P15/P16 (b): one that started before the planting and is gone by the lock read, having written, leaves no old row trusted', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    await resetEpoch({ table, store: storage });
    await save(bound(storage, 'realm-marked', table), 'proj/a.ts', 'a');
    const before = await rowOf(table, storage, 'proj/a.ts');
    const older = await olderBuild(storage, '.tau/staging');
    await storage.writeFile('proj/a.ts', 'b');
    await older.exit();

    expect(await trustedNow(table, storage, before)).toBe(false);
    /* That read started the reset; a later read sees its canary. */
    await vi.waitFor(async () => {
      expect(await noUnmarkedWriter({ table, store: storage })).toBe(true);
    });

    expect(await table.epoch()).toBe(2);
    expect(await trustedNow(table, storage, before)).toBe(false);
  });

  it('P15/P16 (c): one that starts after the planting removes the new canary, so nothing is trusted', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    const planted = gate();
    const reached = gate();
    const registered = table.registered.bind(table);
    /* The pre-check passes; the reset is held at its owner check after the plant. */
    vi.spyOn(table, 'registered')
      .mockImplementationOnce(registered)
      .mockImplementationOnce(async (...arguments_) => {
        reached.open();
        await planted.wait;
        return registered(...arguments_);
      });
    const resetting = resetEpoch({ table, store: storage });
    await reached.wait;
    const older = await olderBuild(storage, '.tau/staging');
    await older.exit();
    planted.open();
    /* The older build was gone by the lock read: the reset committed, and its canary is what the sweep removed. */
    expect(await resetting).toBe(true);
    expect(await table.epoch()).toBe(1);
    await save(bound(storage, 'realm-marked', table), 'proj/a.ts', 'a');
    const row = await rowOf(table, storage, 'proj/a.ts');

    expect(await committedPresent(table, storage)).toBe(false);
    expect(await trustedNow(table, storage, row)).toBe(false);
  });

  it('P17: a realm on an older protocol than the table saves; it holds the lock and removes the canary, so trust is void', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    await resetEpoch({ table, store: storage });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(table, 'mark').mockRejectedValue(new Error('The trust table speaks protocol 2; this build speaks 1.'));

    await save(bound(storage, 'realm-older', table), 'proj/a.ts', 'a');

    expect(await storage.readFile('proj/a.ts', 'utf8')).toBe('a');
    expect(await unmarkedHeld()).toBe(true);
    expect(await committedPresent(table, storage)).toBe(false);
    expect(await noUnmarkedWriter({ table, store: storage })).toBe(false);
  });

  it('P23 (reset part): a reset that commits between a measure noting the epoch and its record changes the epoch', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    await resetEpoch({ table, store: storage });
    const noted = await table.epoch();
    await olderBuild(storage, '.tau-staging').then(async (older) => older.exit());

    expect(await resetEpoch({ table, store: storage })).toBe(true);

    expect(await table.epoch()).not.toBe(noted);
  });

  it(
    'P29: a reset whose epoch transaction never completes releases at the deadline; ten unmarked saves raise no epoch',
    async () => {
      const storage = new MemoryProvider();
      const table = await newTable();
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const never = gate();
      vi.spyOn(table, 'raiseEpoch').mockImplementationOnce(async () => {
        await never.wait;
        return true;
      });
      const started = performance.now();
      const resetting = resetEpoch({ table, store: storage });
      const writer = bound(storage, 'realm-unmarked');

      const resets: boolean[] = [];
      for (let index = 0; index < 10; index += 1) {
        // oxlint-disable-next-line no-await-in-loop -- ten saves in turn, a neighbour's reset between each.
        await save(writer, `proj/file-${index}.ts`, String(index));
        // oxlint-disable-next-line no-await-in-loop -- the neighbour asks between saves.
        resets.push(await resetEpoch({ table, store: storage }));
      }

      expect(await resetting).toBe(false);
      expect(performance.now() - started).toBeGreaterThanOrEqual(trustDeadlineMilliseconds - 50);
      expect(resets).toEqual(Array.from({ length: 10 }, () => false));
      expect(await table.epoch()).toBe(0);
      expect(await noUnmarkedWriter({ table, store: storage })).toBe(false);
    },
    trustDeadlineMilliseconds * 5,
  );

  it.each(['.tau/staging', '.tau-staging'] as const)(
    'P33: a build without the protocol that sweeps %s runs alone and exits; rule 2 fails until a reset',
    async (sweeps) => {
      const storage = new MemoryProvider();
      const table = await newTable();
      await resetEpoch({ table, store: storage });
      await save(bound(storage, 'realm-marked', table), 'proj/a.ts', 'a');
      const before = await rowOf(table, storage, 'proj/a.ts');

      const older = await olderBuild(storage, sweeps);
      await storage.writeFile('proj/a.ts', 'b');
      await older.exit();

      const other = sweeps === '.tau/staging' ? '.tau-staging' : '.tau/staging';
      expect(await storage.readdir(other)).toEqual([await committedCanary(table)]);
      expect(await committedPresent(table, storage)).toBe(false);
      expect(await trustedNow(table, storage, before)).toBe(false);
      await vi.waitFor(async () => {
        expect(await noUnmarkedWriter({ table, store: storage })).toBe(true);
      });
      expect(await trustedNow(table, storage, before)).toBe(false);
    },
  );
});

/** The review's fixes (STO-25 E1a sub-lane 3, fix round 1), one scenario each, red before the fix. */
describe('fix round 1', () => {
  it('nit: rule 2 answers false, without throwing, for a table with no origin record', async () => {
    const table = openTrustTable(`tau-fs-canary-test-${databaseSequence++}`)!;

    expect(await noUnmarkedWriter({ table, store: new MemoryProvider() })).toBe(false);
  });

  it('nit: a record on a table with no origin record is refused, leaving its mark open as debt', async () => {
    const storage = new MemoryProvider();
    const table = openTrustTable(`tau-fs-canary-test-${databaseSequence++}`)!;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await save(bound(storage, 'realm-cleared', table), 'proj/a.ts', 'a');

    const id = await storage.readFile('proj/.tau/index/root-id', 'utf8');
    expect(await table.rows(id.trim())).toEqual([]);
    const marks = await table.marks(id.trim());
    expect(marks.map(({ paths }) => paths)).toEqual([['proj/a.ts']]);
  });

  it('nit: registration reads the epoch floor only for a table with no origin record', async () => {
    const table = await newTable();

    const choice = await registerRealm({
      table,
      realm: 'realm-a',
      holdOwner: async () => undefined,
      probe: async () => exactPathKey,
      epochFloor: async () => {
        throw new Error('the staging directory could not be listed');
      },
    });

    expect(choice?.trusted).toBe(true);
  });

  it('nit: a canary an older probe left as a directory with entries is removed whole', async () => {
    const storage = new MemoryProvider();
    await storage.mkdir('.tau-staging/canary-1/inside', { recursive: true });
    await storage.writeFile('.tau-staging/canary-1/inside/file', 'x');

    await save(bound(storage, 'realm-directory'), 'proj/a.ts', 'a');

    expect(await storage.readFile('proj/a.ts', 'utf8')).toBe('a');
    expect(await storage.readdir('.tau-staging')).toEqual([]);
  });

  it('nit: a refusal before the write ran removes the sibling scopes marks instead of leaving them as debt', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    await plantCanary(storage, 'canary-1-old');
    const marked = bound(storage, 'realm-marked', table);
    const refused = bound(storage, 'realm-refused');
    const unlink = storage.unlink.bind(storage);
    vi.spyOn(storage, 'unlink').mockImplementation(async (path) =>
      path.includes('canary-') ? Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' })) : unlink(path),
    );
    let wrote = false;

    const outcome = await withWriteScopes(
      [
        [marked, { paths: ['proj/a.ts'] }],
        [refused, { paths: ['other/b.ts'] }],
      ],
      async () => {
        wrote = true;
      },
    ).catch((error: unknown) => error);

    expect(isWorkspaceMutationError(outcome)).toBe(true);
    expect(wrote).toBe(false);
    const id = await storage.readFile('proj/.tau/index/root-id', 'utf8');
    expect(await table.marks(id.trim())).toEqual([]);
  });

  it('fix 1: a canary an abandoned reset plants after its deadline never matches the committed epoch', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = new MemoryProvider();
    const table = await newTable();
    expect(await resetEpoch({ table, store: storage })).toBe(true);
    /* R1 stalls planting the epoch-2 canary past its deadline; the lock is let go while its plant still runs. */
    const stalling = withWriteFile(storage, async (path) => {
      if (path.startsWith('.tau-staging/canary-2')) {
        await pause(trustDeadlineMilliseconds + 300);
      }
    });
    expect(await resetEpoch({ table, store: stalling })).toBe(false);
    /* R2 raises the epoch to 2. */
    expect(await resetEpoch({ table, store: storage })).toBe(true);
    expect(await table.epoch()).toBe(2);
    await save(bound(storage, 'realm-x', table), 'proj/a.ts', 'aaa');
    const row = await rowOf(table, storage, 'proj/a.ts');
    /* W writes unmarked and removes both canaries; its own reset later cannot plant. */
    const failingPlant = withWriteFile(storage, async (path) => {
      if (path.includes('canary-3')) {
        throw new Error('quota');
      }
    });
    const writer = bound(failingPlant, 'realm-w', table);
    const mark = table.mark.bind(table);
    vi.spyOn(table, 'mark').mockRejectedValueOnce(new Error('refused'));
    await save(writer, 'proj/a.ts', 'bbb');
    vi.mocked(table.mark).mockImplementation(mark);
    /* R1's late plant lands. */
    await vi.waitFor(
      async () => {
        const planted = await storage.readdir('.tau-staging');
        expect(planted.length).toBeGreaterThan(0);
      },
      { timeout: trustDeadlineMilliseconds * 2 },
    );
    await save(writer, 'proj/b.ts', 'b');
    await vi.waitFor(async () => {
      expect(await unmarkedHeld()).toBe(false);
    });

    expect(await storage.readFile('proj/a.ts', 'utf8')).toBe('bbb');
    expect(await trustedNow(table, storage, row)).toBe(false);
  }, 10_000);

  it('fix 2: a shared lock request that rejects refuses the write, and later writes do not join the dead hold', async () => {
    const storage = new MemoryProvider();
    const writer = bound(storage, 'realm-rejected');
    const request = navigator.locks.request.bind(navigator.locks);
    const spy = vi.spyOn(navigator.locks, 'request').mockImplementation((async (
      name: string,
      options: LockOptions,
      callback: LockGrantedCallback<unknown>,
    ): Promise<unknown> => {
      if (name === unmarkedLockName && options.mode === 'shared') {
        throw new DOMException('not fully active', 'InvalidStateError');
      }
      return request(name, options, callback);
    }) as unknown as LockManager['request']);

    const first = await save(writer, 'proj/a.ts', 'a').catch((error: unknown) => error);
    const second = await save(writer, 'proj/b.ts', 'b').catch((error: unknown) => error);
    spy.mockRestore();
    await save(writer, 'proj/c.ts', 'c');

    expect(isWorkspaceMutationError(first)).toBe(true);
    expect(isWorkspaceMutationError(second)).toBe(true);
    expect(await storage.exists('proj/a.ts')).toBe(false);
    expect(await storage.readFile('proj/c.ts', 'utf8')).toBe('c');
    expect(await unmarkedHeld()).toBe(true);
  });

  it('fix 3: once the last unmarked writer is gone, the next read of rule 2 raises the epoch and a later read holds', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    await resetEpoch({ table, store: storage });
    await save(bound(storage, 'realm-other-tab'), 'proj/a.ts', 'a');
    expect(await unmarkedHeld()).toBe(true);
    /* The tab closes: the browser lets its lock go, and no table transaction of it succeeded. */
    releaseUnmarkedHolds();
    await vi.waitFor(async () => {
      expect(await unmarkedHeld()).toBe(false);
    });

    expect(await noUnmarkedWriter({ table, store: storage })).toBe(false);
    await vi.waitFor(async () => {
      expect(await noUnmarkedWriter({ table, store: storage })).toBe(true);
    });
    expect(await table.epoch()).toBe(2);
  });

  it('PROBE-A: rule 2 never holds while a same-realm unmarked write is still running', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    await resetEpoch({ table, store: storage });
    const writer = bound(storage, 'realm-a', table);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const mark = table.mark.bind(table);
    vi.spyOn(table, 'mark').mockRejectedValueOnce(new Error('refused'));
    const slow = gate();
    const inFlight = withWriteScope(writer, { paths: ['proj/a.ts'] }, async () => {
      await slow.wait;
      await writer.writeFile('proj/a.ts', 'unmarked');
    });
    await vi.waitFor(async () => {
      expect(await unmarkedHeld()).toBe(true);
    });
    vi.mocked(table.mark).mockImplementation(mark);

    await save(writer, 'proj/b.ts', 'b');
    await pause(50);
    const seen = await noUnmarkedWriter({ table, store: storage });
    slow.open();
    await inFlight;

    expect(seen).toBe(false);
  });

  it('PROBE-C: rule 2 fails while an owner lock of no registered realm is held, the canary present', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    await resetEpoch({ table, store: storage });
    expect(await noUnmarkedWriter({ table, store: storage })).toBe(true);
    const exit = gate();
    const held = gate();
    void navigator.locks.request(`${realmOwnerLockPrefix}unregistered-${randomUuid()}`, async () => {
      held.open();
      await exit.wait;
    });
    await held.wait;

    const seen = await noUnmarkedWriter({ table, store: storage });
    exit.open();

    expect(seen).toBe(false);
  });
});

/** Every canary in both staging directories. */
const allCanaries = async (storage: MemoryProvider): Promise<string[]> => {
  const names: string[] = [];
  for (const directory of canaryDirectories) {
    // oxlint-disable-next-line no-await-in-loop -- each directory in turn.
    const listed = await storage.readdir(directory).catch(() => []);
    names.push(...listed.map((name) => `${directory}/${name}`));
  }
  return names;
};

/** The review's second round (STO-25 E1a sub-lane 3, fix round 2), one scenario each, red before the fix. */
describe('fix round 2', () => {
  it('fix 1: rule 2 read 25 times while an unregistered owner lock is held leaves no pile of uncommitted canaries', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    const exit = gate();
    const held = gate();
    void navigator.locks.request(`${realmOwnerLockPrefix}unregistered-${randomUuid()}`, async () => {
      held.open();
      await exit.wait;
    });
    await held.wait;

    for (let read = 0; read < 25; read += 1) {
      // oxlint-disable-next-line no-await-in-loop -- reads in turn, as a reader asks before each answer.
      expect(await noUnmarkedWriter({ table, store: storage })).toBe(false);
      // oxlint-disable-next-line no-await-in-loop -- let a started reset run.
      await pause(2);
    }
    await vi.waitFor(async () => {
      expect(await unmarkedHeld()).toBe(false);
    });
    const left = await allCanaries(storage);
    exit.open();

    expect(left.length).toBeLessThanOrEqual(2);
    expect(await table.epoch()).toBe(0);
  });

  it('fix 1: a reset that stops at the owner check after planting removes its own plant', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    /* The pre-check passes; the owner check after the plant finds the realm unregistered. */
    vi.spyOn(table, 'registered').mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    expect(await resetEpoch({ table, store: storage })).toBe(false);

    expect(await allCanaries(storage)).toEqual([]);
  });

  it('fix 2: a reset abandoned at its deadline whose commit lands late never removes a newer committed canary', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = new MemoryProvider();
    const table = await newTable();
    const raise = table.raiseEpoch.bind(table);
    /* R1's commit lands after its deadline; its removal of older canaries is held until R2 has committed. */
    vi.spyOn(table, 'raiseEpoch').mockImplementationOnce(async (from, nonce) => {
      await pause(trustDeadlineMilliseconds + 50);
      return raise(from, nonce);
    });
    const removal = gate();
    const late = new Proxy(storage, {
      get: (target, property) => {
        if (property === 'readdir') {
          return async (path: string): Promise<string[]> => {
            await removal.wait;
            return target.readdir(path);
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as (...arguments_: unknown[]) => unknown).bind(target) : value;
      },
    });

    expect(await resetEpoch({ table, store: late })).toBe(false);
    await vi.waitFor(async () => {
      expect(await table.epoch()).toBe(1);
    });
    expect(await resetEpoch({ table, store: storage })).toBe(true);
    const committed = await committedCanary(table);
    removal.open();
    await pause(20);

    expect(await table.epoch()).toBe(2);
    expect(await canaryPresent(storage, committed)).toBe(true);
  }, 5000);

  it('fix 3: each reset commits the nonce it planted, a fresh one each time', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    const planted: string[] = [];
    const watched = withWriteFile(storage, async (path) => {
      planted.push(path.slice(path.lastIndexOf('/') + 1));
    });

    expect(await resetEpoch({ table, store: watched })).toBe(true);
    const first = await committedCanary(table);
    expect(await resetEpoch({ table, store: watched })).toBe(true);
    const second = await committedCanary(table);

    expect(planted).toEqual([first, first, second, second]);
    expect(first!.slice('canary-1-'.length)).not.toBe(second!.slice('canary-2-'.length));
  });

  it('fix 3: a plant whose deadline already passed writes nothing', async () => {
    const storage = new MemoryProvider();

    await expect(plantCanary(storage, 'canary-1-x', { signal: AbortSignal.abort() })).rejects.toThrow();

    expect(await allCanaries(storage)).toEqual([]);
  });

  it('final 1: a reset whose cleanup outlives its deadline keeps the canary it committed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = new MemoryProvider();
    const table = await newTable();
    const stalled = gate();
    const slowCleanup = new Proxy(storage, {
      get: (target, property) => {
        if (property === 'readdir') {
          return async (path: string): Promise<string[]> => {
            await stalled.wait;
            return target.readdir(path);
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as (...arguments_: unknown[]) => unknown).bind(target) : value;
      },
    });

    await resetEpoch({ table, store: slowCleanup });
    await pause(20);
    const committed = await committedCanary(table);
    stalled.open();

    expect(await table.epoch()).toBe(1);
    expect(await canaryPresent(storage, committed)).toBe(true);
  }, 5000);

  it('final 2: a reset whose removal of its own plant never settles does not stop later reads from resetting', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const storage = new MemoryProvider();
    const table = await newTable();
    const never = gate();
    vi.spyOn(table, 'raiseEpoch').mockImplementationOnce(async () => {
      await never.wait;
      return true;
    });
    const stuck = new Proxy(storage, {
      get: (target, property) => {
        if (property === 'unlink') {
          return async (): Promise<void> => never.wait;
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as (...arguments_: unknown[]) => unknown).bind(target) : value;
      },
    });

    expect(await noUnmarkedWriter({ table, store: stuck })).toBe(false);
    await pause(trustDeadlineMilliseconds + 100);

    await vi.waitFor(
      async () => {
        expect(await noUnmarkedWriter({ table, store: storage })).toBe(true);
      },
      { timeout: trustDeadlineMilliseconds * 2 },
    );
    expect(await table.epoch()).toBe(1);
  }, 6000);

  it('fix 4: a record with no rows and no prefixes removes its marks without raising the root version', async () => {
    const table = await newTable();
    const request = { root: 'root-1', paths: ['a.ts'], prefixes: [] };
    const marks = await table.mark({ realm: 'realm-a', requests: [request], origin: 'edit' });

    await table.record({ own: marks, rows: [], prefixes: [] });

    expect(await table.marks('root-1')).toEqual([]);
    const [again] = await table.mark({ realm: 'realm-a', requests: [request], origin: 'edit' });
    expect(again?.version).toBe(0);
  });
});

/* Last: the OPFS realm holds its owner lock for the rest of the file, registered only in the default table. */
describe('an OPFS realm', () => {
  it('starts its table above the canaries it finds, plants its epoch on registration and keeps it out of its sweep', async () => {
    const root = createMockRootHandle() as unknown as FileSystemDirectoryHandle;
    const older = await root.getDirectoryHandle('.tau-staging', { create: true });
    await older.getFileHandle('canary-4', { create: true });
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => root }, locks: navigator.locks });
    const provider = new OPFSProvider({ trustPolicy: tauPathPolicy });

    await provider.initialize();

    vi.unstubAllGlobals();
    const table = openTrustTable()!;
    expect(await table.epoch()).toBe(6);
    const committed = await committedCanary(table);
    expect(committed).toMatch(/^canary-6-/u);
    expect(await provider.readdir('.tau-staging')).toEqual([committed]);
    const staging = await provider.readdir('.tau/staging');
    expect(staging.filter((name) => name.startsWith('canary-'))).toEqual([committed]);
    expect(await noUnmarkedWriter({ table, store: provider })).toBe(true);
  });

  it('fix round 2, fix 5: a registration whose reset cannot ask for the lock still initialises', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const root = createMockRootHandle() as unknown as FileSystemDirectoryHandle;
    const request = navigator.locks.request.bind(navigator.locks);
    const locks = Object.create(navigator.locks) as LockManager;
    Object.assign(locks, {
      request: async (name: string, options: LockOptions, callback: LockGrantedCallback<unknown>): Promise<unknown> => {
        if (name === unmarkedLockName) {
          throw new DOMException('not fully active', 'InvalidStateError');
        }
        return request(name, options, callback);
      },
    });
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => root }, locks });
    const provider = new OPFSProvider({ trustPolicy: tauPathPolicy });

    const outcome = await provider.initialize().catch((error: unknown) => error);

    vi.unstubAllGlobals();
    expect(outcome).toBeUndefined();
  });
});
