/**
 * The trace of a delivered kernel build, run on demand (charter W31; Q10: on by default, `parameterTracing: false`
 * opts a project out). The build stays the untraced run (D33). A consumer of the parametric view (W33) asks for the
 * trace of a handle; the trace bundles the project again with the kernel's source transform, executes it and replays
 * it against the operation tier while that tier still holds this build's stream. Asked after a later build of the
 * same document, the stream is gone and the answer is `parity-unavailable`; no kernel run is made for it (I8).
 *
 * @internal
 */
import type * as ReplicadModule from 'replicad';
import type { KernelServices } from '@taucad/runtime/kernel';
import type { OperationTier } from '#live-tier/operation-tier.js';
import { createTraceSourceTransform } from '#tracer/source-transform.js';
import { executeTracedModule, traceReplicadBuild, untracedLevels } from '#tracer/trace.js';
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
  /** Whether this build is still the tier's last delivered build. */
  readonly current: () => boolean;
};

const refused = (
  parameters: Readonly<Record<string, unknown>>,
  outcome: ReplicadTrace['outcome'],
  detail: string,
): ReplicadTrace => ({
  outcome,
  detail,
  replayTime: 0,
  escapes: [],
  instances: 0,
  ...untracedLevels(parameters, outcome === 'answered' ? 'no-trace' : outcome, detail),
});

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
      const { parameters, tier } = input;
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
      if (tier === undefined) {
        return refused(parameters, 'parity-unavailable', 'compute reuse is off: no operation tier to replay against');
      }
      if (!input.current() || !tier.canReplay()) {
        return refused(parameters, 'parity-unavailable', 'a later build replaced the operation stream of this build');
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
      const executed = await executeTracedModule(input.library, async () => runtime.execute(bundle.code));
      if ('refusal' in executed) {
        span.end({ outcome: executed.refusal.reason });
        return refused(parameters, executed.refusal.reason, executed.refusal.message);
      }
      if (!executed.value.success) {
        span.end({ outcome: 'parity-unavailable' });
        return refused(parameters, 'parity-unavailable', 'the traced module failed to execute');
      }
      if (!input.current()) {
        span.end({ outcome: 'parity-unavailable' });
        return refused(parameters, 'parity-unavailable', 'a later build replaced the operation stream of this build');
      }
      const trace = await traceReplicadBuild({
        library: input.library,
        tier,
        module: executed.value.value,
        parameters,
        sites: transform.sites,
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
