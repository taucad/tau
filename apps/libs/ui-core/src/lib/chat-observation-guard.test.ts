// @vitest-environment jsdom
import { chatIdSchema } from '@taucad/project-core/chat-id';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chatObservationConflict,
  isUnownedChatObservation,
  quarantineChatObservation,
  registrationProbeChatId,
} from '#lib/chat-observation-guard.js';

const quarantineStorageKey = 'tau.chat-observation-quarantine';
const kept = chatIdSchema.parse('chat_kept');
const crashed = chatIdSchema.parse('chat_crashed');

describe('chat-observation-guard', () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should never let the registration probe be observed', () => {
    expect(isUnownedChatObservation(registrationProbeChatId)).toBe(true);
    expect(isUnownedChatObservation(kept)).toBe(false);
  });

  it('should skip a chat this tab quarantined, and only that chat', () => {
    quarantineChatObservation(crashed);
    expect(isUnownedChatObservation(crashed)).toBe(true);
    expect(isUnownedChatObservation(kept)).toBe(false);
  });

  /* Branded ids ID2 (OQ-B5): the stored list is read back through the chat id kind, so an entry it refuses names no
   * chat to skip and is dropped when the list is next written. */
  it('should drop a stored entry the chat id kind refuses, keeping the ones it admits', () => {
    globalThis.sessionStorage.setItem(quarantineStorageKey, JSON.stringify(['chat/legacy', 'chat_kept', 7]));
    expect(isUnownedChatObservation(kept)).toBe(true);

    quarantineChatObservation(crashed);
    expect(JSON.parse(globalThis.sessionStorage.getItem(quarantineStorageKey) ?? '[]')).toEqual([
      'chat_kept',
      'chat_crashed',
    ]);
  });

  it('should read nothing from a stored list that is not JSON', () => {
    globalThis.sessionStorage.setItem(quarantineStorageKey, '{not json');
    expect(isUnownedChatObservation(kept)).toBe(false);
  });

  it('should parse the stored list once per storage read, and again only when it changes', () => {
    /* The module caches its last read by the raw stored string, across tests: a raw string no other test stores, so
     * this one's first read parses whatever ran before it. */
    globalThis.sessionStorage.setItem(quarantineStorageKey, '[ "chat_kept" ]');
    const parse = vi.spyOn(JSON, 'parse');

    expect(isUnownedChatObservation(kept)).toBe(true);
    expect(isUnownedChatObservation(crashed)).toBe(false);
    expect(isUnownedChatObservation(kept)).toBe(true);
    expect(parse).toHaveBeenCalledOnce();

    quarantineChatObservation(crashed);
    expect(isUnownedChatObservation(crashed)).toBe(true);
    expect(isUnownedChatObservation(kept)).toBe(true);
    expect(parse).toHaveBeenCalledTimes(2);
  });

  it('should name the chat of a cross-project observation error only when it is a chat id', () => {
    expect(
      chatObservationConflict(new Error('Chat chat_kept is already observed in project proj_one000000000000000000.')),
    ).toEqual({ chatId: 'chat_kept', projectId: 'proj_one000000000000000000' });
    expect(chatObservationConflict(new Error('Chat chat/legacy is already acquired in project proj_one.'))).toBe(
      undefined,
    );
    expect(chatObservationConflict('Chat chat_kept is already observed in project proj_one.')).toBeUndefined();
  });
});
