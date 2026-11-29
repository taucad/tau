/**
 * Live download evidence: open the real deployed download page in a real browser on a Mac, record what a visitor sees,
 * click the Apple silicon and Intel buttons, and qualify the bytes the browser actually saved against the published
 * installer catalog. Disk images keep the browser's quarantine attribute and pass through Apple's own tools.
 *
 * Usage: CHROME_CHANNEL=chrome PAGE_URL=https://taucad.dev/download/ EXPECT=dmg EVIDENCE_DIR=out/evidence node apps/www/scripts/download-live-evidence.ts
 *
 * `EXPECT=zip` records today's archive-first page as a baseline and requires its Mac buttons to say ZIP truthfully.
 * `INJECT_CATALOG_404=true EXPECT=zip` drills the staging fallback in fresh browser contexts only.
 * The summary (`summary.json`) lists every failure; the process exits non-zero when there is one.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link as hardLink, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { arch, platform, release, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import { loadPlaywright } from '#tools/tooling.js';

const run = promisify(execFile);

// Driver types come through the tooling boundary, which owns the only runtime driver import.
type Page = Awaited<
  ReturnType<Awaited<ReturnType<Awaited<ReturnType<typeof loadPlaywright>>['chromium']['launch']>>['newPage']>
>;

const pageUrl = new URL(process.env['PAGE_URL'] ?? 'https://taucad.dev/download/');
const expected = process.env['EXPECT'] ?? 'dmg';
if (expected !== 'dmg' && expected !== 'zip') {
  throw new Error(`EXPECT must be dmg or zip, not ${expected}`);
}
const injection = process.env['INJECT_CATALOG_404'] ?? 'false';
if (injection !== 'true' && injection !== 'false') {
  throw new Error('INJECT_CATALOG_404 must be true or false');
}
const injectCatalog404 = injection === 'true';
if (injectCatalog404 && (expected !== 'zip' || pageUrl.href !== 'https://taucad.dev/download/')) {
  throw new Error('INJECT_CATALOG_404 requires EXPECT=zip and PAGE_URL=https://taucad.dev/download/');
}
const format = expected === 'dmg' ? 'DMG' : 'ZIP';
const extension = `.${expected}`;
/**
 * The page's Mac download labels: the Apple silicon button and list link, the Intel button a Chromium Intel Mac is
 * given (decision D2), and the Intel line once the catalog qualifies an Intel DMG. None names a file format.
 */
const macLabel = /^(?:Download for (?:Mac with Apple silicon|Intel Mac)|Download the Intel DMG)$/u;
const output = resolve(process.env['EVIDENCE_DIR'] ?? 'out/desktop-download-live-evidence');
const downloadsOrigin =
  pageUrl.hostname === 'taucad.dev' ? 'https://downloads.taucad.dev' : 'https://downloads.tau.new';
const failures: string[] = [];

/**
 * Record a failed expectation without stopping, so one run captures all of the evidence.
 * @param condition - The expectation.
 * @param message - What failed.
 */
const check = (condition: boolean, message: string): void => {
  if (!condition) {
    failures.push(message);
  }
};

/**
 * @param path - A local file.
 * @returns Its size and SHA-256.
 */
const hashFile = async (path: string): Promise<{ bytes: number; sha256: string }> => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Uint8Array<ArrayBuffer>);
  }
  const { size } = await stat(path);
  return { bytes: size, sha256: hash.digest('hex') };
};

/**
 * Fetch a published URL in full, without caches, and hash every byte received.
 * @param url - A public download or feed URL.
 * @param keep - Also return the body, for small JSON documents.
 * @returns Status, final URL, headers of record, byte count and SHA-256.
 */
const fetchInFull = async (url: string, keep = false) => {
  try {
    const response = await fetch(url, { cache: 'no-store', redirect: 'follow' });
    const hash = createHash('sha256');
    const chunks: Array<Uint8Array<ArrayBuffer>> = [];
    let bytes = 0;
    if (response.body) {
      for await (const chunk of response.body) {
        hash.update(chunk);
        bytes += chunk.byteLength;
        if (keep) {
          chunks.push(chunk);
        }
      }
    }
    return {
      url,
      status: response.status,
      finalUrl: response.url,
      contentType: response.headers.get('content-type'),
      contentLength: response.headers.get('content-length'),
      lastModified: response.headers.get('last-modified'),
      bytes,
      sha256: hash.digest('hex'),
      body: keep ? Buffer.concat(chunks) : undefined,
    };
  } catch (error) {
    return { url, status: 0, error: String(error), bytes: 0, sha256: undefined, body: undefined };
  }
};

/**
 * Run a read-only Apple verification tool and keep its full result.
 * @param command - The tool.
 * @param args - Its arguments.
 * @returns Exit code and output.
 */
const tool = async (command: string, args: readonly string[]) => {
  try {
    const { stdout, stderr } = await run(command, args, { maxBuffer: 16 * 1024 * 1024 });
    return { command: [command, ...args].join(' '), exitCode: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: number | string; stdout?: string; stderr?: string };
    return {
      command: [command, ...args].join(' '),
      exitCode: typeof failed.code === 'number' ? failed.code : -1,
      stdout: failed.stdout ?? '',
      stderr: failed.stderr ?? String(error),
    };
  }
};

type CatalogArtifact = { kind: string; name: string; sha256: string; size: number };
type Catalog = {
  tag: string;
  version: string;
  sourceCommit: string;
  channel: string;
  routes: Array<{ route: string; target: string; artifacts: CatalogArtifact[] }>;
};

/** What a visitor sees for one download link. */
type Button = {
  role: string;
  text: string;
  ariaLabel: string | undefined;
  href: string;
  visible: boolean;
};

/**
 * @param page - The live download page.
 * @returns Every Mac download link and its visible label.
 */
const readMacButtons = async (page: Page): Promise<Button[]> =>
  page
    .locator('a[data-host-download="direct"], a[data-download-platform="mac"], a[data-download-platform="macIntel"]')
    .evaluateAll((links) =>
      links.map((link) => {
        const anchor = link as HTMLAnchorElement;
        const role =
          anchor.dataset['hostDownload'] === 'direct'
            ? 'host'
            : `${anchor.closest('#downloads') ? 'list' : 'hero'}:${anchor.dataset['downloadPlatform']}`;
        return {
          role,
          text: anchor.textContent.trim(),
          ariaLabel: anchor.getAttribute('aria-label') ?? undefined,
          href: anchor.href,
          visible: anchor.checkVisibility(),
        };
      }),
    );

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const capturedAt = new Date().toISOString();

const catalogUrl = `${downloadsOrigin}/latest/installers.json`;
const injectedRequests: Array<{ viewport: string; url: string; status: number }> = [];

/**
 * Inject only the staging catalog response; archive downloads and direct evidence reads remain live.
 * @param page - A fresh browser page, before navigation.
 * @param viewport - The evidence view receiving the injection.
 */
const injectMissingCatalog = async (page: Page, viewport: 'desktop' | 'mobile'): Promise<void> => {
  if (injectCatalog404) {
    await page.route(catalogUrl, async (route) => {
      await route.fulfill({
        status: 404,
        contentType: 'text/plain',
        body: 'Missing catalog (injected browser-only drill)',
        headers: { 'Access-Control-Allow-Origin': pageUrl.origin },
      });
      injectedRequests.push({ viewport, url: route.request().url(), status: 404 });
    });
  }
};
const catalogResponse = await fetchInFull(catalogUrl, true);
let catalog: Catalog | undefined;
if (catalogResponse.status === 200 && catalogResponse.body) {
  await writeFile(join(output, 'installers.json'), catalogResponse.body);
  try {
    const document = JSON.parse(catalogResponse.body.toString('utf8')) as
      | Catalog
      | { schemaVersion: 2; platforms: Array<{ lane: string; catalog: Catalog }> };
    // A composed catalog (schema 2) carries one catalog per promoted platform; this Mac evidence reads the Mac one.
    catalog = 'platforms' in document ? document.platforms.find(({ lane }) => lane === 'macos')?.catalog : document;
  } catch {
    failures.push('latest/installers.json is not JSON');
  }
}
check(expected === 'zip' || catalog !== undefined, `${catalogUrl} returned ${catalogResponse.status}, not a catalog`);
const catalogArtifacts = new Map(
  (catalog?.routes ?? []).flatMap((route) => route.artifacts.map((artifact) => [artifact.name, artifact] as const)),
);
// A DMG cutover covers exactly the Mac architectures the catalog publishes a disk image for; the archive baseline
// offers Apple silicon only, because Intel Macs are unlisted until a catalog qualifies an Intel route.
const macArchitectures =
  expected === 'dmg'
    ? (['arm64', 'x64'] as const).filter((architecture) =>
        (catalog?.routes ?? []).some(
          (route) =>
            route.target === `darwin-${architecture}` &&
            route.artifacts.some((artifact) => artifact.kind === 'macos-dmg'),
        ),
      )
    : (['arm64'] as const);
const intelListed = macArchitectures.some((architecture) => architecture === 'x64');
check(expected === 'zip' || macArchitectures.includes('arm64'), `${catalogUrl} publishes no Apple silicon DMG`);
const releaseBase = catalog ? `${downloadsOrigin}/releases/${encodeURIComponent(catalog.tag)}` : undefined;

/**
 * Compare received bytes from an immutable release URL with the catalog entry for that file name.
 * A `latest/` archive is recorded but not compared: it follows the update feed, not the installer catalog.
 * @param file - The file name, where it came from, its size and digest, and whether it must be a catalog release
 * artifact.
 * @param file.name - The file name.
 * @param file.url - Where it came from.
 * @param file.received - Its size and digest.
 * @param file.required - Whether the file must be a catalog release artifact.
 * @returns The catalog entry, if any.
 */
const compareWithCatalog = ({
  name,
  url,
  received,
  required,
}: {
  name: string;
  url: string;
  received: { bytes: number; sha256: string | undefined };
  required: boolean;
}) => {
  const entry = catalogArtifacts.get(name);
  const immutable = releaseBase !== undefined && url === `${releaseBase}/${name}`;
  check(!required || (entry !== undefined && immutable), `${url} is not the catalog release artifact ${name}`);
  if (!entry || !immutable) {
    return undefined;
  }
  check(entry.size === received.bytes, `${name}: received ${received.bytes} bytes, catalog says ${entry.size}`);
  check(entry.sha256 === received.sha256, `${name}: SHA-256 ${received.sha256} differs from catalog ${entry.sha256}`);
  return entry;
};

const { chromium } = await loadPlaywright();
// The workflow uses the runner's installed Google Chrome (`CHROME_CHANNEL=chrome`), the browser a visitor uses.
const browser = await chromium.launch({ channel: process.env['CHROME_CHANNEL'] ?? 'chromium', headless: true });
const downloadDirectory = await mkdtemp(join(tmpdir(), 'tau-live-downloads-'));
const evidence: Record<string, unknown> = {};
try {
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1440, height: 900 },
    serviceWorkers: injectCatalog404 ? 'block' : 'allow',
  });
  const page = await context.newPage();
  await injectMissingCatalog(page, 'desktop');
  const consoleErrors: string[] = [];
  page.on('pageerror', (error) => consoleErrors.push(error.message));
  const catalogRequests: Array<{ url: string; status: number }> = [];
  page.on('response', (response) => {
    if (response.url().endsWith('/latest/installers.json')) {
      catalogRequests.push({ url: response.url(), status: response.status() });
    }
  });
  const response = await page.goto(pageUrl.href, { waitUntil: 'networkidle' });
  check(response?.status() === 200, `${pageUrl.href} returned ${response?.status()}`);
  // The page applies the visitor's view after hydration and the catalog read: wait for it, and record the page as it
  // is if it never comes.
  await page
    .locator('[data-download-state="settled"]')
    .waitFor({ timeout: 20_000 })
    .catch(() => undefined);
  await page.screenshot({ path: join(output, 'download-page.png'), fullPage: true });
  const buttons = await readMacButtons(page);
  // The Intel beta line is published outside the catalog and stands apart from the qualified Mac buttons. It is one
  // quiet line in the Mac list entry, and again under the hero button for a Mac visitor.
  const betaLinks = await page.locator('a[data-download-beta]').evaluateAll((links) =>
    links.map((link) => ({
      text: link.textContent.trim(),
      href: (link as HTMLAnchorElement).href,
      visible: link.checkVisibility(),
      region: link.closest('[data-platform-entry="mac"]') ? 'list' : link.closest('.download-hero') ? 'hero' : 'other',
    })),
  );
  // Page text outside the beta line, so the archive baseline still proves no qualified Mac DMG is claimed.
  const pageText = await page.locator('body').evaluate((body) => {
    const copy = body.cloneNode(true) as HTMLElement;
    for (const beta of copy.querySelectorAll('[data-beta-route]')) {
      beta.remove();
    }
    return copy.textContent;
  });
  // Every Mac ZIP the page links, visible or folded away.
  const macZipLinks = await page
    .locator('a')
    .evaluateAll((links) =>
      links.map((link) => (link as HTMLAnchorElement).href).filter((href) => /\/Tau-macos-[^/]+\.zip$/u.test(href)),
    );
  const instructions = await page
    .locator('.download-grid .install-steps')
    .first()
    .textContent({ timeout: 5000 })
    .catch(() => '');
  const note = await page
    .locator('.download-grid .install-notes')
    .first()
    .textContent({ timeout: 5000 })
    .catch(() => '');
  const details = await page
    .locator('.download-hero > p.fine, [data-platform-entry] > p.fine')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        platform: element.closest<HTMLElement>('[data-platform-entry]')?.dataset['platformEntry'] ?? 'hero',
        text: element.textContent.trim(),
      })),
    );
  const others = await page
    .locator('a[data-download-platform="windows"], a[data-download-platform="linux"]')
    .evaluateAll((links) =>
      links.map((link) => ({ text: link.textContent.trim(), href: (link as HTMLAnchorElement).href })),
    );

  if (injectCatalog404) {
    check(
      injectedRequests.some((request) => request.viewport === 'desktop') &&
        catalogRequests.some((request) => request.url === catalogUrl && request.status === 404),
      'The desktop browser did not receive the injected catalog 404; catalog hydration must be enabled',
    );
  }

  const primary = buttons.filter((button) => button.visible);
  for (const role of ['host', 'list:mac', ...(intelListed ? ['list:macIntel', 'hero:macIntel'] : [])]) {
    check(
      primary.some((button) => button.role === role),
      `No visible Mac button ${role}`,
    );
  }
  if (!intelListed) {
    check(
      !primary.some((button) => button.role.endsWith(':macIntel')),
      'An Intel Mac button is visible although the catalog publishes no Intel route',
    );
  }
  for (const button of primary) {
    const path = new URL(button.href).pathname;
    check(macLabel.test(button.text), `${button.role} reads "${button.text}", not a Mac download label`);
    check(path.endsWith(extension), `${button.role} points to ${button.href}, not a ${format}`);
    check(
      button.ariaLabel === undefined || button.ariaLabel.includes(format),
      `${button.role} aria-label hides ${format}`,
    );
  }
  for (const button of buttons) {
    if (/DMG/u.test(button.text)) {
      check(new URL(button.href).pathname.endsWith('.dmg'), `${button.role} says DMG over ${button.href}`);
    }
  }
  // Until a catalog qualifies Intel, Intel is one quiet beta line under the Apple silicon entry, naming the file it
  // serves: the channel's Intel DMG, or its Intel update ZIP where the channel has not published the DMG. It appears
  // once in the list and at most once under the hero button.
  const betaIn = (region: string) => betaLinks.filter((beta) => beta.region === region).length;
  check(
    intelListed ? betaLinks.length === 0 : betaIn('list') === 1 && betaIn('hero') <= 1 && betaIn('other') === 0,
    `Expected one Intel beta line per region, found ${JSON.stringify(betaLinks.map((beta) => beta.region))}`,
  );
  for (const beta of betaLinks) {
    const path = new URL(beta.href).pathname;
    check(
      (beta.text === 'Download the Intel beta DMG' && path === '/latest/Tau-macos-x64.dmg') ||
        (beta.text === 'Download the Intel beta ZIP' && path === '/latest/Tau-macos-x64.zip'),
      `Intel beta line reads "${beta.text}" over ${beta.href}`,
    );
    check(new URL(beta.href).origin === downloadsOrigin, `Intel beta line leaves the channel: ${beta.href}`);
    if (!intelListed && beta.region === 'list') {
      check(beta.visible, 'The Intel beta line is not shown under Apple silicon');
    }
  }
  if (expected === 'dmg') {
    check(
      /Open the downloaded DMG/u.test(instructions ?? '') && /Drag Tau to Applications/u.test(instructions ?? ''),
      `Installation instructions do not describe a disk image: "${instructions}"`,
    );
    // A Mac ZIP is only the fallback for an architecture without a DMG: none is linked for one the catalog publishes.
    for (const architecture of macArchitectures) {
      check(
        !macZipLinks.some((href) => new URL(href).pathname.endsWith(`/Tau-macos-${architecture}.zip`)),
        `The page links the ${architecture} ZIP although the catalog publishes its DMG`,
      );
    }
  } else {
    check(!/Download[^.]*\bDMG\b/u.test(pageText), 'The ZIP baseline page offers a DMG');
  }

  // The real buttons, clicked as a visitor clicks them; the browser's own downloads are qualified in place.
  const clicks = macArchitectures.map((architecture) => ({
    architecture,
    selector: `#downloads a[data-download-platform="${architecture === 'arm64' ? 'mac' : 'macIntel'}"]`,
  }));
  const downloads: unknown[] = [];
  for (const { architecture, selector } of clicks) {
    const link = page.locator(selector);
    // oxlint-disable-next-line no-await-in-loop -- One real browser download at a time keeps each capture attributable.
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120_000 }), link.click()]);
    // oxlint-disable-next-line no-await-in-loop -- The download must finish before its bytes are qualified.
    const failure = await download.failure();
    const name = download.suggestedFilename();
    // oxlint-disable-next-line no-await-in-loop -- As above.
    const path = failure ? undefined : await download.path();
    const record: Record<string, unknown> = {
      architecture,
      button: buttons.find((button) => button.href === download.url() && button.role.startsWith('list:'))?.text,
      url: download.url(),
      filename: name,
      failure,
    };
    downloads.push(record);
    check(!failure && path !== undefined, `${architecture} download failed: ${failure}`);
    check(name.endsWith(extension), `${architecture} download saved ${name}, not a ${format}`);
    check(name.includes(`-${architecture}.`), `${architecture} button downloaded ${name}`);
    if (injectCatalog404) {
      check(
        download.url() === `${downloadsOrigin}/latest/Tau-macos-${architecture}.zip`,
        `${architecture} fallback did not download the live staging ZIP`,
      );
    }
    if (!path) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- Sequential qualification of one saved file.
    const received = await hashFile(path);
    Object.assign(record, received);
    record['catalog'] = compareWithCatalog({
      name,
      url: download.url(),
      received,
      required: expected === 'dmg',
    });
    // The browser's quarantine attribute is recorded and never removed: Gatekeeper sees what a visitor's Mac sees.
    // oxlint-disable-next-line no-await-in-loop -- As above.
    const quarantine = await tool('xattr', ['-p', 'com.apple.quarantine', path]);
    record['quarantine'] = { present: quarantine.exitCode === 0, value: quarantine.stdout.trim() };
    if (expected !== 'dmg') {
      continue;
    }
    const mount = join(downloadDirectory, `mount-${architecture}`);
    // Playwright saves under a random extensionless name, which stapler cannot classify. A hard link gives Apple's
    // tools the visitor's file name over the same bytes and the same quarantine attribute.
    const image = join(dirname(path), name);
    // oxlint-disable-next-line no-await-in-loop -- As above.
    await hardLink(path, image);
    const trust: Array<Awaited<ReturnType<typeof tool>>> = [];
    // oxlint-disable-next-line no-await-in-loop -- Apple's tools inspect the one saved image in order.
    trust.push(await tool('hdiutil', ['verify', image]));
    // oxlint-disable-next-line no-await-in-loop -- As above.
    trust.push(await tool('spctl', ['-a', '-t', 'open', '--context', 'context:primary-signature', '-vv', image]));
    // oxlint-disable-next-line no-await-in-loop -- As above.
    trust.push(await tool('xcrun', ['stapler', 'validate', image]));
    // oxlint-disable-next-line no-await-in-loop -- As above.
    const attach = await tool('hdiutil', [
      'attach',
      '-readonly',
      '-nobrowse',
      '-noautoopen',
      '-mountpoint',
      mount,
      image,
    ]);
    trust.push(attach);
    if (attach.exitCode === 0) {
      // oxlint-disable-next-line no-await-in-loop -- As above.
      const listing = await tool('ls', ['-la', mount]);
      record['layout'] = listing.stdout;
      check(/ Applications -> \/Applications/u.test(listing.stdout), `${name} has no Applications shortcut`);
      // oxlint-disable-next-line no-await-in-loop -- As above.
      trust.push(await tool('codesign', ['--verify', '--deep', '--strict', '--verbose=2', join(mount, 'Tau.app')]));
      // oxlint-disable-next-line no-await-in-loop -- As above.
      trust.push(await tool('codesign', ['-dv', '--verbose=2', join(mount, 'Tau.app')]));
      // oxlint-disable-next-line no-await-in-loop -- As above.
      trust.push(await tool('hdiutil', ['detach', mount]));
    }
    record['trust'] = trust;
    for (const result of trust) {
      check(result.exitCode === 0, `${name}: ${result.command} exited ${result.exitCode}`);
    }
  }

  // ZIP alternatives and the updater feeds, fetched in full: the updater keeps ZIPs whatever the website shows.
  const archives = [
    ...new Set(buttons.filter((button) => button.role.startsWith('alternative:')).map((button) => button.href)),
  ];
  const zipAlternatives: unknown[] = [];
  for (const href of archives) {
    // oxlint-disable-next-line no-await-in-loop -- Sequential full downloads bound the runner's bandwidth and disk.
    const result = await fetchInFull(href);
    const name = basename(new URL(href).pathname);
    check(result.status === 200, `${href} returned ${result.status}`);
    check(name.endsWith('.zip'), `Alternative ${href} is not a ZIP`);
    zipAlternatives.push({
      ...result,
      body: undefined,
      catalog: compareWithCatalog({ name, url: href, received: result, required: expected === 'dmg' }),
    });
  }
  const updaterFeeds: unknown[] = [];
  for (const architecture of macArchitectures) {
    const url = `${downloadsOrigin}/latest/desktop-update-darwin-${architecture}.json`;
    // oxlint-disable-next-line no-await-in-loop -- Two small sequential reads.
    const result = await fetchInFull(url, true);
    check(result.status === 200, `${url} returned ${result.status}`);
    if (result.body) {
      // oxlint-disable-next-line no-await-in-loop -- As above.
      await writeFile(join(output, `desktop-update-darwin-${architecture}.json`), result.body);
    }
    let feed: unknown;
    try {
      feed = result.body ? (JSON.parse(result.body.toString('utf8')) as unknown) : undefined;
    } catch {
      feed = undefined;
    }
    // A DMG never enters the update payload.
    check(!JSON.stringify(feed ?? '').includes('.dmg'), `${url} names a DMG`);
    updaterFeeds.push({ ...result, body: undefined, feed });
  }

  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    serviceWorkers: injectCatalog404 ? 'block' : 'allow',
  });
  const mobilePage = await mobile.newPage();
  await injectMissingCatalog(mobilePage, 'mobile');
  await mobilePage.goto(pageUrl.href, { waitUntil: 'networkidle' });
  await mobilePage.screenshot({ path: join(output, 'download-page-mobile.png'), fullPage: true });
  const mobileOverflow = await mobilePage.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  check(!mobileOverflow, 'The download page scrolls horizontally at 390 px');
  if (injectCatalog404) {
    check(
      injectedRequests.some((request) => request.viewport === 'mobile'),
      'The mobile browser did not receive the injected catalog 404',
    );
  }
  await mobile.close();

  Object.assign(evidence, {
    page: {
      status: response?.status(),
      headers: Object.fromEntries(
        Object.entries(response?.headers() ?? {}).filter(([name]) =>
          ['date', 'etag', 'age', 'last-modified', 'cache-status', 'x-nf-request-id', 'server'].includes(name),
        ),
      ),
      catalogRequests,
      consoleErrors,
      instructions,
      note,
      details,
      otherPlatforms: others,
      mobileOverflow,
    },
    buttons,
    betaLinks,
    macZipLinks,
    downloads,
    zipAlternatives,
    updaterFeeds,
  });
  await context.close();
} catch (error) {
  // An unreachable page or a broken flow still leaves a summary that says what failed.
  failures.push(`Evidence capture stopped: ${String(error)}`);
} finally {
  await browser.close();
  await rm(downloadDirectory, { recursive: true, force: true });
}

const productVersion = await tool('sw_vers', ['-productVersion']);
const summary = {
  schemaVersion: 1,
  capturedAt,
  completedAt: new Date().toISOString(),
  pageUrl: pageUrl.href,
  expect: expected,
  failureInjection: injectCatalog404
    ? { kind: 'catalog-http-404', scope: 'fresh-browser-only', url: catalogUrl, requests: injectedRequests }
    : undefined,
  runner: {
    platform: platform(),
    arch: arch(),
    release: release(),
    productVersion: productVersion.stdout.trim(),
    github: {
      runId: process.env['GITHUB_RUN_ID'],
      runUrl: process.env['GITHUB_RUN_ID']
        ? `${process.env['GITHUB_SERVER_URL']}/${process.env['GITHUB_REPOSITORY']}/actions/runs/${process.env['GITHUB_RUN_ID']}`
        : undefined,
      sha: process.env['GITHUB_SHA'],
    },
  },
  catalog: {
    url: catalogUrl,
    status: catalogResponse.status,
    bytes: catalogResponse.bytes,
    sha256: catalogResponse.sha256,
    tag: catalog?.tag,
    version: catalog?.version,
    sourceCommit: catalog?.sourceCommit,
    channel: catalog?.channel,
  },
  ...evidence,
  failures,
  passed: failures.length === 0,
};
await writeFile(join(output, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
// Log the full public evidence so reviewers can inspect it without downloading the artifact.
console.log(JSON.stringify(summary, null, 2));
process.exitCode = failures.length === 0 ? 0 : 1;
