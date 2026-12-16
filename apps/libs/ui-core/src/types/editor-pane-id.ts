/*
 * The editor pane id kind (branded ids ID5). An editor pane is one open file tab of the workbench: its id is the tab's
 * stable identity (`OpenFile.paneId`, `EditorState.activePaneId`, the Dockview panel id of a file tab), so a rename
 * moves the tab's path without unmounting it.
 *
 * The `pane_` prefix names one namespace, the Dockview panel ids of the workbench and viewer lanes, so this is the kind
 * of every Dockview panel id this build mints: file tabs, and the launcher, new-tab and browser panels beside them
 * (`browser:` and the minted id). A panel id can become a pane id when a launcher opens a file in place, so the two
 * never take a second prefix.
 *
 * This build mints `pane_` and 21 letters or digits, but the kind is opaque: an editor layout an earlier build stored
 * keeps the pane ids that build gave it, and tests and seeds have named panes freely. So every non-empty string up to
 * 8192 characters reads, and a stored tab whose id is not one gets a fresh id when the layout is read.
 */
import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** One open file tab of the workbench. */
export type EditorPaneId = Id<'EditorPaneId'>;

/** An editor pane id: any characters, 1 to 8192 of them. */
export const editorPaneIdSchema: IdSchema<EditorPaneId> = idSchema(
  opaqueIdFormat({ noun: 'editor pane id', maxLength: 8192, alphabet: 'any' }),
);

/**
 * Mint an editor pane id, the id of any Dockview panel this build mints.
 *
 * @returns A fresh `pane_` id.
 */
export const generateEditorPaneId = (): EditorPaneId => editorPaneIdSchema.parse(generatePrefixedId(idPrefix.pane));
