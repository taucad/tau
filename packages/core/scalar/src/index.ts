/**
 * `@taucad/scalar-core`: the word program over parameter slots. The instruction set, a program builder with
 * common-subexpression elimination and an optimizer, the 64-bit CPU evaluator with cone-limited evaluation, guards
 * with margins, slot binding and `planPreview`. Kernel-neutral (I5).
 *
 * Subpath: `./tracer` (the scalar runtime and tracer, for a kernel worker). The source rewrite that calls the runtime
 * belongs to the kernel plugin that traces. A `ScalarProgram`'s three arrays are the artifact container's `programOps`, `programArgs` and
 * `programConstants` sections (parametric § 2); the container itself is written and read by
 * `@taucad/brep-table-core`.
 */
export { applyScalarOp, scalarOpArity, scalarOpCode, scalarOps } from '#instruction.js';
export type { ScalarOp, ScalarRegisterOp } from '#instruction.js';
export {
  createScalarProgramBuilder,
  optimizeScalarProgram,
  pruneScalarProgramSteps,
  scalarProgramOps,
  scalarProgramLimits,
  scalarSlotMaskSteps,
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
export {
  failedScalarGuards,
  passesScalarGuard,
  scalarGuardMargins,
  solveResidualLimit,
  validateScalarGuards,
} from '#guard.js';
export { scalarReasons } from '#contract.js';
export type {
  ScalarGuard,
  ScalarGuardSource,
  ScalarIssue,
  ScalarIssueCode,
  ScalarLevel,
  ScalarName,
  ScalarOutput,
  ScalarPreviewSubject,
  ScalarReason,
  ScalarSlot,
  ScalarStructural,
} from '#contract.js';
export { remapScalarNames, validateScalarNames } from '#bound.js';
export { planPreview, scalarSlotValue } from '#plan.js';
export type { ScalarKernelCause, ScalarPreviewPlan } from '#plan.js';
export { pullScalarRates, scalarRates, scalarReach } from '#rates.js';
export type { ScalarReach } from '#rates.js';
