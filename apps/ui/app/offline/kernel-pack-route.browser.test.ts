/**
 * The service worker's kernel route (kernel asset delivery blueprint KA5, Read path, Garbage collection) against real
 * Cache Storage, Web Locks and `crypto.subtle`, in Chromium, Firefox and WebKit: a URL any stored index copy or a
 * first-use entry lists is answered by its digest from the pack store when the blob is stored, with its content type
 * and the origin's isolation headers; a first use stores only verified bytes; collection keeps first-use entries within
 * the budget and never queues behind an install.
 */
import { uint8ArrayToBase64 } from 'uint8array-extras';
import { afterEach, describe, expect, it } from 'vitest';
import {
  blobKey,
  kernelBlobCacheName,
  kernelPackStateKey,
  kernelPackStoreLockName,
  kernelStateCacheName,
  openKernelPackStore,
} from '#offline/kernel-pack-store.js';
import type { FirstUseEntry, KernelPackFile, KernelPackIndex } from '#offline/kernel-pack-store.js';
import {
  collectKernelPacks,
  firstUseRouteFor,
  keepKernelBlobOnFirstUse,
  kernelRouteFor,
  loadKernelRoutes,
  readKernelBlob,
  touchFirstUse,
} from '#offline/kernel-pack-route.js';
import { fixtureBytes, fixtureUrl } from '#offline/kernel-pack-store.fixture.js';

const size = 4096;

const fixtureFile = async (run: string, name: string): Promise<KernelPackFile> => {
  const digest = await crypto.subtle.digest('SHA-384', fixtureBytes(run, name, size));
  return {
    url: fixtureUrl(run, name, size),
    integrity: `sha384-${uint8ArrayToBase64(new Uint8Array(digest))}`,
    byteLength: size,
    contentType: 'application/wasm',
    kind: 'wasm',
  };
};

const indexOf = (run: string, files: readonly KernelPackFile[]): KernelPackIndex => ({
  schema: 'tau-kernel-assets-v1',
  build: `sha256-${run}`,
  sealed: true,
  packs: {
    core: { packIntegrity: `sha256-core-${run}`, requires: [], variants: [] },
    replicad: {
      packIntegrity: `sha256-replicad-${run}`,
      requires: [],
      variants: [{ target: { runtime: 'browser' }, byteLength: size * files.length, files }],
    },
  },
});

/** Keep an index copy as an open of the store would. */
const keepIndex = async (index: KernelPackIndex): Promise<void> => {
  const state = await caches.open(kernelStateCacheName);
  await state.put(kernelPackStateKey('indexes', index.build, location.origin), Response.json(index));
};

const storeBlob = async (run: string, name: string, file: KernelPackFile): Promise<void> => {
  const blobs = await caches.open(kernelBlobCacheName);
  await blobs.put(blobKey(file.integrity, location.origin), new Response(fixtureBytes(run, name, size)));
};

const blobStored = async (file: KernelPackFile): Promise<boolean> => {
  const blobs = await caches.open(kernelBlobCacheName);
  return (await blobs.match(blobKey(file.integrity, location.origin))) !== undefined;
};

const requestFor = (file: KernelPackFile, headers?: HeadersInit): Request =>
  new Request(new URL(file.url, location.origin).href, headers === undefined ? {} : { headers });

/** A fetch that answers every URL from the bytes given, as the HTTP cache would. */
const httpCache =
  (bytes: Uint8Array<ArrayBuffer>) =>
  async (_url: string, init: RequestInit): Promise<Response> => {
    expect(init.cache).toBe('only-if-cached');
    return new Response(bytes);
  };

const noWait = async (): Promise<void> => undefined;

/** A value read from a proxied object, bound to it when it is a method. */
const bound = (value: unknown, target: unknown): unknown =>
  typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value;

afterEach(async () => {
  await caches.delete(kernelBlobCacheName);
  await caches.delete(kernelStateCacheName);
});

describe('the service worker’s kernel route (KA5)', () => {
  it('should answer a URL an index copy lists from the stored blob, with its type and the isolation headers', async () => {
    const run = crypto.randomUUID();
    const wasm = await fixtureFile(run, 'replicad-wasm');
    // An older deploy's copy, which the pointer no longer names: the route reads every copy.
    await keepIndex(indexOf(run, [wasm]));
    await keepIndex(indexOf(`${run}-next`, [await fixtureFile(`${run}-next`, 'replicad-wasm')]));
    await storeBlob(run, 'replicad-wasm', wasm);

    const routes = await loadKernelRoutes({ caches, origin: location.origin });
    const route = kernelRouteFor(routes, requestFor(wasm));

    expect(route).toBeDefined();
    const response = await readKernelBlob(caches, route!);
    expect(response?.status).toBe(200);
    expect(response?.headers.get('content-type')).toBe('application/wasm');
    expect(response?.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(response?.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(new Uint8Array(await response!.arrayBuffer())).toEqual(fixtureBytes(run, 'replicad-wasm', size));
    const module = await WebAssembly.compileStreaming(readKernelBlob(caches, route!) as Promise<Response>).catch(
      (error: unknown) => error,
    );
    // The fixture bytes are not a module: compilation reaches the bytes, so the type did not refuse it first.
    expect(module).toBeInstanceOf(WebAssembly.CompileError);
  });

  it('should leave a listed URL whose blob is not stored, a range request and an unlisted URL to the browser', async () => {
    const run = crypto.randomUUID();
    const wasm = await fixtureFile(run, 'replicad-wasm');
    const js = await fixtureFile(run, 'replicad-js');
    await keepIndex(indexOf(run, [wasm, js]));
    await storeBlob(run, 'replicad-js', js);

    const routes = await loadKernelRoutes({ caches, origin: location.origin });

    expect(kernelRouteFor(routes, requestFor(wasm))).toBeUndefined();
    expect(firstUseRouteFor(routes, requestFor(wasm))).toBeDefined();
    expect(kernelRouteFor(routes, requestFor(js, { range: 'bytes=0-9' }))).toBeUndefined();
    expect(kernelRouteFor(routes, new Request(new URL('/assets/other.wasm', location.origin).href))).toBeUndefined();
    expect(kernelRouteFor(routes, requestFor(js))).toBeDefined();
  });

  it('should store a listed file on its first use only when its bytes match the listed digest', async () => {
    const run = crypto.randomUUID();
    const wasm = await fixtureFile(run, 'replicad-wasm');
    const index = indexOf(run, [wasm]);
    await keepIndex(index);
    const routes = await loadKernelRoutes({ caches, origin: location.origin });
    const route = firstUseRouteFor(routes, requestFor(wasm))!;
    const { url } = requestFor(wasm);
    const tampered = fixtureBytes(run, 'replicad-wasm', size);
    tampered[0] = (tampered[0]! + 1) % 256;

    expect(
      await keepKernelBlobOnFirstUse({
        caches,
        locks: navigator.locks,
        url,
        route,
        origin: location.origin,
        fetchFile: httpCache(tampered),
        wait: noWait,
        delays: [0],
      }),
    ).toBe(false);
    expect(await blobStored(wasm)).toBe(false);

    expect(
      await keepKernelBlobOnFirstUse({
        caches,
        locks: navigator.locks,
        url,
        route,
        origin: location.origin,
        fetchFile: httpCache(fixtureBytes(run, 'replicad-wasm', size)),
        wait: noWait,
        delays: [0],
      }),
    ).toBe(true);
    expect(await blobStored(wasm)).toBe(true);

    // The first-use entry still lists the URL once no index copy does.
    const state = await caches.open(kernelStateCacheName);
    await state.delete(kernelPackStateKey('indexes', index.build, location.origin));
    const reloaded = await loadKernelRoutes({ caches, origin: location.origin });
    expect(kernelRouteFor(reloaded, requestFor(wasm))).toMatchObject({ contentType: 'application/wasm' });
  });

  it('should keep a first use’s blob through a collection that runs between its blob and its entry', async () => {
    const run = crypto.randomUUID();
    const wasm = await fixtureFile(run, 'replicad-wasm');
    const index = indexOf(run, [wasm]);
    // A store opened online wrote the copy `current-index` names, which the worker's collection reads.
    const opened = openKernelPackStore({ index, threads: false });
    await opened.status('replicad');
    opened.close();
    const routes = await loadKernelRoutes({ caches, origin: location.origin });
    const route = firstUseRouteFor(routes, requestFor(wasm))!;
    const { url } = requestFor(wasm);
    const entryKey = kernelPackStateKey('first-use', url, location.origin);
    const writing = Promise.withResolvers<void>();
    const written = Promise.withResolvers<void>();
    // The entry's write waits until the collection has run.
    const gated = new Proxy(caches, {
      get(target, property) {
        if (property !== 'open') {
          return bound(Reflect.get(target, property), target);
        }
        return async (name: string): Promise<Cache> => {
          const cache = await target.open(name);
          return new Proxy(cache, {
            get(inner, member) {
              if (member === 'put') {
                return async (request: RequestInfo | URL, response: Response): Promise<void> => {
                  if (request === entryKey) {
                    writing.resolve();
                    await written.promise;
                  }
                  await inner.put(request, response);
                };
              }
              return bound(Reflect.get(inner, member), inner);
            },
          });
        };
      },
    });

    const keeping = keepKernelBlobOnFirstUse({
      caches: gated,
      locks: navigator.locks,
      url,
      route,
      origin: location.origin,
      fetchFile: httpCache(fixtureBytes(run, 'replicad-wasm', size)),
      wait: noWait,
      delays: [0],
    });
    await writing.promise;
    expect(await blobStored(wasm)).toBe(true);
    const collected = await collectKernelPacks({
      caches,
      locks: navigator.locks,
      origin: location.origin,
      threads: false,
    });
    written.resolve();

    expect(await keeping).toBe(true);
    expect(collected).toBe(0);
    expect(await blobStored(wasm)).toBe(true);
  });

  it('should keep first-use entries within the budget, dropping the least recently used first', async () => {
    const run = crypto.randomUUID();
    const older = await fixtureFile(run, 'older-wasm');
    const newer = await fixtureFile(run, 'newer-wasm');
    const state = await caches.open(kernelStateCacheName);
    const record = async (file: KernelPackFile, name: string, usedAt: string): Promise<void> => {
      await storeBlob(run, name, file);
      const entry: FirstUseEntry = {
        url: new URL(file.url, location.origin).href,
        integrity: file.integrity,
        byteLength: file.byteLength,
        contentType: file.contentType,
        usedAt,
      };
      await state.put(kernelPackStateKey('first-use', entry.url, location.origin), Response.json(entry));
    };
    await record(older, 'older-wasm', '2026-12-01T00:00:00.000Z');
    await record(newer, 'newer-wasm', '2026-12-10T00:00:00.000Z');
    const index = indexOf(run, []);
    const store = openKernelPackStore({ index, threads: false, firstUseBudgetBytes: size * 1.5 });

    await store.collectGarbage();
    store.close();

    expect(await blobStored(newer)).toBe(true);
    expect(await blobStored(older)).toBe(false);
    const routes = await loadKernelRoutes({ caches, origin: location.origin });
    expect(firstUseRouteFor(routes, requestFor(older))).toBeUndefined();
  });

  it('should count a served first-use entry as recently used, at most once an hour', async () => {
    const run = crypto.randomUUID();
    const older = await fixtureFile(run, 'older-wasm');
    const newer = await fixtureFile(run, 'newer-wasm');
    const state = await caches.open(kernelStateCacheName);
    const keyOf = (file: KernelPackFile): string =>
      kernelPackStateKey('first-use', new URL(file.url, location.origin).href, location.origin);
    const record = async (file: KernelPackFile, name: string, usedAt: string): Promise<void> => {
      await storeBlob(run, name, file);
      const entry: FirstUseEntry = {
        url: new URL(file.url, location.origin).href,
        integrity: file.integrity,
        byteLength: file.byteLength,
        contentType: file.contentType,
        usedAt,
      };
      await state.put(keyOf(file), Response.json(entry));
    };
    const usedAt = async (file: KernelPackFile): Promise<string | undefined> => {
      const entry = await state.match(keyOf(file));
      return entry === undefined ? undefined : ((await entry.json()) as FirstUseEntry).usedAt;
    };
    await record(older, 'older-wasm', '2026-12-01T00:00:00.000Z');
    await record(newer, 'newer-wasm', '2026-12-10T00:00:00.000Z');
    const serve = async (file: KernelPackFile, now: string): Promise<void> =>
      touchFirstUse({
        caches,
        url: new URL(file.url, location.origin).href,
        origin: location.origin,
        now: () => new Date(now),
      });

    // Served again within the hour: left as it was.
    await serve(newer, '2026-12-10T00:30:00.000Z');
    expect(await usedAt(newer)).toBe('2026-12-10T00:00:00.000Z');
    // The older entry served now is the more recently used.
    await serve(older, '2026-12-11T00:00:00.000Z');
    expect(await usedAt(older)).toBe('2026-12-11T00:00:00.000Z');
    const store = openKernelPackStore({ index: indexOf(run, []), threads: false, firstUseBudgetBytes: size * 1.5 });

    await store.collectGarbage();
    store.close();

    expect(await blobStored(older)).toBe(true);
    expect(await blobStored(newer)).toBe(false);
  });

  it('should skip the activation’s collection while an install holds the store lock, and run it later', async () => {
    const run = crypto.randomUUID();
    const stray = await fixtureFile(run, 'stray-wasm');
    const index = indexOf(run, []);
    // A store opened online wrote the copy `current-index` names, which the worker's collection reads.
    const opened = openKernelPackStore({ index, threads: false });
    await opened.status('replicad');
    opened.close();
    await storeBlob(run, 'stray-wasm', stray);
    const installing = Promise.withResolvers<void>();
    const holding = Promise.withResolvers<void>();
    const held = navigator.locks.request(kernelPackStoreLockName, { mode: 'shared' }, async () => {
      holding.resolve();
      await installing.promise;
    });
    await holding.promise;

    const skipped = await Promise.race([
      collectKernelPacks({ caches, locks: navigator.locks, origin: location.origin, threads: false }),
      new Promise<'queued'>((resolve) => {
        setTimeout(() => {
          resolve('queued');
        }, 2000);
      }),
    ]);

    expect(skipped).toBe(0);
    expect(await blobStored(stray)).toBe(true);
    installing.resolve();
    await held;
    expect(await collectKernelPacks({ caches, locks: navigator.locks, origin: location.origin, threads: false })).toBe(
      1,
    );
    expect(await blobStored(stray)).toBe(false);
  });
});
