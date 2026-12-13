// @vitest-environment jsdom
/**
 * Composer renders per keystroke (editor-layout-performance R10).
 *
 * Typing re-renders the composer, because the editor shows the draft. The notices above the composer (where the agent
 * runs, a run on another device, a paused run's interrupt) show nothing of the draft, so a keystroke must not render
 * them: they render for their own state, which reaches them through the chat's context and store.
 */

import { act, render } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatTextarea } from '#components/chat/chat-textarea.js';

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const draft = {
    text: '',
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read: () => draft.text,
    type: (text: string) => {
      draft.text = text;
      for (const listener of listeners) {
        listener();
      }
    },
  };
  return {
    draft,
    renders: { editor: 0, placementNotice: 0, runElsewhereNotice: 0, approvalBanner: 0 },
  };
});

vi.mock('@xstate/react', () => ({
  useSelector: (actor: { getSnapshot: () => unknown } | undefined, selector: (state: unknown) => unknown) =>
    selector(actor?.getSnapshot()),
}));
/* The composer's logic reads the draft text from the draft actor; here, from a store a keystroke writes. */
vi.mock('#components/chat/chat-textarea-types.js', () => ({
  useChatTextareaLogic: () => ({
    inputText: useSyncExternalStore(mocks.draft.subscribe, mocks.draft.read),
    imageInputSupported: true,
    handleAddImage: vi.fn(),
    rejectUnsupportedImageInput: vi.fn(),
    focusInput: vi.fn(),
  }),
}));
vi.mock('#components/chat/chat-textarea-desktop.js', () => ({
  ChatTextareaDesktop: ({ inputText }: { readonly inputText: string }) => {
    mocks.renders.editor++;
    return <div>{inputText}</div>;
  },
}));
vi.mock('#components/chat/chat-placement-notice.js', () => ({
  ChatPlacementNotice: () => {
    mocks.renders.placementNotice++;
    return null;
  },
}));
vi.mock('#components/chat/chat-run-elsewhere-notice.js', () => ({
  ChatRunElsewhereNotice: () => {
    mocks.renders.runElsewhereNotice++;
    return null;
  },
}));
vi.mock('#components/chat/chat-approval-banner.js', () => ({
  ChatApprovalBanner: () => {
    mocks.renders.approvalBanner++;
    return null;
  },
}));
vi.mock('@taucad/ui/components/client-only', () => ({
  ClientOnly: ({ children }: { readonly children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@taucad/chat-ui/components/chat-textarea-skeleton', () => ({ ChatTextareaSkeleton: () => null }));
vi.mock('@taucad/chat-ui/components/chat-context-insertion', () => ({
  useChatContextInsertion: () => ({ registerContextReferenceInserter: vi.fn() }),
}));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({
    projectId: 'project',
    mainEntryPath: 'main.ts',
    geometryUnits: new Map(),
    viewGraphics: new Map(),
    viewRecords: new Map(),
    viewEntryPaths: new Map(),
    projectRef: { send: vi.fn() },
  }),
}));
vi.mock('#hooks/use-file-manager.js', () => ({ useFileManager: () => ({ treeService: undefined }) }));
vi.mock('#hooks/use-cloud-projects.js', () => ({ useTauCloudIntent: () => undefined }));
vi.mock('#hooks/use-chat-records.js', () => ({ useChatRecords: () => ({ chats: [] }) }));
vi.mock('#hooks/use-chat.js', () => ({
  useDraftActions: () => ({ setDraftText: vi.fn(), setEditDraftText: vi.fn() }),
}));
/* A chat session is in scope, so the main composer shows its notices. */
const composer = {
  session: { activeChatId: 'chat', activeChatKey: 'project/chat', composerRecordRef: undefined },
  execution: { execution: { kind: 'tau' } },
  runElsewhere: undefined,
  draftActorRef: { send: vi.fn(), getSnapshot: () => ({ status: 'active' }) },
};
vi.mock('#hooks/active-chat-provider.js', () => ({ useChatComposer: () => composer }));
vi.mock('#chat-clients/_internal/external-agent-prewarm.js', () => ({ prewarmExternalAgent: vi.fn() }));
vi.mock('#hooks/use-chat-session.js', () => ({ useChatSessionSnapshot: () => undefined }));
vi.mock('#providers/headless-image-provider.js', () => ({ useHeadlessImageService: () => ({ export: vi.fn() }) }));

describe('ChatTextarea renders per keystroke (R10)', () => {
  beforeEach(() => {
    mocks.draft.text = '';
    mocks.renders = { editor: 0, placementNotice: 0, runElsewhereNotice: 0, approvalBanner: 0 };
  });

  it('should render the editor for each keystroke and none of the notices above it', () => {
    const typed = 'make a hinge';
    render(<ChatTextarea mode='main' onSubmit={vi.fn()} />);
    const mounted = { ...mocks.renders };
    expect(mounted.placementNotice).toBeGreaterThan(0);
    expect(mounted.runElsewhereNotice).toBeGreaterThan(0);
    expect(mounted.approvalBanner).toBeGreaterThan(0);

    for (let index = 1; index <= typed.length; index++) {
      act(() => {
        mocks.draft.type(typed.slice(0, index));
      });
    }

    expect(mocks.renders).toEqual({
      editor: mounted.editor + typed.length,
      placementNotice: mounted.placementNotice,
      runElsewhereNotice: mounted.runElsewhereNotice,
      approvalBanner: mounted.approvalBanner,
    });
  });
});
