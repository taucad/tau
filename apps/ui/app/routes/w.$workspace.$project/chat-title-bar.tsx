import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { SquarePen } from 'lucide-react';
import { useSelector } from '@xstate/react';
import { HeaderBar } from '@taucad/ui/components/header-bar';
import { cn } from '@taucad/ui/utils/cn';
import { ChatHistorySettings } from '#routes/w.$workspace.$project/chat-history-settings.js';
import { ChatTasksTitle } from '#routes/w.$workspace.$project/chat-tasks-sheet.js';
import { useActiveChatNaming } from '#routes/w.$workspace.$project/use-active-chat-naming.js';
import { useOpenNewChat } from '#routes/w.$workspace.$project/use-open-new-chat.js';
import { useChats } from '#hooks/use-chats.js';
import { useChatRecords } from '#hooks/use-chat-records.js';
import { useChatSelector } from '#hooks/use-chat.js';
import { useKeybinding } from '@taucad/ui/components/keyboard';
import { useProject } from '#hooks/use-project.js';
import type { KeyCombination } from '@taucad/ui/utils/keys';
import { InlineTextEditor } from '#components/inline-text-editor.js';
import { sidebarRowEditorClass } from '#components/nav/sidebar-row.js';
import { FloatingPanelButtonGroup, FloatingPanelContentHeaderActions } from '#components/ui/floating-panel.js';
import { PaneButton } from '@taucad/workbench-panes/components/pane-button';
import { useSidebar } from '#components/ui/sidebar.js';
import { ChatLaneToggle } from '#routes/w.$workspace.$project/chat-lane-toggle.js';
import { useWorkspaceLanes } from '#routes/w.$workspace.$project/project-workspace-context.js';

const newChatKeyCombination = {
  key: 'c',
  ctrlKey: true,
  shiftKey: true,
} satisfies KeyCombination;

/**
 * The chat pane's one header row: the active chat's name, renamed in place the
 * way a sidebar row is, with the chat menu at the end. On desktop the row opens
 * with the chat lane toggle, on the pixel it holds in the viewer's tab bar
 * while the lane is closed, so it replaces a generic close control; mobile has
 * no lanes and keeps `closeButton`. Chat collection navigation lives in the
 * sidebar; with the sidebar collapsed "New chat" follows the toggle. On a phone
 * the row is a `HeaderBar` (Rule 6): Close at the start, the chat title capsule
 * with its tasks in the centre, which opens the Tasks sheet (OP36, OP55), and
 * Options at the end (OP53); no list of the project's chats (the sidebar has it).
 */
export function ChatTitleBar({ closeButton }: { readonly closeButton?: ReactNode }): React.JSX.Element {
  const { isMobile, open: isSidebarOpen } = useSidebar();
  // One toggle in the document at a time: the viewer's tab bar holds it while the lane is hidden.
  const { chat: isChatVisible } = useWorkspaceLanes();
  const { openNewChat, isReady: canOpenNewChat } = useOpenNewChat();
  const { editorRef, projectRef, projectId } = useProject();
  const activeChatId = useSelector(editorRef, (state) => state.context.focusedChatId);
  const isProjectLoading = useSelector(projectRef, (state) => state.context.isLoading);
  const { chats, isLoading: isChatsLoading } = useChatRecords(projectId);
  const { applyGeneratedChatName, updateChatName } = useChats(projectId, { enabled: false });
  const firstMessage = useChatSelector((state) => state.messages[0]);
  const isAwaitingFirstStep = useChatSelector((state) => state.status === 'submitted');
  const activeChat = useMemo(() => chats.find((chat) => chat.id === activeChatId), [chats, activeChatId]);
  const isGeneratingName = useActiveChatNaming({
    activeChat,
    firstMessage,
    isProjectLoading,
    isChatsLoading,
    isAwaitingFirstStep,
    applyGeneratedChatName,
  });
  const [isRenaming, setIsRenaming] = useState(false);
  const name = activeChat?.name ?? 'Chat';

  const createAndOpenChat = async (): Promise<void> => openNewChat();

  useKeybinding(newChatKeyCombination, createAndOpenChat);

  const startRename = (): void => {
    if (activeChat) {
      setIsRenaming(true);
    }
  };

  const renameEditor =
    isRenaming && activeChat ? (
      <InlineTextEditor
        value={activeChat.name}
        variant='ghost'
        shouldStartEditing
        ariaLabel='Chat name'
        // A field inside the desktop drag region cannot be typed into or selected.
        className={cn(sidebarRowEditorClass, '[app-region:no-drag]')}
        onSave={async (next) => {
          await updateChatName(activeChat.id, next);
        }}
        onEditingChange={(isEditing) => {
          if (!isEditing) {
            setIsRenaming(false);
          }
        }}
      />
    ) : undefined;

  if (isMobile) {
    return (
      <HeaderBar
        data-slot='chat-header-bar'
        /* The drawer header already insets its row 8px at the start and 16px at the end. */
        className='min-w-0 flex-1 self-stretch pr-0 pl-2'
        start={closeButton}
        end={<ChatHistorySettings onRename={startRename} />}
      >
        {renameEditor ?? <ChatTasksTitle name={name} isGeneratingName={isGeneratingName} />}
      </HeaderBar>
    );
  }

  return (
    <>
      {isChatVisible ? <ChatLaneToggle place='lane' /> : null}
      {isSidebarOpen ? null : (
        <PaneButton aria-label='New chat' disabled={!canOpenNewChat} tooltip='New chat' onClick={createAndOpenChat}>
          <SquarePen aria-hidden className='size-3.5 translate-y-[0.5px]' />
        </PaneButton>
      )}
      <div
        className={cn(
          'relative flex min-w-0 flex-1 items-center self-stretch',
          // The editor draws no outline of its own (the sidebar's row does the same).
          isRenaming && 'rounded-sm focus-outline',
        )}
      >
        {renameEditor ?? (
          <span className='fade-label flex-1 text-sm font-medium'>
            {/* The text, not its box, leaves the drag region: a double-click on a macOS drag
                region zooms the window, and the rest of the row still drags it. */}
            {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Rename remains in the keyboard-accessible menu. */}
            <span
              className={cn('text-foreground [app-region:no-drag]', isGeneratingName && 'animate-pulse')}
              aria-busy={isGeneratingName}
              onDoubleClick={startRename}
            >
              {name}
            </span>
          </span>
        )}
        <FloatingPanelContentHeaderActions
          className={cn(
            !isRenaming && 'md:absolute md:inset-y-0 md:right-0',
            // Under touch, Options stands 8 px further in, so its 44 px tap stays inside the lane (Rule 1).
            !isRenaming && 'md:pointer-coarse:right-2',
            // A touch tablet keeps the desktop row but has no hover to reveal its menu (I2, D12).
            'pointer-coarse:opacity-100',
          )}
        >
          <FloatingPanelButtonGroup>
            <ChatHistorySettings onRename={startRename} />
          </FloatingPanelButtonGroup>
        </FloatingPanelContentHeaderActions>
      </div>
    </>
  );
}
