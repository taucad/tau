/**
 * The project library service (app state orchestration charter D9, D10; plan § 4 A2, A3b; inventory L1 to L3, L5,
 * L6, L8, S43).
 *
 * `ProjectLibrary` is a plain class in the `ChatSessionStore` pattern. The app runtime builds one with the browser
 * `QueryClient` (the same instance `root-layout.tsx` hands to `QueryClientProvider`) and starts it through its
 * `projectLibrary` child, so it survives an owner-change remount of the billing fence (B9). It owns five actors and
 * publishes what React reads through {@link ProjectLibrary.subscribe} and {@link ProjectLibrary.getSnapshot}:
 *
 * - the project-manager actor (the object-store worker, row L3) and the workspace connection (row L6), since A2;
 * - since A3b, `libraryDiscovery` (the passes and their epoch, and the two filesystem observations as its children),
 *   `libraryRecovery` (the journal, its replay loop and the gate on mutations) and `libraryAccess` (route access, one
 *   id-matched query per question). The service relays each machine's facts to the ones that fence on them, as they
 *   happen: the discovery epoch, the journal's readiness, the recovery set and every row start reach access; a settled
 *   row moves the discovery epoch; and the bootstrap pass, once it has run, lets the replay loop start.
 *
 * The machines' ports are the storage calls in `project-library-storage.ts`. They run over the root file facade, which
 * the runtime builds over `rootFiles` with no React (`createRootFileFacade`, A4b): the transitional binding that
 * `ProjectManagerProvider` supplied in render (programme-control D15 ruling, A2) is gone. The library follows the
 * facade for its life: a new record client rebuilds the chat store and its read owner, and a read the replaced records
 * failed is asked again of the new ones. A port called before the facade exists waits for it.
 *
 * Since A4b the library also owns the workspace commands (row L6, {@link WorkspaceCommands}) and is the only writer of
 * the project listing in the query cache (D9): readers query it with {@link ProjectLibrary.listingQuery}.
 *
 * What only the app can supply arrives as {@link ProjectLibraryServices}: the object-store worker's start, the fault
 * and worker-failure reporters, the build-skew write stop, the chat store over a record client, the legacy listing's
 * clearing and the commands' services. The app binds them once, in `apps/ui/app/runtime/project-library.ts`, and fixes
 * the worker, facade and projection types this class is generic over.
 */
import { chatIdSchema } from '@taucad/project-core/chat-id';
import type { ChatId, ChatStartupRequestId } from '@taucad/project-core/chat-id';
import type { LibraryDiscoveryResult } from '#types/library-discovery.types.js';
import { createActor, waitFor } from 'xstate';
import type { Actor, ActorOptions, AnyActorLogic, AnyActorRef, SnapshotFrom } from 'xstate';
import type { QueryClient } from '@tanstack/react-query';
import { Topic } from '@taucad/events';
import type { CadAgentExecution, Chat } from '@taucad/chat';
import type { AgentHostId } from '@taucad/project-core/agent-host-id';
import type { ChatRecord } from '@taucad/chat/schemas';
import type { ProjectLocator } from '@taucad/filesystem';
import { getChatRecencyAt } from '@taucad/chat-ui/utils/chat-recency.utils';
import type { EditorState, EditorStateInput } from '@taucad/ui-core/types/editor.types';
import { readLocalProjectOpenPerformance } from '@taucad/ui-core/lib/project-open-performance';
import { projectManagerMachine } from '#machines/project-manager.machine.js';
import {
  selectWorkspaceConnectionState,
  workspaceConnectionMachine,
} from '@taucad/files-ui/machines/workspace-connection.machine';
import type {
  PreparedWorkspaceCatalog,
  RegisteredWorkspace,
  WorkspaceConnectionServices,
  WorkspaceConnectionState,
} from '@taucad/files-ui/machines/workspace-connection.machine';
import type { DirectoryPick } from '@taucad/files-ui/constants/browser.constants';
import {
  checkHandlePermission,
  createNodeWorkspace,
  createWorkspace,
  isNodeWorkspace,
  subscribeProjectRootConfigurationChanges,
} from '@taucad/files-ui/filesystem/handle-store';
import { desktopBridge } from '@taucad/files-ui/filesystem/desktop-bridge';
import { isWorkspaceOverlapError } from '@taucad/ui-core/filesystem/workspace-errors';
import type { Workspace } from '@taucad/files-ui/filesystem/handle-store';
import { createLibraryDiscovery, selectEpochCurrent } from '#machines/library-discovery.machine.js';
import type { LibraryDiscoveryActor } from '#machines/library-discovery.machine.js';
import { createLibraryRecovery } from '#machines/library-recovery.machine.js';
import type { LibraryRecoveryActor, ReplayOutcome } from '#machines/library-recovery.machine.js';
import { createLibraryAccess } from '#machines/library-access.machine.js';
import type { AccessAnswer, LibraryAccessActor } from '#machines/library-access.machine.js';
import type { ProjectLibraryState } from '#types/project-library.types.js';
import { isUnknownWorkingCopy, projectLibraryEntryToListItem } from '#types/project-library.types.js';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { ChatStorage, CommitCancelledDraftRestoreInput, CreatedChat } from '#types/chat-storage.types.js';
import type {
  PendingProjectOperation,
  PendingProjectRecovery,
  SoleCopyCancellation,
} from '#types/pending-project-operation.types.js';
import {
  applyDiscovery,
  buildDiscoveryOnlyListing,
  buildProjectListing,
  classifyMissingProject,
  commitPendingProjectOperation,
  ensureProjectLibraryState,
  planDiscovery,
  readLocatorEvidence,
  releaseWorkingCopyState,
  resolveRouteKeys,
  routeDiscoveryView,
  presentWorkspaceRows,
  readProjectLibraryStateFromDisk,
  recoveryRowOf,
  rememberChatPlacement,
  replayOutcomeOf,
  scanDiscovery,
} from '#runtime/project-library-storage.js';
import type { CommitOutcome, DiscoveryScan, ProjectListing } from '#runtime/project-library-storage.js';
import type { ProjectLibraryRootFacade, ProjectLibraryWorker } from '#types/project-library-io.types.js';
import {
  createDiscoveryObservation,
  createMetadataObservation,
  createMetadataReadOwner,
} from '#runtime/project-library-observations.js';
import type { LibraryRecords } from '#runtime/project-library-observations.js';
import { ProjectCommands } from '#runtime/project-library-commands.js';
import type {
  ProjectCommandsServices,
  ProjectLibraryChatSessions,
  ProjectLibrarySessions,
} from '#runtime/project-library-commands.js';
import { WorkspaceCommands } from '#runtime/project-library-workspace.js';
import type { StartedObjectStore } from '#machines/project-manager.machine.js';
import type { WorkspaceTelemetry } from '@taucad/files-ui/utils/workspace-telemetry.utils';
import type { JournaledOperationId } from '#types/journal-ids.js';
import type { ChatName } from '@taucad/project-core/stored-chat-id';

/**
 * What the library takes from the app, beside its commands' services: the object-store worker's start, the runtime
 * fault and worker-failure reporters, the build-skew write stop, the chat store over a record client, and the clearing
 * of the listing an earlier build kept.
 *
 * @public
 */
export type ProjectLibraryServices<
  ObjectStore extends ProjectLibraryWorker = ProjectLibraryWorker,
  Facade extends ProjectLibraryRootFacade = ProjectLibraryRootFacade,
  Projection = unknown,
> = ProjectCommandsServices<Projection> &
  Readonly<{
    /** Start the object-store worker and wrap it (row L3). */
    startObjectStore: () => StartedObjectStore & Readonly<{ wrappedWorker: ObjectStore }>;
    /** Report a machine's first fault once (D23). */
    reportFault: (error: unknown) => void;
    /**
     * What the app keeps by a working-copy key outside the worker (its route-keyed stores and evidence queues), released
     * whenever the library releases the key: a permanent delete, a dropped row, a separated row's old key (W9).
     */
    deviceStores?: Readonly<{ release: (workingCopyId: WorkingCopyId) => void }>;
    /** Report that the library's worker failed to start (D5). */
    reportWorkerFailed: (error: unknown) => void;
    /** DF20: whether a newer build stops durable writes now, and the notice when that starts or ends. */
    buildSkew: Readonly<{ isSuperseded: () => boolean; subscribe: (listener: () => void) => () => void }>;
    /** The chat store over the facade's record client, which lists the projects the library knows. */
    createChatStore: (
      options: Readonly<{
        client: Facade['recordFiles'];
        /** The same records in the background lane, for the all-chats reads (FW4). */
        backgroundClient?: Facade['recordFiles'];
        /** Every working copy the listing holds, with the project it holds: the all-chats reads list each. */
        workingCopies: () => Promise<ReadonlyArray<Readonly<{ workingCopyId: WorkingCopyId; projectId: ProjectId }>>>;
      }>,
    ) => ChatStorage;
    /** Drop the project listing an earlier build kept outside the library. */
    clearLegacyListing: () => void;
  }>;

/** What the library takes from the runtime's composition. @public */
export type ProjectLibraryOptions<
  ObjectStore extends ProjectLibraryWorker = ProjectLibraryWorker,
  Facade extends ProjectLibraryRootFacade = ProjectLibraryRootFacade,
  Projection = unknown,
> = Pick<ActorOptions<AnyActorLogic>, 'clock' | 'inspect' | 'onRejectedEvent'> &
  Readonly<{
    /** The app's services. */
    services: ProjectLibraryServices<ObjectStore, Facade, Projection>;
    /** The browser `QueryClient`, the same instance `QueryClientProvider` hands down. */
    queryClient: QueryClient;
    /**
     * The runtime's sessions registry, read when a command needs it (row L7). The runtime builds the library before
     * the registry, so it is a getter; a library built without it refuses the commands that ask the registry.
     */
    sessions?: () => ProjectLibrarySessions | undefined;
    /** The runtime's chat store, read when a command needs it; built after the library, so a getter too. */
    chatSessions?: () => ProjectLibraryChatSessions<Projection> | undefined;
    /**
     * The root file facade over `rootFiles` (A4b). The runtime builds it after the library, so it is a getter; a port
     * called before it answers waits for it.
     */
    rootFiles?: () => ProjectLibraryRootFiles<Facade> | undefined;
    /** The workspace connection's telemetry; a library built without it reports none. */
    workspaceTelemetry?: Pick<WorkspaceTelemetry, 'workspaceConnection'>;
  }>;

/** The root file manager's record client and watch, which the chat store reads its records through. @public */
export type ProjectLibraryFiles<Facade extends ProjectLibraryRootFacade = ProjectLibraryRootFacade> = Readonly<{
  client: Facade['recordFiles'];
  watchRecordFile: Facade['watchRecordFile'];
}>;

/** A value that can change: the current value, and a listener called after each change. @public */
export type ProjectLibraryObservable<T> = Readonly<{
  get: () => T;
  subscribe: (listener: () => void) => () => void;
}>;

/**
 * The chat-record ports the chat store and the project runtime call. Each names the working copy that holds the chat
 * (project identity blueprint, audit row 24). @public
 */
export type ProjectLibraryChatPorts = Readonly<{
  getChat: (workingCopyId: WorkingCopyId, chatId: ChatName) => Promise<Chat | undefined>;
  // oxlint-disable-next-line eslint/max-params -- a chat's key is its working copy and its id (audit row 24); the field write adds the field and its value.
  patchChat: <K extends keyof Chat>(
    workingCopyId: WorkingCopyId,
    chatId: ChatName,
    key: K,
    value: Chat[K],
  ) => Promise<Chat | undefined>;
  adoptLegacyChatPlacement: (
    workingCopyId: WorkingCopyId,
    chatId: ChatId,
    accept: (hostId: AgentHostId) => Promise<boolean>,
  ) => Promise<AgentHostId | undefined>;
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
  getChatRecordsForResource: (
    workingCopyId: WorkingCopyId,
    options?: { includeDeleted?: boolean },
  ) => Promise<ChatRecord[]>;
  createNavigationRepairChat: (workingCopyId: WorkingCopyId, projectId: ProjectId) => Promise<CreatedChat>;
}>;

/** The root file facade as the library reads it: its value now, and its changes (A4b). @public */
export type ProjectLibraryRootFiles<Facade extends ProjectLibraryRootFacade = ProjectLibraryRootFacade> =
  ProjectLibraryObservable<Facade>;

/** The route's answer about one project's access (`getProjectRouteAccess`). @public */
export type ProjectRouteAccess = Exclude<AccessAnswer, Readonly<{ status: 'error' }>>;

/** What React reads from the library. Each field keeps its identity until what it reads changes. @public */
export type ProjectLibrarySnapshot = Readonly<{
  /** The project-manager worker failed to start. */
  error: Error | undefined;
  /** The project-manager worker is not created yet. */
  isLoading: boolean;
  /** The workspace connection, as `selectWorkspaceConnectionState` reads it. */
  workspaceConnection: WorkspaceConnectionState;
  /** The rows this tab holds: waiting, replaying or failed (DF11). */
  recoveries: readonly PendingProjectRecovery[];
  /**
   * Permanent deletes a replay cancelled because no other copy holds the id (FW3, "cancel and say so"), until the
   * person dismisses them. A delete the person is waiting on is told to its caller instead.
   */
  cancelledDeletes: readonly SoleCopyCancellation[];
  /** Moves whenever a project moves in or out of the Trash (`libraryChanged`). */
  revision: number;
  /** The manifest watch's last error; absent when healthy. */
  discoveryObservationError: string | undefined;
  /** The chat-metadata watch's last error; absent when healthy. */
  metadataObservationError: string | undefined;
  /** Each project's chat-metadata watch error. */
  metadataObservationErrors: ReadonlyMap<string, string>;
}>;

/** What `libraryChanged` carries. @public */
export type LibraryChanged = Readonly<{ type: 'libraryChanged'; revision: number }>;

/** The project-manager actor's ref, which `useProject` waits on for the worker. @public */
export type ProjectManagerRef = Actor<typeof projectManagerMachine>;

/** The workspace-connection actor's ref. @public */
export type WorkspaceConnectionRef = Actor<typeof workspaceConnectionMachine>;

/** A mutation of one project, admitted by the recovery gate (rule 4) and accounted for until it settles. @public */
export type LibraryMutation<ObjectStore extends ProjectLibraryWorker = ProjectLibraryWorker> = Readonly<{
  /** The mutation wrote its journal row: the row is held, and quarantined, until it settles. */
  journaled: (operation: PendingProjectOperation) => void;
  /**
   * Commit the journaled operation; the row settles recovered, cancelled (FW3: a permanent delete that removed nothing
   * because no other copy holds the id), or failed with its reason (and the error is thrown).
   */
  apply: (operation: PendingProjectOperation, worker?: ObjectStore) => Promise<CommitOutcome>;
  /** The mutation wrote no row. */
  abandon: () => void;
}>;

const isLoadingOf = (snapshot: SnapshotFrom<typeof projectManagerMachine>): boolean =>
  snapshot.matches('initializing') || snapshot.matches('creatingWorker');

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The library's worker-start failure. @public */
export const selectLibraryError = (snapshot: ProjectLibrarySnapshot): Error | undefined => snapshot.error;

/** Whether the library's worker is still starting. @public */
export const selectLibraryIsLoading = (snapshot: ProjectLibrarySnapshot): boolean => snapshot.isLoading;

/** The workspace connection's state. @public */
export const selectLibraryWorkspaceConnection = (snapshot: ProjectLibrarySnapshot): WorkspaceConnectionState =>
  snapshot.workspaceConnection;

/** The rows this tab holds. @public */
/**
 * A route's keys, or `undefined` for a key that names no working copy here (W7): a minted key whose row is gone or was
 * never read, which route access answers as a missing copy rather than a parse failure.
 */
const resolveRouteKeysOrUnknown = async (
  routeKey: string,
): Promise<Awaited<ReturnType<typeof resolveRouteKeys>> | undefined> => {
  try {
    return await resolveRouteKeys(routeKey);
  } catch (error) {
    if (isUnknownWorkingCopy(error)) {
      return undefined;
    }
    throw error;
  }
};

/** The permanent deletes a replay cancelled, until the person dismisses them (FW3). @public */
export const selectLibraryCancelledDeletes = (snapshot: ProjectLibrarySnapshot): readonly SoleCopyCancellation[] =>
  snapshot.cancelledDeletes;

export const selectLibraryRecoveries = (snapshot: ProjectLibrarySnapshot): readonly PendingProjectRecovery[] =>
  snapshot.recoveries;

/** The library's revision, which moves on every `libraryChanged`. @public */
export const selectLibraryRevision = (snapshot: ProjectLibrarySnapshot): number => snapshot.revision;

/** The manifest watch's error. @public */
export const selectDiscoveryObservationError = (snapshot: ProjectLibrarySnapshot): string | undefined =>
  snapshot.discoveryObservationError;

/** The chat-metadata watch's error. @public */
export const selectMetadataObservationError = (snapshot: ProjectLibrarySnapshot): string | undefined =>
  snapshot.metadataObservationError;

/** Each project's chat-metadata watch error. @public */
export const selectMetadataObservationErrors = (snapshot: ProjectLibrarySnapshot): ReadonlyMap<string, string> =>
  snapshot.metadataObservationErrors;

/** Settles with the actor's first snapshot that satisfies `predicate`, the current one included. */
const until = async <Ref extends AnyActorRef>(
  actor: Ref,
  predicate: (snapshot: SnapshotFrom<Ref>) => boolean,
  signal?: AbortSignal,
): Promise<SnapshotFrom<Ref>> => {
  signal?.throwIfAborted();
  const current = actor.getSnapshot() as SnapshotFrom<Ref>;
  if (predicate(current)) {
    return current;
  }
  return new Promise((resolve, reject) => {
    /* With a signal, its abort stops the wait: the subscription goes and the wait rejects with the signal's reason. */
    const aborted = (): void => {
      subscription.unsubscribe();
      reject(asError(signal!.reason));
    };
    const subscription = actor.subscribe((snapshot: SnapshotFrom<Ref>) => {
      if (predicate(snapshot)) {
        subscription.unsubscribe();
        signal?.removeEventListener('abort', aborted);
        resolve(snapshot);
      }
    });
    signal?.addEventListener('abort', aborted, { once: true });
  });
};

/**
 * The names a local database open fails with when it cannot be opened at all, as opposed to a read that failed once
 * (desktop resilient startup blueprint B5, B31): a newer version, an upgrade another tab blocks, the open deadline,
 * and a damaged or unreadable backing store. A transaction on a closing connection (`InvalidStateError`) is a read
 * that failed once, not a database that cannot open.
 */
const localDatabaseUnavailableNames = new Set([
  'VersionError',
  'StorageUpgradeBlockedError',
  'DatabaseOpenTimeoutError',
  'UnknownError',
]);

/** Whether `error` says a local database cannot be opened. */
const isLocalDatabaseUnavailable = (error: unknown): boolean =>
  error instanceof Error && localDatabaseUnavailableNames.has(error.name);

/**
 * A mutation refused because the library's database cannot be opened: creating, trashing or moving a project writes
 * a journal row, so it waits until the database is back (desktop resilient startup blueprint D1, R7).
 *
 * @public
 */
export class LocalDatabaseUnavailableError extends Error {
  public override readonly name = 'LocalDatabaseUnavailableError';

  public constructor(cause: unknown) {
    super(
      "Tau's local database is unavailable, so projects can't be created or changed until it is reset or Tau is updated. Your files are safe.",
      { cause },
    );
  }
}

/** A rejection as an `Error`: a thrown non-error travels as its cause. */
const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error), { cause: error });

/**
 * The project library.
 *
 * @public
 */
export class ProjectLibrary<
  ObjectStore extends ProjectLibraryWorker = ProjectLibraryWorker,
  Facade extends ProjectLibraryRootFacade = ProjectLibraryRootFacade,
  Projection = unknown,
> {
  /** The browser `QueryClient`, the only writer of the project listing in the cache (D9). */
  public readonly queryClient: QueryClient;
  /** The project-manager actor: the object-store worker (row L3). */
  public readonly projectManager: ProjectManagerRef;
  /** The workspace-connection actor (row L6). */
  public readonly workspaceConnection: WorkspaceConnectionRef;
  /** The discovery passes, their epoch and the two filesystem observations (rows L1, L2, L5). */
  public readonly discovery: LibraryDiscoveryActor;
  /** The journal, its replay loop and the mutation gate (row L5). */
  public readonly recovery: LibraryRecoveryActor;
  /** Route access (row L8). */
  public readonly access: LibraryAccessActor;
  /** The root file facade's record client and watch; `undefined` until the first one. */
  public readonly files: ProjectLibraryObservable<ProjectLibraryFiles<Facade> | undefined>;
  /** The project commands (A4a): create, duplicate, delete, restore, adopt, repair and rename. */
  public readonly commands: ProjectCommands<ObjectStore, Projection>;
  /** The workspace commands (A4b, row L6): connect, retry, choose a directory, repair bindings. */
  public readonly workspaceCommands: WorkspaceCommands;
  /**
   * The project listing's query (D9): the one key and the one function that write it. Every reader of `['projects']`
   * queries with these, so the library is the listing's only writer.
   */
  public readonly listingQuery: Readonly<{
    queryKey: readonly ['projects'];
    queryFn: (context: Readonly<{ signal: AbortSignal }>) => Promise<ProjectListing>;
  }>;

  readonly #services: ProjectLibraryServices<ObjectStore, Facade, Projection>;
  readonly #rootFiles: () => ProjectLibraryRootFiles<Facade> | undefined;
  /** The root facade's current value, once the library follows it. */
  #fileManager: Facade | undefined;
  #unfollowRootFiles: (() => void) | undefined;
  #stopped = false;
  /** Aborted when the library stops, ending a wait that would otherwise outlive it (W9 review). */
  readonly #lifetime = new AbortController();
  readonly #bound = Promise.withResolvers<void>();
  /** Counts record replacements, so a read can tell the records it ran on were replaced while it ran. */
  #replacements = 0;
  /** The chat store and its read owner over the facade's record client. */
  #records: LibraryRecords<ChatStorage> | undefined;
  readonly #changed = new Topic<void>({ name: 'project-library' });
  readonly #filesChanged = new Topic<void>({ name: 'project-library-files' });
  readonly #bindingChanged = new Topic<void>({ name: 'project-library-binding' });
  readonly #invalidateRequested = new Topic<void>({ name: 'project-library-invalidate' });
  readonly #libraryChanged = new Topic<LibraryChanged>({ name: 'project-library-changed' });
  #snapshot: ProjectLibrarySnapshot;
  #started = false;
  #recoveryStarted = false;
  readonly #subscriptions: Array<() => void> = [];
  /** Request ids for the machines' questions; they count from 0 in each life of the tab. */
  #requests = 0;
  /** Counts `refreshListingRows` calls, so only the latest one publishes the listing it built. */
  #listingPublications = 0;
  /** What each scan read, by its pass's epoch, until that pass plans its writes. */
  readonly #scans = new Map<number, DiscoveryScan>();
  /*
   * The errors the machines carry only as messages (MC-R5 keeps them out of context): the last discovery port failure
   * with its pass's epoch, each discard's and the last journal read's, so a caller rejects with the error itself, as
   * today's direct calls did.
   */
  #passError: Readonly<{ epoch: number; error: Error }> | undefined;
  readonly #discardErrors = new Map<string, Error>();
  #journalError: Error | undefined;
  /**
   * The operations behind the journal rows, by id: host data the replay port reads, never machine context (MC-R5).
   * `fresh` while no attempt has consumed its bytes; a later attempt reads the journal again, as a retry does today.
   */
  readonly #operations = new Map<string, Readonly<{ operation: PendingProjectOperation; fresh: boolean }>>();
  /** The bootstrap pass in flight or run; dropped when it fails, so the next caller runs it again (A3a choice 4). */
  #bootstrap: Promise<void> | undefined;
  #bootstrapped = false;

  public constructor({
    services,
    queryClient,
    sessions,
    chatSessions,
    rootFiles,
    workspaceTelemetry,
    ...options
  }: ProjectLibraryOptions<ObjectStore, Facade, Projection>) {
    this.#services = services;
    this.queryClient = queryClient;
    this.#rootFiles = rootFiles ?? (() => undefined);
    this.projectManager = createActor(projectManagerMachine, {
      ...options,
      input: {
        startObjectStore: services.startObjectStore,
        reportFault: services.reportFault,
        reportWorkerFailed: services.reportWorkerFailed,
      },
    });
    const connection: WorkspaceConnectionServices = {
      registerWorkspace: async (selection, signal) => this.#registerWorkspace(selection, signal),
      mountWorkspace: async (_workspace, selection, signal) => this.#mountWorkspace(selection, signal),
      prepareWorkspaceCatalog: async (workspace, signal) => this.#prepareWorkspaceCatalog(workspace, signal),
      reportFault: services.reportFault,
    };
    this.workspaceConnection = createActor(workspaceConnectionMachine, { ...options, input: connection });
    const host = {
      queryClient,
      fileManager: () => this.#fileManager,
      records: () => this.#records,
      subscribeBinding: (listener: () => void) => this.#bindingChanged.subscribe(listener),
      subscribeInvalidate: (listener: () => void) => this.#invalidateRequested.subscribe(listener),
      passSettled: async () => this.#passSettled(),
      publishMetadataHealth: (routeKey: string, error: string | undefined) => {
        const previous = this.#snapshot.metadataObservationErrors;
        if (previous.get(routeKey) === error) {
          return;
        }
        const next = new Map(previous);
        if (error === undefined) {
          next.delete(routeKey);
        } else {
          next.set(routeKey, error);
        }
        this.#publish({ ...this.#snapshot, metadataObservationErrors: next });
      },
      clearMetadataHealth: () => {
        if (this.#snapshot.metadataObservationErrors.size > 0) {
          this.#publish({ ...this.#snapshot, metadataObservationErrors: new Map() });
        }
      },
    };
    this.discovery = createLibraryDiscovery({
      ...options,
      ports: {
        scan: async ({ epoch }) =>
          this.#keepPassError(epoch, async () => {
            const fileManager = await this.#facade();
            const scan = await scanDiscovery(fileManager, () => this.#recoveries());
            for (const earlier of this.#scans.keys()) {
              if (earlier < epoch) {
                this.#scans.delete(earlier);
              }
            }
            this.#scans.set(epoch, scan);
            this.#syncWriteStop();
            return scan.result;
          }),
        plan: async ({ epoch, result }) =>
          this.#keepPassError(epoch, async () => {
            const scan = this.#scans.get(epoch);
            this.#scans.delete(epoch);
            const fileManager = await this.#facade();
            const planned = await planDiscovery(
              {
                result,
                rows: scan?.rows ?? [],
                quarantinedLocators: scan?.quarantinedLocators ?? new Map(),
              },
              {
                readiedWorker: async () => this.getReadiedWorker(),
                /* Each id's places are read under its lock, so a pass never judges a copy mid-write (FW3). */
                probe: async (projectId, locators) =>
                  fileManager.client.probeProjectDirectories({ projectId, locators }),
                readEvidence: async (projectId, locator) =>
                  readLocatorEvidence(fileManager.scopedStorage, projectId, locator),
                journaled: () => [...this.#operations.values()].map(({ operation }) => operation),
              },
            );
            this.#syncWriteStop();
            return planned;
          }),
        apply: async ({ epoch, writes }) =>
          this.#keepPassError(epoch, async () => {
            const fileManager = await this.#facade();
            return applyDiscovery(fileManager, async () => this.getReadiedWorker(), {
              writes,
              stopped: () => {
                this.#syncWriteStop();
                return services.buildSkew.isSuperseded();
              },
              releaseIntent: (key) => {
                this.#releaseKeyed(key);
              },
            });
          }),
        discoveryObservation: createDiscoveryObservation(host),
        metadataObservation: createMetadataObservation(host),
      },
    });
    this.recovery = createLibraryRecovery({
      ...options,
      ports: {
        readJournal: async () => {
          let operations: PendingProjectOperation[];
          try {
            const worker = await this.getReadiedWorker();
            operations = await worker.getPendingProjectOperations();
            this.#journalError = undefined;
          } catch (error) {
            this.#journalError = asError(error);
            throw error;
          }
          for (const operation of operations) {
            if (!this.#operations.has(operation.operationId)) {
              this.#operations.set(operation.operationId, { operation, fresh: true });
            }
          }
          return operations.map((operation) => recoveryRowOf(operation));
        },
        replay: async ({ operationId }) => this.#replay(operationId),
        checkWorkspaces: async ({ rows }) => presentWorkspaceRows(rows),
        discard: async ({ operationId }) => {
          const worker = await this.getReadiedWorker();
          // `completePendingProjectOperation` is a plain journal-row delete, which is exactly what discarding needs.
          try {
            await worker.completePendingProjectOperation(operationId);
          } catch (error) {
            this.#discardErrors.set(operationId, asError(error));
            throw error;
          }
          this.#operations.delete(operationId);
        },
      },
    });
    this.access = createLibraryAccess({
      ...options,
      ports: {
        verifyProjectRoute: async ({ routeKey }) => {
          const fileManager = await this.#facade();
          const keys = await resolveRouteKeysOrUnknown(routeKey);
          /* A key no row holds here is a copy missing on this device: the pass that follows classifies it. */
          if (keys === undefined) {
            return { status: 'discovery-required' };
          }
          const verification = await fileManager.client.verifyProjectRoute(keys);
          /* `id` is the row's key, as a listing's and a pass's view of the route name it (W7). */
          return verification.status === 'verified'
            ? { status: 'verified', project: { ...verification.project.manifest, id: keys.routeId } }
            : { status: verification.status };
        },
        ensureProjectLibraryState: async ({ routeKey }) => {
          const [fileManager, worker] = await Promise.all([this.#facade(), this.getReadiedWorker()]);
          return ensureProjectLibraryState(fileManager.recordFiles, worker, routeKey);
        },
        discoveryPass: async ({ routeKey, signal }) => {
          const pass = await this.#requestPass({ reuse: true, signal });
          return { ...pass, result: await routeDiscoveryView(pass.result, routeKey) };
        },
        getProjectFileSystemConfig: async ({ routeKey, discovery }) => classifyMissingProject(routeKey, discovery),
        beginAccessSpan: () => readLocalProjectOpenPerformance()?.begin('access.check'),
      },
    });
    this.#relay();
    this.#snapshot = {
      error: this.projectManager.getSnapshot().context.error,
      isLoading: isLoadingOf(this.projectManager.getSnapshot()),
      workspaceConnection: selectWorkspaceConnectionState(this.workspaceConnection.getSnapshot()),
      recoveries: [],
      cancelledDeletes: [],
      revision: 0,
      discoveryObservationError: undefined,
      metadataObservationError: undefined,
      metadataObservationErrors: new Map(),
    };
    this.projectManager.subscribe((snapshot) => {
      const { error } = snapshot.context;
      const isLoading = isLoadingOf(snapshot);
      if (error !== this.#snapshot.error || isLoading !== this.#snapshot.isLoading) {
        this.#publish({ ...this.#snapshot, error, isLoading });
      }
    });
    /* A start re-delivers the initial snapshot; only a new snapshot is a change. */
    let connectionSnapshot = this.workspaceConnection.getSnapshot();
    this.workspaceConnection.subscribe((snapshot) => {
      if (snapshot === connectionSnapshot) {
        return;
      }
      connectionSnapshot = snapshot;
      this.#publish({ ...this.#snapshot, workspaceConnection: selectWorkspaceConnectionState(snapshot) });
    });
    this.discovery.subscribe((snapshot) => {
      const { discovery: discoveryError, metadata: metadataError } = snapshot.context.observationErrors;
      if (
        discoveryError !== this.#snapshot.discoveryObservationError ||
        metadataError !== this.#snapshot.metadataObservationError
      ) {
        this.#publish({
          ...this.#snapshot,
          discoveryObservationError: discoveryError,
          metadataObservationError: metadataError,
        });
      }
    });
    this.files = {
      get: () => {
        this.followRootFiles();
        const fileManager = this.#fileManager;
        return fileManager === undefined
          ? undefined
          : { client: fileManager.recordFiles, watchRecordFile: fileManager.watchRecordFile };
      },
      subscribe: (listener) => this.#filesChanged.subscribe(listener),
    };
    this.commands = new ProjectCommands<ObjectStore, Projection>({
      services,
      facade: async () => this.#facade(),
      chatStore: () => this.chatStore,
      readChats: async (operation, projectId, readOptions) => this.readChats(operation, projectId, readOptions),
      readiedWorker: async () => this.getReadiedWorker(),
      whenDiscoveryReady: async () => this.whenDiscoveryReady(),
      whenReplaysDrained: async () => this.whenReplaysDrained(),
      discover: async (discoverOptions) => {
        const { result } = await this.discover(discoverOptions);
        return result;
      },
      beginMutation: async (projectId, mutationOptions) => this.beginMutation(projectId, mutationOptions),
      replayForPerson: async (operation) => this.replayForPerson(operation),
      invalidateProjectListing: async () => this.invalidateProjectListing(),
      invalidateListing: () => {
        this.invalidateListing();
      },
      refreshListingRows: async () => this.refreshListingRows(),
      noteLibraryChanged: () => {
        this.noteLibraryChanged();
      },
      sessions: () => sessions?.(),
      chatSessions: () => chatSessions?.(),
      invalidateProject: (projectId) => {
        this.invalidateProject(projectId);
      },
      forgetProject: (projectId) => {
        this.forgetProject(projectId);
      },
      failedDeletes: () => this.#failedDeletes(),
      releaseCopyState: async (key) => {
        const [fileManager, worker] = await Promise.all([this.#facade(), this.getReadiedWorker()]);
        await releaseWorkingCopyState(
          {
            fileManager,
            worker,
            queryClient: this.queryClient,
            releaseIntent: (released) => {
              this.#releaseKeyed(released);
            },
          },
          key,
        );
      },
    });
    this.workspaceCommands = new WorkspaceCommands({
      workspaceConnection: this.workspaceConnection,
      facade: async () => this.#facade(),
      readiedWorker: async () => this.getReadiedWorker(),
      whenDiscoveryReady: async () => this.whenDiscoveryReady(),
      discover: async () => {
        const { result } = await this.discover();
        return result;
      },
      prepareCurrentWorkspaceCatalog: async (selected, signal) => this.prepareCurrentWorkspaceCatalog(selected, signal),
      invalidateListing: () => {
        this.invalidateListing();
      },
      invalidateProject: (projectId) => {
        this.invalidateProject(projectId);
      },
      failedDeletes: () => this.#failedDeletes(),
      telemetry: workspaceTelemetry,
    });
    this.listingQuery = {
      queryKey: ['projects'],
      queryFn: async ({ signal }) => {
        const listing = await this.getProjectListing({ includeDeleted: true });
        signal.throwIfAborted();
        return listing;
      },
    };
    this.followRootFiles();
  }

  /**
   * Start the actors and the worker (row L3). The runtime's `projectLibrary` child calls it once, after hydration; a
   * second call does nothing. The journal is read when something first needs it, as today.
   */
  public start(): void {
    if (this.#started) {
      return;
    }
    this.#started = true;
    this.followRootFiles();
    this.#services.clearLegacyListing();
    this.projectManager.start();
    this.workspaceConnection.start();
    this.access.start();
    this.discovery.start();
    this.projectManager.send({ type: 'initialize' });
    /* DF20: a newer build stops durable writes. The skew notice tells when it starts and ends; a port also reads the
     * flag at each gate, as today's pass did, since the flag can be set before any notice. */
    const { buildSkew } = this.#services;
    if (buildSkew.isSuperseded()) {
      this.discovery.send({ type: 'writeStopBegan' });
    }
    this.#subscriptions.push(
      buildSkew.subscribe(() => {
        this.discovery.send({ type: buildSkew.isSuperseded() ? 'writeStopBegan' : 'writeStopEnded' });
      }),
      subscribeProjectRootConfigurationChanges(async () => this.#rootsChanged()),
    );
  }

  /** Stop the actors; the worker is terminated by the project-manager machine's exit. */
  public stop(): void {
    for (const unsubscribe of this.#subscriptions.splice(0)) {
      unsubscribe();
    }
    this.#stopped = true;
    this.#lifetime.abort();
    this.#unfollowRootFiles?.();
    this.#unfollowRootFiles = undefined;
    this.access.stop();
    this.recovery.stop();
    this.discovery.stop();
    this.projectManager.stop();
    this.workspaceConnection.stop();
    /* `stop()` runs no `exit`: release the worker the stopped actor's context still holds, as the file-manager host
     * does for its actors. */
    const { worker } = this.projectManager.getSnapshot().context;
    worker?.terminate();
  }

  /** Subscribe to the snapshot. @returns The unsubscribe. */
  public readonly subscribe = (listener: () => void): (() => void) => this.#changed.subscribe(listener);

  /** The snapshot React reads, stable until it changes. */
  public readonly getSnapshot = (): ProjectLibrarySnapshot => this.#snapshot;

  /**
   * The person has read a cancelled delete's notice (FW3).
   *
   * @param operationId - The cancelled delete's operation.
   */
  public readonly dismissCancelledDelete = (operationId: JournaledOperationId): void => {
    const cancelledDeletes = this.#snapshot.cancelledDeletes.filter((known) => known.operationId !== operationId);
    if (cancelledDeletes.length !== this.#snapshot.cancelledDeletes.length) {
      this.#publish({ ...this.#snapshot, cancelledDeletes });
    }
  };

  /** Listen for `libraryChanged{revision}`: a project moved in or out of the Trash. @returns The unsubscribe. */
  public readonly onLibraryChanged = (listener: (event: LibraryChanged) => void): (() => void) =>
    this.#libraryChanged.subscribe(listener);

  /**
   * Follow the root file facade, once the runtime has built it: adopt its value now and each one it publishes. The
   * runtime calls it as soon as the facade exists, so a chat store built before it gets its record client with no
   * port called and no provider mounted; the constructor, `start` and each port that needs it call it too. A second
   * call, or one after `stop`, does nothing.
   */
  public readonly followRootFiles = (): void => {
    /* A stopped library follows nothing again: a late port call must not leave a subscription nothing removes. */
    if (this.#stopped || this.#unfollowRootFiles !== undefined) {
      return;
    }
    const rootFiles = this.#rootFiles();
    if (rootFiles === undefined) {
      return;
    }
    this.#unfollowRootFiles = rootFiles.subscribe(() => {
      this.#adopt(rootFiles.get());
    });
    this.#adopt(rootFiles.get());
  };

  /** The chat store over the facade's current record client; `undefined` before the runtime built the facade. */
  public get chatStore(): ChatStorage | undefined {
    this.followRootFiles();
    return this.#records?.chatStore;
  }

  /** The worker once the project-manager actor is ready; refuses when it failed to start. */
  public readonly getReadiedWorker = async (): Promise<ObjectStore> => this.#readiedWorker('Project manager worker');

  /* ---------------------------------------------------------------------------------------------------------------- */
  /* Chat-record ports (R1-F2), over the chat store and the metadata observation's read owner. */

  /**
   * A chat-record read that waits for the metadata observation. A read its provider's release failed is asked again of
   * the records that serve next, unless `retry` is `false`: the provider's own reads end with it. A read of one
   * working copy's chats waits for that copy's metadata observation, a mounted reader's watch (FW6).
   */
  public readonly readChats = async <Value>(
    operation: (source: ChatStorage) => Promise<Value>,
    workingCopyId?: WorkingCopyId,
    { retry = true }: Readonly<{ retry?: boolean }> = {},
  ): Promise<Value> => {
    if (!retry) {
      // Admitted now, on the records that serve now: a replacement that follows does not ask it again.
      return (this.#records ?? (await this.#currentRecords())).readOwner.read(operation, workingCopyId);
    }
    return this.#read(async ({ readOwner }) => readOwner.read(operation, workingCopyId));
  };

  public readonly getChat: ProjectLibraryChatPorts['getChat'] = async (workingCopyId, chatId) =>
    this.readChats(async (source) => source.getChat(workingCopyId, chatId), workingCopyId);

  public readonly getChatRecordsForResource: ProjectLibraryChatPorts['getChatRecordsForResource'] = async (
    workingCopyId,
    options,
  ) => this.readChats(async (source) => source.getChatRecordsForResource(workingCopyId, options), workingCopyId);

  // oxlint-disable-next-line eslint/max-params -- a chat's key is its working copy and its id (audit row 24); the field write adds the field and its value.
  public readonly patchChat: ProjectLibraryChatPorts['patchChat'] = async (workingCopyId, chatId, key, value) => {
    const { chatStore } = await this.#currentRecords();
    const result = await chatStore.patchChat(workingCopyId, chatId, key, value);
    if (result) {
      this.invalidateChatQueries(workingCopyId, chatId);
    }
    return result;
  };

  public readonly adoptLegacyChatPlacement: ProjectLibraryChatPorts['adoptLegacyChatPlacement'] = async (
    workingCopyId,
    chatId,
    accept,
  ) => {
    const { chatStore } = await this.#currentRecords();
    return chatStore.adoptLegacyChatPlacement?.(workingCopyId, chatId, accept);
  };

  public readonly touchChatRecency: ProjectLibraryChatPorts['touchChatRecency'] = async (
    workingCopyId,
    chatId,
    requestedAt,
  ) => {
    const { chatStore } = await this.#currentRecords();
    const result = await chatStore.touchChatRecency(workingCopyId, chatId, requestedAt);
    if (!result) {
      return undefined;
    }
    this.invalidateChatQueries(workingCopyId, chatId);
    /* The library row of the copy that holds the chat (audit row 14). */
    await this.touchProject(workingCopyId, getChatRecencyAt(result));
    /* Only the project's library row moved: nothing on disk changed under the listing, so no epoch moves. */
    void this.refreshListingRows();
    return result;
  };

  public readonly consumeChatStartupRequest: ProjectLibraryChatPorts['consumeChatStartupRequest'] = async (
    workingCopyId,
    chatId,
    requestId,
  ) => {
    const { chatStore } = await this.#currentRecords();
    return chatStore.consumeChatStartupRequest(workingCopyId, chatId, requestId);
  };

  public readonly commitCancelledDraftRestore: ProjectLibraryChatPorts['commitCancelledDraftRestore'] = async (
    workingCopyId,
    chatId,
    input,
  ) => {
    const { chatStore } = await this.#currentRecords();
    return chatStore.commitCancelledDraftRestore(workingCopyId, chatId, input);
  };

  public readonly createNavigationRepairChat: ProjectLibraryChatPorts['createNavigationRepairChat'] = async (
    workingCopyId,
    projectId,
  ) => {
    const { chatStore } = await this.#currentRecords();
    return chatStore.createNavigationRepairChat(workingCopyId, projectId);
  };

  /** A chat of one working copy changed: refetch its queries and the listings that show it. */
  public readonly invalidateChatQueries = (routeKey: WorkingCopyId, chatId: ChatName): void => {
    void this.queryClient.invalidateQueries({ queryKey: ['chats', routeKey] });
    void this.queryClient.invalidateQueries({ queryKey: ['all-chats'] });
    void this.queryClient.invalidateQueries({ queryKey: ['chat', chatId] });
  };

  /**
   * A fetch projected chats into one working copy: its listings are refetched once, whatever ids it names, since a chat
   * stored under an id the chat id kind refuses is listed but never named, then each named chat's own queries.
   */
  public readonly invalidateProjectedChats = (routeKey: WorkingCopyId, chatIds: readonly ChatId[]): void => {
    void this.queryClient.invalidateQueries({ queryKey: ['chats', routeKey] });
    void this.queryClient.invalidateQueries({ queryKey: ['all-chats'] });
    for (const chatId of chatIds) {
      void this.queryClient.invalidateQueries({ queryKey: ['chat', chatId] });
    }
  };

  /* ---------------------------------------------------------------------------------------------------------------- */
  /* Projects. */

  /** Mark a working copy active, once the bootstrap pass has run: its own library row (audit row 14). */
  public readonly touchProject = async (
    workingCopyId: WorkingCopyId,
    activityAt?: number,
  ): Promise<ProjectLibraryState | undefined> => {
    await this.whenDiscoveryReady();
    const worker = await this.getReadiedWorker();
    return worker.touchProjectActivity(workingCopyId, activityAt);
  };

  /** A working copy's saved editor state (audit row 13), through the worker once it is ready (A6a's port). */
  public readonly getEditorState = async (workingCopyId: WorkingCopyId): Promise<EditorState | undefined> => {
    const worker = await this.#readiedWorker('Project manager worker');
    return worker.getEditorState(workingCopyId);
  };

  /** Save a project's editor state, through the worker once it is ready. */
  public readonly updateEditorState = async (editorState: EditorStateInput): Promise<unknown> => {
    const worker = await this.#readiedWorker('Project manager worker');
    return worker.updateEditorState(editorState);
  };

  /** One project's own queries changed: its row is read again where it is shown. */
  public readonly invalidateProject = (routeKey: WorkingCopyId): void => {
    void this.queryClient.invalidateQueries({ queryKey: ['project', routeKey] });
  };

  /** A project is gone for good: its own queries are dropped. */
  public readonly forgetProject = (routeKey: WorkingCopyId): void => {
    this.queryClient.removeQueries({ queryKey: ['project', routeKey] });
  };

  /**
   * Keep a new chat's device-relative placement in this device's placements record for its project (XD2), through the
   * root file facade.
   */
  public readonly rememberChatPlacement = async (
    placement: Readonly<{ routeKey: WorkingCopyId; chatId: ChatId; execution?: CadAgentExecution }>,
  ): Promise<void> => {
    const fileManager = await this.#facade();
    /* The placements record is filed under the copy's route key: its path, not a field, carries the key. */
    await rememberChatPlacement(fileManager.recordFiles, placement);
  };

  /** The project listing changed. */
  public readonly invalidateProjectListing = async (): Promise<unknown> =>
    this.queryClient.invalidateQueries({ queryKey: ['projects'] });

  /** A project's chat listing changed. */
  public readonly invalidateChatListing = async (routeKey: WorkingCopyId): Promise<unknown> =>
    this.queryClient.invalidateQueries({ queryKey: ['chats', routeKey] });

  /**
   * A library row moved and nothing on disk did (a project went in or out of the Trash, its activity moved): the
   * listing is enriched again from the current pass and written while that pass's epoch is still current, as a
   * workspace catalog is published (fast-path blueprint FW1). No epoch moves and no scan runs. With no current pass, one
   * is owed already, and the listing is refetched to take it; so is one whose rows could not be read. It never rejects.
   */
  public readonly refreshListingRows = async (): Promise<void> => {
    this.#listingPublications += 1;
    const publication = this.#listingPublications;
    const { snapshot } = this.discovery.getSnapshot().context;
    if (snapshot === undefined || !selectEpochCurrent(this.discovery.getSnapshot(), snapshot.epoch)) {
      await this.invalidateProjectListing();
      return;
    }
    let listing: ProjectListing;
    try {
      listing = await this.#buildListing(snapshot.result);
    } catch {
      /* The listing query reads the rows again, and reports a failure where the listing is shown. */
      await this.invalidateProjectListing();
      return;
    }
    /* A later call read the rows after this one did: its listing is the newer, whichever finishes first. */
    if (publication === this.#listingPublications && selectEpochCurrent(this.discovery.getSnapshot(), snapshot.epoch)) {
      this.queryClient.setQueryData(['projects'], listing);
    }
  };

  /** Storage changed under the listing: the epoch moves, the last listing is dropped and the listing refetches. */
  public readonly invalidateListing = (): void => {
    this.discovery.send({ type: 'invalidated' });
    void this.queryClient.invalidateQueries({ queryKey: ['projects'] });
  };

  /** A project moved in or out of the Trash: `libraryChanged{revision}`, so a resolved route asks again. */
  public readonly noteLibraryChanged = (): void => {
    const revision = this.#snapshot.revision + 1;
    this.#publish({ ...this.#snapshot, revision });
    this.#libraryChanged.emit({ type: 'libraryChanged', revision });
  };

  /** Ask the filesystem observations to read again: one project's chat metadata, or every watch. */
  public readonly refreshObservations = (resourceId?: WorkingCopyId): void => {
    this.discovery.send(
      resourceId === undefined ? { type: 'refreshObservations' } : { type: 'refreshObservations', resourceId },
    );
  };

  /**
   * The bootstrap pass has run: the journal is read and one pass with its rows quarantined has settled, so the replay
   * loop may start (discovery before replay, as today). A failure rejects, and the next caller runs it again.
   */
  public readonly whenDiscoveryReady = async (): Promise<void> => this.#ensureBootstrap();

  /** The replay loop has nothing it may replay now (today's wait for the bootstrap loop). */
  public readonly whenReplaysDrained = async (): Promise<void> => {
    if (!this.#recoveryStarted) {
      return;
    }
    await until(
      this.recovery,
      (snapshot) => !snapshot.matches('ready') || snapshot.matches({ ready: { loop: 'idle' } }),
    );
  };

  /**
   * A pass's listing: the one current pass's when no pass is owed, otherwise a new one or the one in flight.
   *
   * @param options - `reuse` accepts the last listing while its epoch is current.
   * @returns The listing and the epoch it was taken at.
   */
  public readonly discover = async (
    options?: Readonly<{ reuse?: boolean }>,
  ): Promise<Readonly<{ epoch: number; result: LibraryDiscoveryResult }>> =>
    this.#requestPass({ reuse: options?.reuse ?? false });

  /** The listing the library shows: a current pass, enriched, read again whenever the epoch moved under it. */
  public readonly getProjectListing = async (options?: { includeDeleted?: boolean }): Promise<ProjectListing> => {
    try {
      return await this.#getLibraryListing(options);
    } catch (error) {
      /* R7, B5: the library's database cannot be opened, so its journal and rows are out of reach; Home's projects
       * are on disk and list from discovery alone. Any other failure is the listing's own. */
      if (!this.#isLibraryUnavailable()) {
        throw error;
      }
      const listing = await this.#discoveryOnlyListing();
      return options?.includeDeleted
        ? listing
        : { ...listing, projects: listing.projects.filter((project) => project.library.deletedAt === undefined) };
    }
  };

  /**
   * The catalog a workspace connection publishes: a fresh pass after the one in flight, enriched, with counts for the
   * selected workspace. It replays a `workspace-unavailable` row whose workspace a check finds present (rule 6), and
   * publishes only while its pass's epoch is current (I7): a listing an invalidation overtook is dropped.
   *
   * @param selected - The workspace the counts are for.
   * @param signal - Aborts the preparation.
   * @returns The counts, and the publish.
   */
  public readonly prepareCurrentWorkspaceCatalog = async (
    selected?: Workspace,
    signal?: AbortSignal,
  ): Promise<PreparedWorkspaceCatalog> => {
    await this.#passSettled();
    signal?.throwIfAborted();
    await this.#retryRecoveries();
    const pass = await this.#requestPass({ reuse: false });
    const listing = await this.#buildListing(pass.result);
    signal?.throwIfAborted();
    // A node workspace is addressed by its absolute host path — the same
    // physical identity `resolveStorageRootKey` derives — where a webaccess
    // one is addressed by its retained-handle id.
    const isSelectedWorkspace = (locator: ProjectLocator): boolean => {
      if (selected === undefined) {
        return false;
      }
      return isNodeWorkspace(selected)
        ? locator.backend === 'node' && locator.path === selected.path
        : locator.backend === 'webaccess' && locator.workspaceId === selected.workspaceId;
    };
    const selectedProjects = listing.projects.filter(({ locator }) => isSelectedWorkspace(locator));
    const selectedConflicts = listing.conflicts.filter(({ locator }) => isSelectedWorkspace(locator));
    return {
      projectCount: selectedProjects.length,
      candidateCount: selectedProjects.length + selectedConflicts.length,
      conflictCount: selectedConflicts.length,
      publish: async () => {
        // The same task as the check (rule 1): a listing whose epoch moved is not the catalog any more.
        if (selectEpochCurrent(this.discovery.getSnapshot(), pass.epoch)) {
          this.queryClient.setQueryData(['projects'], listing);
        }
      },
    };
  };

  /**
   * Route access (row L8): asks `libraryAccess` with `accessAsked` and settles with its `accessAnswered`. Until A5b the
   * route awaits it through `getProjectRouteAccess`, which keeps its promise signature over that pair.
   *
   * @param routeKey - The project the route opens.
   * @returns The answer; a port that rejected rejects with its message.
   */
  public readonly routeAccess = async (routeKey: WorkingCopyId): Promise<ProjectRouteAccess> => {
    try {
      return await this.#libraryRouteAccess(routeKey);
    } catch (error) {
      /* R7, B5: with the library's database unopenable, a project the file service verifies still opens. */
      if (!this.#isLibraryUnavailable()) {
        throw error;
      }
      return this.#routeAccessWithoutLibrary(routeKey);
    }
  };

  /**
   * Begin a mutation of `projectId` (rule 4). A gated one waits while this tab holds a waiting or replaying row for the
   * project, or another admitted mutation of it; one on a fresh id cannot be held by any row and is not gated.
   *
   * @param projectId - The project the mutation journals a row for.
   * @param options - `gated: false` for a fresh id.
   * @returns The mutation, once admitted.
   */
  public readonly beginMutation = async (
    projectId: ProjectId,
    { gated }: Readonly<{ gated: boolean }>,
  ): Promise<LibraryMutation<ObjectStore>> => {
    this.#startRecovery();
    /* R7: a mutation writes a journal row, so it is refused, with the database message, while the library's
     * database cannot be opened. Wait only for the journal's first read; the gate below waits for rows. */
    const read = await until(this.recovery, (snapshot) => !snapshot.matches('loading'));
    if (read.matches('loadFailed') && this.#isLibraryUnavailable()) {
      throw new LocalDatabaseUnavailableError(this.#journalError);
    }
    const requestId = this.#nextRequestId('mutation');
    let journaled = false;
    if (gated) {
      await new Promise<void>((resolve, reject) => {
        const subscriptions = [
          this.recovery.on('mutationAdmitted', (event) => {
            if (event.requestId === requestId) {
              done();
              resolve();
            }
          }),
          // A gated caller asks after the journal was read; a read that fails meanwhile is its failure, not a hang.
          this.recovery.on('journalFailed', (event) => {
            done();
            this.recovery.send({ type: 'mutationAbandoned', requestId });
            reject(this.#journalError ?? new Error(event.message));
          }),
        ];
        const done = (): void => {
          for (const subscription of subscriptions) {
            subscription.unsubscribe();
          }
        };
        this.recovery.send({ type: 'mutationAsked', requestId, projectId });
      });
    }
    return {
      journaled: (operation) => {
        journaled = true;
        this.#startRecovery();
        // The mutation applies this copy itself; a later replay reads the journal again.
        this.#operations.set(operation.operationId, { operation, fresh: false });
        this.recovery.send({ type: 'mutationJournaled', requestId, row: recoveryRowOf(operation) });
      },
      apply: async (operation, worker) => {
        let outcome: ReplayOutcome = { status: 'recovered' };
        try {
          const committed = await this.#commit(operation, worker);
          if (committed.status === 'cancelled') {
            outcome = committed;
          }
          return committed;
        } catch (error) {
          outcome = replayOutcomeOf(error);
          throw error;
        } finally {
          // Settled either way: the journal holds a row that failed, and a replay reads it again from there.
          this.#operations.delete(operation.operationId);
          this.recovery.send({ type: 'mutationSettled', operationId: operation.operationId, outcome });
        }
      },
      abandon: () => {
        if (!journaled) {
          this.recovery.send({ type: 'mutationAbandoned', requestId });
        }
      },
    };
  };

  /**
   * The person's replay of one unfinished row (`createProject(id)` under its named lock): it runs once the loop has
   * nothing to replay, through the loop.
   *
   * @param operation - The row's operation, as the journal holds it now.
   * @returns Whether the row is still held (failed, or not replayed).
   */
  public readonly replayForPerson = async (operation: PendingProjectOperation): Promise<boolean> => {
    this.#startRecovery();
    this.#operations.set(operation.operationId, { operation, fresh: true });
    const requestId = this.#nextRequestId('replay');
    return new Promise<boolean>((resolve) => {
      const subscription = this.recovery.on('replaySettled', (event) => {
        if (event.requestId === requestId) {
          subscription.unsubscribe();
          // A replay the loop skipped leaves the person's copy unread: a later one reads the journal.
          this.#operations.delete(operation.operationId);
          resolve(event.held);
        }
      });
      this.recovery.send({ type: 'replayAsked', requestId, row: recoveryRowOf(operation) });
    });
  };

  /** The person drops a failed row (DF11): its journal row is deleted. */
  public readonly discardRecovery = async (operationId: JournaledOperationId): Promise<void> => {
    this.#startRecovery();
    const requestId = this.#nextRequestId('discard');
    const ok = await new Promise<boolean>((resolve) => {
      const subscription = this.recovery.on('discardSettled', (event) => {
        if (event.requestId === requestId) {
          subscription.unsubscribe();
          resolve(event.ok);
        }
      });
      this.recovery.send({ type: 'discardAsked', requestId, operationId });
    });
    const error = this.#discardErrors.get(operationId);
    this.#discardErrors.delete(operationId);
    if (!ok) {
      throw error ?? new Error(`The unfinished project operation could not be discarded: ${operationId}`);
    }
  };

  /* ---------------------------------------------------------------------------------------------------------------- */

  /**
   * Adopt the facade's value: a change of the record client builds the chat store and its read owner again, and a
   * change of what the observations read rebuilds them.
   */
  #adopt(fileManager: Facade): void {
    const previous = this.#fileManager;
    if (previous === fileManager) {
      return;
    }
    this.#fileManager = fileManager;
    this.#bound.resolve();
    const recordsChanged = previous?.recordFiles !== fileManager.recordFiles || this.#records === undefined;
    if (recordsChanged) {
      const chatStore = this.#services.createChatStore({
        client: fileManager.recordFiles,
        ...(fileManager.backgroundRecordFiles === undefined
          ? {}
          : { backgroundClient: fileManager.backgroundRecordFiles }),
        workingCopies: async () =>
          (this.queryClient.getQueryData<ProjectListing>(['projects'])?.projects ?? []).map((entry) => {
            const { id, projectId } = projectLibraryEntryToListItem(entry);
            return { workingCopyId: id, projectId };
          }),
      });
      this.#records = { chatStore, readOwner: createMetadataReadOwner(chatStore) };
      /* Reads the old records served are disposed with them: each is asked again of the new ones. */
      this.#replacements += 1;
    }
    const filesChanged =
      previous?.recordFiles !== fileManager.recordFiles || previous.watchRecordFile !== fileManager.watchRecordFile;
    if (filesChanged) {
      this.#filesChanged.emit();
    }
    if (recordsChanged || filesChanged || previous.workerChangeChannel !== fileManager.workerChangeChannel) {
      this.#bindingChanged.emit();
    }
  }

  #publish(snapshot: ProjectLibrarySnapshot): void {
    this.#snapshot = snapshot;
    this.#changed.emit();
  }

  #nextRequestId(kind: string): string {
    this.#requests += 1;
    return `${kind}:${String(this.#requests)}`;
  }

  /** Relay each machine's facts to the ones that fence on them, as they happen (A3a choice 1). */
  #relay(): void {
    const { access, discovery, recovery } = this;
    discovery.on('epochMoved', (event) => {
      access.send(event);
    });
    /* DF20: a pass that skipped its writes in a stop is redone once the stop ends (rule 3). Today's skew listener
     * refetched the listing as it ran that pass, so a listing published during the stop is replaced by the redo's. */
    let { skipped } = discovery.getSnapshot().context;
    discovery.subscribe((snapshot) => {
      // Only the redo clears a skip (the redo pass may start within the same step, so `redo` is not seen).
      if (skipped && !snapshot.context.skipped) {
        void this.queryClient.invalidateQueries({ queryKey: ['projects'] });
      }
      ({ skipped } = snapshot.context);
    });
    recovery.on('journalReady', (event) => {
      access.send(event);
      // Rows are pending: they replay after the bootstrap pass, which a question then also waits for.
      if (event.pending > 0) {
        this.#bootstrapInBackground();
      }
    });
    recovery.on('journalFailed', (event) => {
      access.send(event);
    });
    recovery.on('recoveriesChanged', (event) => {
      access.send(event);
      this.#publish({ ...this.#snapshot, recoveries: event.recoveries });
    });
    recovery.on('rowStarted', (event) => {
      access.send({ type: 'recoveryStarted', routeId: event.routeId });
    });
    /* FW3: a replay cancelled a delete; nobody is waiting on it, so the notice waits where recoveries surface. A
     * mutation's own cancel is told to its caller. */
    recovery.on('rowCancelled', (event) => {
      if (event.via !== 'mutation') {
        this.#publish({
          ...this.#snapshot,
          cancelledDeletes: [
            ...this.#snapshot.cancelledDeletes.filter((known) => known.operationId !== event.operationId),
            event.cancellation,
          ],
        });
      }
    });
    // A row settled or was discarded: storage may have changed, so the listing owes a pass (the model's `Bump`).
    recovery.on('rowSettled', () => {
      this.invalidateListing();
    });
    recovery.on('discoveryWanted', () => {
      this.#bootstrapInBackground();
    });
    access.on('journalWanted', () => {
      this.#startRecovery();
      recovery.send({ type: 'load' });
    });
    access.on('discoveryWanted', () => {
      this.#bootstrapInBackground();
    });
  }

  /** Start the recovery actor, which reads the journal: once, when something first needs it. */
  #startRecovery(): void {
    if (this.#recoveryStarted) {
      return;
    }
    this.#recoveryStarted = true;
    this.recovery.start();
  }

  /** The journal rows this tab saw fail (review N2): a delete does not leave their directories out of its proof. */
  #failedDeletes(): ReadonlySet<JournaledOperationId> {
    return new Set(
      this.#snapshot.recoveries.flatMap((recovery) => (recovery.status === 'failed' ? [recovery.operationId] : [])),
    );
  }

  #recoveries(): readonly PendingProjectRecovery[] {
    return this.#snapshot.recoveries;
  }

  /** Run the bootstrap pass for a caller that does not wait on it; its failure is reported to the machines. */
  #bootstrapInBackground(): void {
    // async-iife: bootstrap -- the caller does not wait; `#ensureBootstrap` reports a failure to the machines.
    void (async (): Promise<void> => {
      try {
        await this.#ensureBootstrap();
      } catch {
        /* Reported to the machines, which answer their waiters. */
      }
    })();
  }

  /** The bootstrap pass: the journal, then one pass with its rows quarantined; then the loop may replay. */
  async #ensureBootstrap(): Promise<void> {
    if (this.#bootstrap !== undefined) {
      return this.#bootstrap;
    }
    const bootstrap = (async (): Promise<void> => {
      this.#startRecovery();
      if (this.recovery.getSnapshot().matches('loadFailed')) {
        this.access.send({ type: 'journalRetrying' });
        this.recovery.send({ type: 'load' });
      }
      const read = await until(this.recovery, (snapshot) => !snapshot.matches('loading'));
      if (read.matches('loadFailed')) {
        throw (
          this.#journalError ?? new Error(read.context.loadError ?? 'The pending project operations could not be read.')
        );
      }
      try {
        await this.#requestPass({ reuse: false });
      } catch (error) {
        this.recovery.send({ type: 'discoveryFailed' });
        this.access.send({ type: 'discoveryFailed', message: messageOf(error) });
        throw error;
      }
      this.#bootstrapped = true;
      this.recovery.send({ type: 'discoveryReady' });
      this.access.send({ type: 'discoveryReady' });
      /* A separation a crash cut short is finished, and what a separated row's old key holds released (W9). Those are
       * durable writes: while a newer build's stop is in force they wait, the rows still marked, for the stop to end
       * (DF20, W9 review). */
      const resume = async (): Promise<void> => {
        try {
          this.#syncWriteStop();
          /* A library stopped while it waits, or while the held-copy commands load, ends the wait: nothing is resumed
           * in it. */
          await until(this.discovery, (snapshot) => snapshot.matches({ stop: 'running' }), this.#lifetime.signal);
          if (this.#stopped) {
            return;
          }
          await this.commands.resumeSeparations({ signal: this.#lifetime.signal });
        } catch (error) {
          if (!this.#stopped) {
            this.#services.reportFault(asError(error));
          }
        }
      };
      void resume();
    })();
    this.#bootstrap = bootstrap;
    try {
      await bootstrap;
    } catch (error) {
      if (this.#bootstrap === bootstrap) {
        this.#bootstrap = undefined;
      }
      throw error;
    }
  }

  /** Ask discovery for a pass and settle with its answer; `cached` when a current listing served it at once. */
  async #requestPass({
    reuse,
    signal,
  }: Readonly<{ reuse: boolean; signal?: AbortSignal }>): Promise<
    Readonly<{ epoch: number; result: LibraryDiscoveryResult; cached: boolean }>
  > {
    signal?.throwIfAborted();
    const requestId = this.#nextRequestId('pass');
    return new Promise((resolve, reject) => {
      let sending = true;
      const subscriptions = [
        this.discovery.on('passSettled', (event) => {
          if (event.requestId === requestId) {
            done();
            resolve({ epoch: event.epoch, result: event.result, cached: sending });
          }
        }),
        this.discovery.on('passFailed', (event) => {
          if (event.requestId === requestId) {
            done();
            const failure = this.#passError;
            reject(failure?.epoch === event.epoch ? failure.error : new Error(event.message));
          }
        }),
      ];
      /* A cancelled question stops waiting; the pass it joined still serves its other requesters (A3a risk). */
      const aborted = (): void => {
        done();
        reject(signal?.reason instanceof Error ? signal.reason : new Error('The pass is no longer wanted.'));
      };
      const done = (): void => {
        for (const subscription of subscriptions) {
          subscription.unsubscribe();
        }
        signal?.removeEventListener('abort', aborted);
      };
      signal?.addEventListener('abort', aborted, { once: true });
      this.discovery.send({ type: 'passRequested', requestId, reuse });
      sending = false;
    });
  }

  /** Run a discovery port, keeping its failure for the pass's requesters. */
  async #keepPassError<Value>(epoch: number, run: () => Promise<Value>): Promise<Value> {
    try {
      return await run();
    } catch (error) {
      this.#passError = { epoch, error: asError(error) };
      throw error;
    }
  }

  /**
   * What the app keeps by a working-copy key outside the worker, released with the key: its cloud intent, and the
   * route-keyed stores and evidence queues the app binds (`deviceStores`, W9).
   */
  #releaseKeyed(key: WorkingCopyId): void {
    this.#services.cloudIntent.clear(key);
    this.#services.deviceStores?.release(key);
  }

  /** Settles once no discovery pass is in flight. */
  async #passSettled(): Promise<void> {
    await until(this.discovery, (snapshot) => snapshot.matches({ pass: 'idle' }));
  }

  /** DF20: tell discovery the stop began when a gate reads the flag before any notice did. */
  #syncWriteStop(): void {
    if (this.#services.buildSkew.isSuperseded() && this.discovery.getSnapshot().matches({ stop: 'running' })) {
      this.discovery.send({ type: 'writeStopBegan' });
    }
  }

  /**
   * Replay the `workspace-unavailable` rows whose workspace a check finds present (rule 6), and settle once the check
   * and the replays it re-armed have run. Before the journal was read this tab holds no row to replay.
   */
  async #retryRecoveries(): Promise<void> {
    if (!this.#recoveryStarted || !this.recovery.getSnapshot().matches('ready')) {
      return;
    }
    this.recovery.send({ type: 'retryRequested' });
    await until(
      this.recovery,
      (snapshot) =>
        !snapshot.matches('ready') ||
        (snapshot.matches({ ready: { retry: 'idle' } }) && snapshot.matches({ ready: { loop: 'idle' } })),
    );
  }

  /**
   * Another tab, or this one, changed the root configuration (row L6). The epoch moves at once; once the routes are
   * applied, rows whose workspace is back are replayed, and the manifest watch refetches the listing.
   */
  async #rootsChanged(): Promise<void> {
    this.discovery.send({ type: 'invalidated' });
    // The channel invokes this listener with nowhere to put a rejection, so the body owns its own failures (DF10).
    try {
      // Routes must be applied before any refetch reads them, so only the refetch is debounced.
      const fileManager = await this.#facade();
      await fileManager.workspace.syncProjectRoots();
      await this.#retryRecoveries();
    } catch (error) {
      console.warn('[ProjectManager] cross-tab root configuration change failed', error);
    } finally {
      this.discovery.send({ type: 'invalidated' });
      this.#invalidateRequested.emit();
    }
  }

  /**
   * Replay one row for the loop: the operation the journal read gave, or, once an attempt consumed its bytes, the
   * journal's copy read again. A row the journal no longer holds was settled by another tab.
   */
  async #replay(operationId: JournaledOperationId): Promise<ReplayOutcome> {
    const known = this.#operations.get(operationId);
    let operation: PendingProjectOperation | undefined;
    // The copy is taken out either way: a later attempt reads the journal again, so a kept one would only hold bytes.
    this.#operations.delete(operationId);
    if (known?.fresh === true) {
      ({ operation } = known);
    } else {
      const worker = await this.getReadiedWorker();
      const journal = await worker.getPendingProjectOperations();
      operation = journal.find((candidate) => candidate.operationId === operationId);
      if (operation === undefined) {
        return { status: 'absent' };
      }
    }
    try {
      const committed = await this.#commit(operation);
      if (committed.status === 'cancelled') {
        return committed;
      }
      /* XD2: a replayed creation keeps its first chat's placement on this device, as the first attempt would have. */
      /* Journal data, read back unparsed: a chat id no host accepts names no chat a placement could run. */
      const chatId = operation.kind === 'create' ? chatIdSchema.safeParse(operation.chat?.id).data : undefined;
      if (operation.kind === 'create' && operation.chat !== undefined && chatId !== undefined) {
        const fileManager = await this.#facade();
        /* Device state of the working copy, by its row's key, where the first attempt wrote it (W7). */
        await rememberChatPlacement(fileManager.recordFiles, {
          routeKey: operation.library.workingCopyId,
          chatId,
          execution: operation.chat.activeExecution,
        });
      }
      return { status: 'recovered' };
    } catch (error) {
      return replayOutcomeOf(error);
    }
  }

  /** Commit an operation between passes: a pass in flight ends first, and the commit's own pass after it. */
  async #commit(operation: PendingProjectOperation, supplied?: ObjectStore): Promise<CommitOutcome> {
    await this.#passSettled();
    const [fileManager, worker, { chatStore }] = await Promise.all([
      this.#facade(),
      supplied ?? this.getReadiedWorker(),
      this.#currentRecords(),
    ]);
    const committed = await commitPendingProjectOperation(
      {
        fileManager,
        worker,
        chatStore,
        queryClient: this.queryClient,
        failedOperationIds: this.#failedDeletes(),
        releaseIntent: (key) => {
          this.#releaseKeyed(key);
        },
      },
      operation,
    );
    await this.#passSettled();
    return committed;
  }

  /** The listing through the library: its journal, its discovery pass and its rows. */
  async #getLibraryListing(options?: { includeDeleted?: boolean }): Promise<ProjectListing> {
    // Captured before awaiting: only a caller that waited for the bootstrap pass may reuse its listing; a later
    // explicit refresh runs discovery.
    let reuse = !this.#bootstrapped;
    await this.#ensureBootstrap();
    /* oxlint-disable no-await-in-loop -- A filesystem event may invalidate the generation during listing enrichment. */
    for (;;) {
      const pass = await this.#requestPass({ reuse });
      reuse = false;
      const listing = await this.#buildListing(pass.result);
      if (!selectEpochCurrent(this.discovery.getSnapshot(), pass.epoch)) {
        continue;
      }
      return options?.includeDeleted
        ? listing
        : { ...listing, projects: listing.projects.filter((project) => project.library.deletedAt === undefined) };
    }
    /* oxlint-enable no-await-in-loop */
  }

  /** Route access through the library's machines (row L8). */
  async #libraryRouteAccess(routeKey: WorkingCopyId): Promise<ProjectRouteAccess> {
    this.#startRecovery();
    const requestId = this.#nextRequestId('access');
    return new Promise<ProjectRouteAccess>((resolve, reject) => {
      const subscription = this.access.on('accessAnswered', (event) => {
        if (event.requestId !== requestId) {
          return;
        }
        subscription.unsubscribe();
        if (event.answer.status === 'error') {
          reject(new Error(event.answer.message));
        } else {
          resolve(event.answer);
        }
      });
      this.access.send({ type: 'accessAsked', requestId, routeKey });
    });
  }

  /** Whether the library's database could not be opened: its journal read failed with an open failure. */
  #isLibraryUnavailable(): boolean {
    return isLocalDatabaseUnavailable(this.#journalError);
  }

  /** The listing a pass of the file service gives with no library database (R7). */
  async #discoveryOnlyListing(): Promise<ProjectListing> {
    const fileManager = await this.#facade();
    const discovery = await fileManager.client.listProjectManifests();
    return buildDiscoveryOnlyListing(fileManager.recordFiles, discovery);
  }

  /**
   * Route access with no library database (R7): a project the file service verifies opens with its state read from
   * its own files; anything else is not reachable until the database is back.
   */
  async #routeAccessWithoutLibrary(projectId: string): Promise<ProjectRouteAccess> {
    const fileManager = await this.#facade();
    const keys = await resolveRouteKeysOrUnknown(projectId);
    const verification = keys === undefined ? undefined : await fileManager.client.verifyProjectRoute(keys);
    if (keys === undefined || verification?.status !== 'verified') {
      return { status: 'unavailable' };
    }
    const project = { ...verification.project.manifest, id: keys.routeId };
    const state = await readProjectLibraryStateFromDisk(fileManager.recordFiles, projectId);
    return state.deletedAt === undefined ? { status: 'ready', project } : { status: 'trashed', project };
  }

  async #buildListing(discovery: LibraryDiscoveryResult): Promise<ProjectListing> {
    const [fileManager, worker] = await Promise.all([this.#facade(), this.getReadiedWorker()]);
    return buildProjectListing(
      { recordFiles: fileManager.recordFiles, backgroundRecordFiles: fileManager.backgroundRecordFiles, worker },
      discovery,
      () => this.#recoveries(),
    );
  }

  async #registerWorkspace(selection: DirectoryPick, signal: AbortSignal) {
    const startedAt = performance.now();
    signal.throwIfAborted();
    try {
      const connection =
        selection.backend === 'webaccess'
          ? await createWorkspace(selection.handle)
          : await createNodeWorkspace(selection.path).catch(async (error: unknown) => {
              /* R6: main granted the folder when it was picked; a refused folder must not stay in the grant file. */
              if (isWorkspaceOverlapError(error)) {
                await desktopBridge()
                  ?.directories?.disconnect(selection.path)
                  .catch((revokeError: unknown) => {
                    console.warn('Could not release the refused folder', revokeError);
                  });
              }
              throw error;
            });
      signal.throwIfAborted();
      if (this.workspaceCommands.connectionTrace) {
        this.workspaceCommands.connectionTrace.workspaceId = connection.workspaceId;
      }
      return { workspace: connection, minted: connection.minted };
    } finally {
      if (this.workspaceCommands.connectionTrace) {
        this.workspaceCommands.connectionTrace.registeringDuration += performance.now() - startedAt;
      }
    }
  }

  async #mountWorkspace(selection: DirectoryPick, signal: AbortSignal): Promise<void> {
    const startedAt = performance.now();
    signal.throwIfAborted();
    try {
      // A node folder was chosen in a native dialog: the shell already holds
      // it, so the probe short-circuits to granted.
      if (selection.backend === 'webaccess' && (await checkHandlePermission(selection.handle)) !== 'granted') {
        throw new DOMException('Tau needs access to this workspace folder.', 'NotAllowedError');
      }
      const fileManager = await this.#facade();
      await fileManager.workspace.syncProjectRoots();
      signal.throwIfAborted();
    } finally {
      if (this.workspaceCommands.connectionTrace) {
        this.workspaceCommands.connectionTrace.mountingDuration += performance.now() - startedAt;
      }
    }
  }

  async #prepareWorkspaceCatalog(
    workspace: RegisteredWorkspace,
    signal: AbortSignal,
  ): Promise<PreparedWorkspaceCatalog> {
    const startedAt = performance.now();
    try {
      const catalog = await this.prepareCurrentWorkspaceCatalog(workspace.workspace, signal);
      const trace = this.workspaceCommands.connectionTrace;
      if (trace) {
        trace.candidateCount = catalog.candidateCount;
        trace.projectCount = catalog.projectCount;
        trace.conflictCount = catalog.conflictCount;
      }
      return {
        ...catalog,
        publish: async () => {
          const publishStartedAt = performance.now();
          try {
            await catalog.publish();
          } finally {
            if (this.workspaceCommands.connectionTrace) {
              this.workspaceCommands.connectionTrace.publishingDuration += performance.now() - publishStartedAt;
            }
          }
        },
      };
    } finally {
      if (this.workspaceCommands.connectionTrace) {
        this.workspaceCommands.connectionTrace.catalogDuration += performance.now() - startedAt;
      }
    }
  }

  /** The root facade, once there is one: a call made earlier waits, and reads the one current then. */
  async #facade(): Promise<Facade> {
    this.followRootFiles();
    await this.#bound.promise;
    return this.#fileManager!;
  }

  async #currentRecords(): Promise<LibraryRecords<ChatStorage>> {
    this.followRootFiles();
    await this.#bound.promise;
    return this.#records!;
  }

  /**
   * A read through the current records. Records replaced under a read dispose it, so a read that fails after the
   * records it ran on were replaced (a new root worker) is asked once more of the records that serve next: the chat
   * store would otherwise keep a session whose history never loaded. Only reads are asked again.
   */
  async #read<T>(call: (records: LibraryRecords<ChatStorage>) => Promise<T>): Promise<T> {
    const records = await this.#currentRecords();
    const replacements = this.#replacements;
    try {
      return await call(records);
    } catch (error) {
      /* Nothing replaced while it ran: the read's own failure. */
      if (this.#replacements === replacements) {
        throw error;
      }
      return call(await this.#currentRecords());
    }
  }

  async #readiedWorker(label: string): Promise<ObjectStore> {
    const snapshot = await waitFor(this.projectManager, (state) => state.matches('ready') || state.matches('error'));
    if (snapshot.matches('error')) {
      throw new Error(`${label} failed to initialize`);
    }
    if (!snapshot.context.wrappedWorker) {
      throw new Error(`${label} not initialized`);
    }
    /* The machine holds the store it was handed as the library's contract; its only producer is this library's
     * `startObjectStore` service, which wraps the app's object-store worker. */
    return snapshot.context.wrappedWorker as ObjectStore;
  }
}
