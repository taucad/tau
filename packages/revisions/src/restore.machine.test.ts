import { createActor } from 'xstate';
import type { AnyMachineSnapshot } from 'xstate';
import { describe, expect, it } from 'vitest';

import * as machineModule from '#restore.machine.js';
import { restoreCutMilliseconds, restoreMachine } from '#restore.machine.js';
import type { RestoreMachineEvent } from '#restore.machine.js';
import { StepClock } from '@taucad/xstate-testing/clock';
import { createFakeParent, createFakePromiseActors, recordEmitted } from '@taucad/xstate-testing/fakes';
import type { FakePromiseActors } from '@taucad/xstate-testing/fakes';
import { guardActors } from '@taucad/xstate-testing/inspect';
import type { IgnoredEvents } from '@taucad/xstate-testing/inspect';
import { unansweredEvents, unreachedStates } from '@taucad/xstate-testing/paths';
import { revisionId } from '#algorithms/index.js';
import { exampleCheckoutId, exampleProjectId, exampleTreeId } from '#test/example-ids.js';
import type { CheckoutId } from '#revision-ids.types.js';

/*
 * Path table — `restore.machine` (catalogue: 12).
 *
 *  1  `restore { revisionId }` first mints the checkout: a `restore` cut through the parent (D1)
 *  2  the pre-restore cut's answer plans against the selected checkout and applies without asking
 *  3  nothing asks a person (I11): the plan goes straight to `applying`, and `toast.restored`
 *     names the revision whose files came back and which verb it was, so the page offers Undo
 *  6  the restore stays pinned to the checkout it planned against: a re-root mid-restore
 *     re-targets only the next verb (A6)
 *  7  the applied tree is minted as a `restore` revision carrying `restoredFrom`; the line
 *     fast-forwards and no `checkoutChanged` names a detached head (D1, T1)
 *  8  restore-to-current mints nothing: `nothingToSave` on the restore cut settles with no
 *     *Restored* toast and nothing to undo (A8)
 *  9  `undo` plans the first parent of the restore revision, and is refused — out loud — when there
 *     is none, or when the selection has left the checkout or line it was minted on (D2, M1)
 * 10  a failure at any step — the pre-restore cut, `computePlan`, `applyPlan`, a lost CAS on
 *     the restore cut — is `failed` → `toast.error` → `idle`, and a refused pre-restore cut
 *     applies nothing; a restore cut that fails after the apply says the files are back (N1)
 * 11  answers addressed to a turn, another trigger, another checkout or an earlier cut are not
 *     this verb's (N2)
 * 12  a restore applies to whatever checkout the root selected (F10)
 * 13  `undoOperation` pre-cuts, plans the log's inverse passing over its own pre-cut, never
 *     asks, mints a cut that is not a restore row and says *Undid Rev N* (D15)
 * 14  an *Undo* the plan refuses — nothing left, or an overlapping later revision — names its
 *     code and applies nothing (D15, I12)
 * 15  `canUndo` is the log's answer: read at idle, again after a mint on the line and after
 *     every verb, and false when the read fails (D15)
 * --  start and stop, serializable snapshot, one exported machine value
 */

/**
 * Known defects (MC-S5): public events a reachable state neither takes nor
 * declares ignored. W5 answers each one or moves it to an exported
 * `restoreIgnoredEvents` (D13, MC-R17), and deletes the row as it lands.
 */
const knownDefects: IgnoredEvents = {
  restore: [
    /* W5: a verb that reaches a state not waiting for it is dropped without
     * an answer. (Cut answers are taken at the root.) */
    ['recording', 'restore'],
    ['recording', 'undo'],
    ['recording', 'undoOperation'],
    ['planning', 'restore'],
    ['planning', 'undo'],
    ['planning', 'undoOperation'],
    ['applying', 'restore'],
    ['applying', 'undo'],
    ['applying', 'undoOperation'],
    ['minting', 'restore'],
    ['minting', 'undo'],
    ['minting', 'undoOperation'],
  ],
};

/** Let every queued microtask and the actor's promise handlers run. */
const flush = async (): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
};

type Harness = Readonly<{
  actor: ReturnType<typeof createActor<typeof restoreMachine>>;
  promises: FakePromiseActors;
  parent: ReturnType<typeof createFakeParent>;
  emitted: ReturnType<typeof recordEmitted>;
  clock: StepClock;
}>;

const start = (): Harness => {
  const guard = guardActors({ ignore: knownDefects });
  const promises = createFakePromiseActors();
  const parent = createFakeParent();
  const clock = new StepClock();
  const actor = createActor(
    restoreMachine.provide({
      actors: {
        computePlan: promises.actor('computePlan'),
        applyPlan: promises.actor('applyPlan'),
      },
    }),
    {
      clock,
      input: {
        projectId: exampleProjectId('project-1'),
        checkoutId: exampleCheckoutId('checkout-1'),
        parentRef: parent.ref,
      },
      inspect: guard.inspect,
    },
  );
  const emitted = recordEmitted(actor);
  actor.start();
  /* The root announces the selection and its line before any verb (R8). */
  actor.send({ type: 'selectCheckout', checkoutId: exampleCheckoutId('checkout-1'), branch: 'main' });
  return { actor, promises, parent, emitted, clock };
};

const plan = {
  planId: 'plan-1',
  revisionId: 'rev-3',
  revisionNumber: 3,
};

const types = (events: ReadonlyArray<{ type: string }>): readonly string[] => events.map((event) => event.type);

const cutsAsked = (parent: Harness['parent']) => parent.events.filter((event) => event.type === 'cut');

/** The id of the last cut this verb asked for, which the checkout echoes on its answer (N2). */
const lastRequestId = (parent: Harness['parent']): string => {
  const requestId: unknown = cutsAsked(parent).at(-1)?.['requestId'];
  if (typeof requestId !== 'string') {
    throw new TypeError('The restore asked for no cut.');
  }
  return requestId;
};

/** How the root addresses the answer to this verb's last cut. */
const ours = (
  harness: Harness,
): Readonly<{
  checkoutId: CheckoutId;
  trigger: 'restore';
  requestId: string;
}> => ({
  checkoutId: exampleCheckoutId('checkout-1'),
  trigger: 'restore',
  requestId: lastRequestId(harness.parent),
});

/** Answer the pre-restore cut the way the checkout child would. */
const mintBefore = (harness: Harness, answer: 'revisionMinted' | 'nothingToSave' = 'nothingToSave'): void => {
  harness.actor.send(
    answer === 'revisionMinted'
      ? { type: 'revisionMinted', ...ours(harness), revisionId: revisionId('rev-5') }
      : { type: 'nothingToSave', ...ours(harness) },
  );
};

/** Drive one restore of `rev-3` to the point where the restore cut is waiting. */
const applyRestore = async (harness: Harness): Promise<void> => {
  harness.actor.send({ type: 'restore', revisionId: revisionId('rev-3') });
  mintBefore(harness);
  harness.promises.settle('computePlan', { output: plan });
  await flush();
  harness.promises.settle('applyPlan', { output: { revisionId: 'rev-3', treeId: exampleTreeId('tree-3') } });
  await flush();
};

describe('restoreMachine', () => {
  it('mints the checkout before it plans anything', () => {
    const { actor, promises, parent } = start();

    actor.send({ type: 'restore', revisionId: revisionId('rev-3') });

    expect(actor.getSnapshot().matches('recording')).toBe(true);
    expect(cutsAsked(parent)).toEqual([
      {
        type: 'cut',
        trigger: 'restore',
        checkoutId: exampleCheckoutId('checkout-1'),
        leaseIds: [],
        requestId: lastRequestId(parent),
      },
    ]);
    expect(promises.inputsFor('computePlan')).toEqual([]);

    actor.stop();
  });

  it('plans against the selected checkout once the pre-restore cut settles, and applies a safe plan without asking', async () => {
    const harness = start();
    const { actor, promises } = harness;

    actor.send({ type: 'restore', revisionId: revisionId('rev-3') });
    mintBefore(harness, 'revisionMinted');

    expect(actor.getSnapshot().matches('planning')).toBe(true);
    expect(promises.inputsFor('computePlan')).toEqual([
      { checkoutId: exampleCheckoutId('checkout-1'), target: 'rev-3' },
    ]);

    promises.settle('computePlan', { output: plan });
    await flush();

    expect(actor.getSnapshot().matches('applying')).toBe(true);
    expect(promises.inputsFor('applyPlan')).toEqual([
      { checkoutId: exampleCheckoutId('checkout-1'), planId: 'plan-1' },
    ]);

    actor.stop();
  });

  it('mints the applied tree as a restore revision and never detaches (T1)', async () => {
    const harness = start();
    const { actor, parent, emitted } = harness;

    await applyRestore(harness);

    expect(actor.getSnapshot().matches('minting')).toBe(true);
    expect(cutsAsked(parent).at(-1)).toEqual({
      type: 'cut',
      trigger: 'restore',
      checkoutId: exampleCheckoutId('checkout-1'),
      leaseIds: [],
      requestId: lastRequestId(parent),
      restoredFrom: 'rev-3',
    });

    actor.send({ type: 'revisionMinted', ...ours(harness), revisionId: revisionId('rev-6') });

    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(actor.getSnapshot().context.restoredRevisionId).toBe('rev-6');
    expect(emitted.find((event) => event.type === 'toast.restored')).toEqual({
      type: 'toast.restored',
      mode: 'restore',
      revisionId: 'rev-3',
      revisionNumber: 3,
    });
    /* The checkout's own mint moved its head; nothing names a detached one. */
    expect(types(parent.events)).not.toContain('checkoutChanged');
    expect(types(emitted)).not.toContain('checkoutChanged');

    actor.stop();
  });

  it('mints nothing, says nothing and offers no undo for a restore to the tree the checkout already has (A8)', async () => {
    const harness = start();
    const { actor, emitted } = harness;

    await applyRestore(harness);
    actor.send({ type: 'nothingToSave', ...ours(harness) });

    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(actor.getSnapshot().context.restoredRevisionId).toBeUndefined();
    expect(types(emitted)).not.toContain('toast.restored');

    actor.stop();
  });

  it('acts at once: the plan applies with no state that waits for a person (I11)', async () => {
    const harness = start();
    const { actor, promises } = harness;

    actor.send({ type: 'restore', revisionId: revisionId('rev-3') });
    /* The pre-restore cut saved unsaved work, so even a dirty checkout loses nothing. */
    mintBefore(harness, 'revisionMinted');
    promises.settle('computePlan', { output: plan });
    await flush();

    expect(actor.getSnapshot().matches('applying')).toBe(true);
    expect(Object.keys(restoreMachine.states)).not.toContain('confirming');

    actor.stop();
  });

  it('names the verb on the toast an Undo restore raises, so the page offers no second Undo', async () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    await applyRestore(harness);
    actor.send({ type: 'revisionMinted', ...ours(harness), revisionId: revisionId('rev-6') });
    actor.send({ type: 'undo' });
    mintBefore(harness);
    promises.settle('computePlan', { output: { planId: 'plan-2', revisionId: 'rev-5', revisionNumber: 5 } });
    await flush();
    promises.settle('applyPlan', { output: { revisionId: 'rev-5', treeId: exampleTreeId('tree-5') } });
    await flush();
    actor.send({ type: 'revisionMinted', ...ours(harness), revisionId: revisionId('rev-7') });

    expect(emitted.findLast((event) => event.type === 'toast.restored')).toEqual({
      type: 'toast.restored',
      mode: 'undoRestore',
      revisionId: 'rev-5',
      revisionNumber: 5,
    });

    actor.stop();
  });

  /* I11, rule 10: the Merged toast's Undo is one more entry with the files from before the merge, never a ref move. */
  it('undoes a merge as a new entry with the files from before it, only while the merge is the head', async () => {
    const harness = start();
    const { actor, promises, parent, emitted } = harness;

    actor.send({ type: 'undoMerge', revisionId: revisionId('rev-merge'), before: 'rev-12' });
    mintBefore(harness);

    expect(promises.inputsFor('computePlan')).toEqual([
      { checkoutId: exampleCheckoutId('checkout-1'), target: 'rev-12', expectHead: 'rev-merge' },
    ]);
    promises.settle('computePlan', { output: { planId: 'plan-m', revisionId: 'rev-12', revisionNumber: 12 } });
    await flush();
    promises.settle('applyPlan', { output: { revisionId: 'rev-12', treeId: exampleTreeId('tree-12') } });
    await flush();

    expect(cutsAsked(parent).at(-1)).toMatchObject({ trigger: 'restore', restoredFrom: 'rev-12' });
    actor.send({ type: 'revisionMinted', ...ours(harness), revisionId: revisionId('rev-14') });

    expect(emitted.findLast((event) => event.type === 'toast.restored')).toEqual({
      type: 'toast.restored',
      mode: 'undoMerge',
      revisionId: 'rev-12',
      revisionNumber: 12,
    });
    expect(actor.getSnapshot().context.expectHead).toBeUndefined();
    actor.stop();
  });

  /* The lost race: the branch moved since the merge, so the plan refuses and nothing is written. */
  it('refuses to undo a merge the branch has moved past, with its code, and writes nothing', async () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    actor.send({ type: 'undoMerge', revisionId: revisionId('rev-merge'), before: 'rev-12' });
    /* Unsaved work since the merge is recorded first: it is the newer entry the plan refuses over. */
    mintBefore(harness, 'revisionMinted');
    promises.settle('computePlan', {
      error: Object.assign(new Error('This branch changed after the merge.'), { code: 'UNDO_MERGE_MOVED' }),
    });
    await flush();

    expect(promises.inputsFor('applyPlan')).toEqual([]);
    expect(emitted.findLast((event) => event.type === 'toast.error')).toMatchObject({
      type: 'toast.error',
      code: 'UNDO_MERGE_MOVED',
    });
    expect(types(emitted)).not.toContain('toast.restored');
    expect(actor.getSnapshot().matches('idle')).toBe(true);
    actor.stop();
  });

  it('refuses undo until a restore has minted, then plans that revision’s first parent (D2)', async () => {
    const harness = start();
    const { actor, promises, parent } = harness;

    actor.send({ type: 'undo' });
    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(cutsAsked(parent)).toEqual([]);

    await applyRestore(harness);
    actor.send({ type: 'revisionMinted', ...ours(harness), revisionId: revisionId('rev-6') });
    actor.send({ type: 'undo' });
    mintBefore(harness);

    expect(promises.inputsFor('computePlan')[1]).toEqual({
      checkoutId: exampleCheckoutId('checkout-1'),
      target: 'rev-6',
      firstParent: true,
    });

    actor.stop();
  });

  it('refuses Undo once the selection has left the checkout the restore minted on, even mid-restore (M1, P1)', async () => {
    const harness = start();
    const { actor, promises, parent, emitted } = harness;

    actor.send({ type: 'restore', revisionId: revisionId('rev-3') });
    /* *Follow chat* re-roots while the restore is running; A6 keeps the restore on checkout-1. */
    actor.send({ type: 'selectCheckout', checkoutId: exampleCheckoutId('checkout-b'), branch: 'b' });
    mintBefore(harness);
    promises.settle('computePlan', { output: plan });
    await flush();
    promises.settle('applyPlan', { output: { revisionId: 'rev-3', treeId: exampleTreeId('tree-3') } });
    await flush();
    actor.send({ type: 'revisionMinted', ...ours(harness), revisionId: revisionId('rev-6') });
    const cutsBefore = cutsAsked(parent).length;

    actor.send({ type: 'undo' });

    /* The earlier tree of checkout-1 is never planned onto checkout-b, and the refusal is said. */
    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(cutsAsked(parent)).toHaveLength(cutsBefore);
    expect(promises.inputsFor('computePlan')).toHaveLength(1);
    expect(emitted.at(-1)).toMatchObject({ type: 'toast.error', code: 'UNDO_UNAVAILABLE' });

    actor.stop();
  });

  it('refuses Undo when the checkout it restored has moved to another branch under the same id (M1)', async () => {
    const harness = start();
    const { actor, promises, parent, emitted } = harness;

    await applyRestore(harness);
    actor.send({ type: 'revisionMinted', ...ours(harness), revisionId: revisionId('rev-6') });
    /* A head re-announce on the same line keeps Undo. */
    actor.send({ type: 'selectCheckout', checkoutId: exampleCheckoutId('checkout-1'), branch: 'main' });
    expect(actor.getSnapshot().context.restoredRevisionId).toBe('rev-6');

    /* A live *Switch* main → feature keeps the checkout id. */
    actor.send({ type: 'selectCheckout', checkoutId: exampleCheckoutId('checkout-1'), branch: 'feature' });
    const cutsBefore = cutsAsked(parent).length;
    actor.send({ type: 'undo' });

    expect(cutsAsked(parent)).toHaveLength(cutsBefore);
    expect(promises.inputsFor('computePlan')).toHaveLength(1);
    expect(emitted.at(-1)).toMatchObject({ type: 'toast.error', code: 'UNDO_UNAVAILABLE' });

    actor.stop();
  });

  it('takes no answer to a cut it stopped waiting for, so a late one never starts the next restore (N2)', () => {
    const harness = start();
    const { actor, clock, promises } = harness;

    actor.send({ type: 'restore', revisionId: revisionId('rev-3') });
    const late = ours(harness);
    clock.advance(restoreCutMilliseconds);
    expect(actor.getSnapshot().matches('idle')).toBe(true);

    actor.send({ type: 'restore', revisionId: revisionId('rev-2') });
    expect(lastRequestId(harness.parent)).not.toBe(late.requestId);
    actor.send({ type: 'nothingToSave', ...late });

    expect(actor.getSnapshot().matches('recording')).toBe(true);
    expect(promises.inputsFor('computePlan')).toEqual([]);

    mintBefore(harness);
    expect(promises.inputsFor('computePlan')).toEqual([
      { checkoutId: exampleCheckoutId('checkout-1'), target: 'rev-2' },
    ]);

    actor.stop();
  });

  it('applies nothing when the pre-restore cut is refused', async () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    actor.send({ type: 'restore', revisionId: revisionId('rev-3') });
    actor.send({ type: 'cutFailed', ...ours(harness), reason: 'An agent is working in this project’s files.' });

    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(promises.inputsFor('computePlan')).toEqual([]);
    expect(emitted.find((event) => event.type === 'toast.error')).toMatchObject({
      message: 'An agent is working in this project’s files.',
    });

    actor.stop();
  });

  it('applies nothing when the pre-restore cut loses its CAS, and says so in CAS_LOST’s words (A7)', () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    actor.send({ type: 'restore', revisionId: revisionId('rev-3') });
    actor.send({ type: 'casLost', ...ours(harness) });

    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(promises.inputsFor('computePlan')).toEqual([]);
    expect(emitted.find((event) => event.type === 'toast.error')).toEqual({
      type: 'toast.error',
      message: 'Something else changed this project first. Try again.',
      code: 'CAS_LOST',
    });

    actor.stop();
  });

  it('says the files are back but unrecorded when the restore cut loses its CAS (N1)', async () => {
    const harness = start();
    const { actor, emitted } = harness;

    await applyRestore(harness);
    actor.send({ type: 'casLost', ...ours(harness) });

    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(actor.getSnapshot().context.restoredRevisionId).toBeUndefined();
    /* Not CAS_LOST's "Try again": the files are already restored (A7, N1). */
    expect(emitted.find((event) => event.type === 'toast.error')).toMatchObject({ code: 'RESTORE_UNRECORDED' });

    actor.stop();
  });

  it('ignores answers that are not its own cut', () => {
    const harness = start();
    const { actor } = harness;

    actor.send({ type: 'restore', revisionId: revisionId('rev-3') });
    actor.send({ type: 'nothingToSave', checkoutId: exampleCheckoutId('checkout-1'), trigger: 'save' });
    actor.send({ type: 'nothingToSave', checkoutId: exampleCheckoutId('checkout-2'), trigger: 'restore' });
    actor.send({
      type: 'nothingToSave',
      checkoutId: exampleCheckoutId('checkout-1'),
      trigger: 'restore',
      requestId: 'restore-9',
    });

    expect(actor.getSnapshot().matches('recording')).toBe(true);

    actor.stop();
  });

  it('reports a planning failure as a toast and returns to idle', async () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    actor.send({ type: 'restore', revisionId: revisionId('rev-3') });
    mintBefore(harness);
    promises.settle('computePlan', { error: new Error('unknown revision') });
    await flush();

    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(emitted.find((event) => event.type === 'toast.error')).toMatchObject({ message: 'unknown revision' });

    actor.stop();
  });

  it('reports an apply failure as a toast and returns to idle', async () => {
    const harness = start();
    const { actor, promises, emitted } = harness;

    actor.send({ type: 'restore', revisionId: revisionId('rev-3') });
    mintBefore(harness);
    promises.settle('computePlan', { output: plan });
    await flush();
    promises.settle('applyPlan', { error: new Error('write failed') });
    await flush();

    expect(actor.getSnapshot().matches('idle')).toBe(true);
    expect(types(emitted)).toContain('toast.error');

    actor.stop();
  });

  it('stays on the checkout it planned against when the root re-roots mid-restore (A6)', async () => {
    const harness = start();
    const { actor, promises, parent } = harness;

    actor.send({ type: 'restore', revisionId: revisionId('rev-3') });
    actor.send({ type: 'selectCheckout', checkoutId: exampleCheckoutId('checkout-b') });
    mintBefore(harness);
    promises.settle('computePlan', { output: plan });
    await flush();
    promises.settle('applyPlan', { output: { revisionId: 'rev-3', treeId: exampleTreeId('tree-3') } });
    await flush();

    expect(promises.inputsFor('computePlan')).toEqual([
      { checkoutId: exampleCheckoutId('checkout-1'), target: 'rev-3' },
    ]);
    expect(promises.inputsFor('applyPlan')).toEqual([
      { checkoutId: exampleCheckoutId('checkout-1'), planId: 'plan-1' },
    ]);
    expect(cutsAsked(parent)).toMatchObject([
      { checkoutId: exampleCheckoutId('checkout-1') },
      { checkoutId: exampleCheckoutId('checkout-1') },
    ]);

    actor.send({ type: 'revisionMinted', ...ours(harness), revisionId: revisionId('rev-6') });
    actor.send({ type: 'restore', revisionId: revisionId('rev-2') });

    expect(cutsAsked(parent).at(-1)).toMatchObject({ checkoutId: exampleCheckoutId('checkout-b') });

    actor.stop();
  });

  it('applies to whatever checkout the root selected', () => {
    const harness = start();
    const { actor, parent } = harness;

    actor.send({ type: 'selectCheckout', checkoutId: exampleCheckoutId('checkout-b') });
    actor.send({ type: 'restore', revisionId: revisionId('rev-3') });

    expect(cutsAsked(parent)).toEqual([
      {
        type: 'cut',
        trigger: 'restore',
        checkoutId: exampleCheckoutId('checkout-b'),
        leaseIds: [],
        requestId: lastRequestId(parent),
      },
    ]);

    actor.stop();
  });

  it('starts and stops with a serializable snapshot and no function in context', () => {
    const { actor } = start();

    const persisted = actor.getPersistedSnapshot();

    expect(() => JSON.stringify(persisted)).not.toThrow();
    expect(JSON.stringify(persisted)).not.toContain('function');
    expect(Object.values(actor.getSnapshot().context).some((value) => typeof value === 'function')).toBe(false);

    actor.stop();

    expect(Object.keys(actor.getSnapshot().children)).toEqual([]);
  });

  it('exports exactly one machine value', () => {
    const isMachine = (value: unknown): boolean =>
      typeof value === 'object' && value !== null && 'getInitialSnapshot' in value && 'transition' in value;

    expect(Object.values(machineModule).filter((value) => isMachine(value))).toEqual([restoreMachine]);
  });

  it('should answer every public event in every reachable state', () => {
    const planInvoke = restoreMachine.getStateNodeById('restore.planning').invoke[0]?.id ?? '';
    const applyInvoke = restoreMachine.getStateNodeById('restore.applying').invoke[0]?.id ?? '';
    const publicEvents: readonly RestoreMachineEvent[] = [
      { type: 'restore', revisionId: revisionId('rev-3') },
      { type: 'undo' },
      { type: 'undoOperation' },
      { type: 'lineMinted' },
      { type: 'selectCheckout', checkoutId: exampleCheckoutId('checkout-b'), branch: 'main' },
      /* The root's answers to this machine's own cuts (`restore-<n>`, RM-R1). */
      ...['restore-1', 'restore-2'].flatMap((requestId): RestoreMachineEvent[] => [
        {
          type: 'revisionMinted',
          checkoutId: exampleCheckoutId('checkout-1'),
          trigger: 'restore',
          requestId,
          revisionId: revisionId('rev-6'),
        },
        { type: 'nothingToSave', checkoutId: exampleCheckoutId('checkout-1'), trigger: 'restore', requestId },
        {
          type: 'cutFailed',
          checkoutId: exampleCheckoutId('checkout-1'),
          trigger: 'restore',
          requestId,
          reason: 'disk full',
        },
        { type: 'casLost', checkoutId: exampleCheckoutId('checkout-1'), trigger: 'restore', requestId },
      ]),
    ];
    const options = {
      input: {
        projectId: exampleProjectId('project-1'),
        checkoutId: exampleCheckoutId('checkout-1'),
        parentRef: undefined,
      },
      /* Effect outcomes reach the states behind each invoke; they are not public. */
      events: [
        ...publicEvents,
        { type: `xstate.done.actor.${planInvoke}`, output: plan },
        { type: `xstate.error.actor.${planInvoke}`, error: new Error('unknown revision') },
        {
          type: `xstate.done.actor.${applyInvoke}`,
          output: { revisionId: 'rev-3', treeId: exampleTreeId('tree-3'), branch: 'main' },
        },
      ],
      limit: 5000,
      serializeState: (snapshot: AnyMachineSnapshot) => JSON.stringify(snapshot.value),
    };

    expect(unansweredEvents(restoreMachine, { ...options, ignore: knownDefects['restore'] })).toEqual([]);
    expect(unreachedStates(restoreMachine, options)).toEqual([]);
  });
});

describe('restoreMachine — Undo (D15)', () => {
  const startWithLog = (...answers: readonly boolean[]): Harness => {
    const promises = createFakePromiseActors();
    promises.script('readUndoable', ...answers.map((output) => ({ output })));
    const parent = createFakeParent();
    const clock = new StepClock();
    const actor = createActor(
      restoreMachine.provide({
        actors: {
          computePlan: promises.actor('computePlan'),
          applyPlan: promises.actor('applyPlan'),
          readUndoable: promises.actor('readUndoable'),
        },
      }),
      {
        clock,
        input: {
          projectId: exampleProjectId('project-1'),
          checkoutId: exampleCheckoutId('checkout-1'),
          parentRef: parent.ref,
        },
      },
    );
    const emitted = recordEmitted(actor);
    actor.start();
    actor.send({ type: 'selectCheckout', checkoutId: exampleCheckoutId('checkout-1'), branch: 'main' });
    return { actor, promises, parent, emitted, clock };
  };

  it('plans the inverse past its own pre-cut, never asks, and mints an undo row rather than a restore row', async () => {
    const harness = startWithLog(true, true, false);
    const { actor, promises, parent, emitted } = harness;

    actor.send({ type: 'undoOperation' });
    mintBefore(harness, 'revisionMinted');

    expect(promises.inputsFor('computePlan')).toEqual([
      { checkoutId: exampleCheckoutId('checkout-1'), undo: true, skip: 'rev-5' },
    ]);
    promises.settle('computePlan', { output: { ...plan, revisionNumber: 4 } });
    await flush();
    expect(actor.getSnapshot().matches('applying')).toBe(true);
    promises.settle('applyPlan', { output: { revisionId: 'rev-3', treeId: exampleTreeId('tree-2') } });
    await flush();

    const cut = cutsAsked(parent).at(-1);
    expect(cut).toMatchObject({ type: 'cut', trigger: 'restore', checkoutId: exampleCheckoutId('checkout-1') });
    expect(cut).not.toHaveProperty('restoredFrom');
    actor.send({ type: 'revisionMinted', ...ours(harness), revisionId: revisionId('rev-7') });
    await flush();

    expect(emitted.find((event) => event.type === 'toast.undone')).toEqual({ type: 'toast.undone', revisionNumber: 4 });
    expect(types(emitted)).not.toContain('toast.restored');
    /* An undo row is not a restore D2 could undo. */
    expect(actor.getSnapshot().context.restoredRevisionId).toBeUndefined();
    expect(actor.getSnapshot().context.canUndo).toBe(false);

    actor.stop();
  });

  it.each([
    ['NOTHING_TO_UNDO', 'Nothing you did on this branch is left to undo.', {}],
    [
      'UNDO_CONFLICT',
      'A later revision changed the same lines, so Rev 4 can’t be undone. Restore an earlier revision instead.',
      { revisionNumber: 4 },
    ],
    ['UNDO_PAST_MERGE', 'Your last change on this branch was a merge. Restore an earlier revision instead.', {}],
  ] as const)('names a %s refusal and applies nothing', async (code, message, named) => {
    const harness = startWithLog(true, true);
    const { actor, promises, emitted } = harness;

    actor.send({ type: 'undoOperation' });
    mintBefore(harness);
    promises.settle('computePlan', { error: Object.assign(new Error(message), { code, ...named }) });
    await flush();

    expect(emitted.at(-1)).toEqual({ type: 'toast.error', message, code, ...named });
    expect(promises.inputsFor('applyPlan')).toEqual([]);
    expect(actor.getSnapshot().matches('idle')).toBe(true);

    actor.stop();
  });

  it('answers canUndo from the log, reads again when the line mints, and reads false when the log cannot be read', async () => {
    const harness = startWithLog(false, false, true);
    const { actor, promises } = harness;
    await flush();

    expect(actor.getSnapshot().context.canUndo).toBe(false);
    actor.send({ type: 'lineMinted' });
    await flush();
    expect(actor.getSnapshot().context.canUndo).toBe(true);

    promises.script('readUndoable', { error: new Error('unreadable') });
    actor.send({ type: 'lineMinted' });
    await flush();
    expect(actor.getSnapshot().context.canUndo).toBe(false);

    actor.stop();
  });
});
