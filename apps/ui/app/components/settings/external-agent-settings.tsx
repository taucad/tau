import { useId } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  SettingsGroup,
  SettingsItem,
  SettingsRow,
  SettingsRowsLoading,
} from '@taucad/settings-ui/components/settings/settings-item';
import type { AgentInstallMethod, AgentInstalls } from '@taucad/types/desktop-agent-installs';
import { Button } from '@taucad/ui/components/button';
import { Label } from '@taucad/ui/components/label';
import { RadioGroup, RadioGroupItem } from '@taucad/ui/components/radio-group';
import { requestAgentUpdate } from '#components/terminal/agent-sign-ins.js';
import { useAgentInstalls } from '#hooks/use-agent-installs.js';
import { useSettingsDialog } from '#hooks/use-settings-dialog.js';

const methodNames: Readonly<Record<AgentInstallMethod, string | undefined>> = {
  installer: 'its own installer',
  npm: 'npm',
  homebrew: 'Homebrew',
  winget: 'WinGet',
  app: 'inside another app',
  unknown: undefined,
};

type AgentCopy = AgentInstalls['copies'][number];

/** `2.1.358, npm`: a copy's version and who installed it, as far as either is known. */
const copySummary = ({ version, method }: AgentCopy): string => {
  const name = methodNames[method];
  return name === undefined ? (version ?? 'Unknown version') : `${version ?? 'Unknown version'}, ${name}`;
};

const updateStatus = ({ offer, areUpdatesOff, isLatestKnown }: AgentInstalls): string => {
  if (offer !== undefined) {
    return offer.kind === 'use'
      ? `${offer.version} is already on this computer`
      : offer.kind === 'manual'
        ? `${offer.version} is available. Update it the way you installed it`
        : `${offer.version} is available`;
  }
  if (areUpdatesOff) {
    return 'Its updates are turned off, so Tau does not check';
  }
  return isLatestKnown ? 'Up to date' : 'Newest version not known';
};

function ExternalAgentRow({
  agent,
  onChoose,
  onUpdate,
}: {
  readonly agent: AgentInstalls;
  readonly onChoose: (path: string) => void;
  readonly onUpdate: () => void;
}): React.JSX.Element {
  const id = useId();
  const { copies, displayName, offer } = agent;
  const current = copies.find((copy) => copy.isInUse);
  /* A copy inside another application is a last resort Tau falls back to, never a choice (ACP agent policy rule 16). */
  const choices = copies.filter((copy) => copy.method !== 'app');
  return (
    <SettingsRow
      title={displayName}
      description={
        <>
          {current === undefined ? null : <span className='block'>{copySummary(current)}</span>}
          <span role='status' aria-label={`${displayName} updates`} className='block'>
            {updateStatus(agent)}
          </span>
        </>
      }
      control={
        offer === undefined || offer.kind === 'manual' ? undefined : (
          <Button
            size='sm'
            variant='outline'
            title={offer.kind === 'update' ? `Runs ${offer.command}` : offer.path}
            aria-label={offer.kind === 'update' ? `Update ${displayName}` : `Use ${displayName} ${offer.version}`}
            onClick={() => {
              if (offer.kind === 'update') {
                onUpdate();
              } else {
                onChoose(offer.path);
              }
            }}
          >
            {offer.kind === 'update' ? 'Update' : `Use ${offer.version}`}
          </Button>
        )
      }
    >
      {choices.some((copy) => !copy.isInUse) ? (
        <RadioGroup
          aria-label={`${displayName} copy to use`}
          className='gap-2.5 pt-1'
          value={current?.path ?? ''}
          onValueChange={onChoose}
        >
          {choices.map((copy, index) => (
            <Label
              key={copy.path}
              htmlFor={`${id}-${String(index)}`}
              className='cursor-action items-start gap-3 leading-[inherit] font-normal'
            >
              <RadioGroupItem id={`${id}-${String(index)}`} value={copy.path} className='mt-0.5' />
              <span className='flex min-w-0 flex-col gap-0.5'>
                <span className='text-sm'>{copySummary(copy)}</span>
                <span className='text-xs break-all text-muted-foreground'>{copy.path}</span>
              </span>
            </Label>
          ))}
        </RadioGroup>
      ) : current === undefined ? null : (
        <p className='text-xs break-all text-muted-foreground'>{current.path}</p>
      )}
    </SettingsRow>
  );
}

/**
 * Settings → Agents → External agents: the Claude Code, Codex and Grok CLIs on this computer, with the version each
 * chat runs, a way to update it and a choice when there are several copies (ACP agent policy rule 16).
 *
 * @returns The group.
 * @public
 */
export function ExternalAgentSettings(): React.JSX.Element {
  const { agents, isChecking, check, choose } = useAgentInstalls();
  const { close } = useSettingsDialog();
  return (
    <SettingsItem settingId='external-agents'>
      <SettingsGroup
        title='External agents'
        info={
          <>
            <p>
              These agents run from the CLI on this computer, and their models come from it. A new model can need a
              newer CLI.
            </p>
            <p>Tau checks for new versions once a day and updates a CLI only when you choose Update.</p>
          </>
        }
        action={
          <Button
            size='sm'
            variant='ghost'
            disabled={agents === undefined || isChecking}
            onClick={() => {
              void check();
            }}
          >
            <RefreshCw
              aria-hidden='true'
              className={isChecking ? 'animate-spin motion-reduce:animate-none' : undefined}
            />
            {isChecking ? 'Checking' : 'Check for updates'}
          </Button>
        }
      >
        {agents === undefined ? (
          <SettingsRowsLoading label='Reading the agents on this computer' rows={2} />
        ) : agents.length === 0 ? (
          <p className='py-3.5 text-xs text-muted-foreground'>
            No Claude Code, Codex or Grok CLI was found on this computer
          </p>
        ) : (
          agents.map((agent) => (
            <ExternalAgentRow
              key={agent.agentId}
              agent={agent}
              onChoose={(path) => {
                void choose(agent.agentId, path);
              }}
              onUpdate={() => {
                /* The update runs in a terminal behind this dialog, or in one of its own. */
                close();
                requestAgentUpdate(agent.agentId);
              }}
            />
          ))
        )}
      </SettingsGroup>
    </SettingsItem>
  );
}
