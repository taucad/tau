/**
 * Admission over the **real** placement book (3-review S6).
 *
 * The sibling suite mocks `#lib/agent-host-placement.js` wholesale, so its
 * revision assertions prove only that the gate reads a map a test wrote. This
 * file mocks everything that suite mocks *except* that module, seeds a real
 * descriptor through `listAgentHostPlacements`, and joins the two halves that
 * were previously green and untested together (2-review B1). `vi.mock` is
 * per-file, which is why this cannot be a case inside the existing suite.
 */
import type { ChatId } from '@taucad/project-core/chat-id';
import { originAgentHostId } from '@taucad/project-core/agent-host-id';
import { testChatId } from '#services/agent-ids.fixture.js';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';
import type { Chat } from '@ai-sdk/react';
import type { CadAgentConfig, MyUIMessage } from '@taucad/chat';
import { useCadAgentConfig } from '#hooks/use-cad-agent-config.js';
import { useChatActions, useChatSelector } from '#hooks/use-chat.js';
import type { ChatActions } from '#hooks/use-chat.js';
import { useActiveChatSession } from '#hooks/active-chat-provider.js';
import type { ActiveChatSessionContextValue } from '#hooks/active-chat-provider.js';
import { useChatSessionStore } from '#hooks/chat-session-store-provider.js';
import type { ChatSessionStore } from '#services/chat-session-store.js';
import type { AgentHostClientOptions, AgentHostClient } from '#services/agent-host-client.js';
import type * as AgentHostClientModule from '#services/agent-host-client.js';
import { useCadChatClient } from '#chat-clients/use-cad-chat-client.js';
import { ChatTurnHost } from '#chat-clients/chat-turn-host.js';
import { chatTurnAdmit, resetChatTurnServices } from '#chat-clients/_internal/chat-host-binding.js';
import { listAgentHostPlacements } from '#lib/agent-host-placement.js';
import type { TauHostDescriptor } from '#lib/agent-host-placement.js';
import { exampleId } from '@taucad/ids/testing';
import { interruptIdSchema } from '@taucad/agent-host/wire';

const workspaceHarness = vi.hoisted(() => ({
  current: undefined as
    | {
        execution: { hostId: string; workspaceId: string; baseRevisionId: string };
        admitted: boolean;
      }
    | undefined,
  listeners: new Set<() => void>(),
  admissionGate: undefined as Promise<void> | undefined,
  prepare: vi.fn(),
}));
const browserHostHarness = vi.hoisted(() => ({
  registration: undefined as { createClient: () => Promise<unknown> } | undefined,
  run: undefined as { runId: string; state: 'paused'; eventCount: number } | undefined,
  createClient: vi.fn((_options: AgentHostClientOptions): AgentHostClient => {
    const client = Object.create(null) as AgentHostClient;
    client.close = vi.fn(async () => undefined);
    return client;
  }),
  resolveInterrupt: vi.fn().mockResolvedValue(undefined),
  syncProjectRoots: vi.fn().mockResolvedValue(undefined),
  openProjectRootBridge: vi.fn(() => ({ port: new MessageChannel().port1, dispose: vi.fn() })),
  // The daemon leg: `openAgentHostChannel` → `createDaemonAgentHostTransport`
  // → `createAgentHostClient`, with no worker, bridge or workspace claim.
  openAgentHostChannel: vi.fn(async (hostId: string) => ({ hostId })),
  createDaemonClient: vi.fn((transport: unknown): AgentHostClient => {
    const client = Object.create(null) as AgentHostClient & { transport?: unknown };
    client.transport = transport;
    client.close = vi.fn(async () => undefined);
    return client;
  }),
}));

type HostAvailability =
  | { readonly status: 'pending' }
  | { readonly status: 'available'; readonly durability: string }
  | { readonly status: 'unavailable'; readonly reason: string };

const availabilityHarness = vi.hoisted(() => {
  const availability: HostAvailability = { status: 'available', durability: 'exclusive-append' };
  return { availability };
});

/* The routing plan the turn reads at admission (adaptive app deployment mode C6): every kernel allowed here. */
vi.mock('#cloud/kernel-commerce.js', () => ({ useKernelRoutingPlan: () => () => true }));

vi.mock('#hooks/use-cad-agent-config.js', () => ({
  useAgentHostPlacements: () => ({ targets: [], loading: false }),
  useCadAgentConfig: vi.fn(),
  awaitAgentHostAvailability: vi.fn(async () => availabilityHarness.availability),
}));
vi.mock('#hooks/use-chat.js', () => ({
  useChatActions: vi.fn(),
  useChatSelector: vi.fn(),
}));
vi.mock('#hooks/active-chat-provider.js', () => ({
  useActiveChatSession: vi.fn(),
  useChatComposer: () => ({
    execution: { setActiveExecution: () => undefined },
    kernel: { preference: 'replicad' },
    model: {
      model: {
        id: 'openai-gpt-5.5',
        provider: { id: 'openai', name: 'OpenAI' },
        model: {
          id: 'openai-gpt-5.5',
          provider: { id: 'openai', name: 'OpenAI' },
          details: { family: 'gpt', contextWindow: 200_000, maxTokens: 32_000 },
          support: { modalities: { input: ['text', 'image'], output: ['text'] } },
        },
      },
    },
  }),
}));
vi.mock('#hooks/chat-session-store-provider.js', () => ({
  useChatSessionStore: vi.fn(),
}));
vi.mock('#hooks/use-models.js', () => ({
  useModels: () => ({
    ensureModelCatalog: async () => ({ status: 'loaded', models: [] }),
    resolveModel: (id: string) => {
      const retry = id === 'openai-gpt-retry';
      const model = {
        id,
        name: retry ? 'GPT Retry' : 'GPT 5.5',
        provider: { id: 'openai', name: 'OpenAI' },
        details: {
          family: 'gpt',
          contextWindow: retry ? 64_000 : 200_000,
          maxTokens: retry ? 8000 : 32_000,
          knowledgeCutoff: '2025-06',
          cost: { inputTokens: 1, outputTokens: 4, cacheReadTokens: 0.1, cacheWriteTokens: 1.25 },
        },
        support: { modalities: { input: ['text', ...(retry ? [] : ['image'])], output: ['text'] }, tools: true },
      };
      return {
        id,
        name: model.name,
        family: 'gpt',
        provider: model.provider,
        isResolved: true,
        model,
      };
    },
  }),
}));
vi.mock('#hooks/use-project.js', () => ({
  useProject: () => ({ routeKey: 'proj_test', mainEntryPath: 'main.ts', geometryUnits: new Map() }),
}));
/* The turn-start pre-flight (R9) is proved in `use-credit-preflight.test.tsx` and
 * `use-cad-chat-client.test.tsx`; this scope funds every turn. */
vi.mock('#hooks/use-credit-preflight.js', () => ({ useCreditPreflight: () => () => undefined }));
vi.mock('#hooks/use-file-manager.js', () => {
  const fileManager = () => ({
    workspace: { syncProjectRoots: browserHostHarness.syncProjectRoots },
    fileManagerRef: {
      getSnapshot: () => ({
        context: {
          rootDirectory: '/projects/proj_test',
          openFileSystemBridge: browserHostHarness.openProjectRootBridge,
        },
      }),
    },
  });
  return { useFileManager: fileManager, useOptionalFileManager: fileManager };
});
vi.mock('#services/agent-host-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof AgentHostClientModule>()),
  createAgentHostClient: browserHostHarness.createDaemonClient,
  createBrowserAgentHostClient: browserHostHarness.createClient,
  isBrowserAgentHostProviderKind: (providerKind: string) => providerKind !== 'tau' && providerKind !== 'ollama',
}));
vi.mock('@taucad/chat-ui/services/daemon-agent-host-client', () => ({
  // The real transport takes a dial function so it can re-dial a dead channel;
  // the mock keeps it so a test can prove the dial reaches the ladder.
  createDaemonAgentHostTransport: (dial: () => Promise<unknown>) => ({ dial }),
}));
/* Where the project is stored: this browser, unless a test puts it in the folder a daemon serves. */
const browserStorage = { projectId: 'proj_test', backend: 'indexeddb', providerBasePath: 'project-test' };
const storageHarness = vi.hoisted(() => ({ config: undefined as Record<string, string> | undefined }));
vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  getProjectFileSystemConfig: async () => storageHarness.config ?? browserStorage,
}));
vi.mock('#providers/chat-workspace-authority-provider.js', () => ({
  readRootedBridgeCapabilities: async (openFileSystemBridge: () => { dispose: () => void }) => {
    openFileSystemBridge().dispose();
    return {
      persistent: true,
      writable: true,
      quotaBased: true,
      durability: 'transactional-rewrite',
    };
  },
}));
/* ChatTurnHost composes a registration only once the project's revision root is connected (W8 TS-S5). */
vi.mock('#hooks/use-revision-status.js', () => ({ useRevisionClient: () => ({}) }));
/* ChatTurnHost reads the telemetry consent through the session and react-query; this scope has neither. */
vi.mock('#hooks/use-telemetry-consent.js', () => ({ useTelemetryConsent: () => ({ consent: 'unknown' }) }));

const useCadAgentConfigMock = vi.mocked(useCadAgentConfig);
const useChatActionsMock = vi.mocked(useChatActions);
const useChatSelectorMock = vi.mocked(useChatSelector);

const buildAgent = (overrides: Partial<CadAgentConfig> = {}): CadAgentConfig => ({
  profile: 'cad',
  execution: { kind: 'tau', model: 'openai-gpt-5.5' },
  kernel: 'replicad',
  mode: 'agent',
  toolChoice: 'auto',
  testingEnabled: true,
  ...overrides,
});

type ActionsMock = {
  sendMessage: ReturnType<typeof vi.fn>;
  regenerate: ReturnType<typeof vi.fn>;
  editMessage: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
};

const buildActions = (): ActionsMock => ({
  sendMessage: vi.fn(),
  regenerate: vi.fn(),
  editMessage: vi.fn(),
  stop: vi.fn(),
});

const mountAgentMock = (agent: CadAgentConfig): void => {
  useCadAgentConfigMock.mockReturnValue(agent);
};

const installActions = (actions: ActionsMock): void => {
  useChatActionsMock.mockReturnValue(actions as unknown as ChatActions);
};

/** Records every `setPersistedError` the client raises on the chat banner. */
const persistedErrors: unknown[] = [];
const sessionWithPersistedErrors = ((): ChatSessionStore['get'] =>
  ((_chatId: string) => ({
    persistenceActorRef: {
      send: (event: { readonly type: string; readonly error?: unknown }) => {
        if (event.type === 'setPersistedError') {
          persistedErrors.push(event.error);
        }
      },
    },
  })) as unknown as ChatSessionStore['get'])();

const installSessionStore = (partial: Partial<ChatSessionStore>): void => {
  /* The turn host reads the current projection before composing a command. */
  vi.mocked(useChatSessionStore).mockReturnValue({
    requestTurn: vi.fn(),
    startPendingSeed: vi.fn(),
    refreshMessageQueue: vi.fn(),
    captureMessageQueueIntent: vi.fn(() => ({})),
    subscribeProjection: vi.fn(() => vi.fn()),
    /* The turn host reads the fold as it is now; here that is the session's shown messages. */
    getCurrentTranscript(this: ChatSessionStore, chatId: ChatId) {
      return this.get(chatId)?.messages ?? [];
    },
    getProjection: () => undefined,
    getAttachmentStatus: () => 'unknown',
    respondToProjectedApproval,
    ...partial,
  } as unknown as ChatSessionStore);
};

const respondToProjectedApproval = vi.fn(async () => undefined);

const installActiveSession = (activeChatId: string): void => {
  vi.mocked(useActiveChatSession).mockReturnValue({
    activeChatId,
    /* The project route's working copy, as `useProject` names it (project identity W8). */
    activeChatKey: { routeKey: 'proj_test', chatId: activeChatId },
  } as unknown as ActiveChatSessionContextValue);
};

beforeEach(() => {
  vi.clearAllMocks();
  browserHostHarness.registration = undefined;
  browserHostHarness.run = undefined;
  workspaceHarness.listeners.clear();
  workspaceHarness.admissionGate = undefined;
  workspaceHarness.current = {
    execution: { hostId: 'host_test', workspaceId: 'workspace_test', baseRevisionId: 'rev_test' },
    admitted: false,
  };
  // The placement the real authority answers with: the checkout the turn landed
  // on and what it descends from — no revision mode, since there is none (W3d).
  const mintedClaim: NonNullable<typeof workspaceHarness.current> = {
    execution: { hostId: 'host_test', workspaceId: 'workspace_test', baseRevisionId: 'rev_test' },
    admitted: false,
  };
  workspaceHarness.prepare.mockImplementation(async () => {
    workspaceHarness.current = workspaceHarness.current ?? mintedClaim;
    return workspaceHarness.current;
  });
  resetChatTurnServices();
  mountAgentMock(buildAgent());
  useChatSelectorMock.mockReturnValue('ready');
  installActiveSession('chat_test');
  storageHarness.config = undefined;
  persistedErrors.length = 0;
  respondToProjectedApproval.mockClear();
  installSessionStore({
    get: sessionWithPersistedErrors,
  });
});

const discoverHost = async (revisions: Array<'direct' | 'candidate'> | undefined): Promise<void> => {
  const descriptor: TauHostDescriptor = {
    v: 1,
    agent: true,
    label: 'Studio',
    workspaceRoot: '/srv/tau',
    externalAgents: [{ id: 'codex', displayName: 'Codex', models: [] }],
    ...(revisions === undefined ? {} : { revisions }),
  };
  await listAgentHostPlacements({ discoverOrigin: async () => descriptor, listHosts: async () => [], desktop: false });
};

describe('admission against the placement book a real discovery pass filled', () => {
  it('admits a direct turn on a daemon that advertised only direct', async () => {
    await discoverHost(['direct']);
    /* The project is the folder that daemon serves; any other project is refused before admission (TS-0). */
    storageHarness.config = { projectId: 'proj_test', backend: 'node', path: '/srv', providerBasePath: 'tau' };
    mountAgentMock(buildAgent({ execution: { kind: 'tau', model: 'openai-gpt-5.5', hostId: originAgentHostId } }));
    const chat = mock<Chat<MyUIMessage>>();
    Object.defineProperty(chat, 'messages', { get: () => [] });
    const actions = buildActions();
    installActions(actions);

    const { result } = renderHook(() => useCadChatClient(), {
      wrapper: ({ children }) => (
        <>
          <ChatTurnHost />
          {children}
        </>
      ),
    });
    act(() => {
      void result.current.submit({ text: 'Build it.' });
    });

    await waitFor(() => {
      expect(actions.sendMessage).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(chatTurnAdmit({ routeKey: 'proj_test', chatId: testChatId('chat_test') })).toBeDefined();
    });
    const turn = await chatTurnAdmit({ routeKey: 'proj_test', chatId: testChatId('chat_test') })!({
      kind: 'send',
      message: { id: 'm', role: 'user', parts: [] },
    });
    expect(turn.request.command).toMatchObject({
      type: 'start',
      payload: { chatId: 'chat_test', runId: turn.runId, trigger: 'submit' },
    });
    expect(workspaceHarness.prepare).not.toHaveBeenCalled();
    expect(persistedErrors).toEqual([]);
  });

  /* A daemon-placed chat is placed and settled by the daemon, so the host's
     own `revision.finalized` record is the turn's only graph node. Answering
     an approval must not be the one path that mints one: with no live host
     run to answer (a reload before the reattach), the stale affordance is
     dropped (5-review N5). */
  it('claims no browser workspace when an approval is answered on a daemon-placed chat', async () => {
    await discoverHost(['direct']);
    mountAgentMock(buildAgent({ execution: { kind: 'tau', model: 'openai-gpt-5.5', hostId: originAgentHostId } }));
    const chat = mock<Chat<MyUIMessage>>();
    Object.defineProperty(chat, 'messages', { get: () => [] });
    installActions(buildActions());
    // No run this transport is driving: `getBrowserAgentHostRun` answers nothing.
    browserHostHarness.run = undefined;

    const { result } = renderHook(() => useCadChatClient());
    await act(async () => {
      await result.current.respondToToolApproval(exampleId(interruptIdSchema, 'approval-1'), true);
    });

    expect(workspaceHarness.prepare).not.toHaveBeenCalled();
    expect(respondToProjectedApproval).toHaveBeenCalledWith('chat_test', 'approval-1', {
      approved: true,
      reason: undefined,
      optionId: undefined,
    });
  });
});
