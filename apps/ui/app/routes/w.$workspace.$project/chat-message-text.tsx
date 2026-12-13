import type { TextUIPart } from 'ai';
import { memo, useMemo } from 'react';
import { normalizeLatexDelimiters } from '@taucad/agent-host';
import { MarkdownViewerChat } from '@taucad/chat-surfaces/components/markdown/markdown-viewer-chat';

export const ChatMessageText = memo(function ({
  part,
  isMessageActive,
}: {
  readonly part: TextUIPart;
  readonly isMessageActive: boolean;
}): React.JSX.Element | undefined {
  const isStreaming = isMessageActive && part.state !== 'done';
  // The durable reply keeps the provider's bytes; the delimiters the renderer reads are applied here.
  const text = useMemo(() => normalizeLatexDelimiters(part.text), [part.text]);
  /* A block that draws nothing renders no element: an empty child of the answer's stack would still take its gap. */
  if (text.trim() === '') {
    return undefined;
  }
  return (
    <MarkdownViewerChat isStreaming={isStreaming} isStreamingFade={isStreaming}>
      {text}
    </MarkdownViewerChat>
  );
});
