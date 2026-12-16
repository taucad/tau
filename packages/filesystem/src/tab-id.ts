/*
 * The tab id kind (TypeScript policy § 14; branded ids ID5). A tab is one browser tab of the page. Its id names the
 * sender of every change notice the tab posts to its siblings (`ChangeNotice.tabId`), and a receiver keeps the last
 * notice it saw from each sender, so a gap is told from a successor.
 *
 * A tab mints its own id once per page load, and a sibling tab may still run an earlier build, which named itself by a
 * UUID. So the kind is opaque, the bound a UUID and a `tab_` id both fit, and this build mints `tab_` and 21 letters or
 * digits.
 *
 * Tab ids are stored: a Project Index snapshot's vector (`IndexVector.seqByTab`) is keyed by the tabs whose notices it
 * accounted for. Those keys stay unbranded text and are never parsed, so a snapshot an earlier build wrote, keyed by
 * UUIDs, still loads and compares as written (OQ-B6).
 */
import { generatePrefixedId, idPrefix, idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One browser tab of the page, as the change notices it posts name it.
 *
 * @public
 */
export type TabId = Id<'TabId'>;

/**
 * A tab id: 1 to 128 letters, digits and `. _ : -`. This build mints `tab_` ids; an earlier build's tab sends a UUID.
 *
 * @public
 */
export const tabIdSchema: IdSchema<TabId> = idSchema(opaqueIdFormat({ noun: 'tab id', maxLength: 128 }));

/**
 * Mint a tab id.
 *
 * @returns A fresh `tab_` id.
 * @public
 */
export const generateTabId = (): TabId => tabIdSchema.parse(generatePrefixedId(idPrefix.tab));
