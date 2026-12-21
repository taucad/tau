/**
 * Tau Desktop's field sampling worker (go-live FLD-5). The window hands it each kernel utility's channel; the worker
 * owns this window's GPU device for sampling, so a 20-million-node grid pass never blocks the window's frame loop.
 */
import type { FieldGpu } from '@taucad/field-core/gpu';

import { serveFieldSampling } from '#lib/field-sampling-server.js';

const gpu = (globalThis.navigator as { readonly gpu?: FieldGpu } | undefined)?.gpu;

globalThis.addEventListener('message', (event: MessageEvent) => {
  const [port] = event.ports;
  if ((event.data as { readonly kind?: unknown } | undefined)?.kind === 'port' && port !== undefined) {
    serveFieldSampling(port, { gpu });
  }
});
// The window holds each channel until this module runs, so a worker whose code never loads strands none.
globalThis.postMessage({ kind: 'ready' });
