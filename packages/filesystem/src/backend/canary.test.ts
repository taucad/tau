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
  noUnmarkedWriter,
  plantCanary,
  releaseUnmarkedHolds,
  resetEpoch,
  resetUnlessCanary,
  unmarkedLockName,
} from '#backend/canary.js';
import { bindTrust, withWriteScope } from '#write-seam.js';

let databaseSequence = 0;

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

afterEach(() => {
  releaseUnmarkedHolds();
  vi.useRealTimers();
  vi.restoreAllMocks();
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
    await plantCanary(storage, 7, ['.tau/staging']);
    await plantCanary(storage, 3, ['.tau-staging']);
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
    expect(await canaryPresent(storage, epoch)).toBe(false);
  });

  it('plants the next epoch in both staging directories, commits it and removes the older canaries', async () => {
    const storage = new MemoryProvider();
    const table = await newTable(4);
    await plantCanary(storage, 4);

    expect(await resetEpoch({ table, store: storage })).toBe(true);

    expect(await table.epoch()).toBe(5);
    for (const directory of canaryDirectories) {
      // oxlint-disable-next-line no-await-in-loop -- each directory in turn.
      expect(await storage.readdir(directory)).toEqual(['canary-5']);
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
    await plantCanary(storage, 1);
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
    expect(await canaryPresent(storage, 2)).toBe(true);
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
    expect(await canaryPresent(storage, 1)).toBe(false);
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
    expect(await canaryPresent(storage, 0)).toBe(false);
    expect(await noUnmarkedWriter({ table, store: storage })).toBe(false);
    expect(await unmarkedHeld()).toBe(false);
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
    expect(await resetEpoch({ table, store: storage })).toBe(true);

    expect(await noUnmarkedWriter({ table, store: storage })).toBe(true);
    expect(await trustedNow(table, storage, before)).toBe(false);
  });

  it('P15/P16 (c): one that starts after the planting removes the new canary, so nothing is trusted', async () => {
    const storage = new MemoryProvider();
    const table = await newTable();
    const planted = gate();
    const reached = gate();
    const registered = table.registered.bind(table);
    vi.spyOn(table, 'registered').mockImplementationOnce(async (...arguments_) => {
      reached.open();
      await planted.wait;
      return registered(...arguments_);
    });
    const resetting = resetEpoch({ table, store: storage });
    await reached.wait;
    const older = await olderBuild(storage, '.tau/staging');
    await older.exit();
    planted.open();
    await resetting;
    await save(bound(storage, 'realm-marked', table), 'proj/a.ts', 'a');
    const row = await rowOf(table, storage, 'proj/a.ts');

    expect(await canaryPresent(storage, await table.epoch())).toBe(false);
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
    expect(await canaryPresent(storage, 1)).toBe(false);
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
      expect(await storage.readdir(other)).toEqual(['canary-1']);
      expect(await canaryPresent(storage, 1)).toBe(false);
      expect(await trustedNow(table, storage, before)).toBe(false);
      expect(await resetUnlessCanary({ table, store: storage })).toBe(true);
      expect(await trustedNow(table, storage, before)).toBe(false);
    },
  );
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
    expect(await provider.readdir('.tau-staging')).toEqual(['canary-6']);
    const staging = await provider.readdir('.tau/staging');
    expect(staging.filter((name) => name.startsWith('canary-'))).toEqual(['canary-6']);
    expect(await noUnmarkedWriter({ table, store: provider })).toBe(true);
  });
});
