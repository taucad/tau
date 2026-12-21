import { checkFieldProgram } from '@taucad/field-core';
import type { FieldProgram, FieldUniformValue } from '@taucad/field-core';
import { FieldGpuError, createFieldGpuSampler } from '@taucad/field-core/gpu';
import type { FieldGpu, FieldGpuSampler, FieldGpuSamplerOptions } from '@taucad/field-core/gpu';
import type { FieldGrid } from '@taucad/field-core/mesh';
import type { DesktopFieldSamplerAnswer } from '@taucad/types/desktop-field-sampling';

/**
 * The window's half of field sampling on Tau Desktop (go-live FLD-5), run in a dedicated worker: a kernel utility,
 * which has no WebGPU, opens each mesher job here and this worker samples it on its own `navigator.gpu` with
 * `createFieldGpuSampler`. Results are copied, never transferred: Electron's utility end receives no data at all for a
 * message that transfers an `ArrayBuffer`, with no error on either side. WebGPU only: a window
 * without an adapter refuses with `GPU_UNAVAILABLE`.
 *
 * @module
 */

/** The part of a DOM `MessagePort` the server uses (Electron adds its `close` event). */
export type FieldSamplingPort = {
  /** No transfer list: a transferred `ArrayBuffer` empties the message on Electron's utility end. */
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  addEventListener(type: 'close', listener: () => void): void;
  start(): void;
};

/** What the server opens a job with: `createFieldGpuSampler` by default. */
export type OpenFieldGpuSampler = (program: FieldProgram, options: FieldGpuSamplerOptions) => Promise<FieldGpuSampler>;

/** Options of {@link serveFieldSampling}. */
export type ServeFieldSamplingOptions = Readonly<{
  /** This worker's `navigator.gpu`; `undefined` where it has none, which refuses every job unavailable. */
  gpu: FieldGpu | undefined;
  /** The sampler factory, injectable for tests. */
  open?: OpenFieldGpuSampler;
}>;

type Job = { readonly abort: AbortController; sampler?: FieldGpuSampler };

const recordOf = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;

const isVector = (value: unknown, check: (component: unknown) => boolean): boolean =>
  Array.isArray(value) && value.length === 3 && value.every((component) => check(component));

const isFinite = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value);

const readGrid = (value: unknown): FieldGrid | undefined => {
  const grid = recordOf(value);
  return grid !== undefined &&
    isVector(grid['origin'], isFinite) &&
    isFinite(grid['cell']) &&
    (grid['cell'] as number) > 0 &&
    isVector(grid['nodes'], (nodes) => Number.isSafeInteger(nodes) && (nodes as number) > 0)
    ? (grid as unknown as FieldGrid)
    : undefined;
};

/**
 * The options of one `open` request, or `undefined` when the request is malformed: a program the field contract
 * refuses, a grid that is not three positive node counts, or a clock that is not finite.
 */
const readOpen = (
  request: Readonly<Record<string, unknown>>,
):
  | Readonly<{
      program: FieldProgram;
      grid: FieldGrid;
      values?: Readonly<Record<string, FieldUniformValue>>;
      time?: number;
    }>
  | undefined => {
  const { program, values, time } = request;
  const grid = readGrid(request['grid']);
  if (grid === undefined || checkFieldProgram(program).length > 0) {
    return undefined;
  }
  if ((time !== undefined && !isFinite(time)) || (values !== undefined && recordOf(values) === undefined)) {
    return undefined;
  }
  return {
    program: program as FieldProgram,
    grid,
    ...(values === undefined ? {} : { values: values as Readonly<Record<string, FieldUniformValue>> }),
    ...(time === undefined ? {} : { time: time as number }),
  };
};

/**
 * Serve field sampling on one kernel utility's channel until it closes.
 *
 * @param port - The worker's end of the channel main brokered.
 * @param options - The worker's GPU, and optionally the sampler factory.
 */
export const serveFieldSampling = (port: FieldSamplingPort, options: ServeFieldSamplingOptions): void => {
  const open = options.open ?? createFieldGpuSampler;
  const jobs = new Map<number, Job>();

  const answer = (message: DesktopFieldSamplerAnswer): void => {
    port.postMessage(message);
  };
  const refuse = (id: number, error: unknown, call?: number): void => {
    answer({
      kind: 'refused',
      id,
      code: error instanceof FieldGpuError ? error.code : 'GPU_FAILED',
      message: error instanceof Error ? error.message : String(error),
      ...(call === undefined ? {} : { call }),
    });
  };
  const drop = (id: number): void => {
    const job = jobs.get(id);
    jobs.delete(id);
    job?.abort.abort();
    job?.sampler?.destroy();
  };

  const openJob = async (id: number, request: Readonly<Record<string, unknown>>): Promise<void> => {
    if (jobs.has(id)) {
      refuse(id, new FieldGpuError('GPU_FAILED', 'this window already holds a job with that id.'));
      return;
    }
    const job = readOpen(request);
    if (job === undefined) {
      refuse(id, new FieldGpuError('GPU_FAILED', 'the kernel sent a job this window cannot read.'));
      return;
    }
    const state: Job = { abort: new AbortController() };
    jobs.set(id, state);
    try {
      const sampler = await open(job.program, {
        ...job,
        ...(options.gpu === undefined ? {} : { gpu: options.gpu }),
        signal: state.abort.signal,
      });
      if (state.abort.signal.aborted || jobs.get(id) !== state) {
        // Cancelled while the last slab ran: the utility stopped listening, so free the job and say nothing.
        sampler.destroy();
        return;
      }
      state.sampler = sampler;
      const { values, adapter, time } = sampler;
      answer({ kind: 'opened', id, api: 'webgpu', adapter, time, values });
    } catch (error) {
      if (jobs.get(id) === state) {
        jobs.delete(id);
        refuse(id, error);
      }
    }
  };

  const runPoints = async (
    id: number,
    { kind, call, points }: Readonly<{ kind: 'gradients' | 'materials'; call: number; points: unknown }>,
  ): Promise<void> => {
    const sampler = jobs.get(id)?.sampler;
    try {
      if (sampler === undefined) {
        throw new FieldGpuError('GPU_FAILED', 'this window holds no open job with that id.');
      }
      if (!(points instanceof Float32Array)) {
        throw new FieldGpuError('GPU_FAILED', 'the kernel sent points this window cannot read.');
      }
      const result = await sampler[kind](points);
      if (jobs.get(id)?.sampler === sampler) {
        answer({ kind: 'points', id, call, result });
      }
    } catch (error) {
      // A pass that failed because its job was cancelled meanwhile has nobody waiting for it.
      if (sampler === undefined || jobs.get(id)?.sampler === sampler) {
        refuse(id, error, call);
      }
    }
  };

  port.addEventListener('message', ({ data }) => {
    const request = recordOf(data);
    const id = request?.['id'];
    if (request === undefined || typeof id !== 'number' || !Number.isSafeInteger(id)) {
      return;
    }
    const { kind, call } = request;
    if (kind === 'open') {
      void openJob(id, request);
    } else if ((kind === 'gradients' || kind === 'materials') && typeof call === 'number') {
      void runPoints(id, { kind, call, points: request['points'] });
    } else if (kind === 'cancel' || kind === 'destroy') {
      // `cancel` stops a grid pass between slabs; `destroy` frees the job. Both are idempotent.
      drop(id);
    }
  });
  // The utility exited or main closed the channel: nobody will destroy these jobs, so free them here.
  port.addEventListener('close', () => {
    // Deleting the current entry while iterating a Map is safe.
    for (const id of jobs.keys()) {
      drop(id);
    }
  });
  port.start();
};
