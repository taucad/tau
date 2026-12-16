import { validateWithNaga } from '#naga.js';
import type { Naga, NagaProblem } from '#naga.js';

/** The first error a validator found: its message and the module position it names, if any. */
export type ShaderProblem = NagaProblem;

/** Validate a whole WGSL module; resolves to its first error, or `undefined` when the module is valid. */
export type WgslValidator = (code: string) => Promise<ShaderProblem | undefined>;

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
 * Naga as a validator (blueprint section 4.5, the third source): one error per run, positioned from its codespan.
 *
 * @param naga - The loaded naga-wasm module.
 * @returns The validator.
 */
export const nagaValidator =
  (naga: Naga): WgslValidator =>
  async (code) =>
    validateWithNaga(naga, code);

/**
 * A WebGPU compiler as a validator: its first error, at the line and column it names. Warnings and info do not refuse
 * a model. A compiler that cannot run refuses with its reason and no position, so the model is never accepted
 * unchecked.
 *
 * @param compile - The host's shader compiler.
 * @returns The validator.
 */
export const compilerValidator =
  (compile: WgslShaderCompiler): WgslValidator =>
  async (code) => {
    let messages: readonly WgslCompilationMessage[];
    try {
      messages = await compile(code);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return {
        message: `The WGSL could not be validated on this host: ${reason}`,
        position: undefined,
      };
    }
    const error = messages.find((message) => message.type === 'error');
    if (error === undefined) {
      return undefined;
    }
    return {
      message: error.message,
      position: error.lineNum > 0 ? { line: error.lineNum, column: Math.max(1, error.linePos) } : undefined,
    };
  };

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
 * requested on the first compile and again after it is lost; no adapter, or no WebGPU at all, rejects with a reason.
 *
 * @param gpu - `navigator.gpu`, or `undefined` where the host has none.
 * @returns The compiler.
 * @public
 */
export const createWebGpuShaderCompiler = (gpu: WgslGpu | undefined): WgslShaderCompiler => {
  let device: Promise<WgslGpuDevice> | undefined;
  const forgetWhenLost = async (opened: WgslGpuDevice): Promise<void> => {
    await opened.lost;
    device = undefined;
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
    const info = await current.createShaderModule({ code, label: 'tau-wgsl-validate' }).getCompilationInfo();
    return info.messages.map(({ type, message, lineNum, linePos }) => ({
      type,
      message,
      lineNum,
      linePos,
    }));
  };
};
