// @vitest-environment node
/**
 * What the base decides of a corner that is carried along a line, of the frame of a cone, of its apex and of a seam, each
 * past the place where that no longer holds. The divisors and the area of an outline are in `held.differential.test.ts`.
 */
import { failedScalarGuards, scalarGuardMargins } from '@taucad/scalar-core';
import type { ScalarGuard } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import type { BaseRecord } from '#base.js';
import { liftInputOf, loadModel, loadTrace, replicadRules } from '#fixtures.test-support.js';
import { lift } from '#lift.js';
import { equations } from '#solve.js';
import { apexAngle, createRecorder, plainRecord } from '#surfaces.js';
import type { ScalarRecord } from '#surfaces.js';
import { arithmetic, createTape, isAlong } from '#tape.js';
import type { Term, Vec } from '#tape.js';
import { solveVertices } from '#vertices.js';

/** A tape with one slot, and the guards written over it. */
const taped = (base: number) => {
  const tape = createTape();
  const math = arithmetic(tape);
  const guards: ScalarGuard[] = [];
  return {
    math,
    slot: tape.slot(0, base),
    guard: (name: string, { r }: Term, source: ScalarGuard['source']) => {
      guards.push({ reg: r, margin: scalarGuardMargins[source], source, slots: [], name });
    },
    at: (value: number) => {
      const registers = Float64Array.from(tape.builder.follow([value])());
      return {
        registers,
        failing: failedScalarGuards(guards, registers).map((index) => guards[index]!.name),
      };
    },
  };
};

describe('a corner that is carried along a line to a plane', () => {
  /** The corner (5, 0) of an outline on a cylinder about Z, whose end is a plane that leans by the slot. */
  const corner = () => {
    const tape = taped(0);
    const { math, slot, guard } = tape;
    const maker = Symbol('extrusion');
    const upright = { origin: math.kv([0, 0, 0]), x: math.kv([1, 0, 0]), y: math.kv([0, 1, 0]), z: math.kv([0, 0, 1]) };
    const [sine, cosine] = [math.sin(slot), math.cos(slot)];
    const records: ScalarRecord[] = [
      { kind: 'cylinder', ...upright, radius: math.term(5) },
      {
        kind: 'plane',
        ...upright,
        x: [cosine, math.term(0), math.neg(sine)],
        z: [sine, math.term(0), cosine],
      },
    ];
    const steps = solveVertices({
      eq: equations(math),
      part: 0,
      topology: {
        curves: [],
        vertices: [
          { id: 0, point: [5, 0, 0], faces: [0, 1], tangentPairs: [], seamFaces: [], aux: [], method: 'newton' },
        ],
      } as unknown as Parameters<typeof solveVertices>[0]['topology'],
      records,
      plain: records.map((record) => plainRecord(record)),
      auxPlanes: [],
      auxScalar: [],
      corners: [{ p: math.kv([5, 0, 0]), d: math.kv([0, 0, 1]), maker }],
      makers: [new Set([maker]), new Set([maker])],
      identical: () => true,
      guard,
    });
    let step = steps.next();
    while (!step.done) {
      step = steps.next();
    }
    const [x] = step.value.solved as [Vec];
    return (angle: number) => {
      const { registers, failing } = tape.at(angle);
      return { failing, height: registers[x[2].r]! };
    };
  };

  it('should be refused only where the plane is along the line', () => {
    const at = corner();
    const upright = Math.PI / 2;
    for (const angle of [0, 1, upright - 1.1e-6, upright + 1.1e-6, 2]) {
      const { failing, height } = at(angle);
      expect(failing, String(angle)).toEqual([]);
      expect(Math.abs(height * Math.cos(angle) + 5 * Math.sin(angle)), String(angle)).toBeLessThan(1e-9);
    }
    for (const angle of [upright - 9e-7, upright, upright + 9e-7]) {
      expect(at(angle).failing, String(angle)).toEqual(['part 0 vertex 0: its planes keep apart']);
    }
  });
});

describe('the plane where two round walls touch', () => {
  it('should be refused only where their axes meet, whichever way the corner is solved', () => {
    // Walls of 5 and 5 + s mm that touch at (5, 0): the axis of the second is s to the left.
    const at = (['a line and a wall', 'three planes', 'several walls'] as const).map((how) => {
      const tape = taped(-2);
      const { math, slot, guard } = tape;
      const eq = equations(math);
      const upright = { x: math.kv([1, 0, 0]), y: math.kv([0, 1, 0]), z: math.kv([0, 0, 1]) };
      const walls = [
        { kind: 'cylinder', ...upright, origin: math.kv([0, 0, 0]), radius: math.term(5) },
        {
          kind: 'cylinder',
          ...upright,
          origin: [math.neg(slot), math.term(0), math.term(0)],
          radius: math.add(slot, 5),
        },
      ] as const satisfies readonly ScalarRecord[];
      const contact = eq.tangent(...walls)!;
      const end = eq.plane(upright.z, math.kv([0, 0, 0]));
      if (how === 'a line and a wall') {
        eq.lineQuadric(contact, end, walls[0], [5, 0, 0], guard, 'vertex');
      } else if (how === 'three planes') {
        eq.linear(contact, end, eq.plane(upright.x, math.kv([5, 0, 0])), guard, 'vertex');
      } else {
        eq.newton([...walls.map((wall) => eq.surface(wall)), contact, end], [5, 0, 0], guard, 'vertex');
      }
      return { how, failing: (value: number) => tape.at(value).failing };
    });
    for (const { how, failing } of at) {
      expect(failing(-2), how).toEqual([]);
      expect(failing(-2e-4), how).toEqual([]);
      for (const value of [-9e-5, -1e-12, 0, 1e-12]) {
        expect(failing(value), `${how} at ${String(value)}`).toContain(
          'vertex: the axes of its round faces keep apart',
        );
      }
    }
  });
});

describe('the frame of a cone', () => {
  const base: BaseRecord = {
    kind: 'cone',
    origin: [0, 0, 0],
    x: [1, 0, 0],
    y: [0, 1, 0],
    z: [0, 0, 1],
    radius: 5,
    semiAngle: Math.PI / 4,
  } as unknown as BaseRecord;
  /** A cone that turns from Z to X by the slot, with its own x across its axis or with none. */
  const cone = (hasOwn: boolean) => {
    const { math, slot, guard, at } = taped(0);
    const [sine, cosine, none] = [math.sin(slot), math.cos(slot), math.term(0)];
    createRecorder(math)(base)(
      {
        shape: {
          kind: 'cone',
          p: math.kv([0, 0, 0]),
          a: [sine, none, cosine],
          r: math.term(5),
          slope: math.term(1),
        },
        anchors: [],
        xdirs: hasOwn ? [[cosine, none, math.neg(sine)]] : [],
      } as unknown as Parameters<ReturnType<ReturnType<typeof createRecorder>>>[0],
      { guard, label: 'face' },
    );
    return (angle: number) => at(angle).failing;
  };

  it('should keep the axis off the x that the kernel chose, and need not where the cone has its own', () => {
    expect(cone(false)(1)).toEqual([]);
    expect(cone(false)(Math.PI / 2)).toEqual(['face: axis keeps its side of the base frame']);
    expect(cone(true)(Math.PI / 2)).toEqual([]);
  });
});

describe('the angle of a point of a cone', () => {
  it('should stay at the apex, where it is what rounding leaves', () => {
    const { math, slot, at } = taped(0);
    // The apex as a turn leaves it: two numbers that are zero but for a last digit.
    const local: Vec = [math.mul(slot, 2 ** -52), math.mul(slot, -(2 ** -53)), math.term(3)];
    const moved = apexAngle(math, local, math.atan2(local[1], local[0]))!;
    expect(at(0).registers[moved.r]).toBe(0);
    expect(Math.abs(at(1).registers[moved.r]!)).toBeGreaterThan(0.4);
    const beside: Vec = [math.add(slot, 1e-3), math.term(0), math.term(3)];
    expect(apexAngle(math, beside, math.atan2(beside[1], beside[0]))).toBeUndefined();
  });
});

describe('two directions along one line', () => {
  it('should be told by the sine, which sees a tilt that the cosine does not', () => {
    const tilted = (angle: number) => [Math.sin(angle), 0, Math.cos(angle)] as const;
    for (const angle of [0, 1e-10, Math.PI, Math.PI - 1e-10]) {
      expect(isAlong([0, 0, 1], tilted(angle)), String(angle)).toBe(true);
    }
    // Under 1e-12 from a cosine of 1, and 0.001 mm on 1,000.
    for (const angle of [1e-6, -1e-6, Math.PI + 1e-6, 1, Math.PI / 2]) {
      expect(isAlong([0, 0, 1], tilted(angle)), String(angle)).toBe(false);
    }
  });
});

describe('the seam of a round face', () => {
  const glass = loadModel('drinking-glass');
  const trace = loadTrace('drinking-glass');
  const plane = trace.operations.findIndex(({ args }) => args.includes('XZ'));
  /** What the glass is refused for when a parameter that is 0 at the base moves it, by where its outline is drawn. */
  const refused = (drawnOn: 'XZ' | 'YZ', op: 'rotate' | 'translate', args: readonly unknown[]): string[] => {
    const operations = trace.operations.map((operation, index) =>
      index === plane
        ? { ...operation, args: operation.args.map((value) => (value === 'XZ' ? drawnOn : value)) }
        : operation,
    );
    const slot = { ...trace.slots[0]!, name: 'moved', pointer: '/moved', base: 0 };
    const { demoted } = lift(
      liftInputOf(glass, {
        ...trace,
        slots: [...trace.slots, slot],
        operations: [...operations, { op, args }],
        rules: new Map([...replicadRules, ['rotate', 'solid.rotate'], ['translate', 'solid.translate']]),
      }),
    );
    return demoted.flatMap(({ detail = '' }) => (detail.includes('seam') ? [detail] : []));
  };
  const moved = { op: 'parameter', value: 0, operands: [], label: '/moved' };
  const about = (axis: readonly number[]) => [moved, [0, 0, 0], axis];

  it('should turn with its solid, or go to the kernel where no rule names it', () => {
    // The table has the seam where an outline on XZ starts. One on YZ makes the same glass, and its seam by no rule.
    expect(refused('XZ', 'rotate', about([0, 0, 1]))).toEqual([]);
    expect(refused('YZ', 'rotate', about([0, 0, 1]))).toContainEqual(expect.stringContaining('its seam turns with it'));
    expect(refused('YZ', 'translate', [[moved, 0, 0]])).toEqual([]);
    // About the line of the seam itself the axis turns and the seam stays.
    expect(refused('YZ', 'rotate', about([1, 0, 0]))).toEqual([]);
  });
});
