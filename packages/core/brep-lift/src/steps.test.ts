/* oxlint-disable no-bitwise -- Slot dependence is a bit mask over slot indices. */
/**
 * What makes the lift fast and interruptible changes none of its answers: the join grid is the linear scan, the
 * stepwise prune is the scalar core's optimizer, and a lift put down after every piece is the lift done in one go.
 */
import { createScalarProgramBuilder, optimizeScalarProgram } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { liftInputOf, loadModel, loadTrace } from '#fixtures.test-support.js';
import { lift, liftSteps } from '#lift.js';
import { dependencies, prune } from '#prune.js';
import { finish } from '#steps.js';
import { distance3 } from '#tape.js';
import type { Vec3 } from '#tape.js';
import { createJoin } from '#topology.js';

/** A repeatable stream of numbers in [0, 1). */
const createRandom = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
};

/** The rule the grid stands for: the first known point within 1e-5 mm, or a new one. */
const joinByScan = (points: readonly Vec3[]): number[] => {
  const known: Vec3[] = [];
  return points.map((p) => {
    const found = known.findIndex((q) => distance3(p, q) < 1e-5);
    return found === -1 ? known.push(p) - 1 : found;
  });
};

describe('the join grid', () => {
  it.each([0, 1, -250, 1e6])('joins what a scan of every point joins, around %d mm', (centre) => {
    const random = createRandom(17);
    const near = (value: number): number => value + (random() - 0.5) * 4e-5;
    // Clusters about cell corners (the cell is 8e-5 mm), where a neighbour lies in any of eight cells.
    const corner = (): number => centre + Math.floor(random() * 4) * 8e-5;
    const points = Array.from({ length: 3000 }, (): Vec3 => [near(corner()), near(corner()), near(corner())]);
    const expected = joinByScan(points);
    const join = createJoin([]);
    expect(new Set(expected).size).toBeLessThan(points.length);
    expect(points.map((point) => join(point))).toEqual(expected);
  });

  it('joins points a tolerance apart by distance alone, and never a point that is no number', () => {
    const points: Vec3[] = [
      [0, 0, 0],
      [9.999e-6, 0, 0],
      [-9.999e-6, 0, 0],
      [1.0001e-5, 0, 0],
      [0, -0, 0],
      [Number.NaN, 0, 0],
      [Number.NaN, 0, 0],
      [Number.POSITIVE_INFINITY, 0, 0],
      [Number.POSITIVE_INFINITY, 0, 0],
    ];
    const join = createJoin([]);
    expect(points.map((point) => join(point))).toEqual(joinByScan(points));
    expect(joinByScan(points)).toEqual([0, 0, 0, 1, 0, 2, 3, 4, 5]);
  });
});

/** A program over three slots with shared, folded and unread instructions. */
const programOf = (seed: number) => {
  const random = createRandom(seed);
  const builder = createScalarProgramBuilder();
  const registers = [builder.slot(0), builder.slot(1), builder.slot(2), builder.constant(2), builder.constant(-0)];
  const pick = (): number => registers[Math.floor(random() * registers.length)]!;
  for (let index = 0; index < 9000; index += 1) {
    const op = (['add', 'mul', 'sub', 'min', 'sin', 'sel'] as const)[Math.floor(random() * 6)]!;
    registers.push(
      builder.emit(op, op === 'sin' ? [pick()] : op === 'sel' ? [pick(), pick(), pick()] : [pick(), pick()]),
    );
  }
  return { program: builder.build(), roots: [pick(), pick(), registers.at(-1)!] };
};

describe('the stepwise program passes', () => {
  it.each([3, 5, 8])('prune what the optimizer prunes (seed %d)', (seed) => {
    const { program, roots } = programOf(seed);
    const pruned = finish(prune(program, roots));
    const optimized = optimizeScalarProgram({ program, roots });
    expect(pruned.program).toEqual(optimized.program);
    expect(roots.map((root) => pruned.registers[root])).toEqual(roots.map((root) => optimized.registers[root]));
  });

  it('give the slots each register reads', () => {
    const builder = createScalarProgramBuilder();
    const [a, b, k] = [builder.slot(0), builder.slot(40), builder.constant(3)];
    const product = builder.emit('mul', [a, k]);
    const both = builder.emit('add', [product, b]);
    const masks = finish(dependencies(builder.build()));
    expect([a, b, k, product, both].map((register) => masks[register])).toEqual([
      1n,
      1n << 40n,
      0n,
      1n,
      1n | (1n << 40n),
    ]);
  });
});

describe('the lift in steps', () => {
  it.each(['hollow-box', 'ibeam', 'drinking-glass'])('%s: gives what the lift gives, at every piece', (model) => {
    const input = liftInputOf(loadModel(model), loadTrace(model));
    const steps = liftSteps(input);
    // Another lift of the same input stands half done meanwhile: the two share nothing.
    const other = liftSteps(input);
    let pieces = 0;
    let step = steps.next();
    while (!step.done) {
      pieces += 1;
      if (pieces % 2 === 0) {
        other.next();
      }
      step = steps.next();
    }
    expect(pieces).toBeGreaterThan(100);
    expect(step.value).toEqual(lift(input));
  });
});
