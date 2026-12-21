import type { AcpSessionData } from '@taucad/chat';
import { latestAcpSessionData } from '@taucad/chat-ui/services/agent-host-event-projection';
import type { AgentConfig } from '#components/chat/use-agent-config.js';
import { useAgentConfig } from '#components/chat/use-agent-config.js';
import { useChatComposer } from '#hooks/active-chat-provider.js';
import { useAgentHostPlacements } from '#hooks/use-cad-agent-config.js';
import { useChatSessionSnapshot } from '#hooks/use-chat-session.js';
import type { AgentHostPlacementTarget } from '#lib/agent-host-placement.js';

/**
 * The selected external agent's latest session presentation in the active chat, or `undefined` on Tau or before the
 * agent has a session.
 *
 * @returns The session data the agent last reported for this chat.
 */
export const useActiveAcpSessionData = (): AcpSessionData | undefined => {
  const {
    session,
    execution: { execution },
  } = useChatComposer();
  const acpAgentId = execution.kind === 'acp' ? execution.agentId : undefined;
  return useChatSessionSnapshot(session?.activeChatKey, (active) =>
    acpAgentId === undefined
      ? undefined
      : latestAcpSessionData(
          active?.messages ?? [],
          acpAgentId,
          execution.kind === 'acp' ? execution.hostId : undefined,
        ),
  );
};

/**
 * What the agent and model sheet reads: the hosts and agents it lists, and the selected agent's configuration with
 * the controls discovery found before its first session.
 *
 * @param acpSessionData - The selected agent's latest session presentation.
 * @param status - The chat's status; a settled turn confirms what it carried.
 * @returns The placements, `refreshPlacements` for when the sheet opens, and the agent configuration.
 */
export const useComposerAgent = (
  acpSessionData: AcpSessionData | undefined,
  status: string,
): {
  readonly placements: readonly AgentHostPlacementTarget[];
  readonly refreshPlacements: () => void;
  readonly agentConfig: AgentConfig;
} => {
  const { targets: placements, refresh: refreshPlacements } = useAgentHostPlacements();
  const { execution } = useChatComposer().execution;
  const discoveredAgent =
    execution.kind === 'acp'
      ? placements
          .find((placement) => placement.hostId === execution.hostId)
          ?.externalAgents?.find((agent) => agent.id === execution.agentId)
      : undefined;
  const selectedModel = execution.kind === 'acp' ? (execution.model ?? discoveredAgent?.defaultModel) : undefined;
  const discoveredThoughtLevel =
    selectedModel === undefined
      ? discoveredAgent?.thoughtLevel
      : discoveredAgent?.models.find((model) => model.id === selectedModel)?.thoughtLevel;
  const agentConfig = useAgentConfig(acpSessionData, status, [
    ...(discoveredAgent?.configOptions ?? []),
    ...(discoveredThoughtLevel ? [discoveredThoughtLevel] : []),
  ]);
  return { placements, refreshPlacements, agentConfig };
};
