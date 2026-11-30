import { expectTypeOf, test } from 'vitest';
import type { AnyStateMachine } from 'xstate';

import { observationMachine } from '#machines/observation.machine.js';

test('observation.machine types', () => {
  expectTypeOf(observationMachine).toExtend<AnyStateMachine>();
});
