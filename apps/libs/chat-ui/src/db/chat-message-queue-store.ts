/**
 * Per-device message outbox beside the composer record. The Home filesystem is
 * the authority; prepared commands are immutable until the host acknowledges them.
 * Attachments have already been promoted to the chat attachment store before enqueue.
 */
import { z } from 'zod';
import { cadAgentExecutionSchema, safeValidateUiMessages } from '@taucad/chat';
import type { CadAgentExecution, MyUIMessage } from '@taucad/chat';
import {
  chatIdSchema,
  commandIdSchema,
  commandPayloads,
  runIdSchema,
  startCommandIdOf,
  storedRunIdSchema,
} from '@taucad/agent-host/wire';
import type { CommandId, HostCommand, RunId, StoredRunId } from '@taucad/agent-host/wire';
import { idPrefix, prefixedIdFormat } from '@taucad/ids';
import { composerRecordPaths } from '#db/composer-record-store.js';
import type { ComposerRecordClient } from '#db/composer-record-store.js';
import { isNotFound } from '#db/attachment-store.js';
import { attachmentReferenceOf } from '#utils/attachment.utils.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import type { ChatName } from '@taucad/project-core/stored-chat-id';
import type { MessageId } from '@taucad/project-core/chat-history-id';
import { messageIdSchema } from '@taucad/project-core/chat-history-id';

/**
 * What a send means, captured when the person sends it, before any asynchronous preparation.
 *
 * - `afterTerminalRunId`: the cancelled or failed run the send was made after, which it may follow.
 * - `steerRunId`: the live run the send interrupts (Queue follow-ups off, or the send-now chord): the entry is written
 *   with a steer that cancels exactly this run, as Send now writes one.
 */
export type ChatMessageQueueIntent = Readonly<{
  afterTerminalRunId?: StoredRunId;
  steerRunId?: RunId;
}>;

export type QueuedStartCommand = Extract<HostCommand, { type: 'start' }>;
export type QueuedCancelCommand = Extract<HostCommand, { type: 'cancel' }>;
export type QueuedChatMessage = Readonly<{
  /** The queued message's own id. */
  id: MessageId;
  /** The run the send starts, minted when it is queued; its start command's key is `startCommandIdOf(requestId)`. */
  requestId: RunId;
  afterTerminalRunId?: StoredRunId;
  message: MyUIMessage;
  execution?: CadAgentExecution;
  command?: QueuedStartCommand;
  commandPlacement?: string;
  steer?: QueuedCancelCommand;
  /**
   * Parked after the person's Stop, or a refused send the composer could not take back: it leaves only by Send now (a
   * steer), never on its own, and never ahead of a later send.
   */
  held?: true;
  /**
   * Only in the per-project pending record (`pending-sends.ts`, STO-25 E2d): the chat a move stamped this item for,
   * before it wrote any queue. A stamped item is moved only into that chat's queue.
   */
  movingTo?: string;
  /**
   * Only in the per-project pending record: the tab that sent it (`outboxTab`). A move takes an unstamped item only
   * from its own tab, or from a tab that is gone.
   */
  tab?: string;
}>;
export type ChatMessageQueueRecord = Readonly<{
  version: 1;
  items: readonly QueuedChatMessage[];
  afterRunId?: StoredRunId;
  /** Accepting connection key; absent is an unqualified older receipt. */
  afterPlacement?: string;
  /** Explicit destination allowed to continue an older, unqualified receipt. */
  rebasedPlacement?: string;
  /**
   * Only on what `read()` returns, never saved: how many sends the file sets aside because an earlier version queued
   * them and this version cannot send them (OQ-B5). Absent when there are none.
   */
  setAsideCount?: number;
}>;
export type QueueLock = <T>(name: string, task: () => Promise<T>) => Promise<T>;

/** Domain transaction lock; actual file writes and notifications still use the filesystem authority. */
export const withChatQueueLock: QueueLock = async (name, task) => {
  if (!Reflect.has(globalThis, 'navigator') || !Reflect.has(navigator, 'locks')) {
    throw new Error('Queued messages require browser lock support. Your message has not been sent.');
  }
  return navigator.locks.request(`tau-chat-queue:${name}`, task);
};

export const chatMessageQueuePath = (projectId: WorkingCopyId, chatId: ChatName): string =>
  composerRecordPaths.chat(projectId, chatId).replace(/\.json$/u, '/queue.json');

const itemSchema = z.strictObject({
  id: messageIdSchema,
  requestId: runIdSchema,
  afterTerminalRunId: storedRunIdSchema.optional(),
  message: z.unknown(),
  execution: cadAgentExecutionSchema.optional(),
  command: z
    .strictObject({ type: z.literal('start'), commandId: commandIdSchema, payload: commandPayloads.start })
    .optional(),
  commandPlacement: z.string().min(1).optional(),
  steer: z
    .strictObject({ type: z.literal('cancel'), commandId: commandIdSchema, payload: commandPayloads.cancel })
    .optional(),
  held: z.literal(true).optional(),
  movingTo: z.string().min(1).optional(),
  tab: z.string().min(1).optional(),
});
const recordSchema = z.strictObject({
  version: z.literal(1),
  items: z.array(itemSchema),
  afterRunId: storedRunIdSchema.optional(),
  afterPlacement: z.string().min(1).optional(),
  rebasedPlacement: z.string().min(1).optional(),
});
/*
 * The record as saved: each item is read on its own, and the items set aside before are kept as they were written.
 * `setAside` is never part of the record the store hands out; only the file holds it.
 */
const savedRecordSchema = recordSchema.extend({
  items: z.array(z.unknown()),
  setAside: z.array(z.unknown()).optional(),
});
const emptyRecord: ChatMessageQueueRecord = { version: 1, items: [] };
const unreadableFile = 'Queued messages could not be read. The saved file has been preserved.';

const validate = async (input: unknown, source: 'saved' | 'updated'): Promise<ChatMessageQueueRecord> => {
  const parsed = recordSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(source === 'saved' ? unreadableFile : 'Queued delivery is not well formed.', {
      cause: parsed.error,
    });
  }
  const record = parsed.data;
  if (record.items.length === 0) {
    return { ...record, items: [] };
  }
  const messages = await safeValidateUiMessages(record.items.map((item) => item.message));
  if (!messages.success) {
    throw new Error(unreadableFile, { cause: messages.error });
  }
  const ids = new Set<MessageId>();
  const requests = new Set<RunId>();
  const items = record.items.map((item, index): QueuedChatMessage => {
    const message = messages.data[index]!;
    if (message.role !== 'user' || message.id !== item.id || ids.has(item.id) || requests.has(item.requestId)) {
      throw new Error('Queued message identities are invalid. The saved file has been preserved.');
    }
    ids.add(item.id);
    requests.add(item.requestId);
    if (message.parts.some((part) => part.type === 'file' && attachmentReferenceOf(part) === undefined)) {
      throw new Error(source === 'saved' ? unreadableFile : 'Save attachments before queueing this message.');
    }
    if (
      item.command !== undefined &&
      (item.command.commandId !== startCommandIdOf(item.requestId) ||
        item.command.payload.runId !== item.requestId ||
        item.command.payload.message.id !== item.id)
    ) {
      throw new Error('Queued delivery does not match its saved message.');
    }
    return { ...item, message };
  });
  return { ...record, items };
};

/** The saved file read: the record of its readable items, and the items it sets aside, as they were written. */
type SavedQueue = Readonly<{ record: ChatMessageQueueRecord; setAside: readonly unknown[]; newlySetAside: number }>;

/** A run or command key as it was minted before each had its own kind: a request id, `req_` and 21 letters or digits. */
const legacyKeyFormat = prefixedIdFormat({ prefix: idPrefix.request, noun: 'request id' });
const isLegacyKey = (value: unknown): boolean => legacyKeyFormat.safeParse(value).success;
const legacyFieldsSchema = itemSchema
  .omit({ requestId: true, execution: true, command: true, steer: true })
  .extend({ execution: z.unknown().optional() });
const legacyCommandBodySchema = {
  start: z.strictObject({ type: z.literal('start'), payload: z.unknown() }),
  cancel: z.strictObject({ type: z.literal('cancel'), payload: z.unknown() }),
} as const;
const isLegacyCommand = (value: unknown, type: 'start' | 'cancel'): boolean => {
  if (value === undefined) {
    return true;
  }
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { commandId: key, ...body } = value as Readonly<Record<string, unknown>>;
  return isLegacyKey(key) && legacyCommandBodySchema[type].safeParse(body).success;
};
/**
 * Whether a saved item is a send queued before run and command ids had their own kinds: exactly the earlier item's
 * fields, its run and any command keyed by the request ids that build minted. Nothing else is read as one, so an item
 * a newer build writes with a field this build does not know is never taken for it.
 */
const isLegacyItem = (entry: unknown): boolean => {
  if (typeof entry !== 'object' || entry === null) {
    return false;
  }
  const { requestId: key, command, steer, ...fields } = entry as Readonly<Record<string, unknown>>;
  return (
    isLegacyKey(key) &&
    isLegacyCommand(command, 'start') &&
    isLegacyCommand(steer, 'cancel') &&
    legacyFieldsSchema.safeParse(fields).success
  );
};

/** The chat id an earlier build accepted: any one storage path segment, never a whole `.` or `..`. */
const legacyChatIdFormat = /^(?!\.\.?$)[^/\\]+$/u;
/** One field of a saved value, when it is an object. */
const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Readonly<Record<string, unknown>>)[key] : undefined;
/** Whether a saved chat id is one an earlier build could have written and this build's chat id kind refuses. */
const isRefusedLegacyChatId = (value: unknown): boolean =>
  typeof value === 'string' && legacyChatIdFormat.test(value) && !chatIdSchema.safeParse(value).success;
/**
 * Whether an item failed to read only because its delivery names a chat by an id an earlier build accepted and the
 * agent host no longer does (one queued before chats had their own id kind, refused rather than migrated, OQ-B5). Such
 * a send can never be delivered, so it is set aside like an earlier build's send instead of refusing every item beside
 * it. Only a chat id the earlier format accepted and this kind refuses is set aside; any other chat id fault (empty,
 * path-like, not a string, or beside another fault) refuses the whole file. A newer build that widens the chat id kind
 * may accept an id this build sets aside, so that widening must re-read the file's `setAside` list.
 */
const namesNoChat = (entry: unknown, error: z.ZodError): boolean =>
  error.issues.every((issue) => {
    const [delivery, payload, field] = issue.path;
    return (
      issue.path.length === 3 &&
      (delivery === 'command' || delivery === 'steer') &&
      payload === 'payload' &&
      field === 'chatId' &&
      isRefusedLegacyChatId(fieldOf(fieldOf(fieldOf(entry, delivery), payload), field))
    );
  });

/**
 * Read the saved file one item at a time. A send queued before run and command ids had their own kinds (it holds a
 * request id, refused rather than migrated, OQ-B5), or one whose delivery names its chat by an id an earlier build
 * accepted and this chat id kind refuses, is set aside: it is kept in the file's `setAside` list, never
 * delivered, and no longer blocks the items beside it or a later send. Any other item this build cannot read, such as
 * one a newer build wrote with a field this build does not know, refuses the whole file, which is preserved, so this build never takes that send from it. A
 * file that is not a queue record at all is refused whole and preserved too.
 */
const readSaved = async (input: unknown): Promise<SavedQueue> => {
  const parsed = savedRecordSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(unreadableFile, { cause: parsed.error });
  }
  const { items: saved, setAside: earlier = [], ...rest } = parsed.data;
  const items: Array<z.infer<typeof itemSchema>> = [];
  const setAside: unknown[] = [...earlier];
  for (const entry of saved) {
    const item = itemSchema.safeParse(entry);
    if (item.success) {
      items.push(item.data);
    } else if (isLegacyItem(entry) || namesNoChat(entry, item.error)) {
      setAside.push(entry);
    } else {
      throw new Error(unreadableFile, { cause: item.error });
    }
  }
  return {
    record: await validate({ ...rest, items }, 'saved'),
    setAside,
    newlySetAside: setAside.length - earlier.length,
  };
};

/** One transaction always re-reads under the shared lock, so independent tabs cannot overwrite each other. */
export type ChatMessageQueueStore = {
  readonly path: string;
  read(): Promise<ChatMessageQueueRecord>;
  update(change: (record: ChatMessageQueueRecord) => ChatMessageQueueRecord): Promise<ChatMessageQueueRecord>;
  exclusive<T>(task: () => Promise<T>): Promise<T>;
  enqueue(item: QueuedChatMessage): Promise<ChatMessageQueueRecord>;
  change(
    id: MessageId,
    change: (item: QueuedChatMessage) => QueuedChatMessage | undefined,
  ): Promise<ChatMessageQueueRecord>;
  move(id: MessageId, beforeId: MessageId | undefined): Promise<ChatMessageQueueRecord>;
  acknowledge(id: MessageId, commandId: CommandId, placement?: string): Promise<ChatMessageQueueRecord>;
  /**
   * HA-I4 (HA4): the host answered the item's command applied with nothing to do (`not-applied`), so it ends without a
   * receipt: no run started, and the next item's terminal barrier stays where it was.
   */
  end(id: MessageId, commandId: CommandId): Promise<ChatMessageQueueRecord>;
  remove(): Promise<void>;
};
export const createChatMessageQueueStore = (
  client: Pick<ComposerRecordClient, 'readFile' | 'writeFile' | 'unlink'>,
  path: string,
  lock: QueueLock = withChatQueueLock,
): ChatMessageQueueStore => {
  const readFile = async (): Promise<SavedQueue> => {
    let bytes: Awaited<ReturnType<typeof client.readFile>>;
    try {
      bytes = await client.readFile(path);
    } catch (error) {
      if (isNotFound(error)) {
        return { record: emptyRecord, setAside: [], newlySetAside: 0 };
      }
      throw error;
    }
    return readSaved(JSON.parse(new TextDecoder().decode(bytes)));
  };
  const read = async (): Promise<ChatMessageQueueRecord> => {
    const { record, setAside } = await readFile();
    return setAside.length === 0 ? record : { ...record, setAsideCount: setAside.length };
  };
  const update = async (
    change: (record: ChatMessageQueueRecord) => ChatMessageQueueRecord,
  ): Promise<ChatMessageQueueRecord> =>
    lock(path, async () => {
      const { record: current, setAside, newlySetAside } = await readFile();
      const changed = change(current);
      if (changed === current) {
        return current;
      }
      /* A record taken from `read()` may carry its count of items set aside; the file keeps the items, not the count. */
      const { setAsideCount: _count, ...next } = changed;
      const valid = await validate(next, 'updated');
      /* The items set aside stay in the file, after the queue, so a person or a support export can still read them. */
      const saved = setAside.length === 0 ? valid : { ...valid, setAside };
      await client.writeFile(path, new TextEncoder().encode(`${JSON.stringify(saved)}\n`));
      if (newlySetAside > 0) {
        console.warn(
          `Set aside ${newlySetAside} queued message(s) at ${path} that this version cannot read: they are kept in the file's setAside list and are not sent.`,
        );
      }
      return valid;
    });
  return {
    path,
    read,
    update,
    exclusive: async <T>(task: () => Promise<T>): Promise<T> => lock(`${path}:delivery`, task),
    enqueue: async (item: QueuedChatMessage): Promise<ChatMessageQueueRecord> =>
      update((record) =>
        record.items.some((entry) => entry.id === item.id) ? record : { ...record, items: [...record.items, item] },
      ),
    change: async (
      id: MessageId,
      change: (item: QueuedChatMessage) => QueuedChatMessage | undefined,
    ): Promise<ChatMessageQueueRecord> =>
      update((record) => ({
        ...record,
        items: record.items.flatMap((item) => {
          if (item.id !== id) {
            return [item];
          }
          if (item.command !== undefined || item.steer !== undefined) {
            throw new Error('This message is being sent. Wait for delivery to be confirmed.');
          }
          const next = change(item);
          return next === undefined ? [] : [next];
        }),
      })),
    move: async (id: MessageId, beforeId: MessageId | undefined): Promise<ChatMessageQueueRecord> =>
      lock(`${path}:delivery`, async () =>
        update((record) => {
          if (record.items.some((entry) => entry.command !== undefined || entry.steer !== undefined)) {
            throw new Error('Wait for the current message to finish sending.');
          }
          const item = record.items.find((entry) => entry.id === id);
          if (item === undefined || (beforeId !== undefined && !record.items.some((entry) => entry.id === beforeId))) {
            throw new Error('The queue changed. Choose the message position again.');
          }
          if (beforeId === id) {
            return record;
          }
          const items = record.items.filter((entry) => entry.id !== id);
          const index = beforeId === undefined ? items.length : items.findIndex((entry) => entry.id === beforeId);
          items.splice(index, 0, item);
          return { ...record, items };
        }),
      ),
    acknowledge: async (id: MessageId, commandId: CommandId, placement?: string): Promise<ChatMessageQueueRecord> =>
      update((record) => {
        const item = record.items.find((entry) => entry.id === id);
        return item?.command?.commandId === commandId
          ? {
              ...record,
              afterRunId: item.command.payload.runId,
              afterPlacement: placement,
              rebasedPlacement: undefined,
              items: record.items.filter((entry) => entry.id !== id),
            }
          : record;
      }),
    end: async (id: MessageId, commandId: CommandId): Promise<ChatMessageQueueRecord> =>
      update((record) =>
        record.items.some((entry) => entry.id === id && entry.command?.commandId === commandId)
          ? { ...record, items: record.items.filter((entry) => entry.id !== id) }
          : record,
      ),
    remove: async (): Promise<void> =>
      lock(path, async () => {
        try {
          await client.unlink(path);
        } catch (error) {
          if (!isNotFound(error)) {
            throw error;
          }
        }
      }),
  };
};
