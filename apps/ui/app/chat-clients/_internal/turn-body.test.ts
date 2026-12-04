// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CadAgentConfigInput, CadAgentExecution } from '@taucad/chat';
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
import { agentChannelAdmissionConfigSchema } from '@taucad/agent-host/wire';
import { createDaemonAgentHostTransport } from '@taucad/chat-ui/services/daemon-agent-host-client';

const storage = vi.hoisted(() => ({
  getProjectFileSystemConfig: vi.fn(async (): Promise<{ backend: 'memory' }> => ({ backend: 'memory' })),
}));

vi.mock('#flags/feature-flags.js', () => ({ isFeatureEnabled: () => false }));
vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  getProjectFileSystemConfig: storage.getProjectFileSystemConfig,
}));

/** A Tau chat placed on Tau Desktop, exactly as its stored `activeExecution` reads once synced to the web. */
const desktopTauExecution: CadAgentExecution = { kind: 'tau', model: 'openai-gpt-5.5', hostId: 'desktop' };
/** An external agent started in Tau Desktop: its CLI is on that computer, so the pin is real. */
const desktopCodexExecution: CadAgentExecution = { kind: 'acp', hostId: 'desktop', agentId: 'codex' };

describe('placing a chat started in Tau Desktop, on the web', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should place a stored desktop Tau chat on this page’s own worker instead of refusing it', () => {
    // `undefined` is the browser worker: the read connector and admission take that branch, never a dial.
    expect(daemonPlacementOf(desktopTauExecution)).toBeUndefined();
  });

  it('should refuse an external agent pinned to Tau Desktop with a typed reason, without resolving or dialling it', async () => {
    const dial = dialExecutionHost(desktopCodexExecution, 'project-widget');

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
        createDaemonAgentHostTransport(async () => dialExecutionHost(desktopCodexExecution, 'project-widget')),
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
      id: 'openai-gpt-5.5',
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
  const defaults: CadAgentConfigInput = {
    profile: 'cad',
    execution: { kind: 'tau', model: 'openai-gpt-5.5' },
    kernel: 'replicad',
    mode: 'agent',
    toolChoice: 'auto',
    testingEnabled: true,
  };
  const admit = (settings: Partial<CadAgentConfigInput>): ReturnType<typeof agentHostConfig> =>
    agentHostConfig({ agent: { ...defaults, ...settings }, chatId: 'chat-1', runId: 'run-1', resolvedModel });
  const stateNote = (
    settings: Partial<CadAgentConfigInput>,
  ): NonNullable<ReturnType<typeof agentHostConfig>['contextMessages']>[number] | undefined =>
    admit(settings).contextMessages?.find((message) => message.metadata?.tauInternal?.['kind'] === 'chat-state');
  const base = admit({});

  const changes: ReadonlyArray<readonly [string, Partial<CadAgentConfigInput>, string]> = [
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
    const other = agentHostConfig({ agent: defaults, chatId: 'chat-2', runId: 'run-1', resolvedModel });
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

  /* Agent user-facing prose blueprint, C8: the note is rendered for the chat's prose style. */
  it('should ask a human chat for a plan the person can read, in the state note alone', () => {
    const human = stateNote({ mode: 'plan', proseStyle: 'human' });
    const standard = stateNote({ mode: 'plan' });

    expect(human?.content).toContain('Create a `.plan.md` file the person can read and approve:');
    expect(human?.content).toContain(
      '- The parts, their key sizes, and each choice you made with what it means for them',
    );
    expect(human?.content).not.toContain('file paths');
    expect(standard?.content).toContain('Create a `.plan.md` file outlining your approach:');
    expect(standard?.content).toContain('- List of changes with file paths');
    expect(stateNote({ mode: 'plan', proseStyle: 'standard' })).toEqual(standard);
    /* Plan mode never edits the prompt, whatever the style. */
    expect(admit({ mode: 'plan', proseStyle: 'human' }).systemPrompt).toBe(admit({ proseStyle: 'human' }).systemPrompt);
    expect(admit({ proseStyle: 'human' }).systemPrompt).not.toContain('<plan_mode>');
  });

  it('should leave the note of a human chat outside plan mode as it is', () => {
    for (const settings of [{}, { testingEnabled: false }, { toolChoice: 'none' }] as const) {
      expect(stateNote({ ...settings, proseStyle: 'human' })).toEqual(stateNote(settings));
    }
  });
});

describe('the kernel text an admission freezes (automatic kernel selection D2)', () => {
  const profile = { available: ['openscad', 'replicad'] } as const;
  const agent = (kernel: CadAgentConfigInput['kernel'], owner?: { kernel: 'openscad'; entryPath: string }) =>
    ({
      profile: 'cad',
      execution: { kind: 'tau', model: 'anthropic-claude-sonnet-5.5' },
      kernel,
      mode: 'agent',
      toolChoice: 'auto',
      testingEnabled: true,
      snapshot: { kernel: buildSnapshotKernel({ preference: kernel, ...(owner ? { owner } : {}), profile }) },
    }) satisfies CadAgentConfigInput;
  const systemPrompt = (input: CadAgentConfigInput): string =>
    agentHostClientConfig({
      agent: input,
      chatId: 'chat-auto',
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

  /* Agent user-facing prose blueprint, C6: the prompt and the snapshot render the kernel text for one style. */
  it('should render the kernel text for the chat prose style, the same in the prompt and the snapshot', () => {
    const human = {
      ...agent('auto'),
      proseStyle: 'human',
      snapshot: { kernel: buildSnapshotKernel({ preference: 'auto', profile, proseStyle: 'human' }) },
    } satisfies CadAgentConfigInput;

    expect(systemPrompt(human)).toContain(human.snapshot.kernel.guidance);
    expect(systemPrompt(human)).toContain('- Do not announce the kernel or why you chose it.');
    expect(systemPrompt(human)).not.toMatch(/say (?:in one sentence )?which kernel|name the trade-off/u);
    expect(systemPrompt(agent('auto'))).toContain('say in one sentence which kernel you chose and why');
  });

  it("should keep a manual pick's pin sentence", () => {
    expect(systemPrompt(agent('replicad'))).toContain('This project uses Replicad; activate the cad-replicad skill.');
  });
});

describe('the person block in an admission', () => {
  const person = { makes: ['electronics'], reads: ['python'] } satisfies NonNullable<CadAgentConfigInput['person']>;
  const tau: CadAgentConfigInput = {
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
  const tauPrompt = (agent: CadAgentConfigInput): string =>
    agentHostClientConfig({ agent, chatId: 'chat-person', resolvedModel }).systemPrompt;

  it("should carry the block in Tau's own agent's system prompt", () => {
    expect(tauPrompt({ ...tau, person })).toContain(renderPersonBlock(person));
  });

  it('should carry no block when the config has no person', () => {
    expect(tauPrompt(tau)).not.toContain('<person>');
  });

  it("should never put the block in an external agent's context", () => {
    const admit = hostAdmission({
      agent: { ...tau, execution: { kind: 'acp', hostId: 'origin', agentId: 'codex' }, person },
      chatId: 'chat-person',
      resolveModel: () => resolvedModel,
      trigger: { trigger: 'submit' },
    });
    const admission = admit?.('run-1');

    expect(admission !== undefined && 'context' in admission).toBe(true);
    expect(JSON.stringify(admission)).not.toContain('<person>');
    expect(JSON.stringify(admission)).not.toContain('Makes:');
  });
});

describe('the prose style in an admission', () => {
  const tau: CadAgentConfigInput = {
    profile: 'cad',
    execution: { kind: 'tau', model: 'anthropic-claude-sonnet-5.5' },
    kernel: 'replicad',
    mode: 'agent',
    toolChoice: 'auto',
    testingEnabled: true,
  };
  const resolvedModel = { model: undefined } as unknown as ResolvedModel;
  const admit = (agent: CadAgentConfigInput) => agentHostClientConfig({ agent, chatId: 'chat-prose', resolvedModel });

  it("should end Tau's own agent's prompt with the user-facing prose section for the human style", () => {
    const { systemPrompt, systemPromptBlocks } = admit({ ...tau, proseStyle: 'human' });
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

  it('should reword the texts that asked for workshop detail, in both blocks', () => {
    const { systemPrompt } = admit({ ...tau, proseStyle: 'human' });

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

  it('should keep the admission as it was for the standard style and for no style', () => {
    const absent = admit(tau);

    expect(admit({ ...tau, proseStyle: 'standard' })).toEqual(absent);
    expect(absent.systemPrompt).not.toContain('user_facing_prose');
    expect(absent.systemPrompt).toContain('reference specific file paths, line numbers, and values');
    expect(absent.systemPrompt).toContain('Architects, engineers, and product designers');
  });

  /*
   * An external agent (agent user-facing prose blueprint, C9). Its admission is a strict object on the wire and a host
   * built before `proseStyle` refuses a turn that carries it, so the field travels only as `human`, the one value that
   * overrides the host's default.
   */
  describe("on an external agent's turn", () => {
    const external = (proseStyle?: CadAgentConfigInput['proseStyle']) => {
      const admission = hostAdmission({
        agent: {
          ...tau,
          execution: { kind: 'acp', hostId: 'origin', agentId: 'codex' },
          ...(proseStyle === undefined ? {} : { proseStyle }),
        },
        chatId: 'chat-prose',
        resolveModel: () => resolvedModel,
        trigger: { trigger: 'submit' },
      })?.('run-1');
      if (admission === undefined || !('context' in admission)) {
        throw new Error('an external agent is admitted with a context');
      }
      return { context: admission.context, wire: externalAdmissionConfig(admission.agent, admission.context) };
    };
    /* The admission as a host built before the field parses it: the same strict object, without the field. */
    const admissionBeforeTheField = agentChannelAdmissionConfigSchema.omit({ proseStyle: true });

    it('should carry human in the context and on the wire for the human style', () => {
      const { context, wire } = external('human');

      expect(context.proseStyle).toBe('human');
      expect(agentHostExternalContextSchema.safeParse(context).success).toBe(true);
      expect(wire.proseStyle).toBe('human');
      expect(agentChannelAdmissionConfigSchema.safeParse(wire).success).toBe(true);
      /* Which is why it is sent only to a host that has the field: one built before it refuses the turn. */
      expect(admissionBeforeTheField.safeParse(wire).success).toBe(false);
    });

    it.each([
      { name: 'no style', proseStyle: undefined },
      { name: 'the standard style', proseStyle: 'standard' },
    ] as const)(
      'should carry no field for $name, so a host built before the field admits the turn',
      ({ proseStyle }) => {
        const { context, wire } = external(proseStyle);

        expect('proseStyle' in context).toBe(false);
        expect('proseStyle' in wire).toBe(false);
        expect(admissionBeforeTheField.safeParse(wire).success).toBe(true);
        expect(wire).toEqual(external().wire);
      },
    );

    it('should leave the composed system prompt as it was: the host tells an external agent in its own block', () => {
      expect(external('human').context.systemPrompt).toBe(external().context.systemPrompt);
      expect(external('human').context.systemPrompt).not.toContain('user_facing_prose');
    });

    it('should admit only a named style in the context the worker validates', () => {
      const { context } = external();

      expect(agentHostExternalContextSchema.safeParse(context).success).toBe(true);
      expect(agentHostExternalContextSchema.safeParse({ ...context, proseStyle: 'standard' }).success).toBe(true);
      expect(agentHostExternalContextSchema.safeParse({ ...context, proseStyle: 'plain' }).success).toBe(false);
    });
  });
});
