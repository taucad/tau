/**
 * Focus machine rows for the chat focus gives a session (plan § 4 A5a; README rules 2 and 13; I18): a late chat
 * resolution is matched to the chat it answers, and a person's open that asked the library first keeps the chat.
 * Split from `focus.machine.test.ts` to keep each file within the line limit.
 */
import { testChatId } from '#services/agent-ids.fixture.js';
import { describe, expect, it } from 'vitest';
import { createFocusHarness } from '#machines/focus.machine.test.fixture.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const keyA = routeKeyFixture('a');
const keyB = routeKeyFixture('b');

describe('focus: the chat a session is given', () => {
  it('should ignore a late chat resolution for a chat the route has already switched away from (I18)', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA, { chatId: testChatId('chat-x') });
    harness.ready('r1', keyA);
    harness.loaded();
    harness.facts(keyA, 'live');
    harness.settleOpen('live');
    harness.route('r2', keyA, { chatId: testChatId('chat-y') });
    harness.send({
      type: 'focusedChatResolved',
      routeKey: keyA,
      requestedChatId: testChatId('chat-x'),
      chatId: testChatId('chat-x'),
    });

    expect(harness.state()).toBe('focused');
    expect(harness.sent.route).toEqual([]);
    expect(harness.context().kept[keyA]?.chatId).toBe('chat-y');
    expect(harness.context().forwarded[keyA]?.chatId).toBe('chat-y');
  });

  it("should carry the route's chat in a person's open that asked the library first", () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA, { chatId: testChatId('chat-y') });
    harness.ready('r1', keyA);
    harness.loaded();
    harness.facts(keyA, 'live');
    harness.settleOpen('live');
    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.send({ type: 'openRequested', routeKey: keyA });
    const asked = harness.lastAsked();
    harness.ready('r1', keyA, 1);
    harness.ready(asked.requestId, keyA, 1);

    expect(harness.lastOpen().request).toMatchObject({ chatId: 'chat-y', epoch: 1 });
    expect(harness.context().kept[keyA]?.chatId).toBe('chat-y');
  });

  it("should spawn the reopened session with the route's chat when the person reopens after a library change", () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA, { chatId: testChatId('chat-y') });
    harness.ready('r1', keyA);
    harness.loaded();
    harness.facts(keyA, 'live');
    harness.settleOpen('live');
    harness.facts(keyA, 'absent');
    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.send({ type: 'openRequested', routeKey: keyA });
    const asked = harness.lastAsked();
    harness.ready(asked.requestId, keyA, 1);

    expect(harness.lastOpen()).toMatchObject({ routeKey: keyA, request: { chatId: 'chat-y', epoch: 1 } });
  });

  it('should ignore a resolution of the old chat while the starting session has not been given the new one (I18)', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA, { chatId: testChatId('chat-x') });
    harness.ready('r1', keyA);
    harness.loaded();
    harness.settleOpen('live');
    harness.facts(keyA, 'starting');
    harness.route('r2', keyA, { chatId: testChatId('chat-y') });
    harness.send({
      type: 'focusedChatResolved',
      routeKey: keyA,
      requestedChatId: testChatId('chat-x'),
      chatId: testChatId('chat-x'),
    });

    expect(harness.sent.route).toEqual([]);
    expect(harness.context().kept[keyA]?.chatId).toBe('chat-y');
  });

  it('should ignore a resolution of the old chat while its open is still unanswered (I18)', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA, { chatId: testChatId('chat-x') });
    harness.ready('r1', keyA);
    harness.loaded();
    harness.facts(keyA, 'live');
    harness.route('r2', keyA, { chatId: testChatId('chat-y') });
    harness.send({
      type: 'focusedChatResolved',
      routeKey: keyA,
      requestedChatId: testChatId('chat-x'),
      chatId: testChatId('chat-x'),
    });

    expect(harness.sent.route).toEqual([]);
  });

  it("should show a chat the person picks in the editor after the URL took the session's chat", () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.send({ type: 'focusedChatResolved', routeKey: keyA, chatId: testChatId('chat-9') });
    harness.route('r2', keyA, { chatId: testChatId('chat-9') });
    harness.send({
      type: 'focusedChatResolved',
      routeKey: keyA,
      requestedChatId: testChatId('chat-9'),
      chatId: testChatId('chat-10'),
    });

    expect(harness.sent.route.at(-1)).toEqual({ type: 'chatShown', routeKey: keyA, chatId: 'chat-10' });
    expect(harness.context().kept[keyA]?.chatId).toBe('chat-10');
  });

  it("should show the editor's correction of the route's chat before the session was given that chat", () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA, { chatId: testChatId('chat-x') });
    harness.ready('r1', keyA);
    harness.loaded();
    harness.route('r2', keyA, { chatId: testChatId('chat-y') });
    harness.send({
      type: 'focusedChatResolved',
      routeKey: keyA,
      requestedChatId: testChatId('chat-y'),
      chatId: testChatId('chat-z'),
    });

    expect(harness.sent.route).toEqual([{ type: 'chatShown', routeKey: keyA, chatId: 'chat-z' }]);
  });

  it("should not show B's late chat correction once the route has gone back to A (I2, A0.1 report-only row)", () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    harness.facts(keyB, 'live');
    harness.settleOpen('live');
    /* The person clicks back to A before B's editor resolves its chat; B's correction lands afterwards. */
    harness.route('r3', keyA);
    harness.send({ type: 'focusedChatResolved', routeKey: keyB, chatId: testChatId('chat-b') });

    expect(harness.sent.route.filter((command) => command['routeKey'] === keyB)).toEqual([]);
    expect(harness.context().kept[keyB]?.chatId).toBeUndefined();
  });

  it("should take a same-project request's workspace into the request it keeps", () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyA, { slugs: { workspaceSlug: 'moved', projectSlug: keyA } });

    expect(harness.context().kept[keyA]?.workspace).toBe('moved');
  });
});
