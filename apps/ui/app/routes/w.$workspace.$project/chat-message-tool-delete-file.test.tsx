// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { ChatMessageToolDeleteFile } from '#routes/w.$workspace.$project/chat-message-tool-delete-file.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('#hooks/use-cookie.js', () => ({
  useCookie: () => [false, vi.fn(), vi.fn()],
}));
vi.mock('@taucad/ui-kit/icons/file-extension-icon', () => ({ FileExtensionIcon: () => undefined }));
vi.mock('@taucad/editor-ui/components/code/diff-viewer', () => ({
  DiffViewer: ({ originalContent }: { readonly originalContent: string }) => <pre>{originalContent}</pre>,
  getFirstChangedLine: () => 1,
  getDiffLineCount: () => 1,
}));

type DeleteInvocation = ToolInvocation<typeof toolName.deleteFile>;
type DeleteOutputAvailable = Extract<DeleteInvocation, { state: 'output-available' }>;
const completed = (targetFile = 'lib/skids.ts'): DeleteOutputAvailable => ({
  toolCallId: 'delete-1',
  state: 'output-available',
  input: { targetFile },
  output: { message: 'deleted' },
});
const renderDelete = (part: DeleteInvocation) =>
  render(
    <TooltipProvider>
      <ChatMessageToolDeleteFile part={admittedForTest(admittedForTest(part))} />
    </TooltipProvider>,
  );
afterEach(cleanup);

describe('ChatMessageToolDeleteFile', () => {
  it('should render a minimal deletion row without an empty toggle when no snapshot exists', () => {
    renderDelete(completed());
    expect(screen.getByText('Deleted')).toBeVisible();
    expect(screen.getByText('skids.ts')).toBeVisible();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('should count the deleted lines without a trailing-newline line and show the content on the first open', async () => {
    const user = userEvent.setup();
    const part = completed();
    part.output.diffStats = {
      linesAdded: 0,
      linesRemoved: 4,
      originalContent: 'one\ntwo\nthree\n',
      modifiedContent: '',
    };
    renderDelete(part);
    await user.click(screen.getByRole('button', { name: 'Deleted skids.ts · -3' }));
    const card = screen.getByRole('region', { name: 'Deleted lib/skids.ts' });
    // One open shows what went: no second toggle, no Open or Copy for a file that is gone.
    expect(within(card).getByText(/one/u)).toBeVisible();
    expect(within(card).queryByRole('button', { name: /deleted/u })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Open in viewer' })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Copy file contents' })).not.toBeInTheDocument();
  });

  it('should keep a pending deletion on one line, named only once its path is complete', () => {
    const { rerender } = renderDelete({
      toolCallId: 'delete-1',
      state: 'input-streaming',
      input: { targetFile: 'sk' },
    });
    expect(screen.getByText('Deleting a file…')).toBeVisible();
    expect(screen.queryByText('sk')).not.toBeInTheDocument();
    rerender(
      <TooltipProvider>
        <ChatMessageToolDeleteFile
          part={admittedForTest({
            toolCallId: 'delete-1',
            state: 'input-available',
            input: { targetFile: 'lib/skids.ts' },
          })}
        />
      </TooltipProvider>,
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByTitle('lib/skids.ts')).toHaveTextContent('skids.ts');
  });

  it('should say which file it could not delete and why, never the host code', async () => {
    const user = userEvent.setup();
    renderDelete({
      toolCallId: 'delete-1',
      state: 'output-error',
      input: { targetFile: 'lib/skids.ts' },
      errorText: JSON.stringify({
        success: false,
        errorCode: 'FILE_NOT_FOUND',
        message: 'File not found: `lib/skids.ts`',
      }),
    });
    const trigger = screen.getByRole('button', { name: /^Couldn.t delete skids\.ts · not found$/u });
    expect(trigger).not.toHaveTextContent('FILE_NOT_FOUND');
    await user.click(trigger);
    // Opened, the card explains in Tau's words; the host's message is debug detail only.
    expect(screen.getByText(/There.s nothing at that path\./u)).toBeVisible();
    expect(screen.queryByText('lib/skids.ts', { selector: 'code' })).not.toBeInTheDocument();
  });
});
