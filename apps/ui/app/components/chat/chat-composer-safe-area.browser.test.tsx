import '#styles/global.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commands, page } from 'vitest/browser';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@taucad/ui/components/drawer';
import { cn } from '@taucad/ui/utils/cn';
import { chatComposerDockClassName } from '@taucad/chat-ui/components/chat-input-styles';
import { ChatTextareaSkeleton } from '@taucad/chat-ui/components/chat-textarea-skeleton';

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    composerSafeArea(bottom: number): Promise<void>;
  }
}

/** The home indicator's inset on a notched phone (R3-1). */
const homeIndicator = 34;

/** The chat drawer as it docks a composer: the drawer stands on the safe area, the composer's wrapper adds none. */
function DockedComposer(): React.JSX.Element {
  return (
    <Drawer open>
      <DrawerContent placement='docked' className='h-[60vh]'>
        <DrawerTitle className='sr-only'>Chat</DrawerTitle>
        <DrawerDescription className='sr-only'>The chat and its composer.</DrawerDescription>
        <div className='min-h-0 flex-1' />
        <div data-testid='composer-dock' className={cn('relative w-full shrink-0', chatComposerDockClassName)}>
          <ChatTextareaSkeleton />
        </div>
      </DrawerContent>
    </Drawer>
  );
}

describe('a docked phone composer over the home indicator (R3-1, OP73)', () => {
  beforeEach(async () => {
    await page.viewport(390, 844);
    await commands.composerSafeArea(homeIndicator);
  });
  afterEach(async () => {
    cleanup();
    await commands.composerSafeArea(0);
  });

  it('counts the 34px inset once, under the drawer, and keeps OP73’s 8px gap above it', async () => {
    render(<DockedComposer />);
    const dock = await screen.findByTestId('composer-dock');
    await expect.poll(() => getComputedStyle(dock.closest('[data-slot=drawer-content]')!).paddingBottom).toBe('34px');

    /* The wrapper's own spacing is OP73's token alone: no safe area in it. */
    const style = getComputedStyle(dock);
    expect(style.paddingBottom).toBe('8px');
    expect([style.paddingLeft, style.paddingRight]).toEqual(['16px', '16px']);
    /* OP73 addendum: a full-width 1px hairline across the dock's top edge. */
    expect(style.borderTopWidth).toBe('1px');
    const sheet = dock.closest<HTMLElement>('[data-slot=drawer-content]')!;
    const box = dock.getBoundingClientRect();
    expect(box.width).toBe(sheet.clientWidth);

    const composer = dock.firstElementChild!.getBoundingClientRect();
    await expect
      .poll(() => globalThis.innerHeight - dock.firstElementChild!.getBoundingClientRect().bottom)
      .toBe(homeIndicator + 8);
    expect([composer.left - box.left, box.right - composer.right]).toEqual([16, 16]);
  });

  it('draws no dock spacing or hairline from md up', async () => {
    await page.viewport(1024, 768);
    render(<DockedComposer />);
    const style = getComputedStyle(await screen.findByTestId('composer-dock'));
    expect([style.paddingBottom, style.paddingLeft, style.borderTopWidth]).toEqual(['0px', '0px', '0px']);
  });
});
