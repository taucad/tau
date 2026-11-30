import { expectTypeOf, test } from 'vitest';
import type { AnyStateMachine } from 'xstate';

import { tourMachine } from './tour.machine.js';

test('tour.machine types', () => {
  expectTypeOf(tourMachine).toExtend<AnyStateMachine>();
});
