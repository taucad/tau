import { expectTypeOf, test } from 'vitest';
import type { AnyStateMachine, InputFrom } from 'xstate';

import { checkoutsMachine } from '#checkouts.machine.js';
import type { CheckoutsMachineInput } from '#checkouts.machine.js';
import type { CheckoutRecord } from '#revision-port.js';
import type { LeasedRunName } from '#revision-ids.types.js';

test('checkouts.machine types', () => {
  expectTypeOf(checkoutsMachine).toExtend<AnyStateMachine>();
  expectTypeOf<NonNullable<InputFrom<typeof checkoutsMachine>>>().toEqualTypeOf<CheckoutsMachineInput>();
  expectTypeOf<CheckoutRecord['leaseRunIds']>().toEqualTypeOf<readonly LeasedRunName[]>();
});
