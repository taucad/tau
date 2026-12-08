import '#components/select.browser.css';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { FileIcon } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/dropdown-menu.js';
import { DrawerGroup, DrawerList, drawerRowAttributes, drawerRowClass } from '#components/drawer.js';
import { ResponsiveSurfaceProvider } from '#hooks/use-mobile.js';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    pressPointerOn(selector: string): Promise<void>;
    releasePointer(): Promise<void>;
  }
}

afterEach(() => {
  cleanup();
});

beforeEach(async () => {
  await page.viewport(390, 844);
});

/** Whether a row draws its hairline along its top edge. */
const hasDivider = (row: Element): boolean => {
  const before = getComputedStyle(row, '::before');
  return before.content !== 'none' && before.borderTopStyle === 'solid';
};

/** A colour's sRGB channels, as a canvas paints it. */
const channels = (color: string): number[] => {
  const context = document.createElement('canvas').getContext('2d')!;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
};

/** A colour as the browser computes it. */
const resolve = (color: string): string => {
  const probe = document.createElement('div');
  probe.style.backgroundColor = color;
  document.body.append(probe);
  const computed = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return computed;
};

/** The band a lit row paints behind its content, or undefined when it paints none. */
const band = (row: Element): { left: number; right: number; color: string } | undefined => {
  const after = getComputedStyle(row, '::after');
  if (after.content === 'none' || after.backgroundColor === resolve('transparent')) {
    return undefined;
  }
  const box = row.getBoundingClientRect();
  return {
    left: box.left + Number.parseFloat(after.left),
    right: box.right - Number.parseFloat(after.right),
    color: after.backgroundColor,
  };
};

/** Holds the pointer down on a row until the test ends, so it matches `:active`. */
const press = async (row: HTMLElement): Promise<void> => {
  row.dataset['testPress'] = '';
  await commands.pressPointerOn('[data-test-press]');
  onTestFinished(async () => {
    await commands.releasePointer();
  });
};

/** Keeps the drawer open on a row's select, so a test can press one row after another. */
const keepOpen = (event: Event): void => {
  event.preventDefault();
};

function ProjectMenu(): React.JSX.Element {
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <DropdownMenu isResponsive>
        <DropdownMenuTrigger asChild>
          <button type='button' aria-label='More actions'>
            ⋯
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent drawerTitle='A box cutter'>
          <DropdownMenuItem onSelect={keepOpen}>
            <FileIcon />
            New chat
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={keepOpen}>
            <FileIcon />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={keepOpen}>
            <FileIcon />
            Duplicate
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={keepOpen}>
            <FileIcon />
            Share project
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={keepOpen}>
            <FileIcon />
            Open History
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </ResponsiveSurfaceProvider>
  );
}

/** Opens the menu's drawer and waits for its open motion to settle, so a press lands where its row rests. */
const openMenu = async (): Promise<HTMLElement> => {
  await userEvent.click(screen.getByRole('button', { name: 'More actions' }));
  const drawer = await screen.findByRole('dialog', { name: 'A box cutter' });
  let last = Number.NaN;
  await expect
    .poll(
      () => {
        const { top } = drawer.getBoundingClientRect();
        const isSettled = Math.abs(top - last) < 0.5;
        last = top;
        return isSettled;
      },
      { interval: 120, timeout: 3000 },
    )
    .toBe(true);
  return drawer;
};

describe('a menu drawer’s rows', () => {
  it('should paint no row when it opens, though its first row takes focus', async () => {
    render(<ProjectMenu />);
    const drawer = await openMenu();
    const first = within(drawer).getByRole('button', { name: 'New chat' });

    await expect.poll(() => document.activeElement).toBe(first);
    expect(first.matches(':focus-visible')).toBe(false);
    expect(band(first)).toBeUndefined();
    expect(getComputedStyle(first).backgroundColor).toBe(resolve('transparent'));
    /* Its icon keeps the muted colour of the rows around it. */
    const rename = within(drawer).getByRole('button', { name: 'Rename' });
    expect(getComputedStyle(first.querySelector('svg')!).color).toBe(
      getComputedStyle(rename.querySelector('svg')!).color,
    );
  });

  it('should paint a pressed row edge to edge across its card in the press grey, square, the card clipping it', async () => {
    render(<ProjectMenu />);
    const drawer = await openMenu();
    const duplicate = within(drawer).getByRole('button', { name: 'Duplicate' });
    const card = duplicate.closest('[data-slot=dropdown-menu-drawer-card]')!;

    await press(duplicate);

    expect(duplicate.matches(':active')).toBe(true);
    const box = card.getBoundingClientRect();
    expect(band(duplicate)).toEqual({ left: box.left, right: box.right, color: resolve('var(--drawer-row-press)') });
    expect(getComputedStyle(duplicate, '::after').borderTopLeftRadius).toBe('0px');
    expect(getComputedStyle(card).overflow).toBe('hidden');
    expect(Number.parseFloat(getComputedStyle(card).borderTopLeftRadius)).toBeGreaterThan(0);
  });

  it('should press in a grey one step off the card', () => {
    const card = resolve('var(--drawer-card)');
    const pressed = resolve('var(--drawer-row-press)');

    expect(pressed).not.toBe(card);
    /* Light theme: the card is white and the press a neutral grey below it. */
    const [red, green, blue] = channels(pressed);
    expect([green, blue]).toEqual([red, red]);
    expect(red).toBeLessThan(230);
    expect(red).toBeGreaterThan(190);
  });

  it('should hide the hairlines above and below a pressed row, and keep the others', async () => {
    render(<ProjectMenu />);
    const drawer = await openMenu();
    const row = (name: string): HTMLElement => within(drawer).getByRole('button', { name });
    expect(hasDivider(row('Duplicate'))).toBe(true);
    expect(hasDivider(row('Share project'))).toBe(true);

    await press(row('Duplicate'));

    expect(hasDivider(row('Duplicate'))).toBe(false);
    expect(hasDivider(row('Share project'))).toBe(false);
    expect(hasDivider(row('Open History'))).toBe(true);
  });

  it('should light a row that takes keyboard focus, as a press does', async () => {
    render(<ProjectMenu />);
    const drawer = await openMenu();
    const first = within(drawer).getByRole('button', { name: 'New chat' });
    await expect.poll(() => document.activeElement).toBe(first);

    await userEvent.keyboard('{Tab}');

    const focused = document.activeElement as HTMLElement;
    expect(focused.matches(':focus-visible')).toBe(true);
    expect(band(focused)).toBeDefined();
  });
});

describe('a drawer card’s rows', () => {
  const Row = ({ label, ...properties }: { readonly label: string } & React.ComponentProps<'button'>) => (
    <button
      type='button'
      {...drawerRowAttributes}
      className={`relative flex items-center ${drawerRowClass}`}
      {...properties}
    >
      <FileIcon />
      {label}
    </button>
  );

  it('should paint a highlighted list row across the full width and drop the hairlines next to it', () => {
    render(
      <DrawerList>
        <div className='mx-4 overflow-hidden rounded-xl'>
          <Row label='First' />
          <Row label='Second' data-highlighted='' />
          <Row label='Third' />
          <Row label='Fourth' />
        </div>
      </DrawerList>,
    );
    const second = screen.getByRole('button', { name: 'Second' });
    const box = second.getBoundingClientRect();

    expect(band(second)).toMatchObject({ left: box.left, right: box.right });
    expect(hasDivider(second)).toBe(false);
    expect(hasDivider(screen.getByRole('button', { name: 'Third' }))).toBe(false);
    expect(hasDivider(screen.getByRole('button', { name: 'Fourth' }))).toBe(true);
  });

  it('should paint a pressed DrawerGroup row across the card and drop the hairlines next to it', async () => {
    render(
      <DrawerGroup>
        <Row label='First' />
        <Row label='Second' />
        <Row label='Third' />
        <Row label='Fourth' />
      </DrawerGroup>,
    );
    const second = screen.getByRole('button', { name: 'Second' });
    const card = second.parentElement!.getBoundingClientRect();
    expect(hasDivider(second)).toBe(true);

    await press(second);

    expect(band(second)).toEqual({
      left: card.left,
      right: card.right,
      color: resolve('var(--drawer-row-press)'),
    });
    expect(hasDivider(second)).toBe(false);
    expect(hasDivider(screen.getByRole('button', { name: 'Third' }))).toBe(false);
    expect(hasDivider(screen.getByRole('button', { name: 'Fourth' }))).toBe(true);
  });

  it('should paint no band on a DrawerGroup row at rest', () => {
    render(
      <DrawerGroup>
        <Row label='First' />
        <Row label='Second' />
      </DrawerGroup>,
    );

    expect(band(screen.getByRole('button', { name: 'First' }))).toBeUndefined();
    expect(hasDivider(screen.getByRole('button', { name: 'Second' }))).toBe(true);
  });
});
