import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Badge } from '#components/badge.js';
import { Button } from '#components/button.js';
import { useDensity } from '#components/density-context.js';
import {
  Drawer,
  DrawerAction,
  DrawerBar,
  DrawerContent,
  DrawerDescription,
  DrawerDivider,
  DrawerFooter,
  DrawerList,
  DrawerTitle,
  DrawerGrabStrip,
  DrawerHandle,
  DrawerTrigger,
  drawerListItemClass,
  drawerRowClass,
} from '#components/drawer.js';

/** A visual viewport the test drives, standing in for a phone's software keyboard. */
class VisualViewportStub extends EventTarget {
  public height = globalThis.innerHeight;
  public offsetTop = 0;
  public scale = 1;

  public showKeyboard(keyboardHeight: number, pan = 0): void {
    this.height = globalThis.innerHeight - keyboardHeight;
    this.offsetTop = pan;
    this.dispatchEvent(new Event('resize'));
  }
}

let viewport: VisualViewportStub;
const scrollIntoView = vi.fn<(options?: ScrollIntoViewOptions | boolean) => void>();

beforeEach(() => {
  viewport = new VisualViewportStub();
  scrollIntoView.mockClear();
  // Jsdom does no layout, so it has no scrollIntoView.
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  Object.defineProperty(globalThis, 'visualViewport', {
    configurable: true,
    value: viewport,
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'visualViewport');
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

const renderDrawer = (field: React.ReactNode): HTMLElement => {
  render(
    <Drawer open>
      <DrawerContent className='custom-drawer'>
        <DrawerTitle>Pick</DrawerTitle>
        <DrawerDescription>Pick one.</DrawerDescription>
        {field}
      </DrawerContent>
    </Drawer>,
  );
  return screen.getByRole('dialog');
};

describe('DrawerContent', () => {
  it('should give list rows and their filter field the touch row height and keep the caller className', () => {
    const content = renderDrawer(undefined);

    expect(content).toHaveClass(
      '[&_[data-slot=command-item]]:min-h-touch-row',
      '[&_[data-slot=command-input]]:h-touch-row',
      'custom-drawer',
    );
  });

  it('should keep fields selectable inside the unselectable drawer', () => {
    const content = renderDrawer(undefined);

    expect(content).toHaveClass('select-none', '[&_:is(input,textarea,[contenteditable=true])]:select-text');
  });

  it('should fill the frame above the keyboard while a field inside it is focused', () => {
    const content = renderDrawer(<input aria-label='Search' />);
    act(() => {
      screen.getByRole('textbox', { name: 'Search' }).focus();
      viewport.showKeyboard(300, 120);
    });

    expect(content).toHaveAttribute('data-keyboard', 'open');
    // The visible frame runs from the 120px pan to the keyboard's top edge, 300 - 120 above the layout bottom.
    expect(content.style.getPropertyValue('--keyboard-frame-bottom')).toBe('180px');
    expect(content.style.getPropertyValue('--keyboard-frame-height')).toBe(`${globalThis.innerHeight - 300}px`);
    // A field low in a scrolling panel is brought back into the smaller frame.
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('should release the frame when the field loses focus', () => {
    const content = renderDrawer(<input aria-label='Search' />);
    const field = screen.getByRole('textbox', { name: 'Search' });
    act(() => {
      field.focus();
      viewport.showKeyboard(300);
    });
    act(() => {
      field.blur();
    });

    expect(content).not.toHaveAttribute('data-keyboard');
    expect(content.style.getPropertyValue('--keyboard-frame-height')).toBe('');
  });

  it('should not treat a focused button as typing', () => {
    const content = renderDrawer(<button type='button'>Choose</button>);
    act(() => {
      screen.getByRole('button', { name: 'Choose' }).focus();
      viewport.showKeyboard(300);
    });

    expect(content).not.toHaveAttribute('data-keyboard');
  });

  it('should not read a pinch zoom or browser chrome as a keyboard', () => {
    const content = renderDrawer(<input aria-label='Search' />);
    act(() => {
      screen.getByRole('textbox', { name: 'Search' }).focus();
      viewport.showKeyboard(80);
    });
    expect(content).not.toHaveAttribute('data-keyboard');

    act(() => {
      viewport.scale = 2;
      viewport.showKeyboard(400);
    });
    expect(content).not.toHaveAttribute('data-keyboard');
  });
});

describe('drawer fit', () => {
  const renderFit = (fit?: 'snaps' | 'content'): HTMLElement => {
    render(
      <Drawer open>
        <DrawerContent fit={fit}>
          <DrawerTitle>Account</DrawerTitle>
          <DrawerDescription>Your account.</DrawerDescription>
        </DrawerContent>
      </Drawer>,
    );
    return screen.getByRole('dialog');
  };

  it('should own the snaps of a bottom drawer by default, opening at 50%', () => {
    const content = renderFit();
    expect(content).toHaveAttribute('data-reach', 'half');
    expect(content).not.toHaveAttribute('data-fit');
  });

  it('should size a content-fit drawer to its content, with no snaps, capped below the top safe area', () => {
    const content = renderFit('content');
    expect(content).toHaveAttribute('data-fit', 'content');
    expect(content).not.toHaveAttribute('data-reach');
    expect(content).not.toHaveAttribute('data-snap');
    expect(content).toHaveClass('data-[vaul-drawer-direction=bottom]:mt-0');
    expect(content).toHaveClass(
      'data-[vaul-drawer-direction=bottom]:max-h-[calc(100dvh-env(safe-area-inset-top)-var(--drawer-inset,0px)*2-var(--drawer-dock,0px))]',
    );
    expect(content).not.toHaveClass('data-[vaul-drawer-direction=bottom]:max-h-[80vh]');
    /* No full snap, so no Expand button on the grabber. */
    expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
  });
});

describe('drawer grabber target', () => {
  it('should give the grabber an 8px row, its bar at the row foot, and a target from 8px above the sheet edge (D4, I3)', () => {
    render(
      <Drawer open snapPoints={[0.25, 1]}>
        <DrawerContent>
          <DrawerTitle>Workbench</DrawerTitle>
          <DrawerDescription>Review panes</DrawerDescription>
        </DrawerContent>
      </Drawer>,
    );
    const handle = screen.getByRole('slider', { name: 'Drawer height' });
    const row = handle.parentElement!;
    const content = handle.closest('[data-slot=drawer-content]')!;
    // 2 × 4px spacing: the row is the grabber box, which the surface below starts after.
    expect(content).toHaveClass('[--drawer-handle-height:calc(var(--spacing)*2)]');
    expect(row).toHaveClass('h-(--drawer-handle-height)', 'relative');
    // The bar ends where the row does: no empty band between it and a header below, which keeps a header's actions
    // as far below the bar as above the header's foot.
    const bar = row.querySelector('[data-slot=drawer-handle-indicator]');
    expect(bar).toHaveClass('absolute', 'bottom-0', 'h-1');
    expect(bar).not.toHaveClass('top-1/2');
    /* The target spans the row's width, starts 8px (2 × 4px) above it and ends its reach below the row's foot: none
       here, where nothing marks a grab strip and the whole sheet drags. */
    expect(handle).toHaveClass(
      'absolute!',
      'inset-x-0!',
      '-top-2!',
      'bottom-[calc(-1*var(--drawer-handle-reach))]!',
      'h-auto!',
      'w-full!',
      'z-1',
    );
    expect(handle).not.toHaveClass('inset-0!', 'size-full!');
    expect(content).toHaveClass('[--drawer-handle-reach:0px]');
    expect(content).not.toHaveClass(
      'has-[[data-drawer-grab-strip]]:[--drawer-handle-reach:var(--drawer-grab-strip-height)]',
    );
  });

  it('should make a handle-only sheet’s header its grab strip, controls and all, without reaching the grabber over it', () => {
    const onClose = vi.fn<() => void>();
    render(
      <Drawer open handleOnly snapPoints={[0.5, 1]}>
        <DrawerContent>
          <DrawerTitle>Workbench</DrawerTitle>
          <DrawerDescription>Review panes</DrawerDescription>
          <DrawerGrabStrip>
            <div data-testid='header'>
              <button type='button' onClick={onClose}>
                Close
              </button>
              <h2>Parameters</h2>
            </div>
          </DrawerGrabStrip>
        </DrawerContent>
      </Drawer>,
    );
    const header = screen.getByTestId('header');
    // Vaul's handle wraps the header without a box of its own, so the header keeps its layout.
    const strip = header.closest<HTMLElement>('[data-drawer-grab-strip]')!;
    expect(strip).toHaveAttribute('data-vaul-handle');
    expect(strip).toHaveClass('contents!', '[&>[data-vaul-handle-hitarea]]:contents!');
    // The header and its controls stay in the accessibility tree, and no control opts out of the drag.
    expect(strip.closest('[aria-hidden=true]')).toBeNull();
    expect(header.querySelector('[aria-hidden=true]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(strip.querySelector('[data-vaul-no-drag]')).toBeNull();
    // The grabber's target keeps to its own row: the strip drags by itself.
    const content = header.closest('[data-slot=drawer-content]')!;
    expect(content).toHaveClass('[--drawer-handle-reach:0px]');
    expect(content.className).not.toContain('has-[[data-drawer-grab-strip]]');
    // A tap is still a tap.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }), { detail: 1 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('should render a grab strip’s children alone outside a drawer', () => {
    render(
      <DrawerGrabStrip>
        <button type='button'>Close</button>
      </DrawerGrabStrip>,
    );
    expect(screen.getByRole('button', { name: 'Close' }).parentElement).toBe(document.body.firstElementChild);
    expect(document.querySelector('[data-vaul-handle]')).toBeNull();
  });

  it('should leave the detent where it is when the grabber is tapped: only a drag and the keys move it (W1)', async () => {
    render(
      <Drawer open handleOnly snapPoints={[0.5, 1]} detentNames={['Half', 'Full']}>
        <DrawerContent>
          <DrawerTitle>Workbench</DrawerTitle>
          <DrawerDescription>Review panes</DrawerDescription>
        </DrawerContent>
      </Drawer>,
    );
    const handle = screen.getByRole('slider', { name: 'Drawer height' });

    fireEvent.click(handle);
    // Past vaul's double-tap wait, after which a tap would cycle.
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });
    });

    expect(handle).toHaveAttribute('aria-valuetext', 'Half');
    fireEvent.keyDown(handle, { key: 'Enter' });
    expect(handle).toHaveAttribute('aria-valuetext', 'Full');
  });

  it('should drop a tap’s pending cycle when the handle unmounts inside vaul’s double-tap wait', () => {
    vi.useFakeTimers();
    try {
      // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
      const setActiveSnapPoint = vi.fn<(point: number | string | null) => void>();
      const renderCycling = (): ReturnType<typeof render> =>
        render(
          <Drawer open snapPoints={[0.5, 1]} activeSnapPoint={0.5} setActiveSnapPoint={setActiveSnapPoint}>
            <DrawerContent>
              <DrawerTitle>Workbench</DrawerTitle>
              <DrawerDescription>Review panes</DrawerDescription>
              <DrawerHandle preventCycle={false} data-testid='cycling-handle' />
            </DrawerContent>
          </Drawer>,
        );
      const tap = (): void => {
        fireEvent.click(screen.getByTestId('cycling-handle'), { detail: 1 });
      };

      // A tap that waits out the double-tap window cycles, so the second half is not blind.
      const mounted = renderCycling();
      tap();
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(setActiveSnapPoint).toHaveBeenLastCalledWith(1);
      mounted.unmount();
      setActiveSnapPoint.mockClear();

      // Unmounted inside the window, the tap's timer must not fire: it would reach a torn-down `window` and drawer.
      const unmounted = renderCycling();
      tap();
      unmounted.unmount();
      vi.advanceTimersByTime(200);
      expect(setActiveSnapPoint).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('drawer height keyboard controls', () => {
  it('should expose its current snap point and clamp arrow navigation without dismissing', () => {
    const onOpenChange = vi.fn<(open: boolean) => void>();
    render(
      <Drawer open snapPoints={[0.25, 0.58, 1]} onOpenChange={onOpenChange}>
        <DrawerContent>
          <DrawerTitle>Workbench</DrawerTitle>
          <DrawerDescription>Review panes</DrawerDescription>
        </DrawerContent>
      </Drawer>,
    );
    const handle = screen.getByRole('slider', { name: 'Drawer height' });
    expect(handle).toHaveAttribute('aria-valuetext', 'Peek');
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(handle).toHaveAttribute('aria-valuetext', 'Half');
    fireEvent.keyDown(handle, { key: 'End' });
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(handle).toHaveAttribute('aria-valuenow', '3');
    fireEvent.keyDown(handle, { key: 'Home' });
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(handle).toHaveAttribute('aria-valuenow', '1');
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('should name the detents of a two-detent drawer Peek and Full', () => {
    render(
      <Drawer open snapPoints={['240px', 1]}>
        <DrawerContent>
          <DrawerTitle>Workbench</DrawerTitle>
          <DrawerDescription>Review panes</DrawerDescription>
        </DrawerContent>
      </Drawer>,
    );
    const handle = screen.getByRole('slider', { name: 'Drawer height' });
    expect(handle).toHaveAttribute('aria-valuetext', 'Peek');
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(handle).toHaveAttribute('aria-valuetext', 'Full');
  });

  it('should name its detents as the drawer names them', () => {
    render(
      <Drawer open snapPoints={[0.5, 1]} detentNames={['Half', 'Full']}>
        <DrawerContent>
          <DrawerTitle>Workbench</DrawerTitle>
          <DrawerDescription>Review panes</DrawerDescription>
        </DrawerContent>
      </Drawer>,
    );
    const handle = screen.getByRole('slider', { name: 'Drawer height' });
    expect(handle).toHaveAttribute('aria-valuetext', 'Half');
    expect(handle).toHaveAttribute('aria-valuemax', '2');
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(handle).toHaveAttribute('aria-valuetext', 'Full');
  });

  it('should cycle through its detents with Enter and Space, wrapping from the tallest to the first', () => {
    const onOpenChange = vi.fn<(open: boolean) => void>();
    render(
      <Drawer open snapPoints={[0.25, 0.58, 1]} onOpenChange={onOpenChange}>
        <DrawerContent>
          <DrawerTitle>Workbench</DrawerTitle>
          <DrawerDescription>Review panes</DrawerDescription>
        </DrawerContent>
      </Drawer>,
    );
    const handle = screen.getByRole('slider', { name: 'Drawer height' });
    expect(handle).toHaveAttribute('aria-valuetext', 'Peek');
    expect(fireEvent.keyDown(handle, { key: 'Enter' })).toBe(false);
    expect(handle).toHaveAttribute('aria-valuetext', 'Half');
    // Handled, so Space neither scrolls the page nor reaches a parent's key handler.
    expect(fireEvent.keyDown(handle, { key: ' ' })).toBe(false);
    expect(handle).toHaveAttribute('aria-valuetext', 'Full');
    fireEvent.keyDown(handle, { key: 'Enter' });
    expect(handle).toHaveAttribute('aria-valuetext', 'Peek');
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('should send keyboard snap changes to a controlled host', () => {
    const setActiveSnapPoint = vi.fn<NonNullable<React.ComponentProps<typeof Drawer>['setActiveSnapPoint']>>();
    render(
      <Drawer open snapPoints={[0.25, 0.58, 1]} activeSnapPoint={0.58} setActiveSnapPoint={setActiveSnapPoint}>
        <DrawerContent>
          <DrawerTitle>Workbench</DrawerTitle>
          <DrawerDescription>Review panes</DrawerDescription>
        </DrawerContent>
      </Drawer>,
    );
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Drawer height' }), {
      key: 'ArrowDown',
    });
    expect(setActiveSnapPoint).toHaveBeenCalledWith(0.25);
  });
});

describe('drawer row geometry', () => {
  it('should place every drawer row on the header’s 16px edge, with a 1rem icon and its text at 44px', () => {
    for (const geometry of ['[--drawer-row-inset:1rem]', '[--drawer-row-icon:1rem]', '[--drawer-row-gap:0.75rem]']) {
      expect(drawerRowClass).toContain(geometry);
      expect(drawerListItemClass).toContain(geometry);
    }
    expect(drawerRowClass).toContain('px-4');
    expect(drawerRowClass).toContain('gap-3');
  });

  it('should run a header divider edge to edge and inset a group divider from the rows’ text', () => {
    render(
      <>
        <DrawerDivider data-testid='header' />
        <DrawerDivider data-testid='group' variant='group' />
      </>,
    );
    expect(screen.getByTestId('header')).toHaveClass('h-px');
    expect(screen.getByTestId('header')).not.toHaveClass('mx-4');
    expect(screen.getByTestId('header')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('group')).toHaveClass('my-1', 'mr-4', 'ml-11', 'h-px');
  });
});

describe('drawer sheet details', () => {
  function DensityProbe(): React.JSX.Element {
    return <span data-testid='density'>{useDensity() ?? 'none'}</span>;
  }

  it('should make a drawer list the sheet tier: its rows take the row text and its badges the sheet capsule (OP37, OP45)', () => {
    render(
      <DrawerList data-testid='list'>
        <DensityProbe />
        <Badge variant='muted'>Recommended</Badge>
      </DrawerList>,
    );

    expect(screen.getByTestId('density')).toHaveTextContent('sheet');
    expect(screen.getByTestId('list')).toHaveAttribute('data-density', 'sheet');
    expect(screen.getByTestId('list').className).toContain(
      '[&_:is([data-slot=command-item],[data-drawer-row])]:text-(length:--text-row)',
    );
    expect(screen.getByText('Recommended')).toHaveClass('max-md:h-5.5');
    expect(drawerRowClass).toContain('text-(length:--text-row)');
    expect(drawerRowClass).not.toContain('text-sm');
  });

  it('should give a drawer action the sheet control shadow at phone width, in a header bar or not (OP60)', () => {
    render(
      <DrawerBar start={<DrawerAction aria-label='Close' />} end={<span />}>
        Title
      </DrawerBar>,
    );

    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass(
      'max-md:[box-shadow:var(--sheet-control-shadow)]',
    );
  });

  it('should draw a drawer footer’s actions as chrome capsules at phone width (Rule 3)', () => {
    render(
      <DrawerFooter>
        <Button variant='outline'>Cancel</Button>
      </DrawerFooter>,
    );

    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveClass(
      'max-md:shape-round',
      'max-md:h-(--chrome-size)',
    );
  });
});

describe('drawer document writes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.removeAttribute('style');
  });

  it('should leave <body> unpositioned when it opens in Safari (I4): no Tau document scrolls under a drawer', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    );
    // Jsdom has no matchMedia; vaul asks it whether the page runs standalone.
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }));
    render(
      <Drawer>
        <DrawerTrigger>Pick a part</DrawerTrigger>
        <DrawerContent>
          <DrawerTitle>Pick</DrawerTitle>
          <DrawerDescription>Pick one.</DrawerDescription>
        </DrawerContent>
      </Drawer>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pick a part' }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // Radix's one `pointer-events` write on <body> stays (the app's rule contains it); vaul's scroll pinning does not.
    const { position, top, left, right, height } = document.body.style;
    expect({ position, top, left, right, height }).toEqual({ position: '', top: '', left: '', right: '', height: '' });
  });
});
