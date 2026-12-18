/**
 * `@taucad/brep-lift-core`: the lift turns a traced build and the kernel's face table at the base into a word program
 * whose outputs are table words, with guards and a level for each slot (charter W32). It reads topology from the
 * kernel's table and recomputes numbers; it never predicts topology. Kernel-neutral (I5): it imports no kernel; a
 * kernel plugin maps its operations to the rule vocabulary.
 */
export { lift, liftBaseTolerance, liftMatchTolerance } from '#lift.js';
export { liftRuleFamilies, liftRuleNames } from '#rules.js';
export { finderClauseTolerance } from '#finder.js';
export { newtonIterations } from '#solve.js';
export { checkAllParametersMoved, compareLiftedWords, demoteSlots, liftWordTolerance } from '#check.js';
export type { AllParametersMovedCheck, LiftComparison, LiftWordFailure } from '#check.js';
export type {
  LiftedArtifact,
  LiftExpression,
  LiftFamilyName,
  LiftFamilyOverrides,
  LiftInput,
  LiftNode,
  LiftOutput,
  LiftResult,
  LiftRuleName,
  LiftScriptGuard,
  LiftStatistics,
  Shadows,
  TracedOperation,
} from '#types.js';
