/**
 * The host's live tail (chat reconnect charter D5; `apps/ui/specs/live-overlay/LiveResume.tla`, invariant I7): the
 * live blocks of the runs this process writes that the page's fold has not closed yet, so a subscriber that joins
 * mid-block is sent the block so far before anything newer, while the whole tail fits `liveTailSubscriberBytes`; past
 * it the subscriber is sent no tail and reads its blocks as before the tail existed.
 *
 * The tail is fed only on the writer's path and keyed by the writer's source generation. An entry is created only by
 * its block's start in a live generation; a delta for a block with no entry is not kept. A closed or fenced
 * generation keeps nothing until the next one begins. Retirement follows the page's fold: a block leaves on the
 * appended row that finalises it (a `message.appended` or `message.envelope-replaced` whose stream state is not a
 * checkpoint), a tool call on the appended, non-checkpoint row that carries its call id, a tool's progress on its
 * result row, and every entry of a run on the run's terminal lifecycle row. A checkpoint row and a pause retire
 * nothing. Past a cap the largest message's tail is dropped, and it stays dropped for the rest of its run.
 *
 * Pure: no clock, timer or I/O. The launcher calls it from its writer path and its log wrapper.
 */

import type { EventLogAppendOutcome } from '#log/event-log-appender.js';
import type { AgentLogEvent, JsonValue, ProviderMessage } from '#log/event-types.js';
import type { SourceLiveEvent } from '#waist/ports.js';

/**
 * A chat's tail past this many bytes drops its largest message (D5). Measured for W2: the largest message tail of the
 * recorded chat fixtures is 1.8 KB and a whole fixture chat 17 KB. Computed, since no fixture holds one: a reasoning
 * turn at the catalog's largest output budget (200,000 tokens, about 800,000 characters) is about 1.6 MB, so 4 MiB
 * holds the longest turn with room.
 *
 * @internal
 */
export const liveTailChatBytes = 4 * 1024 * 1024;

/**
 * The process's tails past this many bytes drop the largest message of any chat, whichever launcher holds it: the
 * launcher's replay limit. Every launcher in one JavaScript realm (a Node process, a browser worker with a launcher per
 * project) shares {@link processLiveTailPool}, so the cap bounds them together.
 *
 * @internal
 */
export const liveTailProcessBytes = 32 * 1024 * 1024;

/**
 * A subscriber is sent its chat's tail only while the whole tail fits this many bytes, measured as the page's early
 * live staging (U17) measures what it holds: each event's UTF-8 JSON as it goes on the wire. That staging reports a loss
 * past 65,536 bytes; three quarters of it leaves 16 KiB for the live events it stages after the tail before the read
 * admits the run. A larger tail is not sent at all, as before the tail existed, so the subscriber sees no gap and no
 * loss (W4's resubscription on the fold, or a marked tail, can lift this).
 *
 * @internal
 */
export const liveTailSubscriberBytes = 49_152;

/**
 * The caps a tail keeps to, in bytes (UTF-16 code units, two bytes each), and the pool the process cap bounds (a fresh
 * one by default). @internal
 */
export type LiveTailLimits = Readonly<{ chatBytes?: number; processBytes?: number; pool?: LiveTailPool }>;

type TextStart = Extract<SourceLiveEvent, { type: 'text-start' | 'thinking-start' }>;
type TextEnd = Extract<SourceLiveEvent, { type: 'text-end' | 'thinking-end' }>;
type CallStart = Extract<SourceLiveEvent, { type: 'tool-input-start' }>;
type CallEnd = Extract<SourceLiveEvent, { type: 'tool-input-end' }>;
type Progress = Extract<SourceLiveEvent, { type: 'tool-output-update' }>;

type BlockEntry = {
  readonly kind: 'block';
  readonly start: TextStart;
  content: string;
  /** The latest phase (text) or reasoning summary (thinking) a delta or the end stated. */
  meta: string | undefined;
  end: TextEnd | undefined;
  bytes: number;
};

type CallEntry = { readonly kind: 'call'; readonly start: CallStart; end: CallEnd | undefined; bytes: number };

type ProgressEntry = { readonly kind: 'progress'; latest: Progress; bytes: number };

type Entry = BlockEntry | CallEntry | ProgressEntry;

/** The tails the process cap bounds together, and the bytes they hold. @internal */
export type LiveTailPool = {
  total: number;
  readonly tails: Set<ChatTail>;
};

/**
 * A pool for tails that share one process cap.
 *
 * @internal
 * @returns An empty pool.
 */
export const createLiveTailPool = (): LiveTailPool => ({ total: 0, tails: new Set() });

/** The pool every launcher of this realm shares, so the process cap holds across them. @internal */
export const processLiveTailPool: LiveTailPool = createLiveTailPool();

type ChatTail = {
  /** The writer generation the tail is fed under; `undefined` once closed or fenced, until the next begins. */
  generation: string | undefined;
  /** In the order their entries were created, which is the order a subscriber is sent them. */
  readonly entries: Map<string, Entry>;
  /** Messages dropped at a cap, by message id, with their run: no entry of theirs is created again in that run. */
  readonly dropped: Map<string, string>;
  /** Calls whose input is streaming, with their run, whether or not they have an entry. */
  readonly inputs: Map<string, string>;
  bytes: number;
};

/** What a subscriber that joins is sent first, and the calls whose input deltas it is not sent. @internal */
export type LiveTailSnapshot = Readonly<{
  events: readonly SourceLiveEvent[];
  /** Calls whose input was streaming when the subscriber joined: none of their input deltas is sent to it. Empty when
   * no tail is sent. */
  withheldInputs: ReadonlySet<string>;
}>;

/** A chat, as its live events name it: the kind follows theirs when the agent host's ids are branded. */
type ChatOf = SourceLiveEvent['chatId'];

/** One process's live tails, one per chat. @internal */
export type LiveTail = {
  /** Bytes the tails of its pool hold. */
  readonly bytes: number;
  /** A writer opened the chat's log under `generation`: the tail starts empty and is fed under it. */
  begin(chatId: ChatOf, generation: string): void;
  /**
   * The chat's writer closed (`closed`) or an append was refused `LOG_FENCED`: the tail is emptied and keeps nothing
   * until the next {@link LiveTail.begin}.
   */
  kill(chatId: ChatOf, reason: 'closed' | 'fenced'): void;
  /** Feed one live event its writer published. */
  observe(event: SourceLiveEvent): void;
  /** Retire what `rows` close, for each row whose outcome says it was appended. */
  retire(chatId: ChatOf, rows: readonly AgentLogEvent[], outcomes: readonly EventLogAppendOutcome[]): void;
  /**
   * The chat's tail as events, with each block's latest metadata, and the calls whose input is streaming; nothing at all
   * once the events are past {@link liveTailSubscriberBytes}.
   */
  snapshot(chatId: ChatOf): LiveTailSnapshot;
  /** Every chat's writer closed: its tails leave the pool. */
  close(): void;
};

const unitBytes = 2;

const jsonBytes = (value: JsonValue): number => JSON.stringify(value).length * unitBytes;

const metaOf = (event: TextStart | TextEnd): string | undefined =>
  event.type === 'text-start' || event.type === 'text-end' ? event.phase : event.reasoningSummary;

/**
 * What a block entry holds, in UTF-16 units: its content, its latest phase or reasoning summary, and its start's when
 * that is another string, which the entry keeps too. The end's is the latest one.
 *
 * @param entry - A block the tail keeps.
 * @returns The UTF-16 units of its content and of the metadata it keeps.
 */
const blockUnits = (entry: BlockEntry): number => {
  const started = metaOf(entry.start);
  return entry.content.length + (entry.meta?.length ?? 0) + (started === entry.meta ? 0 : (started?.length ?? 0));
};

const blockKey = (messageId: string, contentIndex: number): string => `block:${messageId}:${String(contentIndex)}`;
const callKey = (toolCallId: string): string => `call:${toolCallId}`;
const progressKey = (toolCallId: string): string => `progress:${toolCallId}`;

const terminalStates: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

const messageOf = (row: AgentLogEvent): ProviderMessage | undefined =>
  row.type === 'message.appended'
    ? row.message
    : row.type === 'message.envelope-replaced'
      ? row.replacement
      : undefined;

const isCheckpoint = (message: ProviderMessage): boolean =>
  message.metadata?.tauInternal?.['streamState'] === 'checkpoint';

const entryOf = (entry: Entry): SourceLiveEvent => (entry.kind === 'progress' ? entry.latest : entry.start);

/** Bytes one message's entries hold, in one chat. */
type Held = Readonly<{ tail: ChatTail; messageId: string; bytes: number }>;

/* The message a cap drops: the one whose entries hold the most bytes, the earliest on a tie. */
const largestOf = (held: Iterable<Held>): Held | undefined => {
  const totals = new Map<ChatTail, Map<string, number>>();
  let largest: Held | undefined;
  for (const { tail, messageId, bytes } of held) {
    const ofTail = totals.get(tail) ?? new Map<string, number>();
    totals.set(tail, ofTail);
    ofTail.set(messageId, (ofTail.get(messageId) ?? 0) + bytes);
  }
  for (const [tail, ofTail] of totals) {
    for (const [messageId, bytes] of ofTail) {
      if (largest === undefined || bytes > largest.bytes) {
        largest = { tail, messageId, bytes };
      }
    }
  }
  return largest;
};

/**
 * What one entry replays: a block as its start, one delta from offset 0 (when it holds content, or metadata its start
 * does not state) and its end; a call as its start and end.
 *
 * @param entry - The tail's entry.
 * @returns Its events, in the order a subscriber is sent them.
 */
const eventsOf = (entry: Entry): SourceLiveEvent[] => {
  if (entry.kind === 'progress') {
    return [entry.latest];
  }
  if (entry.kind === 'call') {
    return [entry.start, ...(entry.end === undefined ? [] : [entry.end])];
  }
  const events: SourceLiveEvent[] = [entry.start];
  /* The delta carries what the block holds since its start, its latest metadata included, which the caps charge. */
  if (entry.content !== '' || entry.meta !== metaOf(entry.start)) {
    const { chatId: chat, runId, messageId, contentIndex, sourceGeneration } = entry.start;
    const base = { chatId: chat, runId, messageId, contentIndex, sourceGeneration, offset: 0 };
    events.push(
      entry.start.type === 'text-start'
        ? {
            ...base,
            type: 'text-delta',
            delta: entry.content,
            ...(entry.meta === undefined ? {} : { phase: entry.meta }),
          }
        : {
            ...base,
            type: 'thinking-delta',
            delta: entry.content,
            ...(entry.meta === undefined ? {} : { reasoningSummary: entry.meta }),
          },
    );
  }
  if (entry.end !== undefined) {
    events.push(entry.end);
  }
  return events;
};

/**
 * Create one process's live tails.
 *
 * @internal
 * @param limits - The chat and process caps; the defaults are {@link liveTailChatBytes} and
 *   {@link liveTailProcessBytes}.
 * @returns The tails.
 */
export const createLiveTail = (limits?: LiveTailLimits): LiveTail => {
  const {
    chatBytes = liveTailChatBytes,
    processBytes = liveTailProcessBytes,
    pool = createLiveTailPool(),
  } = limits ?? {};
  const chats = new Map<ChatOf, ChatTail>();

  const resize = (tail: ChatTail, entry: Entry, bytes: number): void => {
    tail.bytes += bytes - entry.bytes;
    pool.total += bytes - entry.bytes;
    entry.bytes = bytes;
  };

  const remove = (tail: ChatTail, key: string): void => {
    const entry = tail.entries.get(key);
    if (entry !== undefined) {
      resize(tail, entry, 0);
      tail.entries.delete(key);
    }
  };

  const drop = ({ tail, messageId }: Held): void => {
    for (const [key, entry] of tail.entries) {
      const event = entryOf(entry);
      if (event.messageId === messageId) {
        tail.dropped.set(messageId, event.runId);
        remove(tail, key);
      }
    }
  };

  const heldIn = function* (tails: Iterable<ChatTail>): Generator<Held> {
    for (const tail of tails) {
      for (const entry of tail.entries.values()) {
        yield { tail, messageId: entryOf(entry).messageId, bytes: entry.bytes };
      }
    }
  };

  /* Past a cap the largest message goes first, then the next, until the tails fit. */
  const enforceCaps = (tail: ChatTail): void => {
    while (tail.bytes > chatBytes) {
      const largest = largestOf(heldIn([tail]));
      if (largest === undefined) {
        break;
      }
      drop(largest);
    }
    /* `drop` lowers the pool's total. */
    const overProcessCap = (): boolean => pool.total > processBytes;
    while (overProcessCap()) {
      const largest = largestOf(heldIn(pool.tails));
      if (largest === undefined) {
        break;
      }
      drop(largest);
    }
  };

  const live = (event: SourceLiveEvent): ChatTail | undefined => {
    const tail = chats.get(event.chatId);
    return tail !== undefined && tail.generation === event.sourceGeneration && !tail.dropped.has(event.messageId)
      ? tail
      : undefined;
  };

  /* A new entry replaces any entry under its key, and is sized by the caller. */
  const create = <Created extends Entry>(tail: ChatTail, key: string, entry: Created): Created => {
    remove(tail, key);
    tail.entries.set(key, entry);
    return entry;
  };

  type BlockEvent = Extract<SourceLiveEvent, { type: `text-${string}` | `thinking-${string}` }>;
  type ToolEvent = Exclude<SourceLiveEvent, BlockEvent>;

  const feedBlock = (tail: ChatTail, event: BlockEvent): void => {
    const key = blockKey(event.messageId, event.contentIndex);
    if (event.type === 'text-start' || event.type === 'thinking-start') {
      const meta = event.type === 'text-start' ? event.phase : event.reasoningSummary;
      const entry = create(tail, key, { kind: 'block', start: event, content: '', meta, end: undefined, bytes: 0 });
      resize(tail, entry, blockUnits(entry) * unitBytes);
      return;
    }
    const entry = tail.entries.get(key);
    if (entry?.kind !== 'block' || entry.end !== undefined) {
      return;
    }
    if (event.type === 'text-delta' || event.type === 'thinking-delta') {
      /* A delta that states an offset other than the block's end means the tail no longer holds the block's beginning
       * in order: the entry goes, and the block's later deltas create none. */
      if (event.offset !== undefined && event.offset !== entry.content.length) {
        remove(tail, key);
        return;
      }
      entry.content += event.delta;
    } else {
      entry.end = event;
      entry.content = event.content;
    }
    const meta = event.type === 'text-delta' || event.type === 'text-end' ? event.phase : event.reasoningSummary;
    entry.meta = meta ?? entry.meta;
    resize(tail, entry, blockUnits(entry) * unitBytes);
  };

  const feedTool = (tail: ChatTail, event: ToolEvent): void => {
    switch (event.type) {
      case 'tool-input-start': {
        create(tail, callKey(event.toolCallId), { kind: 'call', start: event, end: undefined, bytes: 0 });
        break;
      }
      case 'tool-input-end': {
        const entry = tail.entries.get(callKey(event.toolCallId));
        if (entry?.kind === 'call') {
          entry.end = event;
          resize(tail, entry, jsonBytes(event.input));
        }
        break;
      }
      case 'tool-output-update': {
        /* Progress replaces the latest value, so there is no position to get wrong: the latest update is kept. */
        const key = progressKey(event.toolCallId);
        const prior = tail.entries.get(key);
        const entry =
          prior?.kind === 'progress' ? prior : create(tail, key, { kind: 'progress', latest: event, bytes: 0 });
        entry.latest = event;
        resize(tail, entry, jsonBytes(event.output));
        break;
      }
      case 'tool-input-delta': {
        /* Never kept: a late subscriber sent the tail gets the call's start, then its end with the whole input; one
         * sent no tail (over the budget) gets the later input deltas as before the tail existed. */
        break;
      }
    }
  };

  const observe = (event: SourceLiveEvent): void => {
    const writer = chats.get(event.chatId);
    /* Whether a call's input is streaming is kept on the writer's path whatever the generation, so a subscriber that
     * joins mid-input and is sent the tail is never sent a partial input (D5, D16). One sent no tail, over the budget,
     * gets the later input deltas, as before the tail existed. */
    if (writer !== undefined && event.type === 'tool-input-start') {
      writer.inputs.set(event.toolCallId, event.runId);
    } else if (writer !== undefined && event.type === 'tool-input-end') {
      writer.inputs.delete(event.toolCallId);
    }
    const tail = live(event);
    if (tail === undefined) {
      return;
    }
    switch (event.type) {
      case 'text-start':
      case 'text-delta':
      case 'text-end':
      case 'thinking-start':
      case 'thinking-delta':
      case 'thinking-end': {
        feedBlock(tail, event);
        break;
      }
      default: {
        feedTool(tail, event);
      }
    }
    enforceCaps(tail);
  };

  const retireRow = (tail: ChatTail, row: AgentLogEvent): void => {
    if (row.type === 'run.lifecycle') {
      if (!terminalStates.has(row.state)) {
        return;
      }
      for (const [key, entry] of tail.entries) {
        if (entryOf(entry).runId === row.runId) {
          remove(tail, key);
        }
      }
      for (const [messageId, runId] of tail.dropped) {
        if (runId === row.runId) {
          tail.dropped.delete(messageId);
        }
      }
      for (const [toolCallId, runId] of tail.inputs) {
        if (runId === row.runId) {
          tail.inputs.delete(toolCallId);
        }
      }
      return;
    }
    const message = messageOf(row);
    if (message === undefined || isCheckpoint(message)) {
      return;
    }
    if (message.role === 'tool-input' || message.role === 'tool-output') {
      /* Matched by call id, not by message id: the call's rows have their own ids. */
      remove(tail, callKey(message.toolCallId));
      if (message.role === 'tool-output') {
        remove(tail, progressKey(message.toolCallId));
      }
      return;
    }
    for (const [key, entry] of tail.entries) {
      if (entry.kind === 'block' && entry.start.messageId === message.id) {
        remove(tail, key);
      }
    }
  };

  return {
    begin: (chatId, generation) => {
      const prior = chats.get(chatId);
      if (prior !== undefined) {
        pool.total -= prior.bytes;
        pool.tails.delete(prior);
      }
      const tail: ChatTail = { generation, entries: new Map(), dropped: new Map(), inputs: new Map(), bytes: 0 };
      chats.set(chatId, tail);
      pool.tails.add(tail);
    },
    kill: (chatId, reason) => {
      const tail = chats.get(chatId);
      if (tail === undefined) {
        return;
      }
      pool.total -= tail.bytes;
      if (reason === 'closed') {
        chats.delete(chatId);
        pool.tails.delete(tail);
        return;
      }
      /* Fenced: events are still published and the calls' inputs still tracked, but nothing is kept. */
      tail.generation = undefined;
      tail.entries.clear();
      tail.dropped.clear();
      tail.bytes = 0;
    },
    observe,
    retire: (chatId, rows, outcomes) => {
      const tail = chats.get(chatId);
      if (tail === undefined) {
        return;
      }
      for (const [index, row] of rows.entries()) {
        if (outcomes[index]?.appended === true) {
          retireRow(tail, row);
        }
      }
    },
    snapshot: (chatId) => {
      const tail = chats.get(chatId);
      if (tail === undefined) {
        return { events: [], withheldInputs: new Set() };
      }
      const none = { events: [], withheldInputs: new Set<string>() };
      const encoder = new TextEncoder();
      const events: SourceLiveEvent[] = [];
      let wireBytes = 0;
      for (const entry of tail.entries.values()) {
        /* Each of the entry's UTF-16 units is at least one UTF-8 byte on the wire: past the budget, skip the encoding. */
        if (wireBytes + entry.bytes / unitBytes > liveTailSubscriberBytes) {
          return none;
        }
        for (const event of eventsOf(entry)) {
          wireBytes += encoder.encode(JSON.stringify(event)).byteLength;
          if (wireBytes > liveTailSubscriberBytes) {
            return none;
          }
          events.push(event);
        }
      }
      return { events, withheldInputs: new Set(tail.inputs.keys()) };
    },
    close: () => {
      for (const tail of chats.values()) {
        pool.total -= tail.bytes;
        pool.tails.delete(tail);
      }
      chats.clear();
    },
    get bytes() {
      return pool.total;
    },
  };
};
