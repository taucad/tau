/* oxlint-disable no-bitwise -- Record headers pack types, degrees and flags into 32-bit words. */
/**
 * Record layouts of face-table-v1.md §§ 5 and 6 over typed views of a part's sections: surface record lengths and
 * their `u32` words, frames, trim curve ends and parameter boxes.
 */

import { curveType, faceKind, recordWords } from '#constants.js';

/**
 * Typed views of one part's sections. `u32` and `f32` views of a section share its bytes.
 *
 * @public
 */
export type PartWords = Readonly<{
  faces: Uint32Array;
  faceFloats: Float32Array;
  faceBoxes: Float32Array;
  loopBoxes: Float32Array;
  surfaces: Uint32Array;
  surfaceFloats: Float32Array;
  loops: Uint32Array;
  curves: Uint32Array;
  curveFloats: Float32Array;
  trimPoles: Float32Array;
}>;

/** A parameter-space box `[u0, u1, v0, v1]`. */
export type ParameterBox = [number, number, number, number];

/** A point in parameter space. */
export type ParameterPoint = readonly [number, number];

/**
 * The length in words of a surface record, or undefined when `kind` has no layout. Lengths that depend on counts read
 * them from `surfaces` at `offset`; a count outside the section reads as 0.
 *
 * @param kind - The face kind.
 * @param surfaces - The part's `surfaces` words.
 * @param offset - The record's first word.
 * @returns The length in words, frame included.
 */
export function surfaceRecordLength(kind: number, surfaces: Uint32Array, offset: number): number | undefined {
  switch (kind) {
    case faceKind.plane: {
      return 12;
    }
    case faceKind.cylinder:
    case faceKind.sphere: {
      return 13;
    }
    case faceKind.cone:
    case faceKind.torus: {
      return 14;
    }
    case faceKind.bezierSet: {
      const degreeU = surfaces[offset + 12] ?? 0;
      const degreeV = surfaces[offset + 13] ?? 0;
      const patches = surfaces[offset + 15] ?? 0;
      return 16 + patches * (4 + 4 * (degreeU + 1) * (degreeV + 1));
    }
    case faceKind.revgen: {
      const pieces = surfaces[offset + 12] ?? 0;
      const degree = surfaces[offset + 13] ?? 0;
      return 16 + 3 * pieces * (degree + 1);
    }
    case faceKind.offsetOf: {
      return 16;
    }
    default: {
      return undefined;
    }
  }
}

/**
 * Record-relative indices of the `u32` words of a surface record, as face-table-v1.md § 6 types them (counts, degrees,
 * flags, `base` and reserved words).
 *
 * @param kind - The face kind.
 * @returns Indices in ascending order.
 */
export function surfaceU32Words(kind: number): readonly number[] {
  switch (kind) {
    case faceKind.bezierSet: {
      return [12, 13, 14, 15];
    }
    case faceKind.revgen: {
      return [12, 13, 15];
    }
    case faceKind.offsetOf: {
      return [12, 14, 15];
    }
    default: {
      return [];
    }
  }
}

/**
 * A right-handed frame read from a record: origin and three axes.
 *
 * @public
 */
export type Frame = Readonly<{
  origin: readonly [number, number, number];
  x: readonly [number, number, number];
  y: readonly [number, number, number];
  z: readonly [number, number, number];
}>;

/**
 * The 12-word frame at the start of a surface record.
 *
 * @param floats - The `surfaces` section as `f32`.
 * @param offset - The record's first word.
 * @returns The frame.
 */
export function readFrame(floats: Float32Array, offset: number): Frame {
  const vector = (at: number): [number, number, number] => [
    floats[offset + at] ?? 0,
    floats[offset + at + 1] ?? 0,
    floats[offset + at + 2] ?? 0,
  ];
  return { origin: vector(0), x: vector(3), y: vector(6), z: vector(9) };
}

/**
 * The curve type, degree and type flags of a curve header word.
 *
 * @param header - Word 0 of a curve record.
 * @returns Its fields.
 */
export function curveHeader(header: number): { type: number; degree: number; flags: number; reserved: number } {
  return { type: header & 0xff, degree: (header >>> 8) & 0xf, flags: header >>> 16, reserved: (header >>> 12) & 0xf };
}

/**
 * The poles of a type 2 curve, dehomogenised: `[u, v]` and the weight for each pole.
 *
 * @param words - The part's views.
 * @param curve - The curve index.
 * @returns The poles, or undefined when they lie outside `trimPoles`.
 */
export function bezierPoles(
  words: PartWords,
  curve: number,
): { points: ParameterPoint[]; weights: number[]; homogeneous: number[] } | undefined {
  const base = curve * recordWords.curve;
  const { degree } = curveHeader(words.curves[base] ?? 0);
  const first = words.curves[base + 1] ?? 0;
  if ((first + degree + 1) * recordWords.trimPole > words.trimPoles.length) {
    return undefined;
  }
  const points: ParameterPoint[] = [];
  const weights: number[] = [];
  const homogeneous: number[] = [];
  for (let index = 0; index <= degree; index++) {
    const at = (first + index) * recordWords.trimPole;
    const uw = words.trimPoles[at]!;
    const vw = words.trimPoles[at + 1]!;
    const weight = words.trimPoles[at + 2]!;
    points.push([uw / weight, vw / weight]);
    weights.push(weight);
    homogeneous.push(uw, vw, weight);
  }
  return { points, weights, homogeneous };
}

/**
 * The start and end of a curve in parameter space (a type 3 curve: its stored ends).
 *
 * @param words - The part's views.
 * @param curve - The curve index.
 * @returns The two ends, or undefined for an unknown type or poles out of range.
 */
export function curveEnds(words: PartWords, curve: number): [ParameterPoint, ParameterPoint] | undefined {
  const base = curve * recordWords.curve;
  const { type } = curveHeader(words.curves[base] ?? 0);
  const float = (at: number): number => words.curveFloats[base + at] ?? Number.NaN;
  switch (type) {
    case curveType.line: {
      return [
        [float(1), float(2)],
        [float(3), float(4)],
      ];
    }
    case curveType.arc: {
      const [centreU, centreV, radius, start, sweep] = [float(1), float(2), float(3), float(4), float(5)];
      return [
        [centreU + radius * Math.cos(start), centreV + radius * Math.sin(start)],
        [centreU + radius * Math.cos(start + sweep), centreV + radius * Math.sin(start + sweep)],
      ];
    }
    case curveType.bezier: {
      const poles = bezierPoles(words, curve);
      return poles ? [poles.points[0]!, poles.points.at(-1)!] : undefined;
    }
    case curveType.intersection: {
      return [
        [float(2), float(3)],
        [float(4), float(5)],
      ];
    }
    default: {
      return undefined;
    }
  }
}

const emptyBox = (): ParameterBox => [Infinity, -Infinity, Infinity, -Infinity];

const extend = (box: ParameterBox, u: number, v: number): void => {
  box[0] = Math.min(box[0], u);
  box[1] = Math.max(box[1], u);
  box[2] = Math.min(box[2], v);
  box[3] = Math.max(box[3], v);
};

/**
 * A conservative parameter box of a curve: exact for lines and arcs, the control polygon's box for a Bézier (rational
 * weights are positive, so the curve lies in its convex hull), the stored ends for type 3.
 *
 * @param words - The part's views.
 * @param curve - The curve index.
 * @returns `[u0, u1, v0, v1]`; empty (`+∞, −∞`) when the curve cannot be read.
 */
export function curveBox(words: PartWords, curve: number): ParameterBox {
  const base = curve * recordWords.curve;
  const { type } = curveHeader(words.curves[base] ?? 0);
  const box = emptyBox();
  if (type === curveType.arc) {
    const float = (at: number): number => words.curveFloats[base + at] ?? Number.NaN;
    const [centreU, centreV, radius, start, sweep] = [float(1), float(2), float(3), float(4), float(5)];
    const low = Math.min(start, start + sweep);
    const high = Math.max(start, start + sweep);
    extend(box, centreU + radius * Math.cos(low), centreV + radius * Math.sin(low));
    extend(box, centreU + radius * Math.cos(high), centreV + radius * Math.sin(high));
    const quarter = Math.PI / 2;
    // Five quarter points cover a full turn, so any wider sweep adds nothing; the count also ends the walk where
    // `step++` no longer advances (|step| ≥ 2^53).
    for (let step = Math.ceil(low / quarter), points = 0; points < 5 && step * quarter <= high; step++, points++) {
      extend(box, centreU + radius * Math.cos(step * quarter), centreV + radius * Math.sin(step * quarter));
    }
    return box;
  }
  if (type === curveType.bezier) {
    for (const [u, v] of bezierPoles(words, curve)?.points ?? []) {
      extend(box, u, v);
    }
    return box;
  }
  for (const [u, v] of curveEnds(words, curve) ?? []) {
    extend(box, u, v);
  }
  return box;
}

/**
 * The union of the boxes of a loop's curves.
 *
 * @param words - The part's views.
 * @param loop - The loop index.
 * @returns `[u0, u1, v0, v1]`; empty when the loop has no readable curve.
 */
export function loopBox(words: PartWords, loop: number): ParameterBox {
  const first = words.loops[loop * recordWords.loop] ?? 0;
  const count = words.loops[loop * recordWords.loop + 1] ?? 0;
  const box = emptyBox();
  const curveCount = words.curves.length / recordWords.curve;
  for (let curve = first; curve < first + count && curve < curveCount; curve++) {
    const [u0, u1, v0, v1] = curveBox(words, curve);
    box[0] = Math.min(box[0], u0);
    box[1] = Math.max(box[1], u1);
    box[2] = Math.min(box[2], v0);
    box[3] = Math.max(box[3], v1);
  }
  return box;
}

/**
 * The parameter box of a face record, words 7 to 10.
 *
 * @param words - The part's views.
 * @param face - The face ordinal.
 * @returns `[u0, u1, v0, v1]`.
 */
export function faceParameterBox(words: PartWords, face: number): ParameterBox {
  const base = face * recordWords.face;
  return [
    words.faceFloats[base + 7] ?? Number.NaN,
    words.faceFloats[base + 8] ?? Number.NaN,
    words.faceFloats[base + 9] ?? Number.NaN,
    words.faceFloats[base + 10] ?? Number.NaN,
  ];
}

/**
 * The join tolerance of V5 and V15 for a face: `max(1e-6, 1e-4 × span)` in each parameter direction.
 *
 * @param box - The face's parameter box.
 * @returns `[tolU, tolV]`.
 */
export function joinTolerance(box: ParameterBox): [number, number] {
  return [Math.max(1e-6, 1e-4 * (box[1] - box[0])), Math.max(1e-6, 1e-4 * (box[3] - box[2]))];
}

/**
 * Builds typed views over a part's section words. The arrays must be 4-byte aligned.
 *
 * @param sections - The part's section words.
 * @returns The views.
 */
export function partWords(sections: {
  faces: Uint32Array;
  faceBoxes: Float32Array;
  loopBoxes: Float32Array;
  surfaces: Uint32Array;
  loops: Uint32Array;
  curves: Uint32Array;
  trimPoles: Float32Array;
}): PartWords {
  const floats = (array: Uint32Array): Float32Array => new Float32Array(array.buffer, array.byteOffset, array.length);
  return {
    faces: sections.faces,
    faceFloats: floats(sections.faces),
    faceBoxes: sections.faceBoxes,
    loopBoxes: sections.loopBoxes,
    surfaces: sections.surfaces,
    surfaceFloats: floats(sections.surfaces),
    loops: sections.loops,
    curves: sections.curves,
    curveFloats: floats(sections.curves),
    trimPoles: sections.trimPoles,
  };
}
