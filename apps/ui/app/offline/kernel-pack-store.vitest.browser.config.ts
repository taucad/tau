import { fileURLToPath } from 'node:url';
import type { ServerResponse } from 'node:http';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
// oxlint-disable-next-line eslint/no-restricted-imports -- The config loads before the app's `#` aliases exist.
import { fixtureBase, fixtureBytes } from './kernel-pack-store.fixture.ts';

const executablePath = process.env['TAU_E2E_CHROMIUM_EXECUTABLE'];

/** What the server does to a run's files: corrupt a byte, answer 500, or hold the answer until released. */
type RunControl = { tamper: Set<string>; fail: Set<string>; hang: Set<string> };

/**
 * The kernel pack store's file server: `/__kernel-packs/file` answers a fixture file (`kernel-pack-store.fixture.ts`)
 * with `no-store`, so every request reaches it and is counted; `/control` sets a run's tampered, failing and held
 * files; `/release` answers the held requests; `/count` reports the requests each file of a run received.
 *
 * @returns The plugin.
 */
const kernelPackServer = (): Plugin => {
  const controls = new Map<string, RunControl>();
  const counts = new Map<string, Map<string, number>>();
  /** Each run's release of its held requests, made at the first held request. */
  const releases = new Map<string, PromiseWithResolvers<void>>();
  const releaseOf = (run: string): PromiseWithResolvers<void> => {
    const existing = releases.get(run);
    if (existing !== undefined) {
      return existing;
    }
    const created = Promise.withResolvers<void>();
    releases.set(run, created);
    return created;
  };
  const controlOf = (run: string): RunControl => {
    const existing = controls.get(run);
    if (existing !== undefined) {
      return existing;
    }
    const created: RunControl = { tamper: new Set(), fail: new Set(), hang: new Set() };
    controls.set(run, created);
    return created;
  };
  const answerOnRelease = async (release: Promise<void>, answer: () => void): Promise<void> => {
    await release;
    answer();
  };
  const json = (response: ServerResponse, value: unknown): void => {
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify(value));
  };
  return {
    name: 'kernel-pack-store-server',
    configureServer(server) {
      server.middlewares.use(fixtureBase, (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost');
        const run = url.searchParams.get('run') ?? '';
        const names = (key: string): Set<string> =>
          new Set((url.searchParams.get(key) ?? '').split(',').filter((name) => name !== ''));
        if (url.pathname === '/control') {
          controls.set(run, { tamper: names('tamper'), fail: names('fail'), hang: names('hang') });
          json(response, true);
          return;
        }
        if (url.pathname === '/release') {
          releaseOf(run).resolve();
          releases.delete(run);
          json(response, true);
          return;
        }
        if (url.pathname === '/count') {
          json(response, Object.fromEntries(counts.get(run) ?? new Map<string, number>()));
          return;
        }
        if (url.pathname !== '/file') {
          response.writeHead(404).end();
          return;
        }
        const name = url.searchParams.get('name') ?? '';
        const size = Number(url.searchParams.get('size') ?? '0');
        const runCounts = counts.get(run) ?? new Map<string, number>();
        counts.set(run, runCounts);
        runCounts.set(name, (runCounts.get(name) ?? 0) + 1);
        const control = controlOf(run);
        if (control.fail.has(name)) {
          response.writeHead(500, { 'cache-control': 'no-store' }).end();
          return;
        }
        const answer = (): void => {
          if (response.destroyed) {
            return;
          }
          const bytes = fixtureBytes(run, name, size);
          if (control.tamper.has(name)) {
            bytes[0] = 255 - (bytes[0] ?? 0);
          }
          response.writeHead(200, { 'content-type': 'application/wasm', 'cache-control': 'no-store' });
          response.end(Buffer.from(bytes));
        };
        if (control.hang.has(name)) {
          // A held request is answered when the test releases its run, or never if it closes first.
          void answerOnRelease(releaseOf(run).promise, answer);
          return;
        }
        answer();
      });
    },
  };
};

/**
 * The browser kernel pack store and installer acceptance (kernel asset delivery blueprint KA4, with KA5's store
 * amendments) and the service worker's kernel route (KA5) in Chromium, Firefox and WebKit: real Cache Storage, Web
 * Locks, `crypto.subtle` and `BroadcastChannel` against a counting file server.
 */
export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../../../../node_modules/.vite/kernel-pack-store', import.meta.url)),
  plugins: [kernelPackServer()],
  server: { host: '127.0.0.1' },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: ['app/offline/kernel-pack-store.browser.test.ts', 'app/offline/kernel-pack-route.browser.test.ts'],
    testTimeout: 30_000,
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [
        {
          browser: 'chromium',
          name: 'chromium',
          provider: playwright({
            launchOptions: { channel: 'chromium', ...(executablePath === undefined ? {} : { executablePath }) },
          }),
        },
        { browser: 'firefox', name: 'firefox' },
        { browser: 'webkit', name: 'webkit' },
      ],
    },
  },
});
