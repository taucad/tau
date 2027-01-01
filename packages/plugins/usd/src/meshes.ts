/** Geometry that is written in the assembly itself. */

import type { Stage } from '#stage.js';
import { applyToPoint, determinant, numbersOf } from '#transform.js';
import type { Matrix } from '#transform.js';

/** Triangles with shared vertices, in whatever frame the maker says. */
export type TriangleMesh = Readonly<{ positions: readonly number[]; indices: readonly number[] }>;

/**
 * The triangles of a `Mesh` prim.
 *
 * @param stage - The stage.
 * @param path - The prim.
 * @returns Its triangles in its own space, or `undefined` when it does not hold together.
 */
export const readMesh = (stage: Stage, path: string): TriangleMesh | undefined => {
  const positions = numbersOf(stage.value(path, 'points'));
  const counts = numbersOf(stage.value(path, 'faceVertexCounts'));
  const corners = numbersOf(stage.value(path, 'faceVertexIndices'));
  const isFlipped = stage.value(path, 'orientation') === 'leftHanded';
  const vertexCount = positions.length / 3;
  const indices: number[] = [];
  let at = 0;
  for (const count of counts) {
    const face = corners.slice(at, at + count);
    at += count;
    if (
      face.length !== count ||
      !face.every((corner) => Number.isInteger(corner) && corner >= 0 && corner < vertexCount)
    ) {
      return undefined;
    }
    for (let corner = 1; corner + 1 < count; corner++) {
      const [second, third] = isFlipped ? [face[corner + 1]!, face[corner]!] : [face[corner]!, face[corner + 1]!];
      indices.push(face[0]!, second, third);
    }
  }
  return indices.length === 0 || !positions.every((value) => Number.isFinite(value))
    ? undefined
    : { positions, indices };
};

/**
 * Put a mesh into another frame.
 *
 * @param mesh - The mesh.
 * @param matrix - The way there.
 * @returns The mesh there, still with its outside outside when the way mirrors.
 */
export const transformMesh = ({ positions, indices }: TriangleMesh, matrix: Matrix): TriangleMesh => {
  const moved: number[] = [];
  for (let at = 0; at < positions.length; at += 3) {
    moved.push(...applyToPoint(matrix, [positions[at]!, positions[at + 1]!, positions[at + 2]!]));
  }
  return { positions: moved, indices: determinant(matrix) < 0 ? indices.toReversed() : indices };
};
