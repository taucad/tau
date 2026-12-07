/**
 * The library's project commands (app state orchestration charter D9; plan § 4 A4a; inventory L4, L7).
 *
 * Create, duplicate, delete, restore, adopt, repair and rename, and what they need to run: the creation storage, the
 * import staging, the manifest read, the create-project named lock and the delete quiescence check. They moved out of
 * `ProjectManagerProvider` unchanged, except that they read the root file manager's facade from the library's binding
 * (D15 ruling, A2) instead of the provider's render, and the quiescence check asks the registry and the chat store the
 * runtime built the library with instead of the components' hooks (row L7). `useProjectManager()` keeps its shape: its
 * commands are wrappers over these.
 */
import type { LibraryDiscoveryResult } from '#types/library-discovery.types.js';
import type { PartialDeep } from 'type-fest';
import deepmerge from 'deepmerge';
import { projectIdSchema, projectToManifest, readProjectManifestBytes, serializeProjectManifest } from '@taucad/types';
import type { Project, ProjectManifest, ProjectManifestReadResult } from '@taucad/types';
import { idPrefix } from '@taucad/types/constants';
import type { KernelProvider } from '@taucad/runtime';
import type { KernelConfiguration } from '@taucad/types/constants';
import type { ProjectLocator, ProjectProbeLocation, StorageRootConfig } from '@taucad/filesystem';
import type { CadAgentExecution, Chat, MyUIMessage } from '@taucad/chat';
import { uint8ArrayToBase64 } from 'uint8array-extras';
import { generatePrefixedId } from '@taucad/utils/id';
import { serializeStartRecord, startRecordPath } from '@taucad/revisions';
import type { StartOrigin } from '@taucad/revisions';
import { attachmentKind } from '@taucad/chat-ui/utils/attachment.utils';
import type { StoredAttachmentRef } from '@taucad/chat-ui/utils/attachment.utils';
import { WorkspaceDirectoryRequiredError } from '@taucad/ui-core/filesystem/workspace-errors';
import { encodeTextFile } from '@taucad/ui-core/utils/filesystem.utils';
import { defaultProjectName } from '@taucad/ui-core/constants/project-names';
import type { ProjectCreationLocation } from '@taucad/ui-core/types/project-creation-location.types';
import {
  deleteProjectFileSystemConfig,
  getAllProjectFileSystemConfigs,
  getHomeStorageBackend,
  getProjectCreationLocation,
  getProjectFileSystemConfig,
  getWorkingCopiesOfProject,
  getWorkspaceMetadata,
  isNodeWorkspace,
  isNodeWorkspaceConnected,
  getHeldWorkingCopyKeys,
  getUpgradeDroppedWorkingCopies,
  listWorkspaces,
  abandonWorkingCopySeparation,
  keepWorkingCopyInSync,
  markWorkingCopySeparating,
  recordHeldChoices,
  separateWorkingCopy,
  setProjectCreationLocation,
  settleUpgradeDroppedWorkingCopies,
} from '@taucad/files-ui/filesystem/handle-store';
import { isOrphanedProjectRoute } from '@taucad/files-ui/filesystem/orphaned-project-route';
import type { HeldChoice, WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import { directoryPicker } from '@taucad/files-ui/constants/browser.constants';
import { fitProjectName, maxProjectNameLength, projectNameFromReply } from '@taucad/files-ui/utils/project-name.utils';
import { directorySlug, homeWorkspaceSlug } from '@taucad/files-ui/utils/project-url.utils';
import type { ProjectSlugs } from '@taucad/files-ui/utils/project-url.utils';
import { withNamedLock } from '@taucad/ui-core/lib/named-lock';
import type { PendingProjectOperation, PendingProjectStorage } from '#types/pending-project-operation.types.js';
import {
  generateProjectId,
  generateWorkingCopyId,
  projectIdSchema as projectKeySchema,
} from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import {
  allocateProjectBasePath,
  composerAttachmentsOf,
  locatorToPendingStorage,
  pendingStorageToScope,
  persistentStorageRootKey,
  projectOccurrences,
  rememberChatPlacement,
  resolveRouteKeys,
  resolveWorkspaceForWrite,
  routeBindsLocator,
  isProbeNotServed,
  pendingDeleteExclusions,
  readLocatorEvidence,
  readSeparationOnDisk,
  routeLocatorOf,
  writeProjectLibraryFile,
} from '#runtime/project-library-storage.js';
import { heldCopiesInFolder } from '#runtime/working-copy-reconciliation.js';
import type { CommitOutcome, PersistentStorageRoot, ProjectOccurrence } from '#runtime/project-library-storage.js';
import type {
  InitialEditorState,
  ProjectLibraryFileManager,
  ProjectLibraryRootFacade,
  ProjectLibraryWorker,
} from '#types/project-library-io.types.js';
import type { ChatStorage } from '#types/chat-storage.types.js';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import {
  parseProjectIdentityBytes,
  projectIdentityPath,
  serializeProjectIdentity,
} from '@taucad/project-core/identity';

/** What a duplicate's name ends with. */
const copySuffix = ' (Copy)';

/** A draft attachment an initial message carries, already stored in its source directory. @public */

/**
 * What a permanent delete came to (FW3): `deleted`, or `cancelled` when the journal had waived the Trash for another
 * copy and, under the lock of the removal, none held the id or the one that would could not be read. A cancelled delete
 * removed nothing; `cancellation.unavailable` names the folder of a copy that could not be read.
 *
 * @public
 */
export type PermanentDeleteOutcome = Readonly<{ status: 'deleted' }> | Extract<CommitOutcome, { status: 'cancelled' }>;

export type InitialMessageAttachment = Omit<StoredAttachmentRef, 'byteLength'>;

/**
 * Shared options for initial chat configuration.
 *
 * Note: the initial-message metadata block intentionally only carries
 * `status: pending`. Per-request configuration (kernel / model / mode /
 * toolChoice / testingEnabled / snapshot / contextPayload) is composed at
 * request time. Homepage-created chats opt into the one-shot hydration run
 * with `Chat.startupRequest`; plain pending messages are display state only.
 */
type CreateProjectChatOptions = {
  /** If provided, add to chat and seed a one-shot startup request. */
  initialMessage?: {
    content: string;
    /**
     * Draft attachments already stored in `attachmentSource`. Resume copies
     * them into the new chat before its startup request is written.
     */
    attachments?: readonly InitialMessageAttachment[];
    /** The composer directory holding those bytes. Defaults to the Home composer's. */
    attachmentSource?: string;
  };
  /** Chat name (defaults to 'Initial design' with message, 'Initial chat' without) */
  chatName?: string;
  /** Initial editor state overrides (e.g., panelState for initial panel layout) */
  editorState?: InitialEditorState;
  /** Explicit product location. Omission resolves the last successful location. */
  location?: ProjectCreationLocation;
  /**
   * Create under an id that already exists elsewhere (W18 DEF-2).
   *
   * A device opening a project from Tau Cloud that it has never held must reuse
   * the remote's id, because the id *is* the repository path there. Omitted
   * everywhere else: a new project mints its own, and an id this device already
   * holds is refused rather than duplicated.
   */
  id?: string;
  /**
   * Make another working copy of the project `id` names although this device holds one: the person chose **Download
   * another copy** because every copy here is in a folder that is not connected (project identity blueprint OQ5). The
   * caller has read, under its open's lock, that no copy is available; `besides` is the keys of the rows it read then.
   * The create still refuses unless the project's rows are exactly those, so a copy another tab made or found since is
   * never cloned beside (I11).
   */
  anotherCopy?: Readonly<{ besides: readonly WorkingCopyId[] }>;
  /**
   * The Tau Cloud intent the created working copy starts with, set on its minted key once the create is journaled and
   * before its directory is committed, so a stub whose commit fails part way still owes its first download (audit row
   * 19). `open` is a Tau Cloud open's; a create with no `id` backs up by default (D19) and takes none.
   */
  cloudIntent?: 'open';
  /**
   * Create the project and no chat at all (W18 DEF-2, review R5).
   *
   * Opening someone's own project from Tau Cloud must not invent a chat for
   * them: `.tau/chats` is unversioned, so the open pull cannot take one away,
   * and chats travel on their own record refs — an empty *Initial chat* minted
   * here would be offered back to the account on the next push. Mutually
   * exclusive with `initialMessage` and `chatName`, which are what a chat is
   * *for*; every other caller leaves it out and gets the chat it always got.
   */
  chat?: false;
  /**
   * Seed `Chat.activeExecution` so the chat owns its execution choice independent
   * of the cookie default. Required when `initialMessage` is supplied so the
   * one-shot startup request runs with the caller's intended model rather
   * than whatever the cookie happens to hold at hydration time.
   */
  activeExecution?: CadAgentExecution;
  /**
   * Seed `Chat.activeKernel`. Defaults to the project's `kernel` field when
   * the project is created from a kernel template, otherwise undefined.
   */
  activeKernel?: KernelProvider;
};

/**
 * Create a new empty project from a kernel template.
 * Use this when starting a fresh project from scratch.
 */
type CreateProjectFromKernel = CreateProjectChatOptions & {
  /**
   * The kernel/language to use for the new project, or `auto` (automatic kernel selection blueprint D3): a project
   * with a name and a manifest and no model file, whose first chat starts on Auto; the first model the agent writes
   * and evaluates becomes main.
   */
  kernel: KernelProvider | 'auto';
  /** Override default project name; a promise is awaited only where the name is needed, so the create overlaps it. */
  projectName?: string | Promise<string>;
};

/**
 * Create a project from existing project data and files.
 * Use this when cloning, remixing, or importing a project.
 */
type CreateProjectFromData = CreateProjectChatOptions & {
  /** Wait for the remote manifest before choosing the first view. */
  deferInitialView?: boolean;
  /** The project metadata to use */
  project: Omit<ProjectManifest, '$schema'>;
  /** The files for the project */
  files: Record<string, { content: Uint8Array<ArrayBuffer>; mode?: '100644' | '100755' }>;
  /**
   * Where the files came from, for the project's Start version (A6): History
   * reads "imported from GitHub", "a folder" or "a zip". Absent, the project
   * reads "project created" (a fork, a remix, a template).
   */
  origin?: Exclude<StartOrigin, 'created'>;
  /**
   * An import already staged on the creation location's storage root (W7,
   * charter D12): its files move into the project at commit, so the journal
   * holds this locator instead of their bytes. `files` then holds only what
   * the create adds. Pass the `location` the staging was prepared for.
   */
  staging?: Readonly<{
    operationId: string;
    /** The import carries its own workbench layout, so none is seeded beside it. */
    carriesWorkbenchLayout?: boolean;
    /**
     * The `tau.json` bytes to commit, when they declare `project` exactly: a
     * linked repository's own, kept as authored so no setup revision rewrites
     * them. Bytes that declare anything else are not committed.
     */
    manifestBytes?: Uint8Array<ArrayBuffer>;
    /**
     * The project directory the entries were written straight into (where
     * the root's rename copies): the create commits there instead of
     * allocating another.
     */
    providerBasePath?: string;
  }>;
};

/**
 * Where an import stages before its project is created (W7): the location,
 * its storage root, the project directory a create there would take, and the
 * stagings the journal already owns on this device, which a sweep keeps.
 *
 * @public
 */
export type ImportStagingTarget = Readonly<{
  location: ProjectCreationLocation;
  scope: StorageRootConfig;
  providerBasePath: string;
  owned: readonly string[];
}>;

/**
 * Options for creating a project with an associated chat.
 * Either create from a kernel template (new project) or from existing data (clone/remix).
 *
 * @public
 */
export type CreateProjectOptions = CreateProjectFromKernel | CreateProjectFromData;

/**
 * A freshly minted project plus the slugs of the location it was allocated at.
 * Creation flows navigate straight to `projectUrl(result.slugs)` — the legacy
 * id-addressed URL is gone (blueprint L1/L2).
 *
 * @public
 */
/**
 * A created project: its manifest, `id` its working copy's key (the key its route names, W7), `projectId` the project
 * id its directory carries, and its slugs.
 */
export type CreatedProject = Project & { readonly slugs: ProjectSlugs; readonly projectId: ProjectId };

/** A routed project's manifest: strict, or degraded with the issue that write-protects it (blueprint R3/R4). */
type ManifestRead = Extract<ProjectManifestReadResult, { success: true }>;

/**
 * The project-name profile a create from an initial message asks for a name (the caller's `useProjectNameClient`).
 *
 * @public
 */
export type ProjectNaming = Readonly<{
  generate: (input: Readonly<{ projectId: string; text: string; imageUrls?: readonly string[] }>) => Promise<string>;
}>;

/**
 * The registry, as the delete quiescence check and the session close read it (row L7): its live sessions, and the
 * `close` a person's delete sends. The runtime's sessions registry satisfies it.
 *
 * @public
 */
export type ProjectLibrarySessions = Readonly<{
  getSnapshot: () => Readonly<{ context: Readonly<{ refs: Readonly<Record<string, unknown>> }> }>;
  subscribe: (
    listener: (snapshot: Readonly<{ context: Readonly<{ refs: Readonly<Record<string, unknown>> }> }>) => void,
  ) => {
    unsubscribe: () => void;
  };
  send: (event: Readonly<{ type: 'close'; projectId: string; reason: 'user' }>) => void;
}>;

/**
 * What the commands read of the chat session store (A12's created-empty note; row L7's quiescence check): a chat's
 * projection, which {@link ProjectCommandsServices.isCaughtUp} reads, the chats it observes and its close plan. The
 * app's `ChatSessionStore` satisfies it.
 *
 * @public
 */
export type ProjectLibraryChatSessions<Projection = unknown> = Readonly<{
  noteCreatedEmpty: (routeKey: string, chatId: string) => void;
  observedChatIdsOf: (projectId: string) => readonly string[];
  getProjection: (chatId: string) => Projection | undefined;
  getProjectClosePlan: (projectId: string) => Promise<Readonly<{ liveChatIds: readonly string[] }>>;
}>;

/**
 * What a new project starts from: the manifest of a project created under Auto, and a kernel's main file, empty code,
 * ecosystem, npm libraries and project template (its manifest and lock files). The app passes its project constants
 * and kernel helpers, which read the kernel plugins' published lock files.
 *
 * @public
 */
export type ProjectTemplates = Readonly<{
  createEntrylessProject: (projectName: string) => Omit<ProjectManifest, '$schema'>;
  createInitialProject: (
    options: Readonly<{
      projectName: string;
      mainFileName: string;
      emptyCodeContent: Uint8Array<ArrayBuffer>;
      ecosystem: KernelConfiguration['ecosystem'];
      dependencies?: Readonly<Record<string, string>>;
      template?: Readonly<Record<string, string>>;
    }>,
  ) => Readonly<{
    projectData: Omit<ProjectManifest, '$schema'>;
    files: Record<string, { content: Uint8Array<ArrayBuffer> }>;
  }>;
  getKernelOption: (kernel: KernelProvider) => Pick<KernelConfiguration, 'mainFile' | 'emptyCode' | 'ecosystem'>;
  getKernelDependencies: (kernel: KernelProvider) => Promise<Record<string, string>>;
  getKernelProjectTemplate: (kernel: KernelProvider) => Promise<Record<string, string> | undefined>;
}>;

/**
 * What the commands take from the app: the project templates, the user message an initial prompt becomes, the Tau
 * Cloud backup intent a project born here starts with, and whether a chat's projection has caught up with its log.
 *
 * @public
 */
export type ProjectCommandsServices<Projection = unknown> = Readonly<{
  projectTemplates: ProjectTemplates;
  buildUserMessage: (
    input: Readonly<{ text: string; attachments?: readonly InitialMessageAttachment[] }>,
  ) => MyUIMessage;
  /**
   * Tau Cloud's backup intent, kept per working copy (project identity W5, audit row 19) and cleared with its project's
   * cloud deletion: a project born with no remote backs up by default (D19).
   */
  cloudIntent: Readonly<{
    set: (workingCopyId: WorkingCopyId, intent: 'default' | 'open', projectId: string) => void;
    /** Forget a working copy's intent once the copy is gone: a minted key is never reused (W7). */
    clear: (workingCopyId: WorkingCopyId) => void;
  }>;
  isCaughtUp: (projection: Projection) => boolean;
}>;

/** What the commands take from the library: its binding, worker, discovery, journal and listing. @public */
export type ProjectCommandsHost<
  ObjectStore extends ProjectLibraryWorker = ProjectLibraryWorker,
  Projection = unknown,
> = Readonly<{
  services: ProjectCommandsServices<Projection>;
  facade: () => Promise<ProjectLibraryRootFacade>;
  chatStore: () => ChatStorage | undefined;
  readChats: <Value>(
    operation: (source: ChatStorage) => Promise<Value>,
    workingCopyId: WorkingCopyId | undefined,
    options: Readonly<{ retry: boolean }>,
  ) => Promise<Value>;
  readiedWorker: () => Promise<ObjectStore>;
  whenDiscoveryReady: () => Promise<void>;
  whenReplaysDrained: () => Promise<void>;
  /** A pass's listing; `reuse` accepts the current pass's when its epoch is still current. */
  discover: (options?: Readonly<{ reuse?: boolean }>) => Promise<LibraryDiscoveryResult>;
  beginMutation: (
    projectId: string,
    options: Readonly<{ gated: boolean }>,
  ) => Promise<
    Readonly<{
      journaled: (operation: PendingProjectOperation) => void;
      apply: (operation: PendingProjectOperation, worker: ObjectStore) => Promise<CommitOutcome>;
      abandon: () => void;
    }>
  >;
  replayForPerson: (operation: PendingProjectOperation) => Promise<boolean>;
  invalidateProjectListing: () => Promise<unknown>;
  invalidateListing: () => void;
  /** A library row moved and nothing on disk did: the listing is enriched again from the current pass, with no scan. */
  refreshListingRows: () => Promise<void>;
  noteLibraryChanged: () => void;
  sessions: () => ProjectLibrarySessions | undefined;
  chatSessions: () => ProjectLibraryChatSessions<Projection> | undefined;
  /** One project's own queries changed (D9: the library writes the cache, A4b). */
  invalidateProject: (projectId: string) => void;
  /** A project is gone for good: its own queries are dropped. */
  forgetProject: (projectId: string) => void;
  /** The journal rows this tab saw fail, which a delete does not leave out of its proof (review N2). */
  failedDeletes: () => ReadonlySet<string>;
  /**
   * Release everything a working-copy key names on this device, as a permanent delete releases its copy's key
   * (`releaseWorkingCopyState`): **Make a separate project** releases the key a migrated row leaves (W9, OQ22).
   */
  releaseCopyState: (workingCopyId: WorkingCopyId) => Promise<void>;
}>;

/**
 * What a held copy's line offers beyond its own two choices (project identity W9): the choice recorded for it, and its
 * copied folder's name, held copies and their number of distinct projects when the folder holds at least two.
 */
export type HeldCopyChoice = Readonly<{
  choice?: HeldChoice;
  /** The folder's held copies, this copy first, and how many distinct projects they are copies of. */
  folder?: Readonly<{
    name: string;
    copies: readonly WorkingCopyId[];
    projects: number;
  }>;
}>;

/** The operation field naming where a created chat's attachments are copied from, when not Home. */
const attachmentSourceOf = (options: CreateProjectChatOptions): { attachmentSource?: string } => {
  const source = options.initialMessage?.attachmentSource;
  return source === undefined ? {} : { attachmentSource: source };
};

/**
 * The image attachments of a prompt as the `data:` URLs the project-name profile takes (D14). The Home composer asks
 * the same way before submit (C1), so a name it holds was made from the same input.
 *
 * @param recordFiles - The record client the composer's attachments are stored under.
 * @param message - The prompt's attachments and the composer directory holding them.
 * @returns One URL per readable image, in order.
 *
 * @public
 */
export const namingImageUrls = async (
  recordFiles: ProjectLibraryFileManager['recordFiles'],
  message: Readonly<Pick<NonNullable<CreateProjectChatOptions['initialMessage']>, 'attachments' | 'attachmentSource'>>,
): Promise<string[]> => {
  const source = composerAttachmentsOf(recordFiles, message.attachmentSource);
  const urls = await Promise.all(
    (message.attachments ?? [])
      .filter((attachment) => attachmentKind(attachment.mediaType) === 'image')
      .map(async (attachment) => {
        const bytes = await source.read(attachment);
        return bytes && `data:${attachment.mediaType};base64,${uint8ArrayToBase64(bytes)}`;
      }),
  );
  return urls.filter((url) => url !== undefined);
};

/** Whether the registry holds a live session for the project. */
const selectProjectLive = (snapshot: ReturnType<ProjectLibrarySessions['getSnapshot']>, projectId: string): boolean =>
  snapshot.context.refs[projectId] !== undefined;

/**
 * Where a new project is created: the explicit location, or the last
 * successful one, and the storage root it names. The workspace is resolved
 * here, so a create can carry the canonical URL its caller navigates to
 * instead of riding an id-addressed redirect.
 */
const resolveCreationStorage = async (
  explicitLocation: ProjectCreationLocation | undefined,
): Promise<{ location: ProjectCreationLocation; storageRoot: PersistentStorageRoot; workspaceSlug: string }> => {
  let location = explicitLocation;
  if (!location) {
    const { location: preferredLocation } = await getProjectCreationLocation({
      webAccessSupported: directoryPicker().available,
    });
    location = preferredLocation;
  }
  if (location.kind === 'workspace') {
    const picked = await getWorkspaceMetadata(location.workspaceId);
    if (picked && isNodeWorkspace(picked)) {
      if (!(await isNodeWorkspaceConnected(picked))) {
        throw new WorkspaceDirectoryRequiredError('disconnected', { workspaceId: picked.workspaceId });
      }
      return { location, storageRoot: { backend: 'node', path: picked.path }, workspaceSlug: picked.slug };
    }
    const entry = await resolveWorkspaceForWrite(location.workspaceId);
    return {
      location,
      storageRoot: { backend: 'webaccess', workspaceId: entry.workspace.workspaceId },
      workspaceSlug: entry.workspace.slug,
    };
  }
  return { location, storageRoot: { backend: await getHomeStorageBackend() }, workspaceSlug: homeWorkspaceSlug };
};

/**
 * The library's project commands. `ProjectLibrary` builds one over itself; every member is a bound arrow function,
 * so a caller may hold it.
 *
 * @public
 */
export class ProjectCommands<ObjectStore extends ProjectLibraryWorker = ProjectLibraryWorker, Projection = unknown> {
  readonly #host: ProjectCommandsHost<ObjectStore, Projection>;

  public constructor(host: ProjectCommandsHost<ObjectStore, Projection>) {
    this.#host = host;
  }

  /**
   * Create a project. A supplied id is checked and then written, so two creations of it — two *Open*s of one
   * cloud project, in one tab or two — hold one lock per id across the check and the write; the second sees the
   * first's project and is refused. A minted id cannot collide, so it takes no lock.
   *
   * An earlier creation of the id that never finished — a reload, a re-init or a tab closed between its directory
   * commit and its route config (R2) — is finished here rather than repeated: this page's own recovery first, then any
   * journal row another tab left since. Its directory is quarantined from the library meanwhile, so a caller asking
   * again cannot tell it is there.
   *
   * @param options - What to create.
   * @param naming - The project-name profile, asked when an initial message comes without a name.
   * @returns The created project and its slugs.
   */
  public readonly createProject = async (
    options: CreateProjectOptions,
    naming?: ProjectNaming,
  ): Promise<CreatedProject> => {
    const { id } = options;
    if (id === undefined) {
      return this.#createProjectOnce(options, naming);
    }
    return withNamedLock(`tau:create-project:${id}`, async () => {
      await this.#host.whenDiscoveryReady();
      await this.#host.whenReplaysDrained();
      const worker = await this.#host.readiedWorker();
      const operations = await worker.getPendingProjectOperations();
      const unfinished = operations.find(
        (operation) => operation.kind !== 'permanent-delete' && operation.projectId === id,
      );
      if (unfinished !== undefined) {
        if (await this.#host.replayForPerson(unfinished)) {
          throw new Error('This project is still being set up on this device. Try again in a moment.');
        }
      } else if (!operations.some((operation) => operation.kind === 'permanent-delete' && operation.projectId === id)) {
        await this.#releaseOrphanedProjectRoute(id, worker);
      }
      return this.#createProjectOnce(options, naming);
    });
  };

  /**
   * Resolve where a new project named `name` would be created, so an import can stage on that storage root first
   * (W7). Resolved the way a create resolves it, so the staging lands on the storage root the commit moves it from.
   *
   * @param name - The project's name.
   * @param requested - The explicit location, if any.
   * @returns The staging target.
   */
  public readonly prepareImportStaging = async (
    name: string,
    requested?: ProjectCreationLocation,
  ): Promise<ImportStagingTarget> => {
    const { location, storageRoot } = await resolveCreationStorage(requested);
    const fileManager = await this.#host.facade();
    const [providerBasePath, owned] = await Promise.all([
      allocateProjectBasePath(fileManager.client, storageRoot, name),
      this.#importStagingOwners(),
    ]);
    return {
      location,
      scope: await pendingStorageToScope({ ...storageRoot, providerBasePath: '' }),
      providerBasePath,
      owned,
    };
  };

  /**
   * Whether a journal row owns an import staging, so a failed create must leave it for its recovery (W7).
   *
   * @param operationId - The staging's operation.
   * @returns Whether the journal owns it.
   */
  public readonly ownsImportStaging = async (operationId: string): Promise<boolean> => {
    const owners = await this.#importStagingOwners();
    return owners.includes(operationId);
  };

  /**
   * The routed project's manifest: strict, or degraded with the issue that write-protects it (blueprint R3/R4).
   * Identity comes from the established route binding.
   *
   * @param projectId - The project.
   * @returns The read, or `undefined` when there is no readable manifest.
   */
  public readonly readProjectManifest = async (projectId: string): Promise<ManifestRead | undefined> => {
    await this.#host.whenDiscoveryReady();
    const fileManager = await this.#host.facade();
    const read = async (): Promise<ManifestRead | undefined> => {
      try {
        const result = readProjectManifestBytes(
          await fileManager.recordFiles.readFile(`/projects/${projectId}/tau.json`),
        );
        return result.success ? result : undefined;
      } catch {
        return undefined;
      }
    };
    const current = await read();
    if (current) {
      return current;
    }
    await this.#host.whenReplaysDrained();
    /* The route's read failed. Its known locations are read under the project's locks (`locationsOf` and the route's
     * directory, fast-path FW3): what they hold now is evidence for the index, so the pass below re-reads only them and
     * rebinds the route to a copy that holds the id. */
    const configured = await getProjectFileSystemConfig(projectId);
    const keys = await resolveRouteKeys(projectId);
    /* An authority from before FW3 does not serve the probe; its pass reads storage as before (review m3, N3). */
    try {
      await fileManager.client.probeProjectDirectories({
        projectId: keys.projectId,
        locators: configured === undefined || configured.backend === 'memory' ? [] : [routeLocatorOf(configured)],
        known: true,
      });
    } catch (error) {
      if (!isProbeNotServed(error)) {
        throw error;
      }
    }
    await this.#host.discover();
    return read();
  };

  /**
   * The project's manifest with its id.
   *
   * @param projectId - The project.
   * @returns The project, or `undefined`.
   */
  public readonly getProject = async (projectId: string): Promise<Project | undefined> => {
    const read = await this.readProjectManifest(projectId);
    return read === undefined ? undefined : { ...read.data, id: projectId };
  };

  /**
   * Merge an update into `tau.json`. Rejects while it is degraded: the normalized view is lossy (blueprint R4).
   *
   * @param projectId - The project.
   * @param update - The fields to merge.
   * @returns The updated project, or `undefined` when there is no manifest.
   */
  public readonly updateProject = async (
    projectId: string,
    update: PartialDeep<ProjectManifest>,
  ): Promise<Project | undefined> => {
    const project = await this.readProjectManifest(projectId);
    if (!project) {
      return undefined;
    }
    // A degraded view is lossy (dropped keys, clamped text), so writing it
    // back would erase what a person or a newer build wrote (blueprint R4).
    if (project.issue) {
      throw new Error('tau.json needs repair before Tau can change it. Repair it, or fix it in the editor.');
    }
    const updated = deepmerge(project.data, update) as ProjectManifest;
    const fileManager = await this.#host.facade();
    await fileManager.recordFiles.writeFile(
      `/projects/${projectId}/tau.json`,
      serializeProjectManifest(projectToManifest(updated)),
    );
    this.#projectChanged(projectId);
    return { ...updated, id: projectId };
  };

  /**
   * Rewrite a degraded `tau.json` as its normalized strict manifest; refuses a JSON syntax error.
   *
   * @param projectId - The project.
   * @returns The project, or `undefined` when there is no manifest.
   */
  public readonly repairProject = async (projectId: string): Promise<Project | undefined> => {
    const project = await this.readProjectManifest(projectId);
    if (!project?.issue) {
      return project === undefined ? undefined : { ...project.data, id: projectId };
    }
    // Defaults would erase text a person can still fix by hand.
    if (project.issue.code === 'manifest-invalid-json') {
      throw new Error('tau.json is not valid JSON. Fix it in the editor; Repair would discard its text.');
    }
    const fileManager = await this.#host.facade();
    await fileManager.recordFiles.writeFile(`/projects/${projectId}/tau.json`, serializeProjectManifest(project.data));
    this.#host.invalidateListing();
    this.#host.invalidateProject(projectId);
    return { ...project.data, id: projectId };
  };

  /**
   * Copy a project under a fresh id, beside its source.
   *
   * @param projectId - The source project.
   * @returns The copy and its slugs.
   */
  public readonly duplicateProject = async (projectId: string): Promise<CreatedProject> => {
    await this.#host.whenDiscoveryReady();
    const worker = await this.#host.readiedWorker();
    const sourceProject = await this.getProject(projectId);
    if (!sourceProject) {
      throw new Error(`Project not found: ${projectId}`);
    }
    const sourceConfig = await getProjectFileSystemConfig(projectId);
    if (!sourceConfig) {
      throw new Error(`Project locator not found: ${projectId}`);
    }
    if (sourceConfig.backend === 'memory') {
      throw new WorkspaceDirectoryRequiredError('unsupported');
    }
    const fileManager = await this.#host.facade();

    let storage: PendingProjectStorage;
    let workspaceSlug: string;
    /* A copy is a new project (fresh id) in a new working copy (minted key, OQ3). */
    const targetId = generateProjectId();
    const targetWorkingCopyId = generateWorkingCopyId();
    const sourceKeys = await resolveRouteKeys(projectId);
    const targetManifest = projectToManifest({
      ...sourceProject,
      /* A name near the manifest's limit would pass it with the suffix, failing the copy's commit. */
      name: `${fitProjectName(sourceProject.name, maxProjectNameLength - copySuffix.length)}${copySuffix}`,
    });
    const providerBasePath = await allocateProjectBasePath(fileManager.client, sourceConfig, targetManifest.name);
    if (sourceConfig.backend === 'webaccess') {
      const entry = await resolveWorkspaceForWrite(sourceConfig.workspaceId);
      storage = {
        backend: 'webaccess',
        workspaceId: entry.workspace.workspaceId,
        providerBasePath,
      };
      workspaceSlug = entry.workspace.slug;
    } else {
      storage = { backend: sourceConfig.backend, providerBasePath };
      workspaceSlug = homeWorkspaceSlug;
    }

    /* The source's own composed view supplies authored files and the
       registry-selected writable records. The fresh manifest is written by
       the commit, so the source's own `tau.json` is dropped. */
    const sourceFiles = Object.fromEntries(
      Object.entries(await fileManager.readDuplicateProjectFiles(`/projects/${projectId}`))
        .filter(([path]) => path !== 'tau.json')
        .map(([path, content]) => [path, { content }]),
    );
    const chatStore = this.#host.chatStore();
    if (chatStore === undefined) {
      throw new Error('The project library has no chat store before its binding');
    }
    /* The chats of the copy being duplicated, by its row's key. */
    const sourceChats = await chatStore.getChatsForResource(sourceKeys.routeId);
    /* A copy journals a row for its fresh id, which no row can hold (rule 4). */
    const mutation = await this.#host.beginMutation(targetId, { gated: false });
    /* D19: a copy has no remote of its own, so it backs up by default too. Kept on the copy's minted key before the
       worker journals the duplicate (audit row 19): the journal can outlive a page that closes before it hears back,
       and its replay commits the copy this intent belongs to. */
    this.#host.services.cloudIntent.set(targetWorkingCopyId, 'default', targetId);
    const operation = await worker
      .prepareProjectDuplicate({
        sourceProjectId: sourceKeys.projectId,
        /* The source's layout and the copy's rows, by each row's key; the copy's is minted here and kept by its row. */
        sourceWorkingCopyId: sourceKeys.routeId,
        targetProjectId: targetId,
        targetWorkingCopyId,
        targetManifest,
        files: sourceFiles,
        storage,
        sourceChats,
      })
      .catch((error: unknown) => {
        mutation.abandon();
        /* The intent stays: a failed answer can come after the worker journaled the copy (a transport that failed
           once the journal was written), and that journal's replay commits a copy that needs it. An intent under a
           minted key nothing journaled names no copy and is harmless. */
        throw error;
      });
    mutation.journaled(operation);
    await mutation.apply(operation, worker);
    /* The settled row moved the epoch and owes the pass that lists the copy (fast-path blueprint FW1). A listed
     * project's id is its row's key, which its route names. */
    return {
      ...operation.manifest,
      id: operation.library.workingCopyId,
      projectId: targetId,
      slugs: { workspaceSlug, projectSlug: directorySlug(providerBasePath) },
    };
  };

  /**
   * **Make a separate project** of one working copy, in place (project identity W9, OQ1, OQ22): the copy keeps its
   * directory, history, files and chats and becomes a new project under a fresh id, so it never syncs into the project
   * it was a copy of. In order, each step safe to stop after, and the whole convergent when run again:
   *
   * 1. `holdRevisions` (the copy's revision client) holds the copy, naming the project it becomes, removes its cloud
   *    remote and rotates its record devices: from here nothing reaches the original's cloud. It answers the project an
   *    earlier, unfinished separation named, so a retry never mints a second one;
   * 2. the row is marked with that project (and, for a migrated row, the minted key it moves to) before anything else
   *    changes: a discovery pass that finds the directory under either id keeps the row and its device state;
   * 3. the directory's identity record names the new project, and its chats' `resourceId` follow;
   * 4. a migrated row's library state and layout are written under its next key;
   * 5. the row takes the new project; a migrated row moves to its next key, its old key recorded (I15);
   * 6. what the old key still holds is released, as a permanent delete releases a key (composer records, disclosure,
   *    the app's route-keyed stores and evidence queues), and the record settled;
   * 7. the project's session closes, so its next open runs under the new id, and that open deletes the hold.
   *
   * A crash after step 2 is finished by the library's next start (`resumeSeparations`); before it, the copy stays held
   * and its choice is offered again. Step 3 runs only while the copy's own hold record still names the separation (or
   * its identity already does): a **Keep in sync** chosen since restored the original's cloud remote, and a directory
   * named for a new project with that remote would sync into the original. Such a separation, or one whose directory
   * is gone, is given up instead: the mark is cleared, and the row keeps its project, its key and its device state.
   *
   * @param routeKey - The copy's route key.
   * @param holdRevisions - The revisions half (`RevisionClient.separateCopy`): given the project to propose, it answers
   *   the project the copy becomes.
   * @returns The copy's keys afterwards.
   */
  public readonly makeSeparateProject = async (
    routeKey: string,
    holdRevisions: (proposed: ProjectId) => Promise<ProjectId | void>,
  ): Promise<Readonly<{ workingCopyId: WorkingCopyId; projectId: ProjectId }>> => {
    await this.#host.whenDiscoveryReady();
    const { routeId } = await resolveRouteKeys(routeKey);
    const before = await getProjectFileSystemConfig(routeId);
    if (before === undefined) {
      throw new Error(`Project locator not found: ${routeKey}`);
    }
    /* A memory row is never held (see `#finishSeparation`): nothing offers it this choice. */
    if (before.backend === 'memory') {
      throw new WorkspaceDirectoryRequiredError('unsupported');
    }
    const proposed = before.separating?.projectId ?? generateProjectId();
    const becomes = projectKeySchema.parse((await holdRevisions(proposed)) ?? proposed);
    const marked = await markWorkingCopySeparating(routeId, becomes);
    if (marked?.separating === undefined) {
      throw new Error(`Project locator not found: ${routeKey}`);
    }
    const row = await this.#finishSeparation(marked);
    if (row === undefined) {
      throw new Error(`This copy is no longer being separated: ${routeKey}`);
    }
    this.#host.sessions()?.send({ type: 'close', projectId: routeKey, reason: 'user' });
    const fileManager = await this.#host.facade();
    await fileManager.workspace.syncProjectRoots();
    this.#host.noteLibraryChanged();
    this.#rowChanged(routeKey);
    return { workingCopyId: row.workingCopyId, projectId: becomes };
  };

  /**
   * Finish what a crash left of **Make a separate project** (W9): every row still marked is taken through the steps
   * after its mark, and every separated row's old key that still holds device state is released. Run at the library's
   * start; each step is idempotent, so a separation running meanwhile in another tab converges with it. Each row is
   * finished on its own, so one that fails stops no other row or release; the failures are thrown after.
   */
  public readonly resumeSeparations = async (): Promise<void> => {
    const rows = await getAllProjectFileSystemConfigs();
    const marked = rows.filter((row) => row.separating !== undefined);
    const dropped = await getUpgradeDroppedWorkingCopies();
    const separated = dropped.flatMap((row) =>
      row.reason === 'separated' ? [{ from: row.workingCopyId, to: row.successor }] : [],
    );
    if (marked.length === 0 && separated.length === 0) {
      return;
    }
    /* Each row on its own: one that fails is left for the next start and stops no other (W9 review M3); the failures
     * are thrown once every row was tried, for the library to report. */
    const failures: unknown[] = [];
    const isolated = async (step: () => Promise<unknown>): Promise<void> => {
      try {
        await step();
      } catch (error) {
        failures.push(error);
      }
    };
    for (const row of marked) {
      // oxlint-disable-next-line no-await-in-loop -- one unfinished separation after another; there is rarely one.
      await isolated(async () => this.#finishSeparation(row));
    }
    for (const { from, to } of separated) {
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await isolated(async () => this.#releaseSeparatedKey(from, to));
    }
    const fileManager = await this.#host.facade();
    await fileManager.workspace.syncProjectRoots();
    this.#host.noteLibraryChanged();
    this.#host.invalidateListing();
    if (failures.length > 0) {
      throw failures.length === 1 ? failures[0] : new AggregateError(failures, 'Some separations were not finished.');
    }
  };

  /**
   * What the line of a held copy offers beyond its own two choices (project identity W9, OQ1 option B): the choice the
   * person recorded for the copy's folder, which the copy applies now that it opened held, and the copied folder it is
   * in when that folder holds at least two held copies, so the line can offer the choice once for all of them. A folder
   * is a connected workspace or a picked desktop folder (`heldCopiesInFolder`): the workspace layer keeps no durable
   * record that a workspace is a copy.
   *
   * @param routeKey - The held copy's route key; the caller has read that the copy is held.
   * @returns The recorded choice, and the folder's name with its held copies' keys, this copy first.
   */
  public readonly heldCopyChoice = async (routeKey: string): Promise<HeldCopyChoice> => {
    await this.#host.whenDiscoveryReady();
    const { routeId } = await resolveRouteKeys(routeKey);
    const rows = await getAllProjectFileSystemConfigs();
    const own = rows.find((row) => row.workingCopyId === routeId);
    if (own === undefined) {
      return {};
    }
    /* A row a separation is under way on has no choice to apply: the separation is it (W9 review M1). */
    const choice = own.heldChoice === undefined || own.separating !== undefined ? {} : { choice: own.heldChoice };
    const fileManager = await this.#host.facade();
    const copies = await heldCopiesInFolder(rows, routeId, async (row) =>
      row.backend === 'memory'
        ? undefined
        : readLocatorEvidence(fileManager.scopedStorage, row.projectId, routeLocatorOf(row)),
    );
    if (copies.length < 2) {
      return choice;
    }
    /* A copied folder is a connected workspace or a picked desktop folder (`copiedFolderKey`). */
    const path = own.backend === 'node' ? own.path : undefined;
    const workspaces = await listWorkspaces();
    const workspace = workspaces.find((candidate) =>
      own.backend === 'webaccess' ? candidate.workspaceId === own.workspaceId : candidate.path === path,
    );
    const name = workspace?.name ?? path?.split(/[/\\]/u).at(-1);
    const projects = new Set(rows.filter((row) => copies.includes(row.workingCopyId)).map((row) => row.projectId)).size;
    return {
      ...choice,
      folder: { name: name ?? 'this folder', copies, projects },
    };
  };

  /**
   * Record the person's choice on every held copy of a copied folder, in one transaction (W9): each applies it at its
   * next open, under its own revision lock, and only while that open finds it held.
   *
   * @param copies - The held copies' keys, as `heldCopyChoice` answered them.
   * @param choice - **Keep in sync** or **Make a separate project**.
   * @returns The keys it was recorded on.
   */
  public readonly recordHeldChoice = async (
    copies: readonly WorkingCopyId[],
    choice: HeldChoice,
  ): Promise<WorkingCopyId[]> => recordHeldChoices(copies, choice);

  /**
   * **Keep in sync** for a held copy (project identity W9, OQ1, OQ19): the row first drops any separation mark, so a
   * separation a crash cut short is never finished on a copy that syncs with its original again (W9 review N1); then
   * `releaseHold` (the copy's revision client, `RevisionClient.keepInSync`) restores the copy's cloud remote and deletes
   * its hold record; then the row drops any recorded choice, so none recorded for its folder applies to it later.
   *
   * Once the hold is released the person's choice is made: a failure of the last row step is logged, not thrown (W9
   * review N6). The row's mark is already gone, and a recorded choice applies only to a copy found held.
   *
   * @param routeKey - The copy's route key.
   * @param releaseHold - The revisions half.
   */
  public readonly keepInSync = async (routeKey: string, releaseHold: () => Promise<void>): Promise<void> => {
    const { routeId } = await resolveRouteKeys(routeKey);
    const row = await getProjectFileSystemConfig(routeId);
    const marked = row?.separating;
    if (marked !== undefined) {
      await abandonWorkingCopySeparation(routeId, marked.projectId);
    }
    await releaseHold();
    try {
      await keepWorkingCopyInSync(routeId);
    } catch (error) {
      console.warn('[ProjectManager] the copy was kept in sync; its row could not be settled', error);
    }
    this.#rowChanged(routeKey);
  };

  /**
   * Move a project to the Trash.
   *
   * @param projectId - The project.
   * @returns Whether a library row was actually trashed — a vanished row is not a success (DF3).
   */
  public readonly trashProject = async (projectId: string): Promise<boolean> => {
    await this.#host.whenDiscoveryReady();
    const worker = await this.#host.readiedWorker();
    /* The route's own library row (audit row 14), by the route row's key. */
    const { routeId } = await resolveRouteKeys(projectId);
    const trashed = await worker.trashProject(routeId);
    if (trashed?.deletedAt === undefined) {
      this.#rowChanged(projectId);
      return false;
    }
    const fileManager = await this.#host.facade();
    await writeProjectLibraryFile(fileManager.recordFiles, projectId, { deletedAt: trashed.deletedAt });
    this.#host.noteLibraryChanged();
    this.#rowChanged(projectId);
    return true;
  };

  /**
   * Bring a project back from the Trash.
   *
   * @param projectId - The project.
   * @returns Whether a library row was restored.
   */
  public readonly restoreProject = async (projectId: string): Promise<boolean> => {
    await this.#host.whenDiscoveryReady();
    const worker = await this.#host.readiedWorker();
    /* The route's own library row (audit row 14), by the route row's key. */
    const { routeId } = await resolveRouteKeys(projectId);
    const restored = await worker.restoreProject(routeId);
    if (!restored) {
      this.#rowChanged(projectId);
      return false;
    }
    const fileManager = await this.#host.facade();
    await writeProjectLibraryFile(fileManager.recordFiles, projectId, {});
    this.#host.noteLibraryChanged();
    this.#rowChanged(projectId);
    return true;
  };

  /**
   * Delete one exact directory of a project for good, through a journaled operation: the copy the person chose by its
   * locator, or else the one the project's route binds. Every other directory that carries the id is untouched, and
   * while one does, so is the device state keyed by the id; the last copy's delete removes that state too.
   *
   * @param projectId - The project.
   * @param locator - The copy to delete. While another directory carries the id, the project need not be in the Trash.
   * @returns `deleted`, or `cancelled` when the authority found no other copy holding the id once the journal had waived
   *   the Trash for one (FW3, the operator's "cancel and say so"): nothing was removed and the project stays as it was.
   */
  public readonly permanentlyDeleteProject = async (
    projectId: string,
    locator?: ProjectLocator,
  ): Promise<PermanentDeleteOutcome> => {
    await this.#host.whenDiscoveryReady();
    const worker = await this.#host.readiedWorker();
    const keys = await resolveRouteKeys(projectId);
    /* Rule 4: a row this tab replays for the project settles first, so the locator is read after it. */
    const mutation = await this.#host.beginMutation(keys.projectId, { gated: true });
    let operation: PendingProjectOperation | undefined;
    let survives = false;
    try {
      const target = await this.#discoverPermanentDeleteStorage(projectId, locator);
      survives = target.survives;
      /* The journal names the route beside the project (project identity W2): a cancelled delete finds its row by it. */
      const { routeId } = keys;
      const operationId = await (survives
        ? worker.beginPermanentDeleteProject(keys.projectId, target.storage, { routeId, copy: true })
        : worker.beginPermanentDeleteProject(keys.projectId, target.storage, { routeId }));
      const pendingOperations = await worker.getPendingProjectOperations();
      operation = pendingOperations.find((candidate) => candidate.operationId === operationId);
      if (!operation) {
        throw new Error(`Pending project operation not found: ${operationId}`);
      }
    } catch (error) {
      mutation.abandon();
      throw error;
    }
    mutation.journaled(operation);
    const committed = await mutation.apply(operation, worker);
    if (committed.status === 'cancelled') {
      /* Nothing was removed: the project, its state and its route stay, and its queries are read again. */
      this.#host.invalidateProject(projectId);
      return committed;
    }
    this.#host.noteLibraryChanged();
    /* The settled row moved the epoch and owes the pass that drops the card (fast-path blueprint FW1). */
    if (survives) {
      // Another copy keeps the project: its queries are read again, from the copy the route binds now.
      this.#host.invalidateProject(projectId);
    } else {
      this.#host.forgetProject(projectId);
    }
    return { status: 'deleted' };
  };

  /**
   * Give an `adoption-required` directory an identity so it becomes a real project (R11): the id its route last bound
   * when no other directory carries it, otherwise a fresh one. The authority decides, under that id's project lock and
   * from storage (`verifyAbsent`), never from a listing (fast-path FW2, index-contract review A1).
   *
   * @param locator - The directory.
   * @returns The adopted project.
   */
  public readonly adoptProject = async (locator: ProjectLocator): Promise<Project> => {
    await this.#host.whenDiscoveryReady();
    // The route that last bound this directory keys its chats, library row and
    // editor state: the authority restores that id unless another directory now carries it (R6).
    // `verifyAbsent` stays (W7 decision): restoring an id another directory carries would make this directory a
    // second working copy the person did not ask for, so the authority mints a fresh id then.
    const configs = await getAllProjectFileSystemConfigs();
    const rememberedRow = configs.find((config) => routeBindsLocator(config, locator));
    const fileManager = await this.#host.facade();
    const manifest = await fileManager.client.adoptProjectDirectory(
      locator,
      rememberedRow === undefined ? undefined : { id: rememberedRow.projectId },
    );
    // The next discovery pass reconciles the rows from the manifest now on disk: the row naming this directory is
    // kept when it holds the adopted id, otherwise dropped and a row registered, so nothing else is written here.
    this.#host.invalidateListing();
    /* A listed project's id is its row's key; a fresh id has no row until that pass, so its project id stands in
     * (no caller reads it today; open by id resolves a project by its project id, never this key). */
    return {
      ...manifest.manifest,
      id: rememberedRow?.projectId === manifest.projectId ? rememberedRow.workingCopyId : manifest.projectId,
    };
  };

  /**
   * Refuse a delete while the project is not quiescent (row L7): running work, or a chat whose history cannot be
   * verified. A live project is verified through its session: every stored chat observed and caught up, and no live run
   * a close would cut. Any other project, a trashed one included, is verified headlessly from its durable chat logs under
   * a lease (W30), so it need not be restored or opened.
   *
   * @param projectId - The project.
   */
  public readonly verifyProjectQuiescent = async (projectId: string): Promise<void> => {
    if (selectProjectLive(this.#sessions().getSnapshot(), projectId)) {
      await this.#verifyLiveProjectQuiescent(projectId);
      return;
    }
    const lease = await this.leaseQuiescentProject(projectId);
    lease.release();
  };

  /**
   * Hold a project that has no live session quiescent (W30, row L7): take every stored chat's log lease, so no tab can
   * open a chat writer, and read each log headlessly while it is held. A run that has not ended refuses, with its
   * reason; so does a chat another tab still leads. The caller releases the lease once its irreversible step is done.
   *
   * @param projectId - The project, closed in this tab.
   * @returns The held lease: `lost` once a peer stole a chat's lock, `release` to end it.
   */
  public readonly leaseQuiescentProject = async (
    projectId: string,
  ): Promise<Readonly<{ lost: () => boolean; release: () => void }>> => {
    if (selectProjectLive(this.#sessions().getSnapshot(), projectId)) {
      throw new Error('Close this project before deleting it.');
    }
    const { routeId } = await resolveRouteKeys(projectId);
    const chats = await this.#storedChatsOf(routeId);
    if (chats.length === 0) {
      return { lost: () => false, release: () => undefined };
    }
    const { leaseSettledChatLogs } = await loadCode(async () => {
      const { leaseSettledChatLogs } = await import('#runtime/project-library-chat-logs.js');
      return { leaseSettledChatLogs };
    });
    return leaseSettledChatLogs({
      projectId,
      chats,
      readLog: async (chatId) =>
        this.#host.readChats(async (source) => source.readChatLog(routeId, chatId), routeId, { retry: false }),
    });
  };

  /**
   * Close the project's live session, for a person's delete or directory change: resolves once the registry has
   * dropped it, at once when it holds none.
   *
   * @param projectId - The project.
   */
  public readonly closeProjectSession = async (projectId: string): Promise<void> => {
    const sessions = this.#sessions();
    if (!selectProjectLive(sessions.getSnapshot(), projectId)) {
      return;
    }
    await new Promise<void>((resolve) => {
      const subscription = sessions.subscribe((snapshot) => {
        if (!selectProjectLive(snapshot, projectId)) {
          subscription.unsubscribe();
          resolve();
        }
      });
      sessions.send({ type: 'close', projectId, reason: 'user' });
    });
  };

  /** Every chat one working copy stores, archived ones included. */
  async #storedChatsOf(workingCopyId: WorkingCopyId): Promise<readonly Chat[]> {
    return this.#host.readChats(
      async (source) => source.getChatsForResource(workingCopyId, { includeDeleted: true }),
      workingCopyId,
      /* The person's read is not asked again when its records are replaced, as the hook's own read was not. */
      { retry: false },
    );
  }

  async #verifyLiveProjectQuiescent(projectId: string): Promise<void> {
    const chatSessions = this.#chatSessions();
    const { routeId } = await resolveRouteKeys(projectId);
    const chats = await this.#storedChatsOf(routeId);
    const observed = new Set(chatSessions.observedChatIdsOf(projectId));
    if (
      chats.some((chat: Chat) => {
        const projection = chatSessions.getProjection(chat.id);
        return !observed.has(chat.id) || projection === undefined || !this.#host.services.isCaughtUp(projection);
      })
    ) {
      throw new Error('Wait for every chat history to load before deleting this project.');
    }
    const plan = await chatSessions.getProjectClosePlan(projectId);
    if (plan.liveChatIds.length > 0) {
      throw new Error('This project has running work. Stop it and wait for the chat log to settle before deleting.');
    }
  }

  #sessions(): ProjectLibrarySessions {
    const sessions = this.#host.sessions();
    if (sessions === undefined) {
      throw new Error('The project library was built without the sessions registry');
    }
    return sessions;
  }

  #chatSessions(): ProjectLibraryChatSessions<Projection> {
    const chatSessions = this.#host.chatSessions();
    if (chatSessions === undefined) {
      throw new Error('The project library was built without the chat store');
    }
    return chatSessions;
  }

  /** The listing and the project's own queries are read again (D9: only the library writes them). */
  #projectChanged(projectId: string): void {
    void this.#host.invalidateProjectListing();
    this.#host.invalidateProject(projectId);
  }

  /**
   * Only the project's library row moved (the Trash): the listing is enriched again from the current pass, with no
   * scan, and the project's own queries are read again (fast-path blueprint FW1).
   */
  #rowChanged(projectId: string): void {
    void this.#host.refreshListingRows();
    this.#host.invalidateProject(projectId);
  }

  async #importStagingOwners(): Promise<string[]> {
    const worker = await this.#host.readiedWorker();
    const operations = await worker.getPendingProjectOperations();
    return operations.flatMap((operation) =>
      operation.kind === 'create' && operation.staging !== undefined ? [operation.staging.operationId] : [],
    );
  }

  /**
   * Find the one directory a permanent delete removes, and whether another copy proves that it need not be in the
   * Trash (fast-path FW3, steps 2 and 3): target, probe, then a root-status check.
   *
   * - Target: the copy at `locator`, or with none the copy the route binds, or the only copy, from the current pass
   *   (`discover` with `reuse`, no scan). The authority checks once more, under the project and physical locks, that it
   *   still carries the id before it removes anything.
   * - Probe: every other known location of the id, the pass's copies and the route's directory together with the
   *   authority's own (`known`), each read now under the project's locks. `survives` is true only when one of them
   *   holds the id. The pass is the discovery index, which nominates and never proves; `vacant` and `unknown` prove
   *   nothing, and the delete stays a sole copy's, which asks for the Trash.
   * - Root status: with no copy proven, a root the pass could not observe may hold one, so the delete is refused as
   *   today. With a copy proven, an unrelated folder that is away is no reason to refuse. A root that is one folder with
   *   a root the pass read completely (`aliasOf`) was observed through that root, and is no reason either.
   *
   * The proof is the authority's read now; the journal is written after it. The authority proves a surviving copy again
   * under `project:<id>` before it removes the target and refuses when none holds the id (`copy-unproven`), so another
   * tab's delete of that copy in between cannot leave the id with none (copy proof held through the journal).
   */
  async #discoverPermanentDeleteStorage(
    projectId: string,
    locator: ProjectLocator | undefined,
  ): Promise<Readonly<{ storage: PendingProjectStorage; survives: boolean }>> {
    const configured = await getProjectFileSystemConfig(projectId);
    if (locator === undefined && (configured === undefined || configured.backend === 'memory')) {
      throw new Error(`Project locator unavailable: ${projectId}`);
    }
    const keys = await resolveRouteKeys(projectId);
    const fileManager = await this.#host.facade();
    const pass = await this.#host.discover({ reuse: true });
    const target = this.#permanentDeleteTarget({ projectId: keys.projectId, locator, configured }, pass);
    const routed = configured === undefined || configured.backend === 'memory' ? undefined : routeLocatorOf(configured);
    /* A copy another delete is removing proves nothing (review M2); an authority from before FW3 refuses the probe,
     * which proves nothing either, so the Trash check applies (review m3). */
    const exclude = await pendingDeleteExclusions(await this.#host.readiedWorker(), {
      failed: this.#host.failedDeletes(),
    });
    let locations: readonly ProjectProbeLocation[] = [];
    try {
      ({ locations } = await fileManager.client.probeProjectDirectories({
        projectId: keys.projectId,
        locators: [
          ...projectOccurrences(pass, keys.projectId).map((occurrence) => occurrence.locator),
          ...(routed === undefined ? [] : [routed]),
        ],
        known: true,
        except: { storageRootKey: target.locator.storageRootKey, relativeDirectory: target.locator.relativeDirectory },
        ...(exclude.length === 0 ? {} : { exclude }),
      }));
    } catch (error) {
      /* Only an authority from before FW3, which does not serve the probe, proves nothing here (review N3). */
      if (!isProbeNotServed(error)) {
        throw error;
      }
    }
    const survives = locations.some(
      ({ locator: other, status }) =>
        status === 'held' &&
        (other.storageRootKey !== target.locator.storageRootKey ||
          other.relativeDirectory !== target.locator.relativeDirectory),
    );
    /* A root that is one folder with a root the pass read completely is observed through it (project identity OQ10): it
     * stays out of the check. Its own rows are still never judged gone, since it is not `complete`. */
    const completeRoots = new Set(
      pass.roots.filter((root) => root.status === 'complete').map((root) => persistentStorageRootKey(root.root)),
    );
    const unobserved = pass.roots.some(
      (root) => root.status === 'inaccessible' && (root.aliasOf === undefined || !completeRoots.has(root.aliasOf)),
    );
    if (!survives && unobserved) {
      throw new Error(`Project storage is not completely observable: ${projectId}`);
    }
    return { storage: locatorToPendingStorage(target.locator), survives };
  }

  /**
   * The occurrence a permanent delete targets in `discovery`, once its root is observed: the copy at `locator`, the
   * copy the route binds, or the only copy.
   */
  #permanentDeleteTarget(
    {
      projectId,
      locator,
      configured,
    }: Readonly<{
      projectId: string;
      locator: ProjectLocator | undefined;
      configured: Awaited<ReturnType<typeof getProjectFileSystemConfig>>;
    }>,
    discovery: LibraryDiscoveryResult,
  ): ProjectOccurrence {
    const targetRoot =
      locator?.storageRootKey ??
      (configured === undefined || configured.backend === 'memory' ? undefined : persistentStorageRootKey(configured));
    const targetRootStatus = discovery.roots.find((root) => persistentStorageRootKey(root.root) === targetRoot);
    if (targetRootStatus?.status !== 'complete') {
      throw new Error(`Project storage is not completely observable: ${projectId}`);
    }
    const occurrences = projectOccurrences(discovery, projectId);
    const target =
      locator === undefined
        ? (occurrences.find((occurrence) => routeBindsLocator(configured, occurrence.locator)) ??
          (occurrences.length === 1 ? occurrences[0] : undefined))
        : occurrences.find(
            (occurrence) =>
              occurrence.locator.storageRootKey === locator.storageRootKey &&
              occurrence.locator.relativeDirectory === locator.relativeDirectory,
          );
    if (target === undefined) {
      throw new Error(
        locator === undefined
          ? `Choose which copy of the project to delete: ${projectId}`
          : `This folder no longer holds the project: ${projectId}`,
      );
    }
    return target;
  }

  /**
   * Release the rows a cleared browser left behind for a project id (R14).
   *
   * The route config, editor layout and library state are keyed by the id and
   * survive the browser deleting every file, so re-importing the same project
   * met "already on this device" with nothing in the library to open. Only a
   * Home route whose folder is proven to hold no file is released; its rows go
   * the way the discovery sweep removes an orphan's, and the import proceeds.
   * Folders on disk, unreadable folders and folders with any file left keep
   * the refusal.
   */
  async #releaseOrphanedProjectRoute(projectId: string, worker: ObjectStore): Promise<void> {
    /* Every working copy of the id must be such a husk: one copy with files left is the project on this device. */
    const rows = await getWorkingCopiesOfProject(projectId);
    const fileManager = await this.#host.facade();
    if (rows.length === 0) {
      return;
    }
    for (const row of rows) {
      // oxlint-disable-next-line no-await-in-loop -- a project has a copy or two here, each stopping at its first file.
      if (!(await isOrphanedProjectRoute(row, fileManager.scopedStorage))) {
        return;
      }
    }
    /* An identity naming the project elsewhere is not an orphan: releasing its route would let this import create a
     * second copy. Storage proves it, every directory read under the project's lock; a root that is not available, or
     * a read that failed, keeps the refusal (fast-path FW2, index-contract review A1). */
    const absence = await fileManager.client.verifyAbsent(projectIdSchema.parse(projectId));
    if (absence.status !== 'absent') {
      return;
    }
    /* Each released row's device state, by its own key. */
    for (const row of rows) {
      // oxlint-disable-next-line no-await-in-loop -- one row's state, then its row, as discovery drops a row.
      await worker.deleteProjectResources(row.workingCopyId);
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await deleteProjectFileSystemConfig(row.workingCopyId);
    }
    await fileManager.workspace.syncProjectRoots();
  }

  /**
   * The name a kernel create takes: the caller's, or one generated from the initial message. Started before the
   * create's other awaits and awaited only where the name is needed (C1), so the request overlaps them. Never rejects.
   */
  async #projectName(
    options: CreateProjectOptions,
    projectId: string,
    naming: ProjectNaming | undefined,
  ): Promise<string> {
    /* A create from data keeps its own manifest, and so its own name. */
    if (!('kernel' in options)) {
      return options.project.name;
    }
    const { projectName, initialMessage } = options;
    if (projectName) {
      return projectName;
    }
    if (!initialMessage || naming === undefined) {
      return defaultProjectName;
    }
    try {
      const fileManager = await this.#host.facade();
      const generated = await naming.generate({
        projectId,
        text: initialMessage.content,
        imageUrls: await namingImageUrls(fileManager.recordFiles, initialMessage),
      });
      /* The reply is a model's text, not a name: only its first line, fitted to the manifest, is kept. */
      return projectNameFromReply(generated) || defaultProjectName;
    } catch {
      /* Naming is a courtesy from the API, not a prerequisite: with the API unreachable (a daemon-served page, desktop
       * offline) the project is still created, under the same default an empty suggestion gets. */
      return defaultProjectName;
    }
  }

  /** The manifest, files and kernel a create starts from: a kernel template, or the caller's own data. */
  async #projectSource(
    options: CreateProjectOptions,
    projectName: Promise<string>,
  ): Promise<
    Readonly<{
      projectData: Omit<ProjectManifest, '$schema'>;
      files: Record<string, { content: Uint8Array<ArrayBuffer>; mode?: '100644' | '100755' }>;
      kernel: KernelProvider | undefined;
    }>
  > {
    if (!('kernel' in options)) {
      // CreateProjectFromData: Use provided project data and files
      return { projectData: options.project, files: options.files, kernel: undefined };
    }
    const { projectTemplates: templates } = this.#host.services;
    if (options.kernel === 'auto') {
      return { projectData: templates.createEntrylessProject(await projectName), files: {}, kernel: undefined };
    }
    const { kernel } = options;
    const { mainFile: mainFileName, emptyCode, ecosystem } = templates.getKernelOption(kernel);
    /* The template reads run while the name is still being generated. */
    const dependencies = await templates.getKernelDependencies(kernel);
    const template = await templates.getKernelProjectTemplate(kernel);
    const { projectData, files } = templates.createInitialProject({
      projectName: await projectName,
      mainFileName,
      emptyCodeContent: encodeTextFile(emptyCode),
      ecosystem,
      dependencies,
      template,
    });
    return { projectData, files, kernel };
  }

  async #createProjectOnce(options: CreateProjectOptions, naming: ProjectNaming | undefined): Promise<CreatedProject> {
    /* The id is a directory here and a repository name on the Tau Hosted
       Remote, so a supplied one is checked against the same rule a minted one
       satisfies — before anything is readied, allocated or written (W18 DEF-2). */
    if (options.id !== undefined && !projectIdSchema.safeParse(options.id).success) {
      throw new Error(`Not a project id: ${options.id}`);
    }
    /* A supplied id this device already holds a working copy of is refused (review R4). The *From Tau Cloud* row is
       offered from a cached listing against an asynchronous discovery pass, so the same row can be clicked twice; two
       working copies of one project are legal since W7, but a second made by a double click is not what the person
       asked for. A second copy on purpose is asked for by name: *Download another copy* (OQ5). */
    const heldCopies = options.id === undefined ? [] : await getWorkingCopiesOfProject(options.id);
    const besides = new Set(options.anotherCopy?.besides ?? []);
    if (heldCopies.length !== besides.size || heldCopies.some((copy) => !besides.has(copy.workingCopyId))) {
      throw new Error(
        options.anotherCopy === undefined
          ? 'This project is already on this device.'
          : 'This project’s copies on this device changed while it was opening. Open it again.',
      );
    }
    const projectId = options.id === undefined ? generateProjectId() : projectKeySchema.parse(options.id);
    /* Every new row's key is minted (OQ3): the row, its library state, layout and chats are stored under it. */
    const workingCopyId = generateWorkingCopyId();
    /* C1: the name request starts first and is awaited only where the name is needed, so it overlaps the worker's
       readiness, the storage resolution and the template reads. */
    const projectName = this.#projectName(options, projectId, naming);

    const worker = await this.#host.readiedWorker();

    const { location, storageRoot, workspaceSlug } = await resolveCreationStorage(options.location);

    const source = await this.#projectSource(options, projectName);
    const { projectData, kernel } = source;
    let { files } = source;

    /* A6: a project born here, with no remote of its own, asks its first open to mint the Start version, V1. A
       caller that supplies the id brings history of its own (a Tau Cloud open, a linked GitHub import). */
    if (options.id === undefined) {
      files = {
        ...files,
        [startRecordPath]: {
          content: serializeStartRecord('kernel' in options ? 'created' : (options.origin ?? 'created')),
        },
      };
    }

    const manifest = projectToManifest(projectData);
    const fileManager = await this.#host.facade();
    /* An import written straight into its project directory commits there; anything else allocates now. */
    const stagedBasePath = 'staging' in options ? options.staging?.providerBasePath : undefined;
    const providerBasePath =
      stagedBasePath ?? (await allocateProjectBasePath(fileManager.client, storageRoot, manifest.name));
    const pendingStorage: PendingProjectStorage = { ...storageRoot, providerBasePath };

    // The initial homepage prompt remains a normal pending user message
    // for display purposes. The permission to run it automatically after
    // route hydration is separate one-shot command state on the chat row.
    const initialUserMessage = options.initialMessage
      ? this.#host.services.buildUserMessage({
          text: options.initialMessage.content,
          attachments: options.initialMessage.attachments,
        })
      : undefined;
    const chatMessages = initialUserMessage ? [initialUserMessage] : [];
    const startupRequest: Chat['startupRequest'] | undefined = initialUserMessage
      ? {
          id: generatePrefixedId(idPrefix.request),
          kind: 'regenerate-tail',
          messageId: initialUserMessage.id,
          message: initialUserMessage,
          source: 'homepage-initial-message',
          createdAt: Date.now(),
        }
      : undefined;

    const chatName = options.chatName ?? (options.initialMessage ? 'Initial design' : 'Initial chat');

    // Seed the chat row with chat-scoped active model + kernel so a
    // cookie change in another tab does not mutate the active selection
    // for this freshly-created chat. Defaults to the kernel chosen by
    // the creation flow when not explicitly supplied. The chat store keeps
    // only the portable execution; a device-relative placement is kept for
    // this device below (XD2).
    const seededActiveExecution = options.activeExecution;
    const seededActiveKernel = options.activeKernel ?? kernel;

    /* Rule 4: a supplied id waits while this tab replays a row of it; a minted one cannot be held by any row. */
    const mutation = await this.#host.beginMutation(projectId, { gated: options.id !== undefined });
    /* D19: a project born with no remote backs up to Tau Cloud from its first revision — a template, a fork, a file or
       zip import. A caller that supplies the id is adopting an identity that has a remote of its own (a Tau Cloud open,
       a linked GitHub import): only a Tau Cloud open says so, with `open`. Kept on the row's key before the worker
       journals the create (audit row 19): the journal can outlive a page that closes before it hears back, and its
       replay commits the stub this intent belongs to. The session decides once it knows the account (W11). */
    const cloudIntent = options.id === undefined ? 'default' : options.cloudIntent === 'open' ? 'open' : undefined;
    if (cloudIntent !== undefined) {
      this.#host.services.cloudIntent.set(workingCopyId, cloudIntent, projectId);
    }
    // Single atomic call to create project + chat + Editor state
    const operation = await worker
      .prepareProjectCreation({
        manifest,
        projectId,
        /* The created row's minted key, which its library row and layout are stored under and its commit registers. */
        workingCopyId,
        ...(options.chat === false
          ? {}
          : {
              chat: {
                name: chatName,
                messages: chatMessages,
                activeExecution: seededActiveExecution,
                activeKernel: seededActiveKernel,
                /* A project created under Auto seeds its first chat with `auto` (blueprint D2). */
                ...('kernel' in options && options.kernel === 'auto' ? { kernelPreference: 'auto' } : {}),
                ...(startupRequest ? { startupRequest } : {}),
              },
              ...attachmentSourceOf(options),
            }),
        editorState: options.editorState,
        deferInitialView: 'project' in options && options.deferInitialView,
        files,
        ...('staging' in options && options.staging !== undefined
          ? {
              staging: { operationId: options.staging.operationId },
              seedWorkbench: options.staging.carriesWorkbenchLayout !== true,
              ...(options.staging.manifestBytes === undefined ? {} : { manifestBytes: options.staging.manifestBytes }),
            }
          : {}),
        storage: pendingStorage,
      })
      .catch((error: unknown) => {
        mutation.abandon();
        /* The intent stays: a failed answer can come after the worker journaled the create (a transport that failed
           once the journal was written), and that journal's replay commits the stub that needs it. An intent under a
           minted key nothing journaled names no copy and is harmless. */
        throw error;
      });
    mutation.journaled(operation);
    await mutation.apply(operation, worker);
    if (operation.chat !== undefined) {
      /* Device state of the working copy, by its row's key. */
      await rememberChatPlacement(fileManager.recordFiles, {
        projectId: operation.library.workingCopyId,
        chatId: operation.chat.id,
        execution: seededActiveExecution,
      });
      if (chatMessages.length === 0) {
        // Created empty here: its lane shows the empty state at once, not after its log answers (A12, I21).
        this.#host.chatSessions()?.noteCreatedEmpty(operation.library.workingCopyId, operation.chat.id);
      }
    }
    /* Route callers navigate with the returned slugs immediately. Publish
     * the completed filesystem commit to every active project-list query
     * before that navigation can ask the sole slug resolver for its id. */
    /* The row's settle moved the epoch and started the pass after the commit; this refetch joins it. */
    await this.#host.invalidateProjectListing();
    try {
      await setProjectCreationLocation(location);
    } catch (error) {
      console.warn('[ProjectManager] failed to persist project creation location', error);
    }

    return {
      ...operation.manifest,
      id: operation.library.workingCopyId,
      projectId,
      slugs: { workspaceSlug, projectSlug: directorySlug(providerBasePath) },
    };
  }

  /** Steps 3 to 6 of a separation, from a marked row; see `makeSeparateProject`. `undefined` when it was given up. */
  async #finishSeparation(row: WorkingCopyRow): Promise<WorkingCopyRow | undefined> {
    const separating = row.separating!;
    const becomes = separating.projectId;
    const key = row.workingCopyId;
    const fileManager = await this.#host.facade();
    const identityPath = `/projects/${key}/${projectIdentityPath}`;
    const named = await fileManager.recordFiles
      .readFile(identityPath)
      .then((bytes) => parseProjectIdentityBytes(bytes).projectId)
      .catch(() => undefined);
    if (named !== becomes) {
      if (named !== undefined && named !== row.projectId) {
        throw new Error(`This folder holds another project now; its separation was not finished: ${key}`);
      }
      /* The identity is written only while the copy's own hold record names this separation (W9 review H1): without
       * it, Keep in sync (or another client) released the copy to its original's cloud remote. A directory that is
       * gone is never written into (M3). Either way the separation is given up: the mark goes, the row keeps its
       * project and key, nothing is released, and a drop a pass planned for a gone directory applies. */
      /* A memory row is never held (W9 review N7): no discovery pass reads it, so it is never found a byte copy, and
       * `makeSeparateProject` refuses it, so its revisions never write a hold record. A mark on one is never owed and
       * is given up, as one whose record no longer names it is: nothing is written without the H1 check. */
      const onDisk =
        row.backend === 'memory'
          ? undefined
          : await readSeparationOnDisk(fileManager.scopedStorage, routeLocatorOf(row));
      if (onDisk === undefined || onDisk.gone || onDisk.separated !== becomes) {
        await abandonWorkingCopySeparation(key, becomes);
        return undefined;
      }
      await fileManager.recordFiles.writeFile(
        identityPath,
        serializeProjectIdentity({ version: 1, projectId: becomes }),
      );
    }
    const chatStore = this.#host.chatStore();
    for (const chat of (await chatStore?.getChatsForResource(key, { includeDeleted: true })) ?? []) {
      if (chat.resourceId !== becomes) {
        // oxlint-disable-next-line no-await-in-loop -- one chat record after another, as the store writes them.
        await chatStore?.updateChat(key, chat.id, { resourceId: becomes });
      }
    }
    const worker = await this.#host.readiedWorker();
    const next = separating.workingCopyId ?? key;
    /* Written under the next key before the row moves there, so a row never names a key with no library state. */
    const state = await worker.getProjectLibraryState(key);
    if (state !== undefined) {
      await worker.createProjectLibraryState({ ...state, workingCopyId: next, projectId: becomes });
    }
    if (next !== key) {
      const layout = await worker.getEditorState(key);
      if (layout !== undefined) {
        await worker.updateEditorState({ ...layout, workingCopyId: next });
      }
    }
    const separated = await separateWorkingCopy(key, separating);
    if (separated === undefined) {
      throw new Error(`Project locator not found: ${key}`);
    }
    if (next !== key) {
      await this.#releaseSeparatedKey(key, next);
    }
    return separated;
  }

  /**
   * Step 6 of a separation (OQ22): the old key of a migrated row now names a project this directory left, so nothing
   * of it is kept. Its library state and layout moved before the row did; what it still holds goes as a permanent
   * delete's key goes, and the record of it is settled. A key a row holds again is never released.
   */
  async #releaseSeparatedKey(from: WorkingCopyId, to: WorkingCopyId): Promise<void> {
    const worker = await this.#host.readiedWorker();
    const stillHeld = await getHeldWorkingCopyKeys([from]);
    if (stillHeld.has(from)) {
      await settleUpgradeDroppedWorkingCopies([from]);
      return;
    }
    /* A crash between the row's move and this release: the state is still under the old key, so it moves first. */
    const [state, moved] = await Promise.all([worker.getProjectLibraryState(from), worker.getProjectLibraryState(to)]);
    if (state !== undefined && moved === undefined) {
      const row = await getProjectFileSystemConfig(to);
      if (row !== undefined) {
        await worker.createProjectLibraryState({ ...state, workingCopyId: to, projectId: row.projectId });
      }
    }
    await this.#host.releaseCopyState(from);
    await settleUpgradeDroppedWorkingCopies([from]);
  }
}
