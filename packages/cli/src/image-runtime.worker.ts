/**
 * The image-only runtime `tau serve` renders `screenshot` images on, in a thread of the daemon.
 *
 * Started by the daemon (`HostDaemonOptions.imageRuntime` in `@taucad/host`) through a `nodeWorkerTransport` client.
 * It serves Tau's GLB, field and SVG image transcoders and nothing else: it runs no project code and reads no project files,
 * since it only converts bytes the runtime child already produced. It is not the runtime child because the raster
 * backend is a native addon, and the built runtime child runs under Node's permission model without `--allow-addons`.
 * The browser's image worker is the same runtime (`apps/ui/app/runtime/image-runtime.definition.ts`).
 */
import { nodeWorkerHost } from '@taucad/runtime/transport/node';
import { createRuntimeWorker, defineRuntime } from '@taucad/runtime/worker';

/* Imported lazily, as `cli-runtime.ts` imports the image plugin. */
const { fieldTranscoder, renderTranscoder, svgTranscoder } = await import('@taucad/image');
const runtime = defineRuntime({ transcoders: [renderTranscoder(), fieldTranscoder(), svgTranscoder()] });

await nodeWorkerHost({ worker: createRuntimeWorker({ runtime }) }).open();
