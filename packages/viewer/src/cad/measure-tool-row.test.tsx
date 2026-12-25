// @vitest-environment jsdom
import { useState } from 'react';
import { act, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { MeasurementList, MeasureOptions } from '#cad/measure-tool-row.jsx';
import { AxisLabel } from '#cad/section-tool-row.jsx';
import { GraphicsProvider, useGraphicsSelector } from '#hooks/use-graphics.jsx';
import { graphicsMachine } from '#machines/graphics.machine.js';
import { measurementIdSchema } from '@taucad/project-core/measurement-id';

type GraphicsActor = Actor<typeof graphicsMachine>;

let activeActor: GraphicsActor | undefined;

afterEach(() => {
  activeActor?.stop();
  activeActor = undefined;
});

const startMeasuring = (): GraphicsActor => {
  const actor = createActor(
    graphicsMachine.provide({
      actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) },
    }),
    { input: {} },
  ).start();
  activeActor = actor;
  actor.send({ type: 'setMeasureActive', payload: true });
  return actor;
};

/** Measures along X from the origin, `metres` long. */
const measure = (actor: GraphicsActor, metres: number): void => {
  act(() => {
    actor.send({ type: 'startMeasurement', payload: [0, 0, 0] });
    actor.send({ type: 'completeMeasurement', payload: [metres, 0, 0] });
  });
};

/** The Measuring row's options as the bar lays them out, followed by the row's Done. */
const renderRow = (actor: GraphicsActor): void => {
  function Row(): React.JSX.Element {
    const [expanded, setExpanded] = useState(false);
    const count = useGraphicsSelector((state) => state.context.measurements.length);
    return (
      <div data-tool-bar='measure'>
        {expanded && count > 0 ? (
          <MeasurementList
            onEmptied={() => {
              setExpanded(false);
            }}
          />
        ) : null}
        <MeasureOptions expanded={expanded} onExpandedChange={setExpanded} />
        <button type='button' aria-label='Done with measure'>
          Done
        </button>
      </div>
    );
  }
  render(
    <TooltipProvider>
      <GraphicsProvider graphicsRef={actor}>
        <Row />
      </GraphicsProvider>
    </TooltipProvider>,
  );
};

const listedValues = (): string[] =>
  within(screen.getByRole('list', { name: 'Measurements' }))
    .getAllByRole('listitem')
    .map((item) =>
      within(item)
        .getByRole('button', { name: /^Point distance:/ })
        .textContent.trim(),
    );

describe('MeasureOptions', () => {
  it('offers a keyboard target chooser and commits an explicitly selected candidate once', async () => {
    // Radix Select reads pointer capture and scrolls its list, which jsdom does not implement.
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
    const actor = startMeasuring();
    actor.send({
      type: 'setMeasureCandidates',
      candidates: [
        { id: 'edge:a', label: 'Board edge' },
        { id: 'circle:b', label: 'Pawn base' },
      ],
      activeId: 'edge:a',
      hasMore: true,
    });
    const emitted: Array<{ type: string; append?: boolean }> = [];
    actor.on('measureCatalogRequested', (event) => emitted.push(event));
    actor.on('measureCandidateCommitRequested', (event) => emitted.push(event));
    const user = userEvent.setup();
    renderRow(actor);
    await user.click(screen.getByRole('button', { name: /^Targets:/ }));
    emitted.length = 0;
    await user.click(screen.getByRole('button', { name: 'Load more targets' }));
    expect(emitted).toEqual([{ type: 'measureCatalogRequested', append: true }]);
    const choose = async (field: string, option: string): Promise<void> => {
      await user.click(screen.getByRole('combobox', { name: field }));
      await user.click(screen.getByRole('option', { name: option }));
    };
    await choose('Measurement mode', 'Points');
    expect(actor.getSnapshot().context.measureMode).toBe('point');
    await choose('Measurement mode', 'Auto features');
    await choose('Choose target', 'Pawn base');
    await user.click(screen.getByRole('button', { name: 'Lock target' }));
    emitted.length = 0;
    await user.click(screen.getByRole('button', { name: 'Use target' }));
    expect(actor.getSnapshot().context).toMatchObject({
      measureChosenCandidateId: 'circle:b',
      measureLockedTargetId: 'circle:b',
    });
    expect(emitted).toEqual([{ type: 'measureCandidateCommitRequested' }]);
  });
  it('should prompt for a feature or two points at zero, with nothing to list or clear', () => {
    renderRow(startMeasuring());

    expect(screen.getByRole('status')).toHaveTextContent('Choose a feature or two points');
    expect(screen.queryByRole('button', { name: /measurement/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear all' })).toBeDisabled();
  });

  it('should announce the count as measurements are added', () => {
    const actor = startMeasuring();
    renderRow(actor);

    measure(actor, 0.01);
    expect(screen.getByRole('status')).toHaveTextContent('1 measurement');

    measure(actor, 0.02);
    expect(screen.getByRole('status')).toHaveTextContent('2 measurements');
  });

  it('should identify an out-of-date value in the collapsed summary', async () => {
    const actor = startMeasuring();
    actor.send({
      type: 'addMeasurementRecord',
      record: {
        id: measurementIdSchema.parse('stale'),
        frameId: 'tau:root',
        startPoint: [0, 0, 0],
        endPoint: [0.01, 0, 0],
        distance: 0.01,
        operation: 'edge-length',
        status: 'out-of-date',
      },
    });
    const user = userEvent.setup();
    renderRow(actor);

    await user.click(screen.getByRole('button', { name: '1 measurement' }));

    expect(screen.getByRole('button', { name: 'Edge length: 10.0 mm, out of date' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('should clear all measurements and move focus to Done', async () => {
    const actor = startMeasuring();
    measure(actor, 0.01);
    measure(actor, 0.02);
    const user = userEvent.setup();
    renderRow(actor);

    await user.click(screen.getByRole('button', { name: 'Clear all' }));

    expect(actor.getSnapshot().context.measurements).toEqual([]);
    expect(screen.getByRole('status')).toHaveTextContent('Choose a feature or two points');
    expect(screen.getByRole('button', { name: 'Done with measure' })).toHaveFocus();
  });

  it('should list measurements newest first, and pinned first once pinned', async () => {
    const actor = startMeasuring();
    measure(actor, 0.01);
    measure(actor, 0.02);
    const user = userEvent.setup();
    renderRow(actor);
    const count = screen.getByRole('button', { name: '2 measurements' });
    expect(screen.queryByRole('list', { name: 'Measurements' })).not.toBeInTheDocument();

    await user.click(count);

    expect(count).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('dialog', { name: 'Measurements' })).not.toBeInTheDocument();
    expect(listedValues()).toEqual(['20.0 mm', '10.0 mm']);
    expect(screen.getByRole('button', { name: 'Point distance: 20.0 mm' })).toHaveFocus();
    const older = screen.getAllByRole('listitem')[1]!;
    expect(within(older).getByRole('button', { name: 'Point distance: 10.0 mm' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(within(older).queryByRole('button', { name: 'Pin 10.0 mm' })).not.toBeInTheDocument();
    await user.click(within(older).getByRole('button', { name: 'Point distance: 10.0 mm' }));
    expect(older).toHaveTextContent('X 10.0Y 0.0Z 0.0');

    await user.click(screen.getByRole('button', { name: 'Pin 10.0 mm', pressed: false }));

    expect(screen.getByRole('button', { name: 'Pin 10.0 mm', pressed: true })).toBeInTheDocument();
    expect(listedValues()).toEqual(['10.0 mm', '20.0 mm']);
    expect(actor.getSnapshot().context.measurements[0]).toMatchObject({
      isPinned: true,
    });
  });

  it('should mark the axis letters of each measurement as the Section editor does', async () => {
    const actor = startMeasuring();
    measure(actor, 0.01);
    const user = userEvent.setup();
    renderRow(actor);
    await user.click(screen.getByRole('button', { name: '1 measurement' }));
    const item = screen.getByRole('listitem');
    await user.click(within(item).getByRole('button', { name: 'Point distance: 10.0 mm' }));

    for (const axis of ['x', 'y', 'z'] as const) {
      const { container } = render(<AxisLabel axis={axis} />);
      expect(within(item).getByText(axis.toUpperCase()).outerHTML).toBe(container.innerHTML);
    }
  });

  it('should disclose source accuracy on click and dismiss it with Escape', async () => {
    const actor = startMeasuring();
    measure(actor, 0.01);
    const user = userEvent.setup();
    renderRow(actor);

    await user.click(screen.getByRole('button', { name: '1 measurement' }));
    await user.click(screen.getByRole('button', { name: 'Point distance: 10.0 mm' }));
    const info = screen.getByRole('button', {
      name: 'Measurement source and accuracy for 10.0 mm',
    });
    await user.click(info);

    expect(screen.getByRole('tooltip')).toHaveTextContent('Mesh: Source accuracy information is unavailable.');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('should preview a measurement while its row is hovered', async () => {
    const actor = startMeasuring();
    measure(actor, 0.01);
    const user = userEvent.setup();
    renderRow(actor);
    await user.click(screen.getByRole('button', { name: '1 measurement' }));
    const row = screen.getByRole('listitem');

    await user.hover(row);
    expect(actor.getSnapshot().context.hoveredMeasurementId).toBe(actor.getSnapshot().context.measurements[0]!.id);

    await user.unhover(row);
    expect(actor.getSnapshot().context.hoveredMeasurementId).toBeUndefined();
  });

  it('should enter the inline list and preview its first item from the keyboard', async () => {
    const actor = startMeasuring();
    measure(actor, 0.01);
    const user = userEvent.setup();
    renderRow(actor);
    const count = screen.getByRole('button', { name: '1 measurement' });
    act(() => {
      count.focus();
    });

    await user.keyboard('{Enter}');

    expect(screen.getByRole('button', { name: 'Point distance: 10.0 mm' })).toHaveFocus();
    expect(actor.getSnapshot().context.hoveredMeasurementId).toBe(actor.getSnapshot().context.measurements[0]!.id);
  });

  it('should keep focus in the list as rows are removed, then move it to Done', async () => {
    const actor = startMeasuring();
    measure(actor, 0.01);
    measure(actor, 0.02);
    const user = userEvent.setup();
    renderRow(actor);
    await user.click(screen.getByRole('button', { name: '2 measurements' }));
    await user.click(screen.getByRole('button', { name: 'Point distance: 20.0 mm' }));

    await user.click(screen.getByRole('button', { name: 'Remove 20.0 mm' }));

    expect(screen.getByRole('status')).toHaveTextContent('1 measurement');
    expect(screen.getByRole('button', { name: 'Point distance: 10.0 mm' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Point distance: 10.0 mm' }));
    await user.click(screen.getByRole('button', { name: 'Remove 10.0 mm' }));

    expect(actor.getSnapshot().context.measurements).toEqual([]);
    expect(screen.queryByRole('list', { name: 'Measurements' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done with measure' })).toHaveFocus();
  });
});
