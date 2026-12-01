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
  }> = {},
) => {
  let temporary = 0;
  return createApplyTreeEffects({
    useFileSystem: async (_place, operation) => operation(checkout),
    onApplyingTree: undefined,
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
        const original = Reflect.get(target, property, target) as (
          path: string,
          ...rest: unknown[]
        ) => Promise<unknown>;
        return async (path: string, ...rest: unknown[]) => original(await fold(path), ...rest);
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

  it('should still fail a write whose removed spelling stands beside the written one', async () => {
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
      /* Both spellings standing is a state no folding disk can hold, so the fold-blind rollback cannot finish either. */
      'did not keep the paths this change wrote: readme.md',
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

    /* The first changeset landed under listed ids no read-back proved; `main.ts` carried an id of its own bytes. */
    expect(unverified).toHaveBeenCalledOnce();
    const told = unverified.mock.calls[0]![0] as readonly string[];
    expect(told.length).toBeGreaterThan(0);
    expect(told).not.toContain(last);
    expect(told).not.toContain('main.ts');
    /* Told before the rollback takes them back: each is a deferred file the first changeset landed. */
    expect(told.every((path) => path.startsWith('parts/'))).toBe(true);
  });
});

describe('the ids of a fill and of a format that could not be read', () => {
  it('should carry a filled object’s SHA-256 beside its blob id when the fill writes its bytes', async () => {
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

    expect(idsOf(changesets)).toEqual({ 'models/a.step': { blobOid: blobOid(part, 'sha1'), sha256: pointer.oid } });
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

describe('the observation a cut starts from after a tree write', () => {
  /*
   * A disk host's feed names only the edits it saw, and it ignores its own writes inside a tree write's bracket. The
   * capture that closed every write used to refresh the host's newest observation of the files; the write now tells
   * it what it verified instead, so a cut after a restore that names no changed path records the restored files.
   */
  it('should cut the restored tree after a restore, from a complete feed that names nothing', async () => {
    const filesystem = await createMemoryProvider();
    await filesystem.writeFile('main.ts', 'one\n');
    const port = createIsomorphicGitRevisionPort({ filesystem });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    await filesystem.writeFile(generatedGitattributesPath, generatedGitattributesContent(undefined));
    const actors = createRevisionActors({
      identity: testIdentity,
      port,
      projectId: 'project-1',
      /* The provider as the actors reach it, the way the memos tests hand it over. */
      filesystem: async () => Object.create(filesystem) as RevisionFileSystem,
      completeChanges: true,
    });
    settles.push(actors.settled);
    const save = async (
      parents: readonly string[],
      changedPaths?: readonly string[],
    ): Promise<Readonly<{ treeId: string; revisionId: string }>> => {
      const cut = await run<{ treeId: string; cutId: string }>(actors.checkout.cut, {
        checkoutId: 'live',
        trigger: 'save',
        ...(changedPaths === undefined ? {} : { changedPaths }),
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
      return { treeId: cut.treeId, revisionId: written.revisionId };
    };
    const first = await save([]);
    await filesystem.writeFile('main.ts', 'two\n');
    await filesystem.writeFile('part.ts', 'part\n');
    const second = await save([first.revisionId], ['main.ts', 'part.ts']);
    const plan = await run<{ planId: string }>(actors.restore.computePlan, {
      checkoutId: 'live',
      target: first.revisionId,
    });

    await run(actors.restore.applyPlan, { checkoutId: 'live', planId: plan.planId });
    /* The host's bracket kept the write's own paths out of its feed. */
    const after = await run<{ treeId: string }>(actors.checkout.cut, {
      checkoutId: 'live',
      trigger: 'restore',
      changedPaths: [],
    });

    /* The restore wrote `main.ts` and removed `part.ts`: the cut holds both as the restore left them. */
    await expect(filesystem.exists('part.ts')).resolves.toBe(false);
    expect(after.treeId).not.toBe(second.treeId);
    expect(after.treeId).toBe(first.treeId);
  }, 15_000);
});
