/**
 * The browser kernel pack store and installer (kernel asset delivery blueprint KA4, Install steps 1 to 5, garbage
 * collection, the web guarantee's re-check) against real Cache Storage, Web Locks, `crypto.subtle` and
 * `BroadcastChannel`, in Chromium, Firefox and WebKit. The server (`kernel-pack-store.vitest.browser.config.ts`) counts
 * every request per file, and can corrupt, fail or hold one.
 */
import { uint8ArrayToBase64 } from 'uint8array-extras';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  admissionMarginBytes,
  blobKey,
  kernelBuildLockName,
  kernelBlobCacheName,
  kernelPackChannelName,
  kernelPackLockName,
  kernelPackStateKey,
  kernelPackStoreLockName,
  kernelStateCacheName,
  openKernelPackStore,
} from '#offline/kernel-pack-store.js';
import type {
  FirstUseEntry,
  KernelPackEvent,
  KernelPackFile,
  KernelPackIndex,
  KernelPackStatus,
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
  return { schema: 'tau-kernel-assets-v1', build: `sha256-${run}`, sealed: true, packs: Object.fromEntries(entries) };
};

/** The runs a test set held requests for, released after it so a failed test leaves no install holding a lock. */
const controlled = new Set<string>();

/** What a test holds open (an estimate, a cache), let go after it for the same reason. */
const unblock: Array<() => void> = [];

const control = async (run: string, options: Partial<Record<'tamper' | 'fail' | 'hang', string[]>>): Promise<void> => {
  controlled.add(run);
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

/** A value read from a proxied object, bound to it when it is a method. */
const bound = (value: unknown, target: unknown): unknown =>
  typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value;

/** The page's Cache Storage, with some members of the named caches replaced; everything else is the page's own. */
const proxiedCaches = (
  names: readonly string[],
  members: (inner: Cache) => Partial<Pick<Cache, 'match' | 'put' | 'delete'>>,
): CacheStorage =>
  new Proxy(caches, {
    get(target, property) {
      if (property !== 'open') {
        return bound(Reflect.get(target, property), target);
      }
      return async (name: string): Promise<Cache> => {
        const cache = await target.open(name);
        if (!names.includes(name)) {
          return cache;
        }
        const replaced: Partial<Record<PropertyKey, unknown>> = members(cache);
        return new Proxy(cache, {
          get: (inner, member) => replaced[member] ?? bound(Reflect.get(inner, member), inner),
        });
      };
    },
  });

const urlOf = (request: RequestInfo | URL): string =>
  typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;

/**
 * The page's Cache Storage, except that the pack store (its files or its state) refuses one key's `put` with
 * `QuotaExceededError` once `refuse` resolves.
 */
const refusingPut = (key: string, refuse: Promise<void>): CacheStorage =>
  proxiedCaches([kernelBlobCacheName, kernelStateCacheName], (inner) => ({
    put: async (request, response) => {
      if (urlOf(request) === key) {
        await refuse;
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
      }
      await inner.put(request, response);
    },
  }));

/**
 * The page's Cache Storage, except that the pack store's lookup of one file rejects the `nth` time it is made, once
 * `reject` resolves.
 */
const rejectingMatch = (key: string, nth: number, reject: Promise<void>): CacheStorage => {
  let calls = 0;
  return proxiedCaches([kernelBlobCacheName], (inner) => ({
    match: async (request, options) => {
      calls += urlOf(request) === key ? 1 : 0;
      if (urlOf(request) === key && calls === nth) {
        await reject;
        throw new DOMException('The lookup failed.', 'UnknownError');
      }
      return inner.match(request, options);
    },
  }));
};

/** The page's Cache Storage, except that the first read of `current-index` runs `between` before it answers. */
const afterPointerRead = (between: () => Promise<void>): CacheStorage => {
  const pointer = new URL('/__tau/kernel-packs/current-index', location.origin).href;
  let ran = false;
  return proxiedCaches([kernelStateCacheName], (inner) => ({
    match: async (request, options) => {
      const response = await inner.match(request, options);
      if (!ran && urlOf(request) === pointer) {
        ran = true;
        await between();
      }
      return response;
    },
  }));
};

/** A kernel's status state, read once. */
const stateOf = async (store: KernelPackStore, kernel: string): Promise<string> => {
  const row = await store.status(kernel);
  return row.status.state;
};

/** The next deploy's index: the same files under a new build, with some packs changed or added. */
const nextDeploy = (index: KernelPackIndex, packs: KernelPackIndex['packs']): KernelPackIndex => ({
  ...index,
  build: `${index.build}-next`,
  packs: { ...index.packs, ...packs },
});

/** Whether a lock of this name is waited for, in this page or another. */
const lockPending = async (name: string): Promise<boolean> => {
  const snapshot = await navigator.locks.query();
  return (snapshot.pending ?? []).some((lock) => lock.name === name);
};

/** Whether a lock of this name is held, in this page or another. */
const lockHeld = async (name: string): Promise<boolean> => {
  const snapshot = await navigator.locks.query();
  return (snapshot.held ?? []).some((lock) => lock.name === name);
};

/**
 * The page's Cache Storage, except that once `gate.armed` is set, opening the pack store's state cache waits for
 * `gate.open`: a collection then holds the store lock exclusively and waits there.
 */
const gatedCaches = (gate: { armed: boolean; open: Promise<void> }): CacheStorage =>
  new Proxy(caches, {
    get(target, property) {
      if (property !== 'open') {
        return bound(Reflect.get(target, property), target);
      }
      return async (name: string): Promise<Cache> => {
        if (gate.armed && name === kernelStateCacheName) {
          await gate.open;
        }
        return target.open(name);
      };
    },
  });

/** A kernel's status, read once. */
const statusOf = async (store: KernelPackStore, kernel: string): Promise<KernelPackStatus> => {
  const row = await store.status(kernel);
  return row.status;
};

const stores: KernelPackStore[] = [];
const open = (options: KernelPackStoreOptions): KernelPackStore => {
  const store = openKernelPackStore(options);
  stores.push(store);
  return store;
};

afterEach(async () => {
  for (const resolve of unblock.splice(0)) {
    resolve();
  }
  // Nothing is held any longer, and every request held so far is answered.
  await Promise.all(
    [...controlled].map(async (run) => {
      await control(run, {});
      await release(run);
    }),
  );
  controlled.clear();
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

  it('should refuse a remainder that fits the free space only without the admission margin', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const remainder = size * 5;
    const quota = 1024 * 1024 * 1024;
    const withFree = (free: number): KernelPackStoreOptions['storage'] => ({
      estimate: async () => ({ quota, usage: quota - free }),
      persist: async () => true,
    });

    const short = open({ index, threads: false, storage: withFree(remainder + 1024 * 1024) });
    expect(await short.prepare('replicad')).toMatchObject({ status: 'blocked', reason: 'insufficient-storage' });
    expect(await counts(run)).toEqual({});

    const enough = open({ index, threads: false, storage: withFree(remainder + admissionMarginBytes) });
    expect(await enough.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
  });

  it('should ask for persistent storage once, at the first pin', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const persist = vi.spyOn(navigator.storage, 'persist').mockResolvedValue(true);
    try {
      const store = open({ index, threads: false });
      expect(await store.persistence()).toBeUndefined();

      await store.prepare('replicad');
      await store.prepare('openscad');
      await open({ index, threads: false }).prepare('replicad');

      expect(persist).toHaveBeenCalledTimes(1);
      expect(await store.persistence()).toBe(true);
    } finally {
      persist.mockRestore();
    }
  });

  it('should download a cold core pack once when two kernels install at the same time', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { hang: ['esbuild'] });

    const replicad = open({ index, threads: false }).prepare('replicad');
    const openscad = open({ index, threads: false }).prepare('openscad');
    // One install downloads the core pack; the other waits for that pack's lock, or downloads it too.
    await expect
      .poll(async () => (await lockPending(kernelPackLockName('core'))) || (await requestsOf(run, 'esbuild')) > 1)
      .toBe(true);
    await control(run, {});
    await release(run);

    expect(await Promise.all([replicad, openscad])).toEqual([
      { status: 'ready', kernel: 'replicad' },
      { status: 'ready', kernel: 'openscad' },
    ]);
    expect(await counts(run)).toMatchObject({ esbuild: 1, draco: 1 });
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

  it('should report the bytes a partly evicted sealed pack still holds', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const store = open({ index, threads: false });
    await store.prepare('replicad');

    const blobs = await caches.open(kernelBlobCacheName);
    await blobs.delete(blobKey(fileOf(index, 'replicad', 'replicad-wasm').integrity, location.origin));

    const row = await store.status('replicad');
    expect(row.status).toEqual({ state: 'not-downloaded', reason: 'evicted', presentBytes: size * 2 });
  });

  it('should keep the files a concurrent pinned install counted when another install hits the quota (F3)', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { hang: ['openscad-wasm'] });
    const refuse = Promise.withResolvers<void>();
    unblock.push(refuse.resolve);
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

  it('should release a quota failure’s files only after an install that counted them pins its pack', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const refuse = Promise.withResolvers<void>();
    const admitting = Promise.withResolvers<void>();
    const admitted = Promise.withResolvers<void>();
    unblock.push(admitted.resolve, refuse.resolve);
    const wasm = blobKey(fileOf(index, 'replicad', 'replicad-wasm').integrity, location.origin);
    const replicad = open({ index, threads: false, caches: refusingPut(wasm, refuse.promise) }).prepare('replicad');
    await expect
      .poll(async () => (await blobStored(index, 'core', 'esbuild')) && blobStored(index, 'core', 'draco'))
      .toBe(true);
    const openscad = open({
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
    }).prepare('openscad');
    // The openscad install has counted the core pack present and is admitting the rest, before its pin.
    await admitting.promise;

    refuse.resolve();
    expect(await replicad).toMatchObject({ status: 'failed', code: 'INSUFFICIENT_STORAGE' });
    // A release beside this install would delete the core pack now.
    await delay(300);
    admitted.resolve();

    expect(await openscad).toEqual({ status: 'ready', kernel: 'openscad' });
    await expect.poll(async () => blobStored(index, 'replicad', 'replicad-js')).toBe(false);
    expect(await blobStored(index, 'core', 'esbuild')).toBe(true);
    expect(await counts(run)).toMatchObject({ esbuild: 1, draco: 1 });
  });

  it('should fail a receipt write refused for quota as insufficient storage and release its files (F3)', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const receipt = new URL('/__tau/kernel-packs/receipts/replicad', location.origin).href;
    const store = open({ index, threads: false, caches: refusingPut(receipt, Promise.resolve()) });

    expect(await store.prepare('replicad')).toMatchObject({
      status: 'failed',
      kernel: 'replicad',
      code: 'INSUFFICIENT_STORAGE',
    });

    await expect.poll(async () => blobStored(index, 'replicad', 'replicad-wasm')).toBe(false);
    expect(await blobStored(index, 'core', 'esbuild')).toBe(false);
  });

  it('should settle as INSUFFICIENT_STORAGE and leave the files to the pin when the release record’s own write is refused (F3)', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const wasm = blobKey(fileOf(index, 'replicad', 'replicad-wasm').integrity, location.origin);
    const release = new URL('/__tau/kernel-packs/releases/replicad', location.origin).href;
    const store = open({
      index,
      threads: false,
      caches: proxiedCaches([kernelBlobCacheName, kernelStateCacheName], (inner) => ({
        put: async (request, response) => {
          if (urlOf(request) === wasm || urlOf(request) === release) {
            throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
          }
          await inner.put(request, response);
        },
      })),
    });

    expect(await store.prepare('replicad')).toMatchObject({ status: 'failed', code: 'INSUFFICIENT_STORAGE' });
    // No release kept only in this tab's memory: another tab's install may count these files next.
    await store.collectGarbage();
    expect(await blobStored(index, 'core', 'esbuild')).toBe(true);
    expect(await blobStored(index, 'core', 'draco')).toBe(true);
  });

  it('should keep the files a retry in another tab counted when a quota failure’s release is recorded late', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const wasm = blobKey(fileOf(index, 'replicad', 'replicad-wasm').integrity, location.origin);
    const release = new URL('/__tau/kernel-packs/releases/replicad', location.origin).href;
    const recording = Promise.withResolvers<void>();
    const recorded = Promise.withResolvers<void>();
    const retrying = Promise.withResolvers<void>();
    const admitting = Promise.withResolvers<void>();
    const admitted = Promise.withResolvers<void>();
    unblock.push(recorded.resolve, retrying.resolve, admitted.resolve);
    const written = { record: false, admitting: false };
    // Tab A's quota failure waits at its release record's write, and after it, at its retry of what is recorded.
    const refusing = proxiedCaches([kernelBlobCacheName, kernelStateCacheName], (inner) => ({
      put: async (request, response) => {
        if (urlOf(request) === wasm) {
          throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        }
        if (urlOf(request) === release) {
          recording.resolve();
          await recorded.promise;
        }
        await inner.put(request, response);
        written.record ||= urlOf(request) === release;
      },
    }));
    const firstTabCaches = new Proxy(refusing, {
      get(target, property) {
        if (property !== 'open') {
          return bound(Reflect.get(target, property), target);
        }
        return async (name: string): Promise<Cache> => {
          if (written.record && name === kernelStateCacheName) {
            await retrying.promise;
          }
          return target.open(name);
        };
      },
    });
    const failing = open({ index, threads: false, caches: firstTabCaches }).prepare('replicad');
    await recording.promise;
    const cancel = new AbortController();
    const retry = open({
      index,
      threads: false,
      storage: {
        estimate: async () => {
          written.admitting = true;
          admitting.resolve();
          await admitted.promise;
          return {};
        },
        persist: async () => true,
      },
    }).prepare('replicad', { signal: cancel.signal });
    // Tab B's retry either waits for the pack lock or, once tab A let go of it, has counted the core pack present.
    await vi.waitFor(async () => {
      expect(written.admitting || (await lockPending(kernelPackLockName('replicad')))).toBe(true);
    });
    recorded.resolve();
    expect(await failing).toMatchObject({ status: 'failed', code: 'INSUFFICIENT_STORAGE' });
    await admitting.promise;
    retrying.resolve();
    cancel.abort();
    admitted.resolve();

    expect(await retry).toMatchObject({ status: 'failed', code: 'CANCELLED' });
    // The record is gone: dropped when tab B's install started, or run once it settled.
    await expect
      .poll(async () => {
        const state = await caches.open(kernelStateCacheName);
        return state.match(release);
      })
      .toBeUndefined();
    await expect
      .poll(async () => !(await lockHeld(kernelPackStoreLockName)) && !(await lockPending(kernelPackStoreLockName)))
      .toBe(true);
    // Verified files stay, so the next retry fetches only the rest.
    expect(await blobStored(index, 'core', 'esbuild')).toBe(true);
    expect(await blobStored(index, 'core', 'draco')).toBe(true);
  });

  it('should stop every lane before it settles when a file lookup fails mid-install', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { hang: ['replicad-wasm'] });
    const js = blobKey(fileOf(index, 'replicad', 'replicad-js').integrity, location.origin);
    const reject = Promise.withResolvers<void>();
    unblock.push(reject.resolve);
    // The first lookup is admission's; the second is the lane's, beside the lane that downloads the wasm.
    const store = open({ index, threads: false, caches: rejectingMatch(js, 2, reject.promise) });
    const installing = store.prepare('replicad');
    await expect.poll(async () => requestsOf(run, 'replicad-wasm')).toBe(1);

    reject.resolve();
    expect(await installing).toMatchObject({ status: 'failed', code: 'DOWNLOAD_FAILED' });
    await release(run);
    await delay(300);

    // A lane still running after the outcome would store the wasm with no lock held.
    expect(await blobStored(index, 'replicad', 'replicad-wasm')).toBe(false);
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

    expect(row).toMatchObject({ pinned: true, status: { state: 'on-device', reason: 'never-sealed' } });
    await delay(500);
    expect(await requestsOf(run, 'replicad-wasm')).toBe(1);
  });

  it('should report a pinned kernel sealed only for another build as on-device for that reason', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    expect(await open({ index, threads: false }).prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    const next = nextDeploy(index, {
      replicad: {
        ...index.packs['replicad']!,
        packIntegrity: `sha256-replicad-next-${run}`,
        variants: [
          {
            target: { runtime: 'browser' },
            byteLength: size,
            files: [await fixtureFile(run, 'replicad-next-wasm')],
          },
        ],
      },
    });

    expect(await open({ index: next, threads: false }).status('replicad')).toMatchObject({
      pinned: true,
      status: { state: 'on-device', reason: 'other-build' },
    });
  });

  it('should report the update of a pinned kernel sealed for another build as downloading for that reason', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    expect(await open({ index, threads: false }).prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    const next = nextDeploy(index, {
      replicad: {
        ...index.packs['replicad']!,
        packIntegrity: `sha256-replicad-next-${run}`,
        variants: [
          {
            target: { runtime: 'browser' },
            byteLength: size,
            files: [await fixtureFile(run, 'replicad-next-wasm')],
          },
        ],
      },
    });
    await control(run, { hang: ['replicad-next-wasm'] });
    const newTab = open({ index: next, threads: false });

    const updating = newTab.prepare('replicad');

    await expect
      .poll(async () => statusOf(newTab, 'replicad'))
      .toMatchObject({ state: 'downloading', reason: 'update' });
    await release(run);
    expect(await updating).toEqual({ status: 'ready', kernel: 'replicad' });
    expect(await stateOf(newTab, 'replicad')).toBe('available-offline');
  });

  it('should report a first download as downloading with no reason', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { hang: ['replicad-wasm'] });
    const store = open({ index, threads: false });

    const installing = store.prepare('replicad');

    await expect.poll(async () => statusOf(store, 'replicad')).toMatchObject({ state: 'downloading' });
    expect(await statusOf(store, 'replicad')).not.toHaveProperty('reason');
    await release(run);
    expect(await installing).toEqual({ status: 'ready', kernel: 'replicad' });
  });

  it('should clear a failure this tab heard when another tab readies the pack', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { fail: ['replicad-wasm'] });
    const failing = open({ index, threads: false });
    expect(await failing.prepare('replicad')).toMatchObject({ status: 'failed', code: 'DOWNLOAD_FAILED' });
    expect(await statusOf(failing, 'replicad')).toMatchObject({ state: 'error' });
    await control(run, {});

    expect(await open({ index, threads: false }).prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });

    await expect.poll(async () => stateOf(failing, 'replicad')).toBe('available-offline');
  });

  it('should read a pack another install sealed unheard as available offline over this tab’s failure', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { fail: ['replicad-wasm'] });
    const failing = open({ index, threads: false });
    expect(await failing.prepare('replicad')).toMatchObject({ status: 'failed', code: 'DOWNLOAD_FAILED' });
    await control(run, { hang: ['replicad-wasm'] });
    const departing = open({ index, threads: false });
    const installing = departing.prepare('replicad');
    await expect.poll(async () => requestsOf(run, 'replicad-wasm')).toBe(2);

    // Its store closes before it settles, so no tab hears that it readied the pack.
    departing.close();
    await release(run);
    expect(await installing).toEqual({ status: 'ready', kernel: 'replicad' });

    expect(await statusOf(failing, 'replicad')).toMatchObject({ state: 'available-offline' });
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

  it('should report a blocked prepare as settled, like every other outcome', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const store = open({ index, threads: false });
    const observer = open({ index, threads: false });
    const seen: KernelPackEvent[] = [];
    observer.subscribe((event) => seen.push(event));

    const core = await store.prepare('core');
    const absent = await store.prepare('absent');

    expect(absent).toMatchObject({ status: 'blocked', kernel: 'absent', reason: 'unsupported-target' });
    await expect
      .poll(() => seen)
      .toEqual([
        { type: 'settled', kernel: 'core', outcome: core },
        { type: 'settled', kernel: 'absent', outcome: absent },
      ]);
  });

  it('should not report an install whose tab went away without settling as downloading', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const store = open({ index, threads: false });
    const heard = Promise.withResolvers<void>();
    store.subscribe(() => {
      heard.resolve();
    });
    // The last progress of a tab that closed mid-install: its pack lock is gone and no settled event follows.
    const departed = new BroadcastChannel(kernelPackChannelName);
    departed.postMessage({ type: 'progress', kernel: 'replicad', done: 0, total: size * 5 } satisfies KernelPackEvent);
    departed.close();
    await heard.promise;

    expect(await statusOf(store, 'replicad')).toEqual({ state: 'not-downloaded' });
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

    const other = open({ index, threads: false, precache: async () => precache, restore: () => false });
    await control(run, { hang: ['esbuild'] });

    // Safe mode's sweep, the kill switch or `retire` deletes the worker's caches and leaves the pack store.
    await precache.delete(new URL(fixtureUrl(run, 'esbuild', size), location.origin).href);

    expect(await statusOf(store, 'replicad')).toEqual({
      state: 'on-device',
      presentBytes: size * 3,
      complete: false,
      reason: 'missing-precache-file',
    });
    await expect
      .poll(async () => statusOf(store, 'replicad'))
      .toMatchObject({ state: 'downloading', reason: 'restore' });
    await expect
      .poll(async () => statusOf(other, 'replicad'))
      .toMatchObject({ state: 'downloading', reason: 'restore' });
    await release(run);
    await expect.poll(async () => stateOf(store, 'replicad')).toBe('available-offline');
    expect(await blobStored(index, 'core', 'esbuild')).toBe(true);
    expect(await counts(run)).toHaveProperty('esbuild', 1);
  });

  it('should report a restore that fails as an error', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const precache = await precacheWith(run, index, ['esbuild', 'draco']);
    const store = open({ index, threads: false, precache: async () => precache });
    await store.prepare('replicad');
    await control(run, { fail: ['esbuild'] });
    await precache.delete(new URL(fixtureUrl(run, 'esbuild', size), location.origin).href);

    expect(await statusOf(store, 'replicad')).toMatchObject({
      state: 'on-device',
      reason: 'missing-precache-file',
    });
    await expect
      .poll(async () => statusOf(store, 'replicad'))
      .toMatchObject({ state: 'error', code: 'DOWNLOAD_FAILED', retryable: true });
  });

  it('should not pin a kernel again when a restore a status read started meets its removal', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const precache = await precacheWith(run, index, ['esbuild', 'draco']);
    const store = open({ index, threads: false, precache: async () => precache });
    await store.prepare('replicad');
    await precache.delete(new URL(fixtureUrl(run, 'esbuild', size), location.origin).href);

    await Promise.all([store.status('replicad'), store.remove('replicad')]);
    // Every lock the restore takes is let go once it settles.
    await expect
      .poll(
        async () =>
          !(await lockHeld(kernelPackLockName('replicad'))) &&
          !(await lockPending(kernelPackLockName('replicad'))) &&
          !(await lockHeld(kernelPackStoreLockName)) &&
          !(await lockPending(kernelPackStoreLockName)),
      )
      .toBe(true);

    expect(await store.status('replicad')).toMatchObject({ pinned: false });
  });

  it('should not pin a kernel again when another tab removed it while its restore waited for the lock', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const precache = await precacheWith(run, index, ['esbuild', 'draco']);
    const tabA = open({ index, threads: false, precache: async () => precache });
    const tabB = open({ index, threads: false, precache: async () => precache });
    await tabA.prepare('replicad');
    await precache.delete(new URL(fixtureUrl(run, 'esbuild', size), location.origin).href);
    const held = Promise.withResolvers<void>();
    const holding = Promise.withResolvers<void>();
    unblock.push(held.resolve);
    const holder = navigator.locks.request(kernelPackLockName('replicad'), async () => {
      holding.resolve();
      await held.promise;
    });
    await holding.promise;
    const removing = tabB.remove('replicad');
    await expect.poll(async () => lockPending(kernelPackLockName('replicad'))).toBe(true);

    expect(await statusOf(tabA, 'replicad')).toMatchObject({ state: 'on-device', reason: 'missing-precache-file' });
    held.resolve();
    await holder;
    await removing;
    await expect
      .poll(
        async () =>
          !(await lockHeld(kernelPackLockName('replicad'))) &&
          !(await lockPending(kernelPackLockName('replicad'))) &&
          !(await lockHeld(kernelPackStoreLockName)) &&
          !(await lockPending(kernelPackStoreLockName)),
      )
      .toBe(true);

    expect(await tabA.status('replicad')).toMatchObject({ pinned: false });
    expect(await requestsOf(run, 'replicad-wasm')).toBe(1);
  });

  it('should not pin a kernel again when its update waited for the lock while another tab removed it', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await open({ index, threads: false }).prepare('replicad');
    const next = nextDeploy(index, {
      replicad: { ...index.packs['replicad']!, packIntegrity: `sha256-replicad-${run}-next` },
    });
    const updating = open({ index: next, threads: false });
    const held = Promise.withResolvers<void>();
    const holding = Promise.withResolvers<void>();
    unblock.push(held.resolve);
    const holder = navigator.locks.request(kernelPackLockName('replicad'), async () => {
      holding.resolve();
      await held.promise;
    });
    await holding.promise;
    // The update rule listed the pin; the removal takes the pack lock first.
    expect(await updating.pinnedKernels()).toEqual(['replicad']);
    const removing = open({ index, threads: false }).remove('replicad');
    await expect.poll(async () => lockPending(kernelPackLockName('replicad'))).toBe(true);
    const update = updating.update('replicad');
    held.resolve();
    await holder;
    await removing;

    expect(await update).toBeUndefined();
    expect(await updating.status('replicad')).toMatchObject({ pinned: false });
    expect(await updating.pinnedKernels()).toEqual([]);
  });

  it('should settle a prepare with its outcome when clearing a declined question fails', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const declined = new URL('/__tau/kernel-packs/declined/replicad', location.origin).href;
    const store = open({
      index,
      threads: false,
      caches: proxiedCaches([kernelStateCacheName], (inner) => ({
        delete: async (request, options) => {
          if (urlOf(request) === declined) {
            throw new DOMException('The delete failed.', 'UnknownError');
          }
          return inner.delete(request, options);
        },
      })),
    });

    expect(await store.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
  });

  it('should restore a sealed pack in an older tab when the pointer’s index has no such kernel', async () => {
    const run = crypto.randomUUID();
    const first = await fixtureIndex(run);
    const precache = await precacheWith(run, first, ['esbuild', 'draco']);
    const oldTab = open({ index: first, threads: false, precache: async () => precache });
    expect(await oldTab.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    const { replicad: _dropped, ...packs } = first.packs;
    const next: KernelPackIndex = { ...first, build: `${first.build}-next`, packs };
    await stateOf(open({ index: next, threads: false, precache: async () => precache }), 'openscad');

    await precache.delete(new URL(fixtureUrl(run, 'esbuild', size), location.origin).href);

    expect(await statusOf(oldTab, 'replicad')).toMatchObject({ state: 'on-device', reason: 'missing-precache-file' });
    await expect.poll(async () => stateOf(oldTab, 'replicad')).toBe('available-offline');
    expect(await blobStored(first, 'core', 'esbuild')).toBe(true);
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

  it('should tell the restore callback whether the status read came from the Kernels section (KA5)', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const precache = await precacheWith(run, index, ['esbuild', 'draco']);
    const restore = vi.fn((_kernel: string, _read: Readonly<{ interactive: boolean }>) => false);
    const store = open({ index, threads: false, precache: async () => precache, restore });
    await store.prepare('replicad');
    await precache.delete(new URL(fixtureUrl(run, 'esbuild', size), location.origin).href);

    await store.status('replicad');
    await store.status('replicad', { interactive: true });

    expect(restore.mock.calls).toEqual([
      ['replicad', { interactive: false }],
      ['replicad', { interactive: true }],
    ]);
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

/** A pin or receipt the pack store keeps, read directly. */
const stateEntry = async (kind: 'pins' | 'receipts', kernel: string): Promise<unknown> => {
  const state = await caches.open(kernelStateCacheName);
  const response = await state.match(new URL(`/__tau/kernel-packs/${kind}/${kernel}`, location.origin).href);
  return response === undefined ? undefined : ((await response.json()) as unknown);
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
      superseded: false,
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

  it('should open offline from the copy current-index named while another tab moves the pointer and collects', async () => {
    const first = await fixtureIndex(crypto.randomUUID());
    // A tab of the first deploy opened online, so current-index names it; no pin, receipt or open tab roots its copy.
    await stateOf(open({ index: first, threads: false, holdBuild: false }), 'replicad');
    const next = await fixtureIndex(crypto.randomUUID());
    // Between the offline open's two reads, a tab of the next deploy opens online and collects.
    const between = async (): Promise<void> => {
      const newTab = open({ index: next, threads: false });
      await stateOf(newTab, 'replicad');
      await newTab.collectGarbage();
    };

    const offline = open({ index: fetchIndex(refusingIndex), threads: false, caches: afterPointerRead(between) });

    expect(await statusOf(offline, 'replicad')).toEqual({ state: 'not-downloaded' });
    expect(await storedIndexBuilds()).toEqual([first.build, next.build].toSorted());
  });

  it('should keep the copy current-index names and each one a receipt or pin is of, and drop the rest', async () => {
    const sealedIndex = await fixtureIndex(crypto.randomUUID());
    await open({ index: sealedIndex, threads: false }).prepare('replicad');
    const unusedIndex = await fixtureIndex(crypto.randomUUID());
    const unused = open({ index: unusedIndex, threads: false });
    await stateOf(unused, 'replicad');
    // No tab of that deploy is open any longer (KA5 roots an open tab's copy).
    unused.close();
    const currentIndex = await fixtureIndex(crypto.randomUUID());
    const store = open({ index: currentIndex, threads: false });
    await stateOf(store, 'replicad');
    expect(await storedIndexBuilds()).toEqual([sealedIndex.build, unusedIndex.build, currentIndex.build].toSorted());

    await store.collectGarbage();

    expect(await storedIndexBuilds()).toEqual([sealedIndex.build, currentIndex.build].toSorted());
    expect(await blobStored(sealedIndex, 'replicad', 'replicad-wasm')).toBe(true);
  });

  it('should keep the newest deploy’s index through collection while every pin is of an older one', async () => {
    const run = crypto.randomUUID();
    const first = await fixtureIndex(run);
    await open({ index: first, threads: false }).prepare('replicad');
    const next = nextDeploy(first, {
      openscad: { ...first.packs['openscad']!, packIntegrity: `sha256-openscad-next-${run}` },
    });
    const online = open({ index: next, threads: false });
    expect(await stateOf(online, 'replicad')).toBe('available-offline');

    await online.collectGarbage();

    const offline = open({ index: fetchIndex(refusingIndex), threads: false });
    expect(await stateOf(offline, 'replicad')).toBe('available-offline');
  });

  it('should leave current-index on the newest deploy when a tab of an older one installs', async () => {
    const run = crypto.randomUUID();
    const first = await fixtureIndex(run);
    const oldTab = open({ index: first, threads: false });
    await stateOf(oldTab, 'replicad');
    const next = nextDeploy(first, {
      manifold: {
        packIntegrity: `sha256-manifold-${run}`,
        requires: ['core'],
        variants: [
          { target: { runtime: 'browser' }, byteLength: size, files: [await fixtureFile(run, 'manifold-wasm')] },
        ],
      },
    });
    const newTab = open({ index: next, threads: false });
    expect(await statusOf(newTab, 'manifold')).toEqual({ state: 'not-downloaded' });

    expect(await oldTab.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });

    const offline = open({ index: fetchIndex(refusingIndex), threads: false });
    expect(await statusOf(offline, 'manifold')).toEqual({ state: 'not-downloaded' });
    expect(await stateOf(offline, 'replicad')).toBe('available-offline');
  });

  it('should refuse an older tab’s install over the newer deploy’s seal, and keep that seal', async () => {
    const run = crypto.randomUUID();
    const first = await fixtureIndex(run);
    const oldTab = open({ index: first, threads: false });
    expect(await oldTab.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    const next = nextDeploy(first, {
      replicad: {
        ...first.packs['replicad']!,
        packIntegrity: `sha256-replicad-next-${run}`,
        variants: [
          { target: { runtime: 'browser' }, byteLength: size, files: [await fixtureFile(run, 'replicad-next-wasm')] },
        ],
      },
    });
    const newTab = open({ index: next, threads: false });
    expect(await newTab.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    const sealed = await statusOf(newTab, 'replicad');
    expect(sealed).toMatchObject({ state: 'available-offline' });

    const refused = await oldTab.prepare('replicad');

    expect(refused).toMatchObject({ status: 'blocked', kernel: 'replicad', reason: 'superseded' });
    expect(await statusOf(newTab, 'replicad')).toEqual(sealed);
    // The old tab reads the seal against the pointer's build: the newer deploy's seal is not stale.
    expect(await oldTab.status('replicad')).toEqual({
      kernel: 'replicad',
      pinned: true,
      superseded: true,
      status: sealed,
    });
    expect(await stateEntry('pins', 'replicad')).toMatchObject({ build: next.build });
    expect(await stateEntry('receipts', 'replicad')).toMatchObject({ build: next.build });
    expect(await requestsOf(run, 'replicad-wasm')).toBe(1);
  });

  it('should report a superseded refusal only to the tab that was refused', async () => {
    const run = crypto.randomUUID();
    const first = await fixtureIndex(run);
    const oldTab = open({ index: first, threads: false });
    await stateOf(oldTab, 'replicad');
    const next = nextDeploy(first, {
      replicad: { ...first.packs['replicad']!, packIntegrity: `sha256-replicad-next-${run}` },
    });
    const newTab = open({ index: next, threads: false });
    expect(await newTab.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    const heardOld: KernelPackEvent[] = [];
    const heardNew: KernelPackEvent[] = [];
    oldTab.subscribe((event) => heardOld.push(event));
    newTab.subscribe((event) => heardNew.push(event));

    const refused = await oldTab.prepare('replicad');
    // Another blocked outcome, still broadcast: once the new tab hears it, it has heard all the old tab posted before.
    const core = await oldTab.prepare('core');

    expect(refused).toMatchObject({ status: 'blocked', reason: 'superseded' });
    expect(heardOld).toContainEqual({ type: 'settled', kernel: 'replicad', outcome: refused });
    await expect.poll(() => heardNew).toContainEqual({ type: 'settled', kernel: 'core', outcome: core });
    expect(heardNew).not.toContainEqual({ type: 'settled', kernel: 'replicad', outcome: refused });
    expect(await statusOf(newTab, 'replicad')).toMatchObject({ state: 'available-offline' });
  });

  it('should let an older tab install when the newer deploy has no pin or seal of the kernel', async () => {
    const run = crypto.randomUUID();
    const first = await fixtureIndex(run);
    const oldTab = open({ index: first, threads: false });
    await stateOf(oldTab, 'replicad');
    const next = nextDeploy(first, {
      replicad: { ...first.packs['replicad']!, packIntegrity: `sha256-replicad-next-${run}` },
    });
    await stateOf(open({ index: next, threads: false }), 'replicad');

    expect(await oldTab.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });

    expect(await stateEntry('pins', 'replicad')).toMatchObject({ build: first.build });
    expect(await stateEntry('receipts', 'replicad')).toMatchObject({ build: first.build });
    // Against the pointer's build, the old tab's own seal is of another build.
    expect(await oldTab.status('replicad')).toMatchObject({
      pinned: true,
      status: { state: 'on-device', reason: 'other-build' },
    });
  });

  it('should keep an install’s index copy when a collection ran between the open and the install', async () => {
    const run = crypto.randomUUID();
    const first = await fixtureIndex(run);
    const oldTab = open({ index: first, threads: false });
    await stateOf(oldTab, 'replicad');
    const next = await fixtureIndex(crypto.randomUUID());
    const opened = Promise.withResolvers<void>();
    unblock.push(opened.resolve);
    const gate = { armed: false, open: opened.promise };
    const collector = open({ index: next, threads: false, caches: gatedCaches(gate) });
    await stateOf(collector, 'replicad');

    // The collection holds the store lock and waits; the old tab's install queues behind it.
    gate.armed = true;
    const collecting = collector.collectGarbage();
    await expect.poll(async () => lockHeld(kernelPackStoreLockName)).toBe(true);
    const installing = oldTab.prepare('replicad');
    await expect.poll(async () => lockPending(kernelPackStoreLockName)).toBe(true);
    opened.resolve();
    await collecting;

    expect(await installing).toEqual({ status: 'ready', kernel: 'replicad' });
    expect(await storedIndexBuilds()).toEqual([first.build, next.build].toSorted());
  });

  it('should delete nothing in a collection that has no index', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await open({ index, threads: false }).prepare('replicad');
    const state = await caches.open(kernelStateCacheName);
    const indexes = new URL('/__tau/kernel-packs/', location.origin).href;
    const requests = await state.keys();
    await Promise.all(
      requests
        .filter((request) => request.url.startsWith(`${indexes}indexes/`) || request.url === `${indexes}current-index`)
        .map(async (request) => state.delete(request)),
    );

    const offline = open({ index: fetchIndex(refusingIndex), threads: false });

    expect(await statusOf(offline, 'replicad')).toMatchObject({ state: 'error', code: 'OFFLINE' });
    expect(await offline.collectGarbage()).toBe(0);
    expect(await blobStored(index, 'replicad', 'replicad-wasm')).toBe(true);
    expect(await blobStored(index, 'core', 'esbuild')).toBe(true);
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
      superseded: false,
      status: { state: 'not-downloaded' },
    });
  });

  it('should keep a skipped collection’s record when the collection that runs it fails', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const pending = new URL('/__tau/kernel-packs/pending-collection', location.origin).href;
    // No pin roots this file, so the sweep deletes it, and that delete fails.
    await storeBlob(index, 'core', 'esbuild');
    const state = await caches.open(kernelStateCacheName);
    await state.put(pending, Response.json({ skippedAt: new Date().toISOString() }));
    const store = open({
      index,
      threads: false,
      caches: proxiedCaches([kernelBlobCacheName], () => ({
        delete: async () => {
          throw new DOMException('The delete failed.', 'UnknownError');
        },
      })),
    });

    await expect(store.collectGarbage()).rejects.toThrow('The delete failed.');
    expect(await state.match(pending)).toBeDefined();
  });

  it('should keep the record of a collection skipped behind a running collection', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const pending = new URL('/__tau/kernel-packs/pending-collection', location.origin).href;
    await storeBlob(index, 'core', 'esbuild');
    // Opened first: an open with a fetched index writes its copy under the store lock the sweep holds.
    const other = open({ index, threads: false });
    await other.status('openscad');
    const sweeping = Promise.withResolvers<void>();
    const swept = Promise.withResolvers<void>();
    unblock.push(swept.resolve);
    const first = open({
      index,
      threads: false,
      caches: proxiedCaches([kernelBlobCacheName], (inner) => ({
        delete: async (request, options) => {
          sweeping.resolve();
          await swept.promise;
          return inner.delete(request, options);
        },
      })),
    }).collectGarbage();
    await sweeping.promise;
    // Another tab's remove asks for a collection while the first one sweeps: it is skipped and recorded.
    expect(await other.collectGarbage()).toBe(0);
    const state = await caches.open(kernelStateCacheName);
    expect(await state.match(pending)).toBeDefined();
    swept.resolve();
    await first;

    expect(await state.match(pending)).toBeDefined();
  });

  it('should keep the files a pinned pack that never sealed requires', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { hang: ['openscad-wasm'] });
    const store = open({ index, threads: false });
    const abort = new AbortController();
    const interrupted = store.prepare('openscad', { signal: abort.signal });
    await expect
      .poll(async () => (await requestsOf(run, 'openscad-wasm')) === 1 && blobStored(index, 'openscad', 'openscad-js'))
      .toBe(true);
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
    // The install holds the store lock shared: both of the collection's attempts find it taken, so it settles skipped
    // before the install goes on.
    expect(await open({ index, threads: false }).collectGarbage()).toBe(0);
    admitted.resolve();

    expect(await installing).toEqual({ status: 'ready', kernel: 'openscad' });
    expect(await blobStored(index, 'core', 'esbuild')).toBe(true);
    expect(await counts(run)).not.toHaveProperty('esbuild');
  });
  it('should keep an unsealed pin’s files of a newer deploy when a tab of an older one collects', async () => {
    const run = crypto.randomUUID();
    const first = await fixtureIndex(run);
    const oldTab = open({ index: first, threads: false });
    await stateOf(oldTab, 'replicad');
    const files = [await fixtureFile(run, 'replicad-next-js'), await fixtureFile(run, 'replicad-next-wasm')];
    const next = nextDeploy(first, {
      replicad: {
        ...first.packs['replicad']!,
        packIntegrity: `sha256-replicad-next-${run}`,
        variants: [{ target: { runtime: 'browser' }, byteLength: size * files.length, files }],
      },
    });
    await control(run, { hang: ['replicad-next-wasm'] });
    const newTab = open({ index: next, threads: false });
    const abort = new AbortController();
    const interrupted = newTab.prepare('replicad', { signal: abort.signal });
    await expect.poll(async () => blobStored(next, 'replicad', 'replicad-next-js')).toBe(true);
    abort.abort();
    expect(await interrupted).toMatchObject({ status: 'failed', code: 'CANCELLED' });
    expect(await stateEntry('pins', 'replicad')).toMatchObject({ build: next.build });
    expect(await stateEntry('receipts', 'replicad')).toBeUndefined();
    await release(run);
    await control(run, {});

    await oldTab.collectGarbage();

    expect(await blobStored(next, 'replicad', 'replicad-next-js')).toBe(true);
    expect(await newTab.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    expect(await requestsOf(run, 'replicad-next-js')).toBe(1);
  });
});

describe('the pack store’s amendments for the web read path (KA5)', () => {
  it('should flag a kernel’s row superseded only in a tab whose index is not the pointer’s', async () => {
    const run = crypto.randomUUID();
    const first = await fixtureIndex(run);
    const oldTab = open({ index: first, threads: false });
    expect(await oldTab.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    const next = nextDeploy(first, {
      replicad: { ...first.packs['replicad']!, packIntegrity: `sha256-replicad-next-${run}` },
    });
    const newTab = open({ index: next, threads: false });

    expect(await newTab.status('replicad')).toMatchObject({ superseded: false });
    expect(await oldTab.status('replicad')).toMatchObject({ superseded: true });
    // A kernel the pointer's copy has, whatever its state there.
    expect(await oldTab.status('openscad')).toMatchObject({ superseded: true });
  });

  it('should read rows in a tab opened during an install while a collection was asked for, and collect after', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { hang: ['replicad-wasm'] });
    const installing = open({ index, threads: false }).prepare('replicad');
    await expect.poll(async () => requestsOf(run, 'replicad-wasm')).toBe(1);
    // A file no pin roots: the collection asked for now deletes it once it runs.
    await storeBlob(index, 'openscad', 'openscad-js');
    const collecting = open({ index, threads: false }).collectGarbage();
    await Promise.race([collecting, delay(300)]);

    const opened = open({ index, threads: false });
    const row = await Promise.race([opened.status('openscad'), delay(5000).then((): 'timed out' => 'timed out')]);

    // One of its own files is stored and the core pack is not yet: a partial closure reads not-downloaded (KA5b).
    expect(row).toMatchObject({ kernel: 'openscad', status: { state: 'not-downloaded', presentBytes: size } });
    expect(await blobStored(index, 'openscad', 'openscad-js')).toBe(true);
    await release(run);
    expect(await installing).toEqual({ status: 'ready', kernel: 'replicad' });
    // The skipped collection runs again once the install settles.
    await expect.poll(async () => blobStored(index, 'openscad', 'openscad-js')).toBe(false);
    await collecting;
  });

  it('should collect after an install that settles while a skipped collection records itself', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await control(run, { hang: ['replicad-wasm'] });
    const installing = open({ index, threads: false }).prepare('replicad');
    await expect.poll(async () => requestsOf(run, 'replicad-wasm')).toBe(1);
    // A file no pin roots: the collection asked for now deletes it once it runs.
    await storeBlob(index, 'openscad', 'openscad-js');
    const opened = Promise.withResolvers<void>();
    unblock.push(opened.resolve);
    const gate = { armed: false, open: opened.promise };
    const collector = open({ index, threads: false, caches: gatedCaches(gate) });
    await statusOf(collector, 'openscad');

    // Skipped beside the download; its record waits on the gate while the install settles and retries.
    gate.armed = true;
    const collecting = collector.collectGarbage();
    await release(run);
    expect(await installing).toEqual({ status: 'ready', kernel: 'replicad' });
    await delay(500);
    opened.resolve();

    await expect.poll(async () => blobStored(index, 'openscad', 'openscad-js'), { timeout: 3000 }).toBe(false);
    await collecting;
  });

  it('should keep an open older tab’s index copy and the files its packs name through a newer tab’s collection', async () => {
    const run = crypto.randomUUID();
    const first = await fixtureIndex(run);
    const oldTab = open({ index: first, threads: false });
    expect(await oldTab.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    expect(await oldTab.prepare('openscad')).toEqual({ status: 'ready', kernel: 'openscad' });
    const files = [
      fileOf(first, 'replicad', 'replicad-js'),
      await fixtureFile(run, 'replicad-next-wasm'),
      fileOf(first, 'replicad', 'replicad-worker'),
    ];
    const next = nextDeploy(first, {
      replicad: {
        ...first.packs['replicad']!,
        packIntegrity: `sha256-replicad-next-${run}`,
        variants: [{ target: { runtime: 'browser' }, byteLength: size * files.length, files }],
      },
    });
    const newTab = open({ index: next, threads: false });
    expect(await newTab.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    expect(await stateEntry('receipts', 'replicad')).toMatchObject({ build: next.build });

    // A remove in the newer tab collects, with the older tab still open.
    await newTab.remove('openscad');

    expect(await storedIndexBuilds()).toContain(first.build);
    expect(await blobStored(first, 'replicad', 'replicad-wasm')).toBe(true);
    expect(await oldTab.status('replicad')).toMatchObject({
      superseded: true,
      status: { state: 'available-offline' },
    });

    oldTab.close();
    await expect.poll(async () => lockHeld(kernelBuildLockName(first.build))).toBe(false);
    await newTab.collectGarbage();

    expect(await storedIndexBuilds()).not.toContain(first.build);
    expect(await blobStored(first, 'replicad', 'replicad-wasm')).toBe(false);
    expect(await blobStored(next, 'replicad', 'replicad-next-wasm')).toBe(true);
  });

  it('should keep a pinned, unsealed pack’s files of the execution mode it was pinned in', async () => {
    const run = crypto.randomUUID();
    const plain = await fixtureIndex(run);
    const replicad = plain.packs['replicad']!;
    const threaded = await fixtureFile(run, 'replicad-mt-wasm');
    const index: KernelPackIndex = {
      ...plain,
      packs: {
        ...plain.packs,
        replicad: {
          ...replicad,
          variants: [
            {
              target: { runtime: 'browser', threads: true },
              byteLength: size * 2,
              files: [fileOf(plain, 'replicad', 'replicad-js'), threaded],
            },
            ...replicad.variants,
          ],
        },
      },
    };
    await control(run, { hang: ['replicad-js'] });
    const abort = new AbortController();
    const interrupted = open({ index, threads: true }).prepare('replicad', { signal: abort.signal });
    await expect.poll(async () => blobStored(index, 'replicad', 'replicad-mt-wasm')).toBe(true);
    abort.abort();
    expect(await interrupted).toMatchObject({ status: 'failed', code: 'CANCELLED' });
    await release(run);

    await open({ index, threads: false }).collectGarbage();

    expect(await blobStored(index, 'replicad', 'replicad-mt-wasm')).toBe(true);
  });

  it('should refuse to pin from an index its deploy has not sealed, and write nothing', async () => {
    const run = crypto.randomUUID();
    const index: KernelPackIndex = { ...(await fixtureIndex(run)), sealed: false };

    expect(await open({ index, threads: false }).prepare('replicad')).toMatchObject({
      status: 'blocked',
      kernel: 'replicad',
      reason: 'unsupported-target',
    });
    expect(await stateEntry('pins', 'replicad')).toBeUndefined();
    expect(await counts(run)).toEqual({});
  });

  it('should keep a declined restore beside the pin until the kernel is prepared again', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const store = open({ index, threads: false });
    await store.prepare('replicad');
    expect(await store.restoreDeclined('replicad')).toBe(false);

    await store.declineRestore('replicad');

    expect(await open({ index, threads: false }).restoreDeclined('replicad')).toBe(true);
    await store.prepare('replicad');
    expect(await store.restoreDeclined('replicad')).toBe(false);
  });

  it('should list the pinned kernels', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const store = open({ index, threads: false });
    expect(await store.pinnedKernels()).toEqual([]);

    await store.prepare('openscad');
    await store.prepare('replicad');

    expect(await store.pinnedKernels()).toEqual(['openscad', 'replicad']);
  });
});

describe('the pack store before the flag (offline PWA blueprint KA5b)', () => {
  /** Record a first-use entry for a fixture file, stored as the worker's read path would have stored it. */
  const recordFirstUse = async (
    index: KernelPackIndex,
    file: Readonly<{ pack: string; name: string; usedAt: string }>,
  ): Promise<void> => {
    const { pack, name, usedAt } = file;
    await storeBlob(index, pack, name);
    const listed = fileOf(index, pack, name);
    const entry: FirstUseEntry = {
      url: new URL(listed.url, location.origin).href,
      integrity: listed.integrity,
      byteLength: listed.byteLength,
      contentType: listed.contentType,
      usedAt,
    };
    const state = await caches.open(kernelStateCacheName);
    await state.put(kernelPackStateKey('first-use', entry.url, location.origin), Response.json(entry));
  };

  const firstUseStored = async (index: KernelPackIndex, pack: string, name: string): Promise<boolean> => {
    const state = await caches.open(kernelStateCacheName);
    const url = new URL(fileOf(index, pack, name).url, location.origin).href;
    return (await state.match(kernelPackStateKey('first-use', url, location.origin))) !== undefined;
  };

  it('should read a kernel with one of several files stored as not downloaded with its bytes, and on this device and complete with all', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const store = open({ index, threads: false });
    await storeBlob(index, 'replicad', 'replicad-wasm');

    expect(await store.status('replicad')).toEqual({
      kernel: 'replicad',
      pinned: false,
      superseded: false,
      status: { state: 'not-downloaded', presentBytes: size },
    });

    await storeBlob(index, 'replicad', 'replicad-js');
    await storeBlob(index, 'replicad', 'replicad-worker');
    // Every file of its own pack, but not the core pack it requires: still not the whole closure.
    expect(await statusOf(store, 'replicad')).toEqual({ state: 'not-downloaded', presentBytes: size * 3 });

    await storeBlob(index, 'core', 'esbuild');
    await storeBlob(index, 'core', 'draco');
    expect(await statusOf(store, 'replicad')).toEqual({ state: 'on-device', presentBytes: size * 3, complete: true });
  });

  it('should drop the least recently used first-use entries over the budget, and their blobs, with no index copy and no pin', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    await recordFirstUse(index, { pack: 'openscad', name: 'openscad-wasm', usedAt: '2026-12-01T00:00:00.000Z' });
    await recordFirstUse(index, { pack: 'openscad', name: 'openscad-js', usedAt: '2026-12-05T00:00:00.000Z' });
    await recordFirstUse(index, { pack: 'replicad', name: 'replicad-wasm', usedAt: '2026-12-10T00:00:00.000Z' });
    // A blob no entry, pin or receipt names.
    await storeBlob(index, 'core', 'draco');

    const offline = open({ index: fetchIndex(refusingIndex), threads: false, firstUseBudgetBytes: size * 2 });

    expect(await statusOf(offline, 'replicad')).toMatchObject({ state: 'error', code: 'OFFLINE' });
    expect(await offline.collectGarbage()).toBe(2);
    expect(await blobStored(index, 'openscad', 'openscad-wasm')).toBe(false);
    expect(await firstUseStored(index, 'openscad', 'openscad-wasm')).toBe(false);
    expect(await blobStored(index, 'core', 'draco')).toBe(false);
    expect(await blobStored(index, 'openscad', 'openscad-js')).toBe(true);
    expect(await blobStored(index, 'replicad', 'replicad-wasm')).toBe(true);
    expect(await firstUseStored(index, 'replicad', 'replicad-wasm')).toBe(true);
  });

  it('should delete nothing with a pin and no index copy, first-use entries over the budget included', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const online = open({ index, threads: false, holdBuild: false });
    expect(await online.prepare('replicad')).toEqual({ status: 'ready', kernel: 'replicad' });
    online.close();
    const state = await caches.open(kernelStateCacheName);
    const prefix = new URL('/__tau/kernel-packs/', location.origin).href;
    const requests = await state.keys();
    await Promise.all(
      requests
        .filter((request) => request.url.startsWith(`${prefix}indexes/`) || request.url === `${prefix}current-index`)
        .map(async (request) => state.delete(request)),
    );
    await recordFirstUse(index, { pack: 'openscad', name: 'openscad-wasm', usedAt: '2026-12-01T00:00:00.000Z' });
    await recordFirstUse(index, { pack: 'openscad', name: 'openscad-js', usedAt: '2026-12-05T00:00:00.000Z' });

    const offline = open({ index: fetchIndex(refusingIndex), threads: false, firstUseBudgetBytes: size });

    expect(await offline.collectGarbage()).toBe(0);
    expect(await blobStored(index, 'openscad', 'openscad-wasm')).toBe(true);
    expect(await firstUseStored(index, 'openscad', 'openscad-wasm')).toBe(true);
    expect(await blobStored(index, 'replicad', 'replicad-wasm')).toBe(true);
    expect(await blobStored(index, 'core', 'esbuild')).toBe(true);
  });

  it('should keep the opening build’s files from a collection requested between the open’s two locks', async () => {
    const first = await fixtureIndex(crypto.randomUUID());
    // A file of the first deploy that only an open tab of that deploy roots.
    await storeBlob(first, 'openscad', 'openscad-wasm');
    const requested = Promise.withResolvers<void>();
    const granted = Promise.withResolvers<void>();
    unblock.push(granted.resolve);
    const buildLock = kernelBuildLockName(first.build);
    // The page's Web Locks, except that the first deploy's build lock is asked for only once `granted` resolves.
    const gatedLocks = new Proxy(navigator.locks, {
      get(target, property) {
        if (property !== 'request') {
          return bound(Reflect.get(target, property), target);
        }
        return async (...values: Parameters<LockManager['request']>): Promise<unknown> => {
          if (values[0] === buildLock) {
            requested.resolve();
            await granted.promise;
          }
          return Reflect.apply(target.request, target, values);
        };
      },
    });
    const oldTab = open({ index: first, threads: false, locks: gatedLocks });
    await requested.promise;

    // A tab of the next deploy moves the pointer and collects while the first tab's open has asked for its build lock.
    const next = await fixtureIndex(crypto.randomUUID());
    const newTab = open({ index: next, threads: false });
    await stateOf(newTab, 'replicad');
    await newTab.collectGarbage();
    granted.resolve();
    await expect.poll(async () => lockHeld(buildLock)).toBe(true);
    await newTab.collectGarbage();

    expect(await storedIndexBuilds()).toContain(first.build);
    expect(await blobStored(first, 'openscad', 'openscad-wasm')).toBe(true);
    // The older tab still reads its rows, against the pointer's build (Stores, Index).
    expect(await oldTab.status('openscad')).toMatchObject({ superseded: true });
  });

  it('should report a quota-refused index write at an online open as insufficient storage, not offline', async () => {
    const run = crypto.randomUUID();
    const index = await fixtureIndex(run);
    const refused = refusingPut(kernelPackStateKey('indexes', index.build, location.origin), Promise.resolve());

    const store = open({ index, threads: false, caches: refused });

    expect(await statusOf(store, 'replicad')).toMatchObject({ state: 'error', code: 'INSUFFICIENT_STORAGE' });
    expect(await store.prepare('replicad')).toMatchObject({ status: 'failed', code: 'INSUFFICIENT_STORAGE' });
    expect(await counts(run)).toEqual({});
  });
});
