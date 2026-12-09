import { FileText } from 'lucide-react';
import type { ReadFileOutput } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName, fileUnchangedMarker } from '@taucad/chat/constants';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { countOf } from '@taucad/chat-ui/utils/count-of';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import {
  FileName,
  countTextLines,
  fileAction,
  fileNameOf,
  formatLineRange,
} from '#components/chat/chat-tool-file-operation.js';

/** The hint the host appends to a capped slice: `\n\ntruncated; continue with offset=N`. */
const continuationHintPattern = /\n\ntruncated; continue with offset=\d+$/u;

/** The range a pending read asks for, in the cards' one range style. */
const requestedRange = (offset?: number, limit?: number): string | undefined => {
  if (offset === undefined && limit === undefined) {
    return undefined;
  }
  const start = offset ?? 1;
  return limit === undefined ? `from L${String(start)}` : formatLineRange(start, start + limit - 1);
};

type ReadSummary = Readonly<{
  verb: string;
  /** What follows the file's name, as part of the target: a range. */
  detail?: string;
  /** The headline's outcome, read after " · ": `42 lines`, `partial`, `again, unchanged`, `empty`. */
  outcome?: string;
}>;

/**
 * What a settled read returned, in words: the lines it holds (counted from the
 * content actually returned, without the host's continuation hint), whether it
 * is only part of the file, and the cached and empty cases.
 */
export const summarizeRead = (output: ReadFileOutput, input: { offset?: number; limit?: number }): ReadSummary => {
  if (fileUnchangedMarker.matches(output.content)) {
    return { verb: 'Read', outcome: 'again, unchanged' };
  }
  // The host appends its hint only to a capped slice, and flags it; a whole file may end in those words itself.
  const isTruncated = output.truncated === true;
  const content = isTruncated ? output.content.replace(continuationHintPattern, '') : output.content;
  const start = output.startLine ?? input.offset ?? 1;
  // A slice that reaches the file's end carries its final newline: that ends the last line, it is not one more.
  const lines = isTruncated ? content.split('\n').length : countTextLines(content);
  if (lines === 0) {
    return start <= 1 ? { verb: 'Read', outcome: 'empty' } : { verb: 'Read', detail: `nothing from L${String(start)}` };
  }
  const end = start + lines - 1;
  if (isTruncated) {
    return {
      verb: 'Read',
      detail: `${formatLineRange(start, end)} of ${countOf(output.totalLines, 'line')}`,
      outcome: 'partial',
    };
  }
  const isWholeFile = start === 1 && input.offset === undefined && input.limit === undefined;
  return isWholeFile
    ? { verb: 'Read', outcome: countOf(lines, 'line') }
    : { verb: 'Read', detail: formatLineRange(start, end) };
};

function ReadRow({
  status,
  children,
}: {
  readonly status: 'loading' | 'ready';
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <ChatToolCard variant='minimal' status={status} isCollapsible={false}>
      <ChatToolCardHeader>
        <ChatToolCardIcon icon={FileText} />
        <ChatToolCardTitle>{children}</ChatToolCardTitle>
      </ChatToolCardHeader>
    </ChatToolCard>
  );
}

type ReadPart = AdmittedToolPart<typeof toolName.readFile>;

/** A read still arriving: the verb alone until the path is whole, then the file and the range it asks for. */
function PendingRead({
  part,
}: {
  readonly part: Extract<ReadPart, { state: 'input-streaming' | 'input-available' }>;
}): React.JSX.Element {
  // A path still streaming in is half a name: the row names the file once the call is complete.
  const input = part.state === 'input-available' ? part.input : undefined;
  if (input === undefined || input.targetFile === '') {
    return (
      <ReadRow status='loading'>
        <ChatToolLabel verb='Reading a file…' />
      </ReadRow>
    );
  }
  const range = requestedRange(input.offset, input.limit);
  const rest = `${range === undefined ? '' : ` ${range}`}…`;
  return (
    <ReadRow status='loading'>
      <ChatToolHeadline
        verb='Reading'
        target={
          <>
            <FileName path={input.targetFile} />
            {rest}
          </>
        }
        targetText={`${fileNameOf(input.targetFile)}${rest}`}
      />
    </ReadRow>
  );
}

export function ChatMessageToolReadFile({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.readFile>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return <PendingRead part={part} />;
    }

    case 'output-available': {
      const { input, output } = part;
      const summary = summarizeRead(output, input);
      const detail = summary.detail === undefined ? '' : ` ${summary.detail}`;
      return (
        <ReadRow status='ready'>
          <ChatToolHeadline
            verb={summary.verb}
            target={
              <>
                <FileName isLink path={input.targetFile} lineNumber={output.startLine ?? input.offset ?? 1} />
                {detail}
              </>
            }
            targetText={`${fileNameOf(input.targetFile)}${detail}`}
            outcome={summary.outcome}
          />
        </ReadRow>
      );
    }

    case 'output-error': {
      return (
        <ChatToolError errorText={part.errorText} action={fileAction('read', part.input?.targetFile)} />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.readFile} state: ${part.state}`);
    }
  }
}
