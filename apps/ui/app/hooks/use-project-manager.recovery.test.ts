/* eslint-disable @typescript-eslint/naming-convention -- Test fixtures use React component names and literal workspace file paths. */
/**
 * Recovery rows of the library (charter I8; app-state orchestration A0.4).
 *
 * Characterisation of `ProjectManagerProvider`. A0.4 wrote the rows where the
 * pre-A3b code broke the invariant its title names as `it.fails`; A3b, which
 * wired the library machines, flipped them to `it`.
 *
 * Ordering is held by deferred promises. `settle` drains every pending
 * continuation through the fake clock, which fires nothing: none of these
 * paths owns a timer.
 */
import { routeIdOf, routeKeysOf } from '@taucad/project-library/types/project-library.types';
import { migratedLibraryState } from '@taucad/project-library/runtime/project-library.fixture';
import { createProjectFixture } from '@taucad/ui-core/lib/project.fixture';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testRootFiles } from '#runtime/project-library.fixture.js';
import { disconnectRemoteFlags } from '#flags/remote-flags.js';
import { mock } from 'vitest-mock-extended';
import type { ReactNode } from 'react';
import { createElement } from 'react';
import type { Chat } from '@taucad/chat';
import type {
  ProjectDiscoveryResult,
  ProjectLocator,
  ProjectRouteVerification,
  WatchEvent,
  WatchRequest,
  ProjectAbsence,
} from '@taucad/filesystem';
import { projectToManifest, serializeProjectManifest, projectIdSchema } from '@taucad/types';
import type { Project } from '@taucad/types';
import { defaultPanelState } from '@taucad/ui-core/constants/editor.constants';
import type {
  ProjectFileSystemConfig,
  WorkingCopyRegistered,
  WorkingCopyRegistration,
} from '@taucad/files-ui/filesystem/handle-store';
import { rememberWorkingCopies } from '@taucad/files-ui/filesystem/working-copy-row';
import type { WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import { generateWorkingCopyId, migratedWorkingCopyId } from '@taucad/project-core/project-id';
import type { FileManagerProxy } from '#machines/file-manager.machine.types.js';
import type { PendingProjectOperation } from '@taucad/project-library/types/pending-project-operation.types';
import type { ProjectLibraryState } from '@taucad/project-library/types/project-library.types';
import { testOperationId } from '@taucad/project-library/types/operation-id.fixture';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';
import { journaledProjectIdSchema } from '@taucad/project-library/types/journal-ids';

/* Discovery brands a project id where it reads the identity record (project identity W2); the fixtures do too. */
const fakeProjectId = projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa');
const fakeProject: Project = createProjectFixture({
  id: migratedWorkingCopyId(fakeProjectId),
  name: 'Test Project',
  description: '',
  tags: [],
  assets: { main: { entryPath: 'main.ts' } },
});
const fakeLocator: ProjectLocator = {
  backend: 'opfs',
  storageRootKey: 'opfs:origin',
  relativeDirectory: 'test-project',
};
const completeRoots: ProjectDiscoveryResult['roots'] = [{ status: 'complete', root: { backend: 'opfs' } }];
const validProjectDiscovery: ProjectDiscoveryResult = {
  roots: completeRoots,
  entries: [
    { status: 'valid', projectId: fakeProjectId, manifest: projectToManifest(fakeProject), locator: fakeLocator },
  ],
};
const emptyDiscovery: ProjectDiscoveryResult = { roots: completeRoots, entries: [] };
const manifestBytes = serializeProjectManifest(projectToManifest(fakeProject));
const operationId = testOperationId('create');
/** A creation a reload interrupted: this tab replays it from the journal. */
const pendingCreate: Extract<PendingProjectOperation, { kind: 'create' }> = {
  operationId,
  kind: 'create',
  backend: 'opfs',
  providerBasePath: fakeLocator.relativeDirectory,
  projectId: fakeProjectId,
  manifest: projectToManifest(fakeProject),
  library: migratedLibraryState(fakeProjectId, { lastActivityAt: 10 }),
  files: {},
  editorState: {
    workingCopyId: routeKeysOf(fakeProjectId).routeId,
    openFiles: [],
    activePaneId: undefined,
    focusedChatId: undefined,
    panelState: defaultPanelState,
    fileSidebars: {},
    graphicsBackendPreferences: {},
    updatedAt: 10,
  },
};
/** The same creation, rooted in a workspace folder this tab can lose and get back. */
const workspaceId = testWorkspaceId('dead');
const pendingWorkspaceCreate: Extract<PendingProjectOperation, { kind: 'create' }> = {
  ...pendingCreate,
  backend: 'webaccess',
  workspaceId,
};
const returnedWorkspace = {
  workspace: { workspaceId, name: 'Workspace' },
  handle: mock<FileSystemDirectoryHandle>({ kind: 'directory', name: 'tau-workspace' }),
};
/**
 * Journal the workspace-rooted creation and make its workspace known to this tab. Its folder's handle is gone
 * until `workspaceReturns` hands it back, so until then every write into it fails `workspace-unavailable`.
 */
const useWorkspaceRow = (): void => {
  mockWebAccessAvailable = true;
  journal = [pendingWorkspaceCreate];
  mockListWorkspaces.mockResolvedValue([{ workspaceId }]);
};
/** Whether the folder's handle is held; the handle store mounts a workspace root only then. */
let workspaceConnected = false;
const workspaceReturns = (): void => {
  workspaceConnected = true;
  mockGetWorkspace.mockResolvedValue(returnedWorkspace);
};
/** Discovery sees the workspace folder only while its handle is held; a replay roots the project there. */
const discoverWorkspaceWhileConnected = (): void => {
  mockListProjectManifests.mockImplementation(async () => {
    if (!workspaceConnected) {
      return { roots: [], entries: [] };
    }
    return {
      roots: [
        {
          status: 'complete',
          root: { backend: 'webaccess', workspaceId, directoryHandle: returnedWorkspace.handle },
        },
      ],
      entries: [
        {
          status: 'valid',
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          locator: {
            ...fakeLocator,
            backend: 'webaccess',
            storageRootKey: `webaccess:${workspaceId}`,
            workspaceId,
          },
        },
      ],
    };
  });
};
/** The journal's rows: completing an operation deletes its row, as the worker does. */
let journal: PendingProjectOperation[] = [];
const failedRecovery = (reason: string) => ({
  operationId,
  /* The project's migrated copy: its route is its project id's key. */
  routeId: migratedWorkingCopyId(fakeProjectId),
  projectId: fakeProjectId,
  kind: 'create',
  status: 'failed',
  reason,
});

// ── File manager double ─────────────────────────────────────────────────────

const nativeWatches = new Set<(event: WatchEvent) => void>();
const watchReady = (_request: WatchRequest, listener: (event: WatchEvent) => void) => {
  nativeWatches.add(listener);
  return {
    ready: Promise.resolve(),
    closed: new Promise<void>(() => {
      /* This watch stays open until fixture disposal. */
    }),
    dispose: () => {
      nativeWatches.delete(listener);
    },
  };
};
/** A manifest write or delete heard by the discovery watch: it moves the discovery epoch. */
const emitManifestChange = (path: string): void => {
  for (const listener of nativeWatches) {
    listener({ type: 'delete', path });
  }
};
const mockListProjectManifests = vi.fn<() => Promise<ProjectDiscoveryResult>>();
const mockVerifyProjectRoute = vi.fn<(input: { projectId: string }) => Promise<ProjectRouteVerification>>();
/*
 * Storage's answer to `verifyAbsent` (fast-path FW2, index-contract review A1): this suite's disk is what its discovery
 * double lists, read without consuming a queued result or counting a call. A row that tests the proof itself sets
 * its own answer.
 */
const mockVerifyAbsent = vi.fn<(projectId: string) => Promise<ProjectAbsence>>(async (projectId) => {
  const listed = await mockListProjectManifests.getMockImplementation()?.();
  const locators = (listed?.entries ?? []).flatMap((entry) =>
    'projectId' in entry && entry.projectId === projectId ? [entry.locator] : [],
  );
  return locators.length === 0 ? { status: 'absent' } : { status: 'present', locators };
});
const mockCommitPendingProjectDirectory = vi.fn<FileManagerProxy['commitPendingProjectDirectory']>();
const mockPermanentlyDeleteProjectDirectory = vi.fn<FileManagerProxy['permanentlyDeleteProjectDirectory']>();
const mockSyncProjectRoots = vi.fn<() => Promise<void>>();
const mockReadFile = vi.fn(async (path: string) => {
  if (path.endsWith('/.tau/library.json')) {
    throw new Error(`ENOENT: ${path}`);
  }
  return manifestBytes;
});
/* One object for every render, as the provider's file manager is: a fresh one
 * per render would re-run every effect keyed on it and move the epoch. */
const mockFileManager = {
  workerChangeChannel: { watchReady },
  // Chat metadata is not what these rows observe: its watches stay quiet.
  watchRecordFile: () => ({
    ready: Promise.resolve(),
    closed: new Promise<void>(() => {
      /* This watch stays open until fixture disposal. */
    }),
    dispose: () => undefined,
  }),
  recordFiles: {
    readFile: mockReadFile,
    writeFile: vi.fn(async () => undefined),
    writeFiles: vi.fn(async () => undefined),
    stat: vi.fn(async () => ({ type: 'file', size: 12, mtimeMs: 1_700_000_000_000 })),
    exists: vi.fn(async () => false),
    rmdir: vi.fn(async (path: string) => {
      throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
    }),
  },
  client: {
    listProjectManifests: mockListProjectManifests,
    verifyProjectRoute: mockVerifyProjectRoute,
    verifyAbsent: mockVerifyAbsent,
    commitPendingProjectDirectory: mockCommitPendingProjectDirectory,
    permanentlyDeleteProjectDirectory: mockPermanentlyDeleteProjectDirectory,
  },
  workspace: { syncProjectRoots: mockSyncProjectRoots },
  scopedStorage: { readShallowDirectory: vi.fn(async () => []) },
};
/* A4b: the library reads the root file facade the runtime builds; here, one over the double. */
const rootFiles = testRootFiles(mockFileManager);

// ── Durable route configuration double ──────────────────────────────────────

/**
 * Working-copy rows by key: what the handle store holds (W7). A config written with no key is a migrated row, keyed by
 * its project id; every row read is remembered in this realm, as the store's reads remember it.
 */
const routeConfigs = new Map<string, ProjectFileSystemConfig>();
const rowOf = (config: ProjectFileSystemConfig): WorkingCopyRow => {
  const fields = { workingCopyId: migratedWorkingCopyId(config.projectId), origin: 'migrated', ...config };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a test row: the config and its key.
  const row = fields as WorkingCopyRow;
  rememberWorkingCopies([row]);
  return row;
};
const keyOfConfig = (config: ProjectFileSystemConfig): string =>
  (config as Partial<WorkingCopyRow>).workingCopyId ?? config.projectId;
const mockSetProjectFileSystemConfig = vi.fn(async (config: ProjectFileSystemConfig) => {
  routeConfigs.set(keyOfConfig(config), config);
});
const samePlaceAs = (left: ProjectFileSystemConfig, right: ProjectFileSystemConfig): boolean =>
  left.backend === right.backend &&
  left.providerBasePath === right.providerBasePath &&
  (left.backend !== 'webaccess' || (right.backend === 'webaccess' && left.workspaceId === right.workspaceId));
const mockRegisterWorkingCopies = vi.fn(
  async (registrations: readonly WorkingCopyRegistration[]): Promise<WorkingCopyRegistered[]> =>
    registrations.map(({ location, origin, recoveredKey }): WorkingCopyRegistered => {
      const there = [...routeConfigs.values()].find((config) => samePlaceAs(config, location));
      if (there !== undefined) {
        return there.projectId === location.projectId
          ? { status: 'existing', row: rowOf(there) }
          : { status: 'skipped', occupant: rowOf(there) };
      }
      const workingCopyId =
        recoveredKey !== undefined && !routeConfigs.has(recoveredKey) ? recoveredKey : generateWorkingCopyId();
      const fields = { ...location, workingCopyId, origin };
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one row of the location's arm.
      const row = fields as WorkingCopyRow;
      routeConfigs.set(workingCopyId, row);
      return { status: 'registered', row: rowOf(row) };
    }),
);
const mockDeleteProjectFileSystemConfig = vi.fn(async (projectId: string) => {
  routeConfigs.delete(projectId);
});
const mockListWorkspaces = vi.fn<() => Promise<Array<{ workspaceId: string }>>>();
/** The retained handle of a workspace: absent while its folder is disconnected. */
const mockGetWorkspace =
  vi.fn<
    (workspaceId: string) => Promise<{ workspace: { workspaceId: string; name: string }; handle: unknown } | undefined>
  >();
/** Whether this tab may write through a held folder handle; `prompt` means the person must grant it again. */
const mockCheckHandlePermission = vi.fn<(handle: unknown) => Promise<'granted' | 'prompt' | 'denied'>>();
let projectRootConfigurationListener: (() => void) | undefined;
vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  requestHomeStoragePersistence: vi.fn(async () => undefined),
  createWorkspace: vi.fn(),
  createNodeWorkspace: vi.fn(),
  getWorkspaceMetadata: vi.fn(async () => undefined),
  isNodeWorkspaceConnected: vi.fn(async () => true),
  isNodeWorkspace: (workspace: { path?: string }) => workspace.path !== undefined,
  listWorkspaces: mockListWorkspaces,
  setProjectFileSystemConfig: mockSetProjectFileSystemConfig,
  getProjectFileSystemConfig: vi.fn(async (key: string) => {
    const config = routeConfigs.get(key);
    return config === undefined ? undefined : rowOf(config);
  }),
  getWorkingCopiesOfProject: vi.fn(async (projectId: string) =>
    [...routeConfigs.values()].filter((config) => config.projectId === projectId).map((config) => rowOf(config)),
  ),
  registerWorkingCopies: mockRegisterWorkingCopies,
  getHomeStorageBackend: vi.fn(async () => 'opfs'),
  getProjectCreationLocation: vi.fn(async () => ({ location: { kind: 'home' }, repaired: undefined })),
  setProjectCreationLocation: vi.fn(async () => undefined),
  getWorkspace: mockGetWorkspace,
  checkHandlePermission: mockCheckHandlePermission,
  requestHandlePermission: vi.fn(async () => true),
  deleteProjectFileSystemConfig: mockDeleteProjectFileSystemConfig,
  getAllProjectFileSystemConfigs: vi.fn(async () => [...routeConfigs.values()].map((config) => rowOf(config))),
  pinHomeStorageBackend: vi.fn(async (backend: 'indexeddb' | 'opfs') => backend),
  subscribeProjectRootConfigurationChanges: (listener: () => void) => {
    projectRootConfigurationListener = listener;
    return () => {
      projectRootConfigurationListener = undefined;
    };
  },
  applyProjectFileSystemConfigChanges: vi.fn(
    async ({ upserts, deletes }: { upserts: readonly ProjectFileSystemConfig[]; deletes: readonly string[] }) => {
      await Promise.all(upserts.map(async (config) => mockSetProjectFileSystemConfig(config)));
      await Promise.all(deletes.map(async (projectId) => mockDeleteProjectFileSystemConfig(projectId)));
    },
  ),
  repairWorkspaceBindings: vi.fn(),
}));
/** Another tab announced a root-configuration change: a re-picked workspace is one. */
const announceRootConfigurationChange = (): void => {
  projectRootConfigurationListener?.();
};

vi.mock('#filesystem/build-skew.js', () => ({
  buildId: 1,
  // Read when `stale-build-recovery` loads, which the agent host client's worker replacement imports (FP10).
  lookupBudget: 0,
  isBuildSuperseded: () => false,
  subscribeBuildSkew: () => () => undefined,
}));
/** Whether this browser can hold a workspace folder; only the workspace row turns it on. */
let mockWebAccessAvailable = false;
vi.mock('@taucad/files-ui/constants/browser.constants', () => ({
  isFileSystemAccessSupported: false,
  directoryPicker: () => ({ available: mockWebAccessAvailable, backend: 'webaccess', pick: async () => undefined }),
  webAccessDirectoryPicker: () => undefined,
}));
vi.mock('#chat-clients/use-project-name-client.js', () => ({
  useProjectNameClient: () => ({ generate: vi.fn(async () => 'Unnamed') }),
}));
vi.mock('#hooks/use-cookie.js', () => ({
  useCookie: (_name: string, defaultValue: string) => [defaultValue, vi.fn()],
}));

// ── Object-store worker double ──────────────────────────────────────────────

const mockGetPendingProjectOperations = vi.fn<() => Promise<PendingProjectOperation[]>>();
const mockResumeResources = vi.fn<(operationId: string) => Promise<readonly Chat[]>>();
const mockCompletePending = vi.fn<(operationId: string) => Promise<void>>();
const mockBeginPermanentDeleteProject = vi.fn<(projectId: string, storage: unknown) => Promise<string>>();
const mockPrepareProjectCreation = vi.fn<(input: unknown) => Promise<PendingProjectOperation>>();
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
          getPendingProjectOperations: mockGetPendingProjectOperations,
          resumePendingProjectOperationResources: mockResumeResources,
          completePendingProjectOperation: mockCompletePending,
          beginPermanentDeleteProject: mockBeginPermanentDeleteProject,
          prepareProjectCreation: mockPrepareProjectCreation,
          getProjectLibraryState: async (projectId: string): Promise<ProjectLibraryState> =>
            migratedLibraryState(projectId, {
              lastActivityAt: 10,
            }),
          setProjectLibraryLocators: async (updates: readonly unknown[]) => updates.length,
          /* Every row's state for key recovery (W7, OQ21): none recorded here; otherwise the keys asked for. */
          getProjectLibraryStates: async (projectIds?: readonly string[]) =>
            (projectIds ?? []).map(
              (projectId): ProjectLibraryState => migratedLibraryState(projectId, { lastActivityAt: 10 }),
            ),
          createProjectLibraryState: async (state: ProjectLibraryState) => state,
          createProjectLibraryStates: async (states: readonly ProjectLibraryState[]) => [...states],
          deleteProjectResources: vi.fn(async () => undefined),
          setProjectDisclosure: vi.fn(async () => false),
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

const createHarness = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ProjectManagerProvider, { library: libraryFor(queryClient) }, children),
    );
  };
  return renderHook(() => useProjectManager(), { wrapper });
};

/** Drain every pending continuation; the fake clock yields once and fires nothing. */
const settle = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** Mount, read the journal and run the bootstrap discovery, then let its recovery loop run as far as it can. */
const bootstrap = async () => {
  const view = createHarness();
  await act(async () => view.result.current.getProjectListing());
  await settle();
  return view;
};

/** Hold the replay at its resources step: the directory is committed and its route config written. */
const holdReplayAtResources = () => {
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  mockResumeResources.mockImplementationOnce(async () => {
    reached.resolve();
    await release.promise;
    return [];
  });
  return {
    reached: reached.promise,
    release: () => {
      release.resolve();
    },
  };
};

/*
 * No analytics boundary runs here, so the PostHog-backed flags would stay unknown for the whole file and every
 * create would read the listing for the first-project tour. Settle them as a host without analytics does.
 */
beforeEach(() => {
  disconnectRemoteFlags();
});

describe('useProjectManager recovery (I8)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    for (const mock of [
      mockListProjectManifests,
      mockVerifyProjectRoute,
      mockCommitPendingProjectDirectory,
      mockPermanentlyDeleteProjectDirectory,
      mockSyncProjectRoots,
      mockGetPendingProjectOperations,
      mockResumeResources,
      mockCompletePending,
      mockBeginPermanentDeleteProject,
      mockPrepareProjectCreation,
      mockListWorkspaces,
      mockGetWorkspace,
      mockCheckHandlePermission,
    ]) {
      mock.mockReset();
    }
    routeConfigs.clear();
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    mockVerifyProjectRoute.mockResolvedValue({ status: 'discovery-required' });
    mockCommitPendingProjectDirectory.mockResolvedValue({ status: 'committed' });
    mockPermanentlyDeleteProjectDirectory.mockResolvedValue({ status: 'deleted', remaining: [], absence: 'absent' });
    mockSyncProjectRoots.mockResolvedValue(undefined);
    journal = [pendingCreate];
    mockGetPendingProjectOperations.mockImplementation(async () => [...journal]);
    mockResumeResources.mockResolvedValue([]);
    mockCompletePending.mockImplementation(async (completed) => {
      journal = journal.filter((operation) => operation.operationId !== completed);
    });
    mockListWorkspaces.mockResolvedValue([]);
    mockGetWorkspace.mockResolvedValue(undefined);
    mockCheckHandlePermission.mockResolvedValue('granted');
    workspaceConnected = false;
    mockWebAccessAvailable = false;
    mockBeginPermanentDeleteProject.mockResolvedValue('req_bbbbbbbbbbbbbbbbbbbbb');
    mockPrepareProjectCreation.mockRejectedValue(new Error('No creation is prepared in these rows'));
    projectRootConfigurationListener = undefined;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ── settleRecovery: when retries stop ─────────────────────────────────────

  describe('the retry budget', () => {
    it('I8: should stop replaying at once when a recovery fails for a terminal reason', async () => {
      mockCommitPendingProjectDirectory.mockRejectedValue(new Error('write failed'));
      const { result } = await bootstrap();
      expect(result.current.recoveries).toEqual([expect.objectContaining(failedRecovery('filesystem-error'))]);
      expect(mockCommitPendingProjectDirectory).toHaveBeenCalledOnce();

      // Neither a root-configuration change nor a creation of the same id replays it.
      act(() => {
        announceRootConfigurationChange();
      });
      await settle();
      await act(async () => {
        await expect(
          result.current.createProject({
            id: fakeProject.id,
            chat: false,
            project: fakeProject,
            files: {},
            location: { kind: 'home' },
          }),
        ).rejects.toThrow('This project is still being set up on this device. Try again in a moment.');
      });

      expect(mockCommitPendingProjectDirectory).toHaveBeenCalledOnce();
      expect(mockPrepareProjectCreation).not.toHaveBeenCalled();
      expect(result.current.recoveries).toEqual([expect.objectContaining(failedRecovery('filesystem-error'))]);
    });

    it('I8: should stop replaying a retryable failure at its third attempt', async () => {
      /* The folder's handle is held, but write permission on it has lapsed: each attempt stops on the UI thread
       * before it reaches storage, as resolveWorkspaceForWrite raises workspace-unavailable there.
       * A lapsed permission ('prompt') counts as the workspace being present (programme control ruling; today's
       * behaviour, D14): the attempt is counted and fails with workspace-unavailable, and a re-grant arriving as
       * WorkspaceReturned clears the row for retry. A fix that retries only while the workspace is writable is
       * therefore not correct. */
      useWorkspaceRow();
      workspaceReturns();
      mockCheckHandlePermission.mockResolvedValue('prompt');
      const { result } = await bootstrap();
      expect(mockCheckHandlePermission).toHaveBeenCalledOnce();

      for (const attempts of [2, 3, 3, 3]) {
        act(() => {
          announceRootConfigurationChange();
        });
        // oxlint-disable-next-line no-await-in-loop -- each change settles before the next is announced
        await settle();
        expect(mockCheckHandlePermission).toHaveBeenCalledTimes(attempts);
      }
      expect(mockCommitPendingProjectDirectory).not.toHaveBeenCalled();

      // After its third settled attempt the row is failed, with its reason, and still in the journal.
      expect(result.current.recoveries).toEqual([expect.objectContaining(failedRecovery('workspace-unavailable'))]);
      expect(mockCompletePending).not.toHaveBeenCalled();
      expect(journal).toEqual([pendingWorkspaceCreate]);
      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
        status: 'recovery-failed',
        recovery: { operationId, reason: 'workspace-unavailable' },
      });
    });
  });

  // ── A failure whose cause clears ──────────────────────────────────────────

  describe('a workspace-unavailable failure', () => {
    it('I8: should be replayed when the workspace returns, and not before', async () => {
      useWorkspaceRow();
      discoverWorkspaceWhileConnected();
      const { result } = await bootstrap();
      // The first attempt could not reach the folder: the row fails with workspace-unavailable and stays journaled.
      expect(mockCommitPendingProjectDirectory).not.toHaveBeenCalled();
      expect(result.current.recoveries).toEqual([expect.objectContaining(failedRecovery('workspace-unavailable'))]);
      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
        status: 'recovery-failed',
        recovery: { operationId, reason: 'workspace-unavailable' },
      });

      // The folder's handle comes back, but a manifest change and a listing refresh do not replay the row.
      workspaceReturns();
      act(() => {
        emitManifestChange('/test-project/tau.json');
      });
      await act(async () => result.current.getProjectListing());
      await settle();
      expect(mockCommitPendingProjectDirectory).not.toHaveBeenCalled();

      // The re-picked workspace republishes the route configuration.
      act(() => {
        announceRootConfigurationChange();
      });
      await settle();

      expect(mockCommitPendingProjectDirectory).toHaveBeenCalledOnce();
      expect(mockCompletePending).toHaveBeenCalledExactlyOnceWith(operationId);
      expect(journal).toEqual([]);
      expect(result.current.recoveries).toEqual([]);
      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
        status: 'ready',
        project: { id: fakeProject.id },
      });
    });
  });

  // ── Retryable failures: their status, and when they retry ───────────────────

  describe('a workspace-unavailable failure while the workspace is gone', () => {
    it('I8: should read as failed with workspace-unavailable after its first attempt, and keep its journal row', async () => {
      useWorkspaceRow();
      const { result } = await bootstrap();

      // RowAccounted as ruled: workspace-unavailable fails the row at once; it retries when the workspace returns.
      expect(result.current.recoveries).toEqual([expect.objectContaining(failedRecovery('workspace-unavailable'))]);
      expect(journal).toEqual([pendingWorkspaceCreate]);
      expect(mockCompletePending).not.toHaveBeenCalled();
      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
        status: 'recovery-failed',
        recovery: { operationId, reason: 'workspace-unavailable' },
      });
    });

    it('I8: should not spend replay attempts on root changes while the workspace is still gone', async () => {
      useWorkspaceRow();
      discoverWorkspaceWhileConnected();
      const { result } = await bootstrap();
      expect(result.current.recoveries).toEqual([expect.objectContaining({ operationId, projectId: fakeProjectId })]);

      /* Five changes announced for other reasons while the folder is still disconnected: more than any attempt
       * budget a counting scheme could spend on them and still replay the row below. */
      const published = result.current.recoveries;
      for (const _change of [1, 2, 3, 4, 5]) {
        act(() => {
          announceRootConfigurationChange();
        });
        // oxlint-disable-next-line no-await-in-loop -- each change settles before the next is announced
        await settle();
      }
      // RetryOnlyWhenCleared: no replay started while the workspace was gone. Every replay republishes recoveries.
      expect(result.current.recoveries).toBe(published);

      // The folder is re-picked, which republishes the route configuration.
      workspaceReturns();
      act(() => {
        announceRootConfigurationChange();
      });
      await settle();

      // RetryOnlyWhenCleared: the row is replayed once its workspace returns, and it settles.
      expect(mockCommitPendingProjectDirectory).toHaveBeenCalledOnce();
      expect(mockCompletePending).toHaveBeenCalledExactlyOnceWith(operationId);
    });
  });

  // ── The person discards a row ─────────────────────────────────────────────

  describe('a failed row the person discards', () => {
    it('I8: should keep the failed row until the person discards it, then delete its journal row', async () => {
      mockCommitPendingProjectDirectory.mockRejectedValue(new Error('write failed'));
      mockListProjectManifests.mockResolvedValue(emptyDiscovery);
      const first = await bootstrap();
      const { result } = first;

      // Nothing but the person drops the row: not a listing refresh, not another tab's change.
      await act(async () => result.current.getProjectListing());
      act(() => {
        announceRootConfigurationChange();
      });
      await settle();
      expect(result.current.recoveries).toEqual([expect.objectContaining(failedRecovery('filesystem-error'))]);
      expect(mockCompletePending).not.toHaveBeenCalled();
      expect(journal).toEqual([pendingCreate]);

      await act(async () => result.current.discardRecovery(operationId));

      expect(mockCompletePending).toHaveBeenCalledExactlyOnceWith(operationId);
      expect(journal).toEqual([]);
      expect(result.current.recoveries).toEqual([]);
      await act(async () => {
        await expect(result.current.getProjectListing()).resolves.toMatchObject({ recoveries: [] });
      });
      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
        status: 'missing',
      });

      /* A reload forgets this tab's attempts, so a row still in the journal would be replayed from scratch.
       * The discarded row is not. */
      first.unmount();
      const commits = mockCommitPendingProjectDirectory.mock.calls.length;
      const reloaded = await bootstrap();
      expect(mockCommitPendingProjectDirectory).toHaveBeenCalledTimes(commits);
      expect(reloaded.result.current.recoveries).toEqual([]);
    });

    it("should reject the listing with the journal read's own error, as the direct read did", async () => {
      const unreadable = Object.assign(new Error('The journal store is closing.'), { name: 'InvalidStateError' });
      mockGetPendingProjectOperations.mockRejectedValueOnce(unreadable);
      const { result } = createHarness();

      await act(async () => {
        await expect(result.current.getProjectListing()).rejects.toBe(unreadable);
      });
    });

    it("I8: should reject a discard that fails with the journal's own error, and keep the row", async () => {
      mockCommitPendingProjectDirectory.mockRejectedValue(new Error('write failed'));
      mockListProjectManifests.mockResolvedValue(emptyDiscovery);
      const { result } = await bootstrap();
      const quota = Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
      mockCompletePending.mockRejectedValueOnce(quota);

      await act(async () => {
        await expect(result.current.discardRecovery(operationId)).rejects.toBe(quota);
      });

      expect(journal).toEqual([pendingCreate]);
      expect(result.current.recoveries).toEqual([expect.objectContaining(failedRecovery('filesystem-error'))]);
    });
  });

  describe('a delete row whose keys do not parse', () => {
    /* Journaled before project ids were prefixed: its id is neither a project id nor a route key. */
    const legacyDelete: Extract<PendingProjectOperation, { kind: 'permanent-delete' }> = {
      operationId: testOperationId('legacydelete'),
      kind: 'permanent-delete',
      projectId: journaledProjectIdSchema.parse('legacy-id'),
      storage: { backend: 'opfs', providerBasePath: 'legacy-project' },
    };

    it('should list beside the other rows, fail on its own, and leave the good row holding its route', async () => {
      mockCommitPendingProjectDirectory.mockRejectedValue(new Error('write failed'));
      mockListProjectManifests.mockResolvedValue(emptyDiscovery);
      journal = [pendingCreate, legacyDelete];
      const { result } = await bootstrap();

      expect(result.current.recoveries).toEqual([
        expect.objectContaining(failedRecovery('filesystem-error')),
        expect.objectContaining({
          operationId: legacyDelete.operationId,
          kind: 'permanent-delete',
          status: 'failed',
          reason: 'filesystem-error',
        }),
      ]);
      /* A row whose keys do not parse names no project and holds no route. */
      expect(result.current.recoveries[1]?.routeId).toBeUndefined();
      expect(result.current.recoveries[1]?.projectId).toBeUndefined();
      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
        status: 'recovery-failed',
        recovery: { operationId, reason: 'filesystem-error' },
      });

      await act(async () => result.current.discardRecovery(legacyDelete.operationId));

      expect(journal).toEqual([pendingCreate]);
      expect(result.current.recoveries).toEqual([expect.objectContaining(failedRecovery('filesystem-error'))]);
    });
  });

  // ── RecoveryGatesMutation ─────────────────────────────────────────────────

  describe('a mutation issued while recovery is replaying', () => {
    it('I8: should hold a creation of the same id until the replay settles', async () => {
      const replay = holdReplayAtResources();
      const { result } = await bootstrap();
      await act(async () => replay.reached);

      const creation = result.current.createProject({
        id: fakeProject.id,
        chat: false,
        project: fakeProject,
        files: {},
        location: { kind: 'home' },
      });
      // Observed before the replay is released, so its refusal is never unhandled.
      const refused = expect(creation).rejects.toThrow('This project is already on this device.');
      await settle();
      // Held behind the replay: it has read nothing of the journal since bootstrap.
      expect(mockGetPendingProjectOperations).toHaveBeenCalledOnce();
      expect(mockPrepareProjectCreation).not.toHaveBeenCalled();

      mockGetPendingProjectOperations.mockResolvedValue([]);
      replay.release();
      await settle();

      expect(mockCompletePending).toHaveBeenCalledExactlyOnceWith(operationId);
      await refused;
      expect(mockPrepareProjectCreation).not.toHaveBeenCalled();
    });

    it.each(['the bootstrap replay', 'a retry after the workspace returns'] as const)(
      'I8: should not journal a permanent delete of the project while %s is in flight',
      async (replaying) => {
        if (replaying === 'a retry after the workspace returns') {
          // The bootstrap attempt cannot reach the folder; the re-pick below republishes the route configuration.
          useWorkspaceRow();
          discoverWorkspaceWhileConnected();
        }
        const bootstrapReplay = replaying === 'the bootstrap replay' ? holdReplayAtResources() : undefined;
        const { result } = await bootstrap();
        let replay = bootstrapReplay;
        if (replay === undefined) {
          expect(result.current.recoveries).toEqual([expect.objectContaining(failedRecovery('workspace-unavailable'))]);
          replay = holdReplayAtResources();
          workspaceReturns();
          act(() => {
            announceRootConfigurationChange();
          });
        }
        const held = replay;
        await act(async () => held.reached);
        expect(result.current.recoveries).toEqual([
          expect.objectContaining({ operationId, projectId: fakeProjectId, status: 'recovering' }),
        ]);

        // Its outcome is not this row's question: only when it journals is.
        const deletion = Promise.allSettled([result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id))]);
        await settle();

        expect(mockBeginPermanentDeleteProject).not.toHaveBeenCalled();
        held.release();
        await act(async () => deletion);
      },
    );
  });

  describe('the recovery projection', () => {
    it('I8: should hold each row as plain data: its storage keys, never the operation it stands for (MC-R5)', async () => {
      useWorkspaceRow();
      const bytes = new Uint8Array([1, 2, 3]);
      journal = [{ ...pendingWorkspaceCreate, files: { 'main.ts': { content: bytes } } }];
      const { result } = await bootstrap();

      const [recovery] = result.current.recoveries;
      expect(recovery).toEqual({
        ...failedRecovery('workspace-unavailable'),
        storage: { backend: 'webaccess', workspaceId, providerBasePath: fakeLocator.relativeDirectory },
      });
      // Exactly those keys, and it survives a structured clone as machine context must.
      expect(structuredClone(recovery)).toEqual(recovery);
    });
  });

  describe('a bootstrap pass that fails twice on a quiet device', () => {
    /** A call's outcome, once it has one. */
    const outcomeOf = async (promise: Promise<unknown>): Promise<PromiseSettledResult<unknown>> => {
      const [outcome] = await Promise.allSettled([promise]);
      return outcome;
    };
    /** Whether each call has settled by now: nothing else on a quiet device would wake one that has not. */
    const settledNow = async (outcomes: ReadonlyArray<Promise<PromiseSettledResult<unknown>>>): Promise<string[]> =>
      Promise.all(
        outcomes.map(async (outcome) => {
          const settled = await Promise.race([outcome, Promise.resolve(undefined)]);
          if (settled === undefined) {
            return 'pending';
          }
          return settled.status === 'fulfilled'
            ? `answered ${(settled.value as { status: string }).status}`
            : `rejected: ${(settled.reason as Error).message}`;
        }),
      );

    it('I8: should leave no waiter stranded: every caller settles, and the next caller runs the pass again', async () => {
      // A pending row makes route access wait for the bootstrap pass; no watch event or timer runs another one.
      mockListProjectManifests
        .mockRejectedValueOnce(new Error('scan failed'))
        .mockRejectedValueOnce(new Error('scan failed again'));
      const { result } = createHarness();
      await settle();

      const first = [
        outcomeOf(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))),
        outcomeOf(result.current.getProjectListing()),
        outcomeOf(
          result.current.createProject({
            id: fakeProject.id,
            chat: false,
            project: fakeProject,
            files: {},
            location: { kind: 'home' },
          }),
        ),
        outcomeOf(result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id))),
      ];
      await settle();
      // Route access answers the row it holds (A3a); every other caller learns the pass failed.
      expect(await settledNow(first)).toEqual([
        'answered recovering',
        'rejected: scan failed',
        'rejected: scan failed',
        'rejected: scan failed',
      ]);

      const second = [
        outcomeOf(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))),
        outcomeOf(result.current.getProjectListing()),
      ];
      await settle();
      expect(await settledNow(second)).toEqual(['answered recovering', 'rejected: scan failed again']);

      // The scan reads again: the next callers run the bootstrap pass, the row replays, and both answer.
      await act(async () => result.current.getProjectListing());
      await settle();
      // The replayed row no longer quarantines its directory.
      let listing: Awaited<ReturnType<typeof result.current.getProjectListing>> | undefined;
      await act(async () => {
        listing = await result.current.getProjectListing();
      });
      expect(listing?.projects.map(({ projectId }) => projectId)).toEqual([fakeProject.id]);
      await act(async () => {
        await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
          status: 'ready',
        });
      });
      expect(mockCompletePending).toHaveBeenCalledWith(operationId);
    });
  });
});
