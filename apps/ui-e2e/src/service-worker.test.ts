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
 * Needs a built UI (`nx run ui:build`). `TAU_E2E_CHROMIUM_EXECUTABLE` points at a Chromium other than Playwright's
 * pinned revision.
 */
// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { createRequestHandler } from '@react-router/express';
import { coiMiddleware } from '@taucad/runtime/cross-origin-isolation/express';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page, Response as PageResponse } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// oxlint-disable-next-line no-restricted-imports -- the app's own offline copy: the row reads the words the page shows.
import { pageNeedsConnectionCopy, settingsNeedConnectionCopy } from '../../ui/app/lib/offline-copy.ts'; // eslint-disable-line @nx/enforce-module-boundaries -- as above
// oxlint-disable-next-line no-restricted-imports -- the registry's own list: the row opens every page it names.
import { offlineDocumentPaths, shellSentinel } from '../../ui/app/lib/route-classes.ts'; // eslint-disable-line @nx/enforce-module-boundaries -- as above

type ServerBuild = Parameters<typeof createRequestHandler>[0]['build'];
// oxlint-disable-next-line typescript/no-restricted-types -- Workbox's precache wire value for "no revision".
type PrecacheEntry = { readonly url: string; readonly revision: string | null };

const buildRoot = resolve(import.meta.dirname, '../../ui/build');
const clientRoot = join(buildRoot, 'client');
const workspace = '[data-project-workspace]';

const startServer = async (build: ServerBuild): Promise<{ origin: string; close: () => Promise<void> }> => {
  const app = express();
  app.disable('x-powered-by');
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
});
