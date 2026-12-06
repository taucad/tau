import { Pencil } from 'lucide-react';
import type { AdmittedToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { toolName } from '@taucad/chat/constants';
import { CollapsibleFileOperation } from '#components/chat/chat-tool-file-operation.js';
import { CopyButton } from '@taucad/ui/components/copy-button';
import { ChatToolError } from '#components/chat/chat-tool-error.js';
import {
  ChatToolCard,
  ChatToolCardHeader,
  ChatToolCardIcon,
  ChatToolCardTitle,
} from '@taucad/chat-ui/components/chat-tool-card';
import { ChatToolDescription } from '@taucad/chat-ui/components/chat-tool-text';
import { ChatToolLabel } from '@taucad/chat-ui/components/chat-tool-label';
import { FileLink } from '@taucad/files-ui/components/files/file-link';

export function ChatMessageToolFileEdit({
  part,
}: {
  readonly part: AdmittedToolPart<typeof toolName.editFile>;
}): React.JSX.Element {
  switch (part.state) {
    case 'input-streaming':
    case 'input-available': {
      const { input } = part;
      // oxlint-disable-next-line typescript/no-deprecated -- Historical Morph inputs remain readable alongside deterministic edits.
      const targetFile = input?.targetFile ?? '';
      const content = input?.newString ?? input?.codeEdit ?? '';

      return (
        <CollapsibleFileOperation operation='edit' targetFile={targetFile} toolStatus={part.state} content={content} />
      );
    }

    case 'output-available': {
      const { input, output } = part;
      // oxlint-disable-next-line typescript/no-deprecated -- Historical completed edits still link to their original target file.
      const { targetFile = '' } = input;
      const { diffStats } = output;

      const isNoOp = diffStats.linesAdded === 0 && diffStats.linesRemoved === 0;
      if (isNoOp) {
        return (
          <ChatToolCard variant='minimal' status='ready' isCollapsible={false}>
            <ChatToolCardHeader>
              <ChatToolCardIcon icon={Pencil} />
              <ChatToolCardTitle>
                <ChatToolLabel verb='Edit attempted, no changes'>
                  <ChatToolDescription>
                    <FileLink path={targetFile}>{targetFile}</FileLink>
                  </ChatToolDescription>
                </ChatToolLabel>
              </ChatToolCardTitle>
            </ChatToolCardHeader>
          </ChatToolCard>
        );
      }

      // Use the actual edited content for display
      const displayContent = diffStats.modifiedContent;

      return (
        <CollapsibleFileOperation
          operation='edit'
          enableFileLink
          targetFile={targetFile}
          toolStatus={part.state}
          content={displayContent}
          diffStats={diffStats}
          actions={
            <CopyButton
              aria-label='Copy'
              size='xs'
              className='**:data-[slot=label]:hidden @xs/code:**:data-[slot=label]:flex'
              getText={() => displayContent}
            />
          }
        />
      );
    }

    case 'output-error': {
      return <ChatToolError errorText={part.errorText} icon={Pencil} noun='file edit' />;
    }

    case 'approval-requested':
    case 'approval-responded':
    case 'output-denied': {
      throw new Error(`Unexpected ${toolName.editFile} state: ${part.state}`);
    }
  }
}
