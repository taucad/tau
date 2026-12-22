import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluateScalarProgram } from '#evaluate.js';
import { evaluateDirectly, interestingDouble } from '#expression.test-support.js';
import type { Expression } from '#expression.test-support.js';
import { scalarOpArity } from '#instruction.js';
import type { ScalarRegisterOp } from '#instruction.js';
import { compileBoth } from '#rewrite/trace.test-support.js';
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

describe('traced runs of rewritten source', () => {
  const run = (source: string, parameters: Record<string, unknown>) => {
    const { original, traced, rewrite } = compileBoth(source);
    const tracer = createScalarTracer({ sites: rewrite.sites });
    const expected = original(structuredClone(parameters));
    const result = tracer.resolve(traced(tracer.parameters(structuredClone(parameters))));
    return { expected, result, report: tracer.report(), tracer, rewrite };
  };

  it.each([
    [
      'arithmetic and Math',
      'function f(p) { return [p.a * 2 + p.b / 3 - p.a % 4, p.a ** 2, Math.sqrt(p.b), Math.atan2(-p.a, p.b), Math.max(p.a, p.b, 1)]; }',
    ],
    [
      'compound assignment and increments',
      'function f(p) { let s = p.a; s += p.b; s *= 2; s -= 1; s /= 3; let i = p.a; i++; ++i; const j = i--; return [s, i, j]; }',
    ],
    [
      'branches, ternaries and logical operands',
      'function f(p) { let r = 0; if (p.a > 2) r += p.a; else r -= p.b; const q = p.b ? p.a : 0; return [r, q, p.c || p.a, p.a && p.b, !p.c]; }',
    ],
    [
      'loops over a count',
      'function f(p) { const out = []; for (let i = 0; i < p.n; i++) out.push(i * p.a); let k = 0; while (k < p.n) k++; return [out, k]; }',
    ],
    [
      'arrays, closures and predicates',
      'function f(p) { const xs = [p.a, p.b, 7]; return [xs.map((x) => x * 2), xs.filter((x) => x > 2), xs.some((x) => x === p.b), xs.reduce((s, x) => s + x, 0)]; }',
    ],
    [
      'switch, typeof, equality and rounding',
      'function f(p) { let m; switch (p.n) { case 3: m = "three"; break; default: m = "other"; } return [m, typeof p.a, p.a === 3, Math.floor(p.b), Number.isInteger(p.n), Math.sign(p.a)]; }',
    ],
    [
      'strings and coercion',
      `function f(p) { return [\`w=\${p.a}\`, "x" + p.b, String(p.a), p.a.toFixed(2), JSON.stringify({ a: p.a }), Number(p.b)]; }`,
    ],
    [
      'destructuring, defaults, classes and computed keys',
      'function f(p) { const { a, b = 1 } = p; class K { constructor(x) { this.x = x * 2; } get y() { return this.x + 1; } } const o = [10, 20, 30]; return [new K(a).y, b, o[p.n - 2], { [p.n]: 1 }]; }',
    ],
    ['bitwise operators', 'function f(p) { return [p.n | 0, p.n << 1, ~p.n, p.n ^ 1]; }'],
  ])('should reproduce the untraced result: %s', (_name, source) => {
    const { expected, result } = run(source, { a: 3, b: 2.5, c: 0, n: 3 });
    expect(result).toEqual(expected);
  });

  it('should give each parameter the reasons X1 reported', () => {
    const { report } = run(
      `function f(p) {
         let total = 0;
         for (let i = 0; i < p.count; i++) total += p.width;
         if (p.height > 10) total += p.height;
         const label = "n=" + p.name;
         const mode = p.mode === 2 ? 1 : 0;
         const teeth = Math.round(p.teeth);
         return [total, label, mode, teeth, p.depth.toFixed(1), p.flag];
       }`,
      {
        count: 3,
        width: 4,
        height: 12,
        name: 'a',
        mode: 2,
        teeth: 7.4,
        depth: 1,
        flag: true,
        spare: 9,
      },
    );
    expect(reasonsOf(report.parameters)).toEqual({
      '/count': ['count'],
      '/width': [],
      '/height': [],
      '/name': ['text'],
      '/mode': ['equality'],
      '/teeth': ['rounding'],
      '/depth': ['escape'],
      '/flag': ['toggle'],
      '/spare': ['unused-at-base'],
    });
    expect(report.parameters.find((parameter) => parameter.pointer === '/height')?.guards).toBe(1);
    expect(report.escapes).toMatchObject([{ category: 'string', detail: 'toFixed', count: 1, pointers: ['/depth'] }]);
  });

  it('should keep a falsy truthiness test structural and a truthy one live', () => {
    const { report } = run('function f(p) { return [p.a ? 1 : 2, p.b ? 1 : 2, p.a + p.b]; }', { a: 0, b: 2 });
    expect(reasonsOf(report.parameters)).toEqual({
      '/a': ['equality'],
      '/b': [],
    });
  });

  it('should mark scalars passed to another library as escapes', () => {
    const library = scalarRuntime.foreign(
      { scale: (value: number) => value * 2, make: () => ({ same: (value: unknown) => value === 3 }) },
      'some-library',
    );
    const tracer = createScalarTracer();
    const { a } = tracer.parameters({ a: 3 });
    expect(scalarRuntime.method(library, 'scale', [a])).toBe(6);
    expect(scalarRuntime.method(scalarRuntime.method(library, 'make', []), 'same', [a])).toBe(true);
    expect(tracer.report().escapes).toMatchObject([
      {
        category: 'library',
        detail: 'some-library.scale',
        count: 1,
        pointers: ['/a'],
      },
      { category: 'library', detail: 'some-library.make.same' },
    ]);
  });
});

/** JavaScript source of an expression over `p.s0 … p.sN`, without `sel` and `floor` (they are tests, not values). */
const sourceOf = (expression: Expression): string => {
  const literal = (value: number): string => {
    if (Object.is(value, -0)) {
      return '(-0)';
    }
    return Number.isNaN(value) ? 'NaN' : `(${String(value)})`;
  };
  if (expression.kind === 'slot') {
    return `p.s${String(expression.index)}`;
  }
  if (expression.kind === 'constant') {
    return literal(expression.value);
  }
  const [a = '', b = ''] = expression.operands.map((operand) => sourceOf(operand));
  const infix: Partial<Record<ScalarRegisterOp, string>> = {
    add: '+',
    sub: '-',
    mul: '*',
    div: '/',
    mod: '%',
    pow: '**',
  };
  const operator = infix[expression.op];
  if (operator) {
    return `((${a}) ${operator} (${b}))`;
  }
  if (expression.op === 'neg') {
    return `(-(${a}))`;
  }
  return `Math.${expression.op}(${scalarOpArity[expression.op] === 2 ? `${a}, ${b}` : a})`;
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

describe('rewrite, trace and compile end to end', () => {
  it('should evaluate a traced program equal to direct JavaScript at the base and at a moved point', () => {
    fc.assert(
      fc.property(valueExpression, finiteSlots, finiteSlots, (expression, base, moved) => {
        const { traced } = compileBoth(`function f(p) { return ${sourceOf(expression)}; }`);
        const tracer = createScalarTracer();
        const parameters = tracer.parameters({
          s0: base[0],
          s1: base[1],
          s2: base[2],
        });
        const value = traced(parameters) as Scalar | number;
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
