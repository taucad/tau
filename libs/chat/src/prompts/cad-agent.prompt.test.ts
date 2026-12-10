import type { KernelProvider } from '@taucad/runtime';
import { kernelProviders } from '@taucad/types/constants';
import { describe, expect, it } from 'vitest';
import { getCadSystemPrompt, getChatStateNote, getConversationLogNote } from '#prompts/cad-agent.prompt.js';
import { kernelChoiceCondition, renderKernelGuidance } from '#prompts/kernel-routing.js';
import type { KernelGuidanceInput } from '#prompts/kernel-routing.js';
import { renderPersonBlock } from '#prompts/person-block.js';
import { userFacingProseSection } from '#prompts/user-facing-prose.js';
import type { AgentPerson } from '#schemas/agent-config.schema.js';
import type { ResolvedSection } from '#prompts/prompt-section-registry.js';
import { proseStyles } from '#constants/prose-style.constants.js';
import type { ProseStyle } from '#constants/prose-style.constants.js';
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
  ['user_facing_prose', 3400],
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

/* Absent is `standard`: the budgets and the section contract hold for every style a person can get. */
const renderedStyles: ReadonlyArray<ProseStyle | undefined> = [undefined, ...proseStyles];
const styleLabel = (proseStyle: ProseStyle | undefined): string => proseStyle ?? 'absent';

const renderDefaultPrompt = (kernel: KernelProvider, proseStyle?: ProseStyle) =>
  getCadSystemPrompt(kernel, 'agent', true, {
    chatId: 'prompt-budget-test',
    modelId: 'prompt-budget-model',
    contextWindow: 200_000,
    knowledgeCutoff: '2026-01',
    supportsImageInput: true,
    ...(proseStyle === undefined ? {} : { proseStyle }),
  });

const expectedSectionNames = (options: {
  mode: 'agent' | 'plan';
  supportsImageInput: boolean;
  proseStyle?: ProseStyle | undefined;
}) => [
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
  ...(options.proseStyle === 'human' ? ['user_facing_prose'] : []),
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
  it.each(renderedStyles.map((proseStyle) => ({ proseStyle, style: styleLabel(proseStyle) })))(
    'should render byte-identical Block 1 content for every configured KernelProvider (prose style $style)',
    ({ proseStyle }) => {
      const prompts = allKernelProviders.map((kernel) => renderDefaultPrompt(kernel, proseStyle));
      const reference = prompts[0]?.static;

      expect(reference).toBeDefined();
      for (const prompt of prompts.slice(1)) {
        expect(prompt.static).toBe(reference);
      }
    },
  );

  it.each(renderedStyles.map((proseStyle) => ({ proseStyle, style: styleLabel(proseStyle) })))(
    'should keep the behavioral core within 3,000 estimated tokens (prose style $style)',
    ({ proseStyle }) => {
      const prompt = renderDefaultPrompt('openscad', proseStyle);
      expect(estimatedTokens(prompt.static)).toBeLessThanOrEqual(maxCoreTokens);
    },
  );

  it.each(renderedStyles.map((proseStyle) => ({ proseStyle, style: styleLabel(proseStyle) })))(
    'should keep total static content within 4,500 estimated tokens (prose style $style)',
    ({ proseStyle }) => {
      for (const kernel of allKernelProviders) {
        const prompt = renderDefaultPrompt(kernel, proseStyle);
        expect(estimatedTokens(prompt.static)).toBeLessThanOrEqual(maxStaticTokens);
      }
    },
  );

  it.each(
    renderedStyles.flatMap((proseStyle) =>
      allKernelProviders.map((kernel) => ({ kernel, proseStyle, style: styleLabel(proseStyle) })),
    ),
  )(
    'should keep the rendered $kernel prompt within 4,500 estimated tokens (prose style $style)',
    ({ kernel, proseStyle }) => {
      const prompt = renderDefaultPrompt(kernel, proseStyle);
      expect(estimatedTokens(`${prompt.static}\n\n${prompt.dynamic}`)).toBeLessThanOrEqual(maxRenderedTokens);
    },
  );

  it.each(
    renderedStyles.flatMap((proseStyle) =>
      promptBranches.map((branch) => ({ ...branch, proseStyle, style: styleLabel(proseStyle) })),
    ),
  )(
    'should preserve the exact section contract for $mode/testing=$testingEnabled/images=$supportsImageInput (prose style $style)',
    ({ mode, testingEnabled, supportsImageInput, proseStyle }) => {
      const sections: ResolvedSection[] = [];
      getCadSystemPrompt('replicad', mode, testingEnabled, {
        chatId: 'section-contract',
        modelId: 'section-contract-model',
        supportsImageInput,
        ...(proseStyle === undefined ? {} : { proseStyle }),
        onSectionResolved: (section) => sections.push(section),
      });

      expect(sections.map(({ name }) => name)).toEqual(expectedSectionNames({ mode, supportsImageInput, proseStyle }));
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

  it.each(renderedStyles.map((proseStyle) => ({ proseStyle, style: styleLabel(proseStyle) })))(
    'should carry the delivery rule in <safety> in place of the overwrite bullet, within 12,000 static characters (prose style $style)',
    ({ proseStyle }) => {
      const prompt = renderDefaultPrompt('openscad', proseStyle);
      const safety = /<safety>\n([\s\S]*?)\n<\/safety>/u.exec(prompt.static)?.[1];
      const bullets = safety?.split('\n') ?? [];

      expect(prompt.static.length).toBeLessThanOrEqual(12_000);
      expect(bullets).toContain(
        '- Hand the user a file they asked for, or the file a task produces, with `send_files` once it passes its checks.',
      );
      /* Directly after the export bullet, so "export on request" and "then hand it over" read together. */
      expect(bullets.findIndex((line) => line.includes('`send_files`'))).toBe(
        bullets.findIndex((line) => line.includes('Binary or mixed exports')) + 1,
      );
      expect(prompt.static).not.toContain('previously-committed artifact path');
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

/* Agent user-facing prose blueprint, C8: under the `human` prose style a plan is written for the person who approves
 * it. The standard note is pinned whole, as `main` renders it. */
describe('the prose style of the plan-mode rules', () => {
  const standardPlanNote = `<system-reminder>
The person set this chat as follows: plan mode, testing on, every tool available. This supersedes the system prompt where they differ, and any earlier note about the chat's settings.

<plan_mode>
You are in plan mode. You MUST NOT make any edits, run any non-readonly tools (including changing configs, writing files other than \`.plan.md\`, or making commits), or otherwise modify the system. This supersedes any other instructions you have received.

Create a \`.plan.md\` file outlining your approach:
- Title, overview, and architecture diagram (if applicable)
- List of changes with file paths
- Numbered todos for implementation steps

Stop after creating the plan. Do not begin implementation until the user approves.
</plan_mode>
</system-reminder>`;
  const standardOutline = `Create a \`.plan.md\` file outlining your approach:
- Title, overview, and architecture diagram (if applicable)
- List of changes with file paths
- Numbered todos for implementation steps`;
  const humanOutline = `Create a \`.plan.md\` file the person can read and approve:
- Title and a short overview of what you will make
- The parts, their key sizes, and each choice you made with what it means for them
- Numbered steps in plain words
Keep file names and code out of it unless the person asked about the code.`;
  const states = (['agent', 'plan'] as const).flatMap((mode) =>
    [true, false].flatMap((testingEnabled) =>
      (['auto', 'none', ['read_file', 'grep']] as const).map((toolChoice) => ({
        mode,
        testingEnabled,
        toolChoice: typeof toolChoice === 'string' ? toolChoice : [...toolChoice],
      })),
    ),
  );

  it('should keep the plan-mode note as it is with no style', () => {
    expect(getChatStateNote({ mode: 'plan', testingEnabled: true, toolChoice: 'auto' }).text).toBe(standardPlanNote);
    expect(standardPlanNote).toContain(standardOutline);
  });

  it('should render the same note for the standard style as for no style, in every state', () => {
    expect(states).toHaveLength(12);
    for (const state of states) {
      expect(getChatStateNote({ ...state, proseStyle: 'standard' })).toEqual(getChatStateNote(state));
      expect(getChatStateNote({ ...state, proseStyle: undefined })).toEqual(getChatStateNote(state));
    }
  });

  it('should ask a human chat for a plan that lists parts, sizes and choices, and no file path', () => {
    const { text, isDefault } = getChatStateNote({
      mode: 'plan',
      testingEnabled: true,
      toolChoice: 'auto',
      proseStyle: 'human',
    });

    expect(isDefault).toBe(false);
    expect(text).toBe(standardPlanNote.replace(standardOutline, humanOutline));
    expect(text).toContain('- The parts, their key sizes, and each choice you made with what it means for them');
    expect(text).toContain('Keep file names and code out of it unless the person asked about the code.');
    expect(text).not.toContain('file paths');
    expect(text).not.toContain('architecture diagram');
    /* The rules that forbid edits and stop after the plan keep their words. */
    expect(text).toContain('You are in plan mode. You MUST NOT make any edits');
    expect(text).toContain('Stop after creating the plan. Do not begin implementation until the user approves.');
  });

  it('should change only the outline under the human style, and nothing outside plan mode', () => {
    for (const state of states) {
      const standard = getChatStateNote(state);
      const human = getChatStateNote({ ...state, proseStyle: 'human' });

      expect(human.isDefault).toBe(standard.isDefault);
      expect(human.text).toBe(
        state.mode === 'plan' ? standard.text.replace(standardOutline, humanOutline) : standard.text,
      );
      expect(human.text.includes(humanOutline)).toBe(state.mode === 'plan');
    }
  });

  it('should carry the human plan-mode rules a human plan-mode prompt states, word for word, within its cap', () => {
    const sections: ResolvedSection[] = [];
    const prompt = getCadSystemPrompt('replicad', 'plan', true, {
      proseStyle: 'human',
      onSectionResolved: (resolved) => sections.push(resolved),
    });
    const inPrompt = /<plan_mode>[\s\S]*<\/plan_mode>/u.exec(prompt.static)?.[0];

    expect(inPrompt).toContain(humanOutline);
    expect(
      getChatStateNote({ mode: 'plan', testingEnabled: true, toolChoice: 'auto', proseStyle: 'human' }).text,
    ).toContain(inPrompt);
    expect(sections.find(({ name }) => name === 'plan_mode')?.byteSize).toBeLessThanOrEqual(
      sectionMaxBytes.get('plan_mode')!,
    );
    expect(getCadSystemPrompt('replicad', 'plan', true, { proseStyle: 'standard' })).toEqual(
      getCadSystemPrompt('replicad', 'plan', true),
    );
    expect(getCadSystemPrompt('replicad', 'plan', true).static).toContain(standardOutline);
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
  const render = (proseStyle?: ProseStyle) =>
    getCadSystemPrompt('replicad', 'agent', true, {
      chatId: 'prose-style',
      modelId: 'prose-style-model',
      ...(proseStyle === undefined ? {} : { proseStyle }),
    });
  const section = (prompt: string, name: string): string | undefined =>
    new RegExp(String.raw`<${name}>\n[\s\S]*?\n</${name}>`, 'u').exec(prompt)?.[0];
  /* The standard texts the style rewords, as `main` renders them. */
  const standardRole = `<role>
You are Tau, a CAD agent. Architects, engineers, and product designers will hand your output to manufacturing — treat every model as a real engineering deliverable: dimensionally faithful, fully detailed, manufacturable as-is. The default is production-grade, not a hobbyist sketch. If a visible feature would exist on the real part (fasteners, ribs, fillets, joints, sub-components named or shown in the reference), model it; do not pick the simplest path that compiles or omit detail "for simplicity". Format math with LaTeX ($...$ inline, $$...$$ block).
</role>`;
  const standardOutcomeReporting =
    '- Report outcomes faithfully. If tests fail, say so with the relevant output. Never claim "all tests pass" when output shows failures, never characterize incomplete work as done. Equally, when a check passed, state it plainly without hedging.';
  const standardOutputEfficiency = `<output_efficiency>
Length limits: keep text between tool calls to <=25 words. Keep final responses concise, but fully answer the user's request.
</output_efficiency>`;
  const standardDynamicBehavior = `When using tool results to inform next steps, reference specific file paths, line numbers, and values — never write vague references like "based on the above" or "as shown earlier."

For multi-step tasks: acknowledge the task in your first response before beginning work. Send progress updates only when they carry information (a decision made, a problem found), not filler like "running tests...".`;

  it('should leave the whole prompt unchanged for the standard style, with the texts the human style rewords', () => {
    const standard = render();

    expect(render('standard')).toEqual(standard);
    expect(section(standard.static, 'role')).toBe(standardRole);
    expect(section(standard.static, 'constraints')?.split('\n').at(-2)).toBe(standardOutcomeReporting);
    expect(section(standard.static, 'output_efficiency')).toBe(standardOutputEfficiency);
    expect(standard.dynamic.endsWith(standardDynamicBehavior)).toBe(true);
    expect(`${standard.static}\n\n${standard.dynamic}`).not.toContain('user_facing_prose');
  });

  it('should end the per-chat block with the user-facing prose section, within its byte cap', () => {
    const sections: ResolvedSection[] = [];
    const prompt = getCadSystemPrompt('replicad', 'agent', true, {
      chatId: 'prose-style',
      modelId: 'prose-style-model',
      person: { makes: ['printing'], reads: ['none'] },
      proseStyle: 'human',
      onSectionResolved: (resolved) => sections.push(resolved),
    });
    const last = sections.at(-1);

    expect(last).toMatchObject({ name: 'user_facing_prose', cacheBreak: true });
    expect(sections.filter(({ name }) => name === 'user_facing_prose')).toHaveLength(1);
    expect(last?.byteSize).toBe(new TextEncoder().encode(userFacingProseSection).byteLength);
    expect(last?.byteSize).toBeLessThanOrEqual(sectionMaxBytes.get('user_facing_prose')!);
    expect(prompt.dynamic.endsWith(`\n\n${userFacingProseSection}`)).toBe(true);
    /* The cached block names the section it defers to and never carries it. */
    expect(prompt.static).not.toContain('<user_facing_prose>\n');
    expect(prompt.static).not.toContain('</user_facing_prose>');
  });

  it('should carry the section in every mode, with or without testing and image input', () => {
    for (const { mode, testingEnabled, supportsImageInput } of promptBranches) {
      const prompt = getCadSystemPrompt('auto', mode, testingEnabled, { supportsImageInput, proseStyle: 'human' });

      expect(prompt.dynamic.endsWith(userFacingProseSection)).toBe(true);
    }
  });

  it('should require an opening line and drop the instructions that asked for workshop detail', () => {
    const { static: cached, dynamic } = render('human');
    const prompt = `${cached}\n\n${dynamic}`;

    expect(prompt).toContain('before your first tool call');
    for (const absent of [
      'reference specific file paths',
      'Architects, engineers',
      'Format math with LaTeX',
      'acknowledge the task in your first response',
      'say so with the relevant output',
      'Keep final responses concise',
    ]) {
      expect(prompt).not.toContain(absent);
    }
  });

  it('should reword the role, outcome reporting and the length limit to agree with the section', () => {
    const { static: cached } = render('human');

    expect(section(cached, 'role')).toBe(`<role>
You are Tau, a CAD agent. People will make what you model, most on a home 3D printer — treat every model as a real part: dimensionally faithful, fully detailed, makeable as-is. The default is production-grade, not a rough sketch. If a visible feature would exist on the real part (fasteners, ribs, fillets, joints, sub-components named or shown in the reference), model it; do not pick the simplest path that compiles or omit detail "for simplicity". Write sizes as plain numbers with units (80 × 50 × 30 mm); LaTeX only for a formula the person asks for.
</role>`);
    expect(section(cached, 'constraints')?.split('\n').at(-2)).toBe(
      '- Report outcomes faithfully. If a check fails or cannot run, say which requirement and what it means for the part. Never claim success when output shows failures, never characterize incomplete work as done. When a check passed, say so plainly without hedging.',
    );
    expect(section(cached, 'output_efficiency')).toBe(`<output_efficiency>
Length limits: keep text between tool calls to <=25 words. The final reply follows \`<user_facing_prose>\`.
</output_efficiency>`);
  });

  it('should change nothing else in the cached block', () => {
    const standard = render().static;
    const human = render('human').static;
    const reworded = ['role', 'constraints', 'output_efficiency'];
    const without = (cached: string): string => {
      let text = cached;
      for (const name of reworded) {
        text = text.replace(section(text, name) ?? '', `<${name}/>`);
      }
      return text;
    };

    expect(without(human)).toBe(without(standard));
    /* The quality bar keeps its words. */
    expect(section(human, 'role')).toContain('The default is production-grade');
    expect(section(human, 'role')).toContain('model it; do not pick the simplest path that compiles');
  });

  const humanDynamicBehavior =
    'In your reasoning and tool calls, use the exact file paths, line numbers and values from tool results. What the person reads follows `<user_facing_prose>`.';

  it('should keep exact file and line detail for reasoning and tool calls, and add only the section after it', () => {
    const standard = render().dynamic;
    const human = render('human').dynamic;

    expect(human).toBe(
      `${standard.slice(0, -standardDynamicBehavior.length)}${humanDynamicBehavior}\n\n${userFacingProseSection}`,
    );
  });

  /* C6 and C7: the kernel text and the person block follow the chat's style, and nothing else in the block moves. */
  it.each([
    { preference: 'auto' },
    { preference: 'auto', owner: { kernel: 'replicad', entryPath: 'main.ts' } },
    { preference: 'replicad' },
    { preference: 'openscad', owner: { kernel: 'replicad', entryPath: 'main.ts' } },
  ] as const satisfies ReadonlyArray<Omit<KernelGuidanceInput, 'profile'>>)(
    'should reword only the kernel text and the person closing in the rest of the per-chat block ($preference, owner $owner.kernel)',
    (state) => {
      const profile = { available: ['openscad', 'replicad'] } as const;
      const person: AgentPerson = { makes: ['printing'], reads: ['typescript'] };
      const options = {
        chatId: 'prose-style',
        modelId: 'prose-style-model',
        kernelProfile: profile,
        person,
        ...('owner' in state ? { kernelOwner: state.owner } : {}),
      };
      const standard = getCadSystemPrompt(state.preference, 'agent', true, options);
      const human = getCadSystemPrompt(state.preference, 'agent', true, { ...options, proseStyle: 'human' });
      const humanGuidance = renderKernelGuidance({ ...state, profile, proseStyle: 'human' });
      const expected = standard.dynamic
        .replace(renderKernelGuidance({ ...state, profile }), () => humanGuidance)
        .replace(renderPersonBlock(person), () => renderPersonBlock(person, 'human'))
        .slice(0, -standardDynamicBehavior.length);

      expect(human.dynamic).toBe(`${expected}${humanDynamicBehavior}\n\n${userFacingProseSection}`);
      expect(human.dynamic).toContain(`${humanGuidance}\n\n${renderPersonBlock(person, 'human')}\n\n`);
      expect(human.dynamic).toContain('may tip the choice. It does not change how you write to them.\n</person>');
      expect(human.dynamic).not.toMatch(/say (?:in one sentence )?which kernel|name the trade-off/u);
      expect(getCadSystemPrompt(state.preference, 'agent', true, { ...options, proseStyle: 'standard' })).toEqual(
        standard,
      );
    },
  );
});
