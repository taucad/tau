import { describe, expect, it } from 'vitest';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';

import { chatIdSchema, chatStartupRequestIdSchema, generateChatId, generateChatStartupRequestId } from '#chat-id.js';

/* A chat id is chosen by its client (`tau agent run chat-1`) as often as a page mints one, so it is opaque: bounded,
 * one storage path segment, and a kind of its own. */
describe('chat ids', () => {
  it('should mint a chat id under the chat prefix that parses as a chat id', () => {
    const chatId = generateChatId();

    expect(chatId).toMatch(/^chat_[\dA-Za-z]{21}$/u);
    expect(chatIdSchema.safeParse(chatId).success).toBe(true);
  });

  it.each(['chat-1', 'tau-live-openai-m3x', '00000000-0000-4000-8000-000000000000', 'c'.repeat(128)])(
    'should accept a chat id a client chose: %s',
    (chatId) => {
      expect(chatIdSchema.parse(chatId)).toBe(chatId);
    },
  );

  it.each([
    ['a space', 'my chat', ['invalid_format']],
    ['a path', '../escape', ['invalid_format']],
    ['an empty id', '', ['too_small', 'invalid_format']],
    ['129 characters', 'c'.repeat(129), ['too_big']],
    ['a whole dot', '.', ['invalid_format']],
    ['a whole double dot', '..', ['invalid_format']],
  ])('should refuse a chat id with %s', (_case, chatId, codes) => {
    const result = chatIdSchema.safeParse(chatId);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(codes);
  });
});

/* A startup request is minted by the page and stored only in its chat's record, so it has the strict `csr_` format; one
 * minted under the `req_` prefix it once shared with HTTP requests is not read as one (R6). */
describe('chat startup request ids', () => {
  it('should mint a startup request id under its own prefix that parses as one', () => {
    const requestId = generateChatStartupRequestId();

    expect(requestId).toMatch(/^csr_[\dA-Za-z]{21}$/u);
    expect(chatStartupRequestIdSchema.safeParse(requestId).success).toBe(true);
  });

  it.each([
    ['a startup request minted under the request prefix', examplePrefixedId(idPrefix.request, 'old')],
    ['a chat id', examplePrefixedId(idPrefix.chat, 'chat')],
    ['a short body', 'csr_short'],
    ['an empty id', ''],
  ])('should refuse %s', (_case, requestId) => {
    expect(chatStartupRequestIdSchema.safeParse(requestId).success).toBe(false);
  });
});
