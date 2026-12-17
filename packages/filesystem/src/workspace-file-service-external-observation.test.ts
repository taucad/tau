import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeEventBus } from '#change-event-bus.js';
import { isEventGloballyVisible } from '#event-origin-registry.js';
import { MountTable } from '#mount-table.js';
import { ProviderRegistry } from '#provider-registry.js';
import { ResourceQueue } from '#resource-queue.js';
import { createMockRootHandle } from '#testing/mock-handle-factory.js';
import { FileSystemAccessProvider } from '#backend/fs-access-provider.js';
import type { ProjectRootConfiguration } from '#mount-table.js';
import type { ExternalChangeFact, FileSystemProvider, WatchEvent } from '#types.js';
import { WorkspaceFileService } from '#workspace-file-service.js';
import { racyTimestampMilliseconds } from '#external-change-ingest.js';
import { backgroundIoConcurrency } from '#io-scheduler.js';
import { projectIdSchema } from '@taucad/types';
import { migratedRouteKeys } from '#testing/route-keys.js';
import { generateWorkspaceId } from '@taucad/project-core/workspace-id';
import type { WorkspaceId } from '@taucad/project-core/workspace-id';

type ObserverRecord = {
  readonly type: 'appeared' | 'disappeared' | 'modified' | 'moved' | 'unknown' | 'errored';
  readonly changedHandle?: FileSystemHandle;
  readonly relativePathComponents: readonly string[];
  readonly relativePathMovedFrom?: readonly string[];
};

type ObserverCallback = (records: readonly ObserverRecord[]) => void;

class TestFileSystemObserver {
  public static readonly instances: TestFileSystemObserver[] = [];
  public static observeHook: ((handle: FileSystemDirectoryHandle) => void | Promise<void>) | undefined;
  public readonly observe = vi.fn(async (handle: FileSystemDirectoryHandle) => {
    await TestFileSystemObserver.observeHook?.(handle);
  });
  public readonly disconnect = vi.fn();
  // oxlint-disable-next-line typescript/parameter-properties -- This package requires erasable TypeScript syntax.
  public readonly callback: ObserverCallback;

  public constructor(callback: ObserverCallback) {
    this.callback = callback;
    TestFileSystemObserver.instances.push(this);
  }
}

const fileHandle = (name: string): FileSystemFileHandle => {
  const handle = { kind: 'file', name };
  return handle as FileSystemFileHandle;
};

const directoryHandle = (name: string): FileSystemDirectoryHandle => {
  const handle = { kind: 'directory', name };
  return handle as FileSystemDirectoryHandle;
};

const alphaProjectId = projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa');
const betaProjectId = projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb');
const alphaPhysicalRoot = 'alpha-project';
const betaPhysicalRoot = 'beta-project';

const activeServices: WorkspaceFileService[] = [];

const webAccessConfiguration = (
  directoryHandle: FileSystemDirectoryHandle,
  workspaceId: WorkspaceId,
): ProjectRootConfiguration => {
  const scope = { backend: 'webaccess', directoryHandle, workspaceId } as const;
  return {
    projects: [
      { backend: 'webaccess', workspaceId, ...migratedRouteKeys(alphaProjectId), providerBasePath: alphaPhysicalRoot },
      { backend: 'webaccess', workspaceId, ...migratedRouteKeys(betaProjectId), providerBasePath: betaPhysicalRoot },
    ],
    roots: [scope],
  };
};

afterEach(() => {
  for (const service of activeServices.splice(0)) {
    service.dispose();
  }
  TestFileSystemObserver.instances.length = 0;
  TestFileSystemObserver.observeHook = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function createWebAccessService(options?: {
  native?: boolean;
  awaitBootstrap?: boolean;
  beforeConfigure?: (input: {
    service: WorkspaceFileService;
    provider: FileSystemProvider;
    handle: ReturnType<typeof createMockRootHandle>;
  }) => void | Promise<void>;
}): Promise<{
  service: WorkspaceFileService;
  provider: FileSystemProvider;
  handle: ReturnType<typeof createMockRootHandle>;
  eventBus: ChangeEventBus;
  workspaceId: WorkspaceId;
}> {
  if (options?.native === true) {
    vi.stubGlobal('FileSystemObserver', TestFileSystemObserver);
  } else {
    vi.stubGlobal('FileSystemObserver', undefined);
  }
  const handle = createMockRootHandle();
  const directoryHandle = handle as unknown as FileSystemDirectoryHandle;
  const providerRegistry = new ProviderRegistry();
  const rootStorageRootKey = `memory:external-${crypto.randomUUID()}`;
  const rootProvider = await providerRegistry.getProvider({
    backend: 'memory',
    storageRootKey: rootStorageRootKey,
  });
  const mountTable = new MountTable();
  mountTable.mount('/', rootProvider, { class: 'authored', backend: 'memory', storageRootKey: rootStorageRootKey });
  const eventBus = new ChangeEventBus();
  const service = new WorkspaceFileService({
    providerRegistry,
    resourceQueue: new ResourceQueue(),
    eventBus,
    mountTable,
  });
  activeServices.push(service);
  const workspaceId = generateWorkspaceId();
  const scope = { backend: 'webaccess', directoryHandle, workspaceId } as const;
  const provider = await providerRegistry.getProvider(scope);
  await provider.writeFile(`${alphaPhysicalRoot}/main.ts`, 'before');
  await provider.writeFile(`${betaPhysicalRoot}/main.ts`, 'beta');
  await options?.beforeConfigure?.({ service, provider, handle });
  await service.configureProjectRoots(webAccessConfiguration(directoryHandle, workspaceId));
  if (options?.awaitBootstrap !== false) {
    await service.pollExternalChanges();
  }
  return { service, provider, handle, eventBus, workspaceId };
}

describe('WorkspaceFileService external webaccess observation', () => {
  it('publishes topology without waiting for native observation setup', async () => {
    const observerReady = Promise.withResolvers<void>();
    TestFileSystemObserver.observeHook = async () => observerReady.promise;

    const { service } = await createWebAccessService({ native: true, awaitBootstrap: false });

    expect(TestFileSystemObserver.instances).toHaveLength(1);
    await expect(service.readFile(`/projects/${alphaProjectId}/main.ts`, 'utf8')).resolves.toBe('before');
    observerReady.resolve();
  });

  it('keeps native delivery live while the polling baseline scan is pending', async () => {
    const baselineStarted = Promise.withResolvers<void>();
    const releaseBaseline = Promise.withResolvers<void>();
    const events: WatchEvent[] = [];
    const { service, provider } = await createWebAccessService({
      native: true,
      awaitBootstrap: false,
      beforeConfigure: async ({ handle }) => {
        const entries = handle.entries.bind(handle);
        vi.spyOn(handle, 'entries').mockImplementation(async function* () {
          baselineStarted.resolve();
          await releaseBaseline.promise;
          yield* entries();
        });
      },
    });

    const poll = service.pollExternalChanges();
    await baselineStarted.promise;
    expect(TestFileSystemObserver.instances).toHaveLength(1);
    service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: ['main.ts'] }, (event) => events.push(event));
    await provider.writeFile(`${alphaPhysicalRoot}/main.ts`, 'changed while polling');
    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'modified',
        changedHandle: fileHandle('main.ts'),
        relativePathComponents: ['alpha-project', 'main.ts'],
      },
    ]);
    await vi.waitFor(() => {
      expect(events).toContainEqual({ type: 'change', path: 'main.ts' });
    });

    releaseBaseline.resolve();
    await poll;
  });

  it('polls mounted project contents without recursively crawling discovery-only projects', async () => {
    let unmountedEntries: ReturnType<typeof vi.spyOn>;
    await createWebAccessService({
      beforeConfigure: async ({ provider, handle }) => {
        await provider.writeFile('discovery-only/deep/file.ts', 'not routed');
        const unmounted = await handle.getDirectoryHandle('discovery-only');
        unmountedEntries = vi.spyOn(unmounted, 'entries');
      },
    });

    expect(unmountedEntries?.mock.calls).toHaveLength(0);
  });

  it('refreshes only the changed subtree when the external diff is localizable', async () => {
    const { service, provider } = await createWebAccessService();
    const alphaFile = `/projects/${alphaProjectId}/main.ts`;
    const betaFile = `/projects/${betaProjectId}/main.ts`;
    await service.readFile(alphaFile);
    await service.readFile(betaFile);

    const refresh = vi.spyOn(provider, 'refresh');
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    refresh.mockClear();
    await provider.writeFile(`${alphaPhysicalRoot}/main.ts`, 'changed out of band');
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);

    expect(refresh).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledWith([`${alphaPhysicalRoot}/main.ts`]);
  });

  it('falls back to a full refresh when the external diff cannot be localized', async () => {
    const { service, provider, handle } = await createWebAccessService({
      beforeConfigure: async ({ provider: seedProvider }) => {
        for (let index = 0; index < 70; index++) {
          // oxlint-disable-next-line no-await-in-loop -- Fixture writes are sequential for determinism.
          await seedProvider.writeFile(`${alphaPhysicalRoot}/file-${index}.ts`, 'seed');
        }
      },
    });
    const alphaFile = `/projects/${alphaProjectId}/main.ts`;
    const betaFile = `/projects/${betaProjectId}/main.ts`;
    await service.readFile(alphaFile);
    await service.readFile(betaFile);

    const refresh = vi.spyOn(provider, 'refresh');
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    refresh.mockClear();
    await handle.removeEntry('alpha-project', { recursive: true });
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);

    expect(refresh).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledWith(undefined);
  });

  /* Review E3, at the ingest: the index's own snapshot write must not come back as a fact that schedules the next. */
  it('ingests no fact about the Project Index snapshot, so storing it never stores it again', async () => {
    const { service, provider } = await createWebAccessService({ native: true });
    const rooted = service.createRootedFileSystem(`/projects/${alphaProjectId}`);
    await rooted.statTree!('');
    const snapshot = `${alphaPhysicalRoot}/.tau/index/snapshot.json`;
    await vi.waitFor(
      async () => {
        await expect(provider.exists(snapshot)).resolves.toBe(true);
      },
      { timeout: 5000, interval: 100 },
    );
    /* The project's first scoped poll records its baseline. */
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    const writes = vi.spyOn(provider, 'writeFile');
    const refresh = vi.spyOn(provider, 'refresh');

    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'modified',
        changedHandle: fileHandle('snapshot.json'),
        relativePathComponents: ['alpha-project', '.tau', 'index', 'snapshot.json'],
      },
    ]);
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    await rooted.statTree!('');
    /* Past the two-second snapshot debounce. */
    await new Promise((resolve) => {
      setTimeout(resolve, 2500);
    });

    expect(writes).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  }, 15_000);

  it('offers no index-backed hashFiles on a folder other programs edit', async () => {
    const { service } = await createWebAccessService();

    expect(service.createRootedFileSystem(`/projects/${alphaProjectId}`).hashFiles).toBeUndefined();
  });

  it('reads external snapshot file metadata through the background lane (FW4)', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const instrumentedFile = (name: string): FileSystemFileHandle =>
      ({
        kind: 'file',
        name,
        async getFile() {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await Promise.resolve();
          inFlight--;
          return new File(['x'], name, { lastModified: 1 });
        },
      }) as unknown as FileSystemFileHandle;

    const { service } = await createWebAccessService({
      beforeConfigure: async ({ provider, handle }) => {
        for (let index = 0; index < 40; index++) {
          // oxlint-disable-next-line no-await-in-loop -- Fixture writes are sequential for determinism.
          await provider.writeFile(`${alphaPhysicalRoot}/file-${index}.ts`, 'x');
        }
        const alpha = await handle.getDirectoryHandle('alpha-project');
        const entries = alpha.entries.bind(alpha);
        vi.spyOn(alpha, 'entries').mockImplementation(async function* () {
          for await (const [name, child] of entries()) {
            yield child.kind === 'file' ? [name, instrumentedFile(name) as unknown as typeof child] : [name, child];
          }
        });
      },
    });
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);

    /* A snapshot poll is background work: the lane admits four of its browser calls at once, where sixteen ran before. */
    expect(maxInFlight).toBe(backgroundIoConcurrency);
  });

  it('retains one observer and provider across wrappers for the same directory entry', async () => {
    const { service, handle, workspaceId } = await createWebAccessService({ native: true });
    const observer = TestFileSystemObserver.instances[0]!;

    await service.configureProjectRoots(
      webAccessConfiguration(handle.clone() as unknown as FileSystemDirectoryHandle, workspaceId),
    );

    expect(TestFileSystemObserver.instances).toHaveLength(1);
    expect(observer.disconnect).not.toHaveBeenCalled();
    await expect(service.readFile(`/projects/${alphaProjectId}/main.ts`, 'utf8')).resolves.toBe('before');
  });

  it('replaces both provider and observer when a workspace id points at a different directory entry', async () => {
    const { service, workspaceId } = await createWebAccessService({ native: true });
    const observer = TestFileSystemObserver.instances[0]!;
    const replacementHandle = createMockRootHandle();
    const replacementProvider = new FileSystemAccessProvider(replacementHandle as unknown as FileSystemDirectoryHandle);
    await replacementProvider.writeFile(`${alphaPhysicalRoot}/main.ts`, 'replacement');
    await replacementProvider.writeFile(`${betaPhysicalRoot}/main.ts`, 'replacement beta');

    await service.configureProjectRoots(
      webAccessConfiguration(replacementHandle as unknown as FileSystemDirectoryHandle, workspaceId),
    );
    await service.pollExternalChanges();

    expect(observer.disconnect).toHaveBeenCalledOnce();
    expect(TestFileSystemObserver.instances).toHaveLength(2);
    await expect(service.readFile(`/projects/${alphaProjectId}/main.ts`, 'utf8')).resolves.toBe('replacement');
    const events: WatchEvent[] = [];
    service.watch({ paths: ['/'], recursive: true }, (event) => events.push(event));
    observer.callback([
      {
        type: 'modified',
        changedHandle: fileHandle('main.ts'),
        relativePathComponents: ['alpha-project', 'main.ts'],
      },
    ]);
    await service.pollExternalChanges();
    expect(events).toEqual([]);
  });

  it('reconnects conservatively when directory-entry identity cannot be checked', async () => {
    const { service, handle, workspaceId } = await createWebAccessService({ native: true });
    const observer = TestFileSystemObserver.instances[0]!;
    vi.spyOn(handle, 'isSameEntry').mockRejectedValueOnce(new DOMException('revoked', 'NotAllowedError'));

    await service.configureProjectRoots(
      webAccessConfiguration(handle.clone() as unknown as FileSystemDirectoryHandle, workspaceId),
    );
    await service.pollExternalChanges();

    expect(observer.disconnect).toHaveBeenCalledOnce();
    expect(TestFileSystemObserver.instances).toHaveLength(2);
    await expect(service.readFile(`/projects/${alphaProjectId}/main.ts`, 'utf8')).resolves.toBe('before');
  });

  it('reconciles an edit made while native observation is being installed', async () => {
    const events: WatchEvent[] = [];
    TestFileSystemObserver.observeHook = async () => undefined;

    await createWebAccessService({
      native: true,
      beforeConfigure: ({ service, provider }) => {
        service.watch({ paths: [`/projects/${alphaProjectId}`], recursive: true }, (event) => events.push(event));
        TestFileSystemObserver.observeHook = async () => {
          await provider.writeFile(`${alphaPhysicalRoot}/main.ts`, 'changed during observer setup');
        };
      },
    });

    expect(events.length).toBeGreaterThan(0);
    expect(events.every(({ type }) => type === 'reset')).toBe(true);
  });

  it('ignores a callback queued by an observer whose setup then rejects', async () => {
    const events: WatchEvent[] = [];
    let refresh: ReturnType<typeof vi.spyOn>;
    const { service } = await createWebAccessService({
      native: true,
      beforeConfigure: ({ service, provider }) => {
        refresh = vi.spyOn(provider, 'refresh');
        service.watch({ paths: ['/'], recursive: true }, (event) => events.push(event));
        TestFileSystemObserver.observeHook = () => {
          TestFileSystemObserver.instances[0]!.callback([
            {
              type: 'modified',
              changedHandle: fileHandle('main.ts'),
              relativePathComponents: ['alpha-project', 'main.ts'],
            },
          ]);
          throw new DOMException('observer rejected', 'NotAllowedError');
        };
      },
    });

    await service.pollExternalChanges();
    expect(refresh).not.toHaveBeenCalled();
    events.length = 0;
    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'modified',
        changedHandle: fileHandle('main.ts'),
        relativePathComponents: ['alpha-project', 'main.ts'],
      },
    ]);
    await service.pollExternalChanges();
    expect(events).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
  });

  /* Branded ids ID5 (B3): the bridge passes an entry whose workspace id does not read as it was sent; the authority
   * skips it by name, and the other entries still mount. */
  it('skips a webaccess project route whose workspace id does not parse, by name', async () => {
    const { service, handle, workspaceId } = await createWebAccessService();
    const configuration = webAccessConfiguration(handle as unknown as FileSystemDirectoryHandle, workspaceId);
    const [alpha, beta] = configuration.projects;
    const loose = { ...alpha, workspaceId: 'wsp_loose' } as unknown as ProjectRootConfiguration['projects'][number];

    const result = await service.configureProjectRoots({ ...configuration, projects: [loose, beta!] });

    expect(result.skipped).toEqual([{ kind: 'project', reason: 'invalid-workspace-id', projectId: alphaProjectId }]);
    await expect(service.readFile(`/projects/${betaProjectId}/main.ts`, 'utf8')).resolves.toBe('beta');
  });

  it('refuses a webaccess project route without its canonical discovery root', async () => {
    vi.stubGlobal('FileSystemObserver', TestFileSystemObserver);
    const { service, workspaceId } = await createWebAccessService({ native: true });

    const result = await service.configureProjectRoots({
      projects: [
        {
          backend: 'webaccess',
          workspaceId,
          ...migratedRouteKeys(alphaProjectId),
          providerBasePath: alphaPhysicalRoot,
        },
      ],
      roots: [],
    });

    /* Skipped (blueprint B3): a route with no root never mounts on a cached handle. */
    expect(result.skipped).toEqual([{ kind: 'project', reason: 'root-unavailable', projectId: alphaProjectId }]);
    await expect(service.exists(`/projects/${alphaProjectId}`)).rejects.toMatchObject({
      name: 'UnboundProjectRouteError',
    });
  });

  it('delivers a native out-of-band file edit to only the matching rooted watch', async () => {
    const { service, provider } = await createWebAccessService({ native: true });
    const refresh = vi.spyOn(provider, 'refresh');
    const alphaEvents: WatchEvent[] = [];
    const betaEvents: WatchEvent[] = [];
    const stopAlpha = service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: ['main.ts'] }, (event) => alphaEvents.push(event));
    const stopBeta = service
      .createRootedFileSystem(`/projects/${betaProjectId}`)
      .watch({ paths: ['main.ts'] }, (event) => betaEvents.push(event));

    await provider.writeFile(`${alphaPhysicalRoot}/main.ts`, 'after');
    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'modified',
        changedHandle: fileHandle('main.ts'),
        relativePathComponents: ['alpha-project', 'main.ts'],
      },
    ]);

    await vi.waitFor(() => {
      expect(alphaEvents).toContainEqual({ type: 'change', path: 'main.ts' });
    });
    expect(refresh).toHaveBeenCalledOnce();
    await expect(service.readFile(`/projects/${alphaProjectId}/main.ts`, 'utf8')).resolves.toBe('after');
    expect(betaEvents).toEqual([]);
    stopAlpha();
    stopBeta();
  });

  it('publishes a correlated native move as the precise events of its two endpoints, never a root summary', async () => {
    const { service, provider, eventBus } = await createWebAccessService({ native: true });
    const busEvents: unknown[] = [];
    eventBus.subscribe((event) => busEvents.push(event));
    const events: WatchEvent[] = [];
    const stop = service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => events.push(event));

    await provider.rename(`${alphaPhysicalRoot}/main.ts`, `${alphaPhysicalRoot}/renamed.ts`);
    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'moved',
        changedHandle: fileHandle('renamed.ts'),
        relativePathComponents: ['alpha-project', 'renamed.ts'],
        relativePathMovedFrom: ['alpha-project', 'main.ts'],
      },
    ]);

    await vi.waitFor(() => {
      expect(events).toContainEqual({ type: 'change', path: 'renamed.ts' });
    });
    expect(events).toContainEqual({ type: 'delete', path: 'main.ts' });
    expect(events).not.toContainEqual({ type: 'reset' });
    expect(busEvents).toEqual([
      { type: 'fileDeleted', path: `/projects/${alphaProjectId}/main.ts`, backend: 'webaccess' },
      { type: 'fileWritten', path: `/projects/${alphaProjectId}/renamed.ts`, backend: 'webaccess' },
    ]);
    stop();
  });

  /* The live trace: a checked write stages its bytes under the storage root's `.tau/staging` and moves them into
   * place. The staging path is outside every mount, so the move is a write of its destination alone. */
  it('publishes a move from outside every mount as a write of its destination alone', async () => {
    const { service, eventBus } = await createWebAccessService({ native: true });
    const busEvents: unknown[] = [];
    eventBus.subscribe((event) => busEvents.push(event));
    const events: WatchEvent[] = [];
    const stop = service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => events.push(event));
    const staged = crypto.randomUUID();

    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'moved',
        changedHandle: fileHandle('v-2c414c15.json'),
        relativePathComponents: ['alpha-project', '.tau', 'workbench', 'views', 'v-2c414c15.json'],
        relativePathMovedFrom: ['.tau', 'staging', staged, staged],
      },
    ]);

    await vi.waitFor(() => {
      expect(busEvents).toHaveLength(1);
    });
    expect(busEvents).toEqual([
      {
        type: 'fileWritten',
        path: `/projects/${alphaProjectId}/.tau/workbench/views/v-2c414c15.json`,
        backend: 'webaccess',
      },
    ]);
    expect(events).not.toContainEqual({ type: 'reset' });
    stop();
  });

  /* A directory carries a subtree: its two ends are summarized, so a filtered recursive watch re-reads it and a file
   * tree lists the arrival afresh, rather than taking a `directoryCreated` that reads as an empty directory. */
  it('resummarizes the parents of a moved directory, so a filtered recursive watch re-reads it', async () => {
    const { service, provider, eventBus } = await createWebAccessService({ native: true });
    const busEvents: Array<Readonly<{ type: string; path?: string }>> = [];
    eventBus.subscribe((event) => busEvents.push(event));
    const events: WatchEvent[] = [];
    const stop = service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true, includes: ['**/*.ts'] }, (event) => events.push(event));

    await provider.writeFile(`${alphaPhysicalRoot}/src/lib/a.ts`, 'a');
    await provider.rename(`${alphaPhysicalRoot}/src/lib`, `${alphaPhysicalRoot}/src/renamed`);
    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'moved',
        changedHandle: directoryHandle('renamed'),
        relativePathComponents: ['alpha-project', 'src', 'renamed'],
        relativePathMovedFrom: ['alpha-project', 'src', 'lib'],
      },
    ]);

    await vi.waitFor(() => {
      expect(events).toContainEqual({ type: 'reset' });
    });
    expect(busEvents.filter(({ type }) => type === 'directoryCreated' || type === 'directoryDeleted')).toEqual([]);
    expect(busEvents.filter(({ type }) => type === 'directoryChanged').map(({ path }) => path)).toEqual([
      `/projects/${alphaProjectId}/src`,
    ]);
    stop();
  });

  it('publishes no Chromium swap file a move lands on', async () => {
    const { eventBus } = await createWebAccessService({ native: true });
    const busEvents: Array<Readonly<{ type: string; path?: string }>> = [];
    eventBus.subscribe((event) => busEvents.push(event));

    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'moved',
        changedHandle: fileHandle('main.ts.crswap'),
        relativePathComponents: ['alpha-project', 'main.ts.crswap'],
        relativePathMovedFrom: ['alpha-project', 'main.ts'],
      },
    ]);

    await vi.waitFor(() => {
      expect(busEvents.length).toBeGreaterThan(0);
    });
    expect(busEvents.filter(({ path }) => path?.endsWith('.crswap') === true)).toEqual([]);
  });

  it('still resummarizes a native move whose previous path the observer did not report', async () => {
    const { service, eventBus } = await createWebAccessService({ native: true });
    const summaries: string[] = [];
    eventBus.subscribe((event) => {
      if (event.type === 'directoryChanged') {
        summaries.push(event.path);
      }
    });
    const events: WatchEvent[] = [];
    const stop = service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => events.push(event));

    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'moved',
        changedHandle: fileHandle('renamed.ts'),
        relativePathComponents: ['alpha-project', 'renamed.ts'],
      },
    ]);

    await vi.waitFor(() => {
      expect(events).toEqual([{ type: 'reset' }]);
    });
    expect(summaries).toContain(`/projects/${alphaProjectId}`);
    stop();
  });

  it('applies each native fact once however often its roots are configured again', async () => {
    const { service, eventBus, handle, workspaceId } = await createWebAccessService({ native: true });
    const configuration = webAccessConfiguration(handle as unknown as FileSystemDirectoryHandle, workspaceId);
    await service.configureProjectRoots(configuration);
    await service.configureProjectRoots(configuration);
    await service.pollExternalChanges();
    const busEvents: unknown[] = [];
    eventBus.subscribe((event) => busEvents.push(event));

    const live = TestFileSystemObserver.instances.filter(({ disconnect }) => disconnect.mock.calls.length === 0);
    expect(live).toHaveLength(1);
    expect(live[0]!.observe).toHaveBeenCalledOnce();
    live[0]!.callback([
      {
        type: 'modified',
        changedHandle: fileHandle('main.ts'),
        relativePathComponents: ['alpha-project', 'main.ts'],
      },
    ]);

    await vi.waitFor(() => {
      expect(busEvents).toHaveLength(1);
    });
    await service.pollExternalChanges();
    expect(busEvents).toEqual([
      { type: 'fileWritten', path: `/projects/${alphaProjectId}/main.ts`, backend: 'webaccess' },
    ]);
  });

  it('publishes project discovery when a manifest moves away from its old path', async () => {
    const { provider, eventBus } = await createWebAccessService({ native: true });
    const events: unknown[] = [];
    eventBus.subscribe((event) => events.push(event));
    await provider.writeFile(`${alphaPhysicalRoot}/tau.json`, '{}');
    await provider.rename(`${alphaPhysicalRoot}/tau.json`, `${alphaPhysicalRoot}/tau.json.bak`);

    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'moved',
        changedHandle: fileHandle('tau.json.bak'),
        relativePathComponents: ['alpha-project', 'tau.json.bak'],
        relativePathMovedFrom: ['alpha-project', 'tau.json'],
      },
    ]);

    await vi.waitFor(() => {
      expect(events).toContainEqual({ type: 'directoryChanged', path: '/', backend: 'webaccess' });
    });
  });

  it('should republish discovery for generated identity changes in a mounted project', async () => {
    const { provider, eventBus } = await createWebAccessService({ native: true });
    const events: unknown[] = [];
    eventBus.subscribe((event) => events.push(event));
    await provider.writeFile(`${alphaPhysicalRoot}/.tau/project.json`, '{}');
    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'modified',
        changedHandle: fileHandle('project.json'),
        relativePathComponents: ['alpha-project', '.tau', 'project.json'],
      },
    ]);
    await vi.waitFor(() => {
      expect(events).toContainEqual({ type: 'directoryChanged', path: '/', backend: 'webaccess' });
    });
  });

  it('should poll generated identity in an unmounted discovery directory', async () => {
    const { service, provider, eventBus } = await createWebAccessService({
      beforeConfigure: async ({ provider }) => {
        await provider.writeFile('discovery-only/tau.json', '{}');
        await provider.writeFile('discovery-only/.tau/project.json', 'before');
      },
    });
    const events: unknown[] = [];
    eventBus.subscribe((event) => events.push(event));
    await service.pollExternalChanges();
    events.length = 0;
    await provider.writeFile('discovery-only/.tau/project.json', 'changed identity');
    await service.pollExternalChanges();
    expect(events).toContainEqual({ type: 'directoryChanged', path: '/', backend: 'webaccess' });
  });

  it('keeps workspace app-state writes out of project discovery', async () => {
    const { service, eventBus } = await createWebAccessService({ native: true });
    const events: unknown[] = [];
    const rootedEvents: WatchEvent[] = [];
    eventBus.subscribe((event) => events.push(event));
    const stop = service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => rootedEvents.push(event));

    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'modified',
        changedHandle: fileHandle('transcript.json'),
        relativePathComponents: ['.tau', 'transcripts', 'transcript.json'],
      },
    ]);
    await service.pollExternalChanges();

    expect(events).toEqual([]);
    expect(rootedEvents).toEqual([]);
    stop();
  });

  it('publishes discovery for a manifest appearing in a new root child', async () => {
    const { provider, eventBus } = await createWebAccessService({ native: true });
    const events: unknown[] = [];
    eventBus.subscribe((event) => events.push(event));
    await provider.writeFile('gamma-project/tau.json', '{}');

    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'appeared',
        changedHandle: fileHandle('tau.json'),
        relativePathComponents: ['gamma-project', 'tau.json'],
      },
    ]);

    await vi.waitFor(() => {
      expect(events).toContainEqual({ type: 'directoryChanged', path: '/', backend: 'webaccess' });
    });
  });

  it('does not fan an own-write swap-commit echo out as global project discovery', async () => {
    const { service, eventBus } = await createWebAccessService({ native: true });
    const rootedEvents: WatchEvent[] = [];
    const globalPaths: string[] = [];
    eventBus.subscribe((event) => {
      if ('path' in event) {
        globalPaths.push(event.path);
      }
    });
    const stop = service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => rootedEvents.push(event));

    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'moved',
        changedHandle: fileHandle('main.ts'),
        relativePathComponents: ['alpha-project', 'main.ts'],
        relativePathMovedFrom: ['alpha-project', 'main.ts.crswap'],
      },
    ]);

    await vi.waitFor(() => {
      expect(rootedEvents).toEqual([{ type: 'change', path: 'main.ts' }]);
    });
    expect(globalPaths).toEqual([`/projects/${alphaProjectId}/main.ts`]);
    stop();
  });

  it('disconnects removed roots and ignores callbacks from their old observer', async () => {
    const { service } = await createWebAccessService({ native: true });
    const observer = TestFileSystemObserver.instances[0]!;
    const events: WatchEvent[] = [];
    service.watch({ paths: ['/'], recursive: true }, (event) => events.push(event));

    await service.configureProjectRoots({ projects: [], roots: [] });
    expect(observer.disconnect).toHaveBeenCalledOnce();
    events.length = 0;
    observer.callback([
      {
        type: 'modified',
        changedHandle: fileHandle('main.ts'),
        relativePathComponents: ['alpha-project', 'main.ts'],
      },
    ]);
    await Promise.resolve();
    expect(events).toEqual([]);
  });

  it('turns observer errors into resets and resumes through the polling fallback', async () => {
    const { service, provider, eventBus } = await createWebAccessService({ native: true });
    const refresh = vi.spyOn(provider, 'refresh');
    let refreshCountAtFirstFact = 0;
    let sawFirstFact = false;
    eventBus.subscribe(() => {
      if (!sawFirstFact) {
        sawFirstFact = true;
        refreshCountAtFirstFact = refresh.mock.calls.length;
      }
    });
    const observer = TestFileSystemObserver.instances[0]!;
    const events: WatchEvent[] = [];
    service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => events.push(event));
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    events.length = 0;
    refresh.mockClear();

    observer.callback([
      {
        type: 'errored',
        relativePathComponents: [],
      },
    ]);
    await vi.waitFor(() => {
      expect(events).toEqual([{ type: 'reset' }]);
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(refreshCountAtFirstFact).toBe(1);
    expect(observer.disconnect).toHaveBeenCalledOnce();

    events.length = 0;
    await provider.writeFile(`${alphaPhysicalRoot}/after-error.ts`, 'new');
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    expect(events).toEqual([{ type: 'reset' }]);
  });

  it('refreshes the provider before publishing a native-active first polling baseline', async () => {
    const { service, provider, eventBus } = await createWebAccessService({ native: true, awaitBootstrap: false });
    const refresh = vi.spyOn(provider, 'refresh');
    let refreshCountAtFirstFact = 0;
    eventBus.subscribe(() => {
      if (refreshCountAtFirstFact === 0) {
        refreshCountAtFirstFact = refresh.mock.calls.length;
      }
    });

    await service.pollExternalChanges();

    expect(refresh).toHaveBeenCalledOnce();
    expect(refreshCountAtFirstFact).toBe(1);
  });

  it('uses the safety poll to recover a silently missed native record', async () => {
    const { service, provider, eventBus } = await createWebAccessService({ native: true });
    const events: WatchEvent[] = [];
    const bridgeEvents: Array<{ event: unknown; globallyVisible: boolean }> = [];
    eventBus.subscribe((event) => bridgeEvents.push({ event, globallyVisible: isEventGloballyVisible(event) }));
    service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => events.push(event));
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    events.length = 0;
    bridgeEvents.length = 0;

    await provider.writeFile(`${alphaPhysicalRoot}/main.ts`, 'missed native change');
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);

    expect(events).toEqual([{ type: 'reset' }]);
    expect(bridgeEvents).toContainEqual({
      event: { type: 'directoryChanged', path: `/projects/${alphaProjectId}`, backend: 'webaccess' },
      globallyVisible: true,
    });
  });

  it('limits a rooted safety poll to that routed project', async () => {
    const { service, provider } = await createWebAccessService({ awaitBootstrap: false });
    const alphaEvents: WatchEvent[] = [];
    const betaEvents: WatchEvent[] = [];
    service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => alphaEvents.push(event));
    service
      .createRootedFileSystem(`/projects/${betaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => betaEvents.push(event));
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    await service.pollExternalChanges(`/projects/${betaProjectId}`);

    await provider.writeFile(`${betaPhysicalRoot}/main.ts`, 'changed without native delivery');
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    expect(alphaEvents).toEqual([]);
    expect(betaEvents).toEqual([]);

    await service.pollExternalChanges(`/projects/${betaProjectId}`);
    expect(alphaEvents).toEqual([]);
    expect(betaEvents).toEqual([{ type: 'reset' }]);
  });

  it('retries the same changed snapshot when provider refresh fails', async () => {
    const { service, provider } = await createWebAccessService({ native: true });
    const events: WatchEvent[] = [];
    service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => events.push(event));
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    events.length = 0;
    vi.spyOn(provider, 'refresh').mockRejectedValueOnce(new Error('refresh failed'));
    await provider.writeFile(`${alphaPhysicalRoot}/main.ts`, 'retry after refresh failure');

    await expect(service.pollExternalChanges(`/projects/${alphaProjectId}`)).rejects.toThrow('refresh failed');
    expect(events).toEqual([]);
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    expect(events).toEqual([{ type: 'reset' }]);
  });

  it('reconciles unknown records immediately and advances the polling baseline', async () => {
    const { service, provider } = await createWebAccessService({ native: true });
    const events: WatchEvent[] = [];
    service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => events.push(event));
    await provider.writeFile(`${alphaPhysicalRoot}/main.ts`, 'unknown record changed bytes');

    TestFileSystemObserver.instances[0]!.callback([{ type: 'unknown', relativePathComponents: ['alpha-project'] }]);
    await vi.waitFor(() => {
      expect(events).toEqual([{ type: 'reset' }]);
    });
    events.length = 0;
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    expect(events).toEqual([]);
  });

  it('keeps unchanged native-active safety polls silent', async () => {
    const { service } = await createWebAccessService({ native: true });
    const events: WatchEvent[] = [];
    service.watch({ paths: ['/'], recursive: true }, (event) => events.push(event));

    await service.pollExternalChanges();

    expect(events).toEqual([]);
  });

  it('suppresses Chromium swap-only native and polling facts without hiding near misses', async () => {
    const { service, provider } = await createWebAccessService({ native: true });
    const refresh = vi.spyOn(provider, 'refresh');
    const events: WatchEvent[] = [];
    service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => events.push(event));
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    events.length = 0;
    refresh.mockClear();

    await provider.writeFile(`${alphaPhysicalRoot}/main.ts.1.crswap`, 'transient');
    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'appeared',
        changedHandle: fileHandle('main.ts.1.crswap'),
        relativePathComponents: ['alpha-project', 'main.ts.1.crswap'],
      },
    ]);
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    expect(events).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();

    await provider.writeFile(`${alphaPhysicalRoot}/notes.crswap.txt`, 'user data');
    await service.pollExternalChanges(`/projects/${alphaProjectId}`);
    expect(events).toEqual([{ type: 'reset' }]);
  });

  it('publishes a native swap commit as a write of the committed file alone', async () => {
    const { service } = await createWebAccessService({ native: true });
    const events: WatchEvent[] = [];
    service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => events.push(event));

    TestFileSystemObserver.instances[0]!.callback([
      {
        type: 'moved',
        changedHandle: fileHandle('main.ts'),
        relativePathComponents: ['alpha-project', 'main.ts'],
        relativePathMovedFrom: ['alpha-project', 'main.ts.crswap'],
      },
    ]);

    await vi.waitFor(() => {
      expect(events).toEqual([{ type: 'change', path: 'main.ts' }]);
    });
  });

  it('polls all configured project roots, detects a new project, and stays silent when unchanged', async () => {
    const { service, provider } = await createWebAccessService();
    const globalEvents: WatchEvent[] = [];
    const alphaEvents: WatchEvent[] = [];
    service.watch({ paths: ['/'], recursive: true }, (event) => globalEvents.push(event));
    service
      .createRootedFileSystem(`/projects/${alphaProjectId}`)
      .watch({ paths: [''], recursive: true }, (event) => alphaEvents.push(event));

    await service.pollExternalChanges();
    expect(globalEvents).toEqual([]);
    await provider.writeFile('dropped-project/tau.json', '{}');
    /* Past the racy window, so the write is settled when the poll captures it: a row inside the window is reported
     * changed again by the next poll (discovery index A3), which `the racy guard` tests cover. */
    const settledAt = Date.now() + racyTimestampMilliseconds + 1000;
    vi.spyOn(Date, 'now').mockReturnValue(settledAt);
    await service.pollExternalChanges();

    expect(globalEvents).toEqual([{ type: 'reset' }, { type: 'reset' }, { type: 'reset' }]);
    expect(alphaEvents).toEqual([{ type: 'reset' }]);
    const manifests = await service.listProjectManifests();
    const droppedProject = manifests.entries.find(({ locator }) => locator.relativeDirectory === 'dropped-project');
    expect(droppedProject?.status).toBe('invalid');
    await service.pollExternalChanges();
    expect(globalEvents).toHaveLength(3);
    expect(alphaEvents).toHaveLength(1);
  });
});

/**
 * Observation is chosen by declared capability, never by backend name (charter D13).
 *
 * Both roots here are backends the authority never observed before this package:
 * one provider declares `observe()`, its sibling does not. Nothing about the
 * scope, the route or the storage-root key differs.
 */
describe('WorkspaceFileService observation by declared capability', () => {
  const alphaRoute = `/projects/${alphaProjectId}`;
  const betaRoute = `/projects/${betaProjectId}`;

  const createCapabilityService = async (
    armed = true,
  ): Promise<{
    service: WorkspaceFileService;
    deliver: (facts: readonly ExternalChangeFact[]) => void;
    recover: (facts: readonly ExternalChangeFact[]) => void;
  }> => {
    const fixtures = new ProviderRegistry();
    const observing = await fixtures.getProvider({ backend: 'memory', storageRootKey: 'memory:pin-observing' });
    const silent = await fixtures.getProvider({ backend: 'memory', storageRootKey: 'memory:pin-silent' });
    const rootProvider = await fixtures.getProvider({ backend: 'memory', storageRootKey: 'memory:pin-root' });
    await observing.writeFile(`${alphaPhysicalRoot}/main.ts`, 'before');
    await silent.writeFile(`${betaPhysicalRoot}/main.ts`, 'beta');

    let listener: ((facts: readonly ExternalChangeFact[]) => void) | undefined;
    let recovery: ((facts: readonly ExternalChangeFact[]) => void) | undefined;
    Object.assign(observing, {
      observe: async (facts: (delivered: readonly ExternalChangeFact[]) => void) => {
        listener = facts;
        return () => {
          listener = undefined;
        };
      },
    });
    /* Reports its recovery's changes; unarmed, it cannot observe itself (OPFS without FileSystemObserver). */
    Object.assign(observing, {
      ...(armed ? {} : { observe: async () => undefined }),
      observeRecovery: (facts: (delivered: readonly ExternalChangeFact[]) => void) => {
        recovery = facts;
        return () => {
          recovery = undefined;
        };
      },
    });

    const providerRegistry = new ProviderRegistry();
    vi.spyOn(providerRegistry, 'getProvider').mockImplementation(async (scope) =>
      scope.backend === 'indexeddb' ? observing : silent,
    );
    const mountTable = new MountTable();
    mountTable.mount('/', rootProvider, {
      class: 'authored',
      backend: 'memory',
      storageRootKey: 'memory:pin-root',
    });
    const service = new WorkspaceFileService({
      providerRegistry,
      resourceQueue: new ResourceQueue(),
      eventBus: new ChangeEventBus(),
      mountTable,
    });
    activeServices.push(service);
    await service.configureProjectRoots({
      projects: [
        { backend: 'indexeddb', ...migratedRouteKeys(alphaProjectId), providerBasePath: alphaPhysicalRoot },
        { backend: 'opfs', ...migratedRouteKeys(betaProjectId), providerBasePath: betaPhysicalRoot },
      ],
      roots: [{ backend: 'indexeddb' }, { backend: 'opfs' }],
    });
    return {
      service,
      deliver: (facts) => {
        if (listener === undefined) {
          throw new Error('The provider declared observe() but the authority never armed it.');
        }
        listener(facts);
      },
      recover: (facts) => {
        if (recovery === undefined) {
          throw new Error('The provider declared observeRecovery() but the authority never subscribed.');
        }
        recovery(facts);
      },
    };
  };

  it("ingests a declared observer's facts and reports its root as natively observed", async () => {
    const { service, deliver } = await createCapabilityService();
    const events: WatchEvent[] = [];
    service.createRootedFileSystem(alphaRoute).watch({ paths: ['main.ts'] }, (event) => events.push(event));

    await expect.poll(async () => service.pollExternalChanges(alphaRoute)).toBe(true);
    deliver([{ kind: 'modified', path: `${alphaPhysicalRoot}/main.ts`, entry: 'file' }]);

    await vi.waitFor(() => {
      expect(events).toContainEqual({ type: 'change', path: 'main.ts' });
    });
  });

  it('ingests a replace the provider’s recovery completed, though the provider cannot observe itself (E1a-R3)', async () => {
    const { service, recover } = await createCapabilityService(false);
    const events: WatchEvent[] = [];
    service.createRootedFileSystem(alphaRoute).watch({ paths: ['main.ts'] }, (event) => events.push(event));

    await vi.waitFor(() => {
      recover([{ kind: 'modified', path: `${alphaPhysicalRoot}/main.ts`, entry: 'file' }]);
      expect(events).toContainEqual({ type: 'change', path: 'main.ts' });
    });
  });

  it('leaves a provider without the capability to the polling fallback', async () => {
    const { service } = await createCapabilityService();

    await expect(service.pollExternalChanges(betaRoute)).resolves.toBe(false);
  });
});
