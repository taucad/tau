import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { mock } from 'vitest-mock-extended';
import { createActor } from 'xstate';
import type * as FsBridge from '@taucad/fs-bridge';
import type * as EnvironmentConfig from '#environment.config.js';
import type { ProjectRootConfiguration, ProjectRootConfigurationResult, RootStatus } from '@taucad/filesystem';
import { StepClock, flush } from '@taucad/xstate-testing/clock';
import { FileContentService } from '@taucad/fs-client/file-content-service';
import { FileTreeService } from '@taucad/fs-client/file-tree-service';
import { WorkerChangeChannel } from '@taucad/fs-client/worker-change-channel';
import { fileManagerMachine } from '#machines/file-manager.machine.js';
import { rootHash } from '#lib/file-service-reports.js';
import { migratedWorkingCopyId, projectIdSchema } from '@taucad/types';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';

/** A route at its project id's migrated key, as every route is until working copies are minted (project identity W2). */
const routeKeysFor = (projectId: string) => {
  const parsed = projectIdSchema.parse(projectId);
  return { routeId: migratedWorkingCopyId(parsed), projectId: parsed };
};

const uiReports = vi.hoisted(() => ({ calls: [] as Array<{ error: unknown; details: unknown }> }));
vi.mock('#lib/error-reporting.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reportUiError: async (error: unknown, details?: unknown) => {
    uiReports.calls.push({ error, details });
    return undefined;
  },
}));

const diagnosticEnvironment = vi.hoisted(() => ({ enabled: false }));
vi.mock('#environment.config.js', async (importOriginal) => {
  const actual = await importOriginal<typeof EnvironmentConfig>();
  return {
    ...actual,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Preserve the environment module export name.
    ENV: {
      ...actual.ENV,
      // eslint-disable-next-line @typescript-eslint/naming-convention -- Preserve the environment configuration key.
      get TAU_DEBUG() {
        return diagnosticEnvironment.enabled;
      },
    },
  };
});
type AuthorityWatch = ReturnType<FsBridge.FileSystemBridgeRootedProxy['watchReady']>;
let mockAuthorityWatch: FsBridge.FileSystemBridgeRootedProxy['watchReady'] | undefined;
let mockAuthorityChangeSets: FsBridge.FileSystemBridgeRootedProxy['watchChangeSets'] | undefined;
let mockAuthorityEvents: FsBridge.FileSystemBridgeRootedProxy['events'] | undefined;

const workerTestState = vi.hoisted(() => {
  // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- recursive type cannot be expressed inline
  const instances: Array<{
    addEventListener: ReturnType<typeof vi.fn>;
    removeEventListener: ReturnType<typeof vi.fn>;
    terminate: ReturnType<typeof vi.fn>;
    postMessage: ReturnType<typeof vi.fn>;
    dispatchEvent: (event: Event) => void;
    options: { name?: string; apiBaseUrl?: string } | undefined;
  }> = [];
  const rootedProxyDisposals: Array<ReturnType<typeof vi.fn>> = [];
  /** One per constructed proxy, in construction order; index 0 is the machine's. */
  const proxyDeaths: Array<() => void> = [];
  return { instances, rootedProxyDisposals, proxyDeaths };
});

vi.mock('#machines/file-manager-worker.js', () => {
  class MockWorker {
    public terminate = vi.fn();
    public postMessage = vi.fn();
    public addEventListener = vi.fn((type: string, handler: (event: Event) => void) => {
      const handlers = this.listeners.get(type) ?? new Set<(event: Event) => void>();
      handlers.add(handler);
      this.listeners.set(type, handlers);
    });
    public removeEventListener = vi.fn((type: string, handler: (event: Event) => void) => {
      this.listeners.get(type)?.delete(handler);
    });
    public readonly options: { name?: string; apiBaseUrl?: string } | undefined;
    private readonly listeners = new Map<string, Set<(event: Event) => void>>();
    public constructor(options?: { name?: string; apiBaseUrl?: string }) {
      this.options = options;
      workerTestState.instances.push(this);
    }
    public dispatchEvent(event: Event): boolean {
      for (const handler of this.listeners.get(event.type) ?? []) {
        handler(event);
      }
      return true;
    }
  }
  return {
    createFileManagerWorker: (options: { name: string; apiBaseUrl?: string }) => new MockWorker(options),
  };
});

const mockMount = vi.fn<(prefix: string, backend: string, options?: unknown) => Promise<void>>();
const mockUnmount = vi.fn<(prefix: string) => void>();
const mockConfigureProjectRoots =
  vi.fn<(configuration: ProjectRootConfiguration) => Promise<ProjectRootConfigurationResult>>();
const mockWaitForWorkerReady = vi.fn<() => Promise<void>>();
const mockRecheckRoots = vi.fn<(storageRootKeys?: string[]) => Promise<RootStatus[]>>();
const mockCreateFileSystemBridge = vi.fn(() => ({
  port: {
    postMessage: vi.fn(),
    onMessage: vi.fn((_handler: (data: unknown) => void) => vi.fn()),
    close: vi.fn(),
  },
  dispose: vi.fn(),
}));
const mockOpenFileSystemBridge = vi.fn((_worker: Worker, _options?: { root?: string }) => ({
  port: new MessageChannel().port1,
  dispose: vi.fn(),
}));

/**
 * The raw workspace surface and the composed view are both bridge proxies, so
 * one set of doubles serves both: what a listing sees depends on which member
 * answered it (`readDirectory` is the authority's, `readdirWithStats` the
 * view's), which is exactly the routing CI3 is about.
 */
const mockWorkspaceReadDirectory = vi.fn<(path: string) => Promise<unknown[]>>();
const mockWorkspaceStat = vi.fn<(path: string) => Promise<unknown>>();
const mockViewReaddirWithStats = vi.fn<(path: string) => Promise<unknown[]>>();
/* What a rooted view's hello reports; `unavailable` is a root registered after worker boot. */
let mockViewHelloState: 'ready' | 'unavailable' = 'ready';

vi.mock('@taucad/fs-bridge', () => ({
  createFileSystemBridge: () => mockCreateFileSystemBridge(),
  openFileSystemBridge: (worker: Worker, options?: { root?: string }) => mockOpenFileSystemBridge(worker, options),
  waitForWorkerReady: async () => mockWaitForWorkerReady(),
  createFileSystemBridgeProxy: vi.fn(() => {
    const dispose = vi.fn();
    workerTestState.rootedProxyDisposals.push(dispose);
    /* Pending unless a test kills the port: a live worker never settles it. */
    let die!: () => void;
    const closed = new Promise<void>((resolve) => {
      die = resolve;
    });
    workerTestState.proxyDeaths.push(die);
    return {
      closed,
      get watchReady() {
        return mockAuthorityWatch;
      },
      get watchChangeSets() {
        return mockAuthorityChangeSets;
      },
      get events() {
        return mockAuthorityEvents;
      },
      ready: Promise.resolve(),
      hello: { payload: { state: mockViewHelloState } },
      pollExternalChanges: vi.fn(async () => undefined),
      configureProjectRoots: mockConfigureProjectRoots,
      recheckRoots: mockRecheckRoots,
      mount: mockMount,
      unmount: mockUnmount,
      getDirectoryStat: vi.fn(async () => []),
      readShallowDirectory: vi.fn(async () => []),
      readDirectory: async (path: string) => mockWorkspaceReadDirectory(path),
      readdirWithStats: async (path: string) => mockViewReaddirWithStats(path),
      stat: async (path: string) => mockWorkspaceStat(path),
      dispose,
      listen: vi.fn(() => vi.fn()),
    };
  }),
}));

const mockGetProjectFileSystemConfig =
  vi.fn<
    () => Promise<
      | { projectId: string; backend: 'indexeddb' | 'opfs' | 'memory' }
      | { projectId: string; backend: 'webaccess'; workspaceId: string }
      | undefined
    >
  >();

const mockGetWorkspace =
  vi.fn<
    (
      workspaceId: string,
    ) => Promise<{ workspace: { workspaceId: string; name: string }; handle: FileSystemDirectoryHandle } | undefined>
  >();
const mockGetWorkspaceMetadata =
  vi.fn<
    (
      workspaceId: string,
    ) => Promise<{ workspaceId: string; name: string; lastConnectedAt: number; slug: string } | undefined>
  >();
const mockCheckHandlePermission = vi.fn<() => Promise<string>>();
const mockSetProjectFileSystemConfig =
  vi.fn<(config: { projectId: string; backend: 'webaccess'; workspaceId: string }) => Promise<void>>();
const mockGetProjectRootConfigs = vi.fn<() => Promise<ProjectRootConfiguration>>();
/* What `readProjectRootConfigs` reports as degraded beside the configuration (B5); none by default. */
const rootConfigurationRead = vi.hoisted(() => ({
  degraded: undefined as { input: 'records' | 'grants'; errorName: string } | undefined,
}));
const mockGetHomeStorageBackend = vi.fn<() => Promise<'indexeddb' | 'opfs' | 'node'>>();

const mockNodeFsConnect = vi.fn(async () => new MessageChannel().port1);
let mockDesktopBridge: unknown;
vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({
  isDesktopTarget: true,
  desktopBridge: () => mockDesktopBridge,
  hostPathName: (path: string) => path,
  nodeHomeRoot: () => '/userData/home',
}));

/* The origin daemon as the page's node host; unset, the host is the desktop shell's when that is present. */
let mockOriginNodeHost: { kind: 'origin'; nodeFs: { connect: () => Promise<MessagePort> } } | undefined;
vi.mock('@taucad/files-ui/filesystem/node-host', () => ({
  /* A served page is one whose node host is the origin daemon. */
  isServedPage: () => mockOriginNodeHost !== undefined,
  nodeHost: () => {
    const bridge = mockDesktopBridge as { nodeFs: unknown } | undefined;
    return mockOriginNodeHost ?? (bridge ? { kind: 'desktop', nodeFs: bridge.nodeFs } : undefined);
  },
}));

vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  getProjectRootConfigs: async () => mockGetProjectRootConfigs(),
  readProjectRootConfigs: async () => ({
    configuration: await mockGetProjectRootConfigs(),
    degraded: rootConfigurationRead.degraded,
  }),
  getHomeStorageBackend: async () => mockGetHomeStorageBackend(),
  getWorkspace: async (...args: unknown[]) => mockGetWorkspace(...(args as [string])),
  getWorkspaceMetadata: async (...args: unknown[]) => mockGetWorkspaceMetadata(...(args as [string])),
  getProjectFileSystemConfig: async () => mockGetProjectFileSystemConfig(),
  checkHandlePermission: async () => mockCheckHandlePermission(),
  createWorkspace: vi.fn(),
  setProjectFileSystemConfig: async (config: { projectId: string; backend: 'webaccess'; workspaceId: string }) =>
    mockSetProjectFileSystemConfig(config),
  requestHandlePermission: vi.fn(async () => true),
}));

describe('fileManagerMachine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthorityWatch = () => {
      const closed = Promise.withResolvers<void>();
      return {
        ready: Promise.resolve(),
        closed: closed.promise,
        unsubscribe: () => {
          closed.resolve();
        },
      };
    };
    mockAuthorityChangeSets = undefined;
    mockAuthorityEvents = undefined;
    diagnosticEnvironment.enabled = false;
    workerTestState.instances.length = 0;
    workerTestState.rootedProxyDisposals.length = 0;
    workerTestState.proxyDeaths.length = 0;
    mockGetProjectFileSystemConfig.mockResolvedValue(undefined);
    mockWaitForWorkerReady.mockResolvedValue(undefined);
    mockGetWorkspace.mockResolvedValue(undefined);
    mockGetWorkspaceMetadata.mockResolvedValue(undefined);
    mockCheckHandlePermission.mockResolvedValue('granted');
    mockSetProjectFileSystemConfig.mockResolvedValue(undefined);
    mockGetProjectRootConfigs.mockResolvedValue({ projects: [], roots: [] });
    mockGetHomeStorageBackend.mockResolvedValue('indexeddb');
    mockConfigureProjectRoots.mockResolvedValue({ roots: [], skipped: [] });
    mockRecheckRoots.mockResolvedValue([]);
    rootConfigurationRead.degraded = undefined;
    uiReports.calls.length = 0;
    mockWorkspaceReadDirectory.mockResolvedValue([]);
    mockViewReaddirWithStats.mockResolvedValue([]);
    mockViewHelloState = 'ready';
    /* No dependency mount in this harness: the OPFS mount is the worker's. */
    mockWorkspaceStat.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
    mockDesktopBridge = undefined;
    mockOriginNodeHost = undefined;
    mockNodeFsConnect.mockClear();
  });

  it.each(['opfs', 'indexeddb'] as const)(
    'waits without I/O for the authoritative %s startup backend',
    async (backend) => {
      const actor = createActor(fileManagerMachine, {
        input: { rootDirectory: '/old', backendResolution: 'pending' },
      }).start();
      try {
        actor.send({ type: 'initialize' });
        actor.send({ type: 'setRoot', path: '/' });
        expect(actor.getSnapshot().context.backendType).toBeUndefined();
        expect(workerTestState.instances).toHaveLength(0);
        expect(mockGetHomeStorageBackend).not.toHaveBeenCalled();
        expect(mockConfigureProjectRoots).not.toHaveBeenCalled();
        actor.send({ type: 'resolveInitialBackend', backend });
        await vi.waitFor(() => {
          expect(actor.getSnapshot().value).toBe('ready');
        });
        expect(actor.getSnapshot().context.backendType).toBe(backend);
        expect(actor.getSnapshot().context.rootDirectory).toBe('/');
        expect(workerTestState.instances).toHaveLength(1);
        actor.send({ type: 'resolveInitialBackend', backend: backend === 'opfs' ? 'indexeddb' : 'opfs' });
        expect(actor.getSnapshot().context.backendType).toBe(backend);
        expect(workerTestState.instances).toHaveLength(1);
      } finally {
        actor.stop();
      }
    },
  );

  it('remembers manual initialization requested before the backend resolves', async () => {
    mockGetHomeStorageBackend.mockResolvedValue('opfs');
    const actor = createActor(fileManagerMachine, {
      input: { rootDirectory: '/', backendResolution: 'pending', shouldInitializeOnStart: false },
    }).start();
    try {
      actor.send({ type: 'initialize' });
      expect(workerTestState.instances).toHaveLength(0);
      actor.send({ type: 'resolveInitialBackend', backend: 'opfs' });
      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });
      expect(workerTestState.instances).toHaveLength(1);
    } finally {
      actor.stop();
    }
  });

  it('keeps manual startup idle when the backend resolves without a start request', async () => {
    const actor = createActor(fileManagerMachine, {
      input: { rootDirectory: '/', backendResolution: 'pending', shouldInitializeOnStart: false },
    }).start();
    try {
      actor.send({ type: 'resolveInitialBackend', backend: 'indexeddb' });
      expect(actor.getSnapshot().value).toBe('initializing');
      expect(workerTestState.instances).toHaveLength(0);
      actor.send({ type: 'initialize' });
      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });
      expect(workerTestState.instances).toHaveLength(1);
    } finally {
      actor.stop();
    }
  });

  // MAJOR 4 — the services utility can die. Main forks a fresh one on the next
  // `connect()`, but only if somebody asks: without this the worker's one-shot
  // handshake leaves the filesystem wedged for the rest of the session.
  it('brokers a replacement node filesystem port when the worker asks for one', async () => {
    mockGetHomeStorageBackend.mockResolvedValue('node');
    mockDesktopBridge = { nodeFs: { homeRoot: '/userData/home', connect: mockNodeFsConnect }, dialog: {} };
    const actor = createActor(fileManagerMachine, {
      input: { rootDirectory: '/', shouldInitializeOnStart: true },
    });
    actor.start();
    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });
    const worker = workerTestState.instances[0]!;
    const portPosts = () => worker.postMessage.mock.calls.filter(([message]) => message?.type === 'nodeFsPort');
    expect(portPosts()).toHaveLength(1);
    expect(mockNodeFsConnect).toHaveBeenCalledTimes(1);

    worker.dispatchEvent(Object.assign(new Event('message'), { data: { type: 'nodeFsPortRequest' } }));

    await vi.waitFor(() => {
      expect(mockNodeFsConnect).toHaveBeenCalledTimes(2);
      expect(portPosts()).toHaveLength(2);
    });
    actor.stop();
  });

  it('settles a refused replacement port and permits the worker to request another', async () => {
    mockGetHomeStorageBackend.mockResolvedValue('node');
    mockDesktopBridge = { nodeFs: { homeRoot: '/userData/home', connect: mockNodeFsConnect }, dialog: {} };
    const actor = createActor(fileManagerMachine, { input: { rootDirectory: '/', shouldInitializeOnStart: true } });
    actor.start();
    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });
    const worker = workerTestState.instances[0]!;
    mockNodeFsConnect.mockRejectedValueOnce(new Error('Services broker is quiescing'));
    worker.dispatchEvent(Object.assign(new Event('message'), { data: { type: 'nodeFsPortRequest' } }));
    await vi.waitFor(() => {
      expect(worker.postMessage).toHaveBeenCalledWith({
        type: 'nodeFsPortError',
        message: 'Services broker is quiescing',
      });
    });
    worker.dispatchEvent(Object.assign(new Event('message'), { data: { type: 'nodeFsPortRequest' } }));
    await vi.waitFor(() => {
      expect(mockNodeFsConnect).toHaveBeenCalledTimes(3);
      expect(worker.postMessage.mock.calls.filter(([message]) => message?.type === 'nodeFsPort')).toHaveLength(2);
    });
    actor.stop();
  });

  /* TS-2: a page its daemon served keeps Home in browser storage and still has a node host. The worker's first
   * node mount waits for a delivered port and never asks for it, so the port is handed over at construction. */
  it('hands the worker the origin daemon’s port, with no Home root, when Home is in browser storage', async () => {
    mockGetHomeStorageBackend.mockResolvedValue('indexeddb');
    mockOriginNodeHost = { kind: 'origin', nodeFs: { connect: mockNodeFsConnect } };
    const actor = createActor(fileManagerMachine, { input: { rootDirectory: '/', shouldInitializeOnStart: true } });
    actor.start();
    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });
    const worker = workerTestState.instances[0]!;
    const portPosts = () => worker.postMessage.mock.calls.filter(([message]) => message?.type === 'nodeFsPort');
    await vi.waitFor(() => {
      expect(portPosts()).toHaveLength(1);
    });
    expect(portPosts()[0]![0]).not.toHaveProperty('homeRoot');

    /* A socket close is a new port request, as a services utility restart is on desktop. */
    worker.dispatchEvent(Object.assign(new Event('message'), { data: { type: 'nodeFsPortRequest' } }));
    await vi.waitFor(() => {
      expect(portPosts()).toHaveLength(2);
    });
    actor.stop();
  });

  it('restarts the worker once the daemon that served the page accepts a files connection again (served-folder TS-2)', async () => {
    mockGetHomeStorageBackend.mockResolvedValue('indexeddb');
    mockOriginNodeHost = { kind: 'origin', nodeFs: { connect: mockNodeFsConnect } };
    const actor = createActor(fileManagerMachine, { input: { rootDirectory: '/', shouldInitializeOnStart: true } });
    actor.start();
    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });
    const worker = workerTestState.instances[0]!;
    await vi.waitFor(() => {
      expect(mockNodeFsConnect).toHaveBeenCalledOnce();
    });

    /* The daemon went away: the worker's channel closed and it asks for a port while the daemon still refuses. */
    mockNodeFsConnect.mockRejectedValueOnce(new Error('The Tau host refused its files connection.'));
    mockNodeFsConnect.mockRejectedValueOnce(new Error('The Tau host refused its files connection.'));
    worker.dispatchEvent(Object.assign(new Event('message'), { data: { type: 'nodeFsPortRequest' } }));

    await vi.waitFor(
      () => {
        expect(workerTestState.instances).toHaveLength(2);
        expect(actor.getSnapshot().value).toBe('ready');
      },
      { timeout: 10_000 },
    );
    expect(worker.terminate).toHaveBeenCalled();
    expect(actor.getSnapshot().context.error).toBeUndefined();
    actor.stop();
  }, 15_000);

  it('starts with Home in browser storage when the origin daemon refuses its files connection', async () => {
    mockGetHomeStorageBackend.mockResolvedValue('indexeddb');
    mockOriginNodeHost = { kind: 'origin', nodeFs: { connect: mockNodeFsConnect } };
    mockNodeFsConnect.mockRejectedValueOnce(new Error('The Tau host refused its files connection.'));
    const actor = createActor(fileManagerMachine, { input: { rootDirectory: '/', shouldInitializeOnStart: true } });
    actor.start();
    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });
    const worker = workerTestState.instances[0]!;
    await vi.waitFor(() => {
      expect(worker.postMessage).toHaveBeenCalledWith({
        type: 'nodeFsPortError',
        message: 'The Tau host refused its files connection.',
      });
    });
    actor.stop();
  });

  // R3 — the worker installs its `/` composition mount during module
  // evaluation, so the pinned engine has to reach it through the one
  // constructor option Vite's worker wrapper forwards.
  it('should name the worker after the pinned Home engine', async () => {
    mockGetHomeStorageBackend.mockResolvedValue('opfs');
    const actor = createActor(fileManagerMachine, {
      input: { rootDirectory: '/', shouldInitializeOnStart: true },
    });
    actor.start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });

    expect(workerTestState.instances).toHaveLength(1);
    expect(workerTestState.instances[0]?.options?.name).toBe('fm-root:opfs');
    /* Project identity OQ11: the deployment's API base URL rides with it, for the identity restore. */
    expect(workerTestState.instances[0]?.options?.apiBaseUrl).toMatch(/^https?:\/\//u);

    actor.stop();
  });

  it('should reuse an inherited worker without resolving the Home pin again', async () => {
    const sharedWorker = { addEventListener: vi.fn(), removeEventListener: vi.fn(), postMessage: vi.fn() };
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/projects/proj_000000000000000000001',
        shouldInitializeOnStart: true,
        sharedWorker: sharedWorker as unknown as Worker,
      },
    });
    actor.start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });

    expect(workerTestState.instances).toHaveLength(0);
    expect(mockGetHomeStorageBackend).not.toHaveBeenCalled();

    actor.stop();
  });

  it('should start in initializing state when shouldInitializeOnStart is false', () => {
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/test',
        shouldInitializeOnStart: false,
      },
    });
    actor.start();

    expect(actor.getSnapshot().value).toBe('initializing');
    actor.stop();
  });

  it('should transition to connectingWorker when shouldInitializeOnStart is true', () => {
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/test',
        shouldInitializeOnStart: true,
      },
    });
    actor.start();

    expect(actor.getSnapshot().value).toBe('connectingWorker');
    actor.stop();
  });

  it('should initialize context without fileCache or fileTree', () => {
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/test',
        shouldInitializeOnStart: false,
      },
    });
    actor.start();

    const snapshot = actor.getSnapshot();
    expect(snapshot.context.rootDirectory).toBe('/test');
    expect(snapshot.context.backendType).toBe('indexeddb');
    expect(snapshot.context.contentService).toBeUndefined();
    expect(snapshot.context.treeService).toBeUndefined();

    actor.stop();
  });

  it('should accept setRoot event and reset context', () => {
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/test',
        shouldInitializeOnStart: false,
      },
    });
    actor.start();

    actor.send({ type: 'initialize' });
    actor.send({ type: 'setRoot', path: '/new-root' });

    const snapshot = actor.getSnapshot();
    expect(snapshot.context.rootDirectory).toBe('/new-root');

    actor.stop();
  });

  it('should use custom initial backend', () => {
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/test',
        shouldInitializeOnStart: false,
        initialBackend: 'webaccess',
      },
    });
    actor.start();

    expect(actor.getSnapshot().context.backendType).toBe('webaccess');
    actor.stop();
  });

  it('should respond to initialize event from initializing state', () => {
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/test',
        shouldInitializeOnStart: false,
      },
    });
    actor.start();

    expect(actor.getSnapshot().value).toBe('initializing');
    actor.send({ type: 'initialize' });
    expect(actor.getSnapshot().value).toBe('connectingWorker');

    actor.stop();
  });

  it('should handle setBackendType event in ready state', async () => {
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/test',
        shouldInitializeOnStart: true,
      },
    });
    actor.start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });

    actor.send({ type: 'setBackendType', backendType: 'webaccess' });
    expect(actor.getSnapshot().context.backendType).toBe('webaccess');

    actor.stop();
  });

  it('should create contentService and treeService on init', async () => {
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/test',
        shouldInitializeOnStart: true,
      },
    });
    actor.start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });

    const snapshot = actor.getSnapshot();
    expect(snapshot.context.contentService).toBeDefined();
    expect(snapshot.context.treeService).toBeDefined();

    actor.stop();
  });

  it('should keep services ready when an unregistered root listing fails', async () => {
    mockViewHelloState = 'unavailable';
    mockViewReaddirWithStats.mockRejectedValue(new Error('The requested filesystem root is unavailable.'));
    const actor = createActor(fileManagerMachine, {
      input: { rootDirectory: '/test', shouldInitializeOnStart: true },
    });
    actor.start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });
    await vi.waitFor(() => {
      expect(mockViewReaddirWithStats).toHaveBeenCalledWith('');
    });

    // Once the root is registered, the reload the provider dispatches lists it.
    mockViewHelloState = 'ready';
    mockViewReaddirWithStats.mockResolvedValue([]);
    actor.send({ type: 'reloadWorkspace' });
    await vi.waitFor(() => {
      expect(mockViewReaddirWithStats).toHaveBeenCalledWith('');
    });
    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });

    actor.stop();
  });

  /*
   * CI3: the first listing of a root is the one the tree keeps until something
   * re-lists it, so reading it off the raw workspace surface showed the control
   * plane and the records with no provenance — while every later listing of the
   * same directory came through the composed view (blueprint Finding 3).
   */
  it('should seed the tree from the composed view, without the rows the view masks', async () => {
    mockWorkspaceReadDirectory.mockImplementation(async (path: string) =>
      path === '/test'
        ? [
            { id: '.git', name: '.git', size: 0, mtimeMs: 1, children: [] },
            { id: '.tau', name: '.tau', size: 0, mtimeMs: 1, children: [] },
            { id: 'main.scad', name: 'main.scad', size: 4, mtimeMs: 1, contentKind: 'text', lineCount: 1 },
          ]
        : [],
    );
    mockViewReaddirWithStats.mockImplementation(async (path: string) =>
      path === ''
        ? [
            {
              name: '.tau',
              type: 'dir',
              size: 0,
              mtimeMs: 1,
              provenance: { source: 'project', versioned: false, agentAccess: 'read-only' },
            },
            {
              name: 'main.scad',
              type: 'file',
              size: 4,
              mtimeMs: 1,
              contentKind: 'text',
              lineCount: 1,
              provenance: { source: 'project', versioned: true, agentAccess: 'read-write' },
            },
          ]
        : [],
    );
    const actor = createActor(fileManagerMachine, {
      input: { rootDirectory: '/test', shouldInitializeOnStart: true },
    });
    actor.start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });

    const tree = actor.getSnapshot().context.treeService!.getTreeSnapshot();
    expect(tree.has('.git')).toBe(false);
    expect(tree.get('main.scad')?.provenance).toMatchObject({ source: 'project', versioned: true });
    expect(tree.get('.tau')?.provenance).toMatchObject({ source: 'project', versioned: false });

    actor.stop();
  });

  it('should poll granted webaccess roots from an indexeddb root file manager', async () => {
    const startPolling = vi.spyOn(FileTreeService.prototype, 'startPolling').mockImplementation(() => undefined);
    const directoryHandle = { kind: 'directory', name: 'External' } as unknown as FileSystemDirectoryHandle;
    mockGetProjectRootConfigs.mockResolvedValue({
      projects: [],
      roots: [
        {
          backend: 'webaccess',
          workspaceId: testWorkspaceId('external'),
          directoryHandle,
        },
      ],
    });
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/test',
        shouldInitializeOnStart: true,
      },
    });

    actor.start();
    try {
      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
        expect(startPolling).toHaveBeenCalledOnce();
      });
      expect(actor.getSnapshot().context.backendType).toBe('indexeddb');
    } finally {
      actor.stop();
      startPolling.mockRestore();
    }
  });

  it('should not poll from an indexeddb root file manager without a granted webaccess root', async () => {
    const startPolling = vi.spyOn(FileTreeService.prototype, 'startPolling').mockImplementation(() => undefined);
    mockGetProjectRootConfigs.mockResolvedValue({ projects: [], roots: [] });
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/test',
        shouldInitializeOnStart: true,
      },
    });

    actor.start();
    try {
      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
        expect(mockGetProjectRootConfigs.mock.calls.length).toBeGreaterThanOrEqual(2);
      });
      expect(actor.getSnapshot().context.backendType).toBe('indexeddb');
      expect(startPolling).not.toHaveBeenCalled();
    } finally {
      actor.stop();
      startPolling.mockRestore();
    }
  });

  it('should dispose the replaced service trio once while retaining the worker and bridge authority', async () => {
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/projects/project-a',
        routeKey: routeKeyFixture('project-a'),
        shouldInitializeOnStart: true,
      },
    });
    actor.start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });

    const first = actor.getSnapshot().context;
    const firstContentService = first.contentService!;
    const firstTreeService = first.treeService!;
    const firstChangeChannel = first.workerChangeChannel!;
    const disposeContent = vi.spyOn(firstContentService, 'dispose');
    const disposeTree = vi.spyOn(firstTreeService, 'dispose');
    const disposeChannel = vi.spyOn(firstChangeChannel, 'dispose');

    actor.send({ type: 'reloadWorkspace' });

    await vi.waitFor(() => {
      const next = actor.getSnapshot();
      expect(next.value).toBe('ready');
      expect(next.context.contentService).not.toBe(firstContentService);
    });

    const next = actor.getSnapshot().context;
    expect(disposeContent).toHaveBeenCalledOnce();
    expect(disposeTree).toHaveBeenCalledOnce();
    expect(disposeChannel).toHaveBeenCalledOnce();
    expect(next.worker).toBe(first.worker);
    expect(next.proxy).toBe(first.proxy);
    expect(next.openFileSystemBridge).toBe(first.openFileSystemBridge);
    expect(workerTestState.instances[0]?.terminate).not.toHaveBeenCalled();

    actor.stop();
  });

  it('should open runtime bridges with the selected authority root', async () => {
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/projects/project-a',
        routeKey: routeKeyFixture('project-a'),
        shouldInitializeOnStart: true,
      },
    });
    actor.start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });

    actor.getSnapshot().context.openFileSystemBridge?.('/projects/project-a', 'working-copy');
    expect(() => actor.getSnapshot().context.openComputeStorePort?.(routeKeyFixture('workspace-candidate'))).toThrow(
      /authority/,
    );
    actor.getSnapshot().context.openComputeStorePort?.(routeKeyFixture('project-a'));

    /* The envelope always carries the consumer the caller named (W2, CI2). */
    expect(mockOpenFileSystemBridge).toHaveBeenCalledWith(expect.anything(), {
      root: '/projects/project-a',
      consumer: 'working-copy',
    });
    /* A connection that declares the background lane says so in its envelope (FW4); one that does not, says nothing. */
    actor.getSnapshot().context.openFileSystemBridge?.('/projects/project-a', 'working-copy', { lane: 'background' });
    expect(mockOpenFileSystemBridge).toHaveBeenLastCalledWith(expect.anything(), {
      root: '/projects/project-a',
      consumer: 'working-copy',
      lane: 'background',
    });
    expect(workerTestState.instances[0]?.postMessage).toHaveBeenCalledWith(
      // oxlint-disable-next-line typescript/no-unsafe-assignment -- Vitest's asymmetric matcher is intentionally untyped.
      expect.objectContaining({ type: 'computeStoreConnect', projectId: routeKeyFixture('project-a') }),
      [expect.any(MessagePort)],
    );
    actor.stop();
  });

  it('should open no page-side compute channel when it binds the durable store', async () => {
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/projects/project-a',
        routeKey: routeKeyFixture('project-a'),
        shouldInitializeOnStart: true,
      },
    });
    actor.start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });

    const postMessage = vi.mocked(workerTestState.instances[0]!.postMessage);
    const connects = () =>
      postMessage.mock.calls.filter(([message]) => (message as { type?: string }).type === 'computeStoreConnect');
    const binding = actor.getSnapshot().context.openComputeBinding?.(routeKeyFixture('project-a'));
    expect(binding?.compute.mode).toBe('durable');
    /* The runtime transport opens the authority port when it binds a client; binding alone relays nothing. */
    expect(connects()).toHaveLength(0);
    binding?.dispose();
    actor.stop();
  });

  it('should clean up on stop', async () => {
    const actor = createActor(fileManagerMachine, {
      input: {
        rootDirectory: '/test',
        shouldInitializeOnStart: true,
      },
    });
    actor.start();

    await vi.waitFor(() => {
      expect(actor.getSnapshot().value).toBe('ready');
    });

    actor.stop();
    expect(actor.getSnapshot().status).toBe('stopped');
  });

  // ── worker readiness gating ─────────────────────────────────────────────

  describe('worker readiness gating', () => {
    it('should not create bridge before worker signals ready', async () => {
      let resolveReady!: () => void;
      mockWaitForWorkerReady.mockReturnValue(
        new Promise<void>((resolve) => {
          resolveReady = resolve;
        }),
      );

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/test',
          shouldInitializeOnStart: true,
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(mockWaitForWorkerReady).toHaveBeenCalledOnce();
      });

      expect(mockCreateFileSystemBridge).not.toHaveBeenCalled();

      resolveReady();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(mockCreateFileSystemBridge).toHaveBeenCalledOnce();
      actor.stop();
    });

    it('should create bridge and reach ready after worker signals ready', async () => {
      mockWaitForWorkerReady.mockResolvedValue(undefined);

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/test',
          shouldInitializeOnStart: true,
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(mockWaitForWorkerReady).toHaveBeenCalledOnce();
      expect(mockCreateFileSystemBridge).toHaveBeenCalledOnce();
      actor.stop();
    });
  });

  // ── shared worker (project-scoped FM) ────────────────────────────────────

  describe('shared worker initialization', () => {
    it('should skip waitForWorkerReady and reach ready when sharedWorker is provided', async () => {
      mockWaitForWorkerReady.mockReturnValue(
        new Promise<void>(() => {
          /* Never resolves: simulates pending worker readiness */
        }),
      );

      const sharedWorker = {
        terminate: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        postMessage: vi.fn(),
      } as unknown as Worker;

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/shared-proj',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('shared-proj'),
          sharedWorker,
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(mockWaitForWorkerReady).not.toHaveBeenCalled();
      expect(mockCreateFileSystemBridge).toHaveBeenCalledOnce();
      actor.stop();
    });

    it('should not reconfigure the project roots the root mount already installed', async () => {
      const sharedWorker = {
        terminate: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        postMessage: vi.fn(),
      } as unknown as Worker;

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/shared-proj',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('shared-proj'),
          sharedWorker,
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      // The roots are worker-global and every mutation re-syncs them, so a nested mount
      // re-running the whole configuration is pure startup cost.
      expect(mockConfigureProjectRoots).not.toHaveBeenCalled();
      expect(mockGetProjectRootConfigs).not.toHaveBeenCalled();
      actor.stop();
    });

    it('should still call waitForWorkerReady when no sharedWorker (fresh worker)', async () => {
      mockWaitForWorkerReady.mockResolvedValue(undefined);

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/fresh-proj',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('fresh-proj'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(mockWaitForWorkerReady).toHaveBeenCalledOnce();
      actor.stop();
    });
  });

  // ── projectId-based backend resolution ────────────────────────────────────

  describe('projectId backend resolution', () => {
    it('should configure the complete persisted route set before services initialize', async () => {
      const configuration: ProjectRootConfiguration = {
        projects: [
          { ...routeKeysFor('proj_test00000000000000000'), backend: 'indexeddb', providerBasePath: 'test-id' },
        ],
        roots: [{ backend: 'indexeddb' }],
      };
      mockGetProjectRootConfigs.mockResolvedValue(configuration);

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/test-id',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('test-id'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(mockConfigureProjectRoots).toHaveBeenCalledWith(configuration);
      actor.stop();
    });

    it('should resolve opfs from persisted project config without navigation-time mounting', async () => {
      mockGetProjectFileSystemConfig.mockResolvedValue({ projectId: 'test-id', backend: 'opfs' });

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/test-id',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('test-id'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(mockGetProjectFileSystemConfig).toHaveBeenCalled();
      expect(actor.getSnapshot().context.backendType).toBe('opfs');
      expect(mockMount).not.toHaveBeenCalled();
      actor.stop();
    });

    it('should resolve indexeddb by default without navigation-time mounting', async () => {
      mockGetProjectFileSystemConfig.mockResolvedValue(undefined);

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/test-id',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('test-id'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(mockGetProjectFileSystemConfig).toHaveBeenCalled();
      expect(actor.getSnapshot().context.backendType).toBe('indexeddb');
      expect(mockMount).not.toHaveBeenCalled();
      actor.stop();
    });

    it('should not query project config when projectId is absent', async () => {
      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/test',
          shouldInitializeOnStart: true,
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(mockGetProjectFileSystemConfig).not.toHaveBeenCalled();
      actor.stop();
    });

    it('should resolve memory from persisted project config without navigation-time mounting', async () => {
      mockGetProjectFileSystemConfig.mockResolvedValue({ projectId: 'mem-id', backend: 'memory' });

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/mem-id',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('mem-id'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(actor.getSnapshot().context.backendType).toBe('memory');
      expect(mockMount).not.toHaveBeenCalled();
      actor.stop();
    });

    it('should not mount when no projectId (root FM uses stable root mount)', async () => {
      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/test',
          shouldInitializeOnStart: true,
          initialBackend: 'opfs',
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(mockMount).not.toHaveBeenCalled();
      actor.stop();
    });
  });

  // ── webaccess workspace resolution + recovery (Audit R2, R15, F15) ─────

  describe('webaccess workspace resolution', () => {
    const makeHandle = (name: string) => ({ kind: 'directory', name }) as unknown as FileSystemDirectoryHandle;

    it('resolves a bound webaccess workspace without navigation-time mounting', async () => {
      mockGetProjectFileSystemConfig.mockResolvedValue({
        projectId: 'proj-1',
        backend: 'webaccess',
        workspaceId: testWorkspaceId('bound'),
      });
      mockGetWorkspace.mockResolvedValue({
        workspace: { workspaceId: testWorkspaceId('bound'), name: 'Bound Workspace' },
        handle: makeHandle('Bound'),
      });
      mockCheckHandlePermission.mockResolvedValue('granted');

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-1',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-1'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(mockGetWorkspace).toHaveBeenCalledWith(testWorkspaceId('bound'));
      expect(mockMount).not.toHaveBeenCalled();
      const snapshot = actor.getSnapshot();
      expect(snapshot.context.activeWorkspaceId).toBe(testWorkspaceId('bound'));
      expect(snapshot.context.activeWorkspaceName).toBe('Bound Workspace');
      expect(snapshot.context.unavailableReason).toBeUndefined();
      actor.stop();
    });

    it('ignores the default workspace when project is bound to a different one', async () => {
      // Audit F15 regression: even if a different workspace was chosen as
      // the default in Settings, a project bound to wsp_A must still
      // resolve wsp_A (workspace identity is per-project, immutable).
      mockGetProjectFileSystemConfig.mockResolvedValue({
        projectId: 'proj-pinned',
        backend: 'webaccess',
        workspaceId: testWorkspaceId('pinned'),
      });
      mockGetWorkspace.mockImplementation(async (id: string) => {
        if (id === testWorkspaceId('pinned')) {
          return {
            workspace: { workspaceId: testWorkspaceId('pinned'), name: 'Pinned' },
            handle: makeHandle('Pinned'),
          };
        }
        return undefined;
      });
      mockCheckHandlePermission.mockResolvedValue('granted');

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-pinned',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-pinned'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(mockGetWorkspace).toHaveBeenCalledWith(testWorkspaceId('pinned'));
      expect(mockSetProjectFileSystemConfig).not.toHaveBeenCalled();
      actor.stop();
    });

    it('transitions to webAccessUnavailable with reason="missing" when legacy config lacks workspaceId', async () => {
      mockGetProjectFileSystemConfig.mockResolvedValue({
        projectId: 'proj-legacy',
        backend: 'webaccess',
      } as { projectId: string; backend: 'webaccess'; workspaceId: string });

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-legacy',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-legacy'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('webAccessUnavailable');
      });

      expect(actor.getSnapshot().context.unavailableReason).toBe('missing');
      expect(mockMount).not.toHaveBeenCalled();
      actor.stop();
    });

    it('transitions to webAccessUnavailable with reason="missing" when bound workspace is gone', async () => {
      mockGetProjectFileSystemConfig.mockResolvedValue({
        projectId: 'proj-gone',
        backend: 'webaccess',
        workspaceId: testWorkspaceId('gone'),
      });
      mockGetWorkspace.mockResolvedValue(undefined);

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-gone',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-gone'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('webAccessUnavailable');
      });

      const snapshot = actor.getSnapshot();
      expect(snapshot.context.unavailableReason).toBe('missing');
      expect(snapshot.context.activeWorkspaceId).toBe(testWorkspaceId('gone'));
      expect(mockMount).not.toHaveBeenCalled();
      actor.stop();
    });

    it('retains known workspace identity when its handle is disconnected', async () => {
      mockGetProjectFileSystemConfig.mockResolvedValue({
        projectId: 'proj-disconnected',
        backend: 'webaccess',
        workspaceId: testWorkspaceId('disconnected'),
      });
      mockGetWorkspace.mockResolvedValue(undefined);
      mockGetWorkspaceMetadata.mockResolvedValue({
        workspaceId: testWorkspaceId('disconnected'),
        name: 'Disconnected Workspace',
        lastConnectedAt: 1,
        slug: 'disconnected-workspace',
      });

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-disconnected',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-disconnected'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('webAccessUnavailable');
      });

      const snapshot = actor.getSnapshot();
      expect(snapshot.context.unavailableReason).toBe('disconnected');
      expect(snapshot.context.activeWorkspaceId).toBe(testWorkspaceId('disconnected'));
      expect(snapshot.context.activeWorkspaceName).toBe('Disconnected Workspace');
      expect(mockMount).not.toHaveBeenCalled();
      actor.stop();
    });

    it('transitions to webAccessUnavailable with reason="permission" when handle access is revoked', async () => {
      mockGetProjectFileSystemConfig.mockResolvedValue({
        projectId: 'proj-revoked',
        backend: 'webaccess',
        workspaceId: testWorkspaceId('revoked'),
      });
      mockGetWorkspace.mockResolvedValue({
        workspace: { workspaceId: testWorkspaceId('revoked'), name: 'Revoked Workspace' },
        handle: makeHandle('Revoked'),
      });
      mockCheckHandlePermission.mockResolvedValue('prompt');

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-revoked',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-revoked'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('webAccessUnavailable');
      });

      const snapshot = actor.getSnapshot();
      expect(snapshot.context.unavailableReason).toBe('permission');
      expect(snapshot.context.activeWorkspaceId).toBe(testWorkspaceId('revoked'));
      expect(snapshot.context.activeWorkspaceName).toBe('Revoked Workspace');
      expect(mockMount).not.toHaveBeenCalled();
      actor.stop();
    });

    it('should re-resolve the workspace from persistent config when reloadWorkspace is dispatched', async () => {
      // Boot in `webAccessUnavailable` because the bound workspace is gone,
      // then simulate the binding transaction: persistent record gains a
      // valid workspace, `reloadWorkspace` re-runs the actor, machine
      // reaches `ready`.
      mockGetProjectFileSystemConfig.mockResolvedValue({
        projectId: 'proj-recover',
        backend: 'webaccess',
        workspaceId: testWorkspaceId('initial'),
      });
      mockGetWorkspace.mockResolvedValue(undefined);
      mockCheckHandlePermission.mockResolvedValue('granted');

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-recover',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-recover'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('webAccessUnavailable');
      });
      expect(actor.getSnapshot().context.unavailableReason).toBe('missing');

      // Simulate the binding-transaction effect: caller updated the
      // persistent record before dispatching `reloadWorkspace`.
      mockGetProjectFileSystemConfig.mockResolvedValue({
        projectId: 'proj-recover',
        backend: 'webaccess',
        workspaceId: testWorkspaceId('recovered'),
      });
      mockGetWorkspace.mockResolvedValue({
        workspace: { workspaceId: testWorkspaceId('recovered'), name: 'Recovered Workspace' },
        handle: makeHandle('Recovered'),
      });

      actor.send({ type: 'reloadWorkspace' });

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      const snapshot = actor.getSnapshot();
      expect(snapshot.context.activeWorkspaceId).toBe(testWorkspaceId('recovered'));
      expect(snapshot.context.activeWorkspaceName).toBe('Recovered Workspace');
      expect(snapshot.context.unavailableReason).toBeUndefined();
      expect(mockSetProjectFileSystemConfig).not.toHaveBeenCalled();
      expect(mockMount).not.toHaveBeenCalled();
      actor.stop();
    });

    it('should never mutate ProjectFileSystemConfig across indexeddb -> webaccess -> indexeddb navigation', async () => {
      // Repro for the user-reported smoking-gun bug
      // (`docs/research/fm-workspace-binding-scope.md` Findings 1-3): an
      // indexeddb project must remain indexeddb after navigating away to a
      // webaccess project and returning.
      mockGetProjectFileSystemConfig.mockImplementation(async () => ({
        projectId: 'proj-A',
        backend: 'indexeddb',
      }));
      mockGetWorkspace.mockImplementation(async (id: string) => {
        if (id === testWorkspaceId('B')) {
          return {
            workspace: { workspaceId: testWorkspaceId('B'), name: 'B Workspace' },
            handle: makeHandle('B'),
          };
        }
        return undefined;
      });
      mockCheckHandlePermission.mockResolvedValue('granted');

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-A',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-A'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });
      expect(actor.getSnapshot().context.backendType).toBe('indexeddb');

      // Navigate to project B (webaccess).
      mockGetProjectFileSystemConfig.mockImplementation(async () => ({
        projectId: 'proj-B',
        backend: 'webaccess',
        workspaceId: testWorkspaceId('B'),
      }));
      actor.send({ type: 'setRoot', path: '/projects/proj-B', routeKey: routeKeyFixture('proj-B') });

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });
      expect(actor.getSnapshot().context.backendType).toBe('webaccess');
      expect(actor.getSnapshot().context.activeWorkspaceId).toBe(testWorkspaceId('B'));

      // Navigate back to project A (indexeddb).
      mockGetProjectFileSystemConfig.mockImplementation(async () => ({
        projectId: 'proj-A',
        backend: 'indexeddb',
      }));
      actor.send({ type: 'setRoot', path: '/projects/proj-A', routeKey: routeKeyFixture('proj-A') });

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      const snapshot = actor.getSnapshot();
      expect(snapshot.context.backendType).toBe('indexeddb');
      expect(snapshot.context.activeWorkspaceId).toBeUndefined();
      expect(snapshot.context.activeWorkspaceName).toBeUndefined();
      expect(mockSetProjectFileSystemConfig).not.toHaveBeenCalled();
      actor.stop();
    });

    it('should clear activeWorkspace fields immediately when setRoot changes projectId', async () => {
      // Defence-in-depth check for Finding 3: even before the new actor
      // run settles for project A, the synchronous `updateRootAndReset`
      // action must wipe workspace identity so the actor can never read
      // a stale value (closes the entire bug class by construction).
      mockGetProjectFileSystemConfig.mockResolvedValue({
        projectId: 'proj-B',
        backend: 'webaccess',
        workspaceId: testWorkspaceId('B'),
      });
      mockGetWorkspace.mockResolvedValue({
        workspace: { workspaceId: testWorkspaceId('B'), name: 'B Workspace' },
        handle: makeHandle('B'),
      });
      mockCheckHandlePermission.mockResolvedValue('granted');

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-B',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-B'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });
      expect(actor.getSnapshot().context.activeWorkspaceId).toBe(testWorkspaceId('B'));
      expect(actor.getSnapshot().context.activeWorkspaceName).toBe('B Workspace');

      actor.send({ type: 'setRoot', path: '/projects/proj-A', routeKey: routeKeyFixture('proj-A') });

      // Inspect context BEFORE the new actor run settles. The reset
      // must be visible synchronously after `setRoot` is processed.
      const transitional = actor.getSnapshot();
      expect(transitional.context.routeKey).toBe(routeKeyFixture('proj-A'));
      expect(transitional.context.activeWorkspaceId).toBeUndefined();
      expect(transitional.context.activeWorkspaceName).toBeUndefined();
      expect(transitional.context.unavailableReason).toBeUndefined();

      actor.stop();
    });
  });

  // ── two-phase init ──────────────────────────────────────────────────

  describe('two-phase init', () => {
    it('should transition to connectingWorker when initialize is sent', () => {
      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/test',
          shouldInitializeOnStart: false,
        },
      });
      actor.start();

      expect(actor.getSnapshot().value).toBe('initializing');
      actor.send({ type: 'initialize' });
      expect(actor.getSnapshot().value).toBe('connectingWorker');

      actor.stop();
    });

    it('should set context.worker after connectingWorker completes but before services are ready', async () => {
      let resolveServices!: () => void;
      const servicesGate = new Promise<void>((resolve) => {
        resolveServices = resolve;
      });

      mockGetProjectFileSystemConfig.mockImplementation(async () => {
        await servicesGate;
        return undefined;
      });

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/test-id',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('test-id'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('initializingServices');
      });

      const snapshot = actor.getSnapshot();
      expect(snapshot.context.worker).toBeDefined();
      expect(snapshot.context.proxy).toBeDefined();
      expect(snapshot.context.contentService).toBeUndefined();
      expect(snapshot.context.treeService).toBeUndefined();

      resolveServices();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      actor.stop();
    });

    it('should transition through connectingWorker then initializingServices then ready', async () => {
      const states: string[] = [];
      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/test',
          shouldInitializeOnStart: true,
        },
      });
      actor.subscribe((snapshot) => {
        const value = snapshot.value as string;
        if (states.at(-1) !== value) {
          states.push(value);
        }
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(states).toEqual(['initializing', 'connectingWorker', 'initializingServices', 'ready']);
      actor.stop();
    });

    it('should set services only after initializingServices completes', async () => {
      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/test',
          shouldInitializeOnStart: true,
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      const snapshot = actor.getSnapshot();
      expect(snapshot.context.contentService).toBeDefined();
      expect(snapshot.context.treeService).toBeDefined();
      expect(snapshot.context.worker).toBeDefined();
      expect(snapshot.context.proxy).toBeDefined();

      actor.stop();
    });

    it('should handle setRoot in initializingServices state', async () => {
      let resolveServices!: () => void;
      const servicesGate = new Promise<void>((resolve) => {
        resolveServices = resolve;
      });

      mockGetProjectFileSystemConfig.mockImplementation(async () => {
        await servicesGate;
        return undefined;
      });

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-a',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-a'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('initializingServices');
      });

      resolveServices();
      mockGetProjectFileSystemConfig.mockResolvedValue(undefined);

      actor.send({ type: 'setRoot', path: '/projects/proj-b', routeKey: routeKeyFixture('proj-b') });
      expect(actor.getSnapshot().context.rootDirectory).toBe('/projects/proj-b');

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      actor.stop();
    });

    it('should publish scoped services before the initial root listing settles', async () => {
      const listing = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      mockViewReaddirWithStats.mockImplementationOnce(async () => {
        started.resolve();
        await listing.promise;
        return [];
      });
      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-a',
          routeKey: routeKeyFixture('proj-a'),
          shouldInitializeOnStart: true,
        },
      });
      try {
        actor.start();
        await started.promise;
        await vi.waitFor(() => {
          expect(actor.getSnapshot().matches('ready')).toBe(true);
          expect(actor.getSnapshot().context.contentService).toBeDefined();
          expect(actor.getSnapshot().context.treeService?.listDirectorySync('')).toBeUndefined();
        });
      } finally {
        listing.resolve();
        actor.stop();
      }
    });

    it('should dispose old bridges when the root changes during listing', async () => {
      let releaseListing = (): void => undefined;
      let markListingStarted = (): void => undefined;
      const listingGate = new Promise<void>((resolve) => {
        releaseListing = resolve;
      });
      const listingStarted = new Promise<void>((resolve) => {
        markListingStarted = resolve;
      });
      mockViewReaddirWithStats.mockImplementationOnce(async () => {
        markListingStarted();
        await listingGate;
        return [];
      });
      const disposeContent = vi.spyOn(FileContentService.prototype, 'dispose');
      const disposeTree = vi.spyOn(FileTreeService.prototype, 'dispose');
      const disposeChannel = vi.spyOn(WorkerChangeChannel.prototype, 'dispose');
      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-a',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-a'),
        },
      });

      try {
        actor.start();
        await listingStarted;
        expect(mockOpenFileSystemBridge).toHaveBeenCalledTimes(2);

        const oldDisposals = workerTestState.rootedProxyDisposals.slice(-2);
        actor.send({ type: 'setRoot', path: '/projects/proj-b', routeKey: routeKeyFixture('proj-b') });
        releaseListing();

        await vi.waitFor(() => {
          expect(disposeChannel).toHaveBeenCalledOnce();
          expect(oldDisposals.map((dispose) => dispose.mock.calls.length)).toEqual([1, 1]);
          expect(actor.getSnapshot().matches('ready')).toBe(true);
          expect(actor.getSnapshot().context.routeKey).toBe(routeKeyFixture('proj-b'));
        });
        expect(disposeContent).toHaveBeenCalledOnce();
        expect(disposeTree).toHaveBeenCalledOnce();
      } finally {
        releaseListing();
        actor.stop();
        disposeContent.mockRestore();
        disposeTree.mockRestore();
        disposeChannel.mockRestore();
      }
    });

    it('should reach ready without expanding bundled type directories', async () => {
      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-a',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-a'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });
      expect(mockViewReaddirWithStats).not.toHaveBeenCalledWith(expect.stringContaining('node_modules'));
      actor.stop();
    });
  });

  // ── persistent project-route lifetime ──────────────────────────────────

  describe('persistent project-route lifetime', () => {
    it('should not unmount a persistent project route on root change', async () => {
      mockGetProjectFileSystemConfig.mockResolvedValue(undefined);

      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-1',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('proj-1'),
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      actor.send({ type: 'setRoot', path: '/projects/proj-2', routeKey: routeKeyFixture('proj-2') });

      expect(mockUnmount).not.toHaveBeenCalled();
      actor.stop();
    });

    it('should not call unmount on root change when no projectId', async () => {
      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/test',
          shouldInitializeOnStart: true,
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      actor.send({ type: 'setRoot', path: '/other' });

      expect(mockUnmount).not.toHaveBeenCalled();
      actor.stop();
    });
  });

  describe('without a shared file pool', () => {
    it('should reach ready and post no filePool message to the worker', async () => {
      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/test',
          shouldInitializeOnStart: true,
        },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      const { worker: fmWorker } = actor.getSnapshot().context;
      expect(fmWorker).toBeDefined();
      const postMessage = vi.mocked(fmWorker!.postMessage);
      expect(postMessage.mock.calls.some(([message]) => (message as { type?: string }).type === 'filePool')).toBe(
        false,
      );

      actor.stop();
    });
  });

  // ── worker error diagnostics ────────────────────────────────────────────
  // (named fields on structured worker errors, not `undefined` concatenation)
  describe('worker error diagnostics', () => {
    const startActorAndGrabWorker = async (): Promise<{
      actor: ReturnType<typeof createActor<typeof fileManagerMachine>>;
      worker: (typeof workerTestState.instances)[number];
    }> => {
      // Block worker readiness so we can dispatch the error before resolution.
      mockWaitForWorkerReady.mockReturnValue(
        new Promise<void>(() => {
          /* Never resolves — tests dispatch worker error events synchronously to win the race. */
        }),
      );

      const actor = createActor(fileManagerMachine, {
        input: { rootDirectory: '/test', shouldInitializeOnStart: true },
      });
      actor.start();

      await vi.waitFor(() => {
        expect(workerTestState.instances).toHaveLength(1);
      });
      return { actor, worker: workerTestState.instances[0]! };
    };

    it('routes a plain `error` Event (load failure) into the FM error state with actionable guidance', async () => {
      const { actor, worker } = await startActorAndGrabWorker();

      worker.dispatchEvent(new Event('error'));

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('error');
      });

      const { error } = actor.getSnapshot().context;
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).toMatch(/Worker script failed to load/);
      expect(error?.message).toMatch(/Network tab/);
      expect(worker.terminate).toHaveBeenCalledTimes(1);

      actor.stop();
    });

    it('routes an `ErrorEvent` with `error.stack` into the FM error state preserving the stack', async () => {
      const { actor, worker } = await startActorAndGrabWorker();

      const cause = new Error('boom inside worker');
      cause.stack = 'Error: boom inside worker\n    at file-manager.worker.ts:42:7';
      worker.dispatchEvent(
        new ErrorEvent('error', {
          message: 'Uncaught Error: boom inside worker',
          filename: 'http://localhost:3000/assets/file-manager.worker-XXX.js',
          lineno: 42,
          colno: 7,
          error: cause,
        }),
      );

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('error');
      });

      const { error } = actor.getSnapshot().context;
      expect(error?.message).toContain('Uncaught Error: boom inside worker');
      expect(error?.message).toContain('file-manager.worker-XXX.js:42:7');
      expect(error?.stack).toBe(cause.stack);

      actor.stop();
    });

    it('routes a `messageerror` Event into the FM error state with a structured-clone explanation', async () => {
      const { actor, worker } = await startActorAndGrabWorker();

      worker.dispatchEvent(new Event('messageerror'));

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('error');
      });

      expect(actor.getSnapshot().context.error?.message).toMatch(/messageerror/);
      expect(actor.getSnapshot().context.error?.message).toMatch(/structured-clone/);

      actor.stop();
    });

    it('routes a `__worker_init_error__` envelope into the FM error state with the originating phase', async () => {
      const { actor, worker } = await startActorAndGrabWorker();

      const envelope = {
        type: '__worker_init_error__',
        phase: "mount('/', 'indexeddb')",
        message: 'IndexedDB unavailable',
        stack: 'Error: IndexedDB unavailable\n    at file-manager.worker.ts:56',
      };
      worker.dispatchEvent(new MessageEvent('message', { data: envelope }));

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('error');
      });

      const { error } = actor.getSnapshot().context;
      expect(error?.message).toContain("Worker mount('/', 'indexeddb') failed: IndexedDB unavailable");

      actor.stop();
    });

    it('ignores unrelated worker `message` events', async () => {
      const { actor, worker } = await startActorAndGrabWorker();

      worker.dispatchEvent(new MessageEvent('message', { data: { type: 'something-else' } }));

      // Still waiting on `waitForWorkerReady` (which never resolves) — must
      // not have fallen into the error state from an unrelated message.
      expect(actor.getSnapshot().value).toBe('connectingWorker');

      actor.stop();
    });
  });

  /*
   * G2c-2: a worker that dies after `ready` used to leave the machine sitting
   * in `ready` with dead proxies, because a Worker `error` event is not a death
   * and the one signal that is — the bridge port closing — never reached the
   * machine.
   */
  describe('worker death after ready', () => {
    /* RV1-F1 (W6): the page restarts a dead file-manager worker once without a click. */
    it('should restart a dead file-manager worker once without a click', async () => {
      const actor = createActor(fileManagerMachine, {
        input: { rootDirectory: '/', shouldInitializeOnStart: true },
      });
      actor.start();
      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      workerTestState.proxyDeaths[0]!();

      await vi.waitFor(() => {
        expect(workerTestState.instances).toHaveLength(2);
        expect(actor.getSnapshot().value).toBe('ready');
      });
      expect(workerTestState.instances[0]?.terminate).toHaveBeenCalled();
      expect(actor.getSnapshot().context.error).toBeUndefined();

      actor.stop();
    });

    it('should leave ready for error when the bridge port closes twice within the liveness bound', async () => {
      const actor = createActor(fileManagerMachine, {
        input: { rootDirectory: '/', shouldInitializeOnStart: true },
      });
      actor.start();
      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });
      /* The next proxy made is the restarted worker's own, as the first one was the first worker's. */
      const restartedProxy = workerTestState.proxyDeaths.length;
      workerTestState.proxyDeaths[0]!();
      await vi.waitFor(() => {
        expect(workerTestState.instances).toHaveLength(2);
        expect(actor.getSnapshot().value).toBe('ready');
      });

      workerTestState.proxyDeaths[restartedProxy]!();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('error');
      });
      expect(actor.getSnapshot().context.error).toBeInstanceOf(Error);
      expect(workerTestState.instances[1]?.terminate).toHaveBeenCalled();
      expect(workerTestState.instances).toHaveLength(2);

      actor.stop();
    });

    it('should not terminate a worker it does not own', async () => {
      const sharedWorker = {
        terminate: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        postMessage: vi.fn(),
      } as unknown as Worker;
      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/shared-proj',
          shouldInitializeOnStart: true,
          routeKey: routeKeyFixture('shared-proj'),
          sharedWorker,
        },
      });
      actor.start();
      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      workerTestState.proxyDeaths[0]!();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('error');
      });
      expect(sharedWorker.terminate).not.toHaveBeenCalled();

      actor.stop();
    });
  });

  /* oxlint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- Vitest importActual resolves to loosely typed loader output */
  describe('createFileSystemBridge + createFileSystemBridgeProxy (actual fs-bridge)', () => {
    it('initializes bridge proxy synchronously without `Port.onMessage` TypeError', async () => {
      const unsafeModule = await vi.importActual('@taucad/fs-bridge');
      /* oxlint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- tsgo vs ESLint inference skew for Vitest stub typing */
      const actualModule = unsafeModule as typeof FsBridge;
      const fakeWorker = {
        postMessage: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        terminate: vi.fn(),
      } as unknown as Worker;

      const bridge = actualModule.createFileSystemBridge(fakeWorker);

      expect(() => {
        actualModule.createFileSystemBridgeProxy(bridge);
      }).not.toThrow();
    });
  });
  /* oxlint-enable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
  describe('opt-in acquired view watch diagnostics', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const open = async () => {
      const actor = createActor(fileManagerMachine, {
        input: {
          rootDirectory: '/projects/proj-a',
          routeKey: routeKeyFixture('proj-a'),
          shouldInitializeOnStart: true,
        },
      });
      actor.start();
      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });
      const channel = actor.getSnapshot().context.workerChangeChannel;
      if (channel === undefined) {
        actor.stop();
        throw new Error('Missing initialized watch channel');
      }
      return { actor, channel };
    };
    const authority = () => {
      const ready = Promise.withResolvers<void>();
      const closed = Promise.withResolvers<void>();
      const unsubscribe = vi.fn(() => {
        closed.resolve();
      });
      const watch: AuthorityWatch = { ready: ready.promise, closed: closed.promise, unsubscribe };
      const acquire = vi.fn<FsBridge.FileSystemBridgeRootedProxy['watchReady']>((request) =>
        request.paths.includes('main.ts')
          ? watch
          : {
              ready: Promise.resolve(),
              closed: Promise.withResolvers<void>().promise,
              unsubscribe: vi.fn(),
            },
      );
      mockAuthorityWatch = acquire;
      return { ready, closed, unsubscribe, watch, acquire };
    };

    it.each([false, true])('preserves real watch identity without an enabled opt-in (debug %s)', async (debug) => {
      diagnosticEnvironment.enabled = debug;
      const source = authority();
      const wrapViewWatch = vi.fn((_root: string, _request: unknown, watch: AuthorityWatch) => watch);
      if (!debug) {
        vi.stubGlobal('__tauE2eObservationWatch', { wrapViewWatch });
      }
      const { actor, channel } = await open();
      try {
        const request = { paths: ['main.ts'] };
        const handler = vi.fn();
        const watch = channel.watchReady(request, handler);
        expect(source.acquire).toHaveBeenLastCalledWith(request, handler);
        expect(watch.ready).toBe(source.watch.ready);
        expect(watch.closed).toBe(source.watch.closed);
        expect(wrapViewWatch).not.toHaveBeenCalled();
        watch.dispose();
        expect(source.unsubscribe).toHaveBeenCalledOnce();
      } finally {
        actor.stop();
      }
    });

    it('wraps an actual registration and holds only its acknowledgement while forwarding closure', async () => {
      diagnosticEnvironment.enabled = true;
      const source = authority();
      const held = Promise.withResolvers<void>();
      const wrapViewWatch = vi.fn((root: string, request: { paths: readonly string[] }, watch: AuthorityWatch) => {
        if (!request.paths.includes('main.ts')) {
          return watch;
        }
        expect(root).toBe('/projects/proj-a');
        expect(source.acquire).toHaveBeenCalled();
        expect(watch).toBe(source.watch);
        const awaitAcknowledgment = async (): Promise<void> => {
          await watch.ready;
          await held.promise;
        };
        return { ...watch, ready: awaitAcknowledgment() };
      });
      vi.stubGlobal('__tauE2eObservationWatch', { wrapViewWatch });
      const { actor, channel } = await open();
      try {
        const watch = channel.watchReady({ paths: ['main.ts'] }, vi.fn());
        let ready = false;
        const observeReadiness = async (): Promise<void> => {
          await watch.ready;
          ready = true;
        };
        const observedReadiness = observeReadiness();
        source.ready.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(ready).toBe(false);
        expect(wrapViewWatch).toHaveBeenCalledWith('/projects/proj-a', { paths: ['main.ts'] }, source.watch);
        source.closed.resolve();
        await expect(watch.closed).resolves.toBeUndefined();
        held.resolve();
        await observedReadiness;
        watch.dispose();
        expect(source.unsubscribe).toHaveBeenCalledOnce();
      } finally {
        held.resolve();
        actor.stop();
      }
    });

    it('registers the change-set form when the view offers it, through the same diagnostic wrapper (D6)', async () => {
      diagnosticEnvironment.enabled = true;
      const perPath = authority();
      const unsubscribe = vi.fn();
      const sets: AuthorityWatch = {
        ready: Promise.resolve(),
        closed: Promise.withResolvers<void>().promise,
        unsubscribe,
      };
      const acquireSets = vi.fn<FsBridge.FileSystemBridgeRootedProxy['watchChangeSets']>(() => sets);
      mockAuthorityChangeSets = acquireSets;
      const wrapViewWatch = vi.fn((_root: string, _request: unknown, watch: AuthorityWatch) => watch);
      vi.stubGlobal('__tauE2eObservationWatch', { wrapViewWatch });
      const { actor, channel } = await open();
      try {
        const watch = channel.watchReady({ paths: ['main.ts'] }, vi.fn());
        await watch.ready;
        expect(acquireSets).toHaveBeenCalledWith({ paths: ['main.ts'] }, expect.any(Function));
        expect(perPath.acquire).not.toHaveBeenCalledWith({ paths: ['main.ts'] }, expect.anything());
        expect(wrapViewWatch).toHaveBeenCalledWith('/projects/proj-a', { paths: ['main.ts'] }, sets);
        watch.dispose();
        expect(unsubscribe).toHaveBeenCalledOnce();
      } finally {
        actor.stop();
      }
    });

    it("registers every watch on the view's one event channel, through the same diagnostic wrapper (D14)", async () => {
      diagnosticEnvironment.enabled = true;
      const perPath = authority();
      const acquireSets = vi.fn<FsBridge.FileSystemBridgeRootedProxy['watchChangeSets']>();
      mockAuthorityChangeSets = acquireSets;
      const unsubscribe = vi.fn();
      const subscription: FsBridge.FileSystemBridgeEventSubscription = {
        ready: Promise.resolve(),
        closed: Promise.withResolvers<void>().promise,
        unsubscribe,
      };
      const acquireEvents = vi.fn<FsBridge.FileSystemBridgeRootedProxy['events']>(() => subscription);
      mockAuthorityEvents = acquireEvents;
      const wrapViewWatch = vi.fn((_root: string, _request: unknown, watch: AuthorityWatch) => watch);
      vi.stubGlobal('__tauE2eObservationWatch', { wrapViewWatch });
      const { actor, channel } = await open();
      try {
        const handler = vi.fn();
        const watch = channel.watchReady({ paths: ['main.ts'] }, handler);
        await watch.ready;
        expect(acquireEvents).toHaveBeenCalled();
        expect(acquireSets).not.toHaveBeenCalledWith({ paths: ['main.ts'] }, expect.anything());
        expect(perPath.acquire).not.toHaveBeenCalledWith({ paths: ['main.ts'] }, expect.anything());
        expect(wrapViewWatch).toHaveBeenCalledWith(
          '/projects/proj-a',
          { paths: ['main.ts'] },
          expect.objectContaining({ ready: watch.ready }),
        );
        const deliver = acquireEvents.mock.calls.at(-1)![0];
        deliver({
          kind: 'changeSet',
          set: {
            generation: 1,
            entries: [
              { op: 'written', path: 'main.ts', kind: 'file' },
              { op: 'written', path: 'other.ts', kind: 'file' },
            ],
            touchedDirectories: [''],
          },
        });
        expect(handler.mock.calls).toEqual([[{ type: 'change', path: 'main.ts' }]]);
        const before = unsubscribe.mock.calls.length;
        watch.dispose();
        expect(unsubscribe.mock.calls.length).toBe(before + 1);
      } finally {
        actor.stop();
      }
    });

    it('disposes the acquired watch if the diagnostic wrapper throws and permits a fresh retry', async () => {
      diagnosticEnvironment.enabled = true;
      const source = authority();
      const failure = new Error('diagnostic watch refusal');
      let reject = true;
      vi.stubGlobal('__tauE2eObservationWatch', {
        wrapViewWatch: (_root: string, request: { paths: readonly string[] }, watch: AuthorityWatch) => {
          if (request.paths.includes('main.ts') && reject) {
            throw failure;
          }
          return watch;
        },
      });
      const { actor, channel } = await open();
      try {
        expect(() => channel.watchReady({ paths: ['main.ts'] }, vi.fn())).toThrow(failure);
        expect(source.unsubscribe).toHaveBeenCalledOnce();
        reject = false;
        const replacement = authority();
        // The proxy's method is captured by the channel; route its next registration to the new actual lease.
        source.acquire.mockImplementation(() => replacement.watch);
        const watch = channel.watchReady({ paths: ['main.ts'] }, vi.fn());
        replacement.ready.resolve();
        await watch.ready;
        expect(watch.closed).toBe(replacement.closed.promise);
        watch.dispose();
        expect(replacement.unsubscribe).toHaveBeenCalledOnce();
      } finally {
        actor.stop();
      }
    });
  });

  /*
   * WP2 (blueprint D1, D3, D5): the root mount starts with Home and publishes every root's status, no wait of the start
   * outlives one deadline, a failure carries a phase and a class, and the start's failures are reported without a path.
   */
  describe('resilient start', () => {
    const neverSettles = async <T>(): Promise<T> => Promise.withResolvers<T>().promise;

    it('should reach ready with Home available and publish the status of a root that was not found (T-B1.4)', async () => {
      const roots = [
        { storageRootKey: 'indexeddb', backend: 'indexeddb', state: 'available' },
        {
          storageRootKey: `webaccess:${testWorkspaceId('gone')}`,
          backend: 'webaccess',
          state: 'notFound',
          code: 'ENOENT',
        },
      ] as const;
      mockConfigureProjectRoots.mockResolvedValue({ roots, skipped: [] });
      const actor = createActor(fileManagerMachine, { input: { rootDirectory: '/', shouldInitializeOnStart: true } });
      actor.start();

      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });
      expect(actor.getSnapshot().context.rootStatuses).toEqual(roots);
      actor.stop();
    });

    it('should re-check a lost root on window focus and every 30 s while the page is visible, not while hidden (T-B2.3)', async () => {
      const roots: RootStatus[] = [
        { storageRootKey: 'indexeddb', backend: 'indexeddb', state: 'available' },
        { storageRootKey: 'node:/Users/tester/Workshop', backend: 'node', state: 'notFound', code: 'ENOENT' },
      ];
      mockConfigureProjectRoots.mockResolvedValue({ roots, skipped: [] });
      mockRecheckRoots.mockResolvedValue(roots);
      let visibility: DocumentVisibilityState = 'visible';
      const visibilityState = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
      const clock = new StepClock();
      const actor = createActor(fileManagerMachine, {
        input: { rootDirectory: '/', shouldInitializeOnStart: true },
        clock,
      });
      actor.start();
      try {
        await vi.waitFor(() => {
          expect(actor.getSnapshot().value).toBe('ready');
        });
        expect(mockRecheckRoots).not.toHaveBeenCalled();

        globalThis.dispatchEvent(new Event('focus'));
        await flush();
        expect(mockRecheckRoots).toHaveBeenCalledTimes(1);

        clock.advance(29_999);
        await flush();
        expect(mockRecheckRoots).toHaveBeenCalledTimes(1);
        clock.advance(1);
        await flush();
        expect(mockRecheckRoots).toHaveBeenCalledTimes(2);

        visibility = 'hidden';
        clock.advance(30_000);
        await flush();
        expect(mockRecheckRoots).toHaveBeenCalledTimes(2);

        visibility = 'visible';
        clock.advance(30_000);
        await flush();
        expect(mockRecheckRoots).toHaveBeenCalledTimes(3);
      } finally {
        actor.stop();
        visibilityState.mockRestore();
      }
    });

    it('should not re-check on focus when every root is available', async () => {
      mockConfigureProjectRoots.mockResolvedValue({
        roots: [{ storageRootKey: 'indexeddb', backend: 'indexeddb', state: 'available' }],
        skipped: [],
      });
      const actor = createActor(fileManagerMachine, { input: { rootDirectory: '/', shouldInitializeOnStart: true } });
      actor.start();
      try {
        await vi.waitFor(() => {
          expect(actor.getSnapshot().value).toBe('ready');
        });
        globalThis.dispatchEvent(new Event('focus'));
        await flush();
        expect(mockRecheckRoots).not.toHaveBeenCalled();
      } finally {
        actor.stop();
      }
    });

    it('should leave a worker that never posts ready for error at 20 000 ms, retry once by itself, and class the second miss deterministic (T-B12.1)', async () => {
      mockWaitForWorkerReady.mockImplementation(async () => neverSettles());
      const clock = new StepClock();
      const actor = createActor(fileManagerMachine, {
        input: { rootDirectory: '/', shouldInitializeOnStart: true },
        clock,
      });
      actor.start();
      await vi.waitFor(() => {
        expect(workerTestState.instances).toHaveLength(1);
      });

      clock.advance(19_999);
      await flush();
      expect(actor.getSnapshot().value).toBe('connectingWorker');
      clock.advance(1);
      await flush();
      expect(actor.getSnapshot().value).toBe('error');
      expect(actor.getSnapshot().context).toMatchObject({ errorPhase: 'startDeadline', errorClass: 'transient' });
      expect(workerTestState.instances[0]?.terminate).toHaveBeenCalled();

      /* The one automatic retry. */
      clock.advance(1000);
      await flush();
      expect(actor.getSnapshot().value).toBe('connectingWorker');
      await vi.waitFor(() => {
        expect(workerTestState.instances).toHaveLength(2);
      });

      clock.advance(20_000);
      await flush();
      expect(actor.getSnapshot().value).toBe('error');
      expect(actor.getSnapshot().context).toMatchObject({
        errorPhase: 'startDeadline',
        errorClass: 'deterministic',
      });

      clock.advance(120_000);
      await flush();
      expect(actor.getSnapshot().value).toBe('error');
      expect(workerTestState.instances).toHaveLength(2);
      actor.stop();
    });

    it('should leave services that never initialize for error at the start deadline (T-B12.2)', async () => {
      mockGetProjectFileSystemConfig.mockImplementation(async () => neverSettles());
      const clock = new StepClock();
      const actor = createActor(fileManagerMachine, {
        input: { rootDirectory: '/projects/p1', routeKey: routeKeyFixture('p1'), shouldInitializeOnStart: true },
        clock,
      });
      actor.start();
      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('initializingServices');
      });

      clock.advance(19_999);
      await flush();
      expect(actor.getSnapshot().value).toBe('initializingServices');
      clock.advance(1);
      await flush();
      expect(actor.getSnapshot().value).toBe('error');
      expect(actor.getSnapshot().context.errorPhase).toBe('startDeadline');
      actor.stop();
    });

    /** Every string a report carries: the error's name and message, and every string in its details. */
    const reportedStrings = (value: unknown): string[] => {
      if (typeof value === 'string') {
        return [value];
      }
      if (value instanceof Error) {
        return [value.name, value.message];
      }
      if (Array.isArray(value)) {
        return value.flatMap((entry) => reportedStrings(entry));
      }
      if (typeof value === 'object' && value !== null) {
        return Object.entries(value).flatMap(([key, entry]) => [key, ...reportedStrings(entry)]);
      }
      return [];
    };
    const reportsOf = (event: string) =>
      uiReports.calls.filter(
        ({ details }) => (details as { tags?: Record<string, string> } | undefined)?.tags?.['tau_event'] === event,
      );

    it('should report a failed start once for the machine, with its phase, code and class and no path (T-R9.1)', async () => {
      mockConfigureProjectRoots.mockRejectedValue(
        Object.assign(new Error('Home could not be admitted at /Users/tester/Library/Tau/home'), {
          code: 'HOME_ROOT_UNAVAILABLE',
        }),
      );
      const clock = new StepClock();
      const actor = createActor(fileManagerMachine, {
        input: { rootDirectory: '/', shouldInitializeOnStart: true },
        clock,
      });
      actor.start();
      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('error');
      });
      expect(actor.getSnapshot().context).toMatchObject({
        errorPhase: 'configureRoots',
        errorCode: 'HOME_ROOT_UNAVAILABLE',
        errorClass: 'transient',
      });
      clock.advance(1000);
      await vi.waitFor(() => {
        expect(actor.getSnapshot().context.errorClass).toBe('deterministic');
      });
      expect(actor.getSnapshot().value).toBe('error');

      await vi.waitFor(() => {
        expect(reportsOf('file_service.start_failed')).toHaveLength(1);
      });
      const [report] = reportsOf('file_service.start_failed');
      /* eslint-disable @typescript-eslint/naming-convention -- Sentry tag and context keys are snake_case. */
      expect(report?.details).toMatchObject({
        tags: {
          tau_event: 'file_service.start_failed',
          phase: 'configureRoots',
          code: 'HOME_ROOT_UNAVAILABLE',
          class: 'transient',
          home_backend: 'indexeddb',
        },
        contexts: { file_service: { roots_by_state: {} } },
        level: 'error',
      });
      /* eslint-enable @typescript-eslint/naming-convention -- end of the Sentry report shape. */
      for (const text of reportedStrings(uiReports.calls)) {
        expect(text).not.toMatch(/[/\\]/u);
      }
      actor.stop();
    });

    it('should report a skipped entry, a degraded input and an unavailable root without a path (T-R9.1)', async () => {
      rootConfigurationRead.degraded = { input: 'records', errorName: 'VersionError' };
      mockConfigureProjectRoots.mockResolvedValue({
        roots: [
          { storageRootKey: 'indexeddb', backend: 'indexeddb', state: 'available' },
          {
            storageRootKey: `webaccess:${testWorkspaceId('gone')}`,
            backend: 'webaccess',
            state: 'notFound',
            code: 'ENOENT',
          },
        ],
        skipped: [
          {
            kind: 'project',
            reason: 'root-unavailable',
            projectId: 'proj_000000000000000000001',
            storageRootKey: 'node:/Volumes/Gone',
          },
        ],
      });
      const actor = createActor(fileManagerMachine, { input: { rootDirectory: '/', shouldInitializeOnStart: true } });
      actor.start();
      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });
      expect(actor.getSnapshot().context.degraded).toEqual({ input: 'records', errorName: 'VersionError' });

      await vi.waitFor(() => {
        expect(reportsOf('file_service.entry_skipped')).toHaveLength(1);
        expect(reportsOf('file_service.started_degraded')).toHaveLength(1);
        expect(reportsOf('file_service.root_unavailable')).toHaveLength(1);
      });
      expect(reportsOf('file_service.entry_skipped')[0]?.details).toMatchObject({
        tags: { kind: 'project', reason: 'root-unavailable' },
        level: 'warning',
      });
      expect(reportsOf('file_service.started_degraded')[0]?.details).toMatchObject({
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Sentry tag keys are snake_case.
        tags: { input: 'records', error_name: 'VersionError' },
        level: 'error',
      });
      const unavailable = reportsOf('file_service.root_unavailable')[0]?.details as
        | { tags: Record<string, string> }
        | undefined;
      expect(unavailable?.tags).toMatchObject({ state: 'notFound', code: 'ENOENT' });
      expect(unavailable?.tags['root_hash']).toMatch(/^[\da-f]{12}$/u);
      for (const text of reportedStrings(uiReports.calls)) {
        expect(text).not.toMatch(/[/\\]/u);
      }
      actor.stop();
    });

    /* Principal ruling on WP13: a safe-mode page load configures Home alone, so no other folder is admitted or polled. */
    it('should configure Home alone in safe mode', async () => {
      const handle = mock<FileSystemDirectoryHandle>();
      mockGetProjectRootConfigs.mockResolvedValue({
        roots: [
          { backend: 'indexeddb' },
          { backend: 'webaccess', workspaceId: testWorkspaceId('1'), directoryHandle: handle },
        ],
        projects: [
          { ...routeKeysFor('proj_home00000000000000000'), backend: 'indexeddb', providerBasePath: 'home-project' },
          {
            ...routeKeysFor('proj_ws0000000000000000000'),
            backend: 'webaccess',
            workspaceId: testWorkspaceId('1'),
            providerBasePath: testWorkspaceId('wsproject'),
          },
        ],
      });
      const actor = createActor(fileManagerMachine, {
        input: { rootDirectory: '/', shouldInitializeOnStart: true, safeMode: true },
      });
      actor.start();
      await vi.waitFor(() => {
        expect(actor.getSnapshot().value).toBe('ready');
      });

      expect(mockConfigureProjectRoots).toHaveBeenCalledWith({
        roots: [{ backend: 'indexeddb' }],
        projects: [
          { ...routeKeysFor('proj_home00000000000000000'), backend: 'indexeddb', providerBasePath: 'home-project' },
        ],
      });
      actor.stop();
    });

    it('should hash one storage root differently under two salts (T-R9.1)', async () => {
      const first = await rootHash('node:/Users/tester/Projects', 'salt-one');
      const second = await rootHash('node:/Users/tester/Projects', 'salt-two');
      expect(first).toMatch(/^[\da-f]{12}$/u);
      expect(second).toMatch(/^[\da-f]{12}$/u);
      expect(first).not.toBe(second);
      await expect(rootHash('node:/Users/tester/Projects', 'salt-one')).resolves.toBe(first);
    });
  });
});
