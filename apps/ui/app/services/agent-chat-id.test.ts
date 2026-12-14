import { describe, expect, it } from 'vitest';
import { commandableChatIdOf, hostChatIdOf } from '#services/agent-chat-id.js';

describe('agent chat ids (branded ids ID2)', () => {
  it('should hand over a chat id the page minted as it is', () => {
    expect(hostChatIdOf('chat_V1StGXR8Z5jdHi6BmyT0a')).toBe('chat_V1StGXR8Z5jdHi6BmyT0a');
    expect(commandableChatIdOf('chat_V1StGXR8Z5jdHi6BmyT0a')).toBe('chat_V1StGXR8Z5jdHi6BmyT0a');
  });

  it('should refuse a stored chat id the agent host does not accept, rather than send it (OQ-B5)', () => {
    expect(hostChatIdOf('my chat')).toBeUndefined();
    expect(hostChatIdOf('../chat')).toBeUndefined();
    expect(() => commandableChatIdOf('my chat')).toThrow(expect.objectContaining({ code: 'CHAT_ID_INVALID' }));
    expect(() => commandableChatIdOf('my chat')).toThrow('Start a new chat.');
  });
});
