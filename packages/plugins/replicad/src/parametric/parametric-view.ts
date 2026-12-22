/**
 * The `brep` view with `parametric`: the trace of the build, the comparison of the last artifact with this commit and
 * the artifact (charter W33). Loaded with the view's first parametric request, so no other view pays for it (I8).
 *
 * @internal
 */
import type { KernelServices } from '@taucad/runtime/kernel';
import { readFaceTable } from '@taucad/brep-table-core';
import { assembleParametricArtifact, writeTableArtifact } from '#parametric/assemble.js';
import type { AssembledArtifact, ParametricTable } from '#parametric/assemble.js';
import { createCommitMemo } from '#parametric/commit-check.js';
import type { CommitMemo } from '#parametric/commit-check.js';
import type { BuildTrace } from '#tracer/kernel-trace.js';
import { untracedLevels } from '#tracer/trace.js';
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
  { table, instances, kernelVersion }: ParametricViewInput,
  { build, trace }: Readonly<{ build: RecordedBuild; trace: ReplicadTrace }>,
  attributes: Attributes,
): AssembledArtifact => {
  const memo = memoOf(build);
  const read = readFaceTable(table.content);
  const commit = read.ok ? { parameters: build.parameters, table: read.value, shadows: table.shadows } : undefined;
  const comparison = commit && memo.compare(commit);
  if (comparison) {
    attributes['comparedWords'] = comparison.words;
    attributes['maxWordError'] = comparison.maxWordError;
    attributes['demoted'] = comparison.demoted.length;
  }
  const artifact = assembleParametricArtifact({ table, trace, instances, kernelVersion, demoted: memo.demoted });
  if (commit) {
    memo.keep(commit, artifact?.traced);
  }
  if (artifact === undefined) {
    throw new Error('no artifact could be written around the table');
  }
  if (artifact.traced) {
    attributes['instructions'] = artifact.traced.program.ops.length;
    attributes['outputs'] = artifact.traced.outputs.length;
    attributes['guards'] = artifact.traced.guards.length;
  }
  return artifact;
};

/**
 * Let the worker read its messages, then stop if this request was aborted. The lift is synchronous and can take
 * seconds, so a newer edit that arrived during the trace must be seen before it starts.
 */
const checkpoint = async (signal: AbortSignal): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  signal.throwIfAborted();
};

/**
 * Render the artifact of a build whose table was just extracted. Parameters never fail a build: what cannot be traced
 * or assembled is answered with the table and the reason, marked not reusable so no cache keeps it.
 * @param input - The table and the build it came from.
 * @param runtime - Kernel services: the trace bundles and executes the rewritten module with them.
 * @returns The artifact's bytes, always a parametric artifact.
 * @internal
 */
export const renderParametricArtifact = async (
  input: ParametricViewInput,
  runtime: Pick<KernelServices, 'bundler' | 'execute' | 'tracer' | 'signal'>,
): Promise<{ content: Uint8Array<ArrayBuffer>; reusable?: false }> => {
  const { build, table, kernelVersion } = input;
  const attributes: Attributes = {};
  let trace: ReplicadTrace | undefined;
  let failure = 'the build was restored without its trace';
  try {
    trace = await build?.trace(runtime);
  } catch (error) {
    runtime.signal.throwIfAborted();
    failure = `the trace failed: ${messageOf(error)}`;
    attributes['traceError'] = messageOf(error);
  }
  await checkpoint(runtime.signal);
  const span = runtime.tracer.startSpan('replicad.parametric-artifact', {
    phase: 'computingGeometry',
    stage: 'brep',
  });
  try {
    if (build && trace) {
      try {
        const { content, capability, reusable } = assembled(input, { build, trace }, attributes);
        attributes['capability'] = capability;
        return { content, ...(reusable ? {} : { reusable }) };
      } catch (error) {
        failure = `the assembly failed: ${messageOf(error)}`;
        attributes['assemblyError'] = messageOf(error);
      }
    }
    attributes['capability'] = 'table';
    const levels = build && untracedLevels(build.parameters, 'no-trace', failure);
    return { content: writeTableArtifact({ table, trace: levels, kernelVersion }), reusable: false };
  } finally {
    span.end(attributes);
  }
};
