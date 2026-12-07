import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { createIsomorphicGitRevisionPort } from '@taucad/revisions';
import { expect, it, vi } from 'vitest';

import { createProjectRevisions } from '#revisions.js';

const projectId = 'proj_W9HostHeldAAAAAAAAAA';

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

    const first = await revisions.channel.request({ command: 'separateCopy', projectId: 'proj_W9HostFirstAAAAAAAAAA' });
    const retried = await revisions.channel.request({
      command: 'separateCopy',
      projectId: 'proj_W9HostRetryAAAAAAAAAA',
    });

    expect(first.result).toStrictEqual({ projectId: 'proj_W9HostFirstAAAAAAAAAA' });
    expect(retried.result).toStrictEqual({ projectId: 'proj_W9HostFirstAAAAAAAAAA' });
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
