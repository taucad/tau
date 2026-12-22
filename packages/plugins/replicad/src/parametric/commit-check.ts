/**
 * The comparison at commit and the demotions it leaves (charter W33; D33 as ruled at G2, ruling 10).
 *
 * When the user commits new parameter values the kernel builds and extracts their table anyway. The program of the
 * previous artifact, evaluated at those values, must agree with that table: a lifted word within the contract's
 * tolerance, a posed part by its surfaces under the predicted transform, and the structure itself when every moved
 * parameter was `exact` or `pose`. Where it does not, the parameters that moved are demoted to `first-order` with
 * `check-failed` for the life of that structure. The comparison reads the commit's own build and never asks for one
 * (I8), and it judges nothing where the program made no claim: outside its guards, or when a structural parameter moved.
 *
 * @internal
 */
import type { FaceTable } from '@taucad/brep-table-core';
import { compareLiftedWords, liftWordTolerance } from '@taucad/brep-lift-core/check';
import type { LiftedArtifact, LiftOutput, Shadows } from '@taucad/brep-lift-core';
import { createScalarEvaluator, planPreview } from '@taucad/scalar-core';
import type { ScalarEvaluator, ScalarPreviewPlan } from '@taucad/scalar-core';
import type { AssembledProgram } from '#parametric/assemble.js';

/** A build the comparison can judge or be judged by. @internal */
export type Commit = Readonly<{
  parameters: Readonly<Record<string, unknown>>;
  table: FaceTable;
  shadows: Shadows;
}>;

/** What one comparison found. @internal */
export type CommitComparison = Readonly<{
  words: number;
  /** Largest difference of a table word, in mm (angles in radians). */
  maxWordError: number;
  /** Pointers demoted for the previous artifact's structure. */
  demoted: readonly string[];
}>;

/** The demotions of one document's program source. @internal */
export type CommitMemo = {
  /** Compare the last kept artifact with a new commit; undefined when it makes no claim there. */
  compare: (commit: Commit) => CommitComparison | undefined;
  /** Keep the artifact of the latest commit; without a program nothing is compared next time. */
  keep: (commit: Commit, traced: AssembledProgram | undefined) => void;
  /** Parameters demoted for a structure. */
  demoted: (structure: string) => ReadonlySet<string>;
};

/** Structures whose demotions are kept; the least recently used is dropped. */
const structureLimit = 64;
const none: ReadonlySet<string> = new Set();

/** Words before the scalars of an analytic surface record: origin, x, y and z. */
const frameWords = 12;
const lastAnalyticKind = 4;

/** Every leaf of a parameter value by JSON pointer. */
const leavesOf = (value: unknown, pointer = '', out = new Map<string, unknown>()): Map<string, unknown> => {
  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      leavesOf(item, `${pointer}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`, out);
    }
  } else {
    out.set(pointer, value);
  }
  return out;
};

const changedLeaves = (
  from: Readonly<Record<string, unknown>>,
  to: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  const before = leavesOf(from);
  const after = leavesOf(to);
  const changed: Record<string, unknown> = {};
  for (const pointer of new Set([...before.keys(), ...after.keys()])) {
    if (!Object.is(before.get(pointer), after.get(pointer))) {
      changed[pointer] = after.get(pointer);
    }
  }
  return changed;
};

/** Apply a 4 by 3 transform (x, y and z axes, then translation) to a point, or to a direction. */
const applied = (transform: readonly number[], [x, y, z]: readonly number[], point: boolean): number[] =>
  [0, 1, 2].map(
    (row) =>
      transform[row]! * x! + transform[3 + row]! * y! + transform[6 + row]! * z! + (point ? transform[9 + row]! : 0),
  );

/** The part an instance places. */
const partOf = (table: FaceTable, instance: number): number => table.header.instances[instance]!.part;

type Previous = Readonly<{ commit: Commit; traced: AssembledProgram }>;
type PosedOutputs = ReadonlyMap<number, ReadonlyArray<Readonly<{ reg: number; component: number }>>>;

/** Registers of outputs whose word the kernel does not confirm, and what was compared. */
type Disagreement = { readonly registers: number[]; maxWordError: number; words: number };

/**
 * Compare a posed part's analytic surfaces with the kernel's, under the transform the program predicts. The kernel's
 * words hold the part where it now is; the program's hold it where it was, beside the transform.
 */
// oxlint-disable-next-line max-params -- the previous build, the new one, the part, its transform and the registers.
const comparePosed = (
  { commit: before, traced }: Previous,
  commit: Commit,
  instance: number,
  posed: ReadonlyArray<Readonly<{ reg: number; component: number }>>,
  { registers, everyWord }: Readonly<{ registers: ArrayLike<number>; everyWord: boolean }>,
): Disagreement => {
  const transform = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
  for (const { reg, component } of posed) {
    transform[component] = registers[reg]!;
  }
  const part = partOf(before.table, instance);
  const surfaces = Float64Array.from(before.shadows[part]!.surfaces);
  const writers = new Map<number, number>();
  for (const output of traced.outputs) {
    if (output.part === part && output.section === 'surfaces') {
      surfaces[output.word] = registers[output.reg]!;
      writers.set(output.word, output.reg);
    }
  }
  const faces = before.table.words(part, 'faces');
  const kernel = commit.shadows[part]!.surfaces;
  let maxWordError = 0;
  let words = 0;
  const disagreeing: number[] = [];
  for (let face = 0; face * 16 < faces.length; face++) {
    const offset = faces[face * 16 + 1]!;
    const written = Array.from({ length: frameWords }, (_, word) => writers.get(offset + word));
    if (faces[face * 16]! > lastAnalyticKind || !(everyWord || written.every((register) => register !== undefined))) {
      continue;
    }
    let failed = false;
    for (let axis = 0; axis < frameWords; axis += 3) {
      const at = offset + axis;
      const expected = applied(transform, [surfaces[at]!, surfaces[at + 1]!, surfaces[at + 2]!], axis === 0);
      for (const [index, value] of expected.entries()) {
        const error = Math.abs(value - (kernel[at + index] ?? Number.NaN));
        failed ||= !(error <= liftWordTolerance);
        maxWordError = Math.max(maxWordError, Number.isFinite(error) ? error : Number.POSITIVE_INFINITY);
        words += 1;
      }
    }
    if (failed) {
      disagreeing.push(...posed.map(({ reg }) => reg), ...written.filter((register) => register !== undefined));
    }
  }
  return { registers: disagreeing, maxWordError, words };
};

/** The predicted words and transforms against the kernel's, for two builds of one structure. */
// oxlint-disable-next-line max-params -- the previous build, the new one, the plan at its values and the evaluator.
const disagreements = (
  previous: Previous,
  commit: Commit,
  { lane, slots }: Exclude<ScalarPreviewPlan, { lane: 'kernel' }>,
  evaluator: ScalarEvaluator,
): Disagreement => {
  const { traced, commit: before } = previous;
  const posedOutputs: PosedOutputs = Map.groupBy(
    traced.outputs.flatMap((output) => (output.instance === undefined ? [] : [output])),
    ({ instance }) => instance,
  );
  const posedParts = new Set([...posedOutputs.keys()].map((instance) => partOf(before.table, instance)));
  const outputs = traced.outputs.flatMap((output): LiftOutput[] =>
    output.instance === undefined && !(output.section === 'surfaces' && posedParts.has(output.part)) ? [output] : [],
  );
  const lifted: Pick<LiftedArtifact, 'program' | 'outputs' | 'guards'> = { ...traced, outputs };
  const comparison = compareLiftedWords(lifted, slots, commit.shadows);
  const found: Disagreement = {
    registers: comparison.failures.map(({ output }) => outputs[output]!.reg),
    maxWordError: comparison.maxWordError,
    words: comparison.words,
  };
  for (const [instance, posed] of posedOutputs) {
    const part = comparePosed(previous, commit, instance, posed, {
      registers: evaluator.registers,
      everyWord: lane === 'program',
    });
    found.registers.push(...part.registers);
    found.maxWordError = Math.max(found.maxWordError, part.maxWordError);
    found.words += part.words;
  }
  return found;
};

/**
 * The comparison memo of one document's program source. A source edit starts a new one.
 * @returns The memo.
 * @internal
 */
export const createCommitMemo = (): CommitMemo => {
  let previous: Previous | undefined;
  const structures = new Map<string, Set<string>>();

  const demoted = (structure: string): ReadonlySet<string> => {
    const known = structures.get(structure);
    if (known === undefined) {
      return none;
    }
    structures.delete(structure);
    structures.set(structure, known);
    return known;
  };
  const demote = (structure: string, pointers: readonly string[]): void => {
    structures.set(structure, new Set([...demoted(structure), ...pointers]));
    const [oldest] = structures.keys();
    if (structures.size > structureLimit && oldest !== undefined) {
      structures.delete(oldest);
    }
  };

  return {
    demoted,
    keep(commit, traced) {
      previous = traced ? { commit, traced } : undefined;
    },
    compare(commit) {
      if (previous === undefined) {
        return undefined;
      }
      const { traced, commit: before } = previous;
      const changed = changedLeaves(before.parameters, commit.parameters);
      const pointers = Object.keys(changed);
      if (pointers.length === 0) {
        return undefined;
      }
      const plan = planPreview(traced, changed);
      if (plan.lane === 'kernel') {
        return undefined;
      }
      const { structure } = before.table.header;
      if (commit.table.header.structure !== structure) {
        if (plan.lane === 'anchors') {
          // A first-order parameter never claimed the structure.
          return undefined;
        }
        demote(structure, pointers);
        return { words: 0, maxWordError: 0, demoted: pointers };
      }
      const evaluator = createScalarEvaluator({ program: traced.program, slots: plan.slots });
      const { registers, maxWordError, words } = disagreements(previous, commit, plan, evaluator);
      if (registers.length === 0) {
        return { words, maxWordError, demoted: [] };
      }
      const moved = traced.slots.flatMap(({ pointer }, index) =>
        Object.hasOwn(changed, pointer) ? [{ pointer, index }] : [],
      );
      const reaching = moved.filter(({ index }) => registers.some((register) => evaluator.dependsOn(register, index)));
      // A word that should have moved and did not has no moved slot in its cone: any of them may be the cause.
      const constant = registers.some((register) => !moved.some(({ index }) => evaluator.dependsOn(register, index)));
      const cause = (constant ? moved : reaching).map(({ pointer }) => pointer);
      demote(structure, cause);
      return { words, maxWordError, demoted: cause };
    },
  };
};
