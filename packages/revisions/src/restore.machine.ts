/**
 * `restore.machine` — the *Restore*, *Undo restore* and *Undo* verbs.
 *
 * A restore is a revision, never a detached head (D1). It is three steps, in
 * this order, each answered before the next starts:
 *
 * 1. **recording** — the checkout child cuts the files as they are, so a restore
 *    never discards bytes it did not mint first (I1). The cut goes through the
 *    root, which refuses it while a turn holds the checkout (A1).
 * 2. **planning / applying** — the host computes the plan and writes the target
 *    tree, proving inside the fence that the files still equal the head that
 *    step 1 left (A3). Nothing asks a person first: every step adds to History
 *    and *Undo restore* takes it back, so the verb acts at once (I11).
 * 3. **minting** — the checkout child cuts again with `restoredFrom`, so the line
 *    fast-forwards to a revision whose tree is the target's. The head moves only
 *    through that cut (A4); a target equal to the head mints nothing (A8).
 *
 * The cuts use the branch child's precedent, a trigger-only `cut` sent to the
 * parent, with one addition: each carries a `requestId` the checkout echoes, so
 * an answer is matched to the cut that asked for it and never to a later one
 * (N2). *Undo restore* acts only where its restore landed: the checkout and the
 * line it minted on (M1). *Undo* (D15) runs the same three steps with a plan the
 * host derives from its operation log: the scoped inverse of this form's newest
 * operation on the line, never a whole earlier tree. `computePlan` and
 * `applyPlan` stay injected actors, and the plan itself never enters context:
 * `computePlan` returns the revision it resolved plus an opaque `planId` the
 * host holds, so the snapshot stays serializable.
 */

import { createAsyncLogic, setup, types } from 'xstate';
import type { AnyActorRef, EnqueueObject, SnapshotFrom } from 'xstate';

import type { CheckoutCutTrigger } from '#checkout.machine.js';
import { eventSchemas } from '#machine-schemas.js';
import type { MachineActors } from '#machine-schemas.js';
import type { RevisionPortErrorCode } from '#revision-port.js';
import type { CheckoutId, LeasedRunName, ProjectId, RevisionId, TreeId } from '#revision-ids.types.js';

/**
 * What refused a restore, as a code the page turns into words (P4).
 *
 * A port code where the port refused, plus the two refusals no port names: the
 * line moved under one of the restore's cuts, and a turn holds the files (A1).
 *
 * @public
 */
export type RestoreFailureCode =
  | RevisionPortErrorCode
  | 'CAS_LOST'
  | 'LEASE_UNAVAILABLE'
  /** The files are the target's, but the restore cut did not land, so no *Restored* row exists (N1). */
  | 'RESTORE_UNRECORDED'
  /** *Undo restore* asked where no restore of this selection's line is left to undo (M1). */
  | 'UNDO_UNAVAILABLE'
  /** *Undo* found nothing of this device's on the line left to undo (D15). */
  | 'NOTHING_TO_UNDO'
  /** *Undo*'s inverse overlaps a later revision's changes, so it refused rather than revert them (D15). */
  | 'UNDO_CONFLICT'
  /** *Undo* reached a merge this host made, which it never reaches past (D15, RV-W7 #7). */
  | 'UNDO_PAST_MERGE'
  /** The merge toast's *Undo* found a newer entry on the branch than the merge, so it wrote nothing (I11, rule 10). */
  | 'UNDO_MERGE_MOVED';

/**
 * How long one of a restore's cuts waits for the checkout's answer.
 *
 * A bound, like the branch child's, so a checkout that never answers leaves
 * the verb failed rather than the pane busy forever.
 *
 * @public
 */
export const restoreCutMilliseconds = 30_000;

/** The sentence a lost compare-and-swap reads as, the branch child's own (P4). */
const casLostMessage = 'Something else changed this project first. Try again.';

/** The diagnostic for a restore cut that lost its race after the files were written (N1). */
const unrecordedMessage =
  'The files are restored, but something else changed this project first, so the restore is not recorded.';

/** The diagnostic for an *Undo restore* with nothing of this line's to undo (M1). */
const undoUnavailableMessage = 'There is no restore on this line to undo.';

/**
 * Which verb a run of the machine is: a *Restore*, D2's *Undo restore* (a
 * restore of the restore row's first parent), D15's *Undo*, or the merge
 * toast's *Undo* (a restore of the branch's head before the merge, only while
 * the merge is still its head).
 *
 * @public
 */
export type RestoreMode = 'restore' | 'undoRestore' | 'undo' | 'undoMerge';

/** Input accepted when creating the restoreMachine actor. @public */
export type RestoreMachineInput = Readonly<{
  projectId: ProjectId;
  /** The checkout the workbench is rooted at, or `undefined` before the root selects one; the next restore applies here. */
  checkoutId: CheckoutId | undefined;
  parentRef?: AnyActorRef;
}>;

/** Serializable state owned by restoreMachine. @public */
export type RestoreMachineContext = Readonly<{
  projectId: ProjectId;
  /** The checkout the workbench is rooted at, as the root last announced it; `undefined` while it has announced none. */
  checkoutId: CheckoutId | undefined;
  /** That checkout's branch, as the root last announced it; a live *Switch* changes it under the same id. */
  branch: string | undefined;
  /**
   * The checkout the running verb acts on, pinned when it started (A6).
   *
   * A re-root mid-restore moves {@link RestoreMachineContext.checkoutId} only,
   * so the restore row is minted on the line it was planned against.
   */
  restoringCheckoutId: CheckoutId | undefined;
  /** The branch {@link RestoreMachineContext.restoringCheckoutId} was on when the verb started. */
  restoringBranch: string | undefined;
  /** The id of the cut this verb is waiting on; an answer carrying any other is not its own (N2). */
  requestId: string | undefined;
  /** How many cuts this actor has asked for, so each `requestId` is new. */
  cutCount: number;
  /** The requested target: a revision id; unused by *Undo*, whose plan chooses one. */
  target: string | undefined;
  /** Which verb is running. */
  mode: RestoreMode;
  /** The head an *Undo* of a merge requires: the entry the merge left the branch at. */
  expectHead: string | undefined;
  /** What the running verb's own pre-cut minted: the person's work, never what *Undo* reverses. */
  recordedRevisionId: RevisionId | undefined;
  /** Whether *Undo* has an operation of this device's to reverse on the selected line (D15). */
  canUndo: boolean;
  /**
   * The last restore row minted on the selected checkout and line; what *Undo restore* reverses.
   *
   * Cleared the moment the selection moves to another checkout or its line
   * changes, and never set by a restore that landed somewhere the selection no
   * longer is, so an Undo can only ever write where its restore wrote (M1).
   */
  restoredRevisionId: RevisionId | undefined;
  /** Opaque handle to the plan the host computed and is holding. */
  planId: string | undefined;
  /** The revision the plan resolved to. */
  revisionId: RevisionId | undefined;
  /** Its first-parent ordinal on the line, or `undefined` off the line (D5). */
  revisionNumber: number | undefined;
  reason: string | undefined;
  /** The refusal's category, when one was named (P4). */
  reasonCode: RestoreFailureCode | undefined;
  parentRef: AnyActorRef | undefined;
}>;

/** The checkout's answers to a cut, as the root routes them (A7). @public */
export type RestoreCutAnswer =
  | Readonly<{
      type: 'revisionMinted';
      checkoutId: CheckoutId;
      trigger: CheckoutCutTrigger;
      requestId?: string;
      revisionId: RevisionId;
    }>
  | Readonly<{
      type: 'nothingToSave';
      checkoutId: CheckoutId;
      trigger: CheckoutCutTrigger;
      requestId?: string;
    }>
  | Readonly<{
      type: 'cutFailed';
      checkoutId: CheckoutId | undefined;
      trigger: CheckoutCutTrigger;
      requestId?: string;
      reason: string;
      /** The refusal's category, when whoever refused named one (A1). */
      code?: RestoreFailureCode;
    }>
  | Readonly<{ type: 'casLost'; checkoutId: CheckoutId; trigger: CheckoutCutTrigger; requestId?: string }>;

/** Events accepted by restoreMachine. @public */
export type RestoreMachineEvent =
  | Readonly<{ type: 'restore'; revisionId: RevisionId }>
  /** Restore the first parent of the last restore this machine minted on the selection's line (D2, M1). */
  | Readonly<{ type: 'undo' }>
  /** Reverse this device's newest operation on the selection's line (D15). */
  | Readonly<{ type: 'undoOperation' }>
  /**
   * The merge toast's *Undo* (I11): a new entry whose files are `before`'s,
   * written only while the selected line's head is still `revisionId`, the
   * entry the merge landed. History stays append-only; the merged branch is
   * untouched.
   */
  | Readonly<{ type: 'undoMerge'; revisionId: RevisionId; before: string }>
  /** The selected checkout minted, so whether *Undo* has something to reverse may have changed. */
  | Readonly<{ type: 'lineMinted' }>
  /** The root re-roots the workbench, or its line moved; the next restore applies to whatever it selected (F10). */
  | Readonly<{ type: 'selectCheckout'; checkoutId: CheckoutId | undefined; branch?: string }>
  | RestoreCutAnswer;

/** Facts restoreMachine emits. @public */
export type RestoreMachineEmitted =
  /**
   * A *Restore* or *Undo restore* landed. `revisionId` is the revision whose
   * files came back, so the page can name it; `mode` says which verb it was,
   * because only a *Restore* offers Undo (I11).
   */
  | Readonly<{
      type: 'toast.restored';
      mode: 'restore' | 'undoRestore' | 'undoMerge';
      revisionId: RevisionId;
      revisionNumber: number | undefined;
    }>
  /** *Undo* landed; the number is the revision it undid. */
  | Readonly<{ type: 'toast.undone'; revisionNumber: number | undefined }>
  /** `revisionNumber` names the revision an `UNDO_CONFLICT` could not undo, when it is on the line. */
  | Readonly<{ type: 'toast.error'; message: string; code?: RestoreFailureCode; revisionNumber?: number }>;

/**
 * What the parent hears from restoreMachine: the cuts it asks for, and when a
 * verb has settled so admissions it held can run (A2).
 *
 * @public
 */
export type RestoreMachineParentEvent =
  | Readonly<{
      type: 'cut';
      trigger: 'restore';
      checkoutId: CheckoutId | undefined;
      leaseIds: readonly LeasedRunName[];
      /** Echoed on the checkout's answer, which is how this verb knows it is its own (N2). */
      requestId: string;
      restoredFrom?: RevisionId;
    }>
  | Readonly<{ type: 'restoreSettled'; checkoutId: CheckoutId | undefined }>;

/** Input of the injected `applyPlan` actor: the plan, and the checkout the verb was pinned to. @public */
export type RestoreApplyPlanActorInput = Pick<RestoreComputePlanActorOutput, 'planId'> &
  Readonly<{ checkoutId: CheckoutId | undefined }>;

/** Input of the injected `readUndoable` actor: the checkout whose line *Undo* would reverse. @public */
export type RestoreReadUndoableActorInput = Readonly<{ checkoutId: CheckoutId | undefined }>;

/** Input of the injected `computePlan` actor. @public */
export type RestoreComputePlanActorInput =
  | Readonly<{
      checkoutId: CheckoutId | undefined;
      target: string;
      /** Plan the first parent of `target` instead of `target` itself (D2). */
      firstParent?: true;
      /** Refuse unless the line's head is this entry, here and again at the write (a merge's *Undo*). */
      expectHead?: string;
    }>
  | Readonly<{
      checkoutId: CheckoutId | undefined;
      /** Plan *Undo*: the scoped inverse of this form's newest operation on the line (D15). */
      undo: true;
      /** The revision the verb's own pre-cut minted, which *Undo* passes over. */
      skip?: string;
    }>;

/**
 * Output of the injected `computePlan` actor.
 *
 * The plan's file sets stay with the host behind `planId`.
 *
 * @public
 */
export type RestoreComputePlanActorOutput = Readonly<{
  planId: string;
  revisionId: RevisionId;
  /** First-parent ordinal on the checkout's line; `undefined` when the target is not on it (D5, A9). */
  revisionNumber: number | undefined;
}>;

/** Output of the injected `applyPlan` actor. @public */
export type RestoreApplyPlanActorOutput = Readonly<{
  revisionId: RevisionId;
  /** The tree the apply wrote, or `undefined` when the store records none for it. */
  treeId: TreeId | undefined;
}>;

const describeFailure = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : 'Restore failed.';

/* An effect's refusal, with the port's code when the port named one (A3) — read
 * structurally, as the branch child reads it, because a machine imports no class. */
const failFromError = (error: unknown): Partial<RestoreMachineContext> => {
  const field = (name: string): unknown =>
    typeof error === 'object' && error !== null ? Reflect.get(error, name) : undefined;
  const code = field('code');
  const revisionNumber = field('revisionNumber');
  return {
    reason: describeFailure(error),
    // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- narrowed to the refusals an effect names.
    reasonCode: typeof code === 'string' ? (code as RestoreFailureCode) : undefined,
    /* An undo that refused names the revision it could not undo (RV-W7 #13). */
    ...(typeof revisionNumber === 'number' ? { revisionNumber } : {}),
  };
};

/* Everything one restore attempt leaves behind, cleared when it settles. */
const clearTransient = {
  restoringCheckoutId: undefined,
  restoringBranch: undefined,
  requestId: undefined,
  target: undefined,
  mode: 'restore',
  expectHead: undefined,
  recordedRevisionId: undefined,
  planId: undefined,
  revisionId: undefined,
  revisionNumber: undefined,
} satisfies Partial<RestoreMachineContext>;

type RestoreEnqueue = EnqueueObject<RestoreMachineEvent, RestoreMachineEmitted>;

/* Ask the parent to cut the pinned checkout under a new request id; `restoredFrom` marks the restore row itself. */
const askCut = (
  context: RestoreMachineContext,
  enq: RestoreEnqueue,
  restoredFrom?: RevisionId,
): Partial<RestoreMachineContext> => {
  const cutCount = context.cutCount + 1;
  const requestId = `restore-${String(cutCount)}`;
  if (context.parentRef !== undefined) {
    const request: RestoreMachineParentEvent = {
      type: 'cut',
      trigger: 'restore',
      checkoutId: context.restoringCheckoutId ?? context.checkoutId,
      leaseIds: [],
      requestId,
      ...(restoredFrom === undefined ? {} : { restoredFrom }),
    };
    enq.sendTo(context.parentRef, request);
  }
  return { cutCount, requestId };
};

/* The restore cut failed after the files were written: they are the target's, unrecorded (N1). */
const unrecordedFromAnswer = (
  event: Extract<RestoreCutAnswer, { type: 'cutFailed' | 'casLost' }>,
): Partial<RestoreMachineContext> => ({
  reason: event.type === 'casLost' ? unrecordedMessage : event.reason,
  reasonCode: 'RESTORE_UNRECORDED',
});

/* Whether the selection is still the checkout and line the running verb started on (M1). */
const selectionUnmoved = (context: RestoreMachineContext): boolean =>
  context.checkoutId === context.restoringCheckoutId && context.branch === context.restoringBranch;

/* A cut's refusal, in the words it came with; a lost CAS in the one sentence it has (A7). */
const failFromAnswer = (
  event: Extract<RestoreCutAnswer, { type: 'cutFailed' | 'casLost' }>,
): Partial<RestoreMachineContext> =>
  event.type === 'casLost'
    ? { reason: casLostMessage, reasonCode: 'CAS_LOST' }
    : { reason: event.reason, reasonCode: event.code };

const timedOut = {
  target: '#restore.failed',
  context: { reason: 'This project did not answer in time.', reasonCode: undefined },
} as const;

const restoreMachineDefinition = setup({
  schemas: {
    context: types<RestoreMachineContext>(),
    events: eventSchemas<RestoreMachineEvent>(),
    emitted: eventSchemas<RestoreMachineEmitted>(),
    input: types<RestoreMachineInput>(),
  },
  actors: {
    computePlan: createAsyncLogic<RestoreComputePlanActorOutput, RestoreComputePlanActorInput>({
      run: async () => {
        throw new Error('restoreMachine: the computePlan actor was not provided.');
      },
    }),
    applyPlan: createAsyncLogic<RestoreApplyPlanActorOutput, RestoreApplyPlanActorInput>({
      run: async () => {
        throw new Error('restoreMachine: the applyPlan actor was not provided.');
      },
    }),
    /* Whether the operation log holds something *Undo* could reverse on the checkout's line (D15). */
    readUndoable: createAsyncLogic<boolean, RestoreReadUndoableActorInput>({
      run: async () => {
        throw new Error('restoreMachine: the readUndoable actor was not provided.');
      },
    }),
  },
  guards: {
    /* The answer to the cut this verb is waiting on, by the id it sent (N2). */
    answersOurCut: (context: RestoreMachineContext, event: RestoreCutAnswer) =>
      event.requestId !== undefined && event.requestId === context.requestId,
  },
}).createMachine({
  id: 'restore',
  context: ({ input }) => ({
    projectId: input.projectId,
    checkoutId: input.checkoutId,
    branch: undefined,
    restoringCheckoutId: undefined,
    restoringBranch: undefined,
    requestId: undefined,
    cutCount: 0,
    target: undefined,
    mode: 'restore',
    expectHead: undefined,
    recordedRevisionId: undefined,
    canUndo: false,
    restoredRevisionId: undefined,
    planId: undefined,
    revisionId: undefined,
    revisionNumber: undefined,
    reason: undefined,
    reasonCode: undefined,
    parentRef: input.parentRef,
  }),
  initial: 'idle',
  on: {
    /* The root forwards every answer to a cut no turn asked for; only `recording`
     * and `minting` wait for one, by this machine's own request id. Elsewhere an
     * answer is taken and changes nothing (MC-R16). */
    revisionMinted: () => ({}),
    nothingToSave: () => ({}),
    cutFailed: () => ({}),
    casLost: () => ({}),
    /* A mint on the selection's line matters only to an idle *Undo*; a running verb re-reads when it settles. */
    lineMinted: () => ({}),
    /* The selection only: a running verb keeps the checkout it pinned (A6).
     * Undo does not follow the selection anywhere its restore did not land (M1). */
    selectCheckout: ({ context, event }) =>
      event.checkoutId === context.checkoutId && event.branch === context.branch
        ? {}
        : { context: { checkoutId: event.checkoutId, branch: event.branch, restoredRevisionId: undefined } },
  },
  states: {
    idle: {
      /* Re-read on every return to idle, so a settled verb answers whether one more *Undo* has anything (D15). */
      invoke: {
        src: 'readUndoable',
        input: ({ context }) => ({ checkoutId: context.checkoutId }),
        onDone: { context: ({ event }) => ({ canUndo: event.output }) },
        onError: { context: { canUndo: false } },
      },
      on: {
        /* A new selection, or a mint on it, can change what *Undo* would reverse. */
        selectCheckout: ({ context, event }) =>
          event.checkoutId === context.checkoutId && event.branch === context.branch
            ? {}
            : {
                target: 'idle',
                reenter: true,
                context: { checkoutId: event.checkoutId, branch: event.branch, restoredRevisionId: undefined },
              },
        lineMinted: { target: 'idle', reenter: true },
        restore: {
          target: 'recording',
          context: ({ context, event }) => ({
            restoringCheckoutId: context.checkoutId,
            restoringBranch: context.branch,
            target: event.revisionId,
            mode: 'restore',
            reason: undefined,
            reasonCode: undefined,
          }),
        },
        /* D15: the plan chooses the operation; the verb only pins where it runs. */
        undoOperation: ({ context }) => ({
          target: 'recording',
          context: {
            restoringCheckoutId: context.checkoutId,
            restoringBranch: context.branch,
            mode: 'undo',
            reason: undefined,
            reasonCode: undefined,
          },
        }),
        /* The pre-cut records anything newer than the merge, which the plan then refuses over (rule 10). */
        undoMerge: ({ context, event }) => ({
          target: 'recording',
          context: {
            restoringCheckoutId: context.checkoutId,
            restoringBranch: context.branch,
            target: event.before,
            expectHead: event.revisionId,
            mode: 'undoMerge',
            reason: undefined,
            reasonCode: undefined,
          },
        }),
        /* Where its restore landed or nowhere, and said either way (M1, I12). */
        undo: ({ context }, enq) => {
          const target = context.restoredRevisionId;
          if (target === undefined) {
            enq.emit({ type: 'toast.error', message: undoUnavailableMessage, code: 'UNDO_UNAVAILABLE' });
            return {};
          }
          return {
            target: 'recording',
            context: {
              restoringCheckoutId: context.checkoutId,
              restoringBranch: context.branch,
              target,
              mode: 'undoRestore',
              reason: undefined,
              reasonCode: undefined,
            },
          };
        },
      },
    },
    /* Step 1: mint what the checkout has, so nothing unsaved is overwritten (I1). */
    recording: {
      entry: ({ context }, enq) => ({ context: askCut(context, enq) }),
      after: { [restoreCutMilliseconds]: timedOut },
      on: {
        revisionMinted: ({ context, event, guards }) =>
          guards.answersOurCut(context, event)
            ? { target: 'planning', context: { recordedRevisionId: event.revisionId } }
            : {},
        nothingToSave: ({ context, event, guards }) =>
          guards.answersOurCut(context, event) ? { target: 'planning' } : {},
        cutFailed: ({ context, event, guards }) =>
          guards.answersOurCut(context, event) ? { target: 'failed', context: failFromAnswer(event) } : {},
        casLost: ({ context, event, guards }) =>
          guards.answersOurCut(context, event) ? { target: 'failed', context: failFromAnswer(event) } : {},
      },
    },
    planning: {
      invoke: {
        src: 'computePlan',
        input: ({ context }): RestoreComputePlanActorInput => {
          const checkoutId = context.restoringCheckoutId ?? context.checkoutId;
          if (context.mode === 'undo') {
            return {
              checkoutId,
              undo: true,
              ...(context.recordedRevisionId === undefined ? {} : { skip: context.recordedRevisionId }),
            };
          }
          return {
            checkoutId,
            target: context.target ?? '',
            ...(context.mode === 'undoRestore' ? { firstParent: true } : {}),
            ...(context.mode === 'undoMerge' && context.expectHead !== undefined
              ? { expectHead: context.expectHead }
              : {}),
          };
        },
        /* No question: step 1 saved the files and the restore is undoable, so it applies at once (I11). */
        onDone: {
          target: 'applying',
          context: ({ event }) => ({
            planId: event.output.planId,
            revisionId: event.output.revisionId,
            revisionNumber: event.output.revisionNumber,
          }),
        },
        onError: {
          target: 'failed',
          context: ({ event }) => failFromError(event.error),
        },
      },
    },
    /* Step 2: write the target tree; the host proves the head has not moved (A3). */
    applying: {
      invoke: {
        src: 'applyPlan',
        input: ({ context }) => ({
          checkoutId: context.restoringCheckoutId ?? context.checkoutId,
          planId: context.planId ?? '',
        }),
        onDone: { target: 'minting' },
        onError: {
          target: 'failed',
          context: ({ event }) => failFromError(event.error),
        },
      },
    },
    /* Step 3: the checkout mints the applied tree; the line fast-forwards (A4). */
    minting: {
      /* An undo row is not a restore row: it names what it undid, in the host's summary (D15). */
      entry: ({ context }, enq) => ({
        context: askCut(context, enq, context.mode === 'undo' ? undefined : context.revisionId),
      }),
      after: { [restoreCutMilliseconds]: timedOut },
      on: {
        revisionMinted: ({ context, event, guards }) =>
          guards.answersOurCut(context, event)
            ? {
                target: 'applied',
                context: {
                  restoredRevisionId:
                    context.mode !== 'undo' && selectionUnmoved(context) ? event.revisionId : undefined,
                },
              }
            : {},
        /* The tree already was the target's: a restore to where you are is nothing (A8). */
        nothingToSave: ({ context, event, guards }) =>
          guards.answersOurCut(context, event) ? { target: 'settled' } : {},
        cutFailed: ({ context, event, guards }) =>
          guards.answersOurCut(context, event) ? { target: 'failed', context: unrecordedFromAnswer(event) } : {},
        casLost: ({ context, event, guards }) =>
          guards.answersOurCut(context, event) ? { target: 'failed', context: unrecordedFromAnswer(event) } : {},
      },
    },
    applied: {
      entry: ({ context }, enq) => {
        if (context.mode === 'undo') {
          enq.emit({ type: 'toast.undone', revisionNumber: context.revisionNumber });
          return;
        }
        /* `planning` sets the restored revision before `applying`; a toast naming no revision says nothing. */
        if (context.revisionId === undefined) {
          return;
        }
        enq.emit({
          type: 'toast.restored',
          mode: context.mode,
          revisionId: context.revisionId,
          revisionNumber: context.revisionNumber,
        });
      },
      always: { target: 'settled' },
    },
    failed: {
      entry: ({ context }, enq) => {
        enq.emit({
          type: 'toast.error',
          message: context.reason ?? 'Restore failed.',
          ...(context.reasonCode === undefined ? {} : { code: context.reasonCode }),
          ...(context.reasonCode === 'UNDO_CONFLICT' && context.revisionNumber !== undefined
            ? { revisionNumber: context.revisionNumber }
            : {}),
        });
      },
      always: { target: 'settled' },
    },
    /* Every exit passes here, so the root releases what it held for this verb (A2). */
    settled: {
      entry: ({ context }, enq) => {
        if (context.parentRef !== undefined) {
          const fact: RestoreMachineParentEvent = {
            type: 'restoreSettled',
            checkoutId: context.restoringCheckoutId ?? context.checkoutId,
          };
          enq.sendTo(context.parentRef, fact);
        }
      },
      always: { target: 'idle', context: clearTransient },
    },
  },
});

type RestoreMachineDefinition = typeof restoreMachineDefinition;

/**
 * The type of {@link restoreMachine}, named so declarations reference it rather than inline it.
 *
 * @public
 */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type, typescript/consistent-type-definitions -- an interface, not a type alias: declarations reference an interface by name and would expand an alias (K-17)
export interface RestoreMachine extends RestoreMachineDefinition {}

/**
 * Headless restore lifecycle for one project's selected checkout.
 *
 * @public
 */
export const restoreMachine: RestoreMachine = restoreMachineDefinition;

/**
 * Selects whether a restore is working on its checkout right now.
 *
 * Every step: the cuts, the plan and the apply. Admissions to the checkout
 * wait on the pinned checkout until the verb settles (A2).
 *
 * @param snapshot - Current machine snapshot.
 * @returns True from the pre-restore cut to the restore cut's answer.
 * @public
 */
export const selectRestoreBusy = (snapshot: SnapshotFrom<typeof restoreMachine>): boolean => !snapshot.matches('idle');

/**
 * The actor set a host provides for `restoreMachine` (S37).
 *
 * Taken from the machine's own `provide` parameter so an implementation that
 * drifts from an actor's input or output is a type error at the host, not a
 * runtime surprise inside a state.
 *
 * @public
 */
export type RestoreActors = MachineActors<typeof restoreMachine>;
