import '#test/browser.css';
import { act, cleanup, render, screen } from '@testing-library/react';
import { createActor } from 'xstate';
import type { ActorRefFrom } from 'xstate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands, page } from 'vitest/browser';
import type { KnownArtifact } from '@taucad/runtime';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { BoardReadout } from '#cad/board-readout.jsx';
import { SvgViewer } from '#graphics/svg/svg-viewer.jsx';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { graphicsMachine } from '#machines/graphics.machine.js';

type MouseOptions = { x?: number; y?: number; button?: 'left' | 'right'; deltaY?: number; pinch?: boolean };

declare module 'vitest/internal/browser' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Augments the installed browser command registry.
  interface BrowserCommands {
    svgMouse(action: 'move' | 'down' | 'up' | 'wheel', options?: MouseOptions): Promise<void>;
  }
}

/*
 * A board drawn as the tscircuit PCB view draws the JST programmer: 26 x 42 mm centred on its origin, 800 px wide
 * with the converter's padding, the scale and translation the plugin declares, and an opaque surround and board. The
 * bottom view is the plugin's mirror: the drawing wrapped in `matrix(-1 0 0 1 800 0)` and the matrix's a, c and e
 * mirrored with it. One pad sits at board (5.25, -8.5) mm; a probe dot marks board (0, 0).
 */
const scale = 28.394;
const drawingWidth = 800;
const drawingHeight = 1283.668;
const originX = 402.484;
const originY = 641.834;
const padCentre = [5.25, -8.5] as const;
const padSize = [1.2, 0.8] as const;
const boardSize = [26, 42] as const;

const toUser = ([x, y]: readonly [number, number]): readonly [number, number] => [
  originX + x * scale,
  originY - y * scale,
];

const boardBody = (): string => {
  const [boardLeft, boardTop] = toUser([-boardSize[0] / 2, boardSize[1] / 2]);
  const [padLeft, padTop] = toUser([padCentre[0] - padSize[0] / 2, padCentre[1] + padSize[1] / 2]);
  return [
    // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Test fixture: the plugin's grey surround.
    `<rect x="0" y="0" width="${drawingWidth}" height="${drawingHeight}" fill="rgb(92, 94, 98)"/>`,
    // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Test fixture: an opaque green board.
    `<rect class="board" x="${boardLeft}" y="${boardTop}" width="${boardSize[0] * scale}" height="${boardSize[1] * scale}" fill="rgb(20, 80, 40)"/>`,
    // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Test fixture: a copper pad.
    `<rect class="pad" x="${padLeft}" y="${padTop}" width="${padSize[0] * scale}" height="${padSize[1] * scale}" fill="rgb(200, 150, 60)"/>`,
    // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Test fixture: the probe at board (0, 0).
    `<circle class="probe" cx="${originX}" cy="${originY}" r="0.5" fill="rgb(20, 80, 40)"/>`,
  ].join('');
};

const boardSvg = (side: 'top' | 'bottom'): Extract<KnownArtifact, { mimeType: 'image/svg+xml' }> => {
  const matrix =
    side === 'top' ? [scale, 0, 0, -scale, originX, originY] : [-scale, 0, 0, -scale, drawingWidth - originX, originY];
  const body = side === 'top' ? boardBody() : `<g transform="matrix(-1 0 0 1 ${drawingWidth} 0)">${boardBody()}</g>`;
  return {
    mimeType: 'image/svg+xml',
    content: `<svg xmlns="http://www.w3.org/2000/svg" width="${drawingWidth}" height="${drawingHeight}" viewBox="0 0 ${drawingWidth} ${drawingHeight}" data-real-to-screen-transform="matrix(${matrix.join(',')})" data-stroke-scaling="physical" data-tau-board-extent="-13 -21 13 21">${body}</svg>`,
  };
};

const paneLeft = 20;
const paneTop = 20;
const paneWidth = 480;
const paneHeight = 600;

type Graphics = ActorRefFrom<typeof graphicsMachine>;
type Board = { graphics: Graphics; root: ShadowRoot; centreOf: (selector: string) => { x: number; y: number } };

const mount = async (side: 'top' | 'bottom', enableGrid = false): Promise<Board> => {
  // Desktop width: the readout's menu is a menu, not a phone's drawer.
  await page.viewport(1280, 720);
  const graphics = createActor(graphicsMachine, { input: {} }).start();
  render(
    <TooltipProvider>
      <GraphicsProvider graphicsRef={graphics}>
        <div
          data-testid='pane'
          style={{ position: 'absolute', left: paneLeft, top: paneTop, width: paneWidth, height: paneHeight }}
        >
          <SvgViewer artifact={boardSvg(side)} enableGrid={enableGrid} />
        </div>
        <div style={{ position: 'absolute', left: paneLeft, top: paneTop + paneHeight + 20 }}>
          <BoardReadout />
        </div>
      </GraphicsProvider>
    </TooltipProvider>,
  );
  const host = await screen.findByTestId('svg-viewer-host');
  const root = await vi.waitFor(() => {
    const shadow = host.shadowRoot;
    if (!shadow?.querySelector('.pad')) {
      throw new Error('The board has not rendered');
    }
    return shadow;
  });
  expect(host.getBoundingClientRect()).toMatchObject({ width: paneWidth, height: paneHeight });
  await vi.waitFor(() => {
    expect(graphics.getSnapshot().context.svgBoard).toBeDefined();
  });
  const centreOf = (selector: string): { x: number; y: number } => {
    const rect = root.querySelector(selector)!.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  };
  return { graphics, root, centreOf };
};

/** Rests the real pointer on a page point and returns the board point graphics read there, in millimetres. */
const pointAt = async (graphics: Graphics, at: { x: number; y: number }): Promise<readonly [number, number]> => {
  await commands.svgMouse('move', at);
  return vi.waitFor(() => {
    const pointer = graphics.getSnapshot().context.svgPointer;
    expect(pointer?.isOver).toBe(true);
    const [x, y] = pointer!.point;
    return [x * 1000, y * 1000] as const;
  });
};

const readoutNumbers = (): number[] => {
  const text = screen.getByRole('group', { name: 'Board coordinates' }).querySelector('[data-pointer]')!.textContent;
  return [...text.replaceAll('\u2212', '-').matchAll(/-?\d+(?:\.\d+)?/g)].map(([value]) => Number(value));
};

afterEach(async () => {
  await commands.svgMouse('move', { x: 710, y: 710 });
  cleanup();
});

describe('SVG viewer board coordinates in Chromium', () => {
  it.each(['top', 'bottom'] as const)(
    'reads the pad centre in board millimetres and mils from the %s view',
    async (side) => {
      const { graphics, centreOf } = await mount(side);
      const [x, y] = await pointAt(graphics, centreOf('.pad'));
      // Measured on 2026-12-18 (Chromium, 1x): within 0.001 mm on both sides.
      expect(Math.abs(x - padCentre[0]), `board x error, mm (${side})`).toBeLessThan(0.01);
      expect(Math.abs(y - padCentre[1]), `board y error, mm (${side})`).toBeLessThan(0.01);
      await vi.waitFor(() => {
        expect(readoutNumbers().slice(0, 2)).toEqual([Number(x.toFixed(3)), Number(y.toFixed(3))]);
      });

      act(() => {
        graphics.send({ type: 'setGridUnit', payload: { unit: 'mil' } });
      });
      await vi.waitFor(() => {
        const [milX = Number.NaN, milY = Number.NaN] = readoutNumbers();
        // One decimal of a mil, so within half a tenth of the millimetre value times 39.3701.
        expect(Math.abs(milX - x * 39.3701)).toBeLessThanOrEqual(0.05 + 1e-9);
        expect(Math.abs(milY - y * 39.3701)).toBeLessThanOrEqual(0.05 + 1e-9);
      });
      const readout = screen.getByRole('group', { name: 'Board coordinates' });
      expect(readout.textContent).toContain('Board size 1024 × 1654 mil');
      expect(readout.textContent).toContain('Zoom 100%');
    },
  );

  it.each(['top', 'bottom'] as const)(
    'marks the board origin in the %s view, starts the axes there and moves the readout zero with Set origin here',
    async (side) => {
      const { graphics, root, centreOf } = await mount(side);
      const probe = centreOf('.probe');
      const marker = (): { x: number; y: number } => centreOf('[data-slot="origin-marker"] circle');
      expect(root.querySelector<SVGGElement>('[data-slot="origin-marker"]')?.dataset['origin']).toBe('board');
      expect(Math.hypot(marker().x - probe.x, marker().y - probe.y), 'marker offset, px').toBeLessThan(0.5);
      // Board +X runs right from above and left from below; +Y runs up in both. Both start at the origin.
      const axisX = root.querySelector('[data-slot="axes-x"]')!.getBoundingClientRect();
      const axisY = root.querySelector('[data-slot="axes-y"]')!.getBoundingClientRect();
      expect(side === 'top' ? axisX.left : axisX.right).toBeCloseTo(probe.x, 0);
      expect(axisY.bottom).toBeCloseTo(probe.y, 0);
      const [originX0, originY0] = await pointAt(graphics, probe);
      expect(Math.hypot(originX0, originY0), 'readout at the origin, mm').toBeLessThan(0.01);

      // Set origin here, at the pad, from the readout's menu: the readout's zero and the marker move there.
      const pad = centreOf('.pad');
      await pointAt(graphics, pad);
      await page.getByRole('button', { name: /^Pointer:/ }).click();
      await page.getByRole('menuitem', { name: 'Set origin here' }).click();
      await vi.waitFor(() => {
        expect(root.querySelector<SVGGElement>('[data-slot="origin-marker"]')?.dataset['origin']).toBe('user');
      });
      expect(Math.hypot(marker().x - pad.x, marker().y - pad.y), 'marker offset from the pad, px').toBeLessThan(0.5);
      await pointAt(graphics, pad);
      await vi.waitFor(() => {
        expect(
          readoutNumbers()
            .slice(0, 2)
            .map((value) => Math.abs(value)),
        ).toEqual([0, 0]);
      });

      await page.getByRole('button', { name: /^Pointer:/ }).click();
      await page.getByRole('menuitem', { name: 'Reset origin' }).click();
      await vi.waitFor(() => {
        expect(root.querySelector<SVGGElement>('[data-slot="origin-marker"]')?.dataset['origin']).toBe('board');
      });
      expect(graphics.getSnapshot().context.svgOrigin).toBeUndefined();
      expect(Math.hypot(marker().x - probe.x, marker().y - probe.y)).toBeLessThan(0.5);
    },
  );

  it('draws the grid over the opaque board, from the board origin, at the 3D grid pitch', async () => {
    const { graphics, root, centreOf } = await mount('top', true);
    const canvas = root.querySelector('canvas')!;
    // Over the drawing: the canvas follows the `<svg>`.
    expect(canvas.previousElementSibling?.localName).toBe('svg');
    const { gridSizes, cameraVisibleSpan } = graphics.getSnapshot().context;
    // The pitch is the one the 3D grid derives from the same visible span.
    expect(cameraVisibleSpan).toBeGreaterThan(0);
    const pixelsPerMetre = paneHeight / cameraVisibleSpan;
    const majorPixels = gridSizes.largeSize * pixelsPerMetre;
    const probe = centreOf('.probe');

    // Read the composited pixels: a major line through the origin, and one a major cell to its right, both on the
    // board, and the board's own green between them.
    const base64 = await page.screenshot({ element: screen.getByTestId('pane'), save: false });
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const ratio = image.width / paneWidth;
    // Halfway between two minor rows, below the origin (the Y axis runs up from it).
    const row = Math.round((probe.y - paneTop + majorPixels * 0.55) * ratio);
    const green = (pageX: number): number =>
      context.getImageData(Math.floor((pageX - paneLeft) * ratio), row, 1, 1).data[1]!;
    const lineGreen = (pageX: number): number => Math.max(green(pageX - 0.5), green(pageX), green(pageX + 0.5));
    // Halfway between two minor lines.
    const boardGreen = green(probe.x + majorPixels * 0.55);
    expect(boardGreen, 'the board fill between lines').toBeLessThan(90);
    expect(lineGreen(probe.x) - boardGreen, 'a major line through the origin, over the board').toBeGreaterThan(15);
    expect(lineGreen(probe.x + majorPixels) - boardGreen, 'the next major line, one 3D pitch on').toBeGreaterThan(15);
    await page.screenshot({
      element: screen.getByTestId('pane'),
      path: '../../../../../out/test-results/svg-viewer/board-grid-over-board.png',
    });
  });
});
