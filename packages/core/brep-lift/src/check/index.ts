/**
 * `@taucad/brep-lift-core/check`: the comparisons of a lifted program with kernel words, for continuous integration
 * (Q12, G2 ruling 10). `compareLiftedWords` against the contract's two tolerances, the all-parameters-moved check and
 * the demotion a failed check applies for the life of a structure (D33).
 */
export {
  checkAllParametersMoved,
  compareLiftedWords,
  demoteSlots,
  liftAngleTolerance,
  liftWordTolerance,
} from '#check.js';
export type { AllParametersMovedCheck, LiftComparison, LiftWordFailure } from '#check.js';
