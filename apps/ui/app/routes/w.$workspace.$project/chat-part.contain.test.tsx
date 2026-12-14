// @vitest-environment jsdom
/*
 * T-CONTAIN (chat tool part isolation blueprint, WP1): one part that throws while rendering fails alone. The real
 * `ChatHistory`, `TurnGroup`, `ChatMessage`, `ChatPart` rings and the floating panel's own boundary
 * render here; the store, the list virtualizer, the composer's editor and the leaf cards are fakes.
 */
import { testChatId } from '#services/agent-ids.fixture.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { useImperativeHandle } from 'react';
import type { ReactNode } from 'react';
import { mock } from 'vitest-mock-extended';
import { FileManagerContext } from '@taucad/ui-core/contexts/file-manager-context';
import type { FileManagerContextValue } from '@taucad/ui-core/contexts/file-manager-context';
import type { MyUIMessage } from '@taucad/chat';
import { findLatestTaskList } from '@taucad/chat-ui/utils/task-list-source';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { buildTurnGroups } from '#routes/w.$workspace.$project/chat-turn-groups.js';
import type * as AssistantMessageActivity from '@taucad/chat-ui/utils/assistant-message-activity';

const chatId = testChatId('chat_contain');

const store = vi.hoisted(() => ({ messages: [] as MyUIMessage[] }));

const selectorState = (): Record<string, unknown> => {
  const { messages } = store;
  return {
    messages,
    messagesById: new Map(messages.map((message) => [message.id, message])),
    messageEdits: {},
    messageOrder: messages.map((message) => message.id),
    turnGroups: buildTurnGroups(messages),
    latestTaskList: findLatestTaskList(messages),
    status: 'ready',
    agentInvocations: '',
    transcript: messages.length === 0 ? 'empty' : 'loaded',
  };
};

vi.mock('#hooks/use-chat.js', () => ({
  useChatSelector: (selector: (state: Record<string, unknown>) => unknown) => selector(selectorState()),
  useChatActions: () => ({ editMessage: vi.fn(), startEditingMessage: vi.fn(), exitEditMode: vi.fn(), stop: vi.fn() }),
  useChatContext: () => ({ activeChatId: chatId }),
}));

const reportUiError = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('#lib/error-reporting.js', () => ({ reportUiError }));

vi.mock('#hooks/use-kernel.js', () => ({ useKernel: vi.fn() }));
vi.mock('react-router', () => ({
  useLocation: () => ({ state: undefined, search: '', key: 'default' }),
  useParams: () => ({ workspace: 'home', project: 'one' }),
}));
vi.mock('#hooks/use-search-parameter.js', () => ({ useSearchParameter: () => [false, vi.fn()] }));
vi.mock('#hooks/chat-session-store-provider.js', () => ({
  useOptionalChatSessionStore: () => ({ subscribeDraftReturned: () => () => undefined }),
}));
vi.mock('#chat-clients/use-cad-chat-client.js', () => ({
  useCadChatClient: () => ({
    submit: vi.fn(),
    edit: vi.fn(),
    regenerateTail: vi.fn(),
    stop: vi.fn(),
    agent: { profile: 'cad', execution: { kind: 'tau', model: 'openai-gpt-5.5' }, kernel: 'replicad', mode: 'agent' },
  }),
}));
vi.mock('#hooks/use-file-manager.js', () => ({ useFileManager: () => ({ treeService: undefined }) }));
vi.mock('#hooks/use-chat-records.js', () => ({ useChatRecords: () => ({ chats: [] }) }));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    routeKey: 'project_contain',
    geometryUnits: new Map(),
    appliedWorkbenchRevisions: new Map(),
    appliedEntryRevisions: new Map(),
  }),
}));
vi.mock('#hooks/use-skills-catalog.js', () => ({ useSkillsCatalog: () => [] }));
vi.mock('@taucad/ui/components/keyboard', () => ({
  useKeybinding: () => ({ formattedKeyCombination: 'Ctrl+C' }),
}));

/* A file read in the lane answers with a small task list, so no file services are needed. */
vi.mock('@taucad/files-ui/hooks/use-file-content', () => {
  const text = 'version: 1\nitems:\n  - id: a\n    title: Model the bracket\n    status: in_progress\n';
  return { useFileContent: () => ({ kind: 'text', content: new TextEncoder().encode(text) }) };
});

/* The composer's editor needs a browser; its stand-in is a plain textarea in the composer's place. */
vi.mock('#components/chat/chat-textarea.js', () => ({
  ChatTextarea: ({ ref }: { readonly ref?: React.Ref<{ focus: () => void; submit: () => Promise<void> }> }) => {
    useImperativeHandle(ref, () => ({ focus: vi.fn(), submit: async () => undefined }), []);
    return <textarea aria-label='Message' />;
  },
}));

/* Leaves with their own suites. */
vi.mock('#components/chat/chat-message-queue.js', () => ({ ChatMessageQueue: () => null }));
vi.mock('#components/chat/chat-question-queue.js', () => ({ ChatQuestionQueue: () => null }));
vi.mock('#components/chat/chat-credits-notice.js', () => ({ ChatCreditsNotice: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-residual.js', () => ({ ChatResidual: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-message-planning.js', () => ({
  ChatMessagePlanning: () => null,
  useChatActivity: () => ({ cue: undefined, placement: { at: 'none' }, startedAt: undefined }),
  ChatMessageFailedLiveLine: () => null,
}));
vi.mock('#routes/w.$workspace.$project/chat-revision-marker.js', () => ({ ChatRevisionMarker: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-turn-ending.js', () => ({ ChatTurnEnding: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-error.js', () => ({
  ChatError: () => null,
  ChatErrorAnnouncement: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('#routes/w.$workspace.$project/chat-title-bar.js', () => ({ ChatTitleBar: () => <span>Chat</span> }));
vi.mock('#routes/w.$workspace.$project/archived-chats.js', () => ({ ArchivedChats: () => null }));
vi.mock('@taucad/project-workspace/components/scroll-down-button', () => ({ ScrollDownButton: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-message-rating.js', () => ({ ChatMessageRating: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-message-data-usage.js', () => ({ ChatMessageDataUsage: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-message-text.js', () => ({
  ChatMessageText: ({ part }: { readonly part: { readonly text: string } }) => <p>{part.text}</p>,
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-read-file.js', () => ({
  ChatMessageToolReadFile: () => <div data-testid='tool-read-file' />,
}));

/* The test renderer: the task card drawn for the chat's latest `update_todos` part throws as a card reading a part
 * without its input does. */
vi.mock('#components/chat/chat-task-card.js', () => ({
  ChatTaskCard: (): React.JSX.Element => {
    throw new TypeError("Cannot read properties of undefined (reading 'items')");
  },
}));

/* Per-message work above the parts: grouping throws for a message that carries the marker text (ring 2). */
const groupingFailureMarker = 'grouping fails here';
vi.mock('@taucad/chat-ui/utils/assistant-message-activity', async (importOriginal) => {
  const original = await importOriginal<typeof AssistantMessageActivity>();
  return {
    ...original,
    groupAssistantParts: (...args: Parameters<typeof original.groupAssistantParts>) => {
      if (args[0].some((part) => part.type === 'text' && part.text === groupingFailureMarker)) {
        throw new RangeError('grouping failed');
      }
      return original.groupAssistantParts(...args);
    },
  };
});

/* Every item rendered, in order: the virtualizer measures a real viewport. */
vi.mock('react-virtuoso', () => ({
  Virtuoso: ({
    data,
    itemContent,
  }: {
    readonly data: readonly unknown[];
    readonly itemContent: (index: number, item: unknown) => ReactNode;
  }) => (
    <div>
      {data.map((item, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- the fake list renders a fixed array once.
        <div key={index}>{itemContent(index, item)}</div>
      ))}
    </div>
  ),
}));

const { ChatHistory } = await import('#routes/w.$workspace.$project/chat-history.js');

const fileManager = mock<FileManagerContextValue>();

const renderChat = (): ReturnType<typeof render> =>
  render(
    <FileManagerContext.Provider value={fileManager}>
      <TooltipProvider>
        <ChatHistory />
      </TooltipProvider>
    </FileManagerContext.Provider>,
  );

const transcript = (): MyUIMessage[] => [
  { id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'Make a bracket', state: 'done' }] },
  { id: 'assistant-1', role: 'assistant', parts: [{ type: 'text', text: 'An earlier answer', state: 'done' }] },
  { id: 'user-2', role: 'user', parts: [{ type: 'text', text: 'Thicken it', state: 'done' }] },
  {
    id: 'assistant-2',
    role: 'assistant',
    parts: [
      { type: 'text', text: 'Sibling text before the plan', state: 'done' },
      {
        type: 'tool-update_todos',
        toolCallId: 'call-todos-1',
        state: 'output-available',
        input: { chatId, items: [{ id: 'a', title: 'Model the bracket', status: 'in_progress' }] },
        // eslint-disable-next-line @typescript-eslint/naming-convention -- keys are the status wire values
        output: { path: `.tau/chats/${chatId}/todo.yaml`, counts: { pending: 0, in_progress: 1, done: 0 } },
      },
      { type: 'text', text: 'Sibling text after the plan', state: 'done' },
    ],
  },
];

let consoleError: MockInstance<typeof console.error>;
beforeEach(() => {
  // React logs every caught render error; the assertions are on what stays mounted.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  store.messages = transcript();
});
afterEach(() => {
  cleanup();
  consoleError.mockRestore();
  reportUiError.mockClear();
});

describe('ChatPart containment in the chat (T-CONTAIN)', () => {
  it('should keep the sibling parts, the other messages and the composer when one update_todos part throws', () => {
    renderChat();

    // The failing part is replaced in place by its compact failed step.
    expect(screen.getByRole('button', { name: 'Couldn’t show this step' })).toBeInTheDocument();
    // Its siblings in the same message and the other messages stay.
    expect(screen.getByText('Sibling text before the plan')).toBeInTheDocument();
    expect(screen.getByText('Sibling text after the plan')).toBeInTheDocument();
    expect(screen.getByText('An earlier answer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Thicken it' })).toBeInTheDocument();
    // The composer stays.
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument();
    // The panel's boundary was never reached.
    expect(screen.queryByText('Chat Unavailable')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try Again' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Couldn’t show this message' })).not.toBeInTheDocument();
  });

  it('should report the contained part once, under the part boundary', () => {
    renderChat();

    expect(reportUiError).toHaveBeenCalledOnce();
    expect(reportUiError).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'ToolPartRenderError',
        message: 'Tool part failed to render: update_todos/output-available',
      }),
      expect.objectContaining({
        fingerprint: ['chat.tool_part_failed', 'update_todos', 'TypeError'],
        tags: expect.objectContaining({ boundary: 'part', tool: 'update_todos', surface: 'transcript' }) as unknown,
        contexts: expect.objectContaining({
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Sentry context keys are snake_case wire names.
          tau_chat_part: { message_id: 'assistant-2', tool_call_id: 'call-todos-1', part_index: 1 },
        }) as unknown,
        dedupeKey: `chat.tool_part_failed:${chatId}:assistant-2:call-todos-1:output-available`,
      }),
    );
  });

  it('should contain a message whose own grouping throws to that message, keeping the other messages and the composer', () => {
    store.messages = [
      ...transcript().slice(0, 2),
      { id: 'user-3', role: 'user', parts: [{ type: 'text', text: 'Fillet it', state: 'done' }] },
      { id: 'assistant-3', role: 'assistant', parts: [{ type: 'text', text: groupingFailureMarker, state: 'done' }] },
    ];

    renderChat();

    expect(screen.getByRole('button', { name: 'Couldn’t show this message' })).toBeInTheDocument();
    expect(screen.getByText('An earlier answer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fillet it' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument();
    expect(screen.queryByText('Chat Unavailable')).not.toBeInTheDocument();
    expect(reportUiError).toHaveBeenCalledOnce();
    expect(reportUiError).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'ToolPartRenderError', message: 'Tool part failed to render: message/unknown' }),
      expect.objectContaining({
        fingerprint: ['chat.tool_part_failed', 'message', 'RangeError'],
        tags: expect.objectContaining({
          boundary: 'message',
          tool: 'message',
          /* eslint-disable @typescript-eslint/naming-convention -- Sentry tag keys are snake_case wire names. */
          tool_kind: 'message',
          part_state: 'unknown',
          /* eslint-enable @typescript-eslint/naming-convention -- end of Sentry tag keys. */
        }) as unknown,
        dedupeKey: `chat.tool_part_failed:${chatId}:assistant-3:#:unknown`,
      }),
    );
  });
});
