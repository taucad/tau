/* oxlint-disable no-bitwise -- Curve headers are bit fields. */
/**
 * Where a face table's edge polylines run on its faces (BRep WGSL blueprint, work package W42). A table ships its edges as
 * points and leaves them out of its program (face-table-v1.md § 5.8), so a parameter step moves the faces and not the
 * points. Each point is found once on a trim curve of a face beside its edge, at the committed words; after a step the same
 * place on the same curve, read from the words on screen, is where the point went. Structure does not change in a step
 * (invariant I9), so the curve is still there.
 *
 * Finding every point takes seconds on a large table, so it is done in steps, in the table worker or in slices
 * (`startBrepTableEdgeAnchors`). Nothing here needs Three: the worker loads this module.
 */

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

/**
 * Where the edges of one part run: for each point of an edge's polyline, a trim curve of a face beside the edge and the
 * parameter along it. Plain arrays, which a worker transfers.
 *
 * @public
 */
export type BrepTableEdgeAnchors = Readonly<{
  /** The face each edge follows; `none` for an edge that is not on a trim curve of either of its faces. */
  faces: Uint32Array<ArrayBuffer>;
  /** Where each edge's points start in `curves` and `places`, and their count. */
  firsts: Uint32Array<ArrayBuffer>;
  /** The trim curve of the part each point is on. */
  curves: Uint32Array<ArrayBuffer>;
  /** The point's parameter along that curve, in [0, 1]. */
  places: Float64Array<ArrayBuffer>;
}>;

const distanceBetween = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The poles of the Bézier being evaluated: a trim's degree has four bits. */
const poles = new Float64Array(16 * recordWords.pole);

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
  for (let index = 0; index < (degree + 1) * recordWords.pole; index++) {
    poles[index] = trimPoles[first + index]!;
  }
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
const distanceToPolyline = (
  points: Float32Array,
  [first, count]: readonly [number, number],
  [x, y, z]: Point,
): number => {
  let nearest = Infinity;
  for (let at = first * 3; at < (first + count - 1) * 3; at += 3) {
    const [px, py, pz] = [x - points[at]!, y - points[at + 1]!, z - points[at + 2]!];
    const dx = points[at + 3]! - points[at]!;
    const dy = points[at + 4]! - points[at + 1]!;
    const dz = points[at + 5]! - points[at + 2]!;
    const squared = dx * dx + dy * dy + dz * dz;
    const t = squared === 0 ? 0 : Math.min(Math.max((px * dx + py * dy + pz * dz) / squared, 0), 1);
    nearest = Math.min(nearest, (px - dx * t) ** 2 + (py - dy * t) ** 2 + (pz - dz * t) ** 2);
  }
  return Math.sqrt(nearest);
};

/** What reads the box of an edge's points, minimums then maximums, once: a large part has many edges, read in steps. */
const edgeBoxes = (edges: Uint32Array, points: Float32Array): ((edge: number) => Float64Array) => {
  const known = new Map<number, Float64Array>();
  return (edge) => {
    let box = known.get(edge);
    if (box === undefined) {
      box = new Float64Array(6);
      const first = edges[edge * recordWords.edge + 2]! * 3;
      const end = first + edges[edge * recordWords.edge + 3]! * 3;
      for (let axis = 0; axis < 3; axis++) {
        let [low, high] = [Infinity, -Infinity];
        for (let at = first + axis; at < end; at += 3) {
          low = Math.min(low, points[at]!);
          high = Math.max(high, points[at]!);
        }
        box[axis] = low;
        box[axis + 3] = high;
      }
      known.set(edge, box);
    }
    return box;
  };
};

/** Whether a point is in a box made larger on all sides. */
const isInBox = (box: Float64Array, [x, y, z]: Point, within: number): boolean =>
  x > box[0]! - within &&
  x < box[3]! + within &&
  y > box[1]! - within &&
  y < box[4]! + within &&
  z > box[2]! - within &&
  z < box[5]! + within;

const gapOf = (samples: readonly Point[]): number =>
  Math.max(...samples.slice(1).map((point, index) => distanceBetween(point, samples[index]!)));

/**
 * A trim curve of a face, sampled.
 *
 * @public
 */
export type SampledCurve = Readonly<{
  face: number;
  curve: number;
  samples: readonly Point[];
  /** The longest way between two samples: no point of the curve is farther than this from both ends of its piece. */
  gap: number;
  /** The trim after it in its loop, past those across a pole or an apex; itself when it is the only one. */
  next: number;
}>;

type Evaluate = ReturnType<typeof curveEvaluator>;

/** The place on one curve nearest a point, when it is within a distance: halvings of the bracket around the nearest sample. */
const nearestOn = (
  evaluate: Evaluate,
  { face, curve, samples, gap }: SampledCurve,
  { point, within }: Readonly<{ point: Point; within: number }>,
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

/**
 * Which trim curves run along the edges of a part.
 *
 * @public
 */
export type BrepTableEdgeTrims = Readonly<{
  edgeCount: number;
  /** The first point of an edge's polyline and their count. */
  runOf: (edge: number) => readonly [number, number];
  /** The faces beside an edge, each once. */
  sidesOf: (edge: number) => readonly number[];
  /**
   * Finds the trim curves of a face by the edge they run along, once: a step a curve. One as near to two edges as a
   * polyline is to its curve is under both: which it belongs to is told by how the trims join.
   */
  curvesOf: (face: number) => Generator<void, ReadonlyMap<number, readonly SampledCurve[]>, void>;
  evaluate: Evaluate;
  /** How far, in millimetres, a point of an edge may lie from its trim curve. */
  slack: number;
}>;

/**
 * Prepares the search for the trim curves of a part's edges.
 *
 * @param table - The committed table.
 * @param part - The part.
 * @returns The search.
 * @public
 */
export const brepTableEdgeTrims = (table: FaceTable, part: number): BrepTableEdgeTrims => {
  const words = partWordsOf(table, part);
  const edges = table.words(part, 'edges');
  const points = table.floats(part, 'edgePoints');
  const { surfaceFit, trimApproximation, edge: deflection } = table.header.tolerance;
  const slack = anchorSlack + surfaceFit + trimApproximation;
  const evaluate = curveEvaluator(words);
  const edgeCount = edges.length / recordWords.edge;
  const boxOf = edgeBoxes(edges, points);
  const runOf = (edge: number): readonly [number, number] => [
    edges[edge * recordWords.edge + 2]!,
    edges[edge * recordWords.edge + 3]!,
  ];
  const sidesOf = (edge: number): readonly number[] => {
    const [a, b] = [edges[edge * recordWords.edge]!, edges[edge * recordWords.edge + 1]!];
    return (a === b ? [a] : [a, b]).filter((face) => face !== none);
  };

  const edgesByFace = new Map<number, number[]>();
  for (let edge = 0; edge < edgeCount; edge++) {
    for (const face of sidesOf(edge)) {
      const beside = edgesByFace.get(face);
      if (beside === undefined) {
        edgesByFace.set(face, [edge]);
      } else {
        beside.push(edge);
      }
    }
  }

  /** The edges of a face a curve runs along, as far as their polylines can tell. */
  const edgesAlong = (face: number, samples: readonly Point[]): readonly number[] => {
    const middle = samples.filter((_, index) => index % 4 === 2);
    const within = slack + (deflection?.linear ?? 0);
    // Most edges of a face are nowhere near the curve: their boxes say so.
    return (edgesByFace.get(face) ?? []).filter((edge) =>
      middle.every(
        (point) => isInBox(boxOf(edge), point, within) && distanceToPolyline(points, runOf(edge), point) < within,
      ),
    );
  };

  /** Each face's trim curves by the edge they run along. */
  const curvesByFace = new Map<number, ReadonlyMap<number, readonly SampledCurve[]>>();
  function* curvesOf(face: number): Generator<void, ReadonlyMap<number, readonly SampledCurve[]>, void> {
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
      const around: Array<Omit<SampledCurve, 'next'>> = [];
      for (let curve = first; curve < first + count; curve++) {
        const samples = Array.from({ length: samplePieces + 1 }, (_, index) =>
          evaluate(face, curve, index / samplePieces),
        ).filter((point) => point !== undefined);
        // A trim across a pole or an apex is no edge.
        if (samples.length > samplePieces && samples.some((point) => distanceBetween(point, samples[0]!) >= 1e-9)) {
          around.push({ face, curve, samples, gap: gapOf(samples) });
        }
        yield;
      }
      for (const [index, sampled] of around.entries()) {
        const found = { ...sampled, next: around[(index + 1) % around.length]!.curve };
        for (const edge of edgesAlong(face, sampled.samples)) {
          const along = byEdge.get(edge);
          if (along === undefined) {
            byEdge.set(edge, [found]);
          } else {
            along.push(found);
          }
        }
        yield;
      }
    }
    curvesByFace.set(face, byEdge);
    return byEdge;
  }
  return { edgeCount, runOf, sidesOf, curvesOf, evaluate, slack };
};

/** Finds the edges of one part: a step a trim curve, and a step an edge. */
function* partAnchorSteps(table: FaceTable, part: number): Generator<void, BrepTableEdgeAnchors, void> {
  const { edgeCount, runOf, sidesOf, curvesOf, evaluate, slack } = brepTableEdgeTrims(table, part);
  const points = table.floats(part, 'edgePoints');
  const firsts = new Uint32Array(edgeCount + 1);
  for (let edge = 0; edge < edgeCount; edge++) {
    firsts[edge + 1] = firsts[edge]! + runOf(edge)[1];
  }
  yield;

  const faces = new Uint32Array(edgeCount).fill(none);
  const curves = new Uint32Array(firsts[edgeCount]!);
  const places = new Float64Array(firsts[edgeCount]!);
  /** Stores the places of an edge's points on some curves, and says whether every point has one. */
  const place = (edge: number, candidates: readonly SampledCurve[]): boolean => {
    const [first, count] = runOf(edge);
    for (let index = 0; index < count; index++) {
      const point = pointAt(points, first + index);
      let least = slack;
      for (const candidate of candidates) {
        const [t, distance] = nearestOn(evaluate, candidate, { point, within: least });
        if (distance < least) {
          least = distance;
          curves[firsts[edge]! + index] = candidate.curve;
          places[firsts[edge]! + index] = t;
        }
      }
      if (least === slack) {
        return false;
      }
    }
    return true;
  };
  for (let edge = 0; edge < edgeCount; edge++) {
    for (const face of sidesOf(edge)) {
      const beside = yield* curvesOf(face);
      if (place(edge, beside.get(edge) ?? [])) {
        faces[edge] = face;
        break;
      }
    }
    yield;
  }
  return { faces, firsts, curves, places };
}

/**
 * Finds where the edges of a table run, in steps far shorter than a frame.
 *
 * @param table - The committed table.
 * @returns The anchors of each part, after the steps.
 * @public
 */
export function* brepTableEdgeAnchorSteps(table: FaceTable): Generator<void, readonly BrepTableEdgeAnchors[], void> {
  const parts: BrepTableEdgeAnchors[] = [];
  for (const part of table.header.parts.keys()) {
    parts.push(yield* partAnchorSteps(table, part));
  }
  return parts;
}

/**
 * Evaluates the edges of a part at the words on screen.
 *
 * @param drawn - The table over the words on screen. Each surface is read once: a later step needs another placer.
 * @param part - The part.
 * @param anchors - Where the part's edges run.
 * @returns Writes an edge's segments, two points each in the polyline's order, from a float of an array, and answers
 *   whether it could: an edge that was not found, or whose curve has no point now, leaves the array half written.
 * @public
 */
export const brepTableEdgePlacer = (
  drawn: FaceTable,
  part: number,
  { faces, firsts, curves, places }: BrepTableEdgeAnchors,
): ((edge: number, into: Float32Array, at: number) => boolean) => {
  const evaluate = curveEvaluator(partWordsOf(drawn, part));
  return (edge, into, at) => {
    const face = faces[edge]!;
    if (face === none) {
      return false;
    }
    const [first, end] = [firsts[edge]!, firsts[edge + 1]!];
    for (let index = first; index < end; index++) {
      const point = evaluate(face, curves[index]!, places[index]!);
      if (point === undefined) {
        return false;
      }
      // The end of one segment and the start of the next.
      const to = at + (index - first) * 6;
      for (let axis = 0; axis < 3; axis++) {
        if (index > first) {
          into[to - 3 + axis] = point[axis]!;
        }
        if (index < end - 1) {
          into[to + axis] = point[axis]!;
        }
      }
    }
    return true;
  };
};
