import { and, asc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { DatabaseType } from '@taucad/api-database';
import { projectDeletion, projectDeletionManifest, storageTombstone, user } from '@taucad/api-database/schema';
import type { ObjectStorageService } from '@taucad/api-object-storage';
import { isProjectRepositoryId } from '@taucad/api-git-core/git.constants';
import { commitTombstone } from '@taucad/api-git-core/store/commit';
import { parseStorableOwnerId, repositoryLocator } from '@taucad/api-git-core/store/locator';
import type { RepositoryStore } from '@taucad/api-git-core/store/port';
import { S3RepositoryStore } from '@taucad/api-git-core/store/s3-repository-store';
import { assertSingletonProcessGroup } from '#maintenance/singleton.js';
import { readStoredRepositoryId } from '@taucad/api-git-core/project-repository-id';
import type { ProjectRepositoryId } from '@taucad/api-git-core/project-repository-id';
import type { UserId } from '@taucad/types/user-id';
import type { StoredTombstoneOwner } from '#mirror/watermark.js';

/**
 * The tenant purge job deletes exact keys while preserving permanent project fences
 * (charter D31, S5, S10).
 *
 * Everything about its shape is that containment. With no bucket versioning,
 * no object lock and no independent copy until DG1, an unbounded prefix delete
 * is the one irrecoverable action Tau can take, so it gets the narrowest path
 * the design can give it:
 *
 * - it runs only in the singleton `revisions-maintenance` group, asserted here
 *   and not only in the command (D21);
 * - it acts only on an owner with a `storage_tombstone` row whose window has
 *   passed — no request path, no project id, no argument reaches the delete;
 * - it skips any owner whose `user` row still exists, because a tombstone is
 *   written before the account cascade and nothing in the codebase removes a
 *   stale one: a live owner with a due tombstone is a defect to report, never
 *   a tenant to delete;
 * - it refuses an owner id `isProjectRepositoryId` would not accept, the same
 *   guard every other store call passes through (NI15);
 * - it lists and prints a plan before it removes anything;
 * - above a bounded object count it refuses without `--confirm <ownerId>`;
 * - it writes the manifest tombstone first, so any lease still in flight is
 *   fenced before its bytes go (NI12);
 * - it records what it removed on the tombstone row.
 *
 * It never reads a project row: the tombstone deliberately outlives the
 * cascade that removed them, so the repositories an owner had are discovered
 * from the storage prefix itself, which is also the only place bytes can hide.
 */

/**
 * Above this many objects an owner is not purged without being named on the
 * command line. It is a human check on an irreversible action, not a capacity
 * limit: a repository at the 1 GiB ceiling holds a handful of packs, so five
 * figures of objects under one owner means either a very large tenant or a
 * wrong owner id, and both deserve a person looking at the plan first.
 */
export const maxPurgeObjectsWithoutConfirmation = 10_000;

/** The two authoritative prefixes an owner has (D24). Nothing else is tenant-scoped. */
const tenantPrefixes = (ownerId: UserId): readonly string[] => [`${ownerId}/repos/`, `${ownerId}/lfs/`];

export type TenantPurgePlan = {
  ownerId: UserId;
  prefixes: readonly string[];
  objects: number;
  bytes: number;
  /** Discovered from the `repos/` prefix, because the project rows are already gone. */
  projectIds: readonly ProjectRepositoryId[];
  /** Whether the repository list was capped; object and byte totals remain exact. */
  projectIdsTruncated: boolean;
};

export type TenantPurgeOutcome = {
  /** The tombstone's owner as its row holds it: a refused owner is reported in the words it was stored in. */
  ownerId: StoredTombstoneOwner;
  status: 'purged' | 'planned' | 'refused' | 'live-owner';
  /** Objects the store no longer holds, measured after the delete. */
  deleted: number;
  /** Absent when the owner was skipped before anything was listed. */
  plan?: TenantPurgePlan;
};

export type PurgeArguments = {
  database: DatabaseType;
  driver: ObjectStorageService;
  /** Writes the manifest tombstone. Defaults to the S3 adapter over `driver`. */
  store?: RepositoryStore;
  /** Restricts the pass to these owners (`purge --owner <id>`). Absent means every due tombstone. */
  ownerIds?: readonly StoredTombstoneOwner[];
  now?: () => Date;
  /** The owner the operator typed after `--confirm`, allowing a plan above the bound. */
  confirmOwnerId?: StoredTombstoneOwner;
  dryRun?: boolean;
  /** Overrides {@link maxPurgeObjectsWithoutConfirmation}; the suite lowers it. */
  objectBound?: number;
  report?: (line: string) => void | Promise<void>;
};

/**
 * Which of `ownerIds` still have a `user` row.
 *
 * `storage_tombstone.owner_id` and `user.id` are the same id space
 * (`project.owner_id` references `user.id`), and the tombstone is written in
 * `deleteUser.beforeDelete` — *before* the delete it precedes, which can still
 * fail. So a due tombstone does not by itself prove the account is gone, and
 * this is the independent check that it is. Shared with `mark-erasure`, which
 * must refuse for the same reason.
 */
export const liveOwnerIds = async (
  database: DatabaseType,
  ownerIds: readonly StoredTombstoneOwner[],
): Promise<Set<StoredTombstoneOwner>> => {
  if (ownerIds.length === 0) {
    return new Set();
  }

  const live = new Set<string>();
  for (let offset = 0; offset < ownerIds.length; offset += 500) {
    // oxlint-disable-next-line no-await-in-loop -- bound SQL parameters independently of caller input
    const rows = await database.query.user.findMany({
      columns: { id: true },
      where: inArray(user.id, ownerIds.slice(offset, offset + 500)),
    });
    for (const row of rows) {
      live.add(row.id);
    }
  }
  return live;
};

/**
 * Lists what a purge would remove. One listing per prefix, and the same
 * listing yields the project ids, so planning costs what the delete would have
 * cost to enumerate anyway.
 */
export const planTenantPurge = async (
  driver: ObjectStorageService,
  ownerId: UserId,
  projectLimit = maxPurgeObjectsWithoutConfirmation,
): Promise<TenantPurgePlan> => {
  const prefixes = tenantPrefixes(ownerId);
  const projectIds = new Set<ProjectRepositoryId>();
  let projectIdsTruncated = false;
  let objects = 0;
  let bytes = 0;

  for (const prefix of prefixes) {
    // oxlint-disable-next-line no-await-in-loop -- two prefixes, and a listing is paginated anyway
    for await (const object of driver.listObjects({ namespace: 'tenants', keyPrefix: prefix, tier: 'private' })) {
      objects += 1;
      bytes += object.bytes;
      // `<ownerId>/repos/<projectId>/…`; anything shallower is not a repository.
      const segment = object.key.split('/')[2];
      /* A segment that is not a project repository id names no repository Tau wrote, so it gets no fence; its
         objects are still counted here and removed with the prefix. */
      const projectId =
        prefix.endsWith('/repos/') && segment !== undefined && segment !== ''
          ? readStoredRepositoryId(segment, 'tenant purge listing')
          : undefined;
      if (projectId !== undefined) {
        if (projectIds.size < projectLimit) {
          projectIds.add(projectId);
        } else if (!projectIds.has(projectId)) {
          projectIdsTruncated = true;
        }
      }
    }
  }

  return { ownerId, prefixes, objects, bytes, projectIds: [...projectIds].sort(), projectIdsTruncated };
};

/**
 * Purges every tenant whose tombstone is due.
 *
 * The window is read twice on purpose: SQL narrows to the rows the index can
 * find, and the same rule is applied again against the injected clock, so the
 * one condition that authorizes deletion is visible in the code that deletes
 * rather than only in a query.
 */
// oxlint-disable-next-line max-lines-per-function -- one guarded sequence per tenant; splitting it hides the order that makes it safe
export const purgeTombstonedTenants = async function* (args: PurgeArguments): AsyncGenerator<TenantPurgeOutcome> {
  assertSingletonProcessGroup();

  const at = (args.now ?? (() => new Date()))();
  const bound = args.objectBound ?? maxPurgeObjectsWithoutConfirmation;
  const store = args.store ?? new S3RepositoryStore(args.driver);
  const report = args.report ?? ((): void => undefined);

  let cursor: string | undefined;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- keyset pages advance past refused/live owners without retaining the backlog
    const due = await args.database.query.storageTombstone.findMany({
      limit: 500,
      orderBy: asc(storageTombstone.ownerId),
      where: and(
        isNull(storageTombstone.purgedAt),
        cursor === undefined ? undefined : gt(storageTombstone.ownerId, cursor),
        or(eq(storageTombstone.erasure, true), lte(storageTombstone.purgeAfter, at)),
        ...(args.ownerIds === undefined
          ? []
          : [
              sql`${storageTombstone.ownerId} in (select jsonb_array_elements_text(${JSON.stringify(args.ownerIds)}::jsonb))`,
            ]),
      ),
    });

    if (due.length === 0) {
      return;
    }
    cursor = due.at(-1)!.ownerId;
    // oxlint-disable-next-line no-await-in-loop -- one bounded page at a time
    const live = await liveOwnerIds(
      args.database,
      due.map((tombstone) => tombstone.ownerId),
    );

    for (const tombstone of due) {
      const { ownerId } = tombstone;
      if (!tombstone.erasure && tombstone.purgeAfter > at) {
        continue;
      }

      if (live.has(ownerId)) {
        // oxlint-disable-next-line no-await-in-loop -- wait for the report sink before progressing
        await report(
          `skipping ${ownerId}: the tombstone is due but the account still exists; investigate before purging`,
        );
        yield { ownerId, status: 'live-owner', deleted: 0 };
        continue;
      }

      // Account cascades do not retire captured shared references. Project cleanup must finish first.
      // oxlint-disable-next-line no-await-in-loop -- one bounded receipt check before planning this tenant.
      const unfinished = await args.database
        .select({ projectId: projectDeletion.projectId })
        .from(projectDeletion)
        .where(
          and(
            eq(projectDeletion.ownerId, ownerId),
            or(
              isNull(projectDeletion.purgedAt),
              sql`exists (select 1 from ${projectDeletionManifest} where ${projectDeletionManifest.projectId} = ${projectDeletion.projectId} and ${projectDeletionManifest.releasedAt} is null)`,
            ),
          ),
        )
        .limit(1);
      if (unfinished.length > 0) {
        // oxlint-disable-next-line no-await-in-loop -- report before advancing past this deferred tenant.
        await report(`deferring ${ownerId}: captured project cleanup is unfinished`);
        yield { ownerId, status: 'refused', deleted: 0 };
        continue;
      }

      const tenant = parseStorableOwnerId(ownerId);
      if (tenant === undefined) {
        // oxlint-disable-next-line no-await-in-loop -- wait for the report sink before progressing
        await report(`refusing '${ownerId}': not a storable identifier, so it cannot name a tenant prefix`);
        yield { ownerId, status: 'refused', deleted: 0 };
        continue;
      }

      // oxlint-disable-next-line no-await-in-loop -- one tenant at a time; a failure stops the pass
      const plan = await planTenantPurge(
        args.driver,
        tenant,
        args.confirmOwnerId === ownerId ? Number.POSITIVE_INFINITY : bound,
      );
      // oxlint-disable-next-line no-await-in-loop -- wait for the report sink before progressing
      await report(
        `purge plan ${ownerId}: ${String(plan.objects)} objects, ${String(plan.bytes)} bytes, ${String(plan.projectIds.length)}${plan.projectIdsTruncated ? '+' : ''} repositories under ${plan.prefixes.join(' and ')}`,
      );

      if (args.dryRun === true) {
        yield { ownerId, status: 'planned', deleted: 0, plan };
        continue;
      }

      if (plan.objects > bound && args.confirmOwnerId !== ownerId) {
        // oxlint-disable-next-line no-await-in-loop -- wait for the report sink before progressing
        await report(
          `refusing ${ownerId}: ${String(plan.objects)} objects is above the ${String(bound)}-object bound; re-run with --confirm ${ownerId}`,
        );
        yield { ownerId, status: 'refused', deleted: 0, plan };
        continue;
      }

      for (const projectId of plan.projectIds) {
        // oxlint-disable-next-line no-await-in-loop -- the fence is written per repository, before any delete
        await commitTombstone({
          store,
          locator: repositoryLocator({ ownerId: tenant, projectId }),
          committedBy: `purge:${ownerId}`,
          erasureVerified: tombstone.erasure,
          at,
        });
      }

      for (const prefix of plan.prefixes) {
        // oxlint-disable-next-line no-await-in-loop -- sequential so a failure stops at a prefix boundary
        await deleteTenantPrefixPreservingProjectFences(args.database, args.driver, { ownerId: tenant, prefix });
      }

      /*
       * What the store no longer holds, not what was listed or submitted: D31
       * asks the job to record what it removed, and the only honest source for
       * that is a second listing. It is one request against a prefix that should
       * now be empty, and a non-zero remainder is visible in the report line.
       */
      // oxlint-disable-next-line no-await-in-loop -- the measurement belongs to this tenant's delete
      const remaining = await planTenantPurge(args.driver, tenant);
      let removable = 0;
      for (const prefix of plan.prefixes) {
        // oxlint-disable-next-line no-await-in-loop -- verify only known sentinels remain before acknowledging account cleanup.
        removable += await deleteTenantPrefixPreservingProjectFences(args.database, args.driver, {
          ownerId: tenant,
          prefix,
          verifyOnly: true,
        });
      }
      if (removable > 0) {
        // oxlint-disable-next-line no-await-in-loop -- residual bytes keep the durable account work pending.
        await report(`deferring ${ownerId}: ${String(removable)} non-sentinel objects remain`);
        yield { ownerId, status: 'refused', deleted: 0, plan };
        continue;
      }
      const deleted = plan.objects - remaining.objects;
      const bytes = plan.bytes - remaining.bytes;

      // oxlint-disable-next-line no-await-in-loop -- the record follows its own tenant's delete
      await args.database
        .update(storageTombstone)
        .set({ purgedAt: at, purgedObjects: deleted, purgedBytes: bytes })
        .where(eq(storageTombstone.ownerId, ownerId));

      // oxlint-disable-next-line no-await-in-loop -- wait for the report sink before progressing
      await report(
        `purged ${ownerId}: ${String(deleted)} objects, ${String(bytes)} bytes${remaining.objects === 0 ? '' : `, ${String(remaining.objects)} objects still present`}`,
      );
      yield { ownerId, status: 'purged', deleted, plan };
    }
  }
};

/** Exact-key deletion keeps permanent project fences even when their account has closed. */
export const deleteTenantPrefixPreservingProjectFences = async (
  database: DatabaseType,
  driver: ObjectStorageService,
  args: { ownerId: UserId; prefix: string; verifyOnly?: boolean },
): Promise<number> => {
  if (!isProjectRepositoryId(args.ownerId) || !tenantPrefixes(args.ownerId).includes(args.prefix)) {
    throw new Error('Invalid tenant purge prefix');
  }
  const batch: string[] = [];
  let removable = 0;
  const flush = async (): Promise<void> => {
    const candidates = batch.flatMap((key) => {
      const parts = key.split('/');
      return parts.length === 4 && parts[1] === 'repos' && parts[3] === 'manifest.json' ? [parts[2]!] : [];
    });
    const receipts =
      candidates.length === 0
        ? []
        : await database
            .select({ projectId: projectDeletion.projectId })
            .from(projectDeletion)
            .where(and(eq(projectDeletion.ownerId, args.ownerId), inArray(projectDeletion.projectId, candidates)));
    const sentinels = new Set(receipts.map((receipt) => `${args.ownerId}/repos/${receipt.projectId}/manifest.json`));
    const keys = batch.filter((key) => !sentinels.has(key));
    removable += keys.length;
    if (keys.length > 0 && !args.verifyOnly) {
      await driver.deleteBlobs({ namespace: 'tenants', keys, tier: 'private' });
    }
    batch.length = 0;
  };
  for await (const object of driver.listObjects({ namespace: 'tenants', keyPrefix: args.prefix, tier: 'private' })) {
    if (!object.key.startsWith(args.prefix)) {
      throw new Error('Tenant purge listing escaped its prefix');
    }
    batch.push(object.key);
    if (batch.length === 500) {
      // oxlint-disable-next-line no-await-in-loop -- one bounded exact-key batch at a time.
      await flush();
    }
  }
  await flush();
  return removable;
};
