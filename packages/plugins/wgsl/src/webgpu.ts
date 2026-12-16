/**
 * WGSL compilation on a host's own WebGPU, such as Chromium's Tint in a Tau Desktop window. This module imports nothing,
 * so a renderer can serve compilation without the kernel, its linker or naga.
 *
 * @module
 */

/**
 * One message of a WebGPU shader compiler, as `GPUCompilationMessage` carries it: 1-based `lineNum` and `linePos`
 * (UTF-16 units) in the compiled text, or `0` when the message names no position.
 *
 * @public
 */
export type WgslCompilationMessage = Readonly<{
  type: 'error' | 'warning' | 'info';
  message: string;
  lineNum: number;
  linePos: number;
}>;

/**
 * Compile WGSL with the host GPU's own compiler (Chromium's Tint through `GPUShaderModule.getCompilationInfo`) and
 * return every message. Rejects, with a reason a person can act on, when the host cannot compile at all (no WebGPU,
 * no adapter, no window to ask).
 *
 * @public
 */
export type WgslShaderCompiler = (code: string) => Promise<readonly WgslCompilationMessage[]>;

/**
 * The part of a `GPUDevice` the compiler uses.
 *
 * @public
 */
export type WgslGpuDevice = Readonly<{
  createShaderModule: (descriptor: { code: string; label?: string }) => {
    getCompilationInfo: () => Promise<{ messages: readonly WgslCompilationMessage[] }>;
  };
  lost: Promise<unknown>;
}>;

/**
 * The part of `navigator.gpu` the compiler uses; `lib.dom` baselines may predate the WebGPU types.
 *
 * @public
 */
export type WgslGpu = Readonly<{
  /** Resolves `null` when no adapter matches, as WebGPU's does. */
  // oxlint-disable-next-line typescript/no-restricted-types -- WebGPU's `requestAdapter` resolves `null` when no adapter matches.
  requestAdapter: () => Promise<Readonly<{ requestDevice: () => Promise<WgslGpuDevice> }> | null>;
}>;

/**
 * A {@link WgslShaderCompiler} over a WebGPU implementation, such as a Chromium window's `navigator.gpu`. The device is
 * requested on the first compile and again after it is lost; no adapter, no WebGPU at all, or a device lost during a
 * compile rejects with a reason.
 *
 * @param gpu - `navigator.gpu`, or `undefined` where the host has none.
 * @returns The compiler.
 * @public
 */
export const createWebGpuShaderCompiler = (gpu: WgslGpu | undefined): WgslShaderCompiler => {
  let device: Promise<WgslGpuDevice> | undefined;
  /** Devices that are lost: a lost device may answer a compile with no messages, which must not read as valid. */
  const lostDevices = new WeakSet<WgslGpuDevice>();
  const forgetWhenLost = async (opened: WgslGpuDevice): Promise<void> => {
    await opened.lost;
    lostDevices.add(opened);
    device = undefined;
  };
  const whenLost = async (opened: WgslGpuDevice): Promise<undefined> => {
    await opened.lost;
    return undefined;
  };
  const open = async (): Promise<WgslGpuDevice> => {
    if (gpu === undefined) {
      throw new Error('WebGPU is not available in this window.');
    }
    const adapter = await gpu.requestAdapter();
    if (adapter === null) {
      throw new Error('no WebGPU adapter is available; check that the GPU is enabled and its driver supports WebGPU.');
    }
    const opened = await adapter.requestDevice();
    // async-iife: bootstrap -- a lost device is forgotten whenever it is lost; nothing awaits the loss.
    void forgetWhenLost(opened);
    return opened;
  };
  return async (code) => {
    device ??= open();
    let current: WgslGpuDevice;
    try {
      current = await device;
    } catch (error) {
      device = undefined;
      throw error;
    }
    const info = await Promise.race([
      current.createShaderModule({ code, label: 'tau-wgsl-validate' }).getCompilationInfo(),
      whenLost(current),
    ]);
    if (info === undefined || lostDevices.has(current)) {
      throw new Error('the GPU device was lost while compiling; the next build tries again.');
    }
    return info.messages.map(({ type, message, lineNum, linePos }) => ({
      type,
      message,
      lineNum,
      linePos,
    }));
  };
};
