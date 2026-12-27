/**
 * The web app's one service worker on a built app (progressive loading PL7, shell invariants 8 and 9).
 *
 * The real production UI build is served as the deployed site serves it for these purposes: the client output as
 * static files, every other request to the server build, cross-origin isolation headers on every response
 * (`coiMiddleware`). A first visit installs the worker; with the browser then offline, Home (the visitor's `tau-entry`
 * preference set, and the installed app's start URL) and a project created on this device open from the worker, each
 * cross-origin isolated, from the precached shell with its headers replayed. API, auth, data requests and marketing
 * pages are never answered by it, and the precache holds exactly the list the build generated from the route-class
 * registry: no heavy family, wasm or worker asset. Settings, which the precache holds although no document loads it
 * (`workerHeldRoots`), opens offline on a device that never opened it online. Every loader-less app page opens offline
 * from its own prerendered document, which the worker answers only when the navigation fails (offline-first Q4 A).
 *
 * Offline PWA blueprint WP1 adds two rows. R4, a guard that is green today: in a persistent profile, a project whose
 * kernel ran online renders its model offline with no failed kernel request. The U24 probe, report only: whether a
 * `context.route` sees a navigation the worker answers through navigation preload, which says whether U24 can be
 * forced by a route at all or must hold the document at a stand-in server. Its reading never fails the suite.
 *
 * Needs a built UI (`nx run ui:build`). `TAU_E2E_CHROMIUM_EXECUTABLE` points at a Chromium other than Playwright's
 * pinned revision.
 */
// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import type { Server } from 'node:http';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { createRequestHandler } from '@react-router/express';
import { coiMiddleware } from '@taucad/runtime/cross-origin-isolation/express';
import { chromium } from 'playwright';
import type {
  Browser,
  BrowserContext,
  Page,
  Request as PageRequest,
  Response as PageResponse,
  Route,
} from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
/* oxlint-disable no-restricted-imports -- the app's own offline copy: the rows read the words the page shows. */
/* eslint-disable @nx/enforce-module-boundaries -- as above */
import {
  codeNotOnDeviceCopy,
  offlineAvailabilityTitle,
  offlineAvailableCopy,
  offlineNotYetCopy,
  offlineSettledCopy,
  pageNeedsConnectionCopy,
  settingsNeedConnectionCopy,
} from '../../ui/app/lib/offline-copy.ts';
/* eslint-enable @nx/enforce-module-boundaries -- the imports above only */
/* oxlint-enable no-restricted-imports -- the imports above only */
// oxlint-disable-next-line no-restricted-imports -- the registry's own list: the row opens every page it names.
import { offlineDocumentPaths, shellSentinel } from '../../ui/app/lib/route-classes.ts'; // eslint-disable-line @nx/enforce-module-boundaries -- as above
// oxlint-disable-next-line no-restricted-imports -- the build's own pack mapping: the row holds the stored catalogue to it.
import { isPackUrl, readPackSet } from '../../ui/scripts/precache-list.ts'; // eslint-disable-line @nx/enforce-module-boundaries -- as above
// oxlint-disable no-restricted-imports -- The Node-only target runs without browser aliases.
import {
  fillLogPageScript,
  prepareDeploys,
  readFillLog,
  readFillTraffic,
  readPrecachedPaths,
  readVersionWhole,
  saveDataPageScript,
  startDeployServer,
  updateAndReadInstalledPaths,
  waitForWhole,
} from './support/two-deploys.ts';
import type { Deploy, DeployServer, Deploys, FillLogEntry } from './support/two-deploys.ts';
// oxlint-enable no-restricted-imports

type ServerBuild = Parameters<typeof createRequestHandler>[0]['build'];
// oxlint-disable-next-line typescript/no-restricted-types -- Workbox's precache wire value for "no revision".
type PrecacheEntry = { readonly url: string; readonly revision: string | null };

const buildRoot = resolve(import.meta.dirname, '../../ui/build');
const clientRoot = join(buildRoot, 'client');
const workspace = '[data-project-workspace]';
/** Where the report-only rows write what they read; the nightly run uploads it. */
const outputRoot = resolve(import.meta.dirname, '../../../out/test-results/vitest-browser/apps/ui-e2e/test-output');

/**
 * R4's fixture: the smallest builtin replicad example (one extruded, shelled rounded rectangle), the kernel whose wasm
 * the blueprint's profile evidence followed (`evidence/kernel-wasm-by-profile.json`). Remixed from its example page,
 * it becomes a project on this device.
 */
const kernelFixture = '/s/builtin~replicad.hollow-box';
/** A kernel request: the kernel host (`runtime.worker`), replicad's glue and wasm, and the bundler's esbuild. */
const kernelRequest = /^\/assets\/(?:runtime\.worker|replicad|esbuild)[\w.-]*\.(?:js|wasm)$/u;
/**
 * The kernel's wasm: replicad's (`replicad_multi-*.wasm` in this cross-origin-isolated profile, whose `wasm: 'auto'`
 * resolves to multi; `replicad_single-*.wasm` elsewhere) and the bundler's esbuild.
 */
const kernelWasm = /^\/assets\/(?:replicad|esbuild)[\w.-]*\.wasm$/u;
const replicadWasm = /^\/assets\/replicad[\w.-]*\.wasm$/u;
const esbuildWasm = /^\/assets\/esbuild[\w.-]*\.wasm$/u;
/**
 * KA-ON row 6's fixture: the builtin picovoxel.base-box. PicoVoxel's wasm (`pico-*.wasm`, `pico-multi-*.wasm` in this
 * cross-origin-isolated profile) loads through the runtime's wasm loader (`compileWasmStreaming`) with the integrity its
 * chunk registers, so a refused stored copy is retried past the worker; replicad's Emscripten glue fetches its own.
 */
const picovoxelFixture = '/s/builtin~picovoxel.base-box';
const picovoxelWasm = /^\/assets\/pico(?:-multi)?-[\w-]+\.wasm$/u;
/** The file service's two worker bundles, which the install holds from OW1 (`route-classes.ts` `bootWorkers`). */
const fileServiceWorker = /^\/assets\/(?:file-manager|object-store)\.worker-[\w-]+\.js$/u;

/** A request the test server received: its path, and whether the browser sent it as a navigation preload request. */
type ServerRequest = { readonly path: string; readonly navigationPreload: boolean };

const startServer = async (
  build: ServerBuild,
): Promise<{ origin: string; requested: readonly ServerRequest[]; close: () => Promise<void> }> => {
  const app = express();
  const requested: ServerRequest[] = [];
  app.disable('x-powered-by');
  /* Every request the server was asked for, in order: the U24 probe reads whether a navigation reached it, and whether
     as navigation preload, which the browser marks with the `Service-Worker-Navigation-Preload` request header. */
  app.use((request, _response, next) => {
    requested.push({
      path: request.path,
      navigationPreload: request.get('service-worker-navigation-preload') !== undefined,
    });
    next();
  });
  app.use(coiMiddleware());
  app.use('/assets', express.static(join(clientRoot, 'assets'), { immutable: true, maxAge: '1y' }));
  app.use(express.static(clientRoot, { maxAge: '1h' }));
  app.all('*splat', createRequestHandler({ build }));
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    requested,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
};

/**
 * Wait until the worker controls the page and is activated: its precache install has completed. The predicate is
 * synchronous: `waitForFunction` would take an unsettled promise for a truthy answer.
 */
const waitForControllingWorker = async (page: Page, timeout = 60_000): Promise<void> => {
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated', undefined, {
    timeout,
    polling: 250,
  });
};

/** What an open shows: the response's source and headers, and the page's isolation. */
const readOpen = async (
  page: Page,
  // oxlint-disable-next-line typescript/no-restricted-types -- Playwright's `goto` answers `null` for no response.
  response: PageResponse | null,
): Promise<{
  fromServiceWorker: boolean;
  status: number;
  opener: string | undefined;
  embedder: string | undefined;
  servedFromCache: boolean;
  crossOriginIsolated: boolean;
}> => {
  if (response === null) {
    expect.fail('the navigation had no response');
  }
  const headers = await response.allHeaders();
  return {
    fromServiceWorker: response.fromServiceWorker(),
    status: response.status(),
    opener: headers['cross-origin-opener-policy'],
    embedder: headers['cross-origin-embedder-policy'],
    servedFromCache: (headers['server-timing'] ?? '').includes('sw;desc=cache'),
    crossOriginIsolated: await page.evaluate(() => globalThis.crossOriginIsolated),
  };
};

/**
 * Wait until the page's model is drawn: a stage with area is shown and none is busy, and the model has geometry, so
 * Section view is enabled (as `#support/viewer-stage.ts` waits in the browser suites).
 */
const waitForRenderedModel = async (page: Page): Promise<void> => {
  await page.waitForFunction(
    () => {
      const stages = [...document.querySelectorAll<HTMLElement>('[role="application"]')].filter(
        (stage) => stage.getAttribute('aria-label') === 'CAD canvas' && stage.clientWidth > 0 && stage.clientHeight > 0,
      );
      return stages.length > 0 && stages.every((stage) => stage.getAttribute('aria-busy') !== 'true');
    },
    undefined,
    { timeout: 60_000, polling: 250 },
  );
  const sectionView = page
    .getByRole('group', { name: 'Viewer controls' })
    .first()
    .getByRole('button', { name: 'Section view', exact: true });
  await expect.poll(async () => sectionView.getAttribute('aria-disabled'), { timeout: 60_000 }).toBe('false');
};

/**
 * The files of `urls` the service worker does not hold: in none of the origin's caches, which the worker's first-use
 * cache is one of. An HTTP-cache copy is not the worker's. `caches.match` reads Cache Storage directly and makes no
 * request, so the probe never reaches the worker and cannot start the first-use copy it waits for.
 */
const readUnheldFiles = async (page: Page, urls: readonly string[]): Promise<readonly string[]> =>
  page.evaluate(async (files) => {
    const held = await Promise.all(files.map(async (url) => (await caches.match(url)) !== undefined));
    return files.filter((_url, index) => !held[index]);
  }, urls);

/** The build's pack list (`build/service-worker-packs.json`, KA5a): `[url, integrity, bytes, contentType]` tuples. */
const readPackFiles = (): ReadonlyArray<readonly [string, string, number, string]> =>
  JSON.parse(readFileSync(join(buildRoot, 'service-worker-packs.json'), 'utf8')) as Array<
    readonly [string, string, number, string]
  >;

/** A pack file's key in the pack store (`blobKey` in `kernel-pack-store.ts`): its digest, as a path. */
const blobPathOf = (integrity: string): string => {
  const at = integrity.indexOf('-');
  return `/__tau/blobs/${integrity.slice(0, at)}/${Buffer.from(integrity.slice(at + 1), 'base64').toString('hex')}`;
};

/**
 * The pack files of `urls` the pack store does not hold (by the build's pack list and their digests). `caches.match`
 * with a cache name opens no cache and reaches no worker. A URL the list does not name counts as not stored.
 */
const readUnstoredPackFiles = async (page: Page, urls: readonly string[]): Promise<readonly string[]> => {
  const byPath = new Map(readPackFiles().map(([url, integrity]) => [url, blobPathOf(integrity)]));
  const keys = urls.map((url) => {
    const path = byPath.get(new URL(url).pathname);
    return path === undefined ? undefined : new URL(path, url).href;
  });
  const held = await page.evaluate(
    async (blobKeys) =>
      Promise.all(
        blobKeys.map(async (key) =>
          key === null ? false : (await caches.match(key, { cacheName: 'tau-kernel-blobs-v1' })) !== undefined,
        ),
      ),
    keys.map((key) => key ?? null),
  );
  return urls.filter((_url, index) => !held[index]);
};

/** The paths `tau-assets-v3` holds that the build's pack list names: none once the pack store keeps packs (KA-ON). */
const readAssetCachePackFiles = async (page: Page): Promise<readonly string[]> => {
  const listed = new Set(readPackFiles().map(([url]) => url));
  const stored = await page.evaluate(async () => {
    if (!(await caches.has('tau-assets-v3'))) {
      return [];
    }
    const cache = await caches.open('tau-assets-v3');
    const keys = await cache.keys();
    return keys.map((request) => new URL(request.url).pathname);
  });
  return stored.filter((path) => listed.has(path) || path.startsWith('/csharp-language/'));
};

/**
 * The U24 probe's verdict from what it read. Conclusive only when the worker answered the navigation; a route that could
 * not be installed, or an error after a navigation that succeeded (reading it, or removing the route), is inconclusive,
 * never a broken navigation. Every request the route saw for the probed path decides it, classified only by whether the
 * worker sent it; the navigation preload requests the server received are measured at the server, never inferred.
 */
const readProbeVerdict = (reading: {
  setupError: string | undefined;
  routeError: string | undefined;
  navigationError: string | undefined;
  readError: string | undefined;
  navigationPreload: NavigationPreloadState | undefined;
  fromServiceWorker: boolean | undefined;
  routed: ReadonlyArray<{ fromServiceWorker: boolean }>;
  serverPreloadRequests: number;
}): string => {
  if (reading.setupError !== undefined) {
    return 'inconclusive: the probe could not install the worker';
  }
  if (reading.routeError !== undefined) {
    return 'inconclusive: the probe could not install the context route';
  }
  if (reading.navigationPreload?.enabled !== true) {
    return 'inconclusive: navigation preload was not enabled';
  }
  if (reading.navigationError !== undefined) {
    return 'a context route breaks the preload navigation';
  }
  if (reading.readError !== undefined) {
    return 'inconclusive: the probe could not read the navigation';
  }
  if (reading.fromServiceWorker !== true) {
    return 'inconclusive: the worker did not answer the navigation';
  }
  if (reading.routed.length === 0) {
    return 'no context route sees a request for the navigation: U24 must hold the document at a stand-in server';
  }
  if (reading.routed.some((entry) => !entry.fromServiceWorker)) {
    return 'a context route sees the page’s request for the navigation: U24 can be forced by a route';
  }
  return reading.serverPreloadRequests === 0
    ? 'a context route sees only the worker’s own fetch, and the server received no navigation preload request: U24 can be forced by a route'
    : 'inconclusive: a context route sees only the worker’s own fetch, and the server also received a navigation preload request the route did not see';
};

/**
 * Settles with `work`, or rejects once `ms` pass, so a step that hangs is recorded, not the test's timeout. `work` is
 * awaited inside, so a rejection that comes after the bound is handled, never unhandled.
 */
const within = async <T>(work: Promise<T>, ms: number, what: string): Promise<T> => {
  const settled = (async (): Promise<{ value: T } | { error: unknown }> => {
    try {
      return { value: await work };
    } catch (error) {
      return { error };
    }
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      settled,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${what} did not settle within ${String(ms)} ms`));
        }, ms);
      }),
    ]);
    if ('error' in outcome) {
      throw outcome.error instanceof Error ? outcome.error : new Error(String(outcome.error));
    }
    return outcome.value;
  } finally {
    clearTimeout(timer);
  }
};

const isolatedFromCache = {
  fromServiceWorker: true,
  status: 200,
  opener: 'same-origin',
  embedder: 'require-corp',
  servedFromCache: true,
  crossOriginIsolated: true,
};

describe('the web app’s service worker on a built app (PL7)', () => {
  let browser: Browser | undefined;
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let context: BrowserContext | undefined;
  let precache: readonly PrecacheEntry[] = [];
  let catalogue: ReadonlyArray<{ readonly url: string; readonly group: string }> = [];
  let packs: ReadonlySet<string> = new Set();

  beforeAll(async () => {
    const build = (await import(pathToFileURL(join(buildRoot, 'server/index.js')).href)) as ServerBuild;
    precache = JSON.parse(await readFile(join(buildRoot, 'service-worker-precache.json'), 'utf8')) as PrecacheEntry[];
    catalogue = JSON.parse(await readFile(join(buildRoot, 'service-worker-catalogue.json'), 'utf8')) as Array<{
      url: string;
      group: string;
    }>;
    packs = readPackSet({
      readText: (path) =>
        existsSync(join(clientRoot, path)) ? readFileSync(join(clientRoot, path), 'utf8') : undefined,
    });
    server = await startServer(build);
    browser = await chromium.launch({ executablePath: process.env['TAU_E2E_CHROMIUM_EXECUTABLE'] });
    context = await browser.newContext();
    // The first-visit analytics banner stays out, as in every other UI e2e context: Do Not Track suppresses it.
    await context.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
    });
  }, 120_000);

  /** What a row started that outlives it (its deploys' copies, its fault server), removed after it. */
  const rowCleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of rowCleanups.splice(0).toReversed()) {
      // oxlint-disable-next-line no-await-in-loop -- a row's servers and copies, removed in turn.
      await cleanup();
    }
  });

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await server?.close();
  });

  const origin = (): string => server?.origin ?? expect.fail('the server did not start');
  const newPage = async (): Promise<Page> => (context ?? expect.fail('the browser did not start')).newPage();

  it('should open Home and a local project offline from the worker, cross-origin isolated', async () => {
    await context?.addCookies([{ name: 'tau-entry', value: 'app', url: origin() }]);
    const page = await newPage();
    await page.goto(`${origin()}/projects/new`);
    await waitForControllingWorker(page);

    await page.locator('input#project-name').fill('Offline gearbox');
    await page.getByRole('button', { name: /Create Project/u }).click();
    await page.waitForURL(/\/w\/[^/]+\/[^/?]+$/u, { timeout: 60_000 });
    await page.locator(workspace).waitFor({ timeout: 60_000 });
    const projectUrl = page.url();
    // Opened online under the worker, so the deferred files the project needs are cached on first use.
    await page.goto(projectUrl, { waitUntil: 'networkidle' });
    await page.locator(workspace).waitFor({ timeout: 60_000 });
    await page.close();

    await context?.setOffline(true);
    try {
      const offline = await newPage();
      const project = await readOpen(offline, await offline.goto(projectUrl));
      expect(project).toStrictEqual(isolatedFromCache);
      await offline.locator(workspace).waitFor({ timeout: 60_000 });
      expect(await offline.getByRole('heading', { name: 'Something went wrong' }).count()).toBe(0);

      const home = await readOpen(offline, await offline.goto(`${origin()}/`));
      expect(home).toStrictEqual(isolatedFromCache);
      await offline.getByRole('main').waitFor({ timeout: 60_000 });

      // The installed app's start URL opens Home whatever the preference.
      await context?.clearCookies({ name: 'tau-entry' });
      const launch = await readOpen(offline, await offline.goto(`${origin()}/?source=pwa`));
      expect(launch).toStrictEqual(isolatedFromCache);
      await offline.getByRole('main').waitFor({ timeout: 60_000 });
      await offline.close();
    } finally {
      await context?.setOffline(false);
    }
  }, 300_000);

  it('should open Settings offline when it was never opened online: a local section saves, a server section says it is offline', async () => {
    // A context of its own: Settings must never have been opened online here, so nothing but the precache holds it.
    const fresh = await (browser ?? expect.fail('the browser did not start')).newContext();
    try {
      await fresh.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
      });
      await fresh.addCookies([{ name: 'tau-entry', value: 'app', url: origin() }]);
      const online = await fresh.newPage();
      await online.goto(`${origin()}/`);
      await waitForControllingWorker(online);
      await online.close();

      await fresh.setOffline(true);
      const page = await fresh.newPage();
      const home = await readOpen(page, await page.goto(`${origin()}/?settings=account`));
      expect(home).toStrictEqual(isolatedFromCache);
      // Settings settles once its code has loaded or failed to: then each expectation names the defect at once.
      const account = page.getByRole('region', { name: 'Account settings' });
      await account.waitFor({ timeout: 60_000 });
      await account.getByRole('status', { name: 'Loading settings' }).waitFor({ state: 'detached', timeout: 60_000 });
      expect(
        await page.getByRole('alert', { name: 'Settings unavailable' }).count(),
        'Settings did not load offline: its code is not in the precache (workerHeldRoots)',
      ).toBe(0);
      // A section that needs the server says so in place; the rest of Settings stays usable.
      const offlineNotice = account.getByRole('status').filter({ hasText: settingsNeedConnectionCopy[1] });
      expect(await offlineNotice.count(), 'Account shows no offline notice in place of its settings').toBe(1);
      expect(await offlineNotice.textContent()).toContain(settingsNeedConnectionCopy[0]);

      await page.getByRole('navigation', { name: 'Settings navigation' }).getByText('Compute', { exact: true }).click();
      const compute = page.getByRole('region', { name: 'Compute settings' });
      const reuse = compute.getByRole('combobox', { name: 'Reuse results' });
      await reuse.click({ timeout: 60_000 });
      await page.getByRole('option', { name: 'Off' }).click();
      await expect.poll(async () => reuse.textContent()).toBe('Off');

      // Saved on the device: a second offline open reads it back.
      await page.goto(`${origin()}/?settings=compute`);
      const reopened = page
        .getByRole('region', { name: 'Compute settings' })
        .getByRole('combobox', { name: 'Reuse results' });
      await reopened.waitFor({ timeout: 60_000 });
      expect(await reopened.textContent()).toBe('Off');
      await page.close();
    } finally {
      await fresh.close();
    }
  }, 300_000);

  /*
   * B1 (offline PWA blueprint revision 6, OW1): the file service starts offline from the precache alone. The install's
   * boot tier holds the file service's two workers (`route-classes.ts` `bootWorkers`), so with every other worker cache
   * deleted and the HTTP cache cleared, an offline open of a local project and of Home gets both from the worker, and
   * the file service does not fail to start. Before OW1 no class's closure held them (blueprint Finding 4): both
   * requests failed and the project showed the file service's start failure. The project's own lazy code (the kernel
   * runtime's client, the panes) is outside the boot tier: its pages ask for the fill as any app page does (OW3), and
   * the open reads whatever the fill stored by then, so the row reads the frame and the file service, not the
   * workspace. A pane whose chunk is not stored yet says so in place (WP4), never with the error page.
   */
  it('B1: should start the file service offline from the precache alone, the worker answering its two workers', async () => {
    const fresh = await (browser ?? expect.fail('the browser did not start')).newContext();
    try {
      await fresh.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
      });
      await fresh.addCookies([{ name: 'tau-entry', value: 'app', url: origin() }]);
      const online = await fresh.newPage();
      await online.goto(`${origin()}/projects/new`);
      await waitForControllingWorker(online);
      await online.locator('input#project-name').fill('Precached gearbox');
      await online.getByRole('button', { name: /Create Project/u }).click();
      await online.waitForURL(/\/w\/[^/]+\/[^/?]+$/u, { timeout: 60_000 });
      await online.locator(workspace).waitFor({ timeout: 60_000 });
      const projectUrl = online.url();
      const bootWorkerFiles = precache.map((entry) => entry.url).filter((url) => fileServiceWorker.test(url));

      // Only the precache is left: every other worker cache and the browser's HTTP cache go.
      await online.evaluate(async () => {
        for (const name of await caches.keys()) {
          if (!name.startsWith('tau-precache-')) {
            // oxlint-disable-next-line no-await-in-loop -- a handful of caches, deleted in turn.
            await caches.delete(name);
          }
        }
      });
      const session = await fresh.newCDPSession(online);
      await session.send('Network.clearBrowserCache');
      await session.detach();
      const unheld = await readUnheldFiles(online, bootWorkerFiles);
      await online.close();

      await fresh.setOffline(true);
      const page = await fresh.newPage();
      /** Each file service worker request of the open under way: its answer, or `failed`. */
      let answers: string[] = [];
      page.on('response', (response) => {
        const { pathname } = new URL(response.url());
        if (fileServiceWorker.test(pathname)) {
          answers.push(
            `${pathname} ${String(response.status())}${response.fromServiceWorker() ? ' from the worker' : ''}`,
          );
        }
      });
      page.on('requestfailed', (request) => {
        const { pathname } = new URL(request.url());
        if (fileServiceWorker.test(pathname)) {
          answers.push(`${pathname} failed`);
        }
      });
      const fileServiceFailure = page.getByRole('alert').filter({ visible: true, hasText: /file service/u });
      /** What an offline open shows once both workers were asked for, or after 60 s. */
      const readFileService = async (): Promise<{ answers: string[]; alerts: string[]; error: number }> => {
        await expect
          .poll(() => new Set(answers.map((answer) => answer.split(' ')[0])).size, { timeout: 60_000 })
          .toBe(2)
          .catch(() => undefined);
        // A start failure is shown once the file service gives up on its worker: give it the time to say so.
        await expect
          .poll(async () => fileServiceFailure.count(), { timeout: 5000 })
          .toBeGreaterThan(0)
          .catch(() => undefined);
        const read = {
          answers: [...new Set(answers)].toSorted(),
          alerts: await fileServiceFailure.allTextContents(),
          error: await page.getByRole('heading', { name: 'Something went wrong' }).count(),
        };
        answers = [];
        return read;
      };
      const fromWorker = bootWorkerFiles.map((url) => `${url} 200 from the worker`).toSorted();

      const project = await readOpen(page, await page.goto(projectUrl));
      expect(project).toStrictEqual(isolatedFromCache);
      const projectRead = await readFileService();
      const frame = await page.locator('[data-slot="workspace-frame"]').count();
      const home = await readOpen(page, await page.goto(`${origin()}/`));
      expect(home).toStrictEqual(isolatedFromCache);
      const homeRead = await readFileService();
      await page.close();

      expect(
        { project: projectRead, frame, home: homeRead },
        'the file service offline, from the precache alone',
      ).toStrictEqual({
        project: { answers: fromWorker, alerts: [], error: 0 },
        frame: 1,
        home: { answers: fromWorker, alerts: [], error: 0 },
      });
      expect(bootWorkerFiles, "the install list holds the file service's two workers").toHaveLength(2);
      expect(unheld, 'the worker holds them with the first-use and HTTP caches gone').toStrictEqual([]);
    } finally {
      await fresh.close();
    }
  }, 300_000);

  it('should open every loader-less app page offline from its own document, and none from it online (Q4 A)', async () => {
    const fresh = await (browser ?? expect.fail('the browser did not start')).newContext();
    try {
      await fresh.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
      });
      const online = await fresh.newPage();
      await online.goto(`${origin()}/projects`);
      await waitForControllingWorker(online);
      // Online every app page is the function's document (Principal ruling 1), worker or not.
      const live = await readOpen(online, await online.goto(`${origin()}/usage`));
      expect(live.servedFromCache, '/usage online came from the precache').toBe(false);
      await online.close();

      await fresh.setOffline(true);
      const page = await fresh.newPage();
      // A sentinel shell's path is opened at a real URL of its page (a project preview). `/convert` is named: its
      // three.js closure enters the boot tier through its `offline` page (OW5).
      for (const path of [...new Set([...offlineDocumentPaths, '/convert'])].map((prerendered) =>
        prerendered.replaceAll(shellSentinel, 'offline-sample'),
      )) {
        // oxlint-disable-next-line no-await-in-loop -- one page, opened at each path in turn.
        const open = await readOpen(page, await page.goto(`${origin()}${path}`));
        expect(open, path).toStrictEqual(isolatedFromCache);
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await page.getByRole('main').waitFor({ timeout: 60_000 });
        // oxlint-disable-next-line no-await-in-loop -- as above.
        expect(await page.getByRole('heading', { name: 'Something went wrong' }).count(), path).toBe(0);
        // oxlint-disable-next-line no-await-in-loop -- as above.
        expect(await page.getByRole('heading', { level: 1, name: pageNeedsConnectionCopy[0] }).count(), path).toBe(0);
      }
      // Pages that need the server, and any URL no page claims: Tau's own notice, never the browser's error page.
      // `/` and `/?website` too: this context sets no `tau-entry`, so they are marketing, which the notice stands for offline.
      for (const path of [
        '/auth/cli',
        '/machines/host-1/machine-1',
        '/import/https/example.com/a',
        '/no-such-page',
        '/',
        '/?website',
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- one page, opened at each path in turn.
        const open = await readOpen(page, await page.goto(`${origin()}${path}`));
        expect(open, path).toStrictEqual(isolatedFromCache);
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await page.getByRole('heading', { level: 1, name: pageNeedsConnectionCopy[0] }).waitFor({ timeout: 60_000 });
        // oxlint-disable-next-line no-await-in-loop -- as above.
        expect(await page.getByText(pageNeedsConnectionCopy[1]).count(), path).toBe(1);
      }
      await page.close();
    } finally {
      await fresh.close();
    }
  }, 300_000);

  it('should leave API, auth, data and marketing requests to the network', async () => {
    const page = await newPage();
    await page.goto(`${origin()}/projects`);
    await waitForControllingWorker(page);

    const fetchFromPage = async (path: string): Promise<PageResponse> => {
      const [response] = await Promise.all([
        page.waitForResponse((candidate) => new URL(candidate.url()).pathname === path),
        page.evaluate(async (url) => {
          await fetch(url).catch(() => undefined);
        }, path),
      ]);
      return response;
    };
    /* oxlint-disable no-await-in-loop -- One request at a time, so each response is matched to its own path. */
    for (const path of [
      '/api/v1/projects',
      '/auth/get-session',
      '/_.data',
      '/w/home/bracket-v2.data',
      '/health/build',
    ]) {
      const response = await fetchFromPage(path);
      expect(response.fromServiceWorker(), path).toBe(false);
    }
    // A navigation is answered with the browser's own request (navigation preload, FP1 of Brain
    // `research/pl7-service-worker-staging-defects-blueprint.md`), so it passes through the worker: what matters is
    // that the answer is the network's, never a cached document.
    for (const path of ['/pricing', '/auth/sign-in']) {
      const response = await page.goto(`${origin()}${path}`);
      const headers = await response?.allHeaders();
      expect(headers?.['server-timing'] ?? '', path).not.toContain('sw;desc=cache');
    }
    /* oxlint-enable no-await-in-loop */
    // `/` without the app preference is marketing: the network's answer, never the cached Home shell.
    await context?.clearCookies({ name: 'tau-entry' });
    const marketing = await page.goto(`${origin()}/`);
    const marketingHeaders = await marketing?.allHeaders();
    expect(marketingHeaders?.['server-timing'] ?? '').not.toContain('sw;desc=cache');
    await page.close();
  }, 120_000);

  it('should store exactly the generated catalogue, S4 wasm included and no pack, and keep no API or data response anywhere', async () => {
    const page = await newPage();
    await page.goto(`${origin()}/projects`);
    await waitForControllingWorker(page);
    // The install stores the boot tier; the fill, asked for by this idle app page, stores the rest (OW3).
    await waitForWhole(page);

    const stored = await page.evaluate(async () => {
      const names = await caches.keys();
      return Promise.all(
        names.map(async (name) => {
          const cache = await caches.open(name);
          const keys = await cache.keys();
          return {
            name,
            urls: keys.map((request) => {
              const url = new URL(request.url);
              url.searchParams.delete('__WB_REVISION__');
              return `${url.pathname}${url.search}`;
            }),
          };
        }),
      );
    });
    const precached = stored.find((cache) => cache.name.startsWith('tau-precache-'));
    expect(precached?.urls.toSorted()).toStrictEqual(catalogue.map((entry) => entry.url).toSorted());
    const storedWasm = (precached?.urls ?? []).filter((url) => url.endsWith('.wasm'));
    expect(storedWasm.length, 'S4 wasm is in the catalogue').toBeGreaterThan(0);
    // No pack: the kernel asset index read through the mapping (`readPackSet`), and every csharp-language file.
    expect(storedWasm.filter((url) => isPackUrl(url, packs))).toStrictEqual([]);
    expect(packs.size, 'the build indexes kernel packs').toBeGreaterThan(0);
    expect(
      stored
        .map((cache) => cache.name)
        .filter((name) => !name.startsWith('tau-precache-'))
        .toSorted(),
    ).toStrictEqual(
      // The asset cache carries the cache version since FP3 (`pwa-messages.ts`), and the version records (offline PWA
      // blueprint OW2) hold the worker's own bookkeeping, under paths no deploy serves. So does the kernel pack store's
      // state (KA-ON), present once an earlier row of this context used a listed file. No blobs' cache: no pack stored.
      [
        ...['tau-assets-v3', 'tau-kernel-state-v1'].filter((name) => stored.some((cache) => cache.name === name)),
        'tau-versions-v3',
      ],
    );
    const records = stored
      .filter((cache) => cache.name === 'tau-versions-v3' || cache.name === 'tau-kernel-state-v1')
      .flatMap((cache) => cache.urls);
    expect(records.filter((url) => !url.startsWith('/__tau/'))).toStrictEqual([]);
    const everything = stored.flatMap((cache) => cache.urls);
    expect(everything.filter((url) => /\.data|^\/api\/|^\/auth\/|^\/health\//u.test(url))).toStrictEqual([]);
    expect(precache.filter((entry) => entry.url.endsWith('.wasm'))).toStrictEqual([]);
    await page.close();
  }, 120_000);

  /** A fresh context with the suite's page scripts and preference: Do Not Track, `tau-entry=app`, and `scripts`. */
  const freshContext = async (scripts: readonly string[] = [], at = origin()): Promise<BrowserContext> => {
    const fresh = await (browser ?? expect.fail('the browser did not start')).newContext();
    await fresh.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
    });
    for (const script of scripts) {
      // oxlint-disable-next-line no-await-in-loop -- a page script or two, added in order.
      await fresh.addInitScript(script);
    }
    await fresh.addCookies([{ name: 'tau-entry', value: 'app', url: at }]);
    return fresh;
  };

  /** Create a local project from `/projects/new` online, of the kernel `kernel` names when given; returns its URL. */
  const createProject = async (page: Page, name: string, kernel?: string): Promise<string> => {
    await page.goto(`${origin()}/projects/new`);
    await waitForControllingWorker(page);
    await page.locator('input#project-name').fill(name);
    if (kernel !== undefined) {
      await page.getByRole('radiogroup').getByText(kernel, { exact: true }).click();
    }
    await page.getByRole('button', { name: /Create Project/u }).click();
    await page.waitForURL(/\/w\/[^/]+\/[^/?]+$/u, { timeout: 60_000 });
    await page.locator(workspace).waitFor({ timeout: 60_000 });
    return page.url();
  };

  /** Leave only the precache and the version records, and clear the HTTP cache: only the worker's catalogue answers. */
  const keepOnlyPrecache = async (fresh: BrowserContext, page: Page): Promise<void> => {
    await page.evaluate(async () => {
      for (const name of await caches.keys()) {
        if (!name.startsWith('tau-precache-') && name !== 'tau-versions-v3') {
          // oxlint-disable-next-line no-await-in-loop -- a handful of caches, deleted in turn.
          await caches.delete(name);
        }
      }
    });
    const session = await fresh.newCDPSession(page);
    await session.send('Network.clearBrowserCache');
    await session.detach();
  };

  /*
   * F1 (offline PWA blueprint revision 6, OW3): once the fill has made the version whole, offline, a local KCL project
   * opens and draws its workspace; its `main.kcl` opens in the editor and takes typing, and the KCL language service
   * starts (its worker and wasm, S4, from the catalogue) and reports a diagnostic for what was typed; the viewer's and
   * Settings' chunks import; a never-visited route opens. No module fails to load, and no same-origin request fails
   * except packs, the API and the replicad runtime source map (Risks); no S4 file is among the failures. Before OW3
   * the project's lazy code was outside the precache and the open stopped at "Couldn't open this project. You're
   * offline."
   */
  it('F1: should open a local project, edit its KCL file with its language service, import the viewer and Settings and open a never-visited route offline once whole', async () => {
    const fresh = await freshContext();
    try {
      const online = await fresh.newPage();
      const projectUrl = await createProject(online, 'Filled gearbox', 'Zoo (KCL)');
      await online.goto(`${origin()}/projects`);
      await waitForWhole(online);
      await keepOnlyPrecache(fresh, online);
      await online.close();

      await fresh.setOffline(true);
      const page = await fresh.newPage();
      const failed: string[] = [];
      const moduleErrors: string[] = [];
      page.on('requestfailed', (request) => {
        const url = new URL(request.url());
        // A request the page itself abandoned (a navigation away) is no failure of the device's catalogue.
        if (url.origin === origin() && request.failure()?.errorText !== 'net::ERR_ABORTED') {
          failed.push(url.pathname);
        }
      });
      page.on('console', (message) => {
        if (
          /Failed to fetch dynamically imported module|error loading dynamically imported module/iu.test(message.text())
        ) {
          moduleErrors.push(message.text());
        }
      });
      const project = await readOpen(page, await page.goto(projectUrl));
      expect(project).toStrictEqual(isolatedFromCache);
      await page.locator(workspace).waitFor({ timeout: 60_000 });

      // The editor: open `main.kcl` from the Files pane, as a person does with the command search, and type into it.
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      await page.getByPlaceholder('Search projects, chats, and actions…').fill('Open files');
      await page.getByText('Open files', { exact: true }).click();
      await page.getByRole('treeitem', { name: 'main.kcl', exact: true }).first().click({ timeout: 60_000 });
      const editor = page.locator('.cm-editor .cm-content').first();
      await editor.waitFor({ timeout: 60_000 });
      await editor.click();
      await page.keyboard.press('ControlOrMeta+End');
      const typed = 'offlineTyped = (';
      await page.keyboard.type(`\n${typed}`);
      await expect.poll(async () => editor.textContent(), { timeout: 30_000 }).toContain(typed);
      // The language service answers: its diagnostic for the unclosed expression just typed.
      await expect
        .poll(async () => page.locator('.cm-editor .cm-lintRange-error, .cm-editor .cm-lint-marker-error').count(), {
          timeout: 90_000,
          interval: 500,
        })
        .toBeGreaterThan(0);

      const projectState = {
        frame: await page.locator('[data-slot="workspace-frame"]').count(),
        error: await page.getByRole('heading', { name: 'Something went wrong' }).count(),
        offlineOpen: await page.getByText(/Couldn.t open this project/u).count(),
      };
      // The viewer's and Settings' chunks, imported as source text (the runner rewrites an `import()` it compiles).
      const chunks = catalogue
        .map((entry) => entry.url)
        .filter((url) => /^\/assets\/(?:chat-viewer|settings-content)-[\w-]{8}\.js$/u.test(url));
      expect(chunks).toHaveLength(2);
      const imports: Record<string, string> = {};
      for (const url of chunks) {
        // oxlint-disable-next-line no-await-in-loop -- one import at a time, each answer named.
        imports[url] = await page.evaluate<string>(
          `import(${JSON.stringify(url)}).then(() => 'resolved', (error) => String(error))`,
        );
      }

      const settings = await readOpen(page, await page.goto(`${origin()}/projects?settings=compute`));
      expect(settings.status).toBe(200);
      await page.getByRole('dialog').first().waitFor({ timeout: 30_000 });
      const settingsError = await page.getByRole('heading', { name: 'Something went wrong' }).count();
      // A route this device never opened: its own offline document, from the worker.
      const neverVisited = offlineDocumentPaths.find((path) => !['/projects', '/projects/new', '/'].includes(path));
      if (neverVisited === undefined) {
        expect.fail('the registry names no other offline page');
      }
      const route = await readOpen(page, await page.goto(`${origin()}${neverVisited}`));
      await page.getByRole('main').waitFor({ timeout: 30_000 });
      const routeError = await page.getByRole('heading', { name: 'Something went wrong' }).count();
      await page.close();

      const s4 = new Set(catalogue.filter((entry) => entry.group === 'S4').map((entry) => entry.url));
      const unexpected = [...new Set(failed)].filter(
        (path) =>
          !isPackUrl(path, packs) &&
          !/^\/(?:v1|api|auth|health)\//u.test(path) &&
          !path.endsWith('.data') &&
          !path.endsWith('.map'),
      );
      expect({
        projectState,
        imports,
        settingsError,
        route: { status: route.status, fromServiceWorker: route.fromServiceWorker, error: routeError },
        moduleErrors,
        unexpected,
        s4Failures: failed.filter((path) => s4.has(path)),
      }).toStrictEqual({
        projectState: { frame: 1, error: 0, offlineOpen: 0 },
        imports: Object.fromEntries(chunks.map((url) => [url, 'resolved'])),
        settingsError: 0,
        route: { status: 200, fromServiceWorker: true, error: 0 },
        moduleErrors: [],
        unexpected: [],
        s4Failures: [],
      });
    } finally {
      await fresh.setOffline(false).catch(() => undefined);
      await fresh.close();
    }
  }, 600_000);

  /*
   * The fill window (offline PWA blueprint revision 6, OW3; F7's words): a version not yet whole can hold the
   * project's open code and not the viewer's chunk. Offline, the viewer's pane then says the code is not on this
   * device (WP4) and the rest of the workspace stays; the error page ("Something went wrong") must not replace the
   * workspace. The row makes that state exactly: the version filled whole, then the viewer's chunk deleted from the
   * precache (the worker finds it gone and passes the request to the network, which is offline). Before the viewer's
   * chunk boundary the pane's failed import reached the route's error page.
   */
  it('should show WP4’s words in the viewer’s pane, not the error page, when the version lacks the viewer’s chunk offline', async () => {
    const fresh = await freshContext();
    try {
      const online = await fresh.newPage();
      const projectUrl = await createProject(online, 'Window gearbox');
      await online.goto(`${origin()}/projects`);
      await waitForWhole(online);
      await keepOnlyPrecache(fresh, online);
      const viewer = catalogue.find((entry) => /^\/assets\/chat-viewer-[\w-]{8}\.js$/u.test(entry.url))?.url;
      if (viewer === undefined) {
        expect.fail('the catalogue holds no viewer chunk');
      }
      const deleted = await online.evaluate(async (url) => {
        const names = await caches.keys();
        const name = names.find((candidate) => candidate.startsWith('tau-precache-'));
        const cache = name === undefined ? undefined : await caches.open(name);
        return cache === undefined ? false : cache.delete(url);
      }, viewer);
      expect(deleted).toBe(true);
      await online.close();

      await fresh.setOffline(true);
      const page = await fresh.newPage();
      const project = await readOpen(page, await page.goto(projectUrl));
      expect(project).toStrictEqual(isolatedFromCache);
      // The pane's alert (`PanelEmptyState` owns its `data-slot`), inside the workspace's frame.
      const failedPane = page
        .locator('[data-slot="workspace-frame"]')
        .getByRole('alert')
        .filter({ hasText: codeNotOnDeviceCopy[1] })
        .first();
      await failedPane.waitFor({ timeout: 60_000 });
      expect({
        words: await failedPane.textContent().then((text) => text?.includes(codeNotOnDeviceCopy[1])),
        error: await page.getByRole('heading', { name: 'Something went wrong' }).count(),
        frame: await page.locator('[data-slot="workspace-frame"]').count(),
        whole: await readVersionWhole(page),
      }).toStrictEqual({ words: true, error: 0, frame: 1, whole: false });
      await page.close();
    } finally {
      await fresh.setOffline(false).catch(() => undefined);
      await fresh.close();
    }
  }, 600_000);

  /*
   * The `Save-Data` Settings row (OW3, Q3 B): under `Save-Data` with no stored request the device holds only the boot
   * tier, and Settings is in it (`workerHeldRoots`): offline, `?settings=compute` opens and a local setting saves.
   */
  it('should open Settings offline under Save-Data with no fill, and save a local setting', async () => {
    const fresh = await freshContext([saveDataPageScript, fillLogPageScript]);
    try {
      const online = await fresh.newPage();
      await online.goto(`${origin()}/projects`);
      await waitForControllingWorker(online);
      // Long enough for an idle page to ask: it never does under Save-Data without the request.
      await online.waitForTimeout(5000);
      expect(await readFillTraffic(online)).toMatchObject({ asked: 0 });
      expect(await readVersionWhole(online)).toBe(false);
      await online.close();

      await fresh.setOffline(true);
      const page = await fresh.newPage();
      const opened = await readOpen(page, await page.goto(`${origin()}/?settings=compute`));
      expect(opened).toStrictEqual(isolatedFromCache);
      const compute = page.getByRole('region', { name: 'Compute settings' });
      const reuse = compute.getByRole('combobox', { name: 'Reuse results' });
      await reuse.click({ timeout: 60_000 });
      await page.getByRole('option', { name: 'Off' }).click();
      await expect.poll(async () => reuse.textContent()).toBe('Off');
      await page.goto(`${origin()}/?settings=compute`);
      const reopened = page
        .getByRole('region', { name: 'Compute settings' })
        .getByRole('combobox', { name: 'Reuse results' });
      await reopened.waitFor({ timeout: 60_000 });
      expect(await reopened.textContent()).toBe('Off');
      expect(await page.getByRole('heading', { name: 'Something went wrong' }).count()).toBe(0);
      await page.close();
    } finally {
      await fresh.setOffline(false).catch(() => undefined);
      await fresh.close();
    }
  }, 300_000);

  /*
   * OW4, "Make Tau available offline" (offline PWA blueprint revision 6, Q3 B's `Save-Data` path): under `Save-Data` the
   * page declines the fill, and Settings → Filesystem's row reads not whole, its switch off. Turning the switch on
   * stores the person's request, and the page asks for batches; Settings is closed after the first batch, before the
   * version is whole, and the page keeps asking until it is. The row then reads whole, its switch still on, and offline a
   * route this device never opened loads with no failed module and no failed same-origin request but the API's. Before
   * OW4 Settings had no such switch, and nothing asked for the fill under `Save-Data`.
   */
  it('OW4: should fill to whole under Save-Data once the switch is on, with Settings closed mid-fill, and open a never-visited route offline', async () => {
    const fresh = await freshContext([saveDataPageScript, fillLogPageScript]);
    try {
      const online = await fresh.newPage();
      await online.goto(`${origin()}/projects?settings=filesystem`);
      await waitForControllingWorker(online);
      const row = online.getByRole('group', { name: offlineAvailabilityTitle, exact: true });
      const toggle = row.getByRole('switch', { name: offlineAvailabilityTitle, exact: true });
      await row.getByRole('status').waitFor({ timeout: 60_000 });
      // Long enough for an idle page to ask: it does not under Save-Data without the request.
      await online.waitForTimeout(5000);
      const declined = {
        checked: await toggle.getAttribute('aria-checked'),
        notWhole: ((await row.getByRole('status').textContent()) ?? '').includes(offlineNotYetCopy),
        traffic: await readFillTraffic(online),
        whole: await readVersionWhole(online),
      };
      expect(declined).toStrictEqual({
        checked: 'false',
        notWhole: true,
        traffic: { asked: 0, answers: [] },
        whole: false,
      });

      await toggle.click();
      await expect.poll(async () => toggle.getAttribute('aria-checked')).toBe('true');
      // Mid-fill: the first batch has stored something, and the version is not whole yet. Then Settings closes.
      await expect
        .poll(async () => readFillTraffic(online).then(({ answers }) => answers.includes('stored')), {
          timeout: 120_000,
        })
        .toBe(true);
      const wholeAtClose = await readVersionWhole(online);
      await online.getByRole('button', { name: 'Close settings', exact: true }).click();
      await online.getByRole('dialog').waitFor({ state: 'detached', timeout: 30_000 });
      expect(wholeAtClose, 'Settings closed before the version was whole').toBe(false);
      await waitForWhole(online);
      const filled = await readFillTraffic(online);
      expect(filled.answers.at(-1)).toBe('whole');

      // The row reads the worker's whole record: whole, and the request still stands.
      await online.goto(`${origin()}/projects?settings=filesystem`);
      const reopened = online.getByRole('group', { name: offlineAvailabilityTitle, exact: true });
      await expect
        .poll(async () => reopened.getByRole('status').textContent(), { timeout: 30_000 })
        .toContain(offlineAvailableCopy);
      expect(
        await reopened
          .getByRole('switch', { name: offlineAvailabilityTitle, exact: true })
          .getAttribute('aria-checked'),
      ).toBe('true');
      await keepOnlyPrecache(fresh, online);
      await online.close();

      await fresh.setOffline(true);
      const page = await fresh.newPage();
      const failed: string[] = [];
      const moduleErrors: string[] = [];
      page.on('requestfailed', (request) => {
        const url = new URL(request.url());
        if (url.origin === origin() && request.failure()?.errorText !== 'net::ERR_ABORTED') {
          failed.push(url.pathname);
        }
      });
      page.on('console', (message) => {
        if (
          /Failed to fetch dynamically imported module|error loading dynamically imported module/iu.test(message.text())
        ) {
          moduleErrors.push(message.text());
        }
      });
      const neverVisited = offlineDocumentPaths.find((path) => !['/projects', '/projects/new', '/'].includes(path));
      if (neverVisited === undefined) {
        expect.fail('the registry names no other offline page');
      }
      const route = await readOpen(page, await page.goto(`${origin()}${neverVisited}`));
      await page.getByRole('main').waitFor({ timeout: 30_000 });
      await page.waitForLoadState('networkidle');
      expect({
        route: { status: route.status, fromServiceWorker: route.fromServiceWorker },
        error: await page.getByRole('heading', { name: 'Something went wrong' }).count(),
        moduleErrors,
        unexpected: [...new Set(failed)].filter(
          (path) => !/^\/(?:v1|api|auth|health)\//u.test(path) && !path.endsWith('.data') && !path.endsWith('.map'),
        ),
      }).toStrictEqual({
        route: { status: 200, fromServiceWorker: true },
        error: 0,
        moduleErrors: [],
        unexpected: [],
      });
      await page.close();
    } finally {
      await fresh.setOffline(false).catch(() => undefined);
      await fresh.close();
    }
  }, 600_000);

  /*
   * F6, the page side on a real build (OW3, Triggered): a page sends no fill request offline, under `Save-Data` without
   * the person's stored request, in safe mode, or while its own project open holds the fill; with the request stored
   * (as OW4's switch writes it) the same page under `Save-Data` asks. The page's messages to its workers are recorded
   * by a page script (`fillLogPageScript`).
   */
  it('F6: should ask for no fill batch offline, under Save-Data without the request, in safe mode or during its own open', async () => {
    const asked = (log: readonly FillLogEntry[]): number => log.filter((entry) => entry.sent === 'tau-fill').length;
    // Under `Save-Data`: none without the request, and batches once the request is stored.
    const saving = await freshContext([saveDataPageScript, fillLogPageScript]);
    try {
      const page = await saving.newPage();
      await page.goto(`${origin()}/projects`);
      await waitForControllingWorker(page);
      await page.waitForTimeout(5000);
      expect(asked(await readFillLog(page)), 'under Save-Data without the request').toBe(0);
      await page.evaluate(
        async () =>
          new Promise<void>((resolve, reject) => {
            const request = indexedDB.open('tau-offline-request', 1);
            request.addEventListener('upgradeneeded', () => {
              request.result.createObjectStore('state');
            });
            request.addEventListener('error', () => {
              reject(request.error ?? new Error('IndexedDB refused'));
            });
            request.addEventListener('success', () => {
              const transaction = request.result.transaction('state', 'readwrite');
              transaction.objectStore('state').put(true, 'request');
              transaction.addEventListener('complete', () => {
                request.result.close();
                resolve();
              });
            });
          }),
      );
      await page.reload();
      await expect.poll(async () => asked(await readFillLog(page)), { timeout: 30_000 }).toBeGreaterThan(0);
      await page.close();
    } finally {
      await saving.close();
    }

    const fresh = await freshContext([fillLogPageScript]);
    try {
      const creator = await fresh.newPage();
      const projectUrl = await createProject(creator, 'Held gearbox');
      await creator.close();
      // A document load of the project: the page's open sends its hold, and no fill request between it and its release.
      const online = await fresh.newPage();
      await online.goto(projectUrl);
      await online.locator(workspace).waitFor({ timeout: 60_000 });
      await expect
        .poll(async () => readFillLog(online).then((log) => log.some((entry) => entry.sent === 'tau-fill-hold')), {
          timeout: 30_000,
        })
        .toBe(true);
      const openLog = await readFillLog(online);
      const holdAt = openLog.find((entry) => entry.sent === 'tau-fill-hold' && (entry.until ?? 0) > 0)?.at;
      const releaseAt = openLog.find((entry) => entry.sent === 'tau-fill-hold' && entry.until === 0)?.at;
      expect(holdAt, 'the project open sent a hold').toBeDefined();
      const duringHold = openLog.filter(
        (entry) =>
          entry.sent === 'tau-fill' && entry.at > (holdAt ?? 0) && entry.at < (releaseAt ?? Number.POSITIVE_INFINITY),
      );
      expect(duringHold, 'fill requests while the page’s own open held').toStrictEqual([]);

      // Safe mode: the page stops the workers and registers nothing, so it asks for nothing.
      const safe = await fresh.newPage();
      const safeUrl = new URL(projectUrl);
      safeUrl.searchParams.set('safe', '1');
      await safe.goto(safeUrl.href);
      await safe.waitForTimeout(5000);
      expect(asked(await readFillLog(safe)), 'in safe mode').toBe(0);
      await safe.close();

      // Offline: a page the worker answers asks for nothing until it is online again.
      const offlineContext = await freshContext([fillLogPageScript]);
      try {
        // Installed from the publication viewer, off the fill's allowlist: no batch runs before the browser goes offline.
        const installed = await offlineContext.newPage();
        await installed.goto(`${origin()}${kernelFixture}`);
        await waitForControllingWorker(installed);
        await offlineContext.setOffline(true);
        await installed.goto(`${origin()}/projects`);
        await installed.waitForTimeout(5000);
        expect(asked(await readFillLog(installed)), 'offline').toBe(0);
        await offlineContext.setOffline(false);
        await expect.poll(async () => asked(await readFillLog(installed)), { timeout: 30_000 }).toBeGreaterThan(0);
      } finally {
        await offlineContext.close();
      }
    } finally {
      await fresh.close();
    }
  }, 600_000);

  /** Every request the worker sent for a catalogue file and the server answered: path to count. */
  const workerAnswers = (live: DeployServer): Map<string, number> => {
    const listed = new Set(catalogue.map((entry) => entry.url));
    const answered = new Map<string, number>();
    for (const request of live.requests) {
      if (
        request.destination === 'empty' &&
        !request.credentialed &&
        request.fault === undefined &&
        listed.has(request.path)
      ) {
        answered.set(request.path, (answered.get(request.path) ?? 0) + 1);
      }
    }
    return answered;
  };

  /** One build served as two deploys (`support/two-deploys.ts`) for a row that injects faults; removed after the row. */
  const startFaultServer = async (
    name: string,
    options: Readonly<{
      rename?: RegExp;
      retain?: boolean;
      workers?: (deploys: Deploys) => Record<Deploy, string>;
    }> = {},
  ): Promise<{ readonly live: DeployServer; readonly deploys: Deploys }> => {
    const deploys = await prepareDeploys(name, options.rename === undefined ? {} : { rename: options.rename });
    rowCleanups.push(async () => deploys.remove());
    const live = await startDeployServer(
      deploys.builds,
      {
        shells: deploys.shells,
        workers: options.workers?.(deploys) ?? deploys.workers.scripts,
        clientRoots: deploys.clientRoots,
      },
      { hold: false, retain: options.retain ?? false },
    );
    rowCleanups.push(async () => live.close());
    return { live, deploys };
  };

  /*
   * F3 (offline PWA blueprint revision 6, OW3; Resumable): the server refuses every connection of the worker after 100
   * files of the fill, mid-batch, its witness included (OW7: a `HEAD` of the worker's own script, which answered would
   * class the files as refused to the worker alone, FL4's case). The page hears `network` and waits; once the server
   * serves again, later batches store the rest, and no file the worker stored is fetched again: each catalogue file is
   * answered to the worker once.
   */
  it('F3: should store the rest of a batch the server cut in later batches, fetching no stored file again', async () => {
    const { live } = await startFaultServer('service-worker-f3-cut');
    const fresh = await freshContext([fillLogPageScript], live.origin);
    try {
      // Installed from the publication viewer, off the fill's allowlist: the fill starts once the fault is in place.
      const page = await fresh.newPage();
      await page.goto(`${live.origin}${kernelFixture}`);
      await waitForControllingWorker(page);
      const release = live.inject({
        path: /^\/(?:assets\/|service-worker\.js$)/u,
        answer: 'reset',
        destination: ['empty'],
        after: 100,
      });
      await page.goto(`${live.origin}/projects`);
      await expect
        .poll(async () => readFillTraffic(page).then((traffic) => traffic.answers.includes('network')), {
          timeout: 120_000,
          interval: 500,
        })
        .toBe(true);
      const cut = live.requests.filter((request) => request.fault === 'reset').length;
      release();
      // The page waits for `online` or its backoff after `network`: the browser goes offline and back.
      await fresh.setOffline(true);
      await fresh.setOffline(false);
      await waitForWhole(page);
      const refetched = [...workerAnswers(live)].filter(([, count]) => count > 1);
      expect({ cut: cut > 0, refetched }).toStrictEqual({ cut: true, refetched: [] });
    } finally {
      await fresh.close();
    }
  }, 600_000);

  /*
   * F3 (OW3; Retry), restated by OW7: a hashed file the server answers 404 is tried once more in the same worker start,
   * then classed `refused`; every other entry stored, the version settles (`settled`), stays not whole, and the page's
   * requests end. The next worker start tries it again: served then, it makes the version whole.
   */
  it('F3: should settle after a file’s second 404 and reach whole at the next worker start once it is served', async () => {
    const { live } = await startFaultServer('service-worker-f3-404');
    const missing = catalogue.find(
      (entry) =>
        (entry.group === 'S2' || entry.group === 'S3') && /^\/assets\/.+-[\w-]{8}\.(?!js)\w+$/u.test(entry.url),
    )?.url;
    if (missing === undefined) {
      expect.fail('the catalogue holds no hashed static file');
    }
    const release = live.inject({ path: missing, answer: 'not-found', destination: ['empty'] });
    const tried = (): number =>
      live.requests.filter((request) => request.path === missing && !request.credentialed).length;
    const fresh = await freshContext([fillLogPageScript], live.origin);
    try {
      const page = await fresh.newPage();
      await page.goto(`${live.origin}/projects`);
      await waitForControllingWorker(page);
      await expect
        .poll(async () => readFillTraffic(page).then((traffic) => traffic.answers.includes('settled')), {
          timeout: 240_000,
          interval: 500,
        })
        .toBe(true);
      expect({ tried: tried(), whole: await readVersionWhole(page) }).toStrictEqual({ tried: 2, whole: false });

      // The next worker start: the worker is stopped and the page loaded again, with the file served.
      release();
      const session = await fresh.newCDPSession(page);
      await session.send('ServiceWorker.enable');
      await session.send('ServiceWorker.stopAllWorkers');
      await session.detach();
      await page.reload();
      await waitForWhole(page, 120_000);
      expect(tried()).toBe(3);
    } finally {
      await fresh.close();
    }
  }, 600_000);

  /*
   * F3 (OW3; Checked bytes, Superseded): a deploy lands between the install and the first fill batch, and its server
   * keeps the previous deploy's hashed files but never the files no page loads (`.map`, `.br`, `.gz`, the module
   * graphs: `retain-previous-assets.mts` `isNeverLoadedByPages`). The first batch fetches `warm.json` at its head, which
   * the deploy changed: its bytes do not match the revision the worker's list gives it, so it is not stored and is
   * recorded as superseded, and the version still reaches whole. The catalogue names none of the never-retained files,
   * so the worker asks for none. The next update (deploy 2's worker, which reaches the device only then) runs its
   * diff batch, since the active version is whole: its renamed S1 chunks are stored before it activates.
   */
  it('F3: should reach whole across a deploy before the first batch, superseding what it changed, and run the next update’s diff batch', async () => {
    const neverRetained = /(?:\.map|\.br|\.gz)$|^\/assets\/tau-module-graph-[\w-]+\.json$/u;
    // Each request reads the live deploy's worker: deploy 2's reaches the device only once deploy 1 is whole.
    const workers: Record<Deploy, string> = { previous: '', next: '' };
    const { live, deploys } = await startFaultServer('service-worker-f3-deploy', {
      rename: /^\/assets\/chat-viewer-[\w-]{8}\.js$/u,
      retain: true,
      workers: (prepared) => {
        workers.previous = prepared.workers.scripts.previous;
        workers.next = prepared.workers.scripts.previous;
        return workers;
      },
    });
    const fresh = await freshContext([], live.origin);
    try {
      // Installed from the publication viewer, off the fill's allowlist: no batch runs before the deploy lands.
      const page = await fresh.newPage();
      await page.goto(`${live.origin}${kernelFixture}`);
      await waitForControllingWorker(page);
      live.deploy();
      live.inject({ path: neverRetained, answer: 'not-found' });
      await page.goto(`${live.origin}/projects`);
      await waitForWhole(page);
      const warmStored = await readPrecachedPaths(page).then((paths) => paths.includes('/__shell/warm.json'));
      const askedNeverRetained = live.requests.filter(
        (request) => !request.credentialed && request.destination === 'empty' && neverRetained.test(request.path),
      );
      expect({ warmStored, askedNeverRetained }).toStrictEqual({ warmStored: false, askedNeverRetained: [] });

      workers.next = deploys.workers.scripts.next;
      const stored = await updateAndReadInstalledPaths(page);
      const renamedS1 = [...deploys.renamed]
        .filter(([from]) => catalogue.find((entry) => entry.url === from)?.group === 'S1')
        .map(([, to]) => to);
      expect(renamedS1.length).toBeGreaterThan(0);
      expect(renamedS1.filter((url) => !stored.includes(url))).toStrictEqual([]);
    } finally {
      await fresh.close();
    }
  }, 600_000);

  /*
   * R4 (offline PWA blueprint WP1), a guard that is green today: in a persistent profile both the HTTP cache and the
   * worker's first-use cache hold the kernel's files once it ran online (`evidence/kernel-wasm-by-profile.json`), so the
   * model renders offline. An incognito-like context keeps neither, which is why this row has its own profile. The
   * offline render must load replicad's wasm from the device, so a render drawn from the geometry cache with no kernel
   * file held fails it.
   */
  /*
   * R4, restated by KA-ON (offline PWA blueprint): with `kernelPacksOnWeb` on, the worker keeps the kernel's wasm in the
   * pack store on first use (`tau-kernel-blobs-v1`, by digest), never in `tau-assets-v3`. The HTTP cache is cleared
   * before the offline reload, so the worker's answer (the HTTP cache first, KM7, then the pack store) can only be the
   * stored blob.
   */
  it('R4: should render a model offline whose kernel ran online, with no failed kernel request, in a persistent profile, its wasm from the pack store (KA-ON row 1)', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'tau-ui-e2e-r4-profile-'));
    try {
      let persistent: BrowserContext | undefined;
      try {
        persistent = await chromium.launchPersistentContext(profile, {
          executablePath: process.env['TAU_E2E_CHROMIUM_EXECUTABLE'],
        });
        await persistent.addInitScript(() => {
          Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
        });
        /* Counting starts at the response to the offline reload's own navigation request: the first main-frame
           navigation request the page sends once the reload starts. A same-document navigation (pushState,
           replaceState) sends no request, so it cannot start counting early, and a request the previous document made
           (and the reload aborts) is not the offline render's. Counting stops before the browser goes back online. */
        let reloading = false;
        let reloadRequest: PageRequest | undefined;
        let offlineCommitted = false;
        const offlineRequests = new WeakSet<PageRequest>();
        const onlineWasm = new Set<string>();
        const failedKernelRequests: string[] = [];
        const offlineKernelWasm: Array<{ path: string; status: number; fromServiceWorker: boolean }> = [];
        /* The worker's own fetches (its copies from the HTTP cache, which an earlier miss schedules up to 30 s later) are
           not the page's: they neither satisfy nor fail the row. */
        persistent.on('request', (request) => {
          if (offlineCommitted && request.serviceWorker() === null) {
            offlineRequests.add(request);
          }
          if (
            reloading &&
            reloadRequest === undefined &&
            request.serviceWorker() === null &&
            request.isNavigationRequest() &&
            request.frame().parentFrame() === null
          ) {
            reloadRequest = request;
          }
        });
        persistent.on('requestfailed', (request) => {
          const { pathname } = new URL(request.url());
          if (request.serviceWorker() === null && offlineRequests.has(request) && kernelRequest.test(pathname)) {
            failedKernelRequests.push(`${pathname} ${request.failure()?.errorText ?? 'failed'}`);
          }
        });
        persistent.on('response', (response) => {
          // Only while offline: a reload answered after the browser is back online starts no offline count.
          if (reloading && reloadRequest !== undefined && response.request() === reloadRequest) {
            offlineCommitted = true;
            return;
          }
          const { pathname } = new URL(response.url());
          if (response.request().serviceWorker() !== null || !kernelRequest.test(pathname)) {
            return;
          }
          if (!offlineRequests.has(response.request())) {
            if (kernelWasm.test(pathname) && response.ok()) {
              onlineWasm.add(response.url());
            }
            return;
          }
          if (response.status() >= 400) {
            failedKernelRequests.push(`${pathname} ${String(response.status())}`);
          } else if (offlineCommitted && replicadWasm.test(pathname)) {
            offlineKernelWasm.push({
              path: pathname,
              status: response.status(),
              fromServiceWorker: response.fromServiceWorker(),
            });
          }
        });

        const page = await persistent.newPage();
        await page.goto(`${origin()}/projects`);
        await waitForControllingWorker(page);
        // Under the worker from here: the example page, its remix into a project, and the kernel's first run.
        await page.goto(`${origin()}${kernelFixture}`);
        await page.getByRole('button', { name: 'Remix', exact: true }).click({ timeout: 60_000 });
        await page.waitForURL(/\/w\/[^/]+\/[^/?]+$/u, { timeout: 60_000 });
        await page.locator(workspace).waitFor({ timeout: 60_000 });
        await waitForRenderedModel(page);

        /* The worker copies a kernel file from the HTTP cache into the pack store after the page's own request: wait
           until it holds replicad's and esbuild's wasm, so the row does not race it. */
        const wasmUrls = [...onlineWasm];
        expect(
          wasmUrls.map((url) => new URL(url).pathname),
          'the kernel never loaded replicad and esbuild wasm online',
        ).toStrictEqual(
          expect.arrayContaining([expect.stringMatching(replicadWasm), expect.stringMatching(esbuildWasm)]),
        );
        // Every kernel wasm is a pack file (KA5a's list); one that were not would still be held as code.
        const listedPaths = new Set(readPackFiles().map(([url]) => url));
        const packWasm = wasmUrls.filter((url) => listedPaths.has(new URL(url).pathname));
        expect(packWasm.map((url) => new URL(url).pathname)).toStrictEqual(
          expect.arrayContaining([expect.stringMatching(replicadWasm)]),
        );
        await expect
          .poll(
            async () =>
              readUnheldFiles(
                page,
                wasmUrls.filter((url) => !packWasm.includes(url)),
              ),
            {
              timeout: 60_000,
              interval: 500,
              message: 'a kernel wasm outside the pack list was not held on the device',
            },
          )
          .toStrictEqual([]);
        await expect
          .poll(async () => readUnstoredPackFiles(page, packWasm), {
            timeout: 60_000,
            interval: 500,
            message: 'the kernel wasm was not stored in the pack store',
          })
          .toStrictEqual([]);
        expect(await readAssetCachePackFiles(page), 'tau-assets-v3 holds a pack file').toStrictEqual([]);
        const session = await persistent.newCDPSession(page);
        await session.send('Network.clearBrowserCache');
        await session.detach();

        await persistent.setOffline(true);
        reloading = true;
        /* A kernel that fails offline also stops the render: the failed requests are asserted first, so the row names
           the files rather than the render's timeout. */
        let renderError: Error | undefined;
        try {
          await page.reload();
          await page.locator(workspace).waitFor({ timeout: 60_000 });
          await waitForRenderedModel(page);
        } catch (error) {
          renderError = error instanceof Error ? error : new Error(String(error));
        } finally {
          reloading = false;
          // No wasm that arrives once the browser is back online counts as an offline arrival.
          offlineCommitted = false;
          await persistent.setOffline(false);
        }
        expect(failedKernelRequests).toStrictEqual([]);
        if (renderError !== undefined) {
          throw renderError;
        }
        expect(offlineKernelWasm, 'no replicad wasm arrived offline from the device').not.toStrictEqual([]);
        expect(offlineKernelWasm.every((arrival) => arrival.fromServiceWorker && arrival.status === 200)).toBe(true);
      } finally {
        await persistent?.close();
      }
    } finally {
      await rm(profile, { recursive: true, force: true });
    }
  }, 300_000);

  /*
   * U24 probe (offline PWA blueprint WP1), report only: U24 holds a shell's document with a `context.route` and fails on
   * `main` at its setup check, no request held. Since FP1 every network answer to a navigation is the navigation
   * preload response (`service-worker.ts`, `readNavigation`), which a route may never see. The probe opens `/projects`,
   * which has no worker class and so passes through as the navigation preload response, as `/usage` does, with a route
   * on its URL that lets every request go on, and records what the route saw and whether the server received the
   * navigation as navigation preload (its request header). Its reading goes to an artifact and a notice for U24's
   * owner, the loading thread that owns S-shell (#2116); whatever it reads, including a navigation that fails, is
   * recorded, and only writing the artifact or the notice can fail it.
   */
  it('U24 probe, report only: records whether a context route sees a navigation the worker answers through navigation preload', async ({
    annotate,
  }) => {
    const probed = '/projects';
    const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));
    const routed: Array<{ navigation: boolean; fromServiceWorker: boolean }> = [];
    const matches = (url: URL): boolean => url.origin === server?.origin && url.pathname === probed;
    const observe = async (route: Route): Promise<void> => {
      routed.push({
        navigation: route.request().isNavigationRequest(),
        fromServiceWorker: route.request().serviceWorker() !== null,
      });
      await route.fallback();
    };
    /* Every step is bounded, so the worst case stays under the test's 120 s and a hang is recorded, not a timeout:
       setup 15 s open + 45 s worker + 5 s preload state, then 5 s route + 15 s navigation + 5 s read + 5 s unroute +
       5 s close, 100 s in all, before the artifact and the notice are written. */
    let setupError: string | undefined;
    let routeError: string | undefined;
    let navigationError: string | undefined;
    let readError: string | undefined;
    let unrouteError: string | undefined;
    let navigationPreload: NavigationPreloadState | undefined;
    let opened: Awaited<ReturnType<typeof readOpen>> | undefined;
    let serverRequests = 0;
    let serverPreloadRequests = 0;
    let page: Page | undefined;
    try {
      page = await newPage();
      await page.goto(`${origin()}${probed}`, { timeout: 15_000 });
      await waitForControllingWorker(page, 45_000);
      navigationPreload = await within(
        page.evaluate(async () => {
          const registration = await navigator.serviceWorker.ready;
          return registration.navigationPreload.getState();
        }),
        5000,
        'reading the navigation preload state',
      );
    } catch (error) {
      setupError = describeError(error);
    }
    if (page !== undefined && setupError === undefined) {
      const asked = server?.requested.length ?? 0;
      let response: PageResponse | undefined;
      routeError = await within(
        (context ?? expect.fail('the browser did not start')).route(matches, observe),
        5000,
        'installing the route',
      ).then(() => undefined, describeError);
      if (routeError === undefined) {
        try {
          const answer = await page.goto(`${origin()}${probed}`, { timeout: 15_000 });
          if (answer === null) {
            navigationError = 'the navigation had no response';
          } else {
            response = answer;
          }
        } catch (error) {
          navigationError = describeError(error);
        }
      }
      if (response !== undefined) {
        try {
          opened = await within(readOpen(page, response), 5000, 'reading the navigation');
        } catch (error) {
          readError = describeError(error);
        }
      }
      await within(
        (context ?? expect.fail('the browser did not start')).unroute(matches, observe),
        5000,
        'removing the route',
      ).catch((error: unknown) => {
        unrouteError = describeError(error);
      });
      const probedRequests = (server?.requested ?? []).slice(asked).filter((entry) => entry.path === probed);
      serverRequests = probedRequests.length;
      serverPreloadRequests = probedRequests.filter((entry) => entry.navigationPreload).length;
    }
    const verdict = readProbeVerdict({
      setupError,
      routeError,
      navigationError,
      readError,
      navigationPreload,
      fromServiceWorker: opened?.fromServiceWorker,
      routed,
      serverPreloadRequests,
    });
    const reading = {
      path: probed,
      navigationPreload,
      routed,
      serverRequests,
      serverPreloadRequests,
      fromServiceWorker: opened?.fromServiceWorker,
      servedFromCache: opened?.servedFromCache,
      status: opened?.status,
      setupError,
      routeError,
      navigationError,
      readError,
      unrouteError,
      verdict,
    };
    if (page !== undefined) {
      await within(page.close(), 5000, 'closing the page').catch(() => undefined);
    }
    await mkdir(join(outputRoot, 'service-worker'), { recursive: true });
    await writeFile(
      join(outputRoot, 'service-worker/u24-navigation-preload-probe.json'),
      `${JSON.stringify(reading, null, 2)}\n`,
    );
    await annotate(`U24 probe: ${verdict} (${JSON.stringify(reading)})`, 'notice');
  }, 120_000);

  /*
   * FL4 (offline PWA blueprint OW7, Failure classes, Settled versions): one lazy S1 chunk, the chat viewer's, is refused
   * to the worker's own fetch only (its connection reset, as a content blocker's refusal reaches the worker), while the
   * page's own request and the worker's witness are answered. The worker classes it `blocked` after two strikes, stores
   * everything else and writes the settled record: Settings → Filesystem's row reads the settled words with a count of
   * 1, the page sends no fill request for 60 s, and offline a never-visited route opens while the project's viewer pane
   * shows WP4's words. Before OW7 the refusal was `network`, the version never reached whole or any end, and the page
   * asked again on a backoff for the tab's life. The project is made under `Save-Data` with no request, so no batch runs
   * while the page itself loads the chunk into the HTTP cache; the HTTP cache and the first-use cache are cleared before
   * the switch starts the fill, and the worker is restarted, since a worker that finds a cache it counted gone writes
   * no more in that start.
   */
  it('FL4: should settle a chunk refused to the worker alone, say so in Settings, stop asking and open offline without it', async () => {
    const { live } = await startFaultServer('service-worker-fl4');
    const viewer = catalogue.find((entry) => /^\/assets\/chat-viewer-[\w-]{8}\.js$/u.test(entry.url));
    if (viewer?.group !== 'S1') {
      expect.fail('the catalogue holds no S1 viewer chunk');
    }
    live.inject({ path: viewer.url, answer: 'reset', destination: ['empty'] });
    const fresh = await freshContext([saveDataPageScript, fillLogPageScript], live.origin);
    try {
      const page = await fresh.newPage();
      await page.goto(`${live.origin}/projects/new`);
      await waitForControllingWorker(page);
      await page.locator('input#project-name').fill('Blocked gearbox');
      await page.getByRole('button', { name: /Create Project/u }).click();
      await page.waitForURL(/\/w\/[^/]+\/[^/?]+$/u, { timeout: 60_000 });
      await page.locator(workspace).waitFor({ timeout: 60_000 });
      const projectUrl = page.url();
      await page.goto(`${live.origin}/projects`);
      await keepOnlyPrecache(fresh, page);
      // A new worker start: the worker that counted the first-use cache stops its writes once it finds that cache gone.
      const session = await fresh.newCDPSession(page);
      await session.send('ServiceWorker.enable');
      await session.send('ServiceWorker.stopAllWorkers');
      await session.detach();

      await page.goto(`${live.origin}/projects?settings=filesystem`);
      const row = page.getByRole('group', { name: offlineAvailabilityTitle, exact: true });
      const toggle = row.getByRole('switch', { name: offlineAvailabilityTitle, exact: true });
      await row.getByRole('status').waitFor({ timeout: 60_000 });
      await toggle.click();
      await expect.poll(async () => toggle.getAttribute('aria-checked')).toBe('true');
      const lastAnswer = async (): Promise<string | undefined> => {
        const { answers } = await readFillTraffic(page);
        return answers.at(-1);
      };
      await expect.poll(lastAnswer, { timeout: 300_000, interval: 500 }).toBe('settled');
      await expect
        .poll(async () => row.getByRole('status').textContent(), { timeout: 30_000 })
        .toContain(offlineSettledCopy(1));
      const atSettle = await readFillTraffic(page);
      await page.waitForTimeout(60_000);
      const afterMinute = await readFillTraffic(page);
      const precached = await readPrecachedPaths(page);
      const settled = {
        askedSince: afterMinute.asked - atSettle.asked,
        whole: await readVersionWhole(page),
        storedViewer: precached.includes(viewer.url),
        refusedToWorker: live.requests.some((request) => request.path === viewer.url && request.fault === 'reset'),
      };
      expect(settled).toStrictEqual({ askedSince: 0, whole: false, storedViewer: false, refusedToWorker: true });
      await keepOnlyPrecache(fresh, page);
      await page.close();

      await fresh.setOffline(true);
      const offline = await fresh.newPage();
      const neverVisited = offlineDocumentPaths.find((path) => !['/projects', '/projects/new', '/'].includes(path));
      if (neverVisited === undefined) {
        expect.fail('the registry names no other offline page');
      }
      const route = await readOpen(offline, await offline.goto(`${live.origin}${neverVisited}`));
      await offline.getByRole('main').waitFor({ timeout: 30_000 });
      const routeError = await offline.getByRole('heading', { name: 'Something went wrong' }).count();
      await offline.goto(projectUrl);
      const failedPane = offline
        .locator('[data-slot="workspace-frame"]')
        .getByRole('alert')
        .filter({ hasText: codeNotOnDeviceCopy[1] })
        .first();
      await failedPane.waitFor({ timeout: 60_000 });
      expect({
        route: { status: route.status, fromServiceWorker: route.fromServiceWorker, error: routeError },
        project: {
          frame: await offline.locator('[data-slot="workspace-frame"]').count(),
          error: await offline.getByRole('heading', { name: 'Something went wrong' }).count(),
        },
      }).toStrictEqual({
        route: { status: 200, fromServiceWorker: true, error: 0 },
        project: { frame: 1, error: 0 },
      });
      await offline.close();
    } finally {
      await fresh.setOffline(false).catch(() => undefined);
      await fresh.close();
    }
  }, 900_000);
  /*
   * FL7 (offline PWA blueprint revision 7, OW8): the precache and the version records vanish under a live registration
   * (Tau's own sweeps reach this state in Chromium with a second tab open). The worker is stopped, so the next app page
   * starts it again; at that page's navigation the worker rebuilds both caches (the list, the `active` pointer and the
   * boot tier), and the page's fill makes the version whole again. Offline, the project then opens. Before OW8 the fill
   * answered `stopped`, since the fill never recreates a cache, and offline the project did not open.
   */
  it('FL7: should rebuild the caches deleted under a live registration, reach whole again and open a project offline', async () => {
    const fresh = await freshContext();
    try {
      const online = await fresh.newPage();
      const projectUrl = await createProject(online, 'Rebuilt gearbox');
      await online.goto(`${origin()}/projects`);
      await waitForWhole(online);
      await online.evaluate(async () => {
        for (const name of await caches.keys()) {
          if (name.startsWith('tau-precache-') || name === 'tau-versions-v3') {
            // oxlint-disable-next-line no-await-in-loop -- two caches, deleted in turn.
            await caches.delete(name);
          }
        }
      });
      const session = await fresh.newCDPSession(online);
      await session.send('ServiceWorker.enable');
      await session.send('ServiceWorker.stopAllWorkers');
      await session.detach();
      expect(await readVersionWhole(online)).toBe(false);

      await online.goto(`${origin()}/projects`);
      await waitForControllingWorker(online);
      await waitForWhole(online, 240_000);
      await keepOnlyPrecache(fresh, online);
      await online.close();

      await fresh.setOffline(true);
      const page = await fresh.newPage();
      const project = await readOpen(page, await page.goto(projectUrl));
      await page.locator(workspace).waitFor({ timeout: 60_000 });
      expect({
        project,
        frame: await page.locator('[data-slot="workspace-frame"]').count(),
        error: await page.getByRole('heading', { name: 'Something went wrong' }).count(),
        offlineOpen: await page.getByText(/Couldn.t open this project/u).count(),
      }).toStrictEqual({ project: isolatedFromCache, frame: 1, error: 0, offlineOpen: 0 });
      await page.close();
    } finally {
      await fresh.setOffline(false).catch(() => undefined);
      await fresh.close();
    }
  }, 600_000);

  /*
   * PK6 (offline PWA blueprint revision 7, OW11, I5): a stored wasm that fails its integrity heals on the same page load.
   * Draco's decoder (an S4 catalogue file, which `draco-backend.ts` reads with the wasm loader's `loadWasmBinary`) is
   * overwritten in the precache with wrong bytes. Online, Convert opens a Draco-compressed GLB: the worker answers the
   * first request with the wrong bytes, the browser refuses them against the registered integrity, the loader asks once
   * more with `cache: 'reload'`, the worker steps aside so the network's copy loads, and the worker replaces its copy
   * after checking it. Offline the model then opens from the repaired copy. The context has no Playwright `route`: one
   * sends every request to the worker as `reload`, so the row would pass with a loader that never retries. Before OW11
   * the stored bytes failed every load.
   */
  it('PK6: should load a wasm whose stored copy fails its integrity on the same page load, and repair the stored copy', async () => {
    const decoder = catalogue.find((entry) => /^\/assets\/draco_decoder_gltf-[\w-]+\.wasm$/u.test(entry.url))?.url;
    if (decoder === undefined) {
      expect.fail('the catalogue holds no Draco decoder');
    }
    const decoderUrl = `${origin()}${decoder}`;
    const expected = createHash('sha384')
      .update(await readFile(join(clientRoot, decoder)))
      .digest('hex');
    const glb = resolve(import.meta.dirname, '../../../packages/plugins/gltf/src/fixtures/cube-draco.glb');
    /** The stored decoder's sha384, in hex, or `undefined` when the precache does not hold it. */
    const readStoredDigest = async (page: Page): Promise<string | undefined> =>
      page.evaluate(async (url) => {
        const stored = await caches.match(url);
        if (stored === undefined) {
          return undefined;
        }
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-384', await stored.arrayBuffer()));
        return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      }, decoderUrl);
    /** Open the GLB in Convert; resolves with whether the model opened (its Start over action) or the page said why not. */
    const openGlb = async (page: Page): Promise<'opened' | string> => {
      await page.goto(`${origin()}/convert`);
      const open = page.getByRole('button', { name: /^Open model/u });
      await expect.poll(async () => open.isDisabled(), { timeout: 60_000 }).toBe(false);
      await page.locator('input[type="file"]').first().setInputFiles(glb);
      const opened = page.getByRole('button', { name: 'Start over', exact: true });
      const failed = page.getByText(/could not be read|could not start/u);
      await opened.or(failed).first().waitFor({ timeout: 120_000 });
      return (await opened.count()) > 0 ? 'opened' : ((await failed.first().textContent()) ?? 'failed');
    };
    const fresh = await freshContext();
    /** The page's answers for the decoder, and the worker's own downloads of it (the fill's, then the repair's). */
    const answers: Array<{ fromServiceWorker: boolean; status: number }> = [];
    const workerDownloads: number[] = [];
    fresh.on('response', (response) => {
      if (response.url() !== decoderUrl) {
        return;
      }
      if (response.request().serviceWorker() === null) {
        answers.push({ fromServiceWorker: response.fromServiceWorker(), status: response.status() });
      } else {
        workerDownloads.push(response.status());
      }
    });
    try {
      const online = await fresh.newPage();
      await online.goto(`${origin()}/projects`);
      await waitForControllingWorker(online);
      await waitForWhole(online);
      expect(await readStoredDigest(online)).toBe(expected);
      const overwritten = await online.evaluate(async (url) => {
        const names = await caches.keys();
        const name = names.find((candidate) => candidate.startsWith('tau-precache-'));
        const cache = name === undefined ? undefined : await caches.open(name);
        if (cache === undefined || (await cache.match(url)) === undefined) {
          return false;
        }
        const wrong = new Uint8Array(1024).fill(7);
        await cache.put(url, new Response(wrong, { headers: { 'content-type': 'application/wasm' } }));
        return true;
      }, decoderUrl);
      expect(overwritten).toBe(true);
      expect(await readStoredDigest(online)).not.toBe(expected);
      // The HTTP cache holds no copy of its own, so the retry's answer can only be the network's.
      const session = await fresh.newCDPSession(online);
      await session.send('Network.clearBrowserCache');
      await session.detach();
      answers.length = 0;
      workerDownloads.length = 0;

      expect(await openGlb(online)).toBe('opened');
      expect(answers[0], 'the worker answered the first request, with the wrong bytes').toStrictEqual({
        fromServiceWorker: true,
        status: 200,
      });
      expect(answers.at(-1), 'the retry was the network’s').toStrictEqual({ fromServiceWorker: false, status: 200 });
      await expect.poll(async () => readStoredDigest(online), { timeout: 60_000 }).toBe(expected);
      expect(workerDownloads, 'the worker downloaded the decoder once, to replace its copy').toStrictEqual([200]);
      await online.close();

      answers.length = 0;
      workerDownloads.length = 0;
      await fresh.setOffline(true);
      const page = await fresh.newPage();
      expect(await openGlb(page)).toBe('opened');
      expect(answers).toStrictEqual([{ fromServiceWorker: true, status: 200 }]);
      expect(workerDownloads).toStrictEqual([]);
      await page.close();
    } finally {
      await fresh.setOffline(false).catch(() => undefined);
      await fresh.close();
    }
  }, 600_000);

  /*
   * KA-ON (offline PWA blueprint): `kernelPacksOnWeb` is on, so first use keeps a kernel's files and the C# language
   * service's in the pack store (`tau-kernel-blobs-v1`, by digest), and the kernel route answers them, a wasm from the
   * HTTP cache first (KM7) and the pack store second. Each row clears the HTTP cache before it goes offline, so the
   * worker's answer can only come from the pack store. Row 1 is R4 above; row 4 is in `service-worker-deploy.test.ts`.
   */
  describe('KA-ON: the kernel pack store on first use', () => {
    /** Remix the kernel fixture into a project and wait for its model; returns the project's URL. */
    const remixKernelFixture = async (page: Page, fixture = kernelFixture): Promise<string> => {
      await page.goto(`${origin()}${fixture}`);
      await page.getByRole('button', { name: 'Remix', exact: true }).click({ timeout: 60_000 });
      await page.waitForURL(/\/w\/[^/]+\/[^/?]+$/u, { timeout: 60_000 });
      await page.locator(workspace).waitFor({ timeout: 60_000 });
      await waitForRenderedModel(page);
      return page.url();
    };

    /**
     * A context on a new persistent profile, with the script and cookie `freshContext` adds. A context of
     * `browser.newContext()` keeps its HTTP cache in memory, which did not keep replicad's wasm (22 MB), PicoVoxel's
     * (6 MB) or the C# service's largest file: every first-use read of them missed and became a want (PK2), which the
     * fill takes only two minutes later. A row whose kernel must be kept by the page's own load runs, as R4 does, in a
     * persistent profile, whose HTTP cache is on disk. The profile is removed when the context closes.
     */
    const persistentContext = async (): Promise<BrowserContext> => {
      const profile = await mkdtemp(join(tmpdir(), 'tau-ui-e2e-ka-on-profile-'));
      const context = await chromium.launchPersistentContext(profile, {
        executablePath: process.env['TAU_E2E_CHROMIUM_EXECUTABLE'],
      });
      context.on('close', () => {
        void rm(profile, { recursive: true, force: true });
      });
      await context.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
      });
      await context.addCookies([{ name: 'tau-entry', value: 'app', url: origin() }]);
      return context;
    };

    /** The kernel's pack wasm URLs the page loaded, by the build's pack list. */
    const listedKernelWasm = (loaded: Iterable<string>): readonly string[] => {
      const listed = new Set(readPackFiles().map(([url]) => url));
      return [...new Set(loaded)].filter((url) => listed.has(new URL(url).pathname));
    };

    /**
     * Delete the geometry cache (the `tau-compute-*` IndexedDB databases, `createIndexedDbComputeEngine`) from Projects,
     * which opens none: with a stored build the model is drawn without running its kernel, and PicoVoxel loads its wasm
     * only when it runs, so the next open would ask for no wasm at all.
     */
    const clearGeometryCache = async (page: Page): Promise<void> => {
      await page.goto(`${origin()}/projects`);
      const left = await page.evaluate(async () => {
        const computeNames = async (): Promise<string[]> => {
          const databases = await indexedDB.databases();
          return databases.flatMap(({ name }) => (name?.startsWith('tau-compute-') === true ? [name] : []));
        };
        const names = await computeNames();
        await Promise.all(
          names.map(
            async (name) =>
              new Promise<void>((resolve, reject) => {
                const request = indexedDB.deleteDatabase(name);
                request.addEventListener('success', () => {
                  resolve();
                });
                request.addEventListener('error', () => {
                  reject(request.error ?? new Error(`could not delete ${name}`));
                });
              }),
          ),
        );
        return computeNames();
      });
      expect(left, 'the geometry cache was not deleted').toStrictEqual([]);
    };

    const clearHttpCache = async (fresh: BrowserContext, page: Page): Promise<void> => {
      const session = await fresh.newCDPSession(page);
      await session.send('Network.clearBrowserCache');
      await session.detach();
    };

    /**
     * Reload `url` offline in a new page and wait for its model; returns the page's answers for the kernel's wasm
     * (`wasmPath`) and the kernel requests (`kernelRequest` or `wasmPath`) that failed.
     */
    const renderOffline = async (
      fresh: BrowserContext,
      url: string,
      wasmPath = kernelWasm,
    ): Promise<{ wasm: Array<{ path: string; status: number; fromServiceWorker: boolean }>; failed: string[] }> => {
      const wasm: Array<{ path: string; status: number; fromServiceWorker: boolean }> = [];
      const failed: string[] = [];
      await fresh.setOffline(true);
      const page = await fresh.newPage();
      page.on('response', (response) => {
        const { pathname } = new URL(response.url());
        if (response.request().serviceWorker() === null && wasmPath.test(pathname)) {
          wasm.push({ path: pathname, status: response.status(), fromServiceWorker: response.fromServiceWorker() });
        }
      });
      page.on('requestfailed', (request) => {
        const { pathname } = new URL(request.url());
        if (request.serviceWorker() === null && (kernelRequest.test(pathname) || wasmPath.test(pathname))) {
          failed.push(`${pathname} ${request.failure()?.errorText ?? 'failed'}`);
        }
      });
      try {
        await page.goto(url);
        await page.locator(workspace).waitFor({ timeout: 60_000 });
        await waitForRenderedModel(page);
      } finally {
        await page.close();
        await fresh.setOffline(false);
      }
      return { wasm, failed };
    };

    /** Every pack file the page loaded online, by the build's pack list, stored in the pack store. */
    const waitForPackStore = async (page: Page, urls: readonly string[], timeout = 60_000): Promise<void> => {
      await expect
        .poll(async () => readUnstoredPackFiles(page, urls), {
          timeout,
          interval: 1000,
          message: 'the pack store did not keep every pack file the page loaded',
        })
        .toStrictEqual([]);
    };

    it('KA-ON row 2: should start a C# file’s language service offline after one online use, its files from the pack store', async () => {
      const isCsharpFile = (path: string): boolean => path.startsWith('/csharp-language/');
      /*
       * The service has started once it reports a diagnostic, here for a string assigned to an `int`. A quiet spell in
       * its downloads is no such sign: under load it paused for more than 10 s between its boot files and its other
       * assemblies, and the files after the pause were never loaded online, so never kept.
       */
      const typed = 'class Offline { int Value = "text"; }';
      const waitForDiagnostic = async (page: Page): Promise<void> => {
        await expect
          .poll(async () => page.locator('.cm-editor .cm-lintRange-error, .cm-editor .cm-lint-marker-error').count(), {
            timeout: 120_000,
            interval: 500,
          })
          .toBeGreaterThan(0);
      };
      const fresh = await persistentContext();
      try {
        const online = await fresh.newPage();
        const loaded = new Set<string>();
        online.on('response', (response) => {
          if (response.ok() && isCsharpFile(new URL(response.url()).pathname)) {
            loaded.add(response.url());
          }
        });
        const projectUrl = await createProject(online, 'Pack store C#', 'Zoo (KCL)');
        await online.getByRole('button', { name: 'Search', exact: true }).click();
        await online.getByPlaceholder('Search projects, chats, and actions…').fill('Open files');
        await online.getByText('Open files', { exact: true }).click();
        await online
          .getByRole('group', { name: /^File actions for /u })
          .first()
          .getByRole('button', { name: 'Create new file' })
          .click({ timeout: 60_000 });
        await online.getByRole('menuitem', { name: 'Blank' }).click();
        const fileName = online.getByPlaceholder('New File');
        await fileName.fill('Helper.cs');
        await fileName.press('Enter');
        await online.getByRole('treeitem', { name: 'Helper.cs', exact: true }).first().click({ timeout: 60_000 });
        const editor = online.locator('.cm-editor .cm-content').first();
        await editor.waitFor({ timeout: 60_000 });
        await editor.click();
        // One input event: key by key, under load the editor's own reload of the new file interleaved with the keys.
        await online.keyboard.insertText(typed);
        await expect.poll(async () => editor.textContent(), { timeout: 30_000 }).toContain(typed);
        await waitForDiagnostic(online);
        const listed = new Set(readPackFiles().map(([url]) => url));
        const files = [...loaded].filter((url) => listed.has(new URL(url).pathname));
        expect(files.length, 'the C# service loaded listed pack files').toBeGreaterThan(0);
        await waitForPackStore(online, files);
        expect(await readAssetCachePackFiles(online), 'tau-assets-v3 holds a csharp-language/ file').toStrictEqual([]);
        await clearHttpCache(fresh, online);
        await online.close();

        await fresh.setOffline(true);
        const page = await fresh.newPage();
        const answers: Array<{ path: string; status: number; fromServiceWorker: boolean }> = [];
        const failed: string[] = [];
        page.on('response', (response) => {
          const { pathname } = new URL(response.url());
          if (response.request().serviceWorker() === null && isCsharpFile(pathname)) {
            answers.push({
              path: pathname,
              status: response.status(),
              fromServiceWorker: response.fromServiceWorker(),
            });
          }
        });
        page.on('requestfailed', (request) => {
          const { pathname } = new URL(request.url());
          if (isCsharpFile(pathname)) {
            failed.push(`${pathname} ${request.failure()?.errorText ?? 'failed'}`);
          }
        });
        try {
          await page.goto(projectUrl);
          await page.locator(workspace).waitFor({ timeout: 60_000 });
          await page.getByRole('button', { name: 'Search', exact: true }).click();
          await page.getByPlaceholder('Search projects, chats, and actions…').fill('Open files');
          await page.getByText('Open files', { exact: true }).click();
          await page.getByRole('treeitem', { name: 'Helper.cs', exact: true }).first().click({ timeout: 60_000 });
          const offlineEditor = page.locator('.cm-editor .cm-content').first();
          await offlineEditor.waitFor({ timeout: 60_000 });
          await expect.poll(async () => offlineEditor.textContent(), { timeout: 30_000 }).toContain(typed);
          await waitForDiagnostic(page);
          const expected = new Set(files.map((url) => new URL(url).pathname));
          await expect
            .poll(() => answers.filter((answer) => expected.has(answer.path)).length, {
              timeout: 120_000,
              interval: 1000,
            })
            .toBeGreaterThanOrEqual(expected.size);
        } finally {
          await page.close();
          await fresh.setOffline(false);
        }
        expect(failed).toStrictEqual([]);
        expect(answers.filter((answer) => !answer.fromServiceWorker || answer.status !== 200)).toStrictEqual([]);
      } finally {
        await fresh.close();
      }
    }, 600_000);

    it('KA-ON row 3: should store a kernel through the fill’s want in the routed tier and render it offline from the worker', async () => {
      const fresh = await freshContext();
      // A context route: the HTTP cache keeps nothing and every request reaches the worker as `reload` (OW11's Risk).
      await fresh.route('**/*', async (route) => route.continue());
      try {
        const online = await fresh.newPage();
        const loaded: string[] = [];
        online.on('response', (response) => {
          if (
            response.request().serviceWorker() === null &&
            response.ok() &&
            kernelWasm.test(new URL(response.url()).pathname)
          ) {
            loaded.push(response.url());
          }
        });
        await online.goto(`${origin()}/projects`);
        await waitForControllingWorker(online);
        const projectUrl = await remixKernelFixture(online);
        const wasm = listedKernelWasm(loaded);
        expect(wasm.map((url) => new URL(url).pathname)).toStrictEqual(
          expect.arrayContaining([expect.stringMatching(replicadWasm)]),
        );
        // The first-use reads all miss, so each is a want, fetched by a fill batch once two minutes old.
        await online.goto(`${origin()}/projects`);
        await waitForPackStore(online, wasm, 360_000);
        expect(await readAssetCachePackFiles(online)).toStrictEqual([]);
        await online.close();

        const offline = await renderOffline(fresh, projectUrl);
        expect(offline.failed).toStrictEqual([]);
        const replicad = offline.wasm.filter((answer) => replicadWasm.test(answer.path));
        expect(replicad.length, 'no replicad wasm arrived offline').toBeGreaterThan(0);
        expect(replicad.every((answer) => answer.fromServiceWorker && answer.status === 200)).toBe(true);
      } finally {
        await fresh.close();
      }
    }, 900_000);

    it('KA-ON row 5: should write nothing to the pack store in safe mode, and render offline after its sweep, a new install and fill', async () => {
      const fresh = await persistentContext();
      try {
        const online = await fresh.newPage();
        const loaded: string[] = [];
        online.on('response', (response) => {
          if (
            response.request().serviceWorker() === null &&
            response.ok() &&
            kernelWasm.test(new URL(response.url()).pathname)
          ) {
            loaded.push(response.url());
          }
        });
        await online.goto(`${origin()}/projects`);
        await waitForControllingWorker(online);
        const projectUrl = await remixKernelFixture(online);
        const wasm = listedKernelWasm(loaded);
        await waitForPackStore(online, wasm);
        const readBlobKeys = async (page: Page): Promise<readonly string[]> =>
          page.evaluate(async () => {
            if (!(await caches.has('tau-kernel-blobs-v1'))) {
              return [];
            }
            const cache = await caches.open('tau-kernel-blobs-v1');
            const keys = await cache.keys();
            return keys.map((request) => request.url).toSorted();
          });
        const before = await readBlobKeys(online);

        // Safe mode: the worker goes and its caches are swept; the pack store is not a worker cache.
        const safeUrl = new URL(projectUrl);
        safeUrl.searchParams.set('safe', '1');
        await online.goto(safeUrl.href);
        await expect
          .poll(
            async () =>
              online.evaluate(async () => {
                const registrations = await navigator.serviceWorker.getRegistrations();
                return registrations.length;
              }),
            {
              timeout: 60_000,
              interval: 500,
            },
          )
          .toBe(0);
        await online.waitForTimeout(5000);
        expect(await readBlobKeys(online), 'safe mode wrote to or swept the pack store').toStrictEqual(before);

        // A new install and fill, and no online run of the kernel.
        await online.goto(`${origin()}/projects`);
        await waitForControllingWorker(online);
        await waitForWhole(online);
        await clearHttpCache(fresh, online);
        await online.close();

        const offline = await renderOffline(fresh, projectUrl);
        expect(offline.failed).toStrictEqual([]);
        const replicad = offline.wasm.filter((answer) => replicadWasm.test(answer.path));
        expect(replicad.length, 'no replicad wasm arrived offline').toBeGreaterThan(0);
        expect(replicad.every((answer) => answer.fromServiceWorker && answer.status === 200)).toBe(true);
      } finally {
        await fresh.close();
      }
    }, 900_000);

    it('KA-ON row 6, PK6: should render a model whose stored kernel blob fails its integrity on the same page load, and repair the blob', async () => {
      // No Playwright route here: one sends every request as `reload`, so the row would pass with a loader that never retries.
      // PicoVoxel, not replicad: the row needs a kernel whose wasm loads through the wasm loader with its integrity.
      const fresh = await persistentContext();
      try {
        const online = await fresh.newPage();
        const loaded: string[] = [];
        online.on('response', (response) => {
          if (
            response.request().serviceWorker() === null &&
            response.ok() &&
            picovoxelWasm.test(new URL(response.url()).pathname)
          ) {
            loaded.push(response.url());
          }
        });
        await online.goto(`${origin()}/projects`);
        await waitForControllingWorker(online);
        const projectUrl = await remixKernelFixture(online, picovoxelFixture);
        const kernelUrl = listedKernelWasm(loaded).find((url) => picovoxelWasm.test(new URL(url).pathname));
        if (kernelUrl === undefined) {
          expect.fail('the kernel loaded no listed picovoxel wasm');
        }
        await waitForPackStore(online, [kernelUrl]);
        const tuple = readPackFiles().find(([url]) => url === new URL(kernelUrl).pathname);
        const blobUrl = new URL(blobPathOf(tuple?.[1] ?? expect.fail('no tuple')), origin()).href;
        const expected = Buffer.from((tuple?.[1] ?? '').slice('sha384-'.length), 'base64').toString('hex');
        const readBlobDigest = async (page: Page): Promise<string | undefined> =>
          page.evaluate(async (key) => {
            const stored = await caches.match(key, { cacheName: 'tau-kernel-blobs-v1' });
            if (stored === undefined) {
              return undefined;
            }
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-384', await stored.arrayBuffer()));
            return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
          }, blobUrl);
        expect(await readBlobDigest(online)).toBe(expected);
        await clearGeometryCache(online);
        await online.evaluate(async (key) => {
          const cache = await caches.open('tau-kernel-blobs-v1');
          await cache.put(key, new Response(new Uint8Array(4096).fill(7)));
        }, blobUrl);
        expect(await readBlobDigest(online)).not.toBe(expected);
        // The HTTP cache holds no copy, so the worker's first answer is the damaged blob and the retry is the network's.
        await clearHttpCache(fresh, online);

        const answers: Array<{ fromServiceWorker: boolean; status: number }> = [];
        fresh.on('response', (response) => {
          if (response.url() === kernelUrl && response.request().serviceWorker() === null) {
            answers.push({ fromServiceWorker: response.fromServiceWorker(), status: response.status() });
          }
        });
        await online.goto(projectUrl);
        await online.locator(workspace).waitFor({ timeout: 60_000 });
        await waitForRenderedModel(online);
        expect(answers[0], 'the worker answered the first request, with the damaged blob').toStrictEqual({
          fromServiceWorker: true,
          status: 200,
        });
        expect(answers.at(-1), 'the retry was the network’s').toStrictEqual({ fromServiceWorker: false, status: 200 });
        await expect.poll(async () => readBlobDigest(online), { timeout: 60_000 }).toBe(expected);
        await clearGeometryCache(online);
        await clearHttpCache(fresh, online);
        await online.close();

        const offline = await renderOffline(fresh, projectUrl, picovoxelWasm);
        expect(offline.failed).toStrictEqual([]);
        expect(offline.wasm.length, 'no picovoxel wasm arrived offline').toBeGreaterThan(0);
        expect(offline.wasm.every((answer) => answer.fromServiceWorker && answer.status === 200)).toBe(true);
      } finally {
        await fresh.close();
      }
    }, 600_000);
  });
});
