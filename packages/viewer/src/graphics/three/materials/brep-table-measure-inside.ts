/**
 * Whether a body of a face table holds another (BRep WGSL blueprint, work package W42 slice 4). Bodies whose surfaces do
 * not meet are either apart or one inside the other, and one point of each shell tells which: a ray from it leaves a solid
 * once more than it enters. A count is taken only where every crossing is clear, and an answer only where rays agree; else
 * there is none.
 */

import { crossSurface } from '@taucad/brep-table-core';
import type { FaceTable } from '@taucad/brep-table-core';
import { cross, dot, length } from '#graphics/three/materials/brep-table-measure-shape.js';
import type { BrepPartShape, Vector } from '#graphics/three/materials/brep-table-measure-shape.js';

/** Words of an edge record, and floats of a face's box. */
const recordWords = { edge: 4, box: 6 } as const;

/** Rays cast before a point is given up. */
const maximumRays = 24;

/** Rays that must agree: a surface that is not the whole border of a solid can give one ray either count. */
const wantedRays = { closed: 2, open: 4 } as const;

/** The least a ray may be off a surface it crosses, as a sine: flatter, a rounding decides if it crosses. */
const leastSlope = 1e-3;

/** Directions spread over the sphere, along no axis: the golden angle from each to the next. */
const rays: readonly Vector[] = Array.from({ length: maximumRays }, (_, index) => {
  const z = 1 - (2 * index + 1.137) / maximumRays;
  const turn = 0.6180339887498949 * index * Math.PI * 2 + 0.4142;
  const radius = Math.sqrt(1 - z * z);
  return [radius * Math.cos(turn), radius * Math.sin(turn), z];
});

/**
 * A point on each shell of a part, on a border of a face, which the trims themselves run through: no point of a parameter
 * box is known to be on its face.
 *
 * @param table - The table.
 * @param part - The part.
 * @param shape - Its shape.
 * @returns The points, in the part's frame; faces that no edge joins count as shells of their own. `undefined` when no
 *   face of some shell can be read.
 * @public
 */
export const shellPoints = (table: FaceTable, part: number, shape: BrepPartShape): readonly Vector[] | undefined => {
  const shells = Array.from({ length: shape.faceCount }, (_, face) => face);
  const shellOf = (face: number): number => {
    let at = face;
    while (shells[at] !== at) {
      shells[at] = shells[shells[at]!]!;
      at = shells[at]!;
    }
    return at;
  };
  const edges = table.words(part, 'edges');
  for (let at = 0; at < edges.length; at += recordWords.edge) {
    const [a, b] = [edges[at]!, edges[at + 1]!];
    if (a < shape.faceCount && b < shape.faceCount) {
      shells[shellOf(a)] = shellOf(b);
    }
  }
  const points = new Map<number, Vector | undefined>();
  for (const face of shells.keys()) {
    const shell = shellOf(face);
    if (points.get(shell) === undefined) {
      const border = shape.facePieces(face).find(({ low }) => low.length === 1);
      points.set(shell, border?.at([0.5]).point);
    }
  }
  const found = [...points.values()].filter((point) => point !== undefined);
  return found.length === points.size ? found : undefined;
};

/** Whether a ray from a point in a part's frame leaves it an odd number of times; `undefined` where a crossing is unclear. */
function* oddSteps(
  { table, part, shape }: Readonly<{ table: FaceTable; part: number; shape: BrepPartShape }>,
  { origin, direction }: Readonly<{ origin: Vector; direction: Vector }>,
  within: number,
): Generator<void, boolean | undefined, void> {
  const boxes = table.floats(part, 'faceBoxes');
  let isOdd = false;
  for (let face = 0; face < shape.faceCount; face++) {
    let [near, far] = [0, Infinity];
    for (let axis = 0; axis < 3; axis++) {
      const at = face * recordWords.box + axis;
      const [a, b] = [
        (boxes[at]! - within - origin[axis]!) / direction[axis]!,
        (boxes[at + 3]! + within - origin[axis]!) / direction[axis]!,
      ];
      [near, far] = [Math.max(near, Math.min(a, b)), Math.min(far, Math.max(a, b))];
    }
    if (near > far) {
      continue;
    }
    yield;
    const surface = shape.facePieces(face)[0];
    if (surface === undefined) {
      return undefined;
    }
    const crossings = crossSurface(table, { part, face }, origin, direction);
    if (crossings === undefined) {
      return undefined;
    }
    const counted: number[] = [];
    for (const { t, u, v } of crossings) {
      if (shape.isNearBorder(face, [u, v], within)) {
        return undefined;
      }
      if (!shape.holds(face, u, v)) {
        continue;
      }
      const [along, across] = surface.at([u, v]).partials as readonly [Vector, Vector];
      const normal = cross(along, across);
      // One place found twice, from the patches on both sides of it, is not to be told from two.
      const isUnclear =
        Math.abs(dot(normal, direction)) < leastSlope * length(normal) ||
        counted.some((other) => Math.abs(other - t) <= within);
      if (isUnclear) {
        return undefined;
      }
      counted.push(t);
      isOdd = !isOdd;
    }
  }
  return isOdd;
}

/**
 * Says whether a part holds a point, in steps shorter than a frame.
 *
 * @param body - The part, its shape, and whether the kernel calls it a closed solid.
 * @param point - The point, in the part's frame, no nearer to the part's surface than `within`.
 * @param within - How far from its place the part's surface or a border of a face may be.
 * @returns Whether it does; `undefined` when rays do not agree or none is clear, and for an open part that some ray leaves
 *   an odd number of times: it may be a solid the kernel could not close, or a surface that holds nothing.
 * @public
 */
export function* holdsSteps(
  body: Readonly<{ table: FaceTable; part: number; shape: BrepPartShape }>,
  point: Vector,
  within: number,
): Generator<void, boolean | undefined, void> {
  const { bounds, closed } = body.table.header.parts[body.part]!;
  if (point.some((value, axis) => value < bounds[axis]! - within || value > bounds[axis + 3]! + within)) {
    return false;
  }
  let [odd, even] = [0, 0];
  const wanted = closed ? wantedRays.closed : wantedRays.open;
  for (const direction of rays) {
    const isOdd = yield* oddSteps(body, { origin: point, direction }, within);
    yield;
    odd += isOdd === true ? 1 : 0;
    even += isOdd === false ? 1 : 0;
    if (odd > 0 && (even > 0 || !closed)) {
      return undefined;
    }
    if (odd + even === wanted) {
      return odd > 0;
    }
  }
  return undefined;
}
