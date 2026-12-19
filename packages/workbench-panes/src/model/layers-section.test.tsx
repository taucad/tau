import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createActor, createAsyncLogic } from 'xstate';
import { electricalLayerIdSchema, electricalMarkerIdSchema } from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { graphicsMachine } from '@taucad/viewer/machines/graphics.machine';
import type { SvgDrawnLayer } from '@taucad/viewer/graphics/svg/svg-layer-style';
import { ModelLayersPaneviewPanel } from '#model/layers-section.jsx';

const content = '<svg data-tau-side="top"/>';
/** A layer id as the electrical document writes it. */
const layerId = (text: string) => electricalLayerIdSchema.parse(text);
/** An engineering view of a two-layer board: both copper layers drawn, bottom silkscreen listed but not drawn. */
const layers: readonly SvgDrawnLayer[] = [
  {
    id: layerId('layer:top-silkscreen'),
    name: 'Top silkscreen',
    kind: 'silkscreen',
    side: 'top',
    count: 4,
    color: '#ffffff',
  },
  { id: layerId('layer:top'), name: 'Top copper', kind: 'copper', side: 'top', count: 12, color: 'rgb(200, 52, 52)' },
  {
    id: layerId('layer:bottom'),
    name: 'Bottom copper',
    kind: 'copper',
    side: 'bottom',
    count: 9,
    color: 'rgb(77, 127, 196)',
  },
  { id: layerId('layer:bottom-silkscreen'), name: 'Bottom silkscreen', kind: 'silkscreen', side: 'bottom', count: 0 },
  { id: layerId('layer:edge'), name: 'Board edge', kind: 'edge', count: 1, color: 'rgb(255, 255, 255)' },
];

const running: Array<ReturnType<typeof createActor<typeof graphicsMachine>>> = [];

afterEach(() => {
  cleanup();
  for (const actor of running.splice(0)) {
    actor.stop();
  }
});

const renderSection = () => {
  const graphicsRef = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input: {} },
  ).start();
  running.push(graphicsRef);
  graphicsRef.send({ type: 'updateArtifact', artifact: { mimeType: 'image/svg+xml', content }, hash: 'pcb' });
  graphicsRef.send({ type: 'svgLayersRead', content, side: 'top', layers });
  render(
    <TooltipProvider>
      <ModelLayersPaneviewPanel params={{ views: [{ title: 'PCB', graphicsRef }] }} />
    </TooltipProvider>,
  );
  return { graphicsRef, view: () => graphicsRef.getSnapshot().context.svgLayerView };
};

describe('Layers section (electronics viewer W9)', () => {
  it('lists every layer with a labelled checkbox and its drawn colour, and disables a listed layer the picture does not draw', () => {
    renderSection();
    for (const layer of layers) {
      const checkbox = screen.getByRole('checkbox', { name: new RegExp(`^${layer.name}`, 'u') });
      const row = checkbox.closest('li')!;
      const swatch = row.querySelector<HTMLElement>('[data-slot=layer-swatch]')!;
      if (layer.count === 0) {
        expect(checkbox).toBeDisabled();
        expect(checkbox).toHaveAccessibleDescription(/Not drawn in this picture/u);
        expect(swatch.style.backgroundColor).toBe('');
      } else {
        expect(checkbox).toBeEnabled();
        expect(checkbox).toBeChecked();
        expect(swatch.style.backgroundColor).not.toBe('');
      }
    }
    expect(
      within(screen.getByRole('checkbox', { name: /^Top copper/u }).closest('li')!).getByText('(active)'),
    ).toBeVisible();
  });

  it('hides a layer when it is unticked, and keeps the last shown layer', async () => {
    const user = userEvent.setup();
    const { view } = renderSection();
    await user.click(screen.getByRole('checkbox', { name: /^Top copper/u }));
    expect(view().hidden).toEqual(['layer:top']);
    await user.click(screen.getByRole('checkbox', { name: /^Top silkscreen/u }));
    await user.click(screen.getByRole('checkbox', { name: /^Bottom copper/u }));
    const edge = screen.getByRole('checkbox', { name: /^Board edge/u });
    expect(edge).toBeDisabled();
    expect(edge).toHaveAccessibleDescription('The last shown layer stays shown.');
    expect(view().hidden).toEqual(['layer:top', 'layer:top-silkscreen', 'layer:bottom']);
  });

  it('sets each preset and shows Custom for a choice of its own', async () => {
    const user = userEvent.setup();
    const { view } = renderSection();
    const presets = screen.getByRole('radiogroup', { name: 'Layer preset' });
    const item = (name: string) => within(presets).getByRole('radio', { name });
    expect(item('All')).toHaveAttribute('aria-checked', 'true');
    await user.click(item('Back'));
    expect(view().hidden).toEqual(['layer:top-silkscreen', 'layer:top']);
    expect(item('Back')).toHaveAttribute('aria-checked', 'true');
    await user.click(item('Front'));
    expect(view().hidden).toEqual(['layer:bottom']);
    await user.click(item('Copper'));
    expect(view().hidden).toEqual(['layer:top-silkscreen']);
    await user.click(screen.getByRole('checkbox', { name: /^Board edge/u }));
    expect(item('Custom')).toHaveAttribute('aria-checked', 'true');
    expect(item('Custom')).toBeDisabled();
    await user.click(item('All'));
    expect(view().hidden).toEqual([]);
  });

  it('turns Dim others on and off', async () => {
    const user = userEvent.setup();
    const { graphicsRef, view } = renderSection();
    const dim = screen.getByRole('switch', { name: 'Dim others' });
    await user.click(dim);
    expect(view().dim).toBe(true);
    act(() => {
      graphicsRef.send({ type: 'setSvgLayerView', view: { ...view(), active: layerId('layer:bottom') } });
    });
    expect(
      within(screen.getByRole('checkbox', { name: /^Bottom copper/u }).closest('li')!).getByText('(active)'),
    ).toBeVisible();
    await user.click(dim);
    expect(view().dim).toBe(false);
  });

  it('shows Check markers with their count only when the drawing has markers, and hides them all', async () => {
    const user = userEvent.setup();
    const { graphicsRef } = renderSection();
    expect(screen.queryByRole('switch', { name: /^Check markers/u })).not.toBeInTheDocument();
    const marker = (index: number) => ({
      id: electricalMarkerIdSchema.parse(`marker:${index}`),
      severity: 'error',
      message: 'Too close',
      at: [index, 0] as const,
      refs: [],
    });
    act(() => {
      graphicsRef.send({
        type: 'svgElectricalRead',
        content,
        // A whole document: the drawing's unit reads its parts too, not only its markers.
        electrical: {
          schemaVersion: 1,
          units: { length: 'mm', angle: 'deg' },
          boards: [],
          nets: [],
          components: [],
          pads: [],
          traces: [],
          vias: [],
          pours: [],
          markers: [marker(0), marker(1)],
        } as unknown as TauElectricalPayload,
      });
    });
    const toggle = screen.getByRole('switch', { name: 'Check markers 2' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(graphicsRef.getSnapshot().context.isSvgMarkersShown).toBe(false);
    await user.click(toggle);
    expect(graphicsRef.getSnapshot().context.isSvgMarkersShown).toBe(true);
  });
});
