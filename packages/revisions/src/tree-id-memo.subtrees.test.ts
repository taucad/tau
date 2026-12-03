/**
 * HL-M (ruling 30): every subtree id of the tree the memo builds from blob ids alone is the id git, and this store's
 * writer, give that directory. A head listing is pruned by these ids, so one that differed from the stored encoding
 * would only cost reads; one ordered wrongly would match nothing. Checked against an independent encoding (git's
 * order, a directory sorting as `name/`, hashed with `node:crypto`) and against the bytes the store's writer stores under each id (`writeTreeObject`).
 */
import { createHash } from 'node:crypto';
import { array, assert, asyncProperty, constantFrom, nat, record, uniqueArray } from 'fast-check';
import { describe, expect, it } from 'vitest';

import { subtreeIdsOf } from '#compare-rows.js';
import { digestHex } from '#object-hash.js';
import { writeTreeObject } from '#object-store/tree-codec.js';
import { createTreeIdMemo } from '#tree-id-memo.js';
import type { TreeEntryId, TreeObject } from '#tree-id-memo.js';

/* Names whose git order differs from a plain sort once a directory sorts as `name/`: `b-c` < `b.c` < `b/` < `b0`. */
const segments = ['b', 'b-c', 'b.c', 'b0', 'a', 'é', 'z.ts'] as const;

const filesArbitrary = uniqueArray(
  record({
    path: array(constantFrom(...segments), { minLength: 1, maxLength: 4 }).map((parts) => parts.join('/')),
    seed: nat(1000),
    executable: constantFrom(false, false, true),
  }),
  { minLength: 1, maxLength: 24, selector: ({ path }) => path },
).map((files) => {
  /* A file and a directory of one name cannot both be: keep the first that claims it. */
  const kept: typeof files = [];
  for (const file of files) {
    const clash = kept.some(
      ({ path }) => path.startsWith(`${file.path}/`) || file.path.startsWith(`${path}/`) || path === file.path,
    );
    if (!clash) {
      kept.push(file);
    }
  }
  return new Map<string, TreeEntryId>(
    kept.map(({ path, seed, executable }) => [
      path,
      {
        mode: executable ? '100755' : '100644',
        oid: createHash('sha1').update(String(seed)).digest('hex'),
      },
    ]),
  );
});

/* Git's tree ids, independently: every directory's id by its path, `''` the root. */
const referenceIds = (files: ReadonlyMap<string, TreeEntryId>): Map<string, string> => {
  const ids = new Map<string, string>();
  const hash = (prefix: string): string => {
    const names = new Map<string, Readonly<{ mode: string; oid: string; directory: boolean }>>();
    for (const [path, entry] of files) {
      const rest = prefix === '' ? path : path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : undefined;
      if (rest === undefined) {
        continue;
      }
      const [name, ...deeper] = rest.split('/');
      if (deeper.length === 0) {
        names.set(name!, { ...entry, directory: false });
      } else if (!names.has(name!)) {
        const child = prefix === '' ? name! : `${prefix}/${name!}`;
        names.set(name!, { mode: '40000', oid: hash(child), directory: true });
      }
    }
    const sorted = [...names].toSorted(([left, a], [right, b]) =>
      Buffer.compare(Buffer.from(a.directory ? `${left}/` : left), Buffer.from(b.directory ? `${right}/` : right)),
    );
    const body = Buffer.concat(
      sorted.map(([name, { mode, oid }]) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(oid, 'hex')])),
    );
    const oid = createHash('sha1')
      .update(Buffer.concat([Buffer.from(`tree ${String(body.length)}\0`), body]))
      .digest('hex');
    ids.set(prefix, oid);
    return oid;
  };
  hash('');
  return ids;
};

/* Every tree object of a graph, each hashed as the store's writer encodes it. */
const storedIds = async (root: TreeObject): Promise<Array<readonly [string, string]>> => {
  const pairs: Array<readonly [string, string]> = [];
  /* The writer's own object, as it hands it to the store. */
  const objects = {
    writeLoose: async (written: ReadonlyArray<Readonly<{ oid?: string; data: Uint8Array<ArrayBuffer> }>>) => {
      for (const { oid, data } of written) {
        const framed = new Uint8Array([...new TextEncoder().encode(`tree ${String(data.length)}\0`), ...data]);
        pairs.push([oid!, digestHex('sha1', framed)]);
      }
      return [];
    },
  };
  const visit = async (tree: TreeObject): Promise<void> => {
    await writeTreeObject(objects as unknown as Parameters<typeof writeTreeObject>[0], tree);
    for (const entry of tree.entries) {
      if (entry.type === 'tree') {
        // oxlint-disable-next-line no-await-in-loop -- one tree at a time, in the graph's order.
        await visit(entry.tree);
      }
    }
  };
  await visit(root);
  return pairs;
};

describe('the subtree ids of a tree from blob ids', () => {
  it('should equal git’s id for every directory, and what the store’s encoding hashes to', async () => {
    await assert(
      asyncProperty(filesArbitrary, async (files) => {
        const root = createTreeIdMemo().treeObjectOfEntries(files, 'sha1');
        expect(subtreeIdsOf(root)).toEqual(referenceIds(files));
        for (const [oid, stored] of await storedIds(root)) {
          expect(stored).toBe(oid);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('should answer the same subtree ids through a memo that hashed another tree first', () => {
    const memo = createTreeIdMemo();
    const oid = (seed: string) => createHash('sha1').update(seed).digest('hex');
    const first = new Map<string, TreeEntryId>([
      ['b/x', { mode: '100644', oid: oid('1') }],
      ['b.c', { mode: '100644', oid: oid('2') }],
    ]);
    const second = new Map<string, TreeEntryId>([...first, ['b/y', { mode: '100755', oid: oid('3') }]]);
    memo.treeObjectOfEntries(first, 'sha1');

    expect(subtreeIdsOf(memo.treeObjectOfEntries(second, 'sha1'))).toEqual(referenceIds(second));
    expect(memo.treeIdOfEntries(second, 'sha1')).toBe(referenceIds(second).get(''));
  });
});
