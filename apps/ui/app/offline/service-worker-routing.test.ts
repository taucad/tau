import { describe, expect, it } from 'vitest';
import {
  activatesWorker,
  answerNavigation,
  heldNotice,
  answerVersionState,
  installMessage,
  isCachedOnFirstUse,
  isSafeModeNavigation,
  isShellInBounds,
  isVersionStateQuery,
  isVersionWhole,
  navigationCandidate,
  readBuildFloorMessage,
  wasmStepAside,
  workerClasses,
} from '#offline/service-worker-routing.js';
import {
  activateIfBuildMessageType,
  buildFloorMessageType,
  serviceWorkerMessageType,
  skipWaitingMessageType,
  versionStateMessageType,
} from '#offline/pwa-messages.js';
import type { NavigationCandidate, RequestFacts } from '#offline/service-worker-routing.js';
import { safeModeHref } from '#lib/boot-signals.js';

const origin = 'https://tau.new';
const projectDocument = '/w/__shell/__shell/index.html';
const homeDocument = '/__shell/home/index.html';
const usageDocument = '/__shell/offline/usage/index.html';
const projectsDocument = '/__shell/offline/projects/index.html';
const precached = new Set([projectDocument, homeDocument, usageDocument, projectsDocument]);
const isPrecached = (document: string): boolean => precached.has(document);
const previewDocument = '/__shell/offline/w/__shell/__shell/preview/index.html';
const noticeDocument = '/__shell/offline/notice/index.html';
/** A worker that also holds the preview shell and Tau's offline notice (offline-first Q4 A). */
const holdsAll = (document: string): boolean =>
  precached.has(document) || document === previewDocument || document === noticeDocument;

const navigation = (path: string, overrides: Partial<RequestFacts> = {}): RequestFacts => ({
  url: new URL(path, origin).toString(),
  method: 'GET',
  mode: 'navigate',
  cache: 'default',
  ...overrides,
});

const candidateFor = (path: string, overrides?: Partial<RequestFacts>): NavigationCandidate => {
  const candidate = navigationCandidate(navigation(path, overrides), origin, isPrecached);
  if (candidate === undefined) {
    expect.fail(`${path} has no worker class`);
  }
  return candidate;
};

describe('the worker classes', () => {
  it('should answer the project shell and the Home shell from their built documents', () => {
    expect(
      workerClasses
        .filter(({ delivery }) => delivery !== 'offline-only')
        .map(({ routeClass, delivery, document }) => ({ id: routeClass.id, delivery, document })),
    ).toStrictEqual([
      { id: 'project', delivery: 'cache-first', document: projectDocument },
      { id: 'home', delivery: 'cache-first', document: homeDocument },
    ]);
  });

  it('should answer each loader-less app page from its own offline document (offline-first Q4 A)', () => {
    const offline = workerClasses.filter(
      ({ delivery, document }) => delivery === 'offline-only' && document !== noticeDocument,
    );
    expect(new Set(offline.map(({ routeClass }) => routeClass.id))).toStrictEqual(new Set(['app-page']));
    expect(offline.map(({ document }) => document)).toContain(usageDocument);
    expect(offline.map(({ document }) => document)).toContain(projectsDocument);
  });
});

describe('navigationCandidate', () => {
  it.each([
    ['/w/home/bracket-v2', 'project'],
    ['/w/home/bracket-v2/', 'project'],
    ['/w/acme/proj_01HZ%20x', 'project'],
    ['/', 'home'],
    ['/?source=pwa', 'home'],
    // Loader-less app pages: their offline document, used only when the network fails (offline-first Q4 A).
    ['/usage', 'app-page'],
    ['/usage/', 'app-page'],
    ['/usage?range=30d', 'app-page'],
    ['/projects', 'app-page'],
  ])('should take the navigation to %s for the %s class', (path, id) => {
    expect(candidateFor(path).workerClass.routeClass.id).toBe(id);
  });

  it.each([
    // React Router's data requests, the project preview and every other `/w/…` shape stay on the function.
    '/w/home/bracket-v2.data',
    '/w/home/bracket-v2/_.data',
    '/_.data',
    '/_root.data',
    '/w/home/bracket-v2/preview',
    '/w/home',
    // Marketing, API, auth, resource and other app pages have no worker class.
    '/pricing',
    '/product/cad',
    '/api/v1/projects',
    '/auth/sign-in',
    '/health/build',
    '/settings',
    // A loader-less page's data request and any other shape under it stay on the function.
    '/usage.data',
    '/projects/unknown',
    '/s/published-model',
    '/manifest.webmanifest',
  ])('should leave the navigation to %s to the browser', (path) => {
    expect(navigationCandidate(navigation(path), origin, isPrecached)).toBeUndefined();
  });

  /* Offline-first Q4 A: no offline reload shows the browser's error page, but safe mode, which bypasses the worker. */
  it.each([
    // Pages that need the server, the not-found splat and any other URL no class claims.
    '/auth/cli',
    '/auth/desktop',
    '/github/complete',
    '/import/https/github.com/a/b',
    '/machines/host_1/machine_1',
    '/no-such-page',
    '/s/published-model',
    '/pricing',
    '/w/home',
  ])('should answer the navigation to %s with Tau’s offline notice, only when it fails', (path) => {
    const candidate = navigationCandidate(navigation(path), origin, holdsAll);
    expect(candidate?.workerClass.document).toBe(noticeDocument);
    expect(candidate?.workerClass.delivery).toBe('offline-only');
  });

  it('should open a project preview from its sentinel shell, and the notice while that shell is not held', () => {
    expect(navigationCandidate(navigation('/w/home/bracket-v2/preview'), origin, holdsAll)?.workerClass.document).toBe(
      previewDocument,
    );
    expect(
      navigationCandidate(
        navigation('/w/home/bracket-v2/preview'),
        origin,
        (document) => document !== previewDocument && holdsAll(document),
      )?.workerClass.document,
    ).toBe(noticeDocument);
  });

  it('should leave a request alone unless it is a same-origin GET navigation', () => {
    expect(navigationCandidate(navigation('/w/a/b', { method: 'POST' }), origin, isPrecached)).toBeUndefined();
    expect(navigationCandidate(navigation('/w/a/b', { mode: 'cors' }), origin, isPrecached)).toBeUndefined();
    expect(
      navigationCandidate({ ...navigation('/'), url: 'https://www.tau.new/w/a/b' }, origin, isPrecached),
    ).toBeUndefined();
  });

  it('should leave a class to the browser when its document is not in this worker’s precache', () => {
    expect(
      navigationCandidate(navigation('/'), origin, (document) => document !== homeDocument && isPrecached(document)),
    ).toBeUndefined();
  });
});

describe('answerNavigation', () => {
  const answer = (
    path: string,
    facts: Partial<{
      tauEntry: string;
      updatePending: boolean;
      cache: string;
      shellInBounds: boolean;
      notice: string;
    }> = {},
  ): ReturnType<typeof answerNavigation> =>
    answerNavigation({
      candidate: candidateFor(path),
      request: navigation(path, facts.cache === undefined ? {} : { cache: facts.cache }),
      tauEntry: facts.tauEntry,
      updatePending: facts.updatePending ?? false,
      shellInBounds: facts.shellInBounds ?? true,
      notice: facts.notice,
    });

  it('should ask the network first for a cache-first class while its shells are out of bounds (FP2)', () => {
    expect(answer('/w/home/bracket-v2', { shellInBounds: false })).toStrictEqual({
      kind: 'network-first',
      document: projectDocument,
    });
    expect(answer('/', { tauEntry: 'app', shellInBounds: false })).toStrictEqual({
      kind: 'network-first',
      document: homeDocument,
    });
  });

  /* Offline-first Q4 A: online every app page is the function's document (Principal ruling 1, first bullet); the
   * precached one answers only a navigation that failed, never on a timer, a reload or an update. */
  it.each([
    ['an ordinary navigation', {}],
    ['a reload', { cache: 'no-cache' }],
    ['a newer worker waiting', { updatePending: true }],
    ['shells out of bounds', { shellInBounds: false }],
  ])('should answer a loader-less app page only when its navigation fails, on %s', (_label, facts) => {
    expect(answer('/usage', facts)).toStrictEqual({ kind: 'offline-only', document: usageDocument });
  });

  it('should open a project from the precached shell, cache-first', () => {
    expect(answer('/w/home/bracket-v2')).toStrictEqual({ kind: 'cache-first', document: projectDocument });
  });

  it.each(['no-cache', 'reload', 'no-store'])(
    'should ask the network first on a reload (cache mode %s), so a reload never lands on a replaced deploy',
    (cache) => {
      expect(answer('/w/home/bracket-v2', { cache })).toStrictEqual({
        kind: 'network-first',
        document: projectDocument,
      });
    },
  );

  it('should ask the network first while a newer worker is installing or waiting (ruling OD3)', () => {
    expect(answer('/w/home/bracket-v2', { updatePending: true })).toStrictEqual({
      kind: 'network-first',
      document: projectDocument,
    });
  });

  it('should open Home from the Home shell only for a visit the deployed site gives the app', () => {
    expect(answer('/', { tauEntry: 'app' })).toStrictEqual({ kind: 'cache-first', document: homeDocument });
    expect(answer('/?source=pwa')).toStrictEqual({ kind: 'cache-first', document: homeDocument });
    // Marketing: no preference, the website preference, `?website`, or only campaign parameters.
    expect(answer('/')).toStrictEqual({ kind: 'network' });
    expect(answer('/', { tauEntry: 'website' })).toStrictEqual({ kind: 'network' });
    expect(answer('/?website', { tauEntry: 'app' })).toStrictEqual({ kind: 'network' });
    expect(answer('/?utm_source=launch&ref=hn')).toStrictEqual({ kind: 'network' });
  });

  /* Q4 A: marketing at `/` reloaded offline gets Tau's notice, not the browser's error page; online it is the network's. */
  it.each([
    ['/', undefined],
    ['/', 'website'],
    ['/?website', 'app'],
  ])(
    'should answer marketing at %s (tau-entry %s) with the notice only when its navigation fails',
    (path, tauEntry) => {
      expect(answer(path, { tauEntry, notice: noticeDocument })).toStrictEqual({
        kind: 'offline-only',
        document: noticeDocument,
      });
    },
  );
});

/* The worker's binding (`answerNavigationEvent`): the notice is offered only while the worker wholly holds it. */
describe('heldNotice', () => {
  it('should name the notice while its closure is wholly stored', () => {
    expect(heldNotice((document) => document === noticeDocument)).toBe(noticeDocument);
  });

  it('should name none before the install completes, or when it failed or ran out of quota', () => {
    expect(heldNotice(() => false)).toBeUndefined();
    expect(heldNotice((document) => document !== noticeDocument)).toBeUndefined();
  });
});

describe('isCachedOnFirstUse', () => {
  it.each(['/assets/route-Dq3Xc9.js', '/assets/replicad_single-abc.wasm', '/csharp-language/0f3a/runtime.dll'])(
    'should cache %s on first use',
    (path) => {
      expect(isCachedOnFirstUse({ url: `${origin}${path}`, method: 'GET' }, origin)).toBe(true);
    },
  );

  it.each([
    ['GET', 'https://cdn.example.com/assets/x.js'],
    ['GET', `${origin}/fonts/Geist-Variable.woff2`],
    ['GET', `${origin}/w/home/bracket-v2.data`],
    ['GET', `${origin}/__manifest`],
    ['POST', `${origin}/assets/x.js`],
  ])('should not cache %s %s', (method, url) => {
    expect(isCachedOnFirstUse({ url, method }, origin)).toBe(false);
  });
});

describe('the deployment ask passes through (adaptive app deployment mode W7)', () => {
  it.each([`https://api.tau.new/v1/deployment`, `${origin}/v1/deployment`])(
    'should neither cache nor answer %s, so the answer is always the network one',
    (url) => {
      expect(isCachedOnFirstUse({ url, method: 'GET' }, origin)).toBe(false);
      expect(
        navigationCandidate({ url, method: 'GET', mode: 'cors', cache: 'no-store' }, origin, isPrecached),
      ).toBeUndefined();
    },
  );
});

describe('installMessage', () => {
  it('should report a completed install, a quota failure and any other failure', () => {
    expect(installMessage()).toStrictEqual({ type: serviceWorkerMessageType, status: 'ready' });
    expect(installMessage(new DOMException('full', 'QuotaExceededError'))).toMatchObject({ status: 'quota-exceeded' });
    expect(installMessage(new TypeError('Failed to fetch'))).toStrictEqual({
      type: serviceWorkerMessageType,
      status: 'failed',
      detail: 'Failed to fetch',
    });
  });
});

describe('activatesWorker (FP3)', () => {
  it('should activate on the update rule’s message whatever the build', () => {
    expect(activatesWorker({ type: skipWaitingMessageType }, 0)).toBe(true);
    expect(activatesWorker({ type: skipWaitingMessageType }, 7)).toBe(true);
  });

  it('should activate on an activate-if-build message only for this worker’s known build', () => {
    expect(activatesWorker({ type: activateIfBuildMessageType, buildId: 7 }, 7)).toBe(true);
    expect(activatesWorker({ type: activateIfBuildMessageType, buildId: 6 }, 7)).toBe(false);
    expect(activatesWorker({ type: activateIfBuildMessageType, buildId: 0 }, 0)).toBe(false);
    expect(activatesWorker({ type: activateIfBuildMessageType, buildId: '7' }, 7)).toBe(false);
  });

  it('should ignore anything else', () => {
    for (const data of [undefined, null, 'SKIP_WAITING', { type: 'other' }]) {
      expect(activatesWorker(data, 7)).toBe(false);
    }
  });
});

describe('isSafeModeNavigation (FP5)', () => {
  it('should know the safe-mode link the strip and the error document send', () => {
    expect(isSafeModeNavigation(new URL(safeModeHref, origin).href)).toBe(true);
    expect(isSafeModeNavigation(`${origin}/w/home/bracket?safe=1`)).toBe(true);
  });

  it('should leave every other navigation to the worker’s rules', () => {
    for (const url of [`${origin}/`, `${origin}/?safe=0`, `${origin}/?unsafe=1`, 'not a url']) {
      expect(isSafeModeNavigation(url), url).toBe(false);
    }
  });
});

describe('isShellInBounds (FP2)', () => {
  const buildId = 1_795_000_000_000;

  it('should hold the shells while the server has reported no floor, whatever the build', () => {
    expect(isShellInBounds({ buildId, floor: undefined })).toBe(true);
    expect(isShellInBounds({ buildId: 0, floor: undefined })).toBe(true);
  });

  it('should hold the shells of a build at or above the floor, and not those of a build below it', () => {
    expect(isShellInBounds({ buildId, floor: buildId })).toBe(true);
    expect(isShellInBounds({ buildId, floor: buildId - 1 })).toBe(true);
    expect(isShellInBounds({ buildId, floor: buildId + 1 })).toBe(false);
  });

  it('should not hold the shells of an unknown build (0) once a floor is reported', () => {
    expect(isShellInBounds({ buildId: 0, floor: 1 })).toBe(false);
  });
});

describe('readBuildFloorMessage (FP2)', () => {
  it('should read the floor a page relays from the server', () => {
    expect(readBuildFloorMessage({ type: buildFloorMessageType, minBuildId: 1_795_000_000_000 })).toStrictEqual({
      minBuildId: 1_795_000_000_000,
    });
  });

  it('should read a relayed answer that names no floor as none', () => {
    expect(readBuildFloorMessage({ type: buildFloorMessageType })).toStrictEqual({ minBuildId: undefined });
    expect(readBuildFloorMessage({ type: buildFloorMessageType, minBuildId: undefined })).toStrictEqual({
      minBuildId: undefined,
    });
  });

  it.each([
    ['another message', { type: skipWaitingMessageType }],
    ['no object', 'tau-build-floor'],
    ['a floor that is no build id', { type: buildFloorMessageType, minBuildId: -5 }],
    ['a fractional floor', { type: buildFloorMessageType, minBuildId: 1.5 }],
    ['a floor as text', { type: buildFloorMessageType, minBuildId: '1795000000000' }],
  ])('should ignore %s', (_label, data) => {
    expect(readBuildFloorMessage(data)).toBeUndefined();
  });
});

describe('the version-state question (R7)', () => {
  it('should know the question and nothing else', () => {
    expect(isVersionStateQuery({ type: versionStateMessageType })).toBe(true);
    expect(isVersionStateQuery({ type: buildFloorMessageType })).toBe(false);
    expect(isVersionStateQuery(versionStateMessageType)).toBe(false);
    expect(isVersionStateQuery(undefined)).toBe(false);
  });

  it('should read a version whole only when every entry of its list is stored', () => {
    const keys = ['https://tau.new/?__WB_REVISION__=a', 'https://tau.new/assets/entry-1.js'];

    expect(isVersionWhole(keys, new Set([...keys, 'https://tau.new/assets/older-0.js']))).toBe(true);
    expect(isVersionWhole(keys, new Set([keys[0]!]))).toBe(false);
    expect(isVersionWhole([], new Set())).toBe(true);
  });

  it('should answer the question with whether its list is stored and the build it belongs to', () => {
    const keys = ['https://tau.new/?__WB_REVISION__=a', 'https://tau.new/assets/entry-1.js'];

    expect(answerVersionState(keys, new Set(keys), 1_792_730_113_029)).toStrictEqual({
      type: versionStateMessageType,
      whole: true,
      buildId: 1_792_730_113_029,
    });
    expect(answerVersionState(keys, new Set([keys[0]!]), 1_792_730_113_029)).toStrictEqual({
      type: versionStateMessageType,
      whole: false,
      buildId: 1_792_730_113_029,
    });
  });
});

/*
 * OW11 (offline PWA blueprint revision 7, I5, PK6): online, the wasm loader's retry (`cache: 'reload'`) is never the
 * worker's answer, so a stored copy that failed its integrity cannot fail the same load twice. Offline the rule does not
 * apply: the network has no copy to give.
 */
describe('a wasm request asked for past every cache (OW11)', () => {
  const wasm = (overrides: Partial<RequestFacts> = {}): RequestFacts => ({
    url: `${origin}/assets/draco_decoder_gltf-Dy0AidmB.wasm`,
    method: 'GET',
    mode: 'cors',
    cache: 'reload',
    ...overrides,
  });
  const nothingHeld = { stored: undefined, kernelRoute: false, firstUseRoute: false } as const;

  it('should not answer a reload online, and should check the stored copy the precache holds', () => {
    expect(wasmStepAside({ request: wasm(), origin, online: true, ...nothingHeld, stored: 'precache' })).toStrictEqual({
      check: 'precache',
      firstUse: false,
    });
    expect(
      wasmStepAside({ request: wasm({ cache: 'no-store' }), origin, online: true, ...nothingHeld, stored: 'precache' }),
    ).toStrictEqual({ check: 'precache', firstUse: false });
  });

  it('should check a stored pack blob the kernel route holds', () => {
    expect(wasmStepAside({ request: wasm(), origin, online: true, ...nothingHeld, kernelRoute: true })).toStrictEqual({
      check: 'blob',
      firstUse: false,
    });
  });

  it('should not answer a reload whose only copy is in the old first-use cache, and should schedule nothing', () => {
    expect(wasmStepAside({ request: wasm(), origin, online: true, ...nothingHeld, stored: 'assets' })).toStrictEqual({
      check: undefined,
      firstUse: false,
    });
  });

  it('should still copy a listed pack file it does not hold on first use, whatever the mode', () => {
    expect(wasmStepAside({ request: wasm(), origin, online: true, ...nothingHeld, firstUseRoute: true })).toStrictEqual(
      {
        check: undefined,
        firstUse: true,
      },
    );
  });

  it('should leave a reload of a wasm it does not hold to the browser and do nothing (the fill owns it)', () => {
    expect(wasmStepAside({ request: wasm(), origin, online: true, ...nothingHeld })).toStrictEqual({
      check: undefined,
      firstUse: false,
    });
  });

  it('should answer a wasm asked for with the default mode as any other request', () => {
    for (const cache of ['default', 'no-cache', 'force-cache', 'only-if-cached']) {
      expect(
        wasmStepAside({ request: wasm({ cache }), origin, online: true, ...nothingHeld, stored: 'precache' }),
        cache,
      ).toBeUndefined();
    }
  });

  it('should answer a reload offline from the stored copy', () => {
    expect(
      wasmStepAside({ request: wasm(), origin, online: false, ...nothingHeld, stored: 'precache' }),
    ).toBeUndefined();
    expect(
      wasmStepAside({ request: wasm(), origin, online: false, ...nothingHeld, kernelRoute: true }),
    ).toBeUndefined();
  });

  it('should touch only a same-origin GET of a .wasm file', () => {
    const held = { origin, online: true, ...nothingHeld, stored: 'precache' } as const;
    expect(wasmStepAside({ request: wasm({ url: `${origin}/assets/entry-1.js` }), ...held })).toBeUndefined();
    expect(wasmStepAside({ request: wasm({ url: 'https://cdn.example/assets/a.wasm' }), ...held })).toBeUndefined();
    expect(wasmStepAside({ request: wasm({ method: 'POST' }), ...held })).toBeUndefined();
    expect(wasmStepAside({ request: wasm({ url: `${origin}/assets/a.wasm?v=1` }), ...held })).toStrictEqual({
      check: 'precache',
      firstUse: false,
    });
  });
});
