/**
 * The viewer's closed events (runtime observability FR-17): the page's first renderer, context loss and restore, the
 * first frame of a presented model, a burst of long animation frames, and a geometry download into the renderer.
 * Nothing about the scene leaves: an event carries its kind, the graphics backend, whether it rasterizes in hardware or
 * software, and at most a duration, a triangle count and a format.
 *
 * The viewer emits; it never reports. A host subscribes through `onViewerEvent` (`#lib/renderer-telemetry.js`) and
 * decides whether anything is sent, so the package has no telemetry dependency and a standalone viewer sends nothing.
 *
 * @module
 */

import { Topic } from '@taucad/events';
import type { ResolvedGraphicsBackend } from '#graphics/graphics-settings.js';
import type { RenderTier } from '#graphics/three/render-tier.js';

/** The renderer an event is about: its graphics API and its rasterizer. */
type ViewerRenderer = Pick<RenderTier, 'backend' | 'rasterizer'>;

/**
 * One viewer event, as a host receives it.
 *
 * @public
 */
export type ViewerTelemetryEvent = Readonly<{
  /**
   * `upload-start` marks the moment the viewer starts preparing received geometry for the GPU. It is a local
   * phase marker for a host's crash record, not a counted event. `renderer-created` is sent once per page, for the
   * first renderer a host sees, so a count of it is a count of viewer sessions.
   */
  event:
    | 'renderer-created'
    | 'context-lost'
    | 'context-restored'
    | 'first-frame'
    | 'long-frame-burst'
    | 'download'
    | 'upload-start';
  backend: ResolvedGraphicsBackend;
  /** Whether the renderer rasterizes on the GPU or the CPU; absent before the page created a renderer. */
  rasterizer?: RenderTier['rasterizer'];
  /** Milliseconds: receipt to first frame, or the burst's total frame time. */
  duration?: number;
  /** Delivered triangles of the presented model. */
  triangles?: number;
  /** The downloaded geometry's format. */
  format?: string;
}>;

/* A host handler that throws never reaches the frame path. */
const topic = new Topic<ViewerTelemetryEvent>({ name: 'viewer-telemetry', onError: () => undefined });
let lastRenderer: ViewerRenderer | undefined;
let rendererCreatedSent = false;
/** The live renderer's `info.memory`, read on demand; absent until a canvas creates a renderer. */
let readMemory: (() => Readonly<{ geometries: number; textures: number }>) | undefined;
let contextLostPending = false;

/**
 * Long frames are summed over this window and leave as one event. The platform delivers a batch whenever frames
 * block, which on software rendering is nearly every frame, so one event per batch was one event per frame.
 * Milliseconds.
 */
export const longFrameWindow = 30_000;
let pendingLongFrames: (ViewerRenderer & { duration: number }) | undefined;
let longFrameTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Subscribe to viewer events.
 *
 * @param handler - Called once per event.
 * @returns The unsubscribe.
 */
export const subscribeViewerEvents = (handler: (event: ViewerTelemetryEvent) => void): (() => void) =>
  topic.subscribe(handler);

/**
 * Emit one event, without building anything when no host listens.
 *
 * @param build - The event, built only for a listener.
 */
const emit = (build: () => ViewerTelemetryEvent | undefined): void => {
  if (topic.size === 0) {
    return;
  }
  const event = build();
  if (event !== undefined) {
    topic.emit(event);
  }
};

/**
 * The remembered renderer's rasterizer, as an optional event field.
 *
 * @returns The field, or nothing before a renderer exists.
 */
const optionalRasterizer = (): Pick<ViewerTelemetryEvent, 'rasterizer'> =>
  lastRenderer === undefined ? {} : { rasterizer: lastRenderer.rasterizer };

/**
 * A canvas initialised its renderer. The first one a host sees is reported once, for a per-session count; after a
 * context loss on this page, a later one is the restore.
 *
 * @param renderer - The backend and rasterizer of the renderer's tier.
 * @param memory - Reads the renderer's `info.memory` counts; kept for {@link readViewerRendererMemory}.
 */
export const viewerRendererCreated = (
  renderer: ViewerRenderer,
  memory?: () => Readonly<{ geometries: number; textures: number }>,
): void => {
  const created: ViewerRenderer = { backend: renderer.backend, rasterizer: renderer.rasterizer };
  lastRenderer = created;
  readMemory = memory;
  if (!rendererCreatedSent && topic.size > 0) {
    rendererCreatedSent = true;
    emit(() => ({ event: 'renderer-created', ...created }));
  }
  if (contextLostPending) {
    contextLostPending = false;
    emit(() => ({ event: 'context-restored', ...created }));
  }
};

/**
 * The renderer lost its GPU device or WebGL context.
 *
 * @param backend - The backend that lost it.
 */
export const viewerContextLost = (backend: ResolvedGraphicsBackend): void => {
  contextLostPending = true;
  emit(() => ({ event: 'context-lost', backend, ...optionalRasterizer() }));
};

/**
 * A model reached its first presented frame. It is labelled with the renderer the page created, not by the caller:
 * the mesh knows only its material family, which is `webgpu` on the node renderer's WebGL 2 backend too.
 *
 * @param input - Receipt-to-frame milliseconds and delivered triangles.
 */
export const viewerFirstFrame = (input: Readonly<{ duration: number; triangles: number }>): void => {
  emit(() => (lastRenderer === undefined ? undefined : { event: 'first-frame', ...lastRenderer, ...input }));
};

/**
 * Send the long frames summed so far as one event, if there are any.
 */
export const flushViewerLongFrames = (): void => {
  if (longFrameTimer !== undefined) {
    clearTimeout(longFrameTimer);
    longFrameTimer = undefined;
  }
  const pending = pendingLongFrames;
  pendingLongFrames = undefined;
  if (pending !== undefined) {
    emit(() => ({ event: 'long-frame-burst', ...pending }));
  }
};

/**
 * One batch of long animation frames, as the platform delivered it. Batches are summed and leave as at most one
 * event per backend per `longFrameWindow`, never one per batch or per frame. Dropped until a renderer exists,
 * since the event is about the viewer's backend, and when no host listens.
 *
 * @param duration - The batch's total frame milliseconds.
 */
export const viewerLongFrameBurst = (duration: number): void => {
  const renderer = lastRenderer;
  if (renderer === undefined || topic.size === 0) {
    return;
  }
  if (
    pendingLongFrames !== undefined &&
    (pendingLongFrames.backend !== renderer.backend || pendingLongFrames.rasterizer !== renderer.rasterizer)
  ) {
    flushViewerLongFrames();
  }
  pendingLongFrames = { ...renderer, duration: (pendingLongFrames?.duration ?? 0) + duration };
  longFrameTimer ??= setTimeout(flushViewerLongFrames, longFrameWindow);
};

/**
 * A runtime result's geometry reached the renderer.
 *
 * @param format - The geometry's format.
 */
export const viewerGeometryDownloaded = (format: string): void => {
  emit(() => (lastRenderer === undefined ? undefined : { event: 'download', ...lastRenderer, format }));
};

/**
 * The viewer started preparing a received geometry for the GPU: the step a phone may not survive. Emitted before the
 * work, so a host can record it first.
 */
export const viewerUploadStarted = (): void => {
  emit(() => (lastRenderer === undefined ? undefined : { event: 'upload-start', ...lastRenderer }));
};

/**
 * The live renderer's geometry and texture counts, read now. Counts only; nothing about the scene.
 *
 * @returns The counts, or `undefined` before a renderer exists or when the read fails.
 */
export const readViewerRendererMemory = (): Readonly<{ geometries: number; textures: number }> | undefined => {
  try {
    return readMemory?.();
  } catch {
    return undefined;
  }
};

/** Test seam: forget the remembered renderer, the sent renderer event, any pending context loss and unsent long frames. */
export const resetViewerEvents = (): void => {
  if (longFrameTimer !== undefined) {
    clearTimeout(longFrameTimer);
    longFrameTimer = undefined;
  }
  pendingLongFrames = undefined;
  lastRenderer = undefined;
  rendererCreatedSent = false;
  readMemory = undefined;
  contextLostPending = false;
};
