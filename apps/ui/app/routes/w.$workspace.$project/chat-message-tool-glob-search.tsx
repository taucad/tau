import { Files, Folder } from 'lucide-react';
import type { ReactNode } from 'react';
import type { GlobSearchInput } from '@taucad/chat';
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
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import {
  ChatToolMoreCount,
  FilePathRow,
  countOf,
  fileNameOf,
  isProjectRoot,
} from '#components/chat/chat-tool-file-operation.js';
import { DirectoryLink } from '#components/files/directory-link.js';
import { FileExtensionIcon } from '@taucad/ui-kit/icons/file-extension-icon';
import { formatToolFileMetadata } from '@taucad/project-workspace/utils/chat-tool-file-metadata';

/** The most matches a result draws; the rest are counted beneath it. */
const shownEntryLimit = 50;

/** `*.scad` and `**\/*.scad` name a kind of file; any other pattern is quoted as written. */
const extensionPattern = /^(?:\*\*\/)?\*\.([\w-]+)$/u;

/** What a pattern finds, as a phrase: `.scad files`, or `files matching enclosure/**`. */
function FoundNoun({ pattern, count }: { readonly pattern: string; readonly count?: number }): ReactNode {
  const extension = extensionPattern.exec(pattern)?.[1];
  if (extension !== undefined) {
    return count === undefined ? `.${extension} files` : countOf(count, `.${extension} file`);
  }
  const files = count === undefined ? 'files' : countOf(count, 'file');
  return (
    <>
      {files} matching <span className='font-mono'>{pattern}</span>
    </>
  );
}

/** Where the search looked, when it was narrowed: ` in lib/parts`. */
const scopeOf = (input: Pick<GlobSearchInput, 'path'>): string =>
  isProjectRoot(input.path) ? '' : ` in ${String(input.path).replace(/\/$/u, '')}`;

export function ChatMessageToolGlobSearch({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.globSearch>;
}): ReactNode {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      // A pattern still streaming in is half a pattern: the row names it once the call is complete.
      const input = part.state === 'input-available' ? part.input : undefined;
      return (
        <ChatToolCard variant='minimal' status='loading' isCollapsible={false}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Files} />
            <ChatToolCardTitle>
              {input === undefined ? (
                <ChatToolLabel verb='Finding files…' />
              ) : (
                <ChatToolLabel verb='Finding'>
                  <ChatToolDescription>
                    <FoundNoun pattern={input.pattern} />
                    {scopeOf(input)}…
                  </ChatToolDescription>
                </ChatToolLabel>
              )}
            </ChatToolCardTitle>
          </ChatToolCardHeader>
        </ChatToolCard>
      );
    }

    case 'output-available': {
      const { input, output } = part;
      const { entries, totalFiles } = output;
      const shown = entries.slice(0, shownEntryLimit);
      const isEmpty = entries.length === 0;

      return (
        <ChatToolCard variant='minimal' status='ready' isDefaultOpen={false} isCollapsible={!isEmpty}>
          <ChatToolCardHeader>
            <ChatToolCardIcon icon={Files} />
            <ChatToolCardTitle>
              <ChatToolLabel verb={isEmpty ? 'Found no' : 'Found'}>
                <ChatToolDescription>
                  <FoundNoun pattern={input.pattern} {...(isEmpty ? {} : { count: totalFiles })} />
                  {scopeOf(input)}
                </ChatToolDescription>
              </ChatToolLabel>
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          {isEmpty ? undefined : (
            <ChatToolCardContent>
              <ChatToolCardList maxHeight='max-h-48'>
                {shown.map((entry) =>
                  entry.isDirectory === true ? (
                    <ChatToolCardListItem key={entry.path} icon={Folder} className='[&>span]:flex-1'>
                      <FilePathRow
                        path={entry.path}
                        name={<DirectoryLink path={entry.path}>{fileNameOf(entry.path)}</DirectoryLink>}
                      />
                    </ChatToolCardListItem>
                  ) : (
                    <ChatToolCardListItem
                      key={entry.path}
                      className='[&>span]:flex-1'
                      iconNode={<FileExtensionIcon filename={entry.path} className='mt-0.5 size-3 shrink-0' />}
                    >
                      <FilePathRow path={entry.path} meta={formatToolFileMetadata(entry)} />
                    </ChatToolCardListItem>
                  ),
                )}
              </ChatToolCardList>
              <ChatToolMoreCount count={Math.max(totalFiles, entries.length) - shown.length} singular='file' />
            </ChatToolCardContent>
          )}
        </ChatToolCard>
      );
    }

    case 'output-error': {
      const pattern = part.input?.pattern;
      return (
        <ChatToolError
          errorText={part.errorText}
          icon={Files}
          noun='file search'
          action={pattern === undefined ? 'find files' : `find ${pattern}`}
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.globSearch} state: ${part.state}`);
    }
  }
}
