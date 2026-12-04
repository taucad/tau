// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TodoItem } from '@taucad/chat';
import { ChatTaskCard } from '#components/chat/chat-task-card.js';

const list = (count: number, done: number): TodoItem[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `task-${String(index + 1)}`,
    title: `Task ${String(index + 1)}`,
    status: index < done ? 'done' : index === done ? 'in_progress' : 'pending',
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

  it('shows five items from the first unfinished one, and opens and closes the rest', () => {
    render(<ChatTaskCard items={list(9, 3)} />);

    expect(titles()).toEqual(['Task 4', 'Task 5', 'Task 6', 'Task 7', 'Task 8']);
    const button = screen.getByRole('button', { name: 'Show 4 more' });
    expect(button).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(button);
    expect(screen.getAllByRole('listitem')).toHaveLength(9);
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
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
