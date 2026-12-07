// @vitest-environment jsdom
import { createProjectFixture } from '@taucad/ui-core/lib/project.fixture';
import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BoundFunctions, queries } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { projectIdSchema, projectToManifest, projectManifestSchemaUrl } from '@taucad/types';
import { ProjectLibrary } from '#components/project-library/project-library.js';
import { TooltipProvider } from '@taucad/ui/components/tooltip';
import type * as AlertDialogModule from '@taucad/ui/components/alert-dialog';
import { WaitClockProvider } from '@taucad/ui/hooks/use-wait-clock';
import { PhoneTopBarContext } from '#components/layout/page-header.js';
import { cookieName } from '@taucad/ui-core/constants/cookie.constants';
import type { CloudProject } from '#hooks/use-cloud-projects.js';
import { createProjectListItemFixture } from '@taucad/project-library/runtime/project-library.fixture';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import type { PendingProjectRecovery } from '@taucad/project-library/types/pending-project-operation.types';
import type { PermanentDeleteOutcome } from '@taucad/project-library/runtime/project-library-commands';
import {
  projectLocationDescriptor,
  projectLocationFullLabel,
} from '@taucad/files-ui/utils/project-creation-location.utils';
import { formatRelativeTime } from '@taucad/ui-core/utils/date.utils';
import type {
  AwayCopyEntry,
  ProjectDiscoveryConflict,
  WorkspaceBindingRepairGroup,
} from '@taucad/project-library/runtime/project-library-storage';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';

const routerContent = createContext<React.ReactNode>(null);

function RouterContent(): React.ReactNode {
  return useContext(routerContent);
}

function TestRouter({
  children,
  initialEntries = ['/projects'],
}: React.PropsWithChildren<{ readonly initialEntries?: string[] }>): React.JSX.Element {
  const [router] = useState(() => createMemoryRouter([{ path: '*', Component: RouterContent }], { initialEntries }));
  return (
    <routerContent.Provider value={children}>
      <RouterProvider router={router} />
    </routerContent.Provider>
  );
}

const makeProject = (projectId: string, name: string, directory = `/${projectId}`): ProjectListItem =>
  createProjectListItemFixture({
    projectId: projectIdSchema.parse(projectId),
    name,
    description: `${name} description`,
    locator: { backend: 'indexeddb', storageRootKey: 'indexeddb:tau-', relativeDirectory: directory },
  });

const mockProjects = [
  makeProject('proj_aaaaaaaaaaaaaaaaaaaaa', 'Gearbox Alpha', '/gearbox-alpha'),
  makeProject('proj_bbbbbbbbbbbbbbbbbbbbb', 'Bracket Beta', '/bracket-beta'),
];

const createUseProjectsResult = () => ({
  projects: mockProjects,
  conflicts: [] as ProjectDiscoveryConflict[],
  recoveries: [] as PendingProjectRecovery[],
  workspaceBindingRepairs: [] as WorkspaceBindingRepairGroup[],
  awayCopies: [] as AwayCopyEntry[],
  isLoading: false,
  error: undefined as Error | undefined,
  retry: vi.fn(),
  deleteProject: vi.fn(async () => true),
  verifyProjectQuiescent: vi.fn(async () => undefined),
  duplicateProject: vi.fn(),
  restoreProject: vi.fn(),
  permanentlyDeleteProject: vi.fn(
    async (_projectId: string): Promise<PermanentDeleteOutcome> => ({ status: 'deleted' }),
  ),
  updateName: vi.fn(),
  adoptProject: vi.fn(async () => undefined),
  repairProject: vi.fn(async () => undefined),
  deleteProjectCopy: vi.fn(async (): Promise<PermanentDeleteOutcome> => ({ status: 'deleted' })),
});
let mockUseProjectsResult = createUseProjectsResult();
/** Projects in this device's Trash: answered only to a listing whose scope holds them. */
let mockTrashedProjects: ProjectListItem[] = [];

/** What `useProjects` was last asked for, so the trashed view is observable. */
const useProjectsOptions: Array<{ scope?: 'live' | 'trash' | 'all' } | undefined> = [];
vi.mock('#hooks/use-projects.js', () => ({
  useProjects: (options?: { scope?: 'live' | 'trash' | 'all' }) => {
    useProjectsOptions.push(options);
    const scope = options?.scope ?? 'live';
    if (scope === 'trash') {
      return { ...mockUseProjectsResult, projects: mockTrashedProjects };
    }
    return scope === 'all'
      ? { ...mockUseProjectsResult, projects: [...mockUseProjectsResult.projects, ...mockTrashedProjects] }
      : mockUseProjectsResult;
  },
}));

const { mockDiscardRecovery, mockRepairWorkspaceBindings, mockCancelled, mockDismissCancelledDelete } = vi.hoisted(
  () => ({
    mockDiscardRecovery: vi.fn(async () => undefined),
    /* FW3: the deletes a replay cancelled, as the library publishes them. */
    mockCancelled: { deletes: [] as unknown[] },
    mockDismissCancelledDelete: vi.fn(),
    mockRepairWorkspaceBindings: vi.fn(async () => ({
      repairedProjectCount: 47,
      removedWorkspaceIds: ['wsp_previous'],
      skipped: [],
    })),
  }),
);
vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({
    createProject: vi.fn(),
    discardRecovery: mockDiscardRecovery,
    repairWorkspaceBindings: mockRepairWorkspaceBindings,
    cancelledDeletes: mockCancelled.deletes,
    dismissCancelledDelete: mockDismissCancelledDelete,
  }),
}));

const { mockCloseProject, mockToastSuccess, mockToastError, mockToastWarning, mockToastInfo } = vi.hoisted(() => ({
  mockToastInfo: vi.fn(),
  mockCloseProject: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
  mockToastWarning: vi.fn(),
}));

vi.mock('#hooks/use-sidebar-status.js', () => ({
  useSidebarCommands: () => ({ closeProject: mockCloseProject }),
}));
vi.mock('@taucad/ui/components/sonner', () => ({
  toast: { success: mockToastSuccess, error: mockToastError, warning: mockToastWarning, info: mockToastInfo },
}));

type DialogQueries = BoundFunctions<typeof queries>;

/* FW8: what each committed render of an alert dialog shows, from its first render to the one before it unmounts. */
type DialogRender = Readonly<{ title: string; description: string; text: string }>;
const { dialogRenders } = vi.hoisted(() => ({ dialogRenders: [] as DialogRender[] }));
const readDialog = (dialog: HTMLElement): DialogRender => ({
  title: dialog.querySelector('[data-slot="alert-dialog-title"]')?.textContent ?? '',
  description: dialog.querySelector('[data-slot="alert-dialog-description"]')?.textContent ?? '',
  text: dialog.textContent,
});
vi.mock('@taucad/ui/components/alert-dialog', async (importOriginal) => {
  const actual = await importOriginal<typeof AlertDialogModule>();
  function RecordedAlertDialogContent(
    props: React.ComponentProps<typeof actual.AlertDialogContent>,
  ): React.JSX.Element {
    const element = useRef<HTMLDivElement>(null);
    /* No dependency list: once per commit, after the DOM holds that render's words. */
    useLayoutEffect(() => {
      if (element.current) {
        dialogRenders.push(readDialog(element.current));
      }
    });
    return <actual.AlertDialogContent {...props} ref={element} />;
  }
  return { ...actual, AlertDialogContent: RecordedAlertDialogContent };
});

vi.mock('#hooks/use-kernel.js', () => ({
  useKernel: () => ({ kernel: 'replicad', setKernel: vi.fn() }),
}));

const mockSetCookie = vi.fn();
let mockCookieValues: Record<string, unknown> = {};
vi.mock('#hooks/use-cookie.js', () => ({
  // Stateful like the real hook: each cookie keeps its own value, and a write re-renders.
  useCookie: (name: string, defaultValue: unknown) => {
    const [value, setValue] = useState(() => mockCookieValues[name] ?? defaultValue);
    return [
      value,
      (next: unknown) => {
        mockCookieValues[name] = next;
        mockSetCookie(name, next);
        setValue(next);
      },
    ];
  },
}));

vi.mock('#components/chat/chat-textarea.js', () => ({
  ChatTextarea: () => <textarea aria-label='chat input' />,
}));

vi.mock('#components/chat/new-project-chat-composer.js', () => ({
  NewProjectChatComposer: () => <div data-testid='new-project-chat-composer' />,
}));

vi.mock('#hooks/active-chat-provider.js', () => ({
  ChatComposerProvider: ({ children }: { readonly children: React.ReactNode }): React.ReactNode => children,
}));

vi.mock('#components/inline-text-editor.js', () => ({
  InlineTextEditor: ({ value }: { readonly value: string }) => <span>{value}</span>,
}));

vi.mock('#components/project-library/project-action-dropdown.js', () => ({
  ProjectActionDropdown: ({
    project,
    actions,
  }: {
    readonly project: ProjectListItem;
    readonly actions: {
      readonly handleDelete: (project: ProjectListItem) => void;
      readonly handlePermanentlyDelete: (project: ProjectListItem) => void;
    };
  }) => (
    <button
      type='button'
      onClick={() => {
        if (project.deletedAt === undefined) {
          actions.handleDelete(project);
        } else {
          actions.handlePermanentlyDelete(project);
        }
      }}
    >
      {`${project.deletedAt === undefined ? 'Trash' : 'Delete permanently'} ${project.name}`}
    </button>
  ),
}));

vi.mock('#hooks/use-file-manager.js', () => {
  // Stable like the provider's memoized value: thumbnails are observed per record client and watch.
  const missing = Object.assign(new Error('not found'), { code: 'ENOENT' });
  const fileManager = {
    client: { readFile: vi.fn().mockRejectedValue(missing) },
    recordFiles: { readFile: vi.fn().mockRejectedValue(missing) },
    watchRecordFile: () => ({
      ready: Promise.resolve(),
      closed: new Promise<never>(() => {
        // Never closes.
      }),
      dispose: () => undefined,
    }),
    contentService: undefined,
  };
  return {
    useFileManager: () => fileManager,
    SharedWorkerGate: ({ children }: { readonly children: React.ReactNode }): React.ReactNode => children,
    HomeFileManagerProvider: ({ children }: { readonly children: React.ReactNode }): React.ReactNode => children,
  };
});

/* D20: the Tau Cloud listing, scripted rather than fetched. */
const { cloudListing, mockOpenCloudProject } = vi.hoisted(() => ({
  cloudListing: {
    isFailed: false,
    isFetching: false,
    /* Paused: offline, react-query holds the request, so the listing is neither settled, fetching nor failed. */
    isPaused: false,
    /* W9 R5: safe mode, which makes no Tau Cloud read. */
    isSafeMode: false,
    current: [] as CloudProject[],
    openOverride: undefined as ((entry: CloudProject) => Promise<void>) | undefined,
    retry: vi.fn(),
  },
  mockOpenCloudProject: vi.fn(async () => undefined),
}));
vi.mock('#hooks/use-cloud-project-preview.js', () => ({
  useCloudProjectPreview: () => ({ url: undefined, isLoading: false, isFailed: false, retry: vi.fn() }),
}));
vi.mock('#hooks/use-cloud-projects.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useCloudProjects: () => ({
    projects: cloudListing.current,
    isSettled: !cloudListing.isSafeMode && !cloudListing.isFetching && !cloudListing.isFailed && !cloudListing.isPaused,
    isFailed: cloudListing.isFailed,
    isFetching: cloudListing.isFetching,
    cloud: cloudListing.isSafeMode
      ? 'safe-mode'
      : cloudListing.isFailed
        ? 'failed'
        : cloudListing.isFetching
          ? 'fetching'
          : 'ready',
    retry: cloudListing.retry,
  }),
}));
vi.mock('#hooks/use-open-cloud-project.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useOpenCloudProject: () => cloudListing.openOverride ?? mockOpenCloudProject,
}));
vi.mock('#hooks/use-resolved-auth.js', () => ({ useResolvedAuth: () => 'authed' }));
/* eslint-disable-next-line @typescript-eslint/naming-convention -- `window.ENV`'s keys are the deployment's own environment variable names. */
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'https://api.test' } }));

vi.mock('#hooks/use-cad-preview.js', () => ({
  CadPreviewProvider: ({ children }: { readonly children: React.ReactNode }): React.ReactNode => children,
}));

vi.mock('#components/cad-preview.js', () => ({
  CadPreviewViewer: () => <div data-testid='cad-preview-viewer' />,
}));

/** Opens the Filter control unless it is open, and picks one of its rows by its label, in a group when named. */
const pickFilterOption = async (label: string, group?: string): Promise<void> => {
  const filter = screen.getByRole('button', { name: 'Filter' });
  if (filter.getAttribute('aria-expanded') !== 'true') {
    fireEvent.click(filter);
  }
  const list = await screen.findByRole('listbox');
  const scope = group === undefined ? list : within(list).getByRole('group', { name: group });
  fireEvent.click(within(scope).getByRole('option', { name: new RegExp(`^${label}`, 'u') }));
};

describe('ProjectLibrary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        public observe() {
          /* No viewport in jsdom; thumbnail query is independently mocked. */
        }
        public disconnect() {
          /* No observer registration to release in this fixture. */
        }
      },
    );
    mockCookieValues = {};
    mockUseProjectsResult = createUseProjectsResult();
    mockTrashedProjects = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(cloudListing.current)),
    );
    cloudListing.current = [];
    cloudListing.isFailed = false;
    cloudListing.isFetching = false;
    cloudListing.isPaused = false;
    cloudListing.isSafeMode = false;
    cloudListing.openOverride = undefined;
  });

  describe('table dialog lifetime', () => {
    let client: QueryClient;
    beforeEach(() => {
      client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
      mockCookieValues = { [cookieName.projectViewMode]: 'table' };
      cloudListing.current = [
        {
          id: 'proj_ddddddddddddddddddddd',
          name: 'Hinge Delta',
          role: 'owner',
          cloudState: 'active',
          canDeleteCloud: true,
        },
      ];
    });
    afterEach(() => {
      cleanup();
      client.clear();
    });

    const tableView = () => (
      <TestRouter>
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </QueryClientProvider>
      </TestRouter>
    );

    it.each(['parent rerender', 'cloud query refresh', 'search settlement'])(
      'should retain the same dialog and Cancel focus across %s',
      async (refresh) => {
        const user = userEvent.setup();
        const view = render(tableView());
        const search = screen.getByRole('searchbox', { name: 'Search projects' });
        const trigger = screen.getByRole('button', { name: 'Actions for Hinge Delta' });
        await user.click(trigger);
        await user.click(screen.getByRole('menuitem', { name: 'Delete cloud copy…' }));
        const dialog = await screen.findByRole('alertdialog', { name: 'Delete the cloud copy of “Hinge Delta”?' });
        const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
        expect(cancel).toHaveFocus();

        if (refresh === 'search settlement') {
          // Deliver the pending URL/search update after the dialog has opened.
          fireEvent.change(search, { target: { value: 'Hinge' } });
          await waitFor(() => {
            expect(search).toHaveValue('Hinge');
          });
        } else {
          if (refresh === 'cloud query refresh') {
            cloudListing.isFetching = true;
            view.rerender(tableView());
            cloudListing.current = cloudListing.current.map((project) => ({ ...project, updatedAt: 42 }));
            cloudListing.isFetching = false;
          }
          view.rerender(tableView());
        }

        expect(screen.queryByRole('alertdialog')).toBe(dialog);
        expect(cancel).toHaveFocus();
        await user.click(cancel);
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
        await waitFor(() => {
          expect(trigger).toHaveFocus();
        });
        expect(mockOpenCloudProject).not.toHaveBeenCalled();
        expect(globalThis.fetch).not.toHaveBeenCalled();
      },
    );

    it('should use the current local and cloud callbacks after their dependencies change', async () => {
      const view = render(tableView());
      const previousDelete = mockUseProjectsResult.deleteProject;
      const nextDelete = vi.fn(async () => true);
      const nextOpen = vi.fn(async () => undefined);
      mockUseProjectsResult = { ...mockUseProjectsResult, deleteProject: nextDelete };
      cloudListing.openOverride = nextOpen;
      view.rerender(tableView());

      fireEvent.click(screen.getByRole('button', { name: 'Trash Gearbox Alpha' }));
      fireEvent.click(screen.getByRole('button', { name: 'Open Hinge Delta' }));
      await waitFor(() => {
        expect(nextDelete).toHaveBeenCalledExactlyOnceWith(mockProjects[0]!.id);
        expect(nextOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'Hinge Delta' }));
      });
      expect(previousDelete).not.toHaveBeenCalled();
      expect(mockOpenCloudProject).not.toHaveBeenCalled();
    });
  });

  // ── D20: one list, local and Tau Cloud ──────────────────────────────────────
  describe('one list with Tau Cloud (D20)', () => {
    const renderLibrary = (): void => {
      render(
        <TestRouter>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </TestRouter>,
      );
    };

    it('should preserve local projects while reporting a failed cloud catalog', () => {
      cloudListing.isFailed = true;
      renderLibrary();
      expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t load cloud projects');
      expect(screen.getByRole('button', { name: 'Try loading cloud projects again' })).toBeEnabled();
      expect(screen.getByRole('link', { name: 'Open Gearbox Alpha' })).toBeInTheDocument();
    });

    it('should not claim an empty library while cloud discovery is pending or failed', () => {
      mockUseProjectsResult.projects = [];
      cloudListing.isFetching = true;
      const view = render(
        <TestRouter>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </TestRouter>,
      );
      expect(screen.queryByText('No projects yet')).not.toBeInTheDocument();
      expect(screen.getByText('Loading cloud projects…')).toBeInTheDocument();
      cloudListing.isFetching = false;
      cloudListing.isFailed = true;
      view.rerender(
        <TestRouter>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </TestRouter>,
      );
      expect(screen.queryByText('No projects yet')).not.toBeInTheDocument();
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });

    it('should list local-only, both and Tau-Cloud-only projects in the same grid, with no second section', () => {
      cloudListing.current = [
        { id: 'proj_aaaaaaaaaaaaaaaaaaaaa', name: 'Gearbox Alpha', role: 'owner' },
        { id: 'proj_ddddddddddddddddddddd', name: 'Hinge Delta', role: 'owner' },
      ];
      renderLibrary();

      expect(screen.getByRole('link', { name: 'Open Gearbox Alpha' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open Bracket Beta' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Open Hinge Delta' })).toBeInTheDocument();
      /* Both: the Tau Cloud glyph, once. */
      expect(screen.getAllByText('Also in the cloud')).toHaveLength(1);
      expect(screen.queryByText('Backed up in the cloud. This device does not have it yet.')).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'From the cloud' })).toBeNull();
    });

    it('should mark each row local, both or Tau Cloud only', () => {
      mockCookieValues = { [cookieName.projectViewMode]: 'table' };
      cloudListing.current = [
        { id: 'proj_aaaaaaaaaaaaaaaaaaaaa', name: 'Gearbox Alpha', role: 'owner' },
        { id: 'proj_ddddddddddddddddddddd', name: 'Hinge Delta', role: 'owner' },
      ];
      renderLibrary();

      expect(screen.getByRole('row', { name: /Gearbox Alpha/u })).toHaveTextContent('Also in the cloud');
      expect(screen.getByRole('row', { name: /Bracket Beta/u })).not.toHaveTextContent('Also in the cloud');
      const cloudOnly = screen.getByRole('row', { name: /Hinge Delta/u });
      expect(cloudOnly).toHaveTextContent('Cloud');
      expect(cloudOnly).not.toHaveTextContent('Backed up on');
      expect(within(cloudOnly).getByRole('button', { name: 'Open Hinge Delta' })).toBeInTheDocument();
    });

    /* OQ7: the mark is each copy's own connection, read from its row, and the catalogue's only while that is unknown. */
    it('should mark a copy whose own git config names no cloud repository as not in the cloud', () => {
      mockCookieValues = { [cookieName.projectViewMode]: 'table' };
      cloudListing.current = [{ id: 'proj_aaaaaaaaaaaaaaaaaaaaa', name: 'Gearbox Alpha', role: 'owner' }];
      mockUseProjectsResult = {
        ...createUseProjectsResult(),
        projects: [
          { ...mockProjects[0]!, cloudRemote: false },
          { ...mockProjects[1]!, cloudRemote: true },
        ],
      };
      renderLibrary();

      expect(screen.getByRole('row', { name: /Gearbox Alpha/u })).not.toHaveTextContent('Also in the cloud');
      expect(screen.getByRole('row', { name: /Bracket Beta/u })).toHaveTextContent('Also in the cloud');
    });

    /* OQ5: a project whose only copy is in a folder that is not connected keeps its cloud row, which says where. */
    it.each(['grid', 'table'])('should say in %s where a cloud row’s away copy is', (viewMode) => {
      mockCookieValues = { [cookieName.projectViewMode]: viewMode };
      cloudListing.current = [{ id: 'proj_ddddddddddddddddddddd', name: 'Hinge Delta', role: 'owner' }];
      mockUseProjectsResult = {
        ...createUseProjectsResult(),
        awayCopies: [
          {
            workingCopyId: workingCopyIdSchema.parse('wc_hingeaway000000000000'),
            projectId: projectIdSchema.parse('proj_ddddddddddddddddddddd'),
            place: 'Drive/hinge-delta',
          },
        ],
      };
      renderLibrary();

      expect(screen.getByText('In Drive/hinge-delta · Not connected')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Open Hinge Delta' })).toBeInTheDocument();
    });

    it.each(['grid', 'table'])('should carry pending cloud rows in %s without any Open action', (viewMode) => {
      mockCookieValues = { [cookieName.projectViewMode]: viewMode };
      cloudListing.current = [
        {
          id: 'proj_aaaaaaaaaaaaaaaaaaaaa',
          name: 'Gearbox Alpha',
          role: 'owner',
          cloudState: 'deleting',
          canDeleteCloud: false,
        },
        {
          id: 'proj_ddddddddddddddddddddd',
          name: 'Hinge Delta',
          role: 'owner',
          cloudState: 'deleting',
          canDeleteCloud: false,
        },
      ];
      renderLibrary();
      expect(screen.queryByRole('link', { name: 'Open Gearbox Alpha' })).not.toBeInTheDocument();
      if (viewMode === 'grid') {
        expect(screen.getByRole('button', { name: 'Open Gearbox Alpha' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Open Hinge Delta' })).toBeDisabled();
      } else {
        expect(screen.getByRole('button', { name: 'Deleting cloud copy… Hinge Delta' })).toBeDisabled();
      }
      expect(screen.getByRole('button', { name: 'Actions for Hinge Delta' })).toBeInTheDocument();
      expect(screen.getAllByText('Deleting cloud copy…').length).toBeGreaterThanOrEqual(2);
      expect(mockOpenCloudProject).not.toHaveBeenCalled();
    });

    it('should never offer a project in this device’s Trash as Tau Cloud’s alone', () => {
      mockTrashedProjects = [
        { ...makeProject('proj_ddddddddddddddddddddd', 'Hinge Delta', '/hinge-delta'), deletedAt: 5 },
      ];
      cloudListing.current = [{ id: 'proj_ddddddddddddddddddddd', name: 'Hinge Delta', role: 'owner' }];
      renderLibrary();

      expect(screen.queryByRole('button', { name: 'Open Hinge Delta' })).toBeNull();
      expect(screen.queryByText('Hinge Delta')).toBeNull();
    });

    it('should open a Tau-Cloud-only project by cloning it under the remote’s id', async () => {
      cloudListing.current = [{ id: 'proj_ddddddddddddddddddddd', name: 'Hinge Delta', role: 'owner' }];
      renderLibrary();

      const open = screen.getByRole('button', { name: 'Open Hinge Delta' });
      expect(open).toHaveClass('absolute', 'inset-0');
      expect(open.parentElement).toHaveClass('hover:border-foreground/30');
      fireEvent.click(open);

      await waitFor(() => {
        expect(mockOpenCloudProject).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'proj_ddddddddddddddddddddd', name: 'Hinge Delta' }),
        );
      });
    });

    it('should say it is opening, and be busy, while the clone runs', async () => {
      let finish: () => void = () => undefined;
      mockOpenCloudProject.mockImplementationOnce(
        async () =>
          new Promise<undefined>((resolve) => {
            finish = () => {
              resolve(undefined);
            };
          }),
      );
      cloudListing.current = [{ id: 'proj_ddddddddddddddddddddd', name: 'Hinge Delta', role: 'owner' }];
      renderLibrary();

      fireEvent.click(screen.getByRole('button', { name: 'Open Hinge Delta' }));

      const opening = await screen.findByRole('button', { name: 'Opening… Hinge Delta' });
      expect(opening).toHaveAttribute('aria-busy', 'true');
      expect(opening).toBeDisabled();
      fireEvent.click(opening);
      expect(mockOpenCloudProject).toHaveBeenCalledOnce();
      finish();
      expect(await screen.findByRole('button', { name: 'Open Hinge Delta' })).toHaveAttribute('aria-busy', 'false');
    });

    it('should say whose a shared Tau-Cloud-only project is before it is opened', () => {
      cloudListing.current = [{ id: 'proj_ddddddddddddddddddddd', name: 'Reference Jig', role: 'read' }];
      renderLibrary();

      mockCookieValues = { [cookieName.projectViewMode]: 'table' };
      cloudListing.current = [{ id: 'proj_ddddddddddddddddddddd', name: 'Reference Jig', role: 'read' }];
      renderLibrary();

      const card = screen.getByRole('row', { name: /Reference Jig/u });
      expect(card).toHaveTextContent('Can view');
      expect(card).not.toHaveTextContent('Not on this device yet.');
    });

    it('should show a Tau-Cloud-only project instead of the empty state when this device has none', () => {
      mockUseProjectsResult = { ...createUseProjectsResult(), projects: [] };
      cloudListing.current = [{ id: 'proj_ddddddddddddddddddddd', name: 'Hinge Delta', role: 'owner' }];
      renderLibrary();

      expect(screen.getByRole('button', { name: 'Open Hinge Delta' })).toBeInTheDocument();
      expect(screen.queryByText('No projects yet')).toBeNull();
    });

    it('should leave Tau-Cloud-only projects out of the table’s selection', () => {
      mockCookieValues = { [cookieName.projectViewMode]: 'table' };
      cloudListing.current = [{ id: 'proj_ddddddddddddddddddddd', name: 'Hinge Delta', role: 'owner' }];
      renderLibrary();

      /* Two local rows can be selected; the Tau Cloud row has nothing here to trash. */
      expect(screen.getAllByRole('checkbox', { name: 'Select row' })).toHaveLength(2);
      expect(screen.getByRole('button', { name: 'Open Hinge Delta' })).toBeInTheDocument();
    });

    it('should select only this device’s projects on Select all', () => {
      mockCookieValues = { [cookieName.projectViewMode]: 'table' };
      cloudListing.current = [{ id: 'proj_ddddddddddddddddddddd', name: 'Hinge Delta', role: 'owner' }];
      renderLibrary();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));

      expect(screen.getByRole('button', { name: 'Move to Trash 2' })).toBeInTheDocument();
      expect(within(screen.getByRole('row', { name: /Hinge Delta/u })).queryByRole('checkbox')).toBeNull();
    });

    it('counts completed bulk trash results before reporting partial success', async () => {
      mockCookieValues = { [cookieName.projectViewMode]: 'table' };
      const deleteProject = vi
        .fn(async () => true)
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);
      mockUseProjectsResult = { ...createUseProjectsResult(), deleteProject };
      renderLibrary();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
      fireEvent.click(screen.getByRole('button', { name: 'Move to Trash 2' }));
      fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Move to Trash' }));

      await waitFor(() => {
        expect(deleteProject).toHaveBeenCalledTimes(2);
        expect(mockToastWarning).toHaveBeenCalledWith('Moved 1 project to Trash; 1 failed');
      });
      expect(mockToastSuccess).not.toHaveBeenCalled();
    });
  });

  it('should render the projects heading and every project from useProjects', () => {
    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Projects' })).toBeInTheDocument();
    expect(screen.getByText('Gearbox Alpha')).toBeInTheDocument();
    expect(screen.getByText('Bracket Beta')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Location: Home in this browser')).toHaveLength(2);
    expect(screen.getByText('gearbox-alpha')).toBeInTheDocument();
    expect(screen.getByText('bracket-beta')).toBeInTheDocument();
  });

  /* Every new project starts from Home, so the library's New project leads there,
   * and Home itself, where the composer already is, shows no second copy. */
  it('leads New project to Home on /projects and drops it on Home', () => {
    const { unmount } = render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );
    expect(screen.getByRole('link', { name: 'New project' })).toHaveAttribute('href', '/');
    unmount();

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary headingLevel={2} />
        </TooltipProvider>
      </TestRouter>,
    );
    expect(screen.queryByRole('link', { name: 'New project' })).not.toBeInTheDocument();
  });

  it('keeps same-named projects distinct with their directory slug', () => {
    mockUseProjectsResult = {
      ...createUseProjectsResult(),
      // Same display name — only the slug tells the two rows apart (F5).
      projects: [
        makeProject('proj_aaaaaaaaaaaaaaaaaaaaa', 'Gearbox Alpha', '/gearbox-alpha'),
        makeProject('proj_ccccccccccccccccccccc', 'Gearbox Alpha', '/gearbox-alpha-1'),
      ],
    };
    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getAllByText('Gearbox Alpha')).toHaveLength(2);
    expect(screen.getByText('gearbox-alpha')).toBeInTheDocument();
    expect(screen.getByText('gearbox-alpha-1')).toBeInTheDocument();
  });

  it('shows project recovery without hiding usable projects or offering adoption', () => {
    mockUseProjectsResult = {
      ...createUseProjectsResult(),
      recoveries: [
        {
          operationId: 'req_recovery',
          projectId: 'proj_recovery',
          kind: 'create',
          storage: { backend: 'opfs', providerBasePath: '/recovery' },
          status: 'recovering',
        },
      ],
    };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByText('Tau is finishing this project.')).toBeInTheDocument();
    expect(screen.getByText('Gearbox Alpha')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Adopt' })).not.toBeInTheDocument();
  });

  it('names each conflict honestly instead of calling every block a duplicate', () => {
    const locator = (name: string) =>
      ({
        backend: 'webaccess',
        storageRootKey: 'webaccess:wsp_alpha',
        relativeDirectory: `/${name}`,
        workspaceId: 'wsp_alpha',
      }) as const;
    mockUseProjectsResult = {
      ...createUseProjectsResult(),
      conflicts: [
        {
          status: 'invalid',
          locator: locator('unreadable'),
          issue: { code: 'manifest-unreadable', message: 'storage unavailable' },
        },
        {
          status: 'invalid',
          locator: locator('broken'),
          issue: { code: 'manifest-invalid-json', message: 'bad json' },
        },
        {
          status: 'route-blocked',
          projectId: projectIdSchema.parse('proj_ccccccccccccccccccccc'),
          manifest: projectToManifest(
            createProjectFixture({
              id: 'proj_ccccccccccccccccccccc',
              name: 'Blocked Project',
              description: '',
              tags: [],
              assets: { main: { entryPath: 'main.ts' } },
            }),
          ),
          locator: locator('blocked'),
        },
      ],
    };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByText('This project directory could not be read.')).toBeInTheDocument();
    expect(screen.getByText('The tau.json manifest is invalid and was not opened.')).toBeInTheDocument();
    expect(
      screen.getByText('This project’s workspace is not connected. Reconnect the folder to open it.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('This copied project shares an identity with another directory.'),
    ).not.toBeInTheDocument();
  });

  it('groups eligible historical bindings behind an explicit metadata-only repair confirmation', async () => {
    const locator = {
      backend: 'webaccess',
      storageRootKey: 'webaccess:wsp_canonical',
      relativeDirectory: 'blocked',
      workspaceId: 'wsp_canonical',
    } as const;
    mockUseProjectsResult = {
      ...createUseProjectsResult(),
      conflicts: [
        {
          status: 'route-blocked',
          projectId: projectIdSchema.parse('proj_ccccccccccccccccccccc'),
          manifest: projectToManifest(
            createProjectFixture({
              id: 'proj_ccccccccccccccccccccc',
              name: 'Blocked Project',
              description: '',
              tags: [],
              assets: { main: { entryPath: 'main.ts' } },
            }),
          ),
          locator,
        },
      ],
      workspaceBindingRepairs: [{ canonicalWorkspaceId: 'wsp_canonical', workspaceName: 'Workshop', projectCount: 47 }],
    };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByText('47 projects are linked to previous workspace identities.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Repair links' }));
    expect(screen.getByText(/updates browser routing metadata only/u)).toBeInTheDocument();
    expect(screen.getByText(/will not move or modify folder contents/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Repair 47 projects' }));

    await waitFor(() => {
      expect(mockRepairWorkspaceBindings).toHaveBeenCalledExactlyOnceWith('wsp_canonical');
    });
    expect(mockToastSuccess).toHaveBeenCalledWith('Repaired 47 project links');
  });

  it('renders a terminal retryable load error instead of an empty-library state', () => {
    const retry = vi.fn();
    mockUseProjectsResult = {
      ...createUseProjectsResult(),
      projects: [],
      error: new Error('discovery failed'),
      retry,
    };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByText('Couldn’t load projects')).toBeInTheDocument();
    expect(screen.queryByText('No projects yet')).not.toBeInTheDocument();
    screen.getByRole('button', { name: 'Try again' }).click();
    expect(retry).toHaveBeenCalledOnce();
  });

  /* R12: one line under the heading, the controls row intact; the hero is the way to start. */
  it('says an empty library is empty in one line and keeps its controls', () => {
    mockUseProjectsResult = { ...createUseProjectsResult(), projects: [] };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByText('No projects yet. Your first project appears here.')).toBeInTheDocument();
    const controls = screen.getByRole('group', { name: 'Project controls' });
    expect(within(controls).getByRole('searchbox', { name: 'Search projects' })).toBeDisabled();
    /* OP7: one Filter control holds Sort and View. */
    expect(within(controls).getByRole('button', { name: 'Filter' })).toBeEnabled();
    expect(within(controls).queryByRole('button', { name: 'Sort' })).not.toBeInTheDocument();
    expect(within(controls).queryByRole('button', { name: 'View mode' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('new-project-chat-composer')).not.toBeInTheDocument();
    expect(screen.queryByText('Build from code')).not.toBeInTheDocument();
  });

  describe('host empty content', () => {
    const renderLibrary = (): ReturnType<typeof render> =>
      render(
        <TestRouter>
          <TooltipProvider>
            <ProjectLibrary headingLevel={2} emptyContent={<div>community builds</div>} />
          </TooltipProvider>
        </TestRouter>,
      );

    it('replaces the whole section when the library is empty', () => {
      mockUseProjectsResult = { ...createUseProjectsResult(), projects: [] };
      renderLibrary();

      expect(screen.getByText('community builds')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Projects' })).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Project controls' })).not.toBeInTheDocument();
      expect(screen.queryByText('No projects yet. Your first project appears here.')).not.toBeInTheDocument();
    });

    it('shows the skeleton grid, not the host empty content, while the listing loads', () => {
      mockUseProjectsResult = { ...createUseProjectsResult(), projects: [], isLoading: true };
      renderLibrary();

      expect(screen.queryByText('community builds')).not.toBeInTheDocument();
      expect(screen.getByRole('list', { name: 'Projects' })).toHaveAttribute('aria-busy', 'true');
      expect(screen.getAllByTestId('project-card-skeleton')).toHaveLength(10);
    });

    it('calls its hooks in one order when the listing replaces the host empty content', () => {
      const error = vi.spyOn(console, 'error');
      try {
        mockUseProjectsResult = { ...createUseProjectsResult(), projects: [] };
        const view = renderLibrary();
        expect(screen.getByText('community builds')).toBeInTheDocument();
        mockUseProjectsResult = createUseProjectsResult();
        view.rerender(
          <TestRouter>
            <TooltipProvider>
              <ProjectLibrary headingLevel={2} emptyContent={<div>community builds</div>} />
            </TooltipProvider>
          </TestRouter>,
        );
        expect(screen.getByRole('heading', { name: 'Projects' })).toBeInTheDocument();
        const messages = error.mock.calls.map((call) => String(call[0]));
        expect(messages.filter((message) => /order of Hooks/u.test(message))).toEqual([]);
      } finally {
        error.mockRestore();
      }
    });

    it('keeps the section once a project exists or a listing failure needs a retry', () => {
      mockUseProjectsResult = createUseProjectsResult();
      const listed = renderLibrary();
      expect(screen.queryByText('community builds')).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Projects' })).toBeInTheDocument();
      listed.unmount();

      mockUseProjectsResult = { ...createUseProjectsResult(), projects: [], error: new Error('listing failed') };
      renderLibrary();
      expect(screen.queryByText('community builds')).not.toBeInTheDocument();
      expect(screen.getByText('Couldn’t load projects')).toBeInTheDocument();
    });
  });

  /* Loading draws two rows of generic skeleton cards, whatever the device has listed before. */
  it('draws ten generic skeleton cards in the busy grid while the listing loads, then the listed cards', () => {
    mockUseProjectsResult = { ...createUseProjectsResult(), projects: [], isLoading: true };
    const tree = (): React.JSX.Element => (
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>
    );
    const view = render(tree());

    const grid = screen.getByRole('list', { name: 'Projects' });
    expect(grid).toHaveAttribute('aria-busy', 'true');
    expect(within(grid).getAllByTestId('project-card-skeleton')).toHaveLength(10);
    expect(within(grid).queryAllByRole('link')).toHaveLength(0);
    expect(screen.queryByText('No projects yet. Your first project appears here.')).not.toBeInTheDocument();
    expect(screen.queryByText(/Loading projects/u)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Go to next page' })).not.toBeInTheDocument();

    mockUseProjectsResult = createUseProjectsResult();
    view.rerender(tree());

    expect(screen.queryAllByTestId('project-card-skeleton')).toHaveLength(0);
    expect(screen.getByRole('list', { name: 'Projects' })).not.toHaveAttribute('aria-busy');
    expect(screen.getByText('Gearbox Alpha')).toBeInTheDocument();
  });

  it('draws the skeleton table rows in table view while the listing loads', () => {
    mockCookieValues = { [cookieName.projectViewMode]: 'table' };
    mockUseProjectsResult = { ...createUseProjectsResult(), projects: [], isLoading: true };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByRole('status', { name: 'Loading projects' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryAllByTestId('project-card-skeleton')).toHaveLength(0);
  });

  it('offers no paging for a list that fits one page', () => {
    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByText('Gearbox Alpha')).toBeInTheDocument();
    expect(screen.queryByText(/^Page \d/u)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Go to next page' })).not.toBeInTheDocument();
  });

  /* OP8, OP57: a grid card has no Preview and no selection control; selection is the table view's. */
  it('draws no selection checkbox and no Preview on a grid card', () => {
    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByText('Gearbox Alpha')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Preview model' })).not.toBeInTheDocument();
  });

  /* OP57 ruling: switching to the grid clears the selection, so no hidden selection drives bulk actions. */
  it('clears the table selection when the view switches to the grid', async () => {
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    Element.prototype.scrollIntoView = vi.fn();
    mockCookieValues = { [cookieName.projectViewMode]: 'table' };
    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByRole('button', { name: 'Move to Trash 2' })).toBeInTheDocument();

    await pickFilterOption('Grid');
    expect(screen.queryByRole('button', { name: /^Move to Trash/u })).not.toBeInTheDocument();

    await pickFilterOption('Table');
    expect(screen.getByRole('table')).toBeInTheDocument();
    for (const checkbox of screen.getAllByRole('checkbox')) {
      expect(checkbox).not.toBeChecked();
    }
    expect(screen.queryByRole('button', { name: /^Move to Trash/u })).not.toBeInTheDocument();
  });

  it('holds the busy grid instead of the empty state while the listing is loading', () => {
    mockUseProjectsResult = { ...createUseProjectsResult(), projects: [], isLoading: true };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByRole('list', { name: 'Projects' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('No projects yet')).not.toBeInTheDocument();
  });

  it('names the directory a failed recovery is stuck on and offers to discard it', async () => {
    mockUseProjectsResult = {
      ...createUseProjectsResult(),
      recoveries: [
        {
          operationId: 'req_recovery',
          projectId: 'proj_recovery',
          kind: 'create',
          storage: { backend: 'opfs', providerBasePath: '/gearbox-alpha-2' },
          status: 'failed',
          reason: 'workspace-unavailable',
        },
      ],
    };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByText('gearbox-alpha-2')).toBeInTheDocument();
    screen.getByRole('button', { name: 'Discard' }).click();
    await vi.waitFor(() => {
      expect(mockDiscardRecovery).toHaveBeenCalledExactlyOnceWith('req_recovery');
    });
  });

  // R11 — adoption-required used to render an unactionable banner.
  it('adopts a directory with a damaged declaration on request', async () => {
    const locator = {
      backend: 'indexeddb',
      storageRootKey: 'indexeddb:tau-',
      relativeDirectory: '/dropped',
    } as const;
    mockUseProjectsResult = {
      ...createUseProjectsResult(),
      conflicts: [
        {
          status: 'adoption-required',
          manifest: {
            $schema: projectManifestSchemaUrl,
            name: 'Dropped Project',
            description: '',
            tags: [],
            assets: { main: { entryPath: 'main.ts' } },
          },
          locator,
          issue: { code: 'manifest-invalid', issues: [] },
        },
      ],
    };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByText('This folder needs a valid tau.json before it can be opened.')).toBeInTheDocument();
    screen.getByRole('button', { name: 'Adopt' }).click();

    await vi.waitFor(() => {
      expect(mockUseProjectsResult.adoptProject).toHaveBeenCalledExactlyOnceWith(locator);
    });
  });

  it('names both folders of a copied project with their times, and deletes only the chosen copy once confirmed', async () => {
    const copyLocator = {
      backend: 'webaccess',
      storageRootKey: 'webaccess:wsp_alpha',
      relativeDirectory: 'relief-copy',
      workspaceId: 'wsp_alpha',
    } as const;
    const manifest = createProjectFixture({
      id: 'proj_ccccccccccccccccccccc',
      name: 'Relief',
      description: '',
      tags: [],
      assets: { main: { entryPath: 'main.cs' } },
    });
    const copyChangedAt = Date.now() - 3 * 24 * 60 * 60 * 1000;
    const boundChangedAt = Date.now() - 5 * 60 * 1000;
    const bound: ProjectListItem = { ...makeProject(manifest.id, 'Relief', 'relief'), modifiedAt: boundChangedAt };
    mockUseProjectsResult = {
      ...createUseProjectsResult(),
      projects: [bound],
      conflicts: [
        {
          status: 'duplicate-id',
          projectId: projectIdSchema.parse(manifest.id),
          manifest: projectToManifest(manifest),
          locator: copyLocator,
          modifiedAt: copyChangedAt,
          workspaceName: 'Alpha',
        },
      ],
    };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    const card = within(screen.getByRole('group', { name: 'Project conflicts' }));
    const home = projectLocationFullLabel(projectLocationDescriptor({ kind: 'home' }));
    const alpha = projectLocationFullLabel(projectLocationDescriptor({ kind: 'workspace', workspaceName: 'Alpha' }));
    expect(card.getByText(`${alpha} · relief-copy · changed ${formatRelativeTime(copyChangedAt)}`)).toBeInTheDocument();
    expect(card.getByText(`${home} · relief · changed ${formatRelativeTime(boundChangedAt)}`)).toBeInTheDocument();
    expect(card.getByText('This copy')).toBeInTheDocument();
    expect(card.getByText('Tau opens')).toBeInTheDocument();
    /* W7 removed **Use this folder**: each copy is its own working copy, so there is no directory to choose. */
    expect(card.queryByRole('button', { name: 'Use this folder' })).not.toBeInTheDocument();

    await userEvent.click(card.getByRole('button', { name: 'Delete this copy' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText(/relief-copy/u)).toBeInTheDocument();
    /* The deleted copy's own device state goes with it (W7); only the other copy keeps its own. */
    expect(
      dialog.getByText(/this copy’s layout and drafts on this device\. The other copy stays, with its own\./u),
    ).toBeInTheDocument();
    expect(mockUseProjectsResult.deleteProjectCopy).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('button', { name: 'Delete this copy' }));

    await vi.waitFor(() => {
      expect(mockUseProjectsResult.deleteProjectCopy).toHaveBeenCalledExactlyOnceWith(manifest.id, copyLocator);
    });
    expect(mockUseProjectsResult.permanentlyDeleteProject).not.toHaveBeenCalled();
  });

  /* FW3, the operator's "cancel and say so": a delete that removed nothing because no other copy holds the project. */
  describe('a cancelled delete', () => {
    const cancellation = {
      operationId: 'req_cancelled00000000000',
      /* The route its delete addressed: the row of Gearbox Alpha, keyed by its working copy (project identity W2). */
      routeId: mockProjects[0]!.id,
      projectId: 'proj_aaaaaaaaaaaaaaaaaaaaa',
      reason: 'absent',
      unavailable: [],
    } as const;

    afterEach(() => {
      mockCancelled.deletes.length = 0;
    });

    it('says this copy was not deleted and offers the Trash when a copy delete is cancelled', async () => {
      const copyLocator = {
        backend: 'webaccess',
        storageRootKey: 'webaccess:wsp_alpha',
        relativeDirectory: 'relief-copy',
        workspaceId: 'wsp_alpha',
      } as const;
      const manifest = createProjectFixture({
        id: 'proj_ccccccccccccccccccccc',
        name: 'Relief',
        description: '',
        tags: [],
        assets: { main: { entryPath: 'main.cs' } },
      });
      const relief = makeProject(manifest.id, 'Relief', 'relief');
      mockUseProjectsResult = {
        ...createUseProjectsResult(),
        projects: [relief],
        conflicts: [
          {
            status: 'duplicate-id',
            projectId: projectIdSchema.parse(manifest.id),
            manifest: projectToManifest(manifest),
            locator: copyLocator,
            workspaceName: 'Alpha',
          },
        ],
      };
      /* A copy delete names the route that binds its project, the listed row, beside the project id (project identity
       * W2). */
      const cancelled = { ...cancellation, routeId: relief.id, projectId: manifest.id };
      mockUseProjectsResult.deleteProjectCopy.mockResolvedValueOnce({ status: 'cancelled', cancellation: cancelled });
      render(
        <TestRouter>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </TestRouter>,
      );

      const card = within(screen.getByRole('group', { name: 'Project conflicts' }));
      await userEvent.click(card.getByRole('button', { name: 'Delete this copy' }));
      const dialog = within(await screen.findByRole('alertdialog'));
      await userEvent.click(dialog.getByRole('button', { name: 'Delete this copy' }));

      await vi.waitFor(() => {
        expect(mockToastInfo).toHaveBeenCalledWith('Didn’t delete Relief', {
          description: 'It’s now the only copy, so it wasn’t deleted. Move it to Trash to delete it.',
          action: { label: 'Move to Trash', onClick: expect.any(Function) as unknown },
        });
      });
      expect(mockToastSuccess).not.toHaveBeenCalledWith('Deleted this copy of Relief');
      const [, { action }] = mockToastInfo.mock.calls.at(-1) as [string, { action: { onClick: () => void } }];
      action.onClick();
      await vi.waitFor(() => {
        expect(mockUseProjectsResult.deleteProject).toHaveBeenCalledWith(relief.id);
      });
    });

    /* Review N1: when the authority could not tell and names no folder, the notice does not claim the only copy. */
    it('says another copy could not be confirmed, not that this is the only copy, when the reason is unknown', async () => {
      mockUseProjectsResult = { ...createUseProjectsResult(), projects: [mockProjects[0]!] };
      mockCancelled.deletes.push({ ...cancellation, reason: 'unknown' });
      render(
        <TestRouter>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </TestRouter>,
      );

      const group = within(screen.getByRole('group', { name: 'Deletes not finished' }));
      expect(
        group.getByText('Couldn’t confirm another copy, so this copy wasn’t deleted. Move it to Trash, or try again.'),
      ).toBeInTheDocument();
      expect(group.queryByText(/only copy/u)).toBeNull();
    });

    it('shows a replayed cancel where recoveries surface, naming the folder it could not read', async () => {
      mockUseProjectsResult = { ...createUseProjectsResult(), projects: [mockProjects[0]!] };
      mockCancelled.deletes.push({
        ...cancellation,
        reason: 'unknown',
        unavailable: [{ backend: 'indexeddb', storageRootKey: 'indexeddb:tau-', relativeDirectory: 'gearbox-copy' }],
      });
      render(
        <TestRouter>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </TestRouter>,
      );

      const group = within(screen.getByRole('group', { name: 'Deletes not finished' }));
      const home = projectLocationFullLabel(projectLocationDescriptor({ kind: 'home' }));
      expect(group.getByText('Didn’t delete Gearbox Alpha')).toBeInTheDocument();
      expect(
        group.getByText(
          `Couldn’t confirm the other copy in ${home} · gearbox-copy, so this copy wasn’t deleted. Reconnect the folder and try again, or move it to Trash.`,
        ),
      ).toBeInTheDocument();
      await userEvent.click(group.getByRole('button', { name: 'Dismiss' }));
      expect(mockDismissCancelledDelete).toHaveBeenCalledWith(cancellation.operationId);
      await userEvent.click(group.getByRole('button', { name: 'Move to Trash' }));
      await vi.waitFor(() => {
        expect(mockUseProjectsResult.deleteProject).toHaveBeenCalledWith(mockProjects[0]!.id);
      });
    });
  });

  /* FW8 (Finding 9): a dialog renders from its retained target, takes `open` from the live one, and closes when its
     command settles. */
  describe('a confirmation dialog while it closes', () => {
    const copyLocator = {
      backend: 'webaccess',
      storageRootKey: 'webaccess:wsp_alpha',
      relativeDirectory: 'relief-copy',
      workspaceId: 'wsp_alpha',
    } as const;
    const copyTitle = 'Delete this copy of “Relief”?';

    const withCopy = (): void => {
      const manifest = createProjectFixture({
        id: 'proj_ccccccccccccccccccccc',
        name: 'Relief',
        description: '',
        tags: [],
        assets: { main: { entryPath: 'main.cs' } },
      });
      mockUseProjectsResult = {
        ...createUseProjectsResult(),
        projects: [makeProject(manifest.id, 'Relief', 'relief')],
        conflicts: [
          {
            status: 'duplicate-id',
            projectId: projectIdSchema.parse(manifest.id),
            manifest: projectToManifest(manifest),
            locator: copyLocator,
            workspaceName: 'Alpha',
          },
        ],
      };
    };

    const withRepair = (): void => {
      mockUseProjectsResult = {
        ...createUseProjectsResult(),
        workspaceBindingRepairs: [
          { canonicalWorkspaceId: 'wsp_canonical', workspaceName: 'Workshop', projectCount: 47 },
        ],
      };
    };

    /** A second duplicate, of another project, so two copy dialogs have different targets. */
    const withSecondCopy = (): void => {
      const manifest = createProjectFixture({
        id: 'proj_ddddddddddddddddddddd',
        name: 'Lintel',
        description: '',
        tags: [],
        assets: { main: { entryPath: 'main.cs' } },
      });
      mockUseProjectsResult.projects = [
        ...mockUseProjectsResult.projects,
        makeProject(manifest.id, 'Lintel', 'lintel'),
      ];
      mockUseProjectsResult.conflicts = [
        ...mockUseProjectsResult.conflicts,
        {
          status: 'duplicate-id',
          projectId: projectIdSchema.parse(manifest.id),
          manifest: projectToManifest(manifest),
          locator: { ...copyLocator, relativeDirectory: 'lintel-copy' },
          workspaceName: 'Alpha',
        },
      ];
    };

    const renderLibrary = (): ReturnType<typeof render> =>
      render(
        <TestRouter>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </TestRouter>,
      );

    const deferred = <T,>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } => {
      let settle!: { resolve: (value: T) => void; reject: (error: Error) => void };
      const promise = new Promise<T>((resolve, reject) => {
        settle = { resolve, reject };
      });
      return { promise, ...settle };
    };

    const copyFolder = (): string =>
      `${projectLocationFullLabel(projectLocationDescriptor({ kind: 'workspace', workspaceName: 'Alpha' }))} · relief-copy`;

    const expectNoBlankRender = (renders: readonly DialogRender[]): void => {
      for (const { text } of renders) {
        expect(text).not.toContain('“”');
        expect(text).not.toContain('folder ,');
      }
    };

    const openCopyDialog = async (): Promise<HTMLElement> => {
      const card = within(screen.getByRole('group', { name: 'Project conflicts' }));
      await userEvent.click(card.getByRole('button', { name: 'Delete this copy' }));
      return screen.findByRole('alertdialog', { name: copyTitle });
    };

    beforeEach(() => {
      dialogRenders.length = 0;
    });

    const copyAction = (dialog: DialogQueries): HTMLElement => dialog.getByRole('button', { name: 'Delete this copy' });

    /** Opens the copy dialog and confirms it with a delete that answers only when the test settles it. */
    const confirmPendingCopyDelete = async () => {
      const deletion = deferred<PermanentDeleteOutcome>();
      mockUseProjectsResult.deleteProjectCopy.mockReturnValueOnce(deletion.promise);
      const dialog = within(await openCopyDialog());
      await userEvent.click(copyAction(dialog));
      return { dialog, deletion };
    };

    const settle = async (promise: Promise<unknown>, run: () => void): Promise<void> => {
      await act(async () => {
        run();
        await promise.catch(() => undefined);
      });
    };

    const expectReady = (dialog: DialogQueries, action: string): void => {
      expect(dialog.getByRole('button', { name: action })).not.toHaveAttribute('aria-disabled');
      expect(dialog.getByRole('button', { name: action })).not.toHaveAttribute('aria-busy', 'true');
      expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled();
      expect(dialog.queryByRole('alert')).toBeNull();
    };

    it("keeps the copy's name and folder in every render from confirm until the dialog unmounts", async () => {
      withCopy();
      renderLibrary();
      const confirmedAt = dialogRenders.length;
      const { dialog, deletion } = await confirmPendingCopyDelete();
      /* The dialog stays while the delete runs, so the outcome appears where the person looks. */
      expect(screen.getByRole('alertdialog', { name: copyTitle })).toBeInTheDocument();
      const settledAt = dialogRenders.length;

      await settle(deletion.promise, () => {
        deletion.resolve({ status: 'deleted' });
      });

      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(dialog.queryByRole('alert')).toBeNull();
      expect(mockToastSuccess).toHaveBeenCalledWith('Deleted this copy of Relief');
      expect(dialogRenders.length).toBeGreaterThan(settledAt);
      for (const { title, description } of dialogRenders.slice(confirmedAt)) {
        expect(title).toBe(copyTitle);
        expect(description).toContain(`the folder ${copyFolder()}, with every file`);
      }
      expectNoBlankRender(dialogRenders);
    });

    it("keeps the copy's name and folder while the dialog closes on Cancel", async () => {
      withCopy();
      renderLibrary();
      const dialog = within(await openCopyDialog());

      await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));

      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      for (const { title } of dialogRenders) {
        expect(title).toBe(copyTitle);
      }
      expectNoBlankRender(dialogRenders);
      expect(mockUseProjectsResult.deleteProjectCopy).not.toHaveBeenCalled();
    });

    it('marks the action busy, keeps its focus, and runs the delete once while it is pending', async () => {
      withCopy();
      renderLibrary();
      const { dialog } = await confirmPendingCopyDelete();

      const action = copyAction(dialog);
      expect(action).toHaveAttribute('aria-busy', 'true');
      expect(action).toHaveAttribute('aria-disabled', 'true');
      /* `aria-disabled`, not `disabled`: a disabled button would drop focus to the page. */
      expect(action).toBeEnabled();
      expect(action).toHaveFocus();
      await userEvent.click(action);
      expect(mockUseProjectsResult.deleteProjectCopy).toHaveBeenCalledOnce();
    });

    /* Only the words are checked here: the 1 s reveal, the 10 s slow mark and the 500 ms minimum belong to
       WaitIndicator's own tests (`packages/ui/src/components/wait-indicator.browser.test.tsx`). */
    it('says what it is waiting for in a wait indicator inside the dialog while the delete runs', async () => {
      withCopy();
      renderLibrary();
      const opened = within(await openCopyDialog());
      /* The live region is there before the wait, so its words are announced when they arrive, and nothing moves. */
      const idle = opened.getByRole('status');
      expect(idle).toHaveAttribute('data-slot', 'wait-indicator');
      expect(idle).toHaveTextContent('');
      /* Idle, it is out of the flow, so the phone's stacked footer keeps no blank row under Cancel. */
      expect(idle).toHaveAttribute('data-state', 'idle');
      expect(idle).toHaveClass('data-[state=idle]:sr-only');
      await userEvent.click(copyAction(opened));
      const dialog = opened;

      const status = dialog.getByRole('status');
      expect(status).toBe(idle);
      expect(status).toHaveAttribute('data-slot', 'wait-indicator');
      expect(status).toHaveTextContent('Deleting this copy…');
      expect(status).toHaveTextContent('Still deleting this copy…');
    });

    it('offers Close, not a disabled Cancel, while the delete runs, and reports its result by toast once closed', async () => {
      withCopy();
      renderLibrary();
      const { dialog, deletion } = await confirmPendingCopyDelete();
      expect(dialog.queryByRole('button', { name: 'Cancel' })).toBeNull();
      const close = dialog.getByRole('button', { name: 'Close' });
      expect(close).toBeEnabled();

      await userEvent.click(close);
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      await settle(deletion.promise, () => {
        deletion.resolve({ status: 'deleted' });
      });

      expect(mockToastSuccess).toHaveBeenCalledWith('Deleted this copy of Relief');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expectNoBlankRender(dialogRenders);
    });

    it('closes on Escape while the delete runs, and reports a later failure by toast', async () => {
      withCopy();
      renderLibrary();
      const { deletion } = await confirmPendingCopyDelete();

      await userEvent.keyboard('{Escape}');
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      await settle(deletion.promise, () => {
        deletion.reject(new Error('The folder is busy.'));
      });

      expect(mockToastError).toHaveBeenCalledWith('Couldn’t delete this copy of Relief', {
        description: 'The folder is busy.',
      });
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.queryByText('Couldn’t delete this copy. Try again.')).toBeNull();
      expectNoBlankRender(dialogRenders);
    });

    it('keeps a failed copy delete open with its reason, and the action ready to try again', async () => {
      withCopy();
      mockUseProjectsResult.deleteProjectCopy.mockRejectedValueOnce(new Error('The folder is busy.'));
      renderLibrary();
      const dialog = within(await openCopyDialog());

      await userEvent.click(copyAction(dialog));

      const alert = await dialog.findByRole('alert');
      expect(alert).toHaveTextContent('Couldn’t delete this copy. Try again.');
      expect(alert).toHaveTextContent('The folder is busy.');
      expect(screen.getByRole('alertdialog', { name: copyTitle })).toBeInTheDocument();
      expect(copyAction(dialog)).not.toHaveAttribute('aria-disabled');
      expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled();
      expect(mockToastSuccess).not.toHaveBeenCalled();
      expect(mockToastError).not.toHaveBeenCalled();
      expectNoBlankRender(dialogRenders);
    });

    it('opens again ready to act, with no alert, after a failed delete was cancelled', async () => {
      withCopy();
      mockUseProjectsResult.deleteProjectCopy.mockRejectedValueOnce(new Error('The folder is busy.'));
      renderLibrary();
      const failed = within(await openCopyDialog());
      await userEvent.click(copyAction(failed));
      await failed.findByRole('alert');
      await userEvent.click(failed.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });

      expectReady(within(await openCopyDialog()), 'Delete this copy');
    });

    it('opens again ready to act, with no alert, after a delete succeeded', async () => {
      withCopy();
      renderLibrary();
      const { deletion } = await confirmPendingCopyDelete();
      await settle(deletion.promise, () => {
        deletion.resolve({ status: 'deleted' });
      });
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });

      expectReady(within(await openCopyDialog()), 'Delete this copy');
    });

    it('reopens a copy whose delete is still running as that running delete, and runs it once', async () => {
      withCopy();
      renderLibrary();
      const { dialog, deletion } = await confirmPendingCopyDelete();
      await userEvent.click(dialog.getByRole('button', { name: 'Close' }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });

      const reopened = within(await openCopyDialog());
      expect(copyAction(reopened)).toHaveAttribute('aria-busy', 'true');
      expect(copyAction(reopened)).toHaveAttribute('aria-disabled', 'true');
      expect(reopened.getByRole('button', { name: 'Close' })).toBeEnabled();
      await userEvent.click(copyAction(reopened));
      expect(mockUseProjectsResult.deleteProjectCopy).toHaveBeenCalledOnce();
      await settle(deletion.promise, () => {
        deletion.resolve({ status: 'deleted' });
      });

      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(mockToastSuccess).toHaveBeenCalledExactlyOnceWith('Deleted this copy of Relief');
      expect(mockToastError).not.toHaveBeenCalled();
    });

    it('reopens the running delete for an equal copy the listing rebuilt, and runs it once', async () => {
      withCopy();
      const tree = (): React.JSX.Element => (
        <TestRouter>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </TestRouter>
      );
      const view = render(tree());
      const { dialog } = await confirmPendingCopyDelete();
      await userEvent.click(dialog.getByRole('button', { name: 'Close' }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });

      /* A later listing pass hands over an equal copy as a new object. */
      mockUseProjectsResult = {
        ...mockUseProjectsResult,
        conflicts: mockUseProjectsResult.conflicts.map((conflict) => ({ ...conflict })),
      };
      view.rerender(tree());
      const reopened = within(await openCopyDialog());

      expect(copyAction(reopened)).toHaveAttribute('aria-busy', 'true');
      await userEvent.click(copyAction(reopened));
      expect(mockUseProjectsResult.deleteProjectCopy).toHaveBeenCalledOnce();
    });

    it('leaves a newer dialog open and ready when an earlier, closed delete succeeds', async () => {
      withCopy();
      withSecondCopy();
      const deletion = deferred<PermanentDeleteOutcome>();
      mockUseProjectsResult.deleteProjectCopy.mockReturnValueOnce(deletion.promise);
      renderLibrary();
      const deleteButtons = (): HTMLElement[] =>
        within(screen.getByRole('group', { name: 'Project conflicts' })).getAllByRole('button', {
          name: 'Delete this copy',
        });
      await userEvent.click(deleteButtons()[0]!);
      const first = within(await screen.findByRole('alertdialog', { name: copyTitle }));
      await userEvent.click(copyAction(first));
      await userEvent.click(first.getByRole('button', { name: 'Close' }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      await userEvent.click(deleteButtons()[1]!);
      const second = within(await screen.findByRole('alertdialog', { name: 'Delete this copy of “Lintel”?' }));

      await settle(deletion.promise, () => {
        deletion.resolve({ status: 'deleted' });
      });

      expect(mockToastSuccess).toHaveBeenCalledWith('Deleted this copy of Relief');
      expect(screen.getByRole('alertdialog', { name: 'Delete this copy of “Lintel”?' })).toBeInTheDocument();
      expectReady(second, 'Delete this copy');
    });

    it('reports by toast a delete that fails after the library unmounted', async () => {
      withCopy();
      const view = renderLibrary();
      const { deletion } = await confirmPendingCopyDelete();

      view.unmount();
      await settle(deletion.promise, () => {
        deletion.reject(new Error('The folder is busy.'));
      });

      expect(mockToastError).toHaveBeenCalledExactlyOnceWith('Couldn’t delete this copy of Relief', {
        description: 'The folder is busy.',
      });
    });

    it('opens no second dialog while a copy delete runs, and keeps the running one busy', async () => {
      withCopy();
      mockTrashedProjects = [{ ...mockProjects[0]!, deletedAt: 1 }];
      const verified = deferred<undefined>();
      mockUseProjectsResult.verifyProjectQuiescent.mockReturnValueOnce(verified.promise);
      render(
        <TestRouter initialEntries={['/projects?trash=1']}>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </TestRouter>,
      );
      /* The permanent delete is asked for first; its check answers only once the copy delete is running. */
      await userEvent.click(screen.getByRole('button', { name: `Delete permanently ${mockProjects[0]!.name}` }));
      const { dialog } = await confirmPendingCopyDelete();

      await settle(verified.promise, () => {
        verified.resolve(undefined);
      });

      expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
      expect(screen.queryByRole('alertdialog', { name: 'Delete this project permanently?' })).toBeNull();
      expect(copyAction(dialog)).toHaveAttribute('aria-disabled', 'true');
      await userEvent.click(copyAction(dialog));
      expect(mockUseProjectsResult.deleteProjectCopy).toHaveBeenCalledOnce();
    });

    it("keeps the workspace's name and project count in every render from confirm until the dialog unmounts", async () => {
      withRepair();
      const repair = deferred<Awaited<ReturnType<typeof mockRepairWorkspaceBindings>>>();
      mockRepairWorkspaceBindings.mockReturnValueOnce(repair.promise);
      renderLibrary();
      await userEvent.click(screen.getByRole('button', { name: 'Repair links' }));
      const dialog = within(await screen.findByRole('alertdialog'));
      const confirmedAt = dialogRenders.length;

      await userEvent.click(dialog.getByRole('button', { name: 'Repair 47 projects' }));
      expect(dialog.getByRole('button', { name: 'Repair 47 projects' })).toHaveAttribute('aria-disabled', 'true');
      expect(dialog.getByRole('status')).toHaveTextContent('Repairing project links…');
      const settledAt = dialogRenders.length;
      await settle(repair.promise, () => {
        repair.resolve({ repairedProjectCount: 47, removedWorkspaceIds: ['wsp_previous'], skipped: [] });
      });

      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(dialogRenders.length).toBeGreaterThan(settledAt);
      for (const { title, text } of dialogRenders.slice(confirmedAt)) {
        expect(title).toBe('Repair project links to “Workshop”?');
        expect(text).toContain('Repair 47 projects');
      }
      expectNoBlankRender(dialogRenders);
    });

    it('keeps a failed repair open with its reason', async () => {
      withRepair();
      mockRepairWorkspaceBindings.mockRejectedValueOnce(new Error('Links changed.'));
      renderLibrary();
      await userEvent.click(screen.getByRole('button', { name: 'Repair links' }));
      const dialog = within(await screen.findByRole('alertdialog'));

      await userEvent.click(dialog.getByRole('button', { name: 'Repair 47 projects' }));

      const alert = await dialog.findByRole('alert');
      expect(alert).toHaveTextContent('Couldn’t repair project links. Try again.');
      expect(alert).toHaveTextContent('Links changed.');
      expect(dialog.getByRole('button', { name: 'Repair 47 projects' })).not.toHaveAttribute('aria-disabled');
      expect(mockToastError).not.toHaveBeenCalled();
      expectNoBlankRender(dialogRenders);
    });

    const renderTrash = (): void => {
      mockTrashedProjects = [{ ...mockProjects[0]!, deletedAt: 1 }];
      render(
        <TestRouter initialEntries={['/projects?trash=1']}>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </TestRouter>,
      );
    };

    const openPermanentDialog = async (): Promise<DialogQueries> => {
      await userEvent.click(screen.getByRole('button', { name: `Delete permanently ${mockProjects[0]!.name}` }));
      return within(await screen.findByRole('alertdialog', { name: 'Delete this project permanently?' }));
    };

    it('keeps the permanent delete open, its action busy, until the delete settles', async () => {
      const deletion = deferred<PermanentDeleteOutcome>();
      mockUseProjectsResult.permanentlyDeleteProject.mockReturnValueOnce(deletion.promise);
      renderTrash();
      const dialog = await openPermanentDialog();

      await userEvent.click(dialog.getByRole('button', { name: 'Delete permanently' }));
      expect(dialog.getByRole('button', { name: 'Delete permanently' })).toHaveAttribute('aria-disabled', 'true');
      expect(dialog.getByRole('status')).toHaveTextContent('Deleting project permanently…');
      await settle(deletion.promise, () => {
        deletion.resolve({ status: 'deleted' });
      });

      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(mockToastSuccess).toHaveBeenCalledWith(`Permanently deleted ${mockProjects[0]!.name}`);
    });

    /* Review M1: a permanent delete's cancellation names the route it was asked of (`deleteProjectPermanently(row.id)`),
     * not a project id, so Move to Trash acts on that row itself rather than looking a project up. */
    it('moves the row itself to Trash from a cancelled permanent delete, keyed by its working copy', async () => {
      mockUseProjectsResult.permanentlyDeleteProject.mockImplementationOnce(
        async (id: string): Promise<PermanentDeleteOutcome> => ({
          status: 'cancelled',
          cancellation: {
            operationId: 'req_cancelledpermanent0000',
            /* The route the delete was asked of: the row itself (project identity W2). */
            routeId: mockProjects.find((project) => project.id === id)!.id,
            projectId: mockProjects.find((project) => project.id === id)!.projectId,
            reason: 'absent',
            unavailable: [],
          },
        }),
      );
      renderTrash();
      const dialog = await openPermanentDialog();

      await userEvent.click(dialog.getByRole('button', { name: 'Delete permanently' }));
      await vi.waitFor(() => {
        expect(mockToastInfo).toHaveBeenCalledWith(`Didn’t delete ${mockProjects[0]!.name}`, expect.anything());
      });
      const [, { action }] = mockToastInfo.mock.calls.at(-1) as [string, { action: { onClick: () => void } }];
      action.onClick();

      await vi.waitFor(() => {
        expect(mockUseProjectsResult.deleteProject).toHaveBeenCalledWith(mockProjects[0]!.id);
      });
      expect(mockProjects[0]!.id).toMatch(/^wc_/u);
    });

    it('keeps a failed permanent delete open with its reason', async () => {
      mockUseProjectsResult.permanentlyDeleteProject.mockRejectedValueOnce(new Error('The directory is locked.'));
      renderTrash();
      const dialog = await openPermanentDialog();

      await userEvent.click(dialog.getByRole('button', { name: 'Delete permanently' }));

      const alert = await dialog.findByRole('alert');
      expect(alert).toHaveTextContent('Couldn’t delete this project permanently. Try again.');
      expect(alert).toHaveTextContent('The directory is locked.');
      expect(dialog.getByRole('button', { name: 'Delete permanently' })).not.toHaveAttribute('aria-disabled');
      expect(mockToastError).not.toHaveBeenCalled();
    });
  });

  it('names a degraded manifest’s exact defect and repairs it on request', async () => {
    const degraded: ProjectListItem = {
      ...mockProjects[0]!,
      manifestIssue: {
        code: 'manifest-invalid',
        issues: [
          { code: 'unrecognized_keys', keys: ['second'], path: ['assets'], message: 'Unrecognized key: "second"' },
        ],
      },
    };
    mockUseProjectsResult = { ...createUseProjectsResult(), projects: [degraded, mockProjects[1]!] };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByText('assets: Unrecognized key: "second"')).toBeInTheDocument();
    screen.getByRole('button', { name: 'Repair' }).click();

    await vi.waitFor(() => {
      expect(mockUseProjectsResult.repairProject).toHaveBeenCalledExactlyOnceWith(degraded.id);
    });
  });

  it('names what quarantines a manifest it cannot read as this project', () => {
    mockUseProjectsResult = {
      ...createUseProjectsResult(),
      conflicts: [
        {
          status: 'invalid',
          locator: {
            backend: 'webaccess',
            storageRootKey: 'webaccess:wsp_alpha',
            relativeDirectory: 'from-the-future',
            workspaceId: 'wsp_alpha',
          },
          issue: {
            code: 'manifest-unknown-schema',
            found: 'https://tau.new/schemas/tau-schema-v2.json',
            supported: projectManifestSchemaUrl,
          },
        },
      ],
    };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(
      screen.getByText('tau.json uses a format this version of Tau does not support. Update Tau to open it.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('$schema "https://tau.new/schemas/tau-schema-v2.json" is not supported by this version of Tau.'),
    ).toBeInTheDocument();
  });

  it('reports the trash outcome instead of assuming success', async () => {
    const deleteProject = vi.fn(async () => false);
    mockUseProjectsResult = { ...createUseProjectsResult(), deleteProject };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );
    screen.getByRole('button', { name: `Trash ${mockProjects[0]!.name}` }).click();

    await vi.waitFor(() => {
      expect(deleteProject).toHaveBeenCalledWith(mockProjects[0]!.id);
      expect(mockToastError).toHaveBeenCalled();
    });
    expect(mockToastSuccess).not.toHaveBeenCalled();
  });

  it('paginates by the remembered page size', () => {
    mockCookieValues = { 'project-page-size': 50 };
    mockUseProjectsResult = {
      ...createUseProjectsResult(),
      projects: Array.from({ length: 60 }, (_, index) =>
        makeProject(`proj_${String(index).padStart(21, 'p')}`, `Project ${index}`, `/project-${index}`),
      ),
    };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Location: Home in this browser')).toHaveLength(50);
  });

  it('remembers a newly chosen page size', async () => {
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    Element.prototype.scrollIntoView = vi.fn();
    mockUseProjectsResult = {
      ...createUseProjectsResult(),
      projects: Array.from({ length: 60 }, (_, index) =>
        makeProject(`proj_${String(index).padStart(21, 'p')}`, `Project ${index}`, `/project-${index}`),
      ),
    };

    render(
      <TestRouter>
        <TooltipProvider>
          <ProjectLibrary />
        </TooltipProvider>
      </TestRouter>,
    );

    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Items per page' }), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: '100' }));

    await waitFor(() => {
      expect(screen.getByText('Page 1 of 1')).toBeInTheDocument();
    });
    expect(mockCookieValues['project-page-size']).toBe(100);
  });

  /*
   * C14 (P-k, H6 view): Tau Cloud's state lives in the Projects header's trailing slot, which the header row always
   * has, so the grid below never moves for it. No status or alert row sits between the header and the grid.
   */
  describe('the Tau Cloud state in the header slot (C14)', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });
    const renderLibrary = (): HTMLElement => {
      render(
        <TestRouter>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </TestRouter>,
      );
      const title = screen.getByRole('heading', { name: 'Projects' }).closest('[data-slot="page-header-title"]');
      expect(title?.parentElement).toBeInstanceOf(HTMLElement);
      return title!.parentElement!;
    };
    /** Every live region and alert in the library, other than those in the header row, in document order. */
    const regionsOutside = (header: HTMLElement): HTMLElement[] =>
      [...screen.queryAllByRole('status'), ...screen.queryAllByRole('alert')].filter(
        (region) => !header.contains(region),
      );

    /** A library whose wait clock reads `clock.at`, optionally under a phone top bar that carries the header. */
    /* Whether a phone top bar carries the header, as the shell's context gives it. */
    const phoneBars = {
      carriesHeader: { hasTitle: true, hasAction: true },
      none: { hasTitle: false, hasAction: false },
    } as const;
    const renderSlot = ({ clock = { at: 0 }, isPhoneBar = false } = {}) => {
      const waitClock = { now: () => clock.at };
      const phoneBar = isPhoneBar ? 'carriesHeader' : 'none';
      const tree = (): React.JSX.Element => (
        <WaitClockProvider clock={waitClock}>
          <PhoneTopBarContext.Provider value={phoneBars[phoneBar]}>
            <TestRouter>
              <TooltipProvider>
                <ProjectLibrary />
              </TooltipProvider>
            </TestRouter>
          </PhoneTopBarContext.Provider>
        </WaitClockProvider>
      );
      const view = render(tree());
      return {
        header: (): HTMLElement =>
          screen.getByRole('heading', { name: 'Projects' }).closest('[data-slot="page-header-title"]')!.parentElement!,
        rerender: () => {
          view.rerender(tree());
        },
      };
    };

    /* D21 round 1: a cloud wait is timed from when it began, not from the document's start. */
    it('C14: times a Tau Cloud wait that begins 30 s into the page from its own start, not as already slow', () => {
      cloudListing.isFetching = true;
      const { header } = renderSlot({ clock: { at: 30_000 } });
      const body = header().querySelector<HTMLElement>('[data-slot="wait-indicator-body"]');
      expect(body?.style.getPropertyValue('--wait-slow-delay')).toBe('10000ms');
      expect(body?.style.getPropertyValue('--wait-reveal-delay')).toBe('1000ms');
    });

    /* D21 rounds 1 and 6: each Tau Cloud wait is one announcement group; the sidebar only announces the local listing. */
    it("C14: announces each Tau Cloud wait in one status region: the first by its indicator, a Retry's by the slot", async () => {
      /* The Retry's request is still in flight. */
      cloudListing.retry.mockImplementationOnce(
        async () =>
          new Promise<void>(() => {
            /* Never answers in this row. */
          }),
      );
      cloudListing.isFetching = true;
      const slot = renderSlot();
      const cloudStatuses = (): HTMLElement[] =>
        within(slot.header())
          .queryAllByRole('status')
          .filter((status) => status.textContent.includes('cloud projects'));
      expect(cloudStatuses()).toHaveLength(1);
      cloudListing.isFetching = false;
      cloudListing.isFailed = true;
      slot.rerender();
      await userEvent.click(within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again' }));
      cloudListing.isFailed = false;
      cloudListing.isFetching = true;
      slot.rerender();
      expect(cloudStatuses()).toHaveLength(1);
    });

    /* D21 round 1: Retry beside the slow words keeps its focus; the wait it restarts does not remount the control. */
    it("C14: keeps focus on the slow wait's Retry when it is pressed", async () => {
      cloudListing.isFetching = true;
      const clock = { at: 0 };
      const { header } = renderSlot({ clock });
      const retry = within(header()).getByRole('button', {
        name: /^Try loading cloud projects again/u,
        hidden: true,
      });
      /* Pressed at 11 s, once the slow words and their Retry show. */
      clock.at = 11_000;
      await userEvent.click(retry);
      expect(cloudListing.retry).toHaveBeenCalledOnce();
      expect(retry).toBeInTheDocument();
      expect(retry).toHaveFocus();
    });

    /* D21 round 3: the slow wait's Retry is the failure's Retry, so a Retry that fails keeps its focus. */
    it("C14: keeps focus on the slow wait's Retry when the request it starts fails", async () => {
      cloudListing.retry.mockImplementationOnce(
        async () =>
          new Promise<void>(() => {
            /* Never answers in this row. */
          }),
      );
      cloudListing.isFetching = true;
      const clock = { at: 0 };
      const slot = renderSlot({ clock });
      const retry = within(slot.header()).getByRole('button', {
        name: /^Try loading cloud projects again/u,
        hidden: true,
      });
      clock.at = 11_000;
      await userEvent.click(retry);
      cloudListing.isFetching = false;
      cloudListing.isFailed = true;
      slot.rerender();
      expect(within(slot.header()).getByRole('alert')).toHaveTextContent('Couldn’t load cloud projects');
      expect(retry).toBeInTheDocument();
      expect(retry).toHaveFocus();
    });

    /* D21 round 3: a Retry pressed beside the first wait's slow words starts a wait of its own, which is announced. */
    it("C14: announces the wait the slow wait's Retry starts, timed from the press", async () => {
      cloudListing.retry.mockImplementationOnce(
        async () =>
          new Promise<void>(() => {
            /* Never answers in this row. */
          }),
      );
      cloudListing.isFetching = true;
      const clock = { at: 0 };
      const slot = renderSlot({ clock });
      clock.at = 11_000;
      await userEvent.click(
        within(slot.header()).getByRole('button', { name: /^Try loading cloud projects again/u, hidden: true }),
      );
      const announced = within(slot.header())
        .queryAllByRole('status')
        .filter((status) => status.textContent.includes('cloud projects'));
      expect(announced).toHaveLength(1);
      const body = slot.header().querySelector<HTMLElement>('[data-slot="wait-indicator-body"]');
      expect(body?.style.getPropertyValue('--wait-slow-delay')).toBe('10000ms');
    });

    /* D21 round 4: each Retry is a new request, so a second press in an announced slow wait restarts it from the press. */
    it('C14: restarts an announced Tau Cloud wait from a second Retry, keeping its focus', async () => {
      cloudListing.retry.mockImplementation(
        async () =>
          new Promise<void>(() => {
            /* Never answers in this row. */
          }),
      );
      cloudListing.isFailed = true;
      const clock = { at: 0 };
      const slot = renderSlot({ clock });
      const retry = within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again' });
      await userEvent.click(retry);
      cloudListing.isFailed = false;
      cloudListing.isFetching = true;
      slot.rerender();
      const firstWait = slot.header().querySelector('[data-slot="wait-indicator-body"]');
      clock.at = 11_000;
      await userEvent.click(retry);
      slot.rerender();
      /* A new wait is a new indicator body, timed from the press. */
      const body = slot.header().querySelector<HTMLElement>('[data-slot="wait-indicator-body"]');
      expect(body).not.toBe(firstWait);
      expect(body?.style.getPropertyValue('--wait-slow-delay')).toBe('10000ms');
      expect(retry).toHaveFocus();
      cloudListing.retry.mockReset();
    });

    /* D21 round 5: a refetch of a failed listing that no Retry started (a window focus) keeps the failure's Retry. */
    it("C14: keeps the failure's Retry seen and focused through a refetch the person did not start", async () => {
      cloudListing.isFailed = true;
      const slot = renderSlot();
      const retry = within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again' });
      retry.focus();
      cloudListing.isFailed = false;
      cloudListing.isFetching = true;
      slot.rerender();
      expect(retry).toBeInTheDocument();
      expect(retry).toHaveFocus();
      expect(retry).not.toHaveClass('wait-after-slow');
    });

    /* D21 round 10: a follow-up request that pauses (a hidden tab) is no answer, so the failure's Retry survives it. */
    it("C14: keeps the failure's Retry from the start of a wait that resumes after a paused follow-up request", () => {
      cloudListing.isFailed = true;
      const slot = renderSlot();
      cloudListing.isFailed = false;
      cloudListing.isFetching = true;
      slot.rerender();
      /* The retryer pauses while the tab is hidden: neither failed, fetching nor settled. */
      cloudListing.isFetching = false;
      cloudListing.isPaused = true;
      slot.rerender();
      /* Back on the tab, the request resumes. */
      cloudListing.isPaused = false;
      cloudListing.isFetching = true;
      slot.rerender();
      const retry = within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again' });
      expect(retry).not.toHaveClass('wait-after-slow');
    });

    /* D21 round 11: while that follow-up request is paused, the failure is unanswered, so its Retry stays in place. */
    it("C14: keeps the failure's Retry, the same element, while a follow-up request is paused", () => {
      cloudListing.isFailed = true;
      const slot = renderSlot();
      cloudListing.isFailed = false;
      cloudListing.isFetching = true;
      slot.rerender();
      const retry = within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again' });
      cloudListing.isFetching = false;
      cloudListing.isPaused = true;
      slot.rerender();
      expect(within(slot.header()).queryByRole('button', { name: 'Try loading cloud projects again' })).toBe(retry);
      cloudListing.isPaused = false;
      cloudListing.isFetching = true;
      slot.rerender();
      expect(within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again' })).toBe(retry);
    });

    /* D21 round 12: the Trash view does not show Tau Cloud, so a failed listing offers no Retry there. */
    it('C14: offers no Tau Cloud Retry in the Trash view after a failed listing', () => {
      cloudListing.isFailed = true;
      render(
        <TestRouter initialEntries={['/projects?trash=1']}>
          <TooltipProvider>
            <ProjectLibrary />
          </TooltipProvider>
        </TestRouter>,
      );
      expect(screen.queryByRole('button', { name: 'Try loading cloud projects again' })).toBeNull();
    });

    /* D21 round 5: a Retry over a failed refresh of listed projects is a wait the person sees and hears. */
    it('C14: says a Retry over a failed refresh of listed projects is loading, and its answer again', async () => {
      cloudListing.current = [
        { id: 'cloud-1', name: 'Listed cube', role: 'owner', canDeleteCloud: true, cloudState: 'active' },
      ];
      cloudListing.isFailed = true;
      let answer: () => void = () => undefined;
      cloudListing.retry.mockImplementationOnce(
        async () =>
          new Promise<void>((resolve) => {
            answer = resolve;
          }),
      );
      const slot = renderSlot();
      await userEvent.click(within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again' }));
      /* React-query keeps a refresh with data in error while it asks again. */
      cloudListing.isFetching = true;
      slot.rerender();
      expect(within(slot.header()).queryByRole('alert')).toBeNull();
      expect(
        within(slot.header())
          .queryAllByRole('status')
          .filter((status) => status.textContent.includes('Loading cloud projects')),
      ).toHaveLength(1);
      cloudListing.isFetching = false;
      await act(async () => {
        answer();
      });
      slot.rerender();
      expect(within(slot.header()).getByRole('alert')).toHaveTextContent('Couldn’t load cloud projects');
    });

    /* D21 round 5: a Retry's wait is announced by the slot's status region, present before the press. */
    it("C14: announces a Retry's wait in the status region that was already there", async () => {
      cloudListing.retry.mockImplementationOnce(
        async () =>
          new Promise<void>(() => {
            /* Never answers in this row. */
          }),
      );
      cloudListing.isFetching = true;
      const clock = { at: 0 };
      const slot = renderSlot({ clock });
      const region = slot.header().querySelector('[data-slot="project-library-status"] > [role="status"]');
      clock.at = 11_000;
      await userEvent.click(
        within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again', hidden: true }),
      );
      expect(region).toBeInTheDocument();
      expect(region).toHaveTextContent('Loading cloud projects');
      expect(
        within(slot.header())
          .queryAllByRole('status')
          .filter((status) => status.textContent.includes('cloud projects')),
      ).toEqual([region]);
    });

    /* D21 round 6: the sidebar announces the local listing's wait, not Tau Cloud's, so the slot announces its own. */
    it("C14: announces the page's first Tau Cloud wait in the slot once the local listing has answered", () => {
      cloudListing.isFetching = true;
      const slot = renderSlot();
      expect(
        within(slot.header())
          .queryAllByRole('status')
          .filter((status) => status.textContent.includes('Loading cloud projects')),
      ).toHaveLength(1);
    });

    /* D21 round 6: a wait that fails right after it shows keeps its indicator for its 500 ms minimum, then the failure. */
    it('C14: holds a shown Tau Cloud wait for its minimum before saying it failed, keeping its Retry', async () => {
      cloudListing.retry.mockImplementationOnce(
        async () =>
          new Promise<void>(() => {
            /* Never answers in this row. */
          }),
      );
      cloudListing.isFailed = true;
      const clock = { at: 0 };
      const slot = renderSlot({ clock });
      const retry = within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again' });
      await userEvent.click(retry);
      cloudListing.isFailed = false;
      cloudListing.isFetching = true;
      slot.rerender();
      /* Shown at 1,000 ms, answered with a failure at 1,100 ms. */
      clock.at = 1100;
      cloudListing.isFetching = false;
      cloudListing.isFailed = true;
      slot.rerender();
      expect(within(slot.header()).queryByRole('alert')).toBeNull();
      expect(slot.header().querySelector('[data-slot="wait-indicator"]')).toHaveAttribute('data-state', 'holding');
      expect(retry).toBeInTheDocument();
      /* The hold is a CSS animation; its end, not a script timer, releases the failure. */
      const hold = slot.header().querySelector<HTMLElement>('[data-slot="project-library-hold"]');
      expect(hold).toHaveClass('wait-hold');
      expect(hold?.style.getPropertyValue('--wait-hide-delay')).toBe('400ms');
      fireEvent.animationEnd(hold!);
      expect(within(slot.header()).getByRole('alert')).toHaveTextContent('Couldn’t load cloud projects');
      expect(retry).toBeInTheDocument();
    });

    /* D21 round 7: the slot's status region stays in the accessibility tree while empty, so words entering it are heard. */
    it("C14: keeps the slot's empty status region in the accessibility tree", () => {
      const slot = renderSlot();
      const region = slot.header().querySelector('[data-slot="project-library-status"] > [role="status"]');
      expect(region).toBeEmptyDOMElement();
      expect(region).not.toHaveClass('empty:hidden');
      expect(region).toHaveClass('sr-only');
    });

    /* W9 R5 (operator ruling): safe mode reads no Tau Cloud, and the slot says so, with no Retry. */
    it('says Tau Cloud is off in safe mode, with no Retry', () => {
      cloudListing.isSafeMode = true;
      const slot = renderSlot();
      expect(
        within(slot.header()).getByText('Tau Cloud is off in safe mode. Showing projects on this device.'),
      ).toHaveAttribute('role', 'status');
      expect(within(slot.header()).queryByRole('button', { name: 'Try loading cloud projects again' })).toBeNull();
    });

    /* D21 round 7: offline, Retry cannot help, so it is not offered, even while a Retry's request hangs. */
    it('C14: offers no Retry beside the offline words while a Retry is in flight', async () => {
      cloudListing.retry.mockImplementationOnce(
        async () =>
          new Promise<void>(() => {
            /* Never answers in this row. */
          }),
      );
      cloudListing.isFailed = true;
      const slot = renderSlot();
      await userEvent.click(within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again' }));
      cloudListing.isFailed = false;
      cloudListing.isFetching = true;
      slot.rerender();
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      act(() => {
        globalThis.dispatchEvent(new Event('offline'));
      });
      expect(within(slot.header()).getByText('Offline. Showing projects on this device.')).toBeInTheDocument();
      expect(within(slot.header()).queryByRole('button', { name: 'Try loading cloud projects again' })).toBeNull();
    });

    /* D21 round 8: a Tau Cloud wait that began under the local listing's wait shows its Retry with its slow words. */
    it("C14: reveals Retry with the slow words of a Tau Cloud wait that began during the local listing's wait", () => {
      mockUseProjectsResult = { ...createUseProjectsResult(), projects: [], isLoading: true };
      cloudListing.isFetching = true;
      const clock = { at: 0 };
      const slot = renderSlot({ clock });
      clock.at = 3000;
      mockUseProjectsResult = createUseProjectsResult();
      slot.rerender();
      /* The indicator, mounted at 0 ms, shows its slow words at 10 s; the Retry, mounted at 3 s, 7 s after that. */
      const retry = within(slot.header()).getByRole('button', {
        name: 'Try loading cloud projects again',
        hidden: true,
      });
      expect(retry.style.getPropertyValue('--wait-slow-delay')).toBe('7000ms');
    });

    /* A Tau Cloud wait that began under the skeleton grid is timed from its own start once the grid gives way. */
    it('C14: times a Tau Cloud wait that began under the skeleton grid from its own start', () => {
      mockUseProjectsResult = { ...createUseProjectsResult(), projects: [], isLoading: true };
      const clock = { at: 0 };
      const slot = renderSlot({ clock });
      clock.at = 1800;
      cloudListing.isFetching = true;
      slot.rerender();
      expect(slot.header().querySelector('[data-slot="wait-indicator-body"]')).toBeNull();
      clock.at = 2200;
      mockUseProjectsResult = createUseProjectsResult();
      slot.rerender();
      expect(slot.header()).toHaveTextContent('Loading cloud projects');
      const body = slot.header().querySelector<HTMLElement>('[data-slot="wait-indicator-body"]');
      expect(Number.parseFloat(body?.style.getPropertyValue('--wait-reveal-delay') ?? 'NaN')).toBe(600);
    });

    /* D21 round 2: Retry on a failure keeps its focus while the wait it starts runs. */
    it("C14: keeps focus on the failure's Retry through the wait it starts", async () => {
      /* The Retry's request is still in flight. */
      cloudListing.retry.mockImplementationOnce(
        async () =>
          new Promise<void>(() => {
            /* Never answers in this row. */
          }),
      );
      cloudListing.isFailed = true;
      const slot = renderSlot();
      const retry = within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again' });
      await userEvent.click(retry);
      cloudListing.isFailed = false;
      cloudListing.isFetching = true;
      slot.rerender();
      expect(retry).toBeInTheDocument();
      expect(retry).toHaveFocus();
    });

    /* D21 round 2: a Retry that ends without a wait (a failed refresh over listed projects) leaves nothing behind. */
    it("C14: does not announce a later first wait as a Retry's after a Retry that started none", async () => {
      cloudListing.isFailed = true;
      cloudListing.retry.mockImplementationOnce(async () => undefined);
      const slot = renderSlot();
      await userEvent.click(within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again' }));
      cloudListing.isFailed = false;
      slot.rerender();
      cloudListing.isFetching = true;
      slot.rerender();
      /* The later wait is the indicator's to announce, not the slot's as a Retry's. */
      expect(
        slot.header().querySelector('[data-slot="project-library-status"] > [role="status"]'),
      ).toBeEmptyDOMElement();
    });

    /* D21 round 1: while the skeleton grid shows the local listing's wait, Tau Cloud's notice waits its turn. */
    it("C14: holds Tau Cloud's failure back while the local listing's skeleton grid shows", () => {
      mockUseProjectsResult = { ...createUseProjectsResult(), projects: [], isLoading: true };
      cloudListing.isFailed = true;
      const { header } = renderSlot();
      expect(header()).not.toHaveTextContent('Loading projects');
      expect(within(header()).queryByRole('alert')).toBeNull();
      expect(screen.getAllByTestId('project-card-skeleton')).toHaveLength(10);
    });

    /* D21 round 1: on a phone whose top bar carries the /projects header, a notice's row stays once shown. */
    it('C14: keeps the phone header row once a Tau Cloud notice has shown, through its Retry', async () => {
      cloudListing.isFailed = true;
      const slot = renderSlot({ isPhoneBar: true });
      const row = slot.header().querySelector('[data-slot="project-library-status"]')!.parentElement!;
      expect(row).not.toHaveClass('max-md:sr-only');
      await userEvent.click(within(slot.header()).getByRole('button', { name: 'Try loading cloud projects again' }));
      cloudListing.isFailed = false;
      cloudListing.isFetching = true;
      slot.rerender();
      expect(row).not.toHaveClass('max-md:sr-only');
    });

    /* D21 round 3: on a phone the slot's status region is in the accessibility tree before its first words, so they
       are announced when they arrive. */
    it("C14: keeps the phone header row's status region readable before a notice shows", () => {
      const slot = renderSlot({ isPhoneBar: true });
      const row = slot.header().querySelector('[data-slot="project-library-status"]')!.parentElement!;
      expect(row).not.toHaveClass('max-md:hidden');
      expect(row).toHaveClass('max-md:sr-only');
    });

    /* D21 round 4: on a phone a wait is read, not seen, so its controls are not reachable while the row is unseen. */
    it("C14: keeps the phone header row's unseen controls out of the focus order", () => {
      cloudListing.isFetching = true;
      const slot = renderSlot({ isPhoneBar: true });
      const row = slot.header().querySelector('[data-slot="project-library-status"]')!.parentElement!;
      expect(row).toHaveClass('max-md:sr-only');
      expect(row).toHaveClass('max-md:[&_button]:hidden');
    });

    /* D21 round 3: the phone row shows for a notice the slot shows, not one the local listing's wait still holds back. */
    it("C14: keeps the phone header row hidden while the local listing's wait holds a notice back", () => {
      mockUseProjectsResult = { ...createUseProjectsResult(), projects: [], isLoading: true };
      cloudListing.isFailed = true;
      const slot = renderSlot({ isPhoneBar: true });
      const row = slot.header().querySelector('[data-slot="project-library-status"]')!.parentElement!;
      expect(row).toHaveClass('max-md:sr-only');
      mockUseProjectsResult = createUseProjectsResult();
      slot.rerender();
      expect(row).not.toHaveClass('max-md:sr-only');
    });

    it('C14: keeps the Tau Cloud wait inside the header slot, with no row above the grid', () => {
      cloudListing.isFetching = true;
      const header = renderLibrary();
      expect(header).toHaveTextContent('Loading cloud projects');
      expect(regionsOutside(header)).toEqual([]);
    });

    it('C14: reports a failed Tau Cloud listing as an alert in the same slot, whose Retry asks once', async () => {
      cloudListing.isFailed = true;
      const header = renderLibrary();
      const alert = within(header).getByRole('alert');
      expect(alert).toHaveTextContent('Couldn’t load cloud projects');
      expect(regionsOutside(header)).toEqual([]);
      await userEvent.click(within(header).getByRole('button', { name: 'Try loading cloud projects again' }));
      expect(cloudListing.retry).toHaveBeenCalledOnce();
      /* The projects on this device stay. */
      expect(screen.getByRole('link', { name: 'Open Gearbox Alpha' })).toBeInTheDocument();
    });

    it('C14: says it is offline in the same slot and keeps the projects on this device', () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      cloudListing.isPaused = true;
      const header = renderLibrary();
      expect(within(header).getByText('Offline. Showing projects on this device.')).toHaveAttribute('role', 'status');
      expect(regionsOutside(header)).toEqual([]);
      expect(screen.getByRole('link', { name: 'Open Gearbox Alpha' })).toBeInTheDocument();
    });
  });

  /*
   * D1: the Trash is a place. `/projects?trash=1` is the address the trashed
   * project's notice sends people to, so it has to render the trashed view on
   * arrival rather than after a click nobody knows to make.
   */
  describe('the trashed view lives in the URL', () => {
    const renderAt = (entry: string): { search: () => string } => {
      let currentSearch = '';
      const SearchProbe = (): undefined => {
        currentSearch = useLocation().search;
        return undefined;
      };
      render(
        <TestRouter initialEntries={[entry]}>
          <TooltipProvider>
            <ProjectLibrary />
            <SearchProbe />
          </TooltipProvider>
        </TestRouter>,
      );
      return { search: () => currentSearch };
    };

    it('should remain on the next page after queued table updates settle', async () => {
      mockUseProjectsResult = {
        ...createUseProjectsResult(),
        projects: Array.from({ length: 44 }, (_, index) =>
          makeProject(`proj_${String(index).padStart(21, '0')}`, `Project ${index}`),
        ),
      };
      renderAt('/projects');
      fireEvent.click(screen.getByRole('button', { name: 'Go to next page' }));
      await waitFor(() => {
        expect(screen.getByText('Page 2 of 3')).toBeInTheDocument();
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
      expect(screen.getByText('Page 2 of 3')).toBeInTheDocument();
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search projects' }), { target: { value: 'Project 43' } });
      /* R14: a single page needs no paging row. */
      await waitFor(() => {
        expect(screen.queryByText(/^Page \d/u)).not.toBeInTheDocument();
      });
    });

    it('should preserve search, sorting and column choices while switching views', async () => {
      Element.prototype.hasPointerCapture = vi.fn(() => false);
      Element.prototype.scrollIntoView = vi.fn();
      const route = renderAt('/projects?q=Gearbox&sort=name:asc');
      expect(screen.getByRole('searchbox', { name: 'Search projects' })).toHaveValue('Gearbox');
      const controls = screen.getByRole('group', { name: 'Project controls' });
      /* OP7, ruling 2: one Filter control; the table view's columns are a group in it, not a second button. */
      expect(
        within(controls).getAllByRole('button', { name: /^(Filter|Sort|View mode|Toggle columns)$/u }),
      ).toHaveLength(1);
      await pickFilterOption('Table');
      expect(screen.queryByRole('button', { name: 'Toggle columns' })).not.toBeInTheDocument();
      await pickFilterOption('Description', 'Columns');
      await pickFilterOption('Grid');
      expect(screen.getByRole('searchbox', { name: 'Search projects' })).toHaveValue('Gearbox');
      expect(route.search()).toContain('sort=name:asc');
      await pickFilterOption('Table');
      expect(screen.queryByRole('columnheader', { name: 'Description' })).not.toBeInTheDocument();
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search projects' }), { target: { value: 'missing' } });
      expect(screen.getByRole('heading', { name: 'No matching projects' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
      expect(route.search()).not.toContain('q=');
      expect(screen.getByRole('table')).toBeInTheDocument();
    });

    it('should list Sort and View groups in the Filter control, each checking the current choice', async () => {
      Element.prototype.scrollIntoView = vi.fn();
      renderAt('/projects?sort=name:asc');
      const filter = screen.getByRole('button', { name: 'Filter' });
      expect(filter).toHaveAttribute('aria-haspopup', 'dialog');
      expect(filter).toHaveAttribute('aria-expanded', 'false');

      fireEvent.click(filter);
      const list = await screen.findByRole('listbox');
      // The picker loads on the first press and takes over the trigger, now its popover's.
      expect(screen.getByRole('button', { name: 'Filter' })).toHaveAttribute('aria-expanded', 'true');
      // The surface it opens is named for the harness without losing its own slot (a drawer's `drawer-content`).
      expect(list.closest('[data-picker="data-table-filter"]')).toHaveAttribute('data-slot', 'popover-content');
      const sort = within(list).getByRole('group', { name: 'Sort' });
      const view = within(list).getByRole('group', { name: 'View' });
      expect(within(within(sort).getByRole('option', { name: /^Name/u })).getByLabelText('Ascending')).toBeVisible();
      expect(within(within(view).getByRole('option', { name: /^Grid/u })).getByLabelText('Selected')).toBeVisible();
      expect(within(view).getByRole('option', { name: /^Table/u })).not.toHaveTextContent('Selected');
      expect(within(list).queryByRole('group', { name: 'Columns' })).not.toBeInTheDocument();

      /* A second pick of the sorted field reverses it, and the list stays open for it. */
      fireEvent.click(within(sort).getByRole('option', { name: /^Name/u }));
      expect(await within(sort).findByLabelText('Descending')).toBeVisible();
    });
    it('should use busy table rows for table loading without claiming an empty library', () => {
      mockUseProjectsResult = { ...createUseProjectsResult(), projects: [], isLoading: true };
      mockCookieValues[cookieName.projectViewMode] = 'table';
      renderAt('/projects');
      expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
      expect(screen.getAllByRole('row')).toHaveLength(9);
      expect(screen.queryByText('No projects yet')).not.toBeInTheDocument();
    });

    it('lists trashed projects on arrival at /projects?trash=1', () => {
      useProjectsOptions.length = 0;
      renderAt('/projects?trash=1');

      expect(useProjectsOptions.at(-1)).toEqual({ scope: 'trash' });
    });

    it('does not offer permanent deletion while a run cannot be verified quiescent', async () => {
      mockTrashedProjects = [{ ...mockProjects[0]!, deletedAt: 1 }];
      const verifyProjectQuiescent = vi.fn(async () => {
        throw new Error('Restore and open this project to verify its chats before deleting it.');
      });
      mockUseProjectsResult = { ...createUseProjectsResult(), projects: [mockProjects[1]!], verifyProjectQuiescent };
      renderAt('/projects?trash=1');
      screen.getByRole('button', { name: `Delete permanently ${mockProjects[0]!.name}` }).click();
      await waitFor(() => {
        expect(verifyProjectQuiescent).toHaveBeenCalledWith(mockProjects[0]!.id);
        expect(mockToastError).toHaveBeenCalledWith(`Could not delete ${mockProjects[0]!.name} permanently`, {
          description: 'Restore and open this project to verify its chats before deleting it.',
        });
      });
      expect(screen.queryByRole('heading', { name: 'Delete this project permanently?' })).not.toBeInTheDocument();
      expect(mockUseProjectsResult.permanentlyDeleteProject).not.toHaveBeenCalled();
    });

    it('hides trashed projects at /projects', () => {
      useProjectsOptions.length = 0;
      renderAt('/projects');

      expect(useProjectsOptions.at(-1)).toEqual({ scope: 'live' });
    });

    /* R15, OP7: the Trash toggle is a filter, so it lives in the Filter control rather than behind a gear. */
    it('writes and clears the parameter from the Filter control', async () => {
      Element.prototype.hasPointerCapture = vi.fn(() => false);
      Element.prototype.scrollIntoView = vi.fn();
      useProjectsOptions.length = 0;
      const route = renderAt('/projects?page=2');

      await pickFilterOption('Show trashed projects');

      await waitFor(() => {
        expect(useProjectsOptions.at(-1)).toEqual({ scope: 'trash' });
      });
      /* The write merges: an unrelated parameter is not collateral damage. */
      expect(route.search()).toContain('trash=1');
      expect(route.search()).toContain('page=2');

      await pickFilterOption('Show trashed projects');

      await waitFor(() => {
        expect(useProjectsOptions.at(-1)).toEqual({ scope: 'live' });
      });
      /* The fallback deletes the parameter, so the default view has a clean URL. */
      expect(route.search()).not.toContain('trash');
    });
  });
});
