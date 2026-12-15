import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { createIsomorphicGitRevisionPort } from '@taucad/revisions';
import type { RevisionPort } from '@taucad/revisions';
import { expect, it, vi } from 'vitest';

import { createProjectRevisions, openProjectRevisions } from '#revisions.js';
import { projectIdSchema } from '@taucad/project-core/project-id';

const projectId = projectIdSchema.parse('proj_W9Hostheldaaaaaaaaaa0');

const openAt = (filesystem: NodeFsProvider, workspaceRoot: string) =>
  createProjectRevisions({
    via: 'desktop',
    workspaceRoot,
    projectId,
    watchWorkspace: false,
    filesystem: () => filesystem,
    port: createIsomorphicGitRevisionPort({ filesystem, checkouts: { projectId, root: () => filesystem } }),
  });

/* Project identity W9 (OQ1): the channel's status says the copy is held, and the person's Keep in sync ends it. */
it('should say a held copy is held in its status, and end the hold on the keepInSync request', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-host-held-'));
  const filesystem = new NodeFsProvider(workspaceRoot);
  await filesystem.writeFile('main.ts', 'first');
  const first = openAt(filesystem, workspaceRoot);
  await first.opened();
  await first.release();
  /* A copy of this folder made outside Tau, as the first open of another copy holds it. */
  await filesystem.writeFile('.git/tau-cloud-hold.json', JSON.stringify({ version: 1 }));
  const revisions = openAt(filesystem, workspaceRoot);
  try {
    await revisions.opened();
    await vi.waitFor(() => {
      expect(revisions.status().held).toBe(true);
    });

    await revisions.channel.request({ command: 'keepInSync' });

    expect(revisions.status().held).toBeUndefined();
    await expect(filesystem.exists('.git/tau-cloud-hold.json')).resolves.toBe(false);
  } finally {
    await revisions.release();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

/* W9 review: in safe mode the cloud address cannot be used, so a hold that names a remote stays for a normal open. */
it('should keep a hold that names a remote in safe mode, and release one with nothing to restore', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-host-held-safe-'));
  const filesystem = new NodeFsProvider(workspaceRoot);
  await filesystem.writeFile('main.ts', 'first');
  const port = createIsomorphicGitRevisionPort({ filesystem, checkouts: { projectId, root: () => filesystem } });
  const revisions = createProjectRevisions({
    via: 'desktop',
    workspaceRoot,
    projectId,
    watchWorkspace: false,
    filesystem: () => filesystem,
    port,
    apiBaseUrl: 'https://api.tau.new',
    safeMode: true,
  });
  const recorded = { name: 'tau', url: `https://api.tau.new/v1/git/${projectId}.git` };
  try {
    await revisions.opened();
    await filesystem.writeFile('.git/tau-cloud-hold.json', JSON.stringify({ version: 1, remote: recorded }));

    await expect(revisions.channel.request({ command: 'keepInSync' })).rejects.toMatchObject({
      code: 'CLOUD_UNNAMED',
    });

    expect(JSON.parse(await filesystem.readFile('.git/tau-cloud-hold.json', 'utf8'))).toStrictEqual({
      version: 1,
      remote: recorded,
    });
    await expect(port.listRemotes()).resolves.toStrictEqual([]);

    await filesystem.writeFile('.git/tau-cloud-hold.json', JSON.stringify({ version: 1 }));
    await revisions.channel.request({ command: 'keepInSync' });
    await expect(filesystem.exists('.git/tau-cloud-hold.json')).resolves.toBe(false);
  } finally {
    await revisions.release();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

/* W9 review: safe mode names no cloud address, yet a held copy's own cloud `origin` is still the cloud's: the open
 * unlinks it, and nothing reaches it. */
it('should unlink a held copy’s own cloud origin at open in safe mode', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-host-held-safe-origin-'));
  const filesystem = new NodeFsProvider(workspaceRoot);
  await filesystem.writeFile('main.ts', 'first');
  /* A project id as the cloud's addresses carry it, so the address alone names the project. */
  const ownId = projectIdSchema.parse('proj_W9HostSafeOriginAAAAA');
  const port = createIsomorphicGitRevisionPort({
    filesystem,
    checkouts: { projectId: ownId, root: () => filesystem },
  });
  await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  await port.setRemote({ name: 'origin', url: `https://api.tau.new/v1/git/${ownId}.git` });
  await filesystem.writeFile('.git/tau-cloud-hold.json', JSON.stringify({ version: 1 }));
  const revisions = createProjectRevisions({
    via: 'desktop',
    workspaceRoot,
    projectId: ownId,
    watchWorkspace: false,
    filesystem: () => filesystem,
    port,
    apiBaseUrl: 'https://api.tau.new',
    safeMode: true,
  });
  try {
    await revisions.opened();

    await expect(port.listRemotes()).resolves.toStrictEqual([]);
  } finally {
    await revisions.release();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

/* W9: the project a separation names is a project id, and a retried separation keeps the one it began with. */
it('should refuse a separateCopy whose id is not a project id, and answer the project an earlier separation named', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-host-separate-'));
  const filesystem = new NodeFsProvider(workspaceRoot);
  await filesystem.writeFile('main.ts', 'first');
  const revisions = openAt(filesystem, workspaceRoot);
  try {
    await revisions.opened();

    await expect(
      revisions.channel.request({ command: 'separateCopy', projectId: '../elsewhere' }),
    ).rejects.toMatchObject({ code: 'INVALID_REVISION_REQUEST' });
    await expect(filesystem.exists('.git/tau-cloud-hold.json')).resolves.toBe(false);

    const first = await revisions.channel.request({
      command: 'separateCopy',
      projectId: projectIdSchema.parse('proj_W9HostFirstAAAAAAAAAA'),
    });
    const retried = await revisions.channel.request({
      command: 'separateCopy',
      projectId: projectIdSchema.parse('proj_W9HostRetryAAAAAAAAAA'),
    });

    expect(first.result).toStrictEqual({ projectId: projectIdSchema.parse('proj_W9HostFirstAAAAAAAAAA') });
    expect(retried.result).toStrictEqual({ projectId: projectIdSchema.parse('proj_W9HostFirstAAAAAAAAAA') });
  } finally {
    await revisions.release();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

/* W9 review: the channel answers what a Reconnect came to, so the page never reports one that took nothing back. */
it('should answer the reconnectCheckouts request with how many checkouts came back and how many stay unavailable', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-host-reconnect-'));
  const filesystem = new NodeFsProvider(workspaceRoot);
  await filesystem.writeFile('main.ts', 'first');
  const revisions = openAt(filesystem, workspaceRoot);
  try {
    await revisions.opened();

    const answer = await revisions.channel.request({ command: 'reconnectCheckouts' });

    expect(answer.result).toStrictEqual({ reconnected: 0, remaining: 0 });
  } finally {
    await revisions.release();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

/* W9: another client of the shared folder held the copy after this one opened it; the refused call says so. */
it('should say the copy is held once a cloud call is refused because another client held it since', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-host-held-later-'));
  const filesystem = new NodeFsProvider(workspaceRoot);
  await filesystem.writeFile('main.ts', 'first');
  const revisions = createProjectRevisions({
    via: 'desktop',
    workspaceRoot,
    projectId,
    watchWorkspace: false,
    apiBaseUrl: 'https://api.tau.new',
    filesystem: () => filesystem,
    port: createIsomorphicGitRevisionPort({ filesystem, checkouts: { projectId, root: () => filesystem } }),
  });
  try {
    await revisions.opened();
    expect(revisions.status().held).toBeUndefined();
    await filesystem.writeFile('.git/tau-cloud-hold.json', JSON.stringify({ version: 1 }));

    await revisions.channel.request({ command: 'connectRemote', kind: 'tau' });

    await vi.waitFor(() => {
      expect(revisions.status().held).toBe(true);
    });
  } finally {
    await revisions.release();
    await rm(workspaceRoot, { recursive: true, force: true });
  }
});

/*
 * W9 (the narrowing replaced): the command line keys no working copy, and still never reaches the original's cloud
 * from a copy that was made a separate project but kept the original's remote. The open unlinks it (W9 review N3).
 */
it('should reach no cloud repository of the original from a separated copy on the command line', async () => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'tau-host-separated-cli-'));
  const configDirectory = await mkdtemp(join(tmpdir(), 'tau-host-separated-cli-config-'));
  const previousConfig = process.env['TAU_CONFIG_DIR'];
  process.env['TAU_CONFIG_DIR'] = configDirectory;
  const separated = projectIdSchema.parse('proj_W9HostSeparatedAAAAAA');
  const original = 'https://api.tau.new/v1/git/proj_W9HostOriginalAAAAAAA.git';
  const filesystem = new NodeFsProvider(workspaceRoot);
  await filesystem.writeFile('main.ts', 'first');
  await filesystem.writeFile('.tau/project.json', `${JSON.stringify({ version: 1, projectId: separated })}\n`);
  const real = createIsomorphicGitRevisionPort({
    filesystem,
    checkouts: { projectId: separated, root: () => filesystem },
  });
  await real.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  await real.setRemote({ name: 'origin', url: original });
  await real.setRemote({ name: 'tau', url: original });
  const reached: string[] = [];
  const urlOf = async (remote: string | Readonly<{ url: string }>): Promise<string | undefined> => {
    if (typeof remote !== 'string') {
      return remote.url;
    }
    const remotes = await real.listRemotes();
    return remotes.find((entry) => entry.name === remote)?.url;
  };
  const port: RevisionPort = {
    ...real,
    listRemoteRefs: async (remote, input) => {
      reached.push(`list ${String(await urlOf(remote))}`);
      return real.listRemoteRefs(remote, input);
    },
    fetch: async (input) => {
      reached.push(`fetch ${String(await urlOf(input.remote))}`);
      return { refs: [] };
    },
    push: async (input) => {
      reached.push(`push ${String(await urlOf(input.remote))}`);
      return { refs: [] };
    },
  };
  const revisions = await openProjectRevisions({
    workspaceRoot,
    port,
    apiBaseUrl: 'https://api.tau.new',
  });
  try {
    await revisions.openFromRemote();

    expect(reached.filter((call) => call.endsWith(original))).toStrictEqual([]);
    const remotes = await real.listRemotes();
    expect(remotes.map((remote) => remote.url)).not.toContain(original);
  } finally {
    await revisions.close();
    if (previousConfig === undefined) {
      delete process.env['TAU_CONFIG_DIR'];
    } else {
      process.env['TAU_CONFIG_DIR'] = previousConfig;
    }
    await rm(workspaceRoot, { recursive: true, force: true });
    await rm(configDirectory, { recursive: true, force: true });
  }
}, 60_000);
