import type { CreatedChat, ChatStorage } from '@taucad/project-library/types/chat-storage.types';
import { testChatId } from '#services/agent-ids.fixture.js';
import { describe, it, expect, vi } from 'vitest';
import type { Chat } from '@taucad/chat';
import type { ChatRecord } from '@taucad/chat/schemas';
import { QueryClient } from '@tanstack/react-query';
import type { ProjectReadiness, RevisionStatusProjection } from '@taucad/revisions';
import { ensureFocusedChatForProject, isKnownChatId, mayCreateChat } from '#runtime/project-runtime.helpers.js';
import { projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { generatePrefixedId } from '@taucad/utils/id';
import { idPrefix } from '@taucad/types/constants';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const projectTest = routeKeyFixture('project_test');
const projectOther = routeKeyFixture('project_other');

/* The project route's working copy, with a minted key distinct from its project id (project identity W3). */
const copy = {
  workingCopyId: workingCopyIdSchema.parse(generatePrefixedId(idPrefix.workingCopy)),
  projectId: projectIdSchema.parse('proj_test00000000000000000'),
};

const makeChat = (overrides: Partial<Chat> & { id: string }): CreatedChat => ({
  resourceId: storedProjectIdSchema.parse(projectTest),
  name: 'New chat',
  messages: [],
  createdAt: 1000,
  updatedAt: 1000,
  ...overrides,
  id: testChatId(overrides.id),
});

const cloudStatus = (
  sync: Partial<RevisionStatusProjection['sync']>,
  readiness: ProjectReadiness,
): Pick<RevisionStatusProjection, 'sync' | 'remote' | 'readiness'> =>
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- only the read fields matter here.
  ({
    remote: { kind: 'tau', phase: 'connected' },
    readiness,
    sync: { state: 'pending', online: true, pendingCount: 0, hasAppliedRemote: false, chats: 'loading', ...sync },
  }) as Pick<RevisionStatusProjection, 'sync' | 'remote' | 'readiness'>;

/* SP2h: a chat may be made once the chats may open, not once the whole apply lands. */
describe('mayCreateChat', () => {
  it('lets a cloud open make a chat once its chats land and its entry closure is readable', () => {
    expect(mayCreateChat(cloudStatus({ pullPhase: 'applying', chats: 'ready' }, 'entryReady'), true, true)).toBe(true);
    expect(mayCreateChat(cloudStatus({ pullPhase: 'applying', chats: 'loading' }, 'entryReady'), true, true)).toBe(
      false,
    );
    expect(mayCreateChat(cloudStatus({ pullPhase: 'applying', chats: 'ready' }, 'treeReady'), true, true)).toBe(false);
    expect(mayCreateChat(cloudStatus({ pullPhase: 'applying', chats: 'ready' }, 'entryReady'), true, false)).toBe(
      false,
    );
    expect(mayCreateChat(cloudStatus({ state: 'queued', chats: 'ready' }, 'entryReady'), true, true)).toBe(false);
  });
  it('asks only for the chats outside a cloud open, and nothing of a project with no Tau remote', () => {
    expect(mayCreateChat(cloudStatus({ chats: 'ready' }, 'connected'), false, true)).toBe(true);
    expect(mayCreateChat(cloudStatus({ chats: 'loading' }, 'filled'), false, true)).toBe(false);
    /* Chat sync off: no history is coming, so a chat may be made at once, during an open or after it. */
    expect(mayCreateChat(cloudStatus({ chats: 'disabled' }, 'connected'), false, true)).toBe(true);
    expect(mayCreateChat(cloudStatus({ pullPhase: 'applying', chats: 'disabled' }, 'entryReady'), true, true)).toBe(
      true,
    );
    expect(mayCreateChat(undefined, false, true)).toBe(true);
  });
});

describe('ensureFocusedChatForProject', () => {
  it('does not repair an empty chat list until cloud discovery authorizes creation', async () => {
    const createNavigationRepairChat = vi.fn<ChatStorage['createNavigationRepairChat']>();
    const result = await ensureFocusedChatForProject({
      copy,
      requestedChatId: undefined,
      persistedChatId: undefined,
      worker: { getChatRecordsForResource: async () => [], createNavigationRepairChat },
      canCreateChat: () => false,
    });
    expect(result).toEqual({ type: 'focusedChatDeferred' });
    expect(createNavigationRepairChat).not.toHaveBeenCalled();
  });

  it('should create a missing empty chat without bumping parent project recency', async () => {
    const getChatRecordsForResource = vi.fn<ChatStorage['getChatRecordsForResource']>().mockResolvedValue([]);
    const createNavigationRepairChat = vi.fn<ChatStorage['createNavigationRepairChat']>().mockResolvedValue(
      makeChat({
        id: chatNameSchema.parse('chat_created'),
        resourceId: storedProjectIdSchema.parse(projectTest),
      }),
    );
    const onCreatedChat = vi.fn();
    const worker = {
      getChatRecordsForResource,
      createNavigationRepairChat,
    };

    const result = await ensureFocusedChatForProject({
      copy,
      requestedChatId: undefined,
      persistedChatId: undefined,
      worker,
      onCreatedChat,
    });

    expect(result).toEqual({ type: 'focusedChatEnsured', focusedChatId: 'chat_created' });
    /* The route's working copy is read, and the new chat's record names the project that copy holds. */
    expect(getChatRecordsForResource).toHaveBeenCalledWith(copy.workingCopyId);
    expect(createNavigationRepairChat).toHaveBeenCalledWith(copy.workingCopyId, copy.projectId);
    expect(onCreatedChat).toHaveBeenCalledOnce();
  });

  it('hands the chat it created empty to its caller, which tells the chat store (A12, I21)', async () => {
    const onCreatedChat = vi.fn<(chatId: string) => void>();
    await ensureFocusedChatForProject({
      copy,
      requestedChatId: undefined,
      persistedChatId: undefined,
      worker: {
        getChatRecordsForResource: async () => [],
        createNavigationRepairChat: async () => makeChat({ id: chatNameSchema.parse('chat_repaired') }),
      },
      onCreatedChat,
    });
    expect(onCreatedChat).toHaveBeenCalledWith('chat_repaired');
  });

  it('prefers a valid requested chat over the persisted selection', async () => {
    const requested = makeChat({ id: chatNameSchema.parse('chat_requested') });
    const persisted = makeChat({ id: chatNameSchema.parse('chat_persisted') });
    const getChatRecordsForResource = vi
      .fn<ChatStorage['getChatRecordsForResource']>()
      .mockResolvedValue([persisted, requested]);
    const createNavigationRepairChat = vi.fn<ChatStorage['createNavigationRepairChat']>();

    const result = await ensureFocusedChatForProject({
      copy,
      requestedChatId: testChatId('chat_requested'),
      persistedChatId: testChatId('chat_persisted'),
      worker: {
        getChatRecordsForResource,
        createNavigationRepairChat,
      },
    });

    expect(result).toEqual({ type: 'focusedChatEnsured', focusedChatId: 'chat_requested' });
    expect(createNavigationRepairChat).not.toHaveBeenCalled();
  });

  it.each(['chat_foreign', 'chat_deleted'])('falls back from invalid requested %s to persisted chat', async (id) => {
    const persisted = makeChat({ id: chatNameSchema.parse('chat_persisted') });

    const result = await ensureFocusedChatForProject({
      copy,
      requestedChatId: testChatId(id),
      persistedChatId: persisted.id,
      worker: {
        getChatRecordsForResource: vi.fn<ChatStorage['getChatRecordsForResource']>().mockResolvedValue([persisted]),
        createNavigationRepairChat: vi.fn<ChatStorage['createNavigationRepairChat']>(),
      },
    });

    expect(result.focusedChatId).toBe('chat_persisted');
  });

  it('uses deterministic recency ordering when neither requested nor persisted chat is valid', async () => {
    const chats = [
      makeChat({ id: chatNameSchema.parse('chat_z'), createdAt: 2000, updatedAt: 9000, recencyAt: 3000 }),
      makeChat({ id: chatNameSchema.parse('chat_b'), createdAt: 2500, updatedAt: 3000, recencyAt: 3000 }),
      makeChat({ id: chatNameSchema.parse('chat_a'), createdAt: 2500, updatedAt: 3000, recencyAt: 3000 }),
      makeChat({ id: chatNameSchema.parse('chat_newer_activity'), createdAt: 1000, updatedAt: 1000, recencyAt: 4000 }),
    ];

    const newestActivity = await ensureFocusedChatForProject({
      copy,
      requestedChatId: testChatId('chat_missing'),
      persistedChatId: testChatId('chat_stale'),
      worker: {
        getChatRecordsForResource: vi.fn<ChatStorage['getChatRecordsForResource']>().mockResolvedValue(chats),
        createNavigationRepairChat: vi.fn<ChatStorage['createNavigationRepairChat']>(),
      },
    });
    const deterministicTie = await ensureFocusedChatForProject({
      copy,
      requestedChatId: undefined,
      persistedChatId: undefined,
      worker: {
        getChatRecordsForResource: vi
          .fn<ChatStorage['getChatRecordsForResource']>()
          .mockResolvedValue(chats.slice(0, 3)),
        createNavigationRepairChat: vi.fn<ChatStorage['createNavigationRepairChat']>(),
      },
    });

    expect(newestActivity.focusedChatId).toBe('chat_newer_activity');
    expect(deterministicTie.focusedChatId).toBe('chat_a');
  });

  /* Branded ids ID2 (OQ-B5): a chat an older build stored under an id the chat id kind refuses is listed, never
   * focused. A refused URL or persisted selection never reaches here: each reads as no selection where it is parsed. */
  describe('a chat stored under a refused id', () => {
    const legacy = (id: string, recencyAt: number): ChatRecord => ({
      id: chatNameSchema.parse(id),
      resourceId: storedProjectIdSchema.parse(projectTest),
      name: id,
      createdAt: recencyAt,
      updatedAt: recencyAt,
      recencyAt,
    });

    it('passes over a more recent chat stored under a refused id', async () => {
      const createNavigationRepairChat = vi.fn<ChatStorage['createNavigationRepairChat']>();
      const result = await ensureFocusedChatForProject({
        copy,
        requestedChatId: undefined,
        persistedChatId: undefined,
        worker: {
          getChatRecordsForResource: async () => [
            legacy('chat+legacy', 9000),
            makeChat({ id: chatNameSchema.parse('chat_older'), recencyAt: 1000 }),
          ],
          createNavigationRepairChat,
        },
      });
      expect(result).toEqual({ type: 'focusedChatEnsured', focusedChatId: 'chat_older' });
      expect(createNavigationRepairChat).not.toHaveBeenCalled();
    });

    it('makes a new chat when every listed chat is stored under a refused id, and keeps them listed', async () => {
      const createNavigationRepairChat = vi
        .fn<ChatStorage['createNavigationRepairChat']>()
        .mockResolvedValue(makeChat({ id: chatNameSchema.parse('chat_repaired') }));
      const result = await ensureFocusedChatForProject({
        copy,
        requestedChatId: undefined,
        persistedChatId: undefined,
        worker: {
          getChatRecordsForResource: async () => [legacy('chat+legacy', 9000), legacy('chat legacy', 8000)],
          createNavigationRepairChat,
        },
      });
      expect(result).toEqual({ type: 'focusedChatEnsured', focusedChatId: 'chat_repaired' });
      expect(createNavigationRepairChat).toHaveBeenCalledExactlyOnceWith(copy.workingCopyId, copy.projectId);
    });

    it('defers when every listed chat is refused and no chat may be made yet', async () => {
      const createNavigationRepairChat = vi.fn<ChatStorage['createNavigationRepairChat']>();
      const result = await ensureFocusedChatForProject({
        copy,
        requestedChatId: undefined,
        persistedChatId: undefined,
        worker: { getChatRecordsForResource: async () => [legacy('chat+legacy', 9000)], createNavigationRepairChat },
        canCreateChat: () => false,
      });
      expect(result).toEqual({ type: 'focusedChatDeferred' });
      expect(createNavigationRepairChat).not.toHaveBeenCalled();
    });
  });
});

/* Focusing a chat the client already holds must skip the ensure round trip —
 * that round trip is what flashed the chat pane skeleton on every switch. */
describe('isKnownChatId', () => {
  const knownChat = makeChat({ id: chatNameSchema.parse('chat_listed') });

  const clientWithChats = (chats: Chat[]): QueryClient => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['chats', projectTest, { includeDeleted: false }], chats);
    return queryClient;
  };

  it('should recognise a chat present in a current visible list for the project', () => {
    const queryClient = clientWithChats([knownChat]);

    expect(
      isKnownChatId({
        chatId: testChatId('chat_listed'),
        createdChatId: undefined,
        projectId: projectTest,
        queryClient,
      }),
    ).toBe(true);
  });

  it('recognises metadata lists while refusing deleted-only and invalidated lists', async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['chats', projectTest, 'records', { includeDeleted: false }], [knownChat]);
    expect(isKnownChatId({ chatId: knownChat.id, createdChatId: undefined, projectId: projectTest, queryClient })).toBe(
      true,
    );

    await queryClient.invalidateQueries({ queryKey: ['chats', projectTest] });
    expect(isKnownChatId({ chatId: knownChat.id, createdChatId: undefined, projectId: projectTest, queryClient })).toBe(
      false,
    );

    queryClient.setQueryData(['chats', projectTest, 'records', { includeDeleted: true }], [knownChat]);
    expect(isKnownChatId({ chatId: knownChat.id, createdChatId: undefined, projectId: projectTest, queryClient })).toBe(
      false,
    );
  });

  it('should recognise the chat this render just created', () => {
    const queryClient = clientWithChats([]);

    expect(
      isKnownChatId({
        chatId: testChatId('chat_created'),
        createdChatId: testChatId('chat_created'),
        projectId: projectTest,
        queryClient,
      }),
    ).toBe(true);
  });

  it('should reject an unlisted chat and a chat cached under another project', () => {
    const queryClient = clientWithChats([knownChat]);

    expect(
      isKnownChatId({
        chatId: testChatId('chat_unknown'),
        createdChatId: undefined,
        projectId: projectTest,
        queryClient,
      }),
    ).toBe(false);
    expect(
      isKnownChatId({
        chatId: testChatId('chat_listed'),
        createdChatId: undefined,
        projectId: projectOther,
        queryClient,
      }),
    ).toBe(false);
  });
});
