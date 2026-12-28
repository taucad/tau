import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Chat } from '@taucad/chat';
import { projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId } from '@taucad/project-core/project-id';
import { mintWorkingCopyFixture } from '@taucad/files-ui/testing/working-copy.fixture';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';

const generate = vi.fn();
const client = { generate };

vi.mock('#chat-clients/use-project-name-client.js', () => ({ useProjectNameClient: () => client }));

// Naming is project-scoped: the hook reads `projectId` off the project
// context and forwards it to the name client.
/* The route's key, and the cloud project its copy holds. */
const routeProjectId = projectIdSchema.parse('proj_route0000000000000000');
const route = vi.hoisted((): { projectId: string; cloudProjectId: ProjectId | undefined } => ({
  projectId: 'proj_route0000000000000000',
  cloudProjectId: undefined,
}));
vi.mock('#hooks/use-project.js', () => ({ useProject: () => route }));

const { useActiveChatNaming } = await import('#routes/w.$workspace.$project/use-active-chat-naming.js');

const makeChat = (overrides: Partial<Chat> = {}): Chat => ({
  id: chatNameSchema.parse('chat_new'),
  resourceId: routeProjectId,
  name: 'New chat',
  messages: [
    {
      id: 'msg_user',
      role: 'user',
      parts: [{ type: 'text', text: 'design a bracket' }],
    },
  ],
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

describe('useActiveChatNaming', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    route.projectId = routeProjectId;
    route.cloudProjectId = routeProjectId;
  });

  it('applies a generated name from the first user message exactly once per active chat', async () => {
    const applyGeneratedChatName = vi.fn().mockResolvedValue(undefined);
    generate.mockResolvedValue('  Bracket design  ');
    const { rerender } = renderHook(
      ({ activeChat }) =>
        useActiveChatNaming({
          activeChat,
          firstMessage: activeChat.messages[0],
          isProjectLoading: false,
          isChatsLoading: false,
          applyGeneratedChatName,
        }),
      { initialProps: { activeChat: makeChat() } },
    );

    await waitFor(() => {
      expect(generate).toHaveBeenCalledWith({ projectId: routeProjectId, text: 'design a bracket' });
      expect(applyGeneratedChatName).toHaveBeenCalledWith('chat_new', 'Bracket design');
    });
    rerender({ activeChat: makeChat({ updatedAt: 2 }) });
    expect(generate).toHaveBeenCalledOnce();
  });

  /*
   * Project identity W3 (I12): the cloud is told the project the route's copy holds, so the name's spend lands on the
   * project the chat's runs bill, even when the record names another; never the route's working-copy key.
   */
  it("names the route copy's project to the name API, whatever project the record names", async () => {
    const applyGeneratedChatName = vi.fn().mockResolvedValue(undefined);
    generate.mockResolvedValue('Bracket design');
    renderHook(() =>
      useActiveChatNaming({
        activeChat: makeChat({ resourceId: storedProjectIdSchema.parse('proj_record00000000000000') }),
        firstMessage: makeChat().messages[0],
        isProjectLoading: false,
        isChatsLoading: false,
        applyGeneratedChatName,
      }),
    );

    await waitFor(() => {
      expect(generate).toHaveBeenCalledWith({ projectId: routeProjectId, text: 'design a bracket' });
    });
  });

  /* Route-key cloud identity S9: the open copy's route key named the project, and the API answered 404. */
  it("names a working copy's cloud project to the name API, never its route key", async () => {
    const copy = mintWorkingCopyFixture();
    route.projectId = copy.routeKey;
    route.cloudProjectId = copy.projectId;
    onTestFinished(() => {
      route.projectId = routeProjectId;
      copy.forget();
    });
    generate.mockResolvedValue('Bracket design');
    renderHook(() =>
      useActiveChatNaming({
        activeChat: makeChat({ resourceId: storedProjectIdSchema.parse(copy.routeKey) }),
        firstMessage: makeChat().messages[0],
        isProjectLoading: false,
        isChatsLoading: false,
        applyGeneratedChatName: vi.fn().mockResolvedValue(undefined),
      }),
    );

    await waitFor(() => {
      expect(generate).toHaveBeenCalledExactlyOnceWith({ projectId: copy.projectId, text: 'design a bracket' });
    });
  });

  it('asks no name while the cloud project is not known', async () => {
    const applyGeneratedChatName = vi.fn().mockResolvedValue(undefined);
    route.cloudProjectId = undefined;
    renderHook(() =>
      useActiveChatNaming({
        activeChat: makeChat(),
        firstMessage: makeChat().messages[0],
        isProjectLoading: false,
        isChatsLoading: false,
        applyGeneratedChatName,
      }),
    );
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });

    expect(generate).not.toHaveBeenCalled();
  });

  /* Chat performance WP-05 (server audit S-09): naming must not contend with the chat's first model step. */
  it('waits for the first model step to answer before it names the chat', async () => {
    const applyGeneratedChatName = vi.fn().mockResolvedValue(undefined);
    generate.mockResolvedValue('Bracket design');
    const activeChat = makeChat();
    const { rerender } = renderHook(
      ({ isAwaitingFirstStep }) =>
        useActiveChatNaming({
          activeChat,
          firstMessage: activeChat.messages[0],
          isProjectLoading: false,
          isChatsLoading: false,
          isAwaitingFirstStep,
          applyGeneratedChatName,
        }),
      { initialProps: { isAwaitingFirstStep: true } },
    );
    await Promise.resolve();
    expect(generate).not.toHaveBeenCalled();

    rerender({ isAwaitingFirstStep: false });

    await waitFor(() => {
      expect(applyGeneratedChatName).toHaveBeenCalledWith('chat_new', 'Bracket design');
    });
  });

  it('does nothing for an already named or message-less chat', async () => {
    const applyGeneratedChatName = vi.fn();
    const { rerender } = renderHook(
      ({ activeChat }) =>
        useActiveChatNaming({
          activeChat,
          firstMessage: activeChat.messages[0],
          isProjectLoading: false,
          isChatsLoading: false,
          applyGeneratedChatName,
        }),
      { initialProps: { activeChat: makeChat({ name: 'Custom' }) } },
    );
    rerender({ activeChat: makeChat({ id: chatNameSchema.parse('chat_empty'), messages: [] }) });

    await Promise.resolve();
    expect(generate).not.toHaveBeenCalled();
    expect(applyGeneratedChatName).not.toHaveBeenCalled();
  });

  it('contains generator failures without crashing the shell', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    generate.mockRejectedValue(new Error('timeout'));
    renderHook(() =>
      useActiveChatNaming({
        activeChat: makeChat(),
        firstMessage: makeChat().messages[0],
        isProjectLoading: false,
        isChatsLoading: false,
        applyGeneratedChatName: vi.fn(),
      }),
    );

    await waitFor(() => {
      expect(consoleError).toHaveBeenCalledOnce();
    });
    consoleError.mockRestore();
  });
});
