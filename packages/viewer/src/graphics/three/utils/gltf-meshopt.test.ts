import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Box3, Vector2 } from 'three';
import type { BufferAttribute, Mesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { buildGltfComponentManifest } from '#graphics/metadata/gltf-component-manifest.js';
import { applyFatLineSegments } from '#graphics/three/materials/gltf-edges.js';
import { releaseGltfBinaryChunk } from '#graphics/three/utils/gltf-binary-chunk.js';
import { registerMeshoptDecoder } from '#graphics/three/utils/gltf-meshopt.js';
import {
  applyInPlaceGeometryUpdate,
  captureInPlaceGeometryTargets,
} from '#graphics/three/utils/in-place-geometry-update.js';
import { inspectGlb } from '#utils/inspect-glb.js';

const readFixture = (name: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(readFileSync(path.join(import.meta.dirname, 'fixtures', name)));

const parse = async (bytes: Uint8Array<ArrayBuffer>): Promise<GLTF> =>
  registerMeshoptDecoder(new GLTFLoader()).parseAsync(bytes.buffer, '');

const expectBox = (min: ArrayLike<number>, max: ArrayLike<number>): void => {
  for (const [axis, size] of [10, 20, 30].entries()) {
    expect(min[axis]).toBeCloseTo(0, 2);
    expect(max[axis]).toBeCloseTo(size, 2);
  }
};

describe('meshopt-compressed GLB', () => {
  it('should load the decoder only for a file that declares the compression', async () => {
    const plain = await parse(readFixture('flanged-housing.glb'));
    const compressed = await parse(readFixture('box-meshopt.glb'));

    expect(plain.parser.options.meshoptDecoder).toBeNull();
    expect(compressed.parser.options.meshoptDecoder).toMatchObject({ supported: true });
    compressed.scene.updateMatrixWorld(true);
    const bounds = new Box3().setFromObject(compressed.scene, true);
    expectBox(bounds.min.toArray(), bounds.max.toArray());
  });

  it('should still decode a buffer view after the loader copy is released', async () => {
    const bytes = readFixture('box-meshopt.glb');
    const { parser } = await parse(bytes);

    releaseGltfBinaryChunk(parser, bytes);

    const compression = parser.plugins['EXT_meshopt_compression']!;
    const indices = new Uint16Array((await compression.loadBufferView!(0))!);
    expect(indices).toHaveLength(36);
    expect(Math.max(...indices)).toBe(23);
  });

  it('should read component and document bounds in decoded units', () => {
    const bytes = readFixture('box-meshopt.glb');

    const manifest = buildGltfComponentManifest(bytes);
    const bounds = Object.values(manifest.nodesById).find((node) => node.bounds)?.bounds;
    expectBox(bounds!.min, bounds!.max);

    const { bbox } = inspectGlb(bytes);
    expectBox(bbox.min, bbox.max);
  });

  it('should expand quantized edges into the same line endpoints', async () => {
    const gltf = await parse(readFixture('box-meshopt.glb'));

    applyFatLineSegments(gltf, { resolution: new Vector2(800, 600), backend: 'webgl' });

    let lines: Mesh | undefined;
    gltf.scene.traverse((object) => {
      if (object.type === 'LineSegments2') {
        lines = object as Mesh;
      }
    });
    const start = lines!.geometry.getAttribute('instanceStart') as BufferAttribute;
    const end = lines!.geometry.getAttribute('instanceEnd') as BufferAttribute;
    expect(start.count).toBe(12);
    lines!.updateWorldMatrix(true, false);
    const box = new Box3().setFromBufferAttribute(start).union(new Box3().setFromBufferAttribute(end));
    box.applyMatrix4(lines!.matrixWorld);
    expectBox(box.min.toArray(), box.max.toArray());
  });

  it('should send a compressed replacement through the full loader', async () => {
    const bytes = readFixture('box-meshopt.glb');
    const gltf = await parse(bytes);
    const targets = captureInPlaceGeometryTargets({
      scene: gltf.scene,
      associations: gltf.parser.associations,
      bytes,
    });

    expect(targets && applyInPlaceGeometryUpdate(targets, bytes)).toBeFalsy();
  });
});
