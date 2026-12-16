import type { ProjectLocator } from '@taucad/filesystem';
import type { Chat } from '@taucad/chat';
import type { FileSystemBackend, ProjectManifest } from '@taucad/types';
import type { EditorState } from '@taucad/ui-core/types/editor.types';
import { generatePrefixedId, idPrefix, idSchema, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { workingCopyKeysSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { ProjectLibraryState } from '#types/project-library.types.js';

/**
 * One project library operation (branded ids ID2, R6): a journaled create, duplicate or permanent delete, the import
 * staging a create commits, or one workspace selection. Minted by the library under its own prefix; it was minted under
 * the request prefix before, and a journal row that still holds such an id is refused by its replay, never migrated
 * (operator ruling OQ-B5): it lists and the person can discard it.
 *
 * @public
 */
export type OperationId = Id<'OperationId'>;

/**
 * An operation id: `op_` and 21 letters or digits.
 *
 * @public
 */
export const operationIdSchema: IdSchema<OperationId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.operation, noun: 'operation id' }),
);

/**
 * Mint an operation id.
 *
 * @returns A fresh `op_` id.
 * @public
 */
export const generateOperationId = (): OperationId => operationIdSchema.parse(generatePrefixedId(idPrefix.operation));

export type PendingProjectBackend = Exclude<FileSystemBackend, 'memory'>;

export type PendingProjectStorage =
  | {
      readonly backend: Exclude<PendingProjectBackend, 'webaccess' | 'node'>;
      readonly providerBasePath: string;
    }
  | {
      /**
       * Absolute host directory of the node root, absent for Home — the same
       * optional discriminator the durable `ProjectFileSystemConfig` node arm
       * carries.
       */
      readonly backend: 'node';
      readonly path?: string;
      readonly providerBasePath: string;
    }
  | {
      readonly backend: 'webaccess';
      /** Journal data, read back unparsed: a `WorkspaceId` only through `workspaceIdSchema`, which a replay applies. */
      readonly workspaceId: string;
      readonly providerBasePath: string;
    };

export type PendingCreateProjectOperation = PendingProjectStorage & {
  /** Journal data, read back unparsed: an `OperationId` only through `operationIdSchema`, which a replay applies. */
  readonly operationId: string;
  readonly kind: 'create';
  /** Journal data, read back unparsed: a kind only through `recoveryRouteKeys` or `projectIdSchema` (ID1). */
  readonly projectId: string;
  readonly manifest: ProjectManifest;
  readonly library: ProjectLibraryState;
  readonly files: Record<string, { readonly content: Uint8Array<ArrayBuffer>; readonly mode?: '100644' | '100755' }>;
  /**
   * An import staged on this operation's storage root (W7, charter D12): the
   * intent and source pin live in its staging directory, and the commit moves
   * its files in. The journal holds this locator, never the imported bytes.
   */
  readonly staging?: { readonly operationId: string };
  /**
   * The authored `tau.json` bytes to commit, kept only while they declare
   * `manifest` exactly: a linked repository's own (W7.3). Absent, the commit
   * writes the canonical encoding of `manifest`.
   */
  readonly manifestBytes?: Uint8Array<ArrayBuffer>;
  /** Absent when the project is created without one (W18 DEF-2, review R5). */
  readonly chat?: Chat;
  /**
   * The composer directory the chat's attachment references are copied from
   * on resume. Absent means the Home composer's, which is what every
   * operation persisted before this field existed referenced.
   */
  readonly attachmentSource?: string;
  readonly editorState: EditorState;
};

export type PendingDuplicateProjectOperation = PendingProjectStorage & {
  /** Journal data, read back unparsed: an `OperationId` only through `operationIdSchema`, which a replay applies. */
  readonly operationId: string;
  readonly kind: 'duplicate';
  /** Journal data, as `projectId`: the duplicated project, read back unparsed. */
  readonly sourceProjectId: string;
  /** Journal data, read back unparsed: a kind only through `recoveryRouteKeys` or `projectIdSchema` (ID1). */
  readonly projectId: string;
  readonly manifest: ProjectManifest;
  readonly library: ProjectLibraryState;
  /** Stable source snapshot captured before the durable operation is created. */
  readonly files: Record<string, { readonly content: Uint8Array<ArrayBuffer>; readonly mode?: '100644' | '100755' }>;
  readonly chats: readonly Chat[];
  readonly editorState?: EditorState;
};

export type PendingPermanentDeleteProjectOperation = {
  /** Journal data, read back unparsed: an `OperationId` only through `operationIdSchema`, which a replay applies. */
  readonly operationId: string;
  readonly kind: 'permanent-delete';
  /**
   * The project the deleted directory must hold: the authority verifies its identity against it. Journal data, read back
   * unparsed: a kind only through `permanentDeleteRouteKeys` or `recoveryRouteKeys` (ID1).
   */
  readonly projectId: string;
  /**
   * The route the delete addresses, beside the project id its directory is verified against (project identity
   * blueprint W2): the route the authority revokes, while it is mounted on the deleted directory, and the library row
   * a cancelled delete names. A row journaled before this field has none; its route is its project id's migrated key
   * (`permanentDeleteRouteKeys`).
   */
  readonly routeId?: WorkingCopyId;
  /** The one exact directory this deletes; any other directory that carries the id is untouched. */
  readonly storage: PendingProjectStorage;
  /**
   * Another directory still carried the id when this was journaled, so the project outlives the delete: it need not be
   * in the Trash, and a directory already gone when the delete runs is not a conflict while the id lives on elsewhere.
   */
  readonly copy?: true;
};

export type PendingProjectOperation =
  | PendingCreateProjectOperation
  | PendingDuplicateProjectOperation
  | PendingPermanentDeleteProjectOperation;

export type PendingProjectRecoveryReason =
  | 'workspace-unavailable'
  | 'identity-conflict'
  | 'filesystem-error'
  | 'local-state-error';

/**
 * A permanent delete the authority cancelled (fast-path FW3, the operator's ruling "cancel and say so"): the journal
 * waived the Trash for another copy, and under the lock of the removal no other copy held the id, or the one that would
 * could not be read. Nothing was removed and the journal row is complete; the project stays as it was, and the person is
 * told why and offered the Trash.
 */
export type SoleCopyCancellation = {
  readonly operationId: string;
  /** The route of the cancelled delete: the key of the library row it was asked from (project identity W2). */
  readonly routeId: WorkingCopyId;
  /** The project the cancelled delete was verifying, as its journal row's keys parse (`permanentDeleteRouteKeys`). */
  readonly projectId: ProjectId;
  /**
   * `absent`: no other copy holds the id now. `unknown`: one could not be read or counted (an unavailable folder, a
   * permission not granted after a restart), so the authority could not tell (review N1).
   */
  readonly reason: 'absent' | 'unknown';
  /** The locations of another copy that could not be read, when the authority could name one. */
  readonly unavailable: readonly ProjectLocator[];
};

type PendingProjectRecoveryBase = {
  readonly operationId: string;
  /**
   * The route the operation's row is keyed by (project identity W7): the copy a route access is held back for while
   * the row recovers. A migrated copy's route is its project id's key; a minted copy's (`wc_…`) is its own, never the
   * project id it holds. Absent on a row whose keys do not parse (a legacy or corrupt journal row): it holds no route
   * back, still lists, and its replay fails on its own.
   */
  readonly routeId?: WorkingCopyId;
  /** The project the operation's directory holds; absent on a row whose project id does not parse. */
  readonly projectId?: ProjectId;
  readonly kind: PendingProjectOperation['kind'];
  readonly storage: PendingProjectStorage;
};

/** Session projection of one durable pending operation. */
export type PendingProjectRecovery =
  | (PendingProjectRecoveryBase & { readonly status: 'recovering' })
  | (PendingProjectRecoveryBase & {
      readonly status: 'failed';
      readonly reason: PendingProjectRecoveryReason;
    });

/**
 * The two keys of a journaled permanent delete (project identity blueprint W2): the route it addresses and the project
 * its directory must hold. A row journaled before routes carried their own id names only the project, and its route is
 * that id's migrated key, the one every route has until the working-copies store mints its own (W7).
 *
 * @param operation - The journaled delete.
 * @returns Its route id and its project id, each as its kind.
 * @throws {z.ZodError} When the row's keys do not parse: a route id that is neither a minted key nor the row's own
 *   project id, or a project id that is not one.
 */
export const permanentDeleteRouteKeys = (
  operation: Pick<PendingPermanentDeleteProjectOperation, 'projectId' | 'routeId'>,
): Readonly<{ routeId: WorkingCopyId; projectId: ProjectId }> => {
  /* The journal is stored data: its route id is read with its project id, never trusted for its brand. */
  const { workingCopyId, projectId } = workingCopyKeysSchema.parse({
    // Assumes a pre-W2 row (no routeId) is its project's migrated copy: wrong only for a W7-minted copy deleted pre-W2.
    workingCopyId: operation.routeId ?? operation.projectId,
    projectId: operation.projectId,
  });
  return { routeId: workingCopyId, projectId };
};

/**
 * A journal row's keys as recovery lists them, without the throw of {@link permanentDeleteRouteKeys}: a row whose keys
 * do not parse (a legacy or corrupt row) holds no route, and names its project only when that id parses, so it still
 * lists and the person can discard it, while its replay fails on its own and the other pending operations recover.
 *
 * @param keys - The row's stored route key (a delete's own, or its project id before it named one; a create's or
 *   duplicate's library row key) and its stored project id.
 * @returns The route id when both keys parse, and the project id when it parses.
 */
export const recoveryRouteKeys = (
  keys: Readonly<{ routeId?: unknown; projectId?: unknown }>,
): Readonly<{ routeId?: WorkingCopyId; projectId?: ProjectId }> => {
  const parsed = workingCopyKeysSchema.safeParse({ workingCopyId: keys.routeId, projectId: keys.projectId });
  if (parsed.success) {
    return { routeId: parsed.data.workingCopyId, projectId: parsed.data.projectId };
  }
  /* The route did not parse: the project id alone, read as it would be on its migrated row. */
  const project = workingCopyKeysSchema.safeParse({ workingCopyId: keys.projectId, projectId: keys.projectId });
  return project.success ? { projectId: project.data.projectId } : {};
};
