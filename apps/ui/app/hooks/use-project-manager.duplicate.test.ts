/* eslint-disable @typescript-eslint/naming-convention -- Test fixtures use React component names and literal workspace file paths. */
import { routeIdOf } from '@taucad/project-library/types/project-library.types';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { createProjectFixture } from '@taucad/ui-core/lib/project.fixture';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { testRootFiles } from '#runtime/project-library.fixture.js';
import type { ReactNode } from 'react';
import { createElement } from 'react';
import { consumableBytes } from '@taucad/fs-bridge';
import { projectToManifest, serializeProjectManifest } from '@taucad/types';
import type { Project, ProjectManifest } from '@taucad/types';
import type {
  PendingProjectOperation,
  PendingProjectStorage,
} from '@taucad/project-library/types/pending-project-operation.types';
import { testOperationId } from '@taucad/project-library/types/operation-id.fixture';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';

const sourceProject: Project = createProjectFixture({
  id: routeIdOf('proj_bbbbbbbbbbbbbbbbbbbbb'),
  name: 'Source',
  description: '',
  tags: [],
  assets: { main: { entryPath: 'main.ts' } },
});
const duplicateProject: Project = createProjectFixture({
  ...sourceProject,
  id: routeIdOf('proj_ccccccccccccccccccccc'),
  name: 'Source (Copy)',
});
const operationId = testOperationId('duplicate');
let lastManifest = serializeProjectManifest(projectToManifest(createProjectFixture(sourceProject)));
const phases: string[] = [];

/**
 * The source project's composed read returns authored files and selected
 * writable records, with control plane, chats and cache omitted.
 */
const mockReadDuplicateProjectFiles = vi.fn(
  async (): Promise<Record<string, Uint8Array<ArrayBuffer>>> => ({
    'main.ts': new Uint8Array([1]),
    'tau.json': serializeProjectManifest(projectToManifest(createProjectFixture(sourceProject))),
  }),
);
const mockSyncProjectRoots = vi.fn(async () => {
  phases.push('roots');
});
const mockCommitPendingProjectDirectory = vi.fn(async () => {
  phases.push('commit');
  return { status: 'committed' } as const;
});

/* A4b: the library reads the root file facade the runtime builds; here, one over this double. */
const rootFiles = testRootFiles({
  recordFiles: {
    readFile: vi.fn(async () => lastManifest),
    writeFiles: vi.fn(async () => {
      phases.push('files');
    }),
    writeFile: vi.fn(async (_path: string, bytes: Uint8Array<ArrayBuffer>) => {
      phases.push('manifest');
      lastManifest = bytes;
    }),
    exists: vi.fn(async () => false),
    rmdir: vi.fn(async () => undefined),
  },
  client: {
    verifyProjectRoute: vi.fn(async () => ({ status: 'discovery-required' })),
    listProjectManifests: vi.fn(async () => ({ roots: [], entries: [] })),
    /* Fast-path FW3: the duplicate's directory is allocated against one fresh listing of its root's names. */
    probeProjectDirectories: vi.fn(async () => ({ locations: [], names: [] })),
    commitPendingProjectDirectory: mockCommitPendingProjectDirectory,
  },
  workspace: { syncProjectRoots: mockSyncProjectRoots },
  readDuplicateProjectFiles: mockReadDuplicateProjectFiles,
});

const mockGetProjectFileSystemConfig = vi.fn();
const mockGetWorkspace = vi.fn();
const mockListWorkspaces = vi.fn(async (): Promise<Array<{ workspaceId: string }>> => []);
const mockCheckHandlePermission = vi.fn(async () => 'granted');
const mockSetProjectFileSystemConfig = vi.fn(async () => {
  phases.push('locator');
});
const mockPinHomeStorageBackend = vi.fn(async (backend: 'indexeddb' | 'opfs') => backend);
const mockGetProjectCreationLocation = vi.fn();
const mockSetProjectCreationLocation = vi.fn();
const mockRequestHomeStoragePersistence = vi.fn(async () => undefined);
vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  requestHomeStoragePersistence: mockRequestHomeStoragePersistence,
  pinHomeStorageBackend: mockPinHomeStorageBackend,
  getHomeStorageBackend: vi.fn(async () => 'opfs'),
  getProjectCreationLocation: mockGetProjectCreationLocation,
  setProjectCreationLocation: mockSetProjectCreationLocation,
  getProjectFileSystemConfig: mockGetProjectFileSystemConfig,
  getWorkspace: mockGetWorkspace,
  checkHandlePermission: mockCheckHandlePermission,
  setProjectFileSystemConfig: mockSetProjectFileSystemConfig,
  /* W7: the committed duplicate's row is registered under the key its operation journaled. */
  registerWorkingCopies: vi.fn(
    async (
      registrations: ReadonlyArray<{
        location: Readonly<Record<string, unknown>>;
        origin: string;
        recoveredKey?: string;
      }>,
    ) => {
      phases.push('locator');
      return registrations.map(({ location, origin, recoveredKey }) => ({
        status: 'registered',
        row: { ...location, workingCopyId: recoveredKey, origin },
      }));
    },
  ),
  getWorkingCopiesOfProject: vi.fn(async (projectId: string) => {
    const config = (await mockGetProjectFileSystemConfig(projectId)) as { projectId: string } | undefined;
    return config?.projectId === projectId ? [{ workingCopyId: projectId, origin: 'migrated', ...config }] : [];
  }),
  deleteProjectFileSystemConfig: vi.fn(async () => undefined),
  getAllProjectFileSystemConfigs: vi.fn(async () => []),
  listWorkspaces: mockListWorkspaces,
  subscribeProjectRootConfigurationChanges: vi.fn(() => vi.fn()),
}));

vi.mock('@taucad/files-ui/constants/browser.constants', () => ({
  isFileSystemAccessSupported: true,
  directoryPicker: () => ({
    available: true,
    backend: 'webaccess',
    pick: async (options?: { id?: string; mode?: 'read' | 'readwrite' }) => {
      const handle = await globalThis.window.showDirectoryPicker({
        id: options?.id,
        mode: options?.mode ?? 'readwrite',
      });
      return { backend: 'webaccess', handle };
    },
  }),
  webAccessDirectoryPicker: () => ({
    pick: async (options?: { id?: string; mode?: 'read' | 'readwrite' }) =>
      globalThis.window.showDirectoryPicker({ id: options?.id, mode: options?.mode ?? 'readwrite' }),
  }),
}));
vi.mock('#hooks/use-cookie.js', () => ({
  useCookie: (_name: string, defaultValue: string) => [defaultValue, vi.fn()],
}));

const duplicateCopyKey = workingCopyIdSchema.parse('wc_duplicatecopy00000000');
const pendingDuplicate: Extract<PendingProjectOperation, { kind: 'duplicate' }> = {
  operationId,
  kind: 'duplicate',
  backend: 'indexeddb',
  providerBasePath: '/source-copy',
  sourceProjectId: projectIdSchema.parse(sourceProject.id),
  projectId: projectIdSchema.parse(duplicateProject.id),
  manifest: projectToManifest(duplicateProject),
  /* W7: the duplicate is a new working copy, under a key minted for it. */
  library: {
    workingCopyId: duplicateCopyKey,
    projectId: projectIdSchema.parse(duplicateProject.id),
    lastActivityAt: 3,
  },
  files: { 'main.ts': { content: new Uint8Array([1]) } },
  chats: [],
};
type PrepareDuplicateInput = {
  readonly sourceProjectId: ProjectId;
  readonly targetProjectId: ProjectId;
  readonly targetWorkingCopyId: WorkingCopyId;
  readonly targetManifest: ProjectManifest;
  readonly files: Record<string, { readonly content: Uint8Array<ArrayBuffer> }>;
  readonly storage: PendingProjectStorage;
};
const mockDuplicate = vi.fn<
  (input: PrepareDuplicateInput) => Promise<Extract<PendingProjectOperation, { kind: 'duplicate' }>>
>(async () => {
  phases.push('pending');
  return pendingDuplicate;
});

vi.mock('@taucad/project-library/machines/project-manager.machine', async () => {
  const xstate = await import('xstate');
  return {
    projectManagerMachine: xstate.setup({}).createMachine({
      id: 'projectManager',
      initial: 'ready',
      context: { worker: undefined, wrappedWorker: undefined, error: undefined },
      states: { ready: {} },
    }),
  };
});
vi.mock('xstate', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    waitFor: vi.fn(async () => ({
      matches: (state: string) => state === 'ready',
      context: {
        wrappedWorker: {
          getPendingProjectOperations: vi.fn(async () => []),
          prepareProjectDuplicate: mockDuplicate,
          resumePendingProjectOperationResources: vi.fn(async () => {
            phases.push('resources');
            return [];
          }),
          completePendingProjectOperation: vi.fn(async () => {
            phases.push('complete');
          }),
        },
      },
    })),
  };
});

const { ProjectManagerProvider, useProjectManager } = await import('#hooks/use-project-manager.js');
const { ProjectLibrary } = await import('#runtime/project-library.js');
/* A2: the provider is over a library the runtime builds with its query client; each wrapper's client gets one here. */
const libraries = new WeakMap<QueryClient, InstanceType<typeof ProjectLibrary>>();
const libraryFor = (queryClient: QueryClient): InstanceType<typeof ProjectLibrary> => {
  let library = libraries.get(queryClient);
  if (library === undefined) {
    library = new ProjectLibrary({ queryClient, rootFiles: () => rootFiles });
    library.start();
    libraries.set(queryClient, library);
    startedLibraries.push(library);
  }
  return library;
};
/* A wrapper's library outlives its tree, as the runtime's does: stop it with the case. */
const startedLibraries: Array<InstanceType<typeof ProjectLibrary>> = [];
afterEach(() => {
  for (const library of startedLibraries.splice(0)) {
    library.stop();
  }
});
const { tauCloudIntent } = await import('#lib/tau-cloud-intent.js');

const createWrapper = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { readonly children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ProjectManagerProvider, { library: libraryFor(queryClient) }, children),
    );
  };
};

describe('useProjectManager.duplicateProject', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
      clear: () => {
        storage.clear();
      },
    });
    phases.length = 0;
    lastManifest = serializeProjectManifest(projectToManifest(createProjectFixture(sourceProject)));
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: sourceProject.id,
      backend: 'indexeddb',
      providerBasePath: '/source',
    });
    mockListWorkspaces.mockResolvedValue([]);
  });

  it('copies source files without tau.json and writes the fresh manifest last', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await act(async () => result.current.duplicateProject(routeIdOf(sourceProject.id)));

    const duplicateInput = mockDuplicate.mock.calls[0]?.[0];
    expect(duplicateInput?.sourceProjectId).toEqual(sourceProject.id);
    expect(duplicateInput?.targetManifest.name).toBe('Source (Copy)');
    expect(duplicateInput?.files).toEqual({ 'main.ts': { content: new Uint8Array([1]) } });
    expect(duplicateInput?.storage).toMatchObject({ backend: 'indexeddb' });
    expect(mockPinHomeStorageBackend).toHaveBeenCalledWith('indexeddb');
    expect(mockCommitPendingProjectDirectory).toHaveBeenCalledWith({
      providerBasePath: pendingDuplicate.providerBasePath,
      scope: { backend: 'indexeddb' },
      files: pendingDuplicate.files,
      projectId: duplicateProject.id,
      routeId: duplicateCopyKey,
      manifest: serializeProjectManifest(projectToManifest(duplicateProject)),
      /* The attempt hands its bytes over: the bridge transfers them instead of copying the import. */
      [consumableBytes]: true,
    });
    expect(phases).toEqual(['pending', 'commit', 'locator', 'roots', 'resources', 'complete']);
    expect(mockReadDuplicateProjectFiles).toHaveBeenCalledWith(`/projects/${sourceProject.id}`);
  });

  /* D19 (W11 a2): a copy has no remote of its own, so it backs up by default. */
  it('should mark the duplicate for backup by default', async () => {
    globalThis.localStorage.clear();
    /* The worker journals the row under the key the duplicate minted, as `object-store.worker.ts` does. */
    mockDuplicate.mockImplementationOnce(async (input) => ({
      ...pendingDuplicate,
      library: { ...pendingDuplicate.library, workingCopyId: workingCopyIdSchema.parse(input.targetWorkingCopyId) },
    }));
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    const created = await act(async () => result.current.duplicateProject(routeIdOf(sourceProject.id)));

    /* On the new copy's row key (W5, W7), never on the source's or on the project id. */
    expect(created.id).toBe(mockDuplicate.mock.calls[0]?.[0].targetWorkingCopyId);
    expect(tauCloudIntent.get(created.id)).toBe('default');
    expect(tauCloudIntent.get(migratedWorkingCopyId(created.projectId))).toBeUndefined();
    expect(tauCloudIntent.get(routeIdOf(sourceProject.id))).toBeUndefined();
  });

  /* Audit row 19: the worker journals the copy under its minted key before the page hears back, and the journal's
   * replay commits the copy, so the intent the replay needs is on that key first. */
  it('should keep the duplicate’s cloud intent on its key before the duplicate is journaled', async () => {
    globalThis.localStorage.clear();
    const seen: Array<string | undefined> = [];
    mockDuplicate.mockImplementationOnce(async (input) => {
      seen.push(tauCloudIntent.get(input.targetWorkingCopyId));
      return { ...pendingDuplicate, library: { ...pendingDuplicate.library, workingCopyId: duplicateCopyKey } };
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () => result.current.duplicateProject(routeIdOf(sourceProject.id)));

    expect(seen).toEqual(['default']);
  });

  /* A failed answer can come after the worker journaled (a transport failure once it wrote the journal), and a
   * replayed stub that lost its intent never backs up; an intent under a key nothing journaled is harmless. */
  it('should keep the duplicate’s cloud intent when the worker’s answer fails', async () => {
    globalThis.localStorage.clear();
    let key: WorkingCopyId | undefined;
    mockDuplicate.mockImplementationOnce(async (input) => {
      key = input.targetWorkingCopyId;
      throw new Error('transport closed');
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(act(async () => result.current.duplicateProject(routeIdOf(sourceProject.id)))).rejects.toThrow(
      'transport closed',
    );

    expect(key).toBeDefined();
    expect(tauCloudIntent.get(key!)).toBe('default');
  });

  it('journals workbench layout, views and entries beside authored files, with a fresh manifest', async () => {
    const layout = new Uint8Array([2]);
    const view = new Uint8Array([3]);
    const entries = new Uint8Array([4]);
    mockReadDuplicateProjectFiles.mockResolvedValueOnce({
      'main.ts': new Uint8Array([1]),
      'tau.json': serializeProjectManifest(projectToManifest(createProjectFixture(sourceProject))),
      '.tau/workbench/layout.json': layout,
      '.tau/workbench/views/v-abc12345.json': view,
      '.tau/workbench/entries.json': entries,
    });

    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await act(async () => result.current.duplicateProject(routeIdOf(sourceProject.id)));

    expect(mockDuplicate.mock.calls[0]?.[0].files).toEqual({
      'main.ts': { content: new Uint8Array([1]) },
      '.tau/workbench/layout.json': { content: layout },
      '.tau/workbench/views/v-abc12345.json': { content: view },
      '.tau/workbench/entries.json': { content: entries },
    });
    expect(mockCommitPendingProjectDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ manifest: serializeProjectManifest(projectToManifest(duplicateProject)) }),
    );
  });

  it('journals only selected project bytes, never the control plane, chats or cache', async () => {
    /* The raw directory read this replaced handed the journal every byte in the
     * project directory: the duplicate then carried the source's `.git`, its
     * chats under a foreign resource id, and its thumbnail (ZIP follow-up F-2). */
    mockReadDuplicateProjectFiles.mockResolvedValueOnce({
      'main.ts': new Uint8Array([1]),
      'tau.json': serializeProjectManifest(projectToManifest(createProjectFixture(sourceProject))),
    });

    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await act(async () => result.current.duplicateProject(routeIdOf(sourceProject.id)));

    const journalled = Object.keys(mockDuplicate.mock.calls[0]?.[0].files ?? {});
    expect(journalled).toEqual(['main.ts']);
    expect(mockReadDuplicateProjectFiles).toHaveBeenCalledWith(`/projects/${sourceProject.id}`);
  });

  it('records the same webaccess workspace on the duplicate', async () => {
    const handle = { kind: 'directory', name: 'Workspace' };
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: sourceProject.id,
      backend: 'webaccess',
      workspaceId: testWorkspaceId('alpha'),
      providerBasePath: '/source',
    });
    mockGetWorkspace.mockResolvedValue({
      workspace: { workspaceId: testWorkspaceId('alpha'), name: 'Workspace' },
      handle,
    });
    mockListWorkspaces.mockResolvedValue([{ workspaceId: testWorkspaceId('alpha') }]);
    mockDuplicate.mockResolvedValueOnce({
      ...pendingDuplicate,
      backend: 'webaccess',
      workspaceId: testWorkspaceId('alpha'),
    });

    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await act(async () => result.current.duplicateProject(routeIdOf(sourceProject.id)));
    const duplicateInput = mockDuplicate.mock.calls[0]?.[0];
    expect(duplicateInput?.sourceProjectId).toEqual(sourceProject.id);
    expect(duplicateInput?.targetManifest.name).toBe('Source (Copy)');
    expect(duplicateInput?.files).toEqual({ 'main.ts': { content: new Uint8Array([1]) } });
    expect(duplicateInput?.storage).toMatchObject({
      backend: 'webaccess',
      workspaceId: testWorkspaceId('alpha'),
    });
    expect(mockPinHomeStorageBackend).not.toHaveBeenCalled();
    expect(mockRequestHomeStoragePersistence).not.toHaveBeenCalled();
    expect(mockGetProjectCreationLocation).not.toHaveBeenCalled();
    expect(mockSetProjectCreationLocation).not.toHaveBeenCalled();
  });

  it('leaves the duplicate pending when source-file copying fails', async () => {
    mockReadDuplicateProjectFiles.mockRejectedValueOnce(new Error('copy failed'));
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(act(async () => result.current.duplicateProject(routeIdOf(sourceProject.id)))).rejects.toThrow(
      'copy failed',
    );
    expect(phases).toEqual([]);
  });

  it('rejects memory-backed sources before preparing a duplicate', async () => {
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: sourceProject.id,
      backend: 'memory',
      storageRootKey: 'memory:test',
      providerBasePath: '/source',
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await expect(act(async () => result.current.duplicateProject(routeIdOf(sourceProject.id)))).rejects.toMatchObject({
      name: 'WorkspaceDirectoryRequiredError',
      code: 'unsupported',
    });
    expect(mockDuplicate).not.toHaveBeenCalled();
  });
});
