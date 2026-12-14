/**
 * Focus machine rows (plan § 4 A5a; lane brief "A5a", Tests). Each row scripts the ports through the shared harness
 * and asserts what focus sent, where it is and what the route-state selector derives.
 *
 * Path table (the shortest path to each state value; `focus.machine.totality.test.ts` keeps it current):
 *
 * 1. `idle`: initial
 * 2. `resolving`: `routeRequested` for a project
 * 3. `opening.pending`: then a ready `accessAnswered`
 * 4. `held`: or a held `accessAnswered`
 * 5. `opening.live`: then `sessionFacts` live and the open's `openSettled` live
 * 6. `focused`: then `moduleLoaded` with both facts settled
 * 7. `leaving`: then a request for another project and its ready answer
 * 8. `flushFailed`: then the leave flush fails
 */
import type { ChatId } from '@taucad/project-core/chat-id';
import { testChatId } from '#services/agent-ids.fixture.js';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { describe, expect, it } from 'vitest';
import type { FocusRegistryCommand } from '#machines/focus.machine.js';
import { createFocusHarness, projectFixture, slugsOf } from '#machines/focus.machine.test.fixture.js';
import type { FocusHarness } from '#machines/focus.machine.test.fixture.js';
import { selectProjectRouteState } from '#machines/focus.route-state.js';
import type { FocusRegistryView } from '#machines/focus.route-state.js';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const keyA = routeKeyFixture('a');
const keyB = routeKeyFixture('b');
const keyC = routeKeyFixture('c');
const keyD = routeKeyFixture('d');
const keyX = routeKeyFixture('x');

const liveStatus = {
  state: 'live',
  runs: 0,
  dirty: false,
  pushed: true,
  pending: 0,
  availability: 'settled',
} as const;

/** The registry's view with `routeKeys` live. */
const registryWith = (...routeKeys: WorkingCopyId[]): FocusRegistryView => ({
  status: Object.fromEntries(routeKeys.map((routeKey) => [routeKey, liveStatus])),
  closed: {},
});

/** What the selector derives for the committed project `routeKey` and chat, with the `live` sessions live. */
const routeState = (
  harness: FocusHarness,
  routeKey: WorkingCopyId,
  { live = [], chatId }: Readonly<{ live?: readonly WorkingCopyId[]; chatId?: ChatId }> = {},
): string | undefined =>
  selectProjectRouteState(harness.focus.getSnapshot(), registryWith(...live), {
    slugs: slugsOf(routeKey),
    routeKey,
    chatId,
  })?.kind;

const registryOf = (harness: FocusHarness, type: FocusRegistryCommand['type']) => harness.ofType('registry', type);

describe('focus: the route gate rows of A0.2', () => {
  it('should retry a failed leave flush and move once the retry settles', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    harness.settleFlush(false);

    expect(harness.state()).toBe('flushFailed');
    expect(harness.opens().map((open) => open.routeKey)).toEqual([keyA]);

    harness.send({ type: 'retry' });

    expect(harness.ofType('flush', 'leaveFlushAsked')).toHaveLength(2);
    expect(harness.state()).toBe('leaving');

    harness.settleFlush(true);

    expect(harness.opens().map((open) => open.routeKey)).toEqual([keyA, keyB]);
    expect(harness.state()).toEqual({ opening: 'pending' });
  });

  it('should retry a failed access check with the same request and open on its answer', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.answer('r1', { status: 'error', message: 'Tau could not check this project. Try again.' });

    expect(harness.state()).toBe('held');
    expect(routeState(harness, keyA)).toBe('access-error');

    harness.send({ type: 'retry' });

    expect(harness.ofType('library', 'accessAsked')).toEqual([
      { type: 'accessAsked', requestId: 'r1', routeKey: keyA },
      { type: 'accessAsked', requestId: 'r1', routeKey: keyA },
    ]);

    harness.ready('r1', keyA);

    expect(harness.lastOpen()).toMatchObject({ type: 'open', routeKey: keyA });
  });

  it('should open only the latest destination when a second navigation lands during the first leave flush', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    const first = harness.lastFlush();
    harness.route('r3', keyC);
    harness.ready('r2', keyB);
    harness.settleFlush(true, first.requestId);

    expect(harness.opens().map((open) => open.routeKey)).toEqual([keyA]);

    harness.ready('r3', keyC);

    expect(harness.opens().map((open) => open.routeKey)).toEqual([keyA, keyC]);
    // One flush of the session being left, kept across the second navigation.
    expect(harness.ofType('flush', 'leaveFlushAsked')).toEqual([first]);
  });

  it('should open nothing when the leave flush settles while the newest destination is still checking access', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    harness.route('r3', keyC);
    harness.settleFlush(true);

    expect(harness.state()).toBe('resolving');
    expect(harness.opens()).toHaveLength(1);
  });

  it('should drop an access answer that a library revision superseded while it was resolving', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.ready('r1', keyA, 0);

    expect(harness.state()).toBe('resolving');
    expect(harness.opens()).toEqual([]);
    expect(harness.ofType('library', 'accessAsked')).toHaveLength(2);

    harness.ready('r1', keyA, 1);

    expect(harness.lastOpen().request.epoch).toBe(1);
  });

  it('should keep the project being left, open nothing and send no close while a failed leave flush blocks the move (I3)', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    harness.settleFlush(false);

    expect(harness.state()).toBe('flushFailed');
    expect(harness.context().on).toBe(keyA);
    expect(harness.opens()).toHaveLength(1);
    expect(harness.sent.registry.some((command) => command.type === 'close')).toBe(false);
    expect(routeState(harness, keyB, { live: [keyA] })).toBe('flush-error');
  });
});

describe('focus: requests', () => {
  it('should ignore an answer for a superseded request (I18)', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.route('r2', keyB);

    expect(harness.ofType('library', 'accessCancelled')).toEqual([{ type: 'accessCancelled', requestId: 'r1' }]);

    harness.ready('r1', keyA);

    expect(harness.state()).toBe('resolving');
    expect(harness.opens()).toEqual([]);

    harness.ready('r2', keyB);

    expect(harness.opens().map((open) => open.routeKey)).toEqual([keyB]);
  });

  it('should not retry a failed leave flush on a library change (programme control ruling; named change)', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    harness.settleFlush(false);
    harness.send({ type: 'libraryChanged', revision: 1 });

    expect(harness.state()).toBe('flushFailed');
    expect(harness.ofType('flush', 'leaveFlushAsked')).toHaveLength(1);
    expect(harness.ofType('library', 'accessAsked')).toHaveLength(2);
  });

  it("should keep the left project's flush obligation through a held answer", () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.answer('r2', { status: 'unavailable' });

    expect(harness.state()).toBe('held');
    expect(harness.ofType('flush', 'leaveFlushAsked')).toEqual([]);
    expect(harness.context().leave).toEqual({ routeKey: keyA, flush: 'none' });

    harness.route('r3', keyC);
    harness.ready('r3', keyC);

    expect(harness.lastFlush().routeKey).toBe(keyA);
    expect(harness.opens().map((open) => open.routeKey)).toEqual([keyA]);

    harness.settleFlush(true);

    expect(harness.opens().map((open) => open.routeKey)).toEqual([keyA, keyC]);
  });

  it("should settle in flushFailed when a failed child's producers reject the leave flush", () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.facts(keyA, 'failed');
    harness.route('r2', keyB);
    harness.ready('r2', keyB);

    expect(harness.lastFlush().routeKey).toBe(keyA);

    harness.settleFlush(false);

    expect(harness.state()).toBe('flushFailed');
    expect(harness.opens()).toHaveLength(1);
  });

  it('should move without a flush when the session being left closed while focus waited', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.facts(keyA, 'absent');
    harness.ready('r2', keyB);

    expect(harness.ofType('flush', 'leaveFlushAsked')).toEqual([]);
    expect(harness.opens().map((open) => open.routeKey)).toEqual([keyA, keyB]);
  });

  it('should keep one leave flush in flight across a return to the project being left', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    const first = harness.lastFlush();
    harness.route('r3', keyA);
    harness.ready('r3', keyA);
    harness.route('r4', keyB);
    harness.ready('r4', keyB);

    expect(harness.ofType('flush', 'leaveFlushAsked')).toEqual([first]);
    expect(harness.state()).toBe('leaving');

    harness.settleFlush(true, first.requestId);

    expect(harness.opens().at(-1)?.routeKey).toBe(keyB);
  });

  it('should flush the session being left on Home, settle idle, and block on a failure', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.home('r2');

    expect(harness.lastFlush().routeKey).toBe(keyA);
    expect(harness.state()).toBe('leaving');

    harness.settleFlush(true);

    expect(harness.state()).toBe('idle');

    const failing = createFocusHarness();
    failing.focusOn('r1', keyA);
    failing.home('r2');
    failing.settleFlush(false);

    expect(failing.state()).toBe('flushFailed');
  });

  it('should withdraw its waiting open when the person moves to another project', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleOpen('waiting');
    harness.route('r2', keyB);

    expect(registryOf(harness, 'cancelPendingOpen')).toHaveLength(1);
    expect(harness.context().pending).toBeUndefined();
  });

  it('should withdraw its waiting open and open again from the fresh answer after a library change', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleOpen('waiting');
    harness.send({ type: 'libraryChanged', revision: 1 });

    expect(registryOf(harness, 'cancelPendingOpen')).toHaveLength(1);
    expect(harness.opens()).toHaveLength(1);

    harness.ready('r1', keyA, 1);

    expect(harness.opens()).toHaveLength(2);
    expect(harness.lastOpen().request.epoch).toBe(1);
  });
});

describe('focus: the registry answers an open', () => {
  it('should send its open again from the fresh answer when the registry drops it, and when another open displaces it', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleOpen('waiting');
    // The registry drops a stale request before focus hears the library change: focus waits for that change.
    harness.settleOpen('dropped');

    expect(harness.opens()).toHaveLength(1);

    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.ready('r1', keyA, 1);

    expect(harness.opens()).toHaveLength(2);
    expect(harness.lastOpen().request.epoch).toBe(1);

    harness.settleOpen('waiting');
    harness.focus.send({ type: 'openRequested', routeKey: keyA });

    // A person's open of the project focus is opening takes the slot in place of focus's own (`FocusPending`).
    expect(harness.opens()).toHaveLength(3);
    expect(harness.context().open.openId).toBe(harness.lastOpen().requestId);
  });

  it('should wait for a person open of the project it is opening, and join when that open goes live', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleOpen('waiting');
    harness.send({ type: 'openRequested', routeKey: keyA });
    const person = harness.lastOpen();
    harness.settleOpen('waiting', person.requestId);
    harness.loaded();
    harness.facts(keyA, 'live');
    harness.settleOpen('live', person.requestId);

    expect(harness.state()).toBe('focused');
    expect(routeState(harness, keyA, { live: [keyA] })).toBe('editor');

    // A move withdraws the person's open waiting in the slot for the project focus was opening.
    const second = createFocusHarness();
    second.route('r1', keyA);
    second.ready('r1', keyA);
    second.settleOpen('waiting');
    second.send({ type: 'openRequested', routeKey: keyA });
    second.settleOpen('waiting', second.lastOpen().requestId);
    second.route('r2', keyB);

    expect(registryOf(second, 'cancelPendingOpen')).toHaveLength(1);
  });

  it('should withdraw its open from before a move when the registry says it waits after the move', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    const open = harness.lastOpen();
    harness.route('r2', keyB);
    harness.settleOpen('waiting', open.requestId);

    expect(registryOf(harness, 'cancelPendingOpen')).toHaveLength(1);
    expect(harness.context().pending).toBeUndefined();
  });

  it('should send its open again when its wait reply arrives after another open displaced the slot', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyB);
    harness.route('r2', keyA);
    harness.ready('r2', keyA);
    harness.settleFlush(true);
    const own = harness.lastOpen();
    harness.send({ type: 'openRequested', routeKey: keyB });
    const person = harness.lastOpen();
    harness.settleOpen('waiting', own.requestId);

    expect(harness.opens()).toHaveLength(3);

    // The person's touch answers after focus's wait on the ordered channel: that wait was displaced.
    harness.settleOpen('live', person.requestId);

    expect(harness.context().pending).toBeUndefined();
    expect(harness.lastOpen()).toMatchObject({ routeKey: keyA });
    expect(harness.lastOpen().requestId).not.toBe(own.requestId);
    expect(harness.context().open.openId).toBe(harness.lastOpen().requestId);
  });

  it('should send its open again when a person open of another project displaces it from the slot', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyB);
    harness.route('r2', keyA);
    harness.ready('r2', keyA);
    harness.settleFlush(true);
    harness.settleOpen('waiting');
    const waiting = harness.lastOpen();
    harness.send({ type: 'openRequested', routeKey: keyB });

    const opens = harness.opens().map((open) => open.routeKey);

    expect(opens.slice(-2)).toEqual([keyB, keyA]);
    expect(harness.lastOpen().requestId).not.toBe(waiting.requestId);
    expect(harness.context().pending).toBeUndefined();
  });

  it('should hold a session that could not start, and ask again on retry', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleOpen('start-failed');

    expect(harness.state()).toBe('held');
    expect(routeState(harness, keyA)).toBe('access-error');

    harness.send({ type: 'retry' });
    harness.ready('r1', keyA);

    expect(harness.opens()).toHaveLength(2);
  });

  /* The spec's `closed` view: the notice for a session that failed, which nobody closed, says the open failed. */
  it('should settle on the failed-session view when its open lands on a failed session (rule 10)', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.loaded();
    harness.facts(keyA, 'failed');
    harness.settleOpen('on-failed');

    expect(harness.state()).toBe('focused');
    expect(
      selectProjectRouteState(
        harness.focus.getSnapshot(),
        { status: { [keyA]: { ...liveStatus, state: 'failed' } }, closed: {} },
        { slugs: slugsOf(keyA), routeKey: keyA, chatId: undefined },
      )?.kind,
    ).toBe('session-failed');
  });

  it('should settle on the closed view when the session it opened closes before the join (rule 11)', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.facts(keyA, 'live');
    harness.settleOpen('live');
    harness.facts(keyA, 'absent');

    expect(harness.state()).toBe('focused');
    expect(routeState(harness, keyA)).toBe('closed');
    expect(harness.opens()).toHaveLength(1);
  });

  it('should withdraw and re-send its refused open, also when a person closes the session in the window (rule 12)', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.loaded();
    // The open waits for a closing session; that close fails to `failed`, and the person closes it again before
    // focus hears the refusal.
    harness.facts(keyA, 'closing');
    harness.settleOpen('waiting');
    harness.facts(keyA, 'failed');
    harness.facts(keyA, 'closing');
    harness.settleOpen('refused');

    expect(registryOf(harness, 'cancelPendingOpen')).toHaveLength(1);
    expect(harness.opens()).toHaveLength(2);

    // The re-sent open waits for the person's close, and is resumed when it frees the slot.
    harness.settleOpen('waiting');
    harness.facts(keyA, 'live');
    harness.settleOpen('live');

    expect(harness.state()).toBe('focused');
    expect(routeState(harness, keyA, { live: [keyA] })).toBe('editor');
  });
});

describe('focus: the three facts of opening (I20, as E2c amends it)', () => {
  it.each([['module first'], ['live first']] as const)(
    'should join once the module, the ready answer and the live session hold, %s',
    (order) => {
      const harness = createFocusHarness();
      harness.route('r1', keyA);
      harness.ready('r1', keyA);
      if (order === 'module first') {
        harness.loaded();
      }
      harness.facts(keyA, 'live');
      harness.settleOpen('live');
      if (order === 'live first') {
        expect(harness.state()).toEqual({ opening: 'live' });
        expect(routeState(harness, keyA, { live: [keyA] })).toBe('resolving');
        harness.loaded();
      }

      expect(harness.state()).toBe('focused');
      expect(routeState(harness, keyA, { live: [keyA] })).toBe('editor');
    },
  );

  // T9: no timer decides when a project shows; the chat and the first file check are the admission fold's lanes.
  it('should start no timer while opening', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.facts(keyA, 'starting');
    harness.settleOpen('live');
    harness.facts(keyA, 'live');

    expect(harness.state()).toEqual({ opening: 'live' });
    expect(harness.clock.nextDue()).toBeUndefined();

    harness.loaded();

    expect(harness.state()).toBe('focused');
  });

  it('U1: should never derive the editor while the session module is pending', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.facts(keyA, 'live');
    harness.settleOpen('live');

    expect(harness.context().module).toBe('loading');
    expect(routeState(harness, keyA, { live: [keyA] })).toBe('resolving');

    harness.loaded();

    expect(routeState(harness, keyA, { live: [keyA] })).toBe('editor');
  });
});

describe('focus: the same project keeps its editor (D7)', () => {
  it('should keep focused, send one chatRequested and derive the editor in every step of a chat switch', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);

    expect(routeState(harness, keyA, { live: [keyA] })).toBe('editor');
    expect(routeState(harness, keyA, { live: [keyA], chatId: testChatId('chat-2') })).toBe('editor');

    harness.route('r2', keyA, { chatId: testChatId('chat-2') });

    expect(harness.state()).toBe('focused');
    expect(routeState(harness, keyA, { live: [keyA], chatId: testChatId('chat-2') })).toBe('editor');
    expect(registryOf(harness, 'chatRequested')).toEqual([{ type: 'chatRequested', routeKey: keyA, chatId: 'chat-2' }]);
    expect(harness.ofType('library', 'accessAsked')).toHaveLength(1);
    expect(harness.ofType('flush', 'leaveFlushAsked')).toEqual([]);
    expect(harness.opens()).toHaveLength(1);
    expect(harness.context().kept[keyA]?.chatId).toBe('chat-2');
  });

  it("should keep focused and send no chatRequested when the editor's focused chat replaces the URL", () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.send({ type: 'focusedChatResolved', routeKey: keyA, chatId: testChatId('chat-9') });

    expect(harness.sent.route).toEqual([{ type: 'chatShown', routeKey: keyA, chatId: 'chat-9' }]);
    expect(routeState(harness, keyA, { live: [keyA], chatId: testChatId('chat-9') })).toBe('editor');

    harness.route('r2', keyA, { chatId: testChatId('chat-9') });

    expect(harness.state()).toBe('focused');
    expect(routeState(harness, keyA, { live: [keyA], chatId: testChatId('chat-9') })).toBe('editor');
    expect(registryOf(harness, 'chatRequested')).toEqual([]);
  });

  it('should ask again under the new request id when a same-project request lands while resolving', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.route('r2', keyA, { chatId: testChatId('chat-2'), createdChatId: testChatId('chat-2') });

    expect(harness.state()).toBe('resolving');
    expect(harness.ofType('library', 'accessCancelled')).toEqual([{ type: 'accessCancelled', requestId: 'r1' }]);
    expect(harness.ofType('library', 'accessAsked')).toEqual([
      { type: 'accessAsked', requestId: 'r1', routeKey: keyA },
      { type: 'accessAsked', requestId: 'r2', routeKey: keyA },
    ]);

    // The answer to the first id is stale (I18).
    harness.ready('r1', keyA);

    expect(harness.opens()).toEqual([]);

    harness.ready('r2', keyA);

    expect(harness.lastOpen().request).toMatchObject({ chatId: 'chat-2', createdChatId: 'chat-2' });
    expect(harness.ofType('flush', 'leaveFlushAsked')).toEqual([]);
  });
});

describe("focus: a person's open goes through focus (S39)", () => {
  it('should send the request focus kept for the project and not move', () => {
    const harness = createFocusHarness({
      kernel: { kernelName: 'Native', runtimeKernelId: 'native', available: true },
    });
    harness.route('r1', keyA, { chatId: testChatId('c1') });
    harness.ready('r1', keyA);
    harness.loaded();
    harness.facts(keyA, 'live');
    harness.settleOpen('live');
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    harness.settleFlush(true);
    harness.facts(keyB, 'live');
    harness.settleOpen('live');

    expect(harness.state()).toBe('focused');

    harness.send({ type: 'openRequested', routeKey: keyA });

    // The kept request carries the chat the route last named for that project (plan A0.2).
    expect(harness.lastOpen()).toMatchObject({
      routeKey: keyA,
      request: { workspace: 'w', nativeKernelId: 'native', chatId: 'c1', epoch: 0 },
    });
    expect(harness.state()).toBe('focused');
    expect(harness.context().on).toBe(keyB);
    expect(harness.ofType('flush', 'leaveFlushAsked')).toHaveLength(1);
  });

  it('should join the facts again when the person reopens the project focus is on', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.facts(keyA, 'absent');

    expect(routeState(harness, keyA)).toBe('closed');

    harness.send({ type: 'openRequested', routeKey: keyA });

    expect(harness.state()).toEqual({ opening: 'pending' });

    harness.facts(keyA, 'live');
    harness.settleOpen('live');
    harness.facts(keyA, 'live');

    expect(harness.state()).toBe('focused');
    expect(routeState(harness, keyA, { live: [keyA] })).toBe('editor');
  });

  it('should ask the library for a project it keeps no request for, open on ready and refuse otherwise', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.ready('r1', keyA, 1);
    harness.send({ type: 'openRequested', routeKey: keyB });

    const asked = harness.lastAsked();

    expect(asked.routeKey).toBe(keyB);

    harness.answer(asked.requestId, { status: 'trashed', project: projectFixture(keyB) }, 1);

    expect(harness.emitted).toEqual([
      { type: 'openRefused', routeKey: keyB, answer: { status: 'trashed', project: projectFixture(keyB) } },
    ]);

    // A kept request from an older epoch is not usable: the person's open asks first.
    harness.send({ type: 'libraryChanged', revision: 2 });
    harness.send({ type: 'openRequested', routeKey: keyA });
    const reasked = harness.lastAsked();

    expect(reasked.routeKey).toBe(keyA);
  });

  it('should open a project it holds slugs for on a ready answer', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.answer('r2', { status: 'unavailable' });
    harness.route('r3', keyA);
    harness.send({ type: 'openRequested', routeKey: keyB });
    const asked = harness.lastAsked();
    harness.ready(asked.requestId, keyB);

    expect(harness.lastOpen()).toMatchObject({ routeKey: keyB, request: { workspace: 'w', epoch: 0 } });
  });
});

describe('focus: slugs, the retained route and the URL markers (S29, S30, S34)', () => {
  it('should resolve slugs before it asks access, and hold `missing` for slugs that name nothing', () => {
    const harness = createFocusHarness();
    harness.route('r1', undefined);

    expect(harness.state()).toBe('resolving');
    expect(harness.ofType('library', 'accessAsked')).toEqual([]);

    harness.route('r2', undefined, { slugsMissing: true });

    expect(harness.state()).toBe('held');
    expect(
      selectProjectRouteState(harness.focus.getSnapshot(), registryWith(), {
        slugs: slugsOf('unresolved'),
        routeKey: undefined,
        chatId: undefined,
      })?.kind,
    ).toBe('missing');
  });

  it('should keep the project on its path while its slug stops resolving (the retained route)', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.send({ type: 'routeRequested', requestId: 'r2', slugs: slugsOf(keyA) });

    expect(harness.state()).toBe('focused');
    expect(harness.context().request?.routeKey).toBe(keyA);
    // The committed route has slugs but no project for that moment: the selector keeps the editor by slugs.
    expect(
      selectProjectRouteState(harness.focus.getSnapshot(), registryWith(keyA), {
        slugs: slugsOf(keyA),
        routeKey: undefined,
        chatId: undefined,
      })?.kind,
    ).toBe('editor');
  });

  it('should take the cloudOpen marker once', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA, { cloudOpen: true });
    harness.route('r1', keyA, { cloudOpen: true });

    expect(harness.sent.route).toEqual([{ type: 'cloudOpenTaken', routeKey: keyA }]);
  });

  it('should keep the native kernel id a project was opened with after focus moves on (S34)', () => {
    const harness = createFocusHarness({
      kernel: { kernelName: 'Native', runtimeKernelId: 'native', available: false },
    });
    harness.route('r1', keyA);
    harness.ready('r1', keyA);

    expect(harness.lastOpen().request.nativeKernelId).toBe('native');
    expect(routeState(harness, keyA)).toBe('native-kernel');

    harness.facts(keyA, 'live');
    harness.settleOpen('live');
    harness.loaded();
    harness.route('r2', keyB);

    expect(harness.context().kept[keyA]?.nativeKernelId).toBe('native');
  });
});

describe('focus: the window and the person', () => {
  it('should touch the project focus is on when the window regains focus', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.send({ type: 'windowFocused' });

    expect(registryOf(harness, 'touch')).toEqual([{ type: 'touch', routeKey: keyA }]);
  });

  it('should never send close', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    harness.settleFlush(true);
    harness.home('r3');

    expect(harness.sent.registry.map((command) => command.type)).not.toContain('close');
  });
});

describe('focus: replies that arrive out of turn', () => {
  it('should take one answer per question: a re-delivery, or the answer to a replaced ask, changes nothing', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.ready('r1', keyA, 1);
    harness.settleOpen('start-failed');

    expect(harness.state()).toBe('held');

    harness.ready('r1', keyA, 1);

    expect(harness.state()).toBe('held');
    expect(harness.opens()).toHaveLength(1);

    // The answer to the ask a library change replaced, given at the older epoch, is not taken either.
    const replaced = createFocusHarness();
    replaced.route('r1', keyA);
    replaced.send({ type: 'libraryChanged', revision: 1 });
    replaced.ready('r1', keyA, 0);

    expect(replaced.state()).toBe('resolving');
  });

  it('should not read a session record from before its open as the session going away (rule 11)', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.facts(keyA, 'absent');
    harness.focusOn('r2', keyB);
    harness.route('r3', keyA);
    harness.ready('r3', keyA);
    harness.settleFlush(true);
    harness.settleOpen('live');

    expect(harness.state()).toEqual({ opening: 'pending' });
    expect(routeState(harness, keyA)).toBe('resolving');

    // The facts after the open's live answer describe the session it reached, so focus joins on them.
    harness.facts(keyA, 'live');

    expect(harness.state()).toBe('focused');
    expect(routeState(harness, keyA, { live: [keyA] })).toBe('editor');
  });

  it('should join again on a reopen of the focused project that asked the library first (rule 13)', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.facts(keyA, 'absent');
    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.ready('r1', keyA, 1);
    harness.send({ type: 'libraryChanged', revision: 2 });
    harness.send({ type: 'openRequested', routeKey: keyA });
    const asked = harness.lastAsked();
    harness.ready('r1', keyA, 2);
    harness.ready(asked.requestId, keyA, 2);

    expect(harness.state()).toEqual({ opening: 'pending' });

    harness.facts(keyA, 'live');

    expect(routeState(harness, keyA, { live: [keyA] })).toBe('resolving');

    harness.settleOpen('live');
    harness.facts(keyA, 'live');

    expect(harness.state()).toBe('focused');
    expect(routeState(harness, keyA, { live: [keyA] })).toBe('editor');
  });

  it('should give the session a chat the route switched to while its open waited', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA, { chatId: testChatId('c1') });
    harness.ready('r1', keyA);
    harness.settleOpen('waiting');
    harness.route('r2', keyA, { chatId: testChatId('c2') });
    harness.loaded();
    harness.facts(keyA, 'live');
    harness.settleOpen('live', harness.opens()[0]?.requestId);

    expect(harness.state()).toBe('focused');
    expect(registryOf(harness, 'chatRequested')).toEqual([{ type: 'chatRequested', routeKey: keyA, chatId: 'c2' }]);
  });

  it('should flush again on a later leave when the running flush started before focus joined the session again', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    const first = harness.lastFlush();
    harness.route('r3', keyA);
    harness.ready('r3', keyA);
    harness.settleOpen('live');
    harness.facts(keyA, 'live');

    expect(harness.state()).toBe('focused');

    harness.route('r4', keyB);
    harness.ready('r4', keyB);

    expect(harness.state()).toBe('leaving');
    expect(harness.ofType('flush', 'leaveFlushAsked')).toHaveLength(1);

    harness.settleFlush(true, first.requestId);

    expect(harness.state()).toBe('leaving');
    expect(harness.ofType('flush', 'leaveFlushAsked')).toHaveLength(2);

    harness.settleFlush(true);

    expect(harness.state()).toEqual({ opening: 'pending' });
    expect(harness.lastOpen()).toMatchObject({ routeKey: keyB });
  });

  it("should ask again when a person's open is answered from before a library change", () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.answer('r2', { status: 'unavailable' });
    harness.route('r3', keyA);
    harness.send({ type: 'openRequested', routeKey: keyB });
    const asked = harness.lastAsked();
    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.ready(asked.requestId, keyB, 0);

    expect(harness.emitted).toEqual([]);
    expect(harness.lastAsked()).toMatchObject({ routeKey: keyB });
    expect(harness.lastAsked().requestId).not.toBe(asked.requestId);
  });

  it("should withdraw a person's waiting open when an answer from a newer epoch replaces its kept request", () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    harness.settleFlush(true);
    harness.settleOpen('live');
    harness.facts(keyB, 'live');
    harness.route('r3', keyA);
    harness.ready('r3', keyA);
    harness.settleFlush(true);
    harness.settleOpen('live');
    harness.facts(keyB, 'absent');
    harness.send({ type: 'openRequested', routeKey: keyB });
    harness.settleOpen('waiting', harness.lastOpen().requestId);

    expect(harness.context().pending).toMatchObject({ routeKey: keyB, person: true, epoch: 0 });

    harness.route('r4', keyB);
    harness.ready('r4', keyB, 1);

    expect(harness.context().pending).toBeUndefined();
    expect(registryOf(harness, 'cancelPendingOpen')).toHaveLength(1);
  });
});

describe('focus: replies around a library change or a blocked move', () => {
  it('should ask again after retry when the answer landed while a failed leave flush blocked the move', () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.settleFlush(false);

    expect(harness.state()).toBe('flushFailed');

    harness.ready('r2', keyB, 1);
    harness.send({ type: 'retry' });
    harness.settleFlush(true);

    expect(harness.lastAsked()).toMatchObject({ requestId: 'r2', routeKey: keyB });
    expect(harness.ofType('library', 'accessAsked')).toHaveLength(4);

    harness.ready('r2', keyB, 1);

    expect(harness.lastOpen()).toMatchObject({ routeKey: keyB, request: { epoch: 1 } });
  });

  it('should not read a session absent while its open waits as the session going away (rule 11)', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleOpen('waiting');
    harness.facts(keyA, 'absent');
    harness.settleOpen('live');

    expect(harness.state()).toEqual({ opening: 'pending' });

    harness.facts(keyA, 'starting');
    harness.facts(keyA, 'live');

    expect(harness.state()).toEqual({ opening: 'live' });
    expect(routeState(harness, keyA, { live: [keyA] })).toBe('resolving');
  });

  it('should withdraw its open when the wait reply arrives after the re-ask for a library change', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.loaded();
    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.settleOpen('waiting');

    expect(registryOf(harness, 'cancelPendingOpen')).toHaveLength(1);
    expect(harness.context().pending).toBeUndefined();

    harness.ready('r1', keyA, 1);

    expect(harness.opens()).toHaveLength(2);
    expect(harness.lastOpen().request.epoch).toBe(1);
  });

  it("should withdraw a person's open the registry refused", () => {
    const harness = createFocusHarness();
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    harness.settleFlush(true);
    harness.settleOpen('live');
    harness.facts(keyB, 'live');
    harness.send({ type: 'openRequested', routeKey: keyA });
    const person = harness.lastOpen();
    harness.settleOpen('waiting', person.requestId);
    harness.settleOpen('refused', person.requestId);

    expect(registryOf(harness, 'cancelPendingOpen')).toHaveLength(1);
    expect(harness.context().pending).toBeUndefined();
  });
});

describe('focus: a session that leaves before the join, and person opens around it', () => {
  it.each([
    ['fails to start', ['starting', 'failed']],
    ['closes while still starting', ['starting', 'closing', 'absent']],
  ] as const)('should settle on the closed view when a spawned session %s (rules 10, 11)', (_how, statuses) => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.loaded();
    harness.settleOpen('live');
    for (const status of statuses) {
      harness.facts(keyA, status);
    }

    expect(harness.state()).toBe('focused');
    expect(routeState(harness, keyA)).toBe('closed');
  });

  it('should not count a live record from before the open, read at a resume, as the session going live', () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyB);
    harness.facts(keyA, 'live');
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleFlush(true);
    harness.facts(keyA, 'closing');
    harness.settleOpen('waiting');
    harness.facts(keyA, 'absent');
    harness.settleOpen('live');

    expect(harness.state()).toEqual({ opening: 'pending' });

    harness.facts(keyA, 'starting');
    harness.facts(keyA, 'live');

    expect(routeState(harness, keyA, { live: [keyA] })).toBe('editor');
  });

  it('should join again when the person reopens the project focus is opening while its session closes', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.loaded();
    harness.settleOpen('live');
    harness.facts(keyA, 'live');
    harness.facts(keyA, 'closing');
    harness.send({ type: 'openRequested', routeKey: keyA });
    harness.settleOpen('waiting');
    harness.facts(keyA, 'absent');

    expect(harness.state()).toEqual({ opening: 'pending' });

    harness.settleOpen('live');
    harness.facts(keyA, 'starting');
    harness.facts(keyA, 'live');

    expect(routeState(harness, keyA, { live: [keyA] })).toBe('editor');
  });

  it('should keep the editor when the person opens the focused project whose session is live (rule 13)', () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyA);
    harness.send({ type: 'openRequested', routeKey: keyA });

    expect(harness.state()).toBe('focused');
    expect(routeState(harness, keyA, { live: [keyA] })).toBe('editor');
  });

  it("should not let a person's open after a drop re-send focus's stale open", () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyC);
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleFlush(true);
    harness.settleOpen('waiting');
    harness.settleOpen('dropped');
    harness.send({ type: 'openRequested', routeKey: keyC });

    expect(harness.opens().filter((open) => open.routeKey === keyA)).toHaveLength(1);

    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.ready('r1', keyA, 1);

    expect(harness.lastOpen()).toMatchObject({ routeKey: keyA, request: { epoch: 1 } });
  });

  it("should keep a person's open built from an answer newer than focus's epoch", () => {
    const harness = createFocusHarness();
    harness.route('r1', keyD);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    harness.loaded();
    harness.facts(keyB, 'live');
    harness.settleOpen('live');
    harness.send({ type: 'openRequested', routeKey: keyD });
    harness.send({
      type: 'accessAnswered',
      requestId: harness.lastAsked().requestId,
      epoch: 1,
      answer: { status: 'ready', project: projectFixture(keyD) },
    });
    const open = harness.lastOpen();
    const cancels = registryOf(harness, 'cancelPendingOpen').length;
    harness.settleOpen('waiting', open.requestId);

    expect(open).toMatchObject({ routeKey: keyD, request: { epoch: 1 } });
    expect(registryOf(harness, 'cancelPendingOpen')).toHaveLength(cancels);
    expect(harness.context().pending).toMatchObject({ routeKey: keyD, person: true, epoch: 1 });
  });

  it("should not withdraw focus's open on a late refusal of an earlier person's open", () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyC);
    harness.focusOn('r1', keyB);
    harness.settleFlush(true);
    harness.facts(keyB, 'live');
    harness.settleOpen('live');
    harness.facts(keyC, 'closing');
    harness.send({ type: 'openRequested', routeKey: keyC });
    const person = harness.lastOpen().requestId;
    harness.settleOpen('waiting', person);
    harness.route('r2', keyA);
    harness.ready('r2', keyA);
    harness.settleFlush(true);
    const own = harness.lastOpen().requestId;
    harness.settleOpen('waiting', own);
    const cancels = registryOf(harness, 'cancelPendingOpen').length;
    harness.settleOpen('refused', person);

    expect(registryOf(harness, 'cancelPendingOpen')).toHaveLength(cancels);
    expect(harness.context().pending).toMatchObject({ openId: own, routeKey: keyA });
  });
});

describe('focus: two replies to one open, and drops before the library change is heard', () => {
  it('should join a reopened session on its own facts when the person reopens the project focus is opening', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleOpen('live');
    harness.facts(keyA, 'starting');
    harness.facts(keyA, 'live');
    harness.facts(keyA, 'closing');
    harness.send({ type: 'openRequested', routeKey: keyA });
    const person = harness.lastOpen();
    harness.settleOpen('waiting', person.requestId);
    harness.facts(keyA, 'absent');
    harness.settleOpen('live', person.requestId);
    harness.facts(keyA, 'starting');
    harness.facts(keyA, 'live');

    expect(harness.state()).toEqual({ opening: 'live' });
    expect(routeState(harness, keyA, { live: [keyA] })).toBe('resolving');

    harness.loaded();

    expect(harness.state()).toBe('focused');
  });

  it('should open again from the fresh answer when its dropped open had an older epoch than a later person open', () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyC);
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleFlush(true);
    const own = harness.lastOpen();
    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.send({ type: 'openRequested', routeKey: keyC });
    harness.ready(harness.lastAsked().requestId, keyC, 1);
    const person = harness.lastOpen();
    harness.settleOpen('dropped', own.requestId);
    harness.settleOpen('waiting', own.requestId);
    harness.settleOpen('live', person.requestId);
    harness.ready('r1', keyA, 1);

    expect(harness.lastOpen()).toMatchObject({ routeKey: keyA, request: { epoch: 1 } });
  });

  it("should ignore a wait reply that arrives after the same open's live reply", () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyB);
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleFlush(true);
    const own = harness.lastOpen();
    harness.settleOpen('live', own.requestId);
    harness.facts(keyA, 'starting');
    harness.settleOpen('waiting', own.requestId);

    expect(harness.context().pending).toBeUndefined();

    harness.facts(keyA, 'live');
    harness.send({ type: 'openRequested', routeKey: keyB });

    expect(harness.opens().filter((open) => open.routeKey === keyA)).toHaveLength(1);
    expect(harness.context().open).toMatchObject({ openId: own.requestId, live: true });
  });

  it("should ask the library first for a person's open whose kept request is at a dropped epoch", () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyC);
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleFlush(true);
    harness.settleOpen('waiting');
    harness.facts(keyC, 'absent');
    harness.settleOpen('dropped');
    const opens = harness.opens().length;
    harness.send({ type: 'openRequested', routeKey: keyC });

    expect(harness.opens()).toHaveLength(opens);
    expect(harness.lastAsked()).toMatchObject({ routeKey: keyC });
  });

  it("should ignore a late wait reply for its live open after a person's open was sent", () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyB);
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleFlush(true);
    const own = harness.lastOpen();
    harness.settleOpen('live', own.requestId);
    harness.facts(keyB, 'absent');
    harness.facts(keyA, 'live');
    harness.send({ type: 'openRequested', routeKey: keyB });
    const person = harness.lastOpen();
    harness.settleOpen('waiting', person.requestId);
    harness.settleOpen('waiting', own.requestId);

    expect(harness.opens().filter((open) => open.routeKey === keyA)).toHaveLength(1);
    expect(harness.context().pending).toMatchObject({ openId: person.requestId, routeKey: keyB });
    expect(harness.state()).toBe('focused');
  });
});

describe('focus: touches the close outran, displaced waits and the slot focus mirrors', () => {
  /** Focused on `b` with `a` still live, then routed back to `a`: the open is a touch of `a`. */
  const touchingA = (): FocusHarness => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyA);
    harness.route('r1', keyB);
    harness.ready('r1', keyB);
    harness.settleFlush(true);
    harness.facts(keyB, 'live');
    harness.settleOpen('live');
    harness.route('r2', keyA);
    harness.ready('r2', keyA);
    harness.settleFlush(true);
    return harness;
  };

  it('should settle on the closed project when the touch replies live while the session closes', () => {
    const harness = touchingA();
    const touch = harness.lastOpen();
    harness.settleOpen('live', touch.requestId);
    harness.facts(keyA, 'closing');
    harness.facts(keyA, 'absent');

    expect(harness.state()).toBe('focused');
    expect(routeState(harness, keyA, { live: [] })).toBe('closed');
  });

  it('should open again when a new session of the project it is focused on starts behind a stale record', () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyA);
    // The record still says live when the person opens `a`, so focus takes the open for a touch and stays.
    harness.send({ type: 'openRequested', routeKey: keyA });
    harness.facts(keyA, 'closing');
    harness.facts(keyA, 'absent');
    harness.settleOpen('live', harness.lastOpen().requestId);
    harness.facts(keyA, 'starting');

    expect(harness.state()).toEqual({ opening: 'pending' });
    expect(routeState(harness, keyA, { live: [keyA] })).toBe('resolving');

    harness.settleOpen('live', harness.lastOpen().requestId);
    harness.facts(keyA, 'live');

    expect(harness.state()).toBe('focused');
  });

  it('should withdraw its open on a move when a record from before the open arrives after it was sent', () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyB);
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleFlush(true);
    // Emitted before the registry took the open, delivered after focus sent it.
    harness.facts(keyA, 'live');
    harness.facts(keyA, 'closing');
    harness.route('r2', keyC);

    expect(harness.ofType('registry', 'cancelPendingOpen')).toHaveLength(1);
  });

  it('should open again when a person open displaced its wait behind a record from before the open', () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyB);
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleFlush(true);
    const own = harness.lastOpen();
    harness.facts(keyA, 'live');
    harness.facts(keyA, 'closing');
    harness.send({ type: 'openRequested', routeKey: keyB });
    const person = harness.lastOpen();
    harness.settleOpen('waiting', own.requestId);
    harness.settleOpen('live', person.requestId);

    expect(harness.lastOpen()).toMatchObject({ routeKey: keyA });
    expect(harness.lastOpen().requestId).not.toBe(own.requestId);
    expect(harness.context().open.openId).toBe(harness.lastOpen().requestId);
  });

  it('should withdraw its open when it moves before the wait reply arrives', () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyB);
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleFlush(true);
    const own = harness.lastOpen();
    harness.facts(keyB, 'closing');
    harness.route('r2', keyC);

    expect(harness.ofType('registry', 'cancelPendingOpen')).toHaveLength(1);

    harness.settleOpen('waiting', own.requestId);

    expect(harness.ofType('registry', 'cancelPendingOpen')).toHaveLength(1);
    expect(harness.context().pending).toBeUndefined();
  });

  it('should withdraw its unanswered open from an older epoch when the library changes', () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyB);
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleFlush(true);
    harness.facts(keyB, 'closing');
    harness.send({ type: 'libraryChanged', revision: 1 });

    expect(harness.ofType('registry', 'cancelPendingOpen')).toHaveLength(1);
  });

  it("should clear the slot it mirrors when a person's open from an older epoch waits again", () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyC);
    harness.home('r1');
    harness.settleFlush(true);
    harness.facts(keyC, 'closing');
    harness.send({ type: 'openRequested', routeKey: keyC });
    const person = harness.lastOpen();
    harness.settleOpen('waiting', person.requestId);
    harness.send({ type: 'libraryChanged', revision: 1 });
    harness.settleOpen('waiting', person.requestId);

    expect(harness.context().pending).toBeUndefined();
  });

  it("should not open the project a second time when its resumed open's wait reply arrives late", () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyB);
    harness.route('r1', keyX);
    harness.ready('r1', keyX);
    harness.settleFlush(true);
    harness.facts(keyX, 'live');
    harness.settleOpen('live');
    harness.facts(keyB, 'absent');
    harness.route('r2', keyA);
    harness.ready('r2', keyA);
    harness.settleFlush(true);
    const own = harness.lastOpen();
    harness.facts(keyA, 'starting');
    harness.send({ type: 'openRequested', routeKey: keyB });
    const person = harness.lastOpen();
    // In the registry's order: the wait, the resume, then the person's open.
    harness.settleOpen('waiting', own.requestId);
    harness.settleOpen('live', own.requestId);
    harness.settleOpen('waiting', person.requestId);

    expect(harness.opens().filter((open) => open.routeKey === keyA)).toHaveLength(1);
  });

  it('should open again when a later open displaced its wait before the session it waited on revived', () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyB);
    harness.route('r1', keyC);
    harness.facts(keyC, 'closing');
    harness.ready('r1', keyC);
    harness.settleFlush(true);
    const own = harness.lastOpen();
    // A person's touch of `b` displaces the slot before `c`'s close fails and leaves it live.
    harness.send({ type: 'openRequested', routeKey: keyB });
    const person = harness.lastOpen();
    harness.settleOpen('waiting', own.requestId);
    harness.settleOpen('live', person.requestId);
    harness.facts(keyC, 'live');

    expect(harness.lastOpen()).toMatchObject({ routeKey: keyC });
    expect(harness.lastOpen().requestId).not.toBe(own.requestId);
  });

  it('should forget a wait reply for an adopted open it withdrew when it moved', () => {
    const harness = createFocusHarness();
    harness.route('r1', keyA);
    harness.ready('r1', keyA);
    harness.settleOpen('live');
    harness.facts(keyA, 'closing');
    harness.send({ type: 'openRequested', routeKey: keyA });
    harness.ready(harness.lastAsked().requestId, keyA);
    const person = harness.lastOpen();
    harness.route('r2', keyB);
    harness.settleOpen('waiting', person.requestId);

    expect(harness.context().pending).toBeUndefined();
  });

  it('should empty the slot it mirrors when it withdraws a wait for a request it left', () => {
    const harness = createFocusHarness();
    harness.focusOn('r0', keyA);
    harness.route('r1', keyB);
    harness.ready('r1', keyB);
    harness.settleFlush(true);
    harness.facts(keyA, 'closing');
    harness.send({ type: 'openRequested', routeKey: keyB });
    harness.ready(harness.lastAsked().requestId, keyB);
    harness.settleOpen('waiting', harness.lastOpen().requestId);
    harness.home('r2');
    harness.settleOpen('waiting');

    expect(harness.context().pending).toBeUndefined();
  });
});

describe('focus: a session replaced by a resume no snapshot showed absent', () => {
  /** Opening `b` with chat `x`, live, the join held by the import. */
  const heldByImport = (): FocusHarness => {
    const harness = createFocusHarness();
    harness.route('r1', keyB, { chatId: testChatId(keyX) });
    harness.ready('r1', keyB);
    harness.settleOpen('live');
    harness.facts(keyB, 'starting');
    harness.facts(keyB, 'live');
    return harness;
  };

  /** The person reopens `b` behind a stale live record; the close frees `b` and resumes that open at once. */
  const reopenedBehindClose = (harness: FocusHarness, between?: () => void): void => {
    harness.send({ type: 'openRequested', routeKey: keyB });
    const person = harness.lastOpen().requestId;
    // Focus still reads `b` live here, so a chat switch now reaches the session that is closing.
    between?.();
    harness.facts(keyB, 'closing');
    harness.settleOpen('waiting', person);
    harness.settleOpen('live', person);
    harness.facts(keyB, 'starting');
    harness.facts(keyB, 'live');
  };

  it('should join the new session on its own facts once the import loads', () => {
    const harness = heldByImport();

    reopenedBehindClose(harness);

    expect(harness.state()).toEqual({ opening: 'live' });
    expect(routeState(harness, keyB, { live: [keyB] })).toBe('resolving');

    harness.loaded();

    expect(harness.state()).toBe('focused');
  });

  it('should give the new session the chat the route switched to after the person open was sent', () => {
    const harness = heldByImport();
    let forwardedBeforeResume = 0;
    reopenedBehindClose(harness, () => {
      harness.route('r2', keyB, { chatId: testChatId('y') });
      forwardedBeforeResume = registryOf(harness, 'chatRequested').length;
    });
    harness.loaded();

    // The resumed open carried chat `x`, so `y` goes to the new session again.
    expect(harness.state()).toBe('focused');
    expect(registryOf(harness, 'chatRequested').slice(forwardedBeforeResume)).toEqual([
      { type: 'chatRequested', routeKey: keyB, chatId: 'y' },
    ]);
  });
});

describe("focus: the person's Not now on the budget dialog (A5b round 15, D14)", () => {
  const closedRegistry: FocusRegistryView = { status: {}, closed: {} };
  const kindOn = (harness: FocusHarness, routeKey: WorkingCopyId) =>
    selectProjectRouteState(harness.focus.getSnapshot(), closedRegistry, {
      slugs: slugsOf(routeKey),
      routeKey,
      chatId: undefined,
    })?.kind;
  const declinedOn = (harness: FocusHarness) => {
    harness.focusOn('r1', keyA);
    harness.route('r2', keyB);
    harness.ready('r2', keyB);
    if (harness.ofType('flush', 'leaveFlushAsked').length > 0) {
      harness.settleFlush(true);
    }
    const open = harness.lastOpen();
    harness.settleOpen('waiting', open.requestId);
    harness.settleOpen('declined', open.requestId);
  };

  it("should settle on the project closed with the reopen offer when focus's own waiting open is declined", () => {
    const harness = createFocusHarness();
    declinedOn(harness);
    expect(harness.state()).toBe('focused');
    expect(kindOn(harness, keyB)).toBe('closed');
  });

  it("should stay closed when the person's own Reopen is declined, and open again on the next Reopen", () => {
    const harness = createFocusHarness();
    declinedOn(harness);
    harness.send({ type: 'openRequested', routeKey: keyB });
    const reopen = harness.lastOpen();
    harness.settleOpen('waiting', reopen.requestId);
    harness.settleOpen('declined', reopen.requestId);
    expect(harness.state()).toBe('focused');
    expect(kindOn(harness, keyB)).toBe('closed');
    const opens = harness.opens().length;
    harness.send({ type: 'openRequested', routeKey: keyB });
    expect(harness.opens()).toHaveLength(opens + 1);
  });
});
