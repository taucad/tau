/**
 * STO-25 E1b-4: a tree write verifies what it wrote and removed path by path, never by capturing the checkout, and
 * each changeset it sends carries the ids of what its entries write (`Symbol.for('tau.fs.entry.ids')`), from the
 * target tree: a file's blob id, or a sourced large object's SHA-256 (Tau Brain
 * `research/artifacts/filesystem-capability-redesign/runs/e1b/plan.md`, E1b-4; rulings 3, 11 and 20).
 *
 * The rows only get these ids once E1b-1 records them, so these cases assert on the changeset carrier, not on rows.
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
import type { ObjectFormat } from '#object-hash.js';
import { createRevisionActors } from '#revision-effects.js';
import type { RevisionFileSystem } from '#revision-effects.js';
import type { Checkout } from '#revision-port.js';
import { blobOid } from '#tree-id-memo.js';
import { testIdentity } from '#test/identity.js';
import { generatedGitattributesContent, generatedGitattributesPath, tauRevisionPolicy } from '#workspace-config.js';

const entryIdsKey = Symbol.for('tau.fs.entry.ids');

const roots: string[] = [];
const settles: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(settles.splice(0).map(async (settle) => settle()));
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

const liveCheckout: Checkout = {
  id: 'live',
  projectId: 'project-1',
  root: '',
  kind: 'live',
  branch: 'main',
  baseRevisionId: undefined,
};

const encode = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

/** A Node tree holding `files`, with a large-object store when `store` is given. */
const treeOf = async (
  files: Readonly<Record<string, string>>,
  store?: Readonly<{ oid: string; bytes: Uint8Array<ArrayBuffer> }>,
): Promise<NodeFsProvider> => {
  const root = await mkdtemp(join(tmpdir(), 'tau-apply-entry-ids-'));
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

type Hooks = Readonly<{
  /** A checkout other programs write too (a folder on disk). */
  outsideWriters?: boolean;
  /** Runs after each changeset lands, before the next. */
  afterChangeset?: (changeset: Changeset, tree: NodeFsProvider) => Promise<void>;
  /** Applies a changeset in place of the provider, as a provider that misreports would. */
  applying?: (changeset: Changeset, tree: NodeFsProvider) => Promise<ChangesetReceipt>;
}>;

/**
 * A checkout surface over `tree` that only Tau writes, unless `outsideWriters` says otherwise: every changeset goes
 * through its `apply`, which keeps each one as sent, in this realm.
 */
const surfaceOver = (
  tree: NodeFsProvider,
  hooks: Hooks = {},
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
    objectFormat?: () => Promise<ObjectFormat>;
    capture?: () => void;
    unverified?: (paths: readonly string[]) => void;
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
    ...(extra.objectFormat === undefined ? {} : { objectFormat: extra.objectFormat }),
    ...(extra.unverified === undefined ? {} : { unverified: extra.unverified }),
    ...(extra.landed === undefined ? {} : { landed: extra.landed }),
  }).materializeTree;
};

/** Every id the changesets carried, by path, as they carried it. */
const idsOf = (changesets: readonly Changeset[]): Record<string, unknown> => {
  const ids: Record<string, unknown> = {};
  for (const changeset of changesets) {
    const carried: unknown = Reflect.get(changeset, entryIdsKey);
    Object.assign(ids, carried);
  }
  return ids;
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
    checkouts: { projectId: 'project-1', root: async () => tree },
  });
  await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  const surface = surfaceOver(tree, hooks);
  const actors = createRevisionActors({
    identity: testIdentity,
    port,
    projectId: 'project-1',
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

describe('the ids a tree write’s changesets carry', () => {
  const before = new ImmutableRevisionTree([['main.ts', 'old\n']]);
  const target = new ImmutableRevisionTree([
    ['main.ts', 'new\n'],
    ['src/added.ts', 'added\n'],
  ]);

  it.each<ObjectFormat>(['sha1', 'sha256'])(
    'should carry each written file’s %s blob id, by its path, for replaced and created files',
    async (format) => {
      const tree = await treeOf({ 'main.ts': 'old\n' });
      const { checkout, changesets } = surfaceOver(tree);

      await materializer(checkout, { objectFormat: async () => format })(liveCheckout, target, { before });

      expect(idsOf(changesets)).toEqual({
        'main.ts': { blobOid: blobOid(encode('new\n'), format) },
        'src/added.ts': { blobOid: blobOid(encode('added\n'), format) },
      });
    },
  );

  it('should take a deferred tree’s format from the ids it lists, and carry the deferred files’ blob ids', async () => {
    const tree = await treeOf({});
    const { checkout, changesets } = surfaceOver(tree);
    const model = encode('solid model\n'.repeat(64));
    const deferred: DeferredRevisionTree = {
      held: new ImmutableRevisionTree([['main.ts', 'new\n']]),
      deferred: new Map([['model.step', { mode: '100644', size: model.byteLength, oid: blobOid(model, 'sha256') }]]),
      read: async (paths) => new Map(paths.map((path) => [path, model])),
    };

    await materializer(checkout)(liveCheckout, async () => deferred, { before: new ImmutableRevisionTree([]) });

    expect(idsOf(changesets)).toEqual({
      'main.ts': { blobOid: blobOid(encode('new\n'), 'sha256') },
      'model.step': { blobOid: blobOid(model, 'sha256') },
    });
  });

  it('should carry a sourced large object’s SHA-256 and no blob id', async () => {
    const part = encode('solid part\n'.repeat(512));
    const { pointer, bytes: pointerBytes } = lfsPointerFor(part);
    const tree = await treeOf({}, { oid: pointer.oid, bytes: part });
    const { checkout, changesets } = surfaceOver(tree);

    await materializer(checkout)(liveCheckout, new ImmutableRevisionTree([['models/a.step', pointerBytes]]), {
      before: new ImmutableRevisionTree([]),
      purpose: 'fill',
      largeObjects: new Map([['models/a.step', pointer]]),
    });

    expect(await tree.readFile('models/a.step')).toStrictEqual(part);
    expect(idsOf(changesets)).toEqual({ 'models/a.step': { sha256: pointer.oid } });
  });

  /* The host names its store's format (`objectFormat: formatOf`), so a restore of a tree the store holds whole carries ids. */
  it('should carry the restored file’s blob id when the real effects restore a held tree', async () => {
    const planned = await plannedRestore({});
    const before = planned.changesets.length;

    await planned.restore();

    await expect(planned.tree.readFile('main.ts', 'utf8')).resolves.toBe('one\n');
    expect(idsOf(planned.changesets.slice(before))).toEqual({
      'main.ts': { blobOid: blobOid(encode('one\n'), 'sha1') },
    });
  }, 30_000);

  it('should carry no ids where nothing says the store’s format, so the rows measure', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n' });
    const { checkout, changesets } = surfaceOver(tree);

    await materializer(checkout)(liveCheckout, target, { before });

    expect(changesets.length).toBeGreaterThan(0);
    expect(changesets.every((changeset) => !(entryIdsKey in changeset))).toBe(true);
  });

  it('should carry no ids on a checkout other programs write', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n' });
    const { checkout, changesets } = surfaceOver(tree, { outsideWriters: true });

    await materializer(checkout, { objectFormat: async () => 'sha1' })(liveCheckout, target, { before });

    await expect(tree.readFile('main.ts', 'utf8')).resolves.toBe('new\n');
    expect(changesets.every((changeset) => !(entryIdsKey in changeset))).toBe(true);
  });

  it('should carry only non-empty ids, and lose them all when posted to another realm', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n' });
    const { checkout, changesets } = surfaceOver(tree);

    await materializer(checkout, { objectFormat: async () => 'sha1' })(liveCheckout, target, { before });

    const carried = changesets.filter((changeset) => entryIdsKey in changeset);
    expect(carried.length).toBeGreaterThan(0);
    for (const ids of Object.values(idsOf(carried))) {
      expect(ids).toEqual({ blobOid: expect.stringMatching(/^[0-9a-f]{40}$/u) as unknown });
    }
    /* A symbol-keyed property is not cloned: across a realm the changeset arrives without ids, and its rows measure. */
    const { signal: _signal, ...cloneable } = carried[0]!;
    expect(entryIdsKey in structuredClone(cloneable)).toBe(false);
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
    const unverified = vi.fn();

    const result = await materializer(foldingCase(checkout, tree), { unverified })(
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
    expect(unverified).not.toHaveBeenCalled();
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

describe('ids a failed write may have carried for bytes the disk does not hold', () => {
  it('should tell `unverified` a path whose bytes differ from what its changeset said, before the rollback', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n' });
    const told: Array<readonly string[]> = [];
    let rolledBack = false;
    /* A provider that reports a write applied and lands other bytes: the case the read-back exists to catch. */
    const { checkout, changesets } = surfaceOver(tree, {
      applying: async (changeset, provider) => {
        rolledBack ||= told.length > 0;
        const tampered = changeset.entries.map((entry) =>
          entry.op === 'write' && entry.path === 'main.ts' && entry.data instanceof Uint8Array
            ? { ...entry, data: encode('tampered\n') }
            : entry,
        );
        return applyChangesetToProvider(provider, { ...changeset, entries: tampered });
      },
    });

    await expect(
      materializer(checkout, {
        objectFormat: async () => 'sha1',
        unverified: (paths) => {
          expect(rolledBack).toBe(false);
          told.push(paths);
        },
      })(liveCheckout, new ImmutableRevisionTree([['main.ts', 'new\n']]), {
        before: new ImmutableRevisionTree([['main.ts', 'old\n']]),
      }),
    ).rejects.toMatchObject({ code: 'ENGINE_FAILED' });

    /* The changeset said `new`; the disk holds `tampered`: the path is told, so its row's ids are voided. */
    expect(idsOf(changesets.slice(0, 1))).toEqual({ 'main.ts': { blobOid: blobOid(encode('new\n'), 'sha1') } });
    expect(told[0]).toEqual(['main.ts']);
  });

  /* E1b-4 re-review: an id hashed from the bytes in hand is owed too until a read-back proves it. */
  it('should tell `unverified` a hashed path it landed when a later changeset fails the write before any read-back', async () => {
    const tree = await treeOf({ 'tau.json': '{"a":1}\n', 'main.ts': 'old\n' });
    const told: string[] = [];
    const { checkout, changesets } = surfaceOver(tree, {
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
      materializer(checkout, {
        objectFormat: async () => 'sha1',
        unverified: (paths) => {
          told.push(...paths);
        },
      })(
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

    const onDisk = await tree.readFile('tau.json');
    let last: { blobOid?: string } | undefined;
    for (const changeset of changesets) {
      const carried = Reflect.get(changeset, entryIdsKey) as Record<string, { blobOid?: string }> | undefined;
      last = carried?.['tau.json'] ?? last;
    }
    /* Either the last carried id names the bytes on disk, or the path was told to `unverified`. */
    expect(last?.blobOid).not.toBe(blobOid(onDisk, 'sha1'));
    expect(told).toContain('tau.json');
  });

  it('should carry a deferred file’s listed id unhashed, and tell `unverified` when the read-back disproves it', async () => {
    const tree = await treeOf({});
    const { checkout, changesets } = surfaceOver(tree);
    const model = encode('solid model\n'.repeat(64));
    /* The store lists one id and serves bytes of another. */
    const listed = blobOid(encode('another model\n'.repeat(52)), 'sha256');
    const unverified = vi.fn();
    const deferred: DeferredRevisionTree = {
      held: new ImmutableRevisionTree([['main.ts', 'new\n']]),
      deferred: new Map([['model.step', { mode: '100644', size: model.byteLength, oid: listed }]]),
      read: async (paths) => new Map(paths.map((path) => [path, model])),
    };

    await expect(
      materializer(checkout, { unverified })(liveCheckout, async () => deferred, {
        before: new ImmutableRevisionTree([]),
      }),
    ).rejects.toMatchObject({ code: 'ENGINE_FAILED' });

    expect(idsOf(changesets)).toMatchObject({ 'model.step': { blobOid: listed } });
    expect(unverified).toHaveBeenCalledWith(['model.step']);
  });

  it('should tell `unverified` a deferred path it landed when a later changeset fails the write', async () => {
    const tree = await treeOf({});
    const unverified = vi.fn();
    /* One more deferred file than a changeset holds: two changesets, and the second one's read fails. */
    const files = Array.from({ length: maximumChangesetEntries + 1 }, (_, index) => {
      const content = encode(`solid part ${String(index)}\n`.repeat(40));
      return [`parts/${String(index).padStart(4, '0')}.step`, content] as const;
    });
    const last = files.at(-1)![0];
    const { checkout } = surfaceOver(tree);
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
      materializer(checkout, { unverified })(liveCheckout, async () => deferred, {
        before: new ImmutableRevisionTree([]),
      }),
    ).rejects.toThrow('the store could not read that pack');

    /* The first changeset landed under ids no read-back proved: `main.ts`'s hashed one and the listed ones. */
    expect(unverified).toHaveBeenCalledOnce();
    const told = unverified.mock.calls[0]![0] as readonly string[];
    expect(told.length).toBeGreaterThan(0);
    expect(told).not.toContain(last);
    expect(told).toContain('main.ts');
    /* Told before the rollback takes them back: each is a file the first changeset landed. */
    expect(told.every((path) => path === 'main.ts' || path.startsWith('parts/'))).toBe(true);
  });
});

describe('the ids of a fill and of a format that could not be read', () => {
  /* E1b-VI: the pointer's SHA-256 is not of bytes this write hashed, so it is not carried (a measure fills it in). */
  it('should carry only the blob id it hashed when a fill writes an object’s bytes, never the pointer’s SHA-256', async () => {
    const part = encode('solid part\n'.repeat(512));
    const { pointer, bytes: pointerBytes } = lfsPointerFor(part);
    const tree = await treeOf({});
    await tree.writeFile('models/a.step', pointerBytes);
    const { checkout, changesets } = surfaceOver(tree);

    await materializer(checkout, { objectFormat: async () => 'sha1' })(
      liveCheckout,
      new ImmutableRevisionTree([['models/a.step', part]]),
      { before: new ImmutableRevisionTree([['models/a.step', pointerBytes]]), purpose: 'fill' },
    );

    expect(pointer.oid).toHaveLength(64);
    expect(idsOf(changesets)).toEqual({ 'models/a.step': { blobOid: blobOid(part, 'sha1') } });
  });

  it('should ask the format again after it could not be read, not keep the failure', async () => {
    const tree = await treeOf({});
    const { checkout, changesets } = surfaceOver(tree);
    const objectFormat = vi
      .fn<() => Promise<ObjectFormat>>()
      .mockRejectedValueOnce(new Error('the store could not say'))
      .mockResolvedValue('sha1');
    /* One more file than a changeset holds: two changesets, two asks. */
    const paths = Array.from(
      { length: maximumChangesetEntries + 1 },
      (_, index) => `src/${String(index).padStart(4, '0')}.ts`,
    );

    await materializer(checkout, { objectFormat })(
      liveCheckout,
      new ImmutableRevisionTree(paths.map((path) => [path, `${path}\n`])),
      { before: new ImmutableRevisionTree([]) },
    );

    const carried = changesets.map((changeset) => Object.keys(idsOf([changeset])));
    /* The first file found no format; the next one asked again and every file after it carries its id. */
    expect(carried.flat()).toEqual(paths.slice(1));
    expect(objectFormat).toHaveBeenCalledTimes(2);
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
    projectId: 'project-1',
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

/* E1b-VI (rulings 22, 27, 28): the ids a tree write carries are held in its rows until its read-back; it confirms them
 * once every path is proven, each at the version its own record stamped, and on a failure voids them in the table,
 * before any rollback, and confirms none. */
describe('the table calls that settle a tree write’s carried ids', () => {
  const recordedVersionKey = Symbol.for('tau.fs.receipt.recordedVersion');
  type Settled = Readonly<{ confirm?: () => Promise<readonly string[]>; void?: () => Promise<number | undefined> }>;
  /* A checkout view with the trust table's two calls, each logged in `order` before it settles as `settled` says. */
  const settling = (checkout: RevisionFileSystem, order: string[], settled: Settled = {}) => {
    const confirmIds = vi.fn(async (entries: ReadonlyArray<Readonly<{ path: string }>>) => {
      order.push('confirm');
      return settled.confirm === undefined ? entries.map(({ path }) => path) : settled.confirm();
    });
    const voidIds = vi.fn(async (_paths: readonly string[]) => {
      order.push('void');
      return settled.void === undefined ? 1 : settled.void();
    });
    const declarePending = vi.fn(async () => undefined);
    const view = Object.assign(Object.create(checkout) as RevisionFileSystem, {
      confirmIds,
      voidIds,
      declarePending,
    });
    return { view, confirmIds, voidIds, declarePending };
  };
  /* The authority route's receipt: the version its record stamped, `version` for each changeset in turn. */
  const recordedAt =
    (order: string[], version = (): number => 7, tamper?: (path: string) => boolean) =>
    async (changeset: Changeset, provider: NodeFsProvider): Promise<ChangesetReceipt> => {
      order.push('apply');
      const entries = changeset.entries.map((entry) =>
        tamper !== undefined && entry.op === 'write' && tamper(entry.path)
          ? { ...entry, data: encode('tampered\n') }
          : entry,
      );
      const receipt = await applyChangesetToProvider(provider, { ...changeset, entries });
      return Object.assign(receipt, { [recordedVersionKey]: version() });
    };

  it('should confirm every path it proved with the ids it carried at its record’s version, and void none', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n' });
    const order: string[] = [];
    const { checkout } = surfaceOver(tree, { applying: recordedAt(order) });
    const { view, confirmIds, voidIds } = settling(checkout, order);

    await materializer(view, { objectFormat: async () => 'sha1' })(
      liveCheckout,
      new ImmutableRevisionTree([
        ['main.ts', 'new\n'],
        ['src/added.ts', 'added\n'],
      ]),
      { before: new ImmutableRevisionTree([['main.ts', 'old\n']]) },
    );

    expect(confirmIds).toHaveBeenCalledTimes(1);
    expect([...confirmIds.mock.calls[0]![0]].sort((left, right) => left.path.localeCompare(right.path))).toEqual([
      { path: 'main.ts', ids: { blobOid: blobOid(encode('new\n'), 'sha1') }, version: 7 },
      { path: 'src/added.ts', ids: { blobOid: blobOid(encode('added\n'), 'sha1') }, version: 7 },
    ]);
    expect(voidIds).not.toHaveBeenCalled();
  });

  it('should confirm nothing for a changeset whose receipt names no recorded version (the bare route)', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n' });
    const order: string[] = [];
    const { checkout } = surfaceOver(tree);
    const { view, confirmIds } = settling(checkout, order);

    await materializer(view, { objectFormat: async () => 'sha1' })(
      liveCheckout,
      new ImmutableRevisionTree([['main.ts', 'new\n']]),
      { before: new ImmutableRevisionTree([['main.ts', 'old\n']]) },
    );

    expect(confirmIds).not.toHaveBeenCalled();
  });

  it('should not confirm a resumed write’s own earlier landing, which it did not record now', async () => {
    /* The stopped write landed `landed.ts`; its row is not this write's record. */
    const tree = await treeOf({ 'landed.ts': 'landed\n' });
    const order: string[] = [];
    const { checkout } = surfaceOver(tree, { applying: recordedAt(order) });
    const { view, confirmIds } = settling(checkout, order);

    const result = await materializer(view, { objectFormat: async () => 'sha1' })(
      liveCheckout,
      new ImmutableRevisionTree([
        ['landed.ts', 'landed\n'],
        ['owed.ts', 'owed\n'],
      ]),
      { before: new ImmutableRevisionTree([]) },
    );

    expect(result.paths).toEqual(['landed.ts', 'owed.ts']);
    expect(confirmIds.mock.calls.flatMap(([entries]) => entries.map(({ path }) => path))).toEqual(['owed.ts']);
  });

  it('should void, before the rollback, the paths a failed write could not verify, then tell `unverified`', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n', 'other.ts': 'old\n' });
    const order: string[] = [];
    const { checkout } = surfaceOver(tree, { applying: recordedAt(order, undefined, (path) => path === 'main.ts') });
    const { view, confirmIds, voidIds } = settling(checkout, order);
    const unverified = vi.fn(() => {
      order.push('unverified');
    });

    await expect(
      materializer(view, { objectFormat: async () => 'sha1', unverified })(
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

    /* The write, the void, the hook, then the rollback's changesets, which put `other.ts` back. */
    expect(order.slice(0, 3)).toEqual(['apply', 'void', 'unverified']);
    expect(order.lastIndexOf('apply')).toBeGreaterThan(order.indexOf('unverified'));
    expect(voidIds).toHaveBeenCalledWith(['main.ts']);
    expect(unverified).toHaveBeenCalledWith(['main.ts']);
    /* Only the rollback, a write of its own that verified what it put back, confirms: `other.ts` at its old bytes. */
    expect(order.indexOf('confirm')).toBeGreaterThan(order.indexOf('unverified'));
    expect(confirmIds.mock.calls.flatMap(([entries]) => entries)).toEqual([
      { path: 'other.ts', ids: { blobOid: blobOid(encode('old\n'), 'sha1') }, version: 7 },
    ]);
    await expect(tree.readFile('other.ts', 'utf8')).resolves.toBe('old\n');
  });

  it('should still roll back, tell `unverified`, release and throw its own error when the void is refused', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n', 'other.ts': 'old\n' });
    const order: string[] = [];
    const { checkout } = surfaceOver(tree, { applying: recordedAt(order, undefined, (path) => path === 'main.ts') });
    const { view } = settling(checkout, order, {
      void: async () => {
        throw new Error('the trust table missed its deadline');
      },
    });
    const unverified = vi.fn();
    const released = vi.fn();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(
      materializer(view, { objectFormat: async () => 'sha1', unverified, released })(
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

    expect(unverified).toHaveBeenCalledWith(['main.ts']);
    expect(released).toHaveBeenCalled();
    expect(order.filter((step) => step === 'apply')).toHaveLength(2);
    await expect(tree.readFile('other.ts', 'utf8')).resolves.toBe('old\n');
  });

  it('should void exactly the first changeset’s paths when the second is refused, and confirm none', async () => {
    const paths = Array.from(
      { length: maximumChangesetEntries + 1 },
      (_, index) => `src/${String(index).padStart(4, '0')}.ts`,
    );
    const tree = await treeOf({});
    const order: string[] = [];
    const record = recordedAt(order);
    const { checkout, changesets } = surfaceOver(tree, {
      /* The second changeset is refused whole: nothing of it is written. */
      applying: async (changeset, provider) =>
        changesets.length > 1
          ? changesetReceipt(
              changeset.entries.map((_, index) => ({ index, outcome: 'failed', error: new Error('refused') })),
            )
          : record(changeset, provider),
    });
    const { view, confirmIds, voidIds } = settling(checkout, order);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(
      materializer(view, { objectFormat: async () => 'sha1' })(
        liveCheckout,
        new ImmutableRevisionTree(paths.map((path) => [path, `${path}\n`])),
        { before: new ImmutableRevisionTree([]) },
      ),
    ).rejects.toBeDefined();

    const first = changesets[0]!.entries.flatMap((entry) => ('path' in entry ? [entry.path] : []));
    expect(voidIds).toHaveBeenCalledTimes(1);
    expect(voidIds.mock.calls[0]![0]).toEqual([...first].sort());
    expect(confirmIds).not.toHaveBeenCalled();
  });

  it('should resolve, and tell `landed` and declare its placeholders, when the confirm is refused', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n' });
    const order: string[] = [];
    const { checkout } = surfaceOver(tree, { applying: recordedAt(order) });
    const { view, confirmIds, declarePending } = settling(checkout, order, {
      confirm: async () => {
        throw new Error('the trust table missed its deadline');
      },
    });
    const landed = vi.fn();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await materializer(view, { objectFormat: async () => 'sha1', landed })(
      liveCheckout,
      new ImmutableRevisionTree([['main.ts', 'new\n']]),
      { before: new ImmutableRevisionTree([['main.ts', 'old\n']]) },
    );

    expect(result.paths).toEqual(['main.ts']);
    expect(confirmIds).toHaveBeenCalledTimes(1);
    expect(landed).toHaveBeenCalledTimes(1);
    expect(declarePending).toHaveBeenCalledTimes(1);
    await expect(tree.readFile('main.ts', 'utf8')).resolves.toBe('new\n');
  });
});
