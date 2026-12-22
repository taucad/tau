import '#components/select.browser.css';
import { useState } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { ComboBoxResponsive } from '#components/combobox-responsive.js';
import type { ComboBoxGroup } from '#components/combobox-responsive.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '#components/drawer.js';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    emulateReducedMotion(reduce: boolean): Promise<void>;
  }
}

const items = Array.from({ length: 60 }, (_, index) => `Item ${String(index + 1).padStart(2, '0')}`);

function LongPicker({ onSelect }: { readonly onSelect: (item: string) => void }): React.JSX.Element {
  const [search, setSearch] = useState('');
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <ComboBoxResponsive
        title='Items'
        description='Pick an item'
        groupedItems={[{ name: 'All', items }]}
        search={search}
        getValue={(item) => item}
        renderLabel={(item) => item}
        searchPlaceHolder='Search items'
        onSearchChange={setSearch}
        onSelect={onSelect}
      >
        <button type='button'>Open</button>
      </ComboBoxResponsive>
    </ResponsiveSurfaceProvider>
  );
}

/** The nearest ancestor that scrolls the list. */
const scrollerOf = (element: Element): HTMLElement => {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  throw new Error('No scrolling ancestor');
};

/** Scrolls the list well down and returns how far the header moved on screen, and whether rows stay under it. */
const scrollAndMeasure = async (header: HTMLElement): Promise<{ moved: number; isOnTop: boolean }> => {
  const scroller = scrollerOf(header);
  /* From the top each time, so the open-search case scrolls too, not only the closed one before it. */
  scroller.scrollTop = 0;
  await new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });
  expect(scroller.scrollTop).toBe(0);
  const before = header.getBoundingClientRect().top;
  scroller.scrollTop = 1200;
  await new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });
  expect(scroller.scrollTop).toBeGreaterThan(400);
  const box = header.getBoundingClientRect();
  const topmost = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  /* The grabber's Expand / Collapse target reaches over the header by design (OP69); no row may paint there. */
  const moved = Math.abs(box.top - before);
  if (!topmost) {
    return { moved, isOnTop: false };
  }
  const isOnTop =
    !topmost.closest('[cmdk-item]') &&
    (header.contains(topmost) || Boolean(topmost.closest('[data-slot=drawer-handle-row]')));
  return { moved, isOnTop };
};

/** Waits for vaul's open animation and snap transition to settle. */
const settle = async (sheet: HTMLElement): Promise<void> => {
  let last = Number.NaN;
  await expect
    .poll(
      () => {
        const { top } = sheet.getBoundingClientRect();
        const isSettled = Math.abs(top - last) < 0.5;
        last = top;
        return isSettled;
      },
      { interval: 120, timeout: 3000 },
    )
    .toBe(true);
};

beforeEach(async () => {
  await page.viewport(390, 844);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ComboBoxResponsive sheet search header', () => {
  it('stays pinned at the top of a long list with search closed and open, and keyboard picking still works', async () => {
    const onSelect = vi.fn();
    render(<LongPicker onSelect={onSelect} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = await screen.findByRole('dialog');
    await settle(dialog);
    /* The top snap, where the sheet scrolls its list under the header. */
    await userEvent.click(screen.getByRole('button', { name: 'Expand' }));
    await settle(dialog);
    expect(dialog).toHaveAttribute('data-snap', 'top');
    const header = await waitFor(() => {
      const bar = dialog.querySelector<HTMLElement>('[data-slot=combobox-drawer-header]');
      expect(bar).not.toBeNull();
      return bar!;
    });

    const closed = await scrollAndMeasure(header);
    expect(closed).toEqual({ moved: 0, isOnTop: true });

    /* The magnifier still takes a tap with the list scrolled under the header. */
    const magnifier = screen.getByRole('button', { name: 'Search' }).getBoundingClientRect();
    const hit = document.elementFromPoint(magnifier.left + magnifier.width / 2, magnifier.top + magnifier.height / 2);
    expect(hit?.closest('button')).toHaveAccessibleName('Search');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    const field = await waitFor(() => {
      const input = document.activeElement;
      expect(input).toHaveAttribute('placeholder', 'Search items');
      return input as HTMLInputElement;
    });
    const openHeader = field.closest<HTMLElement>('[data-slot=combobox-search-header]')!;
    const opened = await scrollAndMeasure(openHeader);
    expect(opened).toEqual({ moved: 0, isOnTop: true });

    await userEvent.type(field, 'Item 4');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(onSelect).toHaveBeenCalledWith('Item 41');
  });

  it('keeps a popover’s opening focus on a row action inside its list, where arrows still move the highlight', async () => {
    await page.viewport(1440, 900);
    render(
      <ResponsiveSurfaceProvider isMobile={false} container={undefined}>
        <ComboBoxResponsive
          title='Rows'
          description='Pick a row'
          groupedItems={[{ name: 'Rows', items: ['A', 'B', 'C'] }]}
          getValue={(item) => item}
          renderLabel={(item) => (
            <span>
              {item}
              <button type='button'>Edit {item}</button>
            </span>
          )}
          searchPlaceHolder='Search rows'
          onSelect={() => undefined}
        >
          <button type='button'>Open</button>
        </ComboBoxResponsive>
      </ResponsiveSurfaceProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await screen.findByRole('dialog');
    await expect.poll(() => document.activeElement?.textContent).toBe('Edit A');
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: /^B/ })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('ComboBoxResponsive sheet details at phone width', () => {
  const groups: ComboBoxGroup[] = [
    {
      key: 'kernels',
      rows: [
        { value: 'auto', title: 'Automatic', badge: { text: 'Recommended' } },
        {
          value: 'more',
          title: 'More kernels',
          trailing: {
            kind: 'chevron',
            view: {
              key: 'more',
              title: 'More kernels',
              groups: [{ key: 'all', rows: [{ value: 'openscad', title: 'OpenSCAD' }] }],
            },
          },
        },
      ],
    },
  ];

  function KernelPicker(): React.JSX.Element {
    return (
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <ComboBoxResponsive title='Kernel' description='Pick a kernel' groups={groups} value='auto' onSelect={vi.fn()}>
          <button type='button'>Open</button>
        </ComboBoxResponsive>
      </ResponsiveSurfaceProvider>
    );
  }

  afterEach(async () => {
    await commands.emulateReducedMotion(false);
  });

  it('draws the sheet tier: 17/24 rows, 22px badges and a Close with the sheet control shadow (OP37, OP45, OP60)', async () => {
    render(<KernelPicker />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = await screen.findByRole('dialog');
    await settle(dialog);

    const title = dialog.querySelector<HTMLElement>('[data-slot=combobox-row-title]')!;
    expect(`${getComputedStyle(title).fontSize}/${getComputedStyle(title).lineHeight}`).toBe('17px/24px');
    const badge = dialog.querySelector<HTMLElement>('[data-slot=combobox-row-badge]')!;
    expect(badge.getBoundingClientRect().height).toBe(22);
    expect(getComputedStyle(screen.getByRole('button', { name: 'Close' })).boxShadow).toBe(
      'rgba(0, 0, 0, 0.06) 0px 2px 10px 0px',
    );
  });

  it('draws the open search as a 44px capsule with a 44px X circle beside it (the shared header search)', async () => {
    render(<LongPicker onSelect={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = await screen.findByRole('dialog');
    await settle(dialog);
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));

    const close = await screen.findByRole('button', { name: 'Close search' });
    const field = within(dialog).getByRole('combobox');
    const closeBox = close.getBoundingClientRect();
    expect(closeBox.height).toBe(44);
    expect(closeBox.width).toBe(44);
    expect(field.getBoundingClientRect().height).toBe(44);
    expect(Number.parseFloat(getComputedStyle(field).borderTopLeftRadius)).toBeGreaterThanOrEqual(22);
    expect(within(dialog).queryByRole('button', { name: 'Cancel' })).toBeNull();
  });

  it('cross-fades a pushed view under reduced motion, with no slide (OP19)', async () => {
    await commands.emulateReducedMotion(true);
    render(<KernelPicker />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = await screen.findByRole('dialog');
    await settle(dialog);
    const names: string[] = [];
    const record = (event: AnimationEvent): void => {
      const target = event.target instanceof HTMLElement ? event.target : undefined;
      if (target?.closest('[data-slot=command-list]')) {
        names.push(event.animationName);
      }
    };
    document.addEventListener('animationstart', record);
    onTestFinished(() => {
      document.removeEventListener('animationstart', record);
    });

    await userEvent.click(screen.getByRole('option', { name: /More kernels/u }));

    await expect.poll(() => names).toContain('view-fade');
    expect(names.some((name) => name === 'enter')).toBe(false);
    const list = dialog.querySelector<HTMLElement>('[data-slot=command-list]')!;
    expect(getComputedStyle(list).animationDuration).toBe('0.15s');
  });
});

describe('ComboBoxResponsive actions', () => {
  const actions = [
    { id: 'recovery', actions: [{ id: 'recover', label: 'Grant access', icon: <svg />, onSelect: vi.fn() }] },
    {
      id: 'locations',
      actions: [
        { id: 'connect', label: 'Connect a folder…', icon: <svg />, onSelect: vi.fn() },
        { id: 'manage', label: 'Manage locations…', icon: <svg />, onSelect: vi.fn() },
      ],
    },
  ];

  function ActionPicker({
    isMobile,
    choices,
  }: {
    readonly isMobile: boolean;
    readonly choices: readonly string[];
  }): React.JSX.Element {
    return (
      <ResponsiveSurfaceProvider isMobile={isMobile} container={undefined}>
        <ComboBoxResponsive
          title='Location'
          description='Pick a location'
          groupedItems={[{ name: 'Create in', items: [...choices] }]}
          getValue={(item) => item}
          renderLabel={(item) => item}
          isSearchEnabled={false}
          actions={actions}
          onSelect={vi.fn()}
        >
          <button type='button'>Open</button>
        </ComboBoxResponsive>
      </ResponsiveSurfaceProvider>
    );
  }

  const cardOf = (name: string): DOMRect =>
    screen.getByRole('option', { name }).closest('[cmdk-group-items]')!.getBoundingClientRect();

  it('draws each group as a drawer card of standard rows, 16px below the card before it (Rule 5)', async () => {
    render(<ActionPicker isMobile choices={['Home', 'Projects']} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await settle(await screen.findByRole('dialog'));

    const choice = screen.getByRole('option', { name: 'Home' });
    const action = screen.getByRole('option', { name: 'Grant access' });
    expect(cardOf('Grant access').top - cardOf('Projects').bottom).toBe(16);
    expect(cardOf('Connect a folder…').top - cardOf('Grant access').bottom).toBe(16);
    expect(cardOf('Grant access').left).toBe(cardOf('Home').left);
    expect(cardOf('Grant access').width).toBe(cardOf('Home').width);
    // A standard row: the choices' height, padding and type, on the card's fill with no band or rule of its own.
    expect(action.getBoundingClientRect().height).toBe(choice.getBoundingClientRect().height);
    expect(getComputedStyle(action).paddingInlineStart).toBe(getComputedStyle(choice).paddingInlineStart);
    expect(getComputedStyle(action).fontSize).toBe(getComputedStyle(choice).fontSize);
    const band = action.closest<HTMLElement>('[data-combobox-part=actions]')!;
    expect(getComputedStyle(band).position).toBe('static');
    expect(getComputedStyle(action.closest('[data-slot=command-group]')!).borderTopWidth).toBe('0px');
    expect(action.querySelector('[data-slot=combobox-row-leading] svg')).not.toBeNull();
  });

  it('pins a desktop band under a long list and keeps the lit row clear of it', async () => {
    await page.viewport(1440, 900);
    render(<ActionPicker isMobile={false} choices={items} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const list = await waitFor(() => document.querySelector<HTMLElement>('[cmdk-list]')!);
    const band = list.querySelector<HTMLElement>('[data-combobox-part=actions]')!;

    // The band sits at the list's foot before any scroll, as the footer below the list did.
    expect(Math.round(band.getBoundingClientRect().bottom)).toBe(Math.round(list.getBoundingClientRect().bottom));
    await userEvent.keyboard('{ArrowDown}'.repeat(14));
    const lit = list.querySelector<HTMLElement>('[cmdk-item][aria-selected=true]')!;
    expect(lit.textContent).toBe('Item 15');
    expect(lit.getBoundingClientRect().bottom).toBeLessThanOrEqual(band.getBoundingClientRect().top + 0.5);
  });
});

describe('ComboBoxResponsive pinned rows in a desktop popover', () => {
  const more = Array.from({ length: 40 }, (_, index) => `More ${String(index + 1).padStart(2, '0')}`);

  function SubViewPicker(): React.JSX.Element {
    return (
      <ResponsiveSurfaceProvider isMobile={false} container={undefined}>
        <ComboBoxResponsive
          title='Kernels'
          description='Pick a kernel'
          groupedItems={[{ name: 'All', items }]}
          subViews={[
            { id: 'more', label: 'More kernels', title: 'More kernels', groupedItems: [{ name: 'More', items: more }] },
          ]}
          getValue={(item) => item}
          renderLabel={(item) => item}
          searchPlaceHolder='Search'
          onSelect={vi.fn()}
        >
          <button type='button'>Open</button>
        </ComboBoxResponsive>
      </ResponsiveSurfaceProvider>
    );
  }

  it('pins the sub-view trigger at the foot of a scrolling level', async () => {
    await page.viewport(1440, 900);
    render(<SubViewPicker />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const list = await waitFor(() => document.querySelector<HTMLElement>('[cmdk-list]')!);
    const trigger = screen
      .getByRole('option', { name: 'More kernels' })
      .closest<HTMLElement>('[data-slot=combobox-pinned-rows]')!;
    expect(Math.round(trigger.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
      Math.round(list.getBoundingClientRect().bottom),
    );
    list.scrollTop = list.scrollHeight / 2;
    await waitFor(() => {
      expect(Math.round(trigger.getBoundingClientRect().bottom)).toBe(Math.round(list.getBoundingClientRect().bottom));
    });
  });

  it('pins Back under the search field while a sub-view scrolls, with the lit row clear of it', async () => {
    await page.viewport(1440, 900);
    render(<SubViewPicker />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await userEvent.click(screen.getByRole('option', { name: 'More kernels' }));
    const list = await waitFor(() => document.querySelector<HTMLElement>('[cmdk-list]')!);
    const back = screen
      .getByRole('option', { name: 'Back to Kernels' })
      .closest<HTMLElement>('[data-slot=combobox-pinned-rows]')!;
    const search = screen.getByPlaceholderText('Search');
    // Search, then Back: the same order on every level and in the composer's model picker.
    expect(back.getBoundingClientRect().top).toBeGreaterThanOrEqual(search.getBoundingClientRect().bottom);
    list.scrollTop = list.scrollHeight / 2;
    await waitFor(() => {
      expect(Math.round(back.getBoundingClientRect().top)).toBe(Math.round(list.getBoundingClientRect().top));
    });
    await userEvent.keyboard('{ArrowDown}'.repeat(30));
    await userEvent.keyboard('{ArrowUp}'.repeat(25));
    const lit = list.querySelector<HTMLElement>('[cmdk-item][aria-selected=true]')!;
    expect(lit.textContent).toBe('More 06');
    expect(lit.getBoundingClientRect().top).toBeGreaterThanOrEqual(back.getBoundingClientRect().bottom - 0.5);
  });
});

describe('ComboBoxResponsive sheet reach when a sub-view outgrows 50%', () => {
  const kernels = Array.from({ length: 24 }, (_, index) => ({ value: `kernel-${index}`, title: `Kernel ${index}` }));
  const groups: ComboBoxGroup[] = [
    {
      key: 'context',
      rows: [
        { value: 'camera', title: 'Camera' },
        {
          value: 'kernel',
          title: 'Kernel',
          trailing: {
            kind: 'value',
            text: 'Auto',
            view: { key: 'kernel', title: 'Kernel', groups: [{ key: 'all', rows: kernels }] },
          },
        },
      ],
    },
  ];

  beforeEach(async () => {
    await page.viewport(390, 844);
  });

  it('reaches full when a pushed sub-view overflows the 50% snap of a sheet that opened fitting it (OP48, OP69)', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <ComboBoxResponsive title='Add context' description='Add context' groups={groups} onSelect={vi.fn()}>
          <button type='button'>Open</button>
        </ComboBoxResponsive>
      </ResponsiveSurfaceProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = await screen.findByRole('dialog');
    await settle(dialog);
    expect(dialog).toHaveAttribute('data-reach', 'half');

    await userEvent.click(screen.getByRole('option', { name: /Kernel/u }));
    await screen.findByRole('option', { name: 'Kernel 23' });

    await expect.poll(() => dialog.dataset['reach']).toBe('full');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Expand' }));
    await settle(dialog);
    const last = screen.getByRole('option', { name: 'Kernel 23' });
    last.scrollIntoView({ block: 'end' });
    expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(globalThis.innerHeight);
  });

  it('reaches full when a picker pushed as a page inside a sheet that fit at 50% overflows it (OP19, OP69)', async () => {
    render(
      <ResponsiveSurfaceProvider isMobile container={undefined}>
        <Drawer defaultOpen>
          <DrawerContent data-testid='host'>
            <DrawerTitle>Host</DrawerTitle>
            <DrawerDescription className='sr-only'>Host sheet</DrawerDescription>
            <ComboBoxResponsive
              title='Kernel'
              description='Pick a kernel'
              groups={[{ key: 'all', rows: kernels }]}
              onSelect={vi.fn()}
            >
              <button type='button'>Pick kernel</button>
            </ComboBoxResponsive>
          </DrawerContent>
        </Drawer>
      </ResponsiveSurfaceProvider>,
    );
    const host = screen.getByTestId('host');
    await settle(host);
    expect(host).toHaveAttribute('data-reach', 'half');

    await userEvent.click(screen.getByRole('button', { name: 'Pick kernel' }));
    await screen.findByRole('option', { name: 'Kernel 23' });

    await expect.poll(() => host.dataset['reach']).toBe('full');
  });
});
