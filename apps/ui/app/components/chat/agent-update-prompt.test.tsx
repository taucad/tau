import type { AgentInstalls } from '@taucad/types/desktop-agent-installs';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentUpdatePrompt } from '#components/chat/agent-update-prompt.js';
import { openAgentSignIns, useDetachedAgentTerminal } from '#components/terminal/agent-sign-ins.js';
import { metaConfig } from '#constants/meta.constants.js';
import { store as preferences } from '#hooks/use-cookie.js';

vi.mock('#lib/build-target.js', () => ({ isDesktopTarget: () => true }));

const shell = vi.hoisted(() => ({
  agents: [] as readonly unknown[],
  listeners: new Set<() => void>(),
  choose: vi.fn(),
}));
vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({
  desktopBridge: () => ({
    agentInstalls: {
      list: async () => shell.agents,
      check: async () => shell.agents,
      choose: shell.choose,
      onChanged: (listener: () => void) => {
        shell.listeners.add(listener);
        return () => shell.listeners.delete(listener);
      },
    },
  }),
}));

const claude = (offer: AgentInstalls['offer']): AgentInstalls => ({
  agentId: 'claude',
  displayName: 'Claude Code',
  copies: [{ path: '/opt/homebrew/bin/claude', version: '2.1.353', method: 'npm', isInUse: true }],
  areUpdatesOff: false,
  isLatestKnown: true,
  ...(offer === undefined ? {} : { offer }),
});

const update = { kind: 'update', version: '2.1.358', command: 'claude update' } as const;

function Detached(): React.JSX.Element {
  return <output>{useDetachedAgentTerminal() ?? 'none'}</output>;
}

describe('AgentUpdatePrompt', () => {
  beforeEach(() => {
    preferences.remove(`${metaConfig.cookiePrefix}${cookieName.agentUpdatesDismissed}`);
    shell.agents = [];
    shell.choose.mockReset();
  });

  it('should name both versions and open the update in a terminal on Update', async () => {
    shell.agents = [claude(update)];
    const onUpdate = vi.fn();
    render(
      <>
        <AgentUpdatePrompt agentId='claude' onUpdate={onUpdate} />
        <Detached />
      </>,
    );

    const prompt = await screen.findByRole('region', { name: 'Claude Code update' });
    expect(prompt).toHaveTextContent('Update Claude Code to get the latest models');
    expect(prompt).toHaveTextContent('You have 2.1.353. 2.1.358 is available.');

    await userEvent.click(screen.getByRole('button', { name: 'Update' }));

    expect(onUpdate).toHaveBeenCalledOnce();
    /* No workbench is on this page, so the page's own dialog holds the terminal, and no workbench takes it later. */
    expect(screen.getByRole('status')).toHaveTextContent('update:claude');
    expect(openAgentSignIns()).toEqual([]);
  });

  it('should stay quiet about a version passed over, and ask again for the next one', async () => {
    shell.agents = [claude(update)];
    render(<AgentUpdatePrompt agentId='claude' onUpdate={vi.fn()} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('region')).toBeNull();

    shell.agents = [claude({ ...update, version: '2.1.359' })];
    for (const listener of shell.listeners) {
      listener();
    }
    await expect(screen.findByRole('region')).resolves.toHaveTextContent('2.1.359 is available.');
  });

  it('should switch to a newer copy already here only when asked', async () => {
    shell.agents = [claude({ kind: 'use', version: '2.1.357', path: '/Users/ada/.local/bin/claude' })];
    shell.choose.mockResolvedValue([claude(undefined)]);
    render(<AgentUpdatePrompt agentId='claude' onUpdate={vi.fn()} />);

    const button = await screen.findByRole('button', { name: 'Use 2.1.357' });
    expect(shell.choose).not.toHaveBeenCalled();
    await userEvent.click(button);

    expect(shell.choose).toHaveBeenCalledExactlyOnceWith('claude', '/Users/ada/.local/bin/claude');
    await waitFor(() => {
      expect(screen.queryByRole('region')).toBeNull();
    });
  });

  it('should offer no button where Tau knows no command', async () => {
    shell.agents = [claude({ kind: 'manual', version: '2.1.360' })];
    render(<AgentUpdatePrompt agentId='claude' onUpdate={vi.fn()} />);

    await expect(screen.findByRole('region')).resolves.toHaveTextContent('Update it the way you installed it');
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
  });
});
