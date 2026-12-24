/* oxlint-disable no-bitwise -- Face flags and curve headers are bit fields. */
/**
 * The exact shape of a face table's part, for measuring (BRep WGSL blueprint, work package W42 slice 4): its surfaces and
 * trim curves evaluated with their derivatives in 64-bit floats, straight from the records (face-table-v1.md §§ 5, 6). No
 * triangle is made. Lengths are in table millimetres, in the part's frame.
 */

import { curveType, faceFlag, faceTableLimits, partWordsOf, readSurface } from '@taucad/brep-table-core';
import type { BezierPatch, FaceTable, Frame, Surface } from '@taucad/brep-table-core';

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
}>;

/**
 * A circle a record states.
 *
 * @public
 */
export type ShapeCircle = Readonly<{ center: Vector; normal: Vector; radius: number }>;

/** Words of a face, a loop and a curve record (face-table-v1.md §§ 5.1, 5.4, 5.5), and floats of a trim pole. */
const recordWords = { face: 16, loop: 4, curve: 8, pole: 3 } as const;

const tau = Math.PI * 2;

/** Pieces a curved trim is cut into, for the inside test and for a search's seeds. */
const trimPieces = { arc: 256, bezier: 64 } as const;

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
/** Scratch of {@link patchAt} and of the trim curves: no evaluation runs inside another. */
const [basisU, basisV, basisT] = [basisRoom(), basisRoom(), basisRoom()];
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

/** Where a parameter lies in a patch's range, a rounding past its ends included. */
const isWithin = (value: number, low: number, high: number): boolean => {
  const slack = 1e-7 * Math.max(1, high - low);
  return value >= low - slack && value <= high + slack;
};

const patchHolding = (patches: readonly BezierPatch[], u: number, v: number): BezierPatch =>
  patches.find(({ box: [u0, u1, v0, v1] }) => isWithin(u, u0, u1) && isWithin(v, v0, v1)) ?? patches[0]!;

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
      return (u, v) => patchAt(surface, patchHolding(surface.patches, u, v), [u, v]);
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

/** How far two ways to integrate a run of a length may differ, in millimetres: under the rounding of any table. */
const lengthAgreement = 1e-8;

/** A trim curve of a face: a line, an arc or a rational Bézier in the face's `(u, v)`, over `t` in [0, 1]. */
type Trim = Readonly<{
  type: number;
  at: (t: number) => Readonly<{ u: number; v: number; du: number; dv: number }>;
}>;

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
  /** A trim curve as a curve in space; `undefined` for a face whose surface cannot be read. */
  curve: (face: number, curve: number) => ShapePiece | undefined;
  /** A face as its surface, a piece a patch, and the curves around it. */
  facePieces: (face: number) => readonly ShapePiece[];
  /** The length of a trim curve in space, up to `t`. */
  curveLength: (face: number, curve: number, t?: number) => number;
  /** The circle a trim curve is, when the records of the face and the curve say so, and how far around it goes. */
  circleOf: (face: number, curve: number) => (ShapeCircle & Readonly<{ sweep: number }>) | undefined;
  /** The centroid of a face's area, in steps shorter than a frame; `undefined` for a face of no area. */
  centroidSteps: (face: number) => Generator<void, Vector | undefined, void>;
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
  const evaluator = cached((face) => {
    const read = surface(face);
    return read === undefined ? undefined : surfaceEvaluator(read);
  });
  const curvesOf = cached((face): readonly number[] => {
    const at = face * recordWords.face;
    const [firstLoop, loopCount] = [words.faces[at + 2]!, words.faces[at + 3]!];
    const curves: number[] = [];
    for (let loop = firstLoop; loop < firstLoop + loopCount; loop++) {
      const first = words.loops[loop * recordWords.loop]!;
      const count = words.loops[loop * recordWords.loop + 1]!;
      for (let curve = first; curve < first + count; curve++) {
        curves.push(curve);
      }
    }
    return curves;
  });

  const trim = cached((curve): Trim => {
    const at = curve * recordWords.curve;
    const type = words.curves[at]! & 0xff;
    const float = (word: number): number => words.curveFloats[at + word]!;
    if (type === curveType.arc) {
      const [cu, cv, radius, start, sweep] = [float(1), float(2), float(3), float(4), float(5)];
      return {
        type,
        at(t) {
          const angle = start + sweep * t;
          const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
          return { u: cu + radius * cos, v: cv + radius * sin, du: -radius * sin * sweep, dv: radius * cos * sweep };
        },
      };
    }
    if (type === curveType.bezier) {
      const degree = (words.curves[at]! >>> 8) & 0xf;
      const first = words.curves[at + 1]! * recordWords.pole;
      const poles = words.trimPoles.subarray(first, first + (degree + 1) * recordWords.pole);
      return {
        type,
        at(t) {
          bernsteinInto(basisT, degree, t);
          const sum = (weights: Float64Array, axis: number): number => {
            let total = 0;
            for (let index = 0; index <= degree; index++) {
              total += weights[index]! * poles[index * recordWords.pole + axis]!;
            }
            return total;
          };
          const { values, slopes } = basisT;
          const w = sum(values, 2);
          const [u, v] = [sum(values, 0) / w, sum(values, 1) / w];
          const dw = sum(slopes, 2);
          return { u, v, du: (sum(slopes, 0) - u * dw) / w, dv: (sum(slopes, 1) - v * dw) / w };
        },
      };
    }
    // An intersection trim never reaches a table on screen; its chord stands in, as in the reference intersector.
    const first = type === curveType.intersection ? 2 : 1;
    const [ua, va, ub, vb] = [float(first), float(first + 1), float(first + 2), float(first + 3)];
    return { type, at: (t) => ({ u: ua + (ub - ua) * t, v: va + (vb - va) * t, du: ub - ua, dv: vb - va }) };
  });

  /** A face's trims cut into segments `u0 v0 u1 v1`, for the even-odd test. */
  const segments = cached((face): Float64Array => {
    const out: number[] = [];
    for (const curve of curvesOf(face)) {
      const { type, at } = trim(curve);
      const pieces = type === curveType.arc ? trimPieces.arc : type === curveType.bezier ? trimPieces.bezier : 1;
      let from = at(0);
      for (let piece = 1; piece <= pieces; piece++) {
        const to = at(piece / pieces);
        out.push(from.u, from.v, to.u, to.v);
        from = to;
      }
    }
    return Float64Array.from(out);
  });
  const isInside = (face: number, u: number, v: number): boolean => {
    const [u0, u1, v0, v1] = boxOf(face);
    if (!isWithin(u, u0, u1) || !isWithin(v, v0, v1)) {
      return false;
    }
    if ((flags(face) & faceFlag.untrimmed) !== 0) {
      return true;
    }
    const cuts = segments(face);
    let inside = false;
    for (let at = 0; at < cuts.length; at += 4) {
      const [av, bv] = [cuts[at + 1]!, cuts[at + 3]!];
      if (av > v !== bv > v && cuts[at]! + ((v - av) * (cuts[at + 2]! - cuts[at]!)) / (bv - av) > u) {
        inside = !inside;
      }
    }
    return inside;
  };

  /** A curve of the `(u, v)` plane of a face, on its surface. */
  const onSurface = (face: number, evaluate: (u: number, v: number) => ShapeSample, { type, at }: Trim): ShapePiece => {
    const isStraight = type === curveType.line && surface(face)?.kind === 'plane';
    const seedCount = isStraight ? 2 : type === curveType.bezier ? 8 : 16;
    return {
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
      seeds: () => Array.from({ length: seedCount + 1 }, (_, index) => [index / seedCount]),
    };
  };
  const curve = (face: number, index: number): ShapePiece | undefined => {
    const evaluate = evaluator(face);
    return evaluate === undefined ? undefined : onSurface(face, evaluate, trim(index));
  };

  /** The boxes of a face's parameters on each of which its surface is smooth. */
  const smoothBoxes = (face: number): ReadonlyArray<readonly [number, number, number, number]> => {
    const box = boxOf(face);
    const read = surface(face);
    if (read?.kind !== 'bezierSet') {
      return [box];
    }
    return read.patches.flatMap(({ box: patch }) => {
      const [u0, u1] = [Math.max(patch[0], box[0]), Math.min(patch[1], box[1])];
      const [v0, v1] = [Math.max(patch[2], box[2]), Math.min(patch[3], box[3])];
      return u1 > u0 && v1 > v0 ? [[u0, u1, v0, v1] as const] : [];
    });
  };
  const facePieces = cached((face): readonly ShapePiece[] => {
    const evaluate = evaluator(face);
    const read = surface(face);
    if (evaluate === undefined || read === undefined) {
      return [];
    }
    const boxes = smoothBoxes(face);
    /** Seeds along a side: one an eighth of a turn, or a few where the surface is straight or a patch is one of many. */
    const countAlong = (from: number, to: number, isAngle: boolean): number =>
      isAngle
        ? Math.max(3, Math.ceil(((to - from) / tau) * 16) + 1)
        : read.kind === 'bezierSet' && boxes.length > 9
          ? 3
          : 7;
    const isAngleV = read.kind === 'sphere' || read.kind === 'torus';
    const surfaces = boxes.map(([u0, u1, v0, v1]): ShapePiece => {
      const [countU, countV] = [
        countAlong(u0, u1, read.kind !== 'plane' && read.kind !== 'bezierSet'),
        countAlong(v0, v1, isAngleV),
      ];
      return {
        low: [u0, v0],
        high: [u1, v1],
        at: ([u, v]) => evaluate(u!, v!),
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
      };
    });
    const [u0, u1, v0, v1] = boxOf(face);
    const side = ([ua, va, ub, vb]: readonly [number, number, number, number]): Trim => ({
      type: curveType.line,
      at: (t) => ({ u: ua + (ub - ua) * t, v: va + (vb - va) * t, du: ub - ua, dv: vb - va }),
    });
    const around =
      curvesOf(face).length > 0
        ? curvesOf(face).map((index) => trim(index))
        : [side([u0, v0, u1, v0]), side([u1, v0, u1, v1]), side([u1, v1, u0, v1]), side([u0, v1, u0, v0])];
    return [...surfaces, ...around.map((boundary) => onSurface(face, evaluate, boundary))];
  });

  /** Where a trim crosses from one patch to another, and the ends of eight runs: between two of them it is smooth. */
  const patchEnds = new Map<number, readonly number[]>();
  const patchEndsOf = (face: number, index: number): readonly number[] => {
    const known = patchEnds.get(index);
    if (known !== undefined) {
      return known;
    }
    const { at } = trim(index);
    const crossings = (places: readonly number[], isPast: (t: number) => boolean): readonly number[] =>
      places.slice(1).flatMap((to, step) => {
        let [low, high] = [places[step]!, to];
        const isLowPast = isPast(low);
        if (isLowPast === isPast(high)) {
          return [];
        }
        for (let halving = 0; halving < 48; halving++) {
          const middle = (low + high) / 2;
          if (isPast(middle) === isLowPast) {
            low = middle;
          } else {
            high = middle;
          }
        }
        return [high];
      });
    const steps = Array.from({ length: 33 }, (_, step) => step / 32);
    // Between two turns of `u` a cut is crossed once at most, so a trim that only dips into a patch is seen too.
    const turns = [...crossings(steps, (t) => at(t).du > 0), ...crossings(steps, (t) => at(t).dv > 0)];
    const places = [...steps, ...turns].toSorted((a, b) => a - b);
    const boxes = smoothBoxes(face);
    const ends = [
      ...Array.from({ length: 9 }, (_, run) => run / 8),
      ...[...new Set(boxes.flatMap(([from, to]) => [from, to]))].flatMap((cut) =>
        crossings(places, (t) => at(t).u > cut),
      ),
      ...[...new Set(boxes.flatMap((box) => [box[2], box[3]]))].flatMap((cut) =>
        crossings(places, (t) => at(t).v > cut),
      ),
    ];
    const sorted = ends.toSorted((a, b) => a - b);
    patchEnds.set(index, sorted);
    return sorted;
  };

  const curveLength = (face: number, index: number, t = 1): number => {
    const piece = curve(face, index);
    if (piece === undefined || t <= 0) {
      return 0;
    }
    const over = (ends: readonly [number, number], runs: number): number => {
      let total = 0;
      integrate(ends, runs, (at, weight) => {
        total += weight * length(piece.at([at]).partials[0]!);
      });
      return total;
    };
    if (surface(face)?.kind !== 'bezierSet') {
      return over([0, t], trim(index).type === curveType.line ? 2 : 8);
    }
    // The speed can jump from patch to patch, so each is a run of its own, halved until its halves agree.
    const settled = ([from, to]: readonly [number, number], whole: number, halvings: number): number => {
      const middle = (from + to) / 2;
      const [low, high] = [over([from, middle], 1), over([middle, to], 1)];
      return halvings === 0 || Math.abs(low + high - whole) <= lengthAgreement
        ? low + high
        : settled([from, middle], low, halvings - 1) + settled([middle, to], high, halvings - 1);
    };
    const ends = [...patchEndsOf(face, index).filter((end) => end < t), t];
    let total = 0;
    for (const [run, to] of ends.entries()) {
      if (run > 0) {
        const from = ends[run - 1]!;
        total += settled([from, to], over([from, to], 1), 32);
      }
    }
    return total;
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
    // A parameter line, up to the rounding of its two ends.
    const isStill = (span: number, value: number): boolean => Math.abs(span) <= 4e-7 * Math.max(1, Math.abs(value));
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

  const centroidSteps = function* (face: number): Generator<void, Vector | undefined, void> {
    const evaluate = evaluator(face);
    const read = surface(face);
    if (evaluate === undefined || read === undefined) {
      return undefined;
    }
    const moments = [0, 0, 0, 0];
    const visit = (u: number, v: number, weight: number): void => {
      const { point, partials } = evaluate(u, v);
      const area = weight * length(cross(partials[0]!, partials[1]!));
      moments[0]! += area * point[0];
      moments[1]! += area * point[1];
      moments[2]! += area * point[2];
      moments[3]! += area;
    };
    const boxes = smoothBoxes(face);
    const [u0, , v0] = boxOf(face);
    if (curvesOf(face).length === 0) {
      for (const [from, to, below, above] of boxes) {
        yield;
        integrate([below, above], 4, (v, weightV) => {
          integrate([from, to], 4, (u, weightU) => {
            visit(u, v, weightU * weightV);
          });
        });
      }
    } else {
      // Green's theorem: the area right of `u0` and left of each trim, signed by which way the trim runs.
      const cutsU = [...new Set(boxes.flatMap(([from, to]) => [from, to]))].toSorted((a, b) => a - b);
      for (const index of curvesOf(face)) {
        yield;
        const { type, at } = trim(index);
        const runs = type === curveType.line && read.kind !== 'bezierSet' ? 1 : 4;
        integrate([0, 1], runs, (t, weight) => {
          const { u, v, dv } = at(t);
          if (dv === 0) {
            return;
          }
          const ends = [u0, ...cutsU.filter((cut) => cut > u0 && cut < u), u];
          const clampedV = Math.max(v, v0);
          for (const [place, end] of ends.slice(1).entries()) {
            integrate(
              [ends[place]!, end],
              read.kind === 'plane' || read.kind === 'bezierSet' ? 1 : 2,
              (along, inner) => {
                visit(along, clampedV, inner * weight * dv);
              },
            );
          }
        });
      }
    }
    const area = moments[3]!;
    return Math.abs(area) < 1e-12 ? undefined : [moments[0]! / area, moments[1]! / area, moments[2]! / area];
  };

  return {
    faceCount,
    surface,
    curvesOf,
    curve,
    facePieces,
    curveLength,
    circleOf,
    centroidSteps,
    isFitted: (face) => (flags(face) & faceFlag.fitted) !== 0,
    hasApproximatedTrims: (face) => (flags(face) & faceFlag.approximatedTrims) !== 0,
  };
};
