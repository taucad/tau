// @vitest-environment node
import { RouterContextProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoaderFunctionArgs } from 'react-router';
import { parameterEntryPath, projectToManifest } from '@taucad/types';
import type { ShareOpenedArtifact } from '@taucad/share/artifact';

const loadPublication = vi.hoisted(() =>
  vi.fn(async (_arguments: LoaderFunctionArgs) => ({
    publication: { id: 'pub' },
  })),
);

/* eslint-disable @typescript-eslint/naming-convention -- mocked React module exports keep their public names. */
vi.mock('#components/share/tau-publication.js', () => ({
  default: () => null,
  PublicationInteractiveSurface: () => null,
  ErrorBoundary: () => null,
  loadPublication,
}));
/* eslint-enable @typescript-eslint/naming-convention -- end mocked exports. */

const { loader, meta, resolvePortableArtifact } = await import('#routes/s.$slug/route.js');

const encoder = new TextEncoder();
const manifest = projectToManifest({
  name: 'Portable fixture',
  description: 'Record classification fixture',
  tags: [],
  assets: { main: { entryPath: 'main.ts' } },
});
const portableArtifact = (parameterRecord: unknown): ShareOpenedArtifact => ({
  archive: new Uint8Array(),
  files: [
    { path: 'tau.json', content: encoder.encode(JSON.stringify(manifest)) },
    { path: 'main.ts', content: encoder.encode('export default null') },
    {
      path: parameterEntryPath('main.ts'),
      content: encoder.encode(typeof parameterRecord === 'string' ? parameterRecord : JSON.stringify(parameterRecord)),
    },
  ],
});

const loaderArgs = (slug: string): Parameters<typeof loader>[0] => {
  const request = new Request(`https://tau.new/s/${slug}`);
  return {
    context: new RouterContextProvider(),
    params: { slug },
    request,
    url: new URL(request.url),
    pattern: '/s/:slug',
  };
};

describe('/s provider dispatch', () => {
  it('opens an existing legacy share with an id-free remix declaration', () => {
    const artifact = portableArtifact({ activeGroup: 'default', groups: { default: { values: {} } } });
    const legacy = {
      ...manifest,
      $schema: 'https://tau.new/schemas/tau-schema-v1.json',
      id: 'proj_aaaaaaaaaaaaaaaaaaaaa',
    };
    const files = artifact.files.map((file) =>
      file.path === 'tau.json' ? { ...file, content: encoder.encode(JSON.stringify(legacy)) } : file,
    );
    const resolved = resolvePortableArtifact({ ...artifact, files });
    expect(resolved?.manifest).toEqual(manifest);
    expect(JSON.parse(new TextDecoder().decode(resolved?.files['tau.json']?.content))).toEqual(manifest);
  });

  beforeEach(() => {
    loadPublication.mockClear();
  });

  it.each([
    'direct',
    'github-gist~0123456789abcdef',
    `github-gist~0123456789abcdef.${'a'.repeat(40)}`,
    'github~opaque',
    'gitlab~opaque',
    'bitbucket~opaque',
  ])('keeps %s client-only and never invokes the Tau publication loader', async (slug) => {
    await expect(loader(loaderArgs(slug))).resolves.toEqual({
      kind: 'portable',
    });
    expect(loadPublication).not.toHaveBeenCalled();
  });

  it('returns trusted server metadata for the builtin birdhouse without opening its files', async () => {
    await expect(loader(loaderArgs('builtin~replicad.birdhouse'))).resolves.toMatchObject({
      kind: 'portable',
      builtin: { title: 'Birdhouse' },
    });
    expect(loadPublication).not.toHaveBeenCalled();
    await expect(loader(loaderArgs('builtin~replicad.missing'))).rejects.toMatchObject({ status: 404 });
  });

  it('resolves provider-qualified cloud links through the cloud link loader', async () => {
    const slug = 'tau~shr_123';
    await loader(loaderArgs(slug));
    expect(loadPublication.mock.calls.at(-1)?.[0].params['id']).toBe('shr_123');
  });

  it('rejects bare references instead of guessing a provider', async () => {
    await expect(loader(loaderArgs('shr_bare'))).rejects.toThrow('must identify its provider');
    expect(loadPublication).not.toHaveBeenCalled();
  });

  it('points a builtin at its own card, versioned by its picture', async () => {
    await expect(loader(loaderArgs('builtin~replicad.birdhouse'))).resolves.toMatchObject({
      // oxlint-disable-next-line typescript/no-unsafe-assignment -- Vitest's asymmetric matcher is typed `any`.
      builtin: { cardPath: expect.stringMatching(/^\/share-cards\/replicad\/birdhouse\.jpg\?v=\d+-[\da-f]{8}$/u) },
    });
  });
});

describe('/s link previews', () => {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- mirrors the environment variable's name.
  const rootMatch = { id: 'root', loaderData: { env: { TAU_FRONTEND_URL: 'https://tau.new' } } };
  const tagsOf = (slug: string, state: Readonly<{ loaderData?: unknown; error?: unknown }>) =>
    meta({ matches: [rootMatch], location: { pathname: `/s/${slug}` }, ...state } as unknown as Parameters<
      typeof meta
    >[0]);

  it('shows a builtin by name with its card', () => {
    const builtin = { title: 'Birdhouse', description: '', cardPath: '/share-cards/replicad/birdhouse.jpg?v=1' };
    const tags = tagsOf('builtin~replicad.birdhouse', { loaderData: { kind: 'portable', builtin } });

    expect(tags).toEqual(
      expect.arrayContaining([
        { title: 'Birdhouse · Tau' },
        { property: 'og:title', content: 'Birdhouse' },
        { property: 'og:description', content: 'A CAD example from Tau.' },
        { property: 'og:url', content: 'https://tau.new/s/builtin~replicad.birdhouse' },
        { property: 'og:image', content: 'https://tau.new/share-cards/replicad/birdhouse.jpg?v=1' },
        { property: 'og:image:alt', content: 'Preview of Birdhouse' },
      ]),
    );
    expect(tags).not.toContainEqual({ name: 'robots', content: 'noindex, nofollow' });
  });

  it.each([
    ['direct', undefined],
    ['github-gist~0123456789abcdef', 'https://tau.new/s/github-gist~0123456789abcdef'],
  ])('says nothing about the project behind %s', (slug, url) => {
    const tags = tagsOf(slug, { loaderData: { kind: 'portable' } });

    expect(tags).toEqual(
      expect.arrayContaining([
        { title: 'Shared project · Tau' },
        { property: 'og:image', content: 'https://tau.new/share-cards/tau.jpg?v=1' },
        { name: 'robots', content: 'noindex, nofollow' },
        { name: 'referrer', content: 'no-referrer' },
      ]),
    );
    expect(tags?.find((tag) => 'property' in tag && tag.property === 'og:url')).toEqual(
      url === undefined ? undefined : { property: 'og:url', content: url },
    );
  });

  it('answers a refused cloud link from its status', () => {
    const error = { status: 401, statusText: '', internal: false, data: '{"reason":"sign-in-required"}' };

    expect(tagsOf('tau~shr_1', { error })).toContainEqual({ property: 'og:title', content: 'Private project' });
  });

  it('gives no relative address when the origin is unknown', () => {
    const tags = meta({
      matches: [],
      location: { pathname: '/s/direct' },
      loaderData: { kind: 'portable' },
    } as unknown as Parameters<typeof meta>[0]);

    expect(JSON.stringify(tags)).not.toMatch(/og:url|og:image|canonical/u);
  });
});

describe('portable parameter records', () => {
  it('reads a current record without rewriting the archived bytes', () => {
    const artifact = portableArtifact({
      activeGroup: 'default',
      groups: { default: { values: { width: 12 } } },
    });

    const resolved = resolvePortableArtifact(artifact);

    expect(resolved?.parameters).toEqual({ width: 12 });
    expect(resolved?.parameterDiagnostic).toBeUndefined();
    expect(resolved?.files[parameterEntryPath('main.ts')]?.content).toBe(artifact.files[2]?.content);
  });

  it.each([
    [{ recordVersion: 1, activeGroup: 'default', groups: {} }, 'not a valid record'],
    [{ activeGroup: 'missing', groups: { default: { values: { width: 12 } } } }, 'not a valid record'],
    ['{', 'not a valid record'],
  ])('preserves %s record bytes and reports the read-only diagnostic', (record, label) => {
    const artifact = portableArtifact(record);

    const resolved = resolvePortableArtifact(artifact);

    expect(resolved?.parameters).toEqual({});
    expect(resolved?.parameterDiagnostic).toContain(label);
    expect(resolved?.files[parameterEntryPath('main.ts')]?.content).toBe(artifact.files[2]?.content);
  });
});
