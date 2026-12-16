import { validateWithNaga } from '#naga.js';
import type { Naga, NagaProblem } from '#naga.js';
import type { WgslCompilationMessage, WgslShaderCompiler } from '#webgpu.js';

/** The first error a validator found: its message and the module position it names, if any. */
export type ShaderProblem = NagaProblem;

/** Validate a whole WGSL module; resolves to its first error, or `undefined` when the module is valid. */
export type WgslValidator = (code: string) => Promise<ShaderProblem | undefined>;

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
