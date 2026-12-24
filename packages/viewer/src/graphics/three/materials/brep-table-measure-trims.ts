/* oxlint-disable no-bitwise -- Curve headers are bit fields. */
/**
 * The trim curves of a face table in the parameters of their face, for measuring (BRep WGSL blueprint, work package W42
 * slice 4): lines, arcs and rational Béziers (face-table-v1.md § 5.5). Where one meets a line of constant `u` or `v`, and
 * where it turns, comes from the signs of its Bernstein coefficients, which leave no crossing out, however short the dip.
 * So whether a face has a point is settled on the curves themselves and not on chords of them.
 */

import { curveType } from '@taucad/brep-table-core';

/** Words of a curve record and floats of a trim pole. */
const recordWords = { curve: 8, pole: 3 } as const;

const tau = Math.PI * 2;

/** A run of `t` shorter than this is one place. */
const shortestRun = 2 ** -46;

type Axis = 'u' | 'v';

/**
 * A trim curve in its face's `(u, v)`, over `t` in [0, 1].
 *
 * @public
 */
export type Trim = Readonly<{
  type: number;
  at: (t: number) => Readonly<{ u: number; v: number; du: number; dv: number }>;
  /** Every `t` between the ends where the curve crosses a line of constant `u` or `v`; one it only touches can be left out. */
  meets: (axis: Axis, value: number) => readonly number[];
  /** Every `t` between the ends where `u` or `v` turns: from one to the next both only rise or only fall. */
  turns: () => readonly number[];
  /** No smaller than `|du|` and `|dv|` anywhere on the curve. */
  fastest: readonly [number, number];
  /** Its largest weight over its least. */
  unevenness: number;
}>;

/** A straight trim from one place to another. */
export const straightTrim = ([ua, va, ub, vb]: readonly [number, number, number, number]): Trim => ({
  type: curveType.line,
  at: (t) => ({ u: ua + (ub - ua) * t, v: va + (vb - va) * t, du: ub - ua, dv: vb - va }),
  meets(axis, value) {
    const [from, to] = axis === 'u' ? [ua, ub] : [va, vb];
    const t = (value - from) / (to - from);
    return t > 0 && t < 1 ? [t] : [];
  },
  turns: () => [],
  fastest: [Math.abs(ub - ua), Math.abs(vb - va)],
  unevenness: 1,
});

/** The middle of each number and the next. */
const middlesOf = (values: readonly number[]): readonly number[] =>
  values.slice(1).map((value, index) => (value + values[index]!) / 2);

/**
 * Where a polynomial crosses zero strictly between 0 and 1: only where its Bernstein coefficients have both signs. What is
 * no larger than `noise`, the rounding of the coefficients, has none.
 */
const rootsOf = (coefficients: readonly number[], noise: number): readonly number[] => {
  const roots: number[] = [];
  const isMixed = (values: readonly number[]): boolean =>
    values.some((value) => value > noise) && values.some((value) => value < -noise);
  const pending: Array<Readonly<{ values: readonly number[]; from: number; span: number }>> = [
    { values: coefficients, from: 0, span: 1 },
  ];
  for (let run = pending.pop(); run !== undefined; run = pending.pop()) {
    const { values, from, span } = run;
    if (!isMixed(values)) {
      continue;
    }
    if (span <= shortestRun) {
      roots.push(from + span / 2);
      continue;
    }
    // De Casteljau at one half: the first of each level is the low half, the last the high one.
    const [low, high]: [number[], number[]] = [[], []];
    let level = values;
    while (level.length > 0) {
      low.push(level[0]!);
      high.push(level.at(-1)!);
      level = middlesOf(level);
    }
    if (Math.abs(low.at(-1)!) <= noise) {
      roots.push(from + span / 2);
    }
    pending.push(
      { values: low, from, span: span / 2 },
      { values: high.toReversed(), from: from + span / 2, span: span / 2 },
    );
  }
  return roots.filter((root) => root > 0 && root < 1);
};

const binomials = (degree: number): readonly number[] => {
  const row = [1];
  for (let index = 1; index <= degree; index++) {
    row.push((row[index - 1]! * (degree - index + 1)) / index);
  }
  return row;
};

/** The numerator of the derivative of `top / bottom`, both of one degree in Bernstein form. */
const slopeOf = (top: readonly number[], bottom: readonly number[]): readonly number[] => {
  const degree = top.length - 1;
  const [ofSlope, ofValue, ofProduct] = [binomials(degree - 1), binomials(degree), binomials(2 * degree - 1)];
  const product = ofProduct.map(() => 0);
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j <= degree; j++) {
      const term = (top[i + 1]! - top[i]!) * bottom[j]! - top[j]! * (bottom[i + 1]! - bottom[i]!);
      product[i + j]! += ofSlope[i]! * ofValue[j]! * term;
    }
  }
  return product.map((value, index) => value / ofProduct[index]!);
};

const arcTrim = ([cu, cv, radius, start, sweep]: readonly [number, number, number, number, number]): Trim => {
  /** The places on the arc at some angles, whole turns added. */
  const placesOf = (angles: readonly number[]): readonly number[] => {
    const [low, high] = [Math.min(start, start + sweep), Math.max(start, start + sweep)];
    return angles.flatMap((angle) => {
      const places: number[] = [];
      for (let at = angle + Math.ceil((low - angle) / tau) * tau; at <= high; at += tau) {
        const t = (at - start) / sweep;
        if (t > 0 && t < 1) {
          places.push(t);
        }
      }
      return places;
    });
  };
  return {
    type: curveType.arc,
    at(t) {
      const angle = start + sweep * t;
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      return { u: cu + radius * cos, v: cv + radius * sin, du: -radius * sin * sweep, dv: radius * cos * sweep };
    },
    meets(axis, value) {
      const part = (value - (axis === 'u' ? cu : cv)) / radius;
      if (!(Math.abs(part) < 1)) {
        return [];
      }
      return placesOf(
        axis === 'u' ? [Math.acos(part), -Math.acos(part)] : [Math.asin(part), Math.PI - Math.asin(part)],
      );
    },
    turns: () => placesOf([0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]),
    fastest: [Math.abs(radius * sweep), Math.abs(radius * sweep)],
    unevenness: 1,
  };
};

/** A rational Bézier from its homogeneous coordinates. */
const bezierTrim = (tops: readonly [readonly number[], readonly number[]], weights: readonly number[]): Trim => {
  const degree = weights.length - 1;
  const binomial = binomials(degree);
  const lower = binomials(degree - 1);
  const [least, most] = [Math.min(...weights), Math.max(...weights)];
  /** The rounding of what is summed of the coordinates, in 64-bit floats. */
  const noise = 1e-14 * (most + Math.max(...tops.flat().map((value) => Math.abs(value))));
  const fastest = tops.map((top) => {
    const places = top.map((value, index) => value / weights[index]!);
    // Floater's bound on the derivative of a rational Bézier curve.
    return (degree * most * (Math.max(...places) - Math.min(...places))) / least;
  }) as [number, number];
  return {
    type: curveType.bezier,
    at(t) {
      const rest = 1 - t;
      let [u, v, w, du, dv, dw] = [0, 0, 0, 0, 0, 0];
      for (let index = 0; index <= degree; index++) {
        const value = binomial[index]! * t ** index * rest ** (degree - index);
        u += value * tops[0][index]!;
        v += value * tops[1][index]!;
        w += value * weights[index]!;
        if (index < degree) {
          const slope = degree * lower[index]! * t ** index * rest ** (degree - 1 - index);
          du += slope * (tops[0][index + 1]! - tops[0][index]!);
          dv += slope * (tops[1][index + 1]! - tops[1][index]!);
          dw += slope * (weights[index + 1]! - weights[index]!);
        }
      }
      return { u: u / w, v: v / w, du: (du - (u / w) * dw) / w, dv: (dv - (v / w) * dw) / w };
    },
    meets: (axis, value) =>
      rootsOf(
        tops[axis === 'u' ? 0 : 1].map((top, index) => top - value * weights[index]!),
        noise * (1 + Math.abs(value)),
      ),
    turns: () => tops.flatMap((top) => rootsOf(slopeOf(top, weights), degree * most * noise)),
    fastest,
    unevenness: most / least,
  };
};

/**
 * Reads a trim curve.
 *
 * @param words - The curve records of the part and its trim poles.
 * @param curve - The curve.
 * @returns The trim.
 * @public
 */
export const readTrim = (
  {
    curves,
    curveFloats,
    trimPoles,
  }: Readonly<{ curves: Uint32Array; curveFloats: Float32Array; trimPoles: Float32Array }>,
  curve: number,
): Trim => {
  const at = curve * recordWords.curve;
  const type = curves[at]! & 0xff;
  const float = (word: number): number => curveFloats[at + word]!;
  if (type === curveType.arc) {
    return arcTrim([float(1), float(2), float(3), float(4), float(5)]);
  }
  if (type === curveType.bezier) {
    const degree = (curves[at]! >>> 8) & 0xf;
    const first = curves[at + 1]! * recordWords.pole;
    const along = (axis: number): readonly number[] =>
      Array.from({ length: degree + 1 }, (_, index) => trimPoles[first + index * recordWords.pole + axis]!);
    return bezierTrim([along(0), along(1)], along(2));
  }
  // An intersection trim never reaches a table on screen; its chord stands in, as in the reference intersector.
  const first = type === curveType.intersection ? 2 : 1;
  return straightTrim([float(first), float(first + 1), float(first + 2), float(first + 3)]);
};

type Place = Readonly<{ t: number; u: number; v: number }>;

/** A piece of a trim along which `u` and `v` each only rise or only fall, so it lies in the box of its ends. */
type Piece = Readonly<{ from: Place; to: Place; trim: Trim | undefined }>;

/** The half of a piece that `isLow` picks, by a look at its middle. */
const halfOf = ({ from, to, trim }: Piece, isLow: (middle: Place) => boolean): Piece => {
  const t = (from.t + to.t) / 2;
  const { u, v } = trim!.at(t);
  const middle = { t, u, v };
  return isLow(middle) ? { from, to: middle, trim } : { from: middle, to, trim };
};

/** Whether the crossing of a level `v` by a piece that goes across it lies past `u`. */
const crossesPast = (piece: Piece, u: number, v: number): boolean => {
  let { from, to, trim } = piece;
  while (u >= Math.min(from.u, to.u)) {
    if (u >= Math.max(from.u, to.u)) {
      return false;
    }
    if (trim === undefined || Math.abs(to.t - from.t) <= shortestRun) {
      return from.u + ((v - from.v) * (to.u - from.u)) / (to.v - from.v) > u;
    }
    const isAbove: boolean = from.v > v;
    ({ from, to, trim } = halfOf({ from, to, trim }, (middle) => middle.v > v !== isAbove));
  }
  return true;
};

/** Whether any of a piece lies in the box around a place. */
const comesNear = (
  piece: Piece,
  [u, v]: readonly [number, number],
  [reachU, reachV]: readonly [number, number],
): boolean => {
  const pending = [piece];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { from, to, trim } = next;
    if (
      u < Math.min(from.u, to.u) - reachU ||
      u > Math.max(from.u, to.u) + reachU ||
      v < Math.min(from.v, to.v) - reachV ||
      v > Math.max(from.v, to.v) + reachV
    ) {
      continue;
    }
    if (Math.abs(to.u - from.u) <= reachU && Math.abs(to.v - from.v) <= reachV) {
      return true;
    }
    // A chord is halved as the straight line it is.
    const t = (from.t + to.t) / 2;
    const middle = { t, ...(trim?.at(t) ?? { u: (from.u + to.u) / 2, v: (from.v + to.v) / 2 }) };
    pending.push({ from, to: middle, trim }, { from: middle, to, trim });
  }
  return false;
};

/**
 * What the trims of a face enclose.
 *
 * @public
 */
export type TrimRegion = Readonly<{
  /** Whether a place is inside: a level line from it crosses the trims an odd number of times. */
  holds: (u: number, v: number) => boolean;
  /** Whether a trim comes as near to a place as a box around it reaches. */
  isNear: (place: readonly [number, number], reach: readonly [number, number]) => boolean;
}>;

/**
 * Prepares the inside test of a face.
 *
 * @param loops - The trims of each loop, in its order.
 * @returns The region.
 * @public
 */
export const trimRegion = (loops: ReadonlyArray<readonly Trim[]>): TrimRegion => {
  const pieces: Piece[] = [];
  for (const loop of loops) {
    let last: Place | undefined;
    const ends = (trim: Trim): readonly [Place, Place] => [
      { t: 0, ...trim.at(0) },
      { t: 1, ...trim.at(1) },
    ];
    const [first] = loop;
    for (const trim of [...loop, undefined]) {
      const [start, end] = trim === undefined ? [ends(first!)[0], undefined] : ends(trim);
      // Two trims join to within a rounding: the step between them is on the border too, or a level through it leaks.
      if (last !== undefined && (last.u !== start.u || last.v !== start.v)) {
        pieces.push({ from: { ...last, t: 0 }, to: { ...start, t: 1 }, trim: undefined });
      }
      if (trim === undefined || end === undefined) {
        break;
      }
      const curved = trim.type === curveType.line ? undefined : trim;
      let from = start;
      for (const t of trim.turns().toSorted((a, b) => a - b)) {
        const { u, v } = trim.at(t);
        const to = { t, u, v };
        pieces.push({ from, to, trim: curved });
        from = to;
      }
      pieces.push({ from, to: end, trim: curved });
      last = end;
    }
  }
  return {
    holds(u, v) {
      let isInside = false;
      for (const piece of pieces) {
        if (piece.from.v > v !== piece.to.v > v && crossesPast(piece, u, v)) {
          isInside = !isInside;
        }
      }
      return isInside;
    },
    isNear: (place, reach) => pieces.some((piece) => comesNear(piece, place, reach)),
  };
};
