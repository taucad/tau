import { convertLegacyProjectManifestBytes } from '@taucad/types';
import type { StorageProvider } from '#types/storage.types.js';
import type { AppUiPreferences } from '@taucad/project-library/types/project-library-io.types';
import type { EditorState, EditorStateInput, OpenFile } from '@taucad/ui-core/types/editor.types';
import { editorPaneIdSchema, generateEditorPaneId } from '@taucad/ui-core/types/editor-pane-id';
import type { EditorPaneId } from '@taucad/ui-core/types/editor-pane-id';
import type {
  PendingPermanentDeleteProjectOperation,
  PendingProjectOperation,
} from '@taucad/project-library/types/pending-project-operation.types';
import type {
  ProjectLibraryState,
  ProjectLibraryLocatorUpdate,
} from '@taucad/project-library/types/project-library.types';
import { migratedWorkingCopyId, projectIdSchema, workingCopyKeysSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { chatIdSchema } from '@taucad/project-core/chat-id';
import { announceCandidateConsent, withCandidateConsentLock } from '@taucad/ui-core/lib/geospec-candidate-consent';
import { metaConfig } from '#constants/meta.constants.js';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import { armDatabaseOpenDeadline } from '@taucad/ui-core/lib/database-open-deadline';
import type { JournaledOperationId } from '@taucad/project-library/types/journal-ids';

/**
 * A library row as stored, re-validated through its two keys (project identity blueprint W5, I15): a minted key, or on a
 * migrated row the row's own project id. A row whose keys fail is no row at all.
 */
const readLibraryState = (raw: unknown): ProjectLibraryState | undefined => {
  if (raw === undefined || raw === null || typeof raw !== 'object') {
    return undefined;
  }
  const row = raw as ProjectLibraryState;
  const keys = workingCopyKeysSchema.safeParse({ workingCopyId: row.workingCopyId, projectId: row.projectId });
  return keys.success ? { ...row, ...keys.data } : undefined;
};

/**
 * A row stored before the device state was keyed by working copy names only its project, and its key is that id's
 * migrated key (project identity blueprint OQ3), so a migrated route finds what it had.
 */
type LegacyKeyed = { readonly workingCopyId?: unknown; readonly projectId?: unknown };

/** The key a pre-W5 row moves to: its own key, or its project id, which is a migrated row's key. */
const legacyRowKey = (row: LegacyKeyed): string | undefined => {
  const key = row.workingCopyId ?? row.projectId;
  return typeof key === 'string' ? key : undefined;
};

/**
 * A journaled create's library row and layout, carried from the project id to its migrated key (W5). A row whose
 * project id does not parse is left as stored: its replay fails on its own, and the other pending operations still list.
 */
const pendingDeviceStateOf = <T extends Extract<PendingProjectOperation, { kind: 'create' | 'duplicate' }>>(
  operation: T,
  projectId: string,
): T => {
  const library = operation.library as LegacyKeyed;
  const editor = operation.editorState as (Omit<EditorState, 'workingCopyId'> & LegacyKeyed) | undefined;
  if (library.workingCopyId !== undefined && (editor === undefined || editor.workingCopyId !== undefined)) {
    return operation;
  }
  const parsed = projectIdSchema.safeParse(projectId);
  if (!parsed.success) {
    return operation;
  }
  const workingCopyId = migratedWorkingCopyId(parsed.data);
  const { projectId: _editorProjectId, ...editorFields } = editor ?? {};
  return {
    ...operation,
    library: { ...operation.library, workingCopyId, projectId: parsed.data },
    ...(editor === undefined ? {} : { editorState: { ...editorFields, workingCopyId } }),
  };
};

/** Normalize only pre-release manifest-owned identity rows before replaying their existing resources. */
const normalizePendingProjectOperation = (operation: PendingProjectOperation): PendingProjectOperation => {
  if (operation.kind === 'permanent-delete') {
    return operation;
  }
  if (typeof operation.projectId === 'string') {
    return pendingDeviceStateOf(operation, operation.projectId);
  }
  const converted = convertLegacyProjectManifestBytes(new TextEncoder().encode(JSON.stringify(operation.manifest)));
  if (!converted.success || converted.data.projectId !== operation.library.projectId) {
    throw new Error('Pending project operation has conflicting or invalid legacy identity');
  }
  return pendingDeviceStateOf(
    { ...operation, projectId: converted.data.projectId, manifest: converted.data.manifest },
    converted.data.projectId,
  );
};

/** Whether a journaled permanent delete addresses this working copy: its route, or a pre-W2 row's project id. */
const deletesWorkingCopy = (operation: PendingProjectOperation, workingCopyId: string): boolean =>
  operation.kind === 'permanent-delete' && (operation.routeId ?? operation.projectId) === workingCopyId;

/** Pre-cutover store, dropped by the v9 bootstrap. Nothing reads it. */
const legacyProjectsStoreName = 'projects';
/** A chat is files now (W17). The v11 bootstrap drops this store; nothing reads it. */
const legacyChatsStoreName = 'chats';
const appUiPreferencesId = 'singleton';
const appUiPreferencesMutexKey = 'app-ui-preferences:singleton';

/** The v11 editor row mixed local pixels with project content; v12 keeps only the former. */
const deviceEditorStateFromLegacy = (
  raw: unknown,
  workingCopyId: string,
): Omit<EditorState, 'workingCopyId'> & { readonly workingCopyId: string } => {
  const row = raw as EditorState & {
    workbenchLayout?: { panels?: Record<string, { params?: { filePath?: string; filesWidth?: number } }> };
    viewSettings?: Record<string, { graphicsSettings?: { graphicsBackend?: string } }>;
  };
  const fileSidebars: Record<string, number> = { ...row.fileSidebars };
  for (const panel of Object.values(row.workbenchLayout?.panels ?? {})) {
    const { filePath, filesWidth } = panel.params ?? {};
    if (
      typeof filePath === 'string' &&
      typeof filesWidth === 'number' &&
      Number.isFinite(filesWidth) &&
      filesWidth > 0
    ) {
      fileSidebars[filePath] = filesWidth;
    }
  }
  const graphicsBackendPreferences = { ...row.graphicsBackendPreferences };
  for (const [viewId, view] of Object.entries(row.viewSettings ?? {})) {
    graphicsBackendPreferences[viewId] = view.graphicsSettings?.graphicsBackend === 'webgpu' ? 'webgpu' : 'webgl';
  }
  return {
    /* The row's own key as stored: a pre-W5 row's project id, which is its migrated key (OQ3). */
    workingCopyId,
    openFiles: row.openFiles,
    activePaneId: row.activePaneId,
    focusedChatId: row.focusedChatId,
    panelState: row.panelState,
    fileSidebars,
    graphicsBackendPreferences,
    previousLayout: row.previousLayout,
    updatedAt: row.updatedAt,
  };
};

/**
 * The stored layout with its focused chat only where the chat id kind admits it (branded ids ID2). A layout an older
 * build wrote names its chat as that build stored it; a refused id reads as no focused chat, so the project opens on
 * its most recent chat and the rest of the layout is kept.
 */
const withAdmittedFocusedChat = (state: EditorState | undefined): EditorState | undefined => {
  if (state?.focusedChatId === undefined) {
    return state;
  }
  const focusedChatId = chatIdSchema.safeParse(state.focusedChatId).data;
  return focusedChatId === undefined ? { ...state, focusedChatId: undefined } : state;
};

/** A stored tab's pane id as the editor pane id kind, or a fresh one when it does not read (branded ids ID5). */
const admittedPaneId = (paneId: unknown): EditorPaneId => {
  const parsed = editorPaneIdSchema.safeParse(paneId);
  return parsed.success ? parsed.data : generateEditorPaneId();
};

/**
 * The stored layout with each tab's pane id read as the editor pane id kind (branded ids ID5). Every string a build
 * stored reads; a tab whose id is not one (a layout from before tabs had ids) keeps its place under a fresh id. A
 * layout from before tabs had ids named its active tab by `activeFilePath`, so with no active pane id the tab at that
 * path is active under its new id; otherwise an active pane id that does not read names no tab, so no tab is active
 * until one is chosen.
 */
const withAdmittedPanes = (state: EditorState | undefined): EditorState | undefined => {
  if (state === undefined) {
    return state;
  }
  const stored = state as Omit<EditorState, 'openFiles' | 'activePaneId'> & {
    readonly openFiles?: ReadonlyArray<Omit<OpenFile, 'paneId'> & { readonly paneId?: unknown }>;
    readonly activePaneId?: unknown;
    readonly activeFilePath?: unknown;
  };
  const openFiles = stored.openFiles?.map((file) => ({ ...file, paneId: admittedPaneId(file.paneId) }));
  const legacyActive =
    stored.activePaneId === undefined && typeof stored.activeFilePath === 'string'
      ? openFiles?.find((file) => file.path === stored.activeFilePath)?.paneId
      : undefined;
  return {
    ...state,
    ...(openFiles === undefined ? {} : { openFiles }),
    activePaneId: editorPaneIdSchema.safeParse(stored.activePaneId).data ?? legacyActive,
  };
};

/**
 * Raised when an older connection — invariably another Tau tab — holds the
 * database open so the schema upgrade cannot start. Without this the open
 * request stays blocked forever and the app hangs on a spinner.
 */
export class StorageUpgradeBlockedError extends Error {
  public constructor() {
    super('Couldn’t open Tau’s storage on this device. Close other Tau tabs and reload.');
    this.name = 'StorageUpgradeBlockedError';
  }
}

function storageValuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }

  if (left === null || right === null || left === undefined || right === undefined) {
    return left === right;
  }

  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }

    return left.every((item, index) => storageValuesEqual(item, right[index]));
  }

  if (typeof left === 'object' && typeof right === 'object') {
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord);
    const rightKeys = Object.keys(rightRecord);
    if (leftKeys.length !== rightKeys.length) {
      return false;
    }

    return leftKeys.every(
      (key) => Object.hasOwn(rightRecord, key) && storageValuesEqual(leftRecord[key], rightRecord[key]),
    );
  }

  return false;
}

/**
 * Key a device-state store by working copy (project identity blueprint W5, audit rows 13 and 14), in the upgrade's own
 * transaction. A store still keyed by `projectId` is read whole, dropped and recreated keyed by `workingCopyId`, each row
 * under its project id, which is its migrated key (OQ3), so a migrated route finds what it had and no lock or entry
 * moves. A row with no string key cannot be carried and is dropped. A store already keyed by working copy is left as is.
 */
const rekeyByWorkingCopy = (
  db: IDBDatabase,
  upgrade: IDBTransaction,
  {
    storeName,
    carry,
    projectIndex,
  }: Readonly<{
    storeName: string;
    carry: (row: unknown, workingCopyId: string) => unknown;
    projectIndex?: string;
  }>,
): void => {
  const create = (): IDBObjectStore => {
    const store = db.createObjectStore(storeName, { keyPath: 'workingCopyId' });
    if (projectIndex !== undefined) {
      store.createIndex(projectIndex, projectIndex, { unique: false });
    }
    return store;
  };
  if (!db.objectStoreNames.contains(storeName)) {
    create();
    return;
  }
  const legacy = upgrade.objectStore(storeName);
  if (legacy.keyPath === 'workingCopyId') {
    return;
  }
  const rows = legacy.getAll();
  rows.addEventListener('success', () => {
    db.deleteObjectStore(storeName);
    const store = create();
    for (const row of rows.result as LegacyKeyed[]) {
      const key = legacyRowKey(row);
      if (key !== undefined) {
        store.put(carry(row, key));
      }
    }
  });
};

export class IndexedDbStorageProvider implements StorageProvider {
  /**
   * Per-key serialiser for every mutating operation against a single project
   * row. Defence-in-depth on top of the atomic single-transaction `get → put`
   * writes. See `docs/policy/storage-policy.md` for the contract.
   */
  private readonly mutex = new KeyedMutex<string>();
  private get dbName(): string {
    return `${metaConfig.databasePrefix}db`;
  }

  private get projectLibraryStatesStoreName(): string {
    return 'projectLibraryStates';
  }

  private get appUiPreferencesStoreName(): string {
    return 'appUiPreferences';
  }

  private get editorStoreName(): string {
    return 'editor';
  }

  private get pendingProjectOperationsStoreName(): string {
    return 'pendingProjectOperations';
  }

  private get version(): number {
    return 13;
  }

  public async getAppUiPreferences(): Promise<AppUiPreferences> {
    const db = await this.getDb();
    return new Promise<AppUiPreferences>((resolve, reject) => {
      const transaction = db.transaction(this.appUiPreferencesStoreName, 'readonly');
      const request = transaction.objectStore(this.appUiPreferencesStoreName).get(appUiPreferencesId);
      request.addEventListener('success', () => {
        resolve(
          (request.result as AppUiPreferences | undefined) ?? {
            id: appUiPreferencesId,
            projectDisclosure: {},
          },
        );
      });
      transaction.addEventListener('error', () => {
        reject(transaction.error ?? new Error('Failed to read application UI preferences'));
      });
      transaction.addEventListener('abort', () => {
        reject(transaction.error ?? new Error('Reading application UI preferences was aborted'));
      });
    }).finally(() => {
      db.close();
    });
  }

  public async setProjectDisclosure(
    workingCopyId: WorkingCopyId,
    expanded: boolean | undefined,
  ): Promise<AppUiPreferences | undefined> {
    return this.mutex.run(appUiPreferencesMutexKey, async () => {
      const db = await this.getDb();
      return new Promise<AppUiPreferences | undefined>((resolve, reject) => {
        const transaction = db.transaction(this.appUiPreferencesStoreName, 'readwrite');
        const store = transaction.objectStore(this.appUiPreferencesStoreName);
        let resolved: AppUiPreferences | undefined;
        const request = store.get(appUiPreferencesId);
        request.addEventListener('success', () => {
          const existing = (request.result as AppUiPreferences | undefined) ?? {
            id: appUiPreferencesId,
            projectDisclosure: {},
          };
          const hasOverride = Object.hasOwn(existing.projectDisclosure, workingCopyId);
          if (
            (!hasOverride && expanded === undefined) ||
            (hasOverride && existing.projectDisclosure[workingCopyId] === expanded)
          ) {
            return;
          }

          const projectDisclosure = { ...existing.projectDisclosure };
          if (expanded === undefined) {
            Reflect.deleteProperty(projectDisclosure, workingCopyId);
          } else {
            projectDisclosure[workingCopyId] = expanded;
          }
          resolved = { id: appUiPreferencesId, projectDisclosure };
          store.put(resolved);
        });
        transaction.addEventListener('complete', () => {
          resolve(resolved);
        });
        transaction.addEventListener('error', () => {
          reject(transaction.error ?? new Error('Failed to update project disclosure'));
        });
        transaction.addEventListener('abort', () => {
          reject(transaction.error ?? new Error('Updating project disclosure was aborted'));
        });
      }).finally(() => {
        db.close();
      });
    });
  }

  public async putEditorStateRecord(editorState: EditorState): Promise<void> {
    await this.putRecord(this.editorStoreName, editorState);
  }

  public async putPendingProjectOperation(operation: PendingProjectOperation): Promise<void> {
    await this.putRecord(this.pendingProjectOperationsStoreName, operation);
  }

  public async beginPermanentDeleteProject(operation: PendingPermanentDeleteProjectOperation): Promise<void> {
    /* The row is the deleted copy's own: its route, or a pre-W2 row's project id, its migrated key (W5). */
    const workingCopyId = operation.routeId ?? operation.projectId;
    return this.mutex.run(workingCopyId, async () => {
      const db = await this.getDb();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(
          [this.projectLibraryStatesStoreName, this.pendingProjectOperationsStoreName],
          'readwrite',
        );
        const libraryStore = transaction.objectStore(this.projectLibraryStatesStoreName);
        const pendingStore = transaction.objectStore(this.pendingProjectOperationsStoreName);
        let validationError: Error | undefined;
        const abortWith = (error: Error): void => {
          validationError = error;
          transaction.abort();
        };

        const stateRequest = libraryStore.get(workingCopyId);
        stateRequest.addEventListener('success', () => {
          const state = readLibraryState(stateRequest.result);
          /* One copy of several: another directory keeps the project, so it need not be in the Trash. */
          if (state?.deletedAt === undefined && operation.copy !== true) {
            abortWith(new Error('Permanent delete is available only for trashed projects'));
            return;
          }
          const pendingRequest = pendingStore.getAll();
          pendingRequest.addEventListener('success', () => {
            const alreadyPending = (pendingRequest.result as PendingProjectOperation[]).some((candidate) =>
              deletesWorkingCopy(candidate, workingCopyId),
            );
            if (alreadyPending) {
              abortWith(new Error(`Permanent delete is already pending for ${workingCopyId}`));
              return;
            }
            pendingStore.add(operation);
          });
        });
        transaction.addEventListener('complete', () => {
          resolve();
        });
        transaction.addEventListener('error', () => {
          reject(validationError ?? transaction.error ?? new Error('Failed to begin permanent project deletion'));
        });
        transaction.addEventListener('abort', () => {
          reject(validationError ?? transaction.error ?? new Error('Beginning permanent project deletion was aborted'));
        });
      }).finally(() => {
        db.close();
      });
    });
  }

  public async getPendingProjectOperation(
    operationId: JournaledOperationId,
  ): Promise<PendingProjectOperation | undefined> {
    const db = await this.getDb();
    return new Promise<PendingProjectOperation | undefined>((resolve, reject) => {
      const transaction = db.transaction(this.pendingProjectOperationsStoreName, 'readonly');
      const request = transaction.objectStore(this.pendingProjectOperationsStoreName).get(operationId);
      request.addEventListener('success', () => {
        try {
          const operation = request.result as PendingProjectOperation | undefined;
          resolve(operation === undefined ? undefined : normalizePendingProjectOperation(operation));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error(`Failed to read pending project operation ${operationId}`));
      });
      transaction.addEventListener('abort', () => {
        reject(transaction.error ?? new Error(`Reading pending project operation ${operationId} was aborted`));
      });
    }).finally(() => {
      db.close();
    });
  }

  public async getPendingProjectOperations(): Promise<PendingProjectOperation[]> {
    const db = await this.getDb();
    return new Promise<PendingProjectOperation[]>((resolve, reject) => {
      const transaction = db.transaction(this.pendingProjectOperationsStoreName, 'readonly');
      const request = transaction.objectStore(this.pendingProjectOperationsStoreName).getAll();
      request.addEventListener('success', () => {
        try {
          resolve(
            (request.result as PendingProjectOperation[]).map((operation) =>
              normalizePendingProjectOperation(operation),
            ),
          );
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('Failed to read pending project operations'));
      });
      transaction.addEventListener('abort', () => {
        reject(transaction.error ?? new Error('Reading pending project operations was aborted'));
      });
    }).finally(() => {
      db.close();
    });
  }

  public async deletePendingProjectOperation(operationId: JournaledOperationId): Promise<void> {
    await this.deleteRecord(this.pendingProjectOperationsStoreName, operationId);
  }

  public async createProjectLibraryState(state: ProjectLibraryState): Promise<ProjectLibraryState> {
    const states = await this.createProjectLibraryStates([state]);
    return states[0]!;
  }

  public async createProjectLibraryStates(states: readonly ProjectLibraryState[]): Promise<ProjectLibraryState[]> {
    if (new Set(states.map(({ workingCopyId }) => workingCopyId)).size !== states.length) {
      throw new TypeError('Duplicate working copies in library-state batch');
    }
    if (states.length === 0) {
      return [];
    }
    const db = await this.getDb();
    return new Promise<ProjectLibraryState[]>((resolve, reject) => {
      const transaction = db.transaction(this.projectLibraryStatesStoreName, 'readwrite');
      const store = transaction.objectStore(this.projectLibraryStatesStoreName);
      const resolved = [...states];
      for (const [index, state] of states.entries()) {
        const request = store.get(state.workingCopyId);
        request.addEventListener('success', () => {
          const existing = readLibraryState(request.result);
          if (existing) {
            resolved[index] = existing;
          } else {
            /* A put, not an add: a stored row whose keys fail is no row, and a sound one replaces it. */
            store.put(state);
          }
        });
      }
      transaction.addEventListener('complete', () => {
        resolve(resolved);
      });
      transaction.addEventListener('error', () => {
        reject(transaction.error ?? new Error('Failed to create project library states'));
      });
      transaction.addEventListener('abort', () => {
        reject(transaction.error ?? new Error('Creating project library states was aborted'));
      });
    }).finally(() => {
      db.close();
    });
  }

  public async getProjectLibraryState(workingCopyId: WorkingCopyId): Promise<ProjectLibraryState | undefined> {
    const db = await this.getDb();
    return new Promise<ProjectLibraryState | undefined>((resolve, reject) => {
      const transaction = db.transaction(this.projectLibraryStatesStoreName, 'readonly');
      const request = transaction.objectStore(this.projectLibraryStatesStoreName).get(workingCopyId);
      request.addEventListener('success', () => {
        resolve(readLibraryState(request.result));
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error(`Failed to read project library state ${workingCopyId}`));
      });
      transaction.addEventListener('abort', () => {
        reject(transaction.error ?? new Error(`Reading project library state ${workingCopyId} was aborted`));
      });
    }).finally(() => {
      db.close();
    });
  }

  public async getProjectLibraryStates(workingCopyIds?: readonly WorkingCopyId[]): Promise<ProjectLibraryState[]> {
    const db = await this.getDb();
    const states = await new Promise<ProjectLibraryState[]>((resolve, reject) => {
      const transaction = db.transaction(this.projectLibraryStatesStoreName, 'readonly');
      const request = transaction.objectStore(this.projectLibraryStatesStoreName).getAll();
      request.addEventListener('success', () => {
        resolve((request.result as unknown[]).flatMap((row) => readLibraryState(row) ?? []));
      });
      request.addEventListener('error', () => {
        reject(request.error ?? new Error('Failed to read project library states'));
      });
      transaction.addEventListener('abort', () => {
        reject(transaction.error ?? new Error('Reading project library states was aborted'));
      });
    }).finally(() => {
      db.close();
    });
    if (workingCopyIds === undefined) {
      return states;
    }
    const requested = new Set<string>(workingCopyIds);
    return states.filter((state) => requested.has(state.workingCopyId));
  }

  /**
   * Record where each working copy's directory was seen (project identity blueprint OQ21), in one transaction. Only a
   * row whose locator changed is written, and a copy with no row gets none.
   *
   * @param updates - Each copy's key and its directory.
   * @returns How many rows were written.
   */
  public async setProjectLibraryLocators(updates: readonly ProjectLibraryLocatorUpdate[]): Promise<number> {
    if (updates.length === 0) {
      return 0;
    }
    const db = await this.getDb();
    return new Promise<number>((resolve, reject) => {
      const transaction = db.transaction(this.projectLibraryStatesStoreName, 'readwrite');
      const store = transaction.objectStore(this.projectLibraryStatesStoreName);
      const tally = { written: 0 };
      for (const { workingCopyId, locator } of updates) {
        const request = store.get(workingCopyId);
        request.addEventListener('success', () => {
          const existing = readLibraryState(request.result);
          if (
            existing === undefined ||
            (existing.locator?.storageRootKey === locator.storageRootKey &&
              existing.locator.relativeDirectory === locator.relativeDirectory)
          ) {
            return;
          }
          tally.written++;
          store.put({
            ...existing,
            locator: { storageRootKey: locator.storageRootKey, relativeDirectory: locator.relativeDirectory },
          });
        });
      }
      transaction.addEventListener('complete', () => {
        resolve(tally.written);
      });
      transaction.addEventListener('error', () => {
        reject(transaction.error ?? new Error('Failed to record project library locators'));
      });
      transaction.addEventListener('abort', () => {
        reject(transaction.error ?? new Error('Recording project library locators was aborted'));
      });
    }).finally(() => {
      db.close();
    });
  }

  /**
   * Set the project a copy's row holds, in place (**Make a separate project** of a copy that keeps its key, W9): a
   * create keeps the row a key already has, so the separation sets it here, with its activity and the rest unchanged.
   *
   * @param workingCopyId - The copy's key.
   * @param projectId - The project it holds now.
   * @returns The row, or `undefined` when the key has none.
   */
  public async setProjectLibraryProjectId(
    workingCopyId: WorkingCopyId,
    projectId: ProjectId,
  ): Promise<ProjectLibraryState | undefined> {
    return this.mutateProjectLibraryState(workingCopyId, (state) => ({ ...state, projectId }));
  }

  public async touchProjectActivity(
    workingCopyId: WorkingCopyId,
    activityAt = Date.now(),
  ): Promise<ProjectLibraryState | undefined> {
    return this.mutateProjectLibraryState(workingCopyId, (state) =>
      activityAt > state.lastActivityAt ? { ...state, lastActivityAt: activityAt } : state,
    );
  }

  public async setGeoSpecCandidateConsent(
    workingCopyId: WorkingCopyId,
    enabled: boolean,
  ): Promise<ProjectLibraryState | undefined> {
    // Broadcast revocation intent before waiting behind an in-flight publication.
    if (!enabled) {
      announceCandidateConsent(workingCopyId, false);
    }
    return withCandidateConsentLock(workingCopyId, async () => {
      const state = await this.mutateProjectLibraryState(workingCopyId, (current) => ({
        ...current,
        syncGeoSpecCandidates: enabled,
      }));
      if (state !== undefined && enabled) {
        announceCandidateConsent(workingCopyId, true);
      }
      return state;
    });
  }

  public async trashProject(
    workingCopyId: WorkingCopyId,
    deletedAt = Date.now(),
  ): Promise<ProjectLibraryState | undefined> {
    return this.mutateProjectLibraryState(workingCopyId, (state) => ({ ...state, deletedAt }));
  }

  public async restoreProject(workingCopyId: WorkingCopyId): Promise<ProjectLibraryState | undefined> {
    return this.mutex.run(workingCopyId, async () => {
      const db = await this.getDb();
      return new Promise<ProjectLibraryState | undefined>((resolve, reject) => {
        const transaction = db.transaction(
          [this.projectLibraryStatesStoreName, this.pendingProjectOperationsStoreName],
          'readwrite',
        );
        const libraryStore = transaction.objectStore(this.projectLibraryStatesStoreName);
        const pendingStore = transaction.objectStore(this.pendingProjectOperationsStoreName);
        let restored: ProjectLibraryState | undefined;
        let validationError: Error | undefined;
        const pendingRequest = pendingStore.getAll();
        pendingRequest.addEventListener('success', () => {
          const permanentDeletePending = (pendingRequest.result as PendingProjectOperation[]).some((operation) =>
            deletesWorkingCopy(operation, workingCopyId),
          );
          if (permanentDeletePending) {
            validationError = new Error(`Cannot restore project while permanent deletion is pending: ${workingCopyId}`);
            transaction.abort();
            return;
          }
          const stateRequest = libraryStore.get(workingCopyId);
          stateRequest.addEventListener('success', () => {
            const state = readLibraryState(stateRequest.result);
            if (state === undefined) {
              return;
            }
            const { deletedAt: _deletedAt, ...next } = state;
            restored = next;
            if (state.deletedAt !== undefined) {
              libraryStore.put(next);
            }
          });
        });
        transaction.addEventListener('complete', () => {
          resolve(restored);
        });
        transaction.addEventListener('error', () => {
          reject(validationError ?? transaction.error ?? new Error(`Failed to restore project ${workingCopyId}`));
        });
        transaction.addEventListener('abort', () => {
          reject(validationError ?? transaction.error ?? new Error(`Restoring project ${workingCopyId} was aborted`));
        });
      }).finally(() => {
        db.close();
      });
    });
  }

  public async deleteProjectLibraryState(workingCopyId: WorkingCopyId): Promise<void> {
    await this.deleteRecord(this.projectLibraryStatesStoreName, workingCopyId);
  }

  // ============================================================================
  // Editor State Methods
  // ============================================================================

  public async getEditorState(workingCopyId: WorkingCopyId): Promise<EditorState | undefined> {
    const db = await this.getDb();

    return new Promise<EditorState | undefined>((resolve, reject) => {
      const transaction = db.transaction(this.editorStoreName, 'readonly');
      const store = transaction.objectStore(this.editorStoreName);
      const request = store.get(workingCopyId);

      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- this is the preferred API for indexedDB
      request.onerror = () => {
        // oxlint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- we want to let the actual error be thrown
        reject(request.error);
      };

      request.onsuccess = () => {
        resolve(withAdmittedPanes(withAdmittedFocusedChat(request.result as EditorState | undefined)));
      };

      transaction.addEventListener('abort', () => {
        reject(transaction.error ?? new Error(`Reading editor state ${workingCopyId} was aborted`));
      });
    }).finally(() => {
      db.close();
    });
  }

  public async updateEditorState(editorState: EditorStateInput): Promise<EditorState> {
    const db = await this.getDb();
    const stateWithTimestamp = { ...editorState, updatedAt: Date.now() };

    return new Promise<EditorState>((resolve, reject) => {
      const transaction = db.transaction(this.editorStoreName, 'readwrite');
      const store = transaction.objectStore(this.editorStoreName);
      const request = store.put(stateWithTimestamp);

      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- this is the preferred API for indexedDB
      request.onerror = () => {
        // oxlint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- we want to let the actual error be thrown
        reject(request.error);
      };

      request.onsuccess = () => {
        resolve(stateWithTimestamp);
      };

      transaction.addEventListener('abort', () => {
        reject(transaction.error ?? new Error(`Writing editor state ${editorState.workingCopyId} was aborted`));
      });
    }).finally(() => {
      db.close();
    });
  }

  public async deleteEditorState(workingCopyId: WorkingCopyId): Promise<void> {
    const db = await this.getDb();

    return new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(this.editorStoreName, 'readwrite');
      const store = transaction.objectStore(this.editorStoreName);
      const request = store.delete(workingCopyId);

      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- this is the preferred API for indexedDB
      request.onerror = () => {
        // oxlint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- we want to let the actual error be thrown
        reject(request.error);
      };

      request.onsuccess = () => {
        resolve();
      };

      transaction.addEventListener('abort', () => {
        reject(transaction.error ?? new Error(`Deleting editor state ${workingCopyId} was aborted`));
      });
    }).finally(() => {
      db.close();
    });
  }

  // ============================================================================
  // Private atomic mutators
  // ============================================================================

  private async mutateProjectLibraryState(
    workingCopyId: WorkingCopyId,
    mutate: (state: ProjectLibraryState) => ProjectLibraryState,
  ): Promise<ProjectLibraryState | undefined> {
    return this.mutex.run(workingCopyId, async () => {
      const db = await this.getDb();
      return new Promise<ProjectLibraryState | undefined>((resolve, reject) => {
        const transaction = db.transaction(this.projectLibraryStatesStoreName, 'readwrite');
        const store = transaction.objectStore(this.projectLibraryStatesStoreName);
        let resolved: ProjectLibraryState | undefined;
        const getRequest = store.get(workingCopyId);
        getRequest.addEventListener('error', () => {
          reject(getRequest.error ?? new Error(`Failed to read project library state ${workingCopyId}`));
        });
        getRequest.addEventListener('success', () => {
          const existing = readLibraryState(getRequest.result);
          if (existing === undefined) {
            return;
          }
          const updated = mutate(existing);
          resolved = updated;
          if (!storageValuesEqual(existing, updated)) {
            store.put(updated);
          }
        });
        transaction.addEventListener('complete', () => {
          resolve(resolved);
        });
        transaction.addEventListener('error', () => {
          reject(transaction.error ?? new Error(`Failed to update project library state ${workingCopyId}`));
        });
        transaction.addEventListener('abort', () => {
          reject(transaction.error ?? new Error(`Updating project library state ${workingCopyId} was aborted`));
        });
      }).finally(() => {
        db.close();
      });
    });
  }

  // ============================================================================
  // Database Management
  // ============================================================================

  private async getDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, this.version);
      /* An open that fires no event must not hold its caller forever (B31); the next call opens again. */
      const deadline = armDatabaseOpenDeadline(request, this.dbName, reject);

      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- this is the preferred API for indexedDB
      request.onerror = () => {
        deadline.clear();
        // oxlint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- we want to let the actual error be thrown
        reject(request.error);
      };

      request.onblocked = () => {
        deadline.clear();
        reject(new StorageUpgradeBlockedError());
      };

      request.onsuccess = () => {
        deadline.clear();
        if (deadline.expired()) {
          return; // The deadline closed this late connection.
        }
        const db = request.result;
        // Never be the tab that blocks another tab's upgrade.
        db.onversionchange = () => {
          db.close();
        };
        resolve(db);
      };

      // One bootstrap handler, no version-conditional branches: the v1–v8
      // ladder was deleted at v9 (blueprint L5). Every profile — fresh or
      // sitting at v8 — gets the current store set, and the dead `projects`
      // store goes with the bump.
      request.onupgradeneeded = () => {
        const db = request.result;

        const upgrade = request.transaction!;
        /* Q3 clean cut: retain only browser-local editor state. The old Dockview/layout/view/entry values do not
         * become portable records. */
        rekeyByWorkingCopy(db, upgrade, {
          storeName: this.editorStoreName,
          carry: (row, key) => deviceEditorStateFromLegacy(row, key),
        });
        if (!db.objectStoreNames.contains(this.pendingProjectOperationsStoreName)) {
          db.createObjectStore(this.pendingProjectOperationsStoreName, { keyPath: 'operationId' });
        }
        rekeyByWorkingCopy(db, upgrade, {
          storeName: this.projectLibraryStatesStoreName,
          carry: (row, key) => ({ ...(row as Record<string, unknown>), workingCopyId: key }),
          projectIndex: 'projectId',
        });
        if (!db.objectStoreNames.contains(this.appUiPreferencesStoreName)) {
          db.createObjectStore(this.appUiPreferencesStoreName, { keyPath: 'id' });
        }
        if (db.objectStoreNames.contains(legacyProjectsStoreName)) {
          db.deleteObjectStore(legacyProjectsStoreName);
        }
        /* No migration and no shim (A31/I15): a chat is `.tau/chats/<id>/chat.json`
         * inside its project, and this store's chats are dropped rather than
         * carried across. Say it plainly: a chat whose turns predate the
         * portable agent host has no session log to rebuild from and is
         * **unrecoverable** here — sanctioned by I15/A31, which choose a clean
         * cut over a migration. A chat that does have a log keeps its
         * transcript, because the log is what the transcript was always
         * derived from (P26); what this drop destroys is the record row that
         * listed it, which the file store re-derives from the log's own
         * directory. */
        if (db.objectStoreNames.contains(legacyChatsStoreName)) {
          db.deleteObjectStore(legacyChatsStoreName);
        }
      };
    });
  }

  private async putRecord(storeName: string, value: unknown): Promise<void> {
    const db = await this.getDb();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite');
      transaction.objectStore(storeName).put(value);
      transaction.addEventListener('complete', () => {
        resolve();
      });
      transaction.addEventListener('error', () => {
        reject(transaction.error ?? new Error(`Failed to write record in ${storeName}`));
      });
      transaction.addEventListener('abort', () => {
        reject(transaction.error ?? new Error(`Writing record in ${storeName} was aborted`));
      });
    }).finally(() => {
      db.close();
    });
  }

  private async deleteRecord(storeName: string, key: IDBValidKey): Promise<void> {
    const db = await this.getDb();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite');
      transaction.objectStore(storeName).delete(key);
      transaction.addEventListener('complete', () => {
        resolve();
      });
      transaction.addEventListener('error', () => {
        reject(transaction.error ?? new Error(`Failed to delete record from ${storeName}`));
      });
      transaction.addEventListener('abort', () => {
        reject(transaction.error ?? new Error(`Deleting record from ${storeName} was aborted`));
      });
    }).finally(() => {
      db.close();
    });
  }
}
