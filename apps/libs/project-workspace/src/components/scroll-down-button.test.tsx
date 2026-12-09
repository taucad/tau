// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ScrollDownButton } from '#components/scroll-down-button.js';

describe('ScrollDownButton', () => {
  it('is reachable only while there is chat content below the reader', async () => {
    const scroll = vi.fn();
    const view = render(<ScrollDownButton hasContent isVisible={false} onScrollToBottom={scroll} />);
    expect(screen.queryByRole('button', { name: 'Scroll to bottom', hidden: true })).not.toBeInTheDocument();

    view.rerender(<ScrollDownButton hasContent isVisible onScrollToBottom={scroll} />);
    await userEvent.click(screen.getByRole('button', { name: 'Scroll to bottom' }));
    expect(scroll).toHaveBeenCalledOnce();

    view.rerender(<ScrollDownButton hasContent={false} isVisible onScrollToBottom={scroll} />);
    expect(screen.queryByRole('button', { name: 'Scroll to bottom', hidden: true })).not.toBeInTheDocument();
  });

  it('floats as a 36px circle at phone width and keeps its desktop size', () => {
    render(<ScrollDownButton hasContent isVisible onScrollToBottom={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Scroll to bottom' });
    expect(button).toHaveClass('size-8', 'max-md:size-(--control-size)', 'max-md:shape-round');
  });
});
