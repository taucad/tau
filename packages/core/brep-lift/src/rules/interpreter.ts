import { guardBooleans } from '#rules/booleans.js';
import { guardFinders } from '#rules/finder.js';
import { interpret } from '#rules/interpret.js';
import type { LiftInterpreter } from '#types.js';

/**
 * The rule families, as `lift` takes them.
 * @public
 */
export const liftInterpreter: LiftInterpreter = { interpret, guardFinders, guardBooleans };
