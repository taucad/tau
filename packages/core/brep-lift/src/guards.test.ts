/**
 * Every guard kind fails just past its own break. Each case builds a slot point past the break the guard holds (from
 * the geometry, not from the guard), on a stored model or a synthetic construction, and asserts that the named guard
 * is among those that fail there, so a guard that goes missing fails a test.
 */
import { evaluateScalarProgram, failedScalarGuards, scalarGuardMargins } from '@taucad/scalar-core';
import type { ScalarGuard } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { compareLiftedWords, liftAngleTolerance, liftWordTolerance } from '#check.js';
import { liftInputOf, loadModel, loadTrace, slotValuesOf } from '#fixtures.test-support.js';
import { lift } from '#lift.js';
import { equations } from '#solve.js';
import type { ScalarRecord } from '#surfaces.js';
import { arithmetic, createTape } from '#tape.js';
import type { Term, Vec, Vec3 } from '#tape.js';

const models = ['hollow-box', 'ibeam', 'drinking-glass'] as const;
const lifted = new Map(
  models.map((model) => {
    const fixture = loadModel(model);
    return [
      model,
      {
        fixture,
        artifact: lift(liftInputOf(fixture, loadTrace(model))).artifact,
      },
    ] as const;
  }),
);

/** The names of the guards that fail with `values` moved from the base. */
function failing(model: (typeof models)[number], values: Readonly<Record<string, number>>): string[] {
  const { artifact } = lifted.get(model)!;
  const registers = evaluateScalarProgram(artifact.program, slotValuesOf(artifact.slots, values));
  return failedScalarGuards(artifact.guards, registers).map((index) => artifact.guards[index]!.name ?? '');
}

const has = (names: readonly string[], kind: string): boolean => names.some((name) => name.includes(kind));

describe('rule-family guards fail past their break', () => {
  it.each([
    // A rounded rectangle whose width is its two corner radii: the straight edge is gone.
    ['hollow-box', { width: 10 + 5e-5 }, 'rectangle: width > 0'],
    ['hollow-box', { height: 5e-5 }, 'extrude: depth keeps its sign'],
    ['hollow-box', { thickness: 5e-5 }, 'shell: thickness keeps its sign'],
    ['ibeam', { rootFilletRadius: 5e-5 }, 'profile arc 3: radius > 0'],
    ['ibeam', { webThickness: 5e-5 }, ': keeps its direction'],
    ['drinking-glass', { baseFilletRadius: 5e-5 }, 'fillet: radius > 0'],
    ['drinking-glass', { topRadius: 5e-5 }, 'profile point keeps its side of the axis'],
  ] as const)('%s at %j: %s', (model, values, kind) => {
    expect(has(failing(model, values), kind)).toBe(true);
    expect(failing(model, {})).toEqual([]);
  });
});

describe('the compiler guards on trims and records fail past their break', () => {
  it('a line trim of zero length: edge keeps its direction', () => {
    expect(has(failing('hollow-box', { width: 10 + 5e-5 }), 'edge keeps its direction')).toBe(true);
  });

  it('the inner corner cylinder of radius cornerRadius − thickness reaching zero: cylinder radius keeps its sign', () => {
    expect(has(failing('hollow-box', { cornerRadius: 2 + 5e-5 }), 'cylinder radius keeps its sign')).toBe(true);
  });

  it('an inner corner turned inside out (thickness past the corner radius): branch held', () => {
    expect(has(failing('hollow-box', { thickness: 6 }), 'branch held')).toBe(true);
  });

  it('every partial arc holds its sign and stays within one turn (PA-2 § 6)', () => {
    for (const model of models) {
      const names = lifted.get(model)!.artifact.guards.map((guard) => guard.name ?? '');
      const sign = names.filter((name) => name.endsWith('arc sweep keeps its sign')).length;
      const turn = names.filter((name) => name.endsWith('arc sweep stays within a turn')).length;
      expect(turn).toBe(sign);
    }
    expect(
      lifted.get('hollow-box')!.artifact.guards.some((guard) => guard.name?.endsWith('arc sweep stays within a turn')),
    ).toBe(true);
  });

  it('a circle that no longer touches the box it was selected by: keeps edges.inBox', () => {
    const glass = lifted.get('drinking-glass')!.fixture;
    const trace = loadTrace('drinking-glass');
    const last = trace.operations.findLastIndex((operation) => operation.op === 'EdgeFinder.inPlane');
    const operations = [...trace.operations];
    operations[last] = {
      op: 'EdgeFinder.inBox',
      args: [
        [-200, -200, -1],
        [200, 200, 0.5],
      ],
    };
    const { artifact } = lift(liftInputOf(glass, { ...trace, operations }));
    const names = (baseRadius: number): string[] =>
      failedScalarGuards(
        artifact.guards,
        evaluateScalarProgram(artifact.program, slotValuesOf(artifact.slots, { baseRadius })),
      ).map((index) => artifact.guards[index]!.name ?? '');
    expect(has(names(80), 'edges.inBox')).toBe(false);
    // The bottom circle encloses the box's cross-section (farthest corner 200√2 mm) and no longer touches it.
    expect(has(names(290), 'keeps edges.inBox')).toBe(true);
  });
});

/** A synthetic vertex solve over slots, with its guards at the frozen margins. */
type Sink = (name: string, value: Term, source: 'rule' | 'topology' | 'solve') => void;
function synthetic(
  build: (
    slot: (index: number, value: number) => Term,
    math: ReturnType<typeof arithmetic>,
    sink: Sink,
  ) => Vec | undefined,
) {
  const tape = createTape();
  const math = arithmetic(tape);
  const pending: Array<{
    name: string;
    value: Term;
    source: ScalarGuard['source'];
  }> = [];
  const sink: Sink = (name, value, source) => {
    pending.push({ name, value, source });
  };
  const slots: number[] = [];
  const point = build(
    (index, value) => {
      slots[index] = value;
      return tape.slot(index, value);
    },
    math,
    sink,
  );
  const program = tape.builder.build();
  const guards: ScalarGuard[] = pending.map((item) => ({
    reg: item.value.r,
    margin: scalarGuardMargins[item.source],
    source: item.source,
    slots: [],
    name: item.name,
  }));
  const at = (values: readonly number[]) => {
    const registers = evaluateScalarProgram(program, values);
    return {
      point: point ? ([registers[point[0].r]!, registers[point[1].r]!, registers[point[2].r]!] as Vec3) : undefined,
      failing: failedScalarGuards(guards, registers).map((index) => guards[index]!.name ?? ''),
    };
  };
  return { at, guards };
}

const frame = (math: ReturnType<typeof arithmetic>) => ({
  origin: math.kv([0, 0, 0]),
  x: math.kv([1, 0, 0]),
  y: math.kv([0, 1, 0]),
  z: math.kv([0, 0, 1]),
});

describe('vertex solves: synthetic constructions past their break', () => {
  // A cylinder of radius R about Z, cut by the line x = a, z = 0: vertices (a, ±√(R² − a²), 0).
  const cylinder = () =>
    synthetic((slot, math, sink) => {
      const eqs = equations(math);
      const record: ScalarRecord = {
        kind: 'cylinder',
        ...frame(math),
        radius: slot(0, 5),
      };
      const p = eqs.plane(math.kv([1, 0, 0]), [slot(1, 3), math.term(0), math.term(0)]);
      const q = eqs.plane(math.kv([0, 0, 1]), math.kv([0, 0, 0]));
      return eqs.lineQuadric(p, q, record, [3, 4, 0], sink, 'cylinder');
    });

  it('line against a cylinder: roots stay apart', () => {
    const run = cylinder();
    expect(run.at([5, 3]).failing).toEqual([]);
    expect(run.at([5, 3]).point![1]).toBeCloseTo(4, 12);
    // Half the distance between the roots is 5e-5 mm: they are about to merge at a tangency.
    const a = Math.sqrt(25 - 5e-5 ** 2);
    expect(has(run.at([5, a]).failing, 'roots stay apart')).toBe(true);
  });

  it('line against a cylinder: the seam is right where the circle has moved by its radius', () => {
    // A circle of 0.3 mm about (x, 0), and the corner on its far side from the origin, moved there from (-0.3, 0).
    const run = synthetic((slot, math, sink) => {
      const eqs = equations(math);
      const origin: Vec = [slot(0, 0), math.term(0), math.term(0)];
      const record: ScalarRecord = { kind: 'cylinder', ...frame(math), origin, radius: math.term(0.3) };
      const p = eqs.plane(math.kv([0, 0, 1]), math.kv([0, 0, 0]));
      const q = eqs.plane(math.kv([0, 1, 0]), math.kv([0, 0, 0]));
      return eqs.lineQuadric(p, q, record, [-0.3, 0, 0], sink, 'seam');
    });
    for (const x of [-0.3, -3 * 0.1, -0.3 - 1e-12, -0.3 + 1e-12, 0.3, 3 * 0.1, 0.3 - 1e-12, 0, 5, -5]) {
      const { point, failing } = run.at([x]);
      expect(Math.abs(point![0] - (x - 0.3)), String(x)).toBeLessThan(2e-15);
      expect(failing, String(x)).toEqual([]);
    }
  });

  it('line against a cone: the root stays on its nappe when it reaches the apex first', () => {
    // A 45° cone about Z with radius R0 at z = 0 (apex at z = −R0), cut by the line y = 0, x = s (z + c) with s = 1.01:
    // the root near the apex has radius s (R0 − c) / (s + 1) and the other root is far, so the roots stay apart while
    // the near root reaches the apex at c = R0.
    const s = 1.01;
    const run = synthetic((slot, math, sink) => {
      const eqs = equations(math);
      const record: ScalarRecord = {
        kind: 'cone',
        ...frame(math),
        radius: slot(0, 1),
        semiAngle: math.term(Math.PI / 4),
      };
      const c = slot(1, 0);
      // The plane x − s z = s c, with normal (1, 0, −s).
      const p = eqs.plane(math.kv([1, 0, -s]), [math.mul(c, s), math.term(0), math.term(0)]);
      const q = eqs.plane(math.kv([0, 1, 0]), math.kv([0, 0, 0]));
      const rho = s / (s + 1);
      return eqs.lineQuadric(p, q, record, [-rho, 0, rho - 1], sink, 'cone');
    });
    expect(run.at([1, 0]).failing).toEqual([]);
    // At c = R0 − 1e-4 the near root's radius is about 5e-5 mm.
    const past = run.at([1, 1 - 1e-4]).failing;
    expect(has(past, 'the root stays on its nappe')).toBe(true);
    expect(has(past, 'roots stay apart')).toBe(false);
  });

  it('line against a cone: the root near the apex is exact when the line is nearly parallel to a generator', () => {
    // The 45° cone above, cut by y = 0, x = s (z + c) with s = 1 + 1e-9: the quadratic's leading coefficient is about
    // 1e-9 and its far root about 1e9 mm away. The textbook formula loses the near root to cancellation (about 1e-7
    // mm); the stable form keeps it to rounding.
    const s = 1 + 1e-9;
    const run = synthetic((slot, math, sink) => {
      const eqs = equations(math);
      const record: ScalarRecord = {
        kind: 'cone',
        ...frame(math),
        radius: math.term(1),
        semiAngle: math.term(Math.PI / 4),
      };
      const p = eqs.plane(math.kv([1, 0, -s]), [math.mul(slot(0, 0), s), math.term(0), math.term(0)]);
      const q = eqs.plane(math.kv([0, 1, 0]), math.kv([0, 0, 0]));
      const z = -1 / (s + 1);
      return eqs.lineQuadric(p, q, record, [s * z, 0, z], sink, 'nearly a generator');
    });
    const c = 0.01;
    const z = -(1 + s * c) / (s + 1);
    const { point } = run.at([c]);
    expect(point).toBeDefined();
    expect(Math.hypot(point![0] - s * (z + c), point![1], point![2] - z)).toBeLessThan(1e-12);
  });

  // A sphere of radius 5 cut by the planes z = h and y = 0: the vertex (√(25 − h²), 0, h), by Gauss-Newton seeded at
  // the base vertex for `x0`.
  const sphere = (x0: number) =>
    synthetic((slot, math, sink) => {
      const eqs = equations(math);
      const record: ScalarRecord = {
        kind: 'sphere',
        ...frame(math),
        radius: math.term(5),
      };
      const h0 = Math.sqrt(25 - x0 * x0);
      const h = slot(0, h0);
      const list = [
        eqs.surface(record),
        eqs.plane(math.kv([0, 0, 1]), [math.term(0), math.term(0), h]),
        eqs.plane(math.kv([0, 1, 0]), math.kv([0, 0, 0])),
      ];
      return eqs.newton(list, [x0, 0, h0], sink, 'sphere', 5);
    });

  it('Gauss-Newton: the residual guard fails where no root exists', () => {
    const run = sphere(4);
    expect(run.at([3]).failing).toEqual([]);
    expect(run.at([3.5]).failing).toEqual([]);
    expect(has(run.at([6]).failing, 'residual')).toBe(true);
  });

  it('Gauss-Newton: a residual over 4e-11 mm fails, though the contract would allow 1e-6', () => {
    // Two planes `gap` apart: the solve ends halfway between them.
    const run = synthetic((slot, math, sink) => {
      const eqs = equations(math);
      const at = (n: Vec3, z: Term) => eqs.plane(math.kv(n), [math.term(0), math.term(0), z]);
      const list = [
        at([1, 0, 0], math.term(0)),
        at([0, 1, 0], math.term(0)),
        at([0, 0, 1], math.term(0)),
        at([0, 0, 1], slot(0, 0)),
      ];
      return eqs.newton(list, [0, 0, 0], sink, 'planes', 1);
    });
    expect(run.at([2 * 3.9e-11]).failing).toEqual([]);
    for (const residual of [4.1e-11, 1e-10, 1e-8, 9e-7]) {
      expect(run.at([2 * residual]).failing).toEqual(['planes: Gauss-Newton residual < 4e-11 mm']);
    }
  });

  it('Gauss-Newton: the root stays isolated, failing before the two roots merge at the tangency', () => {
    const run = sphere(0.01);
    expect(run.at([Math.sqrt(25 - 1e-4)]).failing).toEqual([]);
    // At x = ±1e-4 mm the roots are about to merge, and the solve still converges (its residual passes).
    const { failing: past, point } = run.at([Math.sqrt(25 - 1e-8)]);
    expect(point![0]).toBeCloseTo(1e-4, 5);
    expect(has(past, 'residual')).toBe(false);
    expect(has(past, 'Gauss-Newton root stays isolated')).toBe(true);
  });

  it('Gauss-Newton: the root stays isolated, failing when the solve lands on the other crossing of two circles', () => {
    // Two circles of radius 5 about (0, 0) and (6, 0), both moved by `y`: they cross at (3, y + 4) and (3, y - 4).
    const run = synthetic((slot, math, sink) => {
      const eqs = equations(math);
      const y = slot(0, 0);
      const circle = (x: number): ScalarRecord => ({
        kind: 'cylinder',
        ...frame(math),
        origin: [math.term(x), y, math.term(0)],
        radius: math.term(5),
      });
      const list = [eqs.surface(circle(0)), eqs.surface(circle(6)), eqs.plane(math.kv([0, 0, 1]), math.kv([0, 0, 0]))];
      return eqs.newton(list, [3, 4, 0], sink, 'circles', 5);
    });
    expect(run.at([3]).point![1]).toBeCloseTo(7, 9);
    expect(run.at([3]).failing).toEqual([]);
    // The base vertex is then nearer to the lower crossing of the moved circles.
    const { point, failing } = run.at([9]);
    expect(point![1]).toBeCloseTo(5, 9);
    expect(failing).toEqual(['circles: Gauss-Newton root stays isolated']);
  });

  it('line against a cylinder: line keeps its direction, which tells its two roots apart', () => {
    // The plane through (0, 3, 0) turned by `a` from y = 3: the line z = 0 in it runs the other way past a half turn.
    const run = synthetic((slot, math, sink) => {
      const eqs = equations(math);
      const a = slot(0, 0);
      const p = eqs.plane([math.neg(math.sin(a)), math.cos(a), math.term(0)], math.kv([0, 3, 0]));
      const q = eqs.plane(math.kv([0, 0, 1]), math.kv([0, 0, 0]));
      const record: ScalarRecord = { kind: 'cylinder', ...frame(math), radius: math.term(5) };
      return eqs.lineQuadric(p, q, record, [4, 3, 0], sink, 'turning');
    });
    expect(run.at([1]).failing).toEqual([]);
    expect(run.at([3]).failing).toEqual(['turning: the line keeps its direction']);
  });
});

describe('the word comparison', () => {
  const { artifact, fixture } = lifted.get('drinking-glass')!;

  /** The base shadows with one output's word moved by `by`. */
  const moved = (output: number, by: number) => {
    const shadows = fixture.shadows.map((part) => ({
      faces: Float64Array.from(part.faces),
      surfaces: Float64Array.from(part.surfaces),
      curves: Float64Array.from(part.curves),
      trimPoles: Float64Array.from(part.trimPoles),
    }));
    const { part, section, word } = artifact.outputs[output]!;
    shadows[part]![section][word]! += by;
    return shadows;
  };

  it('fails a length word off by twice its tolerance and passes one within it', () => {
    const index = artifact.outputs.findIndex((output) => !output.angle);
    const slots = slotValuesOf(artifact.slots, {});
    expect(compareLiftedWords(artifact, slots, moved(index, 0.5 * liftWordTolerance)).failures).toEqual([]);
    expect(compareLiftedWords(artifact, slots, moved(index, 2 * liftWordTolerance)).failures).toEqual([
      {
        output: index,
        error: expect.closeTo(2 * liftWordTolerance, 12) as number,
      },
    ]);
    expect(liftWordTolerance).toBe(1e-4);
  });

  it('fails an angle word off by twice the angle tolerance (1e-6 rad), far below the length line', () => {
    const index = artifact.outputs.findIndex((output) => output.angle);
    const slots = slotValuesOf(artifact.slots, {});
    expect(compareLiftedWords(artifact, slots, moved(index, 2 * liftAngleTolerance)).failures).toHaveLength(1);
    expect(liftAngleTolerance).toBe(1e-6);
  });
});
