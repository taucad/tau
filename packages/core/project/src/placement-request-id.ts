/*
 * The placement request id kind (TypeScript policy § 14; branded ids ID2, GI2). The agent host mints one for every
 * request it sends a project's placement session, and the session echoes it on the answer, across a worker channel in
 * the page. Declared here because the agent host names it and the revisions engine, which serves the session, cannot
 * depend on the agent host. `@taucad/agent-host/wire` re-exports it.
 */
import { generatePrefixedId, idPrefix, idSchema, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/**
 * One request an agent host sends a project's placement session (`TurnPlacementPort`): the id every answer echoes. The
 * host mints a fresh one for every request; nothing stores it, and a placement session never reads its parts.
 *
 * @public
 */
export type PlacementRequestId = Id<'PlacementRequestId'>;

/**
 * A placement request id: `plr_` and 21 letters or digits.
 *
 * @public
 */
export const placementRequestIdSchema: IdSchema<PlacementRequestId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.placementRequest, noun: 'placement request id' }),
);

/**
 * Mint a placement request id.
 *
 * @returns A fresh `plr_` id.
 * @public
 */
export const generatePlacementRequestId = (): PlacementRequestId =>
  placementRequestIdSchema.parse(generatePrefixedId(idPrefix.placementRequest));
