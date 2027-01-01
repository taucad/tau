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
import type { Shadows } from '@taucad/brep-lift-core';
import { createScalarEvaluator, planPreview } from '@taucad/scalar-core';
import type { AssembledProgram } from '#parametric/assemble.js';
import { compareSurfaces } from '#parametric/compare-surfaces.js';
import type { SurfaceComparison } from '#parametric/compare-surfaces.js';
import type { Steps } from '#parametric/steps.js';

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
  compare: (commit: Commit) => Steps<CommitComparison | undefined>;
  /** Keep the artifact of the latest commit; without a program nothing is compared next time. */
  keep: (commit: Commit, traced: AssembledProgram | undefined) => void;
  /** Parameters demoted for a structure. */
  demoted: (structure: string) => ReadonlySet<string>;
};

/** Structures whose demotions are kept; the least recently used is dropped. */
const structureLimit = 64;
const none: ReadonlySet<string> = new Set();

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

/** The part an instance places. */
const partOf = (table: FaceTable, instance: number): number => table.header.instances[instance]!.part;

type Previous = Readonly<{ commit: Commit; traced: AssembledProgram }>;

/** The predicted words and transforms against the kernel's, for two builds of one structure. */
function* disagreements(
  { traced, commit: before }: Previous,
  commit: Commit,
  { registers, everyWord }: Readonly<{ registers: ArrayLike<number>; everyWord: boolean }>,
): Steps<SurfaceComparison> {
  const poses = Map.groupBy(
    traced.outputs.flatMap((output) => (output.instance === undefined ? [] : [output])),
    ({ instance }) => partOf(before.table, instance),
  );
  const outputs = Map.groupBy(
    traced.outputs.flatMap((output) => (output.instance === undefined ? [output] : [])),
    ({ part }) => part,
  );
  const found: SurfaceComparison = { registers: [], unwritten: false, words: 0, maxWordError: 0 };
  for (const [part, base] of before.shadows.entries()) {
    const placed = Map.groupBy(poses.get(part) ?? [], ({ instance }) => instance);
    // An unposed part is compared once, where it is; a posed one under each transform.
    for (const posed of placed.size > 0 ? placed.values() : [undefined]) {
      const values = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
      for (const { reg, component } of posed ?? []) {
        values[component] = registers[reg]!;
      }
      const compared = yield* compareSurfaces({
        table: before.table,
        part,
        base,
        kernel: commit.shadows[part]!,
        outputs: outputs.get(part) ?? [],
        registers,
        everyWord,
        ...(posed ? { pose: { values, registers: posed.map(({ reg }) => reg) } } : {}),
      });
      found.registers.push(...compared.registers);
      found.unwritten ||= compared.unwritten;
      found.words += compared.words;
      found.maxWordError = Math.max(found.maxWordError, compared.maxWordError);
    }
  }
  return found;
}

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
    *compare(commit) {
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
      // The plan builds one evaluator and the comparison another: each is a slice of its own.
      yield;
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
      yield;
      const { registers, unwritten, maxWordError, words } = yield* disagreements(previous, commit, {
        registers: evaluator.registers,
        everyWord: plan.lane === 'program',
      });
      if (registers.length === 0 && !unwritten) {
        return { words, maxWordError, demoted: [] };
      }
      const moved = traced.slots.flatMap(({ pointer }, index) =>
        Object.hasOwn(changed, pointer) ? [{ pointer, index }] : [],
      );
      const reaching = moved.filter(({ index }) => registers.some((register) => evaluator.dependsOn(register, index)));
      // A word that should have moved and did not has no moved slot in its cone: any of them may be the cause.
      const constant =
        unwritten || registers.some((register) => !moved.some(({ index }) => evaluator.dependsOn(register, index)));
      const cause = (constant ? moved : reaching).map(({ pointer }) => pointer);
      demote(structure, cause);
      return { words, maxWordError, demoted: cause };
    },
  };
};
