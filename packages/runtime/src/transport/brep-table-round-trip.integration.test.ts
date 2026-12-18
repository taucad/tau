/**
 * Charter acceptance A17 for the `brep-table` kind, transport and worker legs: a table's bytes reach the client equal
 * through a real `worker_threads` worker and through the in-process `MessageChannel`, and the client narrows them to
 * the kind without reading them. The mesh view of the same build is unchanged beside it. The cache legs are in
 * `@taucad/middleware` (`brep-table-round-trip.test.ts`), where the geometry cache lives.
 */

import type { WorkerOptions } from 'node:worker_threads';
import { Worker as NodeWorker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { createRuntimeClient } from '#client/runtime-document-client-core.js';
import { fromMemoryFs } from '#filesystem/runtime-filesystem.js';
import {
  brepTableFirstFixtureKernel,
  brepTableFixtureBytes,
  brepTableFixtureKernel,
} from '#transport/brep-table-round-trip.kernel.js';
import { inProcessTransport } from '#transport/in-process-transport.js';
import { nodeWorkerTransport } from '#transport/node-worker-transport.js';
import { asKnownArtifact, isGpuPresentedArtifact } from '#types/runtime-artifact.js';
import { defineRuntime } from '#worker/runtime-definition.js';

/** Runs the `.ts` fixture entry under tsx; the transport's own `workerCtor` seam. */
class TsxWorker extends NodeWorker {
  public constructor(url: string | URL, options?: WorkerOptions) {
    super(url, { ...options, execArgv: ['--import', 'tsx'] });
  }
}

/** A table small enough to travel inline, and one of 1 MiB. */
const lengths = [4096, 1_048_576] as const;
const files = Object.fromEntries(lengths.map((length) => [`table-${length}.table`, ''])) as Record<string, string>;

const transports = {
  'a worker thread': () =>
    nodeWorkerTransport({
      url: new URL('brep-table-round-trip.fixture.ts', import.meta.url),
      workerCtor: TsxWorker,
      fileSystem: fromMemoryFs(files),
    }),
  'the in-process channel': () =>
    inProcessTransport({
      runtime: defineRuntime({ kernels: [brepTableFixtureKernel()] }),
      fileSystem: fromMemoryFs(files),
    }),
} as const;

describe.each(Object.entries(transports))('a brep-table artifact through %s (A17)', (_name, transport) => {
  it.each(lengths)(
    'arrives byte-equal at %i bytes, narrowed to its kind, beside an unchanged mesh view',
    async (length) => {
      const client = createRuntimeClient({ transport: transport() });
      const document = client.open({ source: { path: `table-${length}.table` }, watch: false });
      const brep = document.view('brep');
      const model = document.view();
      try {
        const evaluated = await document.evaluation();
        if (evaluated.superseded || !evaluated.evaluation.success) {
          throw new Error(`Expected one successful evaluation: ${JSON.stringify(evaluated)}`);
        }
        expect(evaluated.evaluation.views.map(({ id, mimeType }) => ({ id, mimeType }))).toEqual([
          { id: 'model', mimeType: 'model/gltf-binary' },
          { id: 'brep', mimeType: 'model/vnd.tau.brep-table' },
        ]);

        const [table, mesh] = await Promise.all([brep.rendering(), model.rendering()]);
        if (table.superseded || !table.rendering.success || mesh.superseded || !mesh.rendering.success) {
          throw new Error(`Expected two successful renderings: ${JSON.stringify({ table, mesh })}`);
        }
        const known = asKnownArtifact(table.rendering.artifact);
        if (known?.mimeType !== 'model/vnd.tau.brep-table') {
          throw new Error(`Expected a brep-table artifact, not ${known?.mimeType}`);
        }
        expect(isGpuPresentedArtifact(known)).toBe(true);
        expect(Buffer.from(known.content).equals(Buffer.from(brepTableFixtureBytes(length)))).toBe(true);

        // The default view stays the mesh, and a mesh consumer reads it as before.
        expect(mesh.rendering.view).toBe('model');
        const glb = asKnownArtifact(mesh.rendering.artifact);
        if (glb?.mimeType !== 'model/gltf-binary') {
          throw new Error(`Expected a GLB artifact, not ${glb?.mimeType}`);
        }
        expect(isGpuPresentedArtifact(glb)).toBe(false);
        expect([...glb.content]).toEqual([0x67, 0x6c, 0x54, 0x46]);
      } finally {
        brep.close();
        model.close();
        document.close();
        await client.shutdown();
      }
    },
    30_000,
  );
});

describe('the default view of a kernel that lists its table first (D24)', () => {
  it('is the mesh view, not the table', async () => {
    const client = createRuntimeClient({
      transport: inProcessTransport({
        runtime: defineRuntime({ kernels: [brepTableFirstFixtureKernel()] }),
        fileSystem: fromMemoryFs(files),
      }),
    });
    const document = client.open({ source: { path: 'table-4096.table' }, watch: false });
    const view = document.view();
    try {
      const evaluated = await document.evaluation();
      if (evaluated.superseded || !evaluated.evaluation.success) {
        throw new Error(`Expected one successful evaluation: ${JSON.stringify(evaluated)}`);
      }
      expect(evaluated.evaluation.views.map(({ id }) => id)).toEqual(['brep', 'model']);
      const projected = await view.rendering();
      if (projected.superseded || !projected.rendering.success) {
        throw new Error(`Expected a successful rendering: ${JSON.stringify(projected)}`);
      }
      expect(projected.rendering.view).toBe('model');
      expect(projected.rendering.artifact.mimeType).toBe('model/gltf-binary');
    } finally {
      view.close();
      document.close();
      await client.shutdown();
    }
  }, 30_000);
});
