// @vitest-environment jsdom
import { testChatId } from '#services/agent-ids.fixture.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { MyUIMessage, SkillMetadata, ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessage } from '#routes/w.$workspace.$project/chat-message.js';
import { AtReferenceProvider } from '@taucad/chat-ui/components/at-reference-context';
import { findLatestTaskList } from '@taucad/chat-ui/utils/task-list-source';
import { selectLiveLine } from '@taucad/chat-ui/utils/chat-live-line';

const { mockMessagesById, mockMessageOrder, mockStatus, mockSkillsCatalog, mockStartEditingMessage, textRenderCounts } =
  vi.hoisted(() => ({
    mockMessagesById: new Map<string, MyUIMessage>(),
    mockMessageOrder: [] as string[],
    mockStatus: { value: 'ready' as 'ready' | 'streaming' | 'submitted' | 'error' },
    mockSkillsCatalog: [] as SkillMetadata[],
    mockStartEditingMessage: vi.fn(),
    textRenderCounts: new Map<string, number>(),
  }));

const getMockChatSelectorState = (): {
  messages: MyUIMessage[];
  messagesById: Map<string, MyUIMessage>;
  messageEdits: Record<string, MyUIMessage>;
  messageOrder: string[];
  latestTaskList: ReturnType<typeof findLatestTaskList>;
  status: 'ready' | 'streaming' | 'submitted' | 'error';
} => {
  const messages = mockMessageOrder.map((id) => {
    const message = mockMessagesById.get(id);
    if (!message) {
      throw new Error(`mockMessagesById missing id ${id}`);
    }

    return message;
  });
  return {
    messages,
    messagesById: mockMessagesById,
    messageEdits: {},
    messageOrder: mockMessageOrder,
    latestTaskList: findLatestTaskList(messages),
    status: mockStatus.value,
  };
};

vi.mock('#hooks/use-chat.js', () => ({
  useChatSelector<T>(selector: (state: ReturnType<typeof getMockChatSelectorState>) => T): T {
    return selector(getMockChatSelectorState());
  },
  useChatActions() {
    return {
      editMessage: vi.fn(),
      startEditingMessage: mockStartEditingMessage,
      exitEditMode: vi.fn(),
      stop: vi.fn(),
    };
  },
}));

vi.mock('#chat-clients/use-cad-chat-client.js', () => ({
  useCadChatClient: () => ({
    submit: vi.fn(),
    edit: vi.fn(),
    regenerateTail: vi.fn(),
    stop: vi.fn(),
    messages: [],
    status: 'ready',
    error: undefined,
    agent: {
      profile: 'cad',
      execution: { kind: 'tau', model: 'openai-gpt-5.5' },
      kernel: 'replicad',
      mode: 'agent',
      toolChoice: 'auto',
      testingEnabled: true,
    },
  }),
}));

vi.mock('#hooks/use-skills-catalog.js', () => ({
  useSkillsCatalog: () => mockSkillsCatalog,
}));

vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useWorkbenchLayoutController: () => ({
    snapshot: () => undefined,
    subscribe: () => () => undefined,
    restorePreviousArrangement: async () => false,
  }),
}));

vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ appliedWorkbenchRevisions: new Map(), appliedEntryRevisions: new Map() }),
}));

vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', () => ({
  useWorkbenchLayoutController: () => ({
    snapshot: () => undefined,
    subscribe: () => () => undefined,
    restorePreviousArrangement: async () => false,
  }),
}));

vi.mock('#routes/w.$workspace.$project/chat-message-reasoning.js', () => ({
  ChatMessageReasoning({ parts }: { readonly parts: ReadonlyArray<{ readonly text: string }> }) {
    return <div data-testid='chat-message-reasoning'>{parts.map((part) => part.text).join('|')}</div>;
  },
}));

vi.mock('#routes/w.$workspace.$project/chat-message-rating.js', () => ({
  ChatMessageRating() {
    return <div data-testid='chat-message-rating' />;
  },
}));

vi.mock('#routes/w.$workspace.$project/chat-message-data-usage.js', () => ({
  ChatMessageDataUsage() {
    return <div data-testid='chat-message-data-usage' />;
  },
}));

vi.mock('#routes/w.$workspace.$project/chat-message-tool-use-skill.js', () => ({
  ChatMessageToolUseSkill({
    part,
  }: {
    readonly part: { output?: { skillName: string; skillPath?: string; resourceUri?: string } };
  }) {
    return (
      <div data-testid='chat-message-tool-use-skill'>
        {part.output?.skillName} {part.output?.skillPath ?? part.output?.resourceUri}
      </div>
    );
  },
}));

vi.mock('#routes/w.$workspace.$project/chat-message-context-compaction.js', () => ({
  ChatMessageContextCompaction() {
    return <div data-testid='chat-message-context-compaction' />;
  },
}));

vi.mock('#routes/w.$workspace.$project/chat-message-text.js', () => ({
  ChatMessageText({ part }: { readonly part: { text: string } }) {
    textRenderCounts.set(part.text, (textRenderCounts.get(part.text) ?? 0) + 1);
    return <div data-testid='chat-message-text'>{part.text}</div>;
  },
}));

vi.mock('#routes/w.$workspace.$project/chat-message-file.js', async () => {
  const { createPortal } = await import('react-dom');
  return {
    // The real strip opens its images in a viewer portalled to the document body: outside the bubble in the page,
    // inside it in React's tree, which is the path a press on the viewer's backdrop or picture bubbles along.
    ChatMessageFileAttachments() {
      return (
        <div data-testid='chat-message-file-attachments'>
          {createPortal(
            <div data-testid='portalled-image-viewer'>
              <div data-testid='portalled-image-viewer-backdrop' />
              <img data-testid='portalled-image-viewer-picture' alt='Uploaded' />
            </div>,
            document.body,
          )}
        </div>
      );
    },
  };
});

vi.mock('#routes/w.$workspace.$project/chat-message-tool-web-search.js', () => ({
  ChatMessageToolWebSearch: () => <div data-testid='tool-web-search' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-web-browser.js', () => ({
  ChatMessageToolWebBrowser: () => <div data-testid='tool-web-browser' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-edit-file.js', () => ({
  ChatMessageToolFileEdit: () => <div data-testid='tool-edit-file' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-test-model.js', () => ({
  ChatMessageToolTestModel: ({ part }: { readonly part: { readonly state: string } }) => (
    <div data-testid='tool-test-model' data-state={part.state} />
  ),
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-read-file.js', () => ({
  ChatMessageToolReadFile: () => <div data-testid='tool-read-file' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-list-directory.js', () => ({
  ChatMessageToolListDirectory: () => <div data-testid='tool-list-directory' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-create-file.js', () => ({
  ChatMessageToolCreateFile: () => <div data-testid='tool-create-file' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-delete-file.js', () => ({
  ChatMessageToolDeleteFile: () => <div data-testid='tool-delete-file' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-grep.js', () => ({
  ChatMessageToolGrep: () => <div data-testid='tool-grep' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-glob-search.js', () => ({
  ChatMessageToolGlobSearch: () => <div data-testid='tool-glob-search' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-get-kernel-result.js', () => ({
  ChatMessageToolGetKernelResult: ({ part }: { readonly part: { readonly state: string } }) => (
    <div data-testid='tool-get-kernel-result' data-state={part.state} />
  ),
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-screenshot.js', () => ({
  ChatMessageToolScreenshot: () => <div data-testid='tool-screenshot' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-unknown.js', () => ({
  ChatMessagePartUnknown: () => <div data-testid='tool-unknown' />,
}));
vi.mock('#routes/w.$workspace.$project/chat-message-tool-request-job.js', () => ({
  ChatMessageToolRequestJob: ({ part }: { readonly part: { readonly state: string } }) => (
    <div data-testid='tool-request-job' data-state={part.state} />
  ),
}));

vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => ({ readRawBytes: async () => new Uint8Array([1]) }),
}));

vi.mock('@taucad/files-ui/components/files/viewer-link', () => ({
  ViewerLink: ({ children, path }: { readonly children: React.ReactNode; readonly path: string }) => (
    <a href={`#viewer:${path}`}>{children}</a>
  ),
}));

vi.mock('#components/chat/chat-textarea.js', () => ({
  ChatTextarea: () => <div data-testid='chat-textarea' />,
}));

vi.mock('@taucad/chat-surfaces/components/chat/at-reference-chip', () => ({
  AtReferenceChip: () => <span data-testid='at-reference-chip' />,
}));

vi.mock('@taucad/chat-ui/components/context-chip', () => ({
  ContextChip: () => <span data-testid='context-chip' />,
}));

vi.mock('@taucad/chat-ui/components/chat-activity-group', async (importOriginal) => ({
  // The real tool card reads the row context; only the group's own chrome is replaced.
  ...(await importOriginal<Record<string, unknown>>()),
  ChatActivityGroup: ({
    children,
    summary,
    failures,
    label,
    leading,
    meta,
    isSettled,
  }: {
    readonly children: React.ReactNode;
    readonly summary: string;
    readonly failures?: number;
    readonly label?: React.ReactNode;
    readonly leading?: React.ReactNode;
    readonly meta?: React.ReactNode;
    readonly isSettled?: boolean;
  }) => (
    <div
      data-testid='chat-activity-group'
      data-summary={summary}
      data-failures={failures}
      data-live={String(leading !== undefined)}
      data-settled={String(isSettled ?? false)}
    >
      <div data-testid='chat-activity-group-line'>
        {leading}
        {label}
        {meta}
      </div>
      {children}
    </div>
  ),
  ChatActivityRow: ({ children }: { readonly children: React.ReactNode }) => (
    <div data-testid='chat-activity-row'>{children}</div>
  ),
}));

/* The live line reads the active chat's run state; here its slots are markers, so a test sees where the one live line
 * lands. Its placement is the real `selectLiveLine` over this file's chat state, with no run state. */
vi.mock('#routes/w.$workspace.$project/chat-message-planning.js', () => ({
  useChatActivity() {
    const state = getMockChatSelectorState();
    const lastId = state.messageOrder.at(-1);
    const answer = lastId === undefined ? undefined : state.messagesById.get(lastId);
    const promotedPart = state.latestTaskList?.part;
    return {
      ...selectLiveLine({
        runState: undefined,
        chatStatus: state.status,
        parts: answer?.role === 'assistant' ? answer.parts : undefined,
        ...(answer?.role === 'assistant' ? { answer } : {}),
        ...(promotedPart === undefined ? {} : { promotedPart }),
      }),
      startedAt: undefined,
    };
  },
  LiveActivityLeading: () => <span data-testid='live-leading' />,
  LiveActivityLabel: () => <span data-testid='live-label' />,
  LiveActivityMeta: () => <span data-testid='live-meta' />,
  LiveActivityAnnouncement: () => <span data-testid='live-announcement' />,
}));

vi.mock('@taucad/ui/components/tooltip', () => ({
  Tooltip: ({ children }: { readonly children: React.ReactNode }) => <div data-testid='tooltip'>{children}</div>,
  TooltipTrigger: ({ children }: { readonly children: React.ReactNode }) => (
    <div data-testid='tooltip-trigger'>{children}</div>
  ),
  TooltipContent: ({ children }: { readonly children: React.ReactNode }) => (
    <span data-testid='tooltip-content'>{children}</span>
  ),
}));

vi.mock('@taucad/ui/components/copy-button', () => ({
  CopyButton: () => <div data-testid='copy-button' />,
}));

vi.mock('@taucad/ui/components/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { readonly children: React.ReactNode }) => (
    <div data-testid='dropdown-menu'>{children}</div>
  ),
  DropdownMenuTrigger: ({ children }: { readonly children: React.ReactNode }) => (
    <div data-testid='dropdown-menu-trigger'>{children}</div>
  ),
  DropdownMenuContent: ({ children }: { readonly children: React.ReactNode }) => (
    <div data-testid='dropdown-menu-content'>{children}</div>
  ),
  DropdownMenuItem: ({ children }: { readonly children: React.ReactNode }) => (
    <div data-testid='dropdown-menu-item'>{children}</div>
  ),
  DropdownMenuSeparator: () => <hr data-testid='dropdown-menu-separator' />,
  DropdownMenuLabel: ({ children }: { readonly children: React.ReactNode }) => (
    <div data-testid='dropdown-menu-label'>{children}</div>
  ),
}));

const setMessages = (messages: MyUIMessage[], status: 'ready' | 'streaming' = 'ready'): void => {
  mockMessagesById.clear();
  mockMessageOrder.length = 0;
  for (const message of messages) {
    mockMessagesById.set(message.id, message);
    mockMessageOrder.push(message.id);
  }
  mockStatus.value = status;
};

const userMessage = (id: string, text: string): MyUIMessage => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text, state: 'done' }],
});

const assistantMessage = (id: string, text: string): MyUIMessage => ({
  id,
  role: 'assistant',
  parts: [{ type: 'text', text, state: 'done' }],
});

const getColumnWrapper = (): HTMLDivElement => {
  const article = screen.getByRole('article');
  const wrapper = article.firstElementChild;
  if (!(wrapper instanceof HTMLDivElement)) {
    throw new Error('column wrapper not found');
  }
  return wrapper;
};

afterEach(() => {
  cleanup();
  mockMessagesById.clear();
  mockMessageOrder.length = 0;
  mockStatus.value = 'ready';
  mockSkillsCatalog.length = 0;
  textRenderCounts.clear();
});

describe('ChatMessage completed activity rendering', () => {
  it('renders a completed paragraph once while the active tail receives five updates', () => {
    const completed: MyUIMessage['parts'][number] = { type: 'text', text: 'Completed paragraph', state: 'done' };
    setMessages(
      [{ id: 'stream', role: 'assistant', parts: [completed, { type: 'text', text: 'Live 0', state: 'streaming' }] }],
      'streaming',
    );
    const view = render(<ChatMessage messageId='stream' footer={<span>0</span>} />);
    for (let index = 1; index <= 5; index++) {
      setMessages(
        [
          {
            id: 'stream',
            role: 'assistant',
            parts: [completed, { type: 'text', text: `Live ${String(index)}`, state: 'streaming' }],
          },
        ],
        'streaming',
      );
      view.rerender(<ChatMessage messageId='stream' footer={<span>{index}</span>} />);
    }
    expect(screen.getByText('Live 5')).toBeDefined();
    expect(textRenderCounts.get('Completed paragraph')).toBe(1);
    expect([...textRenderCounts].filter(([text]) => text.startsWith('Live')).map(([, count]) => count)).toEqual([
      1, 1, 1, 1, 1, 1,
    ]);
  });
});

describe('ChatMessage column wrapper layout', () => {
  it('should not create a nested scroll area on the message column wrapper for user messages', () => {
    setMessages([userMessage('msg-1', 'go')]);

    render(<ChatMessage messageId='msg-1' />);

    const wrapper = getColumnWrapper();
    expect(wrapper.className).not.toContain('overflow-y-auto');
    expect(wrapper.className).not.toContain('overflow-y-scroll');
    expect(wrapper.className).toContain('flex');
    expect(wrapper.className).toContain('flex-col');
    // The request's row stands 4px under its bubble, set by the column's gap, not a margin.
    expect(wrapper.className).toContain('gap-1');
    expect(wrapper.className).toContain('w-full');
    expect(wrapper.className).toContain('mx-2');
  });

  it('should not create a nested scroll area on the message column wrapper for assistant messages', () => {
    setMessages([assistantMessage('msg-1', 'Hello there')]);

    render(<ChatMessage messageId='msg-1' />);

    const wrapper = getColumnWrapper();
    expect(wrapper.className).not.toContain('overflow-y-auto');
    expect(wrapper.className).not.toContain('overflow-y-scroll');
    expect(wrapper.className).toContain('flex');
    expect(wrapper.className).toContain('flex-col');
    // The answer's row stands on its surface's own padding: no gap, and no margin to cancel one.
    expect(wrapper.className).not.toMatch(/space-y-|gap-/u);
    expect(wrapper.className).toContain('w-full');
    expect(wrapper.className).toContain('mx-4');
  });

  it('draws nothing for an answer with nothing to show, so it takes no gap in its turn', () => {
    setMessages([
      { id: 'msg-1', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'text', text: ' ', state: 'done' }] },
    ] as MyUIMessage[]);

    const { container } = render(<ChatMessage messageId='msg-1' />);

    expect(container.querySelector('article')).toBeNull();
  });

  it('attaches the revision footer to the user bubble without a message activity row', () => {
    setMessages([userMessage('msg-1', 'go')]);
    render(<ChatMessage messageId='msg-1' footer={<div data-testid='revision-footer'>marker</div>} />);
    const footer = screen.getByTestId('revision-footer');
    const bubble = screen.getByRole('button', { name: 'go' });
    expect(footer.parentElement).toBe(bubble.parentElement);
    expect(screen.queryByRole('status', { name: 'Current activity' })).toBeNull();
  });

  it('should cap collapsed long user bubbles at max-h-60.5 for parity with focused ChatTextarea, without nested Virtuoso scroll', () => {
    const longText = Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n');
    setMessages([userMessage('msg-1', longText)]);

    render(<ChatMessage messageId='msg-1' />);

    const wrapper = getColumnWrapper();
    const innerBubble = wrapper.firstElementChild?.firstElementChild;
    if (!(innerBubble instanceof HTMLDivElement)) {
      throw new Error('inner bubble not found');
    }

    expect(innerBubble.className).toContain('max-h-60.5');
    expect(innerBubble.className).toContain('overflow-hidden');
    expect(innerBubble.querySelector('[data-testid="virtuoso-scroller"]')).toBeNull();

    expect(wrapper.className).not.toContain('overflow-y-auto');
    expect(wrapper.className).not.toContain('overflow-y-scroll');

    const rowsWrap = innerBubble.firstElementChild;
    expect(rowsWrap).not.toBeNull();
    expect(rowsWrap!.querySelectorAll('p').length).toBeGreaterThan(0);
  });

  it('does not clip a long request whose comments follow its words', () => {
    const longText = Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n');
    const commented: MyUIMessage = {
      ...userMessage('msg-1', longText),
      metadata: {
        annotations: {
          version: 1,
          comments: [{ number: 1, text: 'Taller', model: { point: [0, 0, 0] } }],
          images: [],
        },
      },
    };
    setMessages([commented]);

    render(<ChatMessage messageId='msg-1' />);

    const bubble = getColumnWrapper().firstElementChild?.firstElementChild;
    if (!(bubble instanceof HTMLElement)) {
      throw new Error('User bubble missing');
    }
    expect(bubble.className).not.toContain('max-h-60.5');
    expect(bubble.className).not.toContain('overflow-hidden');
    expect(bubble.querySelectorAll('p')).toHaveLength(12);
  });

  it('should preserve authored line breaks and literal text when opening a user message', () => {
    const text = `**Keep these words literal** ${'with natural wrapping '.repeat(30)}\n\nLast line`;
    setMessages([userMessage('msg-1', text)]);
    render(<ChatMessage messageId='msg-1' />);

    const bubble = getColumnWrapper().firstElementChild?.firstElementChild;
    if (!(bubble instanceof HTMLElement)) {
      throw new Error('User bubble missing');
    }
    expect([...bubble.querySelectorAll('p')].map((paragraph) => paragraph.textContent).join('\n')).toBe(text);
    fireEvent.click(bubble);
    expect(mockStartEditingMessage).toHaveBeenCalledWith('msg-1');
  });

  it.each([
    ['backdrop', 'portalled-image-viewer-backdrop'],
    ['picture', 'portalled-image-viewer-picture'],
  ])("keeps a request as it is when a press lands on its image viewer's %s, outside the bubble", (_label, testId) => {
    mockStartEditingMessage.mockClear();
    setMessages([
      {
        id: 'msg-user-file',
        role: 'user',
        parts: [
          { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,iVBORw0K' },
          { type: 'text', text: 'Render this' },
        ],
      },
    ]);
    render(<ChatMessage messageId='msg-user-file' />);

    fireEvent.click(screen.getByTestId(testId));

    expect(mockStartEditingMessage).not.toHaveBeenCalled();
    expect(screen.queryByTestId('chat-textarea')).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-message-file-attachments')).toBeInTheDocument();
  });

  it.each([
    ['one long line', 'x'.repeat(100_000)],
    ['many lines', 'x\n'.repeat(50_000)],
  ])('bounds the collapsed preview for %s while retaining the full edit text', (_label, fullText) => {
    setMessages([userMessage('msg-1', fullText)]);
    render(<ChatMessage messageId='msg-1' />);

    const bubble = getColumnWrapper().firstElementChild?.firstElementChild;
    if (!(bubble instanceof HTMLElement)) {
      throw new Error('User bubble missing');
    }
    expect(bubble.querySelectorAll('p').length).toBeLessThanOrEqual(9);
    expect(bubble.textContent.length).toBeLessThan(2100);
    fireEvent.click(bubble);
    expect(mockStartEditingMessage).toHaveBeenCalledWith('msg-1');
    expect(screen.getByTestId('chat-textarea')).toBeInTheDocument();
    expect(mockMessagesById.get('msg-1')?.parts[0]).toMatchObject({ text: fullText });
  });
});

describe('ChatMessage use_skill tool rendering', () => {
  it('should render tool-use_skill inside the activity summary', () => {
    const message: MyUIMessage = {
      id: 'msg-1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-use_skill',
          toolCallId: 'tc-use-skill',
          state: 'output-available',
          input: { skillName: 'woodworking' },
          output: {
            skillName: 'woodworking',
            resourceUri: 'file:.agents/skills/woodworking/SKILL.md',
            skillPath: '.agents/skills/woodworking/SKILL.md',
            baseDirectory: '.agents/skills/woodworking',
            source: 'user',
            frontmatter: {},
            content: '# Woodworking',
            supportingFiles: [],
          },
        },
      ],
    };
    setMessages([message]);

    render(<ChatMessage messageId='msg-1' />);

    expect(screen.getByTestId('chat-message-tool-use-skill')).toHaveTextContent('woodworking');
    expect(screen.queryByTestId('tool-unknown')).toBeNull();
  });
});

describe('ChatMessage activity composition', () => {
  it('nests reasoning runs inside the activity group, one thought per run', () => {
    const message: MyUIMessage = {
      id: 'msg-reasoning-chain',
      role: 'assistant',
      parts: [
        { type: 'reasoning', text: 'Inspecting the model', state: 'done' },
        { type: 'reasoning', text: 'Confirming dimensions', state: 'done' },
        {
          type: 'tool-read_file',
          toolCallId: 'read-1',
          state: 'input-available',
          input: { targetFile: 'main.scad' },
        },
        { type: 'reasoning', text: 'Preparing the answer', state: 'done' },
      ],
    };
    setMessages([message], 'streaming');

    render(<ChatMessage messageId={message.id} />);

    const group = screen.getByTestId('chat-activity-group');
    const reasoningBlocks = screen.getAllByTestId('chat-message-reasoning');
    expect(screen.getAllByTestId('chat-activity-group')).toHaveLength(1);
    expect(reasoningBlocks).toHaveLength(2);
    for (const block of reasoningBlocks) {
      expect(group).toContainElement(block);
    }
    expect(reasoningBlocks[0]).toHaveTextContent('Inspecting the model|Confirming dimensions');
    expect(reasoningBlocks[1]).toHaveTextContent('Preparing the answer');
    expect(group).toHaveAttribute('data-summary', 'Reading files');
  });

  it('draws the trailing group as the one live line while the turn streams, even between steps (resting block R3)', () => {
    const message: MyUIMessage = {
      id: 'msg-resting-thought',
      role: 'assistant',
      parts: [
        {
          type: 'tool-read_file',
          toolCallId: 'read-1',
          state: 'output-available',
          input: { targetFile: 'main.scad' },
          output: { content: '', size: 0, contentKind: 'text', totalLines: 0 },
        },
        { type: 'reasoning', text: '**Refining blade geometry**', state: 'streaming' },
      ],
    };
    setMessages([message], 'streaming');

    render(<ChatMessage messageId={message.id} />);

    const group = screen.getByTestId('chat-activity-group');
    expect(group).toHaveAttribute('data-live', 'true');
    expect(within(screen.getByTestId('chat-activity-group-line')).getByTestId('live-label')).toBeInTheDocument();
    expect(screen.getByTestId('live-meta')).toBeInTheDocument();
    expect(screen.queryByTestId('live-line')).toBeNull();
  });

  it('names the running tool on the live line, with no step count', () => {
    const message: MyUIMessage = {
      id: 'msg-live-steps',
      role: 'assistant',
      parts: [
        {
          type: 'tool-read_file',
          toolCallId: 'read-1',
          state: 'output-available',
          input: { targetFile: 'main.scad' },
          output: { content: '', size: 0, contentKind: 'text', totalLines: 0 },
        },
        { type: 'tool-read_file', toolCallId: 'read-2', state: 'input-available', input: { targetFile: 'b.scad' } },
      ],
    };
    setMessages([message], 'streaming');

    render(<ChatMessage messageId={message.id} />);

    const group = screen.getByTestId('chat-activity-group');
    expect(group).toHaveAttribute('data-live', 'true');
    expect(group.textContent).not.toMatch(/steps?/u);
  });

  it('never draws a standalone live line itself: under streaming words the group is not live, and the turn owns the line', () => {
    const earlier: MyUIMessage = {
      id: 'msg-earlier',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Earlier answer', state: 'done' }],
    };
    const message: MyUIMessage = {
      id: 'msg-live-text',
      role: 'assistant',
      parts: [
        {
          type: 'tool-read_file',
          toolCallId: 'read-1',
          state: 'output-available',
          input: { targetFile: 'main.scad' },
          output: { content: '', size: 0, contentKind: 'text', totalLines: 0 },
        },
        { type: 'text', text: 'Drafting the answer', state: 'streaming' },
      ],
    };
    setMessages([earlier, message], 'streaming');

    const { unmount } = render(<ChatMessage messageId={message.id} />);
    expect(screen.getByTestId('chat-activity-group')).toHaveAttribute('data-live', 'false');
    expect(screen.queryByTestId('live-line')).toBeNull();
    unmount();

    render(<ChatMessage messageId={earlier.id} />);
    expect(screen.queryByTestId('live-line')).toBeNull();
  });

  it('draws no live line for a streaming thought once the message has settled', () => {
    const message: MyUIMessage = {
      id: 'msg-stale-thought',
      role: 'assistant',
      parts: [
        {
          type: 'tool-read_file',
          toolCallId: 'read-1',
          state: 'output-available',
          input: { targetFile: 'main.scad' },
          output: { content: '', size: 0, contentKind: 'text', totalLines: 0 },
        },
        { type: 'reasoning', text: 'Left open by a failed run', state: 'streaming' },
      ],
    };
    setMessages([message], 'ready');

    render(<ChatMessage messageId={message.id} />);

    expect(screen.getByTestId('chat-activity-group')).toHaveAttribute('data-live', 'false');
    expect(screen.queryByTestId('live-line')).toBeNull();
  });

  const readPart = (toolCallId: string): MyUIMessage['parts'][number] => ({
    type: 'tool-read_file',
    toolCallId,
    state: 'output-available',
    input: { targetFile: 'main.scad' },
    output: { content: '', size: 0, contentKind: 'text', totalLines: 0 },
  });

  it('gives a single activity row the same summary line a larger group has', () => {
    setMessages([{ id: 'msg-sole', role: 'assistant', parts: [readPart('read-1')] }]);
    const { unmount } = render(<ChatMessage messageId='msg-sole' />);
    expect(screen.getByTestId('chat-activity-group')).toHaveAttribute('data-summary', 'Read files');
    expect(screen.getAllByTestId('chat-activity-row')).toHaveLength(1);
    unmount();

    setMessages([
      {
        id: 'msg-rows',
        role: 'assistant',
        parts: [readPart('read-1'), { type: 'reasoning', text: 'Checking', state: 'done' }, readPart('read-2')],
      },
    ]);
    render(<ChatMessage messageId='msg-rows' />);
    expect(screen.getByTestId('chat-activity-group')).toHaveAttribute('data-summary', 'Read files');
    expect(screen.getAllByTestId('chat-activity-row')).toHaveLength(3);
  });

  it('tells a group its turn has ended, so a row left running draws no motion', () => {
    const message: MyUIMessage = {
      id: 'msg-settled',
      role: 'assistant',
      parts: [{ type: 'tool-read_file', toolCallId: 'read-1', state: 'input-available', input: { targetFile: 'a' } }],
    };
    setMessages([message], 'streaming');
    const { unmount } = render(<ChatMessage messageId={message.id} />);
    expect(screen.getByTestId('chat-activity-group')).toHaveAttribute('data-settled', 'false');
    unmount();

    setMessages([message], 'ready');
    render(<ChatMessage messageId={message.id} />);
    expect(screen.getByTestId('chat-activity-group')).toHaveAttribute('data-settled', 'true');
  });

  it("splits the activity around the chat's latest task-list update, which stands alone as the task card", () => {
    const message: MyUIMessage = {
      id: 'msg-one-group',
      role: 'assistant',
      parts: [
        readPart('read-1'),
        {
          type: 'tool-update_todos',
          toolCallId: 'todos-1',
          state: 'output-available',
          input: { chatId: testChatId('chat_01'), items: [{ id: 'a', title: 'Model the pyramid', status: 'done' }] },
          // eslint-disable-next-line @typescript-eslint/naming-convention -- keys are the status wire values
          output: { path: '.tau/chats/chat_01/todo.yaml', counts: { pending: 0, in_progress: 0, done: 1 } },
        },
        {
          type: 'data-acp-session',
          data: { type: 'acp-session', id: 'state-1', agentId: 'codex', commands: [], configOptions: [] },
        },
        readPart('read-2'),
      ],
    };
    setMessages([message]);

    render(<ChatMessage messageId={message.id} />);

    expect(screen.getAllByTestId('chat-activity-group')).toHaveLength(2);
    expect(screen.getByTestId('chat-task-card')).toHaveTextContent('done: Model the pyramid');
  });

  it('draws one task card for the whole chat, from its latest update, and draws nothing for earlier updates', () => {
    const update = (toolCallId: string, status: 'pending' | 'in_progress' | 'done'): MyUIMessage['parts'][number] => ({
      type: 'tool-update_todos',
      toolCallId,
      state: 'output-available',
      input: { chatId: testChatId('chat_01'), items: [{ id: 'a', title: 'Model the pyramid', status }] },
      output: {
        path: '.tau/chats/chat_01/todo.yaml',
        // eslint-disable-next-line @typescript-eslint/naming-convention -- keys are the status wire values
        counts: { pending: 0, in_progress: 0, done: 0, [status]: 1 },
      },
    });
    const first: MyUIMessage = {
      id: 'msg-first',
      role: 'assistant',
      parts: [update('todos-1', 'pending'), readPart('read-1'), update('todos-2', 'in_progress'), readPart('read-2')],
    };
    const second: MyUIMessage = {
      id: 'msg-second',
      role: 'assistant',
      parts: [readPart('read-3'), update('todos-3', 'done'), readPart('read-4')],
    };
    setMessages([first, second]);

    render(
      <>
        <ChatMessage messageId={first.id} />
        <ChatMessage messageId={second.id} />
      </>,
    );

    expect(screen.getAllByTestId('chat-task-card')).toHaveLength(1);
    expect(screen.getByTestId('chat-task-card')).toHaveTextContent('done: Model the pyramid');
    // The first turn's two updates draw nothing and split nothing; the second turn splits around the card.
    expect(screen.getAllByTestId('chat-activity-group')).toHaveLength(3);
    expect(screen.getAllByTestId('chat-activity-group')[0]).toHaveAttribute('data-summary', 'Read files');
    expect(screen.getAllByTestId('chat-activity-row')).toHaveLength(4);
  });
});

describe('ChatMessage export rows', () => {
  /* Written as transcripts were before files were handed over: an export and the words after it, no `send_files` and
   * no render. It renders by today's rules, with nothing to tell its age (file delivery blueprint R17). */
  const recordedBeforeHandOver: MyUIMessage = {
    id: 'msg-recorded-export',
    role: 'assistant',
    parts: [
      { type: 'step-start' },
      {
        type: 'tool-export_model',
        toolCallId: 'call_export_bracket',
        state: 'output-available',
        input: { targetFile: 'models/bracket.ts', to: 'stl' },
        output: {
          to: 'stl',
          exportId: 'stl',
          files: [
            {
              name: 'bracket.stl',
              artifactPath: '.tau/artifacts/call_export_bracket/bracket.stl',
              mimeType: 'model/stl',
              byteLength: 2048,
            },
          ],
          validation: { watertight: true },
          warnings: [],
        },
      },
      { type: 'text', text: 'The bracket is exported as STL.', state: 'done' },
    ],
  };

  it('draws an export that is a turn’s only step as a group of one row, with no control in view', () => {
    setMessages([recordedBeforeHandOver]);

    render(<ChatMessage messageId={recordedBeforeHandOver.id} />);

    const [group, ...others] = screen.getAllByTestId('chat-activity-group');
    expect(others).toHaveLength(0);
    expect(group).toHaveAttribute('data-summary', 'Exported models');
    expect(within(group!).getAllByTestId('chat-activity-row')).toHaveLength(1);
    expect(within(group!).getByRole('button', { name: 'Exported bracket.stl · 2.0 KB' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Download/u })).not.toBeInTheDocument();
    expect(screen.getByText('The bracket is exported as STL.')).toBeVisible();
  });

  it('keeps the Download on the opened row’s first line', () => {
    setMessages([recordedBeforeHandOver]);

    render(<ChatMessage messageId={recordedBeforeHandOver.id} />);
    fireEvent.click(screen.getByRole('button', { name: 'Exported bracket.stl · 2.0 KB' }));

    const download = screen.getByRole('button', { name: 'Download bracket.stl' });
    expect(download.parentElement?.textContent).toBe('From bracket.tsDownload');
  });

  it('folds a finished turn’s export into its narrative and names it on the fold line', () => {
    setMessages([
      { ...recordedBeforeHandOver, metadata: { createdAt: 1_788_220_800_000, endedAt: 1_788_220_807_000 } },
    ]);

    render(<ChatMessage messageId={recordedBeforeHandOver.id} isPastTurn />);

    expect(screen.getByRole('button', { name: /^Worked for 7s · exported models$/u })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('button', { name: /^Exported bracket\.stl/u })).not.toBeInTheDocument();
    expect(screen.getByText('The bracket is exported as STL.')).toBeVisible();
  });

  it('folds the export and stands the hand-over beside the group, not in it', () => {
    const handedOver: MyUIMessage = {
      ...recordedBeforeHandOver,
      id: 'msg-handed-over',
      parts: [
        ...recordedBeforeHandOver.parts.slice(0, 2),
        {
          type: 'tool-send_files',
          toolCallId: 'call_send_bracket',
          state: 'input-available',
          input: { caption: 'The bracket, ready to print', files: [{ path: 'bracket.stl' }] },
        },
      ],
    };
    setMessages([handedOver], 'streaming');

    render(<ChatMessage messageId={handedOver.id} />);

    const [group, ...others] = screen.getAllByTestId('chat-activity-group');
    expect(others).toHaveLength(0);
    expect(group).toHaveAttribute('data-summary', 'Exported models');
    expect(within(group!).getAllByTestId('chat-activity-row')).toHaveLength(1);
  });
});

describe('ChatMessage older turn fold', () => {
  const read = (toolCallId: string): MyUIMessage['parts'][number] => ({
    type: 'tool-read_file',
    toolCallId,
    state: 'output-available',
    input: { targetFile: 'main.scad' },
    output: { content: '', size: 0, contentKind: 'text', totalLines: 0 },
  });
  const failedShell: MyUIMessage['parts'][number] = {
    type: 'tool-shell',
    toolCallId: 'shell-1',
    state: 'output-error',
    input: { command: 'pnpm test' },
    errorText: 'exit 1',
  };
  const exported: MyUIMessage['parts'][number] = {
    type: 'tool-export_model',
    toolCallId: 'export-1',
    state: 'output-available',
    input: { targetFile: 'main.scad', to: 'stl' },
    output: {
      to: 'stl',
      exportId: 'stl',
      files: [{ name: 'main.stl', artifactPath: '.tau/artifacts/main.stl', mimeType: 'model/stl', byteLength: 4 }],
    },
  };
  const narrated: MyUIMessage = {
    id: 'msg-narrated',
    role: 'assistant',
    parts: [
      { type: 'text', text: 'Reading the model first.' },
      read('read-1'),
      { type: 'text', text: 'Now the tests.' },
      failedShell,
      exported,
      read('read-2'),
      { type: 'text', text: 'The nut is 8 mm across flats.' },
    ],
  };

  it('folds the narrative of a turn a later request follows, its export among the work, and keeps its answer', () => {
    setMessages([narrated]);

    render(<ChatMessage messageId={narrated.id} isPastTurn />);

    const line = screen.getByRole('button', {
      name: /^Worked · read files, ran commands, exported models · 1 failed$/u,
    });
    expect(screen.queryByRole('button', { name: /^Exported main\.stl/u })).not.toBeInTheDocument();
    expect(line).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('The nut is 8 mm across flats.')).toBeVisible();
    expect(screen.queryByText('Reading the model first.')).not.toBeInTheDocument();
    expect(screen.queryByText('Now the tests.')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId('chat-activity-group')).toHaveLength(0);

    fireEvent.click(line);

    const narrative = screen.getByRole('region', { name: 'Working narrative' });
    expect(within(narrative).getByText('Reading the model first.')).toBeVisible();
    expect(within(narrative).getByText('Now the tests.')).toBeVisible();
    expect(within(narrative).getAllByTestId('chat-activity-group')).toHaveLength(2);
    // The fold's count is the sum of its group lines' counts.
    expect(
      within(narrative)
        .getAllByTestId('chat-activity-group')
        .map((group) => [group.dataset['summary'], group.dataset['failures']]),
    ).toEqual([
      ['Read files', '0'],
      ['Ran commands, exported models, read files', '1'],
    ]);
    expect(within(narrative).getByRole('button', { name: 'Exported main.stl · 4 B' })).toBeVisible();
    expect(within(narrative).queryByText('The nut is 8 mm across flats.')).not.toBeInTheDocument();
  });

  it('keeps the latest turn as it was read live', () => {
    setMessages([narrated]);

    render(<ChatMessage messageId={narrated.id} />);

    expect(screen.queryByRole('button', { name: /^Worked/u })).not.toBeInTheDocument();
    expect(screen.getByText('Reading the model first.')).toBeVisible();
  });

  it('does not fold a message that is still streaming', () => {
    setMessages([narrated], 'streaming');

    render(<ChatMessage messageId={narrated.id} isPastTurn />);

    expect(screen.queryByRole('button', { name: /^Worked/u })).not.toBeInTheDocument();
  });

  /** `worked` is milliseconds. */
  const finished = (message: MyUIMessage, worked: number): MyUIMessage => ({
    ...message,
    metadata: { createdAt: 1_788_220_800_000, endedAt: 1_788_220_800_000 + worked },
  });

  it('folds the latest turn once it has finished, with the time it worked', () => {
    setMessages([finished(narrated, 332_749)]);

    render(<ChatMessage messageId={narrated.id} />);

    const line = screen.getByRole('button', {
      name: /^Worked for 5m 32s · read files, ran commands, exported models · 1 failed$/u,
    });
    expect(line).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('The nut is 8 mm across flats.')).toBeVisible();
    expect(screen.queryByText('Reading the model first.')).not.toBeInTheDocument();
  });

  it('names the time on an older turn too', () => {
    setMessages([finished(narrated, 7532)]);

    render(<ChatMessage messageId={narrated.id} isPastTurn />);

    expect(
      screen.getByRole('button', { name: /^Worked for 7s · read files, ran commands, exported models · 1 failed$/u }),
    ).toBeVisible();
  });

  it('waits for the next request when the reader opened a line while the turn ran, even if the list remounts it', () => {
    const opened: MyUIMessage = { ...narrated, id: 'msg-opened-while-running' };
    setMessages([opened]);
    const { unmount } = render(<ChatMessage messageId={opened.id} />);
    const [firstLine] = screen.getAllByRole('button', { expanded: false });
    fireEvent.click(firstLine!);
    // Scrolled out of a virtualized list and back.
    unmount();

    setMessages([finished(opened, 7532)]);
    const { rerender } = render(<ChatMessage messageId={opened.id} />);

    expect(screen.queryByRole('button', { name: /^Worked/u })).not.toBeInTheDocument();
    expect(screen.getByText('Reading the model first.')).toBeVisible();

    rerender(<ChatMessage isPastTurn messageId={opened.id} />);

    expect(screen.getByRole('button', { name: /^Worked for 7s/u })).toBeVisible();
  });

  it('moves keyboard focus to the fold line when the narrative it was in folds away', () => {
    const focused: MyUIMessage = { ...narrated, id: 'msg-focused-while-running' };
    setMessages([focused]);
    const { rerender } = render(<ChatMessage messageId={focused.id} />);
    const [firstLine] = screen.getAllByRole('button', { expanded: false });
    act(() => {
      firstLine!.focus();
    });

    setMessages([finished(focused, 7532)]);
    rerender(<ChatMessage messageId={focused.id} footer={null} />);

    expect(screen.getByRole('button', { name: /^Worked for 7s/u })).toHaveFocus();
  });

  it('leaves focus on the page when the reader clicked away before the turn folded', async () => {
    const away: MyUIMessage = { ...narrated, id: 'msg-focus-away' };
    setMessages([away]);
    const { rerender } = render(<ChatMessage messageId={away.id} />);
    const [firstLine] = screen.getAllByRole('button', { expanded: false });
    await act(async () => {
      firstLine!.focus();
      // A click on empty transcript space: focus goes to the page, the line stays.
      firstLine!.blur();
      await Promise.resolve();
    });

    setMessages([finished(away, 7532)]);
    rerender(<ChatMessage messageId={away.id} footer={null} />);

    expect(screen.getByRole('button', { name: /^Worked for 7s/u })).not.toHaveFocus();
    expect(document.body).toHaveFocus();
  });

  it('still moves focus to the fold line when the window lost focus while the turn ran', async () => {
    const elsewhere: MyUIMessage = { ...narrated, id: 'msg-window-away' };
    setMessages([elsewhere]);
    const { rerender } = render(<ChatMessage messageId={elsewhere.id} />);
    const [firstLine] = screen.getAllByRole('button', { expanded: false });
    await act(async () => {
      firstLine!.focus();
      // Switching apps or tabs: blur without a related target, while the line stays the active element.
      firstLine!.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }));
      firstLine!.dispatchEvent(new FocusEvent('focusout', { relatedTarget: null, bubbles: true }));
      await Promise.resolve();
    });

    setMessages([finished(elsewhere, 7532)]);
    rerender(<ChatMessage messageId={elsewhere.id} footer={null} />);

    expect(screen.getByRole('button', { name: /^Worked for 7s/u })).toHaveFocus();
  });

  it('leaves focus where the reader moved it, and never pulls it back into an older turn', () => {
    const left: MyUIMessage = { ...narrated, id: 'msg-focus-left' };
    setMessages([left]);
    const { rerender } = render(
      <>
        <ChatMessage messageId={left.id} />
        <input aria-label='Composer' />
      </>,
    );
    const [firstLine] = screen.getAllByRole('button', { expanded: false });
    const composer = screen.getByRole('textbox', { name: 'Composer' });
    act(() => {
      firstLine!.focus();
      // A click on empty transcript space, then into the composer.
      firstLine!.blur();
      composer.focus();
    });

    setMessages([finished(left, 7532)]);
    rerender(
      <>
        <ChatMessage messageId={left.id} footer={null} />
        <input aria-label='Composer' />
      </>,
    );
    expect(composer).toHaveFocus();

    // Sending swaps the composer's button, dropping focus to the page, as the next request arrives.
    act(() => {
      composer.blur();
    });
    rerender(
      <>
        <ChatMessage isPastTurn messageId={left.id} footer={null} />
        <input aria-label='Composer' />
      </>,
    );
    expect(document.body).toHaveFocus();
  });

  it('keeps the answer and the task card in view when the turn ends on ticking off its task list', () => {
    const ticked: MyUIMessage = finished(
      {
        id: 'msg-ticked',
        role: 'assistant',
        parts: [
          { type: 'text', text: 'Reading the model first.' },
          read('read-1'),
          { type: 'text', text: 'Done. The bracket is now 4 mm thick.' },
          {
            type: 'tool-update_todos',
            toolCallId: 'todos-1',
            state: 'output-available',
            input: {
              chatId: testChatId('chat_01'),
              items: [{ id: 'a', title: 'Thicken the bracket', status: 'done' }],
            },
            // eslint-disable-next-line @typescript-eslint/naming-convention -- keys are the status wire values
            output: { path: '.tau/chats/chat_01/todo.yaml', counts: { pending: 0, in_progress: 0, done: 1 } },
          },
        ],
      },
      12_000,
    );
    setMessages([ticked]);

    render(<ChatMessage messageId={ticked.id} />);

    expect(screen.getByRole('button', { name: /^Worked for 12s · read files$/u })).toBeVisible();
    expect(screen.getByText('Done. The bracket is now 4 mm thick.')).toBeVisible();
    expect(screen.getByTestId('chat-task-card')).toHaveTextContent('done: Thicken the bracket');
    expect(screen.queryAllByTestId('chat-activity-group')).toHaveLength(0);
    expect(screen.queryByText('Reading the model first.')).not.toBeInTheDocument();
  });

  it('folds a one-line narrative when the line adds the time worked', () => {
    const message: MyUIMessage = finished(
      { id: 'msg-one-line-timed', role: 'assistant', parts: [read('read-1'), { type: 'text', text: 'Done.' }] },
      12_000,
    );
    setMessages([message]);

    render(<ChatMessage messageId={message.id} />);

    expect(screen.getByRole('button', { name: /^Worked for 12s · read files$/u })).toBeVisible();
    expect(screen.queryAllByTestId('chat-activity-group')).toHaveLength(0);
  });

  it('states no time under a second', () => {
    setMessages([finished(narrated, 400)]);

    render(<ChatMessage messageId={narrated.id} />);

    expect(
      screen.getByRole('button', { name: /^Worked · read files, ran commands, exported models · 1 failed$/u }),
    ).toBeVisible();
  });

  it('leaves a turn whose narrative is one line alone', () => {
    const message: MyUIMessage = {
      id: 'msg-one-line',
      role: 'assistant',
      parts: [read('read-1'), { type: 'text', text: 'Done.' }],
    };
    setMessages([message]);

    render(<ChatMessage messageId={message.id} isPastTurn />);

    expect(screen.queryByRole('button', { name: /^Worked/u })).not.toBeInTheDocument();
    expect(screen.getAllByTestId('chat-activity-group')).toHaveLength(1);
  });
});

describe('ChatMessage assistant actions', () => {
  it('does not render retry actions below assistant messages', () => {
    setMessages([assistantMessage('msg-1', 'Hello there')]);

    render(<ChatMessage messageId='msg-1' />);

    expect(screen.queryByText('Switch model')).not.toBeInTheDocument();
    expect(screen.queryByText('Try again')).not.toBeInTheDocument();
  });
});

describe('ChatMessage source part rendering', () => {
  it('should render source-url parts without throwing', () => {
    const message: MyUIMessage = {
      id: 'msg-source-url',
      role: 'assistant',
      parts: [
        {
          type: 'source-url',
          sourceId: 'source-1',
          url: 'https://example.com/source',
          title: 'External reference',
        },
      ],
    };
    setMessages([message]);

    render(<ChatMessage messageId='msg-source-url' />);

    const link = screen.getByRole('link', { name: 'External reference' });
    expect(link).toHaveAttribute('href', 'https://example.com/source');
  });

  it.each([
    // oxlint-disable-next-line no-script-url -- the hostile URL under test.
    'javascript:alert(1)',
    'data:text/html,<p>hi</p>',
    'not a url',
  ])('should render a %s source-url as text, not a link', (url) => {
    const message: MyUIMessage = {
      id: 'msg-unsafe-source-url',
      role: 'assistant',
      parts: [{ type: 'source-url', sourceId: 'source-1', url, title: 'Unsafe reference' }],
    };
    setMessages([message]);

    render(<ChatMessage messageId='msg-unsafe-source-url' />);

    expect(screen.getByText('Unsafe reference')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Unsafe reference' })).not.toBeInTheDocument();
  });

  it('should render source-document parts without throwing', () => {
    const message: MyUIMessage = {
      id: 'msg-source-document',
      role: 'assistant',
      parts: [
        {
          type: 'source-document',
          sourceId: 'source-2',
          mediaType: 'application/pdf',
          title: 'Design brief',
          filename: 'brief.pdf',
        },
      ],
    };
    setMessages([message]);

    render(<ChatMessage messageId='msg-source-document' />);

    expect(screen.getByRole('article')).toHaveTextContent('Design brief');
    expect(screen.getByRole('article')).toHaveTextContent('brief.pdf');
  });
});

describe('ChatMessage agent media', () => {
  it("renders an agent's image in place, between its words, and not in the user attachment strip", () => {
    const message: MyUIMessage = {
      id: 'msg-render',
      role: 'assistant',
      parts: [
        { type: 'text', text: 'Here is the render.' },
        { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,iVBORw0K' },
        { type: 'text', text: 'Saved beside the project.' },
      ],
    };
    setMessages([message]);

    render(<ChatMessage messageId='msg-render' />);

    const article = screen.getByRole('article');
    const image = within(article).getByRole('img', { name: 'Agent image' });
    const [before, after] = within(article).getAllByTestId('chat-message-text');
    // oxlint-disable-next-line eslint/no-bitwise -- compareDocumentPosition returns a bitmask.
    expect(before!.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // oxlint-disable-next-line eslint/no-bitwise -- compareDocumentPosition returns a bitmask.
    expect(image.compareDocumentPosition(after!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('chat-message-file-attachments')).not.toBeInTheDocument();
  });

  it("keeps a user's attachments in the strip above their message", () => {
    setMessages([
      {
        id: 'msg-user-file',
        role: 'user',
        parts: [
          { type: 'file', mediaType: 'image/png', url: 'data:image/png;base64,iVBORw0K' },
          { type: 'text', text: 'Render this' },
        ],
      },
    ]);

    render(<ChatMessage messageId='msg-user-file' />);

    expect(screen.getByTestId('chat-message-file-attachments')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Agent image' })).not.toBeInTheDocument();
  });
});

describe('ChatMessage ACP session state', () => {
  it('should show ACP retries and delegated work without requiring a plan', () => {
    const message: MyUIMessage = {
      id: 'msg-acp-progress',
      role: 'assistant',
      parts: [
        {
          type: 'data-acp-activity',
          data: {
            type: 'acp-activity',
            id: 'progress-1',
            agentId: 'grok',
            activity: { kind: 'retry', status: 'running', label: 'Retrying' },
            subagents: [{ id: 'child-1', description: 'Check cube dimensions', status: 'running' }],
            servedModel: 'grok-4.7',
          },
        },
      ],
    };
    setMessages([message]);
    render(<ChatMessage messageId='msg-acp-progress' />);
    expect(screen.getByRole('status', { name: 'Agent activity' })).toHaveTextContent('Retrying');
    expect(screen.getByRole('button', { name: /Check cube dimensions/u })).toHaveTextContent('Working');
    expect(screen.getByText(/Model used: grok-4.7/u)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Agent plan' })).not.toBeInTheDocument();
  });
  it("draws an ACP agent's plan entries as the task card, in Tau's task statuses", () => {
    const message: MyUIMessage = {
      id: 'msg-acp-plan',
      role: 'assistant',
      parts: [
        {
          type: 'data-acp-session',
          data: {
            type: 'acp-session',
            id: 'state-1',
            agentId: 'codex',
            commands: [],
            configOptions: [],
            plan: {
              type: 'items',
              entries: [
                {
                  content: 'Inspect the model',
                  priority: 'high',
                  status: 'completed',
                },
                {
                  content: 'Validate the kernel',
                  priority: 'medium',
                  status: 'in_progress',
                },
                {
                  content: 'Export the STEP file',
                  priority: 'low',
                  status: 'pending',
                },
              ],
            },
          },
        },
      ],
    };
    setMessages([message]);

    render(<ChatMessage messageId='msg-acp-plan' />);

    const card = screen.getByTestId('chat-task-card');
    expect(card).toHaveAccessibleName('Tasks, 1 of 3 done');
    expect(
      within(card)
        .getAllByRole('listitem')
        .map((item) => item.dataset['status']),
    ).toEqual(['done', 'in_progress', 'pending']);
    expect(card).toHaveTextContent('Inspect the model');
    expect(screen.queryByRole('region', { name: 'Agent plan' })).not.toBeInTheDocument();
    expect(screen.getByTestId('copy-button')).toBeInTheDocument();
    cleanup();

    // A phone keeps the list in the Tasks sheet its chat title opens, so the transcript draws no card, and a message
    // with nothing else shown has no action row under it.
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <ChatMessage messageId='msg-acp-plan' />
      </ResponsiveSurfaceProvider>,
    );
    expect(screen.queryByTestId('chat-task-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('copy-button')).not.toBeInTheDocument();
  });

  it("draws one card across agents, from the newest list, and no row for an agent's own todo tool", () => {
    const readPart = (toolCallId: string): MyUIMessage['parts'][number] => ({
      type: 'tool-read_file',
      toolCallId,
      state: 'output-available',
      input: { targetFile: 'main.scad' },
      output: { content: '', size: 0, contentKind: 'text', totalLines: 0 },
    });
    const grokTodoWrite: MyUIMessage['parts'][number] = {
      type: 'dynamic-tool',
      toolName: 'Updating plan',
      toolCallId: 'grok-todo-1',
      state: 'output-available',
      input: { todos: [] },
      output: null,
      toolMetadata: {
        tau: {
          origin: 'external',
          agentId: 'grok',
          kind: 'think',
          title: 'Updating plan',
          meta: {
            'x.ai/tool': {
              name: 'todo_write',
              kind: 'plan',
              namespace: 'grok_build',
            },
          },
        },
      },
    };
    const native: MyUIMessage = {
      id: 'msg-native',
      role: 'assistant',
      parts: [
        {
          type: 'tool-update_todos',
          toolCallId: 'todos-1',
          state: 'output-available',
          input: {
            chatId: testChatId('chat_01'),
            items: [{ id: 'a', title: 'Model the pyramid', status: 'in_progress' }],
          },
          output: {
            path: '.tau/chats/chat_01/todo.yaml',
            // eslint-disable-next-line @typescript-eslint/naming-convention -- keys are the status wire values
            counts: { pending: 0, in_progress: 1, done: 0 },
          },
        },
      ],
    };
    const grok: MyUIMessage = {
      id: 'msg-grok',
      role: 'assistant',
      parts: [
        readPart('read-1'),
        grokTodoWrite,
        {
          type: 'data-acp-session',
          data: {
            type: 'acp-session',
            id: 'state-2',
            agentId: 'grok',
            commands: [],
            configOptions: [],
            plan: {
              type: 'items',
              entries: [
                {
                  content: 'Fillet the edges',
                  priority: 'medium',
                  status: 'pending',
                },
              ],
            },
          },
        },
        readPart('read-2'),
      ],
    };
    setMessages([native, grok]);

    render(
      <>
        <ChatMessage messageId={native.id} />
        <ChatMessage messageId={grok.id} />
      </>,
    );

    expect(screen.getAllByTestId('chat-task-card')).toHaveLength(1);
    expect(screen.getByTestId('chat-task-card')).toHaveTextContent('Fillet the edges');
    // Grok's own todo call is not a row; the reads split around the card.
    expect(screen.getAllByTestId('chat-activity-group')).toHaveLength(2);
    expect(screen.getAllByTestId('chat-activity-row')).toHaveLength(2);
  });

  it('keeps unsafe ACP plan links inert and strips display controls', () => {
    const message: MyUIMessage = {
      id: 'msg-acp-unsafe-plan',
      role: 'assistant',
      parts: [
        {
          type: 'data-acp-session',
          data: {
            type: 'acp-session',
            id: 'state-unsafe',
            agentId: 'codex',
            commands: [],
            configOptions: [],
            // oxlint-disable-next-line eslint/no-script-url -- Malicious fixture verifies unsafe schemes stay inert.
            plan: { type: 'file', planId: 'plan-unsafe', uri: 'javascript:alert(1)\u202E' },
          },
        },
      ],
    };
    setMessages([message]);

    render(<ChatMessage messageId='msg-acp-unsafe-plan' />);

    expect(screen.queryByRole('link')).toBeNull();
    // oxlint-disable-next-line eslint/no-script-url -- Assertion names the malicious fixture literally.
    expect(screen.getByRole('region', { name: 'Agent plan' })).toHaveTextContent('javascript:alert(1)');
    expect(screen.getByRole('region', { name: 'Agent plan' }).textContent).not.toContain('\u202E');
  });
});

describe('ChatMessage external Tau MCP porcelain', () => {
  it("draws an external agent's Tau MCP update_todos as the task card, not as a row", () => {
    const message: MyUIMessage = {
      id: 'msg-mcp-todos',
      role: 'assistant',
      parts: [
        {
          type: 'dynamic-tool',
          toolName: 'update_todos',
          toolCallId: 'mcp-todos-1',
          state: 'output-available',
          input: {
            chatId: 'chat_01',
            items: [{ id: 'mesh', title: 'Mesh the bracket', status: 'in_progress' }],
          },
          output: null,
          toolMetadata: {
            tau: {
              origin: 'external',
              nativeName: 'update_todos',
              presentation: 'tau-mcp',
            },
          },
        },
      ],
    };
    setMessages([message]);

    render(<ChatMessage messageId={message.id} />);

    expect(screen.getByTestId('chat-task-card')).toHaveTextContent('in progress: Mesh the bracket');
    expect(screen.queryByTestId('chat-activity-group')).toBeNull();
  });

  it.each(['direct', 'qualified MCP'] as const)(
    'should fold the %s arrangement into the activity group with its routine details collapsed',
    (carrier) => {
      const digest: `sha256:${string}` = `sha256:${'a'.repeat(64)}`;
      const arrangement: Extract<ToolInvocation<typeof toolName.arrangeWorkbench>, { state: 'output-available' }> = {
        toolCallId: 'arrange-1',
        state: 'output-available',
        input: { views: [{ id: 'front', name: 'Front' }] },
        output: {
          status: 'written',
          revisions: [{ path: '.tau/workbench/layout.json', digest, previousDigest: 'missing' }],
          visible: [{ kind: 'view', view: 'front' }],
        },
      };
      const message: MyUIMessage = {
        id: `msg-${carrier}`,
        role: 'assistant',
        parts: [
          {
            type: 'tool-read_file',
            toolCallId: 'read-1',
            state: 'output-available',
            input: { targetFile: 'main.scad' },
            output: { content: '', size: 0, contentKind: 'text', totalLines: 0 },
          },
          carrier === 'direct'
            ? { type: 'tool-arrange_workbench', ...arrangement }
            : {
                type: 'dynamic-tool',
                toolName: 'arrange_workbench',
                ...arrangement,
                toolMetadata: { tau: { origin: 'external', nativeName: 'arrange_workbench', presentation: 'tau-mcp' } },
              },
        ],
      };
      setMessages([message]);

      render(<ChatMessage messageId={message.id} />);

      const [group, ...others] = screen.getAllByTestId('chat-activity-group');
      expect(others).toHaveLength(0);
      expect(group).toHaveAttribute('data-summary', 'Read files, arranged the workbench');
      expect(within(group!).getAllByTestId('chat-activity-row')).toHaveLength(2);
      expect(within(group!).getByText('Arranged')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Restore previous layout' })).toBeNull();
      const header = screen.getByRole('button', { name: /Arranged 1 view/u });
      expect(header).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(header);
      expect(document.querySelector('[data-slot="layout-tile"]')).toHaveTextContent('Front');
      expect(screen.getByRole('button', { name: 'Restore previous layout' })).toHaveAttribute('aria-disabled', 'true');
    },
  );

  it.each(['direct', 'qualified MCP'] as const)(
    'should expose %s interruption/denial and treat preliminary MCP output as running',
    (carrier) => {
      /* A valid request: the gate admits it, so the card shows each state (an invalid one shows as unreadable). */
      const call = {
        toolCallId: 'arrange-running',
        input: { views: [{ id: 'front', name: 'Front' }] },
        state: 'input-available',
      } satisfies Partial<Extract<MyUIMessage['parts'][number], { type: 'tool-arrange_workbench' }>>;
      let message: MyUIMessage = {
        id: `states-${carrier}`,
        role: 'assistant',
        parts: [
          carrier === 'direct'
            ? { type: 'tool-arrange_workbench', ...call }
            : {
                type: 'dynamic-tool',
                toolName: 'arrange_workbench',
                ...call,
                state: 'output-available',
                output: {},
                preliminary: true,
                toolMetadata: { tau: { nativeName: 'arrange_workbench', presentation: 'tau-mcp' } },
              },
        ],
      };
      setMessages([message]);
      const rendered = render(<ChatMessage messageId={message.id} />);
      /* A running arrangement with no layout to show has nothing to open (M3): its line is text, not a disclosure. */
      expect(screen.getByText('Arranging').closest('[data-slot="tool-headline"]')).toHaveTextContent(
        'Arranging workbench',
      );
      expect(screen.queryByRole('button', { name: 'Arranging workbench' })).toBeNull();
      message = {
        ...message,
        parts: [
          carrier === 'direct'
            ? {
                type: 'tool-arrange_workbench',
                ...call,
                state: 'output-denied',
                approval: { id: 'decision', approved: false },
              }
            : {
                type: 'dynamic-tool',
                toolName: 'arrange_workbench',
                ...call,
                state: 'output-denied',
                approval: { id: 'decision', approved: false },
                toolMetadata: { tau: { nativeName: 'arrange_workbench', presentation: 'tau-mcp' } },
              },
        ],
      };
      setMessages([message]);
      rendered.rerender(<ChatMessage key='denied' messageId={message.id} />);
      expect(screen.getByRole('button', { name: 'Denied workbench' })).toBeVisible();
      const errorText = JSON.stringify({ errorCode: 'USER_INTERRUPTED', message: 'Interrupted by operator' });
      message = {
        ...message,
        parts: [
          carrier === 'direct'
            ? { type: 'tool-arrange_workbench', ...call, state: 'output-error', errorText }
            : {
                type: 'dynamic-tool',
                toolName: 'arrange_workbench',
                ...call,
                state: 'output-error',
                errorText,
                toolMetadata: { tau: { nativeName: 'arrange_workbench', presentation: 'tau-mcp' } },
              },
        ],
      };
      setMessages([message]);
      rendered.rerender(<ChatMessage key='interrupted' messageId={message.id} />);
      /* A step the person stopped reads as theirs, and history is silent (R10): no alert. */
      expect(screen.getByRole('button', { name: 'Stopped · arrange the workbench' })).toBeVisible();
      expect(screen.queryByRole('alert')).toBeNull();
      /* A stopped arrangement still folds with the turn's work, named as what it was doing. */
      expect(screen.getByTestId('chat-activity-group')).toHaveAttribute('data-summary', 'Arranged the workbench');
    },
  );

  it('renders a qualified dynamic call with the existing native card', () => {
    const message: MyUIMessage = {
      id: 'msg-acp-kernel',
      role: 'assistant',
      parts: [
        {
          type: 'dynamic-tool',
          toolCallId: 'call-kernel',
          toolName: 'evaluate_model',
          state: 'output-available',
          input: { targetFile: 'main.ts' },
          output: { status: 'ready' },
          toolMetadata: {
            tau: { origin: 'external', nativeName: 'evaluate_model', presentation: 'tau-mcp' },
          },
        },
      ],
    };
    setMessages([message]);

    render(<ChatMessage messageId={message.id} />);

    expect(screen.getByTestId('tool-get-kernel-result')).toBeInTheDocument();
    expect(screen.queryByTestId('tool-unknown')).toBeNull();
  });

  it('does not grant native porcelain to an unqualified same-name call', () => {
    const message: MyUIMessage = {
      id: 'msg-foreign-kernel',
      role: 'assistant',
      parts: [
        {
          type: 'dynamic-tool',
          toolCallId: 'call-foreign-kernel',
          toolName: 'evaluate_model',
          state: 'output-available',
          input: { targetFile: 'main.ts' },
          output: { status: 'ready' },
          toolMetadata: { tau: { origin: 'external', nativeName: 'evaluate_model' } },
        },
      ],
    };
    setMessages([message]);

    render(<ChatMessage messageId={message.id} />);

    expect(screen.queryByTestId('tool-get-kernel-result')).toBeNull();
  });

  it('keeps a preliminary qualified call in the same native loading card', () => {
    const preliminaryPart = {
      type: 'dynamic-tool',
      toolCallId: 'call-preliminary-kernel',
      toolName: 'evaluate_model',
      state: 'output-available',
      input: { targetFile: 'main.scad' },
      output: { status: 'pending' },
      preliminary: true,
      toolMetadata: {
        tau: { origin: 'external', nativeName: 'evaluate_model', presentation: 'tau-mcp' },
      },
    };
    const message: MyUIMessage = {
      id: 'msg-preliminary-kernel',
      role: 'assistant',
      parts: [preliminaryPart as MyUIMessage['parts'][number]],
    };
    setMessages([message], 'streaming');

    render(<ChatMessage messageId={message.id} />);

    expect(screen.getByTestId('chat-activity-group')).toHaveAttribute('data-summary', 'Rendering models');
    expect(screen.getByTestId('tool-get-kernel-result')).toHaveAttribute('data-state', 'input-available');
  });
});

describe('ChatMessage preliminary native tool output', () => {
  it('should hand a test_model progress update to its card as running, not as a result', () => {
    const message: MyUIMessage = {
      id: 'msg-preliminary-test-model',
      role: 'assistant',
      parts: [
        {
          type: 'tool-test_model',
          toolCallId: 'call-preliminary-test-model',
          state: 'output-available',
          input: { files: ['checks.geospec.ts'] },
          // A GeoSpec run-progress snapshot: no failures, passes, accounting or totals yet.
          output: { phase: 'running', completed: 0 },
          preliminary: true,
        } as unknown as MyUIMessage['parts'][number],
      ],
    };
    setMessages([message], 'streaming');

    render(<ChatMessage messageId={message.id} />);

    expect(screen.getByTestId('chat-activity-group')).toHaveAttribute('data-summary', 'Running tests');
    expect(screen.getByTestId('tool-test-model')).toHaveAttribute('data-state', 'input-available');
  });
});

describe('ChatMessage slash command rendering', () => {
  const longMessageWith = (line: string): string =>
    [line, ...Array.from({ length: 10 }, (_, index) => `filler line ${index}`)].join('\n');

  const renderWithTokens = (messageId: string, knownTokens: ReadonlySet<string>): void => {
    render(
      <AtReferenceProvider treeService={undefined} chats={[]} knownTokens={knownTokens}>
        <ChatMessage messageId={messageId} />
      </AtReferenceProvider>,
    );
  };

  it('should render /create-skill as a skill chip when the chat knows the token', () => {
    setMessages([userMessage('msg-1', longMessageWith('Use /create-skill now'))]);

    renderWithTokens('msg-1', new Set(['/create-skill']));

    expect(screen.getByTestId('context-chip')).toBeInTheDocument();
  });

  it('should render a Codex $skill as a skill chip when the agent advertised it', () => {
    setMessages([userMessage('msg-1', longMessageWith('Make a render of this using $imagegen'))]);

    renderWithTokens('msg-1', new Set(['$imagegen']));

    expect(screen.getByTestId('context-chip')).toBeInTheDocument();
  });

  it('should render /plan text without turning it into a skill chip', () => {
    setMessages([userMessage('msg-1', longMessageWith('Please do /plan later'))]);

    render(<ChatMessage messageId='msg-1' />);

    expect(screen.getByRole('article')).toHaveTextContent('Please do /plan later');
    expect(screen.queryByTestId('context-chip')).toBeNull();
  });

  it('should render unknown slash text without turning it into a skill chip', () => {
    setMessages([userMessage('msg-1', longMessageWith('Please do /nonsense later'))]);

    render(<ChatMessage messageId='msg-1' />);

    expect(screen.getByRole('article')).toHaveTextContent('Please do /nonsense later');
    expect(screen.queryByTestId('context-chip')).toBeNull();
  });
});

// Regression guard: every variant of `position: sticky` on user-message
// articles produced a multi-hundred-px viewport jump on wheel-up from the
// scroll-bottom of a multi-turn chat. If any future edit reintroduces sticky
// tokens on the article wrapper, these assertions will fail.
describe('ChatMessage article wrapper — no sticky positioning (regression guard)', () => {
  const stickyTokens = ['sticky', 'top-1', 'z-10'];

  const expectNoStickyTokens = (article: HTMLElement): void => {
    for (const token of stickyTokens) {
      expect(article.className).not.toContain(token);
    }
  };

  it('should not apply sticky positioning classes to a user-message article', () => {
    setMessages([userMessage('msg-1', 'go')]);

    render(<ChatMessage messageId='msg-1' />);

    expectNoStickyTokens(screen.getByRole('article'));
  });

  it('should not apply sticky positioning classes to an assistant-message article', () => {
    setMessages([assistantMessage('msg-1', 'Hello there')]);

    render(<ChatMessage messageId='msg-1' />);

    expectNoStickyTokens(screen.getByRole('article'));
  });

  it('should not apply sticky positioning classes to a user-message article while it is being edited', () => {
    setMessages([userMessage('msg-1', 'go')]);

    render(<ChatMessage messageId='msg-1' />);

    const article = screen.getByRole('article');
    const bubble = article.querySelector<HTMLDivElement>('[class*="cursor-action"]');
    if (!(bubble instanceof HTMLDivElement)) {
      throw new Error('user bubble not found');
    }

    fireEvent.click(bubble);

    expectNoStickyTokens(article);
  });

  it('should keyboard-activate the editable user-message bubble', () => {
    setMessages([userMessage('msg-1', 'go')]);

    render(<ChatMessage messageId='msg-1' />);

    const article = screen.getByRole('article');
    expect(screen.queryByTestId('chat-textarea')).toBeNull();

    const bubble = article.querySelector<HTMLDivElement>('[class*="cursor-action"]');
    if (!(bubble instanceof HTMLDivElement)) {
      throw new Error('user bubble not found');
    }
    expect(bubble).toHaveAttribute('role', 'button');
    expect(bubble).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(bubble, { key: 'Enter' });

    const textarea = screen.getByTestId('chat-textarea');
    expect(article.contains(textarea)).toBe(true);
  });
});

describe('ChatMessage machine tools', () => {
  it('should render request_job on its own card, never as an unknown part', () => {
    const message: MyUIMessage = {
      id: 'msg-request-job',
      role: 'assistant',
      parts: [
        {
          type: 'tool-request_job',
          toolCallId: 'call-job',
          state: 'input-available',
          input: { targetFile: 'main.scad' },
        },
      ],
    };
    setMessages([message], 'streaming');

    render(<ChatMessage messageId={message.id} />);

    expect(screen.getByTestId('tool-request-job')).toHaveAttribute('data-state', 'input-available');
    expect(screen.queryByTestId('tool-unknown')).toBeNull();
  });

  it('should render the other machine tools on their own cards, in words rather than tool ids', () => {
    const message: MyUIMessage = {
      id: 'msg-machine-tools',
      role: 'assistant',
      parts: [
        { type: 'tool-list_machines', toolCallId: 'call-list', state: 'input-available', input: {} },
        { type: 'tool-get_machine', toolCallId: 'call-machine', state: 'input-available', input: {} },
        {
          type: 'tool-machine_action',
          toolCallId: 'call-action',
          state: 'input-available',
          input: { componentId: 'chamber-light', action: 'switch.set', parameters: { on: true } },
        },
        { type: 'tool-stop_machine', toolCallId: 'call-stop', state: 'input-available', input: {} },
        {
          type: 'tool-check_job',
          toolCallId: 'call-check',
          state: 'input-available',
          input: { targetFile: 'main.scad' },
        },
      ],
    };
    setMessages([message], 'streaming');

    render(<ChatMessage messageId={message.id} />);

    for (const name of ['list_machines', 'get_machine', 'machine_action', 'stop_machine', 'check_job']) {
      expect(screen.queryByText(name)).toBeNull();
    }
    expect(document.body.textContent).toContain('Finding machines');
    expect(document.body.textContent).toContain('Turning on Chamber light');
    expect(document.body.textContent).toContain('Checking a job for main.scad');
    expect(screen.queryByTestId('tool-unknown')).toBeNull();
  });
});

it('shows a retired tool from an old chat on the generic card under its own name, never as an unknown part', () => {
  const message: MyUIMessage = {
    id: 'msg-unknown',
    role: 'assistant',
    parts: [
      {
        type: 'tool-request_print',
        toolCallId: 'old-print',
        state: 'output-available',
        input: {},
        output: 'Old result',
      } as unknown as MyUIMessage['parts'][number],
    ],
  };
  setMessages([message]);
  render(<ChatMessage messageId='msg-unknown' />);
  // A bare tool id reads as words.
  expect(screen.getByText('request print')).toBeInTheDocument();
  expect(screen.queryByTestId('tool-unknown')).toBeNull();
});

it('shows generic diagnostics for a part that is not a tool part at all', () => {
  const message: MyUIMessage = {
    id: 'msg-unknown-data',
    role: 'assistant',
    parts: [{ type: 'data-retired', data: {} } as unknown as MyUIMessage['parts'][number]],
  };
  setMessages([message]);
  render(<ChatMessage messageId='msg-unknown-data' />);
  expect(screen.getByTestId('tool-unknown')).toBeInTheDocument();
});

/*
 * The action row under an assistant message: Copy, the usage button (its card
 * carries the model and any external agent — V6 lives there now) and the
 * message's timestamp. A user message has none of it.
 */
describe('assistant action row', () => {
  const usagePart = (data: Record<string, unknown>): MyUIMessage['parts'][number] =>
    ({
      type: 'data-usage',
      data: {
        type: 'usage',
        id: 'usage-1',
        model: 'gpt-5.3-codex',
        inputTokens: 1200,
        outputTokens: 300,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        ...data,
      },
    }) as unknown as MyUIMessage['parts'][number];

  it('shows Copy, usage and a relative timestamp whose tooltip is the exact time', () => {
    const createdAt = Date.now() - 3 * 60_000;
    setMessages([
      {
        id: 'msg-a',
        role: 'assistant',
        parts: [{ type: 'text', text: 'Done' }, usagePart({ agent: 'codex' })],
        metadata: { createdAt },
      },
    ]);

    render(<ChatMessage messageId='msg-a' />);

    expect(screen.getByTestId('copy-button')).toBeInTheDocument();
    expect(screen.getByTestId('chat-message-data-usage')).toBeInTheDocument();
    const time = screen.getByText('3 minutes ago');
    expect(time.tagName).toBe('TIME');
    expect(time.getAttribute('datetime')).toBe(new Date(createdAt).toISOString());
  });

  it('leaves the timestamp out on mobile, keeping Copy and usage', () => {
    setMessages([
      {
        id: 'msg-m',
        role: 'assistant',
        parts: [{ type: 'text', text: 'Done' }, usagePart({ agent: 'codex' })],
        metadata: { createdAt: Date.now() - 3 * 60_000 },
      },
      {
        id: 'msg-mu',
        role: 'user',
        parts: [{ type: 'text', text: 'make the blade longer' }],
        metadata: { createdAt: Date.now() - 2 * 60 * 60_000 },
      },
    ]);

    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <ChatMessage messageId='msg-m' />
        <ChatMessage messageId='msg-mu' />
      </ResponsiveSurfaceProvider>,
    );

    expect(screen.getAllByTestId('copy-button')).toHaveLength(2);
    expect(screen.getByTestId('chat-message-data-usage')).toBeInTheDocument();
    expect(document.querySelector('time')).toBeNull();
  });

  it('gives a user message the same copy and timestamp, and no usage button', () => {
    const createdAt = Date.now() - 2 * 60 * 60_000;
    setMessages([
      { id: 'msg-u', role: 'user', parts: [{ type: 'text', text: 'make the blade longer' }], metadata: { createdAt } },
    ]);

    render(<ChatMessage messageId='msg-u' />);

    const copy = screen.getByTestId('copy-button');
    expect(screen.getByText('2 hours ago')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-message-data-usage')).not.toBeInTheDocument();
    /* Right-aligned under the bubble, time left of the buttons: one reversed row. */
    const row = copy.parentElement;
    expect(row?.className).toContain('flex-row-reverse');
    expect(row?.firstElementChild).toBe(copy);
  });

  it('omits the usage button without usage parts and the timestamp without a stamp', () => {
    setMessages([{ id: 'msg-b', role: 'assistant', parts: [{ type: 'text', text: 'Hi' }] }]);

    render(<ChatMessage messageId='msg-b' />);

    expect(screen.queryByTestId('chat-message-data-usage')).not.toBeInTheDocument();
    expect(document.querySelector('time')).toBeNull();
  });

  it('hides the row while an answer has no visible content', () => {
    setMessages([
      {
        id: 'msg-empty',
        role: 'assistant',
        parts: [{ type: 'step-start' }, { type: 'text', text: '  ' }],
        metadata: { createdAt: Date.now() },
      },
    ]);

    render(<ChatMessage messageId='msg-empty' />);

    expect(screen.queryByTestId('copy-button')).not.toBeInTheDocument();
    expect(document.querySelector('time')).toBeNull();
  });

  it('centres the copy button and timestamp on one line', () => {
    setMessages([
      { id: 'msg-c', role: 'assistant', parts: [{ type: 'text', text: 'Hi' }], metadata: { createdAt: Date.now() } },
    ]);

    render(<ChatMessage messageId='msg-c' />);

    expect(screen.getByTestId('copy-button').parentElement?.className).toContain('items-center');
  });
});
