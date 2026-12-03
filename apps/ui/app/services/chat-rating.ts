import { selectCaughtUp } from '#machines/chat-projection.logic.js';
import type { ChatProjection } from '#machines/chat-projection.logic.js';

/**
 * The ended run that answered a turn, which the account may rate (T12): the turn's last run that ended and whose
 * current attempt appended its end, in a log read to its end. A live, unread or legacy run that names no turn is not
 * ratable. Read it inside the chat selector, so the rating control is woken by the projection and appears as soon as
 * the log, read to its end, says the turn's run ended (D10, I11).
 *
 * @param projection - The chat's projection, if this page read any of its log.
 * @param turnId - The turn's user-message id.
 * @returns The run id, or `undefined`.
 * @public
 */
export const selectRatableRun = (projection: ChatProjection | undefined, turnId: string): string | undefined => {
  if (projection === undefined || !selectCaughtUp(projection)) {
    return undefined;
  }
  /* The turn's newest run, as a regenerated turn's earlier run stays in the ledger; an open one is not yet rated. */
  const [runId, run] = Object.entries(projection.ledger.runs).findLast(([, entry]) => entry.turnId === turnId) ?? [
    undefined,
    undefined,
  ];
  /* A native pause also ends its attempt, but the run resumes: only an ended lifecycle closes the reply. */
  const ended = run?.lifecycle === 'completed' || run?.lifecycle === 'failed' || run?.lifecycle === 'cancelled';
  return ended && (run.appendState === 'terminal' || run.appendState === 'settled') ? runId : undefined;
};
