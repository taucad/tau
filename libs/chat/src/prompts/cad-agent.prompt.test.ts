import type { KernelProvider } from '@taucad/runtime';
import { kernelProviders } from '@taucad/types/constants';
import { describe, expect, it } from 'vitest';
import { getCadSystemPrompt, getChatStateNote, getConversationLogNote } from '#prompts/cad-agent.prompt.js';
import { kernelChoiceCondition, renderKernelGuidance } from '#prompts/kernel-routing.js';
import type { KernelGuidanceInput } from '#prompts/kernel-routing.js';
import { renderPersonBlock } from '#prompts/person-block.js';
import type { AgentPerson } from '#schemas/agent-config.schema.js';
import type { ResolvedSection } from '#prompts/prompt-section-registry.js';
import { toolDescriptions } from '#constants/tool-description.constants.js';
import { toolName } from '#constants/tool.constants.js';

const allKernelProviders: readonly KernelProvider[] = kernelProviders;
const maxCoreTokens = 3000;
const maxStaticTokens = 4500;
const maxRenderedTokens = 4500;
const sectionMaxBytes = new Map([
  ['role', 1500],
  ['workflow', 3000],
  ['tool_usage_policy', 2000],
  ['constraints', 2000],
  ['output_efficiency', 800],
  ['tone', 800],
  ['user_facing_prose', 1400],
  ['visual_inspection', 3500],
  ['text_only_spatial_awareness', 1800],
  ['display_names', 1500],
  ['error_handling', 5000],
  ['system_rules', 1200],
  ['safety', 1800],
  ['geometry_fidelity', 3000],
  ['research_capabilities', 800],
  ['transcript_search', 1600],
  ['project_instructions', 600],
  ['task_tracking', 800],
  ['workbench', 800],
  ['plan_mode', 1800],
  ['kernel_skill', 500],
  ['person', 400],
  ['transcript_path', 500],
  ['environment', 600],
  ['dynamic_behavior', 1400],
]);
const migratedStaticSections = [
  'test_requirements',
  'code_standards',
  'topology_hints',
  'canonical_example',
  'multi_shape_pattern',
  'multi_file_pattern',
] as const;

const estimatedTokens = (value: string): number => value.length / 4;

const renderDefaultPrompt = (kernel: KernelProvider) =>
  getCadSystemPrompt(kernel, 'agent', true, {
    chatId: 'prompt-budget-test',
    modelId: 'prompt-budget-model',
    contextWindow: 200_000,
    knowledgeCutoff: '2026-01',
    supportsImageInput: true,
  });

const expectedSectionNames = (options: { mode: 'agent' | 'plan'; supportsImageInput: boolean }) => [
  'role',
  'workflow',
  'tool_usage_policy',
  'constraints',
  'output_efficiency',
  'tone',
  options.supportsImageInput ? 'visual_inspection' : 'text_only_spatial_awareness',
  'display_names',
  'error_handling',
  'system_rules',
  'safety',
  'geometry_fidelity',
  'research_capabilities',
  'transcript_search',
  'workbench',
  'task_tracking',
  ...(options.mode === 'plan' ? ['plan_mode'] : []),
  'kernel_skill',
  'transcript_path',
  'project_instructions',
  'environment',
  'dynamic_behavior',
];

const promptBranches = [
  { mode: 'agent', testingEnabled: true, supportsImageInput: true },
  { mode: 'agent', testingEnabled: true, supportsImageInput: false },
  { mode: 'agent', testingEnabled: false, supportsImageInput: true },
  { mode: 'agent', testingEnabled: false, supportsImageInput: false },
  { mode: 'plan', testingEnabled: true, supportsImageInput: true },
  { mode: 'plan', testingEnabled: true, supportsImageInput: false },
  { mode: 'plan', testingEnabled: false, supportsImageInput: true },
  { mode: 'plan', testingEnabled: false, supportsImageInput: false },
] as const;

describe('getCadSystemPrompt progressive-disclosure contract', () => {
  it('should render byte-identical Block 1 content for every configured KernelProvider', () => {
    const prompts = allKernelProviders.map((kernel) => renderDefaultPrompt(kernel));
    const reference = prompts[0]?.static;

    expect(reference).toBeDefined();
    for (const prompt of prompts.slice(1)) {
      expect(prompt.static).toBe(reference);
    }
  });

  it('should keep the behavioral core within 3,000 estimated tokens', () => {
    const prompt = renderDefaultPrompt('openscad');
    expect(estimatedTokens(prompt.static)).toBeLessThanOrEqual(maxCoreTokens);
  });

  it('should keep total static content within 4,500 estimated tokens', () => {
    for (const kernel of allKernelProviders) {
      const prompt = renderDefaultPrompt(kernel);
      expect(estimatedTokens(prompt.static)).toBeLessThanOrEqual(maxStaticTokens);
    }
  });

  it.each(allKernelProviders)('should keep the rendered %s prompt within 4,500 estimated tokens', (kernel) => {
    const prompt = renderDefaultPrompt(kernel);
    expect(estimatedTokens(`${prompt.static}\n\n${prompt.dynamic}`)).toBeLessThanOrEqual(maxRenderedTokens);
  });

  it.each(promptBranches)(
    'should preserve the exact section contract for $mode/testing=$testingEnabled/images=$supportsImageInput',
    ({ mode, testingEnabled, supportsImageInput }) => {
      const sections: ResolvedSection[] = [];
      getCadSystemPrompt('replicad', mode, testingEnabled, {
        chatId: 'section-contract',
        modelId: 'section-contract-model',
        supportsImageInput,
        onSectionResolved: (section) => sections.push(section),
      });

      expect(sections.map(({ name }) => name)).toEqual(expectedSectionNames({ mode, supportsImageInput }));
      for (const section of sections) {
        const maxBytes = sectionMaxBytes.get(section.name);
        if (maxBytes === undefined) {
          throw new Error(`Missing byte ceiling for prompt section ${section.name}`);
        }
        expect(section.byteSize).toBeGreaterThan(0);
        expect(section.byteSize).toBeLessThanOrEqual(maxBytes);
      }
    },
  );

  it.each(promptBranches)(
    'should keep the task list contract in the cached block for $mode/testing=$testingEnabled/images=$supportsImageInput',
    ({ mode, testingEnabled, supportsImageInput }) => {
      const prompt = getCadSystemPrompt('replicad', mode, testingEnabled, { supportsImageInput });
      const section = /<task_tracking>\n([\s\S]*?)\n<\/task_tracking>/u.exec(prompt.static)?.[1];

      expect(section).toBeDefined();
      expect(section).toContain('`update_todos`');
      expect(section).toContain('`.tau/chats/<chatId>/todo.yaml`');
      expect(section).toContain('one item `in_progress`');
      expect(section?.split('\n').length).toBeLessThanOrEqual(8);
      expect(prompt.dynamic).not.toContain('<task_tracking>');
    },
  );

  it.each(promptBranches)(
    'should name ask_questions in the plan step for $mode/testing=$testingEnabled/images=$supportsImageInput',
    ({ mode, testingEnabled, supportsImageInput }) => {
      const prompt = getCadSystemPrompt('replicad', mode, testingEnabled, { supportsImageInput });

      expect(prompt.static).toContain(`settle hard forks only the person can decide with \`${toolName.askQuestions}\``);
      expect(toolDescriptions[toolName.askQuestions]).toContain('Never ask for permission');
    },
  );

  it('should omit content migrated to kernel and GeoSpec skills from Block 1', () => {
    const sections: ResolvedSection[] = [];
    getCadSystemPrompt('replicad', 'agent', true, {
      onSectionResolved: (section) => sections.push(section),
    });

    const staticSectionNames = sections.filter(({ cacheBreak }) => !cacheBreak).map(({ name }) => name);
    for (const name of migratedStaticSections) {
      expect(staticSectionNames).not.toContain(name);
    }
  });

  it.each(promptBranches)(
    'should keep $mode/testing=$testingEnabled/images=$supportsImageInput structurally renderable',
    ({ mode, testingEnabled, supportsImageInput }) => {
      const prompt = getCadSystemPrompt('replicad', mode, testingEnabled, { supportsImageInput });
      expect(prompt.static.length).toBeGreaterThan(0);
      expect(prompt.dynamic.length).toBeGreaterThan(0);
    },
  );
});

describe('workbench prompt', () => {
  it('teaches the tool and digest without exceeding its section budget', () => {
    const prompt = renderDefaultPrompt('openscad');
    expect(prompt.dynamic).toContain('arrange_workbench');
    expect(prompt.dynamic).toContain('basedOn');
  });
});

describe('GeoSpec repair guidance', () => {
  it('preserves qualified connectivity requirements rather than rescuing them with closure or visual tolerance', () => {
    const prompt = renderDefaultPrompt('replicad');
    expect(prompt.static).not.toContain('raise `tolerance` if parts visibly touch');
    expect(prompt.static).not.toContain('fuse them in the kernel and assert `watertight`');
    expect(prompt.static).toContain('Watertightness does not prove material connectivity');
  });

  it('describes complete selected-scope evidence instead of hiding known failures', () => {
    const description = toolDescriptions[toolName.testModel];
    expect(description).not.toContain('Skip one known failing check');
    expect(description).not.toContain('Empty failures with total > 0 means');
    expect(description).toContain('runStatus');
    expect(description).toContain('accounting');
    expect(description).toContain('fullResult');
  });
});

describe('chat state note', () => {
  it('should state the defaults as one sentence and mark them as the defaults', () => {
    const note = getChatStateNote({ mode: 'agent', testingEnabled: true, toolChoice: 'auto' });
    expect(note.isDefault).toBe(true);
    expect(note.text).toContain('This chat is at its defaults');
    expect(note.text).not.toContain('<plan_mode>');
  });

  it.each([
    [
      { mode: 'plan', testingEnabled: true, toolChoice: 'auto' },
      ['plan mode, testing on, every tool available', '<plan_mode>'],
      ['<testing_off>', '<tools_'],
    ],
    [
      { mode: 'agent', testingEnabled: false, toolChoice: 'auto' },
      ['agent mode, testing off', '<testing_off>', '`test_model`'],
      ['<plan_mode>', '<tools_'],
    ],
    [
      { mode: 'agent', testingEnabled: true, toolChoice: 'none' },
      ['every tool off', '<tools_off>'],
      ['<plan_mode>', '<testing_off>'],
    ],
    [
      { mode: 'agent', testingEnabled: true, toolChoice: ['read_file', 'grep'] },
      ['some tools off', 'Only these tools are turned on: `read_file`, `grep`.'],
      ['<tools_off>'],
    ],
    [{ mode: 'plan', testingEnabled: false, toolChoice: 'none' }, ['<plan_mode>', '<testing_off>', '<tools_off>'], []],
  ] as const)('should state %j whole, superseding any earlier note', (state, present, absent) => {
    const note = getChatStateNote({
      ...state,
      toolChoice: typeof state.toolChoice === 'string' ? state.toolChoice : [...state.toolChoice],
    });
    expect(note.isDefault).toBe(false);
    expect(note.text.startsWith('<system-reminder>')).toBe(true);
    expect(note.text).toContain('any earlier note about the chat');
    for (const part of present) {
      expect(note.text).toContain(part);
    }
    for (const part of absent) {
      expect(note.text).not.toContain(part);
    }
  });

  it('should carry the plan-mode rules the system prompt states in plan mode, word for word', () => {
    const inPrompt = /<plan_mode>[\s\S]*<\/plan_mode>/u.exec(getCadSystemPrompt('replicad', 'plan', true).static)?.[0];
    expect(inPrompt).toBeDefined();
    expect(getChatStateNote({ mode: 'plan', testingEnabled: true, toolChoice: 'auto' }).text).toContain(inPrompt);
  });
});

describe('transcript_path', () => {
  it('should name the log only when a chat id is given, so a prompt without one is the same for every chat', () => {
    expect(getCadSystemPrompt('replicad', 'agent', true, { chatId: 'chat_1' }).dynamic).toContain(
      getConversationLogNote('chat_1'),
    );
    expect(getCadSystemPrompt('replicad', 'agent', true, {}).dynamic).not.toContain('Your conversation log:');
  });
});

describe('kernel_skill states (automatic kernel selection D2)', () => {
  const profile = { available: ['openscad', 'replicad'] } as const;
  /* The kernel_skill section sits after the workbench section, before the transcript path when a chat id is given and
   * before the project instructions otherwise. */
  const kernelSkill = (prompt: { dynamic: string }): string =>
    prompt.dynamic
      .slice(prompt.dynamic.indexOf('</workbench>') + '</workbench>'.length)
      .split(/Your conversation log:|<project_instructions>/u)[0]
      ?.trim() ?? '';

  it('should keep Block 1 byte-identical for Auto and every manual preference', () => {
    const reference = renderDefaultPrompt('replicad').static;
    const auto = getCadSystemPrompt('auto', 'agent', true, {
      chatId: 'prompt-budget-test',
      modelId: 'prompt-budget-model',
      contextWindow: 200_000,
      knowledgeCutoff: '2026-01',
      supportsImageInput: true,
      kernelProfile: profile,
    });

    expect(auto.static).toBe(reference);
  });

  it("should keep today's pin sentence for a manual pick with no owner or a matching owner", () => {
    const pin = 'This project uses Replicad; activate the cad-replicad skill.';

    expect(kernelSkill(getCadSystemPrompt('replicad'))).toBe(pin);
    expect(
      kernelSkill(
        getCadSystemPrompt('replicad', 'agent', true, { kernelOwner: { kernel: 'replicad', entryPath: 'main.ts' } }),
      ),
    ).toBe(pin);
  });

  it('should render the routing card under Auto with no entry, and keep the owner under Auto with one', () => {
    const entryless = getCadSystemPrompt('auto', 'agent', true, { kernelProfile: profile });
    const owned = getCadSystemPrompt('auto', 'agent', true, {
      kernelProfile: profile,
      kernelOwner: { kernel: 'openscad', entryPath: 'main.scad' },
    });

    expect(kernelSkill(entryless)).toBe(renderKernelGuidance({ preference: 'auto', profile }));
    expect(kernelSkill(entryless).startsWith(kernelChoiceCondition)).toBe(true);
    expect(kernelSkill(owned)).toContain('`cad-openscad`');
    expect(kernelSkill(owned)).not.toContain('### Kernels available here');
  });

  it('should name both kernels for a manual pick over another owner', () => {
    const text = kernelSkill(
      getCadSystemPrompt('replicad', 'agent', true, { kernelOwner: { kernel: 'openscad', entryPath: 'main.scad' } }),
    );

    expect(text).toContain('The person selected Replicad for this chat');
    expect(text).toContain('`cad-openscad`');
  });

  it('should offer no kernel under Auto when admission sent no profile', () => {
    const text = kernelSkill(getCadSystemPrompt('auto'));

    expect(text).toContain('none available here');
    expect(text).not.toContain('| Replicad |');
  });
});

describe('the person block', () => {
  const profile = { available: ['openscad', 'replicad'] } as const;
  const person: AgentPerson = { makes: ['mechanical', 'electronics'], reads: ['python'] };
  /** The four kernel_skill states: Auto with no entry, Auto over an entry, a manual pick (no entry or its own), and a
   * manual pick over another kernel's entry. */
  const kernelStates: ReadonlyArray<Pick<KernelGuidanceInput, 'preference' | 'owner'>> = [
    { preference: 'auto' },
    { preference: 'auto', owner: { kernel: 'openscad', entryPath: 'main.scad' } },
    { preference: 'replicad' },
    { preference: 'replicad', owner: { kernel: 'openscad', entryPath: 'main.scad' } },
  ];
  const render = (state: (typeof kernelStates)[number], withPerson?: AgentPerson) =>
    getCadSystemPrompt(state.preference, 'agent', true, {
      chatId: 'person-block',
      modelId: 'person-block-model',
      kernelProfile: profile,
      ...(state.owner === undefined ? {} : { kernelOwner: state.owner }),
      ...(withPerson === undefined ? {} : { person: withPerson }),
    });

  it.each(kernelStates)(
    'should keep Block 1 byte-identical with and without a person ($preference, owner $owner.kernel)',
    (state) => {
      expect(render(state, person).static).toBe(render(state).static);
    },
  );

  it.each(kernelStates)(
    'should place the block right after the kernel guidance ($preference, owner $owner.kernel)',
    (state) => {
      const sections: string[] = [];
      getCadSystemPrompt(state.preference, 'agent', true, {
        kernelProfile: profile,
        ...(state.owner === undefined ? {} : { kernelOwner: state.owner }),
        person,
        onSectionResolved: ({ name }) => sections.push(name),
      });
      const guidance = renderKernelGuidance({ ...state, profile });
      const { dynamic } = render(state, person);

      expect(sections.indexOf('person')).toBe(sections.indexOf('kernel_skill') + 1);
      expect(dynamic).toContain(`${guidance}\n\n${renderPersonBlock(person)}\n\nYour conversation log:`);
    },
  );

  it('should leave the whole prompt unchanged when there is nothing to say', () => {
    const state = kernelStates[0]!;

    expect(render(state, { makes: [], reads: [] })).toEqual(render(state));
    expect(render(state).dynamic).not.toContain('<person>');
  });
});

describe('the human prose style', () => {
  const render = (proseStyle?: 'standard' | 'human') =>
    getCadSystemPrompt('replicad', 'agent', true, {
      chatId: 'prose-style',
      modelId: 'prose-style-model',
      ...(proseStyle === undefined ? {} : { proseStyle }),
    });

  it('should leave the whole prompt unchanged for the standard style', () => {
    expect(render('standard')).toEqual(render());
    expect(render().static).not.toContain('<user_facing_prose>');
  });

  it('should add the user-facing prose section to the cached block, right after the tone section', () => {
    const sections: ResolvedSection[] = [];
    const prompt = getCadSystemPrompt('replicad', 'agent', true, {
      proseStyle: 'human',
      onSectionResolved: (section) => sections.push(section),
    });
    const names = sections.map(({ name }) => name);
    const prose = sections.find(({ name }) => name === 'user_facing_prose');

    expect(names.indexOf('user_facing_prose')).toBe(names.indexOf('tone') + 1);
    expect(prompt.static).toContain('<user_facing_prose>');
    expect(prompt.dynamic).not.toContain('<user_facing_prose>');
    expect(prose?.byteSize).toBeLessThanOrEqual(sectionMaxBytes.get('user_facing_prose')!);
  });

  it('should leave the dynamic block unchanged', () => {
    expect(render('human').dynamic).toBe(render().dynamic);
  });
});
