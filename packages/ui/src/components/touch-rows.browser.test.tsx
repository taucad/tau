import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands, page } from 'vitest/browser';
import { Search } from 'lucide-react';
import { Checkbox } from '#components/checkbox.js';
import { Field, FieldContent, FieldLabel } from '#components/field.js';
import { InputGroup, InputGroupAddon, InputGroupInput } from '#components/input-group.js';
import { Label } from '#components/label.js';
import { SearchInput } from '#components/search-input.js';
import { Switch, SwitchRow } from '#components/switch.js';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    emulateCoarsePointer(coarse: boolean): Promise<void>;
  }
}

/*
 * WP10: no form control is rebuilt (F19). Under a coarse pointer a switch, checkbox or radio is reached through a 44px
 * row whose every point toggles it, while the control keeps its own box; under a fine pointer from `md` up nothing
 * moves. A field's leading icon is inset as far from its start as from its top and bottom (OP6).
 */

const touchRow = 44;

const phone = async (): Promise<void> => {
  await page.viewport(390, 844);
  await commands.emulateCoarsePointer(true);
};

const desktop = async (): Promise<void> => {
  await page.viewport(1440, 900);
  await commands.emulateCoarsePointer(false);
};

/**
 * Points across a row: its top, centre and bottom lines one pixel inside its box, at both ends and the middle. The ends
 * stand 12px in, past a rounded corner, which Chromium's hit testing follows.
 */
const pointsAcross = (row: Element): Array<readonly [number, number]> => {
  const box = row.getBoundingClientRect();
  const xs = [box.left + 12, box.left + box.width / 2, box.right - 12];
  const ys = [box.top + 1, box.top + box.height / 2, box.bottom - 1];
  return xs.flatMap((x) => ys.map((y) => [x, y] as const));
};

/** Taps a point and returns whether the control's checked state flipped. */
const tapToggles = async (control: HTMLElement, [x, y]: readonly [number, number]): Promise<boolean> => {
  const before = control.getAttribute('aria-checked') ?? control.dataset['state'];
  /* A checked box's centre lands on its check glyph's SVG: the tap goes to the nearest HTML element holding it. */
  const target = document.elementFromPoint(x, y)?.closest('*:not(svg, svg *)');
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  target.click();
  await new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });
  return (control.getAttribute('aria-checked') ?? control.dataset['state']) !== before;
};

/** Taps each point in turn, one after the other, and returns the points whose tap did not flip the control. */
const tapsThatMiss = async (
  control: HTMLElement,
  points: ReadonlyArray<readonly [number, number]>,
): Promise<string[]> => {
  const [point, ...rest] = points;
  if (point === undefined) {
    return [];
  }
  const isToggled = await tapToggles(control, point);
  const misses = await tapsThatMiss(control, rest);
  return isToggled ? misses : [point.join(','), ...misses];
};

const box = (element: Element): { readonly width: number; readonly height: number } => {
  const { width, height } = element.getBoundingClientRect();
  return { width, height };
};

beforeEach(async () => {
  await phone();
});

afterEach(async () => {
  cleanup();
  await desktop();
});

describe('a switch row under a coarse pointer', () => {
  it('should be 44px tall and toggle its switch from any point in the row', async () => {
    function Row(): React.JSX.Element {
      const [isChecked, setIsChecked] = useState(false);
      return (
        <div className='w-80'>
          <SwitchRow isChecked={isChecked} onIsCheckedChange={setIsChecked}>
            Fast mode
          </SwitchRow>
        </div>
      );
    }
    render(<Row />);
    const control = screen.getByRole('switch', { name: 'Fast mode' });
    const row = control.closest('[data-slot=switch-row]')!;
    expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(touchRow);
    expect(await tapsThatMiss(control, pointsAcross(row))).toEqual([]);
  });

  it('should keep the switch its own box at every pointer and the row its shipped height from md up', async () => {
    render(
      <div className='w-80'>
        <SwitchRow isChecked onIsCheckedChange={() => undefined}>
          Fast mode
        </SwitchRow>
      </div>,
    );
    const control = screen.getByRole('switch', { name: 'Fast mode' });
    const coarse = box(control);
    await desktop();
    expect(box(control)).toEqual(coarse);
    expect(control.closest('[data-slot=switch-row]')!.getBoundingClientRect().height).toBeLessThan(touchRow);
  });
});

describe('a field row under a coarse pointer', () => {
  function Consent(): React.JSX.Element {
    return (
      <div className='w-80'>
        <Field orientation='horizontal'>
          <Checkbox id='consent' />
          <FieldLabel htmlFor='consent'>Email me updates</FieldLabel>
        </Field>
      </div>
    );
  }

  it('should be 44px tall and toggle its checkbox from the label across the full row height', async () => {
    render(<Consent />);
    const control = screen.getByRole('checkbox', { name: 'Email me updates' });
    const row = control.closest('[data-slot=field]')!;
    const label = row.querySelector('[data-slot=field-label]')!;
    expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(touchRow);
    /* The label fills the row's height, so its top and bottom edges toggle the control as its centre does. */
    expect(label.getBoundingClientRect().height).toBeGreaterThanOrEqual(touchRow);
    expect(await tapsThatMiss(control, pointsAcross(label))).toEqual([]);
    expect(await tapToggles(control, pointsAcross(control)[4]!)).toBe(true);
  });

  it('should keep the checkbox its own box and the row its shipped height from md up', async () => {
    render(<Consent />);
    const control = screen.getByRole('checkbox', { name: 'Email me updates' });
    const coarse = box(control);
    await desktop();
    expect(box(control)).toEqual(coarse);
    expect(control.closest('[data-slot=field]')!.getBoundingClientRect().height).toBeLessThan(touchRow);
  });

  it('should stretch a label inside FieldContent to the row, so its lower edge toggles the checkbox', async () => {
    render(
      <div className='w-80'>
        <Field orientation='horizontal'>
          <Checkbox id='terms' />
          <FieldContent>
            <FieldLabel htmlFor='terms'>Accept the terms</FieldLabel>
          </FieldContent>
        </Field>
      </div>,
    );
    const control = screen.getByRole('checkbox', { name: 'Accept the terms' });
    const row = control.closest('[data-slot=field]')!;
    const label = row.querySelector('[data-slot=field-label]')!;
    expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(touchRow);
    expect(label.getBoundingClientRect().height).toBeGreaterThanOrEqual(touchRow);
    expect(await tapsThatMiss(control, pointsAcross(label))).toEqual([]);
  });

  it('should leave a field without a checkbox, radio or switch at its own height', () => {
    render(
      <div className='w-80'>
        <Field orientation='horizontal'>
          <FieldLabel htmlFor='name'>Name</FieldLabel>
        </Field>
      </div>,
    );
    expect(screen.getByText('Name').closest('[data-slot=field]')!.getBoundingClientRect().height).toBeLessThan(
      touchRow,
    );
  });
});

describe('a label wrapping its control under a coarse pointer', () => {
  it('should be a 44px row that toggles its switch, and its shipped height under a fine pointer', async () => {
    render(
      <Label>
        <Switch />
        Snap to grid
      </Label>,
    );
    const control = screen.getByRole('switch', { name: 'Snap to grid' });
    const label = control.closest('label')!;
    expect(label.getBoundingClientRect().height).toBeGreaterThanOrEqual(touchRow);
    expect(await tapsThatMiss(control, pointsAcross(label))).toEqual([]);
    const coarse = box(control);
    await desktop();
    expect(box(control)).toEqual(coarse);
    expect(label.getBoundingClientRect().height).toBeLessThan(touchRow);
  });

  it('should be a 44px row for a native checkbox, whose role is implicit', () => {
    render(
      <Label>
        <input type='checkbox' />
        Consent
      </Label>,
    );
    const control = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Consent' });
    const label = control.closest('label')!;
    expect(label.getBoundingClientRect().height).toBeGreaterThanOrEqual(touchRow);
    const [x, y] = pointsAcross(label)[8]!;
    (document.elementFromPoint(x, y) as HTMLElement).click();
    expect(control.checked).toBe(true);
  });

  it('should keep a text label at its own height', () => {
    render(<Label htmlFor='width'>Width</Label>);
    expect(screen.getByText('Width').getBoundingClientRect().height).toBeLessThan(touchRow);
  });
});

/** The leading glyph's inset from the field's outer box: start, top and bottom. */
const insets = (field: Element, glyph: Element): { start: number; top: number; bottom: number } => {
  const outer = field.getBoundingClientRect();
  const icon = glyph.getBoundingClientRect();
  return { start: icon.left - outer.left, top: icon.top - outer.top, bottom: outer.bottom - icon.bottom };
};

const expectEqualInsets = ({ start, top, bottom }: { start: number; top: number; bottom: number }): void => {
  expect(Math.abs(start - top), `start ${start} top ${top}`).toBeLessThanOrEqual(1);
  expect(Math.abs(start - bottom), `start ${start} bottom ${bottom}`).toBeLessThanOrEqual(1);
};

describe('a field leading icon (OP6)', () => {
  it.each([
    ['a phone', phone],
    ['a desktop', desktop],
  ])('should inset a search field glyph equally on %s, at every control size', async (_, viewport) => {
    await viewport();
    render(
      <div className='flex w-80 flex-col gap-4'>
        <SearchInput aria-label='Default' onClear={() => undefined} />
        <SearchInput aria-label='Control' controlSize='control' onClear={() => undefined} />
        <SearchInput aria-label='Chrome' controlSize='chrome' onClear={() => undefined} />
      </div>,
    );
    for (const name of ['Default', 'Control', 'Chrome']) {
      const input = screen.getByRole('searchbox', { name });
      const glyph = input.parentElement!.querySelector('svg')!;
      expectEqualInsets(insets(input, glyph));
    }
  });

  it.each(['control', 'chrome', undefined] as const)(
    'should inset an input group glyph equally on a phone at control size %s',
    (controlSize) => {
      render(
        <div className='w-80'>
          <InputGroup controlSize={controlSize}>
            <InputGroupInput aria-label='Find' />
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
          </InputGroup>
        </div>,
      );
      const group = screen.getByRole('textbox', { name: 'Find' }).closest('[data-slot=input-group]')!;
      expectEqualInsets(insets(group, group.querySelector('svg')!));
    },
  );
});

describe('a row that hosts its switch (`data-switch-row`)', () => {
  /** A settings or parameter row: a name, another control beside it, and the switch at its trailing edge. */
  function HostRow({ onInfo }: { readonly onInfo?: () => void }): React.JSX.Element {
    const [isChecked, setIsChecked] = useState(false);
    return (
      <div data-switch-row='' className='relative flex min-h-11 w-80 items-center justify-between gap-2 px-4'>
        <span>Countersink</span>
        <button type='button' aria-label='About countersink' className='relative z-10 size-6' onClick={onInfo} />
        <Switch aria-label='Countersink' checked={isChecked} onCheckedChange={setIsChecked} />
      </div>
    );
  }

  /** Where a hit test lands is the switch itself, as the phone probe measures a control's hit box. */
  const landsOnSwitch = (control: Element, [x, y]: readonly [number, number]): boolean =>
    document.elementFromPoint(x, y) === control;

  it('should take a tap anywhere on the row on the switch itself, and toggle it', async () => {
    render(<HostRow />);
    const control = screen.getByRole('switch', { name: 'Countersink' });
    const row = control.closest('[data-switch-row]')!;
    const points = pointsAcross(row);
    expect(points.filter((point) => !landsOnSwitch(control, point))).toEqual([]);
    expect(await tapsThatMiss(control, points)).toEqual([]);
  });

  it('should leave another control in the row its own tap', () => {
    let infoTaps = 0;
    render(
      <HostRow
        onInfo={() => {
          infoTaps += 1;
        }}
      />,
    );
    const info = screen.getByRole('button', { name: 'About countersink' });
    const { left, top, width, height } = info.getBoundingClientRect();
    expect(document.elementFromPoint(left + width / 2, top + height / 2)).toBe(info);
    info.click();
    expect(infoTaps).toBe(1);
  });

  it('should keep the switch its own box, and its 24px strip under a fine pointer', async () => {
    render(<HostRow />);
    const control = screen.getByRole('switch', { name: 'Countersink' });
    const coarse = box(control);
    await desktop();
    expect(box(control)).toEqual(coarse);
    const row = control.closest('[data-switch-row]')!.getBoundingClientRect();
    expect(landsOnSwitch(control, [row.left + 12, row.top + row.height / 2])).toBe(false);
  });
});
