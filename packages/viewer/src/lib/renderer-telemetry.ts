/**
 * The renderer's half of the span pipeline (D8, D21).
 *
 * Main-thread cost was outside the trace entirely: the worker's spans reached a
 * JSONL file while the frame that presented their geometry left no record. The
 * renderer produces the same `TelemetrySpanRecord` the worker does, under its
 * own producer identity, and buffers it — a browser tab has no host-visible
 * file to write, so the trace leaves through a manual export (OQ1's ruling in
 * D8: buffer and offer an export, nothing posted anywhere).
 *
 * The observers here are out-of-band by construction: nothing on the frame path
 * calls into this module except one `record` per presented model, and Long
 * Animation Frames are reported by the platform only for frames that already
 * blocked for 50 ms or more. I7's "no observer" clause scopes to the span
 * *producer* path — the worker's tracer and collector — not to this.
 */

import { randomUuid } from '@taucad/utils/id';
import type { TelemetryOrigin, TelemetrySpanRecord } from '@taucad/runtime';
import {
  flushViewerLongFrames,
  readViewerRendererMemory,
  subscribeViewerEvents,
  viewerGeometryDownloaded,
  viewerLongFrameBurst,
} from '#lib/viewer-events.js';
import type { ViewerTelemetryEvent } from '#lib/viewer-events.js';

/**
 * Subscribe to the viewer's closed events (the page's first renderer, context loss and restore, first frame,
 * long-frame bursts, geometry downloads). A subscriber that joins after the first renderer receives its
 * `renderer-created` at once, so each subscriber sees it exactly once. Count it only from a subscriber that lives as
 * long as the page: one that unsubscribes and subscribes again receives the replay again. The viewer only emits; the
 * host decides whether anything is reported. Nothing about the scene is in an event.
 *
 * @param handler - Called once per event; a throw is contained.
 * @returns The unsubscribe.
 * @public
 */
export const onViewerEvent = (handler: (event: ViewerTelemetryEvent) => void): (() => void) =>
  subscribeViewerEvents(handler);

/**
 * The live renderer's geometry and texture counts (`renderer.info.memory`), for a host's memory sample. Counts only.
 *
 * @returns The counts, or `undefined` before a renderer exists.
 * @public
 */
export const readRendererMemory = (): Readonly<{ geometries: number; textures: number }> | undefined =>
  readViewerRendererMemory();

// Geometry objects and their immutable content remain weakly owned by the CAD/viewer lifecycle.
const geometryReceipts = new WeakMap<Uint8Array<ArrayBuffer>, number>();

/**
 * Mark one runtime result at the dispatch boundary, before its CAD machine processes it.
 *
 * @public
 */
export const markGeometryReceipt = (content: Uint8Array<ArrayBuffer>): void => {
  geometryReceipts.set(content, performance.now());
  viewerGeometryDownloaded('glb');
};

/**
 * The runtime receipt in this realm, absent for imported or test-only geometry.
 *
 * @public
 */
export const geometryReceiptAt = (content: Uint8Array<ArrayBuffer>): number | undefined =>
  geometryReceipts.get(content);

/**
 * Renderer spans retained before the oldest are dropped.
 *
 * A Long Animation Frame is at least 50 ms, so this is minutes of a janky
 * session; the export is a manual act and nothing here is ever flushed
 * automatically, which is exactly why it must not grow without bound (I6).
 */
const maxRendererSpans = 500;

/** Minted once per page: `spanId` restarts at 0 in every realm, so identity is this plus the id (I5). */
const rendererOrigin: TelemetryOrigin = { label: 'renderer', instance: randomUuid() };

const spans: TelemetrySpanRecord[] = [];
let nextSpanId = 0;

/**
 * One renderer measurement, in this realm's `performance.now()` clock.
 *
 * @public
 */
export type RendererSpanInput = {
  /** Milliseconds since this realm's time origin. */
  readonly startTime: number;
  /** Milliseconds. */
  readonly duration: number;
  readonly attributes?: Readonly<Record<string, string | number | boolean>>;
};

/**
 * Retain one renderer span.
 *
 * @param name - Span name, `{subsystem}.{operation}` as the telemetry policy requires.
 * @param input - When it happened, how long it took, and what describes it.
 * @public
 */
export const recordRendererSpan = (name: string, input: RendererSpanInput): void => {
  spans.push({
    name,
    startTime: input.startTime,
    duration: input.duration,
    workerTimeOrigin: performance.timeOrigin,
    origin: rendererOrigin,
    /* Re-anchored per record for the same reason the worker re-anchors per flush: a realm that
     * slept or saw an NTP step reconciles on this, not on a time origin taken once at start. */
    epoch: Date.now() - performance.now(),
    detail: { spanId: String(nextSpanId++), ...input.attributes },
  });
  if (spans.length > maxRendererSpans) {
    spans.splice(0, spans.length - maxRendererSpans);
  }
};

/**
 * Every retained renderer span, oldest first.
 *
 * @public
 */
export const rendererSpans = (): readonly TelemetrySpanRecord[] => spans;

/**
 * Drop every retained renderer span. Exists for tests and for a fresh export.
 *
 * @public
 */
export const clearRendererSpans = (): void => {
  spans.length = 0;
};

/** The shape Chromium reports for `long-animation-frame`, which TypeScript's DOM lib does not declare. */
type LongAnimationFrameEntry = PerformanceEntry & {
  readonly blockingDuration?: number;
  readonly renderStart?: number;
  readonly scripts?: readonly unknown[];
};

/**
 * Record every Long Animation Frame as a span until the returned stop is called.
 *
 * @returns An idempotent unsubscribe; a no-op where the entry type is unsupported.
 * @public
 */
export const observeLongAnimationFrames = (): (() => void) => {
  if (!('PerformanceObserver' in globalThis)) {
    return () => undefined;
  }
  const observer = new PerformanceObserver((list) => {
    const entries = list.getEntries() as LongAnimationFrameEntry[];
    /* Summed into at most one viewer event per window (FR-17: never per frame). */
    viewerLongFrameBurst(entries.reduce((total, entry) => total + entry.duration, 0));
    for (const entry of entries) {
      recordRendererSpan('renderer.long-animation-frame', {
        startTime: entry.startTime,
        duration: entry.duration,
        attributes: {
          blockingDuration: entry.blockingDuration ?? 0,
          scriptCount: entry.scripts?.length ?? 0,
          ...(entry.renderStart === undefined ? {} : { renderDelay: entry.renderStart - entry.startTime }),
        },
      });
    }
  });
  try {
    /* `buffered` collects the frames that blocked before this ran, which on a cold open is where
     * the interesting ones are. Only Chromium reports the type; elsewhere the observe throws and
     * the renderer simply contributes the spans it does have. */
    observer.observe({ type: 'long-animation-frame', buffered: true });
  } catch {
    return () => undefined;
  }
  return () => {
    observer.disconnect();
    flushViewerLongFrames();
  };
};

/**
 * Serialize spans as the JSONL the desktop sink writes, one span per line.
 *
 * @param records - Spans from any producer, in any order.
 * @returns The file body, ordered on the absolute clock so producers interleave correctly.
 * @public
 */
export const telemetryJsonl = (records: readonly TelemetrySpanRecord[]): string =>
  [...records]
    .sort((left, right) => left.epoch + left.startTime - (right.epoch + right.startTime))
    .map((record) => JSON.stringify(record))
    .join('\n');
