/**
 * Per-device message outbox beside the composer record. The Home filesystem is
 * the authority; prepared commands are immutable until the host acknowledges them.
 * Attachments have already been promoted to the chat attachment store before enqueue.
 */
import { z } from 'zod';
import { cadAgentExecutionSchema, safeValidateUiMessages } from '@taucad/chat';
import type { CadAgentExecution, MyUIMessage } from '@taucad/chat';
import { commandIdSchema, commandPayloads, runIdSchema, startCommandIdOf } from '@taucad/agent-host/wire';
import type { CommandId, HostCommand, RunId } from '@taucad/agent-host/wire';
import { composerRecordPaths } from '#db/composer-record-store.js';
import type { ComposerRecordClient } from '#db/composer-record-store.js';
import { isNotFound } from '#db/attachment-store.js';
import { attachmentReferenceOf } from '#utils/attachment.utils.js';

/**
 * What a send means, captured when the person sends it, before any asynchronous preparation.
 *
 * - `afterTerminalRunId`: the cancelled or failed run the send was made after, which it may follow.
 * - `steerRunId`: the live run the send interrupts (Queue follow-ups off, or the send-now chord): the entry is written
 *   with a steer that cancels exactly this run, as Send now writes one.
 */
export type ChatMessageQueueIntent = Readonly<{
  afterTerminalRunId?: string;
  steerRunId?: RunId;
}>;

export type QueuedStartCommand = Extract<HostCommand, { type: 'start' }>;
export type QueuedCancelCommand = Extract<HostCommand, { type: 'cancel' }>;
export type QueuedChatMessage = Readonly<{
  id: string;
  /** The run the send starts, minted when it is queued; its start command's key is `startCommandIdOf(requestId)`. */
  requestId: RunId;
  afterTerminalRunId?: string;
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
  afterRunId?: string;
  /** Accepting connection key; absent is an unqualified older receipt. */
  afterPlacement?: string;
  /** Explicit destination allowed to continue an older, unqualified receipt. */
  rebasedPlacement?: string;
}>;
export type QueueLock = <T>(name: string, task: () => Promise<T>) => Promise<T>;

/** Domain transaction lock; actual file writes and notifications still use the filesystem authority. */
export const withChatQueueLock: QueueLock = async (name, task) => {
  if (!Reflect.has(globalThis, 'navigator') || !Reflect.has(navigator, 'locks')) {
    throw new Error('Queued messages require browser lock support. Your message has not been sent.');
  }
  return navigator.locks.request(`tau-chat-queue:${name}`, task);
};

export const chatMessageQueuePath = (projectId: string, chatId: string): string =>
  composerRecordPaths.chat(projectId, chatId).replace(/\.json$/u, '/queue.json');

const itemSchema = z.strictObject({
  id: z.string().min(1),
  requestId: runIdSchema,
  afterTerminalRunId: z.string().min(1).optional(),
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
  afterRunId: z.string().min(1).optional(),
  afterPlacement: z.string().min(1).optional(),
  rebasedPlacement: z.string().min(1).optional(),
});
const emptyRecord: ChatMessageQueueRecord = { version: 1, items: [] };

const validate = async (input: unknown, source: 'saved' | 'updated'): Promise<ChatMessageQueueRecord> => {
  const parsed = recordSchema.safeParse(input);
  if (!parsed.success) {
    /* A send queued before run and command ids had their own kinds holds a request id: it is refused, not migrated. */
    throw new Error(
      source === 'saved'
        ? 'Queued messages could not be read. The saved file has been preserved.'
        : 'Queued delivery is not well formed.',
      { cause: parsed.error },
    );
  }
  const record = parsed.data;
  if (record.items.length === 0) {
    return { ...record, items: [] };
  }
  const messages = await safeValidateUiMessages(record.items.map((item) => item.message));
  if (!messages.success) {
    throw new Error('Queued messages could not be read. The saved file has been preserved.', { cause: messages.error });
  }
  const ids = new Set<string>();
  const requests = new Set<string>();
  const items = record.items.map((item, index): QueuedChatMessage => {
    const message = messages.data[index]!;
    if (message.role !== 'user' || message.id !== item.id || ids.has(item.id) || requests.has(item.requestId)) {
      throw new Error('Queued message identities are invalid. The saved file has been preserved.');
    }
    ids.add(item.id);
    requests.add(item.requestId);
    if (message.parts.some((part) => part.type === 'file' && attachmentReferenceOf(part) === undefined)) {
      throw new Error(
        source === 'saved'
          ? 'Queued messages could not be read. The saved file has been preserved.'
          : 'Save attachments before queueing this message.',
      );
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

/** One transaction always re-reads under the shared lock, so independent tabs cannot overwrite each other. */
export type ChatMessageQueueStore = {
  readonly path: string;
  read(): Promise<ChatMessageQueueRecord>;
  update(change: (record: ChatMessageQueueRecord) => ChatMessageQueueRecord): Promise<ChatMessageQueueRecord>;
  exclusive<T>(task: () => Promise<T>): Promise<T>;
  enqueue(item: QueuedChatMessage): Promise<ChatMessageQueueRecord>;
  change(
    id: string,
    change: (item: QueuedChatMessage) => QueuedChatMessage | undefined,
  ): Promise<ChatMessageQueueRecord>;
  move(id: string, beforeId: string | undefined): Promise<ChatMessageQueueRecord>;
  acknowledge(id: string, commandId: CommandId, placement?: string): Promise<ChatMessageQueueRecord>;
  /**
   * HA-I4 (HA4): the host answered the item's command applied with nothing to do (`not-applied`), so it ends without a
   * receipt: no run started, and the next item's terminal barrier stays where it was.
   */
  end(id: string, commandId: CommandId): Promise<ChatMessageQueueRecord>;
  remove(): Promise<void>;
};
export const createChatMessageQueueStore = (
  client: Pick<ComposerRecordClient, 'readFile' | 'writeFile' | 'unlink'>,
  path: string,
  lock: QueueLock = withChatQueueLock,
): ChatMessageQueueStore => {
  const read = async (): Promise<ChatMessageQueueRecord> => {
    try {
      return await validate(JSON.parse(new TextDecoder().decode(await client.readFile(path))), 'saved');
    } catch (error) {
      if (isNotFound(error)) {
        return emptyRecord;
      }
      throw error;
    }
  };
  const update = async (
    change: (record: ChatMessageQueueRecord) => ChatMessageQueueRecord,
  ): Promise<ChatMessageQueueRecord> =>
    lock(path, async () => {
      const current = await read();
      const next = change(current);
      if (next === current) {
        return current;
      }
      const valid = await validate(next, 'updated');
      await client.writeFile(path, new TextEncoder().encode(`${JSON.stringify(valid)}\n`));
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
      id: string,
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
    move: async (id: string, beforeId: string | undefined): Promise<ChatMessageQueueRecord> =>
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
    acknowledge: async (id: string, commandId: CommandId, placement?: string): Promise<ChatMessageQueueRecord> =>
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
    end: async (id: string, commandId: CommandId): Promise<ChatMessageQueueRecord> =>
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
