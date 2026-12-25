/**
 * One chat's projection of its own log (W9 PV-S7, blueprint §5.6).
 *
 * It advances W3's ledger with W3's read fold, so a batch that does not start at
 * the projection's cursor is discarded and a refusal resets it (PV-R15), and it
 * keeps the one run fact the ledger does not: the tool calls still open, updated
 * per row. Its context is JSON-safe records. Run phase, open interrupts and tools
 * in flight are selects over it; the page's copies of them go (G02–G04).
 *
 * Durable run views and transcript materialization share this fold; a watched
 * run may also carry an ephemeral live overlay, never a second persisted log.
 */

import { createLogic } from 'xstate';
import type { UIMessageChunk } from 'ai';
import { reduceChunks } from '@taucad/chat-ui/services/ui-message-reducer';
import type { ChunkReduction } from '@taucad/chat-ui/services/ui-message-reducer';
import {
  agentLogEventSchema,
  emptyChatLedger,
  foldReadAnswer,
  compareSegmentDeviceIds,
  foldProjectionFacts,
  foreignRunStanding,
  liveForeignRun,
  mergeSegmentRows,
  parseSegmentFrom,
  turnWithdrawnCode,
  unsettledParsedRuns,
} from '@taucad/agent-host';
import type {
  AgentLiveEvent,
  AgentLogEvent,
  KnownProjectionEvent,
  ProjectionBatch,
  ProjectionSourceHealth,
  ChatLedger,
  ChatLogSegment,
  ForeignRun,
  ParsedLogSegment,
  RowKey,
  SegmentParse,
} from '@taucad/agent-host';
import type { MyUIMessage } from '@taucad/chat';
import { messageIdSchema, storedRunIdSchema, legacyStoredIdSchema } from '@taucad/agent-host/wire';
import type { TurnRevisionLog } from '@taucad/revisions-ui/lib/chat-turn-revision-state';
import {
  agentApprovalToolName,
  endedChunk,
  reopenedChunk,
  parseAgentHostApproval,
  projectAgentHostEvent,
  projectAgentHostLiveEvent,
  liveBlockChunks,
  projectAgentHostUserTurn,
  runFailureText,
} from '@taucad/chat-ui/services/agent-host-event-projection';
import type { AgentHostApproval, AgentHostLiveBlocks } from '@taucad/chat-ui/services/agent-host-event-projection';
import { finalizeInterruptedToolParts } from '#utils/chat.utils.js';
import { isQuestionTool } from '@taucad/chat-ui/utils/question-tool';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import type { StoredRunId, Stored } from '@taucad/agent-host/wire';
import type { TurnId, MessageId } from '@taucad/project-core/chat-history-id';

/** One read's answer, as the host's `read` and `attach` return it (W3 CL-R13). @public */
export type ChatProjectionReadAnswer = Parameters<typeof foldReadAnswer>[1];

/** A tool call the log opened (`tool-input`) and has not closed (`tool-output` or its run's end). @public */
export type OpenToolCall = Readonly<{ runId: StoredRunId; toolName: string }>;

type PresentationEvent = AgentLogEvent | KnownProjectionEvent;

type Block = AgentHostLiveBlocks extends Map<string, infer Value> ? Value : never;

type ChunkTree = Readonly<{
  length: number;
  height: number;
  items?: readonly UIMessageChunk[];
  left?: ChunkTree;
  right?: ChunkTree;
}>;
/** Immutable balanced batches keep append and suffix delivery independent of prior chunk count. */
export type ProjectedChunks = readonly UIMessageChunk[] | Readonly<{ length: number; trees: readonly ChunkTree[] }>;

/** Each appended chunks value and the value it extends, so a reader reduces only the suffix (T2). */
const extensions = new WeakMap<ProjectedChunks, ProjectedChunks>();

const appendChunks = (previous: ProjectedChunks, items: readonly UIMessageChunk[]): ProjectedChunks => {
  if (items.length === 0) {
    return previous;
  }
  const trees: ChunkTree[] = Array.isArray(previous)
    ? previous.length === 0
      ? []
      : [{ length: previous.length, height: 0, items: previous }]
    : [...(previous as Exclude<ProjectedChunks, readonly UIMessageChunk[]>).trees];
  let tree: ChunkTree = { length: items.length, height: 0, items };
  while (trees.at(-1)?.height === tree.height) {
    const left = trees.pop()!;
    tree = {
      length: left.length + tree.length,
      height: tree.height + 1,
      left,
      right: tree,
    };
  }
  trees.push(tree);
  const next = { length: previous.length + items.length, trees };
  extensions.set(next, previous);
  return next;
};

/** Visit only a new suffix; subtree lengths skip the already delivered prefix. */
export function* chunksSince(chunks: ProjectedChunks, from = 0): Generator<UIMessageChunk> {
  if (Array.isArray(chunks)) {
    yield* chunks.slice(from);
    return;
  }
  const visit = function* (tree: ChunkTree, skip: number): Generator<UIMessageChunk> {
    if (tree.items !== undefined) {
      yield* tree.items.slice(skip);
    } else if (tree.left !== undefined && tree.right !== undefined) {
      if (skip < tree.left.length) {
        yield* visit(tree.left, skip);
      }
      yield* visit(tree.right, Math.max(0, skip - tree.left.length));
    }
  };
  let skip = from;
  for (const tree of (chunks as Exclude<ProjectedChunks, readonly UIMessageChunk[]>).trees) {
    if (skip >= tree.length) {
      skip -= tree.length;
    } else {
      yield* visit(tree, skip);
      skip = 0;
    }
  }
}

/** Full decoding is reserved for terminal/cold materialization and assertions. */
export const chunksOf = (chunks: ProjectedChunks | undefined): readonly UIMessageChunk[] =>
  chunks === undefined ? [] : [...chunksSince(chunks)];

/** The chunks owned by one provider envelope, retained across steering and compaction. */
type ProjectedMessageRange = Readonly<{
  id: string;
  from: number;
  to: number;
  blockKeys?: readonly string[];
  evicted?: true;
  /** Explicit output facts, without inherited input metadata, for envelope correction replay. */
  toolOutput?: Pick<Extract<UIMessageChunk, { type: 'tool-output-available' }>, 'toolCallId' | 'toolMetadata'>;
}>;

/** A visible input and the assistant output before the next authentic user input. */
export type TranscriptSegment = Readonly<{
  user?: MyUIMessage;
  chunks: ProjectedChunks;
  providerIds?: ReadonlyArray<Stored<MessageId>>;
  messages?: readonly ProjectedMessageRange[];
}>;

/** One run's durable UI stream and turn, consumed by a watch or transcript reader (PV-S11, PV-S15). @public */
export type RunView = Readonly<{
  chunks: ProjectedChunks;
  /** A non-append correction requires a fresh SDK stream at this existing run owner. */
  streamVersion?: number;
  user?: MyUIMessage;
  admittedAt: string;
  /** When the run's last lifecycle row was recorded: a resumed attempt moves it, where `admittedAt` stays the run's. */
  lifecycleAt?: string;
  terminal?: 'completed' | 'failed' | 'cancelled';
  /** Prior assistant segments sealed by an authentic steering input. */
  segments?: readonly TranscriptSegment[];
  /** The active segment's input; the admitted user stays in `user`. */
  steering?: MyUIMessage;
  segmentId?: string;
  /** Provider identities resolve rewind prefixes independently from context compaction. */
  providerIds?: ReadonlyArray<Stored<MessageId>>;
  retired?: true;
  /**
   * The run's cancelled row says the person took the request back before the turn was kept (`TURN_WITHDRAWN`), read
   * from whichever log holds the run, so every page and device leaves its request out alike ({@link isRetractedRun}).
   */
  withdrawn?: true;
  /** Each history message the active segment appended and its chunk range, so a rewind removes exactly what it dropped. */
  messages?: readonly ProjectedMessageRange[];
}>;

/** @public */
export type ChatProjection = Readonly<{
  /** Explicit resets retire held catch-up work even when both histories are empty. */
  resetVersion: number;
  ledger: ChatLedger;
  /** Exact host health echo, independent of additional locally folded history anomalies. */
  sourceHealth?: ProjectionSourceHealth;
  /** Open tool calls by call id, in the order they opened. */
  openTools: Readonly<Record<string, OpenToolCall>>;
  /** Durable chunks by run; the watch and transcript materializer share this one projection. */
  views: Readonly<Record<string, RunView>>;
  /** Other devices' segments, refolded only when their digest changes. Command selects never read these runs. */
  remote?: Readonly<{
    digest: string;
    views: Readonly<Record<string, RunView>>;
    /** Runs another device has not settled, each segment read on its own ledger (XD3). */
    unsettled?: readonly ForeignRun[];
  }>;
  /** Open/closed block identities, stored as a JSON-safe record rather than a live Map. */
  blocks: Readonly<Record<string, Readonly<Record<string, Block>>>>;
  /** The watched run's ephemeral SDK stream. Durable views remain independent and replace it at terminal materialization. */
  live?: Readonly<{
    runId: StoredRunId;
    chunks: ProjectedChunks;
    blocks: Readonly<Record<string, Block>>;
  }>;
  /** The log's end as the last answer stated it; the projection holds the whole log once its cursor reaches it. */
  endCursor: number;
  /** What the last `failed` row said, for the run it failed; cleared by that run's next lifecycle row. */
  failure?: Readonly<{ runId: StoredRunId; text: string }>;
  /** The newest row that asks for the person: a run that completed or failed, or an interrupt it opened (PV-S8). */
  attentionRow?: RowKey;
  /** Why the log could not be read (`unreadable`); the chat reads and runs nothing. */
  fault?: string;
  /**
   * Whether this device can pull the chat from a remote, as the last pull the page asked for answered (round 27):
   * `false` once it was refused `CHAT_NOT_SHARED`. This device's fact, not the log's, so no read or reset replaces it;
   * absent until a pull answers, and read as `true` then.
   */
  pulls?: boolean;
}>;

/** @public */
export type ChatProjectionEvent =
  /** Atomically publish an independently validated captured fold at its original owner position. */
  | Readonly<{ type: 'catch-up'; base: ChatProjection; projection: ChatProjection }>
  | Readonly<{ type: 'batch'; answer: ChatProjectionReadAnswer }>
  | Readonly<{ type: 'facts'; answer: ProjectionBatch }>
  /** The reader starts over from cursor 0 (a refusal, or a new reader). */
  | Readonly<{ type: 'reset' }>
  /** A non-durable model delta; it never advances the log cursor or transcript source. */
  | Readonly<{ type: 'live'; event: AgentLiveEvent }>
  /** Retire only the named ephemeral overlay after terminal delivery or reader loss. */
  | Readonly<{ type: 'clear-live'; runId: StoredRunId }>
  /**
   * A new live subscription replaced the one that fed the overlay (D6): no block is anchored any more, and what the
   * page shows stays. A block whose checkpoint row was folded is in the durable view again.
   */
  | Readonly<{ type: 'unanchor-live' }>
  /**
   * Other devices' projected segment files; no own-log cursor applies to them. `at` is when this device read them, on
   * its own clock: a foreign run's staleness counts from when this device first saw its rows change.
   */
  | Readonly<{ type: 'remote'; segments: readonly ChatLogSegment[]; at: number }>
  /** What the pull this page asked for answered (round 27): `false` where it was refused `CHAT_NOT_SHARED`. */
  | Readonly<{ type: 'pulls'; pulls: boolean }>;

/** What the projection tells its reader. @public */
export type ChatProjectionEmitted =
  /** Discard what you read and read again from cursor 0 (SC-R12). */
  | Readonly<{ type: 'reread' }>
  /** The batch did not start at this cursor: read again from `selectPosition`. */
  | Readonly<{ type: 'stale' }>;

/** @public */
export const initialChatProjection: ChatProjection = Object.freeze({
  resetVersion: 0,
  ledger: emptyChatLedger,
  openTools: {},
  views: {},
  blocks: {},
  endCursor: 0,
});

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const endedLifecycles: ReadonlySet<unknown> = new Set(['paused', 'completed', 'failed', 'cancelled']);

/**
 * Apply one row to the open tool calls: O(1) per row, except a run's end, which
 * closes that run's calls (L3 D19).
 *
 * @param open - The calls open before the row.
 * @param row - One row, unparsed: a row this reader does not know changes nothing (D14).
 * @returns The calls open after it; the same object when the row changes nothing.
 */
const applyToolRow = (open: Record<string, OpenToolCall>, row: unknown): Record<string, OpenToolCall> => {
  if (!isRecord(row) || typeof row['runId'] !== 'string') {
    return open;
  }
  const { runId } = row;
  if (row['type'] === 'run.lifecycle') {
    if (!endedLifecycles.has(row['state'])) {
      return open;
    }
    for (const [callId, call] of Object.entries(open)) {
      if (call.runId === runId) {
        // oxlint-disable-next-line typescript/no-dynamic-delete -- `open` is this batch's own copy; a delete is O(1) (D19).
        delete open[callId];
      }
    }
    return open;
  }
  const message = row['type'] === 'message.appended' ? row['message'] : undefined;
  if (!isRecord(message) || typeof message['toolCallId'] !== 'string') {
    return open;
  }
  if (message['role'] === 'tool-input' && typeof message['toolName'] === 'string') {
    const run = storedRunIdSchema.safeParse(runId);
    if (run.success) {
      open[message['toolCallId']] = { runId: run.data, toolName: message['toolName'] };
    }
  } else if (message['role'] === 'tool-output') {
    // oxlint-disable-next-line typescript/no-dynamic-delete -- `open` is this batch's own copy; a delete is O(1) (D19).
    delete open[message['toolCallId']];
  }
  return open;
};

/**
 * Keep what a `failed` row said about its run until that run's next lifecycle row.
 *
 * @param failure - The failure held before the row.
 * @param row - One row, unparsed.
 * @returns The failure held after it.
 */
const applyFailureRow = (failure: ChatProjection['failure'], row: unknown): ChatProjection['failure'] => {
  if (!isRecord(row) || row['type'] !== 'run.lifecycle' || typeof row['runId'] !== 'string') {
    return failure;
  }
  if (
    row['state'] === 'failed' ||
    (row['state'] === 'cancelled' && isRecord(row['detail']) && row['detail']['code'] === 'USER_STOPPED')
  ) {
    const run = storedRunIdSchema.safeParse(row['runId']);
    return run.success ? { runId: run.data, text: runFailureText(row['detail']) } : failure;
  }
  return failure?.runId === row['runId'] ? undefined : failure;
};

/**
 * The row's key when it asks for the person (§5.8): a run that completed or failed, or an interrupt it opened. A
 * cancelled run is the person's own doing and asks for nothing.
 *
 * @param row - One row, unparsed.
 * @returns Its key, or `undefined`.
 */
const attentionKeyOf = (row: unknown): RowKey | undefined => {
  if (!isRecord(row) || typeof row['leaderEpoch'] !== 'string' || typeof row['sequence'] !== 'number') {
    return undefined;
  }
  const asks =
    (row['type'] === 'run.lifecycle' && (row['state'] === 'completed' || row['state'] === 'failed')) ||
    (row['type'] === 'interrupt.recorded' && row['phase'] === 'requested');
  return asks ? { leaderEpoch: row['leaderEpoch'], sequence: row['sequence'] } : undefined;
};

type ProjectionStep = Readonly<{
  state: ChatProjection;
  emit?: ChatProjectionEmitted;
}>;

/**
 * Drop the rows of a batch this projection already holds (SC-R12): a stream that starts over replays the log from
 * row 0, and only its rows past this cursor are new.
 *
 * @param answer - The answer as read.
 * @param cursor - The projection's cursor.
 * @returns The answer from `cursor` on; `undefined` when it holds nothing new.
 */
const fromCursor = (answer: ChatProjectionReadAnswer, cursor: number): ChatProjectionReadAnswer | undefined => {
  if (answer.status !== 'batch' || answer.cursor >= cursor || answer.events.length === 0) {
    return answer;
  }
  if (answer.nextCursor <= cursor) {
    return undefined;
  }
  return { ...answer, cursor, events: answer.events.slice(cursor - answer.cursor) };
};

/** FNV-1a over every byte; equal sizes and tail keys can still hide a corrected earlier row. */
const hashSegment = (bytes: Uint8Array<ArrayBuffer>): number => {
  let hash = 2_166_136_261;
  for (const byte of bytes) {
    // oxlint-disable-next-line eslint/no-bitwise -- FNV-1a requires XORing each byte into the hash.
    hash = Math.imul(hash ^ byte, 16_777_619);
  }
  // oxlint-disable-next-line eslint/no-bitwise -- Keep the bounded unsigned 32-bit digest.
  return hash >>> 0;
};

type SegmentSignature = Readonly<{
  deviceId: string;
  byteLength: number;
  hash: number;
  receivedAt?: number;
  pulledQuiet?: number;
}>;

/**
 * Each segment's signature, in the order given: callers pass segments already in device-id order. When it last changed
 * here and the quiet this device's pulls found for it are part of it, as they are of the agent host's fingerprint, so
 * both decide a foreign run alike (XD3, rounds 18 and 19).
 */
const signaturesOf = (sorted: readonly ChatLogSegment[]): readonly SegmentSignature[] =>
  sorted.map(({ deviceId, bytes, receivedAt, pulledQuiet }) => ({
    deviceId,
    byteLength: bytes.byteLength,
    hash: hashSegment(bytes),
    ...(receivedAt === undefined ? {} : { receivedAt }),
    ...(pulledQuiet === undefined ? {} : { pulledQuiet }),
  }));

const signatureKey = ({ deviceId, byteLength, hash }: SegmentSignature): string =>
  `${deviceId}:${String(byteLength)}:${String(hash)}`;

/** One device's segment as the projection last parsed it, and the signature of the bytes it parsed. */
type KeptParse = Readonly<{ key: string; parse: SegmentParse }>;

/*
 * Each remote projection's segment parses, beside the projection rather than in it: the state stays plain data, and
 * the next `remote` event parses on from the parses of the projection it replaces. A projection rebuilt any other way
 * simply parses whole once.
 */
const segmentParses = new WeakMap<NonNullable<ChatProjection['remote']>, ReadonlyMap<string, KeptParse>>();

/**
 * The segment parses a remote projection was folded from, by device.
 *
 * @param remote - The projection's `remote`.
 * @returns Each device's parse, or `undefined` for none.
 * @internal
 */
export const remoteSegmentParsesOf = (
  remote: ChatProjection['remote'],
): ReadonlyMap<string, SegmentParse> | undefined => {
  const kept = remote === undefined ? undefined : segmentParses.get(remote);
  return kept === undefined ? undefined : new Map([...kept].map(([deviceId, { parse }]) => [deviceId, parse]));
};

/** One bounded digest of the segment bytes that can change the merged transcript. @public */
export const digestLogSegments = (segments: readonly ChatLogSegment[]): string =>
  JSON.stringify(signaturesOf(segments.toSorted(compareSegmentDeviceIds)));

/** A terminal row's chunk: always a view's last, and superseded when the run reopens. */
const terminalChunks: ReadonlySet<UIMessageChunk['type']> = new Set(['finish', 'error', 'abort']);

/** The metadata chunk that states when an answer's work ended; a reopened run restates it as `null`. */
const isEndedChunk = (chunk: UIMessageChunk): boolean =>
  chunk.type === 'message-metadata' &&
  isRecord(chunk.messageMetadata) &&
  typeof chunk.messageMetadata['endedAt'] === 'number';

/**
 * Cut the active segment's dropped messages (the host reducer's prefix cut, at message granularity).
 *
 * A message is dropped when it is still in the history (not evicted by a compaction) and outside the retained prefix.
 * Dropped messages are a suffix of the history, so a kept run is trimmed at its end; the cut is not an append, so the
 * run's watch restarts.
 */
const trimMessageRanges = <Segment extends TranscriptSegment>(
  view: Segment,
  retained: ReadonlySet<string>,
): Segment => {
  const dropped = new Set(
    (view.messages ?? [])
      .filter((message) => message.evicted !== true && !retained.has(message.id))
      .map((message) => message.id),
  );
  if (dropped.size === 0) {
    return view;
  }
  const all = chunksOf(view.chunks);
  const chunks: UIMessageChunk[] = [];
  const messages: Array<NonNullable<RunView['messages']>[number]> = [];
  let at = 0;
  for (const message of view.messages ?? []) {
    chunks.push(...all.slice(at, message.from));
    at = message.to;
    if (!dropped.has(message.id)) {
      messages.push({ ...message, from: chunks.length, to: chunks.length + message.to - message.from });
      chunks.push(...all.slice(message.from, message.to));
    }
  }
  chunks.push(...all.slice(at));
  return {
    ...view,
    chunks,
    messages,
    ...(view.providerIds === undefined ? {} : { providerIds: view.providerIds.filter((id) => !dropped.has(id)) }),
  };
};

/** Keep range ownership when a run contains sealed steering segments as well as its active tail. */
const trimDropped = (view: RunView, retained: ReadonlySet<string>): RunView => {
  const own = trimMessageRanges(view, retained);
  const segments = view.segments?.map((segment) => trimMessageRanges(segment, retained));
  if (own === view && segments?.every((segment, index) => segment === view.segments?.[index]) !== false) {
    return view;
  }
  return { ...own, ...(segments === undefined ? {} : { segments }), streamVersion: (view.streamVersion ?? 0) + 1 };
};

/**
 * Retire visible attempts outside the explicit provider prefix, retaining run facts for revision consumers. A kept
 * run, and always the rewinding run itself (a regenerate re-admits the very message id the rewind drops), is trimmed
 * instead, which also retracts a resumed run's failure marker.
 */
const rewindViews = (views: Record<string, RunView>, runId: string, retainedIds: readonly string[]): void => {
  const retained = new Set(retainedIds);
  for (const [id, view] of Object.entries(views)) {
    if (view.retired === true) {
      continue;
    }
    // A compaction-evicted message is never dropped: its summary stands for it in the history.
    if (
      id === runId ||
      view.providerIds?.some((messageId) => retained.has(messageId)) === true ||
      view.messages?.some((message) => message.evicted === true) === true
    ) {
      views[id] = trimDropped(view, retained);
      continue;
    }
    const segments =
      view.segments
        ?.filter(
          (segment) =>
            segment.providerIds?.some((messageId) => retained.has(messageId)) === true ||
            segment.messages?.some((message) => message.evicted === true) === true,
        )
        .map((segment) => trimMessageRanges(segment, retained)) ?? [];
    const tail = segments.at(-1);
    const { steering: _steering, segmentId: _segmentId, messages: _messages, ...prior } = view;
    const segmentId = chunksOf(tail?.chunks).find((chunk) => chunk.type === 'start')?.messageId;
    views[id] =
      tail === undefined
        ? { ...view, retired: true }
        : {
            ...prior,
            chunks: tail.chunks,
            providerIds: tail.providerIds,
            messages: tail.messages,
            segments: segments.slice(0, -1),
            ...(tail.user === undefined || tail.user.id === view.user?.id ? {} : { steering: tail.user }),
            ...(segmentId === undefined ? {} : { segmentId }),
          };
  }
};

/** Replace only corrected block identities; ordinary deltas keep the bounded append path. */
const replaceBlockChunks = (
  previous: ProjectedChunks,
  chunks: readonly UIMessageChunk[],
  ids: ReadonlySet<string>,
): ProjectedChunks => {
  const rebuilt: UIMessageChunk[] = [];
  const replaced = new Set<string>();
  for (const chunk of chunksSince(previous)) {
    if ('id' in chunk && typeof chunk.id === 'string' && ids.has(chunk.id)) {
      if (!replaced.has(chunk.id)) {
        const { id } = chunk;
        rebuilt.push(...chunks.filter((candidate) => 'id' in candidate && candidate.id === id));
        replaced.add(id);
      }
    } else {
      rebuilt.push(chunk);
    }
  }
  for (const chunk of chunks) {
    if (!('id' in chunk) || typeof chunk.id !== 'string' || !replaced.has(chunk.id)) {
      rebuilt.push(chunk);
    }
  }
  return rebuilt;
};

/** Classify supported assistant checkpoint shapes once for durable and live projection owners. */
const assistantBlockChanges = (
  row: PresentationEvent,
  blocks: ReadonlyMap<string, Block>,
  previousKeys: readonly string[] = [],
) => {
  const message =
    row.type === 'message.appended'
      ? row.message
      : row.type === 'message.envelope-replaced'
        ? row.replacement
        : undefined;
  const keys = new Set<string>();
  const corrected = new Map<string, string>();
  if (message?.role !== 'assistant') {
    return { keys, corrected, removed: false };
  }
  const content = Array.isArray(message.content)
    ? message.content
    : typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : [message.content];
  for (const [index, part] of content.entries()) {
    if (!isRecord(part)) {
      continue;
    }
    const kind = part['type'];
    const text = kind === 'text' ? part['text'] : kind === 'thinking' ? part['thinking'] : undefined;
    const key = JSON.stringify([row.runId, message.id, index]);
    if (typeof text !== 'string') {
      continue;
    }
    keys.add(key);
    const block = blocks.get(key);
    if (block !== undefined && (block.type !== kind || !text.startsWith(block.content))) {
      corrected.set(key, `${message.id}:${String(kind)}:${index}`);
    }
  }
  return { keys, corrected, removed: previousKeys.some((key) => !keys.has(key)) };
};

/** The history message a row appends, if any. */
const appendedId = (row: PresentationEvent): string | undefined =>
  row.type === 'message.appended' || row.type === 'turn.history-projection-committed' ? row.message.id : undefined;

const foldRunViews = (
  rows: readonly PresentationEvent[],
  previousViews: ChatProjection['views'],
  previousBlocks: ChatProjection['blocks'],
): Readonly<{
  views: ChatProjection['views'];
  blocks: ChatProjection['blocks'];
}> => {
  if (rows.length === 0) {
    return { views: previousViews, blocks: previousBlocks };
  }
  let views: Record<string, RunView> | undefined;
  let lastAdmittedAt = Object.values(previousViews).at(-1)?.admittedAt;
  const blockMaps = new Map<string, AgentHostLiveBlocks>();
  const nextBlocks = { ...previousBlocks };
  for (const row of rows) {
    let blocks = blockMaps.get(row.runId);
    if (blocks === undefined) {
      blocks = copyBlocks(previousBlocks[row.runId] ?? {});
      blockMaps.set(row.runId, blocks);
    }
    const admission: Readonly<Record<string, unknown>> | undefined =
      row.type === 'run.lifecycle' && row.state === 'admitted' && 'admission' in row && isRecord(row.admission)
        ? row.admission
        : undefined;
    const rewind =
      row.type === 'run.lifecycle' && 'rewind' in row && isRecord(row.rewind)
        ? row.rewind
        : isRecord(admission?.['rewind'])
          ? admission['rewind']
          : undefined;
    const retainedIds = rewind?.retainedMessageIds;
    if (Array.isArray(retainedIds) && retainedIds.every((id): id is string => typeof id === 'string')) {
      views ??= { ...previousViews };
      rewindViews(views, row.runId, retainedIds);
    }
    if (row.type === 'history.rewound') {
      views ??= { ...previousViews };
      rewindViews(views, row.runId, row.retainedMessageIds);
    }
    if (row.type === 'history.compacted') {
      const evicted = new Set<string>(row.evictedMessageIds);
      for (const [id, view] of Object.entries(views ?? previousViews)) {
        const active = view.providerIds?.some((messageId) => evicted.has(messageId)) === true;
        const previousSegments = view.segments ?? [];
        const segments = view.segments?.map((segment) =>
          segment.providerIds?.some((messageId) => evicted.has(messageId))
            ? {
                ...segment,
                providerIds: [...segment.providerIds, row.summary.id],
                messages: segment.messages?.map((message) =>
                  evicted.has(message.id) ? ({ ...message, evicted: true } as const) : message,
                ),
              }
            : segment,
        );
        // Evicted messages stay visible: a later rewind keeps them.
        const messages = view.messages?.some((message) => evicted.has(message.id))
          ? view.messages.map((message): NonNullable<RunView['messages']>[number] =>
              evicted.has(message.id) ? { ...message, evicted: true } : message,
            )
          : undefined;
        if (
          active ||
          messages !== undefined ||
          segments?.some((segment, index) => segment !== previousSegments[index])
        ) {
          views ??= { ...previousViews };
          views[id] = {
            ...view,
            ...(active ? { providerIds: [...view.providerIds, row.summary.id] } : {}),
            ...(segments === undefined ? {} : { segments }),
            ...(messages === undefined ? {} : { messages }),
          };
        }
      }
    }
    const previous = (views ?? previousViews)[row.runId];
    /* A reopen continues the run's committed transcript: only the terminal marker it supersedes goes (resume
     * everywhere). A retracted failure marker leaves with its own `history.rewound` row. */
    const reopened = row.type === 'run.lifecycle' && row.state === 'running' && previous?.terminal !== undefined;
    const message =
      row.type === 'message.appended'
        ? row.message
        : row.type === 'message.envelope-replaced'
          ? row.replacement
          : undefined;
    const correctedIds = new Set<string>();
    const sealedSegment =
      row.type === 'message.envelope-replaced'
        ? previous?.segments?.find((segment) => segment.messages?.some((entry) => entry.id === row.messageId))
        : undefined;
    const messageSource = sealedSegment ?? previous;
    const messageRange =
      row.type === 'message.envelope-replaced'
        ? messageSource?.messages?.find((entry) => entry.id === row.messageId)
        : undefined;
    const changes = assistantBlockChanges(row, blocks, messageRange?.blockKeys);
    for (const [key, id] of changes.corrected) {
      correctedIds.add(id);
      blocks.delete(key);
    }
    const projectedBlockKeys = message?.role === 'assistant' ? [...changes.keys] : undefined;
    const removedBlock = changes.removed;
    // A replacement can rewrite any envelope, including removing parts. Rebuild only that envelope's owned range;
    // ordinary checkpoints on the newest message keep their append-only chunk path. That path extends the range to
    // the new tail, so it holds only while the range still ends there: chunks a row without an envelope appended
    // since (an interrupt's request, a step boundary) are not this message's, and a later rewrite of a range that
    // had absorbed them cut an approval's opening out of the stream while its answer stayed.
    const rewriteMessage =
      messageRange !== undefined &&
      message !== undefined &&
      (sealedSegment !== undefined ||
        messageRange !== messageSource?.messages?.at(-1) ||
        messageRange.to !== messageSource.chunks.length ||
        correctedIds.size > 0 ||
        removedBlock ||
        previous?.terminal === 'completed');
    const toolKey =
      message?.role === 'tool-input' ? JSON.stringify([row.runId, 'tool', message.toolCallId]) : undefined;
    const previousTool = toolKey === undefined ? undefined : blocks.get(toolKey);
    if (rewriteMessage) {
      for (const key of messageRange.blockKeys ?? []) {
        blocks.delete(key);
      }
      for (const key of projectedBlockKeys ?? []) {
        blocks.delete(key);
      }
      if (toolKey !== undefined) {
        blocks.delete(toolKey);
      }
    }
    const chunks = projectAgentHostEvent(row, blocks);
    const explicitOutput =
      message?.role === 'tool-output'
        ? projectAgentHostEvent(row).find(
            (chunk) => chunk.type === 'tool-output-available' || chunk.type === 'tool-output-error',
          )
        : undefined;
    const toolOutput =
      explicitOutput === undefined
        ? undefined
        : {
            toolCallId: explicitOutput.toolCallId,
            toolMetadata: explicitOutput.toolMetadata,
          };
    if (rewriteMessage && toolKey !== undefined && previousTool?.closed) {
      // A corrected input precedes its already projected output; it cannot reopen that settled live block.
      blocks.set(toolKey, previousTool);
    }
    /* Only a completed run never reopens. A failed or cancelled one may resume, continuing its open checkpoint blocks
     * and replaying envelopes of messages it already projected, which its closed blocks dedupe. */
    if (row.type === 'run.lifecycle' && row.state === 'completed') {
      const prefix = `[${JSON.stringify(row.runId)},`;
      for (const key of blocks.keys()) {
        if (key.startsWith(prefix)) {
          blocks.delete(key);
        }
      }
    }
    const appended = appendedId(row);
    const projectedUser = projectAgentHostUserTurn(row);
    const user =
      projectedUser !== undefined && (previous?.user === undefined || previous.user.id === projectedUser.id)
        ? projectedUser
        : undefined;
    const steering =
      previous?.user !== undefined &&
      projectedUser?.id.startsWith('steer:') === true &&
      previous.user.id !== projectedUser.id
        ? projectedUser
        : undefined;
    const terminal =
      row.type === 'run.lifecycle' && (row.state === 'completed' || row.state === 'failed' || row.state === 'cancelled')
        ? row.state
        : undefined;
    if (
      chunks.length === 0 &&
      !rewriteMessage &&
      user === undefined &&
      steering === undefined &&
      appended === undefined &&
      previous !== undefined &&
      (row.type !== 'run.lifecycle' || terminal === previous.terminal)
    ) {
      continue;
    }
    if (
      chunks.length === 0 &&
      !rewriteMessage &&
      user === undefined &&
      steering === undefined &&
      terminal === undefined &&
      row.type !== 'run.lifecycle'
    ) {
      continue;
    }
    const admittedAt =
      previous?.admittedAt ??
      (lastAdmittedAt !== undefined && row.recordedAt < lastAdmittedAt ? lastAdmittedAt : row.recordedAt);
    if (previous === undefined) {
      lastAdmittedAt = admittedAt;
    }
    const segmentId = steering === undefined ? previous?.segmentId : `${row.runId}:${steering.id}`;
    const segments =
      steering === undefined
        ? user === undefined
          ? previous?.segments
          : previous?.segments?.map((segment, index) => (index === 0 ? { ...segment, user } : segment))
        : [
            ...(previous?.segments ?? []),
            {
              user: previous?.steering ?? previous?.user,
              // The steering input ends the sealed answer's work, as a terminal row ends a run's.
              chunks: [...chunksOf(previous?.chunks), endedChunk(Date.parse(row.recordedAt))],
              providerIds: previous?.providerIds,
              messages: previous?.messages,
            },
          ];
    const initialChunks =
      sealedSegment?.chunks ??
      (steering === undefined
        ? reopened
          ? [...chunksOf(previous.chunks).filter((chunk) => !terminalChunks.has(chunk.type)), reopenedChunk]
          : (previous?.chunks ?? [])
        : [
            {
              type: 'start',
              messageId: segmentId,
              messageMetadata: { createdAt: Date.parse(row.recordedAt) },
            } satisfies UIMessageChunk,
          ]);
    const providerId =
      row.type === 'message.appended' ? row.message.id : legacyStoredIdSchema.safeParse(projectedUser?.id).data;
    views ??= { ...previousViews };
    const { terminal: _terminal, withdrawn: _withdrawn, ...prior } = previous ?? {};
    const finalState = row.type === 'run.lifecycle' ? terminal : previous?.terminal;
    const withdrawn =
      row.type === 'run.lifecycle'
        ? terminal === 'cancelled' && row.detail?.code === turnWithdrawnCode
        : previous?.withdrawn === true;
    const rewrittenPrefix = rewriteMessage ? [...chunksOf(initialChunks)] : undefined;
    const correctedInput =
      rewriteMessage && message.role === 'tool-input'
        ? chunks.find((chunk) => chunk.type === 'tool-input-available')
        : undefined;
    if (rewrittenPrefix !== undefined && correctedInput !== undefined && messageRange !== undefined) {
      let metadata = correctedInput.toolMetadata;
      for (const range of messageSource?.messages ?? []) {
        if (range.from < messageRange.to || range.toolOutput?.toolCallId !== correctedInput.toolCallId) {
          continue;
        }
        const explicit = range.toolOutput.toolMetadata;
        metadata = {
          tau: {
            ...(isRecord(metadata?.['tau']) ? metadata['tau'] : {}),
            ...(isRecord(explicit?.['tau']) ? explicit['tau'] : {}),
          },
        };
        for (let index = range.from; index < range.to; index++) {
          const chunk = rewrittenPrefix[index];
          if (
            (chunk?.type === 'tool-output-available' || chunk?.type === 'tool-output-error') &&
            chunk.toolCallId === correctedInput.toolCallId
          ) {
            rewrittenPrefix[index] = { ...chunk, toolMetadata: metadata };
          }
        }
      }
      if (toolKey !== undefined && previous?.terminal === 'completed') {
        blocks.delete(toolKey);
      } else if (toolKey !== undefined && previousTool?.type === 'tool' && previousTool.closed) {
        blocks.set(toolKey, { ...previousTool, toolMetadata: metadata });
      }
    }
    const nextChunks =
      rewrittenPrefix !== undefined && messageRange !== undefined
        ? [...rewrittenPrefix.slice(0, messageRange.from), ...chunks, ...rewrittenPrefix.slice(messageRange.to)]
        : correctedIds.size === 0
          ? appendChunks(initialChunks, chunks)
          : replaceBlockChunks(initialChunks, chunks, correctedIds);
    // A steering input opens a new segment, whose ranges start over. Replacements keep the owning range and shift
    // later ranges by the exact difference, so a subsequent rewind removes only the messages it names.
    const segmentMessages = steering === undefined ? messageSource?.messages : [];
    const messages =
      messageRange !== undefined && segmentMessages !== undefined
        ? segmentMessages.map((entry) => {
            if (entry === messageRange) {
              const { toolOutput: _priorOutput, ...range } = entry;
              return {
                ...range,
                ...(toolOutput === undefined ? {} : { toolOutput }),
                to: rewriteMessage ? entry.from + chunks.length : nextChunks.length,
                ...(projectedBlockKeys === undefined ? {} : { blockKeys: projectedBlockKeys }),
              };
            }
            const offset = chunks.length - (messageRange.to - messageRange.from);
            return rewriteMessage && entry.from >= messageRange.to
              ? { ...entry, from: entry.from + offset, to: entry.to + offset }
              : entry;
          })
        : appended === undefined
          ? correctedIds.size > 0 && segmentMessages !== undefined && segmentMessages.length > 0
            ? [...segmentMessages.slice(0, -1), { ...segmentMessages.at(-1)!, to: nextChunks.length }]
            : segmentMessages
          : [
              ...(segmentMessages ?? []),
              {
                id: appended,
                ...(toolOutput === undefined ? {} : { toolOutput }),
                from: initialChunks.length,
                to: nextChunks.length,
                ...(projectedBlockKeys === undefined ? {} : { blockKeys: projectedBlockKeys }),
              },
            ];
    if (sealedSegment !== undefined && previous !== undefined) {
      views[row.runId] = {
        ...previous,
        segments: previous.segments?.map((segment) =>
          segment === sealedSegment ? { ...segment, chunks: nextChunks, messages } : segment,
        ),
        streamVersion: (previous.streamVersion ?? 0) + 1,
      };
      continue;
    }
    views[row.runId] = {
      ...prior,
      admittedAt,
      ...(row.type === 'run.lifecycle' ? { lifecycleAt: row.recordedAt } : {}),
      chunks: nextChunks,
      ...(messages === undefined ? {} : { messages }),
      ...(correctedIds.size === 0 && !rewriteMessage ? {} : { streamVersion: (previous?.streamVersion ?? 0) + 1 }),
      ...(previous?.user === undefined && user === undefined ? {} : { user: user ?? previous?.user }),
      ...(segments === undefined ? {} : { segments }),
      ...(steering === undefined ? {} : { steering, segmentId }),
      ...(providerId === undefined || previous?.providerIds?.includes(providerId)
        ? {}
        : {
            providerIds: [...(steering === undefined ? (previous?.providerIds ?? []) : []), providerId],
          }),
      ...(finalState === undefined ? {} : { terminal: finalState }),
      ...(withdrawn ? { withdrawn: true } : {}),
    };
  }
  for (const [runId, blocks] of blockMaps) {
    if (blocks.size === 0) {
      // oxlint-disable-next-line typescript/no-dynamic-delete -- This batch owns the outer record.
      delete nextBlocks[runId];
    } else {
      nextBlocks[runId] = Object.fromEntries(blocks);
    }
  }
  return { views: views ?? previousViews, blocks: nextBlocks };
};

const copyBlocks = (blocks: Readonly<Record<string, Block>>): AgentHostLiveBlocks => new Map(Object.entries(blocks));

/** A block whose checkpoint row was folded and that no delta of the current subscription anchored (D6, `DurableView`). */
const isDurableView = (block: Block): boolean =>
  block.type !== 'tool' && !block.closed && block.checkpointed === true && block.anchored !== true;

/**
 * Project one live event the attachment's filter passed, and keep the block's anchoring (D6): a start anchors its block
 * unless the block is in the durable view, where it changes nothing; a delta at offset 0 anchors it, and for a block in
 * the durable view it replaces what the block shows with its content (R1). A replacement's chunks start with the
 * block's start and name the block's id in `replaced`.
 */
const projectAnchored = (
  event: AgentLiveEvent,
  blocks: AgentHostLiveBlocks,
): Readonly<{ chunks: readonly UIMessageChunk[]; replaced?: string }> => {
  if (!event.type.startsWith('text-') && !event.type.startsWith('thinking-')) {
    return { chunks: projectAgentHostLiveEvent(event, blocks) };
  }
  const key = JSON.stringify([event.runId, event.messageId, event.contentIndex]);
  const before = blocks.get(key);
  const durableView = before !== undefined && isDurableView(before);
  const starts = event.type === 'text-start' || event.type === 'thinking-start';
  if (starts && durableView) {
    return { chunks: [] };
  }
  const atZero = (event.type === 'text-delta' || event.type === 'thinking-delta') && event.offset === 0;
  const replacing = durableView && atZero;
  if (replacing) {
    blocks.set(key, { ...before, content: '' });
  }
  const chunks = projectAgentHostLiveEvent(event, blocks);
  const after = blocks.get(key);
  if (after !== undefined && after.type !== 'tool' && !after.closed && (atZero || starts)) {
    blocks.set(key, { ...after, anchored: true });
  }
  if (!replacing || after === undefined || after.type === 'tool') {
    return { chunks };
  }
  /* Rebuilt from the block's record, so the part keeps its phase, or its title and start time. */
  const id = `${event.messageId}:${after.type}:${event.contentIndex}`;
  return { chunks: liveBlockChunks(after, id, after.content), replaced: id };
};

/** Apply a durable row to the ephemeral watch too, deduping it against live block offsets. */
const foldLiveRow = (
  live: NonNullable<ChatProjection['live']>,
  row: PresentationEvent,
): NonNullable<ChatProjection['live']> => {
  if (row.runId !== live.runId) {
    return live;
  }
  const blocks = copyBlocks(live.blocks);
  const chunks = projectAgentHostEvent(row, blocks);
  // A reopened run has not ended: the watch replays these chunks, so it states that, as the run's view does.
  const isEnding = (chunk: UIMessageChunk): boolean => terminalChunks.has(chunk.type) || isEndedChunk(chunk);
  const reopens =
    row.type === 'run.lifecycle' &&
    row.state === 'running' &&
    // A run's ending is its last two chunks at most: the end time, then its terminal chunk.
    [...chunksSince(live.chunks, Math.max(0, live.chunks.length - 2))].some((chunk) => isEnding(chunk));
  return {
    runId: live.runId,
    chunks: appendChunks(live.chunks, reopens ? [reopenedChunk, ...chunks] : chunks),
    blocks: Object.fromEntries(blocks),
  };
};

/** Rebase ephemeral preview onto captured authority using content compatibility, never arrival order. */
const reconcileCapturedLive = (previous: ChatProjection, captured: ChatProjection): ChatProjection['live'] => {
  const { live } = previous;
  if (
    live === undefined ||
    previous.ledger.position.sourceGeneration !== captured.ledger.position.sourceGeneration ||
    captured.ledger.runs[live.runId] === undefined ||
    endedLifecycles.has(captured.ledger.runs[live.runId]!.lifecycle)
  ) {
    return undefined;
  }
  const { runId } = live;
  const view = captured.views[runId];
  if (view === undefined || view.retired === true) {
    return undefined;
  }
  const blocks = copyBlocks(captured.blocks[runId] ?? {});
  const grouped = (chunks: ProjectedChunks | undefined): Map<string, UIMessageChunk[]> => {
    const groups = new Map<string, UIMessageChunk[]>();
    for (const chunk of chunksSince(chunks ?? [])) {
      const id = 'toolCallId' in chunk ? `tool:${chunk.toolCallId}` : 'id' in chunk ? `block:${chunk.id}` : undefined;
      if (id !== undefined) {
        const group = groups.get(id) ?? [];
        group.push(chunk);
        groups.set(id, group);
      }
    }
    return groups;
  };
  const liveChunks = grouped(live.chunks);
  const oldChunks = grouped(previous.views[runId]?.chunks);
  const capturedChunks = grouped(view.chunks);
  const ownsMessage = (owner: RunView | undefined, id: string): boolean =>
    owner?.messages?.some((message) => message.id === id) === true ||
    owner?.segments?.some((segment) => segment.messages?.some((message) => message.id === id)) === true;
  const extra: UIMessageChunk[] = [];
  /* Anchored blocks the captured checkpoint is ahead of: they keep what they show (D6, outcome a). */
  const kept: UIMessageChunk[] = [];
  const keptIds = new Set<string>();
  /* An open block the replay keeps anchored: the overlay carries its anchor even when the replay adds no chunk. */
  let anchoredOpen = false;
  for (const [key, current] of Object.entries(live.blocks)) {
    const prior = previous.blocks[runId]?.[key];
    const durable = blocks.get(key);
    const identity: unknown = JSON.parse(key);
    if (!Array.isArray(identity) || typeof identity[1] !== 'string') {
      continue;
    }
    if (current.type === 'tool') {
      const callId: unknown = identity[2];
      if (typeof callId !== 'string') {
        continue;
      }
      const group = liveChunks.get(`tool:${callId}`) ?? [];
      if (durable === undefined && prior === undefined) {
        extra.push(...group);
        blocks.set(key, { ...current });
      } else if (durable?.type === 'tool' && !durable.closed && durable.input === 'available') {
        const before = oldChunks.get(`tool:${callId}`)?.findLast((chunk) => chunk.type === 'tool-input-available');
        const after = capturedChunks.get(`tool:${callId}`)?.findLast((chunk) => chunk.type === 'tool-input-available');
        // A retained output preview is meaningful only for the same authoritative input.
        if (
          before !== undefined &&
          after !== undefined &&
          JSON.stringify(before.input) === JSON.stringify(after.input)
        ) {
          const output = group.findLast(
            (chunk) => chunk.type === 'tool-output-available' || chunk.type === 'tool-output-error',
          );
          if (output !== undefined) {
            extra.push(output);
          }
        }
      }
      continue;
    }
    const messageId = messageIdSchema.safeParse(identity[1]).data;
    const contentIndex: unknown = identity[2];
    if (messageId === undefined || typeof contentIndex !== 'number') {
      continue;
    }
    if (
      current.anchored === true &&
      !current.closed &&
      durable?.type === current.type &&
      !durable.closed &&
      durable.content !== current.content &&
      durable.content.startsWith(current.content)
    ) {
      const id = `${messageId}:${current.type}:${contentIndex}`;
      /* The captured checkpoint's rest fact holds for the text kept: the host stopped writing there (R1). */
      const record = {
        ...current,
        checkpointed: true,
        ...(durable.type === 'text' ? { resting: durable.resting } : {}),
      };
      kept.push(...liveBlockChunks(record, id, current.content));
      keptIds.add(id);
      blocks.set(key, record);
      continue;
    }
    if (durable === undefined) {
      /* A durable message drops a block it never held, unless it is still a checkpoint: an open block of it means
       * the stream continues past it, so later blocks are not durable yet (T2, rebase on a rewrite). */
      const keyPrefix = JSON.stringify([runId, messageId]).slice(0, -1) + ',';
      const checkpointed = [...blocks].some(
        ([other, block]) => other.startsWith(keyPrefix) && block.type !== 'tool' && !block.closed,
      );
      if (
        prior !== undefined ||
        (!checkpointed && (ownsMessage(previous.views[runId], messageId) || ownsMessage(view, messageId)))
      ) {
        continue;
      }
    } else if (
      durable.type !== current.type ||
      durable.closed ||
      !current.content.startsWith(durable.content) ||
      (prior !== undefined && (prior.type !== durable.type || !durable.content.startsWith(prior.content)))
    ) {
      continue;
    }
    const identityFields = { runId: storedRunIdSchema.parse(runId), messageId, contentIndex };
    extra.push(
      ...projectAgentHostLiveEvent(
        current.type === 'text'
          ? { type: 'text-start', ...identityFields, phase: current.phase }
          : {
              type: 'thinking-start',
              ...identityFields,
              timestamp: current.startedAtMs,
              reasoningSummary: current.reasoningSummary,
            },
        blocks,
      ),
    );
    extra.push(
      ...projectAgentHostLiveEvent(
        {
          type: current.type === 'text' ? 'text-delta' : 'thinking-delta',
          ...identityFields,
          delta: current.content,
          offset: 0,
          ...(current.type === 'text' ? { phase: current.phase } : { reasoningSummary: current.reasoningSummary }),
        },
        blocks,
      ),
    );
    /* The replay rebuilt the block's text; its anchoring and checkpoint mark are the live block's (D6). */
    const replayed = blocks.get(key);
    if (replayed !== undefined && replayed.type !== 'tool') {
      anchoredOpen ||= current.anchored === true && !current.closed;
      blocks.set(key, {
        ...replayed,
        ...(current.anchored === true ? { anchored: true } : {}),
        ...(current.checkpointed === true || durable?.checkpointed === true ? { checkpointed: true } : {}),
      });
    }
    if (current.closed) {
      const ending = liveChunks
        .get(`block:${messageId}:${current.type}:${contentIndex}`)
        ?.findLast((chunk) => chunk.type === 'text-end' || chunk.type === 'reasoning-end');
      if (ending !== undefined) {
        extra.push(ending);
      }
      blocks.set(key, { ...current });
    }
  }
  return extra.length === 0 && kept.length === 0 && !anchoredOpen
    ? undefined
    : {
        runId,
        chunks: appendChunks(kept.length === 0 ? view.chunks : replaceBlockChunks(view.chunks, kept, keptIds), extra),
        blocks: Object.fromEntries(blocks),
      };
};

/** This device's pull answer, which no read of the log replaces (`ChatProjection.pulls`, round 27). */
const pullsOf = ({ pulls }: ChatProjection): Partial<Pick<ChatProjection, 'pulls'>> =>
  pulls === undefined ? {} : { pulls };

/**
 * The projection's reducer: total, and it never throws (RB1).
 *
 * @param state - The projection before the event.
 * @param event - One read's answer, or a reset.
 * @returns The projection after it, and what its reader must do next.
 * @public
 */
export const reduceChatProjection = (state: ChatProjection, event: ChatProjectionEvent): ProjectionStep => {
  if (event.type === 'catch-up') {
    if (state.ledger !== event.base.ledger || state.resetVersion !== event.base.resetVersion) {
      return { state, emit: { type: 'stale' } };
    }
    const { remote: _remote, live: _live, pulls: _pulls, ...captured } = event.projection;
    const live = reconcileCapturedLive(state, event.projection);
    const runId = state.live?.runId;
    const view = runId === undefined ? undefined : captured.views[runId];
    const views =
      runId === undefined || view === undefined
        ? captured.views
        : {
            ...captured.views,
            [runId]: { ...view, streamVersion: (state.views[runId]?.streamVersion ?? 0) + 1 },
          };
    return {
      state: {
        ...captured,
        views,
        resetVersion: state.resetVersion,
        ...(state.remote === undefined ? {} : { remote: state.remote }),
        ...(live === undefined ? {} : { live }),
        ...pullsOf(state),
      },
    };
  }
  if (event.type === 'reset') {
    return {
      state: {
        ...initialChatProjection,
        resetVersion: state.resetVersion + 1,
        ...pullsOf(state),
      },
    };
  }
  if (event.type === 'pulls') {
    return { state: (state.pulls ?? true) === event.pulls ? state : { ...state, pulls: event.pulls } };
  }
  if (event.type === 'remote') {
    const sorted = event.segments.toSorted(compareSegmentDeviceIds);
    const signatures = signaturesOf(sorted);
    const digest = JSON.stringify(signatures);
    if (digest === state.remote?.digest) {
      return { state };
    }
    /* Each segment is parsed once, for the merged views and for the runs another device has not settled (XD3): not
     * again while its bytes stay the same, and only its new rows when it grew, as the agent host's appender does. */
    const known = state.remote === undefined ? undefined : segmentParses.get(state.remote);
    const parses = new Map<string, KeptParse>();
    const parsed: ParsedLogSegment[] = sorted.map(({ deviceId, bytes, receivedAt, pulledQuiet }, index) => {
      const key = signatureKey(signatures[index]!);
      const prior = known?.get(deviceId);
      /* The same signature is the same bytes, though a read may hand them over as a new array. */
      const parse = prior?.key === key ? prior.parse : parseSegmentFrom(prior?.parse, bytes);
      parses.set(deviceId, { key, parse });
      return {
        deviceId,
        events: parse.events,
        ...(receivedAt === undefined ? {} : { receivedAt }),
        ...(pulledQuiet === undefined ? {} : { pulledQuiet }),
      };
    });
    const { views } = foldRunViews(mergeSegmentRows(parsed), {}, {});
    const unsettled = unsettledParsedRuns(parsed, event.at);
    const remote = { digest, views, ...(unsettled.length === 0 ? {} : { unsettled }) };
    segmentParses.set(remote, parses);
    return { state: { ...state, remote } };
  }
  if (event.type === 'live') {
    const { runId } = event.event;
    const lifecycle = state.ledger.runs[runId]?.lifecycle;
    if (lifecycle === undefined || endedLifecycles.has(lifecycle)) {
      return { state };
    }
    const prior = state.live?.runId === runId ? state.live : undefined;
    const blocks = copyBlocks(prior?.blocks ?? state.blocks[runId] ?? {});
    const { chunks, replaced } = projectAnchored(event.event, blocks);
    const view = state.views[runId];
    const previousChunks = prior?.chunks ?? view?.chunks ?? [];
    const ending = event.event.type === 'text-end' || event.event.type === 'thinking-end' ? event.event : undefined;
    const priorBlock =
      ending === undefined
        ? undefined
        : (prior?.blocks ?? state.blocks[runId])?.[JSON.stringify([runId, ending.messageId, ending.contentIndex])];
    const corrected =
      ending !== undefined && priorBlock !== undefined && !ending.content.startsWith(priorBlock.content);
    let liveChunks =
      replaced === undefined
        ? appendChunks(previousChunks, chunks)
        : replaceBlockChunks(previousChunks, chunks, new Set([replaced]));
    if (corrected) {
      const kind = ending.type === 'text-end' ? 'text' : 'reasoning';
      const id = `${ending.messageId}:${ending.type === 'text-end' ? 'text' : 'thinking'}:${ending.contentIndex}`;
      liveChunks = replaceBlockChunks(
        previousChunks,
        [
          { type: kind === 'text' ? 'text-start' : 'reasoning-start', id },
          { type: kind === 'text' ? 'text-delta' : 'reasoning-delta', id, delta: ending.content },
          ...chunks,
        ],
        new Set([id]),
      );
    }
    return {
      state: {
        ...state,
        ...((corrected || replaced !== undefined) && view !== undefined
          ? { views: { ...state.views, [runId]: { ...view, streamVersion: (view.streamVersion ?? 0) + 1 } } }
          : {}),
        live: {
          runId,
          chunks: liveChunks,
          blocks: Object.fromEntries(blocks),
        },
      },
    };
  }
  if (event.type === 'unanchor-live') {
    const { live } = state;
    if (live === undefined || !Object.values(live.blocks).some((block) => block.type !== 'tool' && block.anchored)) {
      return { state };
    }
    const blocks = Object.fromEntries(
      Object.entries(live.blocks).map(([key, block]): [string, Block] => {
        if (block.type === 'tool' || block.anchored !== true) {
          return [key, block];
        }
        const { anchored: _anchored, ...unanchored } = block;
        return [key, unanchored];
      }),
    );
    return { state: { ...state, live: { ...live, blocks } } };
  }
  if (event.type === 'clear-live') {
    if (state.live?.runId !== event.runId) {
      return { state };
    }
    const { live: _live, ...durable } = state;
    const view = state.views[event.runId];
    return {
      state: {
        ...durable,
        ...(view === undefined
          ? {}
          : { views: { ...state.views, [event.runId]: { ...view, streamVersion: (view.streamVersion ?? 0) + 1 } } }),
      },
    };
  }
  /* Any batch states where the log ends, even one this projection already holds or cannot fold yet. */
  const endCursor =
    event.answer.status === 'batch' ? Math.max(state.endCursor, event.answer.endCursor) : state.endCursor;
  const held = endCursor === state.endCursor ? state : { ...state, endCursor };
  const answer = event.type === 'facts' ? event.answer : fromCursor(event.answer, state.ledger.position.cursor);
  if (answer === undefined) {
    return { state: held };
  }
  const fold =
    'facts' in answer ? foldProjectionFacts({ ledger: state.ledger, answer }) : foldReadAnswer(state.ledger, answer);
  switch (fold.kind) {
    case 'folded': {
      if (fold.ledger === state.ledger || answer.status !== 'batch') {
        return { state: held };
      }
      let open: Record<string, OpenToolCall> | undefined;
      let { views } = state;
      /* ponytail: O(open blocks) per batch; a persistent map only if a run keeps hundreds open. */
      let { failure, attentionRow } = state;
      const parsedRows: readonly PresentationEvent[] =
        'facts' in answer
          ? fold.semanticRowIndices.flatMap((index): KnownProjectionEvent[] => {
              const fact = answer.facts[index];
              return fact?.classification === 'known' ? [{ ...fact.row, ...fact.effect }] : [];
            })
          : fold.semanticRowIndices.flatMap((index) => {
              const parsed = agentLogEventSchema.safeParse(answer.events[index]);
              return parsed.success ? [parsed.data] : [];
            });
      for (const row of parsedRows) {
        open = applyToolRow(open ?? { ...state.openTools }, row);
        failure = applyFailureRow(failure, row);
        attentionRow = attentionKeyOf(row) ?? attentionRow;
      }
      const rendered = foldRunViews(parsedRows, views, state.blocks);
      views = rendered.views;
      let live = parsedRows.some(
        (row) =>
          (row.type === 'run.lifecycle' && row.state === 'admitted' && row.runId !== state.live?.runId) ||
          (row.type === 'message.appended' && row.message.role === 'user' && row.message.id.startsWith('steer:')),
      )
        ? undefined
        : state.live;
      /* A rewrite in the batch rebases the overlay onto the rewritten durable chunks, as a catch-up does: content
       * streamed past the last checkpoint stays, and later deltas continue it (I-3). */
      let rebase = false;
      for (const row of parsedRows) {
        if (live !== undefined) {
          const currentLive = live;
          const message =
            row.runId === currentLive.runId
              ? row.type === 'message.appended'
                ? row.message
                : row.type === 'message.envelope-replaced'
                  ? row.replacement
                  : undefined
              : undefined;
          const liveBlocks = new Map(Object.entries(currentLive.blocks));
          const keyPrefix =
            message === undefined ? undefined : JSON.stringify([row.runId, message.id]).slice(0, -1) + ',';
          const previousKeys =
            keyPrefix === undefined ? [] : [...liveBlocks.keys()].filter((key) => key.startsWith(keyPrefix));
          const changes = assistantBlockChanges(row, liveBlocks, previousKeys);
          const replaced =
            changes.corrected.size > 0 ||
            changes.removed ||
            (views[currentLive.runId]?.streamVersion ?? 0) !== (state.views[currentLive.runId]?.streamVersion ?? 0);
          if (replaced) {
            const view = views[row.runId];
            if (view !== undefined) {
              views = { ...views, [row.runId]: { ...view, streamVersion: (view.streamVersion ?? 0) + 1 } };
            }
            live = undefined;
            rebase = true;
          } else {
            live = foldLiveRow(live, row);
          }
        }
      }
      if (rebase) {
        live = reconcileCapturedLive(state, { ...state, ledger: fold.ledger, views, blocks: rendered.blocks });
      }
      return {
        state: {
          resetVersion: state.resetVersion,
          ledger: fold.ledger,
          sourceHealth: 'sourceHealth' in answer ? answer.sourceHealth : state.sourceHealth,
          openTools: open ?? state.openTools,
          views,
          blocks: rendered.blocks,
          ...(live === undefined ? {} : { live }),
          ...(state.remote === undefined ? {} : { remote: state.remote }),
          endCursor,
          ...(failure === undefined ? {} : { failure }),
          ...(attentionRow === undefined ? {} : { attentionRow }),
          ...(state.fault === undefined ? {} : { fault: state.fault }),
          ...pullsOf(state),
        },
      };
    }
    case 'stale': {
      return { state: held, emit: { type: 'stale' } };
    }
    case 'reset': {
      return {
        state: {
          ...initialChatProjection,
          resetVersion: state.resetVersion + 1,
          ...pullsOf(state),
        },
        emit: { type: 'reread' },
      };
    }
    case 'refused': {
      /* `owner-fenced` keeps the state: the reader reconnects to the newer owner (§5.5). */
      return fold.reason === 'unreadable' ? { state: { ...held, fault: 'unreadable' } } : { state: held };
    }
  }
};

/**
 * The projection as an actor: `@xstate.init` and every foreign event change nothing (L1 N13, MC-R20).
 *
 * @public
 */
export const chatProjectionLogic = createLogic<
  ChatProjection,
  unknown,
  ChatProjectionEvent | Readonly<{ type: string }>,
  undefined,
  ChatProjectionEmitted
>({
  id: 'chatProjection',
  context: initialChatProjection,
  run: ({ context, event }, enq) => {
    if (
      event.type !== 'batch' &&
      event.type !== 'facts' &&
      event.type !== 'catch-up' &&
      event.type !== 'reset' &&
      event.type !== 'remote' &&
      event.type !== 'pulls' &&
      event.type !== 'live' &&
      event.type !== 'clear-live' &&
      event.type !== 'unanchor-live'
    ) {
      return undefined;
    }
    const step = reduceChatProjection(context, event as ChatProjectionEvent);
    if (step.emit !== undefined) {
      enq.emit(step.emit);
    }
    return step.state === context ? undefined : { context: step.state };
  },
});

// ---------------------------------------------------------------------------
// Selects
// ---------------------------------------------------------------------------

/** The chat's current run: the run of its last lifecycle row. @public */
export const selectCurrentRun = (
  projection: ChatProjection,
): (Readonly<{ runId: StoredRunId }> & ChatLedger['runs'][string]) | undefined => {
  const runId = projection.ledger.currentRunId;
  const run = runId === undefined ? undefined : projection.ledger.runs[runId];
  return runId === undefined || run === undefined ? undefined : { runId, ...run };
};

/** Unsettled runs in other devices' segments that are not this device's own runs read back. */
const foreignUnsettledRuns = (projection: ChatProjection): readonly ForeignRun[] =>
  (projection.remote?.unsettled ?? []).filter((run) => projection.ledger.runs[run.runId] === undefined);

/**
 * The run another device is running on this chat now, if any (XD3): unsettled in that device's synced segment, not
 * this device's own run, and not abandoned at `now` (`foreignRunStanding`), read with whether this device can pull the
 * chat as its last pull answered (`projection.pulls`, round 27), as the host's fence reads it. The host refuses a new
 * run while it holds; it is gone once sync brings its settlement, once pulls found its segment as it is for more than
 * the staleness bound, or once it awaits pulls this device was refused.
 *
 * @param projection - The chat's projection.
 * @param now - This device's time, in epoch milliseconds.
 * @returns The run, or `undefined`.
 * @public
 */
export const selectRunElsewhere = (projection: ChatProjection, now: number): ForeignRun | undefined =>
  liveForeignRun(foreignUnsettledRuns(projection), now, { pulls: projection.pulls ?? true });

/**
 * Whether another device's run on this chat awaits pulls of the remote (XD3, rounds 18 and 19): quiet here a while
 * (`foreignRunAskPullMilliseconds`), with no pulls yet that show it stayed quiet there for the staleness bound
 * (`foreignRunStanding`). Only pulls change that, so a reader asks for them. Read as though this device can pull, as the
 * host decides when to ask (round 27): a refused ask is asked again, and its answer (`projection.pulls`) decides
 * whether the run still holds the chat.
 *
 * @param projection - The chat's projection.
 * @param now - This device's time, in epoch milliseconds.
 * @returns `true` while such a run holds the chat.
 * @public
 */
export const selectRunElsewhereAwaitsPull = (projection: ChatProjection, now: number): boolean =>
  foreignUnsettledRuns(projection).some((run) => foreignRunStanding(run, now).awaitsPull);

/**
 * When a foreign run's standing next changes with the clock alone, if it can (XD3): the earliest moment an unsettled
 * foreign run has been quiet here long enough to start awaiting pulls (`foreignRunStanding`). No store announces that
 * moment, so a reader arms one timeout for it; `undefined` means only new segment bytes or a pull record can change it.
 *
 * @param projection - The chat's projection.
 * @param now - This device's time, in epoch milliseconds.
 * @returns The epoch milliseconds of the next change, or `undefined`.
 * @public
 */
export const selectRunElsewhereChangesAt = (projection: ChatProjection, now: number): number | undefined => {
  let soonest: number | undefined;
  for (const run of foreignUnsettledRuns(projection)) {
    const at = foreignRunStanding(run, now).changesAt;
    if (at !== undefined && (soonest === undefined || at < soonest)) {
      soonest = at;
    }
  }
  return soonest;
};

/** The longest delay one `setTimeout` holds: a longer one fires at once. */
const longestTimerMilliseconds = 2_147_483_647;

/**
 * How long a reader of `selectRunElsewhere` waits before it reads again (XD3): until the answer next changes with the
 * clock (`selectRunElsewhereChangesAt`), never longer than one timer can wait, and `undefined` when only new segment
 * bytes can change it. A foreign clock far ahead of this one then re-arms once a timer's span instead of spinning.
 *
 * @param projection - The chat's projection.
 * @param now - This device's time, in epoch milliseconds.
 * @returns The delay in milliseconds, or `undefined`.
 * @public
 */
export const selectRunElsewhereRecheckDelay = (projection: ChatProjection, now: number): number | undefined => {
  const changesAt = selectRunElsewhereChangesAt(projection, now);
  return changesAt === undefined ? undefined : Math.min(Math.max(0, changesAt - now), longestTimerMilliseconds);
};

/** Framing that can exist even when no assistant content reached the person. */
const nonOutputChunkTypes: ReadonlySet<string> = new Set([
  'start',
  'start-step',
  'finish-step',
  'finish',
  'abort',
  'message-metadata',
  'data-acp-session',
  'data-acp-activity',
]);

/**
 * Whether a run's own stream carried anything the person could read: text, reasoning, a tool or data beyond framing.
 *
 * @param view - The run's projected view.
 * @returns `true` once any output chunk is present.
 * @public
 */
export const runViewHasOutput = (view: RunView): boolean =>
  [...chunksSince(view.chunks)].some((chunk) => !nonOutputChunkTypes.has(chunk.type)) ||
  (view.segments?.length ?? 0) > 0;

/**
 * Whether a run is withdrawn from the transcript: the person stopped it before anything came back and before the
 * agent kept its turn, and asked for the request back (`TURN_WITHDRAWN`, written by the host, so every page and
 * device agrees). Any other cancellation (a steer, a closed project, a Stop of a kept turn) keeps the request where
 * it is. A run that produced output keeps its place.
 *
 * @param view - The run's projected view.
 * @returns `true` when the run's request is not shown.
 * @public
 */
export const isRetractedRun = (view: RunView): boolean =>
  view.withdrawn === true && view.user !== undefined && view.steering === undefined && !runViewHasOutput(view);

/**
 * Ordered run sources for the one SDK transcript, with the own log winning a duplicate run id. A retracted run
 * ({@link isRetractedRun}) is left out unless `withRetracted` asks for every request the log holds.
 *
 * @public
 */
export const selectTranscriptSource = (
  projection: TranscriptProjection,
  { withRetracted = false }: Readonly<{ withRetracted?: boolean }> = {},
): ReadonlyArray<RunView & { readonly runId: StoredRunId }> => {
  const remote = projection.remote?.views;
  const cache = withRetracted ? transcriptSourcesWithRetracted : transcriptSources;
  const known = cache.get(projection.views);
  if (known !== undefined && known.remote === remote) {
    return known.runs;
  }
  const runs = Object.entries({ ...remote, ...projection.views })
    .filter(([, view]) => view.retired !== true && (withRetracted || !isRetractedRun(view)))
    .map(([runId, view]) => ({ runId: storedRunIdSchema.parse(runId), ...view }))
    .toSorted((left, right) => left.admittedAt.localeCompare(right.admittedAt));
  cache.set(projection.views, { remote, runs });
  return runs;
};

const displayedTurnTerminals = new WeakMap<TranscriptProjection, ReadonlyMap<string, RunView['terminal']>>();

/**
 * How the run behind each displayed turn ended, keyed by the user message that starts the turn in the transcript.
 *
 * A turn starts at its run's request or, once the person steered the run, at the steering input, whose segment is the
 * run's last; both this device's runs and other devices' are read, as the transcript draws them. A segment a steering
 * input sealed ended by being steered, not stopped, and has no entry. The map is built once per projection.
 *
 * @param projection - The chat's projection.
 * @returns `completed`, `failed` or `cancelled` per starting user message; a run still open maps to `undefined`.
 * @public
 */
export const selectDisplayedTurnTerminals = (
  projection: TranscriptProjection,
): ReadonlyMap<string, RunView['terminal']> => {
  const cached = displayedTurnTerminals.get(projection);
  if (cached !== undefined) {
    return cached;
  }

  const terminals = new Map<string, RunView['terminal']>();
  for (const run of selectTranscriptSource(projection)) {
    const start = run.steering ?? run.user;
    if (start !== undefined) {
      terminals.set(start.id, run.terminal);
    }
  }

  displayedTurnTerminals.set(projection, terminals);
  return terminals;
};

/** What the transcript is folded from: this device's views and live overlay, and other devices' views. @public */
export type TranscriptProjection = Pick<ChatProjection, 'views' | 'remote' | 'live'>;

/** Run order, memoised on the identity of the views it was sorted from. */
type TranscriptSources = WeakMap<
  ChatProjection['views'],
  Readonly<{ remote: ChatProjection['views'] | undefined; runs: ReturnType<typeof selectTranscriptSource> }>
>;
const transcriptSources: TranscriptSources = new WeakMap();
/** The same order with retracted runs kept, for the readers that ask for every request the log holds. */
const transcriptSourcesWithRetracted: TranscriptSources = new WeakMap();

/**
 * Report the tool outputs a reduction settled before their input (WP6, R8): a recurrence of the producer the fold
 * guards against. The reporter loads with the first such fold, off Home's critical path; a report that cannot be
 * loaded or sent never disturbs the transcript.
 */
const reportSettledWithoutInput = async (message: MyUIMessage | undefined, count: number): Promise<void> => {
  try {
    const { reportToolOutputBeforeInput } = await loadCode(async () => import('#lib/chat-fold-reporting.js'), {
      optional: true,
    });
    await reportToolOutputBeforeInput(message, count);
  } catch {
    // Reporting is best effort: the call is already shown as failed.
  }
};

/** Each chunks value's reduction; an appended value continues the reduction of the value it extends. */
const reductions = new WeakMap<ProjectedChunks, ChunkReduction>();

const reductionOf = (chunks: ProjectedChunks): ChunkReduction => {
  const known = reductions.get(chunks);
  if (known !== undefined) {
    return known;
  }
  let base: ChunkReduction | undefined;
  for (let ancestor = extensions.get(chunks); ancestor !== undefined; ancestor = extensions.get(ancestor)) {
    base = reductions.get(ancestor);
    if (base !== undefined) {
      break;
    }
  }
  const reduction = reduceChunks(chunksSince(chunks, base?.length ?? 0), base);
  reductions.set(chunks, reduction);
  const settledWithoutInput = reduction.settledWithoutInput - (base?.settledWithoutInput ?? 0);
  if (settledWithoutInput > 0) {
    void reportSettledWithoutInput(reduction.message, settledWithoutInput);
  }
  /* A reduced value is where a later walk stops, so its own ancestors (and their reductions) can be collected: a long
   * live run otherwise held every displayed snapshot of its answer until the overlay cleared. */
  extensions.delete(chunks);
  return reduction;
};

const finalizedMessages = new WeakMap<MyUIMessage, Map<NonNullable<RunView['terminal']>, MyUIMessage>>();

/** Tau's rule at a terminal row, which the SDK does not know: an interrupted tool part is finalized (L1549–1563). */
const finalizedAt = (message: MyUIMessage, terminal: NonNullable<RunView['terminal']>): MyUIMessage => {
  let finalized = finalizedMessages.get(message);
  if (finalized === undefined) {
    finalized = new Map();
    finalizedMessages.set(message, finalized);
  }
  const previous = finalized.get(terminal);
  if (previous !== undefined) {
    return previous;
  }
  const cause = terminal === 'completed' ? 'success' : terminal === 'cancelled' ? 'user_stop' : 'error';
  const result = finalizeInterruptedToolParts([message], undefined, cause)[0]!;
  finalized.set(terminal, result);
  return result;
};

const equalValue = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) {
    return true;
  }
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) {
    return false;
  }
  const leftEntries = Object.entries(left);
  const rightRecord = right as Readonly<Record<string, unknown>>;
  return (
    leftEntries.length === Object.keys(right).length &&
    leftEntries.every(([key, value]) => Object.hasOwn(right, key) && equalValue(value, rightRecord[key]))
  );
};

/**
 * Keep the identity of every part a new message shows unchanged, and of the message when nothing changed: a message
 * reduced from another chunks value (the live overlay retired, a rewrite reduced again) shows equal parts as new
 * objects, and a row keyed on a part must not see them as changed.
 */
const sharedWith = (previous: MyUIMessage | undefined, next: MyUIMessage): MyUIMessage => {
  if (previous === undefined || previous === next || previous.role !== next.role) {
    return next;
  }
  let same = previous.parts.length === next.parts.length && equalValue(previous.metadata, next.metadata);
  const parts = next.parts.map((part, index) => {
    const prior = previous.parts[index];
    if (prior !== undefined && (prior === part || equalValue(prior, part))) {
      return prior;
    }
    same = false;
    return part;
  });
  return same ? previous : { ...next, parts };
};

/**
 * The chat's transcript, as a pure and synchronous fold of the projection (use_skill startup latency blueprint, T2).
 *
 * Per run in admission order: each sealed segment's input and answer, then the run's input and its answer, reduced
 * from the live overlay while this device follows the run, else from the durable chunks. Tau's rules stay: an
 * interrupted tool part is finalized at a terminal row, an answer with no parts is shown only after an input, and this
 * device's log wins a run id another device also holds.
 *
 * @param projection - What is displayed: this device's views and overlay, and other devices' views.
 * @param previous - The transcript this one follows; a message and part that did not change keep its identity, and
 * an unchanged transcript is returned as `previous` itself.
 * @returns The messages, in order.
 * @public
 */
export const selectTranscript = (
  projection: TranscriptProjection,
  previous: readonly MyUIMessage[] = [],
): readonly MyUIMessage[] => {
  const prior = new Map(previous.map((message) => [message.id, message]));
  const messages: MyUIMessage[] = [];
  const push = (message: MyUIMessage | undefined): void => {
    if (message !== undefined) {
      messages.push(sharedWith(prior.get(message.id), message));
    }
  };
  for (const run of selectTranscriptSource(projection)) {
    for (const segment of run.segments ?? []) {
      push(segment.user);
      push(reductionOf(segment.chunks).message);
    }
    const user = run.steering ?? run.user;
    push(user);
    const { live } = projection;
    const chunks = live?.runId === run.runId && projection.views[run.runId] !== undefined ? live.chunks : run.chunks;
    const reduced = reductionOf(chunks).message;
    const assistant =
      reduced === undefined || run.terminal === undefined ? reduced : finalizedAt(reduced, run.terminal);
    if (assistant !== undefined && (user !== undefined || assistant.parts.length > 0)) {
      push(assistant);
    }
  }
  return messages.length === previous.length && messages.every((message, index) => message === previous[index])
    ? previous
    : messages;
};

/** How the live filter sees one text or reasoning block (D6). @public */
export type LiveAnchorView = Readonly<{
  /** Its offset-less deltas apply: it was anchored on the current subscription, or it is closed. */
  anchored: boolean;
  /** It shows a checkpoint row's content and is not anchored: its live start is withheld. */
  durableView: boolean;
}>;

/**
 * Where one live block stands for the live filter: the overlay's block when the overlay is the run's, else the durable
 * fold's, as the `live` event reads it.
 *
 * @param projection - The chat's projection.
 * @param block - The block's run, message and content index.
 * @returns How the filter sees it, or `undefined` when the page holds nothing of it.
 * @public
 */
export const selectLiveAnchor = (
  projection: Pick<ChatProjection, 'live' | 'blocks'>,
  block: Readonly<Pick<Extract<AgentLiveEvent, { type: 'text-delta' }>, 'runId' | 'messageId' | 'contentIndex'>>,
): LiveAnchorView | undefined => {
  const { runId } = block;
  const blocks = projection.live?.runId === runId ? projection.live.blocks : projection.blocks[runId];
  const held = blocks?.[JSON.stringify([runId, block.messageId, block.contentIndex])];
  return held === undefined || held.type === 'tool'
    ? undefined
    : { anchored: held.closed || held.anchored === true, durableView: isDurableView(held) };
};

/** @public */
export type ChatRunPhase = 'none' | 'admitted' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

/**
 * The current run's lifecycle, replacing `lastState.phase` and `#syncRunPhase` (G02).
 *
 * @param projection - The chat's projection.
 * @returns Its phase; `none` before any lifecycle row.
 * @public
 */
export const selectRunPhase = (projection: ChatProjection): ChatRunPhase =>
  selectCurrentRun(projection)?.lifecycle ?? 'none';

/**
 * The current run's open interrupts, replacing `pendingApprovalCount` and the approval scans (G03).
 *
 * @param projection - The chat's projection.
 * @returns Each open interrupt's id and the row that requested it.
 * @public
 */
export const selectOpenInterrupts = (projection: ChatProjection): Readonly<Record<string, RowKey>> =>
  selectCurrentRun(projection)?.pendingInterrupts ?? {};

/** The current run's open interrupts, as the approvals its durable log recorded for them. @public */
export type OpenApproval = Readonly<{ runId: StoredRunId; approval: AgentHostApproval }>;

const noOpenApprovals: readonly OpenApproval[] = [];
const openApprovalsByInterrupts = new WeakMap<
  Readonly<Record<string, RowKey>>,
  Readonly<{ view: RunView; approvals: readonly OpenApproval[] }>
>();

/**
 * The approvals the current run is waiting on, read from its own durable chunks rather than from the SDK transcript.
 *
 * The ledger is what pauses a run, so a card read from it cannot be lost to a transcript that failed to rebuild: every
 * open interrupt whose request the log projected is here. Until the reader has caught up, an open interrupt may already
 * be answered further on, so there are none. The answer keeps its identity while the run's interrupts and view do.
 *
 * @param projection - The chat's projection.
 * @returns Each open interrupt's approval, in the order the run opened them.
 * @public
 */
export const selectOpenApprovals = (projection: ChatProjection): readonly OpenApproval[] => {
  const run = selectCurrentRun(projection);
  const open = run?.pendingInterrupts;
  const view = run === undefined ? undefined : projection.views[run.runId];
  if (run === undefined || open === undefined || view === undefined || !selectCaughtUp(projection)) {
    return noOpenApprovals;
  }
  const cached = openApprovalsByInterrupts.get(open);
  if (cached?.view === view) {
    return cached.approvals;
  }
  const requested = new Map<string, AgentHostApproval>();
  if (Object.keys(open).length > 0) {
    for (const chunks of [...(view.segments ?? []).map((segment) => segment.chunks), view.chunks]) {
      for (const chunk of chunksSince(chunks)) {
        if (
          chunk.type === 'tool-input-available' &&
          chunk.toolName === agentApprovalToolName &&
          open[chunk.toolCallId] !== undefined
        ) {
          const approval = parseAgentHostApproval(chunk.input);
          if (approval !== undefined) {
            requested.set(chunk.toolCallId, approval);
          }
        }
      }
    }
  }
  const approvals = Object.keys(open).flatMap((interruptId) => {
    const approval = requested.get(interruptId);
    return approval === undefined ? [] : [{ runId: run.runId, approval }];
  });
  const answer = approvals.length === 0 ? noOpenApprovals : approvals;
  openApprovalsByInterrupts.set(open, { view, approvals: answer });
  return answer;
};

/**
 * The tool calls in flight and the one to name, replacing the per-chunk scans (G04, L3 D19).
 *
 * While any open call asks the person a question, that call is the one named: a later call opened beside it must not
 * hide the decision (I5). Otherwise the newest call is named.
 *
 * @param projection - The chat's projection.
 * @returns How many calls are open, and the open question's tool or else the last opened call's tool.
 * @public
 */
export const selectToolsInFlight = (projection: ChatProjection): Readonly<{ count: number; toolName?: string }> => {
  const calls = Object.values(projection.openTools);
  const named = calls.find((call) => isQuestionTool(call.toolName)) ?? calls.at(-1);
  return named === undefined ? { count: 0 } : { count: calls.length, toolName: named.toolName };
};

/**
 * Whether the projection holds the log to the end its last answer stated. A replay's earlier pages hold history, so
 * the page reports a run's phase only once this holds.
 *
 * @param projection - The chat's projection.
 * @returns Whether the reader has caught up.
 * @public
 */
export const selectCaughtUp = (projection: ChatProjection): boolean =>
  projection.ledger.position.cursor >= projection.endCursor;

/**
 * Why a run failed, as its `failed` row said.
 *
 * @param projection - The chat's projection.
 * @param runId - The run.
 * @returns The failure's text, while that run's last lifecycle row is `failed`.
 * @public
 */
export const selectRunFailure = (projection: ChatProjection, runId: StoredRunId): string | undefined =>
  projection.failure?.runId === runId ? projection.failure.text : undefined;

/**
 * The row unread compares with the chat's read receipt (§5.8, LT01).
 *
 * @param projection - The chat's projection.
 * @returns The newest attention row, or `undefined` while the log holds none.
 * @public
 */
export const selectAttentionRow = (projection: ChatProjection): RowKey | undefined => projection.attentionRow;

/**
 * Where a reader of this chat's log resumes: exactly what a `read` sends.
 *
 * @param projection - The chat's projection.
 * @returns The cursor and the last folded row's key.
 * @public
 */
export const selectPosition = (
  projection: ChatProjection,
): ChatLedger['position'] & Readonly<{ sourceHealth?: ProjectionSourceHealth }> =>
  projection.sourceHealth === undefined
    ? projection.ledger.position
    : { ...projection.ledger.position, sourceHealth: projection.sourceHealth };

const isTerminal = (lifecycle: string): lifecycle is 'completed' | 'failed' | 'cancelled' =>
  lifecycle === 'completed' || lifecycle === 'failed' || lifecycle === 'cancelled';

/**
 * One turn's revision facts, from the newest run that names it (PV-S9), replacing the revision card's seven sources
 * (PV-F17).
 *
 * @param projection - The chat's projection.
 * @param turnId - The turn's user-message id.
 * @returns The newest attempt's facts, or `undefined` while the log holds no run for the turn.
 * @public
 */
export const selectTurnRevision = (projection: ChatProjection, turnId: TurnId): TurnRevisionLog | undefined => {
  const runs = Object.values(projection.ledger.runs).filter((entry) => entry.turnId === turnId);
  const run = runs.at(-1);
  if (run === undefined) {
    return undefined;
  }
  const lifecycle = run.lifecycle ?? 'admitted';
  const event = run.settlements.find((settlement) => settlement.attempt === run.attempt)?.event;
  /* A `turn.failed` names the base its placement minted (TS-S9); the log's row type does not declare it yet. */
  const revisionId =
    event !== undefined && 'revisionId' in event && typeof event.revisionId === 'string' ? event.revisionId : undefined;
  const prior = runs
    .flatMap((entry) =>
      entry.settlements.filter(
        (settlement) =>
          (entry !== run || settlement.attempt < run.attempt) &&
          entry.changes?.[settlement.attempt] !== undefined &&
          settlement.event.type === 'turn.finalized' &&
          settlement.event.revisionId !== undefined &&
          settlement.event.revisionId !== entry.placement?.baseRevisionId,
      ),
    )
    .at(-1);
  return {
    attempt: run.attempt,
    hasChanges: run.changes?.[run.attempt] !== undefined,
    ...(prior?.event.type === 'turn.finalized' ? { previousRevisionId: prior.event.revisionId } : {}),
    ...(isTerminal(lifecycle) ? { terminal: lifecycle } : {}),
    isWaiting: lifecycle === 'paused' || Object.keys(run.pendingInterrupts).length > 0,
    ...(run.placement === undefined ? {} : { placement: run.placement }),
    ...(event === undefined
      ? {}
      : { settlement: { type: event.type, ...(revisionId === undefined ? {} : { revisionId }) } }),
  };
};
