// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TodoItem } from '@taucad/chat';
import { ChatTaskCard } from '#components/chat/chat-task-card.js';

const list = (count: number, done: number, active = 1): TodoItem[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `task-${String(index + 1)}`,
    title: `Task ${String(index + 1)}`,
    status: index < done ? 'done' : index < done + active ? 'in_progress' : 'pending',
  }));

const titles = (): string[] => screen.getAllByRole('listitem').map((item) => item.textContent.replace(/^.*: /u, ''));

afterEach(() => {
  cleanup();
});

describe('ChatTaskCard', () => {
  it('shows every item and no button for a list of five or fewer', () => {
    render(<ChatTaskCard items={list(5, 1)} />);

    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows five items from the done one before the item in progress, and opens and closes the rest', () => {
    render(<ChatTaskCard items={list(9, 3)} />);

    expect(titles()).toEqual(['Task 3', 'Task 4', 'Task 5', 'Task 6', 'Task 7']);
    const button = screen.getByRole('button', { name: 'Show 4 more' });
    expect(button).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(button);
    expect(screen.getAllByRole('listitem')).toHaveLength(9);
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
  });

  it('shows every item in progress, bordered by the done item before and the next item after', () => {
    render(<ChatTaskCard items={list(12, 3, 6)} />);

    expect(titles()).toEqual(['Task 3', 'Task 4', 'Task 5', 'Task 6', 'Task 7', 'Task 8', 'Task 9', 'Task 10']);
    expect(screen.getByRole('button', { name: 'Show 4 more' })).toBeInTheDocument();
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
    expect(screen.getByRole('button', { name: 'Show 2 more' })).toBeInTheDocument();
  });
});
