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
  owe: (event: SourceLiveEvent) => void;
  resubscribed: () => void;
  forgive: (runId?: SourceLiveEvent['runId']) => void;
  prune: (ended: (runId: SourceLiveEvent['runId']) => boolean) => void;
  clear: () => void;
  readonly size: number;
}>;

/**
 * The live filter of one attachment (D6). A block is anchored by its start or by a delta stating offset 0; which blocks
 * are is held on the projection's blocks (`selectLiveAnchor`), so the checkpoint fold reads it on every path, and the
 * attachment empties it on each new subscription (`unanchor-live`). This holds the rest: the verdict for each event and
 * the blocks that took their one resubscription, keyed by run, message and content index. A key goes at its block's live end, and with its run when an own read
 * shows the run ended.
 *
 * @returns The filter.
 * @public
 */
export const createLiveAnchor = (): LiveAnchor => {
  /** Resubscription keys, each with its run. */
  const spent = new Map<string, LiveBlock['runId']>();
  /** Blocks whose events the attachment discarded and owes a resubscription; they spend it when it is made. */
  const owed = new Map<string, LiveBlock['runId']>();
  /*
   * A block's key leaves its generation out: D6 bounds the resubscriptions per block and attachment, and `LiveResume`'s
   * `resubs` resets only on `Lost`, so a writer or holder change mid-block takes none of its own.
   */
  const keyOf = (block: LiveBlock): string => JSON.stringify([block.runId, block.messageId, block.contentIndex]);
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
        spent.delete(keyOf(block));
        owed.delete(keyOf(block));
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
      const key = keyOf(block);
      if (spent.has(key)) {
        return 'withhold';
      }
      spent.set(key, block.runId);
      return 'resubscribe';
    },
    /**
     * Note a text or reasoning block whose events a bounded hold or staging discarded: the resubscription that discard
     * owes is the block's one.
     *
     * @param event - A discarded live event.
     */
    owe: (event: SourceLiveEvent): void => {
      const block = blockOf(event);
      if (block !== undefined && event.type !== 'text-end' && event.type !== 'thinking-end') {
        owed.set(keyOf(block), block.runId);
      }
    },
    /**
     * The attachment dropped a discard without its resubscription (the run was passed, or the source changed): the
     * blocks it owed, of one run or of every run, owe nothing, and a later resubscription spends none of them.
     *
     * @param runId - The run whose discard was dropped; every run when omitted.
     */
    forgive: (runId?: SourceLiveEvent['runId']): void => {
      for (const [key, owner] of owed) {
        if (runId === undefined || owner === runId) {
          owed.delete(key);
        }
      }
    },
    /** The attachment subscribed once more: every block it owed has taken its resubscription. */
    resubscribed: (): void => {
      for (const [key, runId] of owed) {
        spent.set(key, runId);
      }
      owed.clear();
    },
    /**
     * Drop the keys of runs an own read shows ended: a block whose live end never came (its writer closed) keeps none.
     *
     * @param ended - Whether the ledger shows the run ended.
     */
    prune: (ended: (runId: SourceLiveEvent['runId']) => boolean): void => {
      for (const keys of [spent, owed]) {
        for (const [key, runId] of keys) {
          if (ended(runId)) {
            keys.delete(key);
          }
        }
      }
    },
    /** Forget every key: a loss replaces the attachment, whose counts start again. */
    clear: (): void => {
      spent.clear();
      owed.clear();
    },
    /** How many blocks hold a resubscription key. */
    get size(): number {
      return spent.size;
    },
  };
};
