/**
 * SPIKE (offline-first course review R3). Not for merge.
 * Drives the phone page (`phone/run.html`) as a person would, in desktop Chromium at a phone viewport: Start, Create a
 * test project, network off (link down and context offline), Run offline checks, network on, Save. Proves the page
 * before it goes to a phone. Usage: NODE_ENV=production node validate-phone-page.mts <tls-dir> <out.json> [variant]
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import process from 'node:process';
import { startSpikeServer } from './serve-spike.mts';
import { startLinkEmulator, profiles } from './link-emulator.mts';
import type { LinkProfile } from './link-emulator.mts';

const require = createRequire(join(import.meta.dirname, '../../../../package.json'));
const { chromium, devices } = require('playwright') as typeof import('playwright');
const [tls = '', out = 'phone-page.json', variant = 'whole-c6'] = process.argv.slice(2);
const server = await startSpikeServer({ tls: { cert: join(tls, 'cert.pem'), key: join(tls, 'key.pem') } });
const link = await startLinkEmulator(server.port, profiles.loopback as LinkProfile);
const origin = `https://127.0.0.1:${String(link.port)}`;
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'tau-spike-phone-')), {
  ...devices['Pixel 7'],
  headless: true,
  args: [`--ignore-certificate-errors-spki-list=${readFileSync(join(tls, 'spki.txt'), 'utf8').trim()}`],
});
await context.addInitScript(() => {
  Object.defineProperty(Navigator.prototype, 'doNotTrack', { configurable: true, get: () => '1' });
});
const page = await context.newPage();
await page.goto(`${origin}/__spike/run.html`);
await page.locator('#label').fill('desktop validation (Pixel 7 viewport)');
await page.locator('#variant').selectOption(variant);
await page.locator('#start').click();
await page.waitForFunction(() => /Installed|redundant/u.test(document.querySelector('#big')?.textContent ?? ''), undefined, { timeout: 600_000 });
await page.waitForFunction(() => (JSON.parse(document.querySelector('#json')?.textContent ?? '{}') as { status?: unknown }).status !== undefined, undefined, { timeout: 600_000 });
await page.locator('#project').click();
await page.waitForTimeout(20_000);
const frame = page.frames().find((f) => f.url().includes('/projects/new') || f.url().includes('/w/'));
console.log('frame', frame?.url(), await frame?.evaluate(() => ({ buttons: [...document.querySelectorAll('button')].map((b) => `${b.textContent?.trim().slice(0, 30)}|${String(b.disabled)}|${b.getAttribute('type')}`).filter((t) => /create|project|submit/iu.test(t)), input: (document.querySelector('input#project-name') as HTMLInputElement | null)?.value })).catch((e: unknown) => String(e)));
await page.screenshot({ path: out.replace(/\.json$/u, '-project.png'), fullPage: true });
if (process.env['TRUSTED'] === '1' && frame !== undefined) {
  await frame.locator('input#project-name').fill('trusted');
  await frame.getByRole('button', { name: /Create Project/u }).click();
  await page.waitForTimeout(10_000);
  console.log('after trusted click', frame.url());
}
await page.waitForFunction(() => /^\/w\//u.test(document.querySelector('#project-url')?.textContent ?? ''), undefined, { timeout: 180_000 });
if (process.env['INSPECT'] === '1') {
  const f = page.frames().find((candidate) => candidate.url().includes('/w/'));
  console.log('inspect', f?.url(), await f?.evaluate(() => ({
    navs: [...document.querySelectorAll('nav')].map((n) => `${n.getAttribute('aria-label')}: ${[...n.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim()).join(',')}`),
    regions: [...document.querySelectorAll('[role=region]')].map((r) => r.getAttribute('aria-label')),
    width: innerWidth,
    mobile: !!document.querySelector('[data-mobile-workspace]'),
  })));
}
await context.setOffline(true);
link.setDown(true);
await page.locator('#offline').click();
await page.waitForFunction(() => document.querySelectorAll('#checks tr').length >= 7, undefined, { timeout: 600_000 });
link.setDown(false);
await context.setOffline(false);
await page.locator('#save').click();
await page.waitForFunction(() => /Saved on the server/u.test(document.querySelector('#saved')?.textContent ?? ''), undefined, { timeout: 60_000 });
const run = JSON.parse((await page.locator('#json').textContent()) ?? '{}') as unknown;
await page.screenshot({ path: out.replace(/\.json$/u, '.png'), fullPage: true });
writeFileSync(out, `${JSON.stringify(run, undefined, 1)}\n`);
console.log(JSON.stringify((run as { checks: unknown[] }).checks, undefined, 1));
await context.close();
await link.close();
await server.close();
