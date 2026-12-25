import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { exampleId } from '@taucad/ids/testing';
import { editorPaneIdSchema } from '@taucad/ui-core/types/editor-pane-id';

const documentPane = exampleId(editorPaneIdSchema, 'pane-doc');

vi.mock('#routes/w.$workspace.$project/chat-editor-code-viewer.js', () => ({
  ChatEditorCodeViewer: () => <div role='textbox' aria-label='Source editor' />,
}));
vi.mock('@taucad/chat-surfaces/components/markdown/markdown-viewer-chat', () => ({
  MarkdownViewerChat: ({ children }: { readonly children: React.ReactNode }) => (
    <div data-testid='markdown-preview'>{children}</div>
  ),
}));
const { ChatEditorMarkdownViewer } = await import('#routes/w.$workspace.$project/chat-editor-markdown-viewer.js');

const noop = (): undefined => undefined;

const baseProps = {
  content: '# hello',
  language: 'markdown',
  onApply: noop,
  onHistory: noop,
};

describe('ChatEditorMarkdownViewer', () => {
  it('should render preview by default without inline tabs', () => {
    render(<ChatEditorMarkdownViewer paneId={documentPane} filePath='README.md' {...baseProps} />);

    expect(screen.getByTestId('markdown-preview')).toHaveTextContent('# hello');
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Source editor' })).not.toBeInTheDocument();
  });

  it('should render the source editor when controlled by the pane view', () => {
    render(<ChatEditorMarkdownViewer paneId={documentPane} filePath='README.md' viewId='source' {...baseProps} />);

    expect(screen.getByRole('textbox', { name: 'Source editor' })).toBeInTheDocument();
    expect(screen.queryByTestId('markdown-preview')).not.toBeInTheDocument();
  });
});
