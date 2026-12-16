import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import {
  Drawer,
  DrawerBar,
  DrawerContent,
  DrawerDescription,
  DrawerNestedRoot,
  DrawerTitle,
  DrawerTrigger,
} from '#components/drawer.js';

afterEach(() => {
  cleanup();
});

beforeEach(async () => {
  await page.viewport(390, 844);
});

const Sheets = ({ placement }: { readonly placement: 'docked' | 'floating' }) => (
  <Drawer defaultOpen>
    <DrawerContent placement={placement} data-testid='parent'>
      <DrawerBar>
        <DrawerTitle>Parent</DrawerTitle>
      </DrawerBar>
      <DrawerDescription className='sr-only'>Parent sheet</DrawerDescription>
      <DrawerNestedRoot>
        <DrawerTrigger>Open picker</DrawerTrigger>
        <DrawerContent>
          <DrawerBar>
            <DrawerTitle>Picker</DrawerTitle>
          </DrawerBar>
          <DrawerDescription className='sr-only'>Picker sheet</DrawerDescription>
          <button type='button'>Choice</button>
        </DrawerContent>
      </DrawerNestedRoot>
    </DrawerContent>
  </Drawer>
);

const parentBox = () => {
  const box = screen.getByTestId('parent').getBoundingClientRect();
  return { left: Math.round(box.left), width: Math.round(box.width), top: Math.round(box.top) };
};

/** Waits until the parent stops moving, so the open animations have finished. */
const settled = async () => {
  let last = '';
  await expect
    .poll(
      () => {
        const now = JSON.stringify(parentBox());
        const isSame = now === last;
        last = now;
        return isSame;
      },
      { interval: 150, timeout: 3000 },
    )
    .toBe(true);
  return parentBox();
};

it.each(['docked', 'floating'] as const)(
  'should keep a %s drawer at its size and place while a nested drawer opens over it',
  async (placement) => {
    render(<Sheets placement={placement} />);
    const before = await settled();

    await userEvent.click(screen.getByRole('button', { name: 'Open picker' }));
    await expect.element(screen.getByRole('button', { name: 'Choice' })).toBeVisible();
    const after = await settled();

    expect(after).toEqual(before);
    expect(screen.getByTestId('parent').style.transform).not.toContain('scale');
  },
);

it('should keep the floating drawer border on its rounded top corners, clipping only its bottom', async () => {
  render(<Sheets placement='floating' />);
  await settled();
  const parent = screen.getByTestId('parent');

  /* A rounded clip over the 1px border antialiases the corner's hairline away, so the clip's top corners stay square. */
  expect(getComputedStyle(parent).clipPath).toMatch(/round 0px 0px /u);
  expect(getComputedStyle(parent).borderTopLeftRadius).not.toBe('0px');
  expect(getComputedStyle(parent).borderTopWidth).toBe('1px');
});

it('should let a nested drawer whose list overflows 50% reach full under a parent that fits at 50% (OP69)', async () => {
  render(
    <Drawer defaultOpen>
      <DrawerContent data-testid='parent'>
        <DrawerBar>
          <DrawerTitle>Parent</DrawerTitle>
        </DrawerBar>
        <DrawerDescription className='sr-only'>Parent sheet</DrawerDescription>
        <DrawerNestedRoot>
          <DrawerTrigger>Open picker</DrawerTrigger>
          <DrawerContent data-testid='picker'>
            <DrawerBar>
              <DrawerTitle>Picker</DrawerTitle>
            </DrawerBar>
            <DrawerDescription className='sr-only'>Picker sheet</DrawerDescription>
            {Array.from({ length: 30 }, (_, index) => (
              <button key={index} type='button' className='block h-11'>
                Choice {index}
              </button>
            ))}
          </DrawerContent>
        </DrawerNestedRoot>
      </DrawerContent>
    </Drawer>,
  );
  await settled();
  expect(screen.getByTestId('parent')).toHaveAttribute('data-reach', 'half');

  await userEvent.click(screen.getByRole('button', { name: 'Open picker' }));

  await expect.poll(() => screen.getByTestId('picker').dataset['reach']).toBe('full');
});
