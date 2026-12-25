/**
 * The rule vocabulary and its interpreter: profiles of lines and arcs, sketches on standard planes, straight
 * extrusion, full revolution, shell, fillets between coaxial surfaces of revolution, translation and booleans as
 * pass-through. Each operation family proposes surfaces as expressions over the slots, from the operation's recorded
 * arguments. Topology is never predicted: the kernel's table at the base says which surfaces exist.
 */
import { createLowering, isLiftExpression, pointersOf, Unliftable } from '#expression.js';
import type { SlotResolver } from '#expression.js';
import type { BaseRecord } from '#base.js';
import { arithmetic, cross3, dot3, valuesOf } from '#tape.js';
import type { Term, Vec, Vec2, Vec3, Tape } from '#tape.js';
import { axisOf, leastSweep, meridianIn, offsetSurface, revolvesAbout } from '#surfaces.js';
import type { Axis, RuleShape, RuleSurface } from '#surfaces.js';
import type { LiftFamilyName, LiftInput, LiftRuleName, TracedOperation } from '#types.js';
import type { ScalarReason } from '@taucad/scalar-core';

/**
 * Controls that make the lift wrong on purpose, for the tests' negative controls only; not part of the published
 * input. `fillet-revolved` with `meridianOffset: 'horizontal'` offsets the meridian lines horizontally instead of along
 * their normals, which is wrong for any line that is not vertical (X2's wrong-torus control).
 */
export type LiftControls = Readonly<{
  'fillet-revolved'?: Readonly<{ meridianOffset: 'normal' | 'horizontal' }>;
}>;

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
      'pen.close',
      'pen.closeWithMirror',
      'drawing.mirror',
      'drawing.translate',
      'drawing.fuse',
      'drawing.cut',
      'drawing.roundedRectangle',
      'drawing.rectangle',
      'drawing.circle',
      'sketch.onPlane',
    ],
  },
  extrude: { guards: 'complete', rules: ['solid.extrude'] },
  revolve: { guards: 'complete', rules: ['solid.revolve'] },
  shell: { guards: 'complete', rules: ['solid.shell'] },
  'fillet-revolved': { guards: 'complete', rules: ['solid.fillet'] },
  translate: { guards: 'complete', rules: ['solid.translate'] },
  // Every pair of extrusions and solids of revolution across a fuse or a cut is guarded; for a pair no guard describes
  // (a cylinder that crosses another, a ring, what no rule for regions made) every number of both operands is `no-guard`.
  boolean: { guards: 'complete', rules: ['solid.fuse', 'solid.cut'] },
  // Guarded on faces, on the circle edges of solids of revolution (`edges.inBox` on circles about a coordinate axis),
  // and on the edges of extrusions along one axis and of their booleans (all but `edges.ofLength`); elsewhere a clause is not certified and its finder's parameters are `no-guard`.
  finder: {
    guards: 'complete',
    rules: [
      'faces.inPlane',
      'faces.inDirection',
      'faces.parallelTo',
      'edges.inPlane',
      'edges.inDirection',
      'edges.parallelTo',
      'edges.inBox',
      'edges.ofLength',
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
export type Segment =
  | Readonly<{ kind: 'line'; a: P2; b: P2 }>
  | Readonly<{ kind: 'arc'; c: P2; r: Term; a: P2; b: P2; turn: number }>;
/**
 * One closed outline; `simple` when its own guards keep it from touching itself (a circle, a rectangle), `isCut` when it
 * is cut out of those before it.
 */
export type Outline = Readonly<{ segments: readonly Segment[]; simple: boolean; isCut?: boolean }>;
type Drawing = Readonly<{
  segments: readonly Segment[];
  construction: ReadonlyArray<readonly [P2, P2]>;
  /** The outlines a 2D fuse or cut joined, in order; one for a drawing as the pen left it. */
  outlines: readonly Outline[];
}>;
type SketchPlane = Readonly<{ origin: Vec; x: Vec; y: Vec; n: Vec }>;
type Sketch = Readonly<{ drawing: Drawing; plane: SketchPlane }>;

/** One extrusion: a solid with no boolean in it. */
export type Leaf = Readonly<{
  outline: Outline;
  plane: SketchPlane;
  depth: Term;
  /** The translations after the extrusion, first to last. */
  moves: readonly Vec[];
  /** The surfaces of its two ends, at the plane and at the depth; undefined where another outline shares them. */
  caps?: readonly [RuleSurface, RuleSurface] | undefined;
  /** The leaf before any translation. */
  source?: Leaf;
  /** Whether its sides may turn: it stands for the outline alone, which no boolean uses. */
  loose?: true;
  /** Whether it turns about the line `x` = 0 of its plane, and has no depth. */
  isTurned?: boolean;
  /** The fillets of its solid: a point of the plane across the depth that their edges are in, and the radius. */
  rounds?: ReadonlyArray<Readonly<{ at: Vec; radius: Term }>>;
  /** What must stay above zero for it to be this hollow: guards of the first boolean that reads it. */
  needs?: ReadonlyArray<Readonly<{ name: string; value: Term }>>;
  /** Of the hollow of a shell, whose sides need not meet: how far apart the kernel tells two of them. */
  room?: Term;
}>;

/** The set of points of a solid: an extrusion, or two sets fused or cut. */
export type Region = Leaf | Readonly<{ cut: boolean; parts: readonly [Region, Region] }>;

/** The line a corner of a profile sweeps, or passes through where the profile turns about an axis. */
export type Corner = Readonly<{
  p: Vec;
  /** The unit normal of the sketch plane. */
  d: Vec;
  /** Whether a face that is no plane ends there. */
  isRound: boolean;
  /** The sine of the turn the outline makes there; asked for by the rules that rest on it. */
  turn: () => Term;
  /** The cosine of that turn. */
  bend: () => Term;
}>;

/** A solid as the rules know it: the surfaces its faces can lie on. */
export type RuleSolid = Readonly<{
  surfaces: readonly RuleSurface[];
  aux: readonly RuleSurface[];
  /** The corners of its profiles: a vertex on one is that corner, and no other crossing of the same surfaces. */
  corners: readonly Corner[];
  /** Its profiles that were drawn by hand. */
  profiles: readonly Leaf[];
  /** The extrusions it is made of; undefined when a rule made it that the separation guards do not describe. */
  region?: Region | undefined;
  /** The boolean it comes from, when it is no leaf. */
  joined?: string | undefined;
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
  operands: readonly RuleSolid[];
  profiles?: readonly Leaf[];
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
  /** The radius of a fillet on extrusions, which needs room between their faces. */
  radius?: Term | undefined;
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
}>;

/** What the interpreter produced. */
export type Interpretation = Readonly<{
  solids: readonly RuleSolid[];
  finders: readonly FinderUse[];
  booleans: readonly BooleanUse[];
  /** Whether an operation had no rule: no slot that reaches the build is `exact` then. */
  opaque: boolean;
  guards: ReadonlyArray<Readonly<{ name: string; value: Term }>>;
  marks: readonly LiftMark[];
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

/**
 * Every number a solid's candidate surfaces are written with: the values that move its faces.
 * @param solid - The solid.
 * @returns The numbers (constants included).
 */
export function numbersOf(solid: RuleSolid): Term[] {
  return [...solid.surfaces, ...solid.aux].flatMap((surface) =>
    Object.values(surface.shape).flatMap((value: unknown) =>
      Array.isArray(value) ? (value as Term[]) : typeof value === 'object' && value !== null ? [value as Term] : [],
    ),
  );
}

const segmentNumbers = (segment: Segment): Term[] => [
  ...(segment.kind === 'arc' ? [...segment.c, segment.r] : []),
  ...segment.a,
  ...segment.b,
];
const drawingNumbers = (drawing: Drawing): Term[] => [
  ...drawing.segments.flatMap((segment) => segmentNumbers(segment)),
  ...drawing.construction.flat().flat(),
];

/**
 * The sine of a turn the kernel takes for a smooth join: its shell then leaves the solid whole, and its fillet leaves
 * the corner out. 0.1 radians where a face that is no plane ends (`ChFi3d::IsTangentFaces`), 0.00175 between planes
 * (`BRepSweep_Trsf::SetContinuity`). A shell takes the angle whose sine times the wall is up to 0.008 mm for one too
 * (`BRepOffset_MakeOffset`, four times the arc sine of twice its tolerance over the wall).
 */
const smoothTurn = { round: 0.1, plane: 0.002, offset: 0.01 };

/** The tolerance of Replicad's shell, in mm: no wall is thinner, and ends of edges nearer than this are one vertex. */
const shellTolerance = 1e-3;

/** Whether a rule is a clause of a finder. */
const isClause = (rule?: LiftRuleName): rule is LiftRuleName => /^(?:faces|edges)/u.test(rule ?? '');

/** Raised inside the interpreter for an operation it cannot carry. */
class NoRule extends Error {}

/**
 * Interpret the operation stream.
 * @param tape - The tape.
 * @param input - The lift input.
 * @param resolve - The slot of a parameter node.
 * @param faces - The kernel's surfaces at the base.
 * @param controls - Negative controls (tests only).
 * @returns The solids, finders, family guards and marks.
 */
// oxlint-disable-next-line max-lines-per-function, complexity -- one interpreter over the vocabulary.
// oxlint-disable-next-line max-params -- the tape, the input, the slot resolver, the kernel's faces and the controls.
export function* interpret(
  tape: Tape,
  input: LiftInput,
  resolve: SlotResolver,
  faces: readonly BaseRecord[],
  controls: LiftControls = {},
): Generator<undefined, Interpretation> {
  const math = arithmetic(tape);
  const { term, add, sub, mul, div, neg, sqrt, abs, vadd, vmul, kv, held, sub2, dot2, cross2, along2 } = math;
  const lower = createLowering(math, resolve);
  const guards: Array<{ name: string; value: Term }> = [];
  const marks: LiftMark[] = [];
  const reached: Term[] = [];
  const finders: FinderUse[] = [];
  const booleans: BooleanUse[] = [];
  const drawings: Drawing[] = [];
  const sketches: Sketch[] = [];
  const solids: RuleSolid[] = [];
  const horizontalFillet = controls['fillet-revolved']?.meridianOffset === 'horizontal';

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
      throw new NoRule('no number');
    }
    const out = lower(value);
    reached.push(out);
    return out;
  };
  const point = (value: unknown, size: number): Term[] => {
    if (!Array.isArray(value) || value.length < size) {
      throw new NoRule('no point');
    }
    return value.slice(0, size).map((item) => scalar(item));
  };
  const point2 = (value: unknown): P2 => point(value, 2) as unknown as P2;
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
  type Pen = { start: P2; current: P2; direction: P2; segments: Segment[] };
  let pen: Pen | undefined;
  const needPen = (): Pen => {
    if (!pen) {
      throw new NoRule('no pen');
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
  const mirrorAcross = (q: P2, a: P2, b: P2): P2 => {
    const d = sub2(b, a);
    const length2 = dot2(d, d);
    return across2(q, along2(a, d, div(dot2(sub2(q, a), d), length2)));
  };
  const mapSegment = (segment: Segment, f: (q: P2) => P2): Segment => ({
    ...segment,
    ...(segment.kind === 'arc' ? { c: f(segment.c) } : {}),
    a: f(segment.a),
    b: f(segment.b),
  });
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
  const cornersOf = ({ drawing, plane }: Sketch, isTurned: boolean): Corner[] =>
    drawing.outlines.flatMap((outline) => {
      const drawn = drawnOf(outline);
      return drawn.map((segment, index) => {
        const before = drawn.at(index - 1)!;
        return {
          p: lift2(plane, segment.a),
          d: plane.n,
          isRound: isTurned || segment.kind === 'arc' || before.kind === 'arc',
          turn: () => cross2(directionAt(before, 'b'), directionAt(segment, 'a')),
          bend: () => dot2(directionAt(before, 'b'), directionAt(segment, 'a')),
        };
      });
    });

  /** What a sketch gives a solid that is made from it. */
  const outlineOf = (sketch: Sketch, isTurned = false): Pick<RuleSolid, 'corners' | 'profiles'> => ({
    corners: cornersOf(sketch, isTurned),
    profiles: sketch.drawing.outlines
      .filter(({ simple }) => !simple)
      .map((outline) => ({ outline, plane: sketch.plane, depth: term(0), moves: [], loose: true, isTurned })),
  });
  const noOutline = { corners: [], profiles: [] };

  // ---- solids
  const extrude = (sketch: Sketch, depth: Term): RuleSolid => {
    guard('extrude: depth keeps its sign', held(depth));
    const { plane } = sketch;
    const step = vmul(plane.n, depth);
    const surfaces: RuleSurface[] = [];
    const side = (label: string, a: Vec, b: Vec): RuleSurface => {
      const direction = math.vsub(b, a);
      return {
        family: 'extrude',
        label,
        shape: { kind: 'plane', p: a, n: math.vcross(direction, plane.n) },
        anchors: [a, b, vadd(a, step), vadd(b, step)],
        xdirs: [direction, plane.n],
      };
    };
    for (const [index, segment] of drawnOf(sketch.drawing).entries()) {
      if (segment.kind === 'line') {
        surfaces.push(side(`extrude side ${String(index)}`, lift2(plane, segment.a), lift2(plane, segment.b)));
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
      });
    }
    const aux = sketch.drawing.construction.map(([a, b], index) =>
      side(`extrude line ${String(index)}`, lift2(plane, a), lift2(plane, b)),
    );
    const caps: Leaf['caps'] = sketch.drawing.outlines.length === 1 ? [surfaces.at(-2)!, surfaces.at(-1)!] : undefined;
    let region: Region | undefined;
    for (const outline of sketch.drawing.outlines) {
      const leaf: Leaf = { outline, plane, depth, moves: [], caps };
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
      ...outlineOf(sketch),
      region,
      joined: sketch.drawing.outlines.length > 1 ? 'a 2D boolean' : undefined,
    };
  };

  const revolve = (sketch: Sketch): RuleSolid => {
    const { plane } = sketch;
    const axisPoint = kv([0, 0, 0]);
    const z: Vec3 = [0, 0, 1];
    const origin = valuesOf(plane.origin);
    const normal = valuesOf(plane.n);
    if (
      Math.abs(normal[2]) > 1e-12 ||
      Math.hypot(origin[0], origin[1]) > 1e-12 ||
      tape.live(plane.origin[0]) ||
      tape.live(plane.origin[1])
    ) {
      throw new NoRule('revolve has no rule');
    }
    // The in-plane direction perpendicular to the axis is the radial direction of the half-plane.
    const xValues = valuesOf(plane.x);
    const radial = Math.abs(xValues[2]) < 1e-12 ? plane.x : plane.y;
    const meridian = (q: P2): P2 => {
      const p = lift2(plane, q);
      return [math.vdot(p, radial), math.vdot(p, kv(z))];
    };
    const points = sketch.drawing.segments.flatMap((segment) => [meridian(segment.a), meridian(segment.b)]);
    const side = Math.sign(points.reduce((sum, q) => sum + q[0].v, 0)) || 1;
    const rho = (q: P2): Term => mul(q[0], side);
    const zAxis = kv(z);
    const at = (h: Term): Vec => vadd(axisPoint, vmul(zAxis, h));
    const xdirs = [vmul(radial, side)];
    const surfaces: RuleSurface[] = [];
    const same = (a: Term, b: Term): boolean => a.r === b.r || (!tape.live(a) && !tape.live(b) && a.v === b.v);
    for (const [index, segment] of drawnOf(sketch.drawing).entries()) {
      const label = `revolve ${String(index)}`;
      const a = meridian(segment.a);
      const b = meridian(segment.b);
      for (const q of [a, b]) {
        const r = rho(q);
        if (tape.live(r) && Math.abs(r.v) > 1e-12) {
          guard(`${label}: profile point keeps its side of the axis`, held(r));
        } else if (tape.live(r)) {
          mark([r], 'equality', `${label}: profile point on the axis`);
        }
      }
      const [ra, rb] = [rho(a), rho(b)];
      const put = (shape: RuleShape, anchors: readonly Vec[] = []): void => {
        surfaces.push({ family: 'revolve', label, shape, anchors, xdirs, way: [sub(rb, ra), sub(b[1], a[1])] });
      };
      if (segment.kind === 'arc') {
        const c = meridian(segment.c);
        const centre = at(c[1]);
        put(
          !tape.live(c[0]) && Math.abs(c[0].v) < 1e-12
            ? { kind: 'sphere', c: centre, r: segment.r }
            : { kind: 'torus', c: centre, a: zAxis, major: rho(c), minor: segment.r },
        );
      } else if (tape.live(ra) || tape.live(rb) || Math.abs(ra.v) >= 1e-12 || Math.abs(rb.v) >= 1e-12) {
        const p = at(a[1]);
        if (same(a[1], b[1])) {
          put({ kind: 'plane', p, n: zAxis });
        } else if (same(ra, rb)) {
          put({ kind: 'cylinder', p, a: zAxis, r: ra }, [at(b[1])]);
        } else {
          const rise = sub(b[1], a[1]);
          const slope = div(sub(rb, ra), rise);
          guard(`${label}: keeps its rise`, held(rise));
          // To the kernel a line that leaning makes up to 1e-7 mm longer is upright, and one that leans less than
          // 0.00045 is another kind of surface (`GeomAdaptor_SurfaceOfRevolution::GetType`). It may lean either way.
          guard(`${label}: leans`, mul(abs(slope), 0.05));
          put({ kind: 'cone', p, a: zAxis, r: ra, slope }, [at(b[1])]);
        }
      }
    }
    if (sketch.drawing.outlines.length > 1) {
      // No separation guard is written for outlines about an axis.
      const whole = { surfaces, aux: [], ...noOutline };
      booleans.push({ operation: 'a 2D boolean', operands: [whole, whole] });
    }
    const [outline, ...others] = sketch.drawing.outlines;
    /** The same half-plane for every sketch: across the axis and along it. */
    const spun = (q: P2): P2 => {
      const [r, h] = meridian(q);
      return [rho([r, h]), h];
    };
    const y = kv(z);
    const n = cross3(valuesOf(xdirs[0]!), z);
    const isOver = dot3(n, normal) < 0;
    const region: Leaf = {
      outline: {
        ...outline!,
        segments: outline!.segments.map((segment) => {
          const moved = mapSegment(segment, spun);
          return moved.kind === 'arc' && isOver ? { ...moved, turn: -moved.turn } : moved;
        }),
      },
      plane: { origin: axisPoint, x: xdirs[0]!, y, n: kv(n) },
      depth: term(0),
      moves: [],
      isTurned: true,
    };
    return { surfaces, aux: [], ...outlineOf(sketch, true), region: others.length === 0 ? region : undefined };
  };

  /** The outline of the hollow of a shell: every side but an opened one moved into the wall, its ends to its corners. */
  // oxlint-disable-next-line max-params -- the solid, its wall, what is opened and where the guards go.
  const hollowOf = (
    leaf: Leaf,
    thickness: Term,
    isOpened: (...points: Vec[]) => boolean,
    put: (name: string, value: Term) => void = guard,
  ): Leaf => {
    const drawn = drawnOf(leaf.outline);
    let area = 0;
    for (const { a, b, ...segment } of drawn) {
      area += cross2(a, b).v;
      if (segment.kind === 'arc') {
        const [u, w] = [sub2(a, segment.c), sub2(b, segment.c)];
        const whole = 2 * Math.PI;
        // A circle ends where it starts.
        const sweep = (Math.atan2(cross2(u, w).v * segment.turn, dot2(u, w).v) + whole) % whole || whole;
        area += segment.turn * segment.r.v ** 2 * (sweep - Math.sin(sweep));
      }
    }
    // To the left of a side is inside where the outline runs anticlockwise. The hollow of a hollow lies outside it.
    const inward = mul(thickness, Math.sign(area) * (leaf.room ? -1 : 1));
    const by = drawn.map(({ a, b }) =>
      isOpened(lift2(leaf.plane, a), lift2(leaf.plane, b), vadd(lift2(leaf.plane, a), leaf.plane.n)) ||
      (leaf.isTurned && [a, b].every(([x]) => !tape.live(x) && !x.v))
        ? term(0)
        : inward,
    );
    const moved = (index: number, at: 'a' | 'b'): P2 => {
      const segment = drawn[index]!;
      const q = segment[at];
      if (segment.kind === 'arc') {
        return along2(segment.c, sub2(q, segment.c), div(sub(segment.r, mul(by[index]!, segment.turn)), segment.r));
      }
      const along = directionAt(segment, at);
      const next = (index + (at === 'a' ? drawn.length - 1 : 1)) % drawn.length;
      const other = drawn[next]!;
      const across = directionAt(other, at === 'a' ? 'b' : 'a');
      const sine = cross2(along, across);
      const end = along2(q, [neg(along[1]), along[0]], by[index]!);
      return other.kind === 'arc' || Math.abs(sine.v) < 1e-6
        ? end
        : // Along the side to where the other one moves to.
          along2(end, along, div(sub(mul(by[index]!, dot2(along, across)), by[next]!), sine));
    };
    const segments = drawn.map((segment, index): Segment => {
      const [a, b] = [moved(index, 'a'), moved(index, 'b')];
      return segment.kind === 'arc'
        ? { ...segment, a, b, r: sub(segment.r, mul(by[index]!, segment.turn)) }
        : { ...segment, a, b };
    });
    for (const [index, segment] of drawn.entries()) {
      const before = directionAt(drawn.at(index - 1)!, 'b');
      const after = directionAt(segment, 'a');
      if (drawn.length === 1) {
        // A circle has no corner.
        break;
      }
      const sine = abs(cross2(before, after));
      // How far the corner moves along each side.
      const cut = div(abs(mul(thickness, sine)), add(1, dot2(before, after)));
      for (const side of [segments.at(index - 1)!, segments[index]!]) {
        const [trim, least] = side.kind === 'arc' ? [cut, mul(side.r, leastSweep)] : [0, 0];
        const length = sub(math.hypot(...sub2(side.b, side.a)), trim);
        put(
          'shell: hollow keeps sides',
          math.min(
            // The kernel joins two corners where the side between them is shorter than that, and leaves the other side
            // by less than twice the tolerance (measured at 0.6 to 30 degrees).
            math.max(sub(mul(length, sine), 2 * shellTolerance), sub(length, cut)),
            // The arcs of a turned solid have no trims to hold their sweep.
            sub(length, least),
          ),
        );
      }
    }
    return { ...leaf, outline: { segments, simple: false }, room: term(shellTolerance) };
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
    for (const [index, { p, d, turn, bend, isRound }] of operand.corners.entries()) {
      if (isIn(p, vadd(p, d))) {
        // The rim stays where it was if squaring a wall with the opened face would move it by less than the tolerance.
        const shift = mul(abs(bend()), held(thickness));
        guard(
          `shell: corner ${String(index)} keeps its rim`,
          math.max(sub(shift, shellTolerance), sub(2e-4, mul(shift, 1e6))),
        );
      }
      const sine = turn();
      const base = Math.abs(sine.v);
      const least = isRound ? smoothTurn.round : smoothTurn.plane;
      if (base > least && base * Math.abs(thickness.v) > smoothTurn.offset) {
        // Turned the other way, the offsets of a corner's walls meet at their other crossing, or not at all.
        const turned = held(sine);
        guard(
          `shell: corner ${String(index)} keeps its turn`,
          math.min(sub(turned, least), sub(mul(turned, held(thickness)), smoothTurn.offset)),
        );
      } else if (base > 1e-9) {
        mark([sine, thickness], 'no-guard', 'shell: a slight corner');
      }
    }
    const surfaces: RuleSurface[] = [...operand.surfaces];
    for (const surface of operand.surfaces) {
      surfaces.push(offsetSurface(math, surface, thickness, `${surface.label} offset +t`));
      surfaces.push(offsetSurface(math, surface, neg(thickness), `${surface.label} offset -t`));
    }
    // A clause with no plane may leave a wall closed.
    const isKnown = planes.length > 0 && planes.every(Boolean);
    const hollows = operand.profiles.map((leaf) =>
      hollowOf(leaf, thickness, (...points) => isKnown && isIn(...points)),
    );
    return {
      ...operand,
      surfaces,
      region: shelled(operand.region, thickness, isKnown && isIn),
      profiles: [...operand.profiles, ...hollows],
    };
  };

  /** A point of each end of an extrusion. */
  const endsOf = ({ plane, depth, moves }: Leaf): Vec[] => {
    let p = plane.origin;
    for (const move of moves) {
      p = vadd(p, move);
    }
    return [p, vadd(p, vmul(plane.n, depth))];
  };

  /** An extrusion less the hollow a shell makes of it, where that opens one end and nothing else. */
  const shelled = (
    region: Region | undefined,
    thickness: Term,
    isIn: false | ((...points: Vec[]) => boolean),
  ): Region | undefined => {
    if (!region || 'parts' in region || region.isTurned === true || !isIn || thickness.v <= 0) {
      return undefined;
    }
    const { plane, moves, rounds = [] } = region;
    const ends = endsOf(region);
    const [closed, ...others] = ends.filter((p) => !isIn(p, vadd(p, plane.x), vadd(p, plane.y)));
    const isAt = (p: Vec, q: Vec): boolean => Math.abs(math.vdot(math.vsub(p, q), plane.n).v) < 1e-6;
    if (!closed || others.length > 0 || !rounds.every(({ at }) => isAt(at, closed))) {
      return undefined;
    }
    const isFirst = closed === ends[0];
    const wall = mul(thickness, Math.sign(region.depth.v));
    const depth = sub(region.depth, wall);
    const needs = [{ name: 'shell: hollow keeps its depth', value: held(depth) }];
    const { outline } = hollowOf(
      region,
      thickness,
      () => false,
      (name, value) => needs.push({ name, value }),
    );
    const hollow: Leaf = {
      outline,
      plane: { ...plane, origin: isFirst ? vadd(plane.origin, vmul(plane.n, wall)) : plane.origin },
      depth,
      moves,
      needs,
      rounds: rounds
        .filter(({ radius }) => radius.v > thickness.v)
        .map(({ at, radius }) => ({
          at: vadd(at, vmul(plane.n, isFirst ? wall : neg(wall))),
          radius: sub(radius, thickness),
        })),
    };
    return { cut: true, parts: [region, hollow] };
  };

  /** A solid with a fillet on its edges in the plane of an end; undefined for any other choice of edges. */
  const rounded = (region: Region | undefined, radius: Term, clauses: readonly FinderClause[]): Region | undefined => {
    const [clause, ...others] = clauses;
    const [name, by = 0] = clause?.args ?? [];
    const normal = planeNormal(name);
    if (!region || others.length > 0 || clause?.rule !== 'edges.inPlane' || !normal || !isLiftExpression(by)) {
      return undefined;
    }
    const leaves = leavesOf(region);
    const at = leaves
      .flatMap((leaf) => endsOf(leaf))
      .find((p) => Math.abs(dot3(valuesOf(p), normal) - lower(by).v) < 1e-6);
    const isAcross = leaves.every(
      ({ plane, isTurned }) => !isTurned && Math.abs(dot3(valuesOf(plane.n), normal)) > 1 - 1e-12,
    );
    const round = (part: Region): Region =>
      'parts' in part
        ? { ...part, parts: [round(part.parts[0]), round(part.parts[1])] }
        : { ...part, rounds: [...(part.rounds ?? []), { at: at!, radius }] };
    return at && isAcross ? round(region) : undefined;
  };

  /**
   * The blends between planes, each made for a face the kernel has: a cylinder along an edge, a sphere where three
   * edges meet, and a torus about an upright edge, round its blend (two radii) or round the sharp edge (one).
   */
  const blends = (surfaces: readonly RuleSurface[], radius: Term): RuleSurface[] => {
    const out: RuleSurface[] = [];
    const planes = new Map(
      surfaces.flatMap(({ shape }) => {
        if (shape.kind !== 'plane') {
          return [];
        }
        const n = math.vunit(shape.n);
        const d = math.vdot(n, shape.p);
        return [[[...n, d].map(({ r }) => r).join(' '), { n, d }] as const];
      }),
    );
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
      const near: Array<Readonly<{ n: Vec; d: Term; isEnd: boolean }>> = [];
      for (const { n, d } of planes.values()) {
        const off = dot3(valuesOf(n), origin) - d.v;
        const lean = Math.abs(dot3(valuesOf(n), z));
        const isEnd = kind === 'torus' && lean > 1 - 1e-9;
        const by = turns === 1 && !isEnd ? 0 : Math.sign(off);
        if ((kind === 'sphere' || isEnd || lean < 1e-9) && Math.abs(off - by * radius.v) < 1e-6) {
          near.push({ n, d: add(d, mul(radius, by)), isEnd });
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

  /** Whether a solid is made of extrusions alone. */
  const isPrism = ({ region }: RuleSolid): boolean =>
    region !== undefined && !leavesOf(region).some(({ isTurned }) => isTurned);

  const fillet = function* (
    operand: RuleSolid,
    radius: Term,
    clauses: readonly FinderClause[],
  ): Generator<undefined, RuleSolid> {
    guard('fillet: radius > 0', radius);
    for (const { turn } of operand.corners) {
      const sine = turn();
      if (Math.abs(sine.v) > 1e-9 && Math.abs(sine.v) < smoothTurn.round) {
        mark([sine], 'no-guard', 'fillet: a slight corner');
      }
    }
    const tori: RuleSurface[] = [];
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
          const [first, second] = [members[i]!, members[j]!].map(({ shape, way }) => {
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
          const lengths = [first, second].map(({ direction }) => sqrt(dot2(direction, direction))) as [Term, Term];
          const turn = sub(div(held(across), mul(...lengths)), smoothTurn.round);
          const offset = (line: typeof first, sign: number): P2 => {
            const [dx, dy] = line.direction;
            if (horizontalFillet && Math.abs(dy.v) > 1e-12 && Math.abs(dx.v) > 1e-12) {
              return [add(line.point[0], mul(radius, sign)), line.point[1]];
            }
            const length = sqrt(dot2(line.direction, line.direction));
            return [
              add(line.point[0], mul(div(dy, length), mul(radius, sign))),
              sub(line.point[1], mul(div(dx, length), mul(radius, sign))),
            ];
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
              tori.push({
                family: 'fillet-revolved',
                label: `fillet ${members[i]!.label} / ${members[j]!.label} (${String(s1)}, ${String(s2)})`,
                turn,
                ...(isPrism(operand) ? { isPieced: true } : {}),
                shape: {
                  kind: 'torus',
                  c: vadd(axis.point, vmul(axis.direction, centre[1])),
                  a: axis.direction,
                  major: centre[0],
                  minor: radius,
                },
                anchors: [],
                xdirs: [],
              });
            }
          }
        }
      }
    }
    const flat = isPrism(operand) ? blends(operand.surfaces, radius) : [];
    return {
      ...operand,
      surfaces: [...operand.surfaces, ...tori, ...flat],
      region: rounded(operand.region, radius, clauses),
      // No guard says what an offset or a blend of these does.
      joined: flat.length > 0 ? 'fillet' : operand.joined,
    };
  };

  const translate = (operand: RuleSolid, d: Vec): RuleSolid => {
    const move = (surface: RuleSurface): RuleSurface => {
      const { shape } = surface;
      const moved =
        shape.kind === 'torus' || shape.kind === 'sphere'
          ? { ...shape, c: vadd(shape.c, d) }
          : { ...shape, p: vadd(shape.p, d) };
      return {
        ...surface,
        family: 'translate',
        shape: moved,
        anchors: surface.anchors.map((q) => vadd(q, d)),
      };
    };
    const surfaces = new Map(operand.surfaces.map((surface) => [surface, move(surface)]));
    const moved = (region: Region): Region =>
      'parts' in region
        ? { ...region, parts: [moved(region.parts[0]), moved(region.parts[1])] }
        : {
            ...region,
            moves: [...region.moves, d],
            caps: region.caps && [surfaces.get(region.caps[0])!, surfaces.get(region.caps[1])!],
            source: region.source ?? region,
          };
    return {
      ...operand,
      surfaces: [...surfaces.values()],
      aux: operand.aux.map(move),
      corners: operand.corners.map((corner) => ({ ...corner, p: vadd(corner.p, d) })),
      profiles: operand.profiles.map((leaf) => ({
        ...leaf,
        plane: { ...leaf.plane, origin: vadd(leaf.plane.origin, d) },
      })),
      region: operand.region && moved(operand.region),
    };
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
      ? [...pen.segments.flatMap((segment) => segmentNumbers(segment)), ...pen.current, ...pen.start, ...pen.direction]
      : []),
  ];

  /** The last of a stack, which an operation acts on. */
  const take = <T>(stack: T[]): T => {
    const last = stack.pop();
    if (!last) {
      throw new NoRule('no operand');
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
      if (rule === undefined) {
        throw new NoRule(`"${operation.op}" has no rule`);
      }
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
          };
          pen.current = pen.start;
          break;
        }
        case 'pen.lineTo': {
          lineTo(point2(args[0]));
          break;
        }
        case 'pen.line': {
          lineTo([add(needPen().current[0], scalar(args[0])), add(needPen().current[1], scalar(args[1]))]);
          break;
        }
        case 'pen.hLine': {
          lineTo([add(needPen().current[0], scalar(args[0])), needPen().current[1]]);
          break;
        }
        case 'pen.vLine': {
          lineTo([needPen().current[0], add(needPen().current[1], scalar(args[0]))]);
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
          const { current } = needPen();
          const end = point2(args[0]);
          const [u, v] = [sub2(point2(args[1]), current), sub2(end, current)];
          const across = cross2(u, v);
          const [u2, v2] = [dot2(u, u), dot2(v, v)];
          const twice = mul(across, 2);
          arcTo(
            end,
            [
              add(current[0], div(sub(mul(v[1], u2), mul(u[1], v2)), twice)),
              add(current[1], div(sub(mul(u[0], v2), mul(v[0], u2)), twice)),
            ],
            // Zero where the three points come to one line, and none where two of them come to one place.
            div(across, mul(math.hypot(...u), math.hypot(...sub2(v, u)))),
          );
          break;
        }
        case 'pen.tangentArc':
        case 'pen.tangentArcTo': {
          const p = needPen();
          const d = rule === 'pen.tangentArc' ? point2(args) : sub2(point2(args[0]), p.current);
          const length = sqrt(dot2(p.direction, p.direction));
          const normal: P2 = [div(neg(p.direction[1]), length), div(p.direction[0], length)];
          const rise = dot2(d, normal);
          const s = div(dot2(d, d), mul(rise, 2));
          const end: P2 = [add(p.current[0], d[0]), add(p.current[1], d[1])];
          arcTo(end, along2(p.current, normal, s), div(rise, math.hypot(...d)));
          break;
        }
        case 'pen.close': {
          lineTo(needPen().start);
          finish(needPen().segments, false);
          break;
        }
        case 'pen.closeWithMirror': {
          const p = needPen();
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
          const top = take(drawings);
          const by = point2(args[0]);
          const f = (q: P2): P2 => (rule === 'drawing.mirror' ? across2(q, by) : [add(q[0], by[0]), add(q[1], by[1])]);
          drawings.push({
            segments: top.segments.map((segment) => mapSegment(segment, f)),
            construction: top.construction.map(([a, b]) => [f(a), f(b)] as const),
            outlines: top.outlines.map(({ segments, ...outline }) => ({
              ...outline,
              segments: segments.map((segment) => mapSegment(segment, f)),
            })),
          });
          break;
        }
        case 'drawing.fuse':
        case 'drawing.cut': {
          const b = take(drawings);
          const a = take(drawings);
          const isCut = rule === 'drawing.cut';
          if (b.outlines.some((outline) => outline.isCut)) {
            throw new NoRule('a tool with a hole');
          }
          drawings.push({
            segments: [...a.segments, ...b.segments],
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
            throw new NoRule('no radius');
          }
          const cx = sub(hw, r);
          const cy = sub(hh, r);
          const corner = (sx: number, sy: number): Segment => {
            const c: P2 = [mul(cx, sx), mul(cy, sy)];
            const across: P2 = [mul(hw, sx), c[1]];
            const along: P2 = [c[0], mul(hh, sy)];
            const [a, b] = sx === sy ? [across, along] : [along, across];
            return { kind: 'arc', c, r, a, b, turn: 1 };
          };
          const segments: Segment[] = [
            { kind: 'line', a: [neg(cx), neg(hh)], b: [cx, neg(hh)] },
            corner(1, -1),
            { kind: 'line', a: [hw, neg(cy)], b: [hw, cy] },
            corner(1, 1),
            { kind: 'line', a: [cx, hh], b: [neg(cx), hh] },
            corner(-1, 1),
            { kind: 'line', a: [neg(hw), cy], b: [neg(hw), neg(cy)] },
            corner(-1, -1),
          ];
          const kept = r.v > 0 ? segments : segments.filter((segment) => segment.kind === 'line');
          if (r.v > 0) {
            guard('rectangle: width > 0', cx);
            guard('rectangle: length > 0', cy);
          }
          finish(kept, true);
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
            throw new NoRule('a plane that has no rule');
          }
          const x = axisNamed((name as string)[0]);
          const y = cross3(n, x);
          const offset = scalar(args[1] ?? 0);
          sketches.push({
            drawing,
            plane: {
              origin: vmul(kv(n), offset),
              x: kv(x),
              y: kv(y),
              n: kv(n),
            },
          });
          break;
        }
        case 'solid.extrude': {
          const sketch = take(sketches);
          solids.push(extrude(sketch, scalar(args[0])));
          break;
        }
        case 'solid.revolve': {
          const sketch = take(sketches);
          if (args.length > 0 && !(args.length === 1 && isLiftExpression(args[0]) && lower(args[0]).v === 360)) {
            throw new NoRule('revolve has no rule');
          }
          solids.push(revolve(sketch));
          break;
        }
        case 'solid.shell':
        case 'solid.fillet': {
          const operand = take(solids);
          const amount = scalar(args[0]);
          const clauses: FinderClause[] = [];
          let elements: 'faces' | 'edges' | undefined;
          while (index + 1 < operations.length) {
            const next = input.rules.get(operations[index + 1]!.op);
            if (!isClause(next)) {
              break;
            }
            elements = next.startsWith('faces.') ? 'faces' : 'edges';
            clauses.push({ rule: next, args: operations[index + 1]!.args });
            index += 1;
          }
          const radius = rule === 'solid.fillet' && isPrism(operand) ? amount : undefined;
          if (elements ?? radius) {
            finders.push({
              operation: operation.op,
              elements: elements ?? 'edges',
              clauses,
              operand,
              consumes: [amount],
              radius,
            });
          }
          const offer = [amount, ...numbersOf(operand)];
          if (operand.joined !== undefined && !radius) {
            // The rules offset and blend what one feature made; over a boolean their guards are not complete.
            mark(offer, 'no-guard', `boolean:${operand.joined}`);
          }
          const made =
            rule === 'solid.shell' ? shell(operand, amount, clauses) : yield* fillet(operand, amount, clauses);
          if (made.surfaces.length === operand.surfaces.length) {
            mark(offer, 'no-guard', 'a fillet with no face');
          }
          solids.push({
            ...made,
            surfaces: made.surfaces.map((surface, at) =>
              at < operand.surfaces.length ? surface : { ...surface, offer },
            ),
          });
          break;
        }
        case 'solid.translate': {
          const operand = take(solids);
          solids.push(translate(operand, point(args[0], 3) as unknown as Vec));
          break;
        }
        case 'solid.fuse':
        case 'solid.cut': {
          const operand = take(solids);
          const receiver = take(solids);
          booleans.push({ operation: operation.op, cut: rule === 'solid.cut', operands: [receiver, operand] });
          const surfaces = [...receiver.surfaces, ...operand.surfaces];
          if (receiver.region && operand.region) {
            for (const surface of surfaces) {
              // The outline of a hollow has guards of its own: two faces on one side of it are the other solid's doing.
              (surface as { isPieced?: true }).isPieced = true;
            }
          }
          solids.push({
            surfaces,
            aux: [...receiver.aux, ...operand.aux],
            corners: [...receiver.corners, ...operand.corners],
            // The outline of an extrusion is looked at with its faces.
            profiles: [...receiver.profiles, ...operand.profiles].filter(({ isTurned }) => isTurned),
            region:
              receiver.region && operand.region
                ? { cut: rule === 'solid.cut', parts: [receiver.region, operand.region] }
                : undefined,
            joined: operation.op,
          });
          break;
        }
        default: {
          throw new NoRule(`"${String(rule)}" has no rule`);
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
  return { solids, finders, booleans, opaque: opaque !== undefined, guards, marks, reached };
}
