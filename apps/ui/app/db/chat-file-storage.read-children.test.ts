/**
 * Project-library fast path FW6: a project's chat list is one bridge call, `readChildren` on `.tau/chats`, where it
 * was a listing, a record read per chat and two probes per chat with no record. It answers what the file-by-file reads
 * answered, and a peer that predates the call, or a call that fails, is read file by file as before.
 */
import { testChatId } from '#services/agent-ids.fixture.js';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { describe, expect, it } from 'vitest';
import { createMemoryProvider } from '@taucad/filesystem/backend';
import type { FileSystemProvider } from '@taucad/filesystem';
import type { ChatStorage, ChatWorkingCopy } from '@taucad/project-library/types/chat-storage.types';
import { migratedWorkingCopyId, projectIdSchema } from '@taucad/project-core/project-id';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { createChatFileStore } from '#db/chat-file-storage.js';
import type { ChatStoreClient } from '#db/chat-file-storage.js';
import { chatIdSchema } from '@taucad/project-core/chat-id';

const decoder = new TextDecoder();

type ChildRow = [name: string, files: Array<Uint8Array<ArrayBuffer> | 'missing'>, present: string[]];

/**
 * A chat store over one in-memory filesystem, through a client that counts every call as a bridge connection would
 * carry it. The client speaks absolute workspace paths and the provider rooted ones, the one translation the real
 * client does.
 */
const createStoreWithFiles = (
  options: Readonly<{
    /**
     * Whether the client serves `readChildren`: `'served'` answers it as the host derives it, `'fails'` refuses every
     * call with `EIO`, and `'unknown'` is a host that predates the call, which answers each one `Unknown method` (the
     * connection's proxy offers every name), and `'relayed-unknown'` a host whose own relay lacks another method. A client
     * without it is a peer whose client predates the call.
     */
    readChildren?: 'served' | 'fails' | 'unknown' | 'relayed-unknown';
  }> = {},
) => {
  const mutex = new KeyedMutex<string>();
  let filesystem: FileSystemProvider | undefined;
  const provider = async (): Promise<FileSystemProvider> => {
    filesystem ??= await createMemoryProvider();
    return filesystem;
  };
  const rooted = (path: string): string => path.replace(/^\/+/u, '');
  /** Every call, `<method> <path>`. */
  const calls: string[] = [];
  /** Every call that rejected with `ENOENT`, `<method> <path>`. */
  const absent: string[] = [];
  const call = async <T>(method: string, path: string, run: () => Promise<T>): Promise<T> => {
    calls.push(`${method} ${path}`);
    try {
      return await run();
    } catch (error) {
      if ((error as { code?: unknown } | undefined)?.code === 'ENOENT') {
        absent.push(`${method} ${path}`);
      }
      throw error;
    }
  };
  async function readFile(path: string, encoding: 'utf8'): Promise<string>;
  async function readFile(path: string): Promise<Uint8Array<ArrayBuffer>>;
  async function readFile(path: string, encoding?: 'utf8'): Promise<string | Uint8Array<ArrayBuffer>> {
    return call('readFile', path, async () => {
      const provided = await provider();
      const bytes = await provided.readFile(rooted(path));
      return encoding === 'utf8' ? decoder.decode(bytes) : bytes;
    });
  }
  /* The worker client removes a directory whole; a provider only removes an empty one. */
  const removeTree = async (provided: FileSystemProvider, path: string): Promise<void> => {
    for (const name of await provided.readdir(path)) {
      const child = `${path}/${name}`;
      // oxlint-disable-next-line no-await-in-loop -- sequential traversal, as the file service's own recursive remove is.
      const entry = await provided.stat(child);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await (entry.type === 'dir' ? removeTree(provided, child) : provided.unlink(child));
    }
    await provided.rmdir(path);
  };
  /* Whether one probe is there, as the host asks it: a last segment `*<suffix>` lists its directory. */
  const probed = async (provided: FileSystemProvider, child: string, probe: string): Promise<boolean> => {
    const star = probe.lastIndexOf('/*');
    if (star === -1) {
      return provided.exists(`${child}/${probe}`);
    }
    const directory = `${child}/${probe.slice(0, star)}`;
    if (!(await provided.exists(directory))) {
      return false;
    }
    const entries = await provided.readdir(directory);
    return entries.some((entry) => entry.endsWith(probe.slice(star + 2)));
  };
  /* The bridge's `readChildren` as the host derives it: each child's named files, and probes only where none is. */
  const readChildren: NonNullable<ChatStoreClient['readChildren']> = async (path, { read, probe = [] }) =>
    call('readChildren', path, async () => {
      if (options.readChildren === 'fails') {
        throw Object.assign(new Error('The authority could not read.'), { code: 'EIO' });
      }
      if (options.readChildren === 'unknown') {
        throw new Error('Unknown method: readChildren');
      }
      if (options.readChildren === 'relayed-unknown') {
        throw new Error('Unknown method: readdir');
      }
      const provided = await provider();
      if (!(await provided.exists(rooted(path)))) {
        return [];
      }
      const names = await provided.readdir(rooted(path));
      const rows = await Promise.all(
        names.map(async (name): Promise<ChildRow | undefined> => {
          const child = rooted(`${path}/${name}`);
          const files = await Promise.all(
            read.map(async (file): Promise<Uint8Array<ArrayBuffer> | 'missing'> => {
              if (!(await provided.exists(`${child}/${file}`))) {
                return 'missing';
              }
              return new Uint8Array(await provided.readFile(`${child}/${file}`));
            }),
          );
          if (files.some((data) => data !== 'missing')) {
            return [name, files, []];
          }
          const found = await Promise.all(probe.map(async (entry) => probed(provided, child, entry)));
          const present = probe.filter((_entry, index) => found[index]);
          return present.length === 0 ? undefined : [name, files, present];
        }),
      );
      return rows.filter((row) => row !== undefined);
    });
  const client: ChatStoreClient = {
    readFile,
    writeFile: async (path, data) => {
      const provided = await provider();
      await provided.writeFile(rooted(path), data);
    },
    readdir: async (path) =>
      call('readdir', path, async () => {
        const provided = await provider();
        return provided.readdir(rooted(path));
      }),
    exists: async (path) =>
      call('exists', path, async () => {
        const provided = await provider();
        return provided.exists(rooted(path));
      }),
    unlink: async (path) => {
      const provided = await provider();
      await provided.unlink(rooted(path));
    },
    rmdir: async (path, rmdirOptions) => {
      const provided = await provider();
      await (rmdirOptions?.recursive === true ? removeTree(provided, rooted(path)) : provided.rmdir(rooted(path)));
    },
    ...(options.readChildren === undefined ? {} : { readChildren }),
  };
  return {
    client,
    calls,
    absent,
    reopen: (workingCopies: () => Promise<readonly ChatWorkingCopy[]>): ChatStorage =>
      createChatFileStore({ client, workingCopies, queueLock: mutex.run.bind(mutex) }),
    /* Seed the checkout the way a fetch's projection does: files appear, and nothing the store wrote put them there. */
    write: async (path: string, content: string): Promise<void> => {
      const provided = await provider();
      await provided.writeFile(rooted(path), content);
    },
  };
};

describe('chat file store — one bridge call per project', () => {
  const projectId = projectIdSchema.parse('proj_0000000000000000batch');
  const otherProjectId = projectIdSchema.parse('proj_0000000000000000other');
  /* Each project's one working copy, keyed as a migrated row is (project identity OQ3): its route is its key's. */
  const copyOf = (project: ProjectId): WorkingCopyId => migratedWorkingCopyId(project);
  const listedCopies =
    (...projects: readonly ProjectId[]) =>
    async (): Promise<ChatWorkingCopy[]> =>
      projects.map((project) => ({ workingCopyId: copyOf(project), projectId: project }));
  const chatFile = (project: string, chatId: string, path: string): string =>
    `/projects/${project}/.tau/chats/${chatId}/${path}`;
  const recordText = (chatId: string, project: string, extra: Record<string, unknown> = {}): string =>
    `${JSON.stringify({ id: chatId, resourceId: project, name: `Chat ${chatId}`, createdAt: 1, updatedAt: 2, ...extra })}\n`;
  const byId = <Row extends { id: string }>(rows: readonly Row[]): Row[] =>
    rows.toSorted((left, right) => left.id.localeCompare(right.id));

  /** Every listing a reader asks of one project, in id order. */
  const listings = async (store: ChatStorage, project: ProjectId) => ({
    chats: byId(await store.getChatsForResource(copyOf(project))),
    allChats: byId(await store.getChatsForResource(copyOf(project), { includeDeleted: true })),
    records: byId(await store.getChatRecordsForResource(copyOf(project))),
    allRecords: byId(await store.getChatRecordsForResource(copyOf(project), { includeDeleted: true })),
  });
  /** An all-chats read's rows, in id order, each with its copy. */
  const byChatId = <Row extends Readonly<{ chat: { id: string } }>>(rows: readonly Row[]): Row[] =>
    rows.toSorted((left, right) => left.chat.id.localeCompare(right.chat.id));

  /**
   * A chat with a record, a log-only chat, a foreign-log-only chat, a directory with neither and the registration
   * probe; and, unless left out, an unreadable record beside a log, which the per-file read decides.
   */
  const seed = async (
    files: ReturnType<typeof createStoreWithFiles>,
    project: string,
    unreadable: 'with-unreadable' | 'readable-only' = 'with-unreadable',
  ): Promise<void> => {
    await files.write(chatFile(project, 'chat_record', 'chat.json'), recordText('chat_record', project));
    await files.write(chatFile(project, 'chat_record', 'events.jsonl'), '{}\n');
    await files.write(chatFile(project, 'chat_log_only', 'events.jsonl'), '{}\n');
    await files.write(chatFile(project, 'chat_foreign_only', 'events/device-b.jsonl'), '{}\n');
    if (unreadable === 'with-unreadable') {
      await files.write(chatFile(project, 'chat_unreadable', 'chat.json'), '{ not json');
      await files.write(chatFile(project, 'chat_unreadable', 'events.jsonl'), '{}\n');
    }
    await files.write(chatFile(project, 'chat_attachments_only', 'attachments/a.png'), 'png');
    await files.write(chatFile(project, '00000000-0000-4000-8000-000000000000', 'events.jsonl'), '');
  };

  /** The same files read file by file, as a peer without `readChildren` reads them. */
  const perFileStore = (files: ReturnType<typeof createStoreWithFiles>): ChatStorage => {
    const { readChildren: _batched, ...client } = files.client;
    return createChatFileStore({ client, workingCopies: listedCopies(projectId, otherProjectId) });
  };

  it("should list a project's chats, records and logs alike, with one bridge call", async () => {
    const files = createStoreWithFiles({ readChildren: 'served' });
    await seed(files, projectId, 'readable-only');
    const store = files.reopen(listedCopies(projectId));

    files.calls.length = 0;
    await store.getChatRecordsForResource(copyOf(projectId));
    expect(files.calls).toEqual([`readChildren /projects/${projectId}/.tau/chats`]);

    files.calls.length = 0;
    const chats = await store.getChatsForResource(copyOf(projectId));
    expect(files.calls).toEqual([`readChildren /projects/${projectId}/.tau/chats`]);
    expect(chats.map((chat) => chat.id).toSorted()).toEqual(['chat_foreign_only', 'chat_log_only', 'chat_record']);
  });

  it('should list every project with one bridge call each', async () => {
    const files = createStoreWithFiles({ readChildren: 'served' });
    await files.write(chatFile(projectId, 'chat_a', 'chat.json'), recordText('chat_a', projectId));
    await files.write(chatFile(otherProjectId, 'chat_b', 'chat.json'), recordText('chat_b', otherProjectId));
    await files.write(chatFile(otherProjectId, 'chat_c', 'chat.json'), recordText('chat_c', otherProjectId));
    const store = files.reopen(listedCopies(projectId, otherProjectId));

    files.calls.length = 0;
    const records = await store.getAllChatRecords();

    expect(files.calls.toSorted()).toEqual([
      `readChildren /projects/${projectId}/.tau/chats`,
      `readChildren /projects/${otherProjectId}/.tau/chats`,
    ]);
    expect(records.map(({ chat }) => chat.id).toSorted()).toEqual(['chat_a', 'chat_b', 'chat_c']);
    /* Each chat is listed with the working copy that holds it. */
    expect(byChatId(records).map(({ workingCopyId }) => workingCopyId)).toEqual([
      copyOf(projectId),
      copyOf(otherProjectId),
      copyOf(otherProjectId),
    ]);
  });

  it('should list a project with no chats without a call that rejects ENOENT', async () => {
    const files = createStoreWithFiles({ readChildren: 'served' });
    await files.write(`/projects/${projectId}/tau.json`, '{}');
    const store = files.reopen(listedCopies(projectId));

    expect(await store.getChatsForResource(copyOf(projectId))).toEqual([]);
    expect(await store.getChatRecordsForResource(copyOf(projectId))).toEqual([]);
    expect(await store.getAllChats()).toEqual([]);

    expect(files.absent).toEqual([]);
    expect(files.calls.every((entry) => entry.startsWith('readChildren '))).toBe(true);
  });

  it('should answer what the file-by-file reads answer through create, rename, soft delete, restore and purge', async () => {
    const files = createStoreWithFiles({ readChildren: 'served' });
    await seed(files, projectId);
    const store = files.reopen(listedCopies(projectId, otherProjectId));
    const expectSame = async (): Promise<void> => {
      expect(await listings(store, projectId)).toEqual(await listings(perFileStore(files), projectId));
      expect(byChatId(await store.getAllChatRecords({ includeDeleted: true }))).toEqual(
        byChatId(await perFileStore(files).getAllChatRecords({ includeDeleted: true })),
      );
    };

    await expectSame();
    const created = await store.createChat(copyOf(projectId), projectId, { name: 'Created', messages: [] });
    await expectSame();
    await store.patchChat(copyOf(projectId), created.id, 'name', 'Renamed');
    await expectSame();
    await store.softDeleteChat(copyOf(projectId), created.id);
    await expectSame();
    await store.patchChat(copyOf(projectId), created.id, 'deletedAt', undefined);
    await expectSame();
    await store.softDeleteChat(copyOf(projectId), created.id);
    await store.purgeChat(copyOf(projectId), created.id);
    await expectSame();
    const { allRecords } = await listings(store, projectId);
    expect(allRecords.map((record) => record.id)).not.toContain(created.id);
  });

  it.each(['fails', undefined] as const)('should read file by file when readChildren %s', async (readChildren) => {
    const files = createStoreWithFiles(readChildren === undefined ? {} : { readChildren });
    await seed(files, projectId);
    const store = files.reopen(listedCopies(projectId));

    expect(await listings(store, projectId)).toEqual(await listings(perFileStore(files), projectId));
    expect(files.calls).toContain(`readdir /projects/${projectId}/.tau/chats`);
  });

  it('should leave an unreadable record to the per-file read, which finds its log', async () => {
    const files = createStoreWithFiles({ readChildren: 'served' });
    await seed(files, projectId);
    const store = files.reopen(listedCopies(projectId));

    const chats = await store.getChatsForResource(copyOf(projectId));

    expect(chats.find((chat) => chat.id === chatIdSchema.parse('chat_unreadable'))).toMatchObject({
      name: 'New chat',
      createdAt: 0,
    });
    expect(files.calls).toContain(`exists ${chatFile(projectId, 'chat_unreadable', 'events.jsonl')}`);
  });

  it('should write a chat through the working copy the call names, so a mutation searches no project', async () => {
    const files = createStoreWithFiles({ readChildren: 'served' });
    await seed(files, projectId);
    /* No inventory, and no listing first: the call names the copy, and only that copy's directory is read. */
    const store = files.reopen(listedCopies());

    files.calls.length = 0;
    await expect(
      store.patchChat(copyOf(projectId), chatIdSchema.parse('chat_record'), 'name', 'Renamed'),
    ).resolves.toMatchObject({
      name: 'Renamed',
    });
    await expect(store.getChat(copyOf(projectId), chatIdSchema.parse('chat_log_only'))).resolves.toMatchObject({
      id: 'chat_log_only',
    });
    expect(files.calls.every((entry) => entry.includes(`/projects/${copyOf(projectId)}/`))).toBe(true);
    /* The same chat id in another copy is another document, which holds nothing. */
    await expect(store.getChat(copyOf(otherProjectId), chatIdSchema.parse('chat_record'))).resolves.toBeUndefined();
  });

  it('should answer a legacy host from the listing, with no read of its own', async () => {
    const files = createStoreWithFiles({ readChildren: 'served' });
    await files.write(
      chatFile(projectId, 'chat_pinned', 'chat.json'),
      recordText('chat_pinned', projectId, { activeExecution: { kind: 'tau', model: 'model_test', hostId: 'origin' } }),
    );
    const store = files.reopen(listedCopies(projectId));
    const [listed] = await store.getChatsForResource(copyOf(projectId));
    files.calls.length = 0;

    await expect(
      store.adoptLegacyChatPlacement?.(copyOf(projectId), testChatId('chat_pinned'), async () => true),
    ).resolves.toBe('origin');

    expect(listed?.activeExecution).toEqual({ kind: 'tau', model: 'model_test' });
    expect(files.calls).toEqual([]);
  });

  it.each([
    ['holds only a log', 'events.jsonl'],
    ['holds neither a record nor a log', 'attachments/a.png'],
  ])('should forget a legacy host once the listing shows its directory %s', async (_state, kept) => {
    const files = createStoreWithFiles({ readChildren: 'served' });
    await files.write(
      chatFile(projectId, 'chat_pinned', 'chat.json'),
      recordText('chat_pinned', projectId, { activeExecution: { kind: 'tau', model: 'model_test', hostId: 'origin' } }),
    );
    await files.write(chatFile(projectId, 'chat_pinned', kept), 'kept');
    const store = files.reopen(listedCopies(projectId));
    await store.getChatsForResource(copyOf(projectId));

    await files.client.unlink(chatFile(projectId, 'chat_pinned', 'chat.json'));
    await store.getChatsForResource(copyOf(projectId));

    /* The record is gone, so no host is answered from what the first listing read. */
    await expect(
      store.adoptLegacyChatPlacement?.(copyOf(projectId), testChatId('chat_pinned'), async () => true),
    ).resolves.toBeUndefined();
  });

  it('should ask a host that does not know readChildren once, then read file by file', async () => {
    const files = createStoreWithFiles({ readChildren: 'unknown' });
    await seed(files, projectId, 'readable-only');
    const store = files.reopen(listedCopies(projectId, otherProjectId));
    const batchedCalls = () => files.calls.filter((entry) => entry.startsWith('readChildren '));

    const first = await listings(store, projectId);
    await store.getAllChatRecords();
    const second = await listings(store, projectId);

    expect(batchedCalls()).toHaveLength(1);
    expect(second).toEqual(first);
    expect(first).toEqual(await listings(perFileStore(files), projectId));
  });

  it.each(['fails', 'relayed-unknown'] as const)('should ask again after a call that %s', async (readChildren) => {
    const files = createStoreWithFiles({ readChildren });
    await seed(files, projectId, 'readable-only');
    const store = files.reopen(listedCopies(projectId));

    await store.getChatRecordsForResource(copyOf(projectId));
    await store.getChatRecordsForResource(copyOf(projectId));

    expect(files.calls.filter((entry) => entry.startsWith('readChildren '))).toHaveLength(2);
  });
});
