/**
 * Desktop node backend: the directory-picker capability and the node-backed
 * Home root the file-manager worker mounts.
 *
 * The bridge is stubbed on `globalThis` the way the preload installs it, and
 * `@taucad/ui-core/lib/build-target` is mocked to the variant the desktop build
 * resolves by its `tau-desktop` condition.
 */

// oxlint-disable-next-line import/no-unassigned-import -- side-effect import polyfills IndexedDB for tests
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as HandleStore from '#filesystem/handle-store.js';
import type * as BrowserConstants from '#constants/browser.constants.js';
import { fileManagerWorkerName, homeBackendFromWorkerName } from '#machines/file-manager-worker-name.js';
import { exampleId } from '@taucad/ids/testing';
import { projectIdSchema } from '@taucad/project-core/project-id';

/** The build target the modules under test resolve; each case sets it before loading them. */
const buildTarget = vi.hoisted(() => ({ desktop: false }));
vi.mock('@taucad/ui-core/lib/build-target', () => ({
  get isDesktopTarget() {
    return buildTarget.desktop;
  },
}));

const homeRoot = '/Users/tester/Library/Application Support/Tau/home';

const grantedPaths = new Set<string>();

const selectDirectory = vi.fn(async () => '/Users/tester/Projects');

const installDesktopBridge = (): void => {
  buildTarget.desktop = true;
  vi.stubGlobal('tau', {
    nodeFs: { homeRoot, connect: async () => new MessageChannel().port1 },
    dialog: { selectDirectory },
    directories: {
      list: async () => [...grantedPaths],
      onChange: () => () => undefined,
    },
  });
};

/** Fresh module graph per case: the target flag is read once at module scope. */
const loadModules = async (): Promise<{
  handleStore: typeof HandleStore;
  browserConstants: typeof BrowserConstants;
}> => {
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  return {
    handleStore: await import('#filesystem/handle-store.js'),
    browserConstants: await import('#constants/browser.constants.js'),
  };
};

beforeEach(() => {
  selectDirectory.mockClear();
  grantedPaths.clear();
  grantedPaths.add('/Users/tester/Projects/Workshop');
});

afterEach(() => {
  vi.unstubAllGlobals();
  buildTarget.desktop = false;
  vi.resetModules();
});

describe('desktop node Home', () => {
  it('pins Home to the node engine on the desktop build', async () => {
    installDesktopBridge();
    const { handleStore } = await loadModules();

    await expect(handleStore.getHomeStorageBackend()).resolves.toBe('node');
  });

  it('leaves Home on a browser engine off the desktop build', async () => {
    vi.resetModules();
    // The OPFS probe needs a Storage Manager jsdom does not have; the branch
    // under test is the one before it.
    vi.doMock('#filesystem/home-opfs-probe.js', () => ({ probeHomeOpfs: async () => false }));
    const { handleStore } = await loadModules();

    await expect(handleStore.getHomeStorageBackend()).resolves.toBe('indexeddb');
    vi.doUnmock('#filesystem/home-opfs-probe.js');
  });

  it('publishes the node Home root with its absolute host path', async () => {
    installDesktopBridge();
    const { handleStore } = await loadModules();

    const { roots } = await handleStore.getProjectRootConfigs();

    expect(roots).toContainEqual({ backend: 'node', path: homeRoot });
  });

  it('resolves a persisted node project row against the ambient Home root', async () => {
    installDesktopBridge();
    const { handleStore } = await loadModules();
    const projectId = 'proj_aaaaaaaaaaaaaaaaaaaaa';
    await handleStore.setProjectFileSystemConfig({
      projectId: exampleId(projectIdSchema, projectId),
      backend: 'node',
      providerBasePath: 'alpha',
    });

    const { projects } = await handleStore.getProjectRootConfigs();

    /* Every route's id is its project id's migrated key until working copies are minted (project identity W2). */
    expect(projects).toContainEqual({
      routeId: projectId,
      projectId,
      backend: 'node',
      providerBasePath: 'alpha',
      path: homeRoot,
    });
  });

  it('keeps an explicit ambient Home path routable after reload', async () => {
    installDesktopBridge();
    const { handleStore } = await loadModules();
    const projectId = 'proj_ddddddddddddddddddddd';
    await handleStore.setProjectFileSystemConfig({
      projectId: exampleId(projectIdSchema, projectId),
      backend: 'node',
      path: homeRoot,
      providerBasePath: 'alpha',
    });

    const { projects } = await handleStore.getProjectRootConfigs();

    /* Every route's id is its project id's migrated key until working copies are minted (project identity W2). */
    expect(projects).toContainEqual({
      routeId: projectId,
      projectId,
      backend: 'node',
      providerBasePath: 'alpha',
      path: homeRoot,
    });
  });

  it('pins Home to node even when the preload bridge has not been installed yet', async () => {
    // Preload installs `window.tau` through `contextBridge`, but nothing about
    // Home's backend may depend on the bridge being there: ruling C1 says the
    // desktop data path is node-backed — the build target decides, not a probe.
    buildTarget.desktop = true;
    const { handleStore } = await loadModules();

    await expect(handleStore.getHomeStorageBackend()).resolves.toBe('node');
  });

  it('refuses to durably pin Home to a browser engine on the desktop build', async () => {
    buildTarget.desktop = true;
    const { handleStore } = await loadModules();

    await expect(handleStore.pinHomeStorageBackend('opfs')).rejects.toThrow(/desktop/i);
    await expect(handleStore.getHomeStorageBackend()).resolves.toBe('node');
  });

  it('carries the node engine to the worker through its name', () => {
    expect(homeBackendFromWorkerName(fileManagerWorkerName('node'))).toBe('node');
  });
});

describe('picked node workspaces', () => {
  const picked = '/Users/tester/Projects/Workshop';

  it('should stop discovery and project routing after revocation while retaining identity for reconnect', async () => {
    installDesktopBridge();
    const { handleStore } = await loadModules();
    const entry = await handleStore.createNodeWorkspace(picked);
    const config = {
      projectId: projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb'),
      backend: 'node',
      path: picked,
      providerBasePath: 'widget',
    } as const;
    await handleStore.setProjectFileSystemConfig(config);
    const connected = await handleStore.getProjectRootConfigs();
    expect(connected.projects).toContainEqual({ ...config, routeId: config.projectId });
    grantedPaths.delete(picked);
    expect(await handleStore.isNodeWorkspaceConnected(entry)).toBe(false);
    expect(await handleStore.getProjectRootConfigs()).toEqual({
      projects: [],
      roots: [{ backend: 'node', path: homeRoot }],
    });
    expect(await handleStore.getProjectFileSystemConfig(config.projectId)).toEqual({
      ...config,
      workingCopyId: config.projectId,
      origin: 'migrated',
    });
    expect(await handleStore.getWorkspaceMetadata(entry.workspaceId)).toMatchObject({ path: picked });
    grantedPaths.add(picked);
    expect(await handleStore.createNodeWorkspace(picked)).toMatchObject({
      workspaceId: entry.workspaceId,
      minted: false,
    });
    const reconnected = await handleStore.getProjectRootConfigs();
    expect(reconnected.projects).toContainEqual({ ...config, routeId: config.projectId });
  });

  it('records a picked folder by its absolute path and re-adopts it on a second pick', async () => {
    installDesktopBridge();
    const { handleStore } = await loadModules();

    const first = await handleStore.createNodeWorkspace(picked);
    expect(first).toMatchObject({ name: 'Workshop', slug: 'workshop', path: picked, minted: true });

    // A trailing separator is cosmetic; the path it names is the same folder.
    const second = await handleStore.createNodeWorkspace(`${picked}/`);
    expect(second).toMatchObject({ workspaceId: first.workspaceId, minted: false });

    const rows = await handleStore.listWorkspaces();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ workspaceId: first.workspaceId, path: picked });
    expect(handleStore.isNodeWorkspace(rows[0]!)).toBe(true);
  });

  it('publishes the picked root and routes its projects there, not at Home', async () => {
    installDesktopBridge();
    const { handleStore } = await loadModules();
    await handleStore.createNodeWorkspace(picked);
    const projectId = 'proj_bbbbbbbbbbbbbbbbbbbbb';
    await handleStore.setProjectFileSystemConfig({
      projectId: exampleId(projectIdSchema, projectId),
      backend: 'node',
      path: picked,
      providerBasePath: 'widget',
    });

    const { projects, roots } = await handleStore.getProjectRootConfigs();

    expect(roots).toEqual([
      { backend: 'node', path: homeRoot },
      { backend: 'node', path: picked },
    ]);
    expect(projects).toContainEqual({
      routeId: projectId,
      projectId,
      backend: 'node',
      path: picked,
      providerBasePath: 'widget',
    });
  });

  it('drops a node row naming a root that is no longer registered', async () => {
    installDesktopBridge();
    const { handleStore } = await loadModules();
    await handleStore.setProjectFileSystemConfig({
      projectId: projectIdSchema.parse('proj_ccccccccccccccccccccc'),
      backend: 'node',
      path: '/Volumes/Detached/Workshop',
      providerBasePath: 'widget',
    });

    const { projects } = await handleStore.getProjectRootConfigs();

    expect(projects).toEqual([]);
  });

  it('never probes a permission for a node workspace', async () => {
    installDesktopBridge();
    const { handleStore } = await loadModules();
    const created = await handleStore.createNodeWorkspace(picked);

    // No handle is retained, so the webaccess resolution path finds nothing —
    // node roots are admitted by their row, and reported by `getProjectRootConfigs`.
    await expect(handleStore.getWorkspace(created.workspaceId)).resolves.toBeUndefined();
    const { roots } = await handleStore.getProjectRootConfigs();
    expect(roots).toContainEqual({ backend: 'node', path: picked });
  });
});

describe('directory picker capability', () => {
  it('picks an absolute host path through the shell dialog on desktop', async () => {
    installDesktopBridge();
    const { browserConstants } = await loadModules();

    const picker = browserConstants.directoryPicker();

    expect(picker).toMatchObject({ available: true, backend: 'node' });
    await expect(picker.pick({ id: 'tau-workspace' })).resolves.toEqual({
      backend: 'node',
      path: '/Users/tester/Projects',
    });
    expect(selectDirectory).toHaveBeenCalledWith({ id: 'tau-workspace' });
  });

  it('reports no handle-producing picker on desktop, so handle-typed flows stay disabled', async () => {
    installDesktopBridge();
    const { browserConstants } = await loadModules();

    expect(browserConstants.webAccessDirectoryPicker()).toBeUndefined();
  });

  it('treats a cancelled dialog as no pick', async () => {
    installDesktopBridge();
    selectDirectory.mockResolvedValueOnce(undefined as unknown as string);
    const { browserConstants } = await loadModules();

    await expect(browserConstants.directoryPicker().pick()).resolves.toBeUndefined();
  });

  it('falls back to showDirectoryPicker on the web build', async () => {
    const handleLike = { name: 'Projects' };
    const handle = handleLike as unknown as FileSystemDirectoryHandle;
    const showDirectoryPicker = vi.fn(async () => handle);
    Object.defineProperty(globalThis.window, 'showDirectoryPicker', { configurable: true, value: showDirectoryPicker });
    const { browserConstants } = await loadModules();

    const picker = browserConstants.directoryPicker();

    expect(picker.backend).toBe('webaccess');
    await expect(picker.pick({ id: 'tau-workspace' })).resolves.toEqual({ backend: 'webaccess', handle });
    await expect(browserConstants.webAccessDirectoryPicker()?.pick()).resolves.toBe(handle);
  });
});
