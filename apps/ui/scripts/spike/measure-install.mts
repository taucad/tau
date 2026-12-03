/**
 * SPIKE (offline-first course review R3). Not for merge.
 *
 * Desktop Chromium measurements of the whole-catalogue install through Tau's real worker. Each run: a fresh persistent
 * profile (cold HTTP cache, a real quota), the e2e harness's launch and context (Playwright's Chromium, Do Not Track,
 * `tau-entry=app`), the spike worker variant by cookie, the server over HTTP/2 + TLS with CDN-like brotli, and every
 * byte through the link emulator at the run's profile. The page opens Home; the app registers the worker after load and
 * idle as it does in production; the run ends at `activated` or `redundant`.
 *
 * Playwright attaches DevTools to service workers, and Chromium does not enforce a service worker's event time limits
 * while DevTools is attached, so these runs measure durations, not what the limit does: `--no-devtools` runs Chromium as
 * a plain process on the phone page's auto mode, which reports to the server, for that.
 *
 * Usage (from the Tau root): node apps/ui/scripts/spike/measure-install.mts --runs <name,...> --out <dir>
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
import { profiles, startLinkEmulator } from './link-emulator.mts';
import type { LinkProfile } from './link-emulator.mts';
import { startSpikeServer } from './serve-spike.mts';

const require = createRequire(join(import.meta.dirname, '../../../../package.json'));
const { chromium } = require('playwright') as typeof import('playwright');
type BrowserContext = import('playwright').BrowserContext;
type Page = import('playwright').Page;

const argument = (name: string): string | undefined => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};
const tlsDirectory = resolve(argument('--tls') ?? '');
const out = resolve(argument('--out') ?? 'spike-runs');
mkdirSync(out, { recursive: true });
const spki = readFileSync(join(tlsDirectory, 'spki.txt'), 'utf8').trim();
const buildDirectory = resolve(import.meta.dirname, '../../build');
const reportDirectory = join(out, 'reports');

type RunSpec = Readonly<{
  id: string;
  profile: string;
  variant: string;
  offlineChecks?: boolean;
  /** `fallback`: drive the fill after activation; with `interrupt`, cut the link during the second batch. */
  interrupt?: boolean;
  /** Without DevTools: Chromium as a plain process on the phone page's auto mode. */
  noDevtools?: boolean;
  retries?: number;
  capMs?: number;
}>;

const matrix: RunSpec[] = [
  ...['whole-c0', 'whole-c4', 'whole-c6', 'whole-c8', 'whole-c16'].map((variant) => ({
    id: `loopback-${variant}`,
    profile: 'loopback',
    variant,
    offlineChecks: variant === 'whole-c6',
  })),
  ...['fast-4g', 'slow-cellular', 'fast-3g'].flatMap((profile) =>
    ['whole-c4', 'whole-c6', 'whole-c8', 'whole-c16', 'whole-c0'].map((variant) => ({
      id: `${profile}-${variant}`,
      profile,
      variant,
      offlineChecks: variant === 'whole-c6' && profile === 'slow-cellular',
    })),
  ),
  { id: 'loopback-fallback-c6', profile: 'loopback', variant: 'fallback-c6', offlineChecks: true },
  { id: 'slow-cellular-fallback-c6', profile: 'slow-cellular', variant: 'fallback-c6', interrupt: true },
  { id: 'fast-3g-fallback-c6', profile: 'fast-3g', variant: 'fallback-c6' },
  { id: 'nodevtools-loopback-whole-c6', profile: 'loopback', variant: 'whole-c6', noDevtools: true },
  { id: 'nodevtools-fast-3g-whole-c6', profile: 'fast-3g', variant: 'whole-c6', noDevtools: true, retries: 4 },
  { id: 'nodevtools-3g-whole-c6', profile: '3g', variant: 'whole-c6', noDevtools: true, retries: 4, capMs: 40 * 60_000 },
  { id: 'nodevtools-3g-fallback-c6', profile: '3g', variant: 'fallback-c6', noDevtools: true, capMs: 40 * 60_000 },
  { id: 'devtools-3g-whole-c6', profile: '3g', variant: 'whole-c6', capMs: 30 * 60_000 },
];

const selected = (argument('--runs') ?? '').split(',').filter(Boolean);
const runs = matrix.filter((run) => selected.length === 0 || selected.some((name) => run.id === name || run.id.startsWith(name)));

const server = await startSpikeServer({
  buildDirectory,
  tls: { cert: join(tlsDirectory, 'cert.pem'), key: join(tlsDirectory, 'key.pem') },
  reportDirectory,
  prewarm: (JSON.parse(readFileSync(join(buildDirectory, 'spike-whole-catalogue.json'), 'utf8')) as { ordered: string[] }).ordered,
});
const link = await startLinkEmulator(server.port, profiles.loopback as LinkProfile);
const origin = `https://127.0.0.1:${String(link.port)}`;
const launchArgs = [`--ignore-certificate-errors-spki-list=${spki}`];
const chromiumVersion = await (async () => {
  const browser = await chromium.launch({ executablePath: process.env['TAU_E2E_CHROMIUM_EXECUTABLE'] });
  const version = browser.version();
  await browser.close();
  return version;
})();
console.log(`origin ${origin}, Chromium ${chromiumVersion}, ${String(runs.length)} runs`);

const workerMessage = async (page: Page, message: unknown, timeout = 600_000): Promise<Record<string, unknown>> =>
  page.evaluate(
    async ({ message, timeout }) => {
      const registration = await navigator.serviceWorker.getRegistration('/');
      const worker = registration?.active;
      if (!worker) {
        return { error: 'no active worker' };
      }
      return new Promise<Record<string, unknown>>((resolveAnswer) => {
        const channel = new MessageChannel();
        const timer = setTimeout(() => resolveAnswer({ timedOut: true }), timeout);
        channel.port1.onmessage = (event) => {
          clearTimeout(timer);
          resolveAnswer(event.data as Record<string, unknown>);
        };
        worker.postMessage(message, [channel.port2]);
      });
    },
    { message, timeout },
  );

const storage = async (page: Page): Promise<Record<string, unknown>> =>
  page.evaluate(async () => {
    const estimate = await navigator.storage.estimate();
    const names = await caches.keys();
    const counts: Record<string, number> = {};
    for (const name of names) {
      counts[name] = (await (await caches.open(name)).keys()).length;
    }
    return {
      usage: estimate.usage,
      quota: estimate.quota,
      caches: (estimate as { usageDetails?: { caches?: number } }).usageDetails?.caches,
      persisted: await navigator.storage.persisted(),
      cacheEntries: counts,
      failedInstalls: localStorage.getItem('tau-service-worker-failed-installs'),
    };
  });

const moduleError =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/iu;
const failureText = /Something went wrong|did not finish loading|Checking for a newer version|could not be loaded/iu;

const openContext = async (): Promise<{ context: BrowserContext; profileDirectory: string }> => {
  const profileDirectory = mkdtempSync(join(tmpdir(), 'tau-spike-profile-'));
  const context = await chromium.launchPersistentContext(profileDirectory, {
    executablePath: process.env['TAU_E2E_CHROMIUM_EXECUTABLE'],
    headless: true,
    args: launchArgs,
    viewport: { width: 1280, height: 800 },
  });
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
  });
  return { context, profileDirectory };
};

type Event = Record<string, unknown> & { nodeAt: number };

/** One install in a Playwright profile: Home, the app's own registration, until `activated` or `redundant`. */
const runWithDevtools = async (spec: RunSpec): Promise<Record<string, unknown>> => {
  const { context, profileDirectory } = await openContext();
  const events: Event[] = [];
  const consoleErrors: string[] = [];
  const result: Record<string, unknown> = { ...spec, chromium: chromiumVersion, devtoolsAttached: true };
  try {
    await context.addCookies([
      { name: 'tau-entry', value: 'app', url: origin },
      { name: 'tau-spike-sw', value: spec.variant, url: origin },
    ]);
    await context.exposeBinding('__spikeEvent', (_source, event: Record<string, unknown>) => {
      events.push({ ...event, nodeAt: Date.now() });
    });
    await context.addInitScript(() => {
      const send = (event: Record<string, unknown>): void => {
        (globalThis as unknown as { __spikeEvent?: (e: unknown) => void }).__spikeEvent?.(event);
      };
      navigator.serviceWorker.addEventListener('message', (event) => {
        const data = event.data as { type?: string } | undefined;
        if (data?.type?.startsWith('tau-spike') === true) {
          send({ ...(data as Record<string, unknown>), kind: 'progress' });
        } else {
          send({ kind: 'sw-message', data });
        }
      });
      navigator.serviceWorker.startMessages();
      const seen = new WeakSet<ServiceWorker>();
      const watch = (worker: ServiceWorker | null): void => {
        if (worker === null || seen.has(worker)) {
          return;
        }
        seen.add(worker);
        send({ kind: 'state', state: worker.state, at: Date.now() });
        worker.addEventListener('statechange', () => {
          send({ kind: 'state', state: worker.state, at: Date.now() });
        });
      };
      setInterval(() => {
        void navigator.serviceWorker.getRegistration('/').then((registration) => {
          if (registration !== undefined) {
            watch(registration.installing);
            watch(registration.waiting);
            watch(registration.active);
          }
        });
      }, 100);
    });
    link.setProfile(profiles[spec.profile] as LinkProfile);
    link.resetCounters();
    const page = await context.newPage();
    page.on('console', (message) => {
      if (message.type() === 'error' && moduleError.test(message.text())) {
        consoleErrors.push(message.text().slice(0, 200));
      }
    });
    const startedAt = Date.now();
    await page.goto(`${origin}/`, { waitUntil: 'load', timeout: 15 * 60_000 });
    result['homeLoadMs'] = Date.now() - startedAt;
    const capMs = spec.capMs ?? 25 * 60_000;
    const attempts: Record<string, unknown>[] = [];
    let outcome: string | undefined;
    let attemptStart = startedAt;
    for (let attempt = 0; attempt <= (spec.retries ?? 0); attempt += 1) {
      const from = events.length;
      outcome = undefined;
      while (outcome === undefined && Date.now() - startedAt < capMs) {
        // oxlint-disable-next-line no-await-in-loop -- Polling.
        await new Promise((resolveWait) => setTimeout(resolveWait, 500));
        const states = events.slice(from).filter((event) => event['kind'] === 'state');
        if (states.some((event) => event['state'] === 'activated')) {
          outcome = 'activated';
        } else if (states.some((event) => event['state'] === 'redundant')) {
          outcome = 'redundant';
        }
      }
      const states = events.slice(from).filter((event) => event['kind'] === 'state');
      const installing = states.find((event) => event['state'] === 'installing');
      const installed = states.find((event) => event['state'] === 'installed' || event['state'] === 'activating');
      const progress = events.slice(from).filter((event) => event['kind'] === 'progress' && event['phase'] === 'install');
      const last = progress.at(-1);
      // oxlint-disable-next-line no-await-in-loop -- Sequential by design.
      const after = await storage(page).catch((error: unknown) => ({ error: String(error) }));
      attempts.push({
        attempt,
        outcome: outcome ?? 'cap',
        registeredMs: installing === undefined ? undefined : Number(installing['at']) - attemptStart,
        installMs:
          installing === undefined || installed === undefined ? undefined : Number(installed['at']) - Number(installing['at']),
        workerInstallMs: last === undefined ? undefined : Number(last['at']) - Number(last['startedAt']),
        lastProgress: last,
        states: states.map((event) => ({ state: event['state'], ms: Number(event['at']) - startedAt })),
        storageAfter: after,
        wire: link.counters(),
      });
      console.log(spec.id, JSON.stringify(attempts.at(-1)).slice(0, 400));
      if (outcome !== 'redundant' || attempt === (spec.retries ?? 0)) {
        break;
      }
      // The next visit: a reload, after which the app registers (and installs) again.
      attemptStart = Date.now();
      // oxlint-disable-next-line no-await-in-loop -- Sequential by design.
      await page.reload({ waitUntil: 'load', timeout: 15 * 60_000 });
    }
    result['attempts'] = attempts;
    result['outcome'] = outcome ?? 'cap';
    if (outcome === 'activated') {
      await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
      stage(`${spec.id}: activated; status`);
      result['status'] = await workerMessage(page, { type: 'tau-spike-status' }, 30_000);
      if (spec.variant.startsWith('fallback')) {
        const fills: Record<string, unknown>[] = [];
        const fillStart = Date.now();
        for (let batch = 0; batch < 60; batch += 1) {
          const cut = spec.interrupt === true && batch === 1;
          if (cut) {
            setTimeout(() => {
              link.setDown(true);
            }, 5000);
          }
          // oxlint-disable-next-line no-await-in-loop -- One batch at a time.
          const answer = await workerMessage(page, { type: 'tau-spike-fill', maxFiles: 400, maxMs: 120_000 });
          if (cut) {
            link.setDown(false);
          }
          fills.push({
            batch,
            cutDuringBatch: cut,
            asked: answer['asked'],
            stored: answer['stored'],
            failed: answer['failed'],
            ms: answer['ms'],
            stopped: answer['stopped'],
            timedOut: answer['timedOut'],
            firstFailure: answer['firstFailure'],
          });
          const status = (answer['after'] as Record<string, unknown> | undefined) ??
            (await workerMessage(page, { type: 'tau-spike-status' }, 30_000));
          (fills.at(-1) as Record<string, unknown>)['after'] = { stored: status['stored'], total: status['total'] };
          console.log(spec.id, 'fill', JSON.stringify(fills.at(-1)).slice(0, 300));
          if (status['stored'] === status['total'] || answer['timedOut'] === true || (answer['asked'] === 0 && !cut)) {
            break;
          }
        }
        result['fillMs'] = Date.now() - fillStart;
        result['fills'] = fills;
        result['statusAfterFill'] = await workerMessage(page, { type: 'tau-spike-status' }, 30_000);
      }
      stage(`${spec.id}: storage`);
      result['storage'] = await storage(page);
      result['wire'] = link.counters();
      if (spec.offlineChecks === true) {
        result['offline'] = await offlineChecks(context, page);
      }
    }
    result['moduleErrors'] = consoleErrors;
    result['totalMs'] = Date.now() - startedAt;
  } finally {
    link.setDown(false);
    await context.close().catch(() => undefined);
    rmSync(profileDirectory, { recursive: true, force: true });
  }
  return result;
};

/** Make a local project online, then cut the network for every realm and open the four checks. */
const offlineChecks = async (context: BrowserContext, page: Page): Promise<Record<string, unknown>> => {
  const requested = new Set<string>();
  page.on('request', (request) => requested.add(new URL(request.url()).pathname));
  stage('offline checks: making a project online');
  await page.goto(`${origin}/projects/new`, { waitUntil: 'load', timeout: 120_000 });
  await page.locator('input#project-name').fill('Offline spike');
  await page.getByRole('button', { name: /Create Project/u }).click();
  await page.waitForURL(/\/w\/[^/]+\/[^/?]+$/u, { timeout: 120_000 });
  await page.locator('[data-project-workspace]').waitFor({ timeout: 120_000 });
  const projectUrl = page.url();
  await page.waitForTimeout(5000);
  await page.close();
  const visitedBefore = [...requested].filter((path) => path.startsWith('/assets/')).length;

  await context.setOffline(true);
  link.setDown(true);
  const checks: Record<string, unknown>[] = [];
  const check = async (
    name: string,
    open: (offlinePage: Page) => Promise<unknown>,
    ready: string,
    extra?: (offlinePage: Page) => Promise<Record<string, unknown>>,
  ): Promise<void> => {
    const offlinePage = await context.newPage();
    const errors: string[] = [];
    const served = { fromWorker: 0, failed: [] as string[] };
    offlinePage.on('console', (message) => {
      if (moduleError.test(message.text())) {
        errors.push(message.text().slice(0, 200));
      }
    });
    offlinePage.on('pageerror', (error) => {
      if (moduleError.test(error.message)) {
        errors.push(error.message.slice(0, 200));
      }
    });
    offlinePage.on('response', (response) => {
      if (response.fromServiceWorker()) {
        served.fromWorker += 1;
      }
    });
    offlinePage.on('requestfailed', (request) => {
      served.failed.push(new URL(request.url()).pathname);
    });
    stage(`offline check: ${name}`);
    let detail = 'opened';
    let ok = false;
    try {
      await open(offlinePage);
      await offlinePage.locator(ready).first().waitFor({ timeout: 45_000 });
      await offlinePage.waitForTimeout(3000);
      const text = await offlinePage.locator('body').first().innerText();
      const failure = failureText.exec(text)?.[0];
      ok = failure === undefined && errors.length === 0;
      detail = failure === undefined ? 'opened' : `shows "${failure}"`;
    } catch (error) {
      const text = await offlinePage.locator('body').innerText().catch(() => '');
      detail = `${String(error).split('\n')[0]?.slice(0, 160) ?? ''}${failureText.test(text) ? ` (shows "${failureText.exec(text)?.[0] ?? ''}")` : ''}`;
    }
    checks.push({
      name,
      pass: ok,
      detail,
      moduleErrors: errors,
      fromWorker: served.fromWorker,
      failedRequests: served.failed.slice(0, 20),
      failedRequestCount: served.failed.length,
      ...(extra === undefined ? {} : await extra(offlinePage).catch((error: unknown) => ({ extraError: String(error) }))),
    });
    console.log('offline', JSON.stringify(checks.at(-1)).slice(0, 300));
    await offlinePage.close();
  };
  const navigateInApp = (to: string) => async (offlinePage: Page) => {
    await offlinePage.goto(`${origin}/`);
    await offlinePage.locator('main').first().waitFor({ timeout: 45_000 });
    await offlinePage.waitForFunction(() => '__reactRouterDataRouter' in globalThis, undefined, { timeout: 45_000 });
    await offlinePage.evaluate(async (path) => {
      await (globalThis as unknown as { __reactRouterDataRouter: { navigate: (to: string) => Promise<void> } }).__reactRouterDataRouter.navigate(path);
    }, to);
    await offlinePage.waitForURL(new RegExp(`${to}`, 'u'), { timeout: 45_000 });
  };
  try {
    await check('Home', async (p) => p.goto(`${origin}/`), 'main');
    await check('Local project with the editor', async (p) => p.goto(projectUrl), '[data-project-workspace]', async (p) => {
      // A new project opens no file: open its entry from Files, as the e2e rows do, then type into it.
      const pane = p.getByRole('region', { name: /^Files for /u }).first();
      if (!(await pane.isVisible())) {
        await p.getByRole('button', { name: /Search/u }).first().click();
        await p.getByPlaceholder('Search projects, chats, and actions…').fill('Open files');
        await p.getByText('Open files', { exact: true }).first().click();
      }
      const entry = pane.locator('[data-testid="file-tree-item"][data-file-tree-path="main.ts"]').first();
      const opened = await entry.click({ timeout: 30_000 }).then(() => true, () => false);
      await p.getByRole('tab', { name: 'main.ts', exact: true }).last().click({ timeout: 30_000 }).catch(() => undefined);
      const content = p.locator('.cm-editor .cm-content[contenteditable="true"]').first();
      const editor = await content.waitFor({ timeout: 30_000 }).then(() => true, () => false);
      let typed = false;
      if (editor) {
        await content.click();
        await p.keyboard.type('// offline');
        typed = (await content.innerText()).includes('// offline');
      }
      return { entryOpened: opened, editor, typed, title: await p.title() };
    });
    await check('Never-visited route, document open (/projects)', async (p) => p.goto(`${origin}/projects`), 'main');
    await check('Settings, document open (/settings)', async (p) => p.goto(`${origin}/settings`), 'main');
    await check('Never-visited route, in-app from Home (/projects)', navigateInApp('/projects'), 'main');
    await check('Settings, in-app from Home (/settings)', navigateInApp('/settings'), 'main', async (p) => ({
      settingsText: (await p.locator('body').innerText()).slice(0, 300),
    }));
  } finally {
    link.setDown(false);
    await context.setOffline(false);
  }
  return { projectUrl, assetRequestsWhileOnline: visitedBefore, checks };
};

/** One install in Chromium with no DevTools client: the phone page's auto mode reports to the server. */
const runWithoutDevtools = async (spec: RunSpec): Promise<Record<string, unknown>> => {
  const profileDirectory = mkdtempSync(join(tmpdir(), 'tau-spike-plain-'));
  link.setProfile(profiles[spec.profile] as LinkProfile);
  link.resetCounters();
  const before = existsSync(reportDirectory) ? new Set(readdirSync(reportDirectory)) : new Set<string>();
  const url = `${origin}/__spike/run.html?auto=1&variant=${spec.variant}&label=${spec.id}&retries=${String(spec.retries ?? 0)}`;
  const executable = process.env['TAU_E2E_CHROMIUM_EXECUTABLE'] ?? chromium.executablePath();
  const child = spawn(
    executable,
    [
      '--headless=new',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-dev-shm-usage',
      `--user-data-dir=${profileDirectory}`,
      ...launchArgs,
      url,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-4000);
  });
  const startedAt = Date.now();
  const capMs = spec.capMs ?? 25 * 60_000;
  let report: string | undefined;
  while (report === undefined && Date.now() - startedAt < capMs + 60_000 && child.exitCode === null) {
    // oxlint-disable-next-line no-await-in-loop -- Polling.
    await new Promise((resolveWait) => setTimeout(resolveWait, 2000));
    report = existsSync(reportDirectory) ? readdirSync(reportDirectory).find((name) => !before.has(name) && name.includes(spec.id)) : undefined;
  }
  child.kill('SIGTERM');
  await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
  rmSync(profileDirectory, { recursive: true, force: true });
  const wire = link.counters();
  if (report === undefined) {
    return { ...spec, devtoolsAttached: false, outcome: 'no report', totalMs: Date.now() - startedAt, wire, stderr };
  }
  const body = JSON.parse(readFileSync(join(reportDirectory, report), 'utf8')) as Record<string, unknown>;
  return { ...spec, devtoolsAttached: false, executable, totalMs: Date.now() - startedAt, wire, report: body };
};

const stage = (text: string): void => {
  console.log(`${new Date().toISOString()} ${text}`);
};
const results: Record<string, unknown>[] = [];
for (const spec of runs) {
  console.log(`== ${spec.id} (${new Date().toISOString()})`);
  const startedAt = new Date().toISOString();
  // oxlint-disable-next-line no-await-in-loop -- One run at a time: they share the link.
  const watchdogMs = (spec.capMs ?? 25 * 60_000) + 15 * 60_000;
  const result = await Promise.race([
    spec.noDevtools === true ? runWithoutDevtools(spec) : runWithDevtools(spec),
    new Promise<never>((_, reject) => {
      setTimeout(() => {
        reject(new Error(`watchdog: run exceeded ${String(watchdogMs / 60_000)} min`));
      }, watchdogMs).unref();
    }),
  ]).catch((error: unknown) => ({
    ...spec,
    outcome: 'harness error',
    error: String(error).slice(0, 2000),
  }));
  results.push({ startedAt, profileSettings: profiles[spec.profile], ...result });
  writeFileSync(join(out, `${spec.id}.json`), `${JSON.stringify(results.at(-1), undefined, 1)}\n`);
  console.log(`== ${spec.id}: ${String(results.at(-1)?.['outcome'])}`);
}
await link.close();
await server.close();
writeFileSync(join(out, `batch-${new Date().toISOString().replaceAll(':', '-')}.json`), `${JSON.stringify({ origin, chromium: chromiumVersion, results }, undefined, 1)}\n`);
