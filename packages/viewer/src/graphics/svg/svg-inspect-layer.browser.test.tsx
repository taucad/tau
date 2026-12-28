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
import {
  electricalDocumentFixture,
  electricalDocumentText,
  pcbSvgWithElectrical,
  twoBoardElectricalDocumentText,
} from '#graphics/metadata/electrical-manifest.test-utils.js';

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

/** The sanitiser's output for the drawing, without its metadata block, in a `<g data-slot="geometry">`. */
const sanitisedGeometry = (source: Element): SVGGElement => {
  for (const block of source.querySelectorAll(metadataSelector)) {
    block.remove();
  }
  const group = document.createElementNS(svgNamespace, 'g');
  group.dataset['slot'] = 'geometry';
  group.append(...source.childNodes);
  return group;
};

describe('SVG inspect layer (charter W5)', () => {
  it('injects the sanitised drawing unchanged with aids off and on, and draws the aids after it (I10)', async () => {
    // The viewer moves the nodes it is given into its own tree, so each output is copied as it is returned.
    const sanitized: Node[] = [];
    const sanitize = DOMPurify.sanitize.bind(DOMPurify) as (...input: unknown[]) => DocumentFragment;
    vi.spyOn(DOMPurify, 'sanitize').mockImplementation(((...input: unknown[]) => {
      const output = sanitize(...input);
      sanitized.push(output.cloneNode(true));
      return output;
    }) as unknown as typeof DOMPurify.sanitize);
    const { graphicsRef, root } = await mount(drawing);
    expect(sanitized).not.toEqual([]);
    const expected = sanitisedGeometry((sanitized[0] as DocumentFragment).firstElementChild!);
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

/*
 * The pointer and the overlay on the small fixture board, drawn by `pcbSvgWithElectrical` at board (x, y) mm → user
 * (50 + 10x, 40 − 10y). Each case is one CodeRabbit finding on #3889.
 */
describe('SVG inspect pointer and overlay on a fixture board (charter W5 review)', () => {
  const pad = electricalPadIdSchema.parse('pad:u1.1');

  const mountBoard = async (
    text: string,
    hash = 'board-1',
  ): Promise<{
    graphicsRef: Graphics;
    root: ShadowRoot;
    redraw: (next: string, nextHash: string) => Promise<void>;
  }> => {
    const graphicsRef = createActor(
      graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
      { input: {} },
    ).start();
    graphics = graphicsRef;
    const view = (content: string) => (
      <div style={{ width: 600, height: 700 }}>
        <GraphicsProvider graphicsRef={graphicsRef}>
          <SvgViewer artifact={{ mimeType: 'image/svg+xml', content }} enableGrid={false} enableAxes={false} />
        </GraphicsProvider>
      </div>
    );
    const show = (content: string, contentHash: string) => {
      graphicsRef.send({
        type: 'updateArtifact',
        artifact: { mimeType: 'image/svg+xml', content },
        hash: contentHash,
        sourceFile,
      });
    };
    const content = pcbSvgWithElectrical(text);
    show(content, hash);
    const rendered = render(view(content));
    const host = await screen.findByTestId('svg-viewer-host');
    await vi.waitFor(() => {
      expect(host.shadowRoot?.querySelector('[data-slot="inspect"]')).not.toBeNull();
      expect(boardUnit(graphicsRef)?.manifest?.geometryHash).toBe(hash);
    });
    return {
      graphicsRef,
      root: host.shadowRoot!,
      async redraw(next, nextHash) {
        const nextContent = pcbSvgWithElectrical(next);
        act(() => {
          show(nextContent, nextHash);
        });
        rendered.rerender(view(nextContent));
        await vi.waitFor(() => {
          expect(boardUnit(graphicsRef)?.manifest?.geometryHash).toBe(nextHash);
        });
      },
    };
  };

  const boardUnit = (graphicsRef: Graphics) =>
    graphicsRef.getSnapshot().context.modelInteractionRef.getSnapshot().context.unitsById[unitId];

  /** The page point of board point `[x, y]` mm, nudged by `dx` CSS pixels. */
  const clientAt = (root: ShadowRoot, [x, y]: readonly [number, number], dx = 0): { x: number; y: number } => {
    const geometry = root.querySelector<SVGGElement>('[data-slot="geometry"]')!;
    const client = new DOMPoint(50 + 10 * x, 40 - 10 * y).matrixTransform(geometry.getScreenCTM()!);
    return { x: client.x + dx, y: client.y };
  };

  const clickAt = async (point: { x: number; y: number }): Promise<void> => {
    await commands.svgMouse('move', point);
    await commands.svgMouse('down');
    await commands.svgMouse('up');
  };

  it('steps to the next object on a second click at the same spot, and clears the selection after the last', async () => {
    const { graphicsRef, root } = await mountBoard(electricalDocumentText());
    // Two spots of U1's pad, 0.8 mm apart, each over the pad and U1's body.
    const [left, right] = [clientAt(root, [-1.4, -0.4]), clientAt(root, [-0.6, -0.4])];

    await clickAt(left);
    await vi.waitFor(() => {
      expect(boardUnit(graphicsRef)?.selectedFeatureId).toBe(pad);
    });
    // Elsewhere on the selected pad: a click on what is selected clears it, and does not step.
    await clickAt(right);
    await vi.waitFor(() => {
      expect(boardUnit(graphicsRef)).toMatchObject({ selectedComponentIds: [], selectedFeatureId: undefined });
    });
    await clickAt(right);
    await vi.waitFor(() => {
      expect(boardUnit(graphicsRef)?.selectedFeatureId).toBe(pad);
    });
    // At that spot again: the next object, U1's body.
    await commands.svgMouse('down');
    await commands.svgMouse('up');
    await vi.waitFor(() => {
      expect(boardUnit(graphicsRef)).toMatchObject({
        selectedComponentIds: ['component:u1'],
        selectedFeatureId: undefined,
      });
    });
    // Nothing is left under it.
    await commands.svgMouse('down');
    await commands.svgMouse('up');
    await vi.waitFor(() => {
      expect(boardUnit(graphicsRef)).toMatchObject({ selectedComponentIds: [], selectedFeatureId: undefined });
    });
  });

  it('selects nothing at the release of a press that travelled past the slop and came back', async () => {
    const { graphicsRef, root } = await mountBoard(electricalDocumentText());
    const start = clientAt(root, [-1, -0.2]);
    await commands.svgMouse('move', start);
    await commands.svgMouse('down');
    await commands.svgMouse('move', { x: start.x + 40, y: start.y });
    await commands.svgMouse('move', { x: start.x + 2, y: start.y });
    await commands.svgMouse('up');
    // The handlers run before the release resolves; a click that followed would select the pad here.
    expect(boardUnit(graphicsRef)).toMatchObject({ selectedComponentIds: [], selectedFeatureId: undefined });

    // A still press there is a click.
    await clickAt(clientAt(root, [-1, -0.2]));
    await vi.waitFor(() => {
      expect(boardUnit(graphicsRef)?.selectedFeatureId).toBe(pad);
    });
  });

  it('hovers the same pad again after a new drawing of the file cleared the hover', async () => {
    const { graphicsRef, root, redraw } = await mountBoard(electricalDocumentText());
    await commands.svgMouse('move', clientAt(root, [-1.2, -0.3]));
    await vi.waitFor(() => {
      expect(boardUnit(graphicsRef)?.hoveredFeatureId).toBe(pad);
    });

    await redraw(
      electricalDocumentText({ nets: [electricalDocumentFixture.nets[0], { id: 'net:~1', name: 'U1.2 (revised)' }] }),
      'board-2',
    );
    // The new drawing's reconciliation leaves nothing hovered.
    act(() => {
      graphicsRef.send({ type: 'setHoveredModelComponent', unitId, componentId: undefined, source: 'viewer' });
    });
    expect(boardUnit(graphicsRef)?.hoveredFeatureId).toBeUndefined();

    await commands.svgMouse('move', clientAt(root, [-1.2, -0.3], 1));
    await vi.waitFor(() => {
      expect(boardUnit(graphicsRef)?.hoveredFeatureId).toBe(pad);
    });
  });

  it('hovers the same pad again once Measure is turned on and off with the pointer held still', async () => {
    const { graphicsRef, root } = await mountBoard(electricalDocumentText());
    const over = clientAt(root, [-1.2, -0.3]);
    await commands.svgMouse('move', over);
    await vi.waitFor(() => {
      expect(boardUnit(graphicsRef)?.hoveredFeatureId).toBe(pad);
    });
    // Measure takes the pointer and clears the hover; turning it off again hands the pointer back, unmoved.
    act(() => {
      graphicsRef.send({ type: 'setMeasureActive', payload: true });
    });
    expect(boardUnit(graphicsRef)?.hoveredFeatureId).toBeUndefined();
    act(() => {
      graphicsRef.send({ type: 'setMeasureActive', payload: false });
    });
    expect(graphicsRef.getSnapshot().context.isMeasureActive).toBe(false);

    // A move within the same pad hovers it again.
    await commands.svgMouse('move', { x: over.x + 1, y: over.y });
    await vi.waitFor(() => {
      expect(boardUnit(graphicsRef)?.hoveredFeatureId).toBe(pad);
    });
  });

  it('selects nothing at the release of a press made before Measure took the pointer', async () => {
    const { graphicsRef, root } = await mountBoard(electricalDocumentText());
    await commands.svgMouse('move', clientAt(root, [-1, -0.2]));
    await commands.svgMouse('down');
    act(() => {
      graphicsRef.send({ type: 'setMeasureActive', payload: true });
    });
    await commands.svgMouse('up');
    // The handlers run before the release resolves; an inspect click would have selected the pad here.
    expect(boardUnit(graphicsRef)).toMatchObject({ selectedComponentIds: [], selectedFeatureId: undefined });
    expect(graphicsRef.getSnapshot().context.svgMeasurement).toBeUndefined();
  });

  it('finds no part of another board under the pointer', async () => {
    const { graphicsRef, root } = await mountBoard(twoBoardElectricalDocumentText());
    await commands.svgMouse('move', clientAt(root, [-1.2, -0.3]));
    await vi.waitFor(() => {
      expect(boardUnit(graphicsRef)?.hoveredComponentId).toBe('component:u1');
    });
    // The second board's U2 covers the origin; the first board, the one drawn, has nothing there.
    await commands.svgMouse('move', clientAt(root, [0.5, -0.5]));
    await vi.waitFor(() => {
      expect(boardUnit(graphicsRef)?.hoveredComponentId).toBeUndefined();
    });
  });

  it("highlights only the drawn board's copper of a net", async () => {
    const { graphicsRef, root } = await mountBoard(twoBoardElectricalDocumentText());
    act(() => {
      graphicsRef.send({ type: 'setHighlightedModelNets', unitId, netIds: [electricalNetIdSchema.parse('net:GND')] });
    });
    await vi.waitFor(() => {
      expect(root.querySelector('[data-slot="inspect-highlight"]')).not.toBeNull();
    });
    const drawn = [...root.querySelectorAll<SVGGElement>('[data-slot="inspect-highlight"] [data-inspect-shape]')].map(
      (shape) => shape.dataset['inspectShape'],
    );
    expect(drawn.toSorted((left = '', right = '') => left.localeCompare(right))).toEqual([
      'pad:u1.1',
      'pour:0',
      'trace:0',
      'via:0',
    ]);
  });

  it('outlines a rounded rect pad along its rounded corners, as it is rotated', async () => {
    const [u1Pad, ...pads] = electricalDocumentFixture.pads;
    const { graphicsRef, root } = await mountBoard(
      electricalDocumentText({
        pads: [{ ...u1Pad, shape: { type: 'rect', at: [-1, 0], size: [1, 1], rotation: 30, radius: 0.4 } }, ...pads],
      }),
    );
    act(() => {
      graphicsRef.send({ type: 'selectModelFeature', unitId, featureId: pad });
    });
    const outline = await vi.waitFor(() => {
      const path = root.querySelector<SVGPathElement>('[data-slot="inspect-selection"] [data-inspect-shape] path');
      expect(path).not.toBeNull();
      return path!;
    });
    // The outline is in board millimetres. A corner of the square is outside it; the pad's centre and the middle of
    // each side are inside.
    const angle = (30 * Math.PI) / 180;
    const local = (x: number, y: number): DOMPoint =>
      new DOMPoint(-1 + x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle));
    expect(outline.isPointInFill(local(0.47, 0.47))).toBe(false);
    expect(outline.isPointInFill(local(-0.47, -0.47))).toBe(false);
    expect(outline.isPointInFill(local(0, 0))).toBe(true);
    expect(outline.isPointInFill(local(0.47, 0))).toBe(true);
    expect(outline.isPointInFill(local(0, -0.47))).toBe(true);
  });
});
