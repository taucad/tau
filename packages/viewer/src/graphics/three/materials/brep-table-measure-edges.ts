/**
 * Which trim curves are an edge of a face table (BRep WGSL blueprint, work package W42 slice 4). A table does not say it:
 * an edge is a polyline and two faces, and a trim near two edges can belong to either. The trims of an edge follow each
 * other in one loop from its first point to its last, and pass through every point of its polyline. A run of trims that
 * does both is the edge; what it misses them by is stated with it, and there is no answer when none does.
 */

import * as THREE from 'three';
import type { SampledCurve } from '#graphics/three/materials/brep-table-edge-anchors.js';
import { distance, dot, length, subtract } from '#graphics/three/materials/brep-table-measure-shape.js';
import type {
  BrepPartShape,
  Calculated,
  ShapePiece,
  Vector,
} from '#graphics/three/materials/brep-table-measure-shape.js';

/** Corrections of a point's place on a trim, from the nearest of its samples. */
const maximumCorrections = 12;

/** Points of a polyline looked for between two yields. */
const pointsPerStep = 16;

/** Samples of a trim this near each other, in millimetres, are one place. */
const tieDistance = 1e-4;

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

/** How far a point is from the nearest of some trims: from their nearest samples, by steps along the tangent. */
const distanceToTrims = (trims: ReadonlyArray<readonly [SampledCurve, ShapePiece]>, point: Vector): number => {
  const measured = trims.map(([sampled, piece]) => {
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
 * Finds the trims of a face that are an edge, in steps far shorter than a frame.
 *
 * @param shape - The part.
 * @param face - A face beside the edge.
 * @param run - The edge's polyline and the trims near it.
 * @returns The trims; `undefined` when no run of them is the edge.
 * @public
 */
export function* edgePathSteps(
  shape: BrepPartShape,
  face: number,
  run: EdgeRun,
): Generator<void, EdgePath | undefined, void> {
  const { points, isClosed, slack, nothing } = run;
  const total = polylineLength(points);
  let best: EdgePath | undefined;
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
    const isBetter = best === undefined || deviation + gaps < best.deviation + best.gaps;
    if (deviation > slack || !isBetter || long + gaps + 2 * (deviation + nothing) * points.length < total) {
      continue;
    }
    const pieces = chain.curves.map(({ curve }, index) => ({
      curve,
      isReversed: chain.isReversed,
      length: lengths[index]!.value,
    }));
    best = {
      face,
      pieces: chain.isReversed ? pieces.toReversed() : pieces,
      length: long,
      lengthError: gaps + lengths.reduce((sum, { error }) => sum + error, 0),
      deviation,
      gaps,
    };
  }
  return best;
}
