/**
 * Rule surfaces over the tape and the records they become. A rule fixes the geometry of a surface; the parts of a
 * record's frame the geometry leaves free (where the origin sits, the turn of `x`, the sign of the axis) follow what
 * the kernel did at the base, from candidate anchors and directions the rule offers (frame conventions).
 */
import { handedness } from '#base.js';
import type { BaseRecord } from '#base.js';
import { dot3, isAlong, isNear, length3, valuesOf } from '#tape.js';
import type { Arithmetic, Term, Vec, Vec3 } from '#tape.js';
import type { LiftFamilyName } from '#types.js';

/** The geometry of a rule surface. Axes and normals need not be unit vectors. */
export type RuleShape =
  | Readonly<{ kind: 'plane'; p: Vec; n: Vec }>
  | Readonly<{ kind: 'cylinder'; p: Vec; a: Vec; r: Term }>
  /** `r` is the radius at `p`; the radius at `p + h·â` is `r + slope·h`. */
  | Readonly<{ kind: 'cone'; p: Vec; a: Vec; r: Term; slope: Term }>
  | Readonly<{ kind: 'sphere'; c: Vec; r: Term }>
  | Readonly<{ kind: 'torus'; c: Vec; a: Vec; major: Term; minor: Term }>;

/**
 * The least sweep of an arc, in radians. The kernel fails up to 0.0014, and loses the hollow of a shell with an arc
 * under 0.001 in it, whatever the radius (measured on chords of 1.5 to 100 mm and walls of 0.1 to 6).
 */
export const leastSweep = 2e-3;

/** A surface a rule family proposes. */
export type RuleSurface = Readonly<{
  family: LiftFamilyName;
  label: string;
  /**
   * For a candidate that exists only if the kernel's table has it (an offset side, a fillet's torus): every number that
   * decides what its shell or fillet does. One array for all candidates of one operation.
   */
  offer?: readonly Term[] | undefined;
  shape: RuleShape;
  /** Candidate frame origins: points the kernel may put the record's origin on. */
  anchors: readonly Vec[];
  /** Candidate frame x directions. */
  xdirs: readonly Vec[];
  /** Of a flat face of an extrusion: points at the base that it is in the hull of. */
  bounds?: readonly Vec3[] | undefined;
  /** Of a line or an arc turned about an axis: the way from its start to its end, across the axis and along it. */
  way?: readonly [Term, Term];
  /** Of a fillet: above zero while the corner it rounds turns as at the base, and enough for the kernel to round it. */
  turn?: Term;
  /** Of a fillet between walls that turn about one axis: what it leaves of its circle, in radians. */
  rest?: () => Term;
  /** Of the offset of such a fillet beside an opened face: above zero while the kernel can meet that face but once. */
  once?: (() => Term | undefined) | undefined;
  /** Of an offset side: the wall it is made from. */
  of?: RuleSurface;
  /** The surface before it was moved: the one an earlier operation knows. */
  source?: RuleSurface;
  /** The extrusion or the revolution it comes from; a blend comes from none. */
  maker?: symbol | undefined;
  /** What every turn of its solid does to a direction; none where nothing turned it. */
  spin?: ((d: Vec) => Vec) | undefined;
  /** Of a blend between planes: other walls may cut its edge, so several faces of one part lie on it. */
  isPieced?: true;
}>;

/** A record over the tape: the frame and the kind's numbers. */
export type ScalarRecord = Readonly<{
  kind: BaseRecord['kind'];
  origin: Vec;
  x: Vec;
  y: Vec;
  z: Vec;
  radius?: Term;
  semiAngle?: Term;
  major?: Term;
  minor?: Term;
}>;

/** A record with the frame choice behind it: the candidate anchor and x direction on the base frame, −1 for none. */
export type FramedRecord = Readonly<{ record: ScalarRecord; anchor: number; x: number }>;

/**
 * A guard sink: a value that must stay above the margin of its source. A guard whose value is an angle in radians
 * passes `radius`, the base length (mm) at which the angle moves a point: its margin is then the angle that moves such
 * a point by the source's margin, and never less than the source's margin (D30). Cosine guards (an axis keeping its
 * side, a finder's direction that stays another) are dimensionless and take the source's margin as it stands.
 */
// oxlint-disable-next-line max-params -- a name, a value, its source and, for an angle, its radius.
export type GuardSink = (name: string, value: Term, source: 'rule' | 'topology' | 'solve', radius?: number) => void;

/** What a surface's frame is on every face whose record has the same axes. */
type Turn = {
  /** The candidate x direction on the base x axis, or −1. */
  readonly x: number;
  readonly sign: number;
  readonly unit: Vec;
  readonly z: Vec;
  /** What keeps the axis on its side of the base z, when a slot moves it. */
  readonly side: Term | undefined;
  frame?: Pick<ScalarRecord, 'x' | 'y' | 'z'>;
};

/**
 * Turns rule surfaces into records with the free parts of their frame taken as the kernel took them at the base.
 *
 * A build has few orientations and many faces, so what depends only on a surface and an orientation is kept. The
 * tape already holds those instructions, and asking for them again would emit nothing: the program is the same,
 * in content and in order.
 * @param math - The arithmetic.
 * @returns For one face, its record of any surface; `guarded` receives the guards that keep base-time decisions
 * valid, under a label, and is left out for a candidate.
 */
export function createRecorder(
  math: Arithmetic,
): (
  base: BaseRecord,
) => (surface: RuleSurface, guarded?: Readonly<{ guard: GuardSink; label: string }>) => FramedRecord {
  const { vunit, vsub, vmul, vdot, vcross, vadd, kv, mul, add, atan } = math;
  const kept = new Map<
    RuleSurface,
    Readonly<{
      anchors: ReadonlyArray<Readonly<{ own: Vec; point: Vec3; within: number }>>;
      directions: readonly Vec3[];
      turns: Map<string, Turn>;
    }>
  >();
  const keep = (surface: RuleSurface) => {
    const { shape } = surface;
    return {
      anchors: ['c' in shape ? shape.c : shape.p, ...surface.anchors].map((own) => {
        const point = valuesOf(own);
        return { own, point, within: 1e-9 * (1 + length3(point)) };
      }),
      // A direction of no length divides to NaN, which is near nothing.
      directions: surface.xdirs.map((direction): Vec3 => {
        const d = valuesOf(direction);
        const length = length3(d);
        return [d[0] / length, d[1] / length, d[2] / length];
      }),
      turns: new Map<string, Turn>(),
    };
  };
  const turnOf = ({ shape, xdirs }: RuleSurface, directions: readonly Vec3[], base: BaseRecord): Turn => {
    const x = xdirs.findIndex((_, index) => isNear(directions[index]!, base.x, 1e-12));
    if (shape.kind === 'sphere') {
      const z = kv(base.z);
      return { x, sign: 1, unit: z, z, side: undefined };
    }
    const unit = vunit(shape.kind === 'plane' ? shape.n : shape.a);
    const d = vdot(unit, kv(base.z));
    const sign = Math.sign(d.v) || 1;
    // A cone's axis is held by its other guards, but where its x is the kernel's own, which the axis must not come to.
    const side = (shape.kind !== 'cone' || x === -1) && math.tape.live(d) ? mul(d, sign) : undefined;
    return { x, sign, unit, z: vmul(unit, sign), side };
  };
  return (base) => {
    // As text, a zero loses its sign; the program keeps it.
    const orientation = [...base.x, ...base.y, ...base.z].map((v) => (Object.is(v, -0) ? '-0' : v)).join(' ');
    let from: Vec | undefined;
    return (surface, guarded) => {
      let known = kept.get(surface);
      if (!known) {
        known = keep(surface);
        kept.set(surface, known);
      }
      const { anchors, directions, turns } = known;
      let turn = turns.get(orientation);
      if (!turn) {
        turn = turnOf(surface, directions, base);
        turns.set(orientation, turn);
      }
      const { x, sign, unit, z, side } = turn;
      if (side && guarded) {
        guarded.guard(`${guarded.label}: axis keeps its side of the base frame`, side, 'topology');
      }
      const { shape } = surface;
      const anchor = anchors.findIndex(({ point, within }) => isNear(point, base.origin, within));
      let origin: Vec;
      if ('c' in shape) {
        origin = shape.c;
      } else if (anchor === -1) {
        from ??= kv(base.origin);
        const along = vmul(z, vdot(vsub(from, shape.p), z));
        origin = shape.kind === 'plane' ? vsub(from, along) : vadd(shape.p, along);
      } else {
        origin = anchors[anchor]!.own;
      }
      const h = shape.kind === 'cone' ? vdot(vsub(origin, shape.p), unit) : undefined;
      if (!turn.frame) {
        const x0 = x === -1 ? kv(base.x) : vunit(surface.xdirs[x]!);
        const across = vunit(vsub(x0, vmul(z, vdot(x0, z))));
        turn.frame = { x: across, y: vmul(vcross(z, across), handedness(base)), z };
      }
      const framed = { origin, ...turn.frame };
      const record = ((): ScalarRecord => {
        switch (shape.kind) {
          case 'plane': {
            return { kind: 'plane', ...framed };
          }
          case 'cone': {
            const radius = add(shape.r, mul(shape.slope, h!));
            return { kind: 'cone', ...framed, radius, semiAngle: atan(mul(shape.slope, sign)) };
          }
          case 'torus': {
            return { kind: 'torus', ...framed, major: shape.major, minor: shape.minor };
          }
          default: {
            return { kind: shape.kind, ...framed, radius: shape.r };
          }
        }
      })();
      return { record, anchor, x };
    };
  };
}

/**
 * What must stay zero of the angle of a point of a cone that is its apex at the base, where every angle is the same point.
 * Two zeros have an angle that stays; what rounding leaves of them in a cone that turns has any.
 * @param math - The arithmetic.
 * @param local - The point in the frame of the cone.
 * @param angle - Its angle round the axis.
 * @returns The angle from that of the base, or `undefined` for a point that is not the apex.
 */
export function apexAngle({ sub }: Arithmetic, [x, y]: Vec, angle: Term): Term | undefined {
  return Math.hypot(x.v, y.v) < 1e-7 ? sub(angle, angle.v) : undefined;
}

/**
 * The plain record of a scalar record.
 * @param r - The scalar record.
 * @returns The plain record.
 */
export function plainRecord(r: ScalarRecord): BaseRecord {
  return {
    kind: r.kind,
    origin: valuesOf(r.origin),
    x: valuesOf(r.x),
    y: valuesOf(r.y),
    z: valuesOf(r.z),
    radius: r.radius?.v ?? 0,
    semiAngle: r.semiAngle?.v ?? 0,
    major: r.major?.v ?? 0,
    minor: r.minor?.v ?? 0,
  };
}

/**
 * The record's words after the frame, in table order (face-table-v1.md § 6).
 * @param r - The record.
 * @returns Words 12 and 13 as they apply.
 */
export function recordTail(r: ScalarRecord): Term[] {
  switch (r.kind) {
    case 'plane': {
      return [];
    }
    case 'cylinder':
    case 'sphere': {
      return [r.radius!];
    }
    case 'cone': {
      return [r.radius!, r.semiAngle!];
    }
    case 'torus': {
      return [r.major!, r.minor!];
    }
  }
}

/**
 * Every float word of a record, in table order.
 * @param r - The record.
 * @returns Its words.
 */
export function recordWords(r: ScalarRecord): Term[] {
  return [...r.origin, ...r.x, ...r.y, ...r.z, ...recordTail(r)];
}

/**
 * The surface at signed distance `d` along a surface's normal (the radial direction for surfaces of revolution).
 * Anchors move with it.
 * @param math - The arithmetic.
 * @param surface - The surface.
 * @param d - The signed distance.
 * @param label - The new label.
 * @returns The offset surface.
 */
// oxlint-disable-next-line max-params -- the arithmetic, the surface, the distance and the new label.
export function offsetSurface(math: Arithmetic, surface: RuleSurface, d: Term, label: string): RuleSurface {
  const { vunit, vadd, vmul, add, div, mul, sqrt, neg } = math;
  const { shape, anchors } = surface;
  const offset = (moved: RuleShape, step?: Vec): RuleSurface => ({
    ...surface,
    family: 'shell',
    label,
    of: surface,
    bounds: undefined,
    shape: moved,
    anchors: step ? anchors.map((point) => vadd(point, step)) : anchors,
  });
  switch (shape.kind) {
    case 'plane': {
      const step = vmul(vunit(shape.n), d);
      return offset({ ...shape, p: vadd(shape.p, step) }, step);
    }
    case 'cylinder':
    case 'sphere': {
      return offset({ ...shape, r: add(shape.r, d) });
    }
    case 'cone': {
      const norm = sqrt(add(1, mul(shape.slope, shape.slope)));
      const step = vmul(vunit(shape.a), neg(div(mul(d, shape.slope), norm)));
      return offset({ ...shape, p: vadd(shape.p, step), r: add(shape.r, div(d, norm)) }, step);
    }
    case 'torus': {
      return offset({ ...shape, minor: add(shape.minor, d) });
    }
  }
}

/**
 * How far a direction that the kernel chose at the base is drawn from where the turns of its solid take it: no rule names
 * it, so the recorder keeps what it was but for what the axis takes of it.
 * @param math - The arithmetic.
 * @param spin - The turns.
 * @param direction - The direction at the base.
 * @param drawn - The direction of the record.
 * @returns Three numbers, zero for every slot value where the direction is drawn right.
 */
// oxlint-disable-next-line max-params -- the arithmetic, the turns and the direction as it was and as it is drawn.
export function turnedFrom(math: Arithmetic, spin: (d: Vec) => Vec, direction: Vec3, drawn: Vec): Vec {
  const { kv, vadd, vmul, vsub } = math;
  const images = (
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ] as const
  ).map((axis) => spin(kv(axis)));
  const [x, y, z] = images.map((image) => vmul(image, dot3(valuesOf(image), direction))) as [Vec, Vec, Vec];
  return vsub(vadd(vadd(x, y), z), drawn);
}

/** A line of a meridian half-plane: the points `(ρ, z) = point + t·direction`. */
export type MeridianLine = Readonly<{
  kind: 'line';
  point: readonly [Term, Term];
  direction: readonly [Term, Term];
}>;

/** A circle of a meridian half-plane. */
export type MeridianCircle = Readonly<{
  kind: 'circle';
  centre: readonly [Term, Term];
  radius: Term;
}>;

/** An axis: a point on it and a unit direction. */
export type Axis = Readonly<{ point: Vec; direction: Vec }>;

/**
 * The axis of a surface of revolution, or `undefined` for a plane.
 * @param math - The arithmetic.
 * @param shape - The surface.
 * @returns The axis.
 */
export function axisOf(math: Arithmetic, shape: RuleShape): Axis | undefined {
  switch (shape.kind) {
    case 'plane': {
      return undefined;
    }
    case 'sphere': {
      return undefined;
    }
    case 'torus': {
      return { point: shape.c, direction: math.vunit(shape.a) };
    }
    default: {
      return { point: shape.p, direction: math.vunit(shape.a) };
    }
  }
}

/**
 * Whether a surface is a surface of revolution about `axis` at the base (a plane: its normal is the axis; a sphere:
 * its centre is on it).
 * @param math - The arithmetic.
 * @param shape - The surface.
 * @param axis - The axis.
 * @returns `true` when it is.
 */
export function revolvesAbout(math: Arithmetic, shape: RuleShape, axis: Axis): boolean {
  const a = valuesOf(axis.direction);
  const point = valuesOf(axis.point);
  const onAxis = (q: Vec3): boolean => {
    const d: Vec3 = [q[0] - point[0], q[1] - point[1], q[2] - point[2]];
    const along = dot3(d, a);
    return length3([d[0] - along * a[0], d[1] - along * a[1], d[2] - along * a[2]]) < 1e-9 * (1 + length3(point));
  };
  if (shape.kind === 'plane') {
    return isAlong(valuesOf(math.vunit(shape.n)), a);
  }
  if (shape.kind === 'sphere') {
    return onAxis(valuesOf(shape.c));
  }
  const own = axisOf(math, shape)!;
  return isAlong(valuesOf(own.direction), a) && onAxis(valuesOf(own.point));
}

/**
 * The meridian of a surface of revolution about `axis`, in `(ρ, z)` with `z` measured along the axis from its point.
 * Call only when {@link revolvesAbout} holds.
 * @param math - The arithmetic.
 * @param shape - The surface.
 * @param axis - The common axis.
 * @returns A meridian line or circle.
 */
export function meridianIn(math: Arithmetic, shape: RuleShape, axis: Axis): MeridianLine | MeridianCircle {
  const { vdot, vsub, vunit, term, mul } = math;
  const z = (q: Vec): Term => vdot(vsub(q, axis.point), axis.direction);
  switch (shape.kind) {
    case 'plane': {
      return {
        kind: 'line',
        point: [term(0), z(shape.p)],
        direction: [term(1), term(0)],
      };
    }
    case 'cylinder': {
      return {
        kind: 'line',
        point: [shape.r, z(shape.p)],
        direction: [term(0), term(1)],
      };
    }
    case 'cone': {
      const sign = Math.sign(vdot(vunit(shape.a), axis.direction).v) || 1;
      return {
        kind: 'line',
        point: [shape.r, z(shape.p)],
        direction: [mul(shape.slope, sign), term(1)],
      };
    }
    case 'torus': {
      return {
        kind: 'circle',
        centre: [shape.major, z(shape.c)],
        radius: shape.minor,
      };
    }
    case 'sphere': {
      return { kind: 'circle', centre: [term(0), z(shape.c)], radius: shape.r };
    }
  }
}

/**
 * What is zero while two rule surfaces are one surface.
 * @param math - The arithmetic.
 * @param f - A surface.
 * @param g - Another.
 * @returns The values, or undefined for two of different kinds.
 */
export function shapeDifferences(math: Arithmetic, f: RuleShape, g: RuleShape): Term[] | undefined {
  const { sub, mul, vsub, vmul, vdot, vcross, vunit, add } = math;
  /** Of two axes, and of what is between them across the first. */
  const axes = (p: Readonly<{ p: Vec; a: Vec }>, q: Readonly<{ p: Vec; a: Vec }>) => {
    const [a, b] = [vunit(p.a), vunit(q.a)];
    const offset = vsub(q.p, p.p);
    const along = vdot(offset, a);
    return { along, sign: Math.sign(vdot(a, b).v) || 1, apart: [...vcross(a, b), ...vsub(offset, vmul(a, along))] };
  };
  if (f.kind === 'plane' && g.kind === 'plane') {
    const n = vunit(f.n);
    return [...vcross(n, vunit(g.n)), vdot(vsub(g.p, f.p), n)];
  }
  if (f.kind === 'sphere' && g.kind === 'sphere') {
    return [...vsub(g.c, f.c), sub(g.r, f.r)];
  }
  if (f.kind === 'torus' && g.kind === 'torus') {
    return [...vcross(vunit(f.a), vunit(g.a)), ...vsub(g.c, f.c), sub(g.major, f.major), sub(g.minor, f.minor)];
  }
  if (f.kind === 'cylinder' && g.kind === 'cylinder') {
    return [...axes(f, g).apart, sub(g.r, f.r)];
  }
  if (f.kind === 'cone' && g.kind === 'cone') {
    const { along, sign, apart } = axes(f, g);
    return [...apart, sub(g.r, add(f.r, mul(f.slope, along))), sub(mul(g.slope, sign), f.slope)];
  }
  return undefined;
}

/**
 * Whether two flat faces on one plane may have a region in common at the base, by the boxes around them.
 * @param f - Points one of them is in the hull of; undefined when nothing is known of it.
 * @param g - The same of the other.
 * @param frame - Two unit vectors along the plane, across one another.
 * @returns `false` only when they have none.
 */
export function mayOverlap(
  f: readonly Vec3[] | undefined,
  g: readonly Vec3[] | undefined,
  frame: readonly [Vec3, Vec3],
): boolean {
  if (!f || !g) {
    return true;
  }
  return frame.every((axis) => {
    const [a, b] = [f, g].map((points) => points.map((point) => dot3(point, axis))) as [number[], number[]];
    return Math.min(Math.max(...a), Math.max(...b)) - Math.max(Math.min(...a), Math.min(...b)) > 1e-7;
  });
}

/**
 * Whether a flat face reaches past others on its plane at the base, by the boxes around them.
 * @param f - Points the face touches every side of the box of.
 * @param others - For each of the others, points it is in the hull of; undefined when nothing is known of it.
 * @param frame - Two unit vectors along the plane, across one another.
 * @returns `true` only when the others alone cannot make the face.
 */
export function reachesPast(
  f: readonly Vec3[],
  others: ReadonlyArray<readonly Vec3[] | undefined>,
  frame: readonly [Vec3, Vec3],
): boolean {
  const known = others.filter((points) => points !== undefined);
  return (
    known.length === others.length &&
    frame.some((axis) => {
      const [own, all] = [f, known.flat()].map((points) => points.map((q) => dot3(q, axis)));
      return Math.max(...own!) > Math.max(...all!) + 1e-3 || Math.min(...own!) < Math.min(...all!) - 1e-3;
    })
  );
}
