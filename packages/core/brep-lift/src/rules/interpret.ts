/**
 * The rule vocabulary and its interpreter: profiles of lines and arcs, sketches on standard planes, straight
 * extrusion, full revolution, shell, fillets between coaxial surfaces of revolution, translation and booleans as
 * pass-through. Each operation family proposes surfaces as expressions over the slots, from the operation's recorded
 * arguments. Topology is never predicted: the kernel's table at the base says which surfaces exist.
 */
import { createLowering, isLiftExpression, pointersOf, Unliftable } from '#expression.js';
import type { SlotResolver } from '#expression.js';
import type { BaseRecord } from '#base.js';
import { add3, arithmetic, cross3, dot3, isNear, scale3, sub3, valuesOf } from '#tape.js';
import type { Term, Vec, Vec2, Vec3, Tape } from '#tape.js';
import { axisOf, meridianIn, offsetSurface, revolvesAbout } from '#surfaces.js';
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
      'pen.sagittaArc',
      'pen.moveTo',
      'pen.bezierTo',
      'pen.close',
      'pen.closeWithMirror',
      'drawing.mirror',
      'drawing.mirrorInLine',
      'drawing.fuse',
      'drawing.cut',
      'drawing.scale',
      'drawing.roundedRectangle',
      'drawing.rectangle',
      'drawing.circle',
      'drawing.polygon',
      'sketch.onPlane',
    ],
  },
  extrude: { guards: 'complete', rules: ['solid.extrude', 'solid.box'] },
  sphere: { guards: 'complete', rules: ['solid.sphere'] },
  revolve: { guards: 'complete', rules: ['solid.revolve'] },
  shell: { guards: 'complete', rules: ['solid.shell'] },
  'fillet-revolved': { guards: 'complete', rules: ['solid.fillet'] },
  translate: { guards: 'complete', rules: ['solid.translate'] },
  // Of extrusions, the booleans guard those a constant angle turns; a mirrored one they do not describe.
  turn: { guards: 'complete', rules: ['solid.rotate', 'solid.mirror'] },
  // Every pair of extrusions across a fuse or a cut is guarded; for a pair no guard describes (a cylinder through a
  // wall, a turning side, a solid of revolution) every number of both operands is `no-guard`.
  boolean: { guards: 'complete', rules: ['solid.fuse', 'solid.cut', 'solid.intersect', 'solid.group'] },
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
/** One closed outline; `simple` when its own guards keep it from touching itself (a circle, a rectangle). */
export type Outline = Readonly<{ segments: readonly Segment[]; simple: boolean }>;
/** A Bézier curve by its poles, from its start to its end. */
type Spline = readonly P2[];
type Drawing = Readonly<{
  segments: readonly Segment[];
  /** Its free-form sides, which no outline holds: nothing says where such an outline touches itself. */
  splines?: readonly Spline[];
  construction: ReadonlyArray<readonly [P2, P2]>;
  /** The outlines a 2D fuse joined; one for a drawing as the pen left it. */
  outlines: readonly Outline[];
  /** The drawings a 2D cut took out of it. */
  cuts?: readonly Drawing[] | undefined;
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
  loose?: boolean;
}>;

/** The set of points of a solid: an extrusion, or two sets fused or cut, or what is `common` to both. */
export type Region = Leaf | Readonly<{ cut: boolean; common?: boolean; parts: readonly [Region, Region] }>;

/** The line a corner of a profile sweeps, or passes through where the profile turns about an axis. */
export type Corner = Readonly<{
  p: Vec;
  /** The unit normal of the sketch plane. */
  d: Vec;
  /** Whether an arc ends there. */
  isArc: boolean;
  /** The sine of the turn the outline makes there; asked for by the rules that rest on it. */
  turn: () => Term;
}>;

/**
 * A free-form side: the poles of all its patches, each as often as patches share it, with the weight each has. It has
 * no implicit form, so where another surface crosses it is not known and nothing beside its poles is written.
 */
export type Net = Readonly<{ label: string; poles: ReadonlyArray<Readonly<{ at: Vec; weight: number }>> }>;

/** A solid as the rules know it: the surfaces its faces can lie on. */
export type RuleSolid = Readonly<{
  surfaces: readonly RuleSurface[];
  nets?: readonly Net[];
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
  /** Whether it keeps what is in both operands alone. */
  common?: boolean;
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
  /** Whether the surfaces are right at the base all the same: only how far they stay so has no guard. */
  isLocal?: boolean;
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
  ...(drawing.cuts ?? []).flatMap((cut) => drawingNumbers(cut)),
];

/** The sine and cosine of a constant angle in degrees, without rounding errors at the quarter turns. */
const quarterTurns: ReadonlyMap<number, readonly [number, number]> = new Map([
  [0, [0, 1]],
  [90, [1, 0]],
  [180, [0, -1]],
  [270, [-1, 0]],
]);

/**
 * The sine of a turn the kernel's shell may take for a smooth join: it then leaves the solid whole. Measured on walls
 * 0.25 to 3 mm thick: 5 degrees fail and 6 hold where an arc ends, 1 fails and 3 hold between lines. A thinner wall
 * fails at more: 3.5 degrees at 0.1 mm, 7 at 0.05 and 14 at 0.02, where the sine times the thickness is under `offset`.
 * A fillet leaves out a corner that turns under 0.1 radians, whatever its radius.
 */
const smoothTurn = {
  arc: Math.sin((8 * Math.PI) / 180),
  line: Math.sin((3 * Math.PI) / 180),
  offset: 0.01,
  fillet: 0.1,
};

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
  const identities: Array<{ value: Term; detail: string }> = [];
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
      throw new NoRule(`expected a number, got ${typeof value}`);
    }
    const out = lower(value);
    reached.push(out);
    return out;
  };
  const point = (value: unknown, size: number): Term[] => {
    if (!Array.isArray(value) || value.length < size) {
      throw new NoRule(`expected a ${String(size)}D point`);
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
            `profile segment ${String(index)}: keeps its direction and length`,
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
  /** The way an arc about `centre` runs at `q`. */
  const tangentAt = (q: P2, centre: P2, turn: number): P2 => {
    const arm = sub2(q, centre);
    return turn > 0 ? [neg(arm[1]), arm[0]] : [arm[1], neg(arm[0])];
  };
  /** An arc that goes on from the pen's direction, by its run along x and y. */
  const tangentArc = (d: P2): void => {
    const p = needPen();
    const length = sqrt(dot2(p.direction, p.direction));
    const normal: P2 = [div(neg(p.direction[1]), length), div(p.direction[0], length)];
    const s = div(dot2(d, d), mul(dot2(d, normal), 2));
    guard('tangent arc: turning sense held', held(s));
    const c = along2(p.current, normal, s);
    const b: P2 = [add(p.current[0], d[0]), add(p.current[1], d[1])];
    const turn = Math.sign(s.v) || 1;
    p.segments.push({ kind: 'arc', c, r: abs(s), a: p.current, b, turn });
    p.direction = tangentAt(b, c, turn);
    p.current = b;
  };
  /** An arc to `b` through a point between, given from the pen's place. */
  const arcThrough = (b: P2, m: P2): void => {
    const p = needPen();
    const chord = sub2(b, p.current);
    const bend = cross2(m, chord);
    guard('arc through a point: turning sense held', held(bend));
    // The centre is as far from the pen's place as from both points.
    const [mm, cc] = [div(dot2(m, m), 2), div(dot2(chord, chord), 2)];
    const c: P2 = [
      add(p.current[0], div(sub(mul(mm, chord[1]), mul(cc, m[1])), bend)),
      add(p.current[1], div(sub(mul(cc, m[0]), mul(mm, chord[0])), bend)),
    ];
    const turn = Math.sign(bend.v) || 1;
    p.segments.push({ kind: 'arc', c, r: math.hypot(...sub2(b, c)), a: p.current, b, turn });
    p.direction = tangentAt(b, c, turn);
    p.current = b;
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
  /** A drawing with every segment mapped; `back` when the map turns outlines round, so that they still go one way. */
  const mapDrawing = (drawing: Drawing, f: (segment: Segment) => Segment, back = false): Drawing => {
    if (drawing.splines) {
      throw new NoRule('a mapped free-form side has no rule');
    }
    const image = new Map(drawing.outlines.flatMap(({ segments }) => segments).map((item) => [item, f(item)]));
    const mapped = (segments: readonly Segment[]): Segment[] => {
      const out = segments.map((segment) => image.get(segment)!);
      return back ? out.toReversed().map((segment) => ({ ...segment, a: segment.b, b: segment.a })) : out;
    };
    const outlines = drawing.outlines.map(({ segments, simple }) => ({ segments: mapped(segments), simple }));
    return {
      segments: outlines.flatMap(({ segments }) => segments),
      construction: drawing.construction.map(([a, b]) => {
        const line = f({ kind: 'line', a, b });
        return [line.a, line.b] as const;
      }),
      outlines,
      cuts: drawing.cuts?.map((cut) => mapDrawing(cut, f, back)),
    };
  };
  // oxlint-disable-next-line max-params -- the segments, whether the outline is simple and its construction line.
  const finish = (segments: readonly Segment[], simple: boolean, construction: Drawing['construction'] = []): void => {
    segmentGuards(segments);
    drawings.push({ segments, construction, outlines: [{ segments, simple }] });
    pen = undefined;
  };

  const lift2 = (plane: SketchPlane, q: P2): Vec => vadd(vadd(plane.origin, vmul(plane.x, q[0])), vmul(plane.y, q[1]));

  /** The unit direction a segment runs in at its start or its end. */
  const directionAt = (segment: Segment, at: 'a' | 'b'): P2 => {
    const arm = segment.kind === 'line' ? sub2(segment.b, segment.a) : sub2(segment[at], segment.c);
    const along: P2 = segment.kind === 'line' ? arm : [mul(arm[1], -segment.turn), mul(arm[0], segment.turn)];
    const length = math.hypot(...along);
    return [div(along[0], length), div(along[1], length)];
  };
  const cornersOf = ({ drawing, plane }: Sketch): Corner[] =>
    drawing.outlines.flatMap(({ segments }) => {
      const drawn = segments.filter(
        ({ kind, a, b }) => kind === 'arc' || Math.hypot(b[0].v - a[0].v, b[1].v - a[1].v) > 1e-7,
      );
      return drawn.map((segment, index) => ({
        p: lift2(plane, segment.a),
        d: plane.n,
        isArc: segment.kind === 'arc' || drawn.at(index - 1)!.kind === 'arc',
        turn: () => {
          const before = directionAt(drawn.at(index - 1)!, 'b');
          return cross2(before, directionAt(segment, 'a'));
        },
      }));
    });

  /** What a sketch gives a solid that is made from it. */
  const outlineOf = (sketch: Sketch): Pick<RuleSolid, 'corners' | 'profiles'> => ({
    corners: cornersOf(sketch),
    profiles: sketch.drawing.outlines
      .filter(({ simple }) => !simple && !sketch.drawing.splines)
      .map((outline) => ({ outline, plane: sketch.plane, depth: term(0), moves: [], loose: true })),
  });
  const noOutline = { corners: [], profiles: [] };

  // ---- solids
  /** Mark what a free-form side moves with: right at the base, and nothing says how far. */
  const markNets = (nets: readonly Net[], others: readonly Term[]): void => {
    marks.push({
      values: [...nets.flatMap((net) => netNumbers(net)), ...others],
      pointers: [],
      reason: 'no-guard',
      detail: 'a free-form side',
      isLocal: true,
    });
  };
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
        bounds: [a, b].flatMap((q) => [valuesOf(q), add3(valuesOf(q), valuesOf(step))]),
        xdirs: [direction, plane.n],
      };
    };
    for (const [index, segment] of sketch.drawing.segments.entries()) {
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
    const reached: Array<readonly [number, number]> = sketch.drawing.segments.flatMap((segment) =>
      segment.kind === 'line'
        ? [[segment.a[0].v, segment.a[1].v] as const]
        : [-segment.r.v, segment.r.v].map((by) => [segment.c[0].v + by, segment.c[1].v + by] as const),
    );
    reached.push(...(sketch.drawing.splines ?? []).flat().map(([u, v]) => [u.v, v.v] as const));
    const [us, vs] = [0, 1].map((at) => {
      const values = reached.map((q) => q[at]!);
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
    if (nets.length > 0) {
      markNets(nets, [depth]);
    }
    const aux = sketch.drawing.construction.map(([a, b], index) =>
      side(`extrude construction ${String(index)}`, lift2(plane, a), lift2(plane, b)),
    );
    const caps: Leaf['caps'] = sketch.drawing.outlines.length === 1 ? [surfaces.at(-2)!, surfaces.at(-1)!] : undefined;
    let region: Region | undefined;
    for (const outline of sketch.drawing.outlines) {
      const leaf: Leaf = { outline, plane, depth, moves: [], caps };
      if (region) {
        booleans.push({
          operation: 'drawing.fuse',
          cut: false,
          operands: [
            { surfaces, aux, ...noOutline, region },
            { surfaces, aux, ...noOutline, region: leaf },
          ],
        });
      }
      region = region ? { cut: false, parts: [region, leaf] } : leaf;
    }
    return {
      surfaces,
      aux,
      ...outlineOf(sketch),
      ...(nets.length > 0 ? { nets } : {}),
      // The separation guards describe outlines of lines and arcs.
      region: nets.length > 0 ? undefined : region,
      joined: sketch.drawing.outlines.length > 1 ? 'drawing.fuse' : undefined,
    };
  };

  const revolve = (sketch: Sketch, name: 'X' | 'Y' | 'Z'): RuleSolid => {
    const { plane } = sketch;
    const axisPoint = kv([0, 0, 0]);
    const z = axisNamed(name);
    const isOff = plane.origin.some((value, at) => z[at] === 0 && (tape.live(value) || Math.abs(value.v) > 1e-12));
    if (Math.abs(dot3(valuesOf(plane.n), z)) > 1e-12 || isOff) {
      throw new NoRule(`revolve in a plane beside the ${name} axis has no rule`);
    }
    // The in-plane direction perpendicular to the axis is the radial direction of the half-plane.
    const radial = Math.abs(dot3(valuesOf(plane.x), z)) < 1e-12 ? plane.x : plane.y;
    const meridian = (q: P2): P2 => {
      const p = lift2(plane, q);
      return [math.vdot(p, radial), math.vdot(p, kv(z))];
    };
    const splines = (sketch.drawing.splines ?? []).map((spline) => spline.map((q) => meridian(q)));
    const points = [
      ...sketch.drawing.segments.flatMap((segment) => [meridian(segment.a), meridian(segment.b)]),
      ...splines.flat(),
    ];
    const side = Math.sign(points.reduce((sum, q) => sum + q[0].v, 0)) || 1;
    const rho = (q: P2): Term => mul(q[0], side);
    const zAxis = kv(z);
    const at = (h: Term): Vec => vadd(axisPoint, vmul(zAxis, h));
    const xdirs = [vmul(radial, side)];
    const surfaces: RuleSurface[] = [];
    const same = (a: Term, b: Term): boolean => a.r === b.r || (!tape.live(a) && !tape.live(b) && a.v === b.v);
    for (const [index, segment] of sketch.drawing.segments.entries()) {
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
        const isCentred = Math.abs(c[0].v) < 1e-9;
        if (isCentred) {
          identities.push({ value: c[0], detail: `${label}: the centre of an arc on the axis` });
        }
        put(
          isCentred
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
          guard(`${label}: keeps its rise`, held(rise));
          put({ kind: 'cone', p, a: zAxis, r: ra, slope: div(sub(rb, ra), rise) }, [at(b[1])]);
        }
      }
    }
    if (sketch.drawing.outlines.length > 1) {
      // No separation guard is written for outlines about an axis.
      const whole = { surfaces, aux: [], ...noOutline };
      booleans.push({ operation: 'drawing.fuse', cut: false, operands: [whole, whole] });
    }
    // A whole turn is four rational quarters: each pole goes round a square, with the corners' weights below 1.
    const out = xdirs[0]!;
    const over = math.vcross(zAxis, out);
    const nets = splines.map((spline, index): Net => {
      const poles = spline.flatMap((q) =>
        Array.from({ length: 8 }, (_, eighth) => {
          const isCorner = eighth % 2 === 1;
          const [c, s] = quarterTurns.get(Math.floor(eighth / 2) * 90)!.toReversed() as [number, number];
          const [along, across] = isCorner ? [c - s, s + c] : [c, s];
          return {
            at: vadd(at(q[1]), vadd(vmul(out, mul(rho(q), along)), vmul(over, mul(rho(q), across)))),
            weight: isCorner ? Math.SQRT1_2 : 1,
          };
        }),
      );
      return { label: `revolve free-form side ${String(index)}`, poles };
    });
    if (nets.length > 0) {
      markNets(nets, []);
    }
    return { surfaces, aux: [], ...outlineOf(sketch), ...(nets.length > 0 ? { nets } : {}) };
  };

  const shell = (operand: RuleSolid, thickness: Term): RuleSolid => {
    guard('shell: thickness keeps its sign', held(thickness));
    for (const [index, { turn, isArc }] of operand.corners.entries()) {
      const sine = turn();
      const base = Math.abs(sine.v);
      const least = isArc ? smoothTurn.arc : smoothTurn.line;
      if (base > least && base * Math.abs(thickness.v) > smoothTurn.offset) {
        // Turned the other way, the offsets of a corner's walls meet at their other crossing, or not at all.
        const turned = held(sine);
        guard(
          `shell: corner ${String(index)} keeps its turn`,
          math.min(sub(turned, least), sub(mul(turned, held(thickness)), smoothTurn.offset)),
        );
      } else if (base > 1e-9) {
        mark([sine, thickness], 'no-guard', 'shell: a corner the kernel takes for a smooth join');
      }
    }
    // The rim round an opening lies on the plane of the face that was there, past where that one ended.
    const surfaces: RuleSurface[] = operand.surfaces.map((surface) => ({ ...surface, bounds: undefined }));
    for (const surface of operand.surfaces) {
      surfaces.push(offsetSurface(math, surface, thickness, `${surface.label} offset +t`));
      surfaces.push(offsetSurface(math, surface, neg(thickness), `${surface.label} offset -t`));
    }
    return { ...operand, surfaces, region: undefined };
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

  const fillet = function* (operand: RuleSolid, radius: Term): Generator<undefined, RuleSolid> {
    guard('fillet: radius > 0', radius);
    for (const { turn } of operand.corners) {
      const sine = turn();
      if (Math.abs(sine.v) > 1e-9 && Math.abs(sine.v) < smoothTurn.fillet) {
        mark([sine], 'no-guard', 'fillet: a corner the kernel takes for a smooth join');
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
          const turn = sub(div(held(across), mul(...lengths)), smoothTurn.fillet);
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
                ...(operand.region ? { isPieced: true } : {}),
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
    const flat = operand.region ? blends(operand.surfaces, radius) : [];
    return {
      ...operand,
      surfaces: [...operand.surfaces, ...tori, ...flat],
      region: undefined,
      // No guard says what an offset or a blend of these does.
      joined: flat.length > 0 ? 'fillet' : operand.joined,
    };
  };

  /** The surfaces of two solids as those of one. */
  const both = (operation: string, first: RuleSolid, second: RuleSolid): RuleSolid => ({
    surfaces: [...first.surfaces, ...second.surfaces],
    ...((first.nets ?? second.nets) ? { nets: [...(first.nets ?? []), ...(second.nets ?? [])] } : {}),
    aux: [...first.aux, ...second.aux],
    corners: [...first.corners, ...second.corners],
    profiles: [],
    region: undefined,
    joined: operation,
  });
  /** Two solids in a boolean. */
  // oxlint-disable-next-line max-params -- its name, its kind and its operands.
  const join = (
    operation: string,
    kind: 'fuse' | 'cut' | 'common',
    [receiver, operand]: readonly [RuleSolid, RuleSolid],
  ): RuleSolid => {
    const how = { cut: kind === 'cut', ...(kind === 'common' ? { common: true } : {}) };
    booleans.push({ operation, ...how, operands: [receiver, operand] });
    for (const f of receiver.nets ?? []) {
      for (const g of operand.nets ?? []) {
        // Two free-form sides that are one at the base: where they part, one comes out of the other.
        if (f.poles.every(({ at }) => g.poles.some((pole) => isNear(valuesOf(at), valuesOf(pole.at), 1e-7)))) {
          mark([...netNumbers(f), ...netNumbers(g)], 'equality', `${operation}: two free-form sides are one`);
        }
      }
    }
    return {
      ...both(operation, receiver, operand),
      region: receiver.region && operand.region ? { ...how, parts: [receiver.region, operand.region] } : undefined,
    };
  };
  /** An extrusion of a drawing, less those of the drawings cut out of it. */
  const withCuts = ({ drawing, plane }: Sketch, depth: Term): RuleSolid => {
    let solid = extrude({ drawing, plane }, depth);
    for (const cut of drawing.cuts ?? []) {
      solid = join('drawing.cut', 'cut', [solid, withCuts({ drawing: cut, plane }, depth)]);
    }
    return solid;
  };

  /** How a solid is moved: its points, its directions, and its points at the base as plain numbers. */
  type Move = Readonly<{ at: (q: Vec) => Vec; turned?: (d: Vec) => Vec; atBase: (q: Vec3) => Vec3 }>;
  const place = (
    operand: RuleSolid,
    family: LiftFamilyName,
    { at, turned = (d) => d, atBase }: Move,
  ): RuleSolid & Readonly<{ capsOf: (leaf: Leaf) => Leaf['caps'] }> => {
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
      shape: shapeOf(surface.shape),
      anchors: surface.anchors.map((q) => at(q)),
      xdirs: surface.xdirs.map((d) => turned(d)),
      bounds: surface.bounds?.map((q) => atBase(q)),
    });
    const surfaces = new Map(operand.surfaces.map((surface) => [surface, move(surface)]));
    return {
      ...operand,
      surfaces: [...surfaces.values()],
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
      capsOf: ({ caps }) => caps && [surfaces.get(caps[0])!, surfaces.get(caps[1])!],
    };
  };
  const mapLeaves = (region: Region, f: (leaf: Leaf) => Leaf): Region =>
    'parts' in region
      ? { ...region, parts: [mapLeaves(region.parts[0], f), mapLeaves(region.parts[1], f)] }
      : f(region);

  const translate = (operand: RuleSolid, d: Vec): RuleSolid => {
    const { capsOf, ...moved } = place(operand, 'translate', {
      at: (q) => vadd(q, d),
      atBase: (q) => add3(q, valuesOf(d)),
    });
    return {
      ...moved,
      region:
        operand.region &&
        mapLeaves(operand.region, (leaf) => ({
          ...leaf,
          moves: [...leaf.moves, d],
          caps: capsOf(leaf),
          source: leaf.source ?? leaf,
        })),
    };
  };

  // oxlint-disable-next-line max-params -- the solid, the angle in degrees, and a point and the direction of its axis.
  const rotate = (operand: RuleSolid, angle: Term, from: Vec, direction: Vec): RuleSolid => {
    const turn = tape.live(angle) ? undefined : quarterTurns.get(((angle.v % 360) + 360) % 360);
    const radians = mul(angle, Math.PI / 180);
    const [s, c] = turn ? [term(turn[0]), term(turn[1])] : [math.sin(radians), math.cos(radians)];
    const k = math.vunit(direction);
    // Rodrigues' formula.
    const turned = (d: Vec): Vec =>
      vadd(vadd(vmul(d, c), vmul(math.vcross(k, d), s)), vmul(k, mul(math.vdot(k, d), sub(1, c))));
    const at = (q: Vec): Vec => vadd(from, turned(math.vsub(q, from)));
    const [start, axis] = [valuesOf(from), valuesOf(k)];
    const { capsOf, ...moved } = place(operand, 'turn', {
      at,
      turned,
      atBase(q) {
        const d = sub3(q, start);
        const across = add3(scale3(d, c.v), scale3(cross3(axis, d), s.v));
        return add3(start, add3(across, scale3(axis, dot3(axis, d) * (1 - c.v))));
      },
    });
    return {
      ...moved,
      region:
        operand.region &&
        mapLeaves(operand.region, (leaf) => {
          const { origin, x, y, n } = leaf.plane;
          let start = origin;
          for (const move of leaf.moves) {
            start = vadd(start, move);
          }
          return {
            ...leaf,
            plane: { origin: at(start), x: turned(x), y: turned(y), n: turned(n) },
            moves: [],
            caps: capsOf(leaf),
            source: leaf.source ?? leaf,
          };
        }),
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
        case 'pen.tangentArc': {
          tangentArc(point2(args));
          break;
        }
        case 'pen.tangentArcTo': {
          tangentArc(sub2(point2(args[0]), needPen().current));
          break;
        }
        case 'pen.threePointsArcTo': {
          arcThrough(point2(args[0]), sub2(point2(args[1]), needPen().current));
          break;
        }
        case 'pen.sagittaArc': {
          const d = point2(args);
          const off = div(scalar(args[2]), math.hypot(...d));
          const { current } = needPen();
          arcThrough(
            [add(current[0], d[0]), add(current[1], d[1])],
            [sub(div(d[0], 2), mul(d[1], off)), add(div(d[1], 2), mul(d[0], off))],
          );
          break;
        }
        case 'pen.close': {
          lineTo(needPen().start);
          const { segments, splines } = needPen();
          finish(segments, false);
          if (splines.length > 0) {
            drawings.push({ ...take(drawings), splines });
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
        case 'drawing.mirror': {
          const top = take(drawings);
          const centre = point2(args[0]);
          drawings.push(
            top,
            mapDrawing(top, (segment) => mapSegment(segment, (q) => across2(q, centre))),
          );
          break;
        }
        case 'drawing.mirrorInLine': {
          const top = take(drawings);
          const [direction, from] = [point2(args[0]), point2(args[1] ?? [0, 0])];
          const to: P2 = [add(from[0], direction[0]), add(from[1], direction[1])];
          drawings.push(
            top,
            mapDrawing(top, (segment) => mapSegment(segment, (q) => mirrorAcross(q, from, to)), true),
          );
          break;
        }
        case 'drawing.scale': {
          const factor = scalar(args[0]);
          const centre = point2(args[1] ?? [0, 0]);
          guard('scale: factor > 0', factor);
          if (factor.v <= 0) {
            throw new NoRule('a scale that turns a drawing over has no rule');
          }
          drawings.push(
            mapDrawing(take(drawings), (segment) => {
              const mapped = mapSegment(segment, (q) => along2(centre, sub2(q, centre), factor));
              return mapped.kind === 'arc' ? { ...mapped, r: mul(mapped.r, factor) } : mapped;
            }),
          );
          break;
        }
        case 'drawing.cut': {
          const tool = take(drawings);
          const from = take(drawings);
          drawings.push({ ...from, cuts: [...(from.cuts ?? []), tool] });
          break;
        }
        case 'drawing.fuse': {
          const b = take(drawings);
          const a = take(drawings);
          if (a.cuts ?? b.cuts) {
            throw new NoRule('a fuse of drawings with cuts has no rule');
          }
          drawings.push({
            segments: [...a.segments, ...b.segments],
            ...((a.splines ?? b.splines) ? { splines: [...(a.splines ?? []), ...(b.splines ?? [])] } : {}),
            construction: [...a.construction, ...b.construction],
            outlines: [...a.outlines, ...b.outlines],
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
            guard('rounded rectangle: straight width > 0', cx);
            guard('rounded rectangle: straight length > 0', cy);
          }
          finish(kept, true);
          break;
        }
        case 'drawing.circle': {
          const r = scalar(args[0]);
          const centre: P2 = [term(0), term(0)];
          const start: P2 = [r, term(0)];
          finish([{ kind: 'arc', c: centre, r, a: start, b: start, turn: 1 }], true);
          break;
        }
        case 'drawing.polygon': {
          const r = scalar(args[0]);
          const [, sides] = args;
          if (typeof sides !== 'number' || !Number.isInteger(sides) || sides < 3) {
            throw new NoRule('a polygon whose count of sides is no whole number from 3 has no rule');
          }
          const corners = Array.from({ length: sides }, (_, at): P2 => {
            const angle = -((Math.PI * 2) / sides) * at;
            return [mul(r, Math.sin(angle)), mul(r, Math.cos(angle))];
          });
          guard('polygon: radius > 0', r);
          finish(
            corners.map((b, at): Segment => ({ kind: 'line', a: corners.at(at - 1)!, b })),
            true,
          );
          break;
        }
        case 'sketch.onPlane': {
          const drawing = take(drawings);
          const name = args[0] ?? 'XY';
          const n = planeNormal(name);
          if (!n) {
            throw new NoRule(`plane ${JSON.stringify(name)} has no rule`);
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
          const sketch = take(sketches);
          solids.push(withCuts(sketch, scalar(args[0])));
          break;
        }
        case 'solid.revolve': {
          const sketch = take(sketches);
          const [name = 'Z'] = args;
          if (args.length > 1 || (name !== 'X' && name !== 'Y' && name !== 'Z')) {
            throw new NoRule('revolve with an angle or about another axis has no rule');
          }
          if (sketch.drawing.cuts) {
            throw new NoRule('revolve of a drawing with cuts has no rule');
          }
          solids.push(revolve(sketch, name));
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
          const radius = rule === 'solid.fillet' && operand.region ? amount : undefined;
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
          const made = rule === 'solid.shell' ? shell(operand, amount) : yield* fillet(operand, amount);
          if (made.surfaces.length === operand.surfaces.length) {
            mark(offer, 'no-guard', 'a fillet that made no face');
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
          solids.push(translate(operand, vector(args[0])));
          break;
        }
        case 'solid.sphere': {
          const r = scalar(args[0]);
          guard('sphere: radius > 0', r);
          const shape: RuleShape = { kind: 'sphere', c: kv([0, 0, 0]), r };
          const surface: RuleSurface = { family: 'sphere', label: 'sphere', shape, anchors: [], xdirs: [] };
          solids.push({ surfaces: [surface], aux: [], ...noOutline });
          break;
        }
        case 'solid.box': {
          const [p, q] = [vector(args[0]), vector(args[1])];
          // From the lesser corner at the base, so that the outline goes round one way.
          const [x, y, z] = p.map((value, at) => (value.v < q[at]!.v ? [value, q[at]!] : [q[at]!, value]));
          const [x0, x1] = x as [Term, Term];
          const [y0, y1] = y as [Term, Term];
          const [z0, z1] = z as [Term, Term];
          const corners: P2[] = [
            [x0, y0],
            [x1, y0],
            [x1, y1],
            [x0, y1],
          ];
          finish(
            corners.map((a, at): Segment => ({ kind: 'line', a, b: corners[(at + 1) % 4]! })),
            true,
          );
          const plane = { origin: math.vec(0, 0, z0), x: kv([1, 0, 0]), y: kv([0, 1, 0]), n: kv([0, 0, 1]) };
          solids.push(extrude({ drawing: take(drawings), plane }, sub(z1, z0)));
          break;
        }
        case 'solid.rotate': {
          const operand = take(solids);
          solids.push(rotate(operand, scalar(args[0]), vector(args[1] ?? [0, 0, 0]), vector(args[2] ?? [0, 0, 1])));
          break;
        }
        case 'solid.mirror': {
          const n = planeNormal(args[0]);
          if (!n) {
            throw new NoRule(`plane ${JSON.stringify(args[0])} has no rule`);
          }
          const operand = take(solids);
          const from = vector(args[1] ?? [0, 0, 0]);
          const flip = (d: Vec): Vec => math.vsub(d, vmul(kv(n), mul(math.vdot(d, kv(n)), 2)));
          const { capsOf: _, ...mirrored } = place(operand, 'turn', {
            at: (q) => vadd(from, flip(math.vsub(q, from))),
            turned: flip,
            atBase: (q) => sub3(q, scale3(n, 2 * dot3(sub3(q, valuesOf(from)), n))),
          });
          // What the separation guards read of an outline goes the other way round in a mirror.
          solids.push({ ...mirrored, region: undefined });
          break;
        }
        case 'solid.group': {
          const operand = take(solids);
          const receiver = take(solids);
          solids.push(both(operation.op, receiver, operand));
          break;
        }
        case 'solid.fuse':
        case 'solid.cut':
        case 'solid.intersect': {
          const operand = take(solids);
          const receiver = take(solids);
          const kind = rule === 'solid.intersect' ? 'common' : rule === 'solid.cut' ? 'cut' : 'fuse';
          solids.push(join(operation.op, kind, [receiver, operand]));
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
  return { solids, finders, booleans, opaque: opaque !== undefined, guards, marks, identities, reached };
}
