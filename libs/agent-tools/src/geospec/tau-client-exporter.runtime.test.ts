/**
 * `tauClientExporter` against a real Runtime: a kernel that declares evaluate options gets its export's document
 * opened as the export's own build, so a GeoSpec load runs the exact build alone and no preview build that nothing
 * renders. The bytes are those of the same export opened the way a view opens it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineKernel } from '@taucad/runtime';
import { createRuntimeClient } from '@taucad/runtime/client';
import type { RuntimeClient } from '@taucad/runtime/client';
import { fromMemoryFs } from '@taucad/runtime/filesystem';
import { inProcessTransport } from '@taucad/runtime/transport/in-process';
import { defineRuntime } from '@taucad/runtime/worker';

import { tauClientExporter } from '#geospec/tau-client-exporter.js';

type Lane = 'fast' | 'exact';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const laneSchema = z.enum(['fast', 'exact']);
const parameters = {
  schema: {
    $schema: 'https://json-structure.org/meta/extended/v0/#',
    $id: 'urn:taucad:lane-probe',
    $uses: ['JSONSchemaUnits'],
    name: 'LaneProbeParameters',
    type: 'object',
    properties: { size: { type: 'double' } },
  },
  defaults: { size: 1 },
} as const;

/** A Runtime client typed as a host holds it: over every kernel, as the exporter accepts it. */
const createClient = (builds: Lane[]): RuntimeClient => {
  const kernel = defineKernel({
    id: 'lane-probe',
    name: 'Lane probe',
    version: '1.0.0',
    extensions: ['probe'],
    evaluateOptionsSchema: z.object({ lane: laneSchema.default('fast'), meshAdaptivity: z.number().default(0.25) }),
    exports: {
      glb: {
        title: 'GLB',
        mimeType: 'model/gltf-binary',
        extension: 'glb',
        // The content a GLB export may carry, as every GLB route declares it; the probe writes none.
        content: ['includeEdges', 'includeTopology'],
        optionsSchema: z.object({
          coordinateSystem: z.enum(['y-up', 'z-up']).default('y-up'),
          unit: z.object({ length: z.literal('millimeter') }).default({ length: 'millimeter' }),
          lane: laneSchema.default('exact'),
          meshAdaptivity: z.number().default(0),
        }),
      },
    },
    views: {},
    async initialize() {
      return {};
    },
    async resolve({ entryPath }) {
      return { resolved: [entryPath], unresolved: [] };
    },
    async describe() {
      return { success: true, data: { parameters }, issues: [] };
    },
    async evaluate({ options }) {
      builds.push(options.lane);
      return { handle: { lane: options.lane, meshAdaptivity: options.meshAdaptivity }, exports: ['glb'], issues: [] };
    },
    async export({ handle }) {
      return {
        files: [
          {
            name: 'model.glb',
            mimeType: 'model/gltf-binary',
            bytes: encoder.encode(`${handle.lane};${String(handle.meshAdaptivity)}`),
          },
        ],
      };
    },
  })();
  return createRuntimeClient({
    transport: inProcessTransport({
      runtime: defineRuntime({ kernels: [kernel] }),
      fileSystem: fromMemoryFs({ 'main.probe': 'probe' }),
      compute: { mode: 'off' },
    }),
  });
};

const clients: RuntimeClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map(async (client) => client.shutdown()));
});

describe('tauClientExporter against a Runtime', () => {
  it('should open an export document as the export build: no fast build, the bytes of a view-opened export', async () => {
    const builds: Lane[] = [];
    const client = createClient(builds);
    clients.push(client);
    const exporter = await tauClientExporter({ client, extensions: ['probe'] });

    const artifact = await exporter.export({ file: 'main.probe', format: 'glb' });
    expect(builds).toEqual(['exact']);
    expect(decoder.decode(artifact.bytes)).toBe('exact;0');
    expect(client.capabilities?.renderCapabilities['lane-probe']?.evaluateOptions?.defaults).toEqual({
      lane: 'fast',
      meshAdaptivity: 0.25,
    });

    // The same export from a document opened as a view opens it: a fast build first, then the exact replay.
    builds.length = 0;
    const document = client.open({ source: { path: 'main.probe' }, watch: false });
    try {
      const exported = await document.export('glb', {
        options: { coordinateSystem: 'z-up', unit: { length: 'millimeter' } },
      });
      if (!exported.success) {
        throw new Error(`Expected a GLB export: ${JSON.stringify(exported.issues)}`);
      }
      expect(decoder.decode(exported.files[0].bytes)).toBe(decoder.decode(artifact.bytes));
    } finally {
      document.close();
    }
    expect(builds).toEqual(['fast', 'exact']);
  });
});
