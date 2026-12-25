import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { readProjectId } from '#machine-host.js';
import { projectManifestSchemaUrl, projectToManifest, serializeProjectManifest } from '@taucad/project-core';
import { openNodeProjectFileSystem, resolveNodeProjectIdentity } from '#project-identity.js';
import { exampleId } from '@taucad/ids/testing';
import { projectIdSchema } from '@taucad/project-core/project-id';

const roots: string[] = [];
const originalConfig = process.env['TAU_CONFIG_DIR'];
afterEach(async () => {
  if (originalConfig === undefined) {
    delete process.env['TAU_CONFIG_DIR'];
  } else {
    process.env['TAU_CONFIG_DIR'] = originalConfig;
  }
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});
const project = async (): Promise<string> => {
  const sandbox = await mkdtemp(join(tmpdir(), 'tau-project-identity-'));
  roots.push(sandbox);
  process.env['TAU_CONFIG_DIR'] = join(sandbox, 'config');
  const root = join(sandbox, 'project');
  await mkdir(root);
  return root;
};
const declaration = projectToManifest({
  name: 'Hand authored',
  description: '',
  tags: [],
  assets: { main: { entryPath: 'main.scad' } },
});
const preservedId = exampleId(projectIdSchema, 'proj_AAAAAAAAAAAAAAAAAAAAA');
const legacy = (): string =>
  JSON.stringify({ ...declaration, $schema: 'https://tau.new/schemas/tau-schema-v1.json', id: preservedId });

describe('native project identity', () => {
  it('should initialize an id-free declaration once and preserve its exact authored bytes', async () => {
    const root = await project();
    const bytes = serializeProjectManifest(declaration);
    await writeFile(join(root, 'tau.json'), bytes);
    const filesystem = new NodeFsProvider(root);
    expect(await readProjectId(filesystem)).toBeUndefined();
    const first = await resolveNodeProjectIdentity({ workspaceRoot: root });
    expect(await readProjectId(filesystem)).toBe(first);
    expect(first).toMatch(/^proj_[A-Za-z0-9]{21}$/u);
    expect(await resolveNodeProjectIdentity({ workspaceRoot: root })).toBe(first);
    expect(new Uint8Array(await readFile(join(root, 'tau.json')))).toEqual(bytes);
    expect(JSON.parse(await readFile(join(root, '.tau/project.json'), 'utf8'))).toEqual({
      version: 1,
      projectId: first,
    });
  });
  /* OQ11 on a native host (W9): a stock clone takes back the id its remote names, so that remote is its own. */
  it.each([
    ['origin', [`https://api.tau.new/v1/git/${preservedId}.git`], preservedId],
    ['tau', [`http://127.0.0.1:4100/v1/git/${preservedId}.git/`], preservedId],
    ['no .git suffix', [`https://api.tau.new/v1/git/${preservedId}`], preservedId],
    [
      'two projects',
      [`https://api.tau.new/v1/git/${preservedId}.git`, 'https://api.tau.new/v1/git/proj_BBBBBBBBBBBBBBBBBBBBB.git'],
      undefined,
    ],
    ['no project id', ['https://api.tau.new/v1/git/proj-cloud.git', 'https://github.com/acme/part.git'], undefined],
  ])('should give a clone with no identity record the id its remotes name (%s)', async (_name, urls, expected) => {
    const root = await project();
    await writeFile(join(root, 'tau.json'), serializeProjectManifest(declaration));
    await mkdir(join(root, '.git'));
    await writeFile(
      join(root, '.git', 'config'),
      urls.map((url, index) => `[remote "r${String(index)}"]\n\turl = ${url}\n`).join(''),
    );

    const resolved = await resolveNodeProjectIdentity({ workspaceRoot: root, bootstrap: true });

    if (expected === undefined) {
      expect(resolved).not.toBe(preservedId);
      expect(resolved).toMatch(/^proj_[A-Za-z0-9]{21}$/u);
    } else {
      expect(resolved).toBe(expected);
    }
    expect(JSON.parse(await readFile(join(root, '.tau/project.json'), 'utf8')).projectId).toBe(resolved);
  });
  /*
   * A linked worktree (`git worktree add`) has a `.git` pointer file, and its remotes live in the main repository's
   * shared config (`gitdir:`, then `commondir`). It is the project that config's remote names, so the open never
   * finds that remote mismatched, and never has a reason to touch the main repository's remotes (W9).
   */
  it.each([
    ['an absolute gitdir', (main: string) => join(main, '.git', 'worktrees', 'feature')],
    ['a relative gitdir', () => join('..', 'main', '.git', 'worktrees', 'feature')],
  ])(
    'should give a linked worktree with no identity record the id its shared config names (%s)',
    async (_n, gitdir) => {
      const root = await project();
      const main = join(root, '..', 'main');
      const shared = join(main, '.git');
      const config = `[core]\n\tbare = false\n[remote "origin"]\n\turl = https://api.tau.new/v1/git/${preservedId}.git\n`;
      await mkdir(join(shared, 'worktrees', 'feature'), { recursive: true });
      await writeFile(join(shared, 'config'), config);
      await writeFile(join(shared, 'worktrees', 'feature', 'commondir'), '../..\n');
      await writeFile(join(root, '.git'), `gitdir: ${gitdir(main)}\n`);
      await writeFile(join(root, 'tau.json'), serializeProjectManifest(declaration));

      await expect(resolveNodeProjectIdentity({ workspaceRoot: root, bootstrap: true })).resolves.toBe(preservedId);
      await expect(readFile(join(shared, 'config'), 'utf8')).resolves.toBe(config);
    },
  );
  /* W9 review: a config that is there but cannot be read is never taken for no remote, which would mint a new id. */
  it('should write no identity when the repository config exists but cannot be read', async () => {
    const root = await project();
    await writeFile(join(root, 'tau.json'), serializeProjectManifest(declaration));
    await mkdir(join(root, '.git'));
    await writeFile(
      join(root, '.git', 'config'),
      `[remote "origin"]\n\turl = https://api.tau.new/v1/git/${preservedId}.git\n${'#'.repeat(70 * 1024)}\n`,
    );

    await expect(resolveNodeProjectIdentity({ workspaceRoot: root, bootstrap: true })).rejects.toThrow(/exceeds/u);
    await expect(readFile(join(root, '.tau/project.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
  /* W9 review: a FIFO at the config opens without waiting for a writer and is refused as not a regular file. */
  it.skipIf(process.platform === 'win32')(
    'should refuse a repository config that is a FIFO without waiting for a writer',
    async () => {
      const root = await project();
      await writeFile(join(root, 'tau.json'), serializeProjectManifest(declaration));
      await mkdir(join(root, '.git'));
      execFileSync('mkfifo', [join(root, '.git', 'config')]);

      await expect(resolveNodeProjectIdentity({ workspaceRoot: root, bootstrap: true })).rejects.toThrow(
        /regular file/u,
      );
      await expect(readFile(join(root, '.tau/project.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    },
    2000,
  );
  /* W9 review: a linked worktree's `commondir` that is there but cannot be read never falls back to the private
   * directory, whose missing config would read as no remote and mint a new id. */
  it('should write no identity when a linked worktree’s commondir exists but cannot be read', async () => {
    const root = await project();
    const main = join(root, '..', 'main');
    const shared = join(main, '.git');
    await mkdir(join(shared, 'worktrees', 'feature', 'commondir'), { recursive: true });
    await writeFile(
      join(shared, 'config'),
      `[remote "origin"]\n\turl = https://api.tau.new/v1/git/${preservedId}.git\n`,
    );
    await writeFile(join(root, '.git'), `gitdir: ${join(shared, 'worktrees', 'feature')}\n`);
    await writeFile(join(root, 'tau.json'), serializeProjectManifest(declaration));

    await expect(resolveNodeProjectIdentity({ workspaceRoot: root, bootstrap: true })).rejects.toThrow(/regular file/u);
    await expect(readFile(join(root, '.tau/project.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('should write no identity when the `.git` pointer exists but cannot be read', async () => {
    const root = await project();
    await writeFile(join(root, 'tau.json'), serializeProjectManifest(declaration));
    await writeFile(join(root, '.git'), `gitdir: ${'x'.repeat(5000)}\n`);

    await expect(resolveNodeProjectIdentity({ workspaceRoot: root, bootstrap: true })).rejects.toThrow(/exceeds/u);
    await expect(readFile(join(root, '.tau/project.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('should give a folder whose `.git` pointer names nothing readable a new id', async () => {
    const root = await project();
    await writeFile(join(root, 'tau.json'), serializeProjectManifest(declaration));
    await writeFile(join(root, '.git'), 'not a pointer\n');

    await expect(resolveNodeProjectIdentity({ workspaceRoot: root, bootstrap: true })).resolves.toMatch(
      /^proj_[A-Za-z0-9]{21}$/u,
    );
  });
  it('should keep an identity record over the id its remote names (W9)', async () => {
    const root = await project();
    const separated = 'proj_CCCCCCCCCCCCCCCCCCCCC';
    await writeFile(join(root, 'tau.json'), serializeProjectManifest(declaration));
    await mkdir(join(root, '.tau'));
    await writeFile(join(root, '.tau/project.json'), `${JSON.stringify({ version: 1, projectId: separated })}\n`);
    await mkdir(join(root, '.git'));
    await writeFile(
      join(root, '.git', 'config'),
      `[remote "origin"]\n\turl = https://api.tau.new/v1/git/${preservedId}.git\n`,
    );

    await expect(resolveNodeProjectIdentity({ workspaceRoot: root, bootstrap: true })).resolves.toBe(separated);
  });
  it('should converge concurrent first opens on one complete durable identity', async () => {
    const root = await project();
    await writeFile(join(root, 'tau.json'), serializeProjectManifest(declaration));
    const results = await Promise.all(
      Array.from({ length: 24 }, async () => resolveNodeProjectIdentity({ workspaceRoot: root })),
    );
    expect(new Set(results).size).toBe(1);
    expect(JSON.parse(await readFile(join(root, '.tau/project.json'), 'utf8')).projectId).toBe(results[0]);
  });
  it('should refuse a damaged existing identity without minting a replacement', async () => {
    const root = await project();
    const bytes = serializeProjectManifest(declaration);
    await writeFile(join(root, 'tau.json'), bytes);
    await mkdir(join(root, '.tau'));
    const damaged = JSON.stringify({ version: 2, projectId: preservedId });
    await writeFile(join(root, '.tau/project.json'), damaged);
    await expect(resolveNodeProjectIdentity({ workspaceRoot: root })).rejects.toThrow();
    expect(await readFile(join(root, '.tau/project.json'), 'utf8')).toBe(damaged);
    expect(new Uint8Array(await readFile(join(root, 'tau.json')))).toEqual(bytes);
  });
  it('should preserve a cloud identity while converting only the current legacy manifest', async () => {
    const root = await project();
    await writeFile(join(root, 'tau.json'), legacy());
    expect(await resolveNodeProjectIdentity({ workspaceRoot: root, projectId: preservedId })).toBe(preservedId);
    const manifest: unknown = JSON.parse(await readFile(join(root, 'tau.json'), 'utf8'));
    expect(manifest).toEqual({ ...declaration, $schema: projectManifestSchemaUrl });
    expect(manifest).not.toHaveProperty('id');
  });
  it('should refuse contradictory cloud evidence without changing the original declaration', async () => {
    const root = await project();
    await writeFile(join(root, 'tau.json'), legacy());
    await expect(
      resolveNodeProjectIdentity({
        workspaceRoot: root,
        projectId: exampleId(projectIdSchema, 'proj_BBBBBBBBBBBBBBBBBBBBB'),
      }),
    ).rejects.toThrow('Project identity conflict');
    expect(await readFile(join(root, 'tau.json'), 'utf8')).toBe(legacy());
  });
  it('should preserve the original declaration when identity changes before checked replacement', async () => {
    const root = await project();
    await writeFile(join(root, 'tau.json'), legacy());
    const authority = await openNodeProjectFileSystem(root);
    const filesystem = authority.open(root);
    try {
      await expect(
        resolveNodeProjectIdentity({
          workspaceRoot: root,
          filesystem: {
            writeFileChecked: async (request) => {
              await writeFile(
                join(root, '.tau/project.json'),
                JSON.stringify({ version: 1, projectId: 'proj_BBBBBBBBBBBBBBBBBBBBB' }),
              );
              return filesystem.writeFileChecked(request);
            },
          },
        }),
      ).rejects.toThrow('changed during identity conversion');
      expect(await readFile(join(root, 'tau.json'), 'utf8')).toBe(legacy());
    } finally {
      await authority.close();
    }
  });
  it('should initialize identity from a non-canonical root spelling without syncing its directory on Windows', async () => {
    /* Windows refuses `fsync` on a directory (EPERM), and its runner temp directory is an 8.3 short name
     * (`C:\Users\RUNNER~1\...`) whose real path differs. A first start must still publish one complete record
     * and leave no temporary file beside it. */
    const root = await project();
    await writeFile(join(root, 'tau.json'), serializeProjectManifest(declaration));
    const id = await resolveNodeProjectIdentity({ workspaceRoot: root });
    expect(id).toMatch(/^proj_[A-Za-z0-9]{21}$/u);
    expect(await resolveNodeProjectIdentity({ workspaceRoot: await realpath(root) })).toBe(id);
    expect(await readdir(join(root, '.tau'))).toEqual(['project.json']);
    expect(JSON.parse(await readFile(join(root, '.tau/project.json'), 'utf8'))).toEqual({ version: 1, projectId: id });
  });
  it('should refuse a manifest it cannot read on admission rather than mint an identity it may contradict', async () => {
    const root = await project();
    await mkdir(join(root, 'tau.json'));

    await expect(resolveNodeProjectIdentity({ workspaceRoot: root, bootstrap: true })).rejects.toThrow(
      /must be a regular file/u,
    );
    await expect(readFile(join(root, '.tau/project.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('should allow explicit empty-root admission without creating an authored manifest', async () => {
    const root = await project();
    expect(await resolveNodeProjectIdentity({ workspaceRoot: root })).toBeUndefined();
    const id = await resolveNodeProjectIdentity({ workspaceRoot: root, bootstrap: true });
    expect(id).toMatch(/^proj_[A-Za-z0-9]{21}$/u);
    expect(await readProjectId(new NodeFsProvider(root))).toBe(id);
    await expect(readFile(join(root, 'tau.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await resolveNodeProjectIdentity({ workspaceRoot: root })).toBeUndefined();
  });
});
