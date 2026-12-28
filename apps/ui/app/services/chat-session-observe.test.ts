import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { agentHostIdSchema } from '@taucad/project-core/agent-host-id';
import type { AgentHostId } from '@taucad/project-core/agent-host-id';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatId, CommandAnswer, HostCommand, ReadAnswer } from '@taucad/agent-host/wire';
import { ChatSessionStore } from '#services/chat-session-store.js';
import { chunksOf } from '#machines/chat-projection.logic.js';
import type { ChatSessionDeps } from '#services/chat-session-store.js';
import { compactRow, lifecycleRow, writerOwnedCatchUp } from '#machines/chat-projection.fixture.js';
import type { AgentHostClient } from '#services/agent-host-client.js';
import type { ProjectSessionActorRef } from '#machines/project-session.machine.js';
import { projectSessionsStandIn } from '#services/project-sessions.fixture.js';
import { testChatId, testMessageId, testRunId } from '#services/agent-ids.fixture.js';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId, exampleId } from '@taucad/ids/testing';
import { storedRunIdSchema, interruptIdSchema } from '@taucad/agent-host/wire';

const project1 = routeKeyFixture('project_1');
const originalCopy = routeKeyFixture('original-copy');
const otherCopy = routeKeyFixture('other-copy');
const projHome = routeKeyFixture('proj_home');
const projWorkspace = routeKeyFixture('proj_workspace');
const projectClose = routeKeyFixture('project_close');
const projectCmd = routeKeyFixture('project_cmd');

const keyProject2 = routeKeyFixture('project_2');

/** The live project sessions every store in this file follows, as the runtime hands it the registry's (A7c). */
const liveSessions = projectSessionsStandIn();

const unusedHostCommand = async (): Promise<never> => {
  throw new Error('Unexpected host command.');
};

describe('ChatSessionStore.observe', () => {
  /* The remote read retry draws full jitter (HA3); pin it to its ceiling so the delays these rows count are exact. */
  beforeEach(() => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  for (const { ending, sameTurn } of [
    { ending: 'live-ended', sameTurn: false },
    { ending: 'unreadable', sameTurn: false },
    { ending: 'live-ended', sameTurn: true },
    { ending: 'unreadable', sameTurn: true },
  ] as const) {
    it(`retires the fenced-reader retry when its retained attachment becomes ${ending} ${sameTurn ? 'before' : 'after'} retry scheduling`, async () => {
      const store = new ChatSessionStore({ projectSessions: liveSessions });
      const release = store.observe(testChatId('chat_retry_owner'), project1);
      let answer: Parameters<AgentHostClient['subscribe']>[3];
      let endLive: (() => void) | undefined;
      const connect = vi.fn(async () => ({
        catchUp: writerOwnedCatchUp,
        read: vi.fn(),
        close: async () => undefined,
        hostCommand: unusedHostCommand,
        subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
          answer = parameters[3];
          return vi.fn();
        },
        subscribeLive: (
          _chatId: string,
          _listener: Parameters<AgentHostClient['subscribeLive']>[1],
          ended?: () => void,
        ) => {
          endLive = ended;
          return vi.fn();
        },
      }));
      const unpublish = store.publishProjectHostConnector(project1, connect);
      try {
        await vi.waitFor(() => {
          expect(answer).toBeDefined();
        });
        vi.useFakeTimers();
        answer?.({ status: 'refused', chatId: testChatId('chat_retry_owner'), reason: 'owner-fenced' });
        if (!sameTurn) {
          await Promise.resolve();
        }
        if (ending === 'live-ended') {
          endLive?.();
        } else {
          answer?.({ status: 'refused', chatId: testChatId('chat_retry_owner'), reason: 'unreadable' });
        }
        await Promise.resolve();
        // HA3: the redial is the retry's first step (250 ms at the jitter's ceiling); a fenced reread does not dial.
        await vi.advanceTimersByTimeAsync(250);
        expect(connect).toHaveBeenCalledTimes(ending === 'live-ended' ? 2 : 1);
        await vi.advanceTimersByTimeAsync(1000);
        expect(connect).toHaveBeenCalledTimes(ending === 'live-ended' ? 2 : 1);
      } finally {
        unpublish();
        release();
        vi.useRealTimers();
      }
    });
  }

  it('retains live delivery while the existing retry owner recaptures a fenced reader', async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions });
    const release = store.observe(testChatId('chat_reader_recovery'), project1);
    let answer: Parameters<AgentHostClient['subscribe']>[3];
    let ended: (() => void) | undefined;
    let live: Parameters<AgentHostClient['subscribeLive']>[1] | undefined;
    const liveState = { active: false };
    let captures = 0;
    const close = vi.fn(async () => undefined);
    const stopLive = vi.fn(() => {
      liveState.active = false;
    });
    const subscribeLive = vi.fn((_chatId: string, listener: Parameters<AgentHostClient['subscribeLive']>[1]) => {
      liveState.active = true;
      live = listener;
      return stopLive;
    });
    const catchUp = async function* (): ReturnType<AgentHostClient['catchUp']> {
      captures += 1;
      if (captures === 1) {
        yield {
          type: 'refused',
          answer: { status: 'refused', chatId: testChatId('chat_reader_recovery'), reason: 'writer-owned' },
        };
        return;
      }
      yield {
        type: 'page',
        answer: {
          status: 'batch',
          chatId: testChatId('chat_reader_recovery'),
          sourceGeneration: 'replacement-writer',
          cursor: 0,
          nextCursor: 2,
          endCursor: 2,
          facts: [lifecycleRow(0, 'admitted', 'same-run'), lifecycleRow(1, 'running', 'same-run')].map((row) =>
            compactRow(row),
          ),
        },
      };
      yield {
        type: 'validated',
        health: { historyIntact: true, newerHistory: false, quarantined: false },
        position: {
          cursor: 2,
          sourceGeneration: 'replacement-writer',
          last: { leaderEpoch: 'g1', sequence: 1 },
        },
        observedEndCursor: 2,
      };
    };
    const connect = vi.fn(async () => ({
      catchUp,
      read: vi.fn(),
      close,
      hostCommand: unusedHostCommand,
      subscribeLive,
      subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
        answer = parameters[3];
        ended = parameters[2];
        return vi.fn();
      },
    }));
    const unpublish = store.publishProjectHostConnector(project1, connect);
    try {
      await vi.waitFor(() => {
        expect(answer).toBeDefined();
      });
      answer?.({ status: 'refused', chatId: testChatId('chat_reader_recovery'), reason: 'owner-fenced' });
      ended?.();
      await Promise.resolve();
      if (liveState.active) {
        live?.(testChatId('chat_reader_recovery'), {
          chatId: testChatId('chat_reader_recovery'),
          runId: storedRunIdSchema.parse('same-run'),
          sourceGeneration: 'replacement-writer',
          type: 'text-delta',
          messageId: testMessageId('assistant-1'),
          contentIndex: 0,
          delta: 'first resumed prefix',
          offset: 0,
        });
      }
      await vi.waitFor(() => {
        expect(captures).toBe(2);
      });
      expect(connect).toHaveBeenCalledOnce();
      expect(subscribeLive).toHaveBeenCalledOnce();
      expect(stopLive).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(chunksOf(store.getProjection(testChatId('chat_reader_recovery'))?.live?.chunks)).toContainEqual(
        expect.objectContaining({ type: 'text-delta', delta: 'first resumed prefix' }),
      );
    } finally {
      unpublish();
      release();
    }
  });

  it("should acquire another working copy's chat of the same id as its own session (project identity W5, audit row 22)", () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions });
    const release = store.observe(testChatId('shared-chat'), originalCopy);
    const session = store.acquire(testChatId('shared-chat'), otherCopy);
    expect(session.key).toEqual({ routeKey: otherCopy, chatId: testChatId('shared-chat') });
    expect(store.get({ routeKey: originalCopy, chatId: testChatId('shared-chat') })).toBeUndefined();
    expect(store.observedChatIdsOf(originalCopy)).toEqual(['shared-chat']);
    expect(store.observedChatIdsOf(otherCopy)).toEqual(['shared-chat']);
    store.release(session.key);
    expect(store.observedChatIdsOf(otherCopy)).toEqual([]);
    release();
    expect(store.observedChatIdsOf(originalCopy)).toEqual([]);
  });

  it('should leave the registration probe unowned when a second project observes it', () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions });
    const probeChatId = testChatId('00000000-0000-4000-8000-000000000000');
    const releaseHome = store.observe(probeChatId, projHome);
    const releaseWorkspace = store.observe(probeChatId, projWorkspace);
    expect(store.observedChatIdsOf(projHome)).toEqual([]);
    expect(store.observedChatIdsOf(projWorkspace)).toEqual([]);
    releaseHome();
    releaseWorkspace();
    expect(store.observedChatIdsOf(projHome)).toEqual([]);
  });

  it('answers a reloaded approval from the projected run without acquiring a chat or sending Start', async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions });
    const release = store.observe(testChatId('chat_approval'), project1);
    const hostCommand = vi.fn(
      async (command: HostCommand): Promise<CommandAnswer> => ({
        commandId: command.commandId,
        generation: 1,
        status: 'applied',
        effect: 'durable',
        cursor: 3,
      }),
    );
    const unpublish = store.publishProjectHostConnector(project1, async () => ({
      catchUp: writerOwnedCatchUp,
      read: vi.fn(),
      subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
        queueMicrotask(() => {
          parameters[3]?.({
            status: 'batch',
            sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
            chatId: testChatId('chat_approval'),
            cursor: 0,
            nextCursor: 4,
            endCursor: 4,
            events: [
              lifecycleRow(0, 'admitted', testRunId('run-reloaded')),
              lifecycleRow(1, 'running', testRunId('run-reloaded')),
              {
                ...lifecycleRow(2, 'paused', testRunId('run-reloaded')),
                type: 'interrupt.recorded',
                interruptId: 'interrupt-1',
                phase: 'requested',
                reason: 'ask',
              },
              lifecycleRow(3, 'paused', testRunId('run-reloaded')),
            ],
          });
        });
        return () => undefined;
      },
      hostCommand,
      close: async () => undefined,
    }));
    await vi.waitFor(() => {
      expect(store.getProjection(testChatId('chat_approval'))?.ledger.position.cursor).toBe(4);
    });

    expect(
      await store.respondToProjectedApproval(testChatId('chat_approval'), exampleId(interruptIdSchema, 'interrupt-1'), {
        approved: true,
        optionId: 'once',
      }),
    ).toBe(true);
    expect(hostCommand.mock.calls.map(([command]) => command.type)).toEqual(['resolve-interrupt', 'resume']);
    expect(hostCommand.mock.calls[0]?.[0]).toMatchObject({
      payload: {
        chatId: testChatId('chat_approval'),
        runId: testRunId('run-reloaded'),
        interruptId: 'interrupt-1',
        outcome: 'approved',
        optionId: 'once',
      },
    });
    expect(hostCommand.mock.calls[1]?.[0]).toMatchObject({
      payload: { chatId: testChatId('chat_approval'), runId: testRunId('run-reloaded') },
    });
    expect(store.get(testChatId('chat_approval'))).toBeUndefined();
    unpublish();
    release();
  });

  it('classifies unseen projected runs for Close without acquiring an SDK session', async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions });
    store.setDependencies({
      getChat: async (chatId: ChatId) => ({ name: `Name ${chatId}` }),
    } as ChatSessionDeps);
    const releases = [testChatId('chat_local'), testChatId('chat_foreign'), testChatId('chat_background')].map(
      (chatId) => store.observe(chatId, projectClose),
    );
    const unpublish = store.publishProjectHostConnector(
      projectClose,
      async () => ({
        catchUp: writerOwnedCatchUp,
        read: vi.fn(),
        subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
          const { chatId } = parameters[0];
          queueMicrotask(() => {
            parameters[3]?.({
              status: 'batch',
              sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
              chatId,
              cursor: 0,
              nextCursor: 2,
              endCursor: 2,
              events: [lifecycleRow(0, 'admitted', `run-${chatId}`), lifecycleRow(1, 'running', `run-${chatId}`)],
            });
          });
          return () => undefined;
        },
        hostCommand: unusedHostCommand,
        close: async () => undefined,
      }),
      {
        stoppability: async (chatId) =>
          chatId === testChatId('chat_local')
            ? 'stoppable'
            : chatId === testChatId('chat_foreign')
              ? 'other-build'
              : 'background-window',
      },
    );
    await vi.waitFor(() => {
      expect(store.getProjection(testChatId('chat_background'))?.ledger.position.cursor).toBe(2);
    });
    expect(await store.getProjectClosePlan(projectClose)).toEqual({
      stoppableRunCount: 1,
      stoppableChatIds: ['chat_local'],
      liveChatIds: ['chat_local', 'chat_foreign', 'chat_background'],
      continuingRuns: [
        { id: 'run-chat_foreign', label: 'Name chat_foreign', reason: 'other-build' },
        { id: 'run-chat_background', label: 'Name chat_background', reason: 'background-window' },
      ],
    });
    expect(store.get(testChatId('chat_local'))).toBeUndefined();
    unpublish();
    for (const release of releases) {
      release();
    }
  });

  it('cancels an unopened projected run through its host without acquiring an SDK session', async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions });
    const release = store.observe(testChatId('chat_unseen'), project1);
    const hostCommand = vi.fn(
      async (command: HostCommand): Promise<CommandAnswer> => ({
        commandId: command.commandId,
        generation: 1,
        status: 'applied',
        effect: 'durable',
        cursor: 2,
      }),
    );
    const unpublish = store.publishProjectHostConnector(project1, async () => ({
      catchUp: writerOwnedCatchUp,
      read: vi.fn(),
      subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
        queueMicrotask(() => {
          parameters[3]?.({
            status: 'batch',
            sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
            chatId: testChatId('chat_unseen'),
            cursor: 0,
            nextCursor: 2,
            endCursor: 2,
            events: [
              lifecycleRow(0, 'admitted', testRunId('run-unseen')),
              lifecycleRow(1, 'running', testRunId('run-unseen')),
            ],
          });
        });
        return vi.fn();
      },
      hostCommand,
      close: async () => undefined,
    }));
    await vi.waitFor(() => {
      expect(store.getProjection(testChatId('chat_unseen'))?.ledger.position.cursor).toBe(2);
    });

    await store.cancelProjectedRun(testChatId('chat_unseen'));
    expect(store.get(testChatId('chat_unseen'))).toBeUndefined();
    expect(hostCommand.mock.calls[0]?.[0]).toMatchObject({
      type: 'cancel',
      payload: { chatId: testChatId('chat_unseen'), runId: testRunId('run-unseen') },
    });
    expect(hostCommand.mock.calls[0]?.[0].commandId).toMatch(/^cmd_/u);
    expect(hostCommand).toHaveBeenCalledOnce();
    unpublish();
    release();
  });
  describe('host commands on the attachment (WP-12 step 6)', () => {
    const applied = async (command: HostCommand): Promise<CommandAnswer> => ({
      commandId: command.commandId,
      generation: 1,
      status: 'applied',
      effect: 'durable',
      cursor: 2,
    });
    const attachedCancel = async (
      options: Readonly<{
        placement: (chatId: string) => Promise<{ hostId: AgentHostId | undefined } | undefined>;
        hostCommand: (command: HostCommand) => Promise<CommandAnswer>;
        chatId: ChatId;
        runId?: string;
      }>,
    ) => {
      const runId = options.runId ?? testRunId('run-cmd');
      const store = new ChatSessionStore({ projectSessions: liveSessions });
      const release = store.observe(options.chatId, projectCmd);
      const close = vi.fn(async () => undefined);
      const hostCommand = vi.fn(options.hostCommand);
      const connect = vi.fn(async () => ({
        catchUp: writerOwnedCatchUp,
        read: vi.fn(),
        subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
          queueMicrotask(() => {
            parameters[3]?.({
              status: 'batch',
              sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
              chatId: options.chatId,
              cursor: 0,
              nextCursor: 2,
              endCursor: 2,
              events: [lifecycleRow(0, 'admitted', runId), lifecycleRow(1, 'running', runId)],
            });
          });
          return vi.fn();
        },
        hostCommand,
        close,
      }));
      const unpublish = store.publishProjectHostConnector(projectCmd, connect, { placement: options.placement });
      await vi.waitFor(() => {
        expect(store.getAttachmentStatus(options.chatId)).toBe('attached');
        expect(store.getProjection(options.chatId)?.ledger.position.cursor).toBe(2);
      });
      expect(connect).toHaveBeenCalledOnce();
      const result = await store.cancelProjectedRun(options.chatId);
      return {
        result,
        connect,
        close,
        hostCommand,
        dispose: () => {
          unpublish();
          release();
        },
      };
    };

    /* OQ-B5: a run the log recorded under a request id, before runs had their own kind, takes no command. */
    it('sends no cancel to a run an earlier version recorded under a request id', async () => {
      const { result, hostCommand, dispose } = await attachedCancel({
        chatId: testChatId('chat_old_run'),
        placement: async () => ({ hostId: undefined }),
        hostCommand: applied,
        runId: examplePrefixedId(idPrefix.request, 'oldrun'),
      });
      expect(result).toBe('absent');
      expect(hostCommand).not.toHaveBeenCalled();
      dispose();
    });

    it('sends a command on the attached client when the connector would dial the same host', async () => {
      const { result, connect, close, hostCommand, dispose } = await attachedCancel({
        chatId: testChatId('chat_borrow'),
        placement: async () => ({ hostId: undefined }),
        hostCommand: applied,
      });
      expect(result).toBe('stopped');
      expect(hostCommand).toHaveBeenCalledOnce();
      expect(connect).toHaveBeenCalledOnce();
      expect(close).not.toHaveBeenCalled();
      dispose();
    });

    it('dials its own connection when the chat now runs on another host', async () => {
      const { connect, close, hostCommand, dispose } = await attachedCancel({
        chatId: testChatId('chat_moved'),
        placement: async () => ({ hostId: agentHostIdSchema.parse('daemon-elsewhere') }),
        hostCommand: applied,
      });
      expect(hostCommand).toHaveBeenCalledOnce();
      expect(connect).toHaveBeenCalledTimes(2);
      expect(close).toHaveBeenCalledOnce();
      dispose();
    });

    it('dials its own connection when the connector cannot say where it would dial', async () => {
      const { connect, dispose } = await attachedCancel({
        chatId: testChatId('chat_unknown_placement'),
        placement: async () => undefined,
        hostCommand: applied,
      });
      expect(connect).toHaveBeenCalledTimes(2);
      dispose();
    });

    it('retires an attached client a command failed on, and sends the same key on a dialled one', async () => {
      let calls = 0;
      const { result, connect, close, hostCommand, dispose } = await attachedCancel({
        chatId: testChatId('chat_retire'),
        placement: async () => ({ hostId: undefined }),
        hostCommand: async (command) => {
          calls += 1;
          if (calls === 1) {
            throw Object.assign(new Error('closed'), { code: 'CLIENT_CLOSED' });
          }
          return applied(command);
        },
      });
      expect(result).toBe('stopped');
      expect(hostCommand).toHaveBeenCalledTimes(2);
      expect(hostCommand.mock.calls[1]?.[0].commandId).toBe(hostCommand.mock.calls[0]?.[0].commandId);
      expect(connect).toHaveBeenCalledTimes(2);
      expect(close).toHaveBeenCalledOnce();
      dispose();
    });
  });

  it('retains an unreadable fault without retrying the same log forever', async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions });
    const release = store.observe(testChatId('chat_unreadable'), project1);
    const connect = vi.fn(async () => ({
      catchUp: writerOwnedCatchUp,
      read: vi.fn(),
      subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
        queueMicrotask(() => {
          parameters[3]?.({ status: 'refused', chatId: testChatId('chat_unreadable'), reason: 'unreadable' });
          parameters[2]?.();
        });
        return vi.fn();
      },
      hostCommand: unusedHostCommand,
      close: async () => undefined,
    }));
    const unpublish = store.publishProjectHostConnector(project1, connect);
    await vi.waitFor(() => {
      expect(store.getProjection(testChatId('chat_unreadable'))?.fault).toBeDefined();
    });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 350);
    });
    expect(connect).toHaveBeenCalledOnce();
    unpublish();
    release();
  });
  it('reads every observed chat without acquiring an SDK session and preserves its cursor across connector churn', async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions });
    const close = vi.fn(async () => undefined);
    const read = vi.fn(
      async ({ chatId, cursor }: { chatId: ChatId; cursor: number }): Promise<ReadAnswer> => ({
        status: 'batch',
        sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
        chatId,
        cursor,
        nextCursor: cursor === 0 ? 1 : cursor,
        endCursor: 1,
        events: cursor === 0 ? [lifecycleRow(0, 'admitted')] : [],
      }),
    );
    const subscribe = vi.fn((...parameters: Parameters<AgentHostClient['subscribe']>) => {
      const input = parameters[0];
      const onAnswer = parameters[3];
      if (input.cursor === 0) {
        queueMicrotask(() => {
          onAnswer?.({
            status: 'batch',
            sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
            chatId: input.chatId,
            cursor: 0,
            nextCursor: 1,
            endCursor: 1,
            events: [lifecycleRow(0, 'admitted')],
          });
        });
      }
      return vi.fn();
    });
    const connect = vi.fn(
      async (
        _chatId: string,
      ): Promise<Pick<AgentHostClient, 'read' | 'catchUp' | 'subscribe' | 'hostCommand' | 'close'>> => ({
        catchUp: writerOwnedCatchUp,
        read,
        subscribe,
        hostCommand: unusedHostCommand,
        close,
      }),
    );
    const releaseA = store.observe(testChatId('chat_a'), project1);
    const releaseB = store.observe(testChatId('chat_b'), project1);
    expect(store.get(testChatId('chat_a'))).toBeUndefined();
    expect(store.observedChatIdsOf(project1)).toEqual(['chat_a', 'chat_b']);
    const unpublish = store.publishProjectHostConnector(project1, connect);
    await vi.waitFor(() => {
      expect(subscribe).toHaveBeenCalledTimes(2);
    });
    expect(store.getProjection(testChatId('chat_a'))?.ledger.position.cursor).toBe(1);
    expect(store.getProjection(testChatId('chat_b'))?.ledger.position.cursor).toBe(1);
    unpublish();
    expect(close).toHaveBeenCalledTimes(2);
    const unpublishAgain = store.publishProjectHostConnector(project1, connect);
    await vi.waitFor(() => {
      expect(subscribe).toHaveBeenCalledTimes(4);
    });
    expect(subscribe.mock.calls.slice(2).map(([input]) => input.cursor)).toEqual([1, 1]);
    expect(read).not.toHaveBeenCalled();
    unpublishAgain();
    releaseA();
    releaseB();
    expect(store.observedChatIdsOf(project1)).toEqual([]);
  });

  it('counts a projected run in an unopened chat before project Close', async () => {
    const store = new ChatSessionStore({ projectSessions: liveSessions });
    const classification = Promise.withResolvers<'stoppable'>();
    const release = store.observe(testChatId('chat_unopened'), keyProject2);
    const unpublish = store.publishProjectHostConnector(
      keyProject2,
      async () => ({
        catchUp: writerOwnedCatchUp,
        read: async (): Promise<ReadAnswer> => ({
          status: 'batch',
          sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
          chatId: testChatId('chat_unopened'),
          cursor: 0,
          nextCursor: 2,
          endCursor: 2,
          events: [lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')],
        }),
        subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
          const onAnswer = parameters[3];
          queueMicrotask(() => {
            onAnswer?.({
              status: 'batch',
              sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
              chatId: testChatId('chat_unopened'),
              cursor: 0,
              nextCursor: 2,
              endCursor: 2,
              events: [lifecycleRow(0, 'admitted'), lifecycleRow(1, 'running')],
            });
          });
          return () => undefined;
        },
        hostCommand: unusedHostCommand,
        close: async () => undefined,
      }),
      { stoppability: async () => classification.promise },
    );
    await vi.waitFor(() => {
      expect(store.getProjection(testChatId('chat_unopened'))?.ledger.position.cursor).toBe(2);
    });
    expect(store.get(testChatId('chat_unopened'))).toBeUndefined();
    let runs: readonly string[] = [];
    let stoppableRuns: readonly string[] = [];
    const send = vi.fn((event: { type: string; runs: readonly string[]; stoppableRuns: readonly string[] }) => {
      if (event.type === 'projectedRunsChanged') {
        runs = event.runs;
        stoppableRuns = event.stoppableRuns;
      }
    });
    liveSessions.set(keyProject2, {
      getSnapshot: () => ({ context: { runs, stoppableRuns } }),
      send,
    } as unknown as ProjectSessionActorRef);
    expect(send).toHaveBeenCalledWith({
      type: 'projectedRunsChanged',
      runs: ['chat_unopened'],
      stoppableRuns: [],
    });
    expect(runs).toEqual(['chat_unopened']);
    classification.resolve('stoppable');
    await vi.waitFor(() => {
      expect(stoppableRuns).toEqual(['chat_unopened']);
    });
    liveSessions.set(keyProject2, undefined);
    unpublish();
    release();
  });
});
