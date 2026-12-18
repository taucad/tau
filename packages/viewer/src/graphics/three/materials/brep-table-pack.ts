/* oxlint-disable no-bitwise -- Face flags, curve headers and instance flags are bit fields. */
/**
 * The BRep table presenter's host packer (BRep WGSL blueprint, work package W40): reads a `brep-table` artifact's
 * bytes once, validates them once on load (PA-1 § 6: every consumer that reads sections validates once per content,
 * not strict), and packs the two storage blocks the static programs read (`brep-table-wgsl.ts`):
 *
 * - the table's `surface` block, copied unchanged into a word array with room to grow;
 * - the host block: a header, one draw for each face a program draws, and each instance's transform and inverse.
 *
 * A refusal names `BREP_TABLE_INVALID` and the first issue's code; the mesh view stays (PA-1 § 6).
 */

import { curveType, faceKind, faceTableMagic, readFaceTable } from '@taucad/brep-table-core';
import type { ContractIssue, FaceTable, TableIssueCode, hostTableIssueCodes } from '@taucad/brep-table-core';

import {
  brepHostDrawWords,
  brepHostHeaderWords,
  brepHostTransformWords,
} from '#graphics/three/materials/brep-table-wgsl.js';

/**
 * A finding that refuses a table: a validator code, or a host code of `hostTableIssueCodes`.
 *
 * @public
 */
export type BrepTableIssue = ContractIssue<TableIssueCode | (typeof hostTableIssueCodes)[number]>;

/** Face kinds the analytic proxy program draws: plane, cylinder, cone, sphere, torus. */
const analyticKinds: ReadonlySet<number> = new Set([
  faceKind.plane,
  faceKind.cylinder,
  faceKind.cone,
  faceKind.sphere,
  faceKind.torus,
]);

/** Record sizes in words (face-table-v1.md §§ 5.1, 5.5, 7.1). */
const recordWords = { face: 16, curve: 8, instance: 16 } as const;

/** Instance flag bits (face-table-v1.md § 7.1): hidden, operand. */
const hiddenInstance = 1;
const operandInstance = 2;

/**
 * Why a table is not presented. `detail` is the first issue's code (a `TABLE_` code, or a host code of
 * `hostTableIssueCodes`), as PA-1 § 6 rules.
 *
 * @public
 */
export type BrepTableRefusal = Readonly<{
  code: 'BREP_TABLE_INVALID';
  detail: string;
  message: string;
  issues: readonly BrepTableIssue[];
}>;

/**
 * Counts of a packed table.
 *
 * @public
 */
export type BrepTablePackCounts = Readonly<{
  /** Faces of every part. */
  faces: number;
  /** Draws: one for each analytic face of each drawn instance. */
  draws: number;
  /** Faces of kinds this program set does not draw yet (7 to 9: W41, W37), on drawn instances. */
  deferredFaces: number;
  instances: number;
  /** Instances that are neither hidden nor operands. */
  drawnInstances: number;
}>;

/**
 * A validated table packed for the presenter. The arrays are the host copies a sub-range write edits.
 *
 * @public
 */
export type BrepTablePack = Readonly<{
  table: FaceTable;
  /** The `surface` block's words, then zero words up to the capacity. */
  words: Uint32Array<ArrayBuffer>;
  /** Words of the `surface` block in use. */
  wordCount: number;
  /** The host block. */
  host: Uint32Array<ArrayBuffer>;
  counts: BrepTablePackCounts;
}>;

/**
 * Options of {@link loadBrepTable}.
 *
 * @public
 */
export type LoadBrepTableOptions = Readonly<{
  /** Largest `surface` block in bytes the host binds (the adapter's `maxStorageBufferBindingSize`). */
  budgetBytes?: number;
}>;

/**
 * The result of {@link loadBrepTable}.
 *
 * @public
 */
export type BrepTableLoad =
  | Readonly<{ ok: true; pack: BrepTablePack; loadMilliseconds: number }>
  | Readonly<{
      ok: false;
      refusal: BrepTableRefusal;
      loadMilliseconds: number;
    }>;

const refuse = (issues: readonly BrepTableIssue[]): BrepTableRefusal => {
  const first = issues[0];
  return {
    code: 'BREP_TABLE_INVALID',
    detail: first?.code ?? 'TABLE_HEADER_INVALID',
    message: first?.message ?? 'the table could not be read',
    issues,
  };
};

/**
 * Curve type 3 is refused until a producer with a parity fixture exists (gate G2, O10).
 *
 * @param table - A validated table.
 * @returns The first issue, or undefined.
 */
const unsupportedCurve = (table: FaceTable): BrepTableIssue | undefined => {
  for (let part = 0; part < table.header.parts.length; part++) {
    const curves = table.words(part, 'curves');
    for (let curve = 0; curve * recordWords.curve < curves.length; curve++) {
      if ((curves[curve * recordWords.curve]! & 0xff) === curveType.intersection) {
        return {
          code: 'TABLE_CURVE_TYPE_UNSUPPORTED',
          rule: 0,
          message: 'curve type 3 (intersection) is not presented until its producer has a parity fixture',
          part,
          curve,
        };
      }
    }
  }
  return undefined;
};

/**
 * Rounds a word count up to a power of two (at least 1,024): room for a grown table of the same order.
 *
 * @param words - Words in use.
 * @returns The capacity in words.
 */
const capacityFor = (words: number): number => 2 ** Math.max(10, Math.ceil(Math.log2(Math.max(1, words))));

/**
 * The inverse of the affine map `p ↦ c0·x + c1·y + c2·z + c3`, in the same 12-component order.
 *
 * @param c - The transform: x axis, y axis, z axis, translation.
 * @returns Its inverse in the same order.
 */
const invertTransform = (c: Float32Array): number[] => {
  // The linear part as rows: m[row][column], column j the j-th axis.
  const m = [0, 1, 2].map((row) => [c[row]!, c[3 + row]!, c[6 + row]!]);
  const cofactor = (row: number, column: number): number => {
    const rows = [0, 1, 2].filter((index) => index !== row);
    const columns = [0, 1, 2].filter((index) => index !== column);
    const minor =
      m[rows[0]!]![columns[0]!]! * m[rows[1]!]![columns[1]!]! - m[rows[0]!]![columns[1]!]! * m[rows[1]!]![columns[0]!]!;
    return (row + column) % 2 === 0 ? minor : -minor;
  };
  const determinant = m[0]![0]! * cofactor(0, 0) + m[0]![1]! * cofactor(0, 1) + m[0]![2]! * cofactor(0, 2);
  // The inverse's entry (row, column) is cofactor(column, row) over the determinant.
  const inverse = [0, 1, 2].map((row) => [0, 1, 2].map((column) => cofactor(column, row) / determinant));
  const translation = [0, 1, 2].map(
    (row) => -(inverse[row]![0]! * c[9]! + inverse[row]![1]! * c[10]! + inverse[row]![2]! * c[11]!),
  );
  // Back to columns: the inverse's j-th axis is its j-th column.
  return [...[0, 1, 2].flatMap((column) => [0, 1, 2].map((row) => inverse[row]![column]!)), ...translation];
};

/**
 * Packs a validated table: the `surface` block and the host block.
 *
 * @param table - A table `readFaceTable` accepted.
 * @returns The surface block with room to grow, the host block and the counts.
 * @public
 */
export function packBrepTable(table: FaceTable): BrepTablePack {
  const wordCount = table.surfaceBlock.length;
  const words = new Uint32Array(capacityFor(wordCount));
  words.set(table.surfaceBlock);

  const instanceWords = table.words(-1, 'instances');
  const instanceFloats = table.floats(-1, 'instances');
  const instanceCount = table.header.instances.length;
  const draws: number[] = [];
  let faces = 0;
  let deferredFaces = 0;
  let drawnInstances = 0;
  const faceBase: number[] = [];
  for (let part = 0; part < table.header.parts.length; part++) {
    faceBase.push(faces);
    faces += table.words(part, 'faces').length / recordWords.face;
  }
  for (let instance = 0; instance < instanceCount; instance++) {
    const flags = instanceWords[instance * recordWords.instance + 1]!;
    if ((flags & (hiddenInstance | operandInstance)) !== 0) {
      continue;
    }
    drawnInstances += 1;
    const part = instanceWords[instance * recordWords.instance]!;
    const partFaces = table.words(part, 'faces');
    for (let face = 0; face * recordWords.face < partFaces.length; face++) {
      if (analyticKinds.has(partFaces[face * recordWords.face]!)) {
        draws.push(instance, part, face, faceBase[part]! + face);
      } else {
        deferredFaces += 1;
      }
    }
  }

  const drawCount = draws.length / brepHostDrawWords;
  const transformsOffset = brepHostHeaderWords + draws.length;
  const host = new Uint32Array(transformsOffset + instanceCount * brepHostTransformWords);
  const hostFloats = new Float32Array(host.buffer);
  host[0] = drawCount;
  host[1] = instanceCount;
  host[2] = brepHostHeaderWords;
  host[3] = transformsOffset;
  host.set(draws, brepHostHeaderWords);
  for (let instance = 0; instance < instanceCount; instance++) {
    const at = instance * recordWords.instance + 4;
    const transform = instanceFloats.subarray(at, at + 12);
    const base = transformsOffset + instance * brepHostTransformWords;
    hostFloats.set(transform, base);
    hostFloats.set(invertTransform(transform), base + 12);
  }
  return {
    table,
    words,
    wordCount,
    host,
    counts: {
      faces,
      draws: drawCount,
      deferredFaces,
      instances: instanceCount,
      drawnInstances,
    },
  };
}

/**
 * Reads, validates once and packs a `brep-table` artifact's bytes. A `TPA0` artifact is refused here until the
 * artifact reader lands with W43 (it would validate its program sections too).
 *
 * @param bytes - The artifact's content.
 * @param options - The host's budget.
 * @returns The pack, or a refusal; with the time the load took.
 * @public
 */
export function loadBrepTable(bytes: Uint8Array<ArrayBuffer>, options: LoadBrepTableOptions = {}): BrepTableLoad {
  const started = performance.now();
  const done = (result: Readonly<{ pack: BrepTablePack } | { refusal: BrepTableRefusal }>): BrepTableLoad => {
    const loadMilliseconds = performance.now() - started;
    return 'pack' in result
      ? { ok: true, pack: result.pack, loadMilliseconds }
      : { ok: false, refusal: result.refusal, loadMilliseconds };
  };
  if (
    bytes.byteLength >= 4 &&
    new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true) === faceTableMagic.artifact
  ) {
    return done({
      refusal: refuse([
        {
          code: 'TABLE_VERSION_UNSUPPORTED',
          rule: 1,
          message: 'a parametric artifact is read by the artifact reader',
        },
      ]),
    });
  }
  const read = readFaceTable(bytes);
  if (!read.ok) {
    return done({ refusal: refuse(read.issues) });
  }
  const unsupported = unsupportedCurve(read.value);
  if (unsupported) {
    return done({ refusal: refuse([unsupported]) });
  }
  const budget = options.budgetBytes ?? Number.POSITIVE_INFINITY;
  if (read.value.surfaceBlock.byteLength > budget) {
    return done({
      refusal: refuse([
        {
          code: 'TABLE_OVER_BUDGET',
          rule: 0,
          message: `the surface block is ${read.value.surfaceBlock.byteLength} bytes; the host binds ${budget}`,
        },
      ]),
    });
  }
  return done({ pack: packBrepTable(read.value) });
}
