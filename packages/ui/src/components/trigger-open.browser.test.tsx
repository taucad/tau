import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { blend, formatRgb, parse, wcagContrast } from 'culori';
import type { Color } from 'culori';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { Button } from '#components/button.js';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '#components/context-menu.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select.js';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider } from '#components/sidebar.js';
import { Toggle } from '#components/toggle.js';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    emulateForcedColors(active: boolean): Promise<void>;
  }
}

/*
 * Rule 8 drawn with the shipped styles in Chromium, at 1440px under a fine pointer: a trigger whose surface is open
 * keeps the background its hover draws and adds the 1.5px inset ring, at 3:1 or more against its fill and the surface
 * beside it, in Light, Dark, Black and High contrast. Hover alone draws no ring. Each trigger is marked open with the
 * ARIA its primitive sets (the contract test pins the primitives); a closed twin is hovered for the comparison.
 */

const themes = {
  light: '',
  dark: 'dark',
  black: 'dark black',
  'high contrast': 'dark high-contrast',
} as const;

type Theme = keyof typeof themes;
const themeNames = Object.keys(themes) as Theme[];

const setTheme = (theme: Theme): void => {
  document.documentElement.className = themes[theme];
};

const colour = (value: string): Color => {
  const parsed = parse(value);
  if (parsed === undefined) {
    throw new Error(`Unparsed colour ${value}`);
  }
  return parsed;
};

/** The colour of the 1.5px inset ring in a computed `box-shadow`, or `undefined` when there is none. */
const ringOf = (element: Element): Color | undefined => {
  const shadows = getComputedStyle(element).boxShadow.split(/,(?![^(]*\))/);
  const ring = shadows.find((shadow) => /\b1\.5px inset\b/.test(shadow));
  if (ring === undefined) {
    return undefined;
  }
  const value = /^\s*((?:[a-z-]+\([^)]*\))|#\w+)/.exec(ring)?.[1];
  return value === undefined ? undefined : colour(value);
};

type Measured = Readonly<{ fill: string; image: string; ring: Color | undefined; surface: Color; fillOver: Color }>;

/** What an element draws: its background, over the surface it sits on, and its ring. */
const measure = (element: Element, surfaceElement: Element): Measured => {
  const style = getComputedStyle(element);
  const surface = colour(getComputedStyle(surfaceElement).backgroundColor);
  const fillOver = blend([surface, colour(style.backgroundColor)]);
  return { fill: style.backgroundColor, image: style.backgroundImage, ring: ringOf(element), surface, fillOver };
};

const contrast = (ring: Color, under: Color): number => wcagContrast(blend([under, ring]), under);

/** Waits for an element's transitions (a fill or the ring fading in) to finish, so a measure reads the end state. */
const settled = async (element: Element): Promise<void> => {
  await Promise.all(element.getAnimations().map(async (animation) => animation.finished));
};

/** The computed colour of a system colour keyword, such as `Highlight` under forced colours. */
const systemColour = (keyword: string): string => {
  const probe = document.createElement('span');
  probe.style.color = keyword;
  document.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
};

const open = { 'aria-haspopup': 'menu', 'aria-expanded': 'true' } as const;
const closed = { 'aria-haspopup': 'menu', 'aria-expanded': 'false' } as const;

type Owner = Readonly<{
  name: string;
  /** The page surface the control sits on. */
  surface: string;
  /** A solid control's ring takes its own foreground: it is measured against the fill alone. */
  isSolid?: boolean;
  render: (state: typeof open | typeof closed, label: string) => React.JSX.Element;
}>;

const sidebar = (children: React.ReactNode): React.JSX.Element => (
  <SidebarProvider>
    <SidebarMenu>
      <SidebarMenuItem>{children}</SidebarMenuItem>
    </SidebarMenu>
  </SidebarProvider>
);

const owners: readonly Owner[] = [
  {
    name: 'Button ghost',
    surface: 'bg-background',
    render: (state, label) => (
      <Button variant='ghost' {...state}>
        {label}
      </Button>
    ),
  },
  {
    name: 'Button outline',
    surface: 'bg-background',
    render: (state, label) => (
      <Button variant='outline' {...state}>
        {label}
      </Button>
    ),
  },
  {
    name: 'Button muted',
    surface: 'bg-background',
    render: (state, label) => (
      <Button variant='muted' {...state}>
        {label}
      </Button>
    ),
  },
  {
    name: 'Button nested',
    surface: 'bg-sidebar',
    render: (state, label) => (
      <Button variant='nested' size='icon-xs' aria-label={label} {...state}>
        ⋯
      </Button>
    ),
  },
  {
    name: 'Button default',
    surface: 'bg-background',
    isSolid: true,
    render: (state, label) => <Button {...state}>{label}</Button>,
  },
  {
    name: 'SidebarMenuButton',
    surface: 'bg-sidebar',
    render: (state, label) => sidebar(<SidebarMenuButton {...state}>{label}</SidebarMenuButton>),
  },
  {
    name: 'SidebarMenuButton, selected',
    surface: 'bg-sidebar',
    render: (state, label) =>
      sidebar(
        <SidebarMenuButton isActive {...state}>
          {label}
        </SidebarMenuButton>,
      ),
  },
  {
    name: 'Toggle',
    surface: 'bg-background',
    render: (state, label) => <Toggle {...state}>{label}</Toggle>,
  },
  {
    name: 'SelectTrigger',
    surface: 'bg-background',
    render: (state, label) => (
      <Select value='a'>
        <SelectTrigger aria-label={label} aria-expanded={state['aria-expanded']} aria-haspopup={undefined}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value='a'>Metric</SelectItem>
        </SelectContent>
      </Select>
    ),
  },
];

/** The control a test renders, by its accessible name: a button, or a select's combobox. */
const find = (name: string): HTMLElement =>
  screen.queryByRole('button', { name }) ?? screen.getByRole('combobox', { name });

beforeEach(async () => {
  await page.viewport(1440, 900);
  /* A fine pointer, so `hover:` (`@media (hover: hover)`) applies. Turning touch emulation back off leaves Chromium
     reporting `hover: none`, so this file never turns it on. */
  expect(matchMedia('(hover: hover) and (pointer: fine)').matches, 'a fine pointer').toBe(true);
});

afterEach(async () => {
  cleanup();
  document.documentElement.className = '';
  await commands.emulateForcedColors(false);
});

describe.each(themeNames)('an open trigger in %s', (theme) => {
  it.each(owners)('should keep the hover fill of $name and draw a 3:1 ring', async (owner) => {
    setTheme(theme);
    render(
      <div data-testid='surface' className={`flex gap-4 p-4 ${owner.surface}`}>
        {owner.render(open, 'Open')}
        {owner.render(closed, 'Closed')}
      </div>,
    );
    const surface = screen.getByTestId('surface');
    const opened = find('Open');
    const hovered = find('Closed');

    await userEvent.hover(hovered);
    await settled(hovered);
    const atHover = measure(hovered, surface);
    const atOpen = measure(opened, surface);

    expect(atOpen.fill, 'the open fill is the hover fill').toBe(atHover.fill);
    expect(atOpen.image, 'the open finish is the hover finish').toBe(atHover.image);
    expect(atHover.ring, 'hover alone draws no ring').toBeUndefined();
    expect(atOpen.ring, 'the open ring').toBeDefined();

    const againstFill = contrast(atOpen.ring!, atOpen.fillOver);
    expect(againstFill, `ring ${formatRgb(atOpen.ring!)} on fill ${formatRgb(atOpen.fillOver)}`).toBeGreaterThanOrEqual(
      3,
    );
    if (owner.isSolid !== true) {
      const againstSurface = contrast(atOpen.ring!, atOpen.surface);
      expect(againstSurface, `ring on surface ${formatRgb(atOpen.surface)}`).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('an open trigger at phone width', () => {
  it.each(themeNames)('should keep the chrome surface hover fill in %s', async (theme) => {
    await page.viewport(390, 844);
    setTheme(theme);
    render(
      <div className='flex gap-4 bg-background p-4'>
        <Button variant='outline' surface='chrome' {...open}>
          Open
        </Button>
        <Button variant='outline' surface='chrome' {...closed}>
          Closed
        </Button>
      </div>,
    );
    const hovered = screen.getByRole('button', { name: 'Closed' });

    await userEvent.hover(hovered);
    await settled(hovered);

    expect(getComputedStyle(screen.getByRole('button', { name: 'Open' })).backgroundColor).toBe(
      getComputedStyle(hovered).backgroundColor,
    );
  });
});

describe('an open trigger under forced colours', () => {
  it.each(owners)('should outline $name in Highlight', async (owner) => {
    await commands.emulateForcedColors(true);
    render(
      <div className={owner.surface}>
        {owner.render(open, 'Open')}
        {owner.render(closed, 'Closed')}
      </div>,
    );

    /* Chromium snaps the 1.5px outline to whole device pixels. A closed control may keep a transparent outline of
       its own (`outline-hidden`), never a Highlight one. */
    const highlight = systemColour('Highlight');
    const style = getComputedStyle(find('Open'));
    expect(style.outlineStyle).toBe('solid');
    expect(style.outlineColor).toBe(highlight);
    expect(Number.parseFloat(style.outlineWidth)).toBeGreaterThanOrEqual(1);
    const rest = getComputedStyle(find('Closed'));
    expect(
      rest.outlineStyle === 'none' || rest.outlineColor !== highlight,
      'a closed trigger has no open outline',
    ).toBe(true);
  });
});

describe('a right-clicked trigger (C14)', () => {
  it('should keep a row lit through its own data-state, as before', async () => {
    render(
      <div className='bg-background p-4'>
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div data-testid='row' className='h-7 data-[state=open]:bg-accent'>
              Row
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem>Rename</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <div data-testid='rest' className='h-7 bg-accent' />
      </div>,
    );
    const row = screen.getByTestId('row');

    await userEvent.click(row, { button: 'right' });

    expect(row).toHaveAttribute('data-context-menu-open');
    expect(getComputedStyle(row).backgroundColor).toBe(getComputedStyle(screen.getByTestId('rest')).backgroundColor);
  });

  it('should light a Button it wraps with the hover fill and the ring', async () => {
    render(
      <div className='flex gap-4 bg-background p-4'>
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <Button variant='ghost'>Tab</Button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem>Close</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <Button variant='ghost'>Hovered</Button>
      </div>,
    );
    const hovered = screen.getByRole('button', { name: 'Hovered' });
    await userEvent.hover(hovered);
    await settled(hovered);
    const hoverFill = getComputedStyle(hovered).backgroundColor;
    const tab = screen.getByRole('button', { name: 'Tab', hidden: true });

    await userEvent.click(tab, { button: 'right' });
    await settled(tab);

    expect(getComputedStyle(tab).backgroundColor).toBe(hoverFill);
    expect(ringOf(tab)).toBeDefined();
  });
});
