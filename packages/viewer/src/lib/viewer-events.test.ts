import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  markGeometryReceipt,
  observeLongAnimationFrames,
  onViewerEvent,
  readRendererMemory,
} from '#lib/renderer-telemetry.js';
import type { ViewerTelemetryEvent } from '#lib/viewer-events.js';
import {
  longFrameWindow,
  resetViewerEvents,
  viewerContextLost,
  viewerFirstFrame,
  viewerGeometryDownloaded,
  viewerLongFrameBurst,
  viewerRendererCreated,
  viewerUploadStarted,
} from '#lib/viewer-events.js';

const webgl = { backend: 'webgl', rasterizer: 'hardware' } as const;
const webgpu = { backend: 'webgpu', rasterizer: 'hardware' } as const;
const unsubscribes: Array<() => void> = [];
const listen = (): ViewerTelemetryEvent[] => {
  const seen: ViewerTelemetryEvent[] = [];
  unsubscribes.push(onViewerEvent((event) => seen.push(event)));
  return seen;
};

afterEach(() => {
  for (const unsubscribe of unsubscribes.splice(0)) {
    unsubscribe();
  }
  resetViewerEvents();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('viewer events (FR-17)', () => {
  it('should report a context loss and its restore on the next renderer, once', () => {
    const seen = listen();
    viewerRendererCreated(webgpu);
    viewerContextLost();
    viewerRendererCreated(webgl);
    viewerRendererCreated(webgl);
    expect(seen).toEqual([
      { event: 'renderer-created', backend: 'webgpu', rasterizer: 'hardware' },
      { event: 'context-lost', backend: 'webgpu', rasterizer: 'hardware' },
      { event: 'context-restored', backend: 'webgl', rasterizer: 'hardware' },
    ]);
  });

  it('should label a lost WebGL 2 context with the renderer tier, though the node renderer reports it as a device loss', () => {
    const seen = listen();
    viewerRendererCreated({ backend: 'webgl', rasterizer: 'software' });
    viewerContextLost();
    expect(seen).toContainEqual({ event: 'context-lost', backend: 'webgl', rasterizer: 'software' });
  });

  it('should send nothing for a loss before a renderer exists', () => {
    const seen = listen();
    viewerContextLost();
    expect(seen).toEqual([]);
  });

  it('should give each subscriber the page first renderer exactly once, even one that subscribes after it', () => {
    const early = listen();
    viewerRendererCreated({ backend: 'webgl', rasterizer: 'software' });
    const late = listen();
    viewerRendererCreated(webgpu);
    const created = { event: 'renderer-created', backend: 'webgl', rasterizer: 'software' };
    expect(early).toEqual([created]);
    expect(late).toEqual([created]);
  });

  it('should report an adapter that names no rasterizer as unknown, not hardware', () => {
    const seen = listen();
    viewerRendererCreated({ backend: 'webgl', rasterizer: 'hardware', rasterizerReported: false });
    viewerGeometryDownloaded('glb');
    expect(seen).toEqual([
      { event: 'renderer-created', backend: 'webgl', rasterizer: 'unknown' },
      { event: 'download', backend: 'webgl', rasterizer: 'unknown', format: 'glb' },
    ]);
  });

  it('should label the first frame with the renderer the page created, not the caller', () => {
    const seen = listen();
    viewerFirstFrame({ duration: 1, triangles: 1 });
    viewerRendererCreated({ backend: 'webgl', rasterizer: 'software' });
    seen.length = 0;
    viewerFirstFrame({ duration: 40, triangles: 1200 });
    expect(seen).toEqual([
      { event: 'first-frame', backend: 'webgl', rasterizer: 'software', duration: 40, triangles: 1200 },
    ]);
  });

  it('should report a geometry download and one burst per long-frame batch once a renderer exists', () => {
    let deliver: ((list: { getEntries(): unknown[] }) => void) | undefined;
    vi.stubGlobal(
      'PerformanceObserver',
      class {
        public readonly observe = vi.fn();
        public readonly disconnect = vi.fn();
        public constructor(callback: (list: { getEntries(): unknown[] }) => void) {
          deliver = callback;
        }
      },
    );
    const seen = listen();
    const stop = observeLongAnimationFrames();
    markGeometryReceipt(new Uint8Array(4));
    deliver?.({ getEntries: () => [{ startTime: 0, duration: 60 }] });
    expect(seen).toEqual([]);

    viewerRendererCreated(webgl);
    markGeometryReceipt(new Uint8Array(4));
    deliver?.({
      getEntries: () => [
        { startTime: 0, duration: 60 },
        { startTime: 70, duration: 80 },
      ],
    });
    stop();
    expect(seen).toEqual([
      { event: 'renderer-created', backend: 'webgl', rasterizer: 'hardware' },
      { event: 'download', backend: 'webgl', rasterizer: 'hardware', format: 'glb' },
      { event: 'long-frame-burst', backend: 'webgl', rasterizer: 'hardware', duration: 140 },
    ]);
  });

  it('should sum long-frame batches into one event per window, never one per batch', () => {
    vi.useFakeTimers();
    const seen = listen();
    viewerRendererCreated(webgl);
    seen.length = 0;
    for (let batch = 0; batch < 200; batch++) {
      viewerLongFrameBurst(60);
    }
    expect(seen).toEqual([]);

    vi.advanceTimersByTime(longFrameWindow);
    expect(seen).toEqual([{ event: 'long-frame-burst', backend: 'webgl', rasterizer: 'hardware', duration: 12_000 }]);

    viewerLongFrameBurst(70);
    vi.advanceTimersByTime(longFrameWindow - 1);
    expect(seen).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual([
      { event: 'long-frame-burst', backend: 'webgl', rasterizer: 'hardware', duration: 12_000 },
      { event: 'long-frame-burst', backend: 'webgl', rasterizer: 'hardware', duration: 70 },
    ]);
  });

  it('should send the summed long frames before the backend changes', () => {
    vi.useFakeTimers();
    const seen = listen();
    viewerRendererCreated(webgpu);
    viewerLongFrameBurst(50);
    viewerRendererCreated(webgl);
    viewerLongFrameBurst(80);
    vi.advanceTimersByTime(longFrameWindow);
    expect(seen).toEqual([
      { event: 'renderer-created', backend: 'webgpu', rasterizer: 'hardware' },
      { event: 'long-frame-burst', backend: 'webgpu', rasterizer: 'hardware', duration: 50 },
      { event: 'long-frame-burst', backend: 'webgl', rasterizer: 'hardware', duration: 80 },
    ]);
  });

  it('should hold no long frames when no host listens', () => {
    vi.useFakeTimers();
    viewerRendererCreated(webgl);
    viewerLongFrameBurst(60);
    const seen = listen();
    vi.advanceTimersByTime(longFrameWindow);
    expect(seen.filter(({ event }) => event === 'long-frame-burst')).toEqual([]);
  });

  it('should contain a handler that throws', () => {
    unsubscribes.push(
      onViewerEvent(() => {
        throw new Error('host bug');
      }),
    );
    const seen = listen();
    expect(() => {
      viewerRendererCreated(webgl);
      viewerContextLost();
    }).not.toThrow();
    expect(seen).toHaveLength(2);
  });

  it('should mark the start of a GPU upload on the current backend, and nothing before a renderer exists', () => {
    const seen = listen();
    viewerUploadStarted();
    viewerRendererCreated(webgl);
    viewerUploadStarted();

    expect(seen).toEqual([
      { event: 'renderer-created', backend: 'webgl', rasterizer: 'hardware' },
      { event: 'upload-start', backend: 'webgl', rasterizer: 'hardware' },
    ]);
  });

  it('should read the live renderer counts on demand, and contain a failing read', () => {
    expect(readRendererMemory()).toBeUndefined();
    viewerRendererCreated(webgl, () => ({ geometries: 4, textures: 2 }));
    expect(readRendererMemory()).toEqual({ geometries: 4, textures: 2 });
    viewerRendererCreated(webgl, () => {
      throw new Error('lost');
    });
    expect(readRendererMemory()).toBeUndefined();
  });
});
