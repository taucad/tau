/**
 * Finder-clause guards (G2 ruling 9, D27; parametric-v0.md § 6). For a finder whose selection an operation consumed,
 * every candidate element of the operand and every atomic clause gets a guard that holds the clause's truth value by
 * the margin, so the selection cannot change while the guards pass. A finder whose candidates or clauses the rules
 * cannot express is not certified, and the parameters that feed it or consume its selection are at most
 * `first-order` with `no-guard` (detail `finder:<operation>`).
 */
import { createLowering, isLiftExpression, pointersOf } from '#expression.js';
import type { SlotResolver } from '#expression.js';
import { arithmetic } from '#tape.js';
import type { Term, Tape, Vec, Vec3 } from '#tape.js';
import { numbersOf, planeNormal } from '#rules/interpret.js';
import type { FinderUse, LiftMark } from '#rules/interpret.js';
import { axisOf, meridianIn, revolvesAbout } from '#surfaces.js';
import type { Axis, MeridianCircle, MeridianLine, RuleSurface } from '#surfaces.js';
import type { LiftInput } from '#types.js';

/**
 * The distance below which a finder clause holds, in mm (or in the sine of an angle for directions).
 */
export const finderClauseTolerance = 1e-6;

type Atom = Readonly<{ value: Term; kind: 'eq' | 'le' }>;
type Element =
  | Readonly<{ kind: 'face'; surface: RuleSurface }>
  | Readonly<{
      kind: 'circle';
      centre: Vec;
      axis: Vec;
      radius: Term;
      label: string;
      /** For an edge at one of two roots: the discriminant, above zero while the edge exists. */
      exists?: Term;
    }>;

const axisNames: ReadonlyMap<string, Vec3> = new Map<string, Vec3>([
  ['X', [1, 0, 0]],
  ['Y', [0, 1, 0]],
  ['Z', [0, 0, 1]],
]);

class Uncertified extends Error {}

/** Guards and marks produced for the finders of a build. */
export type FinderGuards = Readonly<{
  guards: ReadonlyArray<Readonly<{ name: string; value: Term }>>;
  marks: readonly LiftMark[];
  /** Finders certified by a complete guard set. */
  certified: number;
}>;

/** What `guardFinders` reads. */
export type FinderContext = Readonly<{
  tape: Tape;
  input: LiftInput;
  resolve: SlotResolver;
  finders: readonly FinderUse[];
  /** Whether a candidate surface of an operand exists (definite, or matched in the table). */
  exists: (surface: RuleSurface) => boolean;
  /** Whether a value is zero for every slot value, not only at the base. */
  identical: (value: Term) => boolean;
}>;

/**
 * Guard every finder whose selection an operation consumed.
 * @param context - The tape, the input, the slot resolver, the finders and the existence and identity tests.
 * @returns The guards and the marks of uncertified finders.
 */
// oxlint-disable-next-line max-lines-per-function -- clause semantics in one place.
export function* guardFinders(context: FinderContext): Generator<undefined, FinderGuards> {
  const { tape, input, resolve, finders, exists, identical } = context;
  const math = arithmetic(tape);
  const { term, sub, mul, abs, max, vdot, vunit, vadd, vmul, kv, sqrt, add, div, neg } = math;
  const lower = createLowering(math, resolve);
  const guards: Array<{ name: string; value: Term }> = [];
  const marks: LiftMark[] = [];
  let certified = 0;

  const scalar = (value: unknown): Term => {
    if (!isLiftExpression(value)) {
      throw new Uncertified('a clause argument that is not a number');
    }
    return lower(value);
  };
  const vector = (value: unknown): Vec => {
    if (typeof value === 'string') {
      const axis = axisNames.get(value);
      if (axis) {
        return kv(axis);
      }
    }
    if (!Array.isArray(value) || value.length < 3) {
      throw new Uncertified('a direction or point the rules cannot read');
    }
    return [scalar(value[0]), scalar(value[1]), scalar(value[2])];
  };
  const planeOf = (value: unknown): Vec => {
    const normal = planeNormal(value);
    if (!normal) {
      throw new Uncertified(`plane ${String(value)} has no clause rule`);
    }
    return kv(normal);
  };
  // 1 − |cos| between two unit vectors: 0 when parallel.
  const parallel = (a: Vec, b: Vec): Term => sub(1, abs(vdot(vunit(a), vunit(b))));

  const edgesOf = (surfaces: readonly RuleSurface[]): Element[] => {
    const axis = surfaces
      .map((surface) => axisOf(math, surface.shape))
      .find((item): item is Axis => item !== undefined);
    if (!axis || !surfaces.every((surface) => revolvesAbout(math, surface.shape, axis))) {
      throw new Uncertified('edge candidates are written for solids of revolution only');
    }
    const meridians = surfaces.map((surface) => ({
      surface,
      meridian: meridianIn(math, surface.shape, axis),
    }));
    const out: Element[] = [];
    type P = readonly [Term, Term];
    // oxlint-disable-next-line max-params -- a circle edge: radius, height, label and its existence.
    const circle = (rho: Term, z: Term, label: string, exists?: Term): void => {
      if (rho.v > 1e-9) {
        out.push({
          kind: 'circle',
          centre: vadd(axis.point, vmul(axis.direction, z)),
          axis: axis.direction,
          radius: rho,
          label,
          ...(exists ? { exists } : {}),
        });
      }
    };
    const lineLine = (a: MeridianLine, b: MeridianLine, label: string): void => {
      const across = sub(mul(a.direction[0], b.direction[1]), mul(a.direction[1], b.direction[0]));
      if (Math.abs(across.v) < 1e-12) {
        return;
      }
      const d0 = sub(b.point[0], a.point[0]);
      const d1 = sub(b.point[1], a.point[1]);
      const t = div(sub(mul(d0, b.direction[1]), mul(d1, b.direction[0])), across);
      circle(add(a.point[0], mul(a.direction[0], t)), add(a.point[1], mul(a.direction[1], t)), label);
    };
    const lineCircle = (a: MeridianLine, c: MeridianCircle, label: string): void => {
      const w0 = sub(a.point[0], c.centre[0]);
      const w1 = sub(a.point[1], c.centre[1]);
      const qa = add(mul(a.direction[0], a.direction[0]), mul(a.direction[1], a.direction[1]));
      const qb = mul(add(mul(w0, a.direction[0]), mul(w1, a.direction[1])), 2);
      const qc = sub(add(mul(w0, w0), mul(w1, w1)), mul(c.radius, c.radius));
      const disc = sub(mul(qb, qb), mul(mul(qa, qc), 4));
      const scale = qb.v * qb.v + 1;
      const at = (t: Term, exists?: Term): void => {
        circle(add(a.point[0], mul(a.direction[0], t)), add(a.point[1], mul(a.direction[1], t)), label, exists);
      };
      if (Math.abs(disc.v) < 1e-9 * scale) {
        at(div(neg(qb), mul(qa, 2)));
      } else if (disc.v > 0) {
        // Clamped, so an intersection that ceases to exist leaves no NaN: its guard then passes on `exists`.
        const root = sqrt(max(disc, term(0)));
        at(div(sub(neg(qb), root), mul(qa, 2)), disc);
        at(div(add(neg(qb), root), mul(qa, 2)), disc);
      }
    };
    const circleCircle = (a: MeridianCircle, b: MeridianCircle, label: string): void => {
      const d0 = sub(b.centre[0], a.centre[0]);
      const d1 = sub(b.centre[1], a.centre[1]);
      const dd = add(mul(d0, d0), mul(d1, d1));
      if (dd.v < 1e-18) {
        return;
      }
      const ra = mul(a.radius, a.radius);
      // Distance from a's centre along the line of centres, over that line's length: (ra − rb + dd) / 2dd.
      const along = div(add(sub(ra, mul(b.radius, b.radius)), dd), mul(dd, 2));
      const h2 = sub(div(ra, dd), mul(along, along));
      const scale = ra.v / dd.v + 1;
      const foot: P = [add(a.centre[0], mul(d0, along)), add(a.centre[1], mul(d1, along))];
      if (Math.abs(h2.v) < 1e-12 * scale) {
        circle(foot[0], foot[1], label);
      } else if (h2.v > 0) {
        const h = sqrt(max(h2, term(0)));
        circle(sub(foot[0], mul(d1, h)), add(foot[1], mul(d0, h)), label, h2);
        circle(add(foot[0], mul(d1, h)), sub(foot[1], mul(d0, h)), label, h2);
      }
    };
    for (let i = 0; i < meridians.length; i += 1) {
      for (let j = i + 1; j < meridians.length; j += 1) {
        const a = meridians[i]!;
        const b = meridians[j]!;
        const label = `${a.surface.label} / ${b.surface.label}`;
        if (a.meridian.kind === 'line' && b.meridian.kind === 'line') {
          lineLine(a.meridian, b.meridian, label);
        } else if (a.meridian.kind === 'line' && b.meridian.kind === 'circle') {
          lineCircle(a.meridian, b.meridian, label);
        } else if (a.meridian.kind === 'circle' && b.meridian.kind === 'line') {
          lineCircle(b.meridian, a.meridian, label);
        } else if (a.meridian.kind === 'circle' && b.meridian.kind === 'circle') {
          circleCircle(a.meridian, b.meridian, label);
        }
      }
    }
    return out;
  };

  /**
   * Replicad's `inBox` keeps an element whose distance to the solid box is under its tolerance: it touches the box,
   * and need not lie inside it. For a circle about a coordinate axis, in the plane `h` of that axis, the distance is
   * √(dₕ² + d²): dₕ how far `h` is outside the box's range on the axis, and d the planar distance from the circle to
   * the box's cross-section, which is `dmin − r` when the circle is inside the cross-section's nearest point, `r −
   * dmax` when it is outside its farthest corner and 0 between. The three atoms are signed (negative inside), so
   * "keeps" holds the distance at 0 by the margin and "stays outside" holds one of them above it. Other circles are
   * not certified.
   */
  const touchesBox = (element: Extract<Element, { kind: 'circle' }>, a: Vec, b: Vec): Atom[] => {
    const axisIndex = [0, 1, 2].find((k) => {
      const d = element.axis;
      return (
        !tape.live(d[0]) &&
        !tape.live(d[1]) &&
        !tape.live(d[2]) &&
        Math.abs(Math.abs(d[k]!.v) - Math.hypot(d[0].v, d[1].v, d[2].v)) < 1e-12
      );
    });
    if (axisIndex === undefined) {
      throw new Uncertified('edges.inBox is written for circles about a coordinate axis only');
    }
    const [i, j] = [0, 1, 2].filter((k) => k !== axisIndex) as [number, number];
    const low = (k: number): Term => math.min(a[k]!, b[k]!);
    const high = (k: number): Term => max(a[k]!, b[k]!);
    const c = element.centre;
    // Along the axis: positive outside the box's range.
    const height = max(sub(low(axisIndex), c[axisIndex]!), sub(c[axisIndex]!, high(axisIndex)));
    // In the plane: the nearest and farthest points of the cross-section from the circle's centre.
    const outside = (k: number): Term => max(max(sub(low(k), c[k]!), sub(c[k]!, high(k))), term(0));
    const far = (k: number): Term => max(abs(sub(c[k]!, low(k))), abs(sub(c[k]!, high(k))));
    const nearest = math.hypot(outside(i), outside(j));
    const farthest = math.hypot(far(i), far(j));
    const radius = abs(element.radius);
    return [
      { value: height, kind: 'le' },
      { value: sub(nearest, radius), kind: 'le' },
      { value: sub(radius, farthest), kind: 'le' },
    ];
  };

  /** Atoms of one clause on one element: the clause holds when every atom holds. */
  const atoms = (rule: string, args: readonly unknown[], element: Element): Atom[] => {
    const name = rule.slice(rule.indexOf('.') + 1);
    if (element.kind === 'face') {
      const { shape } = element.surface;
      if (name === 'inBox' || name === 'ofLength') {
        throw new Uncertified(`faces.${name} is not written for faces`);
      }
      if (shape.kind !== 'plane') {
        // A curved face is never in a plane, in a direction or parallel to a plane: false by its kind.
        return [{ value: term(1), kind: 'eq' }];
      }
      if (name === 'inPlane') {
        const normal = planeOf(args[0]);
        const offset = args[1] === undefined ? term(0) : scalar(args[1]);
        return [
          { value: parallel(shape.n, normal), kind: 'eq' },
          { value: sub(vdot(shape.p, normal), offset), kind: 'eq' },
        ];
      }
      if (name === 'inDirection') {
        return [{ value: parallel(shape.n, vector(args[0])), kind: 'eq' }];
      }
      if (name === 'parallelTo') {
        return [{ value: parallel(shape.n, planeOf(args[0])), kind: 'eq' }];
      }
      throw new Uncertified(`faces.${name} has no clause rule`);
    }
    if (name === 'inPlane') {
      const normal = planeOf(args[0]);
      const offset = args[1] === undefined ? term(0) : scalar(args[1]);
      return [
        { value: parallel(element.axis, normal), kind: 'eq' },
        { value: sub(vdot(element.centre, normal), offset), kind: 'eq' },
      ];
    }
    if (name === 'parallelTo') {
      return [{ value: parallel(element.axis, planeOf(args[0])), kind: 'eq' }];
    }
    if (name === 'inDirection') {
      // A circle has no single direction: false by its kind.
      return [{ value: term(1), kind: 'eq' }];
    }
    if (name === 'ofLength') {
      return [
        {
          value: sub(mul(element.radius, 2 * Math.PI), scalar(args[0])),
          kind: 'eq',
        },
      ];
    }
    if (name === 'inBox') {
      return touchesBox(element, vector(args[0]), vector(args[1]));
    }
    throw new Uncertified(`edges.${name} has no clause rule`);
  };

  for (const use of finders) {
    const label = `finder:${use.operation}`;
    const consumed: Term[] = [...use.consumes];
    const pointers = new Set<string>();
    for (const clause of use.clauses) {
      pointersOf(clause.args, input, pointers);
    }
    try {
      const candidates = use.operand.surfaces.filter((surface) => exists(surface));
      const elements: Element[] =
        use.elements === 'faces' ? candidates.map((surface) => ({ kind: 'face', surface })) : edgesOf(candidates);
      const pending: Array<{ name: string; value: Term }> = [];
      for (const element of elements) {
        yield;
        const elementLabel = element.kind === 'face' ? element.surface.label : `edge ${element.label}`;
        for (const clause of use.clauses) {
          const list = atoms(clause.rule, clause.args, element);
          const violation = (atom: Atom): Term =>
            atom.kind === 'eq' ? sub(abs(atom.value), finderClauseTolerance) : sub(atom.value, finderClauseTolerance);
          const holds = list.every((atom) => violation(atom).v <= 0);
          if (holds) {
            for (const atom of list) {
              const v = violation(atom);
              if (!tape.live(v)) {
                continue;
              }
              if (atom.kind === 'eq' && identical(atom.value)) {
                // Zero for every slot value (the cap at `height` in the plane at `height`): no guard is needed.
                continue;
              }
              if (atom.kind === 'eq') {
                // An equality that holds only at the base: a coincidence the parameter breaks.
                consumed.push(v);
                marks.push({
                  values: [v],
                  pointers: [],
                  reason: 'equality',
                  detail: `${label}: ${elementLabel} ${clause.rule}`,
                });
              } else {
                pending.push({
                  name: `${label}: ${elementLabel} keeps ${clause.rule}`,
                  value: neg(v),
                });
              }
            }
          } else {
            let worst = violation(list[0]!);
            for (const atom of list.slice(1)) {
              worst = max(worst, violation(atom));
            }
            if (element.kind === 'circle' && element.exists) {
              // Outside the clause, or no longer an edge at all.
              worst = max(worst, neg(element.exists));
            }
            if (tape.live(worst)) {
              pending.push({
                name: `${label}: ${elementLabel} stays outside ${clause.rule}`,
                value: worst,
              });
            }
          }
        }
      }
      guards.push(...pending);
      certified += 1;
    } catch (error) {
      if (!(error instanceof Uncertified)) {
        throw error;
      }
      // The candidates' own numbers decide the selection as much as the clause arguments do (D27 as amended): every
      // slot that moves the operand is at most first-order.
      marks.push({
        values: [...consumed, ...numbersOf(use.operand)],
        pointers: [...pointers],
        reason: 'no-guard',
        detail: `${label}: ${error.message}`,
      });
    }
  }
  return { guards, marks, certified };
}
