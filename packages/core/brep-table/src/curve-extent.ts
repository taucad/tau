/**
 * The extent of a trim curve in parameter space, for rule V15 (face-table-v1.md § 14; principal architect ruling PA-2
 * question 2): an approximated trim that runs tangent to the face's boundary has control points outside the face while
 * the curve stays inside, so V15 tests the curve, not its control polygon. Lines and arcs are exact already. A
 * polynomial Bézier (every weight 1) is bounded in closed form from the roots of its derivative; a rational one is
 * decided against the box by de Casteljau subdivision. The derived `loopBoxes` keep the control box (`curveBox`).
 */

import { curveType, recordWords } from '#constants.js';
import { bezierPoles, curveBox, curveHeader } from '#records.js';
import type { ParameterBox, PartWords } from '#records.js';

/** Subdivision levels of a rational Bézier before an undecided piece is refused (PA-2: at most 8). */
export const extentSubdivisionDepth = 8;

/** De Casteljau evaluation of one coordinate of a polynomial Bézier. */
const evaluate = (values: readonly number[], t: number): number => {
  const work = [...values];
  for (let level = work.length - 1; level > 0; level--) {
    for (let index = 0; index < level; index++) {
      work[index] = work[index]! * (1 - t) + work[index + 1]! * t;
    }
  }
  return work[0]!;
};

/** The parameters in (0, 1) where the derivative of one coordinate of a polynomial Bézier of degree ≤ 3 vanishes. */
const criticalParameters = (values: readonly number[]): number[] => {
  const degree = values.length - 1;
  if (degree < 2) {
    return [];
  }
  // The derivative is a Bézier of degree − 1 over the differences; as a polynomial a·t² + b·t + c.
  const differences = values.slice(1).map((value, index) => value - values[index]!);
  let a = 0;
  let b: number;
  let c: number;
  if (degree === 2) {
    b = differences[1]! - differences[0]!;
    c = differences[0]!;
  } else {
    const [d0, d1, d2] = differences as [number, number, number];
    a = d0 - 2 * d1 + d2;
    b = 2 * (d1 - d0);
    c = d0;
  }
  const roots: number[] = [];
  if (a === 0) {
    if (b !== 0) {
      roots.push(-c / b);
    }
  } else {
    const discriminant = b * b - 4 * a * c;
    if (discriminant >= 0) {
      const root = Math.sqrt(discriminant);
      // The numerically stable pair of quadratic roots.
      const q = -0.5 * (b + (b < 0 ? -root : root));
      if (q === 0) {
        roots.push(0);
      } else {
        roots.push(q / a, c / q);
      }
    }
  }
  return roots.filter((t) => t > 0 && t < 1);
};

/**
 * The exact extent of a polynomial Bézier of degree ≤ 3 in one coordinate.
 *
 * @param values - The control values.
 * @returns `[min, max]`.
 */
export function polynomialRange(values: readonly number[]): [number, number] {
  let low = Math.min(values[0]!, values.at(-1)!);
  let high = Math.max(values[0]!, values.at(-1)!);
  for (const t of criticalParameters(values)) {
    const value = evaluate(values, t);
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  return [low, high];
}

/** Halves homogeneous control points `(x·w, y·w, w)` at `t = ½`. */
const split = (poles: readonly number[]): [number[], number[]] => {
  const count = poles.length / 3;
  const left: number[] = [];
  const right: number[] = [];
  let work = [...poles];
  for (let level = 0; level < count; level++) {
    left.push(work[0]!, work[1]!, work[2]!);
    right.unshift(work.at(-3)!, work.at(-2)!, work.at(-1)!);
    const next: number[] = [];
    for (let index = 0; index + 3 < work.length; index += 3) {
      next.push(
        (work[index]! + work[index + 3]!) / 2,
        (work[index + 1]! + work[index + 4]!) / 2,
        (work[index + 2]! + work[index + 5]!) / 2,
      );
    }
    work = next;
  }
  return [left, right];
};

const inside = (box: ParameterBox, u: number, v: number): boolean =>
  u >= box[0] && u <= box[1] && v >= box[2] && v <= box[3];

/**
 * Whether a rational Bézier, given by homogeneous poles, lies inside a box (PA-2): a piece whose control box is inside
 * passes, a piece with an end point (which lies on the curve) outside refuses, and any other piece is halved, at most
 * {@link extentSubdivisionDepth} times; a piece still undecided at the limit refuses.
 *
 * @param poles - Homogeneous poles, three numbers each, every weight positive.
 * @param box - The box `[u0, u1, v0, v1]`; an infinite bound leaves that side open.
 * @param depth - Levels already spent.
 * @returns True when the curve is inside the box.
 */
export function rationalInside(poles: readonly number[], box: ParameterBox, depth = 0): boolean {
  let hull = true;
  for (let index = 0; index < poles.length; index += 3) {
    const weight = poles[index + 2]!;
    if (!inside(box, poles[index]! / weight, poles[index + 1]! / weight)) {
      hull = false;
      const end = index === 0 || index === poles.length - 3;
      if (end) {
        return false;
      }
    }
  }
  if (hull) {
    return true;
  }
  if (depth >= extentSubdivisionDepth) {
    return false;
  }
  const [left, right] = split(poles);
  return rationalInside(left, box, depth + 1) && rationalInside(right, box, depth + 1);
}

/**
 * The extent of a curve in parameter space: exact for lines, arcs and polynomial Béziers, the stored ends for type 3,
 * and the control box for a rational Bézier (whose containment {@link curveInside} decides by subdivision).
 *
 * @param words - The part's views.
 * @param curve - The curve index.
 * @returns `[u0, u1, v0, v1]`; empty (`+∞, −∞`) when the curve cannot be read.
 */
export function curveExtent(words: PartWords, curve: number): ParameterBox {
  const { type } = curveHeader(words.curves[curve * recordWords.curve] ?? 0);
  if (type !== curveType.bezier) {
    return curveBox(words, curve);
  }
  const poles = bezierPoles(words, curve);
  if (poles === undefined || poles.weights.some((weight) => weight !== 1)) {
    return curveBox(words, curve);
  }
  const [u0, u1] = polynomialRange(poles.points.map((point) => point[0]));
  const [v0, v1] = polynomialRange(poles.points.map((point) => point[1]));
  return [u0, u1, v0, v1];
}

/**
 * Whether a curve lies inside a box (rule V15): its exact extent for lines, arcs, type 3 ends and polynomial Béziers,
 * subdivision for a rational Bézier.
 *
 * @param words - The part's views.
 * @param curve - The curve index.
 * @param box - `[u0, u1, v0, v1]`, already widened by the join tolerance; an infinite bound leaves that side open.
 * @returns True when the curve is inside.
 */
export function curveInside(words: PartWords, curve: number, box: ParameterBox): boolean {
  const { type } = curveHeader(words.curves[curve * recordWords.curve] ?? 0);
  if (type === curveType.bezier) {
    const poles = bezierPoles(words, curve);
    if (poles?.weights.some((weight) => weight !== 1) === true) {
      return rationalInside(poles.homogeneous, box);
    }
  }
  const [u0, u1, v0, v1] = curveExtent(words, curve);
  return u0 >= box[0] && u1 <= box[1] && v0 >= box[2] && v1 <= box[3];
}
