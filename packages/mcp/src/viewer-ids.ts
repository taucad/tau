/*
 * The id kinds of the Tau viewer's page protocol (TypeScript policy § 14; branded ids GI3). Both name something one
 * server process holds and a page hands back: a model it shows, and a capture it waits for. A stopped server's ids mean
 * nothing to the next one, so nothing stores them, and each format is only the bound the page's schemas already set.
 *
 * The page's bundle imports no zod, so `#viewer-protocol.js` imports these as types and only the server parses.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One model the viewer's server prepared for the page: the handle the page reads, poses and exports it by. It is not a
 * model an agent runs (`ModelRouteId`).
 *
 * @public
 */
export type ViewerModelId = Id<'ViewerModelId'>;

/**
 * A viewer model id: any characters, 1 to 64 of them.
 *
 * @public
 */
export const viewerModelIdSchema: IdSchema<ViewerModelId> = idSchema(
  opaqueIdFormat({ noun: 'viewer model id', maxLength: 64, alphabet: 'any' }),
);

/**
 * One capture of a page's view the server asked for; the page's answer names it.
 *
 * @public
 */
export type ViewerCaptureId = Id<'ViewerCaptureId'>;

/**
 * A viewer capture id: any characters, 1 to 64 of them.
 *
 * @public
 */
export const viewerCaptureIdSchema: IdSchema<ViewerCaptureId> = idSchema(
  opaqueIdFormat({ noun: 'viewer capture id', maxLength: 64, alphabet: 'any' }),
);
