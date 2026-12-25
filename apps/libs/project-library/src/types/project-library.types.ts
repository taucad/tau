import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { Project, ProjectManifest, ProjectManifestParseIssue } from '@taucad/types';
import type { ProjectLocator } from '@taucad/filesystem';
import type { ProjectSlugs } from '@taucad/files-ui/utils/project-url.utils';
import { knownWorkingCopy } from '@taucad/files-ui/filesystem/working-copy-row';
import type { ChatWorkingCopy } from '#types/chat-storage.types.js';

/**
 * Where a working copy's directory was last seen: its storage root and the directory under it (project identity
 * blueprint OQ21). A pass records it, so a copy whose device row is lost can take its key back from the library row with
 * the same project id and place.
 */
export type ProjectLibraryStateLocator = Readonly<{ storageRootKey: string; relativeDirectory: string }>;

/** One working copy's place, as a pass records it on the copy's library row (OQ21). */
export type ProjectLibraryLocatorUpdate = Readonly<{
  workingCopyId: WorkingCopyId;
  locator: ProjectLibraryStateLocator;
}>;

/**
 * Local library state that cannot be reconstructed from portable project files: one row per working copy (project
 * identity blueprint, audit row 14), keyed by the copy's key and carrying the project it holds and where it was last
 * seen (OQ21). A row is read back through `workingCopyKeysSchema`, so a key shaped like a project id is only ever that
 * row's own project id (I15).
 */
export type ProjectLibraryState = {
  readonly workingCopyId: WorkingCopyId;
  readonly projectId: ProjectId;
  /** Absent until a pass has seen the copy: until then a migrated row is matched by its key, its project id. */
  readonly locator?: ProjectLibraryStateLocator;
  readonly lastActivityAt: number;
  readonly deletedAt?: number;
  /** Device-local permission to share GeoSpec candidate facts; absent means off. */
  readonly syncGeoSpecCandidates?: boolean;
};

/**
 * A discovered project enriched with local library state, its observed locator,
 * and the slugs its canonical `/w/…` URL is built from (blueprint L1). `slugs`
 * is absent only when the owning workspace row has vanished mid-listing.
 */
export type ProjectLibraryEntry = {
  /* Branded at the identity read, where discovery parses the directory's identity record (project identity W2). */
  readonly projectId: ProjectId;
  readonly manifest: ProjectManifest;
  readonly library: ProjectLibraryState;
  readonly locator: ProjectLocator;
  readonly slugs?: ProjectSlugs;
  readonly workspaceName?: string;
  /** Why `tau.json` is degraded: the project opens from `manifest`, its normalized view, until Repair. */
  readonly issue?: ProjectManifestParseIssue;
  /** When this directory's `tau.json` last changed; discovery reads it only while another directory holds the id. */
  readonly modifiedAt?: number;
  /** Whether this copy's own git config names a cloud repository, as its row stores it; absent while unknown (OQ7). */
  readonly cloudRemote?: boolean;
};

/**
 * Flat presentation projection used by local library and recents components. A row is one working copy: `id` is its
 * device-local key and `projectId` the project it holds (project identity blueprint, OQ2). Use `id` for what belongs to
 * this copy (its route, its device state, its slot in a list) and `projectId` for what belongs to the project (the
 * cloud, a chat record's resource).
 */
export type ProjectListItem = Omit<Project, 'id'> & {
  readonly id: WorkingCopyId;
  readonly projectId: ProjectId;
  readonly lastActivityAt: number;
  readonly deletedAt?: number;
  readonly locator: ProjectLocator;
  readonly slugs?: ProjectSlugs;
  readonly workspaceName?: string;
  /** Why `tau.json` is degraded, when it is. */
  readonly manifestIssue?: ProjectManifestParseIssue;
  /** When this directory's `tau.json` last changed, when discovery read it (another directory holds the id). */
  readonly modifiedAt?: number;
  /** Whether this copy's own git config names a cloud repository; absent while the device has not read it (OQ7). */
  readonly cloudRemote?: boolean;
};

/**
 * The list row of a library entry, keyed by its working copy: a migrated row by its project id, every newer row by the
 * key the working-copies store minted for it (blueprint OQ3).
 *
 * @param entry - A discovered project with its library state.
 * @returns The row.
 */
export const projectLibraryEntryToListItem = (entry: ProjectLibraryEntry): ProjectListItem => {
  const { projectId } = entry;
  return {
    ...entry.manifest,
    /* The row's key is its library row's (project identity W5): the copy's own key, minted for a new row (W7). */
    id: entry.library.workingCopyId,
    projectId,
    lastActivityAt: entry.library.lastActivityAt,
    ...(entry.library.deletedAt === undefined ? {} : { deletedAt: entry.library.deletedAt }),
    locator: entry.locator,
    ...(entry.slugs === undefined ? {} : { slugs: entry.slugs }),
    ...(entry.workspaceName === undefined ? {} : { workspaceName: entry.workspaceName }),
    ...(entry.issue === undefined ? {} : { manifestIssue: entry.issue }),
    ...(entry.modifiedAt === undefined ? {} : { modifiedAt: entry.modifiedAt }),
    ...(entry.cloudRemote === undefined ? {} : { cloudRemote: entry.cloudRemote }),
  };
};

/**
 * A route's key that names no working copy this realm can resolve: a minted key whose row this realm has not read or
 * that is gone, or a string that is neither key shape. A surface treats it as a copy that is missing here, never as a
 * project id it could guess (project identity W7).
 *
 * @public
 */
export class UnknownWorkingCopyError extends Error {
  public override readonly name = 'UnknownWorkingCopyError';

  /** The key no working copy here has. */
  public readonly routeKey: string;

  public constructor(routeKey: string) {
    super('No working copy on this device has this key.');
    this.routeKey = routeKey;
  }
}

/**
 * Whether a failure is {@link UnknownWorkingCopyError}.
 *
 * @param error - The failure.
 * @returns `true` for an unknown working copy.
 * @public
 */
export const isUnknownWorkingCopy = (error: unknown): error is UnknownWorkingCopyError =>
  error instanceof UnknownWorkingCopyError;

/**
 * {@link routeIdOf} without the throw, for a key read back from where routes were filed (a record's keys come back as
 * strings): a hot path, such as a state machine's action or a render, drops a key that is neither shape.
 *
 * @param routeKey - A route's key.
 * @returns The working copy's key, or `undefined` when the key is neither shape.
 * @public
 */
export const routeIdOrUndefined = (routeKey: string): WorkingCopyId | undefined => {
  const minted = workingCopyIdSchema.safeParse(routeKey);
  if (minted.success) {
    return minted.data;
  }
  const migrated = projectIdSchema.safeParse(routeKey);
  return migrated.success ? migratedWorkingCopyId(migrated.data) : undefined;
};

/**
 * The working-copy key a route's key is, with no store read: a minted key is its own row's key, and a project id is
 * its migrated row's (OQ3). A surface that keeps device state by the copy's key needs nothing else.
 *
 * @param routeKey - A route's key.
 * @returns The working copy's key.
 * @throws {UnknownWorkingCopyError} When the key is neither shape.
 * @public
 */
export const routeIdOf = (routeKey: string): WorkingCopyId => {
  const routeId = routeIdOrUndefined(routeKey);
  if (routeId === undefined) {
    throw new UnknownWorkingCopyError(routeKey);
  }
  return routeId;
};

/**
 * The keys a route's key names (project identity blueprint W7): the row this realm read with that key, whose project id
 * is the one its directory is verified against. A key no row read here holds is read as a project id, which names that
 * id's migrated row (OQ13); a minted key whose row this realm has not read is unknown, so no surface acts on a project
 * id it guessed.
 *
 * @param routeKey - A route's key: a row's working-copy key, or a migrated row's project id.
 * @returns The route id and the project id, each as its kind.
 * @throws {UnknownWorkingCopyError} When the key is neither a known row's key nor a project id.
 */
export const routeKeysOf = (routeKey: string): Readonly<{ routeId: WorkingCopyId; projectId: ProjectId }> => {
  const known = knownWorkingCopy(routeKey);
  if (known !== undefined) {
    return { routeId: known.workingCopyId, projectId: known.projectId };
  }
  const parsed = projectIdSchema.safeParse(routeKey);
  if (!parsed.success) {
    throw new UnknownWorkingCopyError(routeKey);
  }
  return { routeId: migratedWorkingCopyId(parsed.data), projectId: parsed.data };
};

/**
 * The working copy a project route's string key names, as the chat surfaces take it: {@link routeKeysOf}'s keys under
 * the chat store's names.
 *
 * @param routeKey - The route's key.
 * @returns The working copy's key and the project it holds.
 * @throws {UnknownWorkingCopyError} When the key is neither a known row's key nor a project id.
 */
export const routeChatWorkingCopy = (routeKey: string): ChatWorkingCopy => {
  const keys = routeKeysOf(routeKey);
  return { workingCopyId: keys.routeId, projectId: keys.projectId };
};

/**
 * The working copy a chat surface names: a listed row's keys, or a project route's string key, which
 * {@link routeChatWorkingCopy} parses only when a chat call is made (W5 keys the route by working copy).
 *
 * @param copy - The row's keys, or the route's key.
 * @returns The working copy's key and the project it holds.
 */
export const chatWorkingCopyOf = (copy: WorkingCopyId | ChatWorkingCopy): ChatWorkingCopy =>
  typeof copy === 'string' ? routeChatWorkingCopy(copy) : copy;

/**
 * The key a working copy's chat queries are listed under, which the library invalidates by the copy's key.
 *
 * @param copy - The row's keys, or the route's key.
 * @returns The copy's key as the query key names it.
 */
export const chatQueryKeyOf = (copy: WorkingCopyId | ChatWorkingCopy): WorkingCopyId =>
  typeof copy === 'string' ? copy : copy.workingCopyId;

/*
 * A project's lifecycle (W30): three axes, each answered by one owner and never inferred from another. A trashed
 * project is still on this device; a project with no cloud copy is not a network fault; storage that was revoked is
 * not a missing project.
 */

/** This device's copy: listed (`live`), in the Trash (`trashed`), or no longer held (`gone`). */
export type ProjectLocalState = 'live' | 'trashed' | 'gone';

/**
 * Tau Cloud's copy, as its last answer said: it has one (`present`), it said it has none or deleted it (`absent`),
 * nothing has answered yet (`unknown`), or the request failed (`unreachable`). Only `unreachable` is a network fault.
 */
export type ProjectCloudState = 'present' | 'absent' | 'unknown' | 'unreachable';

/** The storage that holds this device's copy: readable (`connected`), its access withdrawn (`revoked`), or not reachable now (`unavailable`). */
export type ProjectStorageState = 'connected' | 'revoked' | 'unavailable';

/** One project's lifecycle on every axis. */
export type ProjectLifecycle = Readonly<{
  local: ProjectLocalState;
  cloud: ProjectCloudState;
  storage: ProjectStorageState;
}>;

/** Which local projects a listing shows: the live ones, the Trash, or both. */
export type ProjectScope = 'live' | 'trash' | 'all';

/**
 * The local state of a listed project.
 *
 * @param project - A row of the local listing.
 * @returns `trashed` when it carries a deletion time, else `live`.
 */
export const projectLocalStateOf = (project: Pick<ProjectListItem, 'deletedAt'>): Exclude<ProjectLocalState, 'gone'> =>
  project.deletedAt === undefined ? 'live' : 'trashed';

/**
 * Whether a listed project belongs to a scope.
 *
 * @param project - A row of the local listing.
 * @param scope - The listing's scope.
 * @returns `true` when the scope shows it.
 */
export const isInProjectScope = (project: Pick<ProjectListItem, 'deletedAt'>, scope: ProjectScope): boolean => {
  if (scope === 'all') {
    return true;
  }
  return projectLocalStateOf(project) === (scope === 'trash' ? 'trashed' : 'live');
};
