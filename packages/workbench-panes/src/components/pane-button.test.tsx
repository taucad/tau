import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ControlSurface } from '@taucad/ui/components/control-surface';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import { PaneButton } from '#components/pane-button.jsx';

const classesOf = (name: string): string[] => screen.getByRole('button', { name, hidden: true }).className.split(' ');

/** The classes a surface adds to a pane button: those it has inside a `ControlSurface` and not outside one. */
const addedBy = (surface: 'toolbar' | 'card'): string[] => {
  render(
    <>
      <PaneButton aria-label='Plain' />
      <ControlSurface surface={surface}>
        <PaneButton aria-label='On surface' />
      </ControlSurface>
    </>,
  );
  const plain = new Set(classesOf('Plain'));
  return classesOf('On surface').filter((name) => !plain.has(name));
};

describe('PaneButton', () => {
  it('should keep its hover fill and draw the open ring while its menu is open (Rule 8)', () => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger asChild>
          <PaneButton aria-label='Pane actions' />
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Close</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const button = screen.getByRole('button', { name: 'Pane actions', hidden: true });
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveClass(
      'hover:bg-accent',
      'trigger-open:bg-accent',
      'trigger-open:text-foreground',
      'trigger-open:inset-ring-[1.5px]',
      'trigger-open:inset-ring-(--trigger-open-ring)',
    );
    // A tooltip on the same element owns `data-state`, so the open state never keys on it.
    expect(button.className).not.toContain('data-[state=open]');
  });

  it('should be a touch host whose hit area grows only by its bar’s reach (Rule 1)', () => {
    render(<PaneButton aria-label='Close' />);

    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass('touch-target');
  });

  it('should take its surface’s phone size, shape and look inside a ControlSurface', () => {
    const added = addedBy('toolbar');

    expect(added).toEqual(expect.arrayContaining(['max-md:size-(--control-size)', 'max-md:shape-round']));
    expect(added).toContain('max-md:hover:bg-accent');
  });

  it.each(['toolbar', 'card'] as const)(
    'should change nothing from md up under a fine pointer on the %s surface',
    (surface) => {
      const added = addedBy(surface);

      expect(added.length).toBeGreaterThan(0);
      expect(added.filter((name) => !/^(?:max-md|pointer-coarse):/.test(name))).toEqual([]);
    },
  );

  it('should keep a call site’s classes after its own', () => {
    render(<PaneButton aria-label='Tab' className='text-foreground' />);

    expect(classesOf('Tab').at(-1)).toBe('text-foreground');
  });
});
