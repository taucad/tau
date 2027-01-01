/**
 * One step of a parameter drag on the host's copy of a table (parametric-v0.md § 5): a program's outputs
 * written as `f32` into table words and instance transforms, the derived boxes of the faces they changed recomputed
 * (T5), and what a presenter must upload and re-index. No kernel, no guard and no evaluation here: the plan comes
 * from `@taucad/scalar-core`.
 */

import type { ScalarPreviewPlan } from '@taucad/scalar-core';

import type { ArtifactOutput, WritableSection } from '#artifact.js';
import { curveType, faceKind, recordWords } from '#constants.js';
import { recomputeFaceBoxes } from '#derived.js';
import type { DrawnCheck } from '#drawn-check.js';
import { curveHeader } from '#records.js';
import type { PartWords } from '#records.js';
import { readSurface } from '#surface.js';
import { partWordsOf } from '#table.js';
import type { FaceTable } from '#table.js';

/**
 * A run of `surfaceBlock` words to upload.
 *
 * @public
 */
export type WordRange = Readonly<{
  /** The first word, from the start of the `surface` block. */
  start: number;
  /** A view of the table's own words, not a copy: read it before the next step. */
  words: Uint32Array<ArrayBuffer>;
}>;

/**
 * What one step changed.
 *
 * @public
 */
export type AppliedOutputs = Readonly<{
  /**
   * Ascending, disjoint runs of the `surface` block that hold every changed word: outputs, transforms and derived
   * boxes. Changed words a few words apart share a run, so a run can hold words that kept their value.
   */
  ranges: readonly WordRange[];
  /** `[part, face]` of every face whose record, trims or parameter box changed, and of every `offsetOf` face on one. */
  faces: ReadonlyArray<readonly [part: number, face: number]>;
  /** Instances whose transform changed. */
  instances: readonly number[];
}>;

/**
 * A step's values: the registers of an evaluator of the artifact's program, or the `program` plan that `planPreview`
 * answered. An `anchors` plan is not one: a parameter demoted by a failed check still has the outputs that failed it,
 * so its steps need the kernel.
 *
 * @public
 */
export type OutputValues = ArrayLike<number> | Extract<ScalarPreviewPlan, Readonly<{ lane: 'program' }>>;

/**
 * One step to draw with {@link applyOutputs}.
 *
 * @public
 */
export type ApplyOutputsInput = Readonly<{
  /** The artifact's table. Its words, and so its bytes, are written. */
  table: FaceTable;
  /** The artifact's outputs. */
  outputs: readonly ArtifactOutput[];
  /** The evaluator's registers at the step's values, or the plan that holds the outputs' values. */
  values: OutputValues;
  /** The check of the drawn step, from `createDrawnCheck`: a host that shows a drag passes it. */
  check?: DrawnCheck | undefined;
}>;

/** Runs this many words apart or fewer are uploaded as one: a curve record. */
const joinedGap = recordWords.curve;

/** One face some output writes, or that names such a face as its base. */
type Target = Readonly<{
  part: number;
  face: number;
  words: PartWords;
  /** `[start, end)` of its box and of its loops' boxes in the block. */
  boxes: ReadonlyArray<readonly [start: number, end: number]>;
  /** Indices of the `offsetOf` faces on this one: their boxes follow it (face-table-v1.md § 6). */
  dependents: number[];
}>;

/** Where every output goes, worked out once for a table and its outputs. */
type Layout = Readonly<{
  /** Output indices in ascending order of the word they write. */
  order: Uint32Array;
  /** By position in `order`: the block word, and the target face, or −1 − the instance. */
  words: Uint32Array;
  owners: Int32Array;
  /** By position in `order`: the least value the word may hold is above 0 (1), is 0 (2), or has no such limit (0). */
  limits: Uint8Array<ArrayBuffer>;
  /** By position in `order`: this step's values, each read once. */
  values: Float32Array<ArrayBuffer>;
  targets: readonly Target[];
  block: Uint32Array<ArrayBuffer>;
  floats: Float32Array<ArrayBuffer>;
  /** The step that last changed each target or instance. */
  targetSteps: Uint32Array;
  instanceSteps: Uint32Array;
  largestRegister: number;
  /** The steps applied so far. */
  count: { steps: number };
}>;

const layouts = new WeakMap<FaceTable, WeakMap<readonly ArtifactOutput[], Layout>>();

/** For each curve, each pole and each surface word of a part: the face that owns it, −1 for none. */
type Owners = Readonly<Record<'surfaces' | 'curves' | 'trimPoles', Int32Array>>;

export const ownersOf = (words: PartWords): Owners => {
  const owners: Owners = {
    surfaces: new Int32Array(words.surfaces.length).fill(-1),
    curves: new Int32Array(words.curves.length).fill(-1),
    trimPoles: new Int32Array(words.trimPoles.length).fill(-1),
  };
  const faceCount = words.faces.length / recordWords.face;
  for (let face = 0; face < faceCount; face++) {
    const at = face * recordWords.face;
    const next = face + 1 < faceCount ? words.faces[at + recordWords.face + 1]! : words.surfaces.length;
    // Records are contiguous in face order (canonical tiling, § 5.11).
    owners.surfaces.fill(face, words.faces[at + 1], next);
    const firstLoop = words.faces[at + 2]!;
    for (let loop = firstLoop; loop < firstLoop + words.faces[at + 3]!; loop++) {
      const firstCurve = words.loops[loop * recordWords.loop]!;
      const endCurve = firstCurve + words.loops[loop * recordWords.loop + 1]!;
      owners.curves.fill(face, firstCurve * recordWords.curve, endCurve * recordWords.curve);
      for (let curve = firstCurve; curve < endCurve; curve++) {
        const { type, degree } = curveHeader(words.curves[curve * recordWords.curve]!);
        if (type === curveType.bezier) {
          const pole = words.curves[curve * recordWords.curve + 1]!;
          owners.trimPoles.fill(face, pole * recordWords.trimPole, (pole + degree + 1) * recordWords.trimPole);
        }
      }
    }
  }
  return owners;
};

/** Whether a word is a radius or a weight, which rules V9 and V10 hold above 0 (1), or a cone's radius, which may be 0 (2). */
// oxlint-disable-next-line max-params -- a part, one of its faces and a word of it.
const limitOf = (words: PartWords, face: number, section: WritableSection, word: number): 0 | 1 | 2 => {
  if (section === 'trimPoles') {
    return word % recordWords.trimPole === 2 ? 1 : 0;
  }
  if (section === 'curves') {
    const at = word % recordWords.curve;
    return at === 3 && curveHeader(words.curves[word - at]!).type === curveType.arc ? 1 : 0;
  }
  if (section === 'faces') {
    return 0;
  }
  const kind = words.faces[face * recordWords.face]!;
  const record = words.faces[face * recordWords.face + 1]!;
  const at = word - record - recordWords.frame;
  switch (kind) {
    case faceKind.cylinder:
    case faceKind.sphere: {
      return at === 0 ? 1 : 0;
    }
    case faceKind.torus: {
      return at === 0 || at === 1 ? 1 : 0;
    }
    case faceKind.cone: {
      return at === 0 ? 2 : 0;
    }
    case faceKind.revgen: {
      // Four header words, then poles `(ρ·w, ζ·w, w)`.
      return at >= 4 && (at - 4) % 3 === 2 ? 1 : 0;
    }
    case faceKind.bezierSet: {
      // Four header words, then per patch its box and its poles `(x·w, y·w, z·w, w)`.
      const patch = 4 + 4 * (words.surfaces[record + 12]! + 1) * (words.surfaces[record + 13]! + 1);
      return at >= 4 && (at - 4) % patch >= 4 && at % 4 === 3 ? 1 : 0;
    }
    default: {
      return 0;
    }
  }
};

/** The radius an `offsetOf` face is drawn with; undefined for a base that has none. */
const offsetRadius = (words: PartWords, face: number): number | undefined => {
  const surface = readSurface(words, face);
  return surface && ('minor' in surface ? surface.minor : 'radius' in surface ? surface.radius : undefined);
};

const layoutOf = (table: FaceTable, outputs: readonly ArtifactOutput[]): Layout => {
  const block = table.surfaceBlock;
  const offsetOf = (view: Uint32Array | Float32Array): number => (view.byteOffset - block.byteOffset) / 4;
  const parts = new Map<number, Readonly<{ words: PartWords; owners: Owners; targetOf: Map<number, number> }>>();
  const targets: Target[] = [];
  const partFor = (part: number) => {
    let entry = parts.get(part);
    if (!entry) {
      const words = partWordsOf(table, part);
      entry = { words, owners: ownersOf(words), targetOf: new Map() };
      parts.set(part, entry);
    }
    return entry;
  };
  const targetFor = (part: number, face: number): number => {
    const { words, targetOf } = partFor(part);
    const known = targetOf.get(face);
    if (known !== undefined) {
      return known;
    }
    const index = targets.length;
    targetOf.set(face, index);
    const at = face * recordWords.face;
    const box = offsetOf(words.faceBoxes) + face * recordWords.faceBox;
    const loop = offsetOf(words.loopBoxes) + words.faces[at + 2]! * recordWords.loopBox;
    targets.push({
      part,
      face,
      words,
      boxes: [
        [box, box + recordWords.faceBox],
        [loop, loop + words.faces[at + 3]! * recordWords.loopBox],
      ],
      dependents: [],
    });
    return index;
  };

  const written = outputs.map((output, index) => {
    if (output.instance !== undefined) {
      const at = output.instance * recordWords.instance + 4 + output.component;
      const view = table.words(-1, 'instances');
      if (!(output.component >= 0 && output.component < 12 && at < view.length)) {
        throw new RangeError(`Output ${index} addresses no instance transform component of this table.`);
      }
      return { index, word: offsetOf(view) + at, owner: -1 - output.instance, limit: 0 };
    }
    const view = table.words(output.part, output.section);
    const { owners, words } = partFor(output.part);
    const face =
      output.section === 'faces' ? Math.floor(output.word / recordWords.face) : owners[output.section][output.word];
    if (!(output.word < view.length) || face === undefined || face < 0) {
      throw new RangeError(
        `Output ${index} addresses no face's word of this table: outputs apply only to the table of their artifact.`,
      );
    }
    return {
      index,
      word: offsetOf(view) + output.word,
      owner: targetFor(output.part, face),
      limit: limitOf(words, face, output.section, output.word),
    };
  });
  written.sort((a, b) => a.word - b.word);

  // `offsetOf` faces on a written face. A base is never an `offsetOf` face, so one level is all.
  for (const [part, { words, targetOf }] of parts) {
    for (let at = 0; at < words.faces.length; at += recordWords.face) {
      if (words.faces[at] === faceKind.offsetOf) {
        const base = targetOf.get(words.surfaces[words.faces[at + 1]! + recordWords.frame]!);
        if (base !== undefined) {
          targets[base]!.dependents.push(targetFor(part, at / recordWords.face));
        }
      }
    }
  }
  let largestRegister = -1;
  for (const { reg } of outputs) {
    largestRegister = Math.max(largestRegister, reg);
  }
  return {
    order: Uint32Array.from(written, ({ index }) => index),
    words: Uint32Array.from(written, ({ word }) => word),
    owners: Int32Array.from(written, ({ owner }) => owner),
    limits: Uint8Array.from(written, ({ limit }) => limit),
    values: new Float32Array(written.length),
    targets,
    block,
    floats: new Float32Array(block.buffer, block.byteOffset, block.length),
    targetSteps: new Uint32Array(targets.length),
    instanceSteps: new Uint32Array(table.header.instances.length),
    largestRegister,
    count: { steps: 0 },
  };
};

/**
 * Where the outputs go, kept for a table and its outputs.
 *
 * @param table - The artifact's table.
 * @param outputs - The artifact's outputs.
 * @returns The layout.
 */
const layoutFor = (table: FaceTable, outputs: readonly ArtifactOutput[]): Layout => {
  let byOutputs = layouts.get(table);
  if (!byOutputs) {
    byOutputs = new WeakMap();
    layouts.set(table, byOutputs);
  }
  let layout = byOutputs.get(outputs);
  if (!layout) {
    layout = layoutOf(table, outputs);
    byOutputs.set(outputs, layout);
  }
  return layout;
};

/**
 * The faces that each output changes: the one whose word it writes, and the `offsetOf` faces on that one.
 *
 * @param table - The artifact's table.
 * @param outputs - The artifact's outputs.
 * @returns By output index, `[part, face]` of each; none for an output that moves an instance.
 */
export const facesOfOutputs = (
  table: FaceTable,
  outputs: readonly ArtifactOutput[],
): ReadonlyArray<ReadonlyArray<readonly [part: number, face: number]>> => {
  const { order, owners, targets } = layoutFor(table, outputs);
  const faces: Array<ReadonlyArray<readonly [part: number, face: number]>> = [];
  for (const [position, output] of order.entries()) {
    const target = targets[owners[position]!];
    faces[output] = target
      ? [target, ...target.dependents.map((index) => targets[index]!)].map(({ part, face }) => [part, face])
      : [];
  }
  return faces;
};

/** The value of every output, by output index; a register file is read through the outputs. */
const readerOf = (
  outputs: readonly ArtifactOutput[],
  values: OutputValues,
  { largestRegister }: Layout,
): ((output: number) => number) => {
  if ('lane' in values) {
    // Plain JavaScript, or a plan whose type was widened, can bring another lane.
    const { lane }: Readonly<{ lane: string }> = values;
    if (lane !== 'program') {
      throw new RangeError(`A plan of the ${lane} lane is not drawn: the step needs the kernel.`);
    }
    if (values.outputs.length !== outputs.length) {
      throw new RangeError(`The plan holds ${values.outputs.length} outputs; the artifact has ${outputs.length}.`);
    }
    return (output) => values.outputs[output]!;
  }
  if (values.length <= largestRegister) {
    throw new RangeError(`The outputs read register ${largestRegister}; ${values.length} registers were given.`);
  }
  return (output) => values[outputs[output]!.reg]!;
};

/**
 * Write one step of a program into a table, in place: every output whose `f32` differs from the table's word, then the
 * boxes of the faces those words belong to (T5). Apply it to the artifact's own `table` and nothing else,
 * and only with values whose guards passed: `planPreview`'s `program` plan. A step is applied whole or not at all.
 *
 * Every output is compared, not only the plan's `moved` ones, so a parameter that returned to its base takes its words
 * back with it. Where each output goes is worked out on the first call for a table and its outputs, so pass the same
 * two objects at every step; later calls allocate only for what changed.
 *
 * The world bounds in `table.header.bounds` are the base build's and do not follow the drag.
 *
 * @param input - The table, its outputs, their values at the step and the check of what they draw.
 * @returns What changed; empty when nothing did.
 * @throws {RangeError} When the step needs the kernel: the plan is not a `program` plan, a value or a box is not finite as
 *   an `f32`, a radius or a weight is not positive, or `check` finds a crossed outline, a misplaced hole, a trim outside
 *   its face or two faces over each other. Also when the values do not belong to these outputs, or an output
 *   addresses a word this table does not have. The table is then unchanged.
 * @public
 *
 * @example <caption>One step of a drag</caption>
 * ```typescript
 * import { applyOutputs } from '@taucad/brep-table-core';
 * import type { TracedArtifact } from '@taucad/brep-table-core';
 * import { planPreview } from '@taucad/scalar-core';
 *
 * declare const artifact: TracedArtifact;
 * declare const presenter: { writeWords(start: number, words: Uint32Array): void; indexTrims(): void };
 *
 * const plan = planPreview(artifact, { '/width': 45 });
 * if (plan.lane === 'program') {
 *   const { ranges } = applyOutputs({ table: artifact.table, outputs: artifact.outputs, values: plan });
 *   for (const { start, words } of ranges) {
 *     presenter.writeWords(start, words);
 *   }
 *   presenter.indexTrims();
 * }
 * ```
 */
export function applyOutputs({ table, outputs, values: given, check }: ApplyOutputsInput): AppliedOutputs {
  const layout = layoutFor(table, outputs);
  const valueOf = readerOf(outputs, given, layout);
  const { order, words, owners, limits, values, targets, block, floats, targetSteps, instanceSteps, count } = layout;
  for (const [position, output] of order.entries()) {
    const exact = valueOf(output);
    const value = Math.fround(exact);
    if (!Number.isFinite(value)) {
      throw new RangeError(`Output ${output} is ${exact}, not a finite f32: the step needs the kernel (I10).`);
    }
    if (limits[position]! > 0 && !(value > 0 || (value === 0 && limits[position] === 2))) {
      throw new RangeError(
        `Output ${output} is ${exact}, a radius or weight that is not positive: the step needs the kernel.`,
      );
    }
    values[position] = value;
  }

  count.steps += 1;
  const step = count.steps;
  const runs: Array<[start: number, end: number]> = [];
  const touched: Target[] = [];
  const instances: number[] = [];
  /** Every word written, with what it held, for a step that cannot be finished. */
  const undo: Array<[word: number, bits: number]> = [];
  const touch = (index: number): void => {
    if (targetSteps[index] !== step) {
      targetSteps[index] = step;
      touched.push(targets[index]!);
    }
  };
  for (const [position, word] of words.entries()) {
    const value = values[position]!;
    if (floats[word] === value) {
      continue;
    }
    undo.push([word, block[word]!]);
    floats[word] = value;
    const last = runs.at(-1);
    if (last && word - last[1] <= joinedGap) {
      last[1] = word + 1;
    } else {
      runs.push([word, word + 1]);
    }
    const owner = owners[position]!;
    if (owner >= 0) {
      touch(owner);
    } else if (instanceSteps[-1 - owner] !== step) {
      instanceSteps[-1 - owner] = step;
      instances.push(-1 - owner);
    }
  }
  // `touched` grows while it is walked: a base brings the faces offset from it.
  try {
    for (const { words: part, face, boxes, dependents } of touched) {
      for (const dependent of dependents) {
        touch(dependent);
      }
      if (part.faces[face * recordWords.face] === faceKind.offsetOf && !((offsetRadius(part, face) ?? 1) > 0)) {
        throw new RangeError(`Face ${face} is offset to a radius that is not positive: the step needs the kernel.`);
      }
      for (const [start, end] of boxes) {
        for (let word = start; word < end; word++) {
          undo.push([word, block[word]!]);
        }
      }
      recomputeFaceBoxes(part, face);
      for (const [start, end] of boxes) {
        if (!floats.subarray(start, end).every((value) => Number.isFinite(value))) {
          throw new RangeError(`A box of face ${face} is not finite as an f32: the step needs the kernel.`);
        }
        if (start < end) {
          runs.push([start, end]);
        }
      }
    }
    const finding =
      touched.length === 0
        ? undefined
        : check?.findingOf(
            table,
            touched.map(({ part, face }) => [part, face]),
          );
    if (finding) {
      throw new RangeError(
        `Face ${finding.face} of part ${finding.part} is not sound (${finding.test}): the step needs the kernel.`,
      );
    }
  } catch (error) {
    for (const [word, bits] of undo.reverse()) {
      block[word] = bits;
    }
    throw error;
  }

  runs.sort((a, b) => a[0] - b[0]);
  const ranges: WordRange[] = [];
  for (let index = 0; index < runs.length; ) {
    const [start] = runs[index]!;
    let end = start;
    for (; index < runs.length && (end === start || runs[index]![0] - end <= joinedGap); index++) {
      end = Math.max(end, runs[index]![1]);
    }
    ranges.push({ start, words: block.subarray(start, end) });
  }
  return { ranges, faces: touched.map(({ part, face }) => [part, face]), instances };
}
