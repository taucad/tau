/**
 * The host check: the previous artifact's program, evaluated at the values a new table was
 * built at, against that table. It compares the surfaces and trims the two tables draw, not their raw words: a kernel
 * may move a plane's origin inside the plane with the outline, and may bake a pose into a part's records that the
 * program holds in an instance transform. Neither is a difference. It asks for no kernel run: the table is the
 * answer to the user's own edit.
 */
import { compareOutputs } from '@taucad/brep-table-core';
import type { FaceTable, OutputComparison, TracedArtifact } from '@taucad/brep-table-core';
import { createScalarEvaluator, planPreview, scalarGuardMargins } from '@taucad/scalar-core';

import { demoteSlots, liftAngleTolerance, liftWordTolerance } from '#check.js';

/**
 * What the check reads of the previous artifact.
 * @public
 */
export type CheckedArtifact = Pick<
  TracedArtifact,
  'table' | 'slots' | 'structural' | 'program' | 'outputs' | 'guards' | 'names'
>;

/**
 * What one check found.
 * @public
 */
export type TableCheck = Readonly<{
  /**
   * - `no-claim`: the program promised nothing at these values: its plan is the kernel lane, nothing changed, the
   *   structure changed with a `first-order` parameter, or a parameter already demoted by a failed check may explain
   *   every difference.
   * - `agrees`: every value compared is within tolerance.
   * - `differs`: some value is not, or the new table has other faces than a program promised.
   */
  outcome: 'no-claim' | 'agrees' | 'differs';
  /**
   * Whether tables that agree list their faces, loops or corners differently, their structures too perhaps: the program
   * was right, and its outputs still address the previous table alone.
   */
  relisted: boolean;
  /** The previous artifact's structure: the demotions hold for its life. */
  structure: string;
  /** Pointers to demote to `first-order` with `check-failed`; empty unless the outcome is `differs`. */
  demoted: readonly string[];
  /** The largest difference of a value the program promised, in the value's own unit (mm or radians). */
  maxError: number;
  /** What a host counts of a program that failed; present where the outcome is `differs`. */
  difference?: Readonly<{
    /**
     * How near the values are to an edge of the program's guards: the least that a `rule` or `topology` guard is over its
     * margin, in the guard's own unit, or `Infinity` without such a guard. Most guards are lengths in mm. Others are
     * radians, square millimetres, cosines or plain ratios, an end buried in another solid counts a thousandfold, and
     * those that hold an identity give the same 0.0001 or 0.9999 whatever the values are. So it is a hint for a count
     * of failures, and no distance to compare between programs.
     */
    guardDistance: number;
    /** Whether a face that differs has `approximatedTrims`, in either table. */
    approximatedTrims: boolean;
  }>;
}>;

/**
 * The moved parameters behind the differences: those in the cones of the differing words, or all of them when no single
 * word explains a difference. A difference that a parameter demoted by an earlier check may explain is no evidence
 * against another, so beside one only the words that differ by themselves count.
 */
const causesOf = (
  { program, slots, outputs }: CheckedArtifact,
  moved: readonly number[],
  { attributed, unattributed }: OutputComparison,
): readonly number[] => {
  const failed = moved.filter((slot) => slots[slot]!.reason === 'check-failed');
  if (failed.length === 0 && (unattributed || moved.length === 1)) {
    return moved;
  }
  const evaluator = createScalarEvaluator({ program, slots: slots.map((slot) => slot.base) });
  const causes = new Set<number>();
  for (const output of attributed) {
    const reaching = moved.filter((slot) => evaluator.dependsOn(outputs[output]!.reg, slot));
    // A word no moved parameter reaches is one the program should have moved: any of them may be why.
    const suspects = reaching.length === 0 ? moved : reaching;
    if (!suspects.some((slot) => failed.includes(slot))) {
      for (const slot of suspects) {
        causes.add(slot);
      }
    }
  }
  return moved.filter((slot) => causes.has(slot));
};

/** The least that a guard of the rules or the topology is over its margin, whatever its unit. */
const guardDistanceOf = ({ program, guards }: CheckedArtifact, slots: ArrayLike<number>): number => {
  const { registers } = createScalarEvaluator({ program, slots });
  let least = Number.POSITIVE_INFINITY;
  for (const { source, reg, margin } of guards) {
    if (source === 'rule' || source === 'topology') {
      least = Math.min(least, registers[reg]! - Math.max(margin, scalarGuardMargins[source]));
    }
  }
  return least;
};

/**
 * Check the previous artifact's program against the table that just arrived, fresh or from a cache: evaluate it at the
 * new values and compare what it would have drawn with what the kernel drew. Lengths agree within
 * {@link liftWordTolerance} or two `f32` steps of the value, whichever is larger, and angles within
 * {@link liftAngleTolerance}. A plane is compared without regard to where its frame sits inside it, and a cylinder to
 * where its origin sits on its axis (their trims are compared where they fall), and a posed part by where its transform
 * puts it, radii included. The faces of a part are compared as a set, so a kernel that lists the same faces in another
 * order, with loops that start elsewhere or corners on a straight edge, agrees (`relisted`).
 *
 * The program is trusted only inside its guards, so outside them the answer is `no-claim`. The words a drag wrote into
 * the previous table do not change the answer.
 * @param artifact - The previous artifact, with the mask that was applied to it, if any.
 * @param changed - Every parameter whose value in the new build differs from the artifact's base, by JSON pointer, as
 *   `planPreview` takes them.
 * @param table - The new build's table.
 * @returns What was found, and the parameters to demote.
 * @public
 *
 * @example <caption>When a table arrives</caption>
 * ```typescript
 * import { addDemotions, applyDemotions, checkArrivedTable } from '@taucad/brep-lift-core/check';
 * import type { DemotionMask } from '@taucad/brep-lift-core/check';
 * import type { TracedArtifact } from '@taucad/brep-table-core';
 * import { planPreview } from '@taucad/scalar-core';
 *
 * declare const previous: TracedArtifact;
 * declare const arrived: TracedArtifact;
 *
 * // One mask a source; a source edit starts from `{}`.
 * let mask: DemotionMask = {};
 * mask = addDemotions(mask, checkArrivedTable(previous, { '/width': 45 }, arrived.table));
 * const plan = planPreview(applyDemotions(arrived, mask), { '/width': 46 });
 * ```
 */
export function checkArrivedTable(
  artifact: CheckedArtifact,
  changed: Readonly<Record<string, unknown>>,
  table: FaceTable,
): TableCheck {
  const { structure } = artifact.table.header;
  const nothing = { structure, relisted: false, demoted: [], maxError: 0 } as const;
  const plan = planPreview(artifact, changed);
  if (plan.lane === 'kernel') {
    return { outcome: 'no-claim', ...nothing };
  }
  const moved = artifact.slots.flatMap(({ base }, index) => (Object.is(plan.slots[index], base) ? [] : [index]));
  if (moved.length === 0) {
    return { outcome: 'no-claim', ...nothing };
  }
  const pointersOf = (slots: readonly number[]): string[] => [
    ...new Set(slots.map((slot) => artifact.slots[slot]!.pointer)),
  ];
  // A first-order parameter promises the words it writes, and never the structure or the others. One given at its base
  // plans `anchors` too, but takes no promise back.
  const partial = moved.some((slot) => artifact.slots[slot]!.level === 'first-order');
  if (partial && table.header.structure !== structure) {
    return { outcome: 'no-claim', ...nothing };
  }
  const findings = compareOutputs({ ...artifact, values: plan.outputs }, table, {
    length: liftWordTolerance,
    angle: liftAngleTolerance,
    everyWord: !partial,
  });
  const { maxError, relisted } = findings;
  if (findings.differing.length === 0 && !findings.unattributed) {
    return { outcome: 'agrees', structure, relisted, demoted: [], maxError };
  }
  const demoted = pointersOf(causesOf(artifact, moved, findings));
  if (demoted.length === 0) {
    return { outcome: 'no-claim', ...nothing };
  }
  const { approximatedTrims } = findings;
  const difference = { guardDistance: guardDistanceOf(artifact, plan.slots), approximatedTrims };
  return { outcome: 'differs', structure, relisted: false, demoted, maxError, difference };
}

/**
 * The parameters that failed a check, by structure signature: session knowledge of one source, held by the host and
 * never written into an artifact's bytes. Plain data; start from `{}` when the source changes.
 * @public
 */
export type DemotionMask = Readonly<Record<string, readonly string[]>>;

/**
 * A mask with a check's demotions added.
 * @param mask - The source's mask.
 * @param check - What {@link checkArrivedTable} answered.
 * @returns The new mask, or the same one when the check adds nothing.
 * @public
 */
export function addDemotions(mask: DemotionMask, check: Pick<TableCheck, 'structure' | 'demoted'>): DemotionMask {
  const known = mask[check.structure] ?? [];
  const added = check.demoted.filter((pointer) => !known.includes(pointer));
  return added.length === 0 ? mask : { ...mask, [check.structure]: [...known, ...added] };
}

type Maskable = Pick<TracedArtifact, 'structure' | 'slots'>;

/** By artifact, then by its list of pointers in a mask, which a mask keeps until a check adds to it. */
const masked = new WeakMap<Maskable, WeakMap<readonly string[], Maskable>>();

/**
 * The artifact with its masked parameters demoted to `first-order`, `check-failed`: what a host gives `planPreview`.
 * Call it at every step: for one artifact and one mask it answers the same object, which `planPreview` needs to keep
 * its evaluator. The artifact is not changed, and its table and outputs are shared.
 * @param artifact - The artifact as it arrived.
 * @param mask - The source's mask.
 * @returns The artifact to plan with; the same one when no parameter of it is masked.
 * @public
 */
export function applyDemotions<A extends Maskable>(artifact: A, mask: DemotionMask): A {
  const pointers = mask[artifact.structure];
  if (!pointers || !artifact.slots.some((slot) => pointers.includes(slot.pointer))) {
    return artifact;
  }
  let known = masked.get(artifact);
  if (!known) {
    known = new WeakMap();
    masked.set(artifact, known);
  }
  let demoted = known.get(pointers) as A | undefined;
  if (!demoted) {
    demoted = { ...artifact, slots: demoteSlots(artifact.slots, pointers) };
    known.set(pointers, demoted);
  }
  return demoted;
}
