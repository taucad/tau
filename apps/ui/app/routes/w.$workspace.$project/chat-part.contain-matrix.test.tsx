// @vitest-environment jsdom
/*
 * T-CONTAIN, the generic matrix (chat tool part isolation blueprint, "Work packages"): every key of `uiMessageTools`, in
 * every state, with every malformation, rendered through the store's presentation (`presentMessages`, so the gate runs
 * as it does in the chat) and the real `ChatHistory`, `ChatMessage`, renderer map, cards and rings. Each part shows its
 * card or its compact failure, its sibling texts stay, and each part is captured at most once per event: exactly once
 * when the gate demoted it or its card threw. The second run forces every card to throw through a test-only override
 * of the renderer map. A tool added to the registry is covered here with no new test code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useImperativeHandle } from 'react';
import type { ReactNode } from 'react';
import { mock } from 'vitest-mock-extended';
import { FileManagerContext } from '@taucad/ui-core/contexts/file-manager-context';
import type { FileManagerContextValue } from '@taucad/ui-core/contexts/file-manager-context';
import { uiMessageTools } from '@taucad/chat';
import type { MyMessagePart, MyUIMessage } from '@taucad/chat';
import { admitToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { findLatestTaskList } from '@taucad/chat-ui/utils/task-list-source';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type * as Renderers from '#routes/w.$workspace.$project/chat-message-tool-renderers.js';
import type { CachedMessagePresentation } from '#services/chat-session-store.js';

const chatId = 'chat_matrix';

const store = vi.hoisted(() => ({
  messages: [] as MyUIMessage[],
  presentation: undefined as CachedMessagePresentation | undefined,
}));
/* The test-only override: when set, every card in the renderer map, and the dynamic card, throws. */
const forced = vi.hoisted(() => ({ isThrowing: false }));

const { presentMessages } = await import('#services/chat-session-store.js');

const selectorState = (): Record<string, unknown> => {
  if (store.presentation?.messages !== store.messages) {
    store.presentation = presentMessages(store.messages, store.presentation, chatId);
  }
  const { presentation } = store;
  return {
    messages: store.messages,
    messagesById: presentation.messagesById,
    messageEdits: {},
    messageOrder: presentation.order,
    turnGroups: presentation.groups,
    latestTaskList: presentation.latestTaskList,
    status: 'ready',
    agentInvocations: presentation.agentInvocations,
    transcript: store.messages.length === 0 ? 'empty' : 'loaded',
  };
};

vi.mock('#hooks/use-chat.js', () => ({
  useChatSelector: (selector: (state: Record<string, unknown>) => unknown) => selector(selectorState()),
  useChatActions: () => ({
    editMessage: vi.fn(),
    startEditingMessage: vi.fn(),
    exitEditMode: vi.fn(),
    stop: vi.fn(),
    sendMessage: vi.fn(),
  }),
  useChatContext: () => ({ activeChatId: chatId }),
}));

const reportUiError = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('#lib/error-reporting.js', () => ({ reportUiError }));

vi.mock('#hooks/use-kernel.js', () => ({ useKernel: vi.fn() }));
vi.mock('react-router', () => ({
  useLocation: () => ({ state: undefined, search: '', key: 'default' }),
  useParams: () => ({ workspace: 'home', project: 'one' }),
  useNavigate: () => vi.fn(),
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
    routeKey: 'project_matrix',
    geometryUnits: new Map(),
    appliedWorkbenchRevisions: new Map(),
    appliedEntryRevisions: new Map(),
  }),
}));
vi.mock('#hooks/use-skills-catalog.js', () => ({ useSkillsCatalog: () => [] }));
vi.mock('@taucad/ui/components/keyboard', () => ({
  useKeybinding: () => ({ formattedKeyCombination: 'Ctrl+C' }),
}));
/* The workbench the arrange card reads: none open. */
vi.mock('#routes/w.$workspace.$project/project-workspace-context.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useWorkbenchLayoutController: () => ({ subscribe: () => () => undefined, snapshot: () => undefined }),
}));
vi.mock('@taucad/files-ui/hooks/use-file-content', () => ({ useFileContent: () => ({ kind: 'loading' }) }));
vi.mock('#components/chat/chat-textarea.js', () => ({
  ChatTextarea: ({ ref }: { readonly ref?: React.Ref<{ focus: () => void; submit: () => Promise<void> }> }) => {
    useImperativeHandle(ref, () => ({ focus: vi.fn(), submit: async () => undefined }), []);
    return <textarea aria-label='Message' />;
  },
}));

/* Leaves with their own suites; the cards themselves are real. */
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

vi.mock('#routes/w.$workspace.$project/chat-message-tool-renderers.js', async (importOriginal) => {
  const original = await importOriginal<typeof Renderers>();
  const throwing =
    <Props extends Readonly<Record<string, unknown>>>(Card: (props: Props) => ReactNode) =>
    (props: Props): ReactNode => {
      if (forced.isThrowing) {
        throw new TypeError('A forced card failure');
      }
      return <Card {...props} />;
    };
  return {
    ...original,
    toolPartRenderers: Object.fromEntries(
      Object.entries(original.toolPartRenderers).map(([name, Card]) => [
        name,
        throwing(Card as (props: Readonly<Record<string, unknown>>) => ReactNode),
      ]),
    ),
    dynamicToolPartRenderer: throwing(original.dynamicToolPartRenderer),
  };
});

/* Every item rendered, in order. */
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

const states = [
  'input-streaming',
  'input-available',
  'approval-requested',
  'approval-responded',
  'output-available',
  'output-error',
  'output-denied',
] as const;

/* The malformations the blueprint names: input undefined, `{}`, of the wrong type; output undefined, of the wrong type. */
const malformations: ReadonlyArray<Readonly<Record<string, unknown>>> = [
  { input: undefined },
  { input: {} },
  { input: 42 },
  { input: {}, output: undefined },
  { input: {}, output: 42 },
];

const toolNames = Object.keys(uiMessageTools);

type MatrixPart = Readonly<{ part: MyMessagePart; toolCallId: string }>;

/** One part for every state and malformation of a tool, each between its own sibling texts. */
const matrixOf = (name: string): MatrixPart[] =>
  states.flatMap((state) =>
    malformations.map((malformation, index) => {
      const toolCallId = `call-${name}-${state}-${String(index)}`;
      // oxlint-disable-next-line typescript/consistent-type-assertions -- deliberately malformed parts exercise the runtime boundary.
      const part = {
        type: `tool-${name}`,
        toolCallId,
        state,
        ...(state === 'approval-requested' ? { approval: { id: `approval-${toolCallId}` } } : {}),
        ...(state === 'approval-responded' || state === 'output-denied'
          ? { approval: { id: `approval-${toolCallId}`, approved: false } }
          : {}),
        ...(state === 'output-error' ? { errorText: 'The step failed.' } : {}),
        ...malformation,
      } as unknown as MyMessagePart;
      return { part, toolCallId };
    }),
  );

const siblingText = (index: number): string => `Sibling text ${String(index)}`;

const transcriptOf = (parts: readonly MatrixPart[]): MyUIMessage[] => [
  { id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'Make a bracket', state: 'done' }] },
  {
    id: 'assistant-1',
    role: 'assistant',
    parts: [
      { type: 'text', text: siblingText(0), state: 'done' },
      ...parts.flatMap(({ part }, index): MyMessagePart[] => [
        part,
        { type: 'text', text: siblingText(index + 1), state: 'done' },
      ]),
    ],
  },
];

const renderChat = (): ReturnType<typeof render> =>
  render(
    <FileManagerContext.Provider value={fileManager}>
      <TooltipProvider>
        <ChatHistory />
      </TooltipProvider>
    </FileManagerContext.Provider>,
  );

/** Every activity line rests closed, one row or many: open each so its cards mount (and throw, when forced to). */
const openActivityLines = (): void => {
  for (const trigger of document.querySelectorAll<HTMLElement>(
    '[data-slot="activity-group"] > [data-slot="chat-row"] > button[aria-expanded="false"]',
  )) {
    fireEvent.click(trigger);
  }
};

type Capture = Readonly<{ event: string; toolCallId: string | undefined; boundary: string | undefined }>;

/** Each capture's event, part and boundary, from what the reporter handed `reportUiError`. */
const captures = (): Capture[] =>
  reportUiError.mock.calls.map((call: readonly unknown[]) => {
    const details = call[1] as
      | Readonly<{
          tags?: Readonly<Record<string, string>>;
          contexts?: Readonly<{ tau_chat_part?: Readonly<{ tool_call_id?: string }> }>;
        }>
      | undefined;
    return {
      event: details?.tags?.['tau_event'] ?? 'other',
      toolCallId: details?.contexts?.tau_chat_part?.tool_call_id,
      boundary: details?.tags?.['boundary'],
    };
  });

const countBy = (values: readonly string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
};

let consoleError: MockInstance<typeof console.error>;
beforeEach(() => {
  // React logs every caught render error; the assertions are on what stays mounted and what is reported.
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  forced.isThrowing = false;
});
afterEach(() => {
  cleanup();
  consoleError.mockRestore();
  reportUiError.mockClear();
  store.presentation = undefined;
});

/** Render one tool's matrix and check containment and reporting; returns what was demoted and what threw. */
const renderMatrix = async (
  name: string,
): Promise<Readonly<{ parts: MatrixPart[]; demoted: Set<string>; thrown: Set<string> }>> => {
  const parts = matrixOf(name);
  store.messages = transcriptOf(parts);
  const demoted = new Set(
    parts.filter(({ part }) => admitToolPart(part).demotion?.outcome === 'demoted').map(({ toolCallId }) => toolCallId),
  );
  renderChat();
  openActivityLines();

  // The demotion reports are sent after the reporter loads (off Home's critical path).
  await vi.waitFor(() => {
    expect(captures().filter((capture) => capture.event === 'chat.tool_part_unreadable')).toHaveLength(demoted.size);
  });

  // Every sibling text stays, and nothing above the part ring caught anything.
  for (let index = 0; index <= parts.length; index += 1) {
    expect(screen.getByText(siblingText(index))).toBeInTheDocument();
  }
  expect(screen.getByRole('button', { name: 'Make a bracket' })).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Message' })).toBeInTheDocument();
  expect(screen.queryByText('Chat Unavailable')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Couldn’t show this message' })).not.toBeInTheDocument();

  const all = captures();
  expect(all.every((capture) => capture.boundary === undefined || capture.boundary === 'part')).toBe(true);
  const unreadable = countBy(all.filter((c) => c.event === 'chat.tool_part_unreadable').map((c) => c.toolCallId!));
  const failed = countBy(all.filter((c) => c.event === 'chat.tool_part_failed').map((c) => c.toolCallId!));
  // At most one capture per part and event, and only for the matrix's parts.
  for (const counts of [unreadable, failed]) {
    for (const [toolCallId, count] of counts) {
      expect(count, toolCallId).toBe(1);
      expect(
        parts.some((part) => part.toolCallId === toolCallId),
        toolCallId,
      ).toBe(true);
    }
  }
  // Exactly one unreadable capture for each demoted part, and none for any other.
  expect(new Set(unreadable.keys())).toEqual(demoted);
  // Each part that threw shows its compact failure in its own place.
  expect(screen.queryAllByRole('button', { name: 'Couldn’t show this step' })).toHaveLength(failed.size);
  return { parts, demoted, thrown: new Set(failed.keys()) };
};

describe.each(toolNames)('T-CONTAIN matrix: %s', (name) => {
  it('should show each part as its card or its compact failure, keep its siblings, and capture each once', async () => {
    const { demoted, thrown } = await renderMatrix(name);

    // A demoted part reads as its failed record and never throws: it is captured once in all.
    for (const toolCallId of demoted) {
      expect(thrown.has(toolCallId), toolCallId).toBe(false);
    }
    expect(demoted.size).toBeGreaterThan(0);
  });

  it('should contain every card that throws: each shows its compact failure and is captured once', async () => {
    forced.isThrowing = true;
    const { parts, thrown } = await renderMatrix(name);

    /* Every mounted card threw. A task-list update the gate admitted draws no row (the chat's latest list is the
     * task card, and the matrix holds no readable list), so only its demoted and failed parts mount a card. */
    const mounted = parts.filter(
      ({ part }) =>
        name !== 'update_todos' ||
        admitToolPart(part).demotion?.outcome === 'demoted' ||
        Reflect.get(part, 'state') === 'output-error',
    );
    expect(thrown).toEqual(new Set(mounted.map(({ toolCallId }) => toolCallId)));
  });
});

/* Item 6: a demoted `update_todos` shows as its failed step instead of disappearing, and is never the task list. */
describe('a demoted task-list update', () => {
  it('should render as the compact error in the transcript and stay out of the latest task list', async () => {
    const parts = matrixOf('update_todos').filter(({ part }) => admitToolPart(part).demotion?.outcome === 'demoted');
    store.messages = transcriptOf(parts);

    renderChat();
    openActivityLines();

    expect(screen.getAllByText(/couldn.t read this step.s record/u).length).toBeGreaterThanOrEqual(parts.length);
    expect(findLatestTaskList([...(store.presentation?.messagesById.values() ?? [])])).toBeUndefined();
    await vi.waitFor(() => {
      expect(captures()).toHaveLength(parts.length);
    });
  });
});
