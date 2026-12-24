/* oxlint-disable no-bitwise -- Face flags and curve headers are bit fields. */
/**
 * The exact shape of a face table's part, for measuring (BRep WGSL blueprint, work package W42 slice 4): its surfaces and
 * trim curves evaluated with their derivatives in 64-bit floats, straight from the records (face-table-v1.md §§ 5, 6). No
 * triangle is made. Lengths are in table millimetres, in the part's frame.
 */

import { curveType, faceFlag, faceTableLimits, partWordsOf, readSurface } from '@taucad/brep-table-core';
import type { BezierPatch, FaceTable, Frame, Surface } from '@taucad/brep-table-core';
import { readTrim, straightTrim, trimRegion } from '#graphics/three/materials/brep-table-measure-trims.js';
import type { Trim, TrimRegion } from '#graphics/three/materials/brep-table-measure-trims.js';

/** A point or a direction. */
export type Vector = readonly [number, number, number];

/** A point of a shape and its derivative along each of the shape's parameters. */
export type ShapeSample = Readonly<{ point: Vector; partials: readonly Vector[] }>;

/**
 * A smooth piece of a shape: a point (no parameter), a curve (one) or a surface (two).
 *
 * @public
 */
export type ShapePiece = Readonly<{
  low: readonly number[];
  high: readonly number[];
  at: (parameters: readonly number[]) => ShapeSample;
  /** Whether the piece has the point at some parameters: the trims of a face cut its surface. */
  holds: (parameters: readonly number[]) => boolean;
  /** Parameters to start a search from, over the whole of the piece's range: a face's trims may cut some off. */
  seeds: () => ReadonlyArray<readonly number[]>;
  /** A ball around the whole piece: a centre and a radius, neither of which rests on samples. */
  ball: () => Readonly<{ center: Vector; radius: number }>;
  /** No smaller than the length of the derivative along each parameter anywhere on the piece. */
  fastest: () => readonly number[];
}>;

/**
 * A circle a record states.
 *
 * @public
 */
export type ShapeCircle = Readonly<{ center: Vector; normal: Vector; radius: number }>;

/** Words of a face, a loop and a curve record (face-table-v1.md §§ 5.1, 5.4, 5.5). */
const recordWords = { face: 16, loop: 4, curve: 8 } as const;

const tau = Math.PI * 2;

export const add = (a: Vector, b: Vector, scale = 1): Vector => [
  a[0] + b[0] * scale,
  a[1] + b[1] * scale,
  a[2] + b[2] * scale,
];
export const subtract = (a: Vector, b: Vector): Vector => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: Vector, b: Vector): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vector, b: Vector): Vector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const length = (a: Vector): number => Math.hypot(a[0], a[1], a[2]);
export const distance = (a: Vector, b: Vector): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const combine = (frame: Frame, [x, y, z]: Vector): Vector => [
  frame.x[0] * x + frame.y[0] * y + frame.z[0] * z,
  frame.x[1] * x + frame.y[1] * y + frame.z[1] * z,
  frame.x[2] * x + frame.y[2] * y + frame.z[2] * z,
];

/** A surface of revolution about its frame's `z`: the meridian `(rho, z)` and its derivative, at `u`. */
const revolved = (
  frame: Frame,
  u: number,
  [rho, z, dRho, dZ]: readonly [number, number, number, number],
): ShapeSample => {
  const [cos, sin] = [Math.cos(u), Math.sin(u)];
  return {
    point: add(frame.origin, combine(frame, [rho * cos, rho * sin, z])),
    partials: [combine(frame, [-rho * sin, rho * cos, 0]), combine(frame, [dRho * cos, dRho * sin, dZ])],
  };
};

/** The Bernstein basis of a degree at `t` into `values`, and its derivative into `slopes`. */
const bernsteinInto = (
  { values, slopes }: Readonly<{ values: Float64Array; slopes: Float64Array }>,
  degree: number,
  t: number,
): void => {
  // The basis one degree lower first, whose differences are the derivative.
  values[0] = 1;
  for (let step = 1; step < degree; step++) {
    values[step] = values[step - 1]! * t;
    for (let index = step - 1; index > 0; index--) {
      values[index] = values[index]! * (1 - t) + values[index - 1]! * t;
    }
    values[0] *= 1 - t;
  }
  if (degree === 0) {
    slopes[0] = 0;
    return;
  }
  slopes[degree] = degree * values[degree - 1]!;
  for (let index = degree - 1; index > 0; index--) {
    slopes[index] = degree * (values[index - 1]! - values[index]!);
  }
  slopes[0] = -degree * values[0];
  values[degree] = values[degree - 1]! * t;
  for (let index = degree - 1; index > 0; index--) {
    values[index] = values[index]! * (1 - t) + values[index - 1]! * t;
  }
  values[0] *= 1 - t;
};

/** The largest degree of a curve or a net (face-table-v1.md § 5.3). */
const maximumDegree = faceTableLimits.bezierDegree;
const basisRoom = (): Readonly<{ values: Float64Array; slopes: Float64Array }> => ({
  values: new Float64Array(maximumDegree + 1),
  slopes: new Float64Array(maximumDegree + 1),
});
/** Scratch of {@link patchAt}: no evaluation runs inside another. */
const [basisU, basisV] = [basisRoom(), basisRoom()];
/** The homogeneous point, then its derivatives along `u` and `v`. */
const sums = new Float64Array(12);

/** A rational patch at face parameters. */
const patchAt = (
  { degreeU, degreeV }: Extract<Surface, { kind: 'bezierSet' }>,
  { box: [u0, u1, v0, v1], poles }: BezierPatch,
  [u, v]: readonly [number, number],
): ShapeSample => {
  const [spanU, spanV] = [u1 - u0 || 1, v1 - v0 || 1];
  bernsteinInto(basisU, degreeU, Math.min(Math.max((u - u0) / spanU, 0), 1));
  bernsteinInto(basisV, degreeV, Math.min(Math.max((v - v0) / spanV, 0), 1));
  sums.fill(0);
  for (let axis = 0; axis < 4; axis++) {
    for (let j = 0; j <= degreeV; j++) {
      let [row, slope] = [0, 0];
      for (let index = 0; index <= degreeU; index++) {
        const pole = poles[(index + j * (degreeU + 1)) * 4 + axis]!;
        row += basisU.values[index]! * pole;
        slope += basisU.slopes[index]! * pole;
      }
      sums[axis]! += basisV.values[j]! * row;
      sums[axis + 4]! += (basisV.values[j]! * slope) / spanU;
      sums[axis + 8]! += (basisV.slopes[j]! * row) / spanV;
    }
  }
  const w = sums[3]!;
  const point: Vector = [sums[0]! / w, sums[1]! / w, sums[2]! / w];
  const partial = (at: number): Vector => [
    (sums[at]! - point[0] * sums[at + 3]!) / w,
    (sums[at + 1]! - point[1] * sums[at + 3]!) / w,
    (sums[at + 2]! - point[2] * sums[at + 3]!) / w,
  ];
  return { point, partials: [partial(4), partial(8)] };
};

/** The poles of a patch in space, whose hull it lies in. */
const hullOf = ({ poles }: BezierPatch): readonly Vector[] =>
  Array.from({ length: poles.length / 4 }, (_, pole) => {
    const w = poles[pole * 4 + 3]!;
    return [poles[pole * 4]! / w, poles[pole * 4 + 1]! / w, poles[pole * 4 + 2]! / w];
  });

/** No smaller than the length of a patch's partial derivatives anywhere on it: from the differences of its poles. */
const patchFastest = (
  { degreeU, degreeV }: Extract<Surface, { kind: 'bezierSet' }>,
  patch: BezierPatch,
): readonly [number, number] => {
  const { box, poles } = patch;
  const hull = hullOf(patch);
  const [center] = hull as readonly [Vector];
  const reach = Math.max(...hull.map((pole) => distance(pole, center)));
  const weightOf = (pole: number): number => poles[pole * 4 + 3]!;
  const least = Math.min(...hull.map((_, pole) => weightOf(pole)));
  // About a pole, the derivative of `n / w` is `(n' - (n / w) w') / w`, and `n / w` is no longer than `reach`.
  const along = (degree: number, stride: number, isLast: (pole: number) => boolean): number => {
    let most = 0;
    for (const [pole, from] of hull.entries()) {
      if (!isLast(pole)) {
        const next = pole + stride;
        const [here, there] = [weightOf(pole), weightOf(next)];
        const [a, b] = [subtract(from, center), subtract(hull[next]!, center)];
        const step = Math.hypot(b[0] * there - a[0] * here, b[1] * there - a[1] * here, b[2] * there - a[2] * here);
        most = Math.max(most, step + reach * Math.abs(there - here));
      }
    }
    return (degree * most) / least;
  };
  const row = degreeU + 1;
  return [
    along(degreeU, 1, (pole) => pole % row === degreeU) / (box[1] - box[0] || 1),
    along(degreeV, row, (pole) => pole >= row * degreeV) / (box[3] - box[2] || 1),
  ];
};

/** Where a parameter lies in a patch's range, a rounding past its ends included. */
const isWithin = (value: number, low: number, high: number): boolean => {
  const slack = 1e-7 * Math.max(1, high - low);
  return value >= low - slack && value <= high + slack;
};

const holdsPlace = ({ box: [u0, u1, v0, v1] }: BezierPatch, u: number, v: number): boolean =>
  isWithin(u, u0, u1) && isWithin(v, v0, v1);

/** A surface at its parameters, with its derivatives; `undefined` for a kind no table on screen holds. */
const surfaceEvaluator = (surface: Surface): ((u: number, v: number) => ShapeSample) | undefined => {
  switch (surface.kind) {
    case 'plane': {
      const { frame } = surface;
      return (u, v) => ({ point: add(frame.origin, combine(frame, [u, v, 0])), partials: [frame.x, frame.y] });
    }
    case 'cylinder': {
      return (u, v) => revolved(surface.frame, u, [surface.radius, v, 0, 1]);
    }
    case 'cone': {
      const [sin, cos] = [Math.sin(surface.semiAngle), Math.cos(surface.semiAngle)];
      return (u, v) => revolved(surface.frame, u, [surface.radius + v * sin, v * cos, sin, cos]);
    }
    case 'sphere':
    case 'torus': {
      const [major, minor] = surface.kind === 'sphere' ? [0, surface.radius] : [surface.major, surface.minor];
      return (u, v) => {
        const [sin, cos] = [Math.sin(v), Math.cos(v)];
        return revolved(surface.frame, u, [major + minor * cos, minor * sin, -minor * sin, minor * cos]);
      };
    }
    case 'bezierSet': {
      // One place is mostly near the last.
      let last = surface.patches[0]!;
      return (u, v) => {
        if (!holdsPlace(last, u, v)) {
          last = surface.patches.find((patch) => holdsPlace(patch, u, v)) ?? surface.patches[0]!;
        }
        return patchAt(surface, last, [u, v]);
      };
    }
    case 'revgen': {
      return undefined;
    }
  }
};

/** Abscissae and weights of the 8-point Gauss rule on [0, 1]. */
const gauss = [
  [0.960289856497536, 0.101228536290376],
  [0.796666477413627, 0.222381034453374],
  [0.525532409916329, 0.313706645877887],
  [0.18343464249565, 0.362683783378362],
].flatMap(([x, weight]) => [[(1 - x!) / 2, weight! / 2] as const, [(1 + x!) / 2, weight! / 2] as const]);

/**
 * Integrates over an interval cut into equal runs.
 *
 * @param ends - The interval's start and end.
 * @param runs - How many runs of 8 points.
 * @param visit - Called with each point and its weight.
 */
const integrate = (
  ends: readonly [number, number],
  runs: number,
  visit: (at: number, weight: number) => void,
): void => {
  const [from, to] = ends;
  const step = (to - from) / runs;
  for (let run = 0; run < runs; run++) {
    for (const [x, weight] of gauss) {
      visit(from + (run + x) * step, weight * step);
    }
  }
};

/**
 * How far the weights of a patch or a trim may differ. Past it a curve can do most of its way between two samples, so that
 * neither a length nor a nearest point shows what it missed; such a face counts as one that cannot be read. Kernels write
 * circles with weights that differ by 2 at most.
 */
const mostUneven = 16;

/** The largest weight of homogeneous poles over the least. */
const unevennessOf = (poles: ArrayLike<number>): number => {
  let [least, most] = [Infinity, 0];
  for (let at = 3; at < poles.length; at += 4) {
    least = Math.min(least, poles[at]!);
    most = Math.max(most, poles[at]!);
  }
  return most / least;
};

/** How far two ways to integrate a run of a length may differ, in millimetres: under the rounding of any table. */
const lengthAgreement = 1e-8;

/** A value and what it may be off by for how it was calculated, the table's own tolerances aside. */
export type Calculated<Value> = Readonly<{ value: Value; error: number }>;

/** The length of a curve over a run of its parameter, by a number of runs of 8 points. */
const lengthOver = (piece: ShapePiece, ends: readonly [number, number], runs: number): number => {
  let total = 0;
  integrate(ends, runs, (at, weight) => {
    total += weight * length(piece.at([at]).partials[0]!);
  });
  return total;
};

/** Whether a line keeps one of its two parameters, up to the rounding of its two ends. */
const isStill = (span: number, value: number): boolean => Math.abs(span) <= 4e-7 * Math.max(1, Math.abs(value));

/**
 * The exact shape of one part.
 *
 * @public
 */
export type BrepPartShape = Readonly<{
  faceCount: number;
  surface: (face: number) => Surface | undefined;
  /** The trim curves of a face, by their index in the part. */
  curvesOf: (face: number) => readonly number[];
  /** A trim curve as a curve in space; `undefined` for a face that cannot be read. */
  curve: (face: number, curve: number) => ShapePiece | undefined;
  /** A face as its surface, a piece a patch, and the curves around it. */
  facePieces: (face: number) => readonly ShapePiece[];
  /** The length of a trim curve in space, up to `t`. */
  curveLength: (face: number, curve: number, t?: number) => Calculated<number>;
  /** The circle a trim curve is, when the records of the face and the curve say so, and how far around it goes. */
  circleOf: (face: number, curve: number) => (ShapeCircle & Readonly<{ sweep: number }>) | undefined;
  /** Whether the records of the face and the curve say that a trim curve is straight. */
  isStraight: (face: number, curve: number) => boolean;
  /**
   * The centroid of a face's area, in steps shorter than a frame; `undefined` for a face of no area. Its error counts how
   * far a border `borderError` out of place moves it: far, for a sliver.
   */
  centroidSteps: (face: number, borderError: number) => Generator<void, Calculated<Vector> | undefined, void>;
  /** Whether a face has the point of its surface at `(u, v)`. */
  holds: (face: number, u: number, v: number) => boolean;
  /** Whether the border of a face comes as near to the point at `(u, v)` as a distance; so it is told where in doubt. */
  isNearBorder: (face: number, place: readonly [number, number], within: number) => boolean;
  /** Whether a face's surface is a fit, and whether some of its trims stand in for the kernel's. */
  isFitted: (face: number) => boolean;
  hasApproximatedTrims: (face: number) => boolean;
}>;

/**
 * Reads the shape of a part. Everything is read when it is asked for, and kept.
 *
 * @param table - A validated table, whose words must not change.
 * @param part - The part.
 * @returns The part's shape.
 * @public
 */
// oxlint-disable-next-line max-lines-per-function -- One part's records behind one set of caches.
export const readBrepPartShape = (table: FaceTable, part: number): BrepPartShape => {
  const words = partWordsOf(table, part);
  const faceCount = words.faces.length / recordWords.face;
  const cached = <Value>(read: (index: number) => Value): ((index: number) => Value) => {
    const known = new Map<number, Value>();
    return (index) => {
      if (!known.has(index)) {
        known.set(index, read(index));
      }
      return known.get(index)!;
    };
  };
  const flags = (face: number): number => words.faces[face * recordWords.face + 4]!;
  const boxOf = (face: number): readonly [number, number, number, number] => {
    const at = face * recordWords.face + 7;
    return [words.faceFloats[at]!, words.faceFloats[at + 1]!, words.faceFloats[at + 2]!, words.faceFloats[at + 3]!];
  };
  const surface = cached((face) => readSurface(words, face));
  const loopsOf = (face: number): ReadonlyArray<readonly number[]> => {
    const at = face * recordWords.face;
    return Array.from({ length: words.faces[at + 3]! }, (_, index) => {
      const loop = (words.faces[at + 2]! + index) * recordWords.loop;
      return Array.from({ length: words.loops[loop + 1]! }, (_curve, place) => words.loops[loop]! + place);
    });
  };
  const curvesOf = cached((face): readonly number[] => loopsOf(face).flat());
  const trim = cached((curve): Trim => readTrim(words, curve));

  const isEven = (face: number): boolean => {
    const read = surface(face);
    return (
      curvesOf(face).every((index) => trim(index).unevenness <= mostUneven) &&
      (read?.kind !== 'bezierSet' || read.patches.every(({ poles }) => unevennessOf(poles) <= mostUneven))
    );
  };
  const evaluator = cached((face) => {
    const read = surface(face);
    return read === undefined || !isEven(face) ? undefined : surfaceEvaluator(read);
  });

  /** The sides of a face's parameter box, which are the border of a face without trims. */
  const sidesOf = (face: number): readonly Trim[] => {
    const [u0, u1, v0, v1] = boxOf(face);
    return (
      [
        [u0, v0, u1, v0],
        [u1, v0, u1, v1],
        [u1, v1, u0, v1],
        [u0, v1, u0, v0],
      ] as const
    ).map((side) => straightTrim(side));
  };
  const isUntrimmed = (face: number): boolean =>
    (flags(face) & faceFlag.untrimmed) !== 0 || curvesOf(face).length === 0;
  const region = cached((face): TrimRegion => {
    const loops = loopsOf(face).filter((loop) => loop.length > 0);
    return trimRegion(isUntrimmed(face) ? [sidesOf(face)] : loops.map((loop) => loop.map((index) => trim(index))));
  });
  const isInside = (face: number, u: number, v: number): boolean => {
    const [u0, u1, v0, v1] = boxOf(face);
    return isWithin(u, u0, u1) && isWithin(v, v0, v1) && (isUntrimmed(face) || region(face).holds(u, v));
  };
  const isNearBorder: BrepPartShape['isNearBorder'] = (face, [u, v], within) => {
    const [along, across] = evaluator(face)!(u, v).partials as readonly [Vector, Vector];
    const area = length(cross(along, across));
    // A step of `(du, dv)` is no shorter than either part of it, less what they have in common.
    const reach = [(within * length(across)) / area, (within * length(along)) / area] as const;
    return !(area > 1e-9 * length(along) * length(across)) || region(face).isNear([u, v], reach);
  };

  /** No smaller than the length of a face's partial derivatives anywhere in a box; a Bézier set's is not known. */
  const fastestIn = (read: Surface, [v0, v1]: readonly [number, number]): readonly [number, number] | undefined => {
    switch (read.kind) {
      case 'plane': {
        return [1, 1];
      }
      case 'cylinder': {
        return [read.radius, 1];
      }
      case 'cone': {
        const sin = Math.sin(read.semiAngle);
        return [Math.max(Math.abs(read.radius + v0 * sin), Math.abs(read.radius + v1 * sin)), 1];
      }
      case 'sphere': {
        return [read.radius, read.radius];
      }
      case 'torus': {
        return [read.major + read.minor, read.minor];
      }
      default: {
        return undefined;
      }
    }
  };
  /** The ball around points no farther than `beyond` from all of a piece. */
  const ballAround = (points: readonly Vector[], beyond: number): Readonly<{ center: Vector; radius: number }> => {
    let center: Vector = [0, 0, 0];
    for (const point of points) {
      center = add(center, point, 1 / points.length);
    }
    let radius = 0;
    for (const point of points) {
      radius = Math.max(radius, distance(point, center));
    }
    return { center, radius: beyond + radius };
  };

  /** {@link patchFastest} over all patches of a Bézier set. */
  const netFastest = cached((face): readonly [number, number] => {
    const read = surface(face) as Extract<Surface, { kind: 'bezierSet' }>;
    const speeds = smoothPatches(face).map(({ patch }) => patchFastest(read, patch!));
    return [Math.max(...speeds.map(([u]) => u)), Math.max(...speeds.map(([, v]) => v))];
  });

  /** A curve of the `(u, v)` plane of a face, on its surface. */
  const onSurface = (face: number, evaluate: (u: number, v: number) => ShapeSample, border: Trim): ShapePiece => {
    const { type, at, fastest } = border;
    const isStraight = type === curveType.line && surface(face)?.kind === 'plane';
    const seedCount = isStraight ? 2 : type === curveType.bezier ? 8 : 16;
    const seeds = Array.from({ length: seedCount + 1 }, (_, index) => [index / seedCount]);
    const piece: ShapePiece = {
      low: [0],
      high: [1],
      at([t]) {
        const { u, v, du, dv } = at(t!);
        const { point, partials } = evaluate(u, v);
        const [along, across] = partials as readonly [Vector, Vector];
        return {
          point,
          partials: [[along[0] * du + across[0] * dv, along[1] * du + across[1] * dv, along[2] * du + across[2] * dv]],
        };
      },
      holds: () => true,
      seeds: () => seeds,
      ball() {
        const [v0, v1] = boxOf(face).slice(2) as [number, number];
        const read = surface(face)!;
        const speed = fastestIn(read, [v0, v1]);
        if (speed === undefined) {
          // `u` and `v` go one way from turn to turn, so the curve is in the hulls of the patches its box touches.
          const places = [0, ...border.turns(), 1].map((t) => at(t));
          const [lowU, highU] = [Math.min(...places.map(({ u }) => u)), Math.max(...places.map(({ u }) => u))];
          const [lowV, highV] = [Math.min(...places.map(({ v }) => v)), Math.max(...places.map(({ v }) => v))];
          const slack = 1e-6 * (1 + highU - lowU + highV - lowV);
          const patches = smoothPatches(face);
          const touched = patches.filter(
            ({ box: [fromU, toU, fromV, toV] }) =>
              highU >= fromU - slack && lowU <= toU + slack && highV >= fromV - slack && lowV <= toV + slack,
          );
          const hull = (touched.length > 0 ? touched : patches).flatMap(({ patch }) => hullOf(patch!));
          return ballAround(hull, 0);
        }
        // Between two places a curve is no farther from both than half its way from one to the other.
        const longest = (fastest[0] * speed[0] + fastest[1] * speed[1]) / seedCount;
        return ballAround(
          seeds.map((seed) => piece.at(seed).point),
          longest / 2,
        );
      },
      fastest() {
        const speed = fastestIn(surface(face)!, boxOf(face).slice(2) as [number, number]) ?? netFastest(face);
        return [fastest[0] * speed[0] + fastest[1] * speed[1]];
      },
    };
    return piece;
  };
  const curve = (face: number, index: number): ShapePiece | undefined => {
    const evaluate = evaluator(face);
    return evaluate === undefined ? undefined : onSurface(face, evaluate, trim(index));
  };

  /** The boxes of a face's parameters on each of which its surface is smooth, with the patch of a Bézier set there. */
  const smoothPatches = cached(
    (face): ReadonlyArray<Readonly<{ box: readonly [number, number, number, number]; patch?: BezierPatch }>> => {
      const box = boxOf(face);
      const read = surface(face);
      if (read?.kind !== 'bezierSet') {
        return [{ box }];
      }
      return read.patches.flatMap((patch) => {
        const [u0, u1] = [Math.max(patch.box[0], box[0]), Math.min(patch.box[1], box[1])];
        const [v0, v1] = [Math.max(patch.box[2], box[2]), Math.min(patch.box[3], box[3])];
        return u1 > u0 && v1 > v0 ? [{ box: [u0, u1, v0, v1] as const, patch }] : [];
      });
    },
  );
  /** Where the patches of a face meet, along `u` and along `v`. */
  const cutsOf = cached((face): Readonly<Record<'u' | 'v', readonly number[]>> => {
    const boxes = smoothPatches(face).map(({ box }) => box);
    const sorted = (values: readonly number[]): readonly number[] => [...new Set(values)].toSorted((a, b) => a - b);
    return {
      u: sorted(boxes.flatMap(([from, to]) => [from, to])),
      v: sorted(boxes.flatMap((box) => box.slice(2))),
    };
  });
  const facePieces = cached((face): readonly ShapePiece[] => {
    const evaluate = evaluator(face);
    const read = surface(face);
    if (evaluate === undefined || read === undefined) {
      return [];
    }
    const patches = smoothPatches(face);
    const boxes = patches.map(({ box }) => box);
    /** Seeds along a side: one an eighth of a turn, or a few where the surface is straight or a patch is one of many. */
    const countAlong = (from: number, to: number, isAngle: boolean): number =>
      isAngle
        ? Math.max(3, Math.ceil(((to - from) / tau) * 16) + 1)
        : read.kind === 'bezierSet' && boxes.length > 9
          ? 3
          : 7;
    const isAngleV = read.kind === 'sphere' || read.kind === 'torus';
    const surfaces = patches.map(({ box: [u0, u1, v0, v1], patch }): ShapePiece => {
      const [countU, countV] = [
        countAlong(u0, u1, read.kind !== 'plane' && read.kind !== 'bezierSet'),
        countAlong(v0, v1, isAngleV),
      ];
      return {
        low: [u0, v0],
        high: [u1, v1],
        at: ([u, v]) =>
          patch !== undefined && read.kind === 'bezierSet' ? patchAt(read, patch, [u!, v!]) : evaluate(u!, v!),
        holds: ([u, v]) => isInside(face, u!, v!),
        seeds() {
          const seeds: Array<readonly number[]> = [];
          for (let row = 0; row < countV; row++) {
            for (let column = 0; column < countU; column++) {
              seeds.push([u0 + ((column + 0.5) / countU) * (u1 - u0), v0 + ((row + 0.5) / countV) * (v1 - v0)]);
            }
          }
          return seeds;
        },
        ball() {
          if (patch !== undefined) {
            return ballAround(hullOf(patch), 0);
          }
          const [fastU, fastV] = fastestIn(read, [v0, v1]) ?? [Infinity, Infinity];
          // Each seed is in the middle of its part of the box.
          return ballAround(
            this.seeds().map((seed) => this.at(seed).point),
            (fastU * (u1 - u0)) / countU / 2 + (fastV * (v1 - v0)) / countV / 2,
          );
        },
        fastest: () =>
          patch !== undefined && read.kind === 'bezierSet'
            ? patchFastest(read, patch)
            : (fastestIn(read, [v0, v1]) ?? [Infinity, Infinity]),
      };
    });
    const around = curvesOf(face).length > 0 ? curvesOf(face).map((index) => trim(index)) : sidesOf(face);
    return [...surfaces, ...around.map((boundary) => onSurface(face, evaluate, boundary))];
  });

  /** The ends of the runs along a trim on each of which its surface is smooth: a patch it only dips into is one too. */
  const runsOf = cached((index: number) => {
    const { meets } = trim(index);
    return cached((face): readonly number[] => {
      const cuts = cutsOf(face);
      const ends = (['u', 'v'] as const).flatMap((axis) =>
        surface(face)?.kind === 'bezierSet' ? cuts[axis].flatMap((cut) => meets(axis, cut)) : [],
      );
      return [0, ...ends.toSorted((a, b) => a - b), 1];
    });
  });

  const curveLength: BrepPartShape['curveLength'] = (face, index, t = 1) => {
    const piece = curve(face, index);
    if (piece === undefined || t <= 0) {
      return { value: 0, error: 0 };
    }
    // Each smooth run is halved until its halves agree; what they still differ by is the error.
    let error = 0;
    const settled = ([from, to]: readonly [number, number], whole: number, halvings: number): number => {
      const middle = (from + to) / 2;
      const [low, high] = [lengthOver(piece, [from, middle], 1), lengthOver(piece, [middle, to], 1)];
      const apart = Math.abs(low + high - whole);
      if (halvings === 0 || apart <= lengthAgreement) {
        error += apart;
        return low + high;
      }
      return settled([from, middle], low, halvings - 1) + settled([middle, to], high, halvings - 1);
    };
    const ends = [...runsOf(index)(face).filter((end) => end < t), t];
    const steps = trim(index).type === curveType.line && surface(face)?.kind !== 'bezierSet' ? 1 : 4;
    let value = 0;
    for (const [run, to] of ends.entries()) {
      const from = ends[run - 1];
      if (from !== undefined) {
        for (let step = 0; step < steps; step++) {
          const part = [from + ((to - from) * step) / steps, from + ((to - from) * (step + 1)) / steps] as const;
          value += settled(part, lengthOver(piece, part, 1), 32);
        }
      }
    }
    return { value, error };
  };

  // oxlint-disable-next-line complexity -- One case a surface kind.
  const circleOf: BrepPartShape['circleOf'] = (face, index) => {
    const read = surface(face);
    const { type, at } = trim(index);
    if (read === undefined || read.kind === 'bezierSet' || read.kind === 'revgen') {
      return undefined;
    }
    const { frame } = read;
    if (read.kind === 'plane') {
      if (type !== curveType.arc) {
        return undefined;
      }
      const word = index * recordWords.curve;
      const [cu, cv, radius, , sweep] = words.curveFloats.subarray(word + 1, word + 6);
      return {
        center: add(frame.origin, combine(frame, [cu!, cv!, 0])),
        normal: frame.z,
        radius: radius!,
        sweep: Math.abs(sweep!),
      };
    }
    if (type !== curveType.line) {
      return undefined;
    }
    const { u, v, du, dv } = at(0);
    if (isStill(dv, v) && !isStill(du, u)) {
      const { point } = evaluator(face)!(u, v);
      const height = dot(subtract(point, frame.origin), frame.z);
      const center = add(frame.origin, frame.z, height);
      const radius = read.kind === 'cylinder' ? read.radius : distance(point, center);
      return { center, normal: frame.z, radius, sweep: Math.abs(du) };
    }
    if ((read.kind === 'sphere' || read.kind === 'torus') && isStill(du, u)) {
      const outward = combine(frame, [Math.cos(u), Math.sin(u), 0]);
      const [major, minor] = read.kind === 'sphere' ? [0, read.radius] : [read.major, read.minor];
      return {
        center: add(frame.origin, outward, major),
        normal: combine(frame, [-Math.sin(u), Math.cos(u), 0]),
        radius: minor,
        sweep: Math.abs(dv),
      };
    }
    return undefined;
  };

  const isStraight: BrepPartShape['isStraight'] = (face, index) => {
    const { type, at } = trim(index);
    const kind = surface(face)?.kind;
    const { u, du } = at(0);
    return (
      type === curveType.line && (kind === 'plane' || ((kind === 'cylinder' || kind === 'cone') && isStill(du, u)))
    );
  };

  const centroidSteps: BrepPartShape['centroidSteps'] = function* (face, borderError) {
    const evaluate = evaluator(face);
    const read = surface(face);
    if (evaluate === undefined || read === undefined) {
      return undefined;
    }
    /** The moments and the area, by a fine rule and by one half as fine. */
    const [fine, rough] = [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    const visitor =
      (moments: number[]) =>
      (u: number, v: number, weight: number): void => {
        const { point, partials } = evaluate(u, v);
        const area = weight * length(cross(partials[0]!, partials[1]!));
        moments[0]! += area * point[0];
        moments[1]! += area * point[1];
        moments[2]! += area * point[2];
        moments[3]! += area;
      };
    const rules = [
      [fine, 2],
      [rough, 1],
    ] as const;
    const [u0, , v0] = boxOf(face);
    /** How long the border is, and how far its places are from the first of them, at most. */
    const border: { length: number; first: Vector | undefined; spread: number } = {
      length: 0,
      first: undefined,
      spread: 0,
    };
    if (curvesOf(face).length === 0) {
      for (const {
        box: [from, to, below, above],
      } of smoothPatches(face)) {
        for (const [moments, runs] of rules) {
          yield;
          const visit = visitor(moments);
          integrate([below, above], 2 * runs, (v, weightV) => {
            integrate([from, to], 2 * runs, (u, weightU) => {
              visit(u, v, weightU * weightV);
            });
          });
        }
      }
    } else {
      // Green's theorem: the area right of `u0` and left of each trim, signed by which way the trim runs.
      const cuts = cutsOf(face).u;
      /** Adds a level run of an analytic surface from `u0`, of which the integral is known. */
      const visitRun = (moments: number[], [u, v]: readonly [number, number], weight: number): void => {
        const [from, to] = [evaluate(u0, v), evaluate(u, v)];
        const [along, across] = to.partials as readonly [Vector, Vector];
        const share = weight * length(cross(along, across));
        const span = u - u0;
        let sum: Vector;
        if (read.kind === 'bezierSet' || read.kind === 'revgen' || read.kind === 'plane') {
          sum = add(add([0, 0, 0], from.point, span / 2), to.point, span / 2);
        } else {
          // Around the axis: the middle of the circle, and what turns, whose derivative is the partial's.
          const { origin, z } = read.frame;
          const middle = add(origin, z, dot(subtract(to.point, origin), z));
          sum = subtract(add([0, 0, 0], middle, span), subtract(along, from.partials[0]!));
        }
        moments[0]! += share * sum[0];
        moments[1]! += share * sum[1];
        moments[2]! += share * sum[2];
        moments[3]! += share * span;
      };
      for (const index of curvesOf(face)) {
        const { type, at } = trim(index);
        const ends = runsOf(index)(face);
        const steps = type === curveType.line && read.kind !== 'bezierSet' ? 1 : Math.ceil(2 / (ends.length - 1));
        for (const [run, end] of ends.slice(1).entries()) {
          for (const [moments, runs] of rules) {
            yield;
            const visit = visitor(moments);
            integrate([ends[run]!, end], steps * runs, (t, weight) => {
              const { u, v, du, dv } = at(t);
              const clampedV = Math.max(v, v0);
              if (runs === 2) {
                const { point, partials } = evaluate(u, clampedV);
                border.first ??= point;
                border.length += weight * length(add(add([0, 0, 0], partials[0]!, du), partials[1]!, dv));
                border.spread = Math.max(border.spread, distance(point, border.first));
              }
              if (dv === 0) {
                return;
              }
              if (read.kind !== 'bezierSet') {
                visitRun(moments, [u, clampedV], weight * dv);
                return;
              }
              const places = [u0, ...cuts.filter((cut) => cut > u0 && cut < u), u];
              for (const [place, to] of places.slice(1).entries()) {
                integrate([places[place]!, to], 1, (along, inner) => {
                  visit(along, clampedV, inner * weight * dv);
                });
              }
            });
          }
        }
      }
    }
    const centroidOf = ([x, y, z, area]: readonly number[]): Vector => [x! / area!, y! / area!, z! / area!];
    const area = Math.abs(fine[3]!);
    if (!(area >= 1e-12)) {
      return undefined;
    }
    const value = centroidOf(fine);
    // Each bit of border out of place moves the centroid by its share of the area, times how far it is from it.
    return {
      value,
      error: distance(value, centroidOf(rough)) + (2 * borderError * border.length * border.spread) / area,
    };
  };

  return {
    faceCount,
    surface,
    curvesOf,
    curve,
    facePieces,
    curveLength,
    circleOf,
    isStraight,
    centroidSteps,
    holds: isInside,
    isNearBorder,
    isFitted: (face) => (flags(face) & faceFlag.fitted) !== 0,
    hasApproximatedTrims: (face) => (flags(face) & faceFlag.approximatedTrims) !== 0,
  };
};
