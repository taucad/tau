/**
 * Derived data of face-table-v1.md §§ 5.2 and 5.3: face boxes in part space and loop boxes in parameter space,
 * computed from written words and rounded outward to `f32` (T5, D32; G2 ruling 17, D15). Boxes are never program
 * outputs and never interpolated.
 */

import { faceKind, recordWords } from '#constants.js';
import { curveExtent } from '#curve-extent.js';
import { faceParameterBox, loopBox } from '#records.js';
import type { ParameterBox, PartWords } from '#records.js';
import { fromFrame, readSurface } from '#surface.js';
import type { Surface } from '#surface.js';
import { partWordsOf } from '#table.js';
import type { FaceTable } from '#table.js';
import { roundDown, roundUp } from '#words.js';

/** A box in part space, `[min x, y, z, max x, y, z]`. */
export type SpaceBox = [number, number, number, number, number, number];

const emptySpaceBox = (): SpaceBox => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];

const addPoint = (box: SpaceBox, point: readonly [number, number, number]): void => {
  for (let axis = 0; axis < 3; axis++) {
    box[axis] = Math.min(box[axis]!, point[axis]!);
    box[axis + 3] = Math.max(box[axis + 3]!, point[axis]!);
  }
};

// oxlint-disable-next-line max-params -- Two ranges, as four bounds.
const productRange = (a0: number, a1: number, b0: number, b1: number): [number, number] => {
  const products = [a0 * b0, a0 * b1, a1 * b0, a1 * b1];
  return [Math.min(...products), Math.max(...products)];
};

/** Beyond this many radians a double no longer places the extrema within the interval, so the whole turn is taken. */
const largestAngle = 2 ** 30;

/**
 * The range of `f(θ) = p cos θ + q sin θ` over `θ ∈ [low, high]`. The ends are evaluated as written, so an end on a
 * zero of `f` gives exactly `0`; the interior extrema `±hypot(p, q)` sit at `θ = atan2(q, p) + kπ`, `+` for even `k`.
 *
 * @param p - The `cos θ` coefficient.
 * @param q - The `sin θ` coefficient.
 * @param low - Interval start in radians.
 * @param high - Interval end in radians, at least `low`.
 * @returns `[min, max]`.
 */
// oxlint-disable-next-line max-params -- Two coefficients and an interval.
const axisRange = (p: number, q: number, low: number, high: number): [number, number] => {
  if (p === 0 && q === 0) {
    return [0, 0];
  }
  const amplitude = Math.hypot(p, q);
  if (!(high - low < 2 * Math.PI) || !(Math.abs(low) + Math.abs(high) < largestAngle)) {
    return [-amplitude, amplitude];
  }
  const values = [p * Math.cos(low) + q * Math.sin(low), p * Math.cos(high) + q * Math.sin(high)];
  const phase = Math.atan2(q, p);
  for (let step = Math.ceil((low - phase) / Math.PI); phase + step * Math.PI <= high; step++) {
    values.push(step % 2 === 0 ? amplitude : -amplitude);
  }
  return [Math.min(...values), Math.max(...values)];
};

/**
 * A point of a surface of revolution about the frame's `z`, `origin + ρ (x cos θ + y sin θ) + ζ z`, along one part
 * axis is `origin + ρ g(θ) + ζ Z` with `g(θ) = X cos θ + Y sin θ` of that axis' components. The meridian is given as
 * points `(ρ, ζ)` such that, for every `θ`, the axis value over the meridian is extreme at one of them (the two ends of
 * a straight meridian, every control point of a hull), and `θ` spans `theta`. Exact per axis for a straight meridian;
 * widened by `widen` in the meridian plane.
 */
// oxlint-disable-next-line max-params -- A frame, the angular range, the meridian points and a widening.
const revolvedBox = (
  surface: Readonly<{ frame: Parameters<typeof fromFrame>[0] }>,
  theta: readonly [number, number],
  meridian: ReadonlyArray<readonly [number, number]>,
  widen = 0,
): SpaceBox => {
  const { origin, x, y, z } = surface.frame;
  const box = emptySpaceBox();
  for (let axis = 0; axis < 3; axis++) {
    const [g0, g1] = axisRange(x[axis]!, y[axis]!, theta[0], theta[1]);
    let low = Infinity;
    let high = -Infinity;
    for (const [rho, zeta] of meridian) {
      const [r0, r1] = productRange(rho, rho, g0, g1);
      low = Math.min(low, r0 + zeta * z[axis]!);
      high = Math.max(high, r1 + zeta * z[axis]!);
    }
    const slack = widen * Math.hypot(Math.max(Math.abs(g0), Math.abs(g1)), z[axis]!);
    box[axis] = origin[axis]! + low - slack;
    box[axis + 3] = origin[axis]! + high + slack;
  }
  return box;
};

/**
 * The box of a circular meridian `(a + b cos v, b sin v)` revolved over `θ ∈ theta`, `v ∈ [v0, v1]` (sphere: `a = 0`,
 * torus: `a = major`). Along one axis the point is `origin + h (a + b cos v) + Z b sin v` with `h = g(θ)`; it is linear
 * in `h`, so extreme at an end of `h`'s range, and there it is `h a + b (h cos v + Z sin v)`. Exact.
 */
// oxlint-disable-next-line max-params -- A frame, the angular range and the meridian circle.
const circularRevolvedBox = (
  surface: Readonly<{ frame: Parameters<typeof fromFrame>[0] }>,
  theta: readonly [number, number],
  circle: Readonly<{ a: number; b: number; v0: number; v1: number }>,
): SpaceBox => {
  const { origin, x, y, z } = surface.frame;
  const box = emptySpaceBox();
  for (let axis = 0; axis < 3; axis++) {
    const [g0, g1] = axisRange(x[axis]!, y[axis]!, theta[0], theta[1]);
    let low = Infinity;
    let high = -Infinity;
    for (const horizontal of [g0, g1]) {
      const [s0, s1] = axisRange(horizontal, z[axis]!, circle.v0, circle.v1);
      const [w0, w1] = productRange(circle.b, circle.b, s0, s1);
      low = Math.min(low, horizontal * circle.a + w0);
      high = Math.max(high, horizontal * circle.a + w1);
    }
    box[axis] = origin[axis]! + low;
    box[axis + 3] = origin[axis]! + high;
  }
  return box;
};

/**
 * A conservative part-space box of a surface over a parameter region.
 *
 * @param surface - The surface.
 * @param region - `[u0, u1, v0, v1]` in the face's parameters.
 * @returns The box, in 64-bit floats.
 */
// oxlint-disable-next-line complexity -- One case a surface kind.
export function surfaceBox(surface: Surface, region: ParameterBox): SpaceBox {
  const [u0, u1, v0, v1] = region;
  switch (surface.kind) {
    case 'plane': {
      const box = emptySpaceBox();
      for (const u of [u0, u1]) {
        for (const v of [v0, v1]) {
          addPoint(box, fromFrame(surface.frame, u, v, 0));
        }
      }
      return box;
    }
    case 'cylinder': {
      return revolvedBox(
        surface,
        [u0, u1],
        [
          [surface.radius, v0],
          [surface.radius, v1],
        ],
      );
    }
    case 'cone': {
      const sine = Math.sin(surface.semiAngle);
      const cosine = Math.cos(surface.semiAngle);
      return revolvedBox(
        surface,
        [u0, u1],
        [
          [surface.radius + v0 * sine, v0 * cosine],
          [surface.radius + v1 * sine, v1 * cosine],
        ],
      );
    }
    case 'sphere': {
      return circularRevolvedBox(surface, [u0, u1], {
        a: 0,
        b: surface.radius,
        v0,
        v1,
      });
    }
    case 'torus': {
      return circularRevolvedBox(surface, [u0, u1], {
        a: surface.major,
        b: surface.minor,
        v0,
        v1,
      });
    }
    case 'revgen': {
      // Every piece's control polygon (the meridian lies in its hull), widened by |offset| for the offset curve.
      const meridian: Array<[number, number]> = [];
      for (let index = 0; index < surface.poles.length; index += 3) {
        const weight = surface.poles[index + 2]!;
        meridian.push([surface.poles[index]! / weight, surface.poles[index + 1]! / weight]);
      }
      return revolvedBox(surface, [u0, u1], meridian, Math.abs(surface.offset));
    }
    case 'bezierSet': {
      const box = emptySpaceBox();
      for (const patch of surface.patches) {
        for (let index = 0; index < patch.poles.length; index += 4) {
          const weight = patch.poles[index + 3]!;
          addPoint(box, [
            patch.poles[index]! / weight,
            patch.poles[index + 1]! / weight,
            patch.poles[index + 2]! / weight,
          ]);
        }
      }
      return box;
    }
  }
}

/**
 * The parameter region a face covers: the union of its loop curves' extents (exact for lines, arcs and polynomial
 * Béziers, the control box of a rational Bézier), or its parameter box when it has no loop.
 *
 * @param words - The part's views.
 * @param face - The face ordinal.
 * @returns `[u0, u1, v0, v1]`.
 */
export function faceRegion(words: PartWords, face: number): ParameterBox {
  const base = face * recordWords.face;
  const first = words.faces[base + 2] ?? 0;
  const count = words.faces[base + 3] ?? 0;
  if (count === 0) {
    return faceParameterBox(words, face);
  }
  const region: ParameterBox = [Infinity, -Infinity, Infinity, -Infinity];
  const curveCount = words.curves.length / recordWords.curve;
  for (let loop = first; loop < first + count; loop++) {
    const firstCurve = words.loops[loop * recordWords.loop] ?? 0;
    const curves = words.loops[loop * recordWords.loop + 1] ?? 0;
    for (let curve = firstCurve; curve < firstCurve + curves && curve < curveCount; curve++) {
      const [a, b, c, d] = curveExtent(words, curve);
      region[0] = Math.min(region[0], a);
      region[1] = Math.max(region[1], b);
      region[2] = Math.min(region[2], c);
      region[3] = Math.max(region[3], d);
    }
  }
  return region;
}

/**
 * The part-space box of a face from its written words, in 64-bit floats (before rounding). Undefined when the face has
 * no readable record.
 *
 * @param words - The part's views.
 * @param face - The face ordinal.
 * @returns The box.
 */
export function computeFaceBox(words: PartWords, face: number): SpaceBox | undefined {
  const surface = readSurface(words, face);
  return surface ? surfaceBox(surface, faceRegion(words, face)) : undefined;
}

/**
 * Rounds a box outward to `f32` and writes it.
 *
 * @param target - The section's floats.
 * @param at - The first float of the record.
 * @param box - Minimums then maximums.
 */
export function writeOutward(target: Float32Array, at: number, box: readonly number[]): void {
  const half = box.length / 2;
  for (let index = 0; index < box.length; index++) {
    if (box.length === 4) {
      // A loop box is [u0, u1, v0, v1]: even entries are minimums.
      target[at + index] = index % 2 === 0 ? roundDown(box[index]!) : roundUp(box[index]!);
    } else {
      target[at + index] = index < half ? roundDown(box[index]!) : roundUp(box[index]!);
    }
  }
}

/**
 * Recomputes the loop boxes and the face box of one face in place.
 *
 * @param words - The part's views; `faceBoxes` and `loopBoxes` are written.
 * @param face - The face ordinal.
 */
export function recomputeFaceBoxes(words: PartWords, face: number): void {
  const base = face * recordWords.face;
  const first = words.faces[base + 2]!;
  const count = words.faces[base + 3]!;
  for (let loop = first; loop < first + count; loop++) {
    writeOutward(words.loopBoxes, loop * recordWords.loopBox, loopBox(words, loop));
  }
  const box = computeFaceBox(words, face);
  if (box) {
    writeOutward(words.faceBoxes, face * recordWords.faceBox, box);
  }
}

/**
 * Recomputes the face and loop boxes of the given faces in place, and those of every `offsetOf` face naming one of
 * them as its base (face-table-v1.md § 6).
 *
 * @param words - The part's views; `faceBoxes` and `loopBoxes` are written.
 * @param faces - Face ordinals whose words changed.
 */
export function recomputePartBoxes(words: PartWords, faces: Iterable<number>): void {
  const faceCount = words.faces.length / recordWords.face;
  const touched = new Set<number>();
  for (const face of faces) {
    if (face >= 0 && face < faceCount) {
      touched.add(face);
    }
  }
  for (let face = 0; face < faceCount; face++) {
    if (words.faces[face * recordWords.face] === faceKind.offsetOf) {
      const offset = words.faces[face * recordWords.face + 1]!;
      if (touched.has(words.surfaces[offset + 12] ?? -1)) {
        touched.add(face);
      }
    }
  }
  for (const face of touched) {
    recomputeFaceBoxes(words, face);
  }
}

/**
 * The loop boxes of a part recomputed from its curves, rounded outward (face-table-v1.md § 5.3). A loop with no
 * readable curve gets a zero box; the validator refuses such a loop by its curves (rule V5), not by its box.
 *
 * @param words - The part's views.
 * @returns 4 floats a loop.
 */
export function loopBoxesOf(words: PartWords): Float32Array {
  const count = words.loops.length / recordWords.loop;
  const boxes = new Float32Array(count * recordWords.loopBox);
  for (let loop = 0; loop < count; loop++) {
    const box = loopBox(words, loop);
    writeOutward(boxes, loop * recordWords.loopBox, box.every((value) => Number.isFinite(value)) ? box : [0, 0, 0, 0]);
  }
  return boxes;
}

/**
 * The face boxes of a part recomputed from its records, rounded outward (face-table-v1.md § 5.2). A face whose record
 * cannot be read gets a zero box; the validator refuses such a face by its record (rule V9), not by its box.
 *
 * @param words - The part's views.
 * @returns 6 floats a face.
 */
export function faceBoxesOf(words: PartWords): Float32Array {
  const count = words.faces.length / recordWords.face;
  const boxes = new Float32Array(count * recordWords.faceBox);
  for (let face = 0; face < count; face++) {
    writeOutward(boxes, face * recordWords.faceBox, computeFaceBox(words, face) ?? [0, 0, 0, 0, 0, 0]);
  }
  return boxes;
}

/**
 * Recomputes derived data after a host wrote words of the given faces (T5): their face and loop boxes, rounded
 * outward, and the boxes of every `offsetOf` face naming one of them as its base. In place, through the table's
 * views. Boxes are never program outputs (D32).
 *
 * @param table - The table.
 * @param faces - `[part, face]` pairs whose words changed.
 * @public
 */
export function recomputeDerived(table: FaceTable, faces: ReadonlyArray<readonly [part: number, face: number]>): void {
  const byPart = new Map<number, number[]>();
  for (const [part, face] of faces) {
    byPart.set(part, [...(byPart.get(part) ?? []), face]);
  }
  for (const [part, list] of byPart) {
    if (part >= 0 && part < table.header.parts.length) {
      recomputePartBoxes(partWordsOf(table, part), list);
    }
  }
}
