import { runInThisContext } from 'node:vm';
import { parseAst } from 'rolldown/parseAst';
import { rewriteScalarSource } from '#tracer/rewrite/scalar-rewrite.js';
import type { ScalarRewriteResult } from '#tracer/rewrite/scalar-rewrite.js';
import { createScalarTracer, installScalarRuntime, observeScalarLeaks } from '@taucad/scalar-core/tracer';
import type { ScalarTraceReport } from '@taucad/scalar-core/tracer';

installScalarRuntime();

type Script = (p: unknown) => unknown;
/** A script's `f`, or what evaluating the script threw. */
const load = (code: string): Script => runInThisContext(`(() => { "use strict"; ${code}\n; return f; })()`) as Script;

const rewriteScript = (source: string): ScalarRewriteResult =>
  rewriteScalarSource({ code: source, path: 'model.js', program: parseAst(source, { lang: 'js' }, 'model.js') });

/** Rewrite a script that declares `function f(p) { … }`, and return `f` from the original and the rewritten source. */
export const compileBoth = (
  source: string,
): Readonly<{ original: Script; traced: Script; rewrite: ScalarRewriteResult }> => {
  const rewrite = rewriteScript(source);
  return { original: load(source), traced: load(rewrite.code), rewrite };
};

/** One traced run of a script, as a kernel makes it: everything the trace cannot follow reaches the tracer. */
export const traceScript = (
  source: string,
  parameters: Readonly<Record<string, unknown>>,
  leaks: string[] = [],
): Readonly<{ result: unknown; report: ScalarTraceReport; leaks: readonly string[] }> => {
  const rewrite = rewriteScript(source);
  const tracer = createScalarTracer({ sites: rewrite.sites });
  const stop = observeScalarLeaks((detail) => {
    leaks.push(detail);
    tracer.leak(detail);
  });
  try {
    for (const gap of rewrite.gaps.filter((entry) => entry.leaks)) {
      leaks.push(gap.construct);
      tracer.leak(gap.construct);
    }
    const result = tracer.resolve(load(rewrite.code)(tracer.parameters(structuredClone(parameters))));
    return { result, report: tracer.report(), leaks };
  } finally {
    stop();
  }
};
