import '#test/browser.css';
import { cleanup, render, screen } from '@testing-library/react';
import DOMPurify from 'dompurify';
import { createActor } from 'xstate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SvgViewer } from '#graphics/svg/svg-viewer.jsx';
import { GraphicsProvider } from '#hooks/use-graphics.jsx';
import { graphicsMachine } from '#machines/graphics.machine.js';
import drawing from '#graphics/svg/fixtures/pcb-electrical.svg?raw';

/*
 * The SVG carrier of the electrical document (electronics viewer charter W3, gate G4 and invariant I3), on a real PCB
 * drawing: the JST programmer board's top side as the tscircuit PCB view draws it from that plugin's fixtures, with the
 * converter's own `data-*` attributes removed so only Tau's vocabulary is left. It carries the root's `data-tau-*`
 * attributes, a `data-tau-layer` on every drawn element and the document's metadata block (about 190 kB).
 */

// The carrier's attribute names, as `@taucad/electrical` names them (`electricalSvgAttributes`).
const electricalSvgAttributes = {
  electrical: 'data-tau-electrical',
  board: 'data-tau-board',
  side: 'data-tau-side',
  boardExtent: 'data-tau-board-extent',
  layer: 'data-tau-layer',
} as const;
const electricalSvgMetadataType = 'application/json';
const blockSelector = `metadata[${electricalSvgAttributes.electrical}="${electricalSvgMetadataType}"]`;
const rootAttributes = [
  electricalSvgAttributes.electrical,
  electricalSvgAttributes.board,
  electricalSvgAttributes.side,
  electricalSvgAttributes.boardExtent,
  'data-real-to-screen-transform',
] as const;

const parse = (svg: string): SVGSVGElement => {
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  if (!(root instanceof SVGSVGElement)) {
    throw new TypeError('Expected an SVG document.');
  }
  return root;
};

/** What the carrier says: the root's attributes, each layer-named element's layer in order, and the block's text. */
const carrierOf = (root: Element) => ({
  root: rootAttributes.map((name) => [name, root.getAttribute(name)]),
  layers: [...root.querySelectorAll(`[${electricalSvgAttributes.layer}]`)].map(
    (element) => `${element.localName} ${element.getAttribute(electricalSvgAttributes.layer)}`,
  ),
  block: root.querySelector(blockSelector)?.textContent,
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('electrical SVG carrier in Chromium', () => {
  it('keeps the root attributes, every layer name and the metadata block through the viewer sanitiser (G4)', async () => {
    const source = carrierOf(parse(drawing));
    expect(source.root.every(([, value]) => value !== null)).toBe(true);
    expect(source.layers.length).toBeGreaterThan(1500);
    expect(source.block?.length).toBeGreaterThan(100_000);

    // The viewer's own call: the sanitiser's output for this drawing, with the options the viewer passes.
    // The viewer moves the nodes it is given into its own tree, so each output is written out as it is returned.
    const sanitized: string[] = [];
    const sanitize = DOMPurify.sanitize.bind(DOMPurify) as (...input: unknown[]) => DocumentFragment;
    vi.spyOn(DOMPurify, 'sanitize').mockImplementation(((...input: unknown[]) => {
      const output = sanitize(...input);
      sanitized.push(new XMLSerializer().serializeToString(output));
      return output;
    }) as unknown as typeof DOMPurify.sanitize);
    const graphics = createActor(graphicsMachine, { input: {} }).start();
    render(
      <div style={{ width: 480, height: 480 }}>
        <GraphicsProvider graphicsRef={graphics}>
          <SvgViewer artifact={{ mimeType: 'image/svg+xml', content: drawing }} enableGrid={false} enableAxes={false} />
        </GraphicsProvider>
      </div>,
    );
    const host = await screen.findByTestId('svg-viewer-host');
    await vi.waitFor(() => {
      expect(host.shadowRoot?.querySelector(`[${electricalSvgAttributes.layer}]`)).not.toBeNull();
    });
    expect(sanitized).not.toEqual([]);
    for (const output of sanitized) {
      expect(carrierOf(parse(output))).toEqual(source);
    }

    // Whatever the viewer then injects keeps every element's layer name.
    const injected = carrierOf(host.shadowRoot!.querySelector('svg')!);
    expect(injected.layers).toEqual(source.layers);
    cleanup();
    graphics.stop();
  });

  it('draws the same pixels with and without the additions in a plain page (I3)', async () => {
    const plain = drawing
      .replace(/<metadata [^>]*>[^<]*<\/metadata>/u, '')
      .replaceAll(/ data-tau-[a-z-]+="[^"]*"/gu, '')
      .replaceAll(/ data-(?:real-to-screen-transform|stroke-scaling)="[^"]*"/gu, '');
    expect(plain.length).toBeLessThan(drawing.length * 0.8);

    const pixels = async (svg: string): Promise<Uint8ClampedArray> => {
      const image = new Image();
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      image.src = url;
      await image.decode();
      URL.revokeObjectURL(url);
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const [withAdditions, without] = [await pixels(drawing), await pixels(plain)];
    expect(withAdditions.length).toBe(800 * 1250 * 4);
    const differing = withAdditions.reduce((count, value, index) => count + (value === without[index] ? 0 : 1), 0);
    expect(differing).toBe(0);
    // The drawing is not blank: the board, copper and silkscreen give it many colours.
    expect(new Set(Array.from({ length: 2000 }, (_, index) => withAdditions[index * 2000]))).not.toEqual(new Set([0]));
  });
});
