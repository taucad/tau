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
import { applyChangesetToProvider } from '@taucad/filesystem';
import type { Changeset, ChangesetReceipt } from '@taucad/filesystem';
import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { captureRevisionTree, ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import { createApplyTreeEffects } from '#apply-tree.js';
import type { DeferredRevisionTree } from '#apply-tree.js';
import { revisionTreeId } from '#git-tree-id.js';
import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import { lfsPointerFor } from '#lfs.js';
import type { ObjectFormat } from '#object-hash.js';
import { createRevisionActors } from '#revision-effects.js';
import type { RevisionFileSystem } from '#revision-effects.js';
import type { Checkout } from '#revision-port.js';
import { blobOid } from '#tree-id-memo.js';
import { testIdentity } from '#test/identity.js';
import { tauRevisionPolicy } from '#workspace-config.js';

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
  extra: Readonly<{ objectFormat?: () => Promise<ObjectFormat>; capture?: () => void }> = {},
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
const plannedRestore = async (hooks: Hooks) => {
  const tree = await treeOf({ 'main.ts': 'one\n', 'other.ts': 'other\n' });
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

describe('an edit to another path during a tree write', () => {
  /*
   * The host's capture refuses a checkout holding two paths that differ only by letter case (ENGINE_FAILED). Before
   * E1b-4 the write captured the whole checkout to verify itself, so such an edit anywhere failed the write, and its
   * rollback, which captures too, left the checkout torn.
   */
  it('should complete a restore when another origin creates an unrelated path mid-write', async () => {
    let armed = false;
    const planned = await plannedRestore({
      outsideWriters: true,
      afterChangeset: async (_changeset, target) => {
        if (armed) {
          armed = false;
          await target.writeFile('Other.ts', 'an unrelated edit\n');
        }
      },
    });
    armed = true;

    await planned.restore();

    await expect(planned.tree.readFile('main.ts', 'utf8')).resolves.toBe('one\n');
    await expect(planned.tree.readFile('Other.ts', 'utf8')).resolves.toBe('an unrelated edit\n');
    await expect(planned.tree.readFile('other.ts', 'utf8')).resolves.toBe('other\n');
  }, 30_000);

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
