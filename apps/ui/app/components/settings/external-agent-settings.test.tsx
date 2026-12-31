import { SettingsSectionsProvider } from '@taucad/settings-ui/components/settings/settings-item';
import { createSettingsCatalogue } from '@taucad/settings-ui/components/settings/settings-catalogue';
import type { AgentInstalls } from '@taucad/types/desktop-agent-installs';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalAgentSettings } from '#components/settings/external-agent-settings.js';

vi.mock('#lib/build-target.js', () => ({ isDesktopTarget: () => true }));

const calls = vi.hoisted(() => ({ close: vi.fn(), update: vi.fn(), check: vi.fn(), choose: vi.fn() }));
vi.mock('#hooks/use-settings-dialog.js', () => ({ useSettingsDialog: () => ({ close: calls.close }) }));
vi.mock('#components/terminal/agent-sign-ins.js', () => ({ requestAgentUpdate: calls.update }));

const shell = vi.hoisted(() => ({ agents: [] as readonly unknown[] }));
vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({
  desktopBridge: () => ({
    agentInstalls: {
      list: async () => shell.agents,
      check: calls.check,
      choose: calls.choose,
      onChanged: () => () => undefined,
    },
  }),
}));

const npmCopy = { path: '/opt/homebrew/bin/claude', version: '2.1.353', method: 'npm', isInUse: true } as const;
const ownCopy = { path: '/home/a/.local/bin/claude', version: '2.1.350', method: 'installer', isInUse: false } as const;
const appCopy = { path: '/Applications/Claude.app/claude', version: '2.1.360', method: 'app', isInUse: false } as const;

const claude = (over: Partial<AgentInstalls> = {}): AgentInstalls => ({
  agentId: 'claude',
  displayName: 'Claude Code',
  copies: [npmCopy],
  areUpdatesOff: false,
  isLatestKnown: true,
  ...over,
});

const show = (agents: readonly AgentInstalls[]): void => {
  shell.agents = agents;
  render(
    <SettingsSectionsProvider sections={createSettingsCatalogue([])}>
      <ExternalAgentSettings />
    </SettingsSectionsProvider>,
  );
};

describe('ExternalAgentSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should show the version, who installed it and where it is', async () => {
    show([claude()]);
    expect(await screen.findByText('2.1.353, npm')).toBeInTheDocument();
    expect(screen.getByText('Up to date')).toBeInTheDocument();
    expect(screen.getByText(npmCopy.path)).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Update/ })).not.toBeInTheDocument();
  });

  it('should close Settings and open the update in a terminal on Update', async () => {
    show([claude({ offer: { kind: 'update', version: '2.1.358', command: 'claude update' } })]);
    await userEvent.click(await screen.findByRole('button', { name: 'Update Claude Code' }));
    expect(calls.close).toHaveBeenCalledOnce();
    expect(calls.update).toHaveBeenCalledWith('claude');
  });

  it('should let the person choose among their own copies and never offer the one inside another app', async () => {
    calls.choose.mockResolvedValue([
      claude({ copies: [{ ...npmCopy, isInUse: false }, { ...ownCopy, isInUse: true }, appCopy] }),
    ]);
    show([claude({ copies: [npmCopy, ownCopy, appCopy] })]);
    const own = await screen.findByRole('radio', { name: /2\.1\.350, its own installer/ });
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    expect(screen.queryByText(appCopy.path)).not.toBeInTheDocument();
    await userEvent.click(own);
    expect(calls.choose).toHaveBeenCalledWith('claude', ownCopy.path);
    await waitFor(() => {
      expect(own).toBeChecked();
    });
  });

  it("should offer the person's only own copy while the one inside another app is in use", async () => {
    calls.choose.mockResolvedValue([claude()]);
    show([claude({ copies: [{ ...appCopy, isInUse: true }, ownCopy] })]);
    await userEvent.click(await screen.findByRole('radio', { name: /2\.1\.350, its own installer/ }));
    expect(calls.choose).toHaveBeenCalledWith('claude', ownCopy.path);
  });

  it('should check again on request and show the answer', async () => {
    calls.check.mockResolvedValue([claude({ offer: { kind: 'manual', version: '2.1.358' } })]);
    show([claude()]);
    await screen.findByText('Up to date');
    await userEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
    await waitFor(() => {
      expect(screen.getByRole('status', { name: 'Claude Code updates' })).toHaveTextContent(
        '2.1.358 is available. Update it the way',
      );
    });
    expect(screen.queryByRole('button', { name: /^Update/ })).not.toBeInTheDocument();
  });

  it('should say why there is no check when updates are off, and when no CLI is installed', async () => {
    show([claude({ areUpdatesOff: true, isLatestKnown: false })]);
    expect(await screen.findByText(/updates are turned off/)).toBeInTheDocument();
    show([]);
    expect(await screen.findByText(/No Claude Code, Codex or Grok CLI was found/)).toBeInTheDocument();
  });
});
