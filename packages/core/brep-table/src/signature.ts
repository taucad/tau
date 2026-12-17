/* oxlint-disable no-bitwise -- The preimage is a sequence of little-endian u32 words. */
/**
 * The structure signature of face-table-v1.md § 9 (as amended by G2, C6): SHA-256 over an exact preimage of
 * little-endian `u32` words. Test vectors are committed under `fixtures/signature/`.
 */

import { curveType, faceTableFormat, none, recordWords } from '#constants.js';
import { curveHeader, surfaceRecordLength, surfaceU32Words } from '#records.js';
import { sha256Hex } from '#sha256.js';
import type { FaceTable } from '#table.js';

/** The words of one part the preimage reads. */
export type SignaturePart = Readonly<{
  counts: Readonly<{ faces: number; loops: number; curves: number; trimPoles: number; surfaceWords: number }>;
  faces: Uint32Array;
  loops: Uint32Array;
  curves: Uint32Array;
  surfaces: Uint32Array;
}>;

/** Everything the preimage reads. */
export type SignatureInput = Readonly<{
  parts: readonly SignaturePart[];
  /** The `instances` section, 16 words an instance. */
  instances: Uint32Array;
  materialCount: number;
  booleans?: Readonly<{
    trees: ReadonlyArray<Readonly<{ postfix: ArrayLike<number>; replaces: readonly number[] }>>;
    leaves: ReadonlyArray<Readonly<{ instance: number; provenance: 'source' | 'post-boolean' }>>;
  }>;
}>;

const formatTagWords = (): number[] => {
  const tag = new TextEncoder().encode(faceTableFormat);
  const bytes = new Uint8Array(Math.ceil((tag.length + 1) / 4) * 4);
  bytes.set(tag);
  const view = new DataView(bytes.buffer);
  const words: number[] = [];
  for (let offset = 0; offset < bytes.length; offset += 4) {
    words.push(view.getUint32(offset, true));
  }
  return words;
};

const pushPart = (words: number[], part: SignaturePart): void => {
  const { counts } = part;
  words.push(counts.faces, counts.loops, counts.curves, counts.trimPoles, counts.surfaceWords);
  for (let face = 0; face < counts.faces; face++) {
    const base = face * recordWords.face;
    for (const index of [0, 1, 2, 3, 4, 5, 13, 14, 15]) {
      words.push(part.faces[base + index] ?? 0);
    }
  }
  for (let index = 0; index < counts.loops * recordWords.loop; index++) {
    words.push(part.loops[index] ?? 0);
  }
  for (let curve = 0; curve < counts.curves; curve++) {
    const header = part.curves[curve * recordWords.curve] ?? 0;
    words.push(header);
    const { type } = curveHeader(header);
    if (type === curveType.bezier || type === curveType.intersection) {
      words.push(part.curves[curve * recordWords.curve + 1] ?? 0);
    }
  }
  for (let face = 0; face < counts.faces; face++) {
    const kind = part.faces[face * recordWords.face] ?? 0;
    const offset = part.faces[face * recordWords.face + 1] ?? none;
    if (offset === none || surfaceRecordLength(kind, part.surfaces, offset) === undefined) {
      continue;
    }
    for (const index of surfaceU32Words(kind)) {
      words.push(part.surfaces[offset + index] ?? 0);
    }
  }
};

/**
 * The preimage of the structure signature, item by item as face-table-v1.md § 9 lists them.
 *
 * @param input - The table's structure words.
 * @returns The preimage bytes.
 */
export function structurePreimageOf(input: SignatureInput): Uint8Array<ArrayBuffer> {
  const words = formatTagWords();
  const instanceCount = input.instances.length / recordWords.instance;
  words.push(input.parts.length, instanceCount, input.materialCount, input.booleans ? 1 : 0);
  for (const part of input.parts) {
    pushPart(words, part);
  }
  for (let instance = 0; instance < instanceCount; instance++) {
    words.push(
      input.instances[instance * recordWords.instance] ?? 0,
      input.instances[instance * recordWords.instance + 1] ?? 0,
    );
  }
  if (input.booleans) {
    words.push(input.booleans.trees.length);
    for (const tree of input.booleans.trees) {
      words.push(tree.postfix.length);
      for (let index = 0; index < tree.postfix.length; index++) {
        words.push(tree.postfix[index]! >>> 0);
      }
      words.push(tree.replaces.length, ...tree.replaces);
    }
    const leaves = input.booleans.leaves.toSorted((a, b) => a.instance - b.instance);
    for (const leaf of leaves) {
      words.push(leaf.provenance === 'source' ? 0 : 1);
    }
  }
  const bytes = new Uint8Array(words.length * 4);
  const view = new DataView(bytes.buffer);
  for (const [index, word] of words.entries()) {
    view.setUint32(index * 4, word >>> 0, true);
  }
  return bytes;
}

/**
 * The structure signature over a preimage: `sha256:` and 64 lowercase hex digits.
 *
 * @param preimage - The preimage bytes.
 * @returns The signature.
 */
export function signatureOfPreimage(preimage: Uint8Array<ArrayBuffer>): string {
  return `sha256:${sha256Hex(preimage)}`;
}

/**
 * The postfix of every tree in a `booleans` section (face-table-v1.md § 7.3). Trees whose range lies outside the
 * section read as empty.
 *
 * @param words - The section's words.
 * @returns One postfix a tree, as signed words.
 */
export function booleanTreesOf(words: Uint32Array): Int32Array[] {
  const signed = new Int32Array(words.buffer, words.byteOffset, words.length);
  const count = words[0] ?? 0;
  const trees: Int32Array[] = [];
  for (
    let tree = 0;
    tree < count && recordWords.booleanHead + recordWords.booleanTree * (tree + 1) <= words.length;
    tree++
  ) {
    const offset = words[recordWords.booleanHead + recordWords.booleanTree * tree]!;
    const length = words[recordWords.booleanHead + recordWords.booleanTree * tree + 1]!;
    trees.push(offset + length <= words.length ? signed.slice(offset, offset + length) : new Int32Array(0));
  }
  return trees;
}

/**
 * Collects the words a table's signature reads.
 *
 * @param table - The table.
 * @returns The signature input.
 */
export function signatureInputOf(table: FaceTable): SignatureInput {
  const { header } = table;
  const booleans = header.booleans;
  const trees = booleans ? booleanTreesOf(table.words(-1, 'booleans')) : [];
  return {
    parts: header.parts.map((part, index) => ({
      counts: part.counts,
      faces: table.words(index, 'faces'),
      loops: table.words(index, 'loops'),
      curves: table.words(index, 'curves'),
      surfaces: table.words(index, 'surfaces'),
    })),
    instances: table.words(-1, 'instances'),
    materialCount: table.words(-1, 'materials').length / recordWords.material,
    ...(booleans
      ? {
          booleans: {
            trees: trees.map((postfix, index) => ({ postfix, replaces: booleans.trees[index]?.replaces ?? [] })),
            leaves: booleans.leaves,
          },
        }
      : {}),
  };
}

/**
 * The preimage of a table's structure signature (face-table-v1.md § 9): the bytes the digest is taken over.
 *
 * @param table - The table.
 * @returns The preimage bytes.
 * @public
 */
export function structurePreimage(table: FaceTable): Uint8Array<ArrayBuffer> {
  return structurePreimageOf(signatureInputOf(table));
}

/**
 * The structure signature of face-table-v1.md § 9: `sha256:` and 64 lowercase hex digits. Equal signatures mean equal
 * counts, kinds, offsets, flags, curve types, degrees, loop layout, instance layout and boolean trees (T1).
 *
 * @param table - The table.
 * @returns The signature.
 * @public
 */
export function structureSignature(table: FaceTable): string {
  return signatureOfPreimage(structurePreimage(table));
}
