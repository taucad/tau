import { expectTypeOf, test } from 'vitest';
import type { AnyStateMachine, InputFrom } from 'xstate';

import { turnMachine } from '#turn.machine.js';
import type { TurnMachineInput, TurnSettlement } from '#turn.machine.js';
import type { RevisionId } from '#algorithms/index.js';

test('turn.machine types', () => {
  expectTypeOf(turnMachine).toExtend<AnyStateMachine>();
  expectTypeOf<NonNullable<InputFrom<typeof turnMachine>>>().toEqualTypeOf<TurnMachineInput>();
  expectTypeOf<TurnSettlement['revisionId']>().toEqualTypeOf<RevisionId | undefined>();
});
