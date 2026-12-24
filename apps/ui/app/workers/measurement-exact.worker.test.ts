// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { replicadKernel } from '@taucad/replicad';
import { esbuildBundler } from '@taucad/esbuild';
import { asKnownArtifact } from '@taucad/runtime';
import { defineRuntime } from '@taucad/runtime/worker';
import { createTestRuntimeClient } from '@taucad/runtime-testing';
import {
  buildGltfComponentManifest,
  buildGltfMeasurementFeatures,
  parseGltfBytes,
} from '@taucad/viewer/graphics/metadata/gltf-component-manifest';
import { evaluateExactOccurrenceDistance } from './measurement-exact.worker.js';
import type { ExactRequest } from './measurement-exact.worker.js';

vi.setConfig({ testTimeout: 120_000 });

const source = `
  import { makeBox } from 'replicad';
  export default function main() {
    return [
      { name: 'left', shape: makeBox([0, 5, 10], [10, 15, 20]) },
      { name: 'right', shape: makeBox([30, 5, 10], [40, 15, 20]) },
    ];
  }
`;

describe('displayed Replicad to retained AP242 correspondence', () => {
  it('queries exact whole-occurrence witnesses from the same rendered source', async () => {
    const runtime = defineRuntime({ kernels: [replicadKernel()], bundlers: [esbuildBundler()] });
    const client = createTestRuntimeClient({ runtime, files: { 'main.ts': source } });
    await client.connect();
    const document = client.open({ source: { path: 'main.ts' }, watch: false });
    const view = document.view('model', { content: { includeEdges: true } });
    try {
      const rendered = await view.rendering();
      expect(rendered.superseded).toBe(false);
      if (rendered.superseded) {
        throw new Error('The fixture render was superseded.');
      }
      if (!rendered.rendering.success) {
        throw new Error(rendered.rendering.issues.map((issue) => issue.message).join('\n'));
      }
      const artifact = asKnownArtifact(rendered.rendering.artifact);
      const glb = artifact?.mimeType === 'model/gltf-binary' ? artifact.content : undefined;
      expect(glb).toBeDefined();
      const manifest = buildGltfComponentManifest(glb!);
      expect(manifest.nodeOrder.map((id) => manifest.nodesById[id]?.name)).toEqual(
        expect.arrayContaining(['left', 'right']),
      );
      const left = manifest.nodeOrder.map((id) => manifest.nodesById[id]).find((node) => node?.name === 'left');
      const right = manifest.nodeOrder.map((id) => manifest.nodesById[id]).find((node) => node?.name === 'right');
      expect(left?.bounds?.max[0]).toBeCloseTo(0.01, 6);
      expect(right?.bounds?.min[0]).toBeCloseTo(0.03, 6);
      const features = buildGltfMeasurementFeatures(glb!, manifest);
      expect([...features.values()].some((item) => item.faces?.length)).toBe(true);
      const exported = await document.export('step', { options: { coordinateSystem: 'y-up' } });
      if (!exported.success) {
        throw new Error(exported.issues.map((issue) => issue.message).join('\n'));
      }
      const stepBytes = exported.files[0].bytes;
      const query = (id: number, bytes: Uint8Array<ArrayBuffer>, names: readonly [string, string]): ExactRequest => ({
        id,
        source: { format: 'ap242', bytes, coordinateSystem: 'y-up' },
        occurrences: [{ name: names[0] }, { name: names[1] }],
      });
      const result = await evaluateExactOccurrenceDistance(query(1, stepBytes, ['left', 'right']));
      if (result.status === 'unavailable') {
        throw new Error(result.reason);
      }
      expect(result).toMatchObject({ status: 'cad-geometry', source: 'ap242', distanceMeters: 0.02 });
      expect(result.pointAMeters[0]).toBeCloseTo(0.01, 6);
      expect(result.pointBMeters[0]).toBeCloseTo(0.03, 6);
      expect(result.pointAMeters[0]).toBeCloseTo(left!.bounds!.max[0], 6);
      expect(result.pointBMeters[0]).toBeCloseTo(right!.bounds!.min[0], 6);
      expect(result.pointAMeters[1]).toBeGreaterThanOrEqual(0.005 - 1e-8);
      expect(result.pointAMeters[1]).toBeLessThanOrEqual(0.015 + 1e-8);
      expect(result.pointAMeters[2]).toBeGreaterThanOrEqual(0.01 - 1e-8);
      expect(result.pointAMeters[2]).toBeLessThanOrEqual(0.02 + 1e-8);
      expect(result.pointAMeters[1]).toBeGreaterThanOrEqual(-left!.bounds!.max[2] - 1e-8);
      expect(result.pointAMeters[1]).toBeLessThanOrEqual(-left!.bounds!.min[2] + 1e-8);
      expect(result.pointAMeters[2]).toBeGreaterThanOrEqual(left!.bounds!.min[1] - 1e-8);
      expect(result.pointAMeters[2]).toBeLessThanOrEqual(left!.bounds!.max[1] + 1e-8);
      expect(Math.hypot(...result.pointAMeters.map((value, index) => value - result.pointBMeters[index]!))).toBeCloseTo(
        result.distanceMeters,
        8,
      );
      const ambiguous = await evaluateExactOccurrenceDistance(query(2, stepBytes, ['left', 'left']));
      expect(ambiguous.status).toBe('unavailable');
      if (ambiguous.status === 'unavailable') {
        expect(ambiguous.reason).toContain('distinct displayed AP242 occurrence names');
      }
      const mixedUnits = await evaluateExactOccurrenceDistance(
        query(
          3,
          new TextEncoder().encode(
            new TextDecoder().decode(stepBytes).replace('SI_UNIT(.MILLI.,.METRE.)', 'SI_UNIT($,.METRE.)'),
          ),
          ['left', 'right'],
        ),
      );
      expect(mixedUnits.status).toBe('unavailable');
      if (mixedUnits.status === 'unavailable') {
        expect(mixedUnits.reason).toContain('units or frame');
      }
    } finally {
      view.close();
      document.close();
      await client.shutdown();
    }
  });
});

describe('displayed Replicad edges', () => {
  it('gives every B-rep edge of the rendered GLB its own line span', async () => {
    const runtime = defineRuntime({ kernels: [replicadKernel()], bundlers: [esbuildBundler()] });
    const client = createTestRuntimeClient({
      runtime,
      files: {
        'main.ts': `
          import { makeBox, makeCylinder } from 'replicad';
          export default function main() {
            return [
              { name: 'box', shape: makeBox([0, 0, 0], [10, 20, 30]) },
              { name: 'rod', shape: makeCylinder(5, 20).translate([40, 0, 0]) },
            ];
          }
        `,
      },
    });
    await client.connect();
    const document = client.open({ source: { path: 'main.ts' }, watch: false });
    const view = document.view('model', { content: { includeEdges: true } });
    try {
      const rendered = await view.rendering();
      if (rendered.superseded || !rendered.rendering.success) {
        throw new Error('The fixture did not render.');
      }
      const artifact = asKnownArtifact(rendered.rendering.artifact);
      if (artifact?.mimeType !== 'model/gltf-binary') {
        throw new Error('The fixture rendered no GLB.');
      }
      const manifest = buildGltfComponentManifest(artifact.content);
      const { json, bin } = parseGltfBytes(artifact.content);
      const lengths = new Map<string, number[]>();
      for (const feature of buildGltfMeasurementFeatures(artifact.content, manifest).values()) {
        if (feature.kind !== 'line') {
          continue;
        }
        const { meshIndex, primitiveIndex } = feature.primitive;
        const primitive = json.meshes![meshIndex]!.primitives![primitiveIndex]!;
        const accessor = json.accessors![primitive.attributes!['POSITION']!]!;
        // The viewer also reads the vertex counts of older files, so check what this kernel wrote.
        const last = (primitive.extras!['edgeGroups'] as Array<{ start: number; count: number }>).at(-1)!;
        expect(last.start + last.count).toBe(accessor.count * 3);
        const offset = (json.bufferViews![accessor.bufferView!]!.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
        const positions = new Float32Array(bin.slice(offset, offset + accessor.count * 12).buffer);
        const point = (vertex: number) => positions.subarray(vertex * 3, vertex * 3 + 3);
        lengths.set(
          manifest.nodesById[feature.componentId]!.name,
          feature.edges!.map(({ start, count }) => {
            let length = 0;
            for (let vertex = start; vertex < start + count; vertex += 2) {
              const [from, to] = [point(vertex), point(vertex + 1)];
              length += Math.hypot(to[0]! - from[0]!, to[1]! - from[1]!, to[2]! - from[2]!);
            }
            return Math.round(length * 1000);
          }),
        );
      }
      const sorted = (name: string) => lengths.get(name)?.toSorted((a, b) => a - b);
      expect(sorted('box')).toEqual([10, 10, 10, 10, 20, 20, 20, 20, 30, 30, 30, 30]);
      // The seam, then the two rims.
      expect(sorted('rod')).toEqual([20, 31, 31]);
    } finally {
      view.close();
      document.close();
      await client.shutdown();
    }
  });
});
