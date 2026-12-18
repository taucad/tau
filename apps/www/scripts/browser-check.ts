import type { ImpactValue, UnlabelledFrameSelector } from 'axe-core';
import { loadPlaywright, loadAxe, auditPage, serial } from '#tools/tooling.js';
import { resolve, join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const { chromium } = await loadPlaywright();
const axe = await loadAxe();
const output = resolve(process.env['WWW_REPORT_DIR'] ?? 'out/research/marketing-www/oct2026');
const origin = process.env['WWW_TEST_URL'] ?? 'http://127.0.0.1:4173';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  ...(process.env['CHROME_CHANNEL']
    ? { channel: process.env['CHROME_CHANNEL'] }
    : { executablePath: process.env['CHROME_PATH'] }),
  args: ['--no-sandbox'],
});
const results: Array<{
  viewport: string;
  path: string;
  violations: Array<{
    id: string;
    impact: ImpactValue | undefined;
    nodes: UnlabelledFrameSelector[];
  }>;
}> = [];
try {
  const viewports: Array<{
    name: string;
    width: number;
    height: number;
    colorScheme: 'light' | 'dark';
  }> = [
    { name: 'desktop', width: 1440, height: 1000, colorScheme: 'light' },
    { name: 'mobile', width: 390, height: 844, colorScheme: 'light' },
    { name: 'narrow', width: 320, height: 844, colorScheme: 'light' },
    { name: 'dark', width: 1440, height: 1000, colorScheme: 'dark' },
  ];
  await serial(viewports, async ({ name, width, height, colorScheme }) => {
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const routes = [
      '/',
      '/product/',
      '/use-cases/',
      '/use-cases/prototyping/',
      '/use-cases/engineering/',
      '/use-cases/learning/',
      '/vision/',
      '/pricing/',
      '/contact/',
      '/download/',
      '/blog/',
      '/privacy/',
      '/legal/',
      '/legal/terms/',
      '/legal/privacy/',
      '/legal/cookies/',
      '/legal/acceptable-use/',
      '/legal/subprocessors/',
      '/legal/open-source/',
      '/missing-page',
    ];
    await serial(routes, async (path) => {
      const response = await page.goto(origin + path);
      assert.ok(response);
      assert.equal(response.status(), path === '/missing-page' ? 404 : 200);
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      assert.equal(await page.getByRole('main').count(), 1);
      assert.equal(await page.getByRole('heading', { level: 1 }).count(), 1);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
        `${name} ${path} overflow`,
      );
      // Axe cannot infer text contrast over the metallic gradient; verify token composition directly.
      const primaryForegroundsMatch = await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--primary-action-foreground)';
        document.body.append(probe);
        const expected = getComputedStyle(probe).color;
        const matches = [...document.querySelectorAll('.primary-action')].every(
          (button) => getComputedStyle(button).color === expected,
        );
        probe.remove();
        return matches;
      });
      assert.equal(primaryForegroundsMatch, true, `${name} ${path} primary action foreground`);
      const audit = await auditPage(page, axe, ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']);
      results.push({
        viewport: name,
        path,
        violations: audit.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          nodes: v.nodes.map((n) => n.target),
        })),
      });
      assert.deepEqual(
        audit.violations.map((v) => v.id),
        [],
        `${name} ${path}`,
      );
    });
    await page.goto(origin);
    // The Escape handler belongs to the client enhancement, which marks the page once it has loaded.
    await page.waitForFunction(() => document.body.dataset['page'] === '/');
    if (width < 1080) {
      await page.locator('.mobile-menu summary').click();
      assert.equal(await page.getByRole('navigation', { name: 'Mobile navigation' }).isVisible(), true);
      await page.keyboard.press('Escape');
      assert.equal(await page.getByRole('navigation', { name: 'Mobile navigation' }).isVisible(), false);
    }
    await page.evaluate(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += 650) {
        scrollTo(0, y);
        // oxlint-disable-next-line eslint/no-await-in-loop -- A single browser viewport must visit scroll positions sequentially to load lazy imagery.
        await new Promise((resolve) => {
          setTimeout(resolve, 80);
        });
      }
      scrollTo(0, 0);
    });
    await page.waitForTimeout(250);
    await page.screenshot({
      path: join(output, `${name}.png`),
      fullPage: true,
    });
    assert.deepEqual(errors, []);
    await context.close();
  });
  const navigationContext = await browser.newContext({ reducedMotion: 'reduce' });
  const navigationPage = await navigationContext.newPage();
  const navigationErrors: string[] = [];
  const dataRequests: string[] = [];
  navigationPage.on('pageerror', (error) => navigationErrors.push(error.message));
  navigationPage.on('request', (request) => {
    if (request.url().includes('.data')) {
      dataRequests.push(request.url());
    }
  });
  await navigationPage.goto(origin);
  // Hydration waits for idle time or the first pointer or key press, and a link clicked before it is a native full
  // page load that replaces the document and its probe. The client enhancement marks the page once React has hydrated.
  await navigationPage.waitForFunction(() => document.body.dataset['page'] === '/');
  await navigationPage.evaluate(() => {
    document.documentElement.dataset['navigationProbe'] = 'retained';
  });
  await navigationPage
    .getByRole('navigation', { name: 'Main navigation', exact: true })
    .getByRole('link', { name: 'Pricing' })
    .click();
  await navigationPage.waitForURL(`${origin}/pricing/`);
  // React Router updates history before React commits the destination metadata.
  await navigationPage.waitForFunction(() => /Pricing/u.test(document.title));
  assert.match(await navigationPage.title(), /Pricing/u);
  await navigationPage.getByRole('link', { name: 'Tau home' }).first().click();
  await navigationPage.waitForURL(`${origin}/`);
  // React Router updates history before the destination route moves focus to its main landmark.
  await navigationPage.waitForFunction(() => document.activeElement?.id === 'main');
  assert.equal(await navigationPage.evaluate(() => document.documentElement.dataset['navigationProbe']), 'retained');
  // Trailing-slash-aware data requests (B5, RR4): `/pricing/` asks for `/pricing/_.data` and `/` for `/_.data`, the
  // names the app's marketing edge function forwards here.
  const requested = dataRequests.map((url) => {
    const { pathname, searchParams } = new URL(url);
    return `${pathname}?_routes=${searchParams.get('_routes') ?? ''}`;
  });
  assert.ok(requested.includes('/pricing/_.data?_routes=www-pricing'), requested.join(', '));
  assert.ok(requested.includes('/_.data?_routes=www-home'), requested.join(', '));
  assert.equal(await navigationPage.locator('#main:focus').count(), 1);
  assert.deepEqual(navigationErrors, []);
  await navigationContext.close();
  await serial(
    [
      // A Mac has no archive fallback: without a qualified catalog its direct link keeps pointing at the list.
      { platform: 'MacIntel', label: 'Mac', direct: 'Choose your platform', href: '#downloads' },
      {
        platform: 'Win32',
        label: 'Windows',
        direct: 'Download for Windows',
        href: 'https://downloads.tau.new/latest/Tau-win32-x64.zip',
      },
      {
        platform: 'Linux x86_64',
        label: 'Linux',
        direct: 'Download for Linux',
        href: 'https://downloads.tau.new/latest/Tau-linux-x64.tar.gz',
      },
    ],
    async ({ platform, label, direct, href }) => {
      const downloadContext = await browser.newContext({ reducedMotion: 'reduce' });
      await downloadContext.addInitScript((hostPlatform: string) => {
        Object.defineProperty(navigator, 'platform', { value: hostPlatform });
        Object.defineProperty(navigator, 'userAgentData', { value: undefined });
        Object.defineProperty(navigator, 'userAgent', { value: hostPlatform });
      }, platform);
      const downloadPage = await downloadContext.newPage();
      const assertDownloadIcons = async (): Promise<void> => {
        const icons = await downloadPage
          .getByRole('link', { name: /^Download (?:ZIP |DMG )?for /u })
          .evaluateAll((links) =>
            links.map((link) => ({
              label: link.textContent,
              color: getComputedStyle(link).color,
              fills: [...link.querySelectorAll('svg path')].map((path) => getComputedStyle(path).fill),
            })),
          );
        assert.ok(icons.length > 0, `${platform} has download links`);
        for (const icon of icons) {
          assert.ok(icon.fills.length > 0, `${platform} ${icon.label} has a logo`);
          for (const fill of icon.fills) {
            assert.equal(fill, icon.color, `${platform} ${icon.label} logo matches its label`);
          }
        }
      };
      const errors: string[] = [];
      downloadPage.on('pageerror', (error) => errors.push(error.message));
      await downloadPage.goto(origin);
      await downloadPage
        .locator('[data-placement="hero-download"]')
        .filter({ hasText: `Download for ${label}` })
        .waitFor();
      await assertDownloadIcons();
      await downloadPage.locator('[data-placement="hero-download"]').click();
      await downloadPage.waitForURL(`${origin}/download/`);
      const primaryDownload = downloadPage.locator('[data-host-download="direct"]');
      await primaryDownload.filter({ hasText: direct }).waitFor();
      assert.equal(await primaryDownload.getAttribute('href'), href);
      // A Mac has no file link until a qualified catalog publishes its DMG.
      assert.equal(await downloadPage.locator('a[data-download-platform="mac"]').count(), 0);
      await assertDownloadIcons();
      await primaryDownload.hover();
      await primaryDownload.focus();
      await assertDownloadIcons();
      // The recommendation is applied again after a client navigation back to the homepage.
      await downloadPage.goto(`${origin}/pricing/`);
      await downloadPage.waitForFunction(() => document.body.dataset['page'] === '/pricing/');
      await downloadPage.getByRole('link', { name: 'Tau home' }).first().click();
      await downloadPage.waitForURL(`${origin}/`);
      await downloadPage
        .locator('[data-placement="hero-download"]')
        .filter({ hasText: `Download for ${label}` })
        .waitFor();
      await assertDownloadIcons();
      assert.deepEqual(errors, []);
      await downloadContext.close();
    },
  );
  /*
   * The homepage's budgets (marketing landing-page policy; content review R11). Lengths are measured at the two
   * reference viewports with the consent bar showing, as a first-time visitor sees the page.
   */
  const homepageLimits = {
    words: 400,
    bandWords: 90,
    bands: 6,
    headingWords: 8,
    leadWords: 25,
    navLinks: 5,
  };
  const homepageMinimumProduct = 120;
  const homepageBanned = /geospec|inconclusive/iu;
  const homepage: Array<Record<string, number | string>> = [];
  await serial(
    [
      { name: 'desktop', width: 1440, height: 900, maxHeight: 4500 },
      { name: 'phone', width: 390, height: 844, maxHeight: 7600 },
    ],
    async ({ name, width, height, maxHeight }) => {
      const budgetContext = await browser.newContext({
        viewport: { width, height },
      });
      const budgetPage = await budgetContext.newPage();
      await budgetPage.goto(origin);
      await budgetPage.waitForFunction(() => document.body.dataset['page'] === '/');
      await budgetPage.getByRole('complementary', { name: 'Optional analytics' }).waitFor();
      await budgetPage.evaluate(async () => {
        await document.fonts.ready;
      });
      const measured = await budgetPage.evaluate(() => {
        const count = (text: string): number => text.split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
        // Rendered text is what a visitor reads: it leaves out what a viewport hides and keeps block boundaries.
        const rendered = (element: Element | undefined): string =>
          // oxlint-disable-next-line unicorn/prefer-dom-node-text-content -- The budgets count rendered words.
          element instanceof HTMLElement ? element.innerText : '';
        const main = document.querySelector('main') ?? undefined;
        const bands = [...(main?.querySelectorAll(':scope > section') ?? [])];
        const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
        const consent = box('.consent');
        const action = box('form[data-hero-composer] button[type="submit"]');
        const form = box('form[data-hero-composer]');
        const heading = box('h1');
        const image = box('.hero-figure img');
        // The first screen ends at the consent bar while it shows.
        const fold = Math.min(innerHeight, consent?.top ?? innerHeight);
        return {
          height: document.documentElement.scrollHeight,
          words: count(rendered(main)),
          bands: bands.length,
          widestBand: Math.max(...bands.map((band) => count(rendered(band)))),
          headingWords: count(document.querySelector('h1')?.textContent ?? ''),
          leadWords: count(document.querySelector('main .lead')?.textContent ?? ''),
          navLinks: document.querySelectorAll('.primary-nav nav a').length,
          text: rendered(document.body),
          headingTop: heading?.top ?? -1,
          actionBottom: action?.bottom ?? Number.POSITIVE_INFINITY,
          formBottom: form?.bottom ?? Number.POSITIVE_INFINITY,
          fold,
          productInView: image ? Math.max(0, Math.min(image.bottom, fold) - Math.max(image.top, 0)) : 0,
        };
      });
      const { text, ...numbers } = measured;
      homepage.push({ viewport: `${name} ${width}x${height}`, ...numbers });
      assert.ok(measured.height <= maxHeight, `${name} homepage is ${measured.height} px, over ${maxHeight}`);
      assert.ok(measured.words <= homepageLimits.words, `${name} homepage has ${measured.words} words`);
      assert.ok(measured.bands <= homepageLimits.bands, `${name} homepage has ${measured.bands} bands`);
      assert.ok(measured.widestBand <= homepageLimits.bandWords, `${name} band has ${measured.widestBand} words`);
      assert.ok(measured.headingWords <= homepageLimits.headingWords, `${name} heading words`);
      assert.ok(measured.leadWords > 0 && measured.leadWords <= homepageLimits.leadWords, `${name} lead words`);
      assert.ok(measured.navLinks <= homepageLimits.navLinks, `${name} header has ${measured.navLinks} links`);
      assert.doesNotMatch(text, homepageBanned, `${name} homepage names a banned term`);
      // The first screen holds the claim, the whole composer with the primary action, and the product, all clear
      // of the consent bar.
      assert.ok(measured.headingTop >= 0, `${name} claim is in the first screen`);
      assert.ok(
        measured.formBottom <= measured.fold,
        `${name} composer ends at ${measured.formBottom}, fold ${measured.fold}`,
      );
      assert.ok(measured.actionBottom <= measured.fold, `${name} primary action is in the first screen`);
      assert.ok(
        measured.productInView >= homepageMinimumProduct,
        `${name} shows ${measured.productInView} px of the product in the first screen`,
      );
      await budgetContext.close();
    },
  );
  // The hero composer hands the idea to the app through session storage and never through the address.
  const composerContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });
  const composerPage = await composerContext.newPage();
  const composerRequests: string[] = [];
  composerPage.on('request', (request) => composerRequests.push(request.url() + (request.postData() ?? '')));
  await composerPage.goto(origin);
  await composerPage.waitForFunction(() => document.body.dataset['page'] === '/');
  const idea = 'A wall bracket for a 20 mm tube';
  await composerPage.getByLabel('What do you want to build?').fill(`  ${idea}  `);
  await composerPage.keyboard.press('Shift+Enter');
  assert.equal(composerPage.url(), `${origin}/`, 'Shift+Return breaks a line');
  await composerPage.keyboard.press('Backspace');
  await composerPage.keyboard.press('Enter');
  await composerPage.waitForURL(`${origin}/?app=`);
  assert.equal(await composerPage.evaluate(() => sessionStorage.getItem('tau-hero-idea')), idea);
  assert.equal(
    composerRequests.some((request) => /bracket/iu.test(decodeURIComponent(request))),
    false,
    'the idea is in no request',
  );
  // An empty submit opens the app and clears an earlier idea.
  await composerPage.goto(origin);
  await composerPage.locator('form[data-hero-composer] button[type="submit"]').click();
  await composerPage.waitForURL(`${origin}/?app=`);
  assert.equal(await composerPage.evaluate(() => sessionStorage.getItem('tau-hero-idea')), null);
  await composerContext.close();
  const nojs = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 390, height: 844 },
  });
  const nojsPage = await nojs.newPage();
  await nojsPage.goto(origin);
  await nojsPage.locator('.mobile-menu summary').click();
  assert.equal(await nojsPage.getByRole('navigation', { name: 'Mobile navigation' }).isVisible(), true);
  await nojsPage
    .getByRole('navigation', { name: 'Mobile navigation' })
    .getByRole('link', { name: 'Pricing', exact: true })
    .click();
  assert.ok(nojsPage.url().endsWith('/pricing/'));
  // Without JavaScript the hero composer is still a form that opens the app's Home.
  await nojsPage.goto(origin);
  await nojsPage.getByLabel('What do you want to build?').fill('A wall bracket');
  await nojsPage.locator('form[data-hero-composer] button[type="submit"]').click();
  assert.equal(nojsPage.url(), `${origin}/?app=`);
  await nojsPage.goto(origin + '/download/');
  for (const file of ['Tau-win32-x64.zip', 'Tau-linux-x64.tar.gz']) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Inspect both SSR archive links in this one browser document.
    assert.equal(await nojsPage.locator(`#downloads a[href="https://downloads.tau.new/latest/${file}"]`).count(), 1);
  }
  // A Mac has no qualified archive fallback: without the catalog the only Mac file is the Intel beta DMG line.
  assert.equal(await nojsPage.locator('a[href*="Tau-macos"]').count(), 1);
  assert.equal(
    await nojsPage
      .locator('[data-beta-route="macIntel"] a[href="https://downloads.tau.new/latest/Tau-macos-x64.dmg"]')
      .filter({ hasText: 'Download the Intel beta DMG' })
      .count(),
    1,
  );
  assert.equal(await nojsPage.locator('a[data-download-platform="mac"]').count(), 0);
  await nojsPage.goto(origin + '/privacy/');
  assert.equal(await nojsPage.getByRole('button', { name: 'Reset analytics preference' }).isDisabled(), true);
  await nojs.close();
  const context = await browser.newContext();
  const page = await context.newPage();
  // Exercise the shared UUID helper's plain-HTTP fallback without changing navigation.
  await page.addInitScript(() => {
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      configurable: true,
      value: undefined,
    });
  });

  const events: Array<{
    body: Record<string, unknown>;
    headers: Record<string, string>;
  }> = [];
  await page.route('**/api/marketing-events', async (route) => {
    const rawBody = route.request().postData();
    assert.ok(rawBody);

    const body: unknown = JSON.parse(rawBody);
    assert.ok(typeof body === 'object' && body !== null && !Array.isArray(body));
    events.push({
      body: Object.fromEntries(Object.entries(body)),
      headers: route.request().headers(),
    });
    await route.fulfill({ status: 204 });
  });
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const html = await response.text();
    await route.fulfill({
      response,
      body: html.replace('data-analytics-endpoint=""', 'data-analytics-endpoint="/api/marketing-events"'),
    });
  });
  await page.goto(origin + '/?token=secret-bearer&utm_campaign=person@example.com');
  assert.equal(events.length, 0);
  await page.getByRole('button', { name: 'Allow analytics', exact: true }).click();
  await page.waitForTimeout(100);
  assert.equal(events.length, 1);
  assert.ok(events[0]);
  assert.equal(events[0].body['event'], 'marketing_page_view');
  assert.equal(typeof events[0].body['event_id'], 'string');
  assert.match(String(events[0].body['event_id']), /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/u);
  assert.equal(events[0].headers['referer'], undefined);
  assert.equal(JSON.stringify(events[0].body).includes('secret-bearer'), false);
  assert.equal(JSON.stringify(events[0].body).includes('person@example.com'), false);
  const acceptedCookies = await context.cookies();
  assert.equal(
    acceptedCookies.find(({ name }) => name === 'tau-cookie-consent')?.value,
    encodeURIComponent(JSON.stringify({ status: 'accepted', version: 1 })),
  );
  await page.getByRole('button', { name: 'Cookie preferences' }).click();
  await page.getByRole('button', { name: 'Allow analytics', exact: true }).click();
  await page.waitForTimeout(100);
  assert.equal(events.length, 1);
  await page.locator('a[data-placement="header"]').evaluate((element) => {
    element.addEventListener('click', (event) => {
      event.preventDefault();
    });
  });
  await page.locator('a[data-placement="header"]').click();
  await page.locator('a[data-placement="header"]').click();
  await page.waitForTimeout(100);
  assert.equal(events.filter((item) => item.body['event'] === 'marketing_cta_click').length, 1);
  await page.goto(origin + '/privacy/');
  await page.getByRole('button', { name: 'Reset analytics preference' }).click();
  const withdrawnCookies = await context.cookies();
  assert.equal(
    withdrawnCookies.find(({ name }) => name === 'tau-cookie-consent'),
    undefined,
  );
  assert.equal(await page.evaluate(() => localStorage.getItem('tau-www-visited-v1')), null);
  await context.close();
  const gpc = await browser.newContext();
  await gpc.addInitScript(() => Object.defineProperty(navigator, 'globalPrivacyControl', { value: true }));
  await gpc.addInitScript(() => {
    localStorage.setItem('tau-www-analytics-consent-v1', 'accepted');
  });
  let gpcEvents = 0;
  await gpc.route('**/api/marketing-events', async (route) => {
    gpcEvents += 1;
    await route.fulfill({ status: 204 });
  });
  await gpc.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const html = await response.text();
    await route.fulfill({
      response,
      body: html.replace('data-analytics-endpoint=""', 'data-analytics-endpoint="/api/marketing-events"'),
    });
  });
  const gpcPage = await gpc.newPage();
  await gpcPage.goto(origin);
  assert.equal(await gpcPage.getByRole('complementary', { name: 'Optional analytics' }).isVisible(), false);
  await gpcPage.waitForTimeout(100);
  assert.equal(gpcEvents, 0);
  await gpc.close();
  await writeFile(
    join(output, 'browser-check.json'),
    JSON.stringify(
      {
        results,
        homepage,
        checks: [
          `${results.length} route/viewport accessibility audits`,
          'mobile menu open/close',
          'menu and Escape',
          'no-JS navigation and desktop archive links',
          'Mac, Windows and Linux download recommendations across client navigation',
          'client navigation, data-route ownership and focus restoration',
          'real 404',
          'no overflow at 320/390/1440',
          'homepage length, word, band and banned-term budgets at 1440x900 and 390x844',
          'claim, composer and product in the first screen beside the consent bar',
          'hero composer hand-off through session storage, with and without JavaScript',
          'consent before transport',
          'secret/query exclusion',
          'referrer omission',
          'pageview dedup',
          'shared consent cookie written for the app',
          'withdrawal storage reset',
          'GPC default suppression',
        ],
      },
      null,
      2,
    ),
  );
  console.log(`PASS: ${results.length} route/viewport audits plus interaction and privacy checks.`);
} finally {
  await browser.close();
}
