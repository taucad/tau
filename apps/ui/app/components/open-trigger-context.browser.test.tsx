import '#styles/global.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@taucad/ui/components/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@taucad/ui/components/dropdown-menu';
import {
  FloatingPanel,
  FloatingPanelContentHeader,
  FloatingPanelContentHeaderActions,
  FloatingPanelContentTitle,
  FloatingPanelMenuButton,
} from '#components/ui/floating-panel.js';
import { sidebarRowClass } from '#components/nav/sidebar-row.js';

/*
 * Rule 8 on a desktop (D1): an open trigger keeps its context. A floating panel's hover-revealed header actions stay
 * shown while a menu opened from them is open, and a right-clicked sidebar row draws the open ring with its fill.
 */

afterEach(() => {
  cleanup();
});

describe('a floating panel header action', () => {
  it('should keep its slot shown while its menu is open, after the pointer has left the panel', async () => {
    await page.viewport(1440, 900);
    render(
      <TooltipProvider>
        <FloatingPanel side='right' isOpen>
          <FloatingPanelContentHeader>
            <FloatingPanelContentTitle>Chat</FloatingPanelContentTitle>
            <FloatingPanelContentHeaderActions>
              <DropdownMenu modal={false}>
                <FloatingPanelMenuButton asChild aria-label='Options'>
                  <DropdownMenuTrigger>Options</DropdownMenuTrigger>
                </FloatingPanelMenuButton>
                <DropdownMenuContent>
                  <DropdownMenuItem>Rename</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </FloatingPanelContentHeaderActions>
          </FloatingPanelContentHeader>
        </FloatingPanel>
      </TooltipProvider>,
    );
    const trigger = screen.getByRole('button', { name: 'Options' });
    const slot = trigger.closest('[data-slot=floating-panel-content-header-actions]')!;
    expect(getComputedStyle(slot).opacity).toBe('0');

    await userEvent.click(trigger);
    const item = await screen.findByRole('menuitem', { name: 'Rename' });
    await userEvent.hover(item);

    expect(document.activeElement?.closest('[data-slot=floating-panel-content-header-actions]')).toBeNull();
    expect(getComputedStyle(slot).opacity).toBe('1');
  });
});

describe('a sidebar row', () => {
  it('should draw the 1.5px open ring while its context menu is open, a selected row included', async () => {
    await page.viewport(1440, 900);
    render(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div data-testid='row' data-active='true' className={sidebarRowClass(false)}>
            Bracket
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>Rename</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>,
    );
    const row = screen.getByTestId('row');
    const atRest = getComputedStyle(row);
    expect(atRest.boxShadow).not.toContain('inset');
    const fill = atRest.backgroundColor;

    await userEvent.click(row, { button: 'right' });
    await screen.findByRole('menu');

    const open = getComputedStyle(row);
    expect(open.boxShadow).toMatch(/0px 0px 0px 1\.5px inset/);
    expect(open.backgroundColor).toBe(fill);
  });
});
