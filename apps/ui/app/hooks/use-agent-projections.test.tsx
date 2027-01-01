// @vitest-environment jsdom
import type { ChatId } from '@taucad/project-core/chat-id';
import { testChatId } from '#services/agent-ids.fixture.js';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createActor } from 'xstate';
import type { Chat, MyUIMessage } from '@taucad/chat';
import { chatSessionMachine } from '#machines/chat-session.machine.js';
import type { ChatSessionActorRef } from '#machines/chat-session.machine.js';
import type * as ProjectionLogic from '#machines/chat-projection.logic.js';
import type { ResolvedModel } from '#hooks/use-models.js';
import { selectProjectedChatStatus } from '#hooks/use-sidebar-status.js';
import type { ChatSidebarStatus } from '#hooks/use-sidebar-status.js';
import { buildAgentProjection, sortAgentProjections, useAgentProjections } from '#hooks/use-agent-projections.js';
import type { AgentProjection } from '#hooks/use-agent-projections.js';
import { useChatRecords } from '#hooks/use-chat-records.js';
import { useProjectChatUsage } from '#hooks/use-chats.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import { useModels } from '#hooks/use-models.js';
import { useProject } from '#hooks/use-project.js';
import type { ChatSession, ChatSessionStore } from '#services/chat-session-store.js';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import { creditOperationIdSchema } from '@taucad/project-core/credit-operation-id';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { exampleId } from '@taucad/ids/testing';
import type { StoredRunId } from '@taucad/agent-host/wire';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const project1 = routeKeyFixture('project-1');

vi.mock('@xstate/react', () => ({
  useSelector: <Snapshot, Selection>(
    actor: { getSnapshot: () => Snapshot },
    selector: (snapshot: Snapshot) => Selection,
  ): Selection => selector(actor.getSnapshot()),
}));
vi.mock('#hooks/use-chats.js', () => ({ useProjectChatUsage: vi.fn(() => new Map()) }));
vi.mock('#hooks/use-chat-records.js', () => ({ useChatRecords: vi.fn() }));
vi.mock('#hooks/chat-session-store-provider.js', () => ({ useChatSessionStore: vi.fn() }));
vi.mock('#hooks/use-models.js', () => ({ useModels: vi.fn() }));
vi.mock('#hooks/use-project.js', () => ({ useProject: vi.fn() }));

/* What a chat is doing comes from its log through the sidebar's one selector (TD4). Each chat's run is set on a
 * stand-in log here, read through the projection's own selectors, so the pane's coarsening is what is under test. */
type LogFacts = Readonly<{ lifecycle?: string; failure?: string; approvals?: number }>;

const logs = vi.hoisted(() => new Map<string, LogFacts>());

vi.mock('#machines/chat-projection.logic.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ProjectionLogic>();
  const standIn = (projection: Readonly<Record<string, unknown>>): LogFacts | undefined => {
    const chatId = (projection as { readonly standInLog?: string }).standInLog;
    return chatId === undefined ? undefined : logs.get(chatId);
  };
  return {
    ...actual,
    selectCaughtUp: (projection: ProjectionLogic.ChatProjection) =>
      standIn(projection) === undefined ? actual.selectCaughtUp(projection) : true,
    selectCurrentRun: (projection: ProjectionLogic.ChatProjection) => {
      const facts = standIn(projection);
      if (facts === undefined) {
        return actual.selectCurrentRun(projection);
      }
      return facts.lifecycle === undefined ? undefined : { runId: 'run_1', lifecycle: facts.lifecycle };
    },
    selectToolsInFlight: (projection: ProjectionLogic.ChatProjection) =>
      standIn(projection) === undefined ? actual.selectToolsInFlight(projection) : { count: 0 },
    selectOpenInterrupts: (projection: ProjectionLogic.ChatProjection) => {
      const facts = standIn(projection);
      return facts === undefined
        ? actual.selectOpenInterrupts(projection)
        : Object.fromEntries(
            Array.from({ length: facts.approvals ?? 0 }, (_, index) => [`interrupt_${String(index)}`, {}]),
          );
    },
    selectRunFailure: (projection: ProjectionLogic.ChatProjection, runId: StoredRunId) => {
      const facts = standIn(projection);
      return facts === undefined ? actual.selectRunFailure(projection, runId) : facts.failure;
    },
  };
});

/** The chat's log, as the store's page facts carry it. */
const projectionOf = (chatId: string): ProjectionLogic.ChatProjection | undefined =>
  logs.has(chatId) ? ({ standInLog: chatId } as unknown as ProjectionLogic.ChatProjection) : undefined;

/** Set the chat's log and read what the one selector says of it. */
const statusOf = (chatId: string, facts: LogFacts, unread = false): ChatSidebarStatus => {
  logs.set(chatId, facts);
  return selectProjectedChatStatus(projectionOf(chatId), unread);
};

const defaultModel: ResolvedModel = {
  id: 'openai/gpt-default',
  name: 'GPT Default',
  family: 'gpt',
  provider: { id: 'openai', name: 'OpenAI' },
  isResolved: true,
  isNamePending: false,
};
const claudeModel: ResolvedModel = {
  id: 'anthropic/claude-sonnet',
  name: 'Claude Sonnet',
  family: 'claude',
  provider: { id: 'anthropic', name: 'Anthropic' },
  isResolved: true,
  isNamePending: false,
};
const resolveModel = (id: string): ResolvedModel => (id === claudeModel.id ? claudeModel : defaultModel);

const message = (id: string, createdAt: number, parts: MyUIMessage['parts'] = []): MyUIMessage => ({
  id,
  role: 'user',
  parts,
  metadata: { createdAt, status: 'success' },
});

const usageMessage = (id: string, createdAt: number, operationId: string): MyUIMessage => ({
  ...message(id, createdAt, [
    {
      type: 'data-usage',
      data: {
        type: 'usage',
        id: `usage-${id}`,
        operationId: creditOperationIdSchema.parse(operationId),
        model: 'gpt-default',
        inputTokens: 1,
        outputTokens: 1,
        reasoningTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    },
  ]),
  role: 'assistant',
});

const chat = (id: string, updatedAt: number, messages: MyUIMessage[] = []): Chat => ({
  id: chatNameSchema.parse(id),
  resourceId: storedProjectIdSchema.parse(project1),
  name: `Agent ${id}`,
  messages,
  createdAt: updatedAt - 100,
  updatedAt,
});

/** The chat's own machine: its root, whose `revision` region still carries the branch facets. */
const driven = (chatId: ChatId): ChatSessionActorRef => {
  const actor = createActor(chatSessionMachine, { input: { chatId, projectId: project1 } });
  actor.start();
  return actor;
};

const buildSession = ({
  chatEntity,
  activeExecution,
}: {
  readonly chatEntity: Chat;
  readonly activeExecution?: Chat['activeExecution'];
}): ChatSession =>
  ({
    chatId: chatEntity.id,
    get messages() {
      return chatEntity.messages;
    },
    chat: { messages: chatEntity.messages, error: undefined },
    persistenceActorRef: {
      getSnapshot: () => ({ context: { activeExecution } }),
      subscribe: () => ({ unsubscribe: vi.fn() }),
    },
    stateActorRef: driven(testChatId(chatEntity.id)),
  }) as unknown as ChatSession;

const project = {
  editorRef: { getSnapshot: () => ({ context: { focusedChatId: 'chat-focused' } }) },
  routeKey: project1,
};

beforeEach(() => {
  logs.clear();
  vi.mocked(useProject).mockReturnValue(project as unknown as ReturnType<typeof useProject>);
  vi.mocked(useModels).mockReturnValue({ selectedModel: defaultModel, resolveModel } as unknown as ReturnType<
    typeof useModels
  >);
});

describe('buildAgentProjection', () => {
  it('projects live focus, model/provider, the default branch, and running state', () => {
    const source = chat('chat-focused', 100, [message('turn-1', 200)]);
    const session = buildSession({ chatEntity: source, activeExecution: { kind: 'tau', model: claudeModel.id } });

    expect(
      buildAgentProjection({
        chat: source,
        chatId: testChatId(source.id),
        session,
        status: statusOf(source.id, { lifecycle: 'running' }),
        focusedChatId: testChatId(source.id),
        defaultModel,
        resolveModel,
        defaultWorkspace: 'tau',
      }),
    ).toMatchObject({
      state: 'running',
      detail: 'Working…',
      focused: true,
      lastActivityAt: 200,
      model: { name: 'Claude Sonnet', provider: 'Anthropic' },
      workspace: 'tau',
      /* No chat has a branch of its own — turns attach to the chat's checkout
       * and never create one (A29, S11) — and a row with no landed turn names
       * no line rather than guessing `main` (I6). */
      branch: undefined,
      unread: false,
    });
  });

  it('makes approvals waiting and consumes durable unread/workspace/branch state', () => {
    const source = chat('chat-waiting', 100, [message('turn-2', 300)]);
    const session = buildSession({ chatEntity: source });

    expect(
      buildAgentProjection({
        chat: source,
        chatId: testChatId(source.id),
        session,
        status: statusOf(source.id, { lifecycle: 'completed' }, true),
        focusedChatId: testChatId('chat-focused'),
        defaultModel,
        resolveModel,
        defaultWorkspace: 'tau',
        metadata: { workspace: 'solver-node-3', branch: 'fea/load-case-b' },
      }),
    ).toMatchObject({
      workspace: 'solver-node-3',
      branch: 'fea/load-case-b',
      /* The completion is what the person has not seen; the store's derived answer says so, and no second record
       * does (I26, PV-S8). */
      unread: true,
    });

    const waiting = buildSession({ chatEntity: source });
    expect(
      buildAgentProjection({
        chat: source,
        chatId: testChatId(source.id),
        session: waiting,
        status: statusOf(source.id, { lifecycle: 'running', approvals: 1 }),
        focusedChatId: testChatId('chat-focused'),
        defaultModel,
        resolveModel,
        defaultWorkspace: 'tau',
      }),
    ).toMatchObject({ state: 'waiting', pendingApprovalCount: 1, detail: 'Needs your approval · 1' });
  });

  it('preserves error and idle as distinct terminal states', () => {
    const failed = chat('chat-error', 300);
    const idle = chat('chat-idle', 200);

    expect(
      buildAgentProjection({
        chat: failed,
        chatId: testChatId(failed.id),
        session: buildSession({ chatEntity: failed }),
        status: statusOf(failed.id, { lifecycle: 'failed', failure: 'Solver connection failed' }),
        defaultModel,
        resolveModel,
        defaultWorkspace: 'tau',
      }),
    ).toMatchObject({ state: 'error', detail: 'Failed · Solver connection failed' });

    const idleProjection = buildAgentProjection({
      chat: idle,
      chatId: testChatId(idle.id),
      session: buildSession({ chatEntity: idle }),
      status: statusOf(idle.id, {}),
      defaultModel,
      resolveModel,
      defaultWorkspace: 'tau',
    });
    expect(idleProjection).toMatchObject({ state: 'idle' });
    expect(idleProjection).not.toHaveProperty('detail');
  });

  it('uses host-log usage and message time for a parked record without transcript messages', () => {
    const { messages: _messages, ...record } = chat('chat-parked', 100);
    expect(
      buildAgentProjection({
        chat: record,
        chatId: testChatId(record.id),
        history: {
          operationIds: [exampleId(creditOperationIdSchema, 'operation-old')],
          lastActivityAt: 250,
          inputTokens: 4,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          parts: 1,
        },
        defaultModel,
        resolveModel,
        defaultWorkspace: 'tau',
      }),
    ).toMatchObject({ operationIds: ['operation-old'], lastActivityAt: 250, state: 'idle' });
  });

  it('should retain durable recency while a parked record awaits its host history', () => {
    const { messages: _messages, ...record } = chat('chat-awaiting-history', 200);
    record.recencyAt = 450;
    expect(
      buildAgentProjection({
        chat: record,
        chatId: testChatId(record.id),
        defaultModel,
        resolveModel,
        defaultWorkspace: 'tau',
      }),
    ).toMatchObject({ lastActivityAt: 450, operationIds: [] });
  });

  it('should include live funded work while a prior history summary is catching up, then trust settled history', () => {
    const source = chat('chat-running', 200, [usageMessage('live-usage', 400, 'operation-new')]);
    const history = {
      operationIds: [exampleId(creditOperationIdSchema, 'operation-old')],
      lastActivityAt: 250,
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      parts: 1,
    };
    const running = buildAgentProjection({
      chat: source,
      chatId: testChatId(source.id),
      history,
      session: buildSession({ chatEntity: source }),
      status: statusOf(source.id, { lifecycle: 'running' }),
      defaultModel,
      resolveModel,
      defaultWorkspace: 'tau',
    });
    expect(running).toMatchObject({ operationIds: ['operation-new', 'operation-old'], lastActivityAt: 400 });

    const settled = buildAgentProjection({
      chat: source,
      chatId: testChatId(source.id),
      history,
      session: buildSession({ chatEntity: source }),
      status: statusOf(source.id, { lifecycle: 'completed' }),
      defaultModel,
      resolveModel,
      defaultWorkspace: 'tau',
    });
    expect(settled).toMatchObject({ operationIds: ['operation-old'], lastActivityAt: 250 });
  });

  it('reads idle for a chat whose project is not live, with no second derivation', () => {
    const parked = chat('chat-parked', 100);
    parked.error = { category: 'generic', title: 'Failed', message: 'Solver connection failed' };
    const parkedProjection = buildAgentProjection({
      chat: parked,
      chatId: testChatId(parked.id),
      defaultModel,
      resolveModel,
      defaultWorkspace: 'tau',
    });
    expect(parkedProjection).toMatchObject({ state: 'idle', pendingApprovalCount: 0 });
    expect(parkedProjection).not.toHaveProperty('detail');
  });

  /* W8 (D9, I26): the chat row is no source of unread. A legacy chat whose
   * record still carries `hasUnreadTurn` reads unread only when the store says so (PV-S8). */
  it('ignores a legacy hasUnreadTurn on the chat row', () => {
    const legacy = Object.assign(chat('chat-legacy', 100), { hasUnreadTurn: true });

    expect(
      buildAgentProjection({
        chat: legacy,
        chatId: testChatId(legacy.id),
        defaultModel,
        resolveModel,
        defaultWorkspace: 'tau',
      }),
    ).toMatchObject({
      unread: false,
    });
  });

  it('orders attention and active work ahead of errors and idle agents', () => {
    const agent = (chatId: ChatId, state: AgentProjection['state'], focused = false): AgentProjection => ({
      chatId,
      name: chatId,
      state,
      focused,
      lastActivityAt: 1,
      model: { id: defaultModel.id, name: defaultModel.name, family: defaultModel.family, provider: 'OpenAI' },
      workspace: 'tau',
      branch: 'main',
      pendingApprovalCount: 0,
      operationIds: [],
      unread: false,
    });

    expect(
      sortAgentProjections([
        agent(testChatId('idle'), 'idle'),
        agent(testChatId('running'), 'running'),
        agent(testChatId('error'), 'error'),
        agent(testChatId('waiting'), 'waiting'),
      ]).map((projection) => projection.chatId),
    ).toEqual(['waiting', 'running', 'error', 'idle']);
  });
});

describe('useAgentProjections', () => {
  it('subscribes to background sessions and projects concurrent runs without acquiring them', () => {
    const chats = [chat('chat-focused', 100, [message('turn-focused', 120)]), chat('chat-background', 90)];
    const listeners = new Set<() => void>();
    const sessions = new Map<string, ReturnType<typeof buildSession>>(
      chats.map((chatEntity) => [chatEntity.id, buildSession({ chatEntity })] as const),
    );
    for (const chatId of sessions.keys()) {
      logs.set(chatId, { lifecycle: 'running' });
    }
    const store = {
      /* Only the route's own working copy answers (project identity W8): a chat id alone names no copy here. */
      get: (chat: string | Readonly<{ routeKey: string; chatId: string }>) =>
        typeof chat === 'string' || chat.routeKey !== project1 ? undefined : sessions.get(chat.chatId),
      getChatPageFacts: (chat: string | Readonly<{ routeKey: string; chatId: string }>) =>
        typeof chat !== 'string' && chat.routeKey === project1 && sessions.has(chat.chatId)
          ? { projection: projectionOf(chat.chatId), stopped: false, queued: false, awaiting: false, error: undefined }
          : undefined,
      subscribeChat: (_chatId: string, listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      subscribeProjection: (_chatId: string, listener: () => void) => {
        const subscription = (): void => {
          listener();
        };
        listeners.add(subscription);
        return () => listeners.delete(subscription);
      },
      subscribeMembership: () => () => undefined,
      isUnread: () => false,
      isReconnecting: () => false,
      subscribeUnread: () => () => undefined,
      acquire: vi.fn(),
    } as unknown as ChatSessionStore;
    vi.mocked(useChatRecords).mockReturnValue({
      chats,
      isLoading: false,
      error: undefined,
      retry: vi.fn(),
    } as unknown as ReturnType<typeof useChatRecords>);
    vi.mocked(useChatSessionStore).mockReturnValue(store);

    const { result } = renderHook(() => useAgentProjections({ workspaceLabel: 'tau' }));
    expect(result.current.agents.map((agent) => [agent.chatId, agent.state])).toEqual([
      ['chat-focused', 'running'],
      ['chat-background', 'running'],
    ]);
    expect(store.acquire).not.toHaveBeenCalled();

    act(() => {
      logs.set('chat-background', { lifecycle: 'cancelled' });
      for (const listener of listeners) {
        listener();
      }
    });

    expect(result.current.agents.find((agent) => agent.chatId === testChatId('chat-background'))?.state).toBe('idle');
    expect(result.current.agents.find((agent) => agent.chatId === testChatId('chat-focused'))?.state).toBe('running');
  });

  /* Branded ids ID2 (OQ-B5): a chat an older build stored under an id the chat id kind refuses stays in the sidebar,
   * but no agent can run it, so the pane leaves it out and asks no store nor usage read about it. */
  it('should leave out a chat stored under a refused id, asking the store and the usage read nothing of it', () => {
    const kept = chat('chat-kept', 100);
    const legacy = chat('chat+legacy', 200);
    const asked: string[] = [];
    const store = {
      get: (key: Readonly<{ chatId: string }>) => {
        asked.push(key.chatId);
        return undefined;
      },
      getChatPageFacts: (key: Readonly<{ chatId: string }>) => {
        asked.push(key.chatId);
        return undefined;
      },
      getProjection: (chatId: string) => {
        asked.push(chatId);
        return undefined;
      },
      subscribeChat: (chatId: string) => {
        asked.push(chatId);
        return () => undefined;
      },
      subscribeProjection: (chatId: string) => {
        asked.push(chatId);
        return () => undefined;
      },
      subscribeMembership: () => () => undefined,
      isUnread: () => false,
      isReconnecting: () => false,
      subscribeUnread: () => () => undefined,
    } as unknown as ChatSessionStore;
    vi.mocked(useChatRecords).mockReturnValue({
      chats: [legacy, kept],
      isLoading: false,
      error: undefined,
      retry: vi.fn(),
    } as unknown as ReturnType<typeof useChatRecords>);
    vi.mocked(useChatSessionStore).mockReturnValue(store);

    const { result } = renderHook(() => useAgentProjections());

    expect(result.current.agents.map((agent) => agent.chatId)).toEqual(['chat-kept']);
    expect(asked).not.toContain('chat+legacy');
    expect(vi.mocked(useProjectChatUsage).mock.lastCall?.[1]).toEqual(['chat-kept']);
  });

  it.each([
    ['the log alone (`subscribeProjection`)', 'projection'],
    ['the page’s facts alone (`subscribeChat`)', 'chat'],
  ] as const)('repaints on %s: its cache key reads the selected status (TD4’s wake table)', (_case, wake) => {
    const source = chat('chat-focused', 100, [message('tail', 120)]);
    const session = buildSession({ chatEntity: source });
    logs.set(source.id, { lifecycle: 'running' });
    let stopped = false;
    const heard = { projection: new Set<() => void>(), chat: new Set<() => void>() };
    const subscribeTo = (topic: keyof typeof heard) => (_chatId: string, listener: () => void) => {
      const subscription = (): void => {
        listener();
      };
      heard[topic].add(subscription);
      return () => heard[topic].delete(subscription);
    };
    const store = {
      get: () => session,
      getChatPageFacts: () => ({
        projection: projectionOf(source.id),
        stopped,
        queued: false,
        awaiting: false,
        error: undefined,
      }),
      subscribeChat: subscribeTo('chat'),
      subscribeProjection: subscribeTo('projection'),
      subscribeMembership: () => () => undefined,
      isUnread: () => false,
      isReconnecting: () => false,
      subscribeUnread: () => () => undefined,
    } as unknown as ChatSessionStore;
    vi.mocked(useChatRecords).mockReturnValue({
      chats: [source],
      isLoading: false,
      error: undefined,
      retry: vi.fn(),
    } as unknown as ReturnType<typeof useChatRecords>);
    vi.mocked(useChatSessionStore).mockReturnValue(store);
    const { result } = renderHook(() => useAgentProjections());
    expect(result.current.agents[0]?.state).toBe('running');

    act(() => {
      if (wake === 'projection') {
        logs.set(source.id, { lifecycle: 'running', approvals: 1 });
      } else {
        stopped = true;
      }
      for (const listener of heard[wake]) {
        listener();
      }
    });
    expect(result.current.agents[0]?.state).toBe(wake === 'projection' ? 'waiting' : 'idle');
  });

  it('should refresh a running agent for new tail usage without rebuilding for text-only updates', () => {
    const source = chat('chat-focused', 100, [message('tail', 120)]);
    const session = buildSession({ chatEntity: source });
    logs.set(source.id, { lifecycle: 'running' });
    const listeners = new Set<() => void>();
    const store = {
      get: () => session,
      getChatPageFacts: () => ({
        projection: projectionOf(source.id),
        stopped: false,
        queued: false,
        awaiting: false,
        error: undefined,
      }),
      subscribeChat: (_chatId: string, listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      subscribeProjection: () => () => undefined,
      subscribeMembership: () => () => undefined,
      isUnread: () => false,
      isReconnecting: () => false,
      subscribeUnread: () => () => undefined,
    } as unknown as ChatSessionStore;
    vi.mocked(useChatRecords).mockReturnValue({
      chats: [source],
      isLoading: false,
      error: undefined,
      retry: vi.fn(),
    } as unknown as ReturnType<typeof useChatRecords>);
    vi.mocked(useChatSessionStore).mockReturnValue(store);
    const { result } = renderHook(() => useAgentProjections());
    const beforeText = result.current.agents;

    act(() => {
      source.messages = [message('tail', 120, [{ type: 'text', text: 'more' }])];
      for (const listener of listeners) {
        listener();
      }
    });
    expect(result.current.agents).toBe(beforeText);

    act(() => {
      source.messages = [usageMessage('tail', 120, 'operation-new')];
      for (const listener of listeners) {
        listener();
      }
    });
    expect(result.current.agents[0]).toMatchObject({ operationIds: ['operation-new'], lastActivityAt: 120 });
  });
});
