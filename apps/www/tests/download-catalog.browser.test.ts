import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import tailwindcss from '@tailwindcss/vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { createServer } from 'vite';
import { content as download } from '#app/routes/download.js';
import { loadPlaywright } from '#tools/tooling.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { projection } from '#www/download-catalog.fixture.js';

// Driver types come through the tooling boundary, which owns the only runtime driver import.
type Browser = Awaited<ReturnType<Awaited<ReturnType<typeof loadPlaywright>>['chromium']['launch']>>;
type Page = Awaited<ReturnType<Browser['newPage']>>;

const appRoot = new URL('../', import.meta.url).pathname;

/** The page's own stylesheet, compiled as the build compiles it, so layout assertions see the shipped CSS. */
const compileSiteCss = async (): Promise<string> => {
  const server = await createServer({
    configFile: false,
    root: appRoot,
    logLevel: 'silent',
    plugins: [tailwindcss()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const css = (await server.ssrLoadModule('/src/site.css?inline')) as { default: string };
    return css.default;
  } finally {
    await server.close();
  }
};

/** A separately qualified Mac-only staging catalog, as the Mac-only publisher writes it. */
const macOnlyStaging = () => {
  const value = projection();
  return {
    ...value,
    tag: 'desktop-staging@0.1.0-staging.455',
    version: '1.4.55',
    channel: 'staging',
    routes: value.routes.slice(0, 2),
  };
};

type Visit = {
  readonly origin?: 'https://tau.new' | 'https://taucad.dev';
  readonly enabled?: boolean;
  readonly platform?: string;
  readonly viewport?: { width: number; height: number };
  /** The catalog response: a JSON value, raw text, an HTTP status or a network failure. */
  readonly catalog?: unknown;
  /** The channel's Intel beta DMG probe status; unset, the probe cannot reach the downloads origin. */
  readonly betaDmg?: number;
};

/** What a visitor reads and follows on one rendered download page. */
type Surface = {
  /** `beta` marks a link inside an unqualified beta entry, which stands apart from the qualified Mac routes. */
  readonly links: ReadonlyArray<{ text: string; href: string; visible: boolean; beta: boolean }>;
  /** Page text outside beta entries, so qualified-route claims are not satisfied by the Intel beta line. */
  readonly text: string;
};

const surface = async (page: Page): Promise<Surface> => ({
  links: await page.locator('a').evaluateAll((anchors) =>
    anchors.map((anchor) => ({
      text: anchor.textContent.trim(),
      href: (anchor as HTMLAnchorElement).href,
      visible: anchor.checkVisibility(),
      beta: anchor.closest('[data-beta-route]') !== null,
    })),
  ),
  text: await page.locator('body').evaluate((body) => {
    const copy = body.cloneNode(true) as HTMLElement;
    for (const beta of copy.querySelectorAll('[data-beta-route]')) {
      beta.remove();
    }
    return copy.textContent;
  }),
});

describe('shipping installer catalog browser behavior', () => {
  let browser: Browser;
  let script: string;
  let css: string;
  const markup = `<body>${renderToStaticMarkup(createElement(MemoryRouter, null, download()))}</body>`;

  beforeAll(async () => {
    const bundle = await build({
      stdin: {
        contents:
          "export * from './src/download-catalog.client.ts'; export { environmentHref } from './src/environment.ts';",
        resolveDir: appRoot,
      },
      bundle: true,
      write: false,
      format: 'iife',
      globalName: 'TauDownloads',
      platform: 'browser',
    });
    script = bundle.outputFiles[0]!.text;
    css = await compileSiteCss();
    const { chromium } = await loadPlaywright();
    browser = await chromium.launch({ channel: 'chromium', headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser.close();
  });

  /**
   * Open a fresh browser session on the download page and run the page's download enhancement.
   * @param visit - Host, configuration and catalog response for this session.
   * @returns The page, the catalog request count and the pre-catalog surface.
   */
  const open = async (visit: Visit = {}) => {
    const origin = visit.origin ?? 'https://tau.new';
    const downloads = origin === 'https://taucad.dev' ? 'https://downloads.taucad.dev' : 'https://downloads.tau.new';
    const context = await browser.newContext({ viewport: visit.viewport ?? { width: 1280, height: 900 } });
    await context.addInitScript((platform: string) => {
      Object.defineProperty(navigator, 'userAgentData', {
        value: { platform: platform === 'MacIntel' ? 'macOS' : platform, mobile: false },
      });
      Object.defineProperty(navigator, 'platform', { value: platform });
    }, visit.platform ?? 'MacIntel');
    const page = await context.newPage();
    const requests: string[] = [];
    await page.route('**/*', async (route) => route.abort());
    await page.route(`${origin}/download/`, async (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="en">${markup}</html>`,
      }),
    );
    await page.route(`${downloads}/latest/installers.json`, async (route) => {
      requests.push(route.request().url());
      const { catalog } = visit;
      if (catalog === 'network-failure') {
        await route.abort('internetdisconnected');
      } else if (typeof catalog === 'number') {
        await route.fulfill({
          status: catalog,
          body: 'unavailable',
          headers: { 'Access-Control-Allow-Origin': origin },
        });
      } else {
        await route.fulfill({
          contentType: 'application/json',
          body: typeof catalog === 'string' ? catalog : JSON.stringify(catalog ?? projection()),
          headers: { 'Access-Control-Allow-Origin': origin },
        });
      }
    });
    const probes: string[] = [];
    if (visit.betaDmg !== undefined) {
      const status = visit.betaDmg;
      await page.route(`${downloads}/latest/Tau-macos-x64.dmg`, async (route) => {
        probes.push(`${route.request().method()} ${route.request().url()}`);
        await route.fulfill({ status, headers: { 'Access-Control-Allow-Origin': origin } });
      });
    }
    await page.goto(`${origin}/download/`);
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: script });
    // Match initializePage's environment routing before testing the optional catalog enhancement.
    await page.evaluate(`
      for (const link of document.querySelectorAll('a[href^="https://"]')) {
        link.setAttribute('href', TauDownloads.environmentHref(link.getAttribute('href') ?? '', location.hostname));
      }
      TauDownloads.initializeHostDownload(location.hostname);
    `);
    await page.evaluate('TauDownloads.initializeBetaDownloads(new AbortController().signal)');
    const before = await surface(page);
    if (visit.enabled ?? true) {
      await page.evaluate('document.body.dataset.installerCatalog="true"');
    }
    await page.evaluate('TauDownloads.initializeInstallerCatalog(new AbortController().signal)');
    return { page, requests, probes, before, close: async () => context.close() };
  };

  /** Every Mac file link names the DMG its URL serves, and no DMG is claimed over another file. */
  const expectTruthfulMacLabels = (links: Surface['links']): void => {
    const mac = links.filter(
      (link) => !link.beta && /Apple silicon|Intel Mac/u.test(link.text) && link.text.startsWith('Download'),
    );
    expect(mac.length).toBeGreaterThanOrEqual(3);
    for (const link of mac) {
      expect(link.text).toMatch(/^Download DMG for (?:Apple silicon|Intel Mac)$/u);
      expect(new URL(link.href).pathname).toMatch(/\.dmg$/u);
    }
    for (const link of links) {
      if (/DMG/u.test(link.text)) {
        expect(new URL(link.href).pathname).toMatch(/\.dmg$/u);
      }
    }
  };

  /**
   * Every Mac ZIP the page links, visible or not: a Mac ZIP is only the fallback for an architecture without a DMG.
   * @param page - The rendered download page.
   * @returns The architecture of each linked Mac ZIP.
   */
  const macZips = async (page: Page): Promise<string[]> => {
    const { links } = await surface(page);
    return links.flatMap((link) => /\/Tau-macos-(arm64|x64)\.zip$/u.exec(new URL(link.href).pathname)?.slice(1) ?? []);
  };

  /**
   * The Intel beta DMG is the one Mac file listed without a qualified catalog route.
   * @param links - The rendered page's links.
   * @param shown - Whether the entry is expected visible: hidden once the catalog admits an Intel DMG.
   */
  const expectIntelBeta = (links: Surface['links'], shown: boolean): void => {
    const beta = links.filter((link) => link.beta);
    expect(beta).toHaveLength(1);
    expect(beta[0]).toMatchObject({ text: 'Download the Intel beta DMG', visible: shown });
    expect(new URL(beta[0]!.href).pathname).toBe('/latest/Tau-macos-x64.dmg');
  };

  /**
   * Without an admitted DMG a Mac visitor is offered no qualified Mac file: no ZIP fallback and no dead link. Only the
   * separately listed Intel beta ZIP remains.
   */
  const expectNoMacFallback = async (page: Page, links: Surface['links']): Promise<void> => {
    const qualified = links.filter((link) => !link.beta);
    expect(qualified.filter((link) => /macos/u.test(link.href))).toEqual([]);
    const visibleMac = qualified.filter(
      (link) => link.visible && /Apple silicon|Intel Mac|\bMac\b|\bIntel\b/u.test(link.text),
    );
    expect(visibleMac).toEqual([]);
    expectIntelBeta(links, true);
    const shown = await page
      .locator('[data-mac-route]')
      .evaluateAll((nodes) => nodes.map((node) => node.checkVisibility()));
    expect(shown).toEqual([false, false, false]);
    const host = page.locator('a[data-host-download="direct"]');
    expect(await host.getAttribute('href')).toBe('#downloads');
    expect(await host.textContent()).toMatch(/^Choose your download/u);
  };

  it('keeps the default off and admits only qualified installers with APT enrollment and archive alternatives', async () => {
    const off = await open({ enabled: false });
    expect(off.requests).toHaveLength(0);
    const disabled = await surface(off.page);
    await expectNoMacFallback(off.page, disabled.links);
    expect(disabled.text).not.toMatch(/DMG|ZIP for Apple silicon/u);
    await off.close();

    const { page, requests, close } = await open();
    expect(requests).toHaveLength(1);
    expect(await page.locator('[data-download-detail="host"]').textContent()).toContain('DMG');
    expect(await page.locator('[data-download-platform="mac"]').getAttribute('href')).toContain(
      '/desktop%400.2.0/Tau-macos-arm64.dmg',
    );
    expect(await page.locator('[data-download-platform="macIntel"]').first().getAttribute('href')).toContain(
      'Tau-macos-x64.dmg',
    );
    expect(await page.locator('[data-download-platform="windows"]').getAttribute('href')).toContain('.exe');
    expect(await page.locator('[data-download-platform="linux"]').getAttribute('href')).toBe(
      '/download/#linux-installation',
    );
    await page.locator('[data-download-platform="linux"]').click();
    expect(await page.locator('#linux-installation').getAttribute('open')).not.toBeNull();
    expect(await page.locator('#linux-installation').textContent()).toContain('independently verify');
    expect(await page.locator('[data-qualified-downloads] a[href$=".deb"]').count()).toBe(4);
    expect(await page.locator('[data-qualified-downloads] a[href$=".AppImage"]').count()).toBe(1);
    // Only the Windows ZIP is listed: each Mac route's DMG replaces its ZIP, on every Mac surface of the page.
    expect(await page.locator('[data-qualified-downloads] a[href$=".zip"]').count()).toBe(1);
    expect(await macZips(page)).toEqual([]);
    // Untested Windows and Linux routes carry the page's own Beta badge; Mac routes do not.
    const staticBadge = await page
      .locator('.download-title [data-slot="badge"]')
      .first()
      .evaluate((node) => node.outerHTML);
    const summaries = await page
      .locator('[data-qualified-downloads] summary')
      .evaluateAll((nodes) =>
        nodes.map((node) => [node.firstChild?.textContent, node.querySelector('[data-slot="badge"]')?.outerHTML]),
      );
    expect(summaries).toEqual([
      ['Mac — installation', undefined],
      ['Intel — installation', undefined],
      ['Windows — installation and archive downloads', staticBadge],
      ['Linux — installation and archive downloads', staticBadge],
      ['Linux portable — installation and archive downloads', staticBadge],
    ]);
    await close();

    // A Windows visitor's recommended download says beta, before and after the catalog upgrade.
    const windows = await open({ platform: 'Win32', enabled: false });
    expect(await windows.page.locator('[data-download-detail="host"]').textContent()).toBe(
      'Windows x64 · ZIP download · beta',
    );
    await windows.close();
    const windowsCatalog = await open({ platform: 'Win32' });
    expect(await windowsCatalog.page.locator('[data-download-detail="host"]').textContent()).toBe(
      'Windows x64 · per-user installer · beta',
    );
    await windowsCatalog.close();

    const unpromoted = await open({ catalog: { ...projection(), promoted: false } });
    expect(await unpromoted.page.locator('[data-download-platform="windows"]').getAttribute('href')).toContain('.zip');
    // A Mac without an admitted catalog keeps the page's general guidance: no Mac file, so no Mac install steps.
    const generalNote = await unpromoted.page.locator('[data-platform-note]').textContent();
    expect(generalNote).toContain('Mac builds update automatically');
    const unpromotedSurface = await surface(unpromoted.page);
    await expectNoMacFallback(unpromoted.page, unpromotedSurface.links);
    expect(await unpromoted.page.locator('[data-qualified-downloads]').isHidden()).toBe(true);
    await unpromoted.close();
  }, 60_000);

  it('makes every Mac button a labelled DMG with no ZIP beside it and disk-image instructions', async () => {
    const { page, close } = await open();
    const host = page.locator('a[data-host-download="direct"]');
    expect(await host.textContent()).toBe('Download DMG for Apple silicon');
    expect(await host.getAttribute('href')).toBe(
      'https://downloads.tau.new/releases/desktop%400.2.0/Tau-macos-arm64.dmg',
    );
    expect(await page.locator('[data-mac-hero]').isVisible()).toBe(true);
    const read = async (selector: string) =>
      page.locator(selector).evaluateAll((links) =>
        links.map((link) => ({
          text: link.textContent.trim(),
          href: link.getAttribute('href'),
          // A visible accessible name matches its text: no stale ZIP aria-label survives the upgrade.
          ariaLabel: link.getAttribute('aria-label') ?? 'none',
          visible: link.checkVisibility(),
        })),
      );
    const base = 'https://downloads.tau.new/releases/desktop%400.2.0';
    const [apple, intel, appleZip, intelZip] = await Promise.all([
      read('a[data-download-platform="mac"]'),
      read('a[data-download-platform="macIntel"]'),
      read('[data-download-alternative="mac"]'),
      read('[data-download-alternative="macIntel"]'),
    ]);
    const visible = (text: string, href: string) => ({ text, href, ariaLabel: 'none', visible: true });
    expect(apple).toEqual([visible('Download DMG for Apple silicon', `${base}/Tau-macos-arm64.dmg`)]);
    expect(intel).toEqual([
      visible('Download DMG for Intel Mac', `${base}/Tau-macos-x64.dmg`),
      visible('Download DMG for Intel Mac', `${base}/Tau-macos-x64.dmg`),
    ]);
    // Both architectures have a DMG, so neither ZIP is offered: not beside a button, in a detail line or in the guide.
    expect(appleZip).toEqual([]);
    expect(intelZip).toEqual([]);
    const details = await page
      .locator('[data-download-detail="host"], [data-download-detail="mac"], [data-download-detail="macIntel"]')
      .evaluateAll((nodes) => nodes.map((node) => node.textContent));
    expect(details).toEqual([
      'Apple silicon · DMG installer',
      'Intel Mac · DMG installer',
      'Apple silicon · DMG installer',
      'Intel Mac · DMG installer',
    ]);
    expect(await macZips(page)).toEqual([]);
    const upgraded = await surface(page);
    expectTruthfulMacLabels(upgraded.links);
    // A qualified Intel DMG replaces the beta DMG line.
    expectIntelBeta(upgraded.links, false);
    const instructions = await page.locator('[data-install-instructions]').textContent();
    expect(instructions).toMatch(
      /Open the DMG to mount it, drag Tau to Applications, eject the disk image, then launch/u,
    );
    expect(await page.locator('[data-platform-note]').textContent()).toContain('Tau asks before restarting');
    await close();
  }, 60_000);

  it('upgrades only the Mac choices for a Mac-only staging catalog and keeps the staging note truthful', async () => {
    const { page, requests, before, close } = await open({ origin: 'https://taucad.dev', catalog: macOnlyStaging() });
    expect(requests).toEqual(['https://downloads.taucad.dev/latest/installers.json']);
    const after = await surface(page);
    expectTruthfulMacLabels(after.links);
    expect(await page.locator('a[data-host-download="direct"]').getAttribute('href')).toBe(
      'https://downloads.taucad.dev/releases/desktop-staging%400.1.0-staging.455/Tau-macos-arm64.dmg',
    );
    const others = (links: Surface['links']) =>
      links.filter((link) => /Windows|Linux/u.test(link.text) || /win32|linux/u.test(link.href));
    expect(others(after.links)).toEqual(others(before.links));
    const unchanged = await page
      .locator('[data-download-detail="windows"], [data-download-detail="linux"]')
      .evaluateAll((details) => details.map((detail) => detail.textContent));
    expect(unchanged).toEqual(['Windows x64 · ZIP download', 'Linux x64 · tar.gz download']);
    expect(await page.locator('[data-qualified-downloads] details').count()).toBe(2);
    const note = await page.locator('[data-platform-note]').textContent();
    expect(note).toContain('staging channel');
    expect(note).not.toMatch(/notari[sz]|without/iu);
    await close();
  }, 60_000);

  it('drops the Intel Mac entries when a staging catalog publishes only the Apple silicon DMG', async () => {
    const appleSilicon = macOnlyStaging();
    appleSilicon.routes = appleSilicon.routes.filter((route) => route.target === 'darwin-arm64');
    for (const route of appleSilicon.routes) {
      route.qualification = { ci: true, vm: 'pending', trust: 'release' };
    }
    const { page, close } = await open({ origin: 'https://taucad.dev', catalog: appleSilicon });
    const after = await surface(page);
    const visible = after.links.filter((link) => link.visible);
    expect(visible.filter((link) => !link.beta && /Intel Mac|macos-x64/u.test(`${link.text} ${link.href}`))).toEqual(
      [],
    );
    // Without a qualified Intel DMG the Intel beta DMG stays listed, served from the staging origin.
    expectIntelBeta(after.links, true);
    expect(visible.find((link) => link.beta)?.href).toBe('https://downloads.taucad.dev/latest/Tau-macos-x64.dmg');
    const apple = visible.filter((link) => link.text === 'Download DMG for Apple silicon');
    expect(apple.length).toBeGreaterThanOrEqual(2);
    for (const link of apple) {
      expect(link.href).toBe(
        'https://downloads.taucad.dev/releases/desktop-staging%400.1.0-staging.455/Tau-macos-arm64.dmg',
      );
    }
    // The Apple silicon DMG replaces its ZIP; Intel has no catalog DMG, so its only line is the beta DMG.
    expect(await macZips(page)).toEqual([]);
    expect(await page.locator('[data-qualified-downloads] details').count()).toBe(1);
    await close();
  }, 60_000);

  it('offers staging Mac DMGs admitted on CI evidence while saying clean-Mac install testing is pending', async () => {
    const pending = macOnlyStaging();
    for (const route of pending.routes) {
      route.qualification = { ci: true, vm: 'pending', trust: 'release' };
    }
    const { page, close } = await open({ origin: 'https://taucad.dev', catalog: pending });
    const after = await surface(page);
    expectTruthfulMacLabels(after.links);
    expect(await page.locator('a[data-host-download="direct"]').getAttribute('href')).toBe(
      'https://downloads.taucad.dev/releases/desktop-staging%400.1.0-staging.455/Tau-macos-arm64.dmg',
    );
    const details = await page
      .locator('[data-download-detail="host"], [data-download-detail="mac"], [data-download-detail="macIntel"]')
      .evaluateAll((nodes) => nodes.map((node) => node.textContent));
    expect(details.length).toBeGreaterThanOrEqual(3);
    for (const detail of details) {
      expect(detail).toMatch(/^(?:Apple silicon|Intel Mac) · DMG installer · clean-Mac install testing pending$/u);
    }
    expect(after.text).not.toMatch(/clean-Mac install (?:tested|passed|verified)|qualified/iu);
    await close();
  }, 60_000);

  it('offers production the same Mac DMG as staging while clean-Mac install testing is pending', async () => {
    const pending = projection();
    for (const route of pending.routes.filter(({ route }) => route === 'macos-zip')) {
      route.qualification = { ci: true, vm: 'pending', trust: 'release' };
    }
    const { page, requests, close } = await open({ catalog: pending });
    expect(requests).toHaveLength(1);
    const after = await surface(page);
    expectTruthfulMacLabels(after.links);
    expect(await page.locator('a[data-host-download="direct"]').getAttribute('href')).toBe(
      'https://downloads.tau.new/releases/desktop%400.2.0/Tau-macos-arm64.dmg',
    );
    expect(await page.locator('[data-download-detail="host"]').textContent()).toMatch(
      /^Apple silicon · DMG installer · clean-Mac install testing pending$/u,
    );
    expect(after.text).not.toMatch(/clean-Mac install (?:tested|passed|verified)/iu);
    await close();
  }, 60_000);

  it('should offer fresh staging visitors no Mac fallback after a catalog 404', async () => {
    const { page, requests, before, close } = await open({ origin: 'https://taucad.dev', catalog: 404 });
    try {
      expect(requests).toEqual(['https://downloads.taucad.dev/latest/installers.json']);
      const after = await surface(page);
      expect(after).toEqual(before);
      await expectNoMacFallback(page, after.links);
      expect(after.text).not.toContain('DMG');
      expect(await page.locator('[data-qualified-downloads]').isHidden()).toBe(true);
      expect(await page.locator('[data-install-instructions]').textContent()).not.toMatch(/ZIP|archive/u);
    } finally {
      await close();
    }
  }, 60_000);

  it.each([
    ['a failed request', 503],
    ['a network failure', 'network-failure'],
    ['malformed JSON', '{"schemaVersion":1,'],
    // Valid and qualified, but past the 64 KiB bound: only the size limit rejects it.
    ['an oversized catalog', `${JSON.stringify(macOnlyStaging())}${' '.repeat(70_000)}`],
    ['a catalog for another channel', projection()],
    [
      'an unqualified Mac route',
      {
        ...macOnlyStaging(),
        routes: [{ ...macOnlyStaging().routes[0]!, qualification: { ci: true, vm: false, trust: 'release' } }],
      },
    ],
  ])(
    'offers no Mac fallback after %s',
    async (_name, catalog) => {
      const { page, requests, before, close } = await open({ origin: 'https://taucad.dev', catalog });
      expect(requests).toHaveLength(1);
      const after = await surface(page);
      expect(after).toEqual(before);
      await expectNoMacFallback(page, after.links);
      expect(after.text).not.toContain('DMG');
      expect(await page.locator('[data-qualified-downloads]').isHidden()).toBe(true);
      await close();
    },
    60_000,
  );

  it('fits a phone screen with every Mac choice readable', async () => {
    const { page, close } = await open({ viewport: { width: 390, height: 844 } });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const selectors = [
      'a[data-host-download="direct"]',
      '[data-mac-hero] a[data-download-platform="macIntel"]',
      '#downloads a[data-download-platform="mac"]',
      '#downloads a[data-download-platform="macIntel"]',
    ];
    const boxes = await page.evaluate(
      (list) =>
        list.map((selector) => {
          const node = document.querySelector(selector);
          const rect = node?.getBoundingClientRect();
          return {
            selector,
            visible: node?.checkVisibility() ?? false,
            inside: rect !== undefined && rect.left >= 0 && rect.right <= innerWidth && rect.width > 0,
            // Labels wrap rather than clip.
            unclipped: node !== null && node.scrollWidth <= node.clientWidth + 1,
          };
        }),
      selectors,
    );
    expect(boxes).toEqual(selectors.map((selector) => ({ selector, visible: true, inside: true, unclipped: true })));
    await close();
  }, 60_000);

  it('reaches every Mac DMG by keyboard, and no Mac ZIP, and downloads the focused DMG with Enter', async () => {
    const { page, close } = await open();
    const reached: string[] = [];
    for (let step = 0; step < 40; step += 1) {
      // oxlint-disable-next-line no-await-in-loop -- Tab order is sequential by definition.
      await page.keyboard.press('Tab');
      // oxlint-disable-next-line no-await-in-loop -- Read each focus stop before moving on.
      const href = await page.evaluate(() =>
        document.activeElement instanceof HTMLAnchorElement ? document.activeElement.href : '',
      );
      reached.push(href);
    }
    const base = 'https://downloads.tau.new/releases/desktop%400.2.0';
    for (const file of ['Tau-macos-arm64.dmg', 'Tau-macos-x64.dmg']) {
      expect(reached).toContain(`${base}/${file}`);
    }
    expect(reached.filter((href) => /\/Tau-macos-[^/]+\.zip$/u.test(href))).toEqual([]);
    await page.route(`${base}/*`, async (route) =>
      route.fulfill({
        body: 'disk image',
        headers: {
          'Content-Type': 'application/x-apple-diskimage',
          'Content-Disposition': 'attachment; filename="Tau-macos-arm64.dmg"',
        },
      }),
    );
    await page.locator('a[data-host-download="direct"]').focus();
    const [downloaded] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
    expect(downloaded.url()).toBe(`${base}/Tau-macos-arm64.dmg`);
    expect(downloaded.suggestedFilename()).toBe('Tau-macos-arm64.dmg');
    await close();
  }, 60_000);

  /** The live composed catalog a channel served on 2026-11-27. */
  const live = (channel: 'staging' | 'production') =>
    JSON.parse(readFileSync(new URL(`fixtures/installers-${channel}.json`, import.meta.url), 'utf8')) as {
      platforms: Array<{
        lane: string;
        catalog: { tag: string; routes: Array<{ route: string; artifacts: Array<{ kind: string; sha256: string }> }> };
      }>;
    };

  it.each([
    ['https://taucad.dev', 'staging', 'https://downloads.taucad.dev/releases/desktop-staging%400.2.0-staging.1180'],
    ['https://tau.new', 'production', 'https://downloads.tau.new/releases/desktop%400.4.0'],
  ] as const)(
    'offers the Apple silicon DMG with the quiet Intel line from the live %s catalog',
    async (origin, channel, base) => {
      const { page, close } = await open({ origin, catalog: live(channel), viewport: { width: 390, height: 844 } });
      const dmg = `${base}/Tau-macos-arm64.dmg`;
      expect(await page.locator('a[data-host-download="direct"]').getAttribute('href')).toBe(dmg);
      const apple = page.locator('#downloads a[data-download-platform="mac"]');
      expect(await apple.textContent()).toBe('Download DMG for Apple silicon');
      expect(await apple.getAttribute('href')).toBe(dmg);
      expect(await apple.isVisible()).toBe(true);
      // The Intel beta is one small line directly under the Apple silicon entry: never the host download.
      const line = page.locator('#downloads [data-mac-route="mac"] + [data-beta-route="macIntel"]');
      expect(await line.isVisible()).toBe(true);
      const lineText = await line.textContent();
      expect(lineText?.replaceAll(/\s+/gu, ' ').trim()).toBe('Intel Mac? Download the Intel beta DMG Beta');
      expect(await line.locator('a').getAttribute('href')).toBe(
        `${origin.replace('https://', 'https://downloads.')}/latest/Tau-macos-x64.dmg`,
      );
      expect(await page.locator('a[data-host-download="direct"]').textContent()).not.toMatch(/Intel/u);
      expect(await page.locator('#downloads [data-mac-route="macIntel"]').isVisible()).toBe(false);
      expect(await page.locator('[data-mac-hero]').isVisible()).toBe(false);
      // The live Mac lane publishes the Apple silicon DMG, so its ZIP is not offered anywhere on the page.
      expect(await macZips(page)).toEqual([]);
      const fits = await line.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return rect.left >= 0 && rect.right <= innerWidth && node.scrollWidth <= node.clientWidth + 1;
      });
      expect(fits).toBe(true);
      // The live AppImage lane is admitted too: its image and both managed APT packages are listed.
      const portable = page.locator('[data-qualified-downloads] details').filter({ hasText: 'Linux portable' });
      expect(await portable.locator('a[href$=".AppImage"]').count()).toBe(1);
      expect(await portable.locator('a[href$="_amd64.deb"]').count()).toBe(2);
      expect(await page.locator('[data-download-platform="linux"]').getAttribute('href')).toBe(
        '/download/#linux-installation',
      );
      await close();
    },
    60_000,
  );

  it('keeps the Apple silicon DMG when the Linux lane fails admission, and Linux keeps its archive', async () => {
    const catalog = live('staging');
    const linux = catalog.platforms.find(({ lane }) => lane === 'linux')!.catalog;
    const appImage = linux.routes.find(({ route }) => route === 'linux-appimage')!;
    // The route shape the page admitted before the 2026-11-16 Linux promotions.
    appImage.artifacts = appImage.artifacts.filter(({ kind }) => kind === 'linux-appimage' || kind === 'linux-tar');
    const { page, before, close } = await open({ origin: 'https://taucad.dev', catalog });
    const apple = page.locator('#downloads a[data-download-platform="mac"]');
    expect(await apple.isVisible()).toBe(true);
    expect(await apple.getAttribute('href')).toBe(
      'https://downloads.taucad.dev/releases/desktop-staging%400.2.0-staging.1180/Tau-macos-arm64.dmg',
    );
    const linuxLinks = (links: Surface['links']) => links.filter((link) => /Linux|linux/u.test(link.text + link.href));
    const after = await surface(page);
    expect(linuxLinks(after.links)).toEqual(linuxLinks(before.links));
    expect(await page.locator('[data-download-platform="linux"]').getAttribute('href')).toBe(
      'https://downloads.taucad.dev/latest/Tau-linux-x64.tar.gz',
    );
    expect(await page.locator('[data-qualified-downloads] details').count()).toBe(1);
    await close();
  }, 60_000);

  it.each([
    { status: 200, text: 'Download the Intel beta DMG', file: 'Tau-macos-x64.dmg', zips: [] },
    { status: 404, text: 'Download the Intel beta ZIP', file: 'Tau-macos-x64.zip', zips: ['x64'] },
  ])(
    'probes the channel Intel beta DMG once and keeps the line truthful after a $status',
    async ({ status, text, file, zips }) => {
      const { page, probes, close } = await open({
        origin: 'https://taucad.dev',
        catalog: live('staging'),
        betaDmg: status,
      });
      expect(probes).toEqual(['HEAD https://downloads.taucad.dev/latest/Tau-macos-x64.dmg']);
      const link = page.locator('a[data-download-beta="macIntel"]');
      expect(await link.textContent()).toBe(text);
      expect(await link.getAttribute('href')).toBe(`https://downloads.taucad.dev/latest/${file}`);
      expect(await link.isVisible()).toBe(true);
      // With the live Apple silicon DMG admitted, the only Mac ZIP is the Intel fallback, and only without an Intel DMG.
      expect(await macZips(page)).toEqual(zips);
      await close();
    },
    60_000,
  );
});
