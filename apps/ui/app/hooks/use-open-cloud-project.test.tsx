// @vitest-environment jsdom
import { projectIdSchema } from '@taucad/types';
import { workingCopyIdSchema } from '@taucad/project-core/project-id';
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

const { mockCreateProject, mockToastInfo, useProjectsOptions, mockOpenAhead, mockRelease } = vi.hoisted(() => {
  const release = vi.fn<() => void>();
  return {
    mockRelease: release,
    mockOpenAhead: vi.fn((_gesture: unknown) => release),
    mockCreateProject: vi.fn(),
    mockToastInfo: vi.fn<(message: string, options: { action: { label: string; onClick: () => void } }) => void>(),
    useProjectsOptions: [] as unknown[],
  };
});
/* STO-25 SP6: the registry's early open, as the runtime hands it to the gesture. */
vi.mock('#runtime/app-runtime-provider.js', () => ({ useOptionalAppRuntime: () => ({ runtime: true }) }));
vi.mock('#runtime/app-runtime.js', () => ({ selectRuntimeOpenAhead: () => mockOpenAhead }));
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
const shared: CloudProject = { id: migratedProjectListItem.projectId, name: 'Shared bracket', role: 'write' };
/* The key a create mints for the copy it makes (W7, OQ3): never the project id. */
const createdKey = 'wc_bbbbbbbbbbbbbbbbbbbbb';
const createdSlugs = (projectSlug: string) => ({ workspaceSlug: 'home', projectSlug });
/**
 * The create as the library runs it: the stub's `open` intent is set on the minted key once the create is journaled,
 * before anything else can fail (audit row 19).
 */
const journalCreate = (options: { readonly id: string; readonly cloudIntent?: 'open' }): void => {
  if (options.cloudIntent !== undefined) {
    tauCloudIntent.set(createdKey, options.cloudIntent, options.id);
  }
};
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
    mockToastInfo.mockReset();
    mockOpenAhead.mockClear();
    mockRelease.mockClear();
    mockCreateProject.mockImplementation(async (options: { id: string; cloudIntent?: 'open' }) => {
      journalCreate(options);
      return { id: createdKey, slugs: createdSlugs('bracket-beta') };
    });
  });

  afterEach(() => {
    cleanup();
    tauCloudIntent.set(createdKey, undefined, 'proj_bbbbbbbbbbbbbbbbbbbbb');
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
    /* The intent is the copy's own, on the key the create minted, and names the project it opens. */
    expect(tauCloudIntent.get(createdKey)).toBe('open');
    expect(tauCloudIntent.get(entry.id)).toBeUndefined();
    expect(localStorage.getItem(`tau:tau-cloud-intent:${createdKey}:project`)).toBe(entry.id);
    expect(result.current.location.state).toBeNull();
  });

  it('should start the open ahead of the route, the project asserted active after its stub (STO-25 SP6)', async () => {
    const entry: CloudProject = { id: 'proj_bbbbbbbbbbbbbbbbbbbbb', name: 'Bracket Beta', role: 'owner' };
    const { result } = renderOpen();

    await act(async () => result.current.open(entry));

    expect(mockOpenAhead).toHaveBeenCalledExactlyOnceWith({
      projectId: createdKey,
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

  it('keeps a journaled partial stub pending on its minted key after creation fails', async () => {
    const entry: CloudProject = { id: 'partial-project', name: 'Partial', role: 'owner' };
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
    expect(tauCloudIntent.get(entry.id)).toBeUndefined();
    expect(result.current.location.pathname).toBe('/projects');
  });

  it('leaves no intent behind a create that failed before it was journaled', async () => {
    const entry: CloudProject = { id: 'proj_bbbbbbbbbbbbbbbbbbbbb', name: 'Bracket Beta', role: 'owner' };
    mockCreateProject.mockRejectedValue(new Error('quota'));
    const { result } = renderOpen();
    await act(async () => {
      await expect(result.current.open(entry)).rejects.toThrow('quota');
    });
    expect(tauCloudIntent.get(createdKey)).toBeUndefined();
    expect(tauCloudIntent.get(entry.id)).toBeUndefined();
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
          setRevisionSessionUser({ id: 'account-b', name: 'B' });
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
      cloudIntent: 'open',
      chat: false,
      deferInitialView: true,
      project: { name: 'Bracket Beta', description: '', tags: [], assets: { main: { entryPath: 'main.scad' } } },
      files: {},
    });
  });
});
