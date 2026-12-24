/* oxlint-disable no-bitwise -- Face flags and curve headers are bit fields. */
/**
 * Frame normalisation of face-table-v1.md § 6 (G2 ruling 17, D1): a writer makes every left-handed kernel frame
 * right-handed before writing, on the `f32` words and the 64-bit shadows alike.
 */

import { curveType, faceFlag, faceKind, recordWords } from '#constants.js';
import type { FaceTablePartInput, PartShadows } from '#input.js';
import { curveHeader } from '#records.js';
import { bitsOfFloat, floatOfBits } from '#words.js';

/** A float section and its shadow, edited together. */
type FloatPair = Readonly<{
  read: (word: number) => number;
  write: (word: number, value: number) => void;
}>;

const wordPair = (words: Uint32Array, shadow: Float64Array | undefined): FloatPair => ({
  read: (word) => shadow?.[word] ?? floatOfBits(words[word]!),
  write: (word, value) => {
    words[word] = bitsOfFloat(value);
    if (shadow) {
      shadow[word] = value;
    }
  },
});

const negate = (pair: FloatPair, word: number): void => {
  pair.write(word, -pair.read(word));
};

/**
 * Whether the frame of a surface record is left-handed: `dot(cross(x, y), z) < 0`, read from the shadow when there is
 * one.
 *
 * @param surfaces - The record's words through its shadow.
 * @param offset - The record's first word.
 * @returns True when left-handed.
 */
const isLeftHanded = (surfaces: FloatPair, offset: number): boolean => {
  const value = (word: number): number => surfaces.read(offset + word);
  const [x0, x1, x2, y0, y1, y2, z0, z1, z2] = [3, 4, 5, 6, 7, 8, 9, 10, 11].map((word) => value(word)) as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return (x1 * y2 - x2 * y1) * z0 + (x2 * y0 - x0 * y2) * z1 + (x0 * y1 - x1 * y0) * z2 < 0;
};

/**
 * Makes every face frame right-handed (face-table-v1.md § 6): negates `z`; for kinds 1 to 4 also toggles `reversed`,
 * maps the parameter box `v0, v1 → −v1, −v0`, negates `v` of every line and Bézier trim point, negates `cv`, `a0` and
 * `sweep` of every arc, and negates a cone's semi-angle. Planes keep `(u, v)` and `reversed`: a face's outside is
 * `dU × dV`, turned round when reversed, and on a plane that is `x × y` whatever the hand of the frame. Kinds 7 to 9
 * are written right-handed by their producers and are left as they are. Every sign flip is exact, so the `f32` words
 * and the shadows stay equal to within the `f32` rounding they already had. Runs before the table is written and before
 * the lift reads the shadows.
 *
 * @param part - A part as the kernel produced it.
 * @returns A new part; the input is not changed.
 * @public
 */
// oxlint-disable-next-line max-lines-per-function -- One mapping, applied to five kinds of record.
export function normalizeFrames(part: FaceTablePartInput): FaceTablePartInput {
  const faces = Uint32Array.from(part.sections.faces);
  const surfaces = Uint32Array.from(part.sections.surfaces);
  const curves = Uint32Array.from(part.sections.curves);
  const trimPoles = Float32Array.from(part.sections.trimPoles);
  const shadows: PartShadows | undefined = part.shadows
    ? {
        faces: Float64Array.from(part.shadows.faces),
        surfaces: Float64Array.from(part.shadows.surfaces),
        curves: Float64Array.from(part.shadows.curves),
        trimPoles: Float64Array.from(part.shadows.trimPoles),
      }
    : undefined;
  const facePair = wordPair(faces, shadows?.faces);
  const surfacePair = wordPair(surfaces, shadows?.surfaces);
  const curvePair = wordPair(curves, shadows?.curves);
  const poleWords = new Uint32Array(trimPoles.buffer);
  const polePair = wordPair(poleWords, shadows?.trimPoles);
  const faceCount = Math.floor(faces.length / recordWords.face);
  for (let face = 0; face < faceCount; face++) {
    const base = face * recordWords.face;
    const kind = faces[base]!;
    const offset = faces[base + 1]!;
    if (kind > faceKind.torus || offset + 12 > surfaces.length || !isLeftHanded(surfacePair, offset)) {
      continue;
    }
    for (const word of [9, 10, 11]) {
      negate(surfacePair, offset + word);
    }
    if (kind === faceKind.plane) {
      continue;
    }
    faces[base + 4]! ^= faceFlag.reversed;
    const v0 = facePair.read(base + 9);
    const v1 = facePair.read(base + 10);
    facePair.write(base + 9, -v1);
    facePair.write(base + 10, -v0);
    if (kind === faceKind.cone) {
      negate(surfacePair, offset + 13);
    }
    const firstLoop = faces[base + 2]!;
    const loopCount = faces[base + 3]!;
    for (let loop = firstLoop; loop < firstLoop + loopCount; loop++) {
      const first = part.sections.loops[loop * recordWords.loop]!;
      const count = part.sections.loops[loop * recordWords.loop + 1]!;
      for (let curve = first; curve < first + count; curve++) {
        reflectCurve(curves, curvePair, polePair, curve);
      }
    }
  }
  return {
    ...part,
    sections: { ...part.sections, faces, surfaces, curves, trimPoles },
    ...(shadows ? { shadows } : {}),
  };
}

/**
 * Reflects one trim curve in `v`.
 *
 * @param curves - The curve words, for headers and pole indices.
 * @param curvePair - The curve words through their shadow.
 * @param polePair - The trim poles through their shadow.
 * @param curve - The curve index.
 */
// oxlint-disable-next-line max-params -- The curve's words, both float views and its index.
const reflectCurve = (curves: Uint32Array, curvePair: FloatPair, polePair: FloatPair, curve: number): void => {
  const base = curve * recordWords.curve;
  const { type, degree } = curveHeader(curves[base]!);
  switch (type) {
    case curveType.line: {
      negate(curvePair, base + 2);
      negate(curvePair, base + 4);

      break;
    }
    case curveType.arc: {
      negate(curvePair, base + 2);
      negate(curvePair, base + 4);
      negate(curvePair, base + 5);

      break;
    }
    case curveType.bezier: {
      const first = curves[base + 1]!;
      for (let pole = first; pole <= first + degree; pole++) {
        negate(polePair, pole * recordWords.trimPole + 1);
      }

      break;
    }
    // No default
  }
};
