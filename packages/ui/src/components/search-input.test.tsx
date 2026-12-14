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

  it('should be the capsule at every width (Rule 3, the field ruling of 2026-12-14)', () => {
    render(<SearchInput readOnly aria-label='Search' onClear={() => undefined} />);

    const field = screen.getByRole('searchbox', { name: 'Search' });
    expect(field).toHaveClass('shape-round', 'h-(--field-height)');
    expect(field.className).not.toMatch(/rounded-|max-md:shape-round/);
  });

  it('should draw the dense 28px pane field from md up', () => {
    render(<SearchInput readOnly fieldSize='dense' aria-label='Search' onClear={() => undefined} />);

    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveClass(
      '[--field-height:--spacing(7)]',
      'md:pointer-coarse:[--field-height:--spacing(8)]',
    );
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
  it('should draw the 36px field on a phone with no control size or density', () => {
    render(<SearchInput readOnly aria-label='Search' onClear={() => undefined} />);

    const field = screen.getByRole('searchbox', { name: 'Search' });
    expect(field).toHaveClass('[--field-height:--spacing(8)]', 'max-md:[--field-height:var(--control-size)]');
    expect(field.className).not.toMatch(/max-md:h-/);
  });

  it('should draw the 36px search token with the row text in a sheet', () => {
    render(
      <DensityProvider density='sheet'>
        <SearchInput readOnly aria-label='Search' onClear={() => undefined} />
      </DensityProvider>,
    );

    // A page or sheet search reads its own token (36), which a header placement raises to 44.
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveClass(
      'max-md:[--field-height:var(--field-search-size)]',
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
      'max-md:[--field-height:var(--control-size)]',
      'max-md:text-base',
    );
  });

  it('should draw a header search at the 44px header size, chrome type, whatever its density', () => {
    render(
      <DensityProvider density='pane'>
        <SearchInput readOnly placement='header' controlSize='control' aria-label='Search' onClear={() => undefined} />
      </DensityProvider>,
    );

    const field = screen.getByRole('searchbox', { name: 'Search' });
    expect(field).toHaveClass('max-md:[--field-height:var(--field-search-size)]', 'max-md:text-(length:--text-row)');
    expect(field.closest('[data-slot=input-host]')).toHaveClass(
      'max-md:[--field-search-size:var(--field-header-search-size)]',
    );
  });

  it('should keep an inline search at the page size', () => {
    render(<SearchInput readOnly controlSize='chrome' aria-label='Search' onClear={() => undefined} />);

    expect(screen.getByRole('searchbox', { name: 'Search' }).closest('[data-slot=input-host]')).not.toHaveClass(
      'max-md:[--field-search-size:var(--field-header-search-size)]',
    );
  });

  it('should let its own control size win over its density', () => {
    render(
      <DensityProvider density='pane'>
        <SearchInput readOnly controlSize='chrome' aria-label='Search' onClear={() => undefined} />
      </DensityProvider>,
    );

    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveClass(
      'max-md:[--field-height:var(--field-search-size)]',
    );
  });

  it('should draw the clear as a circle concentric with the field, not as a chrome surface control', () => {
    render(
      <ControlSurface surface='chrome' controlSize='chrome'>
        <Harness />
      </ControlSurface>,
    );

    const clear = screen.getByRole('button', { name: 'Clear search' });
    // A circle concentric with the capsule's end at every width: 28px inside a chrome search, inset from its height.
    expect(clear).toHaveClass(
      'size-6',
      'shape-round',
      'right-[calc((var(--field-height)-1.5rem)/2)]',
      'max-md:size-7',
      'max-md:right-[calc((var(--field-search-size)-1.75rem)/2)]',
    );
    expect(clear.className).not.toMatch(/max-md:(?:h-|size-\(|bg-)/);
  });
});
