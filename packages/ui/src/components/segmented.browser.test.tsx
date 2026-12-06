import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { blend, parse, wcagContrast } from 'culori';
import type { Color } from 'culori';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { Box, MessageCircle } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger } from '#components/tabs.js';
import { ToggleGroup, ToggleGroupItem } from '#components/toggle-group.js';
import { tabBarClass, tabBarHeight, tabBarItemClass } from '#components/tab-bar.variants.js';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    emulateCoarsePointer(coarse: boolean): Promise<void>;
  }
}

/*
 * WP9's segmented groups and tab bar drawn with the shipped styles in Chromium. A phone is 390×844 with a coarse
 * pointer; a desktop is 1440×900 with a fine pointer, where a segmented group keeps today's look.
 */

const themes = {
  light: '',
  dark: 'dark',
  black: 'dark black',
  'high contrast': 'dark high-contrast',
} as const;

type Theme = keyof typeof themes;
const themeNames = Object.keys(themes) as Theme[];

const colour = (value: string): Color => {
  const parsed = parse(value);
  if (parsed === undefined) {
    throw new Error(`Unparsed colour ${value}`);
  }
  return parsed;
};

/**
 * The hit area a host's `::after` draws, as offsets from its own border box, measured the way the mobile probe does
 * (`elementsFromPoint` stepping out from the middle of each edge, up to 16px); `undefined` when it draws none. The page
 * takes room around it while it measures, so a step past an edge stays inside the viewport.
 */
const hitArea = (element: Element): { top: number; right: number; bottom: number; left: number } | undefined => {
  const after = getComputedStyle(element, '::after');
  if (after.content === 'none' || after.content === 'normal') {
    return undefined;
  }
  const { padding } = document.body.style;
  document.body.style.padding = '48px';
  const box = element.getBoundingClientRect();
  const midX = box.left + box.width / 2;
  const midY = box.top + box.height / 2;
  const outward = (from: (step: number) => readonly [number, number]): number => {
    let reach = 0;
    for (let step = 1; step <= 16; step += 1) {
      const [top] = document.elementsFromPoint(...from(step));
      if (top === undefined || (top !== element && !element.contains(top))) {
        break;
      }
      reach = step;
    }
    /* `0 -` keeps a zero reach a positive zero. */
    return 0 - reach;
  };
  const area = {
    top: outward((step) => [midX, box.top - step]),
    right: outward((step) => [box.right - 1 + step, midY]),
    bottom: outward((step) => [midX, box.bottom - 1 + step]),
    left: outward((step) => [box.left - step, midY]),
  };
  document.body.style.padding = padding;
  return area;
};

const phone = async (): Promise<void> => {
  await page.viewport(390, 844);
  await commands.emulateCoarsePointer(true);
};

beforeEach(async () => {
  await phone();
});

afterEach(async () => {
  cleanup();
  document.documentElement.className = '';
  await page.viewport(1440, 900);
  await commands.emulateCoarsePointer(false);
});

const ViewModes = ({ surface }: { readonly surface?: 'chrome' | 'card' }) => (
  <ToggleGroup type='single' defaultValue='solid' aria-label='View mode' surface={surface} controlSize='chrome'>
    <ToggleGroupItem value='solid'>Solid</ToggleGroupItem>
    <ToggleGroupItem value='wireframe'>Wireframe</ToggleGroupItem>
  </ToggleGroup>
);

describe('segmented group', () => {
  it('should draw a 36px capsule track whose joined segments grow on the block axis only in a touch-gap bar', () => {
    render(
      <div className='flex touch-gap-4'>
        <ViewModes surface='chrome' />
      </div>,
    );

    /* The track is 36px even inside a `chrome` container (OP1). */
    const track = screen.getByLabelText('View mode');
    expect(track.getBoundingClientRect().height).toBe(36);
    expect(getComputedStyle(track).getPropertyValue('corner-shape')).toMatch(/round|superellipse\(1\)/);

    for (const name of ['Solid', 'Wireframe']) {
      const segment = screen.getByRole('radio', { name });
      /* 2px inside the bordered track. */
      expect(segment.getBoundingClientRect().height).toBe(30);
      /* 30 + 7 + 7 = 44 across the bar; nothing along it, where the segments touch. */
      expect(hitArea(segment)).toEqual({ top: -7, right: 0, bottom: -7, left: 0 });
    }
  });

  it('should draw tabs as capsules in a 36px track', () => {
    render(
      <Tabs defaultValue='a'>
        <TabsList surface='content' aria-label='Sections'>
          <TabsTrigger value='a'>One</TabsTrigger>
          <TabsTrigger value='b'>Two</TabsTrigger>
        </TabsList>
      </Tabs>,
    );

    expect(screen.getByRole('tablist').getBoundingClientRect().height).toBe(36);
    const selected = screen.getByRole('tab', { name: 'One' });
    /* 2px inside the track's (transparent) border, its hit area 44px across the track. */
    expect(selected.getBoundingClientRect().height).toBe(30);
    expect(hitArea(selected)).toEqual({ top: -7, right: 0, bottom: -7, left: 0 });
    const indicator = selected.querySelector('[data-slot="tabs-active-indicator"]')!;
    expect(getComputedStyle(indicator).borderTopWidth).toBe('0px');
  });

  it('should give the segments of a vertical track no block reach, so stacked hit areas never overlap (Rule 1)', () => {
    render(
      <Tabs defaultValue='a' orientation='vertical'>
        <TabsList surface='content' aria-label='Sections'>
          <TabsTrigger value='a'>One</TabsTrigger>
          <TabsTrigger value='b'>Two</TabsTrigger>
        </TabsList>
      </Tabs>,
    );

    const one = screen.getByRole('tab', { name: 'One' });
    const two = screen.getByRole('tab', { name: 'Two' });
    for (const segment of [one, two]) {
      expect(hitArea(segment)).toMatchObject({ top: 0, bottom: 0 });
    }
    /* The first segment's hit area ends where the second one's begins, or before. */
    expect(one.getBoundingClientRect().bottom).toBeLessThanOrEqual(two.getBoundingClientRect().top);
  });

  it('should let a vertical root laid out as a row at phone width restore the block reach (ResponsiveTabs)', () => {
    render(
      <Tabs defaultValue='a' orientation='vertical'>
        <TabsList
          surface='content'
          aria-label='Sections'
          className='max-md:flex max-md:data-[orientation=vertical]:h-(--control-size) max-md:data-[orientation=vertical]:touch-reach-y-1.75'
        >
          <TabsTrigger value='a'>One</TabsTrigger>
          <TabsTrigger value='b'>Two</TabsTrigger>
        </TabsList>
      </Tabs>,
    );

    for (const name of ['One', 'Two']) {
      expect(hitArea(screen.getByRole('tab', { name }))).toEqual({ top: -7, right: 0, bottom: -7, left: 0 });
    }
  });

  it.each(themeNames)('should keep a focused selected segment ring at 3:1 against its fill in %s', async (theme) => {
    document.documentElement.className = themes[theme];
    render(
      <div className='bg-background p-4'>
        <ViewModes surface='chrome' />
      </div>,
    );

    await userEvent.tab();
    const selected = screen.getByRole('radio', { name: 'Solid' });
    expect(selected).toHaveFocus();
    const style = getComputedStyle(selected);
    const surface = colour(getComputedStyle(selected.parentElement!.parentElement!).backgroundColor);
    const fill = blend([
      surface,
      colour(getComputedStyle(selected.parentElement!).backgroundColor),
      colour(style.backgroundColor),
    ]);
    expect(style.outlineStyle).toBe('solid');
    expect(wcagContrast(blend([fill, colour(style.outlineColor)]), fill)).toBeGreaterThanOrEqual(3);
  });

  it('should keep the shipped classes on a desktop', async () => {
    await page.viewport(1440, 900);
    await commands.emulateCoarsePointer(false);
    render(<ViewModes />);

    const segment = screen.getByRole('radio', { name: 'Solid' });
    expect(hitArea(segment)).toBeUndefined();
    /* `h-9`, the toggle's default size, not the phone's 32px segment. */
    expect(segment.getBoundingClientRect().height).toBe(36);
    expect(getComputedStyle(segment).getPropertyValue('corner-shape')).not.toMatch(/round|superellipse\(1\)/);
  });
});

const Bar = () => (
  <div className={tabBarHeight}>
    <nav aria-label='Workbench' className={tabBarClass}>
      <button type='button' aria-current='page' className={tabBarItemClass}>
        <MessageCircle aria-hidden />
        <span>Chat</span>
      </button>
      <button type='button' className={tabBarItemClass}>
        <Box aria-hidden />
        <span>Model</span>
      </button>
    </nav>
  </div>
);

describe('tab bar', () => {
  it('should draw each item 36px with a 44px hit box in a 48px bar (OP14)', () => {
    render(<Bar />);

    const bar = screen.getByRole('navigation', { name: 'Workbench' });
    expect(bar.getBoundingClientRect().height).toBe(48);
    for (const name of ['Chat', 'Model']) {
      const item = screen.getByRole('button', { name });
      const box = item.getBoundingClientRect();
      expect(box.height).toBe(36);
      expect(hitArea(item)).toMatchObject({ top: -4, bottom: -4 });
      /* The hit box stays inside the bar. */
      expect(box.top - 4).toBeGreaterThanOrEqual(bar.getBoundingClientRect().top);
      expect(Number.parseFloat(getComputedStyle(item).fontSize)).toBeGreaterThanOrEqual(12);
    }
  });

  it('should fit the icon and label of a tab trigger item inside its 36px capsule', () => {
    render(
      <div className={tabBarHeight}>
        <Tabs defaultValue='model'>
          <TabsList aria-label='Preview' className={tabBarClass}>
            <TabsTrigger value='model' enableAnimation={false} className={tabBarItemClass}>
              <Box aria-hidden />
              <span>Model</span>
            </TabsTrigger>
            <TabsTrigger value='chat' enableAnimation={false} className={tabBarItemClass}>
              <MessageCircle aria-hidden />
              <span>Chat</span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>,
    );

    for (const name of ['Model', 'Chat']) {
      const item = screen.getByRole('tab', { name });
      const style = getComputedStyle(item);
      expect(item.getBoundingClientRect().height).toBe(36);
      /* `py-0` overrides the trigger's `py-1`. */
      expect(style.paddingTop).toBe('0px');
      expect(style.paddingBottom).toBe('0px');
      const label = screen.getByText(name);
      /* The label's line is not clipped by the capsule. */
      expect(label.scrollHeight).toBeLessThanOrEqual(label.clientHeight);
    }
  });

  it.each(themeNames)('should fill the current item, bordered only where a fill needs an edge, in %s', (theme) => {
    document.documentElement.className = themes[theme];
    render(<Bar />);

    const current = getComputedStyle(screen.getByRole('button', { name: 'Chat' }));
    const rest = getComputedStyle(screen.getByRole('button', { name: 'Model' }));
    expect(current.backgroundColor).not.toBe(rest.backgroundColor);
    expect(current.borderTopWidth).toBe(theme === 'black' || theme === 'high contrast' ? '1px' : '0px');
  });

  it.each(themeNames)('should keep a focused current item ring at 3:1 against its fill in %s', async (theme) => {
    document.documentElement.className = themes[theme];
    render(<Bar />);

    await userEvent.tab();
    const current = screen.getByRole('button', { name: 'Chat' });
    expect(current).toHaveFocus();
    const style = getComputedStyle(current);
    const fill = blend([
      colour(getComputedStyle(screen.getByRole('navigation')).backgroundColor),
      colour(style.backgroundColor),
    ]);
    expect(wcagContrast(blend([fill, colour(style.outlineColor)]), fill)).toBeGreaterThanOrEqual(3);
  });
});
