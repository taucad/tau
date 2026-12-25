// @vitest-environment jsdom
/**
 * The phone layout's open keeps its chat session (T1, docs/research/phone-open-chat-session-restart.md). The layout
 * renders here with the real session gate, `useChatSession` and `ChatSessionStore`; only the provider's composer
 * contract is a double. The viewer's dock renders the real docks' stylesheet, which this document has not loaded.
 */
import type { ChatId } from '@taucad/project-core/chat-id';
import { testChatId } from '#services/agent-ids.fixture.js';
import { act, render, screen } from '@testing-library/react';
import type { ComponentType, ReactNode } from 'react';
import { Suspense, lazy, useLayoutEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type { ChatSession, ChatSessionStore } from '#services/chat-session-store.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';

const harness = vi.hoisted(() => {
  const editorState = {
    context: { focusedChatId: 'chat-1', status: {} },
    matches: (target: unknown) => target === 'ready',
  };
  return {
    projectManager: {
      getChat: async (): Promise<undefined> => undefined,
      patchChat: async (): Promise<undefined> => undefined,
      touchChatRecency: async (): Promise<undefined> => undefined,
      consumeChatStartupRequest: async (): Promise<undefined> => undefined,
      commitCancelledDraftRestore: async (): Promise<undefined> => undefined,
    },
    editorRef: {
      send: (): void => undefined,
      getSnapshot: () => editorState,
      subscribe: () => ({ unsubscribe: (): void => undefined }),
    },
    /* Every draft actor status the viewer saw in a layout effect: a stopped one is a disposed session's. */
    seen: [] as string[],
    /* A chunk the viewer waits for after the session is acquired, when set. */
    ViewerChunk: undefined as ComponentType | undefined,
  };
});

vi.mock('ai', () => ({
  // oxlint-disable-next-line typescript-eslint/no-extraneous-class -- mock requires a `new`able value
  DefaultChatTransport: class {},
  lastAssistantMessageIsCompleteWithApprovalResponses: () => false,
}));
vi.mock('#machines/inspector.js', () => ({ inspect: undefined }));
/* The test transform serves the sheet's URL empty, which React does not load as a stylesheet: give it a real one. */
vi.mock('dockview-react/dist/styles/dockview.css?url', () => ({ default: '/assets/dockview.css' }));
vi.mock('#hooks/use-project-manager.js', () => ({ useProjectManager: () => harness.projectManager }));
vi.mock('#hooks/use-file-manager.js', () => ({ useFileManager: () => ({ client: {} }) }));
vi.mock('#routes/w.$workspace.$project/use-chat-interface-state.js', () => ({
  useChatInterfaceState: () => ({
    isEditorReady: true,
    isLayoutRestored: true,
    activeTab: 'viewer',
    handleTabChange: (): void => undefined,
    drawerOpen: false,
    handleDrawerChange: (): void => undefined,
    snapPoints: [0.5, 1],
    activeSnapPoint: 0.5,
    handleSnapChange: (): void => undefined,
  }),
}));
vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: () => true }));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ routeKey: 'project-1', viewRecords: new Map(), editorRef: harness.editorRef }),
}));
vi.mock('#hooks/use-sidebar-status.js', () => ({
  useProjectSidebarRow: () => ({ attention: 0, conflicted: false, settings: 0, failed: 0 }),
}));
vi.mock('#hooks/use-project-availability.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useModelAvailability: () => 'ready',
}));
vi.mock('#hooks/use-sessions.js', () => ({
  useSessions: () => ({
    getSnapshot: () => ({ context: { status: {} } }),
    subscribe: () => ({ unsubscribe: () => undefined }),
  }),
}));
vi.mock('#hooks/use-revision-status.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRevisionStatus: () => undefined,
  useRevisionClient: () => ({ send: (): void => undefined }),
}));
vi.mock('#flags/use-feature.js', () => ({ useFeature: () => false }));
vi.mock('#chat-clients/chat-turn-host.js', () => ({ ChatTurnHost: () => null }));
vi.mock('#chat-clients/debug-probes.js', () => ({ DebugProbes: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-sign-in-return.js', () => ({ ChatSignInReturn: () => null }));
/* The chat's shared agent configuration is the composer's concern; the gate only mounts it. */
vi.mock('#components/chat/use-composer-agent.js', async () => ({
  ComposerAgentProvider: ({ children }: { readonly children: React.ReactNode }): React.ReactNode => children,
}));
vi.mock('#hooks/active-chat-provider.js', async () => {
  const { createContext, useContext } = await import('react');
  const { useChatSession } = await import('#hooks/use-chat-session.js');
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
      const session = useChatSession(chatId, projectId);
      return session === undefined ? undefined : (
        <sessionContext.Provider value={session}>{children}</sessionContext.Provider>
      );
    },
    useGateSession: () => useContext(sessionContext)!,
  };
});
/* The viewer's dock as the phone layout draws it: its first render under the gate is the docks' stylesheet's. */
vi.mock('#routes/w.$workspace.$project/chat-viewer-dockview.js', async () => {
  const { DockviewStyles } = await import('#components/panes/dockview-styles.js');
  const { useGateSession } = (await import('#hooks/active-chat-provider.js')) as unknown as {
    useGateSession: () => ChatSession;
  };
  return {
    ViewerDockview: function ViewerDockview() {
      const session = useGateSession();
      useLayoutEffect(() => {
        harness.seen.push(session.draftActorRef.getSnapshot().status);
      }, [session]);
      return (
        <>
          <DockviewStyles />
          {harness.ViewerChunk === undefined ? null : <harness.ViewerChunk />}
          <p>Viewer</p>
        </>
      );
    },
  };
});
vi.mock('#routes/w.$workspace.$project/project-unavailable-overlay.js', () => ({
  ProjectUnavailableOverlay: () => null,
}));
vi.mock('#routes/w.$workspace.$project/project-manifest-issue-banner.js', () => ({
  ProjectManifestIssueBanner: () => null,
}));
vi.mock('#routes/w.$workspace.$project/project-held-copy-banner.js', () => ({ ProjectHeldCopyBanner: () => null }));
vi.mock('#routes/w.$workspace.$project/mobile-project-top-bar.js', () => ({ MobileProjectTopBar: () => null }));

const { ChatInterfaceMobile } = await import('#routes/w.$workspace.$project/chat-interface-mobile.js');
const { useChatSessionStore } = await import('#hooks/chat-session-store-provider.js');
const { MirroredChatSessionStoreProvider } = await import('#hooks/chat-session-store.fixture.js');
const { WorkspaceOpening } = await import('#routes/w.$workspace.$project/workspace-frame.js');

/** Answer every stylesheet and preload link React has inserted, as the network would, until none is left. */
async function loadLinkedSheets(): Promise<void> {
  const loaded = new Set<Element>();
  for (let round = 0; round < 40; round++) {
    // oxlint-disable-next-line no-await-in-loop -- each round lets React insert the link the last load allowed.
    await act(async () => {
      for (const link of document.querySelectorAll('link')) {
        if (!loaded.has(link)) {
          loaded.add(link);
          link.dispatchEvent(new Event('load'));
        }
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });
  }
}

/** Spy on the store's acquisitions, collecting each distinct session it hands out. */
function useAcquisitions(acquisitions: { current?: ChatSessionStore; acquired: ChatSession[] }): void {
  const current = useChatSessionStore();
  if (acquisitions.current !== current) {
    acquisitions.current = current;
    const acquire = current.acquire.bind(current);
    vi.spyOn(current, 'acquire').mockImplementation((chatId, projectId) => {
      const session = acquire(chatId, projectId);
      if (!acquisitions.acquired.includes(session)) {
        acquisitions.acquired.push(session);
      }
      return session;
    });
  }
}

function renderOpen(acquisitions: { current?: ChatSessionStore; acquired: ChatSession[] }): ReturnType<typeof render> {
  function ProbeStore() {
    useAcquisitions(acquisitions);
    return null;
  }
  return render(
    <TooltipProvider>
      <MirroredChatSessionStoreProvider>
        <ProbeStore />
        {/* `ChatInterface`'s boundary around the lazy layout, with its marker. */}
        <Suspense fallback={<WorkspaceOpening />}>
          <ChatInterfaceMobile />
        </Suspense>
      </MirroredChatSessionStoreProvider>
    </TooltipProvider>,
  );
}

beforeEach(() => {
  harness.seen = [];
  harness.ViewerChunk = undefined;
});

describe('ChatInterfaceMobile open', () => {
  /* T1: the docks' stylesheet first rendered under the session gate, in the update that drew the provider's children
   * after it acquired the session. The layout's boundary above the gate suspended again, its hide released the session's
   * last view and the store disposed it; the reveal handed the viewer the disposed session and a second one followed. */
  it('should create the focused chat’s session once and never dispose it while the docks’ stylesheet loads', async () => {
    const store: { current?: ChatSessionStore; acquired: ChatSession[] } = { acquired: [] };
    const view = renderOpen(store);
    await loadLinkedSheets();

    expect(await screen.findByText('Viewer')).toBeDefined();
    expect(harness.seen).not.toContain('stopped');
    expect(store.acquired).toHaveLength(1);
    expect(store.current!.get(testChatId('chat-1'))).toBe(store.acquired[0]);
    view.unmount();
  });

  /* R1(b), C10 and rule 20: a suspension in the layout after the session is acquired waits under the gate's own
   * boundary, below the provider. The session stays; the gate's marker is the one status in the tree; the workspace's
   * own node is not drawn, so the persistent frame (which gives way only to `[data-mobile-workspace=ready]`) and its
   * composer box (which leaves only when a composer adopts its input) stay over the lane. */
  it('should wait under the session gate, keeping the session, one status and the frame, when the layout suspends later', async () => {
    const store: { current?: ChatSessionStore; acquired: ChatSession[] } = { acquired: [] };
    const chunk = Promise.withResolvers<{ default: ComponentType }>();
    harness.ViewerChunk = lazy(async () => chunk.promise);
    const view = renderOpen(store);
    await loadLinkedSheets();

    expect(store.acquired).toHaveLength(1);
    expect(screen.getAllByRole('status')).toEqual([screen.getByTestId('workspace-opening')]);
    expect(document.querySelector('[data-mobile-workspace]')).toBeNull();

    await act(async () => {
      chunk.resolve({ default: () => undefined });
      await chunk.promise;
    });

    expect(await screen.findByText('Viewer')).toBeDefined();
    expect(screen.queryAllByRole('status')).toEqual([]);
    expect(harness.seen).not.toContain('stopped');
    expect(store.acquired).toHaveLength(1);
    expect(store.current!.get(testChatId('chat-1'))).toBe(store.acquired[0]);
    view.unmount();
  });
});
