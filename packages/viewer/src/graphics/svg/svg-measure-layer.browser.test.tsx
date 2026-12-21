import '#test/browser.css';
import { act, cleanup, render, screen } from '@testing-library/react';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands, page, userEvent } from 'vitest/browser';
import { KeyboardProvider } from '@taucad/ui/components/keyboard';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { ViewerControls } from '#cad/viewer-controls.jsx';
import { svgBoardPointAt } from '#graphics/svg/svg-inspect-layer.jsx';
import { SvgViewer } from '#graphics/svg/svg-viewer.jsx';
import {
  electricalDocumentText,
  pcbSvgWithElectrical,
  twoBoardElectricalDocumentText,
} from '#graphics/metadata/electrical-manifest.test-utils.js';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { graphicsMachine } from '#machines/graphics.machine.js';
import drawing from '#graphics/svg/fixtures/pcb-electrical.svg?raw';

type MouseOptions = { x?: number; y?: number; button?: 'left' | 'right'; deltaY?: number; pinch?: boolean };

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    svgMouse(action: 'move' | 'down' | 'up' | 'wheel', options?: MouseOptions): Promise<void>;
  }
}

/*
 * Measure on the JST programmer board's PCB view (electronics viewer charter W8), driven by the real mouse and keys:
 * M turns it on, two clicks near two pad centres snap to them, and the bar reads the distance with Δx and Δy. The pads
 * are `pcb_smtpad_0` (D_VBUS pin 1) at (-10.7, 7) mm and `pcb_smtpad_22` (C_ADC pin 1) at (7, 5.99) mm in the board's
 * circuit JSON (the tscircuit plugin's `fixtures/electrical-model/jst-programmer.json`). The bottom view is the
 * producer's mirror of the same drawing.
 */

type Graphics = Actor<typeof graphicsMachine>;

const sourceFile = 'board.tsx';
const unitId = `file:${sourceFile}`;
const first = [-10.7, 7] as const;
const second = [7, 5.99] as const;
const circuitJsonDistance = Math.hypot(second[0] - first[0], second[1] - first[1]);

/** The bottom view as the producer draws it: the drawing mirrored inside the root, the mirror in its matrix. */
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

/** A drawing whose root declares no board frame: the same picture, no transform. */
const framelessDrawing = (): string => drawing.replace(/ data-real-to-screen-transform="[^"]+"/u, '');

/** The drawing the current test shows. */
let currentDrawing = drawing;
let graphics: Graphics | undefined;
afterEach(async () => {
  await commands.svgMouse('move', { x: 1200, y: 5 });
  cleanup();
  graphics?.stop();
  graphics = undefined;
});

const mount = async (
  content: string,
): Promise<{ graphicsRef: Graphics; root: ShadowRoot; redraw: (next: string) => Promise<void> }> => {
  // Desktop width, so the bar has Measure and the whole frame is on the page.
  await page.viewport(1280, 800);
  const graphicsRef = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input: {} },
  ).start();
  graphics = graphicsRef;
  graphicsRef.send({ type: 'updateArtifact', artifact: { mimeType: 'image/svg+xml', content }, hash: 'h', sourceFile });
  const view = (shown: string) => (
    <KeyboardProvider>
      <TooltipProvider>
        <GraphicsProvider graphicsRef={graphicsRef}>
          <div
            data-viewer-frame=''
            data-testid='frame'
            style={{ position: 'absolute', left: 0, top: 0, width: 1000, height: 760 }}
          >
            <div style={{ position: 'absolute', left: 200, top: 0, width: 600, height: 700 }}>
              <SvgViewer artifact={{ mimeType: 'image/svg+xml', content: shown }} enableGrid={false} enableAxes />
            </div>
            <div
              style={{ position: 'absolute', left: 0, right: 0, bottom: 0, display: 'flex', justifyContent: 'center' }}
            >
              <ViewerControls />
            </div>
          </div>
        </GraphicsProvider>
      </TooltipProvider>
    </KeyboardProvider>
  );
  const rendered = render(view(content));
  const host = await screen.findByTestId('svg-viewer-host');
  await vi.waitFor(() => {
    expect(host.shadowRoot?.querySelector('[data-slot="geometry"] *')).not.toBeNull();
  });
  return {
    graphicsRef,
    root: host.shadowRoot!,
    async redraw(next) {
      act(() => {
        graphicsRef.send({
          type: 'updateArtifact',
          artifact: { mimeType: 'image/svg+xml', content: next },
          hash: 'h2',
          sourceFile,
        });
      });
      rendered.rerender(view(next));
      await vi.waitFor(() => {
        expect(host.shadowRoot?.querySelector('[data-slot="geometry"]')?.innerHTML).toContain('data-redrawn');
      });
    },
  };
};

/** The client point of a board point, in millimetres, through the drawing's declared matrix and its screen CTM. */
const clientPointOf = (root: ShadowRoot, [x, y]: readonly [number, number]): { x: number; y: number } => {
  const svg = root.querySelector('svg')!;
  const matrix = new DOMMatrix(
    /data-real-to-screen-transform="matrix\(([^)]+)\)"/u.exec(currentDrawing)![1]!.split(',').map(Number),
  );
  const geometry = svg.querySelector<SVGGElement>('[data-slot="geometry"]')!;
  const client = new DOMPoint(x, y).matrixTransform(matrix).matrixTransform(geometry.getScreenCTM()!);
  return { x: client.x, y: client.y };
};

const unitOf = (graphicsRef: Graphics) =>
  graphicsRef.getSnapshot().context.modelInteractionRef.getSnapshot().context.unitsById[unitId];

const click = async (at: { x: number; y: number }): Promise<void> => {
  await commands.svgMouse('move', at);
  await commands.svgMouse('down');
  await commands.svgMouse('up');
};

const statusText = (): string =>
  document.querySelector('[data-slot="svg-measure-readout"] [role="status"]')?.textContent ?? '';

describe('SVG measure layer in Chromium (charter W8)', () => {
  it.each(['top', 'bottom'] as const)(
    'measures between two pad centres with snapping, in mm and mil, and Escape cancels (%s view)',
    async (side) => {
      currentDrawing = side === 'top' ? drawing : bottomDrawing();
      const { graphicsRef, root } = await mount(currentDrawing);
      await vi.waitFor(() => {
        expect(graphicsRef.getSnapshot().context.svgBoard).toBeDefined();
      });
      // Three CSS pixels below each pad's centre (away from C_ADC's nearest via), so only snapping puts the points on the
      // centres.
      const nudge = (point: { x: number; y: number }) => ({ x: point.x, y: point.y + 3 });
      const firstPad = nudge(clientPointOf(root, first));
      const secondPad = nudge(clientPointOf(root, second));

      // M, with the pointer over the viewer, turns Measure on; the bar shows its row.
      await commands.svgMouse('move', firstPad);
      await userEvent.keyboard('m');
      await vi.waitFor(() => {
        expect(graphicsRef.getSnapshot().context.isMeasureActive).toBe(true);
      });
      expect(root.querySelector<HTMLElement>('[data-slot="measure-surface"]')?.dataset['measuring']).toBe('true');
      expect(statusText()).toBe('Click the first point.');

      // Hovering snaps: a ring marks the pad's centre.
      await commands.svgMouse('move', { x: firstPad.x + 1, y: firstPad.y });
      await vi.waitFor(() => {
        expect(root.querySelector('[data-slot="measure-snap"]')).not.toBeNull();
      });

      await click(firstPad);
      await vi.waitFor(() => {
        expect(graphicsRef.getSnapshot().context.svgMeasurement?.start).toEqual({
          point: [first[0] / 1000, first[1] / 1000],
          snap: 'D_VBUS pin 1',
        });
      });
      // While measuring, the click placed a point and selected nothing (W5's inspect stays out of the way).
      expect(unitOf(graphicsRef)?.selectedComponentIds ?? []).toEqual([]);
      expect(statusText()).toBe('First point placed at D_VBUS pin 1. Click the second point.');

      await click(secondPad);
      await vi.waitFor(() => {
        expect(graphicsRef.getSnapshot().context.svgMeasurement?.end?.snap).toBe('C_ADC pin 1');
      });
      const measured = graphicsRef.getSnapshot().context.svgMeasurement!;
      const [startX, startY] = measured.start.point;
      const [endX, endY] = measured.end!.point;
      const distanceMm = Math.hypot(endX - startX, endY - startY) * 1000;
      const errorMicrometres = Math.abs(distanceMm - circuitJsonDistance) * 1000;
      // Measured 2026-12-19 (Chromium): 0 µm on both sides; the limit is 1 µm.
      console.info(
        `W8 measure (${side}): ${distanceMm} mm, circuit JSON ${circuitJsonDistance} mm, error ${errorMicrometres} µm`,
      );
      expect(errorMicrometres, `distance error, µm (${side})`).toBeLessThan(1);
      expect((endX - startX) * 1000).toBeCloseTo(17.7, 9);
      expect((endY - startY) * 1000).toBeCloseTo(-1.01, 9);
      expect(unitOf(graphicsRef)?.selectedComponentIds ?? []).toEqual([]);
      expect(statusText()).toBe(
        `Distance ${circuitJsonDistance.toFixed(3)} mm from D_VBUS pin 1 to C_ADC pin 1: \u0394x 17.700, \u0394y \u22121.010 mm.`,
      );
      expect(root.querySelector('[data-slot="measure-result"] [data-slot="measure-label"]')?.textContent).toBe(
        `${circuitJsonDistance.toFixed(3)} mm`,
      );
      // The line's ends sit on the pads' centres on screen.
      const ends = [...root.querySelectorAll('[data-slot="measure-result"] [data-slot="measure-end"]')].map((end) => {
        const rect = end.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      for (const [index, centre] of [clientPointOf(root, first), clientPointOf(root, second)].entries()) {
        expect(Math.hypot(ends[index]!.x - centre.x, ends[index]!.y - centre.y), 'end offset, px').toBeLessThan(0.5);
      }

      act(() => {
        graphicsRef.send({ type: 'setGridUnit', payload: { unit: 'mil' } });
      });
      await vi.waitFor(() => {
        expect(statusText()).toContain('mil');
      });
      const [milDistance = Number.NaN] = [...statusText().matchAll(/\d+(?:\.\d+)?/gu)].map(([value]) => Number(value));
      expect(Math.abs(milDistance - circuitJsonDistance * 39.3701)).toBeLessThanOrEqual(0.05 + 1e-6);
      act(() => {
        graphicsRef.send({ type: 'setGridUnit', payload: { unit: 'mm' } });
      });

      // A third click starts a new measurement; Escape cancels its point, then clears nothing more of the tool's.
      await click(firstPad);
      await vi.waitFor(() => {
        expect(graphicsRef.getSnapshot().context.svgMeasurement?.end).toBeUndefined();
      });
      await commands.svgMouse('move', { x: firstPad.x + 40, y: firstPad.y + 40 });
      expect(root.querySelector('[data-slot="measure-preview"]')).not.toBeNull();
      await userEvent.keyboard('{Escape}');
      await vi.waitFor(() => {
        expect(graphicsRef.getSnapshot().context.svgMeasurement).toBeUndefined();
      });
      expect(screen.getByText('Point cancelled')).toBeTruthy();
      expect(
        root.querySelector('[data-slot="measure-preview"], [data-slot="measure-result"], [data-slot="measure-end"]'),
      ).toBeNull();

      // Measure off: a click inspects again and selects the pad's part.
      await userEvent.keyboard('m');
      await vi.waitFor(() => {
        expect(graphicsRef.getSnapshot().context.isMeasureActive).toBe(false);
      });
      await click(clientPointOf(root, first));
      await vi.waitFor(() => {
        expect(unitOf(graphicsRef)?.selectedComponentIds).toEqual(['component:d-vbus']);
      });
    },
  );

  it('keeps Measure off for a drawing that declares no board frame', async () => {
    currentDrawing = framelessDrawing();
    const { graphicsRef, root } = await mount(currentDrawing);
    await commands.svgMouse('move', { x: 500, y: 350 });
    await userEvent.keyboard('m');
    expect(graphicsRef.getSnapshot().context.isMeasureActive).toBe(false);
    expect(screen.queryByRole('button', { name: 'Measure' })).toBeNull();
    expect(root.querySelector('[data-slot="measure-surface"]')).toBeNull();
  });
});

describe('SVG measure pointer on a fixture board (charter W8 review)', () => {
  /** U1 pin 1's centre on the fixture board (`electrical-manifest.test-utils`), in millimetres. */
  const u1Pad = [-1, 0] as const;
  /** U2 pin 1's centre on the fixture's second board. */
  const u2Pad = [7, -7] as const;

  const measureOn = async (content: string) => {
    currentDrawing = content;
    const mounted = await mount(content);
    act(() => {
      mounted.graphicsRef.send({ type: 'setMeasureActive', payload: true });
    });
    await vi.waitFor(() => {
      expect(mounted.root.querySelector<HTMLElement>('[data-slot="measure-surface"]')?.dataset['measuring']).toBe(
        'true',
      );
    });
    return mounted;
  };

  /** Whether hovering three CSS pixels beside a board point shows the snap ring. */
  const snapsNear = async (root: ShadowRoot, point: readonly [number, number]): Promise<boolean> => {
    const client = clientPointOf(root, point);
    await commands.svgMouse('move', { x: client.x + 3, y: client.y });
    await commands.svgMouse('move', { x: client.x + 2, y: client.y });
    return root.querySelector('[data-slot="measure-snap"]') !== null;
  };

  it('places no point at the release of a press that travelled past the slop and came back', async () => {
    const { graphicsRef, root } = await measureOn(pcbSvgWithElectrical(electricalDocumentText()));
    const start = clientPointOf(root, u1Pad);
    await commands.svgMouse('move', start);
    await commands.svgMouse('down');
    await commands.svgMouse('move', { x: start.x + 20, y: start.y });
    await commands.svgMouse('move', start);
    await commands.svgMouse('up');
    // The handlers run before the release resolves; a click would have placed the first point here.
    expect(graphicsRef.getSnapshot().context.svgMeasurement).toBeUndefined();

    // A still press is a click.
    await click(clientPointOf(root, u1Pad));
    await vi.waitFor(() => {
      expect(graphicsRef.getSnapshot().context.svgMeasurement?.start.snap).toBe('U1 pin 1');
    });
  });

  it('snaps only to the first board when the drawing names none, and to nothing when it names a board it lacks', async () => {
    const unnamed = pcbSvgWithElectrical(twoBoardElectricalDocumentText()).replace(' data-tau-board="board:0"', '');
    const first = await measureOn(unnamed);
    expect(await snapsNear(first.root, u1Pad)).toBe(true);
    // U2 is on the second board, which this drawing does not show.
    expect(await snapsNear(first.root, u2Pad)).toBe(false);
    cleanup();
    first.graphicsRef.stop();

    const unknown = pcbSvgWithElectrical(electricalDocumentText()).replace(
      'data-tau-board="board:0"',
      'data-tau-board="board:9"',
    );
    const second = await measureOn(unknown);
    expect(await snapsNear(second.root, u1Pad)).toBe(false);
  });

  it('places no point at a release that follows a new drawing replacing the one pressed', async () => {
    const content = pcbSvgWithElectrical(electricalDocumentText());
    const { graphicsRef, root, redraw } = await measureOn(content);
    const at = clientPointOf(root, u1Pad);
    await commands.svgMouse('move', at);
    await commands.svgMouse('down');
    await redraw(content.replace('<path class="pcb-trace"', '<path data-redrawn="" class="pcb-trace"'));
    expect(graphicsRef.getSnapshot().context.isMeasureActive).toBe(true);
    await commands.svgMouse('up');
    expect(graphicsRef.getSnapshot().context.svgMeasurement).toBeUndefined();

    await click(at);
    await vi.waitFor(() => {
      expect(graphicsRef.getSnapshot().context.svgMeasurement?.start.snap).toBe('U1 pin 1');
    });
  });

  it('maps a board offset to CSS pixels through the whole screen transform, stretched or mirrored', () => {
    const at = (matrix: readonly number[]) =>
      svgBoardPointAt(
        // eslint-disable-next-line @typescript-eslint/naming-convention -- The DOM method a geometry group offers.
        { getScreenCTM: () => new DOMMatrix([...matrix]) },
        { clientX: 10, clientY: 10, screenToReal: [1, 0, 0, 1, 0, 0] },
      )?.pixelsPerMillimeter;
    const near = (actual: readonly number[] | undefined, expected: readonly number[]) => {
      expect(actual).toHaveLength(expected.length);
      for (const [index, value] of expected.entries()) {
        expect(actual![index]).toBeCloseTo(value, 9);
      }
    };
    near(at([1, 0, 0, 2, 0, 0]), [1, 0, 0, 2]);
    near(at([-3, 0, 0, 3, 5, 7]), [-3, 0, 0, 3]);
    near(at([0, 2, -2, 0, 0, 0]), [0, 2, -2, 0]);
  });
});
