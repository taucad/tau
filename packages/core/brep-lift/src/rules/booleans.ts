/**
 * Separation guards of booleans (charter W34a; D27, D34 as amended). A fuse or a cut keeps its topology while no face
 * of one operand starts or stops touching a face of the other. Both operands are taken apart into their extrusions
 * and solids of revolution, so that a face an earlier boolean hid is compared too, and every pair of faces, one from each, is one of these:
 *
 * - on one surface, and an identity of the program keeps it there;
 * - perpendicular with constant normals (two planes, or a cylinder and a plane across its axis): they may cross;
 * - parallel planes: they keep their order along the normal;
 * - ends of two extrusions on one plane at the base alone, one of them buried in the other operand on one side of it:
 *   they keep to that side, or stay together;
 * - a cylinder and a plane tangent to it by its own outline;
 * - a wall that crosses a plane, or a whole circle, that shares a constant direction with it: each end of its side stays
 *   on its side of the plane or the circle, and no third face comes to the line they meet in, but one across both;
 * - apart: one constant direction separates what bounds them, or one stays inside the other's cylinder where that has
 *   a wall.
 *
 * Anything else is not certified, and every number of both operands is `no-guard`.
 *
 * A side that turns is a wall with no constant normal: it is apart from another face or keeps crossing it. A line that
 * turns with its outline about an axis is held by the circles its ends run on, and by how near it comes to the axis. A
 * fillet stands for the space within its radius of the plane of its edges.
 *
 * An outline drawn by hand must not come to touch itself, in an operand or in a solid of its own, whatever a shell or a
 * fillet made of that one: two sides with no common corner stay apart, and two with one do not meet a second time. So it
 * never turns over either, but for a triangle, each two sides of which share a corner: its turn there keeps its sign. A
 * solid of its own is looked at as its outline alone (`loose`), whose lines and arc ends may turn: the ends of a line
 * and the tips an arc is inside of are still what a constant direction must separate.
 *
 * Why this is complete. A leaf is written with coordinates (corner points, arc centres, radii, heights) that its faces
 * are linear in, for its lines and arc ends keep their directions. Each condition says that a concave function of
 * those coordinates is positive, or a linear one zero, so the coordinates the guards admit are a convex set, and the
 * straight way from the base to any admitted point stays in it. On that way topology can change only at a contact that
 * is not transversal: a corner on a face, two edges that meet, or a tangency. A contact of the first two kinds needs
 * four surfaces through one point, pairwise in none of the states "apart" and "parallel"; mutually perpendicular
 * surfaces are three at most. Two that keep crossing meet in one line along their direction: a third face is off that
 * line, or lies across it and so is one of the planes parallel to the ends, which keep their order; a fourth has no
 * room. A side that turns is not linear in the coordinates, but what holds it, the ends of the side and their side of
 * a constant plane, is.
 *
 * What the kernel does after a boolean. It joins faces on one surface, and does so across the seam of a circle only
 * where the gap there is wide enough (`leastSpan`); it may lose a ring that a boolean leaves in two halves, so a ring is
 * not certified; and the vertices of a shell, the one on the seam of a circle too, are less exact than others
 * (`shellRoom`).
 *
 * Why an end may leave a plane it is on at the base. Past that plane the extrusion adds its own footprint times the
 * distance. While the other operand is full there (a fuse, or what a cut removes) or empty there
 * (what a cut removes from), the result is the same set of points at every distance, and at none: the end
 * is never a face of it, and the face there is the other operand's. That operand is the same all over the footprint
 * when none of its walls meets it, and up to the end when its other ends keep their order.
 *
 * Why most separations need no guard of their own. Two things are apart while one ends before the other starts along
 * one axis. Holes in a row, each before the next, are all apart by the guards of neighbours: `a < b` and `b < c` keep
 * `a < c`. A separation that the guards kept so far imply is left out (`order.ts`); it would refuse nothing they
 * admit, so the argument above still has every pair apart. The guards then grow with the faces and not their pairs.
 *
 * Finders of edges, and fillets, on extrusions along one axis and booleans of them (charter W34b). Every edge the
 * solid can have lies on a wall at a height of an end (level), or where two walls meet (upright). A clause is decided
 * for each wall and each height, those a boolean hides included, and guarded there, so the selection is the same in
 * every drag the guards admit. A fillet also keeps room for its blends: what a chosen edge touches stays one radius
 * from every other face, two where that one has a chosen edge too, and so does the point past a corner where the edges
 * that two blends leave cross, or where a blend runs out on a wall with none (`tipsOf`). A sharp corner is refused.
 */
import { add3, arithmetic, cross3, dot3, length3, said, scale3, sub3, unit3, valuesOf } from '#tape.js';
import type { Tape, Term, Vec, Vec3 } from '#tape.js';
import { createLowering, Unliftable } from '#expression.js';
import type { SlotResolver } from '#expression.js';
import { pastOf } from '#room.js';
import { clauseReader, insideDepth, Uncertified } from '#rules/finder.js';
import { leavesOf, numbersOf } from '#rules/interpret.js';
import type {
  BooleanUse,
  FinderClause,
  FinderUse,
  Leaf,
  LiftMark,
  Region,
  RuleSolid,
  Segment,
} from '#rules/interpret.js';
import { createOrder } from '#rules/order.js';
import { mayOverlap, shapeDifferences } from '#surfaces.js';
import type { RuleSurface } from '#surfaces.js';
import type { AskedEdge } from '#types.js';

/** What a face is the hull of, at most: points, and circles about a constant axis. */
type Bound = Readonly<{ p: Vec; circle?: Readonly<{ axis: Vec3; r: Term }> }>;

type Face = Readonly<{
  /** The unit normal of a plane, or the unit axis of a cylinder: constant. */
  n: Vec3;
  /** A point of the plane, or of the axis. */
  p: Vec;
  /** A cylinder's radius. */
  r?: Term;
  /** Of a face about an axis that is no cylinder: how near it comes to the axis. */
  bore?: Term;
  /** Whether a cylinder goes all the way round. */
  isWhole?: boolean;
  /** The constant direction a line runs along to make a wall. */
  along?: Vec3;
  /** Two constant unit vectors across a cylinder's axis, and whether its wall is on the positive side of each alone. */
  across?: ReadonlyArray<Readonly<{ unit: Vec3; oneSided: boolean }>>;
  hull: readonly Bound[];
  /** Directions that may separate it from others: a plane's normal, the middle of an arc. */
  directions: readonly Vec3[];
  /** Whether `n` is no constant normal: a side that turns about the depth, or a face that is no plane or cylinder. */
  turns?: true;
  /** The faces that share an edge with it by construction. */
  neighbours: Set<Face>;
}>;

/** A face along the depth, or about the axis: its line or arc runs from the first of `ends` to the second. */
type Wall = Face & Readonly<{ ends: readonly [Vec, Vec]; turn?: number }>;

type Body = Readonly<{
  leaf: Leaf;
  /** The faces along the depth, in the order of the outline. */
  sides: readonly Wall[];
  /** The two across it. */
  caps: readonly Face[];
  /** All of them. */
  faces: readonly Face[];
  hull: readonly Bound[];
  directions: readonly Vec3[];
  /** Whether a line or the end of an arc turns. */
  turns: boolean;
}>;

/** Whether two sides of outlines that are looked at alone have a point in common at the base. */
const meets = (f: Wall, g: Wall): boolean => {
  const [first, second] = [f, g].map(({ ends, p, r, turn, isWhole }) => {
    const [a, b, c] = [...ends, p].map((q) => valuesOf(q)) as [Vec3, Vec3, Vec3];
    return { a, d: sub3(b, a), b, c, r: turn ? r!.v : 0, turn: turn ?? 0, isWhole };
  }) as [Side, Side];
  type Side = Readonly<{ a: Vec3; b: Vec3; d: Vec3; c: Vec3; r: number; turn: number; isWhole?: boolean }>;
  const cross = (u: Vec3, v: Vec3): number => u[0] * v[1] - u[1] * v[0];
  const isOn = ({ a, b, d, c, r, turn, isWhole }: Side, q: Vec3): boolean => {
    if (isWhole) {
      return Math.abs(length3(sub3(q, c)) - r) < near;
    }
    if (Math.min(length3(sub3(q, a)), length3(sub3(q, b))) < near) {
      return true;
    }
    if (!turn) {
      const along = dot3(sub3(q, a), d) / dot3(d, d);
      return along > 0 && along < 1 && Math.abs(cross(sub3(q, a), d)) < near * length3(d);
    }
    const angleTo = (to: Vec3): number => {
      const [u, v] = [sub3(a, c), sub3(to, c)];
      return (Math.atan2(cross(u, v) * turn, dot3(u, v)) + 2 * Math.PI) % (2 * Math.PI);
    };
    return Math.abs(length3(sub3(q, c)) - r) < near && angleTo(q) < angleTo(b);
  };
  const places: Vec3[] = [first.a, first.b, second.a, second.b];
  /** Where a line, by a point and its way, crosses a circle. */
  const through = (a: Vec3, d: Vec3, { c, r }: Side): void => {
    const foot = add3(a, scale3(d, dot3(sub3(c, a), d) / dot3(d, d)));
    const half = Math.sqrt(Math.max(0, r ** 2 - length3(sub3(foot, c)) ** 2)) / length3(d);
    places.push(add3(foot, scale3(d, half)), add3(foot, scale3(d, -half)));
  };
  const between = sub3(second.c, first.c);
  if (!first.turn && !second.turn) {
    places.push(add3(first.a, scale3(first.d, cross(sub3(second.a, first.a), second.d) / cross(first.d, second.d))));
  } else if (!first.turn) {
    through(first.a, first.d, second);
  } else if (!second.turn) {
    through(second.a, second.d, first);
  } else if (length3(between) > near) {
    // Both circles go through the line on which a point is as far into one as into the other.
    const by = (length3(between) ** 2 + first.r ** 2 - second.r ** 2) / (2 * length3(between) ** 2);
    through(add3(first.c, scale3(between, by)), [-between[1], between[0], 0], first);
  }
  return places.some((q) => isOn(first, q) && isOn(second, q));
};

/** What `guardBooleans` reads. */
export type BooleanContext = Readonly<{
  tape: Tape;
  resolve: SlotResolver;
  booleans: readonly BooleanUse[];
  finders: readonly FinderUse[];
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
  /** Ends of extrusions that no result has a face on: each is inside the other operand, or on a face of it. */
  buried: ReadonlySet<RuleSurface>;
  /** Values that are zero by an identity the guards rest on. */
  identities: readonly Finding[];
  /** Values that are zero at the base only: two surfaces that coincide there. */
  coincidences: readonly Finding[];
  /** The finders that no guard here holds. */
  finders: readonly FinderUse[];
}>;

/** The least distance at the base, in mm, that counts as apart: twice the margin its guard must keep. */
const leastGap = 2e-4;
/** Distances under this, in mm, are contact to the kernel. */
const contact = 1e-7;
/** How far around the middle of an edge, in mm, a test of the script must not change. */
const near = 1e-6;
/** What a trace calls the numbers of that middle; a test may read other points of the edge too. */
const middle = ['middle.x', 'middle.y', 'middle.z'];

/** Raised past the count of pairs. */
class TooManyPairs extends Uncertified {}

/** Two numbers of the program that keep two things apart while the first is under the second. */
type Way = Readonly<Record<'low' | 'high', () => Term>>;

/** What must stay apart. */
type Separation = Readonly<{
  name: string;
  /** The distance at the base of the guard that keeps it best. */
  gap: number;
  /** That guard: two numbers in order, or one that stays positive. */
  best: Way | (() => Term);
  /** Every way that holds at the base; any one of them is enough. */
  ways: readonly Way[];
}>;

const sameDirection = (a: Vec3, b: Vec3): boolean => Math.abs(Math.abs(dot3(a, b)) - 1) < 1e-12;
const perpendicular = (a: Vec3, b: Vec3): boolean => Math.abs(dot3(a, b)) < 1e-12;

/** A unit vector with its rounding errors gone, so that a coordinate it leaves out stays out of the program. */
const snapped = (a: Vec3): Vec3 => {
  const length = length3(a);
  return a.map((value) => {
    const unit = value / length;
    return Math.abs(unit) < 1e-9 ? 0 : Math.abs(Math.abs(unit) - 1) < 1e-15 ? Math.sign(unit) : unit;
  }) as unknown as Vec3;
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

/**
 * Pairs the guards of a build compare at most: of two extrusions, one from each operand, and of two faces where those
 * are not apart. Measured, rules alone: 18,725 pairs of a 96-sided tube 0.51 s, 23,700 of a plate with 200 holes 0.57
 * to 0.70 s, 27,300 with 200 slots 1.14 s. The pairs of an outline cost more: with a gear of 72 teeth, 41,328 pairs,
 * the first render takes 27 s instead of 20. A count, never a clock: the bytes of an artifact depend on the build alone.
 */
const pairLimit = 49_152;

/** An arc over this angle, in radians, is bounded by its circle. */
const longArc = 4.2;
/**
 * How far apart, in radii, walls must cross a whole circle. The kernel makes one face of what is left on both sides of
 * the circle's seam only if what is gone is a tenth of the shorter side or more, which is half the circle at most.
 */
const leastSpan = 0.32;
/** What the vertices of a shell are off by to the kernel, 0.001 mm, and as much again for what comes near them. */
const shellRoom = 0.003;
/**
 * The least sine of the angle at which a wall that turns may cross a plane or meet the next one: under it the kernel may
 * make one face of two.
 */
const leastAngle = 0.01;

/**
 * Guard every boolean of a build, or mark its operands.
 * @param context - The tape, the booleans and the identity test.
 * @returns The guards, the marks, and the zeros they rest on.
 */
// oxlint-disable-next-line max-lines-per-function -- the pair rules in one place.
export function* guardBooleans({
  tape,
  resolve,
  booleans,
  finders,
  opaque,
  identical,
}: BooleanContext): Generator<undefined, BooleanGuards> {
  const math = arithmetic(tape);
  const { add, sub, mul, div, neg, min, max, hypot, vadd, vsub, vmul, vdot, kv, term } = math;
  const guards = new Map<number, Finding>();
  /** The separations to keep, and the guards of other kinds between them, in the order they are met. */
  const separations: Separation[] = [];
  const order = createOrder();
  const identities = new Map<number, Finding>();
  const coincidences = new Map<number, Finding>();
  const marks: LiftMark[] = [];
  const buried = new Set<RuleSurface>();
  const bodies = new Map<Leaf, Body>();

  const along = (p: Vec, n: Vec3): Term => vdot(p, kv(n));
  const axes = new Map<string, Vec3>();
  /** One object for each axis of an extrusion, along which the bounds of all are put in order. */
  const axis = (a: Vec3): Vec3 => {
    const n = oriented(a);
    const key = n.join(' ');
    const known = axes.get(key) ?? n;
    axes.set(key, known);
    return known;
  };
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
  const demand = (condition: boolean | undefined, message: string | (() => string)): void => {
    if (!condition) {
      throw new Uncertified(typeof message === 'string' ? message : message());
    }
  };

  const push = (name: string, value: Term): void => {
    if (tape.live(value) && !guards.has(value.r)) {
      guards.set(value.r, { value, detail: name });
    }
  };

  // ---- the faces of an extrusion
  /** The plane of an outline that is looked at alone. */
  const page: Leaf['plane'] = { origin: kv([0, 0, 0]), x: kv([1, 0, 0]), y: kv([0, 1, 0]), n: kv([0, 0, 1]) };
  const bodyOf = (leaf: Leaf): Body => {
    const { depth, outline } = leaf;
    // An outline alone is the same wherever its solid was moved, or turned.
    const plane = leaf.loose ? page : leaf.plane;
    demand(
      ![...plane.x, ...plane.y, ...plane.n].some((value) => tape.live(value)),
      'an extrusion turned by an angle that changes',
    );
    const [x, y, n] = [valuesOf(plane.x), valuesOf(plane.y), snapped(valuesOf(plane.n))];
    const { origin } = plane;
    const step = vmul(kv(n), depth);
    type P2 = Segment['a'];
    const place = (q: P2): Vec => vadd(vadd(origin, vmul(plane.x, q[0])), vmul(plane.y, q[1]));
    const turned = (u: number, v: number): Vec3 => add3(scale3(x, u), scale3(y, v));
    let turns = false;
    const short = 'a segment of no length at the base';
    /** The unit vector of `d` at the base, `length` when that is a number of the program, and whether it is constant. */
    const constant = (d: P2, length?: Term): readonly [number, number, boolean] => {
      const [u, v] = snapped([d[0].v, d[1].v, 0]);
      const errors = length
        ? [sub(d[0], mul(length, u)), sub(d[1], mul(length, v))]
        : [sub(mul(d[0], v), mul(d[1], u))];
      const isFixed = !leaf.loose && errors.every((error) => vanishes(error, 'a side that keeps its direction'));
      turns ||= !isFixed;
      return [u, v, isFixed];
    };
    const walls: Wall[] = [];
    const foot: Bound[] = [];
    for (const segment of outline.segments) {
      const { a, b } = segment;
      const chord: P2 = [sub(b[0], a[0]), sub(b[1], a[1])];
      const isWhole = segment.kind === 'arc' && a[0].r === b[0].r && a[1].r === b[1].r;
      if (!isWhole && Math.hypot(chord[0].v, chord[1].v) < contact) {
        demand(
          chord.every((value) => vanishes(value, short)),
          short,
        );
        continue;
      }
      const [first, last] = [place(a), place(b)];
      let own: Bound[] = [{ p: first }, { p: last }];
      let face: Omit<Face, 'hull' | 'neighbours'>;
      if (segment.kind === 'line') {
        const [u, v, isFixed] = constant(chord);
        const normal = oriented(turned(v, -u));
        face = { n: normal, p: first, directions: [normal], turns: isFixed ? undefined : true };
      } else {
        const { c, r, turn } = segment;
        const centre = place(c);
        const spoke = (q: P2) => constant([sub(q[0], c[0]), sub(q[1], c[1])], r);
        const [from, to] = [spoke(a), spoke(b)];
        const middle = turned(chord[1].v * turn, -chord[0].v * turn);
        const [u, v] = [vsub(first, centre), vsub(last, centre)];
        // From 0 to a whole turn, and a jump at those alone: a circle is at either.
        const sweep = add(math.atan2(mul(along(math.vcross(u, v), n), -turn), neg(vdot(u, v))), Math.PI);
        const isShort = !isWhole && sweep.v < Math.PI + 1e-9;
        const isFixed = isShort && from[2] && to[2];
        if (isWhole || sweep.v > longArc) {
          own = [{ p: centre, circle: { axis: n, r } }];
        } else {
          // Each half of the arc is inside its end tangents: they meet this many radii from the ends.
          const reached = mul(math.tan(div(sweep, 4)), turn);
          own.push(
            { p: vadd(first, vmul(math.vcross(kv(n), u), reached)) },
            { p: vsub(last, vmul(math.vcross(kv(n), v), reached)) },
          );
        }
        // A quarter circle about the middle, or half of one, that holds the arc.
        const m = isShort ? snapped(middle) : x;
        const t = snapped(cross3(n, m));
        const across =
          isFixed && sweep.v < Math.PI / 2 + 1e-12
            ? [add3(m, t), sub3(m, t)].map((unit) => ({ unit: snapped(unit), oneSided: true }))
            : [
                { unit: m, oneSided: isFixed },
                { unit: t, oneSided: false },
              ];
        face = {
          n,
          p: centre,
          r,
          across,
          directions: isWhole
            ? []
            : [turned(chord[1].v, -chord[0].v), turned(from[0], from[1]), turned(to[0], to[1])].map((way) =>
                oriented(way),
              ),
        };
      }
      foot.push(...own);
      walls.push({
        ...face,
        hull: own.flatMap((bound) => [bound, { ...bound, p: vadd(bound.p, step) }]),
        neighbours: new Set(),
        ends: [first, last],
        ...(segment.kind === 'arc' ? { turn: segment.turn, isWhole } : { along: n }),
      });
    }
    const turn = 'boolean: a corner keeps its turn';
    // Each segment starts where the one before it ends, for every slot value.
    for (const [index, wall] of walls.entries()) {
      const before = walls.at(index - 1)!;
      demand(
        leaf.room !== undefined ||
          vsub(wall.ends[0], before.ends[1]).every((value) => vanishes(value, 'a corner of an outline')),
        'an outline that is not closed',
      );
      wall.neighbours.add(before);
      before.neighbours.add(wall);
      // The kernel makes one face of two that come to one circle, or to one plane.
      const between = vsub(wall.p, before.p);
      if (!leaf.loose && wall !== before && wall.turn && wall.turn === before.turn) {
        if (between.every((value) => vanishes(value, 'two arcs of one circle'))) {
          // It joins the walls of one circle each time (1,000 tried), but not their blends (18 of 500 stayed apart).
          demand(!leaf.rounds?.length, 'a fillet round two arcs of one circle, which the kernel may leave in pieces');
        } else {
          const gap = math.vlen(between);
          demand(
            gap.v > leastGap,
            () => `two arcs ${said(gap.v)} mm from one circle, of which the kernel may make one face`,
          );
          push(turn, gap);
        }
      }
      if (!leaf.loose && (wall.turns ?? before.turns) && !wall.turn && !before.turn) {
        const [u, v] = [before, wall].map(({ ends }) => math.vunit(vsub(ends[1], ends[0]))) as [Vec, Vec];
        const sine = along(math.vcross(u, v), n);
        demand(
          Math.abs(sine.v) > 2 * leastAngle,
          () => `two sides that turn by a sine of ${said(sine.v)}, of which the kernel may make one face`,
        );
        push(turn, sub(math.held(sine), leastAngle));
      }
    }
    if (leaf.isTurned && !leaf.loose) {
      return turnedOf(leaf, walls, origin);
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
    const directions = [axis(n), axis(x), axis(y), ...walls.flatMap((wall) => wall.directions)];
    // A fillet changes nothing farther than its radius from an edge in its plane, but for the tips at its corners.
    const blends = (leaf.rounds ?? []).flatMap(({ at, radius }) =>
      walls.map((wall): Face => {
        const { p, r, across, directions: ways, hull: own } = wall;
        const level = (q: Vec, by: Term): Vec => vadd(q, vmul(kv(n), add(sub(along(at, n), along(q, n)), by)));
        const tips = tipsOf(wall, n, radius, () => true);
        return {
          n,
          p,
          across,
          bore: r && sub(r, radius),
          hull: [neg(radius), radius].flatMap((by) => [
            ...own.map(({ p: q, circle }) => ({
              p: level(q, by),
              circle: { axis: n, r: circle ? add(circle.r, radius) : radius },
            })),
            ...tips.map((tip) => ({ p: level(tip, by) })),
          ]),
          directions: [oriented(n), ...ways],
          turns: true,
          neighbours: new Set(),
        };
      }),
    );
    return {
      leaf,
      sides: walls,
      caps,
      faces: [...walls, ...caps, ...blends],
      // The blends of a hole, and those at the foot of a boss, are outside its walls.
      hull: [...hull, ...blends.flatMap((blend) => blend.hull)],
      directions,
      turns,
    };
  };

  const ring = 'a ring about an axis, which the kernel may lose after a boolean';
  /** What the walls of an outline sweep about the line `x` = 0 of its plane. */
  const turnedOf = (leaf: Leaf, walls: readonly Wall[], origin: Vec): Body => {
    const [x, y, z] = [valuesOf(leaf.plane.x), oriented(valuesOf(leaf.plane.y)), valuesOf(leaf.plane.n)];
    const places = along(origin, x);
    const spin = ({ p, circle }: Bound): Bound => {
      // The kernel may lose a ring whose two halves it joins after a boolean.
      demand(!circle, ring);
      return {
        p: vadd(origin, vmul(kv(y), sub(along(p, y), along(origin, y)))),
        circle: { axis: y, r: sub(along(p, x), places) },
      };
    };
    const made = new Map<Face, Wall>();
    for (const wall of walls) {
      demand(!wall.turn || !walls.some((other) => other !== wall && other.turn && isOne(wall, other)), ring);
      const own = wall.hull.filter((_, index) => index % 2 === 0).map((bound) => spin(bound));
      const radii = own.map(({ circle }) => circle!.r);
      if (radii.every(({ v }) => Math.abs(v) < contact)) {
        continue;
      }
      const isPlane = !wall.turns && !wall.turn;
      made.set(wall, {
        n: y,
        p: own[0]!.p,
        ends: wall.ends,
        hull: own,
        directions: [y],
        neighbours: new Set(),
        ...(isPlane && sameDirection(wall.n, y)
          ? {}
          : {
              across: [x, z].map((unit) => ({ unit, oneSided: false })),
              ...(isPlane && sameDirection(wall.n, x)
                ? { r: radii[0]!, isWhole: true }
                : { bore: extreme(radii, min), turns: true }),
            }),
      });
    }
    for (const [wall, face] of made) {
      for (const other of wall.neighbours) {
        const next = made.get(other);
        if (next) {
          face.neighbours.add(next);
        }
      }
    }
    const sides = [...made.values()];
    const hull = sides.flatMap((side) => side.hull);
    return { leaf, sides, caps: [], faces: sides, hull, directions: [axis(y)], turns: true };
  };

  // ---- what a blend adds to its wall
  /**
   * The points past the ends of a straight side to which its blend goes, farther from the corner than the radius: where
   * it crosses the blend of the next side, or runs out on a side that has none. They are on the plane of the outline.
   * An end that goes on smoothly has none. Neither has one at an arc, or on a side that turns: a blend there has no rule.
   * @param wall - The side.
   * @param n - The depth.
   * @param radius - The radius.
   * @param isBlended - Whether another side has a blend too.
   * @param isSharp - Whether the edge between it and another side has none.
   */
  // oxlint-disable-next-line max-params -- a side, the depth, a radius and what is at its ends.
  const tipsOf = (
    wall: Wall,
    n: Vec3,
    radius: Term,
    isBlended: (other: Wall) => boolean,
    isSharp: (other: Wall) => boolean = () => true,
  ): Vec[] => {
    const wayOut = ({ ends }: Wall, end: number): Vec3 =>
      snapped(scale3(sub3(valuesOf(ends[1]), valuesOf(ends[0])), end === 1 ? 1 : -1));
    const isFlat = ({ turn, turns }: Wall): boolean => !turn && !turns;
    if (!isFlat(wall)) {
      return [];
    }
    return wall.ends.flatMap((corner, end) => {
      const next = [...wall.neighbours].find(
        (face): face is Wall =>
          'ends' in face && length3(sub3(valuesOf((face as Wall).ends[1 - end]!), valuesOf(corner))) < contact,
      );
      if (!next || !isFlat(next) || !isSharp(next)) {
        return [];
      }
      const [out, on] = [wayOut(wall, end), wayOut(next, end)];
      const [sine, cosine] = [dot3(n, cross3(out, on)), dot3(out, on)];
      const isBoth = isBlended(next);
      if (Math.abs(sine) < 1e-9 || cosine < -1 + 1e-9 || (!isBoth && cosine < 1e-9)) {
        return [];
      }
      // Two blends cross on the side the corner turns away from; one alone runs out on the side it turns to.
      const side = scale3(snapped(cross3(n, out)), Math.sign(sine) * (isBoth ? -1 : 1));
      return [vadd(vadd(corner, vmul(kv(out), pastOf(math, radius, [sine, cosine], isBoth))), vmul(kv(side), radius))];
    });
  };

  // ---- the state of two sets of bounds or two faces
  /** The largest, or the smallest, of some numbers of the program: each register once. */
  const extreme = (terms: readonly Term[], pick: (a: Term, b: Term) => Term): Term => {
    const [first, ...others] = new Map(terms.map((item) => [item.r, item])).values();
    let found = first!;
    for (const item of others) {
      found = pick(found, item);
    }
    return found;
  };
  /** Every bound's last point along a direction, or its first for `side` −1, as numbers of the program. */
  const support = (hull: readonly Bound[], n: Vec3, side: 1 | -1): Term =>
    extreme(
      hull.map((bound) => {
        const at = along(bound.p, n);
        const by = reach(bound, n) * side;
        return bound.circle && by !== 0 ? add(at, mul(bound.circle.r, by)) : at;
      }),
      side === 1 ? max : min,
    );
  type Extent = Readonly<{ low: number; high: number; first: () => Term; last: () => Term }>;
  const extents = new Map<readonly Bound[], Map<Vec3, Extent>>();
  /** Where some bounds start and end along an axis: at the base, and as numbers of the program when asked. */
  const extentAlong = (hull: readonly Bound[], n: Vec3): Extent => {
    const own = extents.get(hull) ?? new Map<Vec3, Extent>();
    let extent = own.get(n);
    if (!extent) {
      const [low, high] = extentOf(hull, n);
      let ends: readonly [Term, Term] | undefined;
      const endsOf = (): readonly [Term, Term] => {
        if (!ends) {
          ends = [support(hull, n, -1), support(hull, n, 1)];
          // The least and the most of the same points, and of circles whose radius the profile's own guard keeps positive.
          order.note(...ends, false);
        }
        return ends;
      };
      extent = { low, high, first: () => endsOf()[0], last: () => endsOf()[1] };
      extents.set(hull, own.set(n, extent));
    }
    return extent;
  };
  /** How much farther apart than others the faces of two operands stay, one of which is a shell. */
  let ease: Term | undefined;
  type Sides = Pick<Face, 'hull' | 'directions' | 'across' | 'r' | 'bore'> & { p?: Vec; n?: Vec3 };
  /** The middle of some bounds at the base. */
  const middleOf = (hull: readonly Bound[]): Vec3 => {
    let sum: Vec3 = [0, 0, 0];
    for (const { p } of hull) {
      sum = add3(sum, valuesOf(p));
    }
    return scale3(sum, 1 / hull.length);
  };
  /** Keep two numbers of the program in their order at the base. */
  // oxlint-disable-next-line max-params -- a name, two numbers and the room between them.
  const keepOrder = (name: string, a: Term, b: Term, room = ease): void => {
    const [low, high] = a.v < b.v ? [a, b] : [b, a];
    const best: Way = { low: () => past(low, room), high: () => high };
    separations.push({ name, gap: high.v - low.v - (room?.v ?? 0), best, ways: [best] });
  };
  /** A number with room past it: with none, itself. */
  const past = (last: Term, room?: Term): Term => {
    const end = room ? add(last, room) : last;
    order.note(last, end, false);
    return end;
  };
  /**
   * Keep two sets of bounds apart by the direction, or the cylinder around one, that does it best at the base; with
   * `room`, by more than that.
   */
  // oxlint-disable-next-line max-params -- two sides, a name, the axis a direction must be across and the room.
  const apart = (f: Sides, g: Sides, name: string, across?: Vec3, room = ease): boolean => {
    const least = leastGap + (room?.v ?? 0);
    let gap = least;
    let best: Separation['best'] | undefined;
    let between = sub3(middleOf(g.hull), middleOf(f.hull));
    if (across) {
      between = sub3(between, scale3(across, dot3(between, across)));
    }
    const straight = length3(between) > contact ? [oriented(between)] : [];
    for (const n of [...f.directions, ...g.directions, ...straight]) {
      if (across && !perpendicular(n, across)) {
        continue;
      }
      const [a, b] = [extentOf(f.hull, n), extentOf(g.hull, n)];
      for (const [by, under, over] of [
        [b[0] - a[1], f.hull, g.hull],
        [a[0] - b[1], g.hull, f.hull],
      ] as const) {
        if (by > gap) {
          gap = by;
          best = () => sub(support(over, n, -1), past(support(under, n, 1), room));
        }
      }
    }
    for (const [outer, inner] of [
      [f, g],
      [g, f],
    ] as const) {
      const { across: units, p, r = outer.bore } = outer;
      if (!units || !p || !r) {
        continue;
      }
      // How far a point reaches into the arc's sector is a convex function of the point, and the radius on the arc.
      const inside = inner.hull.map((bound) => {
        const d = sub3(valuesOf(bound.p), valuesOf(p));
        const into = units.map(({ unit, oneSided }) => (oneSided ? Math.max(0, dot3(d, unit)) : dot3(d, unit)));
        return r.v - Math.hypot(...into) - (bound.circle?.r.v ?? 0);
      });
      const nearest = Math.min(...inside);
      if (nearest > gap) {
        gap = nearest;
        best = () => {
          const kept = extreme(
            inner.hull.map((bound) => {
              const d = vsub(bound.p, p);
              const [u, v] = units.map(({ unit, oneSided }) =>
                oneSided ? max(along(d, unit), math.term(0)) : along(d, unit),
              );
              const into = hypot(u!, v!);
              return sub(r, bound.circle ? add(into, bound.circle.r) : into);
            }),
            min,
          );
          return room ? sub(kept, room) : kept;
        };
      }
    }
    if (!best) {
      // The ends and tips of an arc bound it closely where it is short, and its circle does where it is long.
      // Seen along the axis, that is: an arc about another one keeps its length.
      const n = f.r ? f.n : g.n;
      const around = [f, g].map((side) =>
        side.p && side.r && side.hull.length > 1 && sameDirection(side.n!, n!)
          ? { ...side, hull: [{ p: side.p, circle: { axis: side.n!, r: side.r } }] }
          : side,
      );
      return (around[0] !== f || around[1] !== g) && (!across || sameDirection(n!, across))
        ? apart(around[0]!, around[1]!, name, n, room)
        : false;
    }
    const seen = [...axes.values()].filter((n) => !across || perpendicular(n, across));
    const spans = seen.map((n) => [extentAlong(f.hull, n), extentAlong(g.hull, n)] as const);
    const ways: Way[] = [];
    let widest = 0;
    let common: Way | undefined;
    for (const [a, b] of spans) {
      for (const [under, over] of [
        [a, b],
        [b, a],
      ] as const) {
        const by = over.low - under.high;
        if (by > least) {
          const way = { low: () => past(under.last(), room), high: over.first };
          ways.push(way);
          if (by > widest) {
            [widest, common] = [by, way];
          }
        }
      }
    }
    // Things farther apart than they are wide have others between them, and an order along an axis is one that those
    // share. The few that are nearer keep the guard that does it best.
    const width = (side: 0 | 1): number =>
      spans.map((pair) => pair[side].high - pair[side].low).toSorted((a, b) => a - b)[1] ?? 0;
    const isFar = widest > gap / 3 && gap > Math.min(width(0), width(1));
    if (common && (isFar || widest > gap - contact)) {
      best = common;
    }
    separations.push({ name, gap: gap - least, best, ways });
    return true;
  };
  /** The values that are zero while two faces lie on one surface; undefined for faces that cannot. */
  const surfaceDifferences = (f: Face, g: Face): Term[] | undefined => {
    if (f.turns ?? g.turns ?? ((f.r === undefined) !== (g.r === undefined) || !sameDirection(f.n, g.n))) {
      return undefined;
    }
    const d = vsub(g.p, f.p);
    if (f.r === undefined) {
      return [sub(along(g.p, f.n), along(f.p, f.n))];
    }
    const across = vsub(d, vmul(kv(f.n), along(d, f.n)));
    return [sub(g.r!, f.r), ...across];
  };
  /** Whether two faces lie on one surface at the base. */
  const isOne = (f: Face, g: Face): boolean =>
    surfaceDifferences(f, g)?.every((value) => Math.abs(value.v) < contact) === true;
  const share = (f: Face, g: Face): boolean => {
    const differences = surfaceDifferences(f, g);
    return (
      differences?.every((value) => Math.abs(value.v) < contact) === true &&
      differences.every((value) => vanishes(value, 'faces on one surface'))
    );
  };
  /** Two ends on one plane at the base alone, met while an operand pair is compared. */
  type Contact = Readonly<{ first: Body; f: Face; second: Body; g: Face; value: Term }>;
  let contacts: Contact[] = [];
  /** Pairs of extrusions, one from each operand, that a direction keeps apart as wholes. */
  let separate = new Map<Body, Set<Body>>();
  /** Whether a point at the base, on no face, is in a region: no solid of revolution, which `bury` finds by its walls. */
  const contains = (region: Region, q: Vec3): boolean => {
    if ('parts' in region) {
      const [left, right] = region.parts;
      if (region.common) {
        return contains(left, q) && contains(right, q);
      }
      return region.cut ? contains(left, q) && !contains(right, q) : contains(left, q) || contains(right, q);
    }
    const { plane, outline } = region;
    const d = sub3(q, valuesOf(plane.origin));
    const height = dot3(d, valuesOf(plane.n));
    if (Math.sign(height) !== Math.sign(region.depth.v) || Math.abs(height) > Math.abs(region.depth.v)) {
      return false;
    }
    const y = dot3(d, valuesOf(plane.y));
    const x = dot3(d, valuesOf(plane.x));
    let winding = 0;
    for (const segment of outline.segments) {
      const [ax, ay] = [segment.a[0].v - x, segment.a[1].v - y];
      const [bx, by] = [segment.b[0].v - x, segment.b[1].v - y];
      // How far `b` is round the point from `a`. For a point on the chord it is half a turn, either way by rounding alone.
      const angle = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
      winding += angle;
      if (segment.kind === 'arc') {
        // From inside its circle an arc is seen to go its own way: where the chord goes the other, by a turn more.
        const isInside = Math.hypot(segment.c[0].v - x, segment.c[1].v - y) < segment.r.v;
        const isWhole = segment.a[0].r === segment.b[0].r && segment.a[1].r === segment.b[1].r;
        if (isInside && (isWhole || angle * segment.turn < 0)) {
          winding += segment.turn * 2 * Math.PI;
        }
      }
    }
    return Math.abs(winding) > Math.PI;
  };
  /** Let an end grow past the plane `f`, into where the other operand buries it. */
  // oxlint-disable-next-line max-params -- the end, the plane, the operand around it, what buries it and a name.
  const bury = (body: Body, g: Face, f: Face, region: Region, isFull: boolean, name: string): boolean => {
    const { n } = f;
    const at = valuesOf(g.hull[0]!.p);
    const far = body.caps.find((end) => end !== g);
    const side = Math.sign(dot3(n, sub3(valuesOf(g.p), valuesOf(far!.p))));
    const cap = body.leaf.caps?.[body.caps.indexOf(g)];
    if (!cap || contains(region, add3(at, scale3(n, (side * leastGap) / 2))) !== isFull) {
      return false;
    }
    for (const leaf of new Set(leavesOf(region))) {
      const other = bodies.get(leaf)!;
      if (separate.get(body)?.has(other)) {
        continue;
      }
      // A solid of revolution that the end is in has a wall over it, or under it.
      if (
        !other.caps.every((end) => sameDirection(end.n, n)) ||
        !other.sides.every((wall) => apart(wall, g, `${name}: a wall stays off an end`, n))
      ) {
        return false;
      }
      for (const end of other.caps) {
        const gap = sub(along(end.p, n), along(f.p, n));
        if (Math.abs(gap.v) > leastGap + (ease?.v ?? 0)) {
          keepOrder(`${name}: parallel faces keep their order`, along(end.p, n), along(f.p, n));
        } else if (!share(end, f)) {
          return false;
        }
      }
    }
    // On the plane or past it, to the kernel's contact distance.
    const beyond = side === 1 ? sub(along(g.p, n), along(f.p, n)) : sub(along(f.p, n), along(g.p, n));
    const kept = add(mul(beyond, 1000), leastGap);
    separations.push({ name: `${name}: an end stays buried`, gap: 0, best: () => kept, ways: [] });
    buried.add(cap);
    return true;
  };
  /** Whether two faces meet squarely, if they meet, for every slot value. */
  const isAcross = (f: Face, g: Face): boolean => {
    if (f.turns ?? g.turns) {
      // A wall that turns is square to the ends of its own extrusion alone, and to planes parallel to them.
      const [wall, other] = f.turns ? [f, g] : [g, f];
      return !other.turns && !other.r && wall.along !== undefined && sameDirection(other.n, wall.along);
    }
    return f.r === undefined && g.r === undefined
      ? perpendicular(f.n, g.n)
      : sameDirection(f.n, g.n) && (f.r === undefined || g.r === undefined);
  };
  /** Every face of the two operands that are compared. */
  let faces: readonly Face[] = [];
  /** Which of the two shapes of a hollow is compared, where there are two: its own walls, or those the kernel joins. */
  let shape: 'sharp' | 'round' | undefined;
  /** Where walls cross a whole circle, from its centre, and in which of those. */
  const crossings = new Map<Face, Array<Readonly<{ at: Vec; of: typeof shape }>>>();
  /**
   * Let a wall cross a plane at an angle, or end on it by an identity: the ends of its side keep to their sides of the
   * plane, and no third face comes to where the two meet but one across both.
   */
  const cross = (wall: Face, g: Face, name: string): boolean => {
    const { along: run, n, neighbours } = wall;
    if (
      !run ||
      wall.r !== undefined ||
      (g.turns ?? (g.r ? !g.isWhole || (wall.turns ?? !sameDirection(run, g.n)) : !perpendicular(run, g.n)))
    ) {
      return false;
    }
    const label = `${name}: walls keep crossing`;
    const { ends } = wall as Wall;
    /** Keep a number positive, if it is with room to spare at the base. */
    const firm = (value: Term): boolean => {
      const kept = ease ? sub(value, ease) : value;
      const isFirm = kept.v > leastGap;
      if (isFirm) {
        push(label, kept);
      }
      return isFirm;
    };
    if (g.r) {
      // Through a whole circle: each end is inside it, or past it along the side. So the line is never tangent: with an end
      // inside it cuts the circle, and with both ends past it its two crossings, which stay apart, come together there.
      const t = cross3(run, n);
      const off = sub(along(wall.p, n), along(g.p, n));
      const half = math.sqrt(sub(mul(g.r, g.r), mul(off, off)));
      const known = crossings.get(g) ?? [];
      crossings.set(g, known);
      const isCrossed = ends.every((end) => {
        const by = sub(along(end, t), along(g.p, t));
        if (firm(sub(g.r!, hypot(off, by)))) {
          return true;
        }
        const at = vadd(vmul(kv(n), off), vmul(kv(t), mul(half, Math.sign(by.v))));
        // A shell leaves the circle's seam, where its line starts, less exact: what comes nearer splits the wall there.
        const spoke = vsub((g as Wall).ends[0], g.p);
        const seam = vadd(vmul(kv(n), along(spoke, n)), vmul(kv(t), along(spoke, t)));
        if (ease && !firm(math.vlen(vsub(at, seam)))) {
          return false;
        }
        const isApart = known
          .filter(({ of }) => !of || !shape || of === shape)
          .every((other) => firm(sub(math.vlen(vsub(at, other.at)), mul(g.r!, leastSpan))));
        known.push({ at, of: shape });
        return isApart && firm(sub(math.held(by), g.r!));
      });
      if (!isCrossed) {
        return false;
      }
    } else {
      const place = along(g.p, g.n);
      const offs = ends.map((end) => sub(along(end, g.n), place)) as [Term, Term];
      // One that keeps its direction keeps its angle too.
      const steep = sub(math.held(sub(offs[1], offs[0])), mul(math.vlen(vsub(ends[1], ends[0])), leastAngle));
      if (
        !(wall.turns ? firm(steep) : steep.v > leastGap) ||
        !offs.every((off) => vanishes(off, label) || firm(math.held(off)))
      ) {
        return false;
      }
    }
    return faces.every((h) => {
      count();
      const isPlane = h.r === undefined && !h.turns;
      if (
        h === wall ||
        h === g ||
        neighbours.has(h) ||
        (isPlane && [run, ...(g.r ? [] : [g.n]), ...(wall.turns ? [] : [n])].some((way) => sameDirection(h.n, way))) ||
        apart(h, wall, label) ||
        apart(h, g, label)
      ) {
        return true;
      }
      if (!isPlane || !perpendicular(h.n, run)) {
        return false;
      }
      // Where the third meets one of the two, in the plane of the outline: off the other.
      const [k, other] = g.r ? [wall, g] : [g, wall];
      const [u, v] = [cross3(h.n, run), cross3(run, k.n)];
      const d = 1 / dot3(cross3(k.n, h.n), run);
      const p = vadd(vmul(kv(u), mul(along(k.p, k.n), d)), vmul(kv(v), mul(along(h.p, h.n), d)));
      return apart({ hull: [{ p }], directions: [] }, other, label, run);
    });
  };
  /** What a refusal calls a face. */
  const nameOf = ({ r, turns, along: run, ...face }: Face): string =>
    turns
      ? run
        ? 'a side that turns'
        : 'ends' in face
          ? 'a cone or round face about an axis'
          : 'the room of a fillet'
      : r
        ? `a cylinder of radius ${said(r.v)} mm`
        : 'a plane';
  const guardFaces = (f: Face, g: Face, name: string): readonly Term[] | undefined => {
    if (share(f, g)) {
      return undefined;
    }
    const differences = surfaceDifferences(f, g);
    if (differences?.every((value) => Math.abs(value.v) < contact)) {
      // On one surface at the base alone: the slots that part them have no program, unless the faces are apart on it.
      return apart(f, g, `${name}: faces stay apart`) ? undefined : differences.filter((value) => !vanishes(value, ''));
    }
    if (differences && f.r === undefined) {
      const [d] = differences as [Term];
      demand(
        Math.abs(d.v) > leastGap + (ease?.v ?? 0),
        () => `two parallel faces that nearly touch, ${said(Math.abs(d.v))} mm apart`,
      );
      keepOrder(`${name}: parallel faces keep their order`, along(f.p, f.n), along(g.p, f.n));
      return undefined;
    }
    if (isAcross(f, g)) {
      return undefined;
    }
    if ([...f.neighbours].some((side) => share(side, g)) || [...g.neighbours].some((side) => share(side, f))) {
      return undefined;
    }
    demand(
      apart(f, g, `${name}: faces stay apart`) || cross(f, g, name) || cross(g, f, name),
      () => `${nameOf(f)} and ${nameOf(g)} that cross or touch`,
    );
    return undefined;
  };

  let pairs = 0;
  /** The pairs of surfaces asked whether they are one at the base, which has its own count. */
  let met = 0;
  const asked = new Set<RuleSolid['surfaces']>();
  /** Count a pair before it is compared. */
  const count = (): void => {
    pairs += 1;
    if (pairs > pairLimit) {
      throw new TooManyPairs(`over ${String(pairLimit)} pairs of faces`);
    }
  };

  const coincide = (values: readonly Term[], name: string): void => {
    for (const value of values) {
      coincidences.set(value.r, { value, detail: `${name}: two faces on one surface at the base` });
    }
  };

  const crossing = 'an outline that crosses or touches itself';
  const asDrawn = 'profile: sides stay apart';
  /** Keep two sides of an outline from meeting anywhere but at the corner `q` they share. */
  // oxlint-disable-next-line max-params -- two sides, their corner, the normal of their plane and how many sides there are.
  const guardCorner = (f: Wall, g: Wall, q: Vec, n: Vec3, count: number): void => {
    const [arc, other] = f.turn ? [f, g] : [g, f];
    // The other line's way, or the way across the line of centres of two arcs.
    const way = other.turn ? math.vcross(kv(n), vsub(other.p, arc.p)) : vsub(other.ends[1], other.ends[0]);
    if (!arc.turn) {
      const back = vsub(arc.ends[1], arc.ends[0]);
      const turn = along(math.vcross(way, back), n);
      demand(Math.abs(turn.v) > contact || vdot(way, back).v > 0, 'an outline that runs back on itself');
      if (count === 3) {
        // Every two sides of a triangle share a corner: what keeps it from turning over is the way it turns there.
        push(asDrawn, math.held(turn));
      }
      return;
    }
    if (way.every((value) => vanishes(value, 'two arcs of one circle'))) {
      return;
    }
    // A circle and a line, or two circles, cross again at the corner's image in the line that `way` is square to.
    const again = vadd(q, vmul(way, div(mul(vdot(vsub(arc.p, q), way), 2), vdot(way, way))));
    if (length3(sub3(valuesOf(again), valuesOf(q))) > contact) {
      const off = extreme(
        [f, g].map(({ ends, turn }) => {
          const [u, v] = ends.map((end) => vsub(end, again)) as [Vec, Vec];
          return turn ? mul(along(math.vcross(u, v), n), turn) : vdot(u, v);
        }),
        max,
      );
      demand(off.v > leastGap, crossing);
      push(asDrawn, off);
    }
  };

  // ---- every boolean
  const checked = new Set<Leaf>();
  const keep = function* (leaf: Leaf): Generator<undefined, Body> {
    const known = bodies.get(leaf);
    if (known) {
      return known;
    }
    const body = bodyOf(leaf);
    const source = leaf.source ?? leaf;
    if (!leaf.outline.simple && !checked.has(source) && (leaf.loose ?? !leaf.isTurned)) {
      // A profile drawn by hand must not come to touch itself: the kernel would join or split it there.
      const { sides } = body;
      for (const [i, f] of sides.entries()) {
        yield;
        for (const [j, g] of sides.entries()) {
          if (j <= i) {
            continue;
          }
          count();
          if (!f.neighbours.has(g)) {
            demand(apart(f, g, asDrawn, undefined, leaf.room), crossing);
          } else if (sides.length > 2 && !leaf.room) {
            guardCorner(f, g, f.ends[j === i + 1 ? 1 : 0], valuesOf((leaf.loose ? page : leaf.plane).n), sides.length);
          }
        }
      }
      checked.add(source);
    }
    // Noted last: a profile that is refused must be refused again by the next boolean, which marks its own operands.
    bodies.set(leaf, body);
    return body;
  };

  /**
   * Keep two hollows of one shell apart: the outer and the inner side of a wall that is hollowed once more. Two of their
   * sides that meet at the base bound faces of the table there, whose own guards hold them; the kernel fails where any
   * other two come nearer than its tolerance.
   */
  const guardHollows = function* (first: Body, second: Body): Generator<undefined, void> {
    const name = 'shell: two hollows stay apart';
    const room = first.leaf.room!;
    for (const f of first.sides) {
      yield;
      for (const g of second.sides) {
        count();
        demand(meets(f, g) || apart(f, g, name, undefined, room), 'two hollows of a shell that nearly touch');
      }
    }
    for (const a of first.leaf.span ?? []) {
      for (const b of second.leaf.span ?? []) {
        const gap = sub(a, b);
        if (!vanishes(gap, name)) {
          demand(
            Math.abs(gap.v) > leastGap + room.v,
            () => `two hollows of a shell whose ends are ${said(Math.abs(gap.v))} mm apart`,
          );
          keepOrder(name, a, b, room);
        }
      }
    }
  };

  /** Whether a number made of constant directions is zero: one that is nearly so is left to the kernel. */
  const isZero = (value: number): boolean => {
    demand(
      !(Math.abs(value) > 1e-12 && Math.abs(value) < 1e-3),
      () => `an edge that nearly has the direction of a clause, off by ${said(Math.abs(value))}`,
    );
    return Math.abs(value) <= 1e-12;
  };
  const reader = clauseReader(math, resolve);
  /** What a clause says of the level edges of a wall, at a height, and of the upright ones at its ends. */
  type Choice = Readonly<{ level: (wall: Wall, height: Term) => boolean; upright: (wall: Wall) => boolean }>;
  /**
   * The edges of extrusions along one axis are level, where a wall meets the plane of an end, or upright, where two
   * walls meet. A finder's choice among them stays as it is while each wall and each height keeps its side of what the
   * finder's clauses name; an edge that one clause leaves out for good needs nothing of the others.
   */
  const guardEdges = function* (
    use: FinderUse,
    solids: readonly Body[],
    touched: Finding[],
  ): Generator<undefined, void> {
    const name = `finder:${use.operation}`;
    const { n } = solids[0]!.caps[0]!;
    demand(
      solids.every(({ caps }) => sameDirection(caps[0]!.n, n)),
      'extrusions along different axes',
    );
    demand(!solids.some(({ turns }) => turns), 'a finder beside a side that turns');
    const walls = solids.flatMap(({ sides }) => sides);
    const heights = new Map(
      solids.flatMap(({ caps, leaf }) =>
        caps
          .filter((_, index) => !leaf.caps || !buried.has(leaf.caps[index]!))
          .map((cap) => {
            const height = along(cap.p, n);
            return [height.r, height] as const;
          }),
      ),
    );
    /** The side of `b` that `a` keeps, with room if any, 0 for on it. */
    const sideOf = (a: Term, b: Term, room?: Term): number => {
      const value = sub(a, b);
      if (Math.abs(value.v) < contact) {
        if (!vanishes(value, `${name}: an edge on the limit of a clause`)) {
          touched.push({ value, detail: `${name}: an edge on the limit of a clause at the base` });
        }
        return 0;
      }
      demand(
        Math.abs(value.v) > leastGap + (room?.v ?? 0),
        () => `an edge that nearly touches the limit of a clause, ${said(Math.abs(value.v))} mm from it`,
      );
      keepOrder(`${name}: an edge keeps its side of a clause`, a, b, room);
      return Math.sign(value.v);
    };
    /** The constant direction an arc has in its middle, or a line all along; a circle, or arcs that are one, have none. */
    const tangentOf = (wall: Wall): Vec3 => {
      const { directions, turn } = wall;
      const [across] = directions;
      demand(
        across && (!turn || !walls.some((other) => other !== wall && isOne(wall, other))),
        'a clause on directions has no rule beside a circle',
      );
      return cross3(across!, n);
    };
    /**
     * What a callback of the script kept, by the middles of the edges it was asked about. Only the edges of whole
     * circles have a middle here: that of a level one is always in one direction from its centre, and that of the
     * kernel's own upright edge is halfway between two heights.
     */
    const askedChoice = (asked: readonly AskedEdge[]): Choice => {
      // The middle of another edge may be where that of a circle is, and neither says which it is.
      demand(
        walls.every(({ directions }) => directions.length === 0),
        'a script asks about the edges of a solid that has more than whole circles',
      );
      /** The heights of the level edges a circle may have, and of the middles of its upright one. */
      const middlesOf = (wall: Wall): ReadonlyArray<Readonly<{ height: Term; isLevel: boolean }>> => {
        const spans = walls.filter((other) => isOne(wall, other)).map(({ hull }) => extentOf(hull, n));
        const own = [...heights.values()].filter(
          ({ v }) =>
            v > Math.min(...spans.map(([low]) => low)) - contact &&
            v < Math.max(...spans.map(([, high]) => high)) + contact,
        );
        return own.flatMap((height, i) => [
          { height, isLevel: true },
          ...own.slice(i + 1).map((other) => ({ height: div(add(height, other), 2), isLevel: false })),
        ]);
      };
      const middles = new Map(walls.map((wall) => [wall, middlesOf(wall)]));
      const edges: Array<Readonly<{ wall: Wall; height: Term }>> = [];
      for (const { point, kept, tests } of asked) {
        let found: Vec | undefined;
        for (const wall of walls) {
          const from = sub3(point, valuesOf(wall.p));
          const spoke = sub3(from, scale3(n, dot3(from, n)));
          if (Math.abs(length3(spoke) - wall.r!.v) > contact) {
            continue;
          }
          for (const { height, isLevel } of middles.get(wall)!) {
            if (Math.abs(height.v - dot3(point, n)) > contact) {
              continue;
            }
            const centre = vadd(wall.p, vmul(kv(n), sub(height, along(wall.p, n))));
            const place = vadd(centre, vmul(kv(snapped(spoke)), wall.r!));
            demand(
              !found || vsub(place, found).every((value) => vanishes(value, 'two edges with one middle')),
              'a script asks about an edge that may be one of two',
            );
            found = place;
            if (isLevel && kept) {
              edges.push({ wall, height });
            }
          }
        }
        demand(
          found !== undefined,
          () => `a script asks about an edge at ${point.map((value) => said(value)).join(', ')}, which has no rule`,
        );
        // Each test keeps its side all around the middle: the kernel's own differs in its last bits, as `Math.hypot`
        // does from the program's, and a script may multiply that, or ask for a remainder or an angle that jumps there.
        for (let k = 0; k < 7; k += 1) {
          const by = k % 2 ? near : -near;
          const place = found!.map((value, i) => (i === Math.floor(k / 2) ? add(value, by) : value));
          const lower = createLowering(
            { ...math, sqrt: (value) => mul(math.sqrt(value), 1 + by / 1000) },
            resolve,
            false,
            (label) => place[middle.indexOf(label)],
          );
          for (const test of tests) {
            const value = lower(test);
            demand(value.v > leastGap, () => `a test of the script that nearly changes, by ${said(value.v)}`);
            separations.push({ name: `${name}: a test of the script`, gap: value.v, best: () => value, ways: [] });
          }
        }
      }
      return {
        level: (wall, height) =>
          edges.some((edge) => edge.wall === wall && Math.abs(edge.height.v - height.v) < contact),
        upright: () => false,
      };
    };
    const choiceOf = ({ rule, args }: FinderClause): Choice => {
      const clause = rule.slice(rule.indexOf('.') + 1);
      if (clause === 'inBox') {
        const [p, q] = [reader.vector(args[0]), reader.vector(args[1])];
        const k = n.indexOf(1);
        demand(k !== -1, 'edges.inBox has no rule for an extrusion along a slanted axis');
        const box = [0, 1, 2].map((at) => [min(p[at]!, q[at]!), max(p[at]!, q[at]!)] as const);
        const depth = term(insideDepth);
        const known = new Map<number, readonly [number, number]>();
        for (const height of heights.values()) {
          known.set(height.r, [sideOf(height, box[k]![0], depth), sideOf(height, box[k]![1], depth)]);
        }
        /** Whether some bounds are in the box across the axis, or clear of it; undefined for neither. */
        const isIn = (hull: readonly Bound[]): boolean | undefined => {
          const spans = [0, 1, 2]
            .filter((at) => at !== k)
            .map((at) => {
              const unit: Vec3 = [Number(at === 0), Number(at === 1), Number(at === 2)];
              return { ...extentAlong(hull, axis(unit)), box: box[at]! };
            });
          for (const { low, high, first, last, box: limits } of spans) {
            if (low > limits[1].v + leastGap || high < limits[0].v - leastGap) {
              const isOver = low > limits[1].v;
              sideOf(isOver ? first() : last(), limits[isOver ? 1 : 0]);
              return false;
            }
          }
          if (spans.some(({ low, high, box: limits }) => low < limits[0].v - contact || high > limits[1].v + contact)) {
            return undefined;
          }
          for (const { first, last, box: limits } of spans) {
            sideOf(first(), limits[0], depth);
            sideOf(last(), limits[1], depth);
          }
          return true;
        };
        const bodyIn = new Map(
          solids.flatMap(({ sides, hull }) => {
            const whole = isIn(hull);
            return sides.map((wall) => [wall, whole] as const);
          }),
        );
        const wallIn = (wall: Wall): boolean => {
          const inside = bodyIn.get(wall) ?? isIn(wall.hull);
          demand(inside !== undefined, 'a wall that crosses the side of a box');
          bodyIn.set(wall, inside);
          return inside!;
        };
        return {
          level: (wall, height) => {
            const [low, high] = known.get(height.r)!;
            return low >= 0 && high <= 0 && wallIn(wall);
          },
          upright: (wall) => {
            const [low, high] = extentOf(wall.hull, n);
            return low < box[k]![1].v + contact && high > box[k]![0].v - contact && wallIn(wall);
          },
        };
      }
      if (clause === 'when') {
        return askedChoice(args as readonly AskedEdge[]);
      }
      if (clause === 'ofCurveType') {
        const [type] = args;
        demand(type === 'LINE' || type === 'CIRCLE', () => `no rule for edges of type ${String(type)}`);
        return {
          level: ({ turn }) => (turn === undefined) === (type === 'LINE'),
          upright: () => type === 'LINE',
        };
      }
      const isDirection = clause === 'inDirection';
      demand(isDirection || clause === 'inPlane' || clause === 'parallelTo', `${rule} has no rule on extrusions`);
      const given = isDirection ? reader.vector(args[0]) : reader.planeOf(args[0]);
      demand(!given.some((value) => tape.live(value)), 'a direction that turns has no clause rule');
      const unit = snapped(valuesOf(given));
      const across = dot3(unit, n);
      if (isDirection) {
        const isUp = isZero(length3(cross3(unit, n)));
        const isFlat = isZero(across);
        return { level: (wall) => isFlat && isZero(length3(cross3(tangentOf(wall), unit))), upright: () => isUp };
      }
      const at = clause === 'inPlane' ? reader.scalar(args[1] ?? 0) : undefined;
      if (isZero(length3(cross3(unit, n)))) {
        return {
          level: (_, height) => !at || sideOf(height, mul(at, Math.sign(across))) === 0,
          upright: () => false,
        };
      }
      const normal = axis(unit);
      const place = at && mul(at, dot3(normal, unit));
      /** Whether a wall is clear of the plane; a circle that is not may have an edge in it. */
      const isClear = (wall: Wall): boolean => {
        const { low, high, first, last } = extentAlong(wall.hull, normal);
        const isOver = low > place!.v + leastGap;
        if (isOver || high < place!.v - leastGap) {
          sideOf(isOver ? first() : last(), place!);
          return true;
        }
        demand(wall.directions.length > 0, `${rule} has no rule for a plane that cuts a whole circle`);
        return false;
      };
      const isOn = (end: Vec): boolean => sideOf(along(end, normal), place!) === 0;
      return {
        level: (wall) =>
          !(place && isClear(wall)) && isZero(dot3(tangentOf(wall), unit)) && (!place || isOn(wall.ends[0])),
        upright(wall) {
          if (!place) {
            return true;
          }
          const isSquare = Math.abs(dot3(wall.n, unit)) < 1e-12 || sameDirection(wall.n, unit);
          demand(
            solids.length === 1 || wall.turn !== undefined || isSquare,
            'a wall at an angle to the plane of a clause',
          );
          return !isClear(wall) && wall.ends.map((end) => isOn(end)).includes(true);
        },
      };
    };
    const choices = use.clauses.map((clause) => choiceOf(clause));
    // A chamfer has sharp edges of its own in the two planes it runs between, and along its corners: all are between
    // those planes, and only a plane that is clear of them leaves them out.
    const cuts = new Map(
      solids.flatMap(({ leaf }) =>
        (leaf.rounds ?? []).filter(({ isFlat }) => isFlat).map((round) => [along(round.at, n).r, round] as const),
      ),
    );
    if (cuts.size > 0) {
      const places = use.clauses.flatMap(({ rule, args }) => {
        const unit = rule === 'edges.inPlane' ? snapped(valuesOf(reader.planeOf(args[0]))) : undefined;
        return unit && sameDirection(unit, n) ? [mul(reader.scalar(args[1] ?? 0), Math.sign(dot3(unit, n)))] : [];
      });
      demand(places.length > 0, 'a blend that may take an edge of a chamfer');
      for (const { at, radius } of cuts.values()) {
        const height = along(at, n);
        demand(Math.abs(height.v - places[0]!.v) > radius.v + leastGap, 'a blend of an edge that a chamfer made');
        keepOrder(`${name}: a plane keeps clear of a chamfer`, height, places[0]!, radius);
      }
    }
    /** The walls and the heights with a chosen edge. */
    const chosen = new Set<Wall>();
    const level = new Set<Wall>();
    const upright = new Set<Wall>();
    const levels = new Set<Term>();
    for (const wall of walls) {
      yield;
      const [low, high] = extentOf(wall.hull, n);
      for (const height of heights.values()) {
        if (
          height.v > low - contact &&
          height.v < high + contact &&
          choices.every((choice) => choice.level(wall, height))
        ) {
          chosen.add(wall);
          level.add(wall);
          levels.add(height);
        }
      }
      if (choices.every((choice) => choice.upright(wall))) {
        chosen.add(wall);
        upright.add(wall);
      }
    }
    if (use.radius) {
      const all = [...heights.values()];
      yield* guardRoom({
        name,
        n,
        radius: use.radius,
        isFlat: use.isFlat,
        solids,
        chosen,
        level,
        upright,
        heights: all,
        levels,
      });
    }
  };

  /**
   * Room for a fillet: a blend reaches one radius from its edge, so two faces keep a radius between them for each of
   * them that has a chosen edge. Faces that meet do so squarely or smoothly, and what lies past their edge is another
   * pair. At a corner whose upright edge stays sharp a blend goes farther, to its tips.
   */
  const guardRoom = function* ({
    name,
    n,
    radius,
    isFlat,
    solids,
    chosen,
    level,
    upright,
    heights,
    levels,
  }: Readonly<{
    name: string;
    n: Vec3;
    radius: Term;
    /** Whether it is a chamfer. */
    isFlat: boolean | undefined;
    solids: readonly Body[];
    /** The walls with a chosen edge, then those with a level one and those with an upright one. */
    chosen: Set<Wall>;
    level: Set<Wall>;
    upright: ReadonlySet<Wall>;
    heights: readonly Term[];
    levels: ReadonlySet<Term>;
  }>): Generator<undefined, void> {
    const label = `${name}: room for a fillet`;
    const walls = solids.flatMap(({ sides }) => sides);
    /** The way an outline runs along a side, at its first end or its second. */
    const wayAt = ({ ends, turn, p }: Wall, end: 0 | 1): Vec3 => {
      const way = turn
        ? scale3(cross3(n, sub3(valuesOf(ends[end]), valuesOf(p))), turn)
        : sub3(valuesOf(ends[1]), valuesOf(ends[0]));
      return scale3(way, 1 / length3(way));
    };
    /** Whether two sides that follow one another do so with no corner; a corner is square at the sharpest. */
    const isSmooth = (f: Wall, g: Wall): boolean => {
      const [before, after] = length3(sub3(valuesOf(f.ends[1]), valuesOf(g.ends[0]))) < contact ? [f, g] : [g, f];
      const [u, v] = [wayAt(before, 1), wayAt(after, 0)];
      const smooth = length3(cross3(u, v)) < 1e-9 && dot3(u, v) > 0;
      demand(smooth || (!f.turn && !g.turn && dot3(u, v) > -1e-9), 'a sharp corner under a fillet');
      return smooth;
    };
    // The kernel carries a fillet on along a smooth edge, and two walls on one surface may have one edge.
    for (const wall of chosen) {
      yield;
      for (const other of walls) {
        const isNew = !chosen.has(other) || (level.has(wall) && !level.has(other));
        if (isNew && (wall.neighbours.has(other) ? isSmooth(wall, other) : share(wall, other))) {
          // A wall that gets a level edge now hands it on, so it is met once more.
          chosen.delete(other);
          chosen.add(other);
          if (level.has(wall)) {
            level.add(other);
          }
        }
      }
    }
    const roomOf = (...ends: readonly boolean[]): Term | undefined => {
      const count = ends.filter(Boolean).length;
      return count === 0 ? undefined : mul(radius, count);
    };
    for (const [i, a] of heights.entries()) {
      for (const b of heights.slice(i + 1)) {
        const room = roomOf(levels.has(a), levels.has(b));
        if (room && Math.abs(a.v - b.v) > contact) {
          demand(
            Math.abs(a.v - b.v) > room.v + leastGap,
            () => `a fillet with no room: ${said(room.v)} mm between ends ${said(Math.abs(a.v - b.v))} mm apart`,
          );
          keepOrder(label, a, b, room);
        }
      }
    }
    /** The walls whose blends have tips, with a hull that holds those and all within the radius: they need no more room. */
    const tipped = new Map<Wall, Wall>();
    for (const wall of level) {
      // Where the upright edge has a fillet too the three meet in one round face, within the radius. Chamfers stay flat.
      const isSharp = (next: Wall): boolean =>
        isFlat === true || !(upright.has(wall) && upright.has(next) && level.has(next));
      const tips = tipsOf(wall, n, radius, (next) => level.has(next), isSharp);
      if (tips.length > 0) {
        const ends = wall.hull.map(({ p }) => along(p, n)).toSorted((a, b) => a.v - b.v);
        const [first, last] = [sub(ends[0]!, radius), add(ends.at(-1)!, radius)];
        const lifted = (q: Vec, height: Term): Vec => vadd(q, vmul(kv(n), sub(height, along(q, n))));
        const hull = [first, last].flatMap((height) => [
          ...wall.ends.map((p) => ({ p: lifted(p, height), circle: { axis: n, r: radius } })),
          ...tips.map((p) => ({ p: lifted(p, height) })),
        ]);
        tipped.set(wall, { ...wall, hull });
      }
    }
    const isPlain = (wall: Wall): boolean => chosen.has(wall) && !tipped.has(wall);
    /** A body with its tips; undefined where other blends of it need room too, and each wall is looked at alone. */
    const reaching = (body: Body): Pick<Body, 'hull' | 'directions'> | undefined => {
      const tips = body.sides.flatMap((wall) => tipped.get(wall)?.hull ?? []);
      if (tips.length === 0) {
        return body;
      }
      return body.sides.some((wall) => isPlain(wall))
        ? undefined
        : { hull: [...body.hull, ...tips], directions: body.directions };
    };
    const reached = solids.map((body) => reaching(body));
    for (const [i, first] of solids.entries()) {
      for (const [j, second] of solids.entries()) {
        const isAny = [first, second].some(({ sides }) => sides.some((wall) => chosen.has(wall)));
        const all = roomOf(
          first.sides.some((wall) => isPlain(wall)),
          second.sides.some((wall) => isPlain(wall)),
        );
        const [a, b] = [reached[i], reached[j]];
        if (j < i || !isAny || (i !== j && a && b && apart(a, b, label, undefined, all))) {
          continue;
        }
        for (const [k, f] of first.sides.entries()) {
          yield;
          for (const g of i === j ? second.sides.slice(k + 1) : second.sides) {
            count();
            if (!(chosen.has(f) || chosen.has(g)) || share(f, g)) {
              continue;
            }
            if (f.neighbours.has(g)) {
              isSmooth(f, g);
              continue;
            }
            // Two square walls may cross; short of that, one ends at a wall that is not square to the other.
            const isAcross = !f.turn && !g.turn && perpendicular(f.n, g.n);
            demand(
              isAcross ||
                apart(tipped.get(f) ?? f, tipped.get(g) ?? g, label, undefined, roomOf(isPlain(f), isPlain(g))),
              () => `a fillet with no room: ${said(radius.v)} mm each between ${nameOf(f)} and ${nameOf(g)}`,
            );
          }
        }
      }
    }
  };

  /** Whether two surfaces that are one at the base may have faces with a region in common. */
  const meet = ({ shape, bounds }: RuleSurface, other: RuleSurface): boolean => {
    if (shape.kind !== 'plane') {
      return true;
    }
    const n = unit3(valuesOf(shape.n));
    const x = unit3(cross3(n, Math.abs(n[0]) < 0.6 ? [1, 0, 0] : [0, 1, 0]));
    return mayOverlap(bounds, other.bounds, [x, cross3(n, x)]);
  };
  /**
   * Of a boolean no guard describes, note the numbers that part two surfaces which are one at the base. A face may then come
   * up between them, and the volume bends there; anywhere else it follows its faces, wherever they cross. False where
   * there are too many pairs to look at all of them.
   */
  // oxlint-disable-next-line max-params -- two solids and a name.
  const noteMeeting = function* (first: RuleSolid, second: RuleSolid, name: string): Generator<undefined, boolean> {
    // The outlines of one drawing are asked about all of its sides at once, and each two of them once.
    const isOne = first.surfaces === second.surfaces;
    if (isOne && asked.has(first.surfaces)) {
      return true;
    }
    for (const [i, f] of first.surfaces.entries()) {
      yield;
      for (const g of isOne ? second.surfaces.slice(i + 1) : second.surfaces) {
        met += 1;
        if (met > pairLimit) {
          return false;
        }
        const parting = f.shape.kind === g.shape.kind ? shapeDifferences(math, f.shape, g.shape) : undefined;
        if (parting?.every((value) => Math.abs(value.v) < contact) && meet(f, g)) {
          coincide(
            parting.filter((value) => tape.live(value) && !identical(value)),
            name,
          );
        }
      }
    }
    if (isOne) {
      asked.add(first.surfaces);
    }
    return true;
  };

  const rounded = new Map<Leaf, Leaf>();
  /**
   * The regions to guard for one: itself, and with the hollows of its shells as the kernel joins their sides. Both, for
   * a cut that leaves the sharp corner of one may reach the arc of the other.
   */
  const shapesOf = (region: Region): readonly Region[] => {
    const roundOf = (leaf: Leaf): Leaf => {
      const { joined, source, outline } = leaf;
      const known =
        rounded.get(leaf) ??
        (joined
          ? { ...leaf, outline: { ...outline, segments: joined }, joined: undefined, source: source && roundOf(source) }
          : leaf);
      rounded.set(leaf, known);
      return known;
    };
    const round = (part: Region): Region =>
      'parts' in part ? { ...part, parts: [round(part.parts[0]), round(part.parts[1])] } : roundOf(part);
    return leavesOf(region).some(({ joined }) => joined) ? [region, round(region)] : [region];
  };
  const uses: Array<BooleanUse & Readonly<{ index: number; of?: typeof shape }>> = [];
  for (const [index, use] of booleans.entries()) {
    const regions = use.operands.map(({ region }) => region && shapesOf(region));
    if (regions.some((shapes) => shapes && shapes.length > 1)) {
      const operands = use.operands.map((solid, at) => ({ ...solid, region: regions[at]?.at(-1) }));
      uses.push({ ...use, index, of: 'sharp' }, { ...use, index, operands, of: 'round' });
    } else {
      uses.push({ ...use, index });
    }
  }
  for (const { index, operation, cut, common, operands, profiles, hollows, of } of uses) {
    shape = of;
    const name = `${operation} ${String(index)}`;
    ease = undefined;
    try {
      const [left, right] = operands.map((solid) => solid.region);
      if (profiles) {
        for (const profile of profiles) {
          if (!profile.outline.simple) {
            yield* keep(profile);
          }
        }
        for (const [i, first] of (hollows ?? []).entries()) {
          for (const second of hollows!.slice(i + 1)) {
            yield* guardHollows(yield* keep(first), yield* keep(second));
          }
        }
        continue;
      }
      demand(!opaque, 'beside an operation with no rule');
      demand(
        left !== undefined && right !== undefined,
        () => `an operand with no guard: ${operands.find(({ region }) => !region)?.why ?? 'no rule describes it'}`,
      );
      contacts = [];
      separate = new Map();
      const others = leavesOf(right!);
      const all: Face[] = [];
      for (const leaf of new Set([...leavesOf(left!), ...others])) {
        all.push(...(yield* keep(leaf)).faces);
      }
      faces = all;
      ease = [...leavesOf(left!), ...others].some(({ rounds }) => rounds) ? term(shellRoom) : undefined;
      for (const a of leavesOf(left!)) {
        const first = yield* keep(a);
        for (const b of others) {
          yield;
          count();
          const second = yield* keep(b);
          if (apart(first, second, `${name}: solids stay apart`)) {
            for (const [one, other] of [
              [first, second],
              [second, first],
            ] as const) {
              separate.set(one, (separate.get(one) ?? new Set()).add(other));
            }
            continue;
          }
          for (const f of first.faces) {
            yield;
            for (const g of second.faces) {
              count();
              const values = guardFaces(f, g, name) ?? [];
              if (values.length === 1 && first.caps.includes(f) && second.caps.includes(g)) {
                contacts.push({ first, f, second, g, value: values[0]! });
              } else {
                coincide(values, name);
              }
            }
          }
        }
      }
      for (const { first, f, second, g, value } of contacts) {
        yield;
        // What two solids have in common is empty past an end where the other one is.
        const [inLeft, inRight] = common ? [false, false] : [!cut, true];
        if (!bury(second, g, f, left!, inLeft, name) && !bury(first, f, g, right!, inRight, name)) {
          coincide([value], name);
        }
      }
    } catch (error) {
      if (!(error instanceof Uncertified)) {
        throw error;
      }
      const values = operands.flatMap((solid) => numbersOf(solid));
      const detail = `boolean:${operation}: ${error.message}`;
      // Guards that are not written take no surface from its place: the numbers keep their rates.
      const reason = error instanceof TooManyPairs ? 'program-too-large' : 'no-guard';
      marks.push({ values, pointers: [], reason, detail, isLocal: true });
      const [first, second] = operands;
      if (first && second && !opaque && !(yield* noteMeeting(first, second, `boolean:${operation}`))) {
        // Two surfaces that part may be among the pairs not looked at, so these numbers have no rate.
        const tooMany = `boolean:${operation}: over ${String(pairLimit)} pairs of faces`;
        marks.push({ values, pointers: [], reason: 'program-too-large', detail: tooMany });
      }
    }
  }
  // ---- finders of edges on extrusions along one axis
  const left: FinderUse[] = [];
  ease = undefined;
  for (const use of finders) {
    const { region } = use.operand;
    if (!region || use.elements !== 'edges' || leavesOf(region).some(({ isTurned }) => isTurned)) {
      left.push(use);
      continue;
    }
    const start = separations.length;
    const touched: Finding[] = [];
    try {
      demand(!opaque, 'beside an operation with no rule');
      for (const each of shapesOf(region)) {
        const solids: Body[] = [];
        for (const leaf of new Set(leavesOf(each))) {
          solids.push(yield* keep(leaf));
        }
        yield* guardEdges(use, solids, touched);
      }
      for (const item of touched) {
        coincidences.set(item.value.r, item);
      }
    } catch (error) {
      if (!(error instanceof Uncertified || error instanceof Unliftable)) {
        throw error;
      }
      separations.length = start;
      left.push({ ...use, refused: error.message });
    }
  }
  // ---- the guards: none for a separation that others keep
  // Nearest first, for what is far apart has others between it. Any way that holds will do, so no guard is lost that
  // refuses something: what stays keeps `low` under `high` of a way of each separation that has no guard.
  const kept = new Set<Separation>();
  for (const separation of separations.toSorted((a, b) => a.gap - b.gap)) {
    yield;
    const { best, ways } = separation;
    if (ways.some(({ low, high }) => order.isUnder(low(), high()))) {
      continue;
    }
    kept.add(separation);
    if (typeof best !== 'function') {
      order.note(best.low(), best.high(), true);
    }
  }
  for (const separation of separations) {
    yield;
    if (kept.has(separation)) {
      const { name, best } = separation;
      push(name, typeof best === 'function' ? best() : sub(best.high(), best.low()));
    }
  }
  return {
    guards: [...guards.values()],
    marks,
    buried,
    identities: [...identities.values()],
    coincidences: [...coincidences.values()],
    finders: left,
  };
}
