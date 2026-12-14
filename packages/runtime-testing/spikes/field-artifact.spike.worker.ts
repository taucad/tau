/**
 * SPIKE S-01. Worker-thread entry: hosts the stub field kernel behind `nodeWorkerHost`, so the envelope string
 * crosses a real thread boundary (structured clone over a `MessagePort`) on its way to the client.
 */
import { nodeWorkerHost } from '@taucad/runtime/transport/node';
import { createRuntimeWorker, defineRuntime } from '@taucad/runtime/worker';
import { geometryCache } from '../../plugins/middleware/src/index.js';
import { createFieldStubKernel } from './field-artifact.spike.kernel.js';

await nodeWorkerHost({
  worker: createRuntimeWorker({
    runtime: defineRuntime({ kernels: [createFieldStubKernel()], middleware: [geometryCache()] }),
  }),
}).open();
