// @vitest-environment jsdom
import { testChatId } from '#services/agent-ids.fixture.js';
import { MemoryRouter } from 'react-router';
import { useEffect, useMemo } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import {
  ChatHistoryGate,
  ChatInterfaceSessionGate,
  FocusedChatErrorPanel,
} from '#routes/w.$workspace.$project/focused-chat-gate.js';
import { ChatLaneFrame } from '#routes/w.$workspace.$project/workspace-frame.js';
import { WaitClockProvider } from '@taucad/ui/hooks/use-wait-clock';
import { ActiveChatProvider } from '#hooks/active-chat-provider.js';
import { createActor } from 'xstate';
import { admissionLogic, selectAdmissionOutputs, urgentKey } from '#machines/admission.logic.js';
import { admissionRefContext } from '#hooks/use-admission.js';
import { admissionKitOf } from '#runtime/project-runtime.admission.js';
import type { AdmissionRef } from '#runtime/project-runtime.admission.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const copyP = routeKeyFixture('p');

/* The page's admission context over a bare fold, as the project's provider gives it. */
function FoldProvider({
  fold,
  children,
}: {
  readonly fold: AdmissionRef | undefined;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const kit = useMemo(() => (fold === undefined ? undefined : admissionKitOf(fold)), [fold]);
  return <admissionRefContext.Provider value={kit}>{children}</admissionRefContext.Provider>;
}

type StateValue = string | { [key: string]: StateValue };

const matchesValue = (value: StateValue, target: StateValue): boolean => {
  if (typeof target === 'string') {
    if (typeof value === 'string') {
      return value === target;
    }
    return target in value;
  }
  if (typeof value === 'string') {
    return false;
  }
  for (const [key, sub] of Object.entries(target)) {
    if (!(key in value)) {
      return false;
    }
    const child = value[key];
    if (child === undefined || !matchesValue(child, sub)) {
      return false;
    }
  }
  return true;
};

const buildState = ({
  value,
  focusedChatId,
  focusedChatError,
}: {
  readonly value: StateValue;
  readonly focusedChatId?: string;
  readonly focusedChatError?: Error;
}): unknown => ({
  /* The sessions' record shares this double: the open's wait start reads its availability. */
  context: { focusedChatId, focusedChatError, status: {} },
  matches: (target: StateValue) => matchesValue(value, target),
});

const { mockEditorRefSend, mockState, syncNow, chatSync, availability, session } = vi.hoisted(() => ({
  session: { isAcquired: true },
  mockEditorRefSend: vi.fn(),
  syncNow: vi.fn(),
  chatSync: { state: 'loading' },
  mockState: { current: undefined as unknown },
  /* The whole apply's availability, and the chats surface's own (SP2h). */
  availability: { whole: 'ready', chats: 'ready' },
}));

vi.mock('#hooks/use-project-availability.js', () => ({
  useProjectAvailability: (surface?: string) => (surface === 'chats' ? availability.chats : availability.whole),
  useModelAvailability: () => 'ready',
  useLargeObjectPending: () => false,
}));
vi.mock('#hooks/use-revision-status.js', () => ({
  useRevisionStatus: () => ({ sync: { chats: chatSync.state } }),
  useRevisionClient: () => undefined,
  useRevisionCommands: () => ({ syncNow, connectRemote: vi.fn() }),
}));

vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    routeKey: copyP,
    editorRef: { send: mockEditorRefSend },
  }),
}));
vi.mock('#hooks/use-sessions.js', () => ({ useSessions: () => ({}) }));

/* The editor double answers every selector, except the admission fold's, which answers from its own snapshot. */
const admissionFolds = vi.hoisted(() => new Set<unknown>());
vi.mock('@xstate/react', () => ({
  useSelector: (reference: { getSnapshot: () => unknown } | undefined, selector: (state: unknown) => unknown) =>
    selector(reference !== undefined && admissionFolds.has(reference) ? reference.getSnapshot() : mockState.current),
}));

/* The chat's turn host owns the agent-host binding and the bodyless body
 * factory; it reaches the whole project subtree to compose them. This gate's
 * contract is only that exactly one of them is mounted inside the provider. */
vi.mock('#routes/w.$workspace.$project/chat-sign-in-return.js', () => ({ ChatSignInReturn: () => null }));
vi.mock('#chat-clients/chat-turn-host.js', () => ({
  ChatTurnHost: () => <div data-testid='chat-turn-host' />,
}));

/* The chat's shared agent configuration is the composer's concern; the gate only mounts it. */
vi.mock('#components/chat/use-composer-agent.js', async () => ({
  ComposerAgentProvider: ({ children }: { readonly children: React.ReactNode }): React.ReactNode => children,
}));
/* The provider double puts a session in scope when it is given a chat whose session is acquired: for one pass after
 * the chat id arrives, the real provider has the chat id and no session (`session.isAcquired` false models it). */
vi.mock('#hooks/active-chat-provider.js', async () => {
  const { createContext, useContext, useMemo } = await import('react');
  const SessionContext = createContext<{ session: { activeChatId: string } } | undefined>(undefined);
  function ActiveChatProvider({
    children,
    chatId,
    sessionHosts,
    placeholder,
  }: {
    readonly children: React.ReactNode;
    readonly chatId: string | undefined;
    readonly sessionHosts?: React.ReactNode;
    readonly placeholder?: React.ReactNode;
  }): React.JSX.Element {
    const isInScope = chatId !== undefined && session.isAcquired;
    const scope = useMemo(
      () => (chatId !== undefined && isInScope ? { session: { activeChatId: chatId } } : undefined),
      [chatId, isInScope],
    );
    return (
      <SessionContext.Provider value={scope}>
        <div data-testid='active-chat-provider' data-chat-id={chatId}>
          {scope === undefined ? null : sessionHosts}
          {placeholder ?? children}
        </div>
      </SessionContext.Provider>
    );
  }
  return {
    ActiveChatProvider,
    useOptionalChatComposer: () => useContext(SessionContext),
    useChatSessionInScope: () => useContext(SessionContext) !== undefined,
  };
});

/* A15b: the chat pane's skeleton became the chat lane's bare frame, which the workspace frame draws while the
 * workspace opens and the chat gate shows while the focused chat is ensured. */
/* Every case starts from the same doubles: a case that leaves the chats waiting or failed must not decide what a later
 * one sees, whatever order the cases run in. */
beforeEach(() => {
  session.isAcquired = true;
  chatSync.state = 'loading';
  availability.whole = 'ready';
  availability.chats = 'ready';
  mockState.current = undefined;
  syncNow.mockClear();
  mockEditorRefSend.mockClear();
});

describe('ChatLaneFrame', () => {
  it("renders the workspace frame's chat lane with its testid and no busy state of its own", () => {
    render(<ChatLaneFrame />);

    const placeholder = screen.getByTestId('chat-lane-frame');
    expect(placeholder).toBeDefined();
    expect(placeholder.getAttribute('aria-busy')).toBeNull();
    expect(placeholder.querySelector('[data-slot=skeleton]')).toBeNull();
  });

  it('is never a live region of its own: a wait inside it is a busy group with the transcript’s shape', () => {
    render(
      <ChatLaneFrame>
        <span data-testid='feed' />
      </ChatLaneFrame>,
    );

    const frame = screen.getByTestId('chat-lane-frame');
    expect(frame.getAttribute('role')).toBeNull();
    expect(frame.getAttribute('aria-live')).toBeNull();
    expect(screen.getByTestId('feed')).toBeInTheDocument();
  });

  it('carries the floating-panel data-slot so it inherits chat-pane chrome', () => {
    render(<ChatLaneFrame />);

    const placeholder = screen.getByTestId('chat-lane-frame');
    expect(placeholder.dataset['slot']).toBe('floating-panel');
  });

  it('draws the composer as the live empty composer frame rather than a pulsing block', () => {
    render(<ChatLaneFrame />);

    const composer = screen.getByTestId('chat-lane-frame-composer');
    expect(composer.className).toContain('rounded-2xl');
    expect(composer.className).toContain('min-h-20.5');
    expect(composer.className).not.toContain('animate-pulse');
  });
});

describe('FocusedChatErrorPanel', () => {
  beforeEach(() => {
    mockEditorRefSend.mockClear();
  });

  it('surfaces the error message and dispatches retryEnsureFocusedChat on click', () => {
    render(<FocusedChatErrorPanel error={new Error('worker offline')} />);

    expect(screen.getByText('worker offline')).toBeDefined();
    expect(screen.getByText("Couldn't open this project's chat")).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(mockEditorRefSend).toHaveBeenCalledWith({ type: 'retryEnsureFocusedChat' });
  });
});

/* The chat pane sits under the session gate's provider, which has the focused chat's session in scope once acquired. */
function SessionScope({ children }: { readonly children: React.ReactNode }): React.JSX.Element {
  const { context } = mockState.current as { context: { focusedChatId?: string } };
  return (
    <ActiveChatProvider
      chatId={context.focusedChatId === undefined ? undefined : testChatId(context.focusedChatId)}
      projectId={copyP}
    >
      {children}
    </ActiveChatProvider>
  );
}
const renderInSession = (ui: React.ReactElement): ReturnType<typeof render> => render(ui, { wrapper: SessionScope });

describe('ChatHistoryGate', () => {
  /* E2c rule 2: the transcript lane, under the session gate, reports the urgent outputs from its own commit. */
  it('should report the urgent outputs to the admission fold from the commit the lane renders', () => {
    const admission = createActor(admissionLogic).start();
    admissionFolds.add(admission);
    admission.send({ type: 'admission.facts', facts: { route: 'ok', checkout: 'c1', readiness: 'entryReady' } });
    expect(admission.getSnapshot().context.committed).toBeUndefined();
    availability.chats = 'preparing';
    mockState.current = buildState({ value: 'loading' });
    render(
      <FoldProvider fold={admission}>
        <ChatHistoryGate>
          <div data-testid='chat-pane-child'>chat content</div>
        </ChatHistoryGate>
      </FoldProvider>,
    );
    const { context } = admission.getSnapshot();
    expect(context.committed).toBe(urgentKey(selectAdmissionOutputs(context)));
    expect(context.units.workbench).toBe('running');
  });

  it('should report nothing without a fold (the flag off)', () => {
    availability.chats = 'preparing';
    mockState.current = buildState({ value: 'loading' });
    const { container } = render(
      <ChatHistoryGate>
        <div data-testid='chat-pane-child'>chat content</div>
      </ChatHistoryGate>,
    );
    expect(container.querySelector('span[hidden]')).toBeNull();
  });

  /* The pane's content reads the chat's session: while the focused chat is known and its session is not in scope
   * yet, the lane keeps its frame and the transcript's shape (STO-25 E2b). */
  it('should keep the lane frame while the focused chat’s session is not in scope', () => {
    chatSync.state = 'ready';
    mockState.current = buildState({ value: { ready: { operation: 'idle' } }, focusedChatId: 'chat-123' });
    render(
      <ChatHistoryGate>
        <div data-testid='chat-pane-child'>chat content</div>
      </ChatHistoryGate>,
    );

    expect(screen.getByTestId('chat-lane-frame')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-pane-child')).not.toBeInTheDocument();
  });

  /* SP2h: a chat opens on its records while the apply still writes the files. */
  it('opens the focused chat on the chats surface, before the whole apply lands', () => {
    chatSync.state = 'ready';
    availability.whole = 'preparing';
    mockState.current = buildState({ value: { ready: { operation: 'idle' } }, focusedChatId: 'chat-123' });
    const { rerender } = renderInSession(
      <ChatHistoryGate>
        <div data-testid='chat-pane-child'>chat content</div>
      </ChatHistoryGate>,
    );
    expect(screen.getByTestId('chat-pane-child')).toBeDefined();

    /* Until the chats surface opens, its placeholder speaks: never a partial history (I7). */
    availability.chats = 'preparing';
    rerender(
      <MemoryRouter>
        <ChatHistoryGate>
          <div data-testid='chat-pane-child'>chat content</div>
        </ChatHistoryGate>
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('chat-pane-child')).toBeNull();
  });

  /* Progressive Loading Policy rules 15 and 17 (cloud open loading states, Part 5): the lane keeps one frame from the
   * first frame to the chats, its feed draws the transcript's shape from 300 ms, and it says nothing: the viewer
   * speaks for the open. A failed open stops the bars and offers no action here. */
  it('should keep one chat lane frame through the open, drawing the transcript’s shape from 300 ms with no words', () => {
    mockState.current = buildState({ value: { ready: { operation: 'idle' } }, focusedChatId: 'chat-123' });
    const clock = { now: (): number => 0 };
    const gate = (): React.JSX.Element => (
      <WaitClockProvider clock={clock}>
        <MemoryRouter>
          <ChatHistoryGate>
            <div data-testid='chat-pane-child'>chat content</div>
          </ChatHistoryGate>
        </MemoryRouter>
      </WaitClockProvider>
    );
    availability.chats = 'connecting';
    const { rerender } = renderInSession(gate());
    const frame = screen.getByTestId('chat-lane-frame');
    const feed = screen.getByRole('group', { name: 'Chat' });
    const bars = feed.querySelector<HTMLElement>('[data-slot=project-wait-skeleton]');
    expect(frame).toContainElement(feed);
    expect(feed).toHaveAttribute('aria-busy', 'true');
    expect(bars).toHaveClass('wait-skeleton');
    expect(bars?.style.getPropertyValue('--wait-skeleton-delay')).toBe('300ms');
    expect(bars?.querySelectorAll('[data-slot=skeleton]').length).toBeGreaterThan(0);
    expect(frame.textContent).toBe('');
    expect(frame.querySelector('[data-slot=wait-indicator]')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByTestId('chat-lane-frame-composer')).toBeInTheDocument();

    for (const step of ['downloading', 'preparing'] as const) {
      availability.chats = step;
      rerender(gate());
      expect(screen.getByTestId('chat-lane-frame'), step).toBe(frame);
      expect(feed.querySelector('[data-slot=project-wait-skeleton]'), step).toBe(bars);
    }

    availability.chats = 'failed';
    rerender(gate());
    expect(screen.getByTestId('chat-lane-frame')).toBe(frame);
    expect(feed.querySelector('[data-slot=project-wait-skeleton]')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(frame.textContent).toBe('');
  });

  it('should retry failed chat discovery without hiding available project files', () => {
    chatSync.state = 'failed';
    mockState.current = buildState({ value: { ready: { operation: 'idle' } } });
    renderInSession(
      <ChatHistoryGate>
        <div>Chat content</div>
      </ChatHistoryGate>,
    );
    expect(screen.getByText('Couldn’t load chat history')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(syncNow).toHaveBeenCalledOnce();
    expect(screen.queryByText('Chat content')).not.toBeInTheDocument();
  });

  it('renders the error panel when ensure has rejected (focusedChatUnresolved + error)', () => {
    mockState.current = buildState({
      value: { ready: { operation: 'focusedChatUnresolved' } },
      focusedChatId: undefined,
      focusedChatError: new Error('worker offline'),
    });

    renderInSession(
      <ChatHistoryGate>
        <div data-testid='chat-pane-child'>chat content</div>
      </ChatHistoryGate>,
    );

    expect(screen.queryByTestId('chat-pane-child')).toBeNull();
    expect(screen.getByTestId('focused-chat-error-panel')).toBeDefined();
    expect(screen.getByText('worker offline')).toBeDefined();
  });

  it('shows chat discovery while ensureFocusedChatActor is in flight (load-time)', () => {
    mockState.current = buildState({
      value: { loading: 'ensuringFocusedChat' },
      focusedChatId: undefined,
    });

    renderInSession(
      <ChatHistoryGate>
        <div data-testid='chat-pane-child'>chat content</div>
      </ChatHistoryGate>,
    );

    /* The lane keeps its frame and draws the transcript's shape: no sentence, no live region (rules 15 and 22). */
    const lane = screen.getByTestId('chat-lane-frame');
    expect(within(lane).getByRole('group', { name: 'Chat' })).toHaveAttribute('aria-busy', 'true');
    expect(lane.querySelector('[data-slot=project-wait-skeleton]')).toHaveClass('wait-skeleton');
    expect(lane.textContent).toBe('');
    expect(lane.querySelector('[role=status], [role=alert], [aria-live]')).toBeNull();
    expect(screen.queryByText(/Loading chat history|Preparing chat session/u)).toBeNull();
    expect(screen.queryByTestId('chat-pane-child')).toBeNull();
  });

  it('shows chat discovery while ensureFocusedChatActor is in flight (runtime)', () => {
    mockState.current = buildState({
      value: { ready: { operation: 'ensuringFocusedChat' } },
      focusedChatId: undefined,
    });

    renderInSession(
      <ChatHistoryGate>
        <div data-testid='chat-pane-child'>chat content</div>
      </ChatHistoryGate>,
    );

    /* The lane keeps its frame and draws the transcript's shape: no sentence, no live region (rules 15 and 22). */
    const lane = screen.getByTestId('chat-lane-frame');
    expect(within(lane).getByRole('group', { name: 'Chat' })).toHaveAttribute('aria-busy', 'true');
    expect(lane.querySelector('[data-slot=project-wait-skeleton]')).toHaveClass('wait-skeleton');
    expect(lane.textContent).toBe('');
    expect(lane.querySelector('[role=status], [role=alert], [aria-live]')).toBeNull();
    expect(screen.queryByText(/Loading chat history|Preparing chat session/u)).toBeNull();
  });

  it('keeps the lane frame and the transcript shape while a known focused chat is established again', () => {
    mockState.current = buildState({
      value: { ready: { operation: 'ensuringFocusedChat' } },
      focusedChatId: 'chat-123',
    });

    renderInSession(
      <ChatHistoryGate>
        <div data-testid='chat-pane-child'>chat content</div>
      </ChatHistoryGate>,
    );

    const lane = screen.getByTestId('chat-lane-frame');
    expect(within(lane).getByRole('group', { name: 'Chat' })).toHaveAttribute('aria-busy', 'true');
    expect(lane.textContent).toBe('');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByTestId('chat-pane-child')).toBeNull();
  });

  it('renders children directly (no provider mount) when ready and not ensuring', () => {
    mockState.current = buildState({
      value: { ready: { operation: 'idle' } },
      focusedChatId: 'chat-123',
    });

    renderInSession(
      <ChatHistoryGate>
        <div data-testid='chat-pane-child'>chat content</div>
      </ChatHistoryGate>,
    );

    expect(screen.getByTestId('chat-pane-child')).toBeDefined();
    // Provider mount is now owned by ChatInterfaceSessionGate upstream, not by ChatHistoryGate.
    expect(screen.getAllByTestId('active-chat-provider')).toHaveLength(1);
    expect(screen.queryByTestId('focused-chat-error-panel')).toBeNull();
    expect(screen.queryByTestId('chat-lane-frame')).toBeNull();
  });
});

describe('ChatInterfaceSessionGate', () => {
  /* The provider stays at one place in the tree and takes a chat id that may be absent (STO-25 E2b): the chat id
   * arriving after the panes mounted changes no element above them, so the viewer and every pane mount once. */
  it('should render the panes with the chat id and no session for its acquisition pass, then keep them mounted', () => {
    let mounts = 0;
    function Pane(): React.JSX.Element {
      useEffect(() => {
        mounts += 1;
      }, []);
      return <div data-testid='model-pane' />;
    }
    const content = (): React.JSX.Element => (
      <ChatInterfaceSessionGate fallback={<div data-testid='session-gate-fallback' />}>
        <Pane />
        <ChatHistoryGate>
          <div data-testid='chat-pane-child'>Chat history</div>
        </ChatHistoryGate>
      </ChatInterfaceSessionGate>
    );
    chatSync.state = 'ready';
    mockState.current = buildState({ value: { ready: { operation: 'idle' } } });
    const { rerender } = render(content());

    session.isAcquired = false;
    mockState.current = buildState({ value: { ready: { operation: 'idle' } }, focusedChatId: 'discovered-chat' });
    rerender(content());
    expect(screen.getByTestId('model-pane')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-turn-host')).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-lane-frame')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-pane-child')).not.toBeInTheDocument();

    session.isAcquired = true;
    rerender(content());
    expect(screen.getByTestId('chat-turn-host')).toBeInTheDocument();
    expect(screen.getByTestId('chat-pane-child')).toBeInTheDocument();
    expect(mounts).toBe(1);
  });

  it('should keep its children mounted when the focused chat arrives after the panes mounted', () => {
    let mounts = 0;
    function Pane(): React.JSX.Element {
      useEffect(() => {
        mounts += 1;
      }, []);
      return <div data-testid='model-pane' />;
    }
    const content = (): React.JSX.Element => (
      <ChatInterfaceSessionGate fallback={<div data-testid='session-gate-fallback' />}>
        <Pane />
      </ChatInterfaceSessionGate>
    );
    mockState.current = buildState({ value: { ready: { operation: 'idle' } } });
    const { rerender } = render(content());
    mockState.current = buildState({ value: { ready: { operation: 'idle' } }, focusedChatId: 'discovered-chat' });
    rerender(content());

    expect(screen.getByTestId('active-chat-provider').dataset['chatId']).toBe('discovered-chat');
    expect(mounts).toBe(1);
  });

  it('should open the model while chat discovery is pending, then mounts the discovered session', () => {
    mockState.current = buildState({ value: { ready: { operation: 'idle' } } });
    const content = (
      <ChatInterfaceSessionGate fallback={<div data-testid='session-gate-fallback' />}>
        <div data-testid='model-pane'>Model controls</div>
        <ChatHistoryGate>
          <div data-testid='chat-pane-child'>Chat history</div>
        </ChatHistoryGate>
      </ChatInterfaceSessionGate>
    );
    const { rerender } = render(content);
    expect(screen.getByTestId('model-pane')).toBeInTheDocument();
    expect(screen.getByTestId('chat-lane-frame')).toBeInTheDocument();
    expect(screen.queryByText('Loading chat history')).not.toBeInTheDocument();
    /* The provider is in place with no chat (STO-25 E2b): no session, so no turn host. */
    expect(screen.getByTestId('active-chat-provider').dataset['chatId']).toBeUndefined();
    expect(screen.queryByTestId('chat-turn-host')).not.toBeInTheDocument();
    expect(screen.queryByTestId('session-gate-fallback')).not.toBeInTheDocument();
    mockState.current = buildState({ value: { ready: { operation: 'idle' } }, focusedChatId: 'discovered-chat' });
    rerender(
      <ChatInterfaceSessionGate fallback={<div data-testid='session-gate-fallback' />}>
        <div data-testid='model-pane'>Model controls</div>
        <ChatHistoryGate>
          <div data-testid='chat-pane-child'>Chat history</div>
        </ChatHistoryGate>
      </ChatInterfaceSessionGate>,
    );
    expect(screen.getByTestId('active-chat-provider').dataset['chatId']).toBe('discovered-chat');
    expect(screen.getByTestId('model-pane')).toBeInTheDocument();
    expect(screen.getByTestId('chat-pane-child')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-lane-frame')).not.toBeInTheDocument();
  });

  it('mounts <ActiveChatProvider> with the focused chat id when one is set', () => {
    mockState.current = buildState({
      value: { ready: { operation: 'idle' } },
      focusedChatId: 'chat-123',
    });

    render(
      <ChatInterfaceSessionGate fallback={<div data-testid='session-gate-fallback' />}>
        <div data-testid='session-gate-child'>editor content</div>
      </ChatInterfaceSessionGate>,
    );

    const provider = screen.getByTestId('active-chat-provider');
    expect(provider.dataset['chatId']).toBe('chat-123');
    expect(screen.getByTestId('session-gate-child')).toBeDefined();
    expect(screen.queryByTestId('session-gate-fallback')).toBeNull();
    /* One turn host per chat, inside the provider: it is what owns the chat's
     * agent-host binding and its bodyless body factory (C1). */
    expect(screen.getAllByTestId('chat-turn-host')).toHaveLength(1);
    expect(provider.contains(screen.getByTestId('chat-turn-host'))).toBe(true);
  });

  it('renders the fallback when focusedChatId has never been set', () => {
    mockState.current = buildState({
      value: { loading: 'hydrating' },
      focusedChatId: undefined,
    });

    render(
      <ChatInterfaceSessionGate fallback={<div data-testid='session-gate-fallback' />}>
        <div data-testid='session-gate-child'>editor content</div>
      </ChatInterfaceSessionGate>,
    );

    expect(screen.getByTestId('session-gate-fallback')).toBeDefined();
    expect(screen.getByTestId('active-chat-provider').dataset['chatId']).toBeUndefined();
    expect(screen.queryByTestId('chat-turn-host')).toBeNull();
    expect(screen.queryByTestId('session-gate-child')).toBeNull();
  });

  it('keeps the previous chatId mounted across a transient focusedChatId=undefined window', () => {
    mockState.current = buildState({
      value: { ready: { operation: 'idle' } },
      focusedChatId: 'chat-123',
    });

    const { rerender } = render(
      <ChatInterfaceSessionGate fallback={<div data-testid='session-gate-fallback' />}>
        <div data-testid='session-gate-child'>editor content</div>
      </ChatInterfaceSessionGate>,
    );

    expect(screen.getByTestId('active-chat-provider').dataset['chatId']).toBe('chat-123');

    // Simulate the runtime ensure window: focusedChatId is briefly undefined.
    mockState.current = buildState({
      value: { ready: { operation: 'ensuringFocusedChat' } },
      focusedChatId: undefined,
    });

    rerender(
      <ChatInterfaceSessionGate fallback={<div data-testid='session-gate-fallback' />}>
        <div data-testid='session-gate-child'>editor content</div>
      </ChatInterfaceSessionGate>,
    );

    // Provider stays mounted with the previous chatId — no Allotment/viewer remount.
    expect(screen.getByTestId('active-chat-provider').dataset['chatId']).toBe('chat-123');
    expect(screen.getByTestId('session-gate-child')).toBeDefined();
    expect(screen.queryByTestId('session-gate-fallback')).toBeNull();
  });

  it('updates the provider chatId when focusedChatId flips to a new string', () => {
    mockState.current = buildState({
      value: { ready: { operation: 'idle' } },
      focusedChatId: 'chat-123',
    });

    const { rerender } = render(
      <ChatInterfaceSessionGate fallback={<div data-testid='session-gate-fallback' />}>
        <div data-testid='session-gate-child'>editor content</div>
      </ChatInterfaceSessionGate>,
    );

    expect(screen.getByTestId('active-chat-provider').dataset['chatId']).toBe('chat-123');

    mockState.current = buildState({
      value: { ready: { operation: 'idle' } },
      focusedChatId: 'chat-456',
    });

    rerender(
      <ChatInterfaceSessionGate fallback={<div data-testid='session-gate-fallback' />}>
        <div data-testid='session-gate-child'>editor content</div>
      </ChatInterfaceSessionGate>,
    );

    expect(screen.getByTestId('active-chat-provider').dataset['chatId']).toBe('chat-456');
  });

  /* A suspension in the layout waits below the provider and the turn host, which own the session's lifetime: a
   * boundary above them would hide them and release the session (docs/research/phone-open-chat-session-restart.md). */
  it('should wait for a suspended child inside the provider, with the turn host kept and the fallback in its place', () => {
    mockState.current = buildState({ value: { ready: { operation: 'idle' } }, focusedChatId: 'chat-123' });
    const never = new Promise<never>(() => {
      // Never settles: the child stays suspended.
    });
    function SuspendedChild(): never {
      // oxlint-disable-next-line @typescript-eslint/only-throw-error -- Suspense protocol.
      throw never;
    }

    render(
      <ChatInterfaceSessionGate fallback={<div data-testid='session-gate-fallback' />}>
        <div data-testid='session-gate-child'>editor content</div>
        <SuspendedChild />
      </ChatInterfaceSessionGate>,
    );

    const provider = screen.getByTestId('active-chat-provider');
    expect(provider.contains(screen.getByTestId('chat-turn-host'))).toBe(true);
    expect(provider.contains(screen.getByTestId('session-gate-fallback'))).toBe(true);
    expect(screen.queryByTestId('session-gate-child')).toBeNull();
  });
});
