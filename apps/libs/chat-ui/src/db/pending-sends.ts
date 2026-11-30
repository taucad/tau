/**
 * The per-project pending record (STO-25 E2d; filesystem speed unified design revision 8, End state C's outbox rule).
 *
 * The outbox is keyed by chat (`chatMessageQueuePath`), so a Send made before `focusedChat` on a route that names no chat
 * has no queue to go to. It goes here instead: one record per project, beside the project's composer records
 * (`unread.json`, `placements.json`), with the queue's record shape and validation, written under the queue's own lock
 * (`tau-chat-queue:<path>`). A build that predates it never reads it.
 *
 * When `focusedChat` binds in a tab of the device, {@link movePendingSends} moves the items into that chat's queue, once
 * per device across tabs and across a crash, with no timer. Locks are taken pending record first, then the chat's
 * queue, everywhere.
 *
 * @module
 */
import { chatMessageQueuePath, createChatMessageQueueStore, withChatQueueLock } from '#db/chat-message-queue-store.js';
import type {
  ChatMessageQueueRecord,
  ChatMessageQueueStore,
  QueueLock,
  QueuedChatMessage,
} from '#db/chat-message-queue-store.js';
import { composerRecordPaths } from '#db/composer-record-store.js';
import type { ComposerRecordClient } from '#db/composer-record-store.js';

type QueueClient = Pick<ComposerRecordClient, 'readFile' | 'writeFile' | 'unlink'>;

/**
 * The pending record's path.
 *
 * @param projectId - The project.
 * @returns The path, beside the project's other composer records.
 * @public
 */
export const pendingSendsPath = (projectId: string): string => `${composerRecordPaths.project(projectId)}/pending.json`;

/**
 * The project's pending record, as a queue store: Send enqueues into it, under its own lock.
 *
 * @param client - The Home filesystem client.
 * @param projectId - The project.
 * @param lock - The queue lock; the browser's by default.
 * @returns The store.
 * @public
 */
export const createPendingSendsStore = (
  client: QueueClient,
  projectId: string,
  lock: QueueLock = withChatQueueLock,
): ChatMessageQueueStore => createChatMessageQueueStore(client, pendingSendsPath(projectId), lock);

/* Inside a lock already held: the store's own transaction without taking the lock again (Web Locks do not nest). */
const held: QueueLock = async (_name, task) => task();

/** The move: the project, the chat `focusedChat` bound, and what it reads beyond the chat's queue. @public */
export type PendingMove = Readonly<{
  projectId: string;
  chatId: string;
  lock?: QueueLock;
  /**
   * Whether the chat's ledger already applied a command id (its `applied` set, `chat-ledger.ts`): a queued start
   * command's id is its `requestId`. `undefined` while the chat's ledger is not read; the outbox's own advance then
   * skips an applied item when it reads the ledger.
   */
  isApplied?: (commandId: string) => boolean;
}>;

/**
 * Move the pending items into `chatId`'s queue, the chat `focusedChat` bound in this tab. Under the pending record's
 * lock, then the chat queue's:
 *
 * 1. Each unstamped item is stamped `movingTo: chatId` and the record written, before any queue write. An item already
 *    stamped keeps its stamp, so it only ever goes to the chat it is stamped for.
 * 2. Each item stamped for this chat is appended to its queue, unless the queue already holds its id or `requestId`, or
 *    the chat's ledger already applied its `requestId`.
 * 3. The items stamped for this chat are removed from the pending record.
 *
 * A crash after 1 leaves stamped items that the next move sends only to their chat; a crash after 2 leaves items that
 * the next move's step 2 skips. So each item reaches one chat once per device.
 *
 * @param client - The Home filesystem client.
 * @param move - The project, the chat `focusedChat` bound, the lock, and the chat ledger's `applied` set when it is read.
 * @returns The chat's queue after the move, or `undefined` when nothing was stamped for this chat.
 * @public
 */
export const movePendingSends = async (
  client: QueueClient,
  { projectId, chatId, lock = withChatQueueLock, isApplied }: PendingMove,
): Promise<ChatMessageQueueRecord | undefined> => {
  const path = pendingSendsPath(projectId);
  return lock(path, async () => {
    const pending = createChatMessageQueueStore(client, path, held);
    const stamp = (item: QueuedChatMessage): QueuedChatMessage =>
      item.movingTo === undefined ? { ...item, movingTo: chatId } : item;
    const stamped = await pending.update((record) =>
      record.items.some((item) => item.movingTo === undefined)
        ? { ...record, items: record.items.map((item) => stamp(item)) }
        : record,
    );
    const mine = stamped.items.filter((item) => item.movingTo === chatId);
    if (mine.length === 0) {
      return undefined;
    }
    const queue = await createChatMessageQueueStore(client, chatMessageQueuePath(projectId, chatId), lock).update(
      (record) => {
        const has = (item: QueuedChatMessage): boolean =>
          record.items.some((entry) => entry.id === item.id || entry.requestId === item.requestId) ||
          isApplied?.(item.requestId) === true;
        const add = mine.filter((item) => !has(item)).map(({ movingTo: _stamp, ...item }) => item);
        return add.length === 0 ? record : { ...record, items: [...record.items, ...add] };
      },
    );
    await pending.update((record) => ({ ...record, items: record.items.filter((item) => item.movingTo !== chatId) }));
    return queue;
  });
};
