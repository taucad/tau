import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Button } from '@taucad/ui/components/button';
import { useDensity } from '@taucad/ui/components/density-context';
import { SearchInput } from '@taucad/ui/components/search-input';
import { PaneButton } from '#components/pane-button.jsx';
import { PaneSurface } from '#components/pane-surface.jsx';

const classesOf = (name: string): string[] => screen.getByRole('button', { name }).className.split(' ');

function DensityProbe(): React.JSX.Element {
  return <output aria-label='Density'>{useDensity() ?? 'none'}</output>;
}

describe('PaneSurface', () => {
  it('should set the pane density for what it holds (OP37)', () => {
    render(
      <PaneSurface>
        <DensityProbe />
      </PaneSurface>,
    );

    expect(screen.getByRole('status', { name: 'Density' })).toHaveTextContent('pane');
  });

  it('should draw a button 36px and round at phone width, with the card stand-in fill under a coarse pointer', () => {
    render(
      <PaneSurface>
        <Button variant='ghost' size='icon-dense' aria-label='Collapse all' />
      </PaneSurface>,
    );

    const classes = classesOf('Collapse all');
    expect(classes).toContain('max-md:size-(--control-size)');
    expect(classes).toContain('max-md:shape-round');
    expect(classes).toContain('pointer-coarse:bg-muted');
  });

  it('should give a pane button the same surface', () => {
    render(
      <PaneSurface>
        <PaneButton aria-label='Clear logs' />
      </PaneSurface>,
    );

    expect(classesOf('Clear logs')).toContain('max-md:shape-round');
  });

  it('should make a pane header action a 24px content chip', () => {
    render(
      <PaneSurface>
        <PaneSurface surface='content'>
          <Button variant='nested' size='icon-xs' aria-label='More actions' />
        </PaneSurface>
      </PaneSurface>,
    );

    const classes = classesOf('More actions');
    expect(classes).toContain('max-md:size-6');
    expect(classes).not.toContain('max-md:size-(--control-size)');
  });

  it('should draw a pane search as the 36px control field with 16px text', () => {
    render(
      <PaneSurface>
        <SearchInput aria-label='Filter parameters' value='' onClear={() => undefined} />
      </PaneSurface>,
    );

    const field = screen.getByRole('searchbox', { name: 'Filter parameters' });
    expect(field.className).toContain('max-md:[--field-height:var(--control-size)]');
    expect(field.className).toContain('max-md:text-base');
  });
});
