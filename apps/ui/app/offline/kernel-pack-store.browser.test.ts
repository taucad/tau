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

const blobStored = async (index: KernelPackIndex, pack: string, name: string): Promise<boolean> => {
  const file = index.packs[pack]?.variants[0]?.files.find((candidate) => candidate.url.includes(`name=${name}&`));
  if (file === undefined) {
    throw new Error(`no fixture file ${name}`);
  }
  const blobs = await caches.open(kernelBlobCacheName);
  const stored = await blobs.match(blobKey(file.integrity, location.origin));
  return stored !== undefined;
};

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
    await fetch(`${fixtureBase}/release?run=${encodeURIComponent(run)}`, { cache: 'no-store' });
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
});
