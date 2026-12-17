/**
 * The cloud hold's guard (project identity OQ19, I13): which remotes are the cloud's, and that every call to one is
 * refused before its request while the copy is held.
 */
import { githubRepositoryIdSchema } from '#github-repository-id.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { revisionId } from '#algorithms/index.js';
import {
  cloudHoldPath,
  cloudProjectOf,
  deleteCloudHold,
  guardCloudHold,
  readCloudHold,
  sameRemoteUrl,
} from '#cloud-hold.js';
import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import type { RevisionPort } from '#revision-port.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

const cloud = 'https://api.tau.new/v1/git/proj_GuardProjectAAAAAAAAA.git';

const guarded = async (held: boolean) => {
  const root = await mkdtemp(join(tmpdir(), 'tau-cloud-hold-'));
  roots.push(root);
  const store = createIsomorphicGitRevisionPort({ filesystem: new NodeFsProvider(root) });
  await store.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  await store.setRemote({ name: 'origin', url: `${cloud}/` });
  await store.setRemote({
    name: 'github-22',
    url: 'https://github.com/o/r.git',
    provider: 'github',
    repositoryId: githubRepositoryIdSchema.parse('22'),
  });
  /* Every call the guard lets through is answered here, and none reaches a network. */
  const port: RevisionPort = {
    ...store,
    listRemoteRefs: vi.fn(async () => []),
    fetch: vi.fn(async () => ({ refs: [] })),
    push: vi.fn(async () => ({ refs: [] })),
    setRemote: vi.fn(async () => undefined),
    readTree: vi.fn(async () => undefined),
    fetchLargeObjects: vi.fn(async () => new Map()),
  };
  return { port, guard: guardCloudHold(port, { held: async () => held, cloudUrl: () => cloud }) };
};

describe('the cloud hold guard', () => {
  it('should read two addresses of one repository as one', () => {
    expect(sameRemoteUrl(cloud, `${cloud}/`)).toBe(true);
    expect(sameRemoteUrl(cloud, cloud.replace('api.tau.new', 'API.TAU.NEW'))).toBe(true);
    expect(sameRemoteUrl(cloud, cloud.replace(/\.git$/u, ''))).toBe(true);
    expect(sameRemoteUrl(cloud, 'https://api.tau.new/v1/git/proj_OtherProjectAAAAAAAAAA.git')).toBe(false);
  });

  it('should name the project of a cloud address with or without its .git, and none for another address (W9 review)', () => {
    expect(cloudProjectOf(cloud)).toBe('proj_GuardProjectAAAAAAAAA');
    expect(cloudProjectOf(`${cloud}/`)).toBe('proj_GuardProjectAAAAAAAAA');
    expect(cloudProjectOf(cloud.replace(/\.git$/u, ''))).toBe('proj_GuardProjectAAAAAAAAA');
    expect(cloudProjectOf('http://127.0.0.1:4100/v1/git/proj_GuardProjectAAAAAAAAA/')).toBe(
      'proj_GuardProjectAAAAAAAAA',
    );
    expect(cloudProjectOf('https://github.com/o/r.git')).toBeUndefined();
    expect(cloudProjectOf('https://api.tau.new/v1/git/proj_GuardProjectAAAAAAAAA.gitx')).toBeUndefined();
    expect(cloudProjectOf(undefined)).toBeUndefined();
  });

  it('should refuse every call to the cloud while held, by name, by address or by a named remote’s address', async () => {
    const { port, guard } = await guarded(true);

    await expect(guard.listRemoteRefs({ name: 'tau', url: cloud })).rejects.toMatchObject({ code: 'CLOUD_HELD' });
    await expect(guard.listRemoteRefs('origin')).rejects.toMatchObject({ code: 'CLOUD_HELD' });
    await expect(guard.fetch({ remote: 'tau' })).rejects.toMatchObject({ code: 'CLOUD_HELD' });
    await expect(guard.fetch({ remote: 'origin' })).rejects.toMatchObject({ code: 'CLOUD_HELD' });
    await expect(guard.push({ remote: 'origin', refs: [] })).rejects.toMatchObject({ code: 'CLOUD_HELD' });
    await expect(guard.setRemote({ name: 'backup', url: `${cloud}/` })).rejects.toMatchObject({ code: 'CLOUD_HELD' });
    expect(port.listRemoteRefs).not.toHaveBeenCalled();
    expect(port.fetch).not.toHaveBeenCalled();
    expect(port.push).not.toHaveBeenCalled();
    expect(port.setRemote).not.toHaveBeenCalled();
  });

  /* W9 review: in safe mode the host cannot name the cloud's address; the project's own address is still the cloud's. */
  it('should refuse the project’s own cloud address while held when the host cannot name it', async () => {
    const { port } = await guarded(true);
    const guard = guardCloudHold(port, {
      held: async () => true,
      cloudUrl: () => {
        throw new Error('safe mode');
      },
      ownCloudRepository: (url) => url.includes('/v1/git/proj_GuardProjectAAAAAAAAA.git'),
    });

    await expect(guard.fetch({ remote: 'origin' })).rejects.toMatchObject({ code: 'CLOUD_HELD' });
    await expect(
      guard.listRemoteRefs({ name: 'origin', url: 'https://api.other.example/v1/git/proj_GuardProjectAAAAAAAAA.git' }),
    ).rejects.toMatchObject({ code: 'CLOUD_HELD' });
    await guard.fetch({ remote: 'github-22' });
    expect(port.fetch).toHaveBeenCalledOnce();
    expect(port.listRemoteRefs).not.toHaveBeenCalled();
  });

  it('should pass another remote while held, and the cloud while not held', async () => {
    const held = await guarded(true);
    await held.guard.fetch({ remote: 'github-22' });
    await held.guard.push({ remote: 'github-22', refs: [] });
    expect(held.port.fetch).toHaveBeenCalledOnce();
    expect(held.port.push).toHaveBeenCalledOnce();

    const free = await guarded(false);
    await free.guard.fetch({ remote: 'tau' });
    await free.guard.listRemoteRefs({ name: 'tau', url: cloud });
    expect(free.port.fetch).toHaveBeenCalledOnce();
    expect(free.port.listRemoteRefs).toHaveBeenCalledOnce();
  });

  it('should refuse a large-object fetch, and a tree read that may fetch, while held and the store names the cloud', async () => {
    const { port, guard } = await guarded(true);
    const id = revisionId('0'.repeat(40));

    await expect(guard.fetchLargeObjects!([{ oid: 'a'.repeat(64), size: 1 }])).rejects.toMatchObject({
      code: 'CLOUD_HELD',
    });
    await expect(guard.readTree(id)).rejects.toMatchObject({ code: 'CLOUD_HELD' });
    await expect(guard.readTree(id, { largeObjects: 'stored' })).rejects.toMatchObject({ code: 'CLOUD_HELD' });
    expect(port.fetchLargeObjects).not.toHaveBeenCalled();
    expect(port.readTree).not.toHaveBeenCalled();
    /* A read from this store alone reaches no remote. */
    await guard.readTree(id, { largeObjects: 'local' });
    expect(port.readTree).toHaveBeenCalledOnce();
  });

  it('should pass large-object fetches of a held copy whose store no longer names the cloud, and of a free one', async () => {
    const held = await guarded(true);
    await held.port.removeRemote('origin');
    await held.guard.fetchLargeObjects!([{ oid: 'a'.repeat(64), size: 1 }]);
    await held.guard.readTree(revisionId('0'.repeat(40)));
    expect(held.port.fetchLargeObjects).toHaveBeenCalledOnce();
    expect(held.port.readTree).toHaveBeenCalledOnce();

    const free = await guarded(false);
    await free.guard.fetchLargeObjects!([{ oid: 'a'.repeat(64), size: 1 }]);
    await free.guard.readTree(revisionId('0'.repeat(40)));
    expect(free.port.fetchLargeObjects).toHaveBeenCalledOnce();
    expect(free.port.readTree).toHaveBeenCalledOnce();
  });
});

describe('deleteCloudHold (W9)', () => {
  it('should delete the record and any whole sibling a reader would answer from in its place', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-cloud-hold-delete-'));
    roots.push(root);
    const files = new NodeFsProvider(root);
    await files.writeFile(cloudHoldPath, JSON.stringify({ version: 1 }));
    /* A writer stopped between unlinking the record and renaming its sibling into place. */
    await files.writeFile(`${cloudHoldPath}.stopped.writing`, JSON.stringify({ version: 1 }));
    await files.writeFile('.git/config', '');

    await deleteCloudHold(files);
    await deleteCloudHold(files);

    await expect(readCloudHold(files)).resolves.toBeUndefined();
    await expect(files.exists('.git/config')).resolves.toBe(true);
  });

  it('should keep the record while a sibling it would answer from cannot be deleted, so every reader still sees a hold', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-cloud-hold-delete-'));
    roots.push(root);
    const files = new NodeFsProvider(root);
    await files.writeFile(cloudHoldPath, JSON.stringify({ version: 1 }));
    await files.writeFile(`${cloudHoldPath}.stopped.writing`, JSON.stringify({ version: 1 }));
    const failing = new Proxy(files, {
      get: (target, property) =>
        property === 'unlink'
          ? async (path: string) => {
              if (path.endsWith('.writing')) {
                throw Object.assign(new Error('busy'), { code: 'EBUSY' });
              }
              return target.unlink(path);
            }
          : (Reflect.get(target, property, target) as (...args: unknown[]) => unknown).bind(target),
    });

    await expect(deleteCloudHold(failing)).rejects.toThrow('busy');

    /* Admission (the record itself) and recovery (the record or its sibling) agree: still held. */
    await expect(files.exists(cloudHoldPath)).resolves.toBe(true);
    await expect(readCloudHold(files)).resolves.toStrictEqual({ version: 1 });
  });

  it.each([
    ['an array', '[]'],
    ['a number', '1'],
    ['another version', JSON.stringify({ version: 2 })],
    ['a remote with no address', JSON.stringify({ version: 1, remote: { name: 'tau' } })],
    ['a separation that is not an id', JSON.stringify({ version: 1, separated: 7 })],
    ['a separation that is not a project id', JSON.stringify({ version: 1, separated: '' })],
    ['a separation that names a path', JSON.stringify({ version: 1, separated: '../other' })],
    ['a `completing` that is not true', JSON.stringify({ version: 1, completing: 'yes' })],
  ])('should read a record that parses but is %s as a hold it cannot read, never as no hold', async (_name, text) => {
    const root = await mkdtemp(join(tmpdir(), 'tau-cloud-hold-shape-'));
    roots.push(root);
    const files = new NodeFsProvider(root);
    await files.writeFile(cloudHoldPath, text);

    await expect(readCloudHold(files)).resolves.toStrictEqual({
      version: 1,
      unreadable: true,
    });
  });
});
