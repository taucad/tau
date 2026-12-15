/**
 * STO-25 E1b-4: a tree write verifies what it wrote and removed path by path, never by capturing the checkout, and a
 * failed write still fails and rolls back by that read-back (Tau Brain
 * `research/artifacts/filesystem-capability-redesign/runs/e1b/plan.md`, E1b-4). STO-25 D2 (operator ruling R-1)
 * removed the entry ids a write's changesets carried and the trust table's confirm and void; these cases keep the
 * read-back, `landed` and the rollback.
 */
import fs, { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import {
  applyChangesetToProvider,
  ChangeEventBus,
  changesetReceipt,
  maximumChangesetEntries,
  MountTable,
  ProviderRegistry,
  ResourceQueue,
  WorkspaceFileService,
} from '@taucad/filesystem';
import { createMemoryProvider, MemoryProvider } from '@taucad/filesystem/backend';
import type { Changeset, ChangesetReceipt } from '@taucad/filesystem';
import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { captureRevisionTree, ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import { createApplyTreeEffects } from '#apply-tree.js';
import type { DeferredRevisionTree } from '#apply-tree.js';
import { revisionTreeId } from '#git-tree-id.js';
import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import { declaredPlaceholders } from '#large-object-fill.js';
import { lfsPointerFor } from '#lfs.js';
import { createRevisionActors } from '#revision-effects.js';
import type { RevisionFileSystem } from '#revision-effects.js';
import type { Checkout } from '#revision-port.js';
import { blobOid } from '#tree-id-memo.js';
import { testIdentity } from '#test/identity.js';
import { generatedGitattributesContent, generatedGitattributesPath, tauRevisionPolicy } from '#workspace-config.js';
import { exampleCheckoutId, exampleProjectId } from '#test/example-ids.js';
import { revisionBranchName } from '#revision-authority.js';

const roots: string[] = [];
const settles: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(settles.splice(0).map(async (settle) => settle()));
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

const liveCheckout: Checkout = {
  id: exampleCheckoutId('live'),
  projectId: exampleProjectId('project-1'),
  root: '',
  kind: 'live',
  branch: revisionBranchName('main'),
  baseRevisionId: undefined,
};

const encode = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

/** A Node tree holding `files`, with a large-object store when `store` is given. */
const treeOf = async (
  files: Readonly<Record<string, string>>,
  store?: Readonly<{ oid: string; bytes: Uint8Array<ArrayBuffer> }>,
): Promise<NodeFsProvider> => {
  const root = await mkdtemp(join(tmpdir(), 'tau-apply-read-back-'));
  roots.push(root);
  let options = {};
  if (store !== undefined) {
    const directory = join(root, 'store', store.oid.slice(0, 2), store.oid.slice(2, 4));
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(join(directory, store.oid), store.bytes);
    options = { largeObjectStore: join(root, 'store') };
  }
  await fs.mkdir(join(root, 'project'));
  const tree = new NodeFsProvider(join(root, 'project'), options);
  await Promise.all(Object.entries(files).map(async ([path, content]) => tree.writeFile(path, content)));
  return tree;
};

/*
 * A checkout's tree: on disk, or in memory for a case whose subject is how many changesets a write takes and what its
 * rollback undoes, not the disk (a write of more files than a changeset holds, then its rollback's capture and removal
 * of each, costs seconds of file I/O on a Windows runner).
 */
type Tree = NodeFsProvider | MemoryProvider;

type Hooks<T extends Tree = NodeFsProvider> = Readonly<{
  /** A checkout other programs write too (a folder on disk). */
  outsideWriters?: boolean;
  /** Runs after each changeset lands, before the next. */
  afterChangeset?: (changeset: Changeset, tree: T) => Promise<void>;
  /** Applies a changeset in place of the provider, as a provider that misreports would. */
  applying?: (changeset: Changeset, tree: T) => Promise<ChangesetReceipt>;
}>;

/**
 * A checkout surface over `tree` that only Tau writes, unless `outsideWriters` says otherwise: every changeset goes
 * through its `apply`, which keeps each one as sent, in this realm.
 */
const surfaceOver = <T extends Tree>(
  tree: T,
  hooks: Hooks<T> = {},
): Readonly<{ checkout: RevisionFileSystem; changesets: Changeset[] }> => {
  const changesets: Changeset[] = [];
  const checkout = new Proxy(tree, {
    get: (target, property) => {
      if (property === 'capabilities') {
        return { ...target.capabilities, externallyEdited: hooks.outsideWriters === true };
      }
      if (property === 'apply') {
        return async (changeset: Changeset): Promise<ChangesetReceipt> => {
          changesets.push(changeset);
          const receipt = await (hooks.applying?.(changeset, target) ?? applyChangesetToProvider(target, changeset));
          await hooks.afterChangeset?.(changeset, target);
          return receipt;
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value;
    },
  }) as unknown as RevisionFileSystem;
  return { checkout, changesets };
};

const materializer = (
  checkout: RevisionFileSystem,
  extra: Readonly<{
    capture?: () => void;
    landed?: () => void;
    released?: () => void;
  }> = {},
) => {
  let temporary = 0;
  return createApplyTreeEffects({
    useFileSystem: async (_place, operation) => operation(checkout),
    onApplyingTree: extra.released === undefined ? undefined : () => extra.released,
    capture: async (_place, modeBasis) => {
      extra.capture?.();
      return captureRevisionTree(checkout, {
        exclude: (path) => !tauRevisionPolicy.policy.classify(path).versioned,
        ...(modeBasis === undefined ? {} : { inheritedMode: (path: string) => modeBasis.mode(path) }),
      });
    },
    policy: tauRevisionPolicy.policy,
    withCheckoutFence: async (_checkoutId, operation) => operation(),
    checkoutTreeId: async (_checkoutId, tree) => revisionTreeId(tree, 'sha1'),
    temporarySibling: (path, role) => {
      temporary += 1;
      const separator = path.lastIndexOf('/');
      const directory = separator === -1 ? '' : path.slice(0, separator + 1);
      const name = path.slice(separator + 1);
      return `${directory}.${name}.tau-${role}.00000000-0000-4000-8000-${String(temporary).padStart(12, '0')}.tmp`;
    },
    unlinkIfPresent: async (live, path) => {
      await live.unlink(path).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }
      });
    },
    ...(extra.landed === undefined ? {} : { landed: extra.landed }),
  }).materializeTree;
};

const run = async <Output>(actor: unknown, input: unknown): Promise<Output> =>
  new Promise<Output>((resolve, reject) => {
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the actor logic is the machine's own; this drives it directly.
    const running = createActor(actor as Parameters<typeof createActor>[0], { input });
    running.subscribe({
      next: (snapshot) => {
        if (snapshot.status === 'done') {
          // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the output type is the caller's contract.
          resolve(snapshot.output as Output);
        }
      },
      error: (error) => {
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    });
    running.start();
  });

/**
 * A project saved twice through the real effects (`main.ts` "one", then "two"), and the restore of the first save
 * planned: what `applyPlan` writes is a tree the store holds whole, through `createApplyTreeEffects` as the host wires it.
 */
const plannedRestore = async (hooks: Hooks, other = 'other.ts') => {
  const tree = await treeOf({ 'main.ts': 'one\n', [other]: 'other\n' });
  const port = createIsomorphicGitRevisionPort({
    filesystem: tree,
    checkouts: { projectId: exampleProjectId('project-1'), root: async () => tree },
  });
  await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  const surface = surfaceOver(tree, hooks);
  const actors = createRevisionActors({
    identity: testIdentity,
    port,
    projectId: exampleProjectId('project-1'),
    filesystem: async () => surface.checkout,
  });
  settles.push(actors.settled);
  const save = async (parents: readonly string[]): Promise<string> => {
    const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: 'live',
      trigger: 'save',
    });
    const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: 'live',
      cutId: cut.cutId,
      treeId: cut.treeId,
      parents,
      trigger: 'save',
      leaseIds: [],
    });
    await port.updateRef({
      name: 'main',
      expectedHead: parents[0] === undefined ? undefined : revisionId(parents[0]),
      head: revisionId(written.revisionId),
    });
    return written.revisionId;
  };
  const first = await save([]);
  await tree.writeFile('main.ts', 'two\n');
  await save([first]);
  const plan = await run<{ planId: string }>(actors.restore.computePlan, { checkoutId: 'live', target: first });
  return {
    tree,
    changesets: surface.changesets,
    restore: async () => run(actors.restore.applyPlan, { checkoutId: 'live', planId: plan.planId }),
  };
};

/*
 * Two names this host's disk holds as two files that the host's capture refuses together (they differ only by letter
 * case, or only by Unicode form): letter case on a case-sensitive disk (Linux), the NFC and NFD spellings of one name
 * on a case-insensitive disk that keeps both (NTFS). `undefined` where neither holds (APFS folds both).
 */
const collidingNames = async (): Promise<readonly [string, string] | undefined> => {
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ['other.ts', 'Other.ts'],
    ['caf\u00E9.ts', 'cafe\u0301.ts'],
  ];
  const probe = await mkdtemp(join(tmpdir(), 'tau-apply-collision-probe-'));
  roots.push(probe);
  for (const [index, [first, second]] of pairs.entries()) {
    const directory = join(probe, String(index));
    // oxlint-disable-next-line no-await-in-loop -- one probe directory per pair, in order.
    await fs.mkdir(directory);
    // oxlint-disable-next-line no-await-in-loop -- each probe is two writes and a listing.
    await fs.writeFile(join(directory, first), 'first');
    // oxlint-disable-next-line no-await-in-loop -- each probe is two writes and a listing.
    await fs.writeFile(join(directory, second), 'second');
    // oxlint-disable-next-line no-await-in-loop -- each probe is two writes and a listing.
    const listed = await fs.readdir(directory);
    if (listed.length === 2) {
      return [first, second];
    }
  }
  return undefined;
};

/** Whether this host's temporary disk folds letter case (Windows, macOS), probed with two spellings of one name. */
const diskFoldsCase = async (): Promise<boolean> => {
  const probe = await mkdtemp(join(tmpdir(), 'tau-apply-case-probe-'));
  roots.push(probe);
  await fs.writeFile(join(probe, 'probe'), 'lower');
  await fs.writeFile(join(probe, 'PROBE'), 'upper');
  const names = await fs.readdir(probe);
  return names.length === 1;
};

describe('an edit to another path during a tree write', () => {
  /*
   * The host's capture refuses a checkout holding two paths that differ only by letter case or Unicode form
   * (ENGINE_FAILED). Before E1b-4 the write captured the whole checkout to verify itself, so such an edit anywhere
   * failed the write, and its rollback, which captures too, left the checkout torn.
   */
  it('should complete a restore when another origin creates an unrelated path mid-write', async () => {
    const names = await collidingNames();
    /* A disk that folds both names holds one file: the edit lands on it, and is no collision at all. */
    const [other, edited] = names ?? ['other.ts', 'Other.ts'];
    let armed = false;
    const planned = await plannedRestore(
      {
        outsideWriters: true,
        afterChangeset: async (_changeset, target) => {
          if (armed) {
            armed = false;
            await target.writeFile(edited, 'an unrelated edit\n');
          }
        },
      },
      other,
    );
    armed = true;

    await planned.restore();

    await expect(planned.tree.readFile('main.ts', 'utf8')).resolves.toBe('one\n');
    await expect(planned.tree.readFile(edited, 'utf8')).resolves.toBe('an unrelated edit\n');
    await expect(planned.tree.readFile(other, 'utf8')).resolves.toBe(
      names === undefined ? 'an unrelated edit\n' : 'other\n',
    );
  }, 15_000);

  it('should verify by the paths it wrote and removed, without capturing the checkout', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n', 'gone.ts': 'gone\n', 'kept.ts': 'kept\n' });
    const capture = vi.fn();
    const { checkout } = surfaceOver(tree, {
      afterChangeset: async (_changeset, target) => target.writeFile('kept.ts', 'edited meanwhile\n'),
    });
    const before = new ImmutableRevisionTree([
      ['gone.ts', 'gone\n'],
      ['kept.ts', 'kept\n'],
      ['main.ts', 'old\n'],
    ]);

    const result = await materializer(checkout, { capture })(
      liveCheckout,
      new ImmutableRevisionTree([
        ['kept.ts', 'kept\n'],
        ['main.ts', 'new\n'],
      ]),
      { before },
    );

    expect(result.paths).toEqual(['gone.ts', 'main.ts']);
    expect(capture).not.toHaveBeenCalled();
    await expect(tree.readFile('kept.ts', 'utf8')).resolves.toBe('edited meanwhile\n');
  });
});

describe('what a tree write still catches without a capture', () => {
  const before = new ImmutableRevisionTree([
    ['gone.ts', 'gone\n'],
    ['main.ts', 'old\n'],
  ]);
  const target = new ImmutableRevisionTree([['main.ts', 'new\n']]);

  it('should fail a write whose removed path is still present', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n', 'gone.ts': 'gone\n' });
    /* A provider that reports a delete applied and leaves the file. */
    const { checkout } = surfaceOver(tree, {
      applying: async (changeset, provider) => {
        const kept = changeset.entries.filter((entry) => entry.op !== 'delete');
        const receipt = await applyChangesetToProvider(provider, { ...changeset, entries: kept });
        const told: ChangesetReceipt = {
          ...receipt,
          entries: changeset.entries.map((_, index) => ({ index, outcome: 'applied', kind: 'file' })),
        };
        return told;
      },
    });

    await expect(materializer(checkout)(liveCheckout, target, { before })).rejects.toMatchObject({
      code: 'ENGINE_FAILED',
      message: expect.stringContaining('gone.ts') as string,
    });
  });

  it('should fail a write whose removed path another origin made a file again', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n', 'gone.ts': 'gone\n' });
    const { checkout } = surfaceOver(tree, {
      afterChangeset: async (changeset, provider) => {
        if (changeset.entries.some((entry) => entry.op === 'delete')) {
          await provider.writeFile('gone.ts', 'back again\n');
        }
      },
    });

    await expect(materializer(checkout)(liveCheckout, target, { before })).rejects.toMatchObject({
      code: 'ENGINE_FAILED',
      message: expect.stringContaining('gone.ts') as string,
    });
    /* The file another origin made is kept: the rollback undoes only what the write wrote. */
    await expect(tree.readFile('gone.ts', 'utf8')).resolves.toBe('back again\n');
  });

  it('should fail a write whose written path holds other bytes', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n', 'gone.ts': 'gone\n' });
    const { checkout } = surfaceOver(tree, {
      afterChangeset: async (changeset, provider) => {
        if (changeset.entries.some((entry) => entry.op === 'write' && entry.path === 'main.ts')) {
          await provider.writeFile('main.ts', 'someone else\n');
        }
      },
    });

    await expect(materializer(checkout)(liveCheckout, target, { before })).rejects.toMatchObject({
      code: 'ENGINE_FAILED',
      message: expect.stringContaining('main.ts') as string,
    });
  });

  it('should keep a directory the target makes at a path whose file it removed', async () => {
    const tree = await treeOf({ part: 'a file\n' });
    const { checkout } = surfaceOver(tree);

    const result = await materializer(checkout)(
      liveCheckout,
      new ImmutableRevisionTree([['part/body.ts', 'now a folder\n']]),
      { before: new ImmutableRevisionTree([['part', 'a file\n']]) },
    );

    expect(result.paths).toEqual(['part', 'part/body.ts']);
    await expect(tree.readFile('part/body.ts', 'utf8')).resolves.toBe('now a folder\n');
  });
});

/*
 * A case-insensitive disk (APFS, a picked folder on macOS or Windows): a lookup by any letter case finds the file. Only
 * the reads the read-back makes are folded; the test's own writes never collide. (E1b-4 review.)
 */
const foldingCase = (checkout: RevisionFileSystem, tree: NodeFsProvider): RevisionFileSystem => {
  const fold = async (path: string): Promise<string> => {
    let resolved = '';
    for (const segment of path.split('/')) {
      const parent = resolved;
      // oxlint-disable-next-line no-await-in-loop -- each segment is looked up in its parent's listing.
      const names = await tree.readdir(parent).catch((): string[] => []);
      const match =
        names.find((name) => name === segment) ?? names.find((name) => name.toLowerCase() === segment.toLowerCase());
      resolved = parent === '' ? (match ?? segment) : `${parent}/${match ?? segment}`;
    }
    return resolved;
  };
  return new Proxy(checkout, {
    get: (target, property) => {
      if (property === 'stat' || property === 'readFile' || property === 'getFileMode') {
        const original: unknown = Reflect.get(target, property, target);
        /* Only a method the checkout has is folded: a disk that keeps no modes (Windows) has no `getFileMode`. */
        if (typeof original !== 'function') {
          return original;
        }
        return async (path: string, ...rest: unknown[]) =>
          (original as (...values: unknown[]) => Promise<unknown>)(await fold(path), ...rest);
      }
      return Reflect.get(target, property, target) as unknown;
    },
  });
};

describe('a case-only rename on a case-insensitive checkout', () => {
  it('should apply it, telling the removed spelling from the written one by its parent’s listing', async () => {
    const tree = await treeOf({ 'readme.md': 'docs\n', 'main.ts': 'main\n' });
    const { checkout } = surfaceOver(tree, { outsideWriters: true });

    const result = await materializer(foldingCase(checkout, tree))(
      liveCheckout,
      new ImmutableRevisionTree([
        ['README.md', 'docs\n'],
        ['main.ts', 'main\n'],
      ]),
      {
        before: new ImmutableRevisionTree([
          ['main.ts', 'main\n'],
          ['readme.md', 'docs\n'],
        ]),
      },
    );

    expect(result.paths).toEqual(['README.md', 'readme.md']);
    const names = await tree.readdir('');
    expect(names.toSorted()).toEqual(['README.md', 'main.ts']);
  });

  /*
   * The provider reports the delete of `readme.md` applied and leaves it, then writes `README.md`. On a case-sensitive
   * disk (Linux) both spellings stand, read through a folding view, and only the exact listing tells them apart:
   * `README.md` is listed and verifies, `readme.md` still stands. On a disk that folds case (Windows, macOS) the write
   * lands on the stored `readme.md`, so `README.md` is listed under no name of its own and fails too.
   */
  it('should still fail a write against a provider that misreports a delete and a create', async () => {
    const tree = await treeOf({ 'readme.md': 'docs\n', 'main.ts': 'main\n' });
    /* The delete of `readme.md` is reported applied and leaves the file. */
    const { checkout } = surfaceOver(tree, {
      applying: async (changeset, provider) => {
        const kept = changeset.entries.filter((entry) => entry.op !== 'delete');
        const receipt = await applyChangesetToProvider(provider, { ...changeset, entries: kept });
        const told: ChangesetReceipt = {
          ...receipt,
          entries: changeset.entries.map((_, index) => ({ index, outcome: 'applied', kind: 'file' })),
        };
        return told;
      },
    });

    await expect(
      materializer(foldingCase(checkout, tree))(
        liveCheckout,
        new ImmutableRevisionTree([
          ['README.md', 'docs\n'],
          ['main.ts', 'main\n'],
        ]),
        {
          before: new ImmutableRevisionTree([
            ['main.ts', 'main\n'],
            ['readme.md', 'docs\n'],
          ]),
        },
      ),
    ).rejects.toThrow(
      `did not keep the paths this change wrote: ${(await diskFoldsCase()) ? 'README.md, readme.md' : 'readme.md'}`,
    );
  });
});

/**
 * A disk that folds case, faithfully: a case-sensitive memory store behind a view through which every operation folds.
 * A lookup (`stat`, `readFile`, `getFileMode`, `exists`, `unlink`, `rename`) answers from the stored spelling; a write
 * through another spelling keeps the stored name, so a `create` finds the path taken (`EEXIST`) when any spelling is
 * stored; `readdir` lists the stored names. Changesets apply through the view's own primitives, as on a bare provider.
 * The memory store keeps no modes, so the view has no `getFileMode`, as a disk that keeps none (Windows).
 * `lyingDelete` names a path whose removal reports applied and leaves the file; `storedAs` lands a write under another
 * spelling while reporting it applied.
 */
const foldingDisk = async (
  files: Readonly<Record<string, string>>,
  faults: Readonly<{ lyingDelete?: string; storedAs?: Readonly<Record<string, string>> }> = {},
) => {
  const store = new MemoryProvider();
  for (const [path, content] of Object.entries(files)) {
    // oxlint-disable-next-line no-await-in-loop -- fixture files, written in order.
    await store.writeFile(path, content);
  }
  const stored = async (path: string): Promise<string> => {
    let resolved = '';
    for (const segment of path.split('/')) {
      // oxlint-disable-next-line no-await-in-loop -- each segment is looked up in its parent's listing.
      const names = await store.readdir(resolved).catch((): string[] => []);
      const match =
        names.find((name) => name === segment) ?? names.find((name) => name.toLowerCase() === segment.toLowerCase());
      const name = match ?? segment;
      resolved = resolved === '' ? name : `${resolved}/${name}`;
    }
    return resolved;
  };
  const folded = {
    capabilities: { ...store.capabilities, externallyEdited: false },
    stat: async (path: string) => store.stat(await stored(path)),
    exists: async (path: string) => store.exists(await stored(path)),
    readFile: async (path: string, ...rest: unknown[]) =>
      (store.readFile as (...values: unknown[]) => Promise<unknown>)(await stored(path), ...rest),
    unlink: async (path: string) => {
      if (path !== faults.lyingDelete) {
        await store.unlink(await stored(path));
      }
    },
    rename: async (from: string, to: string) => store.rename(await stored(from), await stored(to)),
    writeFile: async (path: string, data: Uint8Array<ArrayBuffer> | string) =>
      store.writeFile(await stored(faults.storedAs?.[path] ?? path), data),
    applyBatch: undefined,
    apply: undefined,
  };
  const view = new Proxy(store, {
    get: (target, property) => {
      if (Object.hasOwn(folded, property)) {
        return folded[property as keyof typeof folded];
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value;
    },
  }) as unknown as RevisionFileSystem;
  return { store, view };
};

describe('a tree write on a disk that folds case', () => {
  const before = new ImmutableRevisionTree([
    ['main.ts', 'main\n'],
    ['readme.md', 'docs\n'],
  ]);
  const target = new ImmutableRevisionTree([
    ['README.md', 'docs\n'],
    ['main.ts', 'main\n'],
  ]);

  it('should apply a case-only rename, its create landing once the removal has', async () => {
    const { store, view } = await foldingDisk({ 'readme.md': 'docs\n', 'main.ts': 'main\n' });

    const result = await materializer(view)(liveCheckout, target, { before });

    expect(result.paths).toEqual(['README.md', 'readme.md']);
    const names = await store.readdir('');
    expect(names.toSorted()).toEqual(['README.md', 'main.ts']);
  });

  it('should stop with a checkout conflict when the removal did not land and the create is refused', async () => {
    const { store, view } = await foldingDisk(
      { 'readme.md': 'docs\n', 'main.ts': 'main\n' },
      { lyingDelete: 'readme.md' },
    );

    /* The create's refusal is real: `README.md` folds onto the `readme.md` still there, with the same bytes. */
    await expect(materializer(view)(liveCheckout, target, { before })).rejects.toMatchObject({
      code: 'CHECKOUT_CONFLICT',
      message: expect.stringContaining('README.md') as string,
    });

    const names = await store.readdir('');
    expect(names.toSorted()).toEqual(['main.ts', 'readme.md']);
    await expect(store.readFile('readme.md', 'utf8')).resolves.toBe('docs\n');
  });

  it('should fail a write whose created spelling verifies only through another spelling with its bytes', async () => {
    /* The provider reports the create of `README.md` applied and stores it as `Readme.md`. */
    const { view } = await foldingDisk(
      { 'readme.md': 'docs\n', 'main.ts': 'main\n' },
      { storedAs: { 'README.md': 'Readme.md' } },
    );

    await expect(materializer(view)(liveCheckout, target, { before })).rejects.toThrow(
      'did not keep the paths this change wrote: README.md',
    );
  });
});

describe('a write that fails before or at its read-back', () => {
  it('should fail a write whose provider reports a path applied and lands other bytes', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n' });
    /* A provider that reports a write applied and lands other bytes: the case the read-back exists to catch. */
    const { checkout } = surfaceOver(tree, {
      applying: async (changeset, provider) => {
        const tampered = changeset.entries.map((entry) =>
          entry.op === 'write' && entry.path === 'main.ts' && entry.data instanceof Uint8Array
            ? { ...entry, data: encode('tampered\n') }
            : entry,
        );
        return applyChangesetToProvider(provider, { ...changeset, entries: tampered });
      },
    });

    await expect(
      materializer(checkout)(liveCheckout, new ImmutableRevisionTree([['main.ts', 'new\n']]), {
        before: new ImmutableRevisionTree([['main.ts', 'old\n']]),
      }),
    ).rejects.toMatchObject({ code: 'ENGINE_FAILED' });
  });

  it('should stop at a refused create in a later changeset, leaving what the provider misreported failed', async () => {
    const tree = await treeOf({ 'tau.json': '{"a":1}\n', 'main.ts': 'old\n' });
    const { checkout } = surfaceOver(tree, {
      /* The provider reports tau.json applied and lands other bytes (the misreport the read-back exists for). */
      applying: async (changeset, provider) => {
        const tampered = changeset.entries.map((entry) =>
          entry.op === 'write' && entry.path === 'tau.json' && entry.data instanceof Uint8Array
            ? { ...entry, data: encode('{"tampered":true}\n') }
            : entry,
        );
        return applyChangesetToProvider(provider, { ...changeset, entries: tampered });
      },
    });
    /* Another origin created new.ts after the capture: the create's changeset is refused (P5). */
    await tree.writeFile('new.ts', 'someone else\n');

    await expect(
      materializer(checkout)(
        liveCheckout,
        new ImmutableRevisionTree([
          ['main.ts', 'old\n'],
          ['new.ts', 'new\n'],
          ['tau.json', '{"a":2}\n'],
        ]),
        {
          before: new ImmutableRevisionTree([
            ['main.ts', 'old\n'],
            ['tau.json', '{"a":1}\n'],
          ]),
        },
      ),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });
    expect(await tree.readFile('tau.json', 'utf8')).toBe('{"tampered":true}\n');
    await expect(tree.readFile('new.ts', 'utf8')).resolves.toBe('someone else\n');
  });

  it('should fail a deferred file whose bytes are not the blob its tree lists', async () => {
    const tree = await treeOf({});
    const { checkout } = surfaceOver(tree);
    const model = encode('solid model\n'.repeat(64));
    /* The store lists one id and serves bytes of another. */
    const listed = blobOid(encode('another model\n'.repeat(52)), 'sha256');
    const deferred: DeferredRevisionTree = {
      held: new ImmutableRevisionTree([['main.ts', 'new\n']]),
      deferred: new Map([['model.step', { mode: '100644', size: model.byteLength, oid: listed }]]),
      read: async (paths) => new Map(paths.map((path) => [path, model])),
    };

    await expect(
      materializer(checkout)(liveCheckout, async () => deferred, {
        before: new ImmutableRevisionTree([]),
      }),
    ).rejects.toMatchObject({ code: 'ENGINE_FAILED' });
  });

  it('should roll back a deferred write’s first changeset when a later one’s read fails', async () => {
    const tree = new MemoryProvider();
    /* One more deferred file than a changeset holds: two changesets, and the second one's read fails. */
    const files = Array.from({ length: maximumChangesetEntries + 1 }, (_, index) => {
      const content = encode(`solid part ${String(index)}\n`.repeat(40));
      return [`parts/${String(index).padStart(4, '0')}.step`, content] as const;
    });
    const last = files.at(-1)![0];
    const { checkout, changesets } = surfaceOver(tree);
    const deferred: DeferredRevisionTree = {
      held: new ImmutableRevisionTree([['main.ts', 'new\n']]),
      deferred: new Map(
        files.map(([path, content]) => [
          path,
          { mode: '100644', size: content.byteLength, oid: blobOid(content, 'sha256') },
        ]),
      ),
      read: async (paths) => {
        if (paths.includes(last)) {
          throw new Error('the store could not read that pack');
        }
        return new Map(files.filter(([path]) => paths.includes(path)));
      },
    };

    await expect(
      materializer(checkout)(liveCheckout, async () => deferred, {
        before: new ImmutableRevisionTree([]),
      }),
    ).rejects.toThrow('the store could not read that pack');

    /* The first changeset landed `main.ts` and parts; the rollback took every one back. */
    expect(changesets.length).toBeGreaterThan(1);
    await expect(tree.exists('main.ts')).resolves.toBe(false);
    await expect(tree.exists(files[0]![0])).resolves.toBe(false);
    await expect(tree.exists(last)).resolves.toBe(false);
  });
});

describe('the placeholders a tree write declares once it lands', () => {
  it('should stop a path the target no longer tracks from staying pending', async () => {
    const part = encode('solid part\n'.repeat(512));
    const { bytes: pointerBytes } = lfsPointerFor(part);
    const attributes = '*.step filter=lfs diff=lfs merge=lfs -text\n';
    const mountTable = new MountTable();
    mountTable.mount('/', new MemoryProvider(), {
      class: 'authored',
      backend: 'memory',
      storageRootKey: 'memory:e1b4',
    });
    const service = new WorkspaceFileService({
      providerRegistry: new ProviderRegistry(),
      mountTable,
      resourceQueue: new ResourceQueue(),
      eventBus: new ChangeEventBus(),
    });
    settles.push(async () => service.close());
    const rooted = service.createRootedFileSystem('/', undefined, { placeholders: 'raw' });
    await rooted.writeFile('.gitattributes', attributes);
    await rooted.writeFile('part.step', pointerBytes);
    await rooted.writeFile('main.ts', 'one\n');
    const before = new ImmutableRevisionTree([
      ['.gitattributes', attributes],
      ['main.ts', 'one\n'],
      ['part.step', pointerBytes],
    ]);
    await rooted.declarePending!(declaredPlaceholders(before));
    await expect(rooted.pendingPaths!(['part.step'])).resolves.toEqual(['part.step']);

    /* The target stops tracking `*.step`: the pointer is an ordinary file now, and nothing writes it. */
    await materializer(rooted)(
      liveCheckout,
      new ImmutableRevisionTree([
        ['.gitattributes', '# no large objects\n'],
        ['main.ts', 'two\n'],
        ['part.step', pointerBytes],
      ]),
      { before },
    );

    await expect(rooted.pendingPaths!(['part.step'])).resolves.toEqual([]);
  });
});

describe('how a tree write reads back what it wrote', () => {
  it('should keep at most a capture’s 16 reads in flight', async () => {
    const tree = await treeOf({});
    const { checkout } = surfaceOver(tree);
    let inFlight = 0;
    let most = 0;
    const counted = new Proxy(checkout, {
      get: (target, property) => {
        if (property === 'readFile') {
          const read = Reflect.get(target, property, target) as (...values: unknown[]) => Promise<unknown>;
          return async (...values: unknown[]) => {
            inFlight += 1;
            most = Math.max(most, inFlight);
            try {
              return await read(...values);
            } finally {
              inFlight -= 1;
            }
          };
        }
        return Reflect.get(target, property, target) as unknown;
      },
    });
    const target = new ImmutableRevisionTree(
      Array.from({ length: 64 }, (_, index) => [`src/file-${String(index).padStart(2, '0')}.ts`, `${String(index)}\n`]),
    );

    await materializer(counted)(liveCheckout, target, { before: new ImmutableRevisionTree([]) });

    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(16);
  });
});

/**
 * A project over a memory provider whose actors take a complete feed, as a disk host's do; `view` wraps the provider
 * the actors write through.
 */
const observedProject = async (
  initial: Readonly<Record<string, string>>,
  view: (filesystem: Awaited<ReturnType<typeof createMemoryProvider>>) => RevisionFileSystem = (filesystem) =>
    Object.create(filesystem) as RevisionFileSystem,
) => {
  const filesystem = await createMemoryProvider();
  for (const [path, content] of Object.entries(initial)) {
    // oxlint-disable-next-line no-await-in-loop -- fixture files, written in order.
    await filesystem.writeFile(path, content);
  }
  const port = createIsomorphicGitRevisionPort({ filesystem });
  await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  await filesystem.writeFile(generatedGitattributesPath, generatedGitattributesContent(undefined));
  const viewed = view(filesystem);
  const actors = createRevisionActors({
    identity: testIdentity,
    port,
    projectId: exampleProjectId('project-1'),
    filesystem: async () => viewed,
    completeChanges: true,
  });
  settles.push(actors.settled);
  const cut = async (changedPaths?: readonly string[]): Promise<Readonly<{ treeId: string; cutId: string }>> =>
    run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
      checkoutId: 'live',
      trigger: 'save',
      ...(changedPaths === undefined ? {} : { changedPaths }),
    });
  const save = async (
    parents: readonly string[],
    changedPaths?: readonly string[],
  ): Promise<Readonly<{ treeId: string; revisionId: string }>> => {
    const taken = await cut(changedPaths);
    const written = await run<{ revisionId: string }>(actors.checkout.writeRevision, {
      checkoutId: 'live',
      cutId: taken.cutId,
      treeId: taken.treeId,
      parents,
      trigger: 'save',
      leaseIds: [],
    });
    await port.updateRef({
      name: 'main',
      expectedHead: parents[0] === undefined ? undefined : revisionId(parents[0]),
      head: revisionId(written.revisionId),
    });
    return { treeId: taken.treeId, revisionId: written.revisionId };
  };
  const restore = async (target: string): Promise<void> => {
    const plan = await run<{ planId: string }>(actors.restore.computePlan, { checkoutId: 'live', target });
    await run(actors.restore.applyPlan, { checkoutId: 'live', planId: plan.planId });
  };
  return { filesystem, actors, cut, save, restore };
};

describe('the observation a cut starts from after a tree write', () => {
  /*
   * A disk host's feed names only the edits it saw, and it ignores its own writes inside a tree write's bracket. The
   * capture that closed every write used to refresh the host's newest observation of the files; the write now tells
   * it what it verified instead, so a cut after a restore that names no changed path records the restored files.
   */
  it('should cut the restored tree after a restore, from a complete feed that names nothing', async () => {
    const project = await observedProject({ 'main.ts': 'one\n' });
    const first = await project.save([]);
    await project.filesystem.writeFile('main.ts', 'two\n');
    await project.filesystem.writeFile('part.ts', 'part\n');
    const second = await project.save([first.revisionId], ['main.ts', 'part.ts']);

    await project.restore(first.revisionId);
    /* The host's bracket kept the write's own paths out of its feed. */
    const after = await project.cut([]);

    /* The restore wrote `main.ts` and removed `part.ts`: the cut holds both as the restore left them. */
    await expect(project.filesystem.exists('part.ts')).resolves.toBe(false);
    expect(after.treeId).not.toBe(second.treeId);
    expect(after.treeId).toBe(first.treeId);
  }, 15_000);

  /* An ignore rule the write changed makes an untouched file versioned again: only a walk finds it. */
  it('should walk after a write that changed an ignore rule', async () => {
    const project = await observedProject({ 'main.ts': 'one\n', '.gitignore': '' });
    const first = await project.save([]);
    await project.filesystem.writeFile('.gitignore', 'notes.txt\n');
    await project.filesystem.writeFile('notes.txt', 'mine\n');
    await project.save([first.revisionId], ['.gitignore', 'notes.txt']);

    await project.restore(first.revisionId);
    const after = await project.cut([]);
    const truth = await project.cut();

    /* `notes.txt` was never the write's: it stays, and with `.gitignore` empty again it is versioned. */
    await expect(project.filesystem.readFile('notes.txt', 'utf8')).resolves.toBe('mine\n');
    expect(after.treeId).toBe(truth.treeId);
    expect(after.treeId).not.toBe(first.treeId);
  }, 15_000);

  /*
   * E1b-4 re-review: another origin edits `other.ts` while a restore writes, and a comparison that the feed asked
   * for reads it before the restore ends. The machine then clears the feed's paths, so the next cut names none: the
   * write must not leave an observation older than that edit for it to start from.
   */
  it('should keep an edit a comparison read while the write ran', async () => {
    let duringWrite: (() => Promise<void>) | undefined;
    let gateArmed = false;
    let entered!: () => void;
    const reading = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = Promise.withResolvers<void>();
    const project = await observedProject({ 'main.ts': 'one\n', 'other.ts': 'o1\n' }, (filesystem) =>
      Object.assign(Object.create(filesystem) as RevisionFileSystem, {
        readFile: async (path: string, ...rest: readonly unknown[]): Promise<unknown> => {
          // oxlint-disable-next-line typescript/no-unsafe-argument, typescript/no-explicit-any -- forwards the provider's own overloads.
          const content = await (filesystem.readFile as (...values: any[]) => Promise<unknown>)(path, ...rest);
          if (path === 'other.ts' && gateArmed) {
            gateArmed = false;
            entered();
            await gate.promise;
          }
          return content;
        },
        applyBatch: async (...values: Parameters<NonNullable<RevisionFileSystem['applyBatch']>>) => {
          const receipts = await filesystem.applyBatch(...values);
          const hook = duringWrite;
          duringWrite = undefined;
          await hook?.();
          return receipts;
        },
      }),
    );
    const first = await project.save([]);
    await project.filesystem.writeFile('main.ts', 'two\n');
    await project.save([first.revisionId], ['main.ts']);
    let comparison: Promise<unknown> | undefined;
    duringWrite = async () => {
      await project.filesystem.writeFile('other.ts', 'o2\n');
      gateArmed = true;
      comparison = run(project.actors.checkout.captureTree, {
        checkoutId: 'live',
        changedPaths: ['other.ts'],
        generation: 7,
      });
      await reading;
    };

    await project.restore(first.revisionId);
    gate.resolve();
    await comparison;
    const after = await project.cut([]);
    const truth = await project.cut();

    expect(comparison).toBeDefined();
    await expect(project.filesystem.readFile('other.ts', 'utf8')).resolves.toBe('o2\n');
    expect(after.treeId).toBe(truth.treeId);
  }, 15_000);
});

describe('the rollback of a write its read-back failed', () => {
  /* The provider lands other bytes at the paths `tamper` names, and reports them applied. */
  const tampering =
    (order: string[], tamper: (path: string) => boolean) =>
    async (changeset: Changeset, provider: NodeFsProvider): Promise<ChangesetReceipt> => {
      order.push('apply');
      const entries = changeset.entries.map((entry) =>
        entry.op === 'write' && tamper(entry.path) ? { ...entry, data: encode('tampered\n') } : entry,
      );
      return applyChangesetToProvider(provider, { ...changeset, entries });
    };

  it('should roll back the paths it wrote, release and throw its own error when a path is unverified', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n', 'other.ts': 'old\n' });
    const order: string[] = [];
    const { checkout } = surfaceOver(tree, { applying: tampering(order, (path) => path === 'main.ts') });
    const released = vi.fn();
    const landed = vi.fn();

    await expect(
      materializer(checkout, { released, landed })(
        liveCheckout,
        new ImmutableRevisionTree([
          ['main.ts', 'new\n'],
          ['other.ts', 'new\n'],
        ]),
        {
          before: new ImmutableRevisionTree([
            ['main.ts', 'old\n'],
            ['other.ts', 'old\n'],
          ]),
        },
      ),
    ).rejects.toMatchObject({ code: 'ENGINE_FAILED' });

    /* The write, then the rollback's changeset, which puts `other.ts` back. */
    expect(order.filter((step) => step === 'apply')).toHaveLength(2);
    expect(released).toHaveBeenCalled();
    /* Only the rollback, a write of its own whose read-back passed, tells `landed`. */
    expect(landed).toHaveBeenCalledTimes(1);
    await expect(tree.readFile('other.ts', 'utf8')).resolves.toBe('old\n');
  });

  it('should roll back exactly the first changeset’s paths when the second is refused', async () => {
    const paths = Array.from(
      { length: maximumChangesetEntries + 1 },
      (_, index) => `src/${String(index).padStart(4, '0')}.ts`,
    );
    const tree = new MemoryProvider();
    const { checkout, changesets } = surfaceOver(tree, {
      /* The second changeset is refused whole: nothing of it is written. */
      applying: async (changeset, provider): Promise<ChangesetReceipt> =>
        changesets.length === 2
          ? changesetReceipt(
              changeset.entries.map((_, index) => ({ index, outcome: 'failed', error: new Error('refused') })),
            )
          : applyChangesetToProvider(provider, changeset),
    });

    await expect(
      materializer(checkout)(liveCheckout, new ImmutableRevisionTree(paths.map((path) => [path, `${path}\n`])), {
        before: new ImmutableRevisionTree([]),
      }),
    ).rejects.toBeDefined();

    const first = changesets[0]!.entries.flatMap((entry) => ('path' in entry ? [entry.path] : []));
    expect(first.length).toBeGreaterThan(0);
    for (const path of paths) {
      // oxlint-disable-next-line no-await-in-loop -- one existence check per path, in order.
      await expect(tree.exists(path)).resolves.toBe(false);
    }
  });
});
