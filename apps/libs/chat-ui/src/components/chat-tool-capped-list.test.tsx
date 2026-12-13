// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { ChatToolCappedList } from '#components/chat-tool-capped-list.js';
import { ChatToolCardBody } from '#components/chat-tool-card.js';

const rowsOf = (count: number): React.ReactNode[] =>
  Array.from({ length: count }, (_, index) => <div key={index}>{`Row ${String(index + 1)}`}</div>);

describe('ChatToolCappedList', () => {
  it('shows every row and no control at or under the limit', () => {
    render(<ChatToolCappedList label='Files' rows={rowsOf(8)} />);

    expect(screen.getByText('Row 8')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows the first rows and a real control for the rest, then every row and "Show less" in the same place', async () => {
    const user = userEvent.setup();
    render(<ChatToolCappedList label='Files in enclosure' rows={rowsOf(80)} />);

    const control = screen.getByRole('button', { name: 'Show 72 more' });
    expect(control).toHaveAttribute('aria-expanded', 'false');
    expect(control).toHaveClass('touch-target');
    expect(screen.getByText('Row 8')).toBeInTheDocument();
    expect(screen.queryByText('Row 9')).not.toBeInTheDocument();
    const region = document.querySelector(`[id="${control.getAttribute('aria-controls')!}"]`);
    expect(region).toContainElement(screen.getByText('Row 1'));
    expect(region).not.toHaveClass('max-h-80');

    await user.click(control);

    expect(control).toHaveAccessibleName('Show less');
    expect(control).toHaveAttribute('aria-expanded', 'true');
    expect(control).toHaveFocus();
    expect(screen.getByText('Row 80')).toBeInTheDocument();
    expect(region).toHaveClass('max-h-80', 'overflow-y-auto', 'scroll-shadows-y');

    await user.click(control);

    expect(control).toHaveAccessibleName('Show 72 more');
    expect(screen.queryByText('Row 9')).not.toBeInTheDocument();
  });

  it('groups large counts in its own words and takes the caller’s closed words', () => {
    const { unmount } = render(<ChatToolCappedList label='Matches' rows={rowsOf(1012)} />);
    expect(screen.getByRole('button', { name: 'Show 1,004 more' })).toBeInTheDocument();
    unmount();

    render(
      <ChatToolCappedList
        label='Packages'
        rows={rowsOf(14)}
        limit={3}
        moreLabel={(hidden) => `Show ${String(hidden)} unchanged`}
      />,
    );
    expect(screen.getByRole('button', { name: 'Show 11 unchanged' })).toBeInTheDocument();
  });

  it('lets the keyboard scroll an open region that overflows, named by its label', async () => {
    const user = userEvent.setup();
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900);
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(320);
    render(<ChatToolCappedList label='Matches' rows={rowsOf(40)} />);

    expect(screen.queryByRole('group', { name: 'Matches' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show 32 more' }));

    expect(screen.getByRole('group', { name: 'Matches' })).toHaveAttribute('tabindex', '0');
    scrollHeight.mockRestore();
    clientHeight.mockRestore();
  });

  it('counts the rows the result did not carry as text, never as a control', () => {
    render(<ChatToolCappedList label='Files' rows={rowsOf(3)} omitted={1240} />);

    expect(screen.getByText('1,240 more not shown').tagName).toBe('P');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('draws its own rule, and drops it inside a card body that draws one', () => {
    const { container } = render(<ChatToolCappedList label='Files' rows={rowsOf(2)} />);
    expect(container.querySelector('[data-slot="tool-capped-list"]')).toHaveClass(
      'border-l',
      '[[data-slot=tool-card-body]_&]:border-l-0',
    );

    render(
      <ChatToolCardBody>
        <ChatToolCappedList label='Files' rows={rowsOf(2)} />
      </ChatToolCardBody>,
    );
    expect(document.querySelector('[data-slot="tool-card-body"]')).toHaveClass('border-l', 'border-foreground/20');
  });
});
