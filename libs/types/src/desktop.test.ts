import { describe, expect, it } from 'vitest';
import { permissionChatIdOf, permissionOperationOf } from '#desktop.js';

/* Branded ids ID2: the permission bridge keys a chat's mode by its id, read off the wire through the chat id kind. */
describe('permissionChatIdOf', () => {
  it('should read a chat id the chat id kind admits', () => {
    expect(permissionChatIdOf('chat_V1StGXR8Z5jdHi6BmyT0a')).toBe('chat_V1StGXR8Z5jdHi6BmyT0a');
    expect(permissionChatIdOf('chat-1')).toBe('chat-1');
  });

  it.each([
    ['a path separator', 'chat/legacy'],
    ['a space', 'chat legacy'],
    ['a dot', '..'],
    ['nothing', ''],
    ['more than 128 characters', 'c'.repeat(129)],
    ['a number', 7],
    ['undefined', undefined],
  ])('should refuse %s', (_case, value) => {
    expect(permissionChatIdOf(value)).toBeUndefined();
  });

  it('should refuse a chat operation whose chat id is refused', () => {
    expect(
      permissionOperationOf({ operation: 'chat-mode', projectRoot: '/projects/one', chatId: 'chat/legacy' }),
    ).toBeUndefined();
    expect(permissionOperationOf({ operation: 'chat-mode', projectRoot: '/projects/one', chatId: 'chat_1' })).toEqual({
      operation: 'chat-mode',
      projectRoot: '/projects/one',
      chatId: 'chat_1',
    });
  });
});
