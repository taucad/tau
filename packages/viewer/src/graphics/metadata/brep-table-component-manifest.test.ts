// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readFaceTable } from '@taucad/brep-table-core';
import { createBrepTableComponents } from '#graphics/metadata/brep-table-component-manifest.js';
import { dedupeComponentId } from '#graphics/metadata/component-manifest.utils.js';
import { buildGltfComponentManifest } from '#graphics/metadata/gltf-component-manifest.js';

const fixtureOf = (file: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(
    gunzipSync(readFileSync(fileURLToPath(new URL(`../../bench/brep-gh/fixtures/${file}`, import.meta.url)))),
  );

const options = { sourceFile: 'main.ts', geometryHash: 'build' };

describe('dedupeComponentId', () => {
  it('should number a repeated id, and pass over a number the model uses itself', () => {
    const used = new Map<string, number>();
    const ids = ['plate', 'plate', 'plate#2', 'bolt#2', 'bolt', 'bolt', 'plate'].map((id) =>
      dedupeComponentId(id, used),
    );
    expect(ids).toEqual(['plate', 'plate#2', 'plate#2#2', 'bolt#2', 'bolt', 'bolt#3', 'plate#3']);
  });
});

describe('createBrepTableComponents', () => {
  it.each(['gridfinity-box', 'drinking-glass', 'helical-gear', 'six-axis-arm', 'spur-gearbox'])(
    'should describe the components the same build has as a glTF, %s',
    (model) => {
      const read = readFaceTable(fixtureOf(`${model}.table.bin.gz`));
      if (!read.ok) {
        throw new Error(model);
      }
      const { manifest, componentIds } = createBrepTableComponents(read.value, options);
      const gltf = buildGltfComponentManifest(fixtureOf(`${model}.glb.gz`), options);

      expect(manifest.rootId).toBe(gltf.rootId);
      expect(manifest.nodeOrder).toEqual(gltf.nodeOrder);
      expect([...componentIds.values()]).toEqual(manifest.nodesById['root']!.childIds);
      for (const id of gltf.nodeOrder) {
        const [node, expected] = [manifest.nodesById[id]!, gltf.nodesById[id]!];
        expect(node).toMatchObject({
          name: expected.name,
          kind: expected.kind,
          selector: expected.selector,
          depth: expected.depth,
          path: expected.path,
          childIds: expected.childIds,
        });
        expect(node.parentId).toBe(expected.parentId);
        expect(node.reference).toEqual(expected.reference);
        // The table view fades a component as the mesh view does, so its menu offers the same actions.
        expect(node.capabilities).toEqual(expected.capabilities);
        if (id !== gltf.rootId) {
          // The table's box holds its faces' boxes, which can be a little loose; the glTF's holds its vertices.
          const [box, vertices] = [node.bounds!, expected.bounds!];
          for (const axis of [0, 1, 2] as const) {
            for (const outside of [vertices.min[axis] - box.min[axis], box.max[axis] - vertices.max[axis]]) {
              expect(outside).toBeGreaterThan(-1e-6);
              expect(outside).toBeLessThan(vertices.radius * 0.2);
            }
          }
        }
      }
    },
  );
});
