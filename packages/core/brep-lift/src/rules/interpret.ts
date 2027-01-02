/**
 * The rule vocabulary and its interpreter: profiles of lines and arcs, sketches on standard planes, straight
 * extrusion, full revolution, shell, fillets between coaxial surfaces of revolution, translation and booleans as
 * pass-through. Each operation family proposes surfaces as expressions over the slots, from the operation's recorded
 * arguments. Topology is never predicted: the kernel's table at the base says which surfaces exist.
 */
import { createLowering, isLiftExpression, pointersOf, Unliftable } from '#expression.js';
import type { SlotResolver } from '#expression.js';
import {
  aheadOf,
  arcRoom,
  betweenRoom,
  capRoom,
  leastOffset,
  onceRoom,
  rimRoom,
  riseRoom,
  shellTolerance,
  sideRoom,
  trimOf,
  turnRoom,
  wayRoom,
} from '#room.js';
import type { BaseRecord } from '#base.js';
import { add3, arithmetic, cross3, dot3, isNear, length3, said, scale3, sub3, unit3, valuesOf } from '#tape.js';
import type { Term, Vec, Vec2, Vec3, Tape } from '#tape.js';
import { axisOf, leastSweep, meridianIn, offsetSurface, revolvesAbout } from '#surfaces.js';
import type { Axis, RuleShape, RuleSurface } from '#surfaces.js';
import type { LiftFamilyName, LiftInput, LiftRuleName, TracedOperation } from '#types.js';
import type { ScalarReason } from '@taucad/scalar-core';

/**
 * The rule families of version 0 and whether each declares a complete guard set (G2 ruling 9, D27). A family with
 * `complete` emits every condition under which the topology it proposes is unchanged (with the compiler's topology
 * guards on the kernel's own edges and loops); a family with `none` leaves the parameters in its cone at most
 * `first-order` with `no-guard`.
 * @public
 */
export const liftRuleFamilies: Readonly<
  Record<LiftFamilyName, Readonly<{ guards: 'complete' | 'none'; rules: readonly LiftRuleName[] }>>
> = {
  profile: {
    guards: 'complete',
    rules: [
      'draw',
      'pen.lineTo',
      'pen.line',
      'pen.hLine',
      'pen.vLine',
      'pen.hLineTo',
      'pen.vLineTo',
      'pen.tangentArc',
      'pen.tangentArcTo',
      'pen.threePointsArcTo',
      'pen.sagittaArc',
      'pen.moveTo',
      'pen.bezierTo',
      'pen.close',
      'pen.closeWithMirror',
      'drawing.mirror',
      'drawing.mirrorInLine',
      'drawing.translate',
      'drawing.scale',
      'drawing.offset',
      'drawing.fuse',
      'drawing.cut',
      'drawing.roundedRectangle',
      'drawing.rectangle',
      'drawing.circle',
      'sketch.onPlane',
    ],
  },
  extrude: { guards: 'complete', rules: ['solid.extrude'] },
  sphere: { guards: 'complete', rules: ['solid.sphere'] },
  revolve: { guards: 'complete', rules: ['solid.revolve'] },
  shell: { guards: 'complete', rules: ['solid.shell'] },
  'fillet-revolved': { guards: 'complete', rules: ['solid.fillet'] },
  // One distance, along both faces of an edge. With a face that is no plane on each side, and where the edges that meet in
  // a corner do not all stand out, the kernel makes faces that no rule names.
  chamfer: { guards: 'complete', rules: ['solid.chamfer'] },
  translate: { guards: 'complete', rules: ['solid.translate'] },
  // Of extrusions and solids of revolution, the booleans guard those a constant angle turns; a mirrored one they do not
  // describe.
  turn: { guards: 'complete', rules: ['solid.rotate', 'solid.mirror'] },
  // Every pair of extrusions and solids of revolution across a fuse or a cut is guarded; for a pair no guard describes
  // (a cylinder that crosses another, a ring, what no rule for regions made) every number of both operands is `no-guard`.
  boolean: { guards: 'complete', rules: ['solid.fuse', 'solid.cut', 'solid.intersect', 'solid.group'] },
  // Guarded on faces, on the circle edges of solids of revolution (`edges.inBox` on circles about a coordinate axis),
  // and on the edges of extrusions along one axis and of their booleans (all but `edges.ofLength`); elsewhere a clause is not certified and its finder's parameters are `no-guard`.
  finder: {
    guards: 'complete',
    rules: [
      'faces.inPlane',
      'faces.parallelTo',
      'edges.inPlane',
      'edges.inDirection',
      'edges.parallelTo',
      'edges.inBox',
      'edges.ofLength',
      'edges.ofCurveType',
      'edges.when',
    ],
  },
  // No clause rule yet: a finder that uses one is not certified.
  'finder-unguarded': { guards: 'none', rules: ['faces.inBox'] },
};

/**
 * Every rule name of the vocabulary.
 * @public
 */
export const liftRuleNames: readonly LiftRuleName[] = Object.values(liftRuleFamilies).flatMap((family) => family.rules);

type P2 = Vec2;
/** `turn` is the way an arc runs from `a` to `b`: 1 anticlockwise, −1 clockwise. A whole circle ends where it starts. */
type Arc = Readonly<{ kind: 'arc'; c: P2; r: Term; a: P2; b: P2; turn: number }>;
/** A side of an outline. A line may start past its end: `from` is where the kernel's line does, cut off after. */
export type Segment = Readonly<{ kind: 'line'; a: P2; b: P2; from?: P2 | undefined }> | Arc;
/**
 * One closed outline; `simple` when its own guards keep it from touching itself (a circle, a rectangle), `isCut` when it
 * is cut out of those before it.
 */
export type Outline = Readonly<{ segments: readonly Segment[]; simple: boolean; isCut?: boolean }>;
/** A Bézier curve by its poles, from its start to its end. */
type Spline = readonly P2[];
type Drawing = Readonly<{
  segments: readonly Segment[];
  /** Its free-form sides, which no outline holds: nothing says where such an outline touches itself. */
  splines?: readonly Spline[];
  construction: ReadonlyArray<readonly [P2, P2]>;
  /** The outlines a 2D fuse or cut joined, in order; one for a drawing as the pen left it. */
  outlines: readonly Outline[];
  /** Why its outlines do not say which points are in it, where they do not. */
  why?: string | undefined;
}>;
type SketchPlane = Readonly<{ origin: Vec; x: Vec; y: Vec; n: Vec }>;
type Sketch = Readonly<{ drawing: Drawing; plane: SketchPlane }>;

/** One extrusion: a solid with no boolean in it. */
export type Leaf = Readonly<{
  outline: Outline;
  plane: SketchPlane;
  depth: Term;
  /** The surfaces of its two ends, at the plane and at the depth; undefined where another outline shares them. */
  caps?: readonly [RuleSurface, RuleSurface] | undefined;
  /** The leaf before it was moved. */
  source?: Leaf | undefined;
  /** Whether its sides may turn: it stands for the outline alone, which no boolean uses. */
  loose?: true;
  /** Whether it turns about the line `x` = 0 of its plane, and has no depth. */
  isTurned?: boolean;
  /**
   * The fillets of its solid: a point of the plane across the depth that their edges are in, and the radius. None, but
   * not undefined, for the hollow of a shell: either says that the kernel's vertices are less exact here.
   */
  rounds?: ReadonlyArray<Readonly<{ at: Vec; radius: Term; isFlat?: boolean }>>;
  /** Of the hollow of a shell with sharp corners: its sides with the arcs that the kernel has there. */
  joined?: readonly Segment[] | undefined;
  /** Of the hollow of a shell, whose sides need not meet: how far apart the kernel tells two of them. */
  room?: Term;
  /** Of an outline that is looked at alone: where along the depth its extrusion starts and ends. */
  span?: readonly [Term, Term];
  /** Of such an outline: whether the solid is outside it. */
  isVoid?: boolean;
  /** Of such a hollow: guards that a second shell rests on, and nothing before it. */
  needs?: ReadonlyArray<Readonly<{ name: string; value: Term }>>;
}>;

/** The set of points of a solid: an extrusion, or two sets fused or cut, or what is `common` to both. */
export type Region = Leaf | Readonly<{ cut: boolean; common?: boolean; parts: readonly [Region, Region] }>;

/** The line a corner of a profile sweeps, or passes through where the profile turns about an axis. */
export type Corner = Readonly<{
  p: Vec;
  /** The unit normal of the sketch plane. */
  d: Vec;
  /** Whether a face that is no plane ends there. */
  isRound: boolean;
  /** The sine and the cosine of the turn the outline makes there; asked for by the rules that rest on them. */
  turn: () => Vec2;
  /** The extrusion or the revolution it is of. */
  maker?: symbol | undefined;
}>;

/**
 * A free-form side: the poles of all its patches, each as often as patches share it, with the weight each has. It has
 * no implicit form, so where another surface crosses it is not known and nothing beside its poles is written.
 */
export type Net = Readonly<{ label: string; poles: ReadonlyArray<Readonly<{ at: Vec; weight: number }>> }>;

/** A circle that a corner of an outline runs on as the outline turns about an axis, and the turn it makes there. */
export type Rim = Readonly<{ centre: Vec; axis: Vec; radius: Term; turn: () => Vec2 }>;

/** A straight side of such an outline, between two of its rims, by its ends across the axis and along it. */
export type RimWall = Readonly<{ ends: readonly [Vec2, Vec2]; rims: readonly [string, string] }>;

/** One fillet or chamfer of a solid of revolution, on the outlines as they were: their rims, each by a name it keeps. */
export type Blended = Readonly<{
  operation: string;
  /** The radius of a fillet, or how far along each wall a chamfer starts. */
  radius: Term;
  isFlat: boolean;
  clauses: readonly FinderClause[];
  operand: RuleSolid;
  rims: ReadonlyMap<string, Rim>;
  walls: readonly RimWall[];
}>;

/** A solid as the rules know it: the surfaces its faces can lie on. */
export type RuleSolid = Readonly<{
  surfaces: readonly RuleSurface[];
  nets?: readonly Net[];
  aux: readonly RuleSurface[];
  /** The corners of its profiles: a vertex on one is that corner, and no other crossing of the same surfaces. */
  corners: readonly Corner[];
  /** Its outlines and those of its hollows, each looked at alone. */
  profiles: readonly Leaf[];
  /** The fillets of a solid of revolution, first to last. */
  blended?: readonly Blended[];
  /** The extrusions it is made of; undefined when a rule made it that the separation guards do not describe. */
  region?: Region | undefined;
  /** Why it has no region. */
  why?: string | undefined;
  /** The boolean it comes from, when it is no leaf. */
  joined?: string | undefined;
  /** The surfaces of each solid of a group, which stay solids of their own; none for one solid. */
  members?: ReadonlyArray<readonly RuleSurface[]> | undefined;
}>;

/**
 * The extrusions of a region.
 * @param region - The region.
 * @returns The leaves, first to last.
 */
export const leavesOf = (region: Region): Leaf[] => {
  const leaves: Leaf[] = [];
  const open: Region[] = [region];
  for (let next = open.pop(); next; next = open.pop()) {
    if ('parts' in next) {
      open.push(next.parts[1], next.parts[0]);
    } else {
      leaves.push(next);
    }
  }
  return leaves;
};

/** A fuse or cut and the solids on each side of it, or one solid and the profiles it was made from. */
export type BooleanUse = Readonly<{
  operation: string;
  cut?: boolean;
  /** Whether it keeps what is in both operands alone. */
  common?: boolean;
  operands: readonly RuleSolid[];
  profiles?: readonly Leaf[];
  /** The hollows that one shell makes: two of them are both sides of a wall. */
  hollows?: readonly Leaf[];
}>;

/** One clause of a finder. */
export type FinderClause = Readonly<{
  rule: LiftRuleName;
  args: readonly unknown[];
}>;

/** A finder whose selection an operation consumed. */
export type FinderUse = Readonly<{
  operation: string;
  elements: 'faces' | 'edges';
  clauses: readonly FinderClause[];
  operand: RuleSolid;
  /** The consuming operation's numeric arguments. */
  consumes: readonly Term[];
  /** The radius of a blend on extrusions, which needs room between their faces. */
  radius?: Term | undefined;
  /** Whether it is the distance of a chamfer. */
  isFlat?: boolean;
  /** The mark of the operation on the surfaces it made. */
  offer: RuleSurface['offer'];
  /** Why no guard holds what a finder on extrusions chooses. */
  refused?: string;
}>;

/**
 * A mark on parameters: the values whose slots get `reason`. The level is `structural` for `equality` and
 * `geometry-read` and `first-order` otherwise, unless `level` says.
 */
export type LiftMark = Readonly<{
  values: readonly Term[];
  pointers: readonly string[];
  reason: ScalarReason;
  detail: string;
  level?: 'first-order' | 'structural';
  /** Whether the surfaces are right at the base all the same: only how far they stay so has no guard. */
  isLocal?: boolean;
}>;

/** What the interpreter produced. */
export type Interpretation = Readonly<{
  solids: readonly RuleSolid[];
  finders: readonly FinderUse[];
  booleans: readonly BooleanUse[];
  /** The fillets of every solid of revolution that has one, first to last. */
  blended: ReadonlyArray<readonly Blended[]>;
  /** Whether an operation had no rule: no slot that reaches the build is `exact` then. */
  opaque: boolean;
  guards: ReadonlyArray<Readonly<{ name: string; value: Term }>>;
  marks: readonly LiftMark[];
  /** Values that are zero at the base and that a rule takes for zero at every slot value. */
  identities: ReadonlyArray<Readonly<{ value: Term; detail: string }>>;
  /** Numeric arguments of every operation with a rule, for `unused-at-base`. */
  reached: readonly Term[];
}>;

/**
 * The unit vector of an axis by its name.
 * @param name - `X`, `Y` or `Z`.
 * @returns The vector; of any other name, no length.
 */
export const axisNamed = (name: unknown): Vec3 => [Number(name === 'X'), Number(name === 'Y'), Number(name === 'Z')];

/**
 * The normal of a standard plane name, or `undefined`.
 * @param name - `XY`, `XZ`, `YZ`, `ZX`, `YX` or `ZY`.
 * @returns The unit normal.
 */
export function planeNormal(name: unknown): Vec3 | undefined {
  const [x, y, ...others] = typeof name === 'string' ? name : '';
  const normal = cross3(axisNamed(x), axisNamed(y));
  return others.length === 0 && normal.some(Boolean) ? normal : undefined;
}

const netNumbers = ({ poles }: Net): Term[] => poles.flatMap(({ at }) => at);

/**
 * Every number a solid's candidate surfaces are written with: the values that move its faces.
 * @param solid - The solid.
 * @returns The numbers (constants included).
 */
export function numbersOf(solid: RuleSolid): Term[] {
  return [
    ...[...solid.surfaces, ...solid.aux].flatMap((surface) =>
      Object.values(surface.shape).flatMap((value: unknown) =>
        Array.isArray(value) ? (value as Term[]) : typeof value === 'object' && value !== null ? [value as Term] : [],
      ),
    ),
    ...(solid.nets ?? []).flatMap((net) => netNumbers(net)),
  ];
}

const segmentNumbers = (segment: Segment): Term[] => [
  ...(segment.kind === 'arc' ? [...segment.c, segment.r] : []),
  ...segment.a,
  ...segment.b,
];
const drawingNumbers = (drawing: Drawing): Term[] => [
  ...drawing.segments.flatMap((segment) => segmentNumbers(segment)),
  ...(drawing.splines ?? []).flat().flat(),
  ...drawing.construction.flat().flat(),
];

/** The sine and cosine of a constant angle in degrees, without rounding errors at the quarter turns. */
const quarterTurns: ReadonlyMap<number, readonly [number, number]> = new Map([
  [0, [0, 1]],
  [90, [1, 0]],
  [180, [0, -1]],
  [270, [-1, 0]],
]);

/**
 * The sine of a turn the kernel takes for a smooth join: its shell then leaves the solid whole, and its fillet leaves
 * the corner out. 0.1 radians where a face that is no plane ends (`ChFi3d::IsTangentFaces`), 0.00175 between planes
 * (`BRepSweep_Trsf::SetContinuity`). A shell takes the angle whose sine times the wall is up to 0.008 mm for one too
 * (`BRepOffset_MakeOffset`, four times the arc sine of twice its tolerance over the wall).
 */
const smoothTurn = { round: 0.1, plane: 0.002, offset: 0.01 };

/** The guard of an arc that touches an opened face. */
const meetsOnce = 'shell: arc meets the opened face once';

/** Whether a rule is a clause of a finder. */
const isClause = (rule?: LiftRuleName): boolean => /^(?:faces|edges)/u.test(rule ?? '');

/** An argument in the text of a refusal, cut short. */
export const quoted = (value: unknown): string =>
  typeof value === 'function' ? 'a function' : String(JSON.stringify(value)).slice(0, 60);

/** Raised inside the interpreter for an operation it cannot carry. */
class NoRule extends Error {}

/**
 * Interpret the operation stream.
 * @param tape - The tape.
 * @param input - The lift input.
 * @param resolve - The slot of a parameter node.
 * @param faces - The kernel's surfaces at the base.
 * @returns The solids, finders, family guards and marks.
 */
// oxlint-disable-next-line max-lines-per-function, complexity -- one interpreter over the vocabulary.
// oxlint-disable-next-line max-params -- the tape, the input, the slot resolver and the kernel's faces.
export function* interpret(
  tape: Tape,
  input: LiftInput,
  resolve: SlotResolver,
  faces: readonly BaseRecord[],
): Generator<undefined, Interpretation> {
  const math = arithmetic(tape);
  const { term, add, sub, mul, div, neg, sqrt, abs, vadd, vmul, kv, held, sub2, dot2, cross2, along2 } = math;
  const lower = createLowering(math, resolve);
  const guards: Array<{ name: string; value: Term }> = [];
  const marks: LiftMark[] = [];
  const identities: Array<{ value: Term; detail: string }> = [];
  const reached: Term[] = [];
  const finders: FinderUse[] = [];
  const booleans: BooleanUse[] = [];
  const blended: Array<readonly Blended[]> = [];
  const drawings: Drawing[] = [];
  const sketches: Sketch[] = [];
  const solids: RuleSolid[] = [];
  /** The numbers of each shell and fillet, once for those that are the same. */
  const offers = new Map<string, readonly Term[]>();
  /** An argument of a clause by what it says: a word or a number of the program. Any other is like none before it. */
  const nameOf = (value: unknown): string => {
    if (typeof value === 'string') {
      return value;
    }
    try {
      if (isLiftExpression(value)) {
        return `#${String(lower(value).r)}`;
      }
    } catch (error) {
      if (!(error instanceof Unliftable)) {
        throw error;
      }
    }
    return `new ${String(offers.size)}`;
  };

  const guard = (name: string, value: Term): void => {
    if (tape.live(value)) {
      guards.push({ name, value });
    }
  };
  /** Mark what some numbers depend on, and every parameter that the arguments of an operation read. */
  // oxlint-disable-next-line max-params -- the numbers, the reason, its detail and the arguments.
  const mark = (values: readonly Term[], reason: ScalarReason, detail: string, args: readonly unknown[] = []): void => {
    const pointers = new Set<string>();
    pointersOf(args, input, pointers);
    marks.push({ values, pointers: [...pointers], reason, detail });
  };
  const scalar = (value: unknown): Term => {
    if (!isLiftExpression(value)) {
      throw new NoRule(`expected a number, got ${quoted(value)}`);
    }
    const out = lower(value);
    reached.push(out);
    return out;
  };
  const point = (value: unknown, size: number): Term[] => {
    if (!Array.isArray(value) || value.length < size) {
      throw new NoRule(`expected a ${String(size)}D point, got ${quoted(value)}`);
    }
    return value.slice(0, size).map((item) => scalar(item));
  };
  const point2 = (value: unknown): P2 => {
    const [x, y] = point(value, 2);
    return [x!, y!];
  };
  const vector = (value: unknown): Vec => {
    const [x, y, z] = point(value, 3);
    return [x!, y!, z!];
  };
  /** The image of a point in another. */
  const across2 = (q: P2, centre: P2): P2 => [sub(mul(centre[0], 2), q[0]), sub(mul(centre[1], 2), q[1])];
  const segmentGuards = (segments: readonly Segment[]): void => {
    for (const [index, segment] of segments.entries()) {
      if (segment.kind === 'line') {
        const d = sub2(segment.b, segment.a);
        const length = Math.hypot(d[0].v, d[1].v);
        if (length > 0) {
          guard(
            `profile segment ${String(index)}: keeps its direction`,
            add(mul(d[0], d[0].v / length), mul(d[1], d[1].v / length)),
          );
        }
      } else {
        guard(`profile arc ${String(index)}: radius > 0`, segment.r);
      }
    }
  };

  // ---- pen
  type Pen = { start: P2; current: P2; direction: P2; segments: Segment[]; splines: Spline[] };
  let pen: Pen | undefined;
  const needPen = (): Pen => {
    if (!pen) {
      throw new NoRule('a pen operation with no pen');
    }
    return pen;
  };
  const lineTo = (target: P2): void => {
    needPen().segments.push({ kind: 'line', a: needPen().current, b: target });
    needPen().direction = sub2(target, needPen().current);
    needPen().current = target;
  };
  /** `sine` is that of half its sweep: an arc gets flat where its radius grows without end. */
  // oxlint-disable-next-line max-params -- its end, its centre and which way it turns.
  const arcTo = (end: P2, centre: P2, sine: Term): void => {
    guard('arc: turning sense held', held(sine));
    const p = needPen();
    const turn = Math.sign(sine.v) || 1;
    const spoke = sub2(end, centre);
    p.segments.push({ kind: 'arc', c: centre, r: math.hypot(...spoke), a: p.current, b: end, turn });
    p.direction = [mul(spoke[1], -turn), mul(spoke[0], turn)];
    p.current = end;
  };
  /** An arc to `end` through a point between, given as the ways there from the pen's place. */
  const arcThrough = (end: P2, u: P2): void => {
    const { current } = needPen();
    const v = sub2(end, current);
    const across = cross2(u, v);
    const [u2, v2] = [dot2(u, u), dot2(v, v)];
    const twice = mul(across, 2);
    const [first, rest] = [math.hypot(...u), math.hypot(...sub2(v, u))];
    guard(
      'arc: the point between keeps off its ends',
      betweenRoom(math, math.min(first, rest), add(dot2(current, current), dot2(end, end))),
    );
    arcTo(
      end,
      [
        add(current[0], div(sub(mul(v[1], u2), mul(u[1], v2)), twice)),
        add(current[1], div(sub(mul(u[0], v2), mul(v[0], u2)), twice)),
      ],
      // Zero where the three points come to one line, and none where two of them come to one place.
      div(across, mul(first, rest)),
    );
  };
  const lineBy = (d: P2): void => {
    lineTo(along2(needPen().current, d, term(1)));
  };
  const mirrorAcross = (q: P2, a: P2, b: P2): P2 => {
    const d = sub2(b, a);
    const length2 = dot2(d, d);
    return across2(q, along2(a, d, div(dot2(sub2(q, a), d), length2)));
  };
  const mapSegment = (segment: Segment, f: (q: P2) => P2): Segment => ({
    ...segment,
    ...(segment.kind === 'arc' ? { c: f(segment.c) } : segment.from && { from: f(segment.from) }),
    a: f(segment.a),
    b: f(segment.b),
  });
  /**
   * A drawing with every point mapped: its arcs `by` a factor, and `isBack` when the map turns outlines round, so that
   * they still go one way.
   */
  // oxlint-disable-next-line max-params -- a drawing and the three things a map does.
  const mapDrawing = (drawing: Drawing, f: (q: P2) => P2, by?: Term, isBack = false): Drawing => {
    if (drawing.splines) {
      throw new NoRule('a mapped free-form side has no rule');
    }
    const outlines = drawing.outlines.map(({ segments, ...outline }) => {
      const mapped = segments.map((segment) => {
        const image = mapSegment(segment, f);
        return by && image.kind === 'arc' ? { ...image, r: mul(image.r, by) } : image;
      });
      return {
        ...outline,
        // An arc in a mirror turns the other way, and does so once more from its other end.
        segments: isBack ? mapped.toReversed().map((segment) => ({ ...segment, a: segment.b, b: segment.a })) : mapped,
      };
    });
    return {
      ...drawing,
      segments: outlines.flatMap(({ segments }) => segments),
      construction: drawing.construction.map(([a, b]) => [f(a), f(b)] as const),
      outlines,
    };
  };
  // oxlint-disable-next-line max-params -- the segments, whether the outline is simple and its construction line.
  const finish = (segments: readonly Segment[], simple: boolean, construction: Drawing['construction'] = []): void => {
    segmentGuards(segments);
    drawings.push({ segments, construction, outlines: [{ segments, simple }] });
    pen = undefined;
  };

  /** The segments that have a length at the base: the kernel makes no face of another. */
  const drawnOf = ({ segments }: Pick<Outline, 'segments'>): Segment[] =>
    segments.filter(({ kind, a, b }) => kind === 'arc' || Math.hypot(b[0].v - a[0].v, b[1].v - a[1].v) > 1e-7);

  const lift2 = (plane: SketchPlane, q: P2): Vec => vadd(vadd(plane.origin, vmul(plane.x, q[0])), vmul(plane.y, q[1]));

  /** The unit direction a segment runs in at its start or its end. */
  const directionAt = (segment: Segment, at: 'a' | 'b'): P2 => {
    const arm = segment.kind === 'line' ? sub2(segment.b, segment.a) : sub2(segment[at], segment.c);
    const along: P2 = segment.kind === 'line' ? arm : [mul(arm[1], -segment.turn), mul(arm[0], segment.turn)];
    const length = math.hypot(...along);
    return [div(along[0], length), div(along[1], length)];
  };
  /** The sine and the cosine of the turn from the end of one segment to the start of another. */
  const turnBetween = (before: Segment, after: Segment): Vec2 => {
    const [u, w] = [directionAt(before, 'b'), directionAt(after, 'a')];
    return [cross2(u, w), dot2(u, w)];
  };
  /**
   * A drawing with every side moved out by a distance, or in where that is under zero, as the library draws it: an arc
   * about each corner that this opens, and the crossing of the two sides at each that it closes.
   *
   * The library moves the sides one by one, and only where the moved ones cross does it look for what is too near the
   * outline. Guards keep both outlines from crossing themselves and every side a length. That nothing is too near then is
   * an argument and no proof. Outward, the moved sides and the arcs wind round a point as often as the outline has
   * separate pieces within the distance of it: at least once for each point that is nearer than that. An outline that
   * does not cross itself winds round what it encloses, so all those points are inside the offset and none is on it.
   * Inward the same goes for what is outside the outline, unless the whole outline fits in a circle of the distance: for
   * that case no outline is known whose sides all keep a length, and nothing here shows that there is none.
   */
  const offsetOf = ({ outlines, splines, construction }: Drawing, distance: Term): Drawing => {
    const [outline] = outlines;
    if (splines ?? (!outline || outlines.length > 1)) {
      throw new NoRule('an offset of more than one outline, or of a free-form side, has no rule');
    }
    /** Hold a room that the base has. */
    const need = (name: string, room: Term): void => {
      if (room.v <= 0) {
        throw new NoRule(`offset: ${name}`);
      }
      guard(`offset: ${name}`, room);
    };
    const size = held(distance);
    need('some distance', sub(size, leastOffset));
    const drawn = drawnOf(outline);
    const isWhole = drawn.length === 1;
    let area = term(0);
    const arcs: Array<readonly [Term, Term]> = [];
    for (const segment of drawn) {
      area = add(area, cross2(segment.a, segment.b));
      if (segment.kind === 'arc') {
        arcs.push([math.hypot(...sub2(segment.b, segment.a)), segment.r]);
      }
    }
    if (!isWhole) {
      need('the way the outline runs', wayRoom(math, held(area), arcs));
    }
    const way = isWhole ? (drawn[0] as Arc).turn : Math.sign(area.v);
    /** How far each side moves to its left. */
    const by = mul(distance, -way);
    /**
     * Whether a side keeps a coordinate all along. So does the one it is moved to, by one number for both its ends: what
     * it makes as it turns about an axis depends on that.
     */
    const keeps = ({ kind, a, b }: Segment, at: number): boolean => kind === 'line' && a[at]!.r === b[at]!.r;
    const beside = (segment: Segment, at: 'a' | 'b'): P2 => {
      const [u, v] = directionAt(segment, at);
      const normal = [neg(v), u].map((value, k) =>
        keeps(segment, k) ? term(Math.sign(value.v)) : keeps(segment, 1 - k) ? term(0) : value,
      );
      return along2(segment[at], normal as [Term, Term], by);
    };
    type Ends = { a: P2; b: P2; from: P2 | undefined };
    const ends = drawn.map((segment): Ends => ({ a: beside(segment, 'a'), b: beside(segment, 'b'), from: undefined }));
    const joints = drawn.map((segment, index): Arc | undefined => {
      const before = drawn.at(index - 1)!;
      const [sine, bend] = turnBetween(before, segment);
      if (isWhole) {
        return undefined;
      }
      if (Math.abs(sine.v) < 1e-11 && bend.v > 0) {
        identities.push({ value: sine, detail: 'offset: two sides that go on smoothly' });
        return undefined;
      }
      need('a corner keeps its turn', turnRoom(math, held(sine), size));
      const [last, next] = [ends.at(index - 1)!, ends[index]!];
      if (sine.v * by.v < 0) {
        return { kind: 'arc', c: segment.a, r: size, a: last.b, b: next.a, turn: Math.sign(sine.v) };
      }
      if (before.kind === 'arc' || segment.kind === 'arc') {
        throw new NoRule('an offset that closes a corner beside an arc has no rule');
      }
      const met = along2(last.b, directionAt(before, 'b'), neg(trimOf(math, size, [sine, bend]))).map((value, k) =>
        keeps(before, k) ? last.b[k]! : keeps(segment, k) ? next.a[k]! : value,
      ) as [Term, Term];
      next.from = next.a;
      last.b = met;
      next.a = met;
      return undefined;
    });
    const segments = drawn.flatMap((segment, index): Segment[] => {
      const moved = { ...segment, ...ends[index]! };
      if (moved.kind === 'arc') {
        moved.r = sub(moved.r, mul(by, moved.turn));
      }
      const [length, left] = [segment, moved].map((side) =>
        side.kind === 'arc' ? side.r : aheadOf(math, segment, side),
      ) as [Term, Term];
      const room =
        segment.kind === 'arc' && !isWhole
          ? arcRoom(math, [math.hypot(...sub2(segment.b, segment.a)), length, left], size)
          : sideRoom(math, [length, left], size);
      need('each side stays', room);
      return [...(joints[index] ? [joints[index]] : []), moved];
    });
    if (!outline.simple) {
      // No solid has the outline as it was, so it is looked at here, on a plane of no sketch.
      const page: SketchPlane = { origin: kv([0, 0, 0]), x: kv([1, 0, 0]), y: kv([0, 1, 0]), n: kv([0, 0, 1]) };
      const points = segments.flatMap(({ a, b }) => [a, b]).map((q) => ({ at: lift2(page, q), weight: 1 }));
      const leaf = { outline, plane: page, depth: term(0), loose: true } as const;
      booleans.push({
        operation: 'an offset',
        operands: [{ surfaces: [], nets: [{ label: 'offset', poles: points }], aux: [], ...noOutline }],
        profiles: [leaf],
      });
    }
    return { segments, construction, outlines: [{ segments, simple: outline.simple }] };
  };
  const cornersOf = (outline: Outline, plane: SketchPlane, isTurned: boolean): Corner[] => {
    const drawn = drawnOf(outline);
    return drawn.map((segment, index) => {
      const before = drawn.at(index - 1)!;
      return {
        p: lift2(plane, segment.a),
        d: plane.n,
        isRound: isTurned || segment.kind === 'arc' || before.kind === 'arc',
        turn: () => turnBetween(before, segment),
      };
    });
  };

  /** The outlines of a drawing, each as a leaf that is looked at alone. */
  const profilesOf = ({ outlines, splines }: Drawing, leafOf: (outline: Outline) => Leaf): Leaf[] =>
    (splines ? [] : outlines).map((outline) => {
      const { depth, isTurned, ...leaf } = leafOf(outline);
      return { ...leaf, depth: term(0), loose: true, ...(isTurned ? { isTurned } : { span: [term(0), depth] }) };
    });
  const noOutline = { corners: [], profiles: [] };

  /** A solid whose surfaces and corners say that they come from one extrusion or revolution. */
  const madeAsOne = (solid: RuleSolid): RuleSolid => {
    const maker = Symbol('maker');
    for (const item of [...solid.surfaces, ...solid.aux, ...solid.corners]) {
      (item as { maker?: symbol }).maker = maker;
    }
    return solid;
  };

  // ---- solids
  /** A region, or why there is none. */
  const described = (made: Region | string): Pick<RuleSolid, 'region' | 'why'> =>
    typeof made === 'string' ? { region: undefined, why: made } : { region: made, why: undefined };
  /** Free-form sides of a solid, marked with what else they move with: right at the base, and nothing says how far. */
  const netsOf = (nets: readonly Net[], others: readonly Term[]): Pick<RuleSolid, 'nets'> => {
    if (nets.length === 0) {
      return {};
    }
    marks.push({
      values: [...nets.flatMap((net) => netNumbers(net)), ...others],
      pointers: [],
      reason: 'no-guard',
      detail: 'a free-form side',
      isLocal: true,
    });
    return { nets };
  };
  const extrude = (sketch: Sketch, depth: Term): RuleSolid => {
    guard('extrude: depth keeps its sign', held(depth));
    const { plane } = sketch;
    const step = vmul(plane.n, depth);
    const surfaces: RuleSurface[] = [];
    /** A flat side from one point to another, and where its line starts if that is not the first. */
    const side = (label: string, [a, b, ...from]: readonly [Vec, Vec, ...Vec[]]): RuleSurface => {
      const direction = math.vsub(b, a);
      return {
        family: 'extrude',
        label,
        shape: { kind: 'plane', p: a, n: math.vcross(direction, plane.n) },
        anchors: [a, b, vadd(a, step), vadd(b, step), ...from.flatMap((q) => [q, vadd(q, step)])],
        bounds: [a, b].flatMap((q) => [valuesOf(q), add3(valuesOf(q), valuesOf(step))]),
        xdirs: [direction, plane.n],
      };
    };
    for (const [index, segment] of drawnOf(sketch.drawing).entries()) {
      if (segment.kind === 'line') {
        const ends = [segment.a, segment.b, ...(segment.from ? [segment.from] : [])].map((q) => lift2(plane, q));
        surfaces.push(side(`extrude side ${String(index)}`, ends as [Vec, Vec, ...Vec[]]));
      } else {
        const centre = lift2(plane, segment.c);
        surfaces.push({
          family: 'extrude',
          label: `extrude side ${String(index)}`,
          shape: { kind: 'cylinder', p: centre, a: plane.n, r: segment.r },
          anchors: [vadd(centre, step)],
          xdirs: [plane.x, plane.y],
        });
      }
    }
    // The box of the drawing at the base.
    const places = [
      ...sketch.drawing.segments.flatMap((segment) =>
        segment.kind === 'line'
          ? [[segment.a[0].v, segment.a[1].v] as const]
          : [-segment.r.v, segment.r.v].map((by) => [segment.c[0].v + by, segment.c[1].v + by] as const),
      ),
      ...(sketch.drawing.splines ?? []).flat().map(([u, v]) => [u.v, v.v] as const),
    ];
    const [us, vs] = [0, 1].map((at) => {
      const values = places.map((q) => q[at]!);
      return [Math.min(...values), Math.max(...values)];
    }) as [number[], number[]];
    const extent = us.flatMap((u) => vs.map((v) => add3(scale3(valuesOf(plane.x), u), scale3(valuesOf(plane.y), v))));
    for (const [label, origin] of [
      ['extrude cap 0', plane.origin],
      ['extrude cap 1', vadd(plane.origin, step)],
    ] as const) {
      surfaces.push({
        family: 'extrude',
        label,
        shape: { kind: 'plane', p: origin, n: plane.n },
        anchors: [],
        xdirs: [plane.x, plane.y],
        bounds: extent.map((q) => add3(valuesOf(origin), q)),
      });
    }
    const nets = (sketch.drawing.splines ?? []).map((spline, index): Net => {
      const row = spline.map((q) => lift2(plane, q));
      return {
        label: `extrude free-form side ${String(index)}`,
        poles: [...row, ...row.map((q) => vadd(q, step))].map((at) => ({ at, weight: 1 })),
      };
    });
    const aux = sketch.drawing.construction.map(([a, b], index) =>
      side(`extrude line ${String(index)}`, [lift2(plane, a), lift2(plane, b)]),
    );
    const { outlines, why } = sketch.drawing;
    const isOne = outlines.length === 1;
    const leafOf = (outline: Outline): Leaf => ({
      outline,
      plane,
      depth,
      ...(isOne ? { caps: [surfaces.at(-2)!, surfaces.at(-1)!] } : {}),
    });
    if (why !== undefined && !isOne) {
      const whole = { surfaces, aux, ...noOutline, why };
      booleans.push({ operation: 'a 2D boolean', operands: [whole, whole] });
    }
    let region: Region | undefined;
    for (const outline of why === undefined ? outlines : []) {
      const leaf = leafOf(outline);
      const cut = outline.isCut === true;
      if (region) {
        booleans.push({
          operation: 'a 2D boolean',
          cut,
          operands: [
            { surfaces, aux, ...noOutline, region },
            { surfaces, aux, ...noOutline, region: leaf },
          ],
        });
      }
      region = region ? { cut, parts: [region, leaf] } : leaf;
    }
    return {
      surfaces,
      aux,
      corners: outlines.flatMap((outline) => cornersOf(outline, plane, false)),
      profiles: profilesOf(sketch.drawing, leafOf),
      ...netsOf(nets, [depth]),
      region,
      why,
      joined: isOne ? undefined : 'a 2D boolean',
    };
  };

  /** A whole turn about a coordinate axis, by its name. */
  const revolve = (sketch: Sketch, name: unknown): RuleSolid => {
    const { plane, drawing } = sketch;
    const z = axisNamed(name);
    const normal = valuesOf(plane.n);
    if (!z.some(Boolean)) {
      throw new NoRule('a revolve by an angle, or about an axis that is no coordinate axis, has no rule');
    }
    const isOff = plane.origin.some((value, at) => !z[at] && (tape.live(value) || Math.abs(value.v) > 1e-12));
    if (Math.abs(dot3(normal, z)) > 1e-12 || isOff) {
      throw new NoRule(`a revolve of a sketch whose plane does not hold the ${String(name)} axis has no rule`);
    }
    // The in-plane direction perpendicular to the axis is the radial direction of the half-plane.
    const radial = Math.abs(dot3(valuesOf(plane.x), z)) < 1e-12 ? plane.x : plane.y;
    const meridian = (q: P2): P2 => {
      const p = lift2(plane, q);
      return [math.vdot(p, radial), math.vdot(p, kv(z))];
    };
    const splines = (drawing.splines ?? []).map((spline) => spline.map((q) => meridian(q)));
    const points = [
      ...drawing.segments.flatMap((segment) => [meridian(segment.a), meridian(segment.b)]),
      ...splines.flat(),
    ];
    const side = Math.sign(points.reduce((sum, q) => sum + q[0].v, 0)) || 1;
    const rho = (q: P2): Term => mul(q[0], side);
    const zAxis = kv(z);
    const at = (h: Term): Vec => vmul(zAxis, h);
    const xdirs = [vmul(radial, side)];
    const surfaces: RuleSurface[] = [];
    const same = (a: Term, b: Term): boolean => a.r === b.r || (!tape.live(a) && !tape.live(b) && a.v === b.v);
    for (const [index, segment] of drawnOf(sketch.drawing).entries()) {
      const label = `revolve ${String(index)}`;
      const a = meridian(segment.a);
      const b = meridian(segment.b);
      const [ra, rb] = [rho(a), rho(b)];
      for (const r of [ra, rb]) {
        if (tape.live(r) && Math.abs(r.v) > 1e-12) {
          guard(`${label}: profile point keeps its side of the axis`, held(r));
        } else if (tape.live(r)) {
          mark([r], 'equality', `${label}: profile point on the axis`);
        }
      }
      const put = (shape: RuleShape, anchors: readonly Vec[] = []): void => {
        surfaces.push({ family: 'revolve', label, shape, anchors, xdirs, way: [sub(rb, ra), sub(b[1], a[1])] });
      };
      if (segment.kind === 'arc') {
        const c = meridian(segment.c);
        const centre = at(c[1]);
        const isCentred = Math.abs(c[0].v) < 1e-9;
        if (isCentred) {
          identities.push({ value: c[0], detail: `${label}: the centre of an arc on the axis` });
        }
        put(
          isCentred
            ? { kind: 'sphere', c: centre, r: segment.r }
            : { kind: 'torus', c: centre, a: zAxis, major: rho(c), minor: segment.r },
        );
      } else if (Math.abs(ra.v) >= 1e-12 || Math.abs(rb.v) >= 1e-12) {
        const p = at(a[1]);
        const ends = [b, ...(segment.from ? [meridian(segment.from)] : [])].map((q) => at(q[1]));
        if (same(a[1], b[1])) {
          put({ kind: 'plane', p, n: zAxis });
        } else if (same(ra, rb)) {
          put({ kind: 'cylinder', p, a: zAxis, r: ra }, ends);
        } else {
          const rise = sub(b[1], a[1]);
          const slope = div(sub(rb, ra), rise);
          const long = math.hypot(rise, sub(rb, ra));
          guard(`${label}: keeps its rise`, riseRoom(math, held(rise), long));
          // To the kernel a line that leaning makes up to 1e-7 mm longer is upright, and one that leans less than
          // 0.00045 is another kind of surface (`GeomAdaptor_SurfaceOfRevolution::GetType`). It may lean either way. The
          // first counts for a line under 0.1 mm long, the second for others: each is kept twice over or more.
          const longer = sub(long, abs(rise));
          guard(`${label}: leans`, math.min(mul(abs(slope), 0.05), mul(longer, 500)));
          put({ kind: 'cone', p, a: zAxis, r: ra, slope }, ends);
        }
      }
    }
    const why = drawing.why ?? (drawing.outlines.length > 1 ? 'several outlines turned about an axis' : undefined);
    if (drawing.outlines.length > 1) {
      // No separation guard is written for outlines about an axis.
      const whole = { surfaces, aux: [], ...noOutline, why };
      booleans.push({ operation: 'a 2D boolean', operands: [whole, whole] });
    }
    /** The same half-plane for every sketch: across the axis and along it. */
    const spun = (q: P2): P2 => {
      const [r, h] = meridian(q);
      return [rho([r, h]), h];
    };
    const n = cross3(valuesOf(xdirs[0]!), z);
    const isOver = dot3(n, normal) < 0;
    const leafOf = (outline: Outline): Leaf => ({
      outline: {
        ...outline,
        segments: outline.segments.map((segment) => {
          const moved = mapSegment(segment, spun);
          return moved.kind === 'arc' && isOver ? { ...moved, turn: -moved.turn } : moved;
        }),
      },
      plane: { origin: kv([0, 0, 0]), x: xdirs[0]!, y: zAxis, n: kv(n) },
      depth: term(0),
      isTurned: true,
    });
    // A whole turn is four rational quarters: each pole goes round a square, with the corners' weights below 1.
    const over = math.vcross(zAxis, xdirs[0]!);
    const nets = splines.map((spline, index): Net => {
      const poles = spline.flatMap((q) =>
        Array.from({ length: 8 }, (_, eighth) => {
          const isCorner = eighth % 2 === 1;
          const [sine, cosine] = quarterTurns.get(Math.floor(eighth / 2) * 90)!;
          const [along, across] = isCorner ? [cosine - sine, sine + cosine] : [cosine, sine];
          return {
            at: vadd(at(q[1]), vadd(vmul(xdirs[0]!, mul(rho(q), along)), vmul(over, mul(rho(q), across)))),
            weight: isCorner ? Math.SQRT1_2 : 1,
          };
        }),
      );
      return { label: `revolve free-form side ${String(index)}`, poles };
    });
    return {
      surfaces,
      aux: [],
      corners: drawing.outlines.flatMap((outline) => cornersOf(outline, plane, true)),
      profiles: profilesOf(drawing, leafOf),
      ...netsOf(nets, []),
      ...described(why ?? leafOf(drawing.outlines[0]!)),
    };
  };

  /** What an arc leaves of its circle, in radians: from a whole turn down to none. */
  const restOf = ({ a, b, c, turn }: Arc): Term => {
    const [u, w] = [sub2(a, c), sub2(b, c)];
    return sub(Math.PI, math.atan2(mul(cross2(w, u), turn), neg(dot2(u, w))));
  };
  /**
   * How far past its end, in radians, the offset of an arc meets a face that the arc touched, at the crossing where its
   * outline does not turn. In a hollow under the arc that one is on the arc itself, and always met.
   */
  const otherOf = (radius: Term, moved: Term, thickness: Term): Term => {
    const rise = sqrt(math.max(sub(mul(moved, moved), mul(radius, radius)), term(0)));
    return mul(math.atan2(rise, radius), -Math.sign(thickness.v));
  };
  /**
   * The outline of the hollow of a shell: every side but an opened one moved into the wall, its ends to its corners. Its
   * `needs` say while that is what the kernel makes.
   */
  const hollowOf = (leaf: Leaf, thickness: Term, isOpened: (...points: Vec[]) => boolean) => {
    const needs: Array<{ name: string; value: Term }> = [];
    const guard = (name: string, value: Term): void => {
      needs.push({ name, value });
    };
    const drawn = drawnOf(leaf.outline);
    let area = 0;
    for (const segment of drawn) {
      const { a, b } = segment;
      // A circle ends where it starts: that is a whole turn, whichever way.
      area +=
        segment.kind === 'arc'
          ? cross2(segment.c, sub2(b, a)).v +
            segment.turn * segment.r.v ** 2 * (2 * Math.PI - restOf(segment).v || 2 * Math.PI)
          : cross2(a, b).v;
    }
    // To the left of a side is inside where the outline runs anticlockwise. The hollow beside a void lies outside it.
    const into = leaf.isVoid ? -1 : 1;
    const inward = mul(thickness, Math.sign(area) * into);
    const by = drawn.map(({ kind, a, b }) =>
      kind === 'line' &&
      (isOpened(lift2(leaf.plane, a), lift2(leaf.plane, b), vadd(lift2(leaf.plane, a), leaf.plane.n)) ||
        (leaf.isTurned && [a, b].every(([x]) => !tape.live(x) && !x.v)))
        ? term(0)
        : inward,
    );
    const radiusOf = (segment: Arc, index: number): Term => sub(segment.r, mul(by[index]!, segment.turn));
    const moved = (index: number, at: 'a' | 'b'): P2 => {
      const segment = drawn[index]!;
      const q = segment[at];
      const next = (index + (at === 'a' ? drawn.length - 1 : 1)) % drawn.length;
      const other = drawn[next]!;
      const across = directionAt(other, at === 'a' ? 'b' : 'a');
      if (segment.kind === 'arc') {
        const arm = sub2(q, segment.c);
        const radius = radiusOf(segment, index);
        if (by[next]!.v) {
          return along2(segment.c, arm, div(radius, segment.r));
        }
        // To where its circle meets the face that stays. The kernel lengthens an arc by a tenth of what it leaves of
        // its circle (`BRepOffset_Tool::EnLargeFace`), and puts the corner over 1e-5 mm off where the two
        // cross at less than about 0.1 radians.
        const past = dot2(across, arm);
        const square = mul(radius, radius);
        const half2 = add(sub(square, mul(segment.r, segment.r)), mul(past, past));
        // A face that the arc touches is met to either side, as far off. The outline turns on the side of the arc where
        // the shell grows round it, and past its end in a hollow under it. Rounding may name the other side, which is
        // then kept in reach as well.
        const isTouched = Math.abs(past.v) < 1e-6 * segment.r.v;
        const onward = Math.sign(dot2(across, directionAt(segment, at)).v) * (at === 'a' ? 1 : -1);
        const named = Math.sign(past.v);
        const sides = isTouched ? [...new Set([-onward * Math.sign(thickness.v), named])] : [named];
        const reached = sides.map((side) => {
          const end = along2(q, across, sub(mul(sqrt(math.max(half2, term(0))), side), past));
          guard(
            'shell: arc reaches the opened face',
            math.min(sub(restOf({ ...segment, [at]: end }), mul(restOf(segment), 0.9)), sub(half2, mul(square, 0.01))),
          );
          return end;
        });
        if (isTouched) {
          guard(meetsOnce, onceRoom(math, otherOf(segment.r, radius, thickness), restOf(segment)));
        }
        return reached[0]!;
      }
      const along = directionAt(segment, at);
      const sine = cross2(along, across);
      const end = along2(q, [neg(along[1]), along[0]], by[index]!);
      return other.kind === 'arc' || Math.abs(sine.v) < 1e-6
        ? end
        : // Along the side to where the other one moves to.
          along2(end, along, div(sub(mul(by[index]!, dot2(along, across)), by[next]!), sine));
    };
    const segments = drawn.map((segment, index): Segment => {
      const ends = { a: moved(index, 'a'), b: moved(index, 'b') };
      return segment.kind === 'arc' ? { ...segment, ...ends, r: radiusOf(segment, index) } : { ...segment, ...ends };
    });
    /** How long each side is, the way the side it is moved from runs: under zero where the walls leave it no room. */
    const lengths = segments.map((side, index) =>
      side.kind === 'arc' ? math.hypot(...sub2(side.b, side.a)) : aheadOf(math, drawn[index]!, side),
    );
    for (const [index, segment] of drawn.entries()) {
      if (drawn.length === 1) {
        // A circle has no corner.
        break;
      }
      const [turn, bend] = turnBetween(drawn.at(index - 1)!, segment);
      const sine = abs(turn);
      // How far the corner moves along each side.
      const cut = div(abs(mul(thickness, sine)), add(1, bend));
      for (const at of [index - 1, index]) {
        const side = segments.at(at)!;
        // An arc beside a face that stays ends there already.
        const isTrimmed = by.at(index - 1)!.v * by[index]!.v;
        const [trim, least] = side.kind === 'arc' ? [isTrimmed ? cut : 0, mul(side.r, leastSweep)] : [0, 0];
        const length = sub(lengths.at(at)!, trim);
        guard(
          'shell: hollow keeps sides',
          math.min(
            // The kernel joins two corners where the side between them is shorter than that, and leaves the other side
            // by less than twice the tolerance (measured at 0.6 to 30 degrees). It does so up to 0.6 of the tolerance
            // past the length it moves the corner by.
            math.max(sub(mul(length, sine), 2 * shellTolerance), sub(length, add(cut, shellTolerance))),
            // The arcs of a turned solid have no trims to hold their sweep.
            sub(length, least),
          ),
        );
      }
    }
    /**
     * The sides as the kernel joins them: where the shell grows round a corner of two straight sides, by an arc about
     * it. A boolean may cut that arc away, and then no face of the table says that it was there. Undefined where it has
     * no such corner.
     */
    const joined = (): readonly Segment[] | undefined => {
      const round = segments.flatMap((side, index): Segment[] => {
        const roundAt = (at: number): Extract<Segment, { kind: 'arc' }> | undefined => {
          const [before, after] = [drawn.at(at - 1)!, drawn[at % drawn.length]!];
          const [from, to] = [by.at(at - 1)!, by[at % drawn.length]!];
          if (before.kind === 'arc' || after.kind === 'arc' || !from.v || !to.v) {
            return undefined;
          }
          const turn = Math.sign(turnBetween(before, after)[0].v);
          if (turn * from.v >= 0) {
            return undefined;
          }
          const offsetAlong = ([u, v]: P2): P2 => along2(after.a, [neg(v), u], from);
          const [a, b] = [offsetAlong(directionAt(before, 'b')), offsetAlong(directionAt(after, 'a'))];
          return { kind: 'arc', c: after.a, r: mul(from, Math.sign(from.v)), a, b, turn };
        };
        const [first, last] = [roundAt(index), roundAt(index + 1)];
        return [...(first ? [first] : []), { ...side, ...(first && { a: first.b }), ...(last && { b: last.a }) }];
      });
      return round.length > segments.length ? round : undefined;
    };
    const { plane, span } = leaf;
    const ends = span?.map((end, at) => {
      const p = vadd(plane.origin, vmul(plane.n, end));
      const way = Math.sign(sub(span[1 - at]!, end).v) * into;
      return isOpened(p, vadd(p, plane.x), vadd(p, plane.y)) ? end : add(end, mul(thickness, way));
    }) as [Term, Term] | undefined;
    return {
      ...leaf,
      // The guards of a circle or a rectangle, and those of the table, keep what one shell makes of it.
      outline: { segments, simple: leaf.outline.simple },
      room: term(shellTolerance),
      source: undefined,
      span: ends,
      isVoid: thickness.v > 0 !== (leaf.isVoid === true),
      needs,
      joined,
      /** Whether its walls leave it any room at the base: the kernel makes no such hollow where they do not. */
      hasRoom:
        segments.every((side, index) => (side.kind === 'arc' ? side.r : lengths[index]!).v > shellTolerance) &&
        (!span || !ends || (ends[1].v - ends[0].v) * Math.sign(span[1].v - span[0].v) > shellTolerance),
    };
  };

  const shell = (operand: RuleSolid, thickness: Term, clauses: readonly FinderClause[]): RuleSolid => {
    guard('shell: thickness keeps its sign', sub(held(thickness), shellTolerance));
    const planes = clauses.map(({ rule, args: [name, by = 0] }) => {
      // Only `inPlane` and `parallelTo` name one.
      const normal = planeNormal(name);
      return normal && isLiftExpression(by) && { normal, offset: rule === 'faces.inPlane' ? lower(by).v : undefined };
    });
    /** Whether points are in one plane that the opened faces may lie in. */
    const isIn = (...points: Vec[]): boolean =>
      planes.every((plane) => {
        const heights = plane ? points.map((q) => dot3(valuesOf(q), plane.normal)) : [];
        return heights.every((height) => plane && Math.abs(height - (plane.offset ?? heights[0]!)) < 1e-6);
      });
    // The hollow of a shell before this one has corners too, some of them on faces of its own.
    const inner = operand.profiles.flatMap(({ room, outline, plane, isTurned }) =>
      room ? cornersOf(outline, plane, isTurned === true) : [],
    );
    for (const { p, d, turn, isRound } of [...operand.corners, ...inner]) {
      const [sine, bend] = turn();
      if (isIn(p, vadd(p, d))) {
        // The rim stays where it was if squaring a wall with the opened face would move it by less than the tolerance.
        const shift = mul(abs(bend), held(thickness));
        guard('shell: a corner keeps its rim', rimRoom(math, shift));
      }
      const base = Math.abs(sine.v);
      const least = isRound ? smoothTurn.round : smoothTurn.plane;
      if (base > least && base * Math.abs(thickness.v) > smoothTurn.offset) {
        // Turned the other way, the offsets of a corner's walls meet at their other crossing, or not at all.
        const turned = held(sine);
        guard(
          'shell: a corner keeps its turn',
          math.min(sub(turned, least), sub(mul(turned, held(thickness)), smoothTurn.offset)),
        );
      } else if (base > 1e-9) {
        mark(
          [sine, thickness],
          'no-guard',
          `shell: a corner that turns by a sine of ${said(base)}, which the kernel may take for smooth`,
        );
      }
    }
    /**
     * What the offset of a blend needs that grows over an opened face beside it: it crosses that one as an arc does. A
     * fillet offers many blends, so it is asked of those that the table has.
     */
    const onceOf = ({ shape, rest }: RuleSurface, by: Term): (() => Term | undefined) | undefined => {
      if (shape.kind !== 'torus' || !rest || by.v <= 0) {
        return undefined;
      }
      return () => {
        const [centre, axis] = [valuesOf(shape.c), valuesOf(shape.a)];
        const isBeside = operand.surfaces.some(
          ({ shape: wall }) =>
            wall.kind === 'plane' &&
            isIn(wall.p) &&
            Math.abs(dot3(valuesOf(wall.n), axis)) > 1 - 1e-9 &&
            Math.abs(Math.abs(dot3(sub3(valuesOf(wall.p), centre), axis)) - shape.minor.v) < 1e-6,
        );
        const moved = add(shape.minor, by);
        return isBeside ? onceRoom(math, otherOf(shape.minor, moved, thickness), rest()) : undefined;
      };
    };
    const surfaces: RuleSurface[] = [...operand.surfaces];
    for (const surface of operand.surfaces) {
      // The rim round an opening lies on the plane of the face that was there, past where that one ended.
      (surface as { bounds?: undefined }).bounds = undefined;
      const offsetBy = (by: Term, sign: string): RuleSurface => ({
        ...offsetSurface(math, surface, by, `${surface.label} offset ${sign}t`),
        once: onceOf(surface, by),
      });
      surfaces.push(offsetBy(thickness, '+'));
      surfaces.push(offsetBy(neg(thickness), '-'));
    }
    // A clause with no plane may leave a wall closed.
    const isKnown = planes.length > 0 && planes.every(Boolean);
    const isSecond = operand.profiles.some(({ room }) => room);
    /** An outline with every guard it rests on said. */
    const settled = ({ needs, ...leaf }: Leaf): Leaf => {
      for (const { name, value } of needs ?? []) {
        guard(name, value);
      }
      return needs ? { ...leaf, outline: { ...leaf.outline, simple: false } } : leaf;
    };
    const settle = (leaf: Leaf): Leaf => (isSecond || !leaf.outline.simple ? settled(leaf) : leaf);
    const hollows = operand.profiles.map((leaf) => {
      const { hasRoom, joined: _, ...hollow } = hollowOf(leaf, thickness, (...points) => isKnown && isIn(...points));
      if (!hasRoom) {
        // Another solid may have faces where its sides would be, so no face of the table says that it is not there.
        mark([thickness, ...numbersOf(operand)], 'no-guard', 'shell: a hollow with no room between its walls');
      }
      if (hollow.needs.some(({ name, value }) => name === meetsOnce && value.v < 1e-6)) {
        // The next rounding, of any number, may have the kernel take the other crossing.
        mark([thickness, ...numbersOf(operand)], 'no-guard', meetsOnce);
      }
      return settle(hollow);
    });
    // A shell that grows outwards leaves a void where the solid was.
    const isTurnedOut = thickness.v < 0;
    const made: RuleSolid = {
      ...operand,
      surfaces,
      ...described(shelled(operand, thickness, isKnown && isIn)),
      profiles: [
        ...operand.profiles.map((leaf) => ({ ...settle(leaf), isVoid: isTurnedOut !== (leaf.isVoid === true) })),
        ...hollows,
      ],
    };
    if (hollows.length > 1) {
      booleans.push({ operation: 'shell', operands: [made], profiles: [], hollows });
    }
    return made;
  };

  /** A point of each end of an extrusion. */
  const endsOf = ({ plane, depth }: Leaf): Vec[] => [plane.origin, vadd(plane.origin, vmul(plane.n, depth))];

  /** An extrusion less the hollow a shell makes of it, where that opens one end and nothing else. */
  const shelled = (
    { region, why }: RuleSolid,
    thickness: Term,
    isIn: false | ((...points: Vec[]) => boolean),
  ): Region | string => {
    if (!region) {
      return why ?? 'a shell of such a solid';
    }
    if ('parts' in region || region.isTurned) {
      return `a shell of a ${'parts' in region ? 'boolean' : 'solid of revolution'}`;
    }
    if (!isIn || thickness.v <= 0) {
      return isIn
        ? `a shell of ${said(thickness.v)} mm, which grows outwards`
        : 'a shell opened by a clause with no plane';
    }
    const { plane, rounds = [] } = region;
    const ends = endsOf(region);
    const [closed, ...others] = ends.filter((p) => !isIn(p, vadd(p, plane.x), vadd(p, plane.y)));
    const isAt = (p: Vec, q: Vec): boolean => Math.abs(math.vdot(math.vsub(p, q), plane.n).v) < 1e-6;
    if (!closed || others.length > 0) {
      return `a shell that opens ${closed ? 'no end' : 'both ends'} of an extrusion`;
    }
    if (!rounds.every(({ at }) => isAt(at, closed))) {
      return 'a shell open at an end with a fillet';
    }
    const wall = mul(thickness, Math.sign(region.depth.v));
    const depth = sub(region.depth, wall);
    guard('shell: hollow keeps its depth', held(depth));
    const isFirst = closed === ends[0];
    const at = vadd(closed, vmul(plane.n, isFirst ? wall : neg(wall)));
    const {
      outline: { segments },
      joined,
      needs,
    } = hollowOf(region, thickness, () => false);
    for (const { name, value } of needs) {
      guard(name, value);
    }
    const hollow: Leaf = {
      outline: { segments, simple: false },
      joined: joined(),
      plane: { ...plane, origin: isFirst ? at : ends[0]! },
      depth,
      // The solid's own blends keep room `F` around their edge, each way. Those of the hollow lie between `t` and `F` from
      // that edge both along the depth and across it, so inside that room, and need none of their own.
      rounds: [],
    };
    return { cut: true, parts: [region, hollow] };
  };

  /**
   * A solid with a fillet or a chamfer on edges in the plane of an end, or at both ends of whole circles; a reason for any
   * other choice of edges. Further clauses only leave some of those edges out.
   */
  // oxlint-disable-next-line max-params -- the solid, the radius, the clauses and which of the two it is.
  const rounded = (
    { region, why }: RuleSolid,
    radius: Term,
    clauses: readonly FinderClause[],
    isFlat: boolean,
  ): Region | string => {
    const inPlane = clauses.find(({ rule }) => rule === 'edges.inPlane');
    const [name, by = 0] = inPlane?.args ?? [];
    const normal = planeNormal(name);
    const verb = isFlat ? 'chamfer' : 'fillet';
    if (!region) {
      return why ?? `a ${verb} of such a solid`;
    }
    const leaves = leavesOf(region);
    if (clauses.length === 0 && leaves.every(({ outline, isTurned }) => !isTurned && outline.segments.length === 1)) {
      const ends = leaves.flatMap((leaf) => endsOf(leaf)).map((at) => ({ at, radius, isFlat }));
      const whole = (part: Region): Region =>
        'parts' in part
          ? { ...part, parts: [whole(part.parts[0]), whole(part.parts[1])] }
          : { ...part, rounds: [...(part.rounds ?? []), ...ends] };
      return whole(region);
    }
    if (!normal || !isLiftExpression(by)) {
      return `a ${verb} of other edges than those in one named plane`;
    }
    const at = leaves
      .flatMap((leaf) => endsOf(leaf))
      .find((p) => Math.abs(dot3(valuesOf(p), normal) - lower(by).v) < 1e-6);
    const isAcross = leaves.every(
      ({ plane, isTurned }) => !isTurned && Math.abs(dot3(valuesOf(plane.n), normal)) > 1 - 1e-12,
    );
    const round = (part: Region): Region =>
      'parts' in part
        ? { ...part, parts: [round(part.parts[0]), round(part.parts[1])] }
        : { ...part, rounds: [...(part.rounds ?? []), { at: at!, radius, isFlat }] };
    return at && isAcross ? round(region) : `a ${verb} of edges in a plane that is no end of an extrusion`;
  };

  /** The planes among some surfaces, each once: its unit normal, its place along that and every surface on it. */
  const planesOf = (surfaces: readonly RuleSurface[]) => {
    const planes = new Map<string, { n: Vec; d: Term; walls: RuleSurface[] }>();
    for (const surface of surfaces) {
      const { shape } = surface;
      if (shape.kind === 'plane') {
        const n = math.vunit(shape.n);
        const d = math.vdot(n, shape.p);
        const key = [...n, d].map(({ r }) => r).join(' ');
        const known = planes.get(key);
        if (known) {
          known.walls.push(surface);
        } else {
          planes.set(key, { n, d, walls: [surface] });
        }
      }
    }
    return [...planes.values()];
  };

  /**
   * The blends between planes, each made for a face the kernel has: a cylinder along an edge, a sphere where three
   * edges meet, and a torus about an upright edge, round its blend (two radii) or round the sharp edge (one).
   */
  const blends = (surfaces: readonly RuleSurface[], radius: Term, faces: readonly BaseRecord[]): RuleSurface[] => {
    const out: RuleSurface[] = [];
    const planes = planesOf(surfaces);
    for (const { kind, origin, z, radius: round, major, minor } of faces) {
      const turns = kind === 'torus' ? Math.round(major / radius.v) : 0;
      if (
        kind === 'plane' ||
        kind === 'cone' ||
        turns > 2 ||
        Math.abs(major - turns * radius.v) + Math.abs(round + minor - radius.v) > 1e-6
      ) {
        continue;
      }
      // The planes this face is tangent to, or whose crossing it turns about, moved to its centre.
      const near: Array<Readonly<{ n: Vec; d: Term; isEnd: boolean; walls: readonly RuleSurface[] }>> = [];
      for (const { n, d, walls } of planes) {
        const off = dot3(valuesOf(n), origin) - d.v;
        const lean = Math.abs(dot3(valuesOf(n), z));
        const isEnd = kind === 'torus' && lean > 1 - 1e-9;
        const by = turns === 1 && !isEnd ? 0 : Math.sign(off);
        if ((kind === 'sphere' || isEnd || lean < 1e-9) && Math.abs(off - by * radius.v) < 1e-6) {
          near.push({ n, d: add(d, mul(radius, by)), isEnd, walls });
        }
      }
      for (const [i, f] of near.entries()) {
        for (const [j, g] of near.entries()) {
          const a = math.vcross(f.n, g.n);
          if (j <= i || f.isEnd || g.isEnd || Math.hypot(...valuesOf(a)) < 1e-6) {
            continue;
          }
          const others =
            kind === 'cylinder'
              ? [{ n: a, d: term(0) }]
              : near.filter(({ isEnd }, k) => isEnd || (kind === 'sphere' && k > j));
          for (const h of others) {
            const across = math.vdot(a, h.n);
            if (Math.abs(across.v) < 1e-6) {
              continue;
            }
            const c = vmul(
              vadd(vadd(vmul(math.vcross(g.n, h.n), f.d), vmul(math.vcross(h.n, f.n), g.d)), vmul(a, h.d)),
              div(1, across),
            );
            out.push({
              family: 'fillet-revolved',
              label: 'fillet between planes',
              isPieced: true,
              from: [...f.walls, ...g.walls],
              shape:
                kind === 'cylinder'
                  ? { kind, p: c, a, r: radius }
                  : kind === 'sphere'
                    ? { kind, c, r: radius }
                    : { kind, c, a: h.n, major: mul(radius, turns), minor: radius },
              anchors: [],
              xdirs: [f.n, g.n],
            });
          }
        }
      }
    }
    return out;
  };

  /**
   * The chamfers between planes, each made for a face the kernel has: a plane along an edge, through the two lines that
   * are one distance from it along its walls, and one where three edges that stand out meet, through the three points
   * where those lines cross.
   */
  const bevels = function* (
    surfaces: readonly RuleSurface[],
    distance: Term,
    faces: readonly BaseRecord[],
  ): Generator<undefined, RuleSurface[]> {
    const out: RuleSurface[] = [];
    const planes = planesOf(surfaces).map((plane) => ({ ...plane, n0: valuesOf(plane.n) }));
    type Wall = (typeof planes)[number];
    /** The point a distance from each of three planes. */
    const where = (...places: ReadonlyArray<readonly [Wall, Term]>): Vec => {
      const [[f, a], [g, b], [h, c]] = places as readonly [
        readonly [Wall, Term],
        readonly [Wall, Term],
        readonly [Wall, Term],
      ];
      const across = math.vcross(f.n, g.n);
      return vmul(
        vadd(
          vadd(vmul(math.vcross(g.n, h.n), add(f.d, a)), vmul(math.vcross(h.n, f.n), add(g.d, b))),
          vmul(across, add(h.d, c)),
        ),
        div(1, math.vdot(across, h.n)),
      );
    };
    /** Where some walls start and end along an edge at the base; undefined when nothing is known of one. */
    const extentOf = ({ walls }: Wall, way: Vec3): readonly [number, number] | undefined => {
      const points = walls.map(({ bounds }) => bounds);
      const known = points.flatMap((list) => list ?? []).map((q) => dot3(q, way));
      return points.includes(undefined) ? undefined : [Math.min(...known), Math.max(...known)];
    };
    // oxlint-disable-next-line max-params -- a plane, its walls, the directions in it and what its face is in.
    const offer = (
      p: Vec,
      n: Vec,
      walls: readonly Wall[],
      xdirs: readonly Vec[],
      bounds: readonly Vec3[] | undefined,
    ): void => {
      const from = walls.flatMap((wall) => wall.walls);
      const label = `chamfer between ${walls.map((wall) => wall.walls[0]!.label).join(', ')}`;
      out.push({
        family: 'chamfer',
        label,
        isPieced: true,
        isFlat: true,
        from,
        shape: { kind: 'plane', p, n },
        anchors: [],
        xdirs,
        bounds,
      });
    };
    for (const { kind, origin, z } of faces) {
      if (kind !== 'plane') {
        continue;
      }
      yield;
      const isIn = (p: Vec, n: Vec): boolean =>
        length3(cross3(unit3(valuesOf(n)), z)) < 1e-9 && Math.abs(dot3(sub3(valuesOf(p), origin), z)) < 1e-6;
      for (const [i, f] of planes.entries()) {
        for (const g of planes.slice(i + 1)) {
          // It leans as far from one wall as from the other, and runs along their edge.
          const lean = Math.abs(dot3(f.n0, z));
          const way = cross3(f.n0, g.n0);
          if (
            lean > 1 - 1e-9 ||
            Math.abs(lean - Math.abs(dot3(g.n0, z))) > 1e-9 ||
            length3(way) < 1e-6 ||
            Math.abs(dot3(way, z)) > 1e-9
          ) {
            continue;
          }
          const a = math.vcross(f.n, g.n);
          const along = math.vunit(a);
          const [onF, onG] = [math.vcross(along, f.n), math.vcross(along, g.n)];
          const edge = vmul(
            vadd(vmul(math.vcross(g.n, a), f.d), vmul(math.vcross(a, f.n), g.d)),
            div(1, math.vdot(a, a)),
          );
          for (const [s, t] of [
            [1, 1],
            [1, -1],
            [-1, 1],
            [-1, -1],
          ] as const) {
            const n = math.vcross(a, math.vsub(vmul(onF, s), vmul(onG, t)));
            const p = vadd(edge, vmul(onF, mul(distance, s)));
            if (isIn(p, n)) {
              // Level with its edge, and no longer than either wall but for the corner it may have at each end.
              const way = valuesOf(along);
              const spans = [extentOf(f, way), extentOf(g, way)];
              const [one, other] = spans;
              const ends = one &&
                other && [Math.max(one[0], other[0]) - distance.v, Math.min(one[1], other[1]) + distance.v];
              const sides = [p, vadd(edge, vmul(onG, mul(distance, t)))].map((q) => valuesOf(q));
              offer(
                p,
                n,
                [f, g],
                [a],
                ends?.flatMap((at) => sides.map((q) => add3(q, scale3(way, at - dot3(q, way))))),
              );
            }
          }
        }
      }
      // The kernel puts the corner's origin on one of its three points.
      const off = (wall: Wall): number => dot3(wall.n0, origin) - wall.d.v;
      for (const f of planes.filter((wall) => Math.abs(off(wall)) < 1e-6)) {
        const near = planes.filter((wall) => {
          const sine = length3(cross3(f.n0, wall.n0));
          return sine > 1e-6 && Math.abs(Math.abs(off(wall)) - distance.v * sine) < 1e-6;
        });
        for (const [i, g] of near.entries()) {
          for (const h of near.slice(i + 1)) {
            if (Math.abs(dot3(cross3(f.n0, g.n0), h.n0)) < 1e-6) {
              continue;
            }
            const [inG, inH] = [Math.sign(off(g)), Math.sign(off(h))];
            const sineOf = (a: Wall, b: Wall): Term => mul(distance, math.vlen(math.vcross(a.n, b.n)));
            const [fg, fh, gh] = [sineOf(f, g), sineOf(f, h), sineOf(g, h)];
            const first = where([f, term(0)], [g, mul(fg, inG)], [h, mul(fh, inH)]);
            for (const inF of [1, -1]) {
              const second = where([f, mul(fg, inF)], [g, term(0)], [h, mul(gh, inH)]);
              const third = where([f, mul(fh, inF)], [g, mul(gh, inG)], [h, term(0)]);
              const n = math.vcross(math.vsub(second, first), math.vsub(third, first));
              if (isIn(first, n)) {
                offer(
                  first,
                  n,
                  [f, g, h],
                  [math.vsub(second, first), math.vsub(third, first)],
                  [first, second, third].map((q) => valuesOf(q)),
                );
              }
            }
          }
        }
      }
    }
    return out;
  };

  /** Whether a solid is made of extrusions alone. */
  const isPrism = ({ region }: RuleSolid): boolean =>
    region !== undefined && !leavesOf(region).some(({ isTurned }) => isTurned);

  /** A fillet, or a chamfer: what a blend makes of each edge it may be on. */
  // oxlint-disable-next-line max-params -- the solid, the radius or the distance, the clauses, which of the two it is and where its operation is.
  const blend = function* (
    operand: RuleSolid,
    radius: Term,
    clauses: readonly FinderClause[],
    isFlat: boolean,
    index: number,
  ): Generator<undefined, RuleSolid> {
    const verb = isFlat ? 'chamfer' : 'fillet';
    guard(`${verb}: ${isFlat ? 'distance' : 'radius'} > 0`, radius);
    for (const { turn } of operand.corners) {
      const [sine] = turn();
      if (Math.abs(sine.v) > 1e-9 && Math.abs(sine.v) < smoothTurn.round) {
        mark(
          [sine],
          'no-guard',
          `${verb}: a corner that turns by a sine of ${said(Math.abs(sine.v))}, which the kernel may take for smooth`,
        );
      }
    }
    const made: RuleSurface[] = [];
    const axes: Axis[] = [];
    for (const surface of operand.surfaces) {
      const axis = axisOf(math, surface.shape);
      if (axis && !axes.some((known) => revolvesAbout(math, surface.shape, known))) {
        axes.push(axis);
      }
    }
    for (const axis of axes) {
      const members = operand.surfaces.filter((surface) => revolvesAbout(math, surface.shape, axis));
      for (let i = 0; i < members.length; i += 1) {
        for (let j = i + 1; j < members.length; j += 1) {
          yield;
          const from = [members[i]!, members[j]!] as const;
          if (isFlat && (from[0].shape.kind === 'plane') === (from[1].shape.kind === 'plane')) {
            // The kernel makes no cone between two walls of which neither is flat.
            continue;
          }
          const [first, second] = from.map(({ shape, way }) => {
            const line = meridianIn(math, shape, axis);
            // The way the outline runs, which a wall that comes to lean the other way keeps: a cone's own does not.
            return line.kind === 'line' ? { ...line, direction: way ?? line.direction } : undefined;
          });
          if (!first || !second) {
            continue;
          }
          const across = cross2(first.direction, second.direction);
          if (Math.abs(across.v) < 1e-12) {
            continue;
          }
          const lengths = [math.hypot(...first.direction), math.hypot(...second.direction)] as const;
          const turn = sub(div(held(across), mul(...lengths)), smoothTurn.round);
          const common = {
            turn,
            from,
            isPieced: isPrism(operand) || undefined,
            xdirs: [],
          };
          if (isFlat) {
            const t = div(cross2(sub2(second.point, first.point), second.direction), across);
            const corner = along2(first.point, first.direction, t);
            const isFirst = from[0].shape.kind === 'plane';
            const [flat, wall] = isFirst ? [first, second] : [second, first];
            const [flatLength, wallLength] = isFirst ? lengths : [lengths[1], lengths[0]];
            for (const s1 of [1, -1]) {
              const rim = along2(corner, flat.direction, div(mul(radius, s1), flatLength));
              const left = capRoom(math, rim[0]);
              if (left.v <= 0) {
                continue;
              }
              for (const s2 of [1, -1]) {
                const foot = along2(corner, wall.direction, div(mul(radius, s2), wallLength));
                const centres = [foot, rim].map(([, z]) => vadd(axis.point, vmul(axis.direction, z))) as [Vec, Vec];
                made.push({
                  ...common,
                  family: 'chamfer',
                  label: `chamfer ${from[0].label} / ${from[1].label} (${String(s1)}, ${String(s2)})`,
                  isFlat: true,
                  // The kernel makes no chamfer that goes past the axis.
                  turn: math.min(turn, left),
                  shape: {
                    kind: 'cone',
                    p: centres[0],
                    a: axis.direction,
                    r: foot[0],
                    slope: div(sub(rim[0], foot[0]), sub(rim[1], foot[1])),
                  },
                  anchors: [centres[1]],
                  bounds: centres.map((q) => valuesOf(q)),
                });
              }
            }
            continue;
          }
          const offset = (line: typeof first, sign: number): P2 => {
            const [dx, dy] = line.direction;
            return along2(line.point, [dy, neg(dx)], div(mul(radius, sign), math.hypot(dx, dy)));
          };
          for (const s1 of [1, -1]) {
            for (const s2 of [1, -1]) {
              const p1 = offset(first, s1);
              const p2 = offset(second, s2);
              const t = div(cross2(sub2(p2, p1), second.direction), across);
              const centre = along2(p1, first.direction, t);
              if (centre[0].v <= 0) {
                continue;
              }
              made.push({
                ...common,
                family: 'fillet-revolved',
                label: `fillet ${from[0].label} / ${from[1].label} (${String(s1)}, ${String(s2)})`,
                // Between the sides it touches, each taken the way that has the blend on one hand.
                rest: () =>
                  sub(2 * Math.PI, math.atan2(abs(across), mul(dot2(first.direction, second.direction), s1 * s2))),
                shape: {
                  kind: 'torus',
                  c: vadd(axis.point, vmul(axis.direction, centre[1])),
                  a: axis.direction,
                  major: centre[0],
                  minor: radius,
                },
                anchors: [],
              });
            }
          }
        }
      }
    }
    const flat = isPrism(operand)
      ? isFlat
        ? yield* bevels(operand.surfaces, radius, facesAfter(index))
        : blends(operand.surfaces, radius, facesAfter(index))
      : [];
    return {
      ...operand,
      surfaces: [...operand.surfaces, ...made, ...flat],
      ...described(rounded(operand, radius, clauses, isFlat)),
      // No guard says what an offset or a blend of these does.
      joined: flat.length > 0 ? verb : operand.joined,
    };
  };

  /** The rims and the straight sides of the outlines of a solid that turn about an axis. */
  const rimsOf = ({ profiles }: RuleSolid): Pick<Blended, 'rims' | 'walls'> => {
    const rims = new Map<string, Rim>();
    const walls: RimWall[] = [];
    for (const [at, { outline, plane, isTurned }] of profiles.entries()) {
      const drawn = isTurned ? drawnOf(outline) : [];
      for (const [index, { kind, a, b }] of drawn.entries()) {
        rims.set(`${String(at)}.${String(index)}`, {
          centre: vadd(plane.origin, vmul(plane.y, a[1])),
          axis: plane.y,
          radius: a[0],
          turn: () => turnBetween(drawn.at(index - 1)!, drawn[index]!),
        });
        if (kind === 'line') {
          const next = (index + 1) % drawn.length;
          walls.push({ ends: [a, b], rims: [`${String(at)}.${String(index)}`, `${String(at)}.${String(next)}`] });
        }
      }
    }
    return { rims, walls };
  };

  /** The surfaces of two solids as those of one. */
  const both = (first: RuleSolid, second: RuleSolid, joined: string): RuleSolid => ({
    surfaces: [...first.surfaces, ...second.surfaces],
    ...((first.nets ?? second.nets) ? { nets: [...(first.nets ?? []), ...(second.nets ?? [])] } : {}),
    aux: [...first.aux, ...second.aux],
    corners: [...first.corners, ...second.corners],
    profiles: [...first.profiles, ...second.profiles],
    ...described(first.why ?? second.why ?? `solids side by side`),
    joined,
  });
  /** Two solids that stay two: a face of one says nothing of the other. */
  const grouped = (first: RuleSolid, second: RuleSolid, joined: string): RuleSolid => ({
    ...both(first, second, joined),
    members: [first, second].flatMap(({ members, surfaces }) => members ?? [surfaces]),
  });

  /** How a solid is moved: its points, its directions, and its points at the base as plain numbers. */
  type Move = Readonly<{
    family: LiftFamilyName;
    at: (q: Vec) => Vec;
    turned?: (d: Vec) => Vec;
    atBase: (q: Vec3) => Vec3;
    /** Whether it is a mirror, in which every outline goes round the other way. */
    isMirror?: boolean;
  }>;
  const place = (operand: RuleSolid, { family, at, turned = (d) => d, atBase, isMirror }: Move): RuleSolid => {
    const shapeOf = (shape: RuleShape): RuleShape => {
      switch (shape.kind) {
        case 'plane': {
          return { ...shape, p: at(shape.p), n: turned(shape.n) };
        }
        case 'sphere': {
          return { ...shape, c: at(shape.c) };
        }
        case 'torus': {
          return { ...shape, c: at(shape.c), a: turned(shape.a) };
        }
        default: {
          return { ...shape, p: at(shape.p), a: turned(shape.a) };
        }
      }
    };
    const move = (surface: RuleSurface): RuleSurface => ({
      ...surface,
      family,
      source: surface,
      shape: shapeOf(surface.shape),
      anchors: surface.anchors.map((q) => at(q)),
      xdirs: surface.xdirs.map((d) => turned(d)),
      bounds: surface.bounds?.map((q) => atBase(q)),
    });
    const surfaces = new Map(operand.surfaces.map((surface) => [surface, move(surface)]));
    const movedLeaf = (leaf: Leaf): Leaf => {
      const { origin, x, y, n } = leaf.plane;
      // A plane seen from its other side has its outline as it was, and the depth the other way.
      const over = isMirror ? -1 : 1;
      return {
        ...leaf,
        plane: { origin: at(origin), x: turned(x), y: turned(y), n: vmul(turned(n), over) },
        depth: mul(leaf.depth, over),
        span: leaf.span && [mul(leaf.span[0], over), mul(leaf.span[1], over)],
        rounds: leaf.rounds?.map((round) => ({ ...round, at: at(round.at) })),
        caps: leaf.caps && [surfaces.get(leaf.caps[0])!, surfaces.get(leaf.caps[1])!],
        source: leaf.source ?? leaf,
      };
    };
    const moved = (region: Region): Region =>
      'parts' in region ? { ...region, parts: [moved(region.parts[0]), moved(region.parts[1])] } : movedLeaf(region);
    for (const surface of surfaces.values()) {
      (surface as { from?: RuleSurface['from'] }).from = surface.from?.map((wall) => surfaces.get(wall)!);
    }
    return {
      ...operand,
      surfaces: [...surfaces.values()],
      members: operand.members?.map((member) => member.map((surface) => surfaces.get(surface)!)),
      ...(operand.nets
        ? {
            nets: operand.nets.map((net) => ({
              ...net,
              poles: net.poles.map((pole) => ({ ...pole, at: at(pole.at) })),
            })),
          }
        : {}),
      aux: operand.aux.map((surface) => move(surface)),
      corners: operand.corners.map((corner) => ({ ...corner, p: at(corner.p), d: turned(corner.d) })),
      profiles: operand.profiles.map((leaf) => movedLeaf(leaf)),
      ...(operand.region && described(isMirror ? 'a mirrored solid' : moved(operand.region))),
    };
  };

  const translate = (d: Vec): Move => ({
    family: 'translate',
    at: (q) => vadd(q, d),
    atBase: (q) => add3(q, valuesOf(d)),
  });

  /** A turn by an angle in degrees, about an axis given by a point and a direction. */
  const rotate = (angle: Term, from: Vec, direction: Vec): Move => {
    const turn = tape.live(angle) ? undefined : quarterTurns.get(((angle.v % 360) + 360) % 360);
    const radians = mul(angle, Math.PI / 180);
    const [s, c] = turn ? [term(turn[0]), term(turn[1])] : [math.sin(radians), math.cos(radians)];
    const k = math.vunit(direction);
    const [start, axis] = [valuesOf(from), valuesOf(k)];
    // Rodrigues' formula.
    const turned = (d: Vec): Vec =>
      vadd(vadd(vmul(d, c), vmul(math.vcross(k, d), s)), vmul(k, mul(math.vdot(k, d), sub(1, c))));
    return {
      family: 'turn',
      at: (q) => vadd(from, turned(math.vsub(q, from))),
      turned,
      atBase(q) {
        const d = sub3(q, start);
        const across = add3(scale3(d, c.v), scale3(cross3(axis, d), s.v));
        return add3(start, add3(across, scale3(axis, dot3(axis, d) * (1 - c.v))));
      },
    };
  };

  /** What an operation moves the last solid by; undefined when it moves none. */
  const moveOf = (rule: LiftRuleName | undefined, args: TracedOperation['args']): Move | undefined => {
    switch (rule) {
      case 'solid.translate': {
        return translate(vector(args[0]));
      }
      case 'solid.rotate': {
        return rotate(scalar(args[0]), vector(args[1] ?? [0, 0, 0]), vector(args[2] ?? [0, 0, 1]));
      }
      case 'solid.mirror': {
        const n = planeNormal(args[0]);
        if (!n) {
          throw new NoRule(`plane ${quoted(args[0])} has no rule`);
        }
        const from = vector(args[1] ?? [0, 0, 0]);
        const turned = (d: Vec): Vec => math.vsub(d, vmul(kv(n), mul(math.vdot(d, kv(n)), 2)));
        return {
          family: 'turn',
          at: (q) => vadd(from, turned(math.vsub(q, from))),
          turned,
          atBase: (q) => sub3(q, scale3(n, 2 * dot3(sub3(q, valuesOf(from)), n))),
          isMirror: true,
        };
      }
      default: {
        return undefined;
      }
    }
  };

  /**
   * The kernel's faces as they lie about the last solid right after an operation: the table has each face where the
   * moves that follow leave it. Those moves are undone, last first.
   */
  const facesAfter = (index: number): readonly BaseRecord[] => {
    const moves: Move[] = [];
    // How many solids are on the stack above this one, or above the one it became a part of.
    let above = 0;
    for (const { op, args } of input.operations.slice(index + 1)) {
      const rule = input.rules.get(op);
      if (rule === undefined) {
        // From here on the stacks are opaque.
        break;
      }
      if (rule === 'solid.extrude' || rule === 'solid.revolve' || rule === 'solid.sphere') {
        above += 1;
      } else if (
        rule === 'solid.group' ||
        rule === 'solid.fuse' ||
        rule === 'solid.cut' ||
        rule === 'solid.intersect'
      ) {
        above = Math.max(above - 1, 0);
      } else if (above === 0) {
        const move = moveOf(rule, args);
        if (move) {
          moves.push(move);
        }
      }
    }
    if (moves.length === 0) {
      return faces;
    }
    // A move keeps lengths: where it takes the origin and the axes is all of it, and its inverse is the transpose.
    const to = (q: Vec3): Vec3 => {
      let at = q;
      for (const { atBase } of moves) {
        at = atBase(at);
      }
      return at;
    };
    const origin = to([0, 0, 0]);
    const axes = (
      [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ] as const
    ).map((axis) => sub3(to([...axis]), origin));
    const turnedBack = (d: Vec3): Vec3 => [dot3(axes[0]!, d), dot3(axes[1]!, d), dot3(axes[2]!, d)];
    return faces.map((face) => ({
      ...face,
      origin: turnedBack(sub3(face.origin, origin)),
      x: turnedBack(face.x),
      y: turnedBack(face.y),
      z: turnedBack(face.z),
    }));
  };

  // Every number on the interpreter's stacks: what an operation with no rule may act on.
  const stackNumbers = (
    stacks: Readonly<{
      solids: readonly RuleSolid[];
      drawings: readonly Drawing[];
      sketches: readonly Sketch[];
    }>,
  ): Term[] => [
    ...stacks.solids.flatMap((solid) => numbersOf(solid)),
    ...stacks.drawings.flatMap((drawing) => drawingNumbers(drawing)),
    ...stacks.sketches.flatMap((sketch) => [...drawingNumbers(sketch.drawing), ...Object.values(sketch.plane).flat()]),
    ...(pen
      ? [
          ...pen.segments.flatMap((segment) => segmentNumbers(segment)),
          ...pen.splines.flat().flat(),
          ...pen.current,
          ...pen.start,
          ...pen.direction,
        ]
      : []),
  ];

  /** The last of a stack, which an operation acts on. */
  const take = <T>(stack: T[]): T => {
    const last = stack.pop();
    if (!last) {
      throw new NoRule('nothing to act on');
    }
    return last;
  };

  // ---- the stream
  const { operations } = input;
  // Set by the first operation with no rule: the kernel's shapes are then no longer what the stacks model.
  let opaque: string | undefined;
  for (let index = 0; index < operations.length; index += 1) {
    yield;
    const operation: TracedOperation = operations[index]!;
    const rule = input.rules.get(operation.op);
    const { args } = operation;
    if (opaque !== undefined) {
      // After an operation with no rule nothing is interpreted: every parameter an operation reads is first-order.
      mark([], 'no-rule', `${operation.op}: after ${opaque}`, args);
      continue;
    }
    const before = {
      solids: [...solids],
      drawings: [...drawings],
      sketches: [...sketches],
    };
    try {
      if (isClause(rule)) {
        // A clause with no consuming operation before it: its selection is not consumed by a lifted operation.
        continue;
      }
      switch (rule) {
        case 'draw': {
          pen = {
            start: point2(args[0] ?? [0, 0]),
            current: [term(0), term(0)],
            direction: [term(1), term(0)],
            segments: [],
            splines: [],
          };
          pen.current = pen.start;
          break;
        }
        case 'pen.moveTo': {
          const p = needPen();
          if (p.segments.length + p.splines.length > 0) {
            throw new NoRule('a pen that moves after it has drawn has no rule');
          }
          p.start = point2(args[0]);
          p.current = p.start;
          break;
        }
        case 'pen.bezierTo': {
          const p = needPen();
          const [end, ...controls] = args.map((item) => point2(item));
          p.splines.push([p.current, ...controls, end!]);
          p.direction = sub2(end!, controls.at(-1) ?? p.current);
          p.current = end!;
          break;
        }
        case 'pen.lineTo': {
          lineTo(point2(args[0]));
          break;
        }
        case 'pen.line': {
          lineBy(point2(args));
          break;
        }
        case 'pen.hLine': {
          lineBy([scalar(args[0]), term(0)]);
          break;
        }
        case 'pen.vLine': {
          lineBy([term(0), scalar(args[0])]);
          break;
        }
        case 'pen.hLineTo': {
          lineTo([scalar(args[0]), needPen().current[1]]);
          break;
        }
        case 'pen.vLineTo': {
          lineTo([needPen().current[0], scalar(args[0])]);
          break;
        }
        case 'pen.threePointsArcTo': {
          const end = point2(args[0]);
          arcThrough(end, sub2(point2(args[1]), needPen().current));
          break;
        }
        case 'pen.sagittaArc': {
          // The library draws it through the point that far off the middle of the chord, to its left.
          const d = point2(args);
          const off = div(scalar(args[2]), math.hypot(...d));
          arcThrough(along2(needPen().current, d, term(1)), [
            sub(div(d[0], 2), mul(d[1], off)),
            add(div(d[1], 2), mul(d[0], off)),
          ]);
          break;
        }
        case 'pen.tangentArc':
        case 'pen.tangentArcTo': {
          const p = needPen();
          const d = rule === 'pen.tangentArc' ? point2(args) : sub2(point2(args[0]), p.current);
          const length = math.hypot(...p.direction);
          const normal: P2 = [div(neg(p.direction[1]), length), div(p.direction[0], length)];
          const rise = dot2(d, normal);
          const s = div(dot2(d, d), mul(rise, 2));
          const end: P2 = along2(p.current, d, term(1));
          arcTo(end, along2(p.current, normal, s), div(rise, math.hypot(...d)));
          break;
        }
        case 'pen.close': {
          lineTo(needPen().start);
          const { segments, splines } = needPen();
          finish(segments, false);
          if (splines.length > 0) {
            drawings.push({ ...take(drawings), splines, why: 'a free-form side' });
          }
          break;
        }
        case 'pen.closeWithMirror': {
          const p = needPen();
          if (p.splines.length > 0) {
            throw new NoRule('a mirrored free-form side has no rule');
          }
          const [a, b] = [p.start, p.current];
          // Back from the end to the start, so that the outline goes round once.
          const mirrored = p.segments.toReversed().map((segment) => {
            const back = mapSegment(segment, (q) => mirrorAcross(q, a, b));
            return { ...back, a: back.b, b: back.a };
          });
          finish([...p.segments, ...mirrored], false, [[a, b]]);
          break;
        }
        case 'drawing.mirror':
        case 'drawing.translate': {
          const by = point2(args[0]);
          drawings.push(
            mapDrawing(take(drawings), (q) =>
              rule === 'drawing.mirror' ? across2(q, by) : [add(q[0], by[0]), add(q[1], by[1])],
            ),
          );
          break;
        }
        case 'drawing.mirrorInLine': {
          const [direction, from] = [point2(args[0]), point2(args[1] ?? [0, 0])];
          const to = along2(from, direction, term(1));
          drawings.push(mapDrawing(take(drawings), (q) => mirrorAcross(q, from, to), undefined, true));
          break;
        }
        case 'drawing.scale': {
          const factor = scalar(args[0]);
          const centre = point2(args[1] ?? [0, 0]);
          guard('scale: factor > 0', factor);
          if (factor.v <= 0) {
            throw new NoRule('a scale that turns a drawing over has no rule');
          }
          drawings.push(mapDrawing(take(drawings), (q) => along2(centre, sub2(q, centre), factor), factor));
          break;
        }
        case 'drawing.offset': {
          drawings.push(offsetOf(take(drawings), scalar(args[0])));
          break;
        }
        case 'drawing.fuse':
        case 'drawing.cut': {
          const b = take(drawings);
          const a = take(drawings);
          const isCut = rule === 'drawing.cut';
          const hasHole = b.outlines.some((outline) => outline.isCut);
          drawings.push({
            segments: [...a.segments, ...b.segments],
            ...((a.splines ?? b.splines) ? { splines: [...(a.splines ?? []), ...(b.splines ?? [])] } : {}),
            why: a.why ?? b.why ?? (hasHole ? 'a tool that has a hole itself' : undefined),
            construction: [...a.construction, ...b.construction],
            outlines: [...a.outlines, ...b.outlines.map((outline) => ({ ...outline, isCut }))],
          });
          break;
        }
        case 'drawing.rectangle':
        case 'drawing.roundedRectangle': {
          const hw = div(scalar(args[0]), 2);
          const hh = div(scalar(args[1]), 2);
          const r = rule === 'drawing.rectangle' ? term(0) : scalar(args[2] ?? 0);
          if (tape.live(r) && r.v <= 0) {
            throw new NoRule('a radius of 0 at the base has no rule');
          }
          // The kernel turns the face of a box over that is under 4.2e-6 as long one way as the other, and the boolean it
          // is a tool of loses the solid.
          guard('rectangle: not too narrow for its width', sub(hh, mul(hw, 1e-5)));
          const cx = sub(hw, r);
          const cy = sub(hh, r);
          const corner = (sx: number, sy: number): Segment => {
            const c: P2 = [mul(cx, sx), mul(cy, sy)];
            const across: P2 = [mul(hw, sx), c[1]];
            const along: P2 = [c[0], mul(hh, sy)];
            const [a, b] = sx === sy ? [across, along] : [along, across];
            return { kind: 'arc', c, r, a, b, turn: 1 };
          };
          const corners = [corner(1, -1), corner(1, 1), corner(-1, 1), corner(-1, -1)];
          const segments = corners.flatMap((arc, at): Segment[] => [
            { kind: 'line', a: corners.at(at - 1)!.b, b: arc.a },
            arc,
          ]);
          const kept = r.v > 0 ? segments : segments.filter((segment) => segment.kind === 'line');
          let isSlot = false;
          for (const [name, side] of r.v > 0
            ? ([
                ['width', cx],
                ['length', cy],
              ] as const)
            : []) {
            // Two sides may have no length, as those of a slot: such an outline is looked at as one drawn by hand is.
            if (Math.abs(side.v) < 1e-7) {
              isSlot = true;
            } else {
              guard(`rectangle: ${name} > 0`, side);
            }
          }
          finish(kept, !isSlot);
          break;
        }
        case 'drawing.circle': {
          const r = scalar(args[0]);
          const centre: P2 = [term(0), term(0)];
          const start: P2 = [r, term(0)];
          // The library draws two halves, which meet on a line through the centre.
          finish([{ kind: 'arc', c: centre, r, a: start, b: start, turn: 1 }], true, [[centre, start]]);
          break;
        }
        case 'sketch.onPlane': {
          const drawing = take(drawings);
          const name = args[0] ?? 'XY';
          const n = planeNormal(name);
          if (!n) {
            throw new NoRule(`plane ${quoted(name)} has no rule`);
          }
          const x = axisNamed((name as string)[0]);
          const y = cross3(n, x);
          sketches.push({
            drawing,
            plane: {
              origin: Array.isArray(args[1]) ? vector(args[1]) : vmul(kv(n), scalar(args[1] ?? 0)),
              x: kv(x),
              y: kv(y),
              n: kv(n),
            },
          });
          break;
        }
        case 'solid.extrude': {
          solids.push(madeAsOne(extrude(take(sketches), scalar(args[0]))));
          break;
        }
        case 'solid.revolve': {
          const [axis = 'Z', ...others] = args;
          // An angle that a parameter moves is a whole turn at the base alone.
          const angle = isLiftExpression(axis) ? lower(axis) : undefined;
          const isWhole = angle?.v === 360 && !tape.live(angle);
          solids.push(madeAsOne(revolve(take(sketches), others.length === 0 && (isWhole ? 'Z' : axis))));
          break;
        }
        case 'solid.shell':
        case 'solid.fillet':
        case 'solid.chamfer': {
          const operand = take(solids);
          if (operand.nets) {
            throw new NoRule('a shell or a blend of a free-form side has no rule');
          }
          const amount = scalar(args[0]);
          const clauses: FinderClause[] = [];
          let elements: 'faces' | 'edges' | undefined;
          while (index + 1 < operations.length) {
            const next = input.rules.get(operations[index + 1]!.op)!;
            if (!isClause(next)) {
              break;
            }
            elements = next.startsWith('faces.') ? 'faces' : 'edges';
            clauses.push({ rule: next, args: operations[index + 1]!.args });
            index += 1;
          }
          const isBlend = rule !== 'solid.shell';
          const isFlat = rule === 'solid.chamfer';
          const radius = isBlend && isPrism(operand) ? amount : undefined;
          const numbers = [amount, ...numbersOf(operand)];
          // The same again of a solid that is the same comes out the same: one name for both.
          const name = [
            rule,
            ...numbers.map(({ r }) => r),
            ...clauses.flatMap((clause) => [clause.rule, clause.args.map((value) => nameOf(value))]),
          ].join(' ');
          const offer = offers.get(name) ?? numbers;
          offers.set(name, offer);
          if (elements ?? radius) {
            finders.push({
              operation: operation.op,
              elements: elements ?? 'edges',
              clauses,
              operand,
              consumes: [amount],
              radius,
              isFlat,
              offer,
            });
          }
          if (operand.joined !== undefined && !radius) {
            // The rules offset and blend what one feature made; over a boolean their guards are not complete.
            mark(offer, 'no-guard', `boolean:${operand.joined}`);
          }
          if (!isBlend && operand.surfaces.some((surface) => surface.isFlat)) {
            // Moved into the wall, a chamfer gets narrower until the walls beside it meet: no guard says when.
            mark(offer, 'no-guard', 'a shell of a chamfer');
          }
          const made = isBlend
            ? yield* blend(operand, amount, clauses, isFlat, index)
            : shell(operand, amount, clauses);
          const fillets = [...(operand.blended ?? [])];
          if (isBlend && operand.profiles.some(({ isTurned }) => isTurned)) {
            fillets.push({ operation: operation.op, radius: amount, isFlat, clauses, operand, ...rimsOf(operand) });
            blended.push(fillets);
          }
          if (made.surfaces.length === operand.surfaces.length) {
            mark(offer, 'no-guard', `a ${isFlat ? 'chamfer' : 'fillet'} that made no face`);
          }
          solids.push({
            ...made,
            blended: fillets,
            surfaces: made.surfaces.map((surface, at) =>
              at < operand.surfaces.length ? surface : { ...surface, offer },
            ),
          });
          break;
        }
        case 'solid.translate':
        case 'solid.rotate':
        case 'solid.mirror': {
          const operand = take(solids);
          solids.push(place(operand, moveOf(rule, args)!));
          break;
        }
        case 'solid.sphere': {
          const r = scalar(args[0]);
          guard('sphere: radius > 0', r);
          const shape: RuleShape = { kind: 'sphere', c: kv([0, 0, 0]), r };
          const surface: RuleSurface = { family: 'sphere', label: 'sphere', shape, anchors: [], xdirs: [] };
          solids.push({ surfaces: [surface], aux: [], ...noOutline, why: 'a sphere' });
          break;
        }
        case 'solid.group': {
          const operand = take(solids);
          solids.push(grouped(take(solids), operand, operation.op));
          break;
        }
        case 'solid.fuse':
        case 'solid.cut':
        case 'solid.intersect': {
          const operand = take(solids);
          const receiver = take(solids);
          const how = { cut: rule === 'solid.cut', ...(rule === 'solid.intersect' ? { common: true } : {}) };
          booleans.push({ operation: operation.op, ...how, operands: [receiver, operand] });
          for (const f of receiver.nets ?? []) {
            for (const g of operand.nets ?? []) {
              // Two free-form sides that are one at the base: where they part, one comes out of the other.
              if (f.poles.every(({ at }) => g.poles.some((pole) => isNear(valuesOf(at), valuesOf(pole.at), 1e-7)))) {
                mark([...netNumbers(f), ...netNumbers(g)], 'equality', `${operation.op}: two free-form sides are one`);
              }
            }
          }
          const { region: left } = receiver;
          const { region: right } = operand;
          const joined = both(receiver, operand, operation.op);
          if (left && right) {
            for (const surface of joined.surfaces) {
              // The outline of a hollow has guards of its own: two faces on one side of it are the other solid's doing.
              (surface as { isPieced?: true }).isPieced = true;
            }
          }
          solids.push({
            ...joined,
            // The outline of an extrusion is looked at with its faces.
            profiles: joined.profiles.filter(({ isTurned }) => isTurned),
            ...(left && right ? described({ ...how, parts: [left, right] }) : {}),
          });
          break;
        }
        default: {
          throw new NoRule(`"${operation.op}" has no rule`);
        }
      }
    } catch (error) {
      if (!(error instanceof NoRule) && !(error instanceof Unliftable)) {
        throw error;
      }
      const isRead = error instanceof Unliftable && error.reason === 'geometry-read';
      mark([], isRead ? 'geometry-read' : 'no-rule', `${operation.op}: ${error.message}`, args);
      // The operation acts on shapes the rules no longer model: every number on the stacks before it (and after it,
      // for what it pushed before failing) may move a face it made, and from here on the stacks are opaque (D27).
      opaque = operation.op;
      const numbers = [...stackNumbers(before), ...stackNumbers({ solids, drawings, sketches })];
      mark(numbers, 'no-rule', `${operation.op}: no rule`);
    }
  }
  // A boolean looks at the outlines of its operands; those of every other solid are looked at here.
  booleans.push(...solids.map((solid) => ({ operation: 'outline', operands: [solid], profiles: solid.profiles })));
  return { solids, finders, booleans, blended, opaque: opaque !== undefined, guards, marks, identities, reached };
}
