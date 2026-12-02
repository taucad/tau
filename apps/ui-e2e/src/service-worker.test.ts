/**
 * The web app's one service worker on a built app (progressive loading PL7, shell invariants 8 and 9).
 *
 * The real production UI build is served as the deployed site serves it for these purposes: the client output as
 * static files, every other request to the server build, cross-origin isolation headers on every response
 * (`coiMiddleware`). A first visit installs the worker; with the browser then offline, Home (the visitor's `tau-entry`
 * preference set, and the installed app's start URL) and a project created on this device open from the worker, each
 * cross-origin isolated, from the precached shell with its headers replayed. API, auth, data requests and marketing
 * pages are never answered by it, and the precache holds exactly the list the build generated from the route-class
 * registry: no deferred-tier, wasm or worker asset.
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
import type { Browser, BrowserContext, Page, Response as PageResponse, Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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

const startServer = async (
  build: ServerBuild,
): Promise<{ origin: string; requested: readonly string[]; close: () => Promise<void> }> => {
  const app = express();
  const requested: string[] = [];
  app.disable('x-powered-by');
  // Every path the server was asked for, in order: the U24 probe reads whether a navigation reached it.
  app.use((request, _response, next) => {
    requested.push(request.path);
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
const waitForControllingWorker = async (page: Page): Promise<void> => {
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated', undefined, {
    timeout: 60_000,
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

  beforeAll(async () => {
    const build = (await import(pathToFileURL(join(buildRoot, 'server/index.js')).href)) as ServerBuild;
    precache = JSON.parse(await readFile(join(buildRoot, 'service-worker-precache.json'), 'utf8')) as PrecacheEntry[];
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

  it('should precache exactly the generated list, and keep no API or data response anywhere', async () => {
    const page = await newPage();
    await page.goto(`${origin()}/projects`);
    await waitForControllingWorker(page);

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
    expect(precached?.urls.toSorted()).toStrictEqual(precache.map((entry) => entry.url).toSorted());
    expect(stored.map((cache) => cache.name).filter((name) => !name.startsWith('tau-precache-'))).toStrictEqual(
      // The asset cache carries the cache version since FP3 (`pwa-messages.ts`).
      stored.some((cache) => cache.name === 'tau-assets-v3') ? ['tau-assets-v3'] : [],
    );
    const everything = stored.flatMap((cache) => cache.urls);
    expect(everything.filter((url) => /\.data|^\/api\/|^\/auth\/|^\/health\//u.test(url))).toStrictEqual([]);
    expect(precache.filter((entry) => entry.url.endsWith('.wasm'))).toStrictEqual([]);
    await page.close();
  }, 120_000);

  /*
   * R4 (offline PWA blueprint WP1), a guard that is green today: in a persistent profile both the HTTP cache and the
   * worker's first-use cache hold the kernel's files once it ran online (`evidence/kernel-wasm-by-profile.json`), so the
   * model renders offline. An incognito-like context keeps neither, which is why this row has its own profile.
   */
  it('R4: should render a model offline whose kernel ran online, with no failed kernel request, in a persistent profile', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'tau-ui-e2e-r4-profile-'));
    const persistent = await chromium.launchPersistentContext(profile, {
      executablePath: process.env['TAU_E2E_CHROMIUM_EXECUTABLE'],
    });
    try {
      await persistent.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
      });
      let offline = false;
      const failedKernelRequests: string[] = [];
      persistent.on('requestfailed', (request) => {
        const { pathname } = new URL(request.url());
        if (offline && kernelRequest.test(pathname)) {
          failedKernelRequests.push(`${pathname} ${request.failure()?.errorText ?? 'failed'}`);
        }
      });
      persistent.on('response', (response) => {
        const { pathname } = new URL(response.url());
        if (offline && kernelRequest.test(pathname) && response.status() >= 400) {
          failedKernelRequests.push(`${pathname} ${String(response.status())}`);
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

      offline = true;
      await persistent.setOffline(true);
      try {
        await page.reload();
        await page.locator(workspace).waitFor({ timeout: 60_000 });
        await waitForRenderedModel(page);
      } finally {
        await persistent.setOffline(false);
      }
      expect(failedKernelRequests).toStrictEqual([]);
    } finally {
      await persistent.close();
      await rm(profile, { recursive: true, force: true });
    }
  }, 300_000);

  /*
   * U24 probe (offline PWA blueprint WP1), report only: U24 holds a shell's document with a `context.route` and fails on
   * `main` at its setup check, no request held. Since FP1 every network answer to a navigation is the navigation
   * preload response (`service-worker.ts`, `readNavigation`), which a route may never see. The probe opens a document
   * the worker answers network-first through preload, with a route on its URL that lets every request go on, and
   * records whether the route saw it. Its reading goes to an artifact and a notice for U24's owner, the loading thread
   * that owns S-shell (#2116); only a harness fault fails it.
   */
  it('U24 probe, report only: records whether a context route sees a navigation the worker answers through navigation preload', async ({
    annotate,
  }) => {
    const probed = '/projects';
    const page = await newPage();
    await page.goto(`${origin()}${probed}`);
    await waitForControllingWorker(page);
    const navigationPreload = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      return registration.navigationPreload.getState();
    });

    const routed: Array<{ navigation: boolean; fromServiceWorker: boolean }> = [];
    const matches = (url: URL): boolean => url.origin === origin() && url.pathname === probed;
    const observe = async (route: Route): Promise<void> => {
      routed.push({
        navigation: route.request().isNavigationRequest(),
        fromServiceWorker: route.request().serviceWorker() !== null,
      });
      await route.fallback();
    };
    const asked = server?.requested.length ?? 0;
    await context?.route(matches, observe);
    let opened: Awaited<ReturnType<typeof readOpen>>;
    try {
      opened = await readOpen(page, await page.goto(`${origin()}${probed}`));
    } finally {
      await context?.unroute(matches, observe);
    }
    const serverRequests = (server?.requested ?? []).slice(asked).filter((path) => path === probed).length;
    let verdict = 'inconclusive: navigation preload was not enabled';
    if (navigationPreload.enabled) {
      verdict =
        routed.length > 0
          ? 'a context route sees the navigation: U24 can be forced by a route'
          : 'no context route sees the navigation: U24 must hold the document at a stand-in server';
    }
    const reading = {
      path: probed,
      navigationPreload,
      routed,
      serverRequests,
      fromServiceWorker: opened.fromServiceWorker,
      servedFromCache: opened.servedFromCache,
      status: opened.status,
      verdict,
    };
    await mkdir(join(outputRoot, 'service-worker'), { recursive: true });
    await writeFile(
      join(outputRoot, 'service-worker/u24-navigation-preload-probe.json'),
      `${JSON.stringify(reading, null, 2)}\n`,
    );
    await annotate(`U24 probe: ${verdict} (${JSON.stringify(reading)})`, 'notice');
    await page.close();
  }, 120_000);
});
