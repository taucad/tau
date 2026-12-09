import '#components/select.browser.css';
import { useState } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { ComboBoxResponsive } from '#components/combobox-responsive.js';
import type { ComboBoxGroup } from '#components/combobox-responsive.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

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

  it('draws the open search’s Cancel as a capsule (Rule 3)', async () => {
    render(<LongPicker onSelect={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const dialog = await screen.findByRole('dialog');
    await settle(dialog);
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));

    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    const { height } = cancel.getBoundingClientRect();
    expect(height).toBe(44);
    expect(Number.parseFloat(getComputedStyle(cancel).borderTopLeftRadius)).toBeGreaterThanOrEqual(height / 2);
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
