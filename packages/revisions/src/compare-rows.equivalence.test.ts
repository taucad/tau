/**
 * The revisions half of E1b's equivalence oracle: over random checkouts — nested directories, ignore rules and
 * unversioned paths, inherited modes, attributes that do and do not track large objects, a head that held content as
 * a blob or as its pointer, pointer-sized files and real pointers, and files over the large-object threshold — the
 * tree id from the rows' ids equals the full walk's: a capture, the clean step and the checkout's tree-id memo, as
 * `checkoutTreeId(captureOpened(...))` reaches it. Ids a row lacks are measured and bytes are read only where the
 * derivation names them, and it never reads a file the walk would leave out.
 */
import type { FileMode, TrustedEntry } from '@taucad/filesystem';
import { createMemoryProvider } from '@taucad/filesystem/backend';
import type { Arbitrary } from 'fast-check';
import { assert, asyncProperty, boolean, constantFrom, nat, record, subarray, uniqueArray } from 'fast-check';
import { describe, expect, it } from 'vitest';

import { captureRevisionTree } from '#algorithms/revision-capture.js';
import { treeIdFromEntries } from '#compare-rows.js';
import type { EntryTreeRules } from '#compare-rows.js';
import { coveredByIgnoreListing } from '#git-ignore.js';
import { cleanLargeObjects, largeObjectBasisOf, lfsPointerFor, mayBeLfsPointerSize } from '#lfs.js';
import { digestHex } from '#object-hash.js';
import { blobOid, createTreeIdMemo } from '#tree-id-memo.js';
import {
  generatedGitattributesContent,
  isAttributesPath,
  largeObjectThresholdBytes,
  tauRevisionPolicy,
} from '#workspace-config.js';

const lfsLine = 'filter=lfs diff=lfs merge=lfs -text';
const directories = ['', 'src', 'src/lib', 'assets', 'assets/Deep', 'b', 'node_modules/x', '.tau', 'docs'] as const;
const names = [
  'a.ts',
  'b-c',
  'b.c',
  'b0',
  'part.stl',
  'Part.STL',
  'mesh.glb',
  'notes.md',
  'data.bin',
  'DATA.BIN',
  'Mesh.GLB',
  'b[1].bin',
  '.a.ts.tau-staged.12345678-1234-1234-1234-123456789abc.tmp',
] as const;
type Kind = 'text' | 'pointer-sized' | 'pointer' | 'large' | 'empty';
const kinds: readonly Kind[] = ['text', 'text', 'text', 'pointer-sized', 'pointer', 'large', 'empty'];
const attributeChoices = [
  undefined,
  'tau',
  'tau-with-line',
  /* An older build's unescaped per-path line: new content under it rewrites the block. */
  'legacy',
  `*.bin ${lfsLine}\n`,
  `*.stl -filter\n*.bin ${lfsLine}\n`,
] as const;

const contentOf = (kind: Kind, seed: number): Uint8Array<ArrayBuffer> => {
  switch (kind) {
    case 'text': {
      return new TextEncoder().encode(`export const value = ${String(seed)};\n`);
    }
    case 'pointer-sized': {
      return new Uint8Array(130).fill(seed % 251);
    }
    case 'pointer': {
      return lfsPointerFor(new Uint8Array(16).fill(seed % 251)).bytes;
    }
    case 'large': {
      return new Uint8Array(largeObjectThresholdBytes + (seed % 7)).fill(seed % 251);
    }
    case 'empty': {
      return new Uint8Array();
    }
  }
};

const fileArbitrary = record({
  directory: constantFrom(...directories),
  name: constantFrom(...names),
  kind: constantFrom(...kinds),
  seed: nat(10_000),
  /* What the head held here: nothing, this content as a blob or as its pointer, or something else. */
  head: constantFrom('none', 'none', 'blob', 'pointer', 'other'),
  executable: boolean(),
  /* Which ids its row carries: a writer may know one, a measure knows both. */
  ids: constantFrom('both', 'both', 'both', 'blobOid', 'sha256'),
});

const checkoutArbitrary = record({
  files: uniqueArray(fileArbitrary, {
    minLength: 1,
    maxLength: 14,
    selector: ({ directory, name }) => `${directory}/${name}`,
  }),
  rootAttributes: constantFrom(...attributeChoices),
  nestedAttributes: boolean(),
  ignored: subarray(['docs/', 'src/lib/', 'a.ts', 'assets/Deep/mesh.glb']),
  largeObjects: boolean(),
  ignoreCase: boolean(),
  /* At most one large file per checkout: each is a mebibyte to hash on both legs. */
  allowLarge: boolean(),
});

type Checkout = typeof checkoutArbitrary extends Arbitrary<infer Value> ? Value : never;

const attributesText = (choice: NonNullable<(typeof attributeChoices)[number]>): string => {
  if (choice === 'tau') {
    return generatedGitattributesContent(undefined);
  }
  if (choice === 'legacy') {
    return generatedGitattributesContent(undefined, ['b[1].bin']).replace(String.raw`/b\[1]`, '/b[1]');
  }
  return choice === 'tau-with-line' ? generatedGitattributesContent(undefined, ['b.c']) : choice;
};

/* The checkout's files as written, the head's modes and blobs, and which ids each row carries. */
const layOut = (checkout: Checkout) => {
  const written = new Map<string, Uint8Array<ArrayBuffer>>();
  let large = 0;
  const headModes = new Map<string, FileMode>();
  const headBlobs: Array<{ path: string; oid: string }> = [];
  const rowIds = new Map<string, string>();
  for (const file of checkout.files) {
    const path = file.directory === '' ? file.name : `${file.directory}/${file.name}`;
    const kind = file.kind === 'large' && (!checkout.allowLarge || large > 0) ? 'text' : file.kind;
    large += kind === 'large' ? 1 : 0;
    const content = contentOf(kind, file.seed);
    written.set(path, content);
    if (file.executable) {
      headModes.set(path, '100755');
    }
    if (file.head !== 'none') {
      const oid =
        file.head === 'blob'
          ? blobOid(content, 'sha1')
          : file.head === 'pointer'
            ? blobOid(lfsPointerFor(content).bytes, 'sha1')
            : 'f'.repeat(40);
      headBlobs.push({ path, oid });
    }
    rowIds.set(path, file.ids);
  }
  if (checkout.rootAttributes !== undefined) {
    written.set('.gitattributes', new TextEncoder().encode(attributesText(checkout.rootAttributes)));
  }
  if (checkout.nestedAttributes) {
    written.set('assets/.gitattributes', new TextEncoder().encode(`*.glb ${lfsLine}\n*.stl -filter\n`));
  }
  return { written, headModes, headBlobs, rowIds };
};

describe('the tree id from rows against the full walk', () => {
  it('should equal the capture’s tree id over random checkouts', async () => {
    await assert(
      asyncProperty(checkoutArbitrary, async (checkout) => {
        const filesystem = await createMemoryProvider();
        const { written, headModes, headBlobs, rowIds } = layOut(checkout);
        await Promise.all([...written].map(async ([path, content]) => filesystem.writeFile(path, content)));

        /* The capture's own exclusion: what the registry does not version, and what Git ignores, at any depth. */
        const listing = new Set(checkout.ignored);
        const exclude = (path: string): boolean =>
          !tauRevisionPolicy.policy.classify(path).versioned || coveredByIgnoreListing(listing, path);
        const inheritedMode = (path: string): FileMode | undefined => headModes.get(path);
        const basis = headBlobs.length === 0 ? undefined : largeObjectBasisOf('sha1', headBlobs);
        const clean = { basis, ignoreCase: checkout.ignoreCase };

        const captured = await captureRevisionTree(filesystem, {
          exclude,
          inheritedMode,
        });
        const recorded = checkout.largeObjects ? cleanLargeObjects(captured, clean).tree : captured;
        const expected = createTreeIdMemo().treeId(recorded, 'sha1');

        /* Every file on disk has a row, left-out ones too: the derivation leaves them out itself. */
        const idsOf = (content: Uint8Array<ArrayBuffer>, which: string): TrustedEntry['ids'] =>
          which === 'blobOid'
            ? { blobOid: blobOid(content, 'sha1') }
            : which === 'sha256'
              ? { sha256: digestHex('sha256', content) }
              : {
                  blobOid: blobOid(content, 'sha1'),
                  sha256: digestHex('sha256', content),
                };
        let trusted: TrustedEntry[] = [...written].map(([path, content]) => ({
          path,
          size: content.byteLength,
          mtimeMs: 0,
          version: 1,
          ids: idsOf(content, rowIds.get(path) ?? 'both'),
        }));
        const held = new Map<string, Uint8Array<ArrayBuffer>>();
        const rules: EntryTreeRules = {
          format: 'sha1',
          exclude,
          inheritedMode,
          ...(checkout.largeObjects ? { largeObjects: clean } : {}),
        };
        const memo = createTreeIdMemo();
        /* One answer names what the ids need; the attributes it then reads can name one more round of it. */
        for (let round = 0; round < 3; round += 1) {
          const answer = treeIdFromEntries(
            { answer: { epoch: 1, version: 1, trusted, untrusted: [] }, held },
            rules,
            memo,
          );
          if (answer.treeId !== undefined) {
            expect(answer.treeId).toBe(expected);
            return;
          }
          /* It names only versioned files, and asks for bytes only of an attributes file or a possible pointer. */
          for (const path of [...answer.mustMeasure, ...answer.mustRead]) {
            expect(captured.has(path)).toBe(true);
          }
          for (const path of answer.mustRead) {
            expect(isAttributesPath(path) || mayBeLfsPointerSize(written.get(path)!.byteLength)).toBe(true);
            held.set(path, written.get(path)!);
          }
          /* A measure returns both ids (ruling 20). */
          const measured = new Set(answer.mustMeasure);
          trusted = trusted.map((entry) =>
            measured.has(entry.path) ? { ...entry, ids: idsOf(written.get(entry.path)!, 'both') } : entry,
          );
        }
        expect.fail('The derivation did not settle after measuring and reading what it named.');
      }),
      { numRuns: 150 },
    );
    /* A hundred and fifty checkouts, some with a mebibyte file hashed on both legs: the budget is the property's. */
  }, 120_000);
});
