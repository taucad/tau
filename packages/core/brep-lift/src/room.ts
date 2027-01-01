/**
 * How much room there is for what the kernel makes: each value is above zero while there is enough. Proved in
 * `specs/lean/Room.lean`: a value above zero says that blends stay apart, that a rim is in no doubt, that an arc keeps
 * its middle and that the table can hold a face. What the kernel's limits are is measured, and no part of the proof.
 */
import type { Arithmetic, Term, Vec2 } from '#tape.js';

/** The tolerance of Replicad's shell, in mm: no wall is thinner, and ends of edges nearer than this are one vertex. */
export const shellTolerance = 1e-3;
/**
 * The least span of a face's box, as a share of how far it is from the origin of its frame. A 32-bit number is off by
 * up to 6e-8 of itself, and the table is refused where the ends of two trims, or a trim and its box, differ by more
 * than 1e-4 of that span and 1e-6 (V5, V15).
 */
const leastSpan = 1.2e-3;

/**
 * How far from a corner between two straight walls the blend of a radius starts on each.
 * @param math - The arithmetic.
 * @param radius - The radius.
 * @param turn - The sine and the cosine of the turn from one wall to the next.
 * @returns The length.
 */
export function trimOf({ mul, abs, add, div }: Arithmetic, radius: Term, [sine, cosine]: readonly [Term, Term]): Term {
  return div(mul(radius, abs(sine)), add(1, cosine));
}

/**
 * What two blends leave of the wall between them.
 * @param math - The arithmetic.
 * @param length - The length of the wall between its corners.
 * @param trims - How far from each corner its blend starts.
 * @returns The length between them.
 */
export function wallRoom({ sub, add, term }: Arithmetic, length: Term, trims: readonly Term[]): Term {
  let taken = term(0);
  for (const trim of trims) {
    taken = add(taken, trim);
  }
  return sub(length, taken);
}

/**
 * How far past a corner the blend of a wall goes, along that wall. Where the other wall at the corner has a blend too, the
 * edges that both leave on the flat face go on until they cross, as far from the corner as the blends of `trimOf` start
 * before it. Where it has none, the blend runs out on it, past a corner that is not square.
 * @param math - The arithmetic.
 * @param radius - The radius.
 * @param turn - The sine and the cosine of the turn from one wall to the other, which are constant.
 * @param isBlended - Whether the other wall has a blend of this radius.
 * @returns The length.
 */
// oxlint-disable-next-line max-params -- the arithmetic, a radius and a corner.
export function pastOf(
  { mul }: Arithmetic,
  radius: Term,
  [sine, cosine]: readonly [number, number],
  isBlended: boolean,
): Term {
  return mul(radius, isBlended ? Math.abs(sine) / (1 + cosine) : Math.max(0, cosine) / Math.abs(sine));
}

/**
 * How long a side of a hollow is along the side of the outline it is moved from.
 * @param math - The arithmetic.
 * @param side - The side of the outline, by its ends.
 * @param moved - The side of the hollow.
 * @returns The length; under zero where the walls at its two ends meet before it, and leave no hollow.
 */
export function aheadOf(
  { sub2, dot2, div, hypot }: Arithmetic,
  side: Readonly<{ a: Vec2; b: Vec2 }>,
  moved: Readonly<{ a: Vec2; b: Vec2 }>,
): Term {
  const way = sub2(side.b, side.a);
  return div(dot2(sub2(moved.b, moved.a), way), hypot(...way));
}

/**
 * Whether a shell leaves the rim round an opened face where it was, by how far squaring the wall with the face moves
 * it: under the tolerance the kernel keeps the rim, but for a wall that is square.
 * @param math - The arithmetic.
 * @param shift - That distance.
 * @returns A value under zero from 1e-10 mm up to the tolerance.
 */
export function rimRoom({ max, sub, mul }: Arithmetic, shift: Term): Term {
  return max(sub(shift, shellTolerance), sub(2e-4, mul(shift, 1e6)));
}

/**
 * How far the point an arc goes through keeps off its ends. The library's circle is off by its rounding, which grows with
 * the square of the numbers over that distance. Off by 1e-6 mm it leaves the outline open: at 1e-10 of those squares
 * (384 arcs, 4 to 4,000 mm).
 * @param math - The arithmetic.
 * @param distance - From the point to the nearer end.
 * @param squares - The squares of the numbers of both ends together.
 * @returns The distance past the least one.
 */
export function betweenRoom({ sub, add, mul }: Arithmetic, distance: Term, squares: Term): Term {
  return sub(distance, add(mul(squares, 1e-9), 1e-6));
}

/**
 * Whether 32-bit numbers can say where the sides of a face are.
 * @param math - The arithmetic.
 * @param size - The span of the face's box.
 * @param farthest - The largest of the numbers of its sides.
 * @returns The span, or 0.01 mm, past the least one.
 */
export function boxRoom({ sub, mul, max, term }: Arithmetic, size: Term, farthest: Term): Term {
  return sub(max(size, term(0.01)), mul(farthest, leastSpan));
}
