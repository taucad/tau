// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { readFaceTable } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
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

  describe('the mechanism', () => {
    const value = {
      schemaVersion: 1,
      units: { length: 'mm', angle: 'deg' },
      root: 'base',
      links: { base: { components: [] }, arm: { components: ['component:turret'] } },
      joints: { yaw: { type: 'revolute', parent: 'base', child: 'arm', origin: [1, 2, 3], axis: [0, 0, 1] } },
    };
    const read = readFaceTable(fixtureOf('six-axis-arm.table.bin.gz'));
    if (!read.ok) {
      throw new Error('six-axis-arm');
    }
    const withMechanism = (mechanism: FaceTable['header']['mechanism']): FaceTable => ({
      ...read.value,
      header: { ...read.value.header, mechanism },
    });

    it('should be in the frame of the glTF, and the same object for a later table of the same one', () => {
      const first = createBrepTableComponents(withMechanism({ ref: 'a', value }), options);
      expect(first.manifest.mechanism!.units).toEqual({ length: 'm', angle: 'deg' });
      const { yaw } = first.manifest.mechanism!.joints;
      if (yaw?.type !== 'revolute') {
        throw new Error('no hinge');
      }
      for (const [axis, [origin, along]] of [
        [0.001, 0],
        [0.003, 1],
        [-0.002, 0],
      ].entries()) {
        expect(yaw.origin[axis as 0]).toBeCloseTo(origin!, 12);
        expect(yaw.axis[axis as 0]).toBeCloseTo(along!, 12);
      }
      const { mechanism } = first;
      const again = createBrepTableComponents(withMechanism({ ref: 'a', value }), { ...options, mechanism });
      expect(again.manifest.mechanism).toBe(first.manifest.mechanism);
      const changed = createBrepTableComponents(withMechanism({ ref: 'b', value }), { ...options, mechanism });
      expect(changed.manifest.mechanism).not.toBe(first.manifest.mechanism);
    });

    it('should be left out when the table only names it, or it is not one of its parts', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const named = { ...value, links: { ...value.links, arm: { components: ['component:wing'] } } };
      for (const mechanism of [
        undefined,
        { ref: 'a' },
        { ref: 'a', value: { ...value, joints: {} } },
        { ref: 'a', value: named },
      ]) {
        expect(createBrepTableComponents(withMechanism(mechanism), options).manifest).not.toHaveProperty('mechanism');
      }
      expect(warn).toHaveBeenCalledTimes(2);
      warn.mockRestore();
    });
  });
});
