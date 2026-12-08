import { FolderOpen, Folder } from 'lucide-react';
import type { ReactNode } from 'react';
import type { DirectoryEntry } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
  ChatToolCardList,
  ChatToolCardListItem,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolAction, ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import { ChatToolMoreCount, countOf, isProjectRoot } from '#components/chat/chat-tool-file-operation.js';
import { FileLink } from '@taucad/files-ui/components/files/file-link';
import { DirectoryLink } from '#components/files/directory-link.js';
import { FileExtensionIcon } from '@taucad/ui-kit/icons/file-extension-icon';
import { formatToolFileMetadata } from '@taucad/project-workspace/utils/chat-tool-file-metadata';

/** The most entries a listing draws; the rest are counted beneath it. */
const shownEntryLimit = 50;

/**
 * Joins a parent directory path with a basename. Tolerates root-listing
 * conventions (`''`, `'/'`, `'.'`) and trailing slashes returned by the
 * `list_directory` tool.
 */
function joinChildPath(parent: string, name: string): string {
  if (isProjectRoot(parent)) {
    return name;
  }

  return `${parent.replace(/\/$/, '')}/${name}`;
}

/** A listed folder as the header names it: `the project root`, or its path as a link that reveals it. */
function FolderName({ path }: { readonly path: string | undefined }): ReactNode {
  if (path === undefined || isProjectRoot(path)) {
    return 'the project root';
  }
  const display = path.replace(/\/$/u, '');
  return <DirectoryLink path={display}>{display}</DirectoryLink>;
}

function EntryRow({ entry, parent }: { readonly entry: DirectoryEntry; readonly parent: string }): ReactNode {
  const childPath = joinChildPath(parent, entry.name);
  if (entry.type === 'dir') {
    return (
      <ChatToolCardListItem icon={Folder}>
        <span title={childPath}>
          <DirectoryLink path={childPath}>{entry.name}</DirectoryLink>
        </span>
      </ChatToolCardListItem>
    );
  }
  return (
    <ChatToolCardListItem iconNode={<FileExtensionIcon filename={entry.name} className='mt-0.5 size-3 shrink-0' />}>
      <span title={childPath}>
        <FileLink path={childPath}>{entry.name}</FileLink>
      </span>
      <span className='ml-1.5 text-muted-foreground/70'>{formatToolFileMetadata(entry)}</span>
    </ChatToolCardListItem>
  );
}

function PendingRow({ children }: { readonly children: ReactNode }): React.JSX.Element {
  return (
    <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={FolderOpen} />
        <ChatToolCardTitle>{children}</ChatToolCardTitle>
      </ChatToolCardHeader>
    </ChatToolCard>
  );
}

export function ChatMessageToolListDirectory({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.listDirectory>;
}): ReactNode {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      if (part.state === 'input-streaming') {
        return (
          <PendingRow>
            <ChatToolLabel verb='Listing a folder…' />
          </PendingRow>
        );
      }
      return (
        <PendingRow>
          <ChatToolLabel verb='Listing'>
            <ChatToolDescription>
              <FolderName path={part.input.path} />…
            </ChatToolDescription>
          </ChatToolLabel>
        </PendingRow>
      );
    }

    case 'output-available': {
      const { output } = part;
      const { entries, path } = output;

      if (entries.length === 0) {
        return (
          <ChatToolCard variant='minimal' status='ready' isCollapsible={false}>
            <ChatToolCardHeader>
              <ChatToolCardIcon icon={FolderOpen} />
              <ChatToolCardTitle>
                <ChatToolDescription>
                  {isProjectRoot(path) ? 'The project root' : <FolderName path={path} />}{' '}
                  <ChatToolAction>is empty</ChatToolAction>
                </ChatToolDescription>
              </ChatToolCardTitle>
            </ChatToolCardHeader>
          </ChatToolCard>
        );
      }

      // Folders first, then files, each by name.
      const sortedEntries = [...entries].sort((a, b) => {
        if (a.type !== b.type) {
          return a.type === 'dir' ? -1 : 1;
        }

        return a.name.localeCompare(b.name);
      });
      const shown = sortedEntries.slice(0, shownEntryLimit);

      return (
        <ChatToolCard variant='minimal' status='ready' isDefaultOpen={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={FolderOpen} />
            <ChatToolCardTitle>
              <ChatToolLabel verb='Listed'>
                <ChatToolDescription>
                  {countOf(entries.length, 'item')} in <FolderName path={path} />
                </ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          <ChatToolCardContent>
            <ChatToolCardList maxHeight='max-h-48'>
              {shown.map((entry) => (
                <EntryRow key={entry.name} entry={entry} parent={path} />
              ))}
            </ChatToolCardList>
            <ChatToolMoreCount count={sortedEntries.length - shown.length} singular='item' />
          </ChatToolCardContent>
        </ChatToolCard>
      );
    }

    case 'output-error': {
      const path = part.input?.path;
      return (
        <ChatToolError
          errorText={part.errorText}
          icon={FolderOpen}
          noun='directory list'
          action={isProjectRoot(path) ? 'list the project root' : `list ${String(path).replace(/\/$/u, '')}`}
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.listDirectory} state: ${part.state}`);
    }
  }
}
