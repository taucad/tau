/**
 * Finder-clause guards: a clause that selected an element at the base keeps selecting it, and one that did not keeps
 * not selecting it, while every guard holds. The clauses are swapped into the stored traces; the selection only feeds
 * guards and levels, so the same native tables serve.
 */
import { evaluateScalarProgram, failedScalarGuards } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { finderClauseTolerance } from '#rules/finder.js';
import { liftInputOf, loadModel, loadTrace, slotValuesOf } from '#fixtures.test-support.js';
import type { TraceInput } from '#fixtures.test-support.js';
import { lift } from '#lift.js';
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

  it('edges.inDirection never selects a circle, edges.parallelTo every one of the axis and edges.ofCurveType by its type', () => {
    for (const [op, args] of [
      ['EdgeFinder.inDirection', ['Z']],
      ['EdgeFinder.parallelTo', ['XY']],
      ['EdgeFinder.ofCurveType', ['CIRCLE']],
      ['EdgeFinder.ofCurveType', ['LINE']],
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
