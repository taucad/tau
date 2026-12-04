/**
 * An external agent's own name for one of its tool calls.
 *
 * The host reads the agent's programmatic name into the call's `nativeName`
 * (`acpNativeToolNamePaths`): ACP's `name`, Claude's `_meta.claudeCode.toolName`,
 * Grok Build's `_meta["x.ai/tool"].name`, Codex's `rawInput.tool`. Calls recorded
 * before the host read Grok's key still carry it in their `meta`, so it is read
 * from there as well. Every surface that recognises a call by name (a question,
 * a task list) reads it through here, never by title.
 */

import type { MyMessagePart } from '@taucad/chat';
import { isRecord } from '@taucad/utils/schema';

/**
 * The agent's own name for an external call.
 *
 * @param part - Any assistant message part.
 * @returns The recorded native name, else Grok's canonical one from the call's metadata, else `undefined`.
 */
export const agentToolName = (part: MyMessagePart): string | undefined => {
  const tau =
    part.type === 'dynamic-tool' && isRecord(part.toolMetadata?.['tau']) ? part.toolMetadata['tau'] : undefined;
  const nativeName = tau?.['nativeName'];
  if (typeof nativeName === 'string' && nativeName !== '') {
    return nativeName;
  }
  const grokTool = isRecord(tau?.['meta']) ? tau['meta']['x.ai/tool'] : undefined;
  return isRecord(grokTool) && typeof grokTool['name'] === 'string' && grokTool['name'] !== ''
    ? grokTool['name']
    : undefined;
};
