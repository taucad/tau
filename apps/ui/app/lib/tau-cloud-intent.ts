/**
 * What this device still owes each project's Tau Cloud backup, and the cloud deletions it knows of (D19, D20), kept out
 * of the hook modules so the runtime can read and write them (A4b). `use-cloud-projects.ts` keeps the hooks over them.
 */
import { z } from 'zod';
import { Topic } from '@taucad/events';
import { getRevisionSessionUser } from '@taucad/revisions-ui/lib/revision-actor';
import { migratedWorkingCopyId, projectIdSchema } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import { cloudProjectOf, knownWorkingCopy } from '@taucad/files-ui/filesystem/working-copy-row';
import { routeIdOrUndefined } from '@taucad/project-library/types/project-library.types';

export const deletionReceiptSchema = z.discriminatedUnion('state', [
  z.object({ id: projectIdSchema, name: z.string(), state: z.enum(['checking', 'deleting']) }),
  z.object({ id: projectIdSchema, state: z.literal('deleted') }),
]);
/** A cloud deletion this account started on this device. @public */
export type DeletionReceipt = z.infer<typeof deletionReceiptSchema>;
/** The storage key prefix of an account's deletion receipts. @public */
export const deletionStoragePrefix = 'tau:cloud-project-deletions:';
/**
 * The deletion receipts an account holds on this device.
 *
 * @public
 */
export const readDeletionReceipts = (account: string | undefined): DeletionReceipt[] => {
  if (account === undefined) {
    return [];
  }
  try {
    return deletionReceiptSchema
      .array()
      .parse(JSON.parse(localStorage.getItem(`${deletionStoragePrefix}${account}`) ?? '[]'));
  } catch {
    return [];
  }
};
/** Known intent fences stale cards and default/open connection gestures. A receipt names a project, never a copy. @public */
export const getCloudDeletionState = (projectId: ProjectId): DeletionReceipt['state'] | undefined =>
  readDeletionReceipts(getRevisionSessionUser()?.id).find((entry) => entry.id === projectId)?.state;

/**
 * What this device still owes one project's Tau Cloud backup (D19, D20).
 *
 * - `default`: a project born with no remote, whose person has not yet been told
 *   it backs up (D19).
 * - `noticed`: told, with the opt-out beside it (DESIGN: opt-out before
 *   commitment); the only state a default connection is made from.
 * - `connected`: backed up by default; *Where you are* keeps its line and opt-out.
 * - `open`: brought to this device on sign-in (D20); its first open connects Tau
 *   Cloud and pulls, exactly what *Open* does for a cloud-only row. Kept until
 *   the authored checkout and project manifest are ready.
 *
 * Per device and per working copy, like `githubProjectBinding`: whether a project is
 * backed up is recorded in its own git config once it is, and this is only what
 * happens before then.
 *
 * @public
 */
export type TauCloudIntent = 'default' | 'noticed' | 'connected' | 'open';

const intentKeyPrefix = 'tau:tau-cloud-intent:';
const intentKey = (routeKey: string): string => `${intentKeyPrefix}${routeKey}`;
type TransientIntent = {
  intent: TauCloudIntent | undefined;
  account: string | undefined;
  projectId: ProjectId | undefined;
};
const transientIntents = new Map<WorkingCopyId, TransientIntent>();
const intentOwnerKey = (routeKey: string): string => `${intentKey(routeKey)}:account`;
/*
 * The project a key's intent belongs to, kept beside it only when the key is not that project's own id: a migrated key
 * is its project id, so every entry written before working copies reads as its project's (project identity W5).
 */
const projectSuffix = ':project';
const intentProjectKey = (routeKey: string): string => `${intentKey(routeKey)}${projectSuffix}`;
const intentTopic = new Topic<void>({ name: 'tau-cloud-intent' });
const isIntent = (value: unknown): value is TauCloudIntent =>
  value === 'default' || value === 'noticed' || value === 'connected' || value === 'open';

/**
 * The project a working copy's intent belongs to (W7): the one its row holds, else the one recorded beside the intent,
 * which names a project before its row is read, else the key's own project when it is a migrated key
 * (`cloudProjectOf`, route-key cloud identity D2). Keys are minted now, so a key alone no longer names its project, and
 * a deletion receipt, which names projects, must be checked against this.
 *
 * `undefined` means no project is known yet: never the key itself. At every deletion fence it reads as "no deletion
 * known", which is what a minted key always read as; `assertCloudProjectActive` refuses it as not resolved yet.
 *
 * @param routeKey - The copy's route key.
 * @returns Its project id, or `undefined` while none is known.
 * @public
 */
export const intentProjectOf = (routeKey: WorkingCopyId): ProjectId | undefined => {
  const row = knownWorkingCopy(routeKey);
  if (row !== undefined) {
    return row.projectId;
  }
  let recorded: string | undefined;
  const pending = transientIntents.get(routeKey);
  if (pending === undefined) {
    try {
      recorded = globalThis.localStorage.getItem(intentProjectKey(routeKey)) ?? undefined;
    } catch {
      // Unreadable storage records nothing; the key's own reading below still names a migrated project.
    }
  } else {
    recorded = pending.projectId;
  }
  /* The record is storage this module wrote; a value that does not read as a project id names none. */
  const parsed = projectIdSchema.safeParse(recorded);
  return parsed.success ? parsed.data : cloudProjectOf(routeKey);
};

/** The keys whose intent belongs to a project: its migrated key, and every other working copy recorded as its. */
const intentKeysOf = (projectId: ProjectId): Set<WorkingCopyId> => {
  const keys = new Set([migratedWorkingCopyId(projectId)]);
  for (const [key, pending] of transientIntents) {
    if (pending.projectId === projectId) {
      keys.add(key);
    }
  }
  try {
    for (let index = 0; index < globalThis.localStorage.length; index += 1) {
      const name = globalThis.localStorage.key(index);
      if (
        name?.startsWith(intentKeyPrefix) === true &&
        name.endsWith(projectSuffix) &&
        globalThis.localStorage.getItem(name) === projectId
      ) {
        /* A stored name that is not a route key names no copy this can clear. */
        const routeKey = routeIdOrUndefined(name.slice(intentKeyPrefix.length, -projectSuffix.length));
        if (routeKey !== undefined) {
          keys.add(routeKey);
        }
      }
    }
  } catch {
    // Unreadable storage holds nothing to clear; the transient entries above are this document's.
  }
  return keys;
};

/**
 * Each working copy's intent store, with document-local fallback when storage writes fail. Keyed by working copy (audit
 * row 19): a migrated key is its project id, so no stored entry moves.
 *
 * @public
 */
export const tauCloudIntent = Object.freeze({
  get(routeKey: WorkingCopyId): TauCloudIntent | undefined {
    const pending = transientIntents.get(routeKey);
    if (pending !== undefined) {
      return pending.intent;
    }
    try {
      const value = globalThis.localStorage.getItem(intentKey(routeKey));
      return isIntent(value) ? value : undefined;
    } catch {
      return transientIntents.get(routeKey)?.intent;
    }
  },
  /**
   * Record what a working copy still owes its project's backup.
   *
   * @param routeKey - The copy's route key.
   * @param intent - The intent, or none.
   * @param projectId - The copy's project, whose cloud deletion clears it; by default the one `intentProjectOf` reads,
   * so a caller holding only a minted key is still fenced by its project's deletion (W7).
   */
  set(
    routeKey: WorkingCopyId,
    intent: TauCloudIntent | undefined,
    projectId: ProjectId | undefined = intentProjectOf(routeKey),
  ): void {
    /*
     * W7, from the W5 review: the guard checks the copy's project, never its key; the `:project` record is written
     * before the intent, so no stored intent names no project; and a copy's intent goes when the copy does (a
     * permanent delete or a pass dropping its row, through the library's `cloudIntent.clear`). Trash keeps it: a
     * trashed copy is restored under the same key.
     */
    if (intent !== undefined && projectId !== undefined && getCloudDeletionState(projectId) !== undefined) {
      return;
    }
    try {
      if (intent === undefined) {
        globalThis.localStorage.removeItem(intentOwnerKey(routeKey));
        globalThis.localStorage.removeItem(intentKey(routeKey));
        globalThis.localStorage.removeItem(intentProjectKey(routeKey));
      } else {
        if (projectId !== undefined && migratedWorkingCopyId(projectId) !== routeKey) {
          globalThis.localStorage.setItem(intentProjectKey(routeKey), projectId);
        }
        globalThis.localStorage.setItem(intentKey(routeKey), intent);
        const account = getRevisionSessionUser()?.id;
        if (intent === 'open' && account !== undefined) {
          globalThis.localStorage.setItem(intentOwnerKey(routeKey), account);
        }
      }
      transientIntents.delete(routeKey);
    } catch {
      transientIntents.set(routeKey, { intent, account: getRevisionSessionUser()?.id, projectId });
      // Keep an undefined tombstone too: a failed remove must not revive a stale open.
      // Preserve the gesture for this document when persistent storage is unavailable.
    }
    intentTopic.emit();
  },
  /**
   * Clear the intent of every working copy of a project, as its cloud deletion does (audit row 20): the deletion
   * concerns the project, so no copy of it keeps owing a backup.
   *
   * @param projectId - The deleted project.
   */
  clearProject(projectId: ProjectId): void {
    for (const routeKey of intentKeysOf(projectId)) {
      tauCloudIntent.set(routeKey, undefined, projectId);
    }
  },
  subscribe: (listener: () => void): (() => void) => intentTopic.subscribe(listener),
});

/**
 * Whether a working copy of a cloud project still awaits its first authored download. The intent is per copy, so this
 * takes the copy's route key: a minted copy's key is not its project id.
 */
export const isCloudProjectPending = (routeKey: WorkingCopyId): boolean => tauCloudIntent.get(routeKey) === 'open';

/** Why a pending open goes no further under this account: the one account that may continue it is the opener's. */
export const cloudOpenAccountReason = 'Sign in with the account you used to open this project.';

/** Prevent a pending gesture from connecting under a different signed-in account. */
export const canOpenCloudProject = (routeKey: WorkingCopyId): boolean => {
  /* The argument is the copy's route key: its project is what a deletion receipt names (W7); none known, none fenced. */
  const cloudProjectId = intentProjectOf(routeKey);
  if (cloudProjectId !== undefined && getCloudDeletionState(cloudProjectId) !== undefined) {
    return false;
  }
  const pending = transientIntents.get(routeKey);
  if (pending !== undefined) {
    return pending.account === getRevisionSessionUser()?.id;
  }
  try {
    const owner = globalThis.localStorage.getItem(intentOwnerKey(routeKey));
    return owner === null || owner === getRevisionSessionUser()?.id;
  } catch {
    const pending = transientIntents.get(routeKey);
    return pending === undefined || pending.account === getRevisionSessionUser()?.id;
  }
};

/* Another tab's writes (RV-W11 7): its intent change reaches this one. */
if (typeof globalThis.addEventListener === 'function') {
  globalThis.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(intentKeyPrefix)) {
      intentTopic.emit();
    }
  });
}
