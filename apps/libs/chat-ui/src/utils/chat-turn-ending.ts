/**
 * The line the host closes a stopped turn with (agent prose policy rule 14).
 *
 * A turn that stops, fails or is cancelled leaves whatever the agent last wrote as its last word, often a line about
 * the step it was about to take. The host adds one sentence after it: that the turn stopped, and what state the
 * person's model is in. The state is read from the turn's own calls and claims only what they prove (rule 5): a
 * change that came back is a change, a call that could have written and did not come back is a maybe, and a turn
 * whose calls only read, looked or checked left the model as it was.
 */

import type { MyMessagePart } from '@taucad/chat';
import { isRecord } from '@taucad/utils/schema';
import { agentApprovalToolName } from '#services/agent-host-event-projection.js';
import { activityFamily, externalToolKind } from '#utils/assistant-message-activity.js';
import { agentToolName } from '#utils/agent-tool-name.js';
import { isQuestionTool } from '#utils/question-tool.js';
import { isTaskListPart } from '#utils/task-list-source.js';

/** What a stopped turn's calls prove about the person's model. */
export type StoppedTurnModelState = 'changed' | 'maybe-changed' | 'unchanged';

/** A call in one of these states never ran: its input was still arriving, it waited for approval, or it was refused. */
const neverRan: ReadonlySet<string> = new Set(['input-streaming', 'approval-requested', 'output-denied']);

/** External call kinds that only think or switch the agent's own mode. */
const inertKinds: ReadonlySet<string> = new Set(['think', 'switch_mode']);

const arrangeWorkbench = 'arrange_workbench';

/**
 * Whether an external agent's call that fits no family could still have written to the project.
 *
 * Only an external agent's call is weighed here: Tau's own steps outside the edit families (an export, which now
 * folds in its own `export` family, a hand-over, a printer step, a question) never write the model. Neither does an
 * external agent's Tau MCP call, task list, question or approval. Any other call Tau cannot place might have.
 */
const isUnplacedWrite = (part: MyMessagePart): boolean => {
  if (part.type !== 'dynamic-tool') {
    return false;
  }
  const tau = part.toolMetadata?.['tau'];
  if (isRecord(tau) && tau['presentation'] === 'tau-mcp') {
    return false;
  }
  if (part.toolName === agentApprovalToolName || isTaskListPart(part) || isQuestionTool(agentToolName(part))) {
    return false;
  }
  return !inertKinds.has(externalToolKind(part) ?? '');
};

const callEffect = (part: MyMessagePart): StoppedTurnModelState => {
  if (part.type !== 'dynamic-tool' && !part.type.startsWith('tool-')) {
    return 'unchanged';
  }
  const state: unknown = Reflect.get(part, 'state');
  if (typeof state !== 'string' || neverRan.has(state)) {
    return 'unchanged';
  }
  const family = activityFamily(part);
  /* A parameter change rewrites the model's values just as a file edit rewrites its source, and an install writes the
   * project's packages. */
  if (family === 'edit' || family === 'parameter-edit' || family === 'packages') {
    /* Arranging the panes changes the view, not the model. */
    if (part.type === `tool-${arrangeWorkbench}` || agentToolName(part) === arrangeWorkbench) {
      return 'unchanged';
    }
    /* A change that came back happened; one that failed or never answered may have landed in part. */
    return state === 'output-available' ? 'changed' : 'maybe-changed';
  }
  /* A foreign MCP tool may write anywhere its server reaches. */
  if (family === 'execute' || family === 'mcp' || (family === 'other' && isUnplacedWrite(part))) {
    return 'maybe-changed';
  }
  return 'unchanged';
};

/**
 * What a stopped turn's calls prove about the person's model.
 *
 * @param parts - Every part of the turn's messages, in order.
 * @returns `changed` once a change came back, `maybe-changed` when a call that could have written ran, else
 * `unchanged`.
 * @public
 */
export const stoppedTurnModelState = (parts: readonly MyMessagePart[]): StoppedTurnModelState => {
  let result: StoppedTurnModelState = 'unchanged';
  for (const part of parts) {
    const effect = callEffect(part);
    if (effect === 'changed') {
      return 'changed';
    }
    if (effect === 'maybe-changed') {
      result = 'maybe-changed';
    }
  }
  return result;
};

const modelSentences: Record<StoppedTurnModelState, string> = {
  changed: 'Your model was changed and may be unfinished.',
  'maybe-changed': 'Your model may have been changed.',
  unchanged: 'Your model wasn’t changed.',
};

/**
 * The host's closing line for a turn that stopped, failed or was cancelled.
 *
 * @param state - What the turn's calls prove about the model.
 * @returns One line: that the turn stopped, then the state the model is in.
 * @public
 */
export const stoppedTurnLine = (state: StoppedTurnModelState): string =>
  `This turn stopped before it finished. ${modelSentences[state]}`;
