import {
  bannedPageWords,
  createDesktopDownloadCatalog,
  detectDesktopPlatform,
  desktopDownloadHref,
} from '#www/downloads.js';
import { projection } from '#www/download-catalog.fixture.js';
import { test, expect, vi } from 'vitest';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { ctaPlacements, sanitizeEvent } from '#www/analytics.js';
import { appHomeMarker, environmentHref, heroIdeaTextLimit, stagingDesktopNote } from '#www/environment.js';
import { PublishedArticleContent } from '#www/page-components.js';
import { content as home } from '#app/routes/home.js';
import { content as product } from '#app/routes/product.js';
import { content as useCases } from '#app/routes/use-cases.js';
import { content as useCasesPrototyping } from '#app/routes/use-cases-prototyping.js';
import { content as useCasesEngineering } from '#app/routes/use-cases-engineering.js';
import { content as useCasesLearning } from '#app/routes/use-cases-learning.js';
import { content as vision } from '#app/routes/vision.js';
import { content as pricing } from '#app/routes/pricing.js';
import { content as contact } from '#app/routes/contact.js';
import { content as download } from '#app/routes/download.js';
import { content as blog } from '#app/routes/blog.js';
import { content as privacy } from '#app/routes/privacy.js';
import { content as legal } from '#app/routes/legal.js';
import { content as notFound } from '#app/routes/not-found.js';
import { validateArticles } from '#www/editorial.js';
import { siteConfiguration } from '#app/config.server.js';
import { loader as sitemap } from '#app/routes/sitemap.js';
import { loader as robots } from '#app/routes/robots.js';
import { loader as llms } from '#app/routes/llms.js';
import { agentPage } from '#www/agent-page.js';
const bodies = [
  home,
  product,
  useCases,
  useCasesPrototyping,
  useCasesEngineering,
  useCasesLearning,
  vision,
  pricing,
  contact,
  download,
  blog,
  privacy,
  legal,
  notFound,
];

const eventId = '83efb3b9-a92c-444f-99ef-c67f8c9573d7';
test('should allowlist analytics and drop secrets, identifiers and unknown events', () => {
  const input = {
    name: 'marketing_page_view',
    page: '/',
    campaign: 'secret@example.com',
    eventId,
    token: 'secret',
    userId: 'alice',
    url: 'https://tau.new/?token=abc',
  };
  expect(sanitizeEvent(input)).toEqual({
    event: 'marketing_page_view',
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Preserve the external environment, browser or wire-contract field name.
    event_id: eventId,
    page: '/',
  });
  expect(sanitizeEvent({ name: 'signup_completed', page: '/', eventId })).toBeUndefined();
  expect(
    sanitizeEvent({
      name: 'marketing_page_view',
      page: '/invitations/bearer',
      eventId,
    }),
  ).toBeUndefined();
  expect(
    sanitizeEvent({
      name: 'marketing_page_view',
      page: '/',
      eventId: 'user@example.com',
    }),
  ).toBeUndefined();
});
test('should render every page with one heading and enumerated CTA placements', () => {
  for (const body of bodies) {
    const html = renderToStaticMarkup(<MemoryRouter>{body()}</MemoryRouter>);
    expect(html.match(/<h1[ >]/gu)).toHaveLength(1);
    expect(html).not.toContain('&lt;svg');
    for (const match of html.matchAll(/data-placement="([^"]*)"/gu)) {
      expect(ctaPlacements.has(match[1] ?? '')).toBe(true);
    }
  }
});
test('should reject unsafe origins and analytics sinks', () => {
  for (const environment of [
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Preserve the external environment, browser or wire-contract field name.
    { WWW_ORIGIN: 'https://name:secret@example.com/' },
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Preserve the external environment, browser or wire-contract field name.
    { WWW_ANALYTICS_ENDPOINT: 'https://tracker.example/collect' },
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Preserve the external environment, browser or wire-contract field name.
    { WWW_ORIGIN: 'https://example.com/?token=secret' },
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Preserve the external environment, browser or wire-contract field name.
    { WWW_LAUNCH: 'true' },
  ]) {
    expect(() => siteConfiguration(environment)).toThrow(Error);
  }
});
test('should exclude preview pages from the sitemap and advertise launch sitemap', async () => {
  vi.stubEnv('WWW_ORIGIN', 'https://tau.new');
  try {
    vi.stubEnv('WWW_LAUNCH', 'false');
    expect(await sitemap().text()).not.toContain('<loc>');
    expect(await robots().text()).not.toContain('Sitemap:');
    vi.stubEnv('WWW_LAUNCH', 'true');
    const xml = await sitemap().text();
    expect(xml).toContain('<loc>https://tau.new/product/</loc>');
    expect(xml).toContain('<loc>https://tau.new/legal/privacy/</loc>');
    expect(xml).not.toContain('404');
    expect(await robots().text()).toContain('Sitemap: https://tau.new/sitemap.xml');
  } finally {
    vi.unstubAllEnvs();
  }
});
test('should serve the agent page as plain-text Markdown naming the configured origin', async () => {
  vi.stubEnv('WWW_ORIGIN', 'https://taucad.dev');
  try {
    const response = llms();
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    const text = await response.text();
    expect(text.startsWith('# Tau\n\n> Tau is code-CAD')).toBe(true);
    expect(text.match(/^# /gmu)).toHaveLength(1);
    expect(text).toContain('[Tau app](https://taucad.dev) and [Tau Desktop](https://taucad.dev/download/)');
    // Lighthouse's llms-txt audit needs a Markdown link, as llmstxt.org lists its links.
    expect(text).toMatch(/^- \[.+\]\(https:\/\/.+\)/mu);
    expect(text).toContain('    npm install -g @taucad/cli@beta\n');
    expect(text).not.toMatch(/\{(?:origin|release)\}|\n\n\n/u);
    expect(text).not.toContain('Current release');
    vi.stubEnv('WWW_PLUGIN_VERSION', '0.1.0-beta.7');
    expect(await llms().text()).toContain('\n\nCurrent release: 0.1.0-beta.7 (npm tag `beta`).\n\n## Install');
  } finally {
    vi.unstubAllEnvs();
  }
});
test('should fall back to the app origin and print a release line only when given one', () => {
  expect(agentPage({ origin: '' })).toContain(
    '[Tau app](https://tau.new) and [Tau Desktop](https://tau.new/download/)',
  );
  const released = agentPage({
    origin: 'https://tau.new',
    release: 'Current release: 0.1.0-beta.7 (npm tag `beta`).',
  });
  expect(released).toContain('folder.\n\nCurrent release: 0.1.0-beta.7 (npm tag `beta`).\n\n## Install');
});
test('should serve the generated kernel digest without its markers', () => {
  const text = agentPage({ origin: 'https://tau.new' });
  expect(text).toContain('## Which kernel\n\nIf the project has no model file, choose a kernel before writing one.');
  expect(text).not.toContain('<!--');
  expect(text).not.toMatch(/\bDefault: replicad\b/u);
});
test('should reject unreviewed prose, unsafe slugs, invalid dates and duplicate articles', () => {
  const article = {
    status: 'published',
    authorship: 'human',
    author: 'Test writer',
    reviewedBy: 'Test editor',
    date: '2026-09-01',
    slug: 'test-article',
    title: 'Test article',
    description: 'Test metadata',
    paragraphs: ['A synthetic fixture, never a published article.'],
  };
  const now = new Date('2026-10-01');
  expect(validateArticles([article], now)).toEqual([article]);
  expect(validateArticles([{ status: 'draft' }], now)).toEqual([]);
  for (const change of [
    { authorship: 'generated' },
    { reviewedBy: '' },
    { slug: '../escape' },
    { date: '2026-02-31' },
    { date: '2027-01-01' },
    { paragraphs: [] },
  ]) {
    expect(() => validateArticles([{ ...article, ...change }], now)).toThrow(Error);
  }
  expect(() => validateArticles([article, article], now)).toThrow('Duplicate article slug');
});
test('should keep staging application links on staging and leave production unchanged', () => {
  expect(environmentHref('https://tau.new/projects/new', 'taucad.dev')).toBe('https://taucad.dev/projects/new');
  expect(environmentHref('https://docs.tau.new/', 'taucad.dev')).toBe('https://docs.taucad.dev/');
  expect(environmentHref('https://tau.new/projects/new', 'tau.new')).toBe('https://tau.new/projects/new');
  expect(stagingDesktopNote('tau.new')).toBeUndefined();
  expect(stagingDesktopNote('taucad.dev')).toContain('staging channel');
  expect(stagingDesktopNote('taucad.dev')).not.toMatch(/notari[sz]/iu);
  expect(environmentHref('https://downloads.tau.new/latest/Tau-macos-arm64.zip', 'taucad.dev')).toBe(
    'https://downloads.taucad.dev/latest/Tau-macos-arm64.zip',
  );
});

test('should render reviewed articles as escaped text and remove the empty blog state', () => {
  const [article] = validateArticles([
    {
      status: 'published',
      authorship: 'human',
      author: 'Fixture author',
      reviewedBy: 'Fixture reviewer',
      date: '2026-09-01',
      slug: 'fixture-article',
      title: 'Fixture <title>',
      description: 'Fixture summary',
      paragraphs: ['<script>alert("unsafe")</script>'],
    },
  ]);
  expect(article).toBeDefined();
  if (!article) {
    throw new Error('Expected validated article');
  }
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <PublishedArticleContent article={article} />
    </MemoryRouter>,
  );
  expect(html).toContain('Fixture &lt;title&gt;');
  expect(html).toContain('&lt;script&gt;');
  expect(html).not.toContain('<script>');
  expect(html).toMatch(/datetime="2026-09-01"/iu);
  expect(renderToStaticMarkup(<MemoryRouter>{blog(true)}</MemoryRouter>)).not.toContain('blog-empty');
});

test('should render download CTAs and every archive before JavaScript', () => {
  const html = renderToStaticMarkup(<MemoryRouter>{home()}</MemoryRouter>);
  // The hero's download is a text link to the page, relabelled for the visitor's system after hydration.
  const heroLink = /<a\b[^>]*data-placement="hero-download"[^>]*>/u.exec(html)?.[0];
  expect(heroLink).toContain('href="/download/"');
  expect(heroLink).toContain('data-host-download="page"');
  expect(html).toContain('Download the desktop app');
  const agentPrompt = /<div class="agent-prompt-field">.*?<\/div>/u.exec(html)?.[0];
  expect(agentPrompt).toContain('Install the Tau plugin from https://tau.new/llms.txt</code>');
  // The UI edge function names staging's agent page by matching this exact element: one text node, no markers.
  expect(renderToString(<MemoryRouter>{home()}</MemoryRouter>)).toContain(
    '<code id="agent-prompt-text">Install the Tau plugin from https://tau.new/llms.txt</code>',
  );
  // The copy control mounts after hydration; until then its slot holds the field's width.
  expect(html).not.toContain('data-placement="hero-agent"');
  expect(html).toContain('class="agent-prompt-slot"');
  const downloads = renderToStaticMarkup(<MemoryRouter>{download()}</MemoryRouter>);
  // The server cannot see the visitor's system: it renders the unknown visitor, and the page is complete without
  // JavaScript.
  expect(downloads.match(/<h1\b/gu)).toHaveLength(1);
  const hero = /<a\b[^>]*data-host-download="direct"[^>]*>.*?<\/a>/u.exec(downloads)?.[0];
  expect(hero).toContain('href="#downloads"');
  expect(hero).toMatch(/<span>Choose your platform<\/span> <span aria-hidden="true">↓<\/span>/u);
  expect(downloads).toContain('Mac · Windows · Linux');
  expect(downloads).toContain('<h2>Tau Desktop runs on Mac, Windows and Linux</h2>');
  for (const platform of ['windows', 'linux'] as const) {
    expect(downloads).toContain(desktopDownloadHref(platform));
    // Windows and Linux are untested on real devices: each entry carries the Intel beta's badge on its title row.
    const entry = new RegExp(
      `<div class="download-title"><a\\b[^>]*data-download-platform="${platform}"[^>]*>.*?</a>(<span data-slot="badge"[^>]*>Beta</span>)</div>`,
      'u',
    ).exec(downloads);
    const intelBadge = /<p [^>]*data-beta-route="macIntel">.*?(<span data-slot="badge"[^>]*>Beta<\/span>)/u.exec(
      downloads,
    );
    expect(entry?.[1]).toBeDefined();
    expect(entry?.[1]).toBe(intelBadge?.[1]);
  }
  // No Mac file is linked until a qualified catalog publishes its DMG: the Mac entry holds only the Intel beta line,
  // one quiet line with its badge, never a peer download and never a qualified route.
  const macEntry = /<li data-platform-entry="mac">(.*?)<\/li>/u.exec(downloads)?.[1];
  expect(macEntry).toMatch(/^<p class="fine download-variant" data-beta-route="macIntel">Intel Mac\? <a\b/u);
  expect(downloads.match(/Tau-macos[^"]*/gu)).toEqual(['Tau-macos-x64.dmg']);
  const intelBeta = /<p class="fine download-variant" data-beta-route="macIntel">.*?<\/p>/u.exec(downloads)?.[0];
  expect(intelBeta).toContain('href="https://downloads.tau.new/latest/Tau-macos-x64.dmg"');
  expect(intelBeta).toMatch(
    /^<p [^>]*>Intel Mac\? <a\b[^>]*data-download-beta="macIntel"[^>]*>Download the Intel beta DMG<\/a> <span data-slot="badge"/u,
  );
  expect(intelBeta).not.toContain('<svg');
  expect(intelBeta).not.toContain('data-download-platform');
  // The icon is the link's own child, so each download link's icon padding applies.
  expect(downloads).toMatch(/<a\b[^>]*data-download-platform="windows"[^>]*><svg/u);
  const badged = [...downloads.matchAll(/<div class="download-title">(.*?)<\/div>/gu)]
    .filter(([row]) => /data-slot="badge"[^>]*>Beta</u.test(row))
    .map(([row]) => /<span>(Download [^<]+)<\/span>/u.exec(row)?.[1]);
  expect(badged).toEqual(['Download for Windows', 'Download for Linux']);
  expect(downloads).toContain('Windows 11, 64-bit · ZIP');
  expect(downloads).toContain('x64 · tar.gz');
  // Outside the Intel beta line no DMG is offered until a qualified catalog publishes one.
  expect(downloads.replace(intelBeta ?? '', '')).not.toMatch(/Download[^<]*DMG|\.dmg/u);
  // Three closed sections, one per platform. The fragment target is inside each, so `#linux` reveals it without script.
  expect(
    [
      ...downloads.matchAll(
        /<details data-platform-reference="([a-z]+)"( open="")?><summary>.*?<\/summary><div class="installer-guide-body" id="([a-z]+)">/gu,
      ),
    ].map((match) => [match[1], match[2], match[3]]),
  ).toEqual([
    ['mac', undefined, 'mac'],
    ['windows', undefined, 'windows'],
    ['linux', undefined, 'linux'],
  ]);
  expect(downloads).toContain('<h2>Install, update and uninstall</h2>');
  for (const word of bannedPageWords) {
    expect(downloads).not.toContain(word);
  }
  // With the catalog read by the server, the first paint already links each platform's own file.
  const catalog = createDesktopDownloadCatalog({ enabled: true, channel: 'production', qualification: projection() })!;
  const enabled = renderToStaticMarkup(
    <MemoryRouter>
      {download({ channel: 'production', catalog, hasIntelDmg: true, hasAptSources: false, aptFingerprint: undefined })}
    </MemoryRouter>,
  );
  expect(enabled).toContain('href="https://downloads.tau.new/releases/desktop%400.2.0/Tau-macos-arm64.dmg"');
  expect(enabled).toContain('href="https://downloads.tau.new/releases/desktop%400.2.0/Tau-win32-x64.exe"');
  expect(enabled).toContain('Version 0.2.0 · macOS 13 or later');
  expect(enabled).not.toContain('Couldn’t load');
  // A failed server read renders the failure state, with its retry, on first paint.
  const failed = renderToStaticMarkup(
    <MemoryRouter>
      {download({
        channel: 'production',
        catalog: 'failed',
        hasIntelDmg: undefined,
        hasAptSources: false,
        aptFingerprint: undefined,
      })}
    </MemoryRouter>,
  );
  expect(failed).toContain('Couldn’t load the Mac download.');
});

test('should recommend supported desktop hosts and keep mobile or unknown hosts neutral', () => {
  const cases: Array<[Parameters<typeof detectDesktopPlatform>[0], ReturnType<typeof detectDesktopPlatform>]> = [
    [{ userAgentData: { platform: 'macOS' } }, 'mac'],
    [
      {
        platform: 'MacIntel',
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      },
      'mac',
    ],
    [{ userAgentData: { platform: 'Windows' } }, 'windows'],
    [{ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, 'windows'],
    [{ platform: 'Linux x86_64' }, 'linux'],
    [
      {
        userAgentData: { platform: 'Android', mobile: true },
        platform: 'Linux armv8l',
      },
      undefined,
    ],
    [{ platform: 'MacIntel', maxTouchPoints: 5 }, undefined],
    [{ userAgent: 'Mozilla/5.0 (X11; CrOS x86_64)' }, undefined],
    [{ platform: 'Linux aarch64' }, undefined],
    [{}, undefined],
  ];
  for (const [browser, expected] of cases) {
    expect(detectDesktopPlatform(browser)).toBe(expected);
  }
});

test('should reject Linux ARM hints even when another hint only names Linux', () => {
  for (const architecture of ['aarch64', 'armv8l', 'arm64']) {
    for (const browser of [
      {
        userAgentData: { platform: 'Linux' },
        platform: `Linux ${architecture}`,
        userAgent: 'Mozilla/5.0 (X11; Linux)',
      },
      {
        userAgentData: { platform: `Linux ${architecture}` },
        platform: 'Linux',
      },
      {
        userAgentData: { platform: 'Linux' },
        userAgent: `Mozilla/5.0 (X11; Linux ${architecture})`,
      },
    ]) {
      expect(detectDesktopPlatform(browser)).toBeUndefined();
    }
  }
});

test('should open the app home from the hero composer without putting the idea in the address', () => {
  const html = renderToStaticMarkup(<MemoryRouter>{home()}</MemoryRouter>);
  const form = /<form\b[^>]*data-hero-composer[^>]*>.*?<\/form>/u.exec(html)?.[0] ?? '';
  expect(form).toMatch(/<form\b[^>]*action="\/"[^>]*method="get"/u);
  // The submit button is the form's only named control, so the address is exactly `/?app=`: the app's Home.
  expect(form.match(/\bname="/gu)).toHaveLength(1);
  const submit = /<button\b[^>]*type="submit"[^>]*>/u.exec(form)?.[0];
  expect(submit).toContain(`name="${appHomeMarker}"`);
  expect(submit).toContain('value=""');
  expect(submit).toContain('data-placement="hero"');
  const field = /<textarea\b[^>]*>/u.exec(form)?.[0];
  expect(field).toContain(`maxLength="${heroIdeaTextLimit}"`);
  expect(field).not.toContain('name=');
  expect(form).toMatch(/<label\b[^>]*for="hero-idea"/u);
  // Three starters open bundled examples; the first is the drone the page is about.
  const starters = [...html.matchAll(/<a\b[^>]*data-placement="hero-starter"[^>]*>/gu)].map(([tag]) => tag);
  expect(starters).toHaveLength(3);
  expect(starters[0]).toContain('href="/s/builtin~replicad.wren-85-micro-drone"');
  expect(/<a\b[^>]*data-placement="project"[^>]*>/u.exec(html)?.[0]).toContain(
    'href="/s/builtin~replicad.wren-85-micro-drone"',
  );
});

test('should keep the homepage to its bands, words and claims', () => {
  const html = renderToStaticMarkup(<MemoryRouter>{home()}</MemoryRouter>);
  const bands = html.split(/(?=<section\b)/u).filter((part) => part.startsWith('<section'));
  expect(bands.length).toBeLessThanOrEqual(6);
  const words = (markup: string): number =>
    markup
      .replaceAll(/<[^>]+>/gu, ' ')
      .split(/\s+/u)
      .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  expect(words(html)).toBeLessThanOrEqual(400);
  for (const band of bands) {
    expect(words(band)).toBeLessThanOrEqual(90);
  }
  const heading = /<h1[^>]*>(?<text>.*?)<\/h1>/u.exec(html)?.groups?.['text'] ?? '';
  expect(words(heading)).toBeLessThanOrEqual(8);
  const lead = /<p class="lead">(?<text>.*?)<\/p>/u.exec(html)?.groups?.['text'] ?? '';
  expect(words(lead)).toBeGreaterThan(0);
  expect(words(lead)).toBeLessThanOrEqual(25);
  // Only what ships by default: no verification claim, no disclaimer, and the retired gearbox story is gone.
  expect(html).not.toMatch(/geospec|inconclusive|verif|coming soon|illustrat/iu);
  expect(html).not.toMatch(/data-story|hero-gearbox|data-hero-stage/u);
  // The same primary action, under one label, in the hero and the closing.
  expect(html.match(/Start designing/gu)?.length).toBeGreaterThanOrEqual(2);
  // Every drone image declares its size, and each themed family has a dark source.
  for (const [image] of html.matchAll(/<img\b[^>]*drone-[^>]*>/gu)) {
    expect(image).toMatch(/width="\d+"/u);
    expect(image).toMatch(/height="\d+"/u);
  }
  expect(html.match(/<source\b[^>]*media="\(prefers-color-scheme: dark\)"/gu)?.length).toBeGreaterThanOrEqual(8);
});

test('should name GeoSpec on no marketing page outside the legal documents', () => {
  for (const body of bodies.filter((body) => body !== legal && body !== privacy)) {
    expect(renderToStaticMarkup(<MemoryRouter>{body()}</MemoryRouter>)).not.toMatch(/geospec/iu);
  }
  expect(agentPage({ origin: 'https://tau.new' }).split('## Kernels')[0]).not.toMatch(/geospec/iu);
});

test('should start every new project from the app home', () => {
  for (const [placement, html] of [
    ['product', renderToStaticMarkup(<MemoryRouter>{product()}</MemoryRouter>)],
    ['pricing-free', renderToStaticMarkup(<MemoryRouter>{pricing()}</MemoryRouter>)],
  ] as const) {
    const link = new RegExp(`<a\\b[^>]*data-placement="${placement}"[^>]*>`, 'u').exec(html)?.[0];
    expect(link).toContain('href="/?app"');
    // The entry script writes the app preference before following it, so `/` opens the app, not this site.
    expect(link).toContain('data-open-app=""');
  }
});

test('should draw the pricing page from the shared plan cards and catalogue', () => {
  const html = renderToStaticMarkup(<MemoryRouter>{pricing()}</MemoryRouter>);
  expect(html.match(/data-slot="plan-card"/gu)).toHaveLength(3);
  // Features still in development carry the coming-soon icon, and one legend under the cards explains it.
  expect(html).toContain('data-coming-soon');
  expect(html.match(/data-slot="coming-soon-legend"/gu)).toHaveLength(1);
  expect(html).toContain('1 GB cloud backup and sync');
  expect(html).not.toContain('US$');
  const pro = /<a\b[^>]*data-placement="pricing-pro"[^>]*>/u.exec(html)?.[0];
  expect(pro).toContain('settings=billing');
  expect(html).toContain('Upgrade to Pro');
});
