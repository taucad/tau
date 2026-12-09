// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { GrepMatch, ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessageToolGrep, commonIndentOf } from '#routes/w.$workspace.$project/chat-message-tool-grep.js';
import { admittedForTest } from '#routes/w.$workspace.$project/admitted-part.test-utils.js';

type GrepInvocation = ToolInvocation<typeof toolName.grep>;
type GrepOutputAvailable = Extract<GrepInvocation, { state: 'output-available' }>;

/** A completed search as `handle-grep` returns it: the page of matches, the full count, and what it skipped. */
const searched = (
  input: GrepOutputAvailable['input'],
  all: readonly GrepMatch[],
  options: { offset?: number; headLimit?: number; pendingFiles?: string[]; oversizedFiles?: string[] } = {},
): GrepOutputAvailable => {
  const offset = options.offset ?? 0;
  const headLimit = options.headLimit ?? 50;
  return {
    toolCallId: 'grep-1',
    state: 'output-available',
    input,
    output: {
      matches: all.slice(offset, offset + headLimit),
      totalMatches: all.length,
      truncated: all.length > offset + headLimit,
      appliedHeadLimit: headLimit,
      appliedOffset: offset,
      ...(options.pendingFiles === undefined ? {} : { pendingFiles: options.pendingFiles }),
      ...(options.oversizedFiles === undefined ? {} : { oversizedFiles: options.oversizedFiles }),
    },
  };
};

const match = (file: string, line: number, content = `wall = ${String(line)};`): GrepMatch => ({ file, line, content });

const renderGrep = (part: GrepInvocation) => render(<ChatMessageToolGrep part={admittedForTest(part)} />);

afterEach(cleanup);

describe('ChatMessageToolGrep', () => {
  it('should say how many matches it found for what, in how many files, and where it looked', () => {
    renderGrep(
      searched({ pattern: 'wall', path: 'enclosure', glob: '*.scad' }, [
        match('enclosure/main.scad', 12),
        match('enclosure/main.scad', 40),
        match('enclosure/lid.scad', 5),
      ]),
    );

    expect(
      screen.getByRole('button', { name: 'Found 3 matches for "wall" in 2 files under enclosure · *.scad' }),
    ).toBeVisible();
  });

  it('should keep a truncated result honest: no file count it cannot know, and the rest counted as not shown', async () => {
    const user = userEvent.setup();
    const all = Array.from({ length: 340 }, (_, index) =>
      match(`lib/parts/part-${String(index % 12)}.scad`, index + 1),
    );
    renderGrep(searched({ pattern: 'cube(' }, all));

    await user.click(screen.getByRole('button', { name: 'Found 340 matches for "cube(" · showing 1–50' }));
    // The page's 50 matches open from a real control; the 290 the result never carried are text, not a control.
    const more = screen.getByRole('button', { name: 'Show 42 more' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    const notShown = screen.getByText('290 more not shown');
    expect(notShown.closest('[class*="overflow-y-auto"]')).toBeNull();
    expect(screen.queryByText(/more matches/u)).not.toBeInTheDocument();
  });

  it('should respect the offset the page started at', () => {
    const all = Array.from({ length: 52 }, (_, index) => match('enclosure/main.scad', index + 1));
    renderGrep(searched({ pattern: 'wall', offset: 50 }, all, { offset: 50 }));

    expect(screen.getByRole('button', { name: 'Found 52 matches for "wall" · showing 51–52' })).toBeVisible();
    expect(screen.queryByText(/more not shown/u)).not.toBeInTheDocument();
  });

  it('should link each file by name and each match by its line number', async () => {
    const user = userEvent.setup();
    renderGrep(searched({ pattern: 'wall' }, [match('enclosure/main.scad', 12)]));
    await user.click(screen.getByRole('button', { name: /^Found 1 match for/u }));

    const file = screen.getByTitle('enclosure/main.scad');
    expect(within(file).getByRole('button', { name: 'main.scad' })).toBeVisible();
    expect(within(file).getByText('enclosure')).toBeVisible();
    expect(screen.getByRole('button', { name: '12' })).toBeVisible();
    expect(
      screen.getByText((_, element) => element?.tagName === 'SPAN' && element.textContent === 'wall = 12;'),
    ).toBeVisible();
  });

  it('should right-align line numbers in one column as wide as the largest number shown', async () => {
    const user = userEvent.setup();
    renderGrep(searched({ pattern: 'wall' }, [match('a.scad', 7), match('a.scad', 1204), match('b.scad', 98)]));
    await user.click(screen.getByRole('button', { name: /^Found 3 matches/u }));

    const columns = ['7', '1204', '98'].map((line) => screen.getByRole('button', { name: line }).parentElement);
    for (const column of columns) {
      expect(column).toHaveClass('text-right', 'tabular-nums');
      expect(column).toHaveStyle({ width: '4ch' });
    }
  });

  it('should drop only the indent a file’s shown lines share, keeping the rest', async () => {
    const user = userEvent.setup();
    renderGrep(
      searched({ pattern: 'wall' }, [
        match('a.scad', 3, '    module wall() {'),
        match('a.scad', 4, '        wall_body();'),
        match('b.scad', 9, '\twall = 2;'),
      ]),
    );
    await user.click(screen.getByRole('button', { name: /^Found 3 matches/u }));

    const lineTexts = [...document.querySelectorAll('.whitespace-pre.font-mono')].map((line) => line.textContent);
    expect(lineTexts).toEqual(['module wall() {', '    wall_body();', 'wall = 2;']);
    expect(commonIndentOf(['  a', '', '    b'])).toBe('  ');
    expect(commonIndentOf(['\t a', '\t\tb'])).toBe('\t');
  });

  it('should mark each occurrence of a literal pattern', async () => {
    const user = userEvent.setup();
    renderGrep(searched({ pattern: 'wall' }, [match('a.scad', 3, 'wall = wall + 1;')]));
    await user.click(screen.getByRole('button', { name: /^Found 1 match/u }));

    const marks = [...document.querySelectorAll('mark')];
    expect(marks.map((mark) => mark.textContent)).toEqual(['wall', 'wall']);
    expect(marks[0]).toHaveClass('bg-feature/15', 'text-foreground');
  });

  it('should mark a case-insensitive literal as the search matched it', async () => {
    const user = userEvent.setup();
    renderGrep(searched({ pattern: 'wall', caseSensitive: false }, [match('a.scad', 3, 'Wall = WALL;')]));
    await user.click(screen.getByRole('button', { name: /^Found 1 match/u }));

    expect([...document.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['Wall', 'WALL']);
  });

  it('should never mark a regular expression, nor build one from the pattern', async () => {
    const user = userEvent.setup();
    renderGrep(searched({ pattern: 'wall.*;' }, [match('a.scad', 3, 'wall = 3;')]));
    await user.click(screen.getByRole('button', { name: /^Found 1 match/u }));

    expect(document.querySelector('mark')).toBeNull();
  });

  it('should never say no matches without naming the files it could not search', async () => {
    const user = userEvent.setup();
    renderGrep(
      searched({ pattern: 'PART_ID' }, [], {
        pendingFiles: ['models/body.step'],
        oversizedFiles: ['data/points.csv', 'data/mesh.obj'],
      }),
    );

    const trigger = screen.getByRole('button', { name: 'Found no matches for "PART_ID" · 3 files not searched' });
    await user.click(trigger);
    expect(screen.getByTitle('data/points.csv')).toHaveTextContent('too large');
    expect(screen.getByTitle('models/body.step')).toHaveTextContent('not downloaded');
  });

  it('should read a search with no matches and nothing skipped as one line', () => {
    renderGrep(searched({ pattern: 'hinge_pin' }, []));

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(document.body.textContent).toBe('Found no matches for "hinge_pin"');
  });

  it('should show only the verb until the pattern is complete, then quote it as the result does', () => {
    const { rerender } = renderGrep({ toolCallId: 'grep-1', state: 'input-streaming', input: { pattern: 'mod' } });
    expect(document.body.textContent).toBe('Searching…');

    rerender(
      <ChatMessageToolGrep
        part={admittedForTest({ toolCallId: 'grep-1', state: 'input-available', input: { pattern: 'module' } })}
      />,
    );
    expect(document.body.textContent).toBe('Searching for "module"…');
  });

  it('should say what it could not search for, in which folder, and that the folder is missing', () => {
    renderGrep({
      toolCallId: 'grep-1',
      state: 'output-error',
      input: { pattern: 'wall', path: 'enclosure/old' },
      errorText: JSON.stringify({ success: false, errorCode: 'FILE_NOT_FOUND', message: 'Not found: enclosure/old' }),
    });

    expect(
      screen.getByRole('button', { name: 'Couldn’t search for “wall” in enclosure/old · folder not found' }),
    ).toBeVisible();
  });

  it('should keep a missing searched file as not found', () => {
    renderGrep({
      toolCallId: 'grep-1',
      state: 'output-error',
      input: { pattern: 'wall', path: 'enclosure/lid.scad' },
      errorText: JSON.stringify({ success: false, errorCode: 'FILE_NOT_FOUND', message: 'Not found' }),
    });

    expect(
      screen.getByRole('button', { name: 'Couldn’t search for “wall” in enclosure/lid.scad · not found' }),
    ).toBeVisible();
  });

  it('should name only the pattern when the whole project was searched', () => {
    renderGrep({
      toolCallId: 'grep-1',
      state: 'output-error',
      input: { pattern: 'wall' },
      errorText: JSON.stringify({ success: false, errorCode: 'TOOL_EXECUTION_TIMEOUT', message: 'Timed out' }),
    });

    expect(screen.getByRole('button', { name: 'Couldn’t search for “wall” · timed out' })).toBeVisible();
  });
});
