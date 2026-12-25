/**
 * The platform half of a launcher (RH-S0, option one-launcher): where a project's chat logs live and how this process
 * becomes a chat's writer. Only `createNodeChatStore` and `createBrowserChatStore` make one, so no host can hand-roll a
 * leader that always answers `leader` (RH-R2); the leadership port stays internal (guide question `leadership-port`).
 */

import type { AttachmentReader } from '#harness/session-record.js';
import type { LiveTailSnapshot } from '#launchers/live-tail.js';
import type { EventLogAppender } from '#log/event-log-appender.js';
import { EventLogError } from '#log/event-log-error.js';
import type { StorageDurabilityClass } from '#log/event-types.js';
import { foreignRunStaleMilliseconds } from '#log/foreign-runs.js';
import { compareSegmentDeviceIds } from '#log/segments.js';
import type { ChatLogSegment } from '#log/segments.js';
import type { SourceLiveEvent } from '#waist/ports.js';
import { segmentDeviceIdSchema } from '#wire/ids.js';
import type { SegmentDeviceId } from '#wire/ids.js';
import { readStored } from '@taucad/ids';
import type { CommandAnswer, HostCommand } from '#wire/commands.schema.js';
import type { ReadAnswer, ReadInput } from '#wire/frames.schema.js';
import type { ChatId } from '@taucad/project-core/chat-id';

declare const chatStoreBrand: unique symbol;

/**
 * Where a project's chat logs live and how this process becomes a chat's writer: W3's log binding with its access
 * modes, plus W6's leadership (Node: the kernel lock; browser: M2). Opaque, like `RuntimeFileSystem`.
 *
 * @public
 */
export type ChatStore = Readonly<{ [chatStoreBrand]: 'node' | 'browser' }>;

/** What a leadership binding may ask of its launcher (RH-R9, RH-R16). @internal */
export type LeadershipHost = Readonly<{
  /** Open the chat's writer, which takes the binding's lock and reads the log (W3): M2's `readView`. */
  openView: (
    chatId: ChatId,
  ) => Promise<Readonly<{ kind: 'read'; epoch: number }> | Readonly<{ kind: 'refused'; code: string }>>;
  /** Close a view no claim took, releasing the binding's lock. */
  dropView: (chatId: ChatId) => Promise<void>;
  /** Name the epoch the chat's next incarnation claims at (D5). */
  assume: (chatId: ChatId, epoch: number) => void;
  /**
   * Open the chat's M1 incarnation, which abandons a driverless run and reconciles before it serves (RH-R9). Resolves
   * with the refusal's code when the claim was refused, so the binding retries or lets go (HA4); `undefined` once open.
   */
  claim: (chatId: ChatId) => Promise<string | undefined>;
  /** A binding's claim retry for the chat ended without a relinquish (Node): its next refusal is reported again. */
  claimEnded: (chatId: ChatId) => void;
  /** Stop the chat's M1 and close its writer, which frees the binding's lock (RH-R8). */
  relinquish: (chatId: ChatId) => Promise<void>;
  /** Run a command in this process at the epoch this worker leads (a claim's write, or another tab's forward). */
  execute: (command: HostCommand, epoch: number) => Promise<CommandAnswer>;
  /** Serve a read in this process: from its writer when it has one, else from the log as it is. */
  read: (input: ReadInput) => Promise<ReadAnswer>;
  /** Whether this process holds the chat's writer open. */
  writing: (chatId: ChatId) => boolean;
  /** Wake the chat's parked reads: a holder changed, or a row landed elsewhere. */
  wakeReads: (chatId: ChatId) => void;
  /** Deliver a live delta another process's run published to this process's subscribers. */
  publishLive: (event: SourceLiveEvent) => void;
  /**
   * The holder's answer to a relaying worker's ask (chat reconnect D7): post every live event still buffered for other
   * tabs, then read the chat's tail as a subscriber here would be sent it (within the subscriber budget).
   */
  liveTail: (chatId: SourceLiveEvent['chatId']) => LiveTailSnapshot;
}>;

/**
 * One live subscriber of this process, as a relaying worker serves it (D7): an `lt`'s tail is put on its stream behind
 * what it was already sent. @internal
 */
export type LiveRelaySink = Readonly<{
  replay: (events: readonly SourceLiveEvent[], withheldInputs: ReadonlySet<string>) => void;
}>;

/** Whether one subscriber is sent a live event (D7), and the end of its relay. @internal */
export type LiveRelayGate = Readonly<{
  admit: (event: SourceLiveEvent) => boolean;
  close: () => void;
}>;

/**
 * The launcher's only view of leadership (T4). `local` runs the command in this process: `epoch` is the term epoch a
 * write claims at, and `undefined` where the binding's own read of the log decides it (Node).
 *
 * @internal
 */
export type LeadershipPort = Readonly<{
  execute: (
    chatId: ChatId,
    command: HostCommand,
    local: (epoch: number | undefined) => Promise<CommandAnswer>,
  ) => Promise<CommandAnswer>;
  read: (input: ReadInput, local: () => Promise<ReadAnswer>) => Promise<ReadAnswer>;
  role: (chatId: ChatId) => Readonly<{ role: 'leader' | 'follower' | 'none'; epoch: number }>;
  /**
   * Whether this process may open the chat's writer now. A binding whose writer is the chat's lock opens it only while
   * its leadership holds the chat (the browser: M2's `readView`, until its relinquish), so nothing else that reaches
   * for the log takes the lock where no relinquish frees it. Node leads every chat it opens.
   */
  opensWriter: (chatId: ChatId) => boolean;
  /** A read-only view of whether this process can route a cancel to a live compatible holder. */
  stoppability: (chatId: ChatId) => 'stoppable' | 'other-build' | 'background-window';
  /** A term's first append is its claim. */
  appended: (chatId: ChatId, endCursor: number) => void;
  /** An append was refused `LOG_FENCED`. */
  fenced: (chatId: ChatId) => void;
  /** M1 became quiescent (no run executing, no command in flight, no settlement awaiting `acknowledge`) or left it. */
  quiescent: (chatId: ChatId, quiescent: boolean) => void;
  /** A live delta of a run this process drives, for followers that watch it. */
  liveEvent: (event: SourceLiveEvent) => void;
  /**
   * A live subscriber of the chat joined (D7): the binding listens on the chat's channel without claiming it, asks the
   * holder it hears for its tail and gates what the subscriber is sent until the answer. A binding with no other tab to
   * relay (Node) leaves it out. `sent` is what the subscriber was sent before the gate, this worker's own tail.
   */
  relayLive?:
    | ((chatId: SourceLiveEvent['chatId'], sink: LiveRelaySink, sent: readonly SourceLiveEvent[]) => LiveRelayGate)
    | undefined;
  /** Take the chat to reconcile it; `wait` queues behind another holder instead of skipping it (RH-R16). */
  reconcile: (chatId: ChatId, request: Readonly<{ wait: boolean }>) => void;
  close: () => Promise<void>;
}>;

/** One platform's half, behind the opaque {@link ChatStore}. @internal */
export type ChatStoreBinding = Readonly<{
  platform: 'node' | 'browser';
  /** The durability class stamped on each admission (W3 §11). */
  durability: StorageDurabilityClass;
  attachments: AttachmentReader;
  /** The chat's durable bytes as they are now; never creates, locks or keeps a handle (RH-R1). */
  readBytes: (chatId: ChatId) => Promise<Uint8Array<ArrayBuffer>>;
  /** Acknowledged source observation; changes invalidate bytes, never authorize serving a cached view. */
  observeBytes?:
    | ((
        chatId: ChatId,
        input: Readonly<{
          signal: AbortSignal;
          onChange: () => void;
          onError: (error: unknown) => void;
        }>,
      ) => Promise<() => void>)
    | undefined;
  /** A write open: the binding's lock, then a read of the log whose tail is the fence register (W3). */
  openWriter: (chatId: ChatId, open?: ChatWriterOpen) => Promise<EventLogAppender>;
  leadership: (host: LeadershipHost) => LeadershipPort;
  /**
   * Whether the chat's record (`chat.json`) carries a permanent delete's tombstone, `purgedAt` (OQ2). A purged chat's
   * writer never opens, appends or writes an attachment, so nothing its purge removed is written back.
   */
  purged?: ((chatId: ChatId) => Promise<boolean>) | undefined;
}>;

const bindingKey = Symbol('tau.chatStore');

/** The chat record's name beside the log, restated: `@taucad/revisions` owns it and this package does not import it. @internal */
export const chatRecordFileName = 'chat.json';

/**
 * The directory beside a chat's `events.jsonl` that holds every other device's log, restated from `@taucad/revisions`
 * (`chatSegmentPath`: `events/<deviceId>.jsonl`), which this package does not import. @internal
 */
export const chatSegmentsDirectoryName = 'events';

/**
 * How a launcher opens a chat's writer: how long the open waits for its first read of the other devices' segments
 * (`EventLogAppenderOptions.segmentReadMilliseconds`; round 27). @internal
 */
export type ChatWriterOpen = Readonly<{ segmentReadMilliseconds?: number | undefined }>;

/**
 * The device a segment file belongs to: what every reader of a chat's `events/` directory, host or page, names it.
 *
 * @param name - One entry of the chat's `events/` directory.
 * @returns The device id `chatSegmentPath` spelled it from, or `undefined` for any other entry.
 * @public
 */
export const segmentDeviceIdOf = (name: string): SegmentDeviceId | undefined =>
  /^[^/\\]+\.jsonl$/u.test(name) ? readStored(segmentDeviceIdSchema, name.slice(0, -'.jsonl'.length)) : undefined;

/**
 * The entry of a chat's `events/` directory that records this device's pulls of the chat, restated from
 * `@taucad/revisions` (`chatPulledAtPath`: `events/pulled-at`; XD3, rounds 18 and 19). Sync writes it once a pull
 * projected the chat: a first line with the device clock of the last recorded pull, then one line per other device's
 * segment, `<file name> <size> <quiet>`, the segment's size here after that pull and how long, in milliseconds, pulls
 * have found it that size. Never a segment. @public
 */
export const chatPulledAtFileName = 'pulled-at';

const pulledAtDecoder = new TextDecoder();

/**
 * How long this device's pulls found one segment exactly as it is now, from the chat's pull record
 * ({@link chatPulledAtFileName}): the quiet the record holds for the segment's file name at this size, so a reader
 * that holds newer bytes than the last pull found reads none.
 *
 * @param record - The record's bytes, or `undefined` when there is none.
 * @param name - The segment's file name in `events/`.
 * @param size - The segment's size as this reader read it.
 * @returns Milliseconds, or `undefined` when no pull found these bytes.
 * @public
 */
export const pulledQuietOf = (
  record: Uint8Array<ArrayBuffer> | undefined,
  name: string,
  size: number,
): number | undefined => {
  const prefix = `${name} ${String(size)} `;
  const line =
    record === undefined
      ? undefined
      : pulledAtDecoder
          .decode(record)
          .split('\n')
          .slice(1)
          .find((entry) => entry.startsWith(prefix));
  const quiet = line === undefined ? Number.NaN : Number(line.slice(prefix.length));
  return Number.isFinite(quiet) && quiet >= 0 ? quiet : undefined;
};

/**
 * Run a filesystem read that answers `absent` when its path is not there (`ENOENT`, `ENOTDIR`), and rethrows anything
 * else: every platform's segment source reads its directory and files this way.
 *
 * @param read - The read.
 * @param absent - What a missing path answers.
 * @returns The read's answer, or `absent`.
 * @internal
 */
export const readOrAbsent = async <Answer>(read: () => Promise<Answer>, absent: Answer): Promise<Answer> => {
  try {
    return await read();
  } catch (error) {
    const { code } = error as { readonly code?: unknown };
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return absent;
    }
    throw error;
  }
};

const sameBytes = (left: Uint8Array<ArrayBuffer>, right: Uint8Array<ArrayBuffer>): boolean =>
  left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);

/** How a platform reaches one chat's `events/` directory, for {@link createChatSegmentsReader}. @internal */
export type ChatSegmentsSource = Readonly<{
  /** The directory's entry names; none when it does not exist. */
  list: () => Promise<readonly string[]>;
  /** One entry's bytes, `undefined` when it vanished meanwhile. */
  read: (name: string) => Promise<Uint8Array<ArrayBuffer> | undefined>;
  /**
   * One entry's size and modification time (epoch milliseconds, this device's clock), read without its bytes: together
   * a fingerprint that changes whenever its bytes do, and the modification time is when its rows last arrived here
   * ({@link ChatLogSegment.receivedAt}). `undefined` when there is none to trust — no modification time, or the entry
   * vanished — and the bytes are read instead. Without it every call reads every segment.
   */
  stat?: ((name: string) => Promise<SegmentStat | undefined>) | undefined;
}>;

/** A segment file's size and modification time, for {@link ChatSegmentsSource.stat}. @internal */
export type SegmentStat = Readonly<{ size: number; modifiedAt: number }>;

/**
 * Read every other device's segment of one chat, again on each call (XD1).
 *
 * A segment whose fingerprint did not change since the last call is answered with the same object, read once: a
 * writer refreshes before every admission, and most refreshes find nothing new.
 *
 * A segment that is listed but cannot be read (a directory in its place, a denied read) may hold a live run, so the
 * whole read rejects while that can still be so (XD3). A live run keeps its device's segment changing — a row, a
 * heartbeat or a publish at least every `runHeartbeatMilliseconds` — so a segment whose fingerprint has not changed
 * while it failed for a whole {@link foreignRunStaleMilliseconds} holds no live run: it is answered empty, with
 * `unreadable` saying why, and the chat is no longer held on it. Any change to it starts the bound again. Without a
 * fingerprint the bound runs from the first failure.
 *
 * @param source - The chat's `events/` directory on this platform.
 * @param options - `now`, this device's clock in epoch milliseconds (`Date.now` by default).
 * @returns A read of the segments: one per `<deviceId>.jsonl` entry, in device-id order.
 * @internal
 */
export const createChatSegmentsReader = (
  source: ChatSegmentsSource,
  options: Readonly<{ now?: (() => number) | undefined }> = {},
): (() => Promise<readonly ChatLogSegment[]>) => {
  const now = options.now ?? Date.now;
  const known = new Map<string, Readonly<{ version: string | undefined; segment: ChatLogSegment }>>();
  /** Each segment failing to read now: its fingerprint, since when it has failed under it, and its empty answer. */
  const failing = new Map<
    string,
    Readonly<{ version: string | undefined; since: number; segment?: ChatLogSegment | undefined }>
  >();
  const unreadable = (name: string, version: string | undefined, error: unknown): ChatLogSegment => {
    const prior = failing.get(name);
    const since = prior !== undefined && prior.version === version ? prior.since : now();
    if (now() - since <= foreignRunStaleMilliseconds) {
      failing.set(name, { version, since });
      throw error;
    }
    const segment = prior?.segment ?? {
      deviceId: segmentDeviceIdOf(name)!,
      bytes: new Uint8Array(),
      unreadable: error instanceof Error ? error.message : String(error),
    };
    failing.set(name, { version, since, segment });
    return segment;
  };
  /* Each segment as last answered with the chat's last pull, so an unchanged pair answers the very same object. */
  const pulled = new Map<string, Readonly<{ base: ChatLogSegment; segment: ChatLogSegment }>>();
  const withPull = (
    name: string,
    base: ChatLogSegment,
    record: Uint8Array<ArrayBuffer> | undefined,
  ): ChatLogSegment => {
    const pulledQuiet = pulledQuietOf(record, name, base.bytes.byteLength);
    const prior = pulled.get(name);
    if (prior?.base === base && prior.segment.pulledQuiet === pulledQuiet) {
      return prior.segment;
    }
    const segment = pulledQuiet === undefined ? base : { ...base, pulledQuiet };
    pulled.set(name, { base, segment });
    return segment;
  };
  return async () => {
    const listed = await source.list();
    const names = listed
      .filter((name) => segmentDeviceIdOf(name) !== undefined)
      .toSorted((left, right) =>
        compareSegmentDeviceIds({ deviceId: segmentDeviceIdOf(left)! }, { deviceId: segmentDeviceIdOf(right)! }),
      );
    for (const map of [known, failing, pulled]) {
      for (const name of map.keys()) {
        if (!names.includes(name)) {
          map.delete(name);
        }
      }
    }
    /* Read before the segments: sync records a pull only once the segments it brought are written, and a record
     * counts only for a segment of the very size it names, so newer bytes read here carry no quiet. */
    const record = listed.includes(chatPulledAtFileName)
      ? await source.read(chatPulledAtFileName).catch(() => undefined)
      : undefined;
    const found = await Promise.all(
      names.map(async (name): Promise<ChatLogSegment | undefined> => {
        const deviceId = segmentDeviceIdOf(name)!;
        const stat = await source.stat?.(name).catch(() => undefined);
        const version = stat === undefined ? undefined : `${String(stat.size)}:${String(stat.modifiedAt)}`;
        const prior = known.get(name);
        if (version !== undefined && prior?.version === version) {
          return prior.segment;
        }
        let bytes: Uint8Array<ArrayBuffer> | undefined;
        try {
          bytes = await source.read(name);
        } catch (error) {
          known.delete(name);
          return unreadable(name, version, error);
        }
        failing.delete(name);
        if (bytes === undefined) {
          known.delete(name);
          return undefined;
        }
        /* With no fingerprint to trust the bytes were read; unchanged ones keep their identity, so nothing refolds. */
        const segment =
          prior !== undefined && prior.version === version && sameBytes(prior.segment.bytes, bytes)
            ? prior.segment
            : { deviceId, bytes, ...(stat === undefined ? {} : { receivedAt: stat.modifiedAt }) };
        known.set(name, { version, segment });
        return segment;
      }),
    );
    return found.flatMap((segment, index) => (segment === undefined ? [] : [withPull(names[index]!, segment, record)]));
  };
};

/**
 * Whether a chat record's text carries a permanent delete's tombstone.
 *
 * @param text - `chat.json`'s text, or `undefined` when the chat has no record.
 * @returns `true` for a record whose `purgedAt` is a number; an unreadable record is not a tombstone.
 * @internal
 */
export const isPurgedChatRecord = (text: string | undefined): boolean => {
  if (text === undefined) {
    return false;
  }
  try {
    const record: unknown = JSON.parse(text);
    return (
      typeof record === 'object' && record !== null && typeof (record as { purgedAt?: unknown }).purgedAt === 'number'
    );
  } catch {
    return false;
  }
};

/**
 * The refusal every write into a purged chat answers.
 *
 * @param chatId - The purged chat.
 * @returns A `LOG_FENCED` error naming it.
 * @internal
 */
export const purgedChatError = (chatId: ChatId): EventLogError =>
  new EventLogError(
    'LOG_FENCED',
    `Chat "${chatId}" was deleted permanently; its log and attachments are not written again.`,
  );

/**
 * Fence a binding's writes by the chat's tombstone (OQ2): a purged chat's writer is refused `LOG_FENCED` at open, at
 * each append and at each attachment write, so a run that outlives the purge stops at its next row and writes nothing
 * back. The check reads the record each time; the append it guards costs a sync already.
 *
 * @param binding - A platform's half.
 * @returns The same binding with its writes fenced, or unchanged when it cannot read a record.
 */
const fencePurged = (binding: ChatStoreBinding): ChatStoreBinding => {
  const { purged, attachments } = binding;
  if (purged === undefined) {
    return binding;
  }
  const refuse = async (chatId: ChatId): Promise<void> => {
    if (await purged(chatId)) {
      throw purgedChatError(chatId);
    }
  };
  const write = attachments.write?.bind(attachments);
  return {
    ...binding,
    attachments:
      write === undefined
        ? attachments
        : {
            read: attachments.read.bind(attachments),
            write: async (chatId, path, bytes) => {
              await refuse(chatId);
              await write(chatId, path, bytes);
            },
          },
    openWriter: async (chatId, open) => {
      await refuse(chatId);
      const log = await binding.openWriter(chatId, open);
      return {
        ...log,
        append: async (event) => {
          await refuse(chatId);
          return log.append(event);
        },
        ...(log.appendMany === undefined
          ? {}
          : {
              appendMany: async (events: Parameters<NonNullable<typeof log.appendMany>>[0]) => {
                await refuse(chatId);
                return log.appendMany!(events);
              },
            }),
        ...(log.appendOrdered === undefined
          ? {}
          : {
              appendOrdered: async (events: Parameters<NonNullable<typeof log.appendOrdered>>[0]) => {
                await refuse(chatId);
                return log.appendOrdered!(events);
              },
            }),
      };
    },
  };
};

/**
 * Wrap a platform binding as an opaque store.
 *
 * @param binding - The platform's half.
 * @returns The opaque store a launcher takes.
 * @internal
 */
export const createChatStore = (binding: ChatStoreBinding): ChatStore =>
  // ponytail: one documented cast brands the object; the brand symbol is never exported, so no caller can forge one.
  ({ [bindingKey]: fencePurged(binding) }) as unknown as ChatStore;

/**
 * Read a store's platform binding.
 *
 * @param store - A store from `createNodeChatStore` or `createBrowserChatStore`.
 * @returns Its binding.
 * @internal
 */
export const chatStoreBinding = (store: ChatStore): ChatStoreBinding => {
  const binding = (store as unknown as Readonly<Record<symbol, ChatStoreBinding | undefined>>)[bindingKey];
  if (binding === undefined) {
    throw new TypeError('A chat store comes only from createNodeChatStore or createBrowserChatStore.');
  }
  return binding;
};

/** One storage path segment, never a path: a chat id is a directory name under `.tau/chats`. @internal */
export const requireChatPathSegment = (value: string, label = 'chatId'): string => {
  if (!value || value === '.' || value === '..' || value.includes('/') || value.includes('\\')) {
    throw Object.assign(new Error(`${label} must be one storage path segment.`), { code: 'STORAGE_PATH_INVALID' });
  }
  return value;
};
