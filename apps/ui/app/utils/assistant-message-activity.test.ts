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
  activityLineText,
  classifyActivityPart,
  countFailedActivity,
  describeActivity,
  findLastMeaningfulPartIndex,
  groupAssistantParts,
  parseMcpToolName,
  splitWorkingNarrative,
  toolIdWords,
} from '@taucad/chat-ui/utils/assistant-message-activity';
import {
  browseFailurePrefix,
  failedOutcomeOf,
  isPartlyReadBrowse,
  isUnreadBrowse,
} from '@taucad/chat-ui/utils/tool-outcome';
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

const partsOf = (groups: readonly ActivityGroup[]): Part[] =>
  groups.flatMap((group) => (group.kind === 'singleton' ? [group.part] : [...group.parts]));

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
      summary: 'Read files, ran commands',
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
    expect(groups[0]).toMatchObject({ summary: 'Read files, ran commands', partIndices: [0, 2] });
    expect(groups[2]).toMatchObject({ summary: 'Rendered models' });
  });

  it('uses the same semantic families for Tau-native and qualified ACP tools', () => {
    expect(activityFamily(tool('tool-arrange_workbench'))).toBe('edit');
    expect(activityFamily(dynamic({ nativeName: 'arrange_workbench' }))).toBe('edit');
    expect(activityFamily(tool('tool-install_packages'))).toBe('packages');
    expect(activityFamily(dynamic({ nativeName: 'install_packages' }))).toBe('packages');
    expect(activityFamily(tool('tool-history'))).toBe('history');
    expect(activityFamily(dynamic({ nativeName: 'history' }))).toBe('history');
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
    ).toBe('Rendered models, captured images, ran tests');
  });

  it('describes active and preliminary calls from their live contents', () => {
    expect(describeActivity([tool('tool-read_file', 'input-available'), dynamic({ kind: 'execute' })])).toBe(
      'Reading files, ran commands',
    );
    expect(describeActivity([dynamic({ nativeName: 'evaluate_model', preliminary: true })])).toBe('Rendering models');
  });

  it('counts a shell command that only explored under what it explored, not as a command', () => {
    const skills = '/Tau/acp-skills/6948/.agents/skills';
    const skillReads = dynamic({
      kind: 'execute',
      input: {
        command: `sed -n '1,240p' ${skills}/cad-openscad/SKILL.md && sed -n '1,280p' ${skills}/geospec-authoring/SKILL.md`,
      },
    });
    expect(describeActivity([skillReads])).toBe('Read skills');
    expect(describeActivity([dynamic({ kind: 'execute', input: { command: 'rg -n foo src | head' } })])).toBe(
      'Searched files',
    );
    expect(describeActivity([dynamic({ kind: 'execute', input: { command: 'git status' } })])).toBe('Ran commands');
    expect(
      describeActivity([dynamic({ kind: 'execute', input: { command: "sed -n '1,9p' a.ts && git status" } })]),
    ).toBe('Read files');
    expect(describeActivity([dynamic({ kind: 'execute', input: { command: 'git push' } })])).toBe('Ran commands');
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

  it('names the work, never how it went: a failed or denied call reads as the work it did, as in Claude', () => {
    expect(describeActivity([tool('tool-edit_file', 'approval-requested')])).toBe('File edits awaiting approval');
    expect(describeActivity([tool('tool-read_file'), tool('tool-read_file', 'output-error')])).toBe('Read files');
    expect(
      describeActivity([
        tool('tool-read_file', 'output-error'),
        tool('tool-read_file', 'output-error'),
        tool('tool-read_file', 'input-available'),
        tool('tool-shell'),
      ]),
    ).toBe('Reading files, ran commands');
    expect(describeActivity([tool('tool-shell'), tool('tool-shell', 'output-denied'), tool('tool-shell')])).toBe(
      'Ran commands',
    );
    expect(describeActivity([tool('tool-test_model', 'output-denied')])).toBe('Ran tests');
    expect(describeActivity([tool('tool-test_model', 'output-error')])).not.toMatch(/failed|denied/u);
  });

  it('names skills, history, packages and foreign MCP tools as their own work', () => {
    expect(describeActivity([tool('tool-use_skill')])).toBe('Read skills');
    expect(describeActivity([tool('tool-use_skill', 'input-available')])).toBe('Reading skills');
    expect(describeActivity([tool('tool-history')])).toBe('Read history');
    expect(describeActivity([tool('tool-history', 'input-available')])).toBe('Reading history');
    expect(describeActivity([tool('tool-install_packages')])).toBe('Installed packages');
    expect(describeActivity([tool('tool-install_packages', 'input-available')])).toBe('Installing packages');
    const claudeMcp = {
      ...dynamic({ toolName: 'mcp__linear__list_issues' }),
      toolMetadata: { tau: { nativeName: 'mcp__linear__list_issues', title: 'mcp__linear__list_issues' } },
    } as unknown as Part;
    const codexMcp = dynamic({ kind: 'execute', title: 'mcp.github.search_issues' });
    expect(activityFamily(claudeMcp)).toBe('mcp');
    expect(activityFamily(codexMcp)).toBe('mcp');
    expect(describeActivity([tool('tool-shell'), claudeMcp, codexMcp])).toBe(
      'Ran commands, called linear and github tools',
    );
    expect(describeActivity([{ ...codexMcp, state: 'input-available' } as unknown as Part])).toBe(
      'Calling github tools',
    );
    // Tau's own tools reached through Tau MCP keep their own families.
    expect(activityFamily(dynamic({ nativeName: 'read_file' }))).toBe('read');
  });

  it('reads a bare tool id as words under its tense, never as the id', () => {
    expect(describeActivity([dynamic({ toolName: 'request_print' })])).toBe('Ran request print');
    expect(describeActivity([dynamic({ toolName: 'request_print', state: 'input-available' })])).toBe(
      'Running request print',
    );
    expect(describeActivity([dynamic({ toolName: 'VendorThing', state: 'input-available' })])).toBe(
      'VendorThing — running',
    );
  });

  it('counts an MCP result that reports its own failure', () => {
    const failed = {
      ...dynamic({ kind: 'execute', title: 'mcp.github.create_issue' }),
      output: { result: { isError: true, content: [{ type: 'text', text: 'Bad credentials' }] } },
    } as unknown as Part;
    expect(describeActivity([failed])).toBe('Called github tools');
    expect(countFailedActivity([failed])).toBe(1);
    expect(groupAssistantParts([failed])[0]).toMatchObject({ summary: 'Called github tools', failures: 1 });
  });

  it('names the servers of an mcp family: one, two, never three or a name that is not plain words', () => {
    const mcp = (server: string, state = 'output-available'): Part =>
      ({
        ...dynamic({ toolName: `mcp__${server}__list`, state }),
        toolCallId: `mcp-${server}-${state}`,
        toolMetadata: { tau: { nativeName: `mcp__${server}__list` } },
      }) as unknown as Part;

    expect(describeActivity([mcp('linear'), mcp('linear')])).toBe('Called linear tools');
    expect(describeActivity([mcp('linear', 'input-available')])).toBe('Calling linear tools');
    expect(describeActivity([mcp('linear'), mcp('github'), mcp('linear')])).toBe('Called linear and github tools');
    expect(describeActivity([mcp('linear'), mcp('github'), mcp('figma')])).toBe('Called tools');
    expect(describeActivity([mcp('linear'), mcp('github'), mcp('figma', 'input-available')])).toBe('Calling tools');
    expect(describeActivity([mcp('a<b>c')])).toBe('Called tools');
    expect(describeActivity([mcp('a_very_long_server_name_indeed')])).toBe('Called tools');
    expect(describeActivity([mcp('linear', 'approval-requested')])).toBe('Tool calls awaiting approval');
  });

  it('keeps the one title of an other family, and counts the tools of one with several', () => {
    const other = (title: string, state = 'output-available'): Part =>
      ({ ...dynamic({ kind: 'other', title, state }), toolCallId: `${title}-${state}` }) as unknown as Part;

    expect(describeActivity([other('Inspect gimbal'), other('Inspect gimbal')])).toBe('Inspect gimbal');
    expect(describeActivity([other('Inspect gimbal'), other('Measure part'), other('Fit mount')])).toBe(
      'Used 3 other tools',
    );
    expect(describeActivity([other('Inspect gimbal'), other('Measure part', 'input-available')])).toBe(
      'Using other tools',
    );
    expect(describeActivity([tool('tool-read_file'), other('Inspect gimbal'), other('Measure part')])).toBe(
      'Read files, used 2 other tools',
    );
  });

  it('parses qualified MCP tool ids and reads tool ids as words', () => {
    expect(parseMcpToolName('mcp__linear__list_issues')).toEqual({ server: 'linear', tool: 'list_issues' });
    expect(parseMcpToolName('mcp__claude_ai_Linear__get_issue')).toEqual({
      server: 'claude_ai_Linear',
      tool: 'get_issue',
    });
    expect(parseMcpToolName('mcp.github.search_issues')).toEqual({ server: 'github', tool: 'search_issues' });
    expect(parseMcpToolName('mcp__linear')).toBeUndefined();
    expect(parseMcpToolName('mcp.github')).toBeUndefined();
    expect(parseMcpToolName('Read file')).toBeUndefined();
    expect(toolIdWords('list_issues')).toBe('list issues');
    expect(toolIdWords('read-text-file')).toBe('read text file');
    expect(toolIdWords('listIssues')).toBe('list issues');
  });

  it("tallies failed calls on a group's own line, never on the fold line", () => {
    const failedShell = {
      ...tool('tool-shell'),
      toolCallId: 'shell-failed',
      output: { status: 'completed', exitCode: 2, stdout: { text: '' }, stderr: { text: '' } },
    } as unknown as Part;
    const timedOut = {
      ...tool('tool-shell'),
      toolCallId: 'shell-timed-out',
      // oxlint-disable-next-line tau-lint/no-time-unit-suffix -- the shell tool's wire field.
      output: { status: 'timed-out', timeoutMs: 30_000 },
    } as unknown as Part;
    const stopped = {
      ...tool('tool-shell', 'output-error'),
      errorText: JSON.stringify({ errorCode: 'USER_INTERRUPTED', message: 'The person stopped the turn.' }),
    } as unknown as Part;
    const passed = {
      ...tool('tool-shell'),
      output: { status: 'completed', exitCode: 0, stdout: { text: '' }, stderr: { text: '' } },
    } as unknown as Part;
    const parts = [tool('tool-read_file', 'output-error'), passed, failedShell, timedOut, stopped, text('Done.')];

    const groups = groupAssistantParts(parts);

    expect(groups[0]).toMatchObject({ summary: 'Read files, ran commands', failures: 3 });
    expect(splitWorkingNarrative(groups)).toMatchObject({ summary: 'Read files, ran commands', failures: 3 });
    expect(countFailedActivity([passed, tool('tool-shell', 'output-denied')])).toBe(0);
    expect(activityLineText('Read files, ran commands', 3)).toBe('Read files, ran commands · 3 failed');
    expect(activityLineText('Ran commands', 0)).toBe('Ran commands');
    expect(activityLineText('Ran commands', 1240)).toBe('Ran commands · 1,240 failed');
  });

  it('folds to the sum of its group lines’ counts', () => {
    const failedRead = { ...tool('tool-read_file', 'output-error'), toolCallId: 'read-failed' } as unknown as Part;
    const failedRender = {
      ...tool('tool-evaluate_model'),
      toolCallId: 'render-failed',
      output: { status: 'error' },
    } as unknown as Part;
    const groups = groupAssistantParts([failedRead, text('Trying again.'), failedRender, text('Done.')]);

    expect(groups.flatMap((group) => (group.kind === 'aggregated' ? [group.failures] : []))).toEqual([1, 1]);
    expect(splitWorkingNarrative(groups)?.failures).toBe(2);
  });

  it('counts a model evaluation whose verdict is error, never a ready or preliminary one', () => {
    const evaluation = (status: string, preliminary = false): Part =>
      ({
        ...tool('tool-evaluate_model'),
        toolCallId: `evaluate-${status}-${String(preliminary)}`,
        ...(preliminary ? { preliminary } : {}),
        output: { status },
      }) as unknown as Part;

    expect(countFailedActivity([evaluation('error'), evaluation('ready')])).toBe(1);
    expect(countFailedActivity([evaluation('ready'), evaluation('error', true)])).toBe(0);
    expect(describeActivity([evaluation('error')])).toBe('Rendered models');
  });

  it('keeps a failed task-list update as its failed step', () => {
    const failed = tool('tool-update_todos', 'output-error');
    const groups = groupAssistantParts([tool('tool-read_file'), failed, tool('tool-update_todos')]);

    expect(groups).toHaveLength(1);
    expect(groups[0]?.kind === 'aggregated' && groups[0].parts).toHaveLength(2);
    expect(groups[0]?.kind === 'aggregated' && groups[0].parts[1]).toBe(failed);
    expect(groups[0]).toMatchObject({ summary: 'Read files, updated tasks', failures: 1 });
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
      summary: 'Read files, ran commands',
    });
    expect(groups[0]?.kind === 'aggregated' && groups[0].parts).toHaveLength(2);
    expect(describeActivity([tool('tool-update_todos', 'input-available')])).toBe('Updating tasks');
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

  it('classifies an export as work in the export family, native or through Tau MCP', () => {
    const exports = [
      tool('tool-export_model'),
      dynamic({ nativeName: 'export_model' }),
      dynamic({ nativeName: 'export_geometry' }),
    ];

    expect(exports.map((part) => classifyActivityPart(part))).toEqual(['research', 'research', 'research']);
    expect(exports.map((part) => activityFamily(part))).toEqual(['export', 'export', 'export']);
  });

  it('stands a hand-over on its own, native or through Tau MCP, without promoting a foreign lookalike', () => {
    const handOvers = [tool('tool-send_files'), dynamic({ nativeName: 'send_files' })];

    expect(handOvers.map((part) => classifyActivityPart(part))).toEqual(['write', 'write']);
    expect(handOvers.map((part) => activityFamily(part))).toEqual(['other', 'other']);
    expect(classifyActivityPart(dynamic({ toolName: 'send_files', kind: 'other' }))).toBe('research');
  });

  it.each([
    ['active', 'Exporting models'],
    ['approval', 'Model exports awaiting approval'],
    ['completed', 'Exported models'],
  ])('names the export family %s', (state, label) => {
    const partState = { active: 'input-available', approval: 'approval-requested', completed: 'output-available' }[
      state
    ]!;
    expect(describeActivity([tool('tool-export_model', partState)])).toBe(label);
    expect(describeActivity([tool('tool-read_file'), dynamic({ nativeName: 'export_model', state: partState })])).toBe(
      `Read files, ${label.charAt(0).toLowerCase()}${label.slice(1)}`,
    );
  });

  describe('an export folds wherever it stands (file delivery blueprint R5)', () => {
    const exportPart = (state: string, file: { name: string; mimeType: string }): Part =>
      ({
        type: 'tool-export_model',
        toolCallId: `export-${state}-${file.name}`,
        state,
        input: { targetFile: 'models/bracket.ts', to: file.name.slice(file.name.lastIndexOf('.') + 1) },
        ...(state === 'output-available'
          ? {
              output: {
                to: 'stl',
                exportId: 'stl',
                files: [{ ...file, artifactPath: `.tau/artifacts/${file.name}`, byteLength: 4 }],
              },
            }
          : state === 'output-error'
            ? { errorText: 'No kernel.' }
            : {}),
      }) as unknown as Part;
    const handOver = tool('tool-send_files');
    const binary = { name: 'bracket.stl', mimeType: 'model/stl' };
    const textFile = { name: 'netlist.txt', mimeType: 'text/plain' };
    const cases = ['input-streaming', 'input-available', 'output-available', 'output-error'].flatMap((state) =>
      [binary, textFile].flatMap((file) =>
        [false, true].map((handedOver) => ({ state, file: file.name, handedOver, exported: exportPart(state, file) })),
      ),
    );

    it.each(cases)('$state, $file, handed over: $handedOver', ({ handedOver, exported }) => {
      const parts = [text('Exporting.'), tool('tool-read_file'), exported, ...(handedOver ? [handOver] : [])];

      for (const messageParts of [parts, [...parts, text('Here it is.')]]) {
        const groups = groupAssistantParts(messageParts);
        const exportGroup = groups.find((group) => group.kind === 'aggregated' && group.parts.includes(exported));

        expect(exportGroup).toMatchObject({ kind: 'aggregated', category: 'research', families: ['read', 'export'] });
        expect(groups.filter((group) => group.kind === 'singleton').map((group) => group.part)).toEqual(
          messageParts.filter((part) => part.type === 'text' || part === handOver),
        );
      }
    });

    it('keeps a settled turn’s export in its narrative and its hand-over in the answer', () => {
      const exported = exportPart('output-available', binary);
      const parts = [text('Exporting.'), exported, handOver];
      const split = splitWorkingNarrative(groupAssistantParts(parts));

      expect(split?.summary).toBe('Exported models');
      expect(partsOf(split!.narrative)).toEqual([parts[0], exported]);
      expect(partsOf(split!.answer)).toEqual([handOver]);
      expect(split?.kept).toEqual([]);
    });

    it('draws an export that is a turn’s only step as a group of one row', () => {
      const exported = exportPart('output-available', binary);
      const groups = groupAssistantParts([exported]);

      expect(groups).toEqual([
        expect.objectContaining({
          kind: 'aggregated',
          category: 'research',
          parts: [exported],
          summary: 'Exported models',
          families: ['export'],
        }),
      ]);
    });

    it('does not move a row when the export settles', () => {
      const live = exportPart('input-available', binary);
      const settled = exportPart('output-available', binary);
      const shape = (parts: readonly Part[]): string[] =>
        groupAssistantParts(parts).map(
          (group) =>
            `${group.kind}:${group.kind === 'aggregated' ? group.partIndices.join(',') : String(group.partIndex)}`,
        );

      expect(shape([tool('tool-read_file'), settled, text('Done.')])).toEqual(
        shape([tool('tool-read_file'), live, text('Done.')]),
      );
    });

    it('renders a transcript recorded before the hand-over existed by the same rules (R17)', () => {
      /* As stored before `send_files`: an export with its full output and no render, then the answer. */
      const recorded = {
        type: 'tool-export_model',
        toolCallId: 'call_export_bracket',
        state: 'output-available',
        input: { targetFile: 'models/bracket.ts', to: 'stl' },
        output: {
          to: 'stl',
          exportId: 'stl',
          files: [
            {
              name: 'bracket.stl',
              artifactPath: '.tau/artifacts/call_export_bracket/bracket.stl',
              mimeType: 'model/stl',
              byteLength: 2048,
            },
          ],
          validation: { watertight: true },
          warnings: [],
        },
      } as unknown as Part;
      const parts = [stepStart(), recorded, text('The bracket is exported as STL.')];
      const split = splitWorkingNarrative(groupAssistantParts(parts));

      expect(classifyActivityPart(recorded)).toBe(classifyActivityPart(exportPart('output-available', binary)));
      expect(split?.summary).toBe('Exported models');
      expect(partsOf(split!.narrative)).toEqual([recorded]);
      expect(partsOf(split!.answer)).toEqual([parts[2]]);
    });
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

describe('failedOutcomeOf: a step counts as failed exactly when its row draws the error tone', () => {
  const settled = (type: string, output: unknown, input: unknown = {}): Part =>
    ({ type, toolCallId: `${type}-settled`, state: 'output-available', input, output }) as unknown as Part;
  const errored = (errorText: string): Part =>
    ({ ...tool('tool-read_file', 'output-error'), errorText }) as unknown as Part;
  const page = (content: string): { url: string; content: string } => ({ url: 'https://example.com', content });
  const unread = page(`${browseFailurePrefix} HTTP 404 Not Found.`);
  const read = page('# Example\nText.');

  it.each([
    ['a tool error', errored(JSON.stringify({ errorCode: 'FILE_NOT_FOUND', message: 'File not found' })), true],
    ['plain error text', errored('exit 1'), true],
    ['a stop by the person', errored(JSON.stringify({ errorCode: 'USER_INTERRUPTED', message: 'Stopped.' })), false],
    ['a cancelled call', errored(JSON.stringify({ status: 'cancelled' })), false],
    [
      'a call interrupted with its host',
      errored(JSON.stringify({ status: 'interrupted', errorCode: 'CLIENT_DISCONNECTED', message: 'Host stopped.' })),
      false,
    ],
    ['an error verdict', settled('tool-evaluate_model', { status: 'error' }), true],
    ['a ready verdict', settled('tool-evaluate_model', { status: 'ready' }), false],
    ['a command that exited 2', settled('tool-shell', { status: 'completed', exitCode: 2 }), true],
    ['a command that exited 0', settled('tool-shell', { status: 'completed', exitCode: 0 }), false],
    ['a command that timed out', settled('tool-shell', { status: 'timed-out' }), true],
    ['a signalled command', settled('tool-shell', { status: 'signalled' }), true],
    ['a command that never started', settled('tool-shell', { status: 'not-started' }), true],
    [
      'an ACP command that exited 1',
      // eslint-disable-next-line @typescript-eslint/naming-convention -- the exec tool's wire output key.
      { ...dynamic({ kind: 'execute' }), output: { exit_code: 1 } } as unknown as Part,
      true,
    ],
    [
      'an MCP result that says isError',
      { ...dynamic(), output: { result: { isError: true } } } as unknown as Part,
      true,
    ],
    ['an MCP error beside its result', { ...dynamic(), output: { error: 'Bad credentials' } } as unknown as Part, true],
    [
      'a test run with a failed requirement',
      settled('tool-test_model', { passes: [], failures: [{ id: 'r1', status: 'failed' }], passed: 2, total: 3 }),
      true,
    ],
    [
      'a test run that is only undecided',
      settled('tool-test_model', { passes: [], failures: [{ id: 'r1', status: 'inconclusive' }], passed: 2, total: 3 }),
      false,
    ],
    ['a browse where no page loaded', settled('tool-web_browser', [unread, unread]), true],
    ['a browse that read some pages', settled('tool-web_browser', [read, unread]), false],
    [
      'a refused add',
      settled(
        'tool-install_packages',
        { issues: [{ code: 'no-matching-version' }], manifestChanged: false, packages: [] },
        { add: { 'left-pad': '^9' } },
      ),
      true,
    ],
    [
      'an add that only skipped a script',
      settled(
        'tool-install_packages',
        { issues: [{ code: 'install-script-skipped' }], manifestChanged: true, packages: [{ name: 'a' }] },
        { add: { a: '^1' } },
      ),
      false,
    ],
    [
      'a refused install that locked nothing',
      settled('tool-install_packages', { issues: [{ code: 'lock-invalid' }], packages: [] }),
      true,
    ],
    [
      'a rejected parameter change',
      settled('tool-apply_parameter_operation', { outcome: { status: 'rejected' } }),
      true,
    ],
    [
      'a parameter change known not applied',
      settled('tool-apply_parameter_operation', { outcome: { status: 'known-not-applied-failure' } }),
      true,
    ],
    [
      'an indeterminate parameter change',
      settled('tool-apply_parameter_operation', { outcome: { status: 'indeterminate' } }),
      false,
    ],
    [
      'an unresolved parameter read with an error',
      settled('tool-get_parameters', { status: 'unresolved', diagnostics: [{ severity: 'error' }] }),
      true,
    ],
    [
      'an unresolved parameter read with only warnings',
      settled('tool-get_parameters', { status: 'unresolved', diagnostics: [{ severity: 'warning' }] }),
      false,
    ],
    ['a rejected job', settled('tool-request_job', { job: { state: 'rejected' } }), true],
    ['a failed job', settled('tool-request_job', { job: { state: 'failed' } }), true],
    ['an unconfirmed job', settled('tool-request_job', { job: { state: 'unknown' } }), false],
    ['a refused program', settled('tool-check_job', { status: 'refused' }), true],
    ['a rejected machine action', settled('tool-machine_action', { status: 'rejected' }), true],
    ['a refused machine action', settled('tool-machine_action', { status: 'refused' }), false],
    ['a rejected stop', settled('tool-stop_machine', { status: 'rejected' }), true],
    [
      'a test run reached through Tau MCP',
      {
        ...dynamic({ nativeName: 'test_model' }),
        output: { passes: [], failures: [{ id: 'r1', status: 'failed' }], passed: 0, total: 1 },
      } as unknown as Part,
      true,
    ],
    ['a running call', tool('tool-shell', 'input-available'), false],
    ['a denied call', tool('tool-shell', 'output-denied'), false],
    [
      'a preliminary error verdict',
      { ...settled('tool-evaluate_model', { status: 'error' }), preliminary: true } as unknown as Part,
      false,
    ],
  ])('%s → %s', (_name, part, isFailed) => {
    expect(failedOutcomeOf(part)).toBe(isFailed);
    expect(countFailedActivity([part])).toBe(isFailed ? 1 : 0);
  });

  it('tells a partly read browse from an unread one', () => {
    expect(isUnreadBrowse([unread])).toBe(true);
    expect(isPartlyReadBrowse([unread])).toBe(false);
    expect(isPartlyReadBrowse([read, unread])).toBe(true);
    expect(isUnreadBrowse([])).toBe(false);
    expect(isUnreadBrowse('not pages')).toBe(false);
  });
});

describe('a finished turn split at its last tool call', () => {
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

    expect(split?.summary).toBe('Read files, ran commands');
    expect(partsOf(split!.narrative)).toEqual(parts.slice(0, 4));
    expect(split?.kept).toEqual([]);
    expect(partsOf(split!.answer)).toEqual(parts.slice(4));
  });

  it('keeps a hand-over, a decision and an attachment in view, in their order, below the fold', () => {
    const handOver = tool('tool-send_files');
    const question = tool('tool-ask_questions');
    const file: Part = { type: 'file', mediaType: 'image/png', url: 'blob:x' };
    const parts = [
      text('Exporting.'),
      handOver,
      tool('tool-read_file'),
      question,
      file,
      tool('tool-read_file'),
      text('Done.'),
    ];
    const split = splitWorkingNarrative(groupAssistantParts(parts));

    expect(partsOf(split!.kept)).toEqual([handOver, question, file]);
    expect(partsOf(split!.narrative)).toEqual([parts[0], parts[2], parts[5]]);
  });

  it.each([
    ['no tool call', [text('Just an answer.')]],
    ['one thought and nothing else before the answer', [reasoning('Plan'), text('Answer')]],
  ])('leaves a turn with %s alone', (_label, parts) => {
    expect(splitWorkingNarrative(groupAssistantParts(parts))).toBeUndefined();
  });

  it('names a failed call as the work it did, in the order the work ran, with no tally', () => {
    const parts = [tool('tool-read_file'), tool('tool-edit_file'), tool('tool-shell', 'output-error'), text('Done.')];

    const split = splitWorkingNarrative(groupAssistantParts(parts));

    expect(split?.summary).toBe('Read files, edited files, ran commands');
    expect(split).not.toHaveProperty('shortfall');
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

  it("keeps an interrupted turn's only words in view above the fold line, ahead of the work they opened", () => {
    const opening = text('I’ll replace the joint with one smooth curve.');
    const parts = [reasoning('Plan'), opening, tool('tool-read_file'), tool('tool-shell', 'output-error')];
    const split = splitWorkingNarrative(groupAssistantParts(parts), { stopped: true });

    expect(partsOf(split!.leading)).toEqual([opening]);
    expect(partsOf(split!.narrative)).toEqual([parts[0], parts[2], parts[3]]);
    expect(split?.answer).toEqual([]);
  });

  it("keeps an interrupted turn's later words as its answer, below the fold line", () => {
    const parts = [text('Trying.'), tool('tool-read_file'), text('Now the tests.'), tool('tool-shell')];
    const split = splitWorkingNarrative(groupAssistantParts(parts), { stopped: true });

    expect(split?.leading).toEqual([]);
    expect(partsOf(split!.narrative)).toEqual([parts[0], parts[1], parts[3]]);
    expect(partsOf(split!.answer)).toEqual([parts[2]]);
  });

  it('reads a call the turn ended without settling as done, not still running', () => {
    const parts = [tool('tool-read_file'), tool('tool-shell', 'input-available'), text('Steered elsewhere.')];

    expect(splitWorkingNarrative(groupAssistantParts(parts))?.summary).toBe('Read files, ran commands');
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
 * bare "File edits failed" over four `create_file`/`evaluate_model` rounds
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
    return finalizeInterruptedToolParts(
      [...derived],
      { routeKey: 'wc_ledgercopy', chatId: 'chat_31RN18nUqDU3WBOn8v3Bn' },
      'success',
    );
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
      ['Edited files', 'Rendered models'],
      ['Edited files', 'Rendered models', 'Edited files', 'Edited files'],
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
    const [message] = finalizeInterruptedToolParts(
      [streamed!],
      { routeKey: 'wc_ledgercopy', chatId: 'chat_31RN18nUqDU3WBOn8v3Bn' },
      'success',
    );

    expect(
      groupAssistantParts(message!.parts).flatMap((group) => (group.kind === 'aggregated' ? [group.summary] : [])),
    ).toEqual(['Edited files', 'Rendered models', 'Edited files', 'Edited files']);
  });
});
