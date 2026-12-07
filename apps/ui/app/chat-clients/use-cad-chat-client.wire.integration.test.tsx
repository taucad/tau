import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { commandPayloads } from '@taucad/agent-host/wire';
import type { ChatSnapshot, ContextPayload, MyUIMessage } from '@taucad/chat';
import { resolveKernel } from '@taucad/types/constants';
import { useChatComposer } from '#hooks/active-chat-provider.js';
import type { ChatComposerContextValue } from '#hooks/active-chat-provider.js';
import { useChatSelector, useChatActions } from '#hooks/use-chat.js';
import type { ChatActions } from '#hooks/use-chat.js';
import { useCookie } from '#hooks/use-cookie.js';
import { projectSnapshotKernel, useChatSnapshot } from '#hooks/use-chat-snapshot.js';
import { useContextPayload } from '#hooks/use-context-payload.js';
import { useCadChatClient } from '#chat-clients/use-cad-chat-client.js';
import { ChatTurnHost } from '#chat-clients/chat-turn-host.js';
import { chatTurnAdmit, resetChatTurnServices } from '#chat-clients/_internal/chat-host-binding.js';
import type * as CadAgentConfigModuleShape from '#hooks/use-cad-agent-config.js';

import type * as ChatSnapshotModuleShape from '#hooks/use-chat-snapshot.js';
import type * as FeatureModuleShape from '#flags/use-feature.js';

type CadAgentConfigModule = typeof CadAgentConfigModuleShape;
type ChatSnapshotModule = typeof ChatSnapshotModuleShape;
type FeatureModule = typeof FeatureModuleShape;

/* The routing plan the turn reads at admission (adaptive app deployment mode C6): every kernel allowed here. */
vi.mock('#cloud/kernel-commerce.js', () => ({ useKernelRoutingPlan: () => () => true }));
vi.mock('#hooks/use-chat.js', () => ({
  useChatSelector: vi.fn(),
  useChatActions: vi.fn(),
}));
vi.mock('#hooks/use-cookie.js', () => ({ useCookie: vi.fn() }));
/* The hook is stubbed; the projection the turn host rebuilds the kernel object with at admission stays real. */
vi.mock('#hooks/use-chat-snapshot.js', async (importOriginal) => ({
  ...(await importOriginal<ChatSnapshotModule>()),
  useChatSnapshot: vi.fn(),
}));
/** What PostHog has said about the `human-prose` flag; every other flag keeps its real reader. */
const prose = vi.hoisted((): { humanProse: 'on' | 'off' } => ({ humanProse: 'off' }));
vi.mock('#flags/use-feature.js', async (importOriginal) => {
  const original = await importOriginal<FeatureModule>();
  return {
    ...original,
    useFeatureState: (flag: Parameters<FeatureModule['useFeatureState']>[0]) =>
      flag === 'humanProse' ? prose.humanProse : original.useFeatureState(flag),
  };
});
vi.mock('#hooks/use-context-payload.js', () => ({
  useContextPayload: vi.fn(),
  awaitContextPayload: vi.fn(async () => undefined),
}));
vi.mock('#hooks/use-models.js', () => ({
  useModels: () => ({
    ensureModelCatalog: async () => ({ status: 'loaded', models: [] }),
    resolveModel: () => ({
      id: 'openai-gpt-5.5',
      isResolved: true,
      provider: { id: 'openai', name: 'OpenAI' },
      model: { id: 'openai-gpt-5.5', provider: { id: 'openai' }, details: { contextWindow: 128_000 } },
    }),
  }),
}));
// The assembler itself stays real — only the asynchronous capability probe,
// which needs a mounted project filesystem this scope does not have, is stubbed.
vi.mock('#hooks/use-cad-agent-config.js', async (importOriginal) => ({
  ...(await importOriginal<CadAgentConfigModule>()),
  awaitAgentHostAvailability: async () => ({ status: 'available', durability: 'exclusive-append' }),
}));
// Unified provider: `useCadAgentConfig` reads model + kernel via
// `useChatComposer()`; `useCadChatClient` reads `activeChatId` via
// `useActiveChatSession()`. Both stub-return the same active id so this
// integration test exercises the real assembler + client wiring.
vi.mock('#hooks/active-chat-provider.js', () => ({
  useChatComposer: vi.fn(),
  useActiveChatSession: () => ({
    activeChatId: 'chat_integration',
    activeChatKey: { routeKey: 'proj_integration', chatId: 'chat_integration' },
  }),
}));
/** The store's displayed transcript, which the turn host and `useChatSelector` read (T2). */
const displayed = vi.hoisted(() => ({ messages: [] as readonly MyUIMessage[] }));
vi.mock('#hooks/chat-session-store-provider.js', () => ({
  useChatSessionStore: () => ({
    get: () => ({ messages: displayed.messages }),
    getCurrentTranscript: () => displayed.messages,
    getProjection: () => undefined,
    getAttachmentStatus: () => 'unknown',
    requestTurn: vi.fn(),
    startPendingSeed: vi.fn(),
    refreshMessageQueue: vi.fn(),
    captureMessageQueueIntent: vi.fn(() => ({})),
    subscribeProjection: vi.fn(() => vi.fn()),
    setTurnPlacement: vi.fn(),
  }),
}));
vi.mock('#hooks/use-project.js', () => ({ useProject: () => ({ projectId: 'proj_integration' }) }));
/* The turn-start pre-flight (R9) is proved in `use-credit-preflight.test.tsx` and
 * `use-cad-chat-client.test.tsx`; this scope funds every turn. */
vi.mock('#hooks/use-credit-preflight.js', () => ({ useCreditPreflight: () => () => undefined }));
/* ChatTurnHost composes a registration only once the project's revision root is connected (W8 TS-S5). */
vi.mock('#hooks/use-revision-status.js', () => ({ useRevisionClient: () => ({}) }));
/* ChatTurnHost reads the telemetry consent through the session and react-query; this scope has neither. */
vi.mock('#hooks/use-telemetry-consent.js', () => ({ useTelemetryConsent: () => ({ consent: 'unknown' }) }));

const noop = (): void => undefined;
const contextPayloadMock = useContextPayload as unknown as ReturnType<typeof vi.fn>;

/** Mount the client beside the chat's one turn host, which owns the admission. */
const renderClient = (): ReturnType<typeof renderHook<ReturnType<typeof useCadChatClient>, unknown>> =>
  renderHook(() => useCadChatClient(), {
    wrapper: ({ children }) => (
      <>
        <ChatTurnHost />
        {children}
      </>
    ),
  });

/** The host command this chat's admission composes for a fresh turn. */
const admittedCommand = async () => {
  const admit = chatTurnAdmit({ routeKey: 'proj_integration', chatId: 'chat_integration' });
  expect(admit).toBeDefined();
  const turn = await admit!({ kind: 'regenerate' });
  const { command } = turn.request;
  if (command?.type !== 'start') {
    throw new Error('Expected a host Start command.');
  }
  return command;
};

/**
 * Integration scope for the CAD host admission command.
 *
 * Wires the **real** `useCadAgentConfig` assembler hook (with the producer
 * hooks at realistic mocked values) into the **real** `useCadChatClient`,
 * Asserts the focused turn owner composes one Start command accepted by the
 * portable host wire schema, including optional CAD context.
 *
 * @public
 */
const defaultMessages: readonly MyUIMessage[] = [
  {
    id: 'msg_integration',
    role: 'user',
    parts: [{ type: 'text', text: 'integration scope' }],
  },
];

type ActionsMock = {
  sendMessage: ReturnType<typeof vi.fn>;
  regenerate: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
};

const buildActions = (): ActionsMock => ({
  sendMessage: vi.fn(),
  regenerate: vi.fn(),
  stop: vi.fn(),
});

const installActions = (actions: ActionsMock): void => {
  vi.mocked(useChatActions).mockReturnValue(actions as unknown as ChatActions);
};

beforeEach(() => {
  prose.humanProse = 'off';
  displayed.messages = [];
  resetChatTurnServices();
  vi.clearAllMocks();
  vi.mocked(useChatComposer).mockReturnValue({
    draftActorRef: { send: vi.fn() },
    model: {
      modelId: 'openai-gpt-5.5',
      model: { id: 'openai-gpt-5.5', provider: { id: 'openai', name: 'OpenAI' } },
      setActiveModel: noop,
    },
    execution: {
      execution: { kind: 'tau', model: 'openai-gpt-5.5' },
      setActiveExecution: noop,
    },
    kernel: {
      kernelId: 'replicad',
      kernel: resolveKernel('replicad'),
      setActiveKernel: noop,
      preference: 'replicad',
      setActivePreference: noop,
    },
    status: 'ready',
    agentActivity: 'ready',
    stop: noop,
    contextUsage: undefined,
    session: undefined,
  } as unknown as ChatComposerContextValue);
  vi.mocked(useChatSelector).mockImplementation((selector) =>
    selector({
      draftMode: 'agent',
      draftToolChoice: 'auto',
      status: 'ready',
      messages: displayed.messages,
    } as unknown as Parameters<typeof selector>[0]),
  );
  vi.mocked(useCookie).mockReturnValue([true, noop, noop] as unknown as ReturnType<typeof useCookie>);
  vi.mocked(useChatSnapshot).mockReturnValue(undefined);
  contextPayloadMock.mockReturnValue(undefined);
});

describe('useCadChatClient host admission integration', () => {
  it('should produce a host Start payload accepted by the wire schema', async () => {
    displayed.messages = [...defaultMessages];
    const actions = buildActions();
    installActions(actions);

    const { result } = renderClient();

    await act(async () => {
      void result.current.submit({ text: 'design a vase' });
    });

    const command = await admittedCommand();
    expect(commandPayloads.start.safeParse(command.payload).success).toBe(true);
    expect(command.payload.config).toMatchObject({
      model: { id: 'openai-gpt-5.5', providerKind: 'openai' },
    });
    expect(command.commandId).toBe(command.payload.runId);
  });

  it('should include snapshot and contextPayload in the host Start config', async () => {
    const snapshot: ChatSnapshot = { activeFile: { path: 'src/main.ts', name: 'main.ts' } };
    const contextPayload: ContextPayload = { memory: { 'AGENTS.md': 'shared rules' } };
    vi.mocked(useChatSnapshot).mockReturnValue(snapshot);
    contextPayloadMock.mockReturnValue(contextPayload);

    displayed.messages = [...defaultMessages];
    const actions = buildActions();
    installActions(actions);

    const { result } = renderClient();

    await act(async () => {
      void result.current.submit({ text: 'iterate' });
    });

    const command = await admittedCommand();
    expect(commandPayloads.start.safeParse(command.payload).success).toBe(true);
    expect(command.payload.config).toMatchObject({ snapshot, contextPayload });
  });

  /* Agent user-facing prose blueprint, C6: the kernel object is rebuilt at admission from the routing set as it is
   * then, and its text is rendered again for the chat's prose style. */
  it.each([
    { humanProse: 'on', proseStyle: 'human' },
    { humanProse: 'off', proseStyle: undefined },
  ] as const)(
    'should rebuild the snapshot kernel text at admission for the $proseStyle prose style',
    async ({ humanProse, proseStyle }) => {
      prose.humanProse = humanProse;
      const kernel = projectSnapshotKernel({
        preference: 'auto',
        owner: undefined,
        profile: { available: ['replicad'] },
      });
      vi.mocked(useChatSnapshot).mockReturnValue({ kernel });

      displayed.messages = [...defaultMessages];
      installActions(buildActions());
      const { result } = renderClient();
      await act(async () => {
        void result.current.submit({ text: 'a bracket' });
      });

      const command = await admittedCommand();
      const config = command.payload.config as { systemPrompt: string; snapshot?: ChatSnapshot };
      const guidance = config.snapshot?.kernel?.guidance ?? '';

      expect(commandPayloads.start.safeParse(command.payload).success).toBe(true);
      /* Tau's own agent has the style in its prompt, never as a field of the admission. */
      expect('proseStyle' in config).toBe(false);
      expect(config.systemPrompt.includes('<user_facing_prose>\n')).toBe(proseStyle === 'human');
      expect(config.snapshot?.kernel?.preference).toBe('auto');
      if (proseStyle === 'human') {
        expect(guidance).toContain('Do not announce the kernel or why you chose it.');
        expect(guidance).not.toMatch(/say (?:in one sentence )?which kernel|name the trade-off/u);
      } else {
        expect(guidance).toContain('say in one sentence which kernel you chose and why');
        expect(guidance).not.toContain('Do not announce the kernel');
      }
    },
  );

  it('should reject a Start payload without its user message', async () => {
    displayed.messages = [...defaultMessages];
    const actions = buildActions();
    installActions(actions);

    const { result } = renderClient();

    await act(async () => {
      void result.current.submit({ text: 'guard rail' });
    });

    const command = await admittedCommand();
    const badPayload: Record<string, unknown> = { ...command.payload };
    delete badPayload['message'];
    const verdict = commandPayloads.start.safeParse(badPayload);
    expect(verdict.success).toBe(false);
    if (!verdict.success) {
      expect(verdict.error.issues.some((issue) => issue.path.join('.') === 'message')).toBe(true);
    }
  });
});
