import { describe, expect, it } from 'vitest';
import { parseLogEvent } from '@taucad/agent-host';
import type { AgentLiveEvent } from '@taucad/agent-host';
import { reduceChunks } from '@taucad/chat-ui/services/ui-message-reducer';
import type { UIMessageChunk } from 'ai';
import type { MyUIMessage } from '@taucad/chat';
import type { ActivityGroup } from '@taucad/chat-ui/utils/assistant-message-activity';
import { findLatestTaskList, taskListItemsOf } from '@taucad/chat-ui/utils/task-list-source';
import { initialChatProjection, reduceChatProjection, selectTranscript } from '#machines/chat-projection.logic.js';
import { projectAgentHostEvent, projectAgentHostLiveEvent } from '@taucad/chat-ui/services/agent-host-event-projection';
import {
  activityFamily,
  classifyActivityPart,
  describeActivity,
  findLastMeaningfulPartIndex,
  groupAssistantParts,
  splitWorkingNarrative,
} from '@taucad/chat-ui/utils/assistant-message-activity';
import { finalizeInterruptedToolParts } from '#utils/chat.utils.js';
import pingPongTurnLog from '#utils/__fixtures__/in-project-ping-pong-turn.jsonl?raw';

type Part = MyUIMessage['parts'][number];

const text = (value: string): Part => ({ type: 'text', text: value });
const reasoning = (value: string): Part => ({ type: 'reasoning', text: value });
const stepStart = (): Part => ({ type: 'step-start' });
const tool = (type: string, state = 'output-available'): Part =>
  ({ type, toolCallId: `${type}-${state}`, state, input: {}, output: {} }) as unknown as Part;
const dynamic = (
  options: {
    readonly kind?: string;
    readonly nativeName?: string;
    readonly preliminary?: boolean;
    readonly state?: string;
    readonly title?: string;
    readonly toolName?: string;
    readonly input?: Record<string, unknown>;
  } = {},
): Part =>
  ({
    type: 'dynamic-tool',
    toolCallId: 'dynamic-1',
    toolName: options.toolName ?? options.nativeName ?? 'vendor_tool',
    state: options.state ?? 'output-available',
    input: options.input ?? {},
    output: {},
    ...(options.preliminary === undefined ? {} : { preliminary: options.preliminary }),
    toolMetadata: {
      tau: {
        ...(options.kind === undefined ? {} : { kind: options.kind }),
        ...(options.nativeName === undefined ? {} : { nativeName: options.nativeName, presentation: 'tau-mcp' }),
        ...(options.title === undefined ? {} : { title: options.title }),
      },
    },
  }) as unknown as Part;

describe('assistant message activity', () => {
  it('skips empty text and reasoning but retains meaningful chronology', () => {
    const parts = [text(''), reasoning('  '), reasoning('Plan'), stepStart(), text('Answer')];

    expect(parts.map((part) => classifyActivityPart(part))).toEqual(['skip', 'skip', 'reasoning', 'skip', 'text']);
    expect(findLastMeaningfulPartIndex(parts)).toBe(4);
  });

  it('never folds a question into routine activity, native, through Tau MCP or an agent tool', () => {
    const external = {
      ...dynamic({ toolName: 'AskUserQuestion' }),
      toolMetadata: { tau: { nativeName: 'AskUserQuestion' } },
    } as unknown as Part;
    // Grok Build names its question tool in `x.ai/tool`; an older record carries it only there.
    const grok = {
      ...dynamic({ title: 'Ask: Which wall thickness?', kind: 'other' }),
      toolMetadata: { tau: { kind: 'other', meta: { 'x.ai/tool': { name: 'ask_user_question' } } } },
    } as unknown as Part;
    const grokNamed = {
      ...dynamic({ toolName: 'ask_user_question' }),
      toolMetadata: { tau: { nativeName: 'ask_user_question' } },
    } as unknown as Part;
    const parts = [tool('tool-ask_questions'), dynamic({ nativeName: 'ask_questions' }), external, grok, grokNamed];

    expect(parts.map((part) => classifyActivityPart(part))).toEqual(['data', 'data', 'data', 'data', 'data']);
  });

  it('keeps reasoning beside tool calls inside one activity group without deduplicating equal text', () => {
    const first = reasoning('Check the result');
    const second = reasoning('Check the result');
    const groups = groupAssistantParts([
      first,
      second,
      tool('tool-read_file'),
      reasoning('Continue'),
      dynamic({ kind: 'execute' }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      kind: 'aggregated',
      category: 'research',
      partIndices: [0, 1, 2, 3, 4],
      summary: 'Looked at your project, worked on your project',
      families: ['read', 'execute'],
    });
    expect(groups[0]?.kind === 'aggregated' && groups[0].parts.slice(0, 2)).toEqual([first, second]);
  });

  it('keeps reasoning without tool calls as a standalone thought', () => {
    const groups = groupAssistantParts([reasoning('Plan'), text('Answer'), reasoning('Reflect')]);

    expect(groups.map((group) => (group.kind === 'aggregated' ? group.category : group.kind))).toEqual([
      'reasoning',
      'singleton',
      'reasoning',
    ]);
    expect(groups[0]).toMatchObject({ summary: '', families: [] });
  });

  it('groups adjacent tool families and treats prose as the only visible barrier', () => {
    const groups = groupAssistantParts([
      tool('tool-read_file'),
      stepStart(),
      dynamic({ kind: 'execute' }),
      text('Observed result'),
      tool('tool-evaluate_model'),
    ]);

    expect(groups.map((group) => group.kind)).toEqual(['aggregated', 'singleton', 'aggregated']);
    expect(groups[0]).toMatchObject({ summary: 'Looked at your project, worked on your project', partIndices: [0, 2] });
    expect(groups[2]).toMatchObject({ summary: 'Checked that your model builds' });
  });

  it('uses the same semantic families for Tau-native and qualified ACP tools', () => {
    expect(activityFamily(tool('tool-arrange_workbench'))).toBe('edit');
    expect(activityFamily(dynamic({ nativeName: 'arrange_workbench' }))).toBe('edit');
    expect(activityFamily(tool('tool-install_packages'))).toBe('edit');
    expect(activityFamily(dynamic({ nativeName: 'install_packages' }))).toBe('edit');
    expect(activityFamily(tool('tool-evaluate_model'))).toBe('render');
    expect(activityFamily(dynamic({ nativeName: 'evaluate_model' }))).toBe('render');
    expect(activityFamily(dynamic({ nativeName: 'screenshot' }))).toBe('screenshot');
    expect(activityFamily(dynamic({ nativeName: 'test_model' }))).toBe('test');
    expect(
      describeActivity([
        dynamic({ nativeName: 'evaluate_model' }),
        dynamic({ nativeName: 'screenshot' }),
        dynamic({ nativeName: 'test_model' }),
      ]),
    ).toBe('Checked that your model builds, looked at the part, checked the part');
  });

  it('describes active and preliminary calls from their live contents', () => {
    expect(describeActivity([tool('tool-read_file', 'input-available'), dynamic({ kind: 'execute' })])).toBe(
      'Looking at your project, worked on your project',
    );
    expect(describeActivity([dynamic({ nativeName: 'evaluate_model', preliminary: true })])).toBe(
      'Building the 3D shape',
    );
  });

  it('counts a shell command that only explored under what it explored, not as a command', () => {
    const skills = '/Tau/acp-skills/6948/.agents/skills';
    const skillReads = dynamic({
      kind: 'execute',
      input: {
        command: `sed -n '1,240p' ${skills}/cad-openscad/SKILL.md && sed -n '1,280p' ${skills}/geospec-authoring/SKILL.md`,
      },
    });
    expect(describeActivity([skillReads])).toBe('Got ready');
    expect(describeActivity([dynamic({ kind: 'execute', input: { command: 'rg -n foo src | head' } })])).toBe(
      'Searched your project',
    );
    expect(describeActivity([dynamic({ kind: 'execute', input: { command: 'git status' } })])).toBe(
      'Worked on your project',
    );
    expect(
      describeActivity([dynamic({ kind: 'execute', input: { command: "sed -n '1,9p' a.ts && git status" } })]),
    ).toBe('Looked at your project');
    expect(describeActivity([dynamic({ kind: 'execute', input: { command: 'git push' } })])).toBe(
      'Worked on your project',
    );
    // A web call is not a file search, and an agent action reads as the card does.
    expect(describeActivity([dynamic({ kind: 'search', title: 'Open page: https://pdas.com/a' })])).toBe(
      'Read web pages',
    );
    expect(describeActivity([dynamic({ kind: 'search', title: 'Web search: gears' })])).toBe('Searched the web');
    expect(describeActivity([dynamic({ kind: 'other', title: 'Interact with subagent airframe' })])).toBe(
      'Messaged subagent airframe',
    );
    expect(
      describeActivity([dynamic({ kind: 'other', title: 'Start subagent gimbal', state: 'input-available' })]),
    ).toBe('Starting subagent gimbal');
  });

  it('keeps approvals, mixed failures, and denials truthful', () => {
    expect(describeActivity([tool('tool-edit_file', 'approval-requested')])).toBe(
      'Waiting for approval to change your model',
    );
    expect(describeActivity([tool('tool-read_file'), tool('tool-read_file', 'output-error')])).toBe(
      'Looked at your project (1 of 2 failed)',
    );
    expect(
      describeActivity([
        tool('tool-read_file', 'output-error'),
        tool('tool-read_file', 'output-error'),
        tool('tool-read_file', 'input-available'),
        tool('tool-shell'),
      ]),
    ).toBe('Looking at your project (2 of 3 failed), worked on your project');
    expect(describeActivity([tool('tool-shell'), tool('tool-shell', 'output-denied'), tool('tool-shell')])).toBe(
      'Worked on your project (1 of 3 denied)',
    );
    expect(describeActivity([tool('tool-test_model', 'output-denied')])).toBe('Not allowed to check the part');
  });

  /* Agent prose policy rule 9: every family says what is happening to the person's part, in every state. */
  const toolFamilyWords =
    /\b(?:tools?|files?|tests?|commands?|skills?|kernels?|screenshots?|images?|render(?:s|ed|ing)?)\b/iu;
  const tauTools = [
    ['tool-use_skill', 'Getting ready', 'Got ready'],
    ['tool-read_file', 'Looking at your project', 'Looked at your project'],
    ['tool-list_directory', 'Looking at your project', 'Looked at your project'],
    ['tool-get_parameters', 'Looking at your project', 'Looked at your project'],
    ['tool-grep', 'Searching your project', 'Searched your project'],
    ['tool-glob_search', 'Searching your project', 'Searched your project'],
    ['tool-web_search', 'Searching the web', 'Searched the web'],
    ['tool-web_browser', 'Reading web pages', 'Read web pages'],
    ['tool-shell', 'Working on your project', 'Worked on your project'],
    ['tool-edit_file', 'Building your model', 'Changed your model'],
    ['tool-create_file', 'Building your model', 'Changed your model'],
    ['tool-delete_file', 'Building your model', 'Changed your model'],
    ['tool-apply_parameter_operation', 'Building your model', 'Changed your model'],
    ['tool-install_packages', 'Building your model', 'Changed your model'],
    ['tool-evaluate_model', 'Building the 3D shape', 'Checked that your model builds'],
    ['tool-screenshot', 'Looking at the part', 'Looked at the part'],
    ['tool-test_model', 'Checking the part', 'Checked the part'],
    ['tool-history', 'Looking back over this chat', 'Looked back over this chat'],
    ['tool-update_todos', 'Updating the task list', 'Updated the task list'],
  ] as const;

  it.each(tauTools)('says what %s is doing to the part, never its tool family', (type, doing, did) => {
    expect(describeActivity([tool(type, 'input-available')])).toBe(doing);
    expect(describeActivity([tool(type)])).toBe(did);
    for (const state of [
      'input-available',
      'approval-requested',
      'output-available',
      'output-denied',
      'output-error',
    ]) {
      expect(describeActivity([tool(type, state)])).not.toMatch(toolFamilyWords);
    }
  });

  it('words an external agent’s calls with the same plain phrases as Tau’s own', () => {
    for (const [kind, doing] of [
      ['read', 'Looking at your project'],
      ['search', 'Searching your project'],
      ['fetch', 'Reading web pages'],
      ['execute', 'Working on your project'],
      ['edit', 'Building your model'],
      ['delete', 'Building your model'],
      ['move', 'Building your model'],
    ] as const) {
      expect(describeActivity([dynamic({ kind, state: 'input-available' })])).toBe(doing);
    }
    expect(describeActivity([dynamic({ nativeName: 'test_model', state: 'input-available' })])).toBe(
      'Checking the part',
    );
  });

  it('words approval, refusal and failure from the person’s side', () => {
    expect(describeActivity([tool('tool-shell', 'approval-requested')])).toBe('Waiting for approval to run a step');
    expect(describeActivity([tool('tool-shell', 'output-denied')])).toBe('Not allowed to run a step');
    expect(describeActivity([tool('tool-shell', 'output-error')])).toBe('Couldn’t run a step');
    expect(describeActivity([tool('tool-read_file', 'output-error')])).toBe('Couldn’t read part of your project');
    expect(describeActivity([tool('tool-edit_file', 'output-error')])).toBe('Couldn’t change your model');
    expect(describeActivity([tool('tool-evaluate_model', 'output-error')])).toBe('Couldn’t build the 3D shape');
    expect(describeActivity([tool('tool-test_model', 'output-error')])).toBe('Couldn’t check the part');
  });

  it('never claims a returned build succeeded: the settled line says the build was checked', () => {
    /* `evaluate_model` answers `status: 'error'` as an ordinary result, so the line cannot say the shape was built. */
    expect(describeActivity([tool('tool-evaluate_model')])).not.toMatch(/\bbuilt\b/iu);
  });

  it('gives a Tau step with no family plain words, never the tool’s name or "Tool call"', () => {
    for (const type of ['tool-export_model', 'tool-request_job', 'tool-get_machine']) {
      expect(describeActivity([tool(type, 'input-available')])).toBe('Working on your request');
      expect(describeActivity([tool(type)])).toBe('Worked on your request');
      expect(describeActivity([tool(type, 'output-error')])).toBe('Couldn’t finish a step');
    }
  });

  it('retains unknown ACP titles and never falls back to Activity or Working', () => {
    const active = describeActivity([
      dynamic({ kind: 'future-kind', state: 'input-available', title: 'Index dependency graph' }),
    ]);
    const completed = describeActivity([dynamic({ kind: 'future-kind', title: 'Index dependency graph' })]);

    expect(active).toBe('Index dependency graph — running');
    expect(completed).toBe('Index dependency graph');
    expect(`${active} ${completed}`).not.toMatch(/\b(?:Activity|Working|Stopped)\b/u);
  });

  it("leaves out every task-list part that is not the card: native, through Tau MCP, or an agent's own todo tool", () => {
    const grokTodoWrite = {
      ...dynamic({ title: 'Updating plan', kind: 'think' }),
      toolMetadata: {
        tau: {
          kind: 'think',
          meta: {
            'x.ai/tool': { name: 'todo_write', namespace: 'grok_build' },
          },
        },
      },
    } as unknown as Part;
    const groups = groupAssistantParts([
      tool('tool-read_file'),
      tool('tool-update_todos'),
      dynamic({ nativeName: 'update_todos' }),
      grokTodoWrite,
      tool('tool-shell'),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      kind: 'aggregated',
      summary: 'Looked at your project, worked on your project',
    });
    expect(groups[0]?.kind === 'aggregated' && groups[0].parts).toHaveLength(2);
    expect(describeActivity([tool('tool-update_todos', 'input-available')])).toBe('Updating the task list');
  });

  it('stands the promoted task-list update alone, splitting the activity around it', () => {
    const parts = [tool('tool-read_file'), tool('tool-update_todos'), tool('tool-shell')];
    const groups = groupAssistantParts(parts, { promotedPart: parts[1] });

    expect(groups.map((group) => group.kind)).toEqual(['aggregated', 'singleton', 'aggregated']);
    expect(groups[1]).toMatchObject({ kind: 'singleton', part: parts[1], category: 'data' });
  });

  it("finds the chat's latest task list whose list is fully written and valid", () => {
    const validInput = {
      chatId: 'chat_01',
      items: [{ id: 'a', title: 'Model the pyramid', status: 'pending' }],
    };
    const update = (toolCallId: string, state: string, input: unknown = validInput): Part =>
      ({
        ...tool('tool-update_todos', state),
        toolCallId,
        input,
      }) as unknown as Part;

    const latest = update('b', 'output-available');

    expect(
      findLatestTaskList([
        { parts: [update('a', 'output-available')] },
        {
          parts: [
            latest,
            update('c', 'output-error'),
            update('d', 'input-streaming'),
            update('e', 'input-available', { chatId: 'chat_01' }),
            update('f', 'input-available', null),
          ],
        },
        undefined,
      ])?.part,
    ).toBe(latest);
    expect(findLatestTaskList([{ parts: [tool('tool-read_file')] }])).toBeUndefined();
  });

  it("reads every agent's list into Tau's task shape, and lets the newest list win whichever agent wrote it", () => {
    type SessionPart = Extract<Part, { type: 'data-acp-session' }>;
    const session = (plan?: SessionPart['data']['plan']): SessionPart => ({
      type: 'data-acp-session',
      data: {
        type: 'acp-session',
        id: 'state-1',
        agentId: 'claude',
        commands: [],
        configOptions: [],
        plan,
      },
    });
    const acp = session({
      type: 'items',
      entries: [
        {
          content: 'Inspect\u202E the   model',
          priority: 'high',
          status: 'completed',
        },
        { content: 'Validate', priority: 'medium', status: 'in_progress' },
        { content: '   ', priority: 'low', status: 'pending' },
        { content: 'Retire the stub', priority: 'low', status: 'cancelled' },
        { content: 'x'.repeat(300), priority: 'low', status: 'pending' },
      ],
    });
    const items = taskListItemsOf(acp);
    if (typeof items !== 'object') {
      throw new TypeError('An ACP list of entries reads as items.');
    }

    expect(items.map(({ id, status }) => [id, status])).toEqual([
      ['task-1', 'done'],
      ['task-2', 'in_progress'],
      ['task-3', 'pending'],
      ['task-4', 'pending'],
    ]);
    expect(items[0]?.title).toBe('Inspect the model');
    expect(items[3]?.title).toHaveLength(200);

    const native = {
      ...tool('tool-update_todos'),
      input: {
        chatId: 'chat_01',
        items: [{ id: 'a', title: 'Model', status: 'pending' }],
      },
    } as unknown as Part;
    const mcp = {
      ...dynamic({ nativeName: 'update_todos' }),
      input: {
        chatId: 'chat_01',
        items: [{ id: 'b', title: 'Mesh', status: 'done' }],
      },
    } as unknown as Part;
    const markdown = session({
      type: 'markdown',
      planId: 'plan-1',
      content: '# Plan',
    });

    expect(findLatestTaskList([{ parts: [native] }, { parts: [acp] }])?.part).toBe(acp);
    expect(findLatestTaskList([{ parts: [acp] }, { parts: [mcp, session()] }])?.part).toBe(mcp);
    // A plan document replaced the agent's list, and an empty list is no card.
    expect(findLatestTaskList([{ parts: [native] }, { parts: [markdown] }])).toBeUndefined();
    expect(
      findLatestTaskList([{ parts: [native] }, { parts: [session({ type: 'items', entries: [] })] }]),
    ).toBeUndefined();
  });

  it('lets a session record without a plan pass without splitting activity, and keeps one with a plan visible', () => {
    type SessionPart = Extract<Part, { type: 'data-acp-session' }>;
    const session = (plan?: SessionPart['data']['plan']): SessionPart => ({
      type: 'data-acp-session',
      data: {
        type: 'acp-session',
        id: 'state-1',
        agentId: 'codex',
        commands: [],
        configOptions: [],
        plan,
      },
    });

    expect(classifyActivityPart(session())).toBe('skip');
    expect(groupAssistantParts([tool('tool-read_file'), session(), tool('tool-shell')])).toHaveLength(1);
    expect(findLastMeaningfulPartIndex([text('Done'), session()])).toBe(0);

    const plan: SessionPart['data']['plan'] = {
      type: 'items',
      entries: [{ content: 'Inspect', priority: 'high', status: 'pending' }],
    };
    // A list of entries is a task list: drawn only as the card. A plan document keeps its own section.
    expect(groupAssistantParts([tool('tool-read_file'), session(plan), tool('tool-shell')])).toHaveLength(1);
    const markdown: SessionPart['data']['plan'] = {
      type: 'markdown',
      planId: 'plan-1',
      content: '# Plan',
    };
    expect(classifyActivityPart(session(markdown))).toBe('data');
    expect(groupAssistantParts([tool('tool-read_file'), session(markdown), tool('tool-shell')])).toHaveLength(3);
  });

  it('keeps export artifacts standalone while ordinary edits stay in the activity stack', () => {
    const groups = groupAssistantParts([tool('tool-edit_file'), tool('tool-export_model'), tool('tool-read_file')]);

    expect(groups.map((group) => group.category)).toEqual(['research', 'write', 'research']);
  });

  it('keeps direct and qualified MCP arrangements standalone without promoting a foreign lookalike', () => {
    const groups = groupAssistantParts([
      tool('tool-edit_file'),
      tool('tool-arrange_workbench'),
      dynamic({ nativeName: 'arrange_workbench' }),
      dynamic({ toolName: 'arrange_workbench', kind: 'edit' }),
      tool('tool-read_file'),
    ]);

    expect(groups.map((group) => group.category)).toEqual(['research', 'write', 'write', 'research']);
    expect(groups[3]).toMatchObject({ kind: 'aggregated', partIndices: [3, 4] });
  });
});

describe('a finished turn split at its last tool call', () => {
  const partsOf = (groups: readonly ActivityGroup[]): Part[] =>
    groups.flatMap((group) => (group.kind === 'singleton' ? [group.part] : [...group.parts]));

  it('folds commentary and activity before the last tool call, and keeps the answer after it', () => {
    const parts = [
      text('Reading first.'),
      tool('tool-read_file'),
      text('Now the tests.'),
      tool('tool-shell', 'output-error'),
      text('It is 8 mm across flats.'),
      text('Anything else?'),
    ];
    const split = splitWorkingNarrative(groupAssistantParts(parts));

    expect(split?.summary).toBe('Couldn’t run a step, looked at your project');
    expect(split?.shortfall).toBe('1 failed');
    expect(partsOf(split!.narrative)).toEqual(parts.slice(0, 4));
    expect(split?.kept).toEqual([]);
    expect(partsOf(split!.answer)).toEqual(parts.slice(4));
  });

  it('keeps a deliverable, a decision and an attachment in view, in their order, below the fold', () => {
    const exported = tool('tool-export_model');
    const question = tool('tool-ask_questions');
    const file: Part = { type: 'file', mediaType: 'image/png', url: 'blob:x' };
    const parts = [
      text('Exporting.'),
      exported,
      tool('tool-read_file'),
      question,
      file,
      tool('tool-read_file'),
      text('Done.'),
    ];
    const split = splitWorkingNarrative(groupAssistantParts(parts));

    expect(partsOf(split!.kept)).toEqual([exported, question, file]);
    expect(partsOf(split!.narrative)).toEqual([parts[0], parts[2], parts[5]]);
  });

  it.each([
    ['no tool call', [text('Just an answer.')]],
    ['one thought and nothing else before the answer', [reasoning('Plan'), text('Answer')]],
  ])('leaves a turn with %s alone', (_label, parts) => {
    expect(splitWorkingNarrative(groupAssistantParts(parts))).toBeUndefined();
  });

  it('leads the summary with what did not go through, so a cut-off line still shows it', () => {
    const parts = [tool('tool-read_file'), tool('tool-edit_file'), tool('tool-shell', 'output-error'), text('Done.')];

    const split = splitWorkingNarrative(groupAssistantParts(parts));

    expect(split?.summary).toBe('Couldn’t run a step, looked at your project, changed your model');
    expect(split?.shortfall).toBe('1 failed');
  });

  it('splits a one-line narrative and leaves the caller to decide whether a time makes it worth folding', () => {
    const parts = [tool('tool-read_file'), text('Done.')];
    const split = splitWorkingNarrative(groupAssistantParts(parts));

    expect(partsOf(split!.narrative)).toEqual([parts[0]]);
    expect(partsOf(split!.answer)).toEqual([parts[1]]);
  });

  it('folds a stopped turn that never wrote a word', () => {
    const parts = [tool('tool-read_file'), tool('tool-shell', 'output-error')];
    const split = splitWorkingNarrative(groupAssistantParts(parts));

    expect(partsOf(split!.narrative)).toEqual(parts);
    expect(split?.answer).toEqual([]);
  });

  it('keeps the last text in view, and folds the tool calls after it, when the turn ends on a tool call', () => {
    const parts = [
      text('Reading first.'),
      tool('tool-read_file'),
      text('Done. The bracket is now 4 mm thick.'),
      tool('tool-shell'),
    ];
    const split = splitWorkingNarrative(groupAssistantParts(parts));

    expect(partsOf(split!.narrative)).toEqual([parts[0], parts[1], parts[3]]);
    expect(partsOf(split!.answer)).toEqual([parts[2]]);
  });

  it("keeps a stopped turn's last words in view and folds the work around them", () => {
    const parts = [text('Trying.'), tool('tool-read_file'), text('Now the tests.'), tool('tool-shell', 'output-error')];
    const split = splitWorkingNarrative(groupAssistantParts(parts));

    expect(partsOf(split!.narrative)).toEqual([parts[0], parts[1], parts[3]]);
    expect(partsOf(split!.answer)).toEqual([parts[2]]);
  });

  it('folds a turn whose only text opened it, in the order it happened', () => {
    const parts = [text('Let me look.'), tool('tool-read_file'), tool('tool-shell', 'output-error')];
    const split = splitWorkingNarrative(groupAssistantParts(parts));

    expect(partsOf(split!.narrative)).toEqual(parts);
    expect(split?.answer).toEqual([]);
  });

  it('reads a call the turn ended without settling as done, not still running', () => {
    const parts = [tool('tool-read_file'), tool('tool-shell', 'input-available'), text('Steered elsewhere.')];

    expect(splitWorkingNarrative(groupAssistantParts(parts))?.summary).toBe(
      'Looked at your project, worked on your project',
    );
  });

  it('keeps a decision that came before any of the work above the fold line', () => {
    const question = tool('tool-ask_questions');
    const parts = [question, text('Reading.'), tool('tool-read_file'), text('Done.')];
    const split = splitWorkingNarrative(groupAssistantParts(parts));

    expect(partsOf(split!.leading)).toEqual([question]);
    expect(split?.kept).toEqual([]);
  });
});

/*
 * The durable log of the desktop in-project run whose transcript rendered a
 * bare "Couldn’t change your model" over four `create_file`/`evaluate_model` rounds
 * that every log row reports as `isError: false` (W11-diag, W11-fix section 7).
 * The chat is replayed through the same projection materializer the store
 * reads, then its interrupted tool parts are finalized.
 */
describe('desktop in-project turn replay', () => {
  const replayed = (): readonly MyUIMessage[] => {
    const events = pingPongTurnLog
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => parseLogEvent(JSON.parse(line)));
    const projected = reduceChatProjection(initialChatProjection, {
      type: 'batch',
      answer: {
        status: 'batch',
        cursor: 0,
        nextCursor: events.length,
        endCursor: events.length,
        events,
      },
    }).state;
    const derived = selectTranscript(projected);
    return finalizeInterruptedToolParts([...derived], 'chat_31RN18nUqDU3WBOn8v3Bn', 'success');
  };

  const secondRunId = 'req_VW4Q9O77Z8IOFHDu1VK98';
  const racedToolCallId = 'desktop-e2e-call-5';
  /* Verbatim shape of the live row the host emits for that call, as
   * `session.ts:573-580` composes it and `agent-host-client.ts` forwards it. */
  const lateToolInputEnd = {
    type: 'tool-input-end',
    chatId: 'chat_31RN18nUqDU3WBOn8v3Bn',
    runId: secondRunId,
    messageId: 'ad1ca7df08c1e464962bcf6f697aa3e4',
    contentIndex: 1,
    toolCallId: racedToolCallId,
    toolName: 'create_file',
    input: { targetFile: 'main.scad', content: '' },
  } satisfies Extract<AgentLiveEvent, { readonly type: 'tool-input-end' }>;

  it('should leave every tool part of the replayed turn settled, never output-error', () => {
    const messages = replayed();
    const states = messages
      .flatMap((message) => message.parts)
      .filter((part) => part.type.startsWith('tool-') || part.type === 'dynamic-tool')
      .map((part): unknown => Reflect.get(part, 'state'));

    expect(states).toEqual(Array.from({ length: 6 }, () => 'output-available'));
  });

  it('should summarize the ping-pong turn as its four successful rounds, never as a failure', () => {
    const messages = replayed();
    const summaries = messages
      .filter((message) => message.role === 'assistant')
      .map((message) =>
        groupAssistantParts(message.parts).flatMap((group) => (group.kind === 'aggregated' ? [group.summary] : [])),
      );

    expect(summaries).toEqual([
      ['Changed your model', 'Checked that your model builds'],
      ['Changed your model', 'Checked that your model builds', 'Changed your model', 'Changed your model'],
    ]);
  });

  /*
   * Red pin for the mislabel itself. The durable log alone is innocent (above),
   * so the capture can only have come from the one interleaving the live store
   * produces: the host emits a live `tool-input-end` for every tool call
   * (`packages/agent-host/src/harness/session.ts:573-580`) on the `liveEvents`
   * stream while the tool's durable rows travel on `events`, and
   * `agent-host-client.ts:560-567` drains the two with two independent
   * `for await` loops — nothing orders one against the other. The transport
   * feeds both into one queue in arrival order and returns from `enqueueEvent`
   * for a live event *before* its `leaderEpoch:sequence` dedup
   * (the since-deleted `browser-agent-host-transport.ts`), so a live row was never
   * deduplicated or dropped on the native path. Projected late
   * (`agent-host-event-projection.ts:583-592`), `tool-input-end` becomes a
   * second `tool-input-available`, and the AI SDK rewinds the settled part to
   * `input-available` and drops its output (as the transcript fold does, T4) — after which the clean-finish
   * finalize stamps `ORPHANED_TOOL_CALL` over a tool that succeeded. One tool
   * call loses the race, which is why only the third round was mislabelled.
   *
   * The projection fences every settled call, so the late row projects to nothing.
   */
  it('should ignore a live tool-input row that arrives after the tool settled', () => {
    const blocks = new Map();
    const chunks: UIMessageChunk[] = [];
    for (const event of pingPongTurnLog
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => parseLogEvent(JSON.parse(line)))
      .filter((event) => event.runId === secondRunId)) {
      chunks.push(...projectAgentHostEvent(event, blocks));
      if (
        event.type === 'message.appended' &&
        event.message.role === 'tool-output' &&
        event.message.toolCallId === racedToolCallId
      ) {
        chunks.push(...projectAgentHostLiveEvent(lateToolInputEnd, blocks));
      }
    }
    const streamed = reduceChunks(chunks).message;
    const [message] = finalizeInterruptedToolParts([streamed!], 'chat_31RN18nUqDU3WBOn8v3Bn', 'success');

    expect(
      groupAssistantParts(message!.parts).flatMap((group) => (group.kind === 'aggregated' ? [group.summary] : [])),
    ).toEqual(['Changed your model', 'Checked that your model builds', 'Changed your model', 'Changed your model']);
  });
});
