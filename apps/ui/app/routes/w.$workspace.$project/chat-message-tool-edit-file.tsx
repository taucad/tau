import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import {
  CollapsibleFileOperation,
  FileName,
  fileAction,
  fileNameOf,
  fileOperationIcons,
} from '#components/chat/chat-tool-file-operation.js';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolHeadline } from '@taucad/chat-ui/components/chat-tool-headline';

type EditPart = AdmittedToolPart<typeof toolName.editFile>;

/**
 * An edit still arriving: the file once its path is whole, and the replacement text as it streams. Props rather than
 * a component, so the pending and settled rows are one `CollapsibleFileOperation` and an opened preview stays open.
 */
const pendingEditProps = (
  part: Extract<EditPart, { state: 'input-streaming' | 'input-available' }>,
): React.ComponentProps<typeof CollapsibleFileOperation> => {
  const { input } = part;
  // The path is whole once the call is complete or the edit text has begun after it.
  const isPathComplete =
    part.state === 'input-available' || input?.oldString !== undefined || input?.newString !== undefined;
  return {
    operation: 'edit',
    targetFile: isPathComplete ? (input?.targetFile ?? '') : '',
    toolStatus: part.state,
    content: input?.newString ?? '',
  };
};

export function ChatMessageToolFileEdit({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.editFile>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      return <CollapsibleFileOperation {...pendingEditProps(part)} />;
    }

    case 'output-available': {
      const { input, output } = part;
      const { targetFile } = input;
      const { diffStats } = output;

      const isNoOp =
        (diffStats.linesAdded === 0 && diffStats.linesRemoved === 0) ||
        diffStats.originalContent === diffStats.modifiedContent;
      if (isNoOp) {
        return (
          <ChatToolCard variant='minimal' status='ready' isCollapsible={false}>
            <ChatToolCardHeader>
              <ChatToolCardIcon icon={fileOperationIcons.edit} />
              <ChatToolCardTitle>
                <ChatToolHeadline
                  verb='No change to'
                  target={<FileName isLink path={targetFile} />}
                  targetText={fileNameOf(targetFile)}
                />
              </ChatToolCardTitle>
            </ChatToolCardHeader>
          </ChatToolCard>
        );
      }

      return (
        <CollapsibleFileOperation
          operation='edit'
          enableFileLink
          targetFile={targetFile}
          toolStatus={part.state}
          content={diffStats.modifiedContent}
          diffStats={diffStats}
          copyContent={diffStats.modifiedContent}
        />
      );
    }

    case 'output-error': {
      return (
        <ChatToolError errorText={part.errorText} action={fileAction('edit', part.input?.targetFile)} />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.editFile} state: ${part.state}`);
    }
  }
}
