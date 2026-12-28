/**
 * The project manager's provider: the project library's commands, reads and chat calls composed into the value
 * `useProjectManager` (`#hooks/use-project-manager`) reads. The app passes its library and what only it supplies
 * (`ProjectManagerServices`).
 *
 * @module
 */
import type { ReactNode } from 'react';
import type { PartialDeep } from 'type-fest';
import { useMemo, useCallback, useSyncExternalStore } from 'react';
import type { Chat } from '@taucad/chat';
import type { ChatRecord } from '@taucad/chat/schemas';
import type { ChatStorage, CreatedChat, WorkingCopyChat } from '#types/chat-storage.types.js';
import type { ChatId } from '@taucad/project-core/chat-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { ProjectLibraryEntry, ProjectLibraryState } from '#types/project-library.types.js';
import type {
  AppUiPreferences,
  ProjectLibraryRootFacade,
  ProjectManagerWorker,
} from '#types/project-library-io.types.js';
import {
  selectDiscoveryObservationError,
  selectLibraryError,
  selectLibraryIsLoading,
  selectLibraryCancelledDeletes,
  selectLibraryRecoveries,
  selectLibraryRevision,
  selectLibraryWorkspaceConnection,
  selectMetadataObservationError,
  selectMetadataObservationErrors,
} from '#runtime/project-library.js';
import type { ProjectLibrary } from '#runtime/project-library.js';
import type { CreatedProject, CreateProjectOptions, ProjectNaming } from '#runtime/project-library-commands.js';
import { projectManagerContext } from '#hooks/use-project-manager.js';
import type { ProjectManagerContextType } from '#hooks/use-project-manager.js';
import type { ChatName } from '@taucad/project-core/stored-chat-id';

/**
 * What only the app supplies to the project manager.
 *
 * @public
 */
export type ProjectManagerServices = Readonly<{
  /** Name a new project from its prompt (the app's project-name client). */
  generateProjectName: ProjectNaming['generate'];
  /**
   * Copy the Settings permission default to a new chat. It retries and reports its own failure (R12); a rejection is
   * logged by the provider and never fails the chat's creation, which has already been stored.
   */
  seedChatPermission: (routeKey: WorkingCopyId, chatId: ChatId) => Promise<unknown>;
  /** Drop a deleted chat's permission mode; it takes the chat's id as its record names it, as deletion does. */
  removeChatPermission: (routeKey: WorkingCopyId, chatId: ChatName) => Promise<void>;
  /**
   * Decide, before a project is created, whether it is a newcomer's first; resolves to the call that asks for the
   * product tour once the project exists.
   */
  prepareFirstProjectTour: (readProjectCount: () => Promise<number>) => Promise<(() => void) | undefined>;
}>;

/**
 * Supplies the project manager over one project library.
 *
 * @param props - `library`: the project library; `services`: what only the app supplies.
 */
export function ProjectManagerProvider<
  ObjectStore extends ProjectManagerWorker,
  Facade extends ProjectLibraryRootFacade,
  Projection,
>({
  children,
  library,
  services,
}: {
  readonly children?: ReactNode;
  readonly library: ProjectLibrary<ObjectStore, Facade, Projection>;
  readonly services: ProjectManagerServices;
}): React.JSX.Element {
  const { generateProjectName, seedChatPermission, removeChatPermission, prepareFirstProjectTour } = services;
  const actorRef = library.projectManager;

  /* What the library publishes, read through its module-level selectors (MC-R25). */
  const librarySnapshot = useSyncExternalStore(library.subscribe, library.getSnapshot, library.getSnapshot);
  const error = selectLibraryError(librarySnapshot);
  const isLoading = selectLibraryIsLoading(librarySnapshot);
  const recoveries = selectLibraryRecoveries(librarySnapshot);
  const cancelledDeletes = selectLibraryCancelledDeletes(librarySnapshot);
  /*
   * Moves whenever a project moves in or out of the Trash. `getProjectRouteAccess` reads `deletedAt` once per call, so
   * the route depends on this counter, which makes that a live transition (blueprint Finding 2).
   */
  const libraryRevision = selectLibraryRevision(librarySnapshot);
  const discoveryObservationError = selectDiscoveryObservationError(librarySnapshot);
  const metadataObservationError = selectMetadataObservationError(librarySnapshot);
  const metadataObservationErrors = selectMetadataObservationErrors(librarySnapshot);
  const workspaceConnection = selectLibraryWorkspaceConnection(librarySnapshot);
  const getMetadataObservationError = useCallback(
    (resourceId: WorkingCopyId): string | undefined => metadataObservationErrors.get(resourceId),
    [metadataObservationErrors],
  );

  /* A facade (A4b): every command is the library's, read off it here; the wrappers below only compose them. */
  const {
    commands,
    workspaceCommands,
    discardRecovery,
    dismissCancelledDelete,
    getProjectListing,
    getReadiedWorker,
    invalidateProjectedChats,
    refreshListingRows,
    listingQuery: projectListingQuery,
    refreshObservations: refreshFilesystemObservations,
    routeAccess: getProjectRouteAccess,
    touchProject,
    whenDiscoveryReady,
    createNavigationRepairChat,
    patchChat,
    touchChatRecency,
    consumeChatStartupRequest,
    commitCancelledDraftRestore,
    readChats,
    adoptLegacyChatPlacement,
  } = library;
  const {
    prepareImportStaging,
    ownsImportStaging,
    getProject,
    updateProject,
    repairProject,
    duplicateProject,
    makeSeparateProject,
    heldCopyChoice,
    recordHeldChoice,
    keepInSync,
    trashProject: deleteProject,
    restoreProject,
    permanentlyDeleteProject,
    adoptProject,
    verifyProjectQuiescent,
    leaseQuiescentProject,
    closeProjectSession,
  } = commands;
  const {
    connectWorkspace,
    retryWorkspaceConnection,
    refreshWorkspaceCatalog,
    repairWorkspaceBindings,
    assertWorkspaceMutationAllowed,
    readFolderEvidence,
  } = workspaceCommands;

  /** The chat store over the facade's current record client, read when a command runs. */
  const chatStoreOf = useCallback((): ChatStorage => {
    const { chatStore } = library;
    if (chatStore === undefined) {
      throw new Error('The project library has no chat store before the root file facade');
    }
    return chatStore;
  }, [library]);

  const createProject = useCallback(
    async (options: CreateProjectOptions): Promise<CreatedProject> =>
      commands.createProject(options, { generate: generateProjectName }),
    [commands, generateProjectName],
  );

  const setGeoSpecCandidateConsent = useCallback(
    async (workingCopyId: WorkingCopyId, enabled: boolean): Promise<ProjectLibraryState | undefined> => {
      await whenDiscoveryReady();
      const worker = await getReadiedWorker();
      return worker.setGeoSpecCandidateConsent(workingCopyId, enabled);
    },
    [getReadiedWorker, whenDiscoveryReady],
  );

  const getProjectLibraryState = useCallback(
    async (workingCopyId: WorkingCopyId): Promise<ProjectLibraryState | undefined> => {
      await whenDiscoveryReady();
      const worker = await getReadiedWorker();
      return worker.getProjectLibraryState(workingCopyId);
    },
    [getReadiedWorker, whenDiscoveryReady],
  );

  const getProjects = useCallback(
    async (options?: { includeDeleted?: boolean }): Promise<ProjectLibraryEntry[]> => {
      const listing = await getProjectListing(options);
      return [...listing.projects];
    },
    [getProjectListing],
  );

  // ============================================================================
  // Chat Methods
  // ============================================================================

  const getAppUiPreferences = useCallback(async (): Promise<AppUiPreferences> => {
    const worker = await getReadiedWorker();
    return worker.getAppUiPreferences();
  }, [getReadiedWorker]);

  const setProjectDisclosure = useCallback(
    async (workingCopyId: WorkingCopyId, expanded: boolean | undefined): Promise<AppUiPreferences | undefined> => {
      const worker = await getReadiedWorker();
      return worker.setProjectDisclosure(workingCopyId, expanded);
    },
    [getReadiedWorker],
  );

  /* The copy's device state (placements, permissions, library row) is keyed by its working copy (audit rows 14, 16). */
  const createChat = useCallback(
    async (
      workingCopyId: WorkingCopyId,
      projectId: ProjectId,
      chatData: Omit<Chat, 'id' | 'resourceId' | 'createdAt' | 'updatedAt' | 'recencyAt'> & {
        id?: ChatId;
      },
    ): Promise<CreatedChat> => {
      const chat = await chatStoreOf().createChat(workingCopyId, projectId, chatData);
      await library.rememberChatPlacement({
        routeKey: workingCopyId,
        chatId: chat.id,
        ...(chatData.activeExecution === undefined ? {} : { execution: chatData.activeExecution }),
      });
      /* W9: the new chat copies the Settings default, awaited so its first read sees the seed. The chat is stored
       * already, so a seed that rejects is logged rather than failing a creation that succeeded (R12). */
      try {
        await seedChatPermission(workingCopyId, chat.id);
      } catch (error) {
        console.warn('[ProjectManager] the new chat’s permission mode could not be seeded', error);
      }
      await touchProject(workingCopyId);
      /* Only the project's activity moved: the listing's rows are read again from the current pass, with no scan. */
      void refreshListingRows();
      return chat;
    },
    [chatStoreOf, refreshListingRows, library, seedChatPermission, touchProject],
  );

  const updateChat = useCallback(
    async (workingCopyId: WorkingCopyId, chatId: ChatName, update: PartialDeep<Chat>): Promise<Chat | undefined> =>
      chatStoreOf().updateChat(workingCopyId, chatId, update),
    [chatStoreOf],
  );

  const applyGeneratedChatName = useCallback(
    async (workingCopyId: WorkingCopyId, chatId: ChatId, name: string): Promise<Chat | undefined> =>
      chatStoreOf().applyGeneratedChatName(workingCopyId, chatId, name),
    [chatStoreOf],
  );

  const softDeleteChat = useCallback(
    async (workingCopyId: WorkingCopyId, chatId: ChatName): Promise<Chat | undefined> => {
      const result = await chatStoreOf().softDeleteChat(workingCopyId, chatId);
      if (result) {
        await touchProject(workingCopyId);
        void refreshListingRows();
      }

      return result;
    },
    [chatStoreOf, refreshListingRows, touchProject],
  );

  /* The provider's reads are not asked again (the library's own ports are). */
  const once = { retry: false } as const;

  const getChatsForResource = useCallback(
    async (workingCopyId: WorkingCopyId, options?: { includeDeleted?: boolean }): Promise<Chat[]> =>
      readChats(async (source) => source.getChatsForResource(workingCopyId, options), workingCopyId, once),
    [readChats],
  );

  const getAllChats = useCallback(
    async (options?: { includeDeleted?: boolean }): Promise<WorkingCopyChat[]> =>
      readChats(async (source) => source.getAllChats(options), undefined, once),
    [readChats],
  );

  const getChatRecordsForResource = useCallback(
    async (workingCopyId: WorkingCopyId, options?: { includeDeleted?: boolean }): Promise<ChatRecord[]> =>
      readChats(async (source) => source.getChatRecordsForResource(workingCopyId, options), workingCopyId, once),
    [readChats],
  );

  const getAllChatRecords = useCallback(
    async (options?: { includeDeleted?: boolean }): Promise<Array<WorkingCopyChat<ChatRecord>>> =>
      readChats(async (source) => source.getAllChatRecords(options), undefined, once),
    [readChats],
  );

  const getChat = useCallback(
    async (workingCopyId: WorkingCopyId, chatId: ChatName): Promise<Chat | undefined> =>
      readChats(async (source) => source.getChat(workingCopyId, chatId), workingCopyId, once),
    [readChats],
  );

  const deleteChat = useCallback(
    async (workingCopyId: WorkingCopyId, chatId: ChatName): Promise<void> => {
      const chatStore = chatStoreOf();
      const chat = await chatStore.getChat(workingCopyId, chatId);
      await chatStore.deleteChat(workingCopyId, chatId);
      if (chat) {
        await removeChatPermission(workingCopyId, chatId);
        await touchProject(workingCopyId);
      }
      void refreshListingRows();
    },
    [chatStoreOf, refreshListingRows, removeChatPermission, touchProject],
  );

  const purgeChat = useCallback(
    async (workingCopyId: WorkingCopyId, chatId: ChatName): Promise<void> => {
      const chatStore = chatStoreOf();
      const chat = await chatStore.getChat(workingCopyId, chatId);
      await chatStore.purgeChat(workingCopyId, chatId);
      if (chat) {
        await removeChatPermission(workingCopyId, chatId);
        await touchProject(workingCopyId);
      }
      void refreshListingRows();
    },
    [chatStoreOf, refreshListingRows, removeChatPermission, touchProject],
  );

  /* A newcomer's first project asks for the product tour: decided before the project exists, stored once it does. */
  const createProjectAskingForTour = useCallback(
    async (options: CreateProjectOptions): Promise<CreatedProject> => {
      const askForTour = await prepareFirstProjectTour(async () => {
        const listing = await getProjectListing({ includeDeleted: true });
        return listing.projects.length;
      });
      const created = await createProject(options);
      askForTour?.();
      return created;
    },
    [createProject, getProjectListing, prepareFirstProjectTour],
  );

  const value = useMemo<ProjectManagerContextType>(() => {
    return {
      isLoading,
      error,
      discoveryObservationError,
      metadataObservationError,
      getMetadataObservationError,
      refreshFilesystemObservations,
      projectManagerRef: actorRef,
      workspaceConnection,
      connectWorkspace,
      retryWorkspaceConnection,
      refreshWorkspaceCatalog,
      repairWorkspaceBindings,
      createProject: createProjectAskingForTour,
      prepareImportStaging,
      ownsImportStaging,
      updateProject,
      repairProject,
      touchProject,
      setGeoSpecCandidateConsent,
      duplicateProject,
      makeSeparateProject,
      heldCopyChoice,
      recordHeldChoice,
      keepInSync,
      getProjects,
      getProjectListing,
      projectListingQuery,
      getProject,
      getProjectRouteAccess,
      getProjectLibraryState,
      deleteProject,
      restoreProject,
      permanentlyDeleteProject,
      verifyProjectQuiescent,
      leaseQuiescentProject,
      closeProjectSession,
      libraryRevision,
      adoptProject,
      recoveries,
      discardRecovery,
      cancelledDeletes,
      dismissCancelledDelete,
      assertWorkspaceMutationAllowed,
      readFolderEvidence,
      getAppUiPreferences,
      setProjectDisclosure,
      createChat,
      createNavigationRepairChat,
      updateChat,
      applyGeneratedChatName,
      patchChat,
      touchChatRecency,
      consumeChatStartupRequest,
      commitCancelledDraftRestore,
      softDeleteChat,
      getAllChats,
      getChatsForResource,
      getAllChatRecords,
      getChatRecordsForResource,
      getChat,
      adoptLegacyChatPlacement,
      invalidateProjectedChats,
      deleteChat,
      purgeChat,
    };
  }, [
    isLoading,
    error,
    discoveryObservationError,
    metadataObservationError,
    getMetadataObservationError,
    refreshFilesystemObservations,
    actorRef,
    workspaceConnection,
    connectWorkspace,
    retryWorkspaceConnection,
    refreshWorkspaceCatalog,
    repairWorkspaceBindings,
    createProjectAskingForTour,
    prepareImportStaging,
    ownsImportStaging,
    updateProject,
    repairProject,
    touchProject,
    setGeoSpecCandidateConsent,
    duplicateProject,
    makeSeparateProject,
    heldCopyChoice,
    recordHeldChoice,
    keepInSync,
    getProjects,
    getProjectListing,
    projectListingQuery,
    getProject,
    getProjectRouteAccess,
    getProjectLibraryState,
    deleteProject,
    restoreProject,
    permanentlyDeleteProject,
    verifyProjectQuiescent,
    leaseQuiescentProject,
    closeProjectSession,
    libraryRevision,
    adoptProject,
    recoveries,
    discardRecovery,
    cancelledDeletes,
    dismissCancelledDelete,
    assertWorkspaceMutationAllowed,
    readFolderEvidence,
    getAppUiPreferences,
    setProjectDisclosure,
    createChat,
    createNavigationRepairChat,
    updateChat,
    applyGeneratedChatName,
    patchChat,
    touchChatRecency,
    consumeChatStartupRequest,
    commitCancelledDraftRestore,
    softDeleteChat,
    getAllChats,
    getChatsForResource,
    getAllChatRecords,
    getChatRecordsForResource,
    getChat,
    adoptLegacyChatPlacement,
    invalidateProjectedChats,
    deleteChat,
    purgeChat,
  ]);

  return <projectManagerContext.Provider value={value}>{children}</projectManagerContext.Provider>;
}
