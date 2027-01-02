/**
 * How much room there is for what the kernel makes: each value is above zero while there is enough. Proved in
 * `specs/lean/Room.lean`: a value above zero says that blends stay apart, that a rim is in no doubt, that an arc keeps
 * its middle and meets an opened face once, that a torus is a ring, that a cone is one, that an edge keeps off a seam and
 * that the table can hold a face. What the kernel's limits are is measured, and no part of the proof.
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
 * How much of a flat face is left inside a chamfer about an axis: with 0.01 mm the kernel still has a circle there.
 * @param math - The arithmetic.
 * @param radius - The radius of the chamfer's rim on that face.
 * @returns The radius past the least one.
 */
export function capRoom({ sub }: Arithmetic, radius: Term): Term {
  return sub(radius, 0.01);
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

/** The shortest side and the least radius of an offset, and the least distance of one, in mm. */
export const leastOffset = 0.01;

/**
 * Whether a side of an outline that is offset keeps a length, or an arc its radius, and was long enough. The library
 * moves the two ends of a side by its directions there, which the rounding of coordinates turns the more the nearer the
 * two ends are. The ends of two sides that go on smoothly come up to 2.5 steps of a double times the distance over the
 * length apart, and a gap of 1e-7 mm opens the outline: for coordinates of 1000 mm, at a length of a 200,000th of the
 * distance (measured: 60,000 offsets).
 * @param math - The arithmetic.
 * @param sides - The length of the side, or the radius of a whole circle, and that of the side of the offset.
 * @param distance - The distance of the offset, above zero.
 * @returns A value above zero while both have room.
 */
export function sideRoom({ min, sub, mul }: Arithmetic, [drawn, moved]: readonly [Term, Term], distance: Term): Term {
  return min(sub(moved, leastOffset), sub(drawn, mul(distance, 0.001)));
}

/**
 * The same of an arc that is no whole circle. Its two ends are its chord apart, which a slight turn makes far shorter
 * than the radius: 0.0013 mm of a radius of 0.51 mm, offset by 500 mm at 7 m from the origin, came off its sides.
 * @param math - The arithmetic.
 * @param arc - The chord and the radius of the arc, and the radius of that of the offset.
 * @param distance - The distance of the offset, above zero.
 * @returns A value above zero while all three have room.
 */
export function arcRoom(math: Arithmetic, [chord, radius, moved]: readonly [Term, Term, Term], distance: Term): Term {
  return sideRoom(math, [math.min(chord, radius), moved], distance);
}

/**
 * Whether the library still sees a corner where it offsets an outline. It takes the ends of two moved sides for one
 * where they are less than 1e-7 mm apart, and loses a corner whose sides cross at a distance times a sine of up to
 * 1.3e-5 mm (measured: 20,000 offsets).
 * @param math - The arithmetic.
 * @param sine - The sine of the turn at the corner, above zero the way it turns at the base.
 * @param distance - The distance of the offset, above zero.
 * @returns A value above zero while the corner is one.
 */
export function turnRoom({ min, sub, mul }: Arithmetic, sine: Term, distance: Term): Term {
  return min(sub(sine, 0.002), sub(mul(sine, distance), 1e-4));
}

/**
 * Whether the library is right about which way an outline runs. It adds up a polygon of the outline's corners and of one
 * more point for each arc, which is on the arc's circle, but anywhere on it. Such a point adds at most the chord times
 * the diameter to twice the area.
 * @param math - The arithmetic.
 * @param area - Twice the area of the polygon of the corners, above zero the way it runs at the base.
 * @param arcs - The chord and the radius of each arc.
 * @returns A value above zero while no such points turn the sum over.
 */
export function wayRoom({ sub, mul }: Arithmetic, area: Term, arcs: ReadonlyArray<readonly [Term, Term]>): Term {
  let room = area;
  for (const [chord, radius] of arcs) {
    room = sub(room, mul(mul(chord, radius), 2));
  }
  return room;
}
