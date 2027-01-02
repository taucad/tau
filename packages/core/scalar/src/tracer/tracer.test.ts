import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluateScalarProgram } from '#evaluate.js';
import { evaluateDirectly, interestingDouble } from '#expression.test-support.js';
import type { Expression } from '#expression.test-support.js';
import { scalarOpArity, scalarOps } from '#instruction.js';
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

  it('should hand a test over, and record it as before when nobody holds it or when told to', () => {
    const run = (hold?: (record: () => void) => boolean) => {
      const values: number[] = [];
      const tracer = createScalarTracer(
        hold && {
          sites: [{ path: 'main.ts', line: 1, column: 0, kind: 'less', context: 'loop-bound' }],
          onTest: ({ value }, record) => {
            values.push(value);
            return hold(record);
          },
        },
      );
      const { a, n } = tracer.parameters({ a: 3, n: 2 });
      expect(scalarRuntime.lt(a, 5, 1)).toBe(true);
      expect(scalarRuntime.lt(0, n, 0)).toBe(true);
      const { guards, parameters } = tracer.report();
      return { values, guards, parameters };
    };
    const plain = run();
    expect(plain.guards).toHaveLength(2);
    const held = run(() => true);
    // A loop's bound is never handed over.
    expect(held.values).toEqual([2]);
    expect(held.guards).toEqual([]);
    expect(reasonsOf(held.parameters)).toEqual({ '/a': [], '/n': ['count'] });
    for (const hold of [
      () => false,
      (record: () => void) => {
        record();
        return true;
      },
    ]) {
      const { guards } = run(hold);
      expect(guards).toHaveLength(1);
      expect(guards[0]).toMatchObject({ kind: plain.guards[0]!.kind, pointers: ['/a'], value: { value: 2 } });
    }
  });

  it('should name a number that the kernel is given, and take the name back where the roots compute it too', () => {
    const tracer = createScalarTracer();
    const { w } = tracer.parameters({ w: 10 });
    const half = scalarRuntime.div(w, 3) as Scalar;
    const placed = scalarRuntime.add(half, 1) as Scalar;
    const root = scalarRuntime.mul(placed, 7) as Scalar;
    const { names, program } = tracer.compile({ roots: [root], given: [placed] });
    expect(names).toEqual([{ name: 'given', reg: expect.any(Number) }]);
    expect(scalarOps[program.ops[names[0]!.name === 'given' ? names[0]!.reg : -1]!]).toBe('add');
    expect(tracer.compile({ roots: [root, half], given: [placed, half] }).names).toHaveLength(2);
    // The way to a second root goes through the number: there it is rounded by the program.
    expect(tracer.compile({ roots: [root, half], given: [half] }).names).toEqual([
      { name: 'given', reg: expect.any(Number) },
    ]);
    // What changes nothing computes nothing.
    const same = scalarRuntime.mul(1, placed) as Scalar;
    expect(tracer.compile({ roots: [same], given: [placed] }).names).toHaveLength(1);
    expect(tracer.compile({ roots: [root] }).names).toEqual([]);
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

/** Functions of `Math` a program has no instruction for: `compile` writes them with others, which round otherwise. */
const rewrittenFunctions: ReadonlyArray<readonly [string, number]> = [
  ['hypot', 1],
  ['hypot', 2],
  ['hypot', 3],
  ['cbrt', 1],
  ['log2', 1],
  ['log10', 1],
  ['log1p', 1],
  ['expm1', 1],
  ['sinh', 1],
  ['cosh', 1],
  ['tanh', 1],
  ['asinh', 1],
  ['acosh', 1],
  ['atanh', 1],
];
type ScriptValue = Readonly<{ value: unknown; label: string }>;
/** A script value over a parameter: a constant expression of it, or a function of one, or of two of them. */
const scriptExpression = fc
  .tuple(
    valueExpression,
    valueExpression,
    valueExpression,
    fc.option(fc.constantFrom(...rewrittenFunctions), { freq: 2, nil: undefined }),
  )
  .map(([a, b, c, rewritten]) => (parameters: Readonly<Record<string, unknown>>): ScriptValue => {
    const operands = [a, b, c].map((expression) => evaluateTraced(expression, parameters));
    if (rewritten === undefined) {
      return { value: operands[0], label: 'instructions' };
    }
    const [name, count] = rewritten;
    const apply = scalarRuntime.math[name] as (...values: unknown[]) => unknown;
    return { value: scalarRuntime.add(apply(...operands.slice(0, count)), operands[2]), label: name };
  });
/** A number some units in the last place away. */
const nudged = (value: number, steps: number): number => {
  if (!Number.isFinite(value) || value === 0) {
    return value + steps * Number.MIN_VALUE;
  }
  return value + steps * 2 ** (Math.floor(Math.log2(Math.abs(value))) - 52);
};
const comparisons = {
  lt: (a: number, b: number): boolean => a < b,
  le: (a: number, b: number): boolean => a <= b,
  gt: (a: number, b: number): boolean => a > b,
  ge: (a: number, b: number): boolean => a >= b,
} as const;

describe('a script guard near equality', () => {
  it('never holds where the script takes the other branch', () => {
    let held = 0;
    fc.assert(
      fc.property(
        scriptExpression,
        fc.constantFrom('lt', 'le', 'gt', 'ge'),
        finiteSlots,
        fc.integer({ min: -3, max: 3 }),
        fc.array(fc.tuple(fc.integer({ min: 0, max: 2 }), fc.integer({ min: -4, max: 4 })), { maxLength: 6 }),
        // oxlint-disable-next-line max-params -- the test, the point, the limit beside it and the points around it.
        (script, name, base, steps, moves) => {
          const at = (slots: readonly number[]): Record<string, number> => ({
            s0: slots[0]!,
            s1: slots[1]!,
            s2: slots[2]!,
          });
          const plainValue = (slots: readonly number[]): number => script(at(slots)).value as number;
          // A limit within a few units in the last place of the value at the base.
          const limit = nudged(plainValue(base), steps);
          const tracer = createScalarTracer();
          const { value } = script(tracer.parameters(at(base)));
          if (!isScalar(value)) {
            return;
          }
          const outcome = scalarRuntime[name](value, limit);
          expect(outcome).toBe(comparisons[name](plainValue(base), limit));
          const { program, slots, guards } = tracer.compile({ roots: [], guards: true });
          const structural = tracer.report().parameters.some(({ reasons }) => reasons.includes('rounding'));
          expect(guards.length === 1 || structural).toBe(true);
          for (const [slot, by] of [[0, 0] as const, ...moves]) {
            const moved = base.map((item, index) => (index === slot ? nudged(item, by) : item));
            const registers = evaluateScalarProgram(
              program,
              slots.map((pointer) => moved[Number(pointer.slice(2))]!),
            );
            // A value the parameters do not all reach is compared where only its own moved.
            const reached = base.map((item, index) => (slots.includes(`/s${String(index)}`) ? moved[index]! : item));
            for (const { reg } of guards) {
              if (registers[reg]! > 0) {
                held += 1;
                expect(comparisons[name](plainValue(reached), limit)).toBe(outcome);
              }
            }
          }
        },
      ),
      { numRuns: 3000 },
    );
    expect(held).toBeGreaterThan(500);
  });

  it('makes the parameters of a rewritten function structural, and only in a test', () => {
    const tracer = createScalarTracer();
    const { a, b, c } = tracer.parameters({ a: 35, b: 120, c: 3 });
    const hypot = scalarRuntime.math['hypot'] as (...values: unknown[]) => unknown;
    const length = hypot(a, b);
    // JavaScript gives 125 and a last bit here, and `sqrt(35² + 120²)` 125.
    expect(scalarRuntime.gt(length, 125)).toBe(true);
    expect(scalarRuntime.gt(c, 1)).toBe(true);
    tracer.resolve(hypot(c, 4));
    expect(reasonsOf(tracer.report().parameters)).toEqual({ '/a': ['rounding'], '/b': ['rounding'], '/c': [] });
  });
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
