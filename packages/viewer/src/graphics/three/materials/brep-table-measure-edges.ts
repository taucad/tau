/**
 * Which trim curves are an edge of a face table (BRep WGSL blueprint, work package W42 slice 4). A table does not say it:
 * an edge is a polyline and two faces, and a trim near two edges can belong to either. The trims of an edge follow each
 * other in one loop from its first point to its last, and pass through every point of its polyline. A run of trims that
 * does both is the edge; what it misses them by is stated with it, and there is no answer when none does.
 *
 * Its polyline alone does not settle which run: a kernel writes a shallow arc as its two ends, which are those of its chord
 * too, and a face between the two has a trim for each. So the faces beside an edge must agree on its shape.
 */

import * as THREE from 'three';
import type { SampledCurve } from '#graphics/three/materials/brep-table-edge-anchors.js';
import { distance, dot, length, subtract } from '#graphics/three/materials/brep-table-measure-shape.js';
import type {
  BrepPartShape,
  Calculated,
  ShapeCircle,
  ShapePiece,
  Vector,
} from '#graphics/three/materials/brep-table-measure-shape.js';

/** Corrections of a point's place on a trim, from the nearest of its samples. */
const maximumCorrections = 12;

/** Points of a polyline looked for between two yields. */
const pointsPerStep = 16;

/** Samples of a trim this near each other, in millimetres, are one place. */
const tieDistance = 1e-4;

/** The samples of a trim, of its 17, at which two paths are held against each other: its quarters. */
const comparedSamples = [4, 8, 12] as const;

/** How much longer than its polyline an edge may be, as a part of it: the points are where the curve bends. */
const largestExcess = 0.02;

/**
 * An edge as the trim curves of one face, in the order of its polyline.
 *
 * @public
 */
export type EdgePath = Readonly<{
  face: number;
  pieces: ReadonlyArray<Readonly<{ curve: number; isReversed: boolean; length: number }>>;
  length: number;
  /** What the length may be off by for how it was summed. */
  lengthError: number;
  /** The farthest a point of the polyline, which is on the kernel's own curve, is from the trims. */
  deviation: number;
  /** The gaps between the trims, and from their ends to the ends of the polyline, together. */
  gaps: number;
  /** The trims, sampled and as curves in space. */
  trims: ReadonlyArray<readonly [SampledCurve, ShapePiece]>;
}>;

/**
 * An edge as the faces beside it have it.
 *
 * @public
 */
export type AgreedEdge = Readonly<{
  /** The path of the face that states the edge best. */
  path: EdgePath;
  /** The circle the edge is on, how far around it goes, and how far apart the faces have its radius. */
  circle: (ShapeCircle & Readonly<{ sweep: number; spread: number }>) | undefined;
  /** How far apart the lengths of all paths that can be the edge are. */
  lengthSpread: number;
}>;

/**
 * What an edge's trims are looked for by.
 *
 * @public
 */
export type EdgeRun = Readonly<{
  /** The polyline, whose last point is the first of a closed edge. */
  points: readonly Vector[];
  isClosed: boolean;
  /** The trims of the face near the polyline. */
  found: readonly SampledCurve[];
  /** How far a point of the polyline may lie from its trim. */
  slack: number;
  /** Lengths no longer than this are none. */
  nothing: number;
}>;

/** The length of a polyline. */
export const polylineLength = (points: readonly Vector[]): number =>
  points.slice(1).reduce((total, point, index) => total + distance(point, points[index]!), 0);

/**
 * How far a point is from the nearest of some trims: from their nearest samples, by steps along the tangent. A distance no
 * longer than `enough` may be more than the least.
 */
const distanceToTrims = (trims: EdgePath['trims'], point: Vector, enough = 0): number => {
  // A trim is no farther from its middle sample than its samples are apart, together: most need no other look.
  const middles = trims.map(([{ samples }]) => distance(samples[Math.floor(samples.length / 2)]!, point));
  const bound = Math.min(...middles);
  const near = trims.filter(([{ samples, gap }], index) => middles[index]! - (samples.length / 2 + 1) * gap <= bound);
  const measured = near.map(([sampled, piece]) => {
    const distances = sampled.samples.map((sample) => distance(sample, point));
    return { sampled, piece, distances, least: Math.min(...distances) };
  });
  let nearest = Math.min(...measured.map(({ least }) => least));
  for (const { sampled, piece, distances, least } of measured) {
    if (least - sampled.gap > nearest) {
      continue;
    }
    const pieces = distances.length - 1;
    // A closed trim starts and ends in one place: the point is after the start or before the end.
    const starts = distances.flatMap((apart, index) => (apart <= least + tieDistance ? [index] : []));
    for (const start of starts) {
      const [low, high] = [Math.max(start - 1, 0) / pieces, Math.min(start + 1, pieces) / pieces];
      let t = start / pieces;
      for (let step = 0; step < maximumCorrections; step++) {
        const { point: on, partials } = piece.at([t]);
        const [along] = partials as readonly [Vector];
        nearest = Math.min(nearest, distance(on, point));
        if (nearest <= enough) {
          return nearest;
        }
        const next = THREE.MathUtils.clamp(t + dot(subtract(point, on), along) / (dot(along, along) || 1), low, high);
        if (Math.abs(next - t) < 1e-9) {
          break;
        }
        t = next;
      }
    }
  }
  return nearest;
};

type Chain = Readonly<{ curves: readonly SampledCurve[]; isReversed: boolean; ends: number; joints: number }>;

/** The runs of trims, one after the other in their loop, that start and end where a polyline does. */
const chainsOf = ({ points, found, slack }: EdgeRun): readonly Chain[] => {
  const [start, end] = [points[0]!, points.at(-1)!];
  const byCurve = new Map(found.map((sampled) => [sampled.curve, sampled]));
  return found.flatMap((first) => {
    const chains: Chain[] = [];
    const from = first.samples[0]!;
    if (Math.min(distance(from, start), distance(from, end)) > slack) {
      return chains;
    }
    const curves: SampledCurve[] = [];
    let joints = 0;
    let next: SampledCurve | undefined = first;
    while (next !== undefined) {
      const gap: number = curves.length === 0 ? 0 : distance(curves.at(-1)!.samples.at(-1)!, next.samples[0]!);
      if (gap > slack) {
        break;
      }
      joints += gap;
      curves.push(next);
      const to = next.samples.at(-1)!;
      for (const isReversed of [false, true]) {
        const [head, tail] = isReversed ? [end, start] : [start, end];
        const [before, after] = [distance(from, head), distance(to, tail)];
        if (Math.max(before, after) <= slack) {
          chains.push({ curves: [...curves], isReversed, ends: before + after, joints });
        }
      }
      next = next.next === first.curve ? undefined : byCurve.get(next.next);
    }
    return chains;
  });
};

/** Whether a closed run goes the other way round than its polyline: how it leaves the point both start from tells. */
const goesBackward = ({ points }: EdgeRun, { curves }: Chain): boolean => {
  const [from, to] = curves[0]!.samples;
  const tangent = subtract(to!, from!);
  const ahead = subtract(points[1]!, points[0]!);
  const behind = subtract(points.at(-2)!, points.at(-1)!);
  return dot(tangent, ahead) / (length(ahead) || 1) < dot(tangent, behind) / (length(behind) || 1);
};

/**
 * Finds the runs of trims of a face that can be an edge, in steps far shorter than a frame.
 *
 * @param shape - The part.
 * @param face - A face beside the edge.
 * @param run - The edge's polyline and the trims near it.
 * @returns Each run that starts and ends where the edge does and passes through its points.
 * @public
 */
export function* edgePathsSteps(
  shape: BrepPartShape,
  face: number,
  run: EdgeRun,
): Generator<void, readonly EdgePath[], void> {
  const { points, isClosed, slack, nothing } = run;
  const total = polylineLength(points);
  const paths: EdgePath[] = [];
  for (const chain of chainsOf(run)) {
    if (isClosed && chain.isReversed !== goesBackward(run, chain)) {
      continue;
    }
    const lengths: Array<Calculated<number>> = [];
    for (const { curve } of chain.curves) {
      lengths.push(shape.curveLength(face, curve));
      yield;
    }
    const long = lengths.reduce((sum, { value }) => sum + value, 0);
    const gaps = chain.ends + chain.joints;
    // A curve is no shorter than a polyline through its points.
    if (long <= nothing || long > total * (1 + largestExcess) + 4 * slack || long < total - 2 * slack * points.length) {
      continue;
    }
    const trims = chain.curves.map((sampled) => [sampled, shape.curve(face, sampled.curve)!] as const);
    let deviation = 0;
    for (const [index, point] of points.entries()) {
      if (index % pointsPerStep === pointsPerStep - 1) {
        yield;
      }
      deviation = Math.max(deviation, distanceToTrims(trims, point));
      if (deviation > slack) {
        break;
      }
    }
    if (deviation > slack || long + gaps + 2 * (deviation + nothing) * points.length < total) {
      continue;
    }
    const pieces = chain.curves.map(({ curve }, index) => ({
      curve,
      isReversed: chain.isReversed,
      length: lengths[index]!.value,
    }));
    paths.push({
      face,
      pieces: chain.isReversed ? pieces.toReversed() : pieces,
      length: long,
      lengthError: gaps + lengths.reduce((sum, { error }) => sum + error, 0),
      deviation,
      gaps,
      trims,
    });
  }
  return paths;
}

/** Whether the quarters of the trims of either path are no farther from the other path than a distance: a step a trim. */
function* alongSteps(a: EdgePath, b: EdgePath, within: number): Generator<void, boolean, void> {
  for (const [from, to] of [
    [a, b],
    [b, a],
  ] as const) {
    for (const [{ samples }] of from.trims) {
      if (comparedSamples.some((at) => distanceToTrims(to.trims, samples[at]!, within) > within)) {
        return false;
      }
      yield;
    }
  }
  return true;
}

type PathCircle = ShapeCircle & Readonly<{ sweep: number }>;

/** The circle all of a path's trims lie on. */
const circleOf = (shape: BrepPartShape, { face, pieces }: EdgePath, within: number): PathCircle | undefined => {
  let circle: ShapeCircle | undefined;
  let sweep = 0;
  // A trim around a pole or an apex has no length, and says nothing of the edge that ends there.
  for (const { curve } of pieces.filter(({ length: long }) => long > within)) {
    const next = shape.circleOf(face, curve);
    if (next === undefined) {
      return undefined;
    }
    if (
      circle !== undefined &&
      (Math.abs(circle.radius - next.radius) > within || distance(circle.center, next.center) > within)
    ) {
      return undefined;
    }
    circle ??= next;
    sweep += next.sweep;
  }
  return circle === undefined || circle.radius <= within ? undefined : { ...circle, sweep };
};

/** What a place on a path may be off by, and what the table's tolerances leave open of any place. */
type EdgeErrors = Readonly<{ errorOf: (path: EdgePath) => number; within: number }>;

/** A path of each face beside an edge that have one shape, the face that states the edge best first. */
type Match = Readonly<{
  paths: readonly EdgePath[];
  misses: number;
  circle: AgreedEdge['circle'];
  /** Whether one face has a circle where the other has a line or another circle, within their errors of each other. */
  isDisputed: boolean;
}>;

const matchOf = (shape: BrepPartShape, paths: readonly EdgePath[], { errorOf, within }: EdgeErrors): Match => {
  const circles = paths.map((path) => circleOf(shape, path, within));
  const [circle, ...others] = circles.filter((stated) => stated !== undefined);
  const spread = Math.max(0, ...others.map(({ radius }) => Math.abs(radius - circle!.radius)));
  const isStraight = paths.some(({ face, pieces }) => pieces.every(({ curve }) => shape.isStraight(face, curve)));
  const allowed = paths.reduce((sum, path) => sum + errorOf(path), 0);
  const isRound = circle !== undefined && !isStraight && spread <= allowed;
  return {
    // Only a face that is no net can say that the edge is a circle, and then it states the edge best.
    paths: isRound && circles[0] === undefined ? paths.toReversed() : paths,
    misses: paths.reduce((sum, { deviation, gaps }) => sum + deviation + gaps, 0),
    circle: isRound ? { ...circle, spread } : undefined,
    isDisputed: circle !== undefined && !isRound,
  };
};

/**
 * Picks the path of an edge that the faces beside it agree on, in steps far shorter than a frame.
 *
 * @param shape - The part.
 * @param sides - The paths each face has for the edge, the face that states it best first.
 * @param errors - What the places on the paths may be off by.
 * @returns The edge; `undefined` when the faces have it otherwise, or have it in two ways as good.
 * @public
 */
export function* agreedEdgeSteps(
  shape: BrepPartShape,
  sides: ReadonlyArray<readonly EdgePath[]>,
  errors: EdgeErrors,
): Generator<void, AgreedEdge | undefined, void> {
  const { errorOf, within } = errors;
  const [first = [], second] = sides;
  const matches: Match[] = [];
  for (const a of first) {
    if (second === undefined) {
      matches.push(matchOf(shape, [a], errors));
    }
    for (const b of second ?? []) {
      if (yield* alongSteps(a, b, errorOf(a) + errorOf(b))) {
        matches.push(matchOf(shape, [a, b], errors));
      }
    }
  }
  matches.sort((a, b) => Number(a.isDisputed) - Number(b.isDisputed) || a.misses - b.misses);
  const [best] = matches;
  if (best === undefined) {
    return undefined;
  }
  // The points of the polyline are on the kernel's own curve: they tell paths apart that miss them by more than this.
  const rivals = matches.filter(
    ({ misses, isDisputed }) => isDisputed === best.isDisputed && misses <= best.misses + within,
  );
  const path = best.paths[0]!;
  for (const { paths } of rivals.slice(1)) {
    const other = paths[0]!;
    if (other !== path && !(yield* alongSteps(path, other, errorOf(path) + errorOf(other)))) {
      return undefined;
    }
  }
  const { circle } = best;
  const isRound = rivals.every(
    (rival) => rival.circle !== undefined && Math.abs(rival.circle.radius - (circle?.radius ?? 0)) <= within,
  );
  const lengths = rivals.flatMap(({ paths }) => paths.map(({ length: long }) => long));
  return { path, circle: isRound ? circle : undefined, lengthSpread: Math.max(...lengths) - Math.min(...lengths) };
}
