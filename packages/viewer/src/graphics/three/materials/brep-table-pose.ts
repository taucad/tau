/**
 * The pose of a table's joints (BRep WGSL blueprint, work package W42 slice 5): a link's motion as the instance transforms of
 * the parts it carries. The mesh view's pose composer moves a marker for each of them, so which part follows which link is
 * decided once for both views; here the markers' matrices become the table's own. Nothing of a pose is in the table (I1).
 */

import { Matrix4, Object3D } from 'three';
import { instanceTransform, transformBox } from '@taucad/brep-table-core';
import type { ArtifactOutput, FaceTable, FaceTableHeader } from '@taucad/brep-table-core';
import type { Mechanism } from '@taucad/kinematics';
import { drawnInstancesOf } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import type { BrepTablePreviewPlan } from '#graphics/three/materials/brep-table-preview-source.js';
import { setModelComponentOwner } from '#graphics/three/utils/model-component-owner.js';

const transformWords = 12;
/** An instance record's words, and where its transform starts (face-table-v1.md § 7.1). */
const instanceRecord = { words: 16, transformAt: 4 } as const;

/** From glTF space (metres, +y up), where a mechanism is, to table space (millimetres, +z up): `(x, y, z)` is `(x, -z, y) * 1000`. */
const gltfToTable = new Matrix4().set(1000, 0, 0, 0, 0, 0, -1000, 0, 0, 1000, 0, 0, 0, 0, 0, 1);

/** How far a marker's matrix is from none by rounding alone, in radians and metres. */
const still = 1e-12;
const identity = new Matrix4();
const isStill = ({ elements }: Matrix4): boolean =>
  elements.every((value, index) => Math.abs(value - identity.elements[index]!) <= still);

/**
 * The pose of one table on screen: of the parts that a link of its mechanism names. No other part can move.
 *
 * @public
 */
export type BrepTablePose = Readonly<{
  /** What a pose composer poses: a marker for each of these parts, under glTF space. It goes into the table's group. */
  frame: Object3D;
  /** The words a pose writes: the transforms of these parts. */
  outputs: readonly ArtifactOutput[];
  /** Their values at the markers' pose; `undefined` when no part is away from its committed place. */
  plan: () => BrepTablePreviewPlan | undefined;
  /** The committed table with its parts at the markers' pose: the table itself when none moved. */
  table: () => FaceTable;
}>;

/** The instance transform under a motion in glTF space: the axes, then the place. */
const posedTransform = (motion: Matrix4, committed: ArrayLike<number>): number[] => {
  const m = motion.elements;
  // The motion in table space. The change of axes swaps and turns entries, and only the place has a length: no rounding.
  const axes = [m[0], -m[2], m[1], -m[8], m[10], -m[9], m[4], -m[6], m[5]] as const;
  const place = [m[12] * 1000, -m[14] * 1000, m[13] * 1000] as const;
  return Array.from({ length: transformWords }, (_, component) => {
    const [column, row] = [Math.floor(component / 3) * 3, component % 3];
    return (
      axes[row]! * committed[column]! +
      axes[3 + row]! * committed[column + 1]! +
      axes[6 + row]! * committed[column + 2]! +
      (column === 9 ? place[row]! : 0)
    );
  });
};

/**
 * Creates the markers of the parts that the links of a mechanism name.
 *
 * @param pack - The pack on the presenter.
 * @param components - The component of each drawn instance, the unit they belong to, and the table's mechanism.
 * @returns The pose; drop it when the presenter shows another pack.
 * @public
 */
export const createBrepTablePose = (
  { table }: Pick<BrepTablePack, 'table'>,
  {
    componentIds,
    unitId,
    mechanism,
  }: Readonly<{ componentIds: ReadonlyMap<number, string>; unitId: string; mechanism: Mechanism }>,
): BrepTablePose => {
  const linked = new Set(Object.values(mechanism.links).flatMap(({ components }) => components));
  const frame = new Object3D();
  frame.name = 'TauBrepTablePose';
  frame.matrixAutoUpdate = false;
  frame.matrix.copy(gltfToTable);
  frame.matrixWorldNeedsUpdate = true;
  const parts = [...componentIds].flatMap(([instance, componentId]) => {
    if (!linked.has(componentId)) {
      return [];
    }
    const marker = new Object3D();
    setModelComponentOwner(marker, { unitId, componentId });
    frame.add(marker);
    return [{ instance, marker, committed: [...instanceTransform(table, instance)] }];
  });
  const transformsNow = (): number[][] =>
    parts.map(({ marker, committed }) =>
      isStill(marker.matrix) ? committed : posedTransform(marker.matrix, committed),
    );
  const isAtRest = (): boolean => parts.every(({ marker }) => isStill(marker.matrix));
  const slots = new Float64Array(0);
  return {
    frame,
    outputs: parts.flatMap(({ instance }, at) =>
      Array.from({ length: transformWords }, (_, component) => ({
        reg: at * transformWords + component,
        instance,
        component,
      })),
    ),
    plan: () =>
      isAtRest()
        ? undefined
        : { lane: 'program', slots, outputs: Float64Array.from(transformsNow().flat()), moved: [] },
    table: () => {
      if (isAtRest()) {
        return table;
      }
      const words = new Uint32Array(table.words(-1, 'instances'));
      const floats = new Float32Array(words.buffer);
      for (const [index, transform] of transformsNow().entries()) {
        floats.set(transform, parts[index]!.instance * instanceRecord.words + instanceRecord.transformAt);
      }
      const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (const { instance, part } of drawnInstancesOf(table)) {
        const at = instance * instanceRecord.words + instanceRecord.transformAt;
        const transform = floats.subarray(at, at + transformWords);
        const posed = transformBox(
          table.header.parts[part]!.bounds,
          transform as unknown as Parameters<typeof transformBox>[1],
        );
        for (let axis = 0; axis < 3; axis++) {
          box[axis] = Math.min(box[axis]!, posed[axis]!);
          box[axis + 3] = Math.max(box[axis + 3]!, posed[axis + 3]!);
        }
      }
      return {
        ...table,
        header: { ...table.header, bounds: box as unknown as FaceTableHeader['bounds'] },
        words: (part, section) => (section === 'instances' ? words : table.words(part, section)),
        floats: (part, section) => (section === 'instances' ? floats : table.floats(part, section)),
      };
    },
  };
};
