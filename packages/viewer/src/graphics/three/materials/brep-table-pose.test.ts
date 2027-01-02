// @vitest-environment node
import { Euler, Matrix4, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { instanceTransform, intersectRay } from '@taucad/brep-table-core';
import type { Mechanism } from '@taucad/kinematics';
import { loadBrepTable } from '#graphics/three/materials/brep-table-pack.js';
import { createBrepTablePose } from '#graphics/three/materials/brep-table-pose.js';
import { boxesModel } from '#graphics/three/materials/brep-table.test-utils.js';
import { getModelComponentId } from '#graphics/three/utils/model-component-owner.js';

const solid = { colour: [1, 1, 1], opacity: 1 } as const;
const load = loadBrepTable(
  boxesModel([
    { name: 'base', min: [0, 0, 0], max: [10, 10, 10], ...solid },
    { name: 'arm', min: [0, 0, 20], max: [30, 10, 30], ...solid },
    { name: 'loose', min: [0, 0, 0], max: [5, 5, 40], ...solid },
  ]).table,
);
if (!load.ok) {
  throw new Error(load.refusal.message);
}
const { pack } = load;
const mechanism: Mechanism = {
  schemaVersion: 1,
  units: { length: 'm', angle: 'deg' },
  root: 'base',
  links: { base: { components: ['base'] }, arm: { components: ['arm'] } },
  joints: { slide: { type: 'prismatic', parent: 'base', child: 'arm', origin: [0, 0, 0], axis: [1, 0, 0] } },
};
const components = {
  componentIds: new Map([
    [0, 'base'],
    [1, 'arm'],
    [2, 'loose'],
  ]),
  unitId: 'unit',
  mechanism,
};

describe('createBrepTablePose', () => {
  it('should have a marker for each part that a link names, and say nothing while none moved', () => {
    const pose = createBrepTablePose(pack, components);
    expect(pose.frame.children.map((marker) => getModelComponentId(marker))).toEqual(['base', 'arm']);
    expect(pose.outputs).toHaveLength(24);
    expect(pose.plan()).toBeUndefined();
    expect(pose.table()).toBe(pack.table);
    // What a product of matrices leaves of a part that stands still is no motion.
    pose.frame.children[1]!.matrix.elements[12] = 1e-15;
    expect(pose.plan()).toBeUndefined();
  });

  it('should put a part where its marker is, by the change of frames', () => {
    const pose = createBrepTablePose(pack, components);
    const [, arm] = pose.frame.children;
    const motion = new Matrix4().makeRotationFromEuler(new Euler(0.3, -0.7, 1.1)).setPosition(0.01, -0.02, 0.03);
    arm!.matrix.copy(motion);
    const values = [...pose.plan()!.outputs];
    expect(values.slice(0, 12)).toEqual([...instanceTransform(pack.table, 0)]);
    const tableToGltf = pose.frame.matrix.clone().invert();
    const expected = pose.frame.matrix.clone().multiply(motion).multiply(tableToGltf).elements;
    for (const [component, value] of values.slice(12).entries()) {
      expect(value).toBeCloseTo(expected[Math.floor(component / 3) * 4 + (component % 3)]!, 9);
    }
  });

  it('should give the table to measure at the pose, and leave the committed one', () => {
    const pose = createBrepTablePose(pack, components);
    // Along the table's +y, which is the glTF's -z.
    pose.frame.children[1]!.matrix.makeTranslation(0, 0, -0.1);
    const table = pose.table();
    // With the part that no link names, which is where it was.
    expect(table.header.bounds).toEqual([0, 0, 0, 30, 110, 40]);
    const [from, down] = [new Vector3(5, 105, 60).toArray(), [0, 0, -1] as const];
    expect(intersectRay(table, from, down)).toMatchObject({ instance: 1, t: 30 });
    expect(intersectRay(pack.table, from, down)).toBeUndefined();
    expect(pack.table.header.bounds).toEqual([0, 0, 0, 30, 10, 40]);
  });
});
