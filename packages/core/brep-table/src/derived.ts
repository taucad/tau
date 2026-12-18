/**
 * Derived data of face-table-v1.md §§ 5.2 and 5.3: face boxes in part space and loop boxes in parameter space,
 * computed from written words and rounded outward to `f32` (T5, D32; G2 ruling 17, D15). Boxes are never program
 * outputs and never interpolated.
 */

import { faceKind, recordWords } from '#constants.js';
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

/**
 * The range of `cos` and `sin` over an angle interval.
 *
 * @param low - Interval start in radians.
 * @param high - Interval end in radians, at least `low`.
 * @returns `[cosMin, cosMax, sinMin, sinMax]`.
 */
const trigRange = (low: number, high: number): [number, number, number, number] => {
  if (!(high - low < 2 * Math.PI)) {
    return [-1, 1, -1, 1];
  }
  const cosines = [Math.cos(low), Math.cos(high)];
  const sines = [Math.sin(low), Math.sin(high)];
  const quarter = Math.PI / 2;
  for (let step = Math.ceil(low / quarter); step * quarter <= high; step++) {
    const phase = ((step % 4) + 4) % 4;
    cosines.push([1, 0, -1, 0][phase]!);
    sines.push([0, 1, 0, -1][phase]!);
  }
  return [Math.min(...cosines), Math.max(...cosines), Math.min(...sines), Math.max(...sines)];
};

// oxlint-disable-next-line max-params -- Two ranges, as four bounds.
const productRange = (a0: number, a1: number, b0: number, b1: number): [number, number] => {
  const products = [a0 * b0, a0 * b1, a1 * b0, a1 * b1];
  return [Math.min(...products), Math.max(...products)];
};

/**
 * The box of a surface of revolution about the frame's `z`: radius `ρ ∈ [rho0, rho1]` at angle `θ ∈ [theta0, theta1]`
 * and height `ζ ∈ [z0, z1]`. The local box's eight corners are mapped through the frame, so the result is
 * conservative for any frame.
 */
// oxlint-disable-next-line max-params -- A frame, a meridian box and the angular range.
const revolvedBox = (
  surface: Readonly<{ frame: Parameters<typeof fromFrame>[0] }>,
  theta: readonly [number, number],
  rho: readonly [number, number],
  height: readonly [number, number],
): SpaceBox => {
  const [cosMin, cosMax, sinMin, sinMax] = trigRange(theta[0], theta[1]);
  const [x0, x1] = productRange(rho[0], rho[1], cosMin, cosMax);
  const [y0, y1] = productRange(rho[0], rho[1], sinMin, sinMax);
  const box = emptySpaceBox();
  for (const x of [x0, x1]) {
    for (const y of [y0, y1]) {
      for (const z of [height[0], height[1]]) {
        addPoint(box, fromFrame(surface.frame, x, y, z));
      }
    }
  }
  return box;
};

const rangeOf = (values: readonly number[]): [number, number] => [Math.min(...values), Math.max(...values)];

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
      return revolvedBox(surface, [u0, u1], [surface.radius, surface.radius], [v0, v1]);
    }
    case 'cone': {
      const sine = Math.sin(surface.semiAngle);
      const cosine = Math.cos(surface.semiAngle);
      return revolvedBox(
        surface,
        [u0, u1],
        rangeOf([surface.radius + v0 * sine, surface.radius + v1 * sine]),
        rangeOf([v0 * cosine, v1 * cosine]),
      );
    }
    case 'sphere': {
      const [cosMin, cosMax, sinMin, sinMax] = trigRange(v0, v1);
      return revolvedBox(
        surface,
        [u0, u1],
        rangeOf([surface.radius * cosMin, surface.radius * cosMax]),
        rangeOf([surface.radius * sinMin, surface.radius * sinMax]),
      );
    }
    case 'torus': {
      const [cosMin, cosMax, sinMin, sinMax] = trigRange(v0, v1);
      return revolvedBox(
        surface,
        [u0, u1],
        rangeOf([surface.major + surface.minor * cosMin, surface.major + surface.minor * cosMax]),
        rangeOf([surface.minor * sinMin, surface.minor * sinMax]),
      );
    }
    case 'revgen': {
      // Every piece's control polygon (the curve lies in its hull), widened by |offset| for the offset curve.
      const rhos: number[] = [];
      const zetas: number[] = [];
      for (let index = 0; index < surface.poles.length; index += 3) {
        rhos.push(surface.poles[index]! / surface.poles[index + 2]!);
        zetas.push(surface.poles[index + 1]! / surface.poles[index + 2]!);
      }
      const widen = Math.abs(surface.offset);
      const [rho0, rho1] = rangeOf(rhos);
      const [zeta0, zeta1] = rangeOf(zetas);
      return revolvedBox(surface, [u0, u1], [rho0 - widen, rho1 + widen], [zeta0 - widen, zeta1 + widen]);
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
 * The parameter region a face covers: the union of its loop boxes, or its parameter box when it has no loop.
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
  for (let loop = first; loop < first + count; loop++) {
    const [a, b, c, d] = loopBox(words, loop);
    region[0] = Math.min(region[0], a);
    region[1] = Math.max(region[1], b);
    region[2] = Math.min(region[2], c);
    region[3] = Math.max(region[3], d);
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
