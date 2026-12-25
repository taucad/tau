/* eslint-disable @typescript-eslint/naming-convention -- Test fixtures use React component names and literal workspace file paths. */
import type { CreatedChat } from '@taucad/project-library/types/chat-storage.types';
import { agentHostIdSchema, originAgentHostId } from '@taucad/project-core/agent-host-id';
import { testChatId } from '#services/agent-ids.fixture.js';
import { routeIdOf, routeKeysOf } from '@taucad/project-library/types/project-library.types';
import { routeKeyFixture } from '#machines/route-key.fixture.js';
import { migratedLibraryState } from '@taucad/project-library/runtime/project-library.fixture';
import { createProjectFixture } from '@taucad/ui-core/lib/project.fixture';
import { render, renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, QueryObserver, useQuery } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { testRootFiles } from '#runtime/project-library.fixture.js';
import { disconnectRemoteFlags } from '#flags/remote-flags.js';
import type { ReactNode } from 'react';
import { createElement, useEffect, useState } from 'react';
import type { ChatRecord } from '@taucad/chat/schemas';
import type { Chat, MyUIMessage } from '@taucad/chat';
import type {
  FileTreeNode,
  ProjectDiscoveryEntry,
  ProjectDiscoveryResult,
  ProjectRouteVerification,
  ProjectLocator,
  WatchEvent,
  WatchRequest,
  ProjectAbsence,
  ProjectDirectoryProbe,
  ProjectDirectoryProbeRequest,
} from '@taucad/filesystem';
import { ChangeEventBus, MountTable, ProviderRegistry, ResourceQueue, WorkspaceFileService } from '@taucad/filesystem';
import { rootedPathOf } from '@taucad/fs-client/rooted-content-client';
import type { useFileManager } from '#hooks/use-file-manager.js';
import { consumableBytes } from '@taucad/fs-bridge';
import { projectToManifest, serializeProjectManifest } from '@taucad/types';
import type { Project, ProjectManifest } from '@taucad/types';
import { serializeStartRecord, startRecordPath } from '@taucad/revisions';
import { defaultPanelState } from '@taucad/ui-core/constants/editor.constants';
import type {
  ProjectFileSystemConfig,
  WorkingCopyRegistered,
  WorkingCopyRegistration,
} from '@taucad/files-ui/filesystem/handle-store';
import { rememberWorkingCopies } from '@taucad/files-ui/filesystem/working-copy-row';
import type { WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import type { FileManagerProxy } from '#machines/file-manager.machine.types.js';
import type {
  PendingProjectOperation,
  PendingProjectStorage,
} from '@taucad/project-library/types/pending-project-operation.types';
import type { ProjectLibraryEntry, ProjectLibraryState } from '@taucad/project-library/types/project-library.types';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import {
  generateWorkingCopyId,
  migratedWorkingCopyId,
  workingCopyIdSchema,
  projectIdSchema,
} from '@taucad/project-core/project-id';
import type { ProjectCreationLocation } from '@taucad/ui-core/types/project-creation-location.types';
import type { ConnectedWorkspace } from '@taucad/project-library/runtime/project-library-workspace';
import type {
  CreateProjectOptions,
  ProjectLibraryChatSessions,
} from '@taucad/project-library/runtime/project-library-commands';
import type { ProjectListing } from '@taucad/project-library/runtime/project-library-storage';
import type { ChatProjection } from '#machines/chat-projection.logic.js';
import type { ProjectNameInput } from '#chat-clients/use-project-name-client.js';
import { sha256Bytes } from '@taucad/utils/hash';
import { uint8ArrayToBase64 } from 'uint8array-extras';
import { storedRef } from '@taucad/chat-ui/utils/attachment.test-utils';
import { testOperationId } from '@taucad/project-library/types/operation-id.fixture';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import type { JournaledOperationId } from '@taucad/project-library/types/journal-ids';
import { journaledOperationIdSchema } from '@taucad/project-library/types/journal-ids';
import { exampleId } from '@taucad/ids/testing';

const keyWcRowgonefromstore00000 = routeKeyFixture('wc_rowgonefromstore00000');

/* Discovery brands a project id where it reads the identity record (project identity W2); the fixtures do too. */
const fakeProjectId = projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa');
const unrelatedProjectId = projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb');
/* The fake project's one working copy: a migrated row's key, its project id (project identity OQ3). */
const fakeCopy = routeKeysOf(fakeProjectId).routeId;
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
const unrelatedProject: Project = createProjectFixture({
  id: migratedWorkingCopyId(unrelatedProjectId),
  name: 'Unrelated Project',
  description: '',
  tags: [],
  assets: { main: { entryPath: 'main.ts' } },
});
const unrelatedLocator: ProjectLocator = {
  backend: 'opfs',
  storageRootKey: 'opfs:origin',
  relativeDirectory: 'unrelated-project',
};
const validProjectDiscovery: ProjectDiscoveryResult = {
  roots: [{ status: 'complete', root: { backend: 'opfs' } }],
  entries: [
    {
      status: 'valid',
      projectId: fakeProjectId,
      manifest: projectToManifest(fakeProject),
      locator: fakeLocator,
    },
  ],
};
const liveWorkspaceRoot = {
  backend: 'webaccess',
  workspaceId: testWorkspaceId('live'),
  directoryHandle: { kind: 'directory', name: 'tau-workspace' } as unknown as FileSystemDirectoryHandle,
} as const;
const liveWorkspaceLocator: ProjectLocator = {
  backend: 'webaccess',
  storageRootKey: `webaccess:${testWorkspaceId('live')}`,
  relativeDirectory: 'test-project',
  workspaceId: testWorkspaceId('live'),
};
const liveWorkspaceDiscovery: ProjectDiscoveryResult = {
  roots: [{ status: 'complete', root: liveWorkspaceRoot }],
  entries: [
    {
      status: 'valid',
      projectId: fakeProjectId,
      manifest: projectToManifest(fakeProject),
      locator: liveWorkspaceLocator,
    },
  ],
};
const operationId = testOperationId('create');
const phaseOrder: string[] = [];
let manifestBytes = serializeProjectManifest(projectToManifest(createProjectFixture(fakeProject)));

const mockWriteFiles = vi.fn(async () => {
  phaseOrder.push('files');
});
/**
 * Attachment bytes, keyed by absolute path: the Home record's draft-stage
 * directory and each chat's own. Content-addressed, so a Map is the whole store.
 */
const attachmentFiles = new Map<string, Uint8Array<ArrayBuffer>>();
const isAttachmentPath = (path: string): boolean => path.includes('/attachments/');
const mockWriteAttachment = vi.fn(async (path: string, bytes: Uint8Array<ArrayBuffer>) => {
  attachmentFiles.set(path, bytes);
});
const readAttachment = async (path: string): Promise<Uint8Array<ArrayBuffer>> => {
  const bytes = attachmentFiles.get(path);
  if (bytes === undefined) {
    throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
  }
  return bytes;
};
const mockWriteFile = vi.fn(async (_path: string, bytes: Uint8Array<ArrayBuffer>) => {
  phaseOrder.push('manifest');
  manifestBytes = bytes;
});
/** Contents of `<project>/.tau/library.json`; `undefined` means the file is absent. */
let libraryFileContent: string | undefined;
const libraryFilePath = `/projects/${fakeProject.id}/.tau/library.json`;
const mockReadFile = vi.fn(async (path: string, _encoding?: 'utf8') => {
  if (path.endsWith('/.tau/library.json')) {
    if (libraryFileContent === undefined) {
      throw new Error(`ENOENT: ${path}`);
    }
    return libraryFileContent;
  }
  return manifestBytes;
});
const mockStat = vi.fn(async () => ({ type: 'file', size: 12, mtimeMs: 1_700_000_000_000 }) as const);
const mockSyncProjectRoots = vi.fn(async () => {
  phaseOrder.push('roots');
});
const mockPermanentlyDeleteProjectDirectory = vi.fn<FileManagerProxy['permanentlyDeleteProjectDirectory']>(
  async (): Promise<{ status: 'deleted' }> => ({
    status: 'deleted',
  }),
);
const mockCommitPendingProjectDirectory = vi.fn<FileManagerProxy['commitPendingProjectDirectory']>(async () => {
  phaseOrder.push('commit');
  return { status: 'committed' } as const;
});
const mockListProjectManifests = vi.fn<() => Promise<ProjectDiscoveryResult>>(async () => ({ roots: [], entries: [] }));
const mockAdoptProjectDirectory = vi.fn<FileManagerProxy['adoptProjectDirectory']>(async () => ({
  projectId: fakeProjectId,
  manifest: projectToManifest(fakeProject),
}));

/** Worker change-channel double: one live subscription per event channel. */
type WorkerChangeSubscription = {
  readonly interestedIn: (path: string) => boolean;
  readonly handler: (event: { readonly path: string }) => void;
};
const workerChangeSubscriptions = new Map<string, WorkerChangeSubscription>();
const subscribeWorkerChannel = (channel: string) =>
  vi.fn((subscription: WorkerChangeSubscription) => {
    workerChangeSubscriptions.set(channel, subscription);
    return () => workerChangeSubscriptions.delete(channel);
  });
const nativeWatches = new Set<(event: WatchEvent) => void>();
const mockWorkerChangeChannel = {
  watchReady: (_request: WatchRequest, listener: (event: WatchEvent) => void) => {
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
  },
  onFileWritten: subscribeWorkerChannel('fileWritten'),
  onFileDeleted: subscribeWorkerChannel('fileDeleted'),
  onFileRenamed: subscribeWorkerChannel('fileRenamed'),
  onDirectoryCreated: subscribeWorkerChannel('directoryCreated'),
  onDirectoryDeleted: subscribeWorkerChannel('directoryDeleted'),
  onDirectoryRenamed: subscribeWorkerChannel('directoryRenamed'),
  onDirectoryChanged: subscribeWorkerChannel('directoryChanged'),
};
const emitWorkerChange = (channel: string, path: string): void => {
  for (const listener of nativeWatches) {
    listener({ type: channel.includes('Deleted') ? 'delete' : 'change', path });
  }
  const subscription = workerChangeSubscriptions.get(channel);
  if (subscription?.interestedIn(path)) {
    subscription.handler({ path });
  }
};

/**
 * The Home workspace's composer records, keyed by absolute path (blueprint
 * D11). A Map is enough: only deletion reads them here, and what it must never
 * do is take a path it was not asked for.
 */
const composerFiles = new Map<string, string>();
const notFound = (path: string): Error => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
const mockRmdir = vi.fn(async (path: string, options?: { recursive?: boolean }) => {
  const contained = [...composerFiles.keys()].filter((entry) => entry.startsWith(`${path}/`));
  if (contained.length === 0) {
    throw notFound(path);
  }
  if (options?.recursive !== true) {
    throw Object.assign(new Error(`ENOTEMPTY: ${path}`), { code: 'ENOTEMPTY' });
  }
  for (const entry of contained) {
    composerFiles.delete(entry);
  }
});

const recordWatch: ReturnType<typeof useFileManager>['watchRecordFile'] = (absolute, listener) => {
  const { root } = rootedPathOf(absolute);
  return mockWorkerChangeChannel.watchReady({ paths: [absolute], recursive: true }, (event) => {
    if (event.type === 'reset') {
      listener(event);
    } else if (event.type !== 'rename' && event.path.startsWith(`${root}/`)) {
      listener({ ...event, path: event.path.slice(root.length + 1) });
    }
  });
};
const mockWatchRecordFile = vi.fn(recordWatch);
/* The authority's physical-scope listing, one level per call (R14 orphan check). */
const mockReadScopedShallowDirectory = vi.fn<(path: string) => Promise<FileTreeNode[]>>();
const mockVerifyProjectRoute = vi.fn<(input: { projectId: string }) => Promise<ProjectRouteVerification>>();
/*
 * Storage's answer to `verifyAbsent` (fast-path FW2, index-contract review A1): this suite's disk is what its discovery
 * double lists, read without consuming a queued result or counting a call. A row that tests the proof itself sets
 * its own answer.
 */
const verifyAbsentFromDiscovery = async (projectId: string): Promise<ProjectAbsence> => {
  const listed = await mockListProjectManifests.getMockImplementation()?.();
  const locators = (listed?.entries ?? []).flatMap((entry) =>
    'projectId' in entry && entry.projectId === projectId ? [entry.locator] : [],
  );
  return locators.length === 0 ? { status: 'absent' } : { status: 'present', locators };
};
const mockVerifyAbsent = vi.fn<(projectId: string) => Promise<ProjectAbsence>>(verifyAbsentFromDiscovery);
/* The authority's probe (fast-path FW3): this suite's disk is what its discovery double lists, read now. */
const probeFromDiscovery = async (request: ProjectDirectoryProbeRequest): Promise<ProjectDirectoryProbe> => {
  const listed = await mockListProjectManifests.getMockImplementation()?.();
  const entries = listed?.entries ?? [];
  const keyOf = (locator: Readonly<{ storageRootKey: string; relativeDirectory: string }>): string =>
    `${locator.storageRootKey}\0${locator.relativeDirectory}`;
  const held = new Set(
    entries.flatMap((entry) =>
      'projectId' in entry && entry.projectId === request.projectId ? [keyOf(entry.locator)] : [],
    ),
  );
  const seen = new Set(request.except === undefined ? [] : [keyOf(request.except)]);
  const nominated = [
    ...(request.locators ?? []),
    ...(request.known === true
      ? entries.flatMap((entry) =>
          'projectId' in entry && entry.projectId === request.projectId ? [entry.locator] : [],
        )
      : []),
  ].filter((locator) => {
    const fresh = !seen.has(keyOf(locator));
    seen.add(keyOf(locator));
    return fresh;
  });
  const names =
    request.root === undefined
      ? undefined
      : entries
          .filter((entry) => entry.locator.storageRootKey === request.root)
          .map((entry) => entry.locator.relativeDirectory);
  return {
    locations:
      request.projectId === undefined
        ? []
        : nominated.map((locator) => ({ locator, status: held.has(keyOf(locator)) ? 'held' : 'vacant' }) as const),
    ...(names === undefined ? {} : { names }),
  };
};
const mockProbeProjectDirectories = vi.fn(probeFromDiscovery);
/*
 * The authority answers what remains of the id under the removal's lock (fast-path FW3): with no answer of a row's own,
 * this suite's disk is what its discovery double lists once the delete has run, the deleted directory left out.
 */
const deleteAsTheAuthority: FileManagerProxy['permanentlyDeleteProjectDirectory'] = async (input) => {
  const result = await mockPermanentlyDeleteProjectDirectory(input);
  if ((result.status !== 'deleted' && result.status !== 'absent') || 'remaining' in result) {
    return result;
  }
  const absence = await verifyAbsentFromDiscovery(input.projectId);
  const remaining =
    absence.status === 'present'
      ? absence.locators.filter(
          (locator) => locator.backend !== input.scope.backend || locator.relativeDirectory !== input.providerBasePath,
        )
      : [];
  return remaining.length > 0 ? { ...result, remaining } : { ...result, remaining: [], absence: 'absent' };
};
const mockFileManager = {
  workerChangeChannel: mockWorkerChangeChannel,
  watchRecordFile: mockWatchRecordFile,
  /* Content reaches the root that owns the path (W12); the authority-global
   * surface below it is topology only (charter D5). */
  recordFiles: {
    writeFiles: mockWriteFiles,
    writeFile: async (path: string, bytes: Uint8Array<ArrayBuffer>) =>
      isAttachmentPath(path) ? mockWriteAttachment(path, bytes) : mockWriteFile(path, bytes),
    readFile: async (path: string, encoding?: 'utf8') =>
      isAttachmentPath(path) ? readAttachment(path) : mockReadFile(path, encoding),
    stat: mockStat,
    exists: vi.fn(async (path: string) => attachmentFiles.has(path)),
    rmdir: mockRmdir,
  },
  client: {
    listProjectManifests: mockListProjectManifests,
    verifyProjectRoute: mockVerifyProjectRoute,
    verifyAbsent: mockVerifyAbsent,
    probeProjectDirectories: mockProbeProjectDirectories,
    adoptProjectDirectory: mockAdoptProjectDirectory,
    permanentlyDeleteProjectDirectory: deleteAsTheAuthority,
    commitPendingProjectDirectory: mockCommitPendingProjectDirectory,
  },
  workspace: { syncProjectRoots: mockSyncProjectRoots },
  scopedStorage: { readShallowDirectory: mockReadScopedShallowDirectory },
};
/* A4b: the library reads the root file facade the runtime builds; here, one over the double. */
const rootFiles = testRootFiles(mockFileManager);
/* A12: the app runtime's chat store hears of a first chat created empty. Since A4a the library reads the store the
 * runtime built it with. Rows run with no runtime unless one sets it. */
const appRuntime = vi.hoisted(() => ({
  current: undefined as Record<string, unknown> | undefined,
  notedEmpty: [] as string[],
}));
vi.mock('#runtime/app-runtime-provider.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useOptionalAppRuntime: () => appRuntime.current,
}));

const recordConfigWrite = async (_config: ProjectFileSystemConfig): Promise<void> => {
  phaseOrder.push('locator');
};
const mockSetProjectFileSystemConfig = vi.fn(recordConfigWrite);
const mockApplyProjectFileSystemConfigChanges = vi.fn(
  async ({ upserts, deletes }: { upserts: readonly ProjectFileSystemConfig[]; deletes: readonly string[] }) => {
    await Promise.all(upserts.map(async (config) => mockSetProjectFileSystemConfig(config)));
    await Promise.all(deletes.map(async (projectId) => mockDeleteProjectFileSystemConfig(projectId)));
    /* The rows a pass moved or deleted are read back so by the listing that follows it (W7). */
    for (const upsert of upserts) {
      const row = upsert as Partial<WorkingCopyRow>;
      if (row.workingCopyId !== undefined) {
        registeredRows.set(row.workingCopyId, row as WorkingCopyRow);
        removedRows.delete(row.workingCopyId);
      }
    }
    for (const key of deletes) {
      registeredRows.delete(key);
      removedRows.add(key);
    }
  },
);
const mockGetProjectFileSystemConfig = vi.fn<(key: string) => Promise<ProjectFileSystemConfig | undefined>>();
const mockDeleteProjectFileSystemConfig = vi.fn(async (_projectId: string) => {
  phaseOrder.push('locator-cleanup');
});
const mockGetWorkspace = vi.fn();
const mockCheckHandlePermission = vi.fn(async () => 'granted');
const mockRequestHandlePermission = vi.fn(async () => true);
const mockGetHomeStorageBackend = vi.fn(async (): Promise<'indexeddb' | 'opfs'> => 'opfs');
const mockGetProjectCreationLocation = vi.fn<() => Promise<{ location: ProjectCreationLocation; repaired: undefined }>>(
  async () => ({
    location: { kind: 'home' } as const,
    repaired: undefined,
  }),
);
const mockSetProjectCreationLocation = vi.fn(async () => {
  phaseOrder.push('preference');
});
let projectRootConfigurationListener: (() => void) | undefined;
const mockSubscribeProjectRootConfigurationChanges = vi.fn((listener: () => void) => {
  projectRootConfigurationListener = listener;
  return vi.fn();
});
const mockGetAllProjectFileSystemConfigs = vi.fn<() => Promise<ProjectFileSystemConfig[]>>(async () => []);
const mockListWorkspaces = vi.fn<
  () => Promise<Array<{ workspaceId: string; name?: string; slug?: string; path?: string }>>
>(async () => []);
const mockPinHomeStorageBackend = vi.fn(async (backend: 'indexeddb' | 'opfs') => backend);
const mockCreateWorkspaceConnection = vi.fn(async (handle: FileSystemDirectoryHandle) => ({
  workspaceId: testWorkspaceId('live'),
  name: handle.name,
  slug: 'workshop',
  lastConnectedAt: 1,
  minted: true,
}));
const nodeWorkspacePath = '/Users/tester/Projects/Workshop';
const mockCreateNodeWorkspace = vi.fn(async (path: string) => ({
  workspaceId: testWorkspaceId('node'),
  name: 'Workshop',
  slug: 'workshop',
  lastConnectedAt: 1,
  path,
  minted: true,
}));
const mockIsNodeWorkspaceConnected = vi.fn(async () => true);
const mockGetWorkspaceMetadata = vi.fn(async (_workspaceId: string) => undefined as unknown);
const mockRepairWorkspaceBindings = vi.fn(async () => ({
  repairedProjectCount: 1,
  removedWorkspaceIds: [testWorkspaceId('disconnected')],
  skipped: [],
}));

const mockRequestHomeStoragePersistence = vi.fn(async () => undefined);
/*
 * W7: the store's reads answer working-copy rows. The doubles below hold configs as the tests write them: a config
 * with no key is a migrated row keyed by its project id, as the store's upgrade makes it, and each row read is
 * remembered in this realm, as the store's own reads remember it.
 */
const asRow = (config: ProjectFileSystemConfig | undefined): WorkingCopyRow | undefined => {
  if (config === undefined) {
    return undefined;
  }
  const fields = { workingCopyId: migratedWorkingCopyId(config.projectId), origin: 'migrated', ...config };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a test row: the config and its key.
  const row = fields as WorkingCopyRow;
  rememberWorkingCopies([row]);
  return row;
};
/*
 * The rows a registration added or a pass moved, read over the configs a test set, and the keys a pass deleted, read
 * as gone: reset per test.
 */
const registeredRows = new Map<string, WorkingCopyRow>();
const removedRows = new Set<string>();
/* The rows the store no longer holds whose device state is still to release (`getUpgradeDroppedWorkingCopies`). */
const droppedRows: Array<WorkingCopyRow & { reason?: 'replaced' }> = [];
const mockSettleDropped = vi.fn(async (workingCopyIds: readonly string[]) => {
  const settled = new Set(workingCopyIds);
  droppedRows.splice(0, droppedRows.length, ...droppedRows.filter((row) => !settled.has(row.workingCopyId)));
});
const samePlace = (left: ProjectFileSystemConfig, right: ProjectFileSystemConfig): boolean =>
  left.backend === right.backend &&
  left.providerBasePath === right.providerBasePath &&
  (left.backend !== 'webaccess' || (right.backend === 'webaccess' && left.workspaceId === right.workspaceId));
const allRows = async (counted = true): Promise<WorkingCopyRow[]> => {
  /* A registration reads the locator index in its own transaction, not every row: the double reads uncounted. */
  const read = counted
    ? mockGetAllProjectFileSystemConfigs
    : (mockGetAllProjectFileSystemConfigs.getMockImplementation() ?? (async () => []));
  const stored = await read();
  const configured = stored
    .map((config) => asRow(config)!)
    .filter((row) => !removedRows.has(row.workingCopyId))
    .map((row) => registeredRows.get(row.workingCopyId) ?? row);
  return [
    ...configured,
    ...[...registeredRows.values()].filter(
      (row) => !configured.some((config) => config.workingCopyId === row.workingCopyId || samePlace(config, row)),
    ),
  ];
};
/* The keys a row holds now, read from the same rows the cursor reads answer (`getHeldWorkingCopyKeys`). */
const mockGetHeldKeys = vi.fn(async (workingCopyIds: readonly string[]) => {
  const rows = await allRows(false);
  return new Set(workingCopyIds.filter((key) => rows.some((row) => row.workingCopyId === key)));
});
const mockRegisterWorkingCopies = vi.fn(
  async (registrations: readonly WorkingCopyRegistration[]): Promise<WorkingCopyRegistered[]> => {
    /* A commit's row write is the phase the creation tests order. */
    if (registrations.some(({ origin }) => origin === 'created')) {
      phaseOrder.push('locator');
    }
    const existing = await allRows(false);
    return registrations.map(({ location, origin, recoveredKey, cloudHeld }): WorkingCopyRegistered => {
      const there = existing.find((row) => samePlace(row, location));
      if (there !== undefined) {
        return there.projectId === location.projectId
          ? { status: 'existing', row: there }
          : { status: 'skipped', occupant: there };
      }
      const workingCopyId =
        recoveredKey !== undefined && !existing.some((row) => row.workingCopyId === recoveredKey)
          ? recoveredKey
          : generateWorkingCopyId();
      const fields = {
        ...location,
        workingCopyId,
        origin: (workingCopyId as string) === location.projectId ? 'migrated' : origin,
        ...(cloudHeld === undefined ? {} : { cloudHeld }),
      };
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one row of the location's arm.
      const row = fields as WorkingCopyRow;
      registeredRows.set(workingCopyId, row);
      existing.push(row);
      rememberWorkingCopies([row]);
      return { status: 'registered', row };
    });
  },
);

/*
 * The route key a pass gave the copy it found (W7): a directory with no row before the pass gets a minted key, so a
 * test opens the route by that key, as the library's own links do, not by the project id.
 */
const listedRoute = async (
  manager: { readonly getProjectListing: () => Promise<{ readonly projects: readonly ProjectLibraryEntry[] }> },
  projectId = 'proj_aaaaaaaaaaaaaaaaaaaaa',
): Promise<string> => {
  const listing = await manager.getProjectListing();
  const listed = listing.projects.find((entry) => entry.projectId === projectId);
  if (listed === undefined) {
    throw new Error(`No listed copy of ${projectId}`);
  }
  return listed.library.workingCopyId;
};

/*
 * A device that upgraded with the project already routed: its row is the migrated one, keyed by the project id at the
 * test project's directory, so `/projects/<project id>` still names that copy (W7, OQ13).
 */
const keepMigratedRow = (): ProjectFileSystemConfig => {
  const config = {
    projectId: projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa'),
    backend: 'opfs',
    providerBasePath: 'test-project',
  } as const;
  mockGetAllProjectFileSystemConfigs.mockResolvedValue([config]);
  mockGetProjectFileSystemConfig.mockImplementation(async (key: string) =>
    key === config.projectId ? config : undefined,
  );
  return config;
};

vi.mock('@taucad/files-ui/filesystem/handle-store', () => ({
  requestHomeStoragePersistence: mockRequestHomeStoragePersistence,
  createWorkspace: mockCreateWorkspaceConnection,
  createNodeWorkspace: mockCreateNodeWorkspace,
  getWorkspaceMetadata: mockGetWorkspaceMetadata,
  isNodeWorkspaceConnected: mockIsNodeWorkspaceConnected,
  isNodeWorkspace: (workspace: { path?: string }) => workspace.path !== undefined,
  listWorkspaces: mockListWorkspaces,
  setProjectFileSystemConfig: mockSetProjectFileSystemConfig,
  getProjectFileSystemConfig: async (key: string) => {
    /* A config the double answers is a migrated row: it is the row of its own project id's key only. */
    const answered = asRow(await mockGetProjectFileSystemConfig(key));
    const configured = answered?.workingCopyId === key ? answered : undefined;
    if (removedRows.has(key)) {
      return undefined;
    }
    /* One store: a key read alone finds the row the cursor reads hold, uncounted. */
    const rows = await allRows(false);
    return registeredRows.get(key) ?? configured ?? rows.find((row) => row.workingCopyId === key);
  },
  getWorkingCopiesOfProject: async (projectId: string) => {
    const all = await allRows();
    const rows = all.filter((row) => row.projectId === projectId);
    /* A config a test answers for the project id alone is that project's migrated row (OQ13). */
    const migrated = removedRows.has(projectId) ? undefined : asRow(await mockGetProjectFileSystemConfig(projectId));
    return migrated?.projectId === projectId && !rows.some((row) => row.workingCopyId === migrated.workingCopyId)
      ? [...rows, migrated]
      : rows;
  },
  registerWorkingCopies: mockRegisterWorkingCopies,
  getUpgradeDroppedWorkingCopies: async () => [...droppedRows],
  getHeldWorkingCopyKeys: mockGetHeldKeys,
  /* The rows a pass compares a planned drop with, read uncounted like the held keys (W9). */
  getWorkingCopyRows: async (workingCopyIds: readonly string[]) => {
    const rows = await allRows(false);
    return new Map(
      rows.filter((row) => workingCopyIds.includes(row.workingCopyId)).map((row) => [row.workingCopyId, row]),
    );
  },
  settleUpgradeDroppedWorkingCopies: mockSettleDropped,
  getHomeStorageBackend: mockGetHomeStorageBackend,
  getProjectCreationLocation: mockGetProjectCreationLocation,
  setProjectCreationLocation: mockSetProjectCreationLocation,
  getWorkspace: mockGetWorkspace,
  checkHandlePermission: mockCheckHandlePermission,
  requestHandlePermission: mockRequestHandlePermission,
  deleteProjectFileSystemConfig: mockDeleteProjectFileSystemConfig,
  getAllProjectFileSystemConfigs: async () => allRows(),
  pinHomeStorageBackend: mockPinHomeStorageBackend,
  subscribeProjectRootConfigurationChanges: mockSubscribeProjectRootConfigurationChanges,
  applyProjectFileSystemConfigChanges: mockApplyProjectFileSystemConfigChanges,
  repairWorkspaceBindings: mockRepairWorkspaceBindings,
}));

vi.mock('@taucad/files-ui/filesystem/desktop-bridge', () => ({
  isDesktopTarget: false,
  desktopBridge: () => undefined,
  hostPathName: (path: string) => /[^/\\]+(?=[/\\]*$)/.exec(path)?.[0] ?? path,
  nodeHomeRoot: () => '/Users/tester/Library/Application Support/Tau/home',
  /* The runtime's `environment` is composed with the desktop quit seam; the web build's never asks. */
  onDesktopQuitRequested: () => () => undefined,
  reportDesktopQuiesced: () => undefined,
}));

let mockIsFileSystemAccessSupported = false;
/** Which pick the host's directory picker produces; `node` is the desktop dialog. */
let mockPickerBackend: 'webaccess' | 'node' = 'webaccess';
vi.mock('@taucad/files-ui/constants/browser.constants', () => ({
  get isFileSystemAccessSupported() {
    return mockIsFileSystemAccessSupported;
  },
  directoryPicker: () => ({
    available: mockIsFileSystemAccessSupported,
    backend: mockPickerBackend,
    pick: async (options?: { id?: string; mode?: 'read' | 'readwrite' }) => {
      if (mockPickerBackend === 'node') {
        return { backend: 'node', path: nodeWorkspacePath } as const;
      }
      const handle = await globalThis.window.showDirectoryPicker({
        id: options?.id,
        mode: options?.mode ?? 'readwrite',
      });
      return { backend: 'webaccess', handle };
    },
  }),
  webAccessDirectoryPicker: () =>
    mockIsFileSystemAccessSupported
      ? {
          pick: async (options?: { id?: string; mode?: 'read' | 'readwrite' }) =>
            globalThis.window.showDirectoryPicker({ id: options?.id, mode: options?.mode ?? 'readwrite' }),
        }
      : undefined,
}));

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

const pendingCreate: Extract<PendingProjectOperation, { kind: 'create' }> = {
  operationId,
  kind: 'create',
  backend: 'opfs',
  providerBasePath: 'test-project',
  projectId: fakeProjectId,
  manifest: projectToManifest(fakeProject),
  library: migratedLibraryState(fakeProjectId, { lastActivityAt: 10 }),
  files: { 'main.ts': { content: new Uint8Array([1, 2, 3]) } },
  chat: {
    id: chatNameSchema.parse('cht_create'),
    resourceId: storedProjectIdSchema.parse(fakeProject.id),
    name: 'Initial chat',
    messages: [],
    createdAt: 10,
    updatedAt: 10,
  },
  editorState: {
    workingCopyId: fakeCopy,
    openFiles: [],
    activePaneId: undefined,
    focusedChatId: testChatId('cht_create'),
    panelState: defaultPanelState,
    fileSidebars: {},
    graphicsBackendPreferences: {},
    updatedAt: 10,
  },
};
const pendingPermanentDelete: Extract<PendingProjectOperation, { kind: 'permanent-delete' }> = {
  operationId: testOperationId('delete'),
  kind: 'permanent-delete',
  projectId: fakeProjectId,
  storage: {
    backend: 'opfs',
    providerBasePath: 'test-project',
  },
};

type PrepareProjectCreationInput = {
  readonly manifest: ProjectManifest;
  readonly projectId: string;
  readonly workingCopyId: WorkingCopyId;
  readonly attachmentSource?: string;
  readonly chat: Omit<Chat, 'id' | 'resourceId' | 'createdAt' | 'updatedAt' | 'recencyAt'>;
  readonly editorState?: unknown;
  readonly files: Record<string, { readonly content: Uint8Array<ArrayBuffer> }>;
  readonly storage: PendingProjectStorage;
};

const mockPrepareProjectCreation = vi.fn<
  (input: PrepareProjectCreationInput) => Promise<Extract<PendingProjectOperation, { kind: 'create' }>>
>(async () => {
  phaseOrder.push('pending');
  return pendingCreate;
});
const mockResumeResources = vi.fn(async (): Promise<readonly Chat[]> => {
  phaseOrder.push('resources');
  return [];
});
const mockCompletePending = vi.fn(async () => {
  phaseOrder.push('complete');
});
const mockGetPendingProjectOperations = vi.fn(async (): Promise<PendingProjectOperation[]> => []);
const mockBeginPermanentDeleteProject = vi.fn(async () => pendingPermanentDelete.operationId);
const mockDeleteProjectResources = vi.fn(async () => {
  phaseOrder.push('resources-cleanup');
});
const mockSetProjectDisclosure = vi.fn(async () => {
  phaseOrder.push('disclosure-cleanup');
  return true;
});
const mockGenerateProjectName = vi.fn<(input: ProjectNameInput) => Promise<string>>(async (_input) => {
  phaseOrder.push('name');
  return 'Tall Birdhouse';
});
const mockGetProjectLibraryState = vi.fn<(projectId: string) => Promise<ProjectLibraryState | undefined>>(
  async (projectId) =>
    migratedLibraryState(projectId, {
      lastActivityAt: 10,
    }),
);
const mockCreateProjectLibraryState = vi.fn(async (state: ProjectLibraryState) => state);
const mockGetProjectLibraryStates = vi.fn(async (projectIds?: readonly string[]): Promise<ProjectLibraryState[]> => {
  /* With no keys, every row: what key recovery reads before a registration (OQ21). The double holds none. */
  if (projectIds === undefined) {
    return [];
  }
  const states = await Promise.all(projectIds.map(async (projectId) => mockGetProjectLibraryState(projectId)));
  return states.filter((state): state is ProjectLibraryState => state !== undefined);
});
/* Each listed copy's place on its row (project identity W5, OQ21). */
const mockSetProjectLibraryLocators = vi.fn(async (updates: readonly unknown[]) => updates.length);
const mockCreateProjectLibraryStates = vi.fn(async (states: readonly ProjectLibraryState[]) => [...states]);
const mockTrashProject = vi.fn<(projectId: string) => Promise<ProjectLibraryState | undefined>>(
  async (projectId: string) => migratedLibraryState(projectId, { lastActivityAt: 10, deletedAt: 55 }),
);
const mockRestoreProject = vi.fn<(projectId: string) => Promise<ProjectLibraryState | undefined>>(
  async (projectId: string) => migratedLibraryState(projectId, { lastActivityAt: 10 }),
);
const activityChat: CreatedChat = {
  id: testChatId('chat_activity'),
  resourceId: storedProjectIdSchema.parse(fakeProject.id),
  name: 'Activity',
  messages: [],
  createdAt: 1,
  updatedAt: 2,
  recencyAt: 2,
};
const mockTouchChatRecency = vi.fn<(chatId: string, activityAt: number) => Promise<Chat | undefined>>(
  async () => activityChat,
);
const mockPatchChat = vi.fn(async () => ({ ...activityChat, name: 'Patched' }));
const mockTouchProjectActivity = vi.fn(async (projectId: string, activityAt?: number) =>
  migratedLibraryState(projectId, {
    lastActivityAt: activityAt ?? 10,
  }),
);

/* A chat is files, not an object-store row (W17): the chat half of the manager
 * talks to `createChatFileStore`, so the doubles that used to sit on the worker
 * sit on the store. */
const mockPutChatRecord = vi.fn<(workingCopyId: WorkingCopyId, chat: Chat) => Promise<void>>(async () => undefined);
const mockInvalidateChatLog = vi.fn();
const mockReadChatRecords = vi.fn<(resourceId: string) => Promise<ChatRecord[]>>(async () => []);
vi.mock('#db/chat-file-storage.js', () => ({
  createChatFileStore: () => ({
    invalidateLog: mockInvalidateChatLog,
    touchChatRecency: mockTouchChatRecency,
    patchChat: mockPatchChat,
    putChatRecord: mockPutChatRecord,
    getChatsForResource: vi.fn(async () => []),
    getAllChats: vi.fn(async () => []),
    getChatRecordsForResource: mockReadChatRecords,
    getAllChatRecords: vi.fn(async () => []),
    getChat: vi.fn(async () => undefined),
    createChat: vi.fn(async () => activityChat),
    createNavigationRepairChat: vi.fn(async () => activityChat),
    updateChat: vi.fn(async () => undefined),
    applyGeneratedChatName: vi.fn(async () => undefined),
    consumeChatStartupRequest: vi.fn(async () => undefined),
    commitCancelledDraftRestore: vi.fn(async () => undefined),
    softDeleteChat: vi.fn(async () => undefined),
    deleteChat: vi.fn(async () => undefined),
  }),
}));

vi.mock('#chat-clients/use-project-name-client.js', () => ({
  useProjectNameClient: () => ({ generate: mockGenerateProjectName }),
}));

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
          prepareProjectCreation: mockPrepareProjectCreation,
          resumePendingProjectOperationResources: mockResumeResources,
          completePendingProjectOperation: mockCompletePending,
          getPendingProjectOperations: mockGetPendingProjectOperations,
          getProjectLibraryState: mockGetProjectLibraryState,
          getProjectLibraryStates: mockGetProjectLibraryStates,
          setProjectLibraryLocators: mockSetProjectLibraryLocators,
          createProjectLibraryState: mockCreateProjectLibraryState,
          createProjectLibraryStates: mockCreateProjectLibraryStates,
          trashProject: mockTrashProject,
          restoreProject: mockRestoreProject,
          touchProjectActivity: mockTouchProjectActivity,
          touchChatRecency: mockTouchChatRecency,
          patchChat: mockPatchChat,
          beginPermanentDeleteProject: mockBeginPermanentDeleteProject,
          deleteProjectResources: mockDeleteProjectResources,
          setProjectDisclosure: mockSetProjectDisclosure,
        },
      },
    })),
  };
});

vi.mock('#hooks/use-cookie.js', () => ({
  useCookie: (_name: string, defaultValue: string) => [defaultValue, vi.fn()],
}));

const { ProjectManagerProvider, useProjectManager } = await import('#hooks/use-project-manager.js');
const { ProjectLibrary } = await import('#runtime/project-library.js');
/* A2: the provider is over a library the runtime builds with its query client; each wrapper's client gets one here. */
const libraries = new WeakMap<QueryClient, InstanceType<typeof ProjectLibrary>>();
/* The chat store the A12 row reads: it notes each chat created empty. */
const notingChatStore: Pick<ProjectLibraryChatSessions<ChatProjection>, 'noteCreatedEmpty'> = {
  noteCreatedEmpty: (routeKey: string, chatId: string) => {
    appRuntime.notedEmpty.push(`${routeKey}/${chatId}`);
  },
};
const libraryFor = (queryClient: QueryClient): InstanceType<typeof ProjectLibrary> => {
  let library = libraries.get(queryClient);
  if (library === undefined) {
    library = new ProjectLibrary({
      queryClient,
      rootFiles: () => rootFiles,
      chatSessions: () =>
        appRuntime.current === undefined ? undefined : (notingChatStore as ProjectLibraryChatSessions<ChatProjection>),
    });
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
const { useChatRecords } = await import('#hooks/use-chat-records.js');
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

/** Same wrapper, plus a per-instance count of `['projects']` invalidations. */
const createCountingWrapper = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
  const projectsInvalidations = (): number =>
    invalidateQueries.mock.calls.filter(([filters]) => filters?.queryKey?.[0] === 'projects').length;
  const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ProjectManagerProvider, { library: libraryFor(queryClient) }, children),
    );
  };
  return { wrapper, projectsInvalidations, queryClient };
};

/**
 * Mount a reader of each project's chats, as a chat list does, without reading through the library. A listed project's
 * chat-metadata watch is open only while something reads its chats (fast-path blueprint FW6).
 */
const mountChatReaders = (queryClient: QueryClient, projectIds: readonly string[]): (() => void) => {
  const unsubscribes = projectIds.map((projectId) =>
    new QueryObserver(queryClient, { queryKey: ['chats', projectId, 'reader'], queryFn: async () => [] }).subscribe(
      () => undefined,
    ),
  );
  return () => {
    for (const unsubscribe of unsubscribes) {
      unsubscribe();
    }
  };
};

const createInspectableWrapper = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = function Wrapper({ children }: { readonly children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ProjectManagerProvider, { library: libraryFor(queryClient) }, children),
    );
  };
  return { wrapper, queryClient };
};

/** Store bytes where the Home composer would have, and return the draft's reference to them. */
const seedHomeAttachment = async (bytes: Uint8Array<ArrayBuffer>, mediaType: string, filename?: string) => {
  const hash = await sha256Bytes(bytes);
  const extension = mediaType === 'application/pdf' ? 'pdf' : 'png';
  attachmentFiles.set(`/.tau/composers/new-project/attachments/${hash}.${extension}`, bytes);
  return storedRef({ hash, mediaType, ...(filename === undefined ? {} : { filename }) });
};

/*
 * No analytics boundary runs here, so the PostHog-backed flags would stay unknown for the whole file and every
 * create would read the listing for the first-project tour. Settle them as a host without analytics does.
 */
beforeEach(() => {
  disconnectRemoteFlags();
});

describe('useProjectManager.createProject', () => {
  beforeEach(() => {
    mockVerifyProjectRoute.mockResolvedValue({ status: 'discovery-required' });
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
    attachmentFiles.clear();
    registeredRows.clear();
    removedRows.clear();
    droppedRows.length = 0;
    phaseOrder.length = 0;
    manifestBytes = serializeProjectManifest(projectToManifest(createProjectFixture(fakeProject)));
    mockIsFileSystemAccessSupported = false;
    mockPickerBackend = 'webaccess';
    mockGetWorkspaceMetadata.mockResolvedValue(undefined);
    mockIsNodeWorkspaceConnected.mockResolvedValue(true);
    mockBuildSuperseded = false;
    mockGetProjectFileSystemConfig.mockResolvedValue(undefined);
    mockGetPendingProjectOperations.mockResolvedValue([]);
    mockGetProjectLibraryState.mockImplementation(async (projectId) =>
      migratedLibraryState(projectId, {
        lastActivityAt: 10,
        deletedAt: undefined,
      }),
    );
    // `mockClear` leaves queued one-shot values behind; reset so a test never
    // inherits an unconsumed `mockResolvedValueOnce` from the previous one.
    for (const mock of [
      mockListProjectManifests,
      mockVerifyProjectRoute,
      mockGetPendingProjectOperations,
      mockGetProjectLibraryState,
      mockCommitPendingProjectDirectory,
      mockPermanentlyDeleteProjectDirectory,
      mockPrepareProjectCreation,
      mockGenerateProjectName,
      mockSyncProjectRoots,
      mockTrashProject,
      mockStat,
      mockReadFile,
      mockWriteFile,
      mockGetHomeStorageBackend,
      mockGetProjectCreationLocation,
      mockSetProjectCreationLocation,
      mockSetProjectDisclosure,
      mockGetWorkspace,
      mockCheckHandlePermission,
      mockRequestHandlePermission,
      mockRepairWorkspaceBindings,
    ]) {
      mock.mockReset();
    }
    mockListProjectManifests.mockResolvedValue({ roots: [], entries: [] });
    /* A deleted directory leaves every later listing: discovery after the delete reads what is still on disk. */
    mockPermanentlyDeleteProjectDirectory.mockImplementation(async ({ projectId, providerBasePath }) => {
      const listed = mockListProjectManifests.getMockImplementation();
      mockListProjectManifests.mockImplementation(async () => {
        const result = (await listed?.()) ?? { roots: [], entries: [] };
        return {
          ...result,
          entries: result.entries.filter(
            (entry) =>
              !('projectId' in entry) ||
              entry.projectId !== projectId ||
              entry.locator.relativeDirectory !== providerBasePath,
          ),
        };
      });
      return { status: 'deleted' };
    });
    mockVerifyProjectRoute.mockResolvedValue({ status: 'discovery-required' });
    mockReadScopedShallowDirectory.mockReset();
    mockReadScopedShallowDirectory.mockRejectedValue(new Error('ENOENT: unreadable'));
    mockReadFile.mockImplementation(async (path: string) => {
      if (path.endsWith('/.tau/library.json')) {
        if (libraryFileContent === undefined) {
          throw new Error(`ENOENT: ${path}`);
        }
        return libraryFileContent;
      }
      return manifestBytes;
    });
    mockCommitPendingProjectDirectory.mockImplementation(async () => {
      phaseOrder.push('commit');
      return { status: 'committed' };
    });
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([]);
    mockSetProjectFileSystemConfig.mockImplementation(recordConfigWrite);
    mockListWorkspaces.mockResolvedValue([]);
    mockGetWorkspace.mockResolvedValue(undefined);
    mockCheckHandlePermission.mockResolvedValue('granted');
    mockRequestHandlePermission.mockResolvedValue(true);
    mockRepairWorkspaceBindings.mockResolvedValue({
      repairedProjectCount: 1,
      removedWorkspaceIds: [testWorkspaceId('disconnected')],
      skipped: [],
    });
    mockGetHomeStorageBackend.mockResolvedValue('opfs');
    mockGetProjectCreationLocation.mockResolvedValue({ location: { kind: 'home' }, repaired: undefined });
    mockSetProjectCreationLocation.mockImplementation(async () => {
      phaseOrder.push('preference');
    });
    mockSetProjectDisclosure.mockImplementation(async () => {
      phaseOrder.push('disclosure-cleanup');
      return true;
    });
    libraryFileContent = undefined;
    projectRootConfigurationListener = undefined;
    workerChangeSubscriptions.clear();
  });

  it.each(['acknowledged', 'rejected'] as const)(
    'should expose discovery and metadata watch failures through a %s retry registration',
    async (outcome) => {
      const first = Promise.withResolvers<void>();
      const second = Promise.withResolvers<void>();
      const retryReady = Promise.withResolvers<void>();
      const watch = vi.spyOn(mockWorkerChangeChannel, 'watchReady');
      watch
        .mockReturnValueOnce({ ready: Promise.resolve(), closed: first.promise, dispose: vi.fn() })
        .mockReturnValueOnce({ ready: Promise.resolve(), closed: second.promise, dispose: vi.fn() })
        .mockReturnValueOnce({
          ready: retryReady.promise,
          closed: new Promise<void>(() => {
            /* Keep the acknowledged watch open until disposal. */
          }),
          dispose: vi.fn(),
        })
        .mockReturnValueOnce({
          ready: retryReady.promise,
          closed: new Promise<void>(() => {
            /* Keep the acknowledged watch open until disposal. */
          }),
          dispose: vi.fn(),
        });
      const view = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
      await act(async () => {
        first.reject(new Error('Discovery disconnected'));
        second.reject(new Error('Metadata disconnected'));
      });
      await waitFor(() => {
        expect(view.result.current.discoveryObservationError).toBe('Observation connection closed.');
        expect(view.result.current.metadataObservationError).toBe('Observation connection closed.');
      });
      const registrations = watch.mock.calls.length;
      act(() => {
        view.result.current.refreshFilesystemObservations();
      });
      await waitFor(() => {
        expect(watch.mock.calls.length).toBe(registrations + 2);
      });
      expect(view.result.current.discoveryObservationError).toBe('Observation connection closed.');
      expect(view.result.current.metadataObservationError).toBe('Observation connection closed.');
      await act(async () => {
        if (outcome === 'acknowledged') {
          retryReady.resolve();
        } else {
          retryReady.reject(new Error('Retry acknowledgement refused'));
        }
      });
      await waitFor(() => {
        if (outcome === 'acknowledged') {
          expect(view.result.current.discoveryObservationError).toBeUndefined();
          expect(view.result.current.metadataObservationError).toBeUndefined();
        } else {
          expect(view.result.current.discoveryObservationError).toBe('Error: Retry acknowledgement refused');
          expect(view.result.current.metadataObservationError).toBe('Error: Retry acknowledgement refused');
        }
      });
      view.unmount();
      watch.mockRestore();
    },
  );

  it('reuses current discovery without verifying the selected target again', async () => {
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    const route = await listedRoute(result.current);
    const scans = mockListProjectManifests.mock.calls.length;
    await expect(result.current.getProjectRouteAccess(routeIdOf(route))).resolves.toMatchObject({ status: 'ready' });
    expect(mockVerifyProjectRoute).not.toHaveBeenCalled();
    expect(mockListProjectManifests).toHaveBeenCalledTimes(scans);
  });

  it('verifies again after the discovery snapshot is invalidated', async () => {
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();
    mockVerifyProjectRoute.mockResolvedValue({ status: 'unavailable' });
    emitWorkerChange('fileDeleted', '/test-project/tau.json');
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
      status: 'unavailable',
    });
    expect(mockVerifyProjectRoute).toHaveBeenCalledExactlyOnceWith({
      routeId: fakeProjectId,
      projectId: fakeProjectId,
    });
  });

  it('opens each of two copies of one project by its own key from current discovery (W7)', async () => {
    mockListProjectManifests.mockResolvedValue({
      roots: [],
      entries: [fakeLocator, { ...fakeLocator, relativeDirectory: 'test-project-copy' }].map((locator) => ({
        status: 'valid',
        projectId: fakeProjectId,
        manifest: projectToManifest(fakeProject),
        locator,
      })),
    });
    mockVerifyProjectRoute.mockResolvedValue({
      status: 'verified',
      project: { projectId: fakeProjectId, manifest: projectToManifest(fakeProject) },
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();
    /* Each directory is its own working copy with its own key: neither answers for the other's route. */
    const routes = [...registeredRows.values()].filter((row) => row.projectId === fakeProjectId);
    expect(routes.map((row) => row.providerBasePath).toSorted()).toEqual(['test-project', 'test-project-copy']);
    expect(new Set(routes.map((row) => row.workingCopyId)).size).toBe(2);
    for (const row of routes) {
      // oxlint-disable-next-line no-await-in-loop -- one route at a time, as a person opens them.
      await expect(result.current.getProjectRouteAccess(row.workingCopyId)).resolves.toMatchObject({
        status: 'ready',
        project: { id: row.workingCopyId },
      });
    }
    expect(mockVerifyProjectRoute).not.toHaveBeenCalled();
  });

  it('admits an exact verified target without scanning the project catalog', async () => {
    mockVerifyProjectRoute.mockResolvedValue({
      status: 'verified',
      project: { projectId: fakeProjectId, manifest: projectToManifest(fakeProject) },
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
      status: 'ready',
      project: { id: fakeProject.id },
    });
    expect(mockVerifyProjectRoute).toHaveBeenCalledWith({ routeId: fakeProjectId, projectId: fakeProjectId });
    expect(mockListProjectManifests).not.toHaveBeenCalled();
  });

  it("should answer a verified minted route with the row's key as its id, as a listing does (W7)", async () => {
    const copyKey = workingCopyIdSchema.parse('wc_verifiedcopyrow000000');
    const copyRow: WorkingCopyRow = {
      workingCopyId: copyKey,
      projectId: fakeProjectId,
      origin: 'discovered',
      backend: 'opfs',
      providerBasePath: 'test-project-copy',
    };
    registeredRows.set(copyKey, copyRow);
    rememberWorkingCopies([copyRow]);
    mockVerifyProjectRoute.mockResolvedValue({
      status: 'verified',
      project: { projectId: fakeProjectId, manifest: projectToManifest(fakeProject) },
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectRouteAccess(copyKey)).resolves.toMatchObject({
      status: 'ready',
      project: { id: copyKey },
    });
    expect(mockVerifyProjectRoute).toHaveBeenCalledWith({ routeId: copyKey, projectId: fakeProjectId });
  });

  it('should answer a minted route whose row is gone as missing, never a parse failure (W7)', async () => {
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectRouteAccess(keyWcRowgonefromstore00000)).resolves.toMatchObject({
      status: 'missing',
    });
    expect(mockVerifyProjectRoute).not.toHaveBeenCalled();
  });

  it('reports a recovery that starts while the routed project is still being read', async () => {
    const begun = Promise.withResolvers<JournaledOperationId>();
    const libraryRead = Promise.withResolvers<ProjectLibraryState | undefined>();
    const deletion = Promise.withResolvers<{ status: 'deleted' }>();
    mockBeginPermanentDeleteProject.mockReturnValueOnce(begun.promise);
    mockPermanentlyDeleteProjectDirectory.mockReturnValueOnce(deletion.promise);
    mockVerifyProjectRoute.mockResolvedValue({
      status: 'verified',
      project: { projectId: fakeProjectId, manifest: projectToManifest(fakeProject) },
    });
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: pendingPermanentDelete.storage.providerBasePath,
    });
    mockGetPendingProjectOperations.mockResolvedValueOnce([]).mockResolvedValue([pendingPermanentDelete]);
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    // The deletion's own discovery pass is over before the route asks for access.
    const deleting = result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id));
    await vi.waitFor(() => {
      expect(mockBeginPermanentDeleteProject).toHaveBeenCalled();
    });
    mockGetProjectLibraryState.mockReturnValueOnce(libraryRead.promise);
    const access = result.current.getProjectRouteAccess(routeIdOf(fakeProject.id));
    await vi.waitFor(() => {
      expect(mockGetProjectLibraryState).toHaveBeenCalled();
    });
    // The recovery starts while the route is still reading the library row.
    begun.resolve(pendingPermanentDelete.operationId);
    await vi.waitFor(() => {
      expect(mockPermanentlyDeleteProjectDirectory).toHaveBeenCalled();
    });
    libraryRead.resolve(migratedLibraryState(fakeProjectId, { lastActivityAt: 10 }));

    await expect(access).resolves.toMatchObject({ status: 'recovering' });
    deletion.resolve({ status: 'deleted' });
    await act(async () => deleting.catch(() => undefined));
  });

  it('retries superseded target verification without publishing its old result', async () => {
    mockVerifyProjectRoute.mockResolvedValueOnce({ status: 'superseded' }).mockResolvedValueOnce({
      status: 'verified',
      project: { projectId: fakeProjectId, manifest: projectToManifest(fakeProject) },
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
      status: 'ready',
    });
    expect(mockVerifyProjectRoute).toHaveBeenCalledTimes(2);
    expect(mockListProjectManifests).not.toHaveBeenCalled();
  });

  it('keeps pending recovery on the discovery path even when the target could verify', async () => {
    mockGetPendingProjectOperations.mockResolvedValue([pendingCreate]);
    mockVerifyProjectRoute.mockResolvedValue({
      status: 'verified',
      project: { projectId: fakeProjectId, manifest: projectToManifest(fakeProject) },
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectRouteAccess(routeIdOf(fakeProject.id));
    expect(mockListProjectManifests).toHaveBeenCalled();
    expect(mockVerifyProjectRoute).not.toHaveBeenCalled();
  });

  it('preserves unavailable selected storage without using catalog fallback', async () => {
    mockVerifyProjectRoute.mockResolvedValue({ status: 'unavailable' });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
      status: 'unavailable',
    });
    expect(mockListProjectManifests).not.toHaveBeenCalled();
  });

  it('publishes connected-workspace projects into the one listing key before resolving', async () => {
    mockIsFileSystemAccessSupported = true;
    mockListProjectManifests.mockResolvedValue(liveWorkspaceDiscovery);
    mockListWorkspaces.mockResolvedValue([
      { workspaceId: testWorkspaceId('live'), name: 'Workshop', slug: 'workshop' },
    ]);
    const { directoryHandle: handle } = liveWorkspaceRoot;
    const { wrapper, queryClient } = createInspectableWrapper();
    const { result } = renderHook(() => useProjectManager(), { wrapper });

    let connected: ConnectedWorkspace | undefined;
    await act(async () => {
      connected = await result.current.connectWorkspace(handle);
    });

    expect(connected).toMatchObject({
      workspace: { workspaceId: testWorkspaceId('live'), name: 'tau-workspace' },
      projectCount: 1,
      minted: true,
    });
    expect(queryClient.getQueryData<ProjectListing>(['projects'])?.projects).toEqual([
      expect.objectContaining({
        projectId: fakeProjectId,
        manifest: projectToManifest(fakeProject),
        slugs: { workspaceSlug: 'workshop', projectSlug: 'test-project' },
      }),
    ]);
    expect(result.current.workspaceConnection).toMatchObject({ phase: 'ready', projectCount: 1 });
  });

  it('should resolve a resumed workspace connection instead of replaying its previous failure', async () => {
    mockIsFileSystemAccessSupported = true;
    mockPickerBackend = 'node';
    mockListWorkspaces.mockResolvedValue([
      { workspaceId: testWorkspaceId('node'), name: 'Workshop', slug: 'workshop', path: nodeWorkspacePath },
    ]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    mockSyncProjectRoots.mockRejectedValueOnce(new Error('Workspace mounting failed.'));

    await act(async () => {
      await expect(result.current.connectWorkspace()).rejects.toThrow('Workspace mounting failed.');
    });
    expect(result.current.workspaceConnection).toMatchObject({ phase: 'failed', retry: 'resume' });

    let connected: ConnectedWorkspace | undefined;
    await act(async () => {
      connected = await result.current.retryWorkspaceConnection();
    });

    expect(connected).toMatchObject({ workspace: { workspaceId: testWorkspaceId('node'), path: nodeWorkspacePath } });
    expect(result.current.workspaceConnection.phase).toBe('ready');
    expect(mockCreateNodeWorkspace).toHaveBeenCalledOnce();
  });

  it('connects a folder picked as an absolute host path', async () => {
    mockIsFileSystemAccessSupported = true;
    mockPickerBackend = 'node';
    const nodeLocator: ProjectLocator = {
      backend: 'node',
      storageRootKey: `node:${nodeWorkspacePath}`,
      relativeDirectory: 'test-project',
      path: nodeWorkspacePath,
    };
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'complete', root: { backend: 'node', path: nodeWorkspacePath } }],
      entries: [
        { status: 'valid', projectId: fakeProjectId, manifest: projectToManifest(fakeProject), locator: nodeLocator },
      ],
    });
    mockListWorkspaces.mockResolvedValue([
      { workspaceId: testWorkspaceId('node'), name: 'Workshop', slug: 'workshop', path: nodeWorkspacePath },
    ]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    let connected: ConnectedWorkspace | undefined;
    await act(async () => {
      connected = await result.current.connectWorkspace();
    });

    expect(mockCreateNodeWorkspace).toHaveBeenCalledWith(nodeWorkspacePath);
    // A folder handed over by the native dialog has no permission to probe.
    expect(mockCheckHandlePermission).not.toHaveBeenCalled();
    expect(connected).toMatchObject({
      workspace: { workspaceId: testWorkspaceId('node'), name: 'Workshop', path: nodeWorkspacePath },
      projectCount: 1,
      minted: true,
    });
    expect(result.current.workspaceConnection).toMatchObject({ phase: 'ready', projectCount: 1 });
    // The discovered project is registered as a working copy at the picked root, not at Home.
    expect(mockRegisterWorkingCopies).toHaveBeenCalledWith([
      expect.objectContaining({
        location: {
          projectId: fakeProjectId,
          backend: 'node',
          path: nodeWorkspacePath,
          providerBasePath: 'test-project',
        },
        origin: 'discovered',
      }),
    ]);
  });

  it('reports catalog counts for the selected workspace instead of Home', async () => {
    mockIsFileSystemAccessSupported = true;
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'complete', root: { backend: 'opfs' } }, ...liveWorkspaceDiscovery.roots],
      entries: [
        { status: 'valid', projectId: fakeProjectId, manifest: projectToManifest(fakeProject), locator: fakeLocator },
        {
          status: 'valid',
          projectId: unrelatedProjectId,
          manifest: projectToManifest(unrelatedProject),
          locator: liveWorkspaceLocator,
        },
      ],
    });
    mockListWorkspaces.mockResolvedValue([
      { workspaceId: testWorkspaceId('live'), name: 'Workshop', slug: 'workshop' },
    ]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    let connected: ConnectedWorkspace | undefined;
    await act(async () => {
      connected = await result.current.connectWorkspace(liveWorkspaceRoot.directoryHandle);
    });

    expect(connected?.projectCount).toBe(1);
    expect(result.current.workspaceConnection).toMatchObject({
      phase: 'ready',
      projectCount: 1,
      candidateCount: 1,
      conflictCount: 0,
    });
  });

  it('reports selected-workspace conflicts instead of a false Home-ready result', async () => {
    mockIsFileSystemAccessSupported = true;
    const staleConfig = {
      projectId: unrelatedProjectId,
      backend: 'webaccess',
      workspaceId: testWorkspaceId('disconnected'),
      providerBasePath: liveWorkspaceLocator.relativeDirectory,
    } as const;
    mockListWorkspaces.mockResolvedValue([
      { workspaceId: testWorkspaceId('disconnected'), name: 'Old Workshop', slug: 'old-workshop' },
      { workspaceId: testWorkspaceId('live'), name: 'Workshop', slug: 'workshop' },
    ]);
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([staleConfig]);
    mockGetProjectFileSystemConfig.mockImplementation(async (projectId: string) =>
      projectId === unrelatedProject.id ? staleConfig : undefined,
    );
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'complete', root: { backend: 'opfs' } }, ...liveWorkspaceDiscovery.roots],
      entries: [
        { status: 'valid', projectId: fakeProjectId, manifest: projectToManifest(fakeProject), locator: fakeLocator },
        {
          status: 'valid',
          projectId: unrelatedProjectId,
          manifest: projectToManifest(unrelatedProject),
          locator: liveWorkspaceLocator,
        },
      ],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () => {
      await result.current.connectWorkspace(liveWorkspaceRoot.directoryHandle);
    });

    expect(result.current.workspaceConnection).toMatchObject({
      phase: 'ready',
      projectCount: 0,
      candidateCount: 1,
      conflictCount: 1,
    });
  });

  it('repairs only fresh unique blocked routes and refreshes roots once', async () => {
    const staleConfig = {
      projectId: fakeProjectId,
      backend: 'webaccess',
      workspaceId: testWorkspaceId('disconnected'),
      providerBasePath: liveWorkspaceLocator.relativeDirectory,
    } as const;
    mockListWorkspaces.mockResolvedValue([
      { workspaceId: testWorkspaceId('disconnected'), name: 'Old Workshop', slug: 'old-workshop' },
      { workspaceId: testWorkspaceId('live'), name: 'Workshop', slug: 'workshop' },
    ]);
    mockGetWorkspace.mockImplementation(async (workspaceId: string) =>
      workspaceId === testWorkspaceId('live')
        ? { workspace: { workspaceId: testWorkspaceId('live') }, handle: liveWorkspaceRoot.directoryHandle }
        : undefined,
    );
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([staleConfig]);
    mockGetProjectFileSystemConfig.mockResolvedValue(staleConfig);
    mockListProjectManifests.mockResolvedValue(liveWorkspaceDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    mockSyncProjectRoots.mockClear();

    const repaired = await result.current.repairWorkspaceBindings(testWorkspaceId('live'));

    expect(mockRepairWorkspaceBindings).toHaveBeenCalledExactlyOnceWith({
      canonicalWorkspaceId: testWorkspaceId('live'),
      repairs: [
        {
          projectId: fakeProjectId,
          workingCopyId: migratedWorkingCopyId(fakeProjectId),
          sourceWorkspaceId: testWorkspaceId('disconnected'),
          providerBasePath: liveWorkspaceLocator.relativeDirectory,
        },
      ],
    });
    expect(repaired.repairedProjectCount).toBe(1);
    expect(mockSyncProjectRoots).toHaveBeenCalledOnce();
  });

  it('coalesces concurrent connection callers into one workspace operation', async () => {
    mockIsFileSystemAccessSupported = true;
    mockListProjectManifests.mockResolvedValue(liveWorkspaceDiscovery);
    mockListWorkspaces.mockResolvedValue([
      { workspaceId: testWorkspaceId('live'), name: 'Workshop', slug: 'workshop' },
    ]);
    const { directoryHandle: handle } = liveWorkspaceRoot;
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    let connections: Array<ConnectedWorkspace | undefined> = [];
    await act(async () => {
      connections = await Promise.all([
        result.current.connectWorkspace(handle),
        result.current.connectWorkspace(handle),
      ]);
    });

    expect(mockCreateWorkspaceConnection).toHaveBeenCalledOnce();
    expect(connections[0]).toEqual(connections[1]);
  });

  it('synchronizes worker roots when another browser context changes project root configuration', async () => {
    renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () => {
      projectRootConfigurationListener?.();
      await Promise.resolve();
    });

    expect(mockSyncProjectRoots).toHaveBeenCalledOnce();
  });

  it.each(['commit', 'roots'] as const)('should quarantine a new project while its %s is incomplete', async (phase) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const hold = async (): Promise<void> => {
      entered.resolve();
      await release.promise;
    };
    const { result, unmount } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();
    if (phase === 'commit') {
      mockCommitPendingProjectDirectory.mockImplementationOnce(async () => {
        await hold();
        return { status: 'committed' };
      });
    } else {
      mockSyncProjectRoots.mockImplementationOnce(hold);
    }
    let creation: Promise<unknown> = Promise.resolve();
    try {
      await act(async () => {
        creation = result.current.createProject({
          project: fakeProject,
          files: {},
          location: { kind: 'home' },
        });
        await entered.promise;
      });
      mockListProjectManifests.mockResolvedValue({
        roots: validProjectDiscovery.roots,
        entries:
          phase === 'commit'
            ? [{ status: 'invalid', locator: fakeLocator, issue: { code: 'manifest-missing' } }]
            : validProjectDiscovery.entries,
      });
      await expect(result.current.getProjectListing()).resolves.toMatchObject({ projects: [], conflicts: [] });
      mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
      await act(async () => {
        release.resolve();
        await creation;
      });
      await expect(result.current.getProjectListing()).resolves.toMatchObject({
        projects: [expect.objectContaining({ projectId: fakeProjectId })],
        conflicts: [],
        recoveries: [],
      });
    } finally {
      release.resolve();
      await creation;
      unmount();
    }
  });

  it('replays journaled storage without consulting or changing creation preference', async () => {
    mockGetPendingProjectOperations.mockResolvedValue([pendingCreate]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();

    await vi.waitFor(() => {
      expect(mockCompletePending).toHaveBeenCalledWith(operationId);
    });
    expect(mockGetProjectCreationLocation).not.toHaveBeenCalled();
    expect(mockSetProjectCreationLocation).not.toHaveBeenCalled();
  });

  it('should use the completed bootstrap scan for the first project listing', async () => {
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectListing()).resolves.toMatchObject({
      projects: [{ projectId: fakeProjectId, manifest: projectToManifest(fakeProject) }],
    });

    expect(mockGetPendingProjectOperations).toHaveBeenCalledOnce();
    expect(mockListProjectManifests).toHaveBeenCalledOnce();
  });

  it('should share the completed bootstrap scan between concurrent initial listing callers', async () => {
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const [first, second] = await Promise.all([
      result.current.getProjectListing(),
      result.current.getProjectListing({ includeDeleted: true }),
    ]);

    expect(first.projects).toHaveLength(1);
    expect(second.projects).toHaveLength(1);
    expect(mockGetPendingProjectOperations).toHaveBeenCalledOnce();
    expect(mockListProjectManifests).toHaveBeenCalledOnce();
  });

  it('should retry an initial listing when a manifest change supersedes bootstrap discovery', async () => {
    const scanStarted = Promise.withResolvers<void>();
    const releaseScan = Promise.withResolvers<void>();
    mockListProjectManifests
      .mockImplementationOnce(async () => {
        scanStarted.resolve();
        await releaseScan.promise;
        return validProjectDiscovery;
      })
      .mockResolvedValue({ roots: validProjectDiscovery.roots, entries: [] });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const listing = result.current.getProjectListing();
    try {
      await scanStarted.promise;
      act(() => {
        emitWorkerChange('fileDeleted', '/test-project/tau.json');
      });
    } finally {
      releaseScan.resolve();
    }

    await expect(listing).resolves.toMatchObject({ projects: [] });
    expect(mockListProjectManifests).toHaveBeenCalledTimes(2);
  });

  it('should retry a listing when a manifest change occurs during library enrichment', async () => {
    const enrichmentStarted = Promise.withResolvers<void>();
    const releaseEnrichment = Promise.withResolvers<void>();
    mockListProjectManifests
      .mockResolvedValueOnce(validProjectDiscovery)
      .mockResolvedValue({ roots: validProjectDiscovery.roots, entries: [] });
    mockGetProjectLibraryStates.mockImplementationOnce(async (projectIds) => {
      enrichmentStarted.resolve();
      await releaseEnrichment.promise;
      return (projectIds ?? []).map((projectId) => migratedLibraryState(projectId, { lastActivityAt: 10 }));
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const listing = result.current.getProjectListing();
    try {
      await enrichmentStarted.promise;
      act(() => {
        emitWorkerChange('fileDeleted', '/test-project/tau.json');
      });
    } finally {
      releaseEnrichment.resolve();
    }

    await expect(listing).resolves.toMatchObject({ projects: [] });
    expect(mockListProjectManifests).toHaveBeenCalledTimes(2);
  });

  it('should retry bootstrap after a failed pending-operation read', async () => {
    mockGetPendingProjectOperations.mockRejectedValueOnce(new Error('journal unavailable'));
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectListing()).rejects.toThrow('journal unavailable');
    await expect(result.current.getProjectListing()).resolves.toMatchObject({
      projects: [{ projectId: fakeProjectId }],
    });

    expect(mockGetPendingProjectOperations).toHaveBeenCalledTimes(2);
    expect(mockListProjectManifests).toHaveBeenCalledOnce();
  });

  it('reuses bootstrap discovery for route access and refreshes after a manifest change', async () => {
    keepMigratedRow();
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
      status: 'ready',
      project: fakeProject,
    });
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
      status: 'ready',
    });
    expect(mockListProjectManifests).toHaveBeenCalledOnce();

    mockListProjectManifests.mockResolvedValue({ roots: [], entries: [] });
    emitWorkerChange('fileDeleted', '/test-project/tau.json');
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
      status: 'missing',
    });

    expect(mockGetPendingProjectOperations).toHaveBeenCalledOnce();
    expect(mockListProjectManifests).toHaveBeenCalledTimes(2);
  });

  it('waits for a journaled project route before reading its manifest', async () => {
    let resolveCommit!: () => void;
    mockGetPendingProjectOperations.mockResolvedValue([pendingCreate]);
    mockCommitPendingProjectDirectory.mockImplementationOnce(
      async () =>
        new Promise<{ status: 'committed' }>((resolve) => {
          resolveCommit = () => {
            resolve({ status: 'committed' });
          };
        }),
    );
    mockReadFile.mockImplementation(async (path: string) => {
      if (path.endsWith('/tau.json') && !phaseOrder.includes('roots')) {
        throw new Error('ROOT_UNAVAILABLE');
      }
      return manifestBytes;
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const project = result.current.getProject(routeIdOf(fakeProject.id));
    await vi.waitFor(() => {
      expect(mockCommitPendingProjectDirectory).toHaveBeenCalledOnce();
    });
    resolveCommit();

    await expect(project).resolves.toEqual(fakeProject);
  });

  it('opens a route at its own copy when another directory holds the same project (W7)', async () => {
    keepMigratedRow();
    const duplicateLocator: ProjectLocator = {
      ...fakeLocator,
      relativeDirectory: 'test-project-copy',
    };
    mockListProjectManifests.mockResolvedValue({
      roots: [],
      entries: [
        {
          status: 'valid',
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          locator: fakeLocator,
        },
        {
          status: 'valid',
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          locator: duplicateLocator,
        },
      ],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
      status: 'ready',
      project: { id: fakeProject.id },
    });
    /* The other directory is a copy of its own, registered under a minted key. */
    expect(mockRegisterWorkingCopies).toHaveBeenCalledWith([
      expect.objectContaining({
        location: expect.objectContaining({ providerBasePath: 'test-project-copy' }) as unknown,
      }),
    ]);
  });

  it('classifies a configured project on an inaccessible root as unavailable', async () => {
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: 'test-project',
    });
    mockListProjectManifests.mockResolvedValue({
      entries: [],
      roots: [
        {
          status: 'inaccessible',
          root: { backend: 'opfs' },
          reason: 'permission denied',
        },
      ],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
      status: 'unavailable',
    });
  });

  it('keeps the row on a known workspace omitted from discovery and registers another directory as a copy of its own (W7)', async () => {
    const configured = {
      projectId: fakeProjectId,
      backend: 'webaccess',
      workspaceId: testWorkspaceId('unavailable'),
      providerBasePath: 'original',
    } as const;
    mockListWorkspaces.mockResolvedValue([{ workspaceId: testWorkspaceId('unavailable') }]);
    mockGetProjectFileSystemConfig.mockResolvedValue(configured);
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([configured]);
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const listing = await result.current.getProjectListing();
    expect(listing).toMatchObject({ projects: [{ projectId: fakeProjectId, locator: fakeLocator }], conflicts: [] });
    /* Never re-pointed: the Home directory is a working copy of its own, under a key of its own. */
    expect(listing.projects[0]?.library.workingCopyId).not.toBe(migratedWorkingCopyId(fakeProjectId));
    expect(mockSetProjectFileSystemConfig).not.toHaveBeenCalled();
    expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
  });

  it('never re-points a row whose known workspace root is inaccessible: another directory is a copy of its own (W7)', async () => {
    const configured = {
      projectId: fakeProjectId,
      backend: 'webaccess',
      workspaceId: testWorkspaceId('live'),
      providerBasePath: 'original',
    } as const;
    mockListWorkspaces.mockResolvedValue([{ workspaceId: testWorkspaceId('live') }]);
    mockGetProjectFileSystemConfig.mockResolvedValue(configured);
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([configured]);
    mockListProjectManifests.mockResolvedValue({
      roots: [
        { status: 'inaccessible', root: liveWorkspaceRoot, reason: 'permission denied' },
        ...validProjectDiscovery.roots,
      ],
      entries: validProjectDiscovery.entries,
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const listing = await result.current.getProjectListing();
    expect(listing).toMatchObject({ projects: [{ projectId: fakeProjectId, locator: fakeLocator }], conflicts: [] });
    expect(listing.projects[0]?.library.workingCopyId).not.toBe(migratedWorkingCopyId(fakeProjectId));
    expect(mockSetProjectFileSystemConfig).not.toHaveBeenCalled();
    expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
  });

  it('restores a library whose configs cite a workspace that no longer exists (eviction incident repro)', async () => {
    const dangling = {
      projectId: fakeProjectId,
      backend: 'webaccess',
      workspaceId: testWorkspaceId('evicted'),
      providerBasePath: liveWorkspaceLocator.relativeDirectory,
    } as const;
    mockListWorkspaces.mockResolvedValue([{ workspaceId: testWorkspaceId('live') }]);
    mockGetProjectFileSystemConfig.mockResolvedValue(dangling);
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([dangling]);
    mockListProjectManifests.mockResolvedValue(liveWorkspaceDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectListing()).resolves.toMatchObject({
      projects: [{ projectId: fakeProjectId, manifest: projectToManifest(fakeProject) }],
      conflicts: [],
    });
    /* The dangling row is re-pointed and keeps its key (OQ23): no second row. */
    expect(mockSetProjectFileSystemConfig).toHaveBeenCalledWith({
      projectId: fakeProjectId,
      workingCopyId: migratedWorkingCopyId(fakeProjectId),
      origin: 'migrated',
      backend: 'webaccess',
      workspaceId: testWorkspaceId('live'),
      providerBasePath: liveWorkspaceLocator.relativeDirectory,
    });
    expect(mockRegisterWorkingCopies).not.toHaveBeenCalled();
    expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
  });

  it('carries the workspace display name into project listings', async () => {
    mockListWorkspaces.mockResolvedValue([
      { workspaceId: testWorkspaceId('live'), name: 'Workshop', slug: 'workshop' },
    ]);
    mockListProjectManifests.mockResolvedValue(liveWorkspaceDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectListing()).resolves.toMatchObject({
      projects: [
        {
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          workspaceName: 'Workshop',
          slugs: { workspaceSlug: 'workshop', projectSlug: 'test-project' },
        },
      ],
    });
  });

  it('lists two directories of one id as two working copies, and an unrelated directory beside a kept row as its own (W7)', async () => {
    const configured = {
      projectId: unrelatedProjectId,
      backend: 'webaccess',
      workspaceId: testWorkspaceId('unavailable'),
      providerBasePath: 'original-1',
    } as const;
    mockListWorkspaces.mockResolvedValue([{ workspaceId: testWorkspaceId('unavailable') }]);
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([configured]);
    mockGetProjectFileSystemConfig.mockImplementation(async (projectId: string) =>
      projectId === unrelatedProject.id ? configured : undefined,
    );
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'complete', root: { backend: 'opfs' } }],
      entries: [
        { status: 'valid', projectId: fakeProjectId, manifest: projectToManifest(fakeProject), locator: fakeLocator },
        {
          status: 'valid',
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          locator: { ...fakeLocator, relativeDirectory: 'copy' },
        },
        {
          status: 'valid',
          projectId: unrelatedProjectId,
          manifest: projectToManifest(unrelatedProject),
          locator: unrelatedLocator,
        },
      ],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const listing = await result.current.getProjectListing();
    /* Neither a duplicate id nor a row away blocks a directory now: each is a working copy under its own key. */
    expect(listing.conflicts).toEqual([]);
    expect(listing.projects.map((entry) => entry.locator.relativeDirectory).toSorted()).toEqual([
      'copy',
      'test-project',
      'unrelated-project',
    ]);
    expect(new Set(listing.projects.map((entry) => entry.library.workingCopyId)).size).toBe(3);
    expect(listing.projects.map((entry) => entry.library.workingCopyId)).not.toContain(unrelatedProject.id);
  });

  describe('tau.json failure recovery', () => {
    const copyLocator: ProjectLocator = { ...fakeLocator, relativeDirectory: 'test-project-copy' };
    const boundToOriginal: ProjectFileSystemConfig = {
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: fakeLocator.relativeDirectory,
    };
    const encode = (value: unknown): Uint8Array<ArrayBuffer> => new TextEncoder().encode(JSON.stringify(value));

    /* A Finder copy must not brick the original: the route binding names it (R7). */
    it('keeps the directory its route binds open when a copy of it appears', async () => {
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([boundToOriginal]);
      mockListProjectManifests.mockResolvedValue({
        roots: [{ status: 'complete', root: { backend: 'opfs' } }],
        entries: [
          {
            status: 'valid',
            projectId: fakeProjectId,
            manifest: projectToManifest(fakeProject),
            locator: fakeLocator,
          },
          {
            status: 'valid',
            projectId: fakeProjectId,
            manifest: projectToManifest(fakeProject),
            locator: copyLocator,
          },
        ],
      });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
        status: 'ready',
        project: { id: fakeProject.id },
      });
      const listing = await result.current.getProjectListing();
      /* The copy is a working copy of its own, held from the cloud as a byte copy (OQ20), not a conflict. */
      expect(listing.conflicts).toEqual([]);
      const copy = listing.projects.find((entry) => entry.locator.relativeDirectory === copyLocator.relativeDirectory);
      expect(copy?.library.workingCopyId).not.toBe(migratedWorkingCopyId(fakeProjectId));
      expect(mockRegisterWorkingCopies).toHaveBeenCalledWith([
        expect.objectContaining({
          location: expect.objectContaining({ providerBasePath: copyLocator.relativeDirectory }) as unknown,
          cloudHeld: expect.anything() as unknown,
        }),
      ]);
    });

    it('keeps a route whose directory carries its own identity, or none it can read', async () => {
      const unreadableLocator: ProjectLocator = { ...fakeLocator, relativeDirectory: 'unreadable' };
      const unreadableId = exampleId(projectIdSchema, 'proj_uuuuuuuuuuuuuuuuuuuuu');
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([
        boundToOriginal,
        { projectId: unreadableId, backend: 'opfs', providerBasePath: unreadableLocator.relativeDirectory },
      ]);
      mockListProjectManifests.mockResolvedValue({
        roots: [{ status: 'complete', root: { backend: 'opfs' } }],
        entries: [
          {
            status: 'valid',
            projectId: fakeProjectId,
            manifest: projectToManifest(fakeProject),
            locator: fakeLocator,
          },
          { status: 'invalid', locator: unreadableLocator, issue: { code: 'identity-unavailable', message: 'busy' } },
        ],
      });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await result.current.getProjectListing();

      expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
      expect(mockDeleteProjectResources).not.toHaveBeenCalled();
    });

    it('restores the id a route last bound when adopting its identity-less directory', async () => {
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([boundToOriginal]);
      mockListProjectManifests.mockResolvedValue({
        roots: [{ status: 'complete', root: { backend: 'opfs' } }],
        entries: [
          {
            status: 'adoption-required',
            manifest: {
              $schema: fakeProject.$schema,
              name: 'test-project',
              description: '',
              tags: [],
              assets: fakeProject.assets,
            },
            locator: fakeLocator,
            issue: { code: 'manifest-missing' },
          },
        ],
      });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await result.current.adoptProject(fakeLocator);

      expect(mockAdoptProjectDirectory).toHaveBeenCalledExactlyOnceWith(fakeLocator, { id: fakeProject.id });
    });

    /* Fast-path FW2 (A1): the page no longer decides from a listing whether another directory claims the remembered
     * id; it hands the id to the authority, which restores it only when `verifyAbsent` reads no other directory
     * carrying it under the project's lock, and mints otherwise (packages/filesystem project-directory-index tests). */
    it('hands the remembered id to the authority to decide even when a listing shows it claimed', async () => {
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([boundToOriginal]);
      mockListProjectManifests.mockResolvedValue({
        roots: [{ status: 'complete', root: { backend: 'opfs' } }],
        entries: [
          {
            status: 'adoption-required',
            manifest: {
              $schema: fakeProject.$schema,
              name: 'test-project',
              description: '',
              tags: [],
              assets: fakeProject.assets,
            },
            locator: fakeLocator,
            issue: { code: 'manifest-missing' },
          },
          {
            status: 'valid',
            projectId: fakeProjectId,
            manifest: projectToManifest(fakeProject),
            locator: copyLocator,
          },
        ],
      });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await result.current.adoptProject(fakeLocator);

      expect(mockAdoptProjectDirectory).toHaveBeenCalledExactlyOnceWith(fakeLocator, { id: fakeProject.id });
    });

    /* The incident bytes: an extra asset key beside an intact identity. */
    it('refuses to write over a degraded manifest until an explicit Repair canonicalizes it', async () => {
      mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
      manifestBytes = encode({ ...fakeProject, assets: { ...fakeProject.assets, second: { entryPath: 'second.cs' } } });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await expect(result.current.getProject(routeIdOf(fakeProject.id))).resolves.toEqual(fakeProject);
      await expect(result.current.updateProject(routeIdOf(fakeProject.id), { name: 'Renamed' })).rejects.toThrow(
        'tau.json needs repair',
      );
      expect(mockWriteFile).not.toHaveBeenCalled();

      await expect(result.current.repairProject(routeIdOf(fakeProject.id))).resolves.toEqual(fakeProject);
      expect(mockWriteFile).toHaveBeenCalledExactlyOnceWith(
        `/projects/${fakeProject.id}/tau.json`,
        serializeProjectManifest(projectToManifest(fakeProject)),
      );
    });

    it('offers no Repair for a JSON syntax error, whose defaults would erase recoverable text', async () => {
      mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
      manifestBytes = new TextEncoder().encode(
        `{"$schema": "${fakeProject.$schema}", "id": "${fakeProject.id}", "name": "Test",`,
      );
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await expect(result.current.repairProject(routeIdOf(fakeProject.id))).rejects.toThrow('not valid JSON');
      expect(mockWriteFile).not.toHaveBeenCalled();
    });
  });

  it('should refuse an established route when its generated identity conflicts', async () => {
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: fakeLocator.relativeDirectory,
    });
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'complete', root: { backend: 'opfs' } }],
      entries: [
        {
          status: 'invalid',
          locator: fakeLocator,
          issue: { code: 'identity-conflict', expectedProjectId: fakeProjectId, actualProjectId: unrelatedProjectId },
        },
      ],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
      status: 'conflict',
    });
    expect(mockDeleteProjectResources).not.toHaveBeenCalled();
  });

  it('keeps a config whose directory is discovered but unreadable', async () => {
    const configured = {
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: fakeLocator.relativeDirectory,
    } as const;
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([configured]);
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'complete', root: { backend: 'opfs' } }],
      entries: [
        { status: 'invalid', locator: fakeLocator, issue: { code: 'manifest-unreadable', message: 'storage error' } },
      ],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await result.current.getProjectListing();
    expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
    expect(mockDeleteProjectResources).not.toHaveBeenCalled();
  });

  /*
   * Review M4 and the fast-path W7 slot: a row the pass does not find is dropped only when storage's probe of its own
   * place reads it vacant. A probe that fails or cannot decide keeps the row, and never fails the pass.
   */
  describe('the drop rows take their vacancy from a probe', () => {
    const orphanConfig = (projectId: string): ProjectFileSystemConfig => ({
      projectId: exampleId(projectIdSchema, projectId),
      backend: 'opfs',
      providerBasePath: `gone-${projectId}`,
    });
    const emptyDiscovery: ProjectDiscoveryResult = {
      roots: [{ status: 'complete', root: { backend: 'opfs' } }],
      entries: [],
    };
    const probesOfRows = (): unknown[] =>
      mockProbeProjectDirectories.mock.calls.filter(([request]) =>
        (request.locators ?? []).some((locator: ProjectLocator) => locator.relativeDirectory.startsWith('gone-')),
      );
    afterEach(() => {
      mockProbeProjectDirectories.mockImplementation(probeFromDiscovery);
    });

    it('should keep a row whose probe rejected and still publish the listing', async () => {
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([orphanConfig(fakeProject.id)]);
      mockListProjectManifests.mockResolvedValue(emptyDiscovery);
      mockProbeProjectDirectories.mockRejectedValueOnce(new Error('The worker went away.'));
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await expect(result.current.getProjectListing()).resolves.toBeDefined();
      expect(mockDeleteProjectResources).not.toHaveBeenCalled();
      expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
    });

    it("should clear a dropped row's cloud intent with its device state", async () => {
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([orphanConfig(fakeProject.id)]);
      mockListProjectManifests.mockResolvedValue(emptyDiscovery);
      tauCloudIntent.set(routeIdOf(fakeProject.id), 'noticed', fakeProjectId);
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await result.current.getProjectListing();

      expect(mockDeleteProjectResources).toHaveBeenCalledWith(fakeProject.id);
      expect(tauCloudIntent.get(routeIdOf(fakeProject.id))).toBeUndefined();
    });

    it('should probe one project id at a time', async () => {
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([
        orphanConfig(fakeProject.id),
        orphanConfig(unrelatedProject.id),
      ]);
      mockListProjectManifests.mockResolvedValue(emptyDiscovery);
      let inFlight = 0;
      let mostInFlight = 0;
      mockProbeProjectDirectories.mockImplementation(async (request) => {
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        await new Promise((resolve) => {
          setTimeout(resolve, 1);
        });
        inFlight -= 1;
        return probeFromDiscovery(request);
      });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await result.current.getProjectListing();

      expect(probesOfRows()).toHaveLength(2);
      expect(mostInFlight).toBe(1);
      expect(mockDeleteProjectFileSystemConfig.mock.calls.map(([key]) => key).toSorted()).toEqual(
        [fakeProject.id, unrelatedProject.id].toSorted(),
      );
    });

    it('should keep a row its probe could not decide, unknown never being absent', async () => {
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([orphanConfig(fakeProject.id)]);
      mockListProjectManifests.mockResolvedValue(emptyDiscovery);
      mockProbeProjectDirectories.mockImplementation(async (request) => ({
        locations: (request.locators ?? []).map((locator: ProjectLocator) => ({ locator, status: 'unknown' })),
      }));
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await result.current.getProjectListing();

      expect(probesOfRows().length).toBeGreaterThan(0);
      expect(mockDeleteProjectResources).not.toHaveBeenCalled();
      expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
    });
  });

  it('deletes a config with no discovered directory under a complete root', async () => {
    const configured = {
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: fakeLocator.relativeDirectory,
    } as const;
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([configured]);
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'complete', root: { backend: 'opfs' } }],
      entries: [],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await result.current.getProjectListing();
    expect(mockDeleteProjectFileSystemConfig).toHaveBeenCalledWith(fakeProject.id);
    // Keyed rows (chats/editor/library) must not outlive the config they belong to.
    expect(mockDeleteProjectResources).toHaveBeenCalledWith(fakeProject.id);
  });

  it('bounds actual metadata I/O across Query cancellation and drains one latest trailing read', async () => {
    const { wrapper, queryClient } = createInspectableWrapper();
    const { result } = renderHook(() => useProjectManager(), { wrapper });
    const replies: Array<ReturnType<typeof Promise.withResolvers<ChatRecord[]>>> = [];
    let active = 0;
    let maxActive = 0;
    mockReadChatRecords.mockImplementation(async () => {
      const reply = Promise.withResolvers<ChatRecord[]>();
      replies.push(reply);
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        return await reply.promise;
      } finally {
        active--;
      }
    });
    const key = ['chats', fakeCopy, 'records', 'held-owner'];
    const query = new QueryObserver(queryClient, {
      queryKey: key,
      queryFn: async ({ signal }) => {
        const records = await result.current.getChatRecordsForResource(fakeCopy);
        signal.throwIfAborted();
        return records;
      },
    });
    const values: Array<ChatRecord[] | undefined> = [];
    const unsubscribe = query.subscribe((snapshot) => {
      values.push(snapshot.data);
    });
    const record = (name: string): ChatRecord => ({
      id: chatNameSchema.parse('c'),
      resourceId: fakeProjectId,
      name,
      createdAt: 1,
      updatedAt: 2,
    });
    try {
      await waitFor(() => {
        expect(replies).toHaveLength(1);
      });
      await act(async () => {
        replies[0]!.resolve([record('Seed')]);
      });
      await waitFor(() => {
        expect(queryClient.getQueryData<ChatRecord[]>(key)?.[0]?.name).toBe('Seed');
      });
      act(() => {
        emitWorkerChange('fileWritten', `/projects/${fakeCopy}/.tau/chats/c/chat.json`);
      });
      await waitFor(() => {
        expect(replies).toHaveLength(2);
      });
      for (let tick = 0; tick < 5; tick++) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- Separate event turns reproduce cancellation before non-abortable metadata bytes settle.
        await act(async () => {
          emitWorkerChange('fileWritten', `/projects/${fakeCopy}/.tau/chats/c/chat.json`);
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
          });
        });
      }
      expect(replies).toHaveLength(2);
      expect(active).toBe(1);
      expect(maxActive).toBe(1);
      expect(queryClient.getQueryData<ChatRecord[]>(key)?.[0]?.name).toBe('Seed');
      await act(async () => {
        replies[1]!.resolve([record('Canceled stale bytes')]);
      });
      await waitFor(() => {
        expect(replies).toHaveLength(3);
      });
      expect(values.some((records) => records?.[0]?.name === 'Canceled stale bytes')).toBe(false);
      await act(async () => {
        replies[2]!.resolve([record('Latest')]);
      });
      await waitFor(() => {
        expect(queryClient.getQueryData<ChatRecord[]>(key)?.[0]?.name).toBe('Latest');
      });
      expect(maxActive).toBe(1);
      expect(mockReadChatRecords).toHaveBeenCalledTimes(3);
    } finally {
      for (const reply of replies) {
        reply.resolve([]);
      }
      unsubscribe();
      queryClient.clear();
      mockReadChatRecords.mockImplementation(async () => []);
    }
  });

  it('awaits held discovery refetch work and drains one trailing burst', async () => {
    const { wrapper, queryClient } = createInspectableWrapper();
    const held = Promise.withResolvers<void>();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(async (filter) => {
      if (filter?.queryKey?.[0] === 'projects') {
        await held.promise;
      }
    });
    renderHook(() => useProjectManager(), { wrapper });
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      emitWorkerChange('fileWritten', '/first/tau.json');
    });
    await waitFor(() => {
      expect(invalidate.mock.calls.filter(([filter]) => filter?.queryKey?.[0] === 'projects')).toHaveLength(1);
    });
    for (let index = 0; index < 8; index++) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Distinct event turns must occur while the real refetch remains held.
      await act(async () => {
        emitWorkerChange('fileWritten', `/later-${index}/tau.json`);
        await Promise.resolve();
      });
    }
    expect(invalidate.mock.calls.filter(([filter]) => filter?.queryKey?.[0] === 'projects')).toHaveLength(1);
    await act(async () => {
      held.resolve();
    });
    await waitFor(() => {
      expect(invalidate.mock.calls.filter(([filter]) => filter?.queryKey?.[0] === 'projects')).toHaveLength(2);
    });
  });

  it('invalidates chat metadata precisely while keeping local and foreign logs separate', async () => {
    const { wrapper, queryClient } = createInspectableWrapper();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    renderHook(() => useProjectManager(), { wrapper });
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      emitWorkerChange('fileWritten', '/projects/p/.tau/chats/c/chat.json');
    });
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['chat', 'c'] }, { cancelRefetch: false });
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['chats', 'p'] }, { cancelRefetch: false });
    invalidate.mockClear();
    await act(async () => {
      emitWorkerChange('fileWritten', '/projects/p/.tau/chats/c/events/local.jsonl');
      emitWorkerChange('fileWritten', '/projects/p/.tau/chats/c/events/foreign.jsonl');
      await Promise.resolve();
    });
    expect(invalidate).not.toHaveBeenCalled();
    act(() => {
      for (const listener of nativeWatches) {
        listener({ type: 'reset' });
      }
    });
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['chats'] }, { cancelRefetch: false });
    });
  });

  it('should observe project chat metadata through its actual captured mount while Home remains isolated', async () => {
    const registry = new ProviderRegistry();
    const scope = { backend: 'memory', storageRootKey: 'memory:project-metadata-observation' } as const;
    const provider = await registry.getProvider(scope);
    const mounts = new MountTable();
    mounts.mount('/', provider, { class: 'authored', ...scope });
    const service = new WorkspaceFileService({
      providerRegistry: registry,
      resourceQueue: new ResourceQueue(),
      eventBus: new ChangeEventBus(),
      mountTable: mounts,
    });
    await service.configureProjectRoots({
      projects: [
        {
          routeId: migratedWorkingCopyId(fakeProjectId),
          projectId: fakeProjectId,
          ...scope,
          providerBasePath: 'physical-metadata-project',
        },
      ],
      roots: [],
    });
    const home = service.createRootedFileSystem('/');
    const project = service.createRootedFileSystem(`/projects/${fakeProject.id}`);
    const homeEvents: WatchEvent[] = [];
    const projectEvents: WatchEvent[] = [];
    const stopHome = home.watch({ paths: [''], recursive: true }, (event) => homeEvents.push(event));
    const stopProject = project.watch({ paths: [''], recursive: true }, (event) => projectEvents.push(event));
    const closed = new Promise<void>(() => {
      /* The fixture keeps the acknowledged watch open. */
    });
    const rootWatch = vi.spyOn(mockWorkerChangeChannel, 'watchReady').mockImplementation((request, listener) => ({
      ready: Promise.resolve(),
      closed,
      dispose: home.watch(request, listener),
    }));
    mockWatchRecordFile.mockImplementation((absolute, listener, options) => {
      const { root, path } = rootedPathOf(absolute);
      return {
        ready: Promise.resolve(),
        closed,
        dispose: service.createRootedFileSystem(root).watch({ paths: [path], ...options }, listener),
      };
    });
    const { wrapper, queryClient } = createInspectableWrapper();
    queryClient.setQueryData<ProjectListing>(['projects'], {
      projects: [
        {
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          library: migratedLibraryState(fakeProjectId, { lastActivityAt: 1 }),
          locator: fakeLocator,
        },
      ],
      conflicts: [],
      recoveries: [],
      workspaceBindingRepairs: [],
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const view = renderHook(() => useProjectManager(), { wrapper });
    const unmountReaders = mountChatReaders(queryClient, [fakeProject.id]);
    try {
      await waitFor(() => {
        expect(mockWatchRecordFile).toHaveBeenCalled();
      });
      await act(async () => {
        await Promise.resolve();
      });
      await act(async () => {
        await project.writeFile('.tau/chats/c/chat.json', '{"name":"Current metadata"}');
      });
      await waitFor(() => {
        expect(projectEvents).toContainEqual({ type: 'change', path: '.tau/chats/c/chat.json' });
      });
      expect(homeEvents).toEqual([]);
      expect(
        new TextDecoder().decode(await provider.readFile('physical-metadata-project/.tau/chats/c/chat.json')),
      ).toBe('{"name":"Current metadata"}');
      await waitFor(() => {
        expect(invalidate).toHaveBeenCalledWith({ queryKey: ['chat', 'c'] }, { cancelRefetch: false });
      });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['chats', fakeProject.id] }, { cancelRefetch: false });
    } finally {
      unmountReaders();
      view.unmount();
      stopHome();
      stopProject();
      rootWatch.mockRestore();
      mockWatchRecordFile.mockImplementation(recordWatch);
      queryClient.clear();
      service.dispose();
    }
  });

  it.each(['initial', 'added'] as const)(
    'should hold metadata reads until the %s project watch acknowledges registration',
    async (membership) => {
      const ready = Promise.withResolvers<void>();
      mockWatchRecordFile.mockReturnValue({
        ready: ready.promise,
        closed: new Promise<void>(() => {
          /* The fixture keeps the acknowledged watch open. */
        }),
        dispose: vi.fn(),
      });
      const { wrapper, queryClient } = createInspectableWrapper();
      const listing: ProjectListing = {
        projects: [
          {
            projectId: fakeProjectId,
            manifest: projectToManifest(fakeProject),
            library: migratedLibraryState(fakeProjectId, { lastActivityAt: 1 }),
            locator: fakeLocator,
          },
        ],
        conflicts: [],
        recoveries: [],
        workspaceBindingRepairs: [],
      };
      queryClient.setQueryData<ProjectListing>(
        ['projects'],
        membership === 'initial' ? listing : { ...listing, projects: [] },
      );
      const view = renderHook(() => useProjectManager(), { wrapper });
      let pending: Promise<ChatRecord[]> | undefined;
      try {
        if (membership === 'added') {
          await act(async () => {
            await Promise.resolve();
          });
          expect(mockWatchRecordFile).not.toHaveBeenCalled();
          act(() => {
            queryClient.setQueryData<ProjectListing>(['projects'], listing);
          });
        }
        /* No reader is mounted, so the read itself opens the project's watch (FW6) and waits on its registration. */
        act(() => {
          pending = view.result.current.getChatRecordsForResource(fakeCopy);
        });
        await waitFor(() => {
          expect(mockWatchRecordFile).toHaveBeenCalled();
        });
        await act(async () => {
          await Promise.resolve();
        });
        expect(mockReadChatRecords).not.toHaveBeenCalled();
        await act(async () => {
          ready.resolve();
          await pending;
        });
        expect(mockReadChatRecords).toHaveBeenCalledOnce();
      } finally {
        ready.resolve();
        await pending;
        view.unmount();
        queryClient.clear();
        mockWatchRecordFile.mockImplementation(recordWatch);
      }
    },
  );

  it.each(['held', 'failed'] as const)(
    'should keep healthy project metadata independent of a %s sibling watch',
    async (failure) => {
      const siblingReady = Promise.withResolvers<void>();
      let healthyListener: ((event: WatchEvent) => void) | undefined;
      mockWatchRecordFile.mockImplementation((path, listener) => {
        if (path.includes(fakeProject.id)) {
          healthyListener = listener;
        }
        return {
          ready: path.includes(unrelatedProject.id) ? siblingReady.promise : Promise.resolve(),
          closed: new Promise<void>(() => {
            /* The fixture keeps the acknowledged watch open. */
          }),
          dispose: vi.fn(),
        };
      });
      const { wrapper, queryClient } = createInspectableWrapper();
      queryClient.setQueryData<ProjectListing>(['projects'], {
        projects: [
          {
            projectId: fakeProjectId,
            manifest: projectToManifest(fakeProject),
            library: migratedLibraryState(fakeProjectId, { lastActivityAt: 1 }),
            locator: fakeLocator,
          },
          {
            projectId: unrelatedProjectId,
            manifest: projectToManifest(unrelatedProject),
            library: migratedLibraryState(unrelatedProjectId, { lastActivityAt: 1 }),
            locator: unrelatedLocator,
          },
        ],
        conflicts: [],
        recoveries: [],
        workspaceBindingRepairs: [],
      });
      const view = renderHook(() => useProjectManager(), { wrapper });
      const unmountReaders = mountChatReaders(queryClient, [fakeProject.id, unrelatedProject.id]);
      let pending: Promise<ChatRecord[]> | undefined;
      try {
        await waitFor(() => {
          expect(mockWatchRecordFile).toHaveBeenCalledTimes(2);
        });
        if (failure === 'failed') {
          await act(async () => {
            siblingReady.reject(new Error('Sibling watch refused'));
          });
        }
        act(() => {
          pending = view.result.current.getChatRecordsForResource(fakeCopy);
        });
        const settled = Promise.allSettled(pending ? [pending] : []);
        await waitFor(() => {
          expect(mockReadChatRecords).toHaveBeenCalledOnce();
        });
        await expect(pending).resolves.toEqual([]);
        await settled;
        const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
        act(() => {
          healthyListener?.({ type: 'change', path: '.tau/chats/c/chat.json' });
        });
        await waitFor(() => {
          expect(invalidate).toHaveBeenCalledWith({ queryKey: ['chats', fakeProject.id] }, { cancelRefetch: false });
        });
      } finally {
        siblingReady.resolve();
        unmountReaders();
        view.unmount();
        await Promise.allSettled(pending ? [pending] : []);
        queryClient.clear();
        mockWatchRecordFile.mockImplementation(recordWatch);
      }
    },
  );

  it('should retry failed project metadata without refetching or reacquiring a healthy sibling', async () => {
    const failedClosed = Promise.withResolvers<void>();
    const retryReady = Promise.withResolvers<void>();
    const open = new Promise<void>(() => {
      /* Watches remain open until disposal. */
    });
    const healthyDispose = vi.fn();
    let failedRegistrations = 0;
    mockWatchRecordFile.mockImplementation((path) => {
      if (path.includes(fakeProject.id)) {
        return { ready: Promise.resolve(), closed: open, dispose: healthyDispose };
      }
      failedRegistrations++;
      return {
        ready: failedRegistrations === 1 ? Promise.resolve() : retryReady.promise,
        closed: failedRegistrations === 1 ? failedClosed.promise : open,
        dispose: vi.fn(),
      };
    });
    const { wrapper, queryClient } = createInspectableWrapper();
    queryClient.setQueryData<ProjectListing>(['projects'], {
      projects: [
        {
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          library: migratedLibraryState(fakeProjectId, { lastActivityAt: 1 }),
          locator: fakeLocator,
        },
        {
          projectId: unrelatedProjectId,
          manifest: projectToManifest(unrelatedProject),
          library: migratedLibraryState(unrelatedProjectId, { lastActivityAt: 1 }),
          locator: unrelatedLocator,
        },
      ],
      conflicts: [],
      recoveries: [],
      workspaceBindingRepairs: [],
    });
    const view = renderHook(
      () => ({
        manager: useProjectManager(),
        healthy: useChatRecords(fakeProject.id),
        failed: useChatRecords(unrelatedProject.id),
      }),
      { wrapper },
    );
    let pendingRetry: Promise<unknown> | undefined;
    try {
      await waitFor(() => {
        expect(view.result.current.healthy.isLoading).toBe(false);
        expect(view.result.current.failed.isLoading).toBe(false);
        expect(mockWatchRecordFile).toHaveBeenCalledTimes(2);
      });
      await act(async () => {
        failedClosed.resolve();
      });
      await waitFor(() => {
        expect(view.result.current.failed.error).toBe('Observation connection closed.');
      });
      expect(view.result.current.healthy.error).toBeUndefined();
      const healthyReads = mockReadChatRecords.mock.calls.filter(([id]) => id === fakeProject.id).length;
      expect(healthyReads).toBeGreaterThan(0);
      const cancelQueries = vi.spyOn(queryClient, 'cancelQueries');
      const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
      act(() => {
        pendingRetry = view.result.current.failed.retry();
      });
      await waitFor(() => {
        expect(failedRegistrations).toBe(2);
      });
      expect(healthyDispose).not.toHaveBeenCalled();
      expect(mockWatchRecordFile.mock.calls.filter(([path]) => path.includes(fakeProject.id))).toHaveLength(1);
      expect(view.result.current.healthy.error).toBeUndefined();
      expect(view.result.current.failed.error).toBe('Observation connection closed.');
      expect(cancelQueries).not.toHaveBeenCalledWith({ queryKey: ['chats', fakeProject.id] });
      expect(mockReadChatRecords.mock.calls.filter(([id]) => id === fakeProject.id)).toHaveLength(healthyReads);
      await act(async () => {
        retryReady.resolve();
        await pendingRetry;
      });
      await waitFor(() => {
        expect(view.result.current.failed.error).toBeUndefined();
        expect(view.result.current.manager.metadataObservationError).toBeUndefined();
      });
      expect(healthyDispose).not.toHaveBeenCalled();
      expect(mockWatchRecordFile.mock.calls.filter(([path]) => path.includes(fakeProject.id))).toHaveLength(1);
      expect(invalidateQueries).not.toHaveBeenCalledWith(
        { queryKey: ['chats', fakeProject.id] },
        { cancelRefetch: false },
      );
      expect(mockReadChatRecords.mock.calls.filter(([id]) => id === fakeProject.id)).toHaveLength(healthyReads);
    } finally {
      retryReady.resolve();
      view.unmount();
      await Promise.allSettled(pendingRetry ? [pendingRetry] : []);
      queryClient.clear();
      mockWatchRecordFile.mockImplementation(recordWatch);
    }
  });

  it('keeps scoped chat health independent and retains its own fault through acknowledged retry', async () => {
    const siblingReady = Promise.withResolvers<void>();
    const healthyClosed = Promise.withResolvers<void>();
    const retryReady = Promise.withResolvers<void>();
    const open = new Promise<void>(() => {
      /* The remaining watches stay open until disposal. */
    });
    let healthyRegistrations = 0;
    mockWatchRecordFile.mockImplementation((path) => {
      if (path.includes(unrelatedProject.id)) {
        return { ready: siblingReady.promise, closed: open, dispose: vi.fn() };
      }
      healthyRegistrations++;
      return {
        ready: healthyRegistrations === 1 ? Promise.resolve() : retryReady.promise,
        closed: healthyRegistrations === 1 ? healthyClosed.promise : open,
        dispose: vi.fn(),
      };
    });
    const record: ChatRecord = {
      id: chatNameSchema.parse('c'),
      resourceId: storedProjectIdSchema.parse(fakeProject.id),
      name: 'Retained metadata',
      createdAt: 1,
      updatedAt: 2,
    };
    mockReadChatRecords.mockResolvedValue([record]);
    const { wrapper, queryClient } = createInspectableWrapper();
    queryClient.setQueryData<ProjectListing>(['projects'], {
      projects: [
        {
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          library: migratedLibraryState(fakeProjectId, { lastActivityAt: 1 }),
          locator: fakeLocator,
        },
        {
          projectId: unrelatedProjectId,
          manifest: projectToManifest(unrelatedProject),
          library: migratedLibraryState(unrelatedProjectId, { lastActivityAt: 1 }),
          locator: unrelatedLocator,
        },
      ],
      conflicts: [],
      recoveries: [],
      workspaceBindingRepairs: [],
    });
    const view = renderHook(
      () => ({
        manager: useProjectManager(),
        records: useChatRecords(fakeProject.id),
      }),
      { wrapper },
    );
    /* The sibling's watch is open, and can fail, only while something reads its chats (FW6). */
    const unmountReaders = mountChatReaders(queryClient, [unrelatedProject.id]);
    let pendingRetry: Promise<unknown> | undefined;
    try {
      await waitFor(() => {
        expect(view.result.current.records.chats).toEqual([record]);
      });
      await act(async () => {
        siblingReady.reject(new Error('Sibling watch refused'));
      });
      await waitFor(() => {
        expect(view.result.current.manager.metadataObservationError).toContain('Sibling watch refused');
      });
      expect(view.result.current.records.error).toBeUndefined();
      await act(async () => {
        healthyClosed.resolve();
      });
      await waitFor(() => {
        expect(view.result.current.records.error).toBe('Observation connection closed.');
      });
      expect(view.result.current.records.chats).toEqual([record]);
      act(() => {
        pendingRetry = view.result.current.records.retry();
      });
      await waitFor(() => {
        expect(healthyRegistrations).toBe(2);
      });
      expect(view.result.current.records.error).toBe('Observation connection closed.');
      await act(async () => {
        retryReady.resolve();
        await pendingRetry;
      });
      await waitFor(() => {
        expect(view.result.current.records.error).toBeUndefined();
      });
      expect(view.result.current.records.chats).toEqual([record]);
      expect(view.result.current.manager.metadataObservationError).toContain('Sibling watch refused');
    } finally {
      siblingReady.resolve();
      retryReady.resolve();
      unmountReaders();
      view.unmount();
      await Promise.allSettled(pendingRetry ? [pendingRetry] : []);
      queryClient.clear();
      mockWatchRecordFile.mockImplementation(recordWatch);
      mockReadChatRecords.mockImplementation(async () => []);
    }
  });

  it('should observe an explicit project before the project inventory is populated', async () => {
    const ready = Promise.withResolvers<void>();
    mockWatchRecordFile.mockReturnValue({
      ready: ready.promise,
      closed: new Promise<void>(() => {
        /* The fixture keeps the acknowledged watch open. */
      }),
      dispose: vi.fn(),
    });
    const { wrapper, queryClient } = createInspectableWrapper();
    const view = renderHook(() => useProjectManager(), { wrapper });
    let pending: Promise<ChatRecord[]> | undefined;
    try {
      act(() => {
        pending = view.result.current.getChatRecordsForResource(fakeCopy);
      });
      await waitFor(() => {
        expect(mockWatchRecordFile).toHaveBeenCalledWith(
          `/projects/${fakeProject.id}/.tau/chats`,
          expect.any(Function),
          { recursive: true },
        );
      });
      expect(mockReadChatRecords).not.toHaveBeenCalled();
      await act(async () => {
        ready.resolve();
        await pending;
      });
      expect(mockReadChatRecords).toHaveBeenCalledOnce();
    } finally {
      ready.resolve();
      view.unmount();
      await Promise.allSettled(pending ? [pending] : []);
      queryClient.clear();
      mockWatchRecordFile.mockImplementation(recordWatch);
    }
  });

  it('should keep a held metadata read across a provider unmount, and reject it when the library stops (A4b)', async () => {
    const ready = Promise.withResolvers<void>();
    mockWatchRecordFile.mockReturnValue({
      ready: ready.promise,
      closed: new Promise<void>(() => {
        /* The fixture keeps the acknowledged watch open. */
      }),
      dispose: vi.fn(),
    });
    const { wrapper, queryClient } = createInspectableWrapper();
    queryClient.setQueryData<ProjectListing>(['projects'], {
      projects: [
        {
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          library: migratedLibraryState(fakeProjectId, { lastActivityAt: 1 }),
          locator: fakeLocator,
        },
      ],
      conflicts: [],
      recoveries: [],
      workspaceBindingRepairs: [],
    });
    const view = renderHook(() => useProjectManager(), { wrapper });
    try {
      await act(async () => {
        await Promise.resolve();
      });
      /* No reader is mounted, so the read itself opens the project's watch (FW6) and waits on its registration. */
      const pending = view.result.current.getChatRecordsForResource(fakeCopy);
      await waitFor(() => {
        expect(mockWatchRecordFile).toHaveBeenCalled();
      });
      const unsettled = Symbol('unsettled');
      const refused = expect(pending).rejects.toThrow('Chat observation was disposed.');
      /* The facade is the runtime's: a provider unmount releases nothing (B9). */
      view.unmount();
      await act(async () => {
        await Promise.resolve();
      });
      await expect(Promise.race([pending, Promise.resolve(unsettled)])).resolves.toBe(unsettled);
      libraryFor(queryClient).stop();
      await refused;
      expect(mockReadChatRecords).not.toHaveBeenCalled();
    } finally {
      ready.resolve();
      view.unmount();
      queryClient.clear();
      mockWatchRecordFile.mockImplementation(recordWatch);
    }
  });

  it('should forget a removed project whose old watch rejects after membership changes', async () => {
    const ready = Promise.withResolvers<void>();
    const dispose = vi.fn();
    mockWatchRecordFile.mockReturnValue({
      ready: ready.promise,
      closed: new Promise<void>(() => {
        /* The fixture keeps the acknowledged watch open. */
      }),
      dispose,
    });
    const { wrapper, queryClient } = createInspectableWrapper();
    queryClient.setQueryData<ProjectListing>(['projects'], {
      projects: [
        {
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          library: migratedLibraryState(fakeProjectId, { lastActivityAt: 1 }),
          locator: fakeLocator,
        },
      ],
      conflicts: [],
      recoveries: [],
      workspaceBindingRepairs: [],
    });
    const view = renderHook(() => useProjectManager(), { wrapper });
    const unmountReaders = mountChatReaders(queryClient, [fakeProject.id]);
    try {
      await waitFor(() => {
        expect(mockWatchRecordFile).toHaveBeenCalled();
      });
      await act(async () => {
        queryClient.setQueryData<ProjectListing>(['projects'], {
          projects: [],
          conflicts: [],
          recoveries: [],
          workspaceBindingRepairs: [],
        });
        ready.reject(new Error('Removed project registration refused'));
      });
      await waitFor(() => {
        expect(dispose).toHaveBeenCalledOnce();
      });
      expect(view.result.current.metadataObservationError).toBeUndefined();
    } finally {
      ready.resolve();
      unmountReaders();
      view.unmount();
      queryClient.clear();
      mockWatchRecordFile.mockImplementation(recordWatch);
    }
  });

  it('ignores unrelated app-state writes and refreshes a project manifest change', async () => {
    const { wrapper, projectsInvalidations } = createCountingWrapper();
    renderHook(() => useProjectManager(), { wrapper });
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      emitWorkerChange('fileWritten', '/.tau/workspace.json');
      emitWorkerChange('fileWritten', '/test-project/.tau/library.json');
      emitWorkerChange('fileWritten', '/test-project/main.ts');
    });
    expect(projectsInvalidations()).toBe(0);
    act(() => {
      emitWorkerChange('fileWritten', '/test-project/tau.json');
    });
    await waitFor(() => {
      expect(projectsInvalidations()).toBeGreaterThan(0);
    });
  });

  it('leaves foreign log observation to the retained chat store', async () => {
    const { wrapper, queryClient } = createInspectableWrapper();
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
    renderHook(() => useProjectManager(), { wrapper });

    act(() => {
      emitWorkerChange('fileWritten', `/projects/${fakeProject.id}/.tau/chats/chat_remote/events/device-b.jsonl`);
    });

    expect(invalidateQueries).not.toHaveBeenCalled();
    expect(mockInvalidateChatLog).not.toHaveBeenCalled();
  });

  /** Render, let the library's watch subscribe, then emit a manifest write under fake timers. */
  const renderWithPendingInvalidation = async () => {
    const counting = createCountingWrapper();
    const view = renderHook(() => useProjectManager(), { wrapper: counting.wrapper });
    await act(async () => {
      await Promise.resolve();
    });
    vi.useFakeTimers();
    act(() => {
      emitWorkerChange('fileWritten', '/test-project/tau.json');
    });
    return { ...counting, view };
  };

  it('runs a pending library invalidation across a provider unmount (A4b)', async () => {
    const { view, projectsInvalidations } = await renderWithPendingInvalidation();
    try {
      view.unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(projectsInvalidations()).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels a pending library invalidation when the library stops (A4b)', async () => {
    const { view, projectsInvalidations, queryClient } = await renderWithPendingInvalidation();
    try {
      view.unmount();
      libraryFor(queryClient).stop();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(projectsInvalidations()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('applies cross-tab route changes and coalesces their refetch', async () => {
    const { wrapper, projectsInvalidations } = createCountingWrapper();
    renderHook(() => useProjectManager(), { wrapper });

    await act(async () => {
      projectRootConfigurationListener?.();
      await Promise.resolve();
    });
    expect(mockSyncProjectRoots).toHaveBeenCalledOnce();

    await act(async () => {
      await vi.waitFor(() => {
        expect(projectsInvalidations()).toBe(1);
      });
    });
  });

  it('reads every project route config with two cursor passes per discovery', async () => {
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'complete', root: { backend: 'opfs' } }],
      entries: [
        { status: 'valid', projectId: fakeProjectId, manifest: projectToManifest(fakeProject), locator: fakeLocator },
        {
          status: 'valid',
          projectId: unrelatedProjectId,
          manifest: projectToManifest(unrelatedProject),
          locator: unrelatedLocator,
        },
      ],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await result.current.getProjectListing();

    expect(mockGetProjectFileSystemConfig).not.toHaveBeenCalled();
    /* Two cursor passes per discovery since W7: the scan's, which the pass reconciles, and the listing's, which names
     * each directory by the row the pass's writes left at its place (OQ2); and one at the library's start, after its
     * first pass, for a separation a crash cut short (W9). That last read runs once the start has settled and the
     * held-copy commands have loaded, which the listing does not wait for. */
    await vi.waitFor(() => {
      expect(mockGetAllProjectFileSystemConfigs.mock.calls.length).toBe(
        2 * mockListProjectManifests.mock.calls.length + 1,
      );
    });
  });

  it('registers 500 cold projects with one row transaction, topology sync, and library read', async () => {
    const entries: Array<Extract<ProjectDiscoveryEntry, { status: 'valid' }>> = Array.from(
      { length: 500 },
      (_, index) => {
        const projectId = projectIdSchema.parse(`proj_${String(index).padStart(21, '0')}`);
        return {
          status: 'valid',
          projectId,
          manifest: projectToManifest({ ...fakeProject, id: projectId, name: `Project ${index}` }),
          locator: {
            backend: 'opfs',
            storageRootKey: 'opfs:origin',
            relativeDirectory: `project-${index}`,
          },
        };
      },
    );
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'complete', root: { backend: 'opfs' } }],
      entries,
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const listing = await result.current.getProjectListing();

    expect(listing.projects).toHaveLength(500);
    /* Every new directory is registered in one transaction, each under a minted key (OQ3, OQ23). */
    expect(mockRegisterWorkingCopies).toHaveBeenCalledOnce();
    const [registrations] = mockRegisterWorkingCopies.mock.calls[0]!;
    expect(registrations).toHaveLength(500);
    expect(registrations.every(({ origin }) => origin === 'discovered')).toBe(true);
    expect(new Set(listing.projects.map((entry) => entry.library.workingCopyId)).size).toBe(500);
    expect(listing.projects.some((entry) => (entry.library.workingCopyId as string) === entry.projectId)).toBe(false);
    expect(mockApplyProjectFileSystemConfigChanges).not.toHaveBeenCalled();
    expect(mockSyncProjectRoots).toHaveBeenCalledOnce();
    /* One read recovers any key a library row kept for a directory before a key is minted (OQ21), one lists. */
    expect(mockGetProjectLibraryStates).toHaveBeenCalledTimes(2);
  });

  it('collects orphans against the configs written earlier in the same pass', async () => {
    // The project moved from OPFS to a live workspace: the pass re-points the
    // config, and the sweep must judge the new route, not the pre-pass one.
    const configs = new Map<string, ProjectFileSystemConfig>([
      [fakeProject.id, { projectId: fakeProjectId, backend: 'opfs', providerBasePath: fakeLocator.relativeDirectory }],
    ]);
    mockGetAllProjectFileSystemConfigs.mockImplementation(async () => [...configs.values()]);
    mockSetProjectFileSystemConfig.mockImplementation(async (config: ProjectFileSystemConfig) => {
      configs.set(config.projectId, config);
    });
    mockListWorkspaces.mockResolvedValue([{ workspaceId: testWorkspaceId('live') }]);
    mockListProjectManifests.mockResolvedValue({
      roots: [
        { status: 'complete', root: { backend: 'opfs' } },
        { status: 'complete', root: liveWorkspaceRoot },
      ],
      entries: [
        {
          status: 'valid',
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          locator: liveWorkspaceLocator,
        },
      ],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await result.current.getProjectListing();

    expect(mockSetProjectFileSystemConfig).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: fakeProjectId, backend: 'webaccess', workspaceId: testWorkspaceId('live') }),
    );
    expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
    expect(mockDeleteProjectResources).not.toHaveBeenCalled();
  });

  it('shares one discovery pass between concurrent callers', async () => {
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectLibraryState(fakeCopy);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockListProjectManifests.mockClear();
    mockListProjectManifests.mockImplementation(async () => {
      await gate;
      return validProjectDiscovery;
    });
    const listing = result.current.getProjectListing();
    const access = result.current.getProjectRouteAccess(routeIdOf(fakeProject.id));
    // Let both callers reach the discovery join point before the pass settles.
    for (let index = 0; index < 50; index++) {
      // oxlint-disable-next-line no-await-in-loop -- draining the microtask queue is inherently sequential
      await Promise.resolve();
    }
    release();
    await Promise.all([listing, access]);

    expect(mockListProjectManifests).toHaveBeenCalledOnce();
  });

  it('should skip orphan collection from a pass superseded by a durable route configuration change', async () => {
    const configured = {
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: fakeLocator.relativeDirectory,
    } as const;
    mockGetAllProjectFileSystemConfigs
      .mockImplementationOnce(async () => {
        projectRootConfigurationListener?.();
        return [configured];
      })
      .mockResolvedValue([configured]);
    mockListProjectManifests
      .mockResolvedValueOnce({
        roots: [{ status: 'complete', root: { backend: 'opfs' } }],
        entries: [],
      })
      .mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () => {
      await expect(result.current.getProjectListing()).resolves.toMatchObject({
        projects: [{ projectId: fakeProjectId }],
      });
    });
    expect(mockListProjectManifests).toHaveBeenCalledTimes(2);
    /* The superseded pass's row read, then the next pass's and its listing's (W7: a listing reads the rows it lists), and
     * the library start's read for a separation a crash cut short (W9), which runs once the start has settled. */
    await vi.waitFor(() => {
      expect(mockGetAllProjectFileSystemConfigs).toHaveBeenCalledTimes(4);
    });
    expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
    expect(mockDeleteProjectResources).not.toHaveBeenCalled();
  });

  it('classifies discovered projects using library trash state', async () => {
    keepMigratedRow();
    mockGetProjectLibraryState.mockResolvedValue(
      migratedLibraryState(fakeProjectId, {
        lastActivityAt: 10,
        deletedAt: 11,
      }),
    );
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
      status: 'trashed',
      project: fakeProject,
    });
  });

  it('keeps an evicted library row trashed by reading the disk tombstone (eviction resurrection repro)', async () => {
    keepMigratedRow();
    mockGetProjectLibraryState.mockResolvedValue(undefined);
    libraryFileContent = JSON.stringify({ deletedAt: 55 });
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectListing()).resolves.toMatchObject({ projects: [], conflicts: [] });
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
      status: 'trashed',
    });
    expect(mockReadFile).toHaveBeenCalledWith(libraryFilePath, 'utf8');
    expect(mockCreateProjectLibraryState).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: fakeProjectId, deletedAt: 55 }),
    );
  });

  it('ignores a malformed disk tombstone instead of casting user-edited library metadata', async () => {
    mockGetProjectLibraryState.mockResolvedValue(undefined);
    libraryFileContent = JSON.stringify({ deletedAt: 'yesterday' });
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const listing = await result.current.getProjectListing();
    expect(listing).toMatchObject({ projects: [{ library: { projectId: fakeProjectId } }], conflicts: [] });
    expect(listing.projects[0]?.library).not.toHaveProperty('deletedAt');
    expect(mockCreateProjectLibraryStates).toHaveBeenCalledWith([
      expect.objectContaining({ projectId: fakeProjectId }),
    ]);
    expect(mockCreateProjectLibraryStates.mock.calls[0]?.[0][0]).not.toHaveProperty('deletedAt');
  });

  it('seeds re-minted activity from the manifest mtime instead of the current time', async () => {
    mockGetProjectLibraryState.mockResolvedValue(undefined);
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const listing = await result.current.getProjectListing();
    const key = listing.projects[0]!.library.workingCopyId;
    expect(listing).toMatchObject({
      projects: [{ library: { workingCopyId: key, projectId: fakeProjectId, lastActivityAt: 1_700_000_000_000 } }],
    });
    /* A new directory's row is minted (OQ3), and its manifest is read under that copy's route. */
    expect(workingCopyIdSchema.safeParse(key).success).toBe(true);
    expect(mockStat).toHaveBeenCalledWith(`/projects/${key}/tau.json`);
    expect(mockCreateProjectLibraryStates).toHaveBeenCalledWith([
      {
        workingCopyId: key,
        projectId: fakeProjectId,
        lastActivityAt: 1_700_000_000_000,
        locator: { storageRootKey: fakeLocator.storageRootKey, relativeDirectory: fakeLocator.relativeDirectory },
      },
    ]);
  });

  it('falls back to the current time when the manifest cannot be stat-ed', async () => {
    const before = Date.now();
    mockGetProjectLibraryState.mockResolvedValue(undefined);
    mockStat.mockRejectedValueOnce(new Error('ENOENT'));
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const listing = await result.current.getProjectListing();
    expect(listing.projects[0]?.library.lastActivityAt).toBeGreaterThanOrEqual(before);
  });

  it('writes a disk tombstone when a project is trashed', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await result.current.deleteProject(routeIdOf(fakeProject.id));

    expect(mockTrashProject).toHaveBeenCalledWith(fakeProject.id);
    expect(mockWriteFile).toHaveBeenCalledWith(libraryFilePath, JSON.stringify({ deletedAt: 55 }));
  });

  it('clears the disk tombstone when a project is restored', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await result.current.restoreProject(routeIdOf(fakeProject.id));

    expect(mockRestoreProject).toHaveBeenCalledWith(fakeProject.id);
    expect(mockWriteFile).toHaveBeenCalledWith(libraryFilePath, '{}');
  });

  it('keeps trashing when the tombstone cannot be written', async () => {
    mockWriteFile.mockRejectedValueOnce(new Error('workspace disconnected'));
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    // The tombstone is best-effort; the library row is what the toast reports.
    await expect(result.current.deleteProject(routeIdOf(fakeProject.id))).resolves.toBe(true);
  });

  it('classifies an undiscovered and unconfigured project as missing', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
      status: 'missing',
    });
  });

  it('uses one discovery authority for listings and route access', async () => {
    keepMigratedRow();
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectListing()).resolves.toMatchObject({
      projects: [{ projectId: fakeProjectId, manifest: projectToManifest(fakeProject) }],
      conflicts: [],
    });
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
      status: 'ready',
      project: fakeProject,
    });
  });

  it('uses an explicit listing refresh to revoke a formerly valid route', async () => {
    keepMigratedRow();
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
      status: 'ready',
    });

    mockListProjectManifests.mockResolvedValue({ roots: [], entries: [] });
    await result.current.getProjectListing();
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
      status: 'missing',
    });
    expect(mockListProjectManifests).toHaveBeenCalledTimes(2);
  });

  it('should refresh once for concurrent listings after bootstrap has settled', async () => {
    keepMigratedRow();
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
      status: 'ready',
    });

    const [first, second] = await Promise.all([result.current.getProjectListing(), result.current.getProjectListing()]);
    expect(first.projects).toHaveLength(1);
    expect(second.projects).toHaveLength(1);
    expect(mockListProjectManifests).toHaveBeenCalledTimes(2);

    await result.current.getProjectListing();
    expect(mockListProjectManifests).toHaveBeenCalledTimes(3);
  });

  it.each([
    { change: 'fileDeleted', path: '/test-project/tau.json', next: { roots: [], entries: [] }, status: 'missing' },
    {
      /* A copy appearing elsewhere no longer changes this route's answer (W7): its own identity record does. */
      change: 'fileWritten',
      path: '/test-project/tau.json',
      next: {
        roots: validProjectDiscovery.roots,
        entries: [
          {
            status: 'invalid',
            locator: fakeLocator,
            issue: { code: 'identity-conflict', expectedProjectId: fakeProjectId, actualProjectId: unrelatedProjectId },
          },
        ],
      },
      status: 'conflict',
    },
  ] as const)('does not admit a stale in-flight route after $change', async ({ change, path, next, status }) => {
    keepMigratedRow();
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
      status: 'ready',
    });

    const staleScan = Promise.withResolvers<void>();
    const scanStarted = Promise.withResolvers<void>();
    mockListProjectManifests
      .mockImplementationOnce(async () => {
        scanStarted.resolve();
        await staleScan.promise;
        return validProjectDiscovery;
      })
      .mockResolvedValue(next);
    const listing = result.current.getProjectListing();
    await scanStarted.promise;
    act(() => {
      emitWorkerChange(change, path);
    });
    const route = result.current.getProjectRouteAccess(routeIdOf(fakeProject.id));
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    staleScan.resolve();

    await listing;
    await expect(route).resolves.toMatchObject({ status });
    expect(mockListProjectManifests).toHaveBeenCalledTimes(3);
  });

  it('does not replay bootstrap work after project root configuration changes', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectRouteAccess(routeIdOf(fakeProject.id));

    await act(async () => {
      projectRootConfigurationListener?.();
      await Promise.resolve();
    });
    await result.current.getProjectRouteAccess(routeIdOf(fakeProject.id));

    expect(mockGetPendingProjectOperations).toHaveBeenCalledOnce();
    expect(mockSyncProjectRoots).toHaveBeenCalledOnce();
  });

  it('publishes discovery while a quarantined pending project is still recovering', async () => {
    let resolveCommit!: () => void;
    mockGetPendingProjectOperations.mockResolvedValue([
      {
        ...pendingCreate,
        files: {
          ...pendingCreate.files,
          'tau.json': { content: serializeProjectManifest(projectToManifest(fakeProject)) },
        },
      },
    ]);
    mockListProjectManifests.mockResolvedValue({
      roots: [],
      entries: [
        ...validProjectDiscovery.entries,
        {
          status: 'valid',
          projectId: unrelatedProjectId,
          manifest: projectToManifest(unrelatedProject),
          locator: unrelatedLocator,
        },
      ],
    });
    mockCommitPendingProjectDirectory.mockImplementationOnce(
      async () =>
        new Promise<{ status: 'committed' }>((resolve) => {
          resolveCommit = () => {
            resolve({ status: 'committed' });
          };
        }),
    );
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const listing = await result.current.getProjectListing();
    expect(listing).toMatchObject({
      projects: [{ projectId: unrelatedProjectId, manifest: projectToManifest(unrelatedProject) }],
      conflicts: [],
      recoveries: [{ projectId: fakeProjectId, status: 'recovering' }],
    });
    const unrelatedRoute = listing.projects[0]!.library.workingCopyId;
    await expect(result.current.getProjectRouteAccess(unrelatedRoute)).resolves.toMatchObject({
      status: 'ready',
      project: { ...unrelatedProject, id: unrelatedRoute },
    });
    await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
      status: 'recovering',
    });
    expect(mockCommitPendingProjectDirectory).toHaveBeenCalledWith(
      expect.objectContaining({ files: pendingCreate.files }),
    );

    resolveCommit();
    await vi.waitFor(() => {
      expect(mockCompletePending).toHaveBeenCalledWith(operationId);
    });
  });

  it('classifies one failed recovery without rejecting unrelated discovery', async () => {
    mockGetPendingProjectOperations.mockResolvedValue([pendingCreate]);
    mockCommitPendingProjectDirectory.mockRejectedValueOnce(new Error('write failed'));
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectListing()).resolves.toMatchObject({
      projects: [],
      conflicts: [],
    });
    await vi.waitFor(async () => {
      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
        status: 'recovery-failed',
        recovery: { reason: 'filesystem-error' },
      });
    });
    expect(mockCompletePending).not.toHaveBeenCalled();
    expect(mockRequestHomeStoragePersistence).not.toHaveBeenCalled();
  });

  /*
   * P66: the route gate re-reads access whenever the manager's value moves
   * (`project-route.tsx` deps its access effect on `projectManager`), so a
   * recovery that settles after the first render has to move that value — by
   * being carried in it, never by a revision counter in a dependency array the
   * React Compiler erases.
   */
  it('re-reads route access when a recovery settles after the first render', async () => {
    let failCommit!: () => void;
    mockGetPendingProjectOperations.mockResolvedValue([pendingCreate]);
    mockCommitPendingProjectDirectory.mockImplementationOnce(
      async () =>
        new Promise<{ status: 'committed' }>((_resolve, reject) => {
          failCommit = () => {
            reject(new Error('write failed'));
          };
        }),
    );
    const seen: Array<string | undefined> = [];
    const published: string[][] = [];
    function Gate(): ReactNode {
      const projectManager = useProjectManager();
      const [status, setStatus] = useState<string>();
      useEffect(() => {
        let cancelled = false;
        const loadAccess = async (): Promise<void> => {
          const access = await projectManager.getProjectRouteAccess(routeIdOf(fakeProject.id));
          if (!cancelled) {
            setStatus(access.status);
          }
        };
        // async-iife: bootstrap -- the route gate reads access exactly this way.
        void loadAccess();
        return () => {
          cancelled = true;
        };
      }, [projectManager]);
      seen.push(status);
      published.push(projectManager.recoveries.map((recovery) => recovery.status));
      return null;
    }

    await act(async () => {
      render(createElement(createWrapper(), undefined, createElement(Gate)));
    });

    await waitFor(() => {
      expect(seen.at(-1)).toBe('recovering');
    });
    expect(published.at(-1)).toEqual(['recovering']);
    await act(async () => {
      failCommit();
    });
    await waitFor(() => {
      expect(seen.at(-1)).toBe('recovery-failed');
    });
    expect(published.at(-1)).toEqual(['failed']);
  });

  it('propagates systemic discovery failure instead of presenting an empty library', async () => {
    mockListProjectManifests.mockRejectedValue(new Error('discovery failed'));
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectListing()).rejects.toThrow('discovery failed');
  });

  it('uses the filesystem authority commit before restoring local resources and clearing the journal', async () => {
    // An open browser prompt must not delay project creation.
    mockRequestHomeStoragePersistence.mockImplementationOnce(
      async () =>
        new Promise<undefined>(() => {
          // Intentionally leave the browser permission request open.
        }),
    );
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await act(async () =>
      result.current.createProject({
        project: {
          name: fakeProject.name,
          description: '',
          tags: [],
          assets: { main: { entryPath: 'main.ts' } },
        },
        files: pendingCreate.files,
        location: { kind: 'home' },
      }),
    );

    const prepared = mockPrepareProjectCreation.mock.calls.at(-1)?.[0];
    /* A6: the create adds the record its first open mints the Start version from. */
    expect(prepared?.files).toStrictEqual({
      ...pendingCreate.files,
      [startRecordPath]: { content: serializeStartRecord('created') },
    });
    expect(prepared?.storage).toMatchObject({ backend: 'opfs' });
    expect(mockPinHomeStorageBackend).toHaveBeenCalledWith('opfs');
    expect(mockCommitPendingProjectDirectory).toHaveBeenCalledWith({
      providerBasePath: pendingCreate.providerBasePath,
      scope: { backend: 'opfs' },
      files: pendingCreate.files,
      projectId: fakeProjectId,
      /* The commit names the route of the copy the operation journaled (W7). */
      routeId: migratedWorkingCopyId(fakeProjectId),
      manifest: serializeProjectManifest(projectToManifest(fakeProject)),
      /* The attempt hands its bytes over: the bridge transfers them instead of copying the import. */
      [consumableBytes]: true,
    });
    /* The committed directory's row, under the key the operation journaled (OQ3). */
    expect(mockRegisterWorkingCopies).toHaveBeenCalledWith([
      {
        location: { projectId: fakeProjectId, backend: 'opfs', providerBasePath: pendingCreate.providerBasePath },
        origin: 'created',
        recoveredKey: pendingCreate.library.workingCopyId,
      },
    ]);
    expect(phaseOrder).toEqual(['pending', 'commit', 'locator', 'roots', 'resources', 'complete', 'preference']);
    expect(mockRequestHomeStoragePersistence).toHaveBeenCalledOnce();
    expect(mockRequestHomeStoragePersistence.mock.invocationCallOrder[0]).toBeGreaterThan(
      mockCompletePending.mock.invocationCallOrder[0]!,
    );
    expect(mockGetProjectCreationLocation).not.toHaveBeenCalled();
    expect(mockSetProjectCreationLocation).toHaveBeenCalledWith({ kind: 'home' });
  });

  /* W7 (charter D12): a staged import's journal holds its locator, and the commit moves the staging in. */
  it('journals a staged import by its locator and commits it from the staging', async () => {
    const staged = { ...pendingCreate, files: {}, staging: { operationId: testOperationId('staged') } };
    mockPrepareProjectCreation.mockImplementationOnce(async () => {
      phaseOrder.push('pending');
      return staged;
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const target = await result.current.prepareImportStaging('Gear Box', { kind: 'home' });

    expect(target).toStrictEqual({
      location: { kind: 'home' },
      scope: { backend: 'opfs' },
      providerBasePath: 'gear-box',
      owned: [],
    });

    await act(async () =>
      result.current.createProject({
        project: { name: fakeProject.name, description: '', tags: [], assets: { main: { entryPath: 'main.ts' } } },
        files: {},
        origin: 'zip',
        location: target.location,
        staging: { operationId: testOperationId('staged'), carriesWorkbenchLayout: true },
      }),
    );

    const prepared = mockPrepareProjectCreation.mock.calls.at(-1)?.[0] as unknown as Record<string, unknown>;
    expect(prepared['staging']).toStrictEqual({ operationId: testOperationId('staged') });
    expect(prepared['seedWorkbench']).toBe(false);
    /* A6: the only file the create adds is the record its first open mints the Start version from. */
    expect(prepared['files']).toStrictEqual({ [startRecordPath]: { content: serializeStartRecord('zip') } });
    expect(mockCommitPendingProjectDirectory).toHaveBeenLastCalledWith(
      expect.objectContaining({
        files: {},
        staging: { operationId: testOperationId('staged') },
        scope: { backend: 'opfs' },
      }),
    );
  });

  /* CodeRabbit on taucad/tau#3397: a create journals its row's key in the worker before the page hears back, so the
   * intent its replay needs is kept on that key first. */
  it.each([
    { origin: 'a Tau Cloud open', id: 'proj_bbbbbbbbbbbbbbbbbbbbb', intent: 'open' },
    { origin: 'a project born here', id: undefined, intent: 'default' },
  ] as const)('keeps the cloud intent of $origin on its key before the create is journaled', async ({ id, intent }) => {
    const seen: Array<string | undefined> = [];
    mockPrepareProjectCreation.mockImplementationOnce(async (input) => {
      seen.push(tauCloudIntent.get(input.workingCopyId));
      return pendingCreate;
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();

    await act(async () =>
      result.current.createProject({
        ...(id === undefined ? {} : { id, cloudIntent: 'open' }),
        project: fakeProject,
        files: {},
        chat: false,
        location: { kind: 'home' },
      }),
    );

    expect(seen).toEqual([intent]);
  });

  /* A failed answer can come after the worker journaled (a transport failure once it wrote the journal), and a
   * replayed stub that lost its intent never opens or backs up; an intent under a key nothing journaled is harmless. */
  it('keeps the cloud intent when the worker’s answer to the create fails', async () => {
    let key: WorkingCopyId | undefined;
    mockPrepareProjectCreation.mockImplementationOnce(async (input) => {
      key = input.workingCopyId;
      throw new Error('quota');
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();

    await expect(
      result.current.createProject({
        id: 'proj_bbbbbbbbbbbbbbbbbbbbb',
        cloudIntent: 'open',
        project: fakeProject,
        files: {},
        chat: false,
        location: { kind: 'home' },
      }),
    ).rejects.toThrow('quota');

    expect(key).toBeDefined();
    expect(tauCloudIntent.get(key!)).toBe('open');
  });

  /* A6: a project that brings its own history (a Tau Cloud open, a linked GitHub import) asks for no Start version. */
  it('asks no Start version of a project created under an id it brings', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();

    await act(async () =>
      result.current.createProject({
        id: 'proj_bbbbbbbbbbbbbbbbbbbbb',
        project: fakeProject,
        files: {},
        chat: false,
        location: { kind: 'home' },
      }),
    );

    const prepared = mockPrepareProjectCreation.mock.calls.at(-1)?.[0];
    expect(Object.keys(prepared?.files ?? {})).not.toContain(startRecordPath);
  });

  /* W7.3: a linked repository's own tau.json is committed as authored while it declares the journaled manifest. */
  it.each([
    { authored: 'equal, respelled', declares: true },
    { authored: 'different', declares: false },
  ])('commits $authored authored manifest bytes only while they declare the manifest', async ({ declares }) => {
    const manifest = projectToManifest(fakeProject);
    const authored = new TextEncoder().encode(
      JSON.stringify({ ...manifest, ...(declares ? { syncChats: true } : { name: 'Renamed' }) }, undefined, 4),
    );
    const staged = {
      ...pendingCreate,
      files: {},
      staging: { operationId: testOperationId('staged') },
      manifestBytes: authored,
    };
    mockPrepareProjectCreation.mockImplementationOnce(async () => staged);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    const target = await result.current.prepareImportStaging('Gear Box', { kind: 'home' });

    await act(async () =>
      result.current.createProject({
        project: fakeProject,
        files: {},
        location: target.location,
        staging: { operationId: testOperationId('staged'), manifestBytes: authored },
      }),
    );

    const prepared = mockPrepareProjectCreation.mock.calls.at(-1)?.[0] as unknown as Record<string, unknown>;
    expect(prepared['manifestBytes']).toBe(authored);
    const committed = mockCommitPendingProjectDirectory.mock.calls.at(-1)?.[0] as { manifest: Uint8Array<ArrayBuffer> };
    expect(new TextDecoder().decode(committed.manifest)).toBe(
      new TextDecoder().decode(declares ? authored : serializeProjectManifest(manifest)),
    );
  });

  /* W7: where a rename copies, an import is written into its project directory, and the create commits there. */
  it('creates an in-place import in the directory it was staged into, and names the stagings the journal owns', async () => {
    const owner = {
      ...pendingCreate,
      operationId: testOperationId('owner'),
      staging: { operationId: testOperationId('owned') },
    };
    mockGetPendingProjectOperations.mockResolvedValue([owner]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const target = await result.current.prepareImportStaging('Gear', { kind: 'home' });

    expect(target.owned).toStrictEqual([testOperationId('owned')]);
    expect(await result.current.ownsImportStaging(testOperationId('owned'))).toBe(true);
    expect(await result.current.ownsImportStaging(testOperationId('other'))).toBe(false);

    mockGetPendingProjectOperations.mockResolvedValue([]);
    await act(async () =>
      result.current.createProject({
        project: { name: 'Gear', description: '', tags: [], assets: { main: { entryPath: 'main.ts' } } },
        files: {},
        location: target.location,
        staging: { operationId: testOperationId('inplace'), providerBasePath: 'staged-here' },
      }),
    );

    const prepared = mockPrepareProjectCreation.mock.calls.at(-1)?.[0] as unknown as { storage: unknown };
    expect(prepared.storage).toStrictEqual({ backend: 'opfs', providerBasePath: 'staged-here' });
  });

  it('waits for pre-commit discovery before publishing a new project to an immediate route', async () => {
    const { wrapper, queryClient } = createInspectableWrapper();
    const { result } = renderHook(
      () => {
        const projectManager = useProjectManager();
        const listing = useQuery({
          queryKey: ['projects', { includeDeleted: true }],
          queryFn: async () => projectManager.getProjectListing({ includeDeleted: true }),
        });
        return { projectManager, listing };
      },
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current.listing.data?.projects).toEqual([]);
    });
    mockListProjectManifests.mockClear();

    let startCommit!: () => void;
    const commitStarted = new Promise<void>((resolve) => {
      startCommit = resolve;
    });
    let releaseCommit!: () => void;
    const commitGate = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });
    let committed = false;
    mockCommitPendingProjectDirectory.mockImplementationOnce(async () => {
      startCommit();
      await commitGate;
      phaseOrder.push('commit');
      committed = true;
      return { status: 'committed' } as const;
    });
    let startPreCommitDiscovery!: () => void;
    const preCommitDiscoveryStarted = new Promise<void>((resolve) => {
      startPreCommitDiscovery = resolve;
    });
    let releasePreCommitDiscovery!: () => void;
    const preCommitDiscoveryGate = new Promise<void>((resolve) => {
      releasePreCommitDiscovery = resolve;
    });
    let holdPreCommitDiscovery = false;
    mockListProjectManifests.mockImplementation(async () => {
      const entries = committed ? validProjectDiscovery.entries : [];
      if (holdPreCommitDiscovery && !committed) {
        startPreCommitDiscovery();
        await preCommitDiscoveryGate;
      }
      return { roots: validProjectDiscovery.roots, entries };
    });
    let created: Awaited<ReturnType<typeof result.current.projectManager.createProject>> | undefined;
    const creation = result.current.projectManager.createProject({
      project: fakeProject,
      files: pendingCreate.files,
      location: { kind: 'home' },
    });
    await commitStarted;
    holdPreCommitDiscovery = true;
    const preCommitListing = result.current.projectManager.getProjectListing({ includeDeleted: true });
    await preCommitDiscoveryStarted;
    releaseCommit();
    await waitFor(() => {
      expect(committed).toBe(true);
    });
    releasePreCommitDiscovery();
    await act(async () => {
      [created] = await Promise.all([creation, preCommitListing]);
    });

    expect(created?.slugs).toEqual({ workspaceSlug: 'home', projectSlug: 'test-project' });
    /* The bootstrap pass and the held pre-commit pass; allocation lists the root's names afresh (fast-path FW3). */
    expect(mockListProjectManifests).toHaveBeenCalledTimes(2);
    expect(mockProbeProjectDirectories.mock.calls.some(([request]) => request.root !== undefined)).toBe(true);
    const published = queryClient.getQueryData<ProjectListing>(['projects', { includeDeleted: true }])?.projects;
    expect(published).toHaveLength(1);
    expect(published?.[0]?.projectId).toBe(created?.id);
    expect(published?.[0]?.slugs).toEqual({ workspaceSlug: 'home', projectSlug: 'test-project' });
  });

  it('resolves an omitted location from durable preference immediately before allocation', async () => {
    mockIsFileSystemAccessSupported = true;
    mockGetProjectCreationLocation.mockResolvedValue({
      location: { kind: 'workspace', workspaceId: testWorkspaceId('preferred') },
      repaired: undefined,
    });
    mockListWorkspaces.mockResolvedValue([{ workspaceId: testWorkspaceId('preferred') }]);
    const handle = { kind: 'directory', name: 'Preferred' };
    mockGetWorkspace.mockResolvedValue({
      workspace: { workspaceId: testWorkspaceId('preferred'), name: 'Preferred', slug: 'preferred' },
      handle,
    });
    mockPrepareProjectCreation.mockResolvedValueOnce({
      ...pendingCreate,
      backend: 'webaccess',
      workspaceId: testWorkspaceId('preferred'),
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () =>
      result.current.createProject({
        project: fakeProject,
        files: pendingCreate.files,
      }),
    );

    expect(mockGetProjectCreationLocation).toHaveBeenCalledWith({ webAccessSupported: true });
    expect(mockPrepareProjectCreation.mock.calls.at(-1)?.[0].storage).toMatchObject({
      backend: 'webaccess',
      workspaceId: testWorkspaceId('preferred'),
    });
    expect(mockSetProjectCreationLocation).toHaveBeenCalledWith({
      kind: 'workspace',
      workspaceId: testWorkspaceId('preferred'),
    });
  });

  it('uses repaired Home for an omitted location without folder capability', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () =>
      result.current.createProject({
        project: fakeProject,
        files: pendingCreate.files,
      }),
    );

    expect(mockGetProjectCreationLocation).toHaveBeenCalledWith({ webAccessSupported: false });
    expect(mockPrepareProjectCreation.mock.calls.at(-1)?.[0].storage).toMatchObject({ backend: 'opfs' });
    expect(mockSetProjectCreationLocation).toHaveBeenCalledWith({ kind: 'home' });
  });

  it('never falls back when an explicit workspace is unsupported', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(
      result.current.createProject({
        project: fakeProject,
        files: pendingCreate.files,
        location: { kind: 'workspace', workspaceId: testWorkspaceId('exact') },
      }),
    ).rejects.toMatchObject({ code: 'unsupported', workspaceId: testWorkspaceId('exact') });
    expect(mockPrepareProjectCreation).not.toHaveBeenCalled();
    expect(mockGetHomeStorageBackend).not.toHaveBeenCalled();
    expect(mockSetProjectCreationLocation).not.toHaveBeenCalled();
  });

  it('allocates a slug-only directory at the workspace root, incrementing past what discovery already sees', async () => {
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'complete', root: { backend: 'opfs' } }],
      entries: [
        {
          status: 'valid',
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          locator: { ...fakeLocator, relativeDirectory: 'Test-Project' },
        },
        {
          status: 'valid',
          projectId: unrelatedProjectId,
          manifest: projectToManifest(unrelatedProject),
          locator: { ...fakeLocator, relativeDirectory: 'test-project-1' },
        },
        // A directory in another storage root cannot collide.
        {
          status: 'valid',
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          locator: { ...liveWorkspaceLocator, relativeDirectory: 'test-project-2' },
        },
      ],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () =>
      result.current.createProject({
        project: {
          name: 'Test Project',
          description: '',
          tags: [],
          assets: { main: { entryPath: 'main.ts' } },
        },
        files: pendingCreate.files,
        location: { kind: 'home' },
      }),
    );

    expect(mockPrepareProjectCreation.mock.calls.at(-1)?.[0].storage).toMatchObject({
      backend: 'opfs',
      providerBasePath: 'test-project-2',
    });
  });

  // Rewritten (W6): the startup message carries stored references; naming
  // still receives image bytes, resolved from the Home draft directory.
  it('resolves a semantic multimodal name before allocating durable project work', async () => {
    const png = new Uint8Array([137, 80, 78, 71]);
    const image = await seedHomeAttachment(png, 'image/png');
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () =>
      result.current.createProject({
        kernel: 'openscad',
        initialMessage: { content: '', attachments: [image] },
        location: { kind: 'home' },
      }),
    );

    const generatedRequest = mockGenerateProjectName.mock.calls.at(-1)?.[0];
    expect(typeof generatedRequest?.projectId).toBe('string');
    expect(generatedRequest).toMatchObject({
      text: '',
      imageUrls: [`data:image/png;base64,${uint8ArrayToBase64(png)}`],
    });
    const prepared = mockPrepareProjectCreation.mock.calls.at(-1)?.[0];
    expect(prepared?.manifest.name).toBe('Tall Birdhouse');
    expect(phaseOrder.indexOf('name')).toBeLessThan(phaseOrder.indexOf('pending'));
  });

  it('tells the chat store of a first chat created with no prompt, so it shows empty at once (A12, I21)', async () => {
    appRuntime.current = {};
    appRuntime.notedEmpty = [];
    try {
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
      await act(async () =>
        result.current.createProject({
          project: fakeProject,
          files: pendingCreate.files,
          location: { kind: 'home' },
        }),
      );
      expect(appRuntime.notedEmpty).toEqual([`${pendingCreate.projectId}/${pendingCreate.chat!.id}`]);

      // A first chat that carries the person's prompt is not empty.
      appRuntime.notedEmpty = [];
      await act(async () =>
        result.current.createProject({
          kernel: 'auto',
          initialMessage: { content: 'a bracket', attachments: [] },
          location: { kind: 'home' },
        }),
      );
      expect(appRuntime.notedEmpty).toEqual([]);
    } finally {
      appRuntime.current = undefined;
    }
  });

  it('creates an entry-less project under Auto: no main, no model file, and a first chat on Auto (D3)', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () =>
      result.current.createProject({
        kernel: 'auto',
        initialMessage: { content: 'a gyroid heat exchanger core', attachments: [] },
        location: { kind: 'home' },
      }),
    );

    const prepared = mockPrepareProjectCreation.mock.calls.at(-1)?.[0];
    expect(prepared?.manifest.assets.main).toBeUndefined();
    expect(Object.keys(prepared?.files ?? {}).filter((path) => !path.startsWith('.tau/'))).toEqual([]);
    expect(prepared?.chat).toMatchObject({ kernelPreference: 'auto', activeKernel: undefined });
  });

  describe('Home draft attachment promotion', () => {
    const chatAttachments = `/projects/${fakeProject.id}/.tau/chats/cht_create/attachments`;

    /** The worker double, but keeping the chat the caller asked for — messages included. */
    const prepareWithChat = async (input: PrepareProjectCreationInput) => {
      phaseOrder.push('pending');
      const operation = { ...pendingCreate, chat: { ...pendingCreate.chat!, ...input.chat } };
      mockResumeResources.mockResolvedValueOnce([operation.chat]);
      return operation;
    };

    it.each(['commit', 'attachment', 'chat'] as const)(
      'should hold project creation until durable startup input settles at %s',
      async (phase) => {
        const bytes = new Uint8Array([1, 2, 3]);
        const image = await seedHomeAttachment(bytes, 'image/png');
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const hold = async (): Promise<void> => {
          entered.resolve();
          await release.promise;
        };
        mockPrepareProjectCreation.mockImplementationOnce(prepareWithChat);
        if (phase === 'commit') {
          mockCommitPendingProjectDirectory.mockImplementationOnce(async () => {
            await hold();
            return { status: 'committed' };
          });
        } else if (phase === 'attachment') {
          mockWriteAttachment.mockImplementationOnce(async (path, content) => {
            await hold();
            attachmentFiles.set(path, content);
          });
        } else {
          mockPutChatRecord.mockImplementationOnce(hold);
        }
        const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
        let completed = false;
        let creation: Promise<unknown> = Promise.resolve();
        await act(async () => {
          creation = result.current.createProject({
            kernel: 'openscad',
            initialMessage: { content: 'Build it', attachments: [image] },
            location: { kind: 'home' },
          });
          await entered.promise;
        });
        const completion = async (): Promise<void> => {
          await creation;
          completed = true;
        };
        const finished = completion();
        expect(completed).toBe(false);
        expect(mockCompletePending).not.toHaveBeenCalled();
        const startup = mockPrepareProjectCreation.mock.calls.at(-1)?.[0].chat.startupRequest;
        if (startup?.message === undefined) {
          throw new Error('Expected the prepared startup request to retain its durable message.');
        }
        expect(startup.messageId).toBe(startup.message.id);
        expect(startup.message.parts).toContainEqual({
          type: 'file',
          url: `attachments/${image.hash}.png`,
          mediaType: 'image/png',
        });
        if (phase === 'commit') {
          expect(mockResumeResources).not.toHaveBeenCalled();
        }
        if (phase !== 'chat') {
          expect(mockPutChatRecord).not.toHaveBeenCalled();
        }
        await act(async () => {
          release.resolve();
          await finished;
        });
        expect(completed).toBe(true);
        expect(mockCompletePending).toHaveBeenCalledWith(operationId);
        expect(attachmentFiles.get(`${chatAttachments}/${image.hash}.png`)).toEqual(bytes);
        expect(mockPutChatRecord.mock.calls.at(-1)?.[1]).toMatchObject({ startupRequest: startup });
      },
    );

    it('should fail the commit when the row at its directory is not the key it journaled (W7)', async () => {
      const elsewhere = workingCopyIdSchema.parse('wc_otherkeyatplace000000');
      mockRegisterWorkingCopies.mockImplementationOnce(async (registrations) =>
        registrations.map(({ location }): WorkingCopyRegistered => {
          const fields = { ...location, workingCopyId: elsewhere, origin: 'discovered' };
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one row of the location's arm.
          const row = fields as WorkingCopyRow;
          return { status: 'existing', row };
        }),
      );
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await expect(
        act(async () =>
          result.current.createProject({
            kernel: 'openscad',
            initialMessage: { content: 'Build it', attachments: [] },
            location: { kind: 'home' },
          }),
        ),
      ).rejects.toMatchObject({ name: 'PendingProjectRecoveryError', reason: 'local-state-error' });
      expect(mockPutChatRecord).not.toHaveBeenCalledWith(elsewhere, expect.anything());
      expect(mockCompletePending).not.toHaveBeenCalled();
    });

    it('should release the device state of a stale row of another project its commit replaced (W7)', async () => {
      const stale = workingCopyIdSchema.parse('wc_stalerowatplace000000');
      mockRegisterWorkingCopies.mockImplementationOnce(async (registrations) =>
        registrations.map(({ location, recoveredKey }): WorkingCopyRegistered => {
          const fields = { ...location, workingCopyId: recoveredKey!, origin: 'created' };
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one row of the location's arm.
          const row = fields as WorkingCopyRow;
          return { status: 'registered', row, replaced: stale };
        }),
      );
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () =>
        result.current.createProject({
          kernel: 'openscad',
          initialMessage: { content: 'Build it', attachments: [] },
          location: { kind: 'home' },
        }),
      );

      expect(mockDeleteProjectResources).toHaveBeenCalledWith(stale);
    });

    it('should leave a config the upgrade dropped at its directory to a pass, never release it (W7)', async () => {
      /* Q: a config the v5 upgrade did not carry over at the create's directory; its project's folder moved since. Only
       * a pass's rules settle it (N1): the commit released nothing it did not replace. */
      const droppedFields = {
        backend: 'opfs',
        providerBasePath: 'test-project',
        projectId: projectIdSchema.parse('proj_qqqqqqqqqqqqqqqqqqqqq'),
        workingCopyId: migratedWorkingCopyId(projectIdSchema.parse('proj_qqqqqqqqqqqqqqqqqqqqq')),
        origin: 'migrated',
      };
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one row of the opfs arm.
      const dropped = droppedFields as WorkingCopyRow;
      droppedRows.push(dropped);
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () =>
        result.current.createProject({
          kernel: 'openscad',
          initialMessage: { content: 'Build it', attachments: [] },
          location: { kind: 'home' },
        }),
      );

      expect(mockCompletePending).toHaveBeenCalledWith(operationId);
      expect(mockDeleteProjectResources).not.toHaveBeenCalledWith(dropped.workingCopyId);
      expect(mockSettleDropped).not.toHaveBeenCalled();
      expect(droppedRows).toEqual([dropped]);
    });

    it('should settle, never release, a replaced row whose key a row holds again (W7)', async () => {
      const taken = workingCopyIdSchema.parse('wc_takenbackkey000000000');
      const replacedFields = {
        backend: 'opfs',
        providerBasePath: 'test-project',
        projectId: projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb'),
        workingCopyId: taken,
        origin: 'discovered',
      };
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one row of the opfs arm.
      const replacedRow = replacedFields as WorkingCopyRow;
      droppedRows.push({ ...replacedRow, reason: 'replaced' });
      /* Its key came back to a live row of its project, now at another directory: the device state is that row's. */
      registeredRows.set(taken, { ...replacedRow, providerBasePath: 'moved-project' });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () =>
        result.current.createProject({
          kernel: 'openscad',
          initialMessage: { content: 'Build it', attachments: [] },
          location: { kind: 'home' },
        }),
      );

      expect(mockCompletePending).toHaveBeenCalledWith(operationId);
      expect(mockDeleteProjectResources).not.toHaveBeenCalledWith(taken);
      expect(mockSettleDropped).toHaveBeenCalledWith([taken]);
      expect(droppedRows).toEqual([]);
    });

    it('should release a replaced row at the retry when its release failed after the row was replaced (W7)', async () => {
      const stale = workingCopyIdSchema.parse('wc_stalerowatplace000000');
      const staleFields = {
        backend: 'opfs',
        providerBasePath: 'test-project',
        projectId: projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb'),
        workingCopyId: stale,
        origin: 'discovered',
      };
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one row of the opfs arm.
      const staleRow: WorkingCopyRow & { reason?: 'replaced' } = {
        ...(staleFields as WorkingCopyRow),
        reason: 'replaced',
      };
      /* The store replaces the stale row and records it in the same transaction; the release after it then fails. */
      mockRegisterWorkingCopies.mockImplementationOnce(async (registrations) =>
        registrations.map(({ location, recoveredKey }): WorkingCopyRegistered => {
          const fields = { ...location, workingCopyId: recoveredKey!, origin: 'created' };
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- one row of the location's arm.
          const row = fields as WorkingCopyRow;
          registeredRows.set(row.workingCopyId, row);
          droppedRows.push(staleRow);
          return { status: 'registered', row, replaced: stale };
        }),
      );
      mockDeleteProjectResources.mockRejectedValueOnce(new Error('device state unavailable'));
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
      await expect(
        act(async () =>
          result.current.createProject({
            kernel: 'openscad',
            initialMessage: { content: 'Build it', attachments: [] },
            location: { kind: 'home' },
          }),
        ),
      ).rejects.toMatchObject({ name: 'PendingProjectRecoveryError', reason: 'local-state-error' });
      expect(mockCompletePending).not.toHaveBeenCalled();
      expect(droppedRows).toEqual([staleRow]);

      /* The retry finds its own row there, so its registration names nothing replaced. */
      mockGetPendingProjectOperations.mockResolvedValue([pendingCreate]);
      const reloaded = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
      await act(async () => {
        await reloaded.result.current.getProjectListing();
      });
      await vi.waitFor(() => {
        expect(mockCompletePending).toHaveBeenCalledWith(operationId);
      });
      expect(mockDeleteProjectResources.mock.calls.filter((call: unknown[]) => call[0] === stale)).toHaveLength(2);
      expect(mockSettleDropped).toHaveBeenCalledWith([stale]);
      expect(droppedRows).toEqual([]);
    });

    it('should recover a failed startup chat write without minting a second startup request', async () => {
      const image = await seedHomeAttachment(new Uint8Array([4, 5, 6]), 'image/png');
      let persisted = pendingCreate;
      mockPrepareProjectCreation.mockImplementationOnce(async (input) => {
        persisted = await prepareWithChat(input);
        return persisted;
      });
      mockPutChatRecord.mockRejectedValueOnce(new Error('chat storage unavailable'));
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
      await expect(
        act(async () =>
          result.current.createProject({
            kernel: 'openscad',
            initialMessage: { content: 'Build it', attachments: [image] },
            location: { kind: 'home' },
          }),
        ),
      ).rejects.toMatchObject({ name: 'PendingProjectRecoveryError', reason: 'local-state-error' });
      const startup = persisted.chat?.startupRequest;
      expect(startup).toBeDefined();
      expect(mockCompletePending).not.toHaveBeenCalled();
      mockGetPendingProjectOperations.mockResolvedValue([persisted]);
      mockResumeResources.mockResolvedValueOnce([persisted.chat!]);
      /* A3b named change (rule 5): a terminal failure is never replayed again in the tab that saw it, as a tab that
       * had already read its journal behaved before; the next page load replays the row. */
      const reloaded = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
      await act(async () => {
        await reloaded.result.current.getProjectListing();
      });
      await vi.waitFor(() => {
        expect(mockCompletePending).toHaveBeenCalledWith(operationId);
      });
      expect(mockPrepareProjectCreation).toHaveBeenCalledOnce();
      expect(mockPutChatRecord).toHaveBeenCalledTimes(2);
      expect(mockPutChatRecord.mock.calls.map(([, chat]) => chat.startupRequest?.id)).toEqual([
        startup?.id,
        startup?.id,
      ]);
    });

    it('copies every draft attachment into the new chat before its startup record is written', async () => {
      const image = await seedHomeAttachment(new Uint8Array([1, 2, 3]), 'image/png');
      const pdf = await seedHomeAttachment(new Uint8Array([37, 80, 68, 70]), 'application/pdf', 'spec.pdf');
      mockPrepareProjectCreation.mockImplementationOnce(prepareWithChat);
      const presentAtRecordWrite: string[] = [];
      mockPutChatRecord.mockImplementationOnce(async () => {
        presentAtRecordWrite.push(...[...attachmentFiles.keys()].filter((path) => path.startsWith(chatAttachments)));
      });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () =>
        result.current.createProject({
          kernel: 'openscad',
          initialMessage: { content: 'Build it', attachments: [image, pdf] },
          location: { kind: 'home' },
        }),
      );

      const startup = mockPrepareProjectCreation.mock.calls.at(-1)?.[0].chat.messages[0];
      const startupRequest = mockPrepareProjectCreation.mock.calls.at(-1)?.[0].chat.startupRequest;
      expect(startupRequest?.message).toEqual(startup);
      expect(startupRequest?.messageId).toBe(startup?.id);
      expect(startup?.parts).toEqual([
        { type: 'file', url: `attachments/${image.hash}.png`, mediaType: 'image/png' },
        { type: 'file', url: `attachments/${pdf.hash}.pdf`, mediaType: 'application/pdf', filename: 'spec.pdf' },
        { type: 'text', text: 'Build it' },
      ]);
      expect(JSON.stringify(startup)).not.toContain('data:');
      expect(presentAtRecordWrite.toSorted()).toEqual(
        [`${chatAttachments}/${image.hash}.png`, `${chatAttachments}/${pdf.hash}.pdf`].toSorted(),
      );
      expect(mockCompletePending).toHaveBeenCalledWith(operationId);
    });

    it.each([
      ['an explicit daemon on this device', { kind: 'tau', model: 'gpt-test', hostId: originAgentHostId }, 'origin'],
      ['this device’s default', { kind: 'tau', model: 'gpt-test' }, undefined],
      [
        'a paired device the chat names itself',
        { kind: 'tau', model: 'gpt-test', hostId: agentHostIdSchema.parse('dev_studio') },
        undefined,
      ],
    ] as const)('should keep the new chat’s placement on this device for %s (XD2)', async (_label, execution, kept) => {
      mockPrepareProjectCreation.mockImplementationOnce(prepareWithChat);
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () =>
        result.current.createProject({
          kernel: 'openscad',
          activeExecution: execution,
          initialMessage: { content: 'Build it', attachments: [] },
          location: { kind: 'home' },
        }),
      );

      const recordPath = `/.tau/composers/chats/${fakeProject.id}/placements.json`;
      const written = mockWriteFile.mock.calls.filter(([path]) => path === recordPath);
      expect(
        written.map(
          ([, bytes]) =>
            (JSON.parse(new TextDecoder().decode(bytes)) as { placements?: Record<string, string> }).placements?.[
              'cht_create'
            ],
        ),
      ).toEqual(kept === undefined ? [] : [kept]);
      expect(mockPrepareProjectCreation.mock.calls.at(-1)?.[0].chat?.activeExecution).toEqual(execution);
    });

    it('completes the copy when an operation persisted before it is resumed', async () => {
      const image = await seedHomeAttachment(new Uint8Array([4, 5, 6]), 'image/png');
      const startup: MyUIMessage = {
        id: 'msg_startup',
        role: 'user',
        parts: [{ type: 'file', url: `attachments/${image.hash}.png`, mediaType: 'image/png' }],
      };
      const persisted = {
        ...pendingCreate,
        chat: {
          ...pendingCreate.chat!,
          messages: [startup],
        },
      };
      mockGetPendingProjectOperations.mockResolvedValue([persisted]);
      mockResumeResources.mockResolvedValueOnce([persisted.chat]);
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
      await result.current.getProjectListing();

      await vi.waitFor(() => {
        expect(mockCompletePending).toHaveBeenCalledWith(operationId);
      });
      expect(attachmentFiles.has(`${chatAttachments}/${image.hash}.png`)).toBe(true);
      /* Into the route the commit mounted: the migrated key of the operation's project id (project identity W3). */
      expect(mockPutChatRecord).toHaveBeenCalledWith(routeKeysOf(persisted.projectId).routeId, persisted.chat);
    });

    /* W7: a create mints its row's key, so the project id names no route; the chat's attachments go beside the record. */
    it('copies a minted copy’s attachments into the route its commit mounted, not its project id (W7)', async () => {
      const minted = workingCopyIdSchema.parse('wc_mintedcreatecopy00000');
      const bytes = new Uint8Array([12, 13, 14]);
      const image = await seedHomeAttachment(bytes, 'image/png');
      mockPrepareProjectCreation.mockImplementationOnce(async (input) => {
        const operation = await prepareWithChat(input);
        return { ...operation, library: { ...operation.library, workingCopyId: minted } };
      });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () =>
        result.current.createProject({
          kernel: 'openscad',
          initialMessage: { content: 'Build it', attachments: [image] },
          location: { kind: 'home' },
        }),
      );

      expect(attachmentFiles.get(`/projects/${minted}/.tau/chats/cht_create/attachments/${image.hash}.png`)).toEqual(
        bytes,
      );
      expect(attachmentFiles.has(`${chatAttachments}/${image.hash}.png`)).toBe(false);
      expect(mockPutChatRecord).toHaveBeenCalledWith(minted, expect.objectContaining({ id: 'cht_create' }));
    });

    /* W7, XD2: a replayed creation keeps its first chat's placement under its row's key, where the create wrote it. */
    it('keeps a minted copy’s first chat placement under its row’s key when its creation is replayed (W7)', async () => {
      const minted = workingCopyIdSchema.parse('wc_mintedreplaycopy00000');
      const persisted = {
        ...pendingCreate,
        library: { ...pendingCreate.library, workingCopyId: minted },
        chat: {
          ...pendingCreate.chat!,
          activeExecution: { kind: 'tau', model: 'gpt-test', hostId: originAgentHostId } as const,
        },
      };
      mockGetPendingProjectOperations.mockResolvedValue([persisted]);
      mockResumeResources.mockResolvedValueOnce([persisted.chat]);
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
      await result.current.getProjectListing();

      await vi.waitFor(() => {
        expect(mockCompletePending).toHaveBeenCalledWith(operationId);
      });
      const placementsOf = (key: string): Record<string, string> | undefined => {
        const written = mockWriteFile.mock.calls.findLast(
          ([path]) => path === `/.tau/composers/chats/${key}/placements.json`,
        );
        return written === undefined
          ? undefined
          : (JSON.parse(new TextDecoder().decode(written[1])) as { placements?: Record<string, string> }).placements;
      };
      await vi.waitFor(() => {
        expect(placementsOf(minted)).toEqual({ [persisted.chat.id]: 'origin' });
      });
      expect(placementsOf(persisted.projectId)).toBeUndefined();
    });

    /* XD2: a creation replayed after a crash keeps its first chat's placement on this device, as the first try would. */
    it('keeps the first chat’s placement when an interrupted creation is replayed', async () => {
      const persisted = {
        ...pendingCreate,
        chat: {
          ...pendingCreate.chat!,
          activeExecution: { kind: 'tau', model: 'gpt-test', hostId: originAgentHostId } as const,
        },
      };
      mockGetPendingProjectOperations.mockResolvedValue([persisted]);
      mockResumeResources.mockResolvedValueOnce([persisted.chat]);
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
      await result.current.getProjectListing();

      await vi.waitFor(() => {
        expect(mockCompletePending).toHaveBeenCalledWith(operationId);
      });
      const recordPath = `/.tau/composers/chats/${persisted.projectId}/placements.json`;
      await vi.waitFor(() => {
        const written = mockWriteFile.mock.calls.findLast(([path]) => path === recordPath);
        expect(
          written === undefined
            ? undefined
            : (JSON.parse(new TextDecoder().decode(written[1])) as { placements?: Record<string, string> }).placements,
        ).toEqual({ [persisted.chat.id]: 'origin' });
      });
    });

    // New (W6, P39): the operation names its source, and resume copies from that directory only.
    it('records a surface source on the operation and copies from it', async () => {
      const bytes = new Uint8Array([10, 11]);
      const hash = await sha256Bytes(bytes);
      const source = '/.tau/composers/marketing/attachments';
      attachmentFiles.set(`${source}/${hash}.png`, bytes);
      mockPrepareProjectCreation.mockImplementationOnce(async (input) => {
        const operation = await prepareWithChat(input);
        return { ...operation, attachmentSource: input.attachmentSource };
      });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () =>
        result.current.createProject({
          kernel: 'openscad',
          initialMessage: {
            content: 'Build it',
            attachments: [storedRef({ hash, mediaType: 'image/png' })],
            attachmentSource: source,
          },
          location: { kind: 'home' },
        }),
      );

      expect(mockPrepareProjectCreation.mock.calls.at(-1)?.[0]).toMatchObject({ attachmentSource: source });
      expect(attachmentFiles.get(`${chatAttachments}/${hash}.png`)).toEqual(bytes);
      expect(mockGenerateProjectName.mock.calls.at(-1)?.[0].imageUrls).toEqual([
        `data:image/png;base64,${uint8ArrayToBase64(bytes)}`,
      ]);
    });

    it('leaves the operation pending and the Home bytes intact when the copy fails', async () => {
      const image = await seedHomeAttachment(new Uint8Array([7, 8, 9]), 'image/png');
      const homePath = [...attachmentFiles.keys()][0]!;
      mockPrepareProjectCreation.mockImplementationOnce(prepareWithChat);
      mockWriteAttachment.mockRejectedValueOnce(new Error('disk full'));
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await expect(
        act(async () =>
          result.current.createProject({
            kernel: 'openscad',
            initialMessage: { content: 'Build it', attachments: [image] },
            location: { kind: 'home' },
          }),
        ),
      ).rejects.toMatchObject({ name: 'PendingProjectRecoveryError', reason: 'local-state-error' });

      expect(mockPutChatRecord).not.toHaveBeenCalled();
      expect(mockCompletePending).not.toHaveBeenCalled();
      expect(attachmentFiles.get(homePath)).toEqual(new Uint8Array([7, 8, 9]));
    });
  });

  it.each([
    { generatedName: 'New Project', expectedName: 'New Project', outputKind: 'generic output' },
    { generatedName: '   ', expectedName: 'New Project', outputKind: 'blank output' },
    {
      // Staging: 8 images and a prompt asking for one short line each, answered one title per line (226 code units).
      generatedName: `${'Red Square With TAU 42 Horizontal\n'.repeat(6)}Red Square With TAU 42`,
      expectedName: 'Red Square With TAU 42 Horizontal',
      outputKind: 'one title per line past the manifest limit',
    },
  ])('should create with $expectedName when naming returns $outputKind', async ({ generatedName, expectedName }) => {
    mockGenerateProjectName.mockResolvedValueOnce(generatedName);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () =>
      result.current.createProject({
        kernel: 'openscad',
        initialMessage: { content: 'Make a cube' },
        location: { kind: 'home' },
      }),
    );

    const prepared = mockPrepareProjectCreation.mock.calls.at(-1)?.[0];
    expect(prepared?.manifest.name).toBe(expectedName);
  });

  it('falls back to the default name when the project naming request fails', async () => {
    /* Naming is a courtesy from the API, not a prerequisite: a daemon-served
     * page or a desktop app with the API unreachable still creates the project. */
    mockGenerateProjectName.mockRejectedValueOnce(new Error('naming unavailable'));
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () =>
      result.current.createProject({
        kernel: 'openscad',
        initialMessage: { content: 'Please make the object in this image' },
        location: { kind: 'home' },
      }),
    );

    const prepared = mockPrepareProjectCreation.mock.calls.at(-1)?.[0];
    expect(prepared?.manifest.name).toBe('New Project');
    expect(mockCommitPendingProjectDirectory).toHaveBeenCalledOnce();
  });

  it('leaves the pending row intact when the manifest commit fails', async () => {
    mockCommitPendingProjectDirectory.mockRejectedValueOnce(new Error('manifest write failed'));
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(
      act(async () =>
        result.current.createProject({
          project: {
            name: fakeProject.name,
            description: '',
            tags: [],
            assets: { main: { entryPath: 'main.ts' } },
          },
          files: pendingCreate.files,
          location: { kind: 'home' },
        }),
      ),
    ).rejects.toMatchObject({ name: 'PendingProjectRecoveryError', reason: 'filesystem-error' });

    expect(mockResumeResources).not.toHaveBeenCalled();
    expect(mockCompletePending).not.toHaveBeenCalled();
    expect(mockSetProjectCreationLocation).not.toHaveBeenCalled();
  });

  /**
   * W18 DEF-2 red pin (b): a second device must reuse the remote's project id.
   *
   * The id *is* the repository path on the Tau Hosted Remote, so a device
   * opening a project it has never held cannot mint a new one — and it must not
   * be able to mint an arbitrary string either, because the same id names a
   * directory here and a repository there.
   */
  it('creates a project under an id the caller supplies', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () =>
      result.current.createProject({
        id: 'proj_ccccccccccccccccccccc',
        project: fakeProject,
        files: {},
        location: { kind: 'home' },
      }),
    );

    expect(mockPrepareProjectCreation.mock.calls.at(-1)?.[0].projectId).toBe('proj_ccccccccccccccccccccc');
  });

  /* D19 (W11 a2): a project born with no remote backs up by default; one
     adopting an identity with a remote of its own does not. */
  const remotelessCreations: ReadonlyArray<readonly [string, CreateProjectOptions]> = [
    ['a fork', { project: { ...fakeProject, name: 'Fork of Test Project' }, files: {} }],
    ['a file or zip import', { project: fakeProject, files: { 'main.ts': { content: new Uint8Array([1]) } } }],
    ['a template', { kernel: 'openscad', projectName: 'Bracket' }],
  ];
  it.each(remotelessCreations)('should mark %s for backup by default', async (_label, options) => {
    globalThis.localStorage.clear();
    /* The worker journals the row under the key the create minted, as `object-store.worker.ts` does. */
    mockPrepareProjectCreation.mockImplementationOnce(async (input) => ({
      ...pendingCreate,
      library: { ...pendingCreate.library, workingCopyId: input.workingCopyId },
    }));
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const created = await act(async () => result.current.createProject({ ...options, location: { kind: 'home' } }));

    /* The intent is the copy's, on its row key (W5, W7): never on the project id another copy shares. */
    expect(tauCloudIntent.get(created.id)).toBe('default');
    expect(tauCloudIntent.get(migratedWorkingCopyId(created.projectId))).toBeUndefined();
  });

  it('should not mark a project whose id the caller supplies (Tau Cloud open, linked GitHub import)', async () => {
    globalThis.localStorage.clear();
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () =>
      result.current.createProject({
        id: 'proj_ccccccccccccccccccccc',
        project: fakeProject,
        files: {},
        location: { kind: 'home' },
      }),
    );

    expect(tauCloudIntent.get(routeIdOf('proj_ccccccccccccccccccccc'))).toBeUndefined();
  });

  /* Review R4: *Open* is offered from a 30 s cache against an asynchronous
     discovery pass, so the same row can be clicked twice. A second copy is made
     only when the person asks for one (OQ5), so the refusal of an unasked
     second copy belongs at the owner rather than in the one caller. */
  it('refuses an id this device already holds', async () => {
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: exampleId(projectIdSchema, 'proj_ccccccccccccccccccccc'),
      backend: 'opfs',
      providerBasePath: 'already-here',
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(
      result.current.createProject({
        id: 'proj_ccccccccccccccccccccc',
        project: fakeProject,
        files: {},
        location: { kind: 'home' },
      }),
    ).rejects.toThrow(/already on this device/iu);
    expect(mockPrepareProjectCreation).not.toHaveBeenCalled();
  });

  /* OQ5: every copy here is in a folder that is not connected, and the person chose *Download another copy*. */
  it('should make another copy of an id this device holds when the person asks for one', async () => {
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: exampleId(projectIdSchema, 'proj_ccccccccccccccccccccc'),
      backend: 'opfs',
      providerBasePath: 'already-here',
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await result.current
      .createProject({
        id: 'proj_ccccccccccccccccccccc',
        anotherCopy: { besides: [migratedWorkingCopyId(projectIdSchema.parse('proj_ccccccccccccccccccccc'))] },
        project: fakeProject,
        files: {},
        location: { kind: 'home' },
      })
      .catch(() => undefined);
    expect(mockPrepareProjectCreation).toHaveBeenCalled();
  });

  /* I11: another tab downloaded or found a copy after the prompt read the rows. The create re-reads them and refuses. */
  it('should refuse another copy when the project’s rows are not the ones the prompt read', async () => {
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: exampleId(projectIdSchema, 'proj_ccccccccccccccccccccc'),
      backend: 'opfs',
      providerBasePath: 'already-here',
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(
      result.current.createProject({
        id: 'proj_ccccccccccccccccccccc',
        anotherCopy: { besides: [workingCopyIdSchema.parse('wc_promptedcopy000000000')] },
        project: fakeProject,
        files: {},
        location: { kind: 'home' },
      }),
    ).rejects.toThrow(/changed while it was opening/iu);
    expect(mockPrepareProjectCreation).not.toHaveBeenCalled();
  });

  /* R14: a browser that clears its storage drops every file of a Home project
     but keeps the rows keyed by its id. The library reads `tau.json`, so the
     project is gone from it, while the surviving route config refused the
     re-import as "already on this device" with nothing to open. */
  describe('an id whose Home folder lost every file', () => {
    const orphanedId = projectIdSchema.parse('proj_ccccccccccccccccccccc');
    const directory = (id: string): FileTreeNode => ({
      id,
      name: id.split('/').pop()!,
      size: 0,
      mtimeMs: 0,
      children: [],
    });
    const listings = (tree: Record<string, FileTreeNode[]>) => async (path: string) => {
      const nodes = tree[path];
      if (nodes === undefined) {
        throw new Error(`ENOENT: ${path}`);
      }
      return nodes;
    };
    const reimport = async (result: { readonly current: ReturnType<typeof useProjectManager> }) =>
      result.current.createProject({
        id: orphanedId,
        project: fakeProject,
        files: {},
        chat: false,
        location: { kind: 'home' },
      });

    beforeEach(() => {
      /* The route config survives until something deletes it. */
      mockGetProjectFileSystemConfig.mockImplementation(async (key: string) =>
        key === orphanedId && !mockDeleteProjectFileSystemConfig.mock.calls.some(([id]) => id === orphanedId)
          ? { projectId: projectIdSchema.parse(key), backend: 'opfs', providerBasePath: 'audit-sandbox' }
          : undefined,
      );
    });

    it('should release its rows and import it again (R14)', async () => {
      mockReadScopedShallowDirectory.mockImplementation(
        listings({
          '/': [directory('/audit-sandbox')],
          '/audit-sandbox': [directory('/audit-sandbox/.git'), directory('/audit-sandbox/.tau')],
          '/audit-sandbox/.git': [],
          '/audit-sandbox/.tau': [],
        }),
      );
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () => reimport(result));

      expect(mockDeleteProjectResources).toHaveBeenCalledWith(orphanedId);
      expect(mockDeleteProjectFileSystemConfig).toHaveBeenCalledWith(orphanedId);
      expect(mockDeleteProjectResources).toHaveBeenCalledTimes(1);
      expect(mockPrepareProjectCreation.mock.calls.map(([input]) => input.projectId)).toEqual([orphanedId]);
    });

    it('should keep refusing while any file of the project is left', async () => {
      mockReadScopedShallowDirectory.mockImplementation(
        listings({
          '/': [directory('/audit-sandbox')],
          '/audit-sandbox': [directory('/audit-sandbox/.git')],
          '/audit-sandbox/.git': [
            { id: '/audit-sandbox/.git/HEAD', name: 'HEAD', size: 23, mtimeMs: 0, contentKind: 'text' },
          ],
        }),
      );
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () => {
        await expect(reimport(result)).rejects.toThrow('This project is already on this device.');
      });
      expect(mockDeleteProjectResources).not.toHaveBeenCalled();
      expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
      expect(mockPrepareProjectCreation).not.toHaveBeenCalled();
    });

    it('should keep refusing when the project is discovered somewhere else', async () => {
      mockReadScopedShallowDirectory.mockImplementation(listings({ '/': [] }));
      mockListProjectManifests.mockResolvedValue({
        roots: [{ status: 'complete', root: liveWorkspaceRoot }],
        entries: [
          {
            status: 'valid',
            projectId: orphanedId,
            manifest: projectToManifest({ ...fakeProject, id: orphanedId }),
            locator: liveWorkspaceLocator,
          },
        ],
      });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () => {
        await expect(reimport(result)).rejects.toThrow('This project is already on this device.');
      });
      expect(mockDeleteProjectResources).not.toHaveBeenCalled();
    });
  });

  /* RV-W11 3: an *Open* racing materialize on sign-in (or a second tab) checks
     the same id before either has written it; the per-id lock orders them. */
  it('creates one project when two creations of the same id race, refusing the second', async () => {
    const id = 'proj_ccccccccccccccccccccc';
    /* The route config exists once a creation of that id has been prepared. */
    mockGetProjectFileSystemConfig.mockImplementation(async (key: string) =>
      mockPrepareProjectCreation.mock.calls.some(([input]) => input.projectId === key)
        ? { projectId: projectIdSchema.parse(key), backend: 'opfs', providerBasePath: 'already-here' }
        : undefined,
    );
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    const create = async () =>
      result.current.createProject({ id, project: fakeProject, files: {}, location: { kind: 'home' } });

    const outcomes = await act(async () => Promise.allSettled([create(), create()]));

    expect(outcomes.map((outcome) => outcome.status).toSorted()).toEqual(['fulfilled', 'rejected']);
    const refused = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
    expect(refused?.reason).toEqual(new Error('This project is already on this device.'));
    expect(mockPrepareProjectCreation.mock.calls.filter(([input]) => input.projectId === id)).toHaveLength(1);
  });

  /* Defect R2: a reload mid-creation leaves the id's directory committed and its
     journal row pending. The new page's recovery resumes it while its
     materialize pass asks for the same id again; that must finish the one
     creation, never allocate `<slug>-1` beside it. */
  describe('an interrupted creation of a supplied id', () => {
    const interrupted = { ...pendingCreate, files: {} };
    const configured = async (projectId: string): Promise<ProjectFileSystemConfig | undefined> =>
      mockSetProjectFileSystemConfig.mock.calls.some(([config]) => config.projectId === projectId)
        ? {
            projectId: exampleId(projectIdSchema, projectId),
            backend: 'opfs',
            providerBasePath: interrupted.providerBasePath,
          }
        : undefined;
    const createAgain = async (result: { readonly current: ReturnType<typeof useProjectManager> }) =>
      result.current.createProject({
        id: fakeProject.id,
        chat: false,
        project: fakeProject,
        files: {},
        location: { kind: 'home' },
      });

    beforeEach(() => {
      mockGetProjectFileSystemConfig.mockImplementation(configured);
      mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    });

    it('should finish the reloaded page’s recovery instead of creating a second directory', async () => {
      let resolveCommit!: () => void;
      mockGetPendingProjectOperations.mockResolvedValueOnce([interrupted]);
      mockCommitPendingProjectDirectory.mockImplementationOnce(
        async () =>
          new Promise<{ status: 'already-committed' }>((resolve) => {
            resolveCommit = () => {
              resolve({ status: 'already-committed' });
            };
          }),
      );
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
      await result.current.getProjectListing();

      const again = createAgain(result);
      resolveCommit();

      await expect(again).rejects.toThrow('This project is already on this device.');
      expect(mockPrepareProjectCreation).not.toHaveBeenCalled();
      expect(mockCommitPendingProjectDirectory.mock.calls.map(([input]) => input.providerBasePath)).toEqual([
        'test-project',
      ]);
    });

    it('should finish a creation another tab left unfinished instead of creating a second directory', async () => {
      mockListProjectManifests.mockResolvedValue({ roots: [], entries: [] });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
      await result.current.getProjectListing();
      /* Written after this page read the journal, by a tab closed mid-creation. */
      mockGetPendingProjectOperations.mockResolvedValueOnce([interrupted]);
      mockListProjectManifests.mockResolvedValue(validProjectDiscovery);

      await expect(createAgain(result)).rejects.toThrow('This project is already on this device.');
      expect(mockPrepareProjectCreation).not.toHaveBeenCalled();
      expect(mockCommitPendingProjectDirectory.mock.calls.map(([input]) => input.providerBasePath)).toEqual([
        'test-project',
      ]);
      expect(mockCompletePending).toHaveBeenCalledWith(interrupted.operationId);
    });
  });

  /* Review R5: opening someone's project from Tau Cloud must not invent a chat
     for them. `.tau/chats` is unversioned, so the open pull cannot take one
     away, and chats ship on their own record refs — an empty *Initial chat*
     minted here would be offered back to the account on the next push. */
  it('creates without a chat when the caller asks for none', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () =>
      result.current.createProject({
        chat: false,
        project: fakeProject,
        files: {},
        location: { kind: 'home' },
      }),
    );

    expect(mockPrepareProjectCreation.mock.calls.at(-1)?.[0].chat).toBeUndefined();
    expect(mockPutChatRecord).not.toHaveBeenCalled();
  });

  it('refuses an id that is not a project id, before anything is allocated', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(
      result.current.createProject({
        id: '../escape',
        project: fakeProject,
        files: {},
        location: { kind: 'home' },
      }),
    ).rejects.toThrow(/not a project id/iu);
    expect(mockPrepareProjectCreation).not.toHaveBeenCalled();
  });

  it('returns a committed project when preference persistence fails', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const preferenceError = new Error('preference write failed');
    mockSetProjectCreationLocation.mockRejectedValueOnce(preferenceError);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const created = await result.current.createProject({
      project: fakeProject,
      files: pendingCreate.files,
      location: { kind: 'home' },
    });

    expect(created.id).toBe(fakeProject.id);
    expect(mockCompletePending).toHaveBeenCalledWith(operationId);
    expect(warning).toHaveBeenCalledWith(
      '[ProjectManager] failed to persist project creation location',
      preferenceError,
    );
  });

  it('persists the location whose concurrent creation completes last', async () => {
    mockIsFileSystemAccessSupported = true;
    mockListWorkspaces.mockResolvedValue([{ workspaceId: testWorkspaceId('race') }]);
    mockGetWorkspace.mockResolvedValue({
      workspace: { workspaceId: testWorkspaceId('race'), name: 'Race', slug: 'race' },
      handle: { kind: 'directory', name: 'Race' },
    });
    /* Each creation journals its own minted key, which its commit must register (W7). */
    mockPrepareProjectCreation.mockImplementation(async (input) => ({
      ...pendingCreate,
      operationId: input.storage.backend === 'webaccess' ? testOperationId('disk') : testOperationId('home'),
      library: { ...pendingCreate.library, workingCopyId: input.workingCopyId },
      ...input.storage,
    }));

    let completeHome!: () => void;
    let completeDisk!: () => void;
    mockCommitPendingProjectDirectory.mockImplementation(
      async ({ scope }) =>
        new Promise<{ readonly status: 'committed' }>((resolve) => {
          const complete = () => {
            resolve({ status: 'committed' });
          };
          if (scope.backend === 'webaccess') {
            completeDisk = complete;
          } else {
            completeHome = complete;
          }
        }),
    );

    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    const homeCreation = result.current.createProject({
      project: fakeProject,
      files: pendingCreate.files,
      location: { kind: 'home' },
    });
    const diskCreation = result.current.createProject({
      project: fakeProject,
      files: pendingCreate.files,
      location: { kind: 'workspace', workspaceId: testWorkspaceId('race') },
    });
    await vi.waitFor(() => {
      expect(mockCommitPendingProjectDirectory).toHaveBeenCalledTimes(2);
    });

    completeDisk();
    await diskCreation;
    completeHome();
    await homeCreation;

    expect(mockSetProjectCreationLocation.mock.calls).toEqual([
      [{ kind: 'workspace', workspaceId: testWorkspaceId('race') }],
      [{ kind: 'home' }],
    ]);
  });

  it('persists the resolved webaccess workspace identity in the pending operation', async () => {
    mockIsFileSystemAccessSupported = true;
    const handle = { kind: 'directory', name: 'Workspace' };
    mockListWorkspaces.mockResolvedValue([{ workspaceId: testWorkspaceId('default') }]);
    mockGetWorkspace.mockResolvedValue({
      workspace: { workspaceId: testWorkspaceId('default'), name: 'Workspace', slug: 'workspace' },
      handle,
    });

    const webaccessPending: Extract<PendingProjectOperation, { kind: 'create'; backend: 'webaccess' }> = {
      ...pendingCreate,
      backend: 'webaccess',
      workspaceId: testWorkspaceId('default'),
    };
    mockPrepareProjectCreation.mockResolvedValueOnce(webaccessPending);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await act(async () =>
      result.current.createProject({
        project: {
          name: fakeProject.name,
          description: '',
          tags: [],
          assets: { main: { entryPath: 'main.ts' } },
        },
        files: {},
        location: { kind: 'workspace', workspaceId: testWorkspaceId('default') },
      }),
    );

    const prepared = mockPrepareProjectCreation.mock.calls.at(-1)?.[0];
    expect(prepared?.storage).toMatchObject({
      backend: 'webaccess',
      workspaceId: testWorkspaceId('default'),
    });
    expect(mockSetProjectCreationLocation).toHaveBeenCalledWith({
      kind: 'workspace',
      workspaceId: testWorkspaceId('default'),
    });
  });

  it('refuses creation in a revoked native workspace before writing any files', async () => {
    mockGetWorkspaceMetadata.mockResolvedValue({
      workspaceId: testWorkspaceId('node'),
      name: 'Workshop',
      slug: 'workshop',
      path: nodeWorkspacePath,
    });
    mockIsNodeWorkspaceConnected.mockResolvedValue(false);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await act(async () => {
      await expect(
        result.current.createProject({
          project: { name: fakeProject.name, description: '', tags: [], assets: { main: { entryPath: 'main.ts' } } },
          files: {},
          location: { kind: 'workspace', workspaceId: testWorkspaceId('node') },
        }),
      ).rejects.toMatchObject({ code: 'disconnected' });
    });
    expect(mockPrepareProjectCreation).not.toHaveBeenCalled();
    expect(mockCommitPendingProjectDirectory).not.toHaveBeenCalled();
  });

  it('roots a project created in a picked node folder at that folder', async () => {
    mockIsFileSystemAccessSupported = true;
    mockPickerBackend = 'node';
    mockListWorkspaces.mockResolvedValue([
      { workspaceId: testWorkspaceId('node'), name: 'Workshop', slug: 'workshop', path: nodeWorkspacePath },
    ]);
    mockGetWorkspaceMetadata.mockResolvedValue({
      workspaceId: testWorkspaceId('node'),
      name: 'Workshop',
      slug: 'workshop',
      lastConnectedAt: 1,
      path: nodeWorkspacePath,
    });
    mockPrepareProjectCreation.mockResolvedValueOnce({
      ...pendingCreate,
      backend: 'node',
      path: nodeWorkspacePath,
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const created = await act(async () =>
      result.current.createProject({
        project: {
          name: fakeProject.name,
          description: '',
          tags: [],
          assets: { main: { entryPath: 'main.ts' } },
        },
        files: {},
        location: { kind: 'workspace', workspaceId: testWorkspaceId('node') },
      }),
    );

    expect(mockPrepareProjectCreation.mock.calls.at(-1)?.[0]?.storage).toMatchObject({
      backend: 'node',
      path: nodeWorkspacePath,
    });
    // The commit writes into the picked folder, never into `userData/home`.
    expect(mockCommitPendingProjectDirectory.mock.calls.at(-1)?.[0]?.scope).toEqual({
      backend: 'node',
      path: nodeWorkspacePath,
    });
    expect(created.slugs).toMatchObject({ workspaceSlug: 'workshop' });
    expect(mockRegisterWorkingCopies).toHaveBeenCalledWith([
      expect.objectContaining({
        location: expect.objectContaining({ backend: 'node', path: nodeWorkspacePath }) as unknown,
        origin: 'created',
      }),
    ]);
  });

  it('journals permanent deletion before deleting the exact observed directory and local records', async () => {
    mockGetProjectLibraryState.mockResolvedValueOnce(
      migratedLibraryState(fakeProjectId, {
        lastActivityAt: 10,
        deletedAt: 11,
      }),
    );
    const configured = {
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: pendingPermanentDelete.storage.providerBasePath,
    } as const;
    mockGetProjectFileSystemConfig.mockResolvedValue(configured);
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([configured]);
    mockGetPendingProjectOperations
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([pendingPermanentDelete])
      .mockResolvedValueOnce([pendingPermanentDelete]);
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () => result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id)));

    expect(mockBeginPermanentDeleteProject).toHaveBeenCalledWith(fakeProject.id, pendingPermanentDelete.storage, {
      routeId: fakeProjectId,
    });
    expect(mockPermanentlyDeleteProjectDirectory).toHaveBeenCalledWith(
      expect.objectContaining({
        routeId: fakeProjectId,
        projectId: fakeProjectId,
        providerBasePath: pendingPermanentDelete.storage.providerBasePath,
        scope: { backend: 'opfs' },
      }),
    );
    expect(mockSetProjectDisclosure).toHaveBeenCalledWith(fakeProject.id, undefined);
    expect(phaseOrder).toEqual(['resources-cleanup', 'disclosure-cleanup', 'locator-cleanup', 'roots', 'complete']);
  });

  it("reclaims only the deleted working copy's composer records, by its route's key (project identity W5, audit row 16)", async () => {
    composerFiles.clear();
    const copyKey = workingCopyIdSchema.parse('wc_deletedcomposer000000');
    const journaled = { ...pendingPermanentDelete, routeId: copyKey };
    composerFiles.set(`/.tau/composers/chats/${copyKey}/cht_copy.json`, 'record');
    composerFiles.set(`/.tau/composers/chats/${fakeProjectId}/cht_sibling.json`, 'record');
    mockGetProjectLibraryState.mockResolvedValueOnce({
      workingCopyId: copyKey,
      projectId: fakeProjectId,
      lastActivityAt: 10,
      deletedAt: 11,
    });
    /* The deleted copy has its own minted row at the deleted directory; the sibling is the migrated row elsewhere. */
    const copyRow: WorkingCopyRow = {
      workingCopyId: copyKey,
      projectId: fakeProjectId,
      origin: 'created',
      backend: 'opfs',
      providerBasePath: pendingPermanentDelete.storage.providerBasePath,
    };
    registeredRows.set(copyKey, copyRow);
    rememberWorkingCopies([copyRow]);
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([
      { projectId: fakeProjectId, backend: 'opfs', providerBasePath: 'test-project-copy' },
    ]);
    mockGetPendingProjectOperations
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([journaled])
      .mockResolvedValueOnce([journaled]);
    mockListProjectManifests.mockResolvedValue({
      roots: validProjectDiscovery.roots,
      entries: [
        ...validProjectDiscovery.entries,
        {
          status: 'valid',
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          locator: { ...fakeLocator, relativeDirectory: 'test-project-copy' },
        },
      ],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () => result.current.permanentlyDeleteProject(copyKey));

    expect(mockRmdir).toHaveBeenCalledWith(`/.tau/composers/chats/${copyKey}`, { recursive: true });
    expect([...composerFiles.keys()]).toEqual([`/.tau/composers/chats/${fakeProjectId}/cht_sibling.json`]);
    expect(mockDeleteProjectResources).toHaveBeenCalledExactlyOnceWith(copyKey);
    expect(mockSetProjectDisclosure).toHaveBeenCalledWith(copyKey, undefined);
  });

  it('reclaims the permanently deleted project’s composer records and leaves a sibling project untouched', async () => {
    composerFiles.clear();
    const seed = (projectId: string, chatId: string): void => {
      composerFiles.set(`/.tau/composers/chats/${projectId}/${chatId}.json`, 'record');
      composerFiles.set(`/.tau/composers/chats/${projectId}/${chatId}/attachments/${'a'.repeat(64)}.png`, 'bytes');
    };
    seed(fakeProject.id, 'cht_deleted');
    seed(fakeProject.id, 'cht_deleted_too');
    seed(unrelatedProject.id, 'cht_kept');
    mockGetProjectLibraryState.mockResolvedValueOnce(
      migratedLibraryState(fakeProjectId, {
        lastActivityAt: 10,
        deletedAt: 11,
      }),
    );
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: pendingPermanentDelete.storage.providerBasePath,
    });
    mockGetPendingProjectOperations
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([pendingPermanentDelete])
      .mockResolvedValueOnce([pendingPermanentDelete]);
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () => result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id)));

    expect(mockRmdir).toHaveBeenCalledWith(`/.tau/composers/chats/${fakeProject.id}`, { recursive: true });
    expect([...composerFiles.keys()]).toEqual([
      `/.tau/composers/chats/${unrelatedProject.id}/cht_kept.json`,
      `/.tau/composers/chats/${unrelatedProject.id}/cht_kept/attachments/${'a'.repeat(64)}.png`,
    ]);
  });

  it('permanently deletes a project that never held a composer record', async () => {
    composerFiles.clear();
    mockGetProjectLibraryState.mockResolvedValueOnce(
      migratedLibraryState(fakeProjectId, {
        lastActivityAt: 10,
        deletedAt: 11,
      }),
    );
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: pendingPermanentDelete.storage.providerBasePath,
    });
    mockGetPendingProjectOperations
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([pendingPermanentDelete])
      .mockResolvedValueOnce([pendingPermanentDelete]);
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () => result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id)));

    // An absent composer directory is not a failed deletion: the operation completes.
    expect(mockCompletePending).toHaveBeenCalledWith(pendingPermanentDelete.operationId);
  });

  /* W7 review (data loss): a route whose directory the pass did not find binds no copy, and the one copy the pass found
   * may be another working copy, so nothing is deleted until the person chooses which copy. */
  it('refuses a permanent delete whose route binds no copy the pass found, rather than deleting the only copy found', async () => {
    const movedLocator: ProjectLocator = {
      ...fakeLocator,
      relativeDirectory: 'moved-project',
    };
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: 'stale-location',
    });
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'complete', root: { backend: 'opfs' } }],
      entries: [
        { status: 'valid', projectId: fakeProjectId, manifest: projectToManifest(fakeProject), locator: movedLocator },
      ],
    });
    mockGetPendingProjectOperations.mockResolvedValue([]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id))).rejects.toThrow(
      'refresh the library and try again',
    );

    expect(mockBeginPermanentDeleteProject).not.toHaveBeenCalled();
    expect(mockPermanentlyDeleteProjectDirectory).not.toHaveBeenCalled();
  });

  it('refuses permanent-delete admission while discovery is incomplete', async () => {
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: fakeLocator.relativeDirectory,
    });
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'inaccessible', root: { backend: 'opfs' }, reason: 'permission denied' }],
      entries: [],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id))).rejects.toThrow(
      'Project storage is not completely observable',
    );
    expect(mockBeginPermanentDeleteProject).not.toHaveBeenCalled();
  });

  /* Project identity OQ10, review M2 (a): a root that is one folder with a root the pass read is observed through that
   * root. It is reported `inaccessible` as an alias, never complete, but it does not stop every sole-copy delete. */
  it.each([
    ['deletes a sole copy while a root is away only as an alias of a root the pass read', 'complete', true],
    ['refuses a sole copy while a root is an alias of a root the pass could not read', 'inaccessible', false],
  ] as const)('%s', async (_case, readStatus, admitted) => {
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: fakeLocator.relativeDirectory,
    });
    mockListProjectManifests.mockResolvedValue({
      roots: [
        { status: 'complete', root: { backend: 'opfs' } },
        readStatus === 'complete'
          ? { status: 'complete', root: { backend: 'node', path: '/Users/tester/Designs' } }
          : { status: 'inaccessible', root: { backend: 'node', path: '/Users/tester/Designs' }, reason: 'notFound' },
        {
          status: 'inaccessible',
          root: { backend: 'node', path: '/Users/tester/Designs link' },
          reason: 'alias',
          aliasOf: 'node:/Users/tester/Designs',
        },
      ],
      entries: [
        { status: 'valid', projectId: fakeProjectId, manifest: projectToManifest(fakeProject), locator: fakeLocator },
      ],
    } as ProjectDiscoveryResult);
    mockGetPendingProjectOperations
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([pendingPermanentDelete])
      .mockResolvedValueOnce([pendingPermanentDelete]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    const deleted = result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id));

    if (admitted) {
      await act(async () => deleted);
      expect(mockBeginPermanentDeleteProject).toHaveBeenCalledWith(
        fakeProject.id,
        { backend: 'opfs', providerBasePath: fakeLocator.relativeDirectory },
        { routeId: fakeProjectId },
      );
    } else {
      await expect(deleted).rejects.toThrow('Project storage is not completely observable');
      expect(mockBeginPermanentDeleteProject).not.toHaveBeenCalled();
    }
  });

  describe('one copy of several (blueprint W0)', () => {
    const duplicateLocator: ProjectLocator = { ...fakeLocator, relativeDirectory: 'duplicate' };
    const duplicateStorage: PendingProjectStorage = { backend: 'opfs', providerBasePath: 'duplicate' };
    const boundConfig = {
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: fakeLocator.relativeDirectory,
    } as const;
    const twoCopies: ProjectDiscoveryResult = {
      roots: [{ status: 'complete', root: { backend: 'opfs' } }],
      entries: [
        { status: 'valid', projectId: fakeProjectId, manifest: projectToManifest(fakeProject), locator: fakeLocator },
        {
          status: 'valid',
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          locator: duplicateLocator,
        },
      ],
    };
    const copyPending = (
      storage: PendingProjectStorage,
    ): Extract<PendingProjectOperation, { kind: 'permanent-delete' }> => ({
      ...pendingPermanentDelete,
      storage,
      copy: true,
    });

    /*
     * W7: each directory is a working copy with a row of its own. The bound directory keeps the migrated row (its key
     * the project id); the duplicate is registered under a minted key on the first pass. A delete names a copy by its
     * key, and releases that copy's row and device state only.
     */
    const duplicateKey = (): WorkingCopyId => {
      const row = [...registeredRows.values()].find((copy) => copy.providerBasePath === 'duplicate');
      if (row === undefined) {
        throw new Error('The duplicate was not registered');
      }
      return row.workingCopyId;
    };

    /** Render with two copies listed, then forget the bootstrap's writes; the journal row names `journaledRoute`. */
    const renderTwoCopies = async (
      pending: Extract<PendingProjectOperation, { kind: 'permanent-delete' }>,
      journaledRoute: 'bound' | 'duplicate' = 'duplicate',
    ) => {
      mockGetProjectFileSystemConfig.mockResolvedValue(boundConfig);
      mockGetAllProjectFileSystemConfigs.mockResolvedValue([boundConfig]);
      mockListProjectManifests.mockResolvedValue(twoCopies);
      /* The route's copy reads as the project, so a delete of the other copy is proven to leave one (FW1). */
      mockVerifyProjectRoute.mockResolvedValue({
        status: 'verified',
        project: { projectId: fakeProjectId, manifest: projectToManifest(fakeProject) },
        storageRootKey: fakeLocator.storageRootKey,
        providerBasePath: fakeLocator.relativeDirectory,
      });
      const journaled = async (): Promise<PendingProjectOperation[]> => [
        journaledRoute === 'duplicate' ? { ...pending, routeId: duplicateKey() } : pending,
      ];
      mockGetPendingProjectOperations
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockImplementationOnce(journaled)
        .mockImplementationOnce(journaled);
      const rendered = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
      await act(async () => rendered.result.current.getProjectListing());
      mockSetProjectFileSystemConfig.mockClear();
      mockDeleteProjectFileSystemConfig.mockClear();
      mockDeleteProjectResources.mockClear();
      mockSetProjectDisclosure.mockClear();
      mockRmdir.mockClear();
      return rendered;
    };

    /** The deleted copy's row and device state went, by its key; the other copy's are untouched. */
    const expectOnlyCopyReleased = (deleted: string, kept: string): void => {
      expect(mockDeleteProjectResources).toHaveBeenCalledExactlyOnceWith(deleted);
      expect(mockDeleteProjectFileSystemConfig).toHaveBeenCalledExactlyOnceWith(deleted);
      expect(mockSetProjectDisclosure).toHaveBeenCalledExactlyOnceWith(deleted, undefined);
      expect(mockRmdir).not.toHaveBeenCalledWith(`/.tau/composers/chats/${kept}`, { recursive: true });
      expect(mockCompletePending).toHaveBeenCalledWith(pendingPermanentDelete.operationId);
    };

    it('deletes only the chosen copy and keeps the device state the other copy holds', async () => {
      const { result } = await renderTwoCopies(copyPending(duplicateStorage));
      const copy = duplicateKey();

      await act(async () => result.current.permanentlyDeleteProject(copy, duplicateLocator));

      // Not trashed: the project outlives the delete, so the journal row says so.
      expect(mockBeginPermanentDeleteProject).toHaveBeenCalledWith(fakeProject.id, duplicateStorage, {
        routeId: copy,
        copy: true,
      });
      expect(mockPermanentlyDeleteProjectDirectory).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          routeId: copy,
          projectId: fakeProjectId,
          providerBasePath: 'duplicate',
          scope: { backend: 'opfs' },
        }),
      );
      expectOnlyCopyReleased(copy, fakeProject.id);
      // The other copy's row is not moved.
      expect(mockSetProjectFileSystemConfig).not.toHaveBeenCalled();
    });

    it('deletes the migrated copy by its key, and the other copy keeps its own key and opens on the next pass', async () => {
      const { result } = await renderTwoCopies(
        copyPending({ backend: 'opfs', providerBasePath: 'test-project' }),
        'bound',
      );
      const copy = duplicateKey();

      await act(async () => result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id), fakeLocator));

      expect(mockPermanentlyDeleteProjectDirectory).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          routeId: fakeProjectId,
          projectId: fakeProjectId,
          providerBasePath: fakeLocator.relativeDirectory,
          scope: { backend: 'opfs' },
        }),
      );
      expectOnlyCopyReleased(fakeProject.id, copy);
      /* No route moves between copies now: each copy is its own route. */
      expect(mockSetProjectFileSystemConfig).not.toHaveBeenCalled();
      mockListProjectManifests.mockResolvedValue({ ...twoCopies, entries: [twoCopies.entries[1]!] });
      const listing = await act(async () => result.current.getProjectListing());
      expect(listing.projects.map((project) => [project.library.workingCopyId, project.locator])).toEqual([
        [copy, duplicateLocator],
      ]);
      expect(listing.conflicts).toEqual([]);
    });

    it("deletes the route's own copy when no copy is named, and only that copy's state", async () => {
      const { result } = await renderTwoCopies(
        copyPending({ backend: 'opfs', providerBasePath: 'test-project' }),
        'bound',
      );

      await act(async () => result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id)));

      expect(mockBeginPermanentDeleteProject).toHaveBeenCalledWith(
        fakeProject.id,
        { backend: 'opfs', providerBasePath: 'test-project' },
        { routeId: fakeProjectId, copy: true },
      );
      expectOnlyCopyReleased(fakeProject.id, duplicateKey());
    });

    /* W5 obligation, W7: a minted key is never reused, so a deleted copy's cloud intent goes with its device state. */
    it("clears the deleted copy's cloud intent and keeps the other copy's", async () => {
      const { result } = await renderTwoCopies(copyPending(duplicateStorage));
      const copy = duplicateKey();
      tauCloudIntent.set(copy, 'default', fakeProjectId);
      tauCloudIntent.set(routeIdOf(fakeProject.id), 'default', fakeProjectId);

      await act(async () => result.current.permanentlyDeleteProject(copy, duplicateLocator));

      expect(tauCloudIntent.get(copy)).toBeUndefined();
      expect(tauCloudIntent.get(routeIdOf(fakeProject.id))).toBe('default');
    });

    it('finishes a copy whose directory is already gone while another copy holds the id', async () => {
      const { result } = await renderTwoCopies(copyPending(duplicateStorage));
      const copy = duplicateKey();
      mockPermanentlyDeleteProjectDirectory.mockImplementationOnce(async () => {
        mockListProjectManifests.mockResolvedValue({ ...twoCopies, entries: [twoCopies.entries[0]!] });
        return { status: 'absent' };
      });

      await act(async () => result.current.permanentlyDeleteProject(copy, duplicateLocator));

      expectOnlyCopyReleased(copy, fakeProject.id);
    });

    it('refuses a folder that no longer holds the project', async () => {
      const { result } = await renderTwoCopies(copyPending(duplicateStorage));

      await expect(
        result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id), {
          ...fakeLocator,
          relativeDirectory: 'elsewhere',
        }),
      ).rejects.toThrow('This folder no longer holds the project');
      expect(mockBeginPermanentDeleteProject).not.toHaveBeenCalled();
      expect(mockPermanentlyDeleteProjectDirectory).not.toHaveBeenCalled();
    });

    it('refuses to guess which copy to delete when the route binds neither', async () => {
      const { result } = await renderTwoCopies(copyPending(duplicateStorage));
      mockGetProjectFileSystemConfig.mockResolvedValue({ ...boundConfig, providerBasePath: 'moved-away' });

      await expect(result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id))).rejects.toThrow(
        'refresh the library and try again',
      );
      expect(mockBeginPermanentDeleteProject).not.toHaveBeenCalled();
    });

    /* Fast-path FW3, step 3: only the deleted copy's own root must be observable once another copy is proven; with no
     * copy proven, a root that is away may hold one, and the delete is refused as before. */
    it('deletes a proven copy while an unrelated root is not observed', async () => {
      const { result } = await renderTwoCopies(copyPending(duplicateStorage));
      mockListProjectManifests.mockResolvedValue({
        ...twoCopies,
        roots: [
          ...twoCopies.roots,
          {
            status: 'inaccessible',
            root: { backend: 'webaccess', workspaceId: testWorkspaceId('gone') },
            reason: 'revoked',
          },
        ],
      } as ProjectDiscoveryResult);
      /* The precheck reads the current pass (FW1): the pass that saw the root go is the one it reads. */
      await act(async () => result.current.getProjectListing());

      await act(async () => result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id), duplicateLocator));

      expect(mockBeginPermanentDeleteProject).toHaveBeenCalledWith(fakeProject.id, duplicateStorage, {
        routeId: fakeProjectId,
        copy: true,
      });
    });

    it('refuses a copy no probe proves while another root is not observed', async () => {
      const { result } = await renderTwoCopies(copyPending(duplicateStorage));
      mockListProjectManifests.mockResolvedValue({
        ...twoCopies,
        roots: [
          ...twoCopies.roots,
          {
            status: 'inaccessible',
            root: { backend: 'webaccess', workspaceId: testWorkspaceId('gone') },
            reason: 'revoked',
          },
        ],
      } as ProjectDiscoveryResult);
      await act(async () => result.current.getProjectListing());
      /* The index still lists the bound copy; the disk no longer holds it. */
      mockProbeProjectDirectories.mockResolvedValueOnce({
        locations: [{ locator: fakeLocator, status: 'vacant' }],
      });

      await expect(
        result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id), duplicateLocator),
      ).rejects.toThrow('Project storage is not completely observable');
      expect(mockBeginPermanentDeleteProject).not.toHaveBeenCalled();
    });
  });

  /* W7 review: a sole copy's directory already gone, and the authority could not tell whether the id is anywhere else
   * (on the web, a folder whose permission is back at its prompt), or answers no absence at all (before FW3): the
   * workspace is not available yet, which a later attempt retries, never a terminal conflict. */
  it.each([
    ['cannot prove the id gone', { absence: 'unknown' }],
    ['answers no absence', {}],
  ] as const)('retains local state and the journal for a retry when an absent result %s', async (_name, absence) => {
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: fakeLocator.relativeDirectory,
    });
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    mockPermanentlyDeleteProjectDirectory.mockResolvedValueOnce({
      status: 'absent',
      remaining: [],
      ...absence,
    });
    mockGetPendingProjectOperations
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([pendingPermanentDelete])
      .mockResolvedValueOnce([pendingPermanentDelete]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id))).rejects.toThrow(
      'workspace-unavailable',
    );
    expect(mockDeleteProjectResources).not.toHaveBeenCalled();
    expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
    expect(mockCompletePending).not.toHaveBeenCalled();
  });

  it('retains local state and the journal when an absent result reveals a moved occurrence', async () => {
    const movedLocator: ProjectLocator = {
      ...fakeLocator,
      relativeDirectory: 'reappeared',
    };
    mockGetProjectFileSystemConfig.mockResolvedValue({
      projectId: fakeProjectId,
      backend: 'opfs',
      providerBasePath: fakeLocator.relativeDirectory,
    });
    mockListProjectManifests
      .mockResolvedValueOnce(validProjectDiscovery)
      .mockResolvedValueOnce(validProjectDiscovery)
      .mockResolvedValueOnce({
        roots: [{ status: 'complete', root: { backend: 'opfs' } }],
        entries: [
          {
            status: 'valid',
            projectId: fakeProjectId,
            manifest: projectToManifest(fakeProject),
            locator: movedLocator,
          },
        ],
      });
    /* The authority found the directory gone and read the id at another location under the same lock (FW3). */
    mockPermanentlyDeleteProjectDirectory.mockResolvedValueOnce({ status: 'absent', remaining: [movedLocator] });
    mockGetPendingProjectOperations
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([pendingPermanentDelete])
      .mockResolvedValueOnce([pendingPermanentDelete]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id))).rejects.toThrow(
      'identity-conflict',
    );
    expect(mockDeleteProjectResources).not.toHaveBeenCalled();
    expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
    expect(mockCompletePending).not.toHaveBeenCalled();
  });
  // =========================================================================
  // Phase 4 — hardening (DF3, DF4, DF10–DF12, DF20)
  // =========================================================================

  it('suspends durable reconciliation while a newer build is running', async () => {
    mockBuildSuperseded = true;
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([
      {
        projectId: exampleId(projectIdSchema, 'proj_ccccccccccccccccccccc'),
        backend: 'opfs',
        providerBasePath: 'gone',
      },
    ]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    /* W7: a directory with no row has no key to list or route by; it waits for the build that may write its row. */
    await expect(result.current.getProjectListing()).resolves.toMatchObject({ projects: [] });

    expect(mockRegisterWorkingCopies).not.toHaveBeenCalled();
    expect(mockSetProjectFileSystemConfig).not.toHaveBeenCalled();
    expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
  });

  it('records the listing a write-stopped pass read, so route access reuses it instead of discovering again', async () => {
    mockBuildSuperseded = true;
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();
    const passes = mockListProjectManifests.mock.calls.length;

    await result.current.getProjectRouteAccess(routeIdOf(fakeProject.id));

    expect(mockListProjectManifests).toHaveBeenCalledTimes(passes);
  });

  it('stops writing when the stop flips while a pass is already reconciling', async () => {
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([
      {
        projectId: exampleId(projectIdSchema, 'proj_ccccccccccccccccccccc'),
        backend: 'opfs',
        providerBasePath: 'gone',
      },
    ]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    mockListWorkspaces.mockImplementation(async () => {
      // A newer tab announces itself while this pass is between its gate and its writes.
      mockBuildSuperseded = true;
      return [];
    });

    await result.current.getProjectListing();

    expect(mockSetProjectFileSystemConfig).not.toHaveBeenCalled();
    expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();
  });

  it('writes no config upserts when the stop begins while orphaned resources are being deleted', async () => {
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([
      {
        projectId: exampleId(projectIdSchema, 'proj_ccccccccccccccccccccc'),
        backend: 'opfs',
        providerBasePath: 'gone',
      },
    ]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    mockDeleteProjectResources.mockImplementationOnce(async () => {
      // A newer tab announces itself while this pass deletes an orphan's resources.
      mockBuildSuperseded = true;
    });

    await result.current.getProjectListing();

    expect(mockSetProjectFileSystemConfig).not.toHaveBeenCalled();
    // The deleted resources' config rows still follow them, so nothing re-attaches.
    expect(mockDeleteProjectFileSystemConfig).toHaveBeenCalledWith('proj_ccccccccccccccccccccc');
  });

  it('runs the reconciliation it skipped once a provisional write stop lifts', async () => {
    mockBuildSuperseded = true;
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([
      {
        projectId: exampleId(projectIdSchema, 'proj_ccccccccccccccccccccc'),
        backend: 'opfs',
        providerBasePath: 'gone',
      },
    ]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();
    expect(mockDeleteProjectFileSystemConfig).not.toHaveBeenCalled();

    mockBuildSuperseded = false;
    act(() => {
      for (const listener of buildSkewListeners) {
        listener();
      }
    });

    await waitFor(() => {
      expect(mockDeleteProjectFileSystemConfig).toHaveBeenCalledWith('proj_ccccccccccccccccccccc');
    });
  });

  it('runs no discovery when a write stop lifts that skipped nothing', async () => {
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();
    const passes = mockListProjectManifests.mock.calls.length;

    // A peer's claim stopped writes and the server named this build before any pass ran.
    mockBuildSuperseded = true;
    act(() => {
      for (const listener of buildSkewListeners) {
        listener();
      }
    });
    mockBuildSuperseded = false;
    act(() => {
      for (const listener of buildSkewListeners) {
        listener();
      }
    });
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });

    expect(mockListProjectManifests).toHaveBeenCalledTimes(passes);
  });

  it('reconciles and garbage-collects normally when this build is current', async () => {
    mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
    mockGetAllProjectFileSystemConfigs.mockResolvedValue([
      {
        projectId: exampleId(projectIdSchema, 'proj_ccccccccccccccccccccc'),
        backend: 'opfs',
        providerBasePath: 'gone',
      },
    ]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await result.current.getProjectListing();

    expect(mockRegisterWorkingCopies).toHaveBeenCalledWith([
      expect.objectContaining({ location: expect.objectContaining({ projectId: fakeProjectId }) as unknown }),
    ]);
    expect(mockDeleteProjectFileSystemConfig).toHaveBeenCalledWith('proj_ccccccccccccccccccccc');
  });

  it('logs a failed cross-tab root sync instead of leaking a rejection', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockSyncProjectRoots.mockRejectedValueOnce(new Error('sync failed'));
    renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await act(async () => {
      projectRootConfigurationListener?.();
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalled();
    });
  });

  it('keeps a live different project visible at a quarantined locator', async () => {
    mockGetPendingProjectOperations.mockResolvedValue([pendingCreate]);
    mockCommitPendingProjectDirectory.mockImplementationOnce(
      async () =>
        new Promise(() => {
          // Never settles: the operation stays pending for the whole test.
        }),
    );
    // The pending operation's directory already holds a different project.
    mockListProjectManifests.mockResolvedValue({
      roots: [{ status: 'complete', root: { backend: 'opfs' } }],
      entries: [
        {
          status: 'valid',
          projectId: unrelatedProjectId,
          manifest: projectToManifest(unrelatedProject),
          locator: { ...fakeLocator },
        },
      ],
    });
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.getProjectListing()).resolves.toMatchObject({
      projects: [{ projectId: unrelatedProjectId, manifest: projectToManifest(unrelatedProject) }],
    });
  });

  it('does not retry a terminally failed recovery when routes change', async () => {
    mockGetPendingProjectOperations.mockResolvedValue([pendingCreate]);
    mockCommitPendingProjectDirectory.mockRejectedValue(new Error('write failed'));
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();
    await vi.waitFor(async () => {
      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
        status: 'recovery-failed',
      });
    });
    const attempts = mockCommitPendingProjectDirectory.mock.calls.length;

    await act(async () => {
      projectRootConfigurationListener?.();
      await Promise.resolve();
    });

    expect(mockCommitPendingProjectDirectory).toHaveBeenCalledTimes(attempts);
  });

  it('settles a recovery once its workspace is reconnected', async () => {
    mockIsFileSystemAccessSupported = true;
    const deadWorkspaceOperation: PendingProjectOperation = {
      ...pendingCreate,
      backend: 'webaccess',
      workspaceId: testWorkspaceId('dead'),
    };
    mockGetPendingProjectOperations.mockResolvedValue([deadWorkspaceOperation]);
    mockListWorkspaces.mockResolvedValue([{ workspaceId: testWorkspaceId('dead') }]);
    mockGetWorkspace.mockResolvedValue(undefined);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();
    await vi.waitFor(async () => {
      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
        status: 'recovery-failed',
        recovery: { reason: 'workspace-unavailable' },
      });
    });

    // Re-picking the marked folder resurrects the same workspace id.
    mockGetWorkspace.mockResolvedValue({
      workspace: { workspaceId: testWorkspaceId('dead'), name: 'Workspace' },
      handle: { kind: 'directory', name: 'tau-workspace' },
    });
    await act(async () => {
      projectRootConfigurationListener?.();
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(mockCompletePending).toHaveBeenCalledWith(operationId);
    });
  });

  it('discards a failed recovery on request', async () => {
    mockGetPendingProjectOperations.mockResolvedValue([pendingCreate]);
    mockCommitPendingProjectDirectory.mockRejectedValue(new Error('write failed'));
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    await result.current.getProjectListing();
    await vi.waitFor(async () => {
      await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
        status: 'recovery-failed',
      });
    });

    await act(async () => result.current.discardRecovery(operationId));

    expect(mockCompletePending).toHaveBeenCalledWith(operationId);
    await expect(result.current.getProjectListing()).resolves.toMatchObject({ recoveries: [] });
  });

  /* Branded ids ID2 (R6, OQ-B5): an operation journaled before operations had their own prefix holds a request id. Its
   * row is refused, not migrated: it lists as failed and discardable, its replay touches nothing, and the journal read
   * and the other rows go on: another project's row journaled beside it still commits. */
  const besideProjectId = projectIdSchema.parse('proj_bbbbbbbbbbbbbbbbbbbbb');
  const rowBesideLegacy: PendingProjectOperation = {
    ...pendingCreate,
    operationId: testOperationId('beside'),
    projectId: besideProjectId,
    providerBasePath: 'other-project',
    library: migratedLibraryState(besideProjectId, { lastActivityAt: 10 }),
  };
  it.each([
    ['a create', { ...pendingCreate, operationId: journaledOperationIdSchema.parse('req_aaaaaaaaaaaaaaaaaaaaa') }],
    [
      'a staged import',
      { ...pendingCreate, files: {}, staging: { operationId: journaledOperationIdSchema.parse('req_staged') } },
    ],
    [
      'a permanent delete',
      { ...pendingPermanentDelete, operationId: journaledOperationIdSchema.parse('req_bbbbbbbbbbbbbbbbbbbbb') },
    ],
  ] satisfies ReadonlyArray<readonly [string, PendingProjectOperation]>)(
    'refuses %s journaled under the request prefix, lists it as failed and discards it',
    async (_name, legacy) => {
      mockGetPendingProjectOperations.mockResolvedValue([legacy, rowBesideLegacy]);
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await result.current.getProjectListing();
      await vi.waitFor(() => {
        expect(mockCompletePending).toHaveBeenCalledWith(rowBesideLegacy.operationId);
      });
      await vi.waitFor(async () => {
        await expect(result.current.getProjectListing()).resolves.toMatchObject({
          recoveries: [{ operationId: legacy.operationId, status: 'failed', reason: 'local-state-error' }],
        });
      });
      expect(mockCommitPendingProjectDirectory).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ projectId: besideProjectId }),
      );
      expect(mockPermanentlyDeleteProjectDirectory).not.toHaveBeenCalled();
      expect(mockCompletePending).toHaveBeenCalledExactlyOnceWith(rowBesideLegacy.operationId);
      mockCompletePending.mockClear();

      mockGetPendingProjectOperations.mockResolvedValue([]);
      await act(async () => result.current.discardRecovery(journaledOperationIdSchema.parse(legacy.operationId)));

      expect(mockCompletePending).toHaveBeenCalledExactlyOnceWith(legacy.operationId);
      await expect(result.current.getProjectListing()).resolves.toMatchObject({ recoveries: [] });
    },
  );

  it('reports whether the trash mutation actually happened', async () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

    await expect(result.current.deleteProject(routeIdOf(fakeProject.id))).resolves.toBe(true);

    mockTrashProject.mockResolvedValue(undefined);
    await expect(result.current.deleteProject(routeIdOf(fakeProject.id))).resolves.toBe(false);
  });

  it('distinguishes a disconnected workspace from having none at all', async () => {
    mockIsFileSystemAccessSupported = true;
    mockListWorkspaces.mockResolvedValue([{ workspaceId: testWorkspaceId('stale') }]);
    const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
    const create = async () =>
      result.current.createProject({
        project: { name: fakeProject.name, description: '', tags: [], assets: { main: { entryPath: 'main.ts' } } },
        files: {},
        location: { kind: 'workspace', workspaceId: testWorkspaceId('stale') },
      });

    await expect(create()).rejects.toMatchObject({ code: 'disconnected', workspaceId: testWorkspaceId('stale') });

    mockListWorkspaces.mockResolvedValue([]);
    await expect(create()).rejects.toMatchObject({ code: 'missing', workspaceId: testWorkspaceId('stale') });

    mockListWorkspaces.mockResolvedValue([{ workspaceId: testWorkspaceId('stale') }]);
    mockGetWorkspace.mockResolvedValue({
      workspace: { workspaceId: testWorkspaceId('stale'), name: 'Stale', slug: 'stale' },
      handle: { kind: 'directory', name: 'Stale' },
    });
    mockCheckHandlePermission.mockResolvedValueOnce('prompt');
    await expect(create()).rejects.toMatchObject({ code: 'permission', workspaceId: testWorkspaceId('stale') });
  });

  it('uses committed chat recency for project activity and refetches the chat queries, not the listing', async () => {
    const { wrapper, queryClient } = createInspectableWrapper();
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useProjectManager(), { wrapper });
    invalidateQueries.mockClear();
    mockTouchChatRecency.mockResolvedValueOnce({ ...activityChat, recencyAt: 124 });

    await act(async () => result.current.touchChatRecency(fakeCopy, activityChat.id, 123));

    expect(mockTouchChatRecency).toHaveBeenCalledWith(fakeCopy, activityChat.id, 123);
    expect(mockTouchProjectActivity).toHaveBeenCalledWith(fakeProject.id, 124);
    const invalidated = invalidateQueries.mock.calls.map(([filters]) => filters?.queryKey);
    expect(invalidated).toEqual(
      expect.arrayContaining([['chats', fakeProject.id], ['all-chats'], ['chat', activityChat.id]]),
    );
    /* Only the project's library row moved: its listing row is rebuilt from the current pass, with no scan (FW1). */
    expect(invalidated).not.toContainEqual(['projects']);
  });

  /* W8: unread, message edits and the draft are this device's composer
   * records (D3, D9); the manager no longer offers a chat-row writer for any
   * of them, so nothing can write them back into a chat. */
  it('offers no composer writer on the chat surface', () => {
    const { result } = renderHook(() => useProjectManager(), { wrapper: createInspectableWrapper().wrapper });

    for (const removed of ['setChatUnreadState', 'setMessageEdit', 'clearMessageEdit']) {
      expect(result.current).not.toHaveProperty(removed);
    }
  });

  it('leaves no-op recency silent', async () => {
    const { wrapper, queryClient } = createInspectableWrapper();
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useProjectManager(), { wrapper });
    invalidateQueries.mockClear();
    mockTouchChatRecency.mockResolvedValueOnce(undefined);
    await act(async () => result.current.touchChatRecency(fakeCopy, activityChat.id, 2));
    expect(mockTouchProjectActivity).not.toHaveBeenCalled();
    expect(invalidateQueries).not.toHaveBeenCalled();
  });

  it('refreshes chat projections after row persistence without changing project recency', async () => {
    const { wrapper, queryClient } = createInspectableWrapper();
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useProjectManager(), { wrapper });
    invalidateQueries.mockClear();

    await act(async () => result.current.patchChat(fakeCopy, activityChat.id, 'name', 'Patched'));

    expect(mockPatchChat).toHaveBeenCalledWith(fakeCopy, activityChat.id, 'name', 'Patched');
    expect(mockTouchProjectActivity).not.toHaveBeenCalled();
    expect(invalidateQueries.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
      ['chats', fakeProject.id],
      ['all-chats'],
      ['chat', activityChat.id],
    ]);
  });

  // ── Route access answers (L8, A0.4) ─────────────────────────────────────────
  /*
   * One row per answer of `getProjectRouteAccess`, and the two reads it must
   * take again: an epoch that moves while the route is verified, and a
   * recovery that starts while the library row is read. Characterisation of
   * today's loop; ordering is held by deferred promises.
   */
  describe('route access answers (L8)', () => {
    const verified: ProjectRouteVerification = {
      status: 'verified',
      project: { projectId: fakeProjectId, manifest: projectToManifest(fakeProject) },
    };
    /** A mock call that reports when it is reached and settles only once released. */
    const held = <T>(value: T) => {
      const reached = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      return {
        reached: reached.promise,
        release: () => {
          release.resolve();
        },
        call: async (): Promise<T> => {
          reached.resolve();
          await release.promise;
          return value;
        },
      };
    };

    it('L8: should answer recovering while this tab replays a row for the project', async () => {
      mockGetPendingProjectOperations.mockResolvedValue([pendingCreate]);
      const commit = held({ status: 'committed' } as const);
      mockCommitPendingProjectDirectory.mockImplementationOnce(commit.call);
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () => {
        await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
          status: 'recovering',
          recovery: {
            operationId,
            projectId: fakeProjectId,
            kind: 'create',
            storage: { backend: 'opfs', providerBasePath: pendingCreate.providerBasePath },
            status: 'recovering',
          },
        });
      });
      expect(mockVerifyProjectRoute).not.toHaveBeenCalled();

      await act(async () => {
        await commit.reached;
        commit.release();
        await result.current.getProjectListing();
      });
    });

    it('L8: should answer recovery-failed once this tab has given up on a row for the project', async () => {
      vi.useFakeTimers();
      try {
        mockGetPendingProjectOperations.mockResolvedValue([pendingCreate]);
        mockCommitPendingProjectDirectory.mockRejectedValue(new Error('write failed'));
        const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
        await act(async () => {
          await result.current.getProjectListing();
          // Drain the recovery loop; the fake clock yields once and fires nothing.
          await vi.advanceTimersByTimeAsync(0);
        });

        await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toMatchObject({
          status: 'recovery-failed',
          recovery: {
            operationId,
            projectId: fakeProjectId,
            kind: 'create',
            storage: { backend: 'opfs', providerBasePath: pendingCreate.providerBasePath },
            status: 'failed',
            reason: 'filesystem-error',
          },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('L8: should answer unavailable when the verified route reports its storage unavailable', async () => {
      mockVerifyProjectRoute.mockResolvedValue({ status: 'unavailable' });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () => {
        await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
          status: 'unavailable',
        });
      });
      expect(mockVerifyProjectRoute).toHaveBeenCalledExactlyOnceWith({
        routeId: fakeProjectId,
        projectId: fakeProjectId,
      });
      expect(mockListProjectManifests).not.toHaveBeenCalled();
      expect(mockGetProjectLibraryState).not.toHaveBeenCalled();
    });

    it('L8: should answer ready for a verified route whose library row is not trashed', async () => {
      mockVerifyProjectRoute.mockResolvedValue(verified);
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () => {
        await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
          status: 'ready',
          project: { ...projectToManifest(fakeProject), id: fakeProject.id },
        });
      });
      expect(mockGetProjectLibraryState).toHaveBeenCalledExactlyOnceWith(fakeProject.id);
    });

    it('L8: should answer trashed for a verified route whose library row is trashed', async () => {
      mockVerifyProjectRoute.mockResolvedValue(verified);
      mockGetProjectLibraryState.mockResolvedValue(
        migratedLibraryState(fakeProjectId, { lastActivityAt: 10, deletedAt: 11 }),
      );
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () => {
        await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
          status: 'trashed',
          project: { ...projectToManifest(fakeProject), id: fakeProject.id },
        });
      });
    });

    /* W7: a route names a working copy. Two directories with no row are two new copies under minted keys, so a bare
     * project id names neither; resolving a project id to one of its copies is W8's open-by-id. */
    it('L8: should answer missing for a project id no row is keyed by, though two directories hold the project', async () => {
      mockListProjectManifests.mockResolvedValue({
        roots: [{ status: 'complete', root: { backend: 'opfs' } }],
        entries: [fakeLocator, { ...fakeLocator, relativeDirectory: 'test-project-copy' }].map((locator) => ({
          status: 'valid',
          projectId: fakeProjectId,
          manifest: projectToManifest(fakeProject),
          locator,
        })),
      });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () => {
        await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
          status: 'missing',
        });
      });
      expect(mockVerifyProjectRoute).toHaveBeenCalledExactlyOnceWith({
        routeId: fakeProjectId,
        projectId: fakeProjectId,
      });
      expect(mockGetProjectLibraryState).not.toHaveBeenCalled();
      expect([...registeredRows.values()].filter((row) => row.projectId === fakeProjectId)).toHaveLength(2);
    });

    it('L8: should answer missing when no pass discovers the project and no route names it', async () => {
      mockListProjectManifests.mockResolvedValue({
        roots: [{ status: 'complete', root: { backend: 'opfs' } }],
        entries: [],
      });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      await act(async () => {
        await expect(result.current.getProjectRouteAccess(routeIdOf(fakeProject.id))).resolves.toEqual({
          status: 'missing',
        });
      });
      expect(mockGetProjectFileSystemConfig).toHaveBeenCalledWith(fakeProject.id);
    });

    it('L8: should verify again when the discovery epoch moves while the route is being verified', async () => {
      const stale = held(verified);
      mockVerifyProjectRoute.mockImplementationOnce(stale.call).mockResolvedValueOnce({ status: 'unavailable' });
      const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });

      const access = result.current.getProjectRouteAccess(routeIdOf(fakeProject.id));
      await act(async () => stale.reached);
      act(() => {
        emitWorkerChange('fileDeleted', '/test-project/tau.json');
      });
      stale.release();

      // The verification the epoch overtook is never answered from.
      await act(async () => {
        await expect(access).resolves.toEqual({ status: 'unavailable' });
      });
      expect(mockVerifyProjectRoute).toHaveBeenCalledTimes(2);
      expect(mockGetProjectLibraryState).not.toHaveBeenCalled();
    });

    it.each(['verified', 'discovered'] as const)(
      'L8: should answer recovering when a recovery for the project starts while its %s library row is read',
      async (route) => {
        mockListProjectManifests.mockResolvedValue(validProjectDiscovery);
        mockVerifyProjectRoute.mockResolvedValue(route === 'verified' ? verified : { status: 'discovery-required' });
        mockGetProjectFileSystemConfig.mockResolvedValue({
          projectId: fakeProjectId,
          backend: 'opfs',
          providerBasePath: pendingPermanentDelete.storage.providerBasePath,
        });
        mockGetPendingProjectOperations.mockResolvedValueOnce([]).mockResolvedValue([pendingPermanentDelete]);
        const { result } = renderHook(() => useProjectManager(), { wrapper: createWrapper() });
        // Discovery is ready before the route asks, so the deletion below runs no pass and moves no epoch.
        await act(async () => result.current.getProjectListing());
        if (route === 'verified') {
          // Drop the snapshot so the route verifies instead of reading the listing.
          act(() => {
            emitWorkerChange('fileDeleted', '/unrelated-project/tau.json');
          });
        }
        const libraryRead = held<ProjectLibraryState | undefined>(
          migratedLibraryState(fakeProjectId, { lastActivityAt: 10 }),
        );
        mockGetProjectLibraryState.mockImplementationOnce(libraryRead.call);
        const deletion = held({ status: 'deleted' } as const);
        mockPermanentlyDeleteProjectDirectory.mockImplementationOnce(deletion.call);
        const verifications = mockVerifyProjectRoute.mock.calls.length;

        const access = result.current.getProjectRouteAccess(routeIdOf(fakeProject.id));
        await act(async () => libraryRead.reached);
        expect(mockVerifyProjectRoute).toHaveBeenCalledTimes(route === 'verified' ? verifications + 1 : verifications);
        // The recovery starts while the route is still reading the library row.
        const deleting = result.current.permanentlyDeleteProject(routeIdOf(fakeProject.id));
        await act(async () => deletion.reached);
        libraryRead.release();

        await act(async () => {
          await expect(access).resolves.toMatchObject({
            status: 'recovering',
            recovery: {
              operationId: pendingPermanentDelete.operationId,
              kind: 'permanent-delete',
              status: 'recovering',
            },
          });
        });
        await act(async () => {
          // The directory is gone once the delete returns, so the listing after it no longer holds the project.
          mockListProjectManifests.mockResolvedValue({ ...validProjectDiscovery, entries: [] });
          deletion.release();
          await deleting;
        });
      },
    );
  });
});
