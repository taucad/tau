/**
 * Rule surfaces over the tape and the records they become. A rule fixes the geometry of a surface; the parts of a
 * record's frame the geometry leaves free (where the origin sits, the turn of `x`, the sign of the axis) follow what
 * the kernel did at the base, from candidate anchors and directions the rule offers (frame conventions).
 */
import { handedness } from '#base.js';
import type { BaseRecord } from '#base.js';
import { distance3, dot3, length3, valuesOf } from '#tape.js';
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

/** A surface a rule family proposes. */
export type RuleSurface = Readonly<{
  family: LiftFamilyName;
  label: string;
  /** False for a candidate that exists only if the kernel's table has it (an offset side, a fillet's centre). */
  definite: boolean;
  shape: RuleShape;
  /** Candidate frame origins: points the kernel may put the record's origin on. */
  anchors: readonly Vec[];
  /** Candidate frame x directions. */
  xdirs: readonly Vec[];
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

/** Which candidate anchor and x direction the kernel used at the base; −1 for projection of the base frame. */
export type FrameChoice = Readonly<{ anchor: number; x: number }>;

/**
 * A guard sink: a value that must stay above the margin of its source. A guard whose value is an angle in radians
 * passes `radius`, the base length (mm) at which the angle moves a point: its margin is then the angle that moves such
 * a point by the source's margin, and never less than the source's margin (D30). Cosine guards (an axis keeping its
 * side, a finder's `1 − |cos|`) are dimensionless and take the source's margin as it stands.
 */
// oxlint-disable-next-line max-params -- a name, a value, its source and, for an angle, its radius.
export type GuardSink = (name: string, value: Term, source: 'rule' | 'topology' | 'solve', radius?: number) => void;

/**
 * The frame choice at the base: the first candidate anchor on the base origin and the first candidate direction on
 * the base x axis.
 * @param surface - The rule surface.
 * @param base - The kernel's record.
 * @returns The choice.
 */
export function chooseFrame(surface: RuleSurface, base: BaseRecord): FrameChoice {
  const { shape } = surface;
  const own = shape.kind === 'torus' || shape.kind === 'sphere' ? shape.c : shape.p;
  const anchors = [own, ...surface.anchors].map((point) => valuesOf(point));
  const anchor = anchors.findIndex((point) => distance3(point, base.origin) < 1e-9 * (1 + length3(point)));
  const x = surface.xdirs.findIndex((direction) => {
    const d = valuesOf(direction);
    const length = length3(d);
    return length > 0 && distance3([d[0] / length, d[1] / length, d[2] / length], base.x) < 1e-12;
  });
  return { anchor, x };
}

/**
 * The record of a rule surface, with the free parts of its frame taken as the kernel took them at the base.
 * @param math - The arithmetic.
 * @param surface - The rule surface.
 * @param base - The kernel's record of the face.
 * @param choice - The frame choice read at the base.
 * @param guard - Receives the guards that keep base-time decisions valid.
 * @param label - A name for guards.
 * @returns The record.
 */
// oxlint-disable-next-line max-params -- one record conversion, every input distinct.
export function toRecord(
  math: Arithmetic,
  surface: RuleSurface,
  base: BaseRecord,
  choice: FrameChoice,
  guard: GuardSink,
  label: string,
): ScalarRecord {
  const { vunit, vsub, vmul, vdot, vcross, vadd, kv, mul, add, atan } = math;
  const { shape } = surface;
  const hand = handedness(base);
  const anchorPoint = (own: Vec): Vec | undefined =>
    choice.anchor === 0 ? own : choice.anchor > 0 ? surface.anchors[choice.anchor - 1] : undefined;
  const frameAbout = (origin: Vec, z: Vec): Pick<ScalarRecord, 'origin' | 'x' | 'y' | 'z'> => {
    const x0 = choice.x >= 0 ? vunit(surface.xdirs[choice.x]!) : kv(base.x);
    const x = vunit(vsub(x0, vmul(z, vdot(x0, z))));
    return { origin, x, y: vmul(vcross(z, x), hand), z };
  };
  const signed = (axis: Vec): Vec => {
    const unit = vunit(axis);
    const d = vdot(unit, kv(base.z));
    const sign = Math.sign(d.v) || 1;
    if (math.tape.live(d)) {
      guard(`${label}: axis keeps its side of the base frame`, mul(d, sign), 'topology');
    }
    return vmul(unit, sign);
  };
  const along = (p: Vec, z: Vec): Vec => vadd(p, vmul(z, vdot(vsub(kv(base.origin), p), z)));
  switch (shape.kind) {
    case 'plane': {
      const z = signed(shape.n);
      const origin = anchorPoint(shape.p) ?? vsub(kv(base.origin), vmul(z, vdot(vsub(kv(base.origin), shape.p), z)));
      return { kind: 'plane', ...frameAbout(origin, z) };
    }
    case 'cylinder': {
      const z = signed(shape.a);
      const origin = anchorPoint(shape.p) ?? along(shape.p, z);
      return { kind: 'cylinder', ...frameAbout(origin, z), radius: shape.r };
    }
    case 'cone': {
      const unit = vunit(shape.a);
      const d = vdot(unit, kv(base.z));
      const sign = Math.sign(d.v) || 1;
      const z = vmul(unit, sign);
      const origin = anchorPoint(shape.p) ?? along(shape.p, z);
      const h = vdot(vsub(origin, shape.p), unit);
      return {
        kind: 'cone',
        ...frameAbout(origin, z),
        radius: add(shape.r, mul(shape.slope, h)),
        semiAngle: atan(mul(shape.slope, sign)),
      };
    }
    case 'torus': {
      const z = signed(shape.a);
      return {
        kind: 'torus',
        ...frameAbout(shape.c, z),
        major: shape.major,
        minor: shape.minor,
      };
    }
    case 'sphere': {
      return {
        kind: 'sphere',
        ...frameAbout(shape.c, kv(base.z)),
        radius: shape.r,
      };
    }
  }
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
 * @returns The offset surface, a candidate (not definite).
 */
// oxlint-disable-next-line max-params -- the arithmetic, the surface, the distance and the new label.
export function offsetSurface(math: Arithmetic, surface: RuleSurface, d: Term, label: string): RuleSurface {
  const { vunit, vadd, vmul, add, div, mul, sqrt, neg } = math;
  const { shape } = surface;
  const base: Pick<RuleSurface, 'family' | 'label' | 'definite' | 'xdirs'> = {
    family: 'shell',
    label,
    definite: false,
    xdirs: surface.xdirs,
  };
  switch (shape.kind) {
    case 'plane': {
      const step = vmul(vunit(shape.n), d);
      return {
        ...base,
        shape: { kind: 'plane', p: vadd(shape.p, step), n: shape.n },
        anchors: surface.anchors.map((point) => vadd(point, step)),
      };
    }
    case 'cylinder': {
      return {
        ...base,
        shape: { ...shape, r: add(shape.r, d) },
        anchors: surface.anchors,
      };
    }
    case 'cone': {
      const norm = sqrt(add(1, mul(shape.slope, shape.slope)));
      const shift = vmul(vunit(shape.a), neg(div(mul(d, shape.slope), norm)));
      return {
        ...base,
        shape: {
          ...shape,
          p: vadd(shape.p, shift),
          r: add(shape.r, div(d, norm)),
        },
        anchors: surface.anchors.map((point) => vadd(point, shift)),
      };
    }
    case 'sphere': {
      return {
        ...base,
        shape: { ...shape, r: add(shape.r, d) },
        anchors: surface.anchors,
      };
    }
    case 'torus': {
      return {
        ...base,
        shape: { ...shape, minor: add(shape.minor, d) },
        anchors: surface.anchors,
      };
    }
  }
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
    const n = valuesOf(math.vunit(shape.n));
    return Math.abs(Math.abs(dot3(n, a)) - 1) < 1e-12;
  }
  if (shape.kind === 'sphere') {
    return onAxis(valuesOf(shape.c));
  }
  const own = axisOf(math, shape)!;
  return Math.abs(Math.abs(dot3(valuesOf(own.direction), a)) - 1) < 1e-12 && onAxis(valuesOf(own.point));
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
