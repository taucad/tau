/**
 * The run's tool call gate: one response's tool calls give the results they would give if run one at a time in the
 * order the model wrote them, and two calls overlap only when both are `shared`.
 *
 * Each tool states one thing (`HostToolDefinition.executionMode`). Calls are admitted to the gate in the order
 * written. A `shared` call takes it shared; an `exclusive` or `sequential` call takes it alone. So a call starts when
 * every earlier call it may not overlap has settled: reads, builds and captures run together, a write waits for the
 * calls before it, and a call written after a write waits for the write. A tool that declares nothing is
 * `sequential`.
 *
 * The gate is `ResourceQueue` on one key, the same primitive the file system authority uses for its per-path queue,
 * but never the same instance: the queue is not reentrant, and a call holding the gate must still be able to take
 * the authority's. Every path takes the gate first and the authority's queue second, so the two cannot deadlock.
 *
 * Tau Brain `research/chat-parallel-tool-calls-harness-comparison.md`, "Simpler design"; it amends
 * `research/chat-parallel-tool-calls-blueprint.md` (WP-2, WP-3).
 */
import { ResourceQueue } from '@taucad/filesystem';
import type { HostToolExecutionMode } from '#waist/ports.js';

/** The gate of one run's tool calls. */
export type ToolCallGate = {
  /**
   * Admit one call. Admission is synchronous: the call's place is taken before this returns its promise, so calling
   * it for each call in the order written is what makes the order of calls that may not overlap the order written.
   *
   * @param mode - The tool's execution mode.
   * @param operation - The call, run once every earlier call it may not overlap has settled.
   * @param signal - The run's signal. Aborted while the call still waits, the call is withdrawn: `operation` never
   *   runs and the promise rejects with the signal's reason.
   * @returns The operation's result.
   */
  readonly admit: <T>(
    mode: HostToolExecutionMode,
    operation: () => Promise<T>,
    signal: AbortSignal | undefined,
  ) => Promise<T>;
};

/**
 * Create the gate one run admits its tool calls to.
 *
 * @returns The gate.
 */
export const createToolCallGate = (): ToolCallGate => {
  const queue = new ResourceQueue();
  return {
    // oxlint-disable-next-line @typescript-eslint/promise-function-async -- the queue takes the call's place synchronously; an async wrapper would not change that, but returning its promise directly keeps the contract visible.
    admit: (mode, operation, signal) =>
      queue.queueForClaims(
        [mode === 'shared' ? { key: 'run', shared: true } : { key: 'run' }],
        operation,
        signal === undefined ? undefined : { signal },
      ),
  };
};
