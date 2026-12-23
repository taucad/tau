/**
 * The kernel-requested source transform of a traced build (charter W31, "Traced scalars and the Replicad seam"):
 * every project module of the bundle is rewritten by `rewriteScalarSource`, so arithmetic, tests and `Math`
 * call the scalar runtime. Sites are numbered across the bundle's modules and mapped back to the project's own text
 * when the bundler changed it first (esbuild removes TypeScript before the transform), so an escape or a guard names
 * the line an author wrote.
 *
 * @internal
 */
import { hiddenMembers } from '#tracer/library-answers.js';
import { rewriteScalarSource } from '#tracer/rewrite/scalar-rewrite.js';
import type { EstreeNode, ScalarRewriteGap } from '#tracer/rewrite/scalar-rewrite.js';
import type { ScalarSite } from '@taucad/scalar-core/tracer';
import type { KernelSourceModule, KernelSourceTransform } from '@taucad/runtime/types';
import { SourceMapConsumer } from 'source-map-js';
import type { RawSourceMap } from 'source-map-js';

/** A rewrite gap with the module it is in. @internal */
export type TraceRewriteGap = ScalarRewriteGap & Readonly<{ path: string }>;

/** The transform of one traced bundle, with the site table it filled. @internal */
export type TraceSourceTransform = KernelSourceTransform & {
  /** Every rewritten site of the bundle, by id. */
  readonly sites: readonly ScalarSite[];
  /** Constructs the rewrite saw and left as they were. */
  readonly gaps: readonly TraceRewriteGap[];
  /** Rewritten constructs by kind, summed over modules. */
  readonly counts: Readonly<Record<string, number>>;
};

/** The transform's name: the rewrite and its runtime name. */
export const traceTransformName = 'tau-scalar-trace/1';

/**
 * Map a site from the transformed code back to the project's text through the bundler's source map.
 * @param consumer - The module's source map, or undefined when the code is the project's own.
 * @param site - The site as the rewrite numbered it.
 * @returns The site at the author's line and column (unchanged without a map or a mapping).
 */
const mapSite = (consumer: SourceMapConsumer | undefined, site: ScalarSite): ScalarSite => {
  if (consumer === undefined) {
    return site;
  }
  const original = consumer.originalPositionFor({
    line: site.line,
    column: site.column - 1,
  });
  // An unmapped position comes back with null fields, whatever the declared type says.
  if (!Number.isInteger(original.line) || !Number.isInteger(original.column)) {
    return site;
  }
  return { ...site, line: original.line, column: original.column + 1 };
};

/**
 * Create the transform for one traced bundle. Its site table grows as the bundler hands it modules.
 * @returns The transform and the tables it fills.
 * @internal
 */
export const createTraceSourceTransform = (): TraceSourceTransform => {
  const sites: ScalarSite[] = [];
  const gaps: TraceRewriteGap[] = [];
  const counts: Record<string, number> = {};
  return {
    name: traceTransformName,
    sites,
    gaps,
    counts,
    transform(module: KernelSourceModule): string {
      const program = module.parse(module.code) as EstreeNode;
      const result = rewriteScalarSource({
        code: module.code,
        path: module.path,
        program,
        firstSite: sites.length,
        hiddenMembers,
      });
      const consumer =
        module.sourceMap === undefined
          ? undefined
          : new SourceMapConsumer(JSON.parse(module.sourceMap) as RawSourceMap);
      for (const site of result.sites) {
        sites.push(mapSite(consumer, site));
      }
      for (const gap of result.gaps) {
        const line = consumer?.originalPositionFor({ line: gap.line, column: 0 }).line ?? gap.line;
        gaps.push({ ...gap, line, path: module.path });
      }
      for (const [kind, count] of Object.entries(result.counts)) {
        counts[kind] = (counts[kind] ?? 0) + count;
      }
      return result.code;
    },
  };
};
