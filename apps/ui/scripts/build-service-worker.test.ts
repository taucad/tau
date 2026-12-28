/**
 * The service worker kill switch as the build writes it (progressive loading PL7, `TAU_SERVICE_WORKER_KILL_SWITCH`):
 * the built `/service-worker.js` is the retiring worker, run here in a recorded worker global.
 */
// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildServiceWorker,
  readDocumentBuildId,
  retiredServiceWorkerFile,
  serviceWorkerFile,
  serviceWorkerLists,
} from '#scripts/build-service-worker.js';
import { completeDocuments } from '#offline/service-worker-store.js';
import { catalogueListFile, packFileListFile, precacheListFile } from '#scripts/precache-list.js';
import type { ClientBuildView } from '#scripts/precache-list.js';

type Listener = (event: { waitUntil(promise: Promise<unknown>): void }) => void;

describe('the kill switch build (PL7)', () => {
  let buildDirectory = '';
  let result: Awaited<ReturnType<typeof buildServiceWorker>> | undefined;

  beforeAll(async () => {
    buildDirectory = mkdtempSync(join(tmpdir(), 'tau-kill-switch-'));
    mkdirSync(join(buildDirectory, 'client'));
    result = await buildServiceWorker({
      buildDirectory,
      workerSourcePath: resolve(import.meta.dirname, '../app/offline/service-worker-kill-switch.ts'),
      retiringWorkerSourcePath: resolve(import.meta.dirname, '../app/offline/service-worker-kill-switch.ts'),
      classes: [],
      killSwitch: true,
    });
  }, 60_000);

  afterAll(() => {
    rmSync(buildDirectory, { recursive: true, force: true });
  });

  it('should write the retiring worker and an empty precache list, needing no build manifest', () => {
    expect(result).toStrictEqual({ entries: [], bytes: 0 });
    expect(existsSync(join(buildDirectory, 'client', serviceWorkerFile))).toBe(true);
    // The retired /usage worker's URL carries the same retiring worker.
    expect(readFileSync(join(buildDirectory, 'client', retiredServiceWorkerFile), 'utf8')).toBe(
      readFileSync(join(buildDirectory, 'client', serviceWorkerFile), 'utf8'),
    );
    expect(JSON.parse(readFileSync(join(buildDirectory, precacheListFile), 'utf8'))).toStrictEqual([]);
    expect(JSON.parse(readFileSync(join(buildDirectory, catalogueListFile), 'utf8'))).toStrictEqual([]);
    // KA5a: the retiring worker carries no pack list, and the list beside it is empty.
    expect(JSON.parse(readFileSync(join(buildDirectory, packFileListFile), 'utf8'))).toStrictEqual([]);
  });

  it('should activate at once, take every page, delete the worker’s caches and unregister, answering no fetch', async () => {
    const listeners = new Map<string, Listener>();
    const calls: string[] = [];
    const record =
      (name: string) =>
      async (...args: readonly unknown[]): Promise<boolean> => {
        calls.push([name, ...args.map(String)].join(' '));
        return true;
      };
    const worker = {
      addEventListener: (type: string, listener: Listener) => {
        listeners.set(type, listener);
      },
      skipWaiting: record('skipWaiting'),
      clients: { claim: record('claim') },
      caches: {
        keys: async () => ['tau-precache-v2-http://localhost/', 'tau-assets', 'tau-offline-shell-3f9a2c1d', 'other'],
        delete: record('delete'),
      },
      registration: { unregister: record('unregister') },
    };
    // The script's `globalThis` is this context, so the recorded worker global is all it can reach.
    runInNewContext(readFileSync(join(buildDirectory, 'client', serviceWorkerFile), 'utf8'), { ...worker });

    expect([...listeners.keys()].toSorted()).toStrictEqual(['activate', 'install']);
    const run = async (type: string): Promise<void> => {
      const pending: Array<Promise<unknown>> = [];
      listeners.get(type)?.({ waitUntil: (promise) => pending.push(promise) });
      await Promise.all(pending);
    };
    await run('install');
    expect(calls).toStrictEqual(['skipWaiting']);
    await run('activate');
    expect(calls).toStrictEqual([
      'skipWaiting',
      'claim',
      'delete tau-precache-v2-http://localhost/',
      'delete tau-assets',
      'delete tau-offline-shell-3f9a2c1d',
      'unregister',
    ]);
  });
});

describe('readDocumentBuildId (FP3)', () => {
  it('should read the build id a prerendered document publishes, escaped or not', () => {
    expect(readDocumentBuildId('<script>window.ENV = {"TAU_BUILD_ID":"1795134403351"}</script>')).toBe(
      1_795_134_403_351,
    );
    expect(readDocumentBuildId(String.raw`window.__ctx = "{\"TAU_BUILD_ID\":\"42\"}"`)).toBe(42);
  });

  it('should answer 0 for a document that publishes none', () => {
    expect(readDocumentBuildId('<!doctype html><title>Tau</title>')).toBe(0);
  });
});

describe("the worker's lists (offline PWA blueprint revision 6, OW1)", () => {
  const output: Readonly<Record<string, string>> = {
    '__shell/home/index.html': '<script type="module" src="/assets/entry-a.js"></script>',
    'assets/entry-a.js': 'entry',
    'assets/file-manager.worker-b.js': 'import "./fs-c.js";',
    'assets/fs-c.js': 'fs',
    'assets/object-store.worker-d.js': 'object store',
    'assets/viewer-e.js': 'viewer',
    'assets/opencascade_single-f.wasm': 'kernel',
    'tau-kernel-assets.json': JSON.stringify({
      packs: { opencascade: { variants: [{ files: [{ url: '/assets/opencascade_single-f.wasm' }] }] } },
    }),
  };
  const build: ClientBuildView = {
    readText: (relativePath) => output[relativePath],
    exists: (relativePath) => relativePath in output,
    manifest: { 'app/entry.client.tsx': { file: 'assets/entry-a.js' } },
    files: Object.keys(output),
  };
  const home = '/__shell/home/index.html';
  const lists = serviceWorkerLists({
    documents: [{ document: home, roots: [] }],
    build,
    bootWorkers: ['file-manager.worker', 'object-store.worker'],
    sizeOf: (relativePath) => (output[relativePath] ?? '').length,
  });
  const bootFiles = ['/assets/file-manager.worker-b.js', '/assets/fs-c.js', '/assets/object-store.worker-d.js'];

  it('should install the boot workers and keep them out of every class closure', () => {
    expect(lists.files).toStrictEqual([home, '/assets/entry-a.js', ...bootFiles].toSorted());
    expect(lists.closures).toStrictEqual({ [home]: ['/assets/entry-a.js'] });
  });

  it('should still answer a class from its cache when a boot worker failed at install', () => {
    const stored = new Set(lists.files.filter((url) => url !== '/assets/file-manager.worker-b.js'));

    expect([...completeDocuments(lists.closures, (url) => url, stored)]).toStrictEqual([home]);
  });

  it('should leave a kernel pack out of the catalogue by the kernel asset index, not by its name', () => {
    expect(lists.catalogue.map((entry) => entry.url)).not.toContain('/assets/opencascade_single-f.wasm');
    const withoutIndex = serviceWorkerLists({
      documents: [{ document: home, roots: [] }],
      build: {
        ...build,
        readText: (relativePath) => (relativePath === 'tau-kernel-assets.json' ? undefined : output[relativePath]),
        files: Object.keys(output).filter((file) => file !== 'tau-kernel-assets.json'),
      },
    });
    // No index: no wasm is a pack, so an unknown wasm fails safe into the catalogue (S4), where its budget shows it.
    expect(withoutIndex.catalogue.find((entry) => entry.url === '/assets/opencascade_single-f.wasm')?.group).toBe('S4');
  });

  it('should write the catalogue in fill order with each size, the boot tier first and no pack (OW3)', () => {
    expect(lists.catalogue).toStrictEqual([
      ...lists.files.map((url) => ({ url, group: 'boot', bytes: (output[url.slice(1)] ?? '').length })),
      { url: '/assets/viewer-e.js', group: 'S1', bytes: 'viewer'.length },
    ]);
  });
});

describe("the worker's pack list (offline PWA blueprint KA5a)", () => {
  const integrityOf = (text: string): string => `sha384-${createHash('sha384').update(text).digest('base64')}`;
  // The real C# bundle's shape: a fingerprinted runtime script with an unfingerprinted source map beside it, which the
  // receipt never lists, and its reference set, whose name ends like a precompressed twin's.
  const output: Readonly<Record<string, string>> = {
    'assets/opencascade_single-f.wasm': 'kernel',
    'assets/core-g.wasm': 'core',
    'assets/kcl-h.wasm': 'tool',
    'assets/viewer-e.js': 'viewer',
    'csharp-language/4567/_framework/dotnet.runtime.def.js': 'runtime',
    'csharp-language/4567/_framework/dotnet.native.ghi.wasm': 'native',
    'csharp-language/4567/_framework/blazor.boot.json': '{}',
    'csharp-language/4567/references.bin.gz': 'references',
    'csharp-language/4567/_framework/dotnet.runtime.js.map': '{"version":3}',
  };
  const receiptFiles = Object.keys(output).filter((path) => !path.endsWith('.map'));
  const files: Readonly<Record<string, string>> = {
    ...output,
    'tau-kernel-assets.json': JSON.stringify({
      packs: {
        core: { variants: [{ files: [{ url: '/assets/core-g.wasm' }] }] },
        opencascade: {
          variants: [{ files: [{ url: '/assets/opencascade_single-f.wasm' }, { url: '/assets/core-g.wasm' }] }],
        },
      },
    }),
    'tau-asset-receipt.json': JSON.stringify({
      schema: 'tau-ui-asset-receipt-v1',
      algorithm: 'sha384',
      assets: receiptFiles.map((path) => ({
        path,
        bytes: (output[path] ?? '').length,
        integrity: integrityOf(output[path] ?? ''),
      })),
    }),
  };
  const tuple = (path: string, contentType: string): readonly [string, string, number, string] => [
    `/${path}`,
    integrityOf(output[path] ?? ''),
    (output[path] ?? '').length,
    contentType,
  ];
  const expected = [
    tuple('assets/opencascade_single-f.wasm', 'application/wasm'),
    tuple('csharp-language/4567/_framework/blazor.boot.json', 'application/json'),
    tuple('csharp-language/4567/_framework/dotnet.native.ghi.wasm', 'application/wasm'),
    tuple('csharp-language/4567/_framework/dotnet.runtime.def.js', 'text/javascript'),
    tuple('csharp-language/4567/references.bin.gz', 'application/octet-stream'),
  ];

  it('should list every receipt entry isPackUrl names, with its integrity, size and type, and no source map', () => {
    const lists = serviceWorkerLists({
      documents: [],
      build: {
        readText: (relativePath) => files[relativePath],
        exists: (relativePath) => relativePath in files,
        manifest: {},
        files: Object.keys(files),
      },
    });

    expect(lists.packFiles).toStrictEqual(expected);
  });

  it('should embed the list in the built worker and write it beside the precache list', async () => {
    const buildDirectory = mkdtempSync(join(tmpdir(), 'tau-pack-list-'));
    try {
      for (const [path, text] of Object.entries({ ...files, '.vite/manifest.json': '{}' })) {
        mkdirSync(dirname(join(buildDirectory, 'client', path)), { recursive: true });
        writeFileSync(join(buildDirectory, 'client', path), text);
      }
      await buildServiceWorker({
        buildDirectory,
        workerSourcePath: resolve(import.meta.dirname, '../app/offline/service-worker.ts'),
        retiringWorkerSourcePath: resolve(import.meta.dirname, '../app/offline/service-worker-kill-switch.ts'),
        classes: [],
      });

      const worker = readFileSync(join(buildDirectory, 'client', serviceWorkerFile), 'utf8');
      expect(worker).toContain(JSON.stringify(expected));
      expect(worker).not.toContain('__TAU_PACK_FILES');
      expect(JSON.parse(readFileSync(join(buildDirectory, packFileListFile), 'utf8'))).toStrictEqual(expected);
    } finally {
      rmSync(buildDirectory, { recursive: true, force: true });
    }
  }, 120_000);
});
