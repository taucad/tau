// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import {
  ChatMessageToolCreateFile,
  createdFileStats,
} from '#routes/w.$workspace.$project/chat-message-tool-create-file.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('#hooks/use-cookie.js', () => ({
  useCookie: () => [false, vi.fn(), vi.fn()],
}));
vi.mock('@taucad/ui-kit/icons/file-extension-icon', () => ({ FileExtensionIcon: () => undefined }));
vi.mock('@taucad/editor-ui/components/code/diff-viewer', () => ({
  DiffViewer: ({ modifiedContent }: { readonly modifiedContent: string }) => <pre>{modifiedContent}</pre>,
  getFirstChangedLine: () => 1,
  getDiffLineCount: () => 1,
}));

type CreateInvocation = ToolInvocation<typeof toolName.createFile>;
type CreateOutputAvailable = Extract<CreateInvocation, { state: 'output-available' }>;

/** A completed create as the host reports it: line counts are `split('\n')` pieces, final newline included. */
const created = (content: string, originalContent = '', targetFile = 'enclosure/lid.scad'): CreateOutputAvailable => ({
  toolCallId: 'create-1',
  state: 'output-available',
  input: { targetFile, content },
  output: {
    diffStats: {
      linesAdded: content.split('\n').length,
      linesRemoved: originalContent === '' ? 0 : originalContent.split('\n').length,
      originalContent,
      modifiedContent: content,
    },
  },
});

const renderCreate = (part: CreateInvocation) =>
  render(
    <TooltipProvider>
      <ChatMessageToolCreateFile part={admittedForTest(part)} />
    </TooltipProvider>,
  );

const twentyLines = `${Array.from({ length: 20 }, (_, index) => `cube(${String(index)});`).join('\n')}\n`;

afterEach(cleanup);

describe('ChatMessageToolCreateFile', () => {
  it('should not count the final newline as a line', () => {
    renderCreate(created(twentyLines));

    expect(screen.getByRole('button', { name: 'Created lid.scad · +20' })).toBeVisible();
    expect(createdFileStats(created(twentyLines).output.diffStats)).toMatchObject({ linesAdded: 20, linesRemoved: 0 });
  });

  it('should read an empty file as empty, on one line, with no count', () => {
    renderCreate(created('', '', '.keep'));

    expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: '.keep' })]);
    expect(screen.getByText('Created')).toBeVisible();
    expect(document.body.textContent).toBe('Created .keep · empty');
    expect(screen.queryByText('+1')).not.toBeInTheDocument();
  });

  it('should keep a preview the reader opened while streaming open once the file is created', async () => {
    const user = userEvent.setup();
    const content = 'cube(1);\n';
    const view = renderCreate({
      toolCallId: 'create-1',
      state: 'input-available',
      input: { targetFile: 'enclosure/lid.scad', content },
    });
    await user.click(screen.getByRole('button', { name: /^Creating lid\.scad ?…$/u }));

    view.rerender(
      <TooltipProvider>
        <ChatMessageToolCreateFile part={admittedForTest(created(content))} />
      </TooltipProvider>,
    );

    expect(screen.getByRole('button', { name: 'Created lid.scad · +1' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('region', { name: 'Created enclosure/lid.scad' })).toBeVisible();
  });

  it('should read an overwrite as a replacement, not a creation', () => {
    renderCreate(created('cube(1);\ncube(2);\n', 'sphere(1);\n', 'main.scad'));

    expect(screen.getByRole('button', { name: 'Replaced main.scad · +2 -1' })).toBeVisible();
    expect(screen.queryByText('Created')).not.toBeInTheDocument();
  });

  it('should carry the same Copy action as an edit, for a creation and a replacement', async () => {
    const user = userEvent.setup();
    renderCreate(created('cube(1);\ncube(2);\n', 'sphere(1);\n', 'main.scad'));

    await user.click(screen.getByRole('button', { name: 'Replaced main.scad · +2 -1' }));
    expect(screen.getByRole('button', { name: 'Copy file contents' })).toHaveTextContent('Copy');
  });

  it('should show only the verb until the path is complete', () => {
    renderCreate({ toolCallId: 'create-1', state: 'input-streaming', input: { targetFile: 'enclo' } });

    expect(screen.getByText('Creating a file…')).toBeVisible();
    expect(screen.queryByText('enclo')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('should say which file it could not create and why', () => {
    renderCreate({
      toolCallId: 'create-1',
      state: 'output-error',
      input: { targetFile: 'enclosure/lid.scad', content: 'x' },
      errorText: JSON.stringify({ success: false, errorCode: 'PERMISSION_DENIED', message: 'Permission denied.' }),
    });

    expect(screen.getByRole('button', { name: /^Couldn.t create lid\.scad · permission denied$/u })).toBeVisible();
  });
});
