/* oxlint-disable eslint/no-await-in-loop -- Wheel turns must advance the same live panzoom instance in order. */
import '#test/browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import { createActor } from 'xstate';
import { page } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KnownArtifact } from '@taucad/runtime';
import { SvgViewer } from '#graphics/svg/svg-viewer.jsx';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { graphicsMachine } from '#machines/graphics.machine.js';

const copper: Extract<KnownArtifact, { mimeType: 'image/svg+xml' }> = {
  mimeType: 'image/svg+xml',
  content:
    '<svg viewBox="0 0 100 100"><style>body { background: rgb(255, 0, 255) } .copper { fill: rgb(181, 94, 42) }</style><rect class="copper" x="20" y="20" width="60" height="60"/></svg>',
};

afterEach(() => {
  cleanup();
});

describe('SVG viewer in Chromium', () => {
  it('keeps authored CSS in the shadow root and renders copper through zoom', async () => {
    await page.viewport(720, 600);
    const bodyBackground = getComputedStyle(document.body).backgroundColor;
    // A real graphics actor: since 57d2a258bd (#1961) it runs the view's pan and zoom adapter, which owns the wheel.
    const graphics = createActor(graphicsMachine, { input: {} }).start();
    render(
      <div data-testid='frame' style={{ width: 480, height: 480 }}>
        <GraphicsProvider graphicsRef={graphics}>
          <SvgViewer artifact={copper} enableGrid={false} enableAxes={false} />
        </GraphicsProvider>
      </div>,
    );
    const host = await screen.findByTestId('svg-viewer-host');
    const shadow = host.shadowRoot;
    expect(shadow).not.toBeNull();
    expect(shadow?.querySelector('style')?.textContent).toContain('body { background');
    expect(getComputedStyle(document.body).backgroundColor).toBe(bodyBackground);
    const rectangle = shadow?.querySelector('.copper');
    if (!rectangle) {
      throw new Error('Expected the authored copper shape');
    }
    // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Browser assertion checks the authored fixture color survives sanitization.
    expect(getComputedStyle(rectangle).fill).toBe('rgb(181, 94, 42)');

    const viewport = shadow?.querySelector('svg');
    expect(viewport).not.toBeNull();
    const widthBefore = rectangle.getBoundingClientRect().width;
    for (let turn = 0; turn < 15; turn += 1) {
      viewport?.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -50 }));
      await new Promise((resolve) => {
        setTimeout(resolve, 120);
      });
    }
    // Fifteen 50 px turns at 0.002 per pixel zoom by e^1.5.
    expect(rectangle.getBoundingClientRect().width / widthBefore).toBeCloseTo(Math.exp(1.5), 1);
    const screenshot = await page.screenshot({
      element: screen.getByTestId('frame'),
      path: '../../../../../out/tscircuit-closeout/svg-copper-zoom.png',
    });
    expect(screenshot).toContain('svg-copper-zoom.png');
  });
});

// A 10 x 10 mm board drawn at 10 px per mm, as the tscircuit PCB view declares it: a 0.1 mm trace is one unit wide.
// The trace runs across the drawing; the marker square, filled and unstroked, measures the zoom on screen.
const pixelsPerMillimetre = 10;
const traceWidthMillimetres = 0.1;
const strokeTestFrame = 480;
const zoom = 5;
// oxlint-disable-next-line tau-lint/no-hardcoded-color -- Test fixture colours: white board, blue trace, red marker.
const strokeFixtureBody = `<rect x="0" y="0" width="100" height="100" fill="rgb(255, 255, 255)"/><rect class="marker" x="44" y="40" width="12" height="4" fill="rgb(255, 0, 0)"/>`;
const pcb: typeof copper = {
  mimeType: 'image/svg+xml',
  // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Test fixture trace colour.
  content: `<svg viewBox="0 0 100 100" width="100" height="100" data-real-to-screen-transform="matrix(${pixelsPerMillimetre},0,0,-${pixelsPerMillimetre},50,50)" data-stroke-scaling="physical">${strokeFixtureBody}<path class="trace" d="M0 50H100" fill="none" stroke="rgb(0, 0, 255)" stroke-width="${traceWidthMillimetres * pixelsPerMillimetre}"/></svg>`,
};
// A mechanical kernel's line drawing: strokes without `vector-effect` and no declared stroke scaling.
const mechanical: typeof copper = {
  mimeType: 'image/svg+xml',
  // oxlint-disable-next-line tau-lint/no-hardcoded-color -- Test fixture line colour.
  content: `<svg viewBox="0 0 100 100" width="100" height="100">${strokeFixtureBody}<path class="trace" d="M0 50H100" fill="none" stroke="rgb(0, 0, 255)" stroke-width="3"/></svg>`,
};

type ZoomedStroke = { strokePixels: number; pixelsPerUnit: number; trace: Element };

/** Mounts a drawing, zooms it 5x about the pane centre and measures the trace's drawn width in screen pixels. */
const measureStrokeAtZoom = async (artifact: typeof copper): Promise<ZoomedStroke> => {
  await page.viewport(720, 600);
  const graphics = createActor(graphicsMachine, { input: {} }).start();
  render(
    <div data-testid='stroke-frame' style={{ width: strokeTestFrame, height: strokeTestFrame }}>
      <GraphicsProvider graphicsRef={graphics}>
        <SvgViewer artifact={artifact} enableGrid={false} enableAxes={false} />
      </GraphicsProvider>
    </div>,
  );
  const host = await screen.findByTestId('svg-viewer-host');
  const shadow = await vi.waitFor(() => {
    if (!host.shadowRoot?.querySelector('.trace')) {
      throw new Error('The drawing has not rendered');
    }
    return host.shadowRoot;
  });
  const marker = shadow.querySelector('.marker')!;
  const trace = shadow.querySelector('.trace')!;
  const fitted = marker.getBoundingClientRect().width;
  const frame = screen.getByTestId('stroke-frame').getBoundingClientRect();
  // One wheel turn of ln(5) / 0.002 px zooms by exactly 5 about the pointer.
  shadow.querySelector('svg')!.dispatchEvent(
    new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -Math.log(zoom) / 0.002,
      clientX: frame.left + frame.width / 2,
      clientY: frame.top + frame.height / 2,
    }),
  );
  await vi.waitFor(() => {
    expect(marker.getBoundingClientRect().width / fitted).toBeCloseTo(zoom, 2);
  });
  const pixelsPerUnit = marker.getBoundingClientRect().width / 12;

  // Measure the drawn pixels: down one column clear of the marker, the trace's coverage summed over its rows.
  const base64 = await page.screenshot({ element: screen.getByTestId('stroke-frame'), save: false });
  const image = new Image();
  image.src = `data:image/png;base64,${base64}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d')!;
  context.drawImage(image, 0, 0);
  const column = Math.round(image.width * 0.1);
  const { data } = context.getImageData(column, 0, 1, image.height);
  let coverage = 0;
  for (let row = 0; row < image.height; row++) {
    // Blue on white: the red channel falls from 255 to 0 across the trace.
    coverage += (255 - data[row * 4]!) / 255;
  }
  return { strokePixels: coverage / (image.width / strokeTestFrame), pixelsPerUnit, trace };
};

describe('SVG viewer stroke widths in Chromium', () => {
  it('draws a PCB trace at its physical width at 5x zoom', async () => {
    const { strokePixels, pixelsPerUnit, trace } = await measureStrokeAtZoom(pcb);
    expect(trace.hasAttribute('vector-effect')).toBe(false);
    // Fitted at 4 px per unit (480 px over 120 units), 20 px per unit at 5x: 200 px per mm, so 0.1 mm is 20 px.
    const expected = traceWidthMillimetres * pixelsPerMillimetre * pixelsPerUnit;
    expect(expected).toBeCloseTo(20, 1);
    expect(Math.abs(strokePixels - expected) / expected).toBeLessThan(0.1);
  });

  it('keeps a mechanical line drawing at a constant stroke width on screen', async () => {
    const { strokePixels, trace } = await measureStrokeAtZoom(mechanical);
    expect(trace.getAttribute('vector-effect')).toBe('non-scaling-stroke');
    // 3 px at any zoom, where a scaling stroke would be 60 px.
    expect(Math.abs(strokePixels - 3) / 3).toBeLessThan(0.1);
  });
});
