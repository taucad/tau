import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { Box, PencilIcon } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSwitchItem,
  DropdownMenuTrigger,
} from '#components/dropdown-menu.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

/*
 * A menu drawer's card on a phone, drawn with the shipped styles in Chromium: every row's text starts on one line, a
 * switch row's included, and each divider starts where the text of the row above it does (OP59).
 */

beforeEach(async () => {
  await page.viewport(390, 844);
  await commands.emulateCoarsePointer(true);
});

afterEach(async () => {
  cleanup();
  await commands.emulateCoarsePointer(false);
});

/** The left edge of the first drawn text in an element. */
const textLeft = (element: Element): number => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  const node = walker.nextNode();
  const range = document.createRange();
  range.selectNodeContents(node!);
  return range.getBoundingClientRect().left;
};

describe('menu drawer rows', () => {
  it('should start a switch row’s icon, text and divider where every other row’s do', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <DropdownMenu isResponsive>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent drawerTitle='Viewer settings'>
            <DropdownMenuLabel>Model</DropdownMenuLabel>
            <DropdownMenuItem>
              <PencilIcon />
              Rename
            </DropdownMenuItem>
            <DropdownMenuSwitchItem icon={<Box />} isChecked>
              Surfaces
            </DropdownMenuSwitchItem>
            <DropdownMenuSwitchItem icon={<Box />} isChecked={false}>
              Edges
            </DropdownMenuSwitchItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ResponsiveSurfaceProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const drawer = await screen.findByRole('dialog', { name: 'Viewer settings' });
    const rename = drawer.querySelector('[data-drawer-row]:not([role=switch])')!;
    const [surfaces, edges] = [...drawer.querySelectorAll('[data-drawer-row][role=switch]')];

    // The icons share one size and one start, so the text starts on one line.
    const icon = (row: Element): DOMRect => row.querySelector('svg')!.getBoundingClientRect();
    expect(icon(surfaces!).width).toBe(icon(rename).width);
    expect(icon(surfaces!).left).toBe(icon(rename).left);
    expect(textLeft(surfaces!)).toBeCloseTo(textLeft(rename), 0);

    // The divider above a row starts at the text of the row above it.
    for (const [above, row] of [
      [rename, surfaces!],
      [surfaces!, edges!],
    ] as const) {
      const line = getComputedStyle(row, '::before');
      const start = row.getBoundingClientRect().left + Number.parseFloat(line.left);
      expect(Math.abs(start - textLeft(above))).toBeLessThanOrEqual(1);
    }
  });
});
