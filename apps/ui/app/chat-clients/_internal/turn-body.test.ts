// @vitest-environment node
import { testChatId } from '#services/agent-ids.fixture.js';
import { desktopAgentHostId, originAgentHostId } from '@taucad/project-core/agent-host-id';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CadAgentConfig, CadAgentExecution } from '@taucad/chat';
import { toolName } from '@taucad/chat/constants';
import {
  agentHostClientConfig,
  agentHostConfig,
  dialExecutionHost,
  hostAdmission,
} from '#chat-clients/_internal/turn-body.js';
import {
  buildSnapshotKernel,
  renderKernelGuidance,
  renderPersonBlock,
  userFacingProseSection,
} from '@taucad/chat/prompts';
import { unknownIconId } from '@taucad/ui-kit/icons/svg-icon';
import type { ResolvedModel } from '#hooks/use-models.js';
import { AgentHostPlacementError, daemonPlacementOf } from '#lib/agent-host-placement.js';
import { createAgentHostClient, externalAdmissionConfig } from '#services/agent-host-client.js';
import { agentHostExternalContextSchema } from '#workers/agent-host.contract.js';
import { agentChannelAdmissionConfigSchema, storedRunIdSchema } from '@taucad/agent-host/wire';
import { createDaemonAgentHostTransport } from '@taucad/chat-ui/services/daemon-agent-host-client';
import { modelRouteIdSchema } from '@taucad/project-core/model-route-id';
import { exampleId } from '@taucad/ids/testing';
import { routeKeyFixture } from '#machines/route-key.fixture.js';

const projectWidget = routeKeyFixture('project-widget');
const run1 = exampleId(storedRunIdSchema, 'run-1');

const storage = vi.hoisted(() => ({
  getProjectFileSystemConfig: vi.fn(async (): Promise<{ backend: 'memory' }> => ({ backend: 'memory' })),
}));

vi.mock('#flags/feature-flags.js', () => ({ isFeatureEnabled: () => false }));
vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  getProjectFileSystemConfig: storage.getProjectFileSystemConfig,
}));

/** A Tau chat placed on Tau Desktop, exactly as its stored `activeExecution` reads once synced to the web. */
const desktopTauExecution: CadAgentExecution = { kind: 'tau', model: 'openai-gpt-5.5', hostId: desktopAgentHostId };
/** An external agent started in Tau Desktop: its CLI is on that computer, so the pin is real. */
const desktopCodexExecution: CadAgentExecution = { kind: 'acp', hostId: desktopAgentHostId, agentId: 'codex' };

describe('placing a chat started in Tau Desktop, on the web', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should place a stored desktop Tau chat on this page’s own worker instead of refusing it', () => {
    // `undefined` is the browser worker: the read connector and admission take that branch, never a dial.
    expect(daemonPlacementOf(desktopTauExecution)).toBeUndefined();
  });

  it('should refuse an external agent pinned to Tau Desktop with a typed reason, without resolving or dialling it', async () => {
    const dial = dialExecutionHost(desktopCodexExecution, projectWidget);

    await expect(dial).rejects.toBeInstanceOf(AgentHostPlacementError);
    await expect(dial).rejects.toHaveProperty('code', 'HOST_NOT_ON_THIS_DEVICE');
    await expect(dial).rejects.toThrow(/runs in Tau Desktop/);
    expect(storage.getProjectFileSystemConfig).not.toHaveBeenCalled();
  });

  it('should leave no unhandled rejection when a desktop external-agent chat is observed on the web (TAU-UI-5)', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      // The project route's read connector, for a chat whose stored execution names the desktop launcher.
      const client = createAgentHostClient(
        createDaemonAgentHostTransport(async () => dialExecutionHost(desktopCodexExecution, projectWidget)),
      );
      // The observer detaches before it ever reads, as a project switch or a republished connector does.
      await client.close();
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });

      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('chat settings in a Tau admission (U10)', () => {
  const resolvedModel = {
    id: 'openai-gpt-5.5',
    name: 'GPT 5.5',
    family: 'gpt',
    provider: { id: 'openai', name: 'OpenAI' },
    isResolved: true,
    isNamePending: false,
    model: {
      id: modelRouteIdSchema.parse('openai-gpt-5.5'),
      providerKind: 'tau-hosted',
      name: 'GPT 5.5',
      slug: 'openai-gpt-5.5',
      model: 'gpt-5.5',
      provider: { id: 'openai', name: 'OpenAI' },
      details: {
        family: 'gpt',
        families: ['gpt'],
        contextWindow: 200_000,
        maxTokens: 32_000,
        cost: { inputTokens: 1, outputTokens: 4, cacheReadTokens: 0.1, cacheWriteTokens: 1.25 },
      },
      configuration: { streaming: true },
      support: { modalities: { input: ['text', 'image'], output: ['text'] }, tools: true },
    },
  } satisfies ResolvedModel;
  const defaults: CadAgentConfig = {
    profile: 'cad',
    execution: { kind: 'tau', model: 'openai-gpt-5.5' },
    kernel: 'replicad',
    mode: 'agent',
    toolChoice: 'auto',
    testingEnabled: true,
  };
  const admit = (settings: Partial<CadAgentConfig>): ReturnType<typeof agentHostConfig> =>
    agentHostConfig({
      agent: { ...defaults, ...settings },
      chatId: testChatId('chat-1'),
      runId: run1,
      resolvedModel,
    });
  const stateNote = (
    settings: Partial<CadAgentConfig>,
  ): NonNullable<ReturnType<typeof agentHostConfig>['contextMessages']>[number] | undefined =>
    admit(settings).contextMessages?.find((message) => message.metadata?.tauInternal?.['kind'] === 'chat-state');
  const base = admit({});

  const changes: ReadonlyArray<readonly [string, Partial<CadAgentConfig>, string]> = [
    ['plan mode', { mode: 'plan' }, '<plan_mode>'],
    ['testing off', { testingEnabled: false }, '<testing_off>'],
    ['tools off', { toolChoice: 'none' }, '<tools_off>'],
    ['a tool selection', { toolChoice: [toolName.readFile, toolName.editFile] }, '<tools_limited>'],
  ];

  it.each(changes)('should send the same system prompt and declare the same tools under %s', (_, settings) => {
    const admission = admit(settings);
    expect(admission.systemPrompt).toBe(base.systemPrompt);
    expect(admission.systemPromptBlocks).toEqual(base.systemPromptBlocks);
    expect(admission.allowedTools).toEqual(base.allowedTools);
  });

  it('should send every chat the same system prompt and name the chat log in the turn context', () => {
    // OpenAI renders the tools after the system text, so a per-chat line there leaves new chats nothing to share (WP-15).
    const other = agentHostConfig({ agent: defaults, chatId: testChatId('chat-2'), runId: run1, resolvedModel });
    expect(other.systemPrompt).toBe(base.systemPrompt);
    expect(other.systemPromptBlocks).toEqual(base.systemPromptBlocks);
    expect(base.systemPrompt).not.toContain('chat-1');
    const context = other.contextMessages?.find(
      (message) => message.metadata?.tauInternal?.['kind'] === 'snapshot-context',
    );
    expect(context?.content).toContain('`.tau/chats/chat-2/events.jsonl`');
  });

  it('should declare every tool the model supports, the test tool among them, and mask nothing by default', () => {
    expect(base.allowedTools).toContain(toolName.testModel);
    expect(base.toolChoice).toBe('auto');
    expect(stateNote({})?.metadata?.tauInternal?.['default']).toBe(true);
  });

  it('should mask the test tool, and only it, while testing is off', () => {
    const { toolChoice, allowedTools } = admit({ testingEnabled: false });
    expect(toolChoice).toEqual(allowedTools.filter((name) => name !== toolName.testModel));
  });

  it('should mask every tool the selection leaves out, and keep tools-off as it is', () => {
    expect(admit({ toolChoice: [toolName.readFile, toolName.testModel], testingEnabled: false }).toolChoice).toEqual([
      toolName.readFile,
    ]);
    expect(admit({ toolChoice: 'none' }).toolChoice).toBe('none');
  });

  it.each(changes)('should say %s in the state note, not in the system prompt', (_, settings, marker) => {
    const note = stateNote(settings);
    expect(note?.content).toContain(marker);
    expect(note?.metadata?.tauInternal?.['default']).toBeUndefined();
    expect(admit(settings).systemPrompt).not.toContain(marker);
  });

  /* Agent user-facing prose blueprint, C8: the plan is written for the person who approves it. */
  it('should ask for a plan the person can read, in the state note alone', () => {
    const note = stateNote({ mode: 'plan' });

    expect(note?.content).toContain('Create a `.plan.md` file the person can read and approve:');
    expect(note?.content).toContain(
      '- The parts, their key sizes, and each choice you made with what it means for them',
    );
    expect(note?.content).not.toContain('file paths');
    /* Plan mode never edits the prompt. */
    expect(admit({ mode: 'plan' }).systemPrompt).toBe(admit({}).systemPrompt);
    expect(admit({}).systemPrompt).not.toContain('<plan_mode>');
  });
});

describe('the kernel text an admission freezes (automatic kernel selection D2)', () => {
  const profile = { available: ['openscad', 'replicad'] } as const;
  const agent = (kernel: CadAgentConfig['kernel'], owner?: { kernel: 'openscad'; entryPath: string }) =>
    ({
      profile: 'cad',
      execution: { kind: 'tau', model: 'anthropic-claude-sonnet-5.5' },
      kernel,
      mode: 'agent',
      toolChoice: 'auto',
      testingEnabled: true,
      snapshot: { kernel: buildSnapshotKernel({ preference: kernel, ...(owner ? { owner } : {}), profile }) },
    }) satisfies CadAgentConfig;
  const systemPrompt = (input: CadAgentConfig): string =>
    agentHostClientConfig({
      agent: input,
      chatId: testChatId('chat-auto'),
      resolvedModel: { model: undefined } as unknown as ResolvedModel,
    }).systemPrompt;

  it('should render the same text the snapshot carries, from its owner and available list', () => {
    const entryless = agent('auto');
    const owned = agent('auto', { kernel: 'openscad', entryPath: 'main.scad' });

    expect(systemPrompt(entryless)).toContain(renderKernelGuidance({ preference: 'auto', profile }));
    expect(systemPrompt(entryless)).toContain(entryless.snapshot.kernel.guidance);
    expect(systemPrompt(owned)).toContain(owned.snapshot.kernel.guidance);
    expect(systemPrompt(owned)).not.toContain('### Kernels available here');
  });

  /* Agent user-facing prose blueprint, C6: the kernel text is written for the person. */
  it('should render the person-facing kernel text, the same in the prompt and the snapshot', () => {
    const auto = agent('auto');

    expect(systemPrompt(auto)).toContain(auto.snapshot.kernel.guidance);
    expect(systemPrompt(auto)).toContain('- Do not announce the kernel or why you chose it.');
    expect(systemPrompt(auto)).not.toMatch(/say (?:in one sentence )?which kernel|name the trade-off/u);
  });

  it("should keep a manual pick's pin sentence", () => {
    expect(systemPrompt(agent('replicad'))).toContain('This project uses Replicad; activate the cad-replicad skill.');
  });
});

describe('the person block in an admission', () => {
  const person = { makes: ['electronics'], reads: ['python'] } satisfies NonNullable<CadAgentConfig['person']>;
  const tau: CadAgentConfig = {
    profile: 'cad',
    execution: { kind: 'tau', model: 'anthropic-claude-sonnet-5.5' },
    kernel: 'replicad',
    mode: 'agent',
    toolChoice: 'auto',
    testingEnabled: true,
  };
  // A model the catalog has no row for, so the prompt is built without one.
  const resolvedModel: ResolvedModel = {
    id: 'anthropic-claude-sonnet-5.5',
    name: 'anthropic-claude-sonnet-5.5',
    family: unknownIconId,
    provider: { id: unknownIconId, name: 'Unknown' },
    isResolved: false,
    isNamePending: false,
  };
  const tauPrompt = (agent: CadAgentConfig): string =>
    agentHostClientConfig({ agent, chatId: testChatId('chat-person'), resolvedModel }).systemPrompt;

  it("should carry the block in Tau's own agent's system prompt", () => {
    expect(tauPrompt({ ...tau, person })).toContain(renderPersonBlock(person));
  });

  it('should carry no block when the config has no person', () => {
    expect(tauPrompt(tau)).not.toContain('<person>');
  });

  it("should never put the block in an external agent's context", () => {
    const admit = hostAdmission({
      agent: { ...tau, execution: { kind: 'acp', hostId: originAgentHostId, agentId: 'codex' }, person },
      chatId: testChatId('chat-person'),
      resolveModel: () => resolvedModel,
      trigger: { trigger: 'submit' },
    });
    const admission = admit?.(run1);

    expect(admission !== undefined && 'context' in admission).toBe(true);
    expect(JSON.stringify(admission)).not.toContain('<person>');
    expect(JSON.stringify(admission)).not.toContain('Makes:');
  });
});

describe('the user-facing prose in an admission', () => {
  const tau: CadAgentConfig = {
    profile: 'cad',
    execution: { kind: 'tau', model: 'anthropic-claude-sonnet-5.5' },
    kernel: 'replicad',
    mode: 'agent',
    toolChoice: 'auto',
    testingEnabled: true,
  };
  const resolvedModel = { model: undefined } as unknown as ResolvedModel;
  const admit = (agent: CadAgentConfig) =>
    agentHostClientConfig({ agent, chatId: testChatId('chat-prose'), resolvedModel });

  it("should end Tau's own agent's prompt with the user-facing prose section", () => {
    const { systemPrompt, systemPromptBlocks } = admit(tau);
    const cached = systemPromptBlocks.at(0);
    const perChat = systemPromptBlocks.at(-1);

    expect(systemPrompt.endsWith(`\n\n${userFacingProseSection}`)).toBe(true);
    /* The section rides the per-chat block, last; the cached block only names it. */
    expect(perChat?.text.endsWith(userFacingProseSection)).toBe(true);
    expect(perChat?.cacheControl).toBeUndefined();
    expect(cached?.cacheControl).toEqual({ type: 'ephemeral' });
    expect(cached?.text).not.toContain('</user_facing_prose>');
    expect(cached?.text).toContain('The final reply follows `<user_facing_prose>`.');
  });

  it('should carry none of the texts that asked for workshop detail, in either block', () => {
    const { systemPrompt } = admit(tau);

    expect(systemPrompt).toContain('before your first tool call');
    expect(systemPrompt).toContain('In your reasoning and tool calls, use the exact file paths');
    for (const absent of [
      'reference specific file paths',
      'Architects, engineers',
      'Format math with LaTeX',
      'acknowledge the task in your first response',
    ]) {
      expect(systemPrompt).not.toContain(absent);
    }
  });

  /* An external agent (agent user-facing prose blueprint, C9) is told by the host in its own block, so its admission
   * carries no style field: the strict admission refuses one. */
  it("should carry no prose style on an external agent's admission", () => {
    const admission = hostAdmission({
      agent: { ...tau, execution: { kind: 'acp', hostId: originAgentHostId, agentId: 'codex' } },
      chatId: testChatId('chat-prose'),
      resolveModel: () => resolvedModel,
      trigger: { trigger: 'submit' },
    })?.(run1);
    if (admission === undefined || !('context' in admission)) {
      throw new Error('an external agent is admitted with a context');
    }
    const wire = externalAdmissionConfig(admission.agent, admission.context);

    expect('proseStyle' in admission.context).toBe(false);
    expect('proseStyle' in wire).toBe(false);
    expect(agentChannelAdmissionConfigSchema.safeParse(wire).success).toBe(true);
    expect(agentHostExternalContextSchema.safeParse(admission.context).success).toBe(true);
  });
});
