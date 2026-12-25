import type { ChatId } from '@taucad/project-core/chat-id';
import type { MessageId, TurnId } from '@taucad/project-core/chat-history-id';
import { createAsyncLogic, setup, types } from 'xstate';
import type { ActorRefFrom, EnqueueObject, SystemRegistry } from 'xstate';
import type { CadAgentExecution, MyUIMessage } from '@taucad/chat';
import type { CadReference } from '@taucad/chat/references';
import type { MessageAnnotations } from '@taucad/chat/annotations';
import { eventSchemas, fromSafeAsync } from '@taucad/ui-core/lib/xstate.lib';
import type { ChatMessageQueueIntent } from '@taucad/chat-ui/db/chat-message-queue-store';
import type { StoredAttachmentRef } from '@taucad/chat-ui/utils/attachment.utils';
import type { HostCommand, RunId, StoredRunId } from '@taucad/agent-host/wire';
import type { AutoResumePlan } from '#utils/run-auto-resume-plan.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import type { ModelAttemptId } from '@taucad/project-core/model-attempt-id';

/**
 * One chat's live state (D32, S45).
 *
 * The `run` region holds the turn this page owns and nothing of the run (chat session turn reduction, TD1): what a
 * chat is doing is read from its log, through `selectProjectedChatStatus`, and this machine only says whether the
 * page is admitting a gesture, has dispatched a turn, or holds a gesture behind a turn or a live run. Policy §16: the
 * verbs send `requestTurn` and nothing else; `admitting` invokes `admitTurn`, which derives the rewind point, waits
 * out host availability, resolves the model and pre-flights credits, and its answer is emitted as
 * `startTurnRequest` for the request lifecycle to carry out. The agent host owns the checkout's lease and settlement
 * row (W8 TS-S5, TS-S6).
 *
 * One store function, the release (TD2), tells this machine what it is waiting for, each as a level it reads again
 * at every run: the turn's run ended in the ledger above the turn's attempt, the turn's command left the outbox with
 * no run, an answer this page received (`turnReleased`); the chat's log as last read is quiet, holds a live run, or
 * cannot be read for good (`logQuiet`, `logLive`, `logRefused`). The machine keeps none of these facts.
 *
 * Revision facets (`turnFinalized`, `dirtyChanged`, `syncState`) still arrive through the project session.
 *
 * The chat's own waits are states here too (audit R5), on the store's injected clock rather than in a card or a
 * provider:
 *
 * - `autoResume` waits out a failure that passes by itself (a provider's rate limit, a provider outage, a model
 *   attempt the gateway had not settled). The store offers the wait (`autoResumeOffered`) from the chat's visible
 *   failure, `#utils/run-auto-resume-plan`, and withdraws it when that failure is gone; when the wait ends this
 *   machine emits `autoResumeDue` and the store resumes. A gesture supersedes the wait, and a wait is offered at most
 *   once per key.
 * - `remotePull` asks for pulls of the project's remote while another device's run on this chat awaits them (XD3):
 *   once when it starts, then once a heartbeat.
 *
 * `autoResume` and `autoResumeSpent` mirror nothing durable: the page-wide ledgers in `#utils/run-auto-resume` are
 * the record of what was resumed.
 */

/** How the chat's run reached the state it is in. @public */
export type ChatRunPhase = 'admitted' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

/** The sync facet of the project's revision status, as this chat sees it. @public */
export type ChatSyncState = 'synced' | 'pending' | 'conflicted';

export type ChatRequest = Readonly<{ command?: HostCommand; queueId?: MessageId }> &
  (
    | { kind: 'send'; message: MyUIMessage }
    | { kind: 'regenerate' }
    | {
        kind: 'edit';
        messageId: MessageId;
        content: string;
        /** The edit's attachments, already promoted into the chat's directory. */
        attachments?: readonly StoredAttachmentRef[];
        /** The edit composer's structured geometry references (blueprint D6). */
        references?: readonly CadReference[];
        /** The edit's comments and annotated pictures, flattened like a send's; an empty record clears them. */
        annotations?: MessageAnnotations;
      }
    | { kind: 'continue' }
  );

/**
 * What the person did, as the chat's turn owner receives it.
 *
 * One gesture becomes one run over one lease. The payload is everything the
 * admission needs to compose the turn; the rewind point is derived from the
 * transcript by `turnIntentOf`, never carried here.
 *
 * @public
 */
export type ChatTurnGesture =
  | Readonly<{
      kind: 'send';
      message: MyUIMessage;
      attachments?: readonly StoredAttachmentRef[];
      requestId?: RunId;
      execution?: CadAgentExecution;
      command?: Extract<HostCommand, { type: 'start' }>;
      queueId?: MessageId;
      queueIntent?: ChatMessageQueueIntent;
    }>
  | Readonly<{
      kind: 'edit';
      messageId: MessageId;
      text: string;
      attachments?: readonly StoredAttachmentRef[];
      references?: readonly CadReference[];
      annotations?: MessageAnnotations;
    }>
  | Readonly<{ kind: 'regenerate'; execution?: CadAgentExecution; requestId?: RunId }>
  /**
   * Resume the saved run only. Admission refuses if the host cannot continue
   * it; replaying the last turn is the separate `regenerate` gesture.
   */
  | Readonly<{ kind: 'continue' }>;

/** The one turn a chat holds: its run, the attempt it waits above, its lease and what it dispatches. @public */
export type ChatTurn = Readonly<{
  /** The admission idempotency key, shared by the lease and the host request; a `continue` names the run it resumes. */
  runId: StoredRunId;
  /**
   * The attempt the turn waits above (charter D8): 0 for a turn that starts its run; for a `continue`, the attempt the
   * admission's own caught-up read holds. Only an end above it releases the turn (TI4).
   */
  attempt: number;
  /** The user message the checkout's lease is keyed by. */
  leaseTurnId: TurnId | undefined;
  /** What the request lifecycle must dispatch for this turn. */
  request: ChatRequest;
}>;

/**
 * The chat's log as the store reads it when a gesture is made (TD1): `unknown` before the session's first read, or
 * while that log's current run is live and a Stop no request can re-aim is pending; otherwise `live` or `quiet` by the
 * current run of the log as last read.
 *
 * @public
 */
export type ChatLogAtGesture = 'quiet' | 'live' | 'unknown';

/**
 * Why the store released the turn (TD2, TD3). `ended` is checked against the turn's run and must be above its
 * attempt; an outcome is checked against the command id of the turn's request.
 *
 * @public
 */
export type ChatTurnRelease =
  | Readonly<{ cause: 'ended'; runId: StoredRunId; attempt: number }>
  | Readonly<{ cause: 'refused' | 'nothing' | 'gone'; commandId: HostCommand['commandId'] | undefined }>;

/** Input accepted when creating a chatSessionMachine actor; the store creates it as a root (PV-S5, L3 D10). @public */
export type ChatSessionMachineInput = Readonly<{
  chatId: ChatId;
  projectId: WorkingCopyId;
}>;

/**
 * Serializable state owned by chatSessionMachine, at its root: only what every state has. Every other fact is its
 * states' own context (MC-R26): the gesture in `admitting` and `holding`, the turn in `dispatched` and `holding.turn`,
 * the automatic resume's plan while `autoResume` waits, the heartbeat in `remotePull.awaiting`, and the branch in
 * `revision.line.onBranch`.
 *
 * Per-state context is types only (xstate alpha.59): a key written on entry stays in the snapshot unless the transition
 * that leaves its state clears it. Every exit from a wait and from `onBranch` writes its key `undefined`, so the plan and
 * the branch hold a value only while their state is active, as the plan did as built (D21). The heartbeat, like the run
 * region's turn and gesture, may remain after its state ends, as it did as built; each is read only inside its state
 * (the heartbeat by the `pullHeartbeat` delay, the turn and gesture through `selectChatTurn` and `selectChatGesture`).
 *
 * @public
 */
export type ChatSessionMachineContext = Readonly<{
  chatId: ChatId;
  projectId: WorkingCopyId;
  /** An effect or child failure no transition modelled; the actor keeps answering (MC-R12). */
  fault: string | undefined;
  /** The last automatic resume a gesture superseded or the run's bound expired; it is never offered again. */
  autoResumeSpent: string | undefined;
}>;

/** The gesture `admitting` admits, or `holding` holds. @public */
export type ChatGestureContext = Readonly<{ gesture: ChatTurnGesture }>;
/** The turn `dispatched` holds. @public */
export type ChatTurnContext = Readonly<{ turn: ChatTurn }>;
/** The turn and the gesture held behind it, in `holding.turn`. @public */
export type ChatHeldTurnContext = Readonly<{ turn: ChatTurn; gesture: ChatTurnGesture }>;
/** The automatic resume in hand, in `autoResume.counting`, `awaitingAttempt` and `resuming`. @public */
export type ChatAutoResumeContext = Readonly<{ autoResume: AutoResumePlan }>;
/**
 * The heartbeat between two asks for a pull, in `remotePull.awaiting`. Milliseconds. Before the first
 * `runElsewhereAwaitsPull` the key is absent, where as built the root held 0; nothing reads it outside `awaiting`.
 *
 * @public
 */
export type ChatRemotePullContext = Readonly<{ pullHeartbeatMilliseconds: number }>;
/** The branch the chat's last settled turn landed on, in `revision.line.onBranch`. @public */
export type ChatBranchContext = Readonly<{ branch: string }>;

/** A countdown's plan. @public */
export type AutoResumeCountdown = Extract<AutoResumePlan, { kind: 'rateLimit' | 'providerUnavailable' }>;
/** A pending model attempt's plan. @public */
export type AutoResumeAttempt = Extract<AutoResumePlan, { kind: 'modelPending' }>;

/** Events accepted by chatSessionMachine. @public */
export type ChatSessionMachineEvent =
  /** The person asked for a turn, over the log as the store read it. The only way a turn is ever started. */
  | { readonly type: 'requestTurn'; readonly gesture: ChatTurnGesture; readonly log: ChatLogAtGesture }
  /** `admitTurn`'s answer: the request is composed; the host places it (W8 TS-S5). */
  | { readonly type: 'turnAdmitted'; readonly turn: ChatTurn }
  /**
   * A Stop took a send back. With its queue id it withdraws that queued send's admission or turn; nothing was placed,
   * because the host places only a dispatched turn (V4). Without one (the sidebar Stop) it withdraws whatever gesture
   * is being admitted, and only that.
   */
  | { readonly type: 'withdrawTurn'; readonly queueId?: MessageId }
  /** The store's release (TD2, TD3): the turn's run ended above its attempt, or its command reached an outcome. */
  | ({ readonly type: 'turnReleased' } & ChatTurnRelease)
  /** The chat's log as last read holds no live run (TD2 L4). */
  | { readonly type: 'logQuiet' }
  /** The chat's log as last read holds a live run and no fixed Stop is pending (TD2 L5). */
  | { readonly type: 'logLive' }
  /** The chat's log cannot be read for good (TD2 L3). */
  | { readonly type: 'logRefused' }
  | { readonly type: 'turnFinalized'; readonly branch: string }
  | { readonly type: 'dirtyChanged'; readonly dirty: boolean }
  | { readonly type: 'syncState'; readonly state: ChatSyncState }
  /** The chat's visible failure resumes on its own (audit R5); the store re-offers it on every change. */
  | { readonly type: 'autoResumeOffered'; readonly plan: AutoResumePlan }
  /** The visible failure no longer resumes on its own: it is gone, or another failure replaced it. */
  | { readonly type: 'autoResumeWithdrawn' }
  /** Another device's run on this chat awaits pulls of the project's remote (XD3, rounds 18 and 19). */
  | { readonly type: 'runElsewhereAwaitsPull'; readonly heartbeatMilliseconds: number }
  /** No run elsewhere awaits pulls any more. */
  | { readonly type: 'runElsewherePullSettled' };

/** What this chat tells its watchers when anything visible moved. @public */
export type ChatSessionMachineEmitted =
  | { readonly type: 'statusChanged'; readonly chatId: ChatId }
  /** Carry out the admitted turn. The request lifecycle owns the stream, not the turn. */
  | { readonly type: 'startTurnRequest'; readonly chatId: ChatId; readonly request: ChatRequest }
  /** A gesture arrived over a live turn or run: ask it to stop so the gesture can be admitted. */
  | { readonly type: 'stopTurnRequest'; readonly chatId: ChatId }
  /** An automatic resume's wait ended: the store records it in the ledger and resumes the run. */
  | { readonly type: 'autoResumeDue'; readonly chatId: ChatId; readonly plan: AutoResumePlan }
  /** Ask the project for a pull of its remote now. */
  | { readonly type: 'remotePullDue'; readonly chatId: ChatId };

/** A live chat session actor. @public */
export type ChatSessionActorRef = ActorRefFrom<typeof chatSessionMachine>;

/** What `lookUpModelAttempt` asks about; `''` while no attempt is pending. */
export type AttemptLookupInput = Readonly<{ attemptId: ModelAttemptId | '' }>;

/** What `admitTurn` is asked with: the chat, its working copy and the gesture. */
type AdmitTurnInput = { readonly chatId: ChatId; readonly routeKey: string; readonly gesture: ChatTurnGesture };

const chatSessionActors = {
  /* Also replaced by `sessions-store.ts`. The defaults refuse rather than
   * pretend: a chat whose turn host has not published its services cannot
   * admit a turn, and saying so is what puts the reason on the banner. */
  admitTurn: fromSafeAsync<{ readonly type: 'turnAdmitted'; readonly turn: ChatTurn }, AdmitTurnInput>(
    async ({ input }) => {
      throw new Error(`This chat (${input.chatId}) has no turn host to admit a turn.`);
    },
  ),
  /* The attempt route's answer for a pending model attempt (`lookUpModelAttempt`); the store provides it (MC-R8). */
  lookUpModelAttempt: createAsyncLogic<'settled' | 'waiting', AttemptLookupInput>({
    run: async () => {
      throw new Error('chat-session: lookUpModelAttempt was not provided.');
    },
  }),
};

type ChatSessionEnqueue = EnqueueObject<
  ChatSessionMachineEvent,
  ChatSessionMachineEmitted,
  SystemRegistry,
  typeof chatSessionActors
>;

type ChatSessionArgs<EventUnion> = Readonly<{ context: ChatSessionMachineContext; event: EventUnion }>;
type EventOf<EventType extends ChatSessionMachineEvent['type']> = Extract<ChatSessionMachineEvent, { type: EventType }>;

/** The tag a consumer asks the run region about (MC-R28): the page is admitting, holds a turn, or holds a gesture. */
export type ChatSessionTag = 'open';

/**
 * The `MessageQueue.tla` action a turn transition refines (MC-R27). `ReleaseTurn` is the store's release (TD2) and the
 * acting tab's outcome (TD3); `Withdraw` is a Stop's take-back; `Deliver` sets the tab's turn.
 *
 * @public
 */
export type ChatSessionAction = 'Deliver' | 'ReleaseTurn' | 'Withdraw';

/**
 * `{ to, meta }` (MC-R27), typed as its transition function.
 * ponytail: alpha.59's `setup` types omit the `{ to, meta }` form the runtime takes; drop the cast when xstate types it.
 */
const refines = <F>(tla: ChatSessionAction, to: F): F =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- see above.
  ({ meta: { tla }, to }) as unknown as F;

const announce = (context: Pick<ChatSessionMachineContext, 'chatId'>, enq: ChatSessionEnqueue): void => {
  enq.emit({ type: 'statusChanged', chatId: context.chatId });
};

const failureMessage = (error: unknown, fallback: string): string =>
  error instanceof Error ? error.message : fallback;

const runTargets = {
  idle: '#chatRunIdle',
  admitting: '#chatRunAdmitting',
  dispatched: '#chatRunDispatched',
  holdingTurn: '#chatRunHoldingTurn',
  unread: '#chatRunUnread',
  asked: '#chatRunAsked',
  refused: '#chatRunRefused',
} as const;

/** The queue id a queued send's gesture or request carries. */
const queueIdOfGesture = (gesture: ChatTurnGesture): string | undefined =>
  gesture.kind === 'send' ? (gesture.queueId ?? gesture.message.id) : undefined;

/**
 * Whether a release names this turn (TI4): an end of its run above its attempt, or an outcome of its request's command.
 * A turn whose request has no command matches only an outcome with no command id.
 */
const releases = (turn: ChatTurn, event: EventOf<'turnReleased'>): boolean =>
  event.cause === 'ended'
    ? event.runId === turn.runId && event.attempt > turn.attempt
    : event.commandId === turn.request.command?.commandId;

/** A gesture from `idle` or `refused`: admitted over a quiet log, held over a live one, held unread before a read. */
const takeGesture = ({ context, event }: ChatSessionArgs<EventOf<'requestTurn'>>, enq: ChatSessionEnqueue) => {
  announce(context, enq);
  if (event.log === 'quiet') {
    return { target: runTargets.admitting, context: { gesture: event.gesture } };
  }
  if (event.log === 'live') {
    enq.emit({ type: 'stopTurnRequest', chatId: context.chatId });
    return { target: runTargets.asked, context: { gesture: event.gesture } };
  }
  return { target: runTargets.unread, context: { gesture: event.gesture } };
};

/* V2: a gesture over a live turn or run never asks for a second lease. It is held, and the run is asked to stop. */
const holdAgain = ({ context, event }: ChatSessionArgs<EventOf<'requestTurn'>>, enq: ChatSessionEnqueue) => {
  enq.emit({ type: 'stopTurnRequest', chatId: context.chatId });
  announce(context, enq);
  return { context: { gesture: event.gesture } };
};

/** The admission's answer, the person's withdrawal, or a release: what `holding.log` admits once the log is quiet. */
const admitHeld = (
  { context }: Readonly<{ context: ChatSessionMachineContext & ChatGestureContext }>,
  enq: ChatSessionEnqueue,
) => {
  announce(context, enq);
  return { target: runTargets.admitting, context: { gesture: context.gesture } };
};

const refuse = ({ context }: Readonly<{ context: ChatSessionMachineContext }>, enq: ChatSessionEnqueue) => {
  announce(context, enq);
  return { target: runTargets.refused };
};

/* ── Automatic resume (audit R5) ───────────────────────────────────────────── */

const autoResumeStates = {
  idle: '#autoResumeIdle',
  counting: '#autoResumeCounting',
  awaitingAttempt: '#autoResumeAwaitingAttempt',
  resuming: '#autoResumeResuming',
} as const;

/* A per-state key, read by a delay, which `setup` types with the root context only, or by a selector after `matches`,
 * whose narrowed context is untyped. Either reads it only while the state that holds the key is active (MC-R26): the
 * heartbeat and the run region's keys may remain after their state ends, so a read outside it would see a stale value. */
const stateContextOf = <StateContext>(context: unknown): Partial<StateContext> =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- per-state keys, read only inside their states.
  context as Partial<StateContext>;

/* The store re-offers the visible failure on every change it hears, so the same key is idempotent re-delivery, and a
 * spent key (superseded by a gesture, or past the run's bound) is never waited out again. A new key replaces the wait.
 * A wait that fired is not spent here: the page-wide ledger records the resume, so the store offers it no more.
 * `inHand` is the wait the state holds, absent in `idle`. */
const offerAutoResume = (
  { context, event }: ChatSessionArgs<EventOf<'autoResumeOffered'>>,
  enq: ChatSessionEnqueue,
  inHand?: AutoResumePlan,
) => {
  if (event.plan.key === context.autoResumeSpent || event.plan.key === inHand?.key) {
    /* Idempotent re-delivery of the wait in hand, or of one already spent. */
    return {};
  }
  announce(context, enq);
  return event.plan.kind === 'modelPending'
    ? { target: autoResumeStates.awaitingAttempt, reenter: true, context: { autoResume: event.plan } }
    : { target: autoResumeStates.counting, reenter: true, context: { autoResume: event.plan } };
};

/* An offer while a wait is in hand: the same key is re-delivery, another replaces the wait. */
const reofferAutoResume = (
  args: Readonly<{ context: ChatSessionMachineContext & ChatAutoResumeContext; event: EventOf<'autoResumeOffered'> }>,
  enq: ChatSessionEnqueue,
) => offerAutoResume(args, enq, args.context.autoResume);

/* The wait ended: the store resumes the run, and the chat keeps presenting the wait until the failure is gone. */
const autoResumeDue = (context: ChatSessionMachineContext, plan: AutoResumePlan, enq: ChatSessionEnqueue) => {
  enq.emit({ type: 'autoResumeDue', chatId: context.chatId, plan });
  announce(context, enq);
  return { target: autoResumeStates.resuming, context: { autoResume: plan } };
};

const withdrawAutoResume = ({ context }: ChatSessionArgs<EventOf<'autoResumeWithdrawn'>>, enq: ChatSessionEnqueue) => {
  announce(context, enq);
  return { target: autoResumeStates.idle, context: { autoResume: undefined } };
};

/* A gesture (the card's Resume, a new message) supersedes the wait, so the wait never resumes a second time; and the
 * run's bound passing before the gateway settled the attempt spends it too: the card waits for the person (D4). */
const spendAutoResume = (
  { context }: Readonly<{ context: ChatSessionMachineContext & ChatAutoResumeContext }>,
  enq: ChatSessionEnqueue,
) => {
  announce(context, enq);
  return { target: autoResumeStates.idle, context: { autoResume: undefined, autoResumeSpent: context.autoResume.key } };
};

const runStates = {
  idle: 'run.idle',
  admitting: 'run.admitting',
  dispatched: 'run.dispatched',
  holdingTurn: 'run.holding.turn',
  unread: 'run.holding.log.unread',
  asked: 'run.holding.log.asked',
  refused: 'run.refused',
} as const;
const pairs = (states: readonly string[], events: readonly string[]): Array<readonly [string, string]> =>
  states.flatMap((state) => events.map((type) => [state, type] as const));

/**
 * The (state, event) pairs this machine ignores (MC-R17).
 *
 * - `turnAdmitted` outside `admitting`: the answer of an admission a later gesture or a withdrawal abandoned.
 * - `withdrawTurn` in `idle`, `holding.log` and `refused`: a held gesture is never a queued send, and a Stop's
 *   take-back reaches these states when the release let go of the turn first.
 * - `turnReleased` where no turn is held: a release for a turn already let go, or for a command no turn holds.
 * - `logQuiet` and `logLive` outside `holding.log` (`logLive` only in `unread`), and `logRefused` where nothing is
 *   dispatched or held: the store sends each while its fact holds, and only these states wait for it.
 * - `autoResumeWithdrawn` with no wait in hand.
 * - `requestTurn` in `autoResume.resuming`: the store's own resume, or a gesture over it; the run region owns both.
 * - `runElsewhereAwaitsPull` while already asking, and `runElsewherePullSettled` while not.
 *
 * @public
 */
export const chatSessionIgnoredEvents: ReadonlyArray<readonly [state: string, eventType: string]> = [
  ...pairs(
    [runStates.idle, runStates.dispatched, runStates.holdingTurn, runStates.unread, runStates.asked, runStates.refused],
    ['turnAdmitted'],
  ),
  ...pairs([runStates.idle, runStates.unread, runStates.asked, runStates.refused], ['withdrawTurn']),
  ...pairs(
    [runStates.idle, runStates.admitting, runStates.unread, runStates.asked, runStates.refused],
    ['turnReleased'],
  ),
  ...pairs(
    [runStates.idle, runStates.admitting, runStates.dispatched, runStates.holdingTurn, runStates.refused],
    ['logQuiet'],
  ),
  ...pairs(
    [
      runStates.idle,
      runStates.admitting,
      runStates.dispatched,
      runStates.holdingTurn,
      runStates.asked,
      runStates.refused,
    ],
    ['logLive'],
  ),
  ...pairs([runStates.idle, runStates.admitting, runStates.refused], ['logRefused']),
  ['autoResume.idle', 'autoResumeWithdrawn'],
  ['autoResume.resuming', 'requestTurn'],
  ['remotePull.awaiting', 'runElsewhereAwaitsPull'],
  ['remotePull.idle', 'runElsewherePullSettled'],
];

/**
 * One chat's turn, host binding and revision state. Unread is the store's, derived from the chat's log (PV-S8).
 *
 * @public
 */
export const chatSessionMachine = setup({
  schemas: {
    context: types<ChatSessionMachineContext>(),
    events: eventSchemas<ChatSessionMachineEvent>(),
    input: types<ChatSessionMachineInput>(),
    emitted: eventSchemas<ChatSessionMachineEmitted>(),
    tags: types<ChatSessionTag>(),
    transitionMeta: types<{ tla: ChatSessionAction }>(),
  },
  /* MC-R26: every fact but the root's is typed as its states' context and read only inside them; the plan and the
   * branch are also cleared on exit (D21). */
  states: {
    run: {
      states: {
        idle: { id: 'chatRunIdle' },
        admitting: { id: 'chatRunAdmitting', schemas: { context: types<ChatGestureContext>() } },
        dispatched: { id: 'chatRunDispatched', schemas: { context: types<ChatTurnContext>() } },
        holding: {
          states: {
            turn: { id: 'chatRunHoldingTurn', schemas: { context: types<ChatHeldTurnContext>() } },
            log: {
              schemas: { context: types<ChatGestureContext>() },
              states: {
                unread: { id: 'chatRunUnread', schemas: { context: types<ChatGestureContext>() } },
                asked: { id: 'chatRunAsked', schemas: { context: types<ChatGestureContext>() } },
              },
            },
          },
        },
        refused: { id: 'chatRunRefused' },
      },
    },
    autoResume: {
      states: {
        idle: { id: 'autoResumeIdle' },
        counting: { id: 'autoResumeCounting', schemas: { context: types<ChatAutoResumeContext>() } },
        awaitingAttempt: {
          id: 'autoResumeAwaitingAttempt',
          schemas: { context: types<ChatAutoResumeContext>() },
          states: {
            lookingUp: { schemas: { context: types<ChatAutoResumeContext>() } },
            pausing: { schemas: { context: types<ChatAutoResumeContext>() } },
          },
        },
        resuming: { id: 'autoResumeResuming', schemas: { context: types<ChatAutoResumeContext>() } },
      },
    },
    remotePull: {
      states: {
        idle: {},
        awaiting: { schemas: { context: types<ChatRemotePullContext>() } },
      },
    },
    revision: {
      states: {
        line: {
          states: {
            onMain: {},
            onBranch: { schemas: { context: types<ChatBranchContext>() } },
          },
        },
        tree: { states: { clean: {}, dirty: {} } },
        sync: { states: { synced: {}, pending: {}, conflicted: {} } },
      },
    },
  },
  actors: chatSessionActors,
  /* The wait's delays were chosen by the store when it was offered, jitter included (N9). */
  delays: {
    autoResumeDelay: ({ context }) => {
      const plan = stateContextOf<ChatAutoResumeContext>(context).autoResume;
      return plan === undefined || plan.kind === 'modelPending' ? 0 : plan.delayMilliseconds;
    },
    attemptBound: ({ context }) => {
      const plan = stateContextOf<ChatAutoResumeContext>(context).autoResume;
      return plan?.kind === 'modelPending' ? plan.boundMilliseconds : 0;
    },
    attemptPoll: ({ context }) => {
      const plan = stateContextOf<ChatAutoResumeContext>(context).autoResume;
      return plan?.kind === 'modelPending' ? plan.pollMilliseconds : 0;
    },
    pullHeartbeat: ({ context }) => stateContextOf<ChatRemotePullContext>(context).pullHeartbeatMilliseconds ?? 0,
  },
}).createMachine({
  id: 'chat-session',
  /* 7: the run region holds only the turn (chat session turn reduction W6b). */
  version: '7',
  /* A fault no transition modelled is recorded and the chat keeps answering, so a render never throws (MC-R12). */
  onError: ({ event }) => ({ context: { fault: failureMessage(event.error, 'chat-session fault') } }),
  context: ({ input }) => ({
    chatId: input.chatId,
    projectId: input.projectId,
    fault: undefined,
    autoResumeSpent: undefined,
  }),
  type: 'parallel',
  states: {
    run: {
      initial: 'idle',
      states: {
        /* No gesture and no turn. */
        idle: {
          id: 'chatRunIdle',
          on: { requestTurn: takeGesture },
        },
        /* The gesture is being admitted. A second gesture re-enters the state, which aborts the admission in flight:
         * nothing was placed, because the host places only a dispatched turn (V4). */
        admitting: {
          id: 'chatRunAdmitting',
          tags: ['open'],
          invoke: {
            id: 'admitTurn',
            src: 'admitTurn',
            /* The session's route key is its working copy's: its own admission admits it (project identity W8). */
            input: ({ context }) => ({
              chatId: context.chatId,
              routeKey: context.projectId,
              gesture: context.gesture,
            }),
            /* A refusal is stamped on the chat's record (TF5); this state carries no reason (TI6). */
            onError: refuse,
          },
          on: {
            requestTurn: ({ context, event }, enq) => {
              announce(context, enq);
              return { target: runTargets.admitting, reenter: true, context: { gesture: event.gesture } };
            },
            /* Leaving the state stops `admitTurn`; its late answer is ignored outside `admitting`. */
            withdrawTurn: refines('Withdraw', ({ context, event }, enq) => {
              if (event.queueId !== undefined && queueIdOfGesture(context.gesture) !== event.queueId) {
                return {};
              }
              announce(context, enq);
              return { target: runTargets.idle };
            }),
            turnAdmitted: refines('Deliver', ({ context, event }, enq) => {
              enq.emit({ type: 'startTurnRequest', chatId: context.chatId, request: event.turn.request });
              announce(context, enq);
              return { target: runTargets.dispatched, context: { turn: event.turn } };
            }),
          },
        },
        /* The request is out, or kept on a wait; the turn waits for its release (TD2, TD3). */
        dispatched: {
          id: 'chatRunDispatched',
          tags: ['open'],
          on: {
            requestTurn: ({ context, event }, enq) => {
              enq.emit({ type: 'stopTurnRequest', chatId: context.chatId });
              announce(context, enq);
              return { target: runTargets.holdingTurn, context: { turn: context.turn, gesture: event.gesture } };
            },
            turnReleased: refines('ReleaseTurn', ({ context, event }, enq) => {
              if (!releases(context.turn, event)) {
                return {};
              }
              announce(context, enq);
              return { target: event.cause === 'refused' ? runTargets.refused : runTargets.idle };
            }),
            logRefused: refuse,
            /* Only the turn's own queued send is taken back; the id-less form is the admission's. */
            withdrawTurn: refines('Withdraw', ({ context, event }, enq) => {
              if (event.queueId === undefined || context.turn.request.queueId !== event.queueId) {
                return {};
              }
              announce(context, enq);
              return { target: runTargets.idle };
            }),
          },
        },
        holding: {
          tags: ['open'],
          /* Entered only by its children's ids; `log.unread` is where a gesture waits for a read. */
          initial: 'log',
          states: {
            /* A gesture over this page's own turn: the turn's release, not a quiet log, ends the wait. */
            turn: {
              id: 'chatRunHoldingTurn',
              on: {
                requestTurn: holdAgain,
                turnReleased: refines('ReleaseTurn', ({ context, event }, enq) => {
                  if (!releases(context.turn, event)) {
                    return {};
                  }
                  announce(context, enq);
                  return { target: runTargets.unread, context: { gesture: context.gesture } };
                }),
                logRefused: refuse,
                withdrawTurn: refines('Withdraw', ({ context, event }, enq) => {
                  if (event.queueId === undefined || context.turn.request.queueId !== event.queueId) {
                    return {};
                  }
                  announce(context, enq);
                  return { target: runTargets.unread, context: { gesture: context.gesture } };
                }),
              },
            },
            /* A gesture over the log: admitted once the log as last read is quiet (L4). */
            log: {
              initial: 'unread',
              on: {
                logQuiet: admitHeld,
                logRefused: refuse,
              },
              states: {
                /* This log's run has not been asked to stop: before the first read, after a turn's release, or while a
                 * Stop no request can re-aim is pending (TD2 L5). */
                unread: {
                  id: 'chatRunUnread',
                  on: {
                    logLive: ({ context }, enq) => {
                      enq.emit({ type: 'stopTurnRequest', chatId: context.chatId });
                      announce(context, enq);
                      return { target: runTargets.asked };
                    },
                    requestTurn: ({ context, event }, enq) => {
                      announce(context, enq);
                      if (event.log !== 'live') {
                        return { target: runTargets.unread, context: { gesture: event.gesture } };
                      }
                      enq.emit({ type: 'stopTurnRequest', chatId: context.chatId });
                      return { target: runTargets.asked, context: { gesture: event.gesture } };
                    },
                  },
                },
                /* This machine asked the log's run to stop; a further gesture asks again (machine as built). */
                asked: {
                  id: 'chatRunAsked',
                  on: { requestTurn: holdAgain },
                },
              },
            },
          },
        },
        /* The last gesture was refused; the stamped refusal on the chat's record says why (TF5, TI6). */
        refused: {
          id: 'chatRunRefused',
          on: { requestTurn: takeGesture },
        },
      },
    },
    /* A failure that passes by itself, waited out on the store's clock (audit R5). */
    autoResume: {
      initial: 'idle',
      states: {
        idle: {
          id: 'autoResumeIdle',
          on: { autoResumeOffered: (args, enq) => offerAutoResume(args, enq) },
        },
        /* A rate limit's or a provider outage's countdown. */
        counting: {
          id: 'autoResumeCounting',
          after: {
            autoResumeDelay: ({ context }, enq) => autoResumeDue(context, context.autoResume, enq),
          },
          on: {
            requestTurn: spendAutoResume,
            autoResumeWithdrawn: withdrawAutoResume,
            autoResumeOffered: reofferAutoResume,
          },
        },
        /* A run abandoned around a pending model attempt: ask the attempt route until the gateway settles it, within
         * the run's bound (RA-R1, D4). */
        awaitingAttempt: {
          id: 'autoResumeAwaitingAttempt',
          initial: 'lookingUp',
          after: {
            attemptBound: spendAutoResume,
          },
          on: {
            requestTurn: spendAutoResume,
            autoResumeWithdrawn: withdrawAutoResume,
            autoResumeOffered: reofferAutoResume,
          },
          states: {
            lookingUp: {
              invoke: {
                id: 'lookUpModelAttempt',
                src: 'lookUpModelAttempt',
                input: ({ context }) => ({
                  attemptId: context.autoResume.kind === 'modelPending' ? context.autoResume.attemptId : '',
                }),
                onDone: ({ context, event }, enq) =>
                  event.output === 'settled' ? autoResumeDue(context, context.autoResume, enq) : { target: 'pausing' },
                /* The lookup answers every failure `waiting` and never throws, so a throw is a defect: record it and
                 * stop waiting, and the card waits for the person (MC-R12, MC-R29). */
                onError: ({ context, event }, enq) => {
                  announce(context, enq);
                  return {
                    target: autoResumeStates.idle,
                    context: {
                      fault: failureMessage(event.error, 'lookUpModelAttempt failed'),
                      autoResume: undefined,
                      autoResumeSpent: context.autoResume.key,
                    },
                  };
                },
              },
            },
            pausing: {
              after: { attemptPoll: { target: 'lookingUp' } },
            },
          },
        },
        /* The wait ended and the store resumed the run: the card keeps presenting the wait until the failure leaves
         * the chat (the store withdraws it) or another failure replaces it. */
        resuming: {
          id: 'autoResumeResuming',
          on: { autoResumeWithdrawn: withdrawAutoResume, autoResumeOffered: reofferAutoResume },
        },
      },
    },
    /* Pulls of the project's remote while another device's run on this chat awaits them (XD3, rounds 18 and 19):
     * asked once it starts awaiting them, then once a heartbeat while it still does. */
    remotePull: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            runElsewhereAwaitsPull: ({ context, event }, enq) => {
              enq.emit({ type: 'remotePullDue', chatId: context.chatId });
              return { target: 'awaiting', context: { pullHeartbeatMilliseconds: event.heartbeatMilliseconds } };
            },
          },
        },
        awaiting: {
          after: {
            pullHeartbeat: ({ context }, enq) => {
              enq.emit({ type: 'remotePullDue', chatId: context.chatId });
              return { target: 'awaiting', reenter: true };
            },
          },
          on: { runElsewherePullSettled: { target: 'idle' } },
        },
      },
    },
    revision: {
      type: 'parallel',
      states: {
        line: {
          initial: 'onMain',
          states: {
            onMain: {},
            onBranch: {},
          },
          on: {
            turnFinalized: ({ context, event }, enq) => {
              announce(context, enq);
              return event.branch === 'main'
                ? { target: '.onMain', context: { branch: undefined } }
                : { target: '.onBranch', context: { branch: event.branch } };
            },
          },
        },
        tree: {
          initial: 'clean',
          states: { clean: {}, dirty: {} },
          on: {
            dirtyChanged: ({ context, event }, enq) => {
              announce(context, enq);
              return { target: event.dirty ? '.dirty' : '.clean' };
            },
          },
        },
        sync: {
          initial: 'synced',
          states: { synced: {}, pending: {}, conflicted: {} },
          on: {
            syncState: ({ context, event }, enq) => {
              announce(context, enq);
              return { target: `.${event.state}` };
            },
          },
        },
      },
    },
  },
});

type ChatSessionSnapshot = ReturnType<ChatSessionActorRef['getSnapshot']>;

/** A state's own context, read only after `matches` names the state that holds it (MC-R26). */
const runContextOf = (snapshot: ChatSessionSnapshot): Partial<ChatHeldTurnContext> =>
  stateContextOf<ChatHeldTurnContext>(snapshot.context);

/**
 * The turn this chat holds: in `dispatched` and `holding.turn`.
 *
 * @param snapshot - The chat machine's snapshot.
 * @returns The turn, or `undefined` when none is held.
 * @public
 */
export const selectChatTurn = (snapshot: ChatSessionSnapshot): ChatTurn | undefined =>
  snapshot.matches({ run: 'dispatched' }) || snapshot.matches({ run: { holding: 'turn' } })
    ? runContextOf(snapshot).turn
    : undefined;

/**
 * The gesture this chat is admitting (`admitting`) or holds behind a turn or a run (`holding`).
 *
 * @param snapshot - The chat machine's snapshot.
 * @returns The gesture, or `undefined`.
 * @public
 */
export const selectChatGesture = (snapshot: ChatSessionSnapshot): ChatTurnGesture | undefined =>
  snapshot.matches({ run: 'admitting' }) || snapshot.matches({ run: 'holding' })
    ? runContextOf(snapshot).gesture
    : undefined;

/**
 * The automatic resume in hand: in `autoResume.counting`, `awaitingAttempt` and `resuming`.
 *
 * @param snapshot - The chat machine's snapshot.
 * @returns The plan, or `undefined` while `autoResume` is `idle`.
 * @public
 */
export const selectAutoResumePlan = (snapshot: ChatSessionSnapshot): AutoResumePlan | undefined =>
  snapshot.matches({ autoResume: 'idle' })
    ? undefined
    : stateContextOf<ChatAutoResumeContext>(snapshot.context).autoResume;

/**
 * The branch the chat's last settled turn landed on, in `revision.line.onBranch`; `main` is no branch here (A29).
 *
 * @param snapshot - The chat machine's snapshot.
 * @returns The branch, or `undefined` on `main`.
 * @public
 */
export const selectChatBranch = (snapshot: ChatSessionSnapshot): string | undefined =>
  snapshot.matches({ revision: { line: 'onBranch' } })
    ? stateContextOf<ChatBranchContext>(snapshot.context).branch
    : undefined;
