import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Command } from '#components/command.js';
import { HeaderSearch, HeaderSearchClose, HeaderSearchCommandInput } from '#components/header-search.js';

describe('HeaderSearch', () => {
  it('draws the field as a capsule at the search height, with an X close beside it', () => {
    const onClose = vi.fn();
    render(
      <Command>
        <HeaderSearch>
          <HeaderSearchCommandInput placeholder='Search' />
          <HeaderSearchClose onClick={onClose} />
        </HeaderSearch>
      </Command>,
    );

    const field = screen.getByPlaceholderText('Search');
    expect(field).toHaveClass('h-(--field-search-size)!', 'rounded-full');
    const close = screen.getByRole('button', { name: 'Close search' });
    expect(close).toHaveAttribute('data-slot', 'header-search-close');
    expect(close).toHaveAttribute('type', 'button');
    expect(close.querySelector('svg')).not.toBeNull();
    expect(close.textContent).not.toMatch(/cancel/iu);
    close.click();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps a caller name for the X', () => {
    render(<HeaderSearchClose aria-label='Close' />);
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });
});
