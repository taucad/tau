/**
 * The desktop kernel preset: dependency injection only.
 *
 * No Electron runs here. The preload bridge is stubbed the way the shell
 * installs it and answers each port request with one leg of an in-process
 * `MessageChannel`, which is all `createElectronClientOptions` needs to build
 * the transport.
 */

// oxlint-disable-next-line import/no-unassigned-import -- side-effect import polyfills IndexedDB for tests
import 'fake-indexeddb/auto';
import { migratedWorkingCopyId, projectIdSchema } from '@taucad/project-core/project-id';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as DesktopKernelOptions from '#constants/desktop-kernel-options.js';
import type * as HandleStore from '@taucad/files-ui/filesystem/handle-store';

/** The build target `@taucad/*` libraries resolve; the app's own reads still follow `TAU_TARGET`. */
const buildTarget = vi.hoisted(() => ({ desktop: false }));
vi.mock('@taucad/ui-core/lib/build-target', () => ({
  get isDesktopTarget() {
    return buildTarget.desktop;
  },
}));

const homeRoot = '/Users/tester/Library/Application Support/Tau/home';
/* A migrated copy: its route key is its project id. */
const heldProjectId = projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa');
const projectId = migratedWorkingCopyId(heldProjectId);

const requestRuntimePort = vi.fn();
const releaseRuntimeHost = vi.fn();

/** The preload bridge `@taucad/runtime/electron/renderer` reads, plus its relay. */
const installRuntimeBridge = (): void => {
  const relayTag = { runtime: 'taucad:runtime-port', hostExit: 'taucad:runtime-host-exit' };
  requestRuntimePort.mockImplementation((requestId: string, context?: Record<string, string>) => {
    void context;
    const { port1 } = new MessageChannel();
    // Dispatched rather than posted: the renderer only accepts a relay whose
    // `source` is this window, and jsdom's `postMessage` leaves it null.
    globalThis.window.dispatchEvent(
      new MessageEvent('message', {
        data: { taucadRelay: relayTag.runtime, hostId: 'host_1', requestId },
        origin: globalThis.location.origin,
        source: globalThis.window,
        ports: [port1],
      }),
    );
  });
  vi.stubGlobal('taucad', { requestRuntimePort, releaseRuntimeHost, relayTag });
};

const requestServicesPort = vi.fn();

/**
 * The preload shell, optionally answering the services relay the way main does;
 * without `services` every services connect fails. A kernel must ask for none.
 */
const installDesktopBridge = (options: { services?: boolean } = {}): void => {
  vi.stubEnv('TAU_TARGET', 'desktop');
  buildTarget.desktop = true;
  const relayTag = 'tau:services-port';
  requestServicesPort.mockImplementation((requestId: string) => {
    if (!options.services) {
      throw new Error('services unavailable');
    }
    globalThis.window.dispatchEvent(
      new MessageEvent('message', {
        data: { taucadRelay: relayTag, requestId },
        origin: globalThis.location.origin,
        source: globalThis.window,
        ports: [new MessageChannel().port1],
      }),
    );
  });
  vi.stubGlobal('tau', {
    relayTag,
    requestServicesPort,
    nodeFs: { homeRoot, connect: async () => new MessageChannel().port1 },
    dialog: { selectDirectory: async () => undefined },
  });
};

/** Fresh module graph per case: the target flag is read once at module scope. */
const loadModules = async (): Promise<{
  desktop: typeof DesktopKernelOptions;
  handleStore: typeof HandleStore;
}> => {
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  return {
    desktop: await import('#constants/desktop-kernel-options.js'),
    handleStore: await import('@taucad/files-ui/filesystem/handle-store'),
  };
};

// Each case rebuilds the module graph from scratch (the target flag is read at
// module scope) and reaches the runtime's electron entry — well past the 5 s
// default while the whole app suite transforms in parallel.
const moduleGraphTimeout = 30_000;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  buildTarget.desktop = false;
  vi.resetModules();
  requestRuntimePort.mockReset();
  requestServicesPort.mockReset();
});

describe('desktopKernelOptions', () => {
  it(
    'forks the utility against the project directory under Home',
    async () => {
      installDesktopBridge();
      installRuntimeBridge();
      const { desktop, handleStore } = await loadModules();
      await handleStore.setProjectFileSystemConfig({
        projectId: heldProjectId,
        backend: 'node',
        providerBasePath: 'widget',
      });

      const factory = await desktop.desktopKernelOptions(projectId, undefined, 'off')();

      // Charter D3: the utility is forked with the caller's reuse mode, never a
      // preset literal — the desktop preset carries no default of its own.
      expect(requestRuntimePort).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
        computeMode: 'off',
        definition: 'default',
        projectRoot: `${homeRoot}/widget`,
      });
      // The utility owns the bytes (`fileSystem: 'host-local'`), so the renderer's
      // filesystem dep is deliberately unused.
      const options = factory({
        get fileSystem(): never {
          throw new Error('host-local runtime must not read the renderer filesystem');
        },
      });
      expect(options.transport).toBeDefined();
      expect(options.config).toBeDefined();
    },
    moduleGraphTimeout,
  );

  it(
    'should open no machines connection for a kernel, since the app holds the one machines facet (D6)',
    async () => {
      installDesktopBridge({ services: true });
      installRuntimeBridge();
      const { desktop, handleStore } = await loadModules();
      await handleStore.setProjectFileSystemConfig({
        projectId: heldProjectId,
        backend: 'node',
        providerBasePath: 'widget',
      });
      const fileSystem = {
        get fileSystem(): never {
          throw new Error('host-local runtime must not read the renderer filesystem');
        },
      };

      const options = (await desktop.desktopKernelOptions(projectId, undefined, 'off')())(fileSystem);

      expect(requestServicesPort).not.toHaveBeenCalled();
      expect(options.transport.materialize().machines).toEqual({ available: false, reason: 'unsupported' });
    },
    moduleGraphTimeout,
  );

  it(
    'forks against a picked folder when the project lives in one',
    async () => {
      installDesktopBridge();
      installRuntimeBridge();
      const { desktop, handleStore } = await loadModules();
      await handleStore.setProjectFileSystemConfig({
        projectId: heldProjectId,
        backend: 'node',
        path: '/Users/tester/Projects/Workshop',
        providerBasePath: 'widget',
      });

      await desktop.desktopKernelOptions(projectId, undefined, 'durable')();

      expect(requestRuntimePort).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
        computeMode: 'durable',
        definition: 'default',
        projectRoot: '/Users/tester/Projects/Workshop/widget',
      });
    },
    moduleGraphTimeout,
  );

  it(
    'refuses a project that is not on disk',
    async () => {
      installDesktopBridge();
      installRuntimeBridge();
      const { desktop, handleStore } = await loadModules();
      await handleStore.setProjectFileSystemConfig({
        projectId: heldProjectId,
        backend: 'opfs',
        providerBasePath: 'widget',
      });

      await expect(desktop.desktopKernelOptions(projectId, undefined, 'off')()).rejects.toThrow(/not on disk/);
      expect(requestRuntimePort).not.toHaveBeenCalled();
    },
    moduleGraphTimeout,
  );
});
