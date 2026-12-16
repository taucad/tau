/**
 * `checkout.machine` — one actor per checkout, and the only minter.
 *
 * Every revision on a checkout's branch is written here: turns, branch and
 * restore operations ask by sending `cut`, and the tree-hash gate (I5), the
 * compare-and-swap of the branch head (I7) and the lost-CAS re-read (D24) exist
 * exactly once. The write generation is what keeps a write that lands during a
 * mint from being lost: the mint returns to `dirty`, not `clean`.
 *
 * Every request names itself with a `requestId`, and every answer echoes it
 * once per requester (RM-R1, RM-R2). The actor owns its branch, head and head
 * tree, and learns them only from its own compare-and-swap or from `readHead`:
 * a producer's fact is `headMoved`, a hint that makes it re-read (RM-R5). A
 * move during a mint is deferred and the compare-and-swap decides (RM-R6).
 * Transitions do not yet name their `CheckoutRequests.tla` action: alpha.59
 * leaves a `{ to, meta }` transition's arguments untyped (MC-R27, open).
 *
 * The machine imports nothing but XState. Hashing, writing, publishing and the
 * fence lock are injected actors the host supplies through `provide({ actors })`.
 */

import { createAsyncLogic, createCallbackLogic, setup, types } from 'xstate';
import type { AnyActorRef, AnyEventObject, EnqueueObject, SnapshotFrom } from 'xstate';

import { eventSchemas } from '#machine-schemas.js';
import type { MachineActors } from '#machine-schemas.js';
import type { RevisionGitOperation } from '#revision-port.js';
import type { LeasedAttemptKey, TurnCutOf } from '#turn.types.js';
import type { CheckoutId, LeasedRunName, RevisionBranchName, RevisionId, TreeId } from '#revision-ids.types.js';

/** What asked for a cut. @public */
export type CheckoutCutTrigger = 'turn' | 'save' | 'idle' | 'hidden' | 'close' | 'merge' | 'restore' | 'switch';

/**
 * How long a checkout stays quiet before it mints an `idle` revision (S30).
 *
 * Five minutes, from the architecture's checkpoint table and S30. It is the
 * default of {@link CheckoutMachineInput.idleWindow} rather than a constant the
 * machine reads, because the window is policy: a host — and the operator's own
 * ruling — revises it by passing a different value, never by editing a machine.
 *
 * @public
 */
export const checkoutIdleWindowMilliseconds = 5 * 60 * 1000;

/**
 * How often a checkout that waits on a Git operation looks again.
 *
 * A merge, rebase or detached head the person's own Git left in the checkout
 * holds every mint until it ends (see `waiting`). Nothing tells the checkout
 * when that is, so it reads the store again at this pace. The default of
 * {@link CheckoutMachineInput.waitWindow}.
 *
 * @public
 */
export const checkoutWaitWindowMilliseconds = 2000;

/**
 * How many requests may wait behind one running mint.
 *
 * Trigger-only requests coalesce, so this bounds only turn-bearing ones, which
 * cannot coalesce without a turn losing its answer. A host that produced more
 * than this many concurrent turns on one checkout is already broken; refusing
 * the excess is how it finds out (W3b review R13).
 *
 * @public
 */
export const checkoutQueuedCutLimit = 16;

/**
 * One mint's worth of requests.
 *
 * A turn's cut is one requester and never coalesces; trigger-only cuts queued
 * behind a mint merge into one entry that keeps every requester, so each is
 * answered with its own id and trigger (RM-R2). The idle window's mint has no
 * requester at all.
 *
 * @public
 */
export type CheckoutCutRequest = Readonly<{
  /** What the mint records: the latest requester's trigger, or `idle`. */
  trigger: CheckoutCutTrigger;
  /** Everyone the outcome is announced to, each with the id it minted. */
  requesters: ReadonlyArray<Readonly<{ requestId: string; trigger: CheckoutCutTrigger }>>;
  /** The attempt a turn's cut is minted for, and which of its two revisions it is (RM-R9). */
  turn?: TurnCutOf;
  /** Run ids of the leases on this checkout when the request was made. */
  leaseIds: readonly LeasedRunName[];
  /** The revision whose tree a restore applied, when this cut records that restore (D1). */
  restoredFrom?: RevisionId;
}>;

/**
 * Settled condition of one checkout, as its parent reads it.
 *
 * `waiting`: a Git operation another process left in progress holds every
 * mint, and the status fact names it.
 *
 * @public
 */
export type CheckoutStatus = 'clean' | 'dirty' | 'minting' | 'waiting' | 'stale' | 'failed';

/** Input accepted when creating the checkoutMachine actor. @public */
export type CheckoutMachineInput = Readonly<{
  checkoutId: CheckoutId;
  /** The branch this checkout tracks; `undefined` only when the store names none for it. */
  branch?: RevisionBranchName;
  /** Head revision recorded for the branch, rehydrated from records (I3). */
  headRevisionId?: RevisionId;
  /** Tree object id of that head — the left-hand side of the I5 gate. */
  headTreeId?: TreeId;
  /**
   * Quiet window before an `idle` revision, in milliseconds.
   *
   * Keyed by checkout because the timer lives in this actor: two tabs on one
   * shared checkout run one window between them, not one each (S30).
   */
  idleWindow?: number;
  /** Milliseconds between two looks at a Git operation the checkout waits on. */
  waitWindow?: number;
  /** The `project-revisions` root, which routes outcomes back to the requester. */
  parentRef?: AnyActorRef;
}>;

/* The fields of {@link CheckoutMachineContext}, named by the interface below. */
type CheckoutMachineContextFields = Readonly<{
  checkoutId: CheckoutId;
  branch: RevisionBranchName | undefined;
  headRevisionId: RevisionId | undefined;
  headTreeId: TreeId | undefined;
  /** Quiet window before an `idle` revision, in milliseconds. */
  idleWindow: number;
  /** Milliseconds between two looks at a Git operation the checkout waits on. */
  waitWindow: number;
  /** The Git operation the checkout waits on, while it is `waiting`. */
  waitFor: RevisionGitOperation | undefined;
  parentRef: AnyActorRef | undefined;
  /** Monotonic counter of content-change events, supplied by the seam. */
  writeGeneration: number;
  /** The write generation the running mint cut at. */
  cutGeneration: number;
  /** The write generation the checkout was last clean at; a re-read returns there only if nothing was written since. */
  cleanGeneration: number;
  /**
   * The paths written since the last cut took them (NS15, E1).
   *
   * `undefined` is "unknown": the next capture reads every file. A checkout
   * spawns there and returns there whenever its head moves, so the first capture
   * against any head is a whole one (D4, I6).
   */
  changedPaths: readonly string[] | undefined;
  /** The paths the running mint took; a mint that fails gives them back. */
  cutPaths: readonly string[] | undefined;
  /** Requests that arrived while a mint was running, served in order. */
  queued: readonly CheckoutCutRequest[];
  /** Counts `headMoved` facts (RM-R6). */
  moveGeneration: number;
  /** The move generation the running mint or read started at; a newer one re-reads after it. */
  seenMoveGeneration: number;
  reason: string | undefined;
  /**
   * Whether the spawn-time comparison of the live tree with the head's has run (D4).
   *
   * Once per actor: a checkout rehydrated from records trusts nothing about the
   * bytes under it until that one capture answers, and every later `clean` is a
   * state this actor reached itself. A head re-read that moves it asks again
   * against the new head (M5, I6).
   */
  treeCompared: boolean;
  /**
   * The I6 comparison a state runs on entry: `pending` asks for it, `matched`
   * says the files turned out to be the head's, so `dirty` settles `clean`.
   * `dirty` runs it when the last reported status was already not `clean` — a
   * mint that saw a write, a re-read after `dirty`, `stale` or `failed`, the end
   * of a wait. `clean` runs it, in `clean.comparingWrite`, for a re-read whose
   * last report was `clean`, so that checkout never reads `dirty` first (FX1 M).
   * A nested state reaches another top-level state only through its parent's
   * `onDone` in alpha.59's strict targets, which is why this is context.
   */
  comparison: 'pending' | 'matched' | undefined;
  /**
   * The status this actor last reported to its parent. A head re-read that
   * finds uncompared writes reads it: after `clean` it compares them in
   * `clean.comparingWrite`, so the parent never hears a `dirty` the bytes do
   * not bear out (FX1 M, I6).
   */
  reported: CheckoutStatus;
}>;

/** Serializable state owned by checkoutMachine. @public */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type, typescript/consistent-type-definitions -- an interface, not a type alias: declarations reference it by name, where an alias is expanded into every transition of this machine and of any machine that holds it (K-17, TS7056)
export interface CheckoutMachineContext extends CheckoutMachineContextFields {}

/** Events accepted by checkoutMachine. @public */
export type CheckoutMachineEvent =
  /** One content-change event, never one per path (A38). */
  | Readonly<{ type: 'changed'; paths: readonly string[]; generation: number }>
  | Readonly<{
      type: 'cut';
      /** Minted by the requester; every answer to this request echoes it (RM-R1). */
      requestId: string;
      trigger: CheckoutCutTrigger;
      /** Present when a turn asks: the attempt and which of its revisions this is. */
      turn?: TurnCutOf;
      leaseIds: readonly LeasedRunName[];
      /** The revision a restore applied, on the cut that records that restore (D1). */
      restoredFrom?: RevisionId;
    }>
  /** Withdraw a queued request; a running mint answers for itself (RM-R4). */
  | Readonly<{ type: 'cancelCut'; requestId: string }>
  /** A producer moved this checkout: re-read branch, head and tree; deferred while minting (RM-R5, RM-R6). */
  | Readonly<{ type: 'headMoved' }>
  | Readonly<{ type: 'fenceGranted' }>
  | Readonly<{ type: 'fenceRefused'; reason: string }>;

/** Who a cut answer is addressed to: an `idle` mint has no requester, so no id. */
type Addressed = Readonly<{
  checkoutId: CheckoutId;
  trigger: CheckoutCutTrigger;
  requestId?: string;
  turn?: TurnCutOf;
}>;

/** Facts checkoutMachine emits for observers and sends to its parent. @public */
export type CheckoutMachineEmitted =
  /* `branch`: the branch the mint published on, so sync records only its own branch's head (RM-S3). */
  | (Readonly<{ type: 'revisionMinted'; revisionId: RevisionId; branch: RevisionBranchName | undefined }> & Addressed)
  /* `heldBy`: a trigger-only cut found a lease on this checkout after its capture and wrote nothing (RM-R16).
   * `waitFor`: a leaving cut found a Git operation in progress, and the page cannot wait for it to end. */
  | (Readonly<{ type: 'nothingToSave'; heldBy?: LeasedAttemptKey; waitFor?: RevisionGitOperation }> & Addressed)
  | (Readonly<{ type: 'cutFailed'; reason: string }> & Addressed)
  | (Readonly<{ type: 'casLost' }> & Addressed)
  | Readonly<{ type: 'cutCancelled'; checkoutId: CheckoutId; requestId: string; turn?: TurnCutOf }>
  | Readonly<{
      type: 'checkoutStatusChanged';
      checkoutId: CheckoutId;
      status: CheckoutStatus;
      /** The branch the actor last read or minted on; the root takes it from here (RM-R5). */
      branch: RevisionBranchName | undefined;
      headRevisionId?: RevisionId;
      headTreeId?: TreeId;
      /** While `waiting`: the Git operation that holds the checkout. */
      waitFor?: RevisionGitOperation;
    }>;

/**
 * Input of the injected `cut` actor: hash the checkout's versioned tree.
 *
 * `changedPaths` names every path written since the previous cut, or is absent
 * when that is unknown; a host whose change feed is complete re-reads only those (E1).
 *
 * @public
 */
export type CheckoutCutActorInput = Readonly<{
  checkoutId: CheckoutId;
  trigger: CheckoutCutTrigger;
  changedPaths?: readonly string[] | undefined;
  /** The write generation the cut takes: every change event up to it is in the cut. */
  generation?: number;
}>;

/** Input of the injected `captureTree` actor: hash the live tree without holding it (D4). @public */
export type CheckoutCaptureTreeActorInput = Readonly<{
  checkoutId: CheckoutId;
  changedPaths?: readonly string[] | undefined;
  /**
   * The write generation the comparison covers. A cut over the same one may
   * take the comparison's capture rather than read the same files again (E1).
   */
  generation?: number;
}>;

/** Output of the injected `captureTree` actor. @public */
export type CheckoutCaptureTreeActorOutput = Readonly<{ treeId: TreeId }>;

/**
 * Output of the injected `cut` actor.
 *
 * `cutId` is an opaque handle to the tree the host is holding, so the tree
 * itself never enters machine context and the snapshot stays serializable.
 *
 * @public
 */
export type CheckoutCutActorOutput =
  | Readonly<{
      treeId: TreeId;
      cutId: string;
      /**
       * The host found nothing of this checkout's own to record: an unborn line
       * whose files are only generated setup or the bytes its open is about to
       * bring (E2E-D defect A). Minted, they would be a root the pull then merges
       * as unrelated history.
       */
      nothingToSave?: boolean;
      waitFor?: undefined;
    }>
  | Readonly<{
      /**
       * A Git operation another process left in progress in this checkout. The
       * host checks before it captures anything, and the checkout waits instead
       * of minting: a cut now would record conflict markers, or move the branch
       * under the person's own merge. Nothing was captured, so there is no tree.
       */
      waitFor: RevisionGitOperation;
      treeId?: undefined;
      cutId?: undefined;
      nothingToSave?: undefined;
    }>;

/** Input of the injected `writeRevision` actor. @public */
export type CheckoutWriteRevisionActorInput = Readonly<{
  checkoutId: CheckoutId;
  cutId: string;
  treeId: TreeId;
  parents: readonly string[];
  trigger: CheckoutCutTrigger;
  /** The attempt a turn's cut is for; its provenance names it (RM-R9). */
  turn?: TurnCutOf;
  leaseIds: readonly LeasedRunName[];
  /** The revision a restore applied; only a `restore` cut that records one carries it (D1). */
  restoredFrom?: RevisionId;
}>;

/** Output of the injected `writeRevision` actor; `held`: a trigger-only cut found a lease after its capture and wrote nothing (RM-R16). @public */
export type CheckoutWriteRevisionActorOutput =
  | Readonly<{ status: 'written'; revisionId: RevisionId }>
  | Readonly<{ status: 'held'; heldBy: LeasedAttemptKey }>;

/** Input of the injected `casHead` actor: publish the branch head expected-old (I7). @public */
export type CheckoutCasHeadActorInput = Readonly<{
  checkoutId: CheckoutId;
  /** The branch the mint is for; the effect refuses when the checkout's branch on disk is another (RM-R6). */
  branch: RevisionBranchName | undefined;
  expectedHead: string | undefined;
  head: string;
}>;

/** Outcome of one expected-old head publication. @public */
export type CheckoutCasHeadActorOutput = Readonly<{ status: 'updated' | 'conflicted'; head: string | undefined }>;

/** Input of the injected `fence` actor: the lock this checkout mints under. @public */
export type CheckoutFenceActorInput = Readonly<{ checkoutId: CheckoutId }>;

/** Output of the injected `readHead` actor: the three facts the actor owns (RM-R5). @public */
export type CheckoutHead = Readonly<{
  revisionId: RevisionId | undefined;
  treeId: TreeId | undefined;
  branch: RevisionBranchName | undefined;
  /** A Git operation in progress in the checkout, which a `waiting` checkout reads to know when to go on. */
  waitFor?: RevisionGitOperation;
}>;

/**
 * Events a state declares it ignores (MC-R17, RM-R11).
 *
 * The fence's answers exist only while `minting.acquiring` holds the fence
 * actor; a late one after the mint left is stale by construction.
 *
 * @public
 */
export const checkoutIgnoredEvents: ReadonlyArray<readonly [state: string, eventType: string]> = [
  ['clean', 'fenceGranted'],
  ['clean', 'fenceRefused'],
  ['clean.routing', 'fenceGranted'],
  ['clean.routing', 'fenceRefused'],
  ['clean.comparing', 'fenceGranted'],
  ['clean.comparing', 'fenceRefused'],
  ['clean.rested', 'fenceGranted'],
  ['clean.rested', 'fenceRefused'],
  ['clean.comparingWrite', 'fenceGranted'],
  ['clean.comparingWrite', 'fenceRefused'],
  ['dirty', 'fenceGranted'],
  ['dirty', 'fenceRefused'],
  ['dirty.comparing', 'fenceGranted'],
  ['dirty.comparing', 'fenceRefused'],
  ['minting.cutting', 'fenceGranted'],
  ['minting.cutting', 'fenceRefused'],
  ['minting.writing', 'fenceGranted'],
  ['minting.writing', 'fenceRefused'],
  ['minting.publishing', 'fenceGranted'],
  ['minting.publishing', 'fenceRefused'],
  ['rereading', 'fenceGranted'],
  ['rereading', 'fenceRefused'],
  ['waiting', 'fenceGranted'],
  ['waiting', 'fenceRefused'],
  ['waiting.holding', 'fenceGranted'],
  ['waiting.holding', 'fenceRefused'],
  ['waiting.probing', 'fenceGranted'],
  ['waiting.probing', 'fenceRefused'],
  ['failed', 'fenceGranted'],
  ['failed', 'fenceRefused'],
];

/**
 * Where a settled mint goes next. A nested state cannot name a state outside
 * its narrowed parent in alpha.59's strict setup targets, so each exit lands in
 * `minting.done` and `minting`'s own `onDone` routes it.
 */
type MintExit = 'clean' | 'dirty' | 'waiting' | 'stale' | 'rereading' | 'failed';

/** Per-state context of a running mint (MC-R26): the request it serves, and where it leaves to. */
type MintingContext = Readonly<{
  pending: CheckoutCutRequest;
  /** Opaque handle to the cut the host is holding for `writeRevision`, and its tree. */
  cutId?: string;
  cutTreeId?: TreeId;
  revisionId?: RevisionId;
  exit?: MintExit;
}>;

/** A mint whose cut the host holds: the cut and its tree are known (MC-R26). */
type WritingContext = MintingContext & Readonly<{ cutId: string; cutTreeId: TreeId }>;

/** A mint that wrote its revision and now publishes it: the revision it names is known too. */
type PublishingContext = WritingContext & Readonly<{ revisionId: RevisionId }>;

const describeFailure = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : 'The cut failed.';

type CheckoutEnqueue = EnqueueObject<CheckoutMachineEvent, CheckoutMachineEmitted>;

type Answer =
  | Readonly<{ type: 'revisionMinted'; revisionId: RevisionId; branch: RevisionBranchName | undefined }>
  | Readonly<{ type: 'nothingToSave'; heldBy?: LeasedAttemptKey; waitFor?: RevisionGitOperation }>
  | Readonly<{ type: 'cutFailed'; reason: string }>
  | Readonly<{ type: 'casLost' }>;

/* Emit a fact and send it to the parent. */
const tell = (context: CheckoutMachineContext, enq: CheckoutEnqueue, fact: CheckoutMachineEmitted): void => {
  enq.emit(fact);
  if (context.parentRef !== undefined) {
    enq.sendTo(context.parentRef, fact);
  }
};

/* One answer per requester, each with its own id and trigger (RM-R2); an `idle` mint's answer carries no id. */
const announce = (
  context: CheckoutMachineContext,
  enq: CheckoutEnqueue,
  { request, answer }: Readonly<{ request: CheckoutCutRequest; answer: Answer }>,
): void => {
  const turn = request.turn === undefined ? {} : { turn: request.turn };
  if (request.requesters.length === 0) {
    tell(context, enq, { ...answer, checkoutId: context.checkoutId, trigger: request.trigger, ...turn });
    return;
  }
  for (const requester of request.requesters) {
    tell(context, enq, {
      ...answer,
      checkoutId: context.checkoutId,
      trigger: requester.trigger,
      requestId: requester.requestId,
      ...turn,
    });
  }
};

/* ponytail: past this many distinct paths a whole capture is as cheap as the list; the next one reads everything. */
const changedPathLimit = 1024;

/* Two changed-path sets as one; unknown absorbs everything (E1). */
const unionPaths = (
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): readonly string[] | undefined => {
  if (left === undefined || right === undefined) {
    return undefined;
  }
  const union = [...new Set([...left, ...right])];
  return union.length > changedPathLimit ? undefined : union;
};

const recordWrite = (
  context: CheckoutMachineContext,
  event: Extract<CheckoutMachineEvent, { type: 'changed' }>,
): Partial<CheckoutMachineContext> => ({
  writeGeneration: Math.max(context.writeGeneration, event.generation),
  changedPaths: unionPaths(context.changedPaths, event.paths),
});

const requestOf = (event: Extract<CheckoutMachineEvent, { type: 'cut' }>): CheckoutCutRequest => ({
  trigger: event.trigger,
  requesters: [{ requestId: event.requestId, trigger: event.trigger }],
  leaseIds: event.leaseIds,
  ...(event.turn === undefined ? {} : { turn: event.turn }),
  ...(event.restoredFrom === undefined ? {} : { restoredFrom: event.restoredFrom }),
});

/* The wishes that only ever mean "record what is on disk". An operation's own
 * cut (`restore`, `switch`, `merge`) is a step its machine is waiting on by
 * trigger, so it never joins one of these (D1). */
const ambientTriggers: ReadonlySet<CheckoutCutTrigger> = new Set(['save', 'idle', 'hidden', 'close']);

/* A page that is closing or hidden may be gone before a person's Git operation ends. */
const leavingTriggers: ReadonlySet<CheckoutCutTrigger> = new Set(['hidden', 'close']);

/* The ambient triggers by strength: a stronger one records everything a weaker one asked for (RV-W2b #4). */
const ambientStrength = new Map<CheckoutCutTrigger, number>([
  ['idle', 0],
  ['save', 1],
  ['hidden', 2],
  ['close', 3],
]);

/**
 * Whether an answer to a cut with trigger `answered` also answers a waiter for `awaited`.
 *
 * Queued ambient requests join into one mint that records the strongest of
 * them (R13); each requester is still answered under its own id and trigger
 * (RM-R2), so this is for a waiter that listens by trigger rather than by id.
 * An operation's or a turn's trigger is answered only by itself.
 *
 * @param answered - The trigger the answer carries.
 * @param awaited - The trigger the waiter asked with.
 * @returns Whether the waiter may settle on this answer.
 * @public
 */
export const satisfiesCut = (answered: CheckoutCutTrigger, awaited: CheckoutCutTrigger): boolean => {
  const answeredStrength = ambientStrength.get(answered);
  const awaitedStrength = ambientStrength.get(awaited);
  return answeredStrength === undefined || awaitedStrength === undefined
    ? answered === awaited
    : answeredStrength >= awaitedStrength;
};

/**
 * Whether a cut request, or the answer to one, is ambient: `save`, `idle`, `hidden` or `close` with no turn.
 *
 * The line every host draws for its *save* channel: a turn's cut is answered
 * in its chat and an operation's own cut (`restore`, `switch`, `merge`) by the
 * child that asked, so neither may also read as a failed save (M3).
 *
 * @param request - A request, or an answer addressed with one's trigger and turn.
 * @returns Whether no turn and no operation is waiting on it.
 * @public
 */
export const isAmbientCut = (request: Readonly<{ trigger: CheckoutCutTrigger; turn?: TurnCutOf }>): boolean =>
  request.turn === undefined && ambientTriggers.has(request.trigger);

/*
 * R13, RM-R2: a burst of trigger-only requests is one mint, and every requester is answered.
 *
 * `Mod+S` held down, an idle window that fires while the tab is being hidden,
 * and `hidden` followed by `pagehide` all describe the same wish — "record what
 * is on disk" — and the checkout can only honour it once. An ambient request
 * joins the last queued entry when that entry is ambient too; the stronger
 * trigger is what the mint records (`close` after `idle` is a close; a `save`
 * after a `close` is still a close), and each requester still hears its own
 * answer. A turn's request never joins: its provenance names its attempt; nor
 * does an operation's own cut, which records that operation (D1).
 */
const queueRequest = (
  context: CheckoutMachineContext,
  event: Extract<CheckoutMachineEvent, { type: 'cut' }>,
  enq: CheckoutEnqueue,
): Partial<CheckoutMachineContext> => {
  const request = requestOf(event);
  const last = context.queued.at(-1);
  if (last !== undefined && isAmbientCut(request) && isAmbientCut(last)) {
    return {
      queued: [
        ...context.queued.slice(0, -1),
        {
          trigger: satisfiesCut(request.trigger, last.trigger) ? request.trigger : last.trigger,
          requesters: [...last.requesters, ...request.requesters],
          leaseIds: request.leaseIds,
        },
      ],
    };
  }
  if (context.queued.length >= checkoutQueuedCutLimit) {
    announce(context, enq, { request, answer: { type: 'cutFailed', reason: 'queue-full' } });
    return {};
  }
  return { queued: [...context.queued, request] };
};

/* RM-R4: a withdrawn request leaves the queue and is answered `cutCancelled`; its entry goes when it has no requester left. */
const cancelRequest = (
  context: CheckoutMachineContext,
  event: Extract<CheckoutMachineEvent, { type: 'cancelCut' }>,
  enq: CheckoutEnqueue,
): Partial<CheckoutMachineContext> => {
  const entry = context.queued.find((request) =>
    request.requesters.some((requester) => requester.requestId === event.requestId),
  );
  if (entry === undefined) {
    /* The running mint answers for itself, and an unknown id is stale (RM-A4). */
    return {};
  }
  tell(context, enq, {
    type: 'cutCancelled',
    checkoutId: context.checkoutId,
    requestId: event.requestId,
    ...(entry.turn === undefined ? {} : { turn: entry.turn }),
  });
  return {
    queued: context.queued.flatMap((request) => {
      if (request !== entry) {
        return [request];
      }
      const requesters = request.requesters.filter((requester) => requester.requestId !== event.requestId);
      return requesters.length === 0 ? [] : [{ ...request, requesters }];
    }),
  };
};

/* The idle window has no requester, so the request is synthesised here rather than read off an event (S30). */
const idleRequest: CheckoutCutRequest = { trigger: 'idle', requesters: [], leaseIds: [] };

/* R4: a request that waited behind a failed mint is still a request; the queue is drained here. */
const failQueuedRequests = (context: CheckoutMachineContext, enq: CheckoutEnqueue): Partial<CheckoutMachineContext> => {
  for (const request of context.queued) {
    announce(context, enq, { request, answer: { type: 'cutFailed', reason: context.reason ?? 'The cut failed.' } });
  }
  return { queued: [] };
};

/* Send a settled status to the parent, which takes the branch and head from it (RM-R5); the patch records it. */
const reportStatus = (
  context: CheckoutMachineContext,
  enq: CheckoutEnqueue,
  status: CheckoutStatus,
): Readonly<{ reported: CheckoutStatus }> => {
  if (context.parentRef === undefined) {
    return { reported: status };
  }
  const fact: CheckoutMachineEmitted = {
    type: 'checkoutStatusChanged',
    checkoutId: context.checkoutId,
    status,
    branch: context.branch,
    ...(context.headRevisionId === undefined ? {} : { headRevisionId: context.headRevisionId }),
    ...(context.headTreeId === undefined ? {} : { headTreeId: context.headTreeId }),
    ...(status === 'waiting' && context.waitFor !== undefined ? { waitFor: context.waitFor } : {}),
  };
  enq.sendTo(context.parentRef, fact);
  return { reported: status };
};

/*
 * A page that is leaving cannot wait for the person's merge to end: its cut
 * is answered at once, as a lease's is (RM-R16), with nothing written and the
 * files still the person's to record later. Every other request waits.
 */
const isLeavingCut = (request: Readonly<{ trigger: CheckoutCutTrigger; turn?: TurnCutOf }>): boolean =>
  request.turn === undefined && leavingTriggers.has(request.trigger);

const answerLeavingCuts = (context: CheckoutMachineContext, enq: CheckoutEnqueue): Partial<CheckoutMachineContext> => {
  const waitFor = context.waitFor === undefined ? {} : { waitFor: context.waitFor };
  for (const request of context.queued.filter(isLeavingCut)) {
    announce(context, enq, { request, answer: { type: 'nothingToSave', ...waitFor } });
  }
  return { queued: context.queued.filter((request) => !isLeavingCut(request)) };
};

/* A mint that answered its requesters leaves: re-read a head that moved under it (RM-R6), then F4's generation test. */
const afterMint = (context: CheckoutMachineContext, wrote: boolean): MintExit =>
  context.moveGeneration > context.seenMoveGeneration
    ? 'rereading'
    : wrote && context.writeGeneration === context.cutGeneration
      ? 'clean'
      : 'dirty';

const moved = (context: CheckoutMachineContext) => ({ moveGeneration: context.moveGeneration + 1 });

/* The comparison's capture (D4, I6): only the paths written since the last cut, or all of them when unknown. */
const captureInput = ({
  context,
}: Readonly<{
  context: CheckoutMachineContext;
}>): CheckoutCaptureTreeActorInput => ({
  checkoutId: context.checkoutId,
  changedPaths: context.changedPaths,
  generation: context.writeGeneration,
});

type MintPatch = Partial<Omit<CheckoutMachineContext, 'reason'>> & Readonly<{ reason?: string }>;

/* Settle the mint into `minting.done`, carrying where `minting.onDone` routes it (see `MintExit`). */
const leave = (
  exit: MintExit,
  patch: MintPatch = {},
): Readonly<{
  target: 'done';
  context: MintPatch & Readonly<{ exit: MintExit }>;
}> => ({
  target: 'done',
  context: { ...patch, exit },
});

const checkoutMachineDefinition = setup({
  schemas: {
    context: types<CheckoutMachineContext>(),
    events: eventSchemas<CheckoutMachineEvent>(),
    emitted: eventSchemas<CheckoutMachineEmitted>(),
    input: types<CheckoutMachineInput>(),
    tags: types<'dirty'>(),
  },
  states: {
    clean: { states: { routing: {}, comparing: {}, rested: {}, comparingWrite: {}, differs: {} } },
    dirty: { states: { routing: {}, comparing: {}, quiet: {}, elapsed: {}, matched: {} } },
    minting: {
      schemas: { context: types<MintingContext>() },
      /* Each child restates the schema: alpha.59 checks a nested state's patches against its own schema only. */
      states: {
        acquiring: { schemas: { context: types<MintingContext>() } },
        cutting: { schemas: { context: types<MintingContext>() } },
        writing: { schemas: { context: types<WritingContext>() } },
        publishing: { schemas: { context: types<PublishingContext>() } },
        done: { schemas: { context: types<MintingContext>() } },
      },
    },
    waiting: { states: { holding: {}, probing: {}, done: {} } },
    stale: {},
    rereading: {},
    failed: {},
  },
  actors: {
    cut: createAsyncLogic<CheckoutCutActorOutput, CheckoutCutActorInput>({
      run: async () => {
        throw new Error('checkoutMachine: the cut actor was not provided.');
      },
    }),
    /* `held`: a trigger-only cut found a lease on this checkout after its capture, and wrote nothing (RM-R16). */
    writeRevision: createAsyncLogic<CheckoutWriteRevisionActorOutput, CheckoutWriteRevisionActorInput>({
      run: async () => {
        throw new Error('checkoutMachine: the writeRevision actor was not provided.');
      },
    }),
    casHead: createAsyncLogic<CheckoutCasHeadActorOutput, CheckoutCasHeadActorInput>({
      run: async () => {
        throw new Error('checkoutMachine: the casHead actor was not provided.');
      },
    }),
    readHead: createAsyncLogic<CheckoutHead, CheckoutFenceActorInput>({
      run: async () => {
        throw new Error('checkoutMachine: the readHead actor was not provided.');
      },
    }),
    /*
     * The fence the mint runs under. It is a held resource, so it is a callback
     * actor: acquisition failure arrives as `fenceRefused`, never as `onError`.
     */
    fence: createCallbackLogic<AnyEventObject, CheckoutFenceActorInput>(({ sendBack }) => {
      sendBack({ type: 'fenceRefused', reason: 'checkoutMachine: the fence actor was not provided.' });
      return () => undefined;
    }),
    /* A host that cannot compare trusts its records, which is what it did before D4. */
    captureTree: createAsyncLogic<CheckoutCaptureTreeActorOutput, CheckoutCaptureTreeActorInput>({
      run: async () => {
        throw new Error('checkoutMachine: the captureTree actor was not provided.');
      },
    }),
  },
  delays: {
    idleWindow: ({ context }) => context.idleWindow,
    waitWindow: ({ context }) => context.waitWindow,
  },
  guards: {
    /* I5: a revision is minted only when the cut's tree differs from the head's. */
    treeUnchanged: (context: CheckoutMachineContext, treeId: TreeId) => treeId === context.headTreeId,
    hasQueuedCut: (context: CheckoutMachineContext) => context.queued.length > 0,
  },
}).createMachine({
  id: 'checkout',
  context: ({ input }) => ({
    checkoutId: input.checkoutId,
    branch: input.branch,
    headRevisionId: input.headRevisionId,
    headTreeId: input.headTreeId,
    idleWindow: input.idleWindow ?? checkoutIdleWindowMilliseconds,
    waitWindow: input.waitWindow ?? checkoutWaitWindowMilliseconds,
    waitFor: undefined,
    parentRef: input.parentRef,
    writeGeneration: 0,
    cutGeneration: 0,
    cleanGeneration: 0,
    queued: [],
    moveGeneration: 0,
    seenMoveGeneration: 0,
    reason: undefined,
    changedPaths: undefined,
    cutPaths: undefined,
    /* Nothing to compare against on an unborn branch: every tree is new there. */
    treeCompared: input.headTreeId === undefined,
    comparison: undefined,
    reported: 'clean',
  }),
  initial: 'clean',
  on: {
    /* One event per content-change event, whatever its path count (A38, F9). */
    changed: { context: ({ context, event }) => recordWrite(context, event) },
    /* Reached only from `minting`, `stale` and `rereading`: a busy checkout queues. */
    cut: ({ context, event }, enq) => ({ context: queueRequest(context, event, enq) }),
    cancelCut: ({ context, event }, enq) => ({
      context: cancelRequest(context, event, enq),
    }),
    /* RM-R6: while a mint or a read runs, a move only counts; the running step re-reads after it settles. */
    headMoved: ({ context }) => ({ context: moved(context) }),
  },
  states: {
    clean: {
      /* A re-read's uncompared writes are not clean until `comparingWrite` shows them to be the head's. */
      entry: ({ context }, enq) => ({
        context: {
          ...reportStatus(context, enq, 'clean'),
          ...(context.comparison === 'pending' ? {} : { cleanGeneration: context.writeGeneration }),
        },
      }),
      always: ({ context, guards }) =>
        guards.hasQueuedCut(context)
          ? {
              target: 'minting',
              context: { pending: context.queued[0] ?? idleRequest, queued: context.queued.slice(1) },
            }
          : undefined,
      on: {
        /*
         * A write to a clean checkout is compared before it is called an edit
         * (FX1 M). A host reports its own applies to the feed (E1), so a pull's
         * burst lands here after the head re-read with the head's own bytes,
         * and a save that rewrites a file with its own bytes lands here too;
         * only the comparison, not the idle window, can say so. It runs inside
         * `clean`, so nothing reports `dirty` until it finds other bytes: a write
         * that changed nothing is never a `dirty` the parent hears. One capture
         * per write burst, reading only the named paths. A write during the
         * spawn comparison replaces it, since this capture reads everything an
         * unanswered spawn comparison would (D4).
         *
         * An unborn line has no head tree, so every tree differs from it: the
         * write is an edit without a capture.
         */
        changed: ({ context, event }) =>
          context.headTreeId === undefined
            ? { target: 'dirty', context: recordWrite(context, event) }
            : { target: '.comparingWrite', context: recordWrite(context, event) },
        cut: ({ event }) => ({ target: 'minting', context: { pending: requestOf(event) } }),
        /* During the spawn comparison too: `treeCompared` is set only when it answers, so the re-read compares again (M5). */
        headMoved: ({ context }) => ({ target: 'rereading', context: moved(context) }),
      },
      onDone: { target: 'dirty' },
      initial: 'routing',
      states: {
        routing: {
          always: ({ context }) =>
            context.comparison === 'pending'
              ? { target: 'comparingWrite' }
              : context.treeCompared
                ? { target: 'rested' }
                : { target: 'comparing' },
        },
        /*
         * D4: records say where the head is, not what the files are.
         *
         * A tree restored, edited or rewound while no actor watched it would
         * read `clean` over bytes its head does not carry. The checkout spawns
         * `clean` so the first render waits for nothing, and moves to `dirty`
         * when this capture answers. A head that moves meanwhile is a
         * `headMoved`, whose re-read compares again against the new head.
         */
        comparing: {
          invoke: {
            src: 'captureTree',
            input: captureInput,
            onDone: ({ context, event }) =>
              event.output.treeId === context.headTreeId
                ? { target: 'rested', context: { treeCompared: true } }
                : { target: 'differs', context: { treeCompared: true } },
            onError: { target: 'rested', context: { treeCompared: true } },
          },
        },
        rested: {},
        /*
         * FX1 M, I6: the comparison of a write to a clean checkout, and of the
         * writes a head re-read finds uncompared when the checkout last reported
         * `clean` (routed here with `comparison: 'pending'`). The checkout
         * stays `clean` while it runs. Bytes equal to the head's rest `clean`
         * with the write counted as clean, so a later head re-read that moves
         * nothing reads `clean` at once; other bytes, or a failed capture, which
         * proves nothing, leave through `differs` and report `dirty` there.
         *
         * The answered capture is the host's new starting tree, as a cut's is,
         * so it takes the paths it read: the cut after it re-reads only what was
         * written since (E1). A cut asked meanwhile starts at once and a head
         * that moves re-reads, both through `clean`'s own handlers.
         */
        comparingWrite: {
          entry: () => ({ context: { treeCompared: true, comparison: undefined } }),
          invoke: {
            src: 'captureTree',
            input: captureInput,
            onDone: ({ context, event }) =>
              event.output.treeId === context.headTreeId
                ? { target: 'rested', context: { changedPaths: [], cleanGeneration: context.writeGeneration } }
                : { target: 'differs', context: { changedPaths: [] } },
            onError: { target: 'differs' },
          },
          on: {
            /* The answer in flight predates this write, so it cannot clear it: compare again. */
            changed: {
              target: 'comparingWrite',
              reenter: true,
              context: ({ context, event }) => recordWrite(context, event),
            },
          },
        },
        /* The files are not the head's: `clean.onDone` reports `dirty`. */
        differs: { type: 'final' },
      },
    },
    dirty: {
      tags: ['dirty'],
      entry: ({ context }, enq) => ({ context: reportStatus(context, enq, 'dirty') }),
      always: ({ context, guards }) =>
        guards.hasQueuedCut(context)
          ? {
              target: 'minting',
              context: { pending: context.queued[0] ?? idleRequest, queued: context.queued.slice(1) },
            }
          : undefined,
      on: {
        cut: ({ event }) => ({ target: 'minting', context: { pending: requestOf(event) } }),
        headMoved: ({ context }) => ({ target: 'rereading', context: moved(context) }),
      },
      initial: 'routing',
      states: {
        routing: {
          always: ({ context }) => (context.comparison === 'pending' ? { target: 'comparing' } : { target: 'quiet' }),
        },
        /*
         * I6: the D4 comparison, for bytes that were unrecorded when the head
         * moved, at the end of a wait, or written while a mint ran. The
         * checkout was already not `clean` there, so it reads `dirty` until the
         * capture shows the files are the head's; a failed capture proves
         * nothing, so it stays `dirty`. A write to a `clean` checkout is
         * compared in `clean.comparingWrite` instead (FX1 M).
         *
         * The answered capture is the host's new starting tree, as a cut's is,
         * so it takes the paths it read: the cut after it re-reads only what
         * was written since (E1). A cut asked meanwhile starts at once.
         */
        comparing: {
          entry: () => ({ context: { treeCompared: true, comparison: undefined } }),
          invoke: {
            src: 'captureTree',
            input: captureInput,
            onDone: ({ context, event }) =>
              event.output.treeId === context.headTreeId
                ? { target: 'matched', context: { changedPaths: [], comparison: 'matched' } }
                : { target: 'quiet', context: { changedPaths: [] } },
            onError: { target: 'quiet' },
          },
          on: {
            /* The answer in flight predates this write, so it cannot clear it: compare again. */
            changed: {
              target: 'comparing',
              reenter: true,
              context: ({ context, event }) => recordWrite(context, event),
            },
          },
        },
        /*
         * S30's idle window, and the only timer in this machine.
         *
         * It is a child of `dirty` rather than `dirty`'s own `after` so a burst
         * of writes restarts the window without re-entering `dirty` itself:
         * re-entering the parent would re-run `reportStatus` and churn the
         * projection on every keystroke (A38, F9). `reenter: true` is on this
         * child transition alone, which is exactly what restarts the delay.
         *
         * The window is per checkout, so two clients on a shared checkout run
         * one between them; the mint that follows still passes the I5 gate, so
         * a quiet checkout whose tree equals its head records nothing.
         */
        quiet: {
          after: {
            idleWindow: { target: 'elapsed' },
          },
          on: {
            changed: {
              target: 'quiet',
              reenter: true,
              context: ({ context, event }) => recordWrite(context, event),
            },
          },
        },
        elapsed: { type: 'final' },
        /* The comparison found the head's own bytes: `dirty.onDone` settles `clean`. */
        matched: { type: 'final' },
      },
      onDone: ({ context }) =>
        context.comparison === 'matched'
          ? { target: 'clean', context: { comparison: undefined } }
          : { target: 'minting', context: { pending: idleRequest } },
    },
    minting: {
      tags: ['dirty'],
      entry: ({ context }, enq) => {
        /* The paths are taken with the generation (F4): a write after this
         * point is the next cut's, and leaves this checkout dirty. The cut
         * answers any comparison still asked for. */
        return {
          context: {
            ...reportStatus(context, enq, 'minting'),
            comparison: undefined,
            cutGeneration: context.writeGeneration,
            seenMoveGeneration: context.moveGeneration,
            cutPaths: context.changedPaths,
            changedPaths: [],
          },
        };
      },
      invoke: {
        id: 'fence',
        src: 'fence',
        input: ({ context }) => ({ checkoutId: context.checkoutId }),
      },
      initial: 'acquiring',
      states: {
        acquiring: {
          on: {
            fenceGranted: { target: 'cutting', context: ({ context }) => ({ pending: context.pending }) },
            fenceRefused: ({ context, event }, enq) => {
              announce(context, enq, { request: context.pending, answer: { type: 'cutFailed', reason: event.reason } });
              return leave('failed', { reason: event.reason });
            },
          },
        },
        cutting: {
          invoke: {
            src: 'cut',
            input: ({ context }) => ({
              checkoutId: context.checkoutId,
              trigger: context.pending.trigger,
              changedPaths: context.cutPaths,
              generation: context.cutGeneration,
            }),
            onDone: ({ context, event, guards }, enq) => {
              /* Nothing was captured: the request goes back to the front of the queue and waits with the rest. */
              if (event.output.waitFor !== undefined) {
                return leave('waiting', {
                  waitFor: event.output.waitFor,
                  queued: [context.pending, ...context.queued],
                  changedPaths: unionPaths(context.cutPaths, context.changedPaths),
                  cutPaths: [],
                });
              }
              if (event.output.nothingToSave === true || guards.treeUnchanged(context, event.output.treeId)) {
                announce(context, enq, { request: context.pending, answer: { type: 'nothingToSave' } });
                return leave(afterMint(context, true));
              }
              return {
                target: 'writing',
                context: { pending: context.pending, cutId: event.output.cutId, cutTreeId: event.output.treeId },
              };
            },
            onError: ({ context, event }, enq) => {
              const reason = describeFailure(event.error);
              announce(context, enq, { request: context.pending, answer: { type: 'cutFailed', reason } });
              return leave('failed', { reason });
            },
          },
        },
        writing: {
          invoke: {
            src: 'writeRevision',
            input: ({ context }) => ({
              checkoutId: context.checkoutId,
              cutId: context.cutId,
              treeId: context.cutTreeId,
              parents: context.headRevisionId === undefined ? [] : [context.headRevisionId],
              trigger: context.pending.trigger,
              ...(context.pending.turn === undefined ? {} : { turn: context.pending.turn }),
              leaseIds: context.pending.leaseIds,
              ...(context.pending.restoredFrom === undefined ? {} : { restoredFrom: context.pending.restoredFrom }),
            }),
            onDone: ({ context, event }, enq) => {
              if (event.output.status === 'held') {
                /* RM-R16: nothing was written, and the tree is still the person's to save later. */
                announce(context, enq, {
                  request: context.pending,
                  answer: { type: 'nothingToSave', heldBy: event.output.heldBy },
                });
                return leave(afterMint(context, false));
              }
              return {
                target: 'publishing',
                context: {
                  pending: context.pending,
                  cutId: context.cutId,
                  cutTreeId: context.cutTreeId,
                  revisionId: event.output.revisionId,
                },
              };
            },
            onError: ({ context, event }, enq) => {
              const reason = describeFailure(event.error);
              announce(context, enq, { request: context.pending, answer: { type: 'cutFailed', reason } });
              return leave('failed', { reason });
            },
          },
        },
        publishing: {
          invoke: {
            src: 'casHead',
            input: ({ context }) => ({
              checkoutId: context.checkoutId,
              branch: context.branch,
              expectedHead: context.headRevisionId,
              head: context.revisionId,
            }),
            onDone: ({ context, event }, enq) => {
              if (event.output.status === 'conflicted') {
                /* D24; RM-R6: the head moved, or the checkout left the branch; either way it re-reads. */
                announce(context, enq, { request: context.pending, answer: { type: 'casLost' } });
                return leave('stale');
              }
              announce(context, enq, {
                request: context.pending,
                answer: { type: 'revisionMinted', revisionId: context.revisionId, branch: context.branch },
              });
              const published = { headRevisionId: context.revisionId, headTreeId: context.cutTreeId };
              /* D11 as amended: a mint is not paced; pushes are, by the sync machine's debounce. */
              return leave(afterMint({ ...context, ...published }, true), published);
            },
            onError: ({ context, event }, enq) => {
              const reason = describeFailure(event.error);
              announce(context, enq, { request: context.pending, answer: { type: 'cutFailed', reason } });
              return leave('failed', { reason });
            },
          },
        },
        done: { type: 'final' },
      },
      // A delayed watch event may describe the tree just recorded. Compare before
      // leaving it modified; a concurrent edit stays dirty until its own cut.
      onDone: ({ context }) => ({
        target: context.exit ?? 'dirty',
        ...(context.exit === 'dirty' ? { context: { comparison: 'pending' } } : {}),
      }),
    },
    /*
     * A Git operation another process left in progress holds every mint: a
     * merge or cherry-pick stopped on a conflict, a rebase, a detached head,
     * a held `index.lock`. The cut that found it captured nothing, and its
     * request waits at the front of the queue with every other request, except
     * a leaving page's, which is answered at once. Writes and head facts only
     * count meanwhile. The checkout reads its head again every `waitWindow`,
     * through `readHead`, which names the operation while it lasts; once it is
     * gone the checkout leaves as a re-read does, with the head the operation
     * left, and the queued requests mint from there. A head the person moved
     * meanwhile is thus learned before the next compare-and-swap, which still
     * decides (I7).
     */
    waiting: {
      tags: ['dirty'],
      entry: ({ context }, enq) => {
        const answered = answerLeavingCuts(context, enq);
        return { context: { ...answered, ...reportStatus(context, enq, 'waiting') } };
      },
      on: {
        cut: ({ context, event }, enq) => {
          if (isLeavingCut(event)) {
            announce(context, enq, {
              request: requestOf(event),
              answer: { type: 'nothingToSave', ...(context.waitFor === undefined ? {} : { waitFor: context.waitFor }) },
            });
            return {};
          }
          return { context: queueRequest(context, event, enq) };
        },
      },
      initial: 'holding',
      states: {
        holding: {
          after: { waitWindow: { target: 'probing' } },
        },
        probing: {
          entry: ({ context }) => ({ context: { seenMoveGeneration: context.moveGeneration } }),
          invoke: {
            src: 'readHead',
            input: ({ context }) => ({ checkoutId: context.checkoutId }),
            onDone: ({ context, event }, enq) => {
              const { waitFor } = event.output;
              if (waitFor !== undefined) {
                if (
                  waitFor.kind !== context.waitFor?.kind ||
                  waitFor.branch !== context.waitFor.branch ||
                  waitFor.runsCommands !== context.waitFor.runsCommands
                ) {
                  reportStatus({ ...context, waitFor }, enq, 'waiting');
                }
                return { target: 'holding', context: { waitFor } };
              }
              return {
                target: 'done',
                context: {
                  waitFor: undefined,
                  branch: event.output.branch,
                  headRevisionId: event.output.revisionId,
                  headTreeId: event.output.treeId,
                  ...(event.output.revisionId === context.headRevisionId ? {} : { changedPaths: undefined }),
                },
              };
            },
            /* A read that failed proves nothing: look again at the next window. */
            onError: { target: 'holding' },
          },
        },
        done: { type: 'final' },
      },
      /* As a re-read leaves: a newer head fact reads again, and bytes written since the last clean are compared (I6). */
      onDone: ({ context }) =>
        context.moveGeneration > context.seenMoveGeneration
          ? { target: 'rereading' }
          : context.writeGeneration === context.cleanGeneration
            ? { target: 'clean' }
            : { target: 'dirty', context: { comparison: 'pending' } },
    },
    stale: {
      tags: ['dirty'],
      entry: ({ context }, enq) => ({ context: reportStatus(context, enq, 'stale') }),
      always: { target: 'rereading' },
    },
    rereading: {
      tags: ['dirty'],
      entry: ({ context }) => ({ context: { seenMoveGeneration: context.moveGeneration } }),
      invoke: {
        src: 'readHead',
        input: ({ context }) => ({ checkoutId: context.checkoutId }),
        onDone: ({ context, event }) => {
          /* A head that moved forgets the changed paths, so the capture that
           * compares the files with it reads all of them (belt and braces for a
           * host whose applies bypass its feed; once per move, not per save). */
          const head = {
            branch: event.output.branch,
            headRevisionId: event.output.revisionId,
            headTreeId: event.output.treeId,
            ...(event.output.revisionId === context.headRevisionId ? {} : { changedPaths: undefined }),
          };
          if (context.moveGeneration > context.seenMoveGeneration) {
            return { target: 'rereading', reenter: true, context: head };
          }
          /* A move that wrote nothing here (a switch, a fast-forward, a restore) leaves the tree at the new head;
           * bytes written since the last clean say nothing about the new head, so they are compared with it (I6).
           * After a `clean` report the comparison runs in `clean.comparingWrite`, so nothing reports `dirty`
           * before a capture finds other bytes (FX1 M); after any other report the checkout already reads dirty.
           * An unborn line has no head tree to compare with. */
          if (context.writeGeneration === context.cleanGeneration) {
            return { target: 'clean', context: head };
          }
          return context.reported === 'clean' && head.headTreeId !== undefined
            ? { target: 'clean', context: { ...head, comparison: 'pending' } }
            : { target: 'dirty', context: { ...head, comparison: 'pending' } };
        },
        onError: {
          target: 'failed',
          context: ({ event }) => ({ reason: describeFailure(event.error) }),
        },
      },
    },
    /* Non-terminal: a full disk must not stop this checkout for good. */
    failed: {
      tags: ['dirty'],
      entry: ({ context }, enq) => {
        const drained = failQueuedRequests(context, enq);
        /* The failed mint's paths are still unrecorded: the next cut reads them again. */
        return {
          context: {
            ...drained,
            ...reportStatus(context, enq, 'failed'),
            changedPaths: unionPaths(context.cutPaths, context.changedPaths),
            cutPaths: [],
          },
        };
      },
      /* A head fact deferred by the failed mint is still news (W0.9, RM-R6). */
      always: ({ context }) =>
        context.moveGeneration > context.seenMoveGeneration ? { target: 'rereading' } : undefined,
      on: {
        changed: { target: 'dirty', context: ({ context, event }) => recordWrite(context, event) },
        cut: ({ event }) => ({ target: 'minting', context: { pending: requestOf(event) } }),
        headMoved: ({ context }) => ({ target: 'rereading', context: moved(context) }),
      },
    },
  },
});

type CheckoutMachineDefinition = typeof checkoutMachineDefinition;

/**
 * The type of {@link checkoutMachine}, named so declarations reference it rather than inline it.
 *
 * @public
 */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type, typescript/consistent-type-definitions -- an interface, not a type alias: declarations reference an interface by name and would expand an alias (K-17)
export interface CheckoutMachine extends CheckoutMachineDefinition {}

/**
 * Headless minting core for one checkout.
 *
 * @public
 */
export const checkoutMachine: CheckoutMachine = checkoutMachineDefinition;

/**
 * Selects whether this checkout has edits its head does not carry.
 *
 * @param snapshot - Current machine snapshot.
 * @returns True while the checkout carries the declared `dirty` tag (MC-R28).
 * @public
 */
export const selectCheckoutDirty = (snapshot: SnapshotFrom<typeof checkoutMachine>): boolean =>
  snapshot.hasTag('dirty');

/**
 * Selects the revision this checkout's branch currently names.
 *
 * @param snapshot - Current machine snapshot.
 * @returns The head revision id, or `undefined` on an unborn branch.
 * @public
 */
export const selectCheckoutHead = (snapshot: SnapshotFrom<typeof checkoutMachine>): string | undefined =>
  snapshot.context.headRevisionId;

/**
 * The actor set a host provides for `checkoutMachine` (S37).
 *
 * Taken from the machine's own `provide` parameter so an implementation that
 * drifts from an actor's input or output is a type error at the host, not a
 * runtime surprise inside a state.
 *
 * @public
 */
export type CheckoutActors = MachineActors<typeof checkoutMachine>;
