/**
 * The nearest points of two bodies of many faces (BRep WGSL blueprint, work package W42 slice 4). The faces of each are
 * split into halves by their boxes, only where they are looked at, and the pair of halves that can be nearest is always
 * looked at next. So the answer is that of a search of every face with every face, and most faces are never read.
 */

import type {
  MeasuredShape,
  NearestPoints,
  SearchedCells,
} from '#graphics/three/materials/brep-table-measure-solve.js';
import { nearestSteps } from '#graphics/three/materials/brep-table-measure-solve.js';

/** The least corner of a box, then its greatest. */
type Box = readonly [number, number, number, number, number, number];

/** A body as its faces: a box around each, and what reads one. */
export type BodyFaces = Readonly<{
  boxes: readonly Box[];
  /** Reads a face, in steps; one of no pieces cannot be read. */
  read: (face: number) => Generator<void, MeasuredShape, void>;
}>;

/** Some faces of a body, their halves made when they are asked for. */
type Group = Readonly<{ faces: readonly number[]; box: Box; size: number; halves: () => readonly [Group, Group] }>;

const groupOf = (boxes: readonly Box[], faces: readonly number[]): Group => {
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity] as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  for (const face of faces) {
    const of = boxes[face]!;
    for (let axis = 0; axis < 3; axis++) {
      box[axis] = Math.min(box[axis]!, of[axis]!);
      box[axis + 3] = Math.max(box[axis + 3]!, of[axis + 3]!);
    }
  }
  const spans = [box[3] - box[0], box[4] - box[1], box[5] - box[2]];
  let halves: readonly [Group, Group] | undefined;
  return {
    faces,
    box,
    size: Math.hypot(...spans),
    halves() {
      if (halves === undefined) {
        const axis = spans.indexOf(Math.max(...spans));
        const middle = box[axis]! + box[axis + 3]!;
        const [low, high]: [number[], number[]] = [[], []];
        for (const face of faces) {
          (boxes[face]![axis]! + boxes[face]![axis + 3]! < middle ? low : high).push(face);
        }
        // Boxes with one middle are told apart by nothing: any half will do.
        const isTold = low.length > 0 && high.length > 0;
        const half = Math.floor(faces.length / 2);
        halves = [
          groupOf(boxes, isTold ? low : faces.slice(0, half)),
          groupOf(boxes, isTold ? high : faces.slice(half)),
        ];
      }
      return halves;
    },
  };
};

/** The least two boxes are apart. */
const leastBetween = (a: Box, b: Box): number =>
  Math.hypot(
    Math.max(0, a[0] - b[3], b[0] - a[3]),
    Math.max(0, a[1] - b[4], b[1] - a[4]),
    Math.max(0, a[2] - b[5], b[2] - a[5]),
  );

type Pair = Readonly<{ least: number; a: Group; b: Group }>;

/** Adds a pair to a heap whose first is the least; of two as near, the smaller, which gives a distance sooner. */
const isBefore = (one: Pair, other: Pair): boolean =>
  one.least < other.least || (one.least === other.least && one.a.size + one.b.size < other.a.size + other.b.size);
const push = (heap: Pair[], pair: Pair): void => {
  let at = heap.length;
  heap.push(pair);
  while (at > 0) {
    const above = Math.floor((at - 1) / 2);
    if (!isBefore(pair, heap[above]!)) {
      break;
    }
    heap[at] = heap[above]!;
    at = above;
  }
  heap[at] = pair;
};
/** Which of the two places under one comes first. */
const nearerBelow = (heap: readonly Pair[], at: number): number => {
  const below = 2 * at + 1;
  return below + 1 < heap.length && isBefore(heap[below + 1]!, heap[below]!) ? below + 1 : below;
};
const pop = (heap: Pair[]): Pair | undefined => {
  const first = heap[0];
  const last = heap.pop();
  if (last !== undefined && heap.length > 0) {
    let at = 0;
    let below = nearerBelow(heap, at);
    while (below < heap.length && isBefore(heap[below]!, last)) {
      heap[at] = heap[below]!;
      at = below;
      below = nearerBelow(heap, at);
    }
    heap[at] = last;
  }
  return first;
};

/**
 * Finds the nearest points of two bodies, in steps far shorter than a frame.
 *
 * @param first - One body.
 * @param second - The other, in the same frame.
 * @param nothing - A distance no longer than this is none, and ends the search.
 * @returns The points, after the steps; `undefined` when a face that could hold one cannot be read.
 * @public
 */
export function* nearestBodySteps(
  first: BodyFaces,
  second: BodyFaces,
  nothing: number,
): Generator<void, NearestPoints | undefined, void> {
  const a = groupOf(first.boxes, [...first.boxes.keys()]);
  yield;
  const b = groupOf(second.boxes, [...second.boxes.keys()]);
  yield;
  const heap: Pair[] = [{ least: leastBetween(a.box, b.box), a, b }];
  let best: NearestPoints | undefined;
  const cells: SearchedCells = new Map();
  for (let next = pop(heap); next !== undefined; next = pop(heap)) {
    if (best !== undefined && (next.least >= best.distance || best.distance <= nothing)) {
      break;
    }
    const isSplitA = next.a.faces.length > 1 && (next.b.faces.length === 1 || next.a.size >= next.b.size);
    if (isSplitA || next.b.faces.length > 1) {
      for (const half of (isSplitA ? next.a : next.b).halves()) {
        const pair = isSplitA ? { a: half, b: next.b } : { a: next.a, b: half };
        push(heap, { least: leastBetween(pair.a.box, pair.b.box), ...pair });
      }
    } else {
      const shapeA = yield* first.read(next.a.faces[0]!);
      const shapeB = yield* second.read(next.b.faces[0]!);
      if (shapeA.length === 0 || shapeB.length === 0) {
        return undefined;
      }
      best = yield* nearestSteps(shapeA, shapeB, { known: best, cells });
    }
    yield;
  }
  return best;
}
