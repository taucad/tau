/**
 * The web app's service worker across a deploy (progressive loading PL7, ruling OD3), on two deploys of one built UI
 * (`support/two-deploys.ts`, as `stale-deploy-recovery.test.ts` serves them).
 *
 * - A tab the worker controls is one deploy behind until the update rule fires: it keeps working on the deploy it
 *   loaded, and once the server names the new build the page activates the new worker silently, so the next document
 *   load opens the new deploy.
 * - The kill switch (`TAU_SERVICE_WORKER_KILL_SWITCH=true`, `apps/ui/build-environment.ts`): one deploy whose
 *   `/service-worker.js` is the retiring worker, built here by the build's own `buildServiceWorker`, retires an
 *   installed worker. The first open after the deploy is the last one the old worker answers and fetches the retiring
 *   worker, which skips waiting and so activates, with the page still open, once the old worker is idle (here the row
 *   stops the old worker through DevTools once the retiring worker waits); from the next page load the browser holds
 *   no worker cache and no registration, and documents are the network's, cross-origin isolated. The next deploy's
 *   pages here are the ordinary build's, made to register nothing as a kill switch build's do
 *   (`killSwitchPageScript`, `offline-shell.test.tsx`).
 * - The retired `/usage` worker (`/offline-shell-worker.js`, scope `/`, ui@0.3.0 and earlier): every PL7 build ships
 *   the retiring worker at its URL. After one deploy of an ordinary build the registration holds the web app's worker
 *   and none of the retired worker's caches; after one of a kill switch build there is no registration at all.
 *
 * A new suite: it runs in the nightly `test:e2e:service-worker` and joins the merge queue's `test:e2e:queue` only after
 * five consecutive green nightlies (the end-to-end ratchet).
 *
 * Needs a built UI (`nx run ui:build`). `TAU_E2E_CHROMIUM_EXECUTABLE` points at a Chromium other than Playwright's
 * pinned revision.
 */
// @vitest-environment node
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
// oxlint-disable no-restricted-imports -- The Node-only target runs without browser aliases.
import {
  buildKillSwitchWorker,
  buildRoot,
  checkForUpdate,
  deployGap,
  fillLogPageScript,
  killSwitchPageScript,
  prepareDeploys,
  projectShellUrl,
  readCatalogue,
  readFillLog,
  readFillTraffic,
  readVersionWhole,
  readWaitingInstalled,
  saveDataPageScript,
  startDeployServer,
  waitForControllingWorker,
  waitForWhole,
  withSaveDataWorker,
} from './support/two-deploys.ts';
import type { Deploy, DeployServer, Deploys } from './support/two-deploys.ts';
import { linkProfiles, startLinkEmulator } from './support/link-emulator.ts';
import type { LinkEmulator, LinkProfile, LinkProfileName } from './support/link-emulator.ts';
import {
  fillPausePageScript,
  fillPausedKey,
  judgeCase,
  lowerBounds,
  median,
  noteVersionStatus,
  projectCanvas,
  reachedAt,
  startingBounds,
} from './support/slow-link.ts';
import type { VersionTimeline } from './support/slow-link.ts';
// oxlint-enable no-restricted-imports
/* oxlint-disable no-restricted-imports -- the app's own offline copy: the rows read the words the page shows. */
/* eslint-disable @nx/enforce-module-boundaries -- as above */
import {
  codeNotOnDeviceCopy,
  offlineAvailabilityTitle,
  offlineAvailableCopy,
  offlineNotYetCopy,
} from '../../ui/app/lib/offline-copy.ts';
/* eslint-enable @nx/enforce-module-boundaries -- the imports above only */
/* oxlint-enable no-restricted-imports -- the imports above only */

/** A chunk of Settings' closure (`workerHeldRoots`): in the boot tier, so precached, and loaded by no page here. */
const settingsChunk = /^\/assets\/settings-content-[\w-]+\.js$/u;

/** A request the page's worker makes: it has no destination. */
const workerOnly = ['empty'];

const readBuildIdOf = async (page: Page): Promise<string | undefined> =>
  page.evaluate(() => (globalThis as { ENV?: { TAU_BUILD_ID?: string } }).ENV?.TAU_BUILD_ID);

/** The worker's registration and caches, or `undefined` while the page is between documents. */
const readWorkerState = async (
  page: Page,
): Promise<{ readonly registered: boolean; readonly caches: readonly string[] } | undefined> => {
  try {
    return await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      const names = await caches.keys();
      return { registered: registration !== undefined, caches: names.filter((name) => name.startsWith('tau-')) };
    });
  } catch {
    return undefined;
  }
};

/**
 * A stand-in for the retired `/usage` worker that ui@0.3.0 and earlier registered at `/offline-shell-worker.js`, scope
 * `/` (`offline-shell-worker.ts`, removed by PL7): what matters here is its URL, its scope, its versioned
 * `tau-offline-shell-<version>` cache, a fetch handler answering navigations, and that it never skips waiting or claims.
 */
const legacyCache = 'tau-offline-shell-3f9a2c1d0b7e';
const legacyWorker = `
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open('${legacyCache}').then((cache) => cache.put('/usage/index.html', new Response('shell'))));
});
self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request));
  }
});
`;

/** The registration's active worker and the `tau-` caches, or `undefined` while the page is between documents. */
const readRegistration = async (
  page: Page,
): Promise<{ readonly script: string | undefined; readonly caches: readonly string[] } | undefined> => {
  try {
    return await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      const names = await caches.keys();
      const script = registration?.active?.scriptURL;
      return {
        script: script === undefined ? undefined : new URL(script).pathname,
        caches: names.filter((name) => name.startsWith('tau-')).toSorted(),
      };
    });
  } catch {
    return undefined;
  }
};

describe('the web app’s service worker across a deploy (PL7)', () => {
  let browser: Browser | undefined;
  let deploys: Deploys | undefined;
  let killSwitchWorker = '';
  let server: DeployServer | undefined;
  let context: BrowserContext | undefined;

  beforeAll(async () => {
    deploys = await prepareDeploys('service-worker');
    killSwitchWorker = await buildKillSwitchWorker();
    browser = await chromium.launch({ executablePath: process.env['TAU_E2E_CHROMIUM_EXECUTABLE'] });
  }, 120_000);

  /** Each row's own deploys, removed after it. */
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    await context?.close();
    await server?.close();
    context = undefined;
    server = undefined;
    for (const cleanup of cleanups.splice(0)) {
      // oxlint-disable-next-line no-await-in-loop -- a row's copies, removed in turn.
      await cleanup();
    }
  });

  afterAll(async () => {
    await browser?.close();
    await deploys?.remove();
  });

  /** A fresh browser context on a fresh pair of deploys, with the previous one live and its page loaded. */
  const open = async (
    path: string,
    {
      workers,
      retiredWorkers,
      retain = false,
    }: Readonly<{
      workers?: Readonly<Record<Deploy, string>>;
      retiredWorkers?: Readonly<Record<Deploy, string>>;
      /** The live next deploy also serves the previous deploy's files (`retain-previous-assets.mts`). */
      retain?: boolean;
    }> = {},
  ): Promise<{ readonly page: Page; readonly live: DeployServer }> => {
    if (browser === undefined || deploys === undefined) {
      expect.fail('the builds and browser did not start');
    }
    const live = await startDeployServer(
      deploys.builds,
      { shells: deploys.shells, workers: workers ?? deploys.workers.scripts, retiredWorkers },
      { hold: false, retain },
    );
    server = live;
    context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${live.origin}${path}`, { waitUntil: 'networkidle' });
    return { page, live };
  };

  /* The worker-controlled half of TAU-UI-6 (`stale-deploy-recovery.test.ts` runs without the worker). A page the
   * worker controls navigates after a deploy it has not heard of to a route whose chunk the live deploy still serves
   * (retained, `retain-previous-assets.mts`). The worker does not hold it, so the page's own request fetches it: the
   * route renders on the build the page loaded, one deploy behind, with no error and no reload, as ruling OD3 allows
   * until the server names the new build. Once it does, the root's client middleware (RR9) turns the next navigation
   * into a document load from the new deploy. A live deploy without the chunk answers 404, which is the recovery path
   * the other suite covers (the worker never asks again on the page's behalf: FP1). */
  it('should render a route of a replaced build from the live deploy, then load the next page from it once named', async () => {
    const { page, live } = await open('/', { retain: true });
    await waitForControllingWorker(page);

    live.deploy();
    await page.evaluate(() => {
      globalThis.history.pushState(null, '', '/import/github.com/taucad/tau');
      globalThis.dispatchEvent(new PopStateEvent('popstate'));
    });

    await page.getByRole('heading', { name: 'Import', exact: true }).waitFor({ timeout: 30_000 });
    expect(await page.getByRole('heading', { name: 'Something went wrong' }).count()).toBe(0);
    expect(await readBuildIdOf(page)).toBe(String(deploys?.previousBuildId));
    expect(live.documents).toStrictEqual(['previous']);

    // The server names the next build, as to a tab restored from the back/forward cache; `build-skew` takes its word
    // after three answers. The server counts an answer when it sends it, before the page has read it: the page holds
    // the verdict once its sidebar offers the update, which in a lone tab turns on with `replaced` itself. Navigating
    // any earlier is an ordinary client navigation on the build the page loaded (nightly 2026-11-24).
    await page.evaluate(() => {
      globalThis.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await expect.poll(() => live.buildChecks(), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
    await page.getByRole('button', { name: 'Update ready' }).waitFor({ state: 'attached', timeout: 30_000 });
    await page.evaluate(() => {
      const router = (
        globalThis as unknown as {
          readonly __reactRouterDataRouter: { navigate: (to: string) => Promise<void> };
        }
      ).__reactRouterDataRouter;
      void router.navigate('/projects');
    });

    // A document load: Playwright's own waits span the page between documents and stay bounded. `page.evaluate` has no
    // bound (it waits as long as the page does not answer), and `expect.poll` never abandons an attempt in flight.
    await page.waitForURL((url) => url.pathname === '/projects', { timeout: 30_000 });
    await page.waitForFunction(
      (nextBuildId) => (globalThis as { ENV?: { TAU_BUILD_ID?: string } }).ENV?.TAU_BUILD_ID === nextBuildId,
      String(deploys?.nextBuildId),
      { timeout: 30_000, polling: 250 },
    );
    expect(new URL(page.url()).pathname).toBe('/projects');
    expect(live.documents).toStrictEqual(['previous', 'next']);
    expect(await page.getByRole('heading', { name: 'Something went wrong' }).count()).toBe(0);
  }, 180_000);

  /* PL7, ruling OD3: a tab the service worker controls is one deploy behind until the update rule fires. It keeps
   * working on the deploy it loaded, a new document load is answered from the worker's precache, and once the server
   * names the new build the page activates the new worker silently, so the next document load opens the new deploy. */
  it('should keep a worker-controlled tab working and open the new deploy once the update rule fires', async () => {
    // The worker installs from a page outside a project workspace (B-27), then answers the project's opens.
    const { page, live } = await open('/projects');
    const buildIdOf = async (): Promise<string | undefined> => readBuildIdOf(page);
    await waitForControllingWorker(page);
    // Opened again under the worker: the shell comes from its precache and the deferred files are cached on first use.
    const controlled = await page.goto(`${live.origin}/w/home/bracket-v2`, { waitUntil: 'networkidle' });
    expect(controlled?.fromServiceWorker()).toBe(true);
    expect(await buildIdOf()).toBe(String(deploys?.previousBuildId));

    live.deploy();

    // One deploy behind: the old worker answers the open from its precache, and the page keeps working.
    const behind = await page.goto(`${live.origin}/w/home/bracket-v2`, { waitUntil: 'networkidle' });
    expect(behind?.fromServiceWorker()).toBe(true);
    expect(await buildIdOf()).toBe(String(deploys?.previousBuildId));
    await page.getByRole('main').waitFor({ timeout: 30_000 });
    expect(await page.getByRole('heading', { name: 'Something went wrong' }).count()).toBe(0);

    // That open's update check installed the next deploy's worker; once the server names the next build the page
    // activates it without reloading. The precache then holds the next deploy's shell beside the previous one's, which
    // activation keeps for the previous version's open pages (offline PWA blueprint OW2, H2).
    const precachedShells = async (): Promise<{ readonly revisions: string[]; readonly activated: boolean }> =>
      page.evaluate(async (shellUrl) => {
        const names = await caches.keys();
        const name = names.find((candidate) => candidate.startsWith('tau-precache-'));
        const cache = name === undefined ? undefined : await caches.open(name);
        const keys = cache === undefined ? [] : await cache.keys();
        const registration = await navigator.serviceWorker.getRegistration();
        return {
          revisions: keys
            .map((request) => new URL(request.url))
            .filter((url) => url.pathname === shellUrl)
            .map((url) => url.searchParams.get('__WB_REVISION__') ?? '')
            .toSorted(),
          // The new worker's install stores its shell before it waits; only its activation leaves none waiting.
          activated:
            registration?.waiting === null &&
            registration.installing === null &&
            registration.active?.state === 'activated',
        };
      }, projectShellUrl);
    await expect.poll(precachedShells, { timeout: 60_000, interval: 250 }).toStrictEqual({
      revisions: [
        deploys?.workers.shellRevisions.previous ?? '',
        deploys?.workers.shellRevisions.next ?? '',
      ].toSorted(),
      activated: true,
    });
    expect(await buildIdOf()).toBe(String(deploys?.previousBuildId));

    const updated = await page.goto(`${live.origin}/w/home/bracket-v2`, { waitUntil: 'networkidle' });
    expect(updated?.fromServiceWorker()).toBe(true);
    expect(await buildIdOf()).toBe(String(deploys?.nextBuildId));
    expect(await page.getByRole('heading', { name: 'Something went wrong' }).count()).toBe(0);
    expect(await page.evaluate(() => globalThis.crossOriginIsolated)).toBe(true);
  }, 180_000);

  it('should retire an installed worker with one deploy of the kill switch', async () => {
    const { page, live } = await open('/projects', {
      workers: { previous: deploys?.workers.scripts.previous ?? '', next: killSwitchWorker },
    });
    await waitForControllingWorker(page);
    const installed = await readWorkerState(page);
    expect(installed?.registered).toBe(true);
    expect(installed?.caches).toEqual(expect.arrayContaining([expect.stringMatching(/^tau-precache-/u)]));

    // From here the live deploy is a kill switch build: its pages register nothing.
    await context?.addInitScript(killSwitchPageScript);
    live.deploy();

    // The last open the old worker answers: its update check installs the retiring worker, which asks to activate at
    // once. Chrome lets it once the old worker has no event in flight (the open's own requests and the copies they
    // start), so it takes the open page, deletes the caches and unregisters while that page is open.
    // Committed is enough: once the retiring worker deletes the caches, the page may reload itself into the live deploy.
    const last = await page.goto(`${live.origin}/w/home/bracket-v2`, { waitUntil: 'commit' });
    expect(last?.fromServiceWorker()).toBe(true);
    /*
     * The row navigates only once the registration is retired. A navigation in flight when the old worker's last event
     * ends, so that it stops and the retiring worker activates, never commits while DevTools holds the service workers
     * (Playwright attaches to each with `waitForDebuggerOnStart`), in Chromium 158 and 161 alike; without that
     * attachment it commits (the row's flake, 2026-12-18). Chromium before 161 stops an idle old worker at once, and a
     * page request in that stop (the build check's `/health/build`) restarts it without its "terminate as soon as idle"
     * mark, so with DevTools attached it never idles out. So once the retiring worker waits, each poll stops the old
     * worker through the DevTools protocol (`ServiceWorker.stopWorker`), as idling out would. It never sets the skip
     * waiting flag: the open page is the old worker's, so the retiring worker activates only because it skips waiting
     * by itself (`activateRetirement`).
     */
    const cdp = await (context ?? expect.fail('no context')).newCDPSession(page);
    /** Every worker version's latest status and running status. */
    const versions = new Map<string, { readonly status: string; readonly runningStatus: string }>();
    cdp.on('ServiceWorker.workerVersionUpdated', ({ versions: updated }) => {
      for (const version of updated) {
        versions.set(version.versionId, { status: version.status, runningStatus: version.runningStatus });
      }
    });
    await cdp.send('ServiceWorker.enable');
    const retired = async (): Promise<boolean> => {
      const all = [...versions];
      const waiting = all.some(([, version]) => version.status === 'installed');
      const active = all.find(([, version]) => version.status === 'activated' && version.runningStatus !== 'stopped');
      if (waiting && active !== undefined) {
        // Refused once the version is gone.
        await cdp.send('ServiceWorker.stopWorker', { versionId: active[0] }).catch(() => undefined);
      }
      const state = await readWorkerState(page);
      return state?.registered === false && state.caches.length === 0;
    };
    try {
      await expect.poll(retired, { timeout: 60_000, interval: 250 }).toBe(true);
    } finally {
      await cdp.detach();
    }

    // The next page load is the network's.
    await page.goto(`${live.origin}/projects`, { waitUntil: 'commit' });
    await expect
      .poll(async () => readWorkerState(page), { timeout: 60_000, interval: 250 })
      .toStrictEqual({ registered: false, caches: [] });

    // Every later document load is the network's: the live deploy, cross-origin isolated, and still no worker cache.
    const next = await page.goto(`${live.origin}/w/home/bracket-v2`, { waitUntil: 'networkidle' });
    expect(next?.fromServiceWorker()).toBe(false);
    expect(await readBuildIdOf(page)).toBe(String(deploys?.nextBuildId));
    expect(await page.evaluate(() => globalThis.crossOriginIsolated)).toBe(true);
    expect(await page.getByRole('heading', { name: 'Something went wrong' }).count()).toBe(0);
    const after = await readWorkerState(page);
    expect(after?.caches).toStrictEqual([]);
  }, 180_000);

  /** The page's precache, as the worker keyed it: every stored URL. */
  const readPrecachedUrls = async (page: Page): Promise<readonly string[]> =>
    page.evaluate(async () => {
      const names = await caches.keys();
      const name = names.find((candidate) => candidate.startsWith('tau-precache-'));
      const cache = name === undefined ? undefined : await caches.open(name);
      const keys = cache === undefined ? [] : await cache.keys();
      return keys.map((request) => new URL(request.url).pathname);
    });

  /**
   * Have the waiting worker of the next deploy (the one the server now serves) take over the page: ask for the update,
   * activate the worker once it waits, and wait until it controls the page and its activation has finished.
   *
   * Each poll asks through the DevTools protocol (`ServiceWorker.skipWaiting`), not with a page message. Chromium
   * before 161 stops a `skipWaiting()`ed active worker once it idles, and a request from the page in that stop restarts
   * it without its "terminate as soon as idle" mark (`StartWorkerInternal` clears `needs_to_be_terminated_asap_`). A
   * worker with DevTools attached, as Playwright attaches to every service worker, then never idles out, so activation
   * waits for the 5 min lame-duck timer and a navigation meanwhile never commits. A repeated `SKIP_WAITING` message
   * re-arms nothing (Chromium keeps the first `skipWaiting()` pending); the protocol's call re-runs
   * `ActivateWaitingVersionWhenReady`, which marks the restarted worker again. Without DevTools the restarted worker
   * idles out after 30 s or a navigation activates the new one, so the app is unchanged; Chromium 161 keeps the mark.
   *
   * With `recorded`, the controller to replace is the one {@link recordController} kept before the deploy, so an update
   * the app's own rule already activated counts as taken over.
   */
  const activateNextWorker = async (
    page: Page,
    { recorded = false }: Readonly<{ recorded?: boolean }> = {},
  ): Promise<void> => {
    const scopeURL = await page.evaluate(async (keep) => {
      if (!keep) {
        (globalThis as { __previousController?: unknown }).__previousController = navigator.serviceWorker.controller;
      }
      const registration = await navigator.serviceWorker.getRegistration();
      await registration?.update();
      return registration?.scope;
    }, recorded);
    if (scopeURL === undefined) {
      expect.fail('the page has no worker registration');
    }
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('ServiceWorker.enable');
    const takenOver = async (): Promise<boolean> => {
      try {
        // A no-op until the next deploy's worker waits.
        await cdp.send('ServiceWorker.skipWaiting', { scopeURL });
        return await page.evaluate(() => {
          const { controller } = navigator.serviceWorker;
          return (
            controller !== (globalThis as { __previousController?: unknown }).__previousController &&
            controller?.state === 'activated'
          );
        });
      } catch {
        return false;
      }
    };
    try {
      await expect.poll(takenOver, { timeout: 60_000, interval: 250 }).toBe(true);
    } finally {
      await cdp.detach();
    }
  };

  /** Keep the page's controller now, the one {@link activateNextWorker} with `recorded` waits to see replaced. */
  const recordController = async (page: Page): Promise<void> => {
    await page.evaluate(() => {
      (globalThis as { __previousController?: unknown }).__previousController = navigator.serviceWorker.controller;
    });
  };

  /* Offline PWA blueprint OW2, row K1 (H2): activation keeps the previous activated version's files, so an open page of
   * that version still loads its lazy chunks offline, and only the version before it falls to the network. The chunk is
   * Settings' (`workerHeldRoots`), so it is precached, not a first-use copy; deploy 2 renames it, and the page has not
   * imported it. Before OW2, Workbox's cleanup deleted every entry the new list did not name, so the import failed. */
  it('should keep the previous version’s precached chunk for its open page offline, and drop it one deploy later (K1)', async () => {
    if (browser === undefined) {
      expect.fail('the browser did not start');
    }
    const renamed = await prepareDeploys('service-worker-k1', { rename: settingsChunk });
    try {
      // The live deploy's worker, read at each request: deploy 3 is deploy 2 under a later build id, as a deploy that
      // changes no file still stamps a new one.
      const workers: Record<Deploy, string> = { ...renamed.workers.scripts };
      const live = await startDeployServer(
        renamed.builds,
        { shells: renamed.shells, workers, clientRoots: renamed.clientRoots },
        { hold: false },
      );
      server = live;
      context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${live.origin}/projects`, { waitUntil: 'networkidle' });
      await waitForControllingWorker(page);

      const chunk = [...renamed.renamed.keys()].find((path) => settingsChunk.test(path));
      if (chunk === undefined) {
        expect.fail('deploy 2 renamed no Settings chunk');
      }
      expect(await readPrecachedUrls(page)).toContain(chunk);
      // Not imported yet, nor fetched by the page in any other way.
      const fetchedByPage = await page.evaluate(
        (path) => performance.getEntriesByType('resource').some((entry) => new URL(entry.name).pathname === path),
        chunk,
      );
      expect(fetchedByPage).toBe(false);

      // Deploy 2 activates under the open page.
      live.deploy();
      await activateNextWorker(page);
      expect(await readPrecachedUrls(page)).toContain(renamed.renamed.get(chunk));

      // Offline, with no first-use copy and no HTTP cache to fall back on: only the precache can answer.
      await page.evaluate(async () => caches.delete('tau-assets-v3'));
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.clearBrowserCache');
      await context.setOffline(true);
      // As source text: the test runner rewrites an `import()` written in a function it compiles.
      const imported = await page.evaluate<string>(
        `import(${JSON.stringify(chunk)}).then(() => 'resolved', (error) => String(error))`,
      );
      expect(imported).toBe('resolved');

      // Deploy 3 activates: the previous version is now deploy 2's, so deploy 1's chunk is deleted and a request for it
      // reaches the network. A fetch, not an import: the page's module map already holds the module it imported.
      await context.setOffline(false);
      workers.next = renamed.workers.scripts.next.replaceAll(
        String(renamed.nextBuildId),
        String(renamed.nextBuildId + deployGap),
      );
      await activateNextWorker(page);
      expect(await readPrecachedUrls(page)).not.toContain(chunk);
      const chunkRequests = (): number => live.requests.filter((request) => request.path === chunk).length;
      const before = chunkRequests();
      await page.evaluate(async (path) => {
        await fetch(path, { cache: 'no-store' }).catch(() => undefined);
      }, chunk);
      expect(chunkRequests()).toBe(before + 1);
    } finally {
      await renamed.remove();
    }
  }, 300_000);

  /* Offline PWA blueprint OW2, row K2 (H3): a first install cut short keeps what it stored, and the next visit's install
   * fetches only the rest. The server holds one boot-tier file (a Settings chunk no page of this row loads), and while
   * it is held the test ends the installing worker through the DevTools protocol, which fails its install: the worker
   * turns `redundant` without reaching `installed`, and a first install that fails removes its registration. Before
   * OW2 the next page found no registration and deleted every worker cache, so the next install fetched every file
   * again (Finding 11). */
  it('should keep a cut first install’s files and fetch only the rest on the next visit (K2)', async () => {
    if (browser === undefined || deploys === undefined) {
      expect.fail('the builds and browser did not start');
    }
    const list = (
      JSON.parse(await readFile(join(buildRoot, 'service-worker-precache.json'), 'utf8')) as Array<{ url: string }>
    ).map((entry) => entry.url);
    const held = list.find((url) => settingsChunk.test(url));
    if (held === undefined) {
      expect.fail('the precache list holds no Settings chunk');
    }
    const live = await startDeployServer(
      deploys.builds,
      { shells: deploys.shells, workers: deploys.workers.scripts },
      { hold: false },
    );
    server = live;
    const release = live.inject({ path: held, answer: 'hold', destination: workerOnly });
    context = await browser.newContext();
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    /** Every status each worker version went through, in order. */
    const statuses = new Map<string, string[]>();
    cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      for (const version of versions) {
        const seen = statuses.get(version.versionId) ?? [];
        if (seen.at(-1) !== version.status) {
          statuses.set(version.versionId, [...seen, version.status]);
        }
      }
    });
    await cdp.send('ServiceWorker.enable');
    // `load`, not `networkidle`: the held request stays open until the row releases it.
    await page.goto(`${live.origin}/projects`, { waitUntil: 'load' });

    // The install has stored every entry but the held one, which the server has received and holds.
    await expect
      .poll(
        async () => {
          const stored = await readPrecachedUrls(page);
          return stored.length;
        },
        { timeout: 60_000, interval: 250 },
      )
      .toBe(list.length - 1);
    expect(live.requests.some((request) => request.path === held && request.fault === 'hold')).toBe(true);
    const installing = [...statuses].find(([, seen]) => seen.at(-1) === 'installing')?.[0];
    if (installing === undefined) {
      expect.fail('no worker is installing');
    }
    await cdp.send('ServiceWorker.stopWorker', { versionId: installing });
    await expect.poll(() => statuses.get(installing)?.at(-1), { timeout: 30_000, interval: 100 }).toBe('redundant');
    expect(statuses.get(installing)).not.toContain('installed');
    release();
    const storedAtCut = new Set(await readPrecachedUrls(page));
    const notStored = list.filter((url) => !storedAtCut.has(url)).toSorted();
    expect(notStored).toStrictEqual([held]);

    // The next visit, with the HTTP cache cleared, so the server sees every file the install does not already hold.
    await cdp.send('Network.clearBrowserCache');
    const from = live.requests.length;
    await page.goto(`${live.origin}/projects`, { waitUntil: 'networkidle' });
    await waitForControllingWorker(page);
    const listed = new Set(list);
    const fetchedByInstall = [
      ...new Set(
        live.requests
          .slice(from)
          .filter((request) => !request.credentialed && request.destination === 'empty' && listed.has(request.path))
          .map((request) => request.path),
      ),
    ].toSorted();
    expect(fetchedByInstall).toStrictEqual(notStored);
  }, 300_000);

  /** A publication viewer page: off the fill's allowlist (card C1 option A), so a page there asks for no batch. */
  const publicationPage = '/s/builtin~replicad.hollow-box';

  /** The chat viewer's chunk: S1, outside the boot tier, and imported by a project's viewer pane only. */
  const viewerChunk = /^\/assets\/chat-viewer-[\w-]{8}\.js$/u;

  /** Each catalogue entry's group, by URL (deploy 1's catalogue, which names deploy 2's files by their old URLs). */
  const groupOf = (url: string): string | undefined => readCatalogue().find((entry) => entry.url === url)?.group;

  /** Deploy 2's URL of the one deploy 1 file the pattern names, which deploy 2 renamed. */
  const renamedOne = (renamed: Deploys, pattern: RegExp): Readonly<{ from: string; to: string }> => {
    const from = [...renamed.renamed.keys()].find((path) => pattern.test(path));
    const to = from === undefined ? undefined : renamed.renamed.get(from);
    if (from === undefined || to === undefined) {
      expect.fail(`deploy 2 renamed no file matching ${String(pattern)}`);
    }
    return { from, to };
  };

  /**
   * Two deploys of which the second renames the files `pattern` names, the first live, and a fresh context whose page
   * has filled deploy 1 to whole on `/projects` (an app page that asks for the fill, OW3).
   */
  const openFilled = async (
    name: string,
    pattern: RegExp,
    {
      scripts = [],
      saveDataWorker = false,
      beforeFill,
      persistent = false,
    }: Readonly<{
      scripts?: readonly string[];
      /** Both deploys' workers read `Save-Data` on, as the pages' `saveDataPageScript` makes them (OW4). */
      saveDataWorker?: boolean;
      /** Runs on the controlled page before the wait for whole (OW4: the switch turned on under `Save-Data`). */
      beforeFill?: (page: Page, origin: string) => Promise<void>;
      /**
       * A new persistent profile, whose HTTP cache is on disk (KA-ON row 4): a `browser.newContext()` keeps it in memory,
       * which did not keep replicad's wasm (22 MB), so its first use became a want the fill takes two minutes later.
       */
      persistent?: boolean;
    }> = {},
  ): Promise<{ readonly page: Page; readonly live: DeployServer; readonly renamed: Deploys }> => {
    if (browser === undefined) {
      expect.fail('the browser did not start');
    }
    const renamed = await prepareDeploys(name, { rename: pattern });
    cleanups.push(async () => renamed.remove());
    // Retained as production deploys retain them (`retain-previous-assets.mts`): a deploy-1 page's request that reaches
    // the network while the old worker stops for the swap gets its file, not the 404 that sends it to the stale-build
    // recovery's reload in the middle of the row.
    const live = await startDeployServer(
      renamed.builds,
      {
        shells: renamed.shells,
        workers: saveDataWorker
          ? {
              previous: withSaveDataWorker(renamed.workers.scripts.previous),
              next: withSaveDataWorker(renamed.workers.scripts.next),
            }
          : renamed.workers.scripts,
        clientRoots: renamed.clientRoots,
      },
      { hold: false, retain: true },
    );
    server = live;
    if (persistent) {
      const profile = await mkdtemp(join(tmpdir(), 'tau-ui-e2e-deploy-profile-'));
      cleanups.push(async () => rm(profile, { recursive: true, force: true }));
      context = await chromium.launchPersistentContext(profile, {
        executablePath: process.env['TAU_E2E_CHROMIUM_EXECUTABLE'],
      });
    } else {
      context = await browser.newContext();
    }
    // Do Not Track keeps the analytics notice away, so it covers no button the rows press.
    await context.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
    });
    for (const script of scripts) {
      // oxlint-disable-next-line no-await-in-loop -- a page script or two, added in order.
      await context.addInitScript(script);
    }
    await context.addCookies([{ name: 'tau-entry', value: 'app', url: live.origin }]);
    const page = await context.newPage();
    await page.goto(`${live.origin}/projects`, { waitUntil: 'load' });
    await waitForControllingWorker(page);
    await beforeFill?.(page, live.origin);
    await waitForWhole(page);
    return { page, live, renamed };
  };

  /** What the page's R7 tags would read for a code-load failure now (`code-load-tags.ts`, the same worker question). */
  const readWorkerTags = async (page: Page): Promise<{ controlled: string; versionWhole: string }> =>
    page.evaluate(
      async () =>
        new Promise<{ controlled: string; versionWhole: string }>((resolve) => {
          const { controller } = navigator.serviceWorker;
          if (controller === null) {
            resolve({ controlled: 'false', versionWhole: 'unknown' });
            return;
          }
          const pageBuild = Number((globalThis as { ENV?: { TAU_BUILD_ID?: string } }).ENV?.TAU_BUILD_ID);
          const channel = new MessageChannel();
          const timer = setTimeout(() => {
            resolve({ controlled: 'true', versionWhole: 'unknown' });
          }, 5000);
          channel.port1.addEventListener('message', (event: MessageEvent<{ whole: boolean; buildId: number }>) => {
            clearTimeout(timer);
            const { whole, buildId } = event.data;
            resolve({
              controlled: 'true',
              versionWhole: buildId === pageBuild ? (whole ? 'true' : 'false') : 'other_build',
            });
          });
          channel.port1.start();
          controller.postMessage({ type: 'tau-version-state' }, [channel.port2]);
        }),
    );

  /** Offline with only the precache to answer: the first-use cache and the HTTP cache go first. */
  const goOfflineOnPrecache = async (page: Page): Promise<void> => {
    await page.evaluate(async () => caches.delete('tau-assets-v3'));
    const cdp = await (context ?? expect.fail('no context')).newCDPSession(page);
    await cdp.send('Network.clearBrowserCache');
    await cdp.detach();
    await context?.setOffline(true);
  };

  /* Offline PWA blueprint revision 6, OW3, row F2 (I4): an update to a device that holds a whole version stores its diff
   * in its install event, after the boot tier, so right after it activates, before any fill batch, a deploy-2 page
   * imports renamed S1 chunks no page requested, offline. The page is kept from asking for deploy 2's fill: it waits on
   * the publication viewer, which is off the fill's allowlist (card C1 option A). Before OW3 the install held only the boot tier,
   * so the renamed S1 chunks were on no device. Loopback: F2 records no slow-link time. */
  it('F2: should import renamed S1 chunks offline right after an update activates, its diff batch having stored them', async () => {
    const { page, live, renamed } = await openFilled('service-worker-f2', viewerChunk, {
      scripts: [fillLogPageScript],
    });
    const renamedS1 = [...renamed.renamed]
      .filter(([from, to]) => groupOf(from) === 'S1' && to.endsWith('.js'))
      .map(([, to]) => to);
    expect(renamedS1.length, 'deploy 2 renames S1 chunks').toBeGreaterThan(0);
    // No page asks for deploy 2's fill: the publication viewer is off the allowlist (card C1 option A).
    await page.goto(`${live.origin}${publicationPage}`, { waitUntil: 'load' });
    live.deploy();
    await activateNextWorker(page);
    expect(await readFillTraffic(page)).toMatchObject({ asked: 0 });
    const precached = new Set(await readPrecachedUrls(page));
    expect(renamedS1.filter((url) => !precached.has(url))).toStrictEqual([]);

    await goOfflineOnPrecache(page);
    try {
      await page.goto(`${live.origin}/projects`, { waitUntil: 'load' });
      expect(await readBuildIdOf(page)).toBe(String(renamed.nextBuildId));
      const imported: Record<string, string> = {};
      for (const url of renamedS1) {
        // oxlint-disable-next-line no-await-in-loop -- one import at a time, each answer named.
        imported[url] = await page.evaluate<string>(
          `import(${JSON.stringify(url)}).then(() => 'resolved', (error) => String(error))`,
        );
      }
      expect(imported).toStrictEqual(Object.fromEntries(renamedS1.map((url) => [url, 'resolved'])));
    } finally {
      await context?.setOffline(false);
    }
  }, 600_000);

  /* OW3, row F7 (the fill window): an update whose diff batch could not store one renamed chunk (the server refuses the
   * worker's connection for it, which the diff batch leaves for the fill) activates not whole. Offline a
   * project's viewer then shows WP4's words in its pane, not the error page, and the R7 tags read `controlled=true,
   * version_whole=false`. The server's other answers prove the link up, so the new worker's fill gives the chunk up as
   * blocked for that worker start (OW7). Back online with the chunk served, the next worker start's first batch stores it
   * and the version reads whole. */
  it('F7: should show WP4’s words for a chunk the update did not store, tag it not whole, and fill it once online', async () => {
    const { page, live, renamed } = await openFilled('service-worker-f7', viewerChunk);
    await page.goto(`${live.origin}/projects/new`, { waitUntil: 'load' });
    await page.locator('input#project-name').fill('Window gearbox');
    await page.getByRole('button', { name: /Create Project/u }).click();
    await page.waitForURL(/\/w\/[^/]+\/[^/?]+$/u, { timeout: 60_000 });
    await page.locator('[data-project-workspace]').waitFor({ timeout: 60_000 });
    const projectUrl = page.url();
    await page.goto(`${live.origin}/projects`, { waitUntil: 'load' });
    await waitForWhole(page);

    const { to: chunk } = renamedOne(renamed, viewerChunk);
    const release = live.inject({ path: chunk, answer: 'reset', destination: workerOnly });
    live.deploy();
    await activateNextWorker(page);
    // Only the refused chunk may be missing offline. The project was left before its useful mark on a slow run, so its
    // hold (H1, 60 s) can cut the diff batch short; the fill then stores the other renamed files once the hold ends.
    const others = readCatalogue().flatMap(({ url }) => renamed.renamed.get(url) ?? []);
    await expect
      .poll(
        async () => {
          const stored = new Set(await readPrecachedUrls(page));
          return others.filter((url) => !stored.has(url));
        },
        { timeout: 120_000, interval: 500 },
      )
      .toStrictEqual([chunk]);
    expect(await readVersionWhole(page)).toBe(false);

    await goOfflineOnPrecache(page);
    let offline: { tags: unknown; words: string | undefined; error: number; buildId: string | undefined };
    try {
      await page.goto(projectUrl, { waitUntil: 'load' });
      // The pane's alert (`PanelEmptyState` owns its `data-slot`), inside the workspace's frame.
      const failed = page
        .locator('[data-slot="workspace-frame"]')
        .getByRole('alert')
        .filter({ hasText: codeNotOnDeviceCopy[1] })
        .first();
      await failed.waitFor({ timeout: 60_000 });
      offline = {
        tags: await readWorkerTags(page),
        words: (await failed.textContent()) ?? undefined,
        error: await page.getByRole('heading', { name: 'Something went wrong' }).count(),
        buildId: await readBuildIdOf(page),
      };
    } finally {
      await context?.setOffline(false);
    }
    expect(offline.tags).toStrictEqual({ controlled: 'true', versionWhole: 'false' });
    expect(offline.words).toContain(codeNotOnDeviceCopy[1]);
    expect(offline.error).toBe(0);
    expect(offline.buildId).toBe(String(renamed.nextBuildId));

    // Online at the next worker start, the fill stores it: the page on an app page asks, and one batch takes the chunk.
    release();
    const session = await page.context().newCDPSession(page);
    await session.send('ServiceWorker.enable');
    await session.send('ServiceWorker.stopAllWorkers');
    await session.detach();
    await page.goto(`${live.origin}/projects`, { waitUntil: 'load' });
    await waitForWhole(page, 120_000);
    expect(await readPrecachedUrls(page)).toContain(chunk);
    expect(
      live.requests.filter((request) => request.path === chunk && request.fault === undefined && !request.credentialed),
    ).toHaveLength(1);
  }, 600_000);

  /** Settings → Filesystem's "Make Tau available offline" row on the page's own origin (OW4). */
  const openOfflineRow = async (page: Page, origin: string): Promise<ReturnType<Page['getByRole']>> => {
    await page.goto(`${origin}/projects?settings=filesystem`, { waitUntil: 'load' });
    const row = page.getByRole('group', { name: offlineAvailabilityTitle, exact: true });
    // The status line shows once the row has read the request and the worker's whole record; the switch is disabled before.
    await row.getByRole('status').waitFor({ timeout: 60_000 });
    return row;
  };

  /** The row's switch, and its status line's state (`whole`, `not-whole`, or the line itself), as the person reads them. */
  const readOfflineRow = async (row: ReturnType<Page['getByRole']>): Promise<{ on: boolean; status: string }> => {
    const checked = await row
      .getByRole('switch', { name: offlineAvailabilityTitle, exact: true })
      .getAttribute('aria-checked');
    const line = (await row.getByRole('status').textContent()) ?? '';
    return {
      on: checked === 'true',
      status: line.includes(offlineAvailableCopy) ? 'whole' : line.includes(offlineNotYetCopy) ? 'not-whole' : line,
    };
  };

  /** Turn the row's switch to `on`, and wait until it reads so. */
  const setOfflineSwitch = async (page: Page, origin: string, on: boolean): Promise<void> => {
    const row = await openOfflineRow(page, origin);
    const toggle = row.getByRole('switch', { name: offlineAvailabilityTitle, exact: true });
    if ((await toggle.getAttribute('aria-checked')) !== String(on)) {
      await toggle.click();
    }
    await expect.poll(async () => toggle.getAttribute('aria-checked')).toBe(String(on));
  };

  /**
   * Worker fetches (no destination) of deploy 2's renamed files outside its boot tier, while deploy 2 is live: the diff
   * batch's, which every install's boot tier never makes.
   */
  const diffFetches = (live: DeployServer, renamed: Deploys): number => {
    const renamedTo = new Set([...renamed.renamed].flatMap(([from, to]) => (groupOf(from) === 'boot' ? [] : [to])));
    return live.requests.filter(
      (request) => request.live === 'next' && request.destination === 'empty' && renamedTo.has(request.path),
    ).length;
  };

  /* OW4, the update after opting in (offline PWA blueprint revision 6, Two phases; Triggered): under `Save-Data`, the
   * switch turned on fills deploy 1 to whole, and the switch still reads on. Deploy 2 renames chunks: its install runs
   * its diff batch (the test server counts the renamed files the worker fetched while no page asked for a batch: the
   * page waits on the publication viewer, off the fill's allowlist, and the worker reads `Save-Data` too:
   * `withSaveDataWorker`), the version reads whole again with the switch on,
   * and offline a renamed S1 chunk outside the boot tier resolves. Turned off before the next deploy, the same steps
   * fetch no renamed file, no page asks for a batch, and the new version stays not whole, as the row then reads. The
   * harness serves two deploys, so the second half runs on a fresh pair in a fresh context: deploy 3 of the blueprint's
   * words is that pair's deploy 2. Before OW4 there was no switch to turn on or off. */
  it('OW4: should keep an opted-in device whole across an update under Save-Data, and leave the next update alone once the switch is off', async () => {
    const optIn = async (page: Page, origin: string): Promise<void> => {
      await setOfflineSwitch(page, origin, true);
    };
    const scripts = [saveDataPageScript, fillLogPageScript];
    const on = await openFilled('service-worker-ow4-on', viewerChunk, {
      scripts,
      saveDataWorker: true,
      beforeFill: optIn,
    });
    expect(await readOfflineRow(await openOfflineRow(on.page, on.live.origin))).toStrictEqual({
      on: true,
      status: 'whole',
    });
    const { to: chunk } = renamedOne(on.renamed, viewerChunk);
    expect(groupOf(renamedOne(on.renamed, viewerChunk).from)).toBe('S1');
    await on.page.goto(`${on.live.origin}${publicationPage}`, { waitUntil: 'load' });
    on.live.deploy();
    await activateNextWorker(on.page);
    const onTraffic = await readFillTraffic(on.page);
    const onInstall = { diff: diffFetches(on.live, on.renamed), asked: onTraffic.asked };
    expect(onInstall.asked, 'no page asked for a batch during the update').toBe(0);
    expect(onInstall.diff, 'the installing worker ran its diff batch').toBeGreaterThan(0);
    // The version reads whole again, from the diff batch or the fill the page resumes, and the switch still reads on.
    const onRow = await openOfflineRow(on.page, on.live.origin);
    await waitForWhole(on.page, 120_000);
    await expect
      .poll(async () => onRow.getByRole('status').textContent(), { timeout: 30_000 })
      .toContain(offlineAvailableCopy);
    expect(await readOfflineRow(onRow)).toStrictEqual({ on: true, status: 'whole' });
    await goOfflineOnPrecache(on.page);
    let resolved: string;
    try {
      await on.page.goto(`${on.live.origin}/projects`, { waitUntil: 'load' });
      expect(await readBuildIdOf(on.page)).toBe(String(on.renamed.nextBuildId));
      resolved = await on.page.evaluate<string>(
        `import(${JSON.stringify(chunk)}).then(() => 'resolved', (error) => String(error))`,
      );
    } finally {
      await context?.setOffline(false);
    }
    expect(resolved).toBe('resolved');
    await context?.close();
    await server?.close();
    context = undefined;
    server = undefined;

    // Turned off before the next deploy: the same steps leave it not whole, and no batch is asked for.
    const off = await openFilled('service-worker-ow4-off', viewerChunk, {
      scripts,
      saveDataWorker: true,
      beforeFill: optIn,
    });
    await setOfflineSwitch(off.page, off.live.origin, false);
    await off.page.goto(`${off.live.origin}${publicationPage}`, { waitUntil: 'load' });
    off.live.deploy();
    await activateNextWorker(off.page);
    const offTraffic = await readFillTraffic(off.page);
    const offInstall = { diff: diffFetches(off.live, off.renamed), asked: offTraffic.asked };
    // An app page that would ask, given the request: it asks for none.
    const offRow = await openOfflineRow(off.page, off.live.origin);
    expect(await readBuildIdOf(off.page)).toBe(String(off.renamed.nextBuildId));
    await off.page.waitForTimeout(5000);
    const afterTraffic = await readFillTraffic(off.page);
    expect({
      install: offInstall,
      asked: afterTraffic.asked,
      whole: await readVersionWhole(off.page),
      row: await readOfflineRow(offRow),
    }).toStrictEqual({
      install: { diff: 0, asked: 0 },
      asked: 0,
      whole: false,
      row: { on: false, status: 'not-whole' },
    });
  }, 900_000);

  /** Counts the version-state questions the page posts while its registration has a waiting worker. */
  const versionStateWhileWaitingPageScript = `(() => {
  const log = [];
  globalThis.__tauVersionStateWhileWaiting = log;
  let registration;
  navigator.serviceWorker.ready.then((ready) => { registration = ready; });
  const post = ServiceWorker.prototype.postMessage;
  ServiceWorker.prototype.postMessage = function (message, ...rest) {
    if (registration && registration.waiting !== null && message && message.type === 'tau-version-state') {
      log.push({ at: performance.now(), to: this.state });
    }
    return post.call(this, message, ...rest);
  };
})();`;

  /* OW4, review round 1 (K1 on Settings): Settings → Filesystem's offline row reads its state every 2 s. Its bytes came
   * from a version-state question to the active worker, and K1 found that any message to it after a waiting worker's
   * `skipWaiting()` can keep the update waiting past 200 s. With the row open and no `Save-Data`, deploy 2's worker
   * takes control within `activateNextWorker`'s bound, and the row asked no version-state question while it waited. */
  it('OW4: should let an update activate while Settings → Filesystem’s offline row stays open (K1)', async () => {
    const { page, live } = await openFilled('service-worker-ow4-k1', viewerChunk, {
      scripts: [versionStateWhileWaitingPageScript],
    });
    await openOfflineRow(page, live.origin);
    await recordController(page);
    live.deploy();
    await checkForUpdate(page);
    // Deploy 2's worker installs and waits (or the update rule already let it take control); the row reads twice more
    // (`offlineAvailabilityRefresh`, 2 s), and the new worker must then control the page within the bound.
    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            const registration = await navigator.serviceWorker.getRegistration();
            const before = (globalThis as { __previousController?: unknown }).__previousController;
            return (registration?.waiting ?? null) !== null || navigator.serviceWorker.controller !== before;
          }),
        { timeout: 60_000 },
      )
      .toBe(true);
    await page.waitForTimeout(5000);
    await activateNextWorker(page, { recorded: true });
    expect(
      await page.evaluate(
        () => (globalThis as { __tauVersionStateWhileWaiting?: unknown }).__tauVersionStateWhileWaiting,
      ),
    ).toStrictEqual([]);
  }, 600_000);

  /* OW3, row F8 (H3): an update's install stopped during its diff batch, after its boot tier, is no failed install.
   * Deploy 2's install stores its boot tier, then its diff batch asks for a renamed S1 chunk the server holds; the test
   * ends the installing worker through the DevTools protocol, which fails its install (`redundant` before `installed`).
   * The fleet counter stays at 0 and no worker cache goes; the next update check installs deploy 2 again without a diff
   * batch (its "boot tier stored" record is there) and activates it into the fill window, where the fill makes it
   * whole. Before OW3 every stopped install counted as failed, and three in a row retired the worker. */
  it('F8: should count no failed install for an update stopped in its diff batch, and resume it without one', async () => {
    const { page, live, renamed } = await openFilled('service-worker-f8', viewerChunk);
    const cdp = await (context ?? expect.fail('no context')).newCDPSession(page);
    const statuses = new Map<string, string[]>();
    cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      for (const version of versions) {
        const seen = statuses.get(version.versionId) ?? [];
        if (seen.at(-1) !== version.status) {
          statuses.set(version.versionId, [...seen, version.status]);
        }
      }
    });
    await cdp.send('ServiceWorker.enable');
    const { to: held } = renamedOne(renamed, viewerChunk);
    const release = live.inject({ path: held, answer: 'hold', destination: workerOnly });
    live.deploy();
    await checkForUpdate(page);
    await expect
      .poll(() => live.requests.some((request) => request.path === held && request.fault === 'hold'), {
        timeout: 120_000,
        interval: 250,
      })
      .toBe(true);
    const installing = [...statuses].find(([, seen]) => seen.at(-1) === 'installing')?.[0];
    if (installing === undefined) {
      expect.fail('no worker is installing');
    }
    await cdp.send('ServiceWorker.stopWorker', { versionId: installing });
    await expect.poll(() => statuses.get(installing)?.at(-1), { timeout: 30_000, interval: 100 }).toBe('redundant');
    expect(statuses.get(installing)).not.toContain('installed');
    release();
    // The page's fleet rule has judged the `redundant` install by now: give its lock and its records the time.
    await page.waitForTimeout(2000);
    const afterCut = await page.evaluate(async () => ({
      counter: Number(localStorage.getItem('tau-service-worker-failed-installs') ?? 0),
      caches: await caches.keys().then((names) => names.filter((name) => name.startsWith('tau-')).toSorted()),
    }));
    expect(afterCut.counter).toBe(0);
    expect(afterCut.caches).toEqual(
      expect.arrayContaining([expect.stringMatching(/^tau-precache-/u), 'tau-versions-v3']),
    );

    // The next update check installs deploy 2 again: a retry of the same build runs no diff batch.
    const before = live.requests.filter((request) => request.path === held).length;
    await checkForUpdate(page);
    await expect.poll(async () => readWaitingInstalled(page), { timeout: 120_000, interval: 250 }).toBe(true);
    expect(live.requests.filter((request) => request.path === held).length).toBe(before);
    expect(await readPrecachedUrls(page)).not.toContain(held);
    await activateNextWorker(page);
    await waitForWhole(page, 120_000);
    expect(await readPrecachedUrls(page)).toContain(held);
  }, 600_000);

  /* OW3, row F5 (H4): a fill batch held when a kill switch worker comes writes nothing after its activation, and no
   * worker cache exists afterwards. The server holds one S1 file of the fill (the worker's request only); the kill
   * switch deploys and its retiring worker installs and waits. Chrome activates a waiting worker only once the active
   * one has no event in flight (the existing kill switch row), and the batch runs in its fill request's event, so the
   * retiring worker waits on the held batch: it cannot activate while the batch runs. Once the held fetch is answered
   * the batch ends, the retiring worker takes over, deletes every worker cache and unregisters, and nothing recreates
   * a cache. The gated write's own refusal after a deletion (`caches.has`) is the unit row's. */
  it('F5: should write nothing from a fill batch held across a kill switch worker’s activation', async () => {
    if (browser === undefined || deploys === undefined) {
      expect.fail('the builds and browser did not start');
    }
    const held = readCatalogue().find((entry) => entry.group === 'S1' && entry.url.endsWith('.js'))?.url;
    if (held === undefined) {
      expect.fail('the catalogue holds no S1 chunk');
    }
    const live = await startDeployServer(
      deploys.builds,
      { shells: deploys.shells, workers: { previous: deploys.workers.scripts.previous, next: killSwitchWorker } },
      { hold: false },
    );
    server = live;
    const release = live.inject({ path: held, answer: 'hold', destination: workerOnly });
    context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${live.origin}/projects`, { waitUntil: 'load' });
    await waitForControllingWorker(page);
    // The fill has asked for the held file: its batch waits on it.
    await expect
      .poll(() => live.requests.some((request) => request.path === held && request.fault === 'hold'), {
        timeout: 60_000,
        interval: 250,
      })
      .toBe(true);
    await context.addInitScript(killSwitchPageScript);
    live.deploy();
    await checkForUpdate(page);
    await expect.poll(async () => readWaitingInstalled(page), { timeout: 60_000, interval: 250 }).toBe(true);
    // A page load would let the retiring worker take over, but the held batch keeps the active worker's event open.
    await page.goto(`${live.origin}/projects`, { waitUntil: 'commit' });
    await page.waitForTimeout(5000);
    const whileHeld = await readWorkerState(page);
    expect(whileHeld?.registered).toBe(true);
    expect(await readWaitingInstalled(page)).toBe(true);
    release();
    // The held fetch is answered: the batch ends, and the next page load lets the retiring worker take over.
    await page.goto(`${live.origin}/projects`, { waitUntil: 'commit' });
    await expect
      .poll(async () => readWorkerState(page), { timeout: 60_000, interval: 250 })
      .toStrictEqual({ registered: false, caches: [] });
    await page.waitForTimeout(5000);
    expect(await readWorkerState(page)).toStrictEqual({ registered: false, caches: [] });
  }, 300_000);

  /* OW3, row F5 (H4): safe mode during an update's diff batch reaches the installing worker. Deploy 1 is whole; deploy
   * 2's install stores its boot tier and its diff batch waits on a held renamed chunk; the page enters safe mode
   * (`?safe=1`), which stops the cache writes of every installing and waiting worker as well as the controller's,
   * unregisters and deletes the worker caches. The stop ends the diff batch at once, its held fetch aborted: the
   * unregistration waits on the running install (one job at a time per scope), so a batch that kept running would keep
   * every cache until its 150 s bound. No worker cache exists, the state cache included, and the held fetch's answer
   * recreates none. */
  it('F5: should reach the installing worker with safe mode during an update’s diff batch, leaving no worker cache', async () => {
    const { page, live, renamed } = await openFilled('service-worker-f5-safe', viewerChunk);
    const { to: held } = renamedOne(renamed, viewerChunk);
    const release = live.inject({ path: held, answer: 'hold', destination: workerOnly });
    live.deploy();
    await checkForUpdate(page);
    await expect
      .poll(() => live.requests.some((request) => request.path === held && request.fault === 'hold'), {
        timeout: 120_000,
        interval: 250,
      })
      .toBe(true);
    await page.goto(`${live.origin}/projects?safe=1`, { waitUntil: 'load' });
    await expect
      .poll(async () => readWorkerState(page), { timeout: 60_000, interval: 250 })
      .toStrictEqual({ registered: false, caches: [] });
    release();
    await page.waitForTimeout(5000);
    expect(await readWorkerState(page)).toStrictEqual({ registered: false, caches: [] });
  }, 600_000);

  /**
   * A browser still holding the retired `/usage` worker, on a deploy from before PL7: `/offline-shell-worker.js` is
   * that worker and there is no `/service-worker.js`. Registered from the page as ui@0.3.0 did, it controls the next
   * load.
   */
  const openWithLegacyWorker = async (
    next: Readonly<{ worker: string; retiredWorker: string }>,
  ): Promise<{ readonly page: Page; readonly live: DeployServer }> => {
    const opened = await open('/projects', {
      workers: { previous: '', next: next.worker },
      retiredWorkers: { previous: legacyWorker, next: next.retiredWorker },
    });
    await opened.page.evaluate(async () => {
      await navigator.serviceWorker.register('/offline-shell-worker.js');
      await navigator.serviceWorker.ready;
    });
    await opened.page.goto(`${opened.live.origin}/projects`, { waitUntil: 'networkidle' });
    await opened.page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
      timeout: 30_000,
      polling: 250,
    });
    expect(await readRegistration(opened.page)).toStrictEqual({
      script: '/offline-shell-worker.js',
      caches: [legacyCache],
    });
    return opened;
  };

  /** Page loads after the deploy, as a visitor's next opens would, until the registration satisfies `settled`. */
  type Registration = NonNullable<Awaited<ReturnType<typeof readRegistration>>>;
  const reloadUntil = async (
    page: Page,
    live: DeployServer,
    settled: (state: Registration) => boolean,
  ): Promise<Registration | undefined> => {
    const read = async (): Promise<Registration | undefined> => {
      const state = await readRegistration(page);
      if (state !== undefined && settled(state)) {
        return state;
      }
      await page.goto(`${live.origin}/projects`, { waitUntil: 'commit' }).catch(() => undefined);
      await page.waitForTimeout(2000);
      return undefined;
    };
    let last: Registration | undefined;
    await expect
      .poll(
        async () => {
          last = await read();
          return last !== undefined;
        },
        { timeout: 120_000, interval: 1000 },
      )
      .toBe(true);
    return last;
  };

  /*
   * Offline PWA blueprint revision 6, OW3, the slow-link row (report-only, outside the red gate; Exit). Every byte of
   * the browser's traffic, the worker's own fetches included, crosses the link emulator (`support/link-emulator.ts`) on
   * one profile (`TAU_E2E_SLOW_LINK_PROFILE`, slow cellular by default). Each device state is reached on loopback
   * (installed, a project created, filled to whole where the case needs it), then the link drops to the profile.
   *
   * On every profile, `runs` fresh devices each install on the profile (the boot tier's install time), are filled to
   * whole on loopback, open a project on the profile (the baseline of case (c)), and open it again with deploy 2 live,
   * whose install and diff batch the open's own update check starts (case (c)); each records the diff batch's time,
   * files and bytes, and how long the update stays pending before the page's update rule activates it (the
   * network-document gap). On slow cellular one device that is never whole also opens the project, `runs` times each,
   * with the fill paused (the baseline), beside a fill batch in flight (case (a)), with the fill paused again (case
   * (b)'s own baseline, since the batches store files the open reads), and with a second tab idle on `/projects` asking
   * for batches (case (b)); before each open the first-use and HTTP caches are emptied and the workers restarted.
   * Canvas times run from navigation start to the viewer's canvas being visible.
   *
   * The decision rule (`judgeCase`) is applied and recorded; the row lowers no bound itself: a failing case means the
   * bounds are lowered in the worker and the row run again, as the blueprint states. The record is JSON at
   * `TAU_E2E_SLOW_LINK_RECORD`, by default `apps/ui-e2e/out/slow-link/<profile>.json`. It runs only when
   * `TAU_E2E_SLOW_LINK=true` (about an hour on slow cellular): it measures a link, so it gates nothing.
   */
  it.runIf(process.env['TAU_E2E_SLOW_LINK'] === 'true')(
    'should record a project open’s canvas time beside a fill batch, a second tab and an update over a slow link (slow-link row)',
    async () => {
      if (browser === undefined) {
        expect.fail('the browser did not start');
      }
      const launched = browser;
      const profileName = (process.env['TAU_E2E_SLOW_LINK_PROFILE'] ?? 'slow-cellular') as LinkProfileName;
      const profile = linkProfiles[profileName];
      const runs = Number(process.env['TAU_E2E_SLOW_LINK_RUNS'] ?? '5');
      const recordPath =
        process.env['TAU_E2E_SLOW_LINK_RECORD'] ?? join(import.meta.dirname, `../out/slow-link/${profileName}.json`);
      // A chunk most of the client imports: deploy 2 renames it and every hashed file that names it, as a real
      // deploy's renamed code spreads (the blueprint's diff: 189 to 423 files).
      const renamePattern = new RegExp(
        process.env['TAU_E2E_SLOW_LINK_RENAME'] ?? String.raw`^/assets/environment-[\w-]{8}\.js$`,
        'u',
      );
      const renamed = await prepareDeploys('service-worker-slow-link', { rename: renamePattern });
      cleanups.push(async () => renamed.remove());
      const renamedTo = new Set(renamed.renamed.values());
      const nextBytes = (path: string): number => {
        try {
          return statSync(join(renamed.clientRoots.next, path.split('?')[0] ?? path)).size;
        } catch {
          return 0;
        }
      };
      const record: Record<string, unknown> = {
        profile,
        runs,
        startedAt: new Date().toISOString(),
        renamePattern: renamePattern.source,
        renamedFiles: renamed.renamed.size,
        renamedBytes: [...renamedTo].reduce((sum, path) => sum + nextBytes(path), 0),
        bounds: startingBounds,
      };
      const save = (): void => {
        mkdirSync(dirname(recordPath), { recursive: true });
        writeFileSync(recordPath, `${JSON.stringify(record, undefined, 2)}\n`);
      };

      /** One device: a server, the link in front of it, and a context whose origin is the link's. */
      type Device = Readonly<{
        live: DeployServer;
        link: LinkEmulator;
        origin: string;
        context: BrowserContext;
        page: Page;
        timeline: VersionTimeline;
      }>;
      const devices = new Set<Device>();
      const stopDevice = async (device: Device): Promise<void> => {
        devices.delete(device);
        await device.context.close();
        await device.link.close();
        await device.live.close();
      };
      cleanups.push(async () => {
        await Promise.all([...devices].map(async (device) => stopDevice(device)));
      });
      const pauseFill = async (page: Page, paused: boolean): Promise<void> => {
        await page.evaluate(
          ([key, value]) => {
            localStorage.setItem(key, value);
          },
          [fillPausedKey, paused ? '1' : '0'] as const,
        );
      };
      /** A device whose page is on `/projects`, its worker installed on `installOn`, the fill paused. */
      const startDevice = async (installOn: LinkProfile): Promise<Device> => {
        const live = await startDeployServer(
          renamed.builds,
          { shells: renamed.shells, workers: renamed.workers.scripts, clientRoots: renamed.clientRoots },
          { hold: false, retain: true },
        );
        const link = await startLinkEmulator(Number(new URL(live.origin).port), installOn);
        const origin = `http://127.0.0.1:${String(link.port)}`;
        const deviceContext = await launched.newContext();
        await deviceContext.addInitScript(() => {
          Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
        });
        await deviceContext.addInitScript(fillPausePageScript);
        await deviceContext.addInitScript(fillLogPageScript);
        await deviceContext.addCookies([{ name: 'tau-entry', value: 'app', url: origin }]);
        const page = await deviceContext.newPage();
        const timeline: VersionTimeline = new Map();
        const cdp = await deviceContext.newCDPSession(page);
        cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
          for (const version of versions) {
            noteVersionStatus(timeline, { versionId: version.versionId, status: version.status, at: Date.now() });
          }
        });
        await cdp.send('ServiceWorker.enable');
        const device = { live, link, origin, context: deviceContext, page, timeline };
        devices.add(device);
        // A first document of the origin pauses the fill before any page of the app can ask.
        await page.goto(`${origin}/robots.txt`, { waitUntil: 'commit' });
        await pauseFill(page, true);
        await page.goto(`${origin}/projects`, { waitUntil: 'load', timeout: 600_000 });
        await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated', undefined, {
          timeout: 600_000,
          polling: 250,
        });
        return device;
      };
      /**
       * Empty the first-use cache and the HTTP cache, so an open fetches what the worker does not hold over the link,
       * beside whatever the worker fetches, instead of reading the copies an earlier open left. A worker that sees the
       * first-use cache gone stops writing for the rest of its start (F5), so `restart` stops every worker: the next
       * event starts it afresh. Never during a batch, which the stop would end.
       */
      const emptyCaches = async (page: Page, restart: boolean): Promise<void> => {
        await page.evaluate(async () => caches.delete('tau-assets-v3'));
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Network.clearBrowserCache');
        if (restart) {
          await cdp.send('ServiceWorker.enable');
          await cdp.send('ServiceWorker.stopAllWorkers');
        }
        await cdp.detach();
      };
      /** Milliseconds from navigation start until the project's canvas is visible; `undefined` if not within 10 min. */
      const openProject = async (page: Page, url: string): Promise<number | undefined> => {
        await page.goto(url, { waitUntil: 'commit', timeout: 600_000 });
        try {
          const handle = await page.waitForFunction(
            (selector) => {
              const box = document.querySelector(selector)?.getBoundingClientRect();
              return box !== undefined && box.width > 0 && box.height > 0 ? performance.now() : false;
            },
            projectCanvas,
            { timeout: 600_000, polling: 100 },
          );
          return Math.round(Number(await handle.jsonValue()));
        } catch {
          return undefined;
        }
      };
      const sleep = async (milliseconds: number): Promise<void> =>
        new Promise((resolve) => {
          setTimeout(resolve, milliseconds);
        });
      /** Until the link has carried nothing for 3 s: no batch fetch still running (a batch ends by 150 s). */
      const waitForQuietLink = async (link: LinkEmulator): Promise<void> => {
        let last = link.counters().down;
        let since = Date.now();
        const deadline = Date.now() + 300_000;
        while (Date.now() - since < 3000 && Date.now() < deadline) {
          // oxlint-disable-next-line no-await-in-loop -- one reading every 250 ms.
          await sleep(250);
          const now = link.counters().down;
          if (now !== last) {
            last = now;
            since = Date.now();
          }
        }
      };
      const isWorkerRequest = (request: DeployServer['requests'][number]): boolean =>
        !request.credentialed && request.destination === 'empty';
      /** Until the worker has asked the server for a file since request `from`: a fill batch is in flight. */
      const waitForBatch = async (live: DeployServer, from: number): Promise<boolean> => {
        const deadline = Date.now() + 120_000;
        while (!live.requests.slice(from).some((request) => isWorkerRequest(request))) {
          if (Date.now() > deadline) {
            return false;
          }
          // oxlint-disable-next-line no-await-in-loop -- one reading every 250 ms.
          await sleep(250);
        }
        return true;
      };
      const createProject = async (device: Device, name: string): Promise<string> => {
        await device.page.goto(`${device.origin}/projects/new`, { waitUntil: 'load' });
        await device.page.locator('input#project-name').fill(name);
        await device.page.getByRole('button', { name: /Create Project/u }).click();
        await device.page.waitForURL(/\/w\/[^/]+\/[^/?]+$/u, { timeout: 120_000 });
        await device.page.locator(projectCanvas).first().waitFor({ timeout: 120_000 });
        return device.page.url();
      };
      /** A worker version's time between two statuses, `undefined` if it reached either never. */
      const between = (
        timeline: VersionTimeline,
        id: string | undefined,
        [from, to]: readonly [string, string],
      ): number | undefined => {
        const start = id === undefined ? undefined : reachedAt(timeline, id, from);
        const end = id === undefined ? undefined : reachedAt(timeline, id, to);
        return start === undefined || end === undefined ? undefined : end - start;
      };

      /** One run of the update's measurements and case (c), on a fresh device. */
      const measureUpdate = async (run: number): Promise<Readonly<Record<string, number | undefined>>> => {
        const device = await startDevice(profile);
        const { page, live, link, timeline } = device;
        const bootTierInstall = between(timeline, [...timeline.keys()][0], ['installing', 'installed']);
        link.setProfile(linkProfiles.loopback);
        await pauseFill(page, false);
        const projectUrl = await createProject(device, `Slow link ${String(run)}`);
        await page.goto(`${device.origin}/projects`, { waitUntil: 'load' });
        await waitForWhole(page);
        await pauseFill(page, true);
        link.setProfile(profile);
        await page.goto(`${device.origin}/projects`, { waitUntil: 'load', timeout: 600_000 });
        await emptyCaches(page, false);
        const canvasBaseline = await openProject(page, projectUrl);
        await page.goto(`${device.origin}/projects`, { waitUntil: 'load', timeout: 600_000 });
        await waitForQuietLink(link);
        const before = new Set(timeline.keys());
        const fromRequest = live.requests.length;
        link.resetCounters();
        live.deploy();
        const deployedAt = Date.now();
        await emptyCaches(page, false);
        const canvasWithUpdate = await openProject(page, projectUrl);
        // The update's own course: installed, then activated by the page's update rule once it hears the new build.
        const newVersion = (): string | undefined => [...timeline.keys()].find((id) => !before.has(id));
        const deadline = Date.now() + 600_000;
        while (Date.now() < deadline && between(timeline, newVersion(), ['installing', 'activated']) === undefined) {
          // oxlint-disable-next-line no-await-in-loop -- one reading a second.
          await sleep(1000);
        }
        const next = newVersion();
        const workerRequests = live.requests
          .slice(fromRequest)
          .filter((request) => isWorkerRequest(request) && request.live === 'next');
        const diff = workerRequests.filter((request) => renamedTo.has(request.path.split('?')[0] ?? ''));
        const installing = next === undefined ? undefined : reachedAt(timeline, next, 'installing');
        const measured = {
          run,
          bootTierInstall,
          canvasBaseline,
          canvasWithUpdate,
          installStartAfterDeploy: installing === undefined ? undefined : installing - deployedAt,
          updateInstall: between(timeline, next, ['installing', 'installed']),
          updatePending: between(timeline, next, ['installing', 'activated']),
          workerFiles: workerRequests.length,
          diffFiles: diff.length,
          diffBytes: diff.reduce((sum, request) => sum + nextBytes(request.path), 0),
          linkDownBytes: link.counters().down,
        };
        await stopDevice(device);
        return measured;
      };

      /** One run of cases (a) and (b) and their baseline, on the device that is never whole. */
      const measureOpens = async (
        device: Device,
        projectUrl: string,
        run: number,
      ): Promise<Readonly<Record<string, number | boolean | string | undefined>>> => {
        const { page, live, link } = device;
        await page.goto(`${device.origin}/projects`, { waitUntil: 'load', timeout: 600_000 });
        await pauseFill(page, true);
        await waitForQuietLink(link);
        await emptyCaches(page, true);
        const baseline = await openProject(page, projectUrl);

        await page.goto(`${device.origin}/projects`, { waitUntil: 'load', timeout: 600_000 });
        await waitForQuietLink(link);
        await emptyCaches(page, true);
        await pauseFill(page, false);
        const batchFrom = live.requests.length;
        await page.reload({ waitUntil: 'load', timeout: 600_000 });
        const batchStarted = await waitForBatch(live, batchFrom);
        const batchLog = batchStarted ? undefined : await readFillLog(page);
        const batch = await openProject(page, projectUrl);

        // The batches store files the open reads, so the second tab's case has a baseline of its own, just before it.
        await page.goto(`${device.origin}/projects`, { waitUntil: 'load', timeout: 600_000 });
        await pauseFill(page, true);
        await waitForQuietLink(link);
        await emptyCaches(page, true);
        const secondBaseline = await openProject(page, projectUrl);

        await page.goto(`${device.origin}/projects`, { waitUntil: 'load', timeout: 600_000 });
        await waitForQuietLink(link);
        await emptyCaches(page, true);
        await pauseFill(page, false);
        const second = await device.context.newPage();
        const secondFrom = live.requests.length;
        await second.goto(`${device.origin}/projects`, { waitUntil: 'load', timeout: 600_000 });
        const secondStarted = await waitForBatch(live, secondFrom);
        const secondLog = secondStarted ? undefined : await readFillLog(second);
        const secondTab = await openProject(page, projectUrl);
        await second.close();
        await pauseFill(page, true);
        return {
          run,
          baseline,
          batch,
          batchStarted,
          secondBaseline,
          secondTab,
          secondStarted,
          linkDownBytes: link.counters().down,
          ...(batchLog === undefined ? {} : { batchLog: JSON.stringify(batchLog) }),
          ...(secondLog === undefined ? {} : { secondLog: JSON.stringify(secondLog) }),
        };
      };

      // `TAU_E2E_SLOW_LINK_PART` runs one half alone: `updates` or `opens` (both by default).
      const part = process.env['TAU_E2E_SLOW_LINK_PART'] ?? 'both';
      const updates: Array<Readonly<Record<string, number | undefined>>> = [];
      for (let run = 1; run <= (part === 'opens' ? 0 : runs); run += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one device per run, each on its own server and link.
        updates.push(await measureUpdate(run));
        record['updates'] = updates;
        save();
      }
      const samples = (rows: ReadonlyArray<Readonly<Record<string, unknown>>>, key: string): number[] =>
        rows.map((row) => row[key]).filter((value): value is number => typeof value === 'number');
      const summary = (key: string): Readonly<{ median: number | undefined; samples: number[] }> => ({
        median: median(samples(updates, key)),
        samples: samples(updates, key),
      });
      record['summary'] = Object.fromEntries(
        [
          'bootTierInstall',
          'updateInstall',
          'updatePending',
          'diffFiles',
          'diffBytes',
          'canvasBaseline',
          'canvasWithUpdate',
        ].map((key) => [key, summary(key)]),
      );
      save();

      const verdicts = [
        judgeCase(
          'an update during the open',
          samples(updates, 'canvasWithUpdate'),
          samples(updates, 'canvasBaseline'),
        ),
      ];
      if (profileName === 'slow-cellular' && part !== 'updates') {
        const device = await startDevice(linkProfiles.loopback);
        const projectUrl = await createProject(device, 'Slow link open');
        device.link.setProfile(profile);
        const opens: Array<Readonly<Record<string, number | boolean | string | undefined>>> = [];
        for (let run = 1; run <= runs; run += 1) {
          // oxlint-disable-next-line no-await-in-loop -- the cases in turn, on one device.
          opens.push(await measureOpens(device, projectUrl, run));
          record['opens'] = opens;
          save();
        }
        await stopDevice(device);
        verdicts.unshift(
          judgeCase('a batch in flight', samples(opens, 'batch'), samples(opens, 'baseline')),
          judgeCase('a second tab idle on /projects', samples(opens, 'secondTab'), samples(opens, 'secondBaseline')),
        );
        const failed = verdicts.some((verdict) => !verdict.passes);
        record['verdicts'] = verdicts;
        record['decision'] = failed
          ? { keep: false, next: lowerBounds(startingBounds) }
          : { keep: true, bounds: startingBounds };
      } else {
        record['verdicts'] = verdicts;
        record['decision'] = 'not applied: the decision rule reads slow cellular';
      }
      record['finishedAt'] = new Date().toISOString();
      save();
      // Report-only: the record is the row's outcome; it asserts only that it measured something.
      expect(record['updates'] ?? record['opens'], 'the row measured something').toBeDefined();
    },
    14_400_000,
  );

  it('should replace the retired /usage worker with the web app’s and delete its caches', async () => {
    const { page, live } = await openWithLegacyWorker({
      worker: deploys?.workers.scripts.next ?? '',
      retiredWorker: killSwitchWorker,
    });

    live.deploy();

    // The page registers the web app's worker, which waits behind the retired one; the page activates it at once, and
    // its activation deletes the retired worker's caches. (The retired worker's URL now carries the retiring worker,
    // but once the page registers the new script the browser no longer checks the old one.)
    const state = await reloadUntil(
      page,
      live,
      (current) =>
        current.script === '/service-worker.js' &&
        current.caches.some((name) => name.startsWith('tau-precache-')) &&
        !current.caches.some((name) => name.startsWith('tau-offline-shell-')),
    );
    expect(state?.script).toBe('/service-worker.js');
    expect(state?.caches.filter((name) => name.startsWith('tau-offline-shell-'))).toStrictEqual([]);
    expect(state?.caches).toEqual(expect.arrayContaining([expect.stringMatching(/^tau-precache-/u)]));
  }, 240_000);

  it('should leave no registration from the retired /usage worker under the kill switch', async () => {
    const { page, live } = await openWithLegacyWorker({ worker: killSwitchWorker, retiredWorker: killSwitchWorker });

    // From here the live deploy is a kill switch build: its pages register nothing.
    await context?.addInitScript(killSwitchPageScript);
    live.deploy();

    const state = await reloadUntil(
      page,
      live,
      (current) => current.script === undefined && current.caches.length === 0,
    );
    expect(state).toStrictEqual({ script: undefined, caches: [] });
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()) === undefined)).toBe(true);
  }, 240_000);

  /* OW7, FL4 across an update (offline PWA blueprint OW7; Settled versions, Update's diff batch): an S3 example model
   * that both deploys share is refused to the worker's own fetch only, so deploy 1 settles without it. Deploy 2 renames
   * the chat viewer's chunk: its install runs the diff batch because the active version is settled, storing the renamed
   * chunk before it activates while the page waits on the publication viewer (off the fill's allowlist, so no batch
   * runs). Back on an app page, deploy 2's fill settles again within two batches: one strike, then `blocked`. Before
   * OW7 deploy 1 never ended, and no update on that device ran a diff batch. */
  it('FL4: should run the next update’s diff batch on a settled device and settle it again within two batches', async () => {
    if (browser === undefined) {
      expect.fail('the browser did not start');
    }
    const renamed = await prepareDeploys('service-worker-fl4-deploy', { rename: viewerChunk });
    cleanups.push(async () => renamed.remove());
    const live = await startDeployServer(
      renamed.builds,
      { shells: renamed.shells, workers: renamed.workers.scripts, clientRoots: renamed.clientRoots },
      { hold: false, retain: true },
    );
    server = live;
    const blocked = readCatalogue().find((entry) => entry.group === 'S3' && !renamed.renamed.has(entry.url))?.url;
    if (blocked === undefined) {
      expect.fail('the catalogue holds no S3 file both deploys share');
    }
    live.inject({ path: blocked, answer: 'reset', destination: workerOnly });
    context = await browser.newContext();
    await context.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
    });
    await context.addInitScript(fillLogPageScript);
    await context.addCookies([{ name: 'tau-entry', value: 'app', url: live.origin }]);
    const page = await context.newPage();
    const lastAnswer = async (): Promise<string | undefined> => {
      const { answers } = await readFillTraffic(page);
      return answers.at(-1);
    };
    await page.goto(`${live.origin}/projects`, { waitUntil: 'load' });
    await waitForControllingWorker(page);
    await expect.poll(lastAnswer, { timeout: 300_000, interval: 500 }).toBe('settled');

    await page.goto(`${live.origin}${publicationPage}`, { waitUntil: 'load' });
    live.deploy();
    await activateNextWorker(page);
    const { to: chunk } = renamedOne(renamed, viewerChunk);
    const installTraffic = await readFillTraffic(page);
    const installStored = await readPrecachedUrls(page);
    const afterInstall = { asked: installTraffic.asked, diffStored: installStored.includes(chunk) };
    expect(afterInstall).toStrictEqual({ asked: 0, diffStored: true });

    await page.goto(`${live.origin}/projects`, { waitUntil: 'load' });
    await expect.poll(lastAnswer, { timeout: 120_000, interval: 500 }).toBe('settled');
    const { answers } = await readFillTraffic(page);
    const settledStored = await readPrecachedUrls(page);
    expect({
      build: await readBuildIdOf(page),
      withinTwoBatches: answers.length <= 2,
      blockedStored: settledStored.includes(blocked),
    }).toStrictEqual({ build: String(renamed.nextBuildId), withinTwoBatches: true, blockedStored: false });
  }, 900_000);

  /** Replicad's wasm, either build (`replicad_single`, `replicad_multi`). */
  const replicadWasm = /^\/assets\/replicad_(?:single|multi)-[\w-]{8}\.wasm$/u;

  /**
   * KA-ON row 4 (offline PWA blueprint; PK8's control), for a deploy 2 that renames the files `rename` names: a kernel
   * used once online on deploy 1 is stored by first use in the pack store (`tau-kernel-blobs-v1`, keyed by digest); deploy
   * 2 activates and the project opens offline, with no online run on deploy 2 in between. `goOfflineOnPrecache` drops
   * `tau-assets-v3` and the HTTP cache, and no cache holds the wasm by its URL, so every offline answer for it, a 200 from
   * the worker under deploy 2's URL, came from the blob deploy 1's first use stored.
   *
   * @returns Deploy 1's wasm path and deploy 2's path for it.
   */
  const renderKernelOfflineAfterDeploy = async (
    name: string,
    rename: RegExp,
  ): Promise<Record<'path' | 'next', string>> => {
    const { page, live, renamed } = await openFilled(name, rename, { persistent: true });
    const answers: Array<{ path: string; fromServiceWorker: boolean; status: number }> = [];
    page.on('response', (response) => {
      const path = new URL(response.url()).pathname;
      if (replicadWasm.test(path) && response.request().serviceWorker() === null) {
        answers.push({ path, fromServiceWorker: response.fromServiceWorker(), status: response.status() });
      }
    });
    const waitForModel = async (): Promise<void> => {
      await page.locator('[data-project-workspace]').waitFor({ timeout: 60_000 });
      const sectionView = page
        .getByRole('group', { name: 'Viewer controls' })
        .first()
        .getByRole('button', { name: 'Section view', exact: true });
      await expect.poll(async () => sectionView.getAttribute('aria-disabled'), { timeout: 120_000 }).toBe('false');
    };
    await page.goto(`${live.origin}/s/builtin~replicad.hollow-box`, { waitUntil: 'load' });
    await page.getByRole('button', { name: 'Remix', exact: true }).click({ timeout: 60_000 });
    await page.waitForURL(/\/w\/[^/]+\/[^/?]+$/u, { timeout: 60_000 });
    await waitForModel();
    const projectUrl = page.url();
    const packs = JSON.parse(await readFile(join(buildRoot, 'service-worker-packs.json'), 'utf8')) as Array<
      readonly [string, string, number, string]
    >;
    const tuple = packs.find(([url]) => answers.some((answer) => answer.path === url && answer.status === 200));
    if (tuple === undefined) {
      expect.fail('the kernel loaded no listed replicad wasm');
    }
    const [path, integrity] = tuple;
    const next = renamed.renamed.get(path) ?? path;
    const blob = `/__tau/blobs/sha384/${Buffer.from(integrity.slice('sha384-'.length), 'base64').toString('hex')}`;
    const held = async (): Promise<Record<'blob' | 'byUrl', boolean>> =>
      page.evaluate(
        async ([key, url]) => ({
          blob:
            (await caches.match(new URL(key, location.origin).href, { cacheName: 'tau-kernel-blobs-v1' })) !==
            undefined,
          byUrl: (await caches.match(new URL(url, location.origin).href)) !== undefined,
        }),
        [blob, next] as const,
      );
    await expect
      .poll(async () => held().then(({ blob: stored }) => stored), { timeout: 60_000, interval: 1000 })
      .toBe(true);

    live.deploy();
    await activateNextWorker(page);
    answers.length = 0;
    await goOfflineOnPrecache(page);
    try {
      await page.goto(projectUrl, { waitUntil: 'load' });
      await waitForModel();
    } finally {
      await context?.setOffline(false);
    }
    expect(answers.length, 'the kernel wasm was not asked for offline').toBeGreaterThan(0);
    expect(answers).toStrictEqual(answers.map(() => ({ path: next, fromServiceWorker: true, status: 200 })));
    expect(await held()).toStrictEqual({ blob: true, byUrl: false });
    return { path, next };
  };

  it('KA-ON row 4: should render a kernel offline from the pack store after a deploy that leaves its wasm unchanged', async () => {
    const { path, next } = await renderKernelOfflineAfterDeploy('service-worker-ka-on-4', viewerChunk);
    expect(next).toBe(path);
  }, 900_000);

  /*
   * KA-ON row 4, the rename: the harness renames the wasm, and every file that names it, without changing its bytes, so
   * deploy 2's worker lists the new URL with the same digest and answers it from the same blob. A rename that changes
   * the bytes is a staging check (PK8), not a row.
   */
  it('KA-ON row 4: should render a kernel offline from the same blob after a deploy that renames its wasm with the same bytes', async () => {
    const { path, next } = await renderKernelOfflineAfterDeploy('service-worker-ka-on-4-renamed', replicadWasm);
    expect(next, 'deploy 2 did not rename the wasm the kernel loaded').not.toBe(path);
  }, 900_000);
});
