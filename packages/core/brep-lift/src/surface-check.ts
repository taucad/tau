/**
 * The host check: the previous artifact's program, evaluated at the values a new table was
 * built at, against that table. It compares the surfaces and trims the two tables draw, not their raw words: a kernel
 * may move a plane's origin inside the plane with the outline, and may bake a pose into a part's records that the
 * program holds in an instance transform. Neither is a difference. It asks for no kernel run: the table is the
 * answer to the user's own edit.
 */
import { compareOutputs } from '@taucad/brep-table-core';
import type { FaceTable, OutputComparison, TracedArtifact } from '@taucad/brep-table-core';
import { createScalarEvaluator, planPreview } from '@taucad/scalar-core';

import { demoteSlots, liftAngleTolerance, liftWordTolerance } from '#check.js';

/**
 * What the check reads of the previous artifact.
 * @public
 */
export type CheckedArtifact = Pick<TracedArtifact, 'table' | 'slots' | 'structural' | 'program' | 'outputs' | 'guards'>;

/**
 * What one check found.
 * @public
 */
export type TableCheck = Readonly<{
  /**
   * - `no-claim`: the program promised nothing at these values: its plan is the kernel lane, nothing changed, or the
   *   structure changed with a `first-order` parameter.
   * - `agrees`: every value compared is within tolerance.
   * - `differs`: some value is not, or the structure changed under a program that promised it.
   */
  outcome: 'no-claim' | 'agrees' | 'differs';
  /** The previous artifact's structure: the demotions hold for its life. */
  structure: string;
  /** Pointers to demote to `first-order` with `check-failed`; empty unless the outcome is `differs`. */
  demoted: readonly string[];
  /** The largest difference of a value the program promised, in the value's own unit (mm or radians). */
  maxError: number;
}>;

/** The moved parameters behind the differences: those in the cones of the differing words. */
const causesOf = (
  { program, slots, outputs }: CheckedArtifact,
  moved: readonly number[],
  { differing, unattributed }: OutputComparison,
): readonly number[] => {
  if (unattributed || moved.length === 1) {
    return moved;
  }
  const evaluator = createScalarEvaluator({ program, slots: slots.map((slot) => slot.base) });
  const causes = new Set<number>();
  for (const output of differing) {
    const reaching = moved.filter((slot) => evaluator.dependsOn(outputs[output]!.reg, slot));
    if (reaching.length === 0) {
      return moved;
    }
    for (const slot of reaching) {
      causes.add(slot);
    }
  }
  return moved.filter((slot) => causes.has(slot));
};

/**
 * Check the previous artifact's program against the table that just arrived, fresh or from a cache: evaluate it at the
 * new values and compare what it would have drawn with what the kernel drew. Lengths agree within
 * {@link liftWordTolerance} or two `f32` steps of the value, whichever is larger, and angles within
 * {@link liftAngleTolerance}. A plane is compared without regard to where its frame sits inside it (its trims are
 * compared where they fall), and a posed part by where its transform puts it, radii included.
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
  const nothing = { structure, demoted: [], maxError: 0 } as const;
  const plan = planPreview(artifact, changed);
  if (plan.lane === 'kernel') {
    return { outcome: 'no-claim', ...nothing };
  }
  const moved = artifact.slots.flatMap(({ base }, index) => (plan.slots[index] === base ? [] : [index]));
  if (moved.length === 0) {
    return { outcome: 'no-claim', ...nothing };
  }
  const pointersOf = (slots: readonly number[]): string[] => [
    ...new Set(slots.map((slot) => artifact.slots[slot]!.pointer)),
  ];
  if (table.header.structure !== structure) {
    // A first-order parameter never promised the structure.
    return plan.lane === 'anchors'
      ? { outcome: 'no-claim', ...nothing }
      : { outcome: 'differs', ...nothing, demoted: pointersOf(moved) };
  }
  const findings = compareOutputs({ ...artifact, values: plan.outputs }, table, {
    length: liftWordTolerance,
    angle: liftAngleTolerance,
    everyWord: plan.lane === 'program',
  });
  const { maxError } = findings;
  return findings.differing.length === 0 && !findings.unattributed
    ? { outcome: 'agrees', structure, demoted: [], maxError }
    : { outcome: 'differs', structure, demoted: pointersOf(causesOf(artifact, moved, findings)), maxError };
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
