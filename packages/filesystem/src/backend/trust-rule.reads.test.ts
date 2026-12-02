// oxlint-disable-next-line import/no-unassigned-import -- Side-effect import to polyfill IndexedDB for the trust table.
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryProvider } from '#backend/memory-provider.js';
import { tauPathPolicy } from '#path-registry.js';
import { withWriteScope } from '#write-seam.js';
import { releaseUnmarkedHolds, resetEpoch, unmarkedLockName } from '#backend/canary.js';
import { rulesHold } from '#backend/trust-rule.js';
import type { TrustTable } from '#backend/trust-table.js';
import { newTrustWorld, projRootId, ruleAnswer, seedTrustReader } from '#testing/trust-rows.js';
import type { TrustWorld } from '#testing/trust-rows.js';

/*
 * STO-25 E1b-2P: what one answer of the trust rule reads. Its IndexedDB work is a fixed number of transactions and
 * requests whatever the root holds (the rows are one `getAll` in one snapshot), and its rule reads stay ordered where
 * the order is what makes them sound.
 */

const save = async (provider: MemoryProvider, path: string, content: string): Promise<void> =>
  withWriteScope(provider, { paths: [path] }, async () => provider.writeFile(path, content));

const unmarkedHeld = async (): Promise<boolean> => {
  const { held = [] } = await navigator.locks.query();
  return held.some(({ name }) => name === unmarkedLockName);
};

/** A world whose `proj` holds `count` recorded files, spread over a few directories. */
const worldOf = async (count: number): Promise<{ world: TrustWorld; paths: string[] }> => {
  const world = await newTrustWorld({ policy: tauPathPolicy });
  const paths = Array.from({ length: count }, (_, index) => `d${String(index % 4)}/f${String(index)}.ts`);
  for (const path of paths) {
    // oxlint-disable-next-line no-await-in-loop -- one recorded save at a time.
    await save(world.live, `proj/${path}`, `content ${path}`);
  }
  return { world, paths };
};

/** IndexedDB transactions opened and requests made while `work` runs. */
const countingIndexedDb = async (work: () => Promise<unknown>): Promise<{ transactions: number; requests: number }> => {
  const transaction = vi.spyOn(IDBDatabase.prototype, 'transaction');
  const requests = [
    vi.spyOn(IDBObjectStore.prototype, 'get'),
    vi.spyOn(IDBObjectStore.prototype, 'getAll'),
    vi.spyOn(IDBObjectStore.prototype, 'getAllKeys'),
    vi.spyOn(IDBObjectStore.prototype, 'openCursor'),
    vi.spyOn(IDBIndex.prototype, 'get'),
    vi.spyOn(IDBIndex.prototype, 'getAll'),
    vi.spyOn(IDBIndex.prototype, 'getAllKeys'),
    vi.spyOn(IDBIndex.prototype, 'openCursor'),
  ];
  try {
    await work();
    return {
      transactions: transaction.mock.calls.length,
      requests: requests.reduce((sum, spy) => sum + spy.mock.calls.length, 0),
    };
  } finally {
    transaction.mockRestore();
    for (const spy of requests) {
      spy.mockRestore();
    }
  }
};

describe('the trust rule’s reads (E1b-2P)', () => {
  let restore: () => void = () => undefined;
  beforeEach(() => {
    restore = seedTrustReader();
  });
  afterEach(async () => {
    restore();
    vi.restoreAllMocks();
    releaseUnmarkedHolds();
    await vi.waitFor(async () => {
      expect(await unmarkedHeld()).toBe(false);
    });
  });

  it('should make the same bounded IndexedDB transactions and requests per answer at 4 files and at 64', async () => {
    const small = await worldOf(4);
    const large = await worldOf(64);
    /* A first answer opens each table's connection; the counts are of the answers after it. */
    await ruleAnswer(small.world, small.paths);
    await ruleAnswer(large.world, large.paths);

    const few = await countingIndexedDb(async () => {
      const answer = await ruleAnswer(small.world, small.paths);
      expect(answer.trusted).toHaveLength(4);
    });
    const many = await countingIndexedDb(async () => {
      const answer = await ruleAnswer(large.world, large.paths);
      expect(answer.trusted).toHaveLength(64);
    });

    expect(many).toEqual(few);
    /* The epoch, the marks, rule 2 and the epoch twice, and the snapshot: no read per row. */
    expect(few.transactions).toBeLessThanOrEqual(9);
    expect(few.requests).toBeLessThanOrEqual(12);
  });

  it('should read the epoch only after rule 2 answered, so a reset rule 2 can no longer see is seen', async () => {
    const { world } = await worldOf(1);
    const keyedAs = await projRootId(world.storage);
    const epoch = await world.table.epoch();
    /* Rule 2's read of the origin lets a turn of the event loop pass (an epoch read made beside it would answer
     * then), and a reset raises the epoch and plants its canary, so rule 2 holds again at the new epoch: only an epoch
     * read after rule 2 answered sees that. An epoch read happens at all only once rule 2 held, not timed out. */
    const steps: string[] = [];
    let reads = 0;
    const table: TrustTable = {
      ...world.table,
      origin: async () => {
        reads += 1;
        if (reads === 1) {
          await new Promise<void>((resolve) => {
            setImmediate(resolve);
          });
          expect(await resetEpoch({ table: world.table, store: world.storage })).toBe(true);
          steps.push('rule 2 read the origin, then a reset');
          return world.table.origin();
        }
        const read = await world.table.origin();
        steps.push(`epoch read: ${String(read?.epoch)}`);
        return read;
      },
    };

    const holds = await rulesHold({ ...world.context, table }, { root: 'proj', keyedAs, epoch });

    expect(steps).toEqual(['rule 2 read the origin, then a reset', `epoch read: ${String(epoch + 1)}`]);
    expect(await world.table.epoch()).toBe(epoch + 1);
    expect(holds).toBe(false);
  });

  it('should refuse, not wait, when rule 2’s reads never answer, whether rule 1 holds or not', async () => {
    const { world } = await worldOf(1);
    const keyedAs = await projRootId(world.storage);
    const epoch = await world.table.epoch();
    /* Rule 2's first read of the table never answers; the table's deadline refuses it. */
    const table: TrustTable = { ...world.table, origin: async () => Promise.withResolvers<never>().promise };

    const refused = await Promise.all(
      [keyedAs, 'another-root'].map(async (id) =>
        rulesHold({ ...world.context, table }, { root: 'proj', keyedAs: id, epoch }),
      ),
    );

    expect(refused).toEqual([false, false]);
  });
});
