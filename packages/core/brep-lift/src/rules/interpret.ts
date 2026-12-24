/**
 * The rule vocabulary and its interpreter: profiles of lines and arcs, sketches on standard planes, straight
 * extrusion, full revolution, shell, fillets between coaxial surfaces of revolution, translation and booleans as
 * pass-through. Each operation family proposes surfaces as expressions over the slots, from the operation's recorded
 * arguments. Topology is never predicted: the kernel's table at the base says which surfaces exist.
 */
import { createLowering, isLiftExpression, pointersOf, Unliftable } from '#expression.js';
import type { SlotResolver } from '#expression.js';
import { arithmetic, valuesOf } from '#tape.js';
import type { Term, Vec, Vec3, Tape } from '#tape.js';
import { axisOf, meridianIn, offsetSurface, revolvesAbout } from '#surfaces.js';
import type { Axis, RuleSurface } from '#surfaces.js';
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
      'pen.close',
      'pen.closeWithMirror',
      'drawing.mirror',
      'drawing.fuse',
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
  // Every pair of extrusions across a fuse or a cut is guarded; for a pair no guard describes (a cylinder through a
  // wall, a turning side, a solid of revolution) every number of both operands is `no-guard`.
  boolean: { guards: 'complete', rules: ['solid.fuse', 'solid.cut'] },
  // Guarded on faces, and on the circle edges of solids of revolution (`edges.inBox` on circles about a coordinate
  // axis); elsewhere a clause is not certified and its finder's parameters are `no-guard`.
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

type P2 = readonly [Term, Term];
/** `turn` is the way an arc runs from `a` to `b`: 1 anticlockwise, −1 clockwise. A whole circle ends where it starts. */
export type Segment =
  | Readonly<{ kind: 'line'; a: P2; b: P2 }>
  | Readonly<{ kind: 'arc'; c: P2; r: Term; a: P2; b: P2; turn: number }>;
/** One closed outline; `simple` when its own guards keep it from touching itself (a circle, a rectangle). */
export type Outline = Readonly<{ segments: readonly Segment[]; simple: boolean }>;
type Drawing = Readonly<{
  segments: readonly Segment[];
  construction: ReadonlyArray<readonly [P2, P2]>;
  /** The outlines a 2D fuse joined; one for a drawing as the pen left it. */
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
}>;

/** The set of points of a solid: an extrusion, or two sets fused or cut. */
export type Region = Leaf | Readonly<{ cut: boolean; parts: readonly [Region, Region] }>;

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

/** A solid as the rules know it: the surfaces its faces can lie on. */
export type RuleSolid = Readonly<{
  surfaces: readonly RuleSurface[];
  aux: readonly RuleSurface[];
  /** The corners of its profiles: a vertex on one is that corner, and no other crossing of the same surfaces. */
  corners: readonly Corner[];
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

/** A fuse or cut, and the solids on each side of it. */
export type BooleanUse = Readonly<{ operation: string; cut: boolean; operands: readonly [RuleSolid, RuleSolid] }>;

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
  guards: ReadonlyArray<Readonly<{ name: string; value: Term; source: 'rule' | 'topology' }>>;
  marks: readonly LiftMark[];
  /** Numeric arguments of every operation with a rule, for `unused-at-base`. */
  reached: readonly Term[];
}>;

/** Replicad's standard planes by name: x direction and normal. */
const standardPlanes: ReadonlyMap<string, readonly [Vec3, Vec3]> = new Map<string, readonly [Vec3, Vec3]>([
  [
    'XY',
    [
      [1, 0, 0],
      [0, 0, 1],
    ],
  ],
  [
    'YZ',
    [
      [0, 1, 0],
      [1, 0, 0],
    ],
  ],
  [
    'ZX',
    [
      [0, 0, 1],
      [0, 1, 0],
    ],
  ],
  [
    'XZ',
    [
      [1, 0, 0],
      [0, -1, 0],
    ],
  ],
  [
    'YX',
    [
      [0, 1, 0],
      [0, 0, -1],
    ],
  ],
  [
    'ZY',
    [
      [0, 0, 1],
      [-1, 0, 0],
    ],
  ],
]);

/**
 * The normal of a standard plane name, or `undefined`.
 * @param name - `XY`, `XZ`, `YZ`, `ZX`, `YX` or `ZY`.
 * @returns The unit normal.
 */
export function planeNormal(name: unknown): Vec3 | undefined {
  return typeof name === 'string' ? standardPlanes.get(name)?.[1] : undefined;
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

const pointNumbers = (q: P2): Term[] => [q[0], q[1]];
const segmentNumbers = (segment: Segment): Term[] =>
  segment.kind === 'line'
    ? [...pointNumbers(segment.a), ...pointNumbers(segment.b)]
    : [...pointNumbers(segment.c), segment.r, ...pointNumbers(segment.a), ...pointNumbers(segment.b)];
const drawingNumbers = (drawing: Drawing): Term[] => [
  ...drawing.segments.flatMap((segment) => segmentNumbers(segment)),
  ...drawing.construction.flatMap(([a, b]) => [...pointNumbers(a), ...pointNumbers(b)]),
];

/**
 * The sine of a turn the kernel's shell may take for a smooth join: it then leaves the solid whole. Measured on walls
 * 0.25 to 3 mm thick: 5 degrees fail and 6 hold where an arc ends, 1 fails and 3 hold between lines. At 0.05 mm turns
 * up to 8 degrees fail.
 */
const smoothTurn = { arc: Math.sin((8 * Math.PI) / 180), line: Math.sin((3 * Math.PI) / 180) };

/** Raised inside the interpreter for an operation it cannot carry. */
class NoRule extends Error {}

/**
 * Interpret the operation stream.
 * @param tape - The tape.
 * @param input - The lift input.
 * @param resolve - The slot of a parameter node.
 * @param controls - Negative controls (tests only).
 * @returns The solids, finders, family guards and marks.
 */
// oxlint-disable-next-line max-lines-per-function, complexity -- one interpreter over the vocabulary.
// oxlint-disable-next-line max-params -- the tape, the input, the slot resolver and the controls.
export function* interpret(
  tape: Tape,
  input: LiftInput,
  resolve: SlotResolver,
  controls: LiftControls = {},
): Generator<undefined, Interpretation> {
  const math = arithmetic(tape);
  const { term, add, sub, mul, div, neg, sqrt, abs, vadd, vmul, kv } = math;
  const lower = createLowering(math, resolve);
  const guards: Array<{
    name: string;
    value: Term;
    source: 'rule' | 'topology';
  }> = [];
  const marks: LiftMark[] = [];
  const reached: Term[] = [];
  const finders: FinderUse[] = [];
  const booleans: BooleanUse[] = [];
  const drawings: Drawing[] = [];
  const sketches: Sketch[] = [];
  const solids: RuleSolid[] = [];
  const horizontalFillet = controls['fillet-revolved']?.meridianOffset === 'horizontal';

  const guard = (name: string, value: Term, source: 'rule' | 'topology' = 'rule'): void => {
    if (tape.live(value)) {
      guards.push({ name, value, source });
    }
  };
  const scalar = (value: unknown, fallback?: number): Term => {
    if (value === undefined && fallback !== undefined) {
      return term(fallback);
    }
    if (!isLiftExpression(value)) {
      throw new NoRule(`expected a number, got ${typeof value}`);
    }
    const out = lower(value);
    reached.push(out);
    return out;
  };
  const point2 = (value: unknown, fallback?: readonly [number, number]): P2 => {
    if (value === undefined && fallback) {
      return [term(fallback[0]), term(fallback[1])];
    }
    if (!Array.isArray(value) || value.length < 2) {
      throw new NoRule('expected a 2D point');
    }
    return [scalar(value[0]), scalar(value[1])];
  };
  const point3 = (value: unknown): Vec => {
    if (!Array.isArray(value) || value.length < 3) {
      throw new NoRule('expected a 3D point');
    }
    return [scalar(value[0]), scalar(value[1]), scalar(value[2])];
  };
  const sub2 = (a: P2, b: P2): P2 => [sub(a[0], b[0]), sub(a[1], b[1])];
  const segmentGuards = (segments: readonly Segment[], label: string): void => {
    for (const [index, segment] of segments.entries()) {
      if (segment.kind === 'line') {
        const d = sub2(segment.b, segment.a);
        const length = Math.hypot(d[0].v, d[1].v);
        if (length > 0) {
          guard(
            `${label} segment ${String(index)}: keeps its direction and length`,
            add(mul(d[0], d[0].v / length), mul(d[1], d[1].v / length)),
          );
        }
      } else {
        guard(`${label} arc ${String(index)}: radius > 0`, segment.r);
      }
    }
  };

  // ---- pen
  type Pen = { start: P2; current: P2; direction: P2; segments: Segment[] };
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
  const mirrorAcross = (q: P2, a: P2, b: P2): P2 => {
    const d = sub2(b, a);
    const length2 = add(mul(d[0], d[0]), mul(d[1], d[1]));
    const w = sub2(q, a);
    const s = div(add(mul(w[0], d[0]), mul(w[1], d[1])), length2);
    const foot: P2 = [add(a[0], mul(d[0], s)), add(a[1], mul(d[1], s))];
    return [sub(mul(foot[0], 2), q[0]), sub(mul(foot[1], 2), q[1])];
  };
  /** `sense` is −1 for a map that mirrors. */
  const mapSegment = (segment: Segment, f: (q: P2) => P2, sense = 1): Segment =>
    segment.kind === 'line'
      ? { kind: 'line', a: f(segment.a), b: f(segment.b) }
      : {
          kind: 'arc',
          c: f(segment.c),
          r: segment.r,
          a: f(segment.a),
          b: f(segment.b),
          turn: segment.turn * sense,
        };
  // oxlint-disable-next-line max-params -- the segments, whether the outline is simple and its construction line.
  const finish = (segments: readonly Segment[], simple: boolean, construction: Drawing['construction'] = []): void => {
    segmentGuards(segments, 'profile');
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
          const [u, v] = [directionAt(drawn.at(index - 1)!, 'b'), directionAt(segment, 'a')];
          return sub(mul(u[0], v[1]), mul(u[1], v[0]));
        },
      }));
    });

  // ---- solids
  const extrude = (sketch: Sketch, depth: Term): RuleSolid => {
    guard('extrude: depth keeps its sign', mul(depth, Math.sign(depth.v) || 1));
    const { plane } = sketch;
    const step = vmul(plane.n, depth);
    const surfaces: RuleSurface[] = [];
    const side = (label: string, a: Vec, b: Vec): RuleSurface => {
      const direction = math.vsub(b, a);
      return {
        family: 'extrude',
        label,
        definite: true,
        shape: { kind: 'plane', p: a, n: math.vcross(direction, plane.n) },
        anchors: [a, b, vadd(a, step), vadd(b, step)],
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
          definite: true,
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
        definite: true,
        shape: { kind: 'plane', p: origin, n: plane.n },
        anchors: [],
        xdirs: [plane.x, plane.y],
      });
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
            { surfaces, aux, corners: [], region },
            { surfaces, aux, corners: [], region: leaf },
          ],
        });
      }
      region = region ? { cut: false, parts: [region, leaf] } : leaf;
    }
    return {
      surfaces,
      aux,
      corners: cornersOf(sketch),
      region,
      joined: sketch.drawing.outlines.length > 1 ? 'drawing.fuse' : undefined,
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
      throw new NoRule('revolve rule written for sketch planes that hold the Z axis');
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
    for (const [index, segment] of sketch.drawing.segments.entries()) {
      const label = `revolve ${String(index)}`;
      const a = meridian(segment.a);
      const b = meridian(segment.b);
      for (const q of [a, b]) {
        const r = rho(q);
        if (tape.live(r) && Math.abs(r.v) > 1e-12) {
          guard(`${label}: profile point keeps its side of the axis`, mul(r, Math.sign(r.v)));
        } else if (tape.live(r)) {
          marks.push({
            values: [r],
            pointers: [],
            reason: 'equality',
            detail: `${label}: profile point on the axis`,
          });
        }
      }
      if (segment.kind === 'arc') {
        const c = meridian(segment.c);
        const centre = at(c[1]);
        surfaces.push(
          !tape.live(c[0]) && Math.abs(c[0].v) < 1e-12
            ? {
                family: 'revolve',
                label,
                definite: true,
                shape: { kind: 'sphere', c: centre, r: segment.r },
                anchors: [],
                xdirs,
              }
            : {
                family: 'revolve',
                label,
                definite: true,
                shape: {
                  kind: 'torus',
                  c: centre,
                  a: zAxis,
                  major: rho(c),
                  minor: segment.r,
                },
                anchors: [],
                xdirs,
              },
        );
        continue;
      }
      const [ra, rb] = [rho(a), rho(b)];
      if (!tape.live(ra) && !tape.live(rb) && Math.abs(ra.v) < 1e-12 && Math.abs(rb.v) < 1e-12) {
        continue;
      }
      if (same(a[1], b[1])) {
        surfaces.push({
          family: 'revolve',
          label,
          definite: true,
          shape: { kind: 'plane', p: at(a[1]), n: zAxis },
          anchors: [],
          xdirs,
        });
      } else if (same(ra, rb)) {
        surfaces.push({
          family: 'revolve',
          label,
          definite: true,
          shape: { kind: 'cylinder', p: at(a[1]), a: zAxis, r: ra },
          anchors: [at(b[1])],
          xdirs,
        });
      } else {
        surfaces.push({
          family: 'revolve',
          label,
          definite: true,
          shape: {
            kind: 'cone',
            p: at(a[1]),
            a: zAxis,
            r: ra,
            slope: div(sub(rb, ra), sub(b[1], a[1])),
          },
          anchors: [at(b[1])],
          xdirs,
        });
      }
    }
    if (sketch.drawing.outlines.length > 1) {
      // No separation guard is written for outlines about an axis.
      const whole = { surfaces, aux: [], corners: [] };
      booleans.push({ operation: 'drawing.fuse', cut: false, operands: [whole, whole] });
    }
    return { surfaces, aux: [], corners: cornersOf(sketch) };
  };

  const shell = (operand: RuleSolid, thickness: Term): RuleSolid => {
    guard('shell: thickness keeps its sign', mul(thickness, Math.sign(thickness.v) || 1));
    for (const [index, { turn, isArc }] of operand.corners.entries()) {
      const sine = turn();
      const base = Math.abs(sine.v);
      const least = isArc ? smoothTurn.arc : smoothTurn.line;
      if (base > least) {
        // Turned the other way, the offsets of a corner's walls meet at their other crossing, or not at all.
        guard(`shell: corner ${String(index)} keeps its turn`, sub(mul(sine, Math.sign(sine.v)), least));
      } else if (base > 1e-9) {
        marks.push({
          values: [sine, thickness],
          pointers: [],
          reason: 'no-guard',
          detail: 'shell: a corner the kernel may take for a smooth join',
        });
      }
    }
    const surfaces: RuleSurface[] = [...operand.surfaces];
    for (const surface of operand.surfaces) {
      surfaces.push(offsetSurface(math, surface, thickness, `${surface.label} offset +t`));
      surfaces.push(offsetSurface(math, surface, neg(thickness), `${surface.label} offset -t`));
    }
    return { surfaces, aux: operand.aux, corners: operand.corners };
  };

  const fillet = function* (operand: RuleSolid, radius: Term): Generator<undefined, RuleSolid> {
    guard('fillet: radius > 0', radius);
    const tori: RuleSurface[] = [];
    const axes: Axis[] = [];
    for (const surface of operand.surfaces) {
      const axis = axisOf(math, surface.shape);
      if (axis && !axes.some((known) => revolvesAbout(math, surface.shape, known))) {
        axes.push(axis);
      }
    }
    const cross2 = (a: P2, b: P2): Term => sub(mul(a[0], b[1]), mul(a[1], b[0]));
    for (const axis of axes) {
      const members = operand.surfaces.filter((surface) => revolvesAbout(math, surface.shape, axis));
      for (let i = 0; i < members.length; i += 1) {
        for (let j = i + 1; j < members.length; j += 1) {
          yield;
          const first = meridianIn(math, members[i]!.shape, axis);
          const second = meridianIn(math, members[j]!.shape, axis);
          if (first.kind !== 'line' || second.kind !== 'line') {
            continue;
          }
          const across = cross2(first.direction, second.direction);
          if (Math.abs(across.v) < 1e-12) {
            continue;
          }
          const offset = (line: typeof first, sign: number): P2 => {
            const [dx, dy] = line.direction;
            if (horizontalFillet && Math.abs(dy.v) > 1e-12 && Math.abs(dx.v) > 1e-12) {
              return [add(line.point[0], mul(radius, sign)), line.point[1]];
            }
            const length = sqrt(add(mul(dx, dx), mul(dy, dy)));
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
              const centre: P2 = [add(p1[0], mul(first.direction[0], t)), add(p1[1], mul(first.direction[1], t))];
              if (centre[0].v <= 0) {
                continue;
              }
              tori.push({
                family: 'fillet-revolved',
                label: `fillet ${members[i]!.label} / ${members[j]!.label} (${String(s1)}, ${String(s2)})`,
                definite: false,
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
    return { surfaces: [...operand.surfaces, ...tori], aux: operand.aux, corners: operand.corners };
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
    ...stacks.sketches.flatMap((sketch) => [
      ...drawingNumbers(sketch.drawing),
      ...sketch.plane.origin,
      ...sketch.plane.x,
      ...sketch.plane.y,
      ...sketch.plane.n,
    ]),
    ...(pen
      ? [...pen.segments.flatMap((segment) => segmentNumbers(segment)), ...pen.current, ...pen.start, ...pen.direction]
      : []),
  ];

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
      const pointers = new Set<string>();
      pointersOf(args, input, pointers);
      marks.push({
        values: [],
        pointers: [...pointers],
        reason: 'no-rule',
        detail: `${operation.op}: after ${opaque}`,
      });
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
      if (rule.startsWith('faces.') || rule.startsWith('edges.')) {
        // A clause with no consuming operation before it: its selection is not consumed by a lifted operation.
        continue;
      }
      switch (rule) {
        case 'draw': {
          pen = {
            start: point2(args[0], [0, 0]),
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
        case 'pen.tangentArc': {
          const p = needPen();
          const d: P2 = [scalar(args[0]), scalar(args[1])];
          const length = sqrt(add(mul(p.direction[0], p.direction[0]), mul(p.direction[1], p.direction[1])));
          const normal: P2 = [div(neg(p.direction[1]), length), div(p.direction[0], length)];
          const s = div(add(mul(d[0], d[0]), mul(d[1], d[1])), mul(add(mul(d[0], normal[0]), mul(d[1], normal[1])), 2));
          guard('tangent arc: turning sense held', mul(s, Math.sign(s.v) || 1));
          const centre: P2 = [add(p.current[0], mul(normal[0], s)), add(p.current[1], mul(normal[1], s))];
          const end: P2 = [add(p.current[0], d[0]), add(p.current[1], d[1])];
          p.segments.push({
            kind: 'arc',
            c: centre,
            r: abs(s),
            a: p.current,
            b: end,
            turn: Math.sign(s.v) || 1,
          });
          const radiusVector = sub2(end, centre);
          p.direction = s.v > 0 ? [neg(radiusVector[1]), radiusVector[0]] : [radiusVector[1], neg(radiusVector[0])];
          p.current = end;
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
        case 'drawing.mirror': {
          const top = drawings.at(-1);
          if (!top) {
            throw new NoRule('mirror with no drawing');
          }
          const centre = point2(args[0]);
          const f = (q: P2): P2 => [sub(mul(centre[0], 2), q[0]), sub(mul(centre[1], 2), q[1])];
          drawings.push({
            segments: top.segments.map((segment) => mapSegment(segment, f)),
            construction: top.construction.map(([a, b]) => [f(a), f(b)] as const),
            outlines: top.outlines.map(({ segments, simple }) => ({
              segments: segments.map((segment) => mapSegment(segment, f)),
              simple,
            })),
          });
          break;
        }
        case 'drawing.fuse': {
          const b = drawings.pop();
          const a = drawings.pop();
          if (!a || !b) {
            throw new NoRule('fuse needs two drawings');
          }
          drawings.push({
            segments: [...a.segments, ...b.segments],
            construction: [...a.construction, ...b.construction],
            outlines: [...a.outlines, ...b.outlines],
          });
          break;
        }
        case 'drawing.rectangle':
        case 'drawing.roundedRectangle': {
          const hw = div(scalar(args[0]), 2);
          const hh = div(scalar(args[1]), 2);
          const r = rule === 'drawing.rectangle' ? term(0) : scalar(args[2], 0);
          if (tape.live(r) && r.v <= 0) {
            throw new NoRule('a rounded rectangle with radius 0 at the base');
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
        case 'sketch.onPlane': {
          const drawing = drawings.pop();
          if (!drawing) {
            throw new NoRule('sketchOnPlane with no drawing');
          }
          const name = args[0] ?? 'XY';
          const frame = typeof name === 'string' ? standardPlanes.get(name) : undefined;
          if (!frame) {
            throw new NoRule(`plane ${JSON.stringify(name)} has no rule`);
          }
          const [x, n] = frame;
          const y: Vec3 = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
          const offset = args[1] === undefined ? term(0) : scalar(args[1]);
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
          const sketch = sketches.pop();
          if (!sketch) {
            throw new NoRule('extrude with no sketch');
          }
          solids.push(extrude(sketch, scalar(args[0])));
          break;
        }
        case 'solid.revolve': {
          const sketch = sketches.pop();
          if (!sketch) {
            throw new NoRule('revolve with no sketch');
          }
          if (args.length > 0 && !(args.length === 1 && isLiftExpression(args[0]) && lower(args[0]).v === 360)) {
            throw new NoRule('revolve with an angle or axis has no rule');
          }
          solids.push(revolve(sketch));
          break;
        }
        case 'solid.shell':
        case 'solid.fillet': {
          const operand = solids.pop();
          if (!operand) {
            throw new NoRule(`${rule} with no solid`);
          }
          const amount = scalar(args[0]);
          const clauses: FinderClause[] = [];
          let elements: 'faces' | 'edges' | undefined;
          while (index + 1 < operations.length) {
            const next = input.rules.get(operations[index + 1]!.op);
            if (!next || !(next.startsWith('faces.') || next.startsWith('edges.'))) {
              break;
            }
            elements = next.startsWith('faces.') ? 'faces' : 'edges';
            clauses.push({ rule: next, args: operations[index + 1]!.args });
            index += 1;
          }
          if (elements) {
            finders.push({
              operation: operation.op,
              elements,
              clauses,
              operand,
              consumes: [amount],
            });
          }
          if (operand.joined !== undefined) {
            // The rules offset and blend what one feature made; over a boolean their guards are not complete.
            marks.push({
              values: [amount, ...numbersOf(operand)],
              pointers: [],
              reason: 'no-guard',
              detail: `boolean:${operand.joined}`,
            });
          }
          solids.push(rule === 'solid.shell' ? shell(operand, amount) : yield* fillet(operand, amount));
          break;
        }
        case 'solid.translate': {
          const operand = solids.pop();
          if (!operand) {
            throw new NoRule('translate with no solid');
          }
          solids.push(translate(operand, point3(args[0])));
          break;
        }
        case 'solid.fuse':
        case 'solid.cut': {
          const operand = solids.pop();
          const receiver = solids.pop();
          if (!operand || !receiver) {
            throw new NoRule(`${rule} needs two solids`);
          }
          booleans.push({ operation: operation.op, cut: rule === 'solid.cut', operands: [receiver, operand] });
          solids.push({
            surfaces: [...receiver.surfaces, ...operand.surfaces],
            aux: [...receiver.aux, ...operand.aux],
            corners: [...receiver.corners, ...operand.corners],
            region:
              receiver.region && operand.region
                ? { cut: rule === 'solid.cut', parts: [receiver.region, operand.region] }
                : undefined,
            joined: operation.op,
          });
          break;
        }
        default: {
          throw new NoRule(`"${rule}" is not interpreted`);
        }
      }
    } catch (error) {
      if (!(error instanceof NoRule) && !(error instanceof Unliftable)) {
        throw error;
      }
      const pointers = new Set<string>();
      pointersOf(args, input, pointers);
      marks.push({
        values: [],
        pointers: [...pointers],
        reason: error instanceof Unliftable && error.reason === 'geometry-read' ? 'geometry-read' : 'no-rule',
        detail: `${operation.op}: ${error.message}`,
      });
      // The operation acts on shapes the rules no longer model: every number on the stacks before it (and after it,
      // for what it pushed before failing) may move a face it made, and from here on the stacks are opaque (D27).
      opaque = operation.op;
      marks.push({
        values: [...stackNumbers(before), ...stackNumbers({ solids, drawings, sketches })],
        pointers: [],
        reason: 'no-rule',
        detail: `${operation.op}: no rule`,
        level: 'first-order',
      });
    }
  }
  return { solids, finders, booleans, opaque: opaque !== undefined, guards, marks, reached };
}
