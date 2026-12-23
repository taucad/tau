/* oxlint-disable no-bitwise -- Curve headers are bit fields. */
/**
 * Where a face table's edge polylines run on its faces (BRep WGSL blueprint, work package W42). A table ships its edges as
 * points and leaves them out of its program (face-table-v1.md § 5.8), so a parameter step moves the faces and not the
 * points. Each point is found once on a trim curve of a face beside its edge, at the committed words; after a step the same
 * place on the same curve, read from the words on screen, is where the point went. Structure does not change in a step
 * (invariant I9), so the curve is still there.
 */

import { Box3 } from 'three';
import { curveType, evaluateSurface, none, partWordsOf, readSurface } from '@taucad/brep-table-core';
import type { FaceTable, Surface } from '@taucad/brep-table-core';

type PartWords = ReturnType<typeof partWordsOf>;
type Point = readonly [number, number, number];

/** Words of a face, a loop, a curve and an edge record (face-table-v1.md §§ 5.1, 5.4, 5.5, 5.8), and floats of a trim pole. */
const recordWords = { face: 16, loop: 4, curve: 8, edge: 4, pole: 3 } as const;

/** Pieces a trim curve is sampled in to find which edge it is and where along it a point lies. */
const samplePieces = 16;

/** Halvings of the bracket around the nearest sample: to a two-millionth of the curve. */
const refinements = 16;

/** Samples of a curve this near each other, in millimetres, are one place. */
const tieDistance = 1e-4;

/** How far, in millimetres, a polyline's point may lie from its trim curve beside the table's own tolerances. */
const anchorSlack = 1e-2;

/** A point of an edge polyline: its face, the trim curve of the part and the parameter along that curve. */
type Anchor = Readonly<{ face: number; curve: number; t: number }>;

const distanceBetween = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The point of a trim curve at `t` in [0, 1], in its face's parameters. */
const trimPoint = (
  { curves, trimPoles }: PartWords,
  floats: Float32Array,
  { curve, t }: Readonly<{ curve: number; t: number }>,
): readonly [number, number] => {
  const at = curve * recordWords.curve;
  const type = curves[at]! & 0xff;
  if (type === curveType.line) {
    return [
      floats[at + 1]! + (floats[at + 3]! - floats[at + 1]!) * t,
      floats[at + 2]! + (floats[at + 4]! - floats[at + 2]!) * t,
    ];
  }
  if (type === curveType.arc) {
    const angle = floats[at + 4]! + floats[at + 5]! * t;
    return [floats[at + 1]! + floats[at + 3]! * Math.cos(angle), floats[at + 2]! + floats[at + 3]! * Math.sin(angle)];
  }
  // A rational Bézier: de Casteljau on the homogeneous poles.
  const degree = (curves[at]! >>> 8) & 15;
  const first = curves[at + 1]! * recordWords.pole;
  const poles = Float64Array.from(trimPoles.subarray(first, first + (degree + 1) * recordWords.pole));
  for (let level = degree; level > 0; level--) {
    for (let index = 0; index < level * recordWords.pole; index++) {
      poles[index] = poles[index]! * (1 - t) + poles[index + recordWords.pole]! * t;
    }
  }
  return [poles[0]! / poles[2]!, poles[1]! / poles[2]!];
};

/** Evaluates the trim curves of a part in part space, each face's surface read once. */
const curveEvaluator = (words: PartWords): ((face: number, curve: number, t: number) => Point | undefined) => {
  const surfaces = new Map<number, Surface | undefined>();
  const faceFloats = new Float32Array(words.faces.buffer, words.faces.byteOffset, words.faces.length);
  const curveFloats = new Float32Array(words.curves.buffer, words.curves.byteOffset, words.curves.length);
  return (face, curve, t) => {
    if (!surfaces.has(face)) {
      surfaces.set(face, readSurface(words, face));
    }
    const surface = surfaces.get(face);
    if (surface === undefined) {
      return undefined;
    }
    let [u, v] = trimPoint(words, curveFloats, { curve, t });
    if (surface.kind === 'bezierSet') {
      // A trim along the face's end can be a rounding past it, where no patch is.
      const at = face * recordWords.face + 7;
      u = Math.min(Math.max(u, faceFloats[at]!), faceFloats[at + 1]!);
      v = Math.min(Math.max(v, faceFloats[at + 2]!), faceFloats[at + 3]!);
    }
    return evaluateSurface(surface, u, v);
  };
};

const pointAt = (points: Float32Array, index: number): Point => [
  points[index * 3]!,
  points[index * 3 + 1]!,
  points[index * 3 + 2]!,
];

/** The distance from a point to a run of a polyline's points. */
const distanceToPolyline = (points: Float32Array, [first, count]: readonly [number, number], point: Point): number => {
  let nearest = Infinity;
  for (let index = first; index < first + count - 1; index++) {
    const a = pointAt(points, index);
    const b = pointAt(points, index + 1);
    const along = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const;
    const squared = along[0] ** 2 + along[1] ** 2 + along[2] ** 2;
    const t =
      squared === 0
        ? 0
        : Math.min(
            Math.max(
              ((point[0] - a[0]) * along[0] + (point[1] - a[1]) * along[1] + (point[2] - a[2]) * along[2]) / squared,
              0,
            ),
            1,
          );
    nearest = Math.min(
      nearest,
      distanceBetween(point, [a[0] + along[0] * t, a[1] + along[1] * t, a[2] + along[2] * t]),
    );
  }
  return nearest;
};

const distanceToBox = ({ min, max }: Box3, [x, y, z]: Point): number =>
  Math.hypot(Math.max(min.x - x, 0, x - max.x), Math.max(min.y - y, 0, y - max.y), Math.max(min.z - z, 0, z - max.z));

const gapOf = (samples: readonly Point[]): number =>
  Math.max(...samples.slice(1).map((point, index) => distanceBetween(point, samples[index]!)));

/** A trim curve of a face, sampled. */
type SampledCurve = Readonly<{
  face: number;
  curve: number;
  samples: readonly Point[];
  /** The longest way between two samples: no point of the curve is farther than this from both ends of its piece. */
  gap: number;
}>;

/**
 * Follows the edge polylines of one part through parameter steps.
 *
 * @public
 */
export type BrepTableEdgeFollower = Readonly<{
  /**
   * Where an edge's points are at the words on screen.
   *
   * @param drawn - The table over the words on screen.
   * @param edges - The edges to evaluate.
   * @returns For each edge, `x, y, z` a point in the polyline's order, or `undefined` for an edge that is not on a trim
   * curve of either of its faces.
   */
  pointsOf: (drawn: FaceTable, edges: Iterable<number>) => ReadonlyMap<number, Float32Array | undefined>;
  /** The edges beside some faces. */
  edgesOf: (faces: Iterable<number>) => ReadonlySet<number>;
}>;

/**
 * Creates the follower of a part's edges. An edge is found on its faces' trims the first time it is asked for.
 *
 * @param table - The committed table.
 * @param part - The part.
 * @returns The follower.
 * @public
 */
export const createBrepTableEdgeFollower = (table: FaceTable, part: number): BrepTableEdgeFollower => {
  const words = partWordsOf(table, part);
  const edges = table.words(part, 'edges');
  const points = table.floats(part, 'edgePoints');
  const { surfaceFit, trimApproximation, edge: deflection } = table.header.tolerance;
  const slack = anchorSlack + surfaceFit + trimApproximation;
  const evaluate = curveEvaluator(words);
  const runOf = (edge: number): readonly [number, number] => [
    edges[edge * recordWords.edge + 2]!,
    edges[edge * recordWords.edge + 3]!,
  ];
  const sidesOf = (edge: number): readonly number[] =>
    [...new Set([edges[edge * recordWords.edge]!, edges[edge * recordWords.edge + 1]!])].filter(
      (face) => face !== none,
    );

  const edgesByFace = new Map<number, number[]>();
  for (let edge = 0; edge * recordWords.edge < edges.length; edge++) {
    for (const face of sidesOf(edge)) {
      edgesByFace.set(face, [...(edgesByFace.get(face) ?? []), edge]);
    }
  }

  const boxes = new Map<number, Box3>();
  const boxOf = (edge: number): Box3 => {
    const known = boxes.get(edge);
    if (known !== undefined) {
      return known;
    }
    const [first, count] = runOf(edge);
    const box = new Box3().setFromArray(points.subarray(first * 3, (first + count) * 3));
    boxes.set(edge, box);
    return box;
  };

  /** Each face's trim curves by the edge they run along: a curve is the nearest of its face's edges, over its length. */
  const curvesByFace = new Map<number, ReadonlyMap<number, readonly SampledCurve[]>>();
  const curvesOf = (face: number): ReadonlyMap<number, readonly SampledCurve[]> => {
    const known = curvesByFace.get(face);
    if (known !== undefined) {
      return known;
    }
    const byEdge = new Map<number, SampledCurve[]>();
    const firstLoop = words.faces[face * recordWords.face + 2]!;
    const loopCount = words.faces[face * recordWords.face + 3]!;
    for (let loop = firstLoop; loop < firstLoop + loopCount; loop++) {
      const first = words.loops[loop * recordWords.loop]!;
      const count = words.loops[loop * recordWords.loop + 1]!;
      for (let curve = first; curve < first + count; curve++) {
        const samples = Array.from({ length: samplePieces + 1 }, (_, index) =>
          evaluate(face, curve, index / samplePieces),
        ).filter((point) => point !== undefined);
        const middle = samples.filter((_, index) => index % 4 === 2);
        if (samples.length <= samplePieces || samples.every((point) => distanceBetween(point, samples[0]!) < 1e-9)) {
          // A trim across a pole or an apex is no edge.
          continue;
        }
        let nearest = -1;
        let least = slack + (deflection?.linear ?? 0);
        for (const edge of edgesByFace.get(face) ?? []) {
          let distance = 0;
          for (const point of middle) {
            // Most edges of a face are nowhere near the curve: their boxes say so.
            distance = Math.max(distance, distanceToBox(boxOf(edge), point));
            if (distance >= least) {
              break;
            }
            distance = Math.max(distance, distanceToPolyline(points, runOf(edge), point));
          }
          if (distance < least) {
            least = distance;
            nearest = edge;
          }
        }
        if (nearest >= 0) {
          byEdge.set(nearest, [...(byEdge.get(nearest) ?? []), { face, curve, samples, gap: gapOf(samples) }]);
        }
      }
    }
    curvesByFace.set(face, byEdge);
    return byEdge;
  };

  /** The place on one curve nearest a point, when it is within a distance: halvings of the bracket around the nearest sample. */
  const nearestOn = (
    { face, curve, samples, gap }: SampledCurve,
    point: Point,
    within: number,
  ): readonly [number, number] => {
    const distances = samples.map((sample) => distanceBetween(sample, point));
    const nearest = Math.min(...distances);
    let best: readonly [number, number] = [0, Infinity];
    if (nearest > within + gap) {
      return best;
    }
    for (const [index, start] of distances.entries()) {
      // A closed curve starts and ends in one place: the point is after the start or before the end.
      if (start > nearest + tieDistance) {
        continue;
      }
      let [t, distance] = [index / samplePieces, start];
      let step = 0.5 / samplePieces;
      for (let round = 0; round < refinements && distance > 0; round++) {
        for (const candidate of [Math.max(t - step, 0), Math.min(t + step, 1)]) {
          const next = distanceBetween(evaluate(face, curve, candidate) ?? [Infinity, 0, 0], point);
          if (next < distance) {
            [t, distance] = [candidate, next];
          }
        }
        step /= 2;
      }
      best = distance < best[1] ? [t, distance] : best;
    }
    return best;
  };

  const anchorsOf = (edge: number): readonly Anchor[] | undefined => {
    const [first, count] = runOf(edge);
    for (const face of sidesOf(edge)) {
      const curves = curvesOf(face).get(edge) ?? [];
      const anchors: Anchor[] = [];
      for (let index = first; index < first + count; index++) {
        const point = pointAt(points, index);
        let best: Anchor | undefined;
        let least = slack;
        for (const curve of curves) {
          const [t, distance] = nearestOn(curve, point, least);
          if (distance < least) {
            least = distance;
            best = { face, curve: curve.curve, t };
          }
        }
        if (best === undefined) {
          break;
        }
        anchors.push(best);
      }
      if (anchors.length === count) {
        return anchors;
      }
    }
    return undefined;
  };
  const anchored = new Map<number, readonly Anchor[] | undefined>();

  return {
    pointsOf: (drawn, asked) => {
      const evaluateDrawn = curveEvaluator(partWordsOf(drawn, part));
      const out = new Map<number, Float32Array | undefined>();
      for (const edge of asked) {
        if (!anchored.has(edge)) {
          anchored.set(edge, anchorsOf(edge));
        }
        const placed = anchored.get(edge)?.map(({ face, curve, t }) => evaluateDrawn(face, curve, t));
        out.set(
          edge,
          placed === undefined || placed.includes(undefined)
            ? undefined
            : Float32Array.from((placed as readonly Point[]).flat()),
        );
      }
      return out;
    },
    edgesOf: (faces) => new Set([...faces].flatMap((face) => edgesByFace.get(face) ?? [])),
  };
};
