import { useCallback } from 'react';
import { Archive, Download, Pencil } from 'lucide-react';
import { MoreIcon } from '@taucad/ui/components/more-icon';
import { FloatingPanelMenuButton } from '#components/ui/floating-panel.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { useChatContext, useChatSelector } from '#hooks/use-chat.js';
import { useChatRecords } from '#hooks/use-chat-records.js';
import { useProject } from '#hooks/use-project.js';
import { ChatOptionsMeta } from '#routes/w.$workspace.$project/chat-options-meta.js';
import { downloadBlob } from '@taucad/utils/file';
import { serializeTranscript } from '#utils/chat.utils.js';
import { toSnakeCase } from '@taucad/ui-core/utils/string.utils';
import { useSearchParameter } from '#hooks/use-search-parameter.js';
import { searchParameterName } from '@taucad/ui-core/constants/search-parameter.constants';
import { flagParameter } from '@taucad/ui-core/utils/search-parameter.codecs';

/**
 * The active chat's transcript export, shared by the chat menu and the phone chat switcher.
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
 * The chat menu: rename, export, then the chat's activity, model and credits as
 * a read-only block.
 *
 * @param props - `onRename` opens the header's inline editor.
 * @returns The ⋯ trigger and its menu.
 */
export function ChatHistorySettings({ onRename }: { readonly onRename: () => void }): React.ReactNode {
  const { canExport, exportTranscript } = useExportTranscript();
  const [, setArchivedChats] = useSearchParameter(searchParameterName.archivedChats, flagParameter, {
    history: 'push',
  });

  return (
    <DropdownMenu modal={false}>
      <FloatingPanelMenuButton asChild tooltip='Chat options' aria-label='Chat options'>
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
        }}
      >
        <DropdownMenuItem onSelect={onRename}>
          <Pencil />
          Rename
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canExport} onSelect={exportTranscript}>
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
        <ChatOptionsMeta />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
