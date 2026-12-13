// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { KernelAssetIndex } from '#scripts/kernel-asset-index.ts';
import { deleteOrphanWorkerCaches, isWorkerCache } from '#offline/pwa-caches.js';
import {
  blobKey,
  kernelBlobCacheName,
  kernelStateCacheName,
  precacheCacheName,
  resolveClosure,
} from '#offline/kernel-pack-store.js';
import type { KernelPackIndex } from '#offline/kernel-pack-store.js';

const file = (
  url: string,
  integrity: string,
): KernelPackIndex['packs'][string]['variants'][number]['files'][number] => ({
  url,
  integrity,
  byteLength: 10,
  contentType: 'application/wasm',
  kind: 'wasm',
});

const index: KernelPackIndex = {
  schema: 'tau-kernel-assets-v1',
  build: 'sha256-build',
  sealed: false,
  packs: {
    core: {
      packIntegrity: 'sha256-core',
      requires: [],
      variants: [
        {
          target: { runtime: 'browser' },
          byteLength: 20,
          files: [file('/assets/a.js', 'sha384-AAAA'), file('/assets/shared.wasm', 'sha384-SSSS')],
        },
      ],
    },
    picovoxel: {
      packIntegrity: 'sha256-pico',
      requires: ['core'],
      variants: [
        {
          target: { runtime: 'browser', threads: false },
          byteLength: 20,
          files: [file('/assets/pico-single.wasm', 'sha384-PPPP'), file('/assets/shared.wasm', 'sha384-SSSS')],
        },
        {
          target: { runtime: 'browser', threads: true },
          byteLength: 10,
          files: [file('/assets/pico-multi.wasm', 'sha384-MMMM')],
        },
      ],
    },
  },
};

describe('the kernel pack store’s keys and closures (KA4)', () => {
  it('should key a blob by its digest’s algorithm and hex', () => {
    // `q83v` is base64 for the bytes ab cd ef.
    expect(blobKey('sha384-q83v', 'https://tau.new')).toBe('https://tau.new/__tau/blobs/sha384/abcdef');
  });

  it('should refuse an integrity value it cannot key', () => {
    expect(() => blobKey('md5-q83v', 'https://tau.new')).toThrow(/integrity/u);
  });

  it('should name the precache as Workbox names it for the worker’s scope', () => {
    expect(precacheCacheName('https://tau.new/')).toBe('tau-precache-v3-https://tau.new/');
  });

  it('should select the variant of the host’s execution mode, with the packs it requires, each file once', () => {
    const threaded = resolveClosure(index, 'picovoxel', { threads: true, origin: 'https://tau.new' });
    const single = resolveClosure(index, 'picovoxel', { threads: false, origin: 'https://tau.new' });

    expect(threaded?.files.map((entry) => entry.url)).toEqual([
      '/assets/pico-multi.wasm',
      '/assets/a.js',
      '/assets/shared.wasm',
    ]);
    expect(single?.files.map((entry) => entry.url)).toEqual([
      '/assets/pico-single.wasm',
      '/assets/shared.wasm',
      '/assets/a.js',
    ]);
    expect(threaded?.identity).not.toBe(single?.identity);
    expect(resolveClosure(index, 'missing', { threads: false, origin: 'https://tau.new' })).toBeUndefined();
  });

  it('should keep its caches out of every worker cache sweep', async () => {
    expect(isWorkerCache(kernelBlobCacheName)).toBe(false);
    expect(isWorkerCache(kernelStateCacheName)).toBe(false);
    const deleted = await deleteOrphanWorkerCaches({
      keys: async () => [kernelBlobCacheName, kernelStateCacheName, 'tau-precache-v3-https://tau.new/'],
      delete: async () => true,
    });
    expect(deleted).toEqual(['tau-precache-v3-https://tau.new/']);
  });

  it('should read the index the build writes', () => {
    const written: KernelAssetIndex = { schema: 'tau-kernel-assets-v1', build: 'b', sealed: false, packs: {} };
    const read: KernelPackIndex = written;
    expect(read.schema).toBe('tau-kernel-assets-v1');
  });
});
