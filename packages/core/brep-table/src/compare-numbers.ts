/** The numbers the two halves of the comparison share: vectors, transforms, tolerances and what a kind's `u` and `v` are. */
import { faceKind } from '#constants.js';

export type Numbers = ArrayLike<number>;

export const tau = 2 * Math.PI;

/** Words of a record's frame: origin, x, y, z. */
export const frameWords = 12;

/** Two `f32` steps at a magnitude: more than the word tolerance above 1,024 mm. */
export const twoSteps = (magnitude: number): number => 2 ** (Math.floor(Math.log2(Math.abs(magnitude))) - 22);

/** Kinds whose `u`, and whose `v`, is an angle. */
export const angularU: ReadonlySet<number> = new Set([
  faceKind.cylinder,
  faceKind.cone,
  faceKind.sphere,
  faceKind.torus,
  faceKind.revgen,
]);
export const angularV: ReadonlySet<number> = new Set([faceKind.sphere, faceKind.torus]);
/** Kinds whose `v` is a length on the surface, so it scales with the instance. */
export const lengthV: ReadonlySet<number> = new Set([faceKind.plane, faceKind.cylinder, faceKind.cone]);

// oxlint-disable-next-line max-params -- two vectors, each by its words and where it starts.
export const dot = (a: Numbers, from: number, b: Numbers, at: number): number =>
  a[from]! * b[at]! + a[from + 1]! * b[at + 1]! + a[from + 2]! * b[at + 2]!;

/** One coordinate of a vector of a record under an instance transform; `w` is 1 for a point, 0 for a direction. */
// oxlint-disable-next-line max-params -- a transform, a row of it, where the vector is and its weight.
export const placed = (transform: Numbers, row: number, words: Numbers, at: number, w: number): number =>
  transform[row]! * words[at]! +
  transform[3 + row]! * words[at + 1]! +
  transform[6 + row]! * words[at + 2]! +
  transform[9 + row]! * w;

/** A record's frame where an instance puts it, its axes unit vectors again. */
// oxlint-disable-next-line max-params -- where to write, a transform, its scale, the words, the record and where in `out`.
export const placeFrame = (
  out: Float64Array,
  pose: Numbers,
  scale: number,
  words: Numbers,
  record: number,
  to = 0,
): void => {
  for (let vector = 0; vector < frameWords; vector += 3) {
    const w = vector === 0 ? 1 : 0;
    const size = vector === 0 ? 1 : scale;
    for (let row = 0; row < 3; row++) {
      out[to + vector + row] = placed(pose, row, words, record + vector, w) / size;
    }
  }
};
