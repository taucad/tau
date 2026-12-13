import { render, screen, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { KeyShortcut, keyHintRowClassName } from '#components/key-shortcut.js';

/*
 * Keyboard hints are for keyboards (I7). Tailwind emits `pointer-coarse:` after the `md:` breakpoint,
 * so the coarse-pointer rule wins over the wide-screen `inline-flex` on a touch tablet.
 */
describe('KeyShortcut', () => {
  it.each(['default', 'ghost', 'tooltip'] as const)(
    'should hide the %s chip on phones and on coarse pointers',
    (variant) => {
      render(
        <KeyShortcut variant={variant} className='ml-2 shrink-0'>
          ⌘K
        </KeyShortcut>,
      );

      expect(screen.getByText('⌘K')).toHaveClass('hidden', 'md:inline-flex', 'pointer-coarse:hidden', 'ml-2');
    },
  );

  it("should carry both platforms' labels for a combination, so the head script's platform picks one before hydration", () => {
    const container = document.createElement('div');
    container.innerHTML = renderToString(<KeyShortcut combination={{ key: 'k', modKey: true }} />);

    expect(within(container).getByText('⌘K')).toHaveClass('[:root[data-platform=other]_&]:hidden');
    expect(within(container).getByText('Ctrl+K')).toHaveClass('hidden', '[:root[data-platform=other]_&]:inline');
  });

  it("should hide a row's hint at rest and reveal it while its row is hovered or holds keyboard focus (Rule 9)", () => {
    render(
      <KeyShortcut aria-hidden reveal='row' variant='ghost'>
        ⌘K
      </KeyShortcut>,
    );

    const hint = screen.getByText('⌘K');
    expect(hint).toHaveClass('opacity-[var(--key-hint-opacity,0)]', 'group-hover/key-hint:opacity-100');
    expect(keyHintRowClassName).toBe('group/key-hint has-[:focus-visible]:[--key-hint-opacity:1]');
    expect(hint).toHaveAttribute('aria-hidden', 'true');
  });

  it('should forward aria-hidden to a combination chip, so its row keeps one accessible name', () => {
    const { container } = render(<KeyShortcut aria-hidden reveal='row' combination={{ key: 'k', modKey: true }} />);

    const chip = container.firstElementChild;
    expect(chip).toHaveAttribute('aria-hidden', 'true');
    expect(chip).toHaveClass('opacity-[var(--key-hint-opacity,0)]');
  });

  it('should keep a chip shown at rest by default', () => {
    render(<KeyShortcut>⌘K</KeyShortcut>);

    expect(screen.getByText('⌘K')).not.toHaveClass('opacity-[var(--key-hint-opacity,0)]');
  });
});
