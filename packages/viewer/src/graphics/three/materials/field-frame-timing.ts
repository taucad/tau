/**
 * The field's frame clock (WGSL field render performance blueprint, Finding 1 and work package FP-0): the GPU time of
 * the passes that marched the field in a frame, and how many marches the frame drew.
 *
 * Where the device has `timestamp-query`, the clock turns on Three's timestamp tracking while it lives and reads each
 * render pass's own GPU time, so main-thread delay never enters the measurement. Elsewhere it times
 * `onSubmittedWorkDone` from the moment it is asked, labelled `submitted-work-done`: that envelope still includes any
 * main-thread delay before its promise settles. A march is one draw of the presenter's proxy box in any pass (scene,
 * pick, emphasis), counted from the mesh's `onBeforeRender`.
 */

import type { Object3D } from 'three';

/**
 * How a frame's GPU time was measured.
 *
 * @public
 */
export type FieldTimingMethod = 'timestamp-query' | 'submitted-work-done';

/**
 * One render pass that marched the field.
 *
 * @public
 */
export type FieldPassTiming = Readonly<{
  /** The pass's label, from {@link FieldFrameClock.setPass}; `scene` unless the host names its passes. */
  label: string;
  /** The pass's GPU time in milliseconds; `undefined` when the method cannot isolate a pass. */
  milliseconds: number | undefined;
  /** Draws of the field in the pass. */
  marches: number;
}>;

/**
 * One measured frame.
 *
 * @public
 */
export type FieldFrameTiming = Readonly<{
  method: FieldTimingMethod;
  /** GPU time of every render pass of the frame (timestamps), or the submitted-work envelope. */
  frameMilliseconds: number;
  /**
   * GPU time of the passes that marched the field. With timestamps, the sum of those passes; otherwise the envelope.
   * Today the field is marched inside the scene pass, so this includes the rest of that pass's draws.
   */
  traceMilliseconds: number;
  /** Draws of the field in the frame. */
  marches: number;
  passes: readonly FieldPassTiming[];
}>;

/**
 * Measures the frames of one presenter on one renderer.
 *
 * @public
 */
export type FieldFrameClock = Readonly<{
  method: FieldTimingMethod;
  /** Label the passes that follow, until the next call. */
  setPass: (label: string) => void;
  /**
   * Measure the frame drawn since the previous call, once the renderer has submitted it.
   *
   * @returns The frame's timing, or `undefined` when nothing could be measured (no device, or the clock was disposed).
   */
  measure: () => Promise<FieldFrameTiming | undefined>;
  /** Restore the mesh's hook and the renderer's timestamp tracking. */
  dispose: () => void;
}>;

/** The parts of Three's WebGPU renderer and backend the clock reads; duck-typed, as Three's types omit them. */
type TimestampPool = Readonly<{ timestamps?: Map<string, number> }>;
type ClockBackend = {
  trackTimestamp?: boolean;
  device?: Readonly<{ queue?: Readonly<{ onSubmittedWorkDone?: () => Promise<void> }> }>;
  timestampQueryPool?: Readonly<Record<string, TimestampPool | undefined>>;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Three's backend method name.
  getTimestampUID?: (context: unknown) => string | undefined;
};
type ClockRenderer = Readonly<{
  backend?: ClockBackend;
  hasFeature?: (name: string) => boolean;
  resolveTimestampsAsync?: (type?: string) => Promise<number | undefined>;
}>;

type MarchedPass = { label: string; uid: string | undefined; marches: number };

const readBackend = (renderer: unknown): ClockBackend | undefined => {
  const backend = (renderer as ClockRenderer | undefined)?.backend;
  return typeof backend === 'object' ? backend : undefined;
};

/**
 * Whether a renderer can time its passes with timestamp queries.
 *
 * @param renderer - Three's renderer.
 * @returns `true` for a WebGPU renderer whose device has `timestamp-query`.
 * @public
 */
export const hasFieldTimestamps = (renderer: unknown): boolean => {
  const candidate = renderer as ClockRenderer | undefined;
  try {
    return (
      typeof candidate?.resolveTimestampsAsync === 'function' &&
      readBackend(renderer)?.getTimestampUID !== undefined &&
      candidate.hasFeature?.('timestamp-query') === true
    );
  } catch {
    // Three throws when asked before its backend initialised.
    return false;
  }
};

/**
 * Start timing a presenter's frames.
 *
 * @param renderer - Three's renderer that draws the presenter.
 * @param mesh - The presenter's proxy box.
 * @returns The clock; dispose it when the presenter leaves the screen.
 * @public
 */
export const createFieldFrameClock = (renderer: unknown, mesh: Object3D): FieldFrameClock => {
  const backend = readBackend(renderer);
  const clockRenderer = renderer as ClockRenderer;
  const method: FieldTimingMethod = hasFieldTimestamps(renderer) ? 'timestamp-query' : 'submitted-work-done';
  const previousTracking = backend?.trackTimestamp;
  if (method === 'timestamp-query' && backend !== undefined) {
    backend.trackTimestamp = true;
  }
  let label = 'scene';
  let marched: MarchedPass[] = [];
  let isDisposed = false;

  const previousHook = mesh.onBeforeRender;
  const hook: Object3D['onBeforeRender'] = function (this: Object3D, ...input) {
    const context: unknown = Reflect.get(
      input[0] as unknown as Readonly<Record<string, unknown>>,
      '_currentRenderContext',
    );
    let uid: string | undefined;
    if (method === 'timestamp-query' && context !== null && context !== undefined) {
      uid = backend?.getTimestampUID?.(context);
    }
    const last = marched.at(-1);
    if (last?.label === label && last.uid === uid) {
      last.marches += 1;
    } else {
      marched.push({ label, uid, marches: 1 });
    }
    previousHook.apply(this, input);
  };
  mesh.onBeforeRender = hook;

  const measureTimestamps = async (passes: readonly MarchedPass[]): Promise<FieldFrameTiming | undefined> => {
    const frameMilliseconds = await clockRenderer.resolveTimestampsAsync?.('render');
    if (isDisposed || frameMilliseconds === undefined) {
      return undefined;
    }
    const timestamps = backend?.timestampQueryPool?.['render']?.timestamps;
    const timed = passes.map((pass) => ({
      label: pass.label,
      marches: pass.marches,
      milliseconds: pass.uid === undefined ? undefined : timestamps?.get(pass.uid),
    }));
    const isolated = timed.every((pass) => pass.milliseconds !== undefined);
    return {
      method,
      frameMilliseconds,
      traceMilliseconds: isolated ? timed.reduce((sum, pass) => sum + (pass.milliseconds ?? 0), 0) : frameMilliseconds,
      marches: timed.reduce((sum, pass) => sum + pass.marches, 0),
      passes: timed,
    };
  };

  const measureEnvelope = async (passes: readonly MarchedPass[]): Promise<FieldFrameTiming | undefined> => {
    const queue = backend?.device?.queue;
    if (queue?.onSubmittedWorkDone === undefined) {
      return undefined;
    }
    const submitted = performance.now();
    await queue.onSubmittedWorkDone();
    if (isDisposed) {
      return undefined;
    }
    const milliseconds = performance.now() - submitted;
    return {
      method,
      frameMilliseconds: milliseconds,
      traceMilliseconds: milliseconds,
      marches: passes.reduce((sum, pass) => sum + pass.marches, 0),
      passes: passes.map((pass) => ({ label: pass.label, marches: pass.marches, milliseconds: undefined })),
    };
  };

  return {
    method,
    setPass(next) {
      label = next;
    },
    async measure() {
      const passes = marched;
      marched = [];
      if (isDisposed) {
        return undefined;
      }
      return method === 'timestamp-query' ? measureTimestamps(passes) : measureEnvelope(passes);
    },
    dispose() {
      if (isDisposed) {
        return;
      }
      isDisposed = true;
      if (mesh.onBeforeRender === hook) {
        mesh.onBeforeRender = previousHook;
      }
      if (method === 'timestamp-query' && backend !== undefined) {
        backend.trackTimestamp = previousTracking;
      }
    },
  };
};
