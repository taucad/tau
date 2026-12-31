/**
 * Checks of a lifted program against kernel words. `compareLiftedWords` is the comparison every check uses: the
 * program's outputs at some slot values against the kernel's 64-bit words of a build at those values with the base's
 * structure. The all-parameters-moved check (`checkAllParametersMoved`) runs in continuous integration only, never at
 * run time (Q12, G2 ruling 10): one kernel result with every live slot moved at once to a generic point inside the
 * guards, every output compared; a failure demotes the slots in the failing words' cones to `first-order` with
 * `check-failed` for the life of the structure (D33).
 */
import { createScalarEvaluator, failedScalarGuards } from '@taucad/scalar-core';
import type { ScalarReason, ScalarSlot } from '@taucad/scalar-core';

import type { LiftedArtifact, Shadows } from '#types.js';

const tau = 2 * Math.PI;

/**
 * The pass line of a lifted word across the guard-valid range (A7), in mm (parametric-v0.md § 8).
 * @public
 */
export const liftWordTolerance = 1e-4;

/**
 * The pass line of an angle output (`angle`, compared modulo 2π), in radians: 1e-4 rad would be 1e-2 mm at a 100 mm
 * radius, so angles have their own line (PA-2 § 3).
 * @public
 */
export const liftAngleTolerance = 1e-6;

/**
 * One output that differs from the kernel's word by more than the tolerance.
 * @public
 */
export type LiftWordFailure = Readonly<{ output: number; error: number }>;

/**
 * The result of comparing a program's outputs with kernel words.
 * @public
 */
export type LiftComparison = Readonly<{
  /** Largest difference over every output (angles modulo 2π, in radians). */
  maxWordError: number;
  words: number;
  failures: readonly LiftWordFailure[];
  /** Indices of the guards that fail at these slot values. */
  failedGuards: readonly number[];
}>;

/**
 * Evaluate the program at `slots` and compare every output with the kernel's word in `shadows`, against
 * {@link liftWordTolerance} (angle outputs against {@link liftAngleTolerance}). The tolerances are contract numbers,
 * not the caller's policy, so they are not parameters.
 * @param artifact - The lifted artifact.
 * @param slots - Slot values, one a slot.
 * @param shadows - The kernel's 64-bit words of a build at those values, with the artifact's structure.
 * @returns The comparison.
 * @public
 */
export function compareLiftedWords(
  artifact: Pick<LiftedArtifact, 'program' | 'outputs' | 'guards'>,
  slots: ArrayLike<number>,
  shadows: Shadows,
): LiftComparison {
  const { registers } = createScalarEvaluator({
    program: artifact.program,
    slots,
  });
  let maxWordError = 0;
  const failures: LiftWordFailure[] = [];
  for (const [index, output] of artifact.outputs.entries()) {
    const kernel = shadows[output.part]?.[output.section][output.word] ?? Number.NaN;
    const value = registers[output.reg]!;
    let error = Math.abs(value - kernel);
    if (output.angle) {
      const d = error % tau;
      error = Math.min(d, tau - d);
    }
    if (!Number.isFinite(error) || error > (output.angle ? liftAngleTolerance : liftWordTolerance)) {
      failures.push({
        output: index,
        error: Number.isFinite(error) ? error : Number.POSITIVE_INFINITY,
      });
    }
    if (Number.isFinite(error)) {
      maxWordError = Math.max(maxWordError, error);
    }
  }
  return {
    maxWordError,
    words: artifact.outputs.length,
    failures,
    failedGuards: failedScalarGuards(artifact.guards, registers),
  };
}

/**
 * The result of the all-parameters-moved check.
 * @public
 */
export type AllParametersMovedCheck = LiftComparison &
  Readonly<{
    passed: boolean;
    /** Pointers of the slots in the cones of the failing outputs. */
    demote: readonly string[];
  }>;

/**
 * The all-parameters-moved check (continuous integration only): compare every output with a kernel build at a
 * generic point that moves every live slot at once, inside the guards. It catches what the base-point check cannot:
 * two expressions that coincide at the base (the coincidence trap) and a frame convention that drifts.
 * @param artifact - The lifted artifact.
 * @param slots - Slot values of the generic point; every guard must pass there.
 * @param shadows - The kernel's words of the build at that point (same structure as the base).
 * @returns The comparison, whether it passed and the pointers to demote.
 * @public
 */
export function checkAllParametersMoved(
  artifact: Pick<LiftedArtifact, 'program' | 'outputs' | 'guards' | 'slots'>,
  slots: ArrayLike<number>,
  shadows: Shadows,
): AllParametersMovedCheck {
  const comparison = compareLiftedWords(artifact, slots, shadows);
  if (comparison.failedGuards.length > 0) {
    throw new RangeError(
      `The generic point is outside the guards (${String(comparison.failedGuards.length)} fail); choose a point inside them.`,
    );
  }
  const evaluator = createScalarEvaluator({ program: artifact.program, slots });
  const demote = new Set<string>();
  for (const failure of comparison.failures) {
    const register = artifact.outputs[failure.output]!.reg;
    for (const [index, slot] of artifact.slots.entries()) {
      if (slot.level !== 'structural' && evaluator.dependsOn(register, index)) {
        demote.add(slot.pointer);
      }
    }
  }
  return {
    ...comparison,
    passed: comparison.failures.length === 0,
    demote: [...demote],
  };
}

/**
 * Demote slots for the life of a structure: `first-order` with `reason` (a failed check: `check-failed`).
 * Structural slots are kept, but for one whose reason said that it is right `at-base`.
 * @param slots - The artifact's slots.
 * @param pointers - The pointers to demote.
 * @param reason - The reason.
 * @returns The new slots.
 * @public
 */
export function demoteSlots(
  slots: readonly ScalarSlot[],
  pointers: readonly string[],
  reason: ScalarReason = 'check-failed',
): ScalarSlot[] {
  const set = new Set(pointers);
  return slots.map((slot) => {
    if (!set.has(slot.pointer) || (slot.level === 'structural' && slot.reason !== 'at-base')) {
      return slot;
    }
    return { ...slot, level: slot.level === 'structural' ? 'structural' : 'first-order', reason };
  });
}
