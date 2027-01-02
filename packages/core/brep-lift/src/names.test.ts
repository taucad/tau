/**
 * What the lift says of single registers, so that the bounds of rounding start from the numbers the kernel is given
 * (`specs/lean/Bound.lean` of `@taucad/scalar-core`).
 */
import { planPreview, scalarOpCode } from '@taucad/scalar-core';
import { describe, expect, it } from 'vitest';

import { createLowering } from '#expression.js';
import { liftInputOf, loadModel, loadTrace } from '#fixtures.test-support.js';
import { lift } from '#lift.js';
import { equations } from '#solve.js';
import type { Equation } from '#solve.js';
import { arithmetic, createTape } from '#tape.js';
import type { Term } from '#tape.js';
import type { LiftNode } from '#types.js';

const parameter = (label: string, value: number): LiftNode => ({ op: 'parameter', value, operands: [], label });
const node = (op: string, value: number, ...operands: LiftNode['operands']): LiftNode => ({ op, value, operands });

describe('the numbers of the script', () => {
  /** A tape with slot 0 for `a` at 3 and slot 1 for `b`, which the script has in units of a tenth. */
  const lowering = (isExact = false) => {
    const tape = createTape();
    const math = arithmetic(tape);
    const lower = createLowering(
      math,
      ({ label }) => (label === 'b' ? math.div(tape.slot(1, 5), 10) : tape.slot(0, 3)),
      isExact,
    );
    return { tape, math, lower };
  };
  const a = parameter('a', 3);
  const double = node('mul', 6, a, 2);

  it('names the number that the rules asked for, and not what it was made of', () => {
    const { tape, lower } = lowering();
    const { r } = lower(node('sub', 5, double, 1));
    expect(tape.names()).toEqual([{ name: 'given', reg: r }]);
  });

  it.each([
    ['a parameter in another unit', node('mul', 1, parameter('b', 0.5), 2)],
    ['a distance, which the program rounds otherwise', node('add', 6, node('hypot', 5, a, 4), 1)],
  ])('names none of %s', (_name, value) => {
    const { tape, lower } = lowering();
    lower(value);
    expect(tape.names()).toEqual([]);
  });

  it('names none that a guard of the script tests', () => {
    const { tape, lower } = lowering(true);
    lower(double);
    expect(tape.names()).toEqual([]);
  });

  it.each([true, false])('takes the name back from one that a rule computes too (script first: %s)', (isFirst) => {
    const { tape, math, lower } = lowering();
    const read = () => {
      lower(double);
    };
    if (isFirst) {
      read();
    }
    math.mul(tape.slot(0, 3), 2);
    if (!isFirst) {
      read();
    }
    expect(tape.names()).toEqual([]);
  });
});

it('names a point that a solve found, with its residual, its isolation and how many equations it is of', () => {
  const tape = createTape();
  const math = arithmetic(tape);
  const list = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
    [0, 0.6, 0.8],
  ].map((row, index): Equation => {
    const n = row.map((value, axis) => tape.slot(index * 3 + axis, value)) as [Term, Term, Term];
    return { f: (x) => math.vdot(x, n), g: () => n };
  });
  const guards: number[] = [];
  const point = equations(math).newton(list, [0, 0, 0], (_name, { r }) => guards.push(r), 'root', 2);
  const program = tape.builder.build();
  const [name, ...others] = tape.names();

  expect(others).toEqual([]);
  expect(name).toMatchObject({ name: 'solved', point: point.map(({ r }) => r), equations: 4 });
  if (name?.name === 'solved') {
    // The residual is a maximum, and the isolation a root of one: not the guard's value, which is times the radius.
    expect([name.residual, name.isolation].map((register) => program.ops[register])).toEqual([
      scalarOpCode.max,
      scalarOpCode.sqrt,
    ]);
    expect(guards).not.toContain(name.isolation);
  }
});

describe('the names of a model', () => {
  const artifactOf = (model: string) => lift(liftInputOf(loadModel(model), loadTrace(model))).artifact;

  it.each([
    ['ibeam', ['given', 'turn']],
    ['drinking-glass', ['solved', 'turn']],
  ] as const)('%s: without one of them no step is drawn that would not be', (model, kinds) => {
    const artifact = artifactOf(model);
    expect([...new Set(artifact.names.map(({ name }) => name))].toSorted()).toEqual(kinds);
    expect(planPreview(artifact, {}).lane).toBe('program');
    for (const kind of kinds) {
      const names = artifact.names.filter(({ name }) => name !== kind);
      const plan = planPreview({ ...artifact, names }, {});
      expect(plan.lane === 'kernel' ? plan.causes.map(({ cause }) => cause) : []).not.toContain('guard');
    }
    const { names: _names, ...nameless } = artifact;
    expect(planPreview(nameless, {})).toEqual({ lane: 'kernel', causes: [{ cause: 'rounding' }] });
  });

  it('an angle on the cut is drawn by its name alone', () => {
    const artifact = artifactOf('hollow-box');
    expect(planPreview(artifact, {}).lane).toBe('program');
    expect(planPreview({ ...artifact, names: [] }, {}).lane).toBe('kernel');
  });
});
