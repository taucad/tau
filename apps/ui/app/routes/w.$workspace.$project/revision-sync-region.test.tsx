/**
 * The backup line, driven by a scripted projection (C4; S26, S35, AC10 client half).
 *
 * The region is presentational, so every row here is what a person would see
 * for a given `RemoteFacet` — no worker, no actor, no network.
 */

import { githubConnectionIdSchema } from '@taucad/types/github-connection-id';
import { githubRepositoryIdSchema } from '@taucad/revisions';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { RevisionSyncRegion } from '#routes/w.$workspace.$project/revision-sync-region.js';
import type { RemoteFacet, SyncFacet } from '@taucad/revisions';
import type { RevisionSyncRegionProps } from '#routes/w.$workspace.$project/revision-sync-region.js';
import { GithubRequestError } from '#lib/github-connections.js';
import type * as GithubConnectionsModule from '#lib/github-connections.js';
import { githubProjectBinding } from '@taucad/ui-core/lib/github-project-binding';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { mintWorkingCopyFixture } from '@taucad/files-ui/testing/working-copy.fixture';

/* A funded deployment with the Cloud chunk loaded (adaptive app deployment mode W12). */
vi.mock('#cloud/use-deployment-mode.js', async () => {
  const fixture = await import('#cloud/funded-cloud.fixture.js');
  return fixture.fundedModeModule();
});
vi.mock('#cloud/cloud-entries.js', async () => {
  const fixture = await import('#cloud/funded-cloud.fixture.js');
  return fixture.loadedCloudEntries();
});

const githubToken = vi.hoisted(() =>
  vi.fn(async () => ({
    accessToken: 'secret',
    expiresAt: '2026-09-14T00:00:00Z',
    generation: 3,
  })),
);

const githubRepository = vi.hoisted(() => vi.fn());
/* No connected account unless a test lists one. */
const githubList = vi.hoisted(() => vi.fn(async (): Promise<ReadonlyArray<{ id: string }>> => []));

const configureAccess = vi.hoisted(() => vi.fn((_installUrl: string, _returnTo: string) => undefined));

vi.mock('#lib/github-connections.js', async (importOriginal) => ({
  ...(await importOriginal<typeof GithubConnectionsModule>()),
  githubConnections: {
    token: githubToken,
    repository: githubRepository,
    list: githubList,
    configuration: async () => ({ installUrl: 'https://github.com/apps/tau/installations/new' }),
  },
  configureGithubAccess: configureAccess,
}));
/* eslint-disable @typescript-eslint/naming-convention -- `window.ENV`'s keys are the deployment's own environment variable names. */
vi.mock('#environment.config.js', () => ({
  ENV: { TAU_API_URL: 'https://api.test', TAU_GIT_REMOTE_ALLOW_PRIVATE: false },
}));
/* eslint-enable @typescript-eslint/naming-convention -- back to the workspace rule for the rest of the file. */
const githubAvailable = vi.hoisted(() => vi.fn<() => boolean | undefined>(() => true));
vi.mock('#components/github/github-repository-picker.js', () => ({
  useGithubConnectionAvailable: githubAvailable,
  GithubRepositoryPicker: ({
    onSelect,
    shouldConnect,
  }: {
    onSelect: (selection: unknown) => void;
    shouldConnect?: boolean;
  }) => (
    <>
      <button
        type='button'
        onClick={() => {
          onSelect({
            connection: { id: '00000000-0000-4000-8000-000000000001' },
            repository: {
              id: 99,
              fullName: 'o/r',
              cloneUrl: 'https://github.com/o/r.git',
              access: 'write',
            },
          });
        }}
      >
        Pick GitHub repository
      </button>
      {shouldConnect === true ? <p>GitHub connect started</p> : null}
    </>
  ),
}));

const facet = (overrides: Partial<RemoteFacet> = {}): RemoteFacet => ({
  kind: 'none',
  url: undefined,
  phase: 'none',
  storage: undefined,
  overQuota: [],
  error: undefined,
  reason: undefined,
  fetchOnly: false,
  provider: undefined,
  repositoryId: undefined,
  quota: undefined,
  ...overrides,
});

/* W13's half of the region: whether this project is backed up. A project with
 * no remote has nothing to say, which is what every remote-facing row below
 * renders against. */
const syncFacet = (overrides: Partial<SyncFacet> = {}): SyncFacet => ({
  state: 'noRemote',
  pendingCount: 0,
  online: true,
  conflictRef: undefined,
  error: undefined,
  reason: undefined,
  ...overrides,
});

/** The line's *Back up to the cloud*, which opens where to back up on a project on this device only (C2). */
const openBackUp = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
  await user.click(screen.getByRole('button', { name: 'Back up to the cloud' }));
};

const renderRegion = (
  remote: RemoteFacet,
  sync: SyncFacet = syncFacet(),
  overrides: Partial<RevisionSyncRegionProps> = {},
): Readonly<{
  connect: ReturnType<typeof vi.fn<RevisionSyncRegionProps['onConnect']>>;
  disconnect: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  syncNow: ReturnType<typeof vi.fn>;
  setSyncChats: ReturnType<typeof vi.fn>;
  upgrade: ReturnType<typeof vi.fn>;
  /** Re-render the same mount with a moved facet, which is where C9 lived. */
  show: (next: RemoteFacet, nextSync?: SyncFacet) => void;
}> => {
  const connect = vi.fn<RevisionSyncRegionProps['onConnect']>();
  const disconnect = vi.fn();
  const cancel = vi.fn();
  const syncNow = vi.fn();
  const setSyncChats = vi.fn();
  const upgrade = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const element = (nextRemote: RemoteFacet, nextSync: SyncFacet): React.JSX.Element => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter>
          <RevisionSyncRegion
            remote={nextRemote}
            sync={nextSync}
            onConnect={connect}
            onDisconnect={disconnect}
            onCancel={cancel}
            onSync={syncNow}
            syncChats
            onSyncChatsChange={setSyncChats}
            onUpgrade={upgrade}
            signInHref='/auth/sign-in'
            {...overrides}
          />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(element(remote, sync));
  return {
    connect,
    disconnect,
    cancel,
    syncNow,
    setSyncChats,
    upgrade,
    show: (next, nextSync = sync) => {
      rerender(element(next, nextSync));
    },
  };
};

/** Change… lives behind the line's Manage (C4, M8). */
const chooseChangeBackup = async (user: ReturnType<typeof userEvent.setup>): Promise<void> => {
  await user.click(screen.getByRole('button', { name: 'Manage' }));
  await user.click(screen.getByRole('button', { name: 'Change…' }));
};

/** Manage's popover, opened. */
const openManage = async (user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> => {
  await user.click(screen.getByRole('button', { name: 'Manage' }));
  return screen.getByRole('dialog', { name: 'Manage backup' });
};

describe('RevisionSyncRegion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    githubToken.mockResolvedValue({
      accessToken: 'secret',
      expiresAt: '2026-09-14T00:00:00Z',
      generation: 3,
    });
  });

  it('says This device only with Back up to the cloud, which opens the three remote kinds (C2)', async () => {
    const user = userEvent.setup();
    renderRegion(facet());

    const line = screen.getByRole('region', { name: 'Backup' });
    expect(line).toHaveTextContent('This device only');
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    await openBackUp(user);

    expect(screen.getByRole('radio', { name: 'This device only' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Tau' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'GitHub or another Git host' })).not.toBeChecked();
    expect(screen.getAllByRole('button', { name: 'Back up to the cloud' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Back up to the cloud' })).toHaveFocus();
    });
  });

  it('offers no Back up to a viewer who cannot change the backup', () => {
    renderRegion(facet(), syncFacet(), { role: 'read' });

    expect(screen.getByRole('region', { name: 'Backup' })).toHaveTextContent('This device only');
    expect(screen.queryByRole('button', { name: 'Back up to the cloud' })).not.toBeInTheDocument();
  });

  it('asks to connect when Tau is picked', async () => {
    const user = userEvent.setup();
    const { connect, setSyncChats } = renderRegion(facet());
    await openBackUp(user);

    await user.click(screen.getByRole('radio', { name: 'Tau' }));

    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByText('Backs up this project’s files and history.')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Include chats' })).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Include chats' }));
    expect(setSyncChats).toHaveBeenCalledWith(false);
    await user.click(screen.getByRole('button', { name: 'Back up to the cloud' }));
    expect(connect).toHaveBeenCalledWith('tau');
  });

  it('shows the connection in flight with a way out', async () => {
    const user = userEvent.setup();
    const { cancel } = renderRegion(facet({ kind: 'tau', phase: 'connecting' }));

    expect(screen.getByRole('status')).toHaveTextContent('Starting backup…');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('renders storage against the plan in Manage, and the remote on the line', async () => {
    const user = userEvent.setup();
    renderRegion(
      facet({
        kind: 'tau',
        phase: 'connected',
        url: 'https://api.tau.new/v1/git/p1.git',
        storage: { used: 2_254_857_830, quota: 10_737_418_240 },
      }),
    );

    expect(within(screen.getByRole('status', { name: 'Backup status' })).getByText('Cloud')).toBeInTheDocument();
    expect(screen.queryByText('https://api.tau.new/v1/git/p1.git')).not.toBeInTheDocument();
    /* M8: the figure moved off the line into Manage; the meter waits until storage is worth watching. */
    expect(screen.queryByText(/2\.1 GB of 10 GB/u)).not.toBeInTheDocument();
    const manage = await openManage(user);
    expect(manage).toHaveTextContent('2.1 GB of 10 GB');
    expect(within(manage).queryByRole('meter', { name: 'Cloud storage used' })).not.toBeInTheDocument();
  });

  it('states when a linked GitHub repository is fetch-only', () => {
    renderRegion(
      facet({
        kind: 'git',
        phase: 'connected',
        url: 'https://github.com/o/read-only.git',
        fetchOnly: true,
        provider: 'github',
      }),
    );
    expect(screen.getByText('Read-only')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('fetches a GitHub project while changes wait to go, and opens its GitHub page from Manage', async () => {
    const user = userEvent.setup();
    const remote = facet({
      kind: 'git',
      phase: 'connected',
      url: 'https://github.com/o/design.git',
      provider: 'github',
    });
    const { syncNow, show } = renderRegion(remote, syncFacet({ state: 'backedUp' }));

    /* A1 item 6: nothing waits, so there is nothing for Get latest changes to do. */
    expect(
      within(await openManage(user)).queryByRole('button', { name: 'Get latest changes' }),
    ).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    show(remote, syncFacet({ state: 'queued', pendingCount: 2 }));
    await user.click(within(await openManage(user)).getByRole('button', { name: 'Get latest changes' }));
    expect(syncNow).toHaveBeenCalledTimes(1);
    expect(screen.getByText('o/design')).toBeInTheDocument();
    expect(within(await openManage(user)).getByRole('link', { name: 'Open on GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/o/design',
    );
  });

  it('should open the branch on GitHub when the pane is on one (D92)', async () => {
    const user = userEvent.setup();
    renderRegion(
      facet({ kind: 'git', phase: 'connected', url: 'https://github.com/o/design.git', provider: 'github' }),
      syncFacet({ state: 'backedUp' }),
      { branch: 'audit/g1#2' },
    );

    const manage = await openManage(user);

    /* Each segment encoded, the separators kept: GitHub reads `/tree/<ref>` greedily. */
    expect(within(manage).getByRole('link', { name: 'Open on GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/o/design/tree/audit/g1%232',
    );
  });

  it('can change the linked repository or GitHub account without disconnecting first', async () => {
    const user = userEvent.setup();
    renderRegion(
      facet({
        kind: 'git',
        phase: 'connected',
        url: 'https://github.com/o/design.git',
        provider: 'github',
      }),
    );

    await chooseChangeBackup(user);
    expect(screen.getByRole('button', { name: 'Pick GitHub repository' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Pick GitHub repository' })).not.toBeInTheDocument();
  });

  it('asks before replacing the connected backup', async () => {
    const user = userEvent.setup();
    const { connect } = renderRegion(
      facet({
        kind: 'tau',
        phase: 'connected',
        url: 'https://api.tau.new/v1/git/p1.git',
      }),
    );

    await chooseChangeBackup(user);
    await user.click(screen.getByRole('radio', { name: 'GitHub or another Git host' }));
    await user.click(screen.getByRole('button', { name: 'Pick GitHub repository' }));

    expect(connect).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        'Replace the cloud with o/r? What’s already in the cloud stays there, and your history stays on this device.',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Replace backup' }));
    await waitFor(() => {
      expect(connect).toHaveBeenCalledWith(
        'git',
        'https://github.com/o/r.git',
        expect.objectContaining({ provider: 'github', repositoryId: githubRepositoryIdSchema.parse('99') }),
      );
    });
  });

  /* R2: the platform probes the new remote first; a refusal leaves the old one, and says so. */
  it('should keep the current backup in view with the new repository’s refusal and one way back (R2)', async () => {
    const user = userEvent.setup();
    renderRegion(
      facet({
        kind: 'git',
        phase: 'connected',
        url: 'https://github.com/o/design.git',
        provider: 'github',
        refusedReplacement: {
          kind: 'git',
          url: 'https://github.com/o/r.git',
          error: 'This remote has no repository at this address for your account.',
          reason: 'notFound',
          attempt: 1,
        },
      }),
      syncFacet({ state: 'backedUp' }),
    );

    const alert = screen.getByRole('alert', { name: 'Backup not changed' });
    expect(alert).toHaveTextContent(
      'This remote has no repository at this address for your account. o/design is still this project’s backup.',
    );
    /* One action: picking a backup again, not the kept repository's *Reconnect GitHub*. */
    expect(within(alert).getAllByRole('button')).toHaveLength(1);
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('button', { name: 'Pick GitHub repository' })).toBeInTheDocument();
    expect(screen.queryByRole('alert', { name: 'Backup not changed' })).not.toBeInTheDocument();
  });

  it('should offer the plan when Tau Cloud refuses to replace a Git backup on the owner’s plan (R2)', async () => {
    const user = userEvent.setup();
    const { upgrade } = renderRegion(
      facet({
        kind: 'git',
        phase: 'connected',
        url: 'https://gitlab.example.com/o/r.git',
        refusedReplacement: {
          kind: 'tau',
          error: 'Syncing files to the cloud is a paid plan feature.',
          reason: 'notEntitled',
          attempt: 1,
        },
      }),
      syncFacet({ state: 'backedUp' }),
    );

    const alert = screen.getByRole('alert', { name: 'Backup not changed' });
    expect(alert).toHaveTextContent(
      'Syncing files to the cloud is a paid plan feature. gitlab.example.com/o/r is still this project’s backup.',
    );
    expect(within(alert).getAllByRole('button')).toHaveLength(1);
    expect(within(alert).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    await user.click(within(alert).getByRole('button'));
    expect(upgrade).toHaveBeenCalledTimes(1);
  });

  /*
   * R2: the binding and credential across a replacement's answer belong to the
   * hook's `connectRemote` (`use-revision-status.github-credential.test.tsx`,
   * "replacing a backup with another remote"), which outlives this region. The
   * region sends the pick once and never rebinds the kept repository itself.
   */
  it('should send a refused replacement once and leave the kept binding to the hook (R2)', async () => {
    const user = userEvent.setup();
    const kept = {
      connectionId: githubConnectionIdSchema.parse('00000000-0000-4000-8000-000000000002'),
      repositoryId: 12,
      repositoryUrl: 'https://github.com/o/design.git',
      generation: 2,
    } as const;
    githubProjectBinding.set('p1', kept);
    onTestFinished(() => {
      githubProjectBinding.remove('p1');
    });
    const remote = facet({
      kind: 'git',
      phase: 'connected',
      url: kept.repositoryUrl,
      provider: 'github',
      repositoryId: githubRepositoryIdSchema.parse('12'),
    });
    const { connect, show } = renderRegion(remote, syncFacet({ state: 'backedUp' }), { projectId: 'p1' });

    await chooseChangeBackup(user);
    await user.click(screen.getByRole('button', { name: 'Pick GitHub repository' }));
    await user.click(screen.getByRole('button', { name: 'Replace backup' }));
    await waitFor(() => {
      expect(connect).toHaveBeenCalledTimes(1);
    });
    expect(connect).toHaveBeenLastCalledWith(
      'git',
      'https://github.com/o/r.git',
      expect.objectContaining({ provider: 'github', repositoryId: githubRepositoryIdSchema.parse('99') }),
    );

    show({
      ...remote,
      refusedReplacement: {
        kind: 'git',
        url: 'https://github.com/o/r.git',
        error: 'Repository not found.',
        reason: 'notFound',
        attempt: 1,
      },
    });

    expect(await screen.findByRole('alert', { name: 'Backup not changed' })).toHaveTextContent(
      'Repository not found. o/design is still this project’s backup.',
    );
    expect(connect).toHaveBeenCalledTimes(1);
    expect(githubToken).not.toHaveBeenCalledWith(kept.connectionId);
    expect(githubProjectBinding.get('p1')).toStrictEqual(kept);
  });

  /* R3: the confirmation names the repository on both sides, never the bare host. */
  it.each([
    {
      from: 'https://github.com/o/old.git',
      to: 'https://github.com/o/new.git',
      names: 'o/old with o/new',
      connected: 'o/old',
    },
    {
      from: 'https://gitlab.example.com/o/old.git',
      to: 'https://gitlab.example.com/o/new.git',
      names: 'gitlab.example.com/o/old with gitlab.example.com/o/new',
      connected: 'gitlab.example.com/o/old',
    },
  ])('should name both repositories when an address replaces $from (R3)', async ({ from, to, names, connected }) => {
    const user = userEvent.setup();
    const { connect } = renderRegion(facet({ kind: 'git', phase: 'connected', url: from }));

    await chooseChangeBackup(user);
    await user.click(screen.getByText('Another Git host'));
    const address = screen.getByRole('textbox', { name: 'Repository address' });
    await user.clear(address);
    await user.type(address, to);
    await user.click(screen.getByRole('button', { name: 'Connect' }));

    expect(
      screen.getByText(
        `Replace ${names}? What’s already on ${connected} stays there, and your history stays on this device.`,
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Replace backup' }));
    expect(connect).toHaveBeenCalledWith('git', to);
  });

  it('asks before disconnecting, and says what disconnecting costs', async () => {
    const user = userEvent.setup();
    const { disconnect } = renderRegion(
      facet({
        kind: 'tau',
        phase: 'connected',
        url: 'https://example.test/p1.git',
      }),
    );

    await chooseChangeBackup(user);
    await user.click(screen.getByRole('radio', { name: 'This device only' }));
    await user.click(screen.getByRole('button', { name: 'Change backup' }));

    // The first press asks; nothing has happened yet (I11).
    expect(disconnect).not.toHaveBeenCalled();
    const dialog = screen.getByRole('alertdialog', { name: 'Disconnect cloud backup?' });
    expect(dialog).toHaveTextContent('Your history stays on this device.');

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(disconnect).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await chooseChangeBackup(user);
    await user.click(screen.getByRole('radio', { name: 'This device only' }));
    await user.click(screen.getByRole('button', { name: 'Change backup' }));
    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('names the files a refused push could not fit', () => {
    renderRegion(
      facet({
        kind: 'tau',
        phase: 'connected',
        storage: { used: 10_737_418_240, quota: 10_737_418_240 },
        overQuota: ['models/bracket.step', 'models/housing.step'],
      }),
    );

    expect(screen.getByText('These files don’t fit in your plan and aren’t backed up:')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
      'models/bracket.step',
      'models/housing.step',
    ]);
  });

  it('reports a failed connection as an alert, not as silence', () => {
    renderRegion(
      facet({
        kind: 'tau',
        phase: 'failed',
        error: 'The remote did not answer.',
      }),
    );

    expect(screen.getByRole('alert')).toHaveTextContent('The remote did not answer.');
  });

  /*
   * The Git remote dialog (charter W12, S34, A18).
   *
   * Picking the kind is not connecting: there is no remote until an address has
   * been typed, and the sentence under the field says which authority the
   * connection will ask for *before* it asks.
   */
  it('asks for an address rather than connecting when Git remote is picked', async () => {
    const user = userEvent.setup();
    const { connect } = renderRegion(facet());
    await openBackUp(user);

    await user.click(screen.getByRole('radio', { name: 'GitHub or another Git host' }));

    expect(connect).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Pick GitHub repository' })).toBeInTheDocument();
    await user.click(screen.getByText('Another Git host'));
    expect(screen.getByRole('textbox', { name: 'Repository address' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
  });

  /* G2: the form's own promise, kept; D8: no picker to point at on a
   * deployment without a GitHub connection. */
  it.each([
    { available: true, pointsAtPicker: true },
    { available: false, pointsAtPicker: false },
  ])(
    'should say a GitHub address is linked read-only, naming the picker only when GitHub is set up ($available)',
    async ({ available, pointsAtPicker }) => {
      githubAvailable.mockReturnValue(available);
      onTestFinished(() => {
        githubAvailable.mockReturnValue(true);
      });
      const user = userEvent.setup();
      renderRegion(facet());
      await openBackUp(user);

      await user.click(screen.getByRole('radio', { name: 'GitHub or another Git host' }));
      await user.click(screen.getByText('Another Git host'));

      const authority = screen.getByText(/^Tau doesn’t sign in to a repository added by address/u);
      expect(authority).toHaveTextContent('a GitHub address here is read-only');
      expect(authority.textContent.includes('Pick it from GitHub above')).toBe(pointsAtPicker);
    },
  );

  it('refuses an address the proxy would refuse, while the person is still typing', async () => {
    const user = userEvent.setup();
    renderRegion(facet());
    await openBackUp(user);
    await user.click(screen.getByRole('radio', { name: 'GitHub or another Git host' }));
    await user.click(screen.getByText('Another Git host'));

    await user.type(screen.getByRole('textbox', { name: 'Repository address' }), 'http://github.com/o/r.git');

    expect(screen.getByRole('alert')).toHaveTextContent('Only https addresses can be connected.');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
  });

  it('explains that GitHub selections use Git LFS', async () => {
    const user = userEvent.setup();
    renderRegion(facet());
    await openBackUp(user);

    await user.click(screen.getByRole('radio', { name: 'GitHub or another Git host' }));
    await user.click(screen.getByText('Another Git host'));

    expect(
      screen.getByText(
        'GitHub repositories picked above keep large files in GitHub’s Git LFS storage. Other Git hosts may not accept large files.',
      ),
    ).toBeInTheDocument();
  });

  it('connects a repository selected through the shared GitHub picker', async () => {
    const user = userEvent.setup();
    const { connect } = renderRegion(facet());
    await openBackUp(user);
    await user.click(screen.getByRole('radio', { name: 'GitHub or another Git host' }));
    await user.click(screen.getByRole('button', { name: 'Pick GitHub repository' }));

    const options = connect.mock.calls[0]?.[2];
    expect(options?.authorization).toMatch(/^Basic /u);
    expect(options).toEqual({
      authorization: options?.authorization,
      provider: 'github',
      repositoryId: githubRepositoryIdSchema.parse('99'),
      connectionId: githubConnectionIdSchema.parse('00000000-0000-4000-8000-000000000001'),
      generation: 3,
      expiresAt: '2026-09-14T00:00:00Z',
      fetchOnly: false,
    });
  });

  /*
   * *Reconnect GitHub* (charter W12): an `AUTH_SECRET` rotation is not a failed
   * push, so the row asks again for the grant rather than reporting an error
   * nobody can act on.
   */
  it('keeps the shared GitHub picker available when the credential has to be renewed', async () => {
    const user = userEvent.setup();
    renderRegion(
      facet({
        kind: 'git',
        phase: 'reconnectRequired',
        url: 'https://github.com/o/r.git',
        provider: 'github',
        repositoryId: githubRepositoryIdSchema.parse('99'),
        error: 'Your GitHub connection needs to be renewed.',
      }),
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Your GitHub connection needs to be renewed.');
    await user.click(screen.getByRole('button', { name: 'Reconnect GitHub' }));
    expect(screen.getByRole('button', { name: 'Pick GitHub repository' })).toBeInTheDocument();
  });

  /*
   * D3: picking the repository the remote already records is the reconnect.
   * It used to return early as "the same remote", so no token was minted, no
   * frame was sent and `remote.machine` stayed in `reconnectRequired`.
   */
  it('should re-mint and reconnect when the same repository is picked while reconnect is required', async () => {
    const user = userEvent.setup();
    const region = renderRegion(
      facet({
        kind: 'git',
        phase: 'reconnectRequired',
        url: 'https://github.com/o/r.git',
        provider: 'github',
        repositoryId: githubRepositoryIdSchema.parse('99'),
        error: 'GitHub didn’t accept Tau’s saved sign-in. Connect GitHub again in Tau.',
      }),
    );

    /* D94: a connected GitHub account did save a credential, so its sentence stands. */
    expect(screen.getByRole('alert', { name: 'GitHub connection' })).toHaveTextContent(
      'GitHub didn’t accept Tau’s saved sign-in. Connect GitHub again in Tau.',
    );
    await user.click(screen.getByRole('button', { name: 'Reconnect GitHub' }));
    await user.click(screen.getByRole('button', { name: 'Pick GitHub repository' }));

    await waitFor(() => {
      expect(region.connect).toHaveBeenCalledWith(
        'git',
        'https://github.com/o/r.git',
        expect.objectContaining({
          provider: 'github',
          repositoryId: githubRepositoryIdSchema.parse('99'),
          generation: 3,
          expiresAt: '2026-09-14T00:00:00Z',
          authorization: expect.stringMatching(/^Basic /u) as unknown as string,
        }),
      );
    });
    expect(githubToken).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000001', {
      repositoryId: 99,
      operation: 'read',
    });
    expect(screen.queryByText(/^Replace /u)).not.toBeInTheDocument();
  });

  it('should re-mint when the same repository is picked from a push GitHub refused', async () => {
    const user = userEvent.setup();
    const region = renderRegion(
      facet({
        kind: 'git',
        phase: 'connected',
        url: 'https://github.com/o/r.git',
        provider: 'github',
        repositoryId: githubRepositoryIdSchema.parse('99'),
      }),
      syncFacet({
        state: 'failed',
        pendingCount: 1,
        error: 'GitHub didn’t accept Tau’s saved sign-in. Connect GitHub again in Tau.',
        reason: 'unauthorized',
      }),
    );

    await user.click(
      within(screen.getByRole('status', { name: 'Backup status' })).getByRole('button', { name: 'Reconnect GitHub' }),
    );
    await user.click(screen.getByRole('button', { name: 'Pick GitHub repository' }));

    await waitFor(() => {
      expect(region.connect).toHaveBeenCalledWith(
        'git',
        'https://github.com/o/r.git',
        expect.objectContaining({ provider: 'github', repositoryId: githubRepositoryIdSchema.parse('99') }),
      );
    });
  });

  /*
   * D48: *Reconnect GitHub* only opened the picker, so with the picker already
   * open — where a disconnect leaves it — the click did nothing.
   */
  it('reconnects in one click through an account that still reaches the repository (D48)', async () => {
    const user = userEvent.setup();
    githubList.mockResolvedValueOnce([{ id: '00000000-0000-4000-8000-000000000001' }]);
    githubRepository.mockResolvedValueOnce({
      id: 99,
      fullName: 'o/r',
      cloneUrl: 'https://github.com/o/r.git',
      access: 'write',
    });
    const region = renderRegion(
      facet({
        kind: 'git',
        phase: 'reconnectRequired',
        url: 'https://github.com/o/r.git',
        provider: 'github',
        repositoryId: githubRepositoryIdSchema.parse('99'),
        error: 'GitHub didn’t accept Tau’s saved sign-in. Connect GitHub again in Tau.',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Reconnect GitHub' }));

    await waitFor(() => {
      expect(region.connect).toHaveBeenCalledWith(
        'git',
        'https://github.com/o/r.git',
        expect.objectContaining({ provider: 'github', repositoryId: githubRepositoryIdSchema.parse('99') }),
      );
    });
    expect(githubRepository).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000001', 99);
  });

  it('starts GitHub connect from Reconnect GitHub when no account reaches the repository, picker open or not (D48)', async () => {
    const user = userEvent.setup();
    const region = renderRegion(
      facet({
        kind: 'git',
        phase: 'connected',
        url: 'https://github.com/o/r.git',
        provider: 'github',
        repositoryId: githubRepositoryIdSchema.parse('99'),
      }),
      syncFacet({
        state: 'failed',
        pendingCount: 1,
        error: 'GitHub didn’t accept Tau’s saved sign-in. Connect GitHub again in Tau.',
        reason: 'unauthorized',
      }),
    );
    await chooseChangeBackup(user);
    expect(screen.queryByText('GitHub connect started')).not.toBeInTheDocument();

    await user.click(
      within(screen.getByRole('status', { name: 'Backup status' })).getByRole('button', { name: 'Reconnect GitHub' }),
    );

    expect(await screen.findByText('GitHub connect started')).toBeInTheDocument();
    expect(region.connect).not.toHaveBeenCalled();
  });

  /* D67: a repository transferred out of the app's reach, or removed from its
   * installation, answered GitHub consent — which returned to the same refusal. */
  it('sends Reconnect GitHub to the app’s repository access when a working account cannot see the repository', async () => {
    const user = userEvent.setup();
    githubList.mockResolvedValueOnce([{ id: '00000000-0000-4000-8000-000000000001' }]);
    githubRepository.mockRejectedValueOnce(new GithubRequestError(404, 'GITHUB_NOT_FOUND_OR_DENIED'));
    const region = renderRegion(
      facet({
        kind: 'git',
        phase: 'connected',
        url: 'https://github.com/o/r.git',
        provider: 'github',
        repositoryId: githubRepositoryIdSchema.parse('99'),
      }),
      syncFacet({
        state: 'failed',
        pendingCount: 1,
        error: 'Write access to repository not granted.',
        reason: 'unauthorized',
      }),
    );

    await user.click(
      within(screen.getByRole('status', { name: 'Backup status' })).getByRole('button', { name: 'Reconnect GitHub' }),
    );

    await waitFor(() => {
      expect(configureAccess).toHaveBeenCalledExactlyOnceWith(
        'https://github.com/apps/tau/installations/new',
        expect.any(String),
      );
    });
    expect(screen.queryByText('GitHub connect started')).not.toBeInTheDocument();
    expect(region.connect).not.toHaveBeenCalled();
  });

  /* R-U6: the same repository with changed access is re-sent, not skipped as "the same remote". */
  it('should re-send the same repository when its access changed', async () => {
    const user = userEvent.setup();
    const region = renderRegion(
      facet({
        kind: 'git',
        phase: 'connected',
        url: 'https://github.com/o/r.git',
        provider: 'github',
        repositoryId: githubRepositoryIdSchema.parse('99'),
        fetchOnly: true,
      }),
    );

    await chooseChangeBackup(user);
    await user.click(screen.getByRole('button', { name: 'Pick GitHub repository' }));

    await waitFor(() => {
      expect(region.connect).toHaveBeenCalledWith(
        'git',
        'https://github.com/o/r.git',
        expect.objectContaining({
          provider: 'github',
          repositoryId: githubRepositoryIdSchema.parse('99'),
          fetchOnly: false,
        }),
      );
    });
    expect(screen.queryByText(/^Replace /u)).not.toBeInTheDocument();
  });

  /* D18: a host that is not GitHub is offered neither GitHub nor Tau copy.
   * D94: and, being anonymous, is never told it had saved credentials.
   * R11: nor is the alert named for credentials it does not hold. */
  it('should say the remote asked for a sign-in Tau does not have, and retry, for a host that is not GitHub', async () => {
    const user = userEvent.setup();
    const region = renderRegion(
      facet({ kind: 'git', phase: 'reconnectRequired', url: 'https://gitlab.example.com/o/r.git' }),
    );

    const alert = screen.getByRole('alert', { name: 'Git host sign-in' });
    expect(alert).toHaveTextContent(
      'This Git host asked for a sign-in Tau doesn’t have, or there’s no repository at this address.',
    );
    expect(alert).not.toMatchTextContent(/saved sign-in/u);
    expect(screen.queryByRole('button', { name: 'Reconnect GitHub' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(region.connect).toHaveBeenCalledWith('git', 'https://gitlab.example.com/o/r.git');
  });

  /* Ruling G2: an anonymous github.com link has no connection to renew. */
  it('should point an anonymous GitHub link GitHub refused at connecting GitHub', () => {
    renderRegion(
      facet({
        kind: 'git',
        phase: 'reconnectRequired',
        url: 'https://github.com/o/private.git',
        fetchOnly: true,
        error: 'GitHub didn’t accept Tau’s saved sign-in. Connect GitHub again in Tau.',
      }),
    );

    expect(screen.getByRole('alert', { name: 'GitHub connection' })).toHaveTextContent(
      'GitHub needs a connected account to reach this repository.',
    );
    expect(screen.getByRole('button', { name: 'Reconnect GitHub' })).toBeInTheDocument();
  });

  it('should offer a non-GitHub remote Try again rather than a Tau sign-in on a refused push', () => {
    renderRegion(
      facet({ kind: 'git', phase: 'connected', url: 'https://gitlab.example.com/o/r.git' }),
      syncFacet({
        state: 'failed',
        pendingCount: 1,
        error: 'GitHub didn’t accept Tau’s saved sign-in. Connect GitHub again in Tau.',
        reason: 'unauthorized',
      }),
    );

    const row = screen.getByRole('status', { name: 'Backup status' });
    expect(within(row).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(within(row).queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
  });

  /*
   * P20: the port refuses the push by name before anything is offered, and the
   * region is where the person reads which files stopped it (D16, AC16).
   */
  it('names the large files a Git remote refused, rather than a code', () => {
    renderRegion(
      facet({
        kind: 'git',
        phase: 'failed',
        url: 'https://github.com/o/r.git',
        error:
          'Large files can’t be backed up to this Git host: models/housing.step. Back up to the cloud instead, or remove them from the project.',
      }),
    );

    expect(screen.getByRole('alert')).toHaveTextContent('models/housing.step');
    expect(screen.getByRole('alert')).toHaveTextContent('Back up to the cloud instead');
  });

  it('moves focus onto the disconnect confirmation, not to the document', async () => {
    const user = userEvent.setup();
    renderRegion(
      facet({
        kind: 'tau',
        phase: 'connected',
        url: 'https://example.test/p1.git',
      }),
    );

    await chooseChangeBackup(user);
    await user.click(screen.getByRole('radio', { name: 'This device only' }));
    await user.click(screen.getByRole('button', { name: 'Change backup' }));

    // The button the click came from unmounted; focus must not fall to <body>.
    expect(screen.getByRole('alertdialog', { name: 'Disconnect cloud backup?' })).toContainElement(
      document.activeElement as HTMLElement,
    );
  });

  /*
   * The Sync row's four states (S26, S41, AC21).
   *
   * One row per line of copy a person can actually read, because "Not backed
   * up" is the sentence this whole lane exists to be able to say honestly.
   */
  const rows: ReadonlyArray<readonly [SyncFacet['state'], number, string]> = [
    ['checking', 0, 'Checking for changes…'],
    ['backedUp', 0, 'Backed up'],
    ['pending', 1, 'Backing up 1 change…'],
    ['pending', 2, 'Backing up 2 changes…'],
    ['queued', 1, 'Not backed up · 1 change'],
    ['failed', 3, 'Not backed up · 3 changes'],
    ['conflicted', 0, 'Needs your decision'],
  ];

  it.each(rows)('should say %s as “%s”', (state, pendingCount, copy) => {
    renderRegion(
      facet({
        kind: 'tau',
        phase: 'connected',
        url: 'https://api.tau.new/v1/git/p1.git',
      }),
      syncFacet({ state, pendingCount }),
    );

    expect(screen.getByRole('status')).toHaveTextContent(copy);
  });

  /*
   * D68: *Not backed up* is for revisions the server has not acknowledged. A
   * repository removed from the app refuses access with nothing waiting; a
   * deleted one answers not-found, which cannot be told from an unshared one.
   */
  it.each([
    ['forbidden', 'Backed up · Reconnect GitHub to keep backing up'],
    ['unauthorized', 'Backed up · Reconnect GitHub to keep backing up'],
    ['notFound', 'Not backed up'],
  ] as const)('should say a %s refusal with nothing waiting as “%s”', (reason, copy) => {
    renderRegion(
      facet({
        kind: 'git',
        provider: 'github',
        phase: 'connected',
        url: 'https://github.com/rifont/example.git',
      }),
      syncFacet({ state: 'failed', reason, pendingCount: 0 }),
    );

    expect(screen.getByText(copy, { exact: true })).toBeInTheDocument();
  });

  /* D100: signed out, this device withholds its GitHub credential; GitHub refused nothing. */
  it.each([
    [0, 'Backed up'],
    [1, 'Not backed up · 1 change'],
  ] as const)('should ask a signed-out viewer to sign in when %i changes wait, saying “%s”', (pendingCount, copy) => {
    renderRegion(
      facet({ kind: 'git', provider: 'github', phase: 'connected', url: 'https://github.com/rifont/example.git' }),
      syncFacet({
        state: 'failed',
        reason: 'unauthorized',
        pendingCount,
        error: 'Sign in to Tau to back up to GitHub.',
      }),
      { isSignedOut: true },
    );

    const row = screen.getByRole('status', { name: 'Backup status' });
    expect(within(row).getByText(copy, { exact: true })).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/auth/sign-in');
    expect(row).not.toHaveTextContent('Reconnect GitHub to keep backing up');
    expect(screen.queryByRole('button', { name: 'Reconnect GitHub' })).not.toBeInTheDocument();
  });

  it('should offer a signed-in viewer Reconnect GitHub for the same refusal (D68)', () => {
    renderRegion(
      facet({ kind: 'git', provider: 'github', phase: 'connected', url: 'https://github.com/rifont/example.git' }),
      syncFacet({ state: 'failed', reason: 'unauthorized', pendingCount: 0, error: 'GitHub refused the credential.' }),
      { isSignedOut: false },
    );

    const row = screen.getByRole('status', { name: 'Backup status' });
    expect(
      within(row).getByText('Backed up · Reconnect GitHub to keep backing up', { exact: true }),
    ).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Reconnect GitHub' })).toBeInTheDocument();
    expect(within(row).queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
  });

  it('says nothing about backup when the project has no remote', () => {
    renderRegion(facet());

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('says the device is offline beside a queue it cannot send', () => {
    renderRegion(
      facet({
        kind: 'tau',
        phase: 'connected',
        url: 'https://api.tau.new/v1/git/p1.git',
      }),
      syncFacet({ state: 'queued', pendingCount: 1, online: false }),
    );

    expect(screen.getByRole('status')).toHaveTextContent('Not backed up · 1 change');
    expect(screen.getByRole('status')).toHaveTextContent('Offline · backs up when you’re back online');
  });
});

/*
 * The three closeout pins for this region: a connection that leaves `connected`
 * keeps its verbs (C9), a refusal reaches a person with its reason and exactly
 * one action (C4/N3), and a plan that cannot sync is never offered a connect
 * (C5/N4).
 */
describe('RevisionSyncRegion with a moved GitHub repository (D11)', () => {
  const connectionId = githubConnectionIdSchema.parse('00000000-0000-4000-8000-000000000001');
  const bound = facet({
    kind: 'git',
    phase: 'connected',
    url: 'https://github.com/o/r.git',
    provider: 'github',
    repositoryId: githubRepositoryIdSchema.parse('99'),
  });
  const refused = syncFacet({
    state: 'failed',
    pendingCount: 1,
    error: 'The repository moved; confirm its new location before sending the credential there',
    reason: 'moved',
  });
  const renamed = {
    id: 99,
    name: 'renamed',
    fullName: 'octo/renamed',
    owner: { id: 10, login: 'octo', avatarUrl: null, type: 'User' },
    visibility: 'private',
    access: 'write',
    archived: false,
    disabled: false,
    description: null,
    defaultBranch: 'main',
    htmlUrl: 'https://github.com/octo/renamed',
    cloneUrl: 'https://github.com/octo/renamed.git',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    githubToken.mockResolvedValue({ accessToken: 'secret', expiresAt: '2026-09-14T00:00:00Z', generation: 3 });
    githubProjectBinding.set('p1', {
      connectionId,
      repositoryId: 99,
      repositoryUrl: 'https://github.com/o/r.git',
      generation: 3,
    });
    onTestFinished(() => {
      githubProjectBinding.remove('p1');
    });
  });

  it('should look the repository up by its id and re-point the remote only once the person confirms', async () => {
    const user = userEvent.setup();
    githubRepository.mockResolvedValue(renamed);
    const region = renderRegion(bound, refused, { projectId: 'p1' });

    const row = screen.getByRole('status', { name: 'Backup status' });
    expect(await within(row).findByText('This repository moved to octo/renamed.')).toBeInTheDocument();
    expect(githubRepository).toHaveBeenCalledWith(connectionId, 99);

    await user.click(within(row).getByRole('button', { name: 'Use new address' }));
    expect(region.connect).not.toHaveBeenCalled();
    expect(screen.getByText(/Back up to octo\/renamed from now on\?/u)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Use new address' }));

    await waitFor(() => {
      expect(region.connect).toHaveBeenCalledWith('git', 'https://github.com/octo/renamed.git', {
        authorization: expect.stringMatching(/^Basic /u) as unknown as string,
        provider: 'github',
        repositoryId: githubRepositoryIdSchema.parse('99'),
        connectionId,
        generation: 3,
        expiresAt: '2026-09-14T00:00:00Z',
        fetchOnly: false,
      });
    });
    /* The same connection, with a fresh token. */
    expect(githubToken).toHaveBeenCalledWith(connectionId, { repositoryId: 99, operation: 'read' });
  });

  it('should keep the remote when the person declines, and return focus to the offer', async () => {
    const user = userEvent.setup();
    githubRepository.mockResolvedValue(renamed);
    const region = renderRegion(bound, refused, { projectId: 'p1' });

    await user.click(await screen.findByRole('button', { name: 'Use new address' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(region.connect).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Use new address' })).toHaveFocus();
  });

  it('should say why when the repository cannot be looked up, and offer picking it again', async () => {
    githubRepository.mockRejectedValue(new GithubRequestError(404, 'GITHUB_NOT_FOUND_OR_DENIED'));
    renderRegion(bound, refused, { projectId: 'p1' });

    const row = screen.getByRole('status', { name: 'Backup status' });
    expect(
      await within(row).findByText(
        "GitHub didn't find this repository, or this connection can't access it. Check the Tau app's repository access on GitHub.",
      ),
    ).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Reconnect GitHub' })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Use new address' })).not.toBeInTheDocument();
  });

  it('should offer no move when GitHub still reports the bound address', async () => {
    githubRepository.mockResolvedValue({ ...renamed, cloneUrl: 'https://github.com/o/r.git' });
    renderRegion(bound, refused, { projectId: 'p1' });

    await waitFor(() => {
      expect(githubRepository).toHaveBeenCalledOnce();
    });
    const row = screen.getByRole('status', { name: 'Backup status' });
    expect(within(row).getByText(refused.error ?? '')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Use new address' })).not.toBeInTheDocument();
  });

  /* D99: GitHub serves a renamed repository's old address without redirecting, so no sync ever fails. */
  it('should offer the new address on a backed-up row when GitHub reports the repository renamed (D99)', async () => {
    githubRepository.mockResolvedValue(renamed);
    renderRegion(bound, syncFacet({ state: 'backedUp' }), { projectId: 'p1' });

    const row = screen.getByRole('status', { name: 'Backup status' });
    expect(await within(row).findByText('This repository moved to octo/renamed.')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Use new address' })).toBeInTheDocument();
  });

  it('should add nothing to a backed-up row whose address still holds (D99)', async () => {
    githubRepository.mockResolvedValue({ ...renamed, cloneUrl: 'https://github.com/o/r.git' });
    renderRegion(bound, syncFacet({ state: 'backedUp' }), { projectId: 'p1' });

    await waitFor(() => {
      expect(githubRepository).toHaveBeenCalledOnce();
    });
    const row = screen.getByRole('status', { name: 'Backup status' });
    expect(within(row).queryByText(/moved/u)).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Use new address' })).not.toBeInTheDocument();
  });
});

describe('RevisionSyncRegion refusals and plan gates', () => {
  const connected = facet({ kind: 'tau', phase: 'connected', url: 'https://api.tau.new/v1/git/p1.git' });

  it('centres the backup status and Manage on one line', () => {
    renderRegion(connected);
    const manage = screen.getByRole('button', { name: 'Manage' });
    expect(manage.parentElement).toBe(
      screen.getByRole('status', { name: 'Backup status' }).parentElement?.parentElement,
    );
    expect(manage.parentElement).toHaveClass('items-center');
  });

  it('keeps a commit affordance when a live connection leaves connected (C9)', () => {
    const region = renderRegion(connected);
    expect(screen.getByRole('button', { name: 'Manage' })).toBeInTheDocument();

    region.show(facet({ kind: 'tau', phase: 'failed', error: 'Sign in to back this project up to the cloud.' }));

    /* Before the fix this rendered three radios and *zero* buttons, so the
     * region was an inert dead end and focus fell to `<body>`. */
    expect(screen.getByRole('button', { name: 'Change backup' })).toBeInTheDocument();
    /* Policy rule 19 names six actions and *Retry* is the one for a failure with
       no class; *Try again* was a seventh word for the same verb, in the same
       region that already renders *Retry* from `syncFailureAction`. */
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  /*
   * Rule 19 asks for one action matching the failure's class on *every* surface
   * showing a remote failure, and a refused connect is one of them. Before
   * `RemoteFacet.reason` this block had only a sentence, so the `403
   * GIT_SYNC_NOT_ENTITLED` this closeout began with offered *Retry* on connect
   * and *Upgrade* on a push — the same refusal, two answers.
   */
  it.each([
    { reason: 'notEntitled', action: 'Pro Upgrade' },
    { reason: 'quota', action: 'Pro Upgrade' },
    { reason: 'unauthorized', action: 'Sign in' },
    { reason: 'rejected', action: 'Try again' },
    { reason: 'unknown', action: 'Try again' },
  ] as const)('classifies a refused connect as $reason and offers $action (rule 19)', ({ reason, action }) => {
    renderRegion(
      facet({ kind: 'tau', phase: 'failed', error: 'Syncing files to the cloud is a paid plan feature.', reason }),
    );

    const alert = screen.getByRole('alert', { name: 'Couldn’t start backing up' });
    expect(alert).toHaveTextContent('Syncing files to the cloud is a paid plan feature.');
    const actions = within(alert)
      .getAllByRole(action === 'Sign in' ? 'link' : 'button')
      .map((element) => element.textContent.trim());
    expect(actions).toStrictEqual([action]);
  });

  it('answers a failed connect in the vocabulary rule 19 allows (C4)', () => {
    renderRegion(facet({ kind: 'tau', phase: 'failed', error: 'This project isn’t in the cloud for this account.' }));

    const alert = screen.getByRole('alert', { name: 'Couldn’t start backing up' });
    expect(alert).toHaveTextContent('This project isn’t in the cloud for this account.');
    const actions = within(alert)
      .getAllByRole('button')
      .map((button) => button.textContent.trim());
    expect(actions).toStrictEqual(['Try again']);
  });

  it.each([
    { reason: 'unauthorized', role: 'link', action: 'Sign in', state: 'failed' },
    { reason: 'notEntitled', role: 'button', action: 'Pro Upgrade', state: 'failed' },
    { reason: 'quota', role: 'button', action: 'Pro Upgrade', state: 'failed' },
    /* D18: large files on a Git remote are not a plan problem. */
    { reason: 'largeFiles', role: 'button', action: 'Try again', state: 'failed' },
    { reason: 'rejected', role: 'button', action: 'Try again', state: 'failed' },
    { reason: 'unknown', role: 'button', action: 'Try again', state: 'failed' },
    /* W2: a `queued` refusal reads the same sentence and offers the same one
       verb as a `failed` one — the difference is only whether this device will
       retry by itself, which the row's *Offline* line says. */
    { reason: 'offline', role: 'button', action: 'Try again', state: 'queued' },
  ] as const)('renders the $reason reason with its one action (C4, N3)', ({ reason, role, action, state }) => {
    renderRegion(connected, syncFacet({ state, pendingCount: 2, error: 'The plan does not allow it.', reason }));

    const row = screen.getByRole('status', { name: 'Backup status' });
    expect(row).toHaveTextContent('The plan does not allow it.');
    expect(within(row).getByRole(role, { name: action })).toBeInTheDocument();
  });

  it('never parses the sentence: no reason means no invented action (C4)', () => {
    renderRegion(connected, syncFacet({ state: 'failed', pendingCount: 1, error: 'Something went wrong.' }));

    const row = screen.getByRole('status', { name: 'Backup status' });
    expect(row).toHaveTextContent('Something went wrong.');
    expect(within(row).queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers Available on Pro for Tau Cloud and a Git remote on every plan (C5, N4)', async () => {
    const user = userEvent.setup();
    const region = renderRegion(facet(), syncFacet(), { canSyncFiles: false });
    await openBackUp(user);

    expect(screen.getByRole('radio', { name: 'Tau' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'GitHub or another Git host' })).toBeEnabled();
    const upgrades = screen.getAllByRole('button', { name: /Available on Pro/u });
    expect(upgrades).toHaveLength(1);

    await user.click(upgrades[0]!);
    expect(region.upgrade).toHaveBeenCalled();
    /* The whole point of the gate: nothing is registered on the server. */
    expect(region.connect).not.toHaveBeenCalled();
  });

  /* Adaptive app deployment mode C2 (T-G2): an unresolved plan keeps the Tau preselection, cannot confirm it, says
   * which wait it is, offers no upgrade, and leaves Git usable. */
  it.each([
    ['checking', 'Checking your plan'],
    ['unavailable', 'Tau can’t check your plan with this server'],
    ['safe-mode', 'Not available in safe mode'],
  ] as const)('keeps Tau preselected but unconfirmable while the plan waits (%s)', async (wait, copy) => {
    const user = userEvent.setup();
    const retry = vi.fn();
    const region = renderRegion(facet(), syncFacet(), { canSyncFiles: false, planWait: { wait, retry } });
    await openBackUp(user);

    expect(screen.getByRole('radio', { name: 'Tau' })).toBeChecked();
    expect(screen.getByText(new RegExp(copy, 'u'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back up to the cloud' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Available on Pro/u })).not.toBeInTheDocument();
    expect(screen.queryByText(/included/u)).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'GitHub or another Git host' })).toBeEnabled();
    if (wait === 'unavailable') {
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      expect(retry).toHaveBeenCalled();
    }
    expect(region.connect).not.toHaveBeenCalled();
    expect(region.upgrade).not.toHaveBeenCalled();
  });

  /* D16: an entitled account is told what its plan includes, not what it withholds. */
  it('should name the included allowance on the Tau Cloud choice instead of a plan gate', async () => {
    renderRegion(facet(), syncFacet(), { storageLimitBytes: 1024 ** 3 });
    await openBackUp(userEvent.setup());

    expect(screen.getByRole('radio', { name: 'Tau' })).toBeEnabled();
    expect(screen.getByText('1 GB included')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Available on Pro/u })).not.toBeInTheDocument();
  });

  /* D18: the figure the usage route answered, in the words a later 413 quotes. */
  it('should show a free account’s usage as x of 1 GB', async () => {
    const user = userEvent.setup();
    renderRegion(facet({ kind: 'tau', phase: 'connected', storage: { used: 340 * 1024 ** 2, quota: 1024 ** 3 } }));

    expect(await openManage(user)).toHaveTextContent('340 MB of 1 GB');
  });

  /* RV-W8 F12: the used figure trims its zeros like the allowance does. */
  it('should read a full free plan as 1 GB of 1 GB', async () => {
    const user = userEvent.setup();
    renderRegion(facet({ kind: 'tau', phase: 'connected', storage: { used: 1024 ** 3 + 1, quota: 1024 ** 3 } }));

    const manage = await openManage(user);
    expect(manage).toHaveTextContent('1 GB of 1 GB');
    expect(within(manage).getByRole('meter', { name: 'Cloud storage used' })).toHaveAttribute('aria-valuenow', '100');
  });

  /* M8: retained packs were a debug figure; the line and Manage say nothing of them. */
  it('should draw no retained figure, even when packs are retained', async () => {
    const user = userEvent.setup();
    renderRegion(
      facet({
        kind: 'tau',
        phase: 'connected',
        storage: { used: 340 * 1024 ** 2, quota: 1024 ** 3, retained: 12 * 1024 ** 2 },
      }),
    );

    expect(await openManage(user)).not.toMatchTextContent(/kept for recovery/u);
  });

  /*
   * D17: the quota refusal's one action follows the viewer's relationship. The
   * owner who can grow the plan is offered Upgrade; an owner with no larger
   * plan (the pane withholds `onUpgrade`) and a collaborator get the sentence
   * and the file list alone.
   */
  describe('quota refusal by relationship (D17)', () => {
    const overQuota = facet({
      kind: 'tau',
      phase: 'connected',
      storage: { used: 1024 ** 3, quota: 1024 ** 3 },
      overQuota: ['inputs/enclosure-scan.step', 'inputs/reference.stl'],
    });
    const refused = (error: string): SyncFacet =>
      syncFacet({ state: 'failed', pendingCount: 1, error, reason: 'quota' });

    it('should offer the owner on Free exactly one action, Upgrade', () => {
      renderRegion(
        overQuota,
        refused('This push needs more room than your 1 GB storage plan has left, so it was not backed up.'),
        { role: 'owner' },
      );

      const row = screen.getByRole('status', { name: 'Backup status' });
      expect(row).toHaveTextContent('your 1 GB storage plan');
      expect(
        within(row)
          .getAllByRole('button')
          .map((button) => button.textContent.trim()),
      ).toStrictEqual(['Pro Upgrade']);
      expect(screen.getByText('These files don’t fit in your plan and aren’t backed up:')).toBeInTheDocument();
    });

    it('should give an owner on the top tier the file list and no plan action', () => {
      renderRegion(
        overQuota,
        refused(
          'This push needs more room than your 100 GB storage plan has left, so it was not backed up. Remove or stop tracking the largest files to make room.',
        ),
        { role: 'owner', onUpgrade: undefined },
      );

      const row = screen.getByRole('status', { name: 'Backup status' });
      expect(within(row).queryByRole('button')).not.toBeInTheDocument();
      expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
        'inputs/enclosure-scan.step',
        'inputs/reference.stl',
      ]);
    });

    /* RV-W8 F2: D20's ceiling is the same on every plan, so even an owner who could upgrade gets the list alone. */
    it('should give the repository ceiling the file list and no plan action, even for an owner on Free', () => {
      const region = renderRegion(
        overQuota,
        refused(
          'Tau: repository size limit exceeded — this push needs 5242880 bytes more than this repository may hold.',
        ),
        { role: 'owner' },
      );

      const row = screen.getByRole('status', { name: 'Backup status' });
      expect(within(row).queryByRole('button')).not.toBeInTheDocument();
      expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toStrictEqual([
        'inputs/enclosure-scan.step',
        'inputs/reference.stl',
      ]);
      expect(region.upgrade).not.toHaveBeenCalled();
    });

    it('should direct a write collaborator to the owner with no plan action', () => {
      const region = renderRegion(
        overQuota,
        refused(
          "This push needs more room than the project owner's storage plan has left, so it was not backed up. Ask the owner to make room.",
        ),
        { role: 'write' },
      );

      const row = screen.getByRole('status', { name: 'Backup status' });
      expect(row).toHaveTextContent('Ask the owner to make room.');
      expect(within(row).queryByRole('button', { name: /Upgrade/u })).not.toBeInTheDocument();
      expect(
        screen.getByText('These files don’t fit in the project owner’s plan and aren’t backed up:'),
      ).toBeInTheDocument();
      expect(region.upgrade).not.toHaveBeenCalled();
    });
  });

  it('should offer only Include chats in Manage', async () => {
    const user = userEvent.setup();
    const region = renderRegion(connected);

    const manage = await openManage(user);
    expect(within(manage).getAllByRole('switch')).toHaveLength(1);
    const chats = within(manage).getByRole('switch', { name: 'Include chats' });
    expect(chats).toBeChecked();
    expect(manage).not.toMatchTextContent(/Sync exports|GeoSpec/u);
    await user.click(chats);
    expect(region.setSyncChats).toHaveBeenCalledWith(false);
  });

  it('should omit export and candidate sharing options from Git backup settings', async () => {
    const user = userEvent.setup();
    renderRegion(facet({ kind: 'git', phase: 'connected', url: 'https://example.test/model.git' }));

    const manage = await openManage(user);
    expect(within(manage).queryByRole('switch')).not.toBeInTheDocument();
    expect(manage).not.toMatchTextContent(/Sync exports|GeoSpec/u);
    expect(within(manage).getByRole('button', { name: 'Change…' })).toBeInTheDocument();
  });
});

/**
 * Collaborators moved to Share (C4, Q5). The line keeps one fact about
 * them, for the owner who can see the listing: how many people share it.
 */
describe('RevisionSyncRegion collaborators', () => {
  const connected = facet({ kind: 'tau', phase: 'connected' });
  const sharedProject = projectIdSchema.parse('proj_SharedSharedShared100');

  const answer = (
    rows: readonly unknown[],
    invite?: { status: number; body: unknown },
    listing?: { status: number },
  ): ReturnType<typeof vi.fn> => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return { ok: true, status: 200, json: async () => ({ email: 'teammate@example.test', role: 'read' }) };
      }
      if (init?.method === 'POST') {
        const reply = invite ?? {
          status: 201,
          body: {
            email: 'teammate@example.test',
            role: 'write',
            token: 'tok_abcdef',
            expiresAt: '2026-10-02T00:00:00.000Z',
          },
        };
        return { ok: reply.status < 400, status: reply.status, json: async () => reply.body };
      }
      if (init?.method === 'DELETE') {
        return { ok: true, status: 204, json: async () => ({}) };
      }
      const status = listing?.status ?? 200;
      return { ok: status < 400, status, json: async () => rows };
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  beforeEach(() => {
    answer([]);
  });

  it('says how many people the owner shares the project with, and leaves the invite form to Share', async () => {
    const fetchMock = answer([
      { email: 'maya@example.test', role: 'write', status: 'accepted', expiresAt: '2026-10-02T00:00:00.000Z' },
      { email: 'sam@example.test', role: 'read', status: 'pending', expiresAt: '2026-10-02T00:00:00.000Z' },
      { email: 'old@example.test', role: 'read', status: 'revoked', expiresAt: '2026-10-02T00:00:00.000Z' },
    ]);
    renderRegion(connected, syncFacet({ state: 'backedUp' }), { role: 'owner', cloudProjectId: sharedProject });

    const backup = screen.getByRole('status', { name: 'Backup status' });
    expect(await within(backup).findByText('Shared with 2 people')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.test/v1/projects/${sharedProject}/collaborators`,
      expect.anything(),
    );
    expect(screen.queryByRole('textbox', { name: 'Email address' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Collaborators' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Email address' })).toBeNull();
  });

  it('says nothing about sharing when nobody else has access', async () => {
    const fetchMock = answer([]);
    renderRegion(connected, syncFacet({ state: 'backedUp' }), { role: 'owner', cloudProjectId: sharedProject });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(screen.queryByText(/^Shared with/u)).toBeNull();
  });

  /* Route-key cloud identity S2: the open copy's route key named the listing, and the API answered 404. */
  it('reads the count by the cloud project a working copy holds, and nothing before that is known', async () => {
    const copy = mintWorkingCopyFixture();
    const fetchMock = answer([
      { email: 'maya@example.test', role: 'write', status: 'accepted', expiresAt: '2026-10-02T00:00:00.000Z' },
    ]);
    renderRegion(connected, syncFacet({ state: 'backedUp' }), {
      role: 'owner',
      projectId: copy.routeKey,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    cleanup();

    renderRegion(connected, syncFacet({ state: 'backedUp' }), {
      role: 'owner',
      projectId: copy.routeKey,
      cloudProjectId: copy.projectId,
    });
    expect(await screen.findByText('Shared with 1 person')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.test/v1/projects/${copy.projectId}/collaborators`,
      expect.anything(),
    );
    expect(fetchMock.mock.calls.every(([url]) => !String(url).includes(copy.routeKey))).toBe(true);
    copy.forget();
  });

  /* N4: collaboration is a Tau Cloud fact, and the listing is the owner's. */
  it.each([
    {
      name: 'a GitHub backup',
      remote: facet({ kind: 'git', phase: 'connected', url: 'https://github.com/o/r.git', provider: 'github' }),
      role: 'owner',
    },
    { name: 'a write collaborator', remote: connected, role: 'write' },
    { name: 'a view-only collaborator', remote: connected, role: 'read' },
  ] as const)('reads no listing for $name', ({ remote, role }) => {
    const fetchMock = answer([]);
    renderRegion(remote, syncFacet({ state: 'backedUp' }), { role, cloudProjectId: sharedProject });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText(/^Shared with/u)).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Email address' })).toBeNull();
  });

  /* N1: the listing answered and did not name this project, which is what an
     owner's revoke looks like to a tab that is still open. */
  it('says so when access was revoked while the project was open', () => {
    renderRegion(connected, syncFacet({ state: 'backedUp' }), { role: 'revoked', projectId: 'proj_1' });

    /* A missing listing proves neither deletion nor an owner revocation. */
    const backup = screen.getByRole('status', { name: 'Backup status' });
    expect(backup).toHaveTextContent('Backup unavailable');
    expect(backup).toHaveTextContent(
      'This project was deleted from the cloud, or your access changed. Your history is still on this device.',
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Manage' })).toBeNull();
  });

  it('should preserve the deletion refusal when the cloud listing no longer names the project', () => {
    renderRegion(
      connected,
      syncFacet({
        state: 'failed',
        reason: 'notFound',
        error: 'This project has been deleted from the cloud.',
        pendingCount: 1,
      }),
      { role: 'revoked', projectId: 'proj_1' },
    );

    const backup = screen.getByRole('status', { name: 'Backup status' });
    expect(backup).toHaveTextContent('Backup unavailable');
    expect(backup).toHaveTextContent('This project has been deleted from the cloud.');
    expect(backup).toHaveTextContent('Your history is still on this device.');
    expect(backup).not.toHaveTextContent('The owner removed');
    expect(backup).not.toHaveTextContent('Ask them to add you again');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Manage' })).toBeNull();
  });

  it('never offers a view-only collaborator a push', () => {
    renderRegion(connected, syncFacet({ state: 'backedUp' }), { role: 'read', projectId: 'proj_1' });

    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Manage' })).toBeNull();
    expect(screen.getByText('View only')).toBeDefined();
  });
});

/** The round 19 layout and the W2a / HQ7 rows. */
describe('RevisionSyncRegion backup line', () => {
  const tau = facet({ kind: 'tau', phase: 'connected', url: 'https://api.tau.new/v1/git/p1.git' });

  /* W2a, I12: a damaged cloud copy is terminal; the one honest thing to offer is the truth. */
  it('says a damaged Tau Cloud copy stopped backing up, and offers no action it cannot keep', () => {
    renderRegion(
      tau,
      syncFacet({ state: 'failed', pendingCount: 2, reason: 'damaged', error: 'GIT_REPOSITORY_INCOMPLETE' }),
    );

    const backup = screen.getByRole('status', { name: 'Backup status' });
    expect(backup).toHaveTextContent(
      'Tau has to repair this project’s cloud backup before it can back up again. Nothing on this device is lost.',
    );
    expect(backup).not.toHaveTextContent('GIT_REPOSITORY_INCOMPLETE');
    expect(within(backup).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
  });

  /* I8: git that has not started for minutes is the host's state, said in the page's words; Try again makes one real
   * attempt even inside the host's wait (M4 review M2 (b)). */
  it('says git is not starting, in its own words, and offers Try again', async () => {
    const user = userEvent.setup();
    const { syncNow } = renderRegion(
      tau,
      syncFacet({ state: 'failed', pendingCount: 1, reason: 'engineUnavailable', error: undefined }),
    );

    const backup = screen.getByRole('status', { name: 'Backup status' });
    expect(backup).toHaveTextContent('Not saving · Git isn’t starting');
    expect(backup).toHaveTextContent(
      'Git isn’t starting on this device, so new versions aren’t saved or backed up. Tau tries again as you work, or when you press Try again; restarting Tau can help.',
    );
    await user.click(within(backup).getByRole('button', { name: 'Try again' }));
    expect(syncNow).toHaveBeenCalledOnce();
  });

  /* M4 review M2 (a): one backup that found git not starting is its own class; the host's sentence never shows. */
  it('says a backup found git not starting in the page’s words, never the host’s, and offers Try again', () => {
    renderRegion(
      tau,
      syncFacet({
        state: 'failed',
        pendingCount: 1,
        reason: 'engineWaiting',
        error: 'Native Git could not start; waiting before trying again.',
      }),
    );

    const backup = screen.getByRole('status', { name: 'Backup status' });
    expect(backup).toHaveTextContent(
      'Git didn’t start on this device, so this backup didn’t run. Tau tries again shortly, or press Try again.',
    );
    expect(backup).not.toHaveTextContent('Native Git');
    expect(within(backup).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  /* M4 review M2 (f): offline says why first, in the glyph and the copy, and the engine state waits. */
  it.each(['engineUnavailable', 'engineWaiting'] as const)('lets offline win over %s', (reason) => {
    renderRegion(
      tau,
      syncFacet({
        state: 'failed',
        pendingCount: 1,
        online: false,
        reason,
        error: 'Native Git could not start; waiting before trying again.',
      }),
    );

    const backup = screen.getByRole('status', { name: 'Backup status' });
    expect(backup).toHaveTextContent('Offline · backs up when you’re back online');
    expect(backup).not.toHaveTextContent('Git isn’t starting');
    expect(backup).not.toHaveTextContent('Git didn’t start');
    expect(backup).not.toHaveTextContent('Native Git');
    expect(screen.getByRole('region', { name: 'Backup' }).querySelector('.lucide-wifi-off')).not.toBeNull();
  });

  /* C4: the pane's last line, with no card, no heading and no Details (M8). */
  it('is one line with Manage, and no card, heading or Details', () => {
    renderRegion(tau, syncFacet({ state: 'backedUp' }));

    const line = screen.getByRole('region', { name: 'Backup' });
    expect(line).toHaveAttribute('data-slot', 'backup-line');
    expect(within(line).queryByRole('heading')).toBeNull();
    expect(line.querySelector('.bg-card, [data-slot="card"], section section')).toBeNull();
    expect(within(line).queryByRole('button', { name: 'Details' })).toBeNull();
    expect(within(line).getByRole('status', { name: 'Backup status' })).toHaveTextContent('Cloud·Backed up');
    expect(
      within(line)
        .getAllByRole('button')
        .map((button) => button.textContent.trim()),
    ).toStrictEqual(['Manage']);
  });

  it.each([
    { state: 'pending', online: true, says: 'Backing up…' },
    { state: 'queued', online: false, says: 'Offline · backs up when you’re back online' },
  ] as const)('offers no manual sync while $state: backup is continuous', ({ state, online, says }) => {
    renderRegion(tau, syncFacet({ state, online }));

    expect(screen.getByRole('status', { name: 'Backup status' })).toHaveTextContent(says);
    expect(screen.queryByRole('button', { name: /Sync now|Try again/u })).toBeNull();
  });

  it('opens Manage with the place, its state, Include chats, Change… and Disconnect…', async () => {
    const user = userEvent.setup();
    renderRegion(tau, syncFacet({ state: 'backedUp' }));

    const manage = await openManage(user);
    expect(manage).toHaveTextContent('Cloud');
    expect(manage).toHaveTextContent('Backed up');
    expect(within(manage).getByRole('switch', { name: 'Include chats' })).toBeInTheDocument();
    expect(
      within(manage)
        .getAllByRole('button')
        .map((button) => button.textContent.trim()),
    ).toStrictEqual(['Change…', 'Disconnect…']);
  });

  it('disconnects from Manage only after the dialog confirms, then hands focus back (I11, A1 item 2)', async () => {
    const user = userEvent.setup();
    const { disconnect } = renderRegion(tau, syncFacet({ state: 'backedUp' }));

    await user.click(within(await openManage(user)).getByRole('button', { name: 'Disconnect…' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Disconnect cloud backup?' });
    expect(dialog).toHaveTextContent('Your history stays on this device.');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(disconnect).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Manage' })).toHaveFocus();
    });

    await user.click(within(await openManage(user)).getByRole('button', { name: 'Disconnect…' }));
    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  /* HQ7: before the projection names the line, a backup verb could only fail after the gesture. */
  it('defers Change… and Disconnect… until the line is known', async () => {
    const user = userEvent.setup();
    renderRegion(
      facet({ kind: 'git', phase: 'connected', url: 'https://github.com/o/design.git', provider: 'github' }),
      syncFacet({ state: 'backedUp' }),
      { isLineKnown: false },
    );

    const manage = await openManage(user);
    expect(within(manage).getByRole('link', { name: 'Open on GitHub' })).toBeInTheDocument();
    expect(within(manage).queryByRole('button', { name: 'Change…' })).toBeNull();
    expect(within(manage).queryByRole('button', { name: /^Disconnect/u })).toBeNull();
  });
});
