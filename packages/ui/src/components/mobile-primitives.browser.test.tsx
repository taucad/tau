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
import { Input, InputHost } from '#components/input.js';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupTextarea,
} from '#components/input-group.js';
import { SearchInput } from '#components/search-input.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select.js';
import { Textarea } from '#components/textarea.js';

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

/** Whether a tap at a point lands on the control or inside it, as the mobile probe reads it. */
const reaches = (control: Element, x: number, y: number): boolean => {
  const [top] = document.elementsFromPoint(x, y);
  return top !== undefined && (top === control || control.contains(top));
};

/** How far past an edge a tap still reaches the control, one pixel at a time, up to 16px (the probe's limit). */
const outward = (control: Element, from: (step: number) => readonly [number, number]): number => {
  let reach = 0;
  for (let step = 1; step <= 16 && reaches(control, ...from(step)); step += 1) {
    reach = step;
  }
  return reach;
};

/**
 * The hit area a host's `::after` draws, as offsets from its own border box, measured the way the mobile probe does:
 * `elementsFromPoint` stepping out from the middle of each edge. `undefined` when it draws none.
 */
const hitArea = (element: Element): { top: number; right: number; bottom: number; left: number } | undefined => {
  const after = getComputedStyle(element, '::after');
  if (after.content === 'none' || after.content === 'normal') {
    return undefined;
  }
  const box = element.getBoundingClientRect();
  const midX = box.left + box.width / 2;
  const midY = box.top + box.height / 2;
  /* `0 -` keeps a zero reach a positive zero. */
  return {
    top: 0 - outward(element, (step) => [midX, box.top - step]),
    right: 0 - outward(element, (step) => [box.right - 1 + step, midY]),
    bottom: 0 - outward(element, (step) => [midX, box.bottom - 1 + step]),
    left: 0 - outward(element, (step) => [box.left - step, midY]),
  };
};

const size = (element: Element): { width: number; height: number } => {
  const { width, height } = element.getBoundingClientRect();
  return { width, height };
};

const Icon = ({ label, className }: { readonly label: string; readonly className?: string }) => (
  <Button variant='ghost' size='icon-dense' aria-label={label} className={className}>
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
  /* Room around each control, so the probe's steps past an edge stay inside the viewport. */
  beforeEach(() => {
    document.body.style.padding = '40px';
  });

  afterEach(() => {
    document.body.style.padding = '';
  });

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
    /* Already 44 past its border on both axes, it grows no further. */
    expect(hitArea(big) ?? { top: 0, right: 0, bottom: 0, left: 0 }).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it('should measure the reach of a bordered control from its border box, as that of a borderless one', () => {
    render(
      <div className='flex touch-gap-2 touch-reach-y-2'>
        <Button variant='outline' size='icon' aria-label='Bordered'>
          <FileIcon aria-hidden />
        </Button>
        <span className='w-8' />
        <Button variant='ghost' size='icon' aria-label='Borderless'>
          <FileIcon aria-hidden />
        </Button>
      </div>,
    );

    const bordered = screen.getByRole('button', { name: 'Bordered' });
    expect(getComputedStyle(bordered).borderTopWidth).toBe('1px');
    /* A 32px control: 4px along the bar (half the 8px gap) and 6px across it, (44 - 32) / 2, past the border. */
    for (const name of ['Bordered', 'Borderless']) {
      expect(hitArea(screen.getByRole('button', { name })), name).toEqual({ top: -6, right: -4, bottom: -6, left: -4 });
    }
  });

  it('should cap a bordered control at the 44px target and meet, never cover, its neighbour', () => {
    render(
      <div className='flex touch-gap-4 touch-reach-y-4'>
        <Button variant='outline' size='icon' aria-label='Left'>
          <FileIcon aria-hidden />
        </Button>
        <Button variant='outline' size='icon' aria-label='Right'>
          <FileIcon aria-hidden />
        </Button>
      </div>,
    );

    const left = screen.getByRole('button', { name: 'Left' });
    const right = screen.getByRole('button', { name: 'Right' });
    /* An 8px reach past a 32px border box would make 48: the cap gives back 2px a side, and the 16px gap keeps 4px free. */
    expect(hitArea(left)).toEqual({ top: -6, right: -6, bottom: -6, left: -6 });
    const leftBox = left.getBoundingClientRect();
    const rightBox = right.getBoundingClientRect();
    const midY = leftBox.top + leftBox.height / 2;
    expect(reaches(left, leftBox.right - 2, midY)).toBe(true);
    expect(reaches(right, rightBox.left + 1, midY)).toBe(true);
  });

  it('should keep the whole length of a long control while it grows across it', () => {
    render(
      <div className='flex touch-reach-y-2'>
        <Button variant='outline' size='sm' className='w-60'>
          A long label
        </Button>
      </div>,
    );

    const long = screen.getByRole('button', { name: 'A long label' });
    const box = long.getBoundingClientRect();
    /* 6px above and below its 32px border box, at each end of its 240px as at its middle. */
    for (const x of [box.left + 1, box.left + box.width / 2, box.right - 2]) {
      expect(reaches(long, x, box.top - 6)).toBe(true);
      expect(reaches(long, x, box.top - 7)).toBe(false);
      expect(reaches(long, x, box.bottom + 5)).toBe(true);
    }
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
  const open = (placement: 'docked' | 'floating') =>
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

  it('should draw every search as the capsule on a phone, at either size (Rule 3, OP33)', () => {
    render(
      <>
        <SearchInput readOnly aria-label='Shipped' onClear={() => undefined} />
        <SearchInput readOnly controlSize='chrome' aria-label='Chrome' onClear={() => undefined} />
        <SearchInput readOnly controlSize='control' aria-label='Control' onClear={() => undefined} />
      </>,
    );

    for (const name of ['Shipped', 'Chrome', 'Control']) {
      const field = screen.getByRole('searchbox', { name });
      const radius = Number.parseFloat(getComputedStyle(field).borderTopLeftRadius);
      expect(radius, name).toBeGreaterThanOrEqual(field.getBoundingClientRect().height / 2);
    }
  });

  it('should inset the clear circle as far from the capsule end as from its top and bottom', () => {
    render(
      <>
        <SearchInput readOnly value='Viewer' aria-label='Shipped' onClear={() => undefined} />
        <SearchInput readOnly value='Viewer' controlSize='chrome' aria-label='Chrome' onClear={() => undefined} />
        <SearchInput readOnly value='Viewer' controlSize='control' aria-label='Control' onClear={() => undefined} />
      </>,
    );

    // A field with no control size is a phone field, 36px, like every other field (the field scale).
    const expected = { Shipped: [36, 24, 6], Chrome: [44, 28, 8], Control: [36, 24, 6] } as const;
    for (const [name, [height, diameter, inset]] of Object.entries(expected)) {
      const field = screen.getByRole('searchbox', { name });
      const clear = field.parentElement!.querySelector('button')!;
      const fieldBox = field.getBoundingClientRect();
      const clearBox = clear.getBoundingClientRect();
      expect(
        [
          fieldBox.height,
          clearBox.width,
          clearBox.height,
          fieldBox.right - clearBox.right,
          clearBox.top - fieldBox.top,
          fieldBox.bottom - clearBox.bottom,
        ],
        name,
      ).toEqual([height, diameter, diameter, inset, inset, inset]);
      expect(Number.parseFloat(getComputedStyle(clear).borderTopLeftRadius), name).toBeGreaterThanOrEqual(diameter / 2);
      // The typed text stops before the clear circle.
      expect(fieldBox.right - Number.parseFloat(getComputedStyle(field).paddingRight), name).toBeLessThanOrEqual(
        clearBox.left,
      );
    }
  });

  it('should draw the clear as a circle concentric with the capsule end on a desktop, at either field size', async () => {
    await desktop();
    render(
      <>
        <SearchInput readOnly value='Viewer' controlSize='chrome' aria-label='Search' onClear={() => undefined} />
        <SearchInput readOnly value='Viewer' fieldSize='dense' aria-label='Dense' onClear={() => undefined} />
      </>,
    );

    for (const [name, height, inset] of [
      ['Search', 32, 4],
      ['Dense', 28, 2],
    ] as const) {
      const field = screen.getByRole('searchbox', { name });
      const clear = field.parentElement!.querySelector('button')!;
      const fieldBox = field.getBoundingClientRect();
      const clearBox = clear.getBoundingClientRect();
      expect(
        [fieldBox.height, clearBox.width, fieldBox.right - clearBox.right, clearBox.top - fieldBox.top],
        name,
      ).toEqual([height, 24, inset, inset]);
      expect(Number.parseFloat(getComputedStyle(clear).borderTopLeftRadius), name).toBeGreaterThanOrEqual(12);
    }
  });

  it('should draw a search as the capsule on a desktop too (the field ruling of 2026-12-14)', async () => {
    await desktop();
    render(<SearchInput readOnly controlSize='chrome' aria-label='Search' onClear={() => undefined} />);

    const field = screen.getByRole('searchbox', { name: 'Search' });
    expect(Number.parseFloat(getComputedStyle(field).borderTopLeftRadius)).toBeGreaterThanOrEqual(
      field.getBoundingClientRect().height / 2,
    );
  });

  /* Compact touch (Rule 10, 2026-12-08) supersedes OP33's 44px page search on a touch tablet: it keeps the desktop field. */
  it('should keep a page search at the desktop field with its 16px glyph inset 8px on a touch tablet, and 16px text', async () => {
    await page.viewport(1024, 768);
    render(<SearchInput readOnly controlSize='chrome' aria-label='Search' onClear={() => undefined} />);

    const field = screen.getByRole('searchbox', { name: 'Search' });
    const glyph = field.parentElement!.querySelector('svg')!;
    const fieldBox = field.getBoundingClientRect();
    const glyphBox = glyph.getBoundingClientRect();
    expect([getComputedStyle(field).height, getComputedStyle(field).fontSize]).toEqual(['32px', '16px']);
    expect([glyphBox.width, glyphBox.left - fieldBox.left, glyphBox.top - fieldBox.top]).toEqual([16, 8, 8]);
  });

  it('should keep a pane search at its desktop size on a touch tablet', async () => {
    await page.viewport(1024, 768);
    render(<SearchInput readOnly controlSize='control' aria-label='Search' onClear={() => undefined} />);

    expect(getComputedStyle(screen.getByRole('searchbox', { name: 'Search' })).height).toBe('32px');
  });

  it('should keep the shipped field on a desktop in either density', async () => {
    await desktop();
    render(
      <>
        <SearchInput readOnly aria-label='Shipped' onClear={() => undefined} />
        <DensityProvider density='sheet'>
          <SearchInput readOnly aria-label='Sheet' onClear={() => undefined} />
        </DensityProvider>
        <SearchInput readOnly controlSize='chrome' aria-label='Chrome' onClear={() => undefined} />
      </>,
    );

    const shipped = getComputedStyle(screen.getByRole('searchbox', { name: 'Shipped' }));
    for (const name of ['Sheet', 'Chrome']) {
      const style = getComputedStyle(screen.getByRole('searchbox', { name }));
      expect([style.height, style.fontSize, style.paddingLeft], name).toEqual([
        shipped.height,
        shipped.fontSize,
        shipped.paddingLeft,
      ]);
    }
  });
});

describe('text field shape', () => {
  it('should draw every field but a search with the one field corner on a phone (Rule 3, 2026-12-14)', () => {
    render(
      <>
        <Input readOnly aria-label='Field' />
        <InputGroup controlSize='chrome' aria-label='Chrome group'>
          <InputGroupInput readOnly aria-label='Grouped' />
        </InputGroup>
        <InputGroup aria-label='Notes group'>
          <InputGroupTextarea readOnly aria-label='Notes' />
        </InputGroup>
        <Textarea readOnly aria-label='Description' />
      </>,
    );

    const field = getComputedStyle(screen.getByRole('textbox', { name: 'Field' }));
    expect(Number.parseFloat(field.borderTopLeftRadius)).toBeGreaterThan(0);
    expect(Number.parseFloat(field.borderTopLeftRadius)).toBeLessThan(18);
    expect([field.height, getComputedStyle(screen.getByRole('group', { name: 'Chrome group' })).height]).toEqual([
      '36px',
      '44px',
    ]);
    for (const element of [
      screen.getByRole('group', { name: 'Chrome group' }),
      screen.getByRole('group', { name: 'Notes group' }),
      screen.getByRole('textbox', { name: 'Description' }),
    ]) {
      expect(getComputedStyle(element).borderTopLeftRadius).toBe(field.borderTopLeftRadius);
    }
    expect(getComputedStyle(screen.getByRole('textbox', { name: 'Grouped' })).borderTopLeftRadius).toBe('0px');
  });

  it('should draw every field 32px high with the rounded-md step on a desktop', async () => {
    await desktop();
    render(
      <>
        <Input readOnly aria-label='Field' />
        <InputGroup aria-label='Group'>
          <InputGroupInput readOnly aria-label='Grouped' />
        </InputGroup>
        <div data-testid='ladder' className='h-8 rounded-md' />
      </>,
    );

    const ladder = getComputedStyle(screen.getByTestId('ladder')).borderTopLeftRadius;
    for (const element of [
      screen.getByRole('textbox', { name: 'Field' }),
      screen.getByRole('group', { name: 'Group' }),
    ]) {
      expect(getComputedStyle(element).borderTopLeftRadius).toBe(ladder);
      expect(getComputedStyle(element).height).toBe('32px');
    }
  });
});

describe('field tap host', () => {
  /* Room around each field, so the probe's steps past an edge stay inside the viewport. */
  beforeEach(() => {
    document.body.style.padding = '40px';
  });

  afterEach(() => {
    document.body.style.padding = '';
  });

  /** A point `distance` px above the middle of an element's top edge. */
  const above = (element: Element, distance: number): readonly [number, number] => {
    const box = element.getBoundingClientRect();
    return [box.left + box.width / 2, box.top - distance];
  };

  it('should focus an InputHost field from a tap on its reach, and keep a tap on the field for the field', async () => {
    render(
      <InputHost className='touch-reach-y-1'>
        <Input aria-label='Project name' />
      </InputHost>,
    );

    const field = screen.getByRole('textbox', { name: 'Project name' });
    const host = field.parentElement!;
    /* A 32px field and a 4px reach: the host's reach takes the tap 4px above it, the field the tap inside it. */
    expect(document.elementFromPoint(...above(field, 4))).toBe(host);
    expect(document.elementFromPoint(...above(field, 5))).not.toBe(host);
    const box = field.getBoundingClientRect();
    expect(document.elementFromPoint(box.left + 4, box.top + box.height / 2)).toBe(field);

    await userEvent.click(host, { position: { x: box.width / 2, y: -2 } });
    expect(field).toHaveFocus();
  });

  it('should focus an InputGroup control from a tap on its reach, but not from a tap on its button', async () => {
    const onClick = vi.fn();
    render(
      <InputGroup className='touch-reach-y-1'>
        <InputGroupInput aria-label='Length' />
        <InputGroupAddon align='inline-end'>
          <InputGroupButton aria-label='Clear' onClick={onClick}>
            ×
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>,
    );

    const field = screen.getByRole('textbox', { name: 'Length' });
    const group = field.closest('[data-slot=input-group]')!;
    expect(document.elementFromPoint(...above(group, 4))).toBe(group);

    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(field).not.toHaveFocus();

    const box = group.getBoundingClientRect();
    await userEvent.click(group, { position: { x: box.width / 4, y: -2 } });
    expect(field).toHaveFocus();
  });

  it('should focus a SearchInput from a tap on its reach in a bar', async () => {
    render(
      <div className='flex touch-reach-y-1'>
        <SearchInput readOnly aria-label='Search' onClear={() => undefined} />
      </div>,
    );

    const field = screen.getByRole('searchbox', { name: 'Search' });
    const host = field.parentElement!;
    expect(host).toHaveAttribute('data-field-host');
    expect(document.elementFromPoint(...above(field, 4))).toBe(host);
    const box = field.getBoundingClientRect();
    await userEvent.click(host, { position: { x: box.width / 2, y: -2 } });
    expect(field).toHaveFocus();
  });

  it('should draw no reach and move nothing under a fine pointer', async () => {
    await desktop();
    render(
      <InputHost className='touch-reach-y-1'>
        <Input aria-label='Project name' />
      </InputHost>,
    );

    const field = screen.getByRole('textbox', { name: 'Project name' });
    const host = field.parentElement!;
    expect(getComputedStyle(host, '::after').content).toBe('none');
    expect([getComputedStyle(host).position, getComputedStyle(host).isolation]).toEqual(['static', 'auto']);
    expect(document.elementFromPoint(...above(field, 2))).not.toBe(host);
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
