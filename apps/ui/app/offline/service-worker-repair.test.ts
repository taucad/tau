import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createRepair,
  matchesIntegrity,
  repairAbortAfter,
  repairRecordLimit,
  repairRetryAfter,
} from '#offline/service-worker-repair.js';
import type { RepairDeps, RepairRecord } from '#offline/service-worker-repair.js';
import { blobKey, kernelBlobCacheName, kernelPackStoreLockName } from '#offline/kernel-pack-store.js';

const origin = 'https://tau.new';
const url = `${origin}/assets/draco_decoder_gltf-Dy0AidmB.wasm`;
const precacheName = 'tau-precache-v3-test';
const right = Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const wrong = Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x01]);
const integrityOf = (bytes: Uint8Array<ArrayBuffer>): string =>
  `sha384-${createHash('sha384').update(bytes).digest('base64')}`;
const integrity = integrityOf(right);
const wasmResponse = (bytes: Uint8Array<ArrayBuffer>, init: ResponseInit = {}): Response =>
  new Response(Uint8Array.from(bytes), {
    status: 200,
    headers: { 'content-type': 'application/wasm' },
    ...init,
  });

/** Cache Storage in memory, as far as the module reads and writes it: the bytes of each entry, by cache and key. */
const createCaches = (): {
  caches: RepairDeps['caches'];
  entries: Map<string, Map<string, Uint8Array<ArrayBuffer>>>;
  opened: string[];
} => {
  const entries = new Map<string, Map<string, Uint8Array<ArrayBuffer>>>();
  const opened: string[] = [];
  const cacheFor = (name: string): Cache => {
    const store = entries.get(name) ?? new Map<string, Uint8Array<ArrayBuffer>>();
    entries.set(name, store);
    return {
      put: async (key: string, response: Response) => {
        store.set(key, new Uint8Array(await response.arrayBuffer()));
      },
      match: async (key: string) => {
        const bytes = store.get(key);
        return bytes === undefined ? undefined : wasmResponse(bytes);
      },
    } as unknown as Cache;
  };
  return {
    entries,
    opened,
    caches: {
      has: async (name) => entries.has(name),
      open: async (name) => {
        opened.push(name);
        return cacheFor(name);
      },
      match: async (key, options) => {
        const bytes = entries.get(options?.cacheName ?? '')?.get(key instanceof Request ? key.url : key.toString());
        return bytes === undefined ? undefined : wasmResponse(bytes);
      },
    },
  };
};

/** A clock whose timers run when the test moves it on. */
const createClock = (): { clock: RepairDeps['clock']; advance: (ms: number) => void; time: { now: number } } => {
  const time = { now: 1_000_000 };
  const timers = new Set<{ at: number; run: () => void }>();
  return {
    time,
    clock: {
      now: () => time.now,
      setTimer: (milliseconds, run) => {
        const timer = { at: time.now + milliseconds, run };
        timers.add(timer);
        return () => {
          timers.delete(timer);
        };
      },
    },
    advance: (ms) => {
      time.now += ms;
      for (const timer of timers) {
        if (timer.at <= time.now) {
          timers.delete(timer);
          timer.run();
        }
      }
    },
  };
};

type Harness = Readonly<{
  repair: ReturnType<typeof createRepair>;
  deps: RepairDeps;
  entries: Map<string, Map<string, Uint8Array<ArrayBuffer>>>;
  opened: string[];
  record: { current: RepairRecord };
  fetchFile: ReturnType<typeof vi.fn>;
  report: ReturnType<typeof vi.fn>;
  locks: ReturnType<typeof vi.fn>;
  advance: (ms: number) => void;
  time: { now: number };
  stop: AbortController;
  state: { mayWrite: boolean; mayStart: boolean };
}>;

const setUp = (
  options: Readonly<{
    stored?: Uint8Array<ArrayBuffer>;
    fetchFile?: (input: string, init: RequestInit) => Promise<Response>;
  }> = {},
): Harness => {
  const { caches, entries, opened } = createCaches();
  const stored = options.stored ?? wrong;
  entries.set(precacheName, new Map([[url, Uint8Array.from(stored)]]));
  const { clock, advance, time } = createClock();
  const empty: RepairRecord = { repairs: [] };
  const record = { current: empty };
  const state = { mayWrite: true, mayStart: true };
  const stop = new AbortController();
  const fetchFile = vi.fn(options.fetchFile ?? (async () => wasmResponse(right)));
  const report = vi.fn(async () => undefined);
  const locks = vi.fn(async (_name: string, _options: LockOptions, run: () => Promise<void>) => run());
  const deps: RepairDeps = {
    origin,
    precacheName,
    caches,
    locks: { request: locks as unknown as LockManager['request'] },
    mayStart: () => state.mayStart,
    mayWrite: () => state.mayWrite,
    gate: async (write) => write(),
    openPrecacheWriter: async () =>
      (await caches.has(precacheName))
        ? async (key, response) => {
            if (!state.mayWrite) {
              return 'stopped';
            }
            entries.get(precacheName)?.set(key, new Uint8Array(await response.arrayBuffer()));
            return 'stored';
          }
        : undefined,
    fetchFile,
    readRecord: async () => record.current,
    writeRecord: async (next) => {
      record.current = next;
      return 'stored';
    },
    report,
    clock,
    stop: stop.signal,
  };
  return {
    repair: createRepair(deps),
    deps,
    entries,
    opened,
    record,
    fetchFile,
    report,
    locks,
    advance,
    time,
    stop,
    state,
  };
};

const precacheCopy = { kind: 'precache', key: url } as const;
const storedBytes = (harness: Harness): Uint8Array<ArrayBuffer> | undefined =>
  harness.entries.get(precacheName)?.get(url);

describe('the integrity check', () => {
  it('should pass bytes whose digest a token names and fail any other', async () => {
    expect(await matchesIntegrity(Uint8Array.from(right).buffer, integrity)).toBe(true);
    expect(await matchesIntegrity(Uint8Array.from(wrong).buffer, integrity)).toBe(false);
    expect(await matchesIntegrity(Uint8Array.from(right).buffer, `${integrityOf(wrong)} ${integrity}`)).toBe(true);
  });

  it('should read only the strongest algorithm a value names, and nothing from a value with no valid token', async () => {
    const sha256 = `sha256-${createHash('sha256').update(right).digest('base64')}`;
    // A sha384 token that fails outranks a sha256 token that passes, as the browser reads it.
    expect(await matchesIntegrity(Uint8Array.from(right).buffer, `${sha256} ${integrityOf(wrong)}`)).toBe(false);
    expect(await matchesIntegrity(Uint8Array.from(right).buffer, sha256)).toBe(true);
    expect(await matchesIntegrity(Uint8Array.from(right).buffer, '')).toBeUndefined();
    expect(await matchesIntegrity(Uint8Array.from(right).buffer, 'md5-abc')).toBeUndefined();
  });
});

describe('the replacement of a stored wasm that fails its integrity (OW11)', () => {
  it('should download nothing when the stored copy passes, and should not check that URL again in this start', async () => {
    const harness = setUp({ stored: right });

    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('intact');
    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('checked');
    expect(harness.fetchFile).not.toHaveBeenCalled();
    expect(harness.record.current.repairs).toStrictEqual([]);
  });

  it('should start nothing for a request that carries no integrity', async () => {
    const harness = setUp();

    expect(await harness.repair.check({ url, integrity: '', copy: precacheCopy })).toBe('no-integrity');
    expect(harness.fetchFile).not.toHaveBeenCalled();
    expect(storedBytes(harness)).toStrictEqual(wrong);
  });

  it('should replace a copy that fails, fetching past every cache with no credentials, and record and report it', async () => {
    const harness = setUp();

    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('replaced');
    expect(storedBytes(harness)).toStrictEqual(right);
    expect(harness.fetchFile).toHaveBeenCalledTimes(1);
    expect(harness.fetchFile.mock.calls[0]?.[1]).toMatchObject({ cache: 'no-store', credentials: 'omit' });
    expect(harness.record.current.repairs).toStrictEqual([{ url, at: harness.time.now }]);
    expect(harness.report).toHaveBeenCalledWith('repair', {
      outcome: 'replaced',
      path: '/assets/draco_decoder_gltf-Dy0AidmB.wasm',
    });
  });

  it('should not store fetched bytes that fail the request’s integrity, and should record the attempt', async () => {
    const harness = setUp({ fetchFile: async () => wasmResponse(wrong) });

    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('mismatch');
    expect(storedBytes(harness)).toStrictEqual(wrong);
    expect(harness.record.current.repairs).toStrictEqual([{ url, at: harness.time.now }]);
  });

  it('should not store an HTML answer or one that is not a 200, and should record the attempt', async () => {
    const html = setUp({
      fetchFile: async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }),
    });
    expect(await html.repair.check({ url, integrity, copy: precacheCopy })).toBe('refused');
    expect(storedBytes(html)).toStrictEqual(wrong);
    expect(html.record.current.repairs).toHaveLength(1);

    const missing = setUp({ fetchFile: async () => new Response('', { status: 404 }) });
    expect(await missing.repair.check({ url, integrity, copy: precacheCopy })).toBe('refused');
    expect(missing.record.current.repairs).toHaveLength(1);
  });

  it('should check a non-hashed entry’s fetched bytes against its revision too', async () => {
    const key = `${url}?__WB_REVISION__=0123456789abcdef0123456789abcdef`;
    const harness = setUp();
    harness.entries.set(precacheName, new Map([[key, Uint8Array.from(wrong)]]));

    expect(await harness.repair.check({ url, integrity, copy: { kind: 'precache', key } })).toBe('mismatch');
    expect(harness.entries.get(precacheName)?.get(key)).toStrictEqual(wrong);
  });

  it('should start nothing for a wasm the worker does not hold', async () => {
    const harness = setUp();
    harness.entries.get(precacheName)?.clear();

    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('not-held');
    expect(harness.fetchFile).not.toHaveBeenCalled();
  });

  it('should start no second check or replacement of a URL while one runs', async () => {
    let answer: (response: Response) => void = () => undefined;
    const harness = setUp({
      fetchFile: async () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });

    const first = harness.repair.check({ url, integrity, copy: precacheCopy });
    await vi.waitFor(() => {
      expect(harness.fetchFile).toHaveBeenCalledTimes(1);
    });
    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('busy');
    answer(wasmResponse(right));
    expect(await first).toBe('replaced');
    expect(harness.fetchFile).toHaveBeenCalledTimes(1);
  });

  it('should not repeat a replacement that ended with an HTTP answer for that URL within 24 hours', async () => {
    const harness = setUp({ fetchFile: async () => wasmResponse(wrong) });

    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('mismatch');
    harness.advance(repairRetryAfter - 1);
    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('recent');
    expect(harness.fetchFile).toHaveBeenCalledTimes(1);
    harness.advance(1);
    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('mismatch');
    expect(harness.fetchFile).toHaveBeenCalledTimes(2);
    expect(harness.record.current.repairs).toStrictEqual([{ url, at: harness.time.now }]);
  });

  it('should abort a replacement at the 150 s bound, and record it so it is not repeated within 24 hours', async () => {
    const harness = setUp({
      fetchFile: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    });

    const running = harness.repair.check({ url, integrity, copy: precacheCopy });
    await vi.waitFor(() => {
      expect(harness.fetchFile).toHaveBeenCalledTimes(1);
    });
    harness.advance(repairAbortAfter - 1);
    expect(harness.fetchFile.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    harness.advance(1);
    expect(await running).toBe('aborted');
    expect(storedBytes(harness)).toStrictEqual(wrong);
    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('recent');
  });

  it('should not record a replacement whose fetch rejected, so the next such request tries again', async () => {
    const harness = setUp({
      fetchFile: async () => {
        throw new TypeError('Failed to fetch');
      },
    });

    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('rejected');
    expect(harness.record.current.repairs).toStrictEqual([]);
    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('rejected');
    expect(harness.fetchFile).toHaveBeenCalledTimes(2);
    expect(harness.report).not.toHaveBeenCalled();
  });

  it('should end a running fetch on the worker’s stop, and write and record nothing', async () => {
    const harness = setUp({
      fetchFile: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    });

    const running = harness.repair.check({ url, integrity, copy: precacheCopy });
    await vi.waitFor(() => {
      expect(harness.fetchFile).toHaveBeenCalledTimes(1);
    });
    harness.stop.abort();
    expect(await running).toBe('stopped');
    expect(storedBytes(harness)).toStrictEqual(wrong);
    expect(harness.record.current.repairs).toStrictEqual([]);
  });

  it('should start nothing in a stopped or not activated worker, and open no cache', async () => {
    const harness = setUp();
    harness.state.mayStart = false;

    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('skipped');
    expect(harness.fetchFile).not.toHaveBeenCalled();
    expect(harness.opened).toStrictEqual([]);
  });

  it('should write nothing when the worker is stopped or replaced during the replacement, and create no cache', async () => {
    const harness = setUp({
      fetchFile: async () => {
        harness.state.mayWrite = false;
        return wasmResponse(right);
      },
    });

    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('stopped');
    expect(storedBytes(harness)).toStrictEqual(wrong);
    expect(harness.opened).toStrictEqual([]);
  });

  it('should open no precache when it is gone, and write nothing', async () => {
    const harness = setUp();
    const original = harness.deps.caches.match;
    // The copy was read, then the precache was swept under the worker.
    harness.deps.caches.match = async (key, options) => {
      const found = await original(key, options);
      harness.entries.delete(precacheName);
      return found;
    };

    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('stopped');
    expect(harness.entries.has(precacheName)).toBe(false);
    expect(harness.opened).toStrictEqual([]);
  });

  it('should replace a pack blob that fails, under the store lock held shared, by its digest key', async () => {
    const harness = setUp();
    const key = blobKey(integrity, origin);
    harness.entries.set(kernelBlobCacheName, new Map([[key, Uint8Array.from(wrong)]]));
    const route = { key, integrity, byteLength: right.byteLength, contentType: 'application/wasm' };

    expect(await harness.repair.check({ url, integrity, copy: { kind: 'blob', route } })).toBe('replaced');
    expect(harness.entries.get(kernelBlobCacheName)?.get(key)).toStrictEqual(right);
    expect(harness.locks).toHaveBeenCalledWith(kernelPackStoreLockName, { mode: 'shared' }, expect.any(Function));
  });

  it('should not store a pack file whose fetched bytes differ from the listed length or digest', async () => {
    const harness = setUp();
    const key = blobKey(integrity, origin);
    harness.entries.set(kernelBlobCacheName, new Map([[key, Uint8Array.from(wrong)]]));
    const route = { key, integrity, byteLength: right.byteLength + 1, contentType: 'application/wasm' };

    expect(await harness.repair.check({ url, integrity, copy: { kind: 'blob', route } })).toBe('mismatch');
    expect(harness.entries.get(kernelBlobCacheName)?.get(key)).toStrictEqual(wrong);
  });

  it('should keep at most 50 URLs in its record, the oldest dropped', async () => {
    const harness = setUp({ fetchFile: async () => wasmResponse(wrong) });
    harness.record.current = {
      repairs: Array.from({ length: repairRecordLimit }, (_, index) => ({
        url: `${origin}/assets/old-${String(index)}.wasm`,
        at: harness.time.now - repairRecordLimit + index,
      })),
    };

    await harness.repair.check({ url, integrity, copy: precacheCopy });
    expect(harness.record.current.repairs).toHaveLength(repairRecordLimit);
    expect(harness.record.current.repairs[0]?.url).toBe(`${origin}/assets/old-1.wasm`);
    expect(harness.record.current.repairs.at(-1)).toStrictEqual({ url, at: harness.time.now });
  });

  it('should keep the 24-hour cooldown in this worker start when its record’s write is refused', async () => {
    const harness = setUp({ fetchFile: async () => wasmResponse(wrong) });
    const refusing = createRepair({
      ...harness.deps,
      writeRecord: async () => {
        throw new DOMException('quota', 'QuotaExceededError');
      },
    });

    expect(await refusing.check({ url, integrity, copy: precacheCopy })).toBe('mismatch');
    expect(harness.record.current.repairs).toStrictEqual([]);
    expect(await refusing.check({ url, integrity, copy: precacheCopy })).toBe('recent');
    expect(harness.fetchFile).toHaveBeenCalledTimes(1);
  });

  it('should start no replacement fetch when the worker stopped before it began', async () => {
    const harness = setUp();
    const stopping = createRepair({
      ...harness.deps,
      readRecord: async () => {
        // Safe mode's stop arrives while the check reads its record, before any fetch.
        harness.stop.abort();
        return { repairs: [] };
      },
    });

    expect(await stopping.check({ url, integrity, copy: precacheCopy })).toBe('stopped');
    expect(harness.fetchFile).not.toHaveBeenCalled();
    expect(storedBytes(harness)).toStrictEqual(wrong);
  });

  it('should open the precache for a replacement only under the caching gate, and not at all once stopped', async () => {
    const harness = setUp();
    const inGate = { now: false };
    const openedOutside: boolean[] = [];
    const gated = createRepair({
      ...harness.deps,
      gate: async (write) => {
        // Safe mode's stop lands while the gate is reached: nothing may open a cache from here on.
        harness.state.mayWrite = false;
        inGate.now = true;
        try {
          await write();
        } finally {
          inGate.now = false;
        }
      },
      openPrecacheWriter: async () => {
        openedOutside.push(!inGate.now);
        return harness.deps.openPrecacheWriter();
      },
    });

    expect(await gated.check({ url, integrity, copy: precacheCopy })).toBe('stopped');
    expect(openedOutside).toStrictEqual([]);
    expect(storedBytes(harness)).toStrictEqual(wrong);
  });

  it('should count a 200 whose body fails before the bound as an HTTP answer, not repeated within 24 hours', async () => {
    const failingBody = (): Response =>
      new Response(
        new ReadableStream({
          pull: (controller) => {
            controller.error(new TypeError('network error'));
          },
        }),
        { status: 200, headers: { 'content-type': 'application/wasm' } },
      );
    const harness = setUp({ fetchFile: async () => failingBody() });

    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('refused');
    expect(harness.record.current.repairs).toStrictEqual([{ url, at: harness.time.now }]);
    expect(await harness.repair.check({ url, integrity, copy: precacheCopy })).toBe('recent');
    expect(harness.fetchFile).toHaveBeenCalledTimes(1);
  });
});
