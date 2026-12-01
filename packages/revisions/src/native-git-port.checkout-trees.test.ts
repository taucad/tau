/**
 * The native leg's linked checkouts belong to one working copy (project identity blueprint OQ6, I14): git's own
 * worktree registry records where a tree is and the tree's `.git` file names its repository, so two working copies of
 * one project sharing one checkouts directory hold separate trees, and a byte copy's inherited worktrees are dropped.
 */
import { cp, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import { createNativeGitRevisionPort } from '#native-git-port.js';
import type { RevisionPort } from '#revision-port.js';
import { gitToolchainOnPath, removalRetries } from '#test/native-git-harness.js';
import { recordedBy } from '#test/identity.js';

const projectId = 'proj_NativeTreesAAAAAAAAA';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true, ...removalRetries })));
});

const copyIn = (root: string, directory: string): RevisionPort =>
  createNativeGitRevisionPort({
    repositoryPath: join(root, directory),
    checkouts: { projectId, directory: join(root, '.tau', 'checkouts', projectId) },
  });

const featureOf = async (port: RevisionPort) => {
  const checkouts = await port.listCheckouts!();
  return checkouts.find((checkout) => checkout.branch === 'feature');
};

describe.runIf(gitToolchainOnPath)('native linked checkouts of two working copies (OQ6)', () => {
  it('should drop a byte copy’s inherited worktree and give it a tree of its own for the same branch (I14)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-'));
    roots.push(root);
    await mkdir(join(root, 'first'));
    const first = copyIn(root, 'first');
    await first.init({ author: { name: 'Tau', email: 'tau@example.com' } });
    const receipt = await first.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.ts', 'base\n']]),
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 11, 1) },
      summary: { generated: 'Main' },
      largeObjects: false,
    });
    const main = revisionId(receipt.commitId);
    await first.updateRef({ name: 'main', expectedHead: undefined, head: main });
    await first.setHead('main');
    const created = await first.addCheckout!({ branch: 'feature', from: main });

    await cp(join(root, 'first'), join(root, 'second'), { recursive: true });
    const second = copyIn(root, 'second');

    expect(await featureOf(second)).toBeUndefined();
    expect(await second.readRef('feature')).toBe(main);
    const own = await second.addCheckout!({ branch: 'feature' });

    expect(own.id).toBe(created.id);
    expect(own.root).not.toBe(created.root);
    await expect(featureOf(first)).resolves.toMatchObject({ root: created.root });
    await expect(featureOf(second)).resolves.toMatchObject({ root: own.root });
    await expect(readdir(join(root, '.tau', 'checkouts', projectId))).resolves.toHaveLength(2);
  }, 60_000);

  it('should keep, and reconnect, a worktree whose owning repository was renamed (B1)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-rename-'));
    roots.push(root);
    await mkdir(join(root, 'first'));
    const first = copyIn(root, 'first');
    await first.init({ author: { name: 'Tau', email: 'tau@example.com' } });
    const receipt = await first.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.ts', 'base\n']]),
      provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 11, 1) },
      summary: { generated: 'Main' },
      largeObjects: false,
    });
    const main = revisionId(receipt.commitId);
    await first.updateRef({ name: 'main', expectedHead: undefined, head: main });
    await first.setHead('main');
    const created = await first.addCheckout!({ branch: 'feature', from: main });

    await rename(join(root, 'first'), join(root, 'renamed'));
    const renamed = copyIn(root, 'renamed');

    await expect(featureOf(renamed)).resolves.toMatchObject({ root: created.root });
    /* Reconnected: the next listing, and git itself, still know the worktree. */
    await expect(featureOf(renamed)).resolves.toMatchObject({ root: created.root });
    await expect(readdir(join(root, 'renamed', '.git', 'worktrees'))).resolves.toHaveLength(1);
  }, 60_000);
});
