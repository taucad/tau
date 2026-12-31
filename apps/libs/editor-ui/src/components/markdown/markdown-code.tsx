import type { ComponentProps } from 'react';
import { InlineCode } from '@taucad/ui/components/inline-code';
import { extractTextFromChildren } from '@taucad/ui-core/utils/react.utils';
import { CollapsibleCodeBlock } from '#components/ui/collapsible-code-block.js';
import { extractLanguageFromClassName, plaintextHighlightLanguage } from '#lib/code-language-resolution.js';

/**
 * Custom code component for markdown rendering.
 * Renders code blocks with syntax highlighting using CollapsibleCodeBlock,
 * and inline code using InlineCode.
 */
export function MarkdownCode({
  children,
  className,
  node: _node,
  ...rest
}: ComponentProps<'code'> & { readonly node?: unknown }): React.JSX.Element {
  const language = extractLanguageFromClassName(className);
  const written = extractTextFromChildren(children);
  const text = written.replace(/\n$/, '');

  // Render as code block with syntax highlighting if language is detected
  if (language) {
    return <CollapsibleCodeBlock language={language} title={language} text={text} className={className ?? ''} />;
  }

  // A fenced block that names no language. Only a block has line breaks: Markdown makes them spaces in inline code.
  if (written.includes('\n')) {
    return (
      <CollapsibleCodeBlock
        language={plaintextHighlightLanguage}
        title='text'
        text={text}
        className={className ?? ''}
      />
    );
  }

  // Render as inline code
  return (
    <InlineCode {...rest} className={className}>
      {children}
    </InlineCode>
  );
}
