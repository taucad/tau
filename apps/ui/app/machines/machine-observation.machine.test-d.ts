import { expectTypeOf, test } from 'vitest';
import type { AnyStateMachine } from 'xstate';

import { machineObservationMachine } from '#machines/machine-observation.machine.js';

test('machine-observation.machine types', () => {
  expectTypeOf(machineObservationMachine).toExtend<AnyStateMachine>();
});
