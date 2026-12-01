/**
 * Route keys for a test's project route (project identity blueprint, W2): a project id parsed into its kind, and the
 * route id every route carries until the working-copies store mints its own, the project id's migrated key.
 *
 * @module
 */
import { migratedWorkingCopyId, projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectRouteKeys } from '#mount-table.js';

/**
 * The keys of a route that serves `projectId` at `/projects/<projectId>`, as every route today does.
 *
 * @param projectId - A well-formed project id.
 * @returns Its route keys.
 * @throws {z.ZodError} When `projectId` is not a project id.
 * @public
 */
export const migratedRouteKeys = (projectId: string): ProjectRouteKeys => {
  const parsed = projectIdSchema.parse(projectId);
  return { routeId: migratedWorkingCopyId(parsed), projectId: parsed };
};
