/* eslint-disable @typescript-eslint/naming-convention -- Test fixtures use React component names and literal workspace file paths. */
/**
 * Discovery rows of the library (charter I7, I9; app-state orchestration A0.4).
 *
 * Characterisation of `ProjectManagerProvider`. A0.4 wrote the rows where the
 * pre-A3b code broke the invariant its title names as `it.fails`; A3b, which
 * wired the library machines, flipped them to `it`.
 *
 * Ordering is held by deferred promises. `settle` drains every pending
 * continuation through the fake clock, which fires nothing: none of these
 * paths owns a timer.
 */
import { routeIdOf } from '@taucad/project-library/types/project-library.types';
import { migratedLibraryState } from '@taucad/project-library/runtime/project-library.fixture';
import { createProjectFixture } from '@taucad/ui-core/lib/project.fixture';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testRootFiles } from '#runtime/project-library.fixture.js';
import type { ReactNode } from 'react';
import { createElement } from 'react';
import type {
  ProjectDiscoveryResult,
  ProjectLocator,
  ProjectRouteVerification,
  WatchEvent,
  WatchRequest,
  ProjectAbsence,
} from '@taucad/filesystem';
import { projectToManifest, serializeProjectManifest } from '@taucad/types';
import type { Project } from '@taucad/types';
import type {
  ProjectFileSystemConfig,
  WorkingCopyRegistered,
  WorkingCopyRegistration,
} from '@taucad/files-ui/filesystem/handle-store';
import { rememberWorkingCopies } from '@taucad/files-ui/filesystem/working-copy-row';
import type { WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import { generateWorkingCopyId, migratedWorkingCopyId, projectIdSchema } from '@taucad/project-core/project-id';
import type { PendingProjectOperation } from '@taucad/project-library/types/pending-project-operation.types';
import type { ProjectLibraryState } from '@taucad/project-library/types/project-library.types';
import type { ProjectListing } from '@taucad/project-library/runtime/project-library-storage';
import { exampleId } from '@taucad/ids/testing';

/* Discovery brands a project id where it reads the identity record (project identity W2); the fixtures do too. */
const fakeProjectId = projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa');
const fakeProject: Project = createProjectFixture({
  id: migratedWorkingCopyId(fakeProjectId),
  name: 'Test Project',
  description: '',
  tags: [],
  assets: { main: { entryPath: 'main.ts' } },
});
const orphanProjectId = exampleId(projectIdSchema, 'proj_ccccccccccccccccccccc');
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
/** A route config whose directory no pass discovers: an orphan the newest pass prunes. */
const orphanConfig: ProjectFileSystemConfig = { projectId: orphanProjectId, backend: 'opfs', providerBasePath: 'gone' };
const projectConfig: ProjectFileSystemConfig = {
  projectId: fakeProjectId,
  backend: 'opfs',
  providerBasePath: fakeLocator.relativeDirectory,
};
const manifestBytes = serializeProjectManifest(projectToManifest(fakeProject));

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
    rmdir: vi.fn(async () => undefined),
  },
  client: {
    listProjectManifests: mockListProjectManifests,
    verifyProjectRoute: mockVerifyProjectRoute,
    verifyAbsent: mockVerifyAbsent,
    /* W7: a row's vacancy is a probe of its own place (fast-path W7 slot); this suite's disk is what discovery lists. */
    probeProjectDirectories: vi.fn(async (request: { projectId?: string; locators?: readonly ProjectLocator[] }) => {
      const listed = await mockListProjectManifests.getMockImplementation()?.();
      const held = new Set(
        (listed?.entries ?? []).flatMap((entry) =>
          'projectId' in entry && entry.projectId === request.projectId
            ? [`${entry.locator.storageRootKey}\0${entry.locator.relativeDirectory}`]
            : [],
        ),
      );
      return {
        locations: (request.locators ?? []).map((locator) => ({
          locator,
          status: held.has(`${locator.storageRootKey}\0${locator.relativeDirectory}`) ? 'held' : 'vacant',
        })),
      };
    }),
  },
  workspace: { syncProjectRoots: mockSyncProjectRoots },
  scopedStorage: { readShallowDirectory: vi.fn(async () => []) },
};
/* A4b: the library reads the root file facade the runtime builds; here, one over the double. */
const rootFiles = testRootFiles(mockFileManager);

// ── Durable route configuration double ──────────────────────────────────────

const mockGetAllProjectFileSystemConfigs = vi.fn<() => Promise<ProjectFileSystemConfig[]>>();
const mockGetProjectFileSystemConfig = vi.fn<(projectId: string) => Promise<ProjectFileSystemConfig | undefined>>();
const mockSetProjectFileSystemConfig = vi.fn<(config: ProjectFileSystemConfig) => Promise<void>>();
const mockDeleteProjectFileSystemConfig = vi.fn<(projectId: string) => Promise<void>>();
const mockApplyProjectFileSystemConfigChanges = vi.fn(
  async ({ upserts, deletes }: { upserts: readonly ProjectFileSystemConfig[]; deletes: readonly string[] }) => {
    await Promise.all(upserts.map(async (config) => mockSetProjectFileSystemConfig(config)));
    await Promise.all(deletes.map(async (projectId) => mockDeleteProjectFileSystemConfig(projectId)));
  },
);
const mockListWorkspaces = vi.fn<() => Promise<Array<{ workspaceId: string }>>>();
let projectRootConfigurationListener: (() => void) | undefined;
/*
 * W7: the store answers working-copy rows. A config a test sets is a migrated row keyed by its project id; the rows a
 * registration adds are read beside them, reset per test, and every row read is remembered in this realm.
 */
const registeredRows = new Map<string, WorkingCopyRow>();
const rowOf = (config: ProjectFileSystemConfig): WorkingCopyRow => {
  const fields = { workingCopyId: migratedWorkingCopyId(config.projectId), origin: 'migrated', ...config };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a test row: the config and its key.
  const row = fields as WorkingCopyRow;
  rememberWorkingCopies([row]);
  return row;
};
const samePlaceAs = (left: ProjectFileSystemConfig, right: ProjectFileSystemConfig): boolean =>
  left.backend === right.backend &&
  left.providerBasePath === right.providerBasePath &&
  (left.backend !== 'webaccess' || (right.backend === 'webaccess' && left.workspaceId === right.workspaceId));
const withRegistered = (configured: readonly WorkingCopyRow[]): WorkingCopyRow[] => [
  ...configured,
  ...[...registeredRows.values()].filter(
    (row) => !configured.some((config) => config.workingCopyId === row.workingCopyId || samePlaceAs(config, row)),
  ),
];
/* A registration reads the locator index in its own transaction, not every row: uncounted. */
const uncountedRows = async (): Promise<WorkingCopyRow[]> => {
  const configs = (await mockGetAllProjectFileSystemConfigs.getMockImplementation()?.()) ?? [];
  return withRegistered(configs.map((config) => rowOf(config)));
};
const mockRegisterWorkingCopies = vi.fn(
  async (registrations: readonly WorkingCopyRegistration[]): Promise<WorkingCopyRegistered[]> => {
    const existing = await uncountedRows();
    return registrations.map(({ location, origin, recoveredKey }): WorkingCopyRegistered => {
      const there = existing.find((row) => samePlaceAs(row, location));
      if (there !== undefined) {
        return there.projectId === location.projectId
          ? { status: 'existing', row: there }
          : { status: 'skipped', occupant: there };
      }
      const workingCopyId =
        recoveredKey !== undefined && !existing.some((row) => row.workingCopyId === recoveredKey)
          ? recoveredKey
          : generateWorkingCopyId();
      const fields = { ...location, workingCopyId, origin };
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one row of the location's arm.
      const row = fields as WorkingCopyRow;
      registeredRows.set(workingCopyId, row);
      existing.push(row);
      rememberWorkingCopies([row]);
      return { status: 'registered', row };
    });
  },
);
vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  requestHomeStoragePersistence: vi.fn(async () => undefined),
  createWorkspace: vi.fn(),
  createNodeWorkspace: vi.fn(),
  getWorkspaceMetadata: vi.fn(async () => undefined),
  isNodeWorkspaceConnected: vi.fn(async () => true),
  isNodeWorkspace: (workspace: { path?: string }) => workspace.path !== undefined,
  listWorkspaces: mockListWorkspaces,
  setProjectFileSystemConfig: mockSetProjectFileSystemConfig,
  getProjectFileSystemConfig: async (key: string) => {
    const config = await mockGetProjectFileSystemConfig(key);
    const row = config === undefined ? undefined : rowOf(config);
    /* One store: a key read alone also finds the rows the cursor reads hold. */
    if (row?.workingCopyId === key) {
      return row;
    }
    const rows = await uncountedRows();
    return registeredRows.get(key) ?? rows.find((candidate) => candidate.workingCopyId === key);
  },
  /* The rows a pass compares a planned drop with, read uncounted (W9). */
  async getWorkingCopyRows(workingCopyIds: readonly string[]) {
    const rows = await uncountedRows();
    return new Map(
      workingCopyIds.flatMap((key) => {
        const row = registeredRows.get(key) ?? rows.find((candidate) => candidate.workingCopyId === key);
        return row === undefined ? [] : [[key, row] as const];
      }),
    );
  },
  async getWorkingCopiesOfProject(projectId: string) {
    const rows = await uncountedRows();
    return rows.filter((row) => row.projectId === projectId);
  },
  registerWorkingCopies: mockRegisterWorkingCopies,
  /* The library's start resumes separations (W9): no row of this suite was separated. */
  getUpgradeDroppedWorkingCopies: async () => [],
  getHomeStorageBackend: vi.fn(async () => 'opfs'),
  getProjectCreationLocation: vi.fn(async () => ({ location: { kind: 'home' }, repaired: undefined })),
  setProjectCreationLocation: vi.fn(async () => undefined),
  getWorkspace: vi.fn(async () => undefined),
  checkHandlePermission: vi.fn(async () => 'granted'),
  requestHandlePermission: vi.fn(async () => true),
  deleteProjectFileSystemConfig: mockDeleteProjectFileSystemConfig,
  async getAllProjectFileSystemConfigs() {
    const configs = await mockGetAllProjectFileSystemConfigs();
    return withRegistered(configs.map((config) => rowOf(config)));
  },
  pinHomeStorageBackend: vi.fn(async (backend: 'indexeddb' | 'opfs') => backend),
  subscribeProjectRootConfigurationChanges: (listener: () => void) => {
    projectRootConfigurationListener = listener;
    return () => {
      projectRootConfigurationListener = undefined;
    };
  },
  applyProjectFileSystemConfigChanges: mockApplyProjectFileSystemConfigChanges,
  repairWorkspaceBindings: vi.fn(),
}));

// ── Build-skew write stop double ────────────────────────────────────────────

let mockBuildSuperseded = false;
const buildSkewListeners = new Set<() => void>();
vi.mock('#filesystem/build-skew.js', () => ({
  buildId: 1,
  // Read when `stale-build-recovery` loads, which the agent host client's worker replacement imports (FP10).
  lookupBudget: 0,
  isBuildSuperseded: () => mockBuildSuperseded,
  subscribeBuildSkew: (listener: () => void) => {
    buildSkewListeners.add(listener);
    return () => {
      buildSkewListeners.delete(listener);
    };
  },
}));
/** The server named a build: every skew listener hears it, as `build-skew.ts` notifies them. */
const announceBuildSkew = (): void => {
  for (const listener of buildSkewListeners) {
    listener();
  }
};

vi.mock('@taucad/files-ui/constants/browser.constants', () => ({
  isFileSystemAccessSupported: false,
  directoryPicker: () => ({ available: false, backend: 'webaccess', pick: async () => undefined }),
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
const mockGetProjectLibraryState = vi.fn<(projectId: string) => Promise<ProjectLibraryState | undefined>>();
const mockDeleteProjectResources = vi.fn<(projectId: string) => Promise<void>>();
/** Runs at the next readiness wait for the worker (`getReadiedWorker`), then clears itself. */
let onWorkerRead: (() => void) | undefined;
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
    waitFor: vi.fn(async () => {
      onWorkerRead?.();
      return {
        matches: (state: string) => state === 'ready',
        context: {
          wrappedWorker: {
            getPendingProjectOperations: mockGetPendingProjectOperations,
            getProjectLibraryState: mockGetProjectLibraryState,
            setProjectLibraryLocators: async (updates: readonly unknown[]) => updates.length,
            /* With no keys, every row's state for key recovery (W7, OQ21): none recorded in this suite. */
            getProjectLibraryStates: async (projectIds?: readonly string[]) =>
              (projectIds ?? []).map(
                (projectId): ProjectLibraryState => migratedLibraryState(projectId, { lastActivityAt: 10 }),
              ),
            createProjectLibraryState: async (state: ProjectLibraryState) => state,
            createProjectLibraryStates: async (states: readonly ProjectLibraryState[]) => [...states],
            deleteProjectResources: mockDeleteProjectResources,
          },
        },
      };
    }),
  };
});

const { ProjectManagerProvider, useProjectManager } = await import('#hooks/use-project-manager.js');
const { ProjectLibrary } = await import('#runtime/project-library.js');
/*
 * The library's start resumes separations (W9) through the held-copy commands, which load on first use. Loaded here,
 * the resume's row read lands at the same point in every case; loaded cold by whichever case starts a library first,
 * it lands later, past the reads that case queues for its passes.
 */
await import('@taucad/project-library/runtime/held-copy-commands');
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
  /** Every listing written into the one `['projects']` key, in order: the catalog a person sees. */
  const publishedListings: ProjectListing[] = [];
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'success' && event.query.queryKey[0] === 'projects') {
      publishedListings.push(event.query.state.data as ProjectListing);
    }
  });
  const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ProjectManagerProvider, { library: libraryFor(queryClient) }, children),
    );
  };
  return { ...renderHook(() => useProjectManager(), { wrapper }), publishedListings, queryClient };
};

/** Drain every pending continuation; the fake clock yields once and fires nothing. */
const settle = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** A scan that reports when it starts and returns `result` only once released. */
const heldScan = (result: ProjectDiscoveryResult) => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  mockListProjectManifests.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return result;
  });
  return {
    started: started.promise,
    release: () => {
      release.resolve();
    },
  };
};

describe('useProjectManager discovery (I7, I9)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    for (const mock of [
      mockListProjectManifests,
      mockVerifyProjectRoute,
      mockGetAllProjectFileSystemConfigs,
      mockGetProjectFileSystemConfig,
      mockGetPendingProjectOperations,
      mockGetProjectLibraryState,
      mockSyncProjectRoots,
      mockListWorkspaces,
      mockDeleteProjectResources,
      mockSetProjectFileSystemConfig,
      mockDeleteProjectFileSystemConfig,
    ]) {
      mock.mockReset();
    }
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    mockVerifyProjectRoute.mockResolvedValue({ status: 'discovery-required' });
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([]);
    mockGetProjectFileSystemConfig.mockResolvedValue(undefined);
    mockGetPendingProjectOperations.mockResolvedValue([]);
    mockGetProjectLibraryState.mockImplementation(async (projectId) =>
      migratedLibraryState(projectId, { lastActivityAt: 10 }),
    );
    mockSyncProjectRoots.mockResolvedValue(undefined);
    mockListWorkspaces.mockResolvedValue([]);
    mockDeleteProjectResources.mockResolvedValue(undefined);
    mockSetProjectFileSystemConfig.mockResolvedValue(undefined);
    mockDeleteProjectFileSystemConfig.mockResolvedValue(undefined);
    mockBuildSuperseded = false;
    registeredRows.clear();
    projectRootConfigurationListener = undefined;
    onWorkerRead = undefined;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ── Epoch fence ───────────────────────────────────────────────────────────

  describe('a pass superseded by a newer epoch', () => {
    it('I7: should not apply the superseded pass to the listing, the route snapshot or the orphan sweep', async () => {
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([projectConfig]);
      const { result } = createHarness();
      await act(async () => result.current.getProjectListing());
      expect(mockListProjectManifests).toHaveBeenCalledOnce();

      /* A later listing's pass sees no project under a complete root, so applying
       * it would list nothing and prune the project's route as an orphan. */
      const stale = heldScan(emptyDiscovery);
      const listing = result.current.getProjectListing();
      await act(async () => stale.started);
      act(() => {
        emitManifestChange('/test-project/tau.json');
      });
      stale.release();

      await act(async () => {
        await expect(listing).resolves.toMatchObject({ projects: [{ projectId: fakeProjectId }] });
      });
      expect(mockListProjectManifests).toHaveBeenCalledTimes(3);
      expect(mockDeleteProjectResources).not.toHaveBeenCalled();
      expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();

      // Route access reads the current pass's snapshot, never the superseded one.
      await act(async () => {
        await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
          status: 'ready',
        });
      });
      expect(mockVerifyProjectRoute).not.toHaveBeenCalled();
      expect(mockListProjectManifests).toHaveBeenCalledTimes(3);
    });

    it.each(['scans', 'makes its last read before writing'] as const)(
      'I7: should not write route configs from a pass superseded by a newer epoch while it %s',
      async (moment) => {
        // The stale pass finds the project with no route config, so applying it upserts one.
        const stale = moment === 'scans' ? heldScan(validProjectDiscovery) : undefined;
        if (moment === 'makes its last read before writing') {
          mockListProjectManifests.mockResolvedValueOnce(validProjectDiscovery);
          // `listWorkspaces` is the pass's last read before its writes.
          mockListWorkspaces.mockImplementationOnce(async () => {
            emitManifestChange('/test-project/tau.json');
            return [];
          });
        }
        mockListProjectManifests.mockResolvedValue(emptyDiscovery);
        const { result } = createHarness();

        const listing = result.current.getProjectListing();
        if (stale) {
          await act(async () => stale.started);
          // The project's manifest is deleted while the pass is still scanning.
          act(() => {
            emitManifestChange('/test-project/tau.json');
          });
          stale.release();
        }
        await act(async () => {
          await expect(listing).resolves.toMatchObject({ projects: [] });
        });

        expect(mockSetProjectFileSystemConfig).not.toHaveBeenCalled();
      },
    );

    it('I7: should not prune orphans from a pass whose epoch moved while it readied the worker', async () => {
      // The first pass holds an orphan; once the epoch moves, the current pass holds none.
      mockGetAllProjectFileSystemConfigs
        .mockResolvedValueOnce([projectConfig, orphanConfig])
        .mockResolvedValue([projectConfig]);
      // `listWorkspaces` is the pass's last read before its prune: arm the next worker wait.
      mockListWorkspaces.mockImplementationOnce(async () => {
        onWorkerRead = () => {
          onWorkerRead = undefined;
          emitManifestChange('/test-project/tau.json');
        };
        return [];
      });
      const { result } = createHarness();

      await act(async () => {
        await expect(result.current.getProjectListing()).resolves.toMatchObject({
          projects: [{ projectId: fakeProjectId }],
        });
      });
      expect(mockListProjectManifests).toHaveBeenCalledTimes(2);

      expect(mockDeleteProjectResources).not.toHaveBeenCalled();
    });

    it.each(['scans', 'enriches its listing'] as const)(
      'I7: should not publish a workspace catalog from a pass superseded by a newer epoch while it %s',
      async (moment) => {
        const stale = moment === 'scans' ? heldScan(validProjectDiscovery) : undefined;
        if (moment === 'enriches its listing') {
          mockListProjectManifests.mockResolvedValueOnce(validProjectDiscovery);
          // The pass reads workspaces once; the listing's enrichment reads them again before the publish.
          mockListWorkspaces.mockResolvedValueOnce([]).mockImplementationOnce(async () => {
            emitManifestChange('/test-project/tau.json');
            return [];
          });
        }
        mockListProjectManifests.mockResolvedValue(emptyDiscovery);
        const { result, publishedListings } = createHarness();

        const refresh = result.current.refreshWorkspaceCatalog();
        if (stale) {
          await act(async () => stale.started);
          // The project's manifest is deleted while the pass is still scanning.
          act(() => {
            emitManifestChange('/test-project/tau.json');
          });
          stale.release();
        }
        await act(async () => refresh);
        await settle();

        expect(
          publishedListings.flatMap((listing) => listing.projects.map(({ projectId }) => projectId)),
        ).not.toContain(fakeProject.id);
      },
    );
  });

  // ── A failed pass ─────────────────────────────────────────────────────────

  describe('a pass that fails', () => {
    it("should reject the listing with the scan's own error, as the direct pass did", async () => {
      const broken = new TypeError('manifest unreadable');
      mockListProjectManifests.mockRejectedValueOnce(broken);
      const { result } = createHarness();

      await act(async () => {
        await expect(result.current.getProjectListing()).rejects.toBe(broken);
      });
    });
  });

  // ── Both local databases unopenable ──────────────────────────────────────

  /*
   * R7, B5 (the unit half of T-B5.5): Home's files are on disk, so with the library database and the handle database
   * both unopenable the listing renders from discovery alone and a project the file service verifies opens. Creating a
   * project writes a journal row, so it reports the database message instead.
   */
  describe('with both local databases unopenable', () => {
    const named = (name: string): Error => Object.assign(new Error(`${name} while opening`), { name });

    beforeEach(() => {
      mockGetPendingProjectOperations.mockRejectedValue(named('VersionError'));
      mockGetProjectLibraryState.mockRejectedValue(named('VersionError'));
      mockGetAllProjectFileSystemConfigs.mockRejectedValue(named('VersionError'));
      mockGetProjectFileSystemConfig.mockRejectedValue(named('VersionError'));
      mockListWorkspaces.mockRejectedValue(named('VersionError'));
    });

    it('should list the projects discovery finds, from discovery alone', async () => {
      const { result } = createHarness();

      await act(async () => {
        await expect(result.current.getProjectListing()).resolves.toMatchObject({
          projects: [{ projectId: fakeProjectId, library: { lastActivityAt: 1_700_000_000_000 } }],
        });
      });
      expect(mockDeleteProjectResources).not.toHaveBeenCalled();
      expect(mockSetProjectFileSystemConfig).not.toHaveBeenCalled();
    });

    it('should open a project the file service verifies', async () => {
      mockVerifyProjectRoute.mockResolvedValue({
        status: 'verified',
        project: { projectId: fakeProjectId, manifest: projectToManifest(fakeProject) },
      });
      const { result } = createHarness();

      await act(async () => {
        await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
          status: 'ready',
          project: { id: fakeProject.id },
        });
      });
    });

    it('should refuse a new project with the database message', async () => {
      const { queryClient } = createHarness();

      await act(async () => {
        const mutation = libraryFor(queryClient).beginMutation(projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb'), {
          gated: false,
        });
        await expect(mutation).rejects.toThrow(/local database is unavailable/iu);
        await expect(mutation).rejects.toHaveProperty('name', 'LocalDatabaseUnavailableError');
      });
    });

    it("should keep the scan's own error when the journal reads", async () => {
      mockGetPendingProjectOperations.mockResolvedValue([]);
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([]);
      const broken = new TypeError('manifest unreadable');
      mockListProjectManifests.mockRejectedValue(broken);
      const { result } = createHarness();

      await act(async () => {
        await expect(result.current.getProjectListing()).rejects.toBe(broken);
      });
    });
  });

  // ── Write stop ────────────────────────────────────────────────────────────

  describe('a pass skipped during a write stop', () => {
    it('I9: should redo the skipped pass once when the stop ends, and not again on a later notice', async () => {
      mockBuildSuperseded = true;
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([orphanConfig]);
      const { result } = createHarness();
      await act(async () => result.current.getProjectListing());
      expect(mockListProjectManifests).toHaveBeenCalledOnce();
      expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();

      mockBuildSuperseded = false;
      act(() => {
        announceBuildSkew();
      });
      await settle();

      expect(mockListProjectManifests).toHaveBeenCalledTimes(2);
      expect(mockDeleteProjectFileSystemConfig).toHaveBeenCalledExactlyOnceWith(orphanProjectId);
      /* W7: the directory the stopped pass found with no row is registered by the redo, under a minted key. */
      expect(mockRegisterWorkingCopies).toHaveBeenCalledExactlyOnceWith([
        expect.objectContaining({ location: projectConfig, origin: 'discovered' }),
      ]);

      // The redo cleared the skip: a second notice with nothing skipped runs no pass.
      act(() => {
        announceBuildSkew();
      });
      await settle();

      expect(mockListProjectManifests).toHaveBeenCalledTimes(2);
      expect(mockDeleteProjectFileSystemConfig).toHaveBeenCalledOnce();
    });

    it('I9: should refetch the projects listing as the skipped pass is redone, so the stop-time listing is replaced', async () => {
      mockBuildSuperseded = true;
      const { result, publishedListings, queryClient } = createHarness();
      // The listing a person sees: one observed `['projects']` query, as the sidebar's.
      const observer = new QueryObserver(queryClient, {
        queryKey: ['projects'],
        queryFn: async () => result.current.getProjectListing(),
      });
      const unsubscribe = observer.subscribe(() => undefined);
      await settle();
      expect(publishedListings).toHaveLength(1);
      expect(mockListProjectManifests).toHaveBeenCalledOnce();

      mockBuildSuperseded = false;
      act(() => {
        announceBuildSkew();
      });
      await settle();

      expect(mockListProjectManifests).toHaveBeenCalledTimes(2);
      expect(publishedListings).toHaveLength(2);
      unsubscribe();
    });

    it('I9: should let a pass still in flight end before redoing the writes it skipped', async () => {
      /* Each pass reads the rows twice since W7, once to plan and once to list; the library's start reads them once
       * more after its first pass, for a separation a crash cut short (W9). */
      mockGetAllProjectFileSystemConfigs
        .mockResolvedValueOnce([projectConfig])
        .mockResolvedValueOnce([projectConfig])
        .mockResolvedValueOnce([projectConfig])
        .mockResolvedValueOnce([orphanConfig])
        .mockResolvedValueOnce([orphanConfig])
        .mockResolvedValue([]);
      const { result } = createHarness();
      await act(async () => result.current.getProjectListing());
      expect(mockListProjectManifests).toHaveBeenCalledOnce();

      // A newer tab announces itself while the next pass deletes the orphan's resources.
      mockDeleteProjectResources.mockImplementationOnce(async () => {
        mockBuildSuperseded = true;
      });
      const rootsSynced = Promise.withResolvers<void>();
      const rootsSyncStarted = Promise.withResolvers<void>();
      mockSyncProjectRoots.mockImplementationOnce(async () => {
        rootsSyncStarted.resolve();
        await rootsSynced.promise;
      });
      // A catalog refresh runs one pass and never retries it on an epoch move.
      const refresh = result.current.refreshWorkspaceCatalog();
      await act(async () => rootsSyncStarted.promise);
      // The pass skipped its registration and is still applying the deletes when the stop ends.
      expect(mockRegisterWorkingCopies).not.toHaveBeenCalled();
      mockBuildSuperseded = false;
      act(() => {
        announceBuildSkew();
      });
      await settle();
      expect(mockListProjectManifests).toHaveBeenCalledTimes(2);

      rootsSynced.resolve();
      await act(async () => refresh);
      await settle();

      expect(mockListProjectManifests).toHaveBeenCalledTimes(3);
      expect(mockRegisterWorkingCopies).toHaveBeenCalledExactlyOnceWith([
        expect.objectContaining({ location: projectConfig, origin: 'discovered' }),
      ]);
      expect(mockListProjectManifests.mock.invocationCallOrder[2]).toBeGreaterThan(
        mockSyncProjectRoots.mock.invocationCallOrder[0]!,
      );
    });
  });

  // ── Another tab's root configuration ──────────────────────────────────────

  describe('a root-configuration change announced by another tab', () => {
    it('I7: should supersede the pass in flight and list what the next pass reads', async () => {
      const stale = heldScan(validProjectDiscovery);
      mockListProjectManifests.mockResolvedValue(emptyDiscovery);
      const { result } = createHarness();

      const listing = result.current.getProjectListing();
      await act(async () => stale.started);
      act(() => {
        projectRootConfigurationListener?.();
      });
      await settle();
      expect(mockSyncProjectRoots).toHaveBeenCalledOnce();
      stale.release();

      await act(async () => {
        await expect(listing).resolves.toMatchObject({ projects: [] });
      });
      expect(mockListProjectManifests).toHaveBeenCalledTimes(2);
      // The routes another tab wrote are applied before the pass that lists them reads.
      expect(mockSyncProjectRoots.mock.invocationCallOrder[0]).toBeLessThan(
        mockListProjectManifests.mock.invocationCallOrder[1]!,
      );
      // The change replays no bootstrap work.
      expect(mockGetPendingProjectOperations).toHaveBeenCalledOnce();
    });

    it('I7: should drop the route snapshot so route access reads again', async () => {
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([projectConfig]);
      const { result } = createHarness();
      await act(async () => result.current.getProjectListing());
      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
        status: 'ready',
      });
      expect(mockVerifyProjectRoute).not.toHaveBeenCalled();

      act(() => {
        projectRootConfigurationListener?.();
      });
      await settle();
      mockVerifyProjectRoute.mockResolvedValue({ status: 'unavailable' });

      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
        status: 'unavailable',
      });
      expect(mockVerifyProjectRoute).toHaveBeenCalledExactlyOnceWith({
        routeId: fakeProjectId,
        projectId: fakeProjectId,
      });
      expect(mockSyncProjectRoots).toHaveBeenCalledOnce();
    });
  });
});
