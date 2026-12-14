import type { ChatId } from '@taucad/project-core/chat-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { setup, types } from 'xstate';
import { routeIdOrUndefined } from '@taucad/project-library/types/project-library.types';
import type { ActorRefFrom, EnqueueObject, SystemRegistry } from 'xstate';

import { eventSchemas } from '@taucad/ui-core/lib/xstate.lib';
import { projectSessionMachine } from '#machines/project-session.machine.js';
import type {
  ProjectSessionAvailability,
  ProjectSessionCloseReason,
  ProjectSessionOpenRequest,
  ProjectSessionState,
} from '#machines/project-session.machine.js';

/**
 * The client's live set (S44, A35).
 *
 * One app singleton, created with `createActor` in a store module beside the
 * chat store and provided through context — never with `useActorRef`, so
 * Strict Mode cannot double-start every project (A38).
 *
 * It decides every open and every close. Navigation only ever sends `open` and
 * `touch`; nothing in the app closes a project as a side effect of leaving it
 * (I22). The two visible policies — the idle window and the live-project
 * budget — refuse to touch a running, dirty or unpushed project (I24, I25) and
 * say why on the snapshot the sidebar reads. On a one-project device, opening
 * another project is the person leaving the current one, so it closes that
 * project as their own close unless a run would stop (B-08).
 */

/** The browser holds at most eight live projects (OQ-W25, operator ruling). */
export const browserLiveProjectBudget = 8;

/**
 * A phone or low-memory device holds one live project (B-08).
 *
 * Each live project keeps its kernel WASM, workers and caches; on an iPhone a
 * second retained OCCT project alone can reach the tab's memory limit.
 */
export const constrainedLiveProjectBudget = 1;

/**
 * The live-project budget for a host.
 *
 * @param host - Whether this is the desktop app, and whether the device is memory-constrained.
 * @returns Desktop: no count (it is memory-bound). Otherwise the constrained or browser budget.
 * @public
 */
export const liveProjectBudgetFor = (host: Readonly<{ desktop: boolean; constrained: boolean }>): number => {
  if (host.desktop) {
    return Number.POSITIVE_INFINITY;
  }
  return host.constrained ? constrainedLiveProjectBudget : browserLiveProjectBudget;
};

/** Why a policy refused to close a project. @public */
export type SessionsCloseRefusal = 'running' | 'dirty' | 'unpushed';

/** What one live project looks like to the registry. @public */
export type SessionsProjectStatus = Readonly<{
  state: ProjectSessionState;
  runs: number;
  dirty: boolean;
  pushed: boolean;
  /** Refs this device has not had acknowledged — quit's `Backing up n`. */
  pending: number;
  /** The session's first file check (A14), which gives the viewer stage's wait the open's words. */
  availability: ProjectSessionAvailability;
}>;

/**
 * An open waiting for a closing session to release its slot, with the request it will open with (R3-F2).
 *
 * @public
 */
export type SessionsPendingOpen = Readonly<{ routeKey: WorkingCopyId; request: ProjectSessionOpenRequest }>;

/** Why a project is no longer live, for the row that shows the reason. @public */
export type SessionsClosedRecord = Readonly<{ reason: ProjectSessionCloseReason; at: number }>;

/** Input accepted when creating the sessionsMachine actor. @public */
export type SessionsMachineInput = Readonly<{
  /** Browser: 8. Desktop is memory-bound, so it passes `Infinity`. */
  budget?: number;
  /** EQ15's liveness idle-close window, handed to every child. */
  idleWindowMilliseconds?: number;
  startBoundMilliseconds?: number;
  closeFlushMilliseconds?: number;
}>;

/** Serializable state owned by sessionsMachine, plus its child refs. @public */
export type SessionsMachineContext = Readonly<{
  budget: number;
  idleWindowMilliseconds: number;
  startBoundMilliseconds: number;
  closeFlushMilliseconds: number;
  refs: Readonly<Record<string, ActorRefFrom<typeof projectSessionMachine>>>;
  status: Readonly<Record<string, SessionsProjectStatus>>;
  /**
   * Recency as a sequence, not a clock.
   *
   * "Least recently touched" is an order, and an order is what a pure `assign`
   * can produce. A wall clock here would make the budget policy depend on the
   * machine reading the world.
   */
  touchOrder: Readonly<Record<string, number>>;
  sequence: number;
  /** Why each closed project closed; the sidebar shows this as row text. */
  closed: Readonly<Record<string, SessionsClosedRecord>>;
  /** A policy that declined to close a project, and what stopped it (I24/I25). */
  refusals: Readonly<Record<string, SessionsCloseRefusal>>;
  /**
   * The project waiting for a closing session to release its slot (P47).
   *
   * The slot only exists once the closing session has flushed and released, so
   * a new destination or reopen is remembered here and resumed on `sessionClosed`,
   * with the request it came with. A newer open replaces both: one slot.
   */
  pendingOpen: SessionsPendingOpen | undefined;
  /**
   * The newest library epoch the registry has heard of (`libraryEpochChanged`), or `undefined` before the first.
   *
   * A resumed open whose request names an older epoch was built from an answer the library has since moved past, so
   * the registry drops it instead of spawning it and says so (`pendingOpenDropped`, spec-pf `RegistryChecksEpoch`).
   */
  libraryEpoch: number | undefined;
  /** An effect or child failure no transition modelled; the registry keeps answering (MC-R12). */
  fault: string | undefined;
}>;

/** Events accepted by sessionsMachine. @public */
export type SessionsMachineEvent =
  /** Every open carries its request: focus is the only outside sender (D7, A5b), and A10 made the field required. */
  | {
      readonly type: 'open';
      readonly routeKey: WorkingCopyId;
      readonly request: ProjectSessionOpenRequest;
      readonly reason?: string;
    }
  | { readonly type: 'close'; readonly routeKey: WorkingCopyId; readonly reason: ProjectSessionCloseReason }
  | { readonly type: 'touch'; readonly routeKey: WorkingCopyId }
  /** Focus's request for a live project moved to another chat; forwarded to its session (R3-F1). */
  | {
      readonly type: 'chatRequested';
      readonly routeKey: WorkingCopyId;
      readonly chatId?: ChatId;
      readonly createdChatId?: ChatId;
    }
  /**
   * The library is at `epoch` (spec-pf, A5c). Its sender (A5b) reports every epoch, the first included, before it
   * sends an open whose request names it; a resumed open built at another epoch is dropped.
   */
  | { readonly type: 'libraryEpochChanged'; readonly epoch: number }
  | { readonly type: 'idleExpired'; readonly routeKey: WorkingCopyId }
  /** Free memory: close every project a policy may close except the focused one (B-08). */
  | { readonly type: 'releaseMemory'; readonly keepRouteKey?: WorkingCopyId }
  | {
      readonly type: 'sessionState';
      readonly routeKey: WorkingCopyId;
      readonly state: ProjectSessionState;
      readonly runs: number;
      readonly dirty: boolean;
      readonly pushed: boolean;
      readonly pending?: number;
      readonly availability?: ProjectSessionAvailability;
    }
  | { readonly type: 'sessionClosed'; readonly routeKey: WorkingCopyId; readonly reason: ProjectSessionCloseReason }
  /** A live session's editor focused `chatId` for the chat it was asked for (A6d); announced for focus. */
  | {
      readonly type: 'sessionChatFocused';
      readonly routeKey: WorkingCopyId;
      readonly requestedChatId?: ChatId;
      readonly chatId: ChatId;
    }
  | { readonly type: 'cancelPendingOpen' }
  | { readonly type: 'quit' }
  | { readonly type: 'quitAnyway' };

/**
 * The sessions machine's public alphabet: every {@link SessionsMachineEvent} type, in the union's order. The totality
 * test samples each one and fails when this list and the union differ.
 *
 * @public
 */
export const sessionsEventTypes = [
  'open',
  'close',
  'touch',
  'chatRequested',
  'libraryEpochChanged',
  'idleExpired',
  'releaseMemory',
  'sessionState',
  'sessionClosed',
  'sessionChatFocused',
  'cancelPendingOpen',
  'quit',
  'quitAnyway',
] as const satisfies ReadonlyArray<SessionsMachineEvent['type']>;

/** What the registry tells the app. @public */
export type SessionsMachineEmitted =
  | { readonly type: 'liveSetChanged'; readonly routeKeys: readonly WorkingCopyId[] }
  | { readonly type: 'budgetRefused'; readonly routeKey: WorkingCopyId; readonly suggestions: readonly WorkingCopyId[] }
  | { readonly type: 'quiesced'; readonly forced: boolean }
  /**
   * The registry dropped a resumed open whose request's library epoch is stale, instead of spawning it. Focus
   * clears its open and sends it again from its fresh answer (spec-pf `PendingOpenDropped`).
   */
  | { readonly type: 'pendingOpenDropped'; readonly routeKey: WorkingCopyId; readonly epoch: number }
  /** A live session's editor focused a chat for the chat it was asked for (A6d): focus shows it (I18). */
  | {
      readonly type: 'chatFocused';
      readonly routeKey: WorkingCopyId;
      readonly requestedChatId?: ChatId;
      readonly chatId: ChatId;
    };

/** The app's sessions registry actor. @public */
export type SessionsActorRef = ActorRefFrom<typeof sessionsMachine>;

/* Every field of an entry, so a field added to `SessionsProjectStatus` cannot be left out of the comparison. */
const projectStatusFields = {
  state: true,
  runs: true,
  dirty: true,
  pushed: true,
  pending: true,
  availability: true,
} as const satisfies Record<keyof SessionsProjectStatus, true>;
const projectStatusKeys = Object.keys(projectStatusFields) as ReadonlyArray<keyof SessionsProjectStatus>;

/** Whether a report repeats the entry: equality over every field (U2). */
const sameProjectStatus = (entry: SessionsProjectStatus | undefined, reported: SessionsProjectStatus): boolean =>
  entry !== undefined && projectStatusKeys.every((key) => entry[key] === reported[key]);

const statusOf = (context: SessionsMachineContext, projectId: string): SessionsProjectStatus | undefined =>
  context.status[projectId];

/** A project a policy may close: no run, clean tree, nothing unpushed. */
const isClosable = (context: SessionsMachineContext, projectId: string): boolean => {
  const status = statusOf(context, projectId);
  return status?.runs === 0 && status.state !== 'closing' && !status.dirty && status.pushed;
};

/** What stopped a policy from closing this project. */
const refusalFor = (context: SessionsMachineContext, projectId: string): SessionsCloseRefusal | undefined => {
  const status = statusOf(context, projectId);
  if (status === undefined) {
    return undefined;
  }
  if (status.runs > 0) {
    return 'running';
  }
  if (status.dirty) {
    return 'dirty';
  }
  return status.pushed ? undefined : 'unpushed';
};

/**
 * How many refs the live set still owes the remote — quit's `Backing up n`.
 *
 * @param context - The registry's state.
 * @returns The total pending count across every live project.
 * @public
 */
export const sessionsPendingRevisions = (context: SessionsMachineContext): number =>
  Object.keys(context.refs).reduce((total, projectId) => total + (context.status[projectId]?.pending ?? 0), 0);

/**
 * The live projects a person could close to make room, least recently touched
 * first — the list the refusal names (I28).
 *
 * @param context - The registry's state.
 * @returns Closable live project ids, least recently touched first.
 */
export const sessionsCloseSuggestions = (context: SessionsMachineContext): readonly string[] =>
  Object.keys(context.refs)
    .filter((projectId) => isClosable(context, projectId))
    .sort((left, right) => (context.touchOrder[left] ?? 0) - (context.touchOrder[right] ?? 0));

/**
 * On a one-project device, the live projects opening another may close as the
 * person's own close: anything but a project with a run in flight, which only
 * the person may stop (I24). Least recently touched first.
 */
const switchCloseCandidates = (context: SessionsMachineContext): readonly string[] =>
  context.budget > constrainedLiveProjectBudget
    ? []
    : Object.keys(context.refs)
        .filter((projectId) => {
          const status = statusOf(context, projectId);
          return status?.runs === 0 && status.state !== 'closing';
        })
        .sort((left, right) => (context.touchOrder[left] ?? 0) - (context.touchOrder[right] ?? 0));

type SessionsEnqueue = EnqueueObject<
  SessionsMachineEvent,
  SessionsMachineEmitted,
  SystemRegistry,
  Readonly<{ projectSession: typeof projectSessionMachine }>
>;

/**
 * The route keys a record of the registry is filed under. Its keys come back as strings, so each is read again as the
 * route key it was filed under (a minted key, or a migrated row's project id). It runs in the registry's actions and in
 * render, so it never throws: a key that is neither shape, which only a route key ever files, is dropped.
 *
 * @param record - A record keyed by route key: the live sessions or their statuses.
 * @returns Its keys, as route keys.
 */
export const routeKeysIn = (record: Readonly<Record<string, unknown>>): WorkingCopyId[] =>
  Object.keys(record).flatMap((key) => {
    const routeKey = routeIdOrUndefined(key);
    return routeKey === undefined ? [] : [routeKey];
  });

const announceLiveSet = (liveSessions: SessionsMachineContext['refs'], enq: SessionsEnqueue): void => {
  enq.emit({ type: 'liveSetChanged', routeKeys: routeKeysIn(liveSessions) });
};

const touchProject = (context: SessionsMachineContext, projectId: string): Partial<SessionsMachineContext> => ({
  sequence: context.sequence + 1,
  touchOrder: { ...context.touchOrder, [projectId]: context.sequence + 1 },
});

/**
 * The epoch of a waiting open whose request was not built at the library epoch the registry last heard of (A5c), or
 * `undefined` when the open stands.
 *
 * The model drops a request whose epoch is not the library's (`RegistryChecksEpoch`). The registry's copy of that
 * epoch arrives by event and can lag, so when the two differ, or the registry has heard of none, it cannot know the
 * request is current, and it fails safe: it drops the open and says so, and focus re-sends from its fresh answer
 * (`liveness-registry-epoch`). An open whose request names no epoch resumes as it came.
 */
const staleEpochOf = (context: SessionsMachineContext, pending: SessionsPendingOpen): number | undefined => {
  const { epoch } = pending.request;
  return epoch !== undefined && epoch !== context.libraryEpoch ? epoch : undefined;
};

const withoutKey = <T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([id]) => id !== key));

/**
 * The (state, event) pairs this machine ignores (MC-R17).
 *
 * - While quitting, navigation and policy verbs: every session is already closing for quit.
 * - `quitAnyway` while ready: there is no quit to cut short.
 *
 * @public
 */
export const sessionsIgnoredEvents: ReadonlyArray<readonly [state: string, eventType: string]> = [
  ...['open', 'touch', 'chatRequested', 'close', 'idleExpired', 'releaseMemory', 'quit'].map(
    (type) => ['quitting', type] as const,
  ),
  ['ready', 'quitAnyway'],
];

/**
 * The client's live project set: who is open, what closed them, and quit.
 *
 * @public
 */
export const sessionsMachine = setup({
  schemas: {
    context: types<SessionsMachineContext>(),
    events: eventSchemas<SessionsMachineEvent>(),
    input: types<SessionsMachineInput>(),
    emitted: eventSchemas<SessionsMachineEmitted>(),
  },
  actors: { projectSession: projectSessionMachine },
  guards: {
    isLive: (context: SessionsMachineContext, routeKey: WorkingCopyId) => context.refs[routeKey] !== undefined,
    hasRoom: (context: SessionsMachineContext) => Object.keys(context.refs).length < context.budget,
    canPolicyClose: (context: SessionsMachineContext, routeKey: WorkingCopyId) => isClosable(context, routeKey),
    isQuiet: (context: SessionsMachineContext) => Object.keys(context.refs).length === 0,
    /* P47: a ninth open makes room by closing the least recently touched idle
     * project. Only when none is idle does the person have to choose. */
    hasIdleToClose: (context: SessionsMachineContext) => sessionsCloseSuggestions(context).length > 0,
  },
}).createMachine({
  id: 'sessions',
  version: '5',
  /* A fault no transition modelled is recorded and the registry keeps answering (MC-R12). */
  onError: ({ event }) => ({
    context: { fault: event.error instanceof Error ? event.error.message : 'sessions fault' },
  }),
  context: ({ input }) => ({
    budget: input.budget ?? browserLiveProjectBudget,
    idleWindowMilliseconds: input.idleWindowMilliseconds ?? 30 * 60 * 1000,
    startBoundMilliseconds: input.startBoundMilliseconds ?? 30_000,
    closeFlushMilliseconds: input.closeFlushMilliseconds ?? 5000,
    refs: {},
    status: {},
    touchOrder: {},
    sequence: 0,
    closed: {},
    refusals: {},
    pendingOpen: undefined,
    libraryEpoch: undefined,
    fault: undefined,
  }),
  initial: 'ready',
  on: {
    /* A child says where it is; the registry's policies read nothing else. */
    sessionState: ({ context, event }, enq) => {
      /* A close made to free a slot came back live or failed (a producer
       * refused, R4): the slot will not free, so the open the registry was
       * holding for it becomes the refusal the person answers (I28). */
      const closeRefused =
        context.status[event.routeKey]?.state === 'closing' && (event.state === 'live' || event.state === 'failed');
      const reopenRetained = closeRefused && event.state === 'live' && context.pendingOpen?.routeKey === event.routeKey;
      if (context.pendingOpen !== undefined && closeRefused && !reopenRetained) {
        enq.emit({
          type: 'budgetRefused',
          routeKey: context.pendingOpen.routeKey,
          suggestions: routeKeysIn(context.refs),
        });
      }
      const reported: SessionsProjectStatus = {
        state: event.state,
        runs: event.runs,
        dirty: event.dirty,
        pushed: event.pushed,
        pending: event.pending ?? 0,
        availability: event.availability ?? 'settled',
      };
      return {
        context: {
          pendingOpen: reopenRetained ? undefined : context.pendingOpen,
          /* A report of the facts the entry already has keeps the entry and the map (U2): readers select by identity. */
          status: sameProjectStatus(context.status[event.routeKey], reported)
            ? context.status
            : { ...context.status, [event.routeKey]: reported },
          /* R6: a refusal is about the facts at the time, not about the project.
           * The run settled, the tree was saved, the push landed — the reason is
           * gone, so the row stops saying it and the next `idleExpired` decides
           * again. */
          refusals:
            context.refusals[event.routeKey] !== undefined && event.runs === 0 && !event.dirty && event.pushed
              ? withoutKey(context.refusals, event.routeKey)
              : context.refusals,
        },
      };
    },
    /* The person said *Not now* to the budget: forget the refused open, or the
     * next close would resume something nobody is waiting for any more. */
    cancelPendingOpen: { context: { pendingOpen: undefined } },
    /* Monotonic: a late report of an older epoch never makes a stale request look current. */
    libraryEpochChanged: ({ context, event }) => ({
      context: {
        libraryEpoch: context.libraryEpoch === undefined ? event.epoch : Math.max(context.libraryEpoch, event.epoch),
      },
    }),
    /* Only a live session's report is announced; one from a session the registry let go is stale (MC-R18). */
    sessionChatFocused: ({ context, event }, enq) => {
      if (context.refs[event.routeKey] !== undefined) {
        enq.emit({
          type: 'chatFocused',
          routeKey: event.routeKey,
          chatId: event.chatId,
          ...(event.requestedChatId === undefined ? {} : { requestedChatId: event.requestedChatId }),
        });
      }
      return {};
    },
    /* The child finished its own `closing`; only now is the slot free. */
    sessionClosed: ({ context, event }, enq) => {
      const ref = context.refs[event.routeKey];
      if (ref !== undefined) {
        enq.stop(ref);
      }
      const liveSessions = withoutKey(context.refs, event.routeKey);
      const patch = {
        refs: liveSessions,
        status: withoutKey(context.status, event.routeKey),
        closed: { ...context.closed, [event.routeKey]: { reason: event.reason, at: context.sequence } },
      };
      /* The slot the budget close was making room for is free now (P47). The
       * open resumes with the request it came with (R3-F2), unless a library
       * change since made that request stale: then it is dropped and focus is
       * told, so it re-sends from a fresh answer (spec-pf, A5c). */
      if (context.pendingOpen !== undefined) {
        const pending = context.pendingOpen;
        const staleEpoch = staleEpochOf(context, pending);
        if (staleEpoch === undefined) {
          enq.raise({ type: 'open', routeKey: pending.routeKey, request: pending.request });
        } else {
          enq.emit({ type: 'pendingOpenDropped', routeKey: pending.routeKey, epoch: staleEpoch });
        }
        announceLiveSet(liveSessions, enq);
        return { context: { ...patch, pendingOpen: undefined } };
      }
      announceLiveSet(liveSessions, enq);
      return { context: patch };
    },
  },
  states: {
    ready: {
      on: {
        open: ({ context, event, guards, self, actors }, enq) => {
          /* A closing ref still owns its slot until flush and release finish.
           * Remember a return to it; any newer live destination supersedes that
           * intent. A live project itself only needs a touch (I22). */
          const pendingOpen: SessionsPendingOpen = { routeKey: event.routeKey, request: event.request };
          if (guards.isLive(context, event.routeKey)) {
            /* A request's chat reaches the session beside the touch (R3-F1), a request with none too: the route then
             * names no chat, and the session answers with the one its editor shows (A6d, I2). */
            const ref = context.refs[event.routeKey];
            if (ref !== undefined) {
              enq.sendTo(ref, {
                type: 'chatRequested',
                chatId: event.request.chatId,
                createdChatId: event.request.createdChatId,
              });
            }
            return {
              context: {
                ...touchProject(context, event.routeKey),
                pendingOpen: context.status[event.routeKey]?.state === 'closing' ? pendingOpen : undefined,
              },
            };
          }
          if (guards.hasRoom(context)) {
            const ref = enq.spawn(actors.projectSession, {
              id: `session:${event.routeKey}`,
              input: {
                routeKey: event.routeKey,
                request: event.request,
                parentRef: self,
                idleWindowMilliseconds: context.idleWindowMilliseconds,
                startBoundMilliseconds: context.startBoundMilliseconds,
                closeFlushMilliseconds: context.closeFlushMilliseconds,
              },
            });
            const liveSessions = { ...context.refs, [event.routeKey]: ref };
            announceLiveSet(liveSessions, enq);
            return {
              context: {
                ...touchProject(context, event.routeKey),
                refs: liveSessions,
                pendingOpen: undefined,
                closed: withoutKey(context.closed, event.routeKey),
                refusals: withoutKey(context.refusals, event.routeKey),
              },
            };
          }
          /* A closing slot is already making room. Restarting its close would
           * cancel the active flush; selecting another victim would close more
           * projects than this open needs. Keep only the latest destination. */
          if (Object.values(context.status).some((status) => status.state === 'closing')) {
            return { context: { pendingOpen } };
          }
          /* Over budget with something idle: close the least recently touched
           * idle project and say so on its row, then open (P47, AC24). The
           * close is asynchronous — the slot exists after that session's flush
           * and release — so the open is remembered and resumed. */
          if (guards.hasIdleToClose(context)) {
            const [victim] = sessionsCloseSuggestions(context);
            if (victim !== undefined) {
              enq.sendTo(context.refs[victim]!, { type: 'close', reason: 'budget' });
            }
            return { context: { pendingOpen } };
          }
          /* One-project device (B-08): the dialog below could only offer
           * *Close X and open*, so the open takes that answer itself — the
           * person's close, whose `closing` cuts and flushes a dirty or unpushed
           * project before releasing it (I25). A run would stop, so a running
           * project still asks (I24). */
          const [leaving] = switchCloseCandidates(context);
          if (leaving !== undefined) {
            enq.sendTo(context.refs[leaving]!, { type: 'close', reason: 'user' });
            return { context: { pendingOpen } };
          }
          /* Nothing is idle: the budget refuses and names the candidates, so
           * the person picks (I28). Never a silent drop.
           *
           * The refused open is remembered exactly as a budget close's is (R8):
           * whichever project the person then closes resumes it, so the dialog
           * sends one close and not a close plus a second open that would take
           * the `hasIdleToClose` branch against the still-closing victim. */
          enq.emit({ type: 'budgetRefused', routeKey: event.routeKey, suggestions: routeKeysIn(context.refs) });
          return { context: { pendingOpen } };
        },
        /* A touch or close for a project that is not live is stale (MC-R18). */
        touch: ({ context, event, guards }) =>
          guards.isLive(context, event.routeKey) ? { context: touchProject(context, event.routeKey) } : {},
        /* Forwarded to the live session; for a project that is not live it is stale (MC-R18). */
        chatRequested: ({ context, event }, enq) => {
          const ref = context.refs[event.routeKey];
          if (ref !== undefined) {
            enq.sendTo(ref, { type: 'chatRequested', chatId: event.chatId, createdChatId: event.createdChatId });
          }
          return {};
        },
        close: ({ context, event, guards }, enq) => {
          if (!guards.isLive(context, event.routeKey)) {
            return {};
          }
          const ref = context.refs[event.routeKey];
          if (ref !== undefined) {
            enq.sendTo(ref, { type: 'close', reason: event.reason });
          }
          return {};
        },
        /* The idle window is a visible policy, and a visible policy never
         * touches a running, dirty or unpushed project (I24, I25). */
        idleExpired: ({ context, event, guards }, enq) => {
          if (guards.canPolicyClose(context, event.routeKey)) {
            const ref = context.refs[event.routeKey];
            if (ref !== undefined) {
              enq.sendTo(ref, { type: 'close', reason: 'idle' });
            }
            return {};
          }
          const refusal = refusalFor(context, event.routeKey);
          return {
            context: {
              refusals: refusal === undefined ? context.refusals : { ...context.refusals, [event.routeKey]: refusal },
            },
          };
        },
        /* The memory policy is a visible policy too: it closes only what the
         * idle window could, says why on the row, and leaves the project on
         * screen alone (I24, I25, B-08). */
        releaseMemory: ({ context, event }, enq) => {
          let { refusals } = context;
          for (const [projectId, ref] of Object.entries(context.refs)) {
            if (projectId === event.keepRouteKey) {
              continue;
            }
            if (isClosable(context, projectId)) {
              enq.sendTo(ref, { type: 'close', reason: 'memory' });
              continue;
            }
            const refusal = refusalFor(context, projectId);
            if (refusal !== undefined) {
              refusals = { ...refusals, [projectId]: refusal };
            }
          }
          return refusals === context.refusals ? {} : { context: { refusals } };
        },
        quit: { target: 'quitting' },
      },
    },
    quitting: {
      /* Every live session runs its own `closing`, flush included (D31). */
      entry: ({ context }, enq) => {
        for (const ref of Object.values(context.refs)) {
          enq.sendTo(ref, { type: 'close', reason: 'quit' });
        }
      },
      always: ({ context, guards }) => (guards.isQuiet(context) ? { target: 'quiesced' } : undefined),
      on: { quitAnyway: { target: 'forced' } },
    },
    quiesced: {
      type: 'final',
      entry: (_, enq) => {
        enq.emit({ type: 'quiesced', forced: false });
      },
    },
    forced: {
      type: 'final',
      entry: (_, enq) => {
        enq.emit({ type: 'quiesced', forced: true });
      },
    },
  },
});
