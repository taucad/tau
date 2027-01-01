/**
 * What the project library's storage calls and observations read and write through, as structural contracts the app
 * satisfies: the root file manager's facade, the object-store worker and the chat record store. `apps/ui` passes its
 * concrete facade, its `Remote<ObjectStoreWorker>` and its chat store in; nothing here names an app module. The
 * `ProjectLibrary` service and its commands read the wider `ProjectLibraryRootFacade` and `ProjectLibraryWorker`.
 *
 * @module
 */
import type { OperationId } from '@taucad/project-core/operation-id';
import type { WorkspaceId } from '@taucad/project-core/workspace-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { PartialDeep } from 'type-fest';
import type { Chat } from '@taucad/chat';
import type { ProjectManifest } from '@taucad/types';
import type { WatchEvent } from '@taucad/filesystem';
import type { FileSystemClient, ScopedStorageClient } from '@taucad/fs-client/file-system-client';
import type { ObservationWatch } from '@taucad/fs-client/observation-service';
import type { RootedContentClient } from '@taucad/fs-client/rooted-content-client';
import type { WorkerChangeChannel } from '@taucad/fs-client/worker-change-channel';
import type { EditorState, EditorStateInput, OpenFile } from '@taucad/ui-core/types/editor.types';
import type { EditorPaneId } from '@taucad/ui-core/types/editor-pane-id';
import type { ProjectLibraryLocatorUpdate, ProjectLibraryState } from '#types/project-library.types.js';
import type {
  PendingCreateProjectOperation,
  PendingDuplicateProjectOperation,
  PendingProjectOperation,
  PendingProjectStorage,
} from '#types/pending-project-operation.types.js';
import type { JournaledOperationId } from '#types/journal-ids.js';

/**
 * The root file manager's facade, as far as the library's storage calls and observations read it: project discovery
 * and the project-directory lifecycle, the record client the chat stores and the library tombstone use, the root
 * resync, and the change channel and record watch the observations follow. The app's facade carries more; any value
 * with these members serves.
 *
 * @public
 */
export type ProjectLibraryFileManager = Readonly<{
  client: Pick<
    FileSystemClient,
    | 'listProjectManifests'
    | 'commitPendingProjectDirectory'
    | 'permanentlyDeleteProjectDirectory'
    | 'verifyProjectRoute'
    | 'verifyAbsent'
    | 'probeProjectDirectories'
  >;
  /** `readChildren`, where the connection serves it, lists a project's chats in one call (fast path FW6). */
  recordFiles: Pick<
    RootedContentClient,
    'readFile' | 'writeFile' | 'readdir' | 'stat' | 'exists' | 'unlink' | 'rmdir' | 'readChildren'
  >;
  /**
   * The same records over connections that declared the background lane (fast path FW4): the reads nobody waits on one
   * by one, library-state recovery and the all-chats read, so they yield to every interactive call. `recordFiles` when
   * absent.
   */
  backgroundRecordFiles?: Pick<
    RootedContentClient,
    'readFile' | 'writeFile' | 'readdir' | 'stat' | 'exists' | 'unlink' | 'rmdir' | 'readChildren'
  >;
  workspace: Readonly<{ syncProjectRoots: () => Promise<void> }>;
  workerChangeChannel: WorkerChangeChannel | undefined;
  watchRecordFile: (
    path: string,
    listener: (event: WatchEvent) => void,
    options?: { recursive?: boolean },
  ) => ObservationWatch;
}>;

/**
 * The object-store worker calls the library's storage makes: the library rows, the pending-operation journal and a
 * project's local resources. The app passes its `Remote<ObjectStoreWorker>`.
 *
 * @public
 */
export type ProjectLibraryObjectStore = Readonly<{
  /* Device state is one row per working copy, keyed by the copy's key (project identity blueprint, audit rows 13–15). */
  getProjectLibraryState: (workingCopyId: WorkingCopyId) => Promise<ProjectLibraryState | undefined>;
  getProjectLibraryStates: (workingCopyIds?: readonly WorkingCopyId[]) => Promise<ProjectLibraryState[]>;
  createProjectLibraryState: (state: ProjectLibraryState) => Promise<ProjectLibraryState>;
  createProjectLibraryStates: (states: readonly ProjectLibraryState[]) => Promise<ProjectLibraryState[]>;
  /** Set the project a copy's row holds, in place, keeping the rest of it (**Make a separate project**, W9). */
  setProjectLibraryProjectId: (workingCopyId: WorkingCopyId, projectId: ProjectId) => Promise<unknown>;
  /** Record where each copy was seen (OQ21); only a changed row is written. Resolves to how many were. */
  setProjectLibraryLocators: (updates: readonly ProjectLibraryLocatorUpdate[]) => Promise<number>;
  /** Delete one working copy's device state: its layout and its library row. */
  deleteProjectResources: (workingCopyId: WorkingCopyId) => Promise<void>;
  /** Resolves to the updated preferences, or `undefined` when nothing changed. */
  setProjectDisclosure: (workingCopyId: WorkingCopyId, expanded: boolean | undefined) => Promise<unknown>;
  resumePendingProjectOperationResources: (operationId: JournaledOperationId) => Promise<readonly Chat[]>;
  completePendingProjectOperation: (operationId: JournaledOperationId) => Promise<void>;
  /** The journal as it is now, every tab's rows: a delete leaves out the directories other deletes are removing. */
  getPendingProjectOperations: () => Promise<PendingProjectOperation[]>;
}>;

/**
 * The chat record write a committed operation makes for each chat it carries. The app passes its chat store.
 *
 * @public
 */
export type ProjectLibraryChatRecords = Readonly<{
  /** Write one record into the working copy the operation committed. */
  putChatRecord: (workingCopyId: WorkingCopyId, chat: Chat) => Promise<void>;
}>;

/**
 * The root file manager's facade as the `ProjectLibrary` service and its commands read it: the storage calls' facade,
 * plus route verification and adoption, the scoped storage a picked or orphaned folder is read through, and the reads a
 * duplicate copies. The app passes its `ProjectLibraryFacade`.
 *
 * @public
 */
export type ProjectLibraryRootFacade = ProjectLibraryFileManager &
  Readonly<{
    client: Pick<
      FileSystemClient,
      | 'listProjectManifests'
      | 'verifyProjectRoute'
      | 'verifyAbsent'
      | 'probeProjectDirectories'
      | 'adoptProjectDirectory'
    >;
    scopedStorage: ScopedStorageClient;
    readDuplicateProjectFiles: (projectRoot: string) => Promise<Record<string, Uint8Array<ArrayBuffer>>>;
  }>;

/**
 * A tab a project is created with. One that names no pane id gets a fresh one when the project is created, so a seed
 * need not mint editor pane ids itself (branded ids ID5).
 *
 * @public
 */
export type InitialOpenFile = Omit<OpenFile, 'paneId'> & { paneId?: EditorPaneId };

/**
 * Initial editor state overrides for a project's creation. `projectId` and `focusedChatId` are set by the creation.
 *
 * @public
 */
export type InitialEditorState = PartialDeep<
  Omit<EditorStateInput, 'workingCopyId' | 'focusedChatId' | 'openFiles'>
> & {
  openFiles?: InitialOpenFile[];
};

/** What the object-store worker journals for a create. @public */
export type ProjectCreationRequest = {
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
};

/** What the object-store worker journals for a duplicate. @public */
export type ProjectDuplicateRequest = {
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
};

/**
 * The device's application chrome preferences: which projects the navigation shows expanded.
 *
 * @public
 */
export type AppUiPreferences = {
  readonly id: 'singleton';
  /** Keyed by working copy (project identity blueprint, audit row 15). */
  readonly projectDisclosure: Partial<Record<WorkingCopyId, boolean>>;
};

/**
 * The object-store worker as the `ProjectLibrary` service and its commands call it: the storage calls' store, plus the
 * journal reads and preparations, the Trash, activity and the editor state. The app passes its
 * `Remote<ObjectStoreWorker>`.
 *
 * @public
 */
export type ProjectLibraryWorker = ProjectLibraryObjectStore &
  Readonly<{
    getPendingProjectOperations: () => Promise<PendingProjectOperation[]>;
    hasPendingProjectOperationForWorkspace: (workspaceId: WorkspaceId) => Promise<boolean>;
    prepareProjectCreation: (request: ProjectCreationRequest) => Promise<PendingCreateProjectOperation>;
    prepareProjectDuplicate: (request: ProjectDuplicateRequest) => Promise<PendingDuplicateProjectOperation>;
    /** Journal a permanent delete; `routeId` is the route it addresses, beside the project id (project identity W2). */
    beginPermanentDeleteProject: (
      projectId: ProjectId,
      storage: PendingProjectStorage,
      options: Readonly<{ routeId: WorkingCopyId; copy?: boolean }>,
    ) => Promise<OperationId>;
    touchProjectActivity: (
      workingCopyId: WorkingCopyId,
      activityAt?: number,
    ) => Promise<ProjectLibraryState | undefined>;
    trashProject: (workingCopyId: WorkingCopyId) => Promise<ProjectLibraryState | undefined>;
    restoreProject: (workingCopyId: WorkingCopyId) => Promise<ProjectLibraryState | undefined>;
    getEditorState: (workingCopyId: WorkingCopyId) => Promise<EditorState | undefined>;
    updateEditorState: (editorState: EditorStateInput) => Promise<unknown>;
  }>;

/**
 * The object-store worker as the project manager's provider calls it: the library's worker, plus the GeoSpec consent
 * and the app chrome preferences, whose disclosure write resolves to the preferences. The app passes its
 * `Remote<ObjectStoreWorker>`.
 *
 * @public
 */
export type ProjectManagerWorker = Omit<ProjectLibraryWorker, 'setProjectDisclosure'> &
  Readonly<{
    setGeoSpecCandidateConsent: (
      workingCopyId: WorkingCopyId,
      enabled: boolean,
    ) => Promise<ProjectLibraryState | undefined>;
    getAppUiPreferences: () => Promise<AppUiPreferences>;
    setProjectDisclosure: (
      workingCopyId: WorkingCopyId,
      expanded: boolean | undefined,
    ) => Promise<AppUiPreferences | undefined>;
  }>;
