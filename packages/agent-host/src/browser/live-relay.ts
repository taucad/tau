/**
 * The relaying worker's tail sync (chat reconnect charter D7; `apps/ui/specs/live-overlay/LiveResume.tla`: `Answer`,
 * `RelayFrame`, `Heartbeat`, `HolderChanges`, `HolderLeaves`, `BecomeHolder`). A worker that does not hold a chat keeps
 * no tail of it: it republishes the holder's `live` frames. A subscriber that joins mid-step would get only what is
 * published after it joined, so the worker asks the holder it hears for its tail (`ls`, with a correlation id) and
 * withholds the holder's frames from that subscriber until the answer (`lt`) with that id; the holder posts the frames
 * it had buffered for other tabs first, so the tail is behind all of them. The `lt`'s tail goes on the subscriber's
 * stream, and the calls it lists keep their input deltas withheld, as the holder's own fan-out does.
 *
 * - A holder of this build heard when the subscriber joins, or one that appears or changes later, is asked for each
 *   subscriber under a new id; the stream stays open. An `lt` with another id is discarded.
 * - No holder heard: the subscriber is registered at once. A waiting subscriber is registered at once when this worker
 *   starts to hold the chat (its own run is then published here from its start), when the holder releases and no other
 *   is heard, or when the holder heard is of another build, whose frames this worker does not read (I32). No timer
 *   stands in for an answer: a holder that goes silent is waited for until another is heard or this worker holds.
 * - On its `lt` a subscriber un-anchors every text or reasoning block whose start it was sent and which the `lt`'s tail
 *   does not hold (programme control's ruling of 2026-12-02, C15): frames were discarded while it waited, so its next
 *   delta that states no offset would land past a gap. None of that block's offset-less deltas is relayed to it until
 *   the block's end, a delta stating offset 0, or a start. What the page shows of the block stays: it is an in-order
 *   prefix, and no wire change can tell the page otherwise (D16).
 *
 * Pure per chat: the binding hears the holder, posts the asks and routes the answers.
 */

import type { LiveRelayGate, LiveRelaySink } from '#launchers/chat-store.js';
import type { SourceLiveEvent } from '#waist/ports.js';

/** Who holds the chat, as this worker's leadership has it. @internal */
export type RelayHolder =
  | Readonly<{ kind: 'self' }>
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'other'; sender: string; epoch: number; foreign: boolean }>;

/** A holder this worker can ask. @internal */
export type AskedHolder = Extract<RelayHolder, { kind: 'other' }>;

/** What one chat's relay needs from its binding. @internal */
export type LiveRelayOptions = Readonly<{
  /** Post an `ls` under `corr` to `holder`. */
  ask: (holder: AskedHolder, corr: string) => void;
  /** A correlation id no earlier ask used. */
  correlation: () => string;
}>;

/** One chat's relay. @internal */
export type LiveRelay = Readonly<{
  /** A live subscriber of the chat joined: asked for, or registered at once. */
  attach: (sink: LiveRelaySink) => LiveRelayGate;
  /** The holder this worker's leadership has now, after every change of its state. */
  heard: (holder: RelayHolder) => void;
  /** An `lt` addressed to this worker. */
  answered: (corr: string, events: readonly SourceLiveEvent[], withheldInputs: ReadonlySet<string>) => void;
  /** Subscribers attached. */
  readonly size: number;
}>;

type Subscriber = {
  readonly sink: LiveRelaySink;
  /** The correlation id of the `lt` this subscriber waits for. */
  awaiting: string | undefined;
  /** Blocks whose start this subscriber was sent. */
  readonly relayed: Set<string>;
  /** Blocks an `lt` un-anchored: their offset-less deltas are not sent. */
  readonly muted: Set<string>;
};

type BlockEvent = Extract<
  SourceLiveEvent,
  { type: 'text-start' | 'text-delta' | 'text-end' | 'thinking-start' | 'thinking-delta' | 'thinking-end' }
>;

const blockTypes: ReadonlySet<string> = new Set([
  'text-start',
  'text-delta',
  'text-end',
  'thinking-start',
  'thinking-delta',
  'thinking-end',
]);

const isBlockEvent = (event: SourceLiveEvent): event is BlockEvent => blockTypes.has(event.type);

const blockOf = (event: BlockEvent): string => `${event.messageId}:${String(event.contentIndex)}`;

const isStart = (event: BlockEvent): boolean => event.type === 'text-start' || event.type === 'thinking-start';

const isDelta = (event: BlockEvent): event is Extract<BlockEvent, { type: 'text-delta' | 'thinking-delta' }> =>
  event.type === 'text-delta' || event.type === 'thinking-delta';

const sameHolder = (left: RelayHolder, right: RelayHolder): boolean =>
  left.kind === 'other' && right.kind === 'other'
    ? left.sender === right.sender && left.epoch === right.epoch && left.foreign === right.foreign
    : left.kind === right.kind;

/**
 * Create one chat's relay.
 *
 * @param options - How it asks the holder.
 * @returns The relay.
 * @internal
 */
export const createLiveRelay = (options: LiveRelayOptions): LiveRelay => {
  const subscribers = new Set<Subscriber>();
  let holder: RelayHolder = { kind: 'none' };

  const askable = (): AskedHolder | undefined => (holder.kind === 'other' && !holder.foreign ? holder : undefined);

  const ask = (subscriber: Subscriber, to: AskedHolder): void => {
    const corr = options.correlation();
    subscriber.awaiting = corr;
    options.ask(to, corr);
  };

  /* The page's rule for one event, as this subscriber is relayed it (`RelayFrame` with `UnanchorOnLt`). */
  const admit = (subscriber: Subscriber, event: SourceLiveEvent): boolean => {
    if (subscriber.awaiting !== undefined) {
      return false;
    }
    if (!isBlockEvent(event)) {
      return true;
    }
    const block = blockOf(event);
    if (subscriber.muted.has(block)) {
      if (isDelta(event) && event.offset === undefined) {
        return false;
      }
      if (!isDelta(event) || event.offset === 0) {
        subscriber.muted.delete(block);
      }
    }
    if (isStart(event)) {
      subscriber.relayed.add(block);
    }
    return true;
  };

  return {
    attach: (sink) => {
      const subscriber: Subscriber = { sink, awaiting: undefined, relayed: new Set(), muted: new Set() };
      subscribers.add(subscriber);
      const to = askable();
      if (to !== undefined) {
        ask(subscriber, to);
      }
      return {
        admit: (event) => admit(subscriber, event),
        close: () => {
          subscribers.delete(subscriber);
        },
      };
    },
    heard: (next) => {
      if (sameHolder(holder, next)) {
        return;
      }
      holder = next;
      const to = askable();
      for (const subscriber of subscribers) {
        if (to === undefined) {
          /* No answer can come: this worker holds, no holder is heard, or the holder's frames are not read here. */
          subscriber.awaiting = undefined;
        } else {
          ask(subscriber, to);
        }
      }
    },
    answered: (corr, events, withheldInputs) => {
      const subscriber = [...subscribers].find((candidate) => candidate.awaiting === corr);
      if (subscriber === undefined) {
        /* An answer to an ask a later one replaced, or to another subscriber that left. */
        return;
      }
      subscriber.awaiting = undefined;
      const held = new Set(
        events
          .filter((event) => isBlockEvent(event))
          .filter((event) => isStart(event))
          .map((event) => blockOf(event)),
      );
      for (const block of [...subscriber.relayed, ...subscriber.muted]) {
        if (!held.has(block)) {
          subscriber.muted.add(block);
        }
      }
      for (const block of held) {
        subscriber.muted.delete(block);
        subscriber.relayed.add(block);
      }
      subscriber.sink.replay(events, withheldInputs);
    },
    get size() {
      return subscribers.size;
    },
  };
};
