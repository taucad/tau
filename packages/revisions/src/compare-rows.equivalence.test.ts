/**
 * The revisions half of E1b's equivalence oracle: over random checkouts — nested directories, ignore rules and
 * unversioned paths, inherited modes, attributes that do and do not track large objects, a head that held content as
 * a blob or as its pointer (up to two parents, each holding its own id), pointer-sized files and real pointers, files
 * over the large-object threshold and one byte under it, Unicode names in both normal forms, untrusted paths measured
 * (one of them gone), and SHA-1 and SHA-256 stores — the
 * tree id from the rows' ids equals the full walk's: a capture, the clean step and the checkout's tree-id memo, as
 * `checkoutTreeId(captureOpened(...))` reaches it. Ids a row lacks are measured and bytes are read only where the
 * derivation names them, and it never reads a file the walk would leave out.
 */
import type { FileMode, MeasuredFile, TrustAnswer, TrustedEntry } from '@taucad/filesystem';
import { createMemoryProvider } from '@taucad/filesystem/backend';
import type { Arbitrary } from 'fast-check';
import { array, assert, asyncProperty, boolean, constantFrom, nat, record, subarray, uniqueArray } from 'fast-check';
import { describe, expect, it } from 'vitest';

import { captureRevisionTree } from '#algorithms/revision-capture.js';
import { treeIdFromEntries } from '#compare-rows.js';
import type { EntryTreeRules } from '#compare-rows.js';
import { coveredByIgnoreListing } from '#git-ignore.js';
import { cleanLargeObjects, largeObjectBasisOf, lfsPointerFor, mayBeLfsPointerSize } from '#lfs.js';
import { digestHex } from '#object-hash.js';
import type { ObjectFormat } from '#object-hash.js';
import { blobOid, createTreeIdMemo } from '#tree-id-memo.js';
import {
  generatedGitattributesContent,
  isAttributesPath,
  largeObjectThresholdBytes,
  tauRevisionPolicy,
} from '#workspace-config.js';

const lfsLine = 'filter=lfs diff=lfs merge=lfs -text';
const directories = [
  '',
  'src',
  'src/lib',
  'assets',
  'assets/Deep',
  'b',
  'node_modules/x',
  '.tau',
  'docs',
  'd\u00E9',
] as const;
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
  /* One name in both Unicode normal forms: two files to Git and to the provider. */
  '\u00E9.txt',
  'e\u0301.txt',
  '.a.ts.tau-staged.12345678-1234-1234-1234-123456789abc.tmp',
] as const;
type Kind = 'text' | 'pointer-sized' | 'pointer' | 'large' | 'under-threshold' | 'empty';
const kinds: readonly Kind[] = [
  'text',
  'text',
  'text',
  'pointer-sized',
  'pointer',
  'large',
  'under-threshold',
  'empty',
];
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
    case 'under-threshold': {
      return new Uint8Array(largeObjectThresholdBytes - 1).fill(seed % 251);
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
  /* What each parent held here, first parent first: this content as a blob or as its pointer, or something else. */
  heads: array(constantFrom('blob', 'pointer', 'other'), { maxLength: 2 }),
  executable: boolean(),
  /* Which ids its row carries: a writer may know one, a measure knows both. */
  ids: constantFrom('both', 'both', 'both', 'blobOid', 'sha256'),
  /* Whether the trust rule trusts its row, or names it for a measure. */
  trusted: constantFrom(true, true, true, false),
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
  format: constantFrom<ObjectFormat>('sha1', 'sha1', 'sha256'),
  /* An untrusted path whose file is gone: its measure finds nothing. */
  gone: boolean(),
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
  const parents: [Array<{ path: string; oid: string }>, Array<{ path: string; oid: string }>] = [[], []];
  const rowIds = new Map<string, string>();
  const untrusted = new Set<string>();
  for (const file of checkout.files) {
    const path = file.directory === '' ? file.name : `${file.directory}/${file.name}`;
    const sizable = file.kind === 'large' || file.kind === 'under-threshold';
    const kind = sizable && (!checkout.allowLarge || large > 0) ? 'text' : file.kind;
    large += kind === file.kind && sizable ? 1 : 0;
    const content = contentOf(kind, file.seed);
    written.set(path, content);
    if (file.executable) {
      headModes.set(path, '100755');
    }
    const { format } = checkout;
    for (const [index, head] of file.heads.entries()) {
      const oid =
        head === 'blob'
          ? blobOid(content, format)
          : head === 'pointer'
            ? blobOid(lfsPointerFor(content).bytes, format)
            : 'f'.repeat(format === 'sha1' ? 40 : 64);
      parents[index]!.push({ path, oid });
    }
    rowIds.set(path, file.ids);
    if (!file.trusted) {
      untrusted.add(path);
    }
  }
  if (checkout.rootAttributes !== undefined) {
    written.set('.gitattributes', new TextEncoder().encode(attributesText(checkout.rootAttributes)));
  }
  if (checkout.nestedAttributes) {
    written.set('assets/.gitattributes', new TextEncoder().encode(`*.glb ${lfsLine}\n*.stl -filter\n`));
  }
  return { written, headModes, parents, rowIds, untrusted };
};

describe('the tree id from rows against the full walk', () => {
  it('should equal the capture’s tree id over random checkouts', async () => {
    await assert(
      asyncProperty(checkoutArbitrary, async (checkout) => {
        const filesystem = await createMemoryProvider();
        const { written, headModes, parents, rowIds, untrusted } = layOut(checkout);
        await Promise.all([...written].map(async ([path, content]) => filesystem.writeFile(path, content)));
        const { format } = checkout;

        /* The capture's own exclusion: what the registry does not version, and what Git ignores, at any depth. */
        const listing = new Set(checkout.ignored);
        const exclude = (path: string): boolean =>
          !tauRevisionPolicy.policy.classify(path).versioned || coveredByIgnoreListing(listing, path);
        const inheritedMode = (path: string): FileMode | undefined => headModes.get(path);
        const basis = parents[0].length === 0 ? undefined : largeObjectBasisOf(format, ...parents);
        const clean = { basis, ignoreCase: checkout.ignoreCase };

        const captured = await captureRevisionTree(filesystem, { exclude, inheritedMode });
        const recorded = checkout.largeObjects ? cleanLargeObjects(captured, clean).tree : captured;
        const expected = createTreeIdMemo().treeId(recorded, format);

        /* Rows hold raw ids: a SHA-1 blob id and the content's SHA-256, whatever the store's format (ruling 3). */
        const idsOf = (content: Uint8Array<ArrayBuffer>, which: string): TrustedEntry['ids'] =>
          which === 'blobOid'
            ? { blobOid: blobOid(content, 'sha1') }
            : which === 'sha256'
              ? { sha256: digestHex('sha256', content) }
              : { blobOid: blobOid(content, 'sha1'), sha256: digestHex('sha256', content) };
        const both = (content: Uint8Array<ArrayBuffer>) => ({
          blobOid: blobOid(content, 'sha1'),
          sha256: digestHex('sha256', content),
        });
        /* Every file on disk has a row, left-out ones too: the derivation leaves them out itself. */
        let trusted: TrustedEntry[] = [...written]
          .filter(([path]) => !untrusted.has(path))
          .map(([path, content]) => ({
            path,
            size: content.byteLength,
            mtimeMs: 0,
            version: 1,
            ids: idsOf(content, rowIds.get(path) ?? 'both'),
          }));
        const distrusted: TrustAnswer['untrusted'] = [...untrusted, ...(checkout.gone ? ['gone.ts'] : [])].map(
          (path) => ({ path, reason: 'stat' }),
        );
        const measured: MeasuredFile[] = [];
        const held = new Map<string, Uint8Array<ArrayBuffer>>();
        const rules: EntryTreeRules = {
          format,
          exclude,
          inheritedMode,
          ...(checkout.largeObjects ? { largeObjects: clean } : {}),
        };
        const memo = createTreeIdMemo();
        /* One answer names what the ids need, measures included; the attributes it then reads can name one more. */
        for (let round = 0; round < 3; round += 1) {
          const answer = treeIdFromEntries(
            { answer: { epoch: 1, version: 1, trusted, untrusted: distrusted }, measured, held },
            rules,
            memo,
          );
          if (answer.treeId !== undefined) {
            expect(answer.treeId).toBe(expected);
            return;
          }
          /* It names only versioned files (or a gone one to measure), and asks for bytes only where ids cannot tell. */
          for (const path of answer.mustMeasure) {
            expect(captured.has(path) || path === 'gone.ts').toBe(true);
          }
          for (const path of answer.mustRead) {
            expect(captured.has(path)).toBe(true);
            if (format === 'sha1') {
              expect(isAttributesPath(path) || mayBeLfsPointerSize(written.get(path)!.byteLength)).toBe(true);
            }
            held.set(path, written.get(path)!);
          }
          /* A measure returns both ids (ruling 20); an untrusted path's measure is passed as a measure. */
          const named = new Set(answer.mustMeasure);
          trusted = trusted.map((entry) =>
            named.has(entry.path) ? { ...entry, ids: both(written.get(entry.path)!) } : entry,
          );
          for (const path of named) {
            if (!trusted.some((entry) => entry.path === path)) {
              const content = written.get(path);
              measured.push(
                content === undefined
                  ? { path, recorded: true }
                  : { path, stat: { size: content.byteLength, mtimeMs: 0 }, ids: both(content), recorded: true },
              );
            }
          }
        }
        expect.fail('The derivation did not settle after measuring and reading what it named.');
      }),
      { numRuns: 150 },
    );
    /* A hundred and fifty checkouts, some with a mebibyte file hashed on both legs: the budget is the property's. */
  }, 120_000);
});
