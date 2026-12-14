// @vitest-environment jsdom
import { testToolCallId } from '#services/agent-ids.fixture.js';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { fileUnchangedMarker } from '@taucad/chat/constants';
import { ChatMessageToolReadFile } from '#routes/w.$workspace.$project/chat-message-tool-read-file.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

type ReadFileInvocation = ToolInvocation<typeof toolName.readFile>;

/** A completed read as the host returns it (`handle-read-file`): `totalLines` counts `split('\n')` pieces. */
const read = (options: {
  readonly content: string;
  readonly targetFile?: string;
  readonly offset?: number;
  readonly limit?: number;
  readonly startLine?: number;
  readonly totalLines?: number;
  readonly truncated?: boolean;
}): ReadFileInvocation => ({
  toolCallId: 'read-1',
  state: 'output-available',
  input: {
    targetFile: options.targetFile ?? 'enclosure/main.scad',
    ...(options.offset === undefined ? {} : { offset: options.offset }),
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  },
  output: {
    content: options.content,
    size: options.content.length,
    contentKind: 'text',
    totalLines: options.totalLines ?? options.content.split('\n').length,
    startLine: options.startLine ?? options.offset ?? 1,
    ...(options.truncated === undefined ? {} : { truncated: options.truncated }),
  },
});

const lines = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, index) => `line ${String(from + index)}`).join('\n');

const renderRead = (part: ReadFileInvocation) => render(<ChatMessageToolReadFile part={admittedForTest(part)} />);

/** The row's one line of text, as a reader sees it. */
const rowText = (): string => document.body.textContent;

afterEach(cleanup);

describe('ChatMessageToolReadFile', () => {
  it('should read a whole file as its file name and line count, without the final newline as a line', () => {
    renderRead(read({ content: `${lines(1, 42)}\n` }));

    expect(rowText()).toBe('Read main.scad · 42 lines');
    expect(screen.getByTitle('enclosure/main.scad').textContent).toBe('main.scad');
  });

  it('should end a requested range at the last line actually returned', () => {
    renderRead(read({ content: lines(120, 160), offset: 120, limit: 80, totalLines: 160 }));

    expect(rowText()).toBe('Read main.scad L120–L160');
  });

  it('should strip the continuation hint from a capped slice and mark it partial, with the file total', () => {
    renderRead(
      read({
        targetFile: 'data/points.csv',
        content: `${lines(1, 812)}\n\ntruncated; continue with offset=813`,
        totalLines: 3000,
        truncated: true,
      }),
    );

    expect(rowText()).toBe('Read points.csv L1–L812 of 3,000 lines · partial');
  });

  it('should keep a whole file that itself ends in the continuation words', () => {
    renderRead(read({ targetFile: 'notes/hint.md', content: 'a\n\ntruncated; continue with offset=4' }));

    expect(rowText()).toBe('Read hint.md · 3 lines');
  });

  it('should read a cached re-read as unchanged, with no range', () => {
    renderRead(read({ content: fileUnchangedMarker.build(testToolCallId('call-1')), totalLines: 1 }));

    expect(rowText()).toBe('Read main.scad · again, unchanged');
  });

  it('should read an empty file as empty', () => {
    renderRead(read({ targetFile: 'notes/empty.md', content: '', totalLines: 1 }));

    expect(rowText()).toBe('Read empty.md · empty');
  });

  it('should keep the verb whole and hold the outcome in its own slot, the file named in full on hover', () => {
    renderRead(
      read({ targetFile: 'enclosure/a-very-long-file-name-for-a-narrow-pane.scad', content: `${lines(1, 2400)}\n` }),
    );

    expect(document.querySelector('[data-slot="tool-headline-verb"]')?.textContent).toBe('Read');
    expect(document.querySelector('[data-slot="tool-headline-outcome"]')?.textContent).toBe(' · 2,400 lines');
    expect(document.querySelector('[data-slot="tool-headline-target"]')).toHaveAttribute(
      'title',
      'a-very-long-file-name-for-a-narrow-pane.scad',
    );
  });

  it('should show only the verb while the path streams, then the requested range in the same style', () => {
    const { rerender } = renderRead({
      toolCallId: 'read-1',
      state: 'input-streaming',
      input: { targetFile: 'enclosure/ma' },
    });
    expect(rowText()).toBe('Reading a file…');

    rerender(
      <ChatMessageToolReadFile
        part={admittedForTest({
          toolCallId: 'read-1',
          state: 'input-available',
          input: { targetFile: 'enclosure/base.scad', offset: 10, limit: 40 },
        })}
      />,
    );
    expect(rowText()).toBe('Reading base.scad L10–L49…');
  });

  it('should say which file it could not read and why, never the host code or JSON', () => {
    renderRead({
      toolCallId: 'read-1',
      state: 'output-error',
      input: { targetFile: 'enclosure/lid.scad' },
      errorText: JSON.stringify({
        success: false,
        errorCode: 'FILE_NOT_FOUND',
        message: 'File not found: enclosure/lid.scad',
      }),
    });

    const trigger = screen.getByRole('button', { name: /^Couldn.t read lid\.scad · not found$/u });
    expect(trigger).not.toHaveTextContent('FILE_NOT_FOUND');
  });
});
