// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessageToolGlobSearch } from '#routes/w.$workspace.$project/chat-message-tool-glob-search.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

vi.mock('@taucad/ui-kit/icons/file-extension-icon', () => ({
  FileExtensionIcon: ({ filename }: { readonly filename: string }) => (
    <span data-testid='file-extension-icon' data-filename={filename} />
  ),
}));

type GlobInvocation = ToolInvocation<typeof toolName.globSearch>;
type GlobOutputAvailable = Extract<GlobInvocation, { state: 'output-available' }>;
type GlobEntries = GlobOutputAvailable['output']['entries'];

const found = (entries: GlobEntries, input?: GlobOutputAvailable['input']): GlobOutputAvailable => ({
  toolCallId: 'tc_glob_1',
  state: 'output-available',
  input: input ?? { pattern: '**/*' },
  output: {
    files: entries.map((entry) => entry.path),
    entries,
    totalFiles: entries.length,
  },
});

const parts = (count: number): GlobEntries =>
  Array.from({ length: count }, (_, index): GlobEntries[number] => ({
    path: `lib/parts/part-${String(index + 1).padStart(3, '0')}.scad`,
    isDirectory: false,
    size: 300,
    contentKind: 'text',
    lineCount: 10,
  }));

const renderGlob = (part: GlobInvocation) => render(<ChatMessageToolGlobSearch part={admittedForTest(part)} />);

afterEach(() => {
  cleanup();
});

describe('ChatMessageToolGlobSearch', () => {
  it('should name how many files of a kind it found, and where', () => {
    renderGlob(found(parts(60), { pattern: '*.scad', path: 'lib/parts' }));

    expect(screen.getByRole('button', { name: 'Found 60 .scad files in lib/parts' })).toBeVisible();
  });

  it('should quote any other pattern as written', () => {
    renderGlob(found(parts(1), { pattern: 'enclosure/**/*.{scad,ts}' }));

    expect(screen.getByRole('button', { name: 'Found 1 file matching enclosure/**/*.{scad,ts}' })).toBeVisible();
  });

  it('should list each file name first with its folder after it, as a link with its kind icon and metadata', async () => {
    const user = userEvent.setup();
    renderGlob(
      found([
        { path: 'src/main.ts', isDirectory: false, size: 4096, contentKind: 'text', lineCount: 142 },
        { path: 'preview.glb', isDirectory: false, size: 1_363_149, contentKind: 'binary' },
      ]),
    );
    await user.click(screen.getByRole('button', { name: /^Found 2 files/u }));

    const row = screen.getByTitle('src/main.ts');
    expect(row.textContent).toBe('main.tssrc142 lines, 4KB');
    expect(within(row).getByRole('button', { name: 'main.ts' })).toBeVisible();
    expect(screen.getAllByTestId('file-extension-icon').map((icon) => icon.dataset['filename'])).toEqual([
      'src/main.ts',
      'preview.glb',
    ]);
    expect(screen.getByText('binary, 1.3MB')).toBeVisible();
  });

  it('should draw the first 50 files and count the rest outside the scroll area', async () => {
    const user = userEvent.setup();
    renderGlob(found(parts(60), { pattern: '**/*.scad' }));
    await user.click(screen.getByRole('button', { name: 'Found 60 .scad files' }));

    expect(screen.getAllByTestId('file-extension-icon')).toHaveLength(50);
    const more = screen.getByText('10 more files');
    expect(more.closest('[class*="overflow-y-auto"]')).toBeNull();
  });

  it('should read an empty result as one line', () => {
    renderGlob(found([], { pattern: '**/*.stl' }));

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(document.body.textContent).toBe('Found no .stl files');
  });

  it('should show only its own verb until the pattern is complete', () => {
    renderGlob({ toolCallId: 'g', state: 'input-streaming', input: { pattern: '**/*.sc' } });

    expect(document.body.textContent).toBe('Finding files…');
  });

  it('should say which pattern it could not search and why', () => {
    renderGlob({
      toolCallId: 'g',
      state: 'output-error',
      input: { pattern: '**/*.scad', path: 'missing' },
      errorText: JSON.stringify({ success: false, errorCode: 'DIRECTORY_NOT_FOUND', message: 'Not found: missing' }),
    });

    expect(screen.getByRole('button', { name: /^Couldn.t find \*\*\/\*\.scad · folder not found$/u })).toBeVisible();
  });
});
