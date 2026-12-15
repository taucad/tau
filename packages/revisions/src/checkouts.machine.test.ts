import { createActor } from 'xstate';
import type { AnyMachineSnapshot } from 'xstate';
import { describe, expect, it } from 'vitest';

import * as machineModule from '#checkouts.machine.js';
import { checkoutsMachine, selectLeaseSet } from '#checkouts.machine.js';
import type { CheckoutsMachineEvent } from '#checkouts.machine.js';
import { RevisionPortError } from '#revision-port.js';
import type { CheckoutRecord } from '#revision-port.js';
import type { TurnAttemptKey } from '#turn.types.js';
import { StepClock } from '@taucad/xstate-testing/clock';
import { createFakeParent, createFakePromiseActors, recordEmitted } from '@taucad/xstate-testing/fakes';
import type { FakePromiseActors } from '@taucad/xstate-testing/fakes';
import { guardActors } from '@taucad/xstate-testing/inspect';
import { unansweredEvents, unreachedStates } from '@taucad/xstate-testing/paths';
import { revisionId } from '#algorithms/index.js';
import { exampleChatId, exampleCheckoutId, exampleProjectId, exampleRunId, exampleTurnId } from '#test/example-ids.js';
import { revisionBranchName } from '#revision-authority.js';

/*
 * Path table — `checkouts.machine` (catalogue: 22).
 *
 *  1  `open` rehydrates the registry from records and retires no lease
 *     (W8 TS-S7 deleted the epoch sweep and its rows 2, 3 and 13)
 *  4  `listCheckouts` failure → `failed`
 *  5  `failed` accepts `open` again
 *  6  `addCheckout` appends a checkout, announces the new registry and answers
 *     `checkoutAdded` with its request id
 *  7  a branch that already has a checkout is refused (one checkout per branch)
 *  8  `addCheckout` failure keeps the registry and answers `checkoutFailed` by id
 *  9  `removeCheckout` drops a checkout, announces the new registry and answers
 *     `checkoutRemoved` by id
 * 10  a checkout a lease holds is never removed (A25/I9)
 * 11  `removeCheckout` failure answers `checkoutFailed` by id
 * 12  `turnEnded` retires the lease without removing the checkout (D17, RM-R10)
 * 14  two retirements in one burst are both served
 * 15  `leaseWritten { checkoutId, runId }` appends the lease and re-announces,
 *     arming the D10 switch guard and the A25/I9 removal guard (R1)
 * 16  `turnEnded` retires only that attempt's own lease, so a second chat on
 *     the same checkout keeps its lease (AC9, R2)
 * 17  every registry fact the parent has to route reaches it, not just the
 *     emit stream (R11)
 * 18  a lease written before the registry finished loading is not dropped: it
 *     is on the record once the load lands (R22)
 * 19  a turn that ended without ever writing a lease retires nothing (R23)
 * 20  a settlement or a stale-lease report that arrives before the registry
 *     finished loading still retires its lease (R30)
 * 21  an add or remove that arrives while the registry is busy, still opening or
 *     failed is queued and answered by id — never dropped (RM-R11)
 * 22  a reopen while loading reads again
 * --  a removable record offers removal; `open` rehydrates from records again;
 *     start and stop, serializable snapshot, one exported machine value
 */

/** Let every queued microtask and the actor's promise handlers run. */
const flush = async (): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
};

type Harness = Readonly<{
  actor: ReturnType<typeof createActor<typeof checkoutsMachine>>;
  promises: FakePromiseActors;
  parent: ReturnType<typeof createFakeParent>;
  emitted: ReturnType<typeof recordEmitted>;
}>;

const live: CheckoutRecord = {
  id: exampleCheckoutId('checkout-live'),
  projectId: exampleProjectId('project-1'),
  root: '/projects/project-1',
  kind: 'live',
  branch: revisionBranchName('main'),
  leaseRunIds: [],
  leaseChatIds: [],
};
const linked: CheckoutRecord = {
  id: exampleCheckoutId('checkout-b'),
  projectId: exampleProjectId('project-1'),
  root: '/checkouts/checkout-b',
  kind: 'linked',
  branch: revisionBranchName('agent/b'),
  leaseRunIds: [exampleRunId('run-7')],
  leaseChatIds: [],
};

const start = (): Harness => {
  const guard = guardActors();
  const promises = createFakePromiseActors();
  const parent = createFakeParent();
  const actor = createActor(
    checkoutsMachine.provide({
      actors: {
        listCheckouts: promises.actor('listCheckouts'),
        addCheckout: promises.actor('addCheckout'),
        removeCheckout: promises.actor('removeCheckout'),
        retireLease: promises.actor('retireLease'),
      },
    }),
    {
      input: { projectId: exampleProjectId('project-1'), parentRef: parent.ref },
      clock: new StepClock(),
      inspect: guard.inspect,
    },
  );
  const emitted = recordEmitted(actor);
  actor.start();
  return { actor, promises, parent, emitted };
};

/** Open the registry with the two default records. */
const toReady = async (harness: Harness, options?: Readonly<{ checkouts?: readonly unknown[] }>): Promise<void> => {
  harness.actor.send({ type: 'open' });
  await flush();
  harness.promises.settle('listCheckouts', {
    output: { checkouts: options?.checkouts ?? [live, linked], conflicts: [] },
  });
  await flush();
};

const keyOf = (runId: string): TurnAttemptKey => ({
  chatId: exampleChatId('chat-1'),
  turnId: exampleTurnId('turn-1'),
  runId: exampleRunId(runId),
  attempt: 1,
});

const types = (events: ReadonlyArray<{ type: string }>): readonly string[] => events.map((event) => event.type);

describe('checkoutsMachine', () => {
  /* W8 TS-S7: no epoch sweep; a lease retires only on `acknowledge`, after its settlement row (I25). */
  it('rehydrates the registry from records on open, and retires no lease', async () => {
    const harness = start();
    const { actor, promises, parent } = harness;

    actor.send({ type: 'open' });
    expect(actor.getSnapshot().matches('loading')).toBe(true);
    expect(promises.inputsFor('retireLease')).toEqual([]);

    promises.settle('listCheckouts', { output: { checkouts: [live, linked], conflicts: [] } });
    await flush();

    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);
    expect(actor.getSnapshot().context.checkouts).toEqual([live, linked]);
    expect(parent.events.find((event) => event.type === 'checkoutsChanged')).toEqual({
      type: 'checkoutsChanged',
      checkouts: [live, linked],
      conflicts: [],
    });

    actor.stop();
  });

  it('fails when listing checkouts rejects, and reopens on open', async () => {
    const { actor, promises } = start();

    actor.send({ type: 'open' });
    await flush();
    promises.settle('listCheckouts', { error: new Error('registry unreadable') });
    await flush();

    expect(actor.getSnapshot().matches('failed')).toBe(true);

    actor.send({ type: 'open' });
    expect(actor.getSnapshot().matches('loading')).toBe(true);

    actor.stop();
  });

  it('adds a checkout and announces the new registry', async () => {
    const harness = start();
    const { actor, promises, parent } = harness;

    await toReady(harness);
    actor.send({ type: 'addCheckout', requestId: 'add-1', branch: 'agent/c', from: 'rev-1' });

    expect(actor.getSnapshot().matches({ ready: 'adding' })).toBe(true);
    expect(promises.inputsFor('addCheckout')).toEqual([
      { projectId: exampleProjectId('project-1'), branch: 'agent/c', from: 'rev-1' },
    ]);

    const added = { id: 'checkout-c', branch: 'agent/c', leaseRunIds: [] };
    promises.settle('addCheckout', { output: { checkout: added } });
    await flush();

    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);
    expect(actor.getSnapshot().context.checkouts).toEqual([live, linked, added]);
    expect(parent.events.filter((event) => event.type === 'checkoutsChanged')).toHaveLength(2);

    actor.stop();
  });

  /* An `open` cancels a running add; the add may still have landed, and its
   * rerun then finds that very checkout (W4 a3d). */
  it.each([
    ['counts the rerun as done when the checkout it asked for is already there', 'rev-1', undefined],
    ['still refuses when another checkout holds that branch', 'rev-other', 'CHECKOUT_CONFLICT'],
  ])('%s', async (_label, head, refusal) => {
    const harness = start();
    const { actor, promises, parent } = harness;
    await toReady(harness);
    actor.send({ type: 'addCheckout', requestId: 'add-1', branch: 'agent/c', from: 'rev-1' });
    actor.send({ type: 'open' });
    const landed: CheckoutRecord = {
      ...linked,
      id: exampleCheckoutId('checkout-c'),
      branch: revisionBranchName('agent/c'),
      leaseRunIds: [],
      headRevisionId: revisionId(head),
    };
    promises.settle('listCheckouts', { output: { checkouts: [live, linked, landed], conflicts: [] } });
    await flush();

    expect(promises.inputsFor('addCheckout')).toHaveLength(1);
    expect(actor.getSnapshot().context.pendingOperations).toEqual([]);
    expect(parent.events.find((event) => event.type === 'checkoutFailed')).toEqual(
      refusal === undefined ? undefined : expect.objectContaining({ operation: 'add', code: refusal }),
    );

    actor.stop();
  });

  it('refuses a second checkout on one branch', async () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    await toReady(harness);
    actor.send({ type: 'addCheckout', requestId: 'add-1', branch: 'main', from: 'rev-1' });

    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);
    expect(promises.inputsFor('addCheckout')).toEqual([]);
    expect(emitted.find((event) => event.type === 'checkoutFailed')).toMatchObject({ operation: 'add' });

    actor.stop();
  });

  it('keeps the registry when adding a checkout fails', async () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    await toReady(harness);
    actor.send({ type: 'addCheckout', requestId: 'add-1', branch: 'agent/c', from: 'rev-1' });
    /* P4: the refusal crosses as a code as well as a diagnostic, so the page
     * that shows it chooses the words. */
    promises.settle('addCheckout', {
      error: new RevisionPortError('UNKNOWN_REVISION', 'cannot nest a worktree'),
    });
    await flush();

    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);
    expect(actor.getSnapshot().context.checkouts).toEqual([live, linked]);
    expect(emitted.find((event) => event.type === 'checkoutFailed')).toMatchObject({
      operation: 'add',
      reason: 'cannot nest a worktree',
      code: 'UNKNOWN_REVISION',
    });

    actor.stop();
  });

  it('removes an unleased checkout and announces the new registry', async () => {
    const harness = start();
    const { actor, promises } = harness;

    await toReady(harness);
    actor.send({ type: 'removeCheckout', requestId: 'remove-1', id: exampleCheckoutId('checkout-live') });

    expect(actor.getSnapshot().matches({ ready: 'removing' })).toBe(true);
    promises.settle('removeCheckout', { output: undefined });
    await flush();

    expect(actor.getSnapshot().context.checkouts).toEqual([linked]);

    actor.stop();
  });

  it('never removes a checkout a lease holds', async () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    await toReady(harness);
    actor.send({ type: 'removeCheckout', requestId: 'remove-1', id: exampleCheckoutId('checkout-b') });

    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);
    expect(promises.inputsFor('removeCheckout')).toEqual([]);
    expect(emitted.find((event) => event.type === 'checkoutFailed')).toMatchObject({ operation: 'remove' });

    actor.stop();
  });

  it('announces a failure when removing a checkout rejects', async () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    await toReady(harness);
    actor.send({ type: 'removeCheckout', requestId: 'remove-1', id: exampleCheckoutId('checkout-live') });
    promises.settle('removeCheckout', { error: new Error('directory busy') });
    await flush();

    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);
    expect(actor.getSnapshot().context.checkouts).toEqual([live, linked]);
    expect(types(emitted)).toContain('checkoutFailed');

    actor.stop();
  });

  it('retires an ended attempt\u2019s lease without removing its checkout', async () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    await toReady(harness);
    actor.send({ type: 'turnEnded', key: keyOf('run-7'), checkoutId: exampleCheckoutId('checkout-b') });

    expect(actor.getSnapshot().matches({ ready: 'retiring' })).toBe(true);
    promises.settle('retireLease', { output: undefined });
    await flush();

    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);
    expect(actor.getSnapshot().context.checkouts.map((checkout) => checkout.id)).toEqual([
      'checkout-live',
      'checkout-b',
    ]);
    expect(actor.getSnapshot().context.checkouts[1]?.leaseRunIds).toEqual([]);
    expect(emitted.find((event) => event.type === 'leaseRetired')).toEqual({
      type: 'leaseRetired',
      runId: exampleRunId('run-7'),
    });

    actor.stop();
  });

  it('serves every retirement in a burst', async () => {
    const harness = start();
    const { actor, promises } = harness;

    /* Both run ids are leases the registry actually knows: a retirement for a
     * run id no record holds retires nothing (R23/R30). */
    await toReady(harness, {
      checkouts: [live, { ...linked, leaseRunIds: [exampleRunId('run-7'), exampleRunId('run-8')] }],
    });
    actor.send({ type: 'turnEnded', key: keyOf('run-7'), checkoutId: linked.id });
    actor.send({ type: 'turnEnded', key: keyOf('run-8'), checkoutId: linked.id });
    promises.settle('retireLease', { output: undefined });
    await flush();
    promises.settle('retireLease', { output: undefined });
    await flush();

    expect(promises.inputsFor('retireLease')).toEqual([
      { projectId: exampleProjectId('project-1'), runId: exampleRunId('run-7'), key: keyOf('run-7') },
      { projectId: exampleProjectId('project-1'), runId: exampleRunId('run-8'), key: keyOf('run-8') },
    ]);
    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);

    actor.stop();
  });

  it('stays ready when retiring a lease rejects, and still drops that lease (L2-F11)', async () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    await toReady(harness);
    actor.send({ type: 'turnEnded', key: keyOf('run-7'), checkoutId: linked.id });
    promises.settle('retireLease', { error: new Error('lease file gone') });
    await flush();

    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);
    expect(types(emitted)).toContain('checkoutFailed');
    /* Not pinned as leased for the rest of the session: Discard and the switch
     * guard read this set. */
    expect(selectLeaseSet(actor.getSnapshot())[linked.id]).toEqual([]);
    expect(emitted.find((event) => event.type === 'leaseRetired')).toEqual({
      type: 'leaseRetired',
      runId: exampleRunId('run-7'),
    });

    actor.stop();
  });

  it('appends a lease a turn wrote and re-announces the registry', async () => {
    const harness = start();
    const { actor, promises, parent } = harness;

    await toReady(harness);
    const announcements = parent.events.filter((event) => event.type === 'checkoutsChanged').length;
    actor.send({ type: 'leaseWritten', checkoutId: exampleCheckoutId('checkout-live'), runId: exampleRunId('run-9') });

    /* D10: the switch guard reads this set, so it has to contain the lease. */
    expect(selectLeaseSet(actor.getSnapshot())['checkout-live']).toEqual([exampleRunId('run-9')]);
    expect(parent.events.filter((event) => event.type === 'checkoutsChanged')).toHaveLength(announcements + 1);

    /* A25/I9: the same lease now blocks removal. */
    actor.send({ type: 'removeCheckout', requestId: 'remove-1', id: exampleCheckoutId('checkout-live') });

    expect(promises.inputsFor('removeCheckout')).toEqual([]);
    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);

    actor.stop();
  });

  it('ignores a lease written for a checkout it does not know', async () => {
    const harness = start();
    const { actor, parent } = harness;

    await toReady(harness);
    const announcements = parent.events.filter((event) => event.type === 'checkoutsChanged').length;
    actor.send({ type: 'leaseWritten', checkoutId: exampleCheckoutId('checkout-ghost'), runId: exampleRunId('run-9') });

    expect(actor.getSnapshot().context.checkouts).toEqual([live, linked]);
    expect(parent.events.filter((event) => event.type === 'checkoutsChanged')).toHaveLength(announcements);

    actor.stop();
  });

  it('retires only the ended attempt\u2019s own lease, leaving a second chat leased', async () => {
    const harness = start();
    const { actor, promises } = harness;
    const shared: CheckoutRecord = { ...linked, leaseRunIds: [exampleRunId('run-a'), exampleRunId('run-b')] };

    await toReady(harness, { checkouts: [live, shared] });
    actor.send({ type: 'turnEnded', key: keyOf('run-a'), checkoutId: exampleCheckoutId('checkout-b') });
    promises.settle('retireLease', { output: undefined });
    await flush();

    /* AC9: two chats share the checkout; chat B is still working in it. */
    expect(promises.inputsFor('retireLease')).toEqual([
      { projectId: exampleProjectId('project-1'), runId: exampleRunId('run-a'), key: keyOf('run-a') },
    ]);
    expect(selectLeaseSet(actor.getSnapshot())['checkout-b']).toEqual([exampleRunId('run-b')]);
    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);

    actor.stop();
  });

  it('sends every registry fact to the parent, not only to the emit stream', async () => {
    const harness = start();
    const { actor, promises, parent } = harness;

    await toReady(harness, {
      checkouts: [
        { ...live, leaseRunIds: [exampleRunId('run-0')] },
        { ...linked, leaseRunIds: [], removable: true },
      ],
    });
    actor.send({ type: 'turnEnded', key: keyOf('run-0'), checkoutId: live.id });
    promises.settle('retireLease', { output: undefined });
    await flush();
    actor.send({ type: 'addCheckout', requestId: 'add-1', branch: 'main', from: 'rev-1' });

    expect(types(parent.events)).toContain('leaseRetired');
    expect(types(parent.events)).toContain('removalOffered');
    expect(types(parent.events)).toContain('checkoutFailed');

    expect(promises.inputsFor('addCheckout')).toEqual([]);

    actor.stop();
  });

  it('keeps a lease written before the registry finished loading', async () => {
    const harness = start();
    const { actor, parent } = harness;

    actor.send({ type: 'open' });
    actor.send({ type: 'leaseWritten', checkoutId: exampleCheckoutId('checkout-live'), runId: exampleRunId('run-9') });
    await flush();
    harness.promises.settle('listCheckouts', { output: { checkouts: [live, linked], conflicts: [] } });
    await flush();

    /* R1's whole point is that a lease is never silently dropped; nothing
     * orders `admitTurn` after the registry reaches `ready`. */
    expect(selectLeaseSet(actor.getSnapshot())['checkout-live']).toEqual([exampleRunId('run-9')]);
    expect(parent.events.findLast((event) => event.type === 'checkoutsChanged')).toMatchObject({
      checkouts: [{ id: 'checkout-live', leaseRunIds: [exampleRunId('run-9')] }, linked],
    });

    actor.stop();
  });

  it('retires nothing for a turn that never wrote a lease', async () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    await toReady(harness);
    actor.send({ type: 'turnEnded', key: keyOf('run-never'), checkoutId: exampleCheckoutId('checkout-live') });

    /* R11 routes a retirement failure to the host, so retiring a lease that was
     * never written would surface a failure nobody can act on. */
    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);
    expect(promises.inputsFor('retireLease')).toEqual([]);
    expect(types(emitted)).not.toContain('checkoutFailed');

    actor.stop();
  });

  it('retires a lease whose settlement arrived before the registry loaded', async () => {
    const harness = start();
    const { actor, promises } = harness;

    actor.send({ type: 'open' });
    await flush();
    actor.send({ type: 'turnEnded', key: keyOf('run-7'), checkoutId: exampleCheckoutId('checkout-b') });
    promises.settle('listCheckouts', { output: { checkouts: [live, linked], conflicts: [] } });
    await flush();
    promises.settle('retireLease', { output: undefined });
    await flush();

    expect(promises.inputsFor('retireLease')).toEqual([
      { projectId: exampleProjectId('project-1'), runId: exampleRunId('run-7'), key: keyOf('run-7') },
    ]);
    expect(selectLeaseSet(actor.getSnapshot())['checkout-b']).toEqual([]);

    actor.stop();
  });

  it('cancels a buffered lease whose turn already ended', async () => {
    const harness = start();
    const { actor, promises } = harness;

    actor.send({ type: 'open' });
    actor.send({ type: 'leaseWritten', checkoutId: exampleCheckoutId('checkout-live'), runId: exampleRunId('run-9') });
    actor.send({ type: 'turnEnded', key: keyOf('run-9'), checkoutId: exampleCheckoutId('checkout-live') });
    await flush();
    promises.settle('listCheckouts', { output: { checkouts: [live, linked], conflicts: [] } });
    await flush();

    /* The registry never recorded that lease and the turn retired its own file,
     * so nothing is left to retire and nothing is left holding the checkout. */
    expect(selectLeaseSet(actor.getSnapshot())['checkout-live']).toEqual([]);
    expect(promises.inputsFor('retireLease')).toEqual([]);
    expect(actor.getSnapshot().matches({ ready: 'idle' })).toBe(true);

    actor.stop();
  });

  it('answers an add and a remove by request id', async () => {
    const harness = start();
    const { actor, promises, parent } = harness;

    await toReady(harness);
    actor.send({ type: 'addCheckout', requestId: 'add-1', branch: 'agent/c', from: 'rev-1' });
    const added = { ...linked, id: 'checkout-c', branch: 'agent/c', leaseRunIds: [] };
    promises.settle('addCheckout', { output: { checkout: added } });
    await flush();
    actor.send({ type: 'removeCheckout', requestId: 'remove-1', id: exampleCheckoutId('checkout-c') });
    promises.settle('removeCheckout', { output: undefined });
    await flush();

    expect(parent.events.filter((event) => event.type === 'checkoutAdded' || event.type === 'checkoutRemoved')).toEqual(
      [
        { type: 'checkoutAdded', requestId: 'add-1', checkout: added },
        { type: 'checkoutRemoved', requestId: 'remove-1', checkoutId: 'checkout-c' },
      ],
    );

    actor.stop();
  });

  /* L7 F3, RM-R11: an add outside `ready.idle` was dropped, and the branch verb waited out its 30 s bound. */
  it('should queue an add that arrives while busy', async () => {
    const harness = start();
    const { actor, promises, parent } = harness;

    await toReady(harness, { checkouts: [live, { ...linked, leaseRunIds: [] }] });
    actor.send({ type: 'removeCheckout', requestId: 'remove-1', id: exampleCheckoutId('checkout-b') });
    actor.send({ type: 'addCheckout', requestId: 'add-1', branch: 'agent/c', from: 'rev-1' });

    expect(actor.getSnapshot().matches({ ready: 'removing' })).toBe(true);
    promises.settle('removeCheckout', { output: undefined });
    await flush();

    expect(actor.getSnapshot().matches({ ready: 'adding' })).toBe(true);
    const added = { ...linked, id: 'checkout-c', branch: 'agent/c', leaseRunIds: [] };
    promises.settle('addCheckout', { output: { checkout: added } });
    await flush();

    expect(parent.events.filter((event) => event.type === 'checkoutAdded')).toEqual([
      { type: 'checkoutAdded', requestId: 'add-1', checkout: added },
    ]);

    actor.stop();
  });

  it('serves an add sent before the registry opened once it loads', async () => {
    const harness = start();
    const { actor, promises, parent } = harness;

    actor.send({ type: 'addCheckout', requestId: 'add-1', branch: 'agent/c', from: 'rev-1' });
    await toReady(harness);

    expect(promises.inputsFor('addCheckout')).toEqual([
      { projectId: exampleProjectId('project-1'), branch: 'agent/c', from: 'rev-1' },
    ]);
    promises.settle('addCheckout', { error: new Error('cannot nest a worktree') });
    await flush();

    expect(parent.events.find((event) => event.type === 'checkoutFailed')).toMatchObject({
      operation: 'add',
      requestId: 'add-1',
    });

    actor.stop();
  });

  it('refuses every held and later operation by id when the registry fails', async () => {
    const harness = start();
    const { actor, promises, parent } = harness;

    actor.send({ type: 'open' });
    actor.send({ type: 'removeCheckout', requestId: 'remove-1', id: exampleCheckoutId('checkout-b') });
    promises.settle('listCheckouts', { error: new Error('registry unreadable') });
    await flush();
    actor.send({ type: 'addCheckout', requestId: 'add-1', branch: 'agent/c', from: 'rev-1' });

    expect(
      parent.events
        .filter((event) => event.type === 'checkoutFailed')
        .map((event): unknown[] => [event['operation'], event['requestId']]),
    ).toEqual([
      ['open', undefined],
      ['remove', 'remove-1'],
      ['add', 'add-1'],
    ]);

    actor.stop();
  });

  it('reads the records again when reopened while loading', async () => {
    const harness = start();
    const { actor, promises } = harness;

    actor.send({ type: 'open' });
    await flush();
    actor.send({ type: 'open' });
    promises.settle('listCheckouts', { output: { checkouts: [live, linked], conflicts: [] } });
    await flush();

    expect(promises.inputsFor('listCheckouts')).toHaveLength(2);

    actor.stop();
  });

  it('offers removal for a record the host marked removable', async () => {
    const harness = start();

    await toReady(harness, {
      checkouts: [live, { ...linked, leaseRunIds: [], removable: true }],
    });

    expect(harness.emitted.find((event) => event.type === 'removalOffered')).toEqual({
      type: 'removalOffered',
      checkoutId: 'checkout-b',
    });

    harness.actor.stop();
  });

  it('rehydrates from records again on a second open', async () => {
    const harness = start();
    const { actor, promises } = harness;

    await toReady(harness);
    actor.send({ type: 'open' });

    expect(actor.getSnapshot().matches('loading')).toBe(true);
    promises.settle('listCheckouts', { output: { checkouts: [live], conflicts: [] } });
    await flush();

    expect(actor.getSnapshot().context.checkouts).toEqual([live]);

    actor.stop();
  });

  it('starts and stops with a serializable snapshot and no function in context', async () => {
    const harness = start();

    await toReady(harness);
    const persisted = harness.actor.getPersistedSnapshot();

    expect(() => JSON.stringify(persisted)).not.toThrow();
    expect(JSON.stringify(persisted)).not.toContain('function');
    expect(Object.values(harness.actor.getSnapshot().context).some((value) => typeof value === 'function')).toBe(false);

    harness.actor.stop();

    expect(Object.keys(harness.actor.getSnapshot().children)).toEqual([]);
  });

  it('exports exactly one machine value', () => {
    const isMachine = (value: unknown): boolean =>
      typeof value === 'object' && value !== null && 'getInitialSnapshot' in value && 'transition' in value;

    expect(Object.values(machineModule).filter((value) => isMachine(value))).toEqual([checkoutsMachine]);
  });

  it('should answer every public event in every reachable state', () => {
    const invokeId = (path: string): string =>
      checkoutsMachine.getStateNodeById(`checkouts.${path}`).invoke[0]?.id ?? '';
    const listInvoke = invokeId('loading');
    const addInvoke = invokeId('ready.adding');
    const removeInvoke = invokeId('ready.removing');
    const retireInvoke = invokeId('ready.retiring');
    const publicEvents: readonly CheckoutsMachineEvent[] = [
      { type: 'open' },
      { type: 'addCheckout', requestId: 'add-1', branch: 'agent/c', from: 'rev-1' },
      { type: 'removeCheckout', requestId: 'remove-1', id: exampleCheckoutId('checkout-live') },
      { type: 'leaseWritten', checkoutId: exampleCheckoutId('checkout-live'), runId: exampleRunId('run-9') },
      { type: 'turnEnded', key: keyOf('run-7'), checkoutId: exampleCheckoutId('checkout-b') },
    ];
    const options = {
      input: { projectId: exampleProjectId('project-1'), parentRef: undefined },
      events: [
        ...publicEvents,
        /* Effect outcomes reach the states behind each invoke; they are not public. */
        { type: `xstate.done.actor.${listInvoke}`, output: { checkouts: [live, linked] } },
        { type: `xstate.error.actor.${listInvoke}`, error: new Error('registry unreadable') },
        {
          type: `xstate.done.actor.${addInvoke}`,
          output: { checkout: { ...linked, id: 'checkout-c', branch: 'agent/c' } },
        },
        { type: `xstate.error.actor.${addInvoke}`, error: new Error('cannot nest a worktree') },
        { type: `xstate.done.actor.${removeInvoke}`, output: undefined },
        { type: `xstate.error.actor.${removeInvoke}`, error: new Error('directory busy') },
        { type: `xstate.done.actor.${retireInvoke}`, output: undefined },
        { type: `xstate.error.actor.${retireInvoke}`, error: new Error('lease file gone') },
      ],
      limit: 20_000,
      serializeState: (snapshot: AnyMachineSnapshot) => JSON.stringify(snapshot.value),
    };

    expect(unansweredEvents(checkoutsMachine, options)).toEqual([]);
    expect(unreachedStates(checkoutsMachine, options)).toEqual([]);
  });
});
