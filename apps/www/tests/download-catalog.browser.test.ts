import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import tailwindcss from '@tailwindcss/vite';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { createServer } from 'vite';
import { content as download } from '#app/routes/download.js';
import { loadPlaywright } from '#tools/tooling.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { projection } from '#www/download-catalog.fixture.js';
import { aptCommands, bannedPageWords } from '#www/downloads.js';
import { clearDownloadChannelCache, readDownloadChannel } from '#app/download.server.js';
import type { DownloadChannelState, Fetcher } from '#www/installer-catalog.js';

// Driver types come through the tooling boundary, which owns the only runtime driver import.
type Browser = Awaited<ReturnType<Awaited<ReturnType<typeof loadPlaywright>>['chromium']['launch']>>;
type Page = Awaited<ReturnType<Browser['newPage']>>;
type Locator = ReturnType<Page['locator']>;

/** A fixture APT signing key fingerprint, in the published source file's comment line. */
const aptKey = '0123456789ABCDEF0123456789ABCDEF01234567';

/**
 * @param locator - One element.
 * @returns Its text as a reader sees it: whitespace collapsed and trimmed.
 */
const read = async (locator: Locator): Promise<string> => {
  const value = await locator.textContent();
  return (value ?? '').replaceAll(/\s+/gu, ' ').trim();
};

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
    const css = (await server.ssrLoadModule('/src/site.css?inline')) as {
      default: string;
    };
    return css.default;
  } finally {
    await server.close();
  }
};

/** The browser entry: hydrate the server's markup with the page's own component, as the site's hydration does. */
const hydrationEntry = `
import { createElement } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { DownloadContent } from './src/download-page.tsx';
const root = document.getElementById('root');
const render = (state) => createElement(MemoryRouter, null, createElement(DownloadContent, { state }));
const app = hydrateRoot(root, render(JSON.parse(root.dataset.state)));
// A later loader result on the same mount, as a revalidation delivers it.
globalThis.renderDownloads = (state) => app.render(render(state));
`;

/** A separately qualified Mac-only staging catalog, as the Mac-only publisher writes it. */
const macOnlyStaging = () => {
  const value = projection();
  return {
    ...value,
    tag: 'desktop-staging@0.1.0-staging.455',
    version: '1.4.55',
    channel: 'staging',
    routes: value.routes.slice(0, 1),
  };
};

/** The live composed catalog a channel served on 2026-11-27. */
const live = (channel: 'staging' | 'production') =>
  JSON.parse(readFileSync(new URL(`fixtures/installers-${channel}.json`, import.meta.url), 'utf8')) as {
    platforms: Array<{
      lane: string;
      catalog: {
        tag: string;
        version: string;
        routes: Array<{
          route: string;
          artifacts: Array<{ kind: string; sha256: string; size: number }>;
        }>;
      };
    }>;
  };

/** Browser hints for one visitor. */
const hosts = {
  mac: { platform: 'MacIntel', hint: 'macOS' },
  windows: { platform: 'Win32', hint: 'Windows' },
  linux: { platform: 'Linux x86_64', hint: 'Linux' },
  iphone: { platform: 'iPhone', hint: '', mobile: true },
} as const;

type Visit = {
  readonly origin?: 'https://tau.new' | 'https://taucad.dev';
  readonly enabled?: boolean;
  readonly host?: keyof typeof hosts;
  /** The CPU family Chromium's Client Hints report; unset, the browser does not say (Safari, Firefox). */
  readonly architecture?: 'arm' | 'x86';
  readonly viewport?: { width: number; height: number };
  /** The catalog response: a JSON value, raw text, an HTTP status or a network failure. */
  readonly catalog?: unknown;
  /** The channel's Intel beta DMG probe status; unset, the probe cannot reach the downloads origin. */
  readonly betaDmg?: number;
  /** The channel's APT source file status; unset, 404. */
  readonly aptSources?: number;
  readonly hash?: string;
  /** The channel the server read, when it differs from the one the page is served on. */
  readonly serverChannel?: 'staging' | 'production';
  /** `false` opens the server's markup with scripts disabled, as a visitor without JavaScript sees it. */
  readonly javaScript?: false;
};

describe('download page in a browser', () => {
  let browser: Browser;
  let script: string;
  let css: string;
  /**
   * The server's render: the state the route loader reads and the markup it produces from it.
   * @param state - What the server read from the channel.
   * @returns The body, with the state the client hydrates from.
   */
  const markup = (state: DownloadChannelState): string =>
    `<body><div id="root" data-state="${JSON.stringify(state).replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">${renderToString(
      createElement(MemoryRouter, null, download(state)),
    )}</div></body>`;

  beforeAll(async () => {
    const bundle = await build({
      stdin: { contents: hydrationEntry, resolveDir: appRoot, loader: 'tsx' },
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"production"' },
      logLevel: 'silent',
    });
    script = bundle.outputFiles[0]!.text;
    css = await compileSiteCss();
    const { chromium } = await loadPlaywright();
    browser = await chromium.launch({ channel: 'chromium', headless: true });
  }, 120_000);
  afterAll(async () => {
    await browser.close();
  });

  /**
   * Open a fresh browser session on the download page, hydrate it and wait until it applies the visitor's view.
   * @param visit - Host, configuration and catalog response for this session.
   * @returns The page, the catalog requests and the Intel probes it made, and the page's errors.
   */
  const open = async (visit: Visit = {}) => {
    const origin = visit.origin ?? 'https://tau.new';
    const enabled = visit.enabled ?? true;
    const serverChannel = visit.serverChannel ?? (origin === 'https://taucad.dev' ? 'staging' : 'production');
    const downloads = serverChannel === 'staging' ? 'https://downloads.taucad.dev' : 'https://downloads.tau.new';
    const context = await browser.newContext({
      viewport: visit.viewport ?? { width: 1280, height: 900 },
      ...(visit.javaScript === false ? { javaScriptEnabled: false } : {}),
    });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin,
    });
    const host = hosts[visit.host ?? 'mac'];
    await context.addInitScript(
      ({ platform, hint, mobile, architecture }) => {
        Object.defineProperty(navigator, 'userAgentData', {
          value: {
            platform: hint,
            mobile,
            getHighEntropyValues: async () => (architecture ? { architecture } : {}),
          },
        });
        Object.defineProperty(navigator, 'platform', { value: platform });
      },
      { ...host, mobile: 'mobile' in host, architecture: visit.architecture },
    );
    // The server's read of the downloads origin, as the route loader makes it.
    const requests: string[] = [];
    const probes: string[] = [];
    const fetcher: Fetcher = async (url, init) => {
      const method = init.method ?? 'GET';
      if (url === `${downloads}/latest/installers.json`) {
        requests.push(url);
        const { catalog } = visit;
        if (catalog === 'network-failure') {
          throw new TypeError('fetch failed');
        }
        return typeof catalog === 'number'
          ? new Response('unavailable', { status: catalog })
          : new Response(typeof catalog === 'string' ? catalog : JSON.stringify(catalog ?? projection()));
      }
      if (url === `${downloads}/latest/Tau-macos-x64.dmg` && visit.betaDmg !== undefined) {
        probes.push(`${method} ${url}`);
        return new Response(undefined, { status: visit.betaDmg });
      }
      if (url.startsWith(`${downloads}/apt/`)) {
        // The comment line `writeDesktopAptSources` writes (#3034), which the page reads the fingerprint from.
        return visit.aptSources === 200
          ? new Response(
              `# Tau production APT repository. Signed-By holds its public key, primary fingerprint ${aptKey}.\nTypes: deb\n`,
            )
          : new Response(undefined, { status: visit.aptSources ?? 404 });
      }
      throw new TypeError('fetch failed');
    };
    clearDownloadChannelCache();
    const state = await readDownloadChannel({
      channel: serverChannel,
      isEnabled: enabled,
      fetcher,
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', async (route) => route.abort());
    await page.route(`${origin}/download/`, async (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="en"><head><style>${css}</style></head>${markup(state)}</html>`,
      }),
    );
    await page.goto(`${origin}/download/${visit.hash ?? ''}`);
    if (visit.javaScript !== false) {
      await page.addScriptTag({ content: script });
      await page.locator('[data-download-state="settled"]').waitFor();
    }
    return {
      page,
      requests,
      probes,
      errors,
      close: async () => context.close(),
    };
  };

  /** Every link a visitor can follow, with where it goes and whether it shows. */
  const links = async (page: Page) =>
    page.locator('a').evaluateAll((anchors) =>
      anchors.map((anchor) => ({
        text: anchor.textContent.trim(),
        href: (anchor as HTMLAnchorElement).href,
        visible: anchor.checkVisibility(),
      })),
    );
  const text = async (page: Page): Promise<string> => read(page.locator('body'));
  const hero = (page: Page) => page.locator('.download-hero');
  const disclosures = async (page: Page) =>
    page
      .locator('.installer-guide details')
      .evaluateAll((nodes) =>
        nodes.map((node) => [(node as HTMLElement).dataset['platformReference'], node.hasAttribute('open')]),
      );
  const macZips = async (page: Page): Promise<string[]> => {
    const all = await links(page);
    return all.flatMap((link) => /\/Tau-macos-(arm64|x64)\.zip$/u.exec(new URL(link.href).pathname)?.slice(1) ?? []);
  };
  const base = 'https://downloads.tau.new/releases/desktop%400.2.0';
  /** Every platform promoted, each lane its own catalog, as production composes them; Intel is outside the catalog. */
  const appleSiliconOnly = () => {
    const value = projection();
    const lane = (targets: readonly string[]) => ({
      ...value,
      routes: value.routes.filter((route) => targets.includes(`${route.route}:${route.target}`)),
    });
    return {
      schemaVersion: 2,
      channel: 'production',
      promoted: true,
      platforms: [
        { lane: 'macos', catalog: lane(['macos-zip:darwin-arm64']) },
        { lane: 'windows', catalog: lane(['windows-nsis:win32-x64']) },
        {
          lane: 'linux',
          catalog: lane(['linux-apt:linux-x64', 'linux-appimage:linux-x64']),
        },
      ],
    };
  };

  it.each([
    ['mac', 'Download for Mac with Apple silicon', 'Install on Mac'],
    ['windows', 'Download for Windows', 'Install on Windows'],
    ['linux', 'Download for Linux', 'Install on Linux'],
    ['iphone', 'Choose your platform ↓', 'Tau Desktop runs on Mac, Windows and Linux'],
  ] as const)(
    'gives a %s visitor one action, its steps and three closed sections',
    async (host, action, heading) => {
      const { page, errors, close } = await open({
        host,
        catalog: appleSiliconOnly(),
      });
      expect(await page.getByRole('heading', { level: 1 }).allTextContents()).toEqual(['Download Tau']);
      const primary = hero(page).locator('a[data-host-download="direct"]');
      expect(await read(primary)).toBe(action);
      expect(
        await page
          .getByRole('link', { name: action.replace(' ↓', '') })
          .first()
          .isVisible(),
      ).toBe(true);
      expect(await page.locator('.download-grid h2').first().textContent()).toBe(heading);
      expect(await disclosures(page)).toEqual([
        ['mac', false],
        ['windows', false],
        ['linux', false],
      ]);
      const body = await text(page);
      for (const word of bannedPageWords) {
        expect(body).not.toContain(word);
      }
      expect(body).not.toMatch(/apt install|sources\.list|with APT|\{publisher\}|\{40-character/u);
      expect(errors).toEqual([]);
      await close();
    },
    60_000,
  );

  it('offers a Mac the Apple silicon DMG with its facts line and the Intel line under it, and no Mac ZIP', async () => {
    const { page, requests, close } = await open({
      catalog: appleSiliconOnly(),
    });
    expect(requests).toHaveLength(1);
    const primary = hero(page).locator('a[data-host-download="direct"]');
    expect(await primary.getAttribute('href')).toBe(`${base}/Tau-macos-arm64.dmg`);
    expect(await hero(page).locator('p.fine').first().textContent()).toBe('Version 0.2.0 · macOS 13 or later · 0 MB');
    // The Intel line is in the hero and in the list, each one quiet Beta-badged line.
    const intel = page.locator('[data-beta-route="macIntel"]');
    expect(await intel.count()).toBe(2);
    for (const line of await intel.all()) {
      // oxlint-disable-next-line no-await-in-loop -- Two lines, read in order.
      expect(await read(line)).toBe('Intel Mac? Download the Intel beta DMG Beta');
    }
    expect(await page.locator('#downloads [data-download-platform="mac"]').getAttribute('href')).toBe(
      `${base}/Tau-macos-arm64.dmg`,
    );
    expect(await page.locator('[data-platform-entry="mac"] .download-help').textContent()).toContain(
      '“Chip” means Apple silicon',
    );
    expect(await page.locator('.install-steps').first().locator('li').allTextContents()).toEqual([
      'Open the downloaded DMG.',
      'Drag Tau to Applications.',
      'Open Tau from Applications and sign in.',
    ]);
    expect(await macZips(page)).toEqual([]);
    // Each DMG link says nothing about a file format it does not serve.
    for (const link of await links(page)) {
      if (/DMG/u.test(link.text)) {
        expect(new URL(link.href).pathname).toMatch(/\.dmg$/u);
      }
    }
    await close();
  }, 60_000);

  it('leads with the Intel beta when Chromium reports an Intel Mac', async () => {
    const { page, close } = await open({
      catalog: appleSiliconOnly(),
      architecture: 'x86',
    });
    const primary = hero(page).locator('a[data-host-download="direct"]');
    expect(await primary.textContent()).toBe('Download for Intel Mac');
    expect(await primary.getAttribute('href')).toBe('https://downloads.tau.new/latest/Tau-macos-x64.dmg');
    expect(await hero(page).locator('[data-slot="badge"]').first().textContent()).toBe('Beta');
    expect(await read(hero(page).locator('.download-variant'))).toBe(
      'Apple silicon? Download for Mac with Apple silicon',
    );
    // The platform list is unchanged by detection.
    expect(await page.locator('#downloads [data-download-platform="mac"]').textContent()).toBe(
      'Download for Mac with Apple silicon',
    );
    await close();
  }, 60_000);

  it('offers Windows the installer with what the visitor will meet, and Linux the AppImage until APT is published', async () => {
    const windows = await open({
      host: 'windows',
      catalog: appleSiliconOnly(),
    });
    expect(await hero(windows.page).locator('a[data-host-download="direct"]').getAttribute('href')).toBe(
      `${base}/Tau-win32-x64.exe`,
    );
    // The installer opens Tau when it finishes.
    expect(await windows.page.locator('.download-grid .install-steps li').last().textContent()).toBe(
      'Tau opens when the install finishes. Sign in.',
    );
    expect(await windows.page.locator('.install-notes dt').allTextContents()).toEqual([
      'If Windows shows “Windows protected your PC”',
      'One administrator prompt, later',
      'Update',
    ]);
    // The publisher's display name is unconfirmed, so the note does not name one.
    expect(await windows.page.locator('.install-notes').textContent()).not.toContain('publisher');
    await windows.close();

    const linux = await open({ host: 'linux', catalog: appleSiliconOnly() });
    expect(await hero(linux.page).locator('a[data-host-download="direct"]').getAttribute('href')).toBe(
      `${base}/Tau-linux-x64.AppImage`,
    );
    expect(await hero(linux.page).locator('p.fine').first().textContent()).toBe(
      'Version 0.2.0 · x64 · AppImage · 0 MB',
    );
    expect(await linux.page.locator('a[href$=".deb"]').count()).toBe(0);
    await linux.close();
  }, 60_000);

  it('opens a platform section from a link or the address, and copies its commands by keyboard', async () => {
    const { page, close } = await open({
      host: 'linux',
      catalog: appleSiliconOnly(),
      hash: '#linux',
    });
    expect(await disclosures(page)).toEqual([
      ['mac', false],
      ['windows', false],
      ['linux', true],
    ]);
    await page.evaluate(() => {
      const link = document.createElement('a');
      link.href = '#windows';
      link.textContent = 'Windows section';
      document.body.append(link);
    });
    await page.getByRole('link', { name: 'Windows section' }).click();
    expect(await page.locator('details[data-platform-reference="windows"]').getAttribute('open')).not.toBeNull();
    const commands = page.locator(
      'details[data-platform-reference="linux"] pre[aria-label="AppImage, for other distributions"]',
    );
    expect(await commands.textContent()).toBe('chmod +x Tau-linux-x64.AppImage\n./Tau-linux-x64.AppImage');
    await commands.focus();
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Copy commands');
    await page.keyboard.press('Enter');
    await expect
      .poll(async () => page.evaluate(async () => navigator.clipboard.readText()))
      .toBe('chmod +x Tau-linux-x64.AppImage\n./Tau-linux-x64.AppImage');
    await close();
  }, 60_000);

  it('gives Linux the APT commands once the channel publishes its source file, and links other visitors to them', async () => {
    const linux = await open({ host: 'linux', catalog: appleSiliconOnly(), aptSources: 200 });
    const block = hero(linux.page).locator('pre[aria-label="Install with APT"]');
    expect(await block.textContent()).toBe(aptCommands('production'));
    expect(await block.textContent()).toBe(
      [
        'wget -qO /tmp/tau.sources https://downloads.tau.new/apt/tau.sources &&',
        '  sudo install -m 644 /tmp/tau.sources /etc/apt/sources.list.d/ &&',
        '  sudo apt update && sudo apt install tau',
      ].join('\n'),
    );
    await block.focus();
    await linux.page.keyboard.press('Tab');
    expect(await linux.page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? undefined)).toBe(
      'Copy commands',
    );
    await linux.page.keyboard.press('Enter');
    await expect
      .poll(async () => linux.page.evaluate(async () => navigator.clipboard.readText()))
      .toBe(aptCommands('production'));
    expect(await read(linux.page.locator('.download-grid .install-steps'))).toContain(
      'Copy the commands and paste them into a terminal.',
    );
    await linux.close();

    const mac = await open({ host: 'mac', catalog: appleSiliconOnly(), aptSources: 200 });
    await mac.page.getByRole('link', { name: 'Install on Linux with APT' }).click();
    expect(await mac.page.locator('details[data-platform-reference="linux"]').getAttribute('open')).not.toBeNull();
    expect(
      await mac.page.locator('details[data-platform-reference="linux"] pre[aria-label="Install with APT"]').isVisible(),
    ).toBe(true);
    expect(await read(mac.page.locator('details[data-platform-reference="linux"]'))).toContain(
      `Key fingerprint: ${aptKey}`,
    );
    await mac.close();
  }, 60_000);

  it('opens the section a #linux link names without JavaScript', async () => {
    const { page, close } = await open({
      host: 'mac',
      catalog: appleSiliconOnly(),
      aptSources: 200,
      javaScript: false,
    });
    expect(await page.locator('details[data-platform-reference="linux"]').getAttribute('open')).toBeNull();
    await page.locator('#downloads a[href="#linux"]').click();
    await expect
      .poll(async () => page.locator('details[data-platform-reference="linux"]').getAttribute('open'))
      .not.toBeNull();
    expect(await page.locator('details[open]').count()).toBe(1);
    await close();
  }, 60_000);

  it('ignores a malformed fragment and still applies the visitor', async () => {
    const { page, errors, close } = await open({ host: 'windows', catalog: appleSiliconOnly(), hash: '#%' });
    expect(await hero(page).locator('a[data-host-download="direct"]').textContent()).toContain('Download for Windows');
    expect(await page.locator('details[open]').count()).toBe(0);
    expect(errors).toEqual([]);
    await close();
  }, 60_000);

  it('follows a later loader result on the same mount', async () => {
    const { page, close } = await open({ host: 'mac', catalog: appleSiliconOnly() });
    expect(await page.locator('a[data-download-platform="mac"]').count()).toBeGreaterThan(0);
    const withdrawn: DownloadChannelState = {
      channel: 'production',
      catalog: 'failed',
      hasIntelDmg: false,
      hasAptSources: false,
      aptFingerprint: undefined,
    };
    await page.evaluate((state) => {
      (globalThis as unknown as { renderDownloads: (value: unknown) => void }).renderDownloads(state);
    }, withdrawn);
    await page.locator('[data-download-state="settled"]').waitFor();
    await expect.poll(async () => page.locator('a[data-download-platform="mac"]').count()).toBe(0);
    expect(await page.getByRole('alert').first().textContent()).toBe('Couldn’t load the Mac download.');
    await close();
  }, 60_000);

  it('drops what the server read for another channel than the page is on', async () => {
    // The server read production, which publishes its APT source file; the page is on staging, whose files the
    // browser cannot reach here, so nothing production published is offered.
    const { page, close } = await open({
      host: 'linux',
      origin: 'https://taucad.dev',
      serverChannel: 'production',
      catalog: appleSiliconOnly(),
      aptSources: 200,
    });
    await expect.poll(async () => page.locator('pre[aria-label="Install with APT"]').count()).toBe(0);
    expect(await text(page)).not.toContain(aptKey);
    const followed = await links(page);
    expect(followed.filter(({ href }) => href.startsWith('https://downloads.tau.new/'))).toEqual([]);
    await close();
  }, 60_000);

  it('keeps the catalog off by default, with no Mac file and nothing to retry', async () => {
    const { page, requests, close } = await open({ enabled: false });
    expect(requests).toHaveLength(0);
    expect(await read(hero(page).locator('a[data-host-download="direct"]'))).toBe('Choose your platform ↓');
    expect(await page.getByRole('button', { name: 'Try again' }).count()).toBe(0);
    const all = await links(page);
    expect(all.filter((link) => /macos/u.test(link.href)).map((link) => new URL(link.href).pathname)).toEqual([
      '/latest/Tau-macos-x64.dmg',
      '/latest/Tau-macos-x64.dmg',
    ]);
    expect(await page.locator('#downloads [data-download-platform="windows"]').getAttribute('href')).toBe(
      'https://downloads.tau.new/latest/Tau-win32-x64.zip',
    );
    await close();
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
        routes: [
          {
            ...macOnlyStaging().routes[0]!,
            qualification: { ci: true, vm: false, trust: 'release' },
          },
        ],
      },
    ],
  ])(
    'says the Mac download could not be loaded after %s, and keeps Windows and Linux on their archives',
    async (_name, catalog) => {
      const { page, requests, close } = await open({
        origin: 'https://taucad.dev',
        catalog,
      });
      expect(requests).toHaveLength(1);
      expect(await page.getByRole('alert').textContent()).toBe('Couldn’t load the Mac download.');
      expect(await page.getByRole('button', { name: 'Try again' }).isEnabled()).toBe(true);
      expect(await page.getByRole('link', { name: 'All releases on GitHub' }).isVisible()).toBe(true);
      expect(await macZips(page)).toEqual([]);
      expect(await page.locator('#downloads [data-download-platform="windows"]').getAttribute('href')).toBe(
        'https://downloads.taucad.dev/latest/Tau-win32-x64.zip',
      );
      expect(await page.locator('#downloads [data-download-platform="linux"]').getAttribute('href')).toBe(
        'https://downloads.taucad.dev/latest/Tau-linux-x64.tar.gz',
      );
      expect(await page.locator('[data-platform-entry="mac"] [data-beta-route="macIntel"]').isVisible()).toBe(true);
      await close();
    },
    60_000,
  );

  it('retries a failed catalog: busy while it runs, then the download, focused', async () => {
    const { page, close } = await open({
      origin: 'https://taucad.dev',
      catalog: 503,
    });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.unroute('https://downloads.taucad.dev/latest/installers.json');
    await page.route('https://downloads.taucad.dev/latest/installers.json', async (route) => {
      await held;
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(macOnlyStaging()),
        headers: { 'Access-Control-Allow-Origin': 'https://taucad.dev' },
      });
    });
    const retry = page.getByRole('button', { name: 'Try again' });
    await retry.click();
    expect(await retry.getAttribute('aria-busy')).toBe('true');
    expect(await retry.isDisabled()).toBe(true);
    release();
    const primary = hero(page).locator('a[data-host-download="direct"]');
    await primary.waitFor();
    expect(await primary.getAttribute('href')).toBe(
      'https://downloads.taucad.dev/releases/desktop-staging%400.1.0-staging.455/Tau-macos-arm64.dmg',
    );
    await expect
      .poll(async () =>
        page.evaluate(() =>
          document.activeElement instanceof HTMLElement ? document.activeElement.dataset['hostDownload'] : undefined,
        ),
      )
      .toBe('direct');
    await close();
  }, 60_000);

  it('keeps a failed retry on the message', async () => {
    const { page, close } = await open({
      origin: 'https://taucad.dev',
      catalog: 503,
    });
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(async () => page.getByRole('button', { name: 'Try again' }).isEnabled()).toBe(true);
    expect(await page.getByRole('alert').textContent()).toBe('Couldn’t load the Mac download.');
    await close();
  }, 60_000);

  it('upgrades only the Mac entry for a Mac-only staging catalog and gives the staging update note', async () => {
    const { page, requests, close } = await open({
      origin: 'https://taucad.dev',
      catalog: macOnlyStaging(),
    });
    expect(requests).toEqual(['https://downloads.taucad.dev/latest/installers.json']);
    expect(await hero(page).locator('a[data-host-download="direct"]').getAttribute('href')).toBe(
      'https://downloads.taucad.dev/releases/desktop-staging%400.1.0-staging.455/Tau-macos-arm64.dmg',
    );
    expect(await hero(page).locator('p.fine').first().textContent()).toMatch(/^Version 1\.4\.55 · macOS 13 or later/u);
    expect(await page.locator('[data-platform-entry="windows"] p.fine').textContent()).toBe('Windows 11, 64-bit · ZIP');
    expect(await page.locator('[data-platform-entry="linux"] p.fine').textContent()).toBe('x64 · tar.gz');
    const note = await page.locator('.install-notes dd').textContent();
    expect(note).toContain('staging channel');
    expect(note).not.toMatch(/notari[sz]|without/iu);
    await close();
  }, 60_000);

  it.each([
    ['https://taucad.dev', 'staging', 'https://downloads.taucad.dev/releases/desktop-staging%400.2.0-staging.1180'],
    ['https://tau.new', 'production', 'https://downloads.tau.new/releases/desktop%400.4.0'],
  ] as const)(
    'offers the Apple silicon DMG with the quiet Intel line from the live %s catalog',
    async (origin, channel, macBase) => {
      const catalog = live(channel);
      const { page, close } = await open({
        origin,
        catalog,
        viewport: { width: 390, height: 844 },
      });
      const dmg = `${macBase}/Tau-macos-arm64.dmg`;
      expect(await hero(page).locator('a[data-host-download="direct"]').getAttribute('href')).toBe(dmg);
      const apple = page.locator('#downloads a[data-download-platform="mac"]');
      expect(await apple.textContent()).toBe('Download for Mac with Apple silicon');
      expect(await apple.getAttribute('href')).toBe(dmg);
      const line = page.locator('[data-platform-entry="mac"] [data-beta-route="macIntel"]');
      expect(await read(line)).toBe('Intel Mac? Download the Intel beta DMG Beta');
      expect(await line.locator('a').getAttribute('href')).toBe(
        `${origin.replace('https://', 'https://downloads.')}/latest/Tau-macos-x64.dmg`,
      );
      expect(await macZips(page)).toEqual([]);
      // Each platform's version is its own lane's.
      const version = (lane: string) => catalog.platforms.find((platform) => platform.lane === lane)!.catalog.version;
      expect(await page.locator('[data-platform-entry="mac"] p.fine').first().textContent()).toContain(
        `Version ${version('macos')}`,
      );
      expect(await page.locator('[data-platform-entry="linux"] p.fine').first().textContent()).toContain(
        `Version ${version('linux')}`,
      );
      // The AppImage's digest is shown in the Linux section; its package files are not.
      const appImage = catalog.platforms
        .find((platform) => platform.lane === 'linux')!
        .catalog.routes.find((route) => route.route === 'linux-appimage')!
        .artifacts.find((artifact) => artifact.kind === 'linux-appimage')!;
      expect(await page.locator('details[data-platform-reference="linux"] .digest').textContent()).toBe(
        appImage.sha256,
      );
      expect(await page.locator('a[href$=".deb"]').count()).toBe(0);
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
    const { page, close } = await open({
      origin: 'https://taucad.dev',
      catalog,
    });
    expect(await page.locator('#downloads a[data-download-platform="mac"]').getAttribute('href')).toBe(
      'https://downloads.taucad.dev/releases/desktop-staging%400.2.0-staging.1180/Tau-macos-arm64.dmg',
    );
    expect(await page.locator('#downloads a[data-download-platform="linux"]').getAttribute('href')).toBe(
      'https://downloads.taucad.dev/latest/Tau-linux-x64.tar.gz',
    );
    await close();
  }, 60_000);

  it.each([
    {
      status: 200,
      label: 'Download the Intel beta DMG',
      file: 'Tau-macos-x64.dmg',
      zips: [],
    },
    {
      status: 404,
      label: 'Download the Intel beta ZIP',
      file: 'Tau-macos-x64.zip',
      zips: ['x64', 'x64'],
    },
  ])(
    'probes the channel Intel beta DMG once and keeps the line truthful after a $status',
    async ({ status, label, file, zips }) => {
      const { page, probes, close } = await open({
        origin: 'https://taucad.dev',
        catalog: live('staging'),
        betaDmg: status,
      });
      await expect.poll(async () => page.locator('a[data-download-beta="macIntel"]').first().textContent()).toBe(label);
      expect(probes).toEqual(['HEAD https://downloads.taucad.dev/latest/Tau-macos-x64.dmg']);
      for (const link of await page.locator('a[data-download-beta="macIntel"]').all()) {
        // oxlint-disable-next-line no-await-in-loop -- Two lines, read in order.
        expect(await link.getAttribute('href')).toBe(`https://downloads.taucad.dev/latest/${file}`);
      }
      // With the live Apple silicon DMG admitted, the only Mac ZIP is the Intel fallback, and only without an Intel DMG.
      expect(await macZips(page)).toEqual(zips);
      await close();
    },
    60_000,
  );

  it.each([390, 320])(
    'fits a %s px screen with every section open, for every visitor',
    async (width) => {
      const widths = await Promise.all(
        (['mac', 'windows', 'linux', 'iphone'] as const).map(async (host) => {
          const { page, close } = await open({
            host,
            origin: 'https://taucad.dev',
            catalog: live('staging'),
            viewport: { width, height: 844 },
          });
          await page.evaluate(() => {
            for (const details of document.querySelectorAll('details')) {
              details.open = true;
            }
          });
          const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
          // The staging catalog is admitted, so the widest content (each file's SHA-256) is what is measured.
          const digests = await page.locator('.installer-guide .digest').count();
          await close();
          return [host, scrollWidth, digests] as const;
        }),
      );
      expect(widths.filter(([, scrollWidth]) => scrollWidth > width)).toEqual([]);
      expect(widths.filter((measured) => measured[2] === 0)).toEqual([]);
    },
    120_000,
  );

  it('reaches the Mac DMG by keyboard and downloads the focused DMG with Enter', async () => {
    const { page, close } = await open({ catalog: appleSiliconOnly() });
    const reached: string[] = [];
    for (let step = 0; step < 12; step += 1) {
      // oxlint-disable-next-line no-await-in-loop -- Tab order is sequential by definition.
      await page.keyboard.press('Tab');
      // oxlint-disable-next-line no-await-in-loop -- Read each focus stop before moving on.
      const href = await page.evaluate(() =>
        document.activeElement instanceof HTMLAnchorElement ? document.activeElement.href : '',
      );
      reached.push(href);
    }
    expect(reached).toContain(`${base}/Tau-macos-arm64.dmg`);
    expect(reached).toContain('https://downloads.tau.new/latest/Tau-macos-x64.dmg');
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
    await hero(page).locator('a[data-host-download="direct"]').focus();
    const [downloaded] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
    expect(downloaded.url()).toBe(`${base}/Tau-macos-arm64.dmg`);
    await close();
  }, 60_000);
});
