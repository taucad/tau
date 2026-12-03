import { fileURLToPath } from 'node:url';
import { playwright } from '@vitest/browser-playwright';
import { testReporters, testRetry } from '@taucad/vitest-ci';
import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';

/** Milliseconds the server holds the worker's copy of the chunk: longer than Chromium's 20 s cache lock. */
const workerDelay = 30_000;
const executablePath = process.env['TAU_E2E_CHROMIUM_EXECUTABLE'];

/**
 * The chunk both the page and the worker ask for, as the reproduction in Brain
 * `research/artifacts/first-visit-precache-open-stall/runs/2026-11-30-cache-lock/local-repro` serves it: an immutable
 * hashed file, answered to the page at once and to the worker (destination `empty`) after {@link workerDelay}.
 * `/__precache-lock/seen` reports whether the worker's request for a run has arrived.
 *
 * @returns The plugin.
 */
const precacheLockServer = (): Plugin => {
  const workerRequested = new Set<string>();
  return {
    name: 'precache-cache-lock-server',
    configureServer(server) {
      server.middlewares.use('/__precache-lock', (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost');
        const run = url.searchParams.get('run') ?? '';
        if (url.pathname === '/seen') {
          response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
          response.end(JSON.stringify(workerRequested.has(run)));
          return;
        }
        if (url.pathname !== '/chunk.js') {
          response.writeHead(404).end();
          return;
        }
        const fromWorker = request.headers['sec-fetch-dest'] === 'empty';
        if (fromWorker) {
          workerRequested.add(run);
        }
        const answer = (): void => {
          if (response.destroyed) {
            return;
          }
          response.writeHead(200, {
            'content-type': 'text/javascript',
            'cache-control': 'public, max-age=31536000, immutable',
          });
          response.end('export const chunk = 1;');
        };
        if (fromWorker) {
          setTimeout(answer, workerDelay).unref();
        } else {
          answer();
        }
      });
    },
  };
};

/** First-visit precache stall acceptance (A2): a page import never waits on the worker's install fetch. */
export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  cacheDir: fileURLToPath(new URL('../../../../node_modules/.vite/precache-cache-lock', import.meta.url)),
  plugins: [precacheLockServer()],
  server: { host: '127.0.0.1' },
  test: {
    reporters: testReporters('default'),
    retry: testRetry(),
    include: ['app/offline/precache-cache-lock.browser.test.ts'],
    testTimeout: 60_000,
    fileParallelism: false,
    browser: {
      locators: { exact: false },
      enabled: true,
      headless: true,
      provider: playwright({
        launchOptions: { channel: 'chromium', ...(executablePath === undefined ? {} : { executablePath }) },
      }),
      instances: [{ browser: 'chromium' }],
    },
  },
});
