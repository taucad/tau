/**
 * The one settlement shape (D11, W8 TS-S9): the write gate for the three `turn.*` rows the host appends, and the
 * placement of record attempt 1's `running` row carries. Readers stay tolerant (D16): the log's own reader accepts a
 * legacy row without `attempt`, and gives it the attempt its position implies. Zod only.
 */

import { z } from 'zod';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import { turnIdSchema } from '@taucad/project-core/chat-history-id';
import {
  storedCheckoutIdSchema,
  storedProjectIdSchema,
  storedRevisionIdSchema,
  storedRunIdSchema,
  storedTreeIdSchema,
} from '#wire/stored-ids.js';

const nonEmpty = z.string().min(1);
/* A lease an earlier build left settles under the ids it holds, so a row takes them as they were written. */
/** The attempt a row settles: required on write (D10). */
const attemptKey = {
  turnId: turnIdSchema,
  runId: storedRunIdSchema,
  chatId: chatIdSchema,
  attempt: z.number().int().positive(),
};

/**
 * Where an attempt was placed, as the placement answers it: `mode` follows the checkout's kind, never the client
 * (HD-9). Carried by attempt 1's `run.lifecycle{running}` row, never by `admitted`.
 *
 * @public
 */
export const turnPlacementSchema = z.strictObject({
  checkoutId: storedCheckoutIdSchema,
  branch: nonEmpty.optional(),
  baseRevisionId: storedRevisionIdSchema.optional(),
  mode: z.enum(['direct', 'candidate']),
});

/** A placement of record. @public */
export type TurnPlacementRecord = z.infer<typeof turnPlacementSchema>;

/**
 * One settlement row's body, as M1 appends it from the port's `settled` fact (TS-R18). A minted outcome's record is
 * the revision's provenance; this row points at it (D10). `turn.failed` is written only for an attempt that never
 * executed, and names the base its placement minted, if any.
 *
 * @public
 */
export const turnSettlementSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('turn.finalized'),
    ...attemptKey,
    projectId: storedProjectIdSchema,
    checkoutId: storedCheckoutIdSchema.optional(),
    revisionId: storedRevisionIdSchema.optional(),
    branch: nonEmpty.optional(),
    changedPaths: z.array(z.string()).readonly(),
    treeId: storedTreeIdSchema.optional(),
    trigger: z.literal('turn'),
    runIds: z.array(storedRunIdSchema).readonly(),
  }),
  z.strictObject({ type: z.literal('turn.conflicted'), ...attemptKey, checkoutId: storedCheckoutIdSchema.optional() }),
  z.strictObject({
    type: z.literal('turn.failed'),
    ...attemptKey,
    checkoutId: storedCheckoutIdSchema.optional(),
    revisionId: storedRevisionIdSchema.optional(),
    reason: z.string(),
    code: nonEmpty,
  }),
]);

/** One settlement row's body. @public */
export type TurnSettlementBody = z.infer<typeof turnSettlementSchema>;
