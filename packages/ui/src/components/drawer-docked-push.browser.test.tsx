import '#components/select.browser.css';
import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { page } from 'vitest/browser';
import { ComboBoxResponsive } from '#components/combobox-responsive.js';
import type { ComboBoxGroup } from '#components/combobox-responsive.js';
import { Command, CommandGroup, CommandItem, CommandList } from '#components/command.js';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerList,
  DrawerPushPage,
  DrawerTitle,
  DrawerGrabStrip,
} from '#components/drawer.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '#components/tooltip.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(async () => {
  await page.viewport(390, 844);
});

const modelGroups: readonly ComboBoxGroup[] = [
  {
    key: 'models',
    rows: Array.from({ length: 40 }, (_, index) => ({ value: `model-${index + 1}`, title: `Model ${index + 1}` })),
  },
];

function ModelPicker({ hasTooltip = false }: { readonly hasTooltip?: boolean }): React.JSX.Element {
  const [model, setModel] = React.useState('model-1');
  const trigger = (
    <button type='button' className='h-11 shrink-0'>
      Model: {model}
    </button>
  );
  const picker = (
    <ComboBoxResponsive
      title='Model'
      description='Choose the model.'
      groups={modelGroups}
      value={model}
      isSearchEnabled={false}
      onSelect={setModel}
    >
      {hasTooltip ? <TooltipTrigger asChild>{trigger}</TooltipTrigger> : trigger}
    </ComboBoxResponsive>
  );
  return hasTooltip ? (
    <TooltipProvider>
      <Tooltip>
        {picker}
        <TooltipContent>Choose the model</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  ) : (
    picker
  );
}

/** A docked pane on its site's [0.5, 1] snaps where only the grabber and the header drag, as the phone workbench is. */
function DockedPane({
  initialSnap,
  hasTooltip,
}: {
  readonly initialSnap: number;
  readonly hasTooltip?: boolean;
}): React.JSX.Element {
  const [snap, setSnap] = React.useState<number | string | undefined>(initialSnap);
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <Drawer
        open
        handleOnly
        modal={false}
        snapPoints={[0.5, 1]}
        activeSnapPoint={snap}
        setActiveSnapPoint={(next) => {
          setSnap(next ?? undefined);
        }}
      >
        <DrawerContent
          placement='docked'
          className='data-[vaul-drawer-direction=bottom]:mt-0'
          style={{ height: '100%' }}
        >
          <DrawerGrabStrip>
            <div data-testid='pane-header' className='flex h-15 items-center border-b'>
              <button type='button' className='size-11'>
                Close
              </button>
            </div>
          </DrawerGrabStrip>
          <DrawerTitle>Chat</DrawerTitle>
          <DrawerDescription className='sr-only'>The thread</DrawerDescription>
          <div data-testid='thread' className='min-h-0 flex-1 overflow-y-auto'>
            {Array.from({ length: 30 }, (_, index) => (
              <p key={index} className='h-11'>
                Message {index + 1}
              </p>
            ))}
          </div>
          {/* A composer: its box transitions its visibility, as the chat composer's collapse does. */}
          <div data-testid='composer' className='transition-[padding,visibility] duration-200 ease-out'>
            <ModelPicker hasTooltip={hasTooltip} />
          </div>
        </DrawerContent>
      </Drawer>
    </ResponsiveSurfaceProvider>
  );
}

const content = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot=drawer-content]')!;
const layer = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot=push-page-layer]')!;

/** Waits until the sheet has stopped moving. */
const settle = async (): Promise<void> => {
  let last = Number.NaN;
  await expect
    .poll(
      () => {
        const { top } = content().getBoundingClientRect();
        const isSettled = Math.abs(top - last) < 0.5;
        last = top;
        return isSettled;
      },
      { interval: 120, timeout: 3000 },
    )
    .toBe(true);
};

describe('a picker opened from a docked workbench pane on a phone (OP19)', () => {
  it('should push its page over the visible sheet at 50%, inside the same drawer', async () => {
    render(<DockedPane initialSnap={0.5} />);
    await settle();
    const sheetTop = content().getBoundingClientRect().top;

    screen.getByRole('button', { name: 'Model: model-1' }).click();
    const pushed = await screen.findByRole('region', { name: 'Model' });

    expect(document.querySelectorAll('[data-slot=drawer-content]')).toHaveLength(1);
    expect(content().contains(pushed)).toBe(true);
    await settle();
    /* The sheet did not move, and the page spans it from under the grabber row to the screen's bottom. */
    expect(content().getBoundingClientRect().top).toBeCloseTo(sheetTop, 0);
    const box = layer().getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(sheetTop);
    expect(box.top).toBeLessThan(sheetTop + 12);
    expect(box.bottom).toBeCloseTo(844, 0);
    expect(box.left).toBeLessThanOrEqual(1);
    expect(box.right).toBeGreaterThanOrEqual(389);
    /* Nothing of the pane shows, takes a pointer or takes focus under the page; never by `visibility`, which its
       descendants would inherit (and a descendant's visibility transition would keep for a frame after). */
    for (const covered of [screen.getByTestId('thread'), screen.getByTestId('pane-header')]) {
      expect(covered.inert).toBe(true);
      expect(getComputedStyle(covered).opacity).toBe('0');
      expect(getComputedStyle(covered).visibility).toBe('visible');
    }
    const middle = document.elementFromPoint(195, (box.top + box.bottom) / 2);
    expect(middle && layer().contains(middle)).toBe(true);
    /* The page's long list scrolls inside the visible sheet. */
    expect(layer().scrollHeight).toBeGreaterThan(layer().clientHeight);
  });

  it('should follow the sheet to full and keep ending at the bottom of the screen', async () => {
    render(<DockedPane initialSnap={1} />);
    await settle();
    screen.getByRole('button', { name: 'Model: model-1' }).click();
    await screen.findByRole('region', { name: 'Model' });
    await settle();
    const box = layer().getBoundingClientRect();
    expect(box.top - content().getBoundingClientRect().top).toBeLessThan(12);
    expect(box.bottom).toBeCloseTo(844, 0);
  });

  it('should make the page header the grab strip, with Back still a button', async () => {
    render(<DockedPane initialSnap={0.5} />);
    await settle();
    screen.getByRole('button', { name: 'Model: model-1' }).click();
    const pushed = await screen.findByRole('region', { name: 'Model' });
    await expect.poll(() => pushed.getAnimations().length).toBe(0);

    const header = pushed.querySelector<HTMLElement>('[data-drawer-grab-strip]')!;
    expect(header).not.toBeNull();
    /* The whole header, Back included, is the strip: a press on Back reaches Back and drags the sheet. */
    const backButton = screen.getByRole('button', { name: 'Back' });
    expect(header.contains(backButton)).toBe(true);
    expect(backButton.closest('[data-vaul-no-drag]')).toBeNull();
    /* Under the page's own scroll a touch on the header never becomes the browser's pan, which cancels the drag. */
    expect(getComputedStyle(header.querySelector('[data-slot=push-page-header]')!).touchAction).toBe('none');
    const back = backButton.getBoundingClientRect();
    const pressed = document.elementFromPoint(back.left + back.width / 2, back.top + back.height / 2);
    expect(pressed?.closest('button')).toBe(backButton);
    vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => undefined);
    const swallowPointerOut = (event: Event): void => {
      event.stopPropagation();
    };
    globalThis.addEventListener('pointerout', swallowPointerOut, { capture: true });
    onTestFinished(() => {
      globalThis.removeEventListener('pointerout', swallowPointerOut, { capture: true });
    });
    const sheetTop = content().getBoundingClientRect().top;
    const x = back.left + back.width / 2;
    const y = back.top + back.height / 2;
    backButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x, clientY: y, pointerId: 1 }));
    for (let step = 1; step <= 12; step += 1) {
      backButton.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y - step * 25, pointerId: 1 }),
      );
      // oxlint-disable-next-line no-await-in-loop -- one pointer move per frame, in order, as a finger drags
      await new Promise((resolve) => {
        setTimeout(resolve, 16);
      });
    }
    backButton.dispatchEvent(
      new PointerEvent('pointerup', { bubbles: true, clientX: x, clientY: y - 300, pointerId: 1 }),
    );
    backButton.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: x, clientY: y - 300 }));
    await settle();
    /* The sheet went to full, and the drag's click did not take the page back. */
    expect(content().getBoundingClientRect().top).toBeLessThan(sheetTop - 100);
    expect(pushed).toBeVisible();
    /* Below the header the page's rows take their own taps. */
    const row = screen.getByRole('option', { name: /Model 3$/u }).getBoundingClientRect();
    const tapped = document.elementFromPoint(row.left + row.width / 2, row.top + row.height / 2);
    expect(tapped?.closest('[data-vaul-handle]') ?? null).toBeNull();
  });

  it('should bring the pane back as it was on Back and on Escape: scrolled, shown, its trigger focused', async () => {
    render(<DockedPane initialSnap={0.5} />);
    await settle();
    const thread = screen.getByTestId('thread');
    thread.scrollTop = 400;
    const trigger = screen.getByRole('button', { name: 'Model: model-1' });
    trigger.focus();
    trigger.click();
    await screen.findByRole('region', { name: 'Model' });
    expect(trigger).not.toHaveFocus();

    screen.getByRole('button', { name: 'Back' }).click();
    await expect.poll(() => screen.queryByRole('region', { name: 'Model' })).toBeNull();
    expect(content()).not.toHaveAttribute('data-pushed');
    expect(thread.scrollTop).toBe(400);
    expect(thread.inert).toBe(false);
    expect(getComputedStyle(thread).opacity).toBe('1');
    expect(getComputedStyle(layer()).display).toBe('none');
    await expect.poll(() => document.activeElement).toBe(trigger);

    trigger.click();
    await screen.findByRole('region', { name: 'Model' });
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await expect.poll(() => screen.queryByRole('region', { name: 'Model' })).toBeNull();
    expect(document.querySelectorAll('[data-slot=drawer-content]')).toHaveLength(1);
    expect(thread.scrollTop).toBe(400);
    await expect.poll(() => document.activeElement).toBe(trigger);
  });

  it('should choose an option and step back to the pane', async () => {
    render(<DockedPane initialSnap={0.5} />);
    await settle();
    screen.getByRole('button', { name: 'Model: model-1' }).click();
    await screen.findByRole('region', { name: 'Model' });
    screen.getByRole('option', { name: /Model 2$/u }).click();
    await expect.poll(() => screen.queryByRole('region', { name: 'Model' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Model: model-2' })).toBeVisible();
    expect(content()).not.toHaveAttribute('data-pushed');
  });

  it('should hand focus back to a trigger whose box transitions its visibility, opening no tooltip after a tap', async () => {
    /* A phone's coarse pointer, for the tooltip's touch rule; the rest of the page reads its media as it is. */
    const matchMedia = globalThis.matchMedia.bind(globalThis);
    vi.spyOn(globalThis, 'matchMedia').mockImplementation((query: string) => {
      const list = matchMedia(query);
      if (query !== '(pointer: coarse)') {
        return list;
      }
      return Object.create(list, {
        matches: { value: true },
        addEventListener: { value: list.addEventListener.bind(list) },
        removeEventListener: { value: list.removeEventListener.bind(list) },
      }) as MediaQueryList;
    });
    render(<DockedPane initialSnap={1} hasTooltip />);
    await settle();
    const trigger = page.getByRole('button', { name: 'Model: model-1' });
    for (const close of ['back', 'choice'] as const) {
      // oxlint-disable-next-line no-await-in-loop -- each close starts from the pane the last one returned to.
      await page.getByRole('button', { name: /^Model: / }).click();
      // oxlint-disable-next-line no-await-in-loop -- the page must show before it is closed.
      await screen.findByRole('region', { name: 'Model' });
      // oxlint-disable-next-line no-await-in-loop -- a real press, so the returned focus is not a keyboard's.
      await (close === 'back'
        ? page.getByRole('button', { name: 'Back' }).click()
        : page.getByRole('option', { name: /Model 1$/u }).click());
      // oxlint-disable-next-line no-await-in-loop -- focus returns once the page has gone.
      await expect.poll(() => document.activeElement).toBe(trigger.element());
      expect(screen.queryByRole('tooltip')).toBeNull();
    }
  });
});

/** A list shared with a desktop popover, pushed as a page by a site of its own (as the file picker is). */
function PaneWithListPage(): React.JSX.Element {
  const [isOpen, setIsOpen] = React.useState(false);
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <Drawer open handleOnly modal={false} snapPoints={[1]} activeSnapPoint={1}>
        <DrawerContent placement='docked' style={{ height: '100%' }}>
          <DrawerTitle>Details</DrawerTitle>
          <DrawerDescription className='sr-only'>The project</DrawerDescription>
          <button
            type='button'
            onClick={() => {
              setIsOpen(true);
            }}
          >
            Main file
          </button>
          {isOpen ? (
            <DrawerPushPage
              title='Files'
              onBack={() => {
                setIsOpen(false);
              }}
            >
              <DrawerList className='drawer-command-rows drawer-command-cards contents'>
                <Command>
                  <CommandList>
                    <CommandGroup>
                      <CommandItem value='main.ts'>main.ts</CommandItem>
                      <CommandItem value='part.ts'>part.ts</CommandItem>
                    </CommandGroup>
                  </CommandList>
                </Command>
              </DrawerList>
            </DrawerPushPage>
          ) : null}
        </DrawerContent>
      </Drawer>
    </ResponsiveSurfaceProvider>
  );
}

/** The colour a fill computes to (a token or a keyword), read off a probe in the page. */
const fillColour = (within: HTMLElement, fill: string): string => {
  const probe = document.createElement('div');
  probe.style.backgroundColor = fill;
  within.append(probe);
  const { backgroundColor } = getComputedStyle(probe);
  probe.remove();
  return backgroundColor;
};

describe('a list pushed as a drawer page (Rule 5)', () => {
  it('should paint no surface of its own: the page shows its ground and the rows sit in a card', async () => {
    render(<PaneWithListPage />);
    screen.getByRole('button', { name: 'Main file' }).click();
    const pushed = await screen.findByRole('region', { name: 'Files' });
    const command = pushed.querySelector<HTMLElement>('[data-slot=command]')!;
    const card = pushed.querySelector<HTMLElement>('[data-slot=command-group] [cmdk-group-items]')!;

    expect(getComputedStyle(command).backgroundColor).toBe(fillColour(pushed, 'transparent'));
    expect(getComputedStyle(pushed).backgroundColor).toBe(fillColour(pushed, 'var(--drawer-ground)'));
    expect(getComputedStyle(card).backgroundColor).toBe(fillColour(pushed, 'var(--drawer-card)'));
    expect(card).toContainElement(screen.getByRole('option', { name: 'part.ts' }));
  });
});
