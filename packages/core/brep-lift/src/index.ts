/**
 * `@taucad/brep-lift-core`: the lift turns a traced build and the kernel's face table at the base into a word program
 * whose outputs are table words, with guards and a level for each slot (charter W32). It reads topology from the
 * kernel's table and recomputes numbers; it never predicts topology. Kernel-neutral (I5): it imports no kernel; a
 * kernel plugin maps its operations to the rule vocabulary. The rule families are on the `/rules` subpath. The checks that compare a program with kernel words in
 * continuous integration are on the `/check` subpath.
 */
export { lift, liftSteps } from '#lift.js';
export type {
  AskedEdge,
  LiftedArtifact,
  LiftExpression,
  LiftFamilyName,
  LiftInput,
  LiftInterpreter,
  LiftNode,
  LiftOutput,
  LiftResult,
  LiftRuleName,
  LiftScriptGuard,
  LiftStatistics,
  Shadows,
  TracedOperation,
} from '#types.js';
