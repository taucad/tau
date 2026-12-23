/**
 * Separation guards of booleans (charter W34a; D27, D34 as amended). A fuse or a cut keeps its topology while no face
 * of one operand starts or stops touching a face of the other. Both operands are taken apart into their extrusions,
 * so that a face an earlier boolean hid is compared too, and every pair of faces, one from each, is one of these:
 *
 * - on one surface, and an identity of the program keeps it there;
 * - perpendicular with constant normals (two planes, or a cylinder and a plane across its axis): they may cross;
 * - parallel planes: they keep their order along the normal;
 * - a cylinder and a plane tangent to it by its own outline;
 * - apart: one constant direction separates what bounds them, or one of them stays inside the other's cylinder.
 *
 * Anything else is not certified, and every number of both operands is `no-guard`.
 *
 * Why this is complete. A leaf is written with coordinates (corner points, arc centres, radii, heights) that its faces
 * are linear in, for its lines and arc ends keep their directions. Each condition says that a concave function of
 * those coordinates is positive, or a linear one zero, so the coordinates the guards admit are a convex set, and the
 * straight way from the base to any admitted point stays in it. On that way topology can change only at a contact that
 * is not transversal: a corner on a face, two edges that meet, or a tangency. A contact of the first two kinds needs
 * four surfaces through one point, pairwise in none of the states "apart" and "parallel"; mutually perpendicular
 * surfaces are three at most. A cylinder is met by planes across its axis alone, or by its own neighbours.
 */
import { add3, arithmetic, cross3, dot3, length3, scale3, sub3, valuesOf } from '#tape.js';
import type { Tape, Term, Vec, Vec3 } from '#tape.js';
import { numbersOf } from '#rules/interpret.js';
import type { BooleanUse, Leaf, LiftMark, Segment } from '#rules/interpret.js';

/** What a face is the hull of, at most: points, and circles about a constant axis. */
type Bound = Readonly<{ p: Vec; circle?: Readonly<{ axis: Vec3; r: Term }> }>;

type Face = Readonly<{
  /** The unit normal of a plane, or the unit axis of a cylinder: constant. */
  n: Vec3;
  /** A point of the plane, or of the axis. */
  p: Vec;
  /** A cylinder's radius. */
  r?: Term;
  hull: readonly Bound[];
  /** Directions that may separate it from others: a plane's normal, the middle of an arc. */
  directions: readonly Vec3[];
  /** The faces that share an edge with it by construction. */
  neighbours: Set<Face>;
}>;

type Body = Readonly<{
  leaf: Leaf;
  /** The faces along the depth, then the two across it. */
  faces: readonly Face[];
  walls: number;
  hull: readonly Bound[];
  directions: readonly Vec3[];
}>;

/** What `guardBooleans` reads. */
export type BooleanContext = Readonly<{
  tape: Tape;
  booleans: readonly BooleanUse[];
  /** Whether an operation had no rule: no guard can make a parameter `exact` then, so none is written. */
  opaque: boolean;
  /** Whether a value that is zero at the base is zero for every slot value. */
  identical: (value: Term) => boolean;
}>;

/** A number of the program and what it says. */
export type Finding = Readonly<{ value: Term; detail: string }>;

/** What `guardBooleans` found. */
export type BooleanGuards = Readonly<{
  /** Values that must stay above the margin. */
  guards: readonly Finding[];
  marks: readonly LiftMark[];
  /** Values that are zero by an identity the guards rest on. */
  identities: readonly Finding[];
  /** Values that are zero at the base only: two surfaces that coincide there. */
  coincidences: readonly Finding[];
}>;

/** The least distance at the base, in mm, that counts as apart: twice the margin its guard must keep. */
const leastGap = 2e-4;
/** Distances under this, in mm, are contact to the kernel. */
const contact = 1e-7;

/** Raised for a leaf or a pair no guard describes. */
class Uncertified extends Error {}

const sameDirection = (a: Vec3, b: Vec3): boolean => Math.abs(Math.abs(dot3(a, b)) - 1) < 1e-12;
const perpendicular = (a: Vec3, b: Vec3): boolean => Math.abs(dot3(a, b)) < 1e-12;

/** A unit vector with its rounding errors gone, so that a coordinate it leaves out stays out of the program. */
const snapped = (a: Vec3): Vec3 => {
  const length = length3(a);
  const clean = (value: number): number => {
    const unit = value / length;
    return Math.abs(unit) < 1e-9 ? 0 : Math.abs(Math.abs(unit) - 1) < 1e-15 ? Math.sign(unit) : unit;
  };
  return [clean(a[0]), clean(a[1]), clean(a[2])];
};

/** One of a direction and its opposite, so that a plane's coordinate has one register whichever way it faces. */
const oriented = (a: Vec3): Vec3 => {
  const [x, y, z] = snapped(a);
  return (x || y || z) < 0 ? [0 - x, 0 - y, 0 - z] : [x, y, z];
};

/** How far a bound reaches from its point along a unit direction, as a factor of its radius. */
const reach = (bound: Bound, n: Vec3): number =>
  bound.circle ? Math.sqrt(Math.max(0, 1 - dot3(bound.circle.axis, n) ** 2)) : 0;

/** The extent of some bounds along a direction at the base. */
const extentOf = (hull: readonly Bound[], n: Vec3): readonly [number, number] => {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const bound of hull) {
    const at = dot3(valuesOf(bound.p), n);
    const by = reach(bound, n) * (bound.circle?.r.v ?? 0);
    low = Math.min(low, at - by);
    high = Math.max(high, at + by);
  }
  return [low, high];
};

/** An arc over this angle, in radians, is bounded by its whole circle: its end tangents meet too far away. */
const longArc = 2.8;

/**
 * Guard every boolean of a build, or mark its operands.
 * @param context - The tape, the booleans and the identity test.
 * @returns The guards, the marks, and the zeros they rest on.
 */
// oxlint-disable-next-line max-lines-per-function -- the pair rules in one place.
export function* guardBooleans({
  tape,
  booleans,
  opaque,
  identical,
}: BooleanContext): Generator<undefined, BooleanGuards> {
  const math = arithmetic(tape);
  const { add, sub, mul, min, max, hypot, vadd, vsub, vmul, vdot, kv } = math;
  const guards = new Map<number, Finding>();
  const identities = new Map<number, Finding>();
  const coincidences = new Map<number, Finding>();
  const marks: LiftMark[] = [];

  const along = (p: Vec, n: Vec3): Term => vdot(p, kv(n));
  /** Whether a value is zero for every slot value; what is zero at the base alone is not. */
  const vanishes = (value: Term, detail: string): boolean => {
    if (!(Math.abs(value.v) < contact)) {
      return false;
    }
    if (!tape.live(value)) {
      return true;
    }
    if (!identical(value)) {
      return false;
    }
    identities.set(value.r, { value, detail });
    return true;
  };
  const demand = (condition: boolean, message: string): void => {
    if (!condition) {
      throw new Uncertified(message);
    }
  };

  // ---- the faces of an extrusion
  const bodyOf = (leaf: Leaf): Body => {
    const { plane, depth, outline } = leaf;
    const [x, y, n] = [valuesOf(plane.x), valuesOf(plane.y), snapped(valuesOf(plane.n))];
    const origin = leaf.moves.reduce((at, move) => vadd(at, move), plane.origin);
    const step = vmul(kv(n), depth);
    type P2 = Segment['a'];
    const place = (q: P2): Vec => vadd(vadd(origin, vmul(plane.x, q[0])), vmul(plane.y, q[1]));
    const turned = (u: number, v: number): Vec3 => add3(scale3(x, u), scale3(y, v));
    const straight = 'a line that turns, or an arc whose ends do';
    /** The constant unit vector `d` is a positive multiple of, `length` when that is a number of the program. */
    const constant = (d: P2, length?: Term): readonly [number, number] => {
      const [u, v] = snapped([d[0].v, d[1].v, 0]);
      const errors = length
        ? [sub(d[0], mul(length, u)), sub(d[1], mul(length, v))]
        : [sub(mul(d[0], v), mul(d[1], u))];
      demand(
        errors.every((error) => vanishes(error, straight)),
        straight,
      );
      return [u, v];
    };
    const walls: Array<Face & { ends: ReadonlyArray<P2> }> = [];
    const foot: Bound[] = [];
    for (const segment of outline.segments) {
      const { a, b } = segment;
      const chord: P2 = [sub(b[0], a[0]), sub(b[1], a[1])];
      const isWhole = segment.kind === 'arc' && a[0].r === b[0].r && a[1].r === b[1].r;
      if (!isWhole && Math.hypot(chord[0].v, chord[1].v) < contact) {
        demand(
          chord.every((value) => vanishes(value, 'a segment of no length')),
          'a segment of no length at the base',
        );
        continue;
      }
      let own: Bound[];
      let face: Omit<Face, 'hull' | 'neighbours'>;
      if (segment.kind === 'line') {
        const [u, v] = constant(chord);
        const normal = oriented(turned(v, -u));
        own = [{ p: place(a) }, { p: place(b) }];
        face = { n: normal, p: own[0]!.p, directions: [normal] };
      } else {
        const { c, r, turn } = segment;
        const centre = place(c);
        const spoke = (q: P2) => constant([sub(q[0], c[0]), sub(q[1], c[1])], r);
        const [from, to] = [spoke(a), spoke(b)];
        const cosine = from[0] * to[0] + from[1] * to[1];
        const angle = Math.atan2(turn * (from[0] * to[1] - from[1] * to[0]), cosine);
        const middle = turned(from[0] + to[0], from[1] + to[1]);
        const isShort = !isWhole && angle > 0 && angle < longArc;
        // The end tangents of a short arc meet at a constant multiple of the radius from its centre.
        own = isShort
          ? [{ p: place(a) }, { p: place(b) }, { p: vadd(centre, vmul(kv(scale3(middle, 1 / (1 + cosine))), r)) }]
          : [{ p: centre, circle: { axis: n, r } }];
        face = { n, p: centre, r, directions: isShort ? [oriented(middle)] : [] };
      }
      foot.push(...own);
      walls.push({
        ...face,
        hull: own.flatMap((bound) => [bound, { ...bound, p: vadd(bound.p, step) }]),
        neighbours: new Set(),
        ends: isWhole ? [] : [a, b],
      });
    }
    // A corner of the outline is where two segments end, for every slot value.
    const ends = walls.flatMap((wall) => wall.ends.map((q) => ({ wall, q })));
    for (const { wall, q } of ends) {
      const others = ends.filter(
        (other) => other.wall !== wall && Math.hypot(other.q[0].v - q[0].v, other.q[1].v - q[1].v) < contact,
      );
      const [other] = others;
      const corner = 'a corner of an outline';
      demand(
        others.length === 1 && vanishes(sub(q[0], other!.q[0]), corner) && vanishes(sub(q[1], other!.q[1]), corner),
        'an outline that touches itself',
      );
      wall.neighbours.add(other!.wall);
    }
    const hull = walls.flatMap((wall) => wall.hull);
    const caps = [origin, vadd(origin, step)].map(
      (p, level): Face => ({
        n: oriented(n),
        p,
        hull: level === 0 ? foot : foot.map((bound) => ({ ...bound, p: vadd(bound.p, step) })),
        directions: [oriented(n)],
        neighbours: new Set(walls),
      }),
    );
    const directions = [oriented(n), oriented(x), oriented(y), ...walls.flatMap((wall) => wall.directions)];
    return { leaf, faces: [...walls, ...caps], walls: walls.length, hull, directions };
  };

  // ---- the state of two sets of bounds or two faces
  const push = (name: string, value: Term): void => {
    if (tape.live(value) && !guards.has(value.r)) {
      guards.set(value.r, { value, detail: name });
    }
  };
  /** Every bound's last point along a direction, or its first for `side` −1, as numbers of the program. */
  const support = (hull: readonly Bound[], n: Vec3, side: 1 | -1): Term => {
    const terms = new Map<number, Term>();
    for (const bound of hull) {
      const at = along(bound.p, n);
      const by = reach(bound, n) * side;
      const term = bound.circle && by !== 0 ? add(at, mul(bound.circle.r, by)) : at;
      terms.set(term.r, term);
    }
    return [...terms.values()].reduce(side === 1 ? max : min);
  };
  type Sides = Readonly<{ hull: readonly Bound[]; directions: readonly Vec3[]; n?: Vec3; p?: Vec; r?: Term }>;
  /** Keep two sets of bounds apart by the direction, or the cylinder around one, that does it best at the base. */
  const apart = (f: Sides, g: Sides, name: string): boolean => {
    let best = leastGap;
    let write: (() => Term) | undefined;
    const middle = (hull: readonly Bound[]): Vec3 => {
      const sum = hull.map((bound) => valuesOf(bound.p)).reduce(add3);
      return scale3(sum, 1 / hull.length);
    };
    const between = sub3(middle(g.hull), middle(f.hull));
    for (const n of [...f.directions, ...g.directions, ...(length3(between) > contact ? [oriented(between)] : [])]) {
      const [a, b] = [extentOf(f.hull, n), extentOf(g.hull, n)];
      for (const [gap, low, high] of [
        [b[0] - a[1], f.hull, g.hull],
        [a[0] - b[1], g.hull, f.hull],
      ] as const) {
        if (gap > best) {
          best = gap;
          write = () => sub(support(high, n, -1), support(low, n, 1));
        }
      }
    }
    for (const [outer, inner] of [
      [f, g],
      [g, f],
    ] as const) {
      const { n, p, r } = outer;
      if (!n || !p || !r) {
        continue;
      }
      // Two constant unit vectors across the axis.
      const across = snapped(cross3(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
      const other = snapped(cross3(n, across));
      const room = inner.hull.map((bound) => {
        const d = sub3(valuesOf(bound.p), valuesOf(p));
        return r.v - Math.hypot(dot3(d, across), dot3(d, other)) - (bound.circle?.r.v ?? 0);
      });
      const gap = Math.min(...room);
      if (gap > best) {
        best = gap;
        write = () => {
          const terms = new Map<number, Term>();
          for (const bound of inner.hull) {
            const d = vsub(bound.p, p);
            const distance = hypot(along(d, across), along(d, other));
            const term = sub(r, bound.circle ? add(distance, bound.circle.r) : distance);
            terms.set(term.r, term);
          }
          return [...terms.values()].reduce(min);
        };
      }
    }
    if (write) {
      push(name, write());
    }
    return write !== undefined;
  };
  /** The values that are zero while two faces lie on one surface; undefined for faces that cannot. */
  const surfaceDifferences = (f: Face, g: Face): Term[] | undefined => {
    if ((f.r === undefined) !== (g.r === undefined) || !sameDirection(f.n, g.n)) {
      return undefined;
    }
    const d = vsub(g.p, f.p);
    if (f.r === undefined) {
      return [sub(along(g.p, f.n), along(f.p, f.n))];
    }
    const across = vsub(d, vmul(kv(f.n), along(d, f.n)));
    return [sub(g.r!, f.r), ...across];
  };
  const share = (f: Face, g: Face): boolean => {
    const differences = surfaceDifferences(f, g);
    return (
      differences !== undefined &&
      differences.every((value) => Math.abs(value.v) < contact) &&
      differences.every((value) => vanishes(value, 'two faces on one surface'))
    );
  };
  // oxlint-disable-next-line max-params -- two faces, what they belong to and whether they share an edge.
  const guardFaces = (f: Face, g: Face, name: string, adjacent = false): void => {
    if (share(f, g)) {
      return;
    }
    const differences = surfaceDifferences(f, g);
    if (differences?.every((value) => Math.abs(value.v) < contact)) {
      // On one surface at the base alone: the slots that part them have no program, unless the faces are apart on it.
      if (adjacent || !apart(f, g, `${name}: faces stay apart`)) {
        for (const value of differences) {
          if (!vanishes(value, '')) {
            coincidences.set(value.r, { value, detail: `${name}: two faces on one surface at the base` });
          }
        }
      }
      return;
    }
    if (adjacent) {
      return;
    }
    if (differences && f.r === undefined) {
      const [d] = differences as [Term];
      demand(Math.abs(d.v) > leastGap, 'two parallel faces that nearly touch');
      push(`${name}: parallel faces keep their order`, d.v > 0 ? d : sub(along(f.p, f.n), along(g.p, f.n)));
      return;
    }
    const isAcross = f.r === undefined && g.r === undefined ? perpendicular(f.n, g.n) : sameDirection(f.n, g.n);
    if (isAcross && (f.r === undefined || g.r === undefined)) {
      return;
    }
    if ([...f.neighbours].some((side) => share(side, g)) || [...g.neighbours].some((side) => share(side, f))) {
      return;
    }
    demand(apart(f, g, `${name}: faces stay apart`), 'two faces that cross at an angle, or touch');
  };

  // ---- every boolean
  const bodies = new Map<Leaf, Body>();
  const checked = new Set<Leaf>();
  const keep = function* (leaf: Leaf): Generator<undefined, Body> {
    const known = bodies.get(leaf);
    if (known) {
      return known;
    }
    const body = bodyOf(leaf);
    bodies.set(leaf, body);
    const source = leaf.source ?? leaf;
    if (!leaf.outline.simple && !checked.has(source)) {
      // A profile drawn by hand must not come to touch itself: a boolean would join or split it there.
      checked.add(source);
      for (let i = 0; i < body.walls; i += 1) {
        yield;
        for (let j = i + 1; j < body.walls; j += 1) {
          const [f, g] = [body.faces[i]!, body.faces[j]!];
          guardFaces(f, g, 'profile', f.neighbours.has(g));
        }
      }
    }
    return body;
  };
  for (const [index, { operation, operands }] of booleans.entries()) {
    const name = `${operation} ${String(index)}`;
    try {
      const [left, right] = operands.map((solid) => solid.leaves);
      demand(!opaque, 'beside an operation with no rule');
      demand(left !== undefined && right !== undefined, 'an operand that is no extrusion');
      for (const a of left!) {
        const first = yield* keep(a);
        for (const b of right!) {
          yield;
          const second = yield* keep(b);
          if (apart(first, second, `${name}: solids stay apart`)) {
            continue;
          }
          for (const f of first.faces) {
            yield;
            for (const g of second.faces) {
              guardFaces(f, g, name);
            }
          }
        }
      }
    } catch (error) {
      if (!(error instanceof Uncertified)) {
        throw error;
      }
      marks.push({
        values: operands.flatMap((solid) => numbersOf(solid)),
        pointers: [],
        reason: 'no-guard',
        detail: `boolean:${operation}: ${error.message}`,
      });
    }
  }
  return {
    guards: [...guards.values()],
    marks,
    identities: [...identities.values()],
    coincidences: [...coincidences.values()],
  };
}
