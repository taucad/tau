/**
 * The reply-style block an external agent is sent under the `human` prose style (agent user-facing prose blueprint,
 * C9), and the mark that says which vendor session has it.
 *
 * Codex, Claude and Grok run their own harness, so none of Tau's system prompt reaches them. What tells them who reads
 * their replies is one block, `tau://reply-style`, the last of Tau's blocks in a prompt. It costs about 900 tokens of
 * the person's own vendor quota, so a vendor session is sent it once: the session machine writes the session's id into
 * the chat's record when a prompt that carries the block is sent, and the runner leaves the block out of every later
 * prompt of that session.
 */

import type { ContentBlock } from '@agentclientprotocol/sdk';
import type { JsonObject } from '@taucad/agent-host';
import { externalReplyStyleBlock, externalReplyStyleUri } from '@taucad/chat/prompts/user-facing-prose';

/**
 * The record field that names the vendor session whose prompt carried the block. It is compared with the record's
 * `acpSessionId`, so a mark left by an earlier session never counts for the one that replaced it.
 */
export const replyStyleSessionField = 'acpReplyStyleSessionId';

/** The block itself: an embedded text resource, like the rest of Tau's context. */
export const replyStyleBlock: ContentBlock = {
  type: 'resource',
  resource: { uri: externalReplyStyleUri, mimeType: 'text/markdown', text: externalReplyStyleBlock },
};

/**
 * Whether a prompt carries the block, read off the blocks the turn was lent with.
 *
 * @param blocks - The prompt's content blocks, before they are reduced to what the agent can receive.
 * @returns `true` when one of them is the reply-style resource.
 */
export const carriesReplyStyle = (blocks: readonly ContentBlock[]): boolean =>
  blocks.some((block) => block.type === 'resource' && block.resource.uri === externalReplyStyleUri);

/**
 * Whether the session a record names has been sent the block.
 *
 * @param record - The chat's session record as the turn read it, or nothing for a chat with no session yet.
 * @returns `true` when the record's mark names the record's own session.
 */
export const replyStyleSent = (record: JsonObject | undefined): boolean => {
  const sessionId = record?.['acpSessionId'];
  return typeof sessionId === 'string' && sessionId !== '' && record?.[replyStyleSessionField] === sessionId;
};
