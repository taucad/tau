/**
 * STO-25 E1a sub-lane 4: a tree write's precondition in place of the move-aside on a checkout only Tau writes, and the
 * verified move-aside kept on one other programs write (Tau Brain `research/filesystem-speed-unified-design.md`,
 * writer protocol step 3; properties P1 and P2; fix round 1 of the failure-path review).
 */
import fs, { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyChangesetToProvider, maximumChangesetBytes } from '@taucad/filesystem';
import type { BatchEntry, BatchOptions, BatchReceipt, Changeset, ChangesetReceipt } from '@taucad/filesystem';
import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import { captureRevisionTree, ImmutableRevisionTree } from '#algorithms/index.js';
import { createApplyTreeEffects } from '#apply-tree.js';
import { revisionTreeId } from '#git-tree-id.js';
import type { Checkout } from '#revision-port.js';
import type { RevisionFileSystem } from '#revision-effects.js';
import { tauRevisionPolicy } from '#workspace-config.js';
import { diskKeepsExecutableBit } from '#test/native-git-harness.js';
import { exampleCheckoutId, exampleProjectId } from '#test/example-ids.js';
import { revisionBranchName } from '#revision-authority.js';

const roots: string[] = [];

/* A file of exactly the changeset byte limit: it lands in a changeset of its own, so a few files span several. */
const largeContent = 'x'.repeat(maximumChangesetBytes);

afterEach(async () => {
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

/** A Node tree holding `files`. */
const treeOf = async (files: Readonly<Record<string, string>>): Promise<NodeFsProvider> => {
  const root = await mkdtemp(join(tmpdir(), 'tau-apply-precondition-'));
  roots.push(root);
  const tree = new NodeFsProvider(root);
  await Promise.all(Object.entries(files).map(async ([path, content]) => tree.writeFile(path, content)));
  return tree;
};

type Calls = { writeFile: number; rename: number };

/**
 * A checkout over `tree` that only Tau writes, as OPFS and IndexedDB are: not `externallyEdited` unless `outsideWriters`
 * says so (a picked folder), and, when `modes` is false, keeping no mode. Every write runs through the counted primitives.
 */
const browserLike = (
  tree: NodeFsProvider,
  options: Readonly<{ modes?: boolean; outsideWriters?: boolean }> = {},
): Readonly<{ checkout: RevisionFileSystem; calls: Calls }> => {
  const calls: Calls = { writeFile: 0, rename: 0 };
  const checkout = new Proxy(tree, {
    get: (target, property) => {
      if (property === 'capabilities') {
        return { ...target.capabilities, externallyEdited: options.outsideWriters === true };
      }
      if (property === 'getFileMode' && options.modes === false) {
        return undefined;
      }
      if (property === 'applyBatch') {
        return undefined;
      }
      if (property === 'writeFile' || property === 'rename') {
        const call = Reflect.get(target, property, target) as (...values: unknown[]) => Promise<void>;
        return async (...values: unknown[]) => {
          calls[property] += 1;
          await call.apply(target, values);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? (value as (...values: unknown[]) => unknown).bind(target) : value;
    },
  }) as unknown as RevisionFileSystem;
  return { checkout, calls };
};

const materializer = (checkout: RevisionFileSystem) => {
  let temporary = 0;
  return createApplyTreeEffects({
    useFileSystem: async (_place, operation) => operation(checkout),
    onApplyingTree: undefined,
    /* As the host's capture does: a mode the checkout cannot report is the basis's. */
    capture: async (_place, modeBasis) =>
      captureRevisionTree(checkout, {
        exclude: (path) => !tauRevisionPolicy.policy.classify(path).versioned,
        ...(modeBasis === undefined ? {} : { inheritedMode: (path: string) => modeBasis.mode(path) }),
      }),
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
  }).materializeTree;
};

describe('a save that lands between a tree write’s capture and its changeset, on a checkout only Tau writes', () => {
  it('should stop a replacement with a checkout conflict and change no path of its changeset (P1)', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n', 'other.ts': 'old other\n' });
    const { checkout, calls } = browserLike(tree);
    const before = new ImmutableRevisionTree([
      ['main.ts', 'old\n'],
      ['other.ts', 'old other\n'],
    ]);
    /* The save lands after the capture `before` records. */
    await tree.writeFile('main.ts', 'saved\n');
    const target = new ImmutableRevisionTree([
      ['main.ts', 'new\n'],
      ['other.ts', 'new other\n'],
    ]);

    await expect(materializer(checkout)(liveCheckout, target, { before })).rejects.toMatchObject({
      code: 'CHECKOUT_CONFLICT',
      message: 'main.ts changed while these files were being updated.',
    });

    await expect(tree.readFile('main.ts', 'utf8')).resolves.toBe('saved\n');
    await expect(tree.readFile('other.ts', 'utf8')).resolves.toBe('old other\n');
    expect(calls).toEqual({ writeFile: 0, rename: 0 });
  });

  it('should stop a removal with a checkout conflict and remove no path of its changeset (P2)', async () => {
    const tree = await treeOf({ 'gone.ts': 'old\n', 'also-gone.ts': 'old too\n', 'kept.ts': 'kept\n' });
    const { checkout } = browserLike(tree);
    const before = new ImmutableRevisionTree([
      ['also-gone.ts', 'old too\n'],
      ['gone.ts', 'old\n'],
      ['kept.ts', 'kept\n'],
    ]);
    await tree.writeFile('gone.ts', 'saved\n');

    await expect(
      materializer(checkout)(liveCheckout, new ImmutableRevisionTree([['kept.ts', 'kept\n']]), { before }),
    ).rejects.toMatchObject({
      code: 'CHECKOUT_CONFLICT',
      message: 'gone.ts changed while these files were being updated.',
    });

    await expect(tree.readFile('gone.ts', 'utf8')).resolves.toBe('saved\n');
    await expect(tree.readFile('also-gone.ts', 'utf8')).resolves.toBe('old too\n');
  });

  it('should replace and remove with no rename and no sibling', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n', 'gone.ts': 'gone\n' });
    const { checkout, calls } = browserLike(tree);
    const before = new ImmutableRevisionTree([
      ['gone.ts', 'gone\n'],
      ['main.ts', 'old\n'],
    ]);

    const result = await materializer(checkout)(liveCheckout, new ImmutableRevisionTree([['main.ts', 'new\n']]), {
      before,
    });

    expect(result.paths).toEqual(['gone.ts', 'main.ts']);
    expect(calls).toEqual({ writeFile: 1, rename: 0 });
    await expect(tree.readFile('main.ts', 'utf8')).resolves.toBe('new\n');
    await expect(tree.exists('gone.ts')).resolves.toBe(false);
  });

  it('should stop at the changeset that conflicts and write none after it (fix 8)', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 4 }, (_, index) => [`src/file-${String(index).padStart(4, '0')}.ts`, 'old\n']),
    );
    const tree = await treeOf(files);
    const { checkout, calls } = browserLike(tree);
    const before = new ImmutableRevisionTree(Object.entries(files));
    /* The first changeset's first file was saved since the capture. */
    await tree.writeFile('src/file-0000.ts', 'saved\n');
    /* One file at the changeset byte limit splits the write into three changesets with four files. */
    const target = new ImmutableRevisionTree(
      Object.keys(files).map((path) => [path, path === 'src/file-0002.ts' ? largeContent : 'new\n']),
    );

    await expect(materializer(checkout)(liveCheckout, target, { before })).rejects.toMatchObject({
      code: 'CHECKOUT_CONFLICT',
    });

    expect(calls.writeFile).toBe(0);
    await expect(tree.readFile('src/file-0003.ts', 'utf8')).resolves.toBe('old\n');
  });
});

describe('a file another origin creates at a path the tree write owes, on a checkout only Tau writes', () => {
  it('should stop with a checkout conflict, keep that file’s bytes and write no path of its changeset (P5)', async () => {
    const tree = await treeOf({ 'kept.ts': 'kept\n' });
    const { checkout, calls } = browserLike(tree);
    const before = new ImmutableRevisionTree([['kept.ts', 'kept\n']]);
    /* Another origin creates a path the tree write owes, after its capture and before it lands. */
    await tree.writeFile('owed.ts', 'another origin’s file\n');
    const target = new ImmutableRevisionTree([
      ['added.ts', 'added\n'],
      ['kept.ts', 'kept\n'],
      ['owed.ts', 'tree write’s file\n'],
      ['zz-added.ts', 'added too\n'],
    ]);

    await expect(materializer(checkout)(liveCheckout, target, { before })).rejects.toMatchObject({
      code: 'CHECKOUT_CONFLICT',
      message:
        'owed.ts was created while these files were being updated. 2 more files were refused: added.ts, zz-added.ts.',
    });

    await expect(tree.readFile('owed.ts', 'utf8')).resolves.toBe('another origin’s file\n');
    await expect(tree.exists('added.ts')).resolves.toBe(false);
    await expect(tree.exists('zz-added.ts')).resolves.toBe(false);
    expect(calls).toEqual({ writeFile: 0, rename: 0 });
  });

  it('should pass a path holding exactly the file it creates when it resumes, and land the rest', async () => {
    /* A tree write from an empty checkout landed `landed.ts`, then stopped; it is resumed from the same base. */
    const tree = await treeOf({ 'landed.ts': 'landed\n' });
    const { checkout, calls } = browserLike(tree);
    const target = new ImmutableRevisionTree([
      ['landed.ts', 'landed\n'],
      ['owed.ts', 'owed\n'],
    ]);

    const result = await materializer(checkout)(liveCheckout, target, { before: new ImmutableRevisionTree([]) });

    expect(result.paths).toEqual(['landed.ts', 'owed.ts']);
    expect(calls).toEqual({ writeFile: 1, rename: 0 });
    await expect(tree.readFile('landed.ts', 'utf8')).resolves.toBe('landed\n');
    await expect(tree.readFile('owed.ts', 'utf8')).resolves.toBe('owed\n');
  });

  it('should resume past its own landing in the first of several changesets (fix 1)', async () => {
    const paths = Array.from({ length: 4 }, (_, index) => `src/f-${String(index).padStart(4, '0')}.ts`);
    /* The stopped tree write landed the first file of its first changeset. */
    const tree = await treeOf({ [paths[0]!]: 'new\n' });
    const { checkout, calls } = browserLike(tree);
    /* One file at the changeset byte limit splits the write into three changesets with four files. */
    const target = new ImmutableRevisionTree(paths.map((path) => [path, path === paths[2] ? largeContent : 'new\n']));

    const result = await materializer(checkout)(liveCheckout, target, { before: new ImmutableRevisionTree([]) });

    expect(result.paths).toHaveLength(paths.length);
    expect(calls.writeFile).toBe(paths.length - 1);
    await expect(tree.readFile(paths.at(-1)!, 'utf8')).resolves.toBe('new\n');
  });

  it('should keep a file another origin created with the target’s bytes when a later conflict rolls back (fix 3)', async () => {
    const tree = await treeOf({ 'r.ts': 'old\n' });
    const { checkout } = browserLike(tree);
    const before = new ImmutableRevisionTree([['r.ts', 'old\n']]);
    /* After the capture, another origin creates `same.ts` with the target's bytes, and a save lands on `r.ts`. */
    await tree.writeFile('same.ts', 'same\n');
    await tree.writeFile('r.ts', 'saved\n');
    const target = new ImmutableRevisionTree([
      ['r.ts', 'new\n'],
      ['same.ts', 'same\n'],
    ]);

    await expect(materializer(checkout)(liveCheckout, target, { before })).rejects.toMatchObject({
      code: 'CHECKOUT_CONFLICT',
    });

    await expect(tree.readFile('same.ts', 'utf8')).resolves.toBe('same\n');
    await expect(tree.readFile('r.ts', 'utf8')).resolves.toBe('saved\n');
  });

  it('should refuse anything else at a path it creates when it resumes, and write none of its changeset', async () => {
    const tree = await treeOf({ 'landed.ts': 'someone else’s bytes\n' });
    const { checkout, calls } = browserLike(tree);
    const target = new ImmutableRevisionTree([
      ['landed.ts', 'landed\n'],
      ['owed.ts', 'owed\n'],
    ]);

    await expect(
      materializer(checkout)(liveCheckout, target, { before: new ImmutableRevisionTree([]) }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });

    await expect(tree.readFile('landed.ts', 'utf8')).resolves.toBe('someone else’s bytes\n');
    await expect(tree.exists('owed.ts')).resolves.toBe(false);
    expect(calls).toEqual({ writeFile: 0, rename: 0 });
  });
});

/* Fix round 2: a rollback undoes what a changeset landed even when the apply or its own-landing read throws. */
describe('a tree write whose changeset throws after it landed, on a checkout only Tau writes', () => {
  it('should roll back a file a changeset landed before its apply threw (fix round 2, fix 1)', async () => {
    const tree = await treeOf({ 'm.ts': 'old\n' });
    const { checkout } = browserLike(tree);
    let thrown = false;
    const throwing = Object.assign(Object.create(checkout) as RevisionFileSystem, {
      apply: async (changeset: Changeset): Promise<ChangesetReceipt> => {
        const receipt = await applyChangesetToProvider(checkout, changeset);
        if (!thrown) {
          thrown = true;
          throw new Error('the authority went away after landing');
        }
        return receipt;
      },
    });

    await expect(
      materializer(throwing)(liveCheckout, new ImmutableRevisionTree([['m.ts', 'new\n']]), {
        before: new ImmutableRevisionTree([['m.ts', 'old\n']]),
      }),
    ).rejects.toThrow('the authority went away after landing');

    await expect(tree.readFile('m.ts', 'utf8')).resolves.toBe('old\n');
  });

  it('should roll back a sibling its changeset applied when the own-landing read fails (fix round 2, fix 2)', async () => {
    /* A resumed tree write: `landed.ts` already holds its file, and its re-read after the refusal fails. */
    const tree = await treeOf({ 'landed.ts': 'landed\n' });
    const { checkout } = browserLike(tree);
    let reads = 0;
    const failing = new Proxy(checkout, {
      get: (target, property) => {
        const value: unknown = Reflect.get(target, property, target);
        if (property !== 'readFile') {
          return value;
        }
        return async (path: string, ...rest: unknown[]) => {
          /* The precondition's read first, then the own-landing re-read. */
          if (path === 'landed.ts' && ++reads === 2) {
            throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
          }
          return (value as (...values: unknown[]) => Promise<unknown>)(path, ...rest);
        };
      },
    });
    const target = new ImmutableRevisionTree([
      ['a.ts', 'a\n'],
      ['landed.ts', 'landed\n'],
    ]);

    await expect(
      materializer(failing)(liveCheckout, target, { before: new ImmutableRevisionTree([]) }),
    ).rejects.toMatchObject({ code: 'EIO' });

    await expect(tree.exists('a.ts')).resolves.toBe(false);
    await expect(tree.readFile('landed.ts', 'utf8')).resolves.toBe('landed\n');
  });
});

/* Fix round 2, fix 3: each write keeps its own record of what it wrote, even when two share one checkout surface. */
describe('two tree writes over one checkout surface', () => {
  it('should roll back what the first wrote although a second began and ended meanwhile (fix round 2, fix 3)', async () => {
    const tree = await treeOf({ 'r.ts': 'old\n' });
    const { checkout } = browserLike(tree);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = false;
    const shared = Object.assign(Object.create(checkout) as RevisionFileSystem, {
      apply: async (changeset: Changeset): Promise<ChangesetReceipt> => {
        /* The first write's first changeset waits until the second write has ended. */
        if (!held && changeset.entries.some((entry) => 'path' in entry && entry.path === 'x.ts')) {
          held = true;
          await gate;
        }
        return applyChangesetToProvider(checkout, changeset);
      },
    });
    const apply = materializer(shared);
    const first = apply(
      liveCheckout,
      new ImmutableRevisionTree([
        ['r.ts', 'new\n'],
        ['x.ts', 'x\n'],
      ]),
      { before: new ImmutableRevisionTree([['r.ts', 'old\n']]) },
    );
    await vi.waitFor(() => {
      expect(held).toBe(true);
    });
    /* A save lands on `r.ts`, so the first write's replacement conflicts after its create lands. */
    await tree.writeFile('r.ts', 'saved\n');
    await apply({ ...liveCheckout, id: exampleCheckoutId('other') }, new ImmutableRevisionTree([['y.ts', 'y\n']]), {
      before: new ImmutableRevisionTree([]),
    });
    release();

    await expect(first).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });
    await expect(tree.exists('x.ts')).resolves.toBe(false);
    await expect(tree.readFile('r.ts', 'utf8')).resolves.toBe('saved\n');
  });
});

/* Fix round 1, fix 1: OPFS and IndexedDB keep no mode, so the capture reads an executable file's mode as the tree's. */
describe.runIf(diskKeepsExecutableBit)('an executable file on a checkout that keeps no mode', () => {
  /* Only Tau writes OPFS and IndexedDB; other programs also write a picked folder, which keeps no mode either. */
  it.each([
    ['only Tau writes', false],
    ['other programs also write', true],
  ])('should replace and remove it where %s, never reading the missing mode as a change', async (_, outsideWriters) => {
    const tree = await treeOf({ 'run.sh': 'echo 1\n', 'tool.sh': 'tool\n', 'kept.ts': 'kept\n' });
    const { checkout } = browserLike(tree, { modes: false, outsideWriters });
    const before = new ImmutableRevisionTree([
      ['kept.ts', 'kept\n'],
      ['run.sh', 'echo 1\n', '100755'],
      ['tool.sh', 'tool\n', '100755'],
    ]);
    const target = new ImmutableRevisionTree([
      ['kept.ts', 'kept\n'],
      ['run.sh', 'echo 2\n', '100755'],
    ]);

    await materializer(checkout)(liveCheckout, target, { before });

    await expect(tree.readFile('run.sh', 'utf8')).resolves.toBe('echo 2\n');
    await expect(tree.exists('tool.sh')).resolves.toBe(false);
  });
});

/* Fix round 1, fix 2: no lock of ours holds a file other programs write, so a read before the write proves nothing. */
describe('a save by another program on a checkout on disk, during a tree write', () => {
  /** The Node tree itself (`externallyEdited`), another program writing `path` just before its first batch. */
  const racing = (tree: NodeFsProvider, path: string): RevisionFileSystem => {
    let written = false;
    const applyBatch = tree.applyBatch.bind(tree);
    return Object.assign(Object.create(tree) as RevisionFileSystem, {
      applyBatch: async (entries: readonly BatchEntry[], options?: BatchOptions): Promise<BatchReceipt[]> => {
        if (!written) {
          written = true;
          await fs.writeFile(join(tree.root, path), 'another program’s save\n');
        }
        return applyBatch(entries, options);
      },
    });
  };

  it('should keep the save over a file the write replaces, and stop with a checkout conflict', async () => {
    const tree = await treeOf({ 'main.ts': 'old\n' });
    const before = new ImmutableRevisionTree([['main.ts', 'old\n']]);

    await expect(
      materializer(racing(tree, 'main.ts'))(liveCheckout, new ImmutableRevisionTree([['main.ts', 'new\n']]), {
        before,
      }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });

    await expect(tree.readFile('main.ts', 'utf8')).resolves.toBe('another program’s save\n');
  });

  it('should keep the save over a file the write removes, and stop with a checkout conflict', async () => {
    const tree = await treeOf({ 'gone.ts': 'old\n', 'kept.ts': 'kept\n' });
    const before = new ImmutableRevisionTree([
      ['gone.ts', 'old\n'],
      ['kept.ts', 'kept\n'],
    ]);

    await expect(
      materializer(racing(tree, 'gone.ts'))(liveCheckout, new ImmutableRevisionTree([['kept.ts', 'kept\n']]), {
        before,
      }),
    ).rejects.toMatchObject({ code: 'CHECKOUT_CONFLICT' });

    await expect(tree.readFile('gone.ts', 'utf8')).resolves.toBe('another program’s save\n');
  });
});
