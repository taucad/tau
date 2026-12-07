/**
 * Handle, Workspace & Project-Config store.
 *
 * Persists `FileSystemDirectoryHandle` objects, workspace metadata, and
 * per-project filesystem configuration in a dedicated IndexedDB database
 * (`tau-fs-handles`, db schema v3).
 *
 * **Workspaces store** (`workspaces`, keyPath `workspaceId`):
 * Holds `{ workspaceId, name, lastConnectedAt }` for every
 * connected directory the user has linked. Identity is a `wsp_*` id minted
 * via `generatePrefixedId(idPrefix.workspace)` — the runtime `wsp_*` shape
 * is enforced by `createWorkspace` being the only mint site (per the
 * workspaces-foundation policy in `docs/policy/filesystem-authority-policy.md`
 * Rule 11).
 *
 * **Handles store** (`handles`, key = `workspaceId`):
 * Stores the actual `FileSystemDirectoryHandle` per workspace. Structured
 * cloning lets it survive sessions; the browser may revoke permission
 * between sessions, so callers must check permission after retrieval.
 *
 * **Working copies store** (`workingCopies`, keyPath `workingCopyId`, v5):
 * One row per project directory this device knows (project identity
 * blueprint, Data model): its locator fields, discriminated by `backend`
 * (webaccess rows carry their bound `workspaceId`), the project id last read
 * there (non-unique index `projectId`), and the durable spelling of its
 * directory (unique index `locator`), so any number of copies of one project
 * coexist and two rows never name one directory (I2). It supersedes the v4
 * `configs` store (keyPath `projectId`), which the upgrade copies from and
 * then leaves in place, unread, for one release (OQ13).
 *
 * **Meta store** (`meta`, keyPath `key`):
 * Stores cross-cutting profile metadata, including Home's pinned engine and
 * the last successful project-creation location.
 *
 * This module runs on the main thread only — permission APIs require a
 * window context.
 *
 * @see https://developer.mozilla.org/en-US/docs/Web/API/FileSystemDirectoryHandle
 */

import { Topic } from '@taucad/events';
import { idPrefix } from '@taucad/types/constants';
import { generateWorkingCopyId, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { generatePrefixedId } from '@taucad/utils/id';
import { assertRootedPath } from '@taucad/utils/path';
import type {
  CheckoutRootConfig,
  ProjectRootConfig,
  ProjectRootConfiguration,
  RootStatus,
  StorageRootConfig,
} from '@taucad/filesystem';
import type { WorkspaceMarker } from '@taucad/types';
import {
  parseWorkspaceMarker,
  projectIdSchema,
  serializeWorkspaceMarker,
  workspaceMarkerPath,
  workspaceMarkerSchemaUrl,
} from '@taucad/types';
import { resolveStorageRootKey } from '@taucad/filesystem/storage-root-key';
import { appMetaConfig } from '@taucad/ui-core/constants/meta.constants';
import { allocateSlug, projectNameToSlug } from '@taucad/ui-core/utils/project-directory.utils';
import {
  toStorageWriteError,
  WorkspaceIdentityConflictError,
  WorkspaceOverlapError,
} from '@taucad/ui-core/filesystem/workspace-errors';
import { probeHomeOpfs } from '#filesystem/home-opfs-probe.js';
import { hostPathName, isDesktopTarget, nodeHomeRoot } from '#filesystem/desktop-bridge.js';
import { nodeHost } from '#filesystem/node-host.js';
import { loadCode } from '@taucad/ui-core/lib/code-loading';
import { armDatabaseOpenDeadline } from '@taucad/ui-core/lib/database-open-deadline';
import type { ProjectCreationLocation } from '@taucad/ui-core/types/project-creation-location.types';
import { homeProjectCreationLocation } from '@taucad/ui-core/types/project-creation-location.types';
import type { PersistentStorageStatus } from '@taucad/ui-core/types/persistent-storage.types';
import { parseProjectCreationLocation } from '#utils/project-creation-location.utils.js';
import {
  copiedFolderKey,
  forgetWorkingCopies,
  rememberWorkingCopies,
  workingCopyLocatorKey,
  workingCopyRowFields,
} from '#filesystem/working-copy-row.js';
import type {
  CloudHeld,
  HeldChoice,
  OwnRecordDevices,
  SeparatingTo,
  WorkingCopyOrigin,
  WorkingCopyRow,
} from '#filesystem/working-copy-row.js';

const dbName = `${appMetaConfig.databasePrefix}fs-handles`;
const handlesStoreName = 'handles';
/* The v4 route store, keyed by project id: the v5 upgrade copies it into `workingCopies` and leaves it, unread, for one
 * release as the source to repair from (OQ13); a later version drops it. Nothing reads or writes it after the upgrade. */
const configsStoreName = 'configs';
const workingCopiesStoreName = 'workingCopies';
const workspacesStoreName = 'workspaces';
const metaStoreName = 'meta';
const dbVersion = 5;
const projectRootConfigurationChannelName = `${appMetaConfig.databasePrefix}project-root-configuration`;
const homeBackendMetaKey = 'home-storage-backend';
const projectCreationLocationMetaKey = 'project-creation-location';
const persistentStorageRequestMetaKey = 'persistent-storage-request';
/** Set in the upgrade that creates the database, cleared once the grant file's folders were adopted (R7). */
const grantsAdoptionMetaKey = 'grants-adoption-pending';
/**
 * The configs the v5 upgrade did not carry over, because another config named their directory (OQ13), and the rows a
 * create's commit replaced, each of those marked `reason: 'replaced'`.
 */
const upgradeDroppedMetaKey = 'working-copies-upgrade-dropped';
/**
 * `localStorage` mirror of Home's pin, read when the database cannot be opened or holds no pin (desktop resilient
 * startup blueprint D1, R7). @public
 */
export const homeBackendMirrorKey = 'tau:home-backend';
/** How long the shell may take to read one granted folder's marker before the folder is adopted under a new id. */
const markerReadDeadlineMilliseconds = 2000;

/**
 * Physical engine backing the system-owned Home workspace. `node` is the
 * desktop arm (charter ruling C1): Home lives on real disk under `userData`,
 * and the browser engines never enter the desktop data path.
 */
export type HomeStorageBackend = 'indexeddb' | 'opfs' | 'node';

type HomeBackendMeta = {
  readonly key: typeof homeBackendMetaKey;
  readonly backend: HomeStorageBackend;
};

type ProjectCreationLocationMeta = {
  readonly key: typeof projectCreationLocationMetaKey;
  readonly location: ProjectCreationLocation;
};

/**
 * Why a creation-location read answered Home. `workspace-unavailable` is the one reason that leaves the stored
 * preference in place: the folder is only missing, and the choice applies again when it is back (blueprint B9).
 */
export type ProjectCreationLocationRepairReason =
  | 'invalid'
  | 'unknown-workspace'
  | 'unsupported'
  | 'workspace-unavailable';

export type ProjectCreationLocationRead = {
  readonly location: ProjectCreationLocation;
  readonly repaired: ProjectCreationLocationRepairReason | undefined;
};

let unpinnedHomeBackend: Promise<HomeStorageBackend> | undefined;

let projectRootConfigurationChannel: BroadcastChannel | undefined;

function getProjectRootConfigurationChannel(): BroadcastChannel | undefined {
  if (typeof BroadcastChannel === 'undefined') {
    return undefined;
  }
  projectRootConfigurationChannel ??= new BroadcastChannel(projectRootConfigurationChannelName);
  return projectRootConfigurationChannel;
}

/**
 * Milliseconds. Trailing-edge only: one discovery reconcile writes a config row
 * per project, and every listening tab answers a notification with a full
 * `syncProjectRoots`. The durable writes stay one-per-mutation; only the
 * notification coalesces (DF10).
 */
const projectRootConfigurationPublishDebounce = 50;
let publishTimer: ReturnType<typeof setTimeout> | undefined;

function publishProjectRootConfigurationChange(): void {
  clearTimeout(publishTimer);
  publishTimer = setTimeout(() => {
    publishTimer = undefined;
    getProjectRootConfigurationChannel()?.postMessage(undefined);
  }, projectRootConfigurationPublishDebounce);
}

/** Subscribe to project-root configuration mutations made by another browser context. */
export function subscribeProjectRootConfigurationChanges(listener: () => void): () => void {
  const channel = getProjectRootConfigurationChannel();
  const stopNative = nodeHost()?.directories?.onChange(listener);
  channel?.addEventListener('message', listener);
  return () => {
    channel?.removeEventListener('message', listener);
    stopNative?.();
  };
}

async function withStorageWrite<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw toStorageWriteError(error);
  }
}

async function withProjectRootConfigurationMutation<T>(operation: () => Promise<T>): Promise<T> {
  const result = await withStorageWrite(operation);
  publishProjectRootConfigurationChange();
  return result;
}

// ============ Types ============

/**
 * Workspace metadata. The `workspaceId` is the canonical identity used by
 * `handles`, `configs.workspaceId`, and the picker's `id` option
 * (`showDirectoryPicker({ id })`). The persistent `configs.workspaceId`
 * is the only authority for the project ↔ workspace binding — workspace
 * picks happen via `bindProjectToWorkspace` on `useFileManager`, which
 * writes that row first and then triggers an FM machine reload (see
 * `docs/policy/filesystem-authority-policy.md` Rule 11).
 */
export type Workspace = {
  /** `wsp_<nanoid21>` — minted via `generatePrefixedId(idPrefix.workspace)`. */
  readonly workspaceId: string;
  /** Human label, defaults to `handle.name` at creation; editable. */
  name: string;
  /** `Date.now()` snapshot — sort key + UI freshness signal. */
  lastConnectedAt: number;
  /**
   * Slugified folder name, mirrored from `.tau/workspace.json`, and the first
   * segment of every `/w/{workspaceSlug}/{projectSlug}` URL bound to this
   * workspace. Unique across workspaces and never one of
   * {@link reservedWorkspaceSlugs} (blueprint D5). Required: a row minted
   * before slugs existed is backfilled on first read (L10).
   */
  slug: string;
  /**
   * Absolute host directory, present only on a **node** workspace — a folder
   * picked through the desktop dialog. A webaccess workspace is identified by
   * the `FileSystemDirectoryHandle` retained in the `handles` store; a picked
   * node folder has no handle, and its path *is* its physical identity
   * (`resolveStorageRootKey` keys node roots on it), so the row carries it.
   * Desktop Home is not a workspace row and keeps its ambient path — see
   * {@link ProjectFileSystemConfig}.
   */
  readonly path?: string;
  /**
   * Set on a node row adopted from the grant file after a database reset while its folder's marker could not be read
   * in time (R7): the row's id is a stand-in, and the first marker read through the file service may hand it the id
   * the marker names ({@link syncNodeWorkspaceMarker}).
   */
  readonly markerUnread?: true;
};

/** True when this workspace is a picked node folder rather than a webaccess handle. */
export const isNodeWorkspace = (workspace: Workspace): workspace is Workspace & { readonly path: string } =>
  workspace.path !== undefined;

/** Check the node host's current authority without reading the folder itself. */
export const isNodeWorkspaceConnected = async (workspace: Workspace): Promise<boolean> => {
  const host = nodeHost();
  if (workspace.path !== undefined && workspace.path === host?.nodeFs.homeRoot) {
    return true;
  }
  const grants = await host?.directories?.list();
  return grants?.includes(workspace.path ?? '') === true;
};

/**
 * Per-project filesystem configuration, discriminated by `backend`.
 * Webaccess projects are bound to a specific workspace at creation time;
 * non-webaccess projects don't need a workspace.
 */
export type ProjectFileSystemConfig =
  | {
      readonly projectId: string;
      readonly backend: 'indexeddb' | 'opfs';
      readonly providerBasePath: string;
    }
  | {
      /**
       * A project on real disk. `path` names the node root it lives in and is
       * **absent for Home**, whose `userData/home` path is ambient and resolved
       * from the shell at read time — so a Home row still bakes no
       * machine-specific path (L2 deviation 1). A project in a *picked* folder
       * carries the root's absolute path, which is that root's physical
       * identity everywhere else too (`resolveStorageRootKey`,
       * `ProjectLocator`, `StorageRootConfig`); routing it through the
       * workspace row instead would need a path lookup threaded into every
       * discovery-reconcile comparison for no durability gain — the workspace
       * row stores the same path.
       */
      readonly projectId: string;
      readonly backend: 'node';
      readonly path?: string;
      readonly providerBasePath: string;
    }
  | {
      readonly projectId: string;
      readonly backend: 'memory';
      readonly storageRootKey: string;
      readonly providerBasePath: string;
    }
  | {
      readonly projectId: string;
      readonly backend: 'webaccess';
      readonly workspaceId: string;
      readonly providerBasePath: string;
    };

/** Resolved workspace plus its current handle (when granted/stored). */
export type WorkspaceEntry = {
  readonly workspace: Workspace;
  readonly handle: FileSystemDirectoryHandle;
};

// ============ Database (ref-counted singleton) ============

/** Idle delay before the cached DB connection is closed. Milliseconds. */
const idleCloseDelay = 5000;

let cachedDb: IDBDatabase | undefined;
let refCount = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let openPromise: Promise<IDBDatabase> | undefined;

const upgradeBlockedError = (): Error =>
  Object.assign(
    new Error(`Opening ${dbName} is blocked by another Tau tab on an older version; close it and reload.`),
    { name: 'StorageUpgradeBlockedError' },
  );

/*
 * A blocked upgrade stays pending until the other tab closes, and every later open of the database queues behind it
 * and fires no event of its own. While one is blocked, every open still waiting fails as blocked at once, and a new
 * open fails before it queues: otherwise each waits out its deadline and the failure reads as a timeout, which the
 * database panel cannot tell from an unreadable database (desktop resilient startup blueprint D3, T-B5.7).
 */
let upgradeBlocked = false;
/** Each open still waiting subscribes; a blocked upgrade emits, failing them all as blocked. */
const upgradeBlockedOpens = new Topic<void>({ name: 'HandleStore.upgradeBlockedOpens' });

async function openHandleDbRaw(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (upgradeBlocked) {
      reject(upgradeBlockedError());
      return;
    }
    const request = indexedDB.open(dbName, dbVersion);
    let blocked = false;
    /* An open that fires no event at all must not hold the start (B31): it rejects at the deadline. */
    const deadline = armDatabaseOpenDeadline(request, dbName, reject);
    const stopWaiting = upgradeBlockedOpens.subscribe(() => {
      stopWaiting();
      blocked = true;
      deadline.clear();
      reject(upgradeBlockedError());
    });
    /* The open has its answer: an upgrade it was waiting behind, its own included, is no longer pending. */
    const settle = (): void => {
      stopWaiting();
      upgradeBlocked = false;
    };

    // Pure bootstrap: create whatever the current schema needs and nothing
    // else. The v2 -> v3 legacy-handle promotion was deleted at L6 — the
    // `handles['root']` slot has been dead since v3 shipped.
    request.addEventListener('upgradeneeded', (event) => {
      const db = request.result;

      if (!db.objectStoreNames.contains(handlesStoreName)) {
        db.createObjectStore(handlesStoreName);
      }
      if (!db.objectStoreNames.contains(configsStoreName)) {
        db.createObjectStore(configsStoreName, { keyPath: 'projectId' });
      }
      if (!db.objectStoreNames.contains(workspacesStoreName)) {
        db.createObjectStore(workspacesStoreName, { keyPath: 'workspaceId' });
      }
      if (!db.objectStoreNames.contains(metaStoreName)) {
        db.createObjectStore(metaStoreName, { keyPath: 'key' });
      }
      if (event.oldVersion === 0) {
        /* A database created now is a first run or a reset (D0): the folders the grant file still holds get their
         * workspace rows back at the next topology read (R7). A write refused here (a full disk) costs only that
         * adoption, never the open. */
        try {
          request.transaction?.objectStore(metaStoreName).put({ key: grantsAdoptionMetaKey });
        } catch (error) {
          console.warn('Could not mark the new database for granted-folder adoption', error);
        }
      }
      if (event.oldVersion < 4) {
        const { transaction } = request;
        if (!transaction) {
          throw new Error('IndexedDB upgrade transaction is unavailable');
        }
        const cursorRequest = transaction.objectStore(configsStoreName).openCursor();
        cursorRequest.addEventListener('success', () => {
          const cursor = cursorRequest.result;
          if (!cursor) {
            return;
          }
          const config = cursor.value as Record<string, unknown>;
          const { providerBasePath } = config;
          if (typeof providerBasePath === 'string' && providerBasePath.startsWith('/')) {
            const migrated = providerBasePath.slice(1);
            if (isFlatProjectBasePath(migrated)) {
              cursor.update({ ...config, providerBasePath: migrated });
            }
          }
          cursor.continue();
        });
      }
      if (event.oldVersion < 5) {
        const { transaction } = request;
        if (!transaction) {
          throw new Error('IndexedDB upgrade transaction is unavailable');
        }
        upgradeToWorkingCopies(db, transaction);
      }
    });

    // A blocked upgrade fires neither `success` nor `error`: the request stays pending until every older
    // connection closes. Without this listener the open never settles and the whole app sits on the
    // "Opening Home" shell for as long as the other tab lives. Fail loudly instead.
    request.addEventListener('blocked', () => {
      upgradeBlocked = true;
      upgradeBlockedOpens.emit();
    });

    request.addEventListener('success', () => {
      settle();
      deadline.clear();
      const db = request.result;
      if (deadline.expired()) {
        return; // The deadline closed this late connection.
      }
      if (blocked) {
        // The blocker closed after we had already failed; nothing owns this connection, and leaving it
        // open would block the next upgrade in turn.
        db.close();
        return;
      }
      // Yield to a newer build in another tab. A connection held open here is exactly what puts that tab
      // in the blocked state above.
      db.addEventListener('versionchange', () => {
        db.close();
        if (cachedDb === db) {
          cachedDb = undefined;
        }
      });
      resolve(db);
    });

    request.addEventListener('error', () => {
      settle();
      deadline.clear();
      reject(request.error ?? new Error(`Failed to open IndexedDB database: ${dbName}`));
    });
  });
}

async function acquireDb(): Promise<IDBDatabase> {
  if (idleTimer !== undefined) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }
  refCount++;

  if (cachedDb) {
    return cachedDb;
  }

  openPromise ??= openHandleDbRaw();

  try {
    cachedDb = await openPromise;
    return cachedDb;
  } catch (error) {
    refCount--;
    throw error;
  } finally {
    openPromise = undefined;
  }
}

function releaseDb(): void {
  refCount--;
  if (refCount > 0) {
    return;
  }

  idleTimer = setTimeout(() => {
    cachedDb?.close();
    cachedDb = undefined;
    idleTimer = undefined;
  }, idleCloseDelay);
}

async function withDb<T>(operation: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await acquireDb();
  try {
    return await operation(db);
  } finally {
    releaseDb();
  }
}

// ============ Persistent storage + disk-side identity marker ============

let persistentStorageStatus: PersistentStorageStatus = 'unknown';
const persistentStorageChanges = new Topic<void>({ name: 'HandleStore.persistentStorageChanges' });
let persistenceOperation = Promise.resolve();
let persistenceRequestedThisSession = false;

function setPersistentStorageStatus(status: PersistentStorageStatus): void {
  if (persistentStorageStatus !== status) {
    persistentStorageStatus = status;
    persistentStorageChanges.emit();
  }
}

/** Read the latest observation, without requesting browser permission. */
export function getPersistentStorageStatus(): PersistentStorageStatus {
  return persistentStorageStatus;
}

/**
 * Observe status changes, including permissions granted or revoked outside Tau.
 * @param listener - React external-store listener.
 * @returns Unsubscribe.
 */
export function subscribePersistentStorageStatus(listener: () => void): () => void {
  return persistentStorageChanges.subscribe(listener);
}

async function readPersistentStorageStatus(): Promise<void> {
  const storage = globalThis.navigator.storage as StorageManager | undefined;
  if (isDesktopTarget || typeof storage?.persisted !== 'function') {
    setPersistentStorageStatus('unavailable');
    return;
  }
  try {
    setPersistentStorageStatus((await storage.persisted()) ? 'persistent' : 'best-effort');
  } catch (error) {
    setPersistentStorageStatus('unknown');
    console.warn('Could not check persistent storage', error);
  }
}

/** Refresh status without prompting. Serialize reads so an older read cannot undo a grant. */
export async function refreshPersistentStorageStatus(): Promise<void> {
  const previous = persistenceOperation;
  persistenceOperation = (async () => {
    await previous;
    await readPersistentStorageStatus();
  })();
  return persistenceOperation;
}

/**
 * Request eviction protection after a successful Home save. Never rejects or
 * participates in the save transaction. The durable claim precedes the browser
 * request, so tabs, reloads and refused requests do not repeatedly prompt.
 */
export async function requestHomeStoragePersistence(): Promise<void> {
  if (persistenceRequestedThisSession || isDesktopTarget) {
    return persistenceOperation;
  }
  persistenceRequestedThisSession = true;
  const previous = persistenceOperation;
  persistenceOperation = (async () => {
    await previous;
    await readPersistentStorageStatus();
    const storage = globalThis.navigator.storage as StorageManager | undefined;
    if (persistentStorageStatus !== 'best-effort' || typeof storage?.persist !== 'function') {
      return;
    }
    try {
      if (await claimPersistentStorageRequest()) {
        setPersistentStorageStatus((await storage.persist()) ? 'persistent' : 'best-effort');
      }
    } catch (error) {
      // A missing claim must never turn into a repeated permission prompt.
      setPersistentStorageStatus('unknown');
      console.warn('Could not request persistent storage', error);
    }
  })();
  return persistenceOperation;
}

async function claimPersistentStorageRequest(): Promise<boolean> {
  return withDb(
    async (db) =>
      new Promise<boolean>((resolve, reject) => {
        const tx = db.transaction(metaStoreName, 'readwrite');
        const store = tx.objectStore(metaStoreName);
        const read = store.get(persistentStorageRequestMetaKey);
        let claimed = false;
        read.addEventListener('success', () => {
          if (read.result === undefined) {
            claimed = true;
            store.put({ key: persistentStorageRequestMetaKey, requestedAt: Date.now() });
          }
        });
        tx.addEventListener('complete', () => {
          resolve(claimed);
        });
        tx.addEventListener('abort', () => {
          reject(tx.error ?? new Error('Failed to record the persistent storage request'));
        });
      }),
  );
}

const [markerDirectoryName, markerFileName] = workspaceMarkerPath.split('/') as [string, string];

/** Read `.tau/workspace.json`; `undefined` when absent, unreadable, or invalid. */
async function readWorkspaceMarker(handle: FileSystemDirectoryHandle): Promise<WorkspaceMarker | undefined> {
  try {
    const directory = await handle.getDirectoryHandle(markerDirectoryName);
    const fileHandle = await directory.getFileHandle(markerFileName);
    const file = await fileHandle.getFile();
    return parseWorkspaceMarker(await file.text());
  } catch {
    return undefined;
  }
}

/**
 * Anchor workspace identity on disk (R2 / child-blueprint D7). Best-effort: the
 * folder may be read-only, and a workspace that cannot be marked is still a
 * usable workspace — it just loses eviction recovery.
 *
 * The resolved store identity is written after collision checks. A live
 * `isSameEntry` match may normalize a stale marker; a copied folder receives
 * a fresh identity before this helper is called.
 */
async function syncWorkspaceMarker(
  handle: FileSystemDirectoryHandle,
  existing: WorkspaceMarker | undefined,
  next: { workspaceId: string; slug: string },
): Promise<void> {
  if (existing?.workspaceId === next.workspaceId && existing.slug === next.slug) {
    return;
  }
  try {
    const directory = await handle.getDirectoryHandle(markerDirectoryName, { create: true });
    const file = await directory.getFileHandle(markerFileName, { create: true });
    const writable = await file.createWritable();
    await writable.write(
      serializeWorkspaceMarker({
        $schema: workspaceMarkerSchemaUrl,
        workspaceId: next.workspaceId,
        slug: next.slug,
        createdAt: existing?.workspaceId === next.workspaceId ? existing.createdAt : new Date().toISOString(),
      }),
    );
    await writable.close();
  } catch (error) {
    console.warn(`Could not write ${workspaceMarkerPath} — workspace identity is not anchored on disk`, error);
  }
}

// ============ Workspace slug registry (blueprint D5) ============

/**
 * System-owned and tombstoned slugs. Home is live; `opfs` and `indexeddb`
 * remain reserved only so stale links cannot be claimed by a disk folder.
 */
export const reservedWorkspaceSlugs: readonly string[] = ['home', 'opfs', 'indexeddb'];

export const legacyWorkspaceSlugTombstones: readonly string[] = ['opfs', 'indexeddb'];

/**
 * Slug for a workspace folder, unique against the reserved names and every
 * other workspace. Existing rows keep their slug — the workspace being
 * connected is the most recent by `lastConnectedAt`, so it is the one that
 * yields.
 */
function allocateWorkspaceSlug(folderName: string, others: readonly Workspace[]): string {
  const taken = new Set([...reservedWorkspaceSlugs, ...others.map((other) => other.slug)]);
  return allocateSlug(projectNameToSlug(folderName), taken);
}

/**
 * Resolve the workspace addressed by a `/w/{workspaceSlug}` segment. Matching
 * is case-insensitive (F3); ties break on `lastConnectedAt` desc, which is the
 * order {@link listWorkspaces} already returns.
 */
export async function resolveWorkspaceBySlug(slug: string): Promise<Workspace | undefined> {
  const folded = slug.toLocaleLowerCase();
  if (legacyWorkspaceSlugTombstones.includes(folded)) {
    return undefined;
  }
  const workspaces = await listWorkspaces();
  return workspaces.find((workspace) => workspace.slug.toLocaleLowerCase() === folded);
}

// ============ Home storage engine pin ============

const isHomeStorageBackend = (value: unknown): value is HomeStorageBackend =>
  value === 'indexeddb' || value === 'opfs' || value === 'node';

/**
 * Ruling C1 is a property of the build, not of the runtime: the preload bridge
 * is installed asynchronously, so a boot-time probe can run before
 * `window.tau` exists. Deciding from the bridge would let one early call pin
 * Home to OPFS **durably** and silently put the desktop data path in the
 * browser. `isDesktopTarget` is a build-time constant and cannot race.
 */
const detectHomeStorageBackend = async (): Promise<HomeStorageBackend> =>
  isDesktopTarget ? 'node' : (await probeHomeOpfs()) ? 'opfs' : 'indexeddb';

const readHomeBackendPin = async (db: IDBDatabase): Promise<HomeStorageBackend | undefined> =>
  new Promise((resolve, reject) => {
    const request = db.transaction(metaStoreName, 'readonly').objectStore(metaStoreName).get(homeBackendMetaKey);
    request.addEventListener('success', () => {
      const value = request.result as Partial<HomeBackendMeta> | undefined;
      resolve(isHomeStorageBackend(value?.backend) ? value.backend : undefined);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('Failed to read the Home storage backend'));
    });
  });

/**
 * Home's pin as mirrored in `localStorage`, or `undefined` when there is none or it cannot be read.
 *
 * @returns The mirrored engine.
 * @public
 */
export function readHomeBackendMirror(): HomeStorageBackend | undefined {
  try {
    const value = globalThis.localStorage.getItem(homeBackendMirrorKey);
    return isHomeStorageBackend(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Mirror the pin; a storage that refuses the write only loses the fallback, never the pin. */
function writeHomeBackendMirror(backend: HomeStorageBackend): void {
  try {
    globalThis.localStorage.setItem(homeBackendMirrorKey, backend);
  } catch {
    // The mirror is a fallback for an unopenable database; the pin itself is unaffected.
  }
}

/**
 * The durable Home engine, or the current profile's unpinned preference.
 *
 * When the database cannot be opened, Home's engine is its mirror; on the desktop with no mirror it is `node`, the
 * build's data path; on the web with no mirror the failure is rethrown, because a guess could show an empty Home (row
 * S37; desktop resilient startup blueprint D1, R7). A database that opens with no pin while a mirror exists was
 * deleted after Home was pinned, so the mirror names Home's engine there too.
 */
export async function getHomeStorageBackend(): Promise<HomeStorageBackend> {
  let pinned: HomeStorageBackend | undefined;
  try {
    pinned = await withDb(readHomeBackendPin);
  } catch (error) {
    const mirrored = readHomeBackendMirror();
    if (mirrored !== undefined) {
      return mirrored;
    }
    if (isDesktopTarget) {
      return 'node';
    }
    throw error;
  }
  if (pinned) {
    writeHomeBackendMirror(pinned);
    return pinned;
  }
  /* The mirror is written only from a pin, and a pin is never removed but with its database. A mirror beside a
   * database with no pin is therefore a database that was deleted: a reset another tab blocked completes once that tab
   * closes, after the reset was refused and before it could pin again. Home stays on its engine (row S37). */
  const mirrored = readHomeBackendMirror();
  if (mirrored !== undefined) {
    return mirrored;
  }
  unpinnedHomeBackend ??= detectHomeStorageBackend();
  return unpinnedHomeBackend;
}

/** Pin Home immediately before its first materializing write. */
export async function pinHomeStorageBackend(backend: HomeStorageBackend): Promise<HomeStorageBackend> {
  if (isDesktopTarget && backend !== 'node') {
    // Durable and irreversible: refuse loudly rather than write a pin that puts
    // the desktop data path in browser storage forever (ruling C1).
    throw new Error(`Refusing to pin desktop Home to ${backend}; the desktop data path is node-backed.`);
  }
  return withProjectRootConfigurationMutation(async () =>
    withDb(
      async (db) =>
        new Promise<HomeStorageBackend>((resolve, reject) => {
          const tx = db.transaction(metaStoreName, 'readwrite');
          const store = tx.objectStore(metaStoreName);
          const read = store.get(homeBackendMetaKey);
          let resolved = backend;

          read.addEventListener('success', () => {
            const existing = read.result as Partial<HomeBackendMeta> | undefined;
            if (isHomeStorageBackend(existing?.backend)) {
              resolved = existing.backend;
              if (existing.backend !== backend) {
                tx.abort();
              }
              return;
            }
            store.put({ key: homeBackendMetaKey, backend } satisfies HomeBackendMeta);
          });
          tx.addEventListener('complete', () => {
            writeHomeBackendMirror(resolved);
            resolve(resolved);
          });
          tx.addEventListener('abort', () => {
            reject(new Error(`Home is pinned to ${resolved}; refusing to materialize it in ${backend}`));
          });
          tx.addEventListener('error', () => {
            reject(tx.error ?? new Error('Failed to pin the Home storage backend'));
          });
        }),
    ),
  );
}

// ============ Project-creation location preference ============

const readProjectCreationLocationMeta = async (db: IDBDatabase): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const request = db
      .transaction(metaStoreName, 'readonly')
      .objectStore(metaStoreName)
      .get(projectCreationLocationMetaKey);
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('Failed to read the project creation location'));
    });
  });

/** Persist the location used by the latest successful direct project creation. */
export async function setProjectCreationLocation(location: ProjectCreationLocation): Promise<void> {
  await withStorageWrite(async () =>
    withDb(
      async (db) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction(metaStoreName, 'readwrite');
          tx.objectStore(metaStoreName).put({
            key: projectCreationLocationMetaKey,
            location,
          } satisfies ProjectCreationLocationMeta);
          tx.addEventListener('complete', () => {
            resolve();
          });
          tx.addEventListener('error', () => {
            reject(tx.error ?? new Error('Failed to persist the project creation location'));
          });
        }),
    ),
  );
}

/**
 * The storage-root key a workspace's root status is published under: `node:<path>` for a picked folder,
 * `webaccess:<workspaceId>` for a handle (the same keys `resolveStorageRootKey` derives).
 *
 * @param workspace - The workspace row.
 * @returns Its storage-root key.
 */
const workspaceStorageRootKey = (workspace: Workspace): string =>
  resolveStorageRootKey(
    workspace.path === undefined
      ? { backend: 'webaccess', workspaceId: workspace.workspaceId }
      : { backend: 'node', path: workspace.path },
    appMetaConfig.databasePrefix,
  );

/**
 * Read and repair advisory creation-location metadata against current capability and rows.
 *
 * With the file service's published `rootStatuses`, a stored workspace whose folder is not `available` reads as Home
 * with `repaired: 'workspace-unavailable'` and nothing is written, so the choice returns with the folder (B9).
 * A workspace with no published status is treated as available.
 */
export async function getProjectCreationLocation(options: {
  webAccessSupported: boolean;
  rootStatuses?: readonly RootStatus[];
}): Promise<ProjectCreationLocationRead> {
  const raw = await withDb(readProjectCreationLocationMeta);
  if (raw === undefined) {
    return { location: homeProjectCreationLocation, repaired: undefined };
  }

  const stored = raw as Partial<ProjectCreationLocationMeta>;
  const location = parseProjectCreationLocation(stored.location);
  let repaired: ProjectCreationLocationRepairReason | undefined;
  if (!location) {
    repaired = 'invalid';
  } else if (location.kind === 'workspace' && !options.webAccessSupported) {
    repaired = 'unsupported';
  } else if (location.kind === 'workspace') {
    const workspaces = await listWorkspaces();
    const stored = workspaces.find((workspace) => workspace.workspaceId === location.workspaceId);
    if (stored === undefined) {
      repaired = 'unknown-workspace';
    } else {
      const storageRootKey = workspaceStorageRootKey(stored);
      const status = options.rootStatuses?.find((root) => root.storageRootKey === storageRootKey);
      if (status !== undefined && status.state !== 'available') {
        return { location: homeProjectCreationLocation, repaired: 'workspace-unavailable' };
      }
    }
  }

  if (!repaired && location) {
    return { location, repaired: undefined };
  }
  await setProjectCreationLocation(homeProjectCreationLocation);
  return { location: homeProjectCreationLocation, repaired };
}

// ============ Workspace CRUD ============

/** A connected workspace plus whether this call minted its identity (DF19). */
export type WorkspaceConnection = Workspace & { readonly minted: boolean };

/**
 * Serialize the read-check-mint across tabs so two contexts connecting the same
 * folder cannot mint two identities for it (DF7).
 *
 * ponytail: one global mint lock — connects are user-gestured and rare; split
 * per-folder only if that ever becomes a contention point.
 */
async function withWorkspaceMintLock<T>(operation: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !('locks' in navigator)) {
    return operation();
  }
  return navigator.locks.request('tau-fs-write:workspace-mint', { mode: 'exclusive' }, operation);
}

/** `isSameEntry` against a stored handle; a handle that cannot answer is not a match (DF8). */
async function isSameStoredEntry(
  stored: FileSystemDirectoryHandle | undefined,
  handle: FileSystemDirectoryHandle,
): Promise<boolean> {
  if (!stored) {
    return false;
  }
  try {
    return await stored.isSameEntry(handle);
  } catch (error) {
    console.warn('Stored workspace handle could not be compared', error);
    return false;
  }
}

/**
 * Whether one stored handle and a picked one are nested, either way, by the browser's `resolve()`; the same folder is
 * not (that one is re-adopted). A handle that cannot answer is not a match, as with `isSameEntry` (DF8).
 */
async function isNestedStoredEntry(
  stored: FileSystemDirectoryHandle | undefined,
  handle: FileSystemDirectoryHandle,
): Promise<boolean> {
  if (!stored) {
    return false;
  }
  try {
    const [inside, around] = await Promise.all([stored.resolve(handle), handle.resolve(stored)]);
    return (inside !== null && inside.length > 0) || (around !== null && around.length > 0);
  } catch (error) {
    console.warn('Stored workspace handle could not be compared', error);
    return false;
  }
}

/**
 * Refuse a picked folder that contains or sits inside another workspace's folder, as desktop refuses one by host path
 * (`assertNoWorkspaceOverlap`; project identity OQ10): discovery reads only a root's immediate children, so nested
 * roots would let two rows reach one tree.
 *
 * @throws {WorkspaceOverlapError} When the folder is nested with one of them.
 */
async function assertNoNestedWorkspace(
  handles: ReadonlyMap<string, FileSystemDirectoryHandle>,
  handle: FileSystemDirectoryHandle,
  excludedWorkspaceId: string | undefined,
): Promise<void> {
  const matches = await Promise.all(
    [...handles].map(async ([workspaceId, stored]) =>
      workspaceId !== excludedWorkspaceId && (await isNestedStoredEntry(stored, handle)) ? workspaceId : undefined,
    ),
  );
  const workspaceId = matches.find((match) => match !== undefined);
  if (workspaceId !== undefined) {
    throw new WorkspaceOverlapError('workspace', { workspaceId });
  }
}

async function findSameEntryWorkspaceId(
  handles: ReadonlyMap<string, FileSystemDirectoryHandle>,
  handle: FileSystemDirectoryHandle,
  excludedWorkspaceId: string,
): Promise<string | undefined> {
  const matches = await Promise.all(
    [...handles].map(async ([workspaceId, stored]) =>
      workspaceId !== excludedWorkspaceId && (await isSameStoredEntry(stored, handle)) ? workspaceId : undefined,
    ),
  );
  return matches.find((workspaceId) => workspaceId !== undefined);
}

/**
 * Create a new workspace bound to the given handle. Identity resolves in three
 * steps: `isSameEntry` against stored handles, then the on-disk
 * `.tau/workspace.json` marker, then a fresh mint via
 * `generatePrefixedId(idPrefix.workspace)` — the only `wsp_*` mint site in the
 * codebase. Step two is what makes an IndexedDB eviction recoverable: re-picking
 * the folder resurrects the original id, so every `configs` row stays valid
 * (`docs/research/offline-first-storage-durability-blueprint.md` R2).
 */
export async function createWorkspace(
  handle: FileSystemDirectoryHandle,
  options?: { name?: string },
): Promise<WorkspaceConnection> {
  return withWorkspaceMintLock(async () => createWorkspaceLocked(handle, options));
}

async function createWorkspaceLocked(
  handle: FileSystemDirectoryHandle,
  options?: { name?: string },
): Promise<WorkspaceConnection> {
  return withProjectRootConfigurationMutation(async () =>
    withDb(async (db) => {
      const marker = await readWorkspaceMarker(handle);
      const existing = await readAllWorkspaces(db);
      /* oxlint-disable eslint/no-await-in-loop -- Handle identity checks must stop at the first matching durable workspace. */
      for (const workspace of existing) {
        const storedHandle = await readHandle(db, workspace.workspaceId);
        if (await isSameStoredEntry(storedHandle, handle)) {
          // Re-slugged every connect so an external folder rename follows the
          // URL grammar, still without colliding with a sibling workspace.
          const slug = allocateWorkspaceSlug(
            handle.name,
            existing.filter((other) => other.workspaceId !== workspace.workspaceId),
          );
          const refreshed = {
            ...workspace,
            name: options?.name ?? workspace.name,
            slug,
            lastConnectedAt: Date.now(),
          };
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction([workspacesStoreName, handlesStoreName], 'readwrite');
            tx.addEventListener('complete', () => {
              resolve();
            });
            tx.addEventListener('error', () => {
              reject(tx.error ?? new Error('Failed to refresh workspace'));
            });
            tx.objectStore(workspacesStoreName).put(refreshed);
            tx.objectStore(handlesStoreName).put(handle, workspace.workspaceId);
          });
          await syncWorkspaceMarker(handle, marker, { workspaceId: workspace.workspaceId, slug });
          return { ...refreshed, minted: false };
        }
      }
      /* oxlint-enable eslint/no-await-in-loop -- End ordered handle identity checks. */
      const markedWorkspace = marker
        ? existing.find((workspace) => workspace.workspaceId === marker.workspaceId)
        : undefined;
      if (markedWorkspace && (await readHandle(db, markedWorkspace.workspaceId)) === undefined) {
        /* A row that holds no folder has no nesting to keep (review round 2, M1-abuse): its folder moved, marker and
         * all, inside another workspace's is refused like any new one. Its own folder, still stored, was matched above. */
        await assertNoNestedWorkspace(await readAllHandles(db), handle, markedWorkspace.workspaceId);
        const reconnected: Workspace = {
          ...markedWorkspace,
          name: options?.name ?? markedWorkspace.name,
          lastConnectedAt: Date.now(),
        };
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction([workspacesStoreName, handlesStoreName], 'readwrite');
          tx.objectStore(workspacesStoreName).put(reconnected);
          tx.objectStore(handlesStoreName).put(handle, reconnected.workspaceId);
          tx.addEventListener('complete', () => {
            resolve();
          });
          tx.addEventListener('error', () => {
            reject(tx.error ?? new Error('Failed to reconnect workspace'));
          });
          tx.addEventListener('abort', () => {
            reject(tx.error ?? new Error('Workspace reconnect transaction aborted'));
          });
        });
        await syncWorkspaceMarker(handle, marker, reconnected);
        return { ...reconnected, minted: false };
      }
      /* A new workspace is refused for nesting (OQ10); a stored folder coming back was matched above and is kept, even
       * when an earlier build admitted it nested with another (review M1). */
      await assertNoNestedWorkspace(await readAllHandles(db), handle, undefined);
      // An unknown marker resurrects evicted profile state. A known marker with
      // a different live handle is a copied folder and must receive a fresh id.
      const adopted = marker && markedWorkspace === undefined ? marker : undefined;
      const workspaceId = adopted?.workspaceId ?? generatePrefixedId(idPrefix.workspace);
      const slug = allocateWorkspaceSlug(handle.name, existing);
      const workspace: Workspace = {
        workspaceId,
        name: options?.name ?? handle.name,
        lastConnectedAt: Date.now(),
        slug,
      };

      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([workspacesStoreName, handlesStoreName], 'readwrite');
        tx.addEventListener('complete', () => {
          resolve();
        });
        tx.addEventListener('error', () => {
          reject(tx.error ?? new Error('Failed to create workspace'));
        });
        tx.addEventListener('abort', () => {
          reject(tx.error ?? new Error('Workspace creation transaction aborted'));
        });
        tx.objectStore(workspacesStoreName).put(workspace);
        tx.objectStore(handlesStoreName).put(handle, workspaceId);
      });

      await syncWorkspaceMarker(handle, marker, { workspaceId, slug });

      return { ...workspace, minted: adopted === undefined };
    }),
  );
}

/** Trailing separators are cosmetic; the key derived from the path is not. */
const normalizeHostPath = (path: string): string => path.replace(/[/\\]+$/, '') || path;

/** Whether `inner` is `outer` or inside it, by host path segments in either separator. */
const isHostPathWithin = (outer: string, inner: string): boolean =>
  inner === outer || inner.startsWith(`${outer}/`) || inner.startsWith(`${outer}\\`);

/**
 * Refuse a picked folder that is Home, or contains or sits inside Home or another workspace's folder (R6). The same
 * folder as an existing workspace is that workspace again, and is re-adopted by the caller. Folders are compared as
 * spelled and by the host's real path, where it answered (project identity OQ10): a folder inside another through a
 * link overlaps it.
 *
 * @param path - The normalized picked folder.
 * @param others - Every other workspace row.
 * @param realOf - A folder's normalized real path, or the folder as spelled where the host did not answer.
 * @throws {WorkspaceOverlapError} When the folder overlaps one of them.
 */
function assertNoWorkspaceOverlap(
  path: string,
  others: readonly Workspace[],
  realOf: (folder: string) => string = (folder) => folder,
): void {
  const overlaps = (left: string, right: string): boolean =>
    isHostPathWithin(left, right) ||
    isHostPathWithin(right, left) ||
    isHostPathWithin(realOf(left), realOf(right)) ||
    isHostPathWithin(realOf(right), realOf(left));
  const homeRoot = nodeHost()?.nodeFs.homeRoot;
  const home = homeRoot === undefined ? undefined : normalizeHostPath(homeRoot);
  if (home !== undefined && overlaps(home, path)) {
    throw new WorkspaceOverlapError('home');
  }
  for (const other of others) {
    if (other.path === undefined || other.path === home) {
      continue;
    }
    if (overlaps(normalizeHostPath(other.path), path)) {
      throw new WorkspaceOverlapError('workspace', { workspaceId: other.workspaceId });
    }
  }
}

/**
 * Each folder's normalized real path on the node host (project identity OQ10, review M2 b), or the folder as spelled
 * where the host did not answer, so an unanswered folder compares exactly as it did before.
 *
 * @param folders - Normalized host folders.
 * @returns A lookup from a folder to its real path.
 */
async function hostRealPathsOf(folders: readonly string[]): Promise<(folder: string) => string> {
  const host = nodeHost();
  let answered: ReadonlyMap<string, string> = new Map();
  if (host !== undefined) {
    /* Loaded only here: the node client it speaks through stays out of the page's eager graph. */
    try {
      const { resolveHostRealPaths } = await loadCode(async () => import('#filesystem/node-host-real-path.js'));
      answered = await resolveHostRealPaths(async () => host.nodeFs.connect(), folders);
    } catch (error) {
      /* Unanswered folders compare as spelled, as before. */
      console.warn('The node host’s real paths could not be read', error);
    }
  }
  return (folder) => {
    const real = answered.get(folder);
    return real === undefined ? folder : normalizeHostPath(real);
  };
}

/**
 * Create (or re-adopt) the workspace for a picked node folder.
 *
 * The absolute host path is the identity — the same identity
 * `resolveStorageRootKey` derives — so re-picking the same folder returns the
 * same `workspaceId` and every project bound to it stays valid. There is no
 * `.tau/workspace.json` step: the renderer cannot read disk directly, and node
 * project rows are keyed on the path rather than on `workspaceId`, so a lost
 * IndexedDB re-mints an id without stranding a single project.
 *
 * ponytail: no marker sync for node roots. Add one through the file-manager
 * service if a node workspace ever needs to survive being moved on disk.
 *
 * @param hostPath - Absolute host directory chosen in the desktop dialog.
 * @param options - Optional display name; defaults to the folder name.
 * @returns The workspace row plus whether this call minted its identity.
 */
export async function createNodeWorkspace(hostPath: string, options?: { name?: string }): Promise<WorkspaceConnection> {
  const path = normalizeHostPath(hostPath);
  const folderName = hostPathName(path);
  return withWorkspaceMintLock(async () =>
    withProjectRootConfigurationMutation(async () =>
      withDb(async (db) => {
        const existing = await readAllWorkspaces(db);
        const homeRoot = nodeHost()?.nodeFs.homeRoot;
        /* The same folder by another spelling (a link, `/tmp` and `/private/tmp`) is that workspace again (OQ10). */
        const realOf = await hostRealPathsOf([
          path,
          ...existing.flatMap((workspace) => (workspace.path === undefined ? [] : [normalizeHostPath(workspace.path)])),
          ...(homeRoot === undefined ? [] : [normalizeHostPath(homeRoot)]),
        ]);
        const matched =
          existing.find((workspace) => workspace.path === path) ??
          existing.find(
            (workspace) =>
              workspace.path !== undefined &&
              workspace.path !== homeRoot &&
              realOf(normalizeHostPath(workspace.path)) === realOf(path),
          );
        const others = existing.filter((workspace) => workspace.workspaceId !== matched?.workspaceId);
        assertNoWorkspaceOverlap(path, others, realOf);
        const workspace: Workspace = {
          workspaceId: matched?.workspaceId ?? generatePrefixedId(idPrefix.workspace),
          name: options?.name ?? matched?.name ?? folderName,
          // Re-slugged every connect so a folder renamed on disk follows the URL
          // grammar, exactly as the webaccess path does.
          slug: allocateWorkspaceSlug(folderName, others),
          lastConnectedAt: Date.now(),
          /* A row keeps the spelling it was admitted by: its projects' storage keys are derived from it. */
          path: matched?.path ?? path,
        };
        await putWorkspace(db, workspace);
        return { ...workspace, minted: matched === undefined };
      }),
    ),
  );
}

// ============ Locate (blueprint D2) ============

/** One project the file service found in a folder: its manifest id and the immediate child directory holding it. @public */
export type FolderProject = { readonly projectId: string; readonly directory: string };

/** What Locate reads from a picked folder before it decides anything (D2 steps 3 and 8). @public */
export type FolderEvidence = {
  /** The folder's `.tau/workspace.json`, when it has a valid one. */
  readonly marker: WorkspaceMarker | undefined;
  /** Every project manifest one level down, duplicates of one id included. */
  readonly projects: readonly FolderProject[];
  /** Immediate subfolders that are not projects, with the projects one level inside each (the picked-the-parent rule). */
  readonly subfolders: ReadonlyArray<{ readonly name: string; readonly projects: readonly FolderProject[] }>;
};

/**
 * Where Locate points a workspace. A desktop pick is a path main granted the moment it was picked; `wasGranted` says
 * whether it held a grant before, so a refused or cancelled pick releases only the grant the pick itself made.
 *
 * @public
 */
export type RelinkTarget =
  | { readonly backend: 'node'; readonly path: string; readonly wasGranted: boolean }
  | { readonly backend: 'webaccess'; readonly handle: FileSystemDirectoryHandle };

/** What Locate reads and revokes through, so the store itself never reads a folder or calls main. @public */
export type RelinkPorts = {
  readonly readEvidence: (target: RelinkTarget) => Promise<FolderEvidence>;
  /** Revoke one desktop folder grant (main's `directories.disconnect`); absent on the web. */
  readonly revokeGrant?: (path: string) => Promise<void>;
};

/** Locate's ports, and `confirmed` once the person answered a question it asked. @public */
export type RelinkOptions = RelinkPorts & { readonly confirmed?: boolean };

/** Why Locate refused a folder. @public */
export type RelinkRefusalReason =
  | 'unknown-workspace'
  | 'backend-mismatch'
  | 'home'
  | 'data-directory'
  | 'workspace-overlap'
  | 'handle-owned-by-another-workspace'
  | 'marker-owned-by-another-workspace';

/** Locate's answer: done, a question for the person, or a refusal. Only `relinked` changed anything. @public */
export type RelinkResult =
  | {
      readonly status: 'relinked';
      readonly workspace: Workspace;
      readonly matched: number;
      /** Bound projects not found in the folder; they keep their binding. */
      readonly unmatched: readonly string[];
    }
  | { readonly status: 'confirm'; readonly matched: number; readonly total: number }
  | { readonly status: 'confirm-different' }
  | { readonly status: 'suggest-subfolder'; readonly name: string }
  | { readonly status: 'refused'; readonly reason: RelinkRefusalReason };

/** A working copy Locate may move, and the directory it moves to. */
type RelinkBinding = Extract<WorkingCopyRow, { backend: 'node' | 'webaccess' }>;

/**
 * Match each bound working copy to the folder's manifests by project id (D2 step 4). A copy keeping its old directory
 * name takes it first; a copy whose name is gone takes the one directory of its id left, if exactly one is. Each
 * directory goes to one copy at most, since two rows never name one directory (I2); the rest stay unmatched for the
 * person to choose.
 */
function matchBoundProjects(
  bound: readonly RelinkBinding[],
  found: readonly FolderProject[],
): { matched: Array<{ readonly binding: RelinkBinding; readonly directory: string }>; unmatched: string[] } {
  const chosen = new Map<RelinkBinding, string>();
  const taken = new Set<string>();
  for (const binding of bound) {
    const same = found.find(
      (project) => project.projectId === binding.projectId && project.directory === binding.providerBasePath,
    );
    if (same !== undefined) {
      chosen.set(binding, same.directory);
      taken.add(same.directory);
    }
  }
  for (const binding of bound) {
    if (chosen.has(binding)) {
      continue;
    }
    const left = found.filter((project) => project.projectId === binding.projectId && !taken.has(project.directory));
    const rivals = bound.filter((other) => other.projectId === binding.projectId && !chosen.has(other));
    if (left.length === 1 && rivals.length === 1) {
      chosen.set(binding, left[0]!.directory);
      taken.add(left[0]!.directory);
    }
  }
  const matched = bound.flatMap((binding) => {
    const directory = chosen.get(binding);
    return directory === undefined ? [] : [{ binding, directory }];
  });
  const unmatched = bound.filter((binding) => !chosen.has(binding)).map((binding) => binding.projectId);
  return { matched, unmatched };
}

/** The bindings that belong to a workspace: `node` rows on its path, or `webaccess` rows with its id. */
const boundTo = (workspace: Workspace, configs: readonly WorkingCopyRow[]): RelinkBinding[] => {
  const path = workspace.path === undefined ? undefined : normalizeHostPath(workspace.path);
  return configs.filter(
    (config): config is RelinkBinding =>
      (config.backend === 'webaccess' && config.workspaceId === workspace.workspaceId) ||
      (config.backend === 'node' &&
        path !== undefined &&
        config.path !== undefined &&
        normalizeHostPath(config.path) === path),
  );
};

/**
 * Refuse a node target that is Home or inside it, inside Tau's data directory, or overlaps another workspace (D2 step 2).
 * The data directory is Home's parent (`userData`), whose `filesystem-authority` the node host refuses to admit.
 */
function nodeRelinkRefusal(path: string, others: readonly Workspace[]): RelinkRefusalReason | undefined {
  const homeRoot = nodeHost()?.nodeFs.homeRoot;
  const home = homeRoot === undefined ? undefined : normalizeHostPath(homeRoot);
  if (home !== undefined) {
    if (isHostPathWithin(home, path)) {
      return 'home';
    }
    const dataDirectory = normalizeHostPath(home.slice(0, home.length - hostPathName(home).length));
    if (isHostPathWithin(dataDirectory, path) || isHostPathWithin(path, dataDirectory)) {
      return 'data-directory';
    }
  }
  try {
    assertNoWorkspaceOverlap(path, others);
  } catch (error) {
    if (error instanceof WorkspaceOverlapError) {
      return error.overlaps === 'home' ? 'home' : 'workspace-overlap';
    }
    throw error;
  }
  return undefined;
}

/**
 * Release the grant a refused Locate pick made, unless the folder held one before the pick (D2 step 1).
 * Best-effort: a spare grant is harmless and the folder list shows it.
 */
async function releaseRelinkPick(target: RelinkTarget, ports: Pick<RelinkPorts, 'revokeGrant'>): Promise<void> {
  if (target.backend !== 'node' || target.wasGranted || ports.revokeGrant === undefined) {
    return;
  }
  try {
    await ports.revokeGrant(target.path);
  } catch (error) {
    console.warn('Could not release the folder Locate was given', error);
  }
}

/**
 * **Locate…** (blueprint D2): point a workspace whose folder moved at its new place and re-bind its projects, keeping
 * its id, so the creation-location preference and URLs keep working.
 *
 * It refuses a target that overlaps Home, Tau's data or another workspace, or whose marker names another workspace, and
 * then releases the grant the pick made. With weak evidence it asks first and writes nothing: some projects matched
 * (`confirm`), none matched (`confirm-different`), or one subfolder holds them all (`suggest-subfolder`). A marker
 * naming this workspace, or every bound project matched, relinks at once; a second call with `confirmed` commits after
 * a question. The commit is one transaction over the workspace row and its matched bindings; the old desktop grant is
 * revoked only after it, so a crash between the two leaves a spare grant rather than a record without one.
 *
 * @param workspaceId - The workspace to relink.
 * @param target - The folder the person picked.
 * @param options - How the folder is read and a grant revoked, and `confirmed` once the person answered a question.
 * @returns What happened.
 */
export async function relinkWorkspace(
  workspaceId: string,
  target: RelinkTarget,
  options: RelinkOptions,
): Promise<RelinkResult> {
  const decided = await withStorageWrite(async () =>
    withWorkspaceMintLock(async () => withDb(async (db) => decideRelink(db, { workspaceId, target, options }))),
  );
  if (decided.status === 'refused') {
    await releaseRelinkPick(target, options);
    return decided;
  }
  if (decided.status !== 'committed') {
    return decided;
  }
  publishProjectRootConfigurationChange();
  const { result, previousPath, marker } = decided;
  if (target.backend === 'webaccess') {
    await syncWorkspaceMarker(target.handle, marker, result.workspace);
  } else if (
    previousPath !== undefined &&
    previousPath !== result.workspace.path &&
    options.revokeGrant !== undefined
  ) {
    try {
      await options.revokeGrant(previousPath);
    } catch (error) {
      console.warn('Relinked; the old folder grant stays until it is removed', error);
    }
  }
  return result;
}

type RelinkDecision =
  | Exclude<RelinkResult, { status: 'relinked' }>
  | {
      readonly status: 'committed';
      readonly result: Extract<RelinkResult, { status: 'relinked' }>;
      readonly previousPath: string | undefined;
      readonly marker: WorkspaceMarker | undefined;
    };

/** Judge a Locate target against the stored rows and the folder's evidence, and commit when it is clear (D2 2-6). */
async function decideRelink(
  db: IDBDatabase,
  request: { readonly workspaceId: string; readonly target: RelinkTarget; readonly options: RelinkOptions },
): Promise<RelinkDecision> {
  const { workspaceId, target, options } = request;
  const existing = await readAllWorkspaces(db);
  const workspace = existing.find((candidate) => candidate.workspaceId === workspaceId);
  if (workspace === undefined) {
    return { status: 'refused', reason: 'unknown-workspace' };
  }
  if ((target.backend === 'node') !== (workspace.path !== undefined)) {
    return { status: 'refused', reason: 'backend-mismatch' };
  }
  const others = existing.filter((candidate) => candidate.workspaceId !== workspaceId);
  const path = target.backend === 'node' ? normalizeHostPath(target.path) : undefined;
  if (target.backend === 'webaccess') {
    const handles = await readAllHandles(db);
    if ((await findSameEntryWorkspaceId(handles, target.handle, workspaceId)) !== undefined) {
      return { status: 'refused', reason: 'handle-owned-by-another-workspace' };
    }
    try {
      await assertNoNestedWorkspace(handles, target.handle, workspaceId);
    } catch (error) {
      if (error instanceof WorkspaceOverlapError) {
        return { status: 'refused', reason: 'workspace-overlap' };
      }
      throw error;
    }
  } else {
    const refusal = nodeRelinkRefusal(normalizeHostPath(target.path), others);
    if (refusal !== undefined) {
      return { status: 'refused', reason: refusal };
    }
  }

  const evidence = await options.readEvidence(target);
  if (evidence.marker !== undefined && evidence.marker.workspaceId !== workspaceId) {
    return { status: 'refused', reason: 'marker-owned-by-another-workspace' };
  }
  const bound = boundTo(workspace, await readAllWorkingCopies(db));
  const { matched, unmatched } = matchBoundProjects(bound, evidence.projects);
  const isMarked = evidence.marker?.workspaceId === workspaceId;
  if (!isMarked && options.confirmed !== true && matched.length < bound.length) {
    if (matched.length === 0) {
      const holding = evidence.subfolders.filter(
        (subfolder) => matchBoundProjects(bound, subfolder.projects).matched.length === bound.length,
      );
      if (holding.length === 1) {
        return { status: 'suggest-subfolder', name: holding[0]!.name };
      }
      if (evidence.projects.length > 0) {
        return { status: 'confirm-different' };
      }
    }
    return { status: 'confirm', matched: matched.length, total: bound.length };
  }

  const folderName = target.backend === 'webaccess' ? target.handle.name : hostPathName(normalizeHostPath(target.path));
  const relinked: Workspace = {
    ...workspace,
    ...(path === undefined ? {} : { path }),
    slug: allocateWorkspaceSlug(folderName, others),
    lastConnectedAt: Date.now(),
  };
  await commitRelink(db, { workspace: relinked, matched, target });
  return {
    status: 'committed',
    result: { status: 'relinked', workspace: relinked, matched: matched.length, unmatched },
    previousPath: workspace.path,
    marker: evidence.marker,
  };
}

/**
 * One transaction over the workspace row, its handle on the web, and every matched binding (D2 step 6). A write that
 * throws aborts the transaction, so nothing changes.
 */
async function commitRelink(
  db: IDBDatabase,
  change: {
    readonly workspace: Workspace;
    readonly matched: ReadonlyArray<{ readonly binding: RelinkBinding; readonly directory: string }>;
    readonly target: RelinkTarget;
  },
): Promise<void> {
  const { workspace, matched, target } = change;
  const stores =
    target.backend === 'webaccess'
      ? [workspacesStoreName, handlesStoreName, workingCopiesStoreName]
      : [workspacesStoreName, workingCopiesStoreName];
  const tx = db.transaction(stores, 'readwrite');
  const done = waitForTransaction(tx);
  try {
    tx.objectStore(workspacesStoreName).put(workspace);
    if (target.backend === 'webaccess') {
      tx.objectStore(handlesStoreName).put(target.handle, workspace.workspaceId);
    }
    /* Rows the folder's projects exchanged directories between are written together (`putMovedRows`), each moved on
     * the row as it is now, so a hold written since the bindings were read stays. */
    await putMovedRows(
      tx.objectStore(workingCopiesStoreName),
      matched.map(({ binding, directory }) =>
        binding.backend === 'node'
          ? { ...binding, path: workspace.path, providerBasePath: directory }
          : { ...binding, providerBasePath: directory },
      ),
    );
  } catch (error) {
    abortActiveTransaction(tx);
    await done.catch(() => undefined);
    throw error;
  }
  await done;
}

/** Read and write `.tau/workspace.json` in a node folder, through the file service. @public */
export type WorkspaceMarkerFiles = {
  /** The marker's text, or `undefined` when there is none or it cannot be read. */
  readonly read: () => Promise<string | undefined>;
  readonly write: (content: string) => Promise<void>;
};

/**
 * Anchor a node workspace's identity on disk (D2 step 8), so Locate can recognise the folder after a move. Written on
 * connect, on relink and at a folder's next successful admission. Best-effort: a read-only folder is skipped, and a
 * marker naming another workspace is left alone (Locate refuses that folder; it is not this function's to overwrite),
 * except on a row adopted before its marker could be read, which takes the marker's id when no other row holds it.
 *
 * @param workspace - The node workspace.
 * @param files - The folder's marker, read and written through the file service.
 * @returns What happened.
 */
export async function syncNodeWorkspaceMarker(
  workspace: Workspace,
  files: WorkspaceMarkerFiles,
): Promise<'written' | 'unchanged' | 'skipped' | 'conflict' | 'reclaimed'> {
  let existing: WorkspaceMarker | undefined;
  try {
    const text = await files.read();
    existing = text === undefined ? undefined : parseWorkspaceMarker(text);
  } catch {
    existing = undefined;
  }
  if (existing !== undefined && existing.workspaceId !== workspace.workspaceId) {
    return workspace.markerUnread === true && (await reclaimMarkedWorkspaceId(workspace, existing.workspaceId))
      ? 'reclaimed'
      : 'conflict';
  }
  if (existing?.slug === workspace.slug) {
    return 'unchanged';
  }
  try {
    await files.write(
      serializeWorkspaceMarker({
        $schema: workspaceMarkerSchemaUrl,
        workspaceId: workspace.workspaceId,
        slug: workspace.slug,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      }),
    );
    return 'written';
  } catch (error) {
    console.warn(`Could not write ${workspaceMarkerPath} — workspace identity is not anchored on disk`, error);
    return 'skipped';
  }
}

/**
 * Give a row adopted under a stand-in id the id its folder's marker names (D2 step 8, R7), in one transaction over the
 * row and the creation-location choice that names it. Refused when the row changed, was not adopted that way, or
 * another row holds the marker's id.
 *
 * @returns Whether the row now carries the marker's id.
 */
async function reclaimMarkedWorkspaceId(workspace: Workspace, markedId: string): Promise<boolean> {
  const reclaimed = await withWorkspaceMintLock(async () =>
    withStorageWrite(async () =>
      withDb(async (db) => {
        const rows = await readAllWorkspaces(db);
        const current = rows.find((row) => row.workspaceId === workspace.workspaceId);
        if (
          current?.markerUnread !== true ||
          current.path !== workspace.path ||
          rows.some((row) => row.workspaceId === markedId)
        ) {
          return false;
        }
        const { markerUnread: _stale, ...row } = current;
        const tx = db.transaction([workspacesStoreName, metaStoreName], 'readwrite');
        const done = waitForTransaction(tx);
        try {
          tx.objectStore(workspacesStoreName).delete(current.workspaceId);
          tx.objectStore(workspacesStoreName).put({ ...row, workspaceId: markedId } satisfies Workspace);
          const meta = tx.objectStore(metaStoreName);
          const choice = meta.get(projectCreationLocationMetaKey);
          choice.addEventListener('success', () => {
            const stored = choice.result as Partial<ProjectCreationLocationMeta> | undefined;
            const location = parseProjectCreationLocation(stored?.location);
            if (location?.kind === 'workspace' && location.workspaceId === current.workspaceId) {
              meta.put({
                key: projectCreationLocationMetaKey,
                location: { ...location, workspaceId: markedId },
              } satisfies ProjectCreationLocationMeta);
            }
          });
        } catch (error) {
          abortActiveTransaction(tx);
          await done.catch(() => undefined);
          throw error;
        }
        await done;
        return true;
      }),
    ),
  );
  if (reclaimed) {
    publishProjectRootConfigurationChange();
  }
  return reclaimed;
}

/** The marker a granted folder holds, `undefined` when it has none or it cannot be read, or `late` past the deadline. */
async function readGrantedFolderMarker(path: string): Promise<WorkspaceMarker | 'late' | undefined> {
  const readMarker = nodeHost()?.directories?.readMarker;
  if (readMarker === undefined) {
    return undefined;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  /* A folder on a hung mount must not hold the start: past the deadline it is adopted under a stand-in id. */
  const deadline = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => {
      resolve('late');
    }, markerReadDeadlineMilliseconds);
  });
  try {
    const text = await Promise.race([readMarker(path), deadline]);
    return text === undefined || text === 'late' ? text : parseWorkspaceMarker(text);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Rebuild the folder list from the grant file after the database was created (desktop resilient startup blueprint R7,
 * T-B5.8). Each granted folder with no workspace row gets one, under the id its `.tau/workspace.json` names when no
 * other row holds it, otherwise under a new id. A folder whose marker misses the read deadline is adopted under a
 * stand-in id marked `markerUnread`, which its first marker read replaces with the marker's. A grant is a folder the person picked in the native dialog, so
 * adopting it adds nothing they did not choose. Runs once per created database: the pending row is cleared in the
 * same transaction that writes the rows.
 *
 * A root the host itself declared (the folder a `tau serve` daemon serves to its own page) is adopted on every read
 * that finds it without a row, not only into a created database: no fact about it lives only in this browser's
 * storage, so a database that predates the daemon, or a row removed here, gets the row back from the host.
 *
 * @param grants - The grant file's folders, Home excluded.
 * @param hostDeclared - Whether the host chose these roots, so a missing row is always restored.
 * @returns The rows it wrote.
 */
async function adoptGrantedFolders(grants: readonly string[], hostDeclared = false): Promise<Workspace[]> {
  return withWorkspaceMintLock(async () =>
    withDb(async (db) => {
      const pending = await new Promise<unknown>((resolve, reject) => {
        const request = db.transaction(metaStoreName, 'readonly').objectStore(metaStoreName).get(grantsAdoptionMetaKey);
        request.addEventListener('success', () => {
          resolve(request.result);
        });
        request.addEventListener('error', () => {
          reject(request.error ?? new Error('Failed to read the grant adoption marker'));
        });
      });
      if (pending === undefined && !hostDeclared) {
        return [];
      }
      const existing = await readAllWorkspaces(db);
      const home = nodeHost()?.nodeFs.homeRoot;
      const paths = [...new Set(grants.map((grant) => normalizeHostPath(grant)))].filter(
        (path) => path !== home && !existing.some((workspace) => workspace.path === path),
      );
      if (paths.length === 0 && pending === undefined) {
        /* A host-declared root that already has its row: nothing to write, on any read after the first. */
        return [];
      }
      const markers = await Promise.all(paths.map(async (path) => readGrantedFolderMarker(path)));
      const taken = new Set(existing.map((workspace) => workspace.workspaceId));
      const adopted: Workspace[] = [];
      for (const [index, path] of paths.entries()) {
        const marker = markers[index];
        const markedId = marker === 'late' ? undefined : marker?.workspaceId;
        const workspaceId =
          markedId !== undefined && !taken.has(markedId) ? markedId : generatePrefixedId(idPrefix.workspace);
        taken.add(workspaceId);
        const name = hostPathName(path);
        const row: Workspace = {
          workspaceId,
          name,
          slug: allocateWorkspaceSlug(name, [...existing, ...adopted]),
          lastConnectedAt: Date.now(),
          path,
        };
        adopted.push(marker === 'late' ? { ...row, markerUnread: true } : row);
      }
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([workspacesStoreName, metaStoreName], 'readwrite');
        for (const workspace of adopted) {
          tx.objectStore(workspacesStoreName).put(workspace);
        }
        tx.objectStore(metaStoreName).delete(grantsAdoptionMetaKey);
        tx.addEventListener('complete', () => {
          resolve();
        });
        tx.addEventListener('error', () => {
          reject(tx.error ?? new Error('Failed to adopt the granted folders'));
        });
        tx.addEventListener('abort', () => {
          reject(tx.error ?? new Error('Granted folder adoption aborted'));
        });
      });
      if (adopted.length > 0) {
        publishProjectRootConfigurationChange();
      }
      return adopted;
    }),
  );
}

/**
 * Reset the web's handle database when it cannot be opened (desktop resilient startup blueprint D3, T-B5.7): delete
 * it and pin Home again from the mirror, so Home opens on the same engine. Offered only when the mirror exists, so it
 * refuses without one rather than guess (row S37). Folder connections are lost and are added again; Home's files are
 * in their own engine and are not touched.
 *
 * @public
 */
export async function resetHomeRecords(): Promise<void> {
  const mirrored = readHomeBackendMirror();
  if (mirrored === undefined) {
    throw new Error("Home's storage selection is unknown, so the local database is not reset.");
  }
  cachedDb?.close();
  cachedDb = undefined;
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(dbName);
    request.addEventListener('success', () => {
      resolve();
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error(`Failed to delete ${dbName}`));
    });
    request.addEventListener('blocked', () => {
      reject(
        Object.assign(new Error(`Resetting ${dbName} is blocked by another Tau tab; close it and try again.`), {
          name: 'StorageUpgradeBlockedError',
        }),
      );
    });
  });
  await pinHomeStorageBackend(mirrored);
}

async function readHandle(db: IDBDatabase, workspaceId: string): Promise<FileSystemDirectoryHandle | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(handlesStoreName, 'readonly');
    const request = tx.objectStore(handlesStoreName).get(workspaceId);
    request.addEventListener('success', () => {
      resolve(request.result as FileSystemDirectoryHandle | undefined);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error(`Failed to read handle ${workspaceId}`));
    });
  });
}

/** List every workspace known to the store, ordered by `lastConnectedAt` desc. */
export async function listWorkspaces(): Promise<Workspace[]> {
  return withDb(async (db) => {
    const rows = await readAllWorkspaces(db);
    return rows.sort((a, b) => b.lastConnectedAt - a.lastConnectedAt);
  });
}

/** A durable row as it may sit on disk: written before `slug` was required. */
type StoredWorkspace = Omit<Workspace, 'slug'> & { slug?: string };

const hasSlug = (workspace: StoredWorkspace): workspace is Workspace => workspace.slug !== undefined;

/**
 * Give every row a slug, allocating and persisting one for rows minted before
 * slugs existed (L10). Read paths pay this once; an unwritable store still
 * yields a usable slug so a `/w/` URL cannot 404 on a storage hiccup.
 */
async function backfillWorkspaceSlugs(db: IDBDatabase, rows: readonly StoredWorkspace[]): Promise<Workspace[]> {
  const known = rows.filter((row) => hasSlug(row));
  if (known.length === rows.length) {
    return known;
  }
  const byId = new Map(known.map((row) => [row.workspaceId, row] as const));
  /* oxlint-disable eslint/no-await-in-loop -- Each backfill must see the slugs the previous one took. */
  for (const row of rows) {
    if (byId.has(row.workspaceId)) {
      continue;
    }
    const filled: Workspace = { ...row, slug: allocateWorkspaceSlug(row.name, known) };
    known.push(filled);
    byId.set(filled.workspaceId, filled);
    try {
      await putWorkspace(db, filled);
    } catch (error) {
      console.warn('Could not backfill workspace slug', error);
    }
  }
  /* oxlint-enable eslint/no-await-in-loop -- End ordered slug allocation. */
  return rows.map((row) => byId.get(row.workspaceId)!);
}

async function readAllWorkspaces(db: IDBDatabase): Promise<Workspace[]> {
  const rows = await new Promise<StoredWorkspace[]>((resolve, reject) => {
    const tx = db.transaction(workspacesStoreName, 'readonly');
    const request = tx.objectStore(workspacesStoreName).getAll();
    request.addEventListener('success', () => {
      resolve(request.result as StoredWorkspace[]);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('Failed to read workspaces'));
    });
  });
  return backfillWorkspaceSlugs(db, rows);
}

/** Resolve a workspace + its handle by id, or `undefined` if either is missing. */
export async function getWorkspace(workspaceId: string): Promise<WorkspaceEntry | undefined> {
  return withDb(async (db) => {
    const workspace = await readWorkspace(db, workspaceId);
    const handle = workspace && (await readHandle(db, workspaceId));
    return workspace && handle ? { workspace, handle } : undefined;
  });
}

/** Resolve workspace identity by id even when its directory handle is disconnected. */
export async function getWorkspaceMetadata(workspaceId: string): Promise<Workspace | undefined> {
  return withDb(async (db) => readWorkspace(db, workspaceId));
}

/** Rename a workspace. The id is immutable — only the human label changes. */
export async function renameWorkspace(workspaceId: string, name: string): Promise<void> {
  return withProjectRootConfigurationMutation(async () =>
    withDb(async (db) => {
      const existing = await readWorkspace(db, workspaceId);
      if (!existing) {
        throw new Error(`Cannot rename unknown workspace: ${workspaceId}`);
      }
      await putWorkspace(db, { ...existing, name });
    }),
  );
}

/** Remove only the retained handle, preserving workspace identity and every project binding. */
export async function disconnectWorkspace(workspaceId: string): Promise<WorkspaceEntry | undefined> {
  const disconnected = await withStorageWrite(async () =>
    withDb(async (db) => {
      // Backfill any pre-slug row before the atomic mutation returns it as a current Workspace.
      await readAllWorkspaces(db);
      return new Promise<WorkspaceEntry | undefined>((resolve, reject) => {
        const tx = db.transaction([workspacesStoreName, handlesStoreName], 'readwrite');
        const workspaceRequest = tx.objectStore(workspacesStoreName).get(workspaceId);
        const handleRequest = tx.objectStore(handlesStoreName).get(workspaceId);
        let disconnectedEntry: WorkspaceEntry | undefined;

        handleRequest.addEventListener('success', () => {
          const workspace = workspaceRequest.result as Workspace | undefined;
          const handle = handleRequest.result as FileSystemDirectoryHandle | undefined;
          if (!workspace || !handle) {
            return;
          }
          disconnectedEntry = { workspace, handle };
          tx.objectStore(handlesStoreName).delete(workspaceId);
        });
        tx.addEventListener('complete', () => {
          resolve(disconnectedEntry);
        });
        tx.addEventListener('error', () => {
          reject(tx.error ?? new Error('Failed to disconnect workspace'));
        });
      });
    }),
  );
  if (disconnected) {
    publishProjectRootConfigurationChange();
  }
  return disconnected;
}

/** Restore an undo handle only while the workspace still exists and remains disconnected. */
export async function restoreWorkspaceHandle(workspaceId: string, handle: FileSystemDirectoryHandle): Promise<boolean> {
  const restored = await withWorkspaceMintLock(async () => {
    const marker = await readWorkspaceMarker(handle);
    return withStorageWrite(async () =>
      withDb(async (db) => {
        const handles = await readAllHandles(db);
        if (marker && marker.workspaceId !== workspaceId) {
          return false;
        }
        if (await findSameEntryWorkspaceId(handles, handle, workspaceId)) {
          return false;
        }
        /* Undo is a reconnect (OQ10, review round 3): a folder connected meanwhile around or inside this one refuses it. */
        try {
          await assertNoNestedWorkspace(handles, handle, workspaceId);
        } catch (error) {
          if (error instanceof WorkspaceOverlapError) {
            return false;
          }
          throw error;
        }
        return new Promise<boolean>((resolve, reject) => {
          const tx = db.transaction([workspacesStoreName, handlesStoreName], 'readwrite');
          const workspaceRequest = tx.objectStore(workspacesStoreName).get(workspaceId);
          const handleRequest = tx.objectStore(handlesStoreName).get(workspaceId);
          let didRestore = false;

          handleRequest.addEventListener('success', () => {
            const workspace = workspaceRequest.result as Workspace | undefined;
            if (!workspace || handleRequest.result !== undefined) {
              return;
            }
            didRestore = true;
            tx.objectStore(workspacesStoreName).put({ ...workspace, lastConnectedAt: Date.now() } satisfies Workspace);
            tx.objectStore(handlesStoreName).put(handle, workspaceId);
          });
          tx.addEventListener('complete', () => {
            resolve(didRestore);
          });
          tx.addEventListener('error', () => {
            reject(tx.error ?? new Error('Failed to restore workspace handle'));
          });
        });
      }),
    );
  });
  if (restored) {
    publishProjectRootConfigurationChange();
  }
  return restored;
}

/**
 * Forget a workspace: its row, its handle and every project binding to it, in one transaction (blueprint D2
 * **Remove from Tau**). A binding belongs to it when it is a `webaccess` row naming its id or a `node` row naming its
 * path. It never calls a file API, so the folder and the chats inside its projects (`.tau/chats`) stay on disk and
 * come back when the folder is added again. A desktop grant is main's and is revoked by the caller first.
 *
 * @param workspaceId - The workspace to forget.
 * @returns Whether a row was removed.
 */
export async function removeWorkspace(workspaceId: string): Promise<boolean> {
  const removed = await withStorageWrite(async () =>
    withDb(
      async (db) =>
        new Promise<boolean>((resolve, reject) => {
          const tx = db.transaction([workspacesStoreName, handlesStoreName, workingCopiesStoreName], 'readwrite');
          const workspaces = tx.objectStore(workspacesStoreName);
          const configs = tx.objectStore(workingCopiesStoreName);
          let didRemove = false;
          const workspaceRequest = workspaces.get(workspaceId);
          workspaceRequest.addEventListener('success', () => {
            const workspace = workspaceRequest.result as Workspace | undefined;
            if (workspace === undefined) {
              return;
            }
            didRemove = true;
            workspaces.delete(workspaceId);
            tx.objectStore(handlesStoreName).delete(workspaceId);
            const path = workspace.path === undefined ? undefined : normalizeHostPath(workspace.path);
            const configsRequest = configs.getAll();
            configsRequest.addEventListener('success', () => {
              for (const stored of configsRequest.result as unknown[]) {
                const value = readWorkingCopyRow(stored);
                if (value === undefined) {
                  continue;
                }
                const bound =
                  (value.backend === 'webaccess' && value.workspaceId === workspaceId) ||
                  (value.backend === 'node' &&
                    path !== undefined &&
                    value.path !== undefined &&
                    normalizeHostPath(value.path) === path);
                if (bound) {
                  configs.delete(value.workingCopyId);
                  forgetWorkingCopies([value.workingCopyId]);
                }
              }
            });
          });
          tx.addEventListener('complete', () => {
            resolve(didRemove);
          });
          tx.addEventListener('error', () => {
            reject(tx.error ?? new Error('Failed to remove workspace'));
          });
          tx.addEventListener('abort', () => {
            reject(tx.error ?? new Error('Removing the workspace was aborted'));
          });
        }),
    ),
  );
  if (removed) {
    publishProjectRootConfigurationChange();
  }
  return removed;
}

/**
 * Replace a workspace's handle (e.g. user re-picks the same folder after a
 * permission revoke, or migrates the workspace to a different mounted
 * drive). The workspace identity stays stable so every project bound to
 * it remains valid.
 */
export async function updateWorkspaceHandle(workspaceId: string, handle: FileSystemDirectoryHandle): Promise<void> {
  return withWorkspaceMintLock(async () => {
    const marker = await readWorkspaceMarker(handle);
    return withProjectRootConfigurationMutation(async () =>
      withDb(async (db) => {
        const existing = await readWorkspace(db, workspaceId);
        if (!existing) {
          throw new WorkspaceIdentityConflictError('stale-target', { workspaceId });
        }
        const handles = await readAllHandles(db);
        const current = handles.get(workspaceId);
        const sameTarget = await isSameStoredEntry(current, handle);
        if (current && !sameTarget) {
          throw new WorkspaceIdentityConflictError('stale-target', { workspaceId });
        }
        const conflictingWorkspaceId = await findSameEntryWorkspaceId(handles, handle, workspaceId);
        if (conflictingWorkspaceId) {
          throw new WorkspaceIdentityConflictError('handle-owned-by-another-workspace', {
            workspaceId,
            conflictingWorkspaceId,
          });
        }
        if (!sameTarget && marker && marker.workspaceId !== workspaceId) {
          throw new WorkspaceIdentityConflictError('marker-owned-by-another-workspace', {
            workspaceId,
            conflictingWorkspaceId: marker.workspaceId,
          });
        }
        /* Only the folder this row already holds skips the nesting refusal (OQ10, review M1): that pair, if an earlier
         * build admitted it nested, was nested before this call. A row with no stored folder has no nesting to keep
         * (a different stored one is refused above as stale), so its marker alone never admits a nested folder: one
         * moved, marker and all, inside another workspace's is refused (review round 2, M1-abuse). */
        if (!sameTarget) {
          await assertNoNestedWorkspace(handles, handle, workspaceId);
        }
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction([workspacesStoreName, handlesStoreName], 'readwrite');
          tx.addEventListener('complete', () => {
            resolve();
          });
          tx.addEventListener('error', () => {
            reject(tx.error ?? new Error('Failed to update workspace handle'));
          });
          const nextWorkspace: Workspace = {
            ...existing,
            lastConnectedAt: Date.now(),
          };
          tx.objectStore(workspacesStoreName).put(nextWorkspace);
          tx.objectStore(handlesStoreName).put(handle, workspaceId);
        });
        await syncWorkspaceMarker(handle, marker, existing);
      }),
    );
  });
}

// ============ Permissions (per-handle) ============

/**
 * Check the current permission state of a `FileSystemDirectoryHandle`.
 * Does not require a user gesture and can be called at any time.
 *
 * @returns `granted` if the handle can be used, `prompt` if permission
 *          needs to be requested (requires user gesture), or `denied`.
 */
export async function checkHandlePermission(handle: FileSystemDirectoryHandle): Promise<PermissionState> {
  return handle.queryPermission({ mode: 'readwrite' });
}

/**
 * Request read/write permission on a `FileSystemDirectoryHandle`. MUST be
 * called from a user gesture (e.g. button click handler).
 *
 * @returns `true` if permission was granted, `false` otherwise.
 */
export async function requestHandlePermission(handle: FileSystemDirectoryHandle): Promise<boolean> {
  const result = await handle.requestPermission({ mode: 'readwrite' });
  return result === 'granted';
}

// ============ Working copies (project identity blueprint, Data model) ============

/** The durable fields of a route row: where one project directory is, and the project id last read there. */
type StoredLocation = ProjectFileSystemConfig;

/** A row's locator fields alone, arm by arm. */
type LocationFields = StoredLocation extends infer Arm ? (Arm extends unknown ? Omit<Arm, 'projectId'> : never) : never;

/** A row as the store holds it: its fields and the spelling of its directory the unique `locator` index reads. */
const storedRow = (row: WorkingCopyRow): WorkingCopyRow & { readonly locator: string } => ({
  ...row,
  locator: workingCopyLocatorKey(row),
});

/** Only the locator fields a backend has: a row read back carries no field it does not know. */
const locationFields = (config: StoredLocation): LocationFields => {
  switch (config.backend) {
    case 'webaccess': {
      return { backend: 'webaccess', workspaceId: config.workspaceId, providerBasePath: config.providerBasePath };
    }
    case 'node': {
      return {
        backend: 'node',
        ...(config.path === undefined ? {} : { path: config.path }),
        providerBasePath: config.providerBasePath,
      };
    }
    case 'memory': {
      return { backend: 'memory', storageRootKey: config.storageRootKey, providerBasePath: config.providerBasePath };
    }
    default: {
      return { backend: config.backend, providerBasePath: config.providerBasePath };
    }
  }
};

/**
 * Read one stored `workingCopies` row back: its locator, its two keys together (I15) with a key shaped like a project id
 * only on a `migrated` row (OQ3), and the optional facts it holds. Fields it does not know are ignored and never make it
 * unreadable, so a later optional field needs no store version (FW7 review R1). A row that does not read is skipped:
 * it routes nothing and is not deleted, so a newer build's row survives an older reader.
 *
 * @param value - The stored value.
 * @returns The row, or `undefined` when it does not read.
 */
function readWorkingCopyRow(value: unknown): WorkingCopyRow | undefined {
  if (!isProjectFileSystemConfig(value)) {
    return undefined;
  }
  try {
    const fields = workingCopyRowFields(value as unknown as Readonly<Record<string, unknown>>);
    const row: WorkingCopyRow = { ...locationFields(value), ...fields };
    return row;
  } catch {
    return undefined;
  }
}

/**
 * The row the store upgrade makes of a route config (OQ3): keyed by its project id, origin `migrated`. Only the
 * upgrade, and fixtures standing in for a migrated profile, make one; every other row has a minted key.
 *
 * @param config - A route config keyed by its project id.
 * @returns The migrated row.
 * @throws {z.ZodError} When the config's project id is not one.
 * @public
 */
export const migratedWorkingCopyRow = (config: ProjectFileSystemConfig): WorkingCopyRow => {
  const projectId = projectIdSchema.parse(config.projectId);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a project id is a migrated key; read back as one (I15).
  const row = { ...locationFields(config), projectId, workingCopyId: projectId, origin: 'migrated' } as const;
  return readWorkingCopyRow(row) ?? (row as unknown as WorkingCopyRow);
};

/** The fields that spell a row's directory, which a move replaces whole: a backend's root field never outlives it. */
const locatorFieldNames: ReadonlySet<string> = new Set([
  'backend',
  'workspaceId',
  'path',
  'storageRootKey',
  'providerBasePath',
  'locator',
]);

/**
 * What a copy's own events record on its row (an open's devices, a pass's hold, the cloud facts, the person's choice
 * for a held copy), which a move keeps as stored.
 */
const copyFactNames: ReadonlySet<string> = new Set([
  'recordDevices',
  'cloudHeld',
  'cloudRemote',
  'unsyncedAtClose',
  'heldChoice',
]);

/**
 * The value a write of `row` stores over `stored`, the value its key holds now, read in the write's own transaction. A
 * write of a row the store holds for the same project moves it: its directory is the write's, and everything else is
 * the stored row's as it is now, so a hold another tab added since the writer read the row stays, a hold an open
 * cleared is not restored, and a field this build does not know is kept (FW7 review R1). Any other write is stored
 * as given.
 *
 * @param stored - The value under the row's key, read in the writing transaction.
 * @param row - The row to write.
 * @returns The value to put.
 */
const movedRow = (stored: unknown, row: WorkingCopyRow): Record<string, unknown> => {
  const next: Record<string, unknown> = storedRow(row);
  const before = readWorkingCopyRow(stored);
  if (before?.projectId !== row.projectId) {
    return next;
  }
  /* A choice was made for the copy's folder: a row re-pointed into another folder leaves it behind (W9). */
  const leftFolder = copiedFolderKey(before) !== copiedFolderKey(row);
  return {
    ...Object.fromEntries(
      Object.entries(stored as Record<string, unknown>).filter(
        ([name]) => !locatorFieldNames.has(name) && !(leftFolder && name === 'heldChoice'),
      ),
    ),
    ...Object.fromEntries(Object.entries(next).filter(([name]) => !copyFactNames.has(name))),
  };
};

/**
 * Write rows that may exchange directories, in one transaction: each key's value is read first and every row's key
 * is cleared before any is put, so two rows that swap directories never meet the unique `locator` index mid-write.
 *
 * @param store - The `workingCopies` store of a readwrite transaction.
 * @param rows - The rows to write, one per key.
 * @returns The values put, in the order of `rows`: a moved row's hold and facts are the stored row's, not the writer's.
 */
const putMovedRows = async (
  store: IDBObjectStore,
  rows: readonly WorkingCopyRow[],
): Promise<Array<Record<string, unknown>>> => {
  const stored = await Promise.all(rows.map(async (row) => readRequest<unknown>(store.get(row.workingCopyId))));
  for (const [index, row] of rows.entries()) {
    if (stored[index] !== undefined) {
      store.delete(row.workingCopyId);
    }
  }
  const values = rows.map((row, index) => movedRow(stored[index], row));
  for (const value of values) {
    store.put(value);
  }
  return values;
};

/** A write that names a row by its fields, or a config the upgrade would have carried over as a migrated row. */
type WorkingCopyWrite = WorkingCopyRow | ProjectFileSystemConfig;

const toRow = (write: WorkingCopyWrite): WorkingCopyRow =>
  'workingCopyId' in write && 'origin' in write ? write : migratedWorkingCopyRow(write);

/**
 * The v4 to v5 upgrade, in the version-change transaction (OQ13): create `workingCopies` with its two indexes and copy
 * each readable `configs` row into it, keyed by its project id with origin `migrated`, so no database, lock name or
 * stored entry keyed by that id moves. `configs` stays, unread. A config whose path the v4 step would normalise is
 * normalised here too, so the order of the two cursors does not matter. Of two configs naming one directory (a stale
 * route the next pass would drop as an identity change), the first is kept: a unique-index failure would abort the
 * whole upgrade. The others are recorded in `meta`, so the first pass that can judge their directory sweeps their
 * device state, or keeps it for the copy that takes their key back (`getUpgradeDroppedWorkingCopies`).
 *
 * @param db - The database being upgraded.
 * @param transaction - The version-change transaction.
 */
function upgradeToWorkingCopies(db: IDBDatabase, transaction: IDBTransaction): void {
  const workingCopies = db.objectStoreNames.contains(workingCopiesStoreName)
    ? transaction.objectStore(workingCopiesStoreName)
    : db.createObjectStore(workingCopiesStoreName, { keyPath: 'workingCopyId' });
  if (!workingCopies.indexNames.contains('projectId')) {
    workingCopies.createIndex('projectId', 'projectId', { unique: false });
  }
  if (!workingCopies.indexNames.contains('locator')) {
    workingCopies.createIndex('locator', 'locator', { unique: true });
  }
  if (!db.objectStoreNames.contains(configsStoreName)) {
    return;
  }
  const claimed = new Set<string>();
  const dropped: WorkingCopyRow[] = [];
  const cursorRequest = transaction.objectStore(configsStoreName).openCursor();
  cursorRequest.addEventListener('success', () => {
    const cursor = cursorRequest.result;
    if (!cursor) {
      if (dropped.length > 0) {
        transaction.objectStore(metaStoreName).put({ key: upgradeDroppedMetaKey, rows: dropped });
      }
      return;
    }
    const config = cursor.value as Record<string, unknown>;
    const { providerBasePath } = config;
    const normalized =
      typeof providerBasePath === 'string' &&
      providerBasePath.startsWith('/') &&
      isFlatProjectBasePath(providerBasePath.slice(1))
        ? { ...config, providerBasePath: providerBasePath.slice(1) }
        : config;
    if (isProjectFileSystemConfig(normalized) && projectIdSchema.safeParse(normalized.projectId).success) {
      const row = storedRow(migratedWorkingCopyRow(normalized));
      if (claimed.has(row.locator)) {
        dropped.push(migratedWorkingCopyRow(normalized));
      } else {
        claimed.add(row.locator);
        workingCopies.put(row);
      }
    }
    cursor.continue();
  });
}

/**
 * Persist one working-copy row: its key, project id, origin and location. Webaccess rows MUST supply a `workspaceId`;
 * other rows MUST NOT (the discriminated union enforces this at the type level).
 *
 * @param config - The row.
 */
export async function setProjectFileSystemConfig(config: WorkingCopyWrite): Promise<void> {
  return applyProjectFileSystemConfigChanges({ upserts: [config], deletes: [] });
}

export type ProjectFileSystemConfigChanges = {
  readonly upserts: readonly WorkingCopyWrite[];
  /** Row keys. */
  readonly deletes: readonly string[];
  /** Facts a discovery pass read about copies (OQ7), written after the moves, each only where it changed. */
  readonly facts?: readonly WorkingCopyFacts[];
};

/**
 * What the device learned about one copy's cloud connection and session, for its row: whether its own git config
 * names a cloud repository (OQ7), and whether it holds changes the cloud has not taken (OQ5). An absent field is not
 * known and leaves the stored one as it is.
 *
 * @public
 */
export type WorkingCopyFacts = Readonly<{
  workingCopyId: WorkingCopyId;
  cloudRemote?: boolean;
  unsyncedAtClose?: boolean;
  /**
   * The row as the writer saw it when it learned the facts: its locator key and its cloud remote. When given, the facts
   * are written only while the stored row still matches both, so a fact read earlier (a discovery pass's) never
   * overwrites what a copy's own session, or another tab, stored since. A writer that reads the copy live leaves it out.
   */
  seen?: Readonly<{ locator: string; cloudRemote: boolean | undefined }>;
}>;

/**
 * Put each fact that differs from its row's stored value, in the caller's transaction: an unchanged fact writes
 * nothing, and a key with no row is skipped. The stored value is spread, so a field this build does not know stays.
 */
const putChangedFacts = async (store: IDBObjectStore, facts: readonly WorkingCopyFacts[]): Promise<void> => {
  for (const { workingCopyId, seen, ...fact } of facts) {
    // oxlint-disable-next-line no-await-in-loop -- one transaction: each row is read before it is rewritten.
    const stored: unknown = await readRequest(store.get(workingCopyId));
    const row = readWorkingCopyRow(stored);
    if (row === undefined) {
      continue;
    }
    if (seen !== undefined && (workingCopyLocatorKey(row) !== seen.locator || row.cloudRemote !== seen.cloudRemote)) {
      /* The row moved, or its facts changed, since the writer read it: what the writer learned is older. */
      continue;
    }
    const changed = {
      ...(fact.cloudRemote === undefined || fact.cloudRemote === row.cloudRemote
        ? {}
        : { cloudRemote: fact.cloudRemote }),
      ...(fact.unsyncedAtClose === undefined || fact.unsyncedAtClose === row.unsyncedAtClose
        ? {}
        : { unsyncedAtClose: fact.unsyncedAtClose }),
    };
    if (Object.keys(changed).length > 0) {
      store.put({ ...(stored as Record<string, unknown>), ...changed });
    }
  }
};

/**
 * Store what the device learned about copies (OQ5, OQ7), each fact only where it differs from the row's.
 *
 * @param facts - Each copy's key and the facts learned.
 * @public
 */
export async function setWorkingCopyFacts(facts: readonly WorkingCopyFacts[]): Promise<void> {
  if (facts.length === 0) {
    return;
  }
  await withStorageWrite(async () =>
    withDb(async (db) => {
      const tx = db.transaction(workingCopiesStoreName, 'readwrite');
      const done = waitForTransaction(tx);
      try {
        await putChangedFacts(tx.objectStore(workingCopiesStoreName), facts);
      } catch (error) {
        abortActiveTransaction(tx);
        await done.catch(() => undefined);
        throw error;
      }
      await done;
    }),
  );
}

/**
 * Write one complete route-generation diff to `workingCopies` in a single transaction: rows to put and keys to delete.
 * A put whose directory another row names fails the whole diff (the unique `locator` index, I2).
 *
 * @param changes - The rows and keys.
 */
export async function applyProjectFileSystemConfigChanges(changes: ProjectFileSystemConfigChanges): Promise<void> {
  const upserts = changes.upserts.map((write) => toRow(write));
  const upsertKeys = new Set<string>();
  for (const row of upserts) {
    if (!isFlatProjectBasePath(row.providerBasePath)) {
      throw new TypeError(`Project provider path must be a canonical root-relative directory: ${row.providerBasePath}`);
    }
    if (upsertKeys.has(row.workingCopyId)) {
      throw new TypeError(`Duplicate working-copy upsert: ${row.workingCopyId}`);
    }
    upsertKeys.add(row.workingCopyId);
  }
  const deleteKeys = new Set(changes.deletes);
  if (deleteKeys.size !== changes.deletes.length) {
    throw new TypeError('Duplicate working-copy delete');
  }
  for (const key of upsertKeys) {
    if (deleteKeys.has(key)) {
      throw new TypeError(`A working copy cannot be upserted and deleted together: ${key}`);
    }
  }
  if (upserts.length === 0 && changes.deletes.length === 0) {
    await setWorkingCopyFacts(changes.facts ?? []);
    return;
  }

  /* The values the write stored, which a move takes its hold and facts for from the row as it is now. */
  let put: ReadonlyArray<Record<string, unknown>> = [];
  await withProjectRootConfigurationMutation(async () =>
    withDb(async (db) => {
      const tx = db.transaction(workingCopiesStoreName, 'readwrite');
      const done = waitForTransaction(tx);
      const store = tx.objectStore(workingCopiesStoreName);
      try {
        for (const key of changes.deletes) {
          store.delete(key);
        }
        put = await putMovedRows(store, upserts);
        await putChangedFacts(store, changes.facts ?? []);
      } catch (error) {
        abortActiveTransaction(tx);
        await done.catch(() => undefined);
        throw error;
      }
      await done;
    }),
  );
  forgetWorkingCopies(changes.deletes);
  rememberWorkingCopies(put.flatMap((value) => readWorkingCopyRow(value) ?? []));
}

/**
 * The working-copy row a route's key names, or `undefined` when no row has it. A route is keyed by its row's key, so
 * this is the route's directory and the project id it verifies the directory against.
 *
 * @param routeKey - The row's key: a route's key, as the route spells it.
 * @returns The row.
 */
export async function getProjectFileSystemConfig(routeKey: string): Promise<WorkingCopyRow | undefined> {
  const stored = await withDb<unknown>(async (db) =>
    readRequest(db.transaction(workingCopiesStoreName, 'readonly').objectStore(workingCopiesStoreName).get(routeKey)),
  );
  const row = readWorkingCopyRow(stored);
  if (row !== undefined) {
    rememberWorkingCopies([row]);
  }
  return row;
}

/**
 * Every working copy of a project on this device, its rows in roots that are away included: they still count as held
 * (audit row 27, OQ5).
 *
 * @param projectId - The project.
 * @returns Its rows, any number.
 */
export async function getWorkingCopiesOfProject(projectId: string): Promise<WorkingCopyRow[]> {
  const values = await withDb(async (db) =>
    readRequest(
      db
        .transaction(workingCopiesStoreName, 'readonly')
        .objectStore(workingCopiesStoreName)
        .index('projectId')
        .getAll(projectId) as IDBRequest<unknown[]>,
    ),
  );
  const rows = values.flatMap((value) => readWorkingCopyRow(value) ?? []);
  rememberWorkingCopies(rows);
  return rows;
}

/** Remove one working copy's row. */
export async function deleteProjectFileSystemConfig(routeKey: string): Promise<void> {
  return applyProjectFileSystemConfigChanges({ upserts: [], deletes: [routeKey] });
}

/**
 * Enumerate every working-copy row across all backends. Used by discovery's reconciliation, the `/files` route and
 * Settings, which counts how many projects reference each workspace.
 */
export async function getAllProjectFileSystemConfigs(): Promise<WorkingCopyRow[]> {
  return withDb(readAllWorkingCopies);
}

/**
 * The rows whose device state is still stored under their key though the store no longer holds them, until a pass
 * sweeps it or a create's commit releases it: the configs the v5 upgrade did not carry over because another config
 * named the same directory, each as the migrated row it would have been (OQ13, OQ21), and the rows a create's commit
 * replaced at its directory (`registerWorkingCopies`), each of those marked `reason: 'replaced'`. Only a replaced row
 * is the commit's to release; an upgrade-dropped one goes only by a pass's rules (N1).
 *
 * @returns The rows, none once every one is settled.
 * @public
 */
export async function getUpgradeDroppedWorkingCopies(): Promise<UpgradeDroppedWorkingCopy[]> {
  const stored = await withDb<unknown>(async (db) =>
    readRequest(db.transaction(metaStoreName, 'readonly').objectStore(metaStoreName).get(upgradeDroppedMetaKey)),
  );
  const rows: unknown = typeof stored === 'object' && stored !== null ? Reflect.get(stored, 'rows') : undefined;
  return Array.isArray(rows)
    ? rows.flatMap((value: unknown): UpgradeDroppedWorkingCopy[] => {
        const row = readWorkingCopyRow(value);
        if (row === undefined) {
          return [];
        }
        const reason: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, 'reason') : undefined;
        if (reason === 'separated') {
          const successor = workingCopyIdSchema.safeParse(Reflect.get(value as Record<string, unknown>, 'successor'));
          return successor.success ? [{ ...row, reason: 'separated', successor: successor.data }] : [];
        }
        return reason === 'replaced' ? [{ ...row, reason: 'replaced' }] : [row];
      })
    : [];
}

/**
 * Which of these keys a working-copy row holds now: any stored value under the key counts, read or not, so a key is
 * never released while a live row may hold it (unknown is never absent).
 *
 * @param workingCopyIds - The keys.
 * @returns The keys a row holds.
 * @public
 */
export async function getHeldWorkingCopyKeys(workingCopyIds: readonly WorkingCopyId[]): Promise<Set<WorkingCopyId>> {
  if (workingCopyIds.length === 0) {
    return new Set();
  }
  return withDb(async (db) => {
    const store = db.transaction(workingCopiesStoreName, 'readonly').objectStore(workingCopiesStoreName);
    const keys = await Promise.all(
      workingCopyIds.map(async (workingCopyId) =>
        (await readRequest(store.getKey(workingCopyId))) === undefined ? [] : [workingCopyId],
      ),
    );
    return new Set(keys.flat());
  });
}

/**
 * A row `getUpgradeDroppedWorkingCopies` lists: `reason: 'replaced'` marks one a create's commit replaced, the only
 * kind the commit releases; `reason: 'separated'` one **Make a separate project** moved, which only the library's
 * separation releases (W9), never a pass.
 *
 * @public
 */
export type UpgradeDroppedWorkingCopy = WorkingCopyRow &
  (
    | Readonly<{ reason?: 'replaced' }>
    /** A migrated row **Make a separate project** moved to `successor`: the library releases what its old key holds (W9). */
    | Readonly<{ reason: 'separated'; successor: WorkingCopyId }>
  );

/**
 * Settle rows `getUpgradeDroppedWorkingCopies` lists: a pass swept their device state, a copy took their key back, or a
 * create's commit released a row it replaced.
 *
 * @param workingCopyIds - Their keys.
 * @public
 */
export async function settleUpgradeDroppedWorkingCopies(workingCopyIds: readonly WorkingCopyId[]): Promise<void> {
  if (workingCopyIds.length === 0) {
    return;
  }
  const settled = new Set<string>(workingCopyIds);
  await withDb(async (db) => {
    const tx = db.transaction(metaStoreName, 'readwrite');
    const done = waitForTransaction(tx);
    const store = tx.objectStore(metaStoreName);
    const stored: unknown = await readRequest(store.get(upgradeDroppedMetaKey));
    const rows: unknown = typeof stored === 'object' && stored !== null ? Reflect.get(stored, 'rows') : undefined;
    const left = (Array.isArray(rows) ? rows : []).filter(
      (row: unknown) =>
        !(typeof row === 'object' && row !== null && settled.has(String(Reflect.get(row, 'workingCopyId')))),
    );
    if (left.length === 0) {
      store.delete(upgradeDroppedMetaKey);
    } else {
      store.put({ key: upgradeDroppedMetaKey, rows: left });
    }
    await done;
  });
}

/**
 * One directory a pass found that no row names, to register (classification table, the "register a row" row).
 *
 * @public
 */
export type WorkingCopyRegistration = Readonly<{
  /** The directory and the project id it carries. */
  location: ProjectFileSystemConfig;
  origin: Exclude<WorkingCopyOrigin, 'migrated'>;
  /**
   * The key the copy's library-state row still holds for this project id and place (OQ21): taken back when no live row
   * holds it, so a lost row costs no device state. A key shaped like a project id comes back as a migrated row's.
   */
  recoveredKey?: WorkingCopyId;
  cloudHeld?: CloudHeld;
  /** Whether the directory's own git config names a cloud repository, when the pass read it (OQ7). */
  cloudRemote?: boolean;
}>;

/**
 * What registering one directory came to.
 *
 * - `registered`: a row was added; `replaced` names the row of another project it took the directory from, whose
 *   device state the caller releases (a create's own directory, where a stale row still named it).
 * - `existing`: a row of the same project already named the directory and is the one kept, its hold merged. A create's
 *   commit that finds such a row under a key other than the one it journaled is never given the directory: another
 *   tab's pass registered it first, and that tab may already have it open, since an open is stored on the row only
 *   after it (OQ23: a key is never reassigned).
 * - `skipped`: the directory is named by a row of another project, or by a stored value this build cannot read; nothing
 *   was written and the directory stays unregistered (unknown is never absent).
 *
 * @public
 */
export type WorkingCopyRegistered =
  | Readonly<{ status: 'registered'; row: WorkingCopyRow; replaced?: WorkingCopyId }>
  | Readonly<{ status: 'existing'; row: WorkingCopyRow }>
  | Readonly<{ status: 'skipped'; occupant: WorkingCopyRow | undefined }>;

/** Two holds as one: holds only ever add, so the devices seen at either detection still owe the first-open step. */
const mergedHold = (held: CloudHeld | undefined, added: CloudHeld | undefined): CloudHeld | undefined =>
  held === undefined || added === undefined
    ? (held ?? added)
    : { devices: [...new Set([...held.devices, ...added.devices])] };

/**
 * What a registration writes over a row of the same project already at its directory: a hold only on a copy that has
 * never opened (holds only ever add) and the cloud remote the pass read only where the row's is unknown, or nothing
 * (`put` absent) when it adds neither.
 * The stored value is spread, so a field this build does not know stays (FW7 review R1).
 */
const registeredOver = (
  stored: unknown,
  existing: WorkingCopyRow,
  registration: WorkingCopyRegistration,
): Readonly<{ put?: Record<string, unknown>; row: WorkingCopyRow }> => {
  const cloudHeld =
    existing.recordDevices === undefined ? mergedHold(existing.cloudHeld, registration.cloudHeld) : existing.cloudHeld;
  /* The pass read the directory when no row named it, so a row there now was written since, by another tab's
   * registration or by the copy's own session: its cloud remote is newer than the pass's, and only an unknown one is
   * filled in. */
  const cloudRemote = existing.cloudRemote ?? registration.cloudRemote;
  if (cloudHeld === existing.cloudHeld && cloudRemote === existing.cloudRemote) {
    return { row: existing };
  }
  const put = { ...(stored as Record<string, unknown>), ...registeredFacts({ cloudHeld, cloudRemote }) };
  return { put, row: readWorkingCopyRow(put) ?? existing };
};

/** The facts a registration stores on a row: its hold and its cloud remote, each only when known. */
const registeredFacts = ({
  cloudHeld,
  cloudRemote,
}: Pick<WorkingCopyRegistration, 'cloudHeld' | 'cloudRemote'>): Partial<
  Pick<WorkingCopyRow, 'cloudHeld' | 'cloudRemote'>
> => ({
  ...(cloudHeld === undefined ? {} : { cloudHeld }),
  ...(cloudRemote === undefined ? {} : { cloudRemote }),
});

/**
 * Register directories no row names, each by the key rule, in one transaction that reads the store by locator before it
 * adds (OQ23): two tabs that find one new directory agree on its key, because the second finds the first's row and
 * keeps it, adding its own hold to a copy that has never opened. A key comes back from the library-state row before
 * one is minted (OQ21), and only while no live row holds it; a key is never reassigned. A directory another project's
 * row names is a conflict: a create's own directory replaces that stale row, any other registration is skipped. A
 * stored value at the locator that does not read is never overwritten: that registration is skipped and the rest go on.
 * Registration writes device rows only, never a project file (I4).
 *
 * @param registrations - The directories, at most one per locator.
 * @returns For each, in order, what its registration came to.
 * @public
 */
export async function registerWorkingCopies(
  registrations: readonly WorkingCopyRegistration[],
): Promise<WorkingCopyRegistered[]> {
  if (registrations.length === 0) {
    return [];
  }
  const outcomes = await withProjectRootConfigurationMutation(async () =>
    withDb(async (db) => {
      const tx = db.transaction([workingCopiesStoreName, metaStoreName], 'readwrite');
      const done = waitForTransaction(tx);
      const store = tx.objectStore(workingCopiesStoreName);
      const registered: WorkingCopyRegistered[] = [];
      /* A replaced row's device state is still stored under its key: recorded with the rows the upgrade dropped, marked
       * replaced, in this transaction, so a release that fails after it commits is still reached by a retry. */
      const replacedRows: WorkingCopyRow[] = [];
      try {
        for (const registration of registrations) {
          const locator = workingCopyLocatorKey(registration.location);
          // oxlint-disable-next-line no-await-in-loop -- one transaction: each read decides the add after it.
          const stored: unknown = await readRequest(store.index('locator').get(locator));
          const existing = readWorkingCopyRow(stored);
          let replaced: WorkingCopyId | undefined;
          if (stored !== undefined) {
            if (existing === undefined) {
              registered.push({ status: 'skipped', occupant: undefined });
              continue;
            }
            if (existing.projectId === registration.location.projectId) {
              const merged = registeredOver(stored, existing, registration);
              if (merged.put !== undefined) {
                store.put(merged.put);
              }
              registered.push({ status: 'existing', row: merged.row });
              continue;
            } else if (registration.origin === 'created') {
              store.delete(existing.workingCopyId);
              replaced = existing.workingCopyId;
              replacedRows.push(existing);
            } else {
              registered.push({ status: 'skipped', occupant: existing });
              continue;
            }
          }
          const { recoveredKey } = registration;
          const recoverable =
            recoveredKey !== undefined &&
            // oxlint-disable-next-line no-await-in-loop -- the key is free only if no live row holds it now.
            (await readRequest(store.getKey(recoveredKey))) === undefined;
          const workingCopyId = recoverable ? recoveredKey : generateWorkingCopyId();
          const origin =
            (workingCopyId as string) === registration.location.projectId ? 'migrated' : registration.origin;
          const row = readWorkingCopyRow({
            ...locationFields(registration.location),
            projectId: registration.location.projectId,
            workingCopyId,
            origin,
            ...registeredFacts(registration),
          });
          if (row === undefined) {
            throw new TypeError(`Not a working copy of a project: ${registration.location.projectId}`);
          }
          store.add(storedRow(row));
          registered.push({ status: 'registered', row, ...(replaced === undefined ? {} : { replaced }) });
        }
        if (replacedRows.length > 0) {
          const meta = tx.objectStore(metaStoreName);
          const recorded: unknown = await readRequest(meta.get(upgradeDroppedMetaKey));
          const rows: unknown =
            typeof recorded === 'object' && recorded !== null ? Reflect.get(recorded, 'rows') : undefined;
          const earlier: unknown[] = Array.isArray(rows) ? rows : [];
          meta.put({
            key: upgradeDroppedMetaKey,
            rows: [...earlier, ...replacedRows.map((row) => ({ ...row, reason: 'replaced' }))],
          });
        }
      } catch (error) {
        abortActiveTransaction(tx);
        await done.catch(() => undefined);
        throw error;
      }
      await done;
      return registered;
    }),
  );
  forgetWorkingCopies(
    outcomes.flatMap((outcome) =>
      outcome.status === 'registered' && outcome.replaced !== undefined ? [outcome.replaced] : [],
    ),
  );
  rememberWorkingCopies(outcomes.flatMap((outcome) => (outcome.status === 'skipped' ? [] : [outcome.row])));
  return outcomes;
}

/**
 * What one open of a working copy established (W4's `WorkingCopyOpened`), stored on its row: the copy's own record
 * devices, so a sibling whose folder is away can still be compared with a new directory (OQ20). The open has run the
 * copy's first-open step when one was owed, so the row's hold, which is all there is before that open, is dropped:
 * from then on the hold record in the copy's own `.git` is the authority (OQ19).
 *
 * @param routeKey - The row's key, as the worker's open message spells it.
 * An open that found the copy not held also clears the person's recorded choice for it (W9): a choice is applied only
 * to a held copy, and one left on a copy that is not held would later apply to a hold the person never saw.
 *
 * @param opened - The copy's own record devices after the open, and whether the open found it held.
 * @returns Whether a row was there to update.
 * @public
 */
export async function recordWorkingCopyOpened(
  routeKey: string,
  opened: Readonly<{ recordDevices: OwnRecordDevices; held?: boolean }>,
): Promise<boolean> {
  const updated = await withDb(async (db) => {
    const tx = db.transaction(workingCopiesStoreName, 'readwrite');
    const done = waitForTransaction(tx);
    const store = tx.objectStore(workingCopiesStoreName);
    const stored: unknown = await readRequest(store.get(routeKey));
    const row = readWorkingCopyRow(stored);
    if (row === undefined) {
      await done;
      return undefined;
    }
    /* The stored value is spread, not the row read back: a field this build does not know stays (FW7 review R1). */
    const { cloudHeld: _held, heldChoice, ...kept } = stored as Record<string, unknown>;
    const next = {
      ...kept,
      ...(opened.held === false || heldChoice === undefined ? {} : { heldChoice }),
      recordDevices: { current: [...opened.recordDevices.current], retired: [...opened.recordDevices.retired] },
    };
    store.put(next);
    await done;
    return readWorkingCopyRow(next);
  });
  if (updated !== undefined) {
    rememberWorkingCopies([updated]);
  }
  return updated !== undefined;
}

/**
 * Hold registered rows (OQ20): a pass that compared a copy that has never opened with siblings whose devices it now
 * knows marks it a detected byte copy. Holds only ever add: a hold is merged into any the row has and never cleared
 * here. Only a copy that has never opened here is touched; after its first open the hold record in its own `.git`
 * decides.
 *
 * @param changes - Each row's key and the hold to add.
 * @public
 */
export async function setWorkingCopyHolds(
  changes: ReadonlyArray<Readonly<{ workingCopyId: WorkingCopyId; cloudHeld: CloudHeld }>>,
): Promise<void> {
  if (changes.length === 0) {
    return;
  }
  const updated = await withDb(async (db) => {
    const tx = db.transaction(workingCopiesStoreName, 'readwrite');
    const done = waitForTransaction(tx);
    const store = tx.objectStore(workingCopiesStoreName);
    const rows: WorkingCopyRow[] = [];
    for (const { workingCopyId, cloudHeld } of changes) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction: each row is read before it is rewritten.
      const stored: unknown = await readRequest(store.get(workingCopyId));
      const row = readWorkingCopyRow(stored);
      if (row === undefined || row.recordDevices !== undefined) {
        continue;
      }
      const next = { ...(stored as Record<string, unknown>), cloudHeld: mergedHold(row.cloudHeld, cloudHeld) };
      store.put(next);
      const read = readWorkingCopyRow(next);
      if (read !== undefined) {
        rows.push(read);
      }
    }
    await done;
    return rows;
  });
  rememberWorkingCopies(updated);
}

/**
 * Mark **Make a separate project** under way on one row (project identity W9, OQ22, I15), before the directory's
 * identity names the new project: the row keeps its project id and key, and records the project it becomes and, for a
 * migrated row whose key is the project id it leaves, the minted key it moves to. A discovery pass that then finds the
 * directory holding either id keeps the row and its device state (`reconcileWorkingCopies`), and a pass that planned a
 * drop before the mark applies none to a row it finds marked (`applyDiscovery`). A choice recorded for the copy's
 * folder is dropped in the same write, so a recorded **Keep in sync** never applies under a separation. Idempotent: a row already marked
 * keeps the key it was given, so a retried separation moves the row to one key.
 *
 * @param workingCopyId - The row's key.
 * @param becomes - The project the copy becomes.
 * @returns The row as stored, or `undefined` when no row has the key.
 * @public
 */
export async function markWorkingCopySeparating(
  workingCopyId: WorkingCopyId,
  becomes: ProjectId,
): Promise<WorkingCopyRow | undefined> {
  const marked = await withProjectRootConfigurationMutation(async () =>
    withDb(async (db) => {
      const tx = db.transaction(workingCopiesStoreName, 'readwrite');
      const done = waitForTransaction(tx);
      const store = tx.objectStore(workingCopiesStoreName);
      const stored: unknown = await readRequest(store.get(workingCopyId));
      const row = readWorkingCopyRow(stored);
      if (row === undefined) {
        await done;
        return undefined;
      }
      const rekeyed = (row.workingCopyId as string) === row.projectId;
      const successor = row.separating?.workingCopyId ?? (rekeyed ? generateWorkingCopyId() : undefined);
      /* A choice recorded for the copy's folder no longer applies: the separation is the choice now (W9 review M1). */
      const { heldChoice: _choice, ...kept } = stored as Record<string, unknown>;
      const next = {
        ...kept,
        separating: { projectId: becomes, ...(successor === undefined ? {} : { workingCopyId: successor }) },
      };
      store.put(next);
      await done;
      return readWorkingCopyRow(next);
    }),
  );
  if (marked !== undefined) {
    rememberWorkingCopies([marked]);
  }
  return marked;
}

/**
 * Finish **Make a separate project** on one marked row (project identity W9, OQ22): the row takes the project it was
 * marked to become, and keeps its directory. A row keyed by its own key keeps it, so the device state its key names
 * stays with it. A migrated row's key is the project id it is leaving, so it moves to the key the mark gave it in the
 * same transaction (I15); it stays a `discovered` row, as a copy found on this device, and its old key is recorded,
 * marked `reason: 'separated'`, until the library releases what is still stored under it, so a crash before that
 * release leaves it reachable (`getUpgradeDroppedWorkingCopies`). The row's byte-copy hold and cloud facts are dropped:
 * the copy's own hold record decides, and it has no cloud remote now. So is a choice recorded for its folder: the
 * separation applied it, or the person chose for this copy alone. A row that is not marked, or no longer holds the
 * key, is answered as it is stored (a retry after the move finds the moved row by the mark's key).
 *
 * @param workingCopyId - The row's key when it was marked.
 * @param separating - The mark.
 * @returns The row as stored afterwards, or `undefined` when neither key holds a row.
 * @public
 */
export async function separateWorkingCopy(
  workingCopyId: WorkingCopyId,
  separating: SeparatingTo,
): Promise<WorkingCopyRow | undefined> {
  const separated = await withProjectRootConfigurationMutation(async () =>
    withDb(async (db) => {
      const tx = db.transaction([workingCopiesStoreName, metaStoreName], 'readwrite');
      const done = waitForTransaction(tx);
      const store = tx.objectStore(workingCopiesStoreName);
      const stored: unknown = await readRequest(store.get(workingCopyId));
      const row = readWorkingCopyRow(stored);
      if (row?.separating === undefined || row.separating.projectId !== separating.projectId) {
        const moved =
          row ??
          (separating.workingCopyId === undefined
            ? undefined
            : readWorkingCopyRow(await readRequest(store.get(separating.workingCopyId))));
        await done;
        return moved;
      }
      const successor = row.separating.workingCopyId;
      const {
        cloudHeld: _held,
        unsyncedAtClose: _unsynced,
        separating: _separating,
        heldChoice: _choice,
        ...kept
      } = stored as Record<string, unknown>;
      const next = {
        ...kept,
        projectId: separating.projectId,
        cloudRemote: false,
        ...(successor === undefined ? {} : { workingCopyId: successor, origin: 'discovered' }),
      };
      if (successor !== undefined) {
        store.delete(workingCopyId);
        const meta = tx.objectStore(metaStoreName);
        const recorded: unknown = await readRequest(meta.get(upgradeDroppedMetaKey));
        const rows: unknown =
          typeof recorded === 'object' && recorded !== null ? Reflect.get(recorded, 'rows') : undefined;
        const earlier: unknown[] = Array.isArray(rows) ? rows : [];
        const { separating: _mark, ...left } = row;
        meta.put({
          key: upgradeDroppedMetaKey,
          rows: [...earlier, { ...left, reason: 'separated', successor }],
        });
      }
      store.put(next);
      await done;
      return readWorkingCopyRow(next);
    }),
  );
  if (separated !== undefined) {
    if ((separated.workingCopyId as string) !== workingCopyId) {
      forgetWorkingCopies([workingCopyId]);
    }
    rememberWorkingCopies([separated]);
  }
  return separated;
}

/**
 * Record the person's choice for held copies, once for a whole copied folder (project identity W9, OQ1 option B): every
 * row in one transaction, each stored value spread so a field this build does not know stays (FW7 review R1). A key
 * with no row, or a row a separation is already under way on, is skipped. Each copy applies the choice at its next
 * open, only while it is held (`keepWorkingCopyInSync` or the separation clears it then; `recordWorkingCopyOpened`
 * clears it on a copy found not held).
 *
 * @param workingCopyIds - The held copies' keys.
 * @param choice - **Keep in sync** or **Make a separate project**.
 * @returns The keys the choice was recorded on.
 * @public
 */
export async function recordHeldChoices(
  workingCopyIds: readonly WorkingCopyId[],
  choice: HeldChoice,
): Promise<WorkingCopyId[]> {
  if (workingCopyIds.length === 0) {
    return [];
  }
  const recorded = await withDb(async (db) => {
    const tx = db.transaction(workingCopiesStoreName, 'readwrite');
    const done = waitForTransaction(tx);
    const store = tx.objectStore(workingCopiesStoreName);
    const rows: WorkingCopyRow[] = [];
    for (const workingCopyId of new Set(workingCopyIds)) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction: each row is read before it is rewritten.
      const stored: unknown = await readRequest(store.get(workingCopyId));
      const row = readWorkingCopyRow(stored);
      if (row === undefined || row.separating !== undefined) {
        continue;
      }
      const next = {
        ...(stored as Record<string, unknown>),
        heldChoice: choice,
      };
      store.put(next);
      const read = readWorkingCopyRow(next);
      if (read !== undefined) {
        rows.push(read);
      }
    }
    await done;
    return rows;
  });
  rememberWorkingCopies(recorded);
  return recorded.map((row) => row.workingCopyId);
}

/* Rewrite one stored row in one transaction, the stored value spread so a field this build does not know stays. */
const rewriteWorkingCopyRow = async (
  workingCopyId: WorkingCopyId,
  change: (stored: Record<string, unknown>, row: WorkingCopyRow) => Record<string, unknown> | undefined,
): Promise<WorkingCopyRow | undefined> => {
  const rewritten = await withProjectRootConfigurationMutation(async () =>
    withDb(async (db) => {
      const tx = db.transaction(workingCopiesStoreName, 'readwrite');
      const done = waitForTransaction(tx);
      const store = tx.objectStore(workingCopiesStoreName);
      const stored: unknown = await readRequest(store.get(workingCopyId));
      const row = readWorkingCopyRow(stored);
      const next = row === undefined ? undefined : change(stored as Record<string, unknown>, row);
      if (next !== undefined) {
        store.put(next);
      }
      await done;
      return next === undefined ? undefined : readWorkingCopyRow(next);
    }),
  );
  if (rewritten !== undefined) {
    rememberWorkingCopies([rewritten]);
  }
  return rewritten;
};

/**
 * **Keep in sync** was applied to a held copy (W9): the row drops any separation mark and any recorded choice. The
 * copy is its original's again, so a separation a crash cut short must never be finished on it (the library's next
 * start would otherwise name a new project in a directory whose cloud remote is the original's), and no recorded
 * choice may apply to it later.
 *
 * @param workingCopyId - The copy's key.
 * @returns The row as stored, or `undefined` when no row has the key or nothing changed.
 * @public
 */
export async function keepWorkingCopyInSync(workingCopyId: WorkingCopyId): Promise<WorkingCopyRow | undefined> {
  return rewriteWorkingCopyRow(workingCopyId, (stored, row) => {
    if (row.separating === undefined && row.heldChoice === undefined) {
      return undefined;
    }
    const { separating: _mark, heldChoice: _choice, ...kept } = stored;
    return kept;
  });
}

/**
 * Give up a separation that can no longer be finished (W9): the row drops its mark when the mark names `becomes`, and
 * keeps its key, its project id and every device state its key holds. Nothing is released.
 *
 * @param workingCopyId - The row's key.
 * @param becomes - The project the mark names.
 * @returns The row as stored, or `undefined` when no row carries that mark.
 * @public
 */
export async function abandonWorkingCopySeparation(
  workingCopyId: WorkingCopyId,
  becomes: ProjectId,
): Promise<WorkingCopyRow | undefined> {
  return rewriteWorkingCopyRow(workingCopyId, (stored, row) => {
    if (row.separating?.projectId !== becomes) {
      return undefined;
    }
    const { separating: _mark, ...kept } = stored;
    return kept;
  });
}

/**
 * The rows these keys hold now, as stored: what a pass compares a planned drop with before it applies it.
 *
 * @param workingCopyIds - The keys.
 * @returns Each key's row; a key no readable row holds is absent.
 * @public
 */
export async function getWorkingCopyRows(
  workingCopyIds: readonly WorkingCopyId[],
): Promise<ReadonlyMap<WorkingCopyId, WorkingCopyRow>> {
  if (workingCopyIds.length === 0) {
    return new Map();
  }
  return withDb(async (db) => {
    const store = db.transaction(workingCopiesStoreName, 'readonly').objectStore(workingCopiesStoreName);
    const read = await Promise.all(
      workingCopyIds.map(async (key) => [key, readWorkingCopyRow(await readRequest(store.get(key)))] as const),
    );
    return new Map(read.flatMap(([key, row]) => (row === undefined ? [] : [[key, row] as const])));
  });
}

export type WorkspaceBindingRepair = {
  /** The row to re-point: a working copy in a workspace row that duplicated another (audit row 12). */
  readonly workingCopyId: WorkingCopyId;
  readonly projectId: string;
  readonly sourceWorkspaceId: string;
  readonly providerBasePath: string;
};

export type WorkspaceBindingRepairSkipReason =
  | 'canonical-disconnected'
  | 'source-missing'
  | 'source-connected'
  | 'config-changed';

export type WorkspaceBindingRepairResult = {
  readonly repairedProjectCount: number;
  readonly removedWorkspaceIds: readonly string[];
  readonly skipped: ReadonlyArray<{ readonly projectId: string; readonly reason: WorkspaceBindingRepairSkipReason }>;
};

const configByKeyOf = (rows: readonly WorkingCopyRow[]): ReadonlyMap<string, WorkingCopyRow> =>
  new Map(rows.map((row) => [row.workingCopyId as string, row] as const));

async function readRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('A handle-store read failed'));
    });
  });
}

async function waitForTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.addEventListener('complete', () => {
      resolve();
    });
    tx.addEventListener('abort', () => {
      reject(tx.error ?? new Error('A handle-store transaction was aborted'));
    });
    tx.addEventListener('error', () => {
      reject(tx.error ?? new Error('A handle-store transaction failed'));
    });
  });
}

function abortActiveTransaction(tx: IDBTransaction): void {
  try {
    tx.abort();
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'InvalidStateError')) {
      throw error;
    }
  }
}

function workspaceBindingRepairError(error: unknown): Error {
  return error instanceof Error ? error : new Error('Workspace binding repair failed', { cause: error });
}

/** Atomically re-point verified stale workspace bindings; project files are never touched. */
export async function repairWorkspaceBindings(options: {
  readonly canonicalWorkspaceId: string;
  readonly repairs: readonly WorkspaceBindingRepair[];
}): Promise<WorkspaceBindingRepairResult> {
  if (options.repairs.length === 0) {
    return { repairedProjectCount: 0, removedWorkspaceIds: [], skipped: [] };
  }
  const keys = new Set(options.repairs.map(({ workingCopyId }) => workingCopyId));
  if (keys.size !== options.repairs.length) {
    throw new TypeError('Workspace binding repair contains a duplicate working copy');
  }

  const result = await withWorkspaceMintLock(async () =>
    withStorageWrite(async () =>
      withDb(async (db) => {
        const tx = db.transaction(
          [workingCopiesStoreName, workspacesStoreName, handlesStoreName, metaStoreName],
          'readwrite',
        );
        const completion = waitForTransaction(tx);
        const configsStore = tx.objectStore(workingCopiesStoreName);
        const workspacesStore = tx.objectStore(workspacesStoreName);
        const handlesStore = tx.objectStore(handlesStoreName);
        const metaStore = tx.objectStore(metaStoreName);

        try {
          const [rawConfigs, workspaces, rawHandleKeys, rawPreference] = await Promise.all([
            readRequest(configsStore.getAll() as IDBRequest<unknown[]>),
            readRequest(workspacesStore.getAll() as IDBRequest<Workspace[]>),
            readRequest(handlesStore.getAllKeys()),
            readRequest(
              metaStore.get(projectCreationLocationMetaKey) as IDBRequest<
                Partial<ProjectCreationLocationMeta> | undefined
              >,
            ),
          ]);
          const configs = rawConfigs.flatMap((config) => readWorkingCopyRow(config) ?? []);
          const handleIds = new Set(rawHandleKeys.filter((key): key is string => typeof key === 'string'));
          const skipped: Array<{ projectId: string; reason: WorkspaceBindingRepairSkipReason }> = [];
          if (
            !workspaces.some(({ workspaceId }) => workspaceId === options.canonicalWorkspaceId) ||
            !handleIds.has(options.canonicalWorkspaceId)
          ) {
            skipped.push(
              ...options.repairs.map(
                ({ projectId }): { projectId: string; reason: WorkspaceBindingRepairSkipReason } => ({
                  projectId,
                  reason: 'canonical-disconnected',
                }),
              ),
            );
          } else {
            const configByKey = new Map(configs.map((config) => [config.workingCopyId as string, config] as const));
            for (const repair of options.repairs) {
              const sourceExists = workspaces.some(({ workspaceId }) => workspaceId === repair.sourceWorkspaceId);
              const current = configByKey.get(repair.workingCopyId);
              let reason: WorkspaceBindingRepairSkipReason | undefined;
              if (!sourceExists) {
                reason = 'source-missing';
              } else if (handleIds.has(repair.sourceWorkspaceId)) {
                reason = 'source-connected';
              } else if (
                current?.backend !== 'webaccess' ||
                current.projectId !== repair.projectId ||
                current.workspaceId !== repair.sourceWorkspaceId ||
                current.providerBasePath !== repair.providerBasePath
              ) {
                reason = 'config-changed';
              }
              if (reason) {
                skipped.push({ projectId: repair.projectId, reason });
              }
            }
          }
          if (skipped.length > 0) {
            await completion;
            return { repairedProjectCount: 0, removedWorkspaceIds: [], skipped };
          }

          /* Each row is moved on its stored value, as `putMovedRows` does, so a field this build does not know is kept
           * (FW7 review R1). The values were read in this transaction, so they are the rows as they are now. */
          const storedByKey = new Map(
            rawConfigs.flatMap((config) => {
              const row = readWorkingCopyRow(config);
              return row === undefined ? [] : [[row.workingCopyId as string, config] as const];
            }),
          );
          for (const repair of options.repairs) {
            const current = configByKeyOf(configs).get(repair.workingCopyId)!;
            configsStore.put(
              movedRow(storedByKey.get(repair.workingCopyId), {
                ...current,
                backend: 'webaccess',
                workspaceId: options.canonicalWorkspaceId,
                providerBasePath: repair.providerBasePath,
              } as WorkingCopyRow),
            );
          }
          const repairedIds = new Set<string>(options.repairs.map(({ workingCopyId }) => workingCopyId));
          const sourceIds = new Set(options.repairs.map(({ sourceWorkspaceId }) => sourceWorkspaceId));
          /* A source is empty only when no stored value names it, read or not: a row this build cannot read (a newer
           * build's origin) still needs its workspace to reconnect, and an unread row never proves one empty. */
          const removedWorkspaceIds = [...sourceIds].filter(
            (sourceWorkspaceId) =>
              !rawConfigs.some(
                (config) =>
                  typeof config === 'object' &&
                  config !== null &&
                  Reflect.get(config, 'backend') === 'webaccess' &&
                  Reflect.get(config, 'workspaceId') === sourceWorkspaceId &&
                  !repairedIds.has(String(Reflect.get(config, 'workingCopyId'))),
              ),
          );
          for (const sourceWorkspaceId of removedWorkspaceIds) {
            workspacesStore.delete(sourceWorkspaceId);
            handlesStore.delete(sourceWorkspaceId);
          }
          if (
            rawPreference?.location?.kind === 'workspace' &&
            removedWorkspaceIds.includes(rawPreference.location.workspaceId)
          ) {
            metaStore.put({
              key: projectCreationLocationMetaKey,
              location: { kind: 'workspace', workspaceId: options.canonicalWorkspaceId },
            } satisfies ProjectCreationLocationMeta);
          }
          const result: WorkspaceBindingRepairResult = {
            repairedProjectCount: options.repairs.length,
            removedWorkspaceIds,
            skipped: [],
          };
          await completion;
          return result;
        } catch (error) {
          abortActiveTransaction(tx);
          try {
            await completion;
          } catch {
            // Preserve the original failure below; completion only confirms rollback.
          }
          throw workspaceBindingRepairError(error);
        }
      }),
    ),
  );
  if (result.repairedProjectCount > 0) {
    publishProjectRootConfigurationChange();
  }
  return result;
}

/** Every readable `workingCopies` row; the keys this realm knows are replaced by theirs. */
async function readAllWorkingCopies(db: IDBDatabase): Promise<WorkingCopyRow[]> {
  const values = await readRequest(
    db.transaction(workingCopiesStoreName, 'readonly').objectStore(workingCopiesStoreName).getAll() as IDBRequest<
      unknown[]
    >,
  );
  const rows = values.flatMap((value) => readWorkingCopyRow(value) ?? []);
  rememberWorkingCopies(rows, true);
  return rows;
}

async function readAllHandles(db: IDBDatabase): Promise<ReadonlyMap<string, FileSystemDirectoryHandle>> {
  return new Promise((resolve, reject) => {
    const handles = new Map<string, FileSystemDirectoryHandle>();
    const tx = db.transaction(handlesStoreName, 'readonly');
    const request = tx.objectStore(handlesStoreName).openCursor();
    request.addEventListener('success', () => {
      const cursor = request.result;
      if (!cursor) {
        resolve(handles);
        return;
      }
      if (typeof cursor.key === 'string') {
        handles.set(cursor.key, cursor.value as FileSystemDirectoryHandle);
      }
      cursor.continue();
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('Failed to retrieve workspace handles'));
    });
  });
}

/**
 * Physical project directories are immediate, non-dot-prefixed children of the
 * workspace root (blueprint D1). Mirrors the service-side invariant enforced by
 * `WorkspaceFileService._configureProjectRoots`.
 */
function isFlatProjectBasePath(providerBasePath: string): boolean {
  try {
    return (
      providerBasePath !== '' &&
      assertRootedPath(providerBasePath) === providerBasePath &&
      !providerBasePath.includes('/') &&
      !providerBasePath.startsWith('.')
    );
  } catch {
    return false;
  }
}

/** Why a workspace was left out of the route topology. */
export type WorkspaceRootSkip = {
  readonly workspaceId: string;
  readonly reason: 'disconnected' | 'permission';
};

// The configuration snapshot is rebuilt on every route change, so an
// unconditional warn would spam the console with the same line (R13).
const warnedSkippedWorkspaces = new Set<string>();

/** Report a skipped workspace once per session — the skip itself stays silent to callers. */
function reportWorkspaceRootSkip(
  skipped: { workspaceId: string; name?: string; reason: WorkspaceRootSkip['reason'] },
  onSkip?: (skip: WorkspaceRootSkip) => void,
): void {
  const { workspaceId, name, reason } = skipped;
  if (warnedSkippedWorkspaces.has(workspaceId)) {
    return;
  }
  warnedSkippedWorkspaces.add(workspaceId);
  if (reason === 'disconnected') {
    onSkip?.({ workspaceId, reason });
    return;
  }
  console.warn(`[HandleStore] Skipped workspace ${name ?? '(unknown)'} (${workspaceId}): permission-state`);
  onSkip?.({ workspaceId, reason });
}

/** The grant list could not be read; carries the failure as its cause. */
class GrantListUnreadableError extends Error {
  public override readonly name = 'GrantListUnreadableError';
}

/** Which input of the route topology could not be read, so the start went on with Home alone (B5, D1). */
export type ProjectRootConfigurationDegraded = Readonly<{
  input: 'records' | 'grants';
  /** The failure's name (`VersionError`, `DatabaseOpenTimeoutError`, …): never its message, which can hold a path. */
  errorName: string;
}>;

/** The route topology, and the input that could not be read when the start went on without it. */
export type ProjectRootConfigurationRead = Readonly<{
  configuration: ProjectRootConfiguration;
  degraded: ProjectRootConfigurationDegraded | undefined;
}>;

const errorName = (error: unknown): string =>
  error instanceof Error || error instanceof DOMException ? error.name : 'UnknownError';

/**
 * Home's root when the records cannot be read. The desktop's Home is node by build (its data path); the web has no
 * engine to read without the database and guesses none (row S37), so the read rejects there.
 */
const homeRootWithoutRecords = (cause: unknown): StorageRootConfig => {
  if (isDesktopTarget) {
    return { backend: 'node', path: nodeHomeRoot() };
  }
  throw cause;
};

/**
 * The route topology for the file worker, or Home alone when its records or the grant list cannot be read
 * (desktop resilient startup blueprint D1, B5). A degraded start is still a start: Home's files are on disk.
 *
 * @param onRootSkipped - Telemetry sink for workspaces left out of the topology (R13).
 * @returns The configuration and, when it is Home alone for that reason, which input failed.
 * @public
 */
export async function readProjectRootConfigs(
  onRootSkipped?: (skip: WorkspaceRootSkip) => void,
): Promise<ProjectRootConfigurationRead> {
  try {
    return { configuration: await getProjectRootConfigs(onRootSkipped), degraded: undefined };
  } catch (error) {
    const input = error instanceof GrantListUnreadableError ? 'grants' : 'records';
    const cause = error instanceof GrantListUnreadableError ? error.cause : error;
    let home: StorageRootConfig;
    try {
      const backend = await getHomeStorageBackend();
      home = backend === 'node' ? { backend: 'node', path: nodeHomeRoot() } : { backend };
    } catch (homeError) {
      home = homeRootWithoutRecords(homeError);
    }
    return { configuration: { projects: [], roots: [home] }, degraded: { input, errorName: errorName(cause) } };
  }
}

/*
 * Linked-checkout routes for the open project (charter D4, blueprint S27, W2
 * review R4). The registry inside the revision tree is the only writer of
 * checkouts, and it lives in a worker with no access to this store, so the
 * surface that reads its projection hands the rows here. They are held rather
 * than persisted because they are *derived*: `.tau/checkouts/<projectId>/<id>`
 * beside the project, from records the tree already owns. Keeping them here
 * rather than at one call site means every path that re-issues the
 * configuration — a workspace reconnect, a repoint, a route change — keeps the
 * checkout routes mounted instead of dropping them.
 */
let checkoutRoutes: readonly CheckoutRootConfig[] = [];

/**
 * Publish the linked-checkout routes of the project the workbench has open.
 *
 * @param routes - The rows, replacing the previous set; empty removes them.
 * @returns Whether the set changed, so a caller can skip a needless re-issue.
 */
export function setCheckoutRootConfigs(routes: readonly CheckoutRootConfig[]): boolean {
  const key = (rows: readonly CheckoutRootConfig[]): string =>
    rows.map((row) => `${row.projectId}/${row.checkoutId}/${row.providerBasePath}`).join('\u0000');
  if (key(routes) === key(checkoutRoutes)) {
    return false;
  }
  checkoutRoutes = routes;
  return true;
}

/**
 * Resolve the complete cloneable project-route set for the filesystem worker.
 *
 * @param onRootSkipped - Telemetry sink for workspaces left out of the topology (R13).
 */
export async function getProjectRootConfigs(
  onRootSkipped?: (skip: WorkspaceRootSkip) => void,
): Promise<ProjectRootConfiguration> {
  const { configs, handles, workspaces } = await withDb(async (db) => {
    const [configs, handles, workspaces] = await Promise.all([
      readAllWorkingCopies(db),
      readAllHandles(db),
      readAllWorkspaces(db),
    ]);
    return { configs, handles, workspaces };
  });
  // The node host's list is the connection authority: the folders granted in
  // the desktop shell, or the one root the daemon that served this page admits.
  // Keep metadata and project bindings for reconnect, but never scan a
  // disconnected directory at boot.
  let grantList: readonly string[] | undefined;
  const directories = nodeHost()?.directories;
  try {
    grantList = await directories?.list();
  } catch (error) {
    throw new GrantListUnreadableError('The granted folder list could not be read', { cause: error });
  }
  const adopted =
    grantList === undefined ? [] : await adoptGrantedFolders(grantList, directories?.hostDeclared === true);
  const grantedPaths = new Set(grantList);
  const nodeRoots = new Map(
    [...workspaces, ...adopted]
      .filter((workspace) => isNodeWorkspace(workspace))
      .filter((workspace) => grantedPaths.has(workspace.path))
      .map((workspace) => [workspace.path, workspace] as const),
  );
  const entries = await Promise.all(
    workspaces.map(async (workspace) => {
      if (isNodeWorkspace(workspace)) {
        return undefined;
      }
      const handle = handles.get(workspace.workspaceId);
      if (!handle) {
        reportWorkspaceRootSkip({ ...workspace, reason: 'disconnected' }, onRootSkipped);
        return undefined;
      }
      if ((await checkHandlePermission(handle)) !== 'granted') {
        reportWorkspaceRootSkip({ ...workspace, reason: 'permission' }, onRootSkipped);
        return undefined;
      }
      return { workspace, handle };
    }),
  );
  const connected = new Map(
    entries
      .filter((entry): entry is WorkspaceEntry => entry !== undefined)
      .map((entry) => [entry.workspace.workspaceId, entry] as const),
  );
  const homeBackend = await getHomeStorageBackend();
  const homeRoot: StorageRootConfig =
    homeBackend === 'node' ? { backend: 'node', path: nodeHomeRoot() } : { backend: homeBackend };
  const homeNodePath = homeRoot.backend === 'node' ? homeRoot.path : undefined;
  const projects: ProjectRootConfig[] = configs
    .filter((config) => config.backend !== 'webaccess' || connected.has(config.workspaceId))
    // A node row naming a root no longer registered is unreachable, exactly as a
    // webaccess row whose workspace is gone: publishing it would route a project
    // at a directory nothing scans.
    .filter(
      (config) =>
        config.backend !== 'node' ||
        config.path === undefined ||
        config.path === homeNodePath ||
        nodeRoots.has(config.path),
    )
    .map((row): ProjectRootConfig => {
      /* Each route is addressed by its row's key and verified against the project id the row holds (project identity
       * blueprint, Route resolution): `/projects/<workingCopyId>`, whatever shape the key has (OQ3). */
      const location = locationFields(row);
      const located = location.backend === 'node' ? { ...location, path: location.path ?? nodeHomeRoot() } : location;
      const root: ProjectRootConfig = { ...located, routeId: row.workingCopyId, projectId: row.projectId };
      return root;
    });
  // Nothing stops the dialog from picking `userData/home` itself; both roots
  // would carry the same storage-root key, so Home wins and the duplicate goes.
  const roots: StorageRootConfig[] = [
    homeRoot,
    ...[...nodeRoots.keys()]
      .filter((path) => path !== homeNodePath)
      .map((path): StorageRootConfig => ({ backend: 'node', path })),
    ...[...connected.values()].map(
      ({ workspace, handle }): StorageRootConfig => ({
        backend: 'webaccess',
        directoryHandle: handle,
        workspaceId: workspace.workspaceId,
      }),
    ),
  ];
  /* A checkout of a project this configuration no longer routes has nothing to
   * ride: its route would resolve against a storage root that is gone. */
  const routed = new Set<string>(projects.map((config) => config.routeId));
  /* By the route it rides: a checkout belongs to one working copy, and another copy of its project has its own (OQ6). */
  const checkouts = checkoutRoutes.filter((config) => routed.has(config.routeId));
  return { projects, roots, ...(checkouts.length === 0 ? {} : { checkouts }) };
}

function isProjectFileSystemConfig(value: unknown): value is ProjectFileSystemConfig {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const config = value as Record<string, unknown>;
  if (
    typeof config['projectId'] !== 'string' ||
    typeof config['providerBasePath'] !== 'string' ||
    !isFlatProjectBasePath(config['providerBasePath'])
  ) {
    return false;
  }
  if (config['backend'] === 'node') {
    return config['path'] === undefined || typeof config['path'] === 'string';
  }
  return config['backend'] === 'indexeddb' || config['backend'] === 'opfs'
    ? true
    : config['backend'] === 'memory'
      ? typeof config['storageRootKey'] === 'string'
      : config['backend'] === 'webaccess' && typeof config['workspaceId'] === 'string';
}

/** List every webaccess project bound to the given workspace. */
export async function listProjectsForWorkspace(workspaceId: string): Promise<ProjectFileSystemConfig[]> {
  const all = await getAllProjectFileSystemConfigs();
  return all.filter((c) => c.backend === 'webaccess' && c.workspaceId === workspaceId);
}

// ============ Internal helpers ============

/** Single row, through the same backfilling read so slug allocation sees its siblings. */
async function readWorkspace(db: IDBDatabase, workspaceId: string): Promise<Workspace | undefined> {
  const rows = await readAllWorkspaces(db);
  return rows.find((workspace) => workspace.workspaceId === workspaceId);
}

async function putWorkspace(db: IDBDatabase, workspace: Workspace): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(workspacesStoreName, 'readwrite');
    const request = tx.objectStore(workspacesStoreName).put(workspace);
    request.addEventListener('success', () => {
      resolve();
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('Failed to write workspace'));
    });
  });
}
