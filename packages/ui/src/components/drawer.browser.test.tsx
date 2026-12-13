import '#components/select.browser.css';
import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { FileIcon } from 'lucide-react';
import {
  Drawer,
  DrawerBar,
  DrawerContent,
  DrawerDescription,
  DrawerList,
  DrawerPinnedBottom,
  DrawerTitle,
  DrawerTrigger,
  DrawerGrabStrip,
  drawerRowAttributes,
} from '#components/drawer.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The hairline a row draws along its top edge: its left and right insets, or none. */
const divider = (row: Element): { left: string; right: string } | undefined => {
  const before = getComputedStyle(row, '::before');
  if (before.content === 'none' || before.borderTopStyle !== 'solid') {
    return undefined;
  }
  return { left: before.left, right: before.right };
};

const Row = ({ label, hasIcon = false, className }: { label: string; hasIcon?: boolean; className?: string }) => (
  <button
    type='button'
    {...drawerRowAttributes}
    className={`relative flex [--drawer-row-gap:0.75rem] [--drawer-row-icon:1rem] [--drawer-row-inset:1rem] ${className ?? ''}`}
  >
    {hasIcon ? <FileIcon className='size-4' /> : null}
    {label}
  </button>
);

it('should draw a divider above every row after the first, from where its text starts', () => {
  render(
    <DrawerList>
      <Row label='First' />
      <Row label='Plain' />
      <Row label='With icon' hasIcon />
      <Row label='Past indicator' className='[--drawer-row-text-start:2.75rem]' />
    </DrawerList>,
  );

  expect(divider(screen.getByRole('button', { name: 'First' }))).toBeUndefined();
  expect(divider(screen.getByRole('button', { name: 'Plain' }))).toEqual({ left: '16px', right: '16px' });
  expect(divider(screen.getByRole('button', { name: 'With icon' }))).toEqual({ left: '44px', right: '16px' });
  expect(divider(screen.getByRole('button', { name: 'Past indicator' }))).toEqual({ left: '44px', right: '16px' });
});

it('should draw no divider for rows outside a drawer list, as on a desktop menu', () => {
  render(
    <div>
      <Row label='First' />
      <Row label='Second' />
    </div>,
  );

  expect(divider(screen.getByRole('button', { name: 'Second' }))).toBeUndefined();
});

describe('the primitive owns a bottom drawer snaps', () => {
  const rows = (count: number) =>
    Array.from({ length: count }, (_, index) => (
      <button key={index} type='button' className='block h-11 w-full shrink-0'>
        Row {index + 1}
      </button>
    ));

  const Sheet = ({
    count,
    placement,
    onOpenChange,
    isPinned,
  }: {
    readonly count: number;
    readonly placement?: 'docked' | 'floating';
    readonly onOpenChange?: (open: boolean) => void;
    readonly isPinned?: boolean;
  }) => (
    <Drawer defaultOpen onOpenChange={onOpenChange}>
      <DrawerTrigger>Open</DrawerTrigger>
      <DrawerContent placement={placement}>
        <DrawerBar>
          <DrawerTitle>Sheet</DrawerTitle>
        </DrawerBar>
        <DrawerDescription className='sr-only'>Rows</DrawerDescription>
        {isPinned ? <div className='min-h-0 flex-1 overflow-y-auto'>{rows(count)}</div> : rows(count)}
        {isPinned ? <DrawerPinnedBottom className='h-30'>Composer</DrawerPinnedBottom> : null}
      </DrawerContent>
    </Drawer>
  );

  const content = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot=drawer-content]')!;

  /** The surface the user sees: the box less its clip, and the clip's bottom radius. */
  const visibleSurface = () => {
    const element = content();
    const box = element.getBoundingClientRect();
    const clip = Number.parseFloat(element.style.getPropertyValue('--drawer-clip') || '0');
    return {
      left: box.left,
      right: globalThis.innerWidth - box.right,
      width: box.width,
      bottomGap: globalThis.innerHeight - (box.bottom - clip),
      top: box.top,
    };
  };

  /** Waits for vaul's open animation and snap transition to settle. */
  const settle = async (): Promise<void> => {
    let last = Number.NaN;
    await expect
      .poll(
        () => {
          const { top } = content().getBoundingClientRect();
          const isSettled = Math.abs(top - last) < 0.5;
          last = top;
          return isSettled;
        },
        { interval: 120, timeout: 3000 },
      )
      .toBe(true);
  };

  beforeEach(async () => {
    await page.viewport(390, 844);
  });

  it('should open a drawer whose content fits at 50% with that one snap and no expand control', async () => {
    render(<Sheet count={3} />);
    await settle();

    expect(content()).toHaveAttribute('data-reach', 'half');
    expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
    const surface = visibleSurface();
    expect(surface).toMatchObject({ left: 8, right: 8, width: 374, bottomGap: 8 });
    expect(surface.top).toBeCloseTo(422, 0);
    expect(getComputedStyle(content()).borderTopLeftRadius).toBe('39px');
    expect(getComputedStyle(content()).borderBottomLeftRadius).toBe('44px');
  });

  it('should give a drawer whose content does not fit a full snap, open it at 50% as a floating bubble', async () => {
    render(<Sheet count={30} />);
    await settle();

    expect(content()).toHaveAttribute('data-reach', 'full');
    expect(content()).toHaveAttribute('data-snap', 'below');
    const surface = visibleSurface();
    expect(surface).toMatchObject({ left: 8, right: 8, width: 374 });
    expect(surface.bottomGap).toBeCloseTo(8, 0);
    expect(surface.top).toBeCloseTo(422, 0);
    /* Content is laid out at full height and clipped by the screen, never squeezed into a half-height scroller. */
    expect(getComputedStyle(content()).overflowY).toBe('hidden');
    expect(screen.getByRole('button', { name: 'Row 30' }).getBoundingClientRect().height).toBe(44);
  });

  it('should border the visible bottom of a full-reach drawer at 50%, and leave its own bottom border at full', async () => {
    render(<Sheet count={30} />);
    await settle();

    const edge = () => getComputedStyle(content(), '::before');
    const clip = Number.parseFloat(content().style.getPropertyValue('--drawer-clip'));
    expect(clip).toBeGreaterThan(0);
    /* The ring stands on the clip line, the bottom the user sees, with the clip's bottom corners. */
    expect(edge()).toMatchObject({
      position: 'absolute',
      borderBottomStyle: 'solid',
      borderBottomWidth: '1px',
      borderBottomLeftRadius: '44px',
      borderBottomColor: getComputedStyle(content()).borderTopColor,
      opacity: '1',
    });
    expect(Number.parseFloat(edge().bottom)).toBeCloseTo(clip - 1, 0);

    await userEvent.click(screen.getByRole('button', { name: 'Expand' }));
    await settle();

    expect(edge().opacity).toBe('0');
    expect(getComputedStyle(content()).borderBottomWidth).toBe('1px');
  });

  it('should draw no extra bottom edge on a drawer that fits at 50%, whose own bottom border is on screen', async () => {
    render(<Sheet count={3} />);
    await settle();

    expect(getComputedStyle(content(), '::before').content).toBe('none');
    expect(getComputedStyle(content()).borderBottomWidth).toBe('1px');
  });

  it('should re-decide the snaps through its resize observer when the content grows past 50%', async () => {
    const { rerender } = render(<Sheet count={3} />);
    await settle();
    expect(content()).toHaveAttribute('data-reach', 'half');

    rerender(<Sheet count={30} />);

    await expect.poll(() => content().dataset['reach']).toBe('full');
  });

  it('should keep its place at 50% when its content outgrows it while open, never showing at the top (OP48, OP62)', async () => {
    const { rerender } = render(<Sheet count={3} />);
    await settle();
    expect(content()).toHaveAttribute('data-reach', 'half');
    const frames: Array<{ top: number; left: number }> = [];
    let isSampling = true;
    const sample = (): void => {
      /* A frame already queued when sampling stops may run after the drawer unmounted. */
      if (!isSampling) {
        return;
      }
      const { top, left } = visibleSurface();
      frames.push({ top, left });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);

    rerender(<Sheet count={30} />);
    await expect.poll(() => content().dataset['reach']).toBe('full');
    await new Promise((resolve) => {
      setTimeout(resolve, 700);
    });
    isSampling = false;

    expect(Math.min(...frames.map((frame) => frame.top))).toBeGreaterThan(418);
    expect(Math.min(...frames.map((frame) => frame.left))).toBeGreaterThan(7.5);
    expect(visibleSurface().top).toBeCloseTo(422, 0);
    expect(content()).toHaveAttribute('data-snap', 'below');
  });

  it('should follow an upward drag on a drawer that fits at 50% with damped resistance, then spring back (OP69)', async () => {
    /* Synthetic pointers have no active pointer for vaul to capture. */
    vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => undefined);
    render(<Sheet count={3} />);
    await settle();
    expect(content()).toHaveAttribute('data-reach', 'half');
    const rest = content().getBoundingClientRect().top;
    const title = screen.getByText('Sheet');
    const { left, top, width, height } = title.getBoundingClientRect();
    const x = left + width / 2;
    const y = top + height / 2;
    const pointer = (type: string, clientY: number): PointerEvent =>
      new PointerEvent(type, {
        bubbles: true,
        isPrimary: true,
        pointerId: 3,
        pointerType: 'touch',
        clientX: x,
        clientY,
      });

    title.dispatchEvent(pointer('pointerdown', y));
    for (let step = 1; step <= 10; step += 1) {
      globalThis.dispatchEvent(pointer('pointermove', y - step * 15));
    }
    await new Promise((resolve) => {
      requestAnimationFrame(resolve);
    });
    /* The curve vaul uses: 8 × (ln(151) − 2) ≈ 24 px for a 150 px drag, far from full. The canvas check measures the drawn
       lift with real touch input; synthetic pointers here read the translate the drag writes. */
    const lift = -new DOMMatrixReadOnly(content().style.transform).m42;
    expect(lift).toBeGreaterThan(20);
    expect(lift).toBeLessThan(25);

    globalThis.dispatchEvent(pointer('pointerup', y - 150));
    expect(content().style.transform).toBe('translate3d(0px, 0px, 0px)');
    expect(content().style.transition).toContain('transform 0.5s');
    await settle();
    expect(content().getBoundingClientRect().top).toBeCloseTo(rest, 0);
    expect(content()).toHaveAttribute('data-reach', 'half');
  });

  it('should expand to full width edge to edge with the grabber button, and collapse back to the 50% bubble', async () => {
    render(<Sheet count={30} />);
    await settle();

    await userEvent.click(screen.getByRole('button', { name: 'Expand' }));
    await settle();

    expect(content()).toHaveAttribute('data-snap', 'top');
    expect(getComputedStyle(content()).overflowY).toBe('auto');
    expect(visibleSurface()).toMatchObject({ left: 0, right: 0, width: 390, bottomGap: 0, top: 0 });
    expect(getComputedStyle(content()).borderBottomLeftRadius).toBe('0px');
    const collapse = screen.getByRole('button', { name: 'Collapse' });
    const target = collapse.getBoundingClientRect();
    expect(target.width).toBeGreaterThanOrEqual(44);
    expect(target.height).toBeGreaterThanOrEqual(44);

    await userEvent.click(collapse);
    await settle();

    expect(visibleSurface()).toMatchObject({ left: 8, right: 8, width: 374 });
    expect(screen.getByRole('button', { name: 'Expand' })).toBeInTheDocument();
  });

  it('should keep a docked drawer full width and unclipped at 50%', async () => {
    render(<Sheet count={30} placement='docked' />);
    await settle();

    expect(visibleSurface()).toMatchObject({ left: 0, right: 0, width: 390 });
    expect(content().style.getPropertyValue('--drawer-clip')).toBe('');
  });

  /**
   * Drags the sheet down slowly from a point, so vaul reads no fling, and releases it. The press lands on whatever a
   * finger there would touch: by default a row, 20px in from its start.
   */
  const dragDown = async (
    distance: number,
    from: () => { x: number; y: number } = () => {
      const row = screen.getByRole('button', { name: 'Row 3' }).getBoundingClientRect();
      return { x: row.left + 20, y: row.top + 10 };
    },
  ): Promise<void> => {
    const { x, y } = from();
    const target = document.elementFromPoint(x, y)!;
    const steps = Math.ceil(distance / 25);
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x, clientY: y, pointerId: 1 }));
    for (let step = 1; step <= steps; step += 1) {
      const clientY = y + Math.min(step * 25, distance);
      target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY, pointerId: 1 }));
      // oxlint-disable-next-line no-await-in-loop -- one pointer move per frame, in order, as a finger drags
      await new Promise((resolve) => {
        setTimeout(resolve, 16);
      });
    }
    target.dispatchEvent(
      new PointerEvent('pointerup', { bubbles: true, clientX: x, clientY: y + distance, pointerId: 1 }),
    );
  };

  const openAtFull = async (onOpenChange: (open: boolean) => void): Promise<void> => {
    /* Synthetic pointers have no capture target in Chromium; vaul captures the pointer it drags with. */
    vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => undefined);
    /* The sheet moving under the real, resting pointer fires a pointerout, which vaul reads as a release. */
    const swallowPointerOut = (event: Event): void => {
      event.stopPropagation();
    };
    globalThis.addEventListener('pointerout', swallowPointerOut, { capture: true });
    onTestFinished(() => {
      globalThis.removeEventListener('pointerout', swallowPointerOut, { capture: true });
    });
    render(<Sheet count={30} onOpenChange={onOpenChange} />);
    await settle();
    screen.getByRole('button', { name: 'Expand' }).click();
    await settle();
  };

  it('should close in one motion when released from full below the midpoint between 50% and closed', async () => {
    const onOpenChange = vi.fn<(open: boolean) => void>();
    await openAtFull(onOpenChange);

    /* 650px down leaves under half of the 50% sheet's height on screen. */
    await dragDown(650);

    await expect.poll(() => onOpenChange.mock.calls.at(-1)?.[0]).toBe(false);
  });

  it('should settle at 50% when released from full above that midpoint', async () => {
    const onOpenChange = vi.fn<(open: boolean) => void>();
    await openAtFull(onOpenChange);

    await dragDown(300);
    await settle();

    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(content()).toHaveAttribute('data-snap', 'below');
    expect(visibleSurface().top).toBeCloseTo(422, 0);
  });

  it('should keep the pinned slot on the visible bottom at 50% and at full, with the body above it', async () => {
    render(<Sheet count={30} placement='docked' isPinned />);
    await settle();

    const slot = (): DOMRect => document.querySelector('[data-slot=drawer-pinned-bottom]')!.getBoundingClientRect();
    expect(content()).toHaveAttribute('data-reach', 'full');
    expect(slot().bottom).toBeCloseTo(globalThis.innerHeight, 0);

    await userEvent.click(screen.getByRole('button', { name: 'Expand' }));
    await settle();

    expect(slot().bottom).toBeCloseTo(globalThis.innerHeight, 0);
    const body = document.querySelector('[data-slot=drawer-pinned-bottom]')!.previousElementSibling!;
    expect(body.getBoundingClientRect().bottom).toBeLessThanOrEqual(slot().top + 0.5);
  });

  const paneSnapPoints = [0.5, 1];

  /** A slot that mounts on its own clock, after the drawer settled, rerendering nothing above it (a lazy gate's child). */
  const LateSlot = ({ release }: { readonly release: Promise<void> }) => {
    React.use(release);
    return <DrawerPinnedBottom className='h-30'>Composer</DrawerPinnedBottom>;
  };

  /** A docked pane on its site's [0.5, 1] snaps, as the phone workbench drawer is: a full-screen box, closed its Model view. */
  const DockedPane = ({
    onOpenChange,
    onHeaderClose,
    initialSnap,
    slotRelease,
    isHandleOnly,
    className,
    snapPoints = paneSnapPoints,
  }: {
    /** The site's snaps: [0.5, 1], or with the half moved up by the top safe area, as the phone shell passes. */
    readonly snapPoints?: number[];
    readonly onOpenChange?: (open: boolean) => void;
    /** The header's Close, a control of the grab strip. */
    readonly onHeaderClose?: () => void;
    readonly initialSnap: number;
    readonly slotRelease?: Promise<void>;
    /** Only the grabber and the pane's header (its grab strip) drag, as on the phone workbench. */
    readonly isHandleOnly?: boolean;
    readonly className?: string;
  }) => {
    const [snap, setSnap] = React.useState<number | string | undefined>(initialSnap);
    return (
      <Drawer
        open
        handleOnly={isHandleOnly}
        modal={false}
        snapPoints={snapPoints}
        activeSnapPoint={snap}
        setActiveSnapPoint={(next) => {
          setSnap(next ?? undefined);
        }}
        onOpenChange={onOpenChange}
      >
        <DrawerContent
          placement='docked'
          className={`data-[vaul-drawer-direction=bottom]:mt-0 ${className ?? ''}`}
          style={{ height: '100%' }}
        >
          <DrawerGrabStrip>
            <div data-testid='pane-header' className='flex h-15 items-center border-b'>
              <button type='button' className='size-11' onClick={onHeaderClose}>
                Close
              </button>
              <span data-testid='pane-title' className='mx-auto'>
                Rows
              </span>
            </div>
          </DrawerGrabStrip>
          <DrawerTitle>Pane</DrawerTitle>
          <DrawerDescription className='sr-only'>Rows</DrawerDescription>
          <div className='min-h-0 flex-1 overflow-y-auto'>{rows(30)}</div>
          {slotRelease ? (
            <React.Suspense fallback={null}>
              <LateSlot release={slotRelease} />
            </React.Suspense>
          ) : (
            <DrawerPinnedBottom className='h-30'>Composer</DrawerPinnedBottom>
          )}
        </DrawerContent>
      </Drawer>
    );
  };

  it('should close a docked [0.5, 1] pane from full in one release past 75% of its height down (OP84)', async () => {
    vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => undefined);
    const swallowPointerOut = (event: Event): void => {
      event.stopPropagation();
    };
    globalThis.addEventListener('pointerout', swallowPointerOut, { capture: true });
    onTestFinished(() => {
      globalThis.removeEventListener('pointerout', swallowPointerOut, { capture: true });
    });
    const onOpenChange = vi.fn<(open: boolean) => void>();
    render(<DockedPane initialSnap={1} onOpenChange={onOpenChange} />);
    await settle();

    /* 680px of 844 down leaves under a quarter of the screen showing. */
    await dragDown(680);

    await expect.poll(() => onOpenChange.mock.calls.at(-1)?.[0]).toBe(false);
  });

  /** Captures the pointer as vaul does, and keeps the sheet moving under the resting pointer from reading as a release. */
  const holdPointer = (): void => {
    vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => undefined);
    const swallowPointerOut = (event: Event): void => {
      event.stopPropagation();
    };
    globalThis.addEventListener('pointerout', swallowPointerOut, { capture: true });
    onTestFinished(() => {
      globalThis.removeEventListener('pointerout', swallowPointerOut, { capture: true });
    });
  };

  it('should close a docked pane on an adjusted [0.6, 1] from full past the middle of its own lower snap (OP84)', async () => {
    holdPointer();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    render(<DockedPane snapPoints={[0.6, 1]} initialSnap={1} onOpenChange={onOpenChange} />);
    await settle();

    /* 600px of 844 down leaves 244px showing: under half of the 506px the 60% snap shows, over half of a 50% snap's. */
    await dragDown(600);

    await expect.poll(() => onOpenChange.mock.calls.at(-1)?.[0]).toBe(false);
  });

  it('should leave a handle-only docked pane in place when its body is dragged, so the body scrolls instead', async () => {
    holdPointer();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    render(<DockedPane isHandleOnly initialSnap={1} onOpenChange={onOpenChange} />);
    await settle();
    const { top } = content().getBoundingClientRect();

    await dragDown(680);
    await settle();

    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(content().getBoundingClientRect().top).toBeCloseTo(top, 0);
  });

  it('should drag a handle-only docked pane from its header, beside the header controls, and close it', async () => {
    holdPointer();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    render(<DockedPane isHandleOnly initialSnap={1} onOpenChange={onOpenChange} />);
    await settle();

    /* The middle of the 60px header, clear of its Close: the header is a grab strip of its own. */
    await dragDown(680, () => {
      const header = screen.getByTestId('pane-header').getBoundingClientRect();
      return { x: header.left + header.width / 2, y: header.top + header.height / 2 };
    });

    await expect.poll(() => onOpenChange.mock.calls.at(-1)?.[0]).toBe(false);
  });

  it('should drag a handle-only docked pane from its header controls without clicking them, and keep their taps', async () => {
    holdPointer();
    const onHeaderClose = vi.fn<() => void>();
    render(<DockedPane isHandleOnly initialSnap={0.5} onHeaderClose={onHeaderClose} />);
    await settle();
    const half = content().getBoundingClientRect().top;
    const close = screen.getByRole('button', { name: 'Close' });
    /* No header control opts out of the drag. */
    expect(screen.getByTestId('pane-header').querySelector('[data-vaul-no-drag]')).toBeNull();
    /* A touch on the header is never the browser's pan, which would cancel the pointer and the drag. */
    expect(getComputedStyle(screen.getByTestId('pane-header')).touchAction).toBe('none');

    /* A press on Close that travels up takes the sheet to full, and its click, as a browser would fire it, is swallowed. */
    const at = (element: HTMLElement) => {
      const box = element.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    };
    for (const control of [close, screen.getByTestId('pane-title')]) {
      const { x, y } = at(control);
      control.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x, clientY: y, pointerId: 1 }));
      for (let step = 1; step <= 12; step += 1) {
        control.dispatchEvent(
          new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y - step * 25, pointerId: 1 }),
        );
        // oxlint-disable-next-line no-await-in-loop -- one pointer move per frame, in order, as a finger drags
        await new Promise((resolve) => {
          setTimeout(resolve, 16);
        });
      }
      control.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, clientX: x, clientY: y - 300, pointerId: 1 }),
      );
      control.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: x, clientY: y - 300 }));
      // oxlint-disable-next-line no-await-in-loop -- each drag settles before the next one starts
      await settle();
      expect(content().getBoundingClientRect().top).toBeLessThan(half - 100);
      // oxlint-disable-next-line no-await-in-loop -- back to 50% from the same control
      await dragDown(300, () => at(control));
      // oxlint-disable-next-line no-await-in-loop -- each drag settles before the next one starts
      await settle();
      expect(content().getBoundingClientRect().top).toBeCloseTo(half, 0);
    }
    expect(onHeaderClose).not.toHaveBeenCalled();

    /* A tap, which moves nothing, is Close's own. */
    const { x, y } = at(close);
    close.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x, clientY: y, pointerId: 1 }));
    close.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x, clientY: y, pointerId: 1 }));
    close.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: x, clientY: y }));
    expect(onHeaderClose).toHaveBeenCalledTimes(1);
    expect(content().getBoundingClientRect().top).toBeCloseTo(half, 0);
  });

  it('should paint the grabber row, the sheet and the pinned slot one colour: the ground, or the surface a site sets', async () => {
    const fills = () => {
      const row = document.querySelector('[data-slot=drawer-handle-row]')!;
      const slot = document.querySelector('[data-slot=drawer-pinned-bottom]')!;
      /* The row paints nothing of its own on a site's snaps: the sheet's fill shows through it. */
      const rowFill = getComputedStyle(row).backgroundColor;
      return {
        sheet: getComputedStyle(content()).backgroundColor,
        row: rowFill === resolve('transparent') ? getComputedStyle(content()).backgroundColor : rowFill,
        slot: getComputedStyle(slot).backgroundColor,
      };
    };
    const probe = document.createElement('div');
    document.body.append(probe);
    onTestFinished(() => {
      probe.remove();
    });
    const resolve = (color: string): string => {
      probe.style.backgroundColor = color;
      return getComputedStyle(probe).backgroundColor;
    };

    const { unmount } = render(<DockedPane initialSnap={0.5} />);
    await settle();
    const ground = resolve('var(--drawer-ground)');
    expect(fills()).toEqual({ sheet: ground, row: ground, slot: ground });
    unmount();

    render(<DockedPane initialSnap={0.5} className='[--drawer-surface:var(--background)]' />);
    await settle();
    const surface = resolve('var(--background)');
    expect(surface).not.toBe(ground);
    expect(fills()).toEqual({ sheet: surface, row: surface, slot: surface });
  });

  it('should lift a pinned slot that mounts after the docked pane settled onto the visible bottom', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    render(<DockedPane initialSnap={0.5} slotRelease={promise} />);
    await settle();
    await new Promise((_resolve) => {
      setTimeout(_resolve, 300);
    });

    /* Mounted with no press or transition to start the drawer's motion loop, as a composer behind a lazy gate is. */
    resolve();

    await expect
      .poll(() => document.querySelector('[data-slot=drawer-pinned-bottom]')?.getBoundingClientRect().bottom)
      .toBeCloseTo(globalThis.innerHeight, 0);
  });

  it('should throw when a pinned slot renders outside a drawer', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(() => render(<DrawerPinnedBottom>Composer</DrawerPinnedBottom>)).toThrow(/inside a DrawerContent/);
  });
});
