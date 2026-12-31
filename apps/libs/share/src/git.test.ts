import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { projectManifestSchemaUrl } from '@taucad/types';
import { createShareArchive, shareArtifactCodec } from '#artifact.js';
import { frameGitObject } from '#git-objects.js';
import type { GitObject, GitObjectKind } from '#git-objects.js';
import { formatGitReference } from '#git-reference.js';
import type { GitReference } from '#git-reference.js';
import { gitShareProvider } from '#git.js';

const encode = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

type Place = GitReference['place'];
const github: Place = { host: 'github', repositoryId: 42 };
const tau: Place = { host: 'tau', projectId: projectIdSchema.parse('proj_0123456789abcdefghijk') };
const hashOf = { github: 'sha1', tau: 'sha256' } as const;

const createHistory = (place: Place) => {
  const objects = new Map<string, GitObject>();
  const add = (kind: GitObjectKind, body: Uint8Array<ArrayBuffer>): string => {
    const name = createHash(hashOf[place.host]).update(frameGitObject({ kind, body })).digest('hex');
    objects.set(name, { kind, body });
    return name;
  };
  const tree = (entries: ReadonlyArray<readonly [mode: string, segment: string, name: string]>): string =>
    add(
      'tree',
      new Uint8Array(
        Buffer.concat(
          entries.flatMap(([mode, segment, name]) => [Buffer.from(`${mode} ${segment}\0`), Buffer.from(name, 'hex')]),
        ),
      ),
    );
  const commit = (root: string): string =>
    add('commit', encode(`tree ${root}\nauthor A <a@tau.test> 0 +0000\ncommitter A <a@tau.test> 0 +0000\n\nOne\n`));
  const blob = (text: string): string => add('blob', encode(text));
  return { place, objects, blob, tree, commit };
};

const manifest = JSON.stringify({
  $schema: projectManifestSchemaUrl,
  name: 'Birdhouse',
  description: 'Example',
  tags: [],
  assets: { main: { entryPath: 'main.ts' } },
});

const createProject = (
  place: Place = github,
  ...more: ReadonlyArray<readonly [mode: string, segment: string, name: string]>
) => {
  const history = createHistory(place);
  const project = history.tree([
    ...more,
    ['100644', 'main.ts', history.blob('export default 1;')],
    ['100644', 'tau.json', history.blob(manifest)],
  ]);
  const version = history.commit(
    history.tree([
      ['100644', 'README.md', history.blob('Elsewhere')],
      ['40000', 'birdhouse', project],
    ]),
  );
  return { ...history, version };
};

const open = async (
  {
    place,
    objects,
    version,
  }: { readonly place: Place; readonly objects: ReadonlyMap<string, GitObject>; readonly version: string },
  options: {
    readonly fetch?: typeof globalThis.fetch;
    readonly root?: string;
    readonly change?: (sent: GitObject[]) => GitObject[];
  } = {},
) => {
  const sent = options.change?.([...objects.values()]) ?? [...objects.values()];
  const body = new Uint8Array(Buffer.concat(sent.map((object) => frameGitObject(object))));
  const fetch = options.fetch ?? (async () => new Response(body));
  const reference = formatGitReference({
    place,
    version,
    root: options.root ?? 'birdhouse',
  });
  const opened = await gitShareProvider.resolve!(
    { locator: { providerId: 'git', reference }, secrets: {} },
    {
      origin: 'https://tau.new',
      gitVersionUrl: 'https://api.tau.new/v1/repositories/version',
      privateGitVersionUrl: 'https://api.tau.new/v1/github/version',
      projectsUrl: 'https://api.tau.new/v1/projects',
      fetch,
      artifactCodec: {
        ...shareArtifactCodec,
        pack: async (snapshot) => {
          const archive = await createShareArchive(snapshot);
          return {
            archive,
            encodedArchive: '',
            metrics: { fileCount: 0, uncompressedBytes: 0, archiveBytes: 0, encodedCharacters: 0 },
          };
        },
      },
    },
  );
  return Object.fromEntries(opened.files.map(({ path, content }) => [path, new TextDecoder().decode(content)]));
};

const textOf = ({ body }: GitObject): string => new TextDecoder().decode(body);

describe('git share provider', () => {
  describe.each([github, tau])('a version kept at $host', (place) => {
    it('should open the folder of the version the link names', async () => {
      const files = await open(createProject(place));
      expect(Object.keys(files)).toEqual(['main.ts', 'tau.json']);
      expect(files['main.ts']).toBe('export default 1;');
    });

    it.each([
      ['a file', 'export default 1;', 'export default 2;'],
      ['the project details', 'Birdhouse', 'Birdcages'],
      ['the commit', 'One', 'Two'],
    ])('should refuse the version when one byte of %s changed', async (_name, before, after) => {
      const change = (sent: GitObject[]): GitObject[] =>
        sent.map((object) =>
          object.kind !== 'tree' && textOf(object).includes(before)
            ? { ...object, body: encode(textOf(object).replace(before, after)) }
            : object,
        );
      await expect(open(createProject(place), { change })).rejects.toMatchObject({
        code: 'SHARE_ARTIFACT_INVALID',
        message: 'What arrived is not the version this link names.',
      });
    });
  });

  it('should ask Tau for a version kept there, as the person who opens it', async () => {
    const asked = vi.fn<typeof globalThis.fetch>(async () => new Response(undefined, { status: 401 }));
    await expect(open(createProject(tau), { fetch: asked })).rejects.toMatchObject({ code: 'SHARE_AUTH_REQUIRED' });
    const [url, options] = asked.mock.calls[0]!;
    expect(url).toBeInstanceOf(URL);
    expect((url as URL).href).toMatch(
      /^https:\/\/api\.tau\.new\/v1\/projects\/proj_0123456789abcdefghijk\/git\/versions\/[0-9a-f]{64}\?folder=birdhouse$/u,
    );
    expect(options).toMatchObject({ credentials: 'include' });
  });

  it.each([
    [401, 'SHARE_AUTH_REQUIRED'],
    [404, 'SHARE_PROVIDER_UNAVAILABLE'],
  ])('should ask again as the person when GitHub has it for nobody, and say so on %i', async (status, code) => {
    const asked = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(undefined, { status: 404 }))
      .mockResolvedValueOnce(new Response(undefined, { status }));
    await expect(open(createProject(), { fetch: asked })).rejects.toMatchObject({ code });
    expect(asked.mock.calls.map(([url, options]) => [(url as URL).pathname, options?.credentials])).toEqual([
      ['/v1/repositories/version', 'omit'],
      ['/v1/github/version', 'include'],
    ]);
  });

  it('should open a version that only the person may read, and still check every byte', async () => {
    const project = createProject();
    const answer = (sent: GitObject[]) => {
      const body = new Uint8Array(Buffer.concat(sent.map((object) => frameGitObject(object))));
      return vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(new Response(undefined, { status: 404 }))
        .mockResolvedValueOnce(new Response(body));
    };
    const objects = [...project.objects.values()];
    await expect(open(project, { fetch: answer(objects) })).resolves.toHaveProperty(['main.ts'], 'export default 1;');
    await expect(open(project, { fetch: answer(objects.slice(1)) })).rejects.toMatchObject({
      code: 'SHARE_ARTIFACT_INVALID',
    });
  });

  it('should refuse another whole version sent in its place', async () => {
    const other = createProject(github, ['100644', 'extra.ts', '0'.repeat(40)]);
    await expect(open(createProject(), { change: () => [...other.objects.values()] })).rejects.toMatchObject({
      message: 'What arrived is not the version this link names.',
    });
  });

  it.each(['commit', 'tree', 'blob'])('should refuse a version sent without a %s', async (kind) => {
    await expect(
      open(createProject(), { change: (sent) => sent.filter((object) => object.kind !== kind) }),
    ).rejects.toMatchObject({ code: 'SHARE_ARTIFACT_INVALID' });
  });

  it('should say so when the version has no such folder', async () => {
    await expect(open(createProject(), { root: 'boathouse' })).rejects.toMatchObject({
      message: 'This version does not have the folder this link names.',
    });
  });

  it.each([
    ['a link to another file', '120000'],
    ['another repository', '160000'],
  ])('should refuse a folder that holds %s', async (_name, mode) => {
    await expect(open(createProject(github, [mode, 'elsewhere', '1'.repeat(40)]))).rejects.toMatchObject({
      code: 'SHARE_ARTIFACT_INVALID',
    });
  });

  it('should leave out what Tau keeps for itself and keep saved values', async () => {
    const history = createHistory(github);
    const values = history.tree([['100644', 'main.ts.json', history.blob('{}')]]);
    const own = history.tree([
      ['100644', 'chat.json', history.blob('private')],
      ['40000', 'parameters', values],
    ]);
    const version = history.commit(
      history.tree([
        ['40000', '.tau', own],
        ['100644', 'main.ts', history.blob('export default 1;')],
        ['100644', 'tau.json', history.blob(manifest)],
      ]),
    );
    const files = await open({ ...history, version }, { root: '' });
    expect(Object.keys(files).sort()).toEqual(['.tau/parameters/main.ts.json', 'main.ts', 'tau.json']);
  });

  it('should end on folders that hold only folders', async () => {
    const history = createHistory(github);
    let folder = history.tree([]);
    for (let depth = 0; depth < 40; depth += 1) {
      folder = history.tree([
        ['40000', 'a', folder],
        ['40000', 'b', folder],
      ]);
    }
    const version = history.commit(folder);
    await expect(open({ ...history, version }, { root: '' })).rejects.toMatchObject({ code: 'SHARE_ARTIFACT_LIMIT' });
  });
});
