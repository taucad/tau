import type { HostToolDefinition, HostToolExecutionMode } from '@taucad/agent-host';

/**
 * A tool definition of a first-party registry. Its execution mode is required here, so a tool cannot be added
 * without deciding how its calls run beside the other calls of a response: left out, the host runs the tool
 * `sequential`, which is safe and stalls every response it appears in.
 *
 * The one question to answer (Tau Brain `research/chat-parallel-tool-calls-harness-comparison.md`): does a call
 * change state another call can observe, and may it run before the message has ended?
 *
 * - `shared`: it changes nothing another call can observe. Reads, searches, builds and captures.
 * - `exclusive`: it changes project state. It runs alone, in call order, and may start while the response arrives.
 * - `sequential`: it puts something in front of the person or acts outside the project. As `exclusive`, and it
 *   starts only once the message has ended.
 *
 * @internal
 */
export type FirstPartyToolDefinition = HostToolDefinition & { readonly executionMode: HostToolExecutionMode };
