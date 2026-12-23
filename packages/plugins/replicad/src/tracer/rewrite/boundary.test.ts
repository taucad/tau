/**
 * The boundary of a traced run: code the rewrite did not write (built-ins, libraries, evaluated source) sees a scalar as an
 * object, so whatever it decides from one must leave a test or an escape behind. Every script below answers differently at
 * `a = 30` than at the base; none may leave `/a` with neither a reason nor a guard.
 */
import { describe, expect, it } from 'vitest';
import { compileBoth, traceScript } from '#tracer/rewrite/script.test-utils.js';
import {
  createScalarTracer,
  observeScalarLeaks,
  scalarRuntime,
  scalarRuntimeKernelModules,
} from '@taucad/scalar-core/tracer';
import type { ScalarTraceReport } from '@taucad/scalar-core/tracer';

const base: Readonly<Record<string, unknown>> = { a: 25, b: 7 };

const run = (source: string, parameters = base) => {
  const { original } = compileBoth(source);
  return { expected: original(structuredClone(parameters)), original, ...traceScript(source, parameters) };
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
  ['Number.isInteger by an alias', 'const { isInteger: g } = Number; function f(p) { return g(p.a / 6); }'],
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
  [
    'an object that becomes a number',
    `class L { constructor(m) { this.m = m; } valueOf() { return this.m; } } function f(p) { return new L(p.a) > 28; }`,
  ],
  [
    'an object compared with a number',
    `class L { constructor(m) { this.m = m; } valueOf() { return this.m; } } function f(p) { return new L(p.a) == 30; }`,
  ],
  [
    'an object given to Number',
    `class L { constructor(m) { this.m = m; } valueOf() { return this.m; } } function f(p) { return Number(new L(p.a)) >= 30; }`,
  ],
  [
    'an object given to Math',
    `class L { constructor(m) { this.m = m; } valueOf() { return this.m; } } function f(p) { return Math.max(new L(p.a), 1) >= 30; }`,
  ],
  ['arguments searched', `function g() { return [].includes.call(arguments, 30); } function f(p) { return g(p.a); }`],
  [
    'Symbol.hasInstance',
    `const T = { [Symbol.hasInstance](v) { return v === 30; } }; function f(p) { return p.a instanceof T; }`,
  ],
  [
    'toJSON over a private field',
    `class S { #w; constructor(w) { this.#w = w; } toJSON() { return this.#w; } } function f(p) { return JSON.stringify(new S(p.a)) === '30'; }`,
  ],
  [
    'a member set by Reflect',
    `function f(p) { const o = { v: p.b }; Reflect.set(o, 'on', true); return o.on && p.a >= 30; }`,
  ],
  [
    'another prototype',
    `function f(p) { const o = { v: p.b }; Object.setPrototypeOf(o, { on: true }); return o.on && p.a >= 30; }`,
  ],
  [
    'a key of a WeakMap',
    `function f(p) { const o = { v: p.b }, m = new WeakMap(); m.set(o, true); return m.get(o) && p.a >= 30; }`,
  ],
  [
    'a flag of a property',
    `function f(p) { return Object.keys(Object.defineProperty({}, 'x', { value: 1, enumerable: p.a - 30 })).length; }`,
  ],
  [
    'the end of an iterator',
    `function f(p) { let n = 0; for (const _ of { [Symbol.iterator]: () => ({ next: () => ({ done: n > 0 || p.a - 30, value: n++ }) }) }) {} return n; }`,
  ],
  [
    'an iterator by class',
    `class I extends Iterator { n = 0; constructor(a) { super(); this.a = a; } next() { return { done: this.n++ > 2 || this.a - 30 }; } } function f(p) { return [...new I(p.a)].length; }`,
  ],
  [
    'a proxy',
    `function f(p) { return new Proxy({}, { has: () => p.a - 30 }).x === undefined && 'x' in new Proxy({}, { has: () => p.a - 30 }); }`,
  ],
  [
    'a getter on every number',
    `function f(p) { Object.defineProperty(Number.prototype, 'isBig', { get() { return this >= 30; }, configurable: true }); try { return p.a.isBig; } finally { delete Number.prototype.isBig; } }`,
  ],
  [
    'the arguments of a class over a built-in',
    `class S extends Set {} function f(p) { return new S([30, p.a]).size; }`,
  ],
  ['NaN by self comparison', 'function f(p) { const v = Math.log(26 - p.a); return v !== v ? 1 : 2; }'],
];

describe('a scalar outside rewritten code', () => {
  it.each(hidden)('should leave a reason or a guard: %s', (_name, source) => {
    const { expected, original, result, report, leaks } = run(source);
    expect(original({ ...base, a: 30 })).not.toEqual(expected);
    if (leaks.length === 0) {
      expect(result).toEqual(expected);
    }
    const parameter = report.parameters.find(({ pointer }) => pointer === '/a')!;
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

  it.each([
    ['another library', () => scalarRuntime.foreign({}, 'some-library'), 'some-library is imported'],
    [
      'a member of an object the script did not make',
      () => scalarRuntime.set(new Date(), 'x', {}),
      'is written to one',
    ],
    ['a scalar in a frozen object', (a: unknown) => scalarRuntime.str(Object.freeze([a])), 'more than plain data'],
    [
      'more than it may walk',
      () => scalarRuntime.call(structuredClone, [Array.from({ length: 300_000 }, () => 0)]),
      'more than plain data',
    ],
  ])('should tell of %s', (_name, act, expected) => {
    const leaks: string[] = [];
    const stop = observeScalarLeaks((detail) => leaks.push(detail));
    act(createScalarTracer().parameters({ a: 1 }).a);
    stop();
    expect(leaks.join(', ')).toContain(expected);
  });

  it('should give another library numbers, also past an object it cannot read', () => {
    class Shape {
      public get kept() {
        return 1;
      }
    }
    const kinds = (...values: unknown[]): string[] => values.map((value) => typeof value);
    const library = { decorate: (_: unknown, { depth }: { depth: unknown }) => kinds(depth, _) };
    const stop = observeScalarLeaks(() => undefined);
    scalarRuntime.foreign(library, 'decorations');
    const { a } = createScalarTracer().parameters({ a: 1 });
    expect(scalarRuntime.method(scalarRuntime.ref(library, 'decorate'), [new Shape(), { depth: a }])).toEqual([
      'number',
      'object',
    ]);
    stop();
  });

  it("should keep a scalar out of what is not the script's, as an escape", () => {
    const tracer = createScalarTracer();
    const { a } = tracer.parameters({ a: 1 });
    class Shape {
      public depth: unknown;
    }
    scalarRuntimeKernelModules.add('kernel');
    // eslint-disable-next-line @typescript-eslint/naming-convention -- a class of a library.
    scalarRuntime.foreign({ Shape }, 'kernel');
    const shape = new Shape();
    scalarRuntime.set(shape, 'depth', a);
    expect(shape.depth).toBe(1);
    expect(reasonsOf(tracer.report())).toEqual(['escape']);
  });

  it('should make every parameter structural after a leak', () => {
    const tracer = createScalarTracer();
    tracer.resolve(tracer.parameters({ a: 1, b: 2 }));
    tracer.leak('with statement');
    expect(tracer.report().parameters.map(({ reasons }) => reasons)).toEqual([['escape'], ['escape']]);
  });
});
