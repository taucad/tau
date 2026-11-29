/**
 * The response scheduler: one response's tool calls give the results they would give if run one at a time in the
 * order the model wrote them, and two calls overlap exactly when their claims do not conflict.
 *
 * Each call states what it touches ({@link HostToolDefinition.claims}). Calls are admitted to one queue per run in
 * the order written, and a call starts when every earlier call with a conflicting claim has settled. Two edits to
 * different files overlap; two edits to one file apply in order, each to the result of the one before; a build
 * written after a write starts when the write settles. A tool that declares nothing runs alone.
 *
 * The queue is `ResourceQueue`, the same primitive the file system authority uses for its per-path claim, but never
 * the same instance: the queue is not reentrant, and a call holding its claim here must still be able to take the
 * authority's. Every path takes this queue first and the authority's second, so the two cannot deadlock.
 *
 * Tau Brain `research/chat-parallel-tool-calls-blueprint.md`, level L1 (WP-2, WP-3).
 */
import { ResourceQueue } from '@taucad/filesystem';
import type { ResourceQueueClaim } from '@taucad/filesystem';
import type { JsonValue } from '#log/event-types.js';
import { undeclaredToolClaims } from '#waist/ports.js';
import type { HostToolClaim, HostToolDefinition } from '#waist/ports.js';

const queueClaims = (claims: readonly HostToolClaim[]): ResourceQueueClaim[] =>
  claims.map(({ key, descendantPrefix, shared }) => ({
    key,
    ...(descendantPrefix === undefined ? {} : { descendantPrefix }),
    ...(shared === true ? { shared } : {}),
  }));

/**
 * What one call claims. Fail closed: a tool that declares nothing, and a claim function that throws on this input,
 * both claim everything, so the call runs alone at its place and then fails or succeeds in its handler as it would
 * have.
 *
 * @param definition - The tool's definition, or its `claims` and nothing else.
 * @param input - The call's validated input.
 * @returns The claims to admit the call under.
 */
export const toolCallClaims = (
  definition: Pick<HostToolDefinition, 'claims'> | undefined,
  input: JsonValue,
): readonly HostToolClaim[] => {
  if (definition?.claims === undefined) {
    return undeclaredToolClaims;
  }
  try {
    return definition.claims(input);
  } catch {
    return undeclaredToolClaims;
  }
};

/** The scheduler of one run's tool calls. */
export type ToolCallScheduler = {
  /**
   * Admit one call. Admission is synchronous: the call's place in the queue is taken before this returns its
   * promise, so calling it for each call in the order written is what makes the order of conflicting calls the
   * order written.
   *
   * @param claims - What the call touches.
   * @param operation - The call, run once every earlier conflicting call has settled.
   * @param signal - The run's signal. Aborted while the call still waits, the call is withdrawn: `operation` never
   *   runs and the promise rejects with the signal's reason.
   * @returns The operation's result.
   */
  readonly admit: <T>(
    claims: readonly HostToolClaim[],
    operation: () => Promise<T>,
    signal: AbortSignal | undefined,
  ) => Promise<T>;
};

/**
 * Create the scheduler one run admits its tool calls to.
 *
 * @returns The scheduler.
 */
export const createToolCallScheduler = (): ToolCallScheduler => {
  const queue = new ResourceQueue();
  return {
    // oxlint-disable-next-line @typescript-eslint/promise-function-async -- the queue takes the call's place synchronously; an async wrapper would not change that, but returning its promise directly keeps the contract visible.
    admit: (claims, operation, signal) =>
      queue.queueForClaims(queueClaims(claims), operation, signal === undefined ? undefined : { signal }),
  };
};
