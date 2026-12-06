import type { z } from 'zod';
import type { toolExecutionErrorSchema } from '#schemas/tool-error.schema.js';
import type { UIToolInvocation } from 'ai';
import type { toolName, toolMode } from '#constants/tool.constants.js';
import type { uiMessageTools } from '#schemas/tool-input.registry.js';

// =============================================================================
// Tool Error Types
// =============================================================================

/**
 * Structured error returned to LLM when tool execution times out.
 * @public
 */
export type ToolTimeoutError = Extract<ToolExecutionError, { errorCode: 'TOOL_EXECUTION_TIMEOUT' }>;

/**
 * Structured error returned to LLM when client disconnects during tool execution.
 * @public
 */
export type ToolDisconnectedError = Extract<ToolExecutionError, { errorCode: 'CLIENT_DISCONNECTED' }>;

/**
 * Structured error returned to LLM when no client is connected.
 * @public
 */
export type ToolNoConnectionError = Extract<ToolExecutionError, { errorCode: 'NO_CLIENT_CONNECTION' }>;

/**
 * Structured validation error returned to LLM when tool input validation fails.
 * The LLM can use this information to understand what went wrong and potentially retry.
 * @public
 */
export type ToolInputValidationError = Extract<ToolExecutionError, { errorCode: 'TOOL_INPUT_VALIDATION_FAILED' }>;

/**
 * Structured validation error returned to LLM when tool output validation fails.
 * The LLM can use this information to understand what went wrong and potentially retry.
 * @public
 */
export type ToolOutputValidationError = Extract<ToolExecutionError, { errorCode: 'TOOL_OUTPUT_VALIDATION_FAILED' }>;

/**
 * Combined validation error type for both input and output validation failures.
 * @public
 */
export type ToolValidationError = ToolInputValidationError | ToolOutputValidationError;

/**
 * Generic tool execution error for unexpected failures.
 * Used when a tool throws an error that doesn't fit other categories.
 * @public
 */
export type ToolGenericExecutionError = Extract<ToolExecutionError, { errorCode: 'TOOL_EXECUTION_ERROR' }>;

/**
 * Structured error for when the user interrupts a tool mid-execution.
 * Used on both client (finalizeInterruptedToolParts) and server (orphaned tool call sanitizer).
 * @public
 */
export type ToolUserInterruptedError = Extract<ToolExecutionError, { errorCode: 'USER_INTERRUPTED' }>;

/**
 * Chat SSE/stream ended before the tool invocation could complete (non-transport
 * structured API failure). Distinct from {@link ToolDisconnectedError} (transport).
 * @public
 */
export type ToolStreamError = Extract<ToolExecutionError, { errorCode: 'STREAM_ERROR' }>;

/**
 * Structured error for a streamed tool call whose input reached the UI but whose
 * provider turn ended without a matching tool output.
 * @public
 */
export type ToolOrphanedToolCallError = Extract<ToolExecutionError, { errorCode: 'ORPHANED_TOOL_CALL' }>;

/**
 * Structured error for when a tool completes successfully but returns no results.
 * Common with web extraction (blocked pages, JS-rendered content, auth-gated sites).
 * Treated as a recoverable, expected case rather than a failure.
 * @public
 */
export type ToolNoResultsError = Extract<ToolExecutionError, { errorCode: 'TOOL_NO_RESULTS' }>;

/**
 * All possible structured tool errors including validation errors.
 * These are returned to the LLM so it can reason about errors.
 * @public
 */
export type ToolExecutionError = z.infer<typeof toolExecutionErrorSchema>;

// =============================================================================
// Tool Name Types
// =============================================================================

/** @public */
export type ToolName = (typeof toolName)[keyof typeof toolName];

/**
 * The tool mode. One of:
 * - none: No tools are allowed
 * - auto: Let AI decide which tools to use
 * - any: Require tool use (all available)
 * - custom: Make these tools available
 * @public
 */
export type ToolMode = (typeof toolMode)[keyof typeof toolMode];

/**
 * The tool selection is either a tool mode or an array of tool names.
 * @public
 */
export type ToolSelection = ToolMode | ToolName[];

/**
 * The schema pair that a static tool registers for durable UI parts.
 * @public
 */
export type UiMessageToolSchemas = { readonly inputSchema: z.ZodType; readonly outputSchema: z.ZodType };

/**
 * Derives AI SDK UI tool types from a registry of schema pairs. `input` and `output` are the schemas' parsed (output)
 * types, which is what `safeValidateUiMessages` admits into a durable part.
 * @public
 */
export type UiToolsOf<Registry extends Record<string, UiMessageToolSchemas>> = {
  [Name in keyof Registry & string]: {
    input: z.output<Registry[Name]['inputSchema']>;
    output: z.output<Registry[Name]['outputSchema']>;
  };
};

/**
 * Typed UI tools for every static tool, derived from {@link uiMessageTools} so the schemas stay the single source of
 * truth for part types (TPI-10).
 * @public
 */
export type MyTools = UiToolsOf<typeof uiMessageTools>;

/**
 * Type-safe tool invocation for a specific tool.
 * Wraps UIToolInvocation with the correct input/output types from MyTools.
 *
 * Usage: ToolInvocation<typeof toolName.readFile>
 * @public
 */
export type ToolInvocation<T extends keyof MyTools> = UIToolInvocation<MyTools[T]>;
