// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { ConfigService } from '@nestjs/config';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mock, mockDeep } from 'vitest-mock-extended';
import { openGitVersion, readGitObjects } from '@taucad/share/git-objects';
import { formatGitReference } from '@taucad/share/git-reference';
import type { Environment } from '@taucad/api-core';
import type { RedisService } from '@taucad/api-redis';
import { RepositoriesService } from '#api/repositories/repositories.service.js';

const place = { host: 'github', repositoryId: 42 } as const;
let directory = '';
let version = '';

/* Only what Git needs, so no setting of this machine changes the repository. */
const gitEnvironment = Object.fromEntries([
  ['PATH', process.env['PATH'] ?? ''],
  ['GIT_PROTOCOL', 'version=2'],
  ['GIT_CONFIG_GLOBAL', '/dev/null'],
  ['GIT_CONFIG_NOSYSTEM', '1'],
]) as NodeJS.ProcessEnv;

const git = (arguments_: readonly string[], input?: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    execFileSync('git', ['-C', directory, ...arguments_], {
      input,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: gitEnvironment,
    }),
  );

/* A model long enough, and changed little enough, that Git sends one copy as a delta of the other. */
const model = Array.from({ length: 2000 }, (_, line) => `cube(${String(line * 7919)});`).join('\n');

beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'tau-git-version-'));
  git(['init', '--quiet', '--initial-branch=main']);
  mkdirSync(path.join(directory, 'house/parts'), { recursive: true });
  mkdirSync(path.join(directory, 'other'));
  writeFileSync(path.join(directory, 'house/main.scad'), model);
  writeFileSync(path.join(directory, 'house/parts/roof.scad'), `${model}\ncube(1);`);
  writeFileSync(path.join(directory, 'other/large.bin'), 'x'.repeat(100_000));
  git(['add', '.']);
  git(['-c', 'user.name=A', '-c', 'user.email=a@tau.test', 'commit', '--quiet', '-m', 'One']);
  git(['config', 'uploadpack.allowFilter', 'true']);
  git(['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  version = new TextDecoder().decode(git(['rev-parse', 'HEAD'])).trim();
  git(['repack', '-adfq']);
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** GitHub, played by Git itself on a local repository. */
const stubGithub = (visibility = 'public', lease?: string) => {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname === 'api.github.com') {
        return Response.json(
          Object.fromEntries([
            ['id', 42],
            ['full_name', 'taucad/examples'],
            ['visibility', visibility],
          ]),
        );
      }
      expect(url.href).toBe('https://github.com/taucad/examples.git/git-upload-pack');
      expect(new Headers(init?.headers).get('authorization')).toBe(
        lease === undefined ? null : `Basic ${Buffer.from(`x-access-token:${lease}`).toString('base64')}`,
      );
      const body = init?.body;
      if (typeof body !== 'string') {
        throw new TypeError('Expected a text body');
      }
      asked.push(body);
      try {
        return new Response(git(['upload-pack', '--stateless-rpc', '.'], body));
      } catch (error) {
        const { stdout } = error as { stdout: Uint8Array<ArrayBuffer> };
        return new Response(new Uint8Array(stdout));
      }
    }),
  );
  return asked;
};

const getVersion = async (
  reference: string,
  readLease?: (repositoryId: number) => Promise<string | undefined>,
): Promise<Response> => {
  const redis = mockDeep<RedisService>();
  redis.client.eval.mockResolvedValue(1);
  const config = mock<ConfigService<Environment, true>>();
  config.get.mockReturnValue('token');
  return new RepositoriesService(config, redis).getVersion(
    { reference },
    { ip: '203.0.113.7', requestSignal: new AbortController().signal, readLease },
  );
};

describe('repository version gateway', () => {
  it('should answer the objects of one folder, which open to the same files', async () => {
    const asked = stubGithub();
    const response = await getVersion(formatGitReference({ place, version, root: 'house' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('immutable');
    const bytes = new Uint8Array(gunzipSync(await response.arrayBuffer()));
    const objects = await readGitObjects(bytes, version);
    const files = openGitVersion(objects, { version, root: 'house' });
    expect(files.map((file) => [file.path, new TextDecoder().decode(file.content)])).toEqual([
      ['main.scad', model],
      ['parts/roof.scad', `${model}\ncube(1);`],
    ]);
    expect([...objects.values()].filter(({ kind }) => kind === 'blob')).toHaveLength(2);
    expect(asked).toHaveLength(2);
  });

  it('should answer 404 for a version the repository does not have', async () => {
    stubGithub();
    const response = await getVersion(formatGitReference({ place, version: 'f'.repeat(40), root: '' }));
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('should answer 404 for a private repository without asking it for anything', async () => {
    const asked = stubGithub('private');
    const response = await getVersion(formatGitReference({ place, version, root: '' }));
    expect(response.status).toBe(404);
    expect(asked).toHaveLength(0);
  });

  it('should answer a private repository to somebody whose account can read it, and let nothing keep the answer', async () => {
    const asked = stubGithub('private', 'lease');
    const readLease = vi.fn<(repositoryId: number) => Promise<string | undefined>>().mockResolvedValue('lease');
    const response = await getVersion(formatGitReference({ place, version, root: 'house' }), readLease);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(readLease).toHaveBeenCalledExactlyOnceWith(42);
    expect(asked).toHaveLength(2);
  });

  it('should answer 404 to somebody none of whose accounts can read the repository', async () => {
    const asked = stubGithub('private');
    const response = await getVersion(formatGitReference({ place, version, root: '' }), async () => undefined);
    expect(response.status).toBe(404);
    expect(asked).toHaveLength(0);
  });

  it('should answer 400 for a reference that names no version', async () => {
    stubGithub();
    const response = await getVersion('github-42.main');
    expect(response.status).toBe(400);
  });
});
