import { describe, expect, it } from 'vitest';

import type { ContentBlock } from '@agentclientprotocol/sdk';
import type { JsonObject } from '@taucad/agent-host';
import { externalReplyStyleBlock } from '@taucad/chat/prompts/user-facing-prose';

import { carriesReplyStyle, replyStyleBlock, replyStyleSent, replyStyleSessionField } from '#acp/reply-style.js';

describe('the reply-style block of an external agent', () => {
  it('should be an embedded markdown resource that carries the shared text under its own uri', () => {
    expect(replyStyleBlock).toEqual({
      type: 'resource',
      resource: { uri: 'tau://reply-style', mimeType: 'text/markdown', text: externalReplyStyleBlock },
    });
  });

  it('should name the record field the session mark is written under', () => {
    expect(replyStyleSessionField).toBe('acpReplyStyleSessionId');
  });
});

describe('carriesReplyStyle', () => {
  const words: ContentBlock = { type: 'text', text: 'a bracket for a 20 mm tube' };
  const snapshot: ContentBlock = {
    type: 'resource',
    resource: { uri: 'tau://snapshot', mimeType: 'application/json', text: '{}' },
  };

  it('should find the block among the blocks of a prompt', () => {
    expect(carriesReplyStyle([words, snapshot, replyStyleBlock])).toBe(true);
  });

  it.each([
    { name: 'no block', blocks: [] },
    { name: 'the person’s words and other resources', blocks: [words, snapshot] },
    { name: 'text that only names the uri', blocks: [{ type: 'text', text: 'tau://reply-style' }] },
  ] satisfies ReadonlyArray<{ name: string; blocks: ContentBlock[] }>)(
    'should find none in a prompt with $name',
    ({ blocks }) => {
      expect(carriesReplyStyle(blocks)).toBe(false);
    },
  );
});

describe('replyStyleSent', () => {
  it('should say a session has the block when the mark names the session of the record', () => {
    expect(replyStyleSent({ acpSessionId: 'session-1', acpReplyStyleSessionId: 'session-1' })).toBe(true);
  });

  const owed: ReadonlyArray<{ readonly name: string; readonly record: JsonObject | undefined }> = [
    { name: 'a chat with no session record', record: undefined },
    { name: 'a record with no mark', record: { acpSessionId: 'session-1' } },
    {
      name: 'a mark an earlier session left',
      record: { acpSessionId: 'session-2', acpReplyStyleSessionId: 'session-1' },
    },
    { name: 'a mark with no session to compare it with', record: { acpReplyStyleSessionId: 'session-1' } },
    { name: 'an empty session id', record: { acpSessionId: '', acpReplyStyleSessionId: '' } },
    { name: 'a mark that is not a session id', record: { acpSessionId: 'session-1', acpReplyStyleSessionId: true } },
  ];

  it.each(owed)('should say the block is still owed for $name', ({ record }) => {
    expect(replyStyleSent(record)).toBe(false);
  });
});
