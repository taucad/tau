/**
 * `@taucad/scalar-core/rewrite`: the source rewrite a bundler applies to project modules when a kernel asks for
 * tracing. It takes an ESTree program from the bundler's own parser, so it adds no parser to the bundle.
 */
export { rewriteScalarSource } from '#rewrite/rewrite.js';
export type { EstreeNode, ScalarRewriteGap, ScalarRewriteInput, ScalarRewriteResult } from '#rewrite/rewrite.js';
