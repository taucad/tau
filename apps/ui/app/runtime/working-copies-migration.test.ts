/**
 * W11, the migration test of the working-copies store (project identity blueprint, Migration of existing profiles; I7,
 * I8; OQ13, OQ18, OQ20). Its passing is the gate (OQ13) before the store upgrade reaches production.
 *
 * A pre-W7 profile in the shape of the operator diagnostic (`working-copies-migration.fixture.ts`) is seeded: the route
 * store `fs-handles` at version 4 with one `configs` row per project id, the Home copy of each pair bound; the app
 * database's library state and layout, the composer drafts, the cloud intents and each copy's chats, all keyed by
 * project id. The real code then runs as the app does at start: the store upgrade (v4 to v5, `workingCopies`), the
 * root configuration the file worker is given, and the library's discovery pass in its three steps (scan, plan and
 * apply, as `ProjectLibrary` composes them), over a real `WorkspaceFileService` reading both roots through the real
 * OPFS and File System Access providers.
 *
 * Run it alone: `pnpm vitest run --config apps/ui/vite.config.ts apps/ui/app/runtime/working-copies-migration.test.ts`
 * (or `pnpm nx test ui -- app/runtime/working-copies-migration.test.ts`).
 */
// oxlint-disable-next-line import/no-unassigned-import -- side-effect import polyfills IndexedDB for tests
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangeEventBus, MountTable, ProviderRegistry, ResourceQueue, WorkspaceFileService } from '@taucad/filesystem';
import type { ProjectRouteVerification } from '@taucad/filesystem';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { WorkingCopyId } from '@taucad/project-core/project-id';
import * as workerThreads from 'node:worker_threads';
import { createIsomorphicGitRevisionPort, revisionBranchName } from '@taucad/revisions';
import { appMetaConfig } from '@taucad/ui-core/constants/meta.constants';
import { defaultPanelState } from '@taucad/ui-core/constants/editor.constants';
import { composerRecordPaths } from '@taucad/chat-ui/db/composer-record-store';
import type * as HandleStore from '@taucad/files-ui/filesystem/handle-store';
import type { WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import type * as LibraryStorage from '@taucad/project-library/runtime/project-library-storage';
import type { ProjectLibraryRootFacade } from '@taucad/project-library/types/project-library-io.types';
import type { ObjectStoreWorker } from '#hooks/object-store.worker.js';
import { createCheckoutRoutes, createWorkerRevisionRegistry } from '#machines/file-manager.worker.revisions.js';
import type { WorkerProjectRevisions } from '#machines/file-manager.worker.revisions.js';
import type * as ChatFileStorage from '#db/chat-file-storage.js';
import type * as CloudIntent from '#lib/tau-cloud-intent.js';
import {
  chatOf,
  diagnosticPairs,
  diagnosticShape,
  folderName,
  folderOnlyDirectory,
  folderOnlyId,
  folderWorkspaceId,
  homeOnlyDirectory,
  homeOnlyId,
  keepHandlesByReference,
  pairDirectory,
  pairTimes,
  profileEpoch,
  writeProfileRoots,
} from '#runtime/working-copies-migration.fixture.js';
import type { DiagnosticPair, ProfileRoots } from '#runtime/working-copies-migration.fixture.js';
import { editorPaneIdSchema } from '@taucad/ui-core/types/editor-pane-id';
import { chatNameSchema } from '@taucad/project-core/stored-chat-id';

vi.mock('@taucad/ui-core/lib/build-target', () => ({ isDesktopTarget: false }));

/* The object-store worker's own API, in this realm: `expose` hands it over instead of posting it to a port. */
const exposed = vi.hoisted(() => ({ api: undefined as unknown }));
vi.mock('comlink', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  expose: (api: unknown) => {
    exposed.api = api;
  },
}));

const fsHandles = `${appMetaConfig.databasePrefix}fs-handles`;

/* Node's own Web Locks manager, the browser's API: jsdom has none. */
// oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- Node's typings predate `worker_threads.locks`.
const nodeLocks = (workerThreads as unknown as Readonly<{ locks: LockManager }>).locks;

/* ------------------------------------------------------------------------------------------------------------------ */
/* Seeding the pre-W7 profile. */

const openRaw = async (name: string, version: number, upgrade: (db: IDBDatabase) => void): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    request.addEventListener('upgradeneeded', () => {
      upgrade(request.result);
    });
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('open failed'));
    });
  });

const commit = async (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.addEventListener('complete', () => {
      resolve();
    });
    tx.addEventListener('error', () => {
      reject(tx.error ?? new Error('write failed'));
    });
  });

/** Every `configs` row a pre-W7 build held: each project bound to one directory, a pair's to its Home copy. */
const v4Configs = (): Array<Record<string, string>> => [
  ...diagnosticPairs.map((pair) => ({
    projectId: pair.projectId,
    backend: 'opfs',
    providerBasePath: pairDirectory(pair, 'home'),
  })),
  ...Array.from({ length: diagnosticShape.home - diagnosticShape.pairs }, (_, index) => ({
    projectId: homeOnlyId(index),
    backend: 'opfs',
    providerBasePath: homeOnlyDirectory(index),
  })),
  ...Array.from({ length: diagnosticShape.workspace - diagnosticShape.pairs }, (_, index) => ({
    projectId: folderOnlyId(index),
    backend: 'webaccess',
    workspaceId: folderWorkspaceId,
    providerBasePath: folderOnlyDirectory(index),
  })),
];

/** The route store as an older build left it: version 4, `configs` by project id, the folder granted, Home pinned. */
const seedRouteStoreV4 = async (roots: ProfileRoots): Promise<void> => {
  const db = await openRaw(fsHandles, 4, (created) => {
    created.createObjectStore('handles');
    created.createObjectStore('configs', { keyPath: 'projectId' });
    created.createObjectStore('workspaces', { keyPath: 'workspaceId' });
    created.createObjectStore('meta', { keyPath: 'key' });
  });
  const tx = db.transaction(['handles', 'configs', 'workspaces', 'meta'], 'readwrite');
  for (const config of v4Configs()) {
    tx.objectStore('configs').put(config);
  }
  tx.objectStore('workspaces').put({
    workspaceId: folderWorkspaceId,
    name: folderName,
    slug: folderName,
    lastConnectedAt: profileEpoch - 2 * 86_400_000,
  });
  tx.objectStore('handles').put(roots.workspace, folderWorkspaceId);
  tx.objectStore('meta').put({ key: 'home-storage-backend', backend: 'opfs' });
  await commit(tx);
  db.close();
};

/** The layout a pair's Home copy holds, by project id: its focused chat names the copy. */
const layoutOf = (pair: DiagnosticPair) => ({
  workingCopyId: migratedWorkingCopyId(pair.projectId),
  openFiles: [],
  activePaneId: editorPaneIdSchema.parse(`pane-${pair.projectId.slice(-2)}`),
  focusedChatId: chatOf(pair, 'home'),
  panelState: defaultPanelState,
  fileSidebars: {},
  graphicsBackendPreferences: {},
});

/** A composer draft by project id, in Home's own app state (audit row 16). */
const draftPath = (pair: DiagnosticPair): string =>
  composerRecordPaths.chat(migratedWorkingCopyId(pair.projectId), chatOf(pair, 'home')).replace(/^\//u, '');

/** The device state an older build kept by project id: library rows, layouts, drafts and cloud intents. */
const seedDeviceState = async (roots: ProfileRoots, worker: ObjectStoreWorker): Promise<void> => {
  await worker.createProjectLibraryStates(
    v4Configs().map(({ projectId }, index) => {
      const pair = diagnosticPairs.find((candidate) => candidate.projectId === projectId);
      const times = pair === undefined ? undefined : pairTimes(pair, diagnosticPairs.indexOf(pair));
      const parsed = projectIdSchema.parse(projectId);
      return {
        workingCopyId: migratedWorkingCopyId(parsed),
        projectId: parsed,
        lastActivityAt: times?.home ?? 1_700_000_000_000 + index,
      };
    }),
  );
  for (const pair of diagnosticPairs) {
    // oxlint-disable-next-line no-await-in-loop -- five rows, one transaction each, as the app writes them.
    await worker.updateEditorState(layoutOf(pair));
    roots.home.put(draftPath(pair), JSON.stringify({ version: 1, mode: 'agent' }), 1);
    if (pair.cloud === 'connected') {
      localStorage.setItem(`tau:tau-cloud-intent:${pair.projectId}`, 'connected');
    }
  }
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* The app, started over the profile. */

type Profile = Readonly<{
  roots: ProfileRoots;
  service: WorkspaceFileService;
  mounts: MountTable;
  store: typeof HandleStore;
  storage: typeof LibraryStorage;
  worker: ObjectStoreWorker;
  chats: ReturnType<typeof ChatFileStorage.createChatFileStore>;
  cloudIntent: typeof CloudIntent;
  fileManager: ProjectLibraryRootFacade;
  released: WorkingCopyId[];
}>;

const startProfile = async (): Promise<Profile> => {
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  vi.resetModules();
  const roots = writeProfileRoots();
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      getDirectory: async () => roots.home,
      persisted: async () => true,
      persist: async () => true,
      estimate: async () => ({ usage: 0, quota: 1 }),
    },
  });
  vi.stubGlobal('FileSystemObserver', undefined);
  await seedRouteStoreV4(roots);
  await import('#hooks/object-store.worker.js');
  const worker = exposed.api as ObjectStoreWorker;
  await seedDeviceState(roots, worker);

  /* Started: the route store opens (the upgrade), and the worker is given the roots and routes it reads. */
  const store = await import('@taucad/files-ui/filesystem/handle-store');
  const storage = await import('@taucad/project-library/runtime/project-library-storage');
  const { createChatFileStore } = await import('#db/chat-file-storage.js');
  const cloudIntent = await import('#lib/tau-cloud-intent.js');
  const registry = new ProviderRegistry({ databasePrefix: appMetaConfig.databasePrefix });
  const rootKey = 'memory:working-copies-migration';
  const mounts = new MountTable();
  mounts.mount('/', await registry.getProvider({ backend: 'memory', storageRootKey: rootKey }), {
    class: 'authored',
    backend: 'memory',
    storageRootKey: rootKey,
  });
  const service = new WorkspaceFileService({
    providerRegistry: registry,
    resourceQueue: new ResourceQueue(),
    eventBus: new ChangeEventBus(),
    mountTable: mounts,
  });
  const syncProjectRoots = async (): Promise<void> => {
    await service.configureProjectRoots(await store.getProjectRootConfigs());
  };
  await syncProjectRoots();
  const fileManager = {
    client: service,
    recordFiles: service,
    scopedStorage: service,
    workspace: { syncProjectRoots },
  } as unknown as ProjectLibraryRootFacade;
  const chats = createChatFileStore({
    client: service as unknown as ChatFileStorage.ChatStoreClient,
    workingCopies: async () => {
      const rows = await store.getAllProjectFileSystemConfigs();
      return rows.map(({ workingCopyId, projectId }) => ({ workingCopyId, projectId }));
    },
  });
  return { roots, service, mounts, store, storage, worker, chats, cloudIntent, fileManager, released: [] };
};

/** One discovery pass, as `ProjectLibrary` runs it, then the listing it publishes. */
const runPass = async (profile: Profile) => {
  const { storage, fileManager, worker, service } = profile;
  const scan = await storage.scanDiscovery(fileManager, () => []);
  const plan = await storage.planDiscovery(scan, {
    readiedWorker: async () => worker,
    probe: async (projectId, locators) => service.probeProjectDirectories({ projectId, locators }),
    readEvidence: async (projectId, locator) =>
      storage.readLocatorEvidence(fileManager.scopedStorage, projectId, locator),
    journaled: () => [],
  });
  const applied = await storage.applyDiscovery(fileManager, async () => worker, {
    writes: plan.writes,
    stopped: () => false,
    releaseIntent: (key) => {
      profile.released.push(key);
    },
  });
  const listing = await storage.buildProjectListing(
    { recordFiles: service as unknown as RecordFiles, worker },
    plan.result,
    () => [],
  );
  return { plan, applied, listing };
};

/** The record reads the listing takes: the authority's own. */
type RecordFiles = Parameters<typeof LibraryStorage.buildProjectListing>[0]['recordFiles'];

const directoryOf = (row: HandleStore.ProjectFileSystemConfig): string => `${row.backend}:${row.providerBasePath}`;

const rowsByPlace = async (store: typeof HandleStore): Promise<Map<string, WorkingCopyRow>> => {
  const rows = await store.getAllProjectFileSystemConfigs();
  return new Map(rows.map((row) => [directoryOf(row), row]));
};

const home = (pair: DiagnosticPair): string => `opfs:${pairDirectory(pair, 'home')}`;
const twin = (pair: DiagnosticPair): string => `webaccess:${pairDirectory(pair, 'workspace')}`;

/* ------------------------------------------------------------------------------------------------------------------ */

describe('W11: an operator-shaped profile migrates to one row per directory (I8, OQ13)', () => {
  let restoreClone: () => void;
  let profile: Profile;

  beforeEach(async () => {
    restoreClone = keepHandlesByReference();
    profile = await startProfile();
  });

  afterEach(() => {
    profile.service.dispose();
    restoreClone();
    vi.unstubAllGlobals();
  });

  it('should copy every route row to a migrated row keyed by its project id, leaving configs in place', async () => {
    const rows = await profile.store.getAllProjectFileSystemConfigs();

    expect(rows).toHaveLength(v4Configs().length);
    for (const row of rows) {
      expect(row.workingCopyId).toBe(row.projectId);
      expect(row.origin).toBe('migrated');
    }
    const db = await openRaw(fsHandles, 5, () => undefined);
    try {
      const configs = await new Promise<unknown[]>((resolve) => {
        const request = db.transaction('configs', 'readonly').objectStore('configs').getAll();
        request.addEventListener('success', () => {
          resolve(request.result);
        });
      });
      expect(configs).toHaveLength(v4Configs().length);
    } finally {
      db.close();
    }
  });

  it('should list every directory as its own row, with no duplicate-id state and no conflict card', async () => {
    const before = { home: profile.roots.home.snapshot(), workspace: profile.roots.workspace.snapshot() };

    const { listing, applied } = await runPass(profile);

    expect(applied.skipped).toBe(false);
    expect(listing.projects).toHaveLength(diagnosticShape.home + diagnosticShape.workspace);
    expect(listing.conflicts).toEqual([]);
    expect(listing.awayCopies ?? []).toEqual([]);
    expect(listing.unknownCopies ?? []).toEqual([]);
    expect(JSON.stringify(listing)).not.toContain('duplicate-id');
    const places = listing.projects.map(({ locator }) => `${locator.storageRootKey}/${locator.relativeDirectory}`);
    expect(new Set(places).size).toBe(places.length);
    const keys = listing.projects.map(({ library }) => library.workingCopyId);
    expect(new Set(keys).size).toBe(keys.length);
    for (const pair of diagnosticPairs) {
      expect(listing.projects.filter((project) => project.projectId === pair.projectId)).toHaveLength(2);
    }

    /* Nothing is written to or removed from any project directory (I8), and no device state is released. */
    expect(profile.roots.home.snapshot()).toEqual(before.home);
    expect(profile.roots.workspace.snapshot()).toEqual(before.workspace);
    expect(profile.released).toEqual([]);
    const rowsAfter = await profile.store.getAllProjectFileSystemConfigs();
    expect(rowsAfter).toHaveLength(diagnosticShape.home + diagnosticShape.workspace);
  });

  it("should keep each pair's migrated copy on its project-id key with its device state, and mint the twin's", async () => {
    const { listing } = await runPass(profile);
    const rows = await rowsByPlace(profile.store);

    for (const [index, pair] of diagnosticPairs.entries()) {
      const migrated = rows.get(home(pair))!;
      const minted = rows.get(twin(pair))!;
      const times = pairTimes(pair, index);
      expect(migrated).toMatchObject({ workingCopyId: pair.projectId, projectId: pair.projectId, origin: 'migrated' });
      expect(minted).toMatchObject({ projectId: pair.projectId, origin: 'discovered' });
      expect(workingCopyIdSchema.safeParse(minted.workingCopyId).success).toBe(true);

      /* The migrated copy keeps its layout, library row, draft and cloud intent; the twin starts with none of them. */
      // oxlint-disable-next-line no-await-in-loop -- one pair at a time, for a readable failure.
      expect(await profile.worker.getEditorState(migrated.workingCopyId)).toMatchObject({
        activePaneId: layoutOf(pair).activePaneId,
        focusedChatId: chatOf(pair, 'home'),
      });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      expect(await profile.worker.getEditorState(minted.workingCopyId)).toBeUndefined();
      const migratedEntry = listing.projects.find(
        (project) => project.library.workingCopyId === migrated.workingCopyId,
      )!;
      const mintedEntry = listing.projects.find((project) => project.library.workingCopyId === minted.workingCopyId)!;
      expect(migratedEntry.library).toMatchObject({ lastActivityAt: times.home });
      expect(migratedEntry.library.deletedAt).toBeUndefined();
      /* The twin's Trash state and recency come from its own directory (Migration step 2). */
      expect(mintedEntry.library.lastActivityAt).toBe(times.workspace);
      expect(mintedEntry.library.deletedAt !== undefined).toBe(pair.workspaceInTrash);
      expect(profile.roots.home.snapshot().has(draftPath(pair))).toBe(true);
      expect(
        profile.roots.home
          .snapshot()
          .has(composerRecordPaths.chat(minted.workingCopyId, chatOf(pair, 'home')).slice(1)),
      ).toBe(false);
      expect(profile.cloudIntent.tauCloudIntent.get(migrated.workingCopyId)).toBe(
        pair.cloud === 'connected' ? 'connected' : undefined,
      );
      expect(profile.cloudIntent.tauCloudIntent.get(minted.workingCopyId)).toBeUndefined();

      /* Each copy's chats are its own, read through its own key. */
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const homeChats = await profile.chats.getChatsForResource(migrated.workingCopyId);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const twinChats = await profile.chats.getChatsForResource(minted.workingCopyId);
      expect(homeChats.map((chat) => chat.id)).toEqual([chatOf(pair, 'home')]);
      expect(twinChats.map((chat) => chat.id)).toEqual([chatOf(pair, 'workspace')]);
    }
  });

  it.each(diagnosticPairs.map((pair, index) => ({ pair, label: `pair ${String(index + 1)}: ${pair.rule}` })))(
    'should hold or join the folder twin as its evidence says ($label)',
    async ({ pair }) => {
      await runPass(profile);
      const rows = await rowsByPlace(profile.store);

      expect(rows.get(twin(pair))?.cloudHeld).toEqual(pair.expectedHold);
      /* The migrated copy is never the one held: the row registered earliest keeps its devices (OQ12). */
      expect(rows.get(home(pair))?.cloudHeld).toBeUndefined();
    },
  );

  it('should open every copy by its own key, at its own directory', async () => {
    await runPass(profile);
    const rows = await profile.store.getAllProjectFileSystemConfigs();

    const verified = await Promise.all(
      rows.map(async (row) => ({
        row,
        verification: await profile.service.verifyProjectRoute({
          routeId: row.workingCopyId,
          projectId: row.projectId,
        }),
      })),
    );
    for (const { row, verification } of verified) {
      expect(verification.status).toBe('verified');
      const { providerBasePath, storageRootKey } = verification as Extract<
        ProjectRouteVerification,
        { status: 'verified' }
      >;
      expect(providerBasePath).toBe(row.providerBasePath);
      expect(row.backend).not.toBe('memory');
      if (row.backend !== 'memory') {
        expect(storageRootKey).toBe(profile.storage.persistentStorageRootKey(row));
      }
    }
    const placed = await rowsByPlace(profile.store);
    const main = async (place: string): Promise<unknown> =>
      profile.service.readFile(`/projects/${placed.get(place)!.workingCopyId}/main.ts`, 'utf8');
    const opened = await Promise.all(
      diagnosticPairs.map(async (pair) => [await main(home(pair)), await main(twin(pair))]),
    );
    expect(opened).toEqual(
      diagnosticPairs.map((pair) => [
        `// ${pairDirectory(pair, 'home')}\n`,
        `// ${pairDirectory(pair, 'workspace')}\n`,
      ]),
    );
  });

  it('should change nothing on a second pass', async () => {
    const first = await runPass(profile);
    const rowsAfterFirst = await profile.store.getAllProjectFileSystemConfigs();
    const before = { home: profile.roots.home.snapshot(), workspace: profile.roots.workspace.snapshot() };

    const second = await runPass(profile);

    expect(second.plan.writes.deletes).toEqual([]);
    expect(second.plan.writes.upserts.filter((upsert) => (upsert as { kind: string }).kind !== 'facts')).toEqual([]);
    expect(await profile.store.getAllProjectFileSystemConfigs()).toEqual(rowsAfterFirst);
    expect(second.listing.projects.map(({ library }) => library)).toEqual(
      first.listing.projects.map(({ library }) => library),
    );
    expect(profile.roots.home.snapshot()).toEqual(before.home);
    expect(profile.roots.workspace.snapshot()).toEqual(before.workspace);
    expect(profile.released).toEqual([]);
  });
});

describe('W11: two working copies of one project are live at once (I7)', () => {
  let restoreClone: () => void;
  let profile: Profile;

  beforeEach(async () => {
    restoreClone = keepHandlesByReference();
    profile = await startProfile();
    await runPass(profile);
  });

  afterEach(() => {
    profile.service.dispose();
    restoreClone();
    vi.unstubAllGlobals();
  });

  it("should keep each copy's mount, layout and chat writes to its own directory", async () => {
    const [pair] = diagnosticPairs as [DiagnosticPair];
    const rows = await rowsByPlace(profile.store);
    const migrated = rows.get(home(pair))!;
    const minted = rows.get(twin(pair))!;
    const homeDirectory = pairDirectory(pair, 'home');
    const twinDirectory = pairDirectory(pair, 'workspace');

    /* A chat written through each key lands in that copy's directory only. */
    const now = profileEpoch + 86_400_000;
    await profile.chats.putChatRecord(migrated.workingCopyId, {
      id: chatNameSchema.parse('chat_writtenhome'),
      resourceId: pair.projectId,
      name: 'Home write',
      messages: [],
      createdAt: now,
      updatedAt: now,
    });
    await profile.chats.putChatRecord(minted.workingCopyId, {
      id: chatNameSchema.parse('chat_writtentwin'),
      resourceId: pair.projectId,
      name: 'Twin write',
      messages: [],
      createdAt: now,
      updatedAt: now,
    });
    const homeFiles = [...profile.roots.home.snapshot().keys()];
    const twinFiles = [...profile.roots.workspace.snapshot().keys()];
    expect(homeFiles).toContain(`${homeDirectory}/.tau/chats/chat_writtenhome/chat.json`);
    expect(homeFiles.some((path) => path.includes('chat_writtentwin'))).toBe(false);
    expect(twinFiles).toContain(`${twinDirectory}/.tau/chats/chat_writtentwin/chat.json`);
    expect(twinFiles.some((path) => path.includes('chat_writtenhome'))).toBe(false);

    /* A file written through one copy's mount never reaches the other's directory. */
    await profile.service.writeFile(`/projects/${minted.workingCopyId}/main.ts`, '// edited in the twin\n');
    expect(await profile.service.readFile(`/projects/${migrated.workingCopyId}/main.ts`, 'utf8')).toBe(
      `// ${homeDirectory}\n`,
    );

    /* Each copy's layout is its own: the twin's first layout leaves the migrated copy's as it was. */
    await profile.worker.updateEditorState({
      ...layoutOf(pair),
      workingCopyId: minted.workingCopyId,
      activePaneId: editorPaneIdSchema.parse('twin'),
    });
    const migratedLayout = await profile.worker.getEditorState(migrated.workingCopyId);
    const mintedLayout = await profile.worker.getEditorState(minted.workingCopyId);
    expect(migratedLayout?.activePaneId).toBe(layoutOf(pair).activePaneId);
    expect(mintedLayout?.activePaneId).toBe('twin');
  });

  /** Open both copies of a pair as the file worker does: one revision root per key, over the copy's own route. */
  const openRevisions = async (pair: DiagnosticPair) => {
    const rows = await rowsByPlace(profile.store);
    const migrated = rows.get(home(pair))!;
    const minted = rows.get(twin(pair))!;
    /* The copy's route is mounted once it is verified, as an open verifies it first. */
    for (const row of [migrated, minted]) {
      // oxlint-disable-next-line no-await-in-loop -- two routes, verified in turn.
      await profile.service.verifyProjectRoute({ routeId: row.workingCopyId, projectId: row.projectId });
    }
    const checkoutRoutes = createCheckoutRoutes({ mountTable: profile.mounts, fileService: profile.service });
    const registry = createWorkerRevisionRegistry({
      createPort: (copy) =>
        createIsomorphicGitRevisionPort({
          filesystem: profile.service.createRootedFileSystem(`/projects/${copy.key}`, undefined, {
            placeholders: 'raw',
          }),
          checkouts: checkoutRoutes(copy),
        }),
      filesystem: (root) => profile.service.createRootedFileSystem(root, undefined, { placeholders: 'raw' }),
      observe: () => () => undefined,
    });
    const connect = (row: WorkingCopyRow): void => {
      const channel = new MessageChannel();
      registry.connect(channel.port1, { workingCopyId: row.workingCopyId, projectId: row.projectId });
      channel.port2.start();
      channel.port2.postMessage({ command: 'setActor', actor: { kind: 'user', id: 'usr_page', name: 'Page Person' } });
    };
    const rootOf = async (row: WorkingCopyRow): Promise<WorkerProjectRevisions> =>
      vi.waitFor(
        async () => {
          const root = registry.roots().get(row.workingCopyId);
          expect(root).toBeDefined();
          return root!;
        },
        { timeout: 10_000 },
      );
    return { migrated, minted, connect, rootOf };
  };

  it("should open each copy's revisions under its own key's lock, the two at once (I7)", async () => {
    const requested: string[] = [];
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: async (name: string, ...rest: unknown[]) => {
          requested.push(name);
          // oxlint-disable-next-line @typescript-eslint/consistent-type-assertions -- the real manager's own overloads.
          return (nodeLocks.request as (...args: unknown[]) => Promise<unknown>)(name, ...rest);
        },
        query: async () => nodeLocks.query(),
      },
    });
    try {
      const pair = diagnosticPairs[3]!;
      const { migrated, minted, connect, rootOf } = await openRevisions(pair);
      const openLock = (row: WorkingCopyRow): string => `tau:revisions-open:${row.workingCopyId}`;

      /* The migrated copy's open step is held for as long as this test says; the twin's open is not kept waiting. */
      const released = Promise.withResolvers<void>();
      const holding = Promise.withResolvers<void>();
      const held = nodeLocks.request(openLock(migrated), async () => {
        holding.resolve();
        await released.promise;
      });
      await holding.promise;
      connect(migrated);
      connect(minted);
      const twinRoot = await rootOf(minted);
      await vi.waitFor(
        async () => {
          expect(twinRoot.status()).toMatchObject({ checkoutRoot: `/projects/${minted.workingCopyId}` });
          const snapshot = await nodeLocks.query();
          expect(snapshot.held?.map((lock) => lock.name)).toContain(openLock(migrated));
          expect(requested).toContain(openLock(minted));
        },
        { timeout: 10_000 },
      );
      released.resolve();
      await held;
      const homeRoot = await rootOf(migrated);
      await vi.waitFor(
        () => {
          expect(homeRoot.status()).toMatchObject({ checkoutRoot: `/projects/${migrated.workingCopyId}` });
        },
        { timeout: 10_000 },
      );
      /* Every lock either copy names is its own key's: the project id names none of the twin's. */
      const keyed = requested.filter((name) => name.startsWith('tau:revisions-'));
      expect(keyed.filter((name) => name.includes(minted.workingCopyId)).length).toBeGreaterThan(0);
      expect(keyed.every((name) => name.includes(minted.workingCopyId) || name.includes(migrated.workingCopyId))).toBe(
        true,
      );
    } finally {
      Reflect.deleteProperty(navigator, 'locks');
    }
  });

  it("should give each copy's branch a linked checkout of its own, beside its own directory (I7, I14)", async () => {
    const pair = diagnosticPairs[3]!;
    const { migrated, minted, connect, rootOf } = await openRevisions(pair);
    connect(migrated);
    connect(minted);
    const homeRoot = await rootOf(migrated);
    const twinRoot = await rootOf(minted);
    for (const root of [homeRoot, twinRoot]) {
      // oxlint-disable-next-line no-await-in-loop -- one copy at a time: a branch needs a recorded revision.
      await root.saveRevision();
    }

    const homeBranch = await homeRoot.createBranch('feature');
    const twinBranch = await twinRoot.createBranch('feature');

    expect(homeBranch.checkoutRoot).toBe(`/checkouts/${migrated.workingCopyId}/${homeBranch.checkoutId}`);
    expect(twinBranch.checkoutRoot).toBe(`/checkouts/${minted.workingCopyId}/${twinBranch.checkoutId}`);
    /* A file written in the twin's checkout reaches neither the migrated copy's checkout nor its directory. */
    await profile.service
      .createRootedFileSystem(twinBranch.checkoutRoot)
      .writeFile('main.ts', '// edited in the twin checkout\n');
    expect(await profile.service.createRootedFileSystem(homeBranch.checkoutRoot).readFile('main.ts', 'utf8')).toBe(
      `// ${pairDirectory(pair, 'home')}\n`,
    );
    const homeFiles = [...profile.roots.home.snapshot().keys()];
    const twinFiles = [...profile.roots.workspace.snapshot().keys()];
    /* Each copy records its checkout in its own `.git` and keeps its tree in its own storage root (OQ6). */
    const treeOf = (root: WorkerProjectRevisions): string =>
      root.status().branches.find((branch) => branch.name === revisionBranchName('feature'))?.checkoutTree ?? '';
    expect(treeOf(homeRoot)).not.toBe(treeOf(twinRoot));
    expect(homeFiles).toContain(`${pairDirectory(pair, 'home')}/.git/tau-checkouts/${homeBranch.checkoutId}.json`);
    expect(twinFiles).toContain(`${pairDirectory(pair, 'workspace')}/.git/tau-checkouts/${twinBranch.checkoutId}.json`);
    expect(homeFiles).toContain(`${treeOf(homeRoot)}/main.ts`);
    expect(twinFiles).toContain(`${treeOf(twinRoot)}/main.ts`);
    expect(homeFiles.some((path) => path.startsWith(`${treeOf(twinRoot)}/`))).toBe(false);
    expect(twinFiles.some((path) => path.startsWith(`${treeOf(homeRoot)}/`))).toBe(false);
  });
});
