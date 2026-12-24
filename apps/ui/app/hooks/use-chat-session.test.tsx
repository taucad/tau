// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/naming-convention -- mocks keep the environment's `ENV`/`TAU_API_URL` and the AI SDK's own export names verbatim. */
import type { ChatId } from '@taucad/project-core/chat-id';
import { testChatId } from '#services/agent-ids.fixture.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, renderHook } from '@testing-library/react';
import type { ComponentType, ReactNode } from 'react';
import { Activity, StrictMode, Suspense, lazy, useEffect, useLayoutEffect, useState } from 'react';
import type { ChatSession, ChatSessionStore } from '#services/chat-session-store.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const projB = routeKeyFixture('proj_b');
const projA = routeKeyFixture('proj_a');

const harness = vi.hoisted(() => ({
  projectManager: {
    getChat: vi.fn().mockResolvedValue(undefined),
    patchChat: vi.fn().mockResolvedValue(undefined),
    touchChatRecency: vi.fn().mockResolvedValue(undefined),
    consumeChatStartupRequest: vi.fn().mockResolvedValue(undefined),
    commitCancelledDraftRestore: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('ai', () => ({
  // oxlint-disable-next-line typescript-eslint/no-extraneous-class -- mock requires a `new`able value
  DefaultChatTransport: class {},
  lastAssistantMessageIsCompleteWithApprovalResponses: vi.fn(() => false),
}));

vi.mock('#environment.config.js', () => ({
  ENV: { TAU_API_URL: 'http://test.local' },
}));

vi.mock('#machines/inspector.js', () => ({
  inspect: undefined,
}));

vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => harness.projectManager,
}));

vi.mock('#hooks/use-file-manager.js', () => ({
  useFileManager: () => ({ client: {} }),
}));

/* The session gate's own doubles (T2): an editor whose focused chat is `chat_a`, and the provider as it is, over this
 * suite's real hook and store, with its session in a context instead of the composer contract. */
const gate = vi.hoisted(() => {
  const state = {
    context: { focusedChatId: 'chat_a', status: {} },
    matches: (target: unknown) => target === 'ready',
  };
  return {
    editorRef: {
      send: (): void => undefined,
      getSnapshot: () => state,
      subscribe: () => ({ unsubscribe: (): void => undefined }),
    },
  };
});
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ routeKey: 'proj_a', editorRef: gate.editorRef }),
}));
vi.mock('#chat-clients/chat-turn-host.js', () => ({ ChatTurnHost: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-sign-in-return.js', () => ({ ChatSignInReturn: () => null }));
/* The chat's shared agent configuration is the composer's concern; the gate only mounts it. */
vi.mock('#components/chat/use-composer-agent.js', async () => ({
  ComposerAgentProvider: ({ children }: { readonly children: React.ReactNode }): React.ReactNode => children,
}));
vi.mock('#hooks/active-chat-provider.js', async () => {
  const { createContext, useContext } = await import('react');
  const { useChatSession: useSession } = await import('#hooks/use-chat-session.js');
  const sessionContext = createContext<ChatSession | undefined>(undefined);
  return {
    /* `ActiveChatProvider`'s own rule: nothing until the session is acquired, then the children with it. */
    ActiveChatProvider({
      children,
      chatId,
      projectId,
    }: {
      readonly children: ReactNode;
      readonly chatId: ChatId;
      readonly projectId: WorkingCopyId;
    }) {
      const session = useSession(chatId, projectId);
      return session === undefined ? undefined : (
        <sessionContext.Provider value={session}>{children}</sessionContext.Provider>
      );
    },
    useGateSession: () => useContext(sessionContext)!,
  };
});

const { useChatSessionStore } = await import('#hooks/chat-session-store-provider.js');
/* The pre-A2 mirror over the mocked project and file managers; production's store is the runtime's. */
const { MirroredChatSessionStoreProvider: ChatSessionStoreProvider } =
  await import('#hooks/chat-session-store.fixture.js');
const { useChatSession, useChatSessionSnapshot } = await import('#hooks/use-chat-session.js');
const { lifecycleRow, logRow, publishLogRows, runningRows } = await import('#machines/chat-projection.fixture.js');
const { ChatInterfaceSessionGate } = await import('#routes/w.$workspace.$project/focused-chat-gate.js');
const { useGateSession } = (await import('#hooks/active-chat-provider.js')) as unknown as {
  useGateSession: () => ChatSession;
};

function createWrapper() {
  return function Wrapper({ children }: { readonly children: ReactNode }) {
    return <ChatSessionStoreProvider>{children}</ChatSessionStoreProvider>;
  };
}

describe('useChatSession', () => {
  beforeEach(() => {
    harness.projectManager.getChat.mockReset().mockResolvedValue(undefined);
    harness.projectManager.patchChat.mockReset().mockResolvedValue(undefined);
    harness.projectManager.touchChatRecency.mockReset().mockResolvedValue(undefined);
    harness.projectManager.consumeChatStartupRequest.mockReset().mockResolvedValue(undefined);
    harness.projectManager.commitCancelledDraftRestore.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('acquires a session on mount and releases on unmount', () => {
    const wrapper = createWrapper();
    const captured: { store?: ChatSessionStore } = {};

    function Inner() {
      captured.store = useChatSessionStore();
      useChatSession(testChatId('chat_a'), projA);
      return null;
    }

    const { unmount } = render(
      <ChatSessionStoreProvider>
        <Inner />
      </ChatSessionStoreProvider>,
    );

    expect(captured.store!.get(testChatId('chat_a'))).toBeDefined();
    unmount();
    expect(captured.store!.get(testChatId('chat_a'))).toBeUndefined();
    void wrapper;
  });

  it('shares a single session across two consumer hooks', () => {
    let storeRef: ChatSessionStore | undefined;
    function ProbeStore() {
      storeRef = useChatSessionStore();
      return null;
    }
    function ProbeSession() {
      useChatSession(testChatId('chat_a'), projA);
      return null;
    }

    const { rerender } = render(
      <ChatSessionStoreProvider>
        <ProbeStore />
        <ProbeSession />
        <ProbeSession />
      </ChatSessionStoreProvider>,
    );

    const first = storeRef!.get(testChatId('chat_a'));
    expect(first).toBeDefined();
    rerender(
      <ChatSessionStoreProvider>
        <ProbeStore />
        <ProbeSession />
        <ProbeSession />
      </ChatSessionStoreProvider>,
    );
    expect(storeRef!.get(testChatId('chat_a'))).toBe(first);
  });

  it('keeps the session live until the last consumer unmounts', () => {
    let storeRef: ChatSessionStore | undefined;
    function ProbeStore() {
      storeRef = useChatSessionStore();
      return null;
    }
    function ProbeSession() {
      useChatSession(testChatId('chat_a'), projA);
      return null;
    }

    function Container() {
      const [showSecond, setShowSecond] = useState(true);
      useEffect(() => {
        // Expose a way to flip via test event. The onClick handler below.
      }, []);
      return (
        <ChatSessionStoreProvider>
          <ProbeStore />
          <ProbeSession />
          {showSecond ? <ProbeSession /> : null}
          <button
            type='button'
            data-testid='toggle'
            onClick={() => {
              setShowSecond(false);
            }}
          >
            toggle
          </button>
        </ChatSessionStoreProvider>
      );
    }

    const { getByTestId } = render(<Container />);
    const sessionBefore = storeRef!.get(testChatId('chat_a'));
    expect(sessionBefore).toBeDefined();

    act(() => {
      getByTestId('toggle').click();
    });

    expect(storeRef!.get(testChatId('chat_a'))).toBe(sessionBefore);
  });

  it('returns the session record', () => {
    const { result } = renderHook(() => useChatSession(testChatId('chat_a'), projA), { wrapper: createWrapper() });
    expect(result.current?.chatId).toBe('chat_a');
    expect(result.current?.persistenceActorRef).toBeDefined();
    expect(result.current?.draftActorRef).toBeDefined();
  });

  it('should not expose the previous project session during a project switch', () => {
    const seen: Array<{ projectId: WorkingCopyId; chatId: string | undefined }> = [];
    const { result, rerender } = renderHook(
      ({ chatId, projectId }) => {
        const session = useChatSession(chatId, projectId);
        seen.push({ projectId, chatId: session?.chatId });
        return session;
      },
      { wrapper: createWrapper(), initialProps: { chatId: testChatId('chat_a'), projectId: projA } },
    );
    rerender({ chatId: testChatId('chat_b'), projectId: projB });
    expect(result.current?.chatId).toBe('chat_b');
    expect(seen).not.toContainEqual({ projectId: 'proj_b', chatId: 'chat_a' });
  });

  it('survives strict-mode-style mount/unmount/mount cycles without losing the session', () => {
    let storeRef: ChatSessionStore | undefined;
    function ProbeStore() {
      storeRef = useChatSessionStore();
      return null;
    }
    function ProbeSession() {
      useChatSession(testChatId('chat_a'), projA);
      return null;
    }

    const tree = (
      <ChatSessionStoreProvider>
        <ProbeStore />
        <ProbeSession />
      </ChatSessionStoreProvider>
    );

    const { rerender, unmount } = render(tree);
    const first = storeRef!.get(testChatId('chat_a'));
    expect(first).toBeDefined();

    rerender(tree);
    expect(storeRef!.get(testChatId('chat_a'))).toBe(first);

    unmount();
    expect(storeRef!.get(testChatId('chat_a'))).toBeUndefined();
  });
  it('leaks no view reference from a render that never commits', () => {
    let storeRef: ChatSessionStore | undefined;
    function ProbeStore() {
      storeRef = useChatSessionStore();
      return null;
    }
    const never = new Promise<never>(() => {
      // Never settles: the render stays abandoned.
    });
    function AbandonedSession(): never {
      useChatSession(testChatId('chat_a'), projA);
      // oxlint-disable-next-line @typescript-eslint/only-throw-error -- Suspense protocol: the render is abandoned.
      throw never;
    }

    const { unmount } = render(
      <StrictMode>
        <ChatSessionStoreProvider>
          <ProbeStore />
          <Suspense fallback={null}>
            <AbandonedSession />
          </Suspense>
        </ChatSessionStoreProvider>
      </StrictMode>,
    );
    unmount();
    // A render React throws away holds no view reference (PV-A11).
    expect(storeRef!.get(testChatId('chat_a'))).toBeUndefined();
  });

  /* T3 (phone open, R2): a hidden view's cleanup released the session's last view and the store disposed it. Shown again,
   * the hook re-acquires the same chat and must serve the store's live session at once: the chat-switch path waited for
   * the new session's persistence load, serving the disposed one until it settled. */
  it('should serve the live session as soon as a hidden view shows again, without waiting for its load', async () => {
    const captured: { store?: ChatSessionStore; session?: ChatSession } = {};
    function Probe() {
      captured.store = useChatSessionStore();
      captured.session = useChatSession(testChatId('chat_a'), projA);
      return null;
    }
    const tree = (mode: 'visible' | 'hidden') => (
      <ChatSessionStoreProvider>
        <Activity mode={mode}>
          <Probe />
        </Activity>
      </ChatSessionStoreProvider>
    );

    const view = render(tree('visible'));
    const first = captured.session;
    expect(first).toBe(captured.store!.get(testChatId('chat_a')));
    // The chat's record never answers from here on: its persistence load stays open.
    harness.projectManager.getChat.mockReturnValue(
      new Promise(() => {
        // Never settles.
      }),
    );

    view.rerender(tree('hidden'));
    expect(captured.store!.get(testChatId('chat_a'))).toBeUndefined();
    view.rerender(tree('visible'));
    await act(async () => {
      await Promise.resolve();
    });

    const live = captured.store!.get(testChatId('chat_a'));
    expect(live).toBeDefined();
    expect(live).not.toBe(first);
    expect(captured.session).toBe(live);
    view.unmount();
  });

  /* T2 (phone open, R1(b)): the phone layout's children rendered a resource the page had not loaded yet (the docks'
   * stylesheet) in the update that first drew them, after the session was acquired. The boundary above the gate hid the
   * provider, its cleanup disposed the session, and the reveal handed the composer the disposed session. The gate's own
   * boundary below the provider keeps the session through any such suspension. */
  it('should keep the session when its layout first suspends after acquisition under the session gate', async () => {
    const captured: { store?: ChatSessionStore; acquired: ChatSession[] } = { acquired: [] };
    const seen: string[] = [];
    function ProbeStore() {
      const store = useChatSessionStore();
      if (captured.store !== store) {
        captured.store = store;
        const acquire = store.acquire.bind(store);
        vi.spyOn(store, 'acquire').mockImplementation((chatId, projectId) => {
          const session = acquire(chatId, projectId);
          if (!captured.acquired.includes(session)) {
            captured.acquired.push(session);
          }
          return session;
        });
      }
      return null;
    }
    function Composer() {
      const session = useGateSession();
      // The composer's adoption point: a stopped draft actor is a disposed session's.
      useLayoutEffect(() => {
        seen.push(session.draftActorRef.getSnapshot().status);
      }, [session]);
      return <p>Composer</p>;
    }
    const chunk = Promise.withResolvers<{ default: ComponentType }>();
    const LateChunk = lazy(async () => chunk.promise);

    const view = render(
      <ChatSessionStoreProvider>
        <ProbeStore />
        <Suspense fallback={<p>Layout opening</p>}>
          <ChatInterfaceSessionGate fallback={<p>Session opening</p>}>
            <Composer />
            <LateChunk />
          </ChatInterfaceSessionGate>
        </Suspense>
      </ChatSessionStoreProvider>,
    );
    await act(async () => {
      chunk.resolve({ default: () => undefined });
      await chunk.promise;
    });

    expect(view.getByText('Composer')).toBeDefined();
    expect(seen).not.toContain('stopped');
    expect(captured.acquired).toHaveLength(1);
    expect(captured.store!.get(testChatId('chat_a'))).toBe(captured.acquired[0]);
    view.unmount();
  });

  it('releases nothing it did not acquire under StrictMode', () => {
    let storeRef: ChatSessionStore | undefined;
    function ProbeStore() {
      storeRef = useChatSessionStore();
      return null;
    }
    function ProbeSession() {
      useChatSession(testChatId('chat_a'), projA);
      return null;
    }

    const { unmount } = render(
      <StrictMode>
        <ChatSessionStoreProvider>
          <ProbeStore />
          <ProbeSession />
        </ChatSessionStoreProvider>
      </StrictMode>,
    );
    expect(storeRef!.get(testChatId('chat_a'))).toBeDefined();

    unmount();
    // An abandoned StrictMode render holds no view reference (PV-A11).
    expect(storeRef!.get(testChatId('chat_a'))).toBeUndefined();
  });
});

describe('useChatSessionSnapshot', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('re-renders when the chat transcript changes', () => {
    let renderCount = 0;
    const captured: { store?: ChatSessionStore; session?: unknown } = {};
    const { result } = renderHook(
      () => {
        renderCount += 1;
        captured.session = useChatSession(testChatId('chat_a'), projA);
        captured.store = useChatSessionStore();
        return useChatSessionSnapshot(testChatId('chat_a'), (session) => session?.messages);
      },
      { wrapper: createWrapper() },
    );

    const initialRenders = renderCount;
    const initialSession = captured.session;
    expect(result.current).toEqual([]);

    act(() => {
      publishLogRows(captured.store!, testChatId('chat_a'), [
        lifecycleRow(0, 'admitted'),
        logRow(1, { type: 'message.appended', message: { id: 'msg_1', role: 'user', content: 'Hello' } }),
        lifecycleRow(2, 'completed'),
      ]);
    });

    expect(renderCount).toBeGreaterThan(initialRenders);
    expect(result.current?.map((message) => message.id)).toContain('msg_1');
    // The session was not recreated.
    expect(captured.session).toBe(initialSession);
  });

  it('should re-render when the chat status moves with its run phase', () => {
    const captured: { store?: ChatSessionStore } = {};
    const { result } = renderHook(
      () => {
        useChatSession(testChatId('chat_a'), projA);
        const store = useChatSessionStore();
        captured.store = store;
        return useChatSessionSnapshot(testChatId('chat_a'), () => store.getChatStatus(testChatId('chat_a')));
      },
      { wrapper: createWrapper() },
    );

    expect(result.current).toBe('ready');

    act(() => {
      publishLogRows(captured.store!, testChatId('chat_a'), runningRows());
    });

    expect(result.current).toBe('streaming');
  });

  it('does not wake snapshot subscribers from a different chatId', () => {
    let renderCountA = 0;

    function ProbeA() {
      renderCountA += 1;
      useChatSession(testChatId('chat_a'), projA);
      useChatSessionSnapshot(testChatId('chat_a'), (session) => session?.messages);
      return null;
    }

    const captured: { store?: ChatSessionStore } = {};
    function ProbeB() {
      useChatSession(testChatId('chat_b'), projA);
      captured.store = useChatSessionStore();
      return null;
    }

    render(
      <ChatSessionStoreProvider>
        <ProbeA />
        <ProbeB />
      </ChatSessionStoreProvider>,
    );

    const initial = renderCountA;
    act(() => {
      publishLogRows(captured.store!, testChatId('chat_b'), [
        lifecycleRow(0, 'admitted'),
        logRow(1, { type: 'message.appended', message: { id: 'msg_b', role: 'user', content: 'Hello' } }),
        lifecycleRow(2, 'completed'),
      ]);
    });
    expect(renderCountA).toBe(initial);
  });
});
