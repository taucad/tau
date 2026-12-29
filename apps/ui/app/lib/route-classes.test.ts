// @vitest-environment node
/**
 * The route-class registry (progressive loading P1) and the static-shell routing it generates (PL3).
 *
 * The deployed site routes a request in Netlify's order: edge functions (the static shell one rewrites a project URL
 * to the shell's file), then, since the React Router function at `/*` is registered with `preferStatic`, the redirect
 * rules in file order and the static files, then the function. This file models that chain from the generated
 * configuration and checks it against every `/w/…` shape the app or a visitor can send, and against the URLs that must
 * never reach a shell. A wrong rewrite would serve the wrong document to every project URL, so the table is exhaustive
 * by shape, not a sample.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { matchPath } from 'react-router';
import { describe, expect, it } from 'vitest';
import { metaConfig } from '#constants/meta.constants.js';
import {
  appStartUrl,
  bootWorkers,
  classesOwningRoute,
  homeAppEntry,
  edgeShellClasses,
  fillClassIds,
  routeClassOfRouteId,
  isStaticShellPath,
  netlifyShellRedirects,
  offlineNoticeFile,
  prerenderedFiles,
  renderNetlifyShellRouting,
  rewriteShellClasses,
  routeClasses,
  shellDocumentFile,
  shellSentinel,
  shellSkewCookie,
  startsFill,
  staticShellClasses,
  staticShellEdgePaths,
  staticShellFor,
  workerRouteClasses,
} from '#lib/route-classes.js';
import { skewProtectionCookie, skewProtectionCookieName } from '#lib/skew-protection.server.js';
import { listSitemapPaths, listStaticPrerenderPaths } from '#lib/static-paths.js';
/* oxlint-disable eslint/no-restricted-imports -- Netlify bundles every file in edge-functions/, outside the app alias root. */
import {
  homeShellDocument,
  config as marketingEdge,
  selectDelivery,
  shellSkewCookie as marketingShellSkewCookie,
} from '../../netlify/edge-functions/marketing.js';
import { config as marketingEventsEdge } from '../../netlify/edge-functions/marketing-events.js';
import { config as posthogEdge } from '../../netlify/edge-functions/posthog.js';
import {
  config as staticShellEdge,
  projectShellDocument,
  shellSkewCookieExpiry,
} from '../../netlify/edge-functions/static-shell.js';
/* oxlint-enable eslint/no-restricted-imports */

const appRoot = resolve(import.meta.dirname, '..');
const uiRoot = resolve(appRoot, '..');
const routesRoot = join(appRoot, 'routes');
const toml = readFileSync(join(uiRoot, 'netlify.toml'), 'utf8');

/** Every `app/routes` entry `flatRoutes` turns into a route: a directory with a `route` module, or a route file. */
const routeEntries = readdirSync(routesRoot, { withFileTypes: true })
  .filter((entry) =>
    entry.isDirectory()
      ? ['tsx', 'ts'].some((extension) => existsSync(join(routesRoot, entry.name, `route.${extension}`)))
      : /\.tsx?$/u.test(entry.name) && !/\.(?:test|spec)\.tsx?$/u.test(entry.name),
  )
  .map((entry) => entry.name);

/**
 * Whether the static shell edge function runs on a pathname: Netlify's compiled form of its paths, each URLPattern plus
 * the optional trailing slash `@netlify/edge-bundler` appends to every expression.
 */
const runsStaticShellEdge = (pathname: string): boolean =>
  staticShellEdge.path.some((path) => {
    const pattern = new URLPattern({ pathname: path });
    return pattern.test({ pathname }) || (pathname.endsWith('/') && pattern.test({ pathname: pathname.slice(0, -1) }));
  });

/** Every `[[redirects]]` rule of the checked-in `netlify.toml`, generated or not, in file order. */
const tomlRedirects = [...toml.matchAll(/\[\[redirects\]\]\nfrom = "([^"]+)"\nto = "([^"]+)"\nstatus = (\d+)/gu)].map(
  ([, from = '', to = '', status = '0']) => ({ from, to, status: Number(status) }),
);

/** Netlify's redirect `from` matching: literal segments, `:name` for one segment, a trailing `*` for the rest. */
const redirectMatches = (from: string, url: URL): boolean => {
  const isHostRule = /^https?:\/\//u.test(from);
  const fromUrl = isHostRule ? new URL(from.replace('/*', '/__splat__')) : undefined;
  if (fromUrl !== undefined && fromUrl.host !== url.host) {
    return false;
  }
  const pattern = (fromUrl === undefined ? from : fromUrl.pathname.replace('/__splat__', '/*')).split('/');
  const segments = url.pathname.split('/');
  for (const [index, part] of pattern.entries()) {
    if (part === '*') {
      return true;
    }
    const segment = segments[index];
    if (segment === undefined || (part.startsWith(':') ? segment === '' : segment !== part)) {
      return false;
    }
  }
  return segments.length === pattern.length;
};

type Routed =
  | Readonly<{ kind: 'function' }>
  | Readonly<{ kind: 'rewrite'; to: string }>
  | Readonly<{ kind: 'redirect'; to: string; status: number }>;

/**
 * Where the deployed site sends a request: the static shell edge function (which passes the `www` alias on), then every
 * redirect rule of `netlify.toml` before the `preferStatic` function, then the function.
 */
const route = (href: string): Routed => {
  const url = new URL(href, `https://${metaConfig.appDomain}`);
  if (url.hostname.split('.')[0] !== 'www' && runsStaticShellEdge(url.pathname)) {
    return { kind: 'rewrite', to: projectShellDocument };
  }
  const rule = tomlRedirects.find((candidate) => redirectMatches(candidate.from, url));
  if (rule === undefined) {
    return { kind: 'function' };
  }
  if (rule.status === 200) {
    return { kind: 'rewrite', to: rule.to };
  }
  const splat = url.pathname.split('/').slice(2).join('/');
  return { kind: 'redirect', status: rule.status, to: rule.to.replace(':splat', splat) };
};

const projectClass = staticShellClasses.find((routeClass) => routeClass.id === 'project');
const projectShell = projectClass === undefined ? '' : `/${shellDocumentFile(projectClass)}`;
const homeClass = staticShellClasses.find((routeClass) => routeClass.id === 'home');

describe('route-class registry', () => {
  it('should give every route module exactly one class', () => {
    expect(routeEntries.length).toBeGreaterThan(40);
    const unclassed = routeEntries.filter((entry) => classesOwningRoute(entry).length !== 1);
    expect(unclassed, 'a route must state how its documents are delivered').toStrictEqual([]);
  });

  it('should name only routes that exist', () => {
    for (const routeClass of routeClasses) {
      for (const owned of routeClass.routes) {
        const claimed = owned.endsWith('*')
          ? routeEntries.some((entry) => entry.startsWith(owned.slice(0, -1)))
          : routeEntries.includes(owned);
        expect(claimed, `${routeClass.id} names ${owned}`).toBe(true);
      }
    }
  });

  it('should keep each class id unique', () => {
    const ids = routeClasses.map((routeClass) => routeClass.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(staticShellClasses)('should serve the $label shell from one route whose pattern is its match', (shell) => {
    expect(shell.routes).toHaveLength(1);
    const [entry] = shell.routes;
    // `flatRoutes`: dots separate segments, `$name` is a parameter, `_index` is the parent's index route.
    const pattern = `/${(entry ?? '')
      .split('.')
      .filter((segment) => segment !== '_index')
      .map((segment) => segment.replace(/^\$/u, ':'))
      .join('/')}`;
    expect(pattern).toBe(shell.match);
    expect(shell.shellPath).toBe(shell.match.replaceAll(/:\w+/gu, shellSentinel));
    expect(isStaticShellPath(shell.shellPath)).toBe(true);
    expect(isStaticShellPath(`${shell.shellPath}/`)).toBe(true);
  });

  it('should prerender every shell and advertise none in the sitemap', () => {
    for (const shell of staticShellClasses) {
      expect(listStaticPrerenderPaths()).toContain(shell.shellPath);
      expect(listSitemapPaths()).not.toContain(shell.shellPath);
    }
  });
});

describe('static-shell routing on Netlify (PL3)', () => {
  it('should run the static shell edge function only on one-segment parameters that hold no dot', () => {
    expect(staticShellEdgePaths()).toStrictEqual([String.raw`/w/:workspace([^\/.]+)/:project([^\/.]+)`]);
  });

  it.each([
    ['a slug pair', '/w/home/bracket-v2'],
    ['a trailing slash', '/w/home/bracket-v2/'],
    ['ids', '/w/ws_01jx4k8m2n/proj_01jx4k9a7b'],
    ['percent-escaped Unicode slugs', '/w/%E2%9C%93-lab/%C3%A9t%C3%A9'],
    ['upper case (slugs fold case)', '/w/Home/Bracket-V2'],
    ['a query', '/w/home/bracket-v2?chat=chat_01&utm_source=mail'],
    ['a hash-free deep link with digits', '/w/home/project-1'],
    ['the shell itself', '/w/__shell/__shell'],
  ])('should rewrite %s to the project shell', (_shape, href) => {
    expect(route(href)).toStrictEqual({ kind: 'rewrite', to: projectShell });
    expect(staticShellFor(new URL(href, 'https://tau.new').pathname)?.id).toBe('project');
    // The prerendered route is the one React Router matches at the real URL, so params resolve to it on hydration.
    expect(matchPath('/w/:workspace/:project', new URL(href, 'https://tau.new').pathname)).not.toBeNull();
  });

  it.each([
    ['the project preview', '/w/home/bracket-v2/preview'],
    ['the project preview with a trailing slash', '/w/home/bracket-v2/preview/'],
    ['a deeper path', '/w/home/bracket-v2/files/main.ts'],
    ["a project document's data request", '/w/home/bracket-v2.data'],
    ['a data request with its routes', '/w/home/bracket-v2.data?_routes=root'],
    ["the preview's data request", '/w/home/bracket-v2/preview.data'],
    ['a dotted segment', '/w/home/bracket.v2'],
    ['a workspace alone', '/w/home'],
    ['a workspace with a trailing slash', '/w/home/'],
    ['a workspace data request', '/w/home.data'],
    ['an empty project segment', '/w/home//'],
    ['an empty workspace segment', '/w//bracket-v2'],
    ['the prefix alone', '/w'],
    ['the prefix with a slash', '/w/'],
    ['a look-alike prefix', '/wx/home/bracket-v2'],
    ['a look-alike file', '/w.data'],
    ['Home', '/'],
    ["Home's data request", '/_root.data'],
    ["Home's trailing-slash data request", '/_.data'],
    ["a project's trailing-slash data request", '/w/home/bracket-v2/_.data'],
    ["a workspace's trailing-slash data request", '/w/home/_.data'],
    ['the library', '/projects'],
    ['a new project', '/projects/new'],
    ['a publication', '/s/abc123'],
    ['the usage page', '/usage'],
    ['settings', '/settings/billing'],
    ['the API proxy', '/api/ph/e/'],
    ['a health endpoint', '/health/build'],
    ['a hashed asset', '/assets/route-Dq3Xc9.js'],
    ['an import link', '/import/https%3A%2F%2Fexample.com%2Fa.ts'],
    ['a marketing page', '/pricing'],
  ])('should leave %s to the function and its own static files', (_shape, href) => {
    expect(route(href)).toStrictEqual({ kind: 'function' });
    expect(staticShellFor(new URL(href, 'https://tau.new').pathname)).toBeUndefined();
  });

  it('should redirect a project URL on the www alias to the apex, as the root loader does, path and query kept', () => {
    expect(route('https://www.tau.new/w/home/bracket-v2?chat=chat_01')).toStrictEqual({
      kind: 'redirect',
      status: 301,
      to: 'https://tau.new/w/home/bracket-v2',
    });
    // Netlify passes the query string through a redirect that does not match on it.
    expect(netlifyShellRedirects(metaConfig.appDomain)[0]).toStrictEqual({
      from: 'https://www.tau.new/w/*',
      to: 'https://tau.new/w/:splat',
      status: 301,
      force: true,
    });
  });

  it('should serve the shell for exactly the URLs a shell class claims, and every other shape from the function', () => {
    const shapes = [
      '/w/a/b',
      '/w/a/b/',
      '/w/A-1/b_2',
      '/w/%20/x',
      '/w/a/b/c',
      '/w/a.b/c',
      '/w/a/b.c',
      '/w/a//',
      '/w//',
    ];
    for (const pathname of shapes) {
      expect(route(pathname).kind, pathname).toBe(staticShellFor(pathname) === undefined ? 'function' : 'rewrite');
    }
  });

  /* N-3: a 200 rewrite of `/w/:workspace/:project` matched `<project>.data` too, and `preferStatic` let it answer before
   * the function, so the project's data request got the shell's HTML ("Unable to decode turbo-stream response"). */
  it("should keep every rule of netlify.toml off a project's data request, which a rule would answer before the function", () => {
    for (const href of [
      '/w/home/new-project.data',
      '/w/home/new-project.data?_routes=root,routes/w.$workspace.$project',
      '/w/home/new-project/_.data',
      '/w/ws_01jx4k8m2n/proj_01jx4k9a7b.data',
    ]) {
      const url = new URL(href, 'https://tau.new');
      expect(
        tomlRedirects.filter((rule) => redirectMatches(rule.from, url)),
        href,
      ).toStrictEqual([]);
      expect(route(href), href).toStrictEqual({ kind: 'function' });
    }
    // The rule this replaces matched the data request, which is why no rule may rewrite to a shell.
    expect(redirectMatches('/w/:workspace/:project', new URL('https://tau.new/w/home/new-project.data'))).toBe(true);
    expect(tomlRedirects.filter((rule) => rule.status === 200)).toStrictEqual([]);
  });

  it('should keep the shell URLs out of every edge function but the static shell one', () => {
    const shellUrls = ['/w/home/bracket-v2', '/w/home/bracket-v2/', '/w/__shell/__shell'];
    const edgePaths = [marketingEdge.path, marketingEventsEdge.path, posthogEdge.path].flat();
    for (const edgePath of edgePaths) {
      const pattern = new URLPattern({ pathname: edgePath });
      for (const pathname of shellUrls) {
        expect(pattern.test({ pathname }), `${edgePath} would run before ${pathname}`).toBe(false);
      }
    }
  });

  it('should run the static shell edge function on exactly the URLs a shell class claims', () => {
    expect(staticShellEdge.path).toStrictEqual(staticShellEdgePaths());
    const shapes = [
      '/w/home/bracket-v2',
      '/w/home/bracket-v2/',
      '/w/__shell/__shell',
      '/w/home/bracket-v2.data',
      '/w/home/bracket-v2/preview',
      '/w/home/bracket-v2/preview.data',
      '/w/home',
      '/w/a//',
      '/',
    ];
    for (const pathname of shapes) {
      expect(runsStaticShellEdge(pathname), pathname).toBe(staticShellFor(pathname) !== undefined);
    }
  });
});

describe('the Home shell behind the marketing edge function (PL4)', () => {
  it('should be the static shell of the index route, prerendered at `/`', () => {
    expect(homeClass).toMatchObject({ delivery: 'static-shell', via: 'edge', match: '/', shellPath: '/' });
    expect(classesOwningRoute('_index').map((routeClass) => routeClass.id)).toStrictEqual(['home']);
    expect(isStaticShellPath('/')).toBe(true);
  });

  it('should be the file the marketing edge function rewrites `/` to', () => {
    expect(homeClass === undefined ? undefined : `/${shellDocumentFile(homeClass)}`).toBe(homeShellDocument);
    expect(marketingEdge.path).toContain('/');
  });

  it("should expire the skew cookie as the project shell's static header does", () => {
    expect(marketingShellSkewCookie).toBe(shellSkewCookie(skewProtectionCookieName));
  });

  it('should add no function exclusion, rewrite or header rule: the edge function alone chooses it', () => {
    expect(staticShellEdgePaths()).toHaveLength(rewriteShellClasses.length);
    for (const rule of netlifyShellRedirects(metaConfig.appDomain)) {
      expect(redirectMatches(rule.from, new URL('https://tau.new/')), rule.from).toBe(false);
      expect(redirectMatches(rule.from, new URL('https://www.tau.new/')), rule.from).toBe(false);
    }
    // `/`, the root data request by either name and `/?…` reach the function as before whenever the edge function
    // passes them on.
    for (const href of [
      '/',
      '/?app',
      '/_root.data',
      '/_root.data?_routes=root,routes/_index',
      '/_.data',
      '/_.data?_routes=root,routes/_index',
      '/index.html',
    ]) {
      expect(route(href), href).toStrictEqual({ kind: 'function' });
    }
    expect(staticShellFor('/')).toBeUndefined();
  });
});

describe('generated Netlify configuration', () => {
  it('should hold the generated routing block verbatim', () => {
    const block = /# BEGIN static shell routing\n([\s\S]*?)# END static shell routing\n/u.exec(toml)?.[1];
    expect(block).toBe(
      `${renderNetlifyShellRouting({ canonicalHost: metaConfig.appDomain, skewCookieName: skewProtectionCookieName })}`,
    );
  });

  it('should exclude nothing from the function, so it renders any document the edge function passes on', () => {
    const viteConfig = readFileSync(join(uiRoot, 'vite.config.ts'), 'utf8');
    expect(viteConfig).toContain('netlifyReactRouter()');
    expect(viteConfig).not.toContain('excludedPaths');
  });

  it('should rewrite to the file the prerender pass writes', () => {
    expect(rewriteShellClasses.length).toBeGreaterThan(0);
    expect(projectShellDocument).toBe(projectShell);
    for (const shell of rewriteShellClasses) {
      expect(shellDocumentFile(shell)).toBe(`${shell.shellPath.slice(1)}/index.html`);
      expect(shellDocumentFile(shell)).toBe(prerenderedFiles(shell.shellPath).document);
    }
  });

  it("should serve an edge shell from a file of its own, away from its URL's static path", () => {
    expect(edgeShellClasses.map((shell) => shell.id)).toStrictEqual(['home']);
    for (const shell of edgeShellClasses) {
      expect(shellDocumentFile(shell)).toBe(`${shellSentinel}/${shell.id}/index.html`);
      expect(shellDocumentFile(shell)).not.toBe(prerenderedFiles(shell.shellPath).document);
    }
  });

  it('should name the files the React Router prerender writes for a path', () => {
    expect(prerenderedFiles('/')).toStrictEqual({ document: 'index.html', data: ['_root.data', '_.data'] });
    expect(prerenderedFiles('/w/__shell/__shell')).toStrictEqual({
      document: 'w/__shell/__shell/index.html',
      data: ['w/__shell/__shell.data'],
    });
  });
});

describe('skew protection on a shell response', () => {
  /** A cookie's attributes, lower-cased, without its value. */
  const attributes = (cookie: string): string[] =>
    cookie
      .split(';')
      .slice(1)
      .map((part) => part.trim().toLowerCase())
      .filter((part) => !part.startsWith('max-age'))
      .toSorted();

  it("should expire the function document's cookie, so no older deploy's token pins the shell's assets", () => {
    const functionCookie = skewProtectionCookie('deploy-token');
    const shellCookie = shellSkewCookie(skewProtectionCookieName);
    expect(functionCookie).toBeDefined();
    expect(shellCookie.startsWith(`${skewProtectionCookieName}=;`)).toBe(true);
    expect(shellCookie).toContain('Max-Age=0');
    // Same name, path and flags, so the browser replaces the function's cookie instead of adding a second one.
    expect(attributes(shellCookie)).toStrictEqual(attributes(functionCookie ?? ''));
  });

  it('should send it on the shell URLs, which Netlify headers reach, and not on function responses', () => {
    expect(toml).toContain(
      `[[headers]]\nfor = "/w/*"\n[headers.values]\nSet-Cookie = "${shellSkewCookie(skewProtectionCookieName)}"\n`,
    );
    // `netlify.toml` header rules do not apply to function responses, so `.data` and `/preview` keep their pin.
    expect(route('/w/home/bracket-v2.data')).toStrictEqual({ kind: 'function' });
  });

  it('should expire it from the edge function too, since the edge cache serves the file without the header rule', () => {
    expect(shellSkewCookieExpiry).toBe(shellSkewCookie(skewProtectionCookieName));
  });
});

describe('routeClassOfRouteId (RR7)', () => {
  it.each([
    { routeId: 'routes/w.$workspace.$project', classId: 'project' },
    { routeId: 'routes/_index', classId: 'home' },
    { routeId: 'routes/projects_.new', classId: 'app-page' },
    { routeId: 'routes/health.live', classId: 'resource' },
    { routeId: 'routes/manifest[.webmanifest]', classId: 'public-file' },
    { routeId: 'routes/[__e2e].geospec-runner', classId: 'fixture' },
    { routeId: 'root', classId: undefined },
    { routeId: 'routes/not-a-route', classId: undefined },
  ])('should name $routeId as $classId, a file route by its name without the extension', ({ routeId, classId }) => {
    expect(routeClassOfRouteId(routeId)?.id).toBe(classId);
  });
});

describe('startsFill (offline PWA blueprint revision 6, card C1 option A)', () => {
  it.each([
    { routeId: 'routes/w.$workspace.$project', fills: true },
    { routeId: 'routes/_index', fills: true },
    { routeId: 'routes/projects_', fills: true },
    { routeId: 'routes/w.$workspace.$project_.preview', fills: true },
    { routeId: 'routes/$', fills: true },
    { routeId: 'routes/s.$slug', fills: false },
    { routeId: 'routes/a.$projectId.$artifactId', fills: false },
    { routeId: 'routes/robots[.]txt', fills: false },
    { routeId: 'routes/manifest[.webmanifest]', fills: false },
    { routeId: 'routes/health.live', fills: false },
    { routeId: 'routes/[__e2e].geospec-runner', fills: false },
    { routeId: 'root', fills: false },
    { routeId: undefined, fills: false },
  ])('should let $routeId ask for the fill: $fills', ({ routeId, fills }) => {
    expect(startsFill(routeId)).toBe(fills);
  });

  it('should hold the publication viewer and the public files off the allowlist', () => {
    const fillClasses = routeClasses.filter((routeClass) => fillClassIds.includes(routeClass.id));
    expect(fillClasses.map((routeClass) => routeClass.id)).toEqual(['project', 'home', 'app-page']);
  });
});

/** The page path a flat route entry serves: dots are segments, `_index` is the parent, a trailing `_` only un-nests. */
const pathOfEntry = (entry: string): string =>
  `/${entry
    .split('.')
    .filter((segment) => segment !== '_index')
    .map((segment) => segment.replace(/_$/u, ''))
    .join('/')}`;

/** Whether a route module exports a server loader. */
const hasLoader = (entry: string): boolean =>
  ['tsx', 'ts'].some((extension) => {
    const file = join(routesRoot, entry, `route.${extension}`);
    return existsSync(file) && /^export (?:async )?(?:function|const) loader\b/mu.test(readFileSync(file, 'utf8'));
  });

/** A URL a route entry serves: each `$name` parameter a sample segment, the not-found splat an unmatched path. */
const sampleUrlOfEntry = (entry: string): string =>
  entry === '$' ? '/no-such-page' : pathOfEntry(entry).replaceAll(/\$\w*/gu, 'sample');

/** How the worker answers a loader-less page offline. */
type OfflineAnswer = 'document' | 'shell' | 'notice';

/**
 * Every loader-less app page, and how it opens offline (offline-first course review Q4 A, programme control's ruling of
 * 2026-12-04): as itself from its own document; as itself from a sentinel shell, for a parameterised page whose server
 * render reads no parameter; or Tau's own static notice, for a page that needs what the device cannot reach.
 * `machines.$hostId.$machineId` takes the notice: its server render writes the route's ids into the desktop link, so one
 * sentinel document cannot hydrate as each machine, and in a browser the page only hands the machine to Tau desktop.
 * `convert` opens as its own document: its route module imports the CAD viewer, so three.js, statically, and a heavy
 * family enters the boot tier only through an `offline` page (progressive loading rule 12, offline PWA blueprint OW5).
 */
const offlineAnswers: Readonly<Record<string, OfflineAnswer>> = {
  $: 'notice',
  'auth.cli': 'notice',
  'auth.desktop': 'notice',
  community: 'document',
  'connect.github-gist': 'notice',
  convert: 'document',
  files: 'document',
  'github.complete': 'notice',
  'import.$': 'notice',
  'invitations._index': 'document',
  'machines.$hostId.$machineId': 'notice',
  'machines._index': 'document',
  parts: 'document',
  plugins: 'document',
  projects_: 'document',
  'projects_.new': 'document',
  usage: 'document',
  'w.$workspace.$project_.preview': 'shell',
  welcome: 'document',
  workflows: 'document',
};

describe('offline answers for loader-less app pages (offline-first course review Q4 A)', () => {
  const appPage = routeClasses.find((routeClass) => routeClass.id === 'app-page');
  const offline = workerRouteClasses().filter(({ delivery }) => delivery === 'offline-only');
  const notice = offline.find(({ document }) => document === `/${offlineNoticeFile}`);
  const loaderless = (appPage?.routes ?? []).filter((entry) => !hasLoader(entry));
  const answerOf = (url: string): OfflineAnswer | undefined => {
    const owner = workerRouteClasses().find((workerClass) => workerClass.matches(url));
    if (owner?.delivery !== 'offline-only') {
      return undefined;
    }
    if (owner.document === notice?.document) {
      return 'notice';
    }
    return owner.document.split(shellSentinel).length > 2 ? 'shell' : 'document';
  };

  it('should answer every loader-less app page offline in exactly one way, with no page left out', () => {
    expect(loaderless.length).toBeGreaterThan(10);
    expect(Object.fromEntries(loaderless.map((entry) => [entry, answerOf(sampleUrlOfEntry(entry))]))).toStrictEqual(
      offlineAnswers,
    );
    for (const entry of loaderless) {
      const owners = offline.filter(
        (workerClass) => workerClass.document !== notice?.document && workerClass.matches(sampleUrlOfEntry(entry)),
      );
      expect(owners.length, entry).toBe(offlineAnswers[entry] === 'notice' ? 0 : 1);
    }
  });

  it('should serve each document and shell from its own file, prerendered at its path with the sentinel', () => {
    for (const entry of loaderless.filter((candidate) => offlineAnswers[candidate] !== 'notice')) {
      const path = pathOfEntry(entry).replaceAll(/\$\w*/gu, shellSentinel);
      const owner = offline.find((workerClass) => workerClass.matches(sampleUrlOfEntry(entry)));
      expect(owner?.document, entry).toBe(`/${shellSentinel}/offline${path}/index.html`);
      expect(listStaticPrerenderPaths()).toContain(path);
      expect(listSitemapPaths()).not.toContain(path);
    }
  });

  it('should match its own page with or without a trailing slash, and nothing under it or beside it', () => {
    const own = offline.filter((workerClass) => workerClass.document !== notice?.document);
    const usage = own.find((workerClass) => workerClass.matches('/usage'));
    expect(usage?.matches('/usage/')).toBe(true);
    for (const path of ['/usage.data', '/usage/_.data', '/usage/x', '/usages', '/']) {
      expect(usage?.matches(path), path).toBe(false);
    }
    expect(own.find((workerClass) => workerClass.matches('/projects'))?.matches('/projects/new')).toBe(false);
    const preview = own.find((workerClass) => workerClass.matches('/w/home/bracket-v2/preview'));
    expect(preview?.matches('/w/home/bracket-v2/preview/')).toBe(true);
    for (const path of ['/w/home/bracket-v2', '/w/home/bracket-v2/preview.data', '/w/a.b/c/preview', '/w/a/preview']) {
      expect(preview?.matches(path), path).toBe(false);
    }
  });

  it('should answer every other navigation with the notice, last, so no offline reload shows the browser error page', () => {
    expect(workerRouteClasses().at(-1)?.document).toBe(`/${offlineNoticeFile}`);
    expect(notice?.delivery).toBe('offline-only');
    for (const path of [
      '/s/published-model',
      '/a/project/artifact',
      '/invitations/token',
      '/pricing',
      '/no/such/page',
      '/w/a',
    ]) {
      expect(answerOf(path), path).toBe('notice');
    }
    expect(workerRouteClasses().find((workerClass) => workerClass.matches('/w/home/bracket-v2'))?.routeClass.id).toBe(
      'project',
    );
  });
});

describe('the service worker’s classes (PL7)', () => {
  it('should answer the two static shells cache-first, from their built files', () => {
    expect(
      workerRouteClasses()
        .filter(({ delivery }) => delivery !== 'offline-only')
        .map(({ routeClass, delivery, document }) => [routeClass.id, delivery, document]),
    ).toStrictEqual([
      ['project', 'cache-first', '/w/__shell/__shell/index.html'],
      ['home', 'cache-first', homeShellDocument],
    ]);
  });

  /* Offline PWA blueprint revision 6, OW1: the install holds the file service's workers, so an offline document starts it. */
  it("should install the file service's two workers, each a module worker the app constructs by that stem", () => {
    expect(bootWorkers).toStrictEqual(['file-manager.worker', 'object-store.worker']);
    const sources = readdirSync(appRoot, { recursive: true, encoding: 'utf8' }).filter(
      (file) => /\.tsx?$/u.test(file) && !/\.test\.tsx?$/u.test(file),
    );
    for (const stem of bootWorkers) {
      const constructs = sources.filter((file) =>
        readFileSync(join(appRoot, file), 'utf8').includes(`new Worker(new URL('${stem}.ts', import.meta.url)`),
      );
      expect(constructs, stem).toHaveLength(1);
    }
  });

  it('should match exactly the URLs Netlify serves each shell for', () => {
    const [project, home] = workerRouteClasses();
    for (const path of ['/w/home/bracket-v2', '/w/home/bracket-v2/', '/w/a/b.data', '/w/a/b/preview', '/w/a', '/']) {
      expect(project?.matches(path), path).toBe(staticShellFor(path)?.id === 'project');
    }
    expect(home?.matches('/')).toBe(true);
    expect(home?.matches('/projects')).toBe(false);
  });

  /* The worker answers `/` with the Home shell exactly when the marketing edge function would. */
  it.each([
    ['/', undefined],
    ['/', 'app'],
    ['/', 'website'],
    ['/?website', 'app'],
    ['/?website=1', undefined],
    ['/?utm_source=x&ref=hn', undefined],
    ['/?utm_source=x', 'app'],
    ['/?app', undefined],
    ['/?code=abc&state=x', undefined],
    [appStartUrl, undefined],
    [appStartUrl, 'website'],
  ])('should agree with the marketing edge function on whether %s with tau-entry %s is Home', (href, tauEntry) => {
    const url = new URL(href, 'https://tau.new');
    const request = new Request(url, { headers: tauEntry === undefined ? {} : { cookie: `tau-entry=${tauEntry}` } });
    const delivery = selectDelivery(request, url, 'https://marketing.example');
    expect(homeAppEntry(url.searchParams, tauEntry)).toBe(delivery.kind !== 'marketing');
  });
});
