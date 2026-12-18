/**
 * Worker entry for `brep-table-round-trip.integration.test.ts` (charter acceptance A17), written as an
 * application-owned entry is. Its one kernel offers a mesh `model` view and a `brep` view of the `brep-table` kind, and
 * renders the table as the bytes `brepTableFixtureBytes` derives from the source's length.
 *
 * @internal
 */

import { nodeWorkerHost } from '#transport/node-worker-host.js';
import { brepTableFixtureKernel } from '#transport/brep-table-round-trip.kernel.js';
import { defineRuntime } from '#worker/runtime-definition.js';
import { createRuntimeWorker } from '#worker/create-runtime-worker.js';

await nodeWorkerHost({
  worker: createRuntimeWorker({ runtime: defineRuntime({ kernels: [brepTableFixtureKernel()] }) }),
}).open();
