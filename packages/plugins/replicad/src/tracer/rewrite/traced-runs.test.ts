import { describe, expect, it } from 'vitest';
import { compileBoth } from '#tracer/rewrite/script.test-utils.js';
import { createScalarTracer } from '@taucad/scalar-core/tracer';
import type { ScalarTraceParameter } from '@taucad/scalar-core/tracer';

const reasonsOf = (parameters: readonly ScalarTraceParameter[]): Record<string, readonly string[]> =>
  Object.fromEntries(parameters.map((parameter) => [parameter.pointer, parameter.reasons]));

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
    expect(report.escapes).toMatchObject([{ category: 'built-in', detail: 'toFixed', count: 1, pointers: ['/depth'] }]);
  });

  it('should keep a falsy truthiness test structural and a truthy one live', () => {
    const { report } = run('function f(p) { return [p.a ? 1 : 2, p.b ? 1 : 2, p.a + p.b]; }', { a: 0, b: 2 });
    expect(reasonsOf(report.parameters)).toEqual({
      '/a': ['equality'],
      '/b': [],
    });
  });
});
