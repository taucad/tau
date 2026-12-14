import type { QueueLock } from '@taucad/chat-ui/db/chat-message-queue-store';
import { chatMessageQueuePath, createChatMessageQueueStore } from '@taucad/chat-ui/db/chat-message-queue-store';
import { chatRatingPath, createChatRatingStore } from '@taucad/chat-ui/db/chat-rating-store';
import type { PartialDeep } from 'type-fest';
import deepmerge from 'deepmerge';
import { safeValidateUiMessages } from '@taucad/chat';
import type { Chat, TauAgentHostId } from '@taucad/chat';
import type { ChatRecord } from '@taucad/chat/schemas';
import { parseChatRecord, serializeChatRecord } from '@taucad/chat/schemas';
import { chatLogFileName, chatRecordFileName, chatRecordsPath } from '@taucad/revisions';
import { errorCategory, idPrefix } from '@taucad/types/constants';
import { isRecord } from '@taucad/utils/schema';
import { isNotFound } from '@taucad/chat-ui/db/attachment-store';
import { composerRecordPaths, createComposerRecordStore } from '@taucad/chat-ui/db/composer-record-store';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { registrationProbeChatId } from '@taucad/ui-core/lib/chat-observation-guard';
import type {
  ChatStorage,
  ChatWorkingCopy,
  CommitCancelledDraftRestoreInput,
  CreatedChat,
  WorkingCopyChat,
} from '@taucad/project-library/types/chat-storage.types';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { getChatRecencyAt } from '@taucad/chat-ui/utils/chat-recency.utils';
import { chatPlacementOf, portableExecutionOf, withChatPlacement } from '@taucad/chat-ui/utils/chat-execution';
import { chatStartupRequestIdSchema, generateChatId } from '@taucad/project-core/chat-id';
import type { ChatId } from '@taucad/project-core/chat-id';

/**
 * The chat store, on the filesystem.
 *
 * A chat is files (D25, A30): `.tau/chats/<chatId>/chat.json` is the record and
 * `events.jsonl` beside it is the session log, both inside the project they
 * belong to, so a chat reaches a second device by the same fetch that brings the
 * project and no chat-specific sync plane exists. This module replaces the chat
 * half of `IndexedDbStorageProvider` outright — there is no dual reader and no
 * migration (A31/I15).
 *
 * Two things the object store gave for free have to be built here:
 *
 * - **Which working copy a chat is in.** IndexedDB had one table keyed by chat
 *   id; the filesystem has one directory per working copy, and two copies of one
 *   project hold the same chat ids. Every call names the working copy, whose
 *   route is the directory (`/projects/<workingCopyId>`), so a chat is keyed by
 *   `(workingCopyId, chatId)` and nothing searches the device for a chat id
 *   (project identity blueprint, audit row 24). The record's `resourceId` stays
 *   the project's id: it travels with the record to other devices (F6, I12).
 * - **Atomicity.** IndexedDB gave a `get -> put` transaction; here it is the
 *   same per-chat {@link KeyedMutex} the object store already used, over a
 *   read-modify-write of one file. That serialises this document's writers,
 *   which is what the store's contract asks for
 *   (`docs/policy/storage-policy.md`) — ponytail: a cross-tab writer is fenced
 *   by the file service's own coordinator, and if two tabs ever need a stricter
 *   order the upgrade is a Web Lock keyed on the chat id, as the revision port
 *   already does for refs.
 *
 * `messages` never reaches `chat.json` (P26). The session log's projection owns
 * the transcript; this store reads only metadata. Before the host acknowledges
 * the first Start, `startupRequest.message` is a durable command intent that
 * can be displayed as one pending message after a reload.
 *
 * The composer — draft, message edits, unread — is not the chat's at all: it is
 * this device's composer records (blueprint D3, W8), and this module only
 * removes a deleted chat's record.
 *
 * Neither is a device's placement. `activeExecution` is the chat's intent, so a
 * Tau execution's device-relative host (`desktop`, `origin`, a loopback daemon)
 * is dropped on every read and every write (`portableExecutionOf`): absent is
 * what "local placement" reads as on every device, and a record another device
 * wrote before this rule reads the same way (cross-device chat handoff, XD2).
 */

const defaultNavigationChatName = 'New chat';

const invalidStartupError: NonNullable<Chat['error']> = {
  category: errorCategory.generic,
  code: 'HISTORY_INVALID',
  title: 'Could not restore the starting message',
  message: 'The saved starting message is invalid. This chat cannot start until its history is repaired.',
};

/**
 * Whether `id` is a startup request id as builds before the startup request id kind minted it: the HTTP request
 * prefix, then anything (branded ids R6).
 */
const isLegacyStartupRequestId = (id: string): boolean =>
  id.startsWith(`${idPrefix.request}_`) && id.length > idPrefix.request.length + 1;

/* A working copy's route is `/projects/<workingCopyId>` (`projectRoute` in `@taucad/filesystem`). */
const chatDirectory = (workingCopyId: WorkingCopyId, chatId: string): string =>
  `/projects/${workingCopyId}/${chatRecordsPath(chatId)}`;

const recordPath = (workingCopyId: WorkingCopyId, chatId: string): string =>
  `${chatDirectory(workingCopyId, chatId)}/${chatRecordFileName}`;

const chatsDirectory = (workingCopyId: WorkingCopyId): string => `/projects/${workingCopyId}/.tau/chats`;

/**
 * What a chat list asks of each chat directory in its one call (FW6): the record, and, of a directory without one,
 * whether this device's log or another device's segment is there, as {@link readChatDirectory} asks file by file.
 */
const chatChildren = { read: [chatRecordFileName], probe: [chatLogFileName, 'events/*.jsonl'] } as const;

const recordDecoder = new TextDecoder();

/** Whether a host refused a call it does not serve, rather than failing one it does. */
const isUnsupported = (error: unknown): boolean =>
  error instanceof Error &&
  ((error as { code?: unknown }).code === 'ENOTSUP' || error.message.includes('Unknown method: readChildren'));

/** The directories a chat holds: other devices' segments, and attachments. Every other entry is a file. */
const purgedDirectories: ReadonlySet<string> = new Set(['events', 'attachments']);

/**
 * What a chat directory holding only a log reads as, until its record lands. It names the project its working copy
 * holds; a copy this profile does not list names none, an empty `resourceId` no project id equals, and is never written.
 */
const placeholderRecord = (projectId: ProjectId | undefined, chatId: string): Chat => ({
  id: chatId,
  resourceId: projectId ?? '',
  name: defaultNavigationChatName,
  messages: [],
  createdAt: 0,
  updatedAt: 0,
});

/** One chat of one working copy: the store's key for it (audit row 24). */
type ChatKey = Readonly<{ workingCopyId: WorkingCopyId; chatId: string }>;

/** A chat record without a device's placement: see the module header. */
const withPortableExecution = <Row extends Pick<Chat, 'activeExecution'>>(record: Row): Row => {
  const activeExecution = portableExecutionOf(record.activeExecution);
  return activeExecution === record.activeExecution ? record : { ...record, activeExecution };
};

/**
 * The slice of the worker filesystem client the chat store needs. @internal
 *
 * A chat record is text; the composer record the delete paths remove is bytes
 * in the same path space, so `readFile` carries both of the worker client's
 * arms and this type satisfies `ComposerRecordClient` without a second client.
 */
export type ChatStoreClient = {
  readFile: {
    (path: string, options: 'utf8'): Promise<string>;
    (path: string): Promise<Uint8Array<ArrayBuffer>>;
  };
  writeFile: (path: string, data: string | Uint8Array<ArrayBuffer>) => Promise<void>;
  readdir: (path: string) => Promise<string[]>;
  exists: (path: string) => Promise<boolean>;
  unlink: (path: string) => Promise<void>;
  rmdir: (path: string, options?: { recursive?: boolean }) => Promise<void>;
  /**
   * One directory's children and a few named files in each, in one bridge call (project-library fast path FW6). Absent
   * on a peer that predates it; the chat lists then read file by file.
   */
  readChildren?: (
    path: string,
    options: Readonly<{ read: readonly string[]; probe?: readonly string[] }>,
  ) => Promise<Array<[name: string, files: Array<Uint8Array<ArrayBuffer> | 'missing'>, present: string[]]>>;
};

/** The chat store's client and the working copies it lists chats of. @internal */
export type ChatFileStoreOptions = {
  readonly queueLock?: QueueLock;
  readonly client: ChatStoreClient;
  /** The same records over connections that declared the background lane (FW4): the all-chats reads use it. */
  readonly backgroundClient?: ChatStoreClient;
  /**
   * Every working copy this profile lists, deleted ones included: the all-chats reads list each, and a chat directory
   * holding only a log names the project its copy holds. Never used to find a chat by id (audit row 24).
   */
  readonly workingCopies: () => Promise<readonly ChatWorkingCopy[]>;
};

const isDeleted = (chat: Chat | ChatRecord): boolean => chat.deletedAt !== undefined;

const valuesEqual = (left: unknown, right: unknown): boolean => {
  if (left === right) {
    return true;
  }
  if (left === undefined || right === undefined || left === null || right === null) {
    return false;
  }
  return JSON.stringify(left) === JSON.stringify(right);
};

/**
 * Create the filesystem-backed chat store.
 *
 * @param options - The worker filesystem client and the project inventory.
 * @returns The chat half of the storage contract, over files.
 * @internal
 */
// oxlint-disable-next-line tau-lint/require-public-export-jsdoc -- @internal, app-scoped.
export function createChatFileStore(options: ChatFileStoreOptions): ChatStorage {
  /** One lock per chat of one working copy: two copies' chats of one id are two documents. */
  const mutex = new KeyedMutex<string>();
  const lockKey = (workingCopyId: WorkingCopyId, chatId: string): string => `${workingCopyId}/${chatId}`;

  /** The project a working copy holds, as this profile lists it; `undefined` for a copy it does not list. */
  const projectOf = async (workingCopyId: WorkingCopyId): Promise<ProjectId | undefined> => {
    const copies = await options.workingCopies();
    return copies.find((copy) => copy.workingCopyId === workingCopyId)?.projectId;
  };

  const hydrate = async (record: ChatRecord): Promise<Chat> => {
    const request: unknown = record.startupRequest;
    if (request === undefined) {
      return { ...record, messages: [] };
    }
    const envelope = isRecord(request) ? request : undefined;
    const requestId: unknown = envelope?.['id'];
    if (typeof requestId === 'string' && isLegacyStartupRequestId(requestId)) {
      /* A startup request an earlier build minted under the `req_` prefix it shared with HTTP requests is not read as
       * one (branded ids R6): this chat alone loads without it, as one whose first message was never asked to run. */
      console.warn(
        `[chat-file-storage] Chat ${record.id} keeps a startup request from an earlier build; it is dropped.`,
      );
      const { startupRequest: _unread, ...rest } = record;
      return { ...rest, messages: [] };
    }
    const validEnvelope =
      envelope !== undefined &&
      chatStartupRequestIdSchema.safeParse(requestId).success &&
      envelope['kind'] === 'regenerate-tail' &&
      typeof envelope['messageId'] === 'string' &&
      envelope['messageId'].length > 0 &&
      (envelope['source'] === 'homepage-initial-message' ||
        envelope['source'] === 'fix-with-ai-new-chat' ||
        envelope['source'] === 'resolve-conflict-new-chat') &&
      Number.isSafeInteger(envelope['createdAt']) &&
      typeof envelope['createdAt'] === 'number' &&
      envelope['createdAt'] >= 0;
    const result = validEnvelope ? await safeValidateUiMessages([envelope['message']]) : undefined;
    const message = result?.success ? result.data[0] : undefined;
    if (message?.role === 'user' && message.id === envelope?.['messageId'] && message.metadata?.status === 'pending') {
      return { ...record, messages: [message] };
    }
    return {
      ...record,
      messages: [],
      error: invalidStartupError,
    };
  };

  /**
   * The legacy device-relative host each chat's record held when this store last read or wrote it (XD2), per working
   * copy: the store's only index, keyed by `(workingCopyId, chatId)`.
   */
  const legacyHosts = new Map<WorkingCopyId, Map<string, TauAgentHostId | undefined>>();
  const legacyHostsOf = (workingCopyId: WorkingCopyId): Map<string, TauAgentHostId | undefined> => {
    let hosts = legacyHosts.get(workingCopyId);
    if (hosts === undefined) {
      hosts = new Map();
      legacyHosts.set(workingCopyId, hosts);
    }
    return hosts;
  };

  /**
   * The record reads, through one client: the store's own, or the one whose connections declared the background
   * lane (FW4), for the all-chats reads nobody waits on one by one. Both fill the same caches.
   */
  const readsThrough = (client: ChatStoreClient) => {
    const readText = async (path: string): Promise<string | undefined> => {
      try {
        return await client.readFile(path, 'utf8');
      } catch {
        return undefined;
      }
    };

    /**
     * A chat record as `chat.json` holds it, a placement written before placement moved to the device included. Only
     * the write path and {@link ChatStorage.adoptLegacyChatPlacement} read it so: everything else reads {@link readRecord}.
     */
    const readStoredRecord = async (workingCopyId: WorkingCopyId, chatId: string): Promise<ChatRecord | undefined> => {
      const text = await readText(recordPath(workingCopyId, chatId));
      const record = text === undefined ? undefined : parseChatRecord(text);
      if (record === undefined) {
        legacyHosts.get(workingCopyId)?.delete(chatId);
        return undefined;
      }
      legacyHostsOf(workingCopyId).set(record.id, chatPlacementOf(record.activeExecution));
      return record;
    };

    const readRecord = async (workingCopyId: WorkingCopyId, chatId: string): Promise<ChatRecord | undefined> => {
      const record = await readStoredRecord(workingCopyId, chatId);
      return record === undefined ? undefined : withPortableExecution(record);
    };

    /**
     * One chat directory, record or no record.
     *
     * Fetch projects segments and `chat.json` as separate writes. A log-only
     * directory stays discoverable, but its transcript belongs to the projection
     * subscriber, not this metadata store.
     */
    const readChatDirectory = async (workingCopyId: WorkingCopyId, chatId: string): Promise<Chat | undefined> => {
      // The registration probe is one id in every project. A leftover empty log is not a chat.
      if (chatId === registrationProbeChatId) {
        return undefined;
      }
      const record = await readRecord(workingCopyId, chatId);
      if (record !== undefined) {
        return hydrate(record);
      }
      const directory = chatDirectory(workingCopyId, chatId);
      const ownLog = await client.exists(`${directory}/${chatLogFileName}`);
      let foreignLog = false;
      if (!ownLog) {
        try {
          const entries = await client.readdir(`${directory}/events`);
          foreignLog = entries.some((name) => name.endsWith('.jsonl'));
        } catch {
          // This chat has no projected foreign segment yet.
        }
      }
      if (!ownLog && !foreignLog) {
        return undefined;
      }
      return placeholderRecord(await projectOf(workingCopyId), chatId);
    };

    /** Read navigation metadata without deriving a host-log transcript. */
    const readChatRecord = async (workingCopyId: WorkingCopyId, chatId: string): Promise<ChatRecord | undefined> => {
      const record = await readRecord(workingCopyId, chatId);
      if (record !== undefined) {
        return record.recencyAt === undefined ? { ...record, recencyAt: getChatRecencyAt(record) } : record;
      }
      const chat = await readChatDirectory(workingCopyId, chatId);
      if (chat === undefined) {
        return undefined;
      }
      const { messages: _messages, ...metadata } = chat;
      return { ...metadata, recencyAt: getChatRecencyAt(chat) };
    };

    /**
     * Every chat in one working copy, as one row each, in one bridge call where the connection serves `readChildren`
     * (FW6). Each row is what the file-by-file read gives: `fromRecord` of a readable record, `fromLog` of a directory
     * holding only a log, nothing for the registration probe or a directory with neither. A record that does not parse
     * is left to `perChat`, which also looks for its logs. Without the call, or when it fails, every directory is read
     * by `perChat`, as before.
     */
    const listWorkingCopy = async <Row extends { purgedAt?: number }>(
      workingCopyId: WorkingCopyId,
      reads: Readonly<{
        perChat: (workingCopyId: WorkingCopyId, chatId: string) => Promise<Row | undefined>;
        fromRecord: (record: ChatRecord) => Promise<Row> | Row;
        fromLog: (projectId: ProjectId | undefined, chatId: string) => Row;
      }>,
    ): Promise<Row[]> => {
      const batched = await readChatChildren(workingCopyId);
      let rows: Array<Row | undefined>;
      if (batched === undefined) {
        let ids: string[];
        try {
          ids = await client.readdir(chatsDirectory(workingCopyId));
        } catch {
          return [];
        }
        rows = await Promise.all(ids.map(async (chatId) => reads.perChat(workingCopyId, chatId)));
      } else {
        const listed = new Set<string>();
        const hosts = legacyHostsOf(workingCopyId);
        /* Asked once per list, and only when a directory holds a log and no record. */
        let projectId: Promise<ProjectId | undefined> | undefined;
        rows = await Promise.all(
          batched.map(async ([chatId, [bytes], present]) => {
            if (chatId === registrationProbeChatId) {
              return undefined;
            }
            const record =
              bytes === undefined || bytes === 'missing' ? undefined : parseChatRecord(recordDecoder.decode(bytes));
            if (record !== undefined) {
              listed.add(record.id);
              hosts.set(record.id, chatPlacementOf(record.activeExecution));
              return reads.fromRecord(withPortableExecution(record));
            }
            if (bytes !== undefined && bytes !== 'missing') {
              listed.add(chatId);
              return reads.perChat(workingCopyId, chatId);
            }
            if (present.length === 0) {
              return undefined;
            }
            listed.add(chatId);
            hosts.delete(chatId);
            projectId ??= projectOf(workingCopyId);
            return reads.fromLog(await projectId, chatId);
          }),
        );
        /* A directory the call left out holds no record: forget a legacy host read from one, as a record read does. */
        for (const chatId of hosts.keys()) {
          if (!listed.has(chatId)) {
            hosts.delete(chatId);
          }
        }
      }
      return rows.filter((row): row is Row => row !== undefined && row.purgedAt === undefined);
    };

    /*
     * A host that predates `readChildren` refuses it (`Unknown method: readChildren`, or `ENOTSUP` from a client that
     * knows), and keeps refusing it: asked once, it is not asked again through this client. Another method a relaying
     * host lacks is a failure like any other.
     */
    let batchedRefused = false;

    /** One working copy's chat directories in one call, or `undefined` where the connection serves none or it fails. */
    const readChatChildren = async (workingCopyId: WorkingCopyId) => {
      if (client.readChildren === undefined || batchedRefused) {
        return undefined;
      }
      try {
        return await client.readChildren(chatsDirectory(workingCopyId), chatChildren);
      } catch (error) {
        if (isUnsupported(error)) {
          batchedRefused = true;
        }
        return undefined;
      }
    };

    const listChats = async (workingCopyId: WorkingCopyId): Promise<Chat[]> =>
      listWorkingCopy(workingCopyId, {
        perChat: readChatDirectory,
        fromRecord: hydrate,
        fromLog: placeholderRecord,
      });

    const listChatRecords = async (workingCopyId: WorkingCopyId): Promise<ChatRecord[]> =>
      listWorkingCopy(workingCopyId, {
        perChat: readChatRecord,
        fromRecord: (record) =>
          record.recencyAt === undefined ? { ...record, recencyAt: getChatRecencyAt(record) } : record,
        fromLog: (projectId, chatId) => {
          const { messages: _messages, ...metadata } = placeholderRecord(projectId, chatId);
          return { ...metadata, recencyAt: getChatRecencyAt(metadata) };
        },
      });

    return {
      readStoredRecord,
      readRecord,
      readChatDirectory,
      listChats,
      listChatRecords,
    };
  };
  const { readStoredRecord, readRecord, readChatDirectory, listChats, listChatRecords } = readsThrough(options.client);
  /** The all-chats reads' lane: background when the caller gave a background client. */
  const allChatsReads = options.backgroundClient === undefined ? undefined : readsThrough(options.backgroundClient);

  /** Every listed working copy's rows, each with its copy. */
  const listAll = async <Row extends Chat | ChatRecord>(
    list: (workingCopyId: WorkingCopyId) => Promise<Row[]>,
    includeDeleted: boolean,
  ): Promise<Array<WorkingCopyChat<Row>>> => {
    const copies = await options.workingCopies();
    const perCopy = await Promise.all(
      copies.map(async ({ workingCopyId }) => {
        const rows = await list(workingCopyId);
        return rows.filter((chat) => includeDeleted || !isDeleted(chat)).map((chat) => ({ workingCopyId, chat }));
      }),
    );
    return perCopy.flat();
  };

  /**
   * Write a chat record. A caller's execution is stored portable; `legacy`, a device-relative host the stored record
   * already carried from before placement moved to the device, is written back onto a Tau execution with no host of
   * its own, so an unrelated write never loses it before the device it names adopts it (XD2).
   *
   * @throws Error when the record names no project: a log-only chat of a working copy this profile does not list.
   */
  const writeRecord = async (workingCopyId: WorkingCopyId, chat: Chat, legacy?: TauAgentHostId): Promise<void> => {
    if (chat.resourceId === '') {
      throw new Error('This chat cannot be saved: the project that holds it is not listed on this device.');
    }
    const portable = withPortableExecution(chat);
    const stored =
      legacy === undefined
        ? portable
        : { ...portable, activeExecution: withChatPlacement(portable.activeExecution, legacy) };
    await options.client.writeFile(recordPath(workingCopyId, chat.id), serializeChatRecord(stored));
  };

  /**
   * Read one chat of one working copy, hand it to `mutate`, and write it back under the chat's lock.
   *
   * `mutate` returns the chat to persist, or `undefined` for "nothing changed",
   * which is what keeps a no-op clear from bumping `updatedAt` — the same
   * contract the object store's `writeChatAtomic` had.
   */
  const write = async (
    { workingCopyId, chatId }: ChatKey,
    mutate: (chat: Chat) => Chat | undefined,
    writeOptions: Readonly<{ supersedeLegacyPlacement?: boolean }> = {},
  ): Promise<Chat | undefined> =>
    mutex.run(lockKey(workingCopyId, chatId), async () => {
      const stored = await readStoredRecord(workingCopyId, chatId);
      /* Mutators see the portable record; a legacy host rides along untouched unless this write supersedes it. */
      const storedLegacy = chatPlacementOf(stored?.activeExecution);
      const record = stored === undefined ? undefined : withPortableExecution(stored);
      const existing =
        record === undefined ? await readChatDirectory(workingCopyId, chatId) : { ...record, messages: [] };
      if (existing === undefined || existing.purgedAt !== undefined) {
        return undefined;
      }
      const mutated = mutate(existing);
      /* The same execution chosen again still drops the pin it supersedes: the record is written without it. */
      const updated =
        mutated === undefined && writeOptions.supersedeLegacyPlacement === true && storedLegacy !== undefined
          ? existing
          : mutated;
      /*
       * Any write that sets the chat's execution supersedes a legacy pin, whichever writer: an explicit choice (a
       * patch of `activeExecution`, even to the same value) or a new execution in an update. Only a write that leaves
       * the execution alone keeps it.
       */
      const supersedes =
        writeOptions.supersedeLegacyPlacement === true ||
        (updated !== undefined && !valuesEqual(portableExecutionOf(updated.activeExecution), existing.activeExecution));
      const legacy = supersedes ? undefined : storedLegacy;
      if (updated === undefined) {
        /* A no-op is reported as `undefined`, exactly as the object store's
         * `writeChatAtomic` did: the caller's cache invalidation is keyed on a
         * returned chat, so a clear that changed nothing must not repaint. */
        return undefined;
      }
      await writeRecord(workingCopyId, updated, legacy);
      legacyHostsOf(workingCopyId).set(chatId, legacy);
      return hydrate(withPortableExecution(updated));
    });

  /** As {@link write}, but `false` from the mutator means "nothing changed". */
  const patch = async (
    key: ChatKey,
    mutate: (chat: Chat) => boolean,
    writeOptions: Parameters<typeof write>[2] = {},
  ): Promise<Chat | undefined> =>
    write(
      key,
      (chat) => {
        const draft = { ...chat };
        if (!mutate(draft)) {
          return undefined;
        }
        /* Written portable (see the module header), so a change that only names this device's host is no change. */
        const portable = withPortableExecution(draft);
        if (valuesEqual(portable, chat)) {
          return undefined;
        }
        portable.updatedAt = Date.now();
        return portable;
      },
      writeOptions,
    );

  const create = async (
    workingCopyId: WorkingCopyId,
    projectId: ProjectId,
    chat: Omit<Chat, 'id' | 'resourceId' | 'createdAt' | 'updatedAt' | 'recencyAt'> & {
      id?: ChatId;
    },
  ): Promise<CreatedChat> => {
    const id = chat.id ?? generateChatId();
    const timestamp = Date.now();
    const created: Chat = {
      ...chat,
      id,
      resourceId: projectId,
      createdAt: timestamp,
      updatedAt: timestamp,
      recencyAt: timestamp,
    };
    await mutex.run(lockKey(workingCopyId, id), async () => {
      const existing = await readRecord(workingCopyId, id);
      if (existing?.purgedAt !== undefined) {
        throw new Error('A permanently deleted chat cannot be recreated.');
      }
      await writeRecord(workingCopyId, created);
    });
    return { ...(await hydrate(created)), id };
  };

  /**
   * Reclaim the chat's composer record when the chat goes (D11).
   *
   * The record holds this device's half-written message and its draft-stage
   * attachments. An archive goes too, though a restore clears `deletedAt`: the
   * restored chat starts with an empty composer. `remove` takes the record and
   * its attachment directory together and treats an absent one as done, so a
   * chat that never had a draft deletes exactly as cleanly.
   */
  const removeComposerRecord = async (workingCopyId: WorkingCopyId, chatId: string): Promise<void> => {
    await createComposerRecordStore(options.client, composerRecordPaths.chat(workingCopyId, chatId)).remove();
    await createChatMessageQueueStore(
      options.client,
      chatMessageQueuePath(workingCopyId, chatId),
      options.queueLock,
    ).remove();
  };

  /*
   * This device's ratings of a purged chat go with it (chat reconnect W8); an archived chat keeps them, since a restore
   * brings it back. One left behind is only delivered once more. Ratings are kept per project, not per copy; a copy
   * this profile does not list names no project to clean.
   */
  const forgetRatings = async (workingCopyId: WorkingCopyId, chatId: string): Promise<void> => {
    try {
      const projectId = await projectOf(workingCopyId);
      if (projectId !== undefined) {
        await createChatRatingStore(
          options.client,
          chatRatingPath(composerRecordPaths.project(projectId)),
          options.queueLock,
        ).forgetChat(chatId);
      }
    } catch {
      /* Not a reason to keep the chat: its ratings name no reader once it is gone. */
    }
  };

  /**
   * Remove this device's own session log, refusing when a writer holds it.
   *
   * @param workingCopyId - The working copy that holds the chat.
   * @param chatId - The chat being deleted permanently.
   * @throws Error when the log is there and cannot be removed: the chat is
   *   still running or open somewhere on this device.
   */
  const removeOwnLog = async (workingCopyId: WorkingCopyId, chatId: string): Promise<void> => {
    try {
      await options.client.unlink(`${chatDirectory(workingCopyId, chatId)}/${chatLogFileName}`);
    } catch (error) {
      if (!isNotFound(error)) {
        throw new Error(
          'Could not delete this chat permanently while it is still running or open in another tab. Close it and try again.',
          { cause: error },
        );
      }
    }
  };

  /**
   * Remove every entry of a purged chat's directory except `chat.json`: other
   * devices' logs, attachments (user uploads, agent media and captures) and any
   * writer's lock. Idempotent.
   *
   * @param workingCopyId - The working copy that holds the chat.
   * @param chatId - The purged chat.
   */
  const removeChatBytes = async (workingCopyId: WorkingCopyId, chatId: string): Promise<void> => {
    const directory = chatDirectory(workingCopyId, chatId);
    let names: string[];
    try {
      names = await options.client.readdir(directory);
    } catch (error) {
      if (isNotFound(error)) {
        return;
      }
      throw error;
    }
    for (const name of names.filter((entry) => entry !== chatRecordFileName)) {
      const path = `${directory}/${name}`;
      try {
        // oxlint-disable-next-line eslint/no-await-in-loop -- one entry at a time, so a failure names it.
        await (purgedDirectories.has(name)
          ? options.client.rmdir(path, { recursive: true })
          : options.client.unlink(path));
      } catch (error) {
        if (!isNotFound(error)) {
          throw error;
        }
      }
    }
  };

  /**
   * Tombstone a chat and reclaim its composer record. The record goes even when
   * the chat was already tombstoned — by another device, or a repeated delete —
   * because this device's record travels nowhere and nothing else removes it.
   */
  const tombstone = async (workingCopyId: WorkingCopyId, chatId: string): Promise<Chat | undefined> => {
    const deleted = await patch({ workingCopyId, chatId }, (chat) => {
      if (isDeleted(chat)) {
        return false;
      }
      chat.deletedAt = Date.now();
      return true;
    });
    await removeComposerRecord(workingCopyId, chatId);
    return deleted;
  };

  return {
    createChat: async (workingCopyId, projectId, chat) => create(workingCopyId, projectId, chat),

    createNavigationRepairChat: async (workingCopyId, projectId) =>
      create(workingCopyId, projectId, { name: defaultNavigationChatName, messages: [] }),

    updateChat: async (workingCopyId, chatId, update: PartialDeep<Chat>) =>
      write({ workingCopyId, chatId }, (chat) => {
        const isFullChat = 'id' in update && update.id === chatId;
        // oxlint-disable-next-line typescript-eslint/consistent-type-assertions -- the caller's own contract: a full row replaces, a partial merges.
        const candidate = {
          ...(isFullChat ? (update as Chat) : (deepmerge(chat, update) as Chat)),
          messages: chat.messages,
        };
        if (isFullChat && chat.error === undefined && valuesEqual(candidate.error, invalidStartupError)) {
          delete candidate.error;
        }
        if (valuesEqual(candidate, chat)) {
          return undefined;
        }
        return isFullChat ? candidate : { ...candidate, updatedAt: Date.now() };
      }),

    applyGeneratedChatName: async (workingCopyId, chatId, name) => {
      const trimmed = name.trim();
      if (trimmed.length === 0) {
        return undefined;
      }
      return write({ workingCopyId, chatId }, (chat) =>
        isDeleted(chat) || chat.name !== defaultNavigationChatName || chat.name === trimmed
          ? undefined
          : { ...chat, name: trimmed },
      );
    },

    /*
     * XD2: read only on a session's open, never on a list. The one write that drops a legacy host from the record is
     * this one, and only once `accept` (asked outside the chat's lock) says the host is this device's to adopt.
     */
    adoptLegacyChatPlacement: async (workingCopyId, chatId, accept) => {
      /* The record the session's load just read answers, with no read of its own; a chat not read yet is read once. */
      const hosts = legacyHosts.get(workingCopyId);
      const stored = hosts?.has(chatId) === true ? undefined : await readStoredRecord(workingCopyId, chatId);
      const legacy = hosts?.has(chatId) === true ? hosts.get(chatId) : chatPlacementOf(stored?.activeExecution);
      /* Never written out of the synced record: no device can prove the host is its own (XD2). */
      return legacy !== undefined && (await accept(legacy)) ? legacy : undefined;
    },

    // oxlint-disable-next-line eslint/max-params -- a chat's key is its working copy and its id (audit row 24); the field write adds the field and its value.
    patchChat: async (workingCopyId, chatId, key, value) =>
      patch(
        { workingCopyId, chatId },
        (chat) => {
          if (key === 'messages') {
            throw new Error('Chat transcript messages are host-log-owned and cannot be patched in chat.json.');
          }
          if (valuesEqual(chat[key], value)) {
            return false;
          }
          chat[key] = value;
          return true;
        },
        { supersedeLegacyPlacement: key === 'activeExecution' },
      ),

    touchChatRecency: async (workingCopyId, chatId, requestedAt) =>
      patch({ workingCopyId, chatId }, (chat) => {
        chat.recencyAt = Math.max(requestedAt, getChatRecencyAt(chat) + 1);
        return true;
      }),

    consumeChatStartupRequest: async (workingCopyId, chatId, requestId) =>
      patch({ workingCopyId, chatId }, (chat) => {
        if (chat.startupRequest?.id !== requestId) {
          return false;
        }
        delete chat.startupRequest;
        return true;
      }),

    commitCancelledDraftRestore: async (workingCopyId, chatId, input: CommitCancelledDraftRestoreInput) =>
      patch({ workingCopyId, chatId }, (chat) => {
        if (input.clearStartupRequestId !== undefined && chat.startupRequest?.id === input.clearStartupRequestId) {
          delete chat.startupRequest;
          return true;
        }
        return false;
      }),

    softDeleteChat: async (workingCopyId, chatId) => tombstone(workingCopyId, chatId),

    /* A tombstone, not an erasure: `deletedAt` in the record is what travels to
     * the other device, where an absent file would just look like a chat that
     * had not arrived yet (S39, S43). The composer record is the exception —
     * it is this device's alone and travels nowhere, so it goes (D11). */
    deleteChat: async (workingCopyId, chatId) => {
      await tombstone(workingCopyId, chatId);
    },

    /* OQ2: a permanent delete removes the chat's bytes and keeps its record as
     * the tombstone. `purgedAt` is what travels and what every device then
     * acts on (chat-ref sync removes the bytes there too); an absent directory
     * would read as a chat that had not arrived yet.
     *
     * This device's own log goes first, before anything is decided: a writer
     * that still holds it (an OPFS sync access handle) refuses the removal, and
     * the purge is refused whole, the chat still archived and retryable. Once
     * the tombstone is written, every writer is fenced by it (the agent host
     * refuses to open or append to a purged chat), so what remains can go. A
     * purge of an already purged chat sweeps again, which is how anything a
     * writer left behind is collected. */
    purgeChat: async (workingCopyId, chatId) => {
      await mutex.run(lockKey(workingCopyId, chatId), async () => {
        const record = await readRecord(workingCopyId, chatId);
        const existing = record ?? (await readChatDirectory(workingCopyId, chatId));
        if (existing === undefined) {
          return;
        }
        if (existing.purgedAt === undefined) {
          if (existing.deletedAt === undefined) {
            throw new Error('Only archived chats can be deleted permanently.');
          }
          await removeOwnLog(workingCopyId, chatId);
          const now = Date.now();
          await writeRecord(workingCopyId, {
            ...existing,
            messages: [],
            purgedAt: now,
            updatedAt: now,
          });
        }
        await removeChatBytes(workingCopyId, chatId);
      });
      await removeComposerRecord(workingCopyId, chatId);
      await forgetRatings(workingCopyId, chatId);
    },

    getChat: async (workingCopyId, chatId) => {
      const chat = await readChatDirectory(workingCopyId, chatId);
      return chat?.purgedAt === undefined ? chat : undefined;
    },

    readChatLog: async (workingCopyId, chatId) => {
      try {
        return await options.client.readFile(`${chatDirectory(workingCopyId, chatId)}/${chatLogFileName}`);
      } catch (error) {
        if (isNotFound(error)) {
          return new Uint8Array();
        }
        throw error;
      }
    },
    getChatsForResource: async (workingCopyId, listOptions) => {
      const chats = await listChats(workingCopyId);
      return listOptions?.includeDeleted === true ? chats : chats.filter((chat) => !isDeleted(chat));
    },

    getAllChats: async (listOptions) =>
      listAll(allChatsReads?.listChats ?? listChats, listOptions?.includeDeleted === true),

    getChatRecordsForResource: async (workingCopyId, listOptions) => {
      const records = await listChatRecords(workingCopyId);
      return listOptions?.includeDeleted === true ? records : records.filter((record) => !isDeleted(record));
    },

    getAllChatRecords: async (listOptions) =>
      listAll(allChatsReads?.listChatRecords ?? listChatRecords, listOptions?.includeDeleted === true),

    putChatRecord: async (workingCopyId, chat) => {
      await mutex.run(lockKey(workingCopyId, chat.id), async () => {
        const existing = await readRecord(workingCopyId, chat.id);
        if (existing?.purgedAt === undefined) {
          await writeRecord(workingCopyId, chat);
        }
      });
    },
  };
}
