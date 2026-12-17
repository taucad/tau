import type { FieldProgram, FieldUniformValue } from '@taucad/field-core';
import type { FieldGpu, FieldGpuSampler } from '@taucad/field-core/gpu';
import { FieldGpuError, createFieldGpuSampler } from '@taucad/field-core/gpu';
import { FieldMeshError } from '@taucad/field-core/mesh';
import type { FieldGrid } from '@taucad/field-core/mesh';
import type { FieldWebGl2Sampler } from '@taucad/field-core/webgl2';

/**
 * One mesher job: the grid, the slot values, the clock and the signal every sampler takes.
 *
 * @public
 */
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

/**
 * The sampler that ran, and which API it ran on: the mesh's provenance (`extras.tauFieldMesh.api`) names it.
 *
 * @public
 */
export type WgslMeshSampler =
  | Readonly<{ api: 'webgpu'; sampler: FieldGpuSampler }>
  | Readonly<{ api: 'webgl2'; sampler: FieldWebGl2Sampler }>;

/**
 * Opens the GPU half of one mesher job somewhere else: another process, a window, a worker, Dawn, a test. Resolves
 * once `values` holds every grid node; the kernel then calls `gradients` and `materials`, and always `destroy` exactly
 * once. Rejects with `FieldGpuError` `GPU_UNAVAILABLE` when nothing can sample and `GPU_FAILED` when sampling started
 * and broke, or with `job.signal.reason` once the job is aborted.
 *
 * @public
 */
export type WgslFieldSamplerOpener = (program: FieldProgram, job: WgslMeshJob) => Promise<WgslMeshSampler>;

/** Options of {@link createWgslMeshSampler}: the job, and optionally the hosts to use. */
export type WgslMeshSamplerOptions = WgslMeshJob &
  Readonly<{
    /** WebGPU entry object; `navigator.gpu` by default. */
    gpu?: FieldGpu;
    /** The WebGL2 fallback; without one, a host with no WebGPU adapter refuses with `GPU_UNAVAILABLE`. */
    webgl2?: WgslWebGl2SamplerOpener;
    /** The host's own sampler. Given, it is the only route: neither `gpu` nor `webgl2` is tried. */
    openFieldSampler?: WgslFieldSamplerOpener;
  }>;

/**
 * What a host's sampler threw, as the mesher's own refusal: the abort reason once the job is aborted, a
 * `FieldGpuError` or `FieldMeshError` as it is, and anything else as `GPU_FAILED` with its message, so a host that
 * throws a plain `Error` still gets a located issue.
 *
 * @param error - What the host's opener or point pass threw.
 * @param signal - The job's signal.
 * @returns The error to throw.
 */
const hostFailure = (error: unknown, signal: AbortSignal | undefined): unknown => {
  if (signal?.aborted) {
    return signal.reason;
  }
  if (error instanceof FieldGpuError || error instanceof FieldMeshError) {
    return error;
  }
  return new FieldGpuError('GPU_FAILED', error instanceof Error ? error.message : String(error), { cause: error });
};

/**
 * A host's sampler whose point passes report failures as {@link hostFailure} does.
 *
 * @param sampler - The sampler the host opened.
 * @param signal - The job's signal.
 * @returns The same sampler with guarded point passes.
 */
const guardHostSampler = (
  sampler: FieldGpuSampler | FieldWebGl2Sampler,
  signal: AbortSignal | undefined,
): FieldGpuSampler => {
  const guard =
    (pass: (points: Float32Array) => Promise<Float32Array>) =>
    async (points: Float32Array): Promise<Float32Array> => {
      try {
        return await pass(points);
      } catch (error) {
        throw hostFailure(error, signal);
      }
    };
  // Both samplers have the same members, so one guarded object serves either API.
  return {
    grid: sampler.grid,
    values: sampler.values,
    time: sampler.time,
    adapter: sampler.adapter,
    gradients: guard(async (points) => sampler.gradients(points)),
    materials: guard(async (points) => sampler.materials(points)),
    destroy: () => {
      sampler.destroy();
    },
  };
};

/**
 * Opens a job on the host's sampler.
 *
 * @param open - The host's opener.
 * @param program - The field artifact's program.
 * @param job - The grid, values, clock and signal.
 * @returns The host's sampler and its API.
 */
const openHostSampler = async (
  open: WgslFieldSamplerOpener,
  program: FieldProgram,
  job: WgslMeshJob,
): Promise<WgslMeshSampler> => {
  let opened: WgslMeshSampler;
  try {
    opened = await open(program, job);
  } catch (error) {
    throw hostFailure(error, job.signal);
  }
  return opened.api === 'webgpu'
    ? { api: 'webgpu', sampler: guardHostSampler(opened.sampler, job.signal) }
    : { api: 'webgl2', sampler: guardHostSampler(opened.sampler, job.signal) };
};

/**
 * The GPU half of a mesher job wherever the kernel runs (blueprint WP-13, ruling Q13 option A): the host's own
 * sampler when the kernel was given one, and nothing else; otherwise the WebGPU sampler where the host has an
 * adapter, then the WebGL2 fallback when the kernel was given one. Every route feeds `extractFieldMesh` unchanged.
 * Throws `FieldGpuError` `GPU_UNAVAILABLE` where there is no adapter and no fallback, or where the fallback finds no
 * WebGL2 float render target; any other failure of the WebGPU sampler is reported as it is. A host's sampler that
 * fails with anything but a `FieldGpuError` fails as `GPU_FAILED`, and once the job is aborted with its reason.
 *
 * @param program - The field artifact's program.
 * @param options - The grid, values, clock and signal, and optionally the hosts to use.
 * @returns The sampler and its API; the caller destroys the sampler.
 */
export async function createWgslMeshSampler(
  program: FieldProgram,
  options: WgslMeshSamplerOptions,
): Promise<WgslMeshSampler> {
  const { gpu, webgl2, openFieldSampler, ...job } = options;
  if (openFieldSampler !== undefined) {
    return openHostSampler(openFieldSampler, program, job);
  }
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
