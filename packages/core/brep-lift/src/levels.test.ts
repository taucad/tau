/**
 * Levels where the guard set would be incomplete: an operation with no rule, an uncertified finder, an `edges.inBox`
 * clause that only touches its box and a script guard the lift cannot lower. In each case a slot whose topology no
 * guard holds must not be `exact` (D27 as amended; parametric-v0.md § 3).
 */
import { evaluateScalarProgram, failedScalarGuards } from '@taucad/scalar-core';
import type { ScalarSlot } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { liftInputOf, loadModel, loadTrace, slotValuesOf } from '#fixtures.test-support.js';
import type { TraceInput } from '#fixtures.test-support.js';
import { lift } from '#lift.js';
import type { LiftExpression, LiftResult, TracedOperation } from '#types.js';

const models = ['hollow-box', 'ibeam', 'drinking-glass'] as const;
const box = loadModel('hollow-box');
const boxTrace = loadTrace('hollow-box');
const glass = loadModel('drinking-glass');
const glassTrace = loadTrace('drinking-glass');

/** The trace with the operation at `index` replaced. */
function withOperation(trace: TraceInput, index: number, operation: TracedOperation): TraceInput {
  const operations = [...trace.operations];
  operations[index] = operation;
  return { ...trace, operations };
}

const levelOf = (result: LiftResult, name: string) => result.artifact.slots.find((slot) => slot.name === name)!;

describe('an operation with no rule', () => {
  it.each(models)('%s: appended at the end, it leaves no slot exact', (model) => {
    const trace = loadTrace(model);
    const operations = [...trace.operations, { op: '_3DShape.intersect', args: [] }];
    const result = lift(liftInputOf(loadModel(model), { ...trace, operations }));
    for (const slot of result.artifact.slots) {
      expect(slot.level, slot.name).not.toBe('exact');
    }
    expect(
      result.demoted.some((item) => item.reason === 'no-rule' && item.detail === '_3DShape.intersect: no rule'),
    ).toBe(true);
  });

  it('makes the stack opaque: a rotation of the revolved glass leaves every slot first-order', () => {
    const operations = [...glassTrace.operations, { op: '_3DShape.rotate', args: [90, [0, 0, 0], [0, 0, 1]] }];
    const result = lift(liftInputOf(glass, { ...glassTrace, operations }));
    expect(result.artifact.slots.every((slot) => slot.level === 'first-order' && slot.reason === 'no-rule')).toBe(true);
  });

  it('demotes the parameters that operations after it read', () => {
    // An unmapped operation before the shell: the shell's thickness is read on an opaque stack.
    const shell = boxTrace.operations.findIndex((operation) => operation.op === '_3DShape.shell');
    const operations = [
      ...boxTrace.operations.slice(0, shell),
      { op: '_3DShape.clone', args: [] },
      ...boxTrace.operations.slice(shell),
    ];
    const result = lift(liftInputOf(box, { ...boxTrace, operations }));
    expect(levelOf(result, 'thickness')).toMatchObject({
      level: 'first-order',
      reason: 'no-rule',
    });
    expect(result.artifact.slots.some((slot) => slot.level === 'exact')).toBe(false);
  });
});

describe('an uncertified finder', () => {
  const shellFinder = boxTrace.operations.findIndex((operation) => operation.op === 'FaceFinder.inPlane');

  it('faces.inBox: every slot that moves the operand is no-guard, not only the shell thickness', () => {
    // A literal box whose selection `height` decides: at height 48 the top face leaves it.
    const trace = withOperation(boxTrace, shellFinder, {
      op: 'FaceFinder.inBox',
      args: [
        [-1000, -1000, 49],
        [1000, 1000, 1000],
      ],
    });
    const result = lift(liftInputOf(box, trace));
    for (const name of ['width', 'length', 'height', 'cornerRadius', 'thickness']) {
      expect(levelOf(result, name), name).toMatchObject({
        level: 'first-order',
        reason: 'no-guard',
      });
    }
  });

  it('edges.ofLength with a predicate: the radius that sets the circumference is no-guard too', () => {
    const last = glassTrace.operations.findLastIndex((operation) => operation.op === 'EdgeFinder.inPlane');
    const trace = withOperation(glassTrace, last, {
      op: 'EdgeFinder.ofLength',
      args: [(x: number) => x > 1],
    });
    const result = lift(liftInputOf(glass, trace));
    expect(levelOf(result, 'baseFilletRadius')).toMatchObject({
      level: 'first-order',
      reason: 'no-guard',
    });
    expect(levelOf(result, 'baseRadius')).toMatchObject({
      level: 'first-order',
      reason: 'no-guard',
    });
  });
});

describe('edges.inBox selects what touches the box', () => {
  const last = glassTrace.operations.findLastIndex((operation) => operation.op === 'EdgeFinder.inPlane');
  const radius = glass.defaults['baseRadius'] as number;
  // A box that holds only the +x side of the bottom circles, from 1 mm inside the base radius.
  const trace = withOperation(glassTrace, last, {
    op: 'EdgeFinder.inBox',
    args: [
      [radius - 1, -1000, -1],
      [1000, 1000, 0.5],
    ],
  });
  const result = lift(liftInputOf(glass, trace));
  const { artifact } = result;
  const failing = (baseRadius: number): string[] =>
    failedScalarGuards(
      artifact.guards,
      evaluateScalarProgram(artifact.program, slotValuesOf(artifact.slots, { baseRadius })),
    ).map((index) => artifact.guards[index]!.name ?? '');

  it('keeps the circle that crosses the box while it does, and fails once it no longer touches it', () => {
    expect(levelOf(result, 'baseRadius').level).toBe('exact');
    expect(artifact.guards.some((guard) => guard.name?.includes('keeps edges.inBox'))).toBe(true);
    expect(failing(radius).filter((name) => name.includes('edges.inBox'))).toEqual([]);
    expect(failing(radius - 0.5).filter((name) => name.includes('edges.inBox'))).toEqual([]);
    // At radius − 2 the bottom circle is 1 mm from the box: Replicad selects nothing there.
    expect(failing(radius - 2).some((name) => name.includes('keeps edges.inBox'))).toBe(true);
  });
});

describe('a script guard the lift cannot lower', () => {
  it('makes its parameters structural with its reason, never drops them', () => {
    const width = {
      value: 100,
      op: 'parameter',
      operands: [],
      label: '/width',
    };
    const rounded = {
      value: 3,
      op: 'round',
      operands: [{ value: 100 / 30, op: 'div', operands: [width, 30] }],
    };
    const guard = {
      value: { value: 0.5, op: 'sub', operands: [rounded, 2.5] },
      detail: 'round(width / 30) > 2.5',
    };
    const result = lift(
      liftInputOf(box, {
        ...boxTrace,
        guards: [...(boxTrace.guards ?? []), guard],
      }),
    );
    expect(levelOf(result, 'width')).toMatchObject({
      level: 'structural',
      reason: 'rounding',
    });
    const read = {
      value: { value: 1, op: 'read', operands: [], label: 'bounding box' },
      detail: 'bbox > 0',
    };
    const geometry = lift(liftInputOf(box, { ...boxTrace, guards: [read] }));
    expect(geometry.artifact.guards.filter((item) => item.source === 'script')).toEqual([]);
  });
});

describe('a script test the base holds at equality', () => {
  const width = { value: 100, op: 'parameter', operands: [], label: '/width' };
  /** Whether the script guards of `value` pass at a width. */
  const passes = (value: LiftExpression, at: number): boolean => {
    const { artifact } = lift(liftInputOf(box, { ...boxTrace, guards: [{ value, detail: 'test' }] }));
    const guards = artifact.guards.filter((item) => item.source === 'script');
    expect(guards).toHaveLength(1);
    expect(guards[0]!.margin).toBe(0);
    const registers = evaluateScalarProgram(artifact.program, slotValuesOf(artifact.slots, { width: at }));
    return failedScalarGuards(guards, registers).length === 0;
  };

  it('passes at the base and on the side that keeps the outcome, by the last bit', () => {
    // `width < 100` is false at 100: the value that keeps it is `width - 100`.
    const value = { value: 0, op: 'sub', operands: [width, 100] };
    expect(passes(value, 100)).toBe(true);
    expect(passes(value, 100 + 2 ** -46)).toBe(true);
    expect(passes(value, 130)).toBe(true);
    expect(passes(value, 100 - 2 ** -46)).toBe(false);
    expect(passes(value, 70)).toBe(false);
  });

  it('still fails at equality when the base is off it', () => {
    // `width > 90` is true at 100 and false at 90.
    const value = { value: 10, op: 'sub', operands: [width, 90] };
    expect(passes(value, 100)).toBe(true);
    expect(passes(value, 90)).toBe(false);
  });
});

describe('a coincidence at the base that is not an identity', () => {
  it('an arc ending on a quarter point only at the base marks its parameters equality', () => {
    // The ibeam's root fillet is `tangentArc(−r, r)` after a horizontal line: a quarter turn for every `r`. Written as
    // `tangentArc(−r, r · skew)` with `skew` = 1 at the base it is the same table, but the arc's end leaves the
    // quarter point (and the box extreme that point gave) as soon as `skew` moves.
    const ibeam = loadModel('ibeam');
    const trace = loadTrace('ibeam');
    const index = trace.operations.findIndex((operation) => operation.op === 'BaseSketcher2d.tangentArc');
    const [dx, dy] = trace.operations[index]!.args as [unknown, { value: number }];
    const skew = { value: 1, op: 'parameter', operands: [], label: '/skew' };
    const skewed = withOperation(trace, index, {
      op: 'BaseSketcher2d.tangentArc',
      args: [dx, { value: dy.value, op: 'mul', operands: [dy, skew] }],
    });
    const slots: ScalarSlot[] = [
      ...skewed.slots,
      {
        name: 'skew',
        pointer: '/skew',
        scale: 1,
        base: 1,
        level: 'exact',
        reason: 'lifted',
      },
    ];
    const result = lift(liftInputOf(ibeam, { ...skewed, slots }));
    expect(levelOf(result, 'skew')).toMatchObject({
      level: 'structural',
      reason: 'equality',
    });
    // The honest trace proves the same quarter points identities and keeps every slot exact.
    expect(lift(liftInputOf(ibeam, trace)).demoted).toEqual([]);
  });
});
