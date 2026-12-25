/* oxlint-disable eslint/no-template-curly-in-string -- the strings are scripts. */
import { parseAst } from 'rolldown/parseAst';
import { describe, expect, it } from 'vitest';
import { rewriteScalarSource } from '#tracer/rewrite/scalar-rewrite.js';
import type { ScalarRewriteInput } from '#tracer/rewrite/scalar-rewrite.js';
import { compileBoth } from '#tracer/rewrite/script.test-utils.js';

const rewrite = (code: string, options: Partial<ScalarRewriteInput> = {}) =>
  rewriteScalarSource({
    code,
    path: 'main.ts',
    program: parseAst(code, { lang: 'ts' }, 'main.ts'),
    hiddenMembers: new Set(['wrapped']),
    ...options,
  });

describe('rewriteScalarSource', () => {
  it('should rewrite operators into runtime calls and keep types and untouched bytes', () => {
    const code = 'const area = (w: number, h: number): number => (w as number) * h + 1; // area\nconst name = "plate";';
    expect(rewrite(code).code).toBe(
      'const area = (w: number, h: number): number => __tauScalar.add(__tauScalar.mul((w as number) , h, 1) , 1, 0); // area\nconst name = "plate";',
    );
  });

  it('should leave literal arithmetic and type-only declarations alone', () => {
    const code = 'const k = 2 * 3;\ntype T = { a: number };\ninterface I { b: string }\nenum E { A = 1 + 1 }';
    expect(rewrite(code).code).toBe(code);
  });

  it('should record each site with its line, column and context', () => {
    const { sites } = rewrite('for (let i = 0; i < p.n; i++) {\n  if (p.a) x = -p.b;\n}', { firstSite: 10 });
    expect(sites).toEqual([
      {
        path: 'main.ts',
        line: 1,
        column: 17,
        kind: 'lt',
        context: 'loop-bound',
      },
      {
        path: 'main.ts',
        line: 1,
        column: 26,
        kind: 'increment',
        context: 'value',
      },
      {
        path: 'main.ts',
        line: 2,
        column: 7,
        kind: 'truthiness',
        context: 'branch',
      },
    ]);
    expect(rewrite('if (p.a) x = 1;', { firstSite: 10 }).code).toBe(
      'if (__tauScalar.tv(__tauScalar.get(p, "a"), 10)) x = 1;',
    );
  });

  it('should name bare imports to the runtime and keep relative and type imports', () => {
    const code = [
      "import main, { draw as d, type Shape } from 'replicad';",
      "import { a } from './a';",
      "import type { B } from 'b';",
      "export { y } from 'lib';",
      'export const z = 1;',
    ];
    expect(rewrite(code.join('\n'), { runtime: 'R' }).code).toBe(
      [
        `${code[0]!} import * as RNamespace0 from "replicad"; R.foreign(RNamespace0, "replicad");`,
        code[1],
        code[2],
        `${code[3]!} import * as RNamespace1 from "lib"; R.foreign(RNamespace1, "lib");`,
        code[4],
      ].join('\n'),
    );
    expect(rewrite("import 'lib'").code).toContain("import 'lib'; import * as");
    expect(rewrite("import { a } from 'lib';", { imports: false }).code).toBe("import { a } from 'lib';");
  });

  it.each([
    [
      'for (const f = async () => { o.k ||= await a; }; ;);',
      'logical assignment to a private member, or of an awaited value',
    ],
    ['f().tag`${p.a}`;', 'tag of a template that is not a name'],
    ['import(name);', 'import of a computed module'],
    ["eval('a');", 'eval'],
    ['require(name);', 'require'],
    ['const o = { __proto__: a };', '__proto__'],
    ['class A { @d m() {} }', 'MethodDefinition'],
    ['class A { accessor x = 1; }', 'AccessorProperty'],
    ['enum E { A = f() }', 'TSEnumDeclaration'],
    ['namespace N { f(); }', 'TSModuleDeclaration'],
    ['const f = async () => o?.m(await a);', 'optional chain that awaits or is deleted'],
    ['const f = async () => o?.[await a];', 'optional chain that awaits or is deleted'],
    ['delete o?.k;', 'optional chain that awaits or is deleted'],
    ['const f = ({ wrapped }) => 1;', 'pattern that may take an object of the kernel library apart'],
    ['for (const { [k]: v } of o);', 'pattern that may take an object of the kernel library apart'],
    ['const { a: { b, ...rest } } = o;', 'pattern that may take an object of the kernel library apart'],
  ])('should report %s as a leak', (code, construct) => {
    expect(rewrite(code).gaps.filter(({ leaks }) => leaks)).toMatchObject([{ construct }]);
  });

  it('should give a tag its holes as arguments', () => {
    expect(rewrite('tag`${p.a + 1}`;', { runtime: 'R' }).code).toBe('R.tag(tag)`${R.add(R.get(p, "a") , 1, 0)}`;');
  });

  it.each([
    ['f(a, ...b)', 'R.call(f, [a, ...b], 0)'],
    ['(0, f)(a)', 'R.call(((0, f)), [a], 0)'],
    ['o.m<T>(/* first ( */ a, )', 'R.method(R.ref(o, "m"), [/* first ( */ a, ], 0)'],
    ['(o.m)(a)', 'R.method(R.ref(o, "m"), [a], 0)'],
    ["o['m'](a)", "R.method(R.ref(o, 'm'), [a], 0)"],
    ['o[k](a)', 'R.method(R.ref(o, R.key(k, 1)), [a], 0)'],
    ['new a.B(c)', 'R.make(R.get(a, "B"), [c], 0)'],
    ['new B', 'R.make(B, [], 0)'],
    ['o?.m(a).n', 'R.chain(o, (RValue0) => R.get(R.method(R.ref(RValue0, "m"), [a], 0), "n"))'],
    ['o.m?.(a)', 'R.opt(R.ref(o, "m"), (RValue0) => R.method(RValue0, [a], 0))'],
    ['Math.sin(a)', 'R.method(R.ref(Math, "sin"), [a], 0)'],
    ['a instanceof B', 'R.inst(a , B)'],
    ["import('lib')", 'import(\'lib\').then((module) => R.foreign(module, "lib"))'],
    ["import('./local')", "import('./local')"],
    ["require('./local').m(a)", 'R.method(R.ref(require(\'./local\'), "m"), [a], 0)'],
    ["require('lib')", 'R.foreign(require(\'lib\'), "lib")'],
    ['(a || b).c.m()', 'R.method(R.ref(R.get((R.tv(a, 1) || b), "c"), "m"), [], 0)'],
    ['o.k = a', 'R.set(o, "k", a)'],
    ['o.k += a', 'R.put(R.ref(o, "k"), R.add, a, 0)'],
    ['o[k()]++', 'R.put(R.ref(o, R.key(R.call(k, [], 1), 2)), R.inc, 1, 0)'],
    ['v ||= a', 'R.tv(v, 0) || (v = a)'],
    ['[o.k] = [a]', '[R.at(o, "k").v] = [a]'],
    ['v = { [k]: a }', 'v = { [R.key(k, 0)]: a }'],
    ['k in a', 'R.key(k, 0) in R.open(a)'],
    ['a.b[c].d', 'R.get(R.get(R.get(a, "b"), R.key(c, 0)), "d")'],
    ['a?.b.c', 'R.chain(a, (RValue0) => R.get(R.get(RValue0, "b"), "c"))'],
    ['a.b.c = 1', 'R.get(a, "b").c = 1'],
    ['delete a.b.c', 'delete R.get(a, "b").c'],
    ['import.meta.url', 'import.meta.url'],
    ['process.env.NODE_ENV', 'process.env.NODE_ENV'],
    ['const { a, wrapped } = b', 'const { a, wrapped } = R.open(b)'],
    ['({ a: o.k } = b)', '({ a: R.at(o, "k").v } = R.open(b))'],
    ['v = { ...a, b: [...c] }', 'v = { ...R.open(a), b: [...c] }'],
    ['typeof a', 'R.typeOf(typeof a === "undefined" ? undefined : a)'],
  ])('should route %s', (code, expected) => {
    expect(rewrite(`${code};`, { runtime: 'R' }).code).toBe(`${expected};`);
  });

  it('should route calls through super and private methods', () => {
    expect(
      rewrite('class A extends B { constructor(a) { super(a); super.m(a); this.#p(a); } #p(a) {} }', { runtime: 'R' })
        .code,
    ).toBe(
      'class A extends B { static { R.own(this); } constructor(a) { super(...R.parent(new.target, [a], 0)); R.method([this, 0, super.m], [a], 1); R.method(R.pass(this, (RValue0) => [RValue0, 0, RValue0.#p]), [a], 2); } #p(a) {} }',
    );
  });

  it('should keep a guard for typeof on a name that may be undeclared', () => {
    const { original, traced } = compileBoth('function f(p) { return [typeof undeclaredName, typeof p.a]; }');
    expect(traced({ a: 1 })).toEqual(original({ a: 1 }));
  });

  it('should preserve a postfix increment used as a value', () => {
    const { original, traced } = compileBoth(
      'function f(p) { const a = [1, 2]; let i = 0; const v = a[i++] + i; const w = i++; return [v, w, i, a]; }',
    );
    expect(traced({})).toEqual(original({}));
  });

  it('should keep comments and parentheses around operands', () => {
    expect(rewrite('y = (a /* left */) + /* op */ (b);').code).toBe(
      'y = __tauScalar.add((a /* left */) , /* op */ (b), 0);',
    );
  });
});
