import { esbuild } from '@taucad/esbuild';
import { picovoxel } from '@taucad/picovoxel';
import { nodeWorkerHost } from '@taucad/runtime/transport/node';
import { createRuntimeWorker, defineRuntime } from '@taucad/runtime/worker';

// Multi: the module's interrupt words live in shared memory, so the client can stop a call in flight (BP-8).
export const picovoxelMultiNodeRuntime = defineRuntime({
  plugins: [picovoxel({ kernels: { default: { wasm: 'multi' } } }), esbuild()],
});

await nodeWorkerHost({ worker: createRuntimeWorker({ runtime: picovoxelMultiNodeRuntime }) }).open();
