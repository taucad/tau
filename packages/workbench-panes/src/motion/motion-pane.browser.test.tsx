import '#styles/panes.browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createActor } from 'xstate';
import type { Mechanism } from '@taucad/kinematics';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { kinematicsMachine } from '@taucad/viewer/machines/kinematics.machine';
import { fieldClockMachine } from '@taucad/viewer/machines/field-clock.machine';
import { WorkbenchPanesHostProvider } from '#host/workbench-host.jsx';
import type { GraphicsRef, WorkbenchPanesHost } from '#host/workbench-host.jsx';
import { MotionPane } from '#motion/motion-pane.jsx';

/*
 * A driver group's header lights while the driver's own control row is pointed at or holds focus, as the viewer shows
 * the same parts; at rest, and while only the group's other content is used, it stays unlit.
 */

afterEach(() => {
  cleanup();
});

const entryPath = 'main.ts';

const mechanism: Mechanism = {
  schemaVersion: 1,
  units: { length: 'm', angle: 'rad' },
  root: 'base',
  links: {
    base: { components: ['component:base'] },
    sun: { components: ['component:sun'] },
    carrier: { components: ['component:carrier'] },
  },
  joints: {
    sun: { type: 'revolute', parent: 'base', child: 'sun', origin: [0, 0, 0], axis: [0, 0, 1] },
    carrier: { type: 'revolute', parent: 'base', child: 'carrier', origin: [0, 0, 0], axis: [0, 0, 1] },
  },
  couplings: [{ driver: 'sun', follower: 'carrier', ratio: 0.25 }],
};

// A static stand-in for a subscribable actor: the pane only selects from these.
const staticRef = <T,>(snapshot: T) => ({ getSnapshot: () => snapshot, subscribe: () => ({ unsubscribe: vi.fn() }) });

function renderPane(): void {
  const kinematics = createActor(kinematicsMachine, { input: {} }).start();
  kinematics.send({ type: 'loadMechanism', unitId: `file:${entryPath}`, mechanism });
  const modelInteractionRef = staticRef({
    context: { unitsById: { [`file:${entryPath}`]: { manifest: { nodesById: {} } } } },
  });
  const graphicsRef = staticRef({
    context: { kinematicsRef: kinematics, modelInteractionRef, fieldClockRef: createActor(fieldClockMachine).start() },
  }) as unknown as GraphicsRef;
  const units = [{ entryPath, graphicsRef }];
  const host: WorkbenchPanesHost = {
    useUnits: () => units,
    claimUnits: () => vi.fn(),
    motion: {
      useIsShown: () => true,
      subscribeReveal: () => vi.fn(),
      useUnitStatus: () => ({ isUpdating: false, mechanismIssue: undefined }),
    },
  };
  render(
    <div style={{ width: 360, height: 640 }}>
      <WorkbenchPanesHostProvider value={host}>
        <TooltipProvider>
          <MotionPane />
        </TooltipProvider>
      </WorkbenchPanesHostProvider>
      <div data-testid='lit-reference' className='bg-sidebar-accent' />
      <button type='button'>Outside</button>
    </div>,
  );
}

const header = (): HTMLElement =>
  screen.getByRole('button', { name: 'Group: Sun' }).closest<HTMLElement>('[data-slot=parameter-group-header]')!;
const driverControl = (): HTMLElement =>
  screen.getByRole('spinbutton', { name: 'Sun' }).closest('[data-driver-control]')!;
const lit = (): string => getComputedStyle(screen.getByTestId('lit-reference')).backgroundColor;
const headerFill = (): string => getComputedStyle(header()).backgroundColor;

describe('MotionPane driver group header', () => {
  it('lights while the driver control is hovered and rests unlit otherwise', async () => {
    renderPane();
    await screen.findByRole('spinbutton', { name: 'Sun' });
    await userEvent.hover(screen.getByRole('button', { name: 'Outside' }));
    await expect.poll(headerFill).not.toBe(lit());

    await userEvent.hover(driverControl());
    await expect.poll(headerFill).toBe(lit());

    await userEvent.hover(screen.getByRole('button', { name: 'Followers of Sun' }));
    await expect.poll(headerFill).not.toBe(lit());
  });

  it('lights while focus is inside the driver control and not when it is elsewhere in the group', async () => {
    renderPane();
    await screen.findByRole('spinbutton', { name: 'Sun' });
    await userEvent.hover(screen.getByRole('button', { name: 'Outside' }));

    screen.getByRole('spinbutton', { name: 'Sun' }).focus();
    await expect.poll(headerFill).toBe(lit());

    screen.getByRole('button', { name: 'Followers of Sun' }).focus();
    await expect.poll(headerFill).not.toBe(lit());
  });
});
