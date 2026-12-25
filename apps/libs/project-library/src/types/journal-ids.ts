/*
 * The ids a journaled project operation holds. The journal is device state an earlier build may have written: its rows
 * can name an operation by a request id, or a project or workspace by text this build's kinds refuse. Such a row still
 * lists, so the person can discard it, and only its own replay fails.
 *
 * The journal's rows are read back unparsed: any text that is not empty is one of these kinds, so a parse on the read
 * would refuse nothing, and the types say only that the id is not yet known to be its current kind. Whoever acts on one
 * parses that kind first (`operationIdSchema`, `projectIdSchema`, `workspaceIdSchema`). The schemas here are for a value
 * that is still a plain string.
 */
import { z } from 'zod';
import { legacyStoredIdSchema } from '@taucad/agent-host/wire';
import type { Stored } from '@taucad/agent-host/wire';
import { operationIdSchema } from '@taucad/project-core/operation-id';
import type { OperationId } from '@taucad/project-core/operation-id';
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { workspaceIdSchema } from '@taucad/project-core/workspace-id';
import type { WorkspaceId } from '@taucad/project-core/workspace-id';

/** The operation a journal row is keyed by, or an import staging it names. @public */
export type JournaledOperationId = Stored<OperationId>;

/** Reads a {@link JournaledOperationId}: any text that is not empty. @public */
export const journaledOperationIdSchema: z.ZodType<JournaledOperationId, string> = z.union([
  operationIdSchema,
  legacyStoredIdSchema,
]);

/** The project a journal row creates, copies or deletes. @public */
export type JournaledProjectId = Stored<ProjectId>;

/** Reads a {@link JournaledProjectId}: any text that is not empty. @public */
export const journaledProjectIdSchema: z.ZodType<JournaledProjectId, string> = z.union([
  projectIdSchema,
  legacyStoredIdSchema,
]);

/** The workspace row whose folder a journal row's project lives in. @public */
export type JournaledWorkspaceId = Stored<WorkspaceId>;

/** Reads a {@link JournaledWorkspaceId}: any text that is not empty. @public */
export const journaledWorkspaceIdSchema: z.ZodType<JournaledWorkspaceId, string> = z.union([
  workspaceIdSchema,
  legacyStoredIdSchema,
]);
