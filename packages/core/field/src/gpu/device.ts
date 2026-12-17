// oxlint-disable-next-line typescript/triple-slash-reference -- `@webgpu/types` is a global script with no module to import: a workspace consumer compiles this file from source under its own `types`, and the reference gives it the WebGPU globals. Built declarations do not carry it.
/// <reference types="@webgpu/types" />
/**
 * The WebGPU entry object: `navigator.gpu` in a browser or worker, or in Node the object Dawn's `webgpu` package
 * returns from `create([])`. Typed by the one method the sampler calls, so the package needs no WebGPU type
 * declarations of its consumers.
 * @public
 */
export type FieldGpu = Readonly<{
  requestAdapter: (options?: { powerPreference?: 'low-power' | 'high-performance' }) => Promise<unknown>;
}>;

/** Why the mesher's GPU half failed. @public */
export type FieldGpuErrorCode =
  /** No WebGPU entry object, no adapter, or no device: the host has no GPU, not even a software adapter. */
  | 'GPU_UNAVAILABLE'
  /** The device refused the shader or a pass, or was lost during the job. */
  | 'GPU_FAILED';

/** Thrown by `createFieldGpuSampler` and its passes. @public */
export class FieldGpuError extends Error {
  public readonly code: FieldGpuErrorCode;

  public constructor(code: FieldGpuErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'FieldGpuError';
    this.code = code;
  }
}

/** One device and the adapter it came from, kept referenced: Dawn aborts the process when V8 collects either. */
type HeldDevice = Readonly<{
  adapter: GPUAdapter;
  device: GPUDevice;
  label: string;
}>;

// One device per GPU entry object, so a process that passes one entry object holds one device (wgpu aborts on
// concurrent devices under Direct3D 12 WARP; Dawn's instance and adapter must stay referenced). A lost device is
// dropped, and the next job requests a new one.
const devices = new Map<FieldGpu, Promise<HeldDevice>>();

const requestDevice = async (gpu: FieldGpu): Promise<HeldDevice> => {
  const adapter = ((await gpu.requestAdapter({
    powerPreference: 'high-performance',
  })) ?? undefined) as GPUAdapter | undefined;
  if (!adapter) {
    throw new FieldGpuError(
      'GPU_UNAVAILABLE',
      'No GPU adapter: the host offers WebGPU but no adapter, not even a software one.',
    );
  }
  let device: GPUDevice;
  try {
    device = await adapter.requestDevice();
  } catch (error) {
    throw new FieldGpuError('GPU_UNAVAILABLE', `The GPU adapter gave no device: ${String(error)}`, { cause: error });
  }
  const { info } = adapter;
  const label = [info.vendor, info.architecture, info.description].filter(Boolean).join(' ');
  return { adapter, device, label };
};

const forgetLost = async (gpu: FieldGpu, held: Promise<HeldDevice>): Promise<void> => {
  try {
    const { device } = await held;
    await device.lost;
  } catch {
    // A request that failed was reported to its caller; here it only has to be forgotten.
  } finally {
    if (devices.get(gpu) === held) {
      devices.delete(gpu);
    }
  }
};

/** Drops the held device once it is lost or never arrives, so the next job requests a new one. */
const forgetWhenLost = (gpu: FieldGpu, held: Promise<HeldDevice>): void => {
  // async-iife: bootstrap -- the watcher lives as long as the device and never rejects.
  void forgetLost(gpu, held);
};

/** The process's device for `gpu`, requested once. Throws {@link FieldGpuError} `GPU_UNAVAILABLE`. */
export const holdFieldGpuDevice = async (gpu: FieldGpu | undefined): Promise<HeldDevice> => {
  if (!gpu) {
    throw new FieldGpuError(
      'GPU_UNAVAILABLE',
      'No WebGPU on this host: pass `gpu` (Dawn in Node) or run where `navigator.gpu` exists.',
    );
  }
  let held = devices.get(gpu);
  if (!held) {
    held = requestDevice(gpu);
    devices.set(gpu, held);
    forgetWhenLost(gpu, held);
  }
  return held;
};

/** `navigator.gpu` where the host has one. */
export const defaultFieldGpu = (): FieldGpu | undefined =>
  (globalThis as { navigator?: { gpu?: FieldGpu } }).navigator?.gpu;
