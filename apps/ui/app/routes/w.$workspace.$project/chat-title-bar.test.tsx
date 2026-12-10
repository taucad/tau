import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const editorRef = { kind: 'editor' };
const projectRef = { kind: 'project' };
const createChat = vi.fn();
const mockNoteCreatedEmpty = vi.fn<(routeKey: string, chatId: string) => void>();
const updateChatName = vi.fn();
const navigate = vi.fn();
const exportTranscript = vi.fn();
const transcript = vi.hoisted(() => ({ canExport: true }));
const sidebar = vi.hoisted(() => ({ isMobile: false, open: true }));
const naming = vi.hoisted(() => ({ isGenerating: false }));
let keybindingHandler: (() => Promise<void>) | undefined;

vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ editorRef, projectRef, projectId: 'proj_one' }),
}));
vi.mock('#hooks/use-chats.js', () => ({
  useChats: () => ({
    createChat,
    updateChatName,
    applyGeneratedChatName: vi.fn(),
    isLoading: false,
  }),
}));
vi.mock('#hooks/use-chat-records.js', () => ({
  useChatRecords: () => ({
    chats: [
      { id: 'chat_active', resourceId: 'proj_one', name: 'Bracket design', createdAt: 1, updatedAt: 1 },
      { id: 'chat_newer', resourceId: 'proj_one', name: 'Gear ratio study', createdAt: 2, updatedAt: 5 },
      { id: 'chat_trashed', resourceId: 'proj_one', name: 'Trashed sketch', createdAt: 3, updatedAt: 9, deletedAt: 9 },
    ],
    isLoading: false,
  }),
}));
const tasks = vi.hoisted(() => ({
  items: undefined as
    | Array<{ readonly id: string; readonly title: string; readonly status: 'pending' | 'in_progress' | 'done' }>
    | undefined,
}));
vi.mock('#hooks/use-chat.js', () => ({
  useChatSelector: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      messages: [],
      status: 'ready',
      latestTaskList: tasks.items === undefined ? undefined : { part: {}, items: tasks.items },
    }),
}));
vi.mock('#hooks/chat-session-store-provider.js', () => ({
  useChatSessionStore: () => ({ noteCreatedEmpty: mockNoteCreatedEmpty }),
}));
vi.mock('@xstate/react', () => ({
  useSelector: (actor: { readonly kind: string }, selector: (state: { context: Record<string, unknown> }) => unknown) =>
    selector({
      context:
        actor.kind === 'editor'
          ? { focusedChatId: 'chat_active' }
          : { isLoading: false, project: { name: 'Rotor housing' } },
    }),
}));
vi.mock('#routes/w.$workspace.$project/use-active-chat-naming.js', () => ({
  useActiveChatNaming: () => naming.isGenerating,
}));
vi.mock('#hooks/use-project-slug-route.js', () => ({
  useProjectSlugs: () => ({ status: 'resolved', value: { workspaceSlug: 'home', projectSlug: 'bracket' } }),
}));
vi.mock('@taucad/ui/components/keyboard', () => ({
  useKeybinding: (_keys: unknown, handler: () => Promise<void>) => {
    keybindingHandler = handler;
    return { formattedKeyCombination: 'Ctrl+Shift+C' };
  },
}));
vi.mock('#components/ui/sidebar.js', () => ({ useSidebar: () => sidebar }));
vi.mock('react-router', () => ({ useNavigate: () => navigate, Link: () => null }));
vi.mock('#routes/w.$workspace.$project/chat-history-settings.js', () => ({
  useExportTranscript: () => ({ canExport: transcript.canExport, exportTranscript }),
  ChatHistorySettings: ({ onRename }: { readonly onRename: () => void }) => (
    <>
      <button type='button'>Chat options</button>
      <button type='button' onClick={onRename}>
        Rename
      </button>
    </>
  ),
}));
vi.mock('@taucad/ui/components/tooltip', () => ({
  Tooltip: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
  TooltipTrigger: ({ children }: { readonly children: ReactNode }) => <span>{children}</span>,
  TooltipContent: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('#components/ui/floating-panel.js', () => ({
  FloatingPanelContentHeaderActions: ({
    children,
    className,
  }: {
    readonly children: ReactNode;
    readonly className?: string;
  }) => <div className={className}>{children}</div>,
  FloatingPanelButtonGroup: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
  PaneHeader: ({
    title,
    titleControl,
    actions,
    hasClose = true,
    lead,
    className,
  }: {
    readonly title: string;
    readonly titleControl?: ReactNode;
    readonly actions?: ReactNode;
    readonly hasClose?: boolean;
    readonly lead?: ReactNode;
    readonly className?: string;
  }) => (
    <div data-slot='floating-panel-content-header' data-testid='panel-header' className={className}>
      {lead}
      {titleControl ?? <span>{title}</span>}
      {actions}
      {hasClose ? (
        <button type='button' aria-label={`Close ${title}`}>
          Close
        </button>
      ) : null}
    </div>
  ),
}));

/* The toggle has its own suite (`chat-lane-toggle.test.tsx`); here it only has to lead the row. */
vi.mock('#routes/w.$workspace.$project/chat-lane-toggle.js', () => ({
  ChatLaneToggle: () => <button type='button'>Toggle Chat lane</button>,
  LaneHairline: () => <hr data-slot='lane-hairline' />,
}));

const { Drawer, DrawerContent, DrawerTitle } = await import('@taucad/ui/components/drawer');
const { ChatTitleBar } = await import('#routes/w.$workspace.$project/chat-title-bar.js');
const { WorkspaceLanesContext } = await import('#routes/w.$workspace.$project/project-workspace-context.js');

const bothLanes = { chat: true, workbench: true };
const withChatLane = (ui: React.ReactElement): React.JSX.Element => (
  <WorkspaceLanesContext.Provider value={bothLanes}>{ui}</WorkspaceLanesContext.Provider>
);

describe('ChatTitleBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sidebar.isMobile = false;
    sidebar.open = true;
    naming.isGenerating = false;
    createChat.mockResolvedValue({ id: 'chat_new' });
    updateChatName.mockResolvedValue(undefined);
    navigate.mockResolvedValue(undefined);
  });

  describe('name', () => {
    it('should carry the active chat name in the one header row, dissolving instead of truncating', () => {
      render(<ChatTitleBar />);

      const name = screen.getByText('Bracket design');
      // The box fills the row and dissolves at its edge; the text inside is the double-click
      // target, exempt from the desktop drag region so a double-click renames, not zooms.
      expect(name.parentElement).toHaveClass('fade-label', 'flex-1');
      expect(name).toHaveClass('[app-region:no-drag]');
      expect(name.parentElement).not.toHaveClass('truncate');
      expect(name).not.toHaveClass('truncate');
      const options = screen.getByRole('button', { name: 'Chat options' });
      expect(name.parentElement?.parentElement).toContainElement(options);
      expect(options.parentElement?.parentElement).toHaveClass('md:absolute', 'md:right-0');
      // A touch tablet keeps this desktop row, and has no hover to reveal the menu (I2, D12).
      expect(options.parentElement?.parentElement).toHaveClass('pointer-coarse:opacity-100');
      expect(screen.queryByText(/search chats/i)).not.toBeInTheDocument();
    });

    it('should lead with the chat lane toggle instead of a close control on desktop', () => {
      sidebar.open = false;
      render(withChatLane(<ChatTitleBar />));

      const buttons = screen.getAllByRole('button');
      expect(buttons[0]).toHaveAccessibleName('Toggle Chat lane');
      expect(buttons[1]).toHaveAccessibleName('Chat options');
      expect(screen.queryByRole('button', { name: 'Close chat' })).not.toBeInTheDocument();
    });

    it('should leave the toggle to the viewer while the lane is hidden', () => {
      render(<ChatTitleBar />);

      expect(screen.queryByRole('button', { name: 'Toggle Chat lane' })).not.toBeInTheDocument();
    });

    it('should keep the close control on mobile, which has no lanes', () => {
      sidebar.isMobile = true;
      render(withChatLane(<ChatTitleBar />));

      expect(screen.getByRole('button', { name: 'Close Chat' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Toggle Chat lane' })).not.toBeInTheDocument();
    });

    it('should mark the name busy and pulse while it is being generated', () => {
      naming.isGenerating = true;
      render(<ChatTitleBar />);

      const name = screen.getByText('Bracket design');
      expect(name).toHaveAttribute('aria-busy', 'true');
      expect(name).toHaveClass('animate-pulse');
    });
  });

  describe('rename', () => {
    it('should open the inline editor on double-click and save on Enter', async () => {
      const user = userEvent.setup();
      render(<ChatTitleBar />);

      await user.dblClick(screen.getByText('Bracket design'));

      const field = screen.getByRole('textbox', { name: 'Chat name' });
      expect(field).toHaveValue('Bracket design');
      expect(screen.queryByText('Bracket design')).not.toBeInTheDocument();
      // The field takes the row (the sidebar's editor preset hides the Save button), and it is
      // typeable on the desktop target, so the editor sits outside the header's drag region.
      expect(field.closest('[data-slot=inline-text-editor]')).toHaveClass(
        'flex-1',
        '[&_[data-slot=save-button]]:hidden',
        '[app-region:no-drag]',
      );

      await user.clear(field);
      await user.type(field, '  Gear housing  {Enter}');

      await waitFor(() => {
        expect(updateChatName).toHaveBeenCalledWith('chat_active', 'Gear housing');
      });
      expect(screen.queryByRole('textbox', { name: 'Chat name' })).not.toBeInTheDocument();
      expect(screen.getByText('Bracket design')).toBeInTheDocument();
    });

    it('should cancel on Escape without saving', async () => {
      const user = userEvent.setup();
      render(<ChatTitleBar />);

      await user.dblClick(screen.getByText('Bracket design'));
      await user.type(screen.getByRole('textbox', { name: 'Chat name' }), 'x{Escape}');

      expect(updateChatName).not.toHaveBeenCalled();
      expect(screen.queryByRole('textbox', { name: 'Chat name' })).not.toBeInTheDocument();
      expect(screen.getByText('Bracket design')).toBeInTheDocument();
    });

    it('should not save an empty name', async () => {
      const user = userEvent.setup();
      render(<ChatTitleBar />);

      await user.dblClick(screen.getByText('Bracket design'));
      const field = screen.getByRole('textbox', { name: 'Chat name' });
      await user.clear(field);
      await user.type(field, '   {Enter}');

      expect(updateChatName).not.toHaveBeenCalled();
      expect(screen.queryByRole('textbox', { name: 'Chat name' })).not.toBeInTheDocument();
    });

    it('should open the same editor from the menu', async () => {
      const user = userEvent.setup();
      render(<ChatTitleBar />);

      await user.click(screen.getByRole('button', { name: 'Rename' }));

      expect(screen.getByRole('textbox', { name: 'Chat name' })).toHaveValue('Bracket design');
    });
  });

  describe('new chat', () => {
    it('keeps Ctrl-Shift-C as a direct create-then-navigate action', async () => {
      render(<ChatTitleBar />);

      await keybindingHandler?.();
      expect(createChat).toHaveBeenCalledWith({ name: 'New chat', messages: [] });
      // Created empty, so the chat store shows it empty at once (A12, I21).
      expect(mockNoteCreatedEmpty).toHaveBeenCalledWith('proj_one', 'chat_new');
      expect(navigate).toHaveBeenCalledWith('/w/home/bracket?chat=chat_new', {
        state: { focusChatComposer: true },
      });
    });

    it('draws no new-chat button in any sidebar or lane state; the sidebar and Ctrl-Shift-C own it', () => {
      const { rerender } = render(withChatLane(<ChatTitleBar />));
      for (const { open, isMobile } of [
        { open: true, isMobile: false },
        { open: false, isMobile: false },
        { open: false, isMobile: true },
      ]) {
        sidebar.open = open;
        sidebar.isMobile = isMobile;
        rerender(withChatLane(<ChatTitleBar />));
        expect(screen.queryByRole('button', { name: 'New chat' })).not.toBeInTheDocument();
        rerender(<ChatTitleBar />);
        expect(screen.queryByRole('button', { name: 'New chat' })).not.toBeInTheDocument();
      }
    });
  });

  describe('hairline before the lane toggle', () => {
    it('leads the toggle with a hairline only while the desktop sidebar is collapsed', () => {
      sidebar.open = false;
      const { container, rerender } = render(withChatLane(<ChatTitleBar />));
      // The host's titlebar controls end one row-gap before the header's first child.
      const hairline = container.querySelector('[data-slot=lane-hairline]');
      expect(container.firstElementChild?.firstElementChild).toBe(hairline);
      expect(hairline?.nextElementSibling).toHaveAccessibleName('Toggle Chat lane');

      sidebar.open = true;
      rerender(withChatLane(<ChatTitleBar />));
      expect(container.querySelector('[data-slot=lane-hairline]')).toBeNull();
      expect(container.firstElementChild?.firstElementChild).toHaveAccessibleName('Toggle Chat lane');
    });

    it('draws no hairline while the lane is hidden (the viewer holds the toggle) or on a phone', () => {
      sidebar.open = false;
      const { container, rerender } = render(<ChatTitleBar />);
      expect(container.querySelector('[data-slot=lane-hairline]')).toBeNull();

      sidebar.isMobile = true;
      rerender(withChatLane(<ChatTitleBar />));
      expect(container.querySelector('[data-slot=lane-hairline]')).toBeNull();
    });
  });

  describe('phone chat title and its Tasks sheet (OP36, OP53, OP55)', () => {
    const threeTasks = [
      { id: 'sketch', title: 'Sketch the profile', status: 'done' },
      { id: 'extrude', title: 'Extrude the boss', status: 'in_progress' },
      { id: 'fillet', title: 'Fillet the edges', status: 'pending' },
    ] as const;

    beforeEach(() => {
      sidebar.isMobile = true;
      tasks.items = [...threeTasks];
    });

    /* The open sheet is modal, so the title behind it is read with hidden elements. */
    const title = (): HTMLElement =>
      screen.getByRole('button', { name: 'Bracket design, 1 of 3 tasks done', hidden: true });

    it('should hand the pane header Close, the title capsule and Options, and no layout of its own (Rule 6a)', () => {
      render(<ChatTitleBar />);

      const header = screen.getByTestId('panel-header');
      expect(header).toContainElement(screen.getByRole('button', { name: 'Close Chat' }));
      expect(header).toContainElement(title());
      expect(header).toContainElement(screen.getByRole('button', { name: 'Chat options' }));
      expect(document.querySelector('[data-slot=header-bar]')).toBeNull();
    });

    it('should show the task glyph, the name and n/m on one line with no chevron (OP34, OP35, OP36)', () => {
      render(<ChatTitleBar />);

      const capsule = title();
      const parts = [...capsule.children].map((child) => (child as HTMLElement | SVGElement).dataset['slot']);
      expect(parts).toEqual(['task-glyph', 'capsule-title', 'capsule-status']);
      expect(within(capsule).getByText('Bracket design')).toHaveClass('truncate', 'min-w-0');
      expect(within(capsule).getByText('1/3')).toHaveClass('shrink-0', 'text-muted-foreground');
      expect(capsule.querySelector('.lucide-chevron-down')).toBeNull();
      expect(capsule).toHaveAttribute('aria-haspopup', 'dialog');
    });

    /* Outside a drawer (no push host) the sheet keeps a drawer of its own. */
    it('should open a Tasks drawer whose only group is the checklist, and no chat list (OP53, OP55)', async () => {
      const user = userEvent.setup();
      render(<ChatTitleBar />);

      await user.click(title());
      const sheet = await screen.findByRole('dialog', { name: 'Tasks' });
      expect(title()).toHaveAttribute('aria-expanded', 'true');
      expect(sheet.querySelectorAll('[data-slot=drawer-group]')).toHaveLength(1);
      const checklist = within(sheet).getByRole('list', { name: 'Tasks' });
      expect(
        within(checklist)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['done: Sketch the profile', 'in progress: Extrude the boss', 'pending: Fillet the edges']);
      const heading = sheet.querySelector('[data-slot=chat-tasks-title]')!;
      expect([...heading.querySelectorAll('[data-slot]')].map((node) => (node as HTMLElement).dataset['slot'])).toEqual(
        ['task-glyph', 'chat-tasks-count'],
      );
      expect(heading).toHaveTextContent('Tasks1/3');
      expect(within(sheet).queryByText(/of 3 done/u, { ignore: '.sr-only' })).toBeNull();
      const close = within(sheet).getByRole('button', { name: 'Close' });
      expect(sheet.querySelector('[data-slot=header-bar-start]')).toContainElement(close);
      for (const name of [/New chat/u, /Rename/u, /Gear ratio study/u, /Export transcript/u]) {
        expect(within(sheet).queryByRole('button', { name })).toBeNull();
      }
    });

    it('should close the Tasks drawer and give focus back to the title', async () => {
      const user = userEvent.setup();
      render(<ChatTitleBar />);

      await user.click(title());
      const sheet = await screen.findByRole('dialog', { name: 'Tasks' });
      fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      await waitFor(() => {
        expect(title()).toHaveFocus();
      });
    });

    describe('inside the docked chat drawer (Rule 5 push, 2026-12-09)', () => {
      const renderDocked = (): void => {
        render(
          <Drawer open modal={false}>
            <DrawerContent placement='docked' aria-describedby={undefined}>
              <DrawerTitle>Chat</DrawerTitle>
              <ChatTitleBar />
            </DrawerContent>
          </Drawer>,
        );
      };
      const page = async (): Promise<HTMLElement> => screen.findByRole('region', { name: 'Tasks' });
      /* A tap focuses the capsule, then opens the page (vaul's pointer handlers need a real browser). */
      const tap = (element: HTMLElement): void => {
        act(() => {
          element.focus();
        });
        fireEvent.click(element);
      };

      it('should push Tasks as a page of the chat drawer, never a second drawer', async () => {
        renderDocked();

        tap(title());
        const tasksPage = await page();
        expect(document.querySelectorAll('[data-slot=drawer-content]')).toHaveLength(1);
        expect(screen.queryByRole('dialog', { name: 'Tasks' })).toBeNull();
        expect(tasksPage.closest('[data-slot=drawer-content]')).toHaveAttribute('data-pushed');
        expect(tasksPage).toHaveAttribute('data-slot', 'chat-tasks-sheet');
        expect(title()).toHaveAttribute('aria-expanded', 'true');
        expect(title()).toHaveAttribute('aria-haspopup', 'dialog');

        /* Back leads the header and the title repeats the capsule with "Tasks" for the chat's name. */
        const header = tasksPage.querySelector('[data-slot=push-page-header]')!;
        expect(header.querySelector('[data-slot=header-bar-start]')).toContainElement(
          within(tasksPage).getByRole('button', { name: 'Back' }),
        );
        const heading = within(tasksPage).getByRole('heading', { name: /Tasks/u });
        expect(header).toContainElement(heading);
        expect(
          [...heading.querySelectorAll('[data-slot]')].map((node) => (node as HTMLElement).dataset['slot']),
        ).toEqual(['chat-tasks-title', 'task-glyph', 'chat-tasks-count']);
        expect(heading).toHaveTextContent('Tasks1/3');

        expect(tasksPage.querySelectorAll('[data-slot=drawer-group]')).toHaveLength(1);
        const checklist = within(tasksPage).getByRole('list', { name: 'Tasks' });
        expect(
          within(checklist)
            .getAllByRole('listitem')
            .map((item) => item.textContent),
        ).toEqual(['done: Sketch the profile', 'in progress: Extrude the boss', 'pending: Fillet the edges']);
      });

      it('should pop back to the chat on Back and give focus back to the title', async () => {
        renderDocked();

        tap(title());
        tap(within(await page()).getByRole('button', { name: 'Back' }));
        await waitFor(() => {
          expect(screen.queryByRole('region', { name: 'Tasks' })).toBeNull();
        });
        expect(document.querySelectorAll('[data-slot=drawer-content]')).toHaveLength(1);
        expect(document.querySelector('[data-slot=drawer-content]')).not.toHaveAttribute('data-pushed');
        expect(title()).toHaveAttribute('aria-expanded', 'false');
        await waitFor(() => {
          expect(title()).toHaveFocus();
        });
      });

      it('should pop back on Escape', async () => {
        renderDocked();

        tap(title());
        fireEvent.keyDown(await page(), { key: 'Escape' });
        await waitFor(() => {
          expect(screen.queryByRole('region', { name: 'Tasks' })).toBeNull();
        });
        await waitFor(() => {
          expect(title()).toHaveFocus();
        });
      });
    });

    it('should read a check once every task is done', () => {
      tasks.items = threeTasks.map((task) => ({ ...task, status: 'done' }));
      render(<ChatTitleBar />);

      const capsule = screen.getByRole('button', { name: 'Bracket design, 3 of 3 tasks done' });
      expect(within(capsule).getByText('3/3')).toBeInTheDocument();
      expect(capsule.querySelector('[data-slot=task-glyph]')).toHaveClass('lucide-circle-check');
    });

    it('should keep a chat with no tasks a plain title that opens nothing', () => {
      tasks.items = undefined;
      render(<ChatTitleBar />);

      expect(screen.getByText('Bracket design')).toHaveAttribute('data-slot', 'chat-title');
      expect(screen.queryByRole('button', { name: /Bracket design/u })).toBeNull();
    });

    it('should rename in place from Options', async () => {
      const user = userEvent.setup();
      render(<ChatTitleBar />);

      await user.click(screen.getByRole('button', { name: 'Rename' }));
      expect(screen.getByRole('textbox', { name: 'Chat name' })).toBeInTheDocument();
    });

    it('should leave the desktop title a plain name with no capsule or Tasks sheet (R2-3)', () => {
      sidebar.isMobile = false;
      render(<ChatTitleBar />);

      expect(screen.queryByRole('button', { name: /tasks done/u })).not.toBeInTheDocument();
      expect(screen.getByText('Bracket design').tagName).toBe('SPAN');
      expect(document.querySelector('[data-slot=chat-header-bar]')).toBeNull();
    });
  });
});
