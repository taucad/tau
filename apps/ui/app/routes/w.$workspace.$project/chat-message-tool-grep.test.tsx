// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { GrepMatch, ToolInvocation } from '@taucad/chat';
import type { toolName } from '@taucad/chat/constants';
import { ChatMessageToolGrep } from '#routes/w.$workspace.$project/chat-message-tool-grep.js';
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

  it('should keep a truncated result honest: no file count it cannot know, and the rest counted outside the scroll', async () => {
    const user = userEvent.setup();
    const all = Array.from({ length: 340 }, (_, index) =>
      match(`lib/parts/part-${String(index % 12)}.scad`, index + 1),
    );
    renderGrep(searched({ pattern: 'cube(' }, all));

    await user.click(screen.getByRole('button', { name: 'Found 340 matches for "cube(" · showing 1–50' }));
    const more = screen.getByText('290 more matches');
    expect(more.closest('[class*="overflow-y-auto"]')).toBeNull();
  });

  it('should respect the offset the page started at', () => {
    const all = Array.from({ length: 52 }, (_, index) => match('enclosure/main.scad', index + 1));
    renderGrep(searched({ pattern: 'wall', offset: 50 }, all, { offset: 50 }));

    expect(screen.getByRole('button', { name: 'Found 52 matches for "wall" · showing 51–52' })).toBeVisible();
    expect(screen.queryByText(/more match/u)).not.toBeInTheDocument();
  });

  it('should link each file by name and each match by its line number', async () => {
    const user = userEvent.setup();
    renderGrep(searched({ pattern: 'wall' }, [match('enclosure/main.scad', 12)]));
    await user.click(screen.getByRole('button', { name: /^Found 1 match for/u }));

    const file = screen.getByTitle('enclosure/main.scad');
    expect(within(file).getByRole('button', { name: 'main.scad' })).toBeVisible();
    expect(within(file).getByText('enclosure')).toBeVisible();
    expect(screen.getByRole('button', { name: '12' })).toBeVisible();
    expect(screen.getByText('wall = 12;')).toBeVisible();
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

  it('should say what it could not search for and why', () => {
    renderGrep({
      toolCallId: 'grep-1',
      state: 'output-error',
      input: { pattern: 'wall', path: 'missing' },
      errorText: JSON.stringify({ success: false, errorCode: 'FILE_NOT_FOUND', message: 'Not found: missing' }),
    });

    expect(screen.getByRole('button', { name: /^Couldn.t search for "wall" · not found$/u })).toBeVisible();
  });
});
