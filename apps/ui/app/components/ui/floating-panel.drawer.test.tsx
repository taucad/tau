// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@taucad/ui/components/drawer';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { FloatingPanel, FloatingPanelContent, PaneHeader } from '#components/ui/floating-panel.js';

vi.mock('@taucad/ui/hooks/use-mobile', () => ({ useIsMobile: () => true }));

const snapPoints = [0.25, 0.58, 1];

/** Vaul captures the pointer on what a press that may drag the sheet started on; jsdom has no pointer capture. */
const setPointerCapture = vi.fn<(pointerId: number) => void>();
beforeEach(() => {
  setPointerCapture.mockClear();
  Object.defineProperty(Element.prototype, 'setPointerCapture', { configurable: true, value: setPointerCapture });
});
afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'setPointerCapture');
});

/** A panel docked in the real detented drawer, as the phone workbench hosts it. */
function DockedPanel({
  onOpenChange,
  headerExtra,
}: {
  readonly onOpenChange: (open: boolean) => void;
  readonly headerExtra?: React.ReactNode;
}): React.JSX.Element {
  // oxlint-disable-next-line @typescript-eslint/no-restricted-types -- Vaul API
  const [snapPoint, setSnapPoint] = useState<number | string | null>(snapPoints[0]!);
  return (
    <TooltipProvider>
      <Drawer
        open
        handleOnly
        modal={false}
        snapPoints={snapPoints}
        activeSnapPoint={snapPoint}
        setActiveSnapPoint={setSnapPoint}
        onOpenChange={onOpenChange}
      >
        <DrawerContent>
          <DrawerTitle className='sr-only'>Workbench</DrawerTitle>
          <DrawerDescription className='sr-only'>Review panes</DrawerDescription>
          <FloatingPanel side='right' isOpen>
            <FloatingPanelContent>
              <PaneHeader title='Parameters' actions={headerExtra} />
            </FloatingPanelContent>
          </FloatingPanel>
        </DrawerContent>
      </Drawer>
    </TooltipProvider>
  );
}

describe('FloatingPanel docked in a detented drawer', () => {
  it('should leave the sheet where it is when its title row is tapped or double-tapped; only the grabber moves it', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    render(<DockedPanel onOpenChange={onOpenChange} />);
    const grabber = screen.getByRole('slider', { name: 'Drawer height' });
    expect(grabber).toHaveAttribute('aria-valuetext', 'Peek');

    const title = screen.getByText('Parameters');
    await user.click(title);
    await user.dblClick(title);
    await user.click(title.closest('[data-slot="floating-panel-content-header"]')!);

    expect(grabber).toHaveAttribute('aria-valuetext', 'Peek');
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Workbench' })).toBeInTheDocument();

    // The grabber is what moves the sheet, so the assertions above are not blind to a change.
    fireEvent.keyDown(grabber, { key: 'Enter' });
    expect(grabber).toHaveAttribute('aria-valuetext', 'Half');
  });

  it('should paint its header and body the docked drawer surface, the grabber row colour, with no band of its own', () => {
    render(
      <TooltipProvider>
        <Drawer open handleOnly modal={false} snapPoints={[0.5, 1]}>
          <DrawerContent placement='docked'>
            <DrawerTitle className='sr-only'>Workbench</DrawerTitle>
            <DrawerDescription className='sr-only'>Review panes</DrawerDescription>
            <FloatingPanel side='right' isOpen>
              <FloatingPanelContent>
                <PaneHeader title='Chat' />
              </FloatingPanelContent>
            </FloatingPanel>
          </DrawerContent>
        </Drawer>
      </TooltipProvider>,
    );

    const header = screen.getByText('Chat').closest('[data-slot="floating-panel-content-header"]')!;
    const body = header.closest('[data-slot="floating-panel-content"]')!;
    expect(header.closest('[data-slot="drawer-content"]')).toHaveAttribute('data-placement', 'docked');
    // Desktop's fills stay; inside a docked drawer the drawer's surface wins, the title's fade scrim with it.
    expect(header).toHaveClass(
      'bg-sidebar',
      'in-data-[placement=docked]:bg-(--drawer-surface)',
      'in-data-[placement=docked]:[--fade-scrim-into:var(--drawer-surface)]',
    );
    expect(body).toHaveClass('bg-sidebar/50', 'in-data-[placement=docked]:bg-(--drawer-surface)');
  });

  it('should lay the real drawer bar out as Close, the centred title, then the actions (Rule 6a)', () => {
    render(<DockedPanel headerExtra={<button type='button'>Reset</button>} onOpenChange={vi.fn()} />);

    const header = document.querySelector<HTMLElement>('[data-slot="floating-panel-content-header"]')!;
    const controls = [...header.querySelectorAll('button, h2')].map(
      (element) => element.getAttribute('aria-label') ?? element.textContent,
    );
    expect(controls).toEqual(['Close Parameters', 'Parameters', 'Reset']);
    expect(header.parentElement?.closest('[data-drawer-grab-strip]')).toHaveAttribute('data-vaul-handle');
    expect(header).toHaveClass('h-(--drawer-ruled-bar-height)!', 'px-4');
  });

  it('should start the drawer’s drag from every part of its header, Close and the actions included (I3)', () => {
    render(<DockedPanel headerExtra={<button type='button'>Reset</button>} onOpenChange={vi.fn()} />);

    const header = document.querySelector<HTMLElement>('[data-slot="floating-panel-content-header"]')!;
    const parts = [
      screen.getByRole('button', { name: 'Close Parameters' }),
      screen.getByRole('heading', { name: 'Parameters' }),
      screen.getByRole('button', { name: 'Reset' }),
      header,
    ];
    for (const part of parts) {
      fireEvent.pointerDown(part, { pointerId: 1 });
      fireEvent.pointerUp(part, { pointerId: 1 });
    }

    // Each press reached vaul's drag start, which captured the pointer on the part it started on.
    expect(setPointerCapture.mock.contexts).toEqual(parts);
    expect(header.querySelector('[data-vaul-no-drag]')).toBeNull();
  });

  it('should let a sheet a header control opened take its own clicks', () => {
    const onPick = vi.fn<() => void>();
    const onOpenChange = vi.fn<(open: boolean) => void>();
    render(
      <DockedPanel
        headerExtra={
          <Drawer open>
            <DrawerContent>
              <DrawerTitle>Chats</DrawerTitle>
              <DrawerDescription className='sr-only'>Pick a chat</DrawerDescription>
              <button type='button' onClick={onPick}>
                Gear ratio study
              </button>
            </DrawerContent>
          </Drawer>
        }
        onOpenChange={onOpenChange}
      />,
    );

    // The sheet is portaled out of the header, so a click in it reaches the header only through React's tree.
    fireEvent.click(screen.getByRole('button', { name: 'Gear ratio study' }));

    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
