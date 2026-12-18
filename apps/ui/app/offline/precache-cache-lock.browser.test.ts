/**
 * First-visit precache stall acceptance (A2 of Brain `research/first-visit-precache-open-stall.md`): a page's
 * `import()` of a chunk the service worker's install is precaching must not wait on the worker's copy. Chromium lets
 * one request write an HTTP cache entry and holds a second request for the same URL up to 20 s for the writer's
 * headers, so before R1 a worker copy answered after 30 s held the page's import for 20 s. The jsdom suite cannot see
 * this; it is inside Chromium's network stack. The server (`precache-cache-lock.vitest.browser.config.ts`) answers the
 * worker after 30 s and the page at once.
 *
 * F4 (offline PWA blueprint revision 6, OW3) holds the fill to the same rule: an active worker's fill batch fetches a
 * hashed chunk from the HTTP cache only and, on a miss, with `no-store` (`fetchCatalogueFile`), so it writes no HTTP
 * cache entry a page's request would wait on. The same batch with the default cache mode holds the page's import for
 * Chromium's 20 s cache lock.
 */
import { describe, expect, it } from 'vitest';

const workerScript = new URL('precache-cache-lock.worker.browser.test.ts', import.meta.url);

const workerRequested = async (run: string): Promise<boolean> => {
  const response = await fetch(`/__precache-lock/seen?run=${run}`, { cache: 'no-store' });
  return (await response.json()) as boolean;
};

describe('the service worker’s first install (R1)', () => {
  it('should let a page import a chunk the install is fetching without waiting on the worker’s copy (A2)', async () => {
    const run = crypto.randomUUID();
    const script = new URL(workerScript);
    script.searchParams.set('run', run);
    await navigator.serviceWorker.register(script, { type: 'module' });
    // The worker's request for the chunk reaches the server: its install fetch is in flight, answered after 30 s.
    await expect.poll(async () => workerRequested(run), { timeout: 10_000 }).toBe(true);
    await new Promise((resolve) => {
      setTimeout(resolve, 1500);
    });

    const started = performance.now();
    await import(/* @vite-ignore */ `/__precache-lock/chunk.js?run=${run}`);
    const elapsed = performance.now() - started;

    // The worker's install is still waiting on its copy; its registration ends with the browser context, since
    // unregistering would wait for the install.
    expect(elapsed, `the page's import took ${String(Math.round(elapsed))} ms`).toBeLessThan(1000);
  });
});

describe('the service worker’s fill (OW3)', () => {
  it('should let a page import a chunk a fill batch is fetching without waiting on the worker’s copy (F4)', async () => {
    const run = crypto.randomUUID();
    const script = new URL(workerScript);
    script.searchParams.set('run', run);
    script.searchParams.set('mode', 'fill');
    // A scope of its own, so the A2 row's install, still waiting on its copy, does not queue this registration.
    const registration = await navigator.serviceWorker.register(script, {
      type: 'module',
      scope: new URL('precache-cache-lock-fill/', workerScript).pathname,
    });
    await expect.poll(() => registration.active?.state, { timeout: 10_000 }).toBe('activated');
    const channel = new MessageChannel();
    const started = new Promise((resolve) => {
      channel.port1.addEventListener('message', resolve, { once: true });
    });
    channel.port1.start();
    registration.active?.postMessage({ type: 'fill' }, [channel.port2]);
    await started;
    // The batch's request for the chunk reaches the server: its fetch is in flight, answered after 30 s.
    await expect.poll(async () => workerRequested(run), { timeout: 10_000 }).toBe(true);
    await new Promise((resolve) => {
      setTimeout(resolve, 1500);
    });

    const importStarted = performance.now();
    await import(/* @vite-ignore */ `/__precache-lock/chunk.js?run=${run}`);
    const elapsed = performance.now() - importStarted;

    expect(elapsed, `the page's import took ${String(Math.round(elapsed))} ms`).toBeLessThan(1000);
  });
});
