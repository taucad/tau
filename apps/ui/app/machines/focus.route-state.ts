/**
 * The project route's state, derived from focus, the registry and the route the router committed (app state
 * orchestration charter D7, D24, D25; I20; plan § 4 A5a; `ProjectFocus.tla`'s `TargetView`).
 *
 * The selector reads the committed route as well as focus, because focus hears a navigation one step after the
 * router commits it. It compares the two by project, never by request id or chat: a committed route for the project
 * focus is on is not a new open, so a chat switch keeps the editor (`SameProjectKeepsEditor`), and a route for another
 * project derives `resolving` until focus has settled on it (`EditorOnlyForCommittedProject`). That includes the
 * server render and the first client render, where focus has heard no request.
 *
 * It is a module-level helper (MC-R20, MC-R25): React reads it through `useSyncExternalStore` over focus and the
 * registry once A5b wires it.
 */
import type { ChatId } from '@taucad/project-core/chat-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import type { ActorRefFrom, SnapshotFrom } from 'xstate';
import type { FocusMachine, FocusSlugs } from '#machines/focus.machine.js';
import type { SessionsMachineContext } from '#machines/sessions.machine.js';
import type { ProjectRouteState } from '#types/project-route-state.types.js';

/** The route the router committed: its slugs, the project the library's slug selector resolves them to, its chat. @public */
export type CommittedProjectRoute = Readonly<{
  slugs: FocusSlugs;
  /** Undefined while the slugs name no project (yet). */
  routeKey: WorkingCopyId | undefined;
  chatId: ChatId | undefined;
}>;

/** Focus's snapshot as a ref hands it out: the runtime's child and a started focus both fit. @public */
export type FocusSnapshot = SnapshotFrom<ActorRefFrom<FocusMachine>>;

/** What the selector reads of the registry. @public */
export type FocusRegistryView = Pick<SessionsMachineContext, 'status' | 'closed'>;

/** What the person sees after a failed leave flush (today's `project-route.tsx` text). @public */
export const leaveFlushErrorMessage = 'Tau could not save the current project view. Try again before leaving.';

/** What the person sees after a failed access check (today's text). @public */
export const accessErrorMessage = 'Tau could not check this project. Try again.';

/** What the person sees after a session that could not start. @public */
export const startErrorMessage = 'Tau could not open this project. Try again.';

const resolving: ProjectRouteState = { kind: 'resolving' };

/**
 * The committed route names what focus's request names: the same project, or, while the committed slugs have no
 * project (a renamed directory's retained route, or a slug not resolved yet), the same slugs.
 */
const matches = (focus: FocusSnapshot, committed: CommittedProjectRoute): boolean => {
  const { request } = focus.context;
  if (request === undefined || request.home) {
    return false;
  }
  if (committed.routeKey !== undefined) {
    return committed.routeKey === request.routeKey;
  }
  return (
    request.slugs?.workspaceSlug === committed.slugs.workspaceSlug &&
    request.slugs.projectSlug === committed.slugs.projectSlug
  );
};

/**
 * What `/w/:workspace/:project` shows.
 *
 * @param focus - Focus's snapshot.
 * @param registry - The registry's context: each live session's status and why each closed project closed.
 * @param committed - The route the router committed, or undefined away from a project route.
 * @returns The route state; undefined only away from a project route.
 * @public
 */
// oxlint-disable-next-line complexity -- One flat decision table over the model's `TargetView`.
export const selectProjectRouteState = (
  focus: FocusSnapshot,
  registry: FocusRegistryView,
  committed: CommittedProjectRoute | undefined,
): ProjectRouteState | undefined => {
  if (committed === undefined) {
    return undefined;
  }
  // A route focus has not heard, or has not taken, is still resolving (D7). Compared by project, never by id or chat.
  if (!matches(focus, committed)) {
    return resolving;
  }
  const { answer } = focus.context;
  if (focus.hasTag('flush-failed')) {
    return { kind: 'flush-error', error: new Error(leaveFlushErrorMessage) };
  }
  const routeKey = answer?.routeKey;
  if (focus.hasTag('held') && answer !== undefined) {
    const held = answer.answer;
    if (held.status === 'missing') {
      return { kind: 'missing', slugs: committed.slugs };
    }
    if (routeKey === undefined) {
      return resolving;
    }
    switch (held.status) {
      case 'trashed': {
        return { kind: 'trashed', routeKey, project: held.project };
      }
      case 'conflict':
      case 'unavailable':
      case 'recovering': {
        return { kind: held.status, routeKey };
      }
      case 'recovery-failed': {
        return { kind: 'recovery-failed', routeKey, reason: held.recovery.reason };
      }
      case 'error': {
        return { kind: 'access-error', routeKey, error: new Error(accessErrorMessage) };
      }
      case 'start-failed': {
        return { kind: 'access-error', routeKey, error: new Error(startErrorMessage) };
      }
      case 'ready': {
        return resolving;
      }
    }
  }
  if (answer?.answer.status !== 'ready' || routeKey === undefined) {
    return resolving;
  }
  const { project } = answer.answer;
  const focused = focus.hasTag('focused');
  // The project's entry needs a kernel this host does not have: the notice shows over the opening session (A0.2).
  if (focus.hasTag('on-project') && answer.kernel !== undefined && !answer.kernel.available) {
    return { kind: 'native-kernel', routeKey, project, kernelName: answer.kernel.kernelName };
  }
  if (!focused) {
    return resolving;
  }
  // `editor` only for a session that is live; a session gone or closing shows the reopen offer.
  const sessionState = registry.status[routeKey]?.state;
  if (sessionState === 'live') {
    return { kind: 'editor', routeKey, project };
  }
  // A session that failed was not closed by anyone (its open failed offline, say, when its code did not arrive), so the
  // notice can say why rather than "closed".
  return sessionState === 'failed'
    ? { kind: 'session-failed', routeKey, project }
    : { kind: 'closed', routeKey, project, reason: registry.closed[routeKey]?.reason };
};

/**
 * Whether two route states say the same (U2), so the gate publishes one value while focus moves under an unchanged
 * state: the same kind and fields, the project by identity, slugs by value and an error by its message (each
 * derivation makes a new one).
 *
 * @param left - The state published.
 * @param right - The state derived now.
 * @returns `true` when they say the same.
 * @public
 */
export const sameProjectRouteState = (
  left: ProjectRouteState | undefined,
  right: ProjectRouteState | undefined,
): boolean => {
  if (left === right) {
    return true;
  }
  if (left === undefined || right === undefined) {
    return false;
  }
  const rightFields = new Map<string, unknown>(Object.entries(right));
  const leftFields = Object.entries(left);
  return (
    leftFields.length === rightFields.size &&
    leftFields.every(([key, value]) => {
      const other = rightFields.get(key);
      if (value instanceof Error && other instanceof Error) {
        return value.message === other.message;
      }
      if (key === 'slugs' && left.kind === 'missing' && right.kind === 'missing') {
        return (
          left.slugs?.workspaceSlug === right.slugs?.workspaceSlug &&
          left.slugs?.projectSlug === right.slugs?.projectSlug
        );
      }
      return value === other;
    })
  );
};

type FocusTarget = ReturnType<typeof selectFocusTarget>;
/* Every field of a reading, so a field added to it cannot be left out of the comparison. */
const focusTargetFields = { target: true, retained: true, moving: true } as const satisfies Record<
  keyof FocusTarget,
  true
>;
const focusTargetKeys = Object.keys(focusTargetFields) as ReadonlyArray<keyof FocusTarget>;

/** Whether two readings of {@link selectFocusTarget} are the same. @public */
export const sameFocusTarget = (left: FocusTarget, right: FocusTarget): boolean =>
  focusTargetKeys.every((key) => left[key] === right[key]);

/**
 * The project whose session is the focused one, whether it is kept behind the route's state, and whether the route is
 * on its way somewhere else.
 *
 * Focus opening or on a project makes that project's session the focused one. While focus resolves, leaves, is blocked
 * by a failed leave flush or holds another project's answer, the project it was on stays focused, inert, until the move settles
 * (today's `resolved`/`pending`); a project the route has not settled on never supplies providers to the one being
 * opened. Only a move in progress shows the overlay: a held answer is the notice the person reads. The session's
 * `presence` and `revisions` children read the same project as the focused one (A7b).
 *
 * @param focus - Focus's snapshot.
 * @returns The focused project, whether it is retained, and whether a move is in progress.
 * @public
 */
export const selectFocusTarget = (
  focus: FocusSnapshot,
): Readonly<{ target: WorkingCopyId | undefined; retained: boolean; moving: boolean }> => {
  const { answer, on, request } = focus.context;
  if (focus.hasTag('on-project')) {
    return { target: answer?.routeKey, retained: false, moving: false };
  }
  const away = on !== undefined && (request?.home === true || request?.routeKey !== on);
  if (focus.matches('resolving') || focus.matches('leaving') || focus.matches('flushFailed')) {
    return { target: away ? on : undefined, retained: away, moving: away };
  }
  if (focus.matches('held') && away) {
    return { target: on, retained: true, moving: false };
  }
  return { target: undefined, retained: false, moving: false };
};
