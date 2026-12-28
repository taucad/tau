import type { ChatId } from '@taucad/project-core/chat-id';
import { testChatId } from '#services/agent-ids.fixture.js';
import { projectToManifest } from '@taucad/types';
import { createProjectFixture } from '@taucad/ui-core/lib/project.fixture';
// oxlint-disable-next-line import/no-unassigned-import -- side-effect import polyfills IndexedDB for tests
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Project } from '@taucad/types';
import { IndexedDbStorageProvider } from '#db/indexeddb-storage.js';
import { defaultPanelState } from '@taucad/ui-core/constants/editor.constants';
import type { PendingProjectOperation } from '@taucad/project-library/types/pending-project-operation.types';
import type { EditorState } from '@taucad/ui-core/types/editor.types';
import type { ProjectLibraryState } from '@taucad/project-library/types/project-library.types';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { editorPaneIdSchema } from '@taucad/ui-core/types/editor-pane-id';
import { journaledOperationIdSchema } from '@taucad/project-library/types/journal-ids';

const projectOneId = projectIdSchema.parse('proj_one000000000000000000');
const projectTwoId = projectIdSchema.parse('proj_two000000000000000000');
const copyOne = migratedWorkingCopyId(projectOneId);
const copyTwo = migratedWorkingCopyId(projectTwoId);
const missingCopy = migratedWorkingCopyId(projectIdSchema.parse('proj_missing00000000000000'));

/** A migrated row's library state: its key is its project id (OQ3). */
const libraryStateOf = (projectId: string, fields: Omit<ProjectLibraryState, 'workingCopyId' | 'projectId'>) => {
  const parsed = projectIdSchema.parse(projectId);
  return { workingCopyId: migratedWorkingCopyId(parsed), projectId: parsed, ...fields };
};

// ===========================================================================
// Helpers
// ===========================================================================

let projectSequence = 0;

const nextProjectId = (): ProjectId => projectIdSchema.parse(`proj_${String(projectSequence++).padStart(21, '0')}`);

const sampleManifest = (id = nextProjectId()): Project =>
  createProjectFixture({
    id: migratedWorkingCopyId(id),
    name: 'Test Project',
    description: 'test project',
    tags: [],
    assets: { main: { entryPath: 'index.ts' } },
  });

async function freshProject(provider: IndexedDbStorageProvider): Promise<ProjectLibraryState> {
  return provider.createProjectLibraryState(libraryStateOf(nextProjectId(), { lastActivityAt: 1 }));
}

type TrackedConnection = { readonly db: IDBDatabase; closeCalls: number };

/** Record every connection the provider opens so leaks are observable. */
const trackConnections = (): TrackedConnection[] => {
  const factory = globalThis.indexedDB;
  const openDatabase = factory.open.bind(factory);
  const connections: TrackedConnection[] = [];
  factory.open = ((name: string, version?: number) => {
    const request = openDatabase(name, version);
    request.addEventListener('success', () => {
      const { result: db } = request;
      const entry: TrackedConnection = { db, closeCalls: 0 };
      const close = db.close.bind(db);
      db.close = () => {
        entry.closeCalls++;
        close();
      };
      connections.push(entry);
    });
    return request;
  }) as typeof factory.open;
  return connections;
};

/** Create the pre-v8 database and keep the connection open, as a stale tab would. */
const openStaleLegacyConnection = async (): Promise<IDBDatabase> =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('tau-db', 7);
    request.addEventListener('upgradeneeded', () => {
      const db = request.result;
      db.createObjectStore('projects', { keyPath: 'id' });
      db.createObjectStore('chats', { keyPath: 'id' }).createIndex('resourceId', 'resourceId', { unique: false });
      db.createObjectStore('editor', { keyPath: 'projectId' });
      db.createObjectStore('pendingProjectOperations', { keyPath: 'operationId' });
      db.createObjectStore('projectLibraryStates', { keyPath: 'projectId' });
    });
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('Failed to create the legacy database fixture'));
    });
  });

// ===========================================================================
// Test setup -- reset fake IndexedDB between every test for full isolation.
// IndexedDbStorageProvider uses a fixed `tau-db` name, so we replace the
// global factory rather than using unique DB names per test.
// ===========================================================================

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  projectSequence = 0;
});

describe('IndexedDbStorageProvider', () => {
  // The v12 cut retains device state while removing the old portable editor fields.
  it('upgrades v9 to v13, preserves domain and device rows, and drops chats and portable fields', async () => {
    const libraryRow = { projectId: 'proj_kept00000000000000000', lastActivityAt: 42 };
    const kept = migratedWorkingCopyId(projectIdSchema.parse(libraryRow.projectId));
    const chatRow = { id: 'cht_kept', resourceId: 'proj_kept00000000000000000', name: 'Kept chat', messages: [] };
    const editorRow = {
      projectId: libraryRow.projectId,
      openFiles: [],
      activePaneId: undefined,
      focusedChatId: chatRow.id,
      panelState: defaultPanelState,
      workbenchLayout: undefined,
      viewerLayout: undefined,
      viewSettings: { old: { entryPath: 'index.ts' } },
      updatedAt: 42,
    };
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('tau-db', 9);
      request.addEventListener('upgradeneeded', () => {
        const db = request.result;
        const chats = db.createObjectStore('chats', { keyPath: 'id' });
        chats.createIndex('resourceId', 'resourceId', { unique: false });
        chats.put(chatRow);
        db.createObjectStore('editor', { keyPath: 'projectId' }).put(editorRow);
        db.createObjectStore('pendingProjectOperations', { keyPath: 'operationId' });
        db.createObjectStore('projectLibraryStates', { keyPath: 'projectId' }).put(libraryRow);
      });
      request.addEventListener('success', () => {
        request.result.close();
        resolve();
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('Failed to create the v8 database fixture'));
      });
    });

    const provider = new IndexedDbStorageProvider();
    await expect(provider.getProjectLibraryState(kept)).resolves.toEqual({ workingCopyId: kept, ...libraryRow });
    await expect(provider.getEditorState(kept)).resolves.toMatchObject({
      focusedChatId: chatRow.id,
      fileSidebars: {},
      graphicsBackendPreferences: {},
    });
    expect(await provider.getEditorState(kept)).not.toHaveProperty('viewSettings');
    await expect(provider.getAppUiPreferences()).resolves.toEqual({ id: 'singleton', projectDisclosure: {} });

    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('tau-db');
      request.addEventListener('success', () => {
        resolve(request.result);
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('Failed to reopen the database'));
      });
    });
    expect(upgraded.version).toBe(13);
    expect([...upgraded.objectStoreNames]).toContain('appUiPreferences');
    /* No migration and no shim (A31/I15): the chat store is gone, and a chat is
     * `.tau/chats/<id>/chat.json` inside its project. */
    expect([...upgraded.objectStoreNames]).not.toContain('chats');
    upgraded.close();
  });

  it('cuts a v11 editor row to device fields while retaining sidebar pixels, backend and Restore seeds', async () => {
    const previousLayout = {
      layout: { version: 1, viewer: { kind: 'group', tabs: [{ kind: 'view', view: 'v-prior' }] } },
      views: { 'v-prior': { version: 1, entryPath: 'models/other.ts' } },
    };
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('tau-db', 11);
      request.addEventListener('upgradeneeded', () => {
        request.result.createObjectStore('editor', { keyPath: 'projectId' }).put({
          projectId: projectOneId,
          openFiles: [
            { paneId: editorPaneIdSchema.parse('pane-a'), path: 'main.ts', name: 'main.ts', lastAccessedAt: 1 },
          ],
          activePaneId: editorPaneIdSchema.parse('pane-a'),
          focusedChatId: 'chat-a',
          panelState: defaultPanelState,
          previousLayout,
          workbenchLayout: {
            panels: {
              'pane-a': { params: { filePath: 'main.ts', filesWidth: 312 } },
              'pane-b': { params: { filePath: 'parts/other.ts', filesWidth: 240 } },
            },
          },
          viewerLayout: { grid: {} },
          viewSettings: {
            'v-one': { entryPath: 'main.ts', graphicsSettings: { graphicsBackend: 'webgpu' } },
            'v-two': { entryPath: 'parts/other.ts', graphicsSettings: { graphicsBackend: 'webgl' } },
          },
          unitSettings: { 'main.ts': { renderTimeout: 30_000 } },
          modelComponentDisplay: { schemaVersion: 1, unitsById: {} },
          updatedAt: 42,
        });
      });
      request.addEventListener('success', () => {
        request.result.close();
        resolve();
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('Failed to open legacy database'));
      });
    });
    const provider = new IndexedDbStorageProvider();
    const row = await provider.getEditorState(copyOne);
    expect(row).toEqual({
      workingCopyId: copyOne,
      openFiles: [{ paneId: editorPaneIdSchema.parse('pane-a'), path: 'main.ts', name: 'main.ts', lastAccessedAt: 1 }],
      activePaneId: editorPaneIdSchema.parse('pane-a'),
      focusedChatId: 'chat-a',
      panelState: defaultPanelState,
      fileSidebars: { 'main.ts': 312, 'parts/other.ts': 240 },
      graphicsBackendPreferences: { 'v-one': 'webgpu', 'v-two': 'webgl' },
      previousLayout,
      updatedAt: 42,
    });
    await provider.updateEditorState({ ...row!, focusedChatId: testChatId('chat-b') });
    expect(await provider.getEditorState(copyOne)).toEqual({
      ...row,
      focusedChatId: 'chat-b',
      // oxlint-disable-next-line typescript/no-unsafe-assignment -- Vitest's asymmetric matcher is intentionally typed any.
      updatedAt: expect.any(Number),
    });
  });

  // A profile that never had the database gets the same stores from the same
  // handler — there is no version-conditional branch left to diverge.
  it('bootstraps every current store on a fresh profile', async () => {
    const provider = new IndexedDbStorageProvider();
    await provider.getProjectLibraryState(missingCopy);

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('tau-db');
      request.addEventListener('success', () => {
        resolve(request.result);
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('Failed to open the database'));
      });
    });
    expect(db.version).toBe(13);
    expect([...db.objectStoreNames].sort()).toEqual([
      'appUiPreferences',
      'editor',
      'pendingProjectOperations',
      'projectLibraryStates',
    ]);
    db.close();
  });

  describe('application UI preferences', () => {
    it('persists sparse disclosure overrides and skips no-op writes', async () => {
      const provider = new IndexedDbStorageProvider();

      await expect(provider.getAppUiPreferences()).resolves.toEqual({ id: 'singleton', projectDisclosure: {} });
      await expect(provider.setProjectDisclosure(copyOne, true)).resolves.toEqual({
        id: 'singleton',
        projectDisclosure: { [copyOne]: true },
      });
      await expect(new IndexedDbStorageProvider().getAppUiPreferences()).resolves.toEqual({
        id: 'singleton',
        projectDisclosure: { [copyOne]: true },
      });
      await expect(provider.setProjectDisclosure(copyOne, true)).resolves.toBeUndefined();
      await expect(provider.setProjectDisclosure(copyOne, undefined)).resolves.toEqual({
        id: 'singleton',
        projectDisclosure: {},
      });
      await expect(provider.setProjectDisclosure(copyOne, undefined)).resolves.toBeUndefined();
    });

    it('serialises concurrent field writes to the singleton row', async () => {
      const provider = new IndexedDbStorageProvider();

      for (let iteration = 0; iteration < 100; iteration++) {
        const firstExpanded = iteration % 2 === 0;
        // oxlint-disable-next-line no-await-in-loop -- each iteration verifies one complete serialised update.
        await Promise.all([
          provider.setProjectDisclosure(copyOne, firstExpanded),
          provider.setProjectDisclosure(copyTwo, !firstExpanded),
        ]);
        // oxlint-disable-next-line no-await-in-loop -- read after the iteration's writes have settled.
        await expect(provider.getAppUiPreferences()).resolves.toEqual({
          id: 'singleton',
          projectDisclosure: { [copyOne]: firstExpanded, [copyTwo]: !firstExpanded },
        });
      }
    });
  });

  // =========================================================================
  // Connection hygiene (DF17): a leaked or upgrade-blocking connection wedges
  // every later schema bump behind a spinner.
  // =========================================================================
  describe('connection hygiene', () => {
    it('closes the connection when another tab requests a version upgrade', async () => {
      const connections = trackConnections();
      const provider = new IndexedDbStorageProvider();
      await provider.getProjectLibraryState(missingCopy);

      expect(connections).toHaveLength(1);
      const tracked = connections[0]!;
      const closesBefore = tracked.closeCalls;
      expect(tracked.db.onversionchange).toBeTypeOf('function');
      tracked.db.onversionchange?.(new Event('versionchange') as unknown as IDBVersionChangeEvent);
      expect(tracked.closeCalls).toBeGreaterThan(closesBefore);
    });

    it('rejects a blocked upgrade with an actionable close-other-tabs error', async () => {
      const stale = await openStaleLegacyConnection();
      const provider = new IndexedDbStorageProvider();

      await expect(provider.getProjectLibraryState(missingCopy)).rejects.toThrow(/other tau tabs/i);
      stale.close();
    });

    it('closes the connection when a transaction aborts', async () => {
      const connections = trackConnections();
      const provider = new IndexedDbStorageProvider();

      await expect(
        provider.createProjectLibraryState(
          libraryStateOf(nextProjectId(), {
            lastActivityAt: 1,
            // A function is unclonable, so `put` throws and the transaction aborts.
            deletedAt: (() => undefined) as unknown as ProjectLibraryState['deletedAt'],
          }),
        ),
      ).rejects.toThrow();

      expect(connections).toHaveLength(1);
      expect(connections[0]!.closeCalls).toBeGreaterThan(0);
    });
  });

  describe('pending project operations', () => {
    it('round-trips and removes an exact replay record', async () => {
      const provider = new IndexedDbStorageProvider();
      const project = await freshProject(provider);
      const copiedProjectId = nextProjectId();
      const manifest = sampleManifest(copiedProjectId);
      const operation: PendingProjectOperation = {
        operationId: journaledOperationIdSchema.parse('req_pending_create'),
        kind: 'duplicate',
        backend: 'opfs',
        providerBasePath: 'test',
        sourceProjectId: project.projectId,
        projectId: copiedProjectId,
        manifest: projectToManifest(manifest),
        library: libraryStateOf(copiedProjectId, { lastActivityAt: 3 }),
        files: { 'main.ts': { content: new Uint8Array([1]) } },
        chats: [],
      };

      await provider.putPendingProjectOperation(operation);
      const expectedOperation = structuredClone(operation);

      expect(structuredClone(await provider.getPendingProjectOperation(operation.operationId))).toEqual(
        expectedOperation,
      );
      expect(structuredClone(await provider.getPendingProjectOperations())).toEqual([expectedOperation]);

      await provider.deletePendingProjectOperation(operation.operationId);
      expect(await provider.getPendingProjectOperations()).toEqual([]);
    });

    it('should preserve a pre-release pending operation identity and resources during replay', async () => {
      const provider = new IndexedDbStorageProvider();
      const project = sampleManifest();
      const legacy = {
        operationId: 'req_legacy_duplicate',
        kind: 'duplicate',
        backend: 'opfs',
        providerBasePath: 'legacy',
        sourceProjectId: nextProjectId(),
        manifest: { ...project, $schema: 'https://tau.new/schemas/tau-schema-v1.json' },
        library: { projectId: project.id, lastActivityAt: 42 },
        files: { 'main.ts': { content: new Uint8Array([4, 2]) } },
        chats: [],
      };
      // Open the current database, then insert the exact pre-release durable row.
      await provider.getPendingProjectOperations();
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('tau-db');
        request.addEventListener('success', () => {
          const db = request.result;
          const transaction = db.transaction('pendingProjectOperations', 'readwrite');
          transaction.objectStore('pendingProjectOperations').put(legacy);
          transaction.addEventListener('complete', () => {
            db.close();
            resolve();
          });
          transaction.addEventListener('abort', () => {
            db.close();
            reject(transaction.error ?? new Error('Pending operation transaction aborted'));
          });
        });
        request.addEventListener('error', () => {
          reject(request.error ?? new Error('Pending operation database failed'));
        });
      });
      const recovered = await provider.getPendingProjectOperation(journaledOperationIdSchema.parse(legacy.operationId));
      expect(structuredClone(recovered)).toMatchObject(
        structuredClone({
          projectId: project.id,
          library: { workingCopyId: project.id, ...legacy.library },
          files: legacy.files,
          chats: legacy.chats,
        }),
      );
      expect(recovered?.kind !== 'permanent-delete' && recovered?.manifest).not.toHaveProperty('id');
      expect(await provider.getPendingProjectOperations()).toEqual([recovered]);
    });

    /* The chat half of this case moved with the chat: `resumePendingProjectOperationResources`
     * returns the operation's chats and the caller writes them as files (W17),
     * which `chat-file-storage.test.ts` covers. */
    it('uses idempotent puts for replayed editor records', async () => {
      const provider = new IndexedDbStorageProvider();
      const editorState: EditorState = {
        workingCopyId: copyOne,
        openFiles: [],
        activePaneId: undefined,
        focusedChatId: testChatId('chat_replay'),
        panelState: defaultPanelState,
        fileSidebars: {},
        graphicsBackendPreferences: {},
        updatedAt: 1,
      };

      await provider.putEditorStateRecord(editorState);
      await provider.putEditorStateRecord(editorState);

      expect(await provider.getEditorState(editorState.workingCopyId)).toEqual(editorState);
    });

    /* Branded ids ID2 (OQ-B5): a layout an older build wrote may name its chat by an id the chat id kind refuses. */
    it('reads a focused chat the chat id kind refuses as none, and keeps the rest of the layout', async () => {
      const provider = new IndexedDbStorageProvider();
      const editorState: EditorState = {
        workingCopyId: copyOne,
        openFiles: [],
        activePaneId: editorPaneIdSchema.parse('pane-main'),
        focusedChatId: testChatId('chat_replay'),
        panelState: defaultPanelState,
        fileSidebars: {},
        graphicsBackendPreferences: {},
        updatedAt: 7,
      };
      /* An older build's row, under an id no ChatId admits: written over a copy, since no typed value can name it. */
      const olderRow: EditorState = { ...editorState };
      Object.assign(olderRow, { focusedChatId: 'chat/legacy' });
      await provider.putEditorStateRecord(olderRow);

      const read = await provider.getEditorState(copyOne);
      expect(read).toEqual({ ...editorState, focusedChatId: undefined });
      expect(read?.activePaneId).toBe('pane-main');
    });

    /* Branded ids ID5 (OQ-B6): a layout from before tabs had ids holds a tab with no pane id; every stored string reads. */
    it('reads every stored pane id, and gives a tab whose id does not read a fresh one in its place', async () => {
      const provider = new IndexedDbStorageProvider();
      const editorState: EditorState = {
        workingCopyId: copyOne,
        openFiles: [
          { paneId: editorPaneIdSchema.parse('pane-main'), path: 'main.ts', name: 'main.ts', lastAccessedAt: 1 },
          { paneId: editorPaneIdSchema.parse('pane-lib'), path: 'lib.ts', name: 'lib.ts', lastAccessedAt: 2 },
        ],
        activePaneId: editorPaneIdSchema.parse('pane-main'),
        focusedChatId: testChatId('chat_replay'),
        panelState: defaultPanelState,
        fileSidebars: {},
        graphicsBackendPreferences: {},
        updatedAt: 8,
      };
      /* An older build's row, with a tab that has no id and an active id no tab names: written over a copy. */
      const olderRow: EditorState = { ...editorState, openFiles: editorState.openFiles.map((file) => ({ ...file })) };
      Object.assign(olderRow.openFiles[1]!, { paneId: undefined });
      Object.assign(olderRow, { activePaneId: 42 });
      await provider.putEditorStateRecord(olderRow);

      const read = await provider.getEditorState(copyOne);
      expect(read?.openFiles.map(({ path }) => path)).toEqual(['main.ts', 'lib.ts']);
      expect(read?.openFiles[0]?.paneId).toBe('pane-main');
      expect(read?.openFiles[1]?.paneId).toMatch(/^pane_[\dA-Za-z]{21}$/u);
      expect(read?.activePaneId).toBeUndefined();
    });

    /* Before tabs had ids a layout named its active tab by path: that tab comes back active under its new id. */
    it('makes the tab a layout from before pane ids named by activeFilePath the active one', async () => {
      const provider = new IndexedDbStorageProvider();
      const olderRow = {
        workingCopyId: copyOne,
        openFiles: [
          { path: 'main.ts', name: 'main.ts', lastAccessedAt: 1 },
          { path: 'lib.ts', name: 'lib.ts', lastAccessedAt: 2 },
        ],
        activeFilePath: 'lib.ts',
        panelState: defaultPanelState,
        fileSidebars: {},
        graphicsBackendPreferences: {},
        updatedAt: 8,
      };
      await provider.putEditorStateRecord(olderRow as unknown as EditorState);

      const read = await provider.getEditorState(copyOne);
      expect(read?.openFiles[1]?.paneId).toMatch(/^pane_[\dA-Za-z]{21}$/u);
      expect(read?.activePaneId).toBe(read?.openFiles[1]?.paneId);
    });

    it('admits permanent deletion only while the project is atomically trashed', async () => {
      const provider = new IndexedDbStorageProvider();
      const project = await freshProject(provider);
      const operation = {
        operationId: journaledOperationIdSchema.parse('req_permanent_delete'),
        kind: 'permanent-delete',
        projectId: project.projectId,
        storage: { backend: 'indexeddb', providerBasePath: 'delete' },
      } as const;

      await expect(provider.beginPermanentDeleteProject(operation)).rejects.toThrow(
        'Permanent delete is available only for trashed projects',
      );
      expect(await provider.getPendingProjectOperations()).toEqual([]);

      await provider.trashProject(project.workingCopyId, 42);
      await provider.beginPermanentDeleteProject(operation);
      await expect(provider.restoreProject(project.workingCopyId)).rejects.toThrow(
        'Cannot restore project while permanent deletion is pending',
      );
      expect(await provider.getProjectLibraryState(project.workingCopyId)).toMatchObject({ deletedAt: 42 });
      expect(await provider.getPendingProjectOperations()).toEqual([operation]);
    });

    it('admits deleting one copy of a live project, which the project outlives', async () => {
      const provider = new IndexedDbStorageProvider();
      const project = await freshProject(provider);
      const operation = {
        operationId: journaledOperationIdSchema.parse('req_permanent_delete_copy'),
        kind: 'permanent-delete',
        projectId: project.projectId,
        storage: { backend: 'opfs', providerBasePath: 'copy' },
        copy: true,
      } as const;

      await provider.beginPermanentDeleteProject(operation);

      expect(await provider.getProjectLibraryState(project.workingCopyId)).not.toHaveProperty('deletedAt');
      expect(await provider.getPendingProjectOperations()).toEqual([operation]);
      await expect(
        provider.beginPermanentDeleteProject({
          ...operation,
          operationId: journaledOperationIdSchema.parse('req_second'),
        }),
      ).rejects.toThrow('Permanent delete is already pending');
    });

    it('serializes restore against permanent-delete admission across storage instances', async () => {
      const first = new IndexedDbStorageProvider();
      const second = new IndexedDbStorageProvider();
      const project = await freshProject(first);
      await first.trashProject(project.workingCopyId, 42);
      const operation = {
        operationId: journaledOperationIdSchema.parse('req_permanent_delete_race'),
        kind: 'permanent-delete',
        projectId: project.projectId,
        storage: { backend: 'opfs', providerBasePath: 'delete' },
      } as const;

      const [begin, restore] = await Promise.allSettled([
        first.beginPermanentDeleteProject(operation),
        second.restoreProject(project.workingCopyId),
      ]);
      const finalState = await first.getProjectLibraryState(project.workingCopyId);
      const pending = await first.getPendingProjectOperations();

      expect([begin.status, restore.status].sort()).toEqual(['fulfilled', 'rejected']);
      if (begin.status === 'fulfilled') {
        expect(finalState?.deletedAt).toBe(42);
        expect(pending).toEqual([operation]);
      } else {
        expect(finalState?.deletedAt).toBeUndefined();
        expect(pending).toEqual([]);
      }
    });
  });

  // =========================================================================
  // Concurrent updateChat preserves disjoint field writes
  // =========================================================================

  // =========================================================================
  // Atomic single-transaction updateChat / updateProject
  // =========================================================================

  // =========================================================================
  // KeyedMutex serialises concurrent mutations per chatId
  // =========================================================================

  describe('project library state', () => {
    it('creates missing library rows in one idempotent batch', async () => {
      const provider = new IndexedDbStorageProvider();
      await provider.createProjectLibraryState(libraryStateOf(projectOneId, { lastActivityAt: 1 }));

      const states = await provider.createProjectLibraryStates([
        libraryStateOf(projectOneId, { lastActivityAt: 999 }),
        libraryStateOf(projectTwoId, { lastActivityAt: 2 }),
      ]);

      expect(states).toEqual([
        libraryStateOf(projectOneId, { lastActivityAt: 1 }),
        libraryStateOf(projectTwoId, { lastActivityAt: 2 }),
      ]);
      await expect(provider.getProjectLibraryStates([copyOne, copyTwo])).resolves.toHaveLength(2);
    });

    it('creates idempotently without overwriting an existing row', async () => {
      const provider = new IndexedDbStorageProvider();
      const state = await freshProject(provider);

      const result = await provider.createProjectLibraryState({ ...state, lastActivityAt: 999 });

      expect(result).toEqual(state);
      expect(await provider.getProjectLibraryState(state.workingCopyId)).toEqual(state);
    });

    /* W9 review: Make a separate project of a copy that keeps its key; a create would keep the old project's row. */
    it('sets the project a kept key holds in place, keeping its activity', async () => {
      const provider = new IndexedDbStorageProvider();
      const key = workingCopyIdSchema.parse('wc_separated000000000000');
      await provider.createProjectLibraryState({ workingCopyId: key, projectId: projectOneId, lastActivityAt: 7 });

      await provider.createProjectLibraryState({ workingCopyId: key, projectId: projectTwoId, lastActivityAt: 7 });
      const kept = await provider.getProjectLibraryState(key);
      expect(kept?.projectId).toBe(projectOneId);
      const set = await provider.setProjectLibraryProjectId(key, projectTwoId);

      expect(set).toEqual({ workingCopyId: key, projectId: projectTwoId, lastActivityAt: 7 });
      await expect(provider.getProjectLibraryState(key)).resolves.toEqual(set);
      await expect(provider.setProjectLibraryProjectId(missingCopy, projectTwoId)).resolves.toBeUndefined();
    });

    it('keeps activity monotonic and preserves the deletion field', async () => {
      const provider = new IndexedDbStorageProvider();
      const state = await freshProject(provider);
      await provider.trashProject(state.workingCopyId, 50);

      await provider.touchProjectActivity(state.workingCopyId, 40);
      expect(await provider.getProjectLibraryState(state.workingCopyId)).toEqual({
        workingCopyId: state.workingCopyId,
        projectId: state.projectId,
        lastActivityAt: 40,
        deletedAt: 50,
      });

      await provider.touchProjectActivity(state.workingCopyId, 30);
      const stored = await provider.getProjectLibraryState(state.workingCopyId);
      expect(stored?.lastActivityAt).toBe(40);
    });

    it('trashes and restores by mutating only deletedAt', async () => {
      const provider = new IndexedDbStorageProvider();
      const state = await freshProject(provider);

      expect(await provider.trashProject(state.workingCopyId, 10)).toEqual({ ...state, deletedAt: 10 });
      expect(await provider.restoreProject(state.workingCopyId)).toEqual(state);
    });

    it('keeps GeoSpec candidate consent device-local and default-off', async () => {
      vi.stubGlobal('navigator', {
        ...navigator,
        locks: { request: async (_name: string, work: () => Promise<unknown>) => work() },
      });
      const first = new IndexedDbStorageProvider();
      const state = await freshProject(first);
      const initial = await first.getProjectLibraryState(state.workingCopyId);
      expect(initial?.syncGeoSpecCandidates).not.toBe(true);

      await first.setGeoSpecCandidateConsent(state.workingCopyId, true);
      const reopened = new IndexedDbStorageProvider();
      const optedIn = await reopened.getProjectLibraryState(state.workingCopyId);
      expect(optedIn?.syncGeoSpecCandidates).toBe(true);
      await reopened.setGeoSpecCandidateConsent(state.workingCopyId, false);
      const optedOut = await first.getProjectLibraryState(state.workingCopyId);
      expect(optedOut?.syncGeoSpecCandidates).toBe(false);
      expect(await first.setGeoSpecCandidateConsent(missingCopy, true)).toBeUndefined();
    });

    it('returns undefined for field mutations on a missing row', async () => {
      const provider = new IndexedDbStorageProvider();

      await expect(provider.touchProjectActivity(missingCopy, 1)).resolves.toBeUndefined();
      await expect(provider.trashProject(missingCopy, 1)).resolves.toBeUndefined();
      await expect(provider.restoreProject(missingCopy)).resolves.toBeUndefined();
    });
  });
});

describe('IndexedDbStorageProvider open deadline (B31)', () => {
  it('should reject an open that fires no event at 5 000 ms with DatabaseOpenTimeoutError, and open again on the next read', async () => {
    const original = globalThis.indexedDB;
    const open = vi.fn(() => new EventTarget());
    vi.useFakeTimers();
    try {
      globalThis.indexedDB = { open } as unknown as IDBFactory;
      const provider = new IndexedDbStorageProvider();

      const first = expect(provider.getAppUiPreferences()).rejects.toMatchObject({
        name: 'DatabaseOpenTimeoutError',
      });
      await vi.advanceTimersByTimeAsync(4999);
      expect(open).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await first;

      const second = expect(provider.getAppUiPreferences()).rejects.toMatchObject({
        name: 'DatabaseOpenTimeoutError',
      });
      expect(open).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(5000);
      await second;
    } finally {
      vi.useRealTimers();
      globalThis.indexedDB = original;
    }
  });
});

/* Project identity W5 (audit rows 13 and 14, OQ21, I3): the editor and library-state stores are keyed by working copy,
 * so two copies of one project keep their own layout, recency and Trash state, and a profile stored under project ids
 * keeps all of it, because a migrated key is its project id. */
describe('IndexedDbStorageProvider — working copies (project identity W5)', () => {
  const project = projectIdSchema.parse('proj_W5SharedProjectAAAAAA');
  const otherProject = projectIdSchema.parse('proj_W5OtherProjectAAAAAAA');
  const first = workingCopyIdSchema.parse('wc_W5FirstCopyAAAAAAAAAA');
  const second = workingCopyIdSchema.parse('wc_W5SecondCopyAAAAAAAAA');
  const editorRowOf = (workingCopyId: WorkingCopyId, focusedChatId: ChatId): EditorState => ({
    workingCopyId,
    openFiles: [],
    activePaneId: undefined,
    focusedChatId,
    panelState: defaultPanelState,
    fileSidebars: {},
    graphicsBackendPreferences: {},
    updatedAt: 1,
  });

  /** Write raw rows into the current database, as another build or a corrupted profile might have left them. */
  const putRaw = async (storeName: string, rows: readonly unknown[]): Promise<void> => {
    await new IndexedDbStorageProvider().getPendingProjectOperations();
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('tau-db');
      request.addEventListener('success', () => {
        const db = request.result;
        const transaction = db.transaction(storeName, 'readwrite');
        for (const row of rows) {
          transaction.objectStore(storeName).put(row);
        }
        transaction.addEventListener('complete', () => {
          db.close();
          resolve();
        });
        transaction.addEventListener('abort', () => {
          db.close();
          reject(transaction.error ?? new Error('Raw write aborted'));
        });
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('Raw open failed'));
      });
    });
  };

  it('keeps one library row per working copy, any number per project', async () => {
    const provider = new IndexedDbStorageProvider();
    await provider.createProjectLibraryStates([
      { workingCopyId: first, projectId: project, lastActivityAt: 1 },
      { workingCopyId: second, projectId: project, lastActivityAt: 2 },
    ]);

    await provider.trashProject(first, 10);

    expect(await provider.getProjectLibraryState(first)).toEqual({
      workingCopyId: first,
      projectId: project,
      lastActivityAt: 1,
      deletedAt: 10,
    });
    expect(await provider.getProjectLibraryState(second)).toEqual({
      workingCopyId: second,
      projectId: project,
      lastActivityAt: 2,
    });
    expect(await provider.getProjectLibraryStates([second])).toEqual([
      { workingCopyId: second, projectId: project, lastActivityAt: 2 },
    ]);
  });

  it('keeps one editor layout per working copy, so two open copies never share one', async () => {
    const provider = new IndexedDbStorageProvider();
    await provider.updateEditorState(editorRowOf(first, testChatId('chat_first')));
    await provider.updateEditorState(editorRowOf(second, testChatId('chat_second')));

    await provider.deleteEditorState(first);

    expect(await provider.getEditorState(first)).toBeUndefined();
    expect(await provider.getEditorState(second)).toMatchObject({
      workingCopyId: second,
      focusedChatId: 'chat_second',
    });
  });

  it('upgrades a v12 profile keyed by project id so each migrated key finds its layout and library row', async () => {
    const libraryRow = { projectId: project, lastActivityAt: 42, deletedAt: 7, syncGeoSpecCandidates: true };
    const editorRow = {
      projectId: project,
      openFiles: [],
      activePaneId: editorPaneIdSchema.parse('pane-a'),
      focusedChatId: 'chat_kept',
      panelState: defaultPanelState,
      fileSidebars: { 'main.ts': 300 },
      graphicsBackendPreferences: {},
      updatedAt: 42,
    };
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('tau-db', 12);
      request.addEventListener('upgradeneeded', () => {
        const db = request.result;
        db.createObjectStore('editor', { keyPath: 'projectId' }).put(editorRow);
        db.createObjectStore('pendingProjectOperations', { keyPath: 'operationId' });
        db.createObjectStore('projectLibraryStates', { keyPath: 'projectId' }).put(libraryRow);
        db.createObjectStore('appUiPreferences', { keyPath: 'id' }).put({
          id: 'singleton',
          projectDisclosure: { [project]: true },
        });
      });
      request.addEventListener('success', () => {
        request.result.close();
        resolve();
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('Failed to create the v12 database fixture'));
      });
    });

    const provider = new IndexedDbStorageProvider();
    const migrated = migratedWorkingCopyId(project);
    expect(await provider.getProjectLibraryState(migrated)).toEqual({
      workingCopyId: migrated,
      projectId: project,
      lastActivityAt: 42,
      deletedAt: 7,
      syncGeoSpecCandidates: true,
    });
    const { projectId: _projectId, ...editorFields } = editorRow;
    expect(await provider.getEditorState(migrated)).toEqual({ workingCopyId: migrated, ...editorFields });
    expect(await provider.getEditorState(migrated)).not.toHaveProperty('projectId');
    await expect(provider.getAppUiPreferences()).resolves.toEqual({
      id: 'singleton',
      projectDisclosure: { [migrated]: true },
    });

    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('tau-db');
      request.addEventListener('success', () => {
        resolve(request.result);
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('Failed to reopen the database'));
      });
    });
    const transaction = upgraded.transaction(['editor', 'projectLibraryStates']);
    expect(upgraded.version).toBe(13);
    expect(transaction.objectStore('editor').keyPath).toBe('workingCopyId');
    expect(transaction.objectStore('projectLibraryStates').keyPath).toBe('workingCopyId');
    expect([...transaction.objectStore('projectLibraryStates').indexNames]).toEqual(['projectId']);
    upgraded.close();
  });

  it('reads a library row through its two keys, never a project-id-shaped key that names another project', async () => {
    await putRaw('projectLibraryStates', [
      { workingCopyId: otherProject, projectId: project, lastActivityAt: 1 },
      { workingCopyId: first, projectId: project, lastActivityAt: 2 },
    ]);
    const provider = new IndexedDbStorageProvider();

    expect(await provider.getProjectLibraryState(migratedWorkingCopyId(otherProject))).toBeUndefined();
    expect(await provider.getProjectLibraryStates()).toEqual([
      { workingCopyId: first, projectId: project, lastActivityAt: 2 },
    ]);
    /* A row that fails its keys is no row: a create writes a sound one over it. */
    const recreated = await provider.createProjectLibraryState({
      workingCopyId: migratedWorkingCopyId(otherProject),
      projectId: otherProject,
      lastActivityAt: 3,
    });
    expect(recreated).toEqual({
      workingCopyId: migratedWorkingCopyId(otherProject),
      projectId: otherProject,
      lastActivityAt: 3,
    });
    expect(await provider.getProjectLibraryState(migratedWorkingCopyId(otherProject))).toEqual(recreated);
  });

  it('records where each copy is, writing only a row whose locator changed (OQ21)', async () => {
    const provider = new IndexedDbStorageProvider();
    await provider.createProjectLibraryStates([
      { workingCopyId: first, projectId: project, lastActivityAt: 1 },
      { workingCopyId: second, projectId: project, lastActivityAt: 2 },
    ]);
    const home = { storageRootKey: 'opfs', relativeDirectory: 'walnut' };
    const elsewhere = { storageRootKey: 'webaccess:wsp_x', relativeDirectory: 'walnut' };

    await expect(
      provider.setProjectLibraryLocators([
        { workingCopyId: first, locator: home },
        { workingCopyId: second, locator: elsewhere },
        { workingCopyId: migratedWorkingCopyId(otherProject), locator: home },
      ]),
    ).resolves.toBe(2);
    await expect(provider.setProjectLibraryLocators([{ workingCopyId: first, locator: home }])).resolves.toBe(0);

    expect(await provider.getProjectLibraryState(first)).toEqual({
      workingCopyId: first,
      projectId: project,
      lastActivityAt: 1,
      locator: home,
    });
    expect(await provider.getProjectLibraryState(second)).toMatchObject({ locator: elsewhere });
    expect(await provider.getProjectLibraryState(migratedWorkingCopyId(otherProject))).toBeUndefined();
  });

  it("admits deleting one copy by its route, against that copy's own Trash state", async () => {
    const provider = new IndexedDbStorageProvider();
    await provider.createProjectLibraryStates([
      { workingCopyId: first, projectId: project, lastActivityAt: 1 },
      { workingCopyId: second, projectId: project, lastActivityAt: 2 },
    ]);
    await provider.trashProject(second, 9);
    const operation = {
      operationId: journaledOperationIdSchema.parse('req_w5_delete_second'),
      kind: 'permanent-delete',
      projectId: project,
      routeId: second,
      storage: { backend: 'opfs', providerBasePath: 'second' },
    } as const;

    await provider.beginPermanentDeleteProject(operation);

    await expect(provider.restoreProject(second)).rejects.toThrow('permanent deletion is pending');
    expect(await provider.restoreProject(first)).toEqual({
      workingCopyId: first,
      projectId: project,
      lastActivityAt: 1,
    });
  });

  it('carries a journaled duplicate from before the re-key into its migrated key', async () => {
    const legacy = {
      operationId: journaledOperationIdSchema.parse('req_w5_legacy_create'),
      kind: 'duplicate',
      backend: 'opfs',
      providerBasePath: 'legacy',
      sourceProjectId: otherProject,
      projectId: project,
      manifest: projectToManifest(sampleManifest(project)),
      library: { projectId: project, lastActivityAt: 5 },
      editorState: { ...editorRowOf(first, testChatId('chat_legacy')), workingCopyId: undefined, projectId: project },
      files: {},
      chats: [],
    };
    await putRaw('pendingProjectOperations', [legacy]);

    const recovered = await new IndexedDbStorageProvider().getPendingProjectOperation(legacy.operationId);

    expect(recovered?.kind === 'duplicate' && recovered.library).toEqual({
      workingCopyId: migratedWorkingCopyId(project),
      projectId: project,
      lastActivityAt: 5,
    });
    expect(recovered?.kind === 'duplicate' && recovered.editorState).toEqual(
      editorRowOf(migratedWorkingCopyId(project), testChatId('chat_legacy')),
    );
  });

  it('leaves an unparseable journal row as stored, so it never blocks the other pending operations', async () => {
    const legacyOf = (operationId: string, projectId: string) => ({
      operationId,
      kind: 'duplicate',
      backend: 'opfs',
      providerBasePath: 'legacy',
      sourceProjectId: otherProject,
      projectId,
      manifest: projectToManifest(sampleManifest(project)),
      library: { projectId, lastActivityAt: 5 },
      files: {},
      chats: [],
    });
    const unparseable = legacyOf('req_w5_unparseable', 'not a project id!');
    await putRaw('pendingProjectOperations', [unparseable, legacyOf('req_w5_parseable', project)]);

    const pending = await new IndexedDbStorageProvider().getPendingProjectOperations();

    expect(pending.find((operation) => operation.operationId === unparseable.operationId)).toEqual(unparseable);
    const parseable = pending.find(
      (operation) => operation.operationId === journaledOperationIdSchema.parse('req_w5_parseable'),
    );
    expect(parseable?.kind === 'duplicate' && parseable.library).toEqual({
      workingCopyId: migratedWorkingCopyId(project),
      projectId: project,
      lastActivityAt: 5,
    });
  });
});
