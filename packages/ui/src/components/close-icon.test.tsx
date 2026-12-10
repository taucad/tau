// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CloseIcon } from '#components/close-icon.js';

describe('CloseIcon', () => {
  it('should draw the × as one path on Lucide grid and weight (OP30)', () => {
    const { container } = render(<CloseIcon />);

    const svg = container.querySelector('svg')!;
    expect(svg).toHaveClass('lucide', 'lucide-x');
    expect(svg).toHaveAttribute('viewBox', '0 0 24 24');
    expect(svg).toHaveAttribute('stroke-width', '2');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    const paths = svg.querySelectorAll('path');
    expect(paths).toHaveLength(1);
    expect(paths[0]).toHaveAttribute('d', 'M18 6 6 18M6 6l12 12');
  });

  it('should take a Lucide icon props', () => {
    const { container } = render(<CloseIcon className='size-4' strokeWidth={1.5} aria-label='Close' />);

    const svg = container.querySelector('svg')!;
    expect(svg).toHaveClass('size-4', 'lucide-x');
    expect(svg).toHaveAttribute('stroke-width', '1.5');
    expect(svg).toHaveAttribute('aria-label', 'Close');
    expect(svg).not.toHaveAttribute('aria-hidden');
  });
});
