import { parseAst } from 'rolldown/parseAst';
import { describe, expect, it } from 'vitest';
import { rewriteScalarSource } from '#rewrite/rewrite.js';
import type { ScalarRewriteInput } from '#rewrite/rewrite.js';
import { compileBoth } from '#rewrite/trace.test-support.js';

const rewrite = (code: string, options: Partial<ScalarRewriteInput> = {}) =>
  rewriteScalarSource({
    code,
    path: 'main.ts',
    program: parseAst(code, { lang: 'ts' }, 'main.ts'),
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
    expect(rewrite('if (p.a) x = 1;', { firstSite: 10 }).code).toBe('if (__tauScalar.tv(p.a, 10)) x = 1;');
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

  it('should report what it leaves alone', () => {
    const { gaps } = rewrite(
      `o.list[f()] += 1;\no.list[f()] ||= p.a;\ntag\`\${p.a}\`;\nf().tag\`\${p.a}\`;\nimport(name);`,
    );
    expect(gaps.map(({ construct, leaks }) => [construct, leaks])).toEqual([
      ['compound assignment on a target with side effects (left as is)', false],
      ['logical assignment on a target with side effects (left as is)', true],
      ['tagged template (holes are the arguments of its tag)', false],
      ['tagged template (holes are the arguments of its tag)', true],
      ['import of a computed module', true],
    ]);
  });

  it('should give tagged template holes to the tag as arguments', () => {
    expect(rewrite(`tag\`\${p.a + 1}\`;`).code).toBe(`tag\`\${__tauScalar.hole(tag, __tauScalar.add(p.a , 1, 0))}\`;`);
  });

  it.each([
    ['f(a, ...b)', 'R.call(f, undefined, [a, ...b], 0)'],
    ['(0, f)(a)', 'R.call((0, f), undefined, [a], 0)'],
    ['o.m<T>(/* first ( */ a, )', 'R.method(o, "m", [/* first ( */ a, ], 0)'],
    ['(o.m)(a)', 'R.method(o, "m", [a], 0)'],
    ["o['m'](a)", "R.method(o, 'm', [a], 0)"],
    ['o[k](a)', 'R.method(o, R.key(k, 1), [a], 0)'],
    ['new a.B(c)', 'R.make(a.B, [c], 0)'],
    ['new B', 'R.make(B, [], 0)'],
    ['o?.m(a).n', '((RChain0) => RChain0 == null ? undefined : R.method(RChain0, "m", [a], 0).n)(o)'],
    ['o.m?.(a)', '((RChain0) => RChain0 == null ? undefined : R.call(RChain0, o, [a], 0))(o.m)'],
    ['Math.sin(a)', 'R.method(Math, "sin", [a], 0)'],
    ['a instanceof B', 'R.inst(a , B)'],
    ["import('lib')", 'import(\'lib\').then((module) => R.foreign(module, "lib"))'],
    ["import('./local')", "import('./local')"],
  ])('should route %s', (code, expected) => {
    expect(rewrite(`${code};`, { runtime: 'R' }).code).toBe(`${expected};`);
  });

  it('should route calls through super and private methods', () => {
    expect(
      rewrite('class A extends B { constructor(a) { super(a); super.m(a); this.#p(a); } #p(a) {} }', { runtime: 'R' })
        .code,
    ).toBe(
      'class A extends B { constructor(a) { super(...R.parent(new.target, [a], 0)); R.call(super.m, this, [a], 1); R.call(this.#p, this, [a], 2); } #p(a) {} }',
    );
  });

  it('should leave an optional call that awaits as it is, as a leak', () => {
    const code = 'const f = async () => o?.m(await a);';
    const result = rewrite(code);
    expect(result.code).toBe(code);
    expect(result.gaps).toMatchObject([{ leaks: true }]);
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
