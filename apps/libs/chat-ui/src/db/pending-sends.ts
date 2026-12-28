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
import type { ChatId } from '@taucad/project-core/chat-id';
import { randomUuid } from '@taucad/utils/id';
import { startCommandIdOf } from '@taucad/agent-host/wire';
import { chatMessageQueuePath, createChatMessageQueueStore, withChatQueueLock } from '#db/chat-message-queue-store.js';
import type {
  ChatMessageQueueRecord,
  ChatMessageQueueStore,
  QueueLock,
  QueuedChatMessage,
} from '#db/chat-message-queue-store.js';
import { composerRecordPaths } from '#db/composer-record-store.js';
import type { ComposerRecordClient } from '#db/composer-record-store.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import type { CommandId } from '@taucad/agent-host/wire';

type QueueClient = Pick<ComposerRecordClient, 'readFile' | 'writeFile' | 'unlink'>;

/**
 * The pending record's path.
 *
 * @param projectId - The project's route key.
 * @returns The path, beside the project's other composer records.
 * @public
 */
export const pendingSendsPath = (projectId: WorkingCopyId): string =>
  `${composerRecordPaths.project(projectId)}/pending.json`;

/**
 * The project's pending record, as a queue store: Send enqueues into it, under its own lock.
 *
 * @param client - The Home filesystem client.
 * @param projectId - The project's route key.
 * @param lock - The queue lock; the browser's by default.
 * @returns The store.
 * @public
 */
export const createPendingSendsStore = (
  client: QueueClient,
  projectId: WorkingCopyId,
  lock: QueueLock = withChatQueueLock,
): ChatMessageQueueStore => createChatMessageQueueStore(client, pendingSendsPath(projectId), lock);

/* The per-tab Web Lock a tab holds for its whole life: another tab reads it to know the tab is still open. */
const tabLockPrefix = 'tau-outbox-tab-';
const hasLocks = (): boolean => Reflect.has(globalThis, 'navigator') && Reflect.has(navigator, 'locks');
let ownTab: string | undefined;

/**
 * This tab's id in the pending record. The first call takes the tab's lock (`tau-outbox-tab-<id>`) and holds it until
 * the tab closes, so its liveness needs no timer and no heartbeat. Every later call returns the same id.
 *
 * @returns The tab's id, the same for the tab's whole life.
 * @public
 * @example <caption>Name the sending tab on a pending Send</caption>
 * ```ts
 * import { createPendingSendsStore, outboxTab } from '@taucad/chat-ui/db/pending-sends';
 *
 * await createPendingSendsStore(client, projectId).enqueue({ ...send, tab: outboxTab() });
 * ```
 */
export const outboxTab = (): string => {
  if (ownTab === undefined) {
    ownTab = randomUuid();
    if (hasLocks()) {
      /* Never settles: the browser releases the lock only when the tab goes. */
      const forever = new Promise<never>(() => {
        /* Held for the tab's life. */
      });
      void navigator.locks.request(`${tabLockPrefix}${ownTab}`, async () => forever);
    }
  }
  return ownTab;
};

/**
 * The tabs still open on this device: those whose tab lock (`tau-outbox-tab-<id>`) is held or requested. A move reads it
 * so it never takes an open tab's unstamped Send.
 *
 * @returns The open tabs' ids; an empty set without browser locks.
 * @public
 * @example <caption>Ask whether a pending Send's tab is still open</caption>
 * ```ts
 * import { liveOutboxTabs } from '@taucad/chat-ui/db/pending-sends';
 *
 * const isOpen = (await liveOutboxTabs()).has(item.tab);
 * ```
 */
export const liveOutboxTabs = async (): Promise<ReadonlySet<string>> => {
  if (!hasLocks()) {
    return new Set();
  }
  const { held = [], pending = [] } = await navigator.locks.query();
  return new Set(
    [...held, ...pending].flatMap(({ name }) =>
      name?.startsWith(tabLockPrefix) === true ? [name.slice(tabLockPrefix.length)] : [],
    ),
  );
};

/**
 * Wait for a tab to close: this request is granted the tab's lock (`tau-outbox-tab-<id>`) once the browser released it,
 * and gives it back at once. The grant is the event, so no timer polls for it. Keep one wait per tab: each wait is a
 * lock request, and while it is briefly granted the tab reads as open.
 *
 * @param tab - The tab's id, as a pending Send names it.
 * @returns A promise that settles once the tab is gone; at once without browser locks.
 * @public
 * @example <caption>Move a closed tab's pending Sends</caption>
 * ```ts
 * import { movePendingSends, outboxTab, whenOutboxTabGone } from '@taucad/chat-ui/db/pending-sends';
 *
 * await whenOutboxTabGone(item.tab);
 * await movePendingSends(client, { projectId, chatId, tab: outboxTab() });
 * ```
 */
export const whenOutboxTabGone = async (tab: string): Promise<void> => {
  if (hasLocks()) {
    await navigator.locks.request(`${tabLockPrefix}${tab}`, async () => undefined);
  }
};

/* Inside a lock already held: the store's own transaction without taking the lock again (Web Locks do not nest). */
const held: QueueLock = async (_name, task) => task();

/** The move: the project, the chat `focusedChat` bound, and what it reads beyond the chat's queue. @public */
export type PendingMove = Readonly<{
  projectId: WorkingCopyId;
  chatId: ChatId;
  lock?: QueueLock;
  /**
   * Whether the chat's ledger already applied a command id (its `applied` set, `chat-ledger.ts`): a queued start
   * command's id is `startCommandIdOf(requestId)`. `undefined` while the chat's ledger is not read; the outbox's own advance then
   * skips an applied item when it reads the ledger.
   */
  isApplied?: (commandId: CommandId) => boolean;
  /** This tab ({@link outboxTab}): an unstamped item of another tab that is still open stays for that tab. */
  tab?: string;
  /** The open tabs; {@link liveOutboxTabs} by default. */
  liveTabs?: () => Promise<ReadonlySet<string>>;
}>;

/**
 * Move the pending items into `chatId`'s queue, the chat `focusedChat` bound in this tab. Under the pending record's
 * lock, then the chat queue's:
 *
 * 1. Each unstamped item of this tab, or of a tab that is gone, is stamped `movingTo: chatId` and the record written,
 *    before any queue write. An item already stamped keeps its stamp, so it only ever goes to the chat it is stamped
 *    for; another open tab's item waits for that tab's own chat.
 * 2. Each item stamped for this chat is appended to its queue, unless the queue already holds its id or `requestId`, or
 *    the chat's ledger already applied its start command.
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
  { projectId, chatId, lock = withChatQueueLock, isApplied, tab, liveTabs = liveOutboxTabs }: PendingMove,
): Promise<ChatMessageQueueRecord | undefined> => {
  const path = pendingSendsPath(projectId);
  return lock(path, async () => {
    const pending = createChatMessageQueueStore(client, path, held);
    const live = await liveTabs();
    const isOurs = (item: QueuedChatMessage): boolean =>
      item.movingTo === undefined && (item.tab === undefined || item.tab === tab || !live.has(item.tab));
    const stamped = await pending.update((record) =>
      record.items.some((item) => isOurs(item))
        ? { ...record, items: record.items.map((item) => (isOurs(item) ? { ...item, movingTo: chatId } : item)) }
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
          isApplied?.(startCommandIdOf(item.requestId)) === true;
        const add = mine.filter((item) => !has(item)).map(({ movingTo: _stamp, tab: _tab, ...item }) => item);
        return add.length === 0 ? record : { ...record, items: [...record.items, ...add] };
      },
    );
    await pending.update((record) => ({ ...record, items: record.items.filter((item) => item.movingTo !== chatId) }));
    return queue;
  });
};
