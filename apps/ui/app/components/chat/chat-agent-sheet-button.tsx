import type { ReactNode } from 'react';
import { Button } from '@taucad/ui/components/button';
import { ChatAgentSheet } from '#components/chat/chat-agent-sheet.js';
import {
  useActiveAcpSessionData,
  useComposerAgent,
  useSharedComposerAgent,
} from '#components/chat/use-composer-agent.js';
import type { ComposerAgent } from '#components/chat/use-composer-agent.js';
import { useChatComposer } from '#hooks/active-chat-provider.js';

/**
 * A chat card's button that opens the composer's agent and model sheet, so a person recovering from a failed turn can
 * switch to any agent the composer offers, an external agent included, and its model and effort. It writes the same
 * chat execution as the composer's pill and leaves ⌘/ to the composer.
 *
 * @public
 */
export function ChatAgentSheetButton({ children }: { readonly children: ReactNode }): React.JSX.Element {
  /* The chat's one agent configuration, so a choice made here is the composer's pending choice too. */
  const shared = useSharedComposerAgent();
  return shared ? (
    <AgentSheetButton agent={shared}>{children}</AgentSheetButton>
  ) : (
    <OwnAgentSheetButton>{children}</OwnAgentSheetButton>
  );
}

function OwnAgentSheetButton({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const { status } = useChatComposer();
  const acpSessionData = useActiveAcpSessionData();
  const agent = useComposerAgent(acpSessionData, status);
  return <AgentSheetButton agent={agent}>{children}</AgentSheetButton>;
}

function AgentSheetButton({
  agent: { placements, refreshPlacements, agentConfig },
  children,
}: {
  readonly agent: ComposerAgent;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <ChatAgentSheet
      agentConfig={agentConfig}
      placements={placements}
      enableShortcut={false}
      trigger={
        <Button variant='outline' size='xs' glyph='sm'>
          {children}
        </Button>
      }
      onOpen={refreshPlacements}
    />
  );
}
