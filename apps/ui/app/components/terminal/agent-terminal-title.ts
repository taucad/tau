import { externalAgentDisplayName } from '#lib/agent-host-placement.js';
import type { AgentTerminalTask } from '#components/terminal/agent-sign-ins.js';

/**
 * What an agent's terminal tab is called.
 *
 * @param task - What the tab runs.
 * @returns For example `Sign in to Codex` or `Update Codex`.
 * @public
 */
export const agentTerminalTitle = ({ kind, agentId }: AgentTerminalTask): string =>
  `${kind === 'update' ? 'Update' : 'Sign in to'} ${externalAgentDisplayName(agentId)}`;
