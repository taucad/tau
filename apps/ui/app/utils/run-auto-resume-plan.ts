import { isResumableRun } from '@taucad/agent-host';
import type { ChatError as NormalizedChatError } from '@taucad/types';
import { parseErrorForPersistence } from '@taucad/chat-ui/utils/error.utils';
import { cardOf } from '@taucad/chat-ui/utils/chat-error-card';
import type { ChatProjection } from '#machines/chat-projection.logic.js';
import { selectCaughtUp, selectCurrentRun, selectRunFailure } from '#machines/chat-projection.logic.js';
import {
  autoResumableProviderUnavailableCode,
  autoResumableRateLimitCode,
  canAutoResumeModelPending,
  modelPendingPollMilliseconds,
  modelPendingResumeBy,
  nextProviderUnavailableRetry,
  nextRateLimitRetry,
  providerUnavailableRetryDelayMilliseconds,
  rateLimitRetryDelayMilliseconds,
} from '@taucad/chat-ui/utils/run-auto-resume';
import type { CommandId, StoredRunId } from '@taucad/agent-host/wire';
import type { ModelAttemptId } from '@taucad/project-core/model-attempt-id';
import { modelAttemptIdSchema } from '@taucad/project-core/model-attempt-id';

/**
 * Which failure the chat shows, and whether it resumes on its own (audit R5).
 *
 * The chat's failure card is presentation. Whether a failure resumes without a click, when, and how often, is the
 * chat's own workflow: `ChatSessionStore` reads {@link autoResumePlanOf} from the same facts the card reads, and the
 * chat's session machine holds the wait as an `after` delay. Closing the pane, scrolling the card out of the virtual
 * window, or a remount no longer stops or restarts it.
 */

/** The facts a chat's visible failure is read from: the host log's projection and the chat's saved error. */
export type VisibleFailureSource = Readonly<{
  projection?: ChatProjection | undefined;
  attachmentStatus?: 'unknown' | 'attached' | 'lost' | 'refused' | undefined;
  persistedError?: NormalizedChatError | undefined;
}>;

type VisibleChatError = Readonly<{
  error: NormalizedChatError;
  /**
   * The failure's identity from durable data, the same across a rerender, a remount and a projection rebuild: the
   * failed run's attempt, or the refused command's request. Only a live error with neither falls back to the error
   * object's own identity.
   */
  id: string;
}>;

const projectedFailureErrors = new WeakMap<Readonly<{ runId: StoredRunId; text: string }>, NormalizedChatError>();
const liveErrorIds = new WeakMap<Error | NormalizedChatError, string>();
let lastLiveErrorId = 0;

/** A live error's identity for as long as the chat holds that error object. */
function liveErrorId(error: Error | NormalizedChatError): string {
  let id = liveErrorIds.get(error);
  if (id === undefined) {
    lastLiveErrorId += 1;
    id = `live:${String(lastLiveErrorId)}`;
    liveErrorIds.set(error, id);
  }
  return id;
}

const refusalId = (refusal: NormalizedChatError): string | undefined =>
  refusal.requestId === undefined ? undefined : `refusal:${refusal.requestId}`;

/** Where a chat's log stands: its current run's attempt, or that it holds no run. */
const logPositionOf = (run: (Readonly<{ runId: StoredRunId }> & { readonly attempt: number }) | undefined): string =>
  run === undefined ? 'none' : `${run.runId}:${String(run.attempt)}`;

/** The detail a refusal of a gesture records its log position under. */
const refusedAtKey = 'refusedAt';

/** A refusal recorded before the log was read: no later run can be told from an earlier one. */
const unreadLog = 'unread';

/** The detail a refusal made before the log was read records its time under, the only order it has against a run. */
const refusedTimeKey = 'refusedTime';

/** The detail a refusal of a gesture records the gesture's kind under. */
const refusedGestureKey = 'refusedGesture';

/** What the person asked for when the page refused to start a turn. @public */
export type RefusedGesture = 'send' | 'edit' | 'regenerate' | 'continue' | 'stop';

/**
 * A refusal the page itself made of one gesture (a send, an edit, a retry, a resume, a stop), as the chat keeps it.
 *
 * Nothing ran, so the host log holds no trace of it, and the chat's saved error is its only record. It is a fact
 * about that gesture at that moment: it carries the gesture's own identity, and where the log stood when it was
 * refused, so a reader can tell it from a run that began afterwards, on this page or another. Without both it was
 * indistinguishable from a legacy chat-wide error, and was hidden as one on every healthy chat. It also names the
 * gesture, because the run under it is not the gesture's: only a refused Resume leaves that run as what to resume.
 *
 * @param error - The parsed refusal.
 * @param gesture - What the person asked for, the chat's projection when it was refused (`undefined` until the log
 *   has been read), and a source of unique ids.
 * @returns The refusal to persist.
 * @public
 */
export const refusalOfGesture = (
  error: NormalizedChatError,
  gesture: Readonly<{ kind: RefusedGesture; projection: ChatProjection | undefined; createId: () => string }>,
): NormalizedChatError => {
  const isLogRead = gesture.projection !== undefined && selectCaughtUp(gesture.projection);
  return {
    ...error,
    requestId: error.requestId ?? `gesture:${gesture.createId()}`,
    details: {
      ...error.details,
      [refusedAtKey]: isLogRead ? logPositionOf(selectCurrentRun(gesture.projection)) : unreadLog,
      ...(isLogRead ? {} : { [refusedTimeKey]: new Date().toISOString() }),
      [refusedGestureKey]: gesture.kind,
    },
  };
};

/**
 * A host's refusal of one command, as the store saves it: the command's request, run and type, stamped as a refused
 * gesture with where the log stood (NEW-1), so only a run that begins after it retires it, never the run before it.
 *
 * @param error - The parsed refusal.
 * @param command - The refused command's request, run, type and gesture, and the chat's projection when it was refused.
 * @returns The refusal to persist.
 * @public
 */
export const commandRefusalOf = (
  error: NormalizedChatError,
  command: Readonly<{
    requestId: CommandId;
    runId: StoredRunId;
    commandType: string;
    kind: RefusedGesture;
    projection: ChatProjection | undefined;
  }>,
): NormalizedChatError =>
  refusalOfGesture(
    {
      ...error,
      details: { ...error.details, runId: command.runId, commandType: command.commandType },
      requestId: command.requestId,
    },
    { kind: command.kind, projection: command.projection, createId: () => command.requestId },
  );

/**
 * Whether a refusal recorded before the log was read is still newer than the log's current run. Its time is the only
 * order it has: a run admitted, or an attempt of one resumed, after it (on this page or another) retires it, as a later
 * run or attempt retires a caught-up refusal by its position. A refusal with no time (recorded before times were kept)
 * stays shown, as it did. Two devices' clocks can disagree by seconds, while a refusal and a later run are a person's
 * gestures apart.
 */
const isUnreadRefusalCurrent = (
  refusedTime: unknown,
  projection: ChatProjection,
  run: ReturnType<typeof selectCurrentRun>,
): boolean => {
  const view = run === undefined ? undefined : projection.views[run.runId];
  const movedAt = view?.lifecycleAt ?? view?.admittedAt;
  return typeof refusedTime !== 'string' || movedAt === undefined || movedAt <= refusedTime;
};

/**
 * The chat's visible failure and its durable identity. Only the caught-up host log can retire a legacy chat-wide error.
 *
 * @param state - The chat's projection, attachment and errors.
 * @returns The failure the chat shows, or `undefined`.
 * @public
 */
export function selectVisibleChatErrorEntry(state: VisibleFailureSource): VisibleChatError | undefined {
  const { projection } = state;
  const caughtUp = projection !== undefined && selectCaughtUp(projection);
  const run = projection === undefined || !caughtUp ? undefined : selectCurrentRun(projection);
  /* A refusal of a gesture is newer than every run the log held when it was made, so it is shown over that run's own
   * failure; once the log holds a later run or attempt, that run is the chat's news and the refusal is retired. */
  const refusedAt = state.persistedError?.details?.[refusedAtKey];
  const gestureRefusal =
    state.persistedError?.requestId !== undefined && typeof refusedAt === 'string' ? state.persistedError : undefined;
  if (
    caughtUp &&
    gestureRefusal !== undefined &&
    (refusedAt === unreadLog
      ? isUnreadRefusalCurrent(gestureRefusal.details?.[refusedTimeKey], projection, run)
      : refusedAt === logPositionOf(run))
  ) {
    return { error: gestureRefusal, id: `refusal:${String(gestureRefusal.requestId)}` };
  }
  const persistedError = caughtUp && gestureRefusal !== undefined ? undefined : state.persistedError;
  if (
    projection !== undefined &&
    (run?.lifecycle === 'failed' || (run?.lifecycle === 'cancelled' && run.failure?.code === 'USER_STOPPED'))
  ) {
    const failure = selectRunFailure(projection, run.runId);
    if (failure !== undefined) {
      const key = projection.failure;
      if (key !== undefined) {
        let parsed = projectedFailureErrors.get(key);
        if (parsed === undefined) {
          parsed = parseErrorForPersistence(new Error(failure));
          projectedFailureErrors.set(key, parsed);
        }
        // A resumed run that fails again is a new failure: its attempt is part of the identity.
        return { error: parsed, id: `run:${key.runId}:${String(run.attempt)}` };
      }
    }
  }
  if (caughtUp && state.attachmentStatus === 'attached') {
    // A command refusal carries its command identity. A chat-wide legacy error
    // does not. A later healthy run also retires a prior refused Start, even
    // when a different page admitted that run and this page never cleared the
    // old chat record. A refused Resume still belongs to the same paused run;
    // the persisted command records that run identity, not just its command ID.
    const refusal = persistedError;
    if (refusal?.requestId === undefined) {
      /* R9: the host's own code did not load. The log reads without it, so a caught-up, attached chat is no proof the
       * failure is past; the store clears it once the worker loads. */
      return refusal?.code === 'WORKER_LOAD_FAILED' ? { error: refusal, id: liveErrorId(refusal) } : undefined;
    }
    const refusedRunId = refusal.details?.['runId'];
    const refusedCommandType = refusal.details?.['commandType'];
    if (
      run !== undefined &&
      (run.lifecycle !== 'paused' || refusedRunId !== run.runId || refusedCommandType !== 'resume')
    ) {
      return undefined;
    }
    return { error: refusal, id: `refusal:${refusal.requestId}` };
  }
  return persistedError === undefined
    ? undefined
    : { error: persistedError, id: refusalId(persistedError) ?? liveErrorId(persistedError) };
}

const isQuietEntry = (entry: VisibleChatError): boolean =>
  cardOf(entry.error.code, entry.error.category).category === 'quiet';

/**
 * The failure the chat's card shows: {@link selectVisibleChatErrorEntry} with the card's quiet rule. A `quiet` code
 * shows none (HA5 code table): a transport or handoff code is re-sent under the "Reconnecting…" cue (HA-I8), and a
 * send a Stop superseded ends without a word. A quiet refusal of a gesture never hides what it outranks: a Resume
 * answered `HOST_CLOSED` leaves the run's own card. The card and the sidebar row read this one selector (turn reduction
 * TD4 rule 3), so they cannot disagree.
 *
 * @param state - The chat's projection, attachment and saved error.
 * @returns The failure the card shows, or `undefined`.
 * @public
 */
export function selectShownChatErrorEntry(state: VisibleFailureSource): VisibleChatError | undefined {
  const entry = selectVisibleChatErrorEntry(state);
  if (entry === undefined || !isQuietEntry(entry)) {
    return entry;
  }
  const beneath =
    state.persistedError === undefined
      ? undefined
      : selectVisibleChatErrorEntry({ ...state, persistedError: undefined });
  return beneath === undefined || isQuietEntry(beneath) ? undefined : beneath;
}

/**
 * The gesture a shown failure refused, when it is the page's refusal of one (a send, an edit, a retry, a resume, a
 * stop), stamped by {@link refusalOfGesture}; `undefined` for a run's own failure or any other error.
 *
 * @param entry - A failure the chat shows.
 * @returns The refused gesture's kind, or `undefined`.
 * @public
 */
export const refusedGestureOf = (entry: VisibleChatError | undefined): RefusedGesture | undefined => {
  const kind = entry?.id.startsWith('refusal:') === true ? entry.error.details?.[refusedGestureKey] : undefined;
  return kind === 'send' || kind === 'edit' || kind === 'regenerate' || kind === 'continue' || kind === 'stop'
    ? kind
    : undefined;
};

/**
 * Whether the turn host will continue the chat's current run: the caught-up log's current run, never the error text,
 * which can outlive the run it names.
 *
 * @param projection - The chat's projection.
 * @returns `true` where a `continue` gesture will be admitted.
 * @public
 */
export const selectRunResumable = (projection: ChatProjection | undefined): boolean =>
  projection !== undefined && selectCaughtUp(projection) && isResumableRun(selectCurrentRun(projection));

/**
 * Whether Resume answers the chat's visible failure: the run is one the turn host will continue, and the failure is
 * that run's own or a refusal of a Resume of it. A refused send, edit or retry sits over a run it never touched, so
 * a card for it may not promise that run, and nothing resumes that run on the refusal's account.
 *
 * @param state - The chat's projection, attachment and errors.
 * @returns `true` where the visible failure's card may say Resume.
 * @public
 */
export const selectVisibleFailureResumable = (state: VisibleFailureSource): boolean => {
  const error = selectVisibleChatErrorEntry(state)?.error;
  if (
    error !== undefined &&
    state.persistedError !== undefined &&
    cardOf(error.code, error.category).category === 'quiet'
  ) {
    /* I2: a quiet refusal shows no card, so Resume is the card under it's to offer, as the chat shows that card. */
    return selectVisibleFailureResumable({ ...state, persistedError: undefined });
  }
  if (error === undefined || !selectRunResumable(state.projection)) {
    return false;
  }
  const refused = typeof error.details?.[refusedAtKey] === 'string';
  const refusedGesture = refused ? error.details?.[refusedGestureKey] : 'continue';
  /* HA-I4: a refused Resume offers Resume again only for a `resume` answer; a `never` or `reauth` one is not sent
   * again by the same gesture. */
  return (
    refusedGesture === 'continue' &&
    (!refused || error.code === undefined || cardOf(error.code, error.category).retry === 'resume')
  );
};

/** The failed run attempt a failure resumes on its own. @public */
export type AutoResumeTarget = Readonly<{ runId: StoredRunId; attempt: number }>;

/**
 * The current run's failed attempt, when the projection knows it.
 *
 * @param projection - The chat's projection.
 * @returns The attempt, or `undefined`.
 * @public
 */
export const selectAutoResumeTarget = (projection: ChatProjection | undefined): AutoResumeTarget | undefined => {
  const run = projection === undefined ? undefined : selectCurrentRun(projection);
  return run === undefined ? undefined : { runId: run.runId, attempt: run.attempt };
};

/**
 * The gateway attempt key a run abandoned around `MODEL_ATTEMPT_PENDING` waits on, read through the one card map.
 *
 * @param error - The parsed failure.
 * @returns The attempt key, or `undefined` for any other failure.
 * @public
 */
export function pendingAttemptOf(error: NormalizedChatError): ModelAttemptId | undefined {
  const abandonedCode = error.code === 'RUN_ABANDONED' ? error.details?.['code'] : undefined;
  return typeof abandonedCode === 'string' && cardOf(abandonedCode, error.category).category === 'modelPending'
    ? modelAttemptIdSchema.safeParse(error.details?.['attemptId']).data
    : undefined;
}

/** What resumes on its own, after a wait. @public */
export type AutoResumeKind = 'rateLimit' | 'providerUnavailable' | 'modelPending';

/**
 * One automatic resume the chat's session machine waits out: a countdown for a rate limit or a provider outage, or the
 * attempt route asked until the gateway settles a pending model attempt. JSON-safe, because it is an event payload.
 *
 * @public
 */
export type AutoResumePlan = AutoResumeTarget &
  Readonly<{ key: string }> &
  (
    | Readonly<{
        kind: 'rateLimit' | 'providerUnavailable';
        /** The wait, jitter included, chosen when the failure was first offered (N9). Milliseconds. */
        delayMilliseconds: number;
        /** When the countdown ends, in epoch milliseconds, for the card's label. */
        resumeAt: number;
      }>
    | Readonly<{
        kind: 'modelPending';
        attemptId: ModelAttemptId;
        /** What is left of the run's bound (`modelPendingResumeBy`). Milliseconds. */
        boundMilliseconds: number;
        /** The pause between two lookups. Milliseconds. */
        pollMilliseconds: number;
      }>
  );

/**
 * The identity of one automatic resume: one kind, one failed attempt.
 *
 * @param kind - What resumes.
 * @param target - The failed attempt.
 * @returns The key.
 * @public
 */
export const autoResumeKeyOf = (kind: AutoResumeKind, target: AutoResumeTarget): string =>
  `${kind}:${target.runId}:${String(target.attempt)}`;

/**
 * The automatic resume the chat's visible failure offers, routed exactly as the failure card routes it: a resumable
 * `RATE_LIMITED` until the run's retries are spent, a resumable `PROVIDER_UNAVAILABLE` once, and a resumable run
 * abandoned around `MODEL_ATTEMPT_PENDING` within the run's bound. Each is offered at most once per failed attempt by
 * the page-wide ledgers in `#utils/run-auto-resume`.
 *
 * @param state - The chat's projection, attachment and errors.
 * @param now - The current time, in epoch milliseconds.
 * @param random - A source in [0, 1) for the backoff's jitter, injected for deterministic tests.
 * @returns The plan, or `undefined` when nothing resumes on its own.
 * @public
 */
export function autoResumePlanOf(
  state: VisibleFailureSource,
  now: number,
  random: () => number = Math.random,
): AutoResumePlan | undefined {
  const error = selectVisibleChatErrorEntry(state)?.error;
  const target = selectAutoResumeTarget(state.projection);
  if (error === undefined || target === undefined || !selectVisibleFailureResumable(state)) {
    return undefined;
  }
  const { code } = error;
  if (code === autoResumableRateLimitCode) {
    const retry = nextRateLimitRetry(target.runId, target.attempt);
    if (retry === undefined) {
      return undefined;
    }
    const retryAfterSeconds = error.details?.['retryAfterSeconds'];
    const delayMilliseconds = rateLimitRetryDelayMilliseconds({
      retry,
      ...(typeof retryAfterSeconds === 'number' ? { retryAfterSeconds } : {}),
      random,
    });
    return {
      ...target,
      key: autoResumeKeyOf('rateLimit', target),
      kind: 'rateLimit',
      delayMilliseconds,
      resumeAt: now + delayMilliseconds,
    };
  }
  const { category, retry } = cardOf(code, error.category);
  if (category !== 'pausedTurn' || retry !== 'resume') {
    return undefined;
  }
  const attemptId = pendingAttemptOf(error);
  if (attemptId !== undefined) {
    return canAutoResumeModelPending(target.runId, target.attempt, now)
      ? {
          ...target,
          key: autoResumeKeyOf('modelPending', target),
          kind: 'modelPending',
          attemptId,
          boundMilliseconds: Math.max(modelPendingResumeBy(target.runId, now) - now, 0),
          pollMilliseconds: modelPendingPollMilliseconds,
        }
      : undefined;
  }
  if (
    code === autoResumableProviderUnavailableCode &&
    nextProviderUnavailableRetry(target.runId, target.attempt) !== undefined
  ) {
    return {
      ...target,
      key: autoResumeKeyOf('providerUnavailable', target),
      kind: 'providerUnavailable',
      delayMilliseconds: providerUnavailableRetryDelayMilliseconds,
      resumeAt: now + providerUnavailableRetryDelayMilliseconds,
    };
  }
  return undefined;
}

/**
 * Whether the chat's visible failure is still the one a resumed wait answered: the same kind on the same failed
 * attempt of a run still resumable, the ledger aside. The resume's card stays until this turns false (audit R5).
 *
 * @param plan - The wait this page resumed.
 * @param state - The chat's projection, attachment and errors.
 * @returns `true` while the failure has not left.
 * @public
 */
export function autoResumeStillAnswers(plan: AutoResumePlan, state: VisibleFailureSource): boolean {
  const target = selectAutoResumeTarget(state.projection);
  return (
    target !== undefined && autoResumeKeyOf(plan.kind, target) === plan.key && selectVisibleFailureResumable(state)
  );
}
