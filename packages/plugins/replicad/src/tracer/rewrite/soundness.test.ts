/**
 * What the boundary promises, tried rather than listed: when nothing leaked, a parameter with no reason whose guards
 * hold at another value gives, from the trace at the base, what the script gives there. Every function of the language's
 * own library is called with a scalar in every position a script can put one, and generated scripts test it every way the
 * language has.
 */
/* oxlint-disable eslint/no-template-curly-in-string -- the strings are scripts. */
/* oxlint-disable typescript/no-restricted-types -- what a script can hold: any object, and the end of a prototype chain. */
import { runInThisContext } from 'node:vm';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluateScalarProgram } from '@taucad/scalar-core';
import { parseAst } from 'rolldown/parseAst';
import { rewriteScalarSource } from '#tracer/rewrite/scalar-rewrite.js';
import { scriptExpression } from '#tracer/rewrite/script-generator.test-utils.js';
import { compileBoth } from '#tracer/rewrite/script.test-utils.js';
import { createScalarTracer, isScalar, observeScalarLeaks } from '@taucad/scalar-core/tracer';
import type { Scalar } from '@taucad/scalar-core/tracer';

const base = 25;
const moved = 30;

/** Everything a script could read of a value, with scalars through `number`. */
const show = (value: unknown, number: (scalar: Scalar) => number, depth = 0): string => {
  if (isScalar(value)) {
    return String(number(value));
  }
  if (typeof value === 'function') {
    return 'function';
  }
  if (typeof value !== 'object' || value === null || depth > 4) {
    return typeof value === 'object' ? 'object' : `${typeof value} ${String(value as string)}`.replace(/^number /u, '');
  }
  const inner = (item: unknown): string => show(item, number, depth + 1);
  const held = Object.entries(Object.getOwnPropertyDescriptors(value)).map(
    ([key, { value: item, enumerable }]) => `${key}${enumerable ? '' : '!'}: ${key === 'stack' ? '' : inner(item)}`,
  );
  const items = value instanceof Map || value instanceof Set ? [...value].map((item) => inner(item)) : [];
  const text =
    value instanceof Date || value instanceof RegExp || ArrayBuffer.isView(value)
      ? String(value as unknown as string)
      : '';
  return `${text}{${[...held, ...items].join(', ')}}`;
};

const attempt = (run: () => unknown, number: (scalar: Scalar) => number = () => Number.NaN): string => {
  let value: unknown;
  try {
    value = run();
  } catch (error) {
    return `throws ${String((error as Error | undefined)?.constructor.name)}`;
  }
  try {
    return show(value, number);
  } catch {
    return 'an object nothing can read';
  }
};

/**
 * Whether the trace at the base may stand for the script at `moved`, and what it says there.
 * `undefined`: the parameter is structural, a guard fails there, or the trace threw and so is refused.
 */
const predict = (traced: (p: unknown) => unknown, extra: object, leaks = false): string | undefined => {
  if (leaks) {
    return undefined;
  }
  const tracer = createScalarTracer();
  const stop = observeScalarLeaks((detail) => {
    tracer.leak(detail);
  });
  let value: unknown;
  try {
    value = traced({ ...tracer.parameters({ a: base }), ...extra });
  } catch {
    return undefined;
  } finally {
    stop();
  }
  const live = (): boolean => {
    const { reasons } = tracer.report().parameters[0]!;
    return reasons.length === 0 || reasons.includes('unused-at-base');
  };
  if (!live()) {
    return undefined;
  }
  const guards = tracer.compile({ roots: [], guards: true });
  const registers = evaluateScalarProgram(
    guards.program,
    guards.slots.map(() => moved),
  );
  if (guards.guards.some(({ reg }) => !(registers[reg]! > 0))) {
    return undefined;
  }
  return attempt(
    () => value,
    (scalar) => {
      const { program, registers: roots, slots } = tracer.compile({ roots: [scalar] });
      return evaluateScalarProgram(
        program,
        slots.map(() => moved),
      )[roots[0]!]!;
    },
  );
};

/** The values a script can hand to a function, each holding `v`, or what `v` is compared with. */
const shapes = `
  class Length { constructor(m) { this.m = m; } valueOf() { return this.m; } toString() { return String(this.m); } }
  class Hidden { #m; constructor(m) { this.#m = m; } toJSON() { return this.#m; } get length() { return this.#m; } valueOf() { return this.#m; } }
  const shapes = (v) => [
    undefined, v, 30, 1, '30', 'a30b', [v], [30], [30, v], [v, 7, 30], [[v, 1], [30, 2]], [[30, 1]], { a: v }, { 30: 1 },
    { length: v }, { value: v, enumerable: v > 0 }, { 0: v, 1: 30, length: 2 }, () => v, (x) => x === v, (x) => v - 30, (x, y) => ({ a: v }),
    new Length(v), new Hidden(v), new Map([['a', v]]), new Map([[30, 1]]), new Set([30]), (function () { return arguments; })(v, 30),
    [v].values(), /30/g, new Date(30), new Float64Array([30]), (function* () { yield v; })(), Object.freeze({ a: v }), Object.freeze([v]), null,
  ];
  const f = (p) => {
    const all = shapes(p.a), self = all[p.i], first = all[p.j], second = all[p.k];
    const result = p.make ? new p.fn(first, second) : p.fn.call(self, first, second);
    const drained = typeof result?.next === 'function' ? [...result] : result;
    return [drained, self instanceof Hidden ? 0 : self, first instanceof Hidden ? 0 : first];
  };
`;

/** Every function the language itself defines. What waits, prints, needs a host or keeps a state of its own (`RegExp.$1`) is not among them. */
const languageFunctions = (): ReadonlyArray<readonly [name: string, fn: (...values: unknown[]) => unknown]> => {
  const names =
    'Array ArrayBuffer BigInt Boolean DataView Date Error Float64Array Function Int8Array JSON Map Math Number Object Promise Proxy Reflect RegExp Set String Symbol TypeError WeakMap WeakRef WeakSet Iterator eval isFinite isNaN parseFloat parseInt encodeURIComponent escape structuredClone'.split(
      ' ',
    );
  const found = new Map<unknown, string>();
  const collect = (holder: object | undefined | null, path: string): void => {
    for (const [key, held] of Object.entries(Object.getOwnPropertyDescriptors(holder ?? {}))) {
      for (const item of [held.value, held.get, held.set] as unknown[]) {
        if (typeof item === 'function' && !found.has(item)) {
          found.set(item, `${path}.${key}`);
        }
      }
    }
  };
  for (const name of names) {
    const value = (globalThis as Record<string, unknown>)[name] as { prototype?: object } | undefined;
    if (typeof value === 'function') {
      found.set(value, name);
    }
    collect(value, name);
    collect(value?.prototype, `${name}.prototype`);
  }
  // oxlint-disable-next-line eslint/no-empty-function -- made for its prototype.
  for (const iterator of [[].values(), new Map().keys(), (function* () {})(), new Float64Array()]) {
    collect(Object.getPrototypeOf(iterator) as object, 'iterator');
    collect(Object.getPrototypeOf(Object.getPrototypeOf(iterator)) as object, 'iterator');
  }
  return [...found]
    .map(([method, name]) => [name, method as (...values: unknown[]) => unknown] as const)
    .filter(
      ([name]) =>
        !/random|now|captureStackTrace|toLocale|repeat|Promise|ispose|Async|RegExp\.[^p]|pad(?:Start|End)/u.test(name),
    );
};

// A fifth of the combinations each time; `SCALAR_SOUNDNESS=1` tries them all, in two minutes.
describe('every function of the language', () => {
  const load = (code: string) =>
    runInThisContext(`(() => { "use strict"; ${code}; return [f, shapes(0).length]; })()`) as [
      (p: unknown) => unknown,
      number,
    ];
  const rewritten = rewriteScalarSource({
    code: shapes,
    path: 's.js',
    program: parseAst(shapes, { lang: 'js' }, 's.js'),
  });
  const [original, count] = load(shapes);
  const [traced] = load(rewritten.code);
  const range = Array.from({ length: count }, (_, index) => index);

  it.each(languageFunctions())(
    'should hide nothing it decides from a scalar: %s',
    (name, method) => {
      const wrong: string[] = [];
      let live = 0;
      const attemptAt = (extra: object): void => {
        const atMoved = attempt(() => original({ a: moved, ...extra }));
        const says = predict(traced, extra);
        live += says === undefined ? 0 : 1;
        // `Date` answers with the time: asked again, the script gives what a second that passed in between made of it.
        if (says !== undefined && says !== atMoved && says !== attempt(() => original({ a: moved, ...extra }))) {
          wrong.push(`${name} ${JSON.stringify(extra)}: ${says} for ${atMoved}`);
        }
      };
      for (const j of range) {
        for (const i of range) {
          if (!process.env['SCALAR_SOUNDNESS'] && (i + j) % 5 !== 0) {
            continue;
          }
          attemptAt({ fn: method, i, j, k: 0 });
          attemptAt({ fn: method, i: 9, j: i, k: j });
          attemptAt({ fn: method, i: 12, j: i, k: j });
        }
        if (method.prototype) {
          attemptAt({ fn: method, i: 0, j, k: 0, make: true });
        }
      }
      expect(wrong.slice(0, 5)).toEqual([]);
    },
    60_000,
  );
});

/** Ways to decide something from a value `#`, by what the language or its library offers. */
const decisions = [
  '#',
  '[30].includes(#)',
  '[#].includes(30)',
  'new Set([30]).has(#)',
  'new Map([[30, 1]]).get(#)',
  'Object.is(#, 30)',
  '[#, 30].indexOf(30)',
  'new Length(#) > 28',
  'new Length(#) == 30',
  "`${new Length(#)}` === '30'",
  "JSON.stringify([#]) === '[30]'",
  "JSON.stringify(new Hidden(#)) === '30'",
  '# instanceof { [Symbol.hasInstance]: (v) => v === 30 }',
  '(function () { return [].includes.call(arguments, 30); })(#)',
  'Reflect.apply([].includes, [30], [#])',
  '[1].filter(() => # - 30).length',
  '((n) => [...{ [Symbol.iterator]: () => ({ next: () => ({ done: n++ > 5 || # - 30 }) }) }].length)(0)',
  "Object.keys(Object.defineProperty({}, 'x', { value: 1, enumerable: # - 30 })).length",
  'new Proxy({}, { get: (_, k) => # === 30 }).x',
  '#.isBig',
  '((l) => { l.length = Math.abs(# % 50); return l.length > 28; })([])',
  '((m) => { m.set(o, #); return m.get(o) === 30; })(new WeakMap())',
  'Math.max(new Length(#), 1) > 28',
  '((w) => { Reflect.set(o, "w", w); return o.w > 28; })(#)',
  'switched(#)',
  '[#, 28].sort()[0] === 28',
  '[#, 28].sort((a, b) => a - b)[0] === 28',
  "'30'.includes(#)",
  'Array.from({ length: # % 50 }).length > 28',
  'new Array(Math.abs(Math.trunc(# % 50))).length > 28',
  '[[#], 30].flat().includes(30)',
  "eval('(v) => v === 30')(#)",
  'new Function("v", "return v === 30")(#)',
  'Number.isInteger(# / 6)',
  'Number(new Length(#)) > 28',
  '((t) => t`${#}`)((s, v) => v === 30)',
  '((t) => { t[0] = #; return t[0] === 30; })(new Float64Array(1))',
  'new (class extends Set {})([#, 30]).size',
  'new (class extends Array {})(Math.abs(Math.trunc(# % 50))).length > 28',
  '({ 30: 1 })[#]',
  '# in { 30: 1 }',
  'Object.values({ v: # })[0] > 28',
  '[#].at(0) >= 30',
];
const prelude = `
  class Length { constructor(m) { this.m = m; } valueOf() { return this.m; } toString() { return String(this.m); } }
  class Hidden { #m; constructor(m) { this.#m = m; } toJSON() { return this.#m; } }
  const switched = (v) => { switch (v) { case 30: return 1; default: return 2; } };
`;

describe('generated scripts', () => {
  // A getter on numbers, as a script might add one.
  // oxlint-disable-next-line eslint/no-extend-native -- the case is a script that does.
  Object.defineProperty(Number.prototype, 'isBig', {
    get(this: number) {
      return Number(this) > 28;
    },
    configurable: true,
  });

  it('should promise only what the script does at another value', () => {
    let promised = 0;
    let moving = 0;
    const statement = fc.oneof(
      scriptExpression.map((text) => `;${text};`),
      fc
        .tuple(fc.constantFrom(...decisions), scriptExpression, fc.constantFrom('x', 'y', 'o.n'))
        .map(
          ([decision, value, target]) =>
            `if (${decision.replaceAll('#', () => `(${value})`)}) ${target} = 1; else ${target} = p.a * 2;`,
        ),
      fc
        .tuple(fc.constantFrom(...decisions), fc.constantFrom('x', 'y'))
        .map(([decision, target]) => `${target} = [${decision.replaceAll('#', 'p.a')}, p.a];`),
    );
    fc.assert(
      fc.property(fc.array(statement, { minLength: 1, maxLength: 4 }), (statements) => {
        const source = `${prelude} function f(q) {
          const o = { n: 3, zero: 0, s: '5', list: [1, 2, 3], in: { n: 4, none: null, f: (...v) => v.length }, f(...v) { return typeof this === 'object' ? this : v[0]; } };
          const p = { a: q.a, b: 7, o, say: (v) => v };
          let x = 1, y = '5', k = { n: 1 }, l = [1, 2]; ${statements.join('\n')} return [x, y, o.n, o.w, k.n, l]; }`;
        const { original, traced, rewrite } = compileBoth(source);
        const says = predict(
          traced,
          {},
          rewrite.gaps.some(({ leaks }) => leaks),
        );
        if (says !== undefined) {
          const there = attempt(() => original({ a: moved }));
          promised += 1;
          moving += there === attempt(() => original({ a: base })) ? 0 : 1;
          expect(says).toBe(there);
        }
      }),
      { numRuns: 6000 },
    );
    // The property is not empty: many scripts keep the parameter live and move with it.
    expect(promised).toBeGreaterThan(300);
    expect(moving).toBeGreaterThan(100);
  }, 120_000);
});
