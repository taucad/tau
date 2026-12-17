/**
 * `@taucad/scalar-core`: the word program over parameter slots. The instruction set, a program builder with
 * common-subexpression elimination and an optimizer, the 64-bit CPU evaluator with cone-limited evaluation, guards
 * with margins, slot binding and `planPreview`. Kernel-neutral (I5).
 *
 * Subpaths: `./tracer` (the scalar runtime and tracer, for a kernel worker), `./rewrite` (the source rewrite, for a
 * bundler) and `./binary` (the program's provisional binary form).
 */
export { applyScalarOp, scalarOpArity, scalarOpCode, scalarOps } from '#instruction.js';
export type { ScalarOp, ScalarRegisterOp } from '#instruction.js';
export {
  createScalarProgramBuilder,
  optimizeScalarProgram,
  scalarProgramOps,
  validateScalarProgram,
} from '#program.js';
export type {
  ScalarProgram,
  ScalarProgramBuilder,
  ScalarProgramOptimization,
  ScalarProgramOptimizeInput,
} from '#program.js';
export { createScalarEvaluator, evaluateScalarProgram } from '#evaluate.js';
export type { ScalarEvaluator, ScalarEvaluatorInput } from '#evaluate.js';
export { failedScalarGuards, passesScalarGuard, scalarGuardMargins, solveResidualLimit } from '#guard.js';
export { scalarReasons } from '#contract.js';
export type {
  ScalarGuard,
  ScalarGuardSource,
  ScalarLevel,
  ScalarOutput,
  ScalarPreviewSubject,
  ScalarReason,
  ScalarSlot,
  ScalarSlotDomain,
  ScalarStructural,
} from '#contract.js';
export { planPreview, scalarSlotValue } from '#plan.js';
export type { ScalarKernelCause, ScalarPreviewPlan } from '#plan.js';
