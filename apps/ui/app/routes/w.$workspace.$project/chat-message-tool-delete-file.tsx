import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import {
  CollapsibleFileOperation,
  countTextLines,
  fileAction,
  fileOperationIcons,
} from '#components/chat/chat-tool-file-operation.js';

export function ChatMessageToolDeleteFile({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.deleteFile>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      // A path still streaming in is half a name: the row names the file once the call is complete.
      const targetFile = part.state === 'input-available' ? part.input.targetFile : '';
      return <CollapsibleFileOperation operation='delete' targetFile={targetFile} toolStatus={part.state} />;
    }

    case 'output-available': {
      const { diffStats } = part.output;
      return (
        <CollapsibleFileOperation
          operation='delete'
          targetFile={part.input.targetFile}
          toolStatus={part.state}
          {...(diffStats === undefined
            ? {}
            : { diffStats: { ...diffStats, linesAdded: 0, linesRemoved: countTextLines(diffStats.originalContent) } })}
        />
      );
    }

    case 'output-error': {
      return (
        <ChatToolError
          errorText={part.errorText}
          icon={fileOperationIcons.delete}
          noun='file deletion'
          action={fileAction('delete', part.input?.targetFile)}
        />
      );
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.deleteFile} state: ${part.state}`);
    }
  }
}
