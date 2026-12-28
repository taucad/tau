/*
 * The browser pane's id kinds (TypeScript policy § 14). Tau Desktop's main process owns the pages, the downloads and the
 * native view; the page names each by the id main or it minted. None is stored: a pane's tabs end with the app. The
 * three share the bound the pane's commands have always had.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

const browserPaneIdFormat = opaqueIdFormat({ noun: 'browser pane id', maxLength: 100, alphabet: 'any' });

/** One tab of the desktop browser pane, minted by main. It is not a browser tab of Tau's own page (`TabId`). @public */
export type BrowserPaneTabId = Id<'BrowserPaneTabId'>;

/** Parses a {@link BrowserPaneTabId}: 1 to 100 characters. @public */
export const browserPaneTabIdSchema: IdSchema<BrowserPaneTabId> = idSchema(browserPaneIdFormat);

/** One mounted pane's hold on where main draws the page, minted by the page. @public */
export type BrowserPaneLeaseId = Id<'BrowserPaneLeaseId'>;

/** Parses a {@link BrowserPaneLeaseId}: 1 to 100 characters. @public */
export const browserPaneLeaseIdSchema: IdSchema<BrowserPaneLeaseId> = idSchema(browserPaneIdFormat);

/** One download the browser pane started, minted by main. @public */
export type BrowserDownloadId = Id<'BrowserDownloadId'>;

/** Parses a {@link BrowserDownloadId}: 1 to 100 characters. @public */
export const browserDownloadIdSchema: IdSchema<BrowserDownloadId> = idSchema(browserPaneIdFormat);
