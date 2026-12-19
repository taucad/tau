// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useSelector } from '@xstate/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor, SnapshotFrom } from 'xstate';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { BoardReadout } from '#cad/board-readout.jsx';
import { formatReadoutLength, readoutDecimals } from '#cad/readout-length.js';
import { graphicsMachine } from '#machines/graphics.machine.js';

type GraphicsActor = Actor<typeof graphicsMachine>;

const mocks = vi.hoisted(() => ({ actor: undefined as unknown }));

vi.mock('#hooks/use-graphics.jsx', () => ({
  useGraphics: () => mocks.actor,
  useGraphicsSelector: <T,>(selector: (state: SnapshotFrom<typeof graphicsMachine>) => T): T =>
    useSelector(mocks.actor as GraphicsActor, selector),
}));

const actors: GraphicsActor[] = [];

afterEach(() => {
  for (const actor of actors.splice(0)) {
    actor.stop();
  }
});

const startGraphics = (): GraphicsActor => {
  const actor = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input: {} },
  ).start();
  actors.push(actor);
  mocks.actor = actor;
  return actor;
};

const renderReadout = (): void => {
  render(
    <TooltipProvider>
      <BoardReadout />
    </TooltipProvider>,
  );
};

/** The pad centre the pointer rests on, in board metres: (5.25, -8.5) mm. */
const pad = [5.25e-3, -8.5e-3] as const;

describe('readout formatting', () => {
  it('resolves a micrometre in each unit', () => {
    expect(readoutDecimals(0.001)).toBe(3);
    expect(readoutDecimals(2.54e-5)).toBe(1);
    expect(readoutDecimals(0.0254)).toBe(4);
  });

  it('writes a mil value as the millimetre value times 39.3701', () => {
    const mil = { metersPerUnit: 2.54e-5, decimals: 1 };
    expect(formatReadoutLength(pad[0], mil)).toBe((5.25 * 39.3701).toFixed(1));
    expect(formatReadoutLength(pad[1], mil)).toBe(`\u2212${(8.5 * 39.3701).toFixed(1)}`);
    expect(formatReadoutLength(-1e-9, { metersPerUnit: 0.001, decimals: 3 })).toBe('0.000');
  });
});

describe('BoardReadout', () => {
  it('shows nothing while the view has no board frame', () => {
    startGraphics();
    renderReadout();
    expect(screen.queryByRole('group', { name: 'Board coordinates' })).toBeNull();
  });

  it('shows the pointer, the board size and the zoom in the display unit', () => {
    const actor = startGraphics();
    renderReadout();
    act(() => {
      actor.send({ type: 'svgBoardChanged', board: { size: [0.026, 0.042], isBoardExtent: true, zoom: 1.5 } });
      actor.send({ type: 'svgPointerMoved', pointer: { point: pad, isOver: true } });
    });
    const readout = screen.getByRole('group', { name: 'Board coordinates' });
    expect(readout).toHaveTextContent('X 5.250');
    expect(readout).toHaveTextContent('Y \u22128.500');
    expect(readout).toHaveTextContent('Board size 26.00 × 42.00 mm');
    expect(readout).toHaveTextContent('Zoom 150%');

    act(() => {
      actor.send({ type: 'setGridUnit', payload: { unit: 'mil' } });
    });
    expect(readout).toHaveTextContent(`X ${(5.25 * 39.3701).toFixed(1)}`);
    expect(readout).toHaveTextContent(`Y \u2212${(8.5 * 39.3701).toFixed(1)}`);
    expect(readout).toHaveTextContent('Board size 1024 × 1654 mil');
  });

  it('sets the pane origin at the shown position and resets it from its menu', async () => {
    const user = userEvent.setup();
    const actor = startGraphics();
    renderReadout();
    act(() => {
      actor.send({ type: 'svgBoardChanged', board: { size: [0.01, 0.008], isBoardExtent: false, zoom: 1 } });
      actor.send({ type: 'svgPointerMoved', pointer: { point: pad, isOver: true } });
    });
    const pointer = screen.getByRole('button', { name: /^Pointer: X 5\.250, Y −8\.500 mm from the board origin/ });
    expect(screen.getByRole('group', { name: 'Board coordinates' })).toHaveTextContent('Drawing size 10.00 × 8.00 mm');

    await user.click(pointer);
    await user.click(await screen.findByRole('menuitem', { name: 'Set origin here' }));
    expect(actor.getSnapshot().context.svgOrigin).toEqual(pad);
    expect(
      await screen.findByRole('button', { name: /^Pointer: X 0\.000, Y 0\.000 mm from your origin/ }),
    ).toBeVisible();

    act(() => {
      actor.send({ type: 'svgPointerMoved', pointer: { point: [6.25e-3, -7.5e-3], isOver: false } });
    });
    const moved = await screen.findByRole('button', { name: /^Pointer: X 1\.000, Y 1\.000 mm from your origin/ });
    expect(moved).toHaveAttribute('data-pointer', 'last');

    await user.click(moved);
    await user.click(await screen.findByRole('menuitem', { name: 'Reset origin' }));
    expect(actor.getSnapshot().context.svgOrigin).toBeUndefined();
    expect(
      await screen.findByRole('button', { name: /^Pointer: X 6\.250, Y −7\.500 mm from the board origin/ }),
    ).toBeVisible();
  });
});
