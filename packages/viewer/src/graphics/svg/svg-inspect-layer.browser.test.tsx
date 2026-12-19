import '#test/browser.css';
import { act, cleanup, render, screen } from '@testing-library/react';
import DOMPurify from 'dompurify';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands } from 'vitest/browser';
import { electricalLayerIdSchema, electricalNetIdSchema, electricalPadIdSchema } from '@taucad/electrical';
import { SvgViewer } from '#graphics/svg/svg-viewer.jsx';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { graphicsMachine } from '#machines/graphics.machine.js';
import drawing from '#graphics/svg/fixtures/pcb-electrical.svg?raw';

/*
 * The inspect aids are overlays (electronics viewer charter W5, invariant I10): the drawing the kernel made is injected
 * as the sanitiser returned it, and stays so while a part is hovered, a pad selected and a net highlighted. A drawing
 * without a board document (a replicad drawing) mounts no inspect layer at all.
 */

type MouseOptions = { x?: number; y?: number; button?: 'left' | 'right'; deltaY?: number; pinch?: boolean };

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    svgMouse(action: 'move' | 'down' | 'up' | 'wheel', options?: MouseOptions): Promise<void>;
  }
}

type Graphics = Actor<typeof graphicsMachine>;

const sourceFile = 'board.tsx';
const unitId = `file:${sourceFile}`;
const svgNamespace = 'http://www.w3.org/2000/svg';
const metadataSelector = 'metadata[data-tau-electrical="application/json"]';

/** A replicad-style line drawing: a viewBox, strokes, no board frame and no document. */
const lineDrawing =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-20 -20 40 40"><path d="M-10 -10L10 10" stroke="currentColor"/><circle cx="0" cy="0" r="5" fill="none" stroke="currentColor"/></svg>';

let graphics: Graphics | undefined;
afterEach(() => {
  cleanup();
  graphics?.stop();
  graphics = undefined;
  vi.restoreAllMocks();
});

const mount = async (content: string): Promise<{ graphicsRef: Graphics; root: ShadowRoot }> => {
  const graphicsRef = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input: {} },
  ).start();
  graphics = graphicsRef;
  graphicsRef.send({ type: 'updateArtifact', artifact: { mimeType: 'image/svg+xml', content }, hash: 'h', sourceFile });
  render(
    <div style={{ width: 600, height: 700 }}>
      <GraphicsProvider graphicsRef={graphicsRef}>
        <SvgViewer artifact={{ mimeType: 'image/svg+xml', content }} enableGrid={false} enableAxes={false} />
      </GraphicsProvider>
    </div>,
  );
  const host = await screen.findByTestId('svg-viewer-host');
  await vi.waitFor(() => {
    expect(host.shadowRoot?.querySelector('[data-slot="geometry"] *')).not.toBeNull();
  });
  return { graphicsRef, root: host.shadowRoot! };
};

/**
 * The sanitiser's output for the drawing, without its metadata block, injected as markup into a
 * `<g data-slot="geometry">` the way the viewer injects it.
 */
const sanitisedGeometry = (sanitized: string): SVGGElement => {
  const source = new DOMParser().parseFromString(sanitized, 'image/svg+xml').documentElement;
  for (const block of source.querySelectorAll(metadataSelector)) {
    block.remove();
  }
  const group = document.createElementNS(svgNamespace, 'g');
  group.dataset['slot'] = 'geometry';
  group.innerHTML = source.innerHTML;
  return group;
};

describe('SVG inspect layer (charter W5)', () => {
  it('injects the sanitised drawing unchanged with aids off and on, and draws the aids after it (I10)', async () => {
    const sanitize = vi.spyOn(DOMPurify, 'sanitize');
    const { graphicsRef, root } = await mount(drawing);
    const [result] = sanitize.mock.results;
    expect(result?.type === 'return' && typeof result.value === 'string').toBe(true);
    const expected = sanitisedGeometry(result!.value as string);
    const geometry = root.querySelector('[data-slot="geometry"]')!;

    // Aids off: nothing hovered, selected or highlighted.
    expect(root.querySelectorAll('[data-inspect-shape]')).toHaveLength(0);
    expect(geometry.isEqualNode(expected)).toBe(true);

    // Aids on: a hovered part, a selected pad and a highlighted net.
    act(() => {
      graphicsRef.send({ type: 'setHoveredModelComponent', unitId, componentId: 'component:u1' });
      graphicsRef.send({ type: 'selectModelComponent', unitId, componentId: 'component:u1' });
      graphicsRef.send({ type: 'selectModelFeature', unitId, featureId: electricalPadIdSchema.parse('pad:u1.1') });
      graphicsRef.send({ type: 'setHighlightedModelNets', unitId, netIds: [electricalNetIdSchema.parse('net:GND')] });
    });
    await vi.waitFor(() => {
      expect(root.querySelector('[data-slot="inspect-highlight"]')).not.toBeNull();
    });
    expect(root.querySelector('[data-slot="inspect-selection"] [data-inspect-shape]')).not.toBeNull();
    expect(root.querySelector('[data-slot="inspect-hover"] [data-inspect-shape]')).not.toBeNull();
    expect(root.querySelector('[data-slot="geometry"]')).toBe(geometry);
    expect(geometry.isEqualNode(expected)).toBe(true);
    // The overlay follows the drawing in paint order and takes no pointer events.
    const inspect = root.querySelector('[data-slot="inspect"]')!;
    expect([...root.querySelectorAll('[data-slot="geometry"], [data-slot="inspect"]')]).toEqual([geometry, inspect]);
    expect(inspect.getAttribute('pointer-events')).toBe('none');
    expect(root.querySelector('[data-slot="inspect-status"]')?.textContent).toContain('Net GND highlighted');
  });

  it('mounts no inspect layer for a drawing without a board document, which still draws as before', async () => {
    const { graphicsRef, root } = await mount(lineDrawing);
    expect(root.querySelector('[data-slot="inspect"]')).toBeNull();
    expect(root.querySelector('[data-slot="inspect-surface"]')).toBeNull();
    expect(root.querySelector('[data-slot="inspect-status"]')).toBeNull();
    expect(root.querySelectorAll('[data-slot="geometry"] path, [data-slot="geometry"] circle')).toHaveLength(2);
    expect(
      graphicsRef.getSnapshot().context.modelInteractionRef.getSnapshot().context.unitsById[unitId]?.manifest,
    ).toBeUndefined();
  });

  it('finds nothing on a layer the Layers section hides: hover and click pass over its copper (W9 with W5)', async () => {
    const { graphicsRef, root } = await mount(drawing);
    await vi.waitFor(() => {
      expect(graphicsRef.getSnapshot().context.svgLayers?.layers.length).toBeGreaterThan(0);
    });
    const unit = () => graphicsRef.getSnapshot().context.modelInteractionRef.getSnapshot().context.unitsById[unitId];
    // C_3V3's first pad: top copper only, at board (-9.825, 9) mm, inside the part's body.
    const pad = electricalPadIdSchema.parse('pad:c-3v3.1');
    // The drawing's declared board-to-user matrix, as `matrix(a,b,c,d,e,f)`.
    const realToScreen = new DOMMatrix(
      /data-real-to-screen-transform="matrix\(([^)]+)\)"/u.exec(drawing)![1]!.split(',').map(Number),
    );
    const geometry = root.querySelector<SVGGElement>('[data-slot="geometry"]')!;
    const padPoint = () => {
      const user = new DOMPoint(-9.825, 9).matrixTransform(realToScreen);
      const client = user.matrixTransform(geometry.getScreenCTM()!);
      return { x: client.x, y: client.y };
    };
    const offBoard = { x: 2, y: 2 };

    await commands.svgMouse('move', padPoint());
    await vi.waitFor(() => {
      expect(unit()?.hoveredFeatureId).toBe(pad);
    });

    act(() => {
      graphicsRef.send({
        type: 'setSvgLayerView',
        view: { hidden: [electricalLayerIdSchema.parse('layer:top')], dim: false },
      });
    });
    await commands.svgMouse('move', offBoard);
    await commands.svgMouse('move', padPoint());
    // The part's body is still there; its hidden copper is not.
    await vi.waitFor(() => {
      expect(unit()?.hoveredComponentId).toBe('component:c-3v3');
    });
    expect(unit()?.hoveredFeatureId).not.toBe(pad);

    await commands.svgMouse('down');
    await commands.svgMouse('up');
    await vi.waitFor(() => {
      expect(unit()?.selectedComponentIds).toEqual(['component:c-3v3']);
    });
    expect(unit()?.selectedFeatureId).not.toBe(pad);
  });
});
