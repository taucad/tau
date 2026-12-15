import type { FieldProgram } from '@taucad/field-core';
import { createFieldTraceSource } from '#graphics/three/materials/field-trace.js';

/** One message of the GPU's compiler, on a line of `module.code` when `inModule`, else on Tau's glue. */
export type FieldShaderMessage = Readonly<{
  type: 'error' | 'warning' | 'info';
  message: string;
  /** 1-based line of the checked source; equal to the module line when `inModule`. */
  line: number;
  inModule: boolean;
}>;

/** The GPU's verdict on a field module with the presenter's glue. */
export type FieldShaderCheck = Readonly<{ ok: boolean; messages: readonly FieldShaderMessage[] }>;

/** The part of a `GPUDevice` the check uses; `lib.dom` baselines may predate the WebGPU types. */
export type FieldShaderDevice = Readonly<{
  pushErrorScope: (filter: 'validation') => void;
  popErrorScope: () => Promise<unknown>;
  createShaderModule: (descriptor: { code: string; label?: string }) => {
    getCompilationInfo: () => Promise<{
      messages: ReadonlyArray<{ type: FieldShaderMessage['type']; message: string; lineNum: number }>;
    }>;
  };
}>;

/**
 * Compile `module.code` with the presenter's glue on the GPU, outside Three, and read the compiler's messages
 * (blueprint section 4.4, lifecycle). The module comes first, so its lines keep their numbers. Three's own pipeline
 * build swallows a failed module and draws nothing, so the viewer keeps the field on screen until this passes.
 *
 * The error scope opens and closes in one synchronous run, so it captures only this module's creation.
 *
 * @param device - The renderer's device.
 * @param program - The checked field program.
 * @returns Whether the source compiles, and every message.
 */
export async function checkFieldShader(device: FieldShaderDevice, program: FieldProgram): Promise<FieldShaderCheck> {
  const source = createFieldTraceSource(program);
  const moduleLines = program.module.code.split('\n').length;
  device.pushErrorScope('validation');
  const shader = device.createShaderModule({
    code: `${program.module.code}\n${source.glue}\n${source.entry}\n`,
    label: `tau-field-check:${program.module.hash.slice(0, 12)}`,
  });
  const scope = device.popErrorScope();
  const [info, scoped] = await Promise.all([shader.getCompilationInfo(), scope]);
  const messages = info.messages.map(
    (message): FieldShaderMessage => ({
      type: message.type,
      message: message.message,
      line: message.lineNum,
      inModule: message.lineNum >= 1 && message.lineNum <= moduleLines,
    }),
  );
  return { ok: scoped === null && messages.every((message) => message.type !== 'error'), messages };
}
