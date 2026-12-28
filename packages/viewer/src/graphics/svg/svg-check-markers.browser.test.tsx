import '#test/browser.css';
import { act, cleanup, render, screen } from '@testing-library/react';
import { createActor, createAsyncLogic } from 'xstate';
import type { Actor } from 'xstate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { admitElectrical, electricalMarkerIdSchema } from '@taucad/electrical';
import type { TauElectricalPayload } from '@taucad/electrical';
import { issueMarkerIdSchema } from '#graphics/metadata/issue-marker-id.js';
import { SvgViewer } from '#graphics/svg/svg-viewer.jsx';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { graphicsMachine } from '#machines/graphics.machine.js';
import drawing from '#graphics/svg/fixtures/pcb-electrical.svg?raw';

/*
 * The board's check markers (electronics viewer charter W6) on the JST programmer's PCB drawing: one glyph per marker of
 * its electrical document at the marker's board point, severity drawn as a shape as well as a colour, a switch that
 * hides them all, and an issue's "Show on board" that frames and marks one.
 */

type Graphics = Actor<typeof graphicsMachine>;

const sourceFile = 'board.tsx';

let graphics: Graphics | undefined;
afterEach(() => {
  cleanup();
  graphics?.stop();
  graphics = undefined;
});

const documentOf = (content: string): TauElectricalPayload => {
  const text = /<metadata data-tau-electrical="application\/json">([\s\S]*?)<\/metadata>/u.exec(content)![1]!;
  const outcome = admitElectrical(text);
  if (outcome.status !== 'admitted') {
    throw new Error('The fixture carries no admissible document.');
  }
  return outcome.payload;
};

const board = documentOf(drawing);
const realToScreen = new DOMMatrix(
  /data-real-to-screen-transform="matrix\(([^)]+)\)"/u.exec(drawing)![1]!.split(',').map(Number),
);

const mount = async (): Promise<{ graphicsRef: Graphics; root: ShadowRoot }> => {
  const graphicsRef = createActor(
    graphicsMachine.provide({ actors: { probeWebGpu: createAsyncLogic({ run: async () => false }) } }),
    { input: {} },
  ).start();
  graphics = graphicsRef;
  graphicsRef.send({
    type: 'updateArtifact',
    artifact: { mimeType: 'image/svg+xml', content: drawing },
    hash: 'h',
    sourceFile,
  });
  render(
    <div style={{ width: 600, height: 700 }}>
      <GraphicsProvider graphicsRef={graphicsRef}>
        <SvgViewer artifact={{ mimeType: 'image/svg+xml', content: drawing }} enableGrid={false} enableAxes={false} />
      </GraphicsProvider>
    </div>,
  );
  const host = await screen.findByTestId('svg-viewer-host');
  await vi.waitFor(() => {
    expect(host.shadowRoot?.querySelector('[data-slot="check-markers"]')).not.toBeNull();
  });
  return { graphicsRef, root: host.shadowRoot! };
};

/** Where a marker's glyph is centred, in board millimetres: its screen origin mapped back through the drawing. */
const boardPointOf = (root: ShadowRoot, glyph: SVGGraphicsElement): readonly [number, number] => {
  const geometry = root.querySelector<SVGGElement>('[data-slot="geometry"]')!;
  const centre = new DOMPoint(0, 0).matrixTransform(glyph.getScreenCTM()!);
  const user = centre.matrixTransform(geometry.getScreenCTM()!.inverse());
  const point = user.matrixTransform(realToScreen.inverse());
  return [point.x, point.y];
};

const glyphs = (root: ShadowRoot): SVGGElement[] => [
  ...root.querySelectorAll<SVGGElement>('[data-slot="check-markers"] [data-marker-id]'),
];

describe('SVG check markers (charter W6)', () => {
  it("draws the JST board's 13 clearance errors as 13 markers within 0.01 mm of their board points", async () => {
    const { root } = await mount();
    const clearance = board.markers.filter(({ code }) => code === 'pad-pad-clearance');
    expect(clearance).toHaveLength(13);
    expect(glyphs(root)).toHaveLength(board.markers.length);
    const errors = clearance.map((marker) => {
      const glyph = root.querySelector<SVGGElement>(`[data-marker-id="${marker.id}"]`)!;
      expect(glyph.dataset['markerSeverity']).toBe('error');
      const [x, y] = boardPointOf(root, glyph);
      return Math.hypot(x - marker.at[0], y - marker.at[1]);
    });
    expect(Math.max(...errors)).toBeLessThan(0.01);
  });

  it('draws severity as a shape as well as a colour, in the status tokens', async () => {
    const { root } = await mount();
    const shapeOf = (severity: string): string | undefined =>
      root.querySelector<SVGGElement>(`[data-marker-severity="${severity}"] [data-marker-shape]`)?.dataset[
        'markerShape'
      ];
    expect(shapeOf('error')).toBe('circle-cross');
    expect(shapeOf('warning')).toBe('triangle-bang');
    const fills = (severity: string): string | undefined =>
      root
        .querySelector(`[data-marker-severity="${severity}"] [data-marker-shape] > :first-child`)
        ?.getAttribute('fill') ?? undefined;
    expect(fills('error')).toBe('var(--destructive)');
    expect(fills('warning')).toBe('var(--warning)');
  });

  it('keeps each glyph one size on screen at any zoom', async () => {
    const { graphicsRef, root } = await mount();
    const width = (): number => glyphs(root)[0]!.getBoundingClientRect().width;
    const before = width();
    act(() => {
      graphicsRef.send({ type: 'revealSvgMarker', markerId: issueMarkerIdSchema.parse('marker:5') });
    });
    await vi.waitFor(() => {
      expect(root.querySelector('[data-revealed]')).not.toBeNull();
    });
    const unrevealed = glyphs(root).find((glyph) => glyph.dataset['revealed'] === undefined)!;
    expect(Math.abs(unrevealed.getBoundingClientRect().width - before)).toBeLessThan(0.5);
  });

  it('hides every marker with the switch, and keeps one an issue revealed', async () => {
    const { graphicsRef, root } = await mount();
    act(() => {
      graphicsRef.send({ type: 'setSvgMarkersShown', isShown: false });
    });
    await vi.waitFor(() => {
      expect(root.querySelector('[data-slot="check-markers"]')).toBeNull();
    });
    act(() => {
      graphicsRef.send({ type: 'revealSvgMarker', markerId: issueMarkerIdSchema.parse('marker:3') });
    });
    await vi.waitFor(() => {
      expect(glyphs(root).map((glyph) => glyph.dataset['markerId'])).toEqual(['marker:3']);
    });
    act(() => {
      graphicsRef.send({ type: 'setSvgMarkersShown', isShown: true });
    });
    await vi.waitFor(() => {
      expect(glyphs(root)).toHaveLength(board.markers.length);
    });
  });

  it("frames and marks an issue's marker, and says so", async () => {
    const { graphicsRef, root } = await mount();
    const marker = board.markers.find(({ id }) => id === electricalMarkerIdSchema.parse('marker:7'))!;
    const svg = root.querySelector('svg[aria-label="SVG view"]')!;
    const viewBoxBefore = svg.getAttribute('viewBox');
    act(() => {
      graphicsRef.send({ type: 'revealSvgMarker', markerId: issueMarkerIdSchema.parse(marker.id) });
    });
    await vi.waitFor(() => {
      expect(svg.getAttribute('viewBox')).not.toBe(viewBoxBefore);
    });
    const revealed = root.querySelector<SVGGElement>('[data-revealed]')!;
    expect(revealed.dataset['markerId']).toBe(marker.id);
    // Framed: the marker sits in the middle of the view.
    const view = svg.getBoundingClientRect();
    const glyph = revealed.getBoundingClientRect();
    expect(Math.abs(glyph.x + glyph.width / 2 - (view.x + view.width / 2))).toBeLessThan(2);
    expect(Math.abs(glyph.y + glyph.height / 2 - (view.y + view.height / 2))).toBeLessThan(2);
    const [x, y] = boardPointOf(root, revealed);
    expect(Math.hypot(x - marker.at[0], y - marker.at[1])).toBeLessThan(0.01);
    expect(root.querySelector('[data-slot="inspect-status"]')?.textContent).toContain(`Error shown on the board at`);
    expect(root.querySelector('[data-slot="inspect-status"]')?.textContent).toContain(marker.message);
  });

  it('ignores a marker the drawing does not hold', async () => {
    const { graphicsRef, root } = await mount();
    act(() => {
      graphicsRef.send({ type: 'revealSvgMarker', markerId: issueMarkerIdSchema.parse('marker:999') });
    });
    expect(graphicsRef.getSnapshot().context.revealedSvgMarkerId).toBeUndefined();
    expect(root.querySelector('[data-revealed]')).toBeNull();
  });
});
