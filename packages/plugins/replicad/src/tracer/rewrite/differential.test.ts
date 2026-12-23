/**
 * The rewrite changes what a script records, never what it does. Original and rewritten source run on the same plain
 * parameters and must return the same, throw the same kind of error and touch the same members in the same order; the
 * scripts are the reviews' cases, by feature, and generated ones. `packages/plugins/replicad` does it for the examples.
 */
/* oxlint-disable eslint/no-template-curly-in-string -- the strings are scripts. */
/* oxlint-disable typescript/no-restricted-types -- what a script can hold: any object, and the end of a prototype chain. */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { scriptExpression } from '#tracer/rewrite/script-generator.test-utils.js';
import { compileBoth, traceScript } from '#tracer/rewrite/script.test-utils.js';

/** What a script did, up to a length: a generated one may ask without end. */
class Log extends Array<string> {
  public override push(...entries: string[]): number {
    if (this.length >= 5000) {
      throw new TypeError('The script does too much.');
    }
    return super.push(...entries);
  }
}

/** An object that logs every access to it, and to what it hands out. */
const logged = (log: string[], target: object, path: string): unknown =>
  new Proxy(target, {
    get(held, key) {
      log.push(`get ${path}.${String(key)}`);
      const value = Reflect.get(held, key) as unknown;
      return typeof value === 'object' && value !== null ? logged(log, value, `${path}.${String(key)}`) : value;
    },
    set(held, key, value) {
      log.push(`set ${path}.${String(key)} ${typeof value === 'object' ? 'object' : String(value as string)}`);
      return Reflect.set(held, key, value);
    },
    has(held, key) {
      log.push(`has ${path}.${String(key)}`);
      return Reflect.has(held, key);
    },
    deleteProperty(held, key) {
      log.push(`delete ${path}.${String(key)}`);
      return Reflect.deleteProperty(held, key);
    },
  });

const observe = async (script: (p: unknown) => unknown): Promise<unknown> => {
  const log = new Log();
  const say = (value: unknown): unknown => {
    log.push(`say ${typeof value === 'object' ? 'object' : String(value as string)}`);
    return value;
  };
  const o = logged(
    log,
    {
      n: 3,
      zero: 0,
      s: '5',
      list: [1, 2, 3],
      in: { n: 4, none: null, f: (...values: unknown[]) => values.length },
      f(this: unknown, ...values: unknown[]) {
        log.push(`f ${String(values.length)}`);
        return typeof this === 'object' ? this : values[0];
      },
    },
    'o',
  );
  try {
    const value = await script({ a: 25, b: 7, o, say });
    return { value: (JSON.stringify(value) as string | undefined) ?? String(value), log };
  } catch (error) {
    return { thrown: (error as Error).constructor.name, log };
  }
};

const f = (body: string): string => `function f(p) { ${body} }`;
const scripts: ReadonlyArray<readonly [name: string, source: string]> = [
  // Grouping: what a routed call starts from keeps its parentheses.
  ['a group by ??', f('const o = null, d = { s: [1, 2] }; return (o ?? d).s.map((x) => x * p.a);')],
  ['a group by ||', f('const o = { s: [9] }, d = { s: [1, 2] }; return (o || d).s.map((x) => x * p.a);')],
  ['a group by ?:', f('const o = { s: [9] }, d = { s: [1, 2] }; return (p.a > 1 ? d : o).s.map((x) => x + p.b);')],
  ['a group by ?: under a key', f("const o = { s: [9] }, d = { s: [1, 2] }; return (p.a > 1 ? d : o)['s'].at(0);")],
  ['a group by assignment', f('let o; return (o = { s: [1] }).s.map((x) => x + p.b);')],
  ['a group around a chain', f('const o = {}; return (o?.x ?? { s: { t: [3] } }).s.t.map((x) => x + p.b);')],
  ['a group before a chain', f('const o = null, d = { s: [1, 2] }; return (o ?? d).s?.map((x) => x * p.a);')],
  [
    'an object used as a key',
    f(
      "const k = { toString() { p.say('key'); return 'z'; } }, l = [1]; l[k] = (p.say('value'), p.o); l[k] = 2; return l.z;",
    ),
  ],
  ['a sequence', f('const d = { s: [1, 2] }; return (0, d).s.map((x) => x * p.a);')],
  ['an arrow', f('return (() => 1).name.concat("z");')],
  ['a function called in place', f('return (function () { return typeof this; })() + (() => p.a)();')],
  ['a new expression', f('return new Map([[1, { s: [p.a] }]]).get(1).s.map((x) => x * 2);')],
  ['a chain that a group ends', f('const o = null; return (o?.x).y.z(1);')],
  ['a call of a grouped chain', f('const o = { v: 2, m() { return this.v; } }; return (o?.m)();')],
  ['a call of a grouped chain that ended', f('const o = null; return (o?.m)(p.say(1));')],
  ['a number and a negative', f('return [(1).toFixed(p.b - 5), (-p.a).toFixed(1), (-p.a) ** 2];')],
  [
    'an awaited group',
    'async function f(p) { const q = Promise.resolve({ y: [5] }), o = { m: (v) => v }; return [(await q).y.at(0), o?.m(await p.a), (await o).m(await p.b)]; }',
  ],
  // Statements a line break ends.
  ['a chain after a line', 'function f(p) { const o = { g() { this.n = p.a } }\n const x = o\n o?.g()\n return x.n }'],
  ['a logical assignment after a line', 'function f(p) { let v = 0\n let y = p.a\n v ||= 9\n return y + v }'],
  [
    'a compound assignment after a line',
    'function f(p) { let v = 2\n let y = p.a\n v += 9\n p.o.n += v\n return y + v }',
  ],
  ['a chain after a call', 'function f(p) { const l = []\n l.push(p.a)\n l?.push(1)\n return l }'],
  ['typeof after a line', 'function f(p) { let y = p.a\n typeof y\n typeof p.o\n return y }'],
  ['increments after a line', 'function f(p) { let y = p.a, z = y\n ++y\n --p.o.n\n z++\n return [y, z] }'],
  [
    'operators against a keyword',
    f('switch (p.a) { case-1: return 0; default: { for (const x of[-p.a]) { p.say(x); } return-p.a } }'),
  ],
  ['a comment before an operand', f('return p.a /* one */ + // two\n p.b')],
  // The order things are read in.
  ['a method replaced by its argument', f('const o = { m: () => 1 }; return o.m(o.m = () => 2);')],
  ['a receiver read once', f('return [p.o.in.f?.(p.say(1)), p.o.in.none?.(p.say(2)), p.o?.in.f(3)];')],
  ['an operand changed by the next', f('let x = 1; x += (x = 5, 1); p.o.n += (p.o.n = 5, 1); return [x, p.o.n];')],
  [
    'an index with an effect',
    f('let i = 0; p.o.list[i++] += p.say(4); p.o.list[i++]--; return [i, p.o.list[i]++, ++p.o.list[i]];'),
  ],
  [
    'a logical assignment with an effect',
    f(
      'p.o[p.say("zero")] ||= p.say(2); p.o[p.say("n")] &&= p.say(3); p.o.in.none ??= p.say(4); p.o.n ??= p.say(5); return 1;',
    ),
  ],
  ['a missing receiver', f('const n = null; return n.x(p.say(1));')],
  ['a missing method', f('return p.o.nothing(p.say(1));')],
  ['a write to nothing', f('const n = null; n[p.say("x")] = p.say(1);')],
  [
    'a swap and a pattern of members',
    f(
      'const l = [1, 2, 3]; [l[0], l[p.say(2)]] = [l[2], l[0]]; ({ a: p.o.n, ...l.rest } = { a: 9, b: 8 }); for (l[1] of [6, 7]); for (p.o.in.k in { q: 1 }); return [l, l.rest];',
    ),
  ],
  ['a default in a pattern of members', f('const o = {}; [o.x = p.say(4), o.y] = [undefined, 2]; return o;')],
  // Values that are not numbers.
  [
    'strings and big integers',
    f(
      "let s = '5', b = 1n; s++; b++; let t = '5'; t += 1; const u = '6'; let v = u; return [s, String(b), v++, t, +'7', -'8', `${b}`, String(2n ** 3n), '3' * '4', '10' > '9'];",
    ),
  ],
  [
    'objects that become numbers',
    'class L { constructor(m) { this.m = m; } valueOf() { return this.m; } } function f(p) { const l = new L(3); return [l > 2, l * 2, `${l}`, l == 3, -l, Math.max(l, 1), Number(l), [1, 2, 3, 4][l]]; }',
  ],
  [
    'a date and an array as operands',
    f("return [new Date(5) - new Date(2), [1, 2] + '', [3] == 3, null == undefined, null == 0, NaN != NaN];"),
  ],
  ['undeclared names', f('return [typeof nothing, typeof p.a, typeof null, typeof f];')],
  // Classes, private names, generators, templates.
  [
    'private names',
    'class C { #x = 1; #n; static h(o) { return #x in o; } #m(v) { return v + 1; } get #g() { return this.#x * 2; } go(v) { this.#n = v; this.#n += 1; this.#n++; this.#n ||= 4; const o = this; return [this.#m(v), o.#m?.(v), o.#g, this.#n, this.#x++]; } } function f(p) { return [C.h(new C()), C.h({}), new C().go(p.a)]; }',
  ],
  [
    'super',
    'class B { constructor(v) { this.v = v; } m(v) { return v * 2; } static s(v) { return v; } } class D extends B { constructor(v) { super(v + 1); } m(v) { return super.m(v) + super["m"](1); } static s(v) { return super.s(v); } g = (v) => super.m(v); } function f(p) { const d = new D(p.a); return [d.v, d.m(p.a), D.s(p.b), d.g(p.a)]; }',
  ],
  [
    'classes over built-ins',
    'class S extends Set { constructor(v) { super(v); } } class E extends Error {} function f(p) { try { throw new E(`no ${p.a}`); } catch (e) { return [new S([p.a, p.a]).size, e.message, e instanceof E, e.name]; } }',
  ],
  [
    'names of functions and classes',
    f(
      'const a = () => 1, B = class {}; let c; c = () => 2; c ||= 1; const o = { d: () => 3 }; return [a.name, B.name, c.name, o.d.name];',
    ),
  ],
  [
    'accessors and statics',
    'class A { static n = 2; static { this.k = this.n + 1; } get w() { return this.x * 2; } set w(v) { this.x = v + 1; } } function f(p) { const a = new A(); a.w = p.a; a.w += 1; return [a.w, A.k]; }',
  ],
  [
    'constructors that are functions',
    'function P(v) { this.v = v; } P.prototype.d = function () { return this.v * 2; }; function f(p) { return new P(p.a).d(); }',
  ],
  [
    'generators',
    'function* g(n) { const r = yield n; yield r; } function f(p) { const i = g(p.a), h = g(1); const [x, ...y] = h; return [i.next().value, i.next(p.b).value, x, y, ...g(p.a)].map((v) => v ?? 0); }',
  ],
  [
    'tagged templates',
    'const tag = (s, ...v) => [s.raw[0], s.length, ...v]; function f(p) { return [tag`a\\n${p.a + 1}b`, String.raw`\\x${p.b}`]; }',
  ],
  [
    'this in a call',
    f(
      'const o = { v: p.a, g() { return this === undefined ? 0 : this.v; } }; const g = o.g; return [(o.g)(), (0, o.g)(), g(), o["g"]()];',
    ),
  ],
  ['eval', f('const k = 3; return eval("k + 1");')],
  [
    'delete',
    f(
      'const o = { a: { b: 1, c: 2 } }; delete o?.a.b; delete o.a[p.say("c")]; delete p.o.n; return Object.keys(o.a).length;',
    ),
  ],
  ['spread', f('return Math.max(...[p.a, p.b], 3) + ((...r) => r.length)(...[1, 2], p.a);')],
  // Built-ins given objects keep them.
  [
    'writes through Reflect',
    f(
      'const o = { v: p.b }; Reflect.set(o, "w", p.a); Object.defineProperties(o, { x: { value: 1, enumerable: true } }); Object.setPrototypeOf(o, { y: 2 }); return [o, o.y];',
    ),
  ],
  [
    'identity through weak collections',
    f(
      'const o = { v: p.b }, g = () => 1, m = new WeakMap([[g, p.a]]); m.set(o, 4); return [m.get(o), m.get(g), new WeakSet([o]).has(o)];',
    ),
  ],
  [
    'array-likes',
    'function g() { return [Array.prototype.includes.call(arguments, 25), Math.max.apply(null, arguments), Array.from(arguments)]; } function f(p) { return [g(p.a, 1), g.apply(null, { 0: p.a, length: 1 }), Reflect.construct(Set, [[p.a]], class O extends Set {}).constructor.name]; }',
  ],
  [
    'bound built-ins',
    f(
      'const S = Set.bind(null, [p.a]); return [new S().size, Math.max.bind(null, 3)(p.a), [].includes.bind([25])(p.a)];',
    ),
  ],
  [
    'sparse arrays',
    f('const a = [p.a]; a.length = 3; return [JSON.stringify(a), a.indexOf(undefined), a.map((x) => 1)];'),
  ],
  ['source text', f('return String(() => 1);')],
  [
    'a sort that reads text',
    f('return [[10, 9, 1].sort(), [10, 9, 1].sort((x, y) => x - y), [3, 1].toSorted(() => -1)];'),
  ],
];

describe('the rewrite', () => {
  it.each(scripts)('should not change %s', async (_name, source) => {
    const { original, traced } = compileBoth(source);
    expect(await observe(traced)).toEqual(await observe(original));
  });

  it.each(scripts)('should trace, or report that it cannot, %s', async (_name, source) => {
    const { original } = compileBoth(source);
    const parameters = { a: 25, b: 7 };
    const attempt = async (run: () => unknown): Promise<unknown> => {
      try {
        return JSON.stringify(await run());
      } catch (error) {
        return (error as Error).constructor.name;
      }
    };
    const leaks: string[] = [];
    const result = await attempt(async () => {
      const trace = traceScript(source, parameters, leaks);
      return trace.result;
    });
    if (leaks.length === 0) {
      expect(result).toEqual(await attempt(() => original(parameters)));
    }
  });
});

describe('generated scripts', () => {
  it('should return, throw and read the same, with or without semicolons', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(scriptExpression, { minLength: 1, maxLength: 4 }),
        fc.boolean(),
        async (statements, isTerse) => {
          // A statement that starts with a bracket would continue the line before it in either source.
          const lines = statements.map((text) => (isTerse && !/^[([`+\-/]/u.test(text) ? text : `;${text};`));
          const source = `function f(p) { let x = 1, y = '5', k = { n: 1 }, l = [1, 2]\n${lines.join('\n')}\nreturn [x, y] }`;
          const { original, traced } = compileBoth(source);
          expect(await observe(traced)).toEqual(await observe(original));
        },
      ),
      { numRuns: 3000 },
    );
  }, 60_000);
});
