import '#styles/global.css';
import { useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { MyUIMessage } from '@taucad/chat';
import { admitToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { buildTurnGroups } from '#routes/w.$workspace.$project/chat-turn-groups.js';
import { initialChatProjection, reduceChatProjection, selectTranscript } from '#machines/chat-projection.logic.js';
import { lifecycleRow, logRow } from '#machines/chat-projection.fixture.js';

/**
 * One chat's session as the lane reads it: its transcript, the load state the session reports (I21: A12 adds it to
 * the store), and the task-list file that the chat's tray reads. The row publishes through the session's
 * subscription, so a resolved load commits as the store's would.
 */
type MockChatSession = {
  readonly messages: readonly MyUIMessage[];
  readonly transcript: 'loading' | 'loaded' | 'empty';
};
const chatSession: { current: MockChatSession } = {
  current: { messages: [], transcript: 'loading' },
};
const chatSessionListeners = new Set<() => void>();
let chatSessionVersion = 0;
const subscribeChatSession = (listener: () => void): (() => void) => {
  chatSessionListeners.add(listener);
  return () => {
    chatSessionListeners.delete(listener);
  };
};
const publishChatSession = (next: MockChatSession): void => {
  chatSession.current = next;
  chatSessionVersion += 1;
  for (const listener of chatSessionListeners) {
    listener();
  }
};
const readChatSession = (): MockChatSession => {
  useSyncExternalStore(subscribeChatSession, () => chatSessionVersion);
  return chatSession.current;
};

vi.doMock('#hooks/use-file-manager.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useOptionalFileManager: () => undefined,
  useFileManager: () => ({ treeService: undefined }),
}));
vi.doMock('#hooks/use-theme.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTheme: () => ({ theme: 'light' }),
}));
vi.doMock('@taucad/files-ui/components/files/file-link', () => ({
  FileLink: ({ children }: { readonly children: React.ReactNode }) => <span>{children}</span>,
}));
// The chat lane's own seams.
vi.doMock('react-router', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useLocation: () => ({ key: 'default', search: '', state: undefined }),
}));
vi.doMock('#hooks/use-search-parameter.js', () => ({ useSearchParameter: () => [false, vi.fn()] }));
vi.doMock('#hooks/use-chat.js', () => ({
  useChatSelector: (selector: (state: unknown) => unknown) => {
    const { messages, transcript } = readChatSession();
    return selector({
      messages,
      messageOrder: messages.map((message) => message.id),
      // Each message's boundary (ring 2) is keyed by its object.
      messagesById: new Map(messages.map((message) => [message.id, message])),
      turnGroups: buildTurnGroups(messages),
      agentInvocations: '',
      transcript,
    });
  },
  useChatContext: () => ({ activeChatId: 'chat_tray', persistenceActorRef: undefined }),
}));
vi.doMock('#chat-clients/use-cad-chat-client.js', () => ({
  useCadChatClient: () => ({ submit: vi.fn(), steerOrSubmit: vi.fn() }),
}));
vi.doMock('#hooks/use-chat-records.js', () => ({ useChatRecords: () => ({ chats: [] }) }));
vi.doMock('#hooks/use-project.js', () => ({ useProject: () => ({ projectId: 'project_tray' }) }));
vi.doMock('#hooks/use-skills-catalog.js', () => ({
  useSkillsCatalog: () => [],
  skillMetadataToSlashCommand: (skill: unknown) => skill,
  useSkillsCatalogState: () => ({ commands: [], prompt: [], status: 'ready', retry: () => undefined }),
}));
vi.doMock('#routes/w.$workspace.$project/archived-chats.js', () => ({ ArchivedChats: () => null }));
vi.doMock('#routes/w.$workspace.$project/chat-title-bar.js', () => ({
  ChatTitleBar: ({ closeButton }: { readonly closeButton?: React.ReactNode }) => <span>{closeButton}</span>,
}));
vi.doMock('#routes/w.$workspace.$project/chat-message.js', () => ({
  ChatMessage: ({ messageId }: { readonly messageId: string }) => <p className='px-3 py-2 text-sm'>{messageId}</p>,
}));
vi.doMock('#routes/w.$workspace.$project/chat-revision-marker.js', () => ({ ChatRevisionMarker: () => null }));
vi.doMock('#routes/w.$workspace.$project/chat-error.js', () => ({
  ChatError: () => null,
  // The lane's failure region adds no box of its own: the row measures the trays.
  ChatErrorAnnouncement: ({ children }: { readonly children: ReactNode }): ReactNode => children,
}));
// The zero-balance note has its own suite and reads the account's plan; the row measures the trays.
vi.doMock('#components/chat/chat-credits-notice.js', () => ({ ChatCreditsNotice: () => null }));
// A settled chat has no activity cue; the row measures the trays, not the activity line.
vi.doMock('#routes/w.$workspace.$project/chat-message-planning.js', () => ({ ChatMessagePlanning: () => null }));
vi.doMock('#components/chat/chat-message-queue.js', () => ({ ChatMessageQueue: () => null }));
vi.doMock('#components/chat/chat-question-queue.js', () => ({ ChatQuestionQueue: () => null }));
vi.doMock('#components/chat/chat-questions-context.js', () => ({
  ChatQuestionsProvider: ({ children }: { readonly children: React.ReactNode }) => (
    <div className='contents'>{children}</div>
  ),
}));
vi.doMock('@taucad/chat-ui/components/at-reference-context', () => ({
  AtReferenceProvider: ({ children }: { readonly children: React.ReactNode }) => (
    <div className='contents'>{children}</div>
  ),
}));
vi.doMock('@taucad/project-workspace/components/scroll-down-button', () => ({ ScrollDownButton: () => null }));
vi.doMock('@taucad/ui/components/keyboard', () => ({
  useKeybinding: () => ({ formattedKeyCombination: 'Ctrl+C' }),
}));
// The textarea's own height does not change with the transcript; a fixed stand-in keeps the row on the trays.
vi.doMock('#components/chat/chat-textarea.js', () => ({
  ChatTextarea: () => <div data-testid='chat-textarea' className='h-20 rounded-2xl border' />,
}));
// The lane as the project route lays it out: a fixed-height column the transcript fills above the composer.
vi.doMock('#components/ui/floating-panel.js', () => ({
  FloatingPanel: ({ children }: { readonly children: React.ReactNode }) => (
    <div className='flex h-[640px] w-[400px] flex-col'>{children}</div>
  ),
  FloatingPanelClose: ({ label }: { readonly label?: string }) => <button type='button' aria-label={label} />,
  FloatingPanelContent: ({
    children,
    className,
  }: {
    readonly children: React.ReactNode;
    readonly className?: string;
  }) => <div className={`flex flex-1 flex-col ${className ?? ''}`}>{children}</div>,
  FloatingPanelContentHeader: ({ children }: { readonly children: React.ReactNode }) => <div>{children}</div>,
  FloatingPanelErrorContent: () => null,
}));
const { ChatMessageToolExternal } = await import('#routes/w.$workspace.$project/chat-message-tool-external.js');
const { ChatHistory } = await import('#routes/w.$workspace.$project/chat-history.js');

afterEach(cleanup);

it('should disclose recovered filenames and real highlighted diffs in a browser', async () => {
  const paths = ['main.cs', 'main.geospec.ts'];
  const rows = [lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')];
  for (const [index, path] of paths.entries()) {
    const content = [{ type: 'diff', path, oldText: 'before\n', newText: `recovered_${String(index)}\n` }];
    const identity = {
      toolCallId: `call-${String(index)}`,
      toolName: 'applyPatch',
      metadata: { tauInternal: { kind: 'external-tool', origin: 'external' } },
    };
    const call = { toolCallId: `vendor-${String(index)}`, kind: 'edit', content };
    rows.push(
      logRow(rows.length, {
        type: 'message.appended',
        message: {
          ...identity,
          id: `in-${String(index)}`,
          role: 'tool-input',
          content: {},
          call: { ...call, status: 'pending' },
        },
      }),
    );
    rows.push(
      logRow(rows.length, {
        type: 'message.appended',
        message: {
          ...identity,
          id: `out-${String(index)}`,
          role: 'tool-output',
          content,
          call: { ...call, status: 'completed' },
          isError: false,
        },
      }),
    );
  }
  rows.push(lifecycleRow(rows.length, 'completed'));
  const projection = reduceChatProjection(initialChatProjection, {
    type: 'batch',
    answer: { status: 'batch', cursor: 0, nextCursor: rows.length, endCursor: rows.length, events: rows },
  }).state;
  const messages = selectTranscript(projection);
  const tools = messages.flatMap((message) => message.parts).filter((part) => part.type === 'dynamic-tool');
  expect(tools).toHaveLength(2);
  await page.viewport(640, 500);
  render(
    <TooltipProvider>
      <section aria-label='Recovered edits'>
        {tools.map((part) => {
          /* Mounted as the transcript mounts it: through the gate's admitted part. */
          const { rendering } = admitToolPart(part);
          return rendering?.kind === 'dynamic' ? (
            <ChatMessageToolExternal key={part.toolCallId} part={rendering.part} />
          ) : undefined;
        })}
      </section>
    </TooltipProvider>,
  );
  const disclose = async (index: number, path: string): Promise<void> => {
    const header = page.getByRole('button', { name: new RegExp(path.replaceAll('.', String.raw`\.`), 'u') });
    await expect.element(header).toHaveAttribute('aria-expanded', 'false');
    await header.click();
    await expect.element(page.getByRole('region', { name: `Edited ${path}` })).toBeVisible();
    expect(await screen.findByText(`recovered_${String(index)}`)).toBeVisible();
  };
  await disclose(0, 'main.cs');
  await disclose(1, 'main.geospec.ts');
  await page.screenshot({
    element: screen.getByRole('region', { name: 'Recovered edits' }),
    path: '../../../../../out/research/acp-file-write-chat-history/browser/recovered-edits.png',
  });
});

const history: readonly MyUIMessage[] = [
  { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'A 30 mm cylinder' }] },
  { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Done.' }] },
];

type LaneLayout = { readonly composer: number; readonly composerTop: number; readonly history: number };

/** The composer region's height and top edge, and the transcript region's height, in CSS pixels. */
const readLaneLayout = (): LaneLayout => {
  const composer = screen.getByRole('region', { name: 'Chat composer' }).getBoundingClientRect();
  const history = screen.getByRole('region', { name: 'Chat history' }).getBoundingClientRect();
  return { composer: composer.height, composerTop: composer.top, history: history.height };
};

describe('chat composer across the transcript load', () => {
  it('keeps the composer region height when the transcript resolves (U10)', async () => {
    await page.viewport(1024, 800);
    publishChatSession({ messages: [], transcript: 'loading' });
    render(
      <TooltipProvider>
        <ChatHistory />
      </TooltipProvider>,
    );
    const before = readLaneLayout();
    act(() => {
      publishChatSession({ messages: history, transcript: 'loaded' });
    });
    await expect.element(page.getByText('u1')).toBeVisible();
    const after = readLaneLayout();

    expect(after.composer).toBe(before.composer);
    expect(after.composerTop).toBe(before.composerTop);
    expect(after.history).toBe(before.history);
    // The region is the textarea alone: no tray above the composer holds the tasks (chat task card blueprint, D7).
    const textarea = screen.getByTestId('chat-textarea').getBoundingClientRect();
    expect(after.composer).toBe(textarea.height);
    expect(textarea.bottom).toBeLessThanOrEqual(after.composerTop + after.composer);
  });
});

describe('transcript shape while the transcript loads', () => {
  /* Staging QA on an iPhone 13 (viewport 390 x 664): the chat sheet's surface spans y 341 to 620, its composer 566 to
   * 612. The transcript's bars ran past the feed's foot: one crossed the composer's top edge and one sat behind it.
   * Clipping hid only part of a bar, so a bar is measured as drawn (its own box, as `checkVisibility` sees it): every
   * bar in the feed's box ends above the composer, and one that does not fit is outside that box altogether. */
  it('draws every bar whole above the composer in the phone sheet', async () => {
    await page.viewport(390, 664);
    publishChatSession({ messages: [], transcript: 'loading' });
    render(
      <TooltipProvider>
        {/* The live sheet's surface at half: fixed at the detent, the sheet's height less its grabber and the nav. */}
        <section
          data-slot='mobile-surface'
          className='flex flex-col overflow-hidden'
          style={{ position: 'fixed', top: 341, left: 0, width: 390, height: 279 }}
        >
          <div className='relative flex h-full flex-1 flex-col'>
            <ChatHistory />
          </div>
        </section>
      </TooltipProvider>,
    );

    const composer = screen.getByRole('region', { name: 'Chat composer' }).getBoundingClientRect();
    expect(Math.round(composer.bottom)).toBeLessThanOrEqual(620);
    const shape = document.querySelector<HTMLElement>('[data-slot="transcript-shape"]');
    const feed = (shape ?? document.querySelector<HTMLElement>('[data-slot="project-wait"]'))!.getBoundingClientRect();
    const bars = [
      ...document.querySelectorAll<HTMLElement>('[data-slot="project-wait-skeleton"] [data-slot="skeleton"]'),
    ]
      .map((bar) => bar.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0);
    const inFeed = bars.filter((box) => box.left < feed.right && box.right > feed.left);
    /* The request card at least is drawn. */
    expect(inFeed.length).toBeGreaterThan(0);
    for (const box of inFeed) {
      expect(box.bottom).toBeLessThanOrEqual(composer.top);
      expect(box.bottom).toBeLessThanOrEqual(feed.bottom);
    }
  });
});
