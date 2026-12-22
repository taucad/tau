/**
 * The boundary of a traced run: code the rewrite did not write (built-ins, libraries, evaluated source) sees a scalar as an
 * object, so whatever it decides from one must leave a test or an escape behind. Every script below answers differently at
 * `a = 30` than at the base; none may leave `/a` with neither a reason nor a guard.
 */
import { describe, expect, it } from 'vitest';
import { compileBoth } from '#rewrite/trace.test-support.js';
import { createScalarTracer } from '#tracer/tracer.js';
import type { ScalarTraceReport } from '#tracer/tracer.js';

const base: Readonly<Record<string, unknown>> = { a: 25, b: 7 };

const run = (source: string, parameters = base) => {
  const { original, traced, rewrite } = compileBoth(source);
  const tracer = createScalarTracer({ sites: rewrite.sites });
  const result = tracer.resolve(traced(tracer.parameters(structuredClone(parameters))));
  for (const gap of rewrite.gaps.filter(({ leaks }) => leaks)) {
    tracer.leak(gap.construct);
  }
  return { expected: original(structuredClone(parameters)), original, result, report: tracer.report() };
};
const reasonsOf = (report: ScalarTraceReport, pointer = '/a') =>
  report.parameters.find((parameter) => parameter.pointer === pointer)!.reasons;
const body = (expression: string): string => `function f(p) { return (${expression}) ? 1 : 2; }`;

const hidden: ReadonlyArray<readonly [name: string, source: string]> = [
  ['includes', body('[30].includes(p.a)')],
  ['includes over scalars', body('[p.a, p.b].includes(30)')],
  ['indexOf', body('[1, 30].indexOf(p.a) > 0')],
  ['lastIndexOf', body('[30, p.a].lastIndexOf(30) === 0')],
  ['includes by call', body('Array.prototype.includes.call([30], p.a)')],
  ['includes by apply', body('[].includes.apply([30], [p.a])')],
  ['includes by bind', body('[].includes.bind([30])(p.a)')],
  ['includes bound with its argument', body('[].includes.bind([30], p.a)()')],
  ['includes by Reflect.apply', body('Reflect.apply([].includes, [30], [p.a])')],
  ['includes by a computed name', body("[30]['inc' + 'ludes'](p.a)")],
  ['includes by an alias', body('((g) => [p.a].some(g, [30]))([].includes)')],
  ['includes in an optional chain', body('p.none?.list.includes(p.a) ?? [[30]][0]?.includes?.(p.a)')],
  ['values of the parameters', body('Object.values(p).includes(30)')],
  ['Set.has', body('new Set([30]).has(p.a)')],
  ['Set size', body('new Set([30, p.a]).size === 1')],
  ['Set from an iterator', body('new Set([30, p.a].values()).size === 1')],
  ['Set add', body('(() => { const s = new Set(); s.add(30); s.add(p.a); return s.size === 1; })()')],
  [
    'a class over Set',
    'class S extends Set { constructor(v) { super(v); } } function f(p) { return new S([30, p.a]).size; }',
  ],
  ['Reflect.construct', body('Reflect.construct(Set, [[30, p.a]]).size === 1')],
  ['Map.get', body('new Map([[30, 1]]).get(p.a)')],
  ['Map key', body('new Map([[p.a, 1]]).has(30)')],
  ['Map set', body('new Map().set(p.a, 1).has(30)')],
  ['Map.groupBy', body('Map.groupBy([1], () => p.a).has(30)')],
  ['Object.is', body('Object.is(p.a, 30)')],
  ['Number.isInteger by an alias', 'const { isInteger: g } = Number; function f(p) { return g(p.a / 4); }'],
  ['Array of a length', 'function f(p) { return new Array(p.a).length; }'],
  ['switch on a constant', 'function f(p) { switch (30) { case p.a: return 1; default: return 2; } }'],
  ['a property key', body('({ 30: 1 })[p.a]')],
  ['in', body('p.a in { 30: 1 }')],
  ['an array index', 'function f(p) { return Array.from({ length: 40 }, (_, i) => i)[p.a]; }'],
  ['JSON', body("JSON.stringify(p).includes(':30')")],
  ['JSON replacer', body("JSON.stringify([1], (k, v) => (k === '0' ? p.a : v)) === '[30]'")],
  ['string conversion', body("String(p.a) === '30'")],
  ['structuredClone', body('structuredClone({ v: p.a }).v === 30')],
  ['new Function', body("new Function('x', 'return x === 30')(p.a)")],
  ['indirect eval', body("(0, eval)('(x) => x === 30')(p.a)")],
  ['direct eval', body("eval('(x) => x === 30')(p.a)")],
  ['logical assignment', 'function f(p) { let v = p.a - 30; v ||= 9; return v === 9 ? 1 : 2; }'],
  ['logical assignment to a call', 'function f(p) { const o = { v: p.a - 30 }; (() => o)().v ||= 9; return o.v; }'],
  ['filter(Boolean)', 'function f(p) { return [p.a - 30].filter(Boolean).length; }'],
  ['a predicate that returns a scalar', "function f(p) { return [1]['filter'](() => p.a - 30).length; }"],
  ['a flag that is not a number', body('Number.isNaN(Math.sqrt(29 - p.a) * 0 + 1) !== true')],
  ['NaN by self comparison', 'function f(p) { const v = Math.log(26 - p.a); return v !== v ? 1 : 2; }'],
];

describe('a scalar outside rewritten code', () => {
  it.each(hidden)('should leave a reason or a guard: %s', (_name, source) => {
    const { expected, result, report } = run(source);
    expect(result).toEqual(expected);
    const parameter = report.parameters.find(({ pointer }) => pointer === '/a')!;
    expect(parameter.reached).toBe(true);
    expect(parameter.reasons.length + parameter.guards).toBeGreaterThan(0);
  });

  it('should name the built-in and the site', () => {
    const { report } = run(body('[30].includes(p.a)'));
    expect(report.escapes).toMatchObject([{ category: 'built-in', detail: 'includes', pointers: ['/a'], site: 0 }]);
  });

  it.each([
    [
      'moving values',
      'function f(p) { const v = [p.b]; v.push(p.a, 1); return [...v.map((x) => x * 2).reverse(), ...v.slice(1).concat([p.a]), ...v.flat()]; }',
    ],
    [
      'maps of values',
      "function f(p) { const m = new Map([['w', p.a]]); m.set('h', p.b); return [...m.values(), m.get('w')]; }",
    ],
    ['records', 'function f(p) { return Object.fromEntries(Object.entries({ ...p }).map(([k, v]) => [k, v * 2])); }'],
    [
      'a search for something else',
      "function f(p) { const o = { v: p.a }; return [[o].includes(o), ['a', p.a].includes('b'), p.a]; }",
    ],
    [
      'reduction, spread and Math',
      'function f(p) { return [[p.a, p.b].reduce((s, x) => s + x, 0), Math.max(...[p.a, p.b]), Math.hypot.apply(null, [p.a, p.b])]; }',
    ],
    [
      'functions of the script',
      'function f(p) { const g = function (x) { return this.k * x; }; return [g.call({ k: 2 }, p.a), g.bind({ k: 3 })(p.a), g.apply({ k: p.b }, [1])]; }',
    ],
    [
      'classes and chains',
      'function f(p) { class A { #k = 2; constructor(v) { this.v = v; } #m(x) { return x * this.#k; } n() { return this.#m(this.v); } } class B extends A { constructor(v) { super(v + 1); } n() { return super.n() + 1; } } const o = { b: new B(p.a) }; return [o?.b.n(), o.c?.n(p.a), o.b?.n?.(), o.b.z?.(p.a)]; }',
    ],
    ['a sort by difference', 'function f(p) { return [p.a, p.b].toSorted((x, y) => (x < y ? -1 : 1)); }'],
  ])('should keep a parameter live: %s', (_name, source) => {
    const { expected, result, report } = run(source);
    expect(result).toEqual(expected);
    expect([reasonsOf(report), reasonsOf(report, '/b')]).toEqual([
      [],
      source.includes('p.b') || source.includes('...p') ? [] : ['unused-at-base'],
    ]);
  });

  it('should show scripts a number without fields', () => {
    const { expected, result, report } = run(
      'function f(p) { const { value } = p.a; const pick = (x) => x.value ?? x; return [value, pick(p.a), Object.keys(p.a), { ...p.a }, p.a instanceof Object, p.a.constructor === Number]; }',
    );
    expect(result).toEqual(expected);
    expect(reasonsOf(report)).toEqual([]);
  });

  it('should print a scalar to the console without an escape', () => {
    expect(reasonsOf(run('function f(p) { console.debug("w", p.a); return p.a; }').report)).toEqual([]);
  });

  it('should make every parameter structural after a leak', () => {
    const tracer = createScalarTracer();
    tracer.resolve(tracer.parameters({ a: 1, b: 2 }));
    tracer.leak('with statement');
    expect(tracer.report().parameters.map(({ reasons }) => reasons)).toEqual([['escape'], ['escape']]);
  });
});
