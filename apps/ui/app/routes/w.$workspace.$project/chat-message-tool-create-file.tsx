import type { DiffStatsWithContent } from '@taucad/chat';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  CollapsibleFileOperation,
  countTextLines,
  fileAction,
  fileOperationIcons,
} from '#components/chat/chat-tool-file-operation.js';
import { ChatToolError } from '#components/chat/chat-tool-error.js';

/**
 * A write's line counts as a person counts them: a final newline ends the last
 * line instead of adding one, and an empty file has none. The host counts
 * `split('\n')` pieces, so a 20-line file with its newline would read `+21`.
 */
export const createdFileStats = (diffStats: DiffStatsWithContent): DiffStatsWithContent => ({
  ...diffStats,
  linesAdded: countTextLines(diffStats.modifiedContent),
  linesRemoved: countTextLines(diffStats.originalContent),
});

type CreatePart = AdmittedToolPart<typeof toolName.createFile>;

/**
 * A write still arriving: the file once its path is whole, and the content as it streams. Props rather than a
 * component, so the pending and settled rows are one `CollapsibleFileOperation` and an opened preview stays open.
 */
const pendingCreateProps = (
  part: Extract<CreatePart, { state: 'input-streaming' | 'input-available' }>,
): React.ComponentProps<typeof CollapsibleFileOperation> => {
  const { input } = part;
  // The path is whole once the call is complete or the content has begun after it.
  const isPathComplete = part.state === 'input-available' || input?.content !== undefined;
  return {
    operation: 'create',
    targetFile: isPathComplete ? (input?.targetFile ?? '') : '',
    toolStatus: part.state,
    content: input?.content ?? '',
  };
};

export function ChatMessageToolCreateFile({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.createFile>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return <CollapsibleFileOperation {...pendingCreateProps(part)} />;
    }

    case 'output-available': {
      const { input, output } = part;
      const { targetFile } = input;
      const diffStats = createdFileStats(output.diffStats);
      const isOverwrite = output.diffStats.linesRemoved > 0 || output.diffStats.originalContent !== '';
      const isEmpty = diffStats.modifiedContent === '';

      if (isEmpty && !isOverwrite) {
        return (
          <CollapsibleFileOperation
            operation='create'
            enableFileLink
            targetFile={targetFile}
            toolStatus={part.state}
            note='empty'
          />
        );
      }

      return (
        <CollapsibleFileOperation
          operation={isOverwrite ? 'replace' : 'create'}
          enableFileLink
          targetFile={targetFile}
          toolStatus={part.state}
          content={diffStats.modifiedContent}
          diffStats={diffStats}
          {...(isEmpty ? { note: 'now empty' } : {})}
        />
      );
    }

    case 'output-error': {
      return (
        <ChatToolError
          errorText={part.errorText}
          icon={fileOperationIcons.create}
          noun='file creation'
          action={fileAction('create', part.input?.targetFile)}
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.createFile} state: ${part.state}`);
    }
  }
}
