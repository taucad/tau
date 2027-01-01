/**
 * The trace of a delivered kernel build, run on demand (charter W31; Q10: on by default, `parameterTracing: false`
 * opts a project out). The build stays the untraced run (D33). A consumer of the parametric view (W33) asks for the
 * trace of a handle; the trace bundles the project again with the kernel's source transform, executes it and replays
 * it against the entries of the operation tier that answered this build. The kernel holds them while the build's scene
 * or a delivered handle lives, so the answer comes after later builds too. Two things are refused, and no kernel run is
 * made for either (I8): a build whose entries went under memory pressure, and one whose source is no longer the
 * project's, as the rewritten source would be another build's.
 *
 * @internal
 */
import type * as ReplicadModule from 'replicad';
import type { KernelServices } from '@taucad/runtime/kernel';
import type { OperationStream, OperationTier } from '#live-tier/operation-tier.js';
import type { ReplicadTrace } from '#tracer/trace.js';

type ReplicadLibrary = typeof ReplicadModule;

/** Produces a handle's trace once, on first request. @internal */
export type BuildTrace = (runtime: Pick<KernelServices, 'bundler' | 'execute' | 'tracer'>) => Promise<ReplicadTrace>;

/** What the kernel knows of one delivered build when it records its trace. @internal */
export type BuildTraceInput = {
  readonly library: ReplicadLibrary;
  /** `main`'s first argument when it takes two. */
  readonly firstArg: unknown;
  readonly entryPath: string;
  readonly parameters: Readonly<Record<string, unknown>>;
  /** The document's operation tier, or undefined when compute reuse is off. */
  readonly tier: OperationTier | undefined;
  /** False when the project opted out (`parameterTracing: false`). */
  readonly enabled: boolean;
  /** The bundled source the build ran. */
  readonly code: string;
  /** The operations of the build, or undefined when compute reuse is off. */
  readonly stream: OperationStream | undefined;
};

/**
 * Record a build's trace without running it.
 * @param input - The build, its document tier and the project's choice.
 * @returns A function that runs the trace once and returns the same answer after.
 * @internal
 */
export const recordBuildTrace = (input: BuildTraceInput): BuildTrace => {
  let pending: Promise<ReplicadTrace> | undefined;
  return async (runtime) => {
    pending ??= (async (): Promise<ReplicadTrace> => {
      const { parameters, tier, stream } = input;
      // Loaded with the first trace: a kernel that never traces does not pay for the tracer, the rewrite or the lift.
      const [{ executeTracedModule, refused, traceReplicadBuild, untracedLevels }, { createTraceSourceTransform }] =
        await Promise.all([import('#tracer/trace.js'), import('#tracer/source-transform.js')]);
      if (!input.enabled) {
        return {
          outcome: 'answered',
          detail: 'the project opted out of tracing',
          replayTime: 0,
          escapes: [],
          instances: 0,
          ...untracedLevels(parameters, 'opted-out'),
        };
      }
      if (tier === undefined || stream === undefined) {
        return refused(parameters, 'parity-unavailable', 'compute reuse is off: no operation tier to replay against');
      }
      if (!tier.canReplay(stream)) {
        return refused(parameters, 'parity-unavailable', 'the operations of this build are no longer kept');
      }
      const span = runtime.tracer.startSpan('replicad.trace', {
        phase: 'computingGeometry',
        stage: 'brep',
      });
      const transform = createTraceSourceTransform();
      const bundle = await runtime.bundler.bundle(input.entryPath, {
        transform,
      });
      if (!bundle.success) {
        span.end({ outcome: 'parity-unavailable' });
        return refused(parameters, 'parity-unavailable', 'the traced bundle failed');
      }
      // Read after the rewritten one, so that an edit before or between the two shows.
      const source = await runtime.bundler.bundle(input.entryPath);
      if (!source.success || source.code !== input.code) {
        // The source may come back to this build's, so the next request asks again.
        pending = undefined;
        span.end({ outcome: 'parity-unavailable' });
        return refused(parameters, 'parity-unavailable', 'the source changed since this build');
      }
      const executed = await executeTracedModule(input.library, async () => runtime.execute(bundle.code));
      if ('refusal' in executed) {
        span.end({ outcome: executed.refusal.reason });
        return refused(parameters, executed.refusal.reason, executed.refusal.message);
      }
      if (!executed.value.success) {
        span.end({ outcome: 'parity-unavailable' });
        return refused(parameters, 'parity-unavailable', 'the traced module failed to execute');
      }
      const trace = await traceReplicadBuild({
        library: input.library,
        tier,
        stream,
        module: executed.value.value,
        parameters,
        sites: transform.sites,
        gaps: transform.gaps,
        leaks: executed.leaks,
        firstArg: input.firstArg,
      });
      span.end({
        outcome: trace.outcome,
        replayTime: trace.replayTime,
        slots: trace.slots.length,
      });
      // The trace's shapes are aliases the build's own handle does not own; leave them to the collector.
      const { delivered: _delivered, ...kept } = trace;
      return kept;
    })();
    try {
      return await pending;
    } catch (error) {
      // An aborted request leaves no answer: the next one traces again.
      pending = undefined;
      throw error;
    }
  };
};
