/**
 * Field sampling on Tau Desktop: the kernel utility has no WebGPU, so the WGSL kernel's mesher opens each job on a
 * window's GPU (`createWgslKernel({ openFieldSampler })`). Main only brokers: each kernel utility gets a control port
 * in its boot frame, and on request main hands it one end of a fresh channel whose other end goes to the most recent
 * window that serves sampling. Grid values and point results then travel directly between the utility and the window;
 * no sampling bytes pass through main.
 *
 * @module
 */

/** The name of the kernel utility's control port in its boot frame's `applicationPortIndices`. */
export const desktopFieldSamplingPortName = 'fieldSampling';

/** Fixed IPC routes between main and a window that serves sampling. */
export const desktopFieldSamplingChannels = {
  /** Renderer to main: this window serves field sampling. */
  serve: 'tau:field-sampling:serve',
  /** Renderer to main: this window no longer serves field sampling. */
  stop: 'tau:field-sampling:stop',
  /** Main to renderer, relayed into the page with one `MessagePort`: the window's end of a utility's channel. */
  port: 'tau:field-sampling:port',
} as const;

/** What the kernel utility posts on its control port: ask main for a channel to a serving window. */
export type DesktopFieldSamplingConnect = { readonly kind: 'connect'; readonly id: number };

/** Main's answer on the control port: a channel (its port rides with the message), or why there is none. */
export type DesktopFieldSamplingConnection =
  | { readonly kind: 'connected'; readonly id: number }
  | { readonly kind: 'unavailable'; readonly id: number; readonly reason: string };

/** The sampling grid of one job, as `@taucad/field-core/mesh`'s `FieldGrid`. */
export type DesktopFieldGrid = {
  readonly origin: readonly [number, number, number];
  readonly cell: number;
  readonly nodes: readonly [number, number, number];
};

/**
 * What the utility posts to the window on a sampling channel. `id` is the job; `call` numbers a job's point passes
 * from 1. `program` is the field artifact's `FieldProgram`, which the window checks before it samples.
 */
export type DesktopFieldSamplerRequest =
  | {
      readonly kind: 'open';
      readonly id: number;
      readonly program: unknown;
      readonly grid: DesktopFieldGrid;
      readonly values?: Readonly<Record<string, unknown>>;
      readonly time?: number;
    }
  | {
      readonly kind: 'gradients' | 'materials';
      readonly id: number;
      readonly call: number;
      readonly points: Float32Array;
    }
  /** `cancel` stops a job that is still opening; `destroy` frees an open one. Both are idempotent. */
  | { readonly kind: 'cancel' | 'destroy'; readonly id: number };

/** What the window answers, for the job (and point pass) the request named. */
export type DesktopFieldSamplerAnswer =
  | {
      readonly kind: 'opened';
      readonly id: number;
      readonly api: 'webgpu' | 'webgl2';
      readonly adapter: string;
      readonly time: number;
      readonly values: Float32Array;
    }
  | { readonly kind: 'points'; readonly id: number; readonly call: number; readonly result: Float32Array }
  | {
      readonly kind: 'refused';
      readonly id: number;
      /** The point pass refused; absent when the job could not open. */
      readonly call?: number;
      readonly code: 'GPU_UNAVAILABLE' | 'GPU_FAILED';
      readonly message: string;
    };

/** Narrow capability exposed by Electron's preload. */
export type DesktopFieldSamplingBridge = {
  /**
   * Serve field sampling from this window. Each kernel utility's channel then arrives relayed on
   * `desktopFieldSamplingChannels.port`.
   *
   * @returns Stop serving.
   */
  serve(): () => void;
};
