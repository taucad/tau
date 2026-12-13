/**
 * One working copy's device row (project identity blueprint, Data model): the `workingCopies` store's row, how it is
 * read back, and the keys of the rows this realm has read.
 *
 * A project id names a project; a directory that carries one is a working copy of it, and the device names each copy by
 * a row keyed by a `workingCopyId` it assigns and never writes into the directory. The row holds where the directory is
 * and what is safe to lose (key review): its locator, the project id last read there, how the row came to be, and the
 * byte-copy evidence registration compares (OQ20).
 *
 * @module
 */
import { Topic } from '@taucad/events';
import { projectIdSchema, workingCopyIdSchema, workingCopyKeysSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { ProjectFileSystemConfig } from '#filesystem/handle-store.js';

/**
 * How a row came to be: carried over from the `configs` store by the upgrade (`migrated`), written by a create or a
 * duplicate on this device (`created`), by an open of a cloud project (`cloned`), or registered by a discovery pass for a
 * directory no row named (`discovered`).
 *
 * @public
 */
export type WorkingCopyOrigin = 'migrated' | 'created' | 'cloned' | 'discovered';

const origins: readonly string[] = ['migrated', 'created', 'cloned', 'discovered'] satisfies WorkingCopyOrigin[];

/** A copy's own record devices, current and retired, as its last open here reported them (OQ20). @public */
export type OwnRecordDevices = Readonly<{ current: readonly string[]; retired: readonly string[] }>;

/**
 * A detected byte copy awaiting the step OQ1 rules, with the record devices current at detection: the first-open step
 * runs only while one of them is still current, or both sets are empty (OQ20). From its first open the hold record in
 * the copy's own `.git` is the authority, and this is a cache.
 *
 * @public
 */
export type CloudHeld = Readonly<{
  devices: readonly string[];
  /**
   * The stored hold could not be read: it still holds, and its first-open step is owed whatever devices are current
   * (W7 review), rather than read as an empty device list.
   */
  unreadable?: true;
}>;

/**
 * **Make a separate project** under way on a row (W9, OQ22): the project the copy becomes and, for a migrated row whose
 * key is the project id it leaves, the minted key it moves to. Written before the directory's identity names the new
 * project, so a discovery pass in between finds the row holding its copy (either id) and keeps it with its device state;
 * the step that moves the row to the new project removes it. A row that still carries it after a crash is finished by
 * the library's next start.
 *
 * @public
 */
export type SeparatingTo = Readonly<{ projectId: ProjectId; workingCopyId?: WorkingCopyId }>;

/**
 * The person's choice for a held copy, recorded once for a whole copied folder (W9, OQ1 option B): `keep` is **Keep in
 * sync**, `separate` is **Make a separate project**. Each copy applies it at its next open, under its own revision
 * lock, and only while it is held; the choice is cleared once applied, or when an open finds the copy no longer held.
 *
 * @public
 */
export type HeldChoice = 'keep' | 'separate';

/**
 * One row of `fs-handles.workingCopies`: the locator fields of a route row, the copy's two keys and what the device
 * knows about it. A row read ignores fields it does not know and never rejects a row for having them, so a later
 * optional field (fast-path FW7's identity head) needs no store version.
 *
 * @public
 */
export type WorkingCopyRow = ProjectFileSystemConfig & {
  /** The store's key: minted for every row after the upgrade, the project id only on a `migrated` row (OQ3). */
  readonly workingCopyId: WorkingCopyId;
  /** The identity last read at this locator. Indexed, not unique: a project may have any number of copies. */
  readonly projectId: ProjectId;
  readonly origin: WorkingCopyOrigin;
  /** The copy's own record devices, stored at every open so a sibling whose folder is away can still be compared. */
  readonly recordDevices?: OwnRecordDevices;
  /** Whether the copy's own git config names a cloud repository (OQ7). */
  readonly cloudRemote?: boolean;
  /** Its last session ended with changes the cloud had not taken (OQ5). */
  readonly unsyncedAtClose?: boolean;
  readonly cloudHeld?: CloudHeld;
  /** **Make a separate project** is under way: the project the copy becomes, and a migrated row's next key (W9). */
  readonly separating?: SeparatingTo;
  /**
   * A separation whose mark was cleared after it wrote is being undone (W10 review): the separation it undoes. Recorded
   * before the first reverse write and dropped once the directory's identity, its chats and its library state name the
   * row's project again, so a start resumes an undo a crash or a failed write cut short, as an undo.
   */
  readonly rollingBack?: SeparatingTo;
  /** The person's choice for this held copy, made once for its folder and applied at its next open (W9). */
  readonly heldChoice?: HeldChoice;
  /**
   * How many holds on this copy ended here (**Keep in sync**, a separation, an open that found it not held): the token
   * a folder's choice is offered with and checked against when recorded, so a choice made for a hold that ended since
   * is never recorded for a later one (W9 review). Absent is none.
   */
  readonly holdsEnded?: number;
};

/**
 * A row's hold token after one more of its holds ended (see {@link WorkingCopyRow.holdsEnded}).
 *
 * @param stored - The stored row.
 * @returns The token to store.
 * @public
 */
export const nextHoldsEnded = (stored: Readonly<Record<string, unknown>>): number => {
  const { holdsEnded } = stored;
  return (typeof holdsEnded === 'number' && Number.isSafeInteger(holdsEnded) && holdsEnded > 0 ? holdsEnded : 0) + 1;
};

/**
 * The durable spelling of a row's directory, which the store's unique `locator` index is built over: its backend, the
 * root its backend names (the workspace, the node path, a memory root) and the directory under it. Two rows never name
 * one directory (I2, I10). Home's node rows name no path (it is ambient), so their root part is empty.
 *
 * @param location - The row's locator fields.
 * @returns The index key.
 * @public
 */
export const workingCopyLocatorKey = (location: ProjectFileSystemConfig): string => {
  const root =
    location.backend === 'webaccess'
      ? location.workspaceId
      : location.backend === 'node'
        ? (location.path ?? '')
        : location.backend === 'memory'
          ? location.storageRootKey
          : '';
  return `${location.backend}\u0000${root}\u0000${location.providerBasePath}`;
};

/**
 * The folder a row's directory is in, as the once-per-folder choice names it (W9): a connected workspace by its id, or
 * a picked desktop folder by its path.
 *
 * @param location - The row's locator fields.
 * @returns The folder's key; `undefined` for Home and the browser's own stores.
 * @public
 */
export const copiedFolderKey = (location: ProjectFileSystemConfig): string | undefined => {
  if (location.backend === 'webaccess') {
    return `webaccess\u0000${location.workspaceId}`;
  }
  return location.backend === 'node' && location.path !== undefined ? `node\u0000${location.path}` : undefined;
};

/**
 * Where a copy is, as a person reads it: its folder's name and its directory, such as `Drive/twin-shaft`. A browser
 * folder is named by its workspace, a desktop folder by the last part of its path, and Home by `Home`.
 *
 * @param location - The row's locator fields.
 * @param workspaceName - The name of a browser folder's workspace, when it can be read.
 * @returns The place.
 * @public
 */
export const workingCopyPlace = (location: ProjectFileSystemConfig, workspaceName?: string): string => {
  const directory = location.providerBasePath.split('/').findLast(Boolean) ?? location.providerBasePath;
  const folder =
    location.backend === 'webaccess'
      ? workspaceName
      : location.backend === 'node'
        ? (location.path?.split(/[/\\]/u).findLast(Boolean) ?? 'Home')
        : 'Home';
  return folder === undefined ? directory : `${folder}/${directory}`;
};

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const ownRecordDevicesOf = (value: unknown): OwnRecordDevices | undefined => {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const current: unknown = Reflect.get(value, 'current');
  const retired: unknown = Reflect.get(value, 'retired');
  return isStringArray(current) && isStringArray(retired) ? { current, retired } : undefined;
};

/**
 * A stored hold. One this build cannot read is still a hold, marked `unreadable` with no devices: reading it as none
 * would let the copy join the cloud, which a wrong hold costs one click to undo and a wrong join cannot (OQ1), and
 * reading it as an empty device list would owe its step only while no device is current (W7 review).
 */
const cloudHeldOf = (value: unknown): CloudHeld | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const devices: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, 'devices') : undefined;
  const unreadable =
    !isStringArray(devices) ||
    (typeof value === 'object' && value !== null && Reflect.get(value, 'unreadable') === true);
  return { devices: isStringArray(devices) ? devices : [], ...(unreadable ? { unreadable: true } : {}) };
};

/* A separation under way, read back only when both its keys read as theirs: one that does not is no separation. */
const separatingOf = (value: unknown): SeparatingTo | undefined => {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const projectId = projectIdSchema.safeParse(Reflect.get(value, 'projectId'));
  const successor: unknown = Reflect.get(value, 'workingCopyId');
  const workingCopyId = successor === undefined ? undefined : workingCopyIdSchema.safeParse(successor);
  if (!projectId.success || workingCopyId?.success === false) {
    return undefined;
  }
  return {
    projectId: projectId.data,
    ...(workingCopyId?.data === undefined ? {} : { workingCopyId: workingCopyId.data }),
  };
};

/**
 * The fields of a stored row past its locator, read back: its two keys together (`workingCopyKeysSchema`, I15), its
 * origin, and the optional facts, each kept only when it reads as its type. A key shaped like a project id is accepted
 * only on a `migrated` row (OQ3): every row added after the upgrade has a minted key. Unknown fields are ignored.
 *
 * @param value - The stored value, whose locator fields the caller has checked.
 * @returns The fields.
 * @throws {TypeError | z.ZodError} When the keys or the origin do not read; the store skips such a row.
 * @public
 */
export const workingCopyRowFields = (
  value: Readonly<Record<string, unknown>>,
): Omit<WorkingCopyRow, keyof ProjectFileSystemConfig> & { readonly projectId: ProjectId } => {
  const { origin } = value;
  if (typeof origin !== 'string' || !origins.includes(origin)) {
    throw new TypeError('A working-copy row names no origin it could have.');
  }
  const keys = workingCopyKeysSchema.parse({ workingCopyId: value['workingCopyId'], projectId: value['projectId'] });
  if (origin !== 'migrated' && (keys.workingCopyId as string) === keys.projectId) {
    throw new TypeError('Only a migrated working-copy row is keyed by its project id (OQ3).');
  }
  const recordDevices = ownRecordDevicesOf(value['recordDevices']);
  const cloudHeld = cloudHeldOf(value['cloudHeld']);
  const separating = separatingOf(value['separating']);
  const rollingBack = separatingOf(value['rollingBack']);
  const { heldChoice, holdsEnded } = value;
  return {
    workingCopyId: keys.workingCopyId,
    projectId: keys.projectId,
    origin: origin as WorkingCopyOrigin,
    ...(recordDevices === undefined ? {} : { recordDevices }),
    ...(typeof value['cloudRemote'] === 'boolean' ? { cloudRemote: value['cloudRemote'] } : {}),
    ...(typeof value['unsyncedAtClose'] === 'boolean' ? { unsyncedAtClose: value['unsyncedAtClose'] } : {}),
    ...(cloudHeld === undefined ? {} : { cloudHeld }),
    ...(separating === undefined ? {} : { separating }),
    ...(rollingBack === undefined ? {} : { rollingBack }),
    ...(heldChoice === 'keep' || heldChoice === 'separate' ? { heldChoice } : {}),
    ...(typeof holdsEnded === 'number' && Number.isSafeInteger(holdsEnded) && holdsEnded > 0 ? { holdsEnded } : {}),
  };
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* The keys of the rows this realm has read. */

/** A working copy's keys, as a route names them: the row's key and the project its directory holds. @public */
export type WorkingCopyKeys = Readonly<{ workingCopyId: WorkingCopyId; projectId: ProjectId; cloudHeld?: CloudHeld }>;

const knownCopies = new Map<string, WorkingCopyKeys>();

/* Who re-reads when the remembered rows change: a hook that resolved a route key before its row was read. */
const workingCopiesTopic = new Topic<void>({ name: 'working-copies' });

const notifyWorkingCopies = (): void => {
  workingCopiesTopic.emit();
};

/**
 * Be told when the rows this realm remembers change, so a surface that resolved a route key with
 * {@link cloudProjectOf} before its row was read resolves it again.
 *
 * @param listener - Called after each remember or forget.
 * @returns Unsubscribe.
 * @public
 */
export const subscribeWorkingCopies = (listener: () => void): (() => void) => workingCopiesTopic.subscribe(listener);

/**
 * Remember the keys of rows this realm read or wrote, so a surface that holds only a route's key (the app's project
 * route, its chat sessions) can name the project the copy holds without a store read. With `complete`, the rows are
 * every row the store holds and replace what was remembered.
 *
 * @param rows - The rows.
 * @param complete - Whether these are all of the store's rows.
 * @public
 */
export const rememberWorkingCopies = (rows: Iterable<WorkingCopyRow>, complete = false): void => {
  if (complete) {
    knownCopies.clear();
  }
  for (const { workingCopyId, projectId, cloudHeld } of rows) {
    knownCopies.set(workingCopyId, { workingCopyId, projectId, ...(cloudHeld === undefined ? {} : { cloudHeld }) });
  }
  notifyWorkingCopies();
};

/**
 * Forget rows this realm deleted.
 *
 * @param workingCopyIds - Their keys.
 * @public
 */
export const forgetWorkingCopies = (workingCopyIds: Iterable<string>): void => {
  for (const key of workingCopyIds) {
    knownCopies.delete(key);
  }
  notifyWorkingCopies();
};

/**
 * The keys of a row this realm has read, by the row's key.
 *
 * @param routeKey - A route's key.
 * @returns The row's keys, or `undefined` when no row read here has that key.
 * @public
 */
export const knownWorkingCopy = (routeKey: string): WorkingCopyKeys | undefined => knownCopies.get(routeKey);

/**
 * The cloud project a route's key names (route-key cloud identity D2): the one way a route key becomes a `ProjectId`.
 *
 * - A row this realm has read names its project.
 * - Else a key that `workingCopyKeysSchema` reads as a migrated row's own key is its own project id.
 * - Else nothing is known: a minted `wc_` key whose row is not read yet names no project, and is never sent to the
 *   cloud in place of one. A surface that asked re-reads when {@link subscribeWorkingCopies} tells it rows arrived.
 *
 * @param routeKey - A route's key.
 * @returns The project, or `undefined` while it is not known.
 * @public
 */
export const cloudProjectOf = (routeKey: string): ProjectId | undefined => {
  const known = knownCopies.get(routeKey);
  if (known !== undefined) {
    return known.projectId;
  }
  const migrated = workingCopyKeysSchema.safeParse({ workingCopyId: routeKey, projectId: routeKey });
  return migrated.success ? migrated.data.projectId : undefined;
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* What an open established, told from the worker that ran it to the page that keeps the rows. */

/** The message a file-manager worker posts once a working copy's opening step settled (OQ20). @public */
export const workingCopyOpenedMessageType = 'workingCopyOpened';

/**
 * That message's body: the copy's route key, its own record devices after the open and whether the open found it held
 * (absent from an older worker, which says nothing about it). @public
 */
export type WorkingCopyOpenedMessage = Readonly<{
  type: typeof workingCopyOpenedMessageType;
  key: string;
  recordDevices: OwnRecordDevices;
  held?: boolean;
}>;

/**
 * Read a worker message as a {@link WorkingCopyOpenedMessage}.
 *
 * @param data - The message's data.
 * @returns The message, or `undefined` for any other message or one whose devices do not read.
 * @public
 */
export const readWorkingCopyOpenedMessage = (data: unknown): WorkingCopyOpenedMessage | undefined => {
  if (typeof data !== 'object' || data === null || Reflect.get(data, 'type') !== workingCopyOpenedMessageType) {
    return undefined;
  }
  const key: unknown = Reflect.get(data, 'key');
  const recordDevices = ownRecordDevicesOf(Reflect.get(data, 'recordDevices'));
  const held: unknown = Reflect.get(data, 'held');
  return typeof key === 'string' && recordDevices !== undefined
    ? {
        type: workingCopyOpenedMessageType,
        key,
        recordDevices,
        ...(typeof held === 'boolean' ? { held } : {}),
      }
    : undefined;
};
