/**
 * HL-M (ruling 30): `listTreeExcept` over random heads and random candidates. The pruned listing, with the
 * candidate's own entries under each directory it found equal, is exactly `listTree`'s; it reads no tree when the
 * candidate's root is the head's, and at most the trees on one changed file's path otherwise. A candidate that is
 * wrong anywhere costs reads there and never changes the listing.
 */
import { MemoryProvider } from '@taucad/filesystem/backend';
import { array, assert, asyncProperty, boolean, constantFrom, nat, record, uniqueArray } from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';

import { ImmutableRevisionTree, revisionId } from '#algorithms/index.js';
import { mergedListing, subtreeIdsOf } from '#compare-rows.js';
import { createIsomorphicGitRevisionPort } from '#isomorphic-git-adapter.js';
import type { RevisionTreeListing } from '#revision-port.js';
import { recordedBy } from '#test/identity.js';
import { blobOid, createTreeIdMemo } from '#tree-id-memo.js';
import type { TreeEntryId, TreeObject } from '#tree-id-memo.js';
import type { ObjectStore } from '#object-store/object-store.js';
import { writeTreeObject } from '#object-store/tree-codec.js';

const encoder = new TextEncoder();
const provenance = {
  source: 'user',
  ...recordedBy('hl-listing-test'),
  createdAt: 1_756_742_400_000,
} as const;
const providers: MemoryProvider[] = [];

afterEach(() => {
  for (const provider of providers.splice(0)) {
    provider.dispose();
  }
});

const segments = ['b', 'b-c', 'b.c', 'b0', 'src', 'é'] as const;

const fileArbitrary = record({
  path: array(constantFrom(...segments), { minLength: 1, maxLength: 4 }).map((parts) => parts.join('/')),
  seed: nat(50),
  executable: constantFrom(false, false, false, true),
  /* What the candidate holds here: the head's file, other content, nothing, or the head's id under the wrong mode. */
  candidate: constantFrom('same', 'same', 'same', 'same', 'changed', 'absent'),
});

const caseArbitrary = record({
  files: uniqueArray(fileArbitrary, {
    minLength: 1,
    maxLength: 20,
    selector: ({ path }) => path,
  }),
  /* Files only the candidate holds: an untracked or ignored file, or a new one. */
  extra: uniqueArray(array(constantFrom(...segments), { minLength: 1, maxLength: 3 }), {
    maxLength: 3,
    selector: (parts) => parts.join('/'),
  }).map((paths) => paths.map((parts) => `${parts.join('/')}.new`)),
  /* A fault no real candidate has: a directory's files under another directory of the head's name. */
  renamed: boolean(),
});

/* Drop a file that is also another file's directory: no tree holds both. */
const withoutClashes = <File extends Readonly<{ path: string }>>(files: readonly File[]): File[] => {
  const kept: File[] = [];
  for (const file of files) {
    if (!kept.some(({ path }) => path.startsWith(`${file.path}/`) || file.path.startsWith(`${path}/`))) {
      kept.push(file);
    }
  }
  return kept;
};

const contentOf = (seed: number) => encoder.encode(`export const value = ${String(seed)};\n`);

/* A store whose head holds these files, its object reads counted. */
const storeWith = async (files: ReadonlyArray<Readonly<{ path: string; seed: number; executable: boolean }>>) => {
  const filesystem = new MemoryProvider();
  providers.push(filesystem);
  /* Every object file read, counted beside the port's own `treesRead`. */
  const objectReads = { count: 0 };
  const counted = new Proxy(filesystem, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') {
        return value;
      }
      return (...values: unknown[]): unknown => {
        if (property === 'readFile' && typeof values[0] === 'string' && values[0].startsWith('.git/objects/')) {
          objectReads.count += 1;
        }
        return (value as (...values: unknown[]) => unknown).apply(target, values);
      };
    },
  });
  const port = createIsomorphicGitRevisionPort({ filesystem: counted });
  await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
  const receipt = await port.writeRevision({
    parents: [],
    tree: new ImmutableRevisionTree(
      files.map(({ path, seed, executable }) => [path, contentOf(seed), executable ? '100755' : '100644']),
    ),
    provenance,
    summary: { generated: 'Head' },
  });
  return { port, head: revisionId(receipt.commitId), objectReads };
};

const asRows = (listing: Iterable<RevisionTreeListing>) =>
  [...listing].map(({ path, oid, mode }) => ({ path, oid, mode })).toSorted((a, b) => (a.path < b.path ? -1 : 1));

describe('a head listing pruned by subtree id', () => {
  it('should equal the full listing over random heads and candidates, reading only the trees that differ', async () => {
    await assert(
      asyncProperty(caseArbitrary, async (drawn) => {
        const files = withoutClashes(drawn.files);
        const { port, head, objectReads } = await storeWith(files);
        const candidate = new Map<string, TreeEntryId>();
        for (const file of files) {
          if (file.candidate !== 'absent') {
            const seed = file.candidate === 'changed' ? file.seed + 1000 : file.seed;
            candidate.set(file.path, {
              mode: '100644',
              oid: blobOid(contentOf(seed), 'sha1'),
            });
          }
        }
        for (const path of withoutClashes([...files, ...drawn.extra.map((extra) => ({ path: extra }))]).flatMap(
          ({ path }) => (path.endsWith('.new') ? [path] : []),
        )) {
          candidate.set(path, {
            mode: '100644',
            oid: blobOid(contentOf(7), 'sha1'),
          });
        }
        const known = subtreeIdsOf(createTreeIdMemo().treeObjectOfEntries(candidate, 'sha1'));
        if (drawn.renamed) {
          /* Every id under another directory's name: equal names prove nothing, only equal ids do. */
          const ids = [...known.values()];
          for (const [index, directory] of [...known.keys()].entries()) {
            known.set(directory, ids[(index + 1) % ids.length]!);
          }
        }

        objectReads.count = 0;
        const pruned = await port.listTreeExcept!(head, known);
        /* The commit, then the trees it says it read. */
        expect(objectReads.count).toBe(1 + pruned!.treesRead);
        const full = await port.listTree!(head);

        expect(asRows(mergedListing(candidate, pruned!).values())).toEqual(asRows(full!));
        /* Reads, counted from the head's own ids: each tree whose id and every ancestor's id the candidate lacks. */
        const headIds = subtreeIdsOf(
          createTreeIdMemo().treeObjectOfEntries(
            new Map(full!.map(({ path, oid, mode }) => [path, { oid, mode }])),
            'sha1',
          ),
        );
        const differs = (directory: string): boolean => known.get(directory) !== headIds.get(directory);
        const read = [...headIds.keys()].filter((directory) => {
          const parts = directory === '' ? [] : directory.split('/');
          return parts.every((_, at) => differs(parts.slice(0, at + 1).join('/'))) && differs('');
        });
        expect(pruned!.treesRead).toBe(read.length);
        expect(pruned!.same.toSorted()).toEqual(
          [...headIds.keys()]
            .filter(
              (directory) =>
                !differs(directory) && (directory === '' || read.includes(directory.split('/').slice(0, -1).join('/'))),
            )
            .toSorted(),
        );
      }),
      { numRuns: 120 },
    );
  }, 120_000);

  it('should read no tree object when the candidate’s root is the head’s', async () => {
    const files = [
      { path: 'main.ts', seed: 1, executable: false },
      { path: 'src/part.ts', seed: 2, executable: false },
      { path: 'src/lib/deep/a.ts', seed: 3, executable: false },
    ];
    const { port, head, objectReads } = await storeWith(files);
    const candidate = new Map(
      files.map(({ path, seed }) => [path, { mode: '100644', oid: blobOid(contentOf(seed), 'sha1') }] as const),
    );
    const known = subtreeIdsOf(createTreeIdMemo().treeObjectOfEntries(candidate, 'sha1'));
    objectReads.count = 0;

    const pruned = await port.listTreeExcept!(head, known);

    expect(pruned).toEqual({ entries: [], same: [''], treesRead: 0 });
    /* The commit alone. */
    expect(objectReads.count).toBe(1);
    expect(asRows(mergedListing(candidate, pruned!).values())).toEqual(asRows((await port.listTree!(head))!));
  });

  it('should read at most the trees on one changed file’s path, depth plus one', async () => {
    const files = [
      { path: 'main.ts', seed: 1, executable: false },
      { path: 'a/x.ts', seed: 2, executable: false },
      { path: 'src/part.ts', seed: 3, executable: false },
      { path: 'src/lib/deep/a.ts', seed: 4, executable: false },
      { path: 'src/lib/deep/b.ts', seed: 5, executable: false },
      { path: 'src/lib/other/c.ts', seed: 6, executable: false },
    ];
    const { port, head } = await storeWith(files);
    for (const changed of files) {
      const candidate = new Map(
        files.map(
          ({ path, seed }) =>
            [
              path,
              {
                mode: '100644',
                oid: blobOid(contentOf(path === changed.path ? seed + 100 : seed), 'sha1'),
              },
            ] as const,
        ),
      );
      const known = subtreeIdsOf(createTreeIdMemo().treeObjectOfEntries(candidate, 'sha1'));

      // oxlint-disable-next-line no-await-in-loop -- one listing per changed file, each checked on its own.
      const pruned = (await port.listTreeExcept!(head, known))!;

      const depth = changed.path.split('/').length - 1;
      expect(pruned.treesRead).toBe(depth + 1);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      expect(asRows(mergedListing(candidate, pruned).values())).toEqual(asRows((await port.listTree!(head))!));
    }
  });

  it('should never hide a symlink or a gitlink behind an equal tree id, and list neither', async () => {
    const filesystem = new MemoryProvider();
    providers.push(filesystem);
    let objects: ObjectStore | undefined;
    const port = createIsomorphicGitRevisionPort({
      filesystem,
      onObjectStore: (store) => {
        objects = store;
      },
    });
    await port.init({ author: { name: 'Tau', email: 'noreply@tau.new' } });
    const written = await port.writeRevision({
      parents: [],
      tree: new ImmutableRevisionTree([['main.ts', contentOf(1)]]),
      provenance,
      summary: { generated: 'Head' },
    });
    /* A head no writer of this store makes: `src/link` a symlink to `part.ts`, `vendor/lib` a submodule. */
    const blob = (seed: number) => blobOid(contentOf(seed), 'sha1');
    const linkTarget = blobOid(encoder.encode('part.ts'), 'sha1');
    const headFiles = new Map<string, TreeEntryId>([
      ['main.ts', { mode: '100644', oid: blob(1) }],
      ['src/part.ts', { mode: '100644', oid: blob(2) }],
      ['src/link', { mode: '120000', oid: linkTarget }],
      ['vendor/lib', { mode: '160000', oid: blob(3) }],
      ['vendor/README.md', { mode: '100644', oid: blob(4) }],
    ]);
    const tree = createTreeIdMemo().treeObjectOfEntries(headFiles, 'sha1');
    const store = async (object: TreeObject): Promise<void> => {
      for (const entry of object.entries) {
        if (entry.type === 'tree') {
          // oxlint-disable-next-line no-await-in-loop -- children first, as the writer stores them.
          await store(entry.tree);
        }
      }
      await writeTreeObject(objects!, object);
    };
    await store(tree);
    const commit = (await objects!.read(written.commitId))!;
    const body = new TextDecoder().decode(commit.data).replace(/^tree [0-9a-f]{40}/u, `tree ${tree.oid}`);
    const [headId] = await objects!.writeLoose([{ type: 'commit', data: encoder.encode(body) }]);
    const head = revisionId(headId!);
    const full = asRows((await port.listTree!(head))!);
    expect(full.map(({ path }) => path)).toEqual(['main.ts', 'src/part.ts', 'vendor/README.md']);

    /* What rows give: `src/link` a regular file of the same bytes, no submodule. Both trees differ, and are read. */
    const fromRows = new Map<string, TreeEntryId>([
      ['main.ts', { mode: '100644', oid: blob(1) }],
      ['src/part.ts', { mode: '100644', oid: blob(2) }],
      ['src/link', { mode: '100644', oid: linkTarget }],
      ['vendor/README.md', { mode: '100644', oid: blob(4) }],
    ]);
    const read = (await port.listTreeExcept!(
      head,
      subtreeIdsOf(createTreeIdMemo().treeObjectOfEntries(fromRows, 'sha1')),
    ))!;
    expect(read).toMatchObject({ same: [], treesRead: 3 });
    expect(asRows(mergedListing(fromRows, read).values())).toEqual(full);

    /* A candidate holding the head's very entries prunes everything, and the merge still lists only checkout files. */
    const exact = (await port.listTreeExcept!(head, subtreeIdsOf(tree)))!;
    expect(exact).toEqual({ entries: [], same: [''], treesRead: 0 });
    expect(asRows(mergedListing(headFiles, exact).values())).toEqual(full);
  });

  it('should answer undefined for a revision the store does not hold', async () => {
    const { port } = await storeWith([{ path: 'main.ts', seed: 1, executable: false }]);

    await expect(port.listTreeExcept!(revisionId('0'.repeat(40)), new Map())).resolves.toBeUndefined();
  });
});
