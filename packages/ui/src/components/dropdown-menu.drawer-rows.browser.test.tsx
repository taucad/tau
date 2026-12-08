import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { ArrowUp, Box, PencilIcon, Timer } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuSwitchItem,
  DropdownMenuToggleGroupItem,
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
  it('should start every row’s icon, text and divider on one line, whatever wraps its icon', async () => {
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
            <DropdownMenuToggleGroupItem
              value='y'
              options={[
                { value: 'x', label: 'X' },
                { value: 'y', label: 'Y' },
              ]}
              onValueChange={() => undefined}
            >
              <ArrowUp />
              Up Direction
            </DropdownMenuToggleGroupItem>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger textValue='Timeout'>
                <span className='flex min-w-0 items-center gap-2'>
                  <Timer />
                  Timeout
                </span>
                <span className='ml-auto'>3 min</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem>Disabled</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      </ResponsiveSurfaceProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const drawer = await screen.findByRole('dialog', { name: 'Viewer settings' });
    const rows = [...drawer.querySelectorAll('[data-drawer-row]')];
    const [rename, ...rest] = rows;

    // The icons share one size and one start, so every row's text starts on one line.
    const icon = (row: Element): DOMRect => row.querySelector('svg')!.getBoundingClientRect();
    expect(rest).toHaveLength(4);
    for (const row of rest) {
      expect(icon(row).width).toBe(icon(rename!).width);
      expect(icon(row).left).toBe(icon(rename!).left);
      expect(textLeft(row)).toBeCloseTo(textLeft(rename!), 0);
    }

    // The divider above a row starts at the text of the row above it.
    for (const [index, row] of rest.entries()) {
      const line = getComputedStyle(row, '::before');
      const start = row.getBoundingClientRect().left + Number.parseFloat(line.left);
      expect(Math.abs(start - textLeft(rows[index]!))).toBeLessThanOrEqual(1);
    }
  });

  it('should draw a divider above every part of a card, a part that is not marked a row included', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <DropdownMenu isResponsive>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent drawerTitle='Viewer settings'>
            <DropdownMenuItem>
              <PencilIcon />
              Rename
            </DropdownMenuItem>
            <div data-testid='custom' className='flex min-h-11 items-center gap-3 px-4'>
              <Box className='size-5' />
              Custom
            </div>
            <DropdownMenuItem>
              <Timer />
              Timeout
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </ResponsiveSurfaceProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const drawer = await screen.findByRole('dialog', { name: 'Viewer settings' });
    const card = drawer.querySelector('[data-slot=dropdown-menu-drawer-card]')!;
    const parts = [...card.children];
    expect(parts).toHaveLength(3);
    for (const [index, part] of parts.entries()) {
      const line = getComputedStyle(part, '::before');
      if (index === 0) {
        expect(line.content).toBe('none');
        continue;
      }
      // Drawn, one hairline, from the text of the part above it.
      expect(line.borderTopWidth).toBe('1px');
      const start = part.getBoundingClientRect().left + Number.parseFloat(line.left);
      expect(Math.abs(start - textLeft(parts[index - 1]!))).toBeLessThanOrEqual(1);
    }
  });

  it('should mark the chosen radio row with a trailing check, its text and dividers on the card’s line', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <DropdownMenu isResponsive>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent drawerTitle='Timeout'>
            <DropdownMenuLabel>Timeout</DropdownMenuLabel>
            <DropdownMenuRadioGroup value='30s'>
              <DropdownMenuRadioItem value='15s'>15s</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value='30s'>30s</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value='1m'>1 min</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </ResponsiveSurfaceProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await screen.findByRole('dialog', { name: 'Timeout' });
    const rows = screen.getAllByRole('radio');
    const card = rows[0]!.closest('[data-slot=dropdown-menu-drawer-card]')!.getBoundingClientRect();
    for (const [index, row] of rows.entries()) {
      // The text starts at the card's 16px inset, with no indicator column before it.
      expect(textLeft(row) - card.left).toBeCloseTo(16, 0);
      if (index > 0) {
        const line = getComputedStyle(row, '::before');
        expect(row.getBoundingClientRect().left + Number.parseFloat(line.left)).toBeCloseTo(textLeft(row), 0);
      }
    }
    // Only the chosen row draws the check, at its end.
    const chosen = screen.getByRole('radio', { name: '30s' });
    expect(chosen).toHaveAttribute('aria-checked', 'true');
    const check = chosen.querySelector('[data-slot=dropdown-menu-radio-item-indicator]')!;
    expect(card.right - check.getBoundingClientRect().right).toBeCloseTo(16, 0);
    expect(screen.getByRole('radio', { name: '15s' }).querySelector('svg')).toBeNull();
  });
});
