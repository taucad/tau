import '#styles/global.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@taucad/ui/components/drawer';
import { DropdownMenuItem } from '@taucad/ui/components/dropdown-menu';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { PaneHeaderFill, PaneHeaderSlots } from '@taucad/workbench-panes/paneview/pane-header-slots';
import { FloatingPanel, FloatingPanelContent, PaneHeader } from '#components/ui/floating-panel.js';

/*
 * The phone drawer bar's geometry in Chromium (Mobile UI Policy, Rule 6a's check): the title's centre is the header's
 * centre within 1px, also when the title truncates and a pane hands the end slot a group that draws nothing (the
 * Editor's file actions while no wait shows), which once took the slot's 8px gap and pushed the title 4px left.
 */

afterEach(async () => {
  cleanup();
  await page.viewport(1440, 900);
});

const longTitle = 'a-very-long-file-name-that-never-fits-a-phone-bar.ts';

/** A pane docked in the phone workbench drawer, handing the header an action group and a ⋯ menu. */
function DockedPane({ handed }: { readonly handed: React.ReactNode }): React.JSX.Element {
  return (
    <TooltipProvider>
      <Drawer open handleOnly modal={false} snapPoints={[0.5, 1]}>
        <DrawerContent placement='docked'>
          <DrawerTitle className='sr-only'>Workbench</DrawerTitle>
          <DrawerDescription className='sr-only'>Review panes</DrawerDescription>
          <PaneHeaderSlots>
            <FloatingPanel side='right' isOpen>
              <FloatingPanelContent>
                <PaneHeader title={longTitle} menu={<DropdownMenuItem>Copy path</DropdownMenuItem>} />
                <PaneHeaderFill name='end'>{handed}</PaneHeaderFill>
              </FloatingPanelContent>
            </FloatingPanel>
          </PaneHeaderSlots>
        </DrawerContent>
      </Drawer>
    </TooltipProvider>
  );
}

const box = (element: Element): DOMRect => element.getBoundingClientRect();
const centreOf = (element: Element): number => box(element).left + box(element).width / 2;

/** Lets the header's layout effect and observers measure the bar. */
const settled = async (): Promise<void> => {
  await new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
};

describe('PaneHeader as a phone drawer bar', () => {
  it('should centre a truncated title within 1px when a handed group draws nothing, and give the group back its gap once it shows', async () => {
    await page.viewport(320, 640);
    const { rerender } = render(
      <DockedPane handed={<div data-testid='handed' className='flex shrink-0 items-center gap-1' />} />,
    );
    await settled();

    const header = document.querySelector<HTMLElement>('[data-pane-header="drawer"]')!;
    const title = screen.getByRole('heading', { name: longTitle });
    const end = header.querySelector<HTMLElement>('[data-slot=header-bar-end]')!;
    expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
    // The empty group takes no gap: the end slot is ⋯ alone, as wide as Close.
    expect(box(end).width).toBe(44);
    expect(Math.abs(centreOf(title.closest('[data-slot=header-bar-title]')!) - centreOf(header))).toBeLessThanOrEqual(
      1,
    );
    expect(Math.abs(centreOf(title) - centreOf(header))).toBeLessThanOrEqual(1);

    // Once the group draws something it is back in the row, 8px before ⋯, and both sides match its width.
    rerender(
      <DockedPane
        handed={
          <div data-testid='handed' className='flex shrink-0 items-center gap-1'>
            <span className='block size-6' />
          </div>
        }
      />,
    );
    await settled();
    expect(box(screen.getByTestId('handed')).width).toBe(24);
    expect(box(end).width).toBe(44 + 8 + 24);
    expect(box(header.querySelector('[data-slot=header-bar-start]')!).width).toBe(44 + 8 + 24);
    expect(Math.abs(centreOf(title) - centreOf(header))).toBeLessThanOrEqual(1);
  });
});
