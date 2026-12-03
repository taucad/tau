// SPIKE: is the per-file cost in the server and link emulator, or in the browser? 200 small files fetched at once by
// a page (no service worker), per profile; and the same from Node over HTTP/2 with no browser.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { connect } from 'node:http2';
import { startSpikeServer } from './serve-spike.mts';
import { startLinkEmulator, profiles } from './link-emulator.mts';
const require = createRequire(join(import.meta.dirname, '../../../../package.json'));
const { chromium } = require('playwright');
const tls = process.argv[2];
const list = JSON.parse(readFileSync(join(import.meta.dirname, '../../build/spike-whole-catalogue.json'), 'utf8'));
const small = list.rows.filter((r) => r.group === 'S1' && r.brotliBytes < 20000).slice(0, 200).map((r) => r.url);
const bytes = list.rows.filter((r) => small.includes(r.url)).reduce((a, r) => a + r.brotliBytes, 0);
const server = await startSpikeServer({ tls: { cert: join(tls, 'cert.pem'), key: join(tls, 'key.pem') } });
const link = await startLinkEmulator(server.port, profiles.loopback);
const origin = `https://127.0.0.1:${link.port}`;
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'sp-')), { headless: true, args: [`--ignore-certificate-errors-spki-list=${readFileSync(join(tls, 'spki.txt'), 'utf8').trim()}`] });
const page = await ctx.newPage();
await page.goto(origin + '/robots.txt');
const rttOnly = { name: 'rtt-only', downBps: Infinity, upBps: Infinity, rttMs: 165 };
link.setProfile(profiles['fast-4g']);
for (const mode of ['fetch', 'fetch+put', 'probe+fetch', 'probe+fetch+put']) {
  for (const concurrency of [6, 32]) {
    const ms = await page.evaluate(async ({ urls, mode, concurrency }) => {
      const cache = await caches.open('probe-' + Math.random());
      const t = performance.now(); let next = 0;
      const lane = async () => { while (next < urls.length) { const u = new URL(urls[next++] + '?' + Math.random(), location.href);
        if (mode.includes('probe')) { try { await fetch(new Request(u, { credentials: 'omit', mode: 'same-origin', cache: 'only-if-cached' })); } catch {} }
        const r = await fetch(new Request(u, { credentials: 'omit', cache: 'no-store' }));
        if (mode.includes('put')) { await cache.put(u, r); } else { await r.arrayBuffer(); } } };
      await Promise.all(Array.from({ length: concurrency }, lane));
      return performance.now() - t;
    }, { urls: small, mode, concurrency });
    console.log('loop', mode, 'c' + concurrency, Math.round(ms), 'ms for', small.length);
  }
}
await ctx.close(); await link.close(); await server.close();
