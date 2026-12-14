/**
 * Order-preserving assistant activity grouping and semantic tool summaries.
 *
 * Adjacent reasoning parts form one reasoning disclosure. Adjacent tool parts
 * form one activity disclosure, exports among them. Text, visible data, and
 * the files a turn hands over remain standalone chronological barriers.
 */

import type { MyMessagePart } from '@taucad/chat';
import { isUnreadableToolPart } from '@taucad/chat/schemas/tool-part-admission';
import { isRecord } from '@taucad/utils/schema';
import { agentApprovalToolName } from '#services/agent-host-event-projection.js';
import { summarizeExternalCall } from '#utils/external-call-summary.js';
import { agentToolName } from '#utils/agent-tool-name.js';
import { isQuestionTool } from '#utils/question-tool.js';
import { isTaskListPart } from '#utils/task-list-source.js';
import { failedSuffix, formatCount } from '#utils/count-of.js';
import { externalToolKind as toolKindOf, failedOutcomeOf } from '#utils/tool-outcome.js';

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
  | 'export'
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
  /** The families the group ran ("Read files, ran commands"), without the failure count. */
  readonly summary: string;
  /** How many of the group's steps failed, by {@link failedOutcomeOf}: the line's "· N failed". */
  readonly failures: number;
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
  ['tool-export_model', 'export'],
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
  ['export_model', 'export'],
  ['export_geometry', 'export'],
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
  export: {
    active: 'Exporting models',
    approval: 'Model exports awaiting approval',
    completed: 'Exported models',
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

/**
 * The ACP tool kind a dynamic tool part carries.
 *
 * @param part - Any assistant message part.
 * @returns The kind (`execute`, `read`, …), or `undefined` when the part names none.
 */
export const externalToolKind = (part: MyMessagePart): string | undefined => toolKindOf(part);

const tauFacts = (part: MyMessagePart): Record<string, unknown> | undefined =>
  part.type === 'dynamic-tool' && isRecord(part.toolMetadata?.['tau']) ? part.toolMetadata['tau'] : undefined;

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
    /* A hand-over stands in view; an export is work and folds with the rest, whatever its state or files (file
     * delivery blueprint R5, R7). */
    return nativeName === 'send_files' || nativeName === 'arrange_workbench' ? 'write' : 'research';
  }
  if (part.type === 'tool-send_files' || part.type === 'tool-arrange_workbench') {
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

const familyState = (parts: readonly MyMessagePart[]): SummaryState => {
  const states = new Set(parts.map((part) => partState(part)));
  return states.has('approval') ? 'approval' : states.has('active') ? 'active' : 'completed';
};

const lowerInitial = (value: string): string => `${value.charAt(0).toLowerCase()}${value.slice(1)}`;

/** A server name a line may show: plain words, short enough to read as a name. */
const isShowableServerName = (name: string): boolean => /^[\w .-]{1,24}$/u.test(name);

/**
 * The servers an `mcp` family's calls ran on, in the order each first ran, when one or two showable names cover every
 * call; otherwise `undefined`, and the line keeps its generic words.
 */
const mcpServersOf = (parts: readonly MyMessagePart[]): readonly string[] | undefined => {
  const servers: string[] = [];
  for (const part of parts) {
    const server = externalMcpTool(part)?.server;
    if (server === undefined || !isShowableServerName(server)) {
      return undefined;
    }
    if (!servers.includes(server)) {
      servers.push(server);
    }
  }
  return servers.length === 0 || servers.length > 2 ? undefined : servers;
};

/** An `mcp` family that names its servers: "Called linear tools", "Calling linear and github tools". */
const mcpPhrase = (parts: readonly MyMessagePart[], state: SummaryState): string | undefined => {
  const servers = mcpServersOf(parts);
  if (servers === undefined || state === 'approval') {
    return undefined;
  }
  return `${state === 'active' ? 'Calling' : 'Called'} ${servers.join(' and ')} tools`;
};

/** An `other` family: its one title, or "Used 3 other tools" when its calls carry several. */
const otherPhrase = (parts: readonly MyMessagePart[], state: SummaryState): string => {
  const titles = new Set(parts.map((part) => displayTitle(part, false).text));
  if (titles.size > 1) {
    return state === 'active'
      ? 'Using other tools'
      : state === 'approval'
        ? 'Other tools awaiting approval'
        : `Used ${formatCount(titles.size)} other tools`;
  }
  const title = displayTitle(parts.at(-1)!, state === 'active');
  return `${title.text}${
    state === 'active' ? (title.hasTense ? '' : ' — running') : state === 'approval' ? ' — awaiting approval' : ''
  }`;
};

/**
 * Describe every live family represented by an adjacent tool group, in the order each first ran.
 *
 * A failed or denied call reads as the work it did: the line names the work, as Claude's do. How many calls failed is
 * a separate fact ({@link countFailedActivity}) that each line draws in its own segment, never inside these words.
 *
 * @param parts - The group's tool parts.
 * @param options - `settled` reads a call the turn ended without settling (a steered segment's) as done, never as
 *   still running or awaiting approval.
 * @returns The summary, such as "Read files, ran commands".
 */
export const describeActivity = (
  parts: readonly MyMessagePart[],
  options: { readonly settled?: boolean } = {},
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
  return orderedFamilies
    .map((family, index) => {
      const familyParts = byFamily.get(family)!;
      const state = options.settled ? 'completed' : familyState(familyParts);
      const phrase =
        family === 'other'
          ? otherPhrase(familyParts, state)
          : family === 'mcp'
            ? (mcpPhrase(familyParts, state) ?? familyLabels.mcp[state])
            : familyLabels[family][state];
      return index === 0 ? phrase : lowerInitial(phrase);
    })
    .join(', ');
};

/**
 * How many steps failed, by {@link failedOutcomeOf}: the count every activity line shows as "· N failed".
 *
 * @param parts - The steps.
 * @returns The number that failed.
 */
export const countFailedActivity = (parts: readonly MyMessagePart[]): number =>
  parts.filter((part) => failedOutcomeOf(part)).length;

/**
 * An activity line's whole text: its summary and, when steps failed, their count. Lines draw the count in a segment
 * of its own; this is the text for a region's name or a fallback that has no segments.
 *
 * @param summary - The families, from {@link describeActivity}.
 * @param failures - How many steps failed.
 * @returns "Ran commands · 3 failed", or the summary alone.
 */
export const activityLineText = (summary: string, failures: number): string => `${summary}${failedSuffix(failures)}`;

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
      summary: isReasoning ? '' : describeActivity(toolParts),
      failures: isReasoning ? 0 : countFailedActivity(toolParts),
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
  /** How many of the narrative's steps failed: the fold line's "· N failed", the sum of its group lines' counts. */
  readonly failures: number;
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
 * A turn that stopped (the person interrupted it, or it failed) never reached its answer, so its last words are the
 * last thing the person was told and never fold: an opening line stays in view above the fold line, in the order it
 * was written, and later words are the answer as usual.
 *
 * @param groups - The turn's groups, from {@link groupAssistantParts}.
 * @param options - `stopped`: the turn ended before it finished.
 * @returns The split, or `undefined` when no tool call comes before the answer.
 */
export const splitWorkingNarrative = (
  groups: readonly ActivityGroup[],
  options: { readonly stopped?: boolean } = {},
): WorkingNarrative | undefined => {
  const isText = (group: ActivityGroup): boolean => group.kind === 'singleton' && group.part.type === 'text';
  const isWork = (group: ActivityGroup): boolean => group.kind === 'aggregated' || isText(group);
  const isTool = (group: ActivityGroup): boolean => group.kind === 'aggregated' && group.category === 'research';
  const afterTools = groups.findLastIndex((group) => isTool(group)) + 1;
  const lastText = groups.findLastIndex((group) => isText(group));
  /* Last words count as the answer only once some work came before them; an opening line is commentary. */
  const firstTool = groups.findIndex((group) => isTool(group));
  const answersBetween = lastText < afterTools && lastText > firstTool;
  /* A stopped turn's opening line is its last word: it stays in view, ahead of the work it opened. */
  const keptOpening = options.stopped === true && lastText !== -1 && lastText < firstTool ? lastText : -1;
  const inAnswer = (group: ActivityGroup, index: number): boolean =>
    answersBetween ? index === lastText || (index > lastText && !isWork(group)) : index >= afterTools;
  const narrative: ActivityGroup[] = [];
  const leading: ActivityGroup[] = [];
  const kept: ActivityGroup[] = [];
  const answer: ActivityGroup[] = [];
  for (const [index, group] of groups.entries()) {
    if (inAnswer(group, index)) {
      answer.push(group);
    } else if (index === keptOpening) {
      leading.push(group);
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
    failures: countFailedActivity(toolParts),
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
