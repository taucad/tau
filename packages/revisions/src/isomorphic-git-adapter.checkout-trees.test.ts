/**
 * Linked checkouts belong to one working copy (project identity blueprint OQ6, I14): a record names where its tree
 * is, the tree carries a marker naming the directory that owns it, and a record whose tree is missing or another live
 * copy's is dropped at the listing, never read as an empty tree.
 */
import { cp, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import type { RevisionPort } from '#revision-port.js';
import { recordedBy, testPerson } from '#test/identity.js';

const projectId = 'proj_TreesProjectAAAAAAAA';
const encoder = new TextEncoder();
const sourceDevice = '00000000-0000-4000-8000-0000000000aa';
const rotatedDevice = '00000000-0000-4000-8000-0000000000bb';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

/** A storage root holding one project directory with a revision on `main`. */
const storageRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'tau-checkout-trees-'));
  roots.push(root);
  await mkdir(join(root, 'first'));
  const port = createIsomorphicGitRevisionPort({ filesystem: new NodeFsProvider(join(root, 'first')) });
  await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  const receipt = await port.writeRevision({
    parents: [],
    tree: new ImmutableRevisionTree([['main.ts', encoder.encode('base\n')]]),
    provenance: { source: 'user', ...recordedBy('ada'), createdAt: Date.UTC(2026, 11, 1) },
    summary: { generated: 'Main' },
  });
  await port.updateRef({ name: 'main', expectedHead: undefined, head: revisionId(receipt.commitId) });
  await port.setHead('main');
  /* The copy's own record device, which a tree's owner marker names. */
  await new NodeFsProvider(join(root, 'first')).writeFile(
    '.git/ops-devices.json',
    JSON.stringify({ version: 1, devices: { [testPerson.id]: sourceDevice } }),
  );
  return root;
};

/* A held copy's first open rotated its devices (OQ12): it no longer holds its source's. */
const rotate = async (root: string, directory: string): Promise<void> => {
  await new NodeFsProvider(join(root, directory)).writeFile(
    '.git/ops-devices.json',
    JSON.stringify({ version: 1, devices: { [testPerson.id]: rotatedDevice }, retired: [sourceDevice] }),
  );
};

const legacyIn = (root: string, directory: string): RevisionPort =>
  createIsomorphicGitRevisionPort({
    filesystem: new NodeFsProvider(join(root, directory)),
    checkouts: {
      projectId,
      root: async (id) => {
        await mkdir(join(root, `.tau/checkouts/${projectId}/${id}`), { recursive: true });
        return new NodeFsProvider(join(root, `.tau/checkouts/${projectId}/${id}`));
      },
    },
  });

/** One working copy's port, its trees in the storage root it lives in. */
const copyIn = (root: string, directory: string): RevisionPort => {
  const files = new NodeFsProvider(root);
  return createIsomorphicGitRevisionPort({
    filesystem: new NodeFsProvider(join(root, directory)),
    checkouts: {
      projectId,
      routePrefix: `/checkouts/wc-${directory}`,
      root: async (_id, tree) => {
        await mkdir(join(root, tree), { recursive: true });
        return new NodeFsProvider(join(root, tree));
      },
      trees: { files, owner: directory },
    },
  });
};

const featureOf = async (port: RevisionPort) => {
  const checkouts = await port.listCheckouts!();
  return checkouts.find((checkout) => checkout.branch === 'feature');
};

describe('linked checkouts by recorded location and owner marker (OQ6)', () => {
  it('should give two working copies of one project in one root their own trees for one branch (I7, I14)', async () => {
    const root = await storageRoot();
    const first = copyIn(root, 'first');
    const main = await first.readRef('main');
    const created = await first.addCheckout!({ branch: 'feature', from: main });
    await cp(join(root, 'first'), join(root, 'second'), { recursive: true });
    const second = copyIn(root, 'second');

    /* The copy's inherited record names its source's tree: void, dropped, and its branch keeps its head. */
    expect(await featureOf(second)).toBeUndefined();
    expect(await second.readRef('feature')).toBe(main);
    const own = await second.addCheckout!({ branch: 'feature' });

    expect(created.tree).toMatch(new RegExp(`^\\.tau/checkouts/${projectId}/[^/]+$`, 'u'));
    expect(own.tree).not.toBe(created.tree);
    expect(own.root).toBe(`/checkouts/wc-second/${own.id}`);
    expect(created.root).toBe(`/checkouts/wc-first/${created.id}`);
    expect(own.id).toBe(created.id);
    await new NodeFsProvider(join(root, own.tree!)).writeFile('main.ts', 'second\n');
    expect(new TextDecoder().decode(await new NodeFsProvider(join(root, created.tree!)).readFile('main.ts'))).toBe(
      'base\n',
    );
    /* Neither copy loses its own: each lists exactly its tree. */
    await expect(featureOf(first)).resolves.toMatchObject({ tree: created.tree });
    await expect(featureOf(second)).resolves.toMatchObject({ tree: own.tree });
  });

  it('should drop a record whose tree is missing, and keep its branch (I14)', async () => {
    const root = await storageRoot();
    const first = copyIn(root, 'first');
    const main = await first.readRef('main');
    const created = await first.addCheckout!({ branch: 'feature', from: main });
    await rm(join(root, created.tree!), { recursive: true });

    expect(await featureOf(first)).toBeUndefined();
    expect(await first.readRef('feature')).toBe(main);
  });

  it('should claim a tree written before OQ6, and keep it when its owner is renamed', async () => {
    const root = await storageRoot();
    const first = copyIn(root, 'first');
    const main = await first.readRef('main');
    /* A record from before this change: no tree in it, the tree at the path its id derives, no marker. */
    const legacy = createIsomorphicGitRevisionPort({
      filesystem: new NodeFsProvider(join(root, 'first')),
      checkouts: {
        projectId,
        root: async (id) => {
          await mkdir(join(root, `.tau/checkouts/${projectId}/${id}`), { recursive: true });
          return new NodeFsProvider(join(root, `.tau/checkouts/${projectId}/${id}`));
        },
      },
    });
    const old = await legacy.addCheckout!({ branch: 'feature', from: main });
    const derived = `.tau/checkouts/${projectId}/${old.id}`;

    await expect(featureOf(first)).resolves.toMatchObject({ tree: derived });
    const files = new NodeFsProvider(root);
    expect(JSON.parse(await files.readFile(`${derived}.owner.json`, 'utf8'))).toStrictEqual({
      version: 1,
      owner: 'first',
      devices: [sourceDevice],
    });

    /* Renamed outside Tau: the marker names a directory that is gone, so the copy at the new name takes it over. */
    await rename(join(root, 'first'), join(root, 'renamed'));
    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toMatchObject({ tree: derived });
    expect(JSON.parse(await files.readFile(`${derived}.owner.json`, 'utf8'))).toStrictEqual({
      version: 1,
      owner: 'renamed',
      devices: [sourceDevice],
    });
  });

  it('should remove a checkout’s tree, record and marker together', async () => {
    const root = await storageRoot();
    const first = copyIn(root, 'first');
    const created = await first.addCheckout!({ branch: 'feature', from: await first.readRef('main') });

    await first.removeCheckout!(created.id);

    const files = new NodeFsProvider(root);
    expect(await files.exists(`${created.tree!}.owner.json`)).toBe(false);
    expect(await featureOf(first)).toBeUndefined();
  });

  it('should keep a renamed source’s tree from a rotated byte copy, and give it back to the source (M1)', async () => {
    const root = await storageRoot();
    const first = copyIn(root, 'first');
    const created = await first.addCheckout!({ branch: 'feature', from: await first.readRef('main') });
    await new NodeFsProvider(join(root, created.tree!)).writeFile('work.ts', 'source work\n');
    await cp(join(root, 'first'), join(root, 'copy'), { recursive: true });
    await rotate(root, 'copy');
    await rename(join(root, 'first'), join(root, 'renamed'));

    await expect(featureOf(copyIn(root, 'copy'))).resolves.toBeUndefined();
    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toMatchObject({ tree: created.tree });
    await expect(new NodeFsProvider(join(root, created.tree!)).readFile('work.ts', 'utf8')).resolves.toBe(
      'source work\n',
    );
  });

  it('should take a tree whose marked owner still exists but no longer lists it', async () => {
    const root = await storageRoot();
    const first = copyIn(root, 'first');
    const created = await first.addCheckout!({ branch: 'feature', from: await first.readRef('main') });
    /* Another directory is named, holds a repository, lists nothing, and shares no device with this copy. */
    await mkdir(join(root, 'other', '.git'), { recursive: true });
    await new NodeFsProvider(root).writeFile(
      `${created.tree!}.owner.json`,
      JSON.stringify({ version: 1, owner: 'other', devices: [rotatedDevice] }),
    );

    await expect(featureOf(first)).resolves.toMatchObject({ tree: created.tree });
  });

  it('should give a tree written before OQ6 to exactly one of two copies that open at once (M2)', async () => {
    const root = await storageRoot();
    const legacy = legacyIn(root, 'first');
    await legacy.addCheckout!({ branch: 'feature', from: await legacy.readRef('main') });
    await cp(join(root, 'first'), join(root, 'second'), { recursive: true });

    const once = await Promise.all([featureOf(copyIn(root, 'first')), featureOf(copyIn(root, 'second'))]);
    expect(once.filter((checkout) => checkout !== undefined)).toHaveLength(1);
    const again = [await featureOf(copyIn(root, 'first')), await featureOf(copyIn(root, 'second'))];
    expect(again.map((checkout) => checkout !== undefined)).toStrictEqual(
      once.map((checkout) => checkout !== undefined),
    );
  });

  it('should answer two listings of one copy that both drop a void record (P3)', async () => {
    const root = await storageRoot();
    const first = copyIn(root, 'first');
    await first.addCheckout!({ branch: 'feature', from: await first.readRef('main') });
    await cp(join(root, 'first'), join(root, 'second'), { recursive: true });
    const second = copyIn(root, 'second');

    const results = await Promise.allSettled([second.listCheckouts!(), second.listCheckouts!()]);
    expect(results.map((result) => result.status)).toStrictEqual(['fulfilled', 'fulfilled']);
  });

  it('should never empty another copy’s tree when an inherited record is removed (P4)', async () => {
    const root = await storageRoot();
    const first = copyIn(root, 'first');
    const created = await first.addCheckout!({ branch: 'feature', from: await first.readRef('main') });
    await cp(join(root, 'first'), join(root, 'second'), { recursive: true });

    await copyIn(root, 'second').removeCheckout!(created.id);

    await expect(new NodeFsProvider(join(root, created.tree!)).exists('main.ts')).resolves.toBe(true);
    await expect(featureOf(first)).resolves.toMatchObject({ tree: created.tree });
  });
});
