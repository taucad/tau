import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Badge } from '#components/badge.js';
import { DensityProvider } from '#components/density-context.js';

describe('Badge label variants', () => {
  it.each(['muted', 'emphasis', 'warning'] as const)('should draw a %s badge at the one badge size', (variant) => {
    render(<Badge variant={variant}>Recommended</Badge>);

    expect(screen.getByText('Recommended')).toHaveClass(
      'h-4.5',
      'shape-round',
      'px-2',
      'text-(length:--text-badge)',
      'leading-(--text-badge--line-height)',
      'font-(--text-badge--font-weight)',
    );
  });

  it('should keep the shipped variants as they are', () => {
    render(<Badge variant='secondary'>Beta</Badge>);

    const badge = screen.getByText('Beta');
    expect(badge).not.toHaveClass('h-4.5', 'shape-round', 'max-md:h-5.5');
  });

  it('should grow the capsule to 22px in a sheet at phone width only', () => {
    render(
      <>
        <DensityProvider density='sheet'>
          <Badge variant='muted'>In sheet</Badge>
        </DensityProvider>
        <DensityProvider density='pane'>
          <Badge variant='muted'>In pane</Badge>
        </DensityProvider>
      </>,
    );

    expect(screen.getByText('In sheet')).toHaveClass('h-4.5', 'max-md:h-5.5');
    expect(screen.getByText('In pane')).not.toHaveClass('max-md:h-5.5');
  });

  it('should keep the warning text at the foreground colour for contrast', () => {
    render(<Badge variant='warning'>Needs key</Badge>);

    expect(screen.getByText('Needs key')).toHaveClass('bg-warning/20', 'text-foreground');
  });
});
