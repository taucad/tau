import { migratedLibraryState } from '@taucad/project-library/runtime/project-library.fixture';
import { agentHostIdSchema, desktopAgentHostId, originAgentHostId } from '@taucad/project-core/agent-host-id';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
// oxlint-disable-next-line import/no-unassigned-import -- side-effect import polyfills IndexedDB for the library-row tests
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, it, expect, beforeEach } from 'vitest';
import type { Chat, MyUIMessage } from '@taucad/chat';
import type { ChatError } from '@taucad/types';
import { errorCategory, idPrefix } from '@taucad/types/constants';
import { createMemoryProvider } from '@taucad/filesystem/backend';
import { NodeFsProvider } from '@taucad/filesystem/backend/node';
import type { FileSystemProvider } from '@taucad/filesystem';
import { createChatFileStore } from '#db/chat-file-storage.js';
import type { ChatStoreClient } from '#db/chat-file-storage.js';
import { IndexedDbStorageProvider } from '#db/indexeddb-storage.js';
import type { ChatStorage, ChatWorkingCopy, CreatedChat } from '@taucad/project-library/types/chat-storage.types';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { generatePrefixedId } from '@taucad/utils/id';
import type { ProjectLibraryState } from '@taucad/project-library/types/project-library.types';
import { getChatRecencyAt } from '@taucad/chat-ui/utils/chat-recency.utils';
import { chatRatingPath, createChatRatingStore } from '@taucad/chat-ui/db/chat-rating-store';
import { composerRecordPaths } from '@taucad/chat-ui/db/composer-record-store';
import { testChatId, testMessageId, testStartupRequestId } from '#services/agent-ids.fixture.js';
import { chatIdSchema, storedRunIdSchema } from '@taucad/agent-host/wire';

/**
 * The chat store's behaviour, re-pointed from `indexeddb-storage.test.ts`.
 *
 * The record owns metadata and a pending startup command intent. A host-log
 * projection, not this store, owns all accepted transcript messages.
 */

const decoder = new TextDecoder();

let projectSequence = 0;
const nextProjectId = (): ProjectId => projectIdSchema.parse(`proj_${String(projectSequence++).padStart(21, '0')}`);

const byText = (left: string, right: string): number => left.localeCompare(right);

/** A project id for a fixture, named by its seed, as discovery parses one. */
const fixtureProjectId = (seed: string): ProjectId => projectIdSchema.parse(`proj_${seed.padEnd(21, 'x')}`);
const archiveProject = fixtureProjectId('archive');
const projectOne = fixtureProjectId('one');
const projectTwo = fixtureProjectId('two');
const testProject = fixtureProjectId('resourcetest');
const newSeedProject = fixtureProjectId('newseed');
const homeProject = fixtureProjectId('home');
const workspaceProject = fixtureProjectId('workspace');
const handoffProject = fixtureProjectId('handoff');
const purgeProject = fixtureProjectId('purge');

/*
 * Every working copy here is keyed as a migrated row is, by its project id (project identity OQ3), except the ones a
 * test mints with `mintedCopy`: the store addresses a chat by its copy, and a copy's route is `/projects/<its key>`.
 */
const mintedCopies = new Map<string, ChatWorkingCopy>();
const copyOf = (projectId: string | undefined): WorkingCopyId =>
  migratedWorkingCopyId(projectIdSchema.parse(projectId));
const projectOf = (projectId: string | undefined): ProjectId => projectIdSchema.parse(projectId);
/** A second working copy of a project, with a freshly minted key, as W7 registers one. */
const mintedCopy = (projectId: ProjectId): ChatWorkingCopy => {
  const copy = { workingCopyId: workingCopyIdSchema.parse(generatePrefixedId(idPrefix.workingCopy)), projectId };
  mintedCopies.set(copy.workingCopyId, copy);
  return copy;
};
/** The working copy a route key names: a minted copy a test registered, or a migrated row's key. */
const listedCopy = (key: string): ChatWorkingCopy =>
  mintedCopies.get(key) ?? { workingCopyId: copyOf(key), projectId: projectOf(key) };

/**
 * A chat store over one in-memory filesystem.
 *
 * The worker's client speaks absolute workspace paths (`/projects/<id>/…`) and
 * a provider speaks rooted ones, which is the one translation the real client
 * does for us — so the fixture does it here and nothing else is faked.
 */
const createStoreWithFiles = (
  options: {
    /** The backing store: the browser's in-memory stand-in by default, or a Node disk for the desktop's. */
    readonly provider?: () => Promise<FileSystemProvider>;
    /** Paths an open writer holds, whose removal fails as OPFS's does under a sync access handle. */
    readonly held?: ReadonlySet<string>;
  } = {},
): {
  store: ReturnType<typeof createChatFileStore>;
  /** The client the store reads and writes through. */
  client: ChatStoreClient;
  reopen: (workingCopies?: () => Promise<ChatWorkingCopy[]>) => ReturnType<typeof createChatFileStore>;
  reads: string[];
  read: (path: string) => Promise<string>;
  write: (path: string, content: string) => Promise<void>;
  exists: (path: string) => Promise<boolean>;
  directoriesRead: string[];
  list: (path: string) => Promise<string[]>;
} => {
  const mutex = new KeyedMutex<string>();
  let filesystem: FileSystemProvider | undefined;
  const provider = async (): Promise<FileSystemProvider> => {
    filesystem ??= await (options.provider ?? createMemoryProvider)();
    return filesystem;
  };
  const rooted = (path: string): string => path.replace(/^\/+/u, '');
  const seen = new Set<string>();
  const reads: string[] = [];
  const directoriesRead: string[] = [];
  /* Only a project path names a project; a composer record lives in the Home
   * workspace and must never be mistaken for one. */
  const noteProject = (path: string): void => {
    if (path.startsWith('/projects/')) {
      seen.add(path.slice('/projects/'.length, path.indexOf('/.tau/')));
    }
  };
  /* The worker client removes a directory whole; a provider only removes an
   * empty one, so the fixture walks it the way the file service does. */
  const removeTree = async (path: string): Promise<void> => {
    const provided = await provider();
    for (const name of await provided.readdir(path)) {
      const child = `${path}/${name}`;
      // oxlint-disable-next-line no-await-in-loop -- sequential traversal, as the file service's own recursive remove is.
      const entry = await provided.stat(child);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await (entry.type === 'dir' ? removeTree(child) : provided.unlink(child));
    }
    await provided.rmdir(path);
  };
  /* The worker client reads a chat record as text and a composer record as
   * bytes, from the same path space. */
  async function readFile(path: string, options: 'utf8'): Promise<string>;
  async function readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  async function readFile(path: string, options?: 'utf8'): Promise<string | Uint8Array<ArrayBuffer>> {
    reads.push(path);
    const filesystem = await provider();
    const bytes = await filesystem.readFile(rooted(path));
    return options === 'utf8' ? decoder.decode(bytes) : bytes;
  }
  const client: ChatStoreClient = {
    readFile,
    writeFile: async (path, data) => {
      noteProject(path);
      const filesystem = await provider();
      await filesystem.writeFile(rooted(path), data);
    },
    readdir: async (path) => {
      directoriesRead.push(path);
      const filesystem = await provider();
      return filesystem.readdir(rooted(path));
    },
    exists: async (path) => {
      const filesystem = await provider();
      return filesystem.exists(rooted(path));
    },
    unlink: async (path) => {
      if (options.held?.has(path) === true) {
        throw new DOMException('The file is locked by an open access handle.', 'NoModificationAllowedError');
      }
      const filesystem = await provider();
      await filesystem.unlink(rooted(path));
    },
    rmdir: async (path, options) => {
      const provided = await provider();
      await (options?.recursive === true ? removeTree(rooted(path)) : provided.rmdir(rooted(path)));
    },
  };
  const reopen = (
    workingCopies: () => Promise<ChatWorkingCopy[]> = async () => [...seen].map((key) => listedCopy(key)),
  ): ReturnType<typeof createChatFileStore> =>
    createChatFileStore({ client, workingCopies, queueLock: mutex.run.bind(mutex) });
  const store = reopen();
  return {
    store,
    client,
    reopen,
    reads,
    directoriesRead,
    read: async (path) => {
      const provided = await provider();
      return decoder.decode(await provided.readFile(rooted(path)));
    },
    /* Seed the checkout the way a fetch's projection does: files appear, and
     * nothing the store wrote put them there. */
    write: async (path, content) => {
      noteProject(path);
      const provided = await provider();
      await provided.writeFile(rooted(path), content);
    },
    exists: async (path) => {
      const provided = await provider();
      return provided.exists(rooted(path));
    },
    list: async (path) => {
      const provided = await provider();
      const names = await provided.readdir(rooted(path));
      return names.toSorted();
    },
  };
};

const createStore = (): ChatStorage => createStoreWithFiles().store;

/*
 * OQ2: *Delete permanently* removes the chat's bytes. The record keeps
 * `purgedAt` as the tombstone sync reconciles against; the logs, attachments
 * and any lock beside it go, on the browser's store and on the desktop's Node
 * disk alike (one store, two backends).
 */
const nodeRoots: string[] = [];
afterAll(async () => {
  await Promise.all(nodeRoots.map(async (root) => rm(root, { force: true, recursive: true })));
});

describe.each([
  ['browser', undefined],
  [
    'desktop (Node disk)',
    async (): Promise<FileSystemProvider> => {
      const root = await mkdtemp(join(tmpdir(), 'tau-chat-purge-'));
      nodeRoots.push(root);
      return new NodeFsProvider(root);
    },
  ],
] as const)('chat file store — permanent delete removes the chat’s bytes (%s)', (_store, provider) => {
  const projectId = purgeProject;
  const chatFile = (chatId: string, path: string): string => `/projects/${projectId}/.tau/chats/${chatId}/${path}`;
  const imagePath = `attachments/${'a1'.repeat(32)}.png`;
  const capturePath = `attachments/${'c3'.repeat(32)}.webp`;

  const seedChat = async (files: ReturnType<typeof createStoreWithFiles>, name: string): Promise<Chat> => {
    const chat = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name,
      messages: [],
    });
    await files.write(chatFile(chat.id, 'events.jsonl'), '{"sequence":0}\n');
    await files.write(chatFile(chat.id, 'events/device-b.jsonl'), '{"sequence":0}\n');
    await files.write(chatFile(chat.id, imagePath), 'image');
    await files.write(chatFile(chat.id, capturePath), 'capture');
    await files.write(chatFile(chat.id, 'events.jsonl.lock'), '1\n');
    return chat;
  };

  it('keeps the record as the tombstone and removes logs, attachments and locks', async () => {
    const files = createStoreWithFiles({ provider });
    const chat = await seedChat(files, 'Purged');
    const kept = await seedChat(files, 'Kept');
    /* Another chat's composer draft and its draft-stage attachment are that chat's alone. */
    const keptDraft = `/.tau/composers/chats/${projectId}/${kept.id}/attachments/${'d4'.repeat(32)}.png`;
    await files.write(keptDraft, 'draft');
    await files.store.softDeleteChat(copyOf(chat.resourceId), chat.id);

    await files.store.purgeChat(copyOf(chat.resourceId), chat.id);

    const directory = `/projects/${projectId}/.tau/chats/${chat.id}`;
    await expect(files.list(directory)).resolves.toEqual(['chat.json']);
    const tombstone: unknown = JSON.parse(await files.read(chatFile(chat.id, 'chat.json')));
    expect(tombstone).toHaveProperty('deletedAt', expect.any(Number));
    expect(tombstone).toHaveProperty('purgedAt', expect.any(Number));
    await expect(files.list(`/projects/${projectId}/.tau/chats/${kept.id}`)).resolves.toEqual([
      'attachments',
      'chat.json',
      'events',
      'events.jsonl',
      'events.jsonl.lock',
    ]);
    await expect(files.exists(keptDraft)).resolves.toBe(true);
  });

  it('refuses while a writer holds the log, leaving the chat archived and whole, then deletes on retry', async () => {
    const held = new Set<string>();
    const files = createStoreWithFiles({ provider, held });
    const chat = await seedChat(files, 'Open');
    await files.store.softDeleteChat(copyOf(chat.resourceId), chat.id);
    held.add(chatFile(chat.id, 'events.jsonl'));

    await expect(files.store.purgeChat(copyOf(chat.resourceId), chat.id)).rejects.toThrow('still running or open');

    const archived = JSON.parse(await files.read(chatFile(chat.id, 'chat.json'))) as Record<string, unknown>;
    expect(archived).toHaveProperty('deletedAt', expect.any(Number));
    expect(archived).not.toHaveProperty('purgedAt');
    await expect(files.exists(chatFile(chat.id, capturePath))).resolves.toBe(true);
    await expect(
      files.store.getChatRecordsForResource(copyOf(projectId), {
        includeDeleted: true,
      }),
    ).resolves.toEqual([expect.objectContaining({ id: chat.id })]);

    held.clear();
    await files.store.purgeChat(copyOf(chat.resourceId), chat.id);
    await expect(files.list(`/projects/${projectId}/.tau/chats/${chat.id}`)).resolves.toEqual(['chat.json']);
  });

  it('sweeps what a fenced writer left when the purge runs again', async () => {
    const files = createStoreWithFiles({ provider });
    const chat = await seedChat(files, 'Leftover');
    await files.store.softDeleteChat(copyOf(chat.resourceId), chat.id);
    await files.store.purgeChat(copyOf(chat.resourceId), chat.id);
    await files.write(chatFile(chat.id, 'events.jsonl'), '{"sequence":1}\n');

    await files.store.purgeChat(copyOf(chat.resourceId), chat.id);

    await expect(files.list(`/projects/${projectId}/.tau/chats/${chat.id}`)).resolves.toEqual(['chat.json']);
  });
});

/*
 * Project identity W3 (audit row 24, Finding 6): two working copies of one project hold the same chat ids, so a chat
 * is keyed by the copy that holds it and its id. Each copy here has a freshly minted key, as every copy W7 registers
 * will; the record names the project, which both copies share.
 */
describe('chat file store — chats scoped by working copy', () => {
  const projectId = fixtureProjectId('twocopies');

  it('should never find a chat of one working copy through another copy of the same project', async () => {
    const files = createStoreWithFiles();
    const first = mintedCopy(projectId);
    const second = mintedCopy(projectId);
    const chat = await files.store.createChat(first.workingCopyId, projectId, { name: 'In the first', messages: [] });
    const store = files.reopen();

    await expect(store.getChat(second.workingCopyId, chat.id)).resolves.toBeUndefined();
    await expect(store.getChatsForResource(second.workingCopyId, { includeDeleted: true })).resolves.toEqual([]);
    await expect(store.getChatRecordsForResource(second.workingCopyId, { includeDeleted: true })).resolves.toEqual([]);
    await expect(store.patchChat(second.workingCopyId, chat.id, 'name', 'Through the second')).resolves.toBeUndefined();
    await expect(store.touchChatRecency(second.workingCopyId, chat.id, 1)).resolves.toBeUndefined();
    await expect(store.updateChat(second.workingCopyId, chat.id, { name: 'Again' })).resolves.toBeUndefined();
    await expect(store.softDeleteChat(second.workingCopyId, chat.id)).resolves.toBeUndefined();
    await store.deleteChat(second.workingCopyId, chat.id);
    await store.purgeChat(second.workingCopyId, chat.id);

    /* Nothing written through the second copy reached the first, and no file appeared in the second. */
    await expect(store.getChat(first.workingCopyId, chat.id)).resolves.toMatchObject({
      name: 'In the first',
      resourceId: projectId,
    });
    expect(await files.exists(`/projects/${second.workingCopyId}/.tau/chats/${chat.id}/chat.json`)).toBe(false);
    const listed = await store.getAllChatRecords();
    expect(listed.map(({ workingCopyId, chat: row }) => [workingCopyId, row.id])).toEqual([
      [first.workingCopyId, chat.id],
    ]);
  });

  it('should keep one chat id in two copies as two records, each written through its own copy', async () => {
    const files = createStoreWithFiles();
    const first = mintedCopy(projectId);
    const second = mintedCopy(projectId);
    /* Both copies were pulled from one remote, so both hold the chat by the same id. */
    const inFirst = await files.store.createChat(first.workingCopyId, projectId, { name: 'Shared', messages: [] });
    await files.store.createChat(second.workingCopyId, projectId, { id: inFirst.id, name: 'Shared', messages: [] });
    const store = files.reopen();
    files.reads.length = 0;

    await store.patchChat(second.workingCopyId, inFirst.id, 'name', 'Renamed in the second');
    await store.softDeleteChat(first.workingCopyId, inFirst.id);

    const stillFirst = await store.getChat(first.workingCopyId, inFirst.id);
    expect(stillFirst?.name).toBe('Shared');
    expect(stillFirst?.deletedAt).toBeTypeOf('number');
    const inSecond = await store.getChat(second.workingCopyId, inFirst.id);
    expect(inSecond).toMatchObject({ name: 'Renamed in the second' });
    expect(inSecond?.deletedAt).toBeUndefined();
    /* Each write read only its own copy's record. */
    expect(files.reads.filter((path) => path.includes('/.tau/chats/')).toSorted(byText)).toEqual(
      [
        `/projects/${first.workingCopyId}/.tau/chats/${inFirst.id}/chat.json`,
        `/projects/${first.workingCopyId}/.tau/chats/${inFirst.id}/chat.json`,
        `/projects/${second.workingCopyId}/.tau/chats/${inFirst.id}/chat.json`,
        `/projects/${second.workingCopyId}/.tau/chats/${inFirst.id}/chat.json`,
      ].toSorted(byText),
    );
    /* The record names the project, never a copy's key (Finding 6, I12). */
    const records = await Promise.all(
      [first, second].map(async (copy) =>
        files.read(`/projects/${copy.workingCopyId}/.tau/chats/${inFirst.id}/chat.json`),
      ),
    );
    expect(records.map((text) => (JSON.parse(text) as { resourceId?: unknown }).resourceId)).toEqual([
      projectId,
      projectId,
    ]);
    const listed = await store.getAllChatRecords({ includeDeleted: true });
    expect(listed.map(({ workingCopyId, chat }) => `${workingCopyId} ${chat.name}`).toSorted(byText)).toEqual(
      [`${first.workingCopyId} Shared`, `${second.workingCopyId} Renamed in the second`].toSorted(byText),
    );
  });

  it('should name the project its copy holds on a chat that holds only a log, and write it there', async () => {
    const files = createStoreWithFiles();
    const copy = mintedCopy(projectId);
    await files.write(`/projects/${copy.workingCopyId}/.tau/chats/chat_log_only/events.jsonl`, '{}\n');
    const store = files.reopen(async () => [copy]);

    await expect(store.getChatsForResource(copy.workingCopyId)).resolves.toMatchObject([
      { id: 'chat_log_only', resourceId: projectId },
    ]);
    await store.patchChat(copy.workingCopyId, chatIdSchema.parse('chat_log_only'), 'name', 'Named');
    const record = JSON.parse(
      await files.read(`/projects/${copy.workingCopyId}/.tau/chats/chat_log_only/chat.json`),
    ) as {
      resourceId?: unknown;
    };
    expect(record.resourceId).toBe(projectId);
  });

  it('should keep an archived chat’s ratings through a restore and forget them only on a purge, whatever key its copy has (W8)', async () => {
    const files = createStoreWithFiles();
    const copy = mintedCopy(projectId);
    const store = files.reopen(async () => [copy]);
    const chat = await store.createChat(copy.workingCopyId, projectId, { name: 'Rated', messages: [] });
    const ratings = createChatRatingStore(files.client, chatRatingPath(composerRecordPaths.project(projectId)));
    await ratings.rate({ chatId: chatIdSchema.parse(chat.id), runId: storedRunIdSchema.parse('run-1') }, 'positive', 1);
    const rated = await ratings.read();

    await store.softDeleteChat(copy.workingCopyId, chat.id);
    await store.patchChat(copy.workingCopyId, chat.id, 'deletedAt', undefined);
    await expect(ratings.read()).resolves.toEqual(rated);

    await store.softDeleteChat(copy.workingCopyId, chat.id);
    await store.purgeChat(copy.workingCopyId, chat.id);
    await expect(ratings.read()).resolves.toEqual({ version: 1, chats: {} });
  });

  it('should refuse to write a log-only chat of a copy this profile does not list, rather than name no project', async () => {
    const files = createStoreWithFiles();
    const copy = mintedCopy(projectId);
    await files.write(`/projects/${copy.workingCopyId}/.tau/chats/chat_log_only/events.jsonl`, '{}\n');
    const store = files.reopen(async () => []);

    await expect(
      store.patchChat(copy.workingCopyId, chatIdSchema.parse('chat_log_only'), 'name', 'Named'),
    ).rejects.toThrow('not listed on this device');
    expect(await files.exists(`/projects/${copy.workingCopyId}/.tau/chats/chat_log_only/chat.json`)).toBe(false);
  });
});

describe('chat file store — irreversible archive deletion', () => {
  it('excludes purged chats from every list and direct open, retaining a durable tombstone after reload', async () => {
    const files = createStoreWithFiles();
    const chat = await files.store.createChat(copyOf(archiveProject), projectOf(archiveProject), {
      name: 'Archived',
      messages: [],
    });
    const sibling = await files.store.createChat(copyOf(archiveProject), projectOf(archiveProject), {
      name: 'Kept',
      messages: [],
    });
    await files.store.softDeleteChat(copyOf(chat.resourceId), chat.id);
    await files.store.purgeChat(copyOf(chat.resourceId), chat.id);
    const reopened = files.reopen();
    await expect(reopened.getChat(copyOf(chat.resourceId), chat.id)).resolves.toBeUndefined();
    await Promise.all(
      [false, true].map(async (includeDeleted) => {
        await expect(reopened.getChatRecordsForResource(copyOf(archiveProject), { includeDeleted })).resolves.toEqual([
          expect.objectContaining({ id: sibling.id }),
        ]);
        const records = await reopened.getAllChatRecords({ includeDeleted });
        expect(records.map(({ workingCopyId, chat }) => [workingCopyId, chat.id])).toEqual([
          [copyOf(archiveProject), sibling.id],
        ]);
        await expect(reopened.getChatsForResource(copyOf(archiveProject), { includeDeleted })).resolves.toEqual([
          expect.objectContaining({ id: sibling.id }),
        ]);
        const chats = await reopened.getAllChats({ includeDeleted });
        expect(chats.map(({ workingCopyId, chat }) => [workingCopyId, chat.id])).toEqual([
          [copyOf(archiveProject), sibling.id],
        ]);
      }),
    );
    const retained: unknown = JSON.parse(
      await files.read(`/projects/${archiveProject}/.tau/chats/${chat.id}/chat.json`),
    );
    expect(retained).toHaveProperty('deletedAt', expect.any(Number));
    expect(retained).toHaveProperty('purgedAt', expect.any(Number));
  });

  it('refuses active chat deletion and cannot restore or overwrite a purged chat', async () => {
    const files = createStoreWithFiles();
    const chat = await files.store.createChat(copyOf(archiveProject), projectOf(archiveProject), {
      name: 'Archived',
      messages: [],
    });
    await expect(files.store.purgeChat(copyOf(chat.resourceId), chat.id)).rejects.toThrow('Only archived chats');
    await files.store.softDeleteChat(copyOf(chat.resourceId), chat.id);
    await files.store.purgeChat(copyOf(chat.resourceId), chat.id);
    await expect(
      files.store.patchChat(copyOf(chat.resourceId), chat.id, 'deletedAt', undefined),
    ).resolves.toBeUndefined();
    await expect(files.store.updateChat(copyOf(chat.resourceId), chat.id, chat)).resolves.toBeUndefined();
    await files.store.putChatRecord(copyOf(chat.resourceId), chat);
    await expect(
      files.store.createChat(copyOf(chat.resourceId), projectOf(chat.resourceId), {
        id: chat.id,
        name: chat.name,
        messages: [],
      }),
    ).rejects.toThrow('cannot be recreated');
    await expect(files.store.getChat(copyOf(chat.resourceId), chat.id)).resolves.toBeUndefined();
    await expect(files.store.purgeChat(copyOf(chat.resourceId), chat.id)).resolves.toBeUndefined();
  });

  it('serializes purge and restoration so a stale restore cannot resurrect the record', async () => {
    const files = createStoreWithFiles();
    const chat = await files.store.createChat(copyOf(archiveProject), projectOf(archiveProject), {
      name: 'Archived',
      messages: [],
    });
    await files.store.softDeleteChat(copyOf(chat.resourceId), chat.id);
    await Promise.all([
      files.store.purgeChat(copyOf(chat.resourceId), chat.id),
      files.store.patchChat(copyOf(chat.resourceId), chat.id, 'deletedAt', undefined),
    ]);
    await expect(files.reopen().getChat(copyOf(chat.resourceId), chat.id)).resolves.toBeUndefined();
  });
});

const userMessage = (text: string): MyUIMessage => ({
  id: `msg_${text}`,
  role: 'user',
  metadata: { createdAt: 1, status: 'success' },
  parts: [{ type: 'text', text }],
});

const draftMessage = (text: string): MyUIMessage => ({
  id: 'draft',
  role: 'user',
  metadata: { createdAt: 1, status: 'pending' },
  parts: [{ type: 'text', text }],
});

const startupRequest = (
  message: MyUIMessage,
  id = testStartupRequestId('startup_test'),
): NonNullable<Chat['startupRequest']> => ({
  id,
  kind: 'regenerate-tail',
  messageId: testMessageId(message.id),
  message,
  source: 'homepage-initial-message',
  createdAt: 1,
});

const sampleError = (title: string): ChatError => ({
  category: errorCategory.generic,
  title,
  message: title,
});

async function freshChat(store: ChatStorage): Promise<CreatedChat> {
  return store.createChat(copyOf(testProject), projectOf(testProject), { name: 'Test Chat', messages: [] });
}

async function freshProject(provider: IndexedDbStorageProvider): Promise<ProjectLibraryState> {
  return provider.createProjectLibraryState(migratedLibraryState(nextProjectId(), { lastActivityAt: 1 }));
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(() => {
      resolve();
    }, ms);
  });
};

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  projectSequence = 0;
});

describe('chat file store', () => {
  /* Fast path FW4: the all-chats reads nobody waits on one by one go through connections in the background lane. */
  it('reads every project’s chats through the background client when one is given, and one project’s through its own', async () => {
    const files = createStoreWithFiles();
    const first = await files.store.createChat(copyOf(projectOne), projectOf(projectOne), {
      name: 'First',
      messages: [],
    });
    const background: string[] = [];
    const store = createChatFileStore({
      client: files.client,
      backgroundClient: {
        ...files.client,
        readdir: async (path) => {
          background.push(path);
          return files.client.readdir(path);
        },
      },
      workingCopies: async () => [listedCopy(projectOne)],
    });
    const listed = files.directoriesRead.length;

    await expect(store.getAllChats()).resolves.toMatchObject([{ chat: { id: first.id } }]);
    await expect(store.getAllChatRecords()).resolves.toMatchObject([{ chat: { id: first.id } }]);
    expect(background).toEqual([`/projects/${projectOne}/.tau/chats`, `/projects/${projectOne}/.tau/chats`]);
    expect(files.directoriesRead.length - listed).toBe(background.length);

    await expect(store.getChatsForResource(copyOf(projectOne))).resolves.toMatchObject([{ id: first.id }]);
    expect(background).toHaveLength(2);
    expect(files.directoriesRead.length - listed).toBe(3);
  });

  it('reads all non-deleted chats without adding an index', async () => {
    const store = createStore();
    const first = await store.createChat(copyOf(projectOne), projectOf(projectOne), { name: 'First', messages: [] });
    const second = await store.createChat(copyOf(projectTwo), projectOf(projectTwo), { name: 'Second', messages: [] });
    await store.softDeleteChat(copyOf(second.resourceId), second.id);

    await expect(store.getAllChats()).resolves.toMatchObject([{ chat: { id: first.id } }]);
    await expect(store.getAllChats({ includeDeleted: true })).resolves.toHaveLength(2);
    await expect(store.getAllChatRecords()).resolves.toMatchObject([{ chat: { id: first.id } }]);
    await expect(store.getAllChatRecords({ includeDeleted: true })).resolves.toHaveLength(2);
    await expect(store.getChatRecordsForResource(copyOf(projectTwo))).resolves.toEqual([]);
    await expect(store.getChatRecordsForResource(copyOf(projectTwo), { includeDeleted: true })).resolves.toMatchObject([
      { id: second.id },
    ]);
  });

  describe('disjoint metadata writes', () => {
    it('preserves concurrent name and error patches', async () => {
      const store = createStore();
      const chat = await freshChat(store);
      await Promise.all([
        store.patchChat(copyOf(chat.resourceId), chat.id, 'name', 'Renamed'),
        store.patchChat(copyOf(chat.resourceId), chat.id, 'error', sampleError('Refused')),
      ]);
      expect(await store.getChat(copyOf(chat.resourceId), chat.id)).toMatchObject({
        name: 'Renamed',
        error: sampleError('Refused'),
      });
    });
  });

  describe('updateChat atomic single-transaction semantics', () => {
    it('should return undefined when chat does not exist', async () => {
      const store = createStore();
      const result = await store.updateChat(copyOf(testProject), chatIdSchema.parse('chat_missing'), { name: 'never' });
      expect(result).toBeUndefined();
    });

    it('should accept a full chat replacement when update.id matches chatId', async () => {
      const store = createStore();
      const chat = await freshChat(store);
      const replacement: Chat = {
        ...chat,
        name: 'Replaced',
        messages: [userMessage('full')],
        updatedAt: chat.updatedAt + 1000,
      };

      const result = await store.updateChat(copyOf(chat.resourceId), chat.id, replacement);
      const stored = await store.getChat(copyOf(chat.resourceId), chat.id);

      expect(result?.name).toBe('Replaced');
      expect(stored?.name).toBe('Replaced');
      expect(stored?.messages).toEqual([]);
    });

    it('should bump updatedAt for material changes and return undefined for no-op updates', async () => {
      const store = createStore();
      const chat = await freshChat(store);

      await sleep(2);

      const bumped = await store.updateChat(copyOf(chat.resourceId), chat.id, { name: 'bump' });
      expect(bumped?.updatedAt).toBeGreaterThan(chat.updatedAt);

      await sleep(2);
      const noChange = await store.updateChat(copyOf(chat.resourceId), chat.id, { name: 'bump' });
      const stored = await store.getChat(copyOf(chat.resourceId), chat.id);
      expect(noChange).toBeUndefined();
      expect(stored?.updatedAt).toBe(bumped?.updatedAt);
    });
  });

  describe('chat startup and cancelled-draft atomic mutations', () => {
    it('should consume a matching startup request exactly once', async () => {
      const store = createStore();
      const message = userMessage('initial');
      const request = startupRequest(message);
      const chat = await store.createChat(copyOf(testProject), projectOf(testProject), {
        name: 'Startup Chat',
        messages: [message],
        startupRequest: request,
      });

      const consumed = await store.consumeChatStartupRequest(copyOf(chat.resourceId), chat.id, request.id);
      const storedAfterConsume = await store.getChat(copyOf(chat.resourceId), chat.id);
      const staleConsume = await store.consumeChatStartupRequest(copyOf(chat.resourceId), chat.id, request.id);

      expect(consumed?.startupRequest).toBeUndefined();
      expect(consumed?.messages).toEqual([]);
      expect(storedAfterConsume?.startupRequest).toBeUndefined();
      expect(storedAfterConsume?.messages).toEqual([]);
      expect(staleConsume).toBeUndefined();
    });

    it('rehydrates the exact pending command input after reopening, including attachment refs', async () => {
      const files = createStoreWithFiles();
      const message: MyUIMessage = {
        id: 'msg_attachment',
        role: 'user',
        metadata: { createdAt: 1, status: 'pending' },
        parts: [
          { type: 'file', url: 'attachments/image.png', mediaType: 'image/png' },
          { type: 'text', text: 'Use this image' },
        ],
      };
      const request = startupRequest(message);
      const created = await files.store.createChat(copyOf(testProject), projectOf(testProject), {
        name: 'Startup Chat',
        messages: [message],
        startupRequest: request,
      });

      const reloaded = await files.reopen().getChat(copyOf(created.resourceId), created.id);
      expect(reloaded?.startupRequest).toEqual(request);
      expect(reloaded?.messages).toEqual([message]);
    });

    it('reads a new project seed by its working copy before the projects inventory is cached', async () => {
      const files = createStoreWithFiles();
      const message = draftMessage('first turn');
      const created = await files.store.createChat(copyOf(newSeedProject), projectOf(newSeedProject), {
        name: 'Initial design',
        messages: [message],
        startupRequest: startupRequest(message),
      });
      const cold = files.reopen(async () => []);

      /* The copy named is the copy read: no inventory is consulted, and another copy of the project holds nothing. */
      expect(await cold.getChat(mintedCopy(newSeedProject).workingCopyId, created.id)).toBeUndefined();
      expect(await cold.getChat(copyOf(newSeedProject), created.id)).toMatchObject({
        id: created.id,
        messages: [message],
        startupRequest: startupRequest(message),
      });
    });

    it.each([
      ['missing message', undefined],
      ['mismatched id', { id: 'msg_other', role: 'user', parts: [{ type: 'text', text: 'wrong' }] }],
      ['assistant role', { id: 'msg_pending', role: 'assistant', parts: [{ type: 'text', text: 'wrong' }] }],
      ['invalid shape', { id: 'msg_pending', role: 'user', parts: [{ type: 'text' }] }],
    ])('keeps malformed %s intent undispatched and visible as history error', async (_, message) => {
      const files = createStoreWithFiles();
      const chatId = testChatId('chat_malformed');
      const record = {
        id: chatId,
        resourceId: testProject,
        name: 'Malformed startup',
        createdAt: 1,
        updatedAt: 1,
        startupRequest: {
          id: testStartupRequestId('pending'),
          kind: 'regenerate-tail',
          messageId: 'msg_pending',
          message,
          source: 'homepage-initial-message',
          createdAt: 1,
        },
      };
      await files.write(`/projects/${testProject}/.tau/chats/${chatId}/chat.json`, JSON.stringify(record));

      const loaded = await files.store.getChat(copyOf(testProject), chatId);
      expect(loaded?.startupRequest?.id).toBe(testStartupRequestId('pending'));
      expect(loaded?.messages).toEqual([]);
      expect(loaded?.error?.code).toBe('HISTORY_INVALID');
    });

    it.each([
      ['unknown kind', { kind: 'future-kind' }],
      ['unknown source', { source: 'future-source' }],
      ['invalid command id', { id: 'not-a-request-id' }],
      ['message id no message id parses', { messageId: '' }],
      ['invalid timestamp', { createdAt: -1 }],
      [
        'non-pending message',
        { message: { ...draftMessage('initial'), metadata: { createdAt: 1, status: 'success' } } },
      ],
    ])('does not dispatch a persisted startup intent with %s', async (_, override) => {
      const files = createStoreWithFiles();
      const path = `/projects/${testProject}/.tau/chats/chat_bad_envelope/chat.json`;
      const message = draftMessage('initial');
      await files.write(
        path,
        JSON.stringify({
          id: 'chat_bad_envelope',
          resourceId: testProject,
          name: 'Bad envelope',
          createdAt: 1,
          updatedAt: 1,
          startupRequest: { ...startupRequest(message), ...override },
        }),
      );

      const loaded = await files.store.getChat(copyOf(testProject), chatIdSchema.parse('chat_bad_envelope'));
      expect(loaded?.messages).toEqual([]);
      expect(loaded?.error?.code).toBe('HISTORY_INVALID');
      expect(JSON.parse(await files.read(path))).not.toHaveProperty('error');
    });

    /* Branded ids R6: a startup request an earlier build minted under the `req_` prefix is refused like any other
     * unreadable envelope. Its chat alone shows the history error and keeps the request, and the project's other chats
     * load as they were. */
    it('refuses a startup request an earlier build minted under the request prefix, for its chat alone', async () => {
      const files = createStoreWithFiles();
      const message = draftMessage('initial');
      const legacy = chatIdSchema.parse('chat_legacy_seed');
      const path = `/projects/${testProject}/.tau/chats/${legacy}/chat.json`;
      const legacyRequest = { ...startupRequest(message), id: 'req_V1StGXR8Z5jdHi6BmyTzz' };
      await files.write(
        path,
        JSON.stringify({
          id: legacy,
          resourceId: testProject,
          name: 'Legacy seed',
          createdAt: 1,
          updatedAt: 1,
          startupRequest: legacyRequest,
        }),
      );
      const current = await files.store.createChat(copyOf(testProject), projectOf(testProject), {
        name: 'Current seed',
        messages: [message],
        startupRequest: startupRequest(message),
      });

      const loaded = await files.store.getChat(copyOf(testProject), legacy);
      expect(loaded).toMatchObject({ id: legacy, name: 'Legacy seed', messages: [], startupRequest: legacyRequest });
      expect(loaded?.error?.code).toBe('HISTORY_INVALID');
      expect(JSON.parse(await files.read(path))).not.toHaveProperty('error');
      const other = await files.store.getChat(copyOf(testProject), current.id);
      expect(other).toMatchObject({ messages: [message], startupRequest: startupRequest(message) });
      expect(other).not.toHaveProperty('error');
    });

    it('does not persist a synthetic history error during an unrelated metadata patch', async () => {
      const files = createStoreWithFiles();
      const path = `/projects/${testProject}/.tau/chats/chat_malformed/chat.json`;
      await files.write(
        path,
        JSON.stringify({
          id: 'chat_malformed',
          resourceId: testProject,
          name: 'Before',
          createdAt: 1,
          updatedAt: 1,
          startupRequest: {
            id: testStartupRequestId('pending'),
            kind: 'regenerate-tail',
            messageId: 'msg_pending',
            message: { id: 'msg_other', role: 'user', parts: [{ type: 'text', text: 'wrong' }] },
            source: 'homepage-initial-message',
            createdAt: 1,
          },
        }),
      );

      await files.store.patchChat(copyOf(testProject), chatIdSchema.parse('chat_malformed'), 'name', 'After');
      const bytes = await files.read(path);
      const persisted: unknown = JSON.parse(bytes);
      expect(persisted).toMatchObject({ name: 'After', startupRequest: { id: testStartupRequestId('pending') } });
      expect(persisted).not.toHaveProperty('error');
      const loaded = await files.store.getChat(copyOf(testProject), chatIdSchema.parse('chat_malformed'));
      expect(loaded?.error?.code).toBe('HISTORY_INVALID');
      await files.store.updateChat(copyOf(testProject), chatIdSchema.parse('chat_malformed'), {
        ...loaded!,
        name: 'Again',
      });
      const updated: unknown = JSON.parse(await files.read(path));
      expect(updated).toMatchObject({ name: 'Again' });
      expect(updated).not.toHaveProperty('error');
    });

    it('should no-op when the startup request id is stale', async () => {
      const store = createStore();
      const message = userMessage('initial');
      const request = startupRequest(message);
      const chat = await store.createChat(copyOf(testProject), projectOf(testProject), {
        name: 'Startup Chat',
        messages: [message],
        startupRequest: request,
      });

      const result = await store.consumeChatStartupRequest(
        copyOf(chat.resourceId),
        chat.id,
        testStartupRequestId('stale'),
      );
      const stored = await store.getChat(copyOf(chat.resourceId), chat.id);

      expect(result).toBeUndefined();
      expect(stored?.startupRequest).toEqual(request);
      expect(stored?.updatedAt).toBe(chat.updatedAt);
    });

    it('clears a matching startup intent without persisting restored messages', async () => {
      const store = createStore();
      const message = userMessage('cancelled');
      const request = startupRequest(message);
      const chat = await store.createChat(copyOf(testProject), projectOf(testProject), {
        name: 'Cancelled Startup',
        messages: [message],
        startupRequest: request,
      });
      await sleep(2);

      const restored = await store.commitCancelledDraftRestore(copyOf(chat.resourceId), chat.id, {
        messages: [],
        clearStartupRequestId: request.id,
      });
      const stored = await store.getChat(copyOf(chat.resourceId), chat.id);

      expect(restored?.messages).toEqual([]);
      expect(restored?.startupRequest).toBeUndefined();
      expect(stored?.messages).toEqual([]);
      expect(stored).not.toHaveProperty('draft');
      expect(stored?.startupRequest).toBeUndefined();
      expect(restored?.updatedAt).toBeGreaterThan(chat.updatedAt);
    });

    it('does not treat a restored message array as a record mutation', async () => {
      const store = createStore();
      const chat = await freshChat(store);
      await expect(
        store.commitCancelledDraftRestore(copyOf(chat.resourceId), chat.id, {
          messages: [userMessage('not a record')],
        }),
      ).resolves.toBeUndefined();
      const stored = await store.getChat(copyOf(chat.resourceId), chat.id);
      expect(stored?.messages).toEqual([]);
    });
  });

  describe('per-chatId mutex serialises submissions', () => {
    it('should observe submission order on the resolved values when many writers race the same chat', async () => {
      const writers = 20;
      const store = createStore();
      const chat = await freshChat(store);

      const results = await Promise.all(
        Array.from({ length: writers }, async (_, index) =>
          store.patchChat(copyOf(chat.resourceId), chat.id, 'name', `n-${index}`),
        ),
      );

      // Each result should reflect a strictly increasing updatedAt. Mutex
      // submissions are FIFO so results[i].name === `n-${i}` and timestamps
      // are non-decreasing.
      const names = results.map((r) => r?.name);
      expect(names).toEqual(Array.from({ length: writers }, (_, index) => `n-${index}`));

      const stored = await store.getChat(copyOf(chat.resourceId), chat.id);
      expect(stored?.name).toBe(`n-${writers - 1}`);
    });
  });

  /* The library row is IndexedDB's and the chat is a file: a chat write that
   * reached the library row would be a second store for one fact (W17). */
  it('never changes activity from chat persistence', async () => {
    const provider = new IndexedDbStorageProvider();
    const store = createStore();
    const state = await freshProject(provider);
    const chat = await store.createChat(copyOf(state.projectId), projectOf(state.projectId), {
      name: 'A',
      messages: [],
    });
    await store.updateChat(copyOf(chat.resourceId), chat.id, { name: 'B' });
    await store.patchChat(copyOf(chat.resourceId), chat.id, 'error', sampleError('Refused'));
    await store.softDeleteChat(copyOf(chat.resourceId), chat.id);

    expect(await provider.getProjectLibraryState(state.workingCopyId)).toEqual(state);
  });

  it('preserves activity when applying a generated navigation chat name', async () => {
    const provider = new IndexedDbStorageProvider();
    const store = createStore();
    const state = await freshProject(provider);
    const chat = await store.createNavigationRepairChat(copyOf(state.projectId), projectOf(state.projectId));

    const result = await store.applyGeneratedChatName(copyOf(chat.resourceId), chat.id, 'Generated Bracket');

    expect(result?.name).toBe('Generated Bracket');
    expect(result?.updatedAt).toBe(chat.updatedAt);
    expect(await provider.getProjectLibraryState(state.workingCopyId)).toEqual(state);
  });

  describe('patchChat field-scoped writer', () => {
    it('should write only the named field, leaving every other field byte-identical', async () => {
      const store = createStore();
      const seeded = await store.createChat(copyOf(testProject), projectOf(testProject), {
        name: 'Original',
        messages: [],
        error: sampleError('seed-error'),
        activeKernel: 'manifold',
      });
      const before = structuredClone(seeded);

      await store.patchChat(copyOf(seeded.resourceId), seeded.id, 'name', 'Renamed');

      const after = await store.getChat(copyOf(seeded.resourceId), seeded.id);
      expect(after?.name).toBe('Renamed');
      expect(after?.messages).toEqual([]);
      expect(after?.error).toEqual(before.error);
      expect(after?.activeKernel).toBe(before.activeKernel);
      expect(after?.id).toBe(before.id);
      expect(after?.resourceId).toBe(before.resourceId);
      expect(after?.createdAt).toBe(before.createdAt);
    });

    it('should bump updatedAt', async () => {
      const store = createStore();
      const chat = await freshChat(store);
      await sleep(2);

      const result = await store.patchChat(copyOf(chat.resourceId), chat.id, 'name', 'Bumped');
      expect(result?.updatedAt).toBeGreaterThan(chat.updatedAt);
    });

    it('should return undefined and preserve updatedAt when the field value is unchanged', async () => {
      const store = createStore();
      const chat = await freshChat(store);
      await sleep(2);

      const result = await store.patchChat(copyOf(chat.resourceId), chat.id, 'name', chat.name);
      const stored = await store.getChat(copyOf(chat.resourceId), chat.id);

      expect(result).toBeUndefined();
      expect(stored?.updatedAt).toBe(chat.updatedAt);
    });

    it('should return undefined when chat does not exist', async () => {
      const store = createStore();
      const result = await store.patchChat(copyOf(testProject), chatIdSchema.parse('chat_missing'), 'name', 'Whatever');
      expect(result).toBeUndefined();
    });

    it('refuses transcript writes through the old field-scoped API', async () => {
      const files = createStoreWithFiles();
      const chat = await freshChat(files.store);
      await expect(
        files.store.patchChat(copyOf(chat.resourceId), chat.id, 'messages', [userMessage('not a record')]),
      ).rejects.toThrow('host-log-owned');
      const stored = await files.reopen().getChat(copyOf(chat.resourceId), chat.id);
      expect(stored?.messages).toEqual([]);
    });

    it('should preserve both writes when patchChat for different keys race', async () => {
      const iterations = 100;
      const store = createStore();
      const chat = await freshChat(store);

      /* oxlint-disable no-await-in-loop -- race-detection: each iteration must settle before the next */
      for (let i = 0; i < iterations; i++) {
        const execution = { kind: 'tau', model: `model-${i}` } as const;
        const error = sampleError(`error-${i}`);

        await Promise.all([
          store.patchChat(copyOf(chat.resourceId), chat.id, 'activeExecution', execution),
          store.patchChat(copyOf(chat.resourceId), chat.id, 'error', error),
        ]);

        const final = await store.getChat(copyOf(chat.resourceId), chat.id);
        expect(final?.activeExecution).toEqual(execution);
        expect(final?.error).toEqual(error);
      }
      /* oxlint-enable no-await-in-loop */
    });

    it('should clear an optional field when value is undefined', async () => {
      const store = createStore();
      const seeded = await store.createChat(copyOf(testProject), projectOf(testProject), {
        name: 'WithError',
        messages: [],
        error: sampleError('bad'),
      });
      expect(seeded.error?.title).toBe('bad');

      await store.patchChat(copyOf(seeded.resourceId), seeded.id, 'error', undefined);

      const after = await store.getChat(copyOf(seeded.resourceId), seeded.id);
      expect(after?.error).toBeUndefined();
    });
  });

  /* W8: unread is the project's unread record, written by `ChatSessionStore`
   * alone (D9); the rows that pinned `setChatUnreadState` here moved there. */
  describe('chat recency semantics', () => {
    it('initializes recency with row timestamps', async () => {
      const chat = await freshChat(createStore());

      expect(chat.recencyAt).toBe(chat.createdAt);
      expect(chat.updatedAt).toBe(chat.createdAt);
    });

    it('strictly advances recency for every accepted action and bumps row updatedAt', async () => {
      const store = createStore();
      const chat = await freshChat(store);
      const activityAt = chat.recencyAt! + 100;
      await sleep(2);

      const result = await store.touchChatRecency(copyOf(chat.resourceId), chat.id, activityAt);

      expect(result?.recencyAt).toBe(activityAt);
      expect(result?.updatedAt).toBeGreaterThan(chat.updatedAt);
      const repeated = await store.touchChatRecency(copyOf(chat.resourceId), chat.id, activityAt - 1);
      expect(repeated?.recencyAt).toBe(activityAt + 1);
      const stored = await store.getChat(copyOf(chat.resourceId), chat.id);
      expect(stored?.recencyAt).toBe(activityAt + 1);
    });

    it('returns undefined for a missing recency target', async () => {
      const store = createStore();

      await expect(store.touchChatRecency(copyOf(testProject), testChatId('chat_missing'), 1)).resolves.toBeUndefined();
    });

    it('preserves recency, name, and execution across repeated concurrent writes', async () => {
      const store = createStore();
      const chat = await freshChat(store);
      const initialActivityAt = chat.recencyAt!;

      /* oxlint-disable no-await-in-loop -- race regression requires each iteration to settle before the next */
      for (let index = 1; index <= 100; index++) {
        const activityAt = initialActivityAt + index;
        const execution = { kind: 'tau', model: `model-${index}` } as const;
        await Promise.all([
          store.touchChatRecency(copyOf(chat.resourceId), chat.id, activityAt),
          store.patchChat(copyOf(chat.resourceId), chat.id, 'name', `name-${index}`),
          store.patchChat(copyOf(chat.resourceId), chat.id, 'activeExecution', execution),
        ]);

        const stored = await store.getChat(copyOf(chat.resourceId), chat.id);
        expect(stored?.recencyAt).toBe(activityAt);
        expect(stored?.name).toBe(`name-${index}`);
        expect(stored?.activeExecution).toEqual(execution);
      }
      /* oxlint-enable no-await-in-loop */
    });
  });

  describe('activeExecution + activeKernel are top-level Chat fields', () => {
    it('should round-trip activeExecution through patchChat', async () => {
      const store = createStore();
      const chat = await freshChat(store);

      const execution = { kind: 'tau', model: 'gpt-5.4-medium' } as const;
      const result = await store.patchChat(copyOf(chat.resourceId), chat.id, 'activeExecution', execution);

      expect(result?.activeExecution).toEqual(execution);
      const stored = await store.getChat(copyOf(chat.resourceId), chat.id);
      expect(stored?.activeExecution).toEqual(execution);
    });

    it('should round-trip activeKernel through patchChat', async () => {
      const store = createStore();
      const chat = await freshChat(store);

      const result = await store.patchChat(copyOf(chat.resourceId), chat.id, 'activeKernel', 'manifold');

      expect(result?.activeKernel).toBe('manifold');
      const stored = await store.getChat(copyOf(chat.resourceId), chat.id);
      expect(stored?.activeKernel).toBe('manifold');
    });

    it('should clear activeExecution when patched with undefined', async () => {
      const store = createStore();
      const chat = await store.createChat(copyOf(testProject), projectOf(testProject), {
        name: 'WithModel',
        messages: [],
        activeExecution: { kind: 'tau', model: 'seed-model' },
      });
      expect(chat.activeExecution).toEqual({ kind: 'tau', model: 'seed-model' });

      await store.patchChat(copyOf(chat.resourceId), chat.id, 'activeExecution', undefined);

      const stored = await store.getChat(copyOf(chat.resourceId), chat.id);
      expect(stored?.activeExecution).toBeUndefined();
    });

    it('should preserve activeExecution when patching an unrelated field', async () => {
      const store = createStore();
      const chat = await store.createChat(copyOf(testProject), projectOf(testProject), {
        name: 'WithModel',
        messages: [],
        activeExecution: { kind: 'acp', hostId: originAgentHostId, agentId: 'claude' },
        activeKernel: 'manifold',
      });

      await store.patchChat(copyOf(chat.resourceId), chat.id, 'name', 'Renamed');

      const stored = await store.getChat(copyOf(chat.resourceId), chat.id);
      expect(stored?.activeExecution).toEqual({ kind: 'acp', hostId: 'origin', agentId: 'claude' });
      expect(stored?.activeKernel).toBe('manifold');
    });
  });

  describe('softDeleteChat', () => {
    it('should set deletedAt and bump updatedAt atomically', async () => {
      const store = createStore();
      const chat = await freshChat(store);
      await sleep(2);

      const result = await store.softDeleteChat(copyOf(chat.resourceId), chat.id);

      expect(result?.deletedAt).toBeDefined();
      expect(result?.deletedAt).toBeGreaterThanOrEqual(chat.createdAt);
      expect(result?.updatedAt).toBeGreaterThan(chat.updatedAt);
    });

    it('should return undefined when chat does not exist', async () => {
      const store = createStore();
      const result = await store.softDeleteChat(copyOf(testProject), chatIdSchema.parse('chat_missing'));
      expect(result).toBeUndefined();
    });

    it('restores a tombstoned chat to the active list', async () => {
      const store = createStore();
      const chat = await freshChat(store);

      await store.deleteChat(copyOf(chat.resourceId), chat.id);
      expect(await store.getChatsForResource(copyOf(chat.resourceId))).toEqual([]);

      const restored = await store.patchChat(copyOf(chat.resourceId), chat.id, 'deletedAt', undefined);
      expect(restored?.deletedAt).toBeUndefined();
      const activeChats = await store.getChatsForResource(copyOf(chat.resourceId));
      expect(activeChats.map((entry) => entry.id)).toEqual([chat.id]);
    });
  });
});

/**
 * A chat is its record and its log; its composer is not (blueprint W8, D3, D4).
 *
 * `draft`, `messageEdits` and `hasUnreadTurn` moved to this device's composer
 * records, so the chat store neither holds nor hands them out. A chat is not
 * duplicated (R4).
 */
describe('chat file store — composer fields are not the chat’s (W8)', () => {
  const composerFields = ['draft', 'messageEdits', 'hasUnreadTurn'];

  it('creates, reads and lists chats with no composer field', async () => {
    const store = createStore();
    const created = await freshChat(store);
    const read = await store.getChat(copyOf(created.resourceId), created.id);
    const [listed] = await store.getChatsForResource(copyOf(testProject));

    for (const chat of [created, read, listed]) {
      for (const field of composerFields) {
        expect(chat).not.toHaveProperty(field);
      }
    }
  });
});

/**
 * Deletion reclaims the chat's composer record (blueprint D11).
 *
 * The record and its draft-stage attachments are this device's alone, so a
 * deleted chat's half-written message has nothing left to belong to: no path
 * clears `deletedAt`, and the record would outlive every reader of it. The
 * paths are the Home workspace's `/.tau/composers/chats/**`, never the
 * project's, so a sibling chat and a sibling project are untouched by
 * construction — which is what these rows pin.
 */
describe('chat file store — composer record deletion (D11)', () => {
  const projectId = fixtureProjectId('composerone');
  const siblingProjectId = fixtureProjectId('composertwo');
  const recordPath = (project: string, chatId: string): string => `/.tau/composers/chats/${project}/${chatId}.json`;
  const attachmentPath = (project: string, chatId: string): string =>
    `/.tau/composers/chats/${project}/${chatId}/attachments/${'a'.repeat(64)}.png`;

  /** One chat with a draft record and one attachment beside it. */
  const seedComposer = async (
    files: ReturnType<typeof createStoreWithFiles>,
    project: string,
    chatId: string,
  ): Promise<void> => {
    await files.write(
      recordPath(project, chatId),
      `${JSON.stringify({ version: 1, draft: draftMessage(`draft for ${chatId}`) })}\n`,
    );
    await files.write(attachmentPath(project, chatId), 'attachment bytes');
  };

  it('removes the soft-deleted chat’s record and attachments, and nothing else', async () => {
    const files = createStoreWithFiles();
    const chat = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'Deleted',
      messages: [],
    });
    const sibling = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'Kept',
      messages: [],
    });
    const otherProjectChat = await files.store.createChat(copyOf(siblingProjectId), projectOf(siblingProjectId), {
      name: 'Elsewhere',
      messages: [],
    });
    await seedComposer(files, projectId, chat.id);
    await seedComposer(files, projectId, sibling.id);
    await seedComposer(files, siblingProjectId, otherProjectChat.id);

    await files.store.softDeleteChat(copyOf(chat.resourceId), chat.id);

    await expect(files.exists(recordPath(projectId, chat.id))).resolves.toBe(false);
    await expect(files.exists(attachmentPath(projectId, chat.id))).resolves.toBe(false);
    // The named acceptance row: one chat's deletion touches no sibling.
    await expect(files.exists(recordPath(projectId, sibling.id))).resolves.toBe(true);
    await expect(files.exists(attachmentPath(projectId, sibling.id))).resolves.toBe(true);
    await expect(files.exists(recordPath(siblingProjectId, otherProjectChat.id))).resolves.toBe(true);
    await expect(files.exists(attachmentPath(siblingProjectId, otherProjectChat.id))).resolves.toBe(true);
  });

  it('should remove an inactive chat queue while preserving sibling queues', async () => {
    const files = createStoreWithFiles();
    const chat = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'Deleted',
      messages: [],
    });
    const sibling = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'Kept',
      messages: [],
    });
    const queuePath = (id: string): string => `/.tau/composers/chats/${projectId}/${id}/queue.json`;
    await files.write(queuePath(chat.id), '{"version":1,"items":[]}');
    await files.write(queuePath(sibling.id), '{"version":1,"items":[]}');
    await files.store.deleteChat(copyOf(chat.resourceId), chat.id);
    await expect(files.exists(queuePath(chat.id))).resolves.toBe(false);
    await expect(files.exists(queuePath(sibling.id))).resolves.toBe(true);
  });

  /* Chat reconnect W8 (D21 round 1): this device's ratings of a deleted chat go with it, a sibling's stay. */
  it('should remove a purged chat’s ratings and keep a sibling’s', async () => {
    const files = createStoreWithFiles();
    const chat = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'Deleted',
      messages: [],
    });
    const sibling = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'Kept',
      messages: [],
    });
    const ratingsPath = `/.tau/composers/chats/${projectId}/ratings.json`;
    const entry = { value: 'positive', at: 1 };
    await files.write(
      ratingsPath,
      JSON.stringify({ version: 1, chats: { [chat.id]: { run: entry }, [sibling.id]: { run: entry } } }),
    );

    await files.store.softDeleteChat(copyOf(chat.resourceId), chat.id);
    await files.store.purgeChat(copyOf(chat.resourceId), chat.id);

    expect(JSON.parse(await files.read(ratingsPath))).toEqual({ version: 1, chats: { [sibling.id]: { run: entry } } });
  });

  it('removes the record on the hard delete path too', async () => {
    const files = createStoreWithFiles();
    const chat = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'Deleted',
      messages: [],
    });
    await seedComposer(files, projectId, chat.id);

    await files.store.deleteChat(copyOf(chat.resourceId), chat.id);

    await expect(files.exists(recordPath(projectId, chat.id))).resolves.toBe(false);
    await expect(files.exists(attachmentPath(projectId, chat.id))).resolves.toBe(false);
  });

  it('should remove the record of a chat that was already tombstoned (G11)', async () => {
    const files = createStoreWithFiles();
    const chat = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'Deleted elsewhere',
      messages: [],
    });
    await files.store.softDeleteChat(copyOf(chat.resourceId), chat.id);
    // Written after the tombstone: another device deleted it while this one still held a draft.
    await seedComposer(files, projectId, chat.id);

    await files.store.deleteChat(copyOf(chat.resourceId), chat.id);

    await expect(files.exists(recordPath(projectId, chat.id))).resolves.toBe(false);
    await expect(files.exists(attachmentPath(projectId, chat.id))).resolves.toBe(false);
  });

  it('deletes a chat that never had a draft without failing', async () => {
    const files = createStoreWithFiles();
    const chat = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'No draft',
      messages: [],
    });

    await expect(files.store.deleteChat(copyOf(chat.resourceId), chat.id)).resolves.toBeUndefined();
    const deleted = await files.store.getChat(copyOf(chat.resourceId), chat.id);
    expect(deleted?.deletedAt).toBeGreaterThan(0);
  });
});

/** Record lookup discovers logs but never reads transcript bytes. */
describe('chat file store — log ownership boundary', () => {
  const chatId = testChatId('chat_from_files');
  const projectId = fixtureProjectId('fromfiles');
  const record = `${JSON.stringify(
    { id: chatId, resourceId: projectId, name: 'From the log', createdAt: 1, updatedAt: 2 },
    undefined,
    2,
  )}\n`;

  it('reads metadata only for a chat whose log contains turns', async () => {
    const { store, write, reads } = createStoreWithFiles();
    await write(`/projects/${projectId}/.tau/chats/${chatId}/${'chat.json'}`, record);
    await write(`/projects/${projectId}/.tau/chats/${chatId}/events.jsonl`, 'accepted host events');

    const chat = await store.getChat(copyOf(projectId), chatId);
    expect(chat?.name).toBe('From the log');
    expect(chat?.messages).toEqual([]);
    expect(reads).not.toContain(`/projects/${projectId}/.tau/chats/${chatId}/events.jsonl`);
    expect(record).not.toContain('messages');
  });

  it('does not cache or derive a remote segment as record messages', async () => {
    const { store, write, reads } = createStoreWithFiles();
    await write(`/projects/${projectId}/.tau/chats/${chatId}/chat.json`, record);
    await write(`/projects/${projectId}/.tau/chats/${chatId}/events/device-b.jsonl`, 'remote host events');
    const chat = await store.getChat(copyOf(projectId), chatId);
    expect(chat?.messages).toEqual([]);
    expect(reads).not.toContain(`/projects/${projectId}/.tau/chats/${chatId}/events/device-b.jsonl`);
  });

  it('lists modern metadata without reading either local or foreign log segments', async () => {
    const { store, write, reads, directoriesRead } = createStoreWithFiles();
    const modernRecord = JSON.stringify({
      id: chatId,
      resourceId: projectId,
      name: 'Modern chat',
      createdAt: 1,
      updatedAt: 2,
      recencyAt: 3,
    });
    await write(`/projects/${projectId}/.tau/chats/${chatId}/chat.json`, modernRecord);
    await write(`/projects/${projectId}/.tau/chats/${chatId}/events.jsonl`, 'local host events');
    await write(`/projects/${projectId}/.tau/chats/${chatId}/events/device-b.jsonl`, 'remote host events');

    expect(await store.getChatRecordsForResource(copyOf(projectId))).toEqual([
      expect.objectContaining({ id: chatId, name: 'Modern chat', recencyAt: 3 }),
    ]);
    expect(reads).toEqual([`/projects/${projectId}/.tau/chats/${chatId}/chat.json`]);
    expect(directoriesRead).toEqual([`/projects/${projectId}/.tau/chats`]);

    const fullChats = await store.getChatsForResource(copyOf(projectId));
    expect(fullChats[0]?.messages).toEqual([]);
    expect(reads).not.toContain(`/projects/${projectId}/.tau/chats/${chatId}/events.jsonl`);
    expect(reads).not.toContain(`/projects/${projectId}/.tau/chats/${chatId}/events/device-b.jsonl`);
  });

  it('keeps log-only chats visible and falls back to creation time for legacy metadata', async () => {
    const { store, write } = createStoreWithFiles();
    const logOnlyId = testChatId('chat_log_only');
    await write(`/projects/${projectId}/.tau/chats/${chatId}/chat.json`, record);
    await write(`/projects/${projectId}/.tau/chats/${chatId}/events.jsonl`, 'local host events');
    await write(`/projects/${projectId}/.tau/chats/${logOnlyId}/events.jsonl`, 'remote host events');

    const full = await store.getChatsForResource(copyOf(projectId));
    const metadata = await store.getChatRecordsForResource(copyOf(projectId));
    expect(metadata.map((chat) => chat.id).sort((left, right) => left.localeCompare(right))).toEqual(
      full.map((chat) => chat.id).sort((left, right) => left.localeCompare(right)),
    );
    expect(metadata.map((chat) => chat.recencyAt).sort((left, right) => (left ?? 0) - (right ?? 0))).toEqual(
      full.map((chat) => getChatRecencyAt(chat)).sort((left, right) => left - right),
    );
    expect(metadata.find((chat) => chat.id === chatId)?.recencyAt).toBe(1);
    expect(metadata.find((chat) => chat.id === logOnlyId)?.recencyAt).toBe(0);
    expect(metadata.find((chat) => chat.id === logOnlyId)?.name).toBe('New chat');
  });

  it('should not list the desktop registration probe as a chat in either project', async () => {
    const { store, write } = createStoreWithFiles();
    const probeChatId = testChatId('00000000-0000-4000-8000-000000000000');
    const home = homeProject;
    const workspace = workspaceProject;
    await write(`/projects/${home}/.tau/chats/${probeChatId}/events.jsonl`, '');
    await write(`/projects/${home}/.tau/chats/${chatId}/events.jsonl`, 'local host events');
    await write(`/projects/${workspace}/.tau/chats/${probeChatId}/events.jsonl`, '');
    await write(`/projects/${workspace}/.tau/chats/${probeChatId}/events/device-b.jsonl`, '');

    const homeRecords = await store.getChatRecordsForResource(copyOf(home));
    expect(homeRecords.map((chat) => chat.id)).toEqual([chatId]);
    expect(await store.getChatRecordsForResource(copyOf(workspace))).toEqual([]);
    expect(await store.getChat(copyOf(home), probeChatId)).toBeUndefined();
    expect(await store.getChat(copyOf(workspace), probeChatId)).toBeUndefined();
  });

  it('reads changed projected metadata on the next listing', async () => {
    const { store, write } = createStoreWithFiles();
    await write(`/projects/${projectId}/.tau/chats/${chatId}/chat.json`, record);
    expect(await store.getChatRecordsForResource(copyOf(projectId))).toMatchObject([
      { name: 'From the log', recencyAt: 1 },
    ]);

    await write(
      `/projects/${projectId}/.tau/chats/${chatId}/chat.json`,
      JSON.stringify({
        id: chatId,
        resourceId: projectId,
        name: 'After sync',
        createdAt: 1,
        updatedAt: 3,
        recencyAt: 3,
      }),
    );

    expect(await store.getChatRecordsForResource(copyOf(projectId))).toMatchObject([
      { name: 'After sync', recencyAt: 3 },
    ]);
  });

  /* A record that has not landed yet is a real runtime state, not a migration
   * shim: the fetch path projects segments and `chat.json` as separate writes
   * (a1 review R4). */
  it('lists a chat directory that holds a log but no record yet', async () => {
    const { store, write } = createStoreWithFiles();
    await write(`/projects/${projectId}/.tau/chats/${chatId}/events.jsonl`, 'accepted host events');

    const listed = await store.getChatsForResource(copyOf(projectId));
    expect(listed.map((chat) => chat.id)).toEqual([chatId]);
    expect(listed[0]?.messages).toEqual([]);
  });

  it('lists a foreign-log-only chat directory before its record arrives', async () => {
    const { store, write } = createStoreWithFiles();
    await write(`/projects/${projectId}/.tau/chats/${chatId}/events/device-b.jsonl`, 'remote host events');
    const listed = await store.getChatsForResource(copyOf(projectId));
    expect(listed.map((chat) => chat.id)).toEqual([chatId]);
  });
});

/*
 * XD2: `chat.json` syncs to every device, so it keeps the chat's intent and no
 * device's placement. `desktop`, `origin` and a loopback id each name a host on
 * the device that wrote them; read anywhere, they mean "local placement".
 */
describe('chat file store — device-relative placement never reaches chat.json', () => {
  const projectId = handoffProject;
  const model = 'anthropic-claude-opus-4.8';
  const recordOf = (chatId: string): string => `/projects/${projectId}/.tau/chats/${chatId}/chat.json`;

  it.each([
    ['desktop', 'desktop'],
    ['origin', 'origin'],
    ['loopback', 'loopback:http://127.0.0.1:4100'],
  ])('should read a %s placement another device wrote as local placement', async (_label, hostId) => {
    const files = createStoreWithFiles();
    const chatId = testChatId(`chat_${_label}`);
    await files.write(
      recordOf(chatId),
      `${JSON.stringify({
        id: chatId,
        resourceId: projectId,
        name: 'From the desktop',
        createdAt: 1,
        updatedAt: 1,
        activeExecution: { kind: 'tau', model, hostId, effort: 'high' },
      })}\n`,
    );

    const chat = await files.reopen().getChat(copyOf(projectId), chatId);

    expect(chat?.activeExecution).toEqual({ kind: 'tau', model, effort: 'high' });
  });

  /*
   * A legacy record's daemon is adopted only by the session that opens it where the daemon is reachable (never on a
   * list read), and only that adopting write drops it from the record: every other write keeps it for the device it
   * names.
   */
  it.each([
    ['origin', 'origin'],
    ['loopback', 'loopback:http://127.0.0.1:4100'],
  ])(
    'should keep a legacy %s placement through unrelated writes and through every device that adopts it',
    async (_label, hostId) => {
      const files = createStoreWithFiles();
      const chatId = testChatId(`chat_legacy_${_label}`);
      await files.write(
        recordOf(chatId),
        `${JSON.stringify({
          id: chatId,
          resourceId: projectId,
          name: 'Pinned to a daemon',
          createdAt: 1,
          updatedAt: 1,
          activeExecution: { kind: 'tau', model, hostId },
        })}\n`,
      );
      const store = files.reopen();
      const storedHost = async (): Promise<unknown> =>
        (JSON.parse(await files.read(recordOf(chatId))) as { activeExecution?: { hostId?: unknown } }).activeExecution
          ?.hostId;

      const listed = await store.getChatRecordsForResource(copyOf(projectId));
      expect(listed.map((chat) => chat.activeExecution)).toEqual([{ kind: 'tau', model }]);

      /* A recency touch and a rename keep it. */
      await store.touchChatRecency(copyOf(projectId), chatId, Date.now());
      await store.updateChat(copyOf(projectId), chatId, { name: 'Renamed' });
      expect(await storedHost()).toBe(hostId);

      /* A device that cannot reach it never adopts it; every one that can adopts it into its own placements, and the
       * synced record keeps it for the device it was really written on (no device can prove it is that one). */
      await expect(
        store.adoptLegacyChatPlacement?.(copyOf(projectId), chatId, async () => false),
      ).resolves.toBeUndefined();
      expect(await storedHost()).toBe(hostId);
      await expect(store.adoptLegacyChatPlacement?.(copyOf(projectId), chatId, async () => true)).resolves.toBe(hostId);
      expect(await storedHost()).toBe(hostId);
      await expect(store.adoptLegacyChatPlacement?.(copyOf(projectId), chatId, async () => true)).resolves.toBe(hostId);
    },
  );

  /* An explicit choice of the chat's execution supersedes a legacy pin, even one that names the same model. */
  it.each([
    ['another model', { kind: 'tau', model: 'openai-gpt-5.5' }],
    ['the same model', { kind: 'tau', model }],
  ] as const)('should drop a legacy placement when the execution is chosen again, with %s', async (_label, chosen) => {
    const files = createStoreWithFiles();
    const chatId = testChatId('chat_legacy_superseded');
    await files.write(
      recordOf(chatId),
      `${JSON.stringify({
        id: chatId,
        resourceId: projectId,
        name: 'Pinned',
        createdAt: 1,
        updatedAt: 1,
        activeExecution: { kind: 'tau', model, hostId: 'origin' },
      })}\n`,
    );
    const store = files.reopen();

    await store.patchChat(copyOf(projectId), chatId, 'activeExecution', chosen);

    const stored = JSON.parse(await files.read(recordOf(chatId))) as { activeExecution?: unknown };
    expect(stored.activeExecution).toEqual(chosen);
    await expect(
      store.adoptLegacyChatPlacement?.(copyOf(projectId), chatId, async () => true),
    ).resolves.toBeUndefined();
  });

  /* A session's open reads the chat record once: the legacy host is answered from that read, not a second one. */
  it('should answer the legacy host from the record the open already read', async () => {
    const files = createStoreWithFiles();
    const chatId = testChatId('chat_legacy_read_once');
    await files.write(
      recordOf(chatId),
      `${JSON.stringify({
        id: chatId,
        resourceId: projectId,
        name: 'Pinned',
        createdAt: 1,
        updatedAt: 1,
        activeExecution: { kind: 'tau', model, hostId: 'origin' },
      })}\n`,
    );
    const store = files.reopen();
    await store.getChat(copyOf(projectId), chatId);
    const before = files.reads.filter((path) => path.endsWith(`${chatId}/chat.json`)).length;

    await expect(store.adoptLegacyChatPlacement?.(copyOf(projectId), chatId, async () => true)).resolves.toBe('origin');

    expect(files.reads.filter((path) => path.endsWith(`${chatId}/chat.json`)).length).toBe(before);
  });

  /* Every writer that sets the chat's execution supersedes a legacy pin, not just a patch of it. */
  it('should drop a legacy placement when an update sets a new execution', async () => {
    const files = createStoreWithFiles();
    const chatId = testChatId('chat_legacy_updated');
    await files.write(
      recordOf(chatId),
      `${JSON.stringify({
        id: chatId,
        resourceId: projectId,
        name: 'Pinned',
        createdAt: 1,
        updatedAt: 1,
        activeExecution: { kind: 'tau', model, hostId: 'origin' },
      })}\n`,
    );
    const store = files.reopen();

    await store.updateChat(copyOf(projectId), chatId, { activeExecution: { kind: 'tau', model: 'openai-gpt-5.5' } });

    expect((JSON.parse(await files.read(recordOf(chatId))) as { activeExecution?: unknown }).activeExecution).toEqual({
      kind: 'tau',
      model: 'openai-gpt-5.5',
    });
    await expect(
      store.adoptLegacyChatPlacement?.(copyOf(projectId), chatId, async () => true),
    ).resolves.toBeUndefined();
  });

  it('should write a local placement row as no hostId at all', async () => {
    const files = createStoreWithFiles();
    const chat = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'Desktop chat',
      messages: [],
      activeExecution: { kind: 'tau', model, hostId: desktopAgentHostId },
    });
    await files.store.patchChat(copyOf(chat.resourceId), chat.id, 'activeExecution', {
      kind: 'tau',
      model: 'openai-gpt-5.5',
      hostId: originAgentHostId,
    });

    const written = JSON.parse(await files.read(recordOf(chat.id))) as Record<string, unknown>;
    expect(written['activeExecution']).toEqual({ kind: 'tau', model: 'openai-gpt-5.5' });
  });

  it('should treat a device-relative placement over an absent one as no change', async () => {
    const files = createStoreWithFiles();
    const chat = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'Web chat',
      messages: [],
      activeExecution: { kind: 'tau', model },
    });

    await expect(
      files.store.patchChat(copyOf(chat.resourceId), chat.id, 'activeExecution', {
        kind: 'tau',
        model,
        hostId: desktopAgentHostId,
      }),
    ).resolves.toBeUndefined();
    const reread = await files.store.getChat(copyOf(chat.resourceId), chat.id);
    expect(reread?.updatedAt).toBe(chat.updatedAt);
  });

  it('should keep a paired device id and an external agent’s host, which name real machines', async () => {
    const files = createStoreWithFiles();
    const paired = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'On the studio',
      messages: [],
      activeExecution: { kind: 'tau', model, hostId: agentHostIdSchema.parse('dev_studio_mini') },
    });
    const external = await files.store.createChat(copyOf(projectId), projectOf(projectId), {
      name: 'Codex on the desktop',
      messages: [],
      activeExecution: { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' },
    });

    const reader = files.reopen();
    const [pairedChat, externalChat] = await Promise.all([
      reader.getChat(copyOf(projectId), paired.id),
      reader.getChat(copyOf(projectId), external.id),
    ]);
    expect(pairedChat?.activeExecution).toEqual({
      kind: 'tau',
      model,
      hostId: 'dev_studio_mini',
    });
    expect(externalChat?.activeExecution).toEqual({
      kind: 'acp',
      hostId: 'desktop',
      agentId: 'codex',
    });
  });
});
