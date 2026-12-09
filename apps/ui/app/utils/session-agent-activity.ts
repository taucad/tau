/**
 * What the composer reads of a chat's agent (chat session turn reduction TD4), as pure rules over the store's facts, so
 * the composer's hook and the rows that assert its Send or Stop read one rule.
 */
import type { ChatStatus } from 'ai';
import { selectCurrentRun, selectOpenInterrupts } from '#machines/chat-projection.logic.js';
import type { ChatPageFacts } from '#services/chat-session-store.js';

export type ChatAgentActivity = 'ready' | 'working' | 'approval-required' | 'stopping';

/**
 * The log's current run and its open approvals, from the log as last read, and the page's own turn. `approval` while a
 * live run waits on an approval; `working` while the page's turn awaits its run, or the log's run is admitted, or
 * running with no approval open. A paused run waits for the person, so the composer is theirs.
 *
 * @param facts - The chat's page facts.
 * @returns The run's activity.
 */
export const sessionRunActivityOf = (facts: ChatPageFacts | undefined): 'approval' | 'working' | 'ready' => {
  const { projection } = facts ?? {};
  const run = projection === undefined ? undefined : selectCurrentRun(projection);
  const approvals = projection === undefined ? 0 : Object.keys(selectOpenInterrupts(projection)).length;
  const live = run?.lifecycle === 'admitted' || run?.lifecycle === 'running' || run?.lifecycle === 'paused';
  if (live && approvals > 0) {
    return 'approval';
  }
  return facts?.awaiting === true || run?.lifecycle === 'admitted' || run?.lifecycle === 'running'
    ? 'working'
    : 'ready';
};

/**
 * The agent's activity as the composer names it: the run's activity, then a pending Stop, then a send leaving for its
 * own turn, which is work the person can stop before the machine has admitted it.
 *
 * @param facts - The run's activity, whether a Stop is pending, and whether a send is leaving.
 * @returns The activity.
 */
export const sessionAgentActivityOf = (
  facts: Readonly<{ run: 'approval' | 'working' | 'ready'; stopping: boolean; sending: boolean }>,
): ChatAgentActivity => {
  if (facts.run === 'approval') {
    return 'approval-required';
  }
  if (facts.stopping) {
    return 'stopping';
  }
  return facts.run === 'working' || facts.sending ? 'working' : 'ready';
};

/**
 * Whether Stop replaces Send in the composer: a turn being admitted, or a send leaving for one, is stoppable before
 * any byte streams, and Stop puts it back.
 *
 * @param status - The chat's status.
 * @param agentActivity - The agent's activity.
 * @returns Whether the composer offers Stop.
 */
export const composerOffersStop = (status: ChatStatus, agentActivity: ChatAgentActivity): boolean =>
  status === 'streaming' ||
  status === 'submitted' ||
  agentActivity === 'working' ||
  agentActivity === 'approval-required' ||
  agentActivity === 'stopping';
