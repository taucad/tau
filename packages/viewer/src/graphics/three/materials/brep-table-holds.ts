import { Matrix4, Vector3 } from 'three';
import type { Object3D } from 'three';
import { intersectRay } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import type { BrepTablePack } from '#graphics/three/materials/brep-table-pack.js';
import { drawnBrepTable } from '#graphics/three/materials/brep-table-preview.js';

/** Words of an instance record (face-table-v1.md § 7.1). */
const instanceWords = 16;

/** Directions along no axis: two of the three decide, as one may run along a surface or meet the joint of two faces. */
const directions = [
  [0.531, 0.6173, 0.5805],
  [-0.7071, 0.1213, 0.6966],
  [0.2113, -0.8467, 0.4884],
] as const;

/** A table with one of its instances and no other. */
const aloneOf = (table: FaceTable, instance: number): FaceTable => {
  const from = instance * instanceWords;
  const isInstances = (part: number, section: string): boolean => part === -1 && section === 'instances';
  return {
    ...table,
    header: { ...table.header, instances: [table.header.instances[instance]!] },
    words: (part, section) =>
      isInstances(part, section)
        ? table.words(part, section).subarray(from, from + instanceWords)
        : table.words(part, section),
    floats: (part, section) =>
      isInstances(part, section)
        ? table.floats(part, section).subarray(from, from + instanceWords)
        : table.floats(part, section),
  };
};

/**
 * Whether the solid of an instance holds a point of the world, by how often rays from it cross the instance's faces.
 *
 * @param pack - The pack on the presenter.
 * @param instance - The instance, of a closed part.
 * @param shown - What places the table in the world, and how often its words have changed.
 * @returns The test. It keeps its last answer, as an eye at rest asks for the same one each frame.
 */
export const createBrepInstanceHolds = (
  pack: BrepTablePack,
  instance: number,
  shown: Readonly<{ object: Object3D; revision: () => number }>,
): ((point: Vector3) => boolean) => {
  const toTable = new Matrix4();
  const at = new Vector3();
  const last = { point: new Vector3(Number.NaN), answer: false };
  let read: Readonly<{ revision: number; table: FaceTable }> | undefined;
  return (point) => {
    at.copy(point).applyMatrix4(toTable.copy(shown.object.matrixWorld).invert());
    const revision = shown.revision();
    if (read?.revision !== revision) {
      // The reference keeps what it works out of a table by the table's identity, and a parameter step moves its words.
      read = { revision, table: aloneOf(drawnBrepTable(pack), instance) };
    } else if (last.point.equals(at)) {
      return last.answer;
    }
    let odd = 0;
    for (const direction of directions) {
      let crossings = 0;
      intersectRay(read.table, at.toArray(), direction, {
        includeHidden: true,
        accept: ({ isUndecided }) => {
          crossings += isUndecided === true ? 0 : 1;
          return false;
        },
      });
      odd += crossings % 2;
    }
    last.point.copy(at);
    last.answer = odd > 1;
    return last.answer;
  };
};
