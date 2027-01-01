import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { Button } from '@taucad/ui/components/button';
import { ArrowUpCircle } from 'lucide-react';
import { requestAgentUpdate } from '#components/terminal/agent-sign-ins.js';
import { useAgentInstalls } from '#hooks/use-agent-installs.js';
import { useCookie } from '#hooks/use-cookie.js';

/** No version passed over yet; one object, so the preference reads stay stable. */
const noneDismissed: Readonly<Record<string, string>> = {};

/**
 * What the model picker says when one agent's CLI on this computer is behind: an agent's models come from its CLI, so
 * the new ones wait for the update (ACP agent policy rule 16).
 *
 * Says nothing where there is no newer version, or once the person passed that version over with Not now.
 *
 * @param props - The agent, and what to do as its update opens in a terminal.
 * @returns The prompt, or nothing.
 * @public
 */
export function AgentUpdatePrompt({
  agentId,
  onUpdate,
}: {
  readonly agentId: string;
  readonly onUpdate: () => void;
}): React.JSX.Element | undefined {
  const { agents, choose } = useAgentInstalls();
  const [dismissed, setDismissed] = useCookie(cookieName.agentUpdatesDismissed, noneDismissed);
  const agent = agents?.find((entry) => entry.agentId === agentId);
  const offer = agent?.offer;
  if (agent === undefined || offer === undefined || dismissed[agentId] === offer.version) {
    return undefined;
  }
  const current = agent.copies.find((copy) => copy.isInUse)?.version;
  return (
    <section
      aria-label={`${agent.displayName} update`}
      data-slot='agent-update-prompt'
      className='flex items-start gap-2 border-t px-4 py-2.5 text-xs text-muted-foreground'
    >
      <ArrowUpCircle aria-hidden='true' className='mt-px size-3.5 shrink-0' />
      <div className='min-w-0 flex-1 space-y-1'>
        <p className='font-medium text-foreground'>Update {agent.displayName} to get the latest models</p>
        <p>
          You have {current}. {offer.version} {offer.kind === 'use' ? 'is already on this computer.' : 'is available.'}{' '}
          Chats can then use a newer version of the model they are set to.
        </p>
        {offer.kind === 'manual' ? <p>Update it the way you installed it, then reopen this menu.</p> : null}
        <div className='flex gap-2 pt-1'>
          {offer.kind === 'manual' ? null : (
            <Button
              size='xs'
              title={offer.kind === 'update' ? `Runs ${offer.command}` : offer.path}
              onClick={() => {
                if (offer.kind === 'use') {
                  void choose(agentId, offer.path);
                } else {
                  requestAgentUpdate(agentId);
                  onUpdate();
                }
              }}
            >
              {offer.kind === 'use' ? `Use ${offer.version}` : 'Update'}
            </Button>
          )}
          <Button
            size='xs'
            variant='outline'
            onClick={() => {
              setDismissed({ ...dismissed, [agentId]: offer.version });
            }}
          >
            Not now
          </Button>
        </div>
      </div>
    </section>
  );
}
