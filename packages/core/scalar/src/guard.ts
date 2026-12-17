import type { ScalarGuard, ScalarGuardSource } from '#contract.js';

/**
 * Default guard margins by source, version 0 (D30; W32 tests them, G2 freezes them). `rule` and `topology`: 1e-4 mm
 * in the guard's own length, ten times the larger lag X4 measured. `script`: none, so the guard fails at equality.
 * `solve`: 0 on a register that holds `solveResidualLimit - residual`.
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
 * The indices of the guards that fail on `registers`, in guard order. Every guard is checked, so a host that
 * evaluates only a cone still tests the whole set at every step (I10).
 * @param guards - The guards.
 * @param registers - The register file after evaluation.
 * @returns The failing guard indices; empty when all pass.
 * @public
 */
export function failedScalarGuards(guards: readonly ScalarGuard[], registers: Float64Array): number[] {
  const failed: number[] = [];
  for (const [index, guard] of guards.entries()) {
    if (!passesScalarGuard(registers[guard.reg] ?? Number.NaN, guard.margin)) {
      failed.push(index);
    }
  }
  return failed;
}
