/**
 * Every agent's task list, read into the one shape the task card draws.
 *
 * Tau's own agent writes its list with `update_todos`. An ACP agent reports its
 * list as an ACP `plan` (Claude's TodoWrite and Task tools, Codex's plan
 * updates, Grok's `todo_write`), which the host keeps as the `plan` of the
 * chat's `data-acp-session` record, and any agent may call Tau's own
 * `update_todos` through Tau MCP. Each of these is a task-list part here, and
 * the chat's latest one is the only one drawn: as the task card, at that
 * part's place in the transcript. Every other task-list part, including an
 * agent's own todo tool call whose list arrives as a plan, draws nothing.
 *
 * @see docs/research/task-list-consistency-blueprint.md
 */

import type { MyMessagePart, TodoItem, TodoItemStatus } from '@taucad/chat';
import { updateTodosInputSchema } from '@taucad/chat';
import { isRecord } from '@taucad/utils/schema';

/** The list the task card draws, and the part that carries it. */
export type TaskList = {
  readonly part: MyMessagePart;
  readonly items: readonly TodoItem[];
};

/**
 * An ACP agent's own tool for writing its task list, by the name the agent gives it.
 *
 * Each of these also reports its list as an ACP `plan`, so its call is not drawn as activity. Add a name only once the
 * agent's source shows it sends that plan; a tool whose list reaches Tau no other way must stay a row.
 *
 * - `todo_write`: Grok Build sends a tool call titled "Updating plan" and then the plan (`xai-grok-shell`
 *   `acp_plan_update`).
 * - `TodoWrite`: the Claude adapter sends only the plan; the name is here should a release also send the call.
 */
export const agentTaskListToolNames: ReadonlySet<string> = new Set(['todo_write', 'TodoWrite']);

/** ACP plan entry statuses (`pending`, `in_progress`, `completed`) in Tau's words; anything else reads as pending. */
const acpEntryStatuses: Readonly<Record<string, TodoItemStatus>> = {
  pending: 'pending',
  // eslint-disable-next-line @typescript-eslint/naming-convention -- keys are the ACP wire values
  in_progress: 'in_progress',
  completed: 'done',
};

/** Longest title a task carries (`todoItemSchema`) and the most items a list holds (`todoItemsSchema`). */
const titleLimit = 200;
const itemLimit = 50;

/* Control bytes and bidirectional overrides, which an agent-written title must not carry into the page. */
// oxlint-disable-next-line no-control-regex -- matching these exact code points is the point of this pattern.
const unsafeDisplay = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/gu;

const taskTitle = (content: string): string => {
  const folded = content.replaceAll(unsafeDisplay, '').replaceAll(/\s+/gu, ' ').trim();
  return folded.length > titleLimit ? `${folded.slice(0, titleLimit - 1)}…` : folded;
};

const tauFacts = (part: MyMessagePart): Record<string, unknown> | undefined =>
  part.type === 'dynamic-tool' && isRecord(part.toolMetadata?.['tau']) ? part.toolMetadata['tau'] : undefined;

const isTauMcpTaskListCall = (part: MyMessagePart): boolean => {
  const tau = tauFacts(part);
  return tau?.['presentation'] === 'tau-mcp' && tau['nativeName'] === 'update_todos';
};

/** The agent's own name for an external call: the host's reading, else Grok's canonical `x.ai/tool` identity. */
const externalToolName = (part: MyMessagePart): string | undefined => {
  const tau = tauFacts(part);
  const nativeName = tau?.['nativeName'];
  if (typeof nativeName === 'string') {
    return nativeName;
  }
  const grokTool = isRecord(tau?.['meta']) ? tau['meta']['x.ai/tool'] : undefined;
  return isRecord(grokTool) && typeof grokTool['name'] === 'string' ? grokTool['name'] : undefined;
};

/**
 * Whether a part carries a task list, whatever its state: such a part is never drawn as activity, because the chat's
 * latest list is drawn as the task card instead.
 *
 * @param part - Any assistant message part.
 * @returns True for `update_todos` (native or through Tau MCP), an agent's own todo tool call, and an ACP session
 * record whose plan is a list of entries.
 */
export const isTaskListPart = (part: MyMessagePart): boolean => {
  if (part.type === 'tool-update_todos') {
    return true;
  }
  if (part.type === 'data-acp-session') {
    return part.data.plan?.type === 'items';
  }
  if (part.type !== 'dynamic-tool') {
    return false;
  }
  if (isTauMcpTaskListCall(part)) {
    return true;
  }
  const name = externalToolName(part);
  return name !== undefined && agentTaskListToolNames.has(name);
};

/** A part's word on the list: its items; `'none'` when it says the agent has no list now; `undefined` when it says nothing. */
export type TaskListReading = readonly TodoItem[] | 'none' | undefined;

const acpPlanItems = (part: Extract<MyMessagePart, { type: 'data-acp-session' }>): TaskListReading => {
  const { plan } = part.data;
  /* A record without a plan is about commands or modes, not the list. A plan document took the list's place: the
   * agent's plan is one value, so it has no list now, and the document keeps its own Agent plan section. */
  if (plan === undefined) {
    return undefined;
  }
  if (plan.type !== 'items') {
    return 'none';
  }
  const items: TodoItem[] = [];
  for (const entry of plan.entries) {
    const title = taskTitle(entry.content);
    if (title !== '') {
      items.push({
        id: `task-${String(items.length + 1)}`,
        title,
        status: acpEntryStatuses[entry.status] ?? 'pending',
      });
    }
    if (items.length === itemLimit) {
      break;
    }
  }
  return items;
};

const writtenItems = (part: { readonly state: string; readonly input?: unknown }): TaskListReading => {
  /* A list still streaming, refused or failed is not the agent's list yet: the previous one stands. */
  if (part.state !== 'input-available' && part.state !== 'output-available') {
    return undefined;
  }
  const parsed = updateTodosInputSchema.safeParse(part.input);
  return parsed.success ? parsed.data.items : undefined;
};

const readList = (part: MyMessagePart): TaskListReading => {
  if (part.type === 'tool-update_todos') {
    return writtenItems(part);
  }
  if (part.type === 'data-acp-session') {
    return acpPlanItems(part);
  }
  return part.type === 'dynamic-tool' && isTauMcpTaskListCall(part) ? writtenItems(part) : undefined;
};

/* Parts are immutable (a streamed change replaces the part), so each part is read once. */
const listByPart = new WeakMap<MyMessagePart, { readonly list: TaskListReading }>();

/**
 * The task list a part writes, read once per part.
 *
 * @param part - Any assistant message part.
 * @returns The items in order; `'none'` when the part says the agent has no list now; `undefined` when the part says
 * nothing about the list (any other part, or a list still streaming, refused or malformed).
 */
export const taskListItemsOf = (part: MyMessagePart): TaskListReading => {
  let read = listByPart.get(part);
  if (read === undefined) {
    read = { list: readList(part) };
    listByPart.set(part, read);
  }
  return read.list;
};

/** What task-list lookups read of a message: its parts. */
type TaskListMessage = { readonly parts: readonly MyMessagePart[] };

/* A message's own latest word on the list (`false` when it has none), kept while the message keeps its identity. */
const latestByMessage = new WeakMap<TaskListMessage, TaskList | 'none' | false>();

const latestInMessage = (message: TaskListMessage): TaskList | 'none' | false => {
  for (let index = message.parts.length - 1; index >= 0; index -= 1) {
    const part = message.parts[index]!;
    const items = taskListItemsOf(part);
    if (items !== undefined) {
      return items === 'none' || items.length === 0 ? 'none' : { part, items };
    }
  }
  return false;
};

/**
 * The chat's latest task list from any agent: the one list the transcript draws as its task card.
 *
 * The newest part that speaks for the list wins, whichever agent wrote it. Each message's answer is cached by its
 * identity, so a call after a streamed change re-reads only the messages that changed and walks the rest as cache
 * hits, newest first, stopping at the first message that speaks for the list.
 *
 * @param messages - The chat's messages in order, each with its parts.
 * @returns The list and its part, or `undefined` while the chat has no list, or its latest list is empty.
 */
export const findLatestTaskList = (messages: ReadonlyArray<TaskListMessage | undefined>): TaskList | undefined => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === undefined) {
      continue;
    }
    let found = latestByMessage.get(message);
    if (found === undefined) {
      found = latestInMessage(message);
      latestByMessage.set(message, found);
    }
    if (found !== false) {
      return found === 'none' ? undefined : found;
    }
  }
  return undefined;
};
