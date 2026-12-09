/**
 * Order-preserving assistant activity grouping and semantic tool summaries.
 *
 * Adjacent reasoning parts form one reasoning disclosure. Adjacent tool parts
 * form one activity disclosure. Text, visible data, and exported artifacts
 * remain standalone chronological barriers.
 */

import type { MyMessagePart } from '@taucad/chat';
import { isUnreadableToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { parseToolErrorEnvelope } from '@taucad/chat/utils';
import { isRecord } from '@taucad/utils/schema';
import { agentApprovalToolName } from '#services/agent-host-event-projection.js';
import { summarizeExternalCall } from '#utils/external-call-summary.js';
import { agentToolName } from '#utils/agent-tool-name.js';
import { isQuestionTool } from '#utils/question-tool.js';
import { isTaskListPart } from '#utils/task-list-source.js';

export type ActivityCategory = 'text' | 'reasoning' | 'research' | 'write' | 'data' | 'skip';

export type ActivityFamily =
  | 'skill'
  | 'read'
  | 'search'
  | 'web-search'
  | 'web-read'
  | 'execute'
  | 'edit'
  | 'parameter-read'
  | 'parameter-edit'
  | 'render'
  | 'screenshot'
  | 'test'
  | 'history'
  | 'packages'
  | 'mcp'
  | 'plan'
  | 'other';

type ActivityState = 'active' | 'approval' | 'completed' | 'denied' | 'error';

export type SingletonGroup = {
  readonly kind: 'singleton';
  readonly part: MyMessagePart;
  readonly partIndex: number;
  readonly category: ActivityCategory;
};

export type AggregatedGroup = {
  readonly kind: 'aggregated';
  readonly category: 'reasoning' | 'research';
  readonly parts: readonly MyMessagePart[];
  readonly partIndices: readonly number[];
  readonly summary: string;
  readonly families: readonly ActivityFamily[];
};

export type ActivityGroup = SingletonGroup | AggregatedGroup;

const staticFamilies = new Map<string, ActivityFamily>([
  ['tool-use_skill', 'skill'],
  ['tool-read_file', 'read'],
  ['tool-list_directory', 'read'],
  ['tool-get_parameters', 'parameter-read'],
  ['tool-history', 'history'],
  ['tool-grep', 'search'],
  ['tool-glob_search', 'search'],
  ['tool-web_search', 'web-search'],
  ['tool-web_browser', 'web-read'],
  ['tool-edit_file', 'edit'],
  ['tool-create_file', 'edit'],
  ['tool-delete_file', 'edit'],
  ['tool-apply_parameter_operation', 'parameter-edit'],
  ['tool-arrange_workbench', 'edit'],
  ['tool-install_packages', 'packages'],
  ['tool-evaluate_model', 'render'],
  // Durable pre-migration turns remain readable; these names are display-only, never tool registrations.
  ['tool-get_kernel_result', 'render'],
  ['tool-screenshot', 'screenshot'],
  ['tool-test_model', 'test'],
  ['tool-shell', 'execute'],
  // The chat's latest task-list update stands on its own as the task card and a superseded one is not drawn
  // (`groupAssistantParts`); the family still names an update in a cue or a summary built from the parts directly.
  ['tool-update_todos', 'plan'],
]);

const nativeFamilies = new Map<string, ActivityFamily>([
  ['arrange_workbench', 'edit'],
  ['use_skill', 'skill'],
  ['read_file', 'read'],
  ['list_directory', 'read'],
  ['get_parameters', 'parameter-read'],
  ['history', 'history'],
  ['grep', 'search'],
  ['glob_search', 'search'],
  ['web_search', 'web-search'],
  ['web_browser', 'web-read'],
  ['edit_file', 'edit'],
  ['create_file', 'edit'],
  ['delete_file', 'edit'],
  ['apply_parameter_operation', 'parameter-edit'],
  ['install_packages', 'packages'],
  ['evaluate_model', 'render'],
  ['get_kernel_result', 'render'],
  ['screenshot', 'screenshot'],
  ['test_model', 'test'],
  ['shell', 'execute'],
  ['update_todos', 'plan'],
]);

const externalFamilies = new Map<string, ActivityFamily>([
  ['read', 'read'],
  ['search', 'search'],
  ['fetch', 'web-read'],
  ['execute', 'execute'],
  ['edit', 'edit'],
  ['delete', 'edit'],
  ['move', 'edit'],
  ['think', 'other'],
]);

/** What a summary says of a family: under way, waiting on approval, or done. A call that failed or was denied reads as
 * done, as Claude's lines do: the line names the work, and the row and its detail say how each call went. */
type SummaryState = 'active' | 'approval' | 'completed';

const familyLabels: Record<Exclude<ActivityFamily, 'other'>, Record<SummaryState, string>> = {
  skill: {
    active: 'Reading skills',
    approval: 'Skill reads awaiting approval',
    completed: 'Read skills',
  },
  read: {
    active: 'Reading files',
    approval: 'File reads awaiting approval',
    completed: 'Read files',
  },
  search: {
    active: 'Searching files',
    approval: 'File search awaiting approval',
    completed: 'Searched files',
  },
  'web-search': {
    active: 'Searching the web',
    approval: 'Web search awaiting approval',
    completed: 'Searched the web',
  },
  'web-read': {
    active: 'Reading web pages',
    approval: 'Web reads awaiting approval',
    completed: 'Read web pages',
  },
  execute: {
    active: 'Running commands',
    approval: 'Commands awaiting approval',
    completed: 'Ran commands',
  },
  edit: {
    active: 'Editing files',
    approval: 'File edits awaiting approval',
    completed: 'Edited files',
  },
  'parameter-read': {
    active: 'Reading parameters',
    approval: 'Parameter reads awaiting approval',
    completed: 'Read parameters',
  },
  'parameter-edit': {
    active: 'Changing parameters',
    approval: 'Parameter changes awaiting approval',
    completed: 'Changed parameters',
  },
  render: {
    active: 'Rendering models',
    approval: 'Model rendering awaiting approval',
    completed: 'Rendered models',
  },
  screenshot: {
    active: 'Capturing images',
    approval: 'Image capture awaiting approval',
    completed: 'Captured images',
  },
  test: {
    active: 'Running tests',
    approval: 'Tests awaiting approval',
    completed: 'Ran tests',
  },
  history: {
    active: 'Reading history',
    approval: 'History read awaiting approval',
    completed: 'Read history',
  },
  packages: {
    active: 'Installing packages',
    approval: 'Package installs awaiting approval',
    completed: 'Installed packages',
  },
  mcp: {
    active: 'Calling tools',
    approval: 'Tool calls awaiting approval',
    completed: 'Called tools',
  },
  plan: {
    active: 'Updating tasks',
    approval: 'Task update awaiting approval',
    completed: 'Updated tasks',
  },
};

const tauFacts = (part: MyMessagePart): Record<string, unknown> | undefined =>
  part.type === 'dynamic-tool' && isRecord(part.toolMetadata?.['tau']) ? part.toolMetadata['tau'] : undefined;

/** ACP tool kind carried by a dynamic tool part. */
export const externalToolKind = (part: MyMessagePart): string | undefined => {
  const kind = tauFacts(part)?.['kind'];
  return typeof kind === 'string' ? kind : undefined;
};

/** The title and located paths an external call reported. */
const externalCallFacts = (part: MyMessagePart): { title: string | undefined; locations: string[] } => {
  const facts = tauFacts(part);
  const title = facts?.['title'];
  const locations = Array.isArray(facts?.['locations']) ? facts['locations'] : [];
  return {
    title: typeof title === 'string' ? title : undefined,
    locations: locations.flatMap((location: unknown) =>
      isRecord(location) && typeof location['path'] === 'string' ? [location['path']] : [],
    ),
  };
};

/** The summary an external call renders under, when Tau can name it. */
const externalSummary = (part: MyMessagePart) =>
  part.type === 'dynamic-tool'
    ? summarizeExternalCall({ ...externalCallFacts(part), kind: externalToolKind(part), input: part.input })
    : undefined;

const tauMcpToolName = (part: MyMessagePart): string | undefined => {
  const tau = tauFacts(part);
  const nativeName = tau?.['nativeName'];
  return tau?.['presentation'] === 'tau-mcp' && typeof nativeName === 'string' ? nativeName : undefined;
};

/** A foreign MCP tool, named by the server that serves it and the tool's own id. */
export type McpToolName = {
  /** The MCP server's configured name, such as `linear`. */
  readonly server: string;
  /** The tool's id on that server, such as `list_issues`. */
  readonly tool: string;
};

/**
 * Read a qualified MCP tool id: Claude's `mcp__<server>__<tool>` or Codex's `mcp.<server>.<tool>` title.
 *
 * Only `startsWith` and `split` run over the agent-authored id, never a regular expression.
 *
 * @param name - A tool id or title.
 * @returns The server and tool, or `undefined` for anything else.
 */
export const parseMcpToolName = (name: string | undefined): McpToolName | undefined => {
  if (name === undefined) {
    return undefined;
  }
  const trimmed = name.trim();
  if (trimmed.startsWith('mcp__')) {
    const [, server = '', ...tool] = trimmed.split('__');
    const toolId = tool.join('__');
    return server === '' || toolId === '' ? undefined : { server, tool: toolId };
  }
  if (trimmed.startsWith('mcp.') && !trimmed.includes(' ')) {
    const rest = trimmed.slice('mcp.'.length);
    const dot = rest.indexOf('.');
    return dot <= 0 || dot === rest.length - 1 ? undefined : { server: rest.slice(0, dot), tool: rest.slice(dot + 1) };
  }
  return undefined;
};

/**
 * A tool id in words: `list_issues`, `list-issues` and `listIssues` all read "list issues".
 *
 * @param name - A tool name.
 * @returns The id in lower-case words.
 */
export const toolIdWords = (name: string): string =>
  name
    .replaceAll(/([a-z\d])([A-Z])/gu, '$1 $2')
    .replaceAll(/[_\-.\s]+/gu, ' ')
    .trim()
    .toLowerCase();

/**
 * The foreign MCP tool an external call ran, from its native name, its tool name or its title.
 *
 * Tau's own tools reached through Tau MCP are not foreign: they keep their own families.
 *
 * @param part - Any assistant message part.
 * @returns The server and tool, or `undefined` when the part is not a foreign MCP call.
 */
export const externalMcpTool = (part: MyMessagePart): McpToolName | undefined => {
  if (part.type !== 'dynamic-tool' || tauMcpToolName(part) !== undefined) {
    return undefined;
  }
  const facts = tauFacts(part);
  const nativeName = typeof facts?.['nativeName'] === 'string' ? facts['nativeName'] : undefined;
  const title = typeof facts?.['title'] === 'string' ? facts['title'] : undefined;
  return parseMcpToolName(nativeName) ?? parseMcpToolName(part.toolName) ?? parseMcpToolName(title);
};

/** Map a tool part to the visible semantic family shared by native and ACP agents. */
export const activityFamily = (part: MyMessagePart): ActivityFamily => {
  const staticFamily = staticFamilies.get(part.type);
  if (staticFamily) {
    return staticFamily;
  }
  const nativeName = tauMcpToolName(part);
  if (nativeName) {
    return nativeFamilies.get(nativeName) ?? 'other';
  }
  if (externalMcpTool(part) !== undefined) {
    return 'mcp';
  }
  const kind = externalToolKind(part);
  return externalSummary(part)?.family ?? externalFamilies.get(kind ?? '') ?? 'other';
};

/** Classify one message part without reordering it. */
export const classifyActivityPart = (part: MyMessagePart): ActivityCategory => {
  if (part.type === 'text') {
    return part.text.trim() === '' ? 'skip' : 'text';
  }
  if (part.type === 'reasoning') {
    return part.text.trim() === '' ? 'skip' : 'reasoning';
  }
  if (part.type === 'dynamic-tool') {
    if (part.toolName === agentApprovalToolName) {
      return part.state === 'output-available' ? 'data' : 'skip';
    }
    const nativeName = tauMcpToolName(part);
    /* A question is a decision, never folded into routine activity (agent questions blueprint D7). */
    if (isQuestionTool(nativeName ?? agentToolName(part))) {
      return 'data';
    }
    return nativeName === 'export_model' || nativeName === 'export_geometry' || nativeName === 'arrange_workbench'
      ? 'write'
      : 'research';
  }
  if (part.type === 'tool-export_model' || part.type === 'tool-arrange_workbench') {
    return 'write';
  }
  if (staticFamilies.has(part.type)) {
    return 'research';
  }
  if (['step-start', 'data-usage', 'data-context-usage'].includes(part.type)) {
    return 'skip';
  }
  /* A session record without a plan draws nothing, so it must not split the activity around it. */
  if (part.type === 'data-acp-session' && part.data.plan === undefined) {
    return 'skip';
  }
  if (part.type === 'file' || part.type === 'source-url' || part.type === 'source-document') {
    return 'text';
  }
  return 'data';
};

const partState = (part: MyMessagePart): ActivityState => {
  const rawState: unknown = Reflect.get(part, 'state');
  const state = typeof rawState === 'string' ? rawState : undefined;
  if (
    Reflect.get(part, 'preliminary') === true ||
    state === 'input-streaming' ||
    state === 'input-available' ||
    state === 'approval-responded'
  ) {
    return 'active';
  }
  if (state === 'approval-requested') {
    return 'approval';
  }
  if (state === 'output-error') {
    return 'error';
  }
  if (state === 'output-denied') {
    return 'denied';
  }
  return 'completed';
};

/**
 * Whether a part is still running: receiving input, executing, reporting
 * progress, or resuming after an answered approval. The activity summary's verb
 * and a collapsed group's spinner both read this one test.
 */
export const isActivityPartActive = (part: MyMessagePart): boolean => partState(part) === 'active';

/** A bare snake_case tool id, which the card reads as words under "Ran": `request_print` reads "Ran request print". */
const isPlainToolId = (name: string): boolean => /^[a-z][a-z\d]*(?:_[a-z\d]+)+$/u.test(name);

/** A call's own phrase, and whether that phrase already says it is under way. */
const displayTitle = (
  part: MyMessagePart,
  isActive: boolean,
): { readonly text: string; readonly hasTense: boolean } => {
  if (part.type !== 'dynamic-tool') {
    return { text: 'Tool call', hasTense: false };
  }
  /* The card's own phrase, so "Interact with subagent x" reads "Messaged subagent x" in both. */
  const summary = externalSummary(part);
  if (summary !== undefined) {
    return {
      text: `${isActive ? summary.activeVerb : summary.verb} ${isActive ? summary.activeDetail : summary.detail}`.trim(),
      hasTense: true,
    };
  }
  const title = tauFacts(part)?.['title'];
  if (typeof title === 'string' && title.trim() !== '') {
    return { text: title.trim(), hasTense: false };
  }
  return isPlainToolId(part.toolName)
    ? { text: `${isActive ? 'Running' : 'Ran'} ${toolIdWords(part.toolName)}`, hasTense: true }
    : { text: part.toolName, hasTense: false };
};

/** Shell endings that are the command failing, not the person stopping it. */
const failedShellStatuses: ReadonlySet<unknown> = new Set(['timed-out', 'signalled', 'not-started']);

/** Whether a command's result, as the shell or an external agent reported it, says it failed. */
const isFailedCommandResult = (output: unknown): boolean => {
  if (!isRecord(output)) {
    return false;
  }
  if (typeof output['exit_code'] === 'number') {
    return output['exit_code'] !== 0;
  }
  if (output['status'] === 'completed') {
    return typeof output['exitCode'] === 'number' && output['exitCode'] !== 0;
  }
  return failedShellStatuses.has(output['status']);
};

const parsedJson = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** Whether an errored call failed, rather than being stopped or cancelled by the person. */
const isFailedErrorText = (errorText: unknown): boolean => {
  if (typeof errorText !== 'string') {
    return true;
  }
  if (parseToolErrorEnvelope(errorText)?.errorCode === 'USER_INTERRUPTED') {
    return false;
  }
  const parsed = parsedJson(errorText);
  return !(isRecord(parsed) && (parsed['status'] === 'cancelled' || parsed['status'] === 'interrupted'));
};

/**
 * Whether a call failed: it reported an error, or the command it ran exited non-zero, timed out or never started. A
 * call the person stopped or refused did not fail.
 *
 * @param part - Any assistant message part.
 * @returns True for a failed call.
 */
export const isFailedActivityPart = (part: MyMessagePart): boolean => {
  const state: unknown = Reflect.get(part, 'state');
  if (state === 'output-error') {
    return isFailedErrorText(Reflect.get(part, 'errorText'));
  }
  if (state !== 'output-available' || Reflect.get(part, 'preliminary') === true) {
    return false;
  }
  const output: unknown = Reflect.get(part, 'output');
  /* A model that did not render, or whose body is invalid, settles with its own `error` verdict. */
  if (part.type === 'tool-evaluate_model') {
    return isRecord(output) && output['status'] === 'error';
  }
  /* An MCP server reports its own failure inside a result: `isError`, or codex-acp's `error` beside it. */
  const result = isRecord(output) && isRecord(output['result']) ? output['result'] : output;
  if (
    part.type === 'dynamic-tool' &&
    ((isRecord(result) && result['isError'] === true) || (isRecord(output) && typeof output['error'] === 'string'))
  ) {
    return true;
  }
  const isCommand =
    part.type === 'tool-shell' || (part.type === 'dynamic-tool' && externalToolKind(part) === 'execute');
  return isCommand && isFailedCommandResult(output);
};

const familyState = (parts: readonly MyMessagePart[]): SummaryState => {
  const states = new Set(parts.map((part) => partState(part)));
  return states.has('approval') ? 'approval' : states.has('active') ? 'active' : 'completed';
};

const lowerInitial = (value: string): string => `${value.charAt(0).toLowerCase()}${value.slice(1)}`;

/**
 * Describe every live family represented by an adjacent tool group, in the order each first ran.
 *
 * A failed or denied call reads as the work it did: the line names the work, as Claude's do. A group's own line
 * (`countFailures`) then tallies the calls that failed, so a failure inside a folded group is never hidden.
 *
 * @param parts - The group's tool parts.
 * @param options - `settled` reads a call the turn ended without settling (a steered segment's) as done, never as
 *   still running or awaiting approval; `countFailures` adds "· 2 failed" when calls failed.
 * @returns The summary, such as "Read files, ran commands".
 */
export const describeActivity = (
  parts: readonly MyMessagePart[],
  options: { readonly settled?: boolean; readonly countFailures?: boolean } = {},
): string => {
  const orderedFamilies: ActivityFamily[] = [];
  const byFamily = new Map<ActivityFamily, MyMessagePart[]>();
  for (const part of parts) {
    const family = activityFamily(part);
    if (!byFamily.has(family)) {
      orderedFamilies.push(family);
      byFamily.set(family, []);
    }
    byFamily.get(family)!.push(part);
  }
  const failures = options.countFailures ? parts.filter((part) => isFailedActivityPart(part)).length : 0;
  const phrases = orderedFamilies
    .map((family, index) => {
      const familyParts = byFamily.get(family)!;
      const outcome = familyState(familyParts);
      const state = options.settled ? 'completed' : outcome;
      const title = family === 'other' ? displayTitle(familyParts.at(-1)!, state === 'active') : undefined;
      const phrase =
        title === undefined
          ? familyLabels[family as Exclude<ActivityFamily, 'other'>][state]
          : `${title.text}${
              state === 'active'
                ? title.hasTense
                  ? ''
                  : ' — running'
                : state === 'approval'
                  ? ' — awaiting approval'
                  : ''
            }`;
      return index === 0 ? phrase : lowerInitial(phrase);
    })
    .join(', ');
  return failures === 0 ? phrases : `${phrases} · ${String(failures)} failed`;
};

/** Last message-part index that produces visible assistant history. */
export const findLastMeaningfulPartIndex = (parts: readonly MyMessagePart[]): number => {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    if (classifyActivityPart(parts[index]!) !== 'skip') {
      return index;
    }
  }
  return -1;
};

/**
 * Group adjacent reasoning and tool activity while preserving order.
 *
 * Reasoning between or beside tool calls belongs to that activity group, so a
 * thought never splits one semantic summary. A run with no tool call stays a
 * standalone reasoning group. The promoted part (the chat's latest task list,
 * from any agent) stands on its own, so the activity around it splits in two;
 * every other task-list part is left out, except a failed one, which stays as its failed step.
 *
 * @param parts - The message's parts.
 * @param options - `promotedPart` is the one part drawn as a standalone card instead of an activity row.
 * @returns The groups, in order.
 */
export const groupAssistantParts = (
  parts: readonly MyMessagePart[],
  options: { readonly promotedPart?: MyMessagePart } = {},
): ActivityGroup[] => {
  const groups: ActivityGroup[] = [];
  let pendingParts: MyMessagePart[] = [];
  let pendingIndices: number[] = [];

  const flush = (): void => {
    if (pendingParts.length === 0) {
      return;
    }
    const toolParts = pendingParts.filter((part) => cachedCategory(part) === 'research');
    const isReasoning = toolParts.length === 0;
    groups.push({
      kind: 'aggregated',
      category: isReasoning ? 'reasoning' : 'research',
      parts: pendingParts,
      partIndices: pendingIndices,
      summary: isReasoning ? '' : describeActivity(toolParts, { countFailures: true }),
      families: [...new Set(toolParts.map((part) => activityFamily(part)))],
    });
    pendingParts = [];
    pendingIndices = [];
  };

  /* The chat's latest task list is its task card; every other task-list part draws nothing and splits nothing, except
   * one the gate could not read or one that failed: it shows as its failed step, so the record never disappears. */
  const categoryOf = (part: MyMessagePart): ActivityCategory =>
    part === options.promotedPart
      ? 'data'
      : isTaskListPart(part) && !isUnreadableToolPart(part) && Reflect.get(part, 'state') !== 'output-error'
        ? 'skip'
        : cachedCategory(part);
  for (const [partIndex, part] of parts.entries()) {
    const category = categoryOf(part);
    if (category === 'skip') {
      continue;
    }
    if (category === 'reasoning' || category === 'research') {
      pendingParts.push(part);
      pendingIndices.push(partIndex);
      continue;
    }
    flush();
    groups.push({ kind: 'singleton', part, partIndex, category });
  }
  flush();
  const first = parts[0];
  if (first !== undefined) {
    const previous = activityGroups.get(first);
    for (const [index, group] of groups.entries()) {
      const old = previous?.[index];
      if (
        old?.kind === 'singleton' &&
        group.kind === 'singleton' &&
        old.part === group.part &&
        old.partIndex === group.partIndex
      ) {
        groups[index] = old;
      } else if (
        old?.kind === 'aggregated' &&
        group.kind === 'aggregated' &&
        old.category === group.category &&
        old.parts.length === group.parts.length &&
        old.parts.every((part, at) => part === group.parts[at] && old.partIndices[at] === group.partIndices[at])
      ) {
        groups[index] = old;
      }
    }
    activityGroups.set(first, groups);
  }
  return groups;
};

/** An older turn's groups, split into the working narrative its fold holds and what stays in view. */
export type WorkingNarrative = {
  /** Commentary and activity before the last tool call, in order: what the fold holds. */
  readonly narrative: readonly ActivityGroup[];
  /** Decisions and deliverables that came before any of the work, kept in view above the fold line. */
  readonly leading: readonly ActivityGroup[];
  /** The other decisions and deliverables from that stretch, kept in view below the fold line in their own order. */
  readonly kept: readonly ActivityGroup[];
  /** The turn's answer: everything after the last tool call, or its last text when a tool call came after it. */
  readonly answer: readonly ActivityGroup[];
  /** The fold line's detail, naming every tool family the narrative ran. */
  readonly summary: string;
};

/**
 * Split a finished turn's groups at its answer: what came before is its working narrative.
 *
 * The answer is everything after the last tool call. A turn that ends on a tool call (ticking off its task list, or
 * stopped mid-call) after some work answered in its last text, so that text is the answer and the tool calls after it
 * fold with the rest; a turn whose only text opened it folds whole. Commentary and activity fold; a decision, a deliverable or an attachment never does, so those stay in view,
 * ahead of the fold line when they came before any of the work.
 * Whether a one-line narrative is worth folding is the caller's call: it is when the fold line adds the time worked.
 *
 * @param groups - The turn's groups, from {@link groupAssistantParts}.
 * @returns The split, or `undefined` when no tool call comes before the answer.
 */
export const splitWorkingNarrative = (groups: readonly ActivityGroup[]): WorkingNarrative | undefined => {
  const isText = (group: ActivityGroup): boolean => group.kind === 'singleton' && group.part.type === 'text';
  const isWork = (group: ActivityGroup): boolean => group.kind === 'aggregated' || isText(group);
  const isTool = (group: ActivityGroup): boolean => group.kind === 'aggregated' && group.category === 'research';
  const afterTools = groups.findLastIndex((group) => isTool(group)) + 1;
  const lastText = groups.findLastIndex((group) => isText(group));
  /* Last words count as the answer only once some work came before them; an opening line is commentary. */
  const answersBetween = lastText < afterTools && lastText > groups.findIndex((group) => isTool(group));
  const inAnswer = (group: ActivityGroup, index: number): boolean =>
    answersBetween ? index === lastText || (index > lastText && !isWork(group)) : index >= afterTools;
  const narrative: ActivityGroup[] = [];
  const leading: ActivityGroup[] = [];
  const kept: ActivityGroup[] = [];
  const answer: ActivityGroup[] = [];
  for (const [index, group] of groups.entries()) {
    if (inAnswer(group, index)) {
      answer.push(group);
    } else if (isWork(group)) {
      narrative.push(group);
    } else {
      (narrative.length === 0 ? leading : kept).push(group);
    }
  }
  const toolParts = narrative.flatMap((group) =>
    group.kind === 'aggregated' ? group.parts.filter((part) => cachedCategory(part) === 'research') : [],
  );
  if (toolParts.length === 0) {
    return undefined;
  }
  return {
    narrative,
    leading,
    kept,
    answer,
    summary: describeActivity(toolParts, { settled: true }),
  };
};

const partCategories = new WeakMap<MyMessagePart, ActivityCategory>();
const activityGroups = new WeakMap<MyMessagePart, ActivityGroup[]>();
const cachedCategory = (part: MyMessagePart): ActivityCategory => {
  const prior = partCategories.get(part);
  if (prior !== undefined) {
    return prior;
  }
  const category = classifyActivityPart(part);
  partCategories.set(part, category);
  return category;
};
