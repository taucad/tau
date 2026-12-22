/**
 * The `brep` view with `parametric`: the trace of the build, the comparison of the last artifact with this commit and
 * the artifact (charter W33). Loaded with the view's first parametric request, so no other view pays for it (I8).
 *
 * @internal
 */
import type { KernelServices } from '@taucad/runtime/kernel';
import { readFaceTable } from '@taucad/brep-table-core';
import { assembleParametricArtifact } from '#parametric/assemble.js';
import type { ParametricTable } from '#parametric/assemble.js';
import { createCommitMemo } from '#parametric/commit-check.js';
import type { CommitMemo } from '#parametric/commit-check.js';
import type { BuildTrace } from '#tracer/kernel-trace.js';
import type { ReplicadTrace } from '#tracer/trace.js';

/** What the kernel keeps of a build for its parametric view. @internal */
export type RecordedBuild = Readonly<{
  parameters: Readonly<Record<string, unknown>>;
  /** Identity of the program source the build ran: one object for every build of the same bundle. */
  program: WeakKey;
  /** Traces the build on first request. */
  trace: BuildTrace;
}>;

/** What the parametric view reads. @internal */
export type ParametricViewInput = Readonly<{
  table: ParametricTable;
  /** Undefined for a handle restored from a snapshot. */
  build: RecordedBuild | undefined;
  /** The table instance of each delivered shape; -1 for a drawing. */
  instances: readonly number[];
  kernelVersion: string;
}>;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Comparisons and demotions, for the life of a program source. */
const memos = new WeakMap<WeakKey, CommitMemo>();

const memoOf = (build: RecordedBuild): CommitMemo => {
  const memo = memos.get(build.program) ?? createCommitMemo();
  memos.set(build.program, memo);
  return memo;
};

type Attributes = Record<string, string | number>;

/** Compare the last artifact with this commit, assemble this one and keep it for the next. */
const assembled = (
  { table, build, instances, kernelVersion }: ParametricViewInput,
  trace: ReplicadTrace | undefined,
  attributes: Attributes,
): Uint8Array<ArrayBuffer> => {
  const memo = build && memoOf(build);
  const read = readFaceTable(table.content);
  const commit =
    build && read.ok ? { parameters: build.parameters, table: read.value, shadows: table.shadows } : undefined;
  const comparison = commit && memo?.compare(commit);
  if (comparison) {
    attributes['comparedWords'] = comparison.words;
    attributes['maxWordError'] = comparison.maxWordError;
    attributes['demoted'] = comparison.demoted.length;
  }
  const artifact = assembleParametricArtifact({
    table,
    trace,
    instances,
    kernelVersion,
    demoted: (structure) => memo?.demoted(structure) ?? new Set(),
  });
  if (commit) {
    memo?.keep(commit, artifact?.traced);
  }
  attributes['capability'] = artifact?.capability ?? 'none';
  if (artifact?.traced) {
    attributes['instructions'] = artifact.traced.program.ops.length;
    attributes['outputs'] = artifact.traced.outputs.length;
    attributes['guards'] = artifact.traced.guards.length;
  }
  return artifact?.content ?? table.content;
};

/**
 * Render the artifact of a build whose table was just extracted.
 * @param input - The table and the build it came from.
 * @param runtime - Kernel services: the trace bundles and executes the rewritten module with them.
 * @returns The artifact's bytes; the plain table when no artifact can be written around it.
 * @internal
 */
export const renderParametricArtifact = async (
  input: ParametricViewInput,
  runtime: Pick<KernelServices, 'bundler' | 'execute' | 'tracer' | 'signal'>,
): Promise<{ content: Uint8Array<ArrayBuffer> }> => {
  const attributes: Attributes = {};
  let trace: ReplicadTrace | undefined;
  try {
    trace = await input.build?.trace(runtime);
  } catch (error) {
    // The model built: a trace that throws costs the parameters, never the table.
    runtime.signal.throwIfAborted();
    attributes['traceError'] = messageOf(error);
  }
  const span = runtime.tracer.startSpan('replicad.parametric-artifact', {
    phase: 'computingGeometry',
    stage: 'brep',
  });
  try {
    return { content: assembled(input, trace, attributes) };
  } catch (error) {
    attributes['assemblyError'] = messageOf(error);
    return { content: input.table.content };
  } finally {
    span.end(attributes);
  }
};
