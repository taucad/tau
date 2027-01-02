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
import type { Arithmetic, Term, Tape, Vec, Vec2 } from '#tape.js';
import { axisNamed, numbersOf, planeNormal, quoted } from '#rules/interpret.js';
import type { Blended, FinderUse, LiftMark, Rim } from '#rules/interpret.js';
import { divisorRoom, trimOf, wallRoom } from '#room.js';
import { axisOf, meridianIn, revolvesAbout } from '#surfaces.js';
import type { Axis, MeridianCircle, MeridianLine, RuleSurface } from '#surfaces.js';
import type { LiftInput } from '#types.js';

/**
 * The distance below which a finder clause holds, in mm (or in the sine of an angle for directions).
 */
export const finderClauseTolerance = 1e-6;
/** Replicad's `inBox` does not find an edge that is all inside the box, but nearer than this (mm) to a side of it. */
export const insideDepth = 1e-3;

/** `off`: what says instead of `value` how far an atom that does not hold is from holding. */
type Atom = Readonly<{ value: Term; kind: 'eq' | 'le'; off?: Term }>;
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
      /** What its place is divided by, as the guard of a divisor: where its two walls line up, the edge is anywhere. */
      room?: Term;
    }>;

/** Raised for what no guard describes. */
export class Uncertified extends Error {}

/** What the arguments of a clause say, as numbers of the program. */
export type ClauseReader = Readonly<{
  scalar: (value: unknown) => Term;
  vector: (value: unknown) => Vec;
  /** The unit normal of a named plane. */
  planeOf: (value: unknown) => Vec;
}>;

/**
 * Read the arguments of clauses.
 * @param math - The arithmetic.
 * @param resolve - The slot of a parameter node.
 * @returns The readers; each raises `Uncertified` for what it cannot carry.
 */
export function clauseReader(math: Arithmetic, resolve: SlotResolver): ClauseReader {
  const lower = createLowering(math, resolve);
  const scalar = (value: unknown): Term => {
    if (!isLiftExpression(value)) {
      throw new Uncertified(`expected a number, got ${quoted(value)}`);
    }
    return lower(value);
  };
  return {
    scalar,
    vector(value) {
      if (typeof value === 'string') {
        const axis = axisNamed(value);
        if (axis.some(Boolean)) {
          return math.kv(axis);
        }
      }
      if (!Array.isArray(value) || value.length < 3) {
        throw new Uncertified(`expected a direction or a point, got ${quoted(value)}`);
      }
      return [scalar(value[0]), scalar(value[1]), scalar(value[2])];
    },
    planeOf(value) {
      const normal = planeNormal(value);
      if (!normal) {
        throw new Uncertified(`plane ${quoted(value)} has no clause rule`);
      }
      return math.kv(normal);
    },
  };
}

/** Guards and marks produced for the finders of a build. */
export type FinderGuards = Readonly<{
  guards: ReadonlyArray<Readonly<{ name: string; value: Term }>>;
  /** Values a clause has at its limit at the base: identities, or coincidences a parameter breaks. */
  coincidences: ReadonlyArray<Readonly<{ value: Term; detail: string }>>;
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
  /** The fillets of solids of revolution. */
  blended: ReadonlyArray<readonly Blended[]>;
  /** Whether a candidate surface of an operand exists (it needs no shell or fillet, or is matched in the table). */
  exists: (surface: RuleSurface) => boolean;
  /** The walls with an offset side in the table, by the operation that made it. */
  offset: ReadonlyMap<RuleSurface['offer'], ReadonlySet<RuleSurface | undefined>>;
}>;

/**
 * Guard every finder whose selection an operation consumed.
 * @param context - The tape, the input, the slot resolver, the finders and the existence test.
 * @returns The guards, the coincidences and the marks of uncertified finders.
 */
// oxlint-disable-next-line max-lines-per-function -- clause semantics in one place.
export function* guardFinders(context: FinderContext): Generator<undefined, FinderGuards> {
  const { tape, input, resolve, finders, blended, exists, offset } = context;
  const math = arithmetic(tape);
  const {
    term,
    sub,
    mul,
    abs,
    max,
    vdot,
    vunit,
    vcross,
    vlen,
    vadd,
    vmul,
    sqrt,
    add,
    div,
    neg,
    sub2,
    dot2,
    cross2,
    along2,
  } = math;
  const { scalar, vector, planeOf } = clauseReader(math, resolve);
  const guards: Array<{ name: string; value: Term }> = [];
  const coincidences: Array<{ value: Term; detail: string }> = [];
  const marks: LiftMark[] = [];
  let certified = 0;

  /**
   * That two directions are parallel: the sine between them, as the kernel asks (`atAngleWith`, 1e-6 radians). 1 − |cos|
   * is half its square, so at zero it does not see a small turn (`specs/lean/Held.lean`); it is only what keeps
   * directions apart that are not parallel, for it asks for more.
   */
  const parallel = (a: Vec, b: Vec): Atom => {
    const [u, v] = [vunit(a), vunit(b)];
    return { value: vlen(vcross(u, v)), kind: 'eq', off: sub(1, abs(vdot(u, v))) };
  };

  const edgesOf = (surfaces: readonly RuleSurface[]): Element[] => {
    const axis = surfaces
      .map((surface) => axisOf(math, surface.shape))
      .find((item): item is Axis => item !== undefined);
    if (!axis || !surfaces.every((surface) => revolvesAbout(math, surface.shape, axis))) {
      throw new Uncertified('a solid that is neither extruded nor turned about one axis has no rule for its edges');
    }
    const meridians = surfaces.map((surface) => ({
      surface,
      meridian: meridianIn(math, surface.shape, axis),
    }));
    const out: Element[] = [];
    /** A circle edge by its radius and height. */
    // oxlint-disable-next-line max-params -- its place, a label, whether it exists and what its place is divided by.
    const circle = ([rho, z]: Vec2, label: string, exists?: Term, room?: Term): void => {
      if (rho.v > 1e-9) {
        out.push({
          kind: 'circle',
          centre: vadd(axis.point, vmul(axis.direction, z)),
          axis: axis.direction,
          radius: rho,
          label,
          ...(exists ? { exists } : {}),
          ...(room ? { room } : {}),
        });
      }
    };
    const lineLine = (a: MeridianLine, b: MeridianLine, label: string): void => {
      const across = cross2(a.direction, b.direction);
      if (Math.abs(across.v) >= 1e-12) {
        const t = div(cross2(sub2(b.point, a.point), b.direction), across);
        const sine = div(across, mul(math.hypot(...a.direction), math.hypot(...b.direction)));
        circle(along2(a.point, a.direction, t), label, undefined, divisorRoom(math, sine));
      }
    };
    const lineCircle = (a: MeridianLine, c: MeridianCircle, label: string): void => {
      const w = sub2(a.point, c.centre);
      const qa = dot2(a.direction, a.direction);
      const qb = mul(dot2(w, a.direction), 2);
      const qc = sub(dot2(w, w), mul(c.radius, c.radius));
      const disc = sub(mul(qb, qb), mul(mul(qa, qc), 4));
      const at = (t: Term, exists?: Term): void => {
        circle(along2(a.point, a.direction, t), label, exists);
      };
      if (Math.abs(disc.v) < 1e-9 * (qb.v * qb.v + 1)) {
        at(div(neg(qb), mul(qa, 2)));
      } else if (disc.v > 0) {
        // Clamped, so an intersection that ceases to exist leaves no NaN: its guard then passes on `exists`.
        const root = sqrt(max(disc, term(0)));
        at(div(sub(neg(qb), root), mul(qa, 2)), disc);
        at(div(add(neg(qb), root), mul(qa, 2)), disc);
      }
    };
    const circleCircle = (a: MeridianCircle, b: MeridianCircle, label: string): void => {
      const d = sub2(b.centre, a.centre);
      const dd = dot2(d, d);
      if (dd.v < 1e-18) {
        return;
      }
      const ra = mul(a.radius, a.radius);
      // Distance from a's centre along the line of centres, over that line's length: (ra − rb + dd) / 2dd.
      const along = div(add(sub(ra, mul(b.radius, b.radius)), dd), mul(dd, 2));
      const h2 = sub(div(ra, dd), mul(along, along));
      const foot = along2(a.centre, d, along);
      // Two circles are one where their centres and their radii are.
      const room = max(sqrt(dd), abs(sub(a.radius, b.radius)));
      if (Math.abs(h2.v) < 1e-12 * (ra.v / dd.v + 1)) {
        circle(foot, label, undefined, room);
      } else if (h2.v > 0) {
        const h = sqrt(max(h2, term(0)));
        circle([sub(foot[0], mul(d[1], h)), add(foot[1], mul(d[0], h))], label, h2, room);
        circle([add(foot[0], mul(d[1], h)), sub(foot[1], mul(d[0], h))], label, h2, room);
      }
    };
    for (let i = 0; i < meridians.length; i += 1) {
      for (let j = i + 1; j < meridians.length; j += 1) {
        const pair = [meridians[i]!, meridians[j]!];
        const label = pair.map(({ surface }) => surface.label).join(' / ');
        const [a, b] = pair.map(({ meridian }) => meridian) as [
          MeridianLine | MeridianCircle,
          MeridianLine | MeridianCircle,
        ];
        if (a.kind === 'line') {
          if (b.kind === 'line') {
            lineLine(a, b, label);
          } else {
            lineCircle(a, b, label);
          }
        } else if (b.kind === 'line') {
          lineCircle(b, a, label);
        } else {
          circleCircle(a, b, label);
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
        Math.hypot(...d.map(({ v }, at) => (at === k ? 0 : v))) < 1e-9
      );
    });
    if (axisIndex === undefined) {
      throw new Uncertified('edges.inBox has no rule for a circle about a slanted axis');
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
    const isFace = element.kind === 'face';
    // What a clause on directions reads: a plane, or the plane of a circle.
    const flat = isFace ? element.surface.shape : ({ kind: 'plane', n: element.axis, p: element.centre } as const);
    const isDirection = name === 'inDirection';
    if (isDirection || name === 'inPlane' || name === 'parallelTo') {
      if (flat.kind !== 'plane') {
        // A curved face is never in a plane, in a direction or parallel to a plane: false by its kind.
        return [{ value: term(1), kind: 'eq' }];
      }
      const other = isDirection ? vector(args[0]) : planeOf(args[0]);
      const turned = parallel(flat.n, other);
      const off = sub(vdot(flat.p, other), scalar(name === 'inPlane' ? (args[1] ?? 0) : 0));
      if (!isFace && (turned.value.v > finderClauseTolerance || (isDirection && tape.live(turned.value)))) {
        // The kernel reads the tangent of a circle at one point and the place of another: a plane that is not the
        // circle's own can hold both, unless it is clear of the whole circle.
        const clear = sub(abs(off), abs(element.radius));
        if (name !== 'inPlane' || clear.v <= finderClauseTolerance) {
          throw new Uncertified(`${rule} has no rule beside a circle, whose first point the kernel reads`);
        }
        return [{ value: clear, kind: 'le' }];
      }
      if (isDirection) {
        // No tangent of a circle is along its axis.
        return [{ value: term(1), kind: 'eq' }];
      }
      return name === 'inPlane' ? [turned, { value: off, kind: 'eq' }] : [turned];
    }
    if (!isFace && name === 'ofLength') {
      return [
        {
          value: sub(mul(element.radius, 2 * Math.PI), scalar(args[0])),
          kind: 'eq',
        },
      ];
    }
    if (!isFace && name === 'inBox') {
      return touchesBox(element, vector(args[0]), vector(args[1]));
    }
    throw new Uncertified(`${rule} has no rule on this solid`);
  };

  for (const use of finders) {
    const label = `finder:${use.operation}`;
    const pointers = new Set<string>();
    for (const clause of use.clauses) {
      pointersOf(clause.args, input, pointers);
    }
    try {
      if (use.refused !== undefined) {
        throw new Uncertified(use.refused);
      }
      const candidates = use.operand.surfaces.filter((surface) => exists(surface));
      const elements: Element[] =
        use.elements === 'faces' ? candidates.map((surface) => ({ kind: 'face', surface })) : edgesOf(candidates);
      const pending: Array<{ name: string; value: Term }> = [];
      let isFound = use.elements === 'edges';
      for (const element of elements) {
        yield;
        let isChosen = true;
        const elementLabel = element.kind === 'face' ? element.surface.label : `edge ${element.label}`;
        if (element.kind === 'circle' && element.room) {
          pending.push({ name: `${label}: the walls of ${elementLabel} keep apart`, value: element.room });
        }
        for (const clause of use.clauses) {
          const list = atoms(clause.rule, clause.args, element);
          const violation = (atom: Atom): Term =>
            atom.kind === 'eq' ? sub(abs(atom.value), finderClauseTolerance) : sub(atom.value, finderClauseTolerance);
          const holds = list.every((atom) => violation(atom).v <= 0);
          isChosen &&= holds;
          if (holds) {
            for (const { value } of list) {
              const detail = `${label}: ${elementLabel} keeps ${clause.rule}`;
              if (Math.abs(value.v) <= finderClauseTolerance) {
                // At its limit (the cap at `height` in the plane at `height`): an identity, or a coincidence.
                coincidences.push({ value, detail });
              } else {
                // In a box, and not on its side.
                pending.push({ name: detail, value: sub(-insideDepth, value) });
              }
            }
          } else {
            const outside = list.map(({ value, kind, off = value }) => violation({ value: off, kind }));
            let worst = outside[0]!;
            for (const value of outside.slice(1)) {
              worst = max(worst, value);
            }
            if (element.kind === 'circle' && element.exists) {
              // Outside the clause, or no longer an edge at all.
              worst = max(worst, neg(element.exists));
            }
            pending.push({ name: `${label}: ${elementLabel} stays outside ${clause.rule}`, value: worst });
          }
        }
        isFound ||= isChosen;
        if (element.kind === 'face' && !isChosen && !offset.get(use.offer)?.has(element.surface)) {
          // The kernel lost a side of the hollow, or all of it: nothing says from which shape on it is there.
          throw new Uncertified(`a shell that made no side of ${element.surface.label}`);
        }
      }
      if (!isFound) {
        // A shell that opens no face leaves the hollow alone.
        throw new Uncertified('a shell that opens no face');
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
        values: [...use.consumes, ...numbersOf(use.operand)],
        pointers: [...pointers],
        reason: 'no-guard',
        detail: `${label}: ${error.message}`,
      });
    }
  }
  /** Whether a fillet rounds a rim: it is an edge there, and every clause holds for it at the base. */
  const isRounded = ({ clauses }: Blended, { turn, ...circle }: Rim): boolean =>
    circle.radius.v > 1e-9 &&
    Math.abs(turn()[0].v) > 1e-9 &&
    clauses.every(({ rule, args }) =>
      atoms(rule, args, { kind: 'circle', label: '', ...circle }).every(
        ({ kind, value }) => (kind === 'eq' ? Math.abs(value.v) : value.v) <= finderClauseTolerance,
      ),
    );
  /**
   * Room for the last of some fillets of a solid of revolution. A face about the axis runs between two rims: the ends of
   * one side of an outline, or, round an opened face, a rim of the solid and one of its hollow. The blends of both must
   * leave some of it.
   */
  const guardBlends = function* (fillets: readonly Blended[]): Generator<undefined, void> {
    const { operation, walls } = fillets.at(-1)!;
    const trims = new Map<string, Term>();
    for (const fillet of fillets) {
      for (const [name, rim] of fillet.rims) {
        yield;
        if (!trims.has(name) && isRounded(fillet, rim)) {
          trims.set(name, trimOf(math, fillet.radius, rim.turn()));
        }
      }
    }
    type End = Readonly<{ q: Vec2; rim: string }>;
    const lines: Array<Readonly<{ from: Vec2; way: readonly [number, number]; ends: End[] }>> = [];
    for (const { ends, rims: names } of walls) {
      const [a, b] = ends;
      const length = Math.hypot(b[0].v - a[0].v, b[1].v - a[1].v);
      const isOn = ({ from, way }: (typeof lines)[number]): boolean =>
        ends.every((q) => Math.abs((q[0].v - from[0].v) * way[1] - (q[1].v - from[1].v) * way[0]) < 1e-6);
      let line = lines.find((known) => isOn(known));
      if (!line) {
        line = { from: a, way: [(b[0].v - a[0].v) / length, (b[1].v - a[1].v) / length], ends: [] };
        lines.push(line);
      }
      line.ends.push({ q: a, rim: names[0] }, { q: b, rim: names[1] });
    }
    for (const { from, way, ends } of lines) {
      const along = ({ q }: End): number => (q[0].v - from[0].v) * way[0] + (q[1].v - from[1].v) * way[1];
      const sorted = ends.toSorted((a, b) => along(a) - along(b));
      // A side of the solid and the mouth of its hollow on one line leave a face where one of the two is alone.
      for (let index = 0; index < sorted.length; index += 2) {
        const [a, b] = [sorted[index]!, sorted[index + 1]!];
        const taken = [a, b].flatMap(({ rim }) => trims.get(rim) ?? []);
        if (taken.length > 0) {
          const length = math.hypot(...sub2(b.q, a.q));
          guards.push({ name: `${operation}: room for a fillet`, value: wallRoom(math, length, taken) });
        }
      }
    }
  };
  for (const fillets of blended) {
    const { operation, radius, operand } = fillets.at(-1)!;
    try {
      yield* guardBlends(fillets);
    } catch (error) {
      if (!(error instanceof Uncertified)) {
        throw error;
      }
      marks.push({
        values: [radius, ...numbersOf(operand)],
        pointers: [],
        reason: 'no-guard',
        detail: `${operation}: ${error.message}`,
      });
    }
  }
  return { guards, coincidences, marks, certified };
}
