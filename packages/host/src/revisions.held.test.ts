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
