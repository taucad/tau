import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import type { Mechanism } from '@taucad/kinematics';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { PushPageHostProvider, pushPageHostClass, usePushPageHostState } from '@taucad/ui/components/view-stack';
import { ResponsiveSurfaceProvider } from '@taucad/ui/hooks/use-mobile';
import { kinematicsMachine } from '@taucad/viewer/machines/kinematics.machine';
import { fieldClockMachine } from '@taucad/viewer/machines/field-clock.machine';
import { WorkbenchPanesHostProvider } from '#host/workbench-host.jsx';
import type { GraphicsRef, WorkbenchPanesHost } from '#host/workbench-host.jsx';
import { PaneHeaderSlot, PaneHeaderSlots } from '#paneview/pane-header-slots.jsx';
import { MotionPane } from '#motion/motion-pane.jsx';
import type { MotionRevealRequest } from '#motion/motion-source.js';

/*
 * The Motion pane in a phone drawer: the drawer's darker ground under the shared drawer cards, the joints as rows of
 * those cards, and Followers and Structure as the shared drawer rows that push their pages.
 */

beforeAll(() => {
  globalThis.HTMLElement.prototype.scrollIntoView = vi.fn();
  globalThis.HTMLElement.prototype.scrollTo = vi.fn();
  globalThis.HTMLElement.prototype.getAnimations = () => [];
});

beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const mechanism: Mechanism = {
  schemaVersion: 1,
  units: { length: 'm', angle: 'rad' },
  root: 'base',
  links: {
    base: { components: ['component:base'] },
    sun: { components: ['component:sun'] },
    carrier: { components: ['component:carrier'] },
    arm: { components: ['component:arm'] },
  },
  joints: {
    sun: { type: 'revolute', parent: 'base', child: 'sun', origin: [0, 0, 0], axis: [0, 0, 1] },
    carrier: { type: 'revolute', parent: 'base', child: 'carrier', origin: [0, 0, 0], axis: [0, 0, 1] },
    arm: { type: 'revolute', parent: 'base', child: 'arm', origin: [0, 0, 0], axis: [0, 0, 1] },
  },
  couplings: [{ driver: 'sun', follower: 'carrier', ratio: 0.25 }],
};

// A static stand-in for a subscribable actor: the pane only selects from these.
const staticRef = <T,>(snapshot: T) => ({ getSnapshot: () => snapshot, subscribe: () => ({ unsubscribe: vi.fn() }) });

function PhoneDrawer({ host }: { readonly host: WorkbenchPanesHost }): React.JSX.Element {
  const pages = usePushPageHostState();
  return (
    <ResponsiveSurfaceProvider isMobile container={undefined}>
      <WorkbenchPanesHostProvider value={host}>
        <PushPageHostProvider value={pages.host}>
          <div data-pushed={pages.isPushed ? '' : undefined} className={pushPageHostClass}>
            <TooltipProvider>
              <PaneHeaderSlots>
                <header>
                  <PaneHeaderSlot name='title'>
                    <h2>Motion</h2>
                  </PaneHeaderSlot>
                  <PaneHeaderSlot name='end' />
                </header>
                <MotionPane />
              </PaneHeaderSlots>
            </TooltipProvider>
            <div ref={pages.layerRef} data-slot='push-page-layer' className='contents' />
          </div>
        </PushPageHostProvider>
      </WorkbenchPanesHostProvider>
    </ResponsiveSurfaceProvider>
  );
}

function renderPhonePane({
  loaded = mechanism,
  source = {},
}: {
  readonly loaded?: Mechanism;
  readonly source?: NonNullable<WorkbenchPanesHost['motion']>;
} = {}): void {
  const kinematics = createActor(kinematicsMachine, { input: {} }).start();
  kinematics.send({ type: 'loadMechanism', unitId: 'file:main.ts', mechanism: loaded });
  const modelInteractionRef = staticRef({
    context: { unitsById: { 'file:main.ts': { manifest: { nodesById: {} } } } },
  });
  const graphicsRef = staticRef({
    context: { kinematicsRef: kinematics, modelInteractionRef, fieldClockRef: createActor(fieldClockMachine).start() },
  }) as unknown as GraphicsRef;
  const host: WorkbenchPanesHost = {
    useUnits: () => [{ entryPath: 'main.ts', graphicsRef }],
    motion: source,
  };
  render(<PhoneDrawer host={host} />);
}

const pushRow = (name: RegExp): HTMLElement => screen.getByRole('button', { name });

describe('MotionPane in a phone drawer', () => {
  it('should lay the joints out as rows of the shared drawer cards', () => {
    renderPhonePane();

    const driverSection = screen.getByRole('region', { name: 'Sun' });
    const card = within(driverSection).getByText('Followers').closest<HTMLElement>('[data-slot=drawer-group]');
    expect(card).not.toBeNull();
    // The driver's control row and its Followers row are both rows of the one card, parted by its dividers.
    const rows = [...card!.children].filter(
      (row) => row instanceof HTMLElement && Object.hasOwn(row.dataset, 'drawerRow'),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute('data-slot', 'motion-joint');
    expect(rows[1]).toBe(pushRow(/^Followers/u));
    // A driver that moves nothing else is a row of a card of its own.
    const arm = screen.getByRole('spinbutton', { name: 'Arm' }).closest('[data-slot=motion-joint]');
    expect(arm).toHaveAttribute('data-drawer-row');
    expect(arm?.parentElement).toHaveAttribute('data-slot', 'drawer-group');
  });

  it('should push the followers from a drawer row and step back to the page on Back', () => {
    renderPhonePane();
    const followers = pushRow(/^Followers/u);
    expect(followers).toHaveAttribute('aria-haspopup', 'dialog');
    expect(followers).toHaveTextContent('Followers1');

    fireEvent.click(followers);

    const page = screen.getByRole('region', { name: 'Followers' });
    const carrier = within(page).getByTestId('motion-dof-carrier');
    expect(carrier).toHaveAttribute('data-drawer-row');
    expect(carrier.parentElement).toHaveAttribute('data-slot', 'drawer-group');
    expect(followers).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(within(page).getByRole('button', { name: 'Back' }));

    expect(screen.queryByRole('region', { name: 'Followers' })).toBeNull();
    expect(followers).toHaveAttribute('aria-expanded', 'false');
  });

  it('should push the structure tree from its own drawer row', () => {
    renderPhonePane();
    const structure = pushRow(/^Structure/u);
    expect(structure).toHaveAttribute('data-drawer-row');
    expect(structure).toHaveTextContent('Structure4 links · 3 joints');

    fireEvent.click(structure);

    expect(within(screen.getByRole('region', { name: 'Structure' })).getByText('Carrier')).toBeInTheDocument();
  });

  it('should open a revealed follower’s Followers page with its relation focused', async () => {
    let reveal: ((request: MotionRevealRequest) => void) | undefined;
    renderPhonePane({
      source: {
        subscribeReveal: (listener) => {
          reveal = listener;
          return () => undefined;
        },
      },
    });
    expect(screen.queryByRole('region', { name: 'Followers' })).toBeNull();

    act(() => {
      reveal?.({ entryPath: 'main.ts', componentId: 'component:carrier' });
    });

    const page = await screen.findByRole('region', { name: 'Followers' });
    const carrier = within(page).getByTestId('motion-dof-carrier');
    await waitFor(() => {
      expect(document.activeElement).toBe(carrier.querySelector('[data-slot=motion-relation]'));
    });
    expect(carrier.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    expect(pushRow(/^Followers/u)).toHaveAttribute('aria-expanded', 'true');

    // Back still steps out to the page.
    fireEvent.click(within(page).getByRole('button', { name: 'Back' }));
    expect(screen.queryByRole('region', { name: 'Followers' })).toBeNull();
  });

  it('should keep the structure row under the empty state when every joint is fixed', () => {
    renderPhonePane({
      loaded: {
        schemaVersion: 1,
        units: { length: 'm', angle: 'rad' },
        root: 'base',
        links: { base: { components: ['component:base'] }, lid: { components: ['component:lid'] } },
        joints: { lid: { type: 'fixed', parent: 'base', child: 'lid', origin: [0, 0, 0] } },
        couplings: [],
      },
    });

    expect(screen.getByText('No movable joints. Every joint in this mechanism is fixed.')).toBeInTheDocument();
    expect(pushRow(/^Structure/u)).toHaveTextContent('Structure2 links · 1 joint');
  });
});
