import { expectTypeOf, test } from 'vitest';
import type { AnyStateMachine } from 'xstate';

import { branchMachine } from '#branch.machine.js';
import type { BranchActors, BranchMachineEmitted, BranchMachineEvent } from '#branch.machine.js';
import type { RevisionRequestId } from '#revision-request-id.js';

test('branch.machine types', () => {
  expectTypeOf(branchMachine).toExtend<AnyStateMachine>();

  /* Every effect is an injected actor, so a host that drifts from one's input or
   * output is a type error at the host rather than a runtime surprise. */
  expectTypeOf<keyof BranchActors>().toEqualTypeOf<'checkBranch' | 'applySwitch' | 'merge' | 'rename'>();

  /* The five verbs of the architecture's `branch.machine` row, the three answers
   * to its delegated registry requests (by request id, RM-R11), and the four
   * answers to the cut a *New branch* or a *Switch* asks the root for (P3, I11).
   * No event confirms anything: no verb asks a person (I11). */
  expectTypeOf<BranchMachineEvent['type']>().toEqualTypeOf<
    | 'switch'
    | 'merge'
    | 'discard'
    | 'create'
    | 'rename'
    | 'selectBranch'
    | 'checkoutAdded'
    | 'checkoutRemoved'
    | 'operationFailed'
    | 'revisionMinted'
    | 'nothingToSave'
    | 'cutFailed'
    | 'casLost'
  >();

  expectTypeOf<BranchMachineEmitted['type']>().toEqualTypeOf<
    'checkoutChanged' | 'branchMerged' | 'mergeConflicted' | 'toast.branch' | 'toast.error'
  >();

  /* The id a caller asks a verb under is the caller's, and its answers carry it back over the host's channel. The ids
   * of the cuts a verb asks for in turn are this actor system's own and stay text. */
  expectTypeOf<
    Extract<BranchMachineEvent, { type: 'switch' | 'merge' | 'discard' | 'create' | 'rename' }>['requestId']
  >().toEqualTypeOf<RevisionRequestId>();
  expectTypeOf<Extract<BranchMachineEmitted, { type: 'toast.branch' | 'toast.error' }>['requestId']>().toEqualTypeOf<
    RevisionRequestId | undefined
  >();
});
