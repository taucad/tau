// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PanzoomObject, PanzoomOptions } from '@panzoom/panzoom';
import { createActor, setup } from 'xstate';
import type { AnyActor } from 'xstate';
import type { KnownArtifact } from '@taucad/runtime';
import { SvgViewer } from '#graphics/svg/svg-viewer.jsx';
import { createSvgViewAdapter } from '#graphics/svg/svg-view-adapter.js';
import type { SvgViewAdapterLogic } from '#machines/graphics.machine.js';
import {
  electricalDocumentFixture,
  electricalDocumentText,
  pcbSvgWithElectrical,
} from '#graphics/metadata/electrical-manifest.test-utils.js';

type GraphicsEvent = {
  readonly type: string;
  readonly verticalSpan?: number;
  readonly board?: { size: readonly [number, number]; isBoardExtent: boolean; zoom: number };
  readonly pointer?: { point: readonly [number, number]; isOver: boolean };
  readonly viewId?: string;
  readonly content?: string;
  readonly adapter?: SvgViewAdapterLogic;
  readonly electrical?: { readonly nets: ReadonlyArray<{ readonly name: string }> };
};

const mocks = vi.hoisted(() => ({
  graphicsSend: vi.fn<(event: GraphicsEvent) => void>(),
  views: new Map<string, AnyActor>(),
  panzoom: vi.fn<(element: Element, options: PanzoomOptions) => PanzoomObject>(),
}));

/** Graphics' part in the view's lifetime: it runs each attached adapter and stops it on detach. */
const hostSvgView = (event: GraphicsEvent): void => {
  mocks.graphicsSend(event);
  if (event.type === 'svgViewDetached' && event.viewId !== undefined) {
    mocks.views.get(event.viewId)?.stop();
    mocks.views.delete(event.viewId);
  }
  if (event.type === 'svgViewAttached' && event.viewId !== undefined && event.adapter !== undefined) {
    const host = createActor(
      setup({ actors: { adapter: event.adapter } }).createMachine({
        invoke: { src: 'adapter', id: 'adapter' },
        on: {
          cameraViewChanged: ({ event: report }) => {
            mocks.graphicsSend(report);
            return {};
          },
          svgBoardChanged: ({ event: report }) => {
            mocks.graphicsSend(report);
            return {};
          },
          svgPointerMoved: ({ event: report }) => {
            mocks.graphicsSend(report);
            return {};
          },
        },
      }),
    );
    host.start();
    mocks.views.set(event.viewId, host);
  }
};

const graphicsActor = { send: hostSvgView };

/** What graphics does on the fit control: it sends the mounted view's adapter `fit`. */
const fitView = (): void => {
  const [host] = mocks.views.values();
  if (!host) {
    throw new Error('Expected the SVG viewer to hand graphics its adapter');
  }
  (host.getSnapshot().children as Record<string, AnyActor>)['adapter']!.send({ type: 'fit' });
};

vi.mock('@panzoom/panzoom/dist/panzoom.es.js', () => ({
  default: mocks.panzoom,
}));

vi.mock('#hooks/use-graphics.jsx', () => ({
  useGraphics: () => graphicsActor,
  useGraphicsSelector: <T,>(
    selector: (state: {
      context: {
        gridSizes: { largeSize: number; smallSize: number };
        isMeasureActive: boolean;
        displayUnits: { length: { metersPerUnit: number; symbol: string } };
      };
    }) => T,
  ) =>
    selector({
      context: {
        gridSizes: { largeSize: 10, smallSize: 1 },
        // Measure is off: the board's clicks inspect.
        isMeasureActive: false,
        displayUnits: { length: { metersPerUnit: 0.001, symbol: 'mm' } },
      },
    }),
  // No unit has a selection, hover or highlight to draw.
  useModelInteractionSelector: () => undefined,
}));

const createMockPanzoomInstance = (): PanzoomObject => ({
  bind: vi.fn(),
  destroy: vi.fn(),
  eventNames: { down: 'pointerdown', move: 'pointermove', up: 'pointerup' },
  getOptions: vi.fn(
    () =>
      ({
        maxScale: 10_000,
        minScale: 1e-5,
        step: 0.1,
      }) satisfies PanzoomOptions,
  ),
  getPan: vi.fn(() => ({ x: 0, y: 0 })),
  getScale: vi.fn(() => 1),
  handleDown: vi.fn(),
  handleMove: vi.fn(),
  handleUp: vi.fn(),
  pan: vi.fn(),
  reset: vi.fn(),
  resetStyle: vi.fn(),
  setOptions: vi.fn(),
  setStyle: vi.fn(),
  zoom: vi.fn(),
  zoomIn: vi.fn(),
  zoomOut: vi.fn(),
  zoomToPoint: vi.fn(),
  zoomWithWheel: vi.fn(),
});

class TestResizeObserver implements ResizeObserver {
  public readonly disconnect = vi.fn();
  public readonly observe = vi.fn();
  public readonly unobserve = vi.fn();

  public constructor(callback: ResizeObserverCallback) {
    void callback;
  }
}

// oxlint-disable-next-line tau-lint/no-hardcoded-color -- test fixture asserts authored SVG color survives sanitization.
const testStrokeColor = '#ff0000';
const geometry: Extract<KnownArtifact, { mimeType: 'image/svg+xml' }> = {
  mimeType: 'image/svg+xml',
  content: `<svg viewBox="0 0 20 10"><script>alert("x")</script><path d="M0 0 C5 10 15 10 20 0" fill="none" stroke="${testStrokeColor}" stroke-width="1" vector-effect="non-scaling-stroke"/></svg>`,
};

const legacyStrokedGeometry: Extract<KnownArtifact, { mimeType: 'image/svg+xml' }> = {
  mimeType: 'image/svg+xml',
  content: `<svg viewBox="-3.2 -33.31 26.4 56.63"><script>alert("x")</script><path d="M 0 0 C 5.78509 -6.8944 14.21491 -6.8944 20 0" fill="none" stroke="${testStrokeColor}"/></svg>`,
};

let panzoomInstance: PanzoomObject;
let originalResizeObserver: typeof ResizeObserver;

beforeEach(() => {
  for (const host of mocks.views.values()) {
    host.stop();
  }
  mocks.views.clear();
  panzoomInstance = createMockPanzoomInstance();
  mocks.panzoom.mockReturnValue(panzoomInstance);
  originalResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = TestResizeObserver;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600));
});

afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = originalResizeObserver;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const viewerRoot = (): ShadowRoot => {
  const shadow = document.querySelector('[data-testid="svg-viewer-host"]')?.shadowRoot;
  if (!shadow) {
    throw new Error('Expected isolated SVG viewer root');
  }
  return shadow;
};

const lastSent = (type: string): GraphicsEvent | undefined =>
  mocks.graphicsSend.mock.calls.map(([payload]) => payload).findLast((payload) => payload.type === type);

/** A 10 x 8 mm board at 10 units per mm whose origin is the drawing's centre; the bottom view is its mirror. */
const boardDrawing = (side: 'top' | 'bottom', extent = ''): typeof geometry => ({
  mimeType: 'image/svg+xml',
  content: `<svg viewBox="0 0 100 80" data-real-to-screen-transform="matrix(${side === 'top' ? 10 : -10},0,0,-10,50,40)" data-stroke-scaling="physical"${extent}><rect width="100" height="80" fill="${testStrokeColor}"/></svg>`,
});

describe('SvgViewer board frame', () => {
  it('should keep a mechanical drawing as before: axes from its corner under it, the grid behind it, no readout', async () => {
    render(<SvgViewer artifact={geometry} />);
    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledOnce();
    });
    const axesX = viewerRoot().querySelector('[data-slot="axes-x"]');
    const axesY = viewerRoot().querySelector('[data-slot="axes-y"]');
    expect([axesX?.getAttribute('x1'), axesX?.getAttribute('y1'), axesY?.getAttribute('x1')]).toEqual(['0', '0', '0']);
    expect(Number(axesY?.getAttribute('y2'))).toBeLessThan(0);
    const panzoomRoot = viewerRoot().querySelector('#panzoom-root')!;
    expect((panzoomRoot.firstElementChild as SVGElement).dataset['slot']).toBe('axes');
    const frameChildren = [...viewerRoot().querySelector('svg')!.parentElement!.children].map(
      (child) => child.localName,
    );
    expect(frameChildren).toEqual(['canvas', 'svg']);
    expect(viewerRoot().querySelector('[data-slot="origin-marker"]')).toBeNull();
    expect(lastSent('svgBoardChanged')).toBeUndefined();
  });

  it.each(['top', 'bottom'] as const)(
    'should start the %s view axes at the board origin and draw them, the marker and the grid over the board',
    async (side) => {
      render(<SvgViewer artifact={boardDrawing(side)} />);
      await waitFor(() => {
        expect(mocks.panzoom).toHaveBeenCalledOnce();
      });
      const axesX = viewerRoot().querySelector('[data-slot="axes-x"]')!;
      const axesY = viewerRoot().querySelector('[data-slot="axes-y"]')!;
      expect([axesX.getAttribute('x1'), axesX.getAttribute('y1')]).toEqual(['50', '40']);
      expect([axesY.getAttribute('x1'), axesY.getAttribute('y1')]).toEqual(['50', '40']);
      // Board +X is the image of the x axis: right from above, left from below. Board +Y is up in both.
      expect(Math.sign(Number(axesX.getAttribute('x2')) - 50)).toBe(side === 'top' ? 1 : -1);
      expect(Number(axesY.getAttribute('y2'))).toBeLessThan(40);
      const order = [...viewerRoot().querySelector('#panzoom-root')!.children].map(
        (child) => (child as SVGElement).dataset['slot'],
      );
      expect(order).toEqual(['geometry', 'axes', 'origin-marker']);
      const marker = viewerRoot().querySelector<SVGGElement>('[data-slot="origin-marker"]')!;
      expect(marker.dataset['origin']).toBe('board');
      expect(marker.querySelector('circle')?.getAttribute('cx')).toBe('50');
      expect(marker.querySelector('circle')?.getAttribute('cy')).toBe('40');
      const frameChildren = [...viewerRoot().querySelector('svg')!.parentElement!.children].map(
        (child) => child.localName,
      );
      expect(frameChildren).toEqual(['svg', 'canvas']);
    },
  );

  it.each(['top', 'bottom'] as const)(
    'should report the %s view board size, zoom and the pointer in board metres',
    async (side) => {
      render(<SvgViewer artifact={boardDrawing(side)} />);
      await waitFor(() => {
        expect(lastSent('svgBoardChanged')).toBeDefined();
      });
      // Without a declared extent the size is the drawing's: 100 x 80 units at 10 per mm.
      const { board } = lastSent('svgBoardChanged')!;
      expect(board?.isBoardExtent).toBe(false);
      expect(board?.zoom).toBe(1);
      expect(board?.size[0]).toBeCloseTo(0.01, 12);
      expect(board?.size[1]).toBeCloseTo(0.008, 12);

      // The 100 x 80 drawing fits 800 x 600 as -14 -8 128 96, 0.16 units per pixel. Board (2, -1) mm is user (70, 50)
      // from above and (30, 50) from below.
      const svg = viewerRoot().querySelector('svg')!;
      const clientX = side === 'top' ? (70 + 14) / 0.16 : (30 + 14) / 0.16;
      act(() => {
        svg.dispatchEvent(new MouseEvent('pointermove', { clientX, clientY: (50 + 8) / 0.16 }));
      });
      const { pointer } = lastSent('svgPointerMoved')!;
      expect(pointer?.isOver).toBe(true);
      expect(pointer?.point[0]).toBeCloseTo(0.002, 12);
      expect(pointer?.point[1]).toBeCloseTo(-0.001, 12);
      act(() => {
        svg.dispatchEvent(new MouseEvent('pointerleave'));
      });
      expect(lastSent('svgPointerMoved')?.pointer).toEqual({ point: pointer?.point, isOver: false });
    },
  );

  it('should report a declared board extent rather than the drawing extent', async () => {
    render(<SvgViewer artifact={boardDrawing('top', ' data-tau-board-extent="-4 -3 4 3"')} />);
    await waitFor(() => {
      expect(lastSent('svgBoardChanged')).toBeDefined();
    });
    const { board } = lastSent('svgBoardChanged')!;
    expect(board?.isBoardExtent).toBe(true);
    expect(board?.size[0]).toBeCloseTo(0.008, 12);
    expect(board?.size[1]).toBeCloseTo(0.006, 12);
  });
});

describe('SvgViewer', () => {
  it('keeps authored SVG styles inside the viewer shadow root', async () => {
    const styledArtifact: typeof geometry = {
      mimeType: 'image/svg+xml',
      content:
        '<svg viewBox="0 0 10 10"><style>body { color: red } path { stroke: blue }</style><path d="M0 0L10 10"/></svg>',
    };
    render(<SvgViewer artifact={styledArtifact} />);

    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledOnce();
    });
    expect(viewerRoot().querySelector('style')?.textContent).toContain('path { stroke: blue }');
    expect(document.querySelector('style')).toBeNull();
    expect(viewerRoot().querySelector('path')).not.toBeNull();
  });

  it('should render sanitized SVG document content inside a Panzoom viewport', async () => {
    render(<SvgViewer artifact={geometry} />);

    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledOnce();
    });

    const root = viewerRoot().querySelector('#panzoom-root');
    expect(root?.tagName.toLowerCase()).toBe('g');
    expect(document.querySelector('script')).toBeNull();
    const geometryPath = viewerRoot().querySelector('[data-slot="geometry"] path');
    expect(geometryPath?.getAttribute('stroke')).toBe(testStrokeColor);
    expect(geometryPath?.getAttribute('stroke-width')).toBe('1');
    expect(geometryPath?.getAttribute('vector-effect')).toBe('non-scaling-stroke');

    // The grid is a canvas behind the drawing, at the 3D grid's line opacity.
    const grid = viewerRoot().querySelector<HTMLCanvasElement>('canvas[data-slot="grid"]');
    expect(grid?.style.opacity).toBe('0.3');
    expect(viewerRoot().querySelector('pattern')).toBeNull();

    expect(mocks.views.size).toBe(1);
    const [target, options] = mocks.panzoom.mock.calls[0]!;
    expect(target).toBe(root);
    expect(options).toMatchObject({ canvas: true, cursor: 'grab', noBind: true, maxScale: 10_000, minScale: 1e-5 });
    const { setTransform } = options;
    if (typeof setTransform !== 'function') {
      throw new TypeError('expected Panzoom setTransform option');
    }
    // The 20 x 10 drawing fits an 800 x 600 viewport as -2 -4 24 18: 0.03 units per pixel.
    const viewport = viewerRoot().querySelector('svg');
    expect(viewport?.getAttribute('viewBox')).toBe('-2 -4 24 18');
    act(() => {
      setTransform(root as SVGElement, { scale: 2, x: 12, y: 34 }, options);
    });
    // Panzoom's pan is in pixels before its scale: the view moves by 12 and 34 px of drawing and shows half as much.
    expect(viewport?.getAttribute('viewBox')).toBe('-2.36 -5.02 12 9');
    // Drawing units are millimetres, so 9 units top to bottom is 9 mm for the grid.
    const cameraViewEvent = mocks.graphicsSend.mock.calls
      .map(([payload]) => payload)
      .findLast((payload) => payload.type === 'cameraViewChanged');
    expect(cameraViewEvent?.verticalSpan).toBeCloseTo(0.009, 12);
  });

  it('should drag the drawing under a still viewBox, and write the viewBox once on release', async () => {
    render(<SvgViewer artifact={geometry} />);
    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledOnce();
    });
    const root = viewerRoot().querySelector('#panzoom-root')!;
    const viewport = viewerRoot().querySelector('svg')!;
    // The test DOM has no pointer capture.
    viewport.setPointerCapture = vi.fn();
    const [, options] = mocks.panzoom.mock.calls[0]!;
    const move = (transform: { scale: number; x: number; y: number }): void => {
      act(() => {
        options.setTransform!(root as SVGElement, transform, options);
      });
    };

    viewport.dispatchEvent(new MouseEvent('pointerdown'));
    move({ scale: 1, x: 100, y: -50 });
    expect(viewport.getAttribute('viewBox')).toBe('-2 -4 24 18');
    // 0.03 units per pixel.
    const [x, y] = /^translate\((\S+) (\S+)\)$/.exec(root.getAttribute('transform')!)!.slice(1).map(Number);
    expect(x).toBeCloseTo(3, 10);
    expect(y).toBeCloseTo(-1.5, 10);

    // A pinch changes the scale, which the viewBox carries.
    move({ scale: 2, x: 12, y: 34 });
    expect(viewport.getAttribute('viewBox')).toBe('-2.36 -5.02 12 9');
    expect(root.hasAttribute('transform')).toBe(false);

    move({ scale: 2, x: 0, y: 0 });
    expect(viewport.getAttribute('viewBox')).toBe('-2.36 -5.02 12 9');
    act(() => {
      viewport.dispatchEvent(new MouseEvent('pointerup'));
    });
    expect(viewport.getAttribute('viewBox')).toBe('-2 -4 12 9');
    expect(root.hasAttribute('transform')).toBe(false);
  });

  it('should show the nodes the sanitizer checked, parsed once', async () => {
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
    render(
      <StrictMode>
        <SvgViewer artifact={{ ...geometry, content: `${geometry.content}\n<!-- one parse -->` }} />
      </StrictMode>,
    );
    await waitFor(() => {
      expect(viewerRoot().querySelectorAll('[data-slot="geometry"] path')).toHaveLength(1);
    });
    // Strict mode computes the drawing twice.
    expect(parse).toHaveBeenCalledTimes(2);
    parse.mockRestore();
  });

  it.each(['text <svg xmlns="http://www.w3.org/2000/svg"></svg>', '<svg></svg><svg></svg>', '<p>none</p>', ''])(
    'should refuse %j, which is not one SVG document',
    (content) => {
      const { getByRole } = render(<SvgViewer artifact={{ ...geometry, content }} />);
      expect(getByRole('alert').textContent).toBe('Invalid SVG document');
    },
  );

  it('should apply constant-screen stroke defaults to sanitized stroked geometry paths', async () => {
    render(<SvgViewer artifact={legacyStrokedGeometry} />);

    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledOnce();
    });

    expect(document.querySelector('script')).toBeNull();
    const geometryPath = viewerRoot().querySelector('[data-slot="geometry"] path');
    expect(geometryPath?.getAttribute('stroke')).toBe(testStrokeColor);
    expect(geometryPath?.getAttribute('vector-effect')).toBe('non-scaling-stroke');
    expect(geometryPath?.hasAttribute('stroke-width')).toBe(false);
  });

  it('should leave strokes scaling with zoom when the drawing declares physical stroke widths', async () => {
    const board: typeof geometry = {
      mimeType: 'image/svg+xml',
      content: `<svg viewBox="0 0 20 10" data-real-to-screen-transform="matrix(10,0,0,-10,0,0)" data-stroke-scaling="physical"><path d="M0 5H20" fill="none" stroke="${testStrokeColor}" stroke-width="1"/><path d="M0 0H20" fill="none" stroke="${testStrokeColor}" vector-effect="none"/></svg>`,
    };
    render(<SvgViewer artifact={board} />);

    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledOnce();
    });

    const [trace, text] = viewerRoot().querySelectorAll('[data-slot="geometry"] path');
    expect(trace?.hasAttribute('vector-effect')).toBe(false);
    expect(text?.getAttribute('vector-effect')).toBe('none');
  });

  it('should zoom about the pointer with the mouse wheel', async () => {
    render(<SvgViewer artifact={geometry} />);
    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledOnce();
    });

    const viewport = viewerRoot().querySelector('svg');
    if (!viewport) {
      throw new Error('expected the SVG viewport');
    }
    const wheelEvent = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -100,
      clientX: 120,
      clientY: 80,
    });
    act(() => {
      viewport.dispatchEvent(wheelEvent);
    });

    expect(wheelEvent.defaultPrevented).toBe(true);
    const [scale, point] = vi.mocked(panzoomInstance.zoomToPoint).mock.calls[0]!;
    expect(scale).toBeCloseTo(Math.exp(0.2), 12);
    expect([point.clientX, point.clientY]).toEqual([120, 80]);
  });

  it('should fit the SVG view when graphics sends its adapter fit', async () => {
    render(<SvgViewer artifact={geometry} />);
    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledOnce();
    });

    act(() => {
      fitView();
    });

    expect(panzoomInstance.zoomToPoint).toHaveBeenCalledWith(1, { clientX: 400, clientY: 300 });
    expect(panzoomInstance.pan).toHaveBeenCalledWith(0, 0, { animate: false });
  });

  it('should hand graphics a new adapter for a new drawing that resumes the pan and zoom', async () => {
    const { rerender } = render(<SvgViewer artifact={geometry} />);
    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledOnce();
    });
    const [root, options] = mocks.panzoom.mock.calls[0]!;
    act(() => {
      options.setTransform?.(root as SVGElement, { scale: 2, x: 12, y: 34 }, options);
    });

    rerender(<SvgViewer artifact={legacyStrokedGeometry} />);

    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledTimes(2);
    });
    expect(panzoomInstance.destroy).toHaveBeenCalledOnce();
    expect(mocks.views.size).toBe(1);
    expect(mocks.panzoom.mock.calls[1]![1]).toMatchObject({ startScale: 2, startX: 12, startY: 34 });
    expect(panzoomInstance.pan).toHaveBeenCalledWith(12, 34, { animate: false, force: true });
    // Each adapter hand-over also delivers the drawing's electrical read and its layers.
    const types = mocks.graphicsSend.mock.calls
      .map(([event]) => event.type)
      .filter((type) => type !== 'svgElectricalRead' && type !== 'svgLayersRead');
    expect(types.filter((type) => type === 'svgViewAttached')).toHaveLength(2);
    expect(types.at(-1)).toBe('cameraViewChanged');

    // A transform the destroyed instance applies late (panzoom defers it to a frame) no longer reaches the view.
    const sentBefore = mocks.graphicsSend.mock.calls.length;
    act(() => {
      options.setTransform?.(root as SVGElement, { scale: 40, x: 0, y: 0 }, options);
    });
    rerender(<SvgViewer artifact={geometry} />);
    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledTimes(3);
    });
    expect(mocks.panzoom.mock.calls[2]![1]).toMatchObject({ startScale: 2, startX: 12, startY: 34 });
    expect(mocks.graphicsSend.mock.calls.length).toBeGreaterThan(sentBefore);

    // Panzoom resumes the scale at pan (0, 0) a frame before the pan: a drawing that lands between keeps the pan.
    const [resumedRoot, resumed] = mocks.panzoom.mock.calls[2]!;
    act(() => {
      resumed.setTransform?.(resumedRoot as SVGElement, { scale: 2, x: 0, y: 0 }, resumed);
    });
    rerender(<SvgViewer artifact={legacyStrokedGeometry} />);
    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledTimes(4);
    });
    expect(mocks.panzoom.mock.calls[3]![1]).toMatchObject({ startScale: 2, startX: 12, startY: 34 });
  });

  it('should make each move before panzoom applies its start pan the start pan, so the deferred pan keeps it', () => {
    const container = document.createElement('div');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const root = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    root.id = 'panzoom-root';
    svg.append(root);
    container.append(svg);
    const adapter = createActor(
      createSvgViewAdapter({
        svg,
        container,
        verticalSpan: () => 1,
        initialTransform: { scale: 2, x: 12, y: 34 },
        onLayout: () => undefined,
      }),
    ).start();
    try {
      expect(panzoomInstance.pan).toHaveBeenCalledWith(12, 34, { animate: false, force: true });
      vi.mocked(panzoomInstance.getPan).mockReturnValue({ x: 0, y: 0 });
      adapter.send({ type: 'fit' });
      expect(panzoomInstance.setOptions).toHaveBeenLastCalledWith({ startX: 0, startY: 0 });
      vi.mocked(panzoomInstance.getPan).mockReturnValue({ x: 7, y: 8 });
      svg.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, cancelable: true }));
      expect(panzoomInstance.setOptions).toHaveBeenLastCalledWith({ startX: 7, startY: 8 });
    } finally {
      adapter.stop();
    }
  });

  it('should destroy Panzoom on unmount', async () => {
    const { unmount } = render(<SvgViewer artifact={geometry} />);
    await waitFor(() => {
      expect(mocks.panzoom).toHaveBeenCalledOnce();
    });

    unmount();

    expect(panzoomInstance.destroy).toHaveBeenCalledOnce();
  });
});

describe('SvgViewer electrical document (I4)', () => {
  const pcb = (content: string): typeof geometry => ({ mimeType: 'image/svg+xml', content });

  it('hands graphics the admitted document and injects the drawing without its metadata block', async () => {
    render(<SvgViewer artifact={pcb(pcbSvgWithElectrical(electricalDocumentText()))} />);
    await waitFor(() => {
      expect(lastSent('svgElectricalRead')).toBeDefined();
    });

    expect(lastSent('svgElectricalRead')?.electrical?.nets.map(({ name }) => name)).toEqual(['GND', 'U1.2']);
    expect(viewerRoot().querySelector('[data-slot="geometry"] path.pcb-trace')).not.toBeNull();
    expect(viewerRoot().querySelector('metadata')).toBeNull();
  });

  it.each([
    [
      'a block just over the 8 MiB limit',
      pcbSvgWithElectrical(electricalDocumentText({ producer: { name: 'x'.repeat(8 * 1024 * 1024) } })),
    ],
    [
      'a __proto__ id',
      pcbSvgWithElectrical(
        electricalDocumentText({ nets: [{ id: '__proto__', name: 'GND' }, electricalDocumentFixture.nets[1]] }),
      ),
    ],
    [
      'markup in a net name',
      pcbSvgWithElectrical(electricalDocumentText().replace('"GND"}', '"<img src=x onerror=alert(1)>"}')),
    ],
    [
      'a selector-breaking layer id that resolves to nothing',
      pcbSvgWithElectrical(
        electricalDocumentText().replace('"id":"layer:top"', String.raw`"id":"layer:top\"],svg{display:none}"`),
      ),
    ],
    ['a wrong version', pcbSvgWithElectrical(electricalDocumentText({ schemaVersion: 2 }))],
    [
      'markup in a second block after a safe one',
      pcbSvgWithElectrical(electricalDocumentText()).replace(
        '</metadata>',
        '</metadata><metadata data-tau-electrical="application/json">{"name":"<img src=x onerror=alert(1)>"}</metadata>',
      ),
    ],
  ])('renders the picture and leaves the document absent for %s, with one warning', async (_name, content) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(<SvgViewer artifact={pcb(content)} />);
    await waitFor(() => {
      expect(lastSent('svgElectricalRead')).toBeDefined();
    });

    expect(lastSent('svgElectricalRead')?.electrical).toBeUndefined();
    expect(viewerRoot().querySelector('[data-slot="geometry"] path.pcb-trace')).not.toBeNull();
    expect(viewerRoot().querySelector('metadata, img, style')).toBeNull();
    expect(viewerRoot().querySelector('[role="alert"]')).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  });

  it('reads a drawing that does not parse as having no electrical document', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const content = '<div>not a drawing</div>';
    const { getByRole } = render(<SvgViewer artifact={pcb(content)} />);

    expect(getByRole('alert', { name: 'Invalid SVG' })).toBeDefined();
    await waitFor(() => {
      expect(lastSent('svgElectricalRead')).toMatchObject({ content, electrical: undefined });
    });
  });
});
