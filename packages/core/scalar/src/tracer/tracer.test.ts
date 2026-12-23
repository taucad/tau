import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluateScalarProgram } from '#evaluate.js';
import { evaluateDirectly, interestingDouble } from '#expression.test-support.js';
import type { Expression } from '#expression.test-support.js';
import { scalarOpArity } from '#instruction.js';
import type { ScalarRegisterOp } from '#instruction.js';
import { scalarRuntime } from '#tracer/runtime.js';
import { Scalar, isScalar, nodeOf } from '#tracer/scalar.js';
import { createScalarTracer } from '#tracer/tracer.js';
import type { ScalarTraceParameter } from '#tracer/tracer.js';

const reasonsOf = (parameters: readonly ScalarTraceParameter[]): Record<string, readonly string[]> =>
  Object.fromEntries(parameters.map((parameter) => [parameter.pointer, parameter.reasons]));

describe('createScalarTracer', () => {
  it('should make numeric leaves parameter scalars named by JSON pointer', () => {
    const tracer = createScalarTracer();
    const p = tracer.parameters({
      width: 10,
      'a/b': 2,
      list: [1, 2],
      flag: true,
      label: 'x',
      nested: { depth: 3 },
    });
    expect(isScalar(p.width)).toBe(true);
    expect(isScalar(p.list[1])).toBe(true);
    expect(p.flag).toBe(true);
    expect(reasonsOf(tracer.report().parameters)).toEqual({
      '/width': ['unused-at-base'],
      '/a~1b': ['unused-at-base'],
      '/list/0': ['unused-at-base'],
      '/list/1': ['unused-at-base'],
      '/flag': ['toggle'],
      '/label': ['text'],
      '/nested/depth': ['unused-at-base'],
    });
  });

  it('should build nodes whose values equal the plain arithmetic', () => {
    const tracer = createScalarTracer();
    const { a, b } = tracer.parameters({ a: 3, b: 4 });
    const hypot = scalarRuntime.math['hypot'] as (...values: unknown[]) => unknown;
    const result = scalarRuntime.add(scalarRuntime.mul(a, 2), hypot(a, b)) as Scalar;
    expect(result).toBeInstanceOf(Scalar);
    expect(nodeOf(result)!.value).toBe(3 * 2 + Math.hypot(3, 4));
    expect(scalarRuntime.add(1, 2)).toBe(3);
    expect(scalarRuntime.add('a', 1)).toBe('a1');
  });

  it('should resolve scalars inside arrays, plain objects and callback returns', () => {
    const tracer = createScalarTracer();
    const { w } = tracer.parameters({ w: 5 });
    const resolved = tracer.resolve({
      points: [[w, 1]],
      size: w,
      fn: () => w,
    }) as {
      points: number[][];
      size: number;
      fn: () => unknown;
    };
    expect(resolved.points).toEqual([[5, 1]]);
    expect(resolved.size).toBe(5);
    expect(resolved.fn()).toBe(5);
    expect(tracer.report().parameters[0]).toMatchObject({
      pointer: '/w',
      reached: true,
      reasons: [],
    });
  });

  it('should mark parameters behind a geometry read that reaches the kernel', () => {
    const tracer = createScalarTracer();
    const { w, h } = tracer.parameters({ w: 5, h: 2 });
    tracer.resolve(w);
    const box = tracer.read({ width: 12 }, 'boundingBox') as { width: unknown };
    tracer.resolve(scalarRuntime.add(box.width, h));
    expect(reasonsOf(tracer.report().parameters)).toEqual({
      '/w': ['geometry-read'],
      '/h': [],
    });
  });

  it('should compile traced values and their script guards into a program over the parameters', () => {
    const tracer = createScalarTracer();
    const { w, t } = tracer.parameters({ w: 10, t: 2 });
    const inner = scalarRuntime.sub(w, scalarRuntime.mul(2, t)) as Scalar;
    expect(scalarRuntime.lt(t, 3)).toBe(true);
    const compiled = tracer.compile({ roots: [inner, 7], guards: true });
    expect(compiled.slots).toEqual(['/w', '/t']);
    const at = (values: number[]): Float64Array => evaluateScalarProgram(compiled.program, values);
    expect(at([10, 2])[compiled.registers[0]!]).toBe(6);
    expect(at([10, 2])[compiled.registers[1]!]).toBe(7);
    expect(compiled.guards).toMatchObject([
      {
        margin: 0,
        source: 'script',
        slots: [1],
        name: 'script less at site -1',
      },
    ]);
    expect(at([10, 2.5])[compiled.guards[0]!.reg]).toBe(0.5);
    expect(at([10, 3])[compiled.guards[0]!.reg]).toBe(0);
  });

  it('should refuse to compile a geometry read', () => {
    const tracer = createScalarTracer();
    const read = tracer.read(4, 'length') as Scalar;
    expect(() => tracer.compile({ roots: [read] })).toThrow(/evaluated geometry/);
  });
});

/** An expression as rewritten source evaluates it: an operator or a `Math` function is a call of the runtime. */
const evaluateTraced = (expression: Expression, parameters: Readonly<Record<string, unknown>>): unknown => {
  if (expression.kind === 'slot') {
    return parameters[`s${String(expression.index)}`];
  }
  if (expression.kind === 'constant') {
    return expression.value;
  }
  const operands = expression.operands.map((operand) => evaluateTraced(operand, parameters));
  const operators = scalarRuntime as unknown as Record<string, (...values: unknown[]) => unknown>;
  const functions = scalarRuntime.math as Record<string, (...values: unknown[]) => unknown>;
  return (operators[expression.op] ?? functions[expression.op]!)(...operands);
};

const valueOps: ScalarRegisterOp[] = [
  'add',
  'sub',
  'mul',
  'div',
  'neg',
  'sqrt',
  'sin',
  'cos',
  'abs',
  'atan2',
  'min',
  'max',
  'pow',
  'tan',
  'asin',
  'acos',
  'atan',
  'mod',
  'exp',
  'log',
];
const valueExpression = fc.letrec<{ expression: Expression }>((tie) => ({
  expression: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc.integer({ min: 0, max: 2 }).map((index): Expression => ({ kind: 'slot', index })),
    interestingDouble().map(
      (value): Expression => ({
        kind: 'constant',
        value,
      }),
    ),
    fc.constantFrom(...valueOps).chain((op) =>
      fc
        .array(tie('expression'), {
          minLength: scalarOpArity[op],
          maxLength: scalarOpArity[op],
        })
        .map((operands): Expression => ({ kind: 'op', op, operands })),
    ),
  ),
})).expression;
const finiteSlots = fc.array(fc.double({ min: -100, max: 100, noNaN: true }), {
  minLength: 3,
  maxLength: 3,
});

describe('trace and compile end to end', () => {
  it('should evaluate a traced program equal to direct JavaScript at the base and at a moved point', () => {
    fc.assert(
      fc.property(valueExpression, finiteSlots, finiteSlots, (expression, base, moved) => {
        const tracer = createScalarTracer();
        const parameters = tracer.parameters({
          s0: base[0],
          s1: base[1],
          s2: base[2],
        });
        const value = evaluateTraced(expression, parameters) as Scalar | number;
        expect(nodeOf(value)?.value ?? value).toBe(evaluateDirectly(expression, base));
        const { program, registers, slots } = tracer.compile({
          roots: [value],
        });
        const at = slots.map((pointer) => moved[Number(pointer.slice(2))]!);
        const expected = evaluateDirectly(
          expression,
          slots.length === 0
            ? base
            : [0, 1, 2].map((index) => (slots.includes(`/s${String(index)}`) ? moved[index]! : base[index]!)),
        );
        expect(evaluateScalarProgram(program, at)[registers[0]!]).toBe(expected);
      }),
      { numRuns: 1000 },
    );
  });
});
