/**
 * The billing database and its purge (adaptive app deployment mode charter W2, I5): what the financial session
 * provider needs to forget an account, without the wire schema or the saved-usage readers. The snapshot store
 * (`billing-snapshot-store.ts`) builds on it, under the same lock and the same purge generation.
 */
import { appMetaConfig } from '@taucad/ui-core/constants/meta.constants';
import { KeyedMutex } from '@taucad/utils/keyed-mutex';
import type { UserId } from '@taucad/types/user-id';
import { userIdSchema } from '@taucad/types/user-id';
import { billingSubjectIdSchema } from '@taucad/billing/billing-ids';
import type { BillingSubjectId } from '@taucad/billing/billing-ids';
import { recordedBillingId } from '@taucad/billing/recorded-billing-id';
import type { Recorded } from '@taucad/billing/recorded-billing-id';

/** Bumped only when a stored shape changes; older records are then unreadable and dropped. */
export const schemaVersion = 1;
export const databaseName = `${appMetaConfig.databasePrefix}billing`;
export const snapshotStoreName = 'usageSnapshots';
export const profileStoreName = 'selectedProfile';
export const profileId = 'selected';

/**
 * Every store operation runs under one key so a purge can never interleave
 * with a save. Reuses the app storage provider's serialiser rather than a
 * second mechanism.
 */
export const mutex = new KeyedMutex<string>();
export const storeLock = 'billing-snapshot-store';

/**
 * Bumped synchronously by {@link purgeSavedUsage}. A save that started before
 * the purge refuses to write, so a delayed response for the previous owner
 * cannot reappear behind the new one.
 */
let purgeGeneration = 0;

/**
 * The account the last scoped purge kept. A save for any other account is
 * refused until a later purge names it: a tab still rendering the previous
 * owner refetches after the purge broadcast and must not write that owner
 * back behind the new one (B4 R5). An unscoped purge lifts the restriction;
 * the next bind names its owner before that owner's first save. `nobody`
 * keeps the restriction with no account inside it.
 */
let allowedScope: SavedUsageKeep | undefined;

/**
 * The device's selected local billing profile (B4 R5). Never a credential. Its ids are what a
 * build stored, so either may be text no kind has; such a profile is kept, and matches no session.
 */
export type BillingProfile = {
  readonly schemaVersion: typeof schemaVersion;
  readonly environment: string;
  readonly ownerId?: Recorded<UserId>;
  readonly subjectId: Recorded<BillingSubjectId>;
  readonly minimumRevision?: string;
  readonly displayLabel?: string;
  readonly selectedAt: string;
};

/** Highest authoritative account revision this device has observed. */
export type BillingRevisionMinimum = {
  readonly environment: string;
  readonly ownerId: UserId;
  readonly subjectId: BillingSubjectId;
  readonly revision: string;
};

/** One saved snapshot. Its ids are what a build stored, so either may be text no kind has. */
export type SnapshotRecord = {
  readonly key: string;
  readonly environment: string;
  readonly ownerId: Recorded<UserId>;
  readonly subjectId: Recorded<BillingSubjectId>;
  readonly queryKey: string;
  readonly savedAt: number;
  readonly rowCount: number;
  readonly snapshot: unknown;
};

export type ProfileRecord = BillingProfile & { readonly id: typeof profileId };

/** The account namespace a purge keeps; everything else is removed. */
export type SavedUsageScope = {
  readonly environment: string;
  readonly ownerId: UserId;
};

/**
 * What a purge keeps: an account namespace, or `nobody`. A `nobody` purge removes everything, as an unscoped one does,
 * but keeps the write fence closed: every save is refused until a later purge names an owner. It answers another tab
 * that kept an owner this build cannot read as a user id, so its saves never pass the fence.
 */
export type SavedUsageKeep = SavedUsageScope | 'nobody';

export const awaitRequest = async <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    request.addEventListener('success', () => {
      resolve(request.result);
    });
    request.addEventListener('error', () => {
      reject(request.error ?? new Error('Billing snapshot request failed'));
    });
  });

export const awaitTransaction = async (transaction: IDBTransaction): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    transaction.addEventListener('complete', () => {
      resolve();
    });
    transaction.addEventListener('error', () => {
      reject(transaction.error ?? new Error('Billing snapshot transaction failed'));
    });
    transaction.addEventListener('abort', () => {
      reject(transaction.error ?? new Error('Billing snapshot transaction was aborted'));
    });
  });

/**
 * Opens the billing database, or resolves `undefined` when storage is
 * unavailable (private mode, disabled storage, an older tab holding an
 * upgrade). Offline saving is then reported unavailable rather than throwing
 * into a page that still has working online data.
 */
export const openDatabase = async (): Promise<IDBDatabase | undefined> => {
  // Annotated read: a browser with storage disabled has no factory here, and
  // the DOM lib's non-optional type would otherwise make the check look dead.
  const factory = globalThis.indexedDB as IDBFactory | undefined;
  if (factory === undefined) {
    return undefined;
  }
  return new Promise<IDBDatabase | undefined>((resolve) => {
    const request = factory.open(databaseName, schemaVersion);
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- this is the preferred API for indexedDB
    request.onerror = () => {
      resolve(undefined);
    };
    request.onblocked = () => {
      resolve(undefined);
    };
    request.onsuccess = () => {
      const db = request.result;
      // Never be the tab that blocks another tab's upgrade.
      db.onversionchange = () => {
        db.close();
      };
      resolve(db);
    };
    request.onupgradeneeded = () => {
      const db = request.result;
      // A schema bump discards the previous shape outright: saved usage is a
      // cache of the API, so re-downloading is always correct and migrating
      // financial records locally never is.
      for (const name of db.objectStoreNames) {
        db.deleteObjectStore(name);
      }
      db.createObjectStore(snapshotStoreName, { keyPath: 'key' });
      db.createObjectStore(profileStoreName, { keyPath: 'id' });
    };
  });
};

/** A record as the database holds it: whatever a build wrote. */
type Stored<T extends { readonly subjectId: string }> = Omit<T, 'ownerId' | 'subjectId'> &
  Readonly<{ ownerId?: unknown; subjectId?: unknown }>;

/* Total, because a purge reads every record first: one whose id is damaged must still be deleted. */
const storedOwnerId = (value: unknown): Recorded<UserId> =>
  recordedBillingId(userIdSchema, typeof value === 'string' ? value : '');
const storedSubjectId = (value: unknown): Recorded<BillingSubjectId> =>
  recordedBillingId(billingSubjectIdSchema, typeof value === 'string' ? value : '');

export const readAll = async (
  db: IDBDatabase,
): Promise<{ records: SnapshotRecord[]; profile: ProfileRecord | undefined }> => {
  const transaction = db.transaction([snapshotStoreName, profileStoreName], 'readonly');
  const records = awaitRequest(
    transaction.objectStore(snapshotStoreName).getAll() as IDBRequest<Array<Stored<SnapshotRecord>>>,
  );
  const profile = awaitRequest(
    transaction.objectStore(profileStoreName).get(profileId) as IDBRequest<Stored<ProfileRecord> | undefined>,
  );
  const [storedRecords, storedProfile] = await Promise.all([records, profile]);
  return {
    records: storedRecords.map((record) => ({
      ...record,
      ownerId: storedOwnerId(record.ownerId),
      subjectId: storedSubjectId(record.subjectId),
    })),
    profile: storedProfile && {
      ...storedProfile,
      ownerId: storedProfile.ownerId === undefined ? undefined : storedOwnerId(storedProfile.ownerId),
      subjectId: storedSubjectId(storedProfile.subjectId),
    },
  };
};

/**
 * Removes saved usage and the local selection.
 *
 * The generation is bumped synchronously so a save already in flight is
 * refused, which is what discards a delayed response for the previous owner.
 *
 * @param kept - The account namespace to retain; omit to clear everything, or
 *   `nobody` to clear everything and refuse every save until a later purge.
 * @returns Resolves once the removal has committed.
 */
export const purgeSavedUsage = async (kept?: SavedUsageKeep): Promise<void> => {
  // Synchronous: an async body still runs to its first `await`, so a save that
  // has already captured the old generation is refused.
  purgeGeneration += 1;
  allowedScope = kept;
  const keep = kept === 'nobody' ? undefined : kept;
  return mutex.run(storeLock, async () => {
    const db = await openDatabase();
    if (db === undefined) {
      return;
    }
    try {
      const { records, profile } = await readAll(db);
      const survivors = records.filter(
        (record) => record.environment === keep?.environment && record.ownerId === keep.ownerId,
      );
      const keepProfile =
        profile !== undefined &&
        profile.ownerId === keep?.ownerId &&
        survivors.some(
          (record) => record.environment === profile.environment && record.subjectId === profile.subjectId,
        );
      const transaction = db.transaction([snapshotStoreName, profileStoreName], 'readwrite');
      const snapshots = transaction.objectStore(snapshotStoreName);
      const survivorKeys = new Set(survivors.map((record) => record.key));
      for (const record of records) {
        if (!survivorKeys.has(record.key)) {
          snapshots.delete(record.key);
        }
      }
      if (!keepProfile) {
        transaction.objectStore(profileStoreName).delete(profileId);
      }
      await awaitTransaction(transaction);
    } finally {
      db.close();
    }
  });
};

/** The purge generation a save captures before it writes (a later purge refuses the write). */
export const currentPurgeGeneration = (): number => purgeGeneration;

/**
 * Whether the last purge's write fence refuses a save for this account.
 *
 * @param scope - The account a save is for.
 * @returns `true` when a scoped purge kept another account, or kept nobody.
 */
export const isOutsideAllowedScope = (scope: SavedUsageScope): boolean =>
  allowedScope !== undefined &&
  (allowedScope === 'nobody' ||
    allowedScope.environment !== scope.environment ||
    allowedScope.ownerId !== scope.ownerId);
