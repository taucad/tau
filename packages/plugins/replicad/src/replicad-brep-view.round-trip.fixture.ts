/**
 * Worker entry for `replicad-brep-view.round-trip.test.ts` (charter acceptance A17): the Replicad kernel in a real
 * `worker_threads` worker, written as an application-owned entry is.
 *
 * @internal
 */
import { esbuildBundler } from '@taucad/esbuild';
import { nodeWorkerHost } from '@taucad/runtime/transport/node';
import { createRuntimeWorker, defineRuntime } from '@taucad/runtime/worker';
import { replicadKernel } from '#replicad.kernel.js';

await nodeWorkerHost({
  worker: createRuntimeWorker({
    runtime: defineRuntime({ kernels: [replicadKernel({ wasm: 'single' })], bundlers: [esbuildBundler()] }),
  }),
}).open();
