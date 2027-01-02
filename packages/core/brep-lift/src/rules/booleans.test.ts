/**
 * Separation guards of booleans, on the rules alone: operation streams go through the interpreter, and the guards are
 * evaluated at other parameter values. No kernel runs; the property test compares with the exact topology of boxes.
 */
import type { SlotResolver } from '#expression.js';
import { failedScalarGuards, scalarGuardMargins } from '@taucad/scalar-core';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { loadModel } from '#fixtures.test-support.js';
import { guardBooleans } from '#rules/booleans.js';
import type { BooleanGuards } from '#rules/booleans.js';
import { interpret } from '#rules/interpret.js';
import { liftInterpreter } from '#rules/interpreter.js';
import { createTape } from '#tape.js';
import type { RuleSurface } from '#surfaces.js';
import type { Term } from '#tape.js';
import type { LiftExpression, LiftNode, LiftRuleName, TracedOperation } from '#types.js';

type Values = Readonly<Record<string, number>>;
type Scalars = Record<string, LiftNode>;
type Model = (p: Scalars) => readonly TracedOperation[];

const node = (op: string, value: number, operands: readonly LiftExpression[]): LiftNode => ({ op, value, operands });
const valueOf = (x: LiftExpression): number => (typeof x === 'number' ? x : x.value);
const add = (a: LiftExpression, b: LiftExpression): LiftNode => node('add', valueOf(a) + valueOf(b), [a, b]);
const sub = (a: LiftExpression, b: LiftExpression): LiftNode => node('sub', valueOf(a) - valueOf(b), [a, b]);
const mul = (a: LiftExpression, b: LiftExpression): LiftNode => node('mul', valueOf(a) * valueOf(b), [a, b]);
const most = (a: LiftExpression, b: LiftExpression): LiftNode => node('max', Math.max(valueOf(a), valueOf(b)), [a, b]);

const op = (rule: LiftRuleName, ...args: readonly unknown[]): TracedOperation => ({ op: rule, args });
/** An extrusion of a drawing, moved. */
const solid = (
  drawing: TracedOperation | readonly TracedOperation[],
  height: LiftExpression,
  at: readonly LiftExpression[] = [0, 0, 0],
): TracedOperation[] => [
  ...[drawing].flat(),
  op('sketch.onPlane'),
  op('solid.extrude', height),
  op('solid.translate', at),
];
const fuse = op('solid.fuse');
const cut = op('solid.cut');
const { table, shadows } = loadModel('hollow-box');

function run<R>(steps: Generator<undefined, R>): R {
  for (;;) {
    const step = steps.next();
    if (step.done) {
      return step.value;
    }
  }
}

type Guarded = BooleanGuards & {
  /** Why the interpreter lowers a parameter. */
  lowered: readonly string[];
  /** The surfaces of the solid that is returned. */
  surfaces: readonly RuleSurface[];
  /** The guards, of any rule, that fail at these values. */
  failed(changed?: Values): string[];
  /** Whether surfaces that share a plane at the base alone are still on it. */
  coincides(changed: Values): boolean;
  /** What the interpreter holds to be zero, and is not at these values. */
  broken(changed: Values): string[];
};

/** The guards of a model at its base values. */
function guard(base: Values, model: (p: Scalars) => readonly TracedOperation[]): Guarded {
  const names = Object.keys(base);
  const tape = createTape();
  const slots = names.map((name, index) => ({ name, index }));
  const scalars = Object.fromEntries(
    names.map((name) => [name, { op: 'parameter', value: base[name]!, operands: [], label: name }]),
  );
  const operations = model(scalars);
  const rules = new Map(operations.map(({ op: rule }) => [rule, rule as LiftRuleName]));
  const resolve: SlotResolver = ({ label }) => {
    const slot = slots.find(({ name }) => name === label);
    return slot && tape.slot(slot.index, base[slot.name]!);
  };
  const interpretation = run(
    interpret(tape, { table, shadows, slots: [], operations, rules, interpreter: liftInterpreter }, resolve, []),
  );
  const at = (changed: Values) => tape.builder.follow(names.map((name) => changed[name] ?? base[name]!));
  const generic = [1.0137, 1.0531].map((factor) =>
    at(Object.fromEntries(names.map((name, index) => [name, (base[name]! + 0.0113 * index) * factor ** (index + 1)]))),
  );
  const found = run(
    guardBooleans({
      tape,
      resolve,
      ...interpretation,
      identical: (value) => generic.every((registers) => Math.abs(registers()[value.r]!) < 1e-9 * (1 + value.v)),
    }),
  );
  const guards = [
    ...interpretation.guards.map(({ name, value }) => ({ detail: name, value })),
    ...found.guards.map(({ detail, value }) => ({ detail, value })),
  ].filter(({ value }: { value: Term }) => tape.live(value));
  const margin = scalarGuardMargins.topology;
  return {
    ...found,
    lowered: interpretation.marks.map(({ detail }) => detail),
    surfaces: interpretation.solids.flatMap(({ surfaces }) => surfaces),
    failed: (changed = {}) => {
      const plain = guards.map(({ value }) => ({ reg: value.r, margin, source: 'topology', slots: [] }) as const);
      return failedScalarGuards(plain, Float64Array.from(at(changed)())).map((index) => guards[index]!.detail);
    },
    coincides: (changed) => {
      const registers = at(changed)();
      return found.coincidences.every(({ value }) => Math.abs(registers[value.r]!) < 1e-9);
    },
    broken: (changed) => {
      const registers = at(changed)();
      return interpretation.identities
        .filter(({ value }) => Math.abs(registers[value.r]!) >= 1e-9)
        .map(({ detail }) => detail);
    },
  };
}

describe('guardBooleans', () => {
  it('keeps a post inside the rounded corner of a plate', () => {
    // The corner of the post leaves the corner circle where (r - 25)·√2 = r.
    const model = guard({ r: 50, inset: 25 }, (p) => [
      ...solid(op('drawing.roundedRectangle', 800, 1200, p['r']), 25, [0, 0, 100]),
      ...solid(op('drawing.rectangle', 50, 50), 100, [sub(375, p['inset']!), sub(575, p['inset']!), 0]),
      fuse,
    ]);
    const onset = (25 * Math.SQRT2) / (Math.SQRT2 - 1);
    expect(model.marks).toEqual([]);
    expect(model.failed()).toEqual([]);
    expect(model.failed({ r: onset - 0.01 })).toEqual([]);
    expect(model.failed({ r: onset + 0.01 })).toContainEqual(expect.stringContaining('faces stay apart'));
    expect(model.failed({ inset: 14 })).toContainEqual(expect.stringContaining('faces stay apart'));
  });

  it('keeps a cutter inside the body it hollows', () => {
    const model = guard({ wall: 2, base: 3 }, (p) => [
      ...solid(op('drawing.rectangle', 30, 20), 12),
      ...solid(op('drawing.rectangle', sub(30, mul(2, p['wall']!)), sub(20, mul(2, p['wall']!))), 20, [
        0,
        0,
        p['base']!,
      ]),
      cut,
    ]);
    expect(model.marks).toEqual([]);
    expect(model.failed({ wall: 0.01, base: 0.01 })).toEqual([]);
    expect(model.failed({ wall: -0.01 })).not.toEqual([]);
    expect(model.failed({ base: -0.01 })).not.toEqual([]);
  });

  it('keeps two solids apart by one direction, and by one alone', () => {
    const model = guard({ x: 20, r: 4 }, (p) => [
      ...solid(op('drawing.circle', p['r']), 10),
      ...solid(op('drawing.circle', 5), 10, [p['x']!, 0, 0]),
      fuse,
    ]);
    expect(model.guards).toHaveLength(1);
    expect(model.failed({ r: 14.9 })).toEqual([]);
    expect(model.failed({ r: 15.1 })).toHaveLength(1);
    expect(model.failed({ x: 9.1 })).toEqual([]);
    expect(model.failed({ x: 8.9 })).toHaveLength(1);
  });

  /** A plate with a row of blind holes, `pitch` apart. */
  const row = (count: number): Guarded =>
    guard({ pitch: 10, r: 2, first: 10, depth: 5 }, (p) => [
      ...solid(op('drawing.rectangle', 8000, 40), 12),
      ...Array.from({ length: count }, (_, index) => [
        ...solid(op('drawing.circle', p['r']), 20, [add(p['first']!, mul(index, p['pitch']!)), 0, p['depth']!]),
        cut,
      ]).flat(),
    ]);

  it('should keep a row of holes apart by neighbours, with guards that grow with the holes', () => {
    const [few, many] = [row(10), row(40)];
    expect(many.marks).toEqual([]);
    expect(many.guards.length).toBeLessThan(4.5 * few.guards.length);
    // Every hole meets every other at once, and each pair of them is refused by what its neighbours keep.
    expect(many.failed()).toEqual([]);
    expect(many.failed({ pitch: 4.001 })).toEqual([]);
    expect(many.failed({ pitch: 3.999 })).toContainEqual(expect.stringContaining('solids stay apart'));
    expect(many.failed({ pitch: 9, r: 4.501 })).toContainEqual(expect.stringContaining('solids stay apart'));
  });

  it('should refuse a solid that jumps over its neighbour to one it has no guard with', () => {
    const model = guard({ a: 0, b: 20, c: 40 }, (p) =>
      ['a', 'b', 'c'].flatMap((name, index) => [
        ...solid(op('drawing.rectangle', 10, 10), 10, [p[name]!, 0, 0]),
        ...(index > 0 ? [fuse] : []),
      ]),
    );
    expect(model.guards.filter(({ detail }) => detail.includes('solids stay apart'))).toHaveLength(2);
    expect(model.failed({ a: 9.9, b: 20, c: 30.1 })).toEqual([]);
    const jumps: readonly Values[] = [{ a: 35 }, { a: 40 }, { a: 60 }, { c: 5 }, { a: 25, b: 5 }];
    for (const changed of jumps) {
      expect(model.failed(changed)).not.toEqual([]);
    }
  });

  it('should compare no more pairs than its count allows', () => {
    // 315 solids apart are 49,455 pairs.
    const model = row(315);
    expect(model.marks).toContainEqual(
      expect.objectContaining({ reason: 'program-too-large', detail: 'boolean:solid.cut: over 49152 pairs of faces' }),
    );
  });

  it('should turn no profile by an angle that a parameter moves off a whole turn', () => {
    const turned = (angle: (p: Scalars) => LiftExpression) =>
      guard({ r: 10 }, (p) => [
        op('draw', [0, 0]),
        op('pen.hLineTo', p['r']!),
        op('pen.vLineTo', 5),
        op('pen.hLineTo', 0),
        op('pen.close'),
        op('sketch.onPlane', 'XZ'),
        op('solid.revolve', angle(p)),
      ]).lowered;
    expect(turned(() => 360)).toEqual([]);
    expect(turned((p) => mul(p['r']!, 36))).not.toEqual([]);
  });

  it('should ask the sides of one drawing once whether two of them are one, however many outlines it has', () => {
    const teeth = Array.from({ length: 50 }, (_, index) => index);
    const holes = Array.from({ length: 40 }, (_, index) => index);
    const model = guard({ r: 1 }, (p) => [
      op('draw', [0, 0]),
      ...teeth.flatMap(() => [op('pen.vLine', 1), op('pen.hLine', 5), op('pen.vLine', -1), op('pen.hLine', 5)]),
      op('pen.vLine', -20),
      op('pen.hLine', -500),
      op('pen.close'),
      ...holes.flatMap((index) => [
        op('drawing.circle', p['r']!),
        op('drawing.translate', [10 * index + 10, -10]),
        op('drawing.cut'),
      ]),
      op('sketch.onPlane'),
      op('solid.extrude', 10),
    ]);
    // Too many guards to write. No two sides are one, so the volume keeps its rate.
    expect(model.marks.length).toBeGreaterThan(0);
    for (const mark of model.marks) {
      expect(mark).toMatchObject({ reason: 'program-too-large', isLocal: true });
    }
  });

  it('should not bury an end in a mirrored outline that is full there', () => {
    // The pocket opens as soon as its floor sinks into the block.
    const model = guard({ z: 10 }, (p) => [
      ...solid(
        [
          op('draw', [-10, 0]),
          op('pen.vLine', 10),
          op('pen.hLine', 20),
          op('pen.vLine', -10),
          op('pen.closeWithMirror'),
        ],
        10,
      ),
      ...solid(op('drawing.rectangle', 2, 2), 5, [0, 3, p['z']!]),
      cut,
    ]);
    expect(model.buried.size).toBe(0);
    expect(model.coincides({ z: 9 })).toBe(false);
  });

  /** Whether a square tool with a corner at a point stands in a body, as a fuse and a cut at its top say. */
  const standsIn = (body: readonly TracedOperation[], [x, y]: readonly [number, number]) => {
    const [fused, removed] = [fuse, cut].map((operation) =>
      guard({ z: 10 }, (p) => [
        ...solid(body, 10),
        // The first corner of a rectangle, where the rules look, is its least one.
        ...solid(op('drawing.rectangle', 0.5, 0.5), 5, [x + 0.25, y + 0.25, p['z']!]),
        operation,
      ]),
    ) as [Guarded, Guarded];
    expect([...fused.marks, ...removed.marks]).toEqual([]);
    // Sunk into what is full, a boss changes nothing and a pocket opens; in what is empty, the other way round.
    expect(removed.buried.size).toBe(1 - fused.buried.size);
    expect(removed.coincides({ z: 9 })).toBe(fused.buried.size === 0);
    return fused.buried.size === 1;
  };

  describe.each([
    ['an eighth', Math.PI / 4],
    ['a quarter', Math.PI / 2],
    ['a half', Math.PI],
    ['three quarters', Math.PI * 1.5],
  ])('with an arc of %s of a circle', (_, sweep) => {
    it.each([
      ['one way', 1, 1, false],
      ['the other way', 1, -1, false],
      ['one way, turned round', -1, -1, false],
      ['the other way, turned round', -1, 1, false],
      ['one way, mirrored', 1, 1, true],
      ['the other way, mirrored', 1, -1, true],
    ] as const)('should see a point on or by its chord inside, drawn %s', (...[, sx, sy, isMirrored]) => {
      const [c, s] = [Math.cos(sweep / 2), Math.sin(sweep / 2)];
      const at = (u: number, v: number): [number, number] => [sx * u, sy * v];
      // The arc is about the origin; the lines at its ends are tangent to it, and long enough to clear its circle.
      const l = sweep === Math.PI ? 15 : 5;
      const body = [
        op('draw', at(10 * c - l * s, -10 * s - l * c)),
        op('pen.lineTo', at(10 * c, -10 * s)),
        op('pen.tangentArc', 0, sy * 20 * s),
        op('pen.lineTo', at(10 * c - l * s, 10 * s + l * c)),
        op('pen.close'),
        ...(isMirrored ? [op('drawing.mirror', [0, 0])] : []),
      ];
      const chord = (isMirrored ? -sx : sx) * 10 * c;
      for (const by of [0, 1e-16, -1e-16, 1e-12, -1e-12, 1e-6, -1e-6]) {
        for (const y of [-1, 0, 0.7]) {
          expect(standsIn(body, [chord + by, y])).toBe(true);
        }
      }
    });
  });

  it.each([
    ['one way', 1],
    ['the other way', -1],
  ])('should see a point on the chord of a notch outside, drawn %s', (_, sy) => {
    const body = [
      op('draw', [-12, -12 * sy]),
      op('pen.hLine', 24),
      op('pen.vLine', 7 * sy),
      op('pen.hLine', -6),
      op('pen.tangentArc', 0, 10 * sy),
      op('pen.hLine', 6),
      op('pen.vLine', 7 * sy),
      op('pen.hLine', -24),
      op('pen.close'),
    ];
    for (const by of [0, 1e-12, -1e-12]) {
      expect(standsIn(body, [6 + by, -1.5])).toBe(false);
      expect(standsIn(body, [6 + by, 0])).toBe(false);
    }
  });

  it('should look from the centre of a circle that lies on the chord of an arc', () => {
    // The review's block with a round end: the pocket opens as its floor sinks.
    const block = [
      op('draw', [0, -5]),
      op('pen.hLine', 10),
      op('pen.vLine', 10),
      op('pen.hLine', -10),
      op('pen.tangentArc', 0, -10),
      op('pen.close'),
    ];
    const model = guard({ z: 10 }, (p) => [
      ...solid(block, 10),
      ...solid(op('drawing.circle', 2), 5, [0, 0, p['z']!]),
      cut,
    ]);
    expect(model.buried.size).toBe(0);
    expect(model.coincides({ z: 9 })).toBe(false);
    expect(standsIn(block, [0, -2])).toBe(true);
  });

  it('takes a contact that is an identity, and none that holds at the base alone', () => {
    const stacked = (top: (p: Scalars) => LiftExpression) =>
      guard({ h: 10, z: 10, w: 8 }, (p) => [
        ...solid(op('drawing.rectangle', 20, 20), p['h']!),
        ...solid(op('drawing.rectangle', p['w'], 8), 5, [0, 0, top(p)]),
        fuse,
      ]);
    expect(stacked((p) => p['h']!)).toMatchObject({ marks: [], coincidences: [] });
    expect(stacked((p) => p['h']!).failed({ h: 3, w: 19 })).toEqual([]);

    // The post's foot grows into the plate as `z` falls: there it changes nothing. Above it, there is a gap.
    const loose = stacked((p) => p['z']!);
    expect(loose).toMatchObject({ marks: [], coincidences: [] });
    expect(loose.failed({ z: 9 })).toEqual([]);
    expect(loose.failed({ z: 10.001 })).toEqual(['solid.fuse 0: an end stays buried']);
    expect(loose.failed({ h: 9.999 })).toEqual(['solid.fuse 0: an end stays buried']);
    // Out at the plate's other side.
    expect(loose.failed({ z: -0.001 })).not.toEqual([]);
  });

  it('buries no end that reaches past the other operand', () => {
    const model = guard({ h: 10, z: 10 }, (p) => [
      ...solid(op('drawing.rectangle', 20, 20), p['h']!),
      ...solid(op('drawing.rectangle', 30, 8), 5, [0, 0, p['z']!]),
      fuse,
    ]);
    expect(model.buried.size).toBe(0);
    expect(model.coincidences).toHaveLength(1);
  });

  it('buries no end that another outline of its drawing shares', () => {
    // One circle stands on the plate, the other beside it: their common end is a face there.
    const model = guard({ h: 10, z: 10 }, (p) => [
      ...solid(op('drawing.rectangle', 20, 20), p['h']!),
      ...solid(
        [
          op('drawing.circle', 3),
          op('draw', [30, 0]),
          op('pen.hLine', 5),
          op('pen.vLine', 5),
          op('pen.close'),
          op('drawing.fuse'),
        ],
        5,
        [0, 0, p['z']!],
      ),
      fuse,
    ]);
    expect(model.buried.size).toBe(0);
  });

  /** What fails, by the boolean rules alone, in a model that no boolean refuses at the base. */
  const failing = (base: Values, model: Model): ((changed?: Values) => string[]) => {
    const found = guard(base, model);
    expect(found.marks).toEqual([]);
    expect(found.failed()).toEqual([]);
    return (changed) => found.failed(changed).filter((name) => name.startsWith('solid.') || name.startsWith('boolean'));
  };
  const outline = (first: readonly LiftExpression[], ...points: ReadonlyArray<readonly LiftExpression[]>) => [
    op('draw', first),
    ...points.map((point) => op('pen.lineTo', point)),
    op('pen.close'),
  ];
  const turned = (first: readonly LiftExpression[], ...points: ReadonlyArray<readonly LiftExpression[]>) => [
    ...outline(first, ...points),
    op('sketch.onPlane', 'XZ'),
    op('solid.revolve'),
  ];

  it('should let a cylinder cross a wall between the ends of its side', () => {
    const failed = failing({ y: 0.5, x: 0.5 }, (p) => [
      ...solid(op('drawing.rectangle', 20, 20), 10),
      ...solid(op('drawing.circle', 4), 20, [add(10, p['x']!), p['y']!, 1]),
      cut,
    ]);
    expect(failed({ y: 5.99 })).toEqual([]);
    expect(failed({ y: 6.01 })).not.toEqual([]);
    expect(failed({ x: 3.9 })).toEqual([]);
    expect(failed({ x: -4 })).not.toEqual([]);
    expect(failed({ x: 4 })).not.toEqual([]);
  });

  it('should keep two walls on a circle over a tenth of what is left between them', () => {
    // The kernel leaves a wall in two at the seam of its circle where the gap there is narrower.
    const failed = failing({ w: 6 }, (p) => [
      ...solid(op('drawing.circle', 10), 10),
      ...solid(op('drawing.rectangle', p['w'], 8), 20, [0, 10, 1]),
      cut,
    ]);
    expect(failed({ w: 3.3 })).toEqual([]);
    expect(failed({ w: 3.1 })).toContainEqual(expect.stringContaining('walls keep crossing'));
  });

  it('should not take two cylinders that cross for apart', () => {
    const { marks } = guard({ r: 2 }, (p) => [
      ...solid(op('drawing.circle', 2), 10),
      op('drawing.circle', p['r']),
      op('sketch.onPlane', 'YZ'),
      op('solid.extrude', 20),
      op('solid.translate', [-10, 0, 5]),
      fuse,
    ]);
    expect(marks.map(({ detail }) => detail)).toEqual([expect.stringContaining('cylinder of radius 2 mm')]);
  });

  it('should let a side turn between the walls it crosses', () => {
    // Its slope ends at the height `y` on the plane of a side of the plate; the hole is under it.
    const failed = failing({ x: 12, y: 9 }, (p) => [
      ...solid(outline([0, 0], [20, 0], [p['x']!, p['y']!]), 10),
      ...solid(op('drawing.circle', 1), 20, [12, 3, 0]),
      cut,
    ]);
    expect(failed({ x: 18 })).toEqual([]);
    expect(failed({ y: 4 })).toContainEqual(expect.stringContaining('faces stay apart'));
    const slope = failing({ x: 1 }, (p) => [
      ...solid(op('drawing.rectangle', 40, 30), 10),
      ...solid(outline([-5, -20], [5, -20], [add(p['x']!, 5), 20], [-5, 20]), 20, [0, 0, -1]),
      cut,
    ]);
    expect(slope({ x: 14 })).toEqual([]);
    expect(slope({ x: 19 })).toContainEqual(expect.stringContaining('walls keep crossing'));
  });

  it('should keep a third face from where two walls cross', () => {
    // The slope leaves through the side at `y` = 15, and the hole's edge comes to that place.
    const failed = failing({ x: 9 }, (p) => [
      ...solid(op('drawing.rectangle', 40, 30), 10),
      ...solid(op('drawing.circle', 3), 10, [sub(0, p['x']!), 15, 0]),
      cut,
      ...solid(outline([-5, -20], [5, -20], [5, 20], [-4, 20]), 20, [0, 0, -1]),
      cut,
    ]);
    expect(failed({ x: 7.2 })).toEqual([]);
    expect(failed({ x: 6 })).not.toEqual([]);
  });

  it('should keep the corner of a side that turns', () => {
    const failed = failing({ y: 14 }, (p) => [
      ...solid(outline([-15, 0], [15, 0], [14, 10], [0, p['y']!], [-14, 10]), 8),
      ...solid(op('drawing.circle', 3), 8, [0, 5, 0]),
      cut,
    ]);
    expect(failed({ y: 10.2 })).toEqual([]);
    expect(failed({ y: 10.05 })).toEqual(['boolean: a corner keeps its turn']);
  });

  it('should keep two arcs from one circle, where the kernel makes one face of them', () => {
    const drawing = (p: Scalars) => [
      op('draw', [0, 0]),
      op('pen.lineTo', [30, 0]),
      op('pen.lineTo', [30, 10]),
      op('pen.tangentArc', -5, 5),
      op('pen.tangentArc', sub(0, p['r']!), sub(0, p['r']!)),
      op('pen.lineTo', [12, 8]),
      op('pen.lineTo', [0, 8]),
      op('pen.close'),
    ];
    const failed = failing({ r: 4 }, (p) => [
      ...solid(drawing(p), 12),
      ...solid(op('drawing.circle', 2), 12, [6, 4, 0]),
      cut,
    ]);
    expect(failed({ r: 5 })).toEqual(['boolean: a corner keeps its turn']);
    expect(failed({ r: 5.001 })).toEqual([]);
  });

  it('should hold a hole in every face of a turned solid', () => {
    // A cone from 20 at a height of 4 to 10 at 12, round a bore of 3.
    const failed = failing({ x: 6.5, r: 2, q: 10 }, (p) => [
      ...turned([3, 0], [20, 0], [20, 4], [p['q']!, 12], [3, 12]),
      ...solid(op('drawing.circle', p['r']), 30, [p['x']!, 0, -5]),
      cut,
    ]);
    expect(failed({ x: 7.99 })).toEqual([]);
    expect(failed({ x: 8.01 })).toContainEqual(expect.stringContaining('faces stay apart'));
    expect(failed({ x: 4.9 })).not.toEqual([]);
    expect(failed({ q: 8.4 })).not.toEqual([]);
    expect(failed({ q: 18, r: 3 })).toEqual([]);
  });

  it('should certify no solid with a whole ring', () => {
    const { marks } = guard({ x: 20 }, (p) => [
      ...solid(op('drawing.circle', 25), 10),
      op('drawing.circle', 3),
      op('drawing.translate', [p['x']!, 5]),
      op('sketch.onPlane', 'XZ'),
      op('solid.revolve'),
      cut,
    ]);
    expect(marks.map(({ detail }) => detail)).toEqual([
      'boolean:solid.cut: a ring about an axis, which the kernel may lose after a boolean',
    ]);
    const halves = guard({ r: 2 }, (p) => [
      op('draw', [24, 5]),
      op('pen.threePointsArcTo', [16, 5], [20, 9]),
      op('pen.threePointsArcTo', [24, 5], [20, 1]),
      op('pen.close'),
      op('sketch.onPlane', 'XZ'),
      op('solid.revolve'),
      ...solid(op('drawing.circle', p['r']), 10),
      fuse,
    ]);
    expect(halves.marks.map(({ detail }) => detail)).toEqual([
      'boolean:solid.fuse: a ring about an axis, which the kernel may lose after a boolean',
    ]);
  });

  it.each([
    [
      'a turned solid of two outlines',
      'several outlines turned about an axis',
      [
        op('drawing.rectangle', 10, 4),
        op('drawing.translate', [20, 5]),
        op('drawing.rectangle', 10, 4),
        op('drawing.translate', [40, 5]),
        op('drawing.fuse'),
        op('sketch.onPlane', 'XZ'),
        op('solid.revolve'),
      ],
    ],
    [
      'a fillet of upright edges',
      'a fillet of other edges than those in one named plane',
      [...solid(op('drawing.rectangle', 40, 40), 15), op('solid.fillet', 2), op('edges.inDirection', 'Z')],
    ],
    [
      'a shell that is open at both ends',
      'a shell that opens both ends of an extrusion',
      [...solid(op('drawing.circle', 20), 15), op('solid.shell', 2), op('faces.parallelTo', 'XY')],
    ],
    [
      'a shell that is open at a side',
      'a shell that opens no end of an extrusion',
      [...solid(op('drawing.rectangle', 40, 40), 15), op('solid.shell', 2), op('faces.inPlane', 'XZ', 20)],
    ],
    [
      'a shell that is open at the end with a fillet',
      'a shell open at an end with a fillet',
      [
        ...solid(op('drawing.rectangle', 40, 40), 15),
        op('solid.fillet', 2),
        op('edges.inPlane', 'XY', 15),
        op('solid.shell', 1),
        op('faces.inPlane', 'XY', 15),
      ],
    ],
  ])('should certify no boolean of %s', (_name, why, made) => {
    const { marks } = guard({ r: 3 }, (p) => [...made, ...solid(op('drawing.circle', p['r']), 5, [0, 0, 40]), fuse]);
    expect(marks.map(({ detail }) => detail)).toContain(`boolean:solid.fuse: an operand with no guard: ${why}`);
  });

  it('should keep a side that turns at an angle to a plane it crosses', () => {
    // It crosses the side of the plate at `y` = 15, 60 mm long; the kernel makes one face of the two when they are parallel.
    const failed = failing({ y: 0.5 }, (p) => [
      ...solid(op('drawing.rectangle', 40, 30), 10),
      ...solid(outline([-30, sub(15, p['y']!)], [30, add(p['y']!, 15)], [30, 30], [-30, 30]), 20, [0, 0, -1]),
      cut,
    ]);
    expect(failed({ y: 0.31 })).toEqual([]);
    expect(failed({ y: 0.29 })).toContainEqual(expect.stringContaining('walls keep crossing'));
  });

  it('should know that an end on a plane is under a turned solid', () => {
    const { coincidences, buried } = guard({ h: 10 }, (p) => [
      ...solid(op('drawing.rectangle', 40, 40), 10),
      ...turned([0, 4], [10, 4], [8, 20], [0, 20]),
      fuse,
      ...solid(op('drawing.circle', 3), p['h']!, [0, 2, 0]),
      cut,
    ]);
    expect(buried.size).toBe(0);
    expect(coincidences.map(({ detail }) => detail)).toContain('solid.cut 1: two faces on one surface at the base');
  });

  it('should keep what comes near a shell off by more than its corners are', () => {
    const post = (...shell: readonly TracedOperation[]) =>
      failing({ x: 1 }, (p) => [
        ...solid(op('drawing.rectangle', 40, 30), 10),
        ...shell,
        ...solid(op('drawing.circle', 3), 8, [p['x']!, 0, 1]),
        fuse,
      ]);
    const shelled = post(op('solid.shell', 2), op('faces.inPlane', 'XY', 10));
    expect(shelled({ x: 14.996 })).toEqual([]);
    expect(shelled({ x: 14.998 })).toContainEqual(expect.stringContaining('faces stay apart'));
    expect(shelled({ x: 16 })).not.toEqual([]);
  });

  it('should certify no solid with a blend in pieces, which the kernel joins or does not', () => {
    const slot = (p: Scalars, ...made: readonly TracedOperation[]) => [
      ...solid(op('drawing.roundedRectangle', 50, 20, 10), 15),
      ...made,
      ...solid(op('drawing.circle', p['r']), 30, [0, 0, -5]),
      cut,
    ];
    expect(guard({ r: 3 }, (p) => slot(p)).marks).toEqual([]);
    const { marks } = guard({ r: 3 }, (p) => slot(p, op('solid.fillet', 2), op('edges.inPlane', 'XY', 15)));
    expect(marks.map(({ detail }) => detail)).toEqual([
      'boolean:solid.cut: a fillet round two arcs of one circle, which the kernel may leave in pieces',
    ]);
  });

  it('should know the hollow of a shell', () => {
    // The hollow has a corner of 2 and a blend of 2 from its end at 14.
    const cup = (p: Scalars) => [
      ...solid(op('drawing.roundedRectangle', 60, 40, 3), 15),
      op('solid.fillet', 2.5),
      op('edges.inPlane', 'XY', 15),
      op('solid.shell', p['t']),
      op('faces.inPlane', 'XY', 0),
      ...solid(op('drawing.rectangle', 6, 4), 2, [26.5, 0, p['z']!]),
      fuse,
    ];
    const model = guard({ t: 1, z: 3 }, cup);
    expect(model.marks).toEqual([]);
    expect(model.failed({ t: 0.9 })).toEqual([]);
    expect(model.failed({ t: 2.99995 })).toContain('shell: hollow keeps sides');
    expect(model.failed({ t: 16 })).toContain('shell: hollow keeps its depth');
    const failed = failing({ t: 1, z: 3 }, cup);
    expect(failed({ z: 10.49 })).toEqual([]);
    expect(failed({ z: 10.51 })).not.toEqual([]);
  });

  it('should keep a tab off the blend of a rounded lid', () => {
    const failed = failing({ z: 2 }, (p) => [
      ...solid(op('drawing.circle', 20), 15),
      op('solid.fillet', 3),
      op('edges.inPlane', 'XY', 15),
      ...solid(op('drawing.rectangle', 8, 8), 2, [22, 0, p['z']!]),
      fuse,
    ]);
    expect(failed({ z: 9.99 })).toEqual([]);
    expect(failed({ z: 10.01 })).not.toEqual([]);
    const hole = failing({ x: 1 }, (p) => [
      ...solid(op('drawing.circle', 20), 15),
      op('solid.fillet', 3),
      op('edges.inPlane', 'XY', 15),
      ...solid(op('drawing.circle', 3), 30, [p['x']!, 0, -5]),
      cut,
    ]);
    expect(hole({ x: 13.99 })).toEqual([]);
    expect(hole({ x: 14.01 })).toContainEqual(expect.stringContaining('faces stay apart'));
    // The blend moves with the lid.
    const moved = failing({ z: 2 }, (p) => [
      ...solid(op('drawing.circle', 20), 15),
      op('solid.fillet', 3),
      op('edges.inPlane', 'XY', 15),
      op('solid.translate', [0, 0, -5]),
      ...solid(op('drawing.rectangle', 8, 8), 2, [22, 0, p['z']!]),
      fuse,
    ]);
    expect(moved({ z: 4.99 })).toEqual([]);
    expect(moved({ z: 5.01 })).not.toEqual([]);
  });

  it('keeps a hand-drawn profile from meeting itself', () => {
    // An L whose foot is `t` high and whose post is `u` wide.
    const model = guard({ t: 4, u: 4 }, (p) => [
      ...solid(
        [
          op('draw', [0, 0]),
          op('pen.hLine', 20),
          op('pen.vLine', p['t']),
          op('pen.hLine', sub(p['u']!, 20)),
          op('pen.vLine', sub(20, p['t']!)),
          op('pen.hLineTo', 0),
          op('pen.close'),
        ],
        10,
      ),
      ...solid(op('drawing.rectangle', 1, 1), 20, [2, 2, 0]),
      cut,
    ]);
    expect(model.marks).toEqual([]);
    expect(model.failed({ t: 19, u: 19 })).toEqual([]);
    expect(model.failed({ t: 2.4 })).not.toEqual([]);
  });

  it.each([
    ['where it is', false],
    ['moved', true],
  ])('should refuse a profile that crosses itself in every boolean that uses it, %s', (_, isMoved) => {
    // The bow tie is refused in the fuse; the cut that uses the result must not take it as checked.
    const bowTie = [
      op('draw', [-6, -4]),
      op('pen.lineTo', [6, 4]),
      op('pen.vLine', -8),
      op('pen.lineTo', [-6, 4]),
      op('pen.close'),
    ];
    const model = guard({ x: 3, h: 10 }, (p) => [
      ...solid(op('drawing.rectangle', 60, 60), p['h']!),
      ...solid(bowTie, 8),
      ...solid(op('drawing.rectangle', 2, 2), 8, [20, 0, 0]),
      fuse,
      ...(isMoved ? [op('solid.translate', [p['x']!, 0, 5])] : []),
      cut,
    ]);
    expect(model.marks.map(({ detail }) => detail)).toEqual([
      'boolean:solid.fuse: an outline that crosses or touches itself',
      'boolean:solid.cut: an outline that crosses or touches itself',
    ]);
  });

  describe('an offset outline', () => {
    /** A drawing moved out by `d`, as a prism. */
    const offset = (base: Values, drawing: Model): Guarded =>
      guard(base, (p) => solid([...drawing(p), op('drawing.offset', p['d'])], 5));
    const plate: Model = () => [op('drawing.rectangle', 20, 10)];
    /** An L, whose inner corner is at [18, 12]. */
    const ell: Model = () => [
      op('draw', [0, 0]),
      op('pen.hLine', 30),
      op('pen.vLine', 12),
      op('pen.hLine', -12),
      op('pen.vLine', 10),
      op('pen.hLineTo', 0),
      op('pen.close'),
    ];
    /** A box with an arc of sagitta `s` for its upper end, whose corners keep an angle. */
    const arched: Model = (p) => [
      op('draw', [0, 0]),
      op('pen.hLine', 30),
      op('pen.vLine', 50),
      op('pen.threePointsArcTo', [0, 50], [15, add(50, p['s']!)]),
      op('pen.close'),
    ];

    it('should keep a length for every side', () => {
      const inward = offset({ d: -2 }, plate);
      expect(inward.lowered).toEqual([]);
      expect(inward.failed({ d: -4.99 })).toEqual([]);
      expect(inward.failed({ d: -4.996 })).toContain('offset: each side stays');
      const outward = offset({ d: 2 }, plate);
      expect(outward.failed({ d: 500 })).toEqual([]);
      // Out, the two sides at the inner corner get shorter; in, all others do.
      const out = offset({ d: 2 }, ell);
      expect(out.failed({ d: 9.9 })).toEqual([]);
      expect(out.failed({ d: 9.996 })).toContain('offset: each side stays');
      const back = offset({ d: -2 }, ell);
      expect(back.failed({ d: -5.99 })).toEqual([]);
      expect(back.failed({ d: -5.996 })).toContain('offset: each side stays');
    });

    it('should keep a radius for every arc', () => {
      const disc = offset({ d: -3 }, () => [op('drawing.circle', 10)]);
      expect(disc.failed({ d: -9.98 })).toEqual([]);
      expect(disc.failed({ d: -9.995 })).toEqual(['offset: each side stays']);
      const rounded = offset({ d: -3 }, () => [op('drawing.roundedRectangle', 40, 30, 6)]);
      expect(rounded.failed({ d: -5.98 })).toEqual([]);
      expect(rounded.failed({ d: -5.995 })).toContain('offset: each side stays');
    });

    it('should keep a side that is long enough for its distance', () => {
      // An arc of 0.09 mm is offset by 90: rounding turns its ends, and a smaller one would come off its sides.
      const model = offset({ d: 90, r: 5 }, (p) => [op('drawing.roundedRectangle', 400, 300, p['r'])]);
      expect(model.failed({ r: 0.1 })).toEqual([]);
      expect(model.failed({ r: 0.08 })).toContain('offset: each side stays');
      expect(model.failed({ r: 0.08, d: 20 })).toEqual([]);
    });

    it('should keep the two ends of an arc apart for its distance, however long its radius is', () => {
      // A line runs smoothly into an arc of a radius of 0.51 mm whose end moves by `c`: a chord of about that length.
      const bent = offset({ d: 500, c: 0.8 }, (p) => [
        op('draw', [0, 0]),
        op('pen.hLine', 300),
        op('pen.tangentArcTo', [add(300, p['c']!), mul(mul(p['c']!, p['c']!), 1 / 1.02)]),
        op('pen.lineTo', [200, 500]),
        op('pen.close'),
      ]);
      expect(bent.lowered).toEqual([]);
      expect(bent.failed({ c: 0.51 })).toEqual([]);
      expect(bent.failed({ c: 0.4 })).toContain('offset: each side stays');
      expect(bent.failed({ c: 0.0013 })).toContain('offset: each side stays');
      expect(bent.failed({ c: 0.4, d: 300 })).toEqual([]);
      // A whole circle has no ends, and a chord of nothing.
      expect(offset({ d: 500 }, () => [op('drawing.circle', 0.51)]).lowered).toEqual([]);
    });

    it('should not take a side that has passed through nothing for one', () => {
      // At -11 the 20 by 10 plate has sides of 2 and 12 mm that run the other way.
      expect(offset({ d: -2 }, plate).failed({ d: -11 })).toContain('offset: each side stays');
    });

    it('should keep the hand of an outline that turns over', () => {
      const model = offset({ d: 1, h: 10 }, (p) => [
        op('draw', [0, 0]),
        op('pen.hLine', 20),
        op('pen.vLine', p['h']),
        op('pen.hLine', -20),
        op('pen.close'),
      ]);
      expect(model.failed({ h: 0.1 })).toEqual([]);
      expect(model.failed({ h: -10 })).toContain('offset: the way the outline runs');
    });

    it('should hold two sides that go on smoothly to it', () => {
      const model = offset({ d: 1, s: 0 }, (p) => [
        op('draw', [0, 0]),
        op('pen.hLine', 10),
        op('pen.lineTo', [20, p['s']]),
        op('pen.vLineTo', 10),
        op('pen.hLineTo', 0),
        op('pen.close'),
      ]);
      expect(model.broken({ d: 2 })).toEqual([]);
      expect(model.broken({ s: 0.5 })).toContain('offset: two sides that go on smoothly');
    });

    it('should keep the hand that the sides move to', () => {
      for (const d of [2, -2]) {
        const model = offset({ d }, ell);
        expect(model.failed({ d: Math.sign(d) * 0.02 })).toEqual([]);
        expect(model.failed({ d: Math.sign(d) * 0.01 })).toContain('offset: some distance');
        expect(model.failed({ d: -d })).toContain('offset: some distance');
      }
    });

    it('should keep the turn of a corner', () => {
      // The upper side goes up by `t` to a corner at its middle.
      const model = offset({ d: 1, t: 2 }, (p) => [
        op('draw', [0, 0]),
        op('pen.hLine', 20),
        op('pen.vLine', 10),
        op('pen.lineTo', [10, add(10, p['t']!)]),
        op('pen.lineTo', [0, 10]),
        op('pen.close'),
      ]);
      expect(model.failed({ t: 0.02 })).toEqual([]);
      expect(model.failed({ t: 0.008 })).toContain('offset: a corner keeps its turn');
      expect(model.failed({ t: -2 })).toContain('offset: a corner keeps its turn');
      // A sine of 0.004 by 0.02 mm is less than the library sees.
      expect(model.failed({ t: 0.02, d: 0.02 })).toContain('offset: a corner keeps its turn');
    });

    it('should keep the way that the library takes the outline to run', () => {
      const model = offset({ d: 2, s: 6 }, arched);
      expect(model.failed({ s: 2.5 })).toEqual([]);
      expect(model.failed({ s: 2 })).toContain('offset: the way the outline runs');
      expect(offset({ d: 2, s: 2 }, arched).lowered.join(' ')).toContain('offset: the way the outline runs');
    });

    it('should keep both outlines from crossing themselves', () => {
      // Lips 6 mm apart over a wider pocket come together at 3 mm, and the pocket is open below.
      const lips = offset({ d: 1 }, () => [
        op('draw', [0, 0]),
        op('pen.hLine', 40),
        op('pen.vLine', 20),
        op('pen.hLine', -17),
        op('pen.vLine', -4),
        op('pen.hLine', 9),
        op('pen.vLine', -10),
        op('pen.hLine', -24),
        op('pen.vLine', 10),
        op('pen.hLine', 9),
        op('pen.vLine', 4),
        op('pen.hLineTo', 0),
        op('pen.close'),
      ]);
      expect(lips.marks).toEqual([]);
      expect(lips.failed({ d: 2.98 })).toEqual([]);
      expect(lips.failed({ d: 3.01 })).not.toEqual([]);
      // The foot of an L of `t` by `u` closes in the drawing itself, which no solid has.
      const source = offset({ d: 1, t: 4 }, (p) => [
        op('draw', [0, 0]),
        op('pen.hLine', 20),
        op('pen.vLine', 10),
        op('pen.lineTo', [10, sub(10, p['t']!)]),
        op('pen.lineTo', [0, 10]),
        op('pen.close'),
      ]);
      expect(source.marks).toEqual([]);
      expect(source.failed({ t: 9.9 })).toEqual([]);
      expect(source.failed({ t: 10.1 })).not.toEqual([]);
    });

    it('should look at the outline that was offset, where the offset alone is sound', () => {
      const bowTie = offset({ d: 1 }, () => [
        op('draw', [-6, -4]),
        op('pen.lineTo', [6, 5]),
        op('pen.vLine', -10),
        op('pen.lineTo', [-6, 4]),
        op('pen.close'),
      ]);
      expect([...bowTie.lowered, ...bowTie.marks.map(({ detail }) => detail)]).not.toEqual([]);
    });

    it('should join what a corner opens and cut what it closes', () => {
      const places = (d: number): string[] =>
        offset({ d }, ell).surfaces.flatMap(({ label, shape }) =>
          shape.kind === 'cylinder'
            ? [`${label.replace(/ \d+$/u, '')} ${shape.p.map(({ v }) => v).join(',')} ${String(shape.r.v)}`]
            : [],
        );
      // Out, an arc about each corner but the inner one; in, about that alone.
      expect(places(2)).toHaveLength(5);
      expect(places(2)).not.toContainEqual(expect.stringContaining('18,12,0'));
      expect(places(-2)).toEqual([expect.stringContaining('18,12,0 2')]);
    });

    it('should tell where the line of a side starts that is cut off', () => {
      // The kernel measures a cone from there, and a plane has its origin there.
      const turned = guard({ d: -1 }, (p) => [
        op('draw', [5, 0]),
        op('pen.hLine', 20),
        op('pen.vLine', 4),
        op('pen.lineTo', [12, 14]),
        op('pen.hLineTo', 5),
        op('pen.close'),
        op('drawing.offset', p['d']),
        op('sketch.onPlane', 'XZ'),
        op('solid.revolve'),
      ]);
      const cone = turned.surfaces.find(({ shape }) => shape.kind === 'cone')!;
      const heights = cone.anchors.map((anchor) => anchor[2].v);
      // The slope moves by its normal (10, 13) to start 0.79 below the corner at a height of 4, and is cut off above.
      expect(heights).toContainEqual(expect.closeTo(4 - 13 / Math.hypot(10, 13), 9));
      const plane = offset({ d: -1 }, plate).surfaces.find(({ label }) => label === 'extrude side 0')!;
      expect(plane.anchors).toHaveLength(6);
    });

    it.each<[string, Model, RegExp]>([
      ['no distance', () => [op('drawing.rectangle', 20, 10), op('drawing.offset', 0)], /offset: some distance/u],
      ['a side that goes', () => [op('drawing.rectangle', 20, 10), op('drawing.offset', -5)], /each side stays/u],
      [
        'several outlines',
        () => [op('drawing.rectangle', 20, 10), op('drawing.circle', 2), op('drawing.cut'), op('drawing.offset', 1)],
        /more than one outline/u,
      ],
      [
        'a corner that closes beside an arc',
        (p) => [...arched({ ...p, s: node('parameter', 6, []) }), op('drawing.offset', -1)],
        /closes a corner beside an arc/u,
      ],
    ])('should have no rule for %s', (_, drawing, reason) => {
      const model = guard({ h: 5 }, (p) => solid(drawing(p), p['h']!));
      expect(model.lowered.join(' ')).toMatch(reason);
    });
  });

  it('should refuse a profile whose line runs back on the line before it', () => {
    const plate = (back: number) => (p: Scalars) => [
      ...solid(
        [
          op('draw', [-20, -10]),
          op('pen.hLine', 40),
          op('pen.vLine', 20),
          op('pen.hLine', -40 - back),
          op('pen.hLine', back),
          op('pen.close'),
        ],
        10,
      ),
      ...solid(op('drawing.rectangle', 4, 4), 8, [p['x']!, 0, 7]),
      cut,
    ];
    expect(guard({ x: 3 }, plate(2)).marks[0]?.detail).toContain('runs back');
    // Two lines on one plane that go on the same way are one wall.
    expect(guard({ x: 3 }, plate(-2)).marks).toEqual([]);
  });

  it('should keep the corners of a shelled outline from turning the other way', () => {
    // The arc ends straight up at (30, 10), so the wall after it goes from a left turn to a right one at x = 30.
    const model = guard({ x: 22 }, (p) => [
      op('draw', [0, 0]),
      op('pen.hLine', 20),
      op('pen.tangentArc', 10, 10),
      op('pen.lineTo', [p['x']!, 25]),
      op('pen.hLineTo', 0),
      op('pen.close'),
      op('sketch.onPlane'),
      op('solid.extrude', 8),
      op('solid.shell', 1),
    ]);
    const turns = (x: number) => model.failed({ x }).filter((name) => name.includes('keeps its turn'));
    expect(turns(24)).toEqual([]);
    expect(turns(29.5)).toHaveLength(1);
    expect(turns(38)).toHaveLength(1);
  });

  describe('outlines cut out of a drawing', () => {
    /** A plate, 40 by 40, and what the rest of the model does with it. */
    const plate = (...rest: readonly TracedOperation[]): readonly TracedOperation[] => [
      op('drawing.rectangle', 40, 40),
      ...rest,
      op('sketch.onPlane'),
      op('solid.extrude', 10),
    ];
    const hole = (r: LiftExpression, at: readonly LiftExpression[]) => [
      op('drawing.circle', r),
      op('drawing.translate', at),
      op('drawing.cut'),
    ];

    it.each<[string, Values, Model, Values, Values]>([
      ['a side of the plate', { x: 0 }, (p) => plate(...hole(5, [p['x']!, 3])), { x: 14.99 }, { x: 15 }],
      ['the side opposite', { x: 0 }, (p) => plate(...hole(5, [p['x']!, 3])), { x: -14.99 }, { x: -15 }],
      [
        'another hole',
        { x: 0 },
        (p) => plate(...hole(5, [-6, 0]), ...hole(4, [add(p['x']!, 6), 0])),
        { x: -2.99 },
        { x: -3 },
      ],
      [
        'the way out of a larger one',
        { r: 4 },
        (p) => plate(...hole(p['r']!, [3, 0]), ...hole(8, [0, 0])),
        { r: 4.99 },
        { r: 5 },
      ],
    ])('should keep a hole from %s', (...[, base, model, inside, outside]) => {
      const guarded = guard(base, model);
      expect(guarded.marks).toEqual([]);
      expect(guarded.failed(inside)).toEqual([]);
      expect(guarded.failed(outside).join(' ')).toContain('a 2D boolean');
    });

    it('should have no rule for a tool that has a hole itself', () => {
      const model = (p: Scalars) =>
        plate(op('drawing.circle', 9), op('drawing.circle', p['r']!), op('drawing.cut'), op('drawing.cut'));
      const { marks } = guard({ r: 4 }, model);
      expect(marks).toMatchObject([
        {
          detail: expect.stringContaining('a tool that has a hole itself') as string,
          reason: 'no-guard',
          isLocal: true,
        },
      ]);
    });

    it('should cut a drawing that was mirrored, and leave the first one out', () => {
      const model = (p: Scalars) =>
        plate(
          op('drawing.circle', 2),
          op('drawing.translate', [p['x']!, 0]),
          op('drawing.mirror', [0, 0]),
          op('drawing.cut'),
        );
      // The hole is at -x, so it reaches the other side of the plate; both sides count.
      const guarded = guard({ x: 9 }, model);
      expect(guarded.marks).toEqual([]);
      expect(guarded.failed({ x: 17.9 })).toEqual([]);
      expect(guarded.failed({ x: 18 })).not.toEqual([]);
    });

    it.each(['solid.shell', 'solid.revolve'] as const)('should certify no %s of one', (rule) => {
      const drawing = plate(...hole(5, [0, 0])).slice(0, -2);
      const rest =
        rule === 'solid.shell'
          ? (p: Scalars) => [op('sketch.onPlane'), op('solid.extrude', 10), op(rule, p['t']!)]
          : (p: Scalars) => [op('drawing.translate', [add(p['t']!, 40), 0]), op('sketch.onPlane', 'XZ'), op(rule)];
      const { marks, lowered } = guard({ t: 1 }, (p) => [...drawing, ...rest(p)]);
      expect([...marks.map(({ detail }) => detail), ...lowered].join(' ')).toContain('2D boolean');
    });
  });

  it.each<[string, Model, Values, Values]>([
    [
      'through three points',
      (p) => [op('pen.threePointsArcTo', [20, 16], [add(p['x']!, 20), 8])],
      { x: 0.01 },
      { x: 0 },
    ],
    ['tangent to the line before it', (p) => [op('pen.tangentArcTo', [32, p['x']!])], { x: 0.01 }, { x: 0 }],
  ])('should keep an arc %s turning one way', (...[, arc, near, flat]) => {
    const guarded = guard({ x: 3 }, (p) => [
      op('draw', [0, 0]),
      op('pen.hLine', 20),
      ...arc(p),
      op('pen.lineTo', [10, 30]),
      op('pen.close'),
      op('sketch.onPlane'),
      op('solid.extrude', 5),
    ]);
    const turning = (x: Values) => guarded.failed(x).filter((name) => name === 'arc: turning sense held');
    expect(turning(near)).toEqual([]);
    expect(turning(flat)).toHaveLength(1);
    expect(turning({ x: -3 })).toHaveLength(1);
  });

  describe('outlines that cross themselves', () => {
    /** An outline as it leaves the pen, and the solid that is made of it. */
    const made = (points: ReadonlyArray<readonly LiftExpression[]>, how: readonly TracedOperation[]) => [
      op('draw', points[0]),
      ...points.slice(1).map((point) => op('pen.lineTo', point)),
      op('pen.close'),
      ...how,
    ];
    const extruded = [op('sketch.onPlane'), op('solid.extrude', 8)];
    const solids = [
      ['an extrusion', extruded],
      ['a shell', [...extruded, op('solid.shell', 1)]],
      ['a moved extrusion', [...extruded, op('solid.translate', [0, 0, 5])]],
      ['a revolution', [op('sketch.onPlane', 'XZ'), op('solid.revolve')]],
    ] as const;

    it.each(solids)('should refuse one at the base of %s', (_, how) => {
      const bowTie = (p: Scalars) =>
        made(
          [
            [10, 0],
            [p['w']!, 0],
            [14, 20],
            [36, 20],
          ],
          how,
        );
      expect(guard({ w: 40 }, bowTie).marks).toEqual([
        expect.objectContaining({
          reason: 'no-guard',
          detail: 'boolean:outline: an outline that crosses or touches itself',
        }),
      ]);
    });

    it.each(solids)('should guard %s until a slot reaches through it', (name, how) => {
      const model = guard({ depth: 8 }, (p) => {
        const floor = sub(20, p['depth']!);
        return made(
          [
            [20, 0],
            [60, 0],
            [60, 20],
            [45, 20],
            [45, floor],
            [35, floor],
            [35, 20],
            [20, 20],
          ],
          how,
        );
      });
      expect(model.marks).toEqual([]);
      // The bottom of the slot in the hollow of a shell comes down as far as the floor of the hollow comes up.
      const through = name === 'a shell' ? 18 : 20;
      expect(model.failed({ depth: through - 0.1 })).toEqual([]);
      expect(model.failed({ depth: through + 0.1 })).toContain('profile: sides stay apart');
    });

    it.each(solids)('should keep the triangle of %s from turning over', (name, how) => {
      const triangle = (p: Scalars) =>
        made(
          [
            [10, 0],
            [40, 0],
            [22, p['y']!],
          ],
          how,
        );
      for (const [y, sign] of [
        [20, 1],
        [-20, -1],
      ] as const) {
        const model = guard({ y }, triangle);
        expect(model.marks).toEqual([]);
        expect(model.failed({ y: 40 * sign })).toEqual([]);
        expect(model.failed({ y: 3 * sign })).toEqual([]);
        // Under the walls of a shell a triangle 2 high has no room, and its hollow is upside down.
        const low = expect(model.failed({ y: 2 * sign }));
        if (name === 'a shell') {
          low.toContain('shell: hollow keeps sides');
        } else {
          low.toEqual([]);
        }
        expect(model.failed({ y: -5 * sign })).toContain('profile: sides stay apart');
      }
    });

    it('should guard the second crossing of an arc and the line it ends on', () => {
      // The arc bulges right from (20, 0) to (20, 20). The line from there to (`x`, 0) runs through it past x = 20.
      const lens = (x: number) =>
        guard({ x }, (p) => [
          op('draw', [p['x']!, 0]),
          op('pen.lineTo', [20, 0]),
          op('pen.tangentArc', 0, 20),
          op('pen.close'),
          ...extruded,
        ]);
      expect(lens(10).marks).toEqual([]);
      expect(lens(10).failed({ x: -30 })).toEqual([]);
      expect(lens(10).failed({ x: 19 })).toEqual([]);
      expect(lens(10).failed({ x: 20.5 })).toContain('profile: sides stay apart');
      // The line leaves the half circle through the arc it starts from, and no other side comes near.
      const through = guard({ x: 20 }, (p) => [
        op('draw', [-20, -10]),
        op('pen.lineTo', [0, -10]),
        op('pen.tangentArc', 0, 20),
        op('pen.lineTo', [p['x']!, -12]),
        op('pen.lineTo', [-20, -12]),
        op('pen.close'),
        ...extruded,
      ]);
      expect(through.marks).toHaveLength(1);
    });
  });

  it('should keep a sloped line of a turned solid from passing level', () => {
    // Its cone turns over there: the outside points up while the line falls away from the axis, and down after.
    const sloped = (y: number) =>
      guard({ y }, (p) => [
        op('draw', [10, 0]),
        op('pen.hLine', 10),
        op('pen.vLine', 10),
        op('pen.lineTo', [10, p['y']!]),
        op('pen.close'),
        op('sketch.onPlane', 'XZ'),
        op('solid.revolve'),
      ]);
    for (const [y, past] of [
      [14, 9],
      [6, 11],
    ] as const) {
      expect(sloped(y).marks).toEqual([]);
      expect(sloped(y).failed({ y: (y + 10) / 2 })).toEqual([]);
      expect(sloped(y).failed({ y: past })).toEqual(['revolve 2: keeps its rise']);
    }
  });

  it('should hold a post inside a round plate on every side of it, wherever the plate is', () => {
    const model = guard({ at: 3, x: 0 }, (p) => [
      ...solid(op('drawing.circle', 20), 10, [p['at']!, p['at']!, 0]),
      ...solid(op('drawing.rectangle', 4, 4), 20, [add(p['at']!, p['x']!), p['at']!, 5]),
      fuse,
    ]);
    expect(model.marks).toEqual([]);
    for (const x of [-17, 17]) {
      expect(model.failed({ x })).toEqual([]);
    }
    for (const x of [-19, 19]) {
      expect(model.failed({ x })).toContainEqual(expect.stringContaining('faces stay apart'));
    }
  });

  it('should take two arcs of one circle for one wall', () => {
    // At this radius their two centres differ in the last digit.
    const model = guard({ r: 10.3 }, (p) => [
      op('draw', [0.1, 0.7]),
      op('pen.hLine', 20),
      op('pen.tangentArc', p['r']!, p['r']!),
      op('pen.tangentArc', sub(0, p['r']!), p['r']!),
      op('pen.hLineTo', 0),
      op('pen.close'),
      op('sketch.onPlane'),
      op('solid.extrude', 8),
    ]);
    expect(model.marks).toEqual([]);
    expect(model.failed({ r: 4 })).toEqual([]);
    expect(model.failed({ r: 30 })).toEqual([]);
  });

  it('should keep the walls of a shell thick enough for its slightest corner', () => {
    // The corner at (20, 0) turns by 3.5 degrees: the kernel's shell loses it where the sine times the wall is under 0.01.
    const model = guard({ t: 1 }, (p) => [
      op('draw', [0, 0]),
      op('pen.hLine', 20),
      op('pen.lineTo', [40, 1.2232524]),
      op('pen.vLineTo', 30),
      op('pen.hLineTo', 0),
      op('pen.close'),
      op('sketch.onPlane'),
      op('solid.extrude', 8),
      op('solid.shell', p['t']!),
    ]);
    expect(model.marks).toEqual([]);
    expect(model.failed({ t: 0.18 })).toEqual([]);
    expect(model.failed({ t: 0.16 })).toEqual(['shell: a corner keeps its turn']);
  });

  /** A shell of a turned outline, `t` or 1 thick. */
  const turnedShell = (points: (p: Scalars) => ReadonlyArray<readonly LiftExpression[]>) => (p: Scalars) => [
    op('draw', [0, 0]),
    ...points(p).map((point) => op('pen.lineTo', point)),
    op('pen.close'),
    op('sketch.onPlane', 'XZ'),
    op('solid.revolve'),
    op('solid.shell', p['t'] ?? 1),
  ];

  it('should keep a line of a turned solid leaning, to either side', () => {
    const model = guard({ r: 12 }, (p) => [
      op('draw', [0, 0]),
      op('pen.lineTo', [10, 0]),
      op('pen.lineTo', [p['r']!, 20]),
      op('pen.lineTo', [0, 20]),
      op('pen.close'),
      op('sketch.onPlane', 'XZ'),
      op('solid.revolve'),
    ]);
    // The margin is met at a slope of 0.002.
    for (const r of [8, 9.959, 10.041, 14]) {
      expect(model.failed({ r })).toEqual([]);
    }
    for (const r of [9.961, 9.9999, 10, 10.0001, 10.039]) {
      expect(model.failed({ r })).toEqual(['revolve 1: leans']);
    }
  });

  it('should keep a corner of a shelled turned solid from 0.1 radians, as between other faces', () => {
    const model = guard(
      { x: 20 },
      turnedShell((p) => [
        [14, 0],
        [16, 15],
        [p['x']!, 30],
        [0, 30],
      ]),
    );
    expect(model.marks).toEqual([]);
    // The line above goes on as the one below at x = 18, and the sine of the turn is 0.1 at 19.55.
    expect(model.failed({ x: 19.6 })).toEqual([]);
    expect(model.failed({ x: 19.4 })).toEqual(['shell: a corner keeps its turn']);
  });

  it('should keep the wall of a shell over the tolerance of the kernel', () => {
    const model = guard({ t: 1 }, (p) => [...solid(op('drawing.rectangle', 20, 20), 10), op('solid.shell', p['t']!)]);
    expect(model.failed({ t: 0.011 })).toEqual([]);
    expect(model.failed({ t: 0.00105 })).toContain('shell: thickness keeps its sign');
  });

  it('should keep the sides of the hollow of a shell apart', () => {
    const plate = guard(
      { t: 1 },
      turnedShell(() => [
        [10, 0],
        [10, 3],
        [0, 3],
      ]),
    );
    expect(plate.marks).toEqual([]);
    expect(plate.failed({ t: 1.49 })).toEqual([]);
    expect(plate.failed({ t: 1.51 })).toContain('profile: sides stay apart');
    expect(plate.failed({ t: 1.51 })).toContain('shell: hollow keeps sides');
  });

  describe('of a solid that is shelled again', () => {
    const both = op('faces.parallelTo', 'XY');
    const bottom = op('faces.inPlane', 'XY', 0);
    const [round, drawn] = [
      op('drawing.circle', 30),
      [
        [30, 0],
        [30, 30],
        [-30, 30],
        [-30, -30],
        [30, -30],
      ].map((point, at) => op(at ? 'pen.lineTo' : 'draw', point)),
    ];
    const bodies: ReadonlyArray<readonly [string, readonly TracedOperation[]]> = [
      ['a round tube', solid(round, 40)],
      ['a drawn tube', solid([...drawn, op('pen.close')], 40)],
    ];

    it.each(bodies)('should keep the two hollows in the wall of %s apart', (_, body) => {
      // The wall of 4 is hollowed from both of its sides.
      const model = guard({ t: 1 }, (p) => [...body, op('solid.shell', 4), both, op('solid.shell', p['t']!), bottom]);
      expect(model.failed({ t: 1.999 })).toEqual([]);
      expect(model.failed({ t: 1.9997 })).toContain('shell: two hollows stay apart');
    });

    it('should keep hollows of three shells apart', () => {
      // Walls of 4 and of 1 beside each hollow: 2 of the first are left, which the third takes from both sides.
      const model = guard({ t: 0.4 }, (p) => [
        ...solid(round, 40),
        op('solid.shell', 4),
        both,
        op('solid.shell', 1),
        bottom,
        op('solid.shell', p['t']!),
        bottom,
      ]);
      expect(model.failed({ t: 0.499 })).toEqual([]);
      expect(model.failed({ t: 0.4999 })).toContain('shell: two hollows stay apart');
    });

    it('should ask of a mirrored solid what it asks of the solid', () => {
      // Both shells open the top, which a mirror in an upright plane leaves where it is.
      const top = op('faces.inPlane', 'XY', 40);
      const [plain, mirrored] = [[], [op('solid.mirror', 'YZ', [0, 0, 0])]].map((moves) =>
        guard({ t: 1 }, (p) => [
          ...solid(round, 40),
          ...moves,
          op('solid.shell', 4),
          top,
          op('solid.shell', p['t']!),
          top,
        ]),
      );
      const asked = ({ guards }: Guarded) => guards.map(({ detail, value }) => [detail, value.v]);
      expect(asked(plain!)).not.toEqual([]);
      expect(asked(mirrored!)).toEqual(asked(plain!));
    });

    it('should hollow the wall a shell grew outwards', () => {
      // The solid is the void of the first shell: its wall is outside it.
      const model = guard({ t: 1 }, (p) => [
        ...solid(round, 40),
        op('solid.shell', -4),
        both,
        op('solid.shell', p['t']!),
        bottom,
      ]);
      expect(model.failed({ t: 1.999 })).toEqual([]);
      expect(model.failed({ t: 1.9997 })).toContain('shell: two hollows stay apart');
    });
  });

  it('should keep a side of a hollow long enough beside a slight corner', () => {
    // The corner at (`a`, 0) turns by 5 degrees; the side after it is cut to `a` + 0.0655 - 18.5 by the wall at 20.
    const model = guard({ a: 14 }, (p) => [
      op('draw', [0, 0]),
      op('pen.lineTo', [0, 21]),
      op('pen.lineTo', [20, 21]),
      op('pen.lineTo', [20, mul(sub(20, p['a']!), Math.tan(Math.PI / 36))]),
      op('pen.lineTo', [p['a']!, 0]),
      op('pen.close'),
      op('sketch.onPlane'),
      op('solid.extrude', 14),
      op('solid.shell', 1.5),
    ]);
    // Lost up to a length of 0.023, where the sine times the length is 0.002.
    expect(model.failed({ a: 18.5655 - 0.027 })).toEqual([]);
    expect(model.failed({ a: 18.5655 - 0.02 })).toEqual(['shell: hollow keeps sides']);
  });

  it('should know which walls of a shell are opened, moved or not, by either clause', () => {
    // 10 wide and 3 high: two walls of 1.6 leave no hollow, one leaves 1.4.
    const plate = (at: readonly LiftExpression[], how: TracedOperation, plane = 'XZ') =>
      guard({ t: 1 }, (p) => [
        op('draw', [0, 0]),
        op('pen.hLine', 10),
        op('pen.vLine', 3),
        op('pen.hLineTo', 0),
        op('pen.close'),
        op('sketch.onPlane', plane),
        op('solid.extrude', 8),
        op('solid.translate', at),
        op('solid.shell', p['t']!),
        how,
      ]).failed({ t: 1.6 });
    expect(plate([0, 0, 0], op('faces.inPlane', 'XY', 3))).toEqual([]);
    expect(plate([0, 0, 10], op('faces.inPlane', 'XY', 13))).toEqual([]);
    expect(plate([0, 0, 0], op('faces.parallelTo', 'XY'))).toEqual([]);
    expect(plate([0, 0, 0], op('faces.inPlane', 'XZ', 0))).toContain('profile: sides stay apart');
    // An end of the extrusion is opened, in the plane of the whole outline.
    expect(plate([0, 0, 0], op('faces.inPlane', 'XY', 0), 'XY')).toContain('profile: sides stay apart');
  });

  it('should keep the arc of a hollow within the tenth of its circle that the kernel adds up to the opened face', () => {
    // An arc of radius r = (b² + 64) / 16, whose centre is r above the floor: the hollow's has a radius of r - t.
    const added = (b: number, t: number): number => {
      const r = (b ** 2 + 64) / 16;
      const sweep = Math.acos((r - 8) / r);
      return (Math.acos((r - 8) / (r - t)) - sweep) / (2 * Math.PI - sweep);
    };
    const model = guard({ b: 5, t: 1 }, (p) => [
      op('draw', [0, 0]),
      op('pen.hLine', 20),
      op('pen.tangentArc', p['b']!, 8),
      op('pen.lineTo', [0, 8]),
      op('pen.close'),
      op('sketch.onPlane', 'XZ'),
      op('solid.extrude', 30),
      op('solid.shell', p['t']!),
      op('faces.inPlane', 'XY', 8),
    ]);
    expect(model.marks).toEqual([]);
    for (const [b, t] of [
      [5, 1.5],
      [4, 1],
      [3.3, 1],
      [3, 1],
      [5, 2.3],
      [5, 2.6],
      [8, 2],
    ] as const) {
      const isLost = model.failed({ b, t }).includes('shell: arc reaches the opened face');
      expect([b, t, isLost]).toEqual([b, t, added(b, t) > 0.1]);
    }
  });

  it('should have a wall meet the face that its arc touches once within the reach of the kernel', () => {
    // An arc of radius 5 that leaves the floor level and turns by `b`; the walls grow outwards and the floor is open.
    const cup = (b: number, t: number) =>
      guard({ t }, (p) => [
        op('draw', [0, 0]),
        op('pen.hLine', 20),
        op('pen.tangentArc', 5 * Math.sin(b), 5 * (1 - Math.cos(b))),
        op('pen.lineTo', [0, 30]),
        op('pen.close'),
        op('sketch.onPlane', 'XZ'),
        op('solid.revolve'),
        op('solid.shell', p['t']!),
        op('faces.parallelTo', 'XY'),
      ]);
    const name = 'shell: arc meets the opened face once';
    for (const [b, t] of [
      [Math.PI / 2, 0.02],
      [Math.PI / 2, 0.61],
      [Math.PI / 2, 0.613],
      [2.4, 0.4],
      [2.4, 0.42],
    ] as const) {
      const isTwice = Math.acos(5 / (5 + t)) < (2 * Math.PI - b) / 10;
      expect([b, t, cup(b, -1).failed({ t: -t }).includes(name)]).toEqual([b, t, isTwice]);
    }
    // With such a wall at the base, no number may move.
    expect(cup(Math.PI / 2, -1).lowered).not.toContain(name);
    expect(cup(Math.PI / 2, -0.3).lowered).toContain(name);
  });

  it('should move an arc into the wall that has both its ends on the opened face', () => {
    const model = guard({ t: 0.5 }, (p) => [
      op('draw', [0, 0]),
      op('pen.lineTo', [5, -8]),
      op('pen.hLine', 14),
      op('pen.line', 4, 8),
      op('pen.tangentArc', -10, 0),
      op('pen.hLineTo', 0),
      op('pen.close'),
      op('sketch.onPlane', 'XZ'),
      op('solid.extrude', 9),
      op('solid.shell', p['t']!),
      op('faces.inPlane', 'XY', 0),
    ]);
    const fails = (t: number) => model.failed({ t }).includes('shell: arc reaches the opened face');
    // The arc leaves 127 degrees of its circle, whose centre is 2.5 above the face, and the hollow's may take 12.7 more
    // at either end.
    expect([fails(1.62), fails(1.66)]).toEqual([false, true]);
  });

  it('should keep a corner beside an opened face square, or off square by more than the kernel joins', () => {
    const wedge = (x: number) =>
      guard({ x }, (p) => [
        op('draw', [0, 0]),
        op('pen.lineTo', [20, 0]),
        op('pen.lineTo', [p['x']!, 30]),
        op('pen.lineTo', [0, 30]),
        op('pen.close'),
        op('sketch.onPlane', 'XZ'),
        op('solid.extrude', 8),
        op('solid.shell', 1),
        op('faces.inPlane', 'XY', 30),
      ]);
    // The wall 1 thick is off square by 0.0011 at 20.033.
    expect(wedge(25).failed({ x: 20.034 })).toEqual([]);
    expect(wedge(25).failed({ x: 20.032 })).toEqual(['shell: a corner keeps its rim']);
    expect(wedge(20).failed({ x: 20 })).toEqual([]);
    expect(wedge(20).failed({ x: 20.01 })).toEqual(['shell: a corner keeps its rim']);
  });

  it('writes no guard beside an operation with no rule', () => {
    const model = guard({ w: 8 }, (p) => [
      ...solid(op('drawing.rectangle', 20, 20), 10),
      ...solid(op('drawing.rectangle', p['w'], 8), 5),
      fuse,
      { op: 'rotate', args: [] },
    ]);
    expect(model.guards).toEqual([]);
  });

  it('reads an identity through several pieces as one', () => {
    const model = guard({ w: 8 }, (p) => [
      ...solid(op('drawing.rectangle', 20, 20), most(p['w']!, 1)),
      ...solid(op('drawing.rectangle', 8, 8), 5, [0, 0, p['w']!]),
      fuse,
    ]);
    // The lift guards what `identities` holds where it was computed with `max`.
    expect(model.identities.length).toBeGreaterThan(0);
  });

  const from = (min: number, max: number) => fc.integer({ min, max });
  type Box = Readonly<Record<'x' | 'y' | 'z' | 'w' | 'd' | 'h', number> & { isCut: boolean }>;
  const anywhere: fc.Arbitrary<Box[]> = fc.array(
    fc.record({
      x: from(0, 6),
      y: from(0, 6),
      z: from(0, 6),
      w: from(1, 6),
      d: from(1, 6),
      h: from(1, 6),
      isCut: fc.boolean(),
    }),
    { minLength: 2, maxLength: 4 },
  );
  // Each smaller than a first one, with an end on an end of one before it.
  const onEnds: fc.Arbitrary<Box[]> = fc
    .array(
      fc.record({
        x: from(-1, 5),
        y: from(1, 3),
        w: from(2, 6),
        d: from(2, 6),
        h: from(1, 6),
        isCut: fc.boolean(),
        on: fc.nat(),
        ends: from(0, 3),
      }),
      { minLength: 1, maxLength: 3 },
    )
    .map((items) => {
      const boxes: Box[] = [{ x: 0, y: 0, z: 0, w: 10, d: 10, h: 8, isCut: false }];
      for (const { on, ends, ...item } of items) {
        const other = boxes[on % boxes.length]!;
        boxes.push({ ...item, z: other.z + (ends % 2) * other.h - (ends < 2 ? 0 : item.h) });
      }
      return boxes;
    });
  it.each([
    ['anywhere', anywhere, ['x', 'y', 'z', 'w', 'd', 'h'], 60],
    ["on each other's ends", onEnds, ['z', 'h'], 60],
  ] as const)(
    'never lets a boolean of boxes %s change its topology',
    (...[, some, moving, least]) => {
      let accepted = 0;
      fc.assert(
        fc.property(
          some,
          fc.array(fc.tuple(fc.nat(), fc.double({ min: -4, max: 4, noNaN: true })), { minLength: 1, maxLength: 3 }),
          (boxes, moves) => {
            const base = Object.fromEntries(
              boxes.flatMap((item, index) =>
                (['x', 'y', 'z', 'w', 'd', 'h'] as const).map((key) => [`${key}${String(index)}`, item[key]]),
              ),
            );
            const model = guard(base, (p) =>
              boxes.flatMap(({ isCut }, index) => {
                const of = (key: string): LiftNode => p[`${key}${String(index)}`]!;
                const at = [add(of('x'), mul(of('w'), 0.5)), add(of('y'), mul(of('d'), 0.5)), of('z')];
                const own = solid(op('drawing.rectangle', of('w'), of('d')), of('h'), at);
                return index === 0 ? own : [...own, isCut ? cut : fuse];
              }),
            );
            const names = boxes.flatMap((_, index) => moving.map((key) => `${key}${String(index)}`));
            const changed = Object.fromEntries(
              moves.map(([slot, by]) => [names[slot % names.length]!, base[names[slot % names.length]!]! + by]),
            );
            if (model.marks.length > 0 || !model.coincides(changed) || model.failed(changed).length > 0) {
              return;
            }
            accepted += 1;
            expect(facesOf(boxes, { ...base, ...changed })).toEqual(facesOf(boxes, base));
          },
        ),
        { numRuns: 600, seed: 20_261_223 },
      );
      expect(accepted).toBeGreaterThan(least);
    },
    60_000,
  );
});

describe('finders of edges on extrusions', () => {
  const [w, l, h, r] = [40, 30, 10, 1];
  const block = (p: Scalars): TracedOperation[] => solid(op('drawing.rectangle', p['w']!, p['l']!), p['h']!);
  const post = (p: Scalars): TracedOperation[] => [
    ...block(p),
    ...solid(op('drawing.rectangle', 6, 6), p['g']!, [p['x']!, p['y'] ?? 0, 0]),
    fuse,
  ];
  /** A fillet of the edges some clauses select. */
  const rounded = (more: Values, model: Model, clauses: Model): Guarded =>
    guard({ w, l, h, r, ...more }, (p) => [...model(p), op('solid.fillet', p['r']!), ...clauses(p)]);
  const box = (p: Scalars, low: LiftExpression, high: LiftExpression): TracedOperation =>
    op('edges.inBox', [-100, -100, low], [p['m'] ?? 100, 100, high]);

  it.each<[string, Values, Model, Model, Values, Values]>([
    ['the top', {}, block, (p) => [op('edges.inPlane', 'XY', p['h'])], { h: 1.01 }, { h: 0.99 }],
    ['the lower edge of a box', { q: 6 }, block, (p) => [box(p, p['q']!, 50)], { q: 9.99 }, { q: 10.01 }],
    ['the lower edge of a box, downwards', { q: 6 }, block, (p) => [box(p, p['q']!, 50)], { q: 0.01 }, { q: -0.01 }],
    ['a box that has an edge all inside', { q: 6 }, block, (p) => [box(p, p['q']!, 50)], { q: 9.998 }, { q: 9.9992 }],
    ['the upper edge of a box', { q: 16 }, block, (p) => [box(p, 5, p['q']!)], { q: 10.01 }, { q: 9.99 }],
    ['the side of a box', { m: 25 }, block, (p) => [box(p, 5, 50)], { m: 20.01 }, { m: 19.99 }],
    ['a box that has a wall all inside', { m: 25 }, block, (p) => [box(p, 5, 50)], { m: 20.002 }, { m: 20.0008 }],
    [
      'a box that has a wall all inside its other side',
      { m: -25 },
      block,
      (p) => [op('edges.inBox', [p['m'], -100, 5], [100, 100, 50])],
      { m: -20.002 },
      { m: -20.0008 },
    ],
    [
      'the side of a box that leaves a post out',
      { g: 18, x: 12, m: 7 },
      post,
      (p) => [op('edges.inPlane', 'XY', 18), op('edges.inBox', [p['m'], -50, 5], [50, 50, 50])],
      { m: 8.99 },
      { m: 9.01 },
    ],
    [
      'a plane beside a wall it does not hold',
      { g: 18, x: 12 },
      post,
      (p) => [op('edges.inPlane', 'YZ', mul(p['w']!, 0.5))],
      { x: 15.9 },
      { x: 17.01 },
    ],
    [
      'a plane beside a wall that is far from the edge in it',
      { g: 18, x: 12, y: 30 },
      post,
      (p) => [op('edges.inPlane', 'YZ', mul(p['w']!, 0.5))],
      { x: 16.99 },
      { x: 17.01 },
    ],
    [
      'the side of a box beside a post it leaves out',
      { g: 18, x: -40 },
      post,
      () => [op('edges.inBox', [-30, -50, 5], [50, 50, 50])],
      { x: -33.01 },
      { x: -32.99 },
    ],
    ['a direction', {}, block, () => [op('edges.inDirection', 'Z')], { w: 2.01 }, { w: 1.99 }],
    ['a plane alone', {}, block, () => [op('edges.parallelTo', 'XY')], { h: 2.01 }, { h: 1.99 }],
    ['every edge', {}, block, () => [], { l: 2.01 }, { l: 1.99 }],
  ])('should hold what %s selects up to its limit', (...[, more, model, clauses, within, beyond]) => {
    const found = rounded(more, model, clauses);
    expect(found.finders).toEqual([]);
    expect(found.failed()).toEqual([]);
    expect(found.failed(within)).toEqual([]);
    expect(found.failed(beyond)).toContainEqual(expect.stringMatching(/^finder:solid\.fillet: /u));
  });

  it('should tell a limit that an edge is on for good from one it is on at the base', () => {
    const follows = rounded({}, block, (p) => [op('edges.inPlane', 'XY', p['h'])]);
    expect(follows.coincides({ h: 12 })).toBe(true);
    const stays = rounded({}, block, () => [op('edges.inPlane', 'XY', h)]);
    expect(stays.coincides({ h: 12 })).toBe(false);
    const touches = rounded({}, block, (p) => [box(p, h, 50)]);
    expect(touches.coincides({ h: 12 })).toBe(false);
    const side = rounded({}, block, () => [op('edges.inPlane', 'YZ', w / 2)]);
    expect(side.coincides({ w: 41 })).toBe(false);
  });

  it.each<[string, Values, Model, Model, RegExp]>([
    [
      'a wall in the box in part',
      {},
      block,
      () => [op('edges.inBox', [0, -50, 5], [50, 50, 50])],
      /crosses the side of a box/u,
    ],
    ['a wall less inside the box than the kernel sees', { m: w / 2 + 5e-4 }, block, (p) => [box(p, 5, 50)], /nearly/u],
    ['a length', {}, block, (p) => [op('edges.ofLength', p['h'])], /edges\.ofLength has no rule/u],
    ['a plane that nearly touches', {}, block, () => [op('edges.inPlane', 'XY', h - 1e-5)], /nearly touches/u],
    ['a direction that is nearly one of an edge', {}, block, () => [op('edges.inDirection', [1e-5, 0, 1])], /nearly/u],
    ['a direction that turns', { x: 1 }, block, (p) => [op('edges.inDirection', [p['x'], 0, 1])], /that turns/u],
    [
      'a plane across a circle',
      {},
      (p) => solid(op('drawing.circle', p['w']), p['h']!),
      () => [op('edges.inDirection', 'Z'), op('edges.inPlane', 'YZ', 40)],
      /edges\.inPlane has no rule for a plane that cuts a whole circle/u,
    ],
    [
      'a direction across a circle',
      {},
      (p) => solid(op('drawing.circle', p['w']), p['h']!),
      () => [op('edges.parallelTo', 'YZ')],
      /no rule beside a circle/u,
    ],
    [
      'a direction across two arcs of one circle',
      {},
      (p) => solid(op('drawing.roundedRectangle', w, l, l / 2), p['h']!),
      () => [op('edges.parallelTo', 'YZ')],
      /no rule beside a circle/u,
    ],
    [
      'a wall at an angle to the plane, which another may cut short',
      { g: 18, x: 0 },
      (p) => [
        ...solid(
          [
            op('draw', [-20, -15]),
            op('pen.lineTo', [20, -15]),
            op('pen.lineTo', [30, 15]),
            op('pen.lineTo', [-20, 15]),
            op('pen.close'),
          ],
          p['h']!,
        ),
        ...post(p).slice(4),
      ],
      () => [op('edges.inPlane', 'YZ', 30)],
      /at an angle/u,
    ],
    [
      'extrusions along two axes',
      {},
      (p) => [
        ...block(p),
        op('drawing.rectangle', 6, 6),
        op('sketch.onPlane', 'YZ'),
        op('solid.extrude', 90),
        op('solid.translate', [-45, 0, 5]),
        fuse,
      ],
      () => [op('edges.parallelTo', 'XY')],
      /different axes/u,
    ],
    [
      'a sharp corner',
      {},
      (p) => solid([op('draw', [0, 0]), op('pen.lineTo', [w, 0]), op('pen.lineTo', [0, l]), op('pen.close')], p['h']!),
      (p) => [op('edges.inPlane', 'XY', p['h'])],
      /sharp corner/u,
    ],
    ['a radius with no room', { r: 6 }, block, () => [op('edges.parallelTo', 'XY')], /no room/u],
  ])('should leave %s to the kernel, and say why', (...[, more, model, clauses, why]) => {
    const { finders, guards } = rounded(more, model, clauses);
    expect(finders).toHaveLength(1);
    expect(guards.filter(({ detail }) => detail.startsWith('finder:'))).toEqual([]);
    expect(finders[0]!.refused).toMatch(why);
  });

  it('should lower the numbers of a fillet for which the kernel has no face', () => {
    expect(rounded({}, block, () => []).lowered).toContain('a fillet that made no face');
  });

  it('should write no guard beside an operation with no rule', () => {
    const { finders, guards } = rounded({}, block, (p) => [
      op('edges.inPlane', 'XY', p['h']),
      op('an operation with no rule' as LiftRuleName),
    ]);
    expect(finders[0]?.refused).toMatch(/no rule/u);
    expect(guards).toEqual([]);
  });

  it('should keep room for a fillet between a wall it rounds and one beside it', () => {
    const found = rounded({ g: 18, x: 12 }, post, (p) => [op('edges.inPlane', 'XY', p['h'])]);
    expect(found.finders).toEqual([]);
    // The post, 6 wide, has its foot in the plane: a radius for it, and one for the side of the block.
    expect(found.failed({ x: 14.9 })).toEqual([]);
    expect(found.failed({ x: 15.1 })).toContainEqual(expect.stringContaining('room for a fillet'));
  });

  const roof = [
    op('draw', [-5, -3]),
    op('pen.hLine', 10),
    op('pen.vLineTo', 6 - 5 / Math.sqrt(3)),
    op('pen.lineTo', [0, 6]),
    op('pen.lineTo', [-5, 6 - 5 / Math.sqrt(3)]),
    op('pen.close'),
  ];
  it.each<[string, (x: LiftExpression) => TracedOperation[], number]>([
    // The corner of the pocket is at `x` + 4: with `r` = 1 the edges of two blends cross at `x` + 5.
    ['a square corner', (x) => solid(op('drawing.rectangle', 8, 8), 30, [x, x, -5]), 19 / Math.SQRT2 - 5],
    // The ridge of a roof, 6 mm up, where the outline turns by 60 degrees: they cross 1 / cos 30 past it.
    ['an obtuse corner', (x) => solid(roof, 30, [0, x, -5]), 19 - 6 - 2 / Math.sqrt(3)],
  ])('should keep room for where the edges of two blends cross past %s', (_, tool, limit) => {
    const pocket = (p: Scalars): TracedOperation[] => [
      ...solid(op('drawing.circle', 20), p['h']!),
      ...tool(p['x']!),
      cut,
    ];
    const level = rounded({ x: 0 }, pocket, (p) => [op('edges.inPlane', 'XY', p['h'])]);
    expect(level.finders).toEqual([]);
    expect(level.failed({ x: limit - 0.01 })).toEqual([]);
    expect(level.failed({ x: limit + 0.01 })).toContainEqual(expect.stringContaining('room for a fillet'));
    // Where the upright edge has a blend too, the three meet in a round face, within the radius.
    const every = rounded({ x: 0 }, pocket, () => []);
    expect(every.finders).toEqual([]);
    expect(every.failed({ x: limit + 0.01 })).toEqual([]);
    // Chamfers stay flat there, so theirs is counted in both.
    for (const clauses of [(p: Scalars) => [op('edges.inPlane', 'XY', p['h'])], () => []]) {
      const flat = guard({ w, l, h, r, x: 0 }, (p) => [...pocket(p), op('solid.chamfer', p['r']!), ...clauses(p)]);
      expect(flat.finders[0]?.refused).toBeUndefined();
      expect(flat.failed({ x: limit - 0.01 })).toEqual([]);
      expect(flat.failed({ x: limit + 0.01 })).toContainEqual(expect.stringContaining('room for a fillet'));
    }
  });

  it.each(['solid.fillet', 'solid.chamfer'] as const)(
    'should keep a later cut off where the edges of two blends cross: %s',
    (blend) => {
      const beside = guard({ x: 0 }, (p) => [
        ...solid(op('drawing.rectangle', 60, 60), 10),
        ...solid(op('drawing.rectangle', 20, 20), 30, [0, 0, -5]),
        cut,
        op(blend, 3),
        op('edges.inPlane', 'XY', 10),
        ...solid(op('drawing.circle', 3), 30, [add(p['x']!, 18), add(p['x']!, 18), -5]),
        cut,
      ]);
      const nearest = 13 + 3 / Math.SQRT2 - 18;
      expect(beside.failed({ x: nearest + 0.9 })).toEqual([]);
      expect(beside.failed({ x: nearest - 0.01 })).toContainEqual(expect.stringContaining('stay apart'));
    },
  );

  it('should tell straight edges from arcs', () => {
    const plate: Model = (p) => solid(op('drawing.roundedRectangle', p['w'], p['l'], 4), p['h']!);
    const model: Model = (p) => [...plate(p), ...solid(op('drawing.circle', 5), 30, [0, 0, -5]), cut];
    const at = (type: string): Guarded =>
      rounded({}, model, (p) => [op('edges.ofCurveType', type), op('edges.inPlane', 'XY', p['h'])]);
    // The kernel carries a straight edge on along the corners, and leaves the hole out: one radius
    // between the two, and not two.
    expect(at('LINE').failed({ l: 12.1 })).toEqual([]);
    expect(at('LINE').failed({ l: 11.9 })).toContainEqual(expect.stringContaining('room for a fillet'));
    expect(at('CIRCLE').failed({ l: 14.1 })).toEqual([]);
    expect(at('CIRCLE').failed({ l: 13.9 })).toContainEqual(expect.stringContaining('room for a fillet'));
    expect(at('ELLIPSE').finders[0]!.refused).toMatch(/type ELLIPSE/u);
  });

  it('should keep the plane of a blend clear of a chamfer', () => {
    const cutTop: Model = (p) => [...block(p), op('solid.chamfer', p['r']!), op('edges.inPlane', 'XY', p['h'])];
    const next = (...clauses: readonly TracedOperation[]): Guarded =>
      guard({ w, l, h, r }, (p) => [...cutTop(p), op('solid.chamfer', 0.5), ...clauses]);
    const below = next(op('edges.inPlane', 'XY', 0));
    expect(below.finders).toEqual([]);
    expect(below.failed({ r: 3 })).toEqual([]);
    expect(below.failed({ r: 10.1 })).not.toEqual([]);
    expect(next(op('edges.inPlane', 'XY', 9)).finders[0]!.refused).toMatch(/nearly|chamfer made/u);
    expect(next(op('edges.inPlane', 'XY', 10)).finders[0]!.refused).toMatch(/an edge that a chamfer made/u);
    expect(next(op('edges.parallelTo', 'XY')).finders[0]!.refused).toMatch(/may take an edge of a chamfer/u);
  });

  it('should keep room for where a blend runs out on a wall at an angle', () => {
    // The chosen edge ends at `x` = 10, on a wall that goes on by 30 degrees: 3 mm from the edge that is 5.2 mm on.
    const plate = [
      op('draw', [-20, -20]),
      op('pen.hLine', 30),
      op('pen.line', 30, 30 / Math.sqrt(3)),
      op('pen.vLineTo', 50),
      op('pen.hLineTo', -20),
      op('pen.close'),
    ];
    const found = rounded(
      { x: 20, y: -12, r: 3 },
      (p) => [...solid(plate, p['h']!), ...solid(op('drawing.rectangle', 1, 1), 30, [p['x']!, p['y']!, -5]), cut],
      (p) => [op('edges.inPlane', 'XY', p['h']), op('edges.inPlane', 'XZ', 20)],
    );
    expect(found.finders).toEqual([]);
    expect(found.failed({ x: 15, y: -16 })).toEqual([]);
    expect(found.failed({ x: 14, y: -17 })).toContainEqual(expect.stringContaining('room for a fillet'));
    const flat = guard({ x: 20, y: -12 }, (p) => [
      ...solid(plate, 20),
      ...solid(op('drawing.rectangle', 1, 1), 30, [p['x']!, p['y']!, -5]),
      cut,
      op('solid.chamfer', 3),
      op('edges.inPlane', 'XY', 20),
      op('edges.inPlane', 'XZ', 20),
    ]);
    expect(flat.failed({ x: 15, y: -16 })).toEqual([]);
    expect(flat.failed({ x: 14, y: -17 })).toContainEqual(expect.stringContaining('room for a fillet'));
  });

  it('should keep that room round a corner the kernel carries the fillet over', () => {
    const plate: Model = (p) => [
      ...solid(op('drawing.roundedRectangle', p['w'], p['l'], 4), p['h']!),
      ...post(p).slice(4),
    ];
    const found = rounded({ g: 18, x: 0 }, plate, (p) => [
      op('edges.inPlane', 'XY', p['h']),
      op('edges.inPlane', 'YZ', mul(p['w']!, 0.5)),
    ]);
    expect(found.finders).toEqual([]);
    // The side that is chosen is the other one.
    expect(found.failed({ x: -11.9 })).toEqual([]);
    expect(found.failed({ x: -16.1 })).toContainEqual(expect.stringContaining('room for a fillet'));
  });

  it('should keep that room all along a face two extrusions share', () => {
    const tower: Model = (p) => [
      ...block(p),
      ...solid(op('drawing.rectangle', p['w'], p['l']), 8, [0, 0, p['h']!]),
      fuse,
      ...solid(op('drawing.rectangle', 6, 6), 1, [p['x']!, 0, 0]),
      fuse,
    ];
    // The upright edges run from top to bottom, though the box holds the upper extrusion alone.
    const found = rounded({ x: 25 }, tower, () => [op('edges.inBox', [-90, -90, 12], [90, 90, 50])]);
    expect(found.finders).toEqual([]);
    expect(found.failed({ x: 24.1 })).toEqual([]);
    expect(found.failed({ x: 23.9 })).toContainEqual(expect.stringContaining('room for a fillet'));
  });

  it('should not look at an end that is buried', () => {
    const sunk: Model = (p) => [...block(p), ...solid(op('drawing.rectangle', 6, 6), 20, [0, 0, p['s']!]), fuse];
    const found = rounded({ s: h }, sunk, (p) => [op('edges.inPlane', 'XY', p['h'])]);
    expect(found.finders).toEqual([]);
    expect(found.coincides({ s: 8 })).toBe(true);
    expect(found.failed({ s: 8 })).toEqual([]);
  });

  describe('a callback', () => {
    const cup: Model = (p) => [
      ...solid(op('drawing.circle', p['w']), p['h']!),
      ...solid(op('drawing.circle', p['q']), 50, [0, 0, p['g']!]),
      cut,
    ];
    const at = (value: number): LiftNode => ({ ...node('read', value, []), label: 'middle.z' });
    /** The answers of `z > m`, at the middles of the edges of a cup. */
    const above = (p: Scalars, points: ReadonlyArray<readonly [number, number, number]>): TracedOperation =>
      op(
        'edges.when',
        ...points.map((point) => {
          const kept = point[2] > valueOf(p['m']!);
          return { point, kept, tests: [kept ? sub(at(point[2]), p['m']!) : sub(p['m']!, at(point[2]))] };
        }),
      );
    const middles = [
      [w, 0, 0],
      [w, 0, h],
      [30, 0, 4],
      [30, 0, h],
    ] as const;
    const more = { q: 30, g: 4, m: 7 };

    it('should hold a test of each middle on its side', () => {
      const found = rounded(more, cup, (p) => [above(p, middles)]);
      expect(found.finders).toEqual([]);
      expect(found.failed({ m: 9.99 })).toEqual([]);
      expect(found.failed({ m: 10.01 })).toContainEqual(expect.stringContaining('a test of the script'));
      expect(found.failed({ m: 4.01 })).toEqual([]);
      expect(found.failed({ m: 3.99 })).toContainEqual(expect.stringContaining('a test of the script'));
      expect(found.failed({ g: 6.99 })).toEqual([]);
      expect(found.failed({ g: 7.01 })).toContainEqual(expect.stringContaining('a test of the script'));
    });

    it('should know the middle of an upright edge of a cylinder', () => {
      const found = rounded(more, cup, (p) => [above(p, [...middles, [w, 0, h / 2]])]);
      expect(found.finders).toEqual([]);
      expect(found.failed({ h: 13.9 })).toEqual([]);
      expect(found.failed({ h: 14.1 })).toContainEqual(expect.stringContaining('a test of the script'));
    });

    it('should not take the middle of a straight edge for that of a circle', () => {
      const boss: Model = (p) => [...block(p), ...solid(op('drawing.circle', p['q']), 5, [0, 0, p['h']!]), fuse];
      // The side of the block touches the circle of the boss at (20, 0, 10).
      const { finders } = rounded({ q: w / 2, m: 7 }, boss, (p) => [above(p, [[w / 2, 0, h]])]);
      expect(finders[0]?.refused).toMatch(/more than whole circles/u);
    });

    it.each<[string, Values, readonly [number, number, number], RegExp]>([
      ['is on no circle', {}, [20, 0, h], /has no rule/u],
      ['may be of two edges', { g: 5 }, [w, 0, 5], /may be one of two/u],
      ['is nearly on the limit of a test', { m: h - 1e-4 }, [w, 0, h], /nearly changes/u],
    ])('should leave a middle that %s to the kernel', (...[, changed, point, why]) => {
      const { finders } = rounded({ ...more, ...changed }, cup, (p) => [above(p, [point])]);
      expect(finders[0]?.refused).toMatch(why);
    });
  });
});

/**
 * The faces of a boolean of boxes, each by its side, its corners and its holes: the cells between the planes of the
 * boxes are full or empty, and a face is a patch of one plane with a full cell on one side and an empty one on the other.
 */
function facesOf(boxes: ReadonlyArray<Readonly<{ isCut: boolean }>>, values: Values): string[] {
  const spans = boxes.map(({ isCut }, index) => ({
    isCut,
    axes: (['x', 'y', 'z'] as const).map((axis, i) => {
      const low = values[`${axis}${String(index)}`]!;
      return [low, low + values[`${['w', 'd', 'h'][i]!}${String(index)}`]!] as const;
    }),
  }));
  const isFull = (q: readonly number[]): boolean => {
    let full = false;
    for (const [index, { isCut, axes }] of spans.entries()) {
      const isIn = axes.every(([low, high], axis) => q[axis]! > low && q[axis]! < high);
      full = index > 0 && isCut ? full && !isIn : full || isIn;
    }
    return full;
  };
  const middles = [0, 1, 2].map((axis) => {
    const planes = spans.flatMap(({ axes }) => axes[axis]!).toSorted((a, b) => a - b);
    const cells = planes.filter((plane, index) => index === 0 || plane - planes[index - 1]! > 1.5e-7);
    return [cells[0]! - 1, ...cells.slice(1).map((plane, index) => (plane + cells[index]!) / 2), cells.at(-1)! + 1];
  });
  const faces: string[] = [];
  for (const axis of [0, 1, 2]) {
    const [u, v] = [0, 1, 2].filter((other) => other !== axis) as [number, number];
    const at = (w: number, a: number, b: number): boolean => {
      const q = [0, 0, 0];
      [q[axis], q[u], q[v]] = [middles[axis]![w]!, middles[u]![a]!, middles[v]![b]!];
      return isFull(q);
    };
    for (let w = 1; w < middles[axis]!.length; w += 1) {
      for (const side of [0, 1]) {
        const open = new Set(
          middles[u]!.flatMap((_, a) =>
            middles[v]!.flatMap((__, b) =>
              at(w - side, a, b) && !at(w - 1 + side, a, b) ? [`${String(a)},${String(b)}`] : [],
            ),
          ),
        );
        while (open.size > 0) {
          const patch = new Set<string>();
          const queue = [[...open][0]!];
          for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
            if (open.delete(next)) {
              patch.add(next);
              const [a, b] = next.split(',').map(Number) as [number, number];
              queue.push(`${a + 1},${b}`, `${a - 1},${b}`, `${a},${b + 1}`, `${a},${b - 1}`);
            }
          }
          const has = (a: number, b: number): number => (patch.has(`${a},${b}`) ? 1 : 0);
          let [corners, euler] = [0, 0];
          for (let a = 0; a <= middles[u]!.length; a += 1) {
            for (let b = 0; b <= middles[v]!.length; b += 1) {
              const [here, left, below, across] = [has(a, b), has(a - 1, b), has(a, b - 1), has(a - 1, b - 1)];
              const count = here + left + below + across;
              corners += count % 2 === 1 ? 1 : count === 2 && here === across ? 2 : 0;
              euler += here - Math.max(here, left) - Math.max(here, below) + Math.max(here, left, below, across);
            }
          }
          faces.push(`${axis}${side} corners ${corners} holes ${1 - euler}`);
        }
      }
    }
  }
  return faces.toSorted();
}
