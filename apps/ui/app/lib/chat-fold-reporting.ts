/* eslint-disable @typescript-eslint/naming-convention -- Sentry tag and context keys are snake_case wire names. */
import type { MyUIMessage } from '@taucad/chat';
import { toolPartLabel } from '#lib/chat-part-reporting.js';
import { reportUiError } from '#lib/error-reporting.js';

/*
 * Chat fold reports (chat tool part isolation blueprint R8, WP6). The transcript fold settles a tool output that
 * arrived before its call's input as `output-error` (`ORPHANED_TOOL_CALL`) and counts it
 * (`ChunkReduction.settledWithoutInput`); a count above zero means the output-before-input producer recurred. Each
 * such call is reported once per page as `chat.tool_output_before_input` at `warning`, grouped by tool, with the
 * blueprint's "Sentry behaviour" rules: an allowlisted tool label, random ids in a context only, a fixed message and
 * no chat content (agent-observability policy § 5). Loaded with the first such fold only, never on Home's path.
 */

const event = 'chat.tool_output_before_input';
const orphanedCode = 'ORPHANED_TOOL_CALL';
const idPattern = /^[\w.:-]{1,128}$/u;

/** Keys this page has reported, so a fold reduced again (a retired overlay, a rewrite) reports nothing new. */
const reportedKeys = new Set<string>();

/** A tool output the fold settled before its input, as Sentry sees it: a fixed message, never the part's content. */
export class ToolOutputBeforeInputError extends Error {
  public override readonly name = 'ToolOutputBeforeInputError';

  public constructor() {
    super('Tool output arrived before its input');
  }
}

type MessagePart = MyUIMessage['parts'][number];

/** Whether the fold settled this part for an output that arrived before its input (its fixed `ORPHANED_TOOL_CALL`). */
const isSettledWithoutInput = (part: MessagePart): part is Extract<MessagePart, { toolCallId: string }> => {
  if (!('toolCallId' in part) || part.state !== 'output-error' || part.input !== undefined) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(part.errorText);
    return typeof parsed === 'object' && parsed !== null && Reflect.get(parsed, 'errorCode') === orphanedCode;
  } catch {
    return false;
  }
};

const reportableId = (id: string | undefined): string | undefined =>
  id !== undefined && idPattern.test(id) ? id : undefined;

/**
 * Report the tool calls a fold settled before their input, each once per page: as `chat.tool_output_before_input`
 * at `warning`, grouped by the allowlisted tool label, with the message and call ids and the fold's new count as the
 * `tau_chat_fold` context. A fold whose message names no such call (it cannot, today) is reported once per page with
 * the count alone.
 *
 * @param message - The message the fold showed, or `undefined` when it showed none.
 * @param count - How many outputs this fold settled before their input (the reduction's new `settledWithoutInput`).
 * @returns When every report has been handed to `reportUiError`.
 */
export const reportToolOutputBeforeInput = async (message: MyUIMessage | undefined, count: number): Promise<void> => {
  if (!(count > 0)) {
    return;
  }
  const messageId = reportableId(message?.id);
  const calls = (message?.parts ?? []).filter((part) => isSettledWithoutInput(part));
  const reports = (calls.length === 0 ? [undefined] : calls).map(async (part) => {
    const toolCallId = reportableId(part?.toolCallId);
    const dedupeKey = part === undefined ? event : [event, messageId ?? '', toolCallId ?? ''].join(':');
    if (reportedKeys.has(dedupeKey)) {
      return;
    }
    reportedKeys.add(dedupeKey);
    const { tool, toolKind } = part === undefined ? { tool: 'unknown', toolKind: 'unknown' } : toolPartLabel(part);
    await reportUiError(new ToolOutputBeforeInputError(), {
      level: 'warning',
      fingerprint: [event, tool],
      tags: { tau_event: event, tool, tool_kind: toolKind },
      contexts: {
        tau_chat_fold: {
          ...(messageId === undefined ? {} : { message_id: messageId }),
          ...(toolCallId === undefined ? {} : { tool_call_id: toolCallId }),
          settled_without_input: count,
        },
      },
      dedupeKey,
    });
  });
  await Promise.all(reports);
};
