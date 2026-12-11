/**
 * The browser kernel pack store and installer (kernel asset delivery blueprint KA4, Install steps 1 to 5, garbage
 * collection, the web guarantee's re-check) against real Cache Storage, Web Locks, `crypto.subtle` and
 * `BroadcastChannel`, in Chromium, Firefox and WebKit. The server (`kernel-pack-store.vitest.browser.config.ts`) counts
 * every request per file, and can corrupt, fail or hold one.
 */
import { uint8ArrayToBase64 } from 'uint8array-extras';
import { afterEach, describe, expect, it } from 'vitest';
import { blobKey, kernelBlobCacheName, kernelStateCacheName, openKernelPackStore } from '#offline/kernel-pack-store.js';
import type {
  KernelPackEvent,
  KernelPackFile,
  KernelPackIndex,
  KernelPackStore,
  KernelPackStoreOptions,
} from '#offline/kernel-pack-store.js';
import { fixtureBase, fixtureBytes, fixtureUrl } from '#offline/kernel-pack-store.fixture.js';

const size = 4096;

/** The fixture packs: core, which every kernel requires, and two kernels. */
const packFiles = {
  core: ['esbuild', 'draco'],
  replicad: ['replicad-js', 'replicad-wasm', 'replicad-worker'],
  openscad: ['openscad-js', 'openscad-wasm'],
};

const toBase64 = (buffer: ArrayBuffer): string => uint8ArrayToBase64(new Uint8Array(buffer));

const fixtureFile = async (run: string, name: string): Promise<KernelPackFile> => {
  const digest = await crypto.subtle.digest('SHA-384', fixtureBytes(run, name, size));
  return {
    url: fixtureUrl(run, name, size),
    integrity: `sha384-${toBase64(digest)}`,
    byteLength: size,
    contentType: 'application/wasm',
    kind: 'wasm',
  };
};

const fixtureIndex = async (run: string): Promise<KernelPackIndex> => {
  const entries = await Promise.all(
    Object.entries(packFiles).map(async ([id, names]) => {
      const files = await Promise.all(names.map(async (name) => fixtureFile(run, name)));
      const entry: KernelPackIndex['packs'][string] = {
        packIntegrity: `sha256-${id}-${run}`,
        requires: id === 'core' ? [] : ['core'],
        variants: [{ target: { runtime: 'browser' }, byteLength: size * names.length, files }],
      };
      return [id, entry] as const;
    }),
  );
  return { schema: 'tau-kernel-assets-v1', build: `sha256-${run}`, sealed: false, packs: Object.fromEntries(entries) };
};

const control = async (run: string, options: Partial<Record<'tamper' | 'fail' | 'hang', string[]>>): Promise<void> => {
  const parameters = new URLSearchParams({ run });
  for (const [key, names] of Object.entries(options)) {
    parameters.set(key, names.join(','));
  }
  await fetch(`${fixtureBase}/control?${parameters.toString()}`, { cache: 'no-store' });
};

const counts = async (run: string): Promise<Record<string, number>> => {
  const response = await fetch(`${fixtureBase}/count?run=${encodeURIComponent(run)}`, { cache: 'no-store' });
  return (await response.json()) as Record<string, number>;
};

/** The requests one file of a run received. */
const requestsOf = async (run: string, name: string): Promise<number> => {
  const requested = await counts(run);
  return requested[name] ?? 0;
};

/** Answer every held request of a run. */
const release = async (run: string): Promise<void> => {
  await fetch(`${fixtureBase}/release?run=${encodeURIComponent(run)}`, { cache: 'no-store' });
};

const delay = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const fileOf = (index: KernelPackIndex, pack: string, name: string): KernelPackFile => {
  const file = index.packs[pack]?.variants[0]?.files.find((candidate) => candidate.url.includes(`name=${name}&`));
  if (file === undefined) {
    throw new Error(`no fixture file ${name}`);
  }
  return file;
};

const blobStored = async (index: KernelPackIndex, pack: string, name: string): Promise<boolean> => {
  const blobs = await caches.open(kernelBlobCacheName);
  const stored = await blobs.match(blobKey(fileOf(index, pack, name).integrity, location.origin));
  return stored !== undefined;
};

/** Store a fixture file in the pack store directly, as an earlier install that no pin roots would have left it. */
const storeBlob = async (index: KernelPackIndex, pack: string, name: string): Promise<void> => {
  const run = new URL(fileOf(index, pack, name).url, location.origin).searchParams.get('run') ?? '';
  const blobs = await caches.open(kernelBlobCacheName);
  await blobs.put(
    blobKey(fileOf(index, pack, name).integrity, location.origin),
    new Response(fixtureBytes(run, name, size)),
  );
};

/**
 * The page's Cache Storage, except that the pack store refuses one key's `put` with `QuotaExceededError` once `refuse`
 * resolves.
 */
const refusingPut = (key: string, refuse: Promise<void>): CacheStorage =>
  new Proxy(caches, {
    get(target, property) {
      if (property !== 'open') {
        const value: unknown = Reflect.get(target, property);
        return typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value;
      }
      return async (name: string): Promise<Cache> => {
        const cache = await target.open(name);
        if (name !== kernelBlobCacheName) {
          return cache;
        }
        return new Proxy(cache, {
          get(inner, member) {
            const value: unknown = Reflect.get(inner, member);
            if (member !== 'put') {
              return typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(inner) : value;
            }
            return async (request: RequestInfo | URL, response: Response): Promise<void> => {
              const url = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
              if (url === key) {
                await refuse;
                throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
              }
              await inner.put(request, response);
            };
          },
        });
      };
    },
  });

/** A kernel's status state, read once. */
const stateOf = async (store: KernelPackStore, kernel: string): Promise<string> => {
  const row = await store.status(kernel);
  return row.status.state;
};

const stores: KernelPackStore[] = [];
const open = (options: KernelPackStoreOptions): KernelPackStore => {
  const store = openKernelPackStore(options);
  stores.push(store);
  return store;
};

afterEach(async () => {
  for (const store of stores.splice(0)) {
    store.close();
  }
  await caches.delete(kernelBlobCacheName);
  await caches.delete(kernelStateCacheName);
});

describe('the browser kernel pack installer (KA4)', () => {
  it('should store every file of a pack and what it requires, then seal it as available offline', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const store = open({ index, threads: false });

    const outcome = await store.prepare('replicad');

    expect(outcome).toEqual({ status: 'ready', kernel: 'replicad' });
    const stored = await Promise.all([
      ...packFiles.replicad.map(async (name) => blobStored(index, 'replicad', name)),
      ...packFiles.core.map(async (name) => blobStored(index, 'core', name)),
    ]);
    expect(stored).toEqual([true, true, true, true, true]);
    const state = await store.status('replicad');
    expect(state.pinned).toBe(true);
    expect(state.status.state).toBe('available-offline');
    const blobs = await caches.open(kernelBlobCacheName);
    const wasm = await blobs.match(blobKey(index.packs['replicad']!.variants[0]!.files[1]!.integrity, location.origin));
    expect(wasm?.headers.get('content-type')).toBe('application/wasm');
  });

  it('should resume an interrupted install without fetching a verified file again', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { hang: ['replicad-wasm'] });
    const store = open({ index, threads: false });
    const abort = new AbortController();

    const first = store.prepare('replicad', { signal: abort.signal });
    // Every other file is verified and stored while one is still downloading; then the install is interrupted.
    await expect
      .poll(async () => {
        const stored = await Promise.all([
          blobStored(index, 'core', 'esbuild'),
          blobStored(index, 'core', 'draco'),
          blobStored(index, 'replicad', 'replicad-js'),
          blobStored(index, 'replicad', 'replicad-worker'),
        ]);
        const requested = await counts(run);
        return stored.every(Boolean) && requested['replicad-wasm'] === 1;
      })
      .toBe(true);
    abort.abort();
    expect(await first).toMatchObject({ status: 'failed', code: 'CANCELLED' });
    expect(await stateOf(store, 'replicad')).not.toBe('available-offline');
    await release(run);
    await control(run, {});

    const second = await open({ index, threads: false }).prepare('replicad');

    expect(second).toEqual({ status: 'ready', kernel: 'replicad' });
    expect(await counts(run)).toEqual({
      esbuild: 1,
      draco: 1,
      'replicad-js': 1,
      'replicad-worker': 1,
      'replicad-wasm': 2,
    });
  });

  it('should never store a tampered byte, and seal nothing', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { tamper: ['replicad-wasm'] });
    const store = open({ index, threads: false });

    const outcome = await store.prepare('replicad');

    expect(outcome).toMatchObject({ status: 'failed', kernel: 'replicad', code: 'INTEGRITY_MISMATCH' });
    expect(await blobStored(index, 'replicad', 'replicad-wasm')).toBe(false);
    const state = await store.status('replicad');
    expect(state.status).toMatchObject({ state: 'error', code: 'INTEGRITY_MISMATCH' });
  });

  it('should refuse before any download when the remainder does not fit the quota', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const store = open({
      index,
      threads: false,
      storage: {
        estimate: async () => ({ quota: 100 * 1024 * 1024, usage: 100 * 1024 * 1024 - 8192 }),
        persist: async () => true,
      },
    });

    const outcome = await store.prepare('replicad');

    expect(outcome).toMatchObject({ status: 'blocked', kernel: 'replicad', reason: 'insufficient-storage' });
    expect(outcome.status === 'blocked' ? outcome.message : '').toContain(String(size * 5));
    expect(await counts(run)).toEqual({});
    const row = await store.status('replicad');
    expect(row.pinned).toBe(false);
  });

  it('should download a pack once when two tabs install it together, and broadcast the progress', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const first = open({ index, threads: false });
    const second = open({ index, threads: false });
    const observer = open({ index, threads: false });
    const seen: KernelPackEvent[] = [];
    observer.subscribe((event) => seen.push(event));

    const outcomes = await Promise.all([first.prepare('replicad'), second.prepare('replicad')]);

    expect(outcomes).toEqual([
      { status: 'ready', kernel: 'replicad' },
      { status: 'ready', kernel: 'replicad' },
    ]);
    const requested = await counts(run);
    expect(Object.values(requested)).toEqual([1, 1, 1, 1, 1]);
    await expect.poll(() => seen.some((event) => event.type === 'settled')).toBe(true);
    const progress = seen.flatMap((event) => (event.type === 'progress' ? [event.done] : []));
    expect(progress.length).toBeGreaterThan(0);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(progress.at(-1)).toBe(size * 5);
  });

  it('should report eviction of a pinned pack’s stored files', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const store = open({ index, threads: false });
    await store.prepare('replicad');

    await caches.delete(kernelBlobCacheName);

    const row = await store.status('replicad');
    expect(row.status).toEqual({ state: 'not-downloaded', reason: 'evicted' });
  });

  it('should keep the files a concurrent pinned install counted when another install hits the quota (F3)', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { hang: ['openscad-wasm'] });
    const refuse = Promise.withResolvers<void>();
    const wasm = blobKey(fileOf(index, 'replicad', 'replicad-wasm').integrity, location.origin);
    const replicadStore = open({ index, threads: false, caches: refusingPut(wasm, refuse.promise) });

    const replicad = replicadStore.prepare('replicad');
    // The replicad install stores the core pack; openscad, pinned and not yet sealed, then counts it and downloads its own wasm.
    await expect
      .poll(async () => (await blobStored(index, 'core', 'esbuild')) && blobStored(index, 'core', 'draco'))
      .toBe(true);
    const openscad = open({ index, threads: false }).prepare('openscad');
    await expect.poll(async () => requestsOf(run, 'openscad-wasm')).toBe(1);
    refuse.resolve();
    expect(await replicad).toMatchObject({ status: 'failed', kernel: 'replicad', code: 'INSUFFICIENT_STORAGE' });
    await release(run);

    expect(await openscad).toEqual({ status: 'ready', kernel: 'openscad' });
    expect(await counts(run)).toMatchObject({ esbuild: 1, draco: 1 });
    // The quota failure still releases what its attempt wrote that no pinned pack names.
    await expect.poll(async () => blobStored(index, 'replicad', 'replicad-js')).toBe(false);
    expect(await blobStored(index, 'core', 'esbuild')).toBe(true);
    expect(await stateOf(replicadStore, 'openscad')).toBe('available-offline');
  });

  it('should start no install from a status read of a pinned pack that never sealed', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { hang: ['replicad-wasm'] });
    const abort = new AbortController();
    const cancelled = open({ index, threads: false }).prepare('replicad', { signal: abort.signal });
    await expect.poll(async () => requestsOf(run, 'replicad-wasm')).toBe(1);
    abort.abort();
    expect(await cancelled).toMatchObject({ status: 'failed', code: 'CANCELLED' });
    await release(run);
    await control(run, {});

    const other = open({ index, threads: false });
    const row = await other.status('replicad');

    expect(row).toMatchObject({ pinned: true, status: { state: 'on-device' } });
    await delay(500);
    expect(await requestsOf(run, 'replicad-wasm')).toBe(1);
  });

  it('should settle an install whose store was closed while it ran', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { hang: ['replicad-wasm'] });
    const store = open({ index, threads: false });
    const installing = store.prepare('replicad');
    await expect.poll(async () => requestsOf(run, 'replicad-wasm')).toBe(1);

    store.close();
    await release(run);

    expect(await installing).toEqual({ status: 'ready', kernel: 'replicad' });
  });

  it('should settle a prepare as failed when the index carries a malformed integrity', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const replicad = index.packs['replicad']!;
    const variant = replicad.variants[0]!;
    const malformed: KernelPackIndex = {
      ...index,
      packs: {
        ...index.packs,
        replicad: {
          ...replicad,
          variants: [{ ...variant, files: [{ ...variant.files[0]!, integrity: 'sha384-not base64' }] }],
        },
      },
    };

    const outcome = await open({ index: malformed, threads: false }).prepare('replicad');

    expect(outcome).toMatchObject({ status: 'failed', kernel: 'replicad' });
    expect(await counts(run)).toEqual({});
  });

  it('should refuse to prepare a pack that only kernels require', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const store = open({ index, threads: false });

    expect(await store.prepare('core')).toMatchObject({
      status: 'blocked',
      kernel: 'core',
      reason: 'unsupported-target',
    });
    expect(await counts(run)).toEqual({});
    expect(await store.status('core')).toMatchObject({ pinned: false, status: { state: 'unsupported' } });
  });

  it('should stop a listener when its subscription signal aborts', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const store = open({ index, threads: false });
    const abort = new AbortController();
    const stopped: KernelPackEvent[] = [];
    const kept: KernelPackEvent[] = [];
    store.subscribe((event) => stopped.push(event), { signal: abort.signal });
    store.subscribe((event) => kept.push(event));

    abort.abort();
    await store.prepare('replicad');

    expect(stopped).toEqual([]);
    expect(kept.at(-1)).toEqual({
      type: 'settled',
      kernel: 'replicad',
      outcome: { status: 'ready', kernel: 'replicad' },
    });
  });
});

describe('the precache as a source of present files (KA4 Install steps 1 and 4)', () => {
  const precacheWith = async (run: string, index: KernelPackIndex, names: readonly string[]): Promise<Cache> => {
    const precache = await caches.open(`kernel-pack-test-precache-${run}`);
    const files = Object.values(index.packs).flatMap((pack) => pack.variants[0]!.files);
    await Promise.all(
      files.map(async (file) => {
        const name = new URL(file.url, location.origin).searchParams.get('name') ?? '';
        if (names.includes(name)) {
          await precache.put(new URL(file.url, location.origin).href, new Response(fixtureBytes(run, name, size)));
        }
      }),
    );
    return precache;
  };

  afterEach(async () => {
    const names = await caches.keys();
    await Promise.all(
      names.filter((name) => name.startsWith('kernel-pack-test-precache-')).map(async (name) => caches.delete(name)),
    );
  });

  it('should count a file present only by a match in the precache, and store every other one', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    // `draco` is listed by the catalogue but not stored: only `esbuild` matches.
    const precache = await precacheWith(run, index, ['esbuild']);
    const store = open({ index, threads: false, precache: async () => precache });

    expect(await store.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });

    expect(await counts(run)).not.toHaveProperty('esbuild');
    expect(await blobStored(index, 'core', 'esbuild')).toBe(false);
    expect(await blobStored(index, 'core', 'draco')).toBe(true);
    expect(await stateOf(store, 'replicad')).toBe('available-offline');
  });

  it('should report a pinned pack whose precache file went missing as on-device and restore it', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const precache = await precacheWith(run, index, ['esbuild', 'draco']);
    const store = open({ index, threads: false, precache: async () => precache });
    await store.prepare('replicad');
    expect(await stateOf(store, 'replicad')).toBe('available-offline');

    // Safe mode's sweep, the kill switch or `retire` deletes the worker's caches and leaves the pack store.
    await precache.delete(new URL(fixtureUrl(run, 'esbuild', size), location.origin).href);

    expect(await stateOf(store, 'replicad')).toBe('on-device');
    await expect.poll(async () => stateOf(store, 'replicad')).toBe('available-offline');
    expect(await blobStored(index, 'core', 'esbuild')).toBe(true);
    expect(await counts(run)).toHaveProperty('esbuild', 1);
  });

  it('should not restore a pinned pack under Save-Data without the person’s answer', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const precache = await precacheWith(run, index, ['esbuild', 'draco']);
    const store = open({ index, threads: false, precache: async () => precache, restore: () => false });
    await store.prepare('replicad');
    await precache.delete(new URL(fixtureUrl(run, 'esbuild', size), location.origin).href);

    expect(await stateOf(store, 'replicad')).toBe('on-device');
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });
    expect(await counts(run)).not.toHaveProperty('esbuild');
  });
});

/** A fetch that refuses every request to the kernel asset index, as an offline page's does. */
const refusingIndex: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (new URL(url, location.origin).pathname === '/tau-kernel-assets.json') {
    throw new TypeError('Failed to fetch');
  }
  return fetch(input, init);
};

/** The caller's fetch of the kernel asset index, which fails offline. */
const fetchIndex = async (fetcher: typeof fetch): Promise<KernelPackIndex> => {
  const response = await fetcher('/tau-kernel-assets.json', { cache: 'no-store' });
  return (await response.json()) as KernelPackIndex;
};

/** The builds whose index the pack store keeps. */
const storedIndexBuilds = async (): Promise<string[]> => {
  const state = await caches.open(kernelStateCacheName);
  const prefix = new URL('/__tau/kernel-packs/indexes/', location.origin).href;
  const requests = await state.keys();
  return requests
    .map((request) => request.url)
    .filter((url) => url.startsWith(prefix))
    .map((url) => decodeURIComponent(url.slice(prefix.length)))
    .toSorted();
};

describe('the kernel asset index the pack store keeps (KA4)', () => {
  it('should open from the stored index of the running deploy when the index cannot be fetched', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const online = open({ index, threads: false });
    expect(await online.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    online.close();

    const offline = open({ index: fetchIndex(refusingIndex), threads: false });

    expect(await offline.status('replicad')).toMatchObject({ pinned: true, status: { state: 'available-offline' } });
    expect(await offline.status('openscad')).toEqual({
      kernel: 'openscad',
      pinned: false,
      status: { state: 'not-downloaded' },
    });
    expect(await offline.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    expect(await counts(run)).toEqual({
      esbuild: 1,
      draco: 1,
      'replicad-js': 1,
      'replicad-wasm': 1,
      'replicad-worker': 1,
    });
  });

  it('should drop a stored index no receipt or pin is of, and keep one that is', async () => {
    const sealedRun = crypto.randomUUID();
    const sealedIndex = await fixtureIndex(sealedRun);
    await open({ index: sealedIndex, threads: false }).prepare('replicad');
    const unusedIndex = await fixtureIndex(crypto.randomUUID());
    const store = open({ index: unusedIndex, threads: false });
    await expect.poll(async () => storedIndexBuilds()).toEqual([sealedIndex.build, unusedIndex.build].toSorted());

    await store.collectGarbage();

    expect(await storedIndexBuilds()).toEqual([sealedIndex.build]);
    expect(await blobStored(sealedIndex, 'replicad', 'replicad-wasm')).toBe(true);
  });
});

describe('the pack store’s garbage collection (KA4)', () => {
  it('should keep the blobs of every pinned pack and of the packs it requires, and delete the rest', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const store = open({ index, threads: false });
    await store.prepare('replicad');
    await store.prepare('openscad');

    await store.remove('openscad');

    expect(await blobStored(index, 'openscad', 'openscad-wasm')).toBe(false);
    expect(await blobStored(index, 'openscad', 'openscad-js')).toBe(false);
    expect(await blobStored(index, 'core', 'esbuild')).toBe(true);
    expect(await blobStored(index, 'core', 'draco')).toBe(true);
    expect(await blobStored(index, 'replicad', 'replicad-wasm')).toBe(true);
    expect(await stateOf(store, 'replicad')).toBe('available-offline');
    expect(await store.status('openscad')).toEqual({
      kernel: 'openscad',
      pinned: false,
      status: { state: 'not-downloaded' },
    });
  });

  it('should keep the files a pinned pack that never sealed requires', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { hang: ['openscad-wasm'] });
    const store = open({ index, threads: false });
    const abort = new AbortController();
    const interrupted = store.prepare('openscad', { signal: abort.signal });
    await expect.poll(async () => requestsOf(run, 'openscad-wasm')).toBe(1);
    abort.abort();
    expect(await interrupted).toMatchObject({ status: 'failed', code: 'CANCELLED' });
    await release(run);
    // A file no pin roots, which collection deletes.
    await storeBlob(index, 'replicad', 'replicad-js');

    expect(await store.collectGarbage()).toBe(1);

    expect(await blobStored(index, 'replicad', 'replicad-js')).toBe(false);
    expect(await blobStored(index, 'core', 'esbuild')).toBe(true);
    expect(await blobStored(index, 'core', 'draco')).toBe(true);
    expect(await blobStored(index, 'openscad', 'openscad-js')).toBe(true);
  });

  it('should not delete a file an install counted present while that install runs', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    // The core pack is stored and no pin roots it, so a collection now would delete it.
    await storeBlob(index, 'core', 'esbuild');
    await storeBlob(index, 'core', 'draco');
    const admitting = Promise.withResolvers<void>();
    const admitted = Promise.withResolvers<void>();
    const store = open({
      index,
      threads: false,
      storage: {
        estimate: async () => {
          admitting.resolve();
          await admitted.promise;
          return {};
        },
        persist: async () => true,
      },
    });

    // The install has counted the core pack present and is admitting the rest, before it pins openscad.
    const installing = store.prepare('openscad');
    await admitting.promise;
    const collecting = open({ index, threads: false }).collectGarbage();
    await Promise.race([collecting, delay(300)]);
    admitted.resolve();

    expect(await installing).toEqual({ status: 'ready', kernel: 'openscad' });
    expect(await collecting).toBe(0);
    expect(await blobStored(index, 'core', 'esbuild')).toBe(true);
    expect(await counts(run)).not.toHaveProperty('esbuild');
  });
});
