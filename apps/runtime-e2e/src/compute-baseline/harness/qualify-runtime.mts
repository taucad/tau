/**
 * The runtime definition every qualification arm uses: the model's kernel (Replicad or PicoVoxel), esbuild and the
 * production middleware preset. Shared by the in-process arm and the worker entry (`qualify-worker.mts`).
 */
import { esbuild } from '@taucad/esbuild';
import { geometryCache, gltfEdgeDetection, parameterFileResolver, parameterUnits } from '@taucad/middleware';
import { picovoxel } from '@taucad/picovoxel';
import { replicadKernel } from '@taucad/replicad';
import { defineRuntime } from '@taucad/runtime/worker';

/**
 * The channel the worker posts each span's end on (`qualify-worker.mts`), so the abort scenario can supersede an edit
 * exactly when a phase starts instead of after a timed delay.
 */
export const qualifyPhaseChannel = 'tau-qualify-phase';

export type QualifyRuntimeOptions = {
  /** `off` switches each kernel's live tier off (`computeReuse: false`, the reuse-off reference). */
  readonly arm: string;
  /**
   * The WASM build. `single` is Replicad's single-thread build and PicoVoxel's `serial` artifact; `multi` and `auto`
   * mean the same for both. PicoVoxel's exact lane always runs on `serial`; `wasm` selects its fast lane's artifact.
   */
  readonly wasm: 'single' | 'serial' | 'multi' | 'auto';
  /** The model's kernel; Replicad when absent. */
  readonly kernel?: 'replicad' | 'picovoxel';
};

export const qualifyRuntime = async (options: QualifyRuntimeOptions) => {
  const middleware = [parameterFileResolver(), parameterUnits(), geometryCache(), gltfEdgeDetection()];
  if (options.kernel === 'picovoxel') {
    // The off arm switches the PicoVoxel operation tier off too (`computeReuse: false`), as it does Replicad's.
    const wasm = options.wasm === 'single' ? 'serial' : options.wasm;
    const reuse = options.arm === 'off' ? { computeReuse: false } : {};
    return defineRuntime({
      plugins: [picovoxel({ kernels: { default: { wasm, ...reuse } } }), esbuild()],
      middleware,
    } as any);
  }
  return defineRuntime({
    plugins: [esbuild()],
    kernels: [
      replicadKernel({
        wasm: options.wasm === 'serial' ? 'single' : options.wasm,
        ...(options.arm === 'off' ? { computeReuse: false } : {}),
      } as any),
    ],
    middleware,
  } as any);
};
