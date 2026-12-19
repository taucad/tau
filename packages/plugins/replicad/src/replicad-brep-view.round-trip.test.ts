// @vitest-environment node
/* oxlint-disable eslint/no-await-in-loop -- clients run in order: the second reads what the first stored. */
/**
 * Charter acceptance A17 for the Replicad `brep` view: the table's bytes are equal through a real `worker_threads`
 * worker, the in-process transport, the geometry cache's memory tier and a durable SQLite store reopened by a second
 * client, which runs no kernel. The mesh view beside it is unchanged and stays the default.
 */
import type { WorkerOptions } from 'node:worker_threads';
import { Worker as NodeWorker } from 'node:worker_threads';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type * as ShapeFunctions from 'replicad/shape-functions';
import { esbuildBundler } from '@taucad/esbuild';
import { geometryCache, gltfEdgeDetection } from '@taucad/middleware';
import { createRuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { createSqliteComputeEngine, fromSqlite } from '@taucad/runtime/node';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { nodeWorkerTransport } from '@taucad/runtime/transport/node';
import type { RuntimeClient } from '@taucad/runtime/client';
import type { ComputeBinding } from '@taucad/runtime/types';
import type { RuntimeDefinition } from '@taucad/runtime/worker';
import { asKnownArtifact } from '@taucad/runtime/types';
import { defineRuntime } from '@taucad/runtime/worker';
import { readFaceTable } from '@taucad/brep-table-core';
import { replicadKernel } from '#replicad.kernel.js';

/** Counts extractor calls in this process (the in-process and cache legs). */
const extractor = vi.hoisted(() => ({ calls: 0 }));

vi.mock('replicad/shape-functions', async (importOriginal) => {
  const original = await importOriginal<typeof ShapeFunctions>();
  return {
    ...original,
    extractFaceTableV1Bytes(...arguments_: Parameters<typeof original.extractFaceTableV1Bytes>) {
      extractor.calls++;
      return original.extractFaceTableV1Bytes(...arguments_);
    },
  };
});

vi.setConfig({ testTimeout: 180_000 });

const files = {
  'main.ts': `
    import { drawCircle, drawRoundedRectangle, makeCylinder } from 'replicad';
    export default () => [
      { name: 'Plate', shape: drawRoundedRectangle(40, 30, 3).cut(drawCircle(5)).sketchOnPlane().extrude(4) },
      { name: 'Pin', shape: makeCylinder(3, 20, [30, 0, 0]), color: '#d04030' },
    ];
  `,
};

/** Runs the `.ts` fixture entry under tsx; the transport's own `workerCtor` seam. */
class TsxWorker extends NodeWorker {
  public constructor(url: string | URL, options?: WorkerOptions) {
    super(url, { ...options, execArgv: ['--import', 'tsx'] });
  }
}

/** Either client, by its wide (untyped) contract: the worker's runtime is not visible to this process. */
type Client = RuntimeClient<RuntimeDefinition>;

/** A client over the Replicad kernel in this process, with a compute binding and the geometry cache when asked. */
const inProcessClient = (compute?: ComputeBinding): Client =>
  // Widened to the worker client's contract so one helper reads both; the views and exports are the same kernel's.
  createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({
        kernels: [replicadKernel({ wasm: 'single' })],
        bundlers: [esbuildBundler()],
        middleware: compute ? [geometryCache(), gltfEdgeDetection()] : [],
      }),
      fileSystem: fromMemoryFs(files),
      ...(compute ? { compute } : {}),
    }),
  }) as unknown as Client;

/** A client over the Replicad kernel in a real worker thread. */
const workerClient = (): Client =>
  createRuntimeClient({
    transport: nodeWorkerTransport({
      url: new URL('replicad-brep-view.round-trip.fixture.ts', import.meta.url),
      workerCtor: TsxWorker,
      fileSystem: fromMemoryFs(files),
    }),
  });

/** Render the `brep` view and the default view through one client; return both artifacts' bytes. */
const renderBoth = async (client: Client) => {
  const document = client.open({ source: { path: 'main.ts' }, watch: false });
  const brep = document.view('brep');
  const model = document.view();
  try {
    const [table, mesh] = await Promise.all([brep.rendering(), model.rendering()]);
    if (table.superseded || !table.rendering.success || mesh.superseded || !mesh.rendering.success) {
      throw new Error(`Expected two renderings: ${JSON.stringify({ table, mesh })}`);
    }
    const known = asKnownArtifact(table.rendering.artifact);
    if (known?.mimeType !== 'model/vnd.tau.brep-table') {
      throw new Error(`Expected a brep-table artifact, not ${table.rendering.artifact.mimeType}`);
    }
    expect(mesh.rendering.view).toBe('model');
    expect(mesh.rendering.artifact.mimeType).toBe('model/gltf-binary');
    return {
      table: Buffer.from(known.content),
      mesh: Buffer.from(mesh.rendering.artifact.content as Uint8Array<ArrayBuffer>),
    };
  } finally {
    brep.close();
    model.close();
    document.close();
  }
};

/** Run `operation` with a client and shut it down. */
const using = async <T>(client: Client, operation: (client: Client) => Promise<T>): Promise<T> => {
  try {
    return await operation(client);
  } finally {
    await client.shutdown();
  }
};

describe('the Replicad brep view round trip (A17)', () => {
  it('is byte-equal through the in-process transport, a worker thread, the memory tier and a durable store', async () => {
    const reference = await using(inProcessClient(), renderBoth);
    expect(readFaceTable(new Uint8Array(reference.table), { strict: true }).ok).toBe(true);

    // A real worker thread: its own OpenCascade, its own extractor, the same bytes.
    const threaded = await using(workerClient(), renderBoth);
    expect(threaded.table.equals(reference.table)).toBe(true);
    expect(threaded.mesh.equals(reference.mesh)).toBe(true);

    // The memory tier: a second open in the same client is served without a kernel run.
    await using(inProcessClient({ mode: 'memory' }), async (client) => {
      extractor.calls = 0;
      const first = await renderBoth(client);
      const second = await renderBoth(client);
      expect(first.table.equals(reference.table)).toBe(true);
      expect(second.table.equals(reference.table)).toBe(true);
      expect(extractor.calls, 'the second table came from the memory tier').toBe(2);
    });

    // A durable SQLite store, reopened by a second client: no extraction in the second.
    const directory = await mkdtemp(join(tmpdir(), 'tau-replicad-brep-view-'));
    try {
      for (const pass of [1, 2]) {
        const store = createSqliteComputeEngine({ directory });
        try {
          extractor.calls = 0;
          const durable = await using(
            inProcessClient({ mode: 'durable', store: fromSqlite({ store, workspace: '/brep-view' }) }),
            renderBoth,
          );
          expect(durable.table.equals(reference.table), `client ${pass}`).toBe(true);
          expect(extractor.calls, `client ${pass}`).toBe(pass === 1 ? 2 : 0);
        } finally {
          await store.dispose();
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
