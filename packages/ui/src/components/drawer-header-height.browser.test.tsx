import '#components/select.browser.css';
import type * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { Drawer, DrawerBar, DrawerContent, DrawerDescription, DrawerDivider, DrawerTitle } from '#components/drawer.js';

afterEach(() => {
  cleanup();
});

beforeEach(async () => {
  await page.viewport(390, 844);
});

/** The y of the hairline under a drawer's header, from the drawer's top. */
const hairlineFromTop = (dialog: HTMLElement, hairline: HTMLElement, isBottomBorder: boolean): number => {
  const box = hairline.getBoundingClientRect();
  return Math.round((isBottomBorder ? box.bottom - 1 : box.top) - dialog.getBoundingClientRect().top);
};

const hairlineOf = async ({
  header,
  name,
  testId,
  isBottomBorder,
}: {
  readonly header: React.ReactNode;
  readonly name: string;
  readonly testId: string;
  readonly isBottomBorder: boolean;
}) => {
  render(
    <Drawer defaultOpen>
      <DrawerContent placement='docked'>
        {header}
        <DrawerDescription className='sr-only'>Header</DrawerDescription>
      </DrawerContent>
    </Drawer>,
  );
  const dialog = await screen.findByRole('dialog', { name });
  const hairline = screen.getByTestId(testId);
  const result = { y: hairlineFromTop(dialog, hairline, isBottomBorder), height: hairline.offsetHeight };
  cleanup();
  return result;
};

it('should put a bordered header hairline where a drawer bar and its divider put theirs', async () => {
  const barred = await hairlineOf({
    header: (
      <>
        <DrawerBar>
          <DrawerTitle>Bar</DrawerTitle>
        </DrawerBar>
        <DrawerDivider data-testid='divider' />
      </>
    ),
    name: 'Bar',
    testId: 'divider',
    isBottomBorder: false,
  });
  const ruled = await hairlineOf({
    header: (
      <div data-testid='ruled' className='flex h-(--drawer-ruled-bar-height) shrink-0 items-center border-b px-4'>
        <DrawerTitle>Ruled</DrawerTitle>
      </div>
    ),
    name: 'Ruled',
    testId: 'ruled',
    isBottomBorder: true,
  });

  expect(ruled.height).toBe(61);
  expect(ruled.y).toBe(barred.y);
});
