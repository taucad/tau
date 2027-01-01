/**
 * How much room there is for what the kernel makes: each value is above zero while there is enough. Proved in
 * `specs/lean/Room.lean`: a value above zero says that blends stay apart, that a rim is in no doubt, that an arc keeps
 * its middle and keeps off its axis, that it meets an opened face once, that a torus is a ring, that a cone is one, that
 * an edge keeps off a seam and that the table can hold a face. What the kernel's limits are is measured, and no part of
 * the proof.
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

/**
 * Whether the kernel can meet but one crossing of a wall with the opened face it was tangent to. The moved arc crosses
 * that face twice, as far to either side of where they touched. The kernel lengthens the arc by a tenth of what it
 * leaves of its circle (`BRepOffset_Tool::EnLargeFace`) and, where it meets both, keeps the one nearer to the old edge
 * (`CheckIntersFF`): a tie, which rounding decides, and the solid with the wrong one is not valid.
 * @param math - The arithmetic.
 * @param past - How far past its end the arc would meet the face again, in radians.
 * @param rest - What the arc leaves of its circle, in radians.
 * @returns How far that is out of its reach from either end.
 */
export function onceRoom({ min, sub, mul }: Arithmetic, past: Term, rest: Term): Term {
  return min(sub(past, mul(rest, 0.1)), sub(mul(rest, 0.9), past));
}

/**
 * Whether a torus is a ring, no point of which is on its axis. The kernel cuts a ring in exact circles
 * (`IntPatch_Intersection`) and makes its offset a torus (`BRepOffset::Surface`): both only while the radius of the tube is
 * less than its distance from the axis.
 * @param math - The arithmetic.
 * @param major - That distance.
 * @param minors - The radius of the tube, and of each that it is the offset of.
 * @returns What the widest of them leaves of the distance.
 */
export function ringRoom({ sub, max, term }: Arithmetic, major: Term, minors: readonly Term[]): Term {
  let widest = term(0);
  for (const minor of minors) {
    widest = max(widest, minor);
  }
  return sub(major, widest);
}

/**
 * The angle of an arc that is nearest to another, from which the arc gets no nearer to it either way.
 * @param math - The arithmetic.
 * @param angle - That angle.
 * @param ends - The angles of the arc's ends, the lesser first.
 * @returns The angle on the arc.
 */
export function nearestOf({ min, max }: Arithmetic, angle: Term, [from, to]: readonly [Term, Term]): Term {
  return min(max(angle, from), to);
}

/**
 * How far an arc that turns about an axis keeps off it. A torus that is no ring crosses its axis, and a solid whose wall
 * goes so far crosses itself: the kernel makes it all the same.
 * @param math - The arithmetic.
 * @param ring - How far the arc's centre is from the axis, and its radius.
 * @param ends - The angles of its ends from the way off the axis, the lesser first.
 * @returns The distance of its point nearest to the axis, with the ends up to a whole turn from where they are at the base.
 */
export function axisRoom(
  math: Arithmetic,
  { major, minor }: Readonly<{ major: Term; minor: Term }>,
  ends: readonly [Term, Term],
): Term {
  const { add, mul, cos, min, term } = math;
  const turn = 2 * Math.PI;
  let least: Term | undefined;
  // The arc is nearest to the axis where it is nearest to an odd half turn.
  for (let half = Math.ceil(ends[0].v / turn - 1.5); (half + 0.5) * turn <= ends[1].v + turn; half += 1) {
    const room = add(major, mul(minor, cos(nearestOf(math, term((half + 0.5) * turn), ends))));
    least = least ? min(least, room) : room;
  }
  return least!;
}

/**
 * Whether the end of an arc keeps off the quarter points before and after it: a circle is cut open at one, and the kernel
 * joins what ends within the tolerance of a shell of that seam.
 * @param math - The arithmetic.
 * @param end - How far the end is past the one before it, and how far that one is from the next, in radians.
 * @param radius - The radius.
 * @returns What is left of the nearer one, in radians.
 */
export function quarterRoom(
  { min, sub, div }: Arithmetic,
  [past, quarter]: readonly [Term, number],
  radius: Term,
): Term {
  return sub(min(past, sub(quarter, past)), div(shellTolerance, radius));
}

/**
 * Whether a line that turns about an axis rises along it enough to make a cone: one that rises less than 1e-7 of its
 * length is another kind of surface to the kernel (`GeomAdaptor_SurfaceOfRevolution::GetType`).
 * @param math - The arithmetic.
 * @param rise - How far it rises.
 * @param length - Its length.
 * @returns The rise past twice the least one.
 */
export function riseRoom({ sub, mul }: Arithmetic, rise: Term, length: Term): Term {
  return sub(rise, mul(length, 2e-7));
}
