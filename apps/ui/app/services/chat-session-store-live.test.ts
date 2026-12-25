// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { ProviderMessage } from '@taucad/agent-host';
import type { MyUIMessage } from '@taucad/chat';
import type { AgentHostClient } from '#services/agent-host-client.js';
import { ChatSessionStore } from '#services/chat-session-store.js';
import { lifecycleRow, logRow, publishLogRows, writerOwnedCatchUp } from '#machines/chat-projection.fixture.js';
import { testChatId, testMessageId, testTurnId } from '#services/agent-ids.fixture.js';
import { storedRunIdSchema } from '@taucad/agent-host/wire';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const project = routeKeyFixture('project');

const visible = (messages: readonly MyUIMessage[]): Array<{ id: string; text: string }> =>
  messages.map((message) => ({
    id: message.id,
    text: message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(''),
  }));

const createStore = (
  foreign?: Readonly<{ readdir: () => Promise<string[]>; readFile: () => Promise<Uint8Array<ArrayBuffer>> }>,
): ChatSessionStore => {
  const store = new ChatSessionStore();
  const missing = async (): Promise<never> => {
    throw Object.assign(new Error('Missing record'), { code: 'ENOENT' });
  };
  store.setDependencies({
    getChat: async () => ({
      id: chatNameSchema.parse('chat'),
      resourceId: storedProjectIdSchema.parse(project),
      name: '',
      messages: [],
      createdAt: 0,
      updatedAt: 0,
    }),
    chatRecordsOf: () => ({
      patchChat: async () => undefined,
      touchChatRecency: async () => undefined,
      consumeChatStartupRequest: async () => undefined,
      commitCancelledDraftRestore: async () => undefined,
    }),
    client: {
      readFile: async (path) =>
        foreign !== undefined && path.endsWith('/peer.jsonl') ? foreign.readFile() : missing(),
      readdir: foreign?.readdir ?? (async () => []),
      exists: async () => false,
      writeFile: async () => undefined,
      rmdir: async () => undefined,
      unlink: async () => undefined,
    },
  });
  return store;
};

describe('ChatSessionStore live delivery through the displayed fold (T3)', () => {
  it.each(['running', 'paused'] as const)(
    'should defer foreign storage refresh during %s until the host settles while preserving active local output',
    async (phase) => {
      const encode = new TextEncoder();
      let foreignRows: readonly unknown[] = [];
      const readFile = vi.fn(async () =>
        encode.encode(foreignRows.map((row) => JSON.stringify(row)).join('\n') + '\n'),
      );
      const store = createStore({ readdir: async () => (foreignRows.length === 0 ? [] : ['peer.jsonl']), readFile });
      const session = store.acquire(testChatId('chat'), project);
      await vi.waitFor(() => {
        expect(store.get(testChatId('chat'))?.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
      });
      publishLogRows(store, testChatId('chat'), [
        {
          ...lifecycleRow(0, 'admitted', 'local'),
          admission: {
            kind: 'tau',
            turnId: testTurnId('local-u'),
            message: { id: testMessageId('local-u'), role: 'user', content: 'Local prompt' },
          },
        },
        lifecycleRow(1, 'running', 'local'),
        logRow(2, {
          runId: 'local',
          type: 'message.appended',
          message: {
            id: testMessageId('local-a'),
            role: 'assistant',
            content: [{ type: 'text', text: 'Held local output' }],
          },
        }),
      ]);
      await vi.waitFor(() => {
        expect(visible(session.messages).map((message) => message.text)).toContain('Held local output');
      });
      foreignRows = [
        {
          ...lifecycleRow(0, 'admitted', 'foreign'),
          leaderEpoch: 'peer',
          recordedAt: '2026-09-27T00:00:00.000Z',
          admission: {
            kind: 'tau',
            turnId: testTurnId('peer-u'),
            message: { id: testMessageId('peer-u'), role: 'user', content: 'Foreign prompt' },
          },
        },
        { ...lifecycleRow(1, 'running', 'foreign'), leaderEpoch: 'peer' },
        {
          ...logRow(2, {
            runId: 'foreign',
            type: 'message.appended',
            message: {
              id: testMessageId('peer-a'),
              role: 'assistant',
              content: [{ type: 'text', text: 'Unique foreign answer' }],
            },
          }),
          leaderEpoch: 'peer',
        },
        { ...lifecycleRow(3, 'completed', 'foreign'), leaderEpoch: 'peer' },
      ];
      if (phase === 'paused') {
        publishLogRows(store, testChatId('chat'), [lifecycleRow(3, 'paused', 'local')], 3);
        await vi.waitFor(() => {
          expect(store.getChatStatus(testChatId('chat'))).toBe('ready');
        });
      }
      const terminalCursor = phase === 'paused' ? 4 : 3;
      try {
        await store.refreshFromStorage(testChatId('chat'));
        expect(readFile).not.toHaveBeenCalled();
        expect(visible(session.messages).map((message) => message.text)).toContain('Held local output');
        publishLogRows(store, testChatId('chat'), [lifecycleRow(terminalCursor, 'completed', 'local')], terminalCursor);
        await vi.waitFor(() => {
          expect(visible(session.messages).map((message) => message.text)).toEqual([
            'Foreign prompt',
            'Unique foreign answer',
            'Local prompt',
            'Held local output',
          ]);
        });
        expect(readFile).toHaveBeenCalledTimes(1);
      } finally {
        publishLogRows(
          store,
          testChatId('chat'),
          [lifecycleRow(terminalCursor + 1, 'completed', 'local')],
          terminalCursor + 1,
        );
        store.release(testChatId('chat'));
      }
    },
  );

  it.each([
    { kind: 'text', checkpoint: false },
    { kind: 'thinking', checkpoint: false },
    { kind: 'text', checkpoint: true },
    { kind: 'thinking', checkpoint: true },
  ] as const)(
    'should show authoritative $kind replacing its preview (checkpoint=$checkpoint)',
    async ({ kind, checkpoint }) => {
      const store = createStore();
      const startCursor = checkpoint ? 3 : 2;
      const canonical: Extract<ProviderMessage, { role: 'assistant' }> = {
        id: testMessageId('assistant-1'),
        role: 'assistant',
        content: [kind === 'text' ? { type: 'text', text: 'BBBB' } : { type: 'thinking', thinking: 'BBBB' }],
      };
      let deliverLive: Parameters<AgentHostClient['subscribeLive']>[1] | undefined;
      let endLive: (() => void) | undefined;
      const hostCommand = vi.fn<AgentHostClient['hostCommand']>();
      const connect = async () => ({
        hostCommand,
        catchUp: writerOwnedCatchUp,
        read: vi.fn<AgentHostClient['read']>(),
        subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
          queueMicrotask(() => {
            parameters[3]?.({
              status: 'batch',
              sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
              sourceGeneration: 'writer-live',
              chatId: testChatId('chat'),
              cursor: parameters[0].cursor,
              nextCursor: startCursor,
              endCursor: startCursor,
              events:
                parameters[0].cursor === 0
                  ? [
                      {
                        ...lifecycleRow(0, 'admitted'),
                        admission: {
                          kind: 'tau',
                          turnId: testTurnId('u'),
                          message: { id: testMessageId('u'), role: 'user', content: 'Prompt' },
                        },
                      },
                      lifecycleRow(1, 'running'),
                      ...(checkpoint
                        ? [
                            logRow(2, {
                              type: 'message.appended',
                              message: {
                                ...canonical,
                                content: [
                                  kind === 'text'
                                    ? { type: 'text', text: 'AAAA' }
                                    : { type: 'thinking', thinking: 'AAAA' },
                                ],
                                metadata: { tauInternal: { kind: 'stream-checkpoint', streamState: 'checkpoint' } },
                              },
                            }),
                          ]
                        : []),
                    ]
                  : [],
            });
          });
          return vi.fn();
        },
        subscribeLive: (
          _chatId: string,
          listener: Parameters<AgentHostClient['subscribeLive']>[1],
          onEnded?: () => void,
        ) => {
          deliverLive = listener;
          endLive = onEnded;
          return vi.fn();
        },
        close: vi.fn(async () => undefined),
      });
      const session = store.acquire(testChatId('chat'), project);
      const unobserve = store.observe(testChatId('chat'), project);
      const unpublish = store.publishProjectHostConnector(project, connect);
      const output = (): string =>
        session.messages
          .flatMap((message) =>
            message.parts.flatMap((part) => (part.type === 'text' || part.type === 'reasoning' ? [part.text] : [])),
          )
          .join('|');
      await vi.waitFor(() => {
        expect(deliverLive).toBeDefined();
        expect(session.messages[0]?.id).toBe('u');
      });
      const identity = {
        sourceGeneration: 'writer-live',
        chatId: testChatId('chat'),
        runId: storedRunIdSchema.parse('run_1'),
        messageId: testMessageId('assistant-1'),
        contentIndex: 0,
      };
      deliverLive?.(testChatId('chat'), {
        ...identity,
        type: kind === 'text' ? 'text-delta' : 'thinking-delta',
        delta: 'AAAA',
        offset: 0,
      });
      await vi.waitFor(() => {
        expect(output()).toBe('Prompt|AAAA');
      });
      deliverLive?.(testChatId('chat'), {
        ...identity,
        type: kind === 'text' ? 'text-end' : 'thinking-end',
        content: 'BBBB',
      });
      await vi.waitFor(() => {
        expect(output()).toBe('Prompt|BBBB');
      });
      publishLogRows(
        store,
        testChatId('chat'),
        [
          logRow(
            startCursor,
            checkpoint
              ? {
                  type: 'message.envelope-replaced',
                  messageId: canonical.id,
                  replacement: canonical,
                }
              : { type: 'message.appended', message: canonical },
          ),
        ],
        startCursor,
      );
      endLive?.();
      await vi.waitFor(() => {
        expect(output()).toBe('Prompt|BBBB');
      });
      publishLogRows(store, testChatId('chat'), [lifecycleRow(startCursor + 1, 'completed')], startCursor + 1);
      await vi.waitFor(() => {
        expect(store.getChatStatus(testChatId('chat'))).toBe('ready');
        expect(output()).toBe('Prompt|BBBB');
      });
      expect(hostCommand).not.toHaveBeenCalled();
      unpublish();
      unobserve();
      store.release(testChatId('chat'));
    },
  );

  /* T10: the UI's own clock for when a live run's text first showed, kept apart from the API's model-text time. */
  it.each([
    { visibility: 'visible', seeded: false, times: 1 },
    { visibility: 'hidden', seeded: false, times: 0 },
    { visibility: 'visible', seeded: true, times: 0 },
  ] as const)(
    'should time a live run’s first shown text once, on the frame after it arrives (page $visibility, text already there: $seeded)',
    async ({ visibility, seeded, times }) => {
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        queueMicrotask(() => {
          callback(0);
        });
        return 1;
      });
      vi.stubGlobal('document', { visibilityState: visibility });
      const store = createStore();
      let deliverLive: Parameters<AgentHostClient['subscribeLive']>[1] | undefined;
      const connect = async () => ({
        hostCommand: vi.fn<AgentHostClient['hostCommand']>(),
        catchUp: writerOwnedCatchUp,
        read: vi.fn<AgentHostClient['read']>(),
        subscribe: (...parameters: Parameters<AgentHostClient['subscribe']>) => {
          queueMicrotask(() => {
            parameters[3]?.({
              status: 'batch',
              sourceHealth: { historyIntact: true, newerHistory: false, quarantined: false },
              sourceGeneration: 'writer-live',
              chatId: testChatId('chat'),
              cursor: parameters[0].cursor,
              nextCursor: seeded ? 3 : 2,
              endCursor: seeded ? 3 : 2,
              events:
                parameters[0].cursor === 0
                  ? [
                      {
                        ...lifecycleRow(0, 'admitted'),
                        admission: {
                          kind: 'tau',
                          turnId: testTurnId('u'),
                          message: { id: testMessageId('u'), role: 'user', content: 'Prompt' },
                        },
                      },
                      lifecycleRow(1, 'running'),
                      /* A page that opens mid-run finds text it did not see arrive. */
                      ...(seeded
                        ? [
                            logRow(2, {
                              type: 'message.appended',
                              message: {
                                id: testMessageId('assistant-0'),
                                role: 'assistant',
                                content: [{ type: 'text', text: 'Earlier' }],
                              },
                            }),
                          ]
                        : []),
                    ]
                  : [],
            });
          });
          return vi.fn();
        },
        subscribeLive: (_chatId: string, listener: Parameters<AgentHostClient['subscribeLive']>[1]) => {
          deliverLive = listener;
          return vi.fn();
        },
        close: vi.fn(async () => undefined),
      });
      const presented = vi.fn<(chatId: string, runId: string, at: number) => Promise<void>>(async () => undefined);
      const session = store.acquire(testChatId('chat'), project);
      const unobserve = store.observe(testChatId('chat'), project);
      const unpublish = store.publishProjectHostConnector(project, connect, { presented });
      await vi.waitFor(() => {
        expect(deliverLive).toBeDefined();
        expect(session.messages[0]?.id).toBe('u');
      });
      const identity = {
        sourceGeneration: 'writer-live',
        chatId: testChatId('chat'),
        runId: storedRunIdSchema.parse('run_1'),
        messageId: testMessageId('assistant-1'),
        contentIndex: 0,
      };
      const before = Date.now();
      deliverLive?.(testChatId('chat'), { ...identity, type: 'text-delta', delta: 'AA', offset: 0 });
      deliverLive?.(testChatId('chat'), { ...identity, type: 'text-delta', delta: 'BB', offset: 2 });
      await vi.waitFor(() => {
        expect(visible(session.messages).some((message) => message.text.endsWith('AABB'))).toBe(true);
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });

      expect(presented).toHaveBeenCalledTimes(times);
      if (times > 0) {
        expect(presented).toHaveBeenCalledWith('chat', 'run_1', expect.any(Number));
        expect(presented.mock.calls[0]![2]).toBeGreaterThanOrEqual(before);
      }
      unpublish();
      unobserve();
      store.release(testChatId('chat'));
      vi.unstubAllGlobals();
    },
  );

  /* D-UI-10: every streamed chunk woke every chat subscriber, so a long answer
   * re-rendered the transcript once per token. */
  it('should coalesce a burst of message updates into one leading and one trailing notification', async () => {
    const store = createStore();
    store.acquire(testChatId('chat'), project);
    await vi.waitFor(() => {
      expect(store.get(testChatId('chat'))?.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    /* T2: the transcript is the fold of the projection, so the burst is a run of live text deltas. */
    publishLogRows(store, testChatId('chat'), [
      lifecycleRow(0, 'admitted'),
      lifecycleRow(1, 'running'),
      logRow(2, { type: 'message.appended', message: { id: testMessageId('user-1'), role: 'user', content: 'Go.' } }),
    ]);
    const text = {
      chatId: testChatId('chat'),
      runId: storedRunIdSchema.parse('run_1'),
      messageId: testMessageId('step-1'),
      contentIndex: 0,
    } as const;
    store.receiveHostLiveEvent(testChatId('chat'), { type: 'text-start', ...text });
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    const listener = vi.fn();
    const unsubscribe = store.subscribeChat(testChatId('chat'), listener);
    for (let index = 0; index < 20; index++) {
      store.receiveHostLiveEvent(testChatId('chat'), { type: 'text-delta', ...text, delta: 'x', offset: index });
    }
    expect(listener.mock.calls.length).toBeLessThanOrEqual(1);
    // A trailing announcement carries the burst's last delta; a timer still open from the text start may absorb the
    // leading one under load, so at most two wake the subscriber.
    await vi.waitFor(() => {
      expect(visible(store.get(testChatId('chat'))!.messages).at(-1)?.text).toBe('x'.repeat(20));
      expect(listener.mock.calls.length).toBeGreaterThanOrEqual(1);
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 120);
    });
    expect(listener.mock.calls.length).toBeLessThanOrEqual(2);
    expect(visible(store.get(testChatId('chat'))!.messages).at(-1)).toEqual({ id: 'run_1', text: 'x'.repeat(20) });
    unsubscribe();
    store.release(testChatId('chat'));
  });

  it('should hold the throttled transcript for a reader the projection topic wakes per live event (D-UI-10)', async () => {
    const store = createStore();
    store.acquire(testChatId('chat'), project);
    await vi.waitFor(() => {
      expect(store.get(testChatId('chat'))?.persistenceActorRef.getSnapshot().context.isLoadingChat).toBe(false);
    });
    publishLogRows(store, testChatId('chat'), [
      lifecycleRow(0, 'admitted'),
      lifecycleRow(1, 'running'),
      logRow(2, { type: 'message.appended', message: { id: testMessageId('user-1'), role: 'user', content: 'Go.' } }),
    ]);
    const text = {
      chatId: testChatId('chat'),
      runId: storedRunIdSchema.parse('run_1'),
      messageId: testMessageId('step-1'),
      contentIndex: 0,
    } as const;
    store.receiveHostLiveEvent(testChatId('chat'), { type: 'text-start', ...text });
    await new Promise((resolve) => {
      setTimeout(resolve, 100);
    });
    /* A `useChatSelector` reader: subscribed to both topics, reading the transcript whenever either wakes it. */
    const seen = new Set<unknown>();
    const read = (): void => {
      seen.add(store.get(testChatId('chat'))!.messages);
    };
    read();
    seen.clear();
    const unsubscribeChat = store.subscribeChat(testChatId('chat'), read);
    const unsubscribeProjection = store.subscribeProjection(testChatId('chat'), read);
    for (let index = 0; index < 20; index++) {
      store.receiveHostLiveEvent(testChatId('chat'), { type: 'text-delta', ...text, delta: 'x', offset: index });
    }
    expect(seen.size).toBeLessThanOrEqual(1);
    await new Promise((resolve) => {
      setTimeout(resolve, 120);
    });
    expect(seen.size).toBeLessThanOrEqual(2);
    expect(visible(store.get(testChatId('chat'))!.messages).at(-1)).toEqual({ id: 'run_1', text: 'x'.repeat(20) });
    unsubscribeChat();
    unsubscribeProjection();
    store.release(testChatId('chat'));
  });

  it('keeps durable steering between preceding and subsequent output throughout live delivery', async () => {
    const store = createStore();
    const session = store.acquire(testChatId('chat'), project);
    const user = { id: testMessageId('original'), role: 'user', content: 'Make a part' };
    const snapshots: Array<ReturnType<typeof visible>> = [];
    const unsubscribe = store.subscribeChat(testChatId('chat'), () => {
      snapshots.push(visible(session.messages));
    });
    publishLogRows(store, testChatId('chat'), [
      {
        ...lifecycleRow(0, 'admitted'),
        admission: { kind: 'tau', turnId: user.id, message: user },
      },
      lifecycleRow(1, 'running'),
      logRow(2, {
        type: 'message.appended',
        message: {
          id: testMessageId('before'),
          role: 'assistant',
          content: [{ type: 'text', text: 'Before steering' }],
        },
      }),
    ]);
    await vi.waitFor(() => {
      expect(visible(session.messages)).toEqual([
        { id: 'original', text: 'Make a part' },
        { id: 'run_1', text: 'Before steering' },
      ]);
    });
    publishLogRows(
      store,
      testChatId('chat'),
      [
        logRow(3, {
          type: 'message.appended',
          message: { id: testMessageId('steer:command'), role: 'user', content: 'Use PETG' },
        }),
      ],
      3,
    );
    await vi.waitFor(() => {
      expect(visible(session.messages).slice(0, 3)).toEqual([
        { id: 'original', text: 'Make a part' },
        { id: 'run_1', text: 'Before steering' },
        { id: 'steer:command', text: 'Use PETG' },
      ]);
    });
    publishLogRows(
      store,
      testChatId('chat'),
      [
        logRow(4, {
          type: 'message.appended',
          message: {
            id: testMessageId('after'),
            role: 'assistant',
            content: [{ type: 'text', text: 'After steering' }],
          },
        }),
      ],
      4,
    );
    await vi.waitFor(() => {
      expect(visible(session.messages)).toEqual([
        { id: 'original', text: 'Make a part' },
        { id: 'run_1', text: 'Before steering' },
        { id: 'steer:command', text: 'Use PETG' },
        { id: 'run_1:steer:command', text: 'After steering' },
      ]);
    });
    publishLogRows(store, testChatId('chat'), [lifecycleRow(5, 'completed')], 5);
    await vi.waitFor(() => {
      expect(store.getChatStatus(testChatId('chat'))).toBe('ready');
    });
    expect(snapshots.every((snapshot) => new Set(snapshot.map((message) => message.id)).size === snapshot.length)).toBe(
      true,
    );
    expect(visible(session.messages).map((message) => message.text)).toEqual([
      'Make a part',
      'Before steering',
      'Use PETG',
      'After steering',
    ]);
    expect(snapshots.length).toBeGreaterThan(0);
    unsubscribe();
    store.release(testChatId('chat'));
  });

  it('should show no answer for a new run until its canonical input is available', async () => {
    const store = createStore();
    const session = store.acquire(testChatId('chat'), project);
    const first = { id: testMessageId('original'), role: 'user', content: 'Which printer?' };
    publishLogRows(store, testChatId('chat'), [
      {
        ...lifecycleRow(0, 'admitted'),
        admission: { kind: 'tau', turnId: first.id, message: first },
      },
      lifecycleRow(1, 'running'),
      logRow(2, {
        type: 'message.appended',
        message: {
          id: testMessageId('before'),
          role: 'assistant',
          content: [{ type: 'text', text: 'Use X1C' }],
        },
      }),
      lifecycleRow(3, 'completed'),
    ]);
    await vi.waitFor(() => {
      expect(visible(session.messages)).toEqual([
        { id: 'original', text: 'Which printer?' },
        { id: 'run_1', text: 'Use X1C' },
      ]);
    });
    publishLogRows(
      store,
      testChatId('chat'),
      [lifecycleRow(4, 'admitted', 'next'), lifecycleRow(5, 'running', 'next')],
      4,
    );
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20);
    });
    expect(visible(session.messages)).toEqual([
      { id: 'original', text: 'Which printer?' },
      { id: 'run_1', text: 'Use X1C' },
    ]);
    expect(store.getChatStatus(testChatId('chat'))).toBe('streaming');
    publishLogRows(
      store,
      testChatId('chat'),
      [
        logRow(6, {
          runId: 'next',
          type: 'message.appended',
          message: {
            id: testMessageId('next-user'),
            role: 'user',
            content: 'What other printers?',
          },
        }),
        logRow(7, {
          runId: 'next',
          type: 'message.appended',
          message: {
            id: testMessageId('after'),
            role: 'assistant',
            content: [{ type: 'text', text: 'A1 is available' }],
          },
        }),
        lifecycleRow(8, 'completed', 'next'),
      ],
      6,
    );
    await vi.waitFor(() => {
      expect(visible(session.messages).map((message) => message.text)).toEqual([
        'Which printer?',
        'Use X1C',
        'What other printers?',
        'A1 is available',
      ]);
    });
    store.release(testChatId('chat'));
  });
});
