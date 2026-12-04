import { expectTypeOf, test } from 'vitest';
import type { AnyStateMachine } from 'xstate';

import { shutdownMachine } from '#main/shutdown.machine.js';

test('shutdown.machine types', () => {
  expectTypeOf(shutdownMachine).toExtend<AnyStateMachine>();
});
