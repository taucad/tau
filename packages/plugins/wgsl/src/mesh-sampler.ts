import type { FieldProgram, FieldUniformValue } from '@taucad/field-core';
import type { FieldGpu, FieldGpuSampler } from '@taucad/field-core/gpu';
import { FieldGpuError, createFieldGpuSampler } from '@taucad/field-core/gpu';
import type { FieldGrid } from '@taucad/field-core/mesh';
import type { FieldWebGl2Sampler } from '@taucad/field-core/webgl2';

/** One mesher job: the grid, the slot values, the clock and the signal both samplers take. */
export type WgslMeshJob = Readonly<{
  grid: FieldGrid;
  values?: Readonly<Record<string, FieldUniformValue>>;
  time?: number;
  signal?: AbortSignal;
}>;

/**
 * Opens the WebGL2 sampler for a job where WebGPU has no adapter. Only naga's `wgslKernel` passes one
 * (`#mesh-webgl2.js` over naga-wasm), so a kernel that validates with a host's compiler, such as Tau Desktop's,
 * neither loads nor bundles naga or the WebGL2 sampler.
 */
export type WgslWebGl2SamplerOpener = (program: FieldProgram, job: WgslMeshJob) => Promise<FieldWebGl2Sampler>;

/** Options of {@link createWgslMeshSampler}: the job, and optionally the hosts to use. */
export type WgslMeshSamplerOptions = WgslMeshJob &
  Readonly<{
    /** WebGPU entry object; `navigator.gpu` by default. */
    gpu?: FieldGpu;
    /** The WebGL2 fallback; without one, a host with no WebGPU adapter refuses with `GPU_UNAVAILABLE`. */
    webgl2?: WgslWebGl2SamplerOpener;
  }>;

/** The sampler that ran, and which API it ran on: the mesh's provenance names it. */
export type WgslMeshSampler =
  | Readonly<{ api: 'webgpu'; sampler: FieldGpuSampler }>
  | Readonly<{ api: 'webgl2'; sampler: FieldWebGl2Sampler }>;

/**
 * The GPU half of a mesher job wherever the kernel runs (blueprint WP-13, ruling Q13 option A): the WebGPU sampler
 * where the host has an adapter, otherwise the WebGL2 fallback when the kernel was given one. Both feed
 * `extractFieldMesh` unchanged. Throws `FieldGpuError` `GPU_UNAVAILABLE` where there is no adapter and no fallback,
 * or where the fallback finds no WebGL2 float render target; any other failure of the WebGPU sampler is reported as
 * it is.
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
    if (!(error instanceof FieldGpuError && error.code === 'GPU_UNAVAILABLE') || webgl2 === undefined) {
      throw error;
    }
  }
  return { api: 'webgl2', sampler: await webgl2(program, job) };
}
