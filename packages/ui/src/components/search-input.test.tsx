// @vitest-environment jsdom
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SearchInput } from '#components/search-input.js';
import { DensityProvider } from '#components/density-context.js';
import { ControlSurface } from '#components/control-surface.js';

function Harness(): React.JSX.Element {
  const [value, setValue] = useState('bracket');
  return (
    <SearchInput
      aria-label='Search examples'
      value={value}
      onChange={(event) => {
        setValue(event.target.value);
      }}
      onClear={() => {
        setValue('');
      }}
    />
  );
}

describe('SearchInput', () => {
  it('should default the placeholder to a typographic ellipsis', () => {
    render(<SearchInput readOnly aria-label='Search' onClear={() => undefined} />);

    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveAttribute('placeholder', 'Search…');
  });

  it('should be the capsule below md and keep its corner from md up (Rule 3, OP33)', () => {
    render(<SearchInput readOnly aria-label='Search' onClear={() => undefined} />);

    const field = screen.getByRole('searchbox', { name: 'Search' });
    expect(field).toHaveClass('max-md:shape-round', 'rounded-md');
    expect(field.className).not.toMatch(/(?:^|\s)(?:md:)?shape-round/);
  });

  it('should clear with the one-path close glyph (OP30)', () => {
    render(<Harness />);

    const paths = screen.getByRole('button', { name: 'Clear search' }).querySelectorAll('svg.lucide-x path');
    expect(paths).toHaveLength(1);
  });

  it('should render the clear control at the 24 px icon-xs target', () => {
    render(<Harness />);

    // Jsdom has no layout, so the target is pinned through the icon-xs size class (size-6 = 24 px).
    const clear = screen.getByRole('button', { name: 'Clear search' });
    expect(clear).toHaveClass('size-6');
    expect(clear).not.toHaveClass('size-5');
  });

  it('should return focus to the input after clearing from the keyboard', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByRole('searchbox', { name: 'Search examples' });

    await user.click(input);
    await user.tab();
    expect(screen.getByRole('button', { name: 'Clear search' })).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
  });
});

describe('SearchInput phone sizes', () => {
  it('should keep the shipped classes with no control size or density', () => {
    render(<SearchInput readOnly aria-label='Search' onClear={() => undefined} />);

    expect(screen.getByRole('searchbox', { name: 'Search' }).className).not.toMatch(/max-md:h-/);
  });

  it('should draw the 44px field with the row text in a sheet', () => {
    render(
      <DensityProvider density='sheet'>
        <SearchInput readOnly aria-label='Search' onClear={() => undefined} />
      </DensityProvider>,
    );

    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveClass(
      'max-md:h-(--chrome-size)',
      'max-md:text-(length:--text-row)',
    );
  });

  it('should draw the 36px field with 16px text in a pane', () => {
    render(
      <DensityProvider density='pane'>
        <SearchInput readOnly aria-label='Search' onClear={() => undefined} />
      </DensityProvider>,
    );

    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveClass(
      'max-md:h-(--control-size)',
      'max-md:text-base',
    );
  });

  it('should let its own control size win over its density', () => {
    render(
      <DensityProvider density='pane'>
        <SearchInput readOnly controlSize='chrome' aria-label='Search' onClear={() => undefined} />
      </DensityProvider>,
    );

    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveClass('max-md:h-(--chrome-size)');
  });

  it('should draw the clear as a circle concentric with the field, not as a chrome surface control', () => {
    render(
      <ControlSurface surface='chrome' controlSize='chrome'>
        <Harness />
      </ControlSurface>,
    );

    const clear = screen.getByRole('button', { name: 'Clear search' });
    // A 28px circle 8px inside the 44px capsule's end; the browser suite measures it.
    expect(clear).toHaveClass('size-6', 'max-md:size-7', 'max-md:right-2', 'max-md:shape-round');
    expect(clear.className).not.toMatch(/max-md:(?:h-|size-\(|bg-)/);
  });
});
