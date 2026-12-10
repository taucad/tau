import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { AtSign, Camera, Cpu, Paperclip } from 'lucide-react';
import { ComboBoxResponsive } from '#components/combobox-responsive.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '#components/dropdown-menu.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

/*
 * Every phone drawer menu is grouped cards on the drawer's ground (Rule 5): the cards part by spacing alone, never a
 * drawn line, share one inset, and every row in them, a sub-view trigger's included, takes the row text. Drawn with the
 * shipped styles in Chromium, for a responsive combobox and a responsive menu alike.
 */

beforeEach(async () => {
  await page.viewport(390, 844);
  await commands.emulateCoarsePointer(true);
});

afterEach(async () => {
  cleanup();
  await commands.emulateCoarsePointer(false);
});

/** Waits for the drawer's open animation to settle. */
const settle = async (): Promise<HTMLElement> => {
  const dialog = await screen.findByRole('dialog');
  await new Promise((resolve) => {
    setTimeout(resolve, 600);
  });
  return dialog;
};

/** The drawn text of an element's label: its first text node's parent. */
const labelOf = (element: Element, text: string): HTMLElement => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.textContent?.trim() === text ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  const node = walker.nextNode();
  expect(node, `text ${text}`).not.toBeNull();
  return node!.parentElement!;
};

/** Asserts nothing is drawn in the gap between two vertically stacked cards: no hairline, separator or border. */
const expectBareGap = (upper: Element, lower: Element): void => {
  const top = upper.getBoundingClientRect().bottom;
  const bottom = lower.getBoundingClientRect().top;
  expect(bottom - top).toBeGreaterThanOrEqual(12);
  const { left, right } = upper.getBoundingClientRect();
  for (let y = Math.ceil(top) + 1; y < bottom - 1; y += 1) {
    for (const x of [left + 4, (left + right) / 2, right - 4]) {
      const hit = document.elementFromPoint(x, y);
      expect(hit?.closest('[role=separator], [data-slot$=separator]'), `separator at ${x},${y}`).toBeNull();
      if (hit) {
        const style = getComputedStyle(hit);
        expect(style.backgroundImage, `hairline at ${x},${y}`).toBe('none');
      }
    }
  }
};

/** Asserts two cards share their left and right edges. */
const expectSameEdges = (first: Element, second: Element): void => {
  const a = first.getBoundingClientRect();
  const b = second.getBoundingClientRect();
  expect(b.left).toBe(a.left);
  expect(b.right).toBe(a.right);
};

describe('combobox drawer cards', () => {
  it('should draw the sub-view triggers as a card like the rows above: no line, same edges, same row text', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <ComboBoxResponsive<string>
          title='Add context'
          description='Attach files or context'
          groupedItems={[{ name: '', items: ['Camera', 'Attach image or PDF', 'Add context'] }]}
          subViews={[
            {
              id: 'kernel',
              title: 'Kernel',
              label: (
                <span className='flex min-w-0 flex-1 items-center gap-2'>
                  <Cpu aria-hidden />
                  <span className='text-foreground'>Kernel</span>
                  <span className='ml-auto truncate'>Auto</span>
                </span>
              ),
              groupedItems: [{ name: '', items: ['Replicad', 'OpenSCAD'] }],
            },
          ]}
          getValue={(item) => item}
          renderLabel={(item) => (
            <span className='flex items-center gap-2'>
              {item === 'Camera' ? <Camera aria-hidden /> : item === 'Add context' ? <AtSign /> : <Paperclip />}
              {item}
            </span>
          )}
          onSelect={vi.fn()}
        >
          <button type='button'>Open</button>
        </ComboBoxResponsive>
      </ResponsiveSurfaceProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = await settle();

    const cards = [...dialog.querySelectorAll('[data-slot=command-group] [cmdk-group-items]')];
    expect(cards).toHaveLength(2);
    expectSameEdges(cards[0]!, cards[1]!);
    expectBareGap(cards[0]!, cards[1]!);

    const trigger = dialog.querySelector<HTMLElement>('[data-combobox-part=sub-view-trigger]')!;
    const item = labelOf(dialog, 'Camera').closest<HTMLElement>('[data-slot=command-item]')!;
    expect(trigger).toHaveAttribute('data-slot', 'command-item');
    const triggerStyle = getComputedStyle(labelOf(trigger, 'Kernel'));
    const itemStyle = getComputedStyle(labelOf(item, 'Camera'));
    expect(triggerStyle.fontSize).toBe(itemStyle.fontSize);
    expect(triggerStyle.fontSize).toBe('17px');
    expect(getComputedStyle(trigger).paddingLeft).toBe(getComputedStyle(item).paddingLeft);
    expect(trigger.getBoundingClientRect().left).toBe(item.getBoundingClientRect().left);
  });
});

/** Rows a caller composes in its own component: the menu cannot see the separator inside it. */
function NestedRows(): React.JSX.Element {
  return (
    <>
      <DropdownMenuItem>Duplicate</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem>Delete</DropdownMenuItem>
    </>
  );
}

describe('menu drawer cards', () => {
  it('should part cards at a separator by spacing alone, with a sub trigger as a row like any other', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <DropdownMenu isResponsive>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent drawerTitle='Add context'>
            <DropdownMenuItem>
              <Camera />
              Camera
            </DropdownMenuItem>
            <DropdownMenuItem>
              <Paperclip />
              Attach
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger textValue='Kernel'>
                <span className='flex min-w-0 items-center gap-2'>
                  <Cpu />
                  Kernel
                </span>
                <span className='ml-auto'>Auto</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem>Replicad</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuSeparator />
            <NestedRows />
          </DropdownMenuContent>
        </DropdownMenu>
      </ResponsiveSurfaceProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = await settle();

    const cards = [...dialog.querySelectorAll('[data-slot=dropdown-menu-drawer-card]')];
    expect(cards).toHaveLength(3);
    expectSameEdges(cards[0]!, cards[1]!);
    expectSameEdges(cards[0]!, cards[2]!);
    expectBareGap(cards[0]!, cards[1]!);
    expectBareGap(cards[1]!, cards[2]!);
    /* A separator the menu cannot see sits in a card, where the rows' own divider already parts its rows. */
    expect(dialog.querySelector('[data-slot=dropdown-menu-separator], [role=separator]')).toBeNull();

    const trigger = dialog.querySelector<HTMLElement>('[data-slot=dropdown-menu-sub-trigger]')!;
    const item = labelOf(dialog, 'Camera').closest<HTMLElement>('[data-slot=dropdown-menu-item]')!;
    expect(getComputedStyle(labelOf(trigger, 'Kernel')).fontSize).toBe(getComputedStyle(item).fontSize);
    expect(getComputedStyle(trigger).paddingLeft).toBe(getComputedStyle(item).paddingLeft);
  });
});
