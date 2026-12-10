import '#components/select.browser.css';
import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { Aperture, Box, Timer } from 'lucide-react';
import {
  Drawer,
  DrawerBar,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
  drawerRowAttributes,
} from '#components/drawer.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuSwitchItem,
  DropdownMenuTrigger,
} from '#components/dropdown-menu.js';
import { SliderInput } from '#components/slider-input.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    emulateCoarsePointer(coarse: boolean): Promise<void>;
    touchDrag(
      selector: string,
      drag: { readonly x?: number; readonly y?: number; readonly dx: number; readonly dy: number },
    ): Promise<void>;
  }
}

/*
 * A drawer scrolls vertically only (Mobile UI Policy, Rule 5). Real touch drags through Chromium's input pipeline, on a
 * 390 px phone, go sideways across a slider, a row and a scroll region whose content is a few pixels wider than the
 * sheet (the subpixel overflow that made the sheet a sideways scroller): nothing in the drawer, nor above it, scrolls.
 */

beforeEach(async () => {
  await page.viewport(390, 844);
  await commands.emulateCoarsePointer(true);
});

afterEach(async () => {
  cleanup();
  scrubbed.mockClear();
  await commands.emulateCoarsePointer(false);
});

const content = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot=drawer-content]')!;

/** Waits for the sheet's slide and the browser's scroll to come to rest. */
const settle = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 350);
  });
  await Promise.all(
    content()
      .getAnimations({ subtree: true })
      .map(async (animation) => animation.finished.catch(() => undefined)),
  );
};

/** Every element of the drawer, and every ancestor of it, that has scrolled sideways. */
const scrolledSideways = (): string[] => {
  const sheet = content();
  const ancestors: Element[] = [];
  for (let node = sheet.parentElement; node; node = node.parentElement) {
    ancestors.push(node);
  }
  return [sheet, ...sheet.querySelectorAll('*'), ...ancestors, document.scrollingElement!]
    .filter((element) => element.scrollLeft !== 0)
    .map(
      (element) =>
        `${element.tagName}[${element instanceof HTMLElement ? (element.dataset['slot'] ?? '') : ''}] ${element.scrollLeft}`,
    );
};

/** The sheet's header and its content start at its inner edge: nothing has moved sideways. */
const expectContentInside = (): void => {
  const sheet = content();
  const start = sheet.getBoundingClientRect().left + sheet.clientLeft;
  for (const part of sheet.querySelectorAll('[data-slot=drawer-bar], [data-slot=drawer-divider], [data-testid]')) {
    expect(part.getBoundingClientRect().left).toBeCloseTo(start, 0);
  }
};

/** An inline axis that no gesture scrolls: `clip`, or the `hidden` it computes to beside a scrolling block axis. */
const clipped = /^(?:clip|hidden)$/u;

const sideways = [
  { name: 'leftwards', dx: -180 },
  { name: 'rightwards', dx: 180 },
] as const;

const scrubbed = vi.fn<(value: number) => void>();

const Row = ({ label }: { readonly label: string }): React.JSX.Element => (
  <button type='button' {...drawerRowAttributes} className='relative flex min-h-11 w-full shrink-0 items-center px-4'>
    {label}
  </button>
);

/**
 * A sheet that reaches full: its header, then a body that scrolls (a pane's body, a page) holding a slider row and
 * rows a few pixels wider than the sheet, as a rounded width or a hairline can be.
 */
const Sheet = (): React.JSX.Element => (
  <Drawer defaultOpen>
    <DrawerTrigger>Open</DrawerTrigger>
    <DrawerContent aria-describedby={undefined}>
      <DrawerBar>
        <DrawerTitle>Viewer settings</DrawerTitle>
      </DrawerBar>
      <div data-testid='body' data-drawer-scroll='' className='min-h-0 flex-1 overflow-y-auto'>
        <div
          data-testid='slider-row'
          {...drawerRowAttributes}
          className='relative flex min-h-11 items-center gap-3 px-4'
        >
          <Aperture className='size-5' />
          <span className='flex-1'>Field of view</span>
          <div className='w-36'>
            <SliderInput
              value={60}
              min={0}
              max={90}
              step={1}
              aria-label='Field of view'
              className='h-9 w-full'
              onScrubChange={scrubbed}
            />
          </div>
        </div>
        <div data-testid='wide' className='w-[calc(100%+3px)]'>
          {Array.from({ length: 30 }, (_, index) => (
            <Row key={index} label={`Row ${index + 1}`} />
          ))}
        </div>
      </div>
    </DrawerContent>
  </Drawer>
);

describe('a drawer scrolls vertically only', () => {
  it('should clip the inline axis of the sheet and of its scroll regions at every snap', async () => {
    render(<Sheet />);
    await settle();
    expect(getComputedStyle(content()).overflowX).toMatch(clipped);

    await userEvent.click(screen.getByRole('button', { name: 'Expand' }));
    await settle();
    expect(content()).toHaveAttribute('data-snap', 'top');
    // Its inline axis stays clipped at full, never the `auto` that a scrolling `overflow-y` implies.
    expect(getComputedStyle(content()).overflowX).toMatch(clipped);
    // A region that scrolls vertically inside the sheet clips its inline axis too.
    expect(getComputedStyle(screen.getByTestId('body')).overflowY).toBe('auto');
    expect(getComputedStyle(screen.getByTestId('body')).overflowX).toMatch(clipped);
  });

  it.each(sideways)('should move nothing sideways when a row is dragged $name at full', async ({ dx }) => {
    render(<Sheet />);
    await settle();
    await userEvent.click(screen.getByRole('button', { name: 'Expand' }));
    await settle();

    await commands.touchDrag('[data-testid=wide] [data-drawer-row]:nth-child(3)', { x: 0.5, dx, dy: 4 });
    await settle();

    expect(scrolledSideways()).toEqual([]);
    expectContentInside();
  });

  it.each(sideways)('should scrub the slider, not pan the sheet, when it is dragged $name', async ({ dx }) => {
    render(<Sheet />);
    await settle();
    await userEvent.click(screen.getByRole('button', { name: 'Expand' }));
    await settle();
    expect(getComputedStyle(document.querySelector('[data-slot=slider-input]')!).touchAction).toBe('pan-y');

    await commands.touchDrag('[data-slot=slider-input]', { x: dx < 0 ? 0.9 : 0.1, dx, dy: 3 });
    await settle();

    expect(scrolledSideways()).toEqual([]);
    expectContentInside();
    // The drag scrubbed the value: the browser never took it as a pan.
    expect(scrubbed).toHaveBeenCalled();
    const last = scrubbed.mock.calls.at(-1)![0];
    expect(dx < 0 ? last < 60 : last > 60).toBe(true);
  });

  it('should still scroll vertically at full', async () => {
    render(<Sheet />);
    await settle();
    await userEvent.click(screen.getByRole('button', { name: 'Expand' }));
    await settle();

    await commands.touchDrag('[data-testid=wide] [data-drawer-row]:nth-child(12)', { dx: 0, dy: -300 });
    await settle();

    expect(screen.getByTestId('body').scrollTop).toBeGreaterThan(0);
    expect(scrolledSideways()).toEqual([]);
  });

  it('should move nothing sideways in a menu drawer’s list and its pushed page', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <DropdownMenu isResponsive>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent drawerTitle='Viewer settings'>
            <DropdownMenuLabel>Model</DropdownMenuLabel>
            <DropdownMenuSwitchItem icon={<Box />} isChecked>
              Surfaces
            </DropdownMenuSwitchItem>
            <DropdownMenuSeparator />
            <DropdownMenuSub>
              <DropdownMenuSubTrigger textValue='Timeout'>
                <Timer />
                Timeout
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <div data-testid='wide-page' className='w-[calc(100%+3px)]'>
                  {Array.from({ length: 4 }, (_, index) => (
                    <DropdownMenuItem key={index}>{`Option ${index + 1}`}</DropdownMenuItem>
                  ))}
                </div>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      </ResponsiveSurfaceProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await screen.findByRole('dialog', { name: 'Viewer settings' });
    await settle();
    for (const region of content().querySelectorAll('[data-drawer-scroll]')) {
      expect(getComputedStyle(region).overflowX).toMatch(clipped);
    }

    await commands.touchDrag('[data-slot=dropdown-menu-drawer-items]', { x: 0.7, dx: -180, dy: 3 });
    await settle();
    expect(scrolledSideways()).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: /Timeout/u }));
    await screen.findByText('Option 1');
    await settle();
    await commands.touchDrag('[data-testid=wide-page]', { x: 0.7, dx: -180, dy: 3 });
    await settle();
    expect(scrolledSideways()).toEqual([]);
  });
});
