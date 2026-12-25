import { testChatId, testRunId, testTurnId } from '#services/agent-ids.fixture.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';

import {
  armChatTurnHold,
  chatTurnAdmission,
  publishChatTurnAdmission,
  releaseChatTurnHold,
  resetChatTurnServices,
} from '#chat-clients/_internal/chat-host-binding.js';
import type { ChatTurn } from '#machines/chat-session.machine.js';
import { exampleId } from '@taucad/ids/testing';
import { storedRunIdSchema } from '@taucad/agent-host/wire';

/**
 * The chat session's admission service, driven as a real actor through its registry (I8). The host places and
 * settles every attempt (W8 TS-S5, TS-S6); admission takes no lease.
 */
describe('chatTurnAdmission', () => {
  afterEach(() => {
    resetChatTurnServices();
    vi.restoreAllMocks();
  });

  const turn: ChatTurn = {
    runId: exampleId(storedRunIdSchema, 'run-1'),
    attempt: 0,
    leaseTurnId: testTurnId('user-1'),
    request: { kind: 'regenerate' },
  };

  /* An absent focused publisher is an answer, not a peer timer. */
  it('should refuse an admission no route ever publishes without waiting', async () => {
    const actor = createActor(chatTurnAdmission, {
      input: { chatId: testChatId('chat-unpublished'), routeKey: 'wc_copy', gesture: { kind: 'regenerate' } },
    });
    const failures: unknown[] = [];
    actor.subscribe({ error: (error: unknown) => failures.push(error) });
    actor.start();

    await vi.waitFor(() => {
      expect(failures).toHaveLength(1);
    });

    expect(failures[0]).toMatchObject({ message: 'This chat is not ready to run a turn yet.' });
  });

  /*
   * F3/F4. `run.admitting` lasts microseconds; the debug hold lets a
   * browser row park a page there, then release the admission.
   */
  it('should park an admission until its debug hold is released', async () => {
    const admitted: string[] = [];
    publishChatTurnAdmission({ routeKey: 'wc_copy', chatId: testChatId('chat-held-admission') }, async () => {
      admitted.push('admitted');
      return turn;
    });
    armChatTurnHold('admission');

    const actor = createActor(chatTurnAdmission, {
      input: { chatId: testChatId('chat-held-admission'), routeKey: 'wc_copy', gesture: { kind: 'regenerate' } },
    });
    actor.start();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });

    expect(admitted).toEqual([]);

    releaseChatTurnHold('admission');

    await vi.waitFor(() => {
      expect(admitted).toEqual(['admitted']);
    });
    actor.stop();
  });

  /* SP2h review: a turn held while a cloud open writes the files ends when its dispatch stops. */
  it('should hand the admission its dispatch’s stop', async () => {
    const signals: AbortSignal[] = [];
    publishChatTurnAdmission(
      { routeKey: 'wc_copy', chatId: testChatId('chat-stopped-admission') },
      async (_gesture, signal) => {
        if (signal !== undefined) {
          signals.push(signal);
        }
        return new Promise<ChatTurn>(() => {
          /* Never settles: the stop is what the test watches. */
        });
      },
    );
    const actor = createActor(chatTurnAdmission, {
      input: { chatId: testChatId('chat-stopped-admission'), routeKey: 'wc_copy', gesture: { kind: 'regenerate' } },
    });
    actor.start();
    await vi.waitFor(() => {
      expect(signals).toHaveLength(1);
    });
    expect(signals[0]?.aborted).toBe(false);
    actor.stop();
    expect(signals[0]?.aborted).toBe(true);
  });

  /* Project identity W8: two working copies hold one chat id, and each copy's chat is admitted by its own host. */
  it('should admit a working copy’s turn through that copy’s admission, never another copy’s', async () => {
    const admitA = vi.fn(async () => turn);
    const admitB = vi.fn(async () => ({ ...turn, runId: testRunId('run-b') }));
    const unpublishA = publishChatTurnAdmission(
      { routeKey: 'wc_copyalpha', chatId: testChatId('chat-shared') },
      admitA,
    );
    publishChatTurnAdmission({ routeKey: 'wc_copybravo', chatId: testChatId('chat-shared') }, admitB);
    unpublishA();

    const actor = createActor(chatTurnAdmission, {
      input: { chatId: testChatId('chat-shared'), routeKey: 'wc_copyalpha', gesture: { kind: 'regenerate' } },
    });
    const failures: unknown[] = [];
    actor.subscribe({ error: (error: unknown) => failures.push(error) });
    actor.start();
    await vi.waitFor(() => {
      expect(failures).toHaveLength(1);
    });
    expect(admitB).not.toHaveBeenCalled();

    const inB = createActor(chatTurnAdmission, {
      input: { chatId: testChatId('chat-shared'), routeKey: 'wc_copybravo', gesture: { kind: 'regenerate' } },
    });
    const failuresInB: unknown[] = [];
    inB.subscribe({ error: (error: unknown) => failuresInB.push(error) });
    inB.start();
    await vi.waitFor(() => {
      expect(inB.getSnapshot().status).toBe('done');
    });
    expect(admitB).toHaveBeenCalledOnce();
    expect(admitA).not.toHaveBeenCalled();
    expect(failuresInB).toEqual([]);
  });
});
