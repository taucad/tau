import type { WorkingCopyId, ProjectManifest } from '@taucad/types';
import { expose } from 'comlink';
import type { PartialDeep } from 'type-fest';
import { idPrefix } from '@taucad/types/constants';
import type { Chat } from '@taucad/chat';
import { generatePrefixedId } from '@taucad/utils/id';
import { IndexedDbStorageProvider } from '#db/indexeddb-storage.js';
import type { AppUiPreferences } from '@taucad/project-library/types/project-library-io.types';
import type { EditorState, EditorStateInput, OpenFile } from '@taucad/ui-core/types/editor.types';
import type { ProjectLibraryState } from '@taucad/project-library/types/project-library.types';
import type {
  PendingCreateProjectOperation,
  PendingDuplicateProjectOperation,
  PendingProjectOperation,
  PendingProjectStorage,
} from '@taucad/project-library/types/pending-project-operation.types';
import { defaultPanelState } from '@taucad/ui-core/constants/editor.constants';
import { mergePanelState } from '@taucad/ui-core/utils/panel-state.utils';
import { compareChatsByRecency } from '@taucad/chat-ui/utils/chat-recency.utils';
import { seedInitialWorkbenchFiles } from '#workbench-records/initial-files.js';

/**
 * Type for initial editor state overrides during project creation.
 * Uses PartialDeep to allow partial nested layout objects.
 * Excludes projectId and focusedChatId as those are set automatically.
 */
export type InitialEditorState = PartialDeep<Omit<EditorStateInput, 'projectId' | 'focusedChatId'>>;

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
  readonly sourceFocusedChatId: string | undefined;
  readonly chatIdMapping: Readonly<Record<string, string>>;
  readonly clonedChats: readonly Chat[];
}): string | undefined {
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

const createInitialEditorState = (args: {
  readonly projectId: string;
  /** Absent when the project was created without a chat (review R5). */
  readonly chatId: string | undefined;
  readonly overrides?: InitialEditorState;
  readonly timestamp: number;
}): EditorState => {
  // A new project opens no file: the workbench record seeds Parameters beside a launcher.
  const openFiles: OpenFile[] = args.overrides?.openFiles ?? [];

  const panelState = mergePanelState(defaultPanelState, args.overrides?.panelState);

  return {
    projectId: args.projectId,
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

  async setProjectDisclosure(projectId: string, expanded: boolean | undefined): Promise<AppUiPreferences | undefined> {
    return storage.setProjectDisclosure(projectId, expanded);
  },

  // ============================================================================
  // Project Methods
  // ============================================================================

  /** Prepare stable replay data before any cross-store project creation writes. */
  async prepareProjectCreation(options: {
    manifest: ProjectManifest;
    projectId: string;
    /** Omitted to create the project and no chat at all (review R5). */
    chat?: Omit<Chat, 'id' | 'resourceId' | 'createdAt' | 'updatedAt' | 'recencyAt'>;
    /** Where the chat's attachment references are copied from; see `PendingCreateProjectOperation`. */
    attachmentSource?: string;
    editorState?: InitialEditorState;
    deferInitialView?: boolean;
    files: Record<string, { content: Uint8Array<ArrayBuffer>; mode?: '100644' | '100755' }>;
    /** A staged import's locator, journaled in place of its bytes (W7). */
    staging?: { readonly operationId: string };
    /** `false` when the staged import carries its own workbench layout. */
    seedWorkbench?: boolean;
    /** The authored `tau.json` bytes the commit writes when they declare `manifest` exactly (W7.3). */
    manifestBytes?: Uint8Array<ArrayBuffer>;
    storage: PendingProjectStorage;
  }): Promise<PendingCreateProjectOperation> {
    const timestamp = Date.now();
    const project = options.manifest;
    const chat: Chat | undefined =
      options.chat === undefined
        ? undefined
        : {
            ...options.chat,
            id: generatePrefixedId(idPrefix.chat),
            resourceId: options.projectId,
            createdAt: timestamp,
            updatedAt: timestamp,
            recencyAt: timestamp,
          };
    const operationId = generatePrefixedId(idPrefix.request);
    const operation: PendingCreateProjectOperation = {
      operationId,
      kind: 'create',
      projectId: options.projectId,
      ...options.storage,
      manifest: project,
      library: { projectId: options.projectId, lastActivityAt: timestamp },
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
        projectId: options.projectId,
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
    sourceProjectId: string;
    targetProjectId: string;
    targetManifest: ProjectManifest;
    files: Record<string, { content: Uint8Array<ArrayBuffer> }>;
    storage: PendingProjectStorage;
    /** The source project's chats, read from its files by the caller (W17). */
    sourceChats: readonly Chat[];
  }): Promise<PendingDuplicateProjectOperation> {
    const timestamp = Date.now();
    const newProject = options.targetManifest;
    const { sourceChats } = options;
    const chatIdMapping: Record<string, string> = {};
    const clonedChats = sourceChats.map((chat): Chat => {
      const id = generatePrefixedId(idPrefix.chat);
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
    const sourceEditorState = await storage.getEditorState(options.sourceProjectId);
    const mappedFocusedChatId = pickDuplicatedFocusedChatId({
      sourceFocusedChatId: sourceEditorState?.focusedChatId,
      chatIdMapping,
      clonedChats,
    });
    const editorState = mappedFocusedChatId
      ? {
          projectId: options.targetProjectId,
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
    const operationId = generatePrefixedId(idPrefix.request);
    const operation: PendingDuplicateProjectOperation = {
      operationId,
      kind: 'duplicate',
      projectId: options.targetProjectId,
      ...options.storage,
      sourceProjectId: options.sourceProjectId,
      manifest: newProject,
      library: { projectId: options.targetProjectId, lastActivityAt: timestamp },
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
  async resumePendingProjectOperationResources(operationId: string): Promise<readonly Chat[]> {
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

  async completePendingProjectOperation(operationId: string): Promise<void> {
    await storage.deletePendingProjectOperation(operationId);
  },

  async beginPermanentDeleteProject(
    projectId: string,
    storageConfig: PendingProjectStorage,
    options: Readonly<{ routeId: WorkingCopyId; copy?: boolean }>,
  ): Promise<string> {
    const operationId = generatePrefixedId(idPrefix.request);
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

  /* The project's chats go with its directory: they are files inside it (W17). */
  async deleteProjectResources(projectId: string): Promise<void> {
    await storage.deleteEditorState(projectId);
    await storage.deleteProjectLibraryState(projectId);
  },

  async getProjectLibraryState(projectId: string): Promise<ProjectLibraryState | undefined> {
    return storage.getProjectLibraryState(projectId);
  },

  async getProjectLibraryStates(projectIds?: readonly string[]): Promise<ProjectLibraryState[]> {
    return storage.getProjectLibraryStates(projectIds);
  },

  async createProjectLibraryState(state: ProjectLibraryState): Promise<ProjectLibraryState> {
    return storage.createProjectLibraryState(state);
  },

  async createProjectLibraryStates(states: readonly ProjectLibraryState[]): Promise<ProjectLibraryState[]> {
    return storage.createProjectLibraryStates(states);
  },

  async touchProjectActivity(projectId: string, activityAt?: number): Promise<ProjectLibraryState | undefined> {
    return storage.touchProjectActivity(projectId, activityAt);
  },

  async setGeoSpecCandidateConsent(projectId: string, enabled: boolean): Promise<ProjectLibraryState | undefined> {
    return storage.setGeoSpecCandidateConsent(projectId, enabled);
  },

  async trashProject(projectId: string, deletedAt?: number): Promise<ProjectLibraryState | undefined> {
    return storage.trashProject(projectId, deletedAt);
  },

  async restoreProject(projectId: string): Promise<ProjectLibraryState | undefined> {
    return storage.restoreProject(projectId);
  },

  // ============================================================================
  // Editor State Methods
  // ============================================================================

  async getEditorState(projectId: string): Promise<EditorState | undefined> {
    return storage.getEditorState(projectId);
  },

  async updateEditorState(editorState: EditorStateInput): Promise<EditorState> {
    return storage.updateEditorState(editorState);
  },

  async deleteEditorState(projectId: string): Promise<void> {
    return storage.deleteEditorState(projectId);
  },
};

expose(objectStoreWorker);

export type ObjectStoreWorker = typeof objectStoreWorker;
