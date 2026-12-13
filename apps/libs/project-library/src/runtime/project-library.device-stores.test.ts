/**
 * What the app keeps by a working-copy key outside the worker (project identity W9): the route-keyed stores and evidence
 * queues it binds as `deviceStores`. Each of the three ways a key is let go reaches them through the library's one
 * release: a pass's drop of a copy observed gone, a permanent delete's commit, and a separation's release of the key a
 * migrated row leaves (OQ22).
 *
 * The storage steps that decide a key is let go are their own suites' subject; here each stands in, telling the library
 * the key it released, so these rows pin only the path from that word to `deviceStores.release`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { mock } from 'vitest-mock-extended';
import { flush } from '@taucad/xstate-testing/clock';
import { projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import { idPrefix } from '@taucad/ids';
import { examplePrefixedId } from '@taucad/ids/testing';
import { ProjectLibrary } from '#runtime/project-library.js';
import type { ProjectLibraryServices } from '#runtime/project-library.js';
import type { LibraryDiscoveryPorts } from '#machines/library-discovery.machine.js';
import type { ProjectLibraryRootFacade, ProjectLibraryWorker } from '#types/project-library-io.types.js';
import type { PendingProjectOperation } from '#types/pending-project-operation.types.js';
import { testRootFiles } from '#runtime/project-library.fixture.js';
import type * as LibraryDiscoveryMachine from '#machines/library-discovery.machine.js';
import type { ChatStorage } from '#types/chat-storage.types.js';

const keyOf = (letter: string): WorkingCopyId =>
  workingCopyIdSchema.parse(examplePrefixedId(idPrefix.workingCopy, letter));
const dropped = keyOf('dropped');
const deleted = keyOf('deleted');
const separated = keyOf('separated');
const successor = keyOf('successor');

/* The discovery ports the library built, so a row can apply a pass's writes as the machine would. */
const captured = vi.hoisted(() => ({ ports: undefined as unknown }));

vi.mock('#machines/library-discovery.machine.js', async (importOriginal) => {
  const original = await importOriginal<typeof LibraryDiscoveryMachine>();
  return {
    ...original,
    createLibraryDiscovery: (input: Parameters<typeof original.createLibraryDiscovery>[0]) => {
      captured.ports = input.ports;
      return original.createLibraryDiscovery(input);
    },
  };
});

/* Each storage step that lets a key go, standing in: it names the key it released, as the real step does. */
vi.mock('#runtime/project-library-storage.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  /* A start's pass finds no copy: the rows below are about what it releases, not what it lists. */
  scanDiscovery: async () => ({ result: { entries: [], roots: [] }, rows: [], quarantinedLocators: new Map() }),
  applyDiscovery: async (
    _fileManager: unknown,
    _worker: unknown,
    { releaseIntent }: { releaseIntent?: (key: WorkingCopyId) => void },
  ) => {
    releaseIntent?.(dropped);
    return { skipped: false };
  },
  commitPendingProjectOperation: async ({ releaseIntent }: { releaseIntent?: (key: WorkingCopyId) => void }) => {
    releaseIntent?.(deleted);
    return { status: 'committed' };
  },
  releaseWorkingCopyState: async (
    { releaseIntent }: { releaseIntent?: (key: WorkingCopyId) => void },
    key: WorkingCopyId,
  ) => {
    releaseIntent?.(key);
  },
}));

/* A separation a crash cut short after its row moved: its old key is recorded and owes its release. */
vi.mock('@taucad/files-ui/filesystem/handle-store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAllProjectFileSystemConfigs: async () => [],
  getUpgradeDroppedWorkingCopies: async () => [
    {
      workingCopyId: separated,
      projectId: 'proj_x',
      reason: 'separated',
      successor,
    },
  ],
  getHeldWorkingCopyKeys: async () => new Set(),
  getProjectFileSystemConfig: async () => undefined,
  settleUpgradeDroppedWorkingCopies: async () => undefined,
}));

function notCalled(): never {
  throw new Error('not called in this test');
}

const worker = {
  getPendingProjectOperations: async () => [],
  getProjectLibraryState: async () => undefined,
} as unknown as ProjectLibraryWorker;

/* No chat is read in these rows. */
const chatStore = mock<ChatStorage>();

const release = vi.fn<(key: WorkingCopyId) => void>();
const noSkew: ProjectLibraryServices['buildSkew'] = { isSuperseded: () => false, subscribe: () => () => undefined };
const clearIntent = vi.fn<(key: WorkingCopyId) => void>();

const services = (buildSkew: ProjectLibraryServices['buildSkew'] = noSkew): ProjectLibraryServices => ({
  startObjectStore: () => ({
    worker: { terminate: vi.fn() } as unknown as Worker,
    wrappedWorker: worker,
  }),
  reportFault: vi.fn(),
  reportWorkerFailed: vi.fn(),
  buildSkew,
  createChatStore: () => chatStore,
  clearLegacyListing: vi.fn(),
  projectTemplates: {
    createEntrylessProject: notCalled,
    createInitialProject: notCalled,
    getKernelOption: notCalled,
    getKernelDependencies: notCalled,
    getKernelProjectTemplate: notCalled,
  },
  buildUserMessage: notCalled,
  cloudIntent: { set: notCalled, clear: clearIntent },
  isCaughtUp: notCalled,
  deviceStores: { release },
});

const libraries: ProjectLibrary[] = [];
const startedLibrary = async (
  buildSkew?: ProjectLibraryServices['buildSkew'],
  beforeStart?: (library: ProjectLibrary) => void,
): Promise<ProjectLibrary> => {
  const facade = {
    recordFiles: {},
    workspace: { syncProjectRoots: async () => undefined },
  } as unknown as ProjectLibraryRootFacade;
  const root = testRootFiles(facade);
  const library = new ProjectLibrary({
    queryClient: new QueryClient(),
    rootFiles: () => root,
    services: services(buildSkew),
  });
  libraries.push(library);
  beforeStart?.(library);
  library.start();
  library.files.get();
  await flush();
  return library;
};

afterEach(() => {
  for (const library of libraries.splice(0)) {
    library.stop();
  }
  release.mockClear();
  clearIntent.mockClear();
});

describe('ProjectLibrary device stores (project identity W9)', () => {
  it('should release a key a pass drops', async () => {
    await startedLibrary();
    const ports = captured.ports as LibraryDiscoveryPorts;

    await (ports.apply as (input: unknown) => Promise<unknown>)({
      epoch: 0,
      writes: { upserts: [], deletes: [dropped] },
    });

    expect(release).toHaveBeenCalledWith(dropped);
    expect(clearIntent).toHaveBeenCalledWith(dropped);
  });

  it('should release a key a permanent delete commits', async () => {
    const library = await startedLibrary();
    const mutation = await library.beginMutation(
      projectIdSchema.parse(examplePrefixedId(idPrefix.project, 'deleted')),
      {
        gated: false,
      },
    );

    await mutation.apply(
      {
        operationId: 'op-1',
        kind: 'delete',
      } as unknown as PendingProjectOperation,
      worker,
    );

    expect(release).toHaveBeenCalledWith(deleted);
  });

  it('should release the key a separation leaves (OQ22)', async () => {
    const library = await startedLibrary();

    await library.commands.resumeSeparations();

    expect(release).toHaveBeenCalledWith(separated);
    expect(release).not.toHaveBeenCalledWith(successor);
  });

  /* W9 review: a tab a newer build superseded writes nothing durable; its start's separations wait for the stop's end. */
  it('should resume separations at the start only once the build-skew stop ends', async () => {
    const skew = { superseded: true, listeners: new Set<() => void>() };
    await startedLibrary({
      isSuperseded: () => skew.superseded,
      subscribe: (listener) => {
        skew.listeners.add(listener);
        return () => skew.listeners.delete(listener);
      },
    });
    const library = libraries.at(-1)!;
    await library.whenDiscoveryReady();
    await flush();
    expect(release).not.toHaveBeenCalledWith(separated);

    skew.superseded = false;
    for (const listener of skew.listeners) {
      listener();
    }

    await vi.waitFor(() => {
      expect(release).toHaveBeenCalledWith(separated);
    });
  });

  /* W9 review: a library stopped while its start's separations wait for the stop's end leaves no wait behind. */
  it('should end the wait for the build-skew stop when the library stops, resuming nothing', async () => {
    const subscriptions = { open: 0 };
    const library = await startedLibrary({ isSuperseded: () => true, subscribe: () => () => undefined }, (created) => {
      const subscribe = created.discovery.subscribe.bind(created.discovery);
      vi.spyOn(created.discovery, 'subscribe').mockImplementation(((...args: Parameters<typeof subscribe>) => {
        const subscription = subscribe(...args);
        subscriptions.open += 1;
        return {
          unsubscribe: () => {
            subscriptions.open -= 1;
            subscription.unsubscribe();
          },
        };
      }) as typeof subscribe);
    });
    await library.whenDiscoveryReady();
    await flush();
    const resume = vi.spyOn(library.commands, 'resumeSeparations');

    libraries.splice(libraries.indexOf(library), 1);
    library.stop();
    await flush();

    expect(subscriptions.open).toBe(0);
    expect(resume).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalledWith(separated);
  });
});
