import { exampleId } from '@taucad/ids/testing';
import { describe, expect, it } from 'vitest';
import { chatIdSchema } from '#chat-id.js';
import { chatIdOfName, chatIdsOfNames, chatNameSchema, legacyChatNameSchema, parseChatName } from '#stored-chat-id.js';
import type { ChatId } from '#chat-id.js';

const exampleChatId = (seed: string): ChatId => exampleId(chatIdSchema, seed);

describe('stored chat names', () => {
  it('reads a chat id as a chat id', () => {
    expect(parseChatName('chat_one')).toBe(exampleChatId('chat_one'));
    expect(chatIdOfName(exampleChatId('chat_one'))).toBe(exampleChatId('chat_one'));
  });

  /* What the agent-host wire took as a chat id before ID2c: any one path segment. */
  it.each(['my chat@1', 'chat+1', 'café', 'c'.repeat(129)])(
    'reads %j as the legacy name an earlier build wrote',
    (name) => {
      const parsed = parseChatName(name);
      expect(parsed).toBe(legacyChatNameSchema.parse(name));
      expect(chatNameSchema.parse(name)).toBe(name);
      expect(parsed === undefined ? 'unread' : chatIdOfName(parsed)).toBeUndefined();
    },
  );

  it.each([undefined, 7, '', '.', '..', 'a/b', String.raw`a\b`])('reads %j as no chat name', (value) => {
    expect(parseChatName(value)).toBeUndefined();
    expect(chatNameSchema.safeParse(value).success).toBe(false);
  });

  /* A page is told only of chats it can open, which chat ids name; the legacy chat is kept, not announced. */
  it('announces only the chat ids among chat names', () => {
    expect(
      chatIdsOfNames([exampleChatId('chat-1'), legacyChatNameSchema.parse('chat+1'), exampleChatId('chat-2')]),
    ).toEqual([exampleChatId('chat-1'), exampleChatId('chat-2')]);
  });
});
