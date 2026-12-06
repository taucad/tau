import { migratedWorkingCopyId, projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { Project, ProjectManifest, ProjectManifestParseIssue } from '@taucad/types';
import type { ProjectLocator } from '@taucad/filesystem';
import type { ProjectSlugs } from '@taucad/files-ui/utils/project-url.utils';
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
};

/**
 * The list row of a library entry. Every row today is keyed by its project id, the migrated key (blueprint OQ3), so
 * routes, locks and device state keep their keys until the working-copies store mints its own.
 *
 * @param entry - A discovered project with its library state.
 * @returns The row.
 */
export const projectLibraryEntryToListItem = (entry: ProjectLibraryEntry): ProjectListItem => {
  const { projectId } = entry;
  return {
    ...entry.manifest,
    /* The row's key is its library row's (project identity W5): the copy's own key, which W7 mints for a new row. */
    id: entry.library.workingCopyId,
    projectId,
    lastActivityAt: entry.library.lastActivityAt,
    ...(entry.library.deletedAt === undefined ? {} : { deletedAt: entry.library.deletedAt }),
    locator: entry.locator,
    ...(entry.slugs === undefined ? {} : { slugs: entry.slugs }),
    ...(entry.workspaceName === undefined ? {} : { workspaceName: entry.workspaceName }),
    ...(entry.issue === undefined ? {} : { manifestIssue: entry.issue }),
    ...(entry.modifiedAt === undefined ? {} : { modifiedAt: entry.modifiedAt }),
  };
};

/**
 * The route keys of a route row, which is keyed by its project id (project identity blueprint W2): the route is that
 * id's migrated key until the working-copies store mints its own (W7), and its directory is verified against the id.
 *
 * @param projectId - The row's project id.
 * @returns The route id and the project id, each as its kind.
 * @throws {z.ZodError} When the id is not a project id, which the bridge would refuse as well.
 *
 * W5/W7 obligation: callers pass the slot that holds a row's key and its project id at once, which is right only while
 * every row's key is its project id's migrated key. Once keys are minted, a route's keys come from its row. The app's
 * string-keyed callers (its project route, its chat sessions) name a chat's working copy through it until W5 keys them.
 */
export const routeKeysOf = (projectId: string): Readonly<{ routeId: WorkingCopyId; projectId: ProjectId }> => {
  const parsed = projectIdSchema.parse(projectId);
  return { routeId: migratedWorkingCopyId(parsed), projectId: parsed };
};

/**
 * The working copy a project route's string key names, as the chat surfaces take it: {@link routeKeysOf}'s keys under
 * the chat store's names, with the same W5/W7 obligation.
 *
 * @param projectId - The route's key, which is still its project id.
 * @returns The working copy's key and the project it holds.
 * @throws {z.ZodError} When the key is not a project id.
 */
export const routeChatWorkingCopy = (projectId: string): ChatWorkingCopy => {
  const keys = routeKeysOf(projectId);
  return { workingCopyId: keys.routeId, projectId: keys.projectId };
};

/**
 * The working copy a chat surface names: a listed row's keys, or a project route's string key, which
 * {@link routeChatWorkingCopy} parses only when a chat call is made (W5 keys the route by working copy).
 *
 * @param copy - The row's keys, or the route's key.
 * @returns The working copy's key and the project it holds.
 */
export const chatWorkingCopyOf = (copy: string | ChatWorkingCopy): ChatWorkingCopy =>
  typeof copy === 'string' ? routeChatWorkingCopy(copy) : copy;

/**
 * The key a working copy's chat queries are listed under, which the library invalidates by the copy's key.
 *
 * @param copy - The row's keys, or the route's key.
 * @returns The copy's key as the query key names it.
 */
export const chatQueryKeyOf = (copy: string | ChatWorkingCopy): string =>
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
