import type { OperationId } from '@taucad/project-core/operation-id';
import { generateChatId } from '@taucad/project-core/chat-id';
import type { ChatId } from '@taucad/project-core/chat-id';
import type { CreatedChat } from '@taucad/project-library/types/chat-storage.types';
import type { ProjectId, WorkingCopyId, ProjectManifest } from '@taucad/types';
import { expose } from 'comlink';
import type { Chat } from '@taucad/chat';
import { IndexedDbStorageProvider } from '#db/indexeddb-storage.js';
import type { AppUiPreferences, InitialEditorState } from '@taucad/project-library/types/project-library-io.types';
import type { EditorState, EditorStateInput, OpenFile } from '@taucad/ui-core/types/editor.types';
import type {
  ProjectLibraryState,
  ProjectLibraryLocatorUpdate,
} from '@taucad/project-library/types/project-library.types';
import { projectIdSchema } from '@taucad/project-core/project-id';
import { generateOperationId } from '@taucad/project-core/operation-id';
import type {
  PendingCreateProjectOperation,
  PendingDuplicateProjectOperation,
  PendingProjectOperation,
  PendingProjectStorage,
} from '@taucad/project-library/types/pending-project-operation.types';
import { defaultPanelState } from '@taucad/ui-core/constants/editor.constants';
import { generateEditorPaneId } from '@taucad/ui-core/types/editor-pane-id';
import { mergePanelState } from '@taucad/ui-core/utils/panel-state.utils';
import { compareChatsByRecency } from '@taucad/chat-ui/utils/chat-recency.utils';
import { seedInitialWorkbenchFiles } from '#workbench-records/initial-files.js';
import type { JournaledOperationId } from '@taucad/project-library/types/journal-ids';

// Create a singleton instance of the storage provider
const storage = new IndexedDbStorageProvider();

/**
 * Pick the focused chat id to persist on a duplicated project. Prefers the
 * source project's mapped chat (so reopening the duplicate matches the
 * source's last focus), falling back to the most-recently-active cloned
 * chat. Returns `undefined` only when no chats were cloned (in which case
 * the caller skips the editor-state write entirely — the editor machine's
 * load-time `ensureFocusedChat` actor will auto-create a chat on first
 * open).
 *
 * Exported for direct unit-test coverage so the policy can be exercised
 * without a live IndexedDB harness.
 *
 * @internal
 */
// oxlint-disable-next-line tau-lint/require-public-export-jsdoc -- @internal, scoped to object-store worker
export function pickDuplicatedFocusedChatId(args: {
  readonly sourceFocusedChatId: ChatId | undefined;
  readonly chatIdMapping: Readonly<Record<string, ChatId>>;
  readonly clonedChats: readonly CreatedChat[];
}): ChatId | undefined {
  const { sourceFocusedChatId, chatIdMapping, clonedChats } = args;
  if (clonedChats.length === 0) {
    return undefined;
  }

  const mappedFromSource = sourceFocusedChatId ? chatIdMapping[sourceFocusedChatId] : undefined;
  if (mappedFromSource) {
    return mappedFromSource;
  }

  let mostRecent = clonedChats[0]!;
  for (let i = 1; i < clonedChats.length; i++) {
    const candidate = clonedChats[i]!;
    if (compareChatsByRecency(candidate, mostRecent) < 0) {
      mostRecent = candidate;
    }
  }
  return mostRecent.id;
}

/**
 * The editor layout a new project is stored with: the creation's overrides over the defaults.
 *
 * @param args - The created copy, its chat, the creation's overrides and the time of the write.
 * @returns The layout to store.
 */
export const createInitialEditorState = (args: {
  readonly workingCopyId: WorkingCopyId;
  /** Absent when the project was created without a chat (review R5). */
  readonly chatId: ChatId | undefined;
  readonly overrides?: InitialEditorState;
  readonly timestamp: number;
}): EditorState => {
  // A new project opens no file: the workbench record seeds Parameters beside a launcher. A seeded tab that names no
  // pane id gets a fresh one here.
  const openFiles: OpenFile[] = (args.overrides?.openFiles ?? []).map((file) => ({
    ...file,
    paneId: file.paneId ?? generateEditorPaneId(),
  }));

  const panelState = mergePanelState(defaultPanelState, args.overrides?.panelState);

  return {
    workingCopyId: args.workingCopyId,
    openFiles,
    activePaneId: args.overrides?.activePaneId,
    focusedChatId: args.chatId,
    panelState,
    fileSidebars: (args.overrides?.fileSidebars ?? {}) as EditorState['fileSidebars'],
    graphicsBackendPreferences: (args.overrides?.graphicsBackendPreferences ??
      {}) as EditorState['graphicsBackendPreferences'],
    previousLayout: args.overrides?.previousLayout as EditorState['previousLayout'],
    updatedAt: args.timestamp,
  };
};

// Define the worker's API
const objectStoreWorker = {
  // ============================================================================
  // Application UI Preference Methods
  // ============================================================================

  async getAppUiPreferences(): Promise<AppUiPreferences> {
    return storage.getAppUiPreferences();
  },

  async setProjectDisclosure(
    workingCopyId: WorkingCopyId,
    expanded: boolean | undefined,
  ): Promise<AppUiPreferences | undefined> {
    return storage.setProjectDisclosure(workingCopyId, expanded);
  },

  // ============================================================================
  // Project Methods
  // ============================================================================

  /** Prepare stable replay data before any cross-store project creation writes. */
  async prepareProjectCreation(options: {
    manifest: ProjectManifest;
    projectId: ProjectId;
    /** The created copy's key, which its library row and layout are stored under (project identity W5). */
    workingCopyId: WorkingCopyId;
    /** Omitted to create the project and no chat at all (review R5). */
    chat?: Omit<Chat, 'id' | 'resourceId' | 'createdAt' | 'updatedAt' | 'recencyAt'>;
    /** Where the chat's attachment references are copied from; see `PendingCreateProjectOperation`. */
    attachmentSource?: string;
    editorState?: InitialEditorState;
    deferInitialView?: boolean;
    files: Record<string, { content: Uint8Array<ArrayBuffer>; mode?: '100644' | '100755' }>;
    /** A staged import's locator, journaled in place of its bytes (W7). */
    staging?: { readonly operationId: OperationId };
    /** `false` when the staged import carries its own workbench layout. */
    seedWorkbench?: boolean;
    /** The authored `tau.json` bytes the commit writes when they declare `manifest` exactly (W7.3). */
    manifestBytes?: Uint8Array<ArrayBuffer>;
    storage: PendingProjectStorage;
  }): Promise<PendingCreateProjectOperation> {
    const timestamp = Date.now();
    const project = options.manifest;
    const chat: CreatedChat | undefined =
      options.chat === undefined
        ? undefined
        : {
            ...options.chat,
            id: generateChatId(),
            resourceId: options.projectId,
            createdAt: timestamp,
            updatedAt: timestamp,
            recencyAt: timestamp,
          };
    const operationId = generateOperationId();
    const operation: PendingCreateProjectOperation = {
      operationId,
      kind: 'create',
      projectId: options.projectId,
      ...options.storage,
      manifest: project,
      library: {
        workingCopyId: options.workingCopyId,
        projectId: projectIdSchema.parse(options.projectId),
        lastActivityAt: timestamp,
      },
      files:
        options.seedWorkbench === false
          ? options.files
          : seedInitialWorkbenchFiles(
              options.files,
              options.deferInitialView ? undefined : project.assets.main?.entryPath,
            ),
      ...(options.staging === undefined ? {} : { staging: options.staging }),
      ...(options.manifestBytes === undefined ? {} : { manifestBytes: options.manifestBytes }),
      ...(chat === undefined ? {} : { chat }),
      ...(options.attachmentSource === undefined ? {} : { attachmentSource: options.attachmentSource }),
      editorState: createInitialEditorState({
        workingCopyId: options.workingCopyId,
        chatId: chat?.id,
        overrides: options.editorState,
        timestamp,
      }),
    };
    await storage.putPendingProjectOperation(operation);
    return operation;
  },

  /** Prepare stable replay data before any cross-store duplicate writes. */
  async prepareProjectDuplicate(options: {
    sourceProjectId: ProjectId;
    /** The duplicated copy's key, whose layout the duplicate starts from (project identity W5). */
    sourceWorkingCopyId: WorkingCopyId;
    targetProjectId: ProjectId;
    /** The duplicate's key, which its library row and layout are stored under. */
    targetWorkingCopyId: WorkingCopyId;
    targetManifest: ProjectManifest;
    files: Record<string, { content: Uint8Array<ArrayBuffer> }>;
    storage: PendingProjectStorage;
    /** The source project's chats, read from its files by the caller (W17). */
    sourceChats: readonly Chat[];
  }): Promise<PendingDuplicateProjectOperation> {
    const timestamp = Date.now();
    const newProject = options.targetManifest;
    const { sourceChats } = options;
    const chatIdMapping: Record<string, ChatId> = {};
    const clonedChats = sourceChats.map((chat): CreatedChat => {
      const id = generateChatId();
      chatIdMapping[chat.id] = id;
      return {
        ...chat,
        id,
        resourceId: options.targetProjectId,
        createdAt: timestamp,
        updatedAt: timestamp,
        recencyAt: timestamp,
        deletedAt: undefined,
      };
    });
    const sourceEditorState = await storage.getEditorState(options.sourceWorkingCopyId);
    const mappedFocusedChatId = pickDuplicatedFocusedChatId({
      sourceFocusedChatId: sourceEditorState?.focusedChatId,
      chatIdMapping,
      clonedChats,
    });
    const editorState = mappedFocusedChatId
      ? {
          workingCopyId: options.targetWorkingCopyId,
          openFiles: sourceEditorState?.openFiles ?? [],
          activePaneId: sourceEditorState?.activePaneId,
          focusedChatId: mappedFocusedChatId,
          panelState: mergePanelState(defaultPanelState, sourceEditorState?.panelState),
          fileSidebars: sourceEditorState?.fileSidebars ?? {},
          graphicsBackendPreferences: sourceEditorState?.graphicsBackendPreferences ?? {},
          previousLayout: sourceEditorState?.previousLayout,
          updatedAt: timestamp,
        }
      : undefined;
    const operationId = generateOperationId();
    const operation: PendingDuplicateProjectOperation = {
      operationId,
      kind: 'duplicate',
      projectId: options.targetProjectId,
      ...options.storage,
      sourceProjectId: options.sourceProjectId,
      manifest: newProject,
      library: {
        workingCopyId: options.targetWorkingCopyId,
        projectId: projectIdSchema.parse(options.targetProjectId),
        lastActivityAt: timestamp,
      },
      files: seedInitialWorkbenchFiles(options.files, newProject.assets.main?.entryPath),
      chats: clonedChats,
      editorState,
    };
    await storage.putPendingProjectOperation(operation);
    return operation;
  },

  async getPendingProjectOperations(): Promise<PendingProjectOperation[]> {
    return storage.getPendingProjectOperations();
  },

  async hasPendingProjectOperationForWorkspace(workspaceId: string): Promise<boolean> {
    const operations = await storage.getPendingProjectOperations();
    return operations.some((operation) => {
      const pendingStorage = operation.kind === 'permanent-delete' ? operation.storage : operation;
      return pendingStorage.backend === 'webaccess' && pendingStorage.workspaceId === workspaceId;
    });
  },

  /**
   * Replay one pending operation's browser-store rows.
   *
   * The chats it carries are *returned* rather than written: a chat is
   * `.tau/chats/<id>/chat.json` inside the project, and this worker has no
   * filesystem — the caller, which has just mounted the project's root, writes
   * them (W17).
   *
   * @param operationId - The operation to replay.
   * @returns The chats whose records the caller still has to write.
   */
  async resumePendingProjectOperationResources(operationId: JournaledOperationId): Promise<readonly Chat[]> {
    const operation = await storage.getPendingProjectOperation(operationId);
    if (!operation || operation.kind === 'permanent-delete') {
      return [];
    }
    await storage.createProjectLibraryState(operation.library);
    if (operation.editorState) {
      await storage.putEditorStateRecord(operation.editorState);
    }
    if (operation.kind !== 'create') {
      return operation.chats;
    }
    return operation.chat === undefined ? [] : [operation.chat];
  },

  async completePendingProjectOperation(operationId: JournaledOperationId): Promise<void> {
    await storage.deletePendingProjectOperation(operationId);
  },

  async beginPermanentDeleteProject(
    projectId: ProjectId,
    storageConfig: PendingProjectStorage,
    options: Readonly<{ routeId: WorkingCopyId; copy?: boolean }>,
  ): Promise<OperationId> {
    const operationId = generateOperationId();
    await storage.beginPermanentDeleteProject({
      operationId,
      kind: 'permanent-delete',
      projectId,
      /* The route the delete addresses, beside the project its directory must hold (project identity W2). */
      routeId: options.routeId,
      storage: storageConfig,
      ...(options.copy === true ? { copy: true } : {}),
    });
    return operationId;
  },

  /* The copy's chats go with its directory: they are files inside it (W17). Its device state is its own (W5). */
  async deleteProjectResources(workingCopyId: WorkingCopyId): Promise<void> {
    await storage.deleteEditorState(workingCopyId);
    await storage.deleteProjectLibraryState(workingCopyId);
  },

  async getProjectLibraryState(workingCopyId: WorkingCopyId): Promise<ProjectLibraryState | undefined> {
    return storage.getProjectLibraryState(workingCopyId);
  },

  async getProjectLibraryStates(workingCopyIds?: readonly WorkingCopyId[]): Promise<ProjectLibraryState[]> {
    return storage.getProjectLibraryStates(workingCopyIds);
  },

  async setProjectLibraryLocators(updates: readonly ProjectLibraryLocatorUpdate[]): Promise<number> {
    return storage.setProjectLibraryLocators(updates);
  },

  async setProjectLibraryProjectId(
    workingCopyId: WorkingCopyId,
    projectId: ProjectId,
  ): Promise<ProjectLibraryState | undefined> {
    return storage.setProjectLibraryProjectId(workingCopyId, projectId);
  },

  async createProjectLibraryState(state: ProjectLibraryState): Promise<ProjectLibraryState> {
    return storage.createProjectLibraryState(state);
  },

  async createProjectLibraryStates(states: readonly ProjectLibraryState[]): Promise<ProjectLibraryState[]> {
    return storage.createProjectLibraryStates(states);
  },

  async touchProjectActivity(
    workingCopyId: WorkingCopyId,
    activityAt?: number,
  ): Promise<ProjectLibraryState | undefined> {
    return storage.touchProjectActivity(workingCopyId, activityAt);
  },

  async setGeoSpecCandidateConsent(
    workingCopyId: WorkingCopyId,
    enabled: boolean,
  ): Promise<ProjectLibraryState | undefined> {
    return storage.setGeoSpecCandidateConsent(workingCopyId, enabled);
  },

  async trashProject(workingCopyId: WorkingCopyId, deletedAt?: number): Promise<ProjectLibraryState | undefined> {
    return storage.trashProject(workingCopyId, deletedAt);
  },

  async restoreProject(workingCopyId: WorkingCopyId): Promise<ProjectLibraryState | undefined> {
    return storage.restoreProject(workingCopyId);
  },

  // ============================================================================
  // Editor State Methods
  // ============================================================================

  async getEditorState(workingCopyId: WorkingCopyId): Promise<EditorState | undefined> {
    return storage.getEditorState(workingCopyId);
  },

  async updateEditorState(editorState: EditorStateInput): Promise<EditorState> {
    return storage.updateEditorState(editorState);
  },

  async deleteEditorState(workingCopyId: WorkingCopyId): Promise<void> {
    return storage.deleteEditorState(workingCopyId);
  },
};

expose(objectStoreWorker);

export type ObjectStoreWorker = typeof objectStoreWorker;
