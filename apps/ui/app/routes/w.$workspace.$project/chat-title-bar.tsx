import { useMemo, useState } from 'react';
import { useSelector } from '@xstate/react';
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
import {
  FloatingPanelButtonGroup,
  FloatingPanelContentHeaderActions,
  PaneHeader,
} from '#components/ui/floating-panel.js';
import { useSidebar } from '#components/ui/sidebar.js';
import { ChatLaneToggle, LaneHairline } from '#routes/w.$workspace.$project/chat-lane-toggle.js';
import { useWorkspaceLanes } from '#routes/w.$workspace.$project/project-workspace-context.js';

const newChatKeyCombination = {
  key: 'c',
  ctrlKey: true,
  shiftKey: true,
} satisfies KeyCombination;

/**
 * The chat pane's header (`PaneHeader`): the active chat's name, renamed in place the
 * way a sidebar row is, with the chat menu at the end. On desktop the row opens
 * with the chat lane toggle, on the pixel it holds in the viewer's tab bar
 * while the lane is closed, so it replaces a generic close control; mobile has
 * no lanes and keeps Close. Chat collection navigation lives in the
 * sidebar, and ⌃⇧C opens a new chat; with the sidebar collapsed a hairline
 * sets the toggle apart from the host's titlebar controls. On a phone
 * the header lays out as every pane's does (Rule 6a): Close at the start, the chat title capsule
 * with its tasks in the centre, which opens the Tasks sheet (OP36, OP55), and
 * Options at the end (OP53); no list of the project's chats (the sidebar has it).
 */
export function ChatTitleBar({
  className,
  closeShortcut,
}: {
  readonly className?: string;
  /** The formatted key combination that toggles the chat, for Close's tooltip. */
  readonly closeShortcut?: string;
}): React.JSX.Element {
  const { isMobile, open: isSidebarOpen } = useSidebar();
  // One toggle in the document at a time: the viewer's tab bar holds it while the lane is hidden.
  const { chat: isChatVisible } = useWorkspaceLanes();
  const { openNewChat } = useOpenNewChat();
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
      <PaneHeader
        title='Chat'
        className={className}
        closeShortcut={closeShortcut}
        titleControl={renameEditor ?? <ChatTasksTitle name={name} isGeneratingName={isGeneratingName} />}
        actions={<ChatHistorySettings onRename={startRename} />}
      />
    );
  }

  return (
    <PaneHeader
      title='Chat'
      className={className}
      hasClose={false}
      lead={
        isChatVisible ? (
          <>
            {/* The host's titlebar controls end one row-gap before the header's first child. */}
            {isSidebarOpen ? null : <LaneHairline />}
            <ChatLaneToggle place='lane' />
          </>
        ) : null
      }
      titleControl={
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
      }
    />
  );
}
