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

  it('should route bare imports through the runtime and keep relative and type imports', () => {
    const code =
      "import main, { draw as d, type Shape } from 'replicad';\nimport * as lib from 'lib';\nimport { a } from './a';\nimport type { B } from 'b';";
    expect(rewrite(code, { runtime: 'R' }).code).toBe(
      [
        "import * as RNamespace0 from 'replicad'; const RModule0 = R.foreign(RNamespace0, 'replicad'); const main = RModule0.default; const { draw: d } = RModule0; import type { Shape } from 'replicad';",
        "import * as RNamespace1 from 'lib'; const RModule1 = R.foreign(RNamespace1, 'lib'); const lib = RModule1;",
        "import { a } from './a';",
        "import type { B } from 'b';",
      ].join('\n'),
    );
    expect(rewrite("import { a } from 'lib';", { imports: false }).code).toBe("import { a } from 'lib';");
  });

  it('should report what it leaves alone', () => {
    const { gaps } = rewrite(`o.list[f()] += 1;\nx ||= p.a;\ntag\`\${p.a}\`;\nexport { y } from 'lib';`);
    expect(gaps.map((entry) => entry.construct)).toEqual([
      'compound assignment on a target with side effects (left as is)',
      'logical assignment ||= (truthiness not traced)',
      'tagged template (holes reach the tag function untraced)',
      "re-export from bare module 'lib' (not routed)",
    ]);
  });

  it('should leave tagged template holes as the tag receives them', () => {
    expect(rewrite(`tag\`\${p.a + 1}\`;`).code).toBe(`tag\`\${__tauScalar.add(p.a , 1, 0)}\`;`);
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
