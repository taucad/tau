/**
 * The chat store's contract, which the project library and the app's chat file store share. `apps/ui`'s
 * `createChatFileStore` implements it.
 *
 * @module
 */
import type { ChatId, ChatStartupRequestId } from '@taucad/project-core/chat-id';
import type { Chat } from '@taucad/chat';
import type { AgentHostId } from '@taucad/project-core/agent-host-id';
import type { ChatRecord } from '@taucad/chat/schemas';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { PartialDeep } from 'type-fest';
import type { ChatName } from '@taucad/project-core/stored-chat-id';

/** What an empty-cancel restore writes. @public */
export type CommitCancelledDraftRestoreInput = {
  messages: Chat['messages'];
  clearStartupRequestId?: ChatStartupRequestId;
};

/**
 * A working copy as the chat surfaces name it: its key, which addresses its chats, and the project it holds, which a new
 * chat's record names. @public
 */
export type ChatWorkingCopy = Readonly<{ workingCopyId: WorkingCopyId; projectId: ProjectId }>;

/** A chat as an all-chats read lists it, with the working copy that holds it: the record names only its project. @public */
export type WorkingCopyChat<Row extends Chat | ChatRecord = Chat> = Readonly<{
  workingCopyId: WorkingCopyId;
  chat: Row;
}>;

/**
 * The chat store's contract, over files.
 *
 * A chat is `.tau/chats/<chatId>/chat.json` inside its project, so this is a
 * *separate* contract from the app's `StorageProvider`: the browser object store
 * knows nothing about chats any more (D25, A30, W17). The implementation is
 * `createChatFileStore` in `apps/ui`.
 *
 * The atomicity rules the object store honoured are unchanged and still apply,
 * with a per-chat lock over a read-modify-write of one file in place of a
 * transaction:
 *  - `updateChat` merges and writes under one lock.
 *  - The field-scoped helpers (`patchChat`, `touchChatRecency`,
 *    `softDeleteChat`) mutate only the named slot.
 *
 * The composer — draft, message edits, unread — is not a chat field; it lives
 * in this device's composer records (`@taucad/chat-ui/db/composer-record-store`).
 *  - Concurrent callers for the same id must not lose writes.
 *
 * A chat is addressed by the working copy that holds it and its id, never by its id alone (project identity blueprint,
 * audit row 24): two copies of one project hold the same chat ids, and a chat in one copy is never found through
 * another. The working copy names the directory (`/projects/<workingCopyId>`); the record's `resourceId` is the
 * project's id, which travels with the record to other devices (F6, I12).
 *
 * @public
 */
/** A chat this page created: minted by `generateChatId`, so its id is a chat id, unlike a stored record's. @public */
export type CreatedChat = Chat & Readonly<{ id: ChatId }>;

/**
 * Chat records keyed by their stored id. The writes only an open chat makes (recency, its generated name, its startup
 * request, a cancelled draft, its placement) take a `ChatId`; reading, listing, field writes such as rename, archive and
 * restore, re-keying and removing take the id as the record names it, so a chat an earlier build stored under an id the
 * kind refuses stays listed, readable, archivable and deletable (branded ids ID2, OQ-B5: refused per row, never lost).
 */
export type ChatStorage = {
  /** Create a chat in a working copy; its record names `projectId`, the project that copy holds. */
  createChat(
    workingCopyId: WorkingCopyId,
    projectId: ProjectId,
    chat: Omit<Chat, 'id' | 'resourceId' | 'createdAt' | 'updatedAt' | 'recencyAt'> & {
      id?: ChatId;
    },
  ): Promise<CreatedChat>;
  createNavigationRepairChat(workingCopyId: WorkingCopyId, projectId: ProjectId): Promise<CreatedChat>;
  /**
   * Legacy partial-merge update. Prefer the field-scoped helpers below for new
   * code; this is retained for the full-row replacement path.
   */
  updateChat(workingCopyId: WorkingCopyId, chatId: ChatName, update: PartialDeep<Chat>): Promise<Chat | undefined>;
  applyGeneratedChatName(workingCopyId: WorkingCopyId, chatId: ChatId, name: string): Promise<Chat | undefined>;
  /**
   * Atomic, field-scoped writer for a single top-level chat field. Preferred
   * over `updateChat` for all single-field writes — eliminates the
   * read-modify-write race that lets one field's write undo another's.
   */
  patchChat<K extends keyof Chat>(
    workingCopyId: WorkingCopyId,
    chatId: ChatName,
    key: K,
    value: Chat[K],
  ): Promise<Chat | undefined>;
  /**
   * The device-relative Tau placement (`origin`, a `loopback:` daemon) a record written before placement moved to the
   * device still carries (XD2), when `accept` holds for it: the caller adopts it into this device's placements. The
   * record is never written by this: no device can prove the host is its own. Answered from the record's last read
   * where there is one. A write that sets the chat's `activeExecution` drops the host (it is superseded); every other
   * write keeps it.
   */
  adoptLegacyChatPlacement?(
    workingCopyId: WorkingCopyId,
    chatId: ChatId,
    accept: (hostId: AgentHostId) => Promise<boolean>,
  ): Promise<AgentHostId | undefined>;
  /** Advance user-action recency monotonically. */
  touchChatRecency(workingCopyId: WorkingCopyId, chatId: ChatId, requestedAt: number): Promise<Chat | undefined>;
  /**
   * Atomic one-shot startup request consumption. Clears the startup request
   * only when the persisted id still matches `requestId`; returns undefined
   * when the request is missing, already consumed, or stale.
   */
  consumeChatStartupRequest(
    workingCopyId: WorkingCopyId,
    chatId: ChatId,
    requestId: ChatStartupRequestId,
  ): Promise<Chat | undefined>;
  /**
   * Atomic empty-cancel restore. Replaces the transcript, optionally clearing
   * the matching one-shot startup request in the same transaction. The
   * restored draft goes to the chat's composer record, not here.
   */
  commitCancelledDraftRestore(
    workingCopyId: WorkingCopyId,
    chatId: ChatId,
    input: CommitCancelledDraftRestoreInput,
  ): Promise<Chat | undefined>;
  /**
   * Atomic soft-delete: sets `deletedAt` and bumps `updatedAt` in one txn.
   */
  softDeleteChat(workingCopyId: WorkingCopyId, chatId: ChatName): Promise<Chat | undefined>;
  /** One chat of one working copy; `undefined` when that copy holds none by this id. */
  getChat(workingCopyId: WorkingCopyId, chatId: ChatName): Promise<Chat | undefined>;
  /** Navigation metadata of every working copy's chats, each with its copy, without deriving a transcript. */
  getAllChatRecords(options?: { includeDeleted?: boolean }): Promise<Array<WorkingCopyChat<ChatRecord>>>;
  /** The chat records one working copy holds. */
  getChatRecordsForResource(
    workingCopyId: WorkingCopyId,
    options?: { includeDeleted?: boolean },
  ): Promise<ChatRecord[]>;
  getAllChats(options?: { includeDeleted?: boolean }): Promise<WorkingCopyChat[]>;
  /** The chats one working copy holds. */
  getChatsForResource(workingCopyId: WorkingCopyId, options?: { includeDeleted?: boolean }): Promise<Chat[]>;
  /**
   * This device's own log of a chat (`events.jsonl`) as it is now, empty when it has none. A headless reader's bytes
   * (W30): nothing is opened, locked or kept, so a caller that must trust them holds the chat's lease while it reads.
   */
  readChatLog(workingCopyId: WorkingCopyId, chatId: ChatName): Promise<Uint8Array<ArrayBuffer>>;
  deleteChat(workingCopyId: WorkingCopyId, chatId: ChatName): Promise<void>;
  /** Irreversibly remove an archived chat from discovery, retaining its sync tombstone. */
  purgeChat(workingCopyId: WorkingCopyId, chatId: ChatName): Promise<void>;
  /** Write one chat record as given into a working copy, for replaying a project creation. */
  putChatRecord(workingCopyId: WorkingCopyId, chat: Chat): Promise<void>;
};
