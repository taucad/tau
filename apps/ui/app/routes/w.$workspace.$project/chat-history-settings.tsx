import { useCallback, useRef } from 'react';
import { Archive, Download, Pencil, SquarePen } from 'lucide-react';
import { MoreIcon } from '@taucad/ui/components/more-icon';
import { FloatingPanelMenuButton } from '#components/ui/floating-panel.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { useChatContext, useChatSelector } from '#hooks/use-chat.js';
import { useChatRecords } from '#hooks/use-chat-records.js';
import { useProject } from '#hooks/use-project.js';
import { ChatOptionsMeta } from '#routes/w.$workspace.$project/chat-options-meta.js';
import { useOpenNewChat } from '#routes/w.$workspace.$project/use-open-new-chat.js';
import { downloadBlob } from '@taucad/utils/file';
import { serializeTranscript } from '#utils/chat.utils.js';
import { toSnakeCase } from '@taucad/ui-core/utils/string.utils';
import { useSearchParameter } from '#hooks/use-search-parameter.js';
import { searchParameterName } from '@taucad/ui-core/constants/search-parameter.constants';
import { flagParameter } from '@taucad/ui-core/utils/search-parameter.codecs';

/**
 * The active chat's transcript export, which the chat's Options menu offers.
 *
 * @returns Whether there is a transcript to export, and the action that downloads it as Markdown.
 */
export function useExportTranscript(): { readonly canExport: boolean; readonly exportTranscript: () => void } {
  const { persistenceActorRef, activeChatId } = useChatContext();
  const messages = useChatSelector((state) => state.messages);
  const { projectId } = useProject();
  const { chats } = useChatRecords(projectId);
  const chatName = chats.find((c) => c.id === activeChatId)?.name ?? 'Chat Transcript';

  const exportTranscript = useCallback(() => {
    if (!persistenceActorRef) {
      return;
    }
    const transcript = serializeTranscript(messages, chatName);
    const blob = new Blob([transcript], {
      type: 'text/markdown;charset=utf-8',
    });
    const timestamp = new Date().toISOString().slice(0, 16).replaceAll(':', '-');
    const snakeName = toSnakeCase(chatName) || 'chat_transcript';
    downloadBlob(blob, `${snakeName}_${timestamp}.md`);
  }, [messages, persistenceActorRef, chatName]);

  return { canExport: Boolean(persistenceActorRef) && messages.length > 0, exportTranscript };
}

/**
 * The chat's Options menu (OP53): New chat, Rename and Export transcript, then
 * Archived chats and the chat's activity, model and credits as a read-only
 * block. Export transcript is a desktop action: below `md` its row is hidden by
 * class, with no width check in script.
 *
 * @param props - `onRename` opens the header's inline editor.
 * @returns The ⋯ trigger and its menu.
 */
export function ChatHistorySettings({ onRename }: { readonly onRename: () => void }): React.ReactNode {
  const { canExport, exportTranscript } = useExportTranscript();
  const { openNewChat, isReady: canOpenNewChat } = useOpenNewChat();
  const [, setArchivedChats] = useSearchParameter(searchParameterName.archivedChats, flagParameter, {
    history: 'push',
  });
  const isRenamePending = useRef(false);

  return (
    <DropdownMenu modal={false}>
      {/* From `md` the 28 px control reaches 8 px into the free header around it; the phone's 44 px circle needs none. */}
      <FloatingPanelMenuButton asChild tooltip='Options' aria-label='Options' className='touch-reach-2'>
        <DropdownMenuTrigger>
          <MoreIcon className='size-4' />
        </DropdownMenuTrigger>
      </FloatingPanelMenuButton>
      <DropdownMenuContent
        align='end'
        side='bottom'
        className='w-56'
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          /* Rename starts once the menu has gone: on a phone the menu is a page pushed in the chat's drawer, and an
             editor mounted while it shows could not take focus, which the closing page then returned to ⋯. */
          if (isRenamePending.current) {
            isRenamePending.current = false;
            onRename();
          }
        }}
      >
        <DropdownMenuItem
          disabled={!canOpenNewChat}
          onSelect={() => {
            void openNewChat();
          }}
        >
          <SquarePen />
          New chat
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            isRenamePending.current = true;
          }}
        >
          <Pencil />
          Rename
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canExport} className='max-md:hidden' onSelect={exportTranscript}>
          <Download />
          Export transcript
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => {
            setArchivedChats(true);
          }}
        >
          <Archive />
          Archived chats
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className='font-normal'>
          <ChatOptionsMeta />
        </DropdownMenuLabel>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
