/**
 * What the project route is showing, as one value (blueprint W1).
 *
 * The type sits below the route layer so `machines/focus.route-state.ts` can derive it without importing a route
 * (workspace-project-policy rule 6). Adding a state is a member here, a case in the selector, and a row in
 * `project-route-notices.tsx`.
 */
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import type { Project } from '@taucad/types';
import type { PendingProjectRecoveryReason } from '@taucad/project-library/types/pending-project-operation.types';
import type { ProjectSessionCloseReason } from '#machines/project-session.machine.js';

/** The slugs a project URL was addressed by, for a route that resolved to nothing. @public */
export type ProjectRouteSlugs = Readonly<{
  workspaceSlug: string;
  projectSlug: string;
}>;

/**
 * Every state `/w/:workspace/:project` can be in.
 *
 * `editor` is the only one that mounts a project's resources; every other member is a notice. @public
 */
export type ProjectRouteState =
  | Readonly<{ kind: 'resolving' }>
  | Readonly<{ kind: 'editor'; routeKey: WorkingCopyId; project: Project }>
  | Readonly<{
      kind: 'closed';
      routeKey: WorkingCopyId;
      project: Project;
      reason: ProjectSessionCloseReason | undefined;
    }>
  /** The project's session failed (its open, offline or without its code, or a close step): nobody closed it. */
  | Readonly<{ kind: 'session-failed'; routeKey: WorkingCopyId; project: Project }>
  | Readonly<{ kind: 'trashed'; routeKey: WorkingCopyId; project: Project }>
  | Readonly<{ kind: 'missing'; slugs: ProjectRouteSlugs | undefined }>
  | Readonly<{ kind: 'conflict'; routeKey: WorkingCopyId }>
  | Readonly<{ kind: 'unavailable'; routeKey: WorkingCopyId }>
  | Readonly<{ kind: 'recovering'; routeKey: WorkingCopyId }>
  | Readonly<{ kind: 'recovery-failed'; routeKey: WorkingCopyId; reason: PendingProjectRecoveryReason }>
  | Readonly<{ kind: 'native-kernel'; routeKey: WorkingCopyId; project: Project; kernelName: string }>
  | Readonly<{ kind: 'access-error'; routeKey: WorkingCopyId; error: Error }>
  | Readonly<{ kind: 'flush-error'; error: Error }>;
