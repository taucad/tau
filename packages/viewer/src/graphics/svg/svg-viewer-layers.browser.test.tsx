import '#test/browser.css';
import { act, cleanup, render, screen } from '@testing-library/react';
import { createActor } from 'xstate';
import type { Actor } from 'xstate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { admitElectrical, createElectricalHitIndex, electricalLayerIdSchema } from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { BoardFlipControl, BoardLayerChip } from '#cad/board-layer-control.jsx';
import { SvgViewer } from '#graphics/svg/svg-viewer.jsx';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { graphicsMachine, selectSvgVisibleLayers } from '#machines/graphics.machine.js';
import drawing from '#graphics/svg/fixtures/pcb-electrical.svg?raw';

type MouseOptions = { x?: number; y?: number; button?: 'left' | 'right'; deltaY?: number; pinch?: boolean };

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    svgMouse(action: 'move' | 'down' | 'up' | 'wheel', options?: MouseOptions): Promise<void>;
  }
}

/*
 * The layer view of a real board drawing (electronics viewer charter W9): the JST programmer's top side as the PCB
 * producer draws it. The element counts per layer are the producer's layer-count fixture for this view
 * (`jst-layer-counts.json`, view `top`).
 */
const producerCounts: Readonly<Record<string, number>> = {
  'layer:drill': 129,
  'layer:edge': 2,
  'layer:through': 125,
  'layer:top': 1290,
  'layer:top-mask': 1,
  'layer:top-silkscreen': 211,
};

/** The same board with five trace segments moved to bottom copper, so a second copper layer is drawn. */
const twoCopperDrawing = (() => {
  let moved = 0;
  return drawing.replaceAll('data-tau-layer="layer:top" class="pcb-soldermask"', (match) => {
    moved += 1;
    return moved <= 5 ? 'data-tau-layer="layer:bottom" class="pcb-soldermask"' : match;
  });
})();

/**
 * The bottom view as the producer draws it: the drawing mirrored left to right inside the root, with the mirror in its
 * declared matrix (x' = 800 - x).
 */
const bottomDrawing = (): string => {
  const rootEnd = drawing.indexOf('>') + 1;
  const blockEnd = drawing.indexOf('</metadata>') + '</metadata>'.length;
  const root = drawing
    .slice(0, rootEnd)
    .replace('data-tau-side="top"', 'data-tau-side="bottom"')
    .replace(
      /data-real-to-screen-transform="matrix\(([^,]+),([^,]+),([^,]+),([^,]+),([^,]+),([^)]+)\)"/u,
      (...[, a, b, c, d, translateX, translateY]: string[]) =>
        `data-real-to-screen-transform="matrix(${-Number(a)},${b},${-Number(c)},${d},${800 - Number(translateX)},${translateY})"`,
    );
  return `${root}${drawing.slice(rootEnd, blockEnd)}<g transform="matrix(-1 0 0 1 800 0)">${drawing.slice(blockEnd, drawing.lastIndexOf('</svg>'))}</g></svg>`;
};

const documentOf = (svg: string): TauElectricalPayload => {
  const text = /<metadata [^>]*>([^<]*)<\/metadata>/u.exec(svg)![1]!;
  const outcome = admitElectrical(text);
  if (outcome.status !== 'admitted') {
    throw new Error('The fixture document is not admitted');
  }
  return outcome.payload;
};

type Graphics = Actor<typeof graphicsMachine>;

/** A layer id as the electrical document writes it. */
const layerId = (text: string) => electricalLayerIdSchema.parse(text);

const topLayer = layerId('layer:top');

const running: Graphics[] = [];

const mount = async (content: string, onFlip = vi.fn()) => {
  await page.viewport(1280, 900);
  const graphics = createActor(graphicsMachine, { input: {} }).start();
  running.push(graphics);
  const artifact = { mimeType: 'image/svg+xml', content } as const;
  graphics.send({ type: 'updateArtifact', artifact, hash: 'pcb' });
  const ui = (svg: string) => (
    <TooltipProvider>
      <GraphicsProvider graphicsRef={graphics}>
        <div style={{ position: 'absolute', left: 20, top: 20, width: 480, height: 760 }}>
          <SvgViewer artifact={{ mimeType: 'image/svg+xml', content: svg }} enableGrid={false} enableAxes={false} />
        </div>
        <div style={{ position: 'absolute', left: 520, top: 20, display: 'flex' }}>
          <BoardLayerChip />
          <BoardFlipControl onFlip={onFlip} />
        </div>
      </GraphicsProvider>
    </TooltipProvider>
  );
  const view = render(ui(content));
  const host = await screen.findByTestId('svg-viewer-host');
  await vi.waitFor(() => {
    expect(graphics.getSnapshot().context.svgLayers?.layers.length).toBeGreaterThan(0);
  });
  const shadow = host.shadowRoot!;
  /** Each layer's drawn elements the browser does not display. */
  const hiddenCounts = (): Record<string, number> => {
    const counts: Record<string, number> = {};
    for (const element of shadow.querySelectorAll<SVGElement>('[data-tau-layer]:not(g)')) {
      if (getComputedStyle(element).display === 'none') {
        const id = element.dataset['tauLayer']!;
        counts[id] = (counts[id] ?? 0) + 1;
      }
    }
    return counts;
  };
  const redraw = (svg: string): void => {
    graphics.send({ type: 'updateArtifact', artifact: { mimeType: 'image/svg+xml', content: svg }, hash: 'pcb-2' });
    view.rerender(ui(svg));
  };
  return { graphics, shadow, hiddenCounts, redraw, onFlip };
};

const setView = (graphics: Graphics, view: Parameters<typeof selectSvgVisibleLayers>[0]['context']['svgLayerView']) => {
  act(() => {
    graphics.send({ type: 'setSvgLayerView', view });
  });
};

afterEach(() => {
  cleanup();
  for (const graphics of running.splice(0)) {
    graphics.stop();
  }
});

describe('SVG viewer layers in Chromium (charter W9)', () => {
  it.each(Object.entries(producerCounts))(
    'hides exactly the %s elements, as many as the producer drew, and takes the layer out of hit testing',
    async (layer, count) => {
      const { graphics, hiddenCounts } = await mount(drawing);
      expect(hiddenCounts()).toEqual({});
      setView(graphics, { hidden: [layerId(layer)], dim: false });
      await vi.waitFor(() => {
        expect(hiddenCounts()).toEqual({ [layer]: count });
      });
      expect(selectSvgVisibleLayers(graphics.getSnapshot())).not.toContain(layer);
      expect(selectSvgVisibleLayers(graphics.getSnapshot())).toHaveLength(Object.keys(producerCounts).length - 1);
    },
  );

  it('hit tests only the shown copper', async () => {
    const { graphics } = await mount(drawing);
    const payload = documentOf(drawing);
    const index = createElectricalHitIndex(payload, {});
    const pad = payload.pads.find(({ shape }) => shape.type !== 'unknown')!;
    const { at } = pad.shape as { at: readonly [number, number] };
    const hits = () =>
      index.hitTest(at, {
        side: 'top',
        visibleLayers: selectSvgVisibleLayers(graphics.getSnapshot()),
      });
    expect(hits().map(({ id }) => id)).toContain(pad.id);
    setView(graphics, { hidden: [layerId('layer:top'), layerId('layer:through')], dim: false });
    expect(hits()).toEqual([]);
  });

  it('dims every other copper layer to the dim token, paints the active one above, and puts the order back', async () => {
    const { graphics, shadow } = await mount(twoCopperDrawing);
    const geometry = shadow.querySelector('[data-slot=geometry]')!;
    const order = () => [...geometry.querySelectorAll('[data-tau-layer]')];
    const before = order();
    const opacityOf = (layer: string) =>
      getComputedStyle(geometry.querySelector(`[data-tau-layer="${layer}"]:not(g)`)!).opacity;

    setView(graphics, { hidden: [], active: layerId('layer:bottom'), dim: true });
    await vi.waitFor(() => {
      expect(opacityOf('layer:top')).toBe(
        getComputedStyle(document.documentElement).getPropertyValue('--opacity-dimmed').trim(),
      );
    });
    expect(opacityOf('layer:top')).toBe('0.25');
    expect(opacityOf('layer:bottom')).toBe('1');
    // Silkscreen and mask are not copper: they keep their opacity.
    expect(opacityOf('layer:top-silkscreen')).toBe('1');
    const lastFive = [...geometry.querySelectorAll<SVGElement>(':scope > *')]
      .slice(-5)
      .map((element) => element.dataset['tauLayer']);
    expect(lastFive).toEqual(Array.from({ length: 5 }, () => 'layer:bottom'));

    setView(graphics, { hidden: [], active: layerId('layer:bottom'), dim: false });
    await vi.waitFor(() => {
      expect(order()).toEqual(before);
    });
    expect(opacityOf('layer:top')).toBe('1');
  });

  it('steps the active layer from the bar’s chip, labelled and with the drawn colour', async () => {
    const { graphics } = await mount(twoCopperDrawing);
    const chip = page.getByRole('group', { name: 'Active layer' });
    await expect.element(chip).toHaveTextContent('Top copper');
    await expect.element(page.getByRole('button', { name: 'Previous copper layer' })).toBeDisabled();
    await page.getByRole('button', { name: 'Next copper layer' }).click();
    await expect.element(chip).toHaveTextContent('Bottom copper');
    expect(graphics.getSnapshot().context.svgLayerView.active).toBe('layer:bottom');
    const swatch = chip.element().querySelector<HTMLElement>('[data-slot=board-layer-swatch]')!;
    // The bottom traces are drawn as strokes; the swatch shows the stroke the drawing paints them with.
    expect(getComputedStyle(swatch).backgroundColor).toBe('rgb(69, 110, 67)');
  });

  it('flips through the host, redraws the other side, keeps the pane’s layers and the board coordinates hold', async () => {
    const { graphics, shadow, hiddenCounts, redraw, onFlip } = await mount(drawing);
    setView(graphics, { hidden: [layerId('layer:top-silkscreen')], dim: false });
    const flip = page.getByRole('button', { name: 'Flip board' });
    await expect.element(flip).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(flip);
    expect(onFlip).toHaveBeenCalledOnce();

    // The host sets the board-side option; the kernel's next picture is the bottom view.
    const payload = documentOf(drawing);
    const pad = payload.pads.find(({ shape, layers }) => shape.type === 'rect' && layers.includes(topLayer))!;
    const { at } = pad.shape as { at: readonly [number, number] };
    let currentMatrix = /data-real-to-screen-transform="([^"]+)"/u.exec(drawing)![1]!;
    const readAt = async (): Promise<readonly [number, number]> => {
      const svg = shadow.querySelector('svg')!;
      const [a, b, c, d, translateX, translateY] = /matrix\(([^)]+)\)/u
        .exec(currentMatrix)![1]!
        .split(',')
        .map(Number) as [number, number, number, number, number, number];
      const user = new DOMPoint(a * at[0] + c * at[1] + translateX, b * at[0] + d * at[1] + translateY).matrixTransform(
        svg.querySelector<SVGGElement>('[data-slot=geometry]')!.getScreenCTM()!,
      );
      await commands.svgMouse('move', { x: user.x, y: user.y });
      return vi.waitFor(() => {
        const pointer = graphics.getSnapshot().context.svgPointer;
        expect(pointer?.isOver).toBe(true);
        return [pointer!.point[0] * 1000, pointer!.point[1] * 1000] as const;
      });
    };
    const top = await readAt();
    const bottom = bottomDrawing();
    currentMatrix = /data-real-to-screen-transform="([^"]+)"/u.exec(bottom)![1]!;
    act(() => {
      redraw(bottom);
    });
    await vi.waitFor(() => {
      expect(graphics.getSnapshot().context.svgLayers?.side).toBe('bottom');
    });
    await expect.element(flip).toHaveAttribute('aria-pressed', 'true');
    const flipped = await readAt();
    for (const [read, side] of [
      [top, 'top'],
      [flipped, 'bottom'],
    ] as const) {
      expect(Math.abs(read[0] - at[0]), `board x error, mm (${side})`).toBeLessThan(0.01);
      expect(Math.abs(read[1] - at[1]), `board y error, mm (${side})`).toBeLessThan(0.01);
    }
    // The pane's choice outlives the redraw.
    await vi.waitFor(() => {
      expect(hiddenCounts()).toEqual({ 'layer:top-silkscreen': producerCounts['layer:top-silkscreen'] });
    });
    await commands.svgMouse('move', { x: 1200, y: 880 });
  });
});
