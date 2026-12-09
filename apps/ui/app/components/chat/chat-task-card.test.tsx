// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TodoItem } from '@taucad/chat';
import { ChatTaskCard } from '#components/chat/chat-task-card.js';
import type * as ActiveChatProvider from '#hooks/active-chat-provider.js';

const composer = vi.hoisted(() => ({ agentActivity: undefined as string | undefined }));

vi.mock('#hooks/active-chat-provider.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ActiveChatProvider>()),
  useOptionalChatComposer: () => (composer.agentActivity === undefined ? undefined : composer),
}));

const list = (count: number, done: number, active = 1): TodoItem[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `task-${String(index + 1)}`,
    title: `Task ${String(index + 1)}`,
    status: index < done ? 'done' : index < done + active ? 'in_progress' : 'pending',
  }));

const titles = (): string[] => screen.getAllByRole('listitem').map((item) => item.textContent.replace(/^.*: /u, ''));

afterEach(() => {
  cleanup();
  composer.agentActivity = undefined;
});

const idleGlyphs = (): number => document.querySelectorAll('[data-slot="task-in-progress-idle"]').length;
const spinners = (): number => document.querySelectorAll('.spin-glyph').length;

describe('ChatTaskCard', () => {
  it('spins an item in progress only while the agent works', () => {
    composer.agentActivity = 'working';
    render(<ChatTaskCard items={list(3, 1)} />);

    expect(spinners()).toBe(1);
    expect(idleGlyphs()).toBe(0);
  });

  it.each(['ready', 'approval-required', 'stopping', undefined])(
    'shows a still glyph for an item in progress while the agent is %s',
    (activity) => {
      composer.agentActivity = activity;
      render(<ChatTaskCard items={list(3, 1)} />);

      expect(spinners()).toBe(0);
      expect(idleGlyphs()).toBe(1);
    },
  );

  it('shows every item and no button for a list of five or fewer', () => {
    render(<ChatTaskCard items={list(5, 1)} />);

    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows five items from the done one before the item in progress, and opens each side on its own', () => {
    render(<ChatTaskCard items={list(9, 3)} />);

    expect(titles()).toEqual(['Task 3', 'Task 4', 'Task 5', 'Task 6', 'Task 7']);
    expect(screen.getByRole('button', { name: 'Show 2 earlier' })).toHaveAttribute('aria-expanded', 'false');
    const more = screen.getByRole('button', { name: 'Show 2 more' });
    expect(more).toHaveAttribute('aria-expanded', 'false');

    // "Show more" opens only the later items, and stays below the list as "Show less".
    fireEvent.click(more);
    expect(titles()).toEqual(['Task 3', 'Task 4', 'Task 5', 'Task 6', 'Task 7', 'Task 8', 'Task 9']);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Show 2 earlier', 'Show less']);
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(titles()).toEqual(['Task 3', 'Task 4', 'Task 5', 'Task 6', 'Task 7']);
  });

  it('opens only the earlier items from above, and closes them from the same place', () => {
    render(<ChatTaskCard items={list(9, 3)} />);

    fireEvent.click(screen.getByRole('button', { name: 'Show 2 earlier' }));
    expect(titles()).toEqual(['Task 1', 'Task 2', 'Task 3', 'Task 4', 'Task 5', 'Task 6', 'Task 7']);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Hide 2 earlier',
      'Show 2 more',
    ]);
    expect(screen.getByRole('button', { name: 'Hide 2 earlier' })).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(9);

    fireEvent.click(screen.getByRole('button', { name: 'Hide 2 earlier' }));
    expect(titles()).toEqual(['Task 3', 'Task 4', 'Task 5', 'Task 6', 'Task 7', 'Task 8', 'Task 9']);
  });

  it('shows every item in progress, bordered by the done item before and the next item after', () => {
    render(<ChatTaskCard items={list(12, 3, 6)} />);

    expect(titles()).toEqual(['Task 3', 'Task 4', 'Task 5', 'Task 6', 'Task 7', 'Task 8', 'Task 9', 'Task 10']);
    expect(screen.getByRole('button', { name: 'Show 2 earlier' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show 2 more' })).toBeInTheDocument();
  });

  it('keeps the active items plus two when the active run starts the list', () => {
    render(<ChatTaskCard items={list(10, 0, 6)} />);

    expect(titles()).toEqual(['Task 1', 'Task 2', 'Task 3', 'Task 4', 'Task 5', 'Task 6', 'Task 7', 'Task 8']);
    expect(screen.getByRole('button', { name: 'Show 2 more' })).toBeInTheDocument();
  });

  it('borders the first unfinished item when nothing is in progress', () => {
    render(<ChatTaskCard items={list(9, 3, 0)} />);

    expect(titles()).toEqual(['Task 3', 'Task 4', 'Task 5', 'Task 6', 'Task 7']);
  });

  it('shows no button when the bordered active items already cover the list', () => {
    render(<ChatTaskCard items={list(7, 1, 5)} />);

    expect(screen.getAllByRole('listitem')).toHaveLength(7);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps the window full near the end, and shows the last five once every item is done', () => {
    render(<ChatTaskCard items={list(7, 6)} />);
    expect(titles()).toEqual(['Task 3', 'Task 4', 'Task 5', 'Task 6', 'Task 7']);
    cleanup();

    render(<ChatTaskCard items={list(7, 7)} />);
    expect(titles()).toEqual(['Task 3', 'Task 4', 'Task 5', 'Task 6', 'Task 7']);
    expect(screen.getByRole('region', { name: 'Tasks, 7 of 7 done' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show 2 earlier' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /more/u })).toBeNull();
  });

  it('heads the list with what it is and how far it has got, and keeps the region name', () => {
    render(<ChatTaskCard items={list(12, 4)} />);
    expect(screen.getByText('Tasks · 4 of 12 done')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Tasks, 4 of 12 done' })).toBeInTheDocument();
    cleanup();

    render(<ChatTaskCard items={list(6, 6)} />);
    expect(screen.getByText('Tasks · all 6 done')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Tasks, 6 of 6 done' })).toBeInTheDocument();
  });

  it("shows an item's note beneath its title", () => {
    render(
      <ChatTaskCard
        items={[
          { id: 'washer', title: 'Make the washer', status: 'in_progress', note: '3 mm thick, assumed' },
          { id: 'hole', title: 'Add the hole', status: 'pending' },
        ]}
      />,
    );

    const [washer, hole] = screen.getAllByRole('listitem');
    expect(washer).toHaveTextContent('Make the washer, 3 mm thick, assumed');
    expect(screen.getByText('3 mm thick, assumed')).toHaveClass('text-muted-foreground');
    expect(hole?.textContent).toBe('pending: Add the hole');
  });
});
