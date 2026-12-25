/**
 * The project manager's context: the project library's commands, reads and chat calls as one value, which
 * `ProjectManagerProvider` (`#hooks/project-manager-provider`) supplies.
 *
 * The context lives in this module, apart from its provider, so an edit to the provider is a React Refresh boundary
 * that keeps this context: a second `createContext` would put the provider and its consumers on different contexts.
 *
 * @module
 */
import type { WorkspaceId } from '@taucad/project-core/workspace-id';
import type { ChatId, ChatStartupRequestId } from '@taucad/project-core/chat-id';
import { createContext, useContext } from 'react';
import type { PartialDeep } from 'type-fest';
import type { ActorRefFrom } from 'xstate';
import type { Project, ProjectManifest } from '@taucad/types';
import type { ProjectLocator } from '@taucad/filesystem';
import type { Chat } from '@taucad/chat';
import type { AgentHostId } from '@taucad/project-core/agent-host-id';
import type { ChatRecord } from '@taucad/chat/schemas';
import type { ProjectCreationLocation } from '@taucad/ui-core/types/project-creation-location.types';
import type { projectManagerMachine } from '#machines/project-manager.machine.js';
import type { WorkspaceConnectionState } from '@taucad/files-ui/machines/workspace-connection.machine';
import type {
  FolderEvidence,
  RelinkTarget,
  WorkspaceBindingRepairResult,
} from '@taucad/files-ui/filesystem/handle-store';
import type { CommitCancelledDraftRestoreInput, CreatedChat, WorkingCopyChat } from '#types/chat-storage.types.js';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { PendingProjectRecovery, SoleCopyCancellation } from '#types/pending-project-operation.types.js';
import type { ProjectLibraryEntry, ProjectLibraryState } from '#types/project-library.types.js';
import type { AppUiPreferences } from '#types/project-library-io.types.js';
import type { ProjectLibrary, ProjectRouteAccess } from '#runtime/project-library.js';
import type { ProjectListing } from '#runtime/project-library-storage.js';
import type {
  CreatedProject,
  CreateProjectOptions,
  ImportStagingTarget,
  PermanentDeleteOutcome,
} from '#runtime/project-library-commands.js';
import type { ConnectedWorkspace } from '#runtime/project-library-workspace.js';
import type { ChatName } from '@taucad/project-core/stored-chat-id';
import type { JournaledOperationId } from '#types/journal-ids.js';

/**
 * What `useProjectManager` returns.
 *
 * @public
 */
export type ProjectManagerContextType = {
  discoveryObservationError: string | undefined;
  metadataObservationError: string | undefined;
  getMetadataObservationError: (resourceId: WorkingCopyId) => string | undefined;
  refreshFilesystemObservations: (resourceId?: WorkingCopyId) => void;
  isLoading: boolean;
  error: Error | undefined;
  projectManagerRef: ActorRefFrom<typeof projectManagerMachine>;
  workspaceConnection: WorkspaceConnectionState;
  connectWorkspace: (handle?: FileSystemDirectoryHandle) => Promise<ConnectedWorkspace | undefined>;
  retryWorkspaceConnection: () => Promise<ConnectedWorkspace | undefined>;
  refreshWorkspaceCatalog: () => Promise<void>;
  repairWorkspaceBindings: (workspaceId: WorkspaceId) => Promise<WorkspaceBindingRepairResult>;
  createProject: (options: CreateProjectOptions) => Promise<CreatedProject>;
  /** Resolve where a new project named `name` would be created, so an import can stage on that storage root first (W7). */
  prepareImportStaging: (name: string, location?: ProjectCreationLocation) => Promise<ImportStagingTarget>;
  /** Whether a journal row owns an import staging, so a failed create must leave it for its recovery (W7). */
  ownsImportStaging: (operationId: JournaledOperationId) => Promise<boolean>;
  /** Rejects while `tau.json` is degraded: the normalized view is lossy (blueprint R4). */
  updateProject: (routeKey: WorkingCopyId, update: PartialDeep<ProjectManifest>) => Promise<Project | undefined>;
  /** Rewrite a degraded `tau.json` as its normalized strict manifest; refuses a JSON syntax error. */
  repairProject: (routeKey: WorkingCopyId) => Promise<Project | undefined>;
  /** Mark a working copy active: its own library row (project identity blueprint, audit row 14). */
  touchProject: (workingCopyId: WorkingCopyId, activityAt?: number) => Promise<ProjectLibraryState | undefined>;
  setGeoSpecCandidateConsent: (
    workingCopyId: WorkingCopyId,
    enabled: boolean,
  ) => Promise<ProjectLibraryState | undefined>;
  duplicateProject: (routeKey: WorkingCopyId) => Promise<CreatedProject>;
  /** **Make a separate project** of a copy made outside Tau (project identity W9); see `ProjectCommands`. */
  makeSeparateProject: ProjectLibrary['commands']['makeSeparateProject'];
  /** What a held copy's line offers for its copied folder, and the choice recorded for it (W9); see `ProjectCommands`. */
  heldCopyChoice: ProjectLibrary['commands']['heldCopyChoice'];
  /** Record one choice on every held copy of a copied folder (W9). */
  recordHeldChoice: ProjectLibrary['commands']['recordHeldChoice'];
  /** **Keep in sync** for a held copy: release its hold, then drop the row's separation mark and recorded choice (W9). */
  keepInSync: ProjectLibrary['commands']['keepInSync'];
  getProjects: (options?: { includeDeleted?: boolean }) => Promise<ProjectLibraryEntry[]>;
  getProjectListing: (options?: { includeDeleted?: boolean }) => Promise<ProjectListing>;
  /** The listing's query: the one key and function that write `['projects']` (D9). Readers spread it into `useQuery`. */
  projectListingQuery: ProjectLibrary['listingQuery'];
  getProject: (routeKey: WorkingCopyId) => Promise<Project | undefined>;
  getProjectRouteAccess: (routeKey: WorkingCopyId) => Promise<ProjectRouteAccess>;
  getProjectLibraryState: (workingCopyId: WorkingCopyId) => Promise<ProjectLibraryState | undefined>;
  restoreProject: (routeKey: WorkingCopyId) => Promise<boolean>;
  /** @returns whether a library row was actually trashed — a vanished row is not a success (DF3). */
  deleteProject: (routeKey: WorkingCopyId) => Promise<boolean>;
  /**
   * Delete one exact directory for good: `locator`'s copy, or else the one the route binds (blueprint W0). `cancelled`
   * when no other copy held the id once the journal had waived the Trash for one: nothing was removed (FW3).
   */
  permanentlyDeleteProject: (routeKey: WorkingCopyId, locator?: ProjectLocator) => Promise<PermanentDeleteOutcome>;
  /** Refuse a delete while a stored chat's history is not caught up or work is running (row L7). */
  verifyProjectQuiescent: (routeKey: WorkingCopyId) => Promise<void>;
  /**
   * Hold a closed project quiescent for an irreversible step (W30): its chat logs leased and read headlessly. Refuses
   * a run that has not ended, or a chat another tab leads; the caller releases it.
   */
  leaseQuiescentProject: (routeKey: WorkingCopyId) => Promise<Readonly<{ lost: () => boolean; release: () => void }>>;
  /** Close the project's live session and wait for the registry to drop it; nothing when it holds none. */
  closeProjectSession: (routeKey: WorkingCopyId) => Promise<void>;
  /**
   * Bumped whenever a project's library row moves in or out of the Trash.
   *
   * `getProjectRouteAccess` reads `deletedAt` once per call, so a route that
   * resolved its access before the person deleted the project on screen would
   * keep showing the closed notice until a reload (blueprint Finding 2). The
   * project route depends on this counter, which makes that a live transition.
   */
  libraryRevision: number;
  /**
   * Give an `adoption-required` directory an identity so it becomes a real project (R11): the id its
   * route last bound when no other directory claims it, otherwise a fresh one.
   */
  adoptProject: (locator: ProjectLocator) => Promise<ProjectManifest>;
  /** Pending operations this session is still settling, or has given up on (DF11). */
  recoveries: readonly PendingProjectRecovery[];
  /** Drop a pending operation the user has given up on (DF11). */
  discardRecovery: (operationId: JournaledOperationId) => Promise<void>;
  /** Permanent deletes a replay cancelled because no other copy holds the id, until dismissed (FW3). */
  cancelledDeletes: readonly SoleCopyCancellation[];
  /** The person has read a cancelled delete's notice (FW3). */
  dismissCancelledDelete: (operationId: JournaledOperationId) => void;
  assertWorkspaceMutationAllowed: (workspaceId: WorkspaceId) => Promise<void>;
  /** Read what a folder picked for Locate holds; reads only (blueprint D2). */
  readFolderEvidence: (target: RelinkTarget) => Promise<FolderEvidence>;
  getAppUiPreferences: () => Promise<AppUiPreferences>;
  /** Keyed by working copy (audit row 15). */
  setProjectDisclosure: (
    workingCopyId: WorkingCopyId,
    expanded: boolean | undefined,
  ) => Promise<AppUiPreferences | undefined>;
  // Chat methods: each names the working copy that holds the chat (project identity blueprint, audit row 24).
  /** Create a chat in a working copy; its record names `projectId`, the project that copy holds. */
  createChat: (
    workingCopyId: WorkingCopyId,
    projectId: ProjectId,
    chat: Omit<Chat, 'id' | 'resourceId' | 'createdAt' | 'updatedAt' | 'recencyAt'> & {
      id?: ChatId;
    },
  ) => Promise<CreatedChat>;
  createNavigationRepairChat: (workingCopyId: WorkingCopyId, projectId: ProjectId) => Promise<CreatedChat>;
  updateChat: (workingCopyId: WorkingCopyId, chatId: ChatName, update: PartialDeep<Chat>) => Promise<Chat | undefined>;
  applyGeneratedChatName: (workingCopyId: WorkingCopyId, chatId: ChatId, name: string) => Promise<Chat | undefined>;
  // oxlint-disable-next-line eslint/max-params -- a chat's key is its working copy and its id (audit row 24); the field write adds the field and its value.
  patchChat: <K extends keyof Chat>(
    workingCopyId: WorkingCopyId,
    chatId: ChatName,
    key: K,
    value: Chat[K],
  ) => Promise<Chat | undefined>;
  touchChatRecency: (workingCopyId: WorkingCopyId, chatId: ChatId, requestedAt: number) => Promise<Chat | undefined>;
  consumeChatStartupRequest: (
    workingCopyId: WorkingCopyId,
    chatId: ChatId,
    requestId: ChatStartupRequestId,
  ) => Promise<Chat | undefined>;
  commitCancelledDraftRestore: (
    workingCopyId: WorkingCopyId,
    chatId: ChatId,
    input: CommitCancelledDraftRestoreInput,
  ) => Promise<Chat | undefined>;
  softDeleteChat: (workingCopyId: WorkingCopyId, chatId: ChatName) => Promise<Chat | undefined>;
  /** Every working copy's chats, each with the copy that holds it. */
  getAllChats: (options?: { includeDeleted?: boolean }) => Promise<WorkingCopyChat[]>;
  getChatsForResource: (workingCopyId: WorkingCopyId, options?: { includeDeleted?: boolean }) => Promise<Chat[]>;
  /** Every working copy's chat records, each with the copy that holds it. */
  getAllChatRecords: (options?: { includeDeleted?: boolean }) => Promise<Array<WorkingCopyChat<ChatRecord>>>;
  getChatRecordsForResource: (
    workingCopyId: WorkingCopyId,
    options?: { includeDeleted?: boolean },
  ) => Promise<ChatRecord[]>;
  getChat: (workingCopyId: WorkingCopyId, chatId: ChatName) => Promise<Chat | undefined>;
  /** Adopt a pre-XD2 record's device-relative placement once, on a session's open (`ChatStorage.adoptLegacyChatPlacement`). */
  adoptLegacyChatPlacement: (
    workingCopyId: WorkingCopyId,
    chatId: ChatId,
    accept: (hostId: AgentHostId) => Promise<boolean>,
  ) => Promise<AgentHostId | undefined>;
  /**
   * A fetch projected chats into a working copy: its chat listings, by its route key, are reread once whatever ids it
   * names (none, when it wrote only chats under refused ids), and each named chat's own queries are reread.
   */
  invalidateProjectedChats: (routeKey: WorkingCopyId, chatIds: readonly ChatId[]) => void;
  deleteChat: (workingCopyId: WorkingCopyId, chatId: ChatName) => Promise<void>;
  purgeChat: (workingCopyId: WorkingCopyId, chatId: ChatName) => Promise<void>;
};

/** The project manager's one context; `undefined` outside a provider. @internal */
export const projectManagerContext = createContext<ProjectManagerContextType | undefined>(undefined);

/**
 * The project manager.
 *
 * @returns The value the nearest `ProjectManagerProvider` supplies.
 * @throws When no provider is mounted.
 */
export function useProjectManager(): ProjectManagerContextType {
  const context = useContext(projectManagerContext);

  if (context === undefined) {
    throw new Error('useProjectManager must be used within a ProjectManagerProvider');
  }

  return context;
}
