/**
 * The project library's storage calls (app state orchestration charter D9, D10; plan § 4 A3b; inventory L1, L2, L5,
 * L8).
 *
 * These are the reads and writes `ProjectManagerProvider` made inside its discovery, recovery and route-access loops,
 * moved out of React unchanged so the library's three machines can call them as ports: one discovery pass in three
 * steps (`scanDiscovery`, `planDiscovery`, `applyDiscovery`), the commit of a pending project operation
 * (`commitPendingProjectOperation`), the reads route access makes, and the listing a pass is enriched into. Each takes
 * the root file manager's facade, which still comes from React through the library's binding until A4b builds it
 * over `rootFiles`. Nothing here holds state: the sequencing and the fences are the machines'. The facade, the
 * object-store worker and the chat store arrive as arguments typed by `#types/project-library-io.types`, which the
 * app's concrete values satisfy.
 *
 * @module
 */
import { operationIdSchema } from '@taucad/project-core/operation-id';
import type { ChatId } from '@taucad/project-core/chat-id';
import type {
  LibraryDiscoveryEntry,
  LibraryDiscoveryResult,
  RouteDiscoveryResult,
} from '#types/library-discovery.types.js';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { workspaceIdSchema } from '@taucad/project-core/workspace-id';
import type { WorkspaceId } from '@taucad/project-core/workspace-id';
import { declaresManifest } from '@taucad/ui-core/utils/project-manifest-equivalence';
import type { QueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { serializeProjectManifest } from '@taucad/types';
import type { ProjectDirectoryProbe, ProjectLocator, StorageRootConfig, WorkspaceScope } from '@taucad/filesystem';
import { resolveStorageRootKey } from '@taucad/filesystem/storage-root-key';
import type { FileSystemClient, ScopedStorageClient } from '@taucad/fs-client/file-system-client';
import { consumableBytes } from '@taucad/fs-bridge';
import type { CadAgentExecution, Chat } from '@taucad/chat';
import { composerRecordPaths, createComposerRecordStore } from '@taucad/chat-ui/db/composer-record-store';
import { chatPlacementOf } from '@taucad/chat-ui/utils/chat-execution';
import { writeChatPlacement } from '@taucad/chat-ui/db/chat-placements';
import { attachmentReferencesOf } from '@taucad/chat-ui/utils/message-attachments';
import { createAttachmentStore, createChatAttachmentStore, isNotFound } from '@taucad/chat-ui/db/attachment-store';
import type { AttachmentStore } from '@taucad/chat-ui/db/attachment-store';
import { WorkspaceDirectoryRequiredError } from '@taucad/ui-core/filesystem/workspace-errors';
import { allocateProjectDirectorySlug } from '@taucad/ui-core/utils/project-directory.utils';
import { readLocalProjectOpenPerformance } from '@taucad/ui-core/lib/project-open-performance';
import {
  applyProjectFileSystemConfigChanges,
  checkHandlePermission,
  deleteProjectFileSystemConfig,
  getAllProjectFileSystemConfigs,
  getHeldWorkingCopyKeys,
  getProjectFileSystemConfig,
  getUpgradeDroppedWorkingCopies,
  getWorkingCopyRows,
  getWorkingCopiesOfProject,
  getWorkspace,
  getWorkspaceMetadata,
  listWorkspaces,
  pinHomeStorageBackend,
  registerWorkingCopies,
  requestHomeStoragePersistence,
  setWorkingCopyHolds,
  settleUpgradeDroppedWorkingCopies,
} from '@taucad/files-ui/filesystem/handle-store';
import {
  knownWorkingCopy,
  workingCopyLocatorKey,
  workingCopyPlace,
} from '@taucad/files-ui/filesystem/working-copy-row';
import type { CloudHeld, OwnRecordDevices, WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import type {
  ProjectFileSystemConfig,
  Workspace,
  WorkspaceBindingRepair,
  WorkspaceEntry,
  WorkingCopyRegistration,
} from '@taucad/files-ui/filesystem/handle-store';
import {
  detectByteCopy,
  placeKey,
  readCopyEvidence,
  reconcileWorkingCopies,
  rowsToProbe,
} from '#runtime/working-copy-reconciliation.js';
import type { CopyEvidence, ReconcileInput, RowProbe, ValidEntry } from '#runtime/working-copy-reconciliation.js';
import { directoryPicker } from '@taucad/files-ui/constants/browser.constants';
import { nodeHomeRoot } from '@taucad/files-ui/filesystem/desktop-bridge';
import { nodeHost } from '@taucad/files-ui/filesystem/node-host';
import { appMetaConfig } from '@taucad/ui-core/constants/meta.constants';
import type {
  PendingProjectOperation,
  PendingProjectRecovery,
  PendingProjectRecoveryReason,
  SoleCopyCancellation,
  PendingProjectStorage,
} from '#types/pending-project-operation.types.js';
import { permanentDeleteRouteKeys, recoveryRouteKeys } from '#types/pending-project-operation.types.js';
import type {
  ProjectLibraryEntry,
  ProjectLibraryState,
  ProjectLibraryStateLocator,
} from '#types/project-library.types.js';
import { routeKeysOf } from '#types/project-library.types.js';
import { projectSlugsOf } from '@taucad/files-ui/utils/project-url.utils';
import type { DiscoveryPlan, DiscoveryWrites } from '#machines/library-discovery.machine.js';
import type { RecoveryRowInput, ReplayOutcome } from '#machines/library-recovery.machine.js';
import type {
  ProjectLibraryChatRecords,
  ProjectLibraryFileManager,
  ProjectLibraryObjectStore,
} from '#types/project-library-io.types.js';
import type { JournaledOperationId, JournaledWorkspaceId } from '#types/journal-ids.js';

export type ProjectDiscoveryConflict =
  | Extract<LibraryDiscoveryEntry, { status: 'adoption-required' }>
  | Extract<LibraryDiscoveryEntry, { status: 'route-blocked' }>
  | Extract<LibraryDiscoveryEntry, { status: 'invalid' }>;

export type WorkspaceBindingRepairGroup = {
  readonly canonicalWorkspaceId: WorkspaceId;
  readonly workspaceName: string;
  readonly projectCount: number;
};

export type ProjectListing = {
  readonly projects: readonly ProjectLibraryEntry[];
  readonly conflicts: readonly ProjectDiscoveryConflict[];
  readonly recoveries: readonly PendingProjectRecovery[];
  readonly workspaceBindingRepairs: readonly WorkspaceBindingRepairGroup[];
  /**
   * The working copies this device has a row for that the pass did not list because their folder is away: the pass
   * found the row's root inaccessible, or the root is not configured here (OQ5). Only these are "not connected".
   */
  readonly awayCopies?: readonly AwayCopyEntry[];
  /**
   * The working copies this device has a row for that the pass did not list for any other reason: a root the pass read
   * whose directory is invalid, needs adoption, is route-blocked, is hidden by an unfinished operation (DF11), or was
   * not found. Why is not known here, so such a copy is never called away and never cloned beside (unknown is never
   * absent).
   */
  readonly unknownCopies?: readonly AwayCopyEntry[];
};

/**
 * A working copy the listing does not hold, named by its place so a cloud row of its project can say where the copy is
 * (project identity blueprint OQ5). Read from the rows the listing already reads.
 *
 * @public
 */
export type AwayCopyEntry = Readonly<{
  workingCopyId: WorkingCopyId;
  projectId: ProjectId;
  place: string;
  /** Its last session ended with changes the cloud had not taken (OQ5). */
  unsyncedAtClose?: true;
  /**
   * An unknown copy whose directory the pass read and found to hold an invalid project, as its bytes determine it (a
   * manifest or identity that is malformed or names another project), not a read that failed. Only such a copy lets
   * the open offer another copy beside it, and only when the person asks (I11).
   */
  invalid?: true;
}>;

/**
 * Whether an invalid discovery entry is a fact about the directory's bytes. A manifest that could not be read and an
 * identity that could not be read or established are uncertainty: the next pass may read them.
 */
const isByteDeterminedInvalid = (entry: LibraryDiscoveryEntry): boolean =>
  entry.status === 'invalid' &&
  entry.issue.code !== 'manifest-unreadable' &&
  entry.issue.code !== 'identity-unavailable';

/**
 * Disk-side library-state recoveries after IndexedDB eviction issued at once. They read through the background lane
 * (FW4), which admits their provider calls a few at a time, so this bounds only the reads queued.
 */
const libraryRecoveryConcurrency = 16;

/**
 * A journaled operation's workspace id, read back unparsed, as the workspace id kind. Every build journaled a workspace
 * row's id; one that does not read names no workspace, so the operation fails as its folder being gone (the error names
 * no workspace then), and the row stays listed for the person to discard.
 *
 * @param workspaceId - The journaled id.
 * @returns The workspace id.
 * @throws {WorkspaceDirectoryRequiredError} `missing` when it is not a workspace id.
 */
const journaledWorkspaceId = (workspaceId: JournaledWorkspaceId): WorkspaceId => {
  const parsed = workspaceIdSchema.safeParse(workspaceId);
  if (!parsed.success) {
    throw new WorkspaceDirectoryRequiredError('missing');
  }
  return parsed.data;
};

export const pendingStorageToConfig = (
  projectId: ProjectId,
  storage: PendingProjectStorage,
): ProjectFileSystemConfig => {
  if (storage.backend === 'webaccess') {
    return {
      projectId,
      backend: storage.backend,
      workspaceId: journaledWorkspaceId(storage.workspaceId),
      providerBasePath: storage.providerBasePath,
    };
  }
  if (storage.backend === 'node') {
    return {
      projectId,
      backend: storage.backend,
      ...(storage.path === undefined ? {} : { path: storage.path }),
      providerBasePath: storage.providerBasePath,
    };
  }
  return { projectId, backend: storage.backend, providerBasePath: storage.providerBasePath };
};

export class PendingProjectRecoveryError extends Error {
  public readonly reason: PendingProjectRecoveryReason;

  public constructor(reason: PendingProjectRecoveryReason, options?: { cause?: unknown }) {
    super(reason, options);
    this.name = 'PendingProjectRecoveryError';
    this.reason = reason;
  }
}

/**
 * Where a pending operation's project lives, as plain data: the backend, the directory and the root that names it. A
 * create or duplicate carries these at its top level beside its files, chats and editor state; only these are copied,
 * so a recovery row never holds the operation's bytes (MC-R5; the A0.4 and A3a risk).
 */
export const pendingOperationStorage = (operation: PendingProjectOperation): PendingProjectStorage => {
  const storage = operation.kind === 'permanent-delete' ? operation.storage : operation;
  if (storage.backend === 'webaccess') {
    return { backend: 'webaccess', workspaceId: storage.workspaceId, providerBasePath: storage.providerBasePath };
  }
  if (storage.backend === 'node') {
    return {
      backend: 'node',
      ...(storage.path === undefined ? {} : { path: storage.path }),
      providerBasePath: storage.providerBasePath,
    };
  }
  return { backend: storage.backend, providerBasePath: storage.providerBasePath };
};

/** One journal row as the recovery machine reads it: its plain-data projection, never the operation itself. */
export const recoveryRowOf = (operation: PendingProjectOperation): RecoveryRowInput => {
  const storage = pendingOperationStorage(operation);
  /* The route the row holds back: a delete's own (a row journaled before it named one is its project's migrated copy),
   * and a create's or duplicate's the key of the library row it writes. A row whose keys do not parse holds none: it
   * lists, fails its own replay, and never takes the journal read down with it. */
  const { routeId, projectId } = recoveryRouteKeys(
    operation.kind === 'permanent-delete'
      ? { routeId: operation.routeId ?? operation.projectId, projectId: operation.projectId }
      : /* Stored data: a create whose project id could not be normalized to its migrated key holds no key. */
        { routeId: operation.library.workingCopyId, projectId: operation.library.projectId },
  );
  return {
    operationId: operation.operationId,
    ...(routeId === undefined ? {} : { routeId }),
    ...(projectId === undefined ? {} : { projectId }),
    kind: operation.kind,
    storage,
    ...(storage.backend === 'webaccess' ? { workspaceId: storage.workspaceId } : {}),
  };
};

const locatorKey = (storageRootKey: string, providerBasePath: string): string =>
  `${storageRootKey}\0${providerBasePath}`;

/**
 * Disk-side mirror of the profile-local library row. IndexedDB is evictable,
 * the workspace folder is not, so trash judgment lives here too.
 */
const projectLibraryFileSchema = z.strictObject({ deletedAt: z.number().nonnegative().optional() });
type ProjectLibraryFile = z.infer<typeof projectLibraryFileSchema>;

/** Minimal slice of the worker filesystem client the library tombstone needs. */
type ProjectLibraryFileClient = {
  readFile: (path: string, options: 'utf8') => Promise<string>;
  writeFile: (path: string, data: string) => Promise<void>;
  stat: (path: string) => Promise<{ readonly mtimeMs: number }>;
};

/** A working copy's own Trash mirror, through its route, which is its row's key. */
const projectLibraryFilePath = (routeKey: string): string => `/projects/${routeKey}/.tau/library.json`;

const readProjectLibraryFile = async (
  client: ProjectLibraryFileClient,
  routeKey: WorkingCopyId,
): Promise<ProjectLibraryFile> => {
  try {
    const parsed: unknown = JSON.parse(await client.readFile(projectLibraryFilePath(routeKey), 'utf8'));
    const result = projectLibraryFileSchema.safeParse(parsed);
    return result.success ? result.data : {};
  } catch {
    return {};
  }
};

/** Best effort: an unwritable workspace must never fail a trash or restore. */
export const writeProjectLibraryFile = async (
  client: ProjectLibraryFileClient,
  routeKey: WorkingCopyId,
  content: ProjectLibraryFile,
): Promise<void> => {
  try {
    await client.writeFile(projectLibraryFilePath(routeKey), JSON.stringify(content));
  } catch (error) {
    console.warn(`[ProjectManager] failed to write ${projectLibraryFilePath(routeKey)}`, error);
  }
};

/** Manifest mtime is the only recency evidence that survives an eviction. */
const readManifestActivityAt = async (client: ProjectLibraryFileClient, projectId: string): Promise<number> => {
  try {
    const stat = await client.stat(`/projects/${projectId}/tau.json`);
    return stat.mtimeMs;
  } catch {
    return Date.now();
  }
};

export type PersistentStorageRoot =
  | { readonly backend: 'indexeddb' | 'opfs' }
  /* A journaled operation's storage derives its key here too. */
  | { readonly backend: 'webaccess'; readonly workspaceId: JournaledWorkspaceId }
  /** `path` is absent on persisted rows, which name Home implicitly (see `ProjectFileSystemConfig`). */
  | { readonly backend: 'node'; readonly path?: string };

/**
 * The worker's own derivation, bound to the app shell's database prefix (`appMetaConfig`, the value the app hands its
 * file-manager worker) —
 * never a second implementation: the blocking decision in discovery compares
 * these keys across the worker boundary (R12).
 */
/**
 * Durable node-root discriminator: a picked folder names its absolute path, and
 * Home names nothing — its `userData/home` path is ambient, so a Home row stays
 * free of a machine-specific path (L2 deviation 1). A node host whose Home is
 * browser storage (the daemon that served the page) has no node Home, so every
 * node root it admits names its path.
 */
const nodeRootPath = (path: string): { readonly path?: string } =>
  path === nodeHost()?.nodeFs.homeRoot ? {} : { path };

export const persistentStorageRootKey = (root: PersistentStorageRoot): string => {
  if (root.backend === 'node') {
    return resolveStorageRootKey({ backend: 'node', path: root.path ?? nodeHomeRoot() }, appMetaConfig.databasePrefix);
  }
  if (root.backend !== 'webaccess') {
    return resolveStorageRootKey(root, appMetaConfig.databasePrefix);
  }
  const workspaceId = workspaceIdSchema.safeParse(root.workspaceId).data;
  // A journaled operation can name a workspace no build minted: its key is its own and names no root the worker holds.
  return workspaceId === undefined
    ? `webaccess:${root.workspaceId}`
    : resolveStorageRootKey({ backend: 'webaccess', workspaceId }, appMetaConfig.databasePrefix);
};

/** The persisted route that binds a project id to exactly this discovered directory. */
export const routeConfigFor = (projectId: ProjectId, locator: ProjectLocator): ProjectFileSystemConfig =>
  locator.backend === 'webaccess'
    ? {
        projectId,
        backend: 'webaccess',
        workspaceId: locator.workspaceId,
        providerBasePath: locator.relativeDirectory,
      }
    : locator.backend === 'node'
      ? { projectId, backend: 'node', ...nodeRootPath(locator.path), providerBasePath: locator.relativeDirectory }
      : { projectId, backend: locator.backend, providerBasePath: locator.relativeDirectory };

/** Whether a persisted route already binds its project to exactly this directory. */
export const routeBindsLocator = (config: ProjectFileSystemConfig | undefined, locator: ProjectLocator): boolean =>
  config !== undefined &&
  config.backend !== 'memory' &&
  persistentStorageRootKey(config) === locator.storageRootKey &&
  config.providerBasePath === locator.relativeDirectory;

/**
 * Allocate the physical directory for a new project at `root`: the name slug,
 * suffixed until it is free against every child name the root holds now
 * (blueprint D3; fast-path FW3). Commit-time exactness — the service creates the named target
 * or fails — plus the post-commit `tau.json` read-back remain the authority; a
 * listing raced by another tab can only cost a retry, never a wrong identity.
 */
export const allocateProjectBasePath = async (
  client: Pick<FileSystemClient, 'listProjectManifests' | 'probeProjectDirectories'>,
  root: PersistentStorageRoot,
  name: string,
): Promise<string> => {
  const storageRootKey = persistentStorageRootKey(root);
  /* One fresh listing of the root's child names, files and plain folders included (fast-path FW3). A root the
   * authority cannot list answers none, and the names discovery last listed there stand in, as before. */
  let names: readonly string[] | undefined;
  try {
    ({ names } = await client.probeProjectDirectories({ root: storageRootKey }));
  } catch (error) {
    /* An authority from before FW3 does not serve the probe (review m3, N3): the names discovery listed stand in, as
     * before. Any other failure is the create's. */
    if (!isProbeNotServed(error)) {
      throw error;
    }
  }
  if (names !== undefined) {
    return allocateProjectDirectorySlug(name, new Set(names));
  }
  const discovery = await client.listProjectManifests();
  const taken = new Set(
    discovery.entries
      .filter((entry) => entry.locator.storageRootKey === storageRootKey)
      .flatMap((entry) => entry.locator.relativeDirectory.split('/').filter(Boolean).slice(-1)),
  );
  return allocateProjectDirectorySlug(name, taken);
};

const pendingStorageLocatorKey = (storage: PendingProjectStorage): string =>
  locatorKey(persistentStorageRootKey(storage), storage.providerBasePath);

/**
 * Locators an unfinished operation still claims, mapped to the project it claims them for: none, for a row whose project
 * id does not parse, which still claims its directory.
 */
export const quarantinedLocatorsOf = (
  recoveries: Iterable<PendingProjectRecovery>,
): ReadonlyMap<string, ProjectId | undefined> =>
  new Map([...recoveries].map((recovery) => [pendingStorageLocatorKey(recovery.storage), recovery.projectId]));

export const locatorToPendingStorage = (locator: ProjectLocator): PendingProjectStorage => {
  if (locator.backend === 'webaccess') {
    return {
      backend: locator.backend,
      workspaceId: locator.workspaceId,
      providerBasePath: locator.relativeDirectory,
    };
  }
  if (locator.backend === 'node') {
    return { backend: 'node', ...nodeRootPath(locator.path), providerBasePath: locator.relativeDirectory };
  }
  return {
    backend: locator.backend,
    providerBasePath: locator.relativeDirectory,
  };
};

/** The occurrences of a project id a pass found: its valid and route-blocked directories. */
export type ProjectOccurrence = Extract<LibraryDiscoveryEntry, { status: 'valid' | 'route-blocked' }>;

export const projectOccurrences = (discovery: LibraryDiscoveryResult, projectId: ProjectId): ProjectOccurrence[] =>
  discovery.entries.filter(
    (entry): entry is ProjectOccurrence =>
      (entry.status === 'valid' || entry.status === 'route-blocked') && entry.projectId === projectId,
  );

/**
 * Rows without a live handle are disconnected, not absent — the remedy is
 * re-picking the folder, not connecting a first one (DF4).
 */
export const resolveWorkspaceForWrite = async (journaled: JournaledWorkspaceId): Promise<WorkspaceEntry> => {
  if (directoryPicker().backend !== 'webaccess' || !directoryPicker().available) {
    const workspaceId = workspaceIdSchema.safeParse(journaled).data;
    throw new WorkspaceDirectoryRequiredError('unsupported', workspaceId === undefined ? undefined : { workspaceId });
  }
  const workspaceId = journaledWorkspaceId(journaled);
  const rows = await listWorkspaces();
  if (!rows.some((workspace) => workspace.workspaceId === workspaceId)) {
    throw new WorkspaceDirectoryRequiredError('missing', { workspaceId });
  }
  const entry = await getWorkspace(workspaceId);
  if (!entry) {
    throw new WorkspaceDirectoryRequiredError('disconnected', { workspaceId });
  }
  if ((await checkHandlePermission(entry.handle)) !== 'granted') {
    throw new WorkspaceDirectoryRequiredError('permission', { workspaceId });
  }
  return entry;
};

export const pendingStorageToScope = async (storage: PendingProjectStorage): Promise<StorageRootConfig> => {
  if (storage.backend === 'node') {
    return { backend: 'node', path: storage.path ?? nodeHomeRoot() };
  }
  if (storage.backend !== 'webaccess') {
    return { backend: storage.backend };
  }
  const entry = await resolveWorkspaceForWrite(storage.workspaceId);
  return {
    backend: 'webaccess',
    directoryHandle: entry.handle,
    workspaceId: entry.workspace.workspaceId,
  };
};

/**
 * Which rows' workspaces are present (rule 6 of `LibraryCatalog`): a webaccess row's folder handle is held. A lapsed
 * permission (`'prompt'`) with the handle held counts as present (D14), so the permission is not read here; the replay
 * reads it and fails `workspace-unavailable` as before. A row on a Home backend or a native folder names no handle,
 * and is present, as today's retry treats it.
 */
export const presentWorkspaceRows = async (
  rows: readonly RecoveryRowInput[],
): Promise<readonly JournaledOperationId[]> => {
  const present = await Promise.all(
    rows.map(async (row) => {
      if (row.storage.backend !== 'webaccess') {
        return true;
      }
      /* A journaled id that is not a workspace id names no folder, so its row is not present. */
      const workspaceId = workspaceIdSchema.safeParse(row.storage.workspaceId);
      return workspaceId.success && (await getWorkspace(workspaceId.data)) !== undefined;
    }),
  );
  return rows.flatMap((row, index) => (present[index] ? [row.operationId] : []));
};

/** The attachment store a composer directory names; the Home composer's when none is named. */
export const composerAttachmentsOf = (
  recordFiles: ProjectLibraryFileManager['recordFiles'],
  directory: string | undefined,
): AttachmentStore =>
  directory === undefined
    ? createComposerRecordStore(recordFiles, composerRecordPaths.newProject).attachments
    : createAttachmentStore(recordFiles, directory);

/**
 * Keep a new chat's device-relative placement in this device's placements record for its project (XD2).
 *
 * `chat.json` keeps the chat's intent and never a host that only this device can name, so a chat created on
 * `origin` or a loopback daemon would otherwise open on this device's default. A failed write leaves the chat on
 * that default, which is where it would run on any other device anyway.
 */
export const rememberChatPlacement = async (
  recordFiles: ProjectLibraryFileManager['recordFiles'],
  { routeKey, chatId, execution }: Readonly<{ routeKey: WorkingCopyId; chatId: ChatId; execution?: CadAgentExecution }>,
): Promise<void> => {
  const placement = chatPlacementOf(execution);
  if (placement === undefined) {
    return;
  }
  await writeChatPlacement({ client: recordFiles, routeKey, chatId, placement });
};

/**
 * Copy a new chat's referenced attachments out of the composer directory the
 * operation names. Idempotent by hash, so a resumed operation repeats it safely.
 */
const promoteDraftAttachments = async (
  recordFiles: ProjectLibraryFileManager['recordFiles'],
  operation: PendingProjectOperation,
  chats: readonly Chat[],
): Promise<void> => {
  // Only a create carries a fresh draft; a duplicate's chats already own their bytes.
  if (operation.kind !== 'create') {
    return;
  }
  const source = composerAttachmentsOf(recordFiles, operation.attachmentSource);
  await Promise.all(
    chats.map(async (chat) => {
      /* Beside the chat's record, in the route the commit mounted: the row's key, which a minted copy's project id is
       * not (project identity W7). */
      const target = createChatAttachmentStore(recordFiles, operation.library.workingCopyId, chat.id);
      const references = chat.messages.flatMap((message) => attachmentReferencesOf(message));
      await Promise.all(references.map(async (reference) => source.copyTo(target, reference)));
    }),
  );
};

/**
 * Reclaim a permanently deleted working copy's composer records (blueprint D11).
 *
 * Every per-chat record for the copy, and the draft-stage attachments
 * beside them, live under the one Home-workspace directory named by its key
 * (project identity W5, audit row 16), so the subtree goes in a single
 * recursive removal — no other copy's records are under it. A copy that
 * never held a draft has no directory at all, and that absence is not a failure.
 */
const removeProjectComposerRecords = async (
  recordFiles: ProjectLibraryFileManager['recordFiles'],
  workingCopyId: WorkingCopyId,
): Promise<void> => {
  try {
    await recordFiles.rmdir(composerRecordPaths.project(workingCopyId), { recursive: true });
  } catch (error) {
    if (!isNotFound(error)) {
      throw error;
    }
  }
};

/** The directory a persisted route binds, as a discovery locator names it. */
export const routeLocatorOf = (config: Exclude<ProjectFileSystemConfig, { backend: 'memory' }>): ProjectLocator => {
  const storageRootKey = persistentStorageRootKey(config);
  const relativeDirectory = config.providerBasePath;
  switch (config.backend) {
    case 'webaccess': {
      return { backend: 'webaccess', storageRootKey, relativeDirectory, workspaceId: config.workspaceId };
    }
    case 'node': {
      return { backend: 'node', storageRootKey, relativeDirectory, path: config.path ?? nodeHomeRoot() };
    }
    default: {
      return { backend: config.backend, storageRootKey, relativeDirectory };
    }
  }
};

/**
 * Whether a probe failed only because the authority predates it (review N3): the bridge answers a method its peer does
 * not serve with `Unknown method: <name>`, and a client built without the method has none to call.
 *
 * @param error - What the probe threw.
 * @returns Whether it is that refusal and nothing else.
 */
export const isProbeNotServed = (error: unknown): boolean =>
  error instanceof Error &&
  (error.message === 'Unknown method: probeProjectDirectories' ||
    (error instanceof TypeError && /probeProjectDirectories is not a function/u.test(error.message)));

/** A directory as the authority names it in `except` and `exclude`. */
export type DirectoryKey = Readonly<{ storageRootKey: string; relativeDirectory: string }>;

/**
 * The directories other permanent deletes in the journal are removing, every tab's (FW3 review M2): a copy whose
 * removal may be under way proves nothing, so a probe and a delete leave these out. A row this tab saw fail is not left
 * out (review N2): since the removal takes the manifest first, a failed delete's directory is either whole, because it
 * failed before the manifest went, and so a copy, or has no manifest, which a probe reads vacant. Leaving it out adds
 * no safety, and a failed row nobody discards would block the other copy's proof for good.
 *
 * @param worker - The journal.
 * @param options - The delete asking, whose own target is not an exclusion, and the rows this tab saw fail.
 * @returns The directories under a pending delete.
 */
export const pendingDeleteExclusions = async (
  worker: Readonly<{ getPendingProjectOperations: () => Promise<readonly PendingProjectOperation[]> }>,
  options: Readonly<{ exceptOperationId?: JournaledOperationId; failed?: ReadonlySet<JournaledOperationId> }> = {},
): Promise<DirectoryKey[]> => {
  const { exceptOperationId, failed } = options;
  const operations = await worker.getPendingProjectOperations();
  return operations.flatMap((operation) =>
    operation.kind === 'permanent-delete' &&
    operation.operationId !== exceptOperationId &&
    failed?.has(operation.operationId) !== true
      ? [
          {
            storageRootKey: persistentStorageRootKey(operation.storage),
            relativeDirectory: operation.storage.providerBasePath,
          },
        ]
      : [],
  );
};

/** Whether a locator names the deleted directory, in any spelling a case-folding volume resolves to it (review M1). */
const namesDeleted = (locator: DirectoryKey, deleted: DirectoryKey): boolean =>
  locator.storageRootKey === deleted.storageRootKey &&
  locator.relativeDirectory.normalize('NFC').toLowerCase() === deleted.relativeDirectory.normalize('NFC').toLowerCase();

/**
 * Check a permanent delete's outcome against what the authority found still holding the id (fast-path FW3): the id back
 * at the deleted place, in any spelling, is a conflict, and so is a sole copy's delete that found its directory already
 * gone while the id was found elsewhere: that may be the project moved, whose row a pass re-points, and the delete must
 * not finish over it. A sole copy's gone directory finishes only on the authority's proof that the id is absent
 * everywhere (`absence: 'absent'`); a read that could not tell (`unknown`: on the web, a folder whose permission is back
 * at its prompt after a restart) or an authority that answers no `absence` (before FW3) is a workspace not available
 * yet, which a later attempt retries, never a terminal conflict (W7 review). Apart from that no proof that the id is
 * absent is asked for: device state belongs to the copy now (W7), so a delete drops its own row's state and no other
 * (fast-path W7 slot).
 */
const checkDeleteOutcome = (
  operation: Extract<PendingProjectOperation, { kind: 'permanent-delete' }>,
  result: Readonly<{
    status: 'deleted' | 'absent';
    remaining?: readonly ProjectLocator[];
    absence?: 'absent' | 'unknown';
  }>,
): void => {
  const { storage } = operation;
  const deleted = { storageRootKey: persistentStorageRootKey(storage), relativeDirectory: storage.providerBasePath };
  const remaining = result.remaining ?? [];
  const soleCopyGone = result.status === 'absent' && operation.copy !== true;
  if (remaining.some((locator) => namesDeleted(locator, deleted)) || (soleCopyGone && remaining.length > 0)) {
    throw new PendingProjectRecoveryError('identity-conflict');
  }
  if (soleCopyGone && result.absence !== 'absent') {
    throw new PendingProjectRecoveryError('workspace-unavailable');
  }
};

/**
 * Release everything one working-copy key names on this device (W5, W7, W9): its layout and library row, its composer
 * records, its disclosure preference, and, through `releaseIntent`, what the app keeps outside the worker by that key
 * (its cloud intent, and the route-keyed stores and evidence queues the app binds). A permanent delete releases its
 * copy's key this way, and **Make a separate project** the key a migrated row leaves (OQ22).
 *
 * @param io - The file facade, the worker, the query client and the app's release.
 * @param key - The key.
 * @public
 */
export const releaseWorkingCopyState = async (
  {
    fileManager,
    worker,
    queryClient,
    releaseIntent,
  }: Readonly<{
    fileManager: ProjectLibraryFileManager;
    worker: ProjectLibraryObjectStore;
    queryClient: QueryClient;
    releaseIntent?: (workingCopyId: WorkingCopyId) => void;
  }>,
  key: WorkingCopyId,
): Promise<void> => {
  await worker.deleteProjectResources(key);
  await removeProjectComposerRecords(fileManager.recordFiles, key);
  const updatedPreferences = await worker.setProjectDisclosure(key, undefined);
  if (updatedPreferences) {
    void queryClient.invalidateQueries({ queryKey: ['app-ui-preferences'] });
  }
  /* A minted key is never reused, so what the app keeps by it goes with the copy (W5 obligation, W7). */
  releaseIntent?.(key);
};

/**
 * Release the deleted copy's own row and device state: its layout, library row, disclosure and composer records, all
 * keyed by the row (W5), so no other copy of the project loses anything, minted key or migrated (I6). The row goes
 * only while it still names the deleted directory: a row a pass moved meanwhile names a directory that was not deleted.
 */
const releaseDeletedCopy = async (
  {
    fileManager,
    worker,
    queryClient,
    releaseIntent,
  }: Readonly<{
    fileManager: ProjectLibraryFileManager;
    worker: ProjectLibraryObjectStore;
    queryClient: QueryClient;
    releaseIntent?: (workingCopyId: WorkingCopyId) => void;
  }>,
  operation: Extract<PendingProjectOperation, { kind: 'permanent-delete' }>,
): Promise<void> => {
  const { routeId, projectId } = permanentDeleteRouteKeys(operation);
  /* The deleted directory's own row, whichever key it has: the route the delete was asked through may be another copy's
   * (*Delete this copy* from a project's card). Only that row's state goes; every other copy keeps its own (W7). */
  const rows = await getWorkingCopiesOfProject(projectId);
  const deleted = rows.filter(
    (row) =>
      row.backend !== 'memory' &&
      persistentStorageRootKey(row) === persistentStorageRootKey(operation.storage) &&
      row.providerBasePath === operation.storage.providerBasePath,
  );
  const released = new Set<WorkingCopyId>(deleted.map((row) => row.workingCopyId));
  /* A route whose row is already gone leaves its state behind for the delete to release, as before W7. */
  if (!rows.some((row) => row.workingCopyId === routeId)) {
    released.add(routeId);
  }
  for (const key of released) {
    // oxlint-disable-next-line no-await-in-loop -- one copy's state, a row or two per delete.
    await releaseWorkingCopyState({ fileManager, worker, queryClient, releaseIntent }, key);
  }
  for (const row of deleted) {
    // oxlint-disable-next-line no-await-in-loop -- see above.
    await deleteProjectFileSystemConfig(row.workingCopyId);
  }
  await fileManager.workspace.syncProjectRoots();
  await worker.completePendingProjectOperation(operation.operationId);
};

/** What committing a pending operation reads and writes through. */
export type CommitIo = Readonly<{
  fileManager: ProjectLibraryFileManager;
  worker: ProjectLibraryObjectStore;
  chatStore: ProjectLibraryChatRecords;
  queryClient: QueryClient;
  /** The journal rows this tab saw fail, which a delete does not leave out of its proof (review N2). */
  failedOperationIds?: ReadonlySet<JournaledOperationId>;
  /** Forget a deleted copy's cloud intent with its other device state (W7). */
  releaseIntent?: (workingCopyId: WorkingCopyId) => void;
}>;

/**
 * The rows the store no longer holds whose device state is still to release (the configs the upgrade dropped, and rows
 * a create's commit replaced); none when they cannot be read, which only defers their release.
 */
const upgradeDroppedRows = async (): ReturnType<typeof getUpgradeDroppedWorkingCopies> => {
  try {
    return await getUpgradeDroppedWorkingCopies();
  } catch {
    return [];
  }
};

/** Commit one pending operation's directory and its local state; a failure carries its recovery reason. */
/**
 * What committing a pending operation came to: committed, or (FW3, the operator's "cancel and say so") a permanent delete
 * the authority cancelled because no other copy holds the id, whose row is complete with nothing removed.
 */
export type CommitOutcome =
  | Readonly<{ status: 'committed' }>
  | Readonly<{ status: 'cancelled'; cancellation: SoleCopyCancellation }>;

export const commitPendingProjectOperation = async (
  { fileManager, worker, chatStore, queryClient, failedOperationIds, releaseIntent }: CommitIo,
  operation: PendingProjectOperation,
): Promise<CommitOutcome> => {
  refuseUnreadableOperationIds(operation);
  if (operation.kind === 'permanent-delete') {
    let result;
    try {
      /* Every other copy this device knows is a location the authority's index may not hold (after a reload it holds
       * none); the authority adds the index's and reads each under the project's lock (fast-path FW3). The directories
       * other deletes are removing prove nothing and are left out (review M2). */
      const keys = permanentDeleteRouteKeys(operation);
      const copies = await getWorkingCopiesOfProject(keys.projectId);
      const routed = copies.flatMap((row) => (row.backend === 'memory' ? [] : [routeLocatorOf(row)]));
      const exclude = await pendingDeleteExclusions(worker, {
        exceptOperationId: operation.operationId,
        failed: failedOperationIds,
      });
      result = await fileManager.client.permanentlyDeleteProjectDirectory({
        ...keys,
        providerBasePath: operation.storage.providerBasePath,
        scope: await pendingStorageToScope(operation.storage),
        ...(operation.copy === true ? { copy: true } : {}),
        ...(routed.length === 0 ? {} : { locations: routed }),
        ...(exclude.length === 0 ? {} : { exclude }),
      });
    } catch (error) {
      throw new PendingProjectRecoveryError(
        error instanceof WorkspaceDirectoryRequiredError ? 'workspace-unavailable' : 'filesystem-error',
        { cause: error },
      );
    }
    if (result.status === 'identity-mismatch' || result.status === 'unidentifiable') {
      throw new PendingProjectRecoveryError('identity-conflict');
    }
    /* The journal waived the Trash for a copy that no longer holds the id, or could not be read: the authority removed
     * nothing. The delete is cancelled, not failed (the operator's "cancel and say so"): its row completes, the route,
     * device state and listing stay as they are, and the person is told why (fast-path FW3). */
    if (result.status === 'copy-unproven') {
      try {
        await worker.completePendingProjectOperation(operation.operationId);
      } catch (error) {
        throw new PendingProjectRecoveryError('local-state-error', { cause: error });
      }
      return {
        status: 'cancelled',
        cancellation: {
          operationId: operation.operationId,
          ...permanentDeleteRouteKeys(operation),
          reason: result.reason,
          unavailable: result.unavailable ?? [],
        },
      };
    }
    checkDeleteOutcome(operation, result);
    try {
      await releaseDeletedCopy({ fileManager, worker, queryClient, releaseIntent }, operation);
    } catch (error) {
      throw new PendingProjectRecoveryError('local-state-error', { cause: error });
    }
    return { status: 'committed' };
  }

  let result;
  let projectId: ProjectId;
  try {
    projectId = projectIdSchema.parse(operation.projectId);
    if (operation.backend === 'indexeddb' || operation.backend === 'opfs') {
      await pinHomeStorageBackend(operation.backend);
    }
    const scope = await pendingStorageToScope(operation);
    /* The bytes are handed over: this attempt owns them, and a retry reads
     * the durable pending operation again (`getPendingProjectOperations`),
     * so the bridge transfers them instead of copying the whole import. */
    const input = {
      providerBasePath: operation.providerBasePath,
      projectId,
      /* The route the committed directory mounts at: its row's key (project identity W7). */
      routeId: operation.library.workingCopyId,
      scope,
      files: Object.fromEntries(Object.entries(operation.files).filter(([path]) => path !== 'tau.json')),
      manifest:
        operation.kind === 'create' &&
        operation.manifestBytes !== undefined &&
        declaresManifest(operation.manifestBytes, operation.manifest)
          ? operation.manifestBytes
          : serializeProjectManifest(operation.manifest),
      ...(operation.kind === 'create' && operation.staging !== undefined
        ? { staging: { operationId: operationIdSchema.parse(operation.staging.operationId) } }
        : {}),
    };
    result = await fileManager.client.commitPendingProjectDirectory(Object.assign(input, { [consumableBytes]: true }));
  } catch (error) {
    throw new PendingProjectRecoveryError(
      error instanceof WorkspaceDirectoryRequiredError ? 'workspace-unavailable' : 'filesystem-error',
      { cause: error },
    );
  }
  if (result.status === 'identity-mismatch' || result.status === 'unidentifiable-manifest') {
    throw new PendingProjectRecoveryError('identity-conflict');
  }

  const routeId = operation.library.workingCopyId;
  try {
    /* The committed directory's row, under the key the operation was journaled with (OQ3: minted at the create); a
     * row a replay already registered at this place under that key is the one kept. A stale row of another project at
     * the place is replaced and its device state released; any other row there fails the commit, because the chats
     * below, the library row and the create's answer all name the journaled key. That includes a row of this project
     * another tab's pass registered under a minted key first: that tab may have it open already (OQ23), so the commit
     * fails as a local-state error the person can discard, and the copy stays listed under the other tab's key. */
    const [outcome] = await registerWorkingCopies([
      {
        location: pendingStorageToConfig(projectId, operation),
        origin: 'created',
        recoveredKey: routeId,
      },
    ]);
    if (outcome?.status === 'skipped' || outcome?.row.workingCopyId !== routeId) {
      throw new Error('The committed directory is named by another working copy.');
    }
    /* The rows this directory replaced, now or at an earlier attempt whose release failed after its registration
     * committed: the registration recorded each, marked replaced, so a retry releases it here. A row the upgrade
     * dropped at this place is not the commit's: only a pass's rules release it (N1). A key a row holds again is
     * settled and never released, since its device state is that row's (unknown is never absent: the read failing
     * fails the commit). */
    const place = pendingStorageLocatorKey(operation);
    const recorded = await upgradeDroppedRows();
    const replacedHere = new Set<WorkingCopyId>(
      recorded.flatMap((row) =>
        row.reason === 'replaced' &&
        row.backend !== 'memory' &&
        row.workingCopyId !== routeId &&
        locatorKey(persistentStorageRootKey(row), row.providerBasePath) === place
          ? [row.workingCopyId]
          : [],
      ),
    );
    if (outcome.status === 'registered' && outcome.replaced !== undefined) {
      replacedHere.add(outcome.replaced);
    }
    const held = replacedHere.size === 0 ? new Set<WorkingCopyId>() : await getHeldWorkingCopyKeys([...replacedHere]);
    for (const replaced of replacedHere) {
      if (held.has(replaced)) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- at most a row or two, each released before its record settles.
      await worker.deleteProjectResources(replaced);
      releaseIntent?.(replaced);
    }
    if (replacedHere.size > 0) {
      await settleUpgradeDroppedWorkingCopies([...replacedHere]);
    }
    await fileManager.workspace.syncProjectRoots();
    /* The project's root is mounted by the line above, so the chats this
     * operation carries can be written where they live: files inside it. */
    const chats = await worker.resumePendingProjectOperationResources(operation.operationId);
    // The bytes land before the record that makes the startup request runnable.
    await promoteDraftAttachments(fileManager.recordFiles, operation, chats);
    /* Into the route the row above mounted. */
    await Promise.all(chats.map(async (chat) => chatStore.putChatRecord(routeId, chat)));
    await worker.completePendingProjectOperation(operation.operationId);
  } catch (error) {
    throw new PendingProjectRecoveryError('local-state-error', { cause: error });
  }
  if (operation.backend === 'indexeddb' || operation.backend === 'opfs') {
    void requestHomeStoragePersistence();
  }
  return { status: 'committed' };
};

/**
 * Refuse a journal row whose operation ids do not parse (branded ids ID2): one journaled before operations had their
 * own prefix holds a request id, and is refused rather than migrated (operator ruling OQ-B5). Nothing is touched: the
 * row fails as a local-state error, still lists, and the person can discard it.
 *
 * @param operation - The journaled operation.
 * @throws {PendingProjectRecoveryError} `local-state-error` when its id, or its import staging's, is not an operation id.
 */
const refuseUnreadableOperationIds = (operation: PendingProjectOperation): void => {
  const ids = [
    operation.operationId,
    ...(operation.kind === 'create' && operation.staging !== undefined ? [operation.staging.operationId] : []),
  ];
  for (const id of ids) {
    const parsed = operationIdSchema.safeParse(id);
    if (!parsed.success) {
      throw new PendingProjectRecoveryError('local-state-error', { cause: parsed.error });
    }
  }
};

/** A commit's failure as the recovery machine counts it. */
export const replayOutcomeOf = (error: unknown): ReplayOutcome => ({
  status: 'failed',
  reason: error instanceof PendingProjectRecoveryError ? error.reason : 'filesystem-error',
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* One discovery pass, in the three steps `libraryDiscovery` fences between. */

/** What a scan read: the listing, and the working-copy rows it is reconciled against. */
export type DiscoveryScan = Readonly<{
  result: LibraryDiscoveryResult;
  rows: readonly WorkingCopyRow[];
  quarantinedLocators: ReadonlyMap<string, ProjectId | undefined>;
}>;

/**
 * Read the roots and the working-copy rows. A directory an unfinished operation claims for its own project is hidden
 * (DF11); every other copy stays `valid`, whatever other directory carries its id (I1).
 */
export const scanDiscovery = async (
  fileManager: ProjectLibraryFileManager,
  recoveries: () => Iterable<PendingProjectRecovery>,
): Promise<DiscoveryScan> => {
  const quarantinedLocators = new Map(quarantinedLocatorsOf(recoveries()));
  const discoverySpan = readLocalProjectOpenPerformance()?.begin('discovery');
  const scan = async (): Promise<LibraryDiscoveryResult> => {
    try {
      const discovered = await fileManager.client.listProjectManifests();
      discoverySpan?.finish('ok', { scanGenerations: 1, manifestResults: discovered.entries.length });
      return discovered;
    } catch (error) {
      discoverySpan?.finish('error');
      throw error;
    }
  };
  const [discovered, rows] = await Promise.all([scan(), getAllProjectFileSystemConfigs()]);
  for (const [locator, projectId] of quarantinedLocatorsOf(recoveries())) {
    quarantinedLocators.set(locator, projectId);
  }
  const entries = discovered.entries.filter((entry) => {
    const place = locatorKey(entry.locator.storageRootKey, entry.locator.relativeDirectory);
    if (!quarantinedLocators.has(place)) {
      return true;
    }
    /* A row whose project id does not parse claims its directory for no project: only an unidentifiable one hides. */
    const claimedBy = quarantinedLocators.get(place);
    // A pending operation only hides its *own* project. An identifiable
    // project of a different id is live content and must stay visible (DF11).
    const manifestId = 'projectId' in entry ? entry.projectId : undefined;
    return manifestId !== undefined && manifestId !== claimedBy;
  });
  return { result: { ...discovered, entries }, rows, quarantinedLocators };
};

/**
 * A stored row's key as its kind: a minted key, or a migrated row's project id (OQ3).
 *
 * @param routeKey - The key as a plan carries it.
 * @returns The key, or `undefined` when it is neither shape.
 */
const rowKeyOf = (routeKey: string): WorkingCopyId | undefined => {
  const minted = workingCopyIdSchema.safeParse(routeKey);
  if (minted.success) {
    return minted.data;
  }
  const migrated = projectIdSchema.safeParse(routeKey);
  return migrated.success ? migratedWorkingCopyId(migrated.data) : undefined;
};

/** The storage-root key a row names, or `undefined` for a memory row, which no pass reads. */
const rowRootKey = (row: WorkingCopyRow): string | undefined =>
  row.backend === 'memory' ? undefined : persistentStorageRootKey(row);

/** A row moved to a new place: its keys and facts, the new place's fields, and no field this build does not know. */
const repointedRow = (row: WorkingCopyRow, locator: ProjectLocator): WorkingCopyRow => {
  const { workingCopyId, projectId, origin, recordDevices, cloudRemote, unsyncedAtClose, cloudHeld } = row;
  const moved: WorkingCopyRow = {
    ...routeConfigFor(projectId, locator),
    projectId,
    workingCopyId,
    origin,
    ...(recordDevices === undefined ? {} : { recordDevices }),
    ...(cloudRemote === undefined ? {} : { cloudRemote }),
    ...(unsyncedAtClose === undefined ? {} : { unsyncedAtClose }),
    ...(cloudHeld === undefined ? {} : { cloudHeld }),
  };
  return moved;
};

/** One write a pass plans: a row moved to its directory's new place, a directory registered, or a copy held. */
export type DiscoveryUpsert =
  | Readonly<{ kind: 'repoint'; row: WorkingCopyRow }>
  | Readonly<{ kind: 'register'; registration: WorkingCopyRegistration }>
  /** A registered copy that has never opened, found a byte copy by a later pass: holds only ever add (OQ20). */
  | Readonly<{ kind: 'hold'; workingCopyId: WorkingCopyId; cloudHeld: CloudHeld }>
  /**
   * The rows the pass drops, as it read them: a drop applies only while the stored row still holds that project at that
   * place and carries no separation (W9). A row a separation marked, or moved, since the pass read it keeps its device
   * state, and a row already gone is its remover's to release.
   */
  | Readonly<{
      kind: 'drop-seen';
      rows: ReadonlyArray<Readonly<{ workingCopyId: WorkingCopyId; projectId: ProjectId; locator: string }>>;
    }>
  /** Configs the store upgrade dropped, settled: their device state swept with the deletes, or their key kept. */
  | Readonly<{ kind: 'settle-dropped'; workingCopyIds: readonly WorkingCopyId[] }>
  /**
   * A known copy whose git config the pass read naming a cloud repository, or not, unlike its row (OQ7). `seen` is the
   * row as the pass placed it, its locator key after any re-point and its cloud remote: the write applies only while the
   * stored row still matches both, so a pass never overwrites what the copy's session stored since.
   */
  | Readonly<{
      kind: 'facts';
      workingCopyId: WorkingCopyId;
      cloudRemote: boolean;
      seen: Readonly<{ locator: string; cloudRemote: boolean | undefined }>;
    }>;

/** What planning reads beyond the scan: the worker, storage's probe, and a directory's own evidence. */
export type DiscoveryPlanPorts = Readonly<{
  readiedWorker: () => Promise<ProjectLibraryObjectStore>;
  /** The authority's probe of known places of one id, each read under the id's lock (fast-path FW3). */
  probe: (projectId: ProjectId, locators: readonly ProjectLocator[]) => Promise<ProjectDirectoryProbe>;
  /** What a directory's `.git` says about its bytes (F8); `undefined` when it could not be read. */
  readEvidence: (projectId: ProjectId, locator: ProjectLocator) => Promise<CopyEvidence | undefined>;
  /** The unfinished operations this library has read from its journal, whose create and duplicate keys come back. */
  journaled?: () => readonly PendingProjectOperation[];
}>;

/**
 * The physical scope a directory's root is read under; none for a folder whose workspace row is gone.
 *
 * @param locator - Where the directory is.
 * @returns The scope, or `undefined` when its workspace row is gone.
 * @internal
 */
export const scopeOfLocator = async (locator: ProjectLocator): Promise<WorkspaceScope | undefined> => {
  switch (locator.backend) {
    case 'webaccess': {
      const workspace = await getWorkspace(locator.workspaceId);
      return workspace === undefined
        ? undefined
        : { backend: 'webaccess', directoryHandle: workspace.handle, workspaceId: locator.workspaceId };
    }
    case 'node': {
      return { backend: 'node', path: locator.path };
    }
    default: {
      return { backend: locator.backend };
    }
  }
};

/**
 * Whether a read failed because the path is not there.
 *
 * @param error - What the read threw.
 * @returns `true` for a missing file or directory.
 * @internal
 */
export const isMissingFile = (error: unknown): boolean => {
  const { code, name } = (error ?? {}) as { code?: unknown; name?: unknown };
  return code === 'ENOENT' || code === 'ENOTDIR' || name === 'NotFoundError';
};

/**
 * Read a directory's byte-copy evidence through the authority's scoped reads (F8), which reach a directory no route
 * binds yet, so detection runs before the directory's row is written and its hold lands in the same transaction.
 *
 * @param storage - The authority's physical-scope reads.
 * @param projectId - The project the directory carries.
 * @param locator - Where it is.
 * @returns Its evidence; `undefined` when it could not be read, which holds.
 */
export const readLocatorEvidence = async (
  storage: Pick<ScopedStorageClient, 'readFile'>,
  projectId: ProjectId,
  locator: ProjectLocator,
): Promise<CopyEvidence | undefined> => {
  const scope = await scopeOfLocator(locator);
  if (scope === undefined) {
    return undefined;
  }
  return readCopyEvidence(async (file) => {
    try {
      return await storage.readFile(`/${locator.relativeDirectory}/${file}`, { encoding: 'utf8', scope });
    } catch (error) {
      if (isMissingFile(error)) {
        return undefined;
      }
      throw error;
    }
  }, projectId);
};

/**
 * Probe each nominated row's own place for its own id. A probe that fails, or a place it does not answer for, is
 * `unknown`, which keeps the row: a failure is never vacant.
 */
const probeRows = async (
  rows: readonly WorkingCopyRow[],
  probe: DiscoveryPlanPorts['probe'],
): Promise<ReadonlyMap<WorkingCopyId, RowProbe>> => {
  const probes = new Map<WorkingCopyId, RowProbe>();
  for (const projectId of new Set(rows.map((row) => row.projectId))) {
    const ofProject = rows.filter((row) => row.projectId === projectId && row.backend !== 'memory');
    let read: ProjectDirectoryProbe | undefined;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one id's lock at a time, as the orphan sweep did.
      read = await probe(
        projectId,
        ofProject.map((row) => routeLocatorOf(row as Exclude<WorkingCopyRow, { backend: 'memory' }>)),
      );
    } catch {
      read = undefined;
    }
    const statuses = new Map(
      (read?.locations ?? []).map((location) => [
        placeKey(location.locator.storageRootKey, location.locator.relativeDirectory),
        location.status,
      ]),
    );
    for (const row of ofProject) {
      const root = rowRootKey(row);
      probes.set(
        row.workingCopyId,
        (root === undefined ? undefined : statuses.get(placeKey(root, row.providerBasePath))) ?? 'unknown',
      );
    }
  }
  return probes;
};

/**
 * Each library-state row's key, by the project and place it was last seen at (OQ21), and before them the key an
 * unfinished create or duplicate journaled for its own project and place: a pass that finds that directory before the
 * operation's commit registers it under the key the commit will name.
 */
const recoverableKeys = async (
  worker: ProjectLibraryObjectStore,
  operations: readonly PendingProjectOperation[],
  registrations: readonly ProjectLocator[],
): Promise<(projectId: ProjectId, locator: ProjectLocator) => WorkingCopyId | undefined> => {
  if (registrations.length === 0) {
    return () => undefined;
  }
  const states = await worker.getProjectLibraryStates();
  const journaled = new Map(
    operations.flatMap((operation) =>
      operation.kind === 'permanent-delete'
        ? []
        : [
            [
              `${operation.projectId}\0${pendingStorageLocatorKey(operation)}`,
              operation.library.workingCopyId,
            ] as const,
          ],
    ),
  );
  /* The state last seen at this exact place comes first; a migrated row's, which has recorded no place yet and is
   * matched by its key (its project id), only when no state names the place. */
  return (projectId, locator) =>
    journaled.get(`${projectId}\0${locatorKey(locator.storageRootKey, locator.relativeDirectory)}`) ??
    (
      states.find(
        (state) =>
          state.projectId === projectId &&
          state.locator?.storageRootKey === locator.storageRootKey &&
          state.locator.relativeDirectory === locator.relativeDirectory,
      ) ??
      states.find(
        (state) =>
          state.projectId === projectId && state.locator === undefined && (state.workingCopyId as string) === projectId,
      )
    )?.workingCopyId;
};

/**
 * The root key a pass lists a row's directories under: a root that is one folder with another (OQ10) is listed under
 * that other root's key, so every reader of a pass places a row on it by the key its directories are listed under.
 *
 * @param result - The pass.
 * @returns The listed key of a row's storage-root key.
 */
const listedRootKeys = (result: LibraryDiscoveryResult): ((root: string) => string) => {
  const aliasOf = new Map(
    result.roots.flatMap((root) =>
      root.status === 'inaccessible' && root.aliasOf !== undefined
        ? [[persistentStorageRootKey(root.root), root.aliasOf] as const]
        : [],
    ),
  );
  return (root) => aliasOf.get(root) ?? root;
};

/** What a directory's evidence says of its cloud remote, for a registration: nothing when it was not read (OQ7). */
const cloudRemoteOf = (read: CopyEvidence | undefined): { readonly cloudRemote?: boolean } =>
  read === undefined ? {} : { cloudRemote: read.cloudRepository };

/**
 * A copy's cloud mark is its own connection (OQ7): wherever a pass read a known or re-pointed copy's git config, its
 * row takes what was read, in the pass's own write and only when it changed.
 */
const cloudRemoteFacts = (
  copies: ReadonlyArray<Readonly<{ row: WorkingCopyRow; placed: WorkingCopyRow }>>,
  evidenceAt: (row: WorkingCopyRow) => CopyEvidence | undefined,
): DiscoveryUpsert[] =>
  copies.flatMap(({ row, placed }): DiscoveryUpsert[] => {
    const cloudRemote = evidenceAt(row)?.cloudRepository;
    return cloudRemote === undefined || cloudRemote === row.cloudRemote
      ? []
      : [
          {
            kind: 'facts',
            workingCopyId: row.workingCopyId,
            cloudRemote,
            seen: { locator: workingCopyLocatorKey(placed), cloudRemote: row.cloudRemote },
          },
        ];
  });

/**
 * Decide a pass's writes by the classification table (project identity blueprint, Discovery classification): rows
 * re-pointed to their copy's new place, directories registered by the key rule with their byte-copy hold, and rows
 * dropped with their device state once a probe read their place vacant. A directory whose place is unproven, or that a
 * duplicated workspace row may claim, is marked `route-blocked` and neither listed nor registered this pass.
 */
export const planDiscovery = async (scan: DiscoveryScan, ports: DiscoveryPlanPorts): Promise<DiscoveryPlan> => {
  const { quarantinedLocators } = scan;
  let { result } = scan;
  const workspaces = await listWorkspaces();
  const listedRootOf = listedRootKeys(result);
  const base: Omit<ReconcileInput, 'probes'> = {
    rows: scan.rows,
    entries: result.entries,
    rootStatuses: new Map(result.roots.map((root) => [persistentStorageRootKey(root.root), root.status] as const)),
    knownWorkspaces: new Set(workspaces.map((workspace) => workspace.workspaceId)),
    quarantined: new Set(quarantinedLocators.keys()),
    rootKeyOf: (row) => {
      /* A root that is one folder with another (OQ10) lists its directories under that root's key, so a row on it is
       * placed there: otherwise its directory would read as a new copy beside its own row. */
      const root = rowRootKey(row);
      return root === undefined ? undefined : listedRootOf(root);
    },
  };
  const probes = await probeRows(rowsToProbe(base), ports.probe);

  /* Evidence is read only where a project has more than one copy here. Before the pass is reconciled: each directory no
   * row names, beside another copy (an ambiguous move is paired by its devices), and that copy's own place when its row
   * holds no devices yet. */
  const rowPlaces = new Set(
    scan.rows.flatMap((row) => {
      const root = base.rootKeyOf(row);
      return root === undefined ? [] : [placeKey(root, row.providerBasePath)];
    }),
  );
  const valid = result.entries.filter(
    (entry): entry is Extract<LibraryDiscoveryEntry, { status: 'valid' }> => entry.status === 'valid',
  );
  const unnamed = valid.filter(
    (entry) => !rowPlaces.has(placeKey(entry.locator.storageRootKey, entry.locator.relativeDirectory)),
  );
  const entryAt = new Map(
    result.entries.map((entry) => [placeKey(entry.locator.storageRootKey, entry.locator.relativeDirectory), entry]),
  );
  const copiesOf = (projectId: ProjectId): number =>
    scan.rows.filter((row) => row.projectId === projectId).length +
    unnamed.filter((entry) => entry.projectId === projectId).length;
  const shared = new Set(unnamed.filter((entry) => copiesOf(entry.projectId) > 1).map((entry) => entry.projectId));
  const evidence = new Map<string, CopyEvidence>();
  const unreadable = new Set<string>();
  /* Each place is read once a pass; one that could not be read stays unread, which holds (unknown is never absent). */
  const readEvidence = async (entries: readonly ValidEntry[]): Promise<void> => {
    for (const { projectId, locator } of entries) {
      const place = placeKey(locator.storageRootKey, locator.relativeDirectory);
      if (evidence.has(place) || unreadable.has(place)) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- a few small reads, only where a project has more than one copy.
      const read = await ports.readEvidence(projectId, locator).catch(() => undefined);
      if (read === undefined) {
        unreadable.add(place);
      } else {
        evidence.set(place, read);
      }
    }
  };
  await readEvidence([
    ...unnamed.filter((entry) => shared.has(entry.projectId)),
    ...valid
      .filter(
        (entry) =>
          shared.has(entry.projectId) &&
          rowPlaces.has(placeKey(entry.locator.storageRootKey, entry.locator.relativeDirectory)),
      )
      .filter((entry) =>
        scan.rows.some(
          (row) =>
            row.projectId === entry.projectId &&
            row.recordDevices === undefined &&
            base.rootKeyOf(row) === entry.locator.storageRootKey &&
            row.providerBasePath === entry.locator.relativeDirectory,
        ),
      ),
  ]);

  const reconciliation = reconcileWorkingCopies({ ...base, probes, evidence });
  const dropped = new Set(reconciliation.drops.map(({ row }) => row));
  const kept = scan.rows.filter((row) => !dropped.has(row));
  /* How many copies of a project this device holds after the pass: its kept rows and the directories it registers. */
  const copiesHere = (projectId: ProjectId): number =>
    kept.filter((row) => row.projectId === projectId).length +
    reconciliation.registrations.filter(({ entry }) => entry.projectId === projectId).length;
  /* A copy a pass registered with no hold, before its siblings' devices were known, is compared again at every pass
   * until it opens or is held (OQ20). */
  const compared = reconciliation.known.filter(
    ({ row }) =>
      row.origin === 'discovered' &&
      row.recordDevices === undefined &&
      row.cloudHeld === undefined &&
      copiesHere(row.projectId) > 1,
  );
  const comparedProjects = new Set(compared.map(({ row }) => row.projectId));
  /* After it, every place byte-copy detection compares: each directory registered beside another copy, whatever row
   * named its place before (a byte copy written over a stale row's directory is a new copy, index-contract A1), each
   * known copy beside another whose row holds no devices yet, and every known copy of a project compared again. */
  await readEvidence([
    ...reconciliation.registrations.flatMap(({ entry }) => (copiesHere(entry.projectId) > 1 ? [entry] : [])),
    ...reconciliation.known.flatMap(({ row, entry }) =>
      copiesHere(row.projectId) > 1 && (row.recordDevices === undefined || comparedProjects.has(row.projectId))
        ? [entry]
        : [],
    ),
  ]);
  const worker = await ports.readiedWorker();
  const recover = await recoverableKeys(
    worker,
    ports.journaled?.() ?? [],
    reconciliation.registrations.map(({ entry }) => entry.locator),
  );
  /* A row's place after this pass: a re-pointed row is at its new directory, where its evidence was read. */
  const repointedTo = new Map(
    reconciliation.repoints.map(
      ({ row, entry }) => [row, placeKey(entry.locator.storageRootKey, entry.locator.relativeDirectory)] as const,
    ),
  );
  const placeOf = (row: WorkingCopyRow): string | undefined => {
    const root = base.rootKeyOf(row);
    return repointedTo.get(row) ?? (root === undefined ? undefined : placeKey(root, row.providerBasePath));
  };
  const evidenceAt = (row: WorkingCopyRow): CopyEvidence | undefined => {
    const place = placeOf(row);
    return place === undefined ? undefined : evidence.get(place);
  };
  const siblingDevices = (row: WorkingCopyRow): OwnRecordDevices | undefined => {
    const read = evidenceAt(row)?.devices;
    if (row.recordDevices === undefined || read === undefined) {
      return row.recordDevices ?? read;
    }
    return {
      current: [...new Set([...row.recordDevices.current, ...read.current])],
      retired: [...new Set([...row.recordDevices.retired, ...read.retired])],
    };
  };
  const taken = new Set<string>(scan.rows.map((row) => row.workingCopyId));
  const registered: Array<{ projectId: ProjectId; devices: OwnRecordDevices | undefined }> = [];
  const registeredPlaces: Array<{ place: string; projectId: ProjectId; recoveredKey?: WorkingCopyId }> = [];
  const upserts: DiscoveryUpsert[] = reconciliation.repoints.map(({ row, entry }) => ({
    kind: 'repoint',
    row: repointedRow(row, entry.locator),
  }));
  for (const { entry } of reconciliation.registrations) {
    const place = placeKey(entry.locator.storageRootKey, entry.locator.relativeDirectory);
    const siblings = [
      ...kept.filter((row) => row.projectId === entry.projectId).map((row) => siblingDevices(row)),
      ...registered.filter((earlier) => earlier.projectId === entry.projectId).map((earlier) => earlier.devices),
    ];
    const read = evidence.get(place);
    /* The earliest registered copy keeps its devices; a later one is compared with it (OQ12). Every registration with
     * a sibling was read above, so no evidence here means it could not be read, which holds. */
    const cloudHeld = detectByteCopy(read, siblings);
    registered.push({ projectId: entry.projectId, devices: read?.devices });
    const recoveredKey = recover(entry.projectId, entry.locator);
    const recoverable = recoveredKey !== undefined && !taken.has(recoveredKey);
    if (recoverable) {
      taken.add(recoveredKey);
    }
    registeredPlaces.push({ place, projectId: entry.projectId, ...(recoverable ? { recoveredKey } : {}) });
    upserts.push({
      kind: 'register',
      registration: {
        location: routeConfigFor(entry.projectId, entry.locator),
        origin: 'discovered',
        ...(recoverable ? { recoveredKey } : {}),
        ...(cloudHeld === undefined ? {} : { cloudHeld }),
        ...cloudRemoteOf(read),
      },
    });
  }
  upserts.push(
    ...cloudRemoteFacts(
      [
        ...reconciliation.known.map(({ row }) => ({ row, placed: row })),
        ...reconciliation.repoints.map(({ row, entry }) => ({ row, placed: repointedRow(row, entry.locator) })),
      ],
      evidenceAt,
    ),
  );
  /* A copy compared again is compared with the earlier copies only: not with another copy compared again, nor with one
   * held from the cloud, whose devices it rotated away from its source; and only with one whose devices are known, so
   * a sibling whose folder went away holds nothing it did not hold before. Its current devices are compared with each
   * sibling's current devices only: a sibling that opened rotated the device it shared with its source into its
   * retired set, and matching that would hold the source (retired devices are matched at registration only). A sibling
   * whose evidence could not be read is compared by the current devices its row stored at its last open (OQ20: missing
   * evidence holds); one that never opened, so with no devices known either way, is left out, never read as unheld. A
   * copy whose own evidence could not be read waits for a later pass instead of taking a hold with no devices (unknown
   * is never absent). */
  const comparedRows = new Set(compared.map(({ row }) => row));
  const currentOf = (row: WorkingCopyRow): OwnRecordDevices | undefined => {
    const place = placeOf(row);
    const read = place === undefined ? undefined : evidence.get(place);
    const current = read === undefined ? row.recordDevices?.current : read.devices?.current;
    return current === undefined || current.length === 0 ? undefined : { current, retired: [] };
  };
  for (const { row, entry } of compared) {
    const own = evidence.get(placeKey(entry.locator.storageRootKey, entry.locator.relativeDirectory));
    if (own === undefined) {
      continue;
    }
    const siblings = kept
      .filter((other) => {
        const place = placeOf(other);
        return (
          other !== row &&
          other.projectId === row.projectId &&
          !comparedRows.has(other) &&
          other.cloudHeld === undefined &&
          !(place !== undefined && unreadable.has(place) && other.recordDevices === undefined) &&
          evidenceAt(other)?.held !== true
        );
      })
      .flatMap((other) => currentOf(other) ?? []);
    const cloudHeld = siblings.length === 0 ? undefined : detectByteCopy(own, siblings);
    if (cloudHeld !== undefined) {
      upserts.push({ kind: 'hold', workingCopyId: row.workingCopyId, cloudHeld });
    }
  }
  /* Configs the store upgrade did not carry over, because another config named their directory (OQ13). One whose key a
   * row holds or this pass takes back is settled. Its device state is swept when its workspace is gone; when another
   * key now holds its project at its place, so nothing can take its key back; or when a probe of its place reads its
   * project vacant, which is asked only where the pass read the root whole and the place shows no copy of the project
   * (absent, or a valid directory of another project). An unreadable or unproven place, or one an unfinished operation
   * claims, waits for a later pass (index-contract A1: unknown is never absent, a failure is never vacant). */
  const sweeps: WorkingCopyId[] = [];
  const settled: WorkingCopyId[] = [];
  const takenBack = new Set(
    upserts.flatMap((upsert) =>
      upsert.kind === 'register' && upsert.registration.recoveredKey !== undefined
        ? [upsert.registration.recoveredKey]
        : [],
    ),
  );
  /* Each place another row now holds for its project: a known row, a re-pointed one, or a registration. */
  const heldBy = new Map<string, Array<{ projectId: ProjectId; workingCopyId?: WorkingCopyId }>>();
  const holdAt = (place: string, holder: { projectId: ProjectId; workingCopyId?: WorkingCopyId }): void => {
    heldBy.set(place, [...(heldBy.get(place) ?? []), holder]);
  };
  for (const { row, entry } of [...reconciliation.known, ...reconciliation.repoints]) {
    holdAt(placeKey(entry.locator.storageRootKey, entry.locator.relativeDirectory), row);
  }
  for (const { place, projectId, recoveredKey } of registeredPlaces) {
    holdAt(place, { projectId, ...(recoveredKey === undefined ? {} : { workingCopyId: recoveredKey }) });
  }
  const unproven: WorkingCopyRow[] = [];
  for (const row of await upgradeDroppedRows()) {
    /* A separated row's old key is the separation's to release, composer records and all; a pass never sweeps it (W9). */
    if (row.reason === 'separated') {
      continue;
    }
    const root = base.rootKeyOf(row);
    const place = root === undefined ? undefined : placeKey(root, row.providerBasePath);
    const entry = place === undefined ? undefined : entryAt.get(place);
    if (scan.rows.some((other) => other.workingCopyId === row.workingCopyId) || takenBack.has(row.workingCopyId)) {
      settled.push(row.workingCopyId);
    } else if (row.backend === 'webaccess' && !base.knownWorkspaces.has(row.workspaceId)) {
      sweeps.push(row.workingCopyId);
    } else if (root === undefined || place === undefined || base.quarantined.has(place)) {
      continue;
    } else if (
      (heldBy.get(place) ?? []).some(
        (holder) => holder.projectId === row.projectId && holder.workingCopyId !== row.workingCopyId,
      )
    ) {
      sweeps.push(row.workingCopyId);
    } else if (
      base.rootStatuses.get(root) === 'complete' &&
      (entry === undefined || (entry.status === 'valid' && entry.projectId !== row.projectId))
    ) {
      unproven.push(row);
    }
  }
  if (unproven.length > 0) {
    const vacancies = await probeRows(unproven, ports.probe);
    sweeps.push(
      ...unproven.flatMap((row) => (vacancies.get(row.workingCopyId) === 'vacant' ? [row.workingCopyId] : [])),
    );
  }
  if (sweeps.length + settled.length > 0) {
    upserts.push({ kind: 'settle-dropped', workingCopyIds: [...settled, ...sweeps] });
  }
  if (reconciliation.drops.length > 0) {
    upserts.push({
      kind: 'drop-seen',
      rows: reconciliation.drops.map(({ row }) => ({
        workingCopyId: row.workingCopyId,
        projectId: row.projectId,
        locator: workingCopyLocatorKey(row),
      })),
    });
  }
  if (reconciliation.blocked.length > 0) {
    const blocked = new Set(reconciliation.blocked);
    result = {
      ...result,
      entries: result.entries.map((entry) =>
        entry.status === 'valid' && blocked.has(entry) ? { ...entry, status: 'route-blocked' } : entry,
      ),
    };
  }
  return {
    result,
    writes: { upserts, deletes: [...reconciliation.drops.map(({ row }) => row.workingCopyId), ...sweeps] },
  };
};

/**
 * The deletes of a pass that still apply: a dropped row's only while the stored row is the one the pass read, holding
 * the same project at the same place with no separation under way or being undone (W9, W10 review). The pass read its
 * rows before it probed, so a row **Make a separate project** marked before its identity write (the write the probe
 * then read as a vacancy) is marked by the time this reads it, and keeps its device state. Every other delete (a swept
 * key no row holds) applies.
 */
const stillDroppable = async (writes: DiscoveryWrites): Promise<readonly string[]> => {
  const seen = new Map(
    (writes.upserts as readonly DiscoveryUpsert[]).flatMap((upsert) =>
      upsert.kind === 'drop-seen' ? upsert.rows.map((row) => [row.workingCopyId as string, row] as const) : [],
    ),
  );
  const checked = writes.deletes.flatMap((key) => {
    const read = seen.get(key);
    return read === undefined ? [] : [read.workingCopyId];
  });
  if (checked.length === 0) {
    return writes.deletes;
  }
  const stored = await getWorkingCopyRows(checked);
  return writes.deletes.filter((key) => {
    const read = seen.get(key);
    if (read === undefined) {
      return true;
    }
    const row = stored.get(read.workingCopyId);
    return (
      row !== undefined &&
      row.separating === undefined &&
      row.rollingBack === undefined &&
      row.projectId === read.projectId &&
      workingCopyLocatorKey(row) === read.locator
    );
  });
};

/**
 * Apply a pass's writes: the dropped rows' device state, then their rows with the re-points, then the registrations,
 * then the roots. Once device state is deleted its row follows, so nothing stops between the two. The upserts are new
 * writes: `stopped` is asked once more after the deletes, and when a newer build took over meanwhile they are skipped
 * (DF20).
 */
export const applyDiscovery = async (
  fileManager: ProjectLibraryFileManager,
  worker: () => Promise<ProjectLibraryObjectStore>,
  {
    writes,
    stopped,
    releaseIntent,
  }: Readonly<{
    writes: DiscoveryWrites;
    stopped: () => boolean;
    /** Forget a dropped copy's cloud intent, device state kept outside the worker (W5 obligation, W7). */
    releaseIntent?: (workingCopyId: WorkingCopyId) => void;
  }>,
): Promise<Readonly<{ skipped: boolean }>> => {
  const deletes = await stillDroppable(writes);
  if (deletes.length > 0) {
    const readied = await worker();
    /* Each dropped row's own device state, by its key: no other copy's state is under it (W5). A key that does not
     * read as one names no device state. */
    await Promise.all(
      deletes.flatMap((routeKey) => {
        const key = rowKeyOf(routeKey);
        return key === undefined ? [] : [readied.deleteProjectResources(key)];
      }),
    );
    for (const routeKey of deletes) {
      const key = rowKeyOf(routeKey);
      if (key !== undefined) {
        releaseIntent?.(key);
      }
    }
  }
  const upserts = writes.upserts as readonly DiscoveryUpsert[];
  const skipped = upserts.length > 0 && stopped();
  const applied = skipped ? [] : upserts;
  const repoints = applied.flatMap((upsert) => (upsert.kind === 'repoint' ? [upsert.row] : []));
  const registrations = applied.flatMap((upsert) => (upsert.kind === 'register' ? [upsert.registration] : []));
  const facts = applied.flatMap((upsert) =>
    upsert.kind === 'facts'
      ? [{ workingCopyId: upsert.workingCopyId, cloudRemote: upsert.cloudRemote, seen: upsert.seen }]
      : [],
  );
  if (repoints.length > 0 || deletes.length > 0 || facts.length > 0) {
    /* The facts go in the moves' own transaction: a pass adds no write of its own for them (OQ7). */
    await applyProjectFileSystemConfigChanges({ upserts: repoints, deletes, ...(facts.length > 0 ? { facts } : {}) });
  }
  if (registrations.length > 0) {
    const outcomes = await registerWorkingCopies(registrations);
    const skipped = outcomes.filter((outcome) => outcome.status === 'skipped');
    if (skipped.length > 0) {
      /* A place another project's row names, or one this build cannot read, stays unregistered and unlisted: the next
       * pass that finds the row gone, or its directory read whole, registers it. */
      console.warn(
        `[ProjectLibrary] ${String(skipped.length)} directories were not registered: another row names them`,
      );
    }
  }
  const settledDrops = applied.flatMap((upsert) => (upsert.kind === 'settle-dropped' ? upsert.workingCopyIds : []));
  if (settledDrops.length > 0) {
    await settleUpgradeDroppedWorkingCopies(settledDrops);
  }
  const holds = applied.flatMap((upsert) => (upsert.kind === 'hold' ? [upsert] : []));
  if (holds.length > 0) {
    await setWorkingCopyHolds(holds.map(({ workingCopyId, cloudHeld }) => ({ workingCopyId, cloudHeld })));
  }
  /* A fact changes no route, so a pass that wrote only facts has no roots to sync. */
  if (applied.some((upsert) => upsert.kind !== 'facts') || deletes.length > 0) {
    await fileManager.workspace.syncProjectRoots();
  }
  return { skipped };
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Route access reads. */

/**
 * The keys a route's key names, reading the route's row when this realm has not read it yet (W7): a minted key's
 * project id is the row's, never one guessed from the key.
 *
 * @param routeKey - The route's key.
 * @returns The route id and the project id.
 * @throws {UnknownWorkingCopyError} When no row holds a minted key, or the key is neither shape.
 */
export const resolveRouteKeys = async (
  routeKey: string,
): Promise<Readonly<{ routeId: WorkingCopyId; projectId: ProjectId }>> => {
  if (knownWorkingCopy(routeKey) === undefined) {
    await getProjectFileSystemConfig(routeKey).catch(() => undefined);
  }
  return routeKeysOf(routeKey);
};

/**
 * Read the library row, re-minting it from disk when it is missing. A missing
 * row means the origin was evicted (or this profile has never seen the
 * project), so trash state and recency are recovered from
 * `<project>/.tau/library.json` and the manifest mtime rather than invented.
 */
export const ensureProjectLibraryState = async (
  recordFiles: ProjectLibraryFileClient,
  worker: ProjectLibraryObjectStore,
  routeKey: string,
): Promise<ProjectLibraryState> => {
  /* The route's library row, by the route row's keys. */
  const { routeId, projectId } = await resolveRouteKeys(routeKey);
  const existing = await worker.getProjectLibraryState(routeId);
  if (existing) {
    return existing;
  }
  return worker.createProjectLibraryState(
    await readLibraryStateFromDisk(recordFiles, { workingCopyId: routeId, projectId }),
  );
};

/**
 * A pass as one route sees it: the entry for the directory the route's row names, carrying the row's project id, is
 * marked with the route's key, and no other entry is, so another copy of the project never answers for this route. A key
 * no row holds marks nothing: its project is missing here, whatever copies of a project id it spells exist.
 *
 * @param result - The pass.
 * @param routeKey - The route's key.
 * @returns The pass, with the route's own directory marked by its key.
 */
export const routeDiscoveryView = async (
  result: LibraryDiscoveryResult,
  routeKey: string,
): Promise<RouteDiscoveryResult> => {
  const row = await getProjectFileSystemConfig(routeKey);
  if (row === undefined || row.backend === 'memory') {
    return result;
  }
  const place = locatorKey(listedRootKeys(result)(persistentStorageRootKey(row)), row.providerBasePath);
  return {
    ...result,
    entries: result.entries.map((entry) =>
      'projectId' in entry &&
      entry.projectId === row.projectId &&
      locatorKey(entry.locator.storageRootKey, entry.locator.relativeDirectory) === place
        ? { ...entry, routeKey }
        : entry,
    ),
  };
};

/**
 * Why a project the pass did not find cannot open: `unavailable` when its root was inaccessible or its identity could
 * not be read, `conflict` for a foreign identity, otherwise `missing`.
 */
export const classifyMissingProject = async (
  routeKey: string,
  discovery: LibraryDiscoveryResult,
): Promise<'unavailable' | 'conflict' | 'missing'> => {
  /* The route's own row: another copy of its project elsewhere says nothing about this one. */
  const config = await getProjectFileSystemConfig(routeKey);
  if (
    config &&
    config.backend !== 'memory' &&
    discovery.roots.some(
      (root) =>
        root.status === 'inaccessible' && persistentStorageRootKey(root.root) === persistentStorageRootKey(config),
    )
  ) {
    return 'unavailable';
  }
  /* A workspace whose folder access was withdrawn (Disconnect, or the handle gone) keeps its identity and bindings: the
   * project is on storage this device cannot reach now, not missing (W30, storage `revoked`), so the route says to
   * reconnect it rather than that the project does not exist. */
  if (
    config?.backend === 'webaccess' &&
    (await getWorkspace(config.workspaceId)) === undefined &&
    (await getWorkspaceMetadata(config.workspaceId)) !== undefined
  ) {
    return 'unavailable';
  }
  const identityFailure = discovery.entries.find(
    (entry) =>
      entry.status === 'invalid' &&
      routeBindsLocator(config, entry.locator) &&
      (entry.issue.code === 'identity-invalid' ||
        entry.issue.code === 'identity-conflict' ||
        entry.issue.code === 'identity-unavailable'),
  );
  if (identityFailure?.status === 'invalid') {
    return identityFailure.issue.code === 'identity-unavailable' ? 'unavailable' : 'conflict';
  }
  return 'missing';
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* The listing. */

/** One listed working copy: its two keys and where the pass found it. */
type ListedCopy = Readonly<{ workingCopyId: WorkingCopyId; projectId: ProjectId; locator: ProjectLibraryStateLocator }>;

const sameLocator = (left: ProjectLibraryStateLocator | undefined, right: ProjectLibraryStateLocator): boolean =>
  left?.storageRootKey === right.storageRootKey && left.relativeDirectory === right.relativeDirectory;

/**
 * Each listed copy's library row, recovering a missing one from the copy's own files, and recording where the pass
 * found it (project identity blueprint OQ21): a row whose locator is absent or changed gets the pass's, in one write.
 * The locator recorded is the place each listed row names.
 */
const ensureProjectLibraryStates = async (
  recordFiles: ProjectLibraryFileClient,
  worker: ProjectLibraryObjectStore,
  copies: readonly ListedCopy[],
): Promise<ReadonlyMap<WorkingCopyId, ProjectLibraryState>> => {
  const states = await worker.getProjectLibraryStates(copies.map(({ workingCopyId }) => workingCopyId));
  const byCopy = new Map(states.map((state) => [state.workingCopyId, state] as const));
  const missing = copies.filter(({ workingCopyId }) => !byCopy.has(workingCopyId));
  const recovered: ProjectLibraryState[] = [];
  for (let offset = 0; offset < missing.length; offset += libraryRecoveryConcurrency) {
    recovered.push(
      // oxlint-disable-next-line eslint/no-await-in-loop -- Chunked filesystem reads bound handle pressure.
      ...(await Promise.all(
        missing
          .slice(offset, offset + libraryRecoveryConcurrency)
          .map(async (copy) => ({ ...(await readLibraryStateFromDisk(recordFiles, copy)), locator: copy.locator })),
      )),
    );
  }
  const created = recovered.length === 0 ? [] : await worker.createProjectLibraryStates(recovered);
  for (const state of created) {
    byCopy.set(state.workingCopyId, state);
  }
  const moved = copies.filter(
    ({ workingCopyId, locator }) => !sameLocator(byCopy.get(workingCopyId)?.locator, locator),
  );
  if (moved.length === 0) {
    return byCopy;
  }
  try {
    await worker.setProjectLibraryLocators(moved.map(({ workingCopyId, locator }) => ({ workingCopyId, locator })));
  } catch (error) {
    /* A place is only what a lost row's key is recovered from (OQ21): the listing stands, and the next pass, which
     * still finds the row's locator absent or changed, writes it again. */
    console.warn('[ProjectLibrary] failed to record where each copy is; the next pass retries', error);
    return byCopy;
  }
  for (const { workingCopyId, locator } of moved) {
    const state = byCopy.get(workingCopyId);
    if (state !== undefined) {
      byCopy.set(workingCopyId, { ...state, locator });
    }
  }
  return byCopy;
};

/** The binding repairs a pass's `route-blocked` webaccess entries offer, grouped by the workspace that holds them. */
/** A group of binding repairs, with the repairs it would apply. */
export type WorkspaceBindingRepairPlan = WorkspaceBindingRepairGroup & Readonly<{ repairs: WorkspaceBindingRepair[] }>;

export const deriveWorkspaceBindingRepairs = async (
  discovery: LibraryDiscoveryResult,
  rows?: readonly WorkingCopyRow[],
): Promise<WorkspaceBindingRepairPlan[]> => {
  if (!discovery.entries.some((entry) => entry.status === 'route-blocked' && entry.locator.backend === 'webaccess')) {
    return [];
  }
  const [configs, workspaces] = await Promise.all([rows ?? getAllProjectFileSystemConfigs(), listWorkspaces()]);
  /* The row a blocked directory's repair re-points: its project's webaccess row naming the same directory in another
   * workspace (audit row 12, restated over rows). */
  const sourceRowOf = (entry: Readonly<{ projectId: string; locator: ProjectLocator }>): WorkingCopyRow | undefined =>
    configs.find(
      (config) =>
        config.projectId === entry.projectId &&
        config.backend === 'webaccess' &&
        config.providerBasePath === entry.locator.relativeDirectory &&
        (entry.locator.backend !== 'webaccess' || config.workspaceId !== entry.locator.workspaceId),
    );
  const workspaceById = new Map(workspaces.map((workspace) => [workspace.workspaceId, workspace] as const));
  const completeWorkspaceIds = new Set(
    discovery.roots.flatMap(({ root, status }) =>
      status === 'complete' && root.backend === 'webaccess' ? [root.workspaceId] : [],
    ),
  );
  const blocked = discovery.entries.filter(
    (
      entry,
    ): entry is Extract<LibraryDiscoveryEntry, { status: 'route-blocked' }> & {
      locator: Extract<ProjectLocator, { backend: 'webaccess' }>;
    } =>
      entry.status === 'route-blocked' &&
      entry.locator.backend === 'webaccess' &&
      completeWorkspaceIds.has(entry.locator.workspaceId),
  );
  /* Several copies of one project are legal (W7), so the old one-occurrence guard is restated over rows: a repair
   * re-points a row only when exactly one blocked directory names it. Two nominees for one row repair neither. */
  const nomineesByRow = Map.groupBy(blocked, (entry) => sourceRowOf(entry)?.workingCopyId);
  const sourceWorkspaceIds = new Set(
    blocked.flatMap((entry) => {
      const config = sourceRowOf(entry);
      return config?.backend === 'webaccess' ? [config.workspaceId] : [];
    }),
  );
  const sourceEntries = await Promise.all(
    [...sourceWorkspaceIds].map(async (workspaceId) => ({ workspaceId, entry: await getWorkspace(workspaceId) })),
  );
  const connectedSources = new Set(
    sourceEntries.filter(({ entry }) => entry !== undefined).map(({ workspaceId }) => workspaceId),
  );
  const candidates = blocked.flatMap((entry) => {
    const config = sourceRowOf(entry);
    if (
      config?.backend !== 'webaccess' ||
      config.workspaceId === entry.locator.workspaceId ||
      config.providerBasePath !== entry.locator.relativeDirectory ||
      !workspaceById.has(config.workspaceId) ||
      connectedSources.has(config.workspaceId) ||
      nomineesByRow.get(config.workingCopyId)?.length !== 1
    ) {
      return [];
    }
    return [
      {
        canonicalWorkspaceId: entry.locator.workspaceId,
        workspaceName: workspaceById.get(entry.locator.workspaceId)?.name ?? entry.locator.workspaceId,
        repair: {
          workingCopyId: config.workingCopyId,
          projectId: entry.projectId,
          sourceWorkspaceId: config.workspaceId,
          providerBasePath: config.providerBasePath,
        } satisfies WorkspaceBindingRepair,
      },
    ];
  });
  const byWorkspace = Map.groupBy(candidates, ({ canonicalWorkspaceId }) => canonicalWorkspaceId);
  return [...byWorkspace].map(([canonicalWorkspaceId, group]) => ({
    canonicalWorkspaceId,
    workspaceName: group[0]!.workspaceName,
    projectCount: group.length,
    repairs: group.map(({ repair }) => repair),
  }));
};

/**
 * The listing from discovery alone, for a start whose local databases cannot be opened (desktop resilient startup
 * blueprint R7, B5). Home's files are on disk, so its projects list and open without a library row: each project's
 * state is read from its own files (`.tau/library.json` and the manifest's time), as a missing row is recovered, and
 * nothing is written. Slugs use whatever workspace rows can still be read; Home's need none.
 *
 * @param recordFiles - The record client that reads each project's own files.
 * @param listing - The pass's listing.
 * @returns The listing, with no recoveries and no binding repairs.
 * @public
 */
export const buildDiscoveryOnlyListing = async (
  recordFiles: ProjectLibraryFileClient,
  listing: LibraryDiscoveryResult,
): Promise<ProjectListing> => {
  const validEntries = listing.entries.filter(
    (entry): entry is Extract<LibraryDiscoveryEntry, { status: 'valid' }> => entry.status === 'valid',
  );
  /* With no row store there is no row to name a copy by. A project one directory holds keeps the key its project id
   * names, which the route without a database resolves; each directory of an id several hold lists under a key derived
   * from its place for the session, never written anywhere (I1). */
  const copies = Map.groupBy(validEntries, (entry) => entry.projectId);
  const keyOf = ({ projectId, locator }: (typeof validEntries)[number]): WorkingCopyId =>
    (copies.get(projectId)?.length ?? 0) > 1
      ? sessionWorkingCopyId(locator.storageRootKey, locator.relativeDirectory)
      : migratedWorkingCopyId(projectId);
  const [workspaces, states] = await Promise.all([
    listWorkspaces().catch((): Workspace[] => []),
    Promise.all(
      validEntries.map(async (entry) =>
        readLibraryStateFromDisk(recordFiles, { workingCopyId: keyOf(entry), projectId: entry.projectId }),
      ),
    ),
  ]);
  const projects: ProjectLibraryEntry[] = validEntries.map((entry, index) => {
    const slugs = projectSlugsOf(entry.locator, workspaces);
    return {
      projectId: entry.projectId,
      manifest: entry.manifest,
      library: states[index]!,
      locator: entry.locator,
      ...(slugs === undefined ? {} : { slugs }),
      ...(entry.issue === undefined ? {} : { issue: entry.issue }),
      ...(entry.modifiedAt === undefined ? {} : { modifiedAt: entry.modifiedAt }),
    };
  });
  return {
    projects,
    conflicts: listing.entries.filter(
      (entry): entry is Exclude<LibraryDiscoveryEntry, { status: 'valid' }> => entry.status !== 'valid',
    ),
    recoveries: [],
    workspaceBindingRepairs: [],
  };
};

/** Base-62 digits, for a session key's 21 characters after its `wc_` prefix. */
const sessionKeyDigits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * A working-copy key for a directory with no row, derived from its place, so it is the same for the session and never
 * stored (project identity I1, R7): two 64-bit FNV-1a hashes of the place, read as 21 base-62 digits.
 *
 * @param storageRootKey - The directory's root.
 * @param relativeDirectory - The directory under it.
 * @returns The key.
 */
/* oxlint-disable no-bitwise -- FNV-1a is a hash of 64-bit words: its xor, mask and shifts are bit operations. */
const sessionWorkingCopyId = (storageRootKey: string, relativeDirectory: string): WorkingCopyId => {
  const place = placeKey(storageRootKey, relativeDirectory);
  const prime = 0x1_00_00_00_01_b3n;
  const mask = (1n << 64n) - 1n;
  let low = 0xcb_f2_9c_e4_84_22_23_25n;
  let high = 0x84_22_23_25_cb_f2_9c_e4n;
  for (const unit of place) {
    const code = BigInt(unit.codePointAt(0) ?? 0);
    low = ((low ^ code) * prime) & mask;
    high = ((high ^ (code + 1n)) * prime) & mask;
  }
  let value = (high << 64n) | low;
  let digits = '';
  for (let index = 0; index < 21; index += 1) {
    digits += sessionKeyDigits[Number(value % 62n)];
    value /= 62n;
  }
  return workingCopyIdSchema.parse(`wc_${digits}`);
};
/* oxlint-enable no-bitwise -- End of the hash. */

/**
 * A project's library state read from its own files, with nothing written: what a start without its library database
 * shows (R7).
 *
 * @param recordFiles - The record client.
 * @param routeKey - The project route's key: its row's key.
 * @returns The state.
 * @public
 */
export const readProjectLibraryStateFromDisk = async (
  recordFiles: ProjectLibraryFileClient,
  routeKey: string,
): Promise<ProjectLibraryState> => {
  const { routeId, projectId } = await resolveRouteKeys(routeKey);
  return readLibraryStateFromDisk(recordFiles, { workingCopyId: routeId, projectId });
};

/**
 * A working copy's library state read from its own files: its Trash state from `.tau/library.json` and its recency
 * from the manifest's time, read through the copy's own route, `/projects/<workingCopyId>`.
 */
const readLibraryStateFromDisk = async (
  recordFiles: ProjectLibraryFileClient,
  { workingCopyId, projectId }: Readonly<{ workingCopyId: WorkingCopyId; projectId: ProjectId }>,
): Promise<ProjectLibraryState> => {
  const [tombstone, lastActivityAt] = await Promise.all([
    readProjectLibraryFile(recordFiles, workingCopyId),
    readManifestActivityAt(recordFiles, workingCopyId),
  ]);
  return {
    workingCopyId,
    projectId,
    lastActivityAt,
    ...(tombstone.deletedAt === undefined ? {} : { deletedAt: tombstone.deletedAt }),
  };
};

/** Enrich a pass's listing into what the library shows: library rows, slugs, conflicts, recoveries and repairs. */
export const buildProjectListing = async (
  {
    recordFiles,
    backgroundRecordFiles,
    worker,
  }: Readonly<{
    recordFiles: ProjectLibraryFileClient;
    /** The records in the background lane, for the recovery reads nobody waits on one by one (FW4). */
    backgroundRecordFiles?: ProjectLibraryFileClient | undefined;
    worker: ProjectLibraryObjectStore;
  }>,
  discovery: LibraryDiscoveryResult,
  recoveries: () => readonly PendingProjectRecovery[],
): Promise<ProjectListing> => {
  /* One listed row per working copy (OQ2): each directory is named by the row that names its place and holds its id.
   * A directory with no such row is not listed until a pass registers it: it has no key to route, lock or keep state
   * by. */
  const rows = await getAllProjectFileSystemConfigs();
  const listedRootOf = listedRootKeys(discovery);
  const rowAt = new Map(
    rows.flatMap((row) =>
      row.backend === 'memory'
        ? []
        : [[locatorKey(listedRootOf(persistentStorageRootKey(row)), row.providerBasePath), row] as const],
    ),
  );
  const listed = discovery.entries.flatMap((entry) => {
    if (entry.status !== 'valid') {
      return [];
    }
    const row = rowAt.get(locatorKey(entry.locator.storageRootKey, entry.locator.relativeDirectory));
    return row?.projectId === entry.projectId ? [{ entry, workingCopyId: row.workingCopyId, row }] : [];
  });
  // Slugs come from the same pass that produced the locators, so every
  // listing-fed surface can render its canonical `/w/…` link without a
  // second lookup (blueprint L1).
  const [workspaces, libraryStates, workspaceBindingRepairs] = await Promise.all([
    listWorkspaces(),
    ensureProjectLibraryStates(
      backgroundRecordFiles ?? recordFiles,
      worker,
      listed.map(({ entry: { projectId, locator }, workingCopyId }) => ({
        workingCopyId,
        projectId,
        locator: { storageRootKey: locator.storageRootKey, relativeDirectory: locator.relativeDirectory },
      })),
    ),
    deriveWorkspaceBindingRepairs(discovery, rows),
  ]);
  const projects: ProjectLibraryEntry[] = listed.map(({ entry, workingCopyId, row: { cloudRemote } }) => {
    const { locator } = entry;
    const slugs = projectSlugsOf(locator, workspaces);
    const workspaceName =
      locator.backend === 'webaccess'
        ? workspaces.find((workspace) => workspace.workspaceId === locator.workspaceId)?.name
        : undefined;
    return {
      projectId: entry.projectId,
      manifest: entry.manifest,
      library: libraryStates.get(workingCopyId)!,
      locator,
      ...(slugs === undefined ? {} : { slugs }),
      ...(workspaceName === undefined ? {} : { workspaceName }),
      ...(entry.issue === undefined ? {} : { issue: entry.issue }),
      ...(entry.modifiedAt === undefined ? {} : { modifiedAt: entry.modifiedAt }),
      /* The copy's own connection, for its cloud mark (OQ7); absent while the device has not read it. */
      ...(cloudRemote === undefined ? {} : { cloudRemote }),
    };
  });
  /* A row the pass did not list is away only when the pass could not read its root, or the root is not configured: a
   * cloud row of its project says where it is (OQ5). A row whose root the pass read, or read through another root that
   * is one folder with it (OQ10), is unlisted for a reason this listing does not know, so it is unknown, never away. */
  const listedKeys = new Set(listed.map(({ workingCopyId }) => workingCopyId));
  const rootStatus = new Map(discovery.roots.map((root) => [persistentStorageRootKey(root.root), root] as const));
  const invalidKeys = new Set(
    discovery.entries.flatMap((entry) => {
      if (!isByteDeterminedInvalid(entry)) {
        return [];
      }
      const row = rowAt.get(locatorKey(entry.locator.storageRootKey, entry.locator.relativeDirectory));
      return row === undefined ? [] : [row.workingCopyId];
    }),
  );
  const awayCopies: AwayCopyEntry[] = [];
  const unknownCopies: AwayCopyEntry[] = [];
  for (const row of rows) {
    if (row.backend === 'memory' || listedKeys.has(row.workingCopyId)) {
      continue;
    }
    const root = rootStatus.get(persistentStorageRootKey(row));
    const away = root === undefined || (root.status === 'inaccessible' && root.aliasOf === undefined);
    (away ? awayCopies : unknownCopies).push({
      workingCopyId: row.workingCopyId,
      projectId: row.projectId,
      place: workingCopyPlace(
        row,
        row.backend === 'webaccess'
          ? workspaces.find((workspace) => workspace.workspaceId === row.workspaceId)?.name
          : undefined,
      ),
      ...(row.unsyncedAtClose === true ? { unsyncedAtClose: true } : {}),
      ...(!away && invalidKeys.has(row.workingCopyId) ? { invalid: true } : {}),
    });
  }
  const conflicts: ProjectDiscoveryConflict[] = discovery.entries.filter(
    (entry): entry is Exclude<LibraryDiscoveryEntry, { status: 'valid' }> => entry.status !== 'valid',
  );
  return {
    projects,
    conflicts,
    recoveries: recoveries(),
    workspaceBindingRepairs: workspaceBindingRepairs.map(({ repairs: _repairs, ...group }) => group),
    ...(awayCopies.length === 0 ? {} : { awayCopies }),
    ...(unknownCopies.length === 0 ? {} : { unknownCopies }),
  };
};
