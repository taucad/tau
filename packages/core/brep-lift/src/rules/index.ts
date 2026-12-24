/**
 * `@taucad/brep-lift-core/rules`: the rule families, behind their own entry so that a host loads them with its first
 * trace. The interpreter turns operations into surfaces, and the finder and boolean guards say where a selection and a
 * boolean keep what they made. `lift` takes them as `LiftInput.interpreter`.
 */
export { liftRuleFamilies, liftRuleNames } from '#rules/interpret.js';
export { liftInterpreter } from '#rules/interpreter.js';
