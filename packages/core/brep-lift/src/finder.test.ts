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
import type { LiftResult, TracedOperation } from '#types.js';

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

  it.each([
    ['FaceFinder.inDirection', ['Z']],
    ['FaceFinder.parallelTo', ['XY']],
  ])('%s gives guards and keeps every slot exact', (op, args) => {
    const result = lift(liftInputOf(box, withOperation(boxTrace, shellFinder, { op, args })));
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

  it('compares with the documented tolerance', () => {
    expect(finderClauseTolerance).toBe(1e-6);
  });
});
