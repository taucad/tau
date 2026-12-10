import { describe, it, expect, onTestFinished, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@taucad/ui/components/drawer';
import {
  PaneHeaderFill,
  PaneHeaderSlot,
  PaneHeaderSlots,
  PaneHeaderTitle,
  useIsPaneHeaderHosted,
} from '#paneview/pane-header-slots.jsx';

function Pane(): React.JSX.Element {
  const isHosted = useIsPaneHeaderHosted();
  return (
    <div data-testid='pane'>
      <PaneHeaderFill name='end'>
        <button type='button'>Reset</button>
      </PaneHeaderFill>
      {isHosted ? null : (
        <header data-testid='pane-header'>
          <button type='button'>Reset</button>
        </header>
      )}
    </div>
  );
}

describe('PaneHeaderSlots', () => {
  it('should render the pane header in place when no host slot is rendered', () => {
    render(
      <PaneHeaderSlots>
        <header data-testid='host-header'>Parameters</header>
        <Pane />
      </PaneHeaderSlots>,
    );

    expect(within(screen.getByTestId('pane-header')).getByRole('button', { name: 'Reset' })).toBeInTheDocument();
    expect(within(screen.getByTestId('host-header')).queryByRole('button')).not.toBeInTheDocument();
  });

  it('should render the pane header in place outside any host', () => {
    render(<Pane />);

    expect(screen.getAllByRole('button', { name: 'Reset' })).toHaveLength(1);
    expect(screen.getByTestId('pane-header')).toBeInTheDocument();
  });

  it('should move the pane actions into the host slot when the host renders one', () => {
    render(
      <PaneHeaderSlots>
        <header data-testid='host-header'>
          <PaneHeaderSlot name='end' />
        </header>
        <Pane />
      </PaneHeaderSlots>,
    );

    expect(screen.getAllByRole('button', { name: 'Reset' })).toHaveLength(1);
    expect(within(screen.getByTestId('host-header')).getByRole('button', { name: 'Reset' })).toBeInTheDocument();
    expect(screen.queryByTestId('pane-header')).not.toBeInTheDocument();
  });

  it('should show the host title until a pane fills the title slot', () => {
    const { rerender } = render(
      <PaneHeaderSlots>
        <PaneHeaderSlot name='title'>
          <h2>Parameters</h2>
        </PaneHeaderSlot>
      </PaneHeaderSlots>,
    );

    expect(screen.getByRole('heading', { name: 'Parameters' })).toBeInTheDocument();

    rerender(
      <PaneHeaderSlots>
        <PaneHeaderSlot name='title'>
          <h2>Parameters</h2>
        </PaneHeaderSlot>
        <PaneHeaderFill name='title'>
          <PaneHeaderTitle title='bracket.ts' />
        </PaneHeaderFill>
      </PaneHeaderSlots>,
    );

    expect(screen.queryByRole('heading', { name: 'Parameters' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'bracket.ts' })).toBeInTheDocument();
  });

  it('should draw the pane title with the host renderTitle', () => {
    render(
      <PaneHeaderSlots
        renderTitle={({ title, ...button }) => (
          <button type='button' data-testid='host-capsule' {...button}>
            {title}
          </button>
        )}
      >
        <PaneHeaderSlot name='title' />
        <PaneHeaderFill name='title'>
          <PaneHeaderTitle title='bracket.ts' aria-expanded={false} />
        </PaneHeaderFill>
      </PaneHeaderSlots>,
    );

    const capsule = screen.getByTestId('host-capsule');
    expect(capsule).toHaveTextContent('bracket.ts');
    expect(capsule).toHaveAttribute('aria-expanded', 'false');
  });

  it('should return the slot to the host content when the pane unmounts', () => {
    const { rerender } = render(
      <PaneHeaderSlots>
        <PaneHeaderSlot name='title'>
          <h2>Parameters</h2>
        </PaneHeaderSlot>
        <PaneHeaderFill name='title'>
          <PaneHeaderTitle title='bracket.ts' />
        </PaneHeaderFill>
      </PaneHeaderSlots>,
    );

    rerender(
      <PaneHeaderSlots>
        <PaneHeaderSlot name='title'>
          <h2>Parameters</h2>
        </PaneHeaderSlot>
      </PaneHeaderSlots>,
    );

    expect(screen.getByRole('heading', { name: 'Parameters' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'bracket.ts' })).not.toBeInTheDocument();
  });

  it('should start the drawer’s drag from an action handed to a drawer header, as from the header’s own controls', () => {
    // Vaul captures the pointer on what a press that may drag the drawer started on; jsdom has no pointer capture.
    const setPointerCapture = vi.fn<(pointerId: number) => void>();
    Object.defineProperty(Element.prototype, 'setPointerCapture', { configurable: true, value: setPointerCapture });
    onTestFinished(() => {
      Reflect.deleteProperty(Element.prototype, 'setPointerCapture');
    });
    render(
      <Drawer open handleOnly modal={false} snapPoints={[0.5, 1]}>
        <DrawerContent>
          <DrawerTitle>Parameters</DrawerTitle>
          <DrawerDescription>Review parameters</DrawerDescription>
          <PaneHeaderSlots>
            <header data-testid='host-header'>
              <PaneHeaderSlot name='end' />
            </header>
            <Pane />
          </PaneHeaderSlots>
        </DrawerContent>
      </Drawer>,
    );

    // The action is portaled, so its press reaches the drag only through the grab strip the fill wraps it in.
    const reset = within(screen.getByTestId('host-header')).getByRole('button', { name: 'Reset' });
    expect(reset.closest('[data-drawer-grab-strip]')).not.toBeNull();
    fireEvent.pointerDown(reset, { pointerId: 1 });
    expect(setPointerCapture.mock.contexts).toEqual([reset]);
  });
});
