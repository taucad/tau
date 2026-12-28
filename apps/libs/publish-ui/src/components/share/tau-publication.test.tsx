// @vitest-environment jsdom
import { RouterContextProvider } from 'react-router';
import { cleanup, render } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { LoaderFunctionArgs } from 'react-router';
import { publicationApiCode } from '@taucad/types/constants';
import {
  createPublicationLoader,
  PublicationInteractiveSurface,
  publicationMeta,
} from '#components/share/tau-publication.js';
import type { PublicationRouteLoaderData } from '#components/share/tau-publication.js';
import type { PublicationLockReason } from '#components/share/publication-lock-screen.js';
import { parsePublicationRecord } from '#components/share/parsed-publication.js';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { projectShareIdSchema } from '@taucad/project-core/publication-id';
import { exampleId } from '@taucad/ids/testing';
import { PublicationViewerServicesProvider } from '#components/share/publication-viewer-services.js';
import type { PublicationViewerServices } from '#components/share/publication-viewer-services.js';

const share = exampleId(projectShareIdSchema, 'shr_1');
const published = exampleId(projectIdSchema, 'published');

/* The app's API origin, as its environment reads it. */
const apiBaseUrl = vi.fn<() => Promise<string>>();
const loader = createPublicationLoader(apiBaseUrl);

const loaderJson = async (args: LoaderFunctionArgs): Promise<Record<string, unknown>> => {
  const result = await loader(args);
  if (result instanceof Response) {
    return (await result.json()) as Record<string, unknown>;
  }

  return (result as { data: Record<string, unknown> }).data;
};

const loaderHeaders = (result: unknown): Headers => {
  if (result instanceof Response) {
    return result.headers;
  }

  // oxlint-disable-next-line typescript-eslint/no-restricted-types -- ResponseInit.headers can be null
  const { init } = result as { init?: ResponseInit | null };
  return new Headers(init?.headers);
};

/* Outside the client unless a test says otherwise. */
const client = vi.hoisted(() => ({ isClient: false }));
vi.mock('@taucad/ui/components/client-only', () => ({
  ClientOnly: ({ children }: { readonly children: React.ReactNode }): React.ReactNode =>
    client.isClient ? children : null,
}));

const sharedProjectWorkbench = vi.fn<PublicationViewerServices['sharedProjectWorkbench']>(() => null);
const viewerServices: PublicationViewerServices = {
  sharedProjectWorkbench,
  openingScreen: () => null,
  workerGate: () => null,
  errorPage: () => null,
  useAuthLinks: () => ({ magicLink: '/auth/magic-link', signUp: '/auth/sign-up', signOut: '/auth/sign-out' }),
  useSession: () => ({ data: undefined, isPending: false }),
};

const sampleLoaderData: PublicationRouteLoaderData = {
  publication: {
    id: 'pub_1',
    title: 'Demo Pub',
    entryPath: 'main.ts',
    visibility: 'private',
    forkCount: 0,
    viewCount: 0,
    ownerSnapshot: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  viewerRole: 'public',
  urls: {
    view: `https://tau.example/s/tau~${share}`,
    share: `https://tau.example/s/tau~${share}`,
    og: 'https://cdn.example/defaults/og.png',
    thumbnail: 'https://cdn.example/defaults/thumb.webp',
  },
  manifest: {
    version: 1,
    projectId: 'proj_x',
    entryPath: 'main.ts',
    files: { 'main.ts': 'sha256:abc' },
    kernels: ['jscad'],
    runtime: '~1.0.0',
    parameters: { width: 1 },
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  files: { 'main.ts': 'sha256:abc' },
};

const loaderArgs = (partial: Pick<LoaderFunctionArgs, 'request' | 'params'>): LoaderFunctionArgs => {
  // oxlint-disable-next-line typescript-eslint/consistent-type-assertions -- LoaderFunctionArgs has internal fields we don't need in tests
  return {
    context: new RouterContextProvider(),
    url: new URL(partial.request.url),
    pattern: '/s/:slug',
    ...partial,
  } as LoaderFunctionArgs;
};

const expectThrowsPublicationLock = async (
  call: () => Promise<unknown>,
  expectedStatus: number,
  expectedReason: PublicationLockReason,
): Promise<void> => {
  try {
    await call();
    throw new Error('expected Response rejection');
  } catch (error) {
    expect(error).toBeInstanceOf(Response);
    const response = error as Response;
    expect(response.status).toBe(expectedStatus);
    expect(response.headers.get('Content-Type')).toContain('application/json');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const body = (await response.json()) as { reason: PublicationLockReason };
    expect(body).toEqual({ reason: expectedReason });
  }
};

describe('Tau publication loader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiBaseUrl.mockResolvedValue('http://api.test/');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(sampleLoaderData), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('throws lock payload when publication id param is missing', async () => {
    await expectThrowsPublicationLock(
      async () =>
        loader(
          loaderArgs({
            request: new Request('http://localhost/s/tau~xyz'),
            params: {},
          }),
        ),
      404,
      'not-found',
    );
  });

  it('returns JSON from GET /v1/shares/:shareId', async () => {
    const data = await loaderJson(
      loaderArgs({
        request: new Request(`http://localhost/s/tau~${share}`),
        params: { id: share },
      }),
    );

    expect(data['publication']).toEqual(sampleLoaderData.publication);
    expect(globalThis.fetch).toHaveBeenCalledWith(`http://api.test/v1/shares/${share}`, expect.anything());
  });

  /* Stable cloud link D2: an old per-version link is not found, with no redirect and no request. */
  it('says an old per-version link does not exist without asking the API', async () => {
    await expectThrowsPublicationLock(
      async () =>
        loader(
          loaderArgs({
            request: new Request('http://localhost/s/tau~pub_1'),
            params: { id: 'pub_1' },
          }),
        ),
      404,
      'not-found',
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('marks private link responses as private and non-cacheable', async () => {
    const result = await loader(
      loaderArgs({
        request: new Request(`http://localhost/s/tau~${share}`),
        params: { id: share },
      }),
    );

    expect(loaderHeaders(result).get('Cache-Control')).toBe('private, no-store');
  });

  /* C5: the link shows the version last published and stops on Stop sharing, so no CDN may keep a copy. */
  it('keeps an anonymous view of a public link out of the CDN cache', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ...sampleLoaderData,
          publication: { ...sampleLoaderData.publication, visibility: 'public' },
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    );

    const result = await loader(
      loaderArgs({
        request: new Request(`http://localhost/s/tau~${share}`),
        params: { id: share },
      }),
    );

    const headers = loaderHeaders(result);
    expect(headers.get('Cache-Control')).toBe('private, no-store');
    expect(headers.get('Netlify-CDN-Cache-Control')).toBeNull();
    expect(headers.get('Cache-Tag')).toBeNull();
  });

  it.each([
    { label: 'the owner', viewerRole: 'owner', cookie: 'tau.session_token=owner' },
    { label: 'a grantee', viewerRole: 'grantee', cookie: '__Secure-tau.session_token=grantee' },
    { label: 'a signed-in public viewer', viewerRole: 'public', cookie: 'tau-theme=dark; tau.session_token=viewer' },
  ])('keeps a public link viewed by $label out of the CDN cache', async ({ viewerRole, cookie }) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ...sampleLoaderData,
          viewerRole,
          publication: { ...sampleLoaderData.publication, visibility: 'public' },
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    );

    const result = await loader(
      loaderArgs({
        request: new Request(`http://localhost/s/tau~${share}`, { headers: [['Cookie', cookie]] }),
        params: { id: share },
      }),
    );

    const headers = loaderHeaders(result);
    expect(headers.get('Cache-Control')).toBe('private, no-store');
    expect(headers.get('Netlify-CDN-Cache-Control')).toBeNull();
    expect(headers.get('Cache-Tag')).toBeNull();
  });

  it('does not forward an upstream identifier cookie to the browser', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(sampleLoaderData), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'set-cookie': 'tau_view_id=abc.def; HttpOnly; Path=/',
        },
      }),
    );

    const result = await loader(
      loaderArgs({
        request: new Request(`http://localhost/s/tau~${share}`),
        params: { id: share },
      }),
    );

    expect(loaderHeaders(result).get('Set-Cookie')).toBeNull();
  });

  it('propagates 404 / 410 (a stopped link) / 429 as typed lock reasons', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
    await expectThrowsPublicationLock(
      async () =>
        loader(
          loaderArgs({
            request: new Request(`http://localhost/s/tau~${share}`),
            params: { id: share },
          }),
        ),
      404,
      'not-found',
    );

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 410 }));
    await expectThrowsPublicationLock(
      async () =>
        loader(
          loaderArgs({
            request: new Request(`http://localhost/s/tau~${share}`),
            params: { id: share },
          }),
        ),
      410,
      'unpublished',
    );

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 429 }));
    await expectThrowsPublicationLock(
      async () =>
        loader(
          loaderArgs({
            request: new Request(`http://localhost/s/tau~${share}`),
            params: { id: share },
          }),
        ),
      429,
      'rate-limited',
    );
  });

  it('maps 401 to sign-in-required without leaking API bodies', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Authentication required', requestId: 'secret' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    try {
      await loader(
        loaderArgs({
          request: new Request(`http://localhost/s/tau~${share}`),
          params: { id: share },
        }),
      );
      throw new Error('expected Response rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(Response);
      const response = error as Response;
      expect(response.status).toBe(401);
      const text = await response.text();
      expect(JSON.parse(text) as { reason: PublicationLockReason }).toEqual({ reason: 'sign-in-required' });
      expect(text).not.toContain('requestId');
      expect(text).not.toContain('Authentication required');
    }
  });

  it('maps 403 to forbidden', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ code: publicationApiCode.FORBIDDEN }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expectThrowsPublicationLock(
      async () =>
        loader(
          loaderArgs({
            request: new Request(`http://localhost/s/tau~${share}`),
            params: { id: share },
          }),
        ),
      403,
      'forbidden',
    );
  });

  it('maps 5xx responses to service-unavailable with status 503', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 502 }));

    await expectThrowsPublicationLock(
      async () =>
        loader(
          loaderArgs({
            request: new Request(`http://localhost/s/tau~${share}`),
            params: { id: share },
          }),
        ),
      503,
      'service-unavailable',
    );
  });

  it('maps fetch rejection to service-unavailable', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('network down'));

    await expectThrowsPublicationLock(
      async () =>
        loader(
          loaderArgs({
            request: new Request(`http://localhost/s/tau~${share}`),
            params: { id: share },
          }),
        ),
      503,
      'service-unavailable',
    );
  });

  it('maps malformed JSON on 200 to service-unavailable', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('not-json', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expectThrowsPublicationLock(
      async () =>
        loader(
          loaderArgs({
            request: new Request(`http://localhost/s/tau~${share}`),
            params: { id: share },
          }),
        ),
      503,
      'service-unavailable',
    );
  });
});

describe('Tau publication client environment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    client.isClient = false;
  });

  /* The view ping is the workbench's: outside the client the workbench, and so the ping, never mounts. */
  it('does not mount a view ping outside the client workbench', () => {
    const publication = parsePublicationRecord(sampleLoaderData.publication, 'public');
    if (!publication) {
      throw new Error('Expected the publication fixture to parse.');
    }
    render(
      <PublicationViewerServicesProvider value={viewerServices}>
        <PublicationInteractiveSurface data={sampleLoaderData} publication={publication} hydratedFiles={{}} />
      </PublicationViewerServicesProvider>,
    );

    expect(apiBaseUrl).not.toHaveBeenCalled();
    expect(sharedProjectWorkbench).not.toHaveBeenCalled();
  });

  it.each([
    ['proj_x', undefined],
    [undefined, undefined],
    [published, published],
  ])('opens a version published with the project %j', (projectId, shown) => {
    client.isClient = true;
    const publication = parsePublicationRecord(sampleLoaderData.publication, 'public');
    render(
      <PublicationViewerServicesProvider value={viewerServices}>
        <PublicationInteractiveSurface
          data={{ ...sampleLoaderData, manifest: { ...sampleLoaderData.manifest, projectId } }}
          publication={publication!}
          hydratedFiles={{}}
        />
      </PublicationViewerServicesProvider>,
    );

    expect(sharedProjectWorkbench.mock.calls[0]?.[0].projectId).toBe(shown);
  });
});

/**
 * The meta function's arguments with only what it reads: the cast stands in for the location and matches it never
 * reads.
 */
describe('Tau publication metadata', () => {
  const page = { origin: 'https://tau.example', url: `https://tau.example/s/tau~${share}` };
  const publicData = {
    ...sampleLoaderData,
    publication: { ...sampleLoaderData.publication, visibility: 'public', description: 'A demo.' },
  };
  const contentOf = (tags: ReturnType<typeof publicationMeta>, key: string): string | undefined => {
    const tag = tags.find(
      (entry) => ('property' in entry && entry.property === key) || ('name' in entry && entry.name === key),
    );
    return tag && 'content' in tag ? tag.content : undefined;
  };

  it('names a public project and shows its card', () => {
    const card = `https://api.example/v1/shares/${share}/card/demo-pub.jpg?v=1-00000000`;
    const tags = publicationMeta({
      ...page,
      loaderData: { ...publicData, urls: { ...publicData.urls, card } },
    });

    expect(tags).toContainEqual({ title: 'Demo Pub · Tau' });
    expect(contentOf(tags, 'og:title')).toBe('Demo Pub');
    expect(contentOf(tags, 'og:description')).toBe('A demo.');
    expect(contentOf(tags, 'og:image')).toBe(card);
    expect(contentOf(tags, 'og:image:alt')).toBe('Preview of Demo Pub');
    expect(contentOf(tags, 'twitter:card')).toBe('summary_large_image');
    expect(contentOf(tags, 'robots')).toBeUndefined();
  });

  it('shows the wordmark card for a public project without a thumbnail, never the raw or default image', () => {
    const tags = publicationMeta({
      ...page,
      loaderData: { ...publicData, files: { ...publicData.files, 'thumbnail.webp': 'https://cdn.example/t.webp' } },
    });

    expect(contentOf(tags, 'og:image')).toMatch(/^https:\/\/tau\.example\/share-cards\/tau\.jpg\?v=/u);
  });

  it('keeps a private project’s name to the viewer’s own tab', () => {
    const tags = publicationMeta({ ...page, loaderData: sampleLoaderData });

    expect(tags).toContainEqual({ title: 'Demo Pub · Tau' });
    expect(JSON.stringify(tags.filter((tag) => !('title' in tag)))).not.toContain('Demo Pub');
    expect(contentOf(tags, 'og:title')).toBe('Private project');
    expect(contentOf(tags, 'og:image')).toContain('/share-cards/tau.jpg');
    expect(contentOf(tags, 'robots')).toBe('noindex, nofollow');
    expect(contentOf(tags, 'referrer')).toBe('no-referrer');
  });

  it.each([
    [401, 'Private project'],
    [403, 'Private project'],
    [404, 'Project not available'],
    [410, 'Project not available'],
    [429, 'Shared project'],
    [503, 'Shared project'],
  ])('answers a link refused with %i as "%s"', (status, title) => {
    const error = { status, statusText: '', internal: false, data: '{}' };
    const tags = publicationMeta({ ...page, loaderData: undefined, error });

    expect(contentOf(tags, 'og:title')).toBe(title);
    expect(contentOf(tags, 'robots')).toBe('noindex, nofollow');
    expect(contentOf(tags, 'og:image')).toContain('/share-cards/tau.jpg');
  });
});
