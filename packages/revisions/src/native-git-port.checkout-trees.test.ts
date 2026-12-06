/**
 * The native leg's linked checkouts belong to one working copy (project identity blueprint OQ6, I14): git's own
 * worktree registry records where a tree is and the tree's `.git` file names its repository, so two working copies of
 * one project sharing one checkouts directory hold separate trees, and a byte copy's inherited worktrees are dropped.
 * Each tree carries the browser leg's owner marker beside it, so a worktree whose owner is gone is repaired only by a
 * copy holding one of the record devices it names, and a copy that finds its tree taken from a vacant owner keeps its
 * record rather than drop it.
 */
import { execFileSync } from 'node:child_process';
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import type * as FileSystemPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import { createNativeGitRevisionPort } from '#native-git-port.js';
import type { RevisionPort } from '#revision-port.js';
import { gitToolchainOnPath, removalRetries } from '#test/native-git-harness.js';
import { recordedBy, testPerson } from '#test/identity.js';

/* Seams on the port's own file reads and writes: a write that fails, or reads held until two copies have made them. */
const fileHooks = vi.hoisted(
  (): {
    beforeRead?: ((path: string) => Promise<void>) | undefined;
    beforeWrite?: ((path: string) => Promise<void>) | undefined;
  } => ({}),
);
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FileSystemPromises>();
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      await fileHooks.beforeRead?.(typeof args[0] === 'string' ? args[0] : '');
      return actual.readFile(...args);
    },
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      await fileHooks.beforeWrite?.(typeof args[0] === 'string' ? args[0] : '');
      return actual.writeFile(...args);
    },
  };
});

const projectId = 'proj_NativeTreesAAAAAAAAA';
const sourceDevice = '00000000-0000-4000-8000-0000000000aa';
const rotatedDevice = '00000000-0000-4000-8000-0000000000bb';

const roots: string[] = [];
afterEach(async () => {
  fileHooks.beforeRead = undefined;
  fileHooks.beforeWrite = undefined;
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true, ...removalRetries })));
});

const copyIn = (root: string, directory: string, gitExecutable?: string): RevisionPort =>
  createNativeGitRevisionPort({
    repositoryPath: join(root, directory),
    checkouts: { projectId, directory: join(root, '.tau', 'checkouts', projectId) },
    ...(gitExecutable === undefined ? {} : { gitExecutable }),
  });

const featureOf = async (port: RevisionPort) => {
  const checkouts = await port.listCheckouts!();
  return checkouts.find((checkout) => checkout.branch === 'feature');
};

/* A copy's record devices, as the operation log keeps them. */
const writeDevices = async (repository: string, current: string, retired: readonly string[] = []): Promise<void> => {
  await writeFile(
    join(repository, '.git', 'ops-devices.json'),
    JSON.stringify({ version: 1, devices: { [testPerson.id]: current }, retired }),
  );
};

const markerOf = async (tree: string): Promise<unknown> => JSON.parse(await readFile(`${tree}.owner.json`, 'utf8'));

/* Whether stock Git can work in a tree: its `.git` file names a live administrative directory. */
const gitWorksIn = (tree: string): boolean => {
  try {
    execFileSync('git', ['-C', tree, 'status', '--porcelain'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
};

/* A repository at `first` with a revision on `main` and a linked checkout of `feature`; with `devices`, its record
 * devices are written first, so the tree's marker names them. */
const sourceWithFeature = async (root: string, options: Readonly<{ devices?: boolean }> = {}) => {
  await mkdir(join(root, 'first'));
  const first = copyIn(root, 'first');
  await first.init({ author: { name: 'Tau', email: 'tau@example.com' } });
  if (options.devices ?? true) {
    await writeDevices(join(root, 'first'), sourceDevice);
  }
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
  return { first, main, created };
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
    const area = await readdir(join(root, '.tau', 'checkouts', projectId));
    expect(area.filter((name) => !name.endsWith('.owner.json'))).toHaveLength(2);
  }, 60_000);

  it('should mark a new tree with its owner and the owner’s record devices, beside the tree (OQ6)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-marker-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);

    await expect(markerOf(created.root)).resolves.toStrictEqual({
      version: 1,
      owner: await realpath(join(root, 'first')),
      devices: [sourceDevice],
    });
    await expect(featureOf(copyIn(root, 'first'))).resolves.toMatchObject({ root: created.root });
  }, 60_000);

  it('should take back a renamed owner’s worktree and name the owner it was taken from (OQ6, B1)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-rename-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    const before = await realpath(join(root, 'first'));

    await rename(join(root, 'first'), join(root, 'renamed'));
    const renamed = copyIn(root, 'renamed');

    await expect(featureOf(renamed)).resolves.toMatchObject({ root: created.root, branch: 'feature' });
    expect(gitWorksIn(created.root)).toBe(true);
    await expect(markerOf(created.root)).resolves.toStrictEqual({
      version: 1,
      owner: await realpath(join(root, 'renamed')),
      devices: [sourceDevice],
      claimedFrom: before,
    });
    await expect(featureOf(renamed)).resolves.toMatchObject({ root: created.root });
    await expect(readdir(join(root, '.tau', 'checkouts', projectId))).resolves.toHaveLength(2);
  }, 60_000);

  it('should keep a renamed source’s record and administrative directory when a byte copy opened first took its tree (R2 M2)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-steal-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    const before = await realpath(join(root, 'first'));
    await cp(join(root, 'first'), join(root, 'second'), { recursive: true });
    await rename(join(root, 'first'), join(root, 'renamed'));
    const administrative = await readdir(join(root, 'renamed', '.git', 'worktrees'));

    /* An undetected byte copy shares its source's devices, so it may take the tree: the claim names the vacant owner. */
    await expect(featureOf(copyIn(root, 'second'))).resolves.toMatchObject({ root: created.root });
    await expect(markerOf(created.root)).resolves.toMatchObject({ claimedFrom: before });

    const renamed = copyIn(root, 'renamed');
    await expect(featureOf(renamed)).resolves.toBeUndefined();
    await expect(featureOf(renamed)).resolves.toBeUndefined();
    /* The steal took nothing from the source: its record is still there, and still holds its branch. */
    await expect(readdir(join(root, 'renamed', '.git', 'worktrees'))).resolves.toStrictEqual(administrative);
    await expect(
      readFile(join(root, 'renamed', '.git', 'worktrees', administrative[0]!, 'gitdir'), 'utf8'),
    ).resolves.toContain(created.root);
    await expect(renamed.addCheckout!({ branch: 'feature' })).rejects.toThrow();
    await expect(readdir(join(root, '.tau', 'checkouts', projectId))).resolves.toHaveLength(2);
  }, 60_000);

  it('should give a vacant worktree to exactly one of two copies that open at once (M2)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-race-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    await cp(join(root, 'first'), join(root, 'second'), { recursive: true });
    await rename(join(root, 'first'), join(root, 'renamed'));
    const copies = [copyIn(root, 'second'), copyIn(root, 'renamed')];

    const first = await Promise.all(copies.map(async (copy) => featureOf(copy)));
    expect(first.filter((checkout) => checkout !== undefined)).toHaveLength(1);
    const again = await Promise.all(copies.map(async (copy) => featureOf(copy)));
    expect(again.map((checkout) => checkout?.root)).toStrictEqual(first.map((checkout) => checkout?.root));
    expect(gitWorksIn(created.root)).toBe(true);
    for (const directory of ['second', 'renamed']) {
      // oxlint-disable-next-line no-await-in-loop -- two copies, in turn.
      await expect(readdir(join(root, directory, '.git', 'worktrees'))).resolves.toHaveLength(1);
    }
    await expect(readdir(join(root, '.tau', 'checkouts', projectId))).resolves.toHaveLength(2);
  }, 60_000);

  it('should drop a byte copy’s inherited worktree whose tree its source took from a vacant owner it never was', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-later-copy-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    await rename(join(root, 'first'), join(root, 'renamed'));
    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toMatchObject({ root: created.root });
    await cp(join(root, 'renamed'), join(root, 'copy'), { recursive: true });

    const copy = copyIn(root, 'copy');
    await expect(featureOf(copy)).resolves.toBeUndefined();
    await expect(readdir(join(root, 'copy', '.git', 'worktrees'))).resolves.toHaveLength(0);
    const own = await copy.addCheckout!({ branch: 'feature' });
    expect(own.root).not.toBe(created.root);
    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toMatchObject({ root: created.root });
  }, 60_000);

  it('should keep a byte copy’s inherited worktree when the tree’s marker cannot be read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-foreign-torn-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    await cp(join(root, 'first'), join(root, 'second'), { recursive: true });
    await writeFile(`${created.root}.owner.json`, '{ torn');

    await expect(featureOf(copyIn(root, 'second'))).resolves.toBeUndefined();
    await expect(readdir(join(root, 'second', '.git', 'worktrees'))).resolves.toHaveLength(1);
  }, 60_000);

  it('should keep the record of a copy whose tree was taken from its own current location', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-back-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    await cp(join(root, 'first'), join(root, 'second'), { recursive: true });
    await rename(join(root, 'first'), join(root, 'away'));
    await expect(featureOf(copyIn(root, 'second'))).resolves.toMatchObject({ root: created.root });
    /* Renamed back, with no owner recorded beside its record: only its location names the claim. */
    await rename(join(root, 'away'), join(root, 'first'));
    const [administrative] = await readdir(join(root, 'first', '.git', 'worktrees'));
    await rm(join(root, 'first', '.git', 'worktrees', administrative!, 'tau-owner'));

    await expect(featureOf(copyIn(root, 'first'))).resolves.toBeUndefined();
    await expect(readdir(join(root, 'first', '.git', 'worktrees'))).resolves.toStrictEqual([administrative]);
  }, 60_000);

  it('should keep a vacant worktree unlisted when its marker names an owner that is still there', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-live-owner-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    await cp(join(root, 'first'), join(root, 'other'), { recursive: true });
    const other = await realpath(join(root, 'other'));
    await writeFile(
      `${created.root}.owner.json`,
      JSON.stringify({ version: 1, owner: other, devices: [sourceDevice] }),
    );
    await rename(join(root, 'first'), join(root, 'renamed'));

    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toBeUndefined();
    await expect(markerOf(created.root)).resolves.toMatchObject({ owner: other });
    expect(gitWorksIn(created.root)).toBe(false);
  }, 60_000);

  it('should keep a renamed owner’s worktree unlisted and unrepaired when neither side has a record device (R2 m5)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-no-device-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root, { devices: false });
    const pointer = await readFile(join(created.root, '.git'), 'utf8');
    const marker = await readFile(`${created.root}.owner.json`, 'utf8');

    await rename(join(root, 'first'), join(root, 'renamed'));
    const renamed = copyIn(root, 'renamed');

    await expect(featureOf(renamed)).resolves.toBeUndefined();
    await expect(readdir(join(root, 'renamed', '.git', 'worktrees'))).resolves.toHaveLength(1);
    await expect(readFile(join(created.root, '.git'), 'utf8')).resolves.toBe(pointer);
    await expect(readFile(`${created.root}.owner.json`, 'utf8')).resolves.toBe(marker);
    /* The kept record still holds the branch: no second tree is made for it behind the person's back. */
    await expect(renamed.addCheckout!({ branch: 'feature' })).rejects.toThrow();
    await expect(readdir(join(root, '.tau', 'checkouts', projectId))).resolves.toHaveLength(2);
  }, 60_000);

  it('should keep a worktree unlisted when the renamed copy holds none of the devices its marker names (R2 m4)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-rotated-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    const pointer = await readFile(join(created.root, '.git'), 'utf8');
    /* Rotated (the marker still names the old device), then renamed before its next listing. */
    await writeDevices(join(root, 'first'), rotatedDevice, [sourceDevice]);
    await rename(join(root, 'first'), join(root, 'renamed'));

    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toBeUndefined();
    await expect(readFile(join(created.root, '.git'), 'utf8')).resolves.toBe(pointer);
    await expect(markerOf(created.root)).resolves.toMatchObject({ devices: [sourceDevice] });
    await expect(readdir(join(root, 'renamed', '.git', 'worktrees'))).resolves.toHaveLength(1);
  }, 60_000);

  it('should keep a renamed owner’s worktree unlisted when its marker cannot be read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-torn-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    const pointer = await readFile(join(created.root, '.git'), 'utf8');
    await writeFile(`${created.root}.owner.json`, '{ torn');
    await rename(join(root, 'first'), join(root, 'renamed'));

    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toBeUndefined();
    await expect(readFile(join(created.root, '.git'), 'utf8')).resolves.toBe(pointer);
    await expect(readFile(`${created.root}.owner.json`, 'utf8')).resolves.toBe('{ torn');
    await expect(readdir(join(root, 'renamed', '.git', 'worktrees'))).resolves.toHaveLength(1);
  }, 60_000);

  it('should keep a renamed owner’s worktree unlisted when it has no marker (written before markers)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-unmarked-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    const pointer = await readFile(join(created.root, '.git'), 'utf8');
    await rm(`${created.root}.owner.json`);
    await rename(join(root, 'first'), join(root, 'renamed'));

    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toBeUndefined();
    await expect(readFile(join(created.root, '.git'), 'utf8')).resolves.toBe(pointer);
    await expect(readdir(join(root, 'renamed', '.git', 'worktrees'))).resolves.toHaveLength(1);
  }, 60_000);

  it('should mark an own worktree written before markers at its next listing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-adopt-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    await rm(`${created.root}.owner.json`);

    await expect(featureOf(copyIn(root, 'first'))).resolves.toMatchObject({ root: created.root });
    await expect(markerOf(created.root)).resolves.toStrictEqual({
      version: 1,
      owner: await realpath(join(root, 'first')),
      devices: [sourceDevice],
    });
  }, 60_000);

  it.runIf(process.platform !== 'win32')(
    'should keep a renamed owner’s worktree unlisted when git cannot repair it',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-repair-fails-'));
      roots.push(root);
      const { created } = await sourceWithFeature(root);
      await rename(join(root, 'first'), join(root, 'renamed'));
      /* A git whose `worktree repair` fails and changes nothing; every other command is git's own. */
      const wrapper = join(root, 'git-without-repair');
      await writeFile(
        wrapper,
        '#!/bin/sh\nfor argument in "$@"; do [ "$argument" = repair ] && exit 1; done\nexec git "$@"\n',
      );
      await chmod(wrapper, 0o755);

      await expect(featureOf(copyIn(root, 'renamed', wrapper))).resolves.toBeUndefined();
      expect(gitWorksIn(created.root)).toBe(false);
      await expect(readdir(join(root, 'renamed', '.git', 'worktrees'))).resolves.toHaveLength(1);
      /* A later open with a git that can repair finishes the claim. */
      await expect(featureOf(copyIn(root, 'renamed'))).resolves.toMatchObject({ root: created.root });
    },
    60_000,
  );

  it('should remove a worktree’s marker with its tree', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-remove-'));
    roots.push(root);
    const { first, created } = await sourceWithFeature(root);

    await first.removeCheckout!(created.id);

    await expect(readdir(join(root, '.tau', 'checkouts', projectId))).resolves.toHaveLength(0);
  }, 60_000);

  it('should keep a vacant tree’s marker in place when writing the claim fails, and claim it at a later listing (R3 m1)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-claim-write-fails-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    const before = await realpath(join(root, 'first'));
    const marker = await readFile(`${created.root}.owner.json`, 'utf8');
    await rename(join(root, 'first'), join(root, 'renamed'));
    const renamed = copyIn(root, 'renamed');
    fileHooks.beforeWrite = async (path) => {
      if (path.startsWith(`${created.root}.owner.json`)) {
        fileHooks.beforeWrite = undefined;
        throw Object.assign(new Error('No space left on device.'), { code: 'ENOSPC' });
      }
    };

    await expect(featureOf(renamed)).resolves.toBeUndefined();
    await expect(readFile(`${created.root}.owner.json`, 'utf8')).resolves.toBe(marker);
    await expect(featureOf(renamed)).resolves.toMatchObject({ root: created.root });
    await expect(markerOf(created.root)).resolves.toMatchObject({ claimedFrom: before });
  }, 60_000);

  it('should restore a marker a take left behind and never finished, then claim the tree (R3 m1)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-taken-left-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    const before = await realpath(join(root, 'first'));
    /* A copy that took the marker and stopped before it wrote its claim, a while ago. */
    const left = `${created.root}.owner.json.0b6f3c1e.taken`;
    await rename(`${created.root}.owner.json`, left);
    const longAgo = new Date(Date.now() - 3_600_000);
    await utimes(left, longAgo, longAgo);
    await rename(join(root, 'first'), join(root, 'renamed'));

    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toMatchObject({ root: created.root });
    await expect(markerOf(created.root)).resolves.toMatchObject({
      owner: await realpath(join(root, 'renamed')),
      claimedFrom: before,
    });
    await expect(readdir(join(root, '.tau', 'checkouts', projectId))).resolves.toHaveLength(2);
  }, 60_000);

  it('should never write an own tree’s marker while another copy has it taken (R3 m2)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-mid-take-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    const before = await realpath(join(root, 'first'));
    await rename(join(root, 'first'), join(root, 'renamed'));
    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toMatchObject({ root: created.root });
    /* Another process has just renamed the marker aside to take it. */
    const aside = `${created.root}.owner.json.5d1a2b7c.taken`;
    await rename(`${created.root}.owner.json`, aside);
    const now = new Date();
    await utimes(aside, now, now);

    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toMatchObject({ root: created.root });
    await expect(readFile(`${created.root}.owner.json`, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(aside, 'utf8').then((text) => JSON.parse(text) as unknown)).resolves.toMatchObject({
      claimedFrom: before,
    });
  }, 60_000);

  it('should keep the vacant owner an own tree was claimed from when its marker is refreshed (R3 m2)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-refresh-claim-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    const before = await realpath(join(root, 'first'));
    await cp(join(root, 'first'), join(root, 'other'), { recursive: true });
    await rename(join(root, 'first'), join(root, 'renamed'));
    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toMatchObject({ root: created.root });
    const renamed = await realpath(join(root, 'renamed'));

    /* Rotated: the refresh names the new device and keeps the claim. */
    await writeDevices(join(root, 'renamed'), rotatedDevice, [sourceDevice]);
    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toMatchObject({ root: created.root });
    await expect(markerOf(created.root)).resolves.toStrictEqual({
      version: 1,
      owner: renamed,
      devices: [rotatedDevice],
      claimedFrom: before,
    });

    /* A marker naming another copy, on a tree git says is this copy's: the rewrite keeps the claim too. */
    await writeFile(
      `${created.root}.owner.json`,
      JSON.stringify({
        version: 1,
        owner: await realpath(join(root, 'other')),
        devices: [sourceDevice],
        claimedFrom: before,
      }),
    );
    await expect(featureOf(copyIn(root, 'renamed'))).resolves.toMatchObject({ root: created.root });
    await expect(markerOf(created.root)).resolves.toStrictEqual({
      version: 1,
      owner: renamed,
      devices: [rotatedDevice],
      claimedFrom: before,
    });
  }, 60_000);

  it('should let exactly one of two copies listing at once claim a vacant tree, and keep the other’s record (R3 m3)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-race-held-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    const before = await realpath(join(root, 'first'));
    await cp(join(root, 'first'), join(root, 'second'), { recursive: true });
    await rename(join(root, 'first'), join(root, 'renamed'));
    const copies = [copyIn(root, 'second'), copyIn(root, 'renamed')];
    /* Both copies read the vacant marker before either goes on: the take alone decides between them. */
    let reads = 0;
    let release: () => void = () => undefined;
    const bothRead = new Promise<void>((resolve) => {
      release = resolve;
      setTimeout(resolve, 5000);
    });
    fileHooks.beforeRead = async (path) => {
      if (path === `${created.root}.owner.json` && reads < 2) {
        reads += 1;
        if (reads === 2) {
          release();
        }
        await bothRead;
      }
    };

    const first = await Promise.all(copies.map(async (copy) => featureOf(copy)));
    fileHooks.beforeRead = undefined;
    expect(reads).toBe(2);
    expect(first.filter((checkout) => checkout !== undefined)).toHaveLength(1);
    await expect(markerOf(created.root)).resolves.toMatchObject({ claimedFrom: before });
    const again = await Promise.all(copies.map(async (copy) => featureOf(copy)));
    expect(again.map((checkout) => checkout?.root)).toStrictEqual(first.map((checkout) => checkout?.root));
    await expect(markerOf(created.root)).resolves.toMatchObject({ claimedFrom: before });
    for (const directory of ['second', 'renamed']) {
      // oxlint-disable-next-line no-await-in-loop -- two copies, in turn.
      await expect(readdir(join(root, directory, '.git', 'worktrees'))).resolves.toHaveLength(1);
    }
  }, 60_000);

  it('should keep a vacant tree unclaimed when its marker names an owner that is not a path on disk (R3 n2)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-relative-owner-'));
    roots.push(root);
    const { created } = await sourceWithFeature(root);
    const pointer = await readFile(join(created.root, '.git'), 'utf8');
    await rename(join(root, 'first'), join(root, 'renamed'));
    for (const owner of ['gone-away', '']) {
      const marker = JSON.stringify({ version: 1, owner, devices: [sourceDevice] });
      // oxlint-disable-next-line no-await-in-loop -- two markers, in turn.
      await writeFile(`${created.root}.owner.json`, marker);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await expect(featureOf(copyIn(root, 'renamed'))).resolves.toBeUndefined();
      // oxlint-disable-next-line no-await-in-loop -- as above
      await expect(readFile(join(created.root, '.git'), 'utf8')).resolves.toBe(pointer);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await expect(readFile(`${created.root}.owner.json`, 'utf8')).resolves.toBe(marker);
    }
  }, 60_000);

  it('should refuse a checkout of a branch an unavailable record holds as a checkout conflict (R3 m4)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tau-native-trees-held-branch-'));
    roots.push(root);
    await sourceWithFeature(root, { devices: false });
    await rename(join(root, 'first'), join(root, 'renamed'));
    const renamed = copyIn(root, 'renamed');

    await expect(featureOf(renamed)).resolves.toBeUndefined();
    await expect(renamed.addCheckout!({ branch: 'feature' })).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });
  }, 60_000);
});
