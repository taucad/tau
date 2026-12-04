import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { FileIcon } from 'lucide-react';
import { Badge } from '#components/badge.js';
import { Button } from '#components/button.js';
import { ControlSurface } from '#components/control-surface.js';
import { ButtonGroup } from '#components/button-group.js';
import { DensityProvider } from '#components/density-context.js';
import { Drawer, DrawerContent, DrawerGroup, DrawerTitle } from '#components/drawer.js';
import { HeaderBar } from '#components/header-bar.js';
import { SearchInput } from '#components/search-input.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select.js';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    emulateCoarsePointer(coarse: boolean): Promise<void>;
    emulateForcedColors(active: boolean): Promise<void>;
  }
}

/*
 * The Mobile UI Policy's shared primitives, drawn with the shipped styles in Chromium: the touch target, the phone
 * control sizes, the open-trigger ring, the drawer group and placements, the badge and the search field. A phone is
 * 390px wide with a coarse pointer; a desktop is 1440px with a fine pointer, where nothing may change.
 */

const phone = async (): Promise<void> => {
  await page.viewport(390, 844);
  await commands.emulateCoarsePointer(true);
};

const desktop = async (): Promise<void> => {
  await page.viewport(1440, 900);
  await commands.emulateCoarsePointer(false);
};

/** The hit area a host's `::after` draws, as offsets from its own box; `undefined` when it draws none. */
const hitArea = (element: Element): { top: number; right: number; bottom: number; left: number } | undefined => {
  const after = getComputedStyle(element, '::after');
  if (after.content === 'none' || after.content === 'normal') {
    return undefined;
  }
  /* `+ 0` folds the -0 that a zero reach computes to. */
  return {
    top: Number.parseFloat(after.top) + 0,
    right: Number.parseFloat(after.right) + 0,
    bottom: Number.parseFloat(after.bottom) + 0,
    left: Number.parseFloat(after.left) + 0,
  };
};

const size = (element: Element): { width: number; height: number } => {
  const { width, height } = element.getBoundingClientRect();
  return { width, height };
};

const Icon = ({ label, className }: { readonly label: string; readonly className?: string }) => (
  <Button variant='ghost' size='icon-sm' aria-label={label} className={className}>
    <FileIcon aria-hidden />
  </Button>
);

beforeEach(async () => {
  await phone();
});

afterEach(async () => {
  cleanup();
  await commands.emulateForcedColors(false);
  await desktop();
});

describe('touch target', () => {
  it('should grow a 28px control along a touch-gap bar by half the gap, and across it only by its declared reach', () => {
    render(
      <div className='flex touch-gap-2 touch-reach-y-2'>
        <Icon label='First' />
        <Icon label='Second' />
      </div>,
    );

    const first = screen.getByRole('button', { name: 'First' });
    expect(size(first)).toEqual({ width: 28, height: 28 });
    /* 4px along the bar (half the 8px gap) and 8px across it: (44 - 28) / 2. */
    expect(hitArea(first)).toEqual({ top: -8, right: -4, bottom: -8, left: -4 });
  });

  it('should cap the reach at the 44px target', () => {
    render(
      <div className='flex touch-gap-8 touch-reach-y-6'>
        <Icon label='Wide' />
      </div>,
    );

    /* A 16px reach on each side would make a 60px target; the cap stops it at 44. */
    expect(hitArea(screen.getByRole('button', { name: 'Wide' }))).toEqual({ top: -8, right: -8, bottom: -8, left: -8 });
  });

  it('should not grow a control that declares no reach', () => {
    render(<Icon label='Alone' />);

    expect(hitArea(screen.getByRole('button', { name: 'Alone' }))).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it('should not reach into a joined group or through a plain wrapper inside a bar', () => {
    render(
      <div className='flex touch-gap-2'>
        <ButtonGroup>
          <Icon label='Joined' />
          <Icon label='Also joined' />
        </ButtonGroup>
        <div>
          <Icon label='Wrapped' />
        </div>
      </div>,
    );

    for (const name of ['Joined', 'Also joined', 'Wrapped']) {
      expect(hitArea(screen.getByRole('button', { name })), name).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    }
  });

  it('should keep a call site position', () => {
    render(
      <div className='relative h-20 w-20 touch-gap-2'>
        <Icon label='Pinned' className='absolute top-0 right-0' />
        <Icon label='Stuck' className='sticky top-0' />
      </div>,
    );

    expect(getComputedStyle(screen.getByRole('button', { name: 'Pinned' })).position).toBe('absolute');
    expect(getComputedStyle(screen.getByRole('button', { name: 'Stuck' })).position).toBe('sticky');
  });

  it('should draw no hit area under a fine pointer', async () => {
    await desktop();
    render(
      <div className='flex touch-gap-2 touch-reach-y-2'>
        <Icon label='Fine' />
      </div>,
    );

    const fine = screen.getByRole('button', { name: 'Fine' });
    expect(hitArea(fine)).toBeUndefined();
    expect(getComputedStyle(fine).position).toBe('static');
  });

  it.each([
    [390, true, 'a phone'],
    [1024, true, 'a tablet'],
    [390, false, 'a narrow window with a mouse'],
    [1440, false, 'a desktop'],
  ] as const)('should keep a 44px control at 44px at %ipx (coarse %s, %s)', async (width, coarse, _device) => {
    await page.viewport(width, 900);
    await commands.emulateCoarsePointer(coarse);
    render(
      <div className='flex touch-gap-2'>
        <Button variant='outline' size='icon-lg' className='size-11' aria-label='Big'>
          <FileIcon aria-hidden />
        </Button>
      </div>,
    );

    const big = screen.getByRole('button', { name: 'Big' });
    expect(size(big)).toEqual({ width: 44, height: 44 });
    /* The hit area is laid out from the padding box, inside the 1px border: it may meet the border box, never pass it. */
    const area = hitArea(big) ?? { top: 0, right: 0, bottom: 0, left: 0 };
    expect(big.clientWidth - area.left - area.right).toBeLessThanOrEqual(44);
    expect(big.clientHeight - area.top - area.bottom).toBeLessThanOrEqual(44);
  });
});

describe('control sizes', () => {
  it.each([
    ['chrome', 44],
    ['control', 36],
  ] as const)('should draw a %s control %ipx high at phone width', (controlSize, height) => {
    render(
      <>
        <Button variant='outline' size='sm' surface='chrome' controlSize={controlSize}>
          Label
        </Button>
        <Button variant='outline' size='icon' surface='chrome' controlSize={controlSize} aria-label='Icon'>
          <FileIcon aria-hidden />
        </Button>
      </>,
    );

    expect(size(screen.getByRole('button', { name: 'Label' })).height).toBe(height);
    expect(size(screen.getByRole('button', { name: 'Icon' }))).toEqual({ width: height, height });
  });

  it('should keep the shipped height, radius and look on any surface at desktop width', async () => {
    await desktop();
    render(
      <>
        <Button variant='outline' size='sm'>
          Plain
        </Button>
        <Button variant='outline' size='sm' surface='chrome' controlSize='chrome'>
          Chrome
        </Button>
        <Button variant='outline' size='sm' surface='card'>
          Card
        </Button>
      </>,
    );

    const plain = getComputedStyle(screen.getByRole('button', { name: 'Plain' }));
    for (const name of ['Chrome', 'Card']) {
      const styled = getComputedStyle(screen.getByRole('button', { name }));
      expect(
        [styled.height, styled.borderRadius, styled.backgroundColor, styled.borderTopColor, styled.boxShadow],
        name,
      ).toEqual([plain.height, plain.borderRadius, plain.backgroundColor, plain.borderTopColor, plain.boxShadow]);
    }
  });

  it('should draw a header control at the chrome size on a phone and at its own size on a desktop', async () => {
    const header = (
      <HeaderBar
        end={
          <Button variant='outline' size='icon' aria-label='Close'>
            <FileIcon aria-hidden />
          </Button>
        }
      >
        Title
      </HeaderBar>
    );
    const { unmount } = render(header);

    expect(size(screen.getByRole('button', { name: 'Close' }))).toEqual({ width: 44, height: 44 });
    expect(getComputedStyle(screen.getByRole('button', { name: 'Close' })).borderRadius).not.toBe('6px');
    unmount();

    await desktop();
    render(header);

    expect(size(screen.getByRole('button', { name: 'Close' }))).toEqual({ width: 32, height: 32 });
  });

  it('should keep a header title on the centre line', async () => {
    await page.viewport(390, 844);
    render(
      <div style={{ width: 390 }}>
        <HeaderBar
          start={
            <Button variant='outline' size='icon' aria-label='Back'>
              <FileIcon aria-hidden />
            </Button>
          }
          end={
            <ControlSurface surface='chrome' controlSize='chrome'>
              <Button variant='outline' size='icon' aria-label='Search'>
                <FileIcon aria-hidden />
              </Button>
              <Button variant='outline' size='icon' aria-label='Close'>
                <FileIcon aria-hidden />
              </Button>
            </ControlSurface>
          }
        >
          <span>Models</span>
        </HeaderBar>
      </div>,
    );

    const title = screen.getByText('Models').getBoundingClientRect();
    expect(Math.abs(title.left + title.width / 2 - 195)).toBeLessThanOrEqual(0.5);
  });
});

describe('open trigger', () => {
  const ringClasses =
    'trigger-open:bg-accent trigger-open:inset-ring-[1.5px] trigger-open:inset-ring-(--trigger-open-ring)';

  it('should fill an open trigger and draw its inset ring, and leave a closed one alone', () => {
    render(
      <>
        <Button variant='ghost' aria-haspopup='menu' aria-expanded='true' className={ringClasses}>
          Open
        </Button>
        <Button variant='ghost' aria-haspopup='menu' aria-expanded='false' className={ringClasses}>
          Closed
        </Button>
        <input aria-label='Field' role='combobox' aria-expanded='true' className={ringClasses} />
      </>,
    );

    expect(getComputedStyle(screen.getByRole('button', { name: 'Open' })).boxShadow).toContain('inset');
    expect(getComputedStyle(screen.getByRole('button', { name: 'Closed' })).boxShadow).not.toContain('inset');
    expect(getComputedStyle(screen.getByRole('combobox', { name: 'Field' })).boxShadow).not.toContain('inset');
  });

  it('should outline an open trigger in Highlight under forced colours', async () => {
    await commands.emulateForcedColors(true);
    render(
      <Button variant='ghost' aria-haspopup='menu' aria-expanded='true' className={ringClasses}>
        Open
      </Button>,
    );

    /* Chromium snaps the 1.5px outline to whole device pixels. */
    const style = getComputedStyle(screen.getByRole('button', { name: 'Open' }));
    expect(style.outlineStyle).toBe('solid');
    expect(Number.parseFloat(style.outlineWidth)).toBeGreaterThanOrEqual(1);
  });
});

describe('drawer group', () => {
  const divider = (row: Element): { left: string; right: string } | undefined => {
    const before = getComputedStyle(row, '::before');
    if (before.content === 'none' || before.borderTopStyle !== 'solid') {
      return undefined;
    }
    return { left: before.left, right: before.right };
  };

  it('should divide its rows from where their text starts to the trailing inset', () => {
    render(
      <DrawerGroup>
        <button type='button' data-drawer-row className='flex px-4'>
          First
        </button>
        <button type='button' data-drawer-row className='flex px-4'>
          Plain
        </button>
        <button type='button' data-drawer-row className='flex gap-3 px-4'>
          <FileIcon className='size-5' aria-hidden />
          With icon
        </button>
      </DrawerGroup>,
    );

    expect(divider(screen.getByRole('button', { name: 'First' }))).toBeUndefined();
    expect(divider(screen.getByRole('button', { name: 'Plain' }))).toEqual({ left: '16px', right: '16px' });
    /* 16px inset, a 20px icon and a 12px gap. */
    expect(divider(screen.getByRole('button', { name: 'With icon' }))).toEqual({ left: '48px', right: '16px' });
  });
});

describe('drawer placement', () => {
  const open = (placement: 'edge' | 'docked' | 'floating') =>
    render(
      <Drawer open>
        <DrawerContent placement={placement}>
          <DrawerTitle>Sheet</DrawerTitle>
        </DrawerContent>
      </Drawer>,
    );

  const geometry = (): { left: number; right: number; bottom: number; top: string; bottomRadius: string } => {
    const content = document.querySelector('[data-slot=drawer-content]')!;
    const style = getComputedStyle(content);
    const box = content.getBoundingClientRect();
    return {
      left: box.left,
      right: globalThis.innerWidth - box.right,
      bottom: Number.parseFloat(style.bottom),
      top: style.borderTopLeftRadius,
      bottomRadius: style.borderBottomLeftRadius,
    };
  };

  it('should keep the shipped geometry at the edge', () => {
    open('edge');

    expect(geometry()).toMatchObject({ left: 0, right: 0, bottom: 0, top: '44px', bottomRadius: '0px' });
  });

  it('should dock full width with the concentric 39px top corners', () => {
    open('docked');

    expect(geometry()).toMatchObject({ left: 0, right: 0, bottom: 0, top: '39px', bottomRadius: '0px' });
  });

  it('should float 8px inside the sides and the bottom with every corner rounded', () => {
    open('floating');

    expect(geometry()).toMatchObject({ left: 8, right: 8, bottom: 8, top: '39px', bottomRadius: '44px' });
    expect(document.querySelector('[data-slot=drawer-content]')).toHaveAttribute('data-placement', 'floating');
  });
});

describe('label badge', () => {
  it('should draw 11/16 text at weight 500 in an 18px capsule on a desktop and in a pane', async () => {
    await desktop();
    render(
      <>
        <Badge variant='muted'>Desktop</Badge>
        <DensityProvider density='sheet'>
          <Badge variant='muted'>Desktop sheet</Badge>
        </DensityProvider>
      </>,
    );

    for (const name of ['Desktop', 'Desktop sheet']) {
      const style = getComputedStyle(screen.getByText(name));
      expect([style.fontSize, style.lineHeight, style.fontWeight, style.height], name).toEqual([
        '11px',
        '16px',
        '500',
        '18px',
      ]);
    }
  });

  it('should draw a 22px capsule in a sheet at phone width and 18px in a pane', () => {
    render(
      <>
        <DensityProvider density='sheet'>
          <Badge variant='muted'>Sheet</Badge>
        </DensityProvider>
        <DensityProvider density='pane'>
          <Badge variant='muted'>Pane</Badge>
        </DensityProvider>
      </>,
    );

    expect(getComputedStyle(screen.getByText('Sheet')).height).toBe('22px');
    expect(getComputedStyle(screen.getByText('Pane')).height).toBe('18px');
  });
});

describe('search field', () => {
  it('should draw a sheet search 44px high with 17px text on a phone', () => {
    render(
      <DensityProvider density='sheet'>
        <SearchInput readOnly aria-label='Search' onClear={() => undefined} />
      </DensityProvider>,
    );

    const style = getComputedStyle(screen.getByRole('searchbox', { name: 'Search' }));
    expect([style.height, style.fontSize]).toEqual(['44px', '17px']);
  });

  it('should draw a pane search 36px high with 16px text on a phone', () => {
    render(
      <DensityProvider density='pane'>
        <SearchInput readOnly aria-label='Search' onClear={() => undefined} />
      </DensityProvider>,
    );

    const style = getComputedStyle(screen.getByRole('searchbox', { name: 'Search' }));
    expect([style.height, style.fontSize]).toEqual(['36px', '16px']);
  });

  it('should keep the shipped field on a desktop in either density', async () => {
    await desktop();
    render(
      <>
        <SearchInput readOnly aria-label='Shipped' onClear={() => undefined} />
        <DensityProvider density='sheet'>
          <SearchInput readOnly aria-label='Sheet' onClear={() => undefined} />
        </DensityProvider>
      </>,
    );

    const shipped = getComputedStyle(screen.getByRole('searchbox', { name: 'Shipped' }));
    const sheet = getComputedStyle(screen.getByRole('searchbox', { name: 'Sheet' }));
    expect([sheet.height, sheet.fontSize, sheet.paddingLeft]).toEqual([
      shipped.height,
      shipped.fontSize,
      shipped.paddingLeft,
    ]);
  });
});

describe('select badge', () => {
  it('should mark an option with its badge in the list and show the value alone in the trigger', async () => {
    await desktop();
    render(
      <Select defaultValue='medium'>
        <SelectTrigger aria-label='Effort'>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value='low'>Low</SelectItem>
          <SelectItem value='medium' badge='Recommended'>
            Medium
          </SelectItem>
        </SelectContent>
      </Select>,
    );

    const trigger = screen.getByRole('combobox', { name: 'Effort' });
    await userEvent.click(trigger);
    const option = await screen.findByRole('option', { name: /Medium/ });
    await vi.waitFor(() => {
      expect(trigger.textContent).toBe('Medium');
    });
    const badge = option.querySelector('[data-slot=badge]')!;
    expect(badge).toHaveTextContent('Recommended');
    /* Right after the option's name, on its line. */
    const name = option.querySelector('[data-slot=select-item-label] > span')!.getBoundingClientRect();
    expect(badge.getBoundingClientRect().left).toBeGreaterThan(name.right);
    expect(Math.abs(badge.getBoundingClientRect().top + 9 - (name.top + name.height / 2))).toBeLessThanOrEqual(1);
  });

  it('should show a qualifying badge after the value when the trigger asks for one', () => {
    render(
      <Select defaultValue='pro'>
        <SelectTrigger aria-label='Plan'>
          <SelectValue badge='Most popular' />
        </SelectTrigger>
      </Select>,
    );

    expect(screen.getByRole('combobox', { name: 'Plan' }).querySelector('[data-slot=badge]')).toHaveTextContent(
      'Most popular',
    );
  });
});
