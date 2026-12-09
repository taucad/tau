// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { CombinedChatState } from '#hooks/use-chat.js';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { MemoryRouter, useLocation } from 'react-router';

type ChatState = {
  persistenceActorRef: Record<string, unknown> | undefined;
  activeChatId: string;
  messages: CombinedChatState['messages'];
};
const chatState = vi.hoisted((): ChatState => ({ persistenceActorRef: {}, activeChatId: 'chat_active', messages: [] }));
const downloadBlob = vi.fn();
const serializeTranscript = vi.fn(() => '# transcript');
const chats = [{ id: 'chat_active', name: 'Bracket design' }];

vi.mock('#hooks/use-chat.js', () => ({
  useChatContext: () => ({ persistenceActorRef: chatState.persistenceActorRef, activeChatId: chatState.activeChatId }),
  useChatSelector: <Selection,>(selector: (state: Pick<CombinedChatState, 'messages'>) => Selection): Selection =>
    selector({ messages: chatState.messages }),
}));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ projectId: 'proj_one' }),
}));
vi.mock('#hooks/use-chats.js', () => ({
  useChats: () => ({ chats }),
}));
vi.mock('#hooks/use-chat-records.js', () => ({
  useChatRecords: () => ({ chats, isLoading: false, error: undefined }),
}));
vi.mock('@taucad/utils/file', () => ({ downloadBlob }));
vi.mock('#utils/chat.utils.js', () => ({ serializeTranscript }));
const openNewChat = vi.fn(async () => undefined);
vi.mock('#routes/w.$workspace.$project/use-open-new-chat.js', () => ({
  useOpenNewChat: () => ({ openNewChat, isReady: true }),
}));
vi.mock('#routes/w.$workspace.$project/chat-options-meta.js', () => ({
  ChatOptionsMeta: () => <div data-testid='chat-options-meta'>Activity · Runs on · Credits</div>,
}));

const { ChatHistorySettings } = await import('#routes/w.$workspace.$project/chat-history-settings.js');

function renderMenu(onRename = vi.fn()): { readonly onRename: ReturnType<typeof vi.fn> } {
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <MemoryRouter initialEntries={['/?chat=chat_active&workbench=share']}>
      <TooltipProvider>{children}</TooltipProvider>
    </MemoryRouter>
  );
  render(
    <>
      <ChatHistorySettings onRename={onRename} />
      <Location />
    </>,
    { wrapper },
  );
  return { onRename };
}

function Location(): React.JSX.Element {
  return <output aria-label='Current URL'>{useLocation().search}</output>;
}

describe('ChatHistorySettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chatState.persistenceActorRef = {};
    chatState.messages = [];
    chatState.activeChatId = 'chat_active';
  });

  it('should open the Options menu of New chat, Rename, Export transcript, Archived chats and the meta block (OP53)', async () => {
    const user = userEvent.setup();
    renderMenu();

    expect(screen.queryByRole('button', { name: 'Chat options' })).toBeNull();
    const trigger = screen.getByRole('button', { name: 'Options' });
    await user.click(trigger);

    const items = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(items).toEqual(['New chat', 'Rename', 'Export transcript', 'Archived chats']);
    const meta = screen.getByTestId('chat-options-meta');
    expect(screen.getByRole('menu')).toContainElement(meta);
    expect(screen.getByRole('menuitem', { name: 'Export transcript' }).compareDocumentPosition(meta)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('should hide Export transcript below md by class, keeping New chat, Rename and Archived chats (OP53)', async () => {
    const user = userEvent.setup();
    renderMenu();
    await user.click(screen.getByRole('button', { name: 'Options' }));

    expect(screen.getByRole('menuitem', { name: 'Export transcript' })).toHaveClass('max-md:hidden');
    for (const name of ['New chat', 'Rename', 'Archived chats']) {
      expect(screen.getByRole('menuitem', { name })).not.toHaveClass('max-md:hidden');
    }
  });

  it('should start a new chat from the menu (OP53)', async () => {
    const user = userEvent.setup();
    renderMenu();
    await user.click(screen.getByRole('button', { name: 'Options' }));
    await user.click(screen.getByRole('menuitem', { name: 'New chat' }));

    expect(openNewChat).toHaveBeenCalledOnce();
  });

  it('should light the trigger while its menu is open (F7, Rule 8)', async () => {
    const user = userEvent.setup();
    renderMenu();
    const trigger = screen.getByRole('button', { name: 'Options' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger.className).toContain('trigger-open:bg-accent');

    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it('opens the project archive while preserving the current chat and other query state', async () => {
    const user = userEvent.setup();
    renderMenu();
    await user.click(screen.getByRole('button', { name: 'Options' }));
    const menu = screen.getByRole('menu');
    expect(menu.querySelector('[role=separator]')).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Archived chats' }));
    expect(screen.getByRole('status', { name: 'Current URL' })).toHaveTextContent(
      'chat=chat_active&workbench=share&archivedChats=1',
    );
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('should hand Rename to the header and keep Export disabled with no messages', async () => {
    const user = userEvent.setup();
    const { onRename } = renderMenu();

    await user.click(screen.getByRole('button', { name: 'Options' }));
    expect(screen.getByRole('menuitem', { name: 'Export transcript' })).toHaveAttribute('aria-disabled', 'true');

    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    expect(onRename).toHaveBeenCalledOnce();
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it('should export a transcript named after the chat once it has messages', async () => {
    const user = userEvent.setup();
    chatState.messages = [{ id: 'm1', role: 'assistant', parts: [{ type: 'text', text: 'Authoritative history' }] }];
    renderMenu();

    await user.click(screen.getByRole('button', { name: 'Options' }));
    await user.click(screen.getByRole('menuitem', { name: 'Export transcript' }));

    expect(serializeTranscript).toHaveBeenCalledExactlyOnceWith(chatState.messages, 'Bracket design');
    expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), expect.stringMatching(/^bracket_design_.*\.md$/));
  });
});
