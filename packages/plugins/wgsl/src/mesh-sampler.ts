import type { FieldProgram, FieldUniformValue } from '@taucad/field-core';
import type { FieldGpu, FieldGpuSampler } from '@taucad/field-core/gpu';
import { FieldGpuError, createFieldGpuSampler } from '@taucad/field-core/gpu';
import type { FieldGrid } from '@taucad/field-core/mesh';
import type { FieldWebGl2Sampler, FieldWebGl2Target } from '@taucad/field-core/webgl2';
import { createFieldWebGl2Sampler } from '@taucad/field-core/webgl2';

/** Options of {@link createWgslMeshSampler}: those of both samplers, which take the same job. */
export type WgslMeshSamplerOptions = Readonly<{
  grid: FieldGrid;
  values?: Readonly<Record<string, FieldUniformValue>>;
  time?: number;
  signal?: AbortSignal;
  /** WebGPU entry object; `navigator.gpu` by default. */
  gpu?: FieldGpu;
  /** WebGL2 context source for the fallback; a new `OffscreenCanvas` by default. */
  webgl2?: FieldWebGl2Target;
}>;

/** The sampler that ran, and which API it ran on: the mesh's provenance names it. */
export type WgslMeshSampler =
  | Readonly<{ api: 'webgpu'; sampler: FieldGpuSampler }>
  | Readonly<{ api: 'webgl2'; sampler: FieldWebGl2Sampler }>;

/**
 * The GPU half of a mesher job wherever the kernel runs (blueprint WP-13, ruling Q13 option A): the WebGPU sampler
 * where the host has an adapter, otherwise the WebGL2 sampler, which loads naga (already loaded by the kernel's
 * `initialize`, so the import is free) to translate the field to GLSL ES 3.00. Both feed `extractFieldMesh`
 * unchanged. Throws `FieldGpuError` `GPU_UNAVAILABLE`, saying the field needs WebGPU, only where neither an adapter
 * nor a WebGL2 float render target exists; any other failure of the WebGPU sampler is reported as it is.
 *
 * @param program - The field artifact's program.
 * @param options - The grid, values, clock and signal, and optionally the hosts to use.
 * @returns The sampler and its API; the caller destroys the sampler.
 */
export async function createWgslMeshSampler(
  program: FieldProgram,
  options: WgslMeshSamplerOptions,
): Promise<WgslMeshSampler> {
  const { gpu, webgl2, ...job } = options;
  try {
    return {
      api: 'webgpu',
      sampler: await createFieldGpuSampler(program, gpu ? { ...job, gpu } : job),
    };
  } catch (error) {
    if (!(error instanceof FieldGpuError && error.code === 'GPU_UNAVAILABLE')) {
      throw error;
    }
  }
  const naga = await import('naga-wasm');
  await naga.init();
  return {
    api: 'webgl2',
    sampler: await createFieldWebGl2Sampler(program, {
      ...job,
      naga,
      ...(webgl2 ? { target: webgl2 } : {}),
    }),
  };
}
