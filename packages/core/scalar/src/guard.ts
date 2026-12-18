import type { ScalarGuard, ScalarGuardSource, ScalarIssue } from '#contract.js';
import { scalarProgramLimits } from '#program.js';

/**
 * The least margin of each guard source, version 0 (D30, frozen at gate G2, ruling 7). `rule` and `topology`: 1e-4 mm
 * in the guard's own length, ten times the larger lag X4 measured. `script`: none, so the guard fails at equality.
 * `solve`: 0 on a register that holds `solveResidualLimit - residual`. A producer may write a larger margin, never a
 * smaller one.
 * @public
 */
export const scalarGuardMargins: Readonly<Record<ScalarGuardSource, number>> = {
  rule: 1e-4,
  topology: 1e-4,
  solve: 0,
  script: 0,
};

/**
 * The largest residual an unrolled solve may leave, in millimetres. A `solve` guard's register holds this minus the
 * residual, so it passes while the residual is under the limit.
 * @public
 */
export const solveResidualLimit = 1e-6;

/**
 * Whether a guard value passes: finite and strictly above the margin.
 * @param value - The guard register's value.
 * @param margin - The guard's margin.
 * @returns `true` when it passes.
 * @public
 */
export function passesScalarGuard(value: number, margin: number): boolean {
  return Number.isFinite(value) && value > margin;
}

/**
 * The margin a guard is tested with: its own, or its source's default when that is larger, so a lowered margin never
 * lets a guard pass. `NaN` (the guard always fails) for a source outside version 0 or a non-finite margin.
 * @param guard - The guard.
 * @returns The margin to test its value against.
 */
export function effectiveGuardMargin(guard: ScalarGuard): number {
  const least = (scalarGuardMargins as Readonly<Record<string, number | undefined>>)[guard.source];
  return least === undefined || !Number.isFinite(guard.margin) ? Number.NaN : Math.max(guard.margin, least);
}

/**
 * The indices of the guards that fail on `registers`, in guard order. Every guard is checked, so a host that
 * evaluates only a cone still tests the whole set at every step (I10). A guard is tested with at least its source's
 * margin in `scalarGuardMargins`, and a guard with an unknown source or a non-finite margin fails.
 * @param guards - The guards.
 * @param registers - The register file after evaluation.
 * @returns The failing guard indices; empty when all pass.
 * @public
 */
export function failedScalarGuards(guards: readonly ScalarGuard[], registers: Float64Array): number[] {
  const failed: number[] = [];
  for (const [index, guard] of guards.entries()) {
    if (!passesScalarGuard(registers[guard.reg] ?? Number.NaN, effectiveGuardMargin(guard))) {
      failed.push(index);
    }
  }
  return failed;
}

/**
 * The problems of a guard list, empty when it is well formed: it holds at most `scalarProgramLimits.guards` guards
 * (`PROGRAM_TOO_LARGE`); every source is `script`, `rule`, `topology` or `solve`, every margin is finite and at least
 * its source's default, every register is below `registers` and every slot index is a whole number below `slots`
 * (`GUARD_INVALID`, parametric § 6).
 * @param guards - The guards to check.
 * @param registers - How many registers the program writes (its instruction count).
 * @param slots - How many slots the artifact has.
 * @returns One issue for each problem, at most 20.
 * @public
 */
export function validateScalarGuards(guards: readonly ScalarGuard[], registers: number, slots: number): ScalarIssue[] {
  if (guards.length > scalarProgramLimits.guards) {
    return [
      {
        code: 'PROGRAM_TOO_LARGE',
        message: `The program has ${String(guards.length)} guards; the limit is ${String(scalarProgramLimits.guards)}.`,
      },
    ];
  }
  const problems: ScalarIssue[] = [];
  const invalid = (guard: number, message: string): void => {
    problems.push({ code: 'GUARD_INVALID', message, guard });
  };
  for (const [index, guard] of guards.entries()) {
    if (problems.length >= 20) {
      break;
    }
    const least = (scalarGuardMargins as Readonly<Record<string, number | undefined>>)[guard.source];
    if (least === undefined) {
      invalid(
        index,
        `Guard ${String(index)} has source "${String(guard.source)}"; the sources are script, rule, topology and solve.`,
      );
    } else if (!Number.isFinite(guard.margin) || guard.margin < least) {
      invalid(
        index,
        `Guard ${String(index)} has margin ${String(guard.margin)}, below the ${guard.source} default of ${String(least)}; a producer may raise a margin, never lower it.`,
      );
    }
    if (!Number.isInteger(guard.reg) || guard.reg < 0 || guard.reg >= registers) {
      invalid(index, `Guard ${String(index)} reads register ${String(guard.reg)} of ${String(registers)}.`);
    }
    const outside = guard.slots.find((slot) => !Number.isInteger(slot) || slot < 0 || slot >= slots);
    if (outside !== undefined) {
      invalid(index, `Guard ${String(index)} names slot ${String(outside)} of ${String(slots)}.`);
    }
  }
  return problems.slice(0, 20);
}
