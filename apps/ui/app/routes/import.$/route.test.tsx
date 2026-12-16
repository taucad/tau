import { createProjectFixture } from '@taucad/ui-core/lib/project.fixture';
import { githubConnectionIdSchema } from '@taucad/types/github-connection-id';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import { projectToManifest, serializeProjectManifest } from '@taucad/types';
import { largeObjectThresholdBytes, RevisionPortError } from '@taucad/revisions';
import type { GithubRepositorySelection } from '#components/github/github-repository-picker.js';
import { GithubRequestError } from '#lib/github-connections.js';
import type { getGitHubClient } from '#lib/github-api.js';
import { ImportChannelError } from '@taucad/ui-core/machines/import-staging';
import type * as ImportStagingModule from '@taucad/ui-core/machines/import-staging';
import ImportRoute from '#routes/import.$/route.js';
import { githubProjectBinding } from '@taucad/ui-core/lib/github-project-binding';
import type * as LinkedImportModule from '#lib/github-linked-import.js';
import type * as ReactRouterModule from 'react-router';

type GitHubApiClient = ReturnType<typeof getGitHubClient>;

const existingProjectId = 'proj_existing0000000000000';
const picker = vi.hoisted(() => ({ available: true as boolean | undefined }));
const slugs = vi.hoisted(() => ({
  byId: new Map<string, { workspaceSlug: string; projectSlug: string }>(),
}));
const linkedImport = vi.hoisted(() => ({ prepare: vi.fn() }));
const projects = vi.hoisted(() => ({ create: vi.fn(), held: vi.fn(async (): Promise<unknown[]> => []) }));
type RepositoryMetadata = Awaited<ReturnType<ReturnType<typeof getGitHubClient>['getRepository']>>;
const getRepository = vi.hoisted(() =>
  vi.fn<GitHubApiClient['getRepository']>(async () => {
    throw Object.assign(new Error('Not Found - https://docs.github.com/rest/repos/repos'), { status: 404 });
  }),
);
const listFiles = vi.hoisted(() => vi.fn(async (): Promise<Array<{ path: string; size: number }>> => []));
/* The file-manager worker's import channel: what the route asked it to plan. */
const importChannel = vi.hoisted(() => ({
  plan: vi.fn(),
  stage: vi.fn(async (_operationId: string, _scope: unknown, options: { target: string }) => ({
    files: 1,
    bytes: 1,
    inPlace: false,
    target: options.target,
  })),
}));
const listBranches = vi.hoisted(() =>
  vi.fn<GitHubApiClient['listBranches']>(async () => ({ branches: [], hasMore: false, endCursor: undefined })),
);
const repositoryMetadata: RepositoryMetadata = {
  avatarUrl: undefined,
  description: undefined,
  stars: 1,
  forks: 0,
  watchers: 0,
  license: undefined,
  defaultBranch: 'main',
  isPrivate: false,
  lastUpdated: '2026-10-01T00:00:00Z',
};

/* The route's `clientLoader`, evaluated against the router's own location so navigation re-derives it. */
vi.mock('react-router', async (importOriginal) => {
  const router = await importOriginal<typeof ReactRouterModule>();
  const { resolveImportRoute } = await import('#routes/import.$/import.utils.js');
  return {
    ...router,
    useLoaderData: () => {
      const location = router.useLocation();
      return resolveImportRoute(location.pathname.replace(/^\/import\/?/u, ''), location.search);
    },
  };
});
vi.mock('#lib/github-api.js', () => ({
  getGitHubClient: () => ({
    getRepository,
    listBranches,
    listFiles,
    getArchiveUrl: () => 'https://api.tau.test/v1/repositories/archive',
    getAuthHeaders: () => ({}),
  }),
}));
vi.mock('#hooks/use-file-manager.js', () => ({
  useOptionalFileManager: () => ({
    fileManagerRef: { getSnapshot: () => ({ context: { worker: {} } }) },
    whenServicesReady: async () => undefined,
  }),
}));
vi.mock('@taucad/ui-core/machines/import-staging', async (importOriginal) => ({
  ...(await importOriginal<typeof ImportStagingModule>()),
  openImportSession: () => ({
    plan: importChannel.plan,
    stage: importChannel.stage,
    handOff: async () => undefined,
    release: async () => undefined,
    discard: async () => undefined,
    sweep: async () => [],
    close: () => undefined,
  }),
}));
vi.mock('#hooks/use-projects.js', () => ({
  useProjects: () => ({ projects: [...slugs.byId.keys()].map((id) => ({ id })) }),
}));
vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({
    createProject: projects.create,
    getProjects: projects.held,
    prepareImportStaging: async () => ({
      location: { kind: 'home' },
      scope: { backend: 'opfs' },
      providerBasePath: 'part',
      owned: [],
    }),
    ownsImportStaging: async () => false,
  }),
}));
vi.mock('#hooks/use-project-creation-location-error.js', () => ({ useProjectCreationLocationError: () => vi.fn() }));
vi.mock('#hooks/use-project-slug-route.js', () => ({
  useProjectSlugs: (projectId: string | undefined) => {
    const found = projectId === undefined ? undefined : slugs.byId.get(projectId);
    return found === undefined ? { status: 'not-found' } : { status: 'resolved', value: found };
  },
}));
vi.mock('#components/desktop/open-in-desktop.js', () => ({
  OpenInDesktop: () => <p>Desktop handoff offer</p>,
}));
vi.mock('#routes/import.$/suggested-clones.js', () => ({ SuggestedClones: () => undefined }));
vi.mock('#routes/import.$/upload-card.js', () => ({ UploadCard: () => undefined }));
vi.mock('#lib/github-linked-import.js', async (importOriginal) => ({
  ...(await importOriginal<typeof LinkedImportModule>()),
  prepareLinkedGithubImport: linkedImport.prepare,
}));
vi.mock('#components/github/github-repository-picker.js', () => ({
  useGithubConnectionAvailable: () => picker.available,
  GithubRepositoryPicker: ({
    onSelect,
    shouldConnect,
  }: {
    onSelect: (selection: GithubRepositorySelection) => void;
    shouldConnect?: boolean;
  }) => (
    <>
      <button
        type='button'
        onClick={() => {
          onSelect(picked.selection);
        }}
      >
        Pick linked repository
      </button>
      {shouldConnect === true ? <p>GitHub connect started</p> : undefined}
    </>
  ),
}));

const manifest = serializeProjectManifest(
  projectToManifest(
    createProjectFixture({
      id: existingProjectId,
      name: 'Part',
      description: '',
      tags: [],
      assets: { main: { entryPath: 'main.scad' } },
    }),
  ),
);
const selection = {
  connection: {
    id: githubConnectionIdSchema.parse('00000000-0000-4000-8000-00000000000c'),
    subject: 7,
    login: 'octo',
    generation: 1,
  },
  installation: {
    id: 10,
    owner: { id: 10, login: 'octo', avatarUrl: null, type: 'User' },
    repositorySelection: 'all',
    suspended: false,
    permissions: { contents: 'write' },
  },
  repository: {
    id: 30,
    name: 'part',
    fullName: 'octo/part',
    owner: { id: 10, login: 'octo', avatarUrl: null, type: 'User' },
    visibility: 'private',
    access: 'write',
    archived: false,
    disabled: false,
    description: null,
    defaultBranch: 'main',
    htmlUrl: 'https://github.com/octo/part',
    cloneUrl: 'https://github.com/octo/part.git',
  },
  branch: { name: 'main', head: 'a'.repeat(40) },
  files: [
    { path: 'main.scad', mode: '100644', size: 10, oid: 'b'.repeat(40) },
    { path: 'tau.json', mode: '100644', size: 10, oid: 'c'.repeat(40) },
  ],
  manifest,
} satisfies GithubRepositorySelection;
/* What the page hands the worker for a linked import: plain data, no bytes of the repository. */
const linkedRequest = { name: 'octo/part', targetBranch: 'main' };
const picked: { selection: GithubRepositorySelection } = { selection };

const renderImport = async (url = '/import'): Promise<void> => {
  await act(async () => {
    render(
      <TooltipProvider>
        <MemoryRouter initialEntries={[url]}>
          <ImportRoute />
        </MemoryRouter>
      </TooltipProvider>,
    );
  });
};

describe('ImportRoute GitHub card', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    picker.available = true;
    slugs.byId.clear();
    localStorage.clear();
    picked.selection = selection;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should describe the picker and the public copy when GitHub connection is available', async () => {
    await renderImport();

    expect(screen.getByText('Link a repository or import a public copy.')).toBeInTheDocument();
  });

  it('should not promise the picker when the deployment has no GitHub App', async () => {
    picker.available = false;

    await renderImport();

    expect(screen.getByText('Import a copy of a public repository.')).toBeInTheDocument();
  });

  it('should offer to open a repository that is already a project instead of importing it again', async () => {
    slugs.byId.set(existingProjectId, { workspaceSlug: 'home', projectSlug: 'part' });
    githubProjectBinding.set(existingProjectId, {
      connectionId: githubConnectionIdSchema.parse('00000000-0000-4000-8000-000000000001'),
      repositoryId: selection.repository.id,
      repositoryUrl: selection.repository.cloneUrl,
      generation: 1,
    });
    await renderImport();

    await userEvent.click(screen.getByRole('button', { name: 'Pick linked repository' }));

    expect(screen.getByText('This repository is already a project on this device.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open project' })).toHaveAttribute('href', '/w/home/part');
    expect(screen.getByRole('button', { name: 'Import and link' })).toBeDisabled();
    expect(linkedImport.prepare).not.toHaveBeenCalled();
  });

  it("should find a repository's project by the working copy its binding is kept under (project identity W5, audit row 19)", async () => {
    const user = userEvent.setup();
    const copyKey = 'wc_linkedcopy00000000000';
    picked.selection = {
      ...selection,
      connection: {
        ...selection.connection,
        id: githubConnectionIdSchema.parse('00000000-0000-4000-8000-000000000001'),
      },
    };
    /* A row whose key is minted: its binding is that working copy's, never its project id's. */
    githubProjectBinding.set(copyKey, {
      connectionId: githubConnectionIdSchema.parse('00000000-0000-4000-8000-000000000001'),
      repositoryId: selection.repository.id,
      repositoryUrl: selection.repository.cloneUrl,
      generation: 1,
    });
    projects.held.mockResolvedValueOnce([
      {
        projectId: 'proj_linkedproject0000000',
        library: { workingCopyId: copyKey, projectId: 'proj_linkedproject0000000', lastActivityAt: 1 },
        slugs: { workspaceSlug: 'home', projectSlug: 'linked' },
      },
    ]);
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));
    await user.click(screen.getByRole('button', { name: 'Import and link' }));

    await waitFor(() => {
      expect(projects.held).toHaveBeenCalled();
    });
    expect(linkedImport.prepare).not.toHaveBeenCalled();
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('should label the linked main file control', async () => {
    await renderImport();

    await userEvent.click(screen.getByRole('button', { name: 'Pick linked repository' }));

    expect(screen.getByRole('group', { name: 'Main file' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import and link' })).toBeEnabled();
  });

  it('should point a repository GitHub cannot show publicly to the account picker', async () => {
    await renderImport('/import/github.com/octo/private');
    expect(screen.getByText('Desktop handoff offer')).toBeInTheDocument();

    expect(
      await screen.findByText("Tau couldn't find a public repository at this address.", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Check the public repository address or choose a repository from your GitHub account.'),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Choose a private repository from GitHub' }));

    expect(await screen.findByRole('button', { name: 'Pick linked repository' })).toBeInTheDocument();
    expect(screen.queryByText('Desktop handoff offer')).not.toBeInTheDocument();
  });

  it('should name the default branch the import falls back to when the public branch list fails', async () => {
    getRepository.mockResolvedValueOnce({
      avatarUrl: undefined,
      description: undefined,
      stars: 0,
      forks: 0,
      watchers: 0,
      license: undefined,
      defaultBranch: 'trunk',
      isPrivate: false,
      lastUpdated: '2026-10-01T00:00:00Z',
    });
    listBranches.mockRejectedValueOnce(new Error('GitHub answered 502'));

    await renderImport('/import/github.com/octo/part');

    expect(
      await screen.findByText(/^Couldn’t list branches\. Import will use the/u, {}, { timeout: 3000 }),
    ).toHaveTextContent('Couldn’t list branches. Import will use the trunk branch.');
    expect(listBranches).toHaveBeenCalledWith(expect.objectContaining({ owner: 'octo', repo: 'part' }));
  });

  it('should not offer the account picker for a missing repository when the deployment has no GitHub App', async () => {
    picker.available = false;
    await renderImport('/import/github.com/octo/missing');

    expect(
      await screen.findByRole('alert', { name: 'Couldn’t open this repository' }, { timeout: 3000 }),
    ).toHaveTextContent('Check the public repository address.');
    expect(screen.queryByText(/choose a repository from your GitHub account/u)).not.toBeInTheDocument();
  });

  it('should not blame the address when GitHub rate-limits public reads', async () => {
    getRepository.mockRejectedValueOnce(
      Object.assign(new Error('API rate limit exceeded for 203.0.113.7.'), { status: 403 }),
    );
    await renderImport('/import/github.com/octo/part');

    const notice = await screen.findByRole('alert', { name: 'Couldn’t open this repository' }, { timeout: 3000 });

    expect(
      screen.getByText(
        'GitHub’s limit for public reads was reached. Try again in a few minutes, or choose a repository from your GitHub account.',
      ),
    ).toBeVisible();
    expect(notice).not.toMatchTextContent(/repository address/u);
  });

  it('should explain a branch list this server is not configured to provide', async () => {
    getRepository.mockResolvedValueOnce(repositoryMetadata);
    listBranches.mockRejectedValueOnce(
      Object.assign(new Error('GitHub branch listing is not configured on this server.'), {
        status: 503,
        code: 'GITHUB_API_TOKEN_UNAVAILABLE',
      }),
    );
    await renderImport('/import/github.com/octo/part');

    const status = await screen.findByText(/isn’t set up to list branches/u, {}, { timeout: 3000 });

    expect(status).toHaveTextContent(
      'This server isn’t set up to list branches, so import will use the main branch. Its administrator can enable branch listing with GITHUB_API_TOKEN.',
    );
    expect(screen.queryByRole('alert', { name: 'Couldn’t open this repository' })).not.toBeInTheDocument();
    expect(screen.queryByText(/repository address/u)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start import' })).toBeEnabled();
  });

  it('should explain a repository too large to import instead of asking to check the source', async () => {
    /* The worker refuses the archive by the gateway's size answer. */
    importChannel.plan.mockRejectedValueOnce(
      new ImportChannelError('The repository download is larger than the gateway admits.', 'archiveTooLarge'),
    );
    const user = userEvent.setup();
    getRepository.mockResolvedValueOnce(repositoryMetadata);
    await renderImport('/import/github.com/KittyCAD/modeling-app');
    const start = await screen.findByRole('button', { name: 'Start import' });
    await waitFor(
      () => {
        expect(start).toBeEnabled();
      },
      { timeout: 3000 },
    );

    await user.click(start);

    expect(await screen.findByRole('alert', { name: 'Repository too large' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'This repository exceeds the size limit for GitHub imports. Import one of its folders, choose a smaller branch, or download the repository and import the files you need from your computer.',
      ),
    ).toBeVisible();
    expect(screen.queryByText(/Check the source/u)).not.toBeInTheDocument();
    expect(
      screen.getByText('Import failed (download): The repository download is larger than the gateway admits.'),
    ).toBeInTheDocument();
  });

  it('should import the folder named in the address, and stop its download when cancelled', async () => {
    importChannel.plan.mockReturnValueOnce(
      new Promise(() => {
        /* The download is still running when the test looks. */
      }),
    );
    const user = userEvent.setup();
    getRepository.mockResolvedValueOnce(repositoryMetadata);
    listFiles.mockResolvedValueOnce([
      { path: 'README.md', size: 10 },
      { path: 'public/kcl-samples/gear/main.kcl', size: 20 },
      { path: 'rust/kcl-lib/tests/ops.snap', size: 30 },
    ]);
    await renderImport('/import/github.com/KittyCAD/modeling-app?path=public/kcl-samples');
    const start = await screen.findByRole('button', { name: 'Start import' });
    await waitFor(
      () => {
        expect(start).toBeEnabled();
      },
      { timeout: 3000 },
    );

    expect(screen.getByRole('button', { name: 'Folder public/kcl-samples' })).toBeVisible();
    await user.click(start);

    /* The worker downloads the gateway's archive itself and plans only the folder: the page holds neither. */
    await waitFor(() => {
      expect(importChannel.plan).toHaveBeenCalledWith(
        {
          kind: 'archive',
          provider: 'github',
          url: 'https://api.tau.test/v1/repositories/archive',
          name: 'KittyCAD/modeling-app',
          headers: {},
        },
        expect.objectContaining({ root: 'public/kcl-samples' }),
      );
    });

    /* Cancelling the download ends the actor, which stops the plan in the worker. */
    const [, { signal }] = importChannel.plan.mock.calls.at(-1) as [unknown, { signal: AbortSignal }];
    expect(signal.aborted).toBe(false);
    await user.click(await screen.findByRole('button', { name: 'Cancel import' }));
    await waitFor(() => {
      expect(signal.aborted).toBe(true);
    });
  });

  /* A link the route cannot import lands on the form holding it, never on the crash page (E11, E13). */
  it('should hold an address it cannot import in the URL field and say why it cannot be reviewed', async () => {
    await renderImport('/import/https://gitlab.com/gitlab-org/gitlab');

    const url = screen.getByRole('textbox', { name: 'Public repository URL' });
    expect(url).toHaveValue('https://gitlab.com/gitlab-org/gitlab');
    expect(url).toHaveAttribute('aria-invalid', 'true');
    expect(
      screen.getByText('Enter a github.com repository address, like https://github.com/owner/repo.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review repository' })).toBeDisabled();
  });

  it('should review a URL only on submission and restore its draft and focus after cancellation', async () => {
    const user = userEvent.setup();
    await renderImport();
    expect(screen.queryByText('Desktop handoff offer')).not.toBeInTheDocument();
    const url = screen.getByRole('textbox', { name: 'Public repository URL' });
    const review = screen.getByRole('button', { name: 'Review repository' });
    expect(review).toBeDisabled();
    await user.type(url, 'https://example.com/owner/repo');
    expect(review).toBeDisabled();
    await user.clear(url);
    await user.type(url, 'https://github.com/octo/part');
    expect(review).toBeEnabled();
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 600);
      });
    });
    expect(getRepository).not.toHaveBeenCalled();

    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Review repository' })).toBeInTheDocument();
    expect(
      await screen.findByText("Tau couldn't find a public repository at this address.", {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    expect(getRepository).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Desktop handoff offer')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start import' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    const restoredUrl = await screen.findByRole('textbox', { name: 'Public repository URL' });
    expect(restoredUrl).toHaveValue('https://github.com/octo/part');
    await waitFor(() => {
      expect(restoredUrl).toHaveFocus();
    });

    await user.click(screen.getByRole('button', { name: 'Review repository' }));
    expect(await screen.findByRole('heading', { name: 'Review repository' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(await screen.findByRole('button', { name: 'Clear URL' }));
    expect(screen.getByRole('textbox', { name: 'Public repository URL' })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'Public repository URL' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Review repository' })).toBeDisabled();
  });

  it('should review and resubmit a bare GitHub address after cancellation', async () => {
    const user = userEvent.setup();
    await renderImport();
    await user.type(screen.getByRole('textbox', { name: 'Public repository URL' }), 'github.com/octo/part');
    expect(screen.getByRole('button', { name: 'Review repository' })).toBeEnabled();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Review repository' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('textbox', { name: 'Public repository URL' })).toHaveValue(
      'https://github.com/octo/part',
    );
    await user.click(screen.getByRole('button', { name: 'Review repository' }));
    expect(await screen.findByRole('heading', { name: 'Review repository' })).toBeInTheDocument();
  });

  it('should keep linked setup consequences visible and require a nonblank branch', async () => {
    const user = userEvent.setup();
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));
    expect(screen.queryByRole('textbox', { name: 'Public repository URL' })).not.toBeInTheDocument();
    expect(screen.getByText('octo using GitHub’s no-reply address.')).toBeInTheDocument();
    expect(screen.getByText('private')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Include chats' })).toBeChecked();
    await user.clear(screen.getByRole('textbox', { name: 'Branch name' }));
    await user.type(screen.getByRole('textbox', { name: 'Branch name' }), '   ');
    expect(screen.getByRole('button', { name: 'Import and link' })).toBeDisabled();
    expect(linkedImport.prepare).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Public repository URL' })).toHaveFocus();
    });
  });

  it('should show linked import recovery with diagnostics behind details', async () => {
    const user = userEvent.setup();
    linkedImport.prepare.mockRejectedValueOnce(new Error('Git fetch failed: connection reset'));
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));
    await user.click(screen.getByRole('button', { name: 'Import and link' }));
    expect(await screen.findByRole('alert', { name: 'Import interrupted' })).toBeInTheDocument();
    expect(
      screen.getByText('Import and link did not finish. Review the details, then try Import and link again.'),
    ).toBeVisible();
    expect(screen.getByText('Git fetch failed: connection reset')).not.toBeVisible();
    await user.click(screen.getByText('Details'));
    expect(screen.getByText('Git fetch failed: connection reset')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Import and link' })).toBeEnabled();
  });

  it('should drop a refusal of the old branch name once the name is edited', async () => {
    const user = userEvent.setup();
    linkedImport.prepare.mockRejectedValueOnce(new Error('GitHub already has a different branch named main.'));
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));
    await user.click(screen.getByRole('button', { name: 'Import and link' }));
    expect(await screen.findByRole('alert', { name: 'Import interrupted' })).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Branch name' }), '-tau');

    expect(screen.queryByRole('alert', { name: 'Import interrupted' })).not.toBeInTheDocument();
  });
  it('should headline a branch name GitHub already holds as a refusal, not an interruption (R4)', async () => {
    const user = userEvent.setup();
    linkedImport.prepare.mockRejectedValueOnce(
      new RevisionPortError('REMOTE_REF_CONFLICT', 'GitHub already has a different branch named audit-g1.'),
    );
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));
    const branch = screen.getByRole('textbox', { name: 'Branch name' });
    await user.clear(branch);
    await user.type(branch, 'audit-g1');

    await user.click(screen.getByRole('button', { name: 'Import and link' }));

    expect(await screen.findByRole('alert', { name: 'This branch name is taken on GitHub' })).toBeInTheDocument();
    expect(screen.getByText('Choose another branch name.')).toBeVisible();
    expect(screen.queryByRole('alert', { name: 'Import interrupted' })).not.toBeInTheDocument();
    expect(screen.queryByText(/did not finish/u)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import and link' })).toBeEnabled();

    await user.type(branch, '-2');

    expect(screen.queryByRole('alert', { name: 'This branch name is taken on GitHub' })).not.toBeInTheDocument();
  });

  it('should headline the reviewed branch moving on GitHub as a change to review again (R4)', async () => {
    const user = userEvent.setup();
    linkedImport.prepare.mockRejectedValueOnce(
      new RevisionPortError('REMOTE_REF_CONFLICT', 'GitHub already has a different branch named main.'),
    );
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));

    await user.click(screen.getByRole('button', { name: 'Import and link' }));

    expect(await screen.findByRole('alert', { name: 'This repository changed on GitHub' })).toBeInTheDocument();
    expect(screen.getByText('Choose the repository again to review its latest commit.')).toBeVisible();
    expect(screen.queryByRole('alert', { name: 'Import interrupted' })).not.toBeInTheDocument();
  });

  it.each([
    {
      cause: 'removed',
      code: 'GITHUB_CONNECTION_NOT_FOUND',
      title: 'GitHub account no longer connected',
      message: 'Choose octo/part again from a connected account.',
      action: 'Choose repository again',
      connects: false,
    },
    {
      cause: 'lapsed',
      code: 'GITHUB_RECONNECT_REQUIRED',
      title: 'GitHub connection needs renewing',
      message: 'Connect GitHub again, then choose octo/part.',
      action: 'Connect GitHub again',
      connects: true,
    },
  ])(
    'should offer the fix for a $cause account rather than another Import and link (R23)',
    async ({ code, title, message, action, connects }) => {
      const user = userEvent.setup();
      linkedImport.prepare.mockRejectedValueOnce(new GithubRequestError(401, code));
      await renderImport();
      await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));

      await user.click(screen.getByRole('button', { name: 'Import and link' }));

      expect(await screen.findByRole('alert', { name: title })).toBeInTheDocument();
      expect(screen.getByText(message)).toBeVisible();
      expect(screen.queryByRole('alert', { name: 'Import interrupted' })).not.toBeInTheDocument();
      expect(screen.queryByText(/try Import and link again/u)).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: action }));

      expect(screen.queryByRole('heading', { name: 'Review linked import' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Pick linked repository' })).toBeInTheDocument();
      expect(screen.queryByText('GitHub connect started') !== null).toBe(connects);
    },
  );

  it.each([
    {
      blocker: 'an invalid tau.json',
      blocked: { ...selection, manifest: new TextEncoder().encode('{') },
    },
    {
      blocker: 'a large ordinary Git blob',
      blocked: {
        ...selection,
        files: [
          ...selection.files,
          { path: 'scan.stl', mode: '100644', size: largeObjectThresholdBytes, oid: 'd'.repeat(40) },
        ],
      },
    },
  ] satisfies Array<{ blocker: string; blocked: GithubRepositorySelection }>)(
    'should list no setup change while $blocker blocks the review (R5)',
    async ({ blocked }) => {
      picked.selection = blocked;
      await renderImport();

      await userEvent.click(screen.getByRole('button', { name: 'Pick linked repository' }));

      expect(screen.getByRole('alert', { name: 'Repository needs attention' })).toBeInTheDocument();
      expect(screen.queryByText('Setup change')).not.toBeInTheDocument();
      expect(screen.queryByText('Writes')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Import and link' })).toBeDisabled();
    },
  );

  it('should give a legacy linked repository a fresh local identity and canonical setup declaration', async () => {
    const user = userEvent.setup();
    const sourceId = 'proj_123456789012345678901';
    const source = JSON.parse(new TextDecoder().decode(manifest)) as Record<string, unknown>;
    const legacyBytes = new TextEncoder().encode(
      JSON.stringify({
        ...source,
        $schema: 'https://tau.new/schemas/tau-schema-v1.json',
        id: sourceId,
      }),
    );
    picked.selection = {
      ...selection,
      manifest: legacyBytes,
      connection: {
        ...selection.connection,
        id: githubConnectionIdSchema.parse('00000000-0000-4000-8000-000000000001'),
      },
    };
    linkedImport.prepare.mockResolvedValueOnce({ request: linkedRequest, generation: 1 });
    projects.create.mockImplementationOnce(async ({ id }: { id: string }) => ({
      id,
      slugs: { workspaceSlug: 'home', projectSlug: 'part' },
    }));
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));
    await user.click(screen.getByRole('button', { name: 'Import and link' }));
    await waitFor(() => {
      expect(projects.create).toHaveBeenCalled();
    });
    const created = projects.create.mock.calls[0]?.[0] as { id: string };
    expect(created.id).toMatch(/^proj_[A-Za-z0-9]{21}$/u);
    expect(created.id).not.toBe(sourceId);
    const prepared = linkedImport.prepare.mock.calls[0]?.[0] as { manifest: Uint8Array<ArrayBuffer> };
    expect(JSON.parse(new TextDecoder().decode(prepared.manifest))).toEqual(source);
    expect(JSON.parse(new TextDecoder().decode(legacyBytes))).toMatchObject({ id: sourceId });
  });

  it('should not call the project this import just wrote already a project on this device (R12)', async () => {
    const user = userEvent.setup();
    /* The project binding stores the connection, whose id is a UUID. */
    picked.selection = {
      ...selection,
      connection: {
        ...selection.connection,
        id: githubConnectionIdSchema.parse('00000000-0000-4000-8000-000000000001'),
      },
    };
    linkedImport.prepare.mockResolvedValueOnce({ request: linkedRequest, generation: 1 });
    projects.create.mockImplementationOnce(async ({ id }: { id: string }) => {
      /* Discovery lists the new project before the route has left the review. */
      slugs.byId.set(id, { workspaceSlug: 'home', projectSlug: 'part' });
      return { id, slugs: { workspaceSlug: 'home', projectSlug: 'part' } };
    });
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));
    expect(screen.queryByText('This repository is already a project on this device.')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Import and link' }));

    await waitFor(() => {
      expect(projects.create).toHaveBeenCalled();
      const created = projects.create.mock.calls[0]?.[0] as { id: string };
      expect(created.id).toMatch(/^proj_[A-Za-z0-9]{21}$/u);
    });
    expect(await screen.findByRole('button', { name: 'Importing and linking…' })).toBeDisabled();
    expect(screen.queryByText('This repository is already a project on this device.')).not.toBeInTheDocument();
  });

  it('should have the worker fetch and stage a linked repository, creating the project from that staging (D12, I6)', async () => {
    const user = userEvent.setup();
    picked.selection = {
      ...selection,
      connection: {
        ...selection.connection,
        id: githubConnectionIdSchema.parse('00000000-0000-4000-8000-000000000001'),
      },
    };
    linkedImport.prepare.mockResolvedValueOnce({ request: linkedRequest, generation: 1 });
    projects.create.mockImplementationOnce(async ({ id }: { id: string }) => ({
      id,
      slugs: { workspaceSlug: 'home', projectSlug: 'part' },
    }));
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));

    await user.click(screen.getByRole('button', { name: 'Import and link' }));

    await waitFor(() => {
      expect(projects.create).toHaveBeenCalled();
    });
    expect(importChannel.stage.mock.calls[0]?.[2]).toMatchObject({ target: 'part', linked: linkedRequest });
    const created = projects.create.mock.calls[0]?.[0] as {
      files: Record<string, unknown>;
      staging?: { operationId: string; providerBasePath: string };
    };
    /* The page hands over no file, and no `.git`: the commit takes them from the staging. */
    expect(created.files).toEqual({});
    expect(created.staging).toMatchObject({
      operationId: importChannel.stage.mock.calls[0]?.[0],
      providerBasePath: 'part',
    });
  });

  it("should headline a taken branch the worker's fetch refused over the import channel (R4)", async () => {
    const user = userEvent.setup();
    linkedImport.prepare.mockResolvedValueOnce({ request: linkedRequest, generation: 1 });
    importChannel.stage.mockRejectedValueOnce(
      new ImportChannelError('GitHub already has a different branch named audit-g1.', undefined, 'REMOTE_REF_CONFLICT'),
    );
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));
    const branch = screen.getByRole('textbox', { name: 'Branch name' });
    await user.clear(branch);
    await user.type(branch, 'audit-g1');

    await user.click(screen.getByRole('button', { name: 'Import and link' }));

    expect(await screen.findByRole('alert', { name: 'This branch name is taken on GitHub' })).toBeInTheDocument();
    expect(projects.create).not.toHaveBeenCalled();
  });

  it.each([
    {
      code: 'REMOTE_REAUTHORIZATION_REQUIRED',
      title: 'GitHub connection needs renewing',
      message: 'GitHub did not accept this account’s access to octo/part. Connect GitHub again, then choose it.',
      action: 'Connect GitHub again',
      connects: true,
    },
    {
      code: 'REMOTE_FORBIDDEN',
      title: 'GitHub refused this repository',
      message: 'The connected account can no longer read octo/part. Check its access on GitHub, then choose it again.',
      action: 'Choose repository again',
      connects: false,
    },
    {
      code: 'REMOTE_NOT_FOUND',
      title: 'Repository not found on GitHub',
      message: 'octo/part was removed, renamed or is no longer shared with this account. Choose the repository again.',
      action: 'Choose repository again',
      connects: false,
    },
  ])(
    "should offer the fix when the worker's fetch was answered $code, rather than another Import and link",
    async ({ code, title, message, action, connects }) => {
      const user = userEvent.setup();
      linkedImport.prepare.mockResolvedValueOnce({ request: linkedRequest, generation: 1 });
      importChannel.stage.mockRejectedValueOnce(new ImportChannelError('The remote refused.', undefined, code));
      await renderImport();
      await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));

      await user.click(screen.getByRole('button', { name: 'Import and link' }));

      expect(await screen.findByRole('alert', { name: title })).toBeInTheDocument();
      expect(screen.getByText(message)).toBeVisible();
      expect(screen.queryByRole('alert', { name: 'Import interrupted' })).not.toBeInTheDocument();
      expect(projects.create).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: action }));

      expect(screen.getByRole('button', { name: 'Pick linked repository' })).toBeInTheDocument();
      expect(screen.queryByText('GitHub connect started') !== null).toBe(connects);
    },
  );

  it("should stop the worker's stage, and its fetch, when the route leaves mid-import", async () => {
    const user = userEvent.setup();
    linkedImport.prepare.mockResolvedValueOnce({ request: linkedRequest, generation: 1 });
    const staged = Promise.withResolvers<AbortSignal | undefined>();
    importChannel.stage.mockImplementationOnce(
      async (_operationId: string, _scope: unknown, options: { target: string; signal?: AbortSignal }) => {
        staged.resolve(options.signal);
        /* As the worker answers once it has stopped: a refusal, which lets the import's lock go. */
        const stopped = Promise.withResolvers<never>();
        options.signal?.addEventListener('abort', () => {
          stopped.reject(new ImportChannelError('The import was cancelled.'));
        });
        return stopped.promise;
      },
    );
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));
    await user.click(screen.getByRole('button', { name: 'Import and link' }));
    const signal = await staged.promise;
    expect(signal?.aborted).toBe(false);

    cleanup();

    expect(signal?.aborted).toBe(true);
    expect(projects.create).not.toHaveBeenCalled();
  });

  /* The fixture's declaration, spelled differently: four-space indent, keys reordered, no trailing newline, a default spelled out. */
  const respelled = (): Uint8Array<ArrayBuffer> => {
    const { $schema, ...rest } = JSON.parse(new TextDecoder().decode(manifest)) as Record<string, unknown>;
    return new TextEncoder().encode(JSON.stringify({ ...rest, syncChats: true, $schema }, undefined, 4));
  };

  it.each([
    { held: 'canonical', bytes: () => manifest },
    { held: 'respelled but equal', bytes: respelled },
  ])('should commit a $held repository tau.json as authored, with no setup change rewriting it', async ({ bytes }) => {
    const user = userEvent.setup();
    const authored = bytes();
    picked.selection = {
      ...selection,
      manifest: authored,
      connection: {
        ...selection.connection,
        id: githubConnectionIdSchema.parse('00000000-0000-4000-8000-000000000001'),
      },
    };
    linkedImport.prepare.mockResolvedValueOnce({ request: linkedRequest, generation: 1 });
    projects.create.mockImplementationOnce(async ({ id }: { id: string }) => ({
      id,
      slugs: { workspaceSlug: 'home', projectSlug: 'part' },
    }));
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));
    /* The review says what the setup revision writes. */
    expect(screen.queryByText(/Add or update/u)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Import and link' }));

    await waitFor(() => {
      expect(projects.create).toHaveBeenCalled();
    });
    const created = projects.create.mock.calls[0]?.[0] as { staging: { manifestBytes?: Uint8Array<ArrayBuffer> } };
    const prepared = linkedImport.prepare.mock.calls[0]?.[0] as { manifest: Uint8Array<ArrayBuffer> };
    /* The setup revision is handed the repository's own bytes (so it writes none), and the create commits them. */
    expect(new TextDecoder().decode(prepared.manifest)).toBe(new TextDecoder().decode(authored));
    expect(new TextDecoder().decode(created.staging.manifestBytes)).toBe(new TextDecoder().decode(authored));
  });

  it('should write the canonical tau.json in the setup revision and commit it when the declaration changes', async () => {
    const user = userEvent.setup();
    picked.selection = {
      ...selection,
      manifest: respelled(),
      connection: {
        ...selection.connection,
        id: githubConnectionIdSchema.parse('00000000-0000-4000-8000-000000000001'),
      },
    };
    linkedImport.prepare.mockResolvedValueOnce({ request: linkedRequest, generation: 1 });
    projects.create.mockImplementationOnce(async ({ id }: { id: string }) => ({
      id,
      slugs: { workspaceSlug: 'home', projectSlug: 'part' },
    }));
    await renderImport();
    await user.click(screen.getByRole('button', { name: 'Pick linked repository' }));
    /* Turning chat sync off is a change to the declaration. */
    await user.click(screen.getByRole('checkbox', { name: 'Include chats' }));
    expect(screen.getByText(/Add or update/u)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Import and link' }));

    await waitFor(() => {
      expect(projects.create).toHaveBeenCalled();
    });
    const created = projects.create.mock.calls[0]?.[0] as {
      project: Parameters<typeof projectToManifest>[0];
      staging: { manifestBytes?: Uint8Array<ArrayBuffer> };
    };
    const prepared = linkedImport.prepare.mock.calls[0]?.[0] as { manifest: Uint8Array<ArrayBuffer> };
    const canonical = new TextDecoder().decode(serializeProjectManifest(projectToManifest(created.project)));
    expect(created.project.syncChats).toBe(false);
    expect(new TextDecoder().decode(prepared.manifest)).toBe(canonical);
    expect(new TextDecoder().decode(created.staging.manifestBytes)).toBe(canonical);
  });
});
