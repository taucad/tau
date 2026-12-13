import '#components/select.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { Command, CommandInput, CommandItem, CommandList } from '#components/command.js';
import { Drawer, DrawerBar, DrawerContent, DrawerTitle } from '#components/drawer.js';
import { searchSurfaceFrame, useSearchSurface } from '#components/search-surface.js';

/*
 * A full-screen search sheet, built as the phone search is, under the visual viewport iOS Safari shows with the
 * keyboard open: 400px tall and panned 300px down the 844px layout viewport. The sheet, and the field at its top, must
 * sit inside that frame, wherever the browser pans it.
 */

/** A stand-in for `window.visualViewport` that a test can resize and pan. */
class FakeVisualViewport extends EventTarget {
  public height = 400;
  public offsetTop = 300;
  public offsetLeft = 0;
  public pageTop = 300;
  public pageLeft = 0;
  public width = 390;
  public scale = 1;
  public onresize = null;
  public onscroll = null;
  public onscrollend = null;
}

const projects = ['Kinetic Desk Sculpture', 'Gridfinity Model', 'Windmill', 'Raspberry Pi', 'Desktop Gadget'];

function SearchSheet(): React.JSX.Element {
  const surfaceReference = useSearchSurface<HTMLDivElement>();
  return (
    <Drawer defaultOpen snapPoints={[1]}>
      <DrawerContent
        ref={surfaceReference}
        placement='docked'
        data-testid='sheet'
        className={`data-[vaul-drawer-direction=bottom]:mt-0 ${searchSurfaceFrame('safe-area')}`}
      >
        <DrawerTitle className='sr-only'>Search</DrawerTitle>
        <Command label='Search projects' className='min-h-0 flex-1'>
          <DrawerBar>
            <CommandInput autoFocus placeholder='Search projects' />
          </DrawerBar>
          <CommandList className='max-h-none min-h-0 flex-1'>
            {projects.map((name) => (
              <CommandItem key={name}>{name}</CommandItem>
            ))}
          </CommandList>
        </Command>
      </DrawerContent>
    </Drawer>
  );
}

describe('search surface in a drawer', () => {
  let viewport: FakeVisualViewport;

  beforeEach(async () => {
    await page.viewport(390, 844);
    viewport = new FakeVisualViewport();
    vi.stubGlobal('visualViewport', viewport);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('should keep the sheet and its focused field inside the visible frame, following the pan', async () => {
    render(<SearchSheet />);
    const field = screen.getByPlaceholderText('Search projects');
    const sheet = screen.getByTestId('sheet');

    await expect.poll(() => document.activeElement).toBe(field);
    await expect.poll(() => Math.round(sheet.getBoundingClientRect().top)).toBe(300);
    expect(Math.round(sheet.getBoundingClientRect().height)).toBe(400);
    const fieldTop = field.getBoundingClientRect().top;
    expect(fieldTop).toBeGreaterThanOrEqual(300);
    expect(fieldTop).toBeLessThan(300 + 80);

    /* Safari pans the visual viewport again (a caret move, the accessory bar): the sheet follows it. */
    viewport.offsetTop = 120;
    viewport.dispatchEvent(new Event('scroll'));

    await expect.poll(() => Math.round(sheet.getBoundingClientRect().top)).toBe(120);
    expect(Math.round(sheet.getBoundingClientRect().bottom)).toBe(520);
  });

  it('should stay in the visible frame when the keyboard is not detected from innerHeight', async () => {
    /* WebKit bug 226689: while the page scrolls with the keyboard open, `innerHeight` reads the visual viewport's
       height, so a drawer's keyboard frame (which compares the two) drops out. The sheet must not depend on it. */
    vi.stubGlobal('innerHeight', 400);
    render(<SearchSheet />);
    const field = screen.getByPlaceholderText('Search projects');
    const sheet = screen.getByTestId('sheet');

    await expect.poll(() => document.activeElement).toBe(field);
    await expect.poll(() => Math.round(sheet.getBoundingClientRect().top)).toBe(300);
    expect(Math.round(sheet.getBoundingClientRect().height)).toBe(400);
  });

  it('should fill the layout viewport when the visual viewport is the whole screen', async () => {
    viewport.height = 844;
    viewport.offsetTop = 0;
    render(<SearchSheet />);
    const sheet = screen.getByTestId('sheet');

    await expect.poll(() => Math.round(sheet.getBoundingClientRect().height)).toBe(844);
    await expect.poll(() => Math.round(sheet.getBoundingClientRect().top)).toBe(0);
  });
});
