import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ControlSurface } from '#components/control-surface.js';
import { ToggleGroup, ToggleGroupItem } from '#components/toggle-group.js';

const ViewModes = ({ surface }: { readonly surface?: 'card' | 'none' }) => (
  <ToggleGroup type='single' defaultValue='solid' aria-label='View mode' surface={surface}>
    <ToggleGroupItem value='solid'>Solid</ToggleGroupItem>
    <ToggleGroupItem value='wireframe'>Wireframe</ToggleGroupItem>
  </ToggleGroup>
);

describe('ToggleGroup surface', () => {
  it('should keep the shipped classes without a surface', () => {
    render(<ViewModes />);

    expect(screen.getByLabelText('View mode').className).not.toMatch(/max-md:|pointer-coarse:/u);
    expect(screen.getByRole('radio', { name: 'Solid' }).className).not.toMatch(/max-md:|touch-target/u);
  });

  it('should draw a 36px capsule track with capsule segments, the pressed one filled, with a surface', () => {
    render(<ViewModes surface='card' />);

    const track = screen.getByLabelText('View mode');
    expect(track).toHaveClass('max-md:h-(--control-size)', 'max-md:shape-round', 'pointer-coarse:bg-muted');
    const segment = screen.getByRole('radio', { name: 'Solid' });
    expect(segment).toHaveClass('max-md:shape-round', 'max-md:data-[state=on]:bg-accent', 'touch-target');
  });

  it('should take the surface from a container and draw 36px inside a chrome container', () => {
    render(
      <ControlSurface surface='chrome' controlSize='chrome'>
        <ViewModes />
      </ControlSurface>,
    );

    const track = screen.getByLabelText('View mode');
    expect(track).toHaveClass('max-md:h-(--control-size)');
    expect(track).not.toHaveClass('max-md:h-(--chrome-size)');
  });

  it('should opt out of a container surface with none', () => {
    render(
      <ControlSurface surface='card'>
        <ViewModes surface='none' />
      </ControlSurface>,
    );

    expect(screen.getByLabelText('View mode').className).not.toMatch(/max-md:/u);
  });
});
