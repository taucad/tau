import { projectIdSchema } from '@taucad/types';
import { createProjectListItemFixture } from '@taucad/project-library/runtime/project-library.fixture';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { ChatRecord } from '@taucad/chat/schemas';
import type { useChats } from '#hooks/use-chats.js';
import type { useChatRecords } from '#hooks/use-chat-records.js';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import type * as SidebarStatusModule from '#hooks/use-sidebar-status.js';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';

const cloudOpening = vi.hoisted(() => ({ pending: false, loadingChats: false }));
vi.mock('#hooks/use-cloud-projects.js', () => ({
  useTauCloudIntent: () => (cloudOpening.pending ? 'open' : undefined),
}));

const mockUseChats = vi.fn();
const mockUseChatRecords = vi.fn();
const mockWarmWorkspace = vi.hoisted(() => vi.fn());
vi.mock('#lib/project-workspace-warmup.js', () => ({ warmProjectWorkspace: mockWarmWorkspace }));
const { mockObserve, mockRelease, mockStore, mockUnread } = vi.hoisted(() => {
  const release = vi.fn<(chatId: string) => void>();
  const observe = vi.fn((chatId: string, _projectId: string) => () => {
    release(chatId);
  });
  const unread = new Set<string>();
  return {
    mockObserve: observe,
    mockRelease: release,
    mockUnread: unread,
    mockStore: {
      observe,
      isUnread: (chatId: string) => unread.has(chatId),
      isReconnecting: () => false,
      subscribeUnread: (_listener: () => void) => () => undefined,
    },
  };
});
const mockUseChatSessionStore = vi.fn(() => mockStore);
const mockNavigate = vi.fn();
const mockLinkState = vi.fn();
let search = '?chat=chat_12';
let pendingLocation: { readonly pathname: string; readonly search: string } | undefined;

vi.mock('#hooks/use-chats.js', () => ({
  useChats: (...args: Parameters<typeof useChats>) => mockUseChats(...args) as ReturnType<typeof useChats>,
}));
vi.mock('#hooks/chat-session-store-provider.js', () => ({
  useChatSessionStore: () => mockUseChatSessionStore(),
}));
vi.mock('#hooks/use-chat-records.js', () => ({
  useChatRecords: (...args: Parameters<typeof useChatRecords>) =>
    mockUseChatRecords(...args) as ReturnType<typeof useChatRecords>,
}));
vi.mock('react-router', () => ({
  Link: ({
    children,
    to,
    state,
    ...properties
  }: {
    readonly children: ReactNode;
    readonly to: string;
    readonly state?: unknown;
  }) => (
    <a
      href={to}
      {...properties}
      rel='noreferrer'
      onClick={(event) => {
        event.preventDefault();
        mockLinkState(state);
      }}
    >
      {children}
    </a>
  ),
  useLocation: () => ({ search }),
  useNavigate: () => mockNavigate,
  useNavigation: () => ({ location: pendingLocation, state: pendingLocation ? 'loading' : 'idle' }),
  useRouteLoaderData: () => undefined,
}));
vi.mock('#components/ui/sidebar.js', () => ({
  SidebarMenuButton: ({ children, ...properties }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type='button' {...properties}>
      {children}
    </button>
  ),
  SidebarMenuSub: ({ children, ...properties }: { readonly children: ReactNode }) => (
    <ul {...properties}>{children}</ul>
  ),
  SidebarMenuSubItem: ({ children, ...properties }: { readonly children: ReactNode }) => (
    <li {...properties}>{children}</li>
  ),
  SidebarMenuSubButton: ({ children }: { readonly children: ReactNode }) => <span>{children}</span>,
}));
vi.mock('@taucad/ui/components/button', () => ({
  Button: ({ children, ...properties }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type='button' {...properties}>
      {children}
    </button>
  ),
}));
vi.mock('@taucad/ui/components/tooltip', () => ({
  Tooltip: ({ children }: { readonly children: ReactNode }): ReactNode => children,
  TooltipTrigger: ({ children }: { readonly children: ReactNode }): ReactNode => children,
  TooltipContent: ({ children }: { readonly children: ReactNode }) => <span data-testid='tooltip'>{children}</span>,
}));
vi.mock('@taucad/ui/components/dropdown-menu', () => ({
  DropdownMenu: ({ children, isResponsive }: { readonly children: ReactNode; readonly isResponsive?: boolean }) => (
    <div data-testid='dropdown-menu' data-responsive={isResponsive ? 'true' : undefined}>
      {children}
    </div>
  ),
  DropdownMenuTrigger: ({ children }: { readonly children: ReactNode }) => <span>{children}</span>,
  DropdownMenuContent: ({ children, drawerTitle }: { readonly children: ReactNode; readonly drawerTitle?: string }) => (
    <div data-drawer-title={drawerTitle}>{children}</div>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({
    children,
    onSelect,
    ...properties
  }: {
    readonly children: ReactNode;
    readonly onSelect?: () => void;
    readonly 'aria-label'?: string;
  }) => (
    <button type='button' onClick={onSelect} {...properties}>
      {children}
    </button>
  ),
}));
vi.mock('#components/inline-text-editor.js', () => ({
  InlineTextEditor: ({
    value,
    className,
    onSave,
  }: {
    readonly value: string;
    readonly className?: string;
    readonly onSave?: (value: string) => Promise<void>;
  }) => (
    <div data-testid='inline-editor' className={className}>
      <input value={value} readOnly />
      <button type='button' onClick={async () => onSave?.(`${value} renamed`)}>
        Save name
      </button>
    </div>
  ),
}));
vi.mock('@taucad/ui/components/skeleton', () => ({ Skeleton: () => <span data-testid='skeleton' /> }));

/* The chat machines are pinned in `use-sidebar-status.test.tsx`; this suite is
 * about what the row does with what they say. */
const mockChatStatus = vi.fn();
const mockCloseChat = vi.fn();
vi.mock('#hooks/use-sidebar-status.js', async (importOriginal) => {
  const original = await importOriginal<typeof SidebarStatusModule>();
  return {
    ...original,
    useProjectSidebarRow: () => ({ sync: { chats: cloudOpening.loadingChats ? 'loading' : 'ready' } }),
    useChatSidebarStatus: (projectId: string, chatId: string) => mockChatStatus(projectId, chatId) as unknown,
    useSidebarCommands: () => ({ closeChat: mockCloseChat, closeProject: vi.fn(), openProject: vi.fn() }),
  };
});

const status = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  state: 'idle',
  unread: false,
  toolName: undefined,
  pendingApprovalCount: 0,
  failureReason: undefined,
  branch: undefined,
  dirty: false,
  ...over,
});

const chat = (index: number, updatedAt = index): ChatRecord => ({
  id: chatNameSchema.parse(`chat_${index}`),
  resourceId: storedProjectIdSchema.parse('proj_one000000000000000000'),
  name: `Chat ${index}`,
  createdAt: index,
  updatedAt,
});

const project: ProjectListItem = createProjectListItemFixture({
  projectId: projectIdSchema.parse('proj_one000000000000000000'),
  name: 'Project one',
  description: 'Project one',
  locator: { backend: 'indexeddb', storageRootKey: 'indexeddb:tau-', relativeDirectory: '/project-one' },
  slugs: { workspaceSlug: 'home', projectSlug: 'project one' },
});

const defaultChatsResult = {
  chats: Array.from({ length: 12 }, (_, index) => chat(index + 1)),
  isLoading: false,
  error: undefined,
  updateChatName: vi.fn(),
  deleteChat: vi.fn(),
  restoreChat: vi.fn(),
};

/** The fixture's newest five chats by recency: the page a collapsed or fresh list observes. */
const newestPage = ['chat_12', 'chat_11', 'chat_10', 'chat_9', 'chat_8'];

const { ProjectChatList, sortProjectChats } = await import('#components/nav/project-chat-list.js');

describe('ProjectChatList', () => {
  beforeEach(() => {
    globalThis.localStorage.clear();
    vi.clearAllMocks();
    cloudOpening.pending = false;
    cloudOpening.loadingChats = false;
    mockUseChatSessionStore.mockReturnValue(mockStore);
    search = '?chat=chat_12';
    pendingLocation = undefined;
    mockUseChats.mockReturnValue(defaultChatsResult);
    mockUseChatRecords.mockReturnValue(defaultChatsResult);
    mockNavigate.mockResolvedValue(undefined);
    mockChatStatus.mockReturnValue(undefined);
    mockUnread.clear();
  });

  it('does not claim the cloud project has no chats before its first download', () => {
    mockUseChatRecords.mockReturnValue({ ...defaultChatsResult, chats: [], isLoading: false });
    cloudOpening.pending = true;
    const view = render(<ProjectChatList project={project} isProjectActive />);
    expect(screen.queryByText('No chats yet')).not.toBeInTheDocument();
    cloudOpening.pending = false;
    cloudOpening.loadingChats = true;
    view.rerender(<ProjectChatList project={project} isProjectActive />);
    expect(screen.queryByText('No chats yet')).not.toBeInTheDocument();
    cloudOpening.loadingChats = false;
    view.rerender(<ProjectChatList project={project} isProjectActive />);
    expect(screen.getByText('No chats yet')).toBeInTheDocument();
  });

  it('sorts by user activity, ignoring newer passive row updates, then breaks ties deterministically', () => {
    const chats = [
      { ...chat(3, 999), createdAt: 1, recencyAt: 10 },
      { ...chat(2, 10), createdAt: 1, recencyAt: 20 },
      { ...chat(1, 11), createdAt: 1, recencyAt: 20 },
    ];
    expect(sortProjectChats(chats).map((item) => item.id)).toEqual(['chat_1', 'chat_2', 'chat_3']);
  });

  it('reveals chats five at a time and removes the terminal Show more chats action', () => {
    render(<ProjectChatList project={project} isProjectActive />);

    expect(screen.getAllByRole('link')).toHaveLength(5);
    const showMore = screen.getByRole('button', { name: 'Show more chats' });
    expect(showMore).not.toHaveClass('font-medium');
    fireEvent.click(showMore);
    expect(screen.getAllByRole('link')).toHaveLength(10);
    fireEvent.click(screen.getByRole('button', { name: 'Show more chats' }));
    expect(screen.getAllByRole('link')).toHaveLength(12);
    expect(screen.queryByRole('button', { name: 'Show more chats' })).not.toBeInTheDocument();
  });

  /* D-UI-06 (B-20): observing a chat loads its whole transcript into the page
   * and the agent-host worker. A row can only show the newest page of chats, and
   * the project row's status only needs those plus any unread one. */
  it('observes only the newest page of chats while collapsed, without rendering chat rows', () => {
    render(<ProjectChatList project={project} isProjectActive={false} isExpanded={false} />);
    expect(mockObserve.mock.calls.map(([chatId]) => chatId)).toEqual(newestPage);
    expect(mockUseChatRecords).toHaveBeenCalledWith({ workingCopyId: project.id, projectId: project.projectId });
    expect(mockUseChats).toHaveBeenCalledWith(
      { workingCopyId: project.id, projectId: project.projectId },
      { enabled: false },
    );
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it.each([true, false])(
    'should keep observation leases across renames and follow recency when expanded=%s',
    (isExpanded) => {
      const { rerender, unmount } = render(
        <ProjectChatList project={project} isProjectActive={false} isExpanded={isExpanded} />,
      );
      expect(mockObserve.mock.calls).toEqual(newestPage.map((chatId) => [chatId, project.id]));
      expect(screen.queryAllByRole('link')).toHaveLength(isExpanded ? 5 : 0);

      mockUseChatRecords.mockReturnValue({
        ...defaultChatsResult,
        chats: defaultChatsResult.chats.map((entry) => ({
          ...entry,
          name: `Renamed ${entry.id}`,
          updatedAt: entry.updatedAt + 100,
          recencyAt: entry.id === chat(1).id ? 1000 : entry.updatedAt,
        })),
      });
      rerender(<ProjectChatList project={project} isProjectActive={false} isExpanded={isExpanded} />);

      /* Renames keep every lease; chat_1's new activity moves it onto the newest page and chat_8 off it. */
      expect(mockRelease.mock.calls).toEqual([['chat_8']]);
      expect(mockObserve).toHaveBeenCalledTimes(6);
      expect(mockObserve).toHaveBeenLastCalledWith('chat_1', project.id);
      if (isExpanded) {
        expect(screen.getAllByRole('link')[0]).toHaveAccessibleName('Renamed chat_1');
      } else {
        expect(screen.queryByRole('link')).not.toBeInTheDocument();
      }
      unmount();
      expect(mockRelease.mock.calls.map(([chatId]) => chatId).sort()).toEqual([...newestPage, 'chat_1'].sort());
    },
  );

  it('should retain observation leases when metadata rows are reordered', () => {
    const { rerender, unmount } = render(<ProjectChatList project={project} isProjectActive />);
    mockUseChatRecords.mockReturnValue({ ...defaultChatsResult, chats: [...defaultChatsResult.chats].reverse() });
    rerender(<ProjectChatList project={project} isProjectActive />);

    expect(mockRelease).not.toHaveBeenCalled();
    expect(mockObserve).toHaveBeenCalledTimes(5);
    expect(screen.getAllByRole('link')).toHaveLength(5);
    unmount();
    expect(mockRelease).toHaveBeenCalledTimes(5);
  });

  it('should change only observation leases whose chat membership changes', () => {
    const { rerender, unmount } = render(
      <ProjectChatList project={project} isProjectActive={false} isExpanded={false} />,
    );
    mockUseChatRecords.mockReturnValue({
      ...defaultChatsResult,
      chats: [...defaultChatsResult.chats.filter((entry) => entry.id !== chat(1).id), chat(13)],
    });
    rerender(<ProjectChatList project={project} isProjectActive={false} isExpanded={false} />);

    /* The oldest chat was never observed; the new chat_13 pushes chat_8 off the newest page. */
    expect(mockRelease.mock.calls).toEqual([['chat_8']]);
    expect(mockObserve).toHaveBeenCalledTimes(6);
    expect(mockObserve).toHaveBeenLastCalledWith('chat_13', project.id);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    unmount();
    expect(mockRelease.mock.calls.map(([chatId]) => chatId).sort()).toEqual(
      ['chat_8', 'chat_9', 'chat_10', 'chat_11', 'chat_12', 'chat_13'].sort(),
    );
  });

  it('should release the old project leases before observing the replacement project', () => {
    const { rerender, unmount } = render(
      <ProjectChatList project={project} isProjectActive={false} isExpanded={false} />,
    );
    const replacement = createProjectListItemFixture({
      ...project,
      projectId: projectIdSchema.parse('proj_replacement0000000000'),
    });
    rerender(<ProjectChatList project={replacement} isProjectActive={false} isExpanded={false} />);
    expect(mockRelease).toHaveBeenCalledTimes(5);
    expect(Math.max(...mockRelease.mock.invocationCallOrder)).toBeLessThan(mockObserve.mock.invocationCallOrder[5]!);
    expect(mockObserve.mock.calls.slice(5)).toEqual(newestPage.map((chatId) => [chatId, replacement.id]));
    unmount();
    expect(mockRelease).toHaveBeenCalledTimes(10);
  });

  it('should transfer every observation when the store owner changes', () => {
    const replacementRelease = vi.fn<(chatId: string) => void>();
    const replacementObserve = vi.fn((chatId: string, _projectId: string) => () => {
      replacementRelease(chatId);
    });
    const { rerender, unmount } = render(
      <ProjectChatList project={project} isProjectActive={false} isExpanded={false} />,
    );
    mockUseChatSessionStore.mockReturnValue({ ...mockStore, observe: replacementObserve });
    rerender(<ProjectChatList project={project} isProjectActive={false} isExpanded={false} />);
    expect(mockRelease).toHaveBeenCalledTimes(5);
    expect(replacementObserve.mock.calls).toEqual(newestPage.map((chatId) => [chatId, project.id]));
    expect(replacementRelease).not.toHaveBeenCalled();
    unmount();
    expect(mockRelease).toHaveBeenCalledTimes(5);
    expect(replacementRelease).toHaveBeenCalledTimes(5);
  });

  it('reads navigation rows from metadata even when the mutation hook has no chats', () => {
    mockUseChats.mockReturnValue({ ...defaultChatsResult, chats: [] });
    render(<ProjectChatList project={project} isProjectActive />);
    expect(screen.getAllByRole('link')).toHaveLength(5);
    expect(mockObserve).toHaveBeenCalledTimes(5);
  });

  it('observes an unread chat beyond the newest page, so a failed run nobody saw still marks the row', () => {
    mockUnread.add('chat_1');
    render(<ProjectChatList project={project} isProjectActive={false} isExpanded={false} />);
    expect(mockObserve.mock.calls.map(([chatId]) => chatId).sort()).toEqual([...newestPage, 'chat_1'].sort());
  });

  it('observes each further page as it is revealed', () => {
    render(<ProjectChatList project={project} isProjectActive />);
    fireEvent.click(screen.getByRole('button', { name: 'Show more chats' }));
    expect(mockObserve).toHaveBeenCalledTimes(10);
  });

  it('marks only the query-selected chat active', () => {
    render(<ProjectChatList project={project} isProjectActive />);

    expect(screen.getByRole('link', { name: 'Chat 12' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Chat 11' })).not.toHaveAttribute('aria-current');
  });

  it('should request the chat pane when clicking the selected chat again', () => {
    render(<ProjectChatList project={project} isProjectActive />);

    fireEvent.click(screen.getByRole('link', { name: 'Chat 12' }));

    expect(mockLinkState).toHaveBeenCalledExactlyOnceWith({ openChat: true });
  });

  /* The loader spins in the status column, over the row's own mark, so a
   * loading route never moves the name. */
  it('spins in the status slot of the destination chat only, over its mark', () => {
    pendingLocation = { pathname: '/w/home/project%20one', search: '?chat=chat_11' };
    mockChatStatus.mockImplementation((_projectId: string, chatId: string) =>
      chatId === 'chat_11' ? status({ state: 'failed', failureReason: 'the model refused' }) : status(),
    );
    render(<ProjectChatList project={project} isProjectActive />);

    const pendingLink = screen.getByRole('link', { name: 'Chat 11' });
    expect(pendingLink).toHaveAttribute('aria-busy', 'true');
    expect(pendingLink.querySelector('.spin-glyph')).not.toBeInTheDocument();
    const pendingRow = pendingLink.closest('[data-slot=chat-trigger]');
    expect(pendingRow?.querySelector('[data-slot=chat-status][data-glyph=pending] .spin-glyph')).toBeInTheDocument();
    expect(pendingRow?.querySelector('[data-glyph=failed]')).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Chat 12' }).closest('[data-slot=chat-trigger]')?.querySelector('.spin-glyph'),
    ).toBeNull();
  });

  it('replaces a deleted focused-chat URL with the deterministic next chat', async () => {
    const deleteChat = vi.fn().mockResolvedValue(undefined);
    mockUseChatRecords.mockReturnValue({
      ...defaultChatsResult,
      chats: [
        { ...chat(1, 20), recencyAt: 20 },
        { ...chat(2, 10), recencyAt: 10 },
      ],
    });
    mockUseChats.mockReturnValue({ ...defaultChatsResult, deleteChat });
    search = '?chat=chat_1';
    render(<ProjectChatList project={project} isProjectActive />);

    fireEvent.click(screen.getAllByRole('button', { name: 'Move to Trash' })[0]!);
    await vi.waitFor(() => {
      expect(deleteChat).toHaveBeenCalledWith('chat_1');
      expect(mockNavigate).toHaveBeenCalledWith('/w/home/project%20one?chat=chat_2', { replace: true });
    });
  });

  it('keeps archived chats and restore controls out of the sidebar', () => {
    mockUseChatRecords.mockReturnValue({
      ...defaultChatsResult,
      chats: [chat(1), { ...chat(2), deletedAt: Date.now() }],
    });
    render(<ProjectChatList project={project} isProjectActive />);

    expect(screen.queryByRole('link', { name: 'Chat 2' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Chat Trash/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument();
    expect(mockUseChatRecords).toHaveBeenCalledWith({ workingCopyId: project.id, projectId: project.projectId });
  });

  /* D1, D8, D16: one leading mark inside the rail; the sentence is the
   * link's tooltip and description; branch facts are not the sidebar's (D4). */
  it('trails the name with its mark, swapped for the actions on reach, and says its sentence on the link', () => {
    mockChatStatus.mockImplementation((_projectId: string, chatId: string) =>
      chatId === 'chat_12'
        ? status({ state: 'approval', pendingApprovalCount: 1, branch: 'sweep', unread: true })
        : undefined,
    );
    render(<ProjectChatList project={project} isProjectActive />);

    const link = screen.getByRole('link', { name: 'Chat 12' });
    expect(link).toHaveAttribute('aria-describedby', 'chat-status-chat_12');
    expect(document.querySelector('#chat-status-chat_12')?.textContent).toBe('Needs your approval · 1');
    expect(screen.getByTestId('tooltip')).toHaveTextContent('Needs your approval · 1');
    expect(screen.queryByText('sweep')).not.toBeInTheDocument();
    const row = link.closest<HTMLElement>('[data-slot=chat-trigger]');
    const slot = row?.querySelector<HTMLElement>('[data-slot=chat-status]');
    /* The mark rests in the actions slot after the name and hides once the row is reached. */
    const actions = row?.querySelector<HTMLElement>('[data-slot=row-actions]');
    expect(actions?.contains(slot ?? null)).toBe(true);
    expect(row?.lastElementChild).toBe(actions);
    expect(slot?.parentElement).toHaveClass('pointer-fine:group-hover/row:hidden');
    expect(actions).toHaveClass('flex');
    expect(slot?.dataset['glyph']).toBe('attention');
    expect(slot?.querySelector('.absolute')).toHaveTextContent('1');
    /* No bold for unread: the mark says it (D2). */
    expect(link.querySelector('.font-medium')).toBeNull();
  });

  it('warms the workspace shell when a chat row is pointed at or focused', () => {
    render(<ProjectChatList project={project} isProjectActive />);
    const link = screen.getByRole('link', { name: 'Chat 12' });

    fireEvent.pointerEnter(link);
    fireEvent.focus(link);
    expect(mockWarmWorkspace).toHaveBeenCalledTimes(2);
  });

  it('draws no mark and no sentence for a chat with no state at all', () => {
    render(<ProjectChatList project={project} isProjectActive />);
    expect(mockObserve).toHaveBeenCalledWith('chat_12', project.id);
    expect(screen.getByRole('link', { name: 'Chat 12' })).not.toHaveAttribute('aria-describedby');
    expect(document.querySelectorAll('[data-slot=chat-status]')).toHaveLength(0);
  });

  /* D20: in flight is a pulsing muted disc that stops under reduced motion. */
  it('draws work in flight as a filled pulsing disc, not a spinner', () => {
    mockChatStatus.mockReturnValue(status({ state: 'tool', toolName: 'bash' }));
    render(<ProjectChatList project={project} isProjectActive />);
    const slot = document.querySelector<HTMLElement>('[data-slot=chat-status]');
    expect(slot?.dataset['glyph']).toBe('running');
    expect(slot?.querySelector('svg')).toBeNull();
    const disc = slot?.firstElementChild;
    expect(disc).toHaveClass('bg-muted-foreground/80', 'animate-breathe', 'motion-reduce:animate-none', 'rounded-full');
    expect(disc?.className).not.toMatch(/\bring-/u);
  });

  it('stops a running chat without touching the record', () => {
    mockChatStatus.mockReturnValue(status({ state: 'working' }));
    render(<ProjectChatList project={project} isProjectActive />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop Chat 12' }));
    expect(mockCloseChat).toHaveBeenCalledExactlyOnceWith(project.id, 'chat_12');
  });

  /* On a phone the row's menu opens in a drawer. */
  it('should open a chat row menu in a drawer titled with the chat on a phone', () => {
    render(<ProjectChatList project={project} isProjectActive />);

    const menu = screen
      .getByRole('button', { name: 'More actions for Chat 12' })
      .closest('[data-testid=dropdown-menu]');
    expect(menu).toHaveAttribute('data-responsive', 'true');
    expect(menu?.querySelector('[data-drawer-title]')).toHaveAttribute('data-drawer-title', 'Chat 12');
  });

  it('opens the same actions on right-click anywhere on the row', async () => {
    mockChatStatus.mockReturnValue(status({ state: 'working' }));
    render(<ProjectChatList project={project} isProjectActive />);
    const row = screen.getByRole('link', { name: 'Chat 12' }).closest<HTMLElement>('[data-slot=chat-trigger]')!;
    fireEvent.contextMenu(row);

    const menu = await screen.findByRole('menu');
    expect(row).toHaveAttribute('data-state', 'open');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Rename', 'Stop', 'Move to Trash']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Stop Chat 12' }));
    expect(mockCloseChat).toHaveBeenCalledExactlyOnceWith(project.id, 'chat_12');
  });

  /* D7, D18: the chat's banner owns Try again; the name already opens it. */
  it('offers neither Retry nor Open log on a failed chat, and no Stop on a finished one', () => {
    mockChatStatus.mockImplementation((_projectId: string, chatId: string) =>
      chatId === 'chat_12' ? status({ state: 'failed', failureReason: 'the model refused' }) : status(),
    );
    render(<ProjectChatList project={project} isProjectActive />);

    expect(screen.queryByRole('button', { name: /retry/iu })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /open log/iu })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Stop / })).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot=chat-status][data-glyph=failed]')).toBeInTheDocument();
  });

  it.each([false, true])(
    'should retry metadata with retained chats=%s without replacing observation leases',
    async (retained) => {
      const retry = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
      const chats = retained ? defaultChatsResult.chats : [];
      mockUseChatRecords.mockReturnValue({ ...defaultChatsResult, chats, retry });
      mockChatStatus.mockReturnValue(status({ state: 'working' }));
      const { rerender, unmount } = render(<ProjectChatList project={project} isProjectActive />);
      const registrations = mockObserve.mock.calls.length;
      const links = screen.queryAllByRole('link');
      mockUseChatRecords.mockReturnValue({
        ...defaultChatsResult,
        chats,
        retry,
        error: 'Provider offline\nprivate diagnostic',
      });
      rerender(<ProjectChatList project={project} isProjectActive />);
      expect(document.querySelector('[data-slot=failure-row]')).toHaveTextContent("Couldn't load chats");
      expect(screen.queryByText(/private diagnostic/u)).not.toBeInTheDocument();
      expect(screen.queryAllByRole('link')).toEqual(links);
      fireEvent.click(screen.getByRole('button', { name: 'Retry loading chats' }));
      await waitFor(() => {
        expect(retry).toHaveBeenCalledOnce();
      });
      expect(mockCloseChat).not.toHaveBeenCalled();
      expect(mockObserve).toHaveBeenCalledTimes(registrations);
      expect(mockRelease).not.toHaveBeenCalled();
      if (retained) {
        fireEvent.click(screen.getByRole('button', { name: 'Stop Chat 12' }));
        expect(mockCloseChat).toHaveBeenCalledWith(project.id, 'chat_12');
      }
      mockUseChatRecords.mockReturnValue({ ...defaultChatsResult, chats, retry });
      rerender(<ProjectChatList project={project} isProjectActive />);
      expect(screen.queryByRole('button', { name: 'Retry loading chats' })).not.toBeInTheDocument();
      expect(screen.queryAllByRole('link')).toEqual(links);
      expect(mockRelease).not.toHaveBeenCalled();
      unmount();
      expect(mockRelease).toHaveBeenCalledTimes(Math.min(chats.length, 5));
    },
  );

  /* Branded ids ID2 (OQ-B5): a chat an older build stored under an id the chat id kind refuses stays listed, renamable
   * and deletable, but no host opens, observes or stops it. */
  describe('a chat stored under a refused id', () => {
    const legacy: ChatRecord = { ...chat(20), id: chatNameSchema.parse('chat+legacy'), name: 'Legacy chat' };

    beforeEach(() => {
      mockUseChatRecords.mockReturnValue({ ...defaultChatsResult, chats: [legacy, chat(1)] });
      mockChatStatus.mockReturnValue(status({ state: 'working' }));
    });

    it('should list the row by name without a link, and never observe it', () => {
      render(<ProjectChatList project={project} isProjectActive />);
      const row = screen.getByText('Legacy chat').closest<HTMLElement>('[data-slot=chat-trigger]')!;
      expect(within(row).queryByRole('link')).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Chat 1' })).toBeInTheDocument();
      expect(mockObserve.mock.calls.map(([chatId]) => chatId)).toEqual(['chat_1']);
      /* The row asks for its status with no chat id: its listed record is all it has. */
      expect(mockChatStatus).toHaveBeenCalledWith(project.id, undefined);
    });

    it('should hide Stop while keeping Rename and Move to Trash', () => {
      render(<ProjectChatList project={project} isProjectActive />);
      expect(screen.queryByRole('button', { name: 'Stop Legacy chat' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Stop Chat 1' })).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Rename' })).toHaveLength(2);
      expect(screen.getAllByRole('button', { name: 'Move to Trash' })).toHaveLength(2);
    });

    it('should rename and trash the row by its stored id', async () => {
      const updateChatName = vi.fn().mockResolvedValue(undefined);
      const deleteChat = vi.fn().mockResolvedValue(undefined);
      mockUseChats.mockReturnValue({ ...defaultChatsResult, updateChatName, deleteChat });
      render(<ProjectChatList project={project} isProjectActive />);

      fireEvent.click(screen.getAllByRole('button', { name: 'Move to Trash' })[0]!);
      fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[0]!);
      fireEvent.click(screen.getByRole('button', { name: 'Save name' }));
      await vi.waitFor(() => {
        expect(updateChatName).toHaveBeenCalledExactlyOnceWith('chat+legacy', 'Legacy chat renamed');
        expect(deleteChat).toHaveBeenCalledExactlyOnceWith('chat+legacy');
      });
      expect(mockCloseChat).not.toHaveBeenCalled();
    });
  });

  /* D17: renaming keeps the status column and outlines the whole row. */
  it('outlines the whole row while it is renamed and keeps its status column', () => {
    mockChatStatus.mockReturnValue(status({ state: 'working' }));
    render(<ProjectChatList project={project} isProjectActive />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[0]!);
    const row = screen.getByTestId('inline-editor').closest('[data-slot=chat-trigger]');
    expect(row).toHaveClass('focus-outline');
    expect(row?.querySelector('[data-slot=chat-status]')).toBeInTheDocument();
  });

  it('opens the rename field when the row is double-clicked', () => {
    render(<ProjectChatList project={project} isProjectActive />);
    expect(screen.queryByTestId('inline-editor')).not.toBeInTheDocument();
    fireEvent.doubleClick(document.querySelectorAll('[data-slot=chat-trigger]')[0]!);
    expect(screen.getByTestId('inline-editor')).toBeInTheDocument();
  });

  /* Sidebar hierarchy blueprint Q7: the sidebar has no time indicator, so a chat list has no day labels. */
  it('draws no day labels, whatever the chats are dated', () => {
    const now = Date.now();
    mockUseChatRecords.mockReturnValue({
      ...defaultChatsResult,
      chats: [
        { ...chat(1), recencyAt: now },
        { ...chat(2), recencyAt: 1 },
      ],
    });
    render(<ProjectChatList project={project} isProjectActive />);
    expect(screen.queryByText('Today')).not.toBeInTheDocument();
    expect(screen.queryByText('Earlier')).not.toBeInTheDocument();
    expect(document.querySelectorAll(`#project-chats-${project.id} > li`)).toHaveLength(2);
  });

  /* A chat's text starts on its project name's edge, the nav labels' edge, with no rail. */
  it('starts chat names on the nav labels edge, with no rail', () => {
    render(<ProjectChatList project={project} isProjectActive />);
    const list = document.querySelector(`#project-chats-${project.id}`);
    expect(list).toHaveClass('mx-0', 'border-l-0', 'p-0');
    /* One edge from `md` up under every pointer: a touch tablet keeps the desktop's (Rule 10). */
    const trigger = document.querySelector('[data-slot=chat-trigger]');
    expect(trigger).toHaveClass('pl-7.5', 'max-md:pl-9.5', 'md:pointer-coarse:h-8');
    expect(trigger).not.toHaveClass('md:pointer-coarse:pl-9');
  });

  /* Q8: the open chat is the lit row whenever its project is expanded, so it is drawn even past the page. */
  it('draws the open chat last when it falls beyond the page', () => {
    search = '?chat=chat_1';
    render(<ProjectChatList project={project} isProjectActive />);
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(6);
    expect(links.at(-1)).toHaveAccessibleName('Chat 1');
    expect(links.at(-1)).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Show more chats' })).toBeInTheDocument();
  });

  describe('loading', () => {
    /** The sidebar rows the project's chat list draws: skeletons, chats and labels alike. */
    const chatListRowCount = (): number => document.querySelectorAll(`#project-chats-${project.id} > li`).length;

    it('draws three generic skeleton rows and is busy until the chat listing answers', () => {
      mockUseChatRecords.mockReturnValue({ ...defaultChatsResult, chats: [], isLoading: true });
      const view = render(<ProjectChatList project={project} isProjectActive={false} />);

      expect(screen.getAllByTestId('project-chat-skeleton')).toHaveLength(3);
      expect(chatListRowCount()).toBe(3);
      expect(screen.queryAllByRole('link')).toHaveLength(0);
      expect(screen.queryByText('No chats yet')).not.toBeInTheDocument();
      expect(document.querySelector(`#project-chats-${project.id}`)).toHaveAttribute('aria-busy', 'true');

      mockUseChatRecords.mockReturnValue({ ...defaultChatsResult, chats: [chat(1), chat(2)] });
      view.rerender(<ProjectChatList project={project} isProjectActive={false} />);

      expect(screen.queryAllByTestId('project-chat-skeleton')).toHaveLength(0);
      expect(screen.getAllByRole('link')).toHaveLength(2);
      expect(document.querySelector(`#project-chats-${project.id}`)).not.toHaveAttribute('aria-busy');
    });

    it('U6, H5: reserves the rows the list last drew on this device, so nothing below it moves when it answers', () => {
      for (const listed of [[chat(1)], [chat(1), chat(2), chat(3), chat(4), chat(5), chat(6), chat(7)], []]) {
        mockUseChatRecords.mockReturnValue({ ...defaultChatsResult, chats: listed });
        const settled = render(<ProjectChatList project={project} isProjectActive={false} />);
        const settledRows = chatListRowCount();
        settled.unmount();

        mockUseChatRecords.mockReturnValue({ ...defaultChatsResult, chats: [], isLoading: true });
        const view = render(<ProjectChatList project={project} isProjectActive={false} />);
        expect(chatListRowCount()).toBe(settledRows);
        expect(screen.queryAllByRole('link')).toHaveLength(0);

        mockUseChatRecords.mockReturnValue({ ...defaultChatsResult, chats: listed });
        view.rerender(<ProjectChatList project={project} isProjectActive={false} />);
        expect(chatListRowCount()).toBe(settledRows);
        view.unmount();
      }
    });

    it('draws no skeleton rows over chats already listed during a refresh', () => {
      mockUseChatRecords.mockReturnValue({ ...defaultChatsResult, chats: [chat(1)], isLoading: true });
      render(<ProjectChatList project={project} isProjectActive={false} />);

      expect(screen.queryAllByTestId('project-chat-skeleton')).toHaveLength(0);
      expect(screen.getAllByRole('link')).toHaveLength(1);
    });
  });
});
