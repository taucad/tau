// @vitest-environment jsdom
import { projectIdSchema } from '@taucad/types';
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

const { mockCreateProject, mockToastInfo, useProjectsOptions, mockGetConfig, mockOpenAhead, mockRelease } = vi.hoisted(
  () => {
    const release = vi.fn<() => void>();
    return {
      mockRelease: release,
      mockOpenAhead: vi.fn((_gesture: unknown) => release),
      mockCreateProject: vi.fn(),
      mockGetConfig: vi.fn(),
      mockToastInfo: vi.fn<(message: string, options: { action: { label: string; onClick: () => void } }) => void>(),
      useProjectsOptions: [] as unknown[],
    };
  },
);
/* STO-25 SP6: the registry's early open, as the runtime hands it to the gesture. */
vi.mock('#runtime/app-runtime-provider.js', () => ({ useOptionalAppRuntime: () => ({ runtime: true }) }));
vi.mock('#runtime/app-runtime.js', () => ({ selectRuntimeOpenAhead: () => mockOpenAhead }));
vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({ getProjectFileSystemConfig: mockGetConfig }));
vi.mock('#hooks/use-projects.js', () => ({
  useProjects: (options: unknown) => {
    useProjectsOptions.push(options);
    return { projects: [held, trashed] };
  },
}));
vi.mock('@taucad/ui/components/sonner', () => ({ toast: { info: mockToastInfo } }));
vi.mock('#hooks/use-project-manager.js', () => ({
  useProjectManager: () => ({ createProject: mockCreateProject, getProjects: async () => [] }),
}));

const { cloudProjectStub, useOpenCloudProject } = await import('#hooks/use-open-cloud-project.js');

const wrapper = ({ children }: { readonly children: ReactNode }): React.JSX.Element => (
  <MemoryRouter initialEntries={['/projects']}>{children}</MemoryRouter>
);

const renderOpen = () => renderHook(() => ({ open: useOpenCloudProject(), location: useLocation() }), { wrapper });
/* Opened here before the working-copies store, its row keeps the project id as its key (OQ3). */
const shared: CloudProject = { id: migratedProjectListItem.projectId, name: 'Shared bracket', role: 'write' };
const fetchMock = vi.fn<typeof fetch>();

describe('useOpenCloudProject', () => {
  beforeEach(() => {
    localStorage.clear();
    setRevisionSessionUser({ id: 'account-a', name: 'A' });
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () =>
      Response.json([
        { id: 'proj_bbbbbbbbbbbbbbbbbbbbb', name: 'Bracket Beta' },
        { id: 'partial-project', name: 'Partial' },
        shared,
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);
    mockCreateProject.mockReset();
    mockGetConfig.mockReset();
    mockToastInfo.mockReset();
    mockOpenAhead.mockClear();
    mockRelease.mockClear();
    mockCreateProject.mockResolvedValue({
      id: 'proj_bbbbbbbbbbbbbbbbbbbbb',
      slugs: { workspaceSlug: 'home', projectSlug: 'bracket-beta' },
    });
  });

  afterEach(() => {
    cleanup();
    setRevisionSessionUser(undefined);
    vi.unstubAllGlobals();
  });

  it('should create the project under the remote’s id from the shared stub and connect after navigation', async () => {
    const entry: CloudProject = { id: 'proj_bbbbbbbbbbbbbbbbbbbbb', name: 'Bracket Beta', role: 'owner' };
    const { result } = renderOpen();

    await act(async () => result.current.open(entry));

    expect(mockCreateProject).toHaveBeenCalledWith(cloudProjectStub(entry));
    expect(result.current.location.pathname).toBe('/w/home/bracket-beta');
    expect(result.current.location.search).toBe('');
    expect(tauCloudIntent.get(entry.id)).toBe('open');
    expect(result.current.location.state).toBeNull();
  });

  it('should start the open ahead of the route, the project asserted active after its stub (STO-25 SP6)', async () => {
    const entry: CloudProject = { id: 'proj_bbbbbbbbbbbbbbbbbbbbb', name: 'Bracket Beta', role: 'owner' };
    const { result } = renderOpen();

    await act(async () => result.current.open(entry));

    expect(mockOpenAhead).toHaveBeenCalledExactlyOnceWith({
      projectId: entry.id,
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
    const entry: CloudProject = { id: 'proj_bbbbbbbbbbbbbbbbbbbbb', name: 'Bracket Beta', role: 'owner' };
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

    expect(mockOpenAhead).toHaveBeenCalledExactlyOnceWith({ projectId: held.id, slugs: held.slugs });
  });

  it.each(['present', 'unreadable'])('keeps a %s partial stub pending after creation fails', async (state) => {
    const entry: CloudProject = { id: 'partial-project', name: 'Partial', role: 'owner' };
    if (state === 'present') {
      mockGetConfig.mockResolvedValue({ backend: 'indexeddb' });
    } else {
      mockGetConfig.mockRejectedValue(new Error('storage unavailable'));
    }
    mockCreateProject.mockRejectedValue(new Error('quota'));
    const { result } = renderOpen();
    await act(async () => {
      await expect(result.current.open(entry)).rejects.toThrow('quota');
    });
    expect(tauCloudIntent.get(entry.id)).toBe('open');
    expect(result.current.location.pathname).toBe('/projects');
    tauCloudIntent.set(entry.id, undefined);
  });

  it('should refuse a stale invitation before creating a local shell', async () => {
    fetchMock.mockResolvedValue(Response.json([]));
    const view = renderOpen();
    await act(async () => {
      await expect(view.result.current.open(shared)).rejects.toThrow(CloudProjectUnavailableError);
    });
    expect(mockCreateProject).not.toHaveBeenCalled();
    expect(tauCloudIntent.get(shared.id)).toBeUndefined();
    expect(view.result.current.location.pathname).toBe('/projects');
  });

  it('should retain the local shell but settle a deletion during creation across library remount', async () => {
    const creation = Promise.withResolvers<{ slugs: { workspaceSlug: string; projectSlug: string } }>();
    mockCreateProject.mockReturnValue(creation.promise);
    const local = { ...migratedProjectListItem, name: shared.name };
    const view = renderOpen();
    let opened: Promise<void> | undefined;
    act(() => {
      opened = view.result.current.open(shared);
    });
    await waitFor(() => {
      expect(mockCreateProject).toHaveBeenCalledOnce();
    });
    expect(tauCloudIntent.get(shared.id)).toBe('open');
    expect(toLibraryRows({ projects: [local], held: [local], cloud: [], includeCloudOnly: true })[0]).toHaveProperty(
      'cloudOnly',
      true,
    );
    fetchMock.mockResolvedValue(Response.json([]));
    await act(async () => {
      const refusal = expect(opened).rejects.toThrow(CloudProjectUnavailableError);
      creation.resolve({ slugs: { workspaceSlug: 'home', projectSlug: 'shared-bracket' } });
      await refusal;
    });
    expect(view.result.current.location.pathname).toBe('/projects');
    view.unmount();
    const reloaded = renderHook(() => ({
      intent: useTauCloudIntent(shared.id),
      rows: toLibraryRows({ projects: [local], held: [local], cloud: [], includeCloudOnly: true }),
    }));
    expect(reloaded.result.current.intent).toBeUndefined();
    expect(reloaded.result.current.rows).toEqual([local]);
    expect(localStorage.getItem(`tau:tau-cloud-intent:${shared.id}`)).toBeNull();
    expect(localStorage.getItem(`tau:tau-cloud-intent:${shared.id}:account`)).toBeNull();
  });

  it('should retain the persisted open intent when the post-creation check is offline', async () => {
    mockCreateProject.mockImplementation(async () => {
      fetchMock.mockRejectedValue(new TypeError('offline'));
      return { slugs: { workspaceSlug: 'home', projectSlug: 'shared-bracket' } };
    });
    const view = renderOpen();
    await act(async () => {
      await expect(view.result.current.open(shared)).rejects.toThrow('offline');
    });
    expect(mockCreateProject).toHaveBeenCalledOnce();
    expect(tauCloudIntent.get(shared.id)).toBe('open');
    expect(localStorage.getItem(`tau:tau-cloud-intent:${shared.id}`)).toBe('open');
    view.unmount();
    const reloaded = renderHook(() => useTauCloudIntent(shared.id));
    expect(reloaded.result.current).toBe('open');
  });

  it.each(['account', 'intent'])(
    'should preserve a newer %s intent after creation loses cloud access',
    async (change) => {
      mockCreateProject.mockImplementation(async () => {
        if (change === 'account') {
          setRevisionSessionUser({ id: 'account-b', name: 'B' });
        }
        tauCloudIntent.set(shared.id, change === 'account' ? 'open' : 'connected');
        fetchMock.mockResolvedValue(Response.json([]));
        return { slugs: { workspaceSlug: 'home', projectSlug: 'shared-bracket' } };
      });
      const view = renderOpen();
      await act(async () => {
        await expect(view.result.current.open(shared)).rejects.toThrow(CloudProjectUnavailableError);
      });
      expect(tauCloudIntent.get(shared.id)).toBe(change === 'account' ? 'open' : 'connected');
      expect(view.result.current.location.pathname).toBe('/projects');
      if (change === 'account') {
        expect(localStorage.getItem(`tau:tau-cloud-intent:${shared.id}:account`)).toBe('account-b');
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

    expect(useProjectsOptions.at(-1)).toEqual({ scope: 'all' });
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
    expect(cloudProjectStub({ id: 'proj_bbbbbbbbbbbbbbbbbbbbb', name: 'Bracket Beta', role: 'owner' })).toEqual({
      id: 'proj_bbbbbbbbbbbbbbbbbbbbb',
      chat: false,
      deferInitialView: true,
      project: { name: 'Bracket Beta', description: '', tags: [], assets: { main: { entryPath: 'main.scad' } } },
      files: {},
    });
  });
});
