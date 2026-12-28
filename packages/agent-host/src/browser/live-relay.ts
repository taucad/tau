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
 * - An `lt` is taken only from the holder asked (its sender and epoch) under the id of the subscriber's latest ask.
 * - On its `lt` a subscriber un-anchors every text or reasoning block whose start it was sent and which the `lt`'s tail
 *   does not hold (programme control's ruling of 2026-12-02, C15): frames were discarded while it waited, so its next
 *   delta that states no offset would land past a gap. None of that block's offset-less deltas is relayed to it until
 *   the block's end, a delta stating offset 0, or a start. What the page shows of the block stays: it is an in-order
 *   prefix, and no wire change can tell the page otherwise (D16). A tool call whose input start it was sent, and whose
 *   input has not ended, has its input deltas withheld from then on, as the calls the `lt` lists do: its end carries
 *   the whole input. What the subscriber was sent from this worker's own tail, before the gate, counts as sent. A
 *   block or call is forgotten once its end is sent, or discarded while the subscriber waits: no delta of it follows,
 *   so no `lt` can leave a gap in it.
 *
 * Pure per chat: the binding hears the holder, posts the asks and routes the answers.
 */

import type { LiveRelayGate, LiveRelaySink } from '#launchers/chat-store.js';
import type { SourceLiveEvent } from '#waist/ports.js';
import type { AgentWorkerId } from '#wire/ids.js';

/** Who holds the chat, as this worker's leadership has it. @internal */
export type RelayHolder =
  | Readonly<{ kind: 'self' }>
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'other'; sender: AgentWorkerId; epoch: number; foreign: boolean }>;

/** A holder this worker can ask. @internal */
export type AskedHolder = Extract<RelayHolder, { kind: 'other' }>;

/** What one chat's relay needs from its binding. @internal */
export type LiveRelayOptions = Readonly<{
  /** Post an `ls` under `corr` to `holder`. */
  ask: (holder: AskedHolder, corr: string) => void;
  /** A correlation id no earlier ask used. */
  correlation: () => string;
}>;

/** An `lt` addressed to this worker. @internal */
export type LiveRelayAnswer = Readonly<{
  corr: string;
  sender: AgentWorkerId;
  epoch: number;
  events: readonly SourceLiveEvent[];
  withheldInputs: ReadonlySet<string>;
}>;

/** One chat's relay. @internal */
export type LiveRelay = Readonly<{
  /** A live subscriber of the chat joined, sent `sent` already: asked for, or registered at once. */
  attach: (sink: LiveRelaySink, sent?: readonly SourceLiveEvent[]) => LiveRelayGate;
  /** The holder this worker's leadership has now, after every change of its state. */
  heard: (holder: RelayHolder) => void;
  /** An `lt` addressed to this worker: its id, its sender and epoch, its tail and the calls it withholds. */
  answered: (answer: LiveRelayAnswer) => void;
  /** Subscribers attached. */
  readonly size: number;
  /** The blocks and calls kept across its subscribers, for what a later `lt` may leave a gap in. */
  readonly retained: number;
}>;

type Subscriber = {
  readonly sink: LiveRelaySink;
  /** The ask whose `lt` this subscriber waits for: its id and the holder asked. */
  awaiting: Readonly<{ corr: string; sender: AgentWorkerId; epoch: number }> | undefined;
  /** Blocks whose start this subscriber was sent. */
  readonly relayed: Set<string>;
  /** Calls whose input start this subscriber was sent and whose input has not ended. */
  readonly openCalls: Set<string>;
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

/* A tool call's input event: its call. */
const inputCallOf = (event: SourceLiveEvent): string | undefined =>
  event.type === 'tool-input-start' || event.type === 'tool-input-delta' || event.type === 'tool-input-end'
    ? event.toolCallId
    : undefined;

/* A block's end or a call's input end: nothing of it follows. */
const isEnd = (event: SourceLiveEvent): boolean =>
  event.type === 'text-end' || event.type === 'thinking-end' || event.type === 'tool-input-end';

/* What the subscriber was sent, for what a later `lt` may leave a gap in. */
const track = (subscriber: Subscriber, event: SourceLiveEvent): void => {
  if (isBlockEvent(event)) {
    if (isStart(event)) {
      subscriber.relayed.add(blockOf(event));
    } else if (!isDelta(event)) {
      /* An ended block has no delta to come: nothing a later `lt` leaves out of it can be a gap. */
      subscriber.relayed.delete(blockOf(event));
      subscriber.muted.delete(blockOf(event));
    }
    return;
  }
  const call = inputCallOf(event);
  if (call === undefined) {
    return;
  }
  if (event.type === 'tool-input-start') {
    subscriber.openCalls.add(call);
  } else if (event.type === 'tool-input-end') {
    subscriber.openCalls.delete(call);
  }
};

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
    subscriber.awaiting = { corr, sender: to.sender, epoch: to.epoch };
    options.ask(to, corr);
  };

  /* The page's rule for one event, as this subscriber is relayed it (`RelayFrame` with `UnanchorOnLt`). */
  const admit = (subscriber: Subscriber, event: SourceLiveEvent): boolean => {
    if (subscriber.awaiting !== undefined) {
      /* Discarded, but an end still closes what it ends: no delta of it follows, so no `lt` can leave a gap in it. */
      if (isEnd(event)) {
        track(subscriber, event);
      }
      return false;
    }
    if (isBlockEvent(event)) {
      const block = blockOf(event);
      if (subscriber.muted.has(block)) {
        if (isDelta(event) && event.offset === undefined) {
          return false;
        }
        if (!isDelta(event) || event.offset === 0) {
          subscriber.muted.delete(block);
        }
      }
    }
    track(subscriber, event);
    return true;
  };

  return {
    attach: (sink, sent = []) => {
      const subscriber: Subscriber = {
        sink,
        awaiting: undefined,
        relayed: new Set(),
        openCalls: new Set(),
        muted: new Set(),
      };
      for (const event of sent) {
        track(subscriber, event);
      }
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
    answered: ({ corr, sender, epoch, events, withheldInputs }) => {
      const subscriber = [...subscribers].find(
        ({ awaiting }) =>
          awaiting !== undefined && awaiting.corr === corr && awaiting.sender === sender && awaiting.epoch === epoch,
      );
      if (subscriber === undefined) {
        /* An answer to an ask a later one replaced, to a subscriber that left, or from a worker not asked. */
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
      }
      for (const event of events) {
        track(subscriber, event);
      }
      /* A call still open after the tail had input deltas discarded while the subscriber waited, or may have. */
      subscriber.sink.replay(events, new Set([...withheldInputs, ...subscriber.openCalls]));
    },
    get size() {
      return subscribers.size;
    },
    get retained() {
      return [...subscribers].reduce(
        (kept, { relayed, openCalls, muted }) => kept + relayed.size + openCalls.size + muted.size,
        0,
      );
    },
  };
};
