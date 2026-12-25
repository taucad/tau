/**
 * The fill's worker side (offline PWA blueprint revision 6, OW3; rows F5 and F6): batches over an ordered, bounded
 * pool on a fake clock, the hold, retry and solo rules, headroom and quota, gated writes, and the update's diff batch
 * decision. The page side is in `pwa-registration.test.ts`.
 */
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { saveDataBlocksFill, writeOfflineRequest } from '#offline/offline-request.js';
import { createCachingStop } from '#offline/service-worker-stop.js';
import { activeVersionPath } from '#offline/pwa-messages.js';
import {
  contentRevision,
  createFill,
  createFillRecordUpdates,
  createFillTracker,
  createGatedWriter,
  fetchCatalogueFile,
  fillAbortAfter,
  fillBatchEntries,
  fillNoNewFetchAfter,
  fillOrder,
  headroomMinimumBytes,
  runBatch,
  readVersionList,
  readVersionState,
  runsDiffBatch,
  versionRecordKeys,
  whenActivated,
} from '#offline/service-worker-store.js';
import type { FillClock, FillDeps, FillEntry, GatedWrite, LifecycleWorker } from '#offline/service-worker-store.js';
import type { FillWant, FillWants } from '#offline/service-worker-wants.js';
import { createStoreCheck } from '#offline/service-worker-rebuild.js';
import type { StoreCheckDeps } from '#offline/service-worker-rebuild.js';
import {
  readBootTierStored,
  readFillRecord,
  readVersionPointers,
  readVersionSettled,
  readVersionWhole,
  recordKey,
} from '#offline/version-records.js';
import type { VersionSettled } from '#offline/version-records.js';

const origin = 'https://tau.new';

const entry = (
  url: string,
  group: FillEntry['group'] = 'S1',
  options: Readonly<{ bytes?: number; revision?: string }> = {},
): FillEntry => ({
  url,
  group,
  bytes: options.bytes ?? 10,
  cacheKey: options.revision === undefined ? `${origin}${url}` : `${origin}${url}?__WB_REVISION__=${options.revision}`,
  ...(options.revision === undefined ? {} : { revision: options.revision }),
});

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- each turn lets one more microtask settle.
    await Promise.resolve();
  }
};

/** A fake clock whose timers run on `advance`, in time order. */
const createClock = (start = 0): FillClock & { advance: (milliseconds: number) => Promise<void> } => {
  let now = start;
  let timers: Array<{ at: number; run: () => void }> = [];
  return {
    now: () => now,
    setTimer: (milliseconds, run) => {
      const timer = { at: now + milliseconds, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((other) => other !== timer);
      };
    },
    advance: async (milliseconds) => {
      const end = now + milliseconds;
      for (;;) {
        const due = timers.filter((timer) => timer.at <= end).toSorted((left, right) => left.at - right.at)[0];
        if (due === undefined) {
          break;
        }
        timers = timers.filter((timer) => timer !== due);
        now = due.at;
        due.run();
        // oxlint-disable-next-line eslint/no-await-in-loop -- each timer's effects settle before the next runs.
        await settle();
      }
      now = end;
      await settle();
    },
  };
};

type Behaviour = 'ok' | 'network' | 'not-found' | 'hold' | 'body' | Readonly<{ after: number }>;

/** A network double: each URL answers by its behaviour; `hold` answers only when aborted. */
const createNetwork = (clock: FillClock, behaviours: Record<string, Behaviour> = {}) => {
  const fetched: string[] = [];
  const fetchEntry = vi.fn(async (target: FillEntry, signal: AbortSignal): Promise<Response> => {
    fetched.push(target.url);
    const behaviour = behaviours[target.url] ?? 'ok';
    if (behaviour === 'network') {
      throw new TypeError('Failed to fetch');
    }
    if (behaviour === 'not-found') {
      return new Response('missing', { status: 404 });
    }
    if (behaviour === 'body') {
      // A 200 whose body fails mid-transfer: the connection dropped after the headers.
      return new Response(
        new ReadableStream({
          pull: (controller) => {
            controller.error(new TypeError('network error'));
          },
        }),
      );
    }
    return new Promise<Response>((resolve, reject) => {
      const abort = (): void => {
        reject(new DOMException('aborted', 'AbortError'));
      };
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener('abort', abort);
      if (behaviour === 'ok') {
        resolve(new Response('file'));
      } else if (typeof behaviour === 'object') {
        clock.setTimer(behaviour.after, () => {
          resolve(new Response('file'));
        });
      }
    });
  });
  return { fetched, fetchEntry };
};

/** A precache double behind a gated write. */
const createStore = () => {
  const stored = new Set<string>();
  const write = vi.fn<GatedWrite>(async (cacheKey) => {
    stored.add(cacheKey);
    return 'stored';
  });
  return { stored, write };
};

const createFillHarness = (
  entries: readonly FillEntry[],
  overrides: Partial<FillDeps> & { behaviours?: Record<string, Behaviour>; at?: number } = {},
) => {
  const clock = createClock(overrides.at);
  const network = createNetwork(clock, overrides.behaviours);
  const store = createStore();
  const tracker = createFillTracker();
  const recordWhole = vi.fn(async () => true);
  const stopForQuota = vi.fn();
  const purgePreviousOnly = vi.fn(async () => undefined);
  const holds = { until: undefined as number | undefined };
  const deps: FillDeps = {
    entries,
    isStored: (cacheKey) => store.stored.has(cacheKey),
    markStored: () => undefined,
    clock,
    tracker,
    isHeld: () => holds.until !== undefined && holds.until > clock.now(),
    heldUntil: () => holds.until,
    estimate: async () => undefined,
    fetchEntry: network.fetchEntry,
    openWriter: async () => store.write,
    isStopped: () => false,
    stopForQuota,
    purgePreviousOnly,
    recordWhole,
    digest: async (bytes) => contentRevision(bytes),
    ...overrides,
  };
  return {
    clock,
    network,
    store,
    tracker,
    recordWhole,
    stopForQuota,
    purgePreviousOnly,
    holds,
    fill: createFill(deps),
  };
};

const fileRevision = await contentRevision(new TextEncoder().encode('file').buffer);

describe('the fill’s order (F6)', () => {
  it('should take the non-hashed entries first, then S1, S4, S2 and S3', () => {
    const order = fillOrder([
      entry('/assets/s3.js', 'S3'),
      entry('/assets/s2.js', 'S2'),
      entry('/assets/s4.wasm', 'S4'),
      entry('/assets/s1.js', 'S1'),
      entry('/warm.json', 'S2', { revision: 'abc' }),
      entry('/icon.png', 'S2', { revision: 'def' }),
    ]);
    expect(order.map(({ url }) => url)).toStrictEqual([
      '/warm.json',
      '/icon.png',
      '/assets/s1.js',
      '/assets/s4.wasm',
      '/assets/s2.js',
      '/assets/s3.js',
    ]);
  });
});

describe('a batch’s bounds on a fake clock (F6)', () => {
  it(`should end at ${String(fillBatchEntries)} entries`, async () => {
    const entries = Array.from({ length: fillBatchEntries + 50 }, (_, index) => entry(`/assets/f${String(index)}.js`));
    const { fill, network } = createFillHarness(entries);
    await expect(fill()).resolves.toStrictEqual({ result: 'stored', stored: fillBatchEntries });
    expect(network.fetched).toHaveLength(fillBatchEntries);
  });

  it('should start no fetch after 120 s and abort the fetches still running at 150 s', async () => {
    const clock = createClock();
    const behaviours: Record<string, Behaviour> = {
      '/assets/a.js': { after: 50_000 },
      '/assets/b.js': { after: 50_000 },
      '/assets/c.js': 'hold',
      '/assets/d.js': 'ok',
    };
    const network = createNetwork(clock, behaviours);
    const { write } = createStore();
    const report = runBatch({
      entries: Object.keys(behaviours).map((url) => entry(url)),
      concurrency: 1,
      clock,
      fetchEntry: network.fetchEntry,
      write,
    });
    await clock.advance(fillNoNewFetchAfter);
    // A and B at 0 and 50 s, C at 100 s; at 120 s no fetch starts, so D never does.
    expect(network.fetched).toStrictEqual(['/assets/a.js', '/assets/b.js', '/assets/c.js']);
    await clock.advance(fillAbortAfter - fillNoNewFetchAfter);
    const { outcomes, ended } = await report;
    expect(ended).toBe('time');
    expect(outcomes.map(({ kind }) => kind)).toStrictEqual(['stored', 'stored', 'aborted']);
    expect(clock.now()).toBe(fillAbortAfter);
  });

  it('should abort an in-flight fetch at 150 s, and a hold during the batch does not move that deadline', async () => {
    const clock = createClock();
    const network = createNetwork(clock, { '/assets/held.js': 'hold', '/assets/next.js': 'ok' });
    const { write } = createStore();
    const held = { now: false };
    const report = runBatch({
      entries: [entry('/assets/held.js'), entry('/assets/next.js')],
      concurrency: 1,
      clock,
      isHeld: () => held.now,
      fetchEntry: network.fetchEntry,
      write,
    });
    await clock.advance(10_000);
    held.now = true;
    await clock.advance(fillAbortAfter - 10_000 - 1);
    expect(network.fetchEntry.mock.results).toHaveLength(1);
    await clock.advance(1);
    const { outcomes } = await report;
    expect(clock.now()).toBe(fillAbortAfter);
    expect(outcomes.map(({ kind }) => kind)).toStrictEqual(['aborted']);
    expect(network.fetched).toStrictEqual(['/assets/held.js']);
  });
});

describe('the fill’s answers (F6, worker side)', () => {
  it('should run one batch at a time across two callers, both getting its answer', async () => {
    const { fill, network } = createFillHarness([entry('/assets/a.js'), entry('/assets/b.js')]);
    const [first, second] = await Promise.all([fill(), fill()]);
    expect(first).toStrictEqual({ result: 'stored', stored: 2 });
    expect(second).toBe(first);
    expect(network.fetched).toStrictEqual(['/assets/a.js', '/assets/b.js']);
  });

  it('should answer held with the lease’s end while another client’s hold is live, and fetch nothing', async () => {
    const harness = createFillHarness([entry('/assets/a.js')]);
    harness.holds.until = 60_000;
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'held', until: 60_000 });
    expect(harness.network.fetched).toStrictEqual([]);
  });

  it('should start no batch when the estimate leaves less than the headroom, measured with the per-entry sizes', async () => {
    const quota = 4 * headroomMinimumBytes;
    const harness = createFillHarness([entry('/assets/big.wasm', 'S4', { bytes: 50 })], {
      estimate: async () => ({ quota, usage: quota - headroomMinimumBytes - 49 }),
    });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'no-headroom' });
    expect(harness.network.fetched).toStrictEqual([]);
  });

  it('should stop the fill on a quota error and purge only the entries unique to the previous version', async () => {
    const harness = createFillHarness([entry('/assets/a.js'), entry('/assets/b.js')], {
      openWriter: async () => async () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stopped' });
    expect(harness.stopForQuota).toHaveBeenCalledOnce();
    expect(harness.purgePreviousOnly).toHaveBeenCalledOnce();
  });

  it('should answer network when a batch cut at its first fetch stored nothing', async () => {
    const harness = createFillHarness([entry('/assets/a.js'), entry('/assets/b.js')], {
      behaviours: { '/assets/a.js': 'network', '/assets/b.js': 'network' },
    });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'network' });
  });

  it('should answer stored 0 for a first 404, then after the one retry settled, and stay not whole', async () => {
    const recordSettled = vi.fn(async () => undefined);
    const harness = createFillHarness([entry('/assets/gone.js')], {
      behaviours: { '/assets/gone.js': 'not-found' },
      recordSettled,
    });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stored', stored: 0 });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'settled' });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'settled' });
    expect(harness.network.fetched).toStrictEqual(['/assets/gone.js', '/assets/gone.js']);
    expect(harness.recordWhole).not.toHaveBeenCalled();
    expect(recordSettled).toHaveBeenCalledOnce();
    expect(recordSettled).toHaveBeenCalledWith({
      missing: [{ url: '/assets/gone.js', reason: 'refused' }],
      superseded: [],
      unserved: [],
    });
  });

  it('should record a non-hashed entry whose bytes do not match its revision as superseded, and reach whole', async () => {
    const harness = createFillHarness([
      entry('/warm.json', 'S2', { revision: '0'.repeat(32) }),
      entry('/icon.png', 'S2', { revision: fileRevision }),
    ]);
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stored', stored: 1 });
    expect([...harness.tracker.superseded()]).toStrictEqual(['/warm.json']);
    expect(harness.recordWhole).toHaveBeenCalledWith(['/warm.json'], []);
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'whole' });
  });

  it('should fetch an entry aborted twice alone at the head of the next batch, and skip it when that is aborted too', async () => {
    const harness = createFillHarness([entry('/assets/slow.js'), entry('/assets/b.js')], {
      behaviours: { '/assets/slow.js': 'hold', '/assets/b.js': 'hold' },
    });
    for (let batch = 0; batch < 2; batch += 1) {
      const answer = harness.fill();
      // oxlint-disable-next-line eslint/no-await-in-loop -- the batch starts its fetches before the clock moves.
      await settle();
      // oxlint-disable-next-line eslint/no-await-in-loop -- each batch reaches its abort bound before the next starts.
      await harness.clock.advance(fillAbortAfter);
      // oxlint-disable-next-line eslint/no-await-in-loop -- each batch is answered before the next starts.
      await answer;
    }
    expect(harness.tracker.soloCandidate()).toBe('/assets/slow.js');
    const solo = harness.fill();
    await settle();
    await harness.clock.advance(fillAbortAfter);
    await solo;
    expect(harness.network.fetched.slice(4, 5)).toStrictEqual(['/assets/slow.js']);
    expect(harness.tracker.isSkipped('/assets/slow.js')).toBe(true);
  });

  it('should answer stopped once the worker writes no more', async () => {
    const harness = createFillHarness([entry('/assets/a.js')], { isStopped: () => true });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stopped' });
    expect(harness.network.fetched).toStrictEqual([]);
  });
});

describe('settled versions (OW7, FL4)', () => {
  const witness = async (): Promise<boolean> => true;

  it('should answer stored for a batch whose only failures are strikes, then settled; a worker restart takes one batch more', async () => {
    const recordSettled = vi.fn(async () => undefined);
    const blocked = { '/assets/blocked.js': 'network' } as const;
    const harness = createFillHarness([entry('/assets/blocked.js')], { behaviours: blocked, witness, recordSettled });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stored', stored: 0 });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'settled' });
    expect(recordSettled).toHaveBeenCalledWith({
      missing: [{ url: '/assets/blocked.js', reason: 'blocked' }],
      superseded: [],
      unserved: [],
    });

    // The same two strikes with a worker restart in between: the second worker start forgets the first strike.
    const first = createFillHarness([entry('/assets/blocked.js')], { behaviours: blocked, witness });
    await expect(first.fill()).resolves.toStrictEqual({ result: 'stored', stored: 0 });
    const restarted = createFillHarness([entry('/assets/blocked.js')], { behaviours: blocked, witness });
    await expect(restarted.fill()).resolves.toStrictEqual({ result: 'stored', stored: 0 });
    await expect(restarted.fill()).resolves.toStrictEqual({ result: 'settled' });
  });

  it('should write the settled record and answer settled once every remaining entry is blocked or refused', async () => {
    const recordSettled = vi.fn(async () => undefined);
    const harness = createFillHarness([entry('/assets/blocked.js'), entry('/assets/gone.js'), entry('/assets/ok.js')], {
      behaviours: { '/assets/blocked.js': 'network', '/assets/gone.js': 'not-found' },
      witness,
      recordSettled,
    });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stored', stored: 1 });
    expect(recordSettled).not.toHaveBeenCalled();
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'settled' });
    expect(recordSettled).toHaveBeenCalledWith({
      missing: [
        { url: '/assets/blocked.js', reason: 'blocked' },
        { url: '/assets/gone.js', reason: 'refused' },
      ],
      superseded: [],
      unserved: [],
    });
    expect(harness.recordWhole).not.toHaveBeenCalled();
  });

  const settledRecord = (missing: VersionSettled['missing']): VersionSettled => ({
    missing,
    superseded: [],
    unserved: [],
    shells: true,
  });

  it('should retry each missing entry of a settled record once at a worker start; what stores leaves the list', async () => {
    const recordSettled = vi.fn(async () => undefined);
    const harness = createFillHarness([entry('/assets/gone.js'), entry('/assets/blocked.js')], {
      behaviours: { '/assets/blocked.js': 'network' },
      witness,
      recordSettled,
      readSettled: async () =>
        settledRecord([
          { url: '/assets/gone.js', reason: 'refused' },
          { url: '/assets/blocked.js', reason: 'blocked' },
        ]),
    });
    // The 404 is served now; the blocked file is still refused: one more strike blocks it in this start.
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'settled' });
    expect(harness.network.fetched).toStrictEqual(['/assets/gone.js', '/assets/blocked.js', '/assets/blocked.js']);
    expect(recordSettled).toHaveBeenCalledWith({
      missing: [{ url: '/assets/blocked.js', reason: 'blocked' }],
      superseded: [],
      unserved: [],
    });
  });

  it('should write the whole record, then delete the settled one, when every missing entry stores', async () => {
    const order: string[] = [];
    const harness = createFillHarness([entry('/assets/gone.js'), entry('/assets/blocked.js')], {
      readSettled: async () =>
        settledRecord([
          { url: '/assets/gone.js', reason: 'refused' },
          { url: '/assets/blocked.js', reason: 'blocked' },
        ]),
      recordWhole: async () => {
        order.push('whole');
        return true;
      },
      clearSettled: async () => {
        order.push('clear settled');
      },
    });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stored', stored: 2 });
    expect(order).toStrictEqual(['whole', 'clear settled']);
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'whole' });
  });

  it('should retry 900 missing entries once each over three batches before it answers settled', async () => {
    const urls = Array.from({ length: 900 }, (_, index) => `/assets/gone-${String(index)}.js`);
    const harness = createFillHarness(
      urls.map((url) => entry(url)),
      {
        behaviours: Object.fromEntries(urls.map((url): [string, Behaviour] => [url, 'not-found'])),
        readSettled: async () =>
          settledRecord(urls.map((url): VersionSettled['missing'][number] => ({ url, reason: 'refused' }))),
      },
    );
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stored', stored: 0 });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stored', stored: 0 });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'settled' });
    expect(harness.network.fetched).toStrictEqual(urls);
  });

  it('should read whole when a build’s whole and settled records are both stored', async () => {
    const records = new Map<string, Response>([
      [`${origin}/__tau/whole/7`, Response.json({ superseded: [] })],
      [`${origin}/__tau/settled/7`, Response.json(settledRecord([{ url: '/assets/gone.js', reason: 'refused' }]))],
      [`${origin}/__tau/settled/8`, Response.json(settledRecord([{ url: '/assets/gone.js', reason: 'refused' }]))],
    ]);
    const state = { match: async (key: string) => records.get(key)?.clone() };
    await expect(readVersionSettled(state, origin, 7)).resolves.toBeUndefined();
    await expect(readVersionSettled(state, origin, 8)).resolves.toStrictEqual(
      settledRecord([{ url: '/assets/gone.js', reason: 'refused' }]),
    );
  });
});

describe('gated writes (F5)', () => {
  it('should put nothing after safe mode’s stop is acknowledged, for a fetch that was held across it', async () => {
    const clock = createClock();
    const network = createNetwork(clock, { '/assets/held.js': { after: 5000 } });
    const stop = createCachingStop(undefined);
    const put = vi.fn(async () => undefined);
    const write = createGatedWriter({
      cacheName: 'tau-precache-v3-test',
      cache: { put },
      caches: { has: async () => true },
      mayWrite: () => !stop.isStopped(),
      gate: stop.write,
      onStopped: () => undefined,
    });
    const report = runBatch({ entries: [entry('/assets/held.js')], clock, fetchEntry: network.fetchEntry, write });
    await settle();
    await stop.stop();
    await clock.advance(5000);
    const { stopped } = await report;
    expect(stopped).toBe(true);
    expect(put).not.toHaveBeenCalled();
  });

  it('should end a batch at safe mode’s stop, aborting its held fetch and starting none, so its event ends', async () => {
    const clock = createClock();
    const network = createNetwork(clock, { '/assets/held.js': 'hold' });
    const store = createStore();
    const stop = new AbortController();
    const report = runBatch({
      entries: [entry('/assets/held.js'), entry('/assets/next-1.js'), entry('/assets/next-2.js')],
      concurrency: 1,
      clock,
      stop: stop.signal,
      fetchEntry: network.fetchEntry,
      write: store.write,
    });
    await settle();
    expect(network.fetched).toStrictEqual(['/assets/held.js']);
    stop.abort();
    const { stopped, ended, outcomes } = await report;
    expect({ stopped, ended, kinds: outcomes.map(({ kind }) => kind) }).toStrictEqual({
      stopped: true,
      ended: 'stopped',
      kinds: ['aborted'],
    });
    expect(network.fetched).toStrictEqual(['/assets/held.js']);
    expect(store.write).not.toHaveBeenCalled();
  });

  it('should answer a fill request stopped by safe mode during its batch with stopped', async () => {
    const stop = new AbortController();
    const { fill, store } = createFillHarness([entry('/assets/held.js'), entry('/assets/next.js')], {
      behaviours: { '/assets/held.js': 'hold', '/assets/next.js': 'hold' },
      stop: stop.signal,
    });
    const answer = fill();
    await settle();
    stop.abort();
    await expect(answer).resolves.toMatchObject({ result: 'stopped' });
    expect(store.write).not.toHaveBeenCalled();
  });

  it('should stop every later write once has() finds the cache deleted, and never write through caches.open', async () => {
    const put = vi.fn(async () => undefined);
    const present = { now: true };
    const open = vi.fn();
    const onStopped = vi.fn();
    // The storage double also offers `open`, which a gated write must never call.
    const storage: Pick<CacheStorage, 'has'> & { open: typeof open } = { has: async () => present.now, open };
    const write = createGatedWriter({
      cacheName: 'tau-precache-v3-test',
      cache: { put },
      caches: storage,
      mayWrite: () => true,
      gate: async (run) => run(),
      onStopped,
    });
    await expect(write(`${origin}/a.js`, new Response('a'))).resolves.toBe('stored');
    present.now = false;
    await expect(write(`${origin}/b.js`, new Response('b'))).resolves.toBe('stopped');
    present.now = true;
    await expect(write(`${origin}/c.js`, new Response('c'))).resolves.toBe('stopped');
    expect(put).toHaveBeenCalledOnce();
    expect(onStopped).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
  });
});

describe('the fill while an update waits', () => {
  it('should start no batch while a worker waits, answering stopped, and fill again once none waits', async () => {
    const waiting = { now: true };
    const { fill, network } = createFillHarness([entry('/assets/a.js')], { isUpdateWaiting: () => waiting.now });
    await expect(fill()).resolves.toStrictEqual({ result: 'stopped' });
    expect(network.fetched).toStrictEqual([]);
    waiting.now = false;
    await expect(fill()).resolves.toMatchObject({ result: 'stored', stored: 1 });
  });
});

describe('the update’s diff batch decision (F6, worker side)', () => {
  const saveData = { connection: { saveData: true } };

  it('should run under Save-Data only with the stored request, and none once the request is removed', async () => {
    const factory = new IDBFactory();
    const decide = async () =>
      runsDiffBatch({
        retry: false,
        activeHeld: true,
        saveDataBlocks: async () => saveDataBlocksFill(saveData, factory),
      });
    await expect(decide()).resolves.toBe(false);
    await writeOfflineRequest(factory, true);
    await expect(decide()).resolves.toBe(true);
    await writeOfflineRequest(factory, false);
    await expect(decide()).resolves.toBe(false);
  });

  it('should run none on a retry of a cut install of the same build, nor when the active version is not whole', async () => {
    const off = async () => false;
    await expect(runsDiffBatch({ retry: true, activeHeld: true, saveDataBlocks: off })).resolves.toBe(false);
    await expect(runsDiffBatch({ retry: false, activeHeld: false, saveDataBlocks: off })).resolves.toBe(false);
    await expect(runsDiffBatch({ retry: false, activeHeld: true, saveDataBlocks: off })).resolves.toBe(true);
  });
});

/** A worker whose state the test moves, firing `statechange` as the platform does. */
const lifecycleWorker = (initial: string): LifecycleWorker & { moveTo: (state: string) => void } => {
  const listeners = new Set<() => void>();
  const worker = {
    state: initial,
    addEventListener: (_type: 'statechange', listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: 'statechange', listener: () => void) => {
      listeners.delete(listener);
    },
    moveTo: (state: string) => {
      worker.state = state;
      for (const listener of listeners) {
        listener();
      }
    },
  };
  return worker;
};

describe('a fill request to a worker still activating', () => {
  it('should wait for the activation a page saw through clients.claim(), not answer stopped', async () => {
    const worker = lifecycleWorker('activating');
    let answered: boolean | undefined;
    const answer = (async () => {
      answered = await whenActivated(worker);
    })();
    await settle();
    expect(answered).toBeUndefined();
    worker.moveTo('activated');
    await answer;
    expect(answered).toBe(true);
  });

  it('should answer at once for an activated worker, and refuse an installing, waiting or redundant one', async () => {
    await expect(whenActivated(lifecycleWorker('activated'))).resolves.toBe(true);
    await expect(whenActivated(undefined)).resolves.toBe(true);
    for (const state of ['installing', 'installed', 'redundant']) {
      // oxlint-disable-next-line no-await-in-loop -- three states, one after another.
      await expect(whenActivated(lifecycleWorker(state))).resolves.toBe(false);
    }
  });

  it('should refuse when the activation ends redundant', async () => {
    const worker = lifecycleWorker('activating');
    const answer = whenActivated(worker);
    worker.moveTo('redundant');
    await expect(answer).resolves.toBe(false);
  });
});

/** A Cache Storage double: named caches of responses, kept across worker starts; `hang` holds a put forever. */
const createCacheStorage = () => {
  const stores = new Map<string, Map<string, Response>>();
  const puts: string[] = [];
  const hang = new Set<string>();
  const cacheOf = (name: string) => {
    const store = (): Map<string, Response> => {
      const existing = stores.get(name);
      if (existing !== undefined) {
        return existing;
      }
      // A handle to a cache deleted since it was opened writes into nothing.
      return new Map<string, Response>();
    };
    const keyOf = (key: RequestInfo | URL): string => String(key instanceof Request ? key.url : key);
    return {
      put: async (key: RequestInfo | URL, response: Response) => {
        if (hang.has(keyOf(key))) {
          await new Promise<never>(() => {
            // A put that never settles: the worker was stopped during it.
          });
        }
        puts.push(`${name} ${keyOf(key)}`);
        store().set(keyOf(key), response);
      },
      match: async (key: RequestInfo | URL) => store().get(keyOf(key))?.clone(),
      keys: async () => [...store().keys()].map((url) => new Request(url)),
      delete: async (key: RequestInfo | URL) => store().delete(keyOf(key)),
    };
  };
  const storage = {
    has: async (name: string) => stores.has(name),
    open: async (name: string) => {
      if (!stores.has(name)) {
        stores.set(name, new Map());
      }
      return cacheOf(name);
    },
    delete: async (name: string) => stores.delete(name),
  };
  return { storage, stores, puts, hang };
};

const precacheName = 'tau-precache-v3-test';
const versionsName = 'tau-versions-v3';
const buildId = 7;

describe('the rebuild (OW8, FL7)', () => {
  const boot = [entry('/index.html', 'boot', { revision: fileRevision }), entry('/assets/boot.js', 'boot')];
  const lazy = [entry('/assets/lazy-a.js'), entry('/assets/lazy-b.js')];
  const catalogue = [...boot, ...lazy];

  /** One worker start's check over the shared storage double. */
  const startCheck = (
    doubles: ReturnType<typeof createCacheStorage>,
    overrides: Partial<StoreCheckDeps> & { fetched?: string[]; hold?: ReadonlySet<string> } = {},
  ) => {
    const fetched = overrides.fetched ?? [];
    const stop = overrides.stop ?? new AbortController().signal;
    const deps: StoreCheckDeps = {
      origin,
      buildId,
      precacheName,
      versionsName,
      boot,
      cacheKeys: catalogue.map(({ cacheKey }) => cacheKey),
      caches: doubles.storage,
      isActivated: () => true,
      mayWrite: () => true,
      gate: async (run) => run(),
      onStopped: () => undefined,
      stop,
      isUpdateWaiting: () => false,
      fetchEntry: async (target, signal) => {
        fetched.push(target.url);
        if (overrides.hold?.has(target.url) === true) {
          return new Promise<Response>((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          });
        }
        return new Response('file');
      },
      now: () => 0,
      newNonce: () => 'rebuild-nonce',
      updateFillRecord: createFillRecordUpdates({
        read: async () =>
          (await doubles.storage.has(versionsName))
            ? readFillRecord(await doubles.storage.open(versionsName), origin, buildId)
            : { slow: [], bodyFailures: [] },
        write: async (record) => {
          if (!(await doubles.storage.has(versionsName))) {
            return 'stopped';
          }
          const versions = await doubles.storage.open(versionsName);
          await versions.put(versionRecordKeys.fill(origin, buildId), Response.json(record));
          return 'stored';
        },
      }),
      digest: async (bytes) => contentRevision(bytes),
      ...overrides,
    };
    return { check: createStoreCheck(deps).run, fetched };
  };

  const precachedKeys = async (doubles: ReturnType<typeof createCacheStorage>): Promise<string[]> => {
    const cache = await doubles.storage.open(precacheName);
    const keys = await cache.keys();
    return keys.map((request) => request.url);
  };

  const precachedKeysSorted = async (doubles: ReturnType<typeof createCacheStorage>): Promise<string[]> => {
    const keys = await precachedKeys(doubles);
    return keys.toSorted();
  };

  it('should store the list, the pointer and the boot tier when a fill request finds the caches absent, then run a batch', async () => {
    const doubles = createCacheStorage();
    const { check } = startCheck(doubles);
    // The worker's fill request: the check first, then the fill over the caches the check made.
    const stored = new Set<string>();
    const network = createNetwork(createClock());
    const fill = createFill({
      entries: catalogue,
      isStored: (cacheKey) => stored.has(cacheKey),
      markStored: (keys) => {
        for (const key of keys) {
          stored.add(key);
        }
      },
      clock: createClock(),
      tracker: createFillTracker(),
      isHeld: () => false,
      heldUntil: () => undefined,
      estimate: async () => undefined,
      fetchEntry: network.fetchEntry,
      openWriter: async () => {
        if (!(await doubles.storage.has(precacheName))) {
          return undefined;
        }
        const cache = await doubles.storage.open(precacheName);
        return async (cacheKey, response) => {
          await cache.put(cacheKey, response);
          return 'stored';
        };
      },
      isStopped: () => false,
      stopForQuota: () => undefined,
      purgePreviousOnly: async () => undefined,
      recordWhole: async () => true,
    });
    await check();
    for (const key of await precachedKeys(doubles)) {
      stored.add(key);
    }
    await expect(fill()).resolves.toStrictEqual({ result: 'stored', stored: 2 });

    const versions = await doubles.storage.open(versionsName);
    await expect(readVersionList(versions, origin, buildId)).resolves.toStrictEqual(
      catalogue.map(({ cacheKey }) => cacheKey),
    );
    await expect(readVersionPointers(versions, origin)).resolves.toStrictEqual({ active: buildId });
    await expect(readBootTierStored(versions, origin, buildId)).resolves.toBe('rebuild-nonce');
    expect(await precachedKeysSorted(doubles)).toStrictEqual(catalogue.map(({ cacheKey }) => cacheKey).toSorted());
    expect(network.fetched).toStrictEqual(lazy.map(({ url }) => url));
  });

  it('should create nothing and write nothing after safe mode’s stop lands during a rebuild', async () => {
    const doubles = createCacheStorage();
    const caching = createCachingStop(new IDBFactory());
    const batchStop = new AbortController();
    const { check, fetched } = startCheck(doubles, {
      gate: caching.write,
      mayWrite: () => !caching.isStopped(),
      stop: batchStop.signal,
      hold: new Set(['/assets/boot.js']),
    });
    const running = check();
    await vi.waitFor(() => {
      expect(fetched).toContain('/assets/boot.js');
    });
    // The page's stop: the batch ends, the stop waits for every write under way, then the page sweeps.
    batchStop.abort();
    await caching.stop();
    const putsAtAck = doubles.puts.length;
    await Promise.all(Array.from(doubles.stores.keys(), async (name) => doubles.storage.delete(name)));
    await running;
    expect(doubles.puts.length).toBe(putsAtAck);
    expect([...doubles.stores.keys()]).toStrictEqual([]);
  });

  it('should write no list and no pointer for a worker no longer activated, and neither for build 0', async () => {
    const replaced = createCacheStorage();
    await startCheck(replaced, { isActivated: () => false }).check();
    expect([...replaced.stores.keys()]).toStrictEqual([]);

    const unstamped = createCacheStorage();
    await startCheck(unstamped, { buildId: 0 }).check();
    const versions = await unstamped.storage.open(versionsName);
    await expect(readVersionList(versions, origin, 0)).resolves.toBeUndefined();
    await expect(readVersionPointers(versions, origin)).resolves.toStrictEqual({});
    expect(await precachedKeysSorted(unstamped)).toStrictEqual(boot.map(({ cacheKey }) => cacheKey).toSorted());
  });

  it('should finish at the next start a rebuild cut after it created the caches, and fetch nothing once the record and the boot tier are stored', async () => {
    const doubles = createCacheStorage();
    // Cut: the worker stopped during the boot tier, after the caches were created and before the record.
    const first = startCheck(doubles, { hold: new Set(['/assets/boot.js']) });
    void first.check();
    await vi.waitFor(() => {
      expect(first.fetched).toContain('/assets/boot.js');
    });
    const versions = await doubles.storage.open(versionsName);
    await expect(readBootTierStored(versions, origin, buildId)).resolves.toBeUndefined();

    const next = startCheck(doubles);
    await next.check();
    await expect(readBootTierStored(versions, origin, buildId)).resolves.toBe('rebuild-nonce');
    expect(await precachedKeysSorted(doubles)).toStrictEqual(boot.map(({ cacheKey }) => cacheKey).toSorted());

    const third = startCheck(doubles);
    await third.check();
    expect(third.fetched).toStrictEqual([]);
  });

  it('should delete the install’s records first when only the precache is gone, so a cut rebuild resumes; and a rebuild cut before its pointer has it after the next start', async () => {
    const doubles = createCacheStorage();
    const versions = await doubles.storage.open(versionsName);
    await versions.put(versionRecordKeys.bootTierStored(origin, buildId), Response.json({ nonce: 'install' }));
    await versions.put(versionRecordKeys.whole(origin, buildId), Response.json({ superseded: [] }));
    await versions.put(recordKey(origin, activeVersionPath), new Response(String(buildId)));
    const first = startCheck(doubles, { hold: new Set(['/assets/boot.js']) });
    void first.check();
    await vi.waitFor(() => {
      expect(first.fetched).toContain('/assets/boot.js');
    });
    await expect(readBootTierStored(versions, origin, buildId)).resolves.toBeUndefined();
    await expect(readVersionWhole(versions, origin, buildId)).resolves.toBeUndefined();
    await startCheck(doubles).check();
    await expect(readBootTierStored(versions, origin, buildId)).resolves.toBe('rebuild-nonce');

    const cut = createCacheStorage();
    cut.hang.add(recordKey(origin, activeVersionPath));
    void startCheck(cut).check();
    await vi.waitFor(async () => {
      await expect(readVersionList(await cut.storage.open(versionsName), origin, buildId)).resolves.toBeDefined();
    });
    cut.hang.clear();
    await startCheck(cut).check();
    const cutVersions = await cut.storage.open(versionsName);
    await expect(readVersionPointers(cutVersions, origin)).resolves.toStrictEqual({ active: buildId });
    await expect(readVersionList(cutVersions, origin, buildId)).resolves.toHaveLength(catalogue.length);
  });
});

/** The version records a worker start reads and writes through the fill, kept across worker starts. */
const createRecords = (options: Readonly<{ refuseFillWrites?: number }> = {}) => {
  const state = new Map<string, Response>();
  let refusals = options.refuseFillWrites ?? 0;
  const cache = {
    match: async (key: string) => state.get(key)?.clone(),
  };
  const fillKey = `${origin}/__tau/fill/${String(buildId)}`;
  const deps: Partial<FillDeps> = {
    readWhole: async () => readVersionWhole(cache, origin, buildId),
    readSettled: async () => readVersionSettled(cache, origin, buildId),
    readFillRecord: async () => readFillRecord(cache, origin, buildId),
    updateFillRecord: createFillRecordUpdates({
      read: async () => readFillRecord(cache, origin, buildId),
      write: async (record) => {
        if (refusals > 0) {
          refusals -= 1;
          throw new DOMException('full', 'QuotaExceededError');
        }
        state.set(fillKey, Response.json(record));
        return 'stored';
      },
    }),
    recordWhole: async (superseded, unserved) => {
      state.set(`${origin}/__tau/whole/${String(buildId)}`, Response.json({ superseded, unserved }));
      return true;
    },
    recordSettled: async (settled) => {
      state.set(`${origin}/__tau/settled/${String(buildId)}`, Response.json({ ...settled, shells: true }));
    },
    clearSettled: async () => {
      state.delete(`${origin}/__tau/settled/${String(buildId)}`);
    },
  };
  return { state, cache, deps, fillRecord: async () => readFillRecord(cache, origin, buildId) };
};

const day = 24 * 60 * 60 * 1000;

describe('skips that last (OW8)', () => {
  it('should fetch nothing at a new worker start after a quota stop until the estimate frees the batch’s bytes', async () => {
    const records = createRecords();
    const quota = 4 * headroomMinimumBytes;
    const storage = { usage: 1000 };
    const entries = [entry('/assets/a.js'), entry('/assets/b.js')];
    const stopped = createFillHarness(entries, {
      ...records.deps,
      estimate: async () => ({ quota, usage: storage.usage }),
      openWriter: async () => async () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    });
    await expect(stopped.fill()).resolves.toStrictEqual({ result: 'stopped' });
    await expect(records.fillRecord()).resolves.toMatchObject({ quota: { usage: 1000, at: 0 } });

    const restarted = createFillHarness(entries, {
      ...records.deps,
      estimate: async () => ({ quota, usage: storage.usage }),
      at: 60_000,
    });
    await expect(restarted.fill()).resolves.toStrictEqual({ result: 'stopped' });
    expect(restarted.network.fetched).toStrictEqual([]);

    // The two entries' twenty bytes are free again.
    storage.usage = 980;
    const freed = createFillHarness(entries, {
      ...records.deps,
      estimate: async () => ({ quota, usage: storage.usage }),
      at: 120_000,
    });
    await expect(freed.fill()).resolves.toStrictEqual({ result: 'stored', stored: 2 });
    await expect(records.fillRecord()).resolves.not.toHaveProperty('quota');
  });

  it('should delete entries the batch stored, newest first, until the quota stop’s record is written', async () => {
    const records = createRecords({ refuseFillWrites: 2 });
    const stored = new Set<string>();
    const removeStored = vi.fn(async (cacheKey: string) => {
      stored.delete(cacheKey);
    });
    const entries = [entry('/assets/a.js'), entry('/assets/b.js'), entry('/assets/c.js'), entry('/assets/d.js')];
    const harness = createFillHarness(entries, {
      ...records.deps,
      isStored: (cacheKey) => stored.has(cacheKey),
      removeStored,
      estimate: async () => ({ quota: 4 * headroomMinimumBytes, usage: 5000 }),
      openWriter: async () => async (cacheKey) => {
        if (cacheKey.endsWith('/assets/d.js')) {
          throw new DOMException('full', 'QuotaExceededError');
        }
        stored.add(cacheKey);
        return 'stored';
      },
      batchEntries: 4,
    });
    // The batch stores a, b and c, in that order, before d's write is refused.
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stopped' });
    expect(removeStored.mock.calls.map(([key]) => key)).toStrictEqual([
      `${origin}/assets/c.js`,
      `${origin}/assets/b.js`,
    ]);
    await expect(records.fillRecord()).resolves.toMatchObject({ quota: { usage: 5000 } });
    expect([...stored]).toStrictEqual([`${origin}/assets/a.js`]);
  });

  it('should not fetch a slow entry again within 24 hours across a restart', async () => {
    const records = createRecords();
    const entries = [entry('/assets/slow.js'), entry('/assets/b.js')];
    const harness = createFillHarness(entries, {
      ...records.deps,
      behaviours: { '/assets/slow.js': 'hold', '/assets/b.js': 'hold' },
    });
    for (let batch = 0; batch < 3; batch += 1) {
      const answer = harness.fill();
      // oxlint-disable-next-line eslint/no-await-in-loop -- the batch starts its fetches before the clock moves.
      await settle();
      // oxlint-disable-next-line eslint/no-await-in-loop -- each batch reaches its abort bound before the next starts.
      await harness.clock.advance(fillAbortAfter);
      // oxlint-disable-next-line eslint/no-await-in-loop -- each batch is answered before the next starts.
      await answer;
    }
    expect(harness.tracker.skipReason('/assets/slow.js')).toBe('slow');

    const restarted = createFillHarness(entries, { ...records.deps, at: day - 1 });
    await expect(restarted.fill()).resolves.toStrictEqual({ result: 'stored', stored: 1 });
    expect(restarted.network.fetched).toStrictEqual(['/assets/b.js']);

    const nextDay = createFillHarness(entries, { ...records.deps, at: 3 * fillAbortAfter + day });
    await nextDay.fill();
    expect(nextDay.network.fetched).toContain('/assets/slow.js');
  });

  it('should make an entry slow at its fifth failed body across restarts, answer nothing-storable, and clear a stored entry’s count', async () => {
    const records = createRecords();
    const warm = entry('/warm.json', 'S2', { revision: fileRevision });
    const answers: unknown[] = [];
    for (let start = 0; start < 5; start += 1) {
      const harness = createFillHarness([warm], {
        ...records.deps,
        behaviours: { '/warm.json': 'body' },
        at: start * 60_000,
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- one worker start after another.
      answers.push(await harness.fill());
    }
    expect(answers).toStrictEqual([
      { result: 'network' },
      { result: 'network' },
      { result: 'network' },
      { result: 'network' },
      { result: 'nothing-storable' },
    ]);
    const later = createFillHarness([warm], { ...records.deps, at: 10 * 60_000 });
    await expect(later.fill()).resolves.toStrictEqual({ result: 'nothing-storable' });
    expect(later.network.fetched).toStrictEqual([]);

    const counted = createRecords();
    const failing = createFillHarness([warm], { ...counted.deps, behaviours: { '/warm.json': 'body' } });
    await failing.fill();
    await expect(counted.fillRecord()).resolves.toMatchObject({
      bodyFailures: [{ url: '/warm.json', count: 1 }],
    });
    const served = createFillHarness([warm], { ...counted.deps, at: 60_000 });
    await expect(served.fill()).resolves.toStrictEqual({ result: 'stored', stored: 1 });
    await expect(counted.fillRecord()).resolves.toMatchObject({ bodyFailures: [] });
  });
});

describe('only a digest mismatch is final (OW8, item 4)', () => {
  const mismatched = entry('/warm.json', 'S2', { revision: '0'.repeat(32) });
  const unserved = entry('/icon.png', 'S2', { revision: fileRevision });
  const hashed = entry('/assets/a.js');

  const restartWithWhole = (behaviours: Record<string, Behaviour>) => {
    const records = createRecords();
    records.state.set(
      `${origin}/__tau/whole/${String(buildId)}`,
      Response.json({ superseded: [mismatched.url, unserved.url], unserved: [unserved.url] }),
    );
    const stored = new Set([hashed.cacheKey]);
    const harness = createFillHarness([mismatched, unserved, hashed], {
      ...records.deps,
      behaviours,
      isStored: (cacheKey) => stored.has(cacheKey),
      openWriter: async () => async (cacheKey) => {
        stored.add(cacheKey);
        return 'stored';
      },
    });
    return { records, harness };
  };

  it('should fetch only the unserved entry once at a restart, store it and leave it out of the rewritten record', async () => {
    const { records, harness } = restartWithWhole({});
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stored', stored: 1 });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'whole' });
    expect(harness.network.fetched).toStrictEqual([unserved.url]);
    await expect(readVersionWhole(records.cache, origin, buildId)).resolves.toStrictEqual({
      superseded: [mismatched.url],
      unserved: [],
    });
  });

  it('should keep an unserved entry answered an error again, and fetch neither at a second request', async () => {
    const { records, harness } = restartWithWhole({ [unserved.url]: 'not-found' });
    await harness.fill();
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'whole' });
    expect(harness.network.fetched).toStrictEqual([unserved.url]);
    await expect(readVersionWhole(records.cache, origin, buildId)).resolves.toStrictEqual({
      superseded: [mismatched.url, unserved.url],
      unserved: [unserved.url],
    });
  });
});

describe('a batch in hand while an update waits (OW8, item 7; H5)', () => {
  it('should start no further fetch once an update waits, store what was in flight and answer stored; the next request is stopped', async () => {
    const waiting = { now: false };
    const urls = Array.from({ length: 8 }, (_, index) => `/assets/f${String(index)}.js`);
    const behaviours = Object.fromEntries(
      urls.map((url, index): [string, Behaviour] => [url, index < 6 ? { after: 1000 } : 'ok']),
    );
    const harness = createFillHarness(
      urls.map((url) => entry(url)),
      { behaviours, isUpdateWaiting: () => waiting.now },
    );
    const answer = harness.fill();
    await settle();
    waiting.now = true;
    await harness.clock.advance(1000);
    await expect(answer).resolves.toStrictEqual({ result: 'stored', stored: 6 });
    expect(harness.network.fetched).toHaveLength(6);
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stopped' });
  });
});

describe('the whole record’s write (OW8, item 6)', () => {
  it('should try a refused whole-record write again at the next request', async () => {
    const recordWhole = vi.fn<FillDeps['recordWhole']>().mockResolvedValueOnce(false).mockResolvedValue(true);
    const harness = createFillHarness([entry('/assets/a.js')], { recordWhole });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stored', stored: 1 });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'whole' });
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'whole' });
    expect(recordWhole).toHaveBeenCalledTimes(2);
  });
});

describe('wants: pack files a page loaded that the HTTP cache did not keep (KA5a)', () => {
  const minutes = 60 * 1000;
  const start = 10 * 60 * minutes;
  const wanted = `${origin}/assets/kernel-a.wasm`;
  const witness = async (): Promise<boolean> => true;

  /** The pack store's wants as the fill reads them: pending ones, each URL's listed size, and their ends. */
  const listedWanted: Readonly<Record<string, number>> = { [wanted]: 10 };
  const createWants = (pending: readonly FillWant[], listed = listedWanted) => {
    const wants = new Map(pending.map((want) => [want.url, want]));
    const dropped = new Map<string, string>();
    const stored: string[] = [];
    const removed: string[] = [];
    const deps: FillWants = {
      read: async () => [...wants.values()],
      listedBytes: (url) => listed[url],
      remove: async (url) => {
        wants.delete(url);
        removed.push(url);
      },
      drop: async (url, reason) => {
        wants.delete(url);
        dropped.set(url, reason);
      },
      store: async (url) => {
        stored.push(url);
        return 'stored';
      },
    };
    return { deps, wants, dropped, stored, removed };
  };

  it.each([
    // A strike is a fetch and its retry, in each of two batches.
    { reason: 'refused', behaviour: 'not-found', tries: 2, fetches: 2 },
    { reason: 'blocked', behaviour: 'network', tries: 2, fetches: 4 },
    { reason: 'slow', behaviour: 'body', tries: 5, fetches: 5 },
  ] as const)(
    'should drop a want classed $reason, then answer as the catalogue stands',
    async ({ reason, behaviour, tries, fetches }) => {
      const wants = createWants([{ url: wanted, at: start - 5 * minutes }]);
      const report = vi.fn(async () => undefined);
      const harness = createFillHarness([], {
        at: start,
        behaviours: { [wanted]: behaviour },
        witness,
        report,
        wants: wants.deps,
      });
      for (let batch = 0; batch < tries; batch += 1) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- each batch is answered before the next starts.
        await harness.fill();
      }

      expect(wants.dropped.get(wanted)).toBe(reason);
      expect(report).toHaveBeenCalledWith('first-use', { outcome: 'dropped', path: '/assets/kernel-a.wasm', reason });
      await expect(harness.fill()).resolves.toStrictEqual({ result: 'whole' });
      expect(harness.recordWhole).toHaveBeenCalledWith([], []);
      expect(harness.network.fetched.filter((url) => url === wanted)).toHaveLength(fetches);
    },
  );

  it('should list no want in the settled record of a catalogue that settles beside one', async () => {
    const wants = createWants([{ url: wanted, at: start - 5 * minutes }]);
    const recordSettled = vi.fn(async () => undefined);
    const harness = createFillHarness([entry('/assets/gone.js')], {
      at: start,
      behaviours: { '/assets/gone.js': 'not-found', [wanted]: 'not-found' },
      recordSettled,
      wants: wants.deps,
    });
    await harness.fill();
    await harness.fill();
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'settled' });
    expect(wants.dropped.get(wanted)).toBe('refused');
    expect(recordSettled).toHaveBeenLastCalledWith({
      missing: [{ url: '/assets/gone.js', reason: 'refused' }],
      superseded: [],
      unserved: [],
    });
  });

  it('should leave out a want that does not fit the headroom and store the catalogue entries that fit', async () => {
    const quota = 4000 * 1024 * 1024;
    const small = `${origin}/assets/small-b.wasm`;
    const wants = createWants(
      [
        { url: wanted, at: start - 5 * minutes },
        { url: small, at: start - 5 * minutes },
      ],
      { [wanted]: quota, [small]: 10 },
    );
    const harness = createFillHarness([entry('/assets/a.js'), entry('/assets/b.js')], {
      at: start,
      estimate: async () => ({ quota, usage: 0 }),
      wants: wants.deps,
    });

    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stored', stored: 3 });
    expect(harness.network.fetched).toStrictEqual([small, '/assets/a.js', '/assets/b.js']);
    expect(wants.wants.has(wanted)).toBe(true);
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'whole' });
  });

  it('should fetch wants before catalogue entries, none under a hold, and answer stored for a whole catalogue’s want', async () => {
    const wants = createWants([{ url: wanted, at: start - 5 * minutes }]);
    const harness = createFillHarness([entry('/assets/a.js')], { at: start, wants: wants.deps });
    harness.holds.until = start + minutes;
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'held', until: start + minutes });
    expect(harness.network.fetched).toStrictEqual([]);

    harness.holds.until = undefined;
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stored', stored: 2 });
    expect(harness.network.fetched).toStrictEqual([wanted, '/assets/a.js']);
    expect(wants.stored).toStrictEqual([wanted]);
    expect(wants.removed).toStrictEqual([wanted]);

    // A whole catalogue: a want of age runs a batch of its own, answered stored, not whole.
    const later = createWants([{ url: wanted, at: start - 5 * minutes }]);
    const whole = createFillHarness([], { at: start, wants: later.deps });
    await expect(whole.fill()).resolves.toStrictEqual({ result: 'stored', stored: 1 });
    await expect(whole.fill()).resolves.toStrictEqual({ result: 'whole' });
  });

  it('should hold a want younger than two minutes, fetch it once of age, and take it from the HTTP cache', async () => {
    const wants = createWants([{ url: wanted, at: start - 30_000 }]);
    const requests: RequestCache[] = [];
    const harness = createFillHarness([], {
      at: start,
      wants: wants.deps,
      fetchEntry: async (target, signal) =>
        fetchCatalogueFile(
          async (request) => {
            requests.push(request.cache);
            return request.cache === 'only-if-cached' ? new Response('file') : Response.error();
          },
          { origin, entry: target },
          signal,
        ),
    });

    await expect(harness.fill()).resolves.toStrictEqual({ result: 'held', until: start + 90_000 });
    expect(requests).toStrictEqual([]);
    await harness.clock.advance(90_000);
    await expect(harness.fill()).resolves.toStrictEqual({ result: 'stored', stored: 1 });
    expect(requests).toStrictEqual(['only-if-cached']);
    expect(wants.stored).toStrictEqual([wanted]);
  });

  it('should answer network for a whole catalogue’s want the network rejects, and whole for one that does not fit', async () => {
    const rejected = createWants([{ url: wanted, at: start - 5 * minutes }]);
    const offline = createFillHarness([], { at: start, behaviours: { [wanted]: 'network' }, wants: rejected.deps });
    await expect(offline.fill()).resolves.toStrictEqual({ result: 'network' });
    expect(rejected.wants.has(wanted)).toBe(true);

    const quota = 4000 * 1024 * 1024;
    const large = createWants([{ url: wanted, at: start - 5 * minutes }], { [wanted]: quota });
    const full = createFillHarness([], {
      at: start,
      estimate: async () => ({ quota, usage: 0 }),
      wants: large.deps,
    });
    await expect(full.fill()).resolves.toStrictEqual({ result: 'whole' });
    expect(full.network.fetched).toStrictEqual([]);
  });

  /* D1: the version-state answer and the fill judge a recorded quota stop on one batch, picked by one function: the
   * catalogue part as the answer picks it (a want takes its slot from the end, within the batch's size), with the wants
   * beside it, and the stop judged on the catalogue part. */
  const megabyte = 1024 * 1024;
  it.each([
    { name: 'holds', freed: 5, catalogue: [1, 1, 1, 1, 1, 1, 1, 1], want: 40, size: undefined, holds: true },
    {
      name: 'lifts despite a large want',
      freed: 10,
      catalogue: [1, 1, 1, 1, 1, 1, 1, 1],
      want: 40,
      size: undefined,
      holds: false,
    },
    {
      name: 'lifts on the catalogue part the want leaves',
      freed: 5,
      catalogue: [1, 9],
      want: 1,
      size: 2,
      holds: false,
    },
  ])(
    'should name the quota stop in the version-state answer exactly when the fill holds it, with a want present ($name)',
    async ({ freed, catalogue, want, size, holds }) => {
      const stopUsage = 10_000 * megabyte;
      const quotaStop = { usage: stopUsage, at: start - 60 * minutes };
      const estimate = async () => ({ quota: 100_000 * megabyte, usage: stopUsage - freed * megabyte });
      const entries = catalogue.map((bytes, index) =>
        entry(`/assets/c${String(index)}.js`, 'S1', { bytes: bytes * megabyte }),
      );
      const wants = createWants([{ url: wanted, at: start - 5 * minutes }], { [wanted]: want * megabyte });

      const records = createRecords();
      records.state.set(
        `${origin}/__tau/fill/${String(buildId)}`,
        Response.json({ quota: quotaStop, slow: [], bodyFailures: [] }),
      );
      const harness = createFillHarness(entries, {
        ...records.deps,
        at: start,
        estimate,
        wants: wants.deps,
        ...(size === undefined ? {} : { batchEntries: size }),
      });
      const filled = await harness.fill();

      const answer = await readVersionState(
        undefined,
        entries.map((item) => [item.url, item.cacheKey, item.bytes] as const),
        {
          buildId,
          quotaStop: { stop: quotaStop, now: start },
          headroom: {
            order: entries,
            isSkipped: () => false,
            estimate,
            wanted: async () => [{ url: wanted, cacheKey: wanted, group: 'S4', bytes: want * megabyte }],
            ...(size === undefined ? {} : { size }),
          },
        },
      );

      expect({ fill: filled.result, cause: answer.cause }).toStrictEqual(
        holds ? { fill: 'stopped', cause: 'quota' } : { fill: 'stored', cause: undefined },
      );
    },
  );
});
