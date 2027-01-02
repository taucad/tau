/**
 * Finder-clause guards: a clause that selected an element at the base keeps selecting it, and one that did not keeps
 * not selecting it, while every guard holds. The clauses are swapped into the stored traces; the selection only feeds
 * guards and levels, so the same native tables serve.
 */
import { evaluateScalarProgram, failedScalarGuards } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { finderClauseTolerance, guardFinders } from '#rules/finder.js';
import { liftInputOf, loadModel, loadTrace, slotValuesOf } from '#fixtures.test-support.js';
import type { TraceInput } from '#fixtures.test-support.js';
import { lift } from '#lift.js';
import { arithmetic, createTape } from '#tape.js';
import type { LiftNode, LiftResult, TracedOperation } from '#types.js';

const box = loadModel('hollow-box');
const glass = loadModel('drinking-glass');

/** The trace with the operation at `index` replaced. */
function withOperation(trace: TraceInput, index: number, operation: TracedOperation): TraceInput {
  const operations = [...trace.operations];
  operations[index] = operation;
  return { ...trace, operations };
}

const finderGuards = (result: LiftResult): string[] =>
  result.artifact.guards.map((guard) => guard.name ?? '').filter((name) => name.startsWith('finder:'));

const boxTrace = loadTrace('hollow-box');
const shellFinder = boxTrace.operations.findIndex((operation) => operation.op === 'FaceFinder.inPlane');
const glassTrace = loadTrace('drinking-glass');
const lastEdgeFinder = glassTrace.operations.findLastIndex((operation) => operation.op === 'EdgeFinder.inPlane');
const rimFinder = glassTrace.operations.findIndex((operation) => operation.op === 'EdgeFinder.inPlane');

describe('face finder clauses', () => {
  it('faces.inPlane at a traced offset holds identically on the cap and guards the other faces', () => {
    const result = lift(liftInputOf(box, boxTrace));
    const guards = finderGuards(result);
    expect(guards.length).toBeGreaterThan(0);
    expect(guards.every((name) => name.includes('stays outside faces.inPlane'))).toBe(true);
    expect(result.demoted).toEqual([]);
  });

  it('faces.inPlane at a literal offset equal to a parameter at the base marks that parameter structural', () => {
    const height = box.defaults['height'] as number;
    const trace = withOperation(boxTrace, shellFinder, {
      op: 'FaceFinder.inPlane',
      args: ['XY', height],
    });
    const result = lift(liftInputOf(box, trace));
    expect(result.artifact.slots.find((slot) => slot.name === 'height')).toMatchObject({
      level: 'structural',
      reason: 'equality',
    });
  });

  /** The box whose shell opens the face at its height and some of the square of what its thickness changes by. */
  const offBySquare = (factor: number): LiftResult => {
    const height = boxTrace.operations[shellFinder]!.args[1] as LiftNode;
    const base = box.defaults['thickness'] as number;
    const thickness: LiftNode = { op: 'parameter', value: base, operands: [], label: '/thickness' };
    const off: LiftNode = { op: 'sub', value: 0, operands: [thickness, base] };
    const square: LiftNode = { op: 'mul', value: 0, operands: [{ op: 'mul', value: 0, operands: [off, off] }, factor] };
    const offset: LiftNode = { op: 'add', value: height.value, operands: [height, square] };
    return lift(
      liftInputOf(box, withOperation(boxTrace, shellFinder, { op: 'FaceFinder.inPlane', args: ['XY', offset] })),
    );
  };

  it('should see that an offset moves off the height by the square of a small number', () => {
    // Under 1e-9 mm near the base, where identities are looked for, and 0.002 mm once the thickness is 300 more.
    const { artifact } = offBySquare(2e-8);
    expect(artifact.slots.find((slot) => slot.name === 'thickness')).toMatchObject({
      level: 'structural',
      reason: 'equality',
    });
  });

  it('should ask again in every drag where that is next to nothing far from the base as well', () => {
    const { artifact, demoted } = offBySquare(1e-12);
    expect(demoted).toEqual([]);
    const isHeld = (thickness: number): boolean =>
      failedScalarGuards(
        artifact.guards,
        evaluateScalarProgram(artifact.program, slotValuesOf(artifact.slots, { thickness })),
      ).every((index) => !artifact.guards[index]!.name!.endsWith('keeps faces.inPlane: still holds'));
    // 1e-7 mm at 316.
    expect([3, 300, 330, 3000].map((thickness) => isHeld(thickness))).toEqual([true, true, false, false]);
  });

  it('should guard an offset that is the height on one piece of a maximum only', () => {
    const height = boxTrace.operations[shellFinder]!.args[1] as LiftNode;
    const most: LiftNode = { op: 'max', value: height.value, operands: [height, 1] };
    const { artifact, demoted } = lift(
      liftInputOf(box, withOperation(boxTrace, shellFinder, { op: 'FaceFinder.inPlane', args: ['XY', most] })),
    );
    expect(demoted).toEqual([]);
    const lost = (value: number): string[] =>
      failedScalarGuards(
        artifact.guards,
        evaluateScalarProgram(artifact.program, slotValuesOf(artifact.slots, { height: value })),
      ).map((index) => artifact.guards[index]!.name ?? '');
    expect(lost(height.value * 1.2)).toEqual([]);
    expect(lost(0.9)).toContain('finder:_3DShape.shell: extrude cap 1 keeps faces.inPlane: still holds');
  });

  it('FaceFinder.parallelTo gives guards and keeps every slot exact', () => {
    const result = lift(
      liftInputOf(box, withOperation(boxTrace, shellFinder, { op: 'FaceFinder.parallelTo', args: ['XY'] })),
    );
    expect(result.demoted).toEqual([]);
    expect(result.artifact.slots.every((slot) => slot.level === 'exact')).toBe(true);
  });

  it('faces.inBox has no clause rule: the slots it reads are first-order with no-guard', () => {
    const height = boxTrace.operations[shellFinder]!.args[1];
    const trace = withOperation(boxTrace, shellFinder, {
      op: 'FaceFinder.inBox',
      args: [
        [-1000, -1000, height],
        [1000, 1000, 1000],
      ],
    });
    const result = lift(liftInputOf(box, trace));
    expect(result.demoted.some((item) => item.reason === 'no-guard')).toBe(true);
    expect(result.artifact.slots.find((slot) => slot.name === 'height')).toMatchObject({
      level: 'first-order',
      reason: 'no-guard',
    });
  });
});

describe('edge finder clauses on a solid of revolution', () => {
  it('edges.inPlane: the rim edges keep their plane and the others stay out of it', () => {
    const result = lift(liftInputOf(glass, glassTrace));
    const guards = finderGuards(result);
    expect(guards.some((name) => name.includes('stays outside edges.inPlane'))).toBe(true);
    expect(result.demoted).toEqual([]);
  });

  it('edges.ofLength guards the selected circle by its circumference', () => {
    // The outer bottom edge: a circle of the base radius.
    const radius = glass.defaults['baseRadius'] as number;
    const trace = withOperation(glassTrace, lastEdgeFinder, {
      op: 'EdgeFinder.ofLength',
      args: [2 * Math.PI * radius],
    });
    const result = lift(liftInputOf(glass, trace));
    expect(finderGuards(result).some((name) => name.includes('edges.ofLength'))).toBe(true);
    // The literal length equals a parameter's circle only at the base: that parameter is held.
    expect(result.artifact.slots.find((slot) => slot.name === 'baseRadius')).toMatchObject({ level: 'structural' });
  });

  it('edges.inBox guards every edge against the box faces', () => {
    const trace = withOperation(glassTrace, lastEdgeFinder, {
      op: 'EdgeFinder.inBox',
      args: [
        [-200, -200, -1],
        [200, 200, 0.5],
      ],
    });
    const result = lift(liftInputOf(glass, trace));
    const guards = finderGuards(result);
    expect(guards.some((name) => name.includes('edges.inBox'))).toBe(true);
    expect(result.demoted).toEqual([]);
    // Lowering the height of the glass to almost nothing would bring the rim edges into the box: the guard says so.
    const { artifact } = result;
    const fails = (height: number): number[] =>
      failedScalarGuards(
        artifact.guards.filter((guard) => guard.name?.includes('edges.inBox')),
        evaluateScalarProgram(artifact.program, slotValuesOf(artifact.slots, { height })),
      );
    expect(fails(140)).toEqual([]);
    expect(fails(0.4).length).toBeGreaterThan(0);
  });

  it('edges.inDirection never selects a circle and edges.parallelTo selects every circle of the axis', () => {
    for (const [op, args] of [
      ['EdgeFinder.inDirection', ['Z']],
      ['EdgeFinder.parallelTo', ['XY']],
    ] as const) {
      const result = lift(liftInputOf(glass, withOperation(glassTrace, rimFinder, { op, args: [...args] })));
      expect(result.demoted).toEqual([]);
    }
  });

  it.each([
    ['EdgeFinder.inPlane', ['YZ', 0]],
    ['EdgeFinder.parallelTo', ['YZ']],
    ['EdgeFinder.inDirection', ['Y']],
  ])('should not certify %s across a circle, whose first point the kernel reads', (op, args) => {
    const result = lift(liftInputOf(glass, withOperation(glassTrace, rimFinder, { op, args })));
    expect(result.demoted.map(({ reason, detail }) => `${reason} ${detail}`)).toContainEqual(
      expect.stringMatching(/^no-guard finder:.* edges\.\w+ has no rule beside a circle/),
    );
  });

  it('should keep every circle out of a plane across them that is clear of the glass', () => {
    const { artifact, demoted } = lift(
      liftInputOf(glass, withOperation(glassTrace, rimFinder, { op: 'EdgeFinder.inPlane', args: ['YZ', 100] })),
    );
    expect(demoted).toEqual([]);
    const fails = (baseRadius: number): boolean =>
      failedScalarGuards(
        artifact.guards.filter((guard) => guard.name?.includes('stays outside edges.inPlane')),
        evaluateScalarProgram(artifact.program, slotValuesOf(artifact.slots, { baseRadius })),
      ).length > 0;
    expect([fails(60), fails(120)]).toEqual([false, true]);
  });

  it('compares with the documented tolerance', () => {
    expect(finderClauseTolerance).toBe(1e-6);
  });
});

describe('a face that a finder leaves out by its direction', () => {
  it('should not come as near to it as a sine over the margin: nothing is drawn there that was not', () => {
    const tape = createTape();
    const math = arithmetic(tape);
    const turn = tape.slot(0, 1);
    const leaning = [math.sin(turn), math.term(0), math.cos(turn)];
    const level = math.kv([0, 0, 1]);
    const surfaces = [level, leaning].map((n, index) => ({
      label: `face ${String(index)}`,
      shape: { kind: 'plane', p: math.kv([0, 0, 0]), n },
    }));
    const steps = guardFinders({
      tape,
      input: { slots: [] },
      resolve: () => undefined,
      finders: [
        {
          operation: 'shell',
          offer: 'shell',
          elements: 'faces',
          clauses: [{ rule: 'faces.parallelTo', args: ['XY'] }],
          operand: { surfaces, aux: [], leaves: [] },
          consumes: [],
        },
      ],
      blended: [],
      exists: () => true,
      offset: new Map([['shell', new Set(surfaces)]]),
    } as unknown as Parameters<typeof guardFinders>[0]);
    let step = steps.next();
    while (!step.done) {
      step = steps.next();
    }
    const { guards, marks } = step.value;
    expect(marks).toEqual([]);
    expect(guards.map(({ name }) => name)).toEqual(['finder:shell: face 1 stays outside faces.parallelTo']);
    const passes = (angle: number): boolean => tape.builder.follow([angle])()[guards[0]!.value.r]! > 1e-4;
    expect([1, 0.015, 0.013, 1e-3, 0].map((angle) => passes(angle))).toEqual([true, true, false, false, false]);
  });
});

describe('the edge between two walls of a solid of revolution', () => {
  /** Whether the guards of a finder on two walls about Z let the slot come to a value. */
  const walls = (kind: 'cones' | 'rings', base: number) => {
    const tape = createTape();
    const math = arithmetic(tape);
    const [slot, axis, origin] = [tape.slot(0, base), math.kv([0, 0, 1]), math.kv([0, 0, 0])];
    const shapes =
      kind === 'cones'
        ? [math.term(1), slot].map((slope) => ({ kind: 'cone', p: origin, a: axis, r: math.term(9), slope }))
        : [math.term(0), slot].map((height) => ({
            kind: 'torus',
            c: [origin[0], origin[1], height],
            a: axis,
            major: math.term(20),
            minor: math.term(5),
          }));
    const surfaces = shapes.map((shape, index) => ({ label: `wall ${String(index)}`, shape }));
    const steps = guardFinders({
      tape,
      input: { slots: [] },
      resolve: () => undefined,
      finders: [
        {
          operation: 'fillet',
          elements: 'edges',
          clauses: [{ rule: 'edges.inPlane', args: ['XY', 50] }],
          operand: { surfaces },
          consumes: [],
        },
      ],
      blended: [],
      exists: () => true,
      offset: new Map(),
    } as unknown as Parameters<typeof guardFinders>[0]);
    let step = steps.next();
    while (!step.done) {
      step = steps.next();
    }
    const { guards, marks } = step.value;
    expect(marks).toEqual([]);
    return (value: number): string[] => {
      const registers = tape.builder.follow([value])();
      return guards
        .filter(({ name, value: { r } }) => name.includes('the walls of') && !(registers[r]! > 1e-4))
        .map(({ name }) => name);
    };
  };

  it.each([
    { kind: 'cones', base: 0, apart: [0.9, 1.1, 1 - 3e-6], one: [1 - 1e-6, 1 - 1e-12, 1, 1 + 1e-15] },
    { kind: 'rings', base: 4, apart: [3, 1, 2e-4, -2e-4], one: [9e-5, 1e-9, 0] },
  ] as const)('should be at no place where the two are one: $kind', ({ kind, base, apart, one }) => {
    const failing = walls(kind, base);
    for (const value of apart) {
      expect(failing(value), String(value)).toEqual([]);
    }
    for (const value of one) {
      expect(new Set(failing(value)), String(value)).toEqual(
        new Set(['finder:fillet: the walls of edge wall 0 / wall 1 keep apart']),
      );
    }
  });
});
