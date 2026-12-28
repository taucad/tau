import { chatIdSchema } from '@taucad/project-core/chat-id';
import { agentHostIdSchema } from '@taucad/project-core/agent-host-id';
import { describe, expect, it } from 'vitest';
import { createActor, createAsyncLogic, waitFor } from 'xstate';
import type { EventFromLogic } from 'xstate';
import { guardActors } from '@taucad/xstate-testing/inspect';
import { unansweredEvents } from '@taucad/xstate-testing/paths';
import type { Chat } from '@taucad/chat';
import type { ChatError } from '@taucad/types';
import { chatPersistenceIgnoredEvents, chatPersistenceMachine } from '#hooks/chat-persistence.machine.js';
import type { ChatErrorReadOutput, ChatLoadOutput } from '#hooks/chat-persistence.machine.js';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';

const refusal: ChatError = {
  category: 'generic',
  title: 'Could not start',
  message: 'The command was refused',
  code: 'HOST_CLOSED',
};

const chat = (id: string): Chat => ({
  id: chatNameSchema.parse(id),
  resourceId: storedProjectIdSchema.parse('project_1'),
  name: 'Chat',
  messages: [],
  createdAt: 0,
  updatedAt: 0,
  activeExecution: { kind: 'tau', model: 'model-a' },
  activeKernel: 'manifold',
  error: refusal,
});

describe('chatPersistenceMachine', () => {
  it('hydrates the selected chat, including its execution, kernel and refusal', async () => {
    const actor = createActor(
      chatPersistenceMachine.provide({
        actors: {
          loadChatActor: createAsyncLogic<ChatLoadOutput, { chatId: string }>({
            run: async () => ({ chat: chat('chat_a') }),
          }),
        },
      }),
      { input: {} },
    ).start();

    actor.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_a') });
    await waitFor(actor, (snapshot) => snapshot.matches({ chatLoading: 'idle' }));
    expect(actor.getSnapshot().context).toMatchObject({
      activeChatId: chatIdSchema.parse('chat_a'),
      activeExecution: { kind: 'tau', model: 'model-a' },
      activeKernel: 'manifold',
      persistedError: refusal,
    });
    actor.stop();
  });

  it('drops a stale load result after the active chat changes', async () => {
    let resolveFirst: ((value: { chat: Chat }) => void) | undefined;
    const actor = createActor(
      chatPersistenceMachine.provide({
        actors: {
          loadChatActor: createAsyncLogic<ChatLoadOutput, { chatId: string }>({
            run: async ({ input }) =>
              input.chatId === 'chat_a'
                ? new Promise<{ chat: Chat }>((resolve) => {
                    resolveFirst = resolve;
                  })
                : { chat: chat('chat_b') },
          }),
        },
      }),
      { input: {} },
    ).start();

    actor.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_a') });
    actor.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_b') });
    await waitFor(actor, (snapshot) => snapshot.matches({ chatLoading: 'idle' }));
    resolveFirst?.({ chat: chat('chat_a') });
    await Promise.resolve();
    expect(actor.getSnapshot().context.activeChatId).toBe('chat_b');
    expect(actor.getSnapshot().context.activeExecution).toEqual(chat('chat_b').activeExecution);
    actor.stop();
  });

  it('persists only chat metadata and refused commands', async () => {
    const writes: string[] = [];
    const actor = createActor(
      chatPersistenceMachine.provide({
        actors: {
          persistActiveExecutionActor: createAsyncLogic<
            void,
            { chatId: string; activeExecution: Chat['activeExecution'] }
          >({
            run: async ({ input }) => {
              writes.push(`execution:${input.chatId}:${input.activeExecution?.kind}`);
            },
          }),
          persistActiveKernelActor: createAsyncLogic<void, { chatId: string; activeKernel: Chat['activeKernel'] }>({
            run: async ({ input }) => {
              writes.push(`kernel:${input.chatId}:${input.activeKernel}`);
            },
          }),
          persistKernelPreferenceActor: createAsyncLogic<
            void,
            { chatId: string; kernelPreference: Chat['kernelPreference'] }
          >({
            run: async ({ input }) => {
              writes.push(`preference:${input.chatId}:${input.kernelPreference}`);
            },
          }),
          persistErrorActor: createAsyncLogic<void, { chatId: string; error: ChatError }>({
            run: async ({ input }) => {
              writes.push(`refusal:${input.chatId}:${input.error.code}`);
            },
          }),
          clearErrorActor: createAsyncLogic<void, { chatId: string }>({
            run: async ({ input }) => {
              writes.push(`clear:${input.chatId}`);
            },
          }),
        },
      }),
      { input: { activeChatId: chatIdSchema.parse('chat_a') } },
    ).start();

    actor.send({ type: 'setActiveExecution', execution: { kind: 'tau', model: 'model-b' } });
    actor.send({ type: 'setActiveKernel', kernel: 'manifold' });
    actor.send({ type: 'setKernelPreference', preference: 'auto' });
    actor.send({ type: 'setPersistedError', error: refusal });
    await waitFor(actor, (snapshot) =>
      snapshot.matches({
        activeExecutionPersistence: 'idle',
        activeKernelPersistence: 'idle',
        kernelPreferencePersistence: 'idle',
        errorPersistence: 'idle',
      }),
    );
    expect(writes).toEqual(
      expect.arrayContaining([
        'execution:chat_a:tau',
        'kernel:chat_a:manifold',
        'preference:chat_a:auto',
        'refusal:chat_a:HOST_CLOSED',
      ]),
    );
    expect(actor.getSnapshot().context.kernelPreference).toBe('auto');

    actor.send({ type: 'clearPersistedError' });
    expect(actor.getSnapshot().context.persistedError).toBeUndefined();
    await waitFor(actor, (snapshot) => snapshot.matches({ errorPersistence: 'idle' }));
    expect(writes).toContain('clear:chat_a');
    actor.stop();
  });

  /*
   * Round 19: every change of where the chat runs takes the one step that follows it (moving the log observer, marking
   * queued commands); only the person's pick is written, and a pick still being written when reach changes stays
   * written by the step that follows.
   */
  it('follows a change of reach through the persistence step, writing only a pick', async () => {
    const steps: string[] = [];
    const gate = Promise.withResolvers<void>();
    const actor = createActor(
      chatPersistenceMachine.provide({
        actors: {
          persistActiveExecutionActor: createAsyncLogic<
            void,
            { chatId: string; activeExecution: Chat['activeExecution']; persist: boolean }
          >({
            run: async ({ input }) => {
              steps.push(`${input.persist ? 'write' : 'follow'}:${input.activeExecution?.hostId ?? 'local'}`);
              if (input.activeExecution?.model === 'held') {
                await gate.promise;
              }
            },
          }),
        },
      }),
      { input: { activeChatId: chatIdSchema.parse('chat_a') } },
    ).start();
    const idle = async () => waitFor(actor, (snapshot) => snapshot.matches({ activeExecutionPersistence: 'idle' }));

    actor.send({
      type: 'placementReachable',
      execution: { kind: 'tau', model: 'model-a', hostId: agentHostIdSchema.parse('loopback:x') },
    });
    await idle();
    actor.send({
      type: 'placementUnreachable',
      execution: { kind: 'tau', model: 'model-a' },
      heldPlacement: agentHostIdSchema.parse('loopback:x'),
    });
    await idle();
    actor.send({ type: 'setActiveExecution', execution: { kind: 'tau', model: 'held' } });
    actor.send({
      type: 'placementReachable',
      execution: { kind: 'tau', model: 'held', hostId: agentHostIdSchema.parse('loopback:x') },
    });
    gate.resolve();
    await idle();

    expect(steps).toEqual(['follow:loopback:x', 'follow:local', 'write:local', 'write:loopback:x']);
    expect(actor.getSnapshot().context.executionUnwritten).toBe(false);
    actor.stop();
  });

  it('clears a stored refusal when a new turn is requested, including after reload', async () => {
    let storedError: ChatError | undefined = refusal;
    const machine = chatPersistenceMachine.provide({
      actors: {
        loadChatActor: createAsyncLogic<ChatLoadOutput, { chatId: string }>({
          run: async () => ({ chat: { ...chat('chat_a'), error: storedError } }),
        }),
        clearErrorActor: createAsyncLogic<void, { chatId: string }>({
          run: async () => {
            storedError = undefined;
          },
        }),
      },
    });
    const actor = createActor(machine, { input: {} }).start();
    actor.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_a') });
    await waitFor(actor, (snapshot) => snapshot.context.persistedError === refusal);

    actor.send({ type: 'turnRequested' });
    await waitFor(actor, () => storedError === undefined, { timeout: 1000 });
    actor.stop();

    const reloaded = createActor(machine, { input: {} }).start();
    reloaded.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_a') });
    await waitFor(reloaded, (snapshot) => !snapshot.context.isLoadingChat);
    expect(reloaded.getSnapshot().context.persistedError).toBeUndefined();
    reloaded.stop();
  });

  describe('the saved error is live (TQ2 C): a change of the record reads it again', () => {
    const otherRefusal: ChatError = { ...refusal, code: 'CHAT_NOT_READY', message: 'Not ready' };

    /** A machine over one record that another tab may write, counting every re-read. */
    const overRecord = (options: { read?: (chatId: string) => Promise<ChatErrorReadOutput> } = {}) => {
      const record: { error: ChatError | undefined; reads: number } = { error: undefined, reads: 0 };
      const machine = chatPersistenceMachine.provide({
        actors: {
          loadChatActor: createAsyncLogic<ChatLoadOutput, { chatId: string }>({
            run: async ({ input }) => ({ chat: { ...chat(input.chatId), error: record.error } }),
          }),
          readErrorActor: createAsyncLogic<ChatErrorReadOutput, { chatId: string }>({
            run: async ({ input }) => {
              record.reads += 1;
              return options.read === undefined
                ? { chatId: chatNameSchema.parse(input.chatId), error: record.error }
                : options.read(input.chatId);
            },
          }),
          persistErrorActor: createAsyncLogic<void, { chatId: string; error: ChatError }>({
            run: async ({ input }) => {
              record.error = input.error;
            },
          }),
          clearErrorActor: createAsyncLogic<void, { chatId: string }>({
            run: async () => {
              record.error = undefined;
            },
          }),
        },
      });
      return { record, machine };
    };

    /** Start a machine whose every delivery is answered or declared ignored, and no actor faults (MC-R23). */
    const started = (machine: typeof chatPersistenceMachine) =>
      createActor(machine, {
        input: {},
        inspect: guardActors({ ignore: { chatPersistence: chatPersistenceIgnoredEvents } }).inspect,
      }).start();

    const errorIdle = async (actor: ReturnType<typeof createActor<typeof chatPersistenceMachine>>) =>
      waitFor(actor, (snapshot) => snapshot.matches({ chatLoading: 'idle', errorPersistence: 'idle' }));

    it('takes another tab’s refusal and its clear from the record, changing only the saved error', async () => {
      const { record, machine } = overRecord();
      const actor = started(machine);
      actor.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_a') });
      await errorIdle(actor);
      const { persistedError: _before, ...rest } = actor.getSnapshot().context;

      record.error = otherRefusal;
      actor.send({ type: 'recordChanged' });
      expect(actor.getSnapshot().matches({ errorPersistence: 'rereading' })).toBe(true);
      await errorIdle(actor);
      const { persistedError, ...after } = actor.getSnapshot().context;
      expect(persistedError).toEqual(otherRefusal);
      expect(after).toEqual(rest);

      record.error = undefined;
      actor.send({ type: 'recordChanged' });
      await errorIdle(actor);
      expect(actor.getSnapshot().context.persistedError).toBeUndefined();
      actor.stop();
    });

    it('reads nothing before a chat is held', () => {
      const { record, machine } = overRecord();
      const actor = started(machine);
      actor.send({ type: 'recordChanged' });
      expect(actor.getSnapshot().matches({ errorPersistence: 'idle' })).toBe(true);
      expect(record.reads).toBe(0);
      actor.stop();
    });

    it('re-reads once a load ends, so a change heard during the load is not lost', async () => {
      const { record, machine } = overRecord();
      const actor = started(machine);
      actor.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_a') });
      /* Heard while loading: no record is held yet, and the load's end reads it. */
      record.error = otherRefusal;
      actor.send({ type: 'recordChanged' });
      await errorIdle(actor);
      expect(record.reads).toBe(1);
      expect(actor.getSnapshot().context.persistedError).toEqual(otherRefusal);
      actor.stop();
    });

    it.each([
      ['a refusal: shown and written at its end', [{ type: 'setPersistedError', error: refusal }] as const, refusal],
      [
        'a refusal then a clear: nothing',
        [{ type: 'setPersistedError', error: refusal }, { type: 'turnRequested' }] as const,
        undefined,
      ],
    ])('holds what arrives during the load for its end, over the record it loaded: %s', async (_case, events, held) => {
      const { record, machine } = overRecord();
      record.error = otherRefusal;
      const actor = started(machine);
      actor.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_a') });
      for (const event of events) {
        actor.send(event);
      }
      expect(actor.getSnapshot().context.isLoadingChat).toBe(true);
      await errorIdle(actor);
      expect(actor.getSnapshot().context.persistedError).toEqual(held ?? otherRefusal);
      expect(record.error).toEqual(held ?? otherRefusal);
      expect(actor.getSnapshot().context.heldError).toBeUndefined();
      actor.stop();
    });

    it('re-reads once its own write or clear ends', async () => {
      const { record, machine } = overRecord();
      const actor = started(machine);
      actor.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_a') });
      await errorIdle(actor);
      const loaded = record.reads;

      actor.send({ type: 'setPersistedError', error: refusal });
      /* Heard during the write: its end reads the record. */
      actor.send({ type: 'recordChanged' });
      await errorIdle(actor);
      expect(record.reads).toBe(loaded + 1);
      expect(actor.getSnapshot().context.persistedError).toEqual(refusal);

      actor.send({ type: 'clearPersistedError' });
      actor.send({ type: 'recordChanged' });
      await errorIdle(actor);
      expect(record.reads).toBe(loaded + 2);
      expect(actor.getSnapshot().context.persistedError).toBeUndefined();
      actor.stop();
    });

    it.each([
      ['refusal', { type: 'setPersistedError', error: refusal } as const, refusal],
      ['clear', { type: 'clearPersistedError' } as const, undefined],
      ['next turn’s clear', { type: 'turnRequested' } as const, undefined],
    ])('lets this tab’s own %s win over a re-read still in flight', async (_case, event, expected) => {
      const answers: Array<PromiseWithResolvers<ChatErrorReadOutput>> = [];
      const { record, machine } = overRecord({
        read: async () => {
          const answer = Promise.withResolvers<ChatErrorReadOutput>();
          answers.push(answer);
          return answer.promise;
        },
      });
      record.error = otherRefusal;
      const actor = started(machine);
      actor.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_a') });
      await waitFor(actor, (snapshot) => snapshot.matches({ errorPersistence: 'rereading' }));

      actor.send(event);
      expect(actor.getSnapshot().context.persistedError).toEqual(expected);
      /* The re-read abandoned by the step answers late, with the record as it was: it changes nothing. */
      answers[0]!.resolve({ chatId: chatIdSchema.parse('chat_a'), error: otherRefusal });
      await waitFor(actor, (snapshot) => snapshot.matches({ errorPersistence: 'rereading' }) && answers.length === 2);
      expect(actor.getSnapshot().context.persistedError).toEqual(expected);
      answers[1]!.resolve({ chatId: chatIdSchema.parse('chat_a'), error: record.error });
      await errorIdle(actor);
      expect(actor.getSnapshot().context.persistedError).toEqual(expected);
      actor.stop();
    });

    it('keeps the saved error when a re-read fails', async () => {
      let fail = false;
      const { record, machine } = overRecord({
        read: async (chatId) => {
          if (fail) {
            throw new Error('unreadable');
          }
          return { chatId: chatNameSchema.parse(chatId), error: record.error };
        },
      });
      record.error = otherRefusal;
      const actor = started(machine);
      actor.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_a') });
      await errorIdle(actor);
      expect(actor.getSnapshot().context.persistedError).toEqual(otherRefusal);

      fail = true;
      record.error = undefined;
      actor.send({ type: 'recordChanged' });
      await errorIdle(actor);
      expect(actor.getSnapshot().context.persistedError).toEqual(otherRefusal);
      expect(actor.getSnapshot().context.fault).toBeUndefined();
      actor.stop();
    });

    it('ignores an answer for a chat it no longer holds (MC-R18)', async () => {
      const answers: Array<PromiseWithResolvers<ChatErrorReadOutput>> = [];
      const held = Promise.withResolvers<ChatLoadOutput>();
      const machine = chatPersistenceMachine.provide({
        actors: {
          loadChatActor: createAsyncLogic<ChatLoadOutput, { chatId: string }>({
            run: async ({ input }) =>
              input.chatId === 'chat_a' ? { chat: { ...chat('chat_a'), error: undefined } } : held.promise,
          }),
          readErrorActor: createAsyncLogic<ChatErrorReadOutput, { chatId: string }>({
            run: async () => {
              const answer = Promise.withResolvers<ChatErrorReadOutput>();
              answers.push(answer);
              return answer.promise;
            },
          }),
        },
      });
      const actor = started(machine);
      actor.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_a') });
      await waitFor(actor, (snapshot) => snapshot.matches({ chatLoading: 'idle', errorPersistence: 'rereading' }));

      actor.send({ type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_b') });
      answers[0]!.resolve({ chatId: chatIdSchema.parse('chat_a'), error: otherRefusal });
      await waitFor(actor, (snapshot) => snapshot.matches({ errorPersistence: 'idle' }));
      expect(actor.getSnapshot().context.activeChatId).toBe('chat_b');
      expect(actor.getSnapshot().context.persistedError).toBeUndefined();
      actor.stop();
    });
  });

  it('answers its current events or declares them ignored', () => {
    const events = [
      { type: 'setActiveChatId', chatId: chatIdSchema.parse('chat_a') },
      { type: 'handleError', error: new Error('x') },
      { type: 'setPersistedError', error: refusal },
      { type: 'clearPersistedError' },
      { type: 'turnRequested' },
      { type: 'recordChanged' },
      { type: 'setActiveExecution', execution: undefined },
      { type: 'setActiveKernel', kernel: undefined },
    ] satisfies Array<EventFromLogic<typeof chatPersistenceMachine>>;
    expect(
      unansweredEvents(chatPersistenceMachine, {
        input: {},
        events,
        limit: 20_000,
        ignore: chatPersistenceIgnoredEvents,
        serializeState: (snapshot) => JSON.stringify([snapshot.value, snapshot.context.isLoadingChat]),
      }),
    ).toEqual([]);
  });
});
