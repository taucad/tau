// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { ChatMessageToolFileEdit } from '#routes/w.$workspace.$project/chat-message-tool-edit-file.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('#hooks/use-cookie.js', () => ({
  useCookie: () => [false, vi.fn(), vi.fn()],
}));
vi.mock('@taucad/ui-kit/icons/file-extension-icon', () => ({ FileExtensionIcon: () => undefined }));
vi.mock('@taucad/editor-ui/components/code/diff-viewer', () => ({
  DiffViewer: ({ modifiedContent }: { readonly modifiedContent: string }) => (
    <pre data-testid='diff-viewer'>{modifiedContent}</pre>
  ),
  getFirstChangedLine: () => 2,
  getDiffLineCount: () => 3,
}));

type EditFileInvocation = ToolInvocation<typeof toolName.editFile>;
type EditFileOutputAvailable = Extract<EditFileInvocation, { state: 'output-available' }>;

const edited = (overrides: {
  readonly targetFile?: string;
  readonly linesAdded: number;
  readonly linesRemoved: number;
  readonly originalContent?: string;
  readonly modifiedContent?: string;
}): EditFileOutputAvailable => ({
  toolCallId: 'tc_1',
  state: 'output-available',
  input: { targetFile: overrides.targetFile ?? 'enclosure/main.scad', oldString: 'a', newString: 'b' },
  output: {
    diffStats: {
      linesAdded: overrides.linesAdded,
      linesRemoved: overrides.linesRemoved,
      originalContent: overrides.originalContent ?? 'unchanged',
      modifiedContent: overrides.modifiedContent ?? overrides.originalContent ?? 'unchanged',
    },
  },
});

const renderEdit = (part: EditFileInvocation) =>
  render(
    <TooltipProvider>
      <ChatMessageToolFileEdit part={admittedForTest(part)} />
    </TooltipProvider>,
  );

afterEach(() => {
  cleanup();
});

describe('ChatMessageToolFileEdit', () => {
  it('should read a no-op edit as no change to the file, on one line', () => {
    renderEdit(edited({ linesAdded: 0, linesRemoved: 0 }));

    expect(screen.getByText('No change to')).toBeVisible();
    expect(screen.getByTitle('enclosure/main.scad').textContent).toBe('main.scad');
    expect(screen.queryByRole('button', { name: /No change to/u })).not.toBeInTheDocument();
  });

  it('should keep the file and its counts in the header when the row is opened', async () => {
    const user = userEvent.setup();
    renderEdit(edited({ linesAdded: 1, linesRemoved: 1, originalContent: 'a\nb\nc', modifiedContent: 'a\nx\nc' }));

    const trigger = screen.getByRole('button', { name: 'Edited main.scad · +1 -1' });
    await user.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(trigger).toHaveAccessibleName('Edited main.scad · +1 -1');
    const card = screen.getByRole('region', { name: 'Edited enclosure/main.scad' });
    expect(within(card).getByTestId('diff-viewer')).toHaveTextContent('a x c');
  });

  it('should show only the verb while the edit has no file yet, with no empty preview', () => {
    renderEdit({ toolCallId: 'streaming-edit', state: 'input-streaming', input: { targetFile: 'enc' } });

    expect(screen.getByText('Editing a file…')).toBeVisible();
    expect(screen.queryByText('enc')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('should name the file and preview the replacement text while it streams', async () => {
    const user = userEvent.setup();
    renderEdit({
      toolCallId: 'streaming-edit',
      state: 'input-streaming',
      input: { targetFile: 'main.scad', oldString: 'old', newString: 'replacement in progress' },
    });

    await user.click(screen.getByRole('button', { name: /^Editing main\.scad ?…$/u }));
    expect(screen.getByRole('region', { name: 'Editing main.scad' })).toHaveTextContent('replacement in progress');
  });

  it('should keep a preview the reader opened while streaming open once the edit lands', async () => {
    const user = userEvent.setup();
    const view = renderEdit({
      toolCallId: 'tc_1',
      state: 'input-available',
      input: { targetFile: 'enclosure/main.scad', oldString: 'b', newString: 'x' },
    });
    await user.click(screen.getByRole('button', { name: /^Editing main\.scad ?…$/u }));

    view.rerender(
      <TooltipProvider>
        <ChatMessageToolFileEdit
          part={admittedForTest(
            edited({ linesAdded: 1, linesRemoved: 1, originalContent: 'a\nb\nc', modifiedContent: 'a\nx\nc' }),
          )}
        />
      </TooltipProvider>,
    );

    expect(screen.getByRole('button', { name: 'Edited main.scad · +1 -1' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: 'Edited enclosure/main.scad' })).toBeVisible();
  });

  it('should say which file it could not edit and why, never the host code or JSON', () => {
    renderEdit({
      toolCallId: 'failed-edit',
      state: 'output-error',
      input: { targetFile: 'enclosure/main.scad', oldString: 'x', newString: 'y' },
      errorText: JSON.stringify({
        success: false,
        errorCode: 'CONTEXT_NOT_FOUND',
        message: 'oldString was not found in `enclosure/main.scad`.',
      }),
    });

    const trigger = screen.getByRole('button', { name: /^Couldn.t edit main\.scad · text not found$/u });
    expect(trigger).not.toHaveTextContent('CONTEXT_NOT_FOUND');
    expect(trigger).not.toHaveTextContent('{');
  });

  it('should open a failed edit to the reason in Tau’s words, not the host’s message to the model', async () => {
    const user = userEvent.setup();
    renderEdit({
      toolCallId: 'failed-edit',
      state: 'output-error',
      input: { targetFile: 'enclosure/main.scad', oldString: 'x', newString: 'y' },
      errorText: JSON.stringify({
        success: false,
        errorCode: 'CONTEXT_NOT_FOUND',
        message:
          'oldString was not found in `enclosure/main.scad`. Read the file again and copy a larger exact context.',
      }),
    });

    const trigger = screen.getByRole('button', { name: /^Couldn.t edit main\.scad · text not found$/u });
    await user.click(trigger);
    expect(screen.getByText(/The text to replace isn.t in the file as written\./u)).toBeVisible();
    expect(document.body).not.toHaveTextContent('Read the file again');
    expect(trigger).toHaveAccessibleName(/^Couldn.t edit main\.scad · text not found$/u);
  });

  it('should carry one Copy action, named for the file as written', async () => {
    const user = userEvent.setup();
    renderEdit(edited({ linesAdded: 1, linesRemoved: 1, originalContent: 'a\nb\nc', modifiedContent: 'a\nx\nc' }));

    await user.click(screen.getByRole('button', { name: 'Edited main.scad · +1 -1' }));
    const card = screen.getByRole('region', { name: 'Edited enclosure/main.scad' });
    expect(within(card).getAllByRole('button', { name: /^Copy/u })).toEqual([
      within(card).getByRole('button', { name: 'Copy file contents' }),
    ]);
  });
});
