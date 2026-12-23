/**
 * `@taucad/brep-lift-core/rules`: the rule families, behind their own entry so that a host loads them with its first
 * trace. The interpreter turns operations into surfaces, and the finder and boolean guards say where a selection and a
 * boolean keep what they made. `lift` takes them as `LiftInput.interpreter`.
 */
import { guardBooleans } from '#rules/booleans.js';
import { guardFinders } from '#rules/finder.js';
import { interpret } from '#rules/interpret.js';
import type { LiftInterpreter } from '#types.js';

export { liftRuleFamilies, liftRuleNames } from '#rules/interpret.js';

/**
 * The rule families, as `lift` takes them.
 * @public
 */
export const liftInterpreter: LiftInterpreter = { interpret, guardFinders, guardBooleans };
