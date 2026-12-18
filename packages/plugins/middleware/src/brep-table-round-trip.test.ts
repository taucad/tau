/**
 * Charter acceptance A17 for the `brep-table` kind, cache legs: a table's bytes come back equal from the geometry
 * cache's memory tier and from a durable SQLite store reopened by a second client, with the GLB edge pass in the
 * roster, and the client narrows them to the kind. The transport and worker legs are in `@taucad/runtime`
 * (`brep-table-round-trip.integration.test.ts`).
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defineKernel } from '@taucad/runtime';
import { createRuntimeClient } from '@taucad/runtime/client';
import type { ComputeBinding } from '@taucad/runtime/types';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { createSqliteComputeEngine, fromSqlite } from '@taucad/runtime/node';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { asKnownArtifact, isGpuPresentedArtifact } from '@taucad/runtime/types';
import { defineRuntime } from '@taucad/runtime/worker';
import { geometryCache } from '#geometry-cache.middleware.js';
import { gltfEdgeDetection } from '#gltf-edge-detection.middleware.js';

/** 256 KiB of table bytes with a version 1 `TFT1` prefix; any lost or re-encoded byte changes them. */
const table = (() => {
  const bytes = new Uint8Array(262_144);
  bytes.set([0x54, 0x46, 0x54, 0x31, 1, 0, 0, 0]);
  for (let index = 8; index < bytes.length; index++) {
    bytes[index] = (index * 131 + Math.floor(index / 256)) % 256;
  }
  return bytes;
})();

const createKernel = () => {
  const counts = { evaluate: 0, render: 0 };
  const kernel = defineKernel({
    id: 'brep-table-cache',
    name: 'BRep table cache fixture',
    version: '1.0.0',
    extensions: ['table'],
    views: {
      model: { title: 'Model', mimeType: 'model/gltf-binary' },
      brep: { title: 'BRep', mimeType: 'model/vnd.tau.brep-table' },
    },
    exports: {},
    async initialize() {
      return {};
    },
    async resolve({ entryPath }) {
      return { resolved: [entryPath], unresolved: [] };
    },
    async describe() {
      return {
        success: true,
        data: {
          parameters: {
            schema: {
              $schema: 'https://json-structure.org/meta/extended/v0/#',
              $id: 'urn:taucad:brep-table-cache',
              $uses: ['JSONSchemaUnits'],
              name: 'BrepTableCacheParameters',
              type: 'object',
            },
            defaults: {},
          },
        },
        issues: [],
      };
    },
    async evaluate() {
      counts.evaluate++;
      return { handle: { table }, views: ['model', 'brep'], exports: [], issues: [] };
    },
    async render({ handle }) {
      counts.render++;
      return { content: new Uint8Array(handle.table) };
    },
    serializeHandle({ handle }) {
      return handle;
    },
    deserializeHandle({ serialized }) {
      return serialized as { table: Uint8Array<ArrayBuffer> };
    },
  })();
  return { kernel, counts };
};

/** Open, render the `brep` view once and close, through a client on `compute`. */
const renderTable = async (kernel: ReturnType<typeof createKernel>['kernel'], compute: ComputeBinding) => {
  const client = createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({ kernels: [kernel], middleware: [geometryCache(), gltfEdgeDetection()] }),
      fileSystem: fromMemoryFs(),
      compute,
    }),
  });
  const document = client.open({ source: { entry: 'main.table', files: { 'main.table': 'unchanged' } }, watch: false });
  const view = document.view('brep');
  try {
    const outcome = await view.rendering();
    if (outcome.superseded || !outcome.rendering.success) {
      throw new Error(`Expected a table rendering: ${JSON.stringify(outcome)}`);
    }
    // On success the caller owns the client (the memory test reads through it again) and shuts it down.
    return { rendering: outcome.rendering, client };
  } catch (error) {
    await client.shutdown();
    throw error;
  } finally {
    view.close();
    document.close();
  }
};

const expectTable = (artifact: Parameters<typeof asKnownArtifact>[0]): void => {
  const known = asKnownArtifact(artifact);
  if (known?.mimeType !== 'model/vnd.tau.brep-table') {
    throw new Error(`Expected a brep-table artifact, not ${known?.mimeType}`);
  }
  expect(isGpuPresentedArtifact(known)).toBe(true);
  expect(Buffer.from(known.content).equals(Buffer.from(table))).toBe(true);
};

describe('a brep-table artifact through the geometry cache (A17)', () => {
  it('comes back byte-equal from the memory tier', async () => {
    const { kernel, counts } = createKernel();
    const compute: ComputeBinding = { mode: 'memory' };
    const first = await renderTable(kernel, compute);
    try {
      expectTable(first.rendering.artifact);
      const again = await (async () => {
        const document = first.client.open({
          source: { entry: 'main.table', files: { 'main.table': 'unchanged' } },
          watch: false,
        });
        const view = document.view('brep');
        try {
          const outcome = await view.rendering();
          if (outcome.superseded || !outcome.rendering.success) {
            throw new Error('Expected a cached table rendering');
          }
          return outcome.rendering;
        } finally {
          view.close();
          document.close();
        }
      })();
      expectTable(again.artifact);
      expect(counts.render, 'the memory tier served the second rendering').toBe(1);
    } finally {
      await first.client.shutdown();
    }
  });

  it('comes back byte-equal from a durable SQLite store in a second client, with no kernel run', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tau-brep-table-cache-'));
    try {
      const { kernel, counts } = createKernel();
      for (const pass of [1, 2]) {
        const store = createSqliteComputeEngine({ directory });
        try {
          // oxlint-disable-next-line eslint/no-await-in-loop -- the second client must open the store the first closed.
          const { rendering, client } = await renderTable(kernel, {
            mode: 'durable',
            store: fromSqlite({ store, workspace: '/brep-table' }),
          });
          try {
            expectTable(rendering.artifact);
          } finally {
            // oxlint-disable-next-line eslint/no-await-in-loop -- as above.
            await client.shutdown();
          }
        } finally {
          // oxlint-disable-next-line eslint/no-await-in-loop -- as above.
          await store.dispose();
        }
        expect(counts, `after client ${pass}`).toEqual({ evaluate: 1, render: 1 });
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
