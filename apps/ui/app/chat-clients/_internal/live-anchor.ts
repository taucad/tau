import type { SourceLiveEvent } from '@taucad/agent-host';
import type { LiveAnchorView } from '#machines/chat-projection.logic.js';

/**
 * What the attachment does with one live event (live presentation D6, `LiveResume`'s `Apply`): hand it to the
 * projection, hold it back, or hold it back and subscribe once more.
 *
 * @public
 */
export type LiveVerdict = 'pass' | 'withhold' | 'resubscribe';

/** A text or reasoning block's identity, as its live events carry it. */
type LiveBlock = Readonly<
  Pick<Extract<SourceLiveEvent, { type: 'text-delta' }>, 'runId' | 'messageId' | 'contentIndex'>
>;

/** The text or reasoning block a live event belongs to, or `undefined` for a tool or a run event. */
const blockOf = (event: SourceLiveEvent): LiveBlock | undefined =>
  (event.type.startsWith('text-') || event.type.startsWith('thinking-')) && 'contentIndex' in event ? event : undefined;

/** The live filter of one attachment ({@link createLiveAnchor}). @public */
export type LiveAnchor = Readonly<{
  verdict: (event: SourceLiveEvent, view: LiveAnchorView | undefined) => LiveVerdict;
  prune: (ended: (runId: SourceLiveEvent['runId']) => boolean) => void;
  clear: () => void;
  readonly size: number;
}>;

/**
 * The live filter of one attachment (D6). A block is anchored by its start or by a delta stating offset 0; which blocks
 * are is held on the projection's blocks (`selectLiveAnchor`), so the checkpoint fold reads it on every path, and the
 * attachment empties it on each new subscription (`unanchor-live`). This holds the rest: the verdict for each event and
 * the blocks that took their one resubscription, keyed by run, message, content index and generation (seen here
 * before the attachment strips the generation). A key goes at its block's live end, and with its run when an own read
 * shows the run ended.
 *
 * @returns The filter.
 * @public
 */
export const createLiveAnchor = (): LiveAnchor => {
  /** Resubscription keys, each with its run. */
  const spent = new Map<string, LiveBlock['runId']>();
  const keyOf = (event: SourceLiveEvent, block: LiveBlock): string =>
    JSON.stringify([block.runId, block.messageId, block.contentIndex, event.sourceGeneration]);
  return {
    /**
     * Decide one event. Every event that is not a text or reasoning delta passes, except the live start of a block in
     * the durable view, which does not anchor it; every delta stating an offset passes, and the projection places or
     * drops it; an offset-less delta passes only for an anchored block. The first one held back for a block asks for
     * a resubscription; later ones wait for the block's end.
     *
     * @param event - The live event, generation included.
     * @param view - How the projection holds its block now.
     * @returns The verdict.
     */
    verdict: (event: SourceLiveEvent, view: LiveAnchorView | undefined): LiveVerdict => {
      const block = blockOf(event);
      if (block === undefined) {
        return 'pass';
      }
      if (event.type === 'text-end' || event.type === 'thinking-end') {
        spent.delete(keyOf(event, block));
        return 'pass';
      }
      if (event.type === 'text-start' || event.type === 'thinking-start') {
        return view?.durableView === true ? 'withhold' : 'pass';
      }
      if (event.type !== 'text-delta' && event.type !== 'thinking-delta') {
        return 'pass';
      }
      if (event.offset !== undefined || view?.anchored === true) {
        return 'pass';
      }
      const key = keyOf(event, block);
      if (spent.has(key)) {
        return 'withhold';
      }
      spent.set(key, block.runId);
      return 'resubscribe';
    },
    /**
     * Drop the keys of runs an own read shows ended: a block whose live end never came (its writer closed) keeps none.
     *
     * @param ended - Whether the ledger shows the run ended.
     */
    prune: (ended: (runId: SourceLiveEvent['runId']) => boolean): void => {
      for (const [key, runId] of spent) {
        if (ended(runId)) {
          spent.delete(key);
        }
      }
    },
    /** Forget every key: a loss replaces the attachment, whose counts start again. */
    clear: (): void => {
      spent.clear();
    },
    /** How many blocks hold a resubscription key. */
    get size(): number {
      return spent.size;
    },
  };
};
