/*
 * The workspace id kind (TypeScript policy § 14; branded ids ID5). A workspace is one folder a person connected to Tau:
 * a File System Access directory handle the page keeps, or a folder the desktop picked. Its id keys the handle store's
 * rows, the `webaccess:<workspace id>` storage root key, a webaccess project route and `.tau/workspace.json`, so it is
 * declared here, in the shared core that `@taucad/types` (the marker's schema), `@taucad/filesystem` (routes and
 * scopes) and the page's libraries all depend on.
 *
 * Tau alone mints a workspace id and only Tau stores it, so the kind has the strict `wsp_` format. Every build has
 * minted it with `generatePrefixedId(idPrefix.workspace)`, and the marker has always held that shape.
 */
import { generatePrefixedId, idPrefix, idSchema, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One connected folder: its handle, its row and every webaccess route bound to it.
 *
 * @public
 */
export type WorkspaceId = Id<'WorkspaceId'>;

/**
 * A workspace id: `wsp_` and 21 letters or digits.
 *
 * @public
 */
export const workspaceIdSchema: IdSchema<WorkspaceId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.workspace, noun: 'workspace id' }),
);

/**
 * Mint a workspace id.
 *
 * @returns A fresh `wsp_` id.
 * @public
 */
export const generateWorkspaceId = (): WorkspaceId => workspaceIdSchema.parse(generatePrefixedId(idPrefix.workspace));
