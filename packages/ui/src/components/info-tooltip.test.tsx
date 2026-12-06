import { fireEvent, render, screen } from '@testing-library/react';
import { CircleAlert } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '#components/dropdown-menu.js';
import { InfoTooltip } from '#components/info-tooltip.js';
import { TooltipProvider } from '#components/tooltip.js';

describe('InfoTooltip', () => {
  it('should be a named button that keyboard focus reaches on every screen size', () => {
    render(
      <TooltipProvider>
        <InfoTooltip>Saves every change as you type.</InfoTooltip>
      </TooltipProvider>,
    );

    const trigger = screen.getByRole('button', { name: 'More information' });

    expect(trigger).toHaveAttribute('type', 'button');
    expect(trigger).not.toHaveAttribute('tabindex', '-1');
    expect(trigger).toHaveClass('focus-visible:focus-outline');
    expect(trigger).not.toHaveClass('max-md:hidden');
  });

  it('should be a touch host whose reach its layout sets', () => {
    render(
      <TooltipProvider>
        <InfoTooltip label='About autosave'>Saves every change as you type.</InfoTooltip>
      </TooltipProvider>,
    );

    const trigger = screen.getByRole('button', { name: 'About autosave' });

    expect(trigger).toHaveClass('size-6', 'touch-target');
    expect(trigger.className).not.toMatch(/touch-reach/);
  });

  it('should open its explanation when focused', async () => {
    render(
      <TooltipProvider>
        <InfoTooltip label='About autosave'>Saves every change as you type.</InfoTooltip>
      </TooltipProvider>,
    );

    fireEvent.focus(screen.getByRole('button', { name: 'About autosave' }));

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Saves every change as you type.');
  });

  it('should take a custom glyph for a status icon', () => {
    render(
      <TooltipProvider>
        <InfoTooltip
          label='Outside its limits'
          icon={<CircleAlert aria-hidden data-testid='glyph' />}
          className='size-5'
        >
          Outside its limits
        </InfoTooltip>
      </TooltipProvider>,
    );

    const trigger = screen.getByRole('button', { name: 'Outside its limits' });

    expect(trigger).toContainElement(screen.getByTestId('glyph'));
    expect(trigger).toHaveClass('size-5');
    expect(trigger).not.toHaveClass('size-6');
  });

  it('should not nest a second control inside a menu row', () => {
    render(
      <TooltipProvider>
        <DropdownMenu open>
          <DropdownMenuTrigger>Open view settings</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>
              Matcap <InfoTooltip>A material independent of scene lighting.</InfoTooltip>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TooltipProvider>,
    );

    const row = screen.getByRole('menuitem', { name: /Matcap/u });

    expect(row.querySelector('button')).toBeNull();
    expect(row.querySelector('[data-slot="info-tooltip"]')).toHaveClass('max-md:hidden');
  });
});
