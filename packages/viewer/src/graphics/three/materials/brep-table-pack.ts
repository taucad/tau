/* oxlint-disable no-bitwise -- Face flags, curve headers and instance flags are bit fields. */
/**
 * The BRep table presenter's host packer (BRep WGSL blueprint, work packages W40 and W41): reads a `brep-table`
 * artifact's bytes once, validates them once on load (PA-1 § 6: every consumer that reads sections validates once per
 * content, not strict), and packs the two storage blocks the static programs read (`brep-table-wgsl.ts`):
 *
 * - the table's `surface` block, copied unchanged into a word array with room to grow;
 * - the host block: a header, one draw for each face a program draws (analytic faces first, then Bézier sets), each
 *   instance's transform and inverse, the transparency the host gives it, the trim index of each face of many trim curves (W45a: derived in
 *   `brep-table-trims.ts`), and the evaluated grids of the Bézier sets' patches (W41: chosen from the control
 *   nets in `brep-table-grids.ts` and counted before they are stored; the points are evaluated on the GPU).
 *
 * A table that fails validation is refused with `BREP_TABLE_INVALID` and the first issue's code (PA-1 § 6). A valid
 * table the host cannot present whole is refused with a host code, reported as itself (PA-2, question 4): a drawn face
 * of a kind no program here draws (`TABLE_FACE_KIND_UNSUPPORTED`, invariant I7: kinds 8 and 9), a type 3 curve
 * (`TABLE_CURVE_TYPE_UNSUPPORTED`), or a table, its grids or a device over budget (`TABLE_OVER_BUDGET`). Either way the mesh view
 * stays.
 */

import {
  curveType,
  faceKind,
  faceTableMagic,
  hostTableIssueCodes,
  readFaceTable,
  readParametricArtifact,
} from '@taucad/brep-table-core';
import type { ContractIssue, FaceTable, ParametricArtifact, ParametricIssueCode } from '@taucad/brep-table-core';

import {
  brepGridMaxTriangles,
  brepGridPlanSteps,
  finishSteps,
  planBrepGrids,
} from '#graphics/three/materials/brep-table-grids.js';
import type { BrepDrawnInstance, BrepGridPlan } from '#graphics/three/materials/brep-table-grids.js';
import { brepTrimPlanSteps, withoutBrepTrimIndices } from '#graphics/three/materials/brep-table-trims.js';
import type { BrepTrimPlan, BrepTrimSlot } from '#graphics/three/materials/brep-table-trims.js';
import {
  brepHostDrawWords,
  brepHostGridWords,
  brepHostHeaderWords,
  brepHostTransformWords,
} from '#graphics/three/materials/brep-table-wgsl.js';

/**
 * A finding that refuses a table: a validator code, or a host code of `hostTableIssueCodes`.
 *
 * @public
 */
export type BrepTableIssue = ContractIssue<ParametricIssueCode | BrepTableHostCode>;

/**
 * A host-level code of `hostTableIssueCodes`: a valid table this host does not present.
 *
 * @public
 */
export type BrepTableHostCode = (typeof hostTableIssueCodes)[number];

/** Face kinds the analytic proxy program draws: plane, cylinder, cone, sphere, torus. */
const analyticKinds: ReadonlySet<number> = new Set([
  faceKind.plane,
  faceKind.cylinder,
  faceKind.cone,
  faceKind.sphere,
  faceKind.torus,
]);

/** Face kinds the evaluated-grid program draws (W41): the Bézier set. */
const freeformKinds: ReadonlySet<number> = new Set([faceKind.bezierSet]);

/** Names of the face kinds this program set does not draw, and the work package whose program will. */
const deferredKindNames: ReadonlyMap<number, string> = new Map([
  [faceKind.revgen, 'kind 8 (revgen, W37)'],
  [faceKind.offsetOf, 'kind 9 (offsetOf, W37)'],
]);

/** Storage blocks the programs bind in each of the vertex and fragment stages: the word block and the host block. */
export const brepTableStorageBlocks = 2;

/**
 * Largest global face index plus one the programs report exactly: `BrepTableHit.face` travels as an `f32`.
 */
export const brepTableMaxFaces = 2 ** 24;

/** Record sizes in words (face-table-v1.md §§ 5.1, 5.5, 7.1). */
const recordWords = { face: 16, curve: 8, instance: 16 } as const;

/** Instance flag bits (face-table-v1.md § 7.1): hidden, operand. */
const hiddenInstance = 1;
const operandInstance = 2;

/**
 * Why a table is not presented. `code` is `BREP_TABLE_INVALID` for a table that fails validation, or the host code
 * itself for a valid table the host does not present (PA-2, question 4), and `detail` is the first issue's code either
 * way. `BREP_TABLE_LOAD_FAILED` is a load in slices that threw, such as on a failed allocation: it has no issues.
 *
 * @public
 */
export type BrepTableRefusal = Readonly<{
  code: 'BREP_TABLE_INVALID' | 'BREP_TABLE_LOAD_FAILED' | BrepTableHostCode;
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
  /** Draws: one for each analytic or Bézier-set face of each drawn instance; the analytic ones first. */
  draws: number;
  /** The first `analyticDraws` draws: analytic faces, drawn by the analytic proxy program. */
  analyticDraws: number;
  /** Grid instances: one for each sub-patch of each Bézier-set patch of each drawn instance (W41). */
  grids: number;
  /** Grid instances at each level of `brepGridLevels`, in that order (the host block holds them so). */
  gridLevels: readonly number[];
  /** Triangles the grids draw. */
  gridTriangles: number;
  /** Bézier-set faces drawn over their chord, because their patches are split as finely as the grids go. */
  gridCappedFaces: number;
  /**
   * The largest bound of the distance a grid leaves between a triangle and the surface at one parameter, in millimetres of
   * the scene (an instance's scale included).
   */
  gridError: number;
  /** Faces with a trim index (W45a); the others are walked whole. */
  trimIndexFaces: number;
  /** Bytes the trim indices take in the host block, their directory and room to grow included. */
  trimIndexBytes: number;
  /** The most trim curves any one point of a face is tested against, as the table was packed. */
  trimFullest: number;
  /**
   * Faces of kinds this program set does not draw yet (8 and 9: W37), on drawn instances. `loadBrepTable` refuses
   * a table where this is not 0 (I7); only {@link packBrepTable}, which tests call directly, returns such a pack.
   */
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
  /**
   * The `surface` block's words, then zero words up to the capacity: a power of two, at least 1,024 words. This is the
   * size the presenter binds; its own GPU-side copy has the same length.
   */
  words: Uint32Array<ArrayBuffer>;
  /** Words of the `surface` block in use. */
  wordCount: number;
  /** The host block (the presenter binds it padded to {@link brepHostCapacity}). */
  host: Uint32Array<ArrayBuffer>;
  counts: BrepTablePackCounts;
  /** The faces with a trim index, and where each index is after the host block's trim directory. */
  trims: readonly BrepTrimSlot[];
}>;

/**
 * The limits of a WebGPU device the loader checks: a `GPUSupportedLimits` passes as is. A limit left out is not checked.
 *
 * @public
 */
export type BrepTableDeviceLimits = Readonly<{
  maxStorageBufferBindingSize?: number;
  maxBufferSize?: number;
  maxStorageBuffersPerShaderStage?: number;
  /** Where the device reports it, it replaces `maxStorageBuffersPerShaderStage` for the vertex stage. */
  maxStorageBuffersInVertexStage?: number;
  /** Where the device reports it, it replaces `maxStorageBuffersPerShaderStage` for the fragment stage. */
  maxStorageBuffersInFragmentStage?: number;
}>;

/**
 * Options of {@link loadBrepTable}.
 *
 * @public
 */
export type LoadBrepTableOptions = Readonly<{
  /** The host's own budget in bytes for each bound block (word block and host block, at their bound sizes). */
  budgetBytes?: number;
  /** The device's limits: binding and buffer sizes, and storage buffers in the vertex and fragment stages. */
  limits?: BrepTableDeviceLimits;
  /**
   * The pack on screen. When the bytes hold its committed table, the load answers this same pack, not a new one: there
   * is nothing to pack, upload or draw. It is not admitted again: pass one that was loaded with the same limits.
   */
  shown?: BrepTablePack;
}>;

/**
 * The result of {@link loadBrepTable}.
 *
 * @public
 */
export type BrepTableLoad =
  | Readonly<{
      ok: true;
      pack: BrepTablePack;
      /** The table these bytes hold. A pack that was on screen already keeps the one it was packed from. */
      table: FaceTable;
      /** The artifact, when the bytes are a parametric one (`TPA0`) of any capability. */
      artifact?: ParametricArtifact;
      loadMilliseconds: number;
    }>
  | Readonly<{
      ok: false;
      refusal: BrepTableRefusal;
      loadMilliseconds: number;
    }>;

const isHostCode = (code: string | undefined): code is BrepTableHostCode =>
  (hostTableIssueCodes as readonly string[]).includes(code ?? '');

const refuse = (issues: readonly BrepTableIssue[]): BrepTableRefusal => {
  const first = issues[0];
  const firstCode = first?.code;
  return {
    code: isHostCode(firstCode) ? firstCode : 'BREP_TABLE_INVALID',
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
 * The words the presenter binds for a host block: a power of two, at least 64, so a table with a few more draws reuses
 * the buffer.
 *
 * @param words - Words of the host block.
 * @returns The capacity in words.
 * @public
 */
export const brepHostCapacity = (words: number): number => 2 ** Math.max(6, Math.ceil(Math.log2(Math.max(1, words))));

/**
 * I7: every face of a drawn instance is drawn by a program here, or the table is refused. Hidden and operand instances
 * draw nothing, so their parts' faces do not count.
 *
 * @param table - A validated table.
 * @returns The first issue, or undefined.
 */
const unsupportedFace = (table: FaceTable): BrepTableIssue | undefined => {
  const instanceWords = table.words(-1, 'instances');
  const seen = new Set<number>();
  for (let instance = 0; instance < table.header.instances.length; instance++) {
    const part = instanceWords[instance * recordWords.instance]!;
    const flags = instanceWords[instance * recordWords.instance + 1]!;
    if ((flags & (hiddenInstance | operandInstance)) !== 0 || seen.has(part)) {
      continue;
    }
    seen.add(part);
    const faces = table.words(part, 'faces');
    for (let face = 0; face * recordWords.face < faces.length; face++) {
      const kind = faces[face * recordWords.face]!;
      if (!analyticKinds.has(kind) && !freeformKinds.has(kind)) {
        return {
          code: 'TABLE_FACE_KIND_UNSUPPORTED',
          rule: 0,
          message: `face ${face} of part ${part} is of ${deferredKindNames.get(kind) ?? `kind ${kind}`}, which this presenter does not draw; the view is refused rather than drawn with faces missing`,
          part,
          face,
        };
      }
    }
  }
  return undefined;
};

/**
 * A refusal of a valid table the host cannot bind: too few storage buffers in a stage, a block over a size limit, or
 * more faces than the hit's face index carries.
 *
 * @param message - What is over.
 * @returns The issue.
 */
const overBudget = (message: string): BrepTableIssue => ({
  code: 'TABLE_OVER_BUDGET',
  rule: 0,
  message,
});

/**
 * The storage-slot check: both blocks are bound in the vertex and the fragment stage.
 *
 * @param limits - The device's limits; a limit left out is not checked.
 * @returns The first issue, or undefined.
 */
const unsupportedDevice = (limits: BrepTableDeviceLimits): BrepTableIssue | undefined => {
  const perStage = limits.maxStorageBuffersPerShaderStage ?? Number.POSITIVE_INFINITY;
  for (const [stage, slots] of [
    ['vertex', limits.maxStorageBuffersInVertexStage ?? perStage],
    ['fragment', limits.maxStorageBuffersInFragmentStage ?? perStage],
  ] as const) {
    if (slots < brepTableStorageBlocks) {
      return overBudget(
        `the device binds ${slots} storage buffers in the ${stage} stage; the presenter binds ${brepTableStorageBlocks}`,
      );
    }
  }
  return undefined;
};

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
 * Every instance that is neither hidden nor an operand: its index, its part, and the scale of its transform. The contract allows
 * rigid and similarity transforms only (face-table-v1.md § 7.1), whose axes all have the length of the scale.
 */
export const drawnInstancesOf = (table: FaceTable): Array<BrepDrawnInstance & Readonly<{ instance: number }>> => {
  const words = table.words(-1, 'instances');
  const floats = table.floats(-1, 'instances');
  return table.header.instances.flatMap((_, instance) => {
    const at = instance * recordWords.instance;
    if ((words[at + 1]! & (hiddenInstance | operandInstance)) !== 0) {
      return [];
    }
    const axis = (index: number): number =>
      Math.hypot(floats[at + 4 + index * 3]!, floats[at + 5 + index * 3]!, floats[at + 6 + index * 3]!);
    return [{ instance, part: words[at]!, scale: Math.max(axis(0), axis(1), axis(2)) }];
  });
};

/**
 * An instance's record of the host block: its transform, then the inverse.
 *
 * @param transform - The 12 components.
 * @returns The record's words.
 */
export const brepInstanceWords = (transform: Float32Array): Uint32Array<ArrayBuffer> => {
  const out = new Float32Array(brepHostTransformWords);
  out.set(transform);
  out.set(invertTransform(transform), transform.length);
  return new Uint32Array(out.buffer);
};

/** The most words one step copies or compares: 1 MiB. */
export const brepTableStepWords = 2 ** 18;

/** What tells at once that two tables draw differently: how many words they hold, and their bounds. */
export type BrepTableLikeness = Readonly<{
  surfaceBlock: Readonly<{ length: number }>;
  header: Readonly<Pick<FaceTable['header'], 'bounds'>>;
}>;

/** Whether two tables can draw the same: as many words, in the same bounds. */
export const isLikeTable = (a: BrepTableLikeness, b: BrepTableLikeness): boolean =>
  a.surfaceBlock.length === b.surfaceBlock.length &&
  a.header.bounds.every((value, axis) => value === b.header.bounds[axis]);

/** Whether two tables draw the same: every word the programs read is in the `surface` block. */
export function* isSameTableSteps(a: FaceTable, b: FaceTable): Generator<void, boolean, void> {
  if (!isLikeTable(a, b)) {
    return false;
  }
  const [one, other] = [a.surfaceBlock, b.surfaceBlock];
  for (let end = one.length; end > 0; end -= brepTableStepWords) {
    const start = Math.max(0, end - brepTableStepWords);
    // A loop, not `every`: that takes ten times as long, and a table has hundreds of thousands of words.
    let word = end - 1;
    while (word >= start && one[word] === other[word]) {
      word -= 1;
    }
    if (word >= start) {
      return false;
    }
    if (start > 0) {
      yield;
    }
  }
  return true;
}

/** Words of the host block without its trim indices, from counts alone. */
const hostWordsOf = (table: FaceTable, drawn: readonly BrepDrawnInstance[], plan: BrepGridPlan): number =>
  brepHostHeaderWords +
  drawn.reduce((sum, { part }) => sum + table.header.parts[part]!.counts.faces, 0) * brepHostDrawWords +
  table.header.instances.length * (brepHostTransformWords + 1) +
  plan.grids * brepHostGridWords;

/** The most grids one step of {@link brepHostSteps} stores. */
const gridsPerStep = 8192;

/** Stores the grids of a run of one face's patches from word `at` of the host block, and returns the word after them. */
// oxlint-disable-next-line max-params -- The block, where the run starts in it, its draw, its patches and their split.
const storeGrids = (
  host: Uint32Array,
  at: number,
  draw: number,
  [first, end]: readonly [number, number],
  { su, sv }: Readonly<{ su: number; sv: number }>,
): number => {
  const split = su | (sv << 16);
  let grid = at;
  for (let patch = first; patch < end; patch++) {
    for (let j = 0; j < sv; j++) {
      for (let i = 0; i < su; i++) {
        host[grid] = draw;
        host[grid + 1] = patch;
        host[grid + 2] = i | (j << 16);
        host[grid + 3] = split;
        grid += brepHostGridWords;
      }
    }
  }
  return grid;
};

/**
 * Packs the host block of a validated table: its draws, its instances' transforms, its trim indices and its Bézier
 * sets' grids, the grids in steps of some thousands.
 *
 * @param table - A table `readFaceTable` accepted.
 * @param plan - The grids of its Bézier sets.
 * @param trims - Its trim indices.
 * @returns The host block and the counts, after its steps.
 */
export function* brepHostSteps(
  table: FaceTable,
  plan: BrepGridPlan,
  trims: BrepTrimPlan,
): Generator<void, Pick<BrepTablePack, 'host' | 'counts' | 'trims'>, void> {
  const instanceWords = table.words(-1, 'instances');
  const instanceFloats = table.floats(-1, 'instances');
  const instanceCount = table.header.instances.length;
  const analytic: number[] = [];
  const freeform: number[] = [];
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
      const kind = partFaces[face * recordWords.face]!;
      if (analyticKinds.has(kind)) {
        analytic.push(instance, part, face, faceBase[part]! + face);
      } else if (freeformKinds.has(kind)) {
        freeform.push(instance, part, face, faceBase[part]! + face);
      } else {
        deferredFaces += 1;
      }
    }
  }

  const analyticDraws = analytic.length / brepHostDrawWords;
  const drawCount = analyticDraws + freeform.length / brepHostDrawWords;
  const transformsOffset = brepHostHeaderWords + drawCount * brepHostDrawWords;
  // A word an instance, 0 until the presenter is given an opacity for it.
  const transparenciesOffset = transformsOffset + instanceCount * brepHostTransformWords;
  const trimsOffset = transparenciesOffset + instanceCount;
  const gridsOffset = trimsOffset + trims.words.length;
  const host = new Uint32Array(gridsOffset + plan.grids * brepHostGridWords);
  host[0] = drawCount;
  host[1] = instanceCount;
  host[2] = brepHostHeaderWords;
  host[3] = transformsOffset;
  host[4] = analyticDraws;
  host[5] = plan.grids;
  host[6] = gridsOffset;
  host[7] = trims.slots.length > 0 ? trimsOffset : 0;
  host[8] = transparenciesOffset;
  host.set(trims.words, trimsOffset);
  host.set(analytic, brepHostHeaderWords);
  host.set(freeform, brepHostHeaderWords + analytic.length);
  for (let instance = 0; instance < instanceCount; instance++) {
    const at = instance * recordWords.instance + 4;
    host.set(
      brepInstanceWords(instanceFloats.subarray(at, at + 12)),
      transformsOffset + instance * brepHostTransformWords,
    );
  }
  // Grids in level order: each level is one draw over a contiguous range. The freeform draws run instance by instance in
  // face order, as the plan lists each part's faces.
  let start = gridsOffset;
  const nextOfLevel = plan.levels.map((count) => {
    const first = start;
    start += count * brepHostGridWords;
    return first;
  });
  let draw = analyticDraws;
  for (const { part } of drawnInstancesOf(table)) {
    for (const { patches, level, su, sv } of plan.parts.get(part) ?? []) {
      const run = Math.max(1, Math.floor(gridsPerStep / (su * sv)));
      for (let first = 0; first < patches; first += run) {
        const end = Math.min(first + run, patches);
        nextOfLevel[level] = storeGrids(host, nextOfLevel[level]!, draw, [first, end], { su, sv });
        yield;
      }
      draw += 1;
    }
  }
  return {
    host,
    counts: {
      faces,
      draws: drawCount,
      analyticDraws,
      grids: plan.grids,
      gridLevels: plan.levels,
      gridTriangles: plan.triangles,
      gridCappedFaces: plan.cappedFaces,
      gridError: plan.error,
      trimIndexFaces: trims.slots.length,
      trimIndexBytes: trims.words.byteLength,
      trimFullest: trims.fullest,
      deferredFaces,
      instances: instanceCount,
      drawnInstances,
    },
    trims: trims.slots,
  };
}

/** The `surface` block's words with room to grow, copied in steps. */
function* wordsSteps(
  table: FaceTable,
): Generator<void, Readonly<{ words: Uint32Array<ArrayBuffer>; wordCount: number }>, void> {
  const { surfaceBlock } = table;
  const wordCount = surfaceBlock.length;
  const words = new Uint32Array(capacityFor(wordCount));
  for (let start = 0; start < wordCount; start += brepTableStepWords) {
    words.set(surfaceBlock.subarray(start, start + brepTableStepWords), start);
    yield;
  }
  return { words, wordCount };
}

/**
 * Packs a validated table: the `surface` block and the host block.
 *
 * @param table - A table `readFaceTable` accepted.
 * @param plan - The grids of its Bézier sets, when the caller has counted them already.
 * @returns The surface block with room to grow, the host block and the counts.
 * @public
 */
export function packBrepTable(
  table: FaceTable,
  plan: BrepGridPlan = planBrepGrids(table, drawnInstancesOf(table)),
): BrepTablePack {
  return {
    table,
    ...finishSteps(wordsSteps(table)),
    ...finishSteps(
      brepHostSteps(
        table,
        plan,
        finishSteps(
          brepTrimPlanSteps(
            table.surfaceBlock,
            drawnInstancesOf(table).map(({ part }) => part),
          ),
        ),
      ),
    ),
  };
}

/** What the bytes hold, once validated: the table, and the artifact when they are a parametric one. */
export type BrepTableRead = Readonly<{ table: FaceTable; artifact?: ParametricArtifact }>;

/** A part of a load that found the table is not to be presented. */
type Refused = Readonly<{ refusal: BrepTableRefusal }>;

/**
 * Reads and validates an artifact's bytes: one step, whatever it takes.
 *
 * @param bytes - The artifact's content.
 * @returns What they hold, or the refusal.
 */
export const readBrepTable = (bytes: Uint8Array<ArrayBuffer>): BrepTableRead | Refused => {
  if (
    bytes.byteLength >= 4 &&
    new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true) === faceTableMagic.artifact
  ) {
    const read = readParametricArtifact(bytes);
    return read.ok ? { table: read.value.table, artifact: read.value } : { refusal: refuse(read.issues) };
  }
  const read = readFaceTable(bytes);
  return read.ok ? { table: read.value } : { refusal: refuse(read.issues) };
};

/**
 * Checks a validated table against what the host presents, and packs it: the checks are one step, the grids and the
 * copies many.
 *
 * @param table - A validated table.
 * @param options - The host's budget and the device's limits.
 * @returns The pack, or the refusal, after its steps.
 */
export function* packBrepTableSteps(
  table: FaceTable,
  { budgetBytes = Number.POSITIVE_INFINITY, limits = {} }: Omit<LoadBrepTableOptions, 'shown'>,
): Generator<void, Readonly<{ pack: BrepTablePack }> | Refused, void> {
  const unsupported = unsupportedFace(table) ?? unsupportedCurve(table) ?? unsupportedDevice(limits);
  if (unsupported) {
    return { refusal: refuse([unsupported]) };
  }
  const faces = table.header.parts.reduce((sum, part) => sum + part.counts.faces, 0);
  if (faces > brepTableMaxFaces) {
    return {
      refusal: refuse([
        overBudget(`the table has ${faces} faces; the hit's face index is exact below ${brepTableMaxFaces}`),
      ]),
    };
  }
  const budget = Math.min(
    budgetBytes,
    limits.maxStorageBufferBindingSize ?? Number.POSITIVE_INFINITY,
    limits.maxBufferSize ?? Number.POSITIVE_INFINITY,
  );
  // The bound sizes, not the bytes in use: the word block binds a power of two of up to twice the block.
  const wordsBytes = capacityFor(table.surfaceBlock.length) * 4;
  if (wordsBytes > budget) {
    return {
      refusal: refuse([
        overBudget(
          `the surface block of ${table.surfaceBlock.byteLength} bytes binds ${wordsBytes}; the host binds at most ${budget}`,
        ),
      ]),
    };
  }
  // The grids are counted from the control nets before the host block that holds them is allocated.
  const drawn = drawnInstancesOf(table);
  yield;
  const plan = yield* brepGridPlanSteps(table, drawn);
  if (plan.triangles > brepGridMaxTriangles) {
    return {
      refusal: refuse([
        overBudget(
          `the Bézier-set grids draw ${plan.triangles} triangles; the host draws at most ${brepGridMaxTriangles}`,
        ),
      ]),
    };
  }
  const hostWords = hostWordsOf(table, drawn, plan);
  const hostBytes = brepHostCapacity(hostWords) * 4;
  if (hostBytes > budget) {
    return {
      refusal: refuse([overBudget(`the host block binds ${hostBytes} bytes; the host binds at most ${budget}`)]),
    };
  }
  const trims = yield* brepTrimPlanSteps(
    table.surfaceBlock,
    drawn.map(({ part }) => part),
  );
  // An index saves time, not correctness: a table whose indices alone are over the budget is drawn without them.
  const isIndexed = brepHostCapacity(hostWords + trims.words.length) * 4 <= budget;
  const hostBlock = yield* brepHostSteps(table, plan, isIndexed ? trims : withoutBrepTrimIndices(trims));
  const wordBlock = yield* wordsSteps(table);
  return { pack: { table, ...wordBlock, ...hostBlock } };
}

/** The steps of {@link loadBrepTable}. */
function* loadSteps(
  bytes: Uint8Array<ArrayBuffer>,
  options: LoadBrepTableOptions,
): Generator<void, BrepTableLoad, void> {
  const started = performance.now();
  const read = readBrepTable(bytes);
  if ('refusal' in read) {
    return { ok: false, ...read, loadMilliseconds: performance.now() - started };
  }
  const { shown } = options;
  const packed =
    shown !== undefined && (yield* isSameTableSteps(shown.table, read.table))
      ? { pack: shown }
      : yield* packBrepTableSteps(read.table, options);
  const loadMilliseconds = performance.now() - started;
  return 'pack' in packed
    ? { ok: true, ...packed, ...read, loadMilliseconds }
    : { ok: false, ...packed, loadMilliseconds };
}

/**
 * Reads, validates once and packs a `brep-table` artifact's bytes: a face table (`TFT1`), or a parametric artifact
 * (`TPA0`) with its program, whose table is packed as a face table is.
 *
 * @param bytes - The artifact's content.
 * @param options - The host's budget.
 * @returns The pack, or a refusal; with the time the load took.
 * @public
 */
export const loadBrepTable = (bytes: Uint8Array<ArrayBuffer>, options: LoadBrepTableOptions = {}): BrepTableLoad =>
  finishSteps(loadSteps(bytes, options));

/** How long {@link runInSlices} runs before it lets a frame through, in milliseconds. */
export const brepTableSliceMilliseconds = 8;

/**
 * How {@link runInSlices} waits between slices, and what it tells the time by.
 *
 * @public
 */
export type BrepTableSliceClock = Readonly<{
  now: () => number;
  /** Calls `resume` later, after the browser had a chance to draw; returns what cancels it. */
  later: (resume: () => void) => () => void;
}>;

/** The browser's clock, whose slices are tasks of their own. */
export const browserClock: BrepTableSliceClock = {
  now: () => performance.now(),
  later(resume) {
    const timer = setTimeout(resume, 0);
    return () => {
      clearTimeout(timer);
    };
  },
};

/** The refusal of a load that threw, which is logged. */
export const loadFailure = (error: unknown): BrepTableRefusal => {
  console.error('The BRep table could not be loaded', error);
  const code = 'BREP_TABLE_LOAD_FAILED';
  const message = error instanceof Error ? error.message : String(error);
  return { code, detail: code, message: `loading it failed: ${message}`, issues: [] };
};

/**
 * Runs steps in slices of about {@link brepTableSliceMilliseconds}, between which the browser draws. Steps that fit one
 * slice are done before this returns.
 *
 * @param steps - The steps.
 * @param on - `done` is called once with their result, or `failed` with what they threw, unless cancelled first.
 * @param clock - The clock; the browser's by default.
 * @returns Cancels what is left.
 */
export function runInSlices<Result>(
  steps: Generator<void, Result, void>,
  on: Readonly<{ done: (result: Result) => void; failed: (error: unknown) => void }>,
  clock: BrepTableSliceClock = browserClock,
): () => void {
  let cancel = (): void => undefined;
  const slice = (): void => {
    const end = clock.now() + brepTableSliceMilliseconds;
    let step: IteratorResult<void, Result>;
    try {
      step = steps.next();
      while (step.done !== true && clock.now() < end) {
        step = steps.next();
      }
    } catch (error) {
      on.failed(error);
      return;
    }
    if (step.done === true) {
      on.done(step.value);
    } else {
      cancel = clock.later(slice);
    }
  };
  slice();
  return () => {
    cancel();
  };
}

/**
 * {@link loadBrepTable}, cut into slices ({@link runInSlices}): the grids of a table of many thousand patches take longer
 * than a frame the first time, while the browser still compiles the code that chooses them. A table that fits one slice
 * is loaded before this returns.
 *
 * The read and the validation are one step, whatever they take: `brep-table-loader.ts` gives a large table to a worker,
 * and this is what it falls back on. A load that throws reports a refusal: a later slice runs on a timer, where no error
 * boundary would see it.
 *
 * @param bytes - The artifact's content.
 * @param options - The host's budget.
 * @param onLoad - Called once with the result, unless cancelled first.
 * @param clock - The clock; the browser's by default.
 * @returns Cancels the load.
 * @public
 */
// oxlint-disable-next-line max-params -- The loader's two parameters, the callback and a test's clock.
export function loadBrepTableInSlices(
  bytes: Uint8Array<ArrayBuffer>,
  options: LoadBrepTableOptions,
  onLoad: (load: BrepTableLoad) => void,
  clock: BrepTableSliceClock = browserClock,
): () => void {
  const started = clock.now();
  return runInSlices(
    loadSteps(bytes, options),
    {
      done: onLoad,
      failed(error) {
        onLoad({ ok: false, refusal: loadFailure(error), loadMilliseconds: clock.now() - started });
      },
    },
    clock,
  );
}
