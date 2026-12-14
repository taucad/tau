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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// oxlint-disable-next-line no-restricted-imports -- the app's own offline copy: the row reads the words the page shows.
import { pageNeedsConnectionCopy, settingsNeedConnectionCopy } from '../../ui/app/lib/offline-copy.ts'; // eslint-disable-line @nx/enforce-module-boundaries -- as above
// oxlint-disable-next-line no-restricted-imports -- the registry's own list: the row opens every page it names.
import { offlineDocumentPaths, shellSentinel } from '../../ui/app/lib/route-classes.ts'; // eslint-disable-line @nx/enforce-module-boundaries -- as above
// oxlint-disable-next-line no-restricted-imports -- the build's own pack mapping: the row holds the stored catalogue to it.
import { isPackUrl, readPackSet } from '../../ui/scripts/precache-list.ts'; // eslint-disable-line @nx/enforce-module-boundaries -- as above
// oxlint-disable-next-line no-restricted-imports -- the worker's own message type: the rows ask it for its version state.
import { versionStateMessageType } from '../../ui/app/offline/pwa-messages.ts'; // eslint-disable-line @nx/enforce-module-boundaries -- as above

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

/**
 * Whether the controlling worker reports its version whole: every catalogue entry stored or superseded (R7's version
 * state, `versionStateMessageType`). `false` without a controller or an answer within 5 s.
 */
const readVersionWhole = async (page: Page): Promise<boolean> =>
  page.evaluate(
    async (type) =>
      new Promise<boolean>((resolve) => {
        const { controller } = navigator.serviceWorker;
        if (controller === null) {
          resolve(false);
          return;
        }
        const channel = new MessageChannel();
        const timer = setTimeout(() => {
          resolve(false);
        }, 5000);
        channel.port1.addEventListener('message', (event: MessageEvent<{ whole?: unknown }>) => {
          clearTimeout(timer);
          resolve(event.data.whole === true);
        });
        channel.port1.start();
        controller.postMessage({ type }, [channel.port2]);
      }),
    versionStateMessageType,
  );

/** Wait, with the page idle on an app page that asks for the fill (OW3), until the worker reports its version whole. */
const waitForWhole = async (page: Page, timeout = 300_000): Promise<void> => {
  await expect.poll(async () => readVersionWhole(page), { timeout, interval: 1000 }).toBe(true);
};

/**
 * Keeps a context's pages from asking for the fill (OW3): `Save-Data` on, with no stored request, so a row reads the
 * boot tier the install stored and nothing the fill added.
 */
const keepFillAway = async (context: BrowserContext): Promise<void> => {
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'connection', {
      configurable: true,
      get: () => ({ saveData: true, effectiveType: '4g', addEventListener: () => undefined }),
    });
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
   * runtime's client, the panes) is outside the boot tier until the fill (OW3), so the row reads the frame and the file
   * service, not the workspace.
   */
  it('B1: should start the file service offline from the precache alone, the worker answering its two workers', async () => {
    const fresh = await (browser ?? expect.fail('the browser did not start')).newContext();
    try {
      await fresh.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
      });
      // B1 reads the boot tier alone: its pages never ask for the fill (OW3).
      await keepFillAway(fresh);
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
      // A sentinel shell's path is opened at a real URL of its page (a project preview).
      for (const path of offlineDocumentPaths.map((prerendered) =>
        prerendered.replaceAll(shellSentinel, 'offline-sample'),
      )) {
        // oxlint-disable-next-line no-await-in-loop -- one page, opened at each path in turn.
        const open = await readOpen(page, await page.goto(`${origin()}${path}`));
        expect(open, path).toStrictEqual(isolatedFromCache);
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await page.getByRole('main').waitFor({ timeout: 60_000 });
        // oxlint-disable-next-line no-await-in-loop -- as above.
        expect(await page.getByRole('heading', { name: 'Something went wrong' }).count(), path).toBe(0);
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
      // blueprint OW2) hold the worker's own bookkeeping, under paths no deploy serves.
      [...(stored.some((cache) => cache.name === 'tau-assets-v3') ? ['tau-assets-v3'] : []), 'tau-versions-v3'],
    );
    const records = stored.find((cache) => cache.name === 'tau-versions-v3')?.urls ?? [];
    expect(records.filter((url) => !url.startsWith('/__tau/'))).toStrictEqual([]);
    const everything = stored.flatMap((cache) => cache.urls);
    expect(everything.filter((url) => /\.data|^\/api\/|^\/auth\/|^\/health\//u.test(url))).toStrictEqual([]);
    expect(precache.filter((entry) => entry.url.endsWith('.wasm'))).toStrictEqual([]);
    await page.close();
  }, 120_000);

  /*
   * F1 (offline PWA blueprint revision 6, OW3): once the fill has made the version whole, offline, a local project
   * opens and draws its workspace, a never-visited route opens, and no same-origin request fails except packs, the
   * API and the replicad runtime source map (Risks); no S4 file is among the failures. Before OW3 the project's lazy
   * code was outside the precache and the open stopped at "Couldn't open this project. You're offline."
   */
  it('F1: should open a local project and a never-visited route offline once the fill made the version whole', async () => {
    const fresh = await (browser ?? expect.fail('the browser did not start')).newContext();
    try {
      await fresh.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
      });
      await fresh.addCookies([{ name: 'tau-entry', value: 'app', url: origin() }]);
      const online = await fresh.newPage();
      await online.goto(`${origin()}/projects/new`);
      await waitForControllingWorker(online);
      await online.locator('input#project-name').fill('Filled gearbox');
      await online.getByRole('button', { name: /Create Project/u }).click();
      await online.waitForURL(/\/w\/[^/]+\/[^/?]+$/u, { timeout: 60_000 });
      await online.locator(workspace).waitFor({ timeout: 60_000 });
      const projectUrl = online.url();
      await online.goto(`${origin()}/projects`);
      await waitForWhole(online);
      // Only the precache answers offline: the first-use cache and the HTTP cache go.
      await online.evaluate(async () => {
        for (const name of await caches.keys()) {
          if (!name.startsWith('tau-precache-') && name !== 'tau-versions-v3') {
            // oxlint-disable-next-line no-await-in-loop -- a handful of caches, deleted in turn.
            await caches.delete(name);
          }
        }
      });
      const session = await fresh.newCDPSession(online);
      await session.send('Network.clearBrowserCache');
      await session.detach();
      await online.close();

      await fresh.setOffline(true);
      const page = await fresh.newPage();
      const failed: string[] = [];
      page.on('requestfailed', (request) => {
        const url = new URL(request.url());
        if (url.origin === origin()) {
          failed.push(url.pathname);
        }
      });
      const project = await readOpen(page, await page.goto(projectUrl));
      expect(project).toStrictEqual(isolatedFromCache);
      await page.locator(workspace).waitFor({ timeout: 60_000 });
      const projectState = {
        frame: await page.locator('[data-slot="workspace-frame"]').count(),
        error: await page.getByRole('heading', { name: 'Something went wrong' }).count(),
        offlineOpen: await page.getByText(/Couldn.t open this project/u).count(),
      };
      const settings = await readOpen(page, await page.goto(`${origin()}/projects?settings=compute`));
      expect(settings.status).toBe(200);
      await page.getByRole('dialog').first().waitFor({ timeout: 30_000 });
      const settingsError = await page.getByRole('heading', { name: 'Something went wrong' }).count();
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
        settingsError,
        unexpected,
        s4Failures: failed.filter((path) => s4.has(path)),
      }).toStrictEqual({
        projectState: { frame: 1, error: 0, offlineOpen: 0 },
        settingsError: 0,
        unexpected: [],
        s4Failures: [],
      });
    } finally {
      await fresh.setOffline(false).catch(() => undefined);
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
  it('R4: should render a model offline whose kernel ran online, with no failed kernel request, in a persistent profile', async () => {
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

        /* The worker copies a kernel file from the HTTP cache into its first-use cache after the page's own request:
           wait until that copy holds replicad's and esbuild's wasm, so the row does not race it. */
        const wasmUrls = [...onlineWasm];
        expect(
          wasmUrls.map((url) => new URL(url).pathname),
          'the kernel never loaded replicad and esbuild wasm online',
        ).toStrictEqual(
          expect.arrayContaining([expect.stringMatching(replicadWasm), expect.stringMatching(esbuildWasm)]),
        );
        await expect
          .poll(async () => readUnheldFiles(page, wasmUrls), {
            timeout: 60_000,
            interval: 500,
            message: 'the kernel wasm was not held on the device',
          })
          .toStrictEqual([]);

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
});
