// @vitest-environment jsdom
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createProjectListItemFixture,
  migratedProjectListItem,
} from '@taucad/project-library/runtime/project-library.fixture';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import { CloudProjectUnavailableError, useTauCloudIntent } from '#hooks/use-cloud-projects.js';
import { tauCloudIntent } from '#lib/tau-cloud-intent.js';
import type { CloudProject } from '#hooks/use-cloud-projects.js';
import { setRevisionSessionUser } from '@taucad/revisions-ui/lib/revision-actor';
import { toLibraryRows } from '#routes/projects_/cloud-projects.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

// eslint-disable-next-line @typescript-eslint/naming-convention -- Deployment environment keys.
vi.mock('#environment.config.js', () => ({ ENV: { TAU_API_URL: 'https://api.test' } }));

/**
 * *Open* on a Tau-Cloud-only library row (W18 DEF-2, charter D20): the project
 * is created under the remote's own id from the one stub materialize on
 * sign-in also uses, and the project-scoped worker connects after navigation.
 */

const held: ProjectListItem = createProjectListItemFixture({
  projectId: projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa'),
  name: 'Gearbox Alpha',
  locator: { backend: 'indexeddb', storageRootKey: 'indexeddb:tau-', relativeDirectory: '/gearbox-alpha' },
  slugs: { workspaceSlug: 'home', projectSlug: 'gearbox-alpha' },
});

/* In this device's Trash: held, so *Open* must not try to create it again. */
const trashed: ProjectListItem = createProjectListItemFixture({
  projectId: projectIdSchema.parse('proj_ccccccccccccccccccccc'),
  name: 'Old Hinge',
  locator: held.locator,
  slugs: { workspaceSlug: 'home', projectSlug: 'old-hinge' },
  deletedAt: 5,
});

const {
  mockCreateProject,
  mockToastInfo,
  mockOpenAhead,
  mockRelease,
  device,
  mockAskAwayCopy,
  mockRequestPermission,
  mockRefreshCatalog,
} = vi.hoisted(() => {
  const release = vi.fn<() => void>();
  return {
    /* This device as the open reads it: the listing's copies (the Trash included), the rows the listing names away,
     * the rows it does not list for a reason it does not know, and each copy's recency. */
    device: {
      listed: [] as ProjectListItem[],
      awayRows: [] as Array<Record<string, unknown>>,
      unknownRows: [] as Array<Record<string, unknown>>,
      /* The unknown rows whose directories the listing read and found invalid by their bytes (N2). */
      invalid: new Set<string>(),
      /* The browser folders whose handles this device no longer keeps. */
      lostHandles: new Set<string>(),
      activity: new Map<string, number>(),
    },
    mockAskAwayCopy: vi.fn<(prompt: unknown) => Promise<'reconnect' | 'download' | 'library' | undefined>>(),
    mockRequestPermission: vi.fn(async (_handle: unknown) => false),
    mockRefreshCatalog: vi.fn(async () => undefined),
    mockRelease: release,
    mockOpenAhead: vi.fn((_gesture: unknown) => release),
    mockCreateProject: vi.fn(),
    mockToastInfo: vi.fn<
      (
        message: string,
        options: {
          description?: string;
          action: { label: string; onClick: () => void };
          cancel?: { label: string; onClick: () => void };
        },
      ) => void
    >(),
  };
});
/* STO-25 SP6: the registry's early open, as the runtime hands it to the gesture. */
vi.mock('#runtime/app-runtime-provider.js', () => ({ useOptionalAppRuntime: () => ({ runtime: true }) }));
vi.mock('#runtime/app-runtime.js', () => ({ selectRuntimeOpenAhead: () => mockOpenAhead }));
/* The page's own listing is still loading: empty, which is never "no copy here". The open reads a fresh listing. */
vi.mock('#hooks/use-projects.js', () => ({ useProjects: () => ({ projects: [], isLoading: true }) }));
/* A listed copy's row, as the store holds it beside the listing. */
const rowOf = (copy: ProjectListItem): Record<string, unknown> => ({
  workingCopyId: copy.id,
  projectId: copy.projectId,
  origin: 'discovered',
  backend: 'opfs',
  providerBasePath: copy.slugs?.projectSlug ?? copy.id,
});
vi.mock('@taucad/files-ui/filesystem/handle-store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getWorkingCopiesOfProject: async (projectId: string) => {
    return [...device.listed.map((copy) => rowOf(copy)), ...device.awayRows, ...device.unknownRows].filter(
      (row) => row['projectId'] === projectId,
    );
  },
  getWorkspace: async (workspaceId: string) =>
    device.lostHandles.has(workspaceId) ? undefined : { workspaceId, handle: { name: workspaceId } },
  getWorkspaceMetadata: async () => ({ name: 'Drive' }),
  requestHandlePermission: mockRequestPermission,
}));
vi.mock('@taucad/ui/components/sonner', () => ({ toast: { info: mockToastInfo } }));
vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({
    createProject: mockCreateProject,
    getProjectListing: async () => ({
      projects: device.listed.map((copy) => ({
        projectId: copy.projectId,
        ...(copy.slugs === undefined ? {} : { slugs: copy.slugs }),
        library: {
          workingCopyId: copy.id,
          projectId: copy.projectId,
          lastActivityAt: copy.lastActivityAt,
          ...(copy.deletedAt === undefined ? {} : { deletedAt: copy.deletedAt }),
        },
      })),
      conflicts: [],
      recoveries: [],
      workspaceBindingRepairs: [],
      awayCopies: device.awayRows.map((row) => ({
        workingCopyId: row['workingCopyId'],
        projectId: row['projectId'],
        place: 'Drive',
      })),
      unknownCopies: device.unknownRows.map((row) => ({
        workingCopyId: row['workingCopyId'],
        projectId: row['projectId'],
        place: 'Home',
        ...(device.invalid.has(row['workingCopyId'] as string) ? { invalid: true } : {}),
      })),
    }),
    getProjectLibraryState: async (workingCopyId: string) => ({
      lastActivityAt: device.activity.get(workingCopyId) ?? 0,
    }),
    refreshWorkspaceCatalog: mockRefreshCatalog,
  }),
}));

const { cloudProjectStub, planCloudOpen, useOpenCloudProject } = await import('#hooks/use-open-cloud-project.js');

const wrapper = ({ children }: { readonly children: ReactNode }): React.JSX.Element => (
  <MemoryRouter initialEntries={['/projects']}>{children}</MemoryRouter>
);

const renderOpen = () =>
  renderHook(() => ({ open: useOpenCloudProject(mockAskAwayCopy), location: useLocation() }), { wrapper });
const shared: CloudProject = { id: migratedProjectListItem.projectId, name: 'Shared bracket', role: 'write' };
/* The key a create mints for the copy it makes (W7, OQ3): never the project id. */
const createdKey = workingCopyIdSchema.parse('wc_bbbbbbbbbbbbbbbbbbbbb');
const createdSlugs = (projectSlug: string) => ({ workspaceSlug: 'home', projectSlug });
/**
 * The create as the library runs it: the stub's `open` intent is set on the minted key once the create is journaled,
 * before anything else can fail (audit row 19).
 */
const journalCreate = (options: { readonly id: string; readonly cloudIntent?: 'open' }): void => {
  if (options.cloudIntent !== undefined) {
    tauCloudIntent.set(createdKey, options.cloudIntent, projectIdSchema.parse(options.id));
  }
};
const fetchMock = vi.fn<typeof fetch>();

describe('useOpenCloudProject', () => {
  beforeEach(() => {
    localStorage.clear();
    setRevisionSessionUser({ id: testUserId('account-a'), name: 'A' });
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () =>
      Response.json([
        { id: 'proj_bbbbbbbbbbbbbbbbbbbbb', name: 'Bracket Beta' },
        { id: 'proj_partialproject0000000', name: 'Partial' },
        shared,
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);
    mockCreateProject.mockReset();
    mockToastInfo.mockReset();
    device.listed = [held, trashed];
    device.awayRows = [];
    device.unknownRows = [];
    device.invalid = new Set();
    device.lostHandles = new Set();
    device.activity = new Map();
    mockAskAwayCopy.mockReset();
    mockRequestPermission.mockReset();
    mockRequestPermission.mockResolvedValue(false);
    mockRefreshCatalog.mockReset();
    mockRefreshCatalog.mockResolvedValue(undefined);
    mockOpenAhead.mockClear();
    mockRelease.mockClear();
    mockCreateProject.mockImplementation(async (options: { id: string; cloudIntent?: 'open' }) => {
      journalCreate(options);
      return { id: createdKey, slugs: createdSlugs('bracket-beta') };
    });
  });

  afterEach(() => {
    cleanup();
    tauCloudIntent.set(createdKey, undefined, projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb'));
    setRevisionSessionUser(undefined);
    vi.unstubAllGlobals();
  });

  describe('the open table', () => {
    const projectId = projectIdSchema.parse('proj_ddddddddddddddddddddd');
    const entry: CloudProject = { id: projectId, name: 'Twin Shaft', role: 'owner' };
    /* Each fixture row is minted its own key, as every row a create or a pass adds is (OQ3). */
    const copy = (projectSlug: string, lastActivityAt: number, deletedAt?: number): ProjectListItem =>
      createProjectListItemFixture({
        projectId,
        name: 'Twin Shaft',
        locator: held.locator,
        slugs: { workspaceSlug: 'home', projectSlug },
        lastActivityAt,
        ...(deletedAt === undefined ? {} : { deletedAt }),
      });
    const awayRow = (
      fields: Readonly<{ unsyncedAtClose?: boolean; key?: string; workspaceId?: string; directory?: string }> = {},
    ) => ({
      workingCopyId: fields.key ?? 'wc_awaycopy0000000000000',
      projectId,
      origin: 'cloned',
      backend: 'webaccess',
      workspaceId: fields.workspaceId ?? 'wsp_drive',
      providerBasePath: fields.directory ?? '/twin-shaft',
      ...(fields.unsyncedAtClose === undefined ? {} : { unsyncedAtClose: fields.unsyncedAtClose }),
    });
    /* A Home row the listing does not hold although Home was read: invalid, blocked, hidden or gone. */
    const unknownRow = {
      workingCopyId: 'wc_unknowncopy00000000000',
      projectId,
      origin: 'discovered',
      backend: 'opfs',
      providerBasePath: '/twin-shaft',
    };
    /* A listed copy whose workspace row vanished mid-listing: it has no place to navigate to. */
    const unplacedCopy = (item: ProjectListItem): ProjectListItem => {
      const { slugs: _slugs, ...rest } = item;
      return rest;
    };
    const toastMessages = (): string[] => mockToastInfo.mock.calls.map(([message]) => message);

    it('should open the most recently active copy that is not in Trash, and create nothing', async () => {
      device.listed = [copy('twin-shaft', 1), copy('twin-shaft-2', 5), copy('twin-shaft-3', 9, 10)];
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(result.current.location.pathname).toBe('/w/home/twin-shaft-2');
      expect(mockCreateProject).not.toHaveBeenCalled();
      expect(mockAskAwayCopy).not.toHaveBeenCalled();
    });

    it('should open a Home copy from a cold page whose own listing is still loading, never asking', async () => {
      /* An invitation accepted on a page that has just loaded: its listing is empty until the first answer. */
      device.listed = [copy('twin-shaft', 1)];
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockAskAwayCopy).not.toHaveBeenCalled();
      expect(mockCreateProject).not.toHaveBeenCalled();
      expect(result.current.location.pathname).toBe('/w/home/twin-shaft');
    });

    it('should ask, and create nothing, when the only copies are in a folder that is not connected', async () => {
      device.awayRows = [awayRow()];
      mockAskAwayCopy.mockResolvedValue(undefined);
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockAskAwayCopy).toHaveBeenCalledExactlyOnceWith({
        name: 'Twin Shaft',
        copies: [{ place: 'Drive/twin-shaft', unsyncedAtClose: false }],
      });
      expect(mockCreateProject).not.toHaveBeenCalled();
      expect(result.current.location.pathname).toBe('/projects');
    });

    it('should say that the away copy may hold changes that are not backed up', async () => {
      device.awayRows = [awayRow({ unsyncedAtClose: true })];
      mockAskAwayCopy.mockResolvedValue(undefined);
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockAskAwayCopy).toHaveBeenCalledWith(
        expect.objectContaining({ copies: [{ place: 'Drive/twin-shaft', unsyncedAtClose: true }] }),
      );
    });

    it('should never call a copy it cannot read "not connected", nor clone beside it', async () => {
      device.unknownRows = [unknownRow];
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockAskAwayCopy).not.toHaveBeenCalled();
      expect(mockCreateProject).not.toHaveBeenCalled();
      expect(toastMessages()).toEqual(['Twin Shaft can’t be opened right now']);
      act(() => {
        mockToastInfo.mock.calls[0]?.[1].action.onClick();
      });
      expect(mockRefreshCatalog).toHaveBeenCalledOnce();
    });

    it('should not ask about an away copy while another copy cannot be read', async () => {
      device.awayRows = [awayRow()];
      device.unknownRows = [unknownRow];
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockAskAwayCopy).not.toHaveBeenCalled();
      expect(mockCreateProject).not.toHaveBeenCalled();
      expect(toastMessages()).toEqual(['Twin Shaft can’t be opened right now']);
    });

    it('should ask about an away copy when every listed copy is in Trash', async () => {
      device.listed = [copy('twin-shaft', 1, 2)];
      device.awayRows = [awayRow()];
      mockAskAwayCopy.mockResolvedValue(undefined);
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockAskAwayCopy).toHaveBeenCalledOnce();
      expect(toastMessages()).toEqual([]);
    });

    it('should say Trash when every listed copy is in Trash and the other copy cannot be read', async () => {
      device.listed = [copy('twin-shaft', 1, 2)];
      device.unknownRows = [unknownRow];
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockAskAwayCopy).not.toHaveBeenCalled();
      expect(toastMessages()).toEqual(['Twin Shaft is in Trash on this device']);
    });

    it('should download another copy only when the person chooses it, beside exactly the rows it asked about', async () => {
      device.awayRows = [awayRow()];
      mockAskAwayCopy.mockResolvedValue('download');
      fetchMock.mockImplementation(async () => Response.json([entry]));
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockCreateProject).toHaveBeenCalledExactlyOnceWith({
        ...cloudProjectStub(entry),
        anotherCopy: { besides: ['wc_awaycopy0000000000000'] },
      });
      expect(result.current.location.pathname).toBe('/w/home/bracket-beta');
    });

    it('should not download another copy when another tab made a copy after the prompt', async () => {
      device.awayRows = [awayRow()];
      mockAskAwayCopy.mockImplementation(async () => {
        /* While the prompt was open, another tab downloaded a copy whose folder is now away too. */
        device.awayRows = [awayRow(), awayRow({ key: 'wc_othertabcopy000000000', directory: '/twin-shaft-2' })];
        return 'download';
      });
      fetchMock.mockImplementation(async () => Response.json([entry]));
      const { result } = renderOpen();

      await act(async () => {
        await expect(result.current.open(entry)).rejects.toThrow(/changed while it was opening/u);
      });

      expect(mockCreateProject).not.toHaveBeenCalled();
      expect(result.current.location.pathname).toBe('/projects');
    });

    it('should open a copy that became available under the lock instead of downloading another', async () => {
      device.awayRows = [awayRow()];
      const reconnected = copy('twin-shaft', 3);
      mockAskAwayCopy.mockImplementation(async () => {
        device.awayRows = [];
        device.listed = [reconnected];
        return 'download';
      });
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockCreateProject).not.toHaveBeenCalled();
      expect(result.current.location.pathname).toBe('/w/home/twin-shaft');
    });

    it('should not download another copy when the copy under the lock is listed but not placed', async () => {
      device.awayRows = [awayRow()];
      mockAskAwayCopy.mockImplementation(async () => {
        device.listed = [
          unplacedCopy({ ...copy('twin-shaft', 3), id: workingCopyIdSchema.parse('wc_awaycopy0000000000000') }),
        ];
        device.awayRows = [];
        return 'download';
      });
      const { result } = renderOpen();

      await act(async () => {
        await expect(result.current.open(entry)).rejects.toThrow(/changed while it was opening/u);
      });

      expect(mockCreateProject).not.toHaveBeenCalled();
    });

    it('should list again once, and then say to try again, for a copy listed with no place; never creating', async () => {
      device.listed = [unplacedCopy(copy('twin-shaft', 3))];
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockRefreshCatalog).toHaveBeenCalledOnce();
      expect(mockCreateProject).not.toHaveBeenCalled();
      expect(toastMessages()).toEqual(['Twin Shaft couldn’t be opened']);
      expect(result.current.location.pathname).toBe('/projects');
    });

    it('should open the copy the next listing places after one listed with no place', async () => {
      const placed = copy('twin-shaft', 3);
      device.listed = [unplacedCopy(placed)];
      mockRefreshCatalog.mockImplementation(async () => {
        device.listed = [placed];
      });
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockCreateProject).not.toHaveBeenCalled();
      expect(result.current.location.pathname).toBe('/w/home/twin-shaft');
    });

    it('should reconnect the folder and open the copy it holds, creating nothing', async () => {
      device.awayRows = [awayRow()];
      mockAskAwayCopy.mockResolvedValue('reconnect');
      mockRequestPermission.mockResolvedValue(true);
      mockRefreshCatalog.mockImplementation(async () => {
        device.awayRows = [];
        device.listed = [
          {
            ...copy('twin-shaft', 3),
            id: workingCopyIdSchema.parse('wc_awaycopy0000000000000'),
            slugs: { workspaceSlug: 'drive', projectSlug: 'twin-shaft' },
          },
        ];
      });
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockRefreshCatalog).toHaveBeenCalled();
      expect(result.current.location.pathname).toBe('/w/drive/twin-shaft');
      expect(mockCreateProject).not.toHaveBeenCalled();
    });

    it('should ask for one folder per click, the most recently active copy’s, when two folders are away', async () => {
      device.awayRows = [
        awayRow({ key: 'wc_olderdrivecopy00000000', workspaceId: 'wsp_old' }),
        awayRow({ key: 'wc_newerdrivecopy00000000', workspaceId: 'wsp_new' }),
      ];
      device.activity.set('wc_olderdrivecopy00000000', 1);
      device.activity.set('wc_newerdrivecopy00000000', 9);
      mockAskAwayCopy.mockResolvedValue('reconnect');
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockRequestPermission).toHaveBeenCalledExactlyOnceWith({ name: 'wsp_new' });
      expect(result.current.location.pathname).toBe('/files');
    });

    it('should read a permission request that throws as not granted', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      device.awayRows = [awayRow()];
      mockAskAwayCopy.mockResolvedValue('reconnect');
      mockRequestPermission.mockRejectedValue(new DOMException('No user activation', 'SecurityError'));
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(toastMessages()).toEqual(['Reconnect the folder that holds Twin Shaft']);
      expect(result.current.location.pathname).toBe('/files');
      expect(mockCreateProject).not.toHaveBeenCalled();
    });

    it('should say Trash, not reconnect, when the reconnected copy is in Trash', async () => {
      device.awayRows = [awayRow()];
      mockAskAwayCopy.mockResolvedValue('reconnect');
      mockRequestPermission.mockResolvedValue(true);
      mockRefreshCatalog.mockImplementation(async () => {
        device.awayRows = [];
        device.listed = [{ ...copy('twin-shaft', 3, 4), id: workingCopyIdSchema.parse('wc_awaycopy0000000000000') }];
      });
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(toastMessages()).toEqual(['Twin Shaft is in Trash on this device']);
      expect(result.current.location.pathname).toBe('/projects');
    });

    it('should send a folder it cannot grant to where folders are reconnected, creating nothing', async () => {
      device.awayRows = [awayRow()];
      mockAskAwayCopy.mockResolvedValue('reconnect');
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(result.current.location.pathname).toBe('/files');
      expect(mockCreateProject).not.toHaveBeenCalled();
    });

    /* Re-review N5: Reconnect asks for the first away copy whose folder handle is kept, not just the most recent. */
    it('should ask for the folder of the first away copy whose handle is kept', async () => {
      device.awayRows = [
        awayRow({ key: 'wc_olderdrivecopy00000000', workspaceId: 'wsp_old' }),
        awayRow({ key: 'wc_newerdrivecopy00000000', workspaceId: 'wsp_new' }),
      ];
      device.activity.set('wc_olderdrivecopy00000000', 1);
      device.activity.set('wc_newerdrivecopy00000000', 9);
      device.lostHandles.add('wsp_new');
      mockAskAwayCopy.mockResolvedValue('reconnect');
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockRequestPermission).toHaveBeenCalledExactlyOnceWith({ name: 'wsp_old' });
    });

    it('should take the permission request a notice’s click started, and ask for none itself', async () => {
      device.awayRows = [awayRow()];
      mockRefreshCatalog.mockImplementation(async () => {
        device.awayRows = [];
        device.listed = [
          {
            ...copy('twin-shaft', 3),
            id: workingCopyIdSchema.parse('wc_awaycopy0000000000000'),
            slugs: { workspaceSlug: 'drive', projectSlug: 'twin-shaft' },
          },
        ];
      });
      const { result } = renderOpen();

      await act(async () => result.current.open(entry, { chosen: 'reconnect', granted: Promise.resolve(true) }));

      expect(mockAskAwayCopy).not.toHaveBeenCalled();
      expect(mockRequestPermission).not.toHaveBeenCalled();
      expect(result.current.location.pathname).toBe('/w/drive/twin-shaft');
    });

    /* Re-review N6: a person who chose Reconnect never gets a download because the rows vanished meanwhile. */
    it('should refuse to download a copy for a Reconnect whose rows have vanished, and refresh', async () => {
      fetchMock.mockImplementation(async () => Response.json([entry]));
      const { result } = renderOpen();

      await act(async () => result.current.open(entry, { chosen: 'reconnect', granted: Promise.resolve(true) }));

      expect(mockCreateProject).not.toHaveBeenCalled();
      expect(mockRefreshCatalog).toHaveBeenCalledOnce();
      expect(toastMessages()).toEqual(['Twin Shaft is no longer on this device']);
      expect(result.current.location.pathname).toBe('/projects');
    });

    /* Re-review N2: an unreadable copy is named by its place, with a way to the library. */
    it('should say where a copy it cannot read is and link the library', async () => {
      device.unknownRows = [unknownRow];
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      const options = mockToastInfo.mock.calls[0]?.[1];
      expect(options?.description).toContain('Home/twin-shaft');
      expect(options?.cancel?.label).toBe('Show in library');
      act(() => {
        options?.cancel?.onClick();
      });
      expect(result.current.location.pathname).toBe('/projects');
      expect(mockAskAwayCopy).not.toHaveBeenCalled();
    });

    it('should offer another copy behind the prompt when every unlisted copy reads invalid, beside exactly those', async () => {
      device.unknownRows = [unknownRow];
      device.invalid.add(unknownRow.workingCopyId);
      mockAskAwayCopy.mockResolvedValue('download');
      fetchMock.mockImplementation(async () => Response.json([entry]));
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockAskAwayCopy).toHaveBeenCalledExactlyOnceWith({
        name: 'Twin Shaft',
        copies: [{ place: 'Home/twin-shaft', unsyncedAtClose: false }],
        reason: 'unreadable',
      });
      expect(mockCreateProject).toHaveBeenCalledExactlyOnceWith({
        ...cloudProjectStub(entry),
        anotherCopy: { besides: [unknownRow.workingCopyId] },
      });
    });

    it('should create nothing beside an invalid copy until the person asks, and show the library when chosen', async () => {
      device.unknownRows = [unknownRow];
      device.invalid.add(unknownRow.workingCopyId);
      mockAskAwayCopy.mockResolvedValue('library');
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockCreateProject).not.toHaveBeenCalled();
      expect(result.current.location.pathname).toBe('/projects');
    });

    it('should not offer another copy while one unlisted copy failed to read, though another reads invalid', async () => {
      const failedRow = { ...unknownRow, workingCopyId: 'wc_failedreadcopy0000000', providerBasePath: '/other' };
      device.unknownRows = [unknownRow, failedRow];
      device.invalid.add(unknownRow.workingCopyId);
      const { result } = renderOpen();

      await act(async () => result.current.open(entry));

      expect(mockAskAwayCopy).not.toHaveBeenCalled();
      expect(mockCreateProject).not.toHaveBeenCalled();
      expect(toastMessages()).toEqual(['Twin Shaft can’t be opened right now']);
    });

    it('should not download beside an invalid copy that a refresh made readable-but-unknown under the lock', async () => {
      device.unknownRows = [unknownRow];
      device.invalid.add(unknownRow.workingCopyId);
      mockAskAwayCopy.mockImplementation(async () => {
        device.invalid.clear();
        return 'download';
      });
      const { result } = renderOpen();

      await act(async () => {
        await expect(result.current.open(entry)).rejects.toThrow(/changed while it was opening/u);
      });

      expect(mockCreateProject).not.toHaveBeenCalled();
    });

    const awayKey = workingCopyIdSchema.parse(`wc_${'a'.repeat(21)}`);
    const unknownKey = workingCopyIdSchema.parse(`wc_${'u'.repeat(21)}`);
    const away = new Set([awayKey]);
    it.each([
      { label: 'no rows', kind: 'clone', listed: [], rows: [] },
      { label: 'only away rows', kind: 'away', listed: [], rows: [{ workingCopyId: awayKey }] },
      { label: 'only rows it cannot read', kind: 'unknown', listed: [], rows: [{ workingCopyId: unknownKey }] },
      {
        label: 'away and unreadable rows',
        kind: 'unknown',
        listed: [],
        rows: [{ workingCopyId: awayKey }, { workingCopyId: unknownKey }],
      },
      {
        label: 'only copies in Trash',
        kind: 'trash',
        listed: [{ id: held.id, lastActivityAt: 1, deletedAt: 2 }],
        rows: [{ workingCopyId: held.id }],
      },
      {
        label: 'copies in Trash and an away row',
        kind: 'away',
        listed: [{ id: held.id, lastActivityAt: 1, deletedAt: 2 }],
        rows: [{ workingCopyId: held.id }, { workingCopyId: awayKey }],
      },
      {
        label: 'a live copy with no place',
        kind: 'unplaced',
        listed: [{ id: held.id, lastActivityAt: 1 }],
        rows: [{ workingCopyId: held.id }, { workingCopyId: awayKey }],
      },
    ])('should plan $label as $kind', ({ kind, listed, rows }) => {
      expect(planCloudOpen({ listed, rows, away }).kind).toBe(kind);
    });
  });

  it('should create the project under the remote’s id from the shared stub and connect after navigation', async () => {
    const entry: CloudProject = {
      id: projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb'),
      name: 'Bracket Beta',
      role: 'owner',
    };
    const { result } = renderOpen();

    await act(async () => result.current.open(entry));

    expect(mockCreateProject).toHaveBeenCalledWith(cloudProjectStub(entry));
    expect(result.current.location.pathname).toBe('/w/home/bracket-beta');
    expect(result.current.location.search).toBe('');
    /* The intent is the copy's own, on the key the create minted, and names the project it opens. */
    expect(tauCloudIntent.get(createdKey)).toBe('open');
    expect(tauCloudIntent.get(migratedWorkingCopyId(entry.id))).toBeUndefined();
    expect(localStorage.getItem(`tau:tau-cloud-intent:${createdKey}:project`)).toBe(entry.id);
    expect(result.current.location.state).toBeNull();
  });

  it('should start the open ahead of the route, the project asserted active after its stub (STO-25 SP6)', async () => {
    const entry: CloudProject = {
      id: projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb'),
      name: 'Bracket Beta',
      role: 'owner',
    };
    const { result } = renderOpen();

    await act(async () => result.current.open(entry));

    expect(mockOpenAhead).toHaveBeenCalledExactlyOnceWith({
      routeKey: createdKey,
      slugs: { workspaceSlug: 'home', projectSlug: 'bracket-beta' },
      asserted: true,
    });
    /* The navigation landed: the project's session takes the connection, so the gesture releases nothing. */
    expect(mockRelease).not.toHaveBeenCalled();
  });

  it('should still navigate when the early open throws as it starts (STO-25 SP6 review)', async () => {
    const reported = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockOpenAhead.mockImplementationOnce(() => {
      throw new Error('composition not ready');
    });
    const entry: CloudProject = {
      id: projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb'),
      name: 'Bracket Beta',
      role: 'owner',
    };
    const { result } = renderOpen();

    await act(async () => result.current.open(entry));

    expect(result.current.location.pathname).toBe('/w/home/bracket-beta');
    expect(reported).toHaveBeenCalledWith(
      expect.stringContaining('could not start'),
      expect.objectContaining({ message: 'composition not ready' }),
    );
    reported.mockRestore();
  });

  it('should start the open ahead of the route for a project this device holds, asserting nothing (STO-25 SP6)', async () => {
    const { result } = renderOpen();

    await act(async () => result.current.open({ id: held.projectId, name: held.name, role: 'owner' }));

    expect(mockOpenAhead).toHaveBeenCalledExactlyOnceWith({ routeKey: held.id, slugs: held.slugs });
  });

  it('keeps a journaled partial stub pending on its minted key after creation fails', async () => {
    const entry: CloudProject = {
      id: projectIdSchema.parse('proj_partialproject0000000'),
      name: 'Partial',
      role: 'owner',
    };
    mockCreateProject.mockImplementation(async (options: { id: string; cloudIntent?: 'open' }) => {
      journalCreate(options);
      throw new Error('quota');
    });
    const { result } = renderOpen();
    await act(async () => {
      await expect(result.current.open(entry)).rejects.toThrow('quota');
    });
    /* Its replay commits the stub: the next open must never treat that partial copy as a usable checkout. */
    expect(tauCloudIntent.get(createdKey)).toBe('open');
    expect(tauCloudIntent.get(migratedWorkingCopyId(entry.id))).toBeUndefined();
    expect(result.current.location.pathname).toBe('/projects');
  });

  it('leaves no intent behind a create that failed before it was journaled', async () => {
    const entry: CloudProject = {
      id: projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb'),
      name: 'Bracket Beta',
      role: 'owner',
    };
    mockCreateProject.mockRejectedValue(new Error('quota'));
    const { result } = renderOpen();
    await act(async () => {
      await expect(result.current.open(entry)).rejects.toThrow('quota');
    });
    expect(tauCloudIntent.get(createdKey)).toBeUndefined();
    expect(tauCloudIntent.get(migratedWorkingCopyId(entry.id))).toBeUndefined();
  });

  it('should refuse a stale invitation before creating a local shell', async () => {
    fetchMock.mockResolvedValue(Response.json([]));
    const view = renderOpen();
    await act(async () => {
      await expect(view.result.current.open(shared)).rejects.toThrow(CloudProjectUnavailableError);
    });
    expect(mockCreateProject).not.toHaveBeenCalled();
    expect(tauCloudIntent.get(migratedWorkingCopyId(shared.id))).toBeUndefined();
    expect(view.result.current.location.pathname).toBe('/projects');
  });

  it('should retain the local shell but settle a deletion during creation across library remount', async () => {
    const creation = Promise.withResolvers<{ id: string; slugs: { workspaceSlug: string; projectSlug: string } }>();
    mockCreateProject.mockImplementation(async (options: { id: string; cloudIntent?: 'open' }) => {
      journalCreate(options);
      return creation.promise;
    });
    const local: ProjectListItem = {
      ...migratedProjectListItem,
      id: workingCopyIdSchema.parse(createdKey),
      name: shared.name,
    };
    const view = renderOpen();
    let opened: Promise<void> | undefined;
    act(() => {
      opened = view.result.current.open(shared);
    });
    await waitFor(() => {
      expect(mockCreateProject).toHaveBeenCalledOnce();
    });
    expect(tauCloudIntent.get(createdKey)).toBe('open');
    expect(toLibraryRows({ projects: [local], held: [local], cloud: [], includeCloudOnly: true })[0]).toHaveProperty(
      'cloudOnly',
      true,
    );
    fetchMock.mockResolvedValue(Response.json([]));
    await act(async () => {
      const refusal = expect(opened).rejects.toThrow(CloudProjectUnavailableError);
      creation.resolve({ id: createdKey, slugs: createdSlugs('shared-bracket') });
      await refusal;
    });
    expect(view.result.current.location.pathname).toBe('/projects');
    view.unmount();
    const reloaded = renderHook(() => ({
      intent: useTauCloudIntent(createdKey),
      rows: toLibraryRows({ projects: [local], held: [local], cloud: [], includeCloudOnly: true }),
    }));
    expect(reloaded.result.current.intent).toBeUndefined();
    expect(reloaded.result.current.rows).toEqual([local]);
    expect(localStorage.getItem(`tau:tau-cloud-intent:${createdKey}`)).toBeNull();
    expect(localStorage.getItem(`tau:tau-cloud-intent:${createdKey}:account`)).toBeNull();
  });

  it('should retain the persisted open intent when the post-creation check is offline', async () => {
    mockCreateProject.mockImplementation(async (options: { id: string; cloudIntent?: 'open' }) => {
      journalCreate(options);
      fetchMock.mockRejectedValue(new TypeError('offline'));
      return { id: createdKey, slugs: createdSlugs('shared-bracket') };
    });
    const view = renderOpen();
    await act(async () => {
      await expect(view.result.current.open(shared)).rejects.toThrow('offline');
    });
    expect(mockCreateProject).toHaveBeenCalledOnce();
    expect(tauCloudIntent.get(createdKey)).toBe('open');
    expect(localStorage.getItem(`tau:tau-cloud-intent:${createdKey}`)).toBe('open');
    view.unmount();
    const reloaded = renderHook(() => useTauCloudIntent(createdKey));
    expect(reloaded.result.current).toBe('open');
  });

  it.each(['account', 'intent'])(
    'should preserve a newer %s intent after creation loses cloud access',
    async (change) => {
      mockCreateProject.mockImplementation(async (options: { id: string; cloudIntent?: 'open' }) => {
        journalCreate(options);
        if (change === 'account') {
          setRevisionSessionUser({ id: testUserId('account-b'), name: 'B' });
        }
        tauCloudIntent.set(createdKey, change === 'account' ? 'open' : 'connected', shared.id);
        fetchMock.mockResolvedValue(Response.json([]));
        return { id: createdKey, slugs: createdSlugs('shared-bracket') };
      });
      const view = renderOpen();
      await act(async () => {
        await expect(view.result.current.open(shared)).rejects.toThrow(CloudProjectUnavailableError);
      });
      expect(tauCloudIntent.get(createdKey)).toBe(change === 'account' ? 'open' : 'connected');
      expect(view.result.current.location.pathname).toBe('/projects');
      if (change === 'account') {
        expect(localStorage.getItem(`tau:tau-cloud-intent:${createdKey}:account`)).toBe('account-b');
      }
    },
  );

  it('should navigate to a project this device already holds instead of creating it again', async () => {
    const { result } = renderOpen();

    await act(async () => result.current.open({ id: held.projectId, name: held.name, role: 'owner' }));

    expect(mockCreateProject).not.toHaveBeenCalled();
    expect(result.current.location.pathname).toBe('/w/home/gearbox-alpha');
  });

  it('should say a project in this device’s Trash is there, offering the Trash, rather than failing', async () => {
    const { result } = renderOpen();

    await act(async () => result.current.open({ id: trashed.projectId, name: 'Old Hinge', role: 'owner' }));

    expect(mockCreateProject).not.toHaveBeenCalled();
    expect(result.current.location.pathname).toBe('/projects');
    expect(mockToastInfo).toHaveBeenCalledOnce();
    const [message, options] = mockToastInfo.mock.calls[0] ?? [];
    expect(message).toBe('Old Hinge is in Trash on this device');
    expect(options?.action.label).toBe('Show Trash');
    act(() => {
      mockToastInfo.mock.calls[0]?.[1].action.onClick();
    });

    expect(result.current.location.search).toBe('?trash=1');
  });
});

describe('cloudProjectStub', () => {
  it('should carry the remote’s id and name, no chat and no files', () => {
    expect(
      cloudProjectStub({
        id: projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb'),
        name: 'Bracket Beta',
        role: 'owner',
      }),
    ).toEqual({
      id: 'proj_bbbbbbbbbbbbbbbbbbbbb',
      cloudIntent: 'open',
      chat: false,
      deferInitialView: true,
      project: { name: 'Bracket Beta', description: '', tags: [], assets: { main: { entryPath: 'main.scad' } } },
      files: {},
    });
  });
});
