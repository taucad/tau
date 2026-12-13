import { Files, Folder } from 'lucide-react';
import type { ReactNode } from 'react';
import type { GlobSearchInput } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardBody,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
  ChatToolCardContent,
  ChatToolCardListItem,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolCappedList } from '@taucad/chat-ui/components/chat-tool-capped-list';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { countOf } from '@taucad/chat-ui/utils/count-of';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import {
  FilePathRow,
  fileNameOf,
  folderNotFoundReasons,
  isProjectRoot,
} from '#components/chat/chat-tool-file-operation.js';
import { DirectoryLink } from '#components/files/directory-link.js';
import { FileExtensionIcon } from '@taucad/ui-kit/icons/file-extension-icon';
import { formatToolFileMetadata } from '@taucad/project-workspace/utils/chat-tool-file-metadata';

/** The most matches a result draws; the rest are counted beneath it as not shown. */
const shownEntryLimit = 200;

/** `*.scad` and `**\/*.scad` name a kind of file; any other pattern is quoted as written. */
const extensionPattern = /^(?:\*\*\/)?\*\.([\w-]+)$/u;

/** What a pattern finds, as words: `.scad files`, or `files matching enclosure/**`. */
const foundNounText = (pattern: string, count?: number): string => {
  const extension = extensionPattern.exec(pattern)?.[1];
  if (extension !== undefined) {
    return count === undefined ? `.${extension} files` : countOf(count, `.${extension} file`);
  }
  return `${count === undefined ? 'files' : countOf(count, 'file')} matching ${pattern}`;
};

/** What a pattern finds, as a phrase: `.scad files`, or `files matching enclosure/**` with the pattern in code. */
function FoundNoun({ pattern, count }: { readonly pattern: string; readonly count?: number }): ReactNode {
  if (extensionPattern.test(pattern)) {
    return foundNounText(pattern, count);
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

/** The headline of a search for `pattern`: the verb, then what it found and where, with its words as plain text. */
function GlobHeadline({
  verb,
  input,
  count,
  ellipsis = '',
}: {
  readonly verb: string;
  readonly input: Pick<GlobSearchInput, 'pattern' | 'path'>;
  readonly count?: number;
  readonly ellipsis?: string;
}): React.JSX.Element {
  const scope = `${scopeOf(input)}${ellipsis}`;
  return (
    <ChatToolHeadline
      verb={verb}
      target={
        <>
          <FoundNoun pattern={input.pattern} {...(count === undefined ? {} : { count })} />
          {scope}
        </>
      }
      targetText={`${foundNounText(input.pattern, count)}${scope}`}
    />
  );
}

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
                <GlobHeadline verb='Finding' input={input} ellipsis='…' />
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
              <GlobHeadline
                verb={isEmpty ? 'Found no' : 'Found'}
                input={input}
                {...(isEmpty ? {} : { count: totalFiles })}
              />
            </ChatToolCardTitle>
          </ChatToolCardHeader>
          {isEmpty ? undefined : (
            <ChatToolCardContent>
              <ChatToolCardBody>
                <ChatToolCappedList
                  label='Files found'
                  omitted={Math.max(totalFiles, entries.length) - shown.length}
                  rows={shown.map((entry) =>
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
                />
              </ChatToolCardBody>
            </ChatToolCardContent>
          )}
        </ChatToolCard>
      );
    }

    case 'output-error': {
      const pattern = part.input?.pattern;
      const scope = part.input === undefined ? '' : scopeOf(part.input);
      return (
        <ChatToolError
          errorText={part.errorText}
          action={`${pattern === undefined ? 'find files' : `find ${pattern}`}${scope}`}
          {...(scope === '' ? {} : { reasons: folderNotFoundReasons })}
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
