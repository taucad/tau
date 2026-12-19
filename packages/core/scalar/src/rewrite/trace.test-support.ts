import { runInThisContext } from 'node:vm';
import { parseAst } from 'rolldown/parseAst';
import { rewriteScalarSource } from '#rewrite/rewrite.js';
import type { ScalarRewriteResult } from '#rewrite/rewrite.js';
import { installScalarRuntime } from '#tracer/runtime.js';

installScalarRuntime();

/** Rewrite a script that declares `function f(p) { … }`, and return `f` from the original and the rewritten source. */
export const compileBoth = (
  source: string,
): Readonly<{
  original: (p: unknown) => unknown;
  traced: (p: unknown) => unknown;
  rewrite: ScalarRewriteResult;
}> => {
  const rewrite = rewriteScalarSource({
    code: source,
    path: 'model.js',
    program: parseAst(source, { lang: 'js' }, 'model.js'),
  });
  const load = (code: string): ((p: unknown) => unknown) =>
    runInThisContext(`(() => { ${code}; return f; })()`) as (p: unknown) => unknown;
  return { original: load(source), traced: load(rewrite.code), rewrite };
};
