import 'reflect-metadata'; // oxlint-disable-line import/no-unassigned-import -- Nest decorators require metadata before service imports
import process from 'node:process';
import { Redis } from 'ioredis';
import { ConfigService } from '@nestjs/config';
import { and, asc, eq, gt, or } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { getMaintenanceEnvironment, maintenanceDatabasePoolMax } from '#config/maintenance-environment.config.js';
import type { MaintenanceEnvironment } from '#config/maintenance-environment.config.js';
import * as schema from '@taucad/api-database/schema';
import { project, projectGitLfsObject, storageTombstone } from '@taucad/api-database/schema';
import { ObjectStorageService } from '@taucad/api-object-storage';
import type { StorageAccount } from '@taucad/api-object-storage';
import { repositoryLocator, storableOwnerId } from '@taucad/api-git-core/store/locator';
import { S3RepositoryStore } from '@taucad/api-git-core/store/s3-repository-store';
import { dueCondition, lfsRetirementWindowMilliseconds, retireDueLfsObjects } from '#api/git/lfs-retirement.js';
import { markOrphanedLfsObjects } from '#api/git/lfs-orphans.js';
import { ProjectInAnotherStorageAccountError, auditProvenance } from '#api/git/provenance-audit.js';
import type { AuditTarget } from '#api/git/provenance-audit.js';
import { hydrateAdmittedLease } from '@taucad/api-git-core/admission/admitted-lease';
import { LeaseAdmission } from '@taucad/api-git-core/admission/lease-admission';
import { buffer } from 'node:stream/consumers';
import { statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { collectZeroCountBlobs } from '@taucad/api-git-mirror/maintenance/blob-collector';
import { liveOwnerIds, purgeTombstonedTenants } from '@taucad/api-git-mirror/maintenance/purge';
import { assertProjectActive } from '@taucad/api-database/project-lifecycle';
import { purgeDeletedProject, purgeDeletedProjects } from '@taucad/api-git-mirror/maintenance/project-purge';
import { releaseDeletedProjectPublicationReferences } from '@taucad/api-projects/publications/publication-deletion';
import { recoverProjectDeletions, runMaintenanceWorker } from '@taucad/api-git-mirror/maintenance/worker';
import { restoreRepository } from '@taucad/api-git-mirror/maintenance/restore';
import { copiedProjects, listCopySnapshots, restoreFromCopy } from '@taucad/api-git-mirror/maintenance/restore-copy';
import { S3MirrorDestination } from '@taucad/api-git-mirror/mirror/destination';
import { assertSingletonProcessGroup } from '@taucad/api-git-mirror/maintenance/singleton';
import { readMaintenanceLiveness, recordMaintenancePass } from '@taucad/api-git-mirror/maintenance/liveness';
import { freezeEverything, parseFreezeSeconds, thawEverything } from '@taucad/api-git-core/routing/global-freeze';
import { RedisInFlightRegistry } from '@taucad/api-git-core/routing/in-flight';
import type { ScheduledMaintenanceCommand } from '@taucad/api-git-mirror/maintenance/liveness';
import { holdInStandby, retryingCheck } from '@taucad/api-git-mirror/maintenance/standby';
import {
  inventoryLfsIntegrity,
  lfsIntegrityExclusions,
  parseLfsIntegrityConcurrency,
} from '@taucad/api-git-mirror/maintenance/lfs-integrity';
import { relocateLegacyLfsObjects } from '@taucad/api-git-mirror/maintenance/lfs-relocation';
import {
  lfsRelocationProjects,
  parseLfsRelocationConcurrency,
  relocateLegacyLfsInventory,
} from '@taucad/api-git-mirror/maintenance/lfs-relocation-run';
import { activeLfsReservationPages } from '@taucad/api-git-mirror/maintenance/lfs-reservation-scope';
import { applicationNameOf } from '@taucad/api-database/application-name';
import { createPostgresClient } from '@taucad/api-database/postgres-client';
import { reapExpiredEmailEvents } from '@taucad/api-email/retention';
import { pruneDesktopRefreshTokens } from '@taucad/api-auth/desktop-sign-in-retention';
import { optionValue, optionalOperand as optionalOperandOf, requiredOperand } from '#maintenance-arguments.js';
import { storableProjectId } from '@taucad/api-git-core/project-repository-id';
import { storageAccountIdSchema } from '@taucad/api-object-storage/storage-ids';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';

/**
 * `revisions-maintenance`: the singleton entry for everything that must happen
 * once rather than in every API replica (charter D21, W6). It is the whole of
 * the private `tau-maintenance` app (north star DC4): the Dockerfile's
 * `maintenance` target runs it, `apps/maintenance/fly.*.toml` deploys it as one
 * Machine with no service, and its module graph opens no listener
 * (`maintenance-app.test.ts`). Until the cutover it also still ships in the API
 * image as that app's `revisions-maintenance` process group, and the new app
 * holds in standby (`TAU_MAINTENANCE_STANDBY`) so only one worker runs.
 *
 * Nothing here is reachable from a request. That is the point: purge deletes
 * whole tenant prefixes and `mark-erasure` opens that window, so both exist
 * only as operator subcommands of a process the request path never starts.
 */

/** Wait for the output sink so backlog outcomes cannot accumulate behind a slow log consumer. */
const writeLine = async (line: string): Promise<void> =>
  new Promise((resolve, reject) => {
    process.stdout.write(`${line}\n`, (error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });

const usage = `Usage: revisions-maintenance <command>

  worker
      Run non-overlapping 60-second project recovery ticks alongside daily heavy
      maintenance. Project receipts are audited before tenant purges. With
      TAU_MAINTENANCE_STANDBY=true it instead verifies its database login and
      storage token, logs one revisions_maintenance.standby line and runs no
      pass until stopped (the DC4 cutover holds the new app there).

  purge-projects [--project <id>] [--dry-run] [--confirm-owner <id> --confirm-project <id> --confirm-plan <sha256>]
      List or purge due project receipts, retaining identity sentinels. Oversized
      plans require the exact owner, project and inventory fingerprint. Without
      --project the scheduled pass also audits completed receipts for late objects.

  recover-projects
      Attempt up to 100 due deletion intents within a 50-second storage budget,
      oldest retry first. The next tick starts on the 60-second cadence.

  purge [--owner <id>] [--confirm <ownerId>] [--dry-run]
      Purge every tenant whose storage tombstone is due, or only --owner: plan the
      tenants/<ownerId>/repos and /lfs prefixes, tombstone each manifest, then
      delete. Above 10 000 objects an owner is skipped unless --confirm names it.
      An owner whose user row still exists is reported and skipped, never purged.

  restore --project <id> --owner <id> [--operator <name>] [--dry-run]
          [--generation <G> [--confirm-snapshot <sha256>]] [--generation-floor <N>]
  restore --project <id> --owner <id> --list
      Rebuild a repository in the primary from the B2 second copy alone (DR1),
      through the read-only restore key (TAU_S3_RESTORE_*). The snapshot is
      found by version listing; by default only the one whose SHA-256 is
      project_git.copied_manifest_sha256 is restored. Another generation needs
      --generation and --confirm-snapshot with the SHA-256 --list prints. Every
      pack, index and LFS object is the version that verifies against its name;
      into an empty prefix the push-log chain comes too. It commits a fresh
      incarnation above the primary's, the snapshot's, Postgres's and any
      --generation-floor generation. Nothing in the primary is deleted or
      overwritten. Refuses an owner with a storage_tombstone row or a tombstone
      marker in the copy. --dry-run prints the plan and writes nothing.

  restore-owner --owner <id> [--operator <name>] [--dry-run]
      restore, with defaults, for every repository of the owner the copy holds
      and Postgres still has as an active project. Prints one line per
      repository; exits 1 when any was refused or failed.

  restore-store --project <id> --owner <id> [--operator <name>]
      The pre-DR1 restore from a bucket in Tau's own layout (a manifest.json and
      the packs it names) at TAU_S3_RESTORE_*: for a store move's copy, not B2.

  retire-lfs [--dry-run]
      First marks unreachable the finalized LFS objects of every project with
      no committed push that nobody has requested for a day (the orphans of a
      refused first backup), one revisions_maintenance.lfs_orphans line per
      project, so their window starts. Then retires every LFS object whose
      unreachable mark is older than the 30-day window and that a fresh walk
      of its repository still does not reach. One read-only lease per project
      that has a candidate; --dry-run lists the candidates, marks nothing and
      hydrates nothing.

  audit-provenance [--project <id>]
      Read-only audit before the attestation backfill (cloud backup admission
      WP11). One line per active project with a committed push: its history by
      record shape (git, tau/2, tau/other), Tau-written, pseudonymous and
      account-naming commits, its push records, those that counted refs they
      did not list, listed tips no longer held, the commits no listed branch or
      tag tip reaches (unlisted: the backfill marks them inferred) and its
      finalized LFS objects live and marked. Then one summary line with the
      totals and the orphaned LFS objects of projects whose push never
      committed. One read-only lease at a time; nothing is written. Output
      carries project ids and counts only. Exits 1 when any repository failed.

  lfs-integrity [--concurrency <n>]
      Read-only inventory of stored LFS checksums. Scope: the reservation rows
      of active projects in this account; no bucket listing, so bytes with no
      row are not seen. HEADs each at its tenant key with ChecksumMode ENABLED
      and counts tenant.equal (stored SHA-256 is the oid), tenant.absent,
      tenant.composite and tenant.different, plus legacy (only the pre-D24
      key), unfinalized (no bytes, upload never finished) and missing (no
      bytes for a finalized reservation). Each different, size-mismatched or
      failed object prints its own revisions_maintenance.lfs_integrity_*
      line (ids, key and digest only); progress every 5000 objects; one
      revisions_maintenance.lfs_integrity summary, which also counts the rows
      left out (skippedOtherAccount, deletedProjectRows). --concurrency HEADs
      in flight, 1-32, default 8. Exits 1 when any object differs or has the
      wrong size, a HEAD failed or the run was stopped. Never scheduled.

  relocate-lfs [--confirm] [--project <id>] [--after <projectId>] [--concurrency <n>]
      Move pre-D24 LFS objects from blobs/ to their owner's tenant key. A dry
      run unless --confirm: every active project in this account with an LFS
      reservation is surveyed with HEADs only and one
      revisions_maintenance.lfs_relocation line per project counts its
      legacyOnly, both, tenantOnly and missing objects. With --confirm each
      project that still holds a legacy key is relocated: each object is copied
      and verified unlocked, under a deadline of 10 s plus 2 s per MiB, then
      rechecked and its legacy key deleted under the owner lock. A tenant copy
      an earlier run left is trusted only when its stored SHA-256 (or, without
      one, its bytes) matches the oid. Projects run --concurrency at a time
      (dry run 1-16, default 4; --confirm exactly 1, since the worker buffers a
      whole object). Safe to rerun; with --confirm each line's resumeAfter,
      passed as --after <projectId>, skips the finished prefix (a dry run gives
      none). A flag given without its value is refused. Ends with one
      revisions_maintenance.lfs_relocation_summary line; exits 1 when any
      project failed or the run was stopped. Never scheduled.

  collect-blobs [--confirm] [--dry-run]
      Delete publication blobs whose reference count is zero, in one bounded batch.
      Above 500 unreferenced blobs the pass deletes nothing unless --confirm.

  mark-erasure --owner <id>
      Record a verified erasure request: the owner's tombstone becomes due now.

  freeze-all --for <seconds> --reason <incident or restore id>
      Freeze every repository at the API (the restore runbook's global freeze,
      DW1): git requests are held up to 5 s, then answered 429 with
      Retry-After: 1. Waits 5 s for every Machine's route cache to see it,
      then up to 16 s for requests in flight, and prints whether they
      drained. The freeze lapses on its own after --for (at most 86400); run
      it again to extend it. Needs REDIS_URL, which only the API app holds:
      run it from an API Machine, not from tau-maintenance.

  thaw-all
      Lift the global freeze.

  status
      Read-only worker liveness. Recovery must complete within 120 seconds;
      each heavy command must complete within 30 hours or be inside a 6-hour
      pass. Prints one revisions_maintenance.liveness JSON line. Runs in any process group, so it answers from an
      app Machine when the maintenance Machine is down.

Run bare, recover-projects, purge-projects, purge, retire-lfs and collect-blobs
are scheduled passes: each
records its start, completion or failure for status and logs one
revisions_maintenance.pass line. Any flag makes it an operator run, which
records nothing.

Environment: DATABASE_URL, the DATABASE_* timeouts and the TAU_S3_* storage
settings (maintenance-environment.config.ts), plus TAU_S3_RESTORE_ENDPOINT,
TAU_S3_RESTORE_BUCKET, TAU_S3_RESTORE_ACCESS_KEY_ID,
TAU_S3_RESTORE_SECRET_ACCESS_KEY and the optional TAU_S3_RESTORE_REGION and
TAU_S3_RESTORE_FORCE_PATH_STYLE for restore, and REDIS_URL for freeze-all.`;

const option = optionValue;

const required = (args: readonly string[], name: string): string => requiredOperand(args, name, usage);

const optionalOperand = (args: readonly string[], name: string): string | undefined =>
  optionalOperandOf(args, name, usage);

const environmentValue = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is required for restore`);
  }
  return value;
};

/**
 * The store the copy lives in. Declared additively as its own `TAU_S3_RESTORE_*`
 * family rather than in `environment.config.ts`, because the API never reads
 * it: only this command does, and only for `restore`. W8 carries the family
 * into the deployment as secrets on the maintenance group.
 */
const restoreAccount = (): StorageAccount => ({
  id: storageAccountIdSchema.parse('tau-restore-source'),
  endpoint: environmentValue('TAU_S3_RESTORE_ENDPOINT'),
  region: process.env['TAU_S3_RESTORE_REGION'] ?? 'auto',
  bucket: environmentValue('TAU_S3_RESTORE_BUCKET'),
  forcePathStyle: process.env['TAU_S3_RESTORE_FORCE_PATH_STYLE'] !== 'false',
  credentials: {
    accessKeyId: environmentValue('TAU_S3_RESTORE_ACCESS_KEY_ID'),
    secretAccessKey: environmentValue('TAU_S3_RESTORE_SECRET_ACCESS_KEY'),
  },
});

/** A whole-number `--flag`, or `undefined` when absent. */
const optionalInteger = (args: readonly string[], name: string): number | undefined => {
  const value = option(args, name);
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`--${name} must be a whole number\n\n${usage}`);
  }
  return parsed;
};

/** The B2 copy through the restore key, guarded to list, head and get. */
const copyReader = (): S3MirrorDestination => {
  const account = restoreAccount();
  return new S3MirrorDestination(
    {
      endpoint: account.endpoint,
      region: account.region,
      bucket: account.bucket,
      forcePathStyle: account.forcePathStyle,
      credentials: account.credentials,
    },
    undefined,
    { readOnly: true },
  );
};

/** What a restore prints: the plan and what it wrote, never object bytes. */
const summary = (result: Awaited<ReturnType<typeof restoreFromCopy>>) => ({
  dryRun: result.manifest === undefined,
  plan: result.plan,
  committedGeneration: result.manifest?.generation,
  incarnation: result.manifest?.incarnation,
  packs: result.packs.length,
  segments: result.segments.length,
  lfs: result.lfs,
});

// oxlint-disable-next-line max-lines-per-function -- one switch over the subcommands; splitting it hides the argument contract
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] ?? '';
  if (command === '' || command === '--help') {
    console.log(usage);
    return;
  }

  const environment = getMaintenanceEnvironment();
  const configService = new ConfigService<MaintenanceEnvironment, true>(environment);
  const driver = new ObjectStorageService(configService);

  if (command === 'status') {
    // Read-only, so exempt from the singleton guard: it must answer from an
    // `app` Machine precisely when the maintenance Machine is gone.
    const liveness = await readMaintenanceLiveness(driver, new Date());
    console.log(JSON.stringify({ event: 'revisions_maintenance.liveness', ...liveness }));
    if (!liveness.ok) {
      process.exitCode = 1;
    }
    return;
  }

  assertSingletonProcessGroup();

  /* eslint-disable @typescript-eslint/naming-convention -- PostgreSQL connection options */
  const client = createPostgresClient(environment.DATABASE_URL, {
    max: maintenanceDatabasePoolMax,
    prepare: false,
    connect_timeout: environment.DATABASE_CONNECT_TIMEOUT_SECONDS,
    idle_timeout: environment.DATABASE_IDLE_TIMEOUT_SECONDS,
    connection: {
      application_name: applicationNameOf('maintenance'),
      statement_timeout: environment.DATABASE_STATEMENT_TIMEOUT_MS,
      lock_timeout: environment.DATABASE_LOCK_TIMEOUT_MS,
      idle_in_transaction_session_timeout: environment.DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    },
  });
  /* eslint-enable @typescript-eslint/naming-convention -- end PostgreSQL options */
  const database = drizzle(client, { schema });
  const report = (line: string): void => {
    console.log(line);
  };
  /** The project of `ownerId`, active and in Tau's own account: the only repositories the copy holds (D26). */
  const copiedLocator = async (projectId: string, ownerId: string) => {
    await assertProjectActive(database, projectId);
    const [held] = await database
      .select({ storageAccountId: project.storageAccountId })
      .from(project)
      .where(and(eq(project.id, projectId), eq(project.ownerId, ownerId)))
      .limit(1);
    if (held === undefined) {
      throw new Error('Project owner not found');
    }
    if (held.storageAccountId !== null) {
      throw new Error('The second copy holds only repositories in the Tau default account');
    }
    return repositoryLocator({ ownerId: storableOwnerId(ownerId), projectId: storableProjectId(projectId) });
  };
  /** `restore-owner`'s step: one repository, reported as one line; false when it was refused or failed. */
  const restoreOneOfOwner = async (copy: S3MirrorDestination, ownerId: string, projectId: string): Promise<boolean> => {
    try {
      const result = await restoreFromCopy({
        database,
        copy,
        primary: new S3RepositoryStore(driver),
        lfs: driver,
        locator: await copiedLocator(projectId, ownerId),
        operator: option(args, 'operator') ?? 'operator',
        dryRun: args.includes('--dry-run'),
        report,
      });
      await writeLine(JSON.stringify({ event: 'revisions_maintenance.restore', projectId, ...summary(result) }));
      return true;
    } catch (error) {
      await writeLine(
        JSON.stringify({
          event: 'revisions_maintenance.restore_refused',
          projectId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return false;
    }
  };
  /* The loop runs each subcommand bare; that form alone is the scheduled pass
     `status` judges. A flagged run is an operator's and leaves no record. */
  const pass = async <T>(scheduled: ScheduledMaintenanceCommand, run: () => Promise<T>): Promise<T> =>
    args.length === 1 ? recordMaintenancePass({ store: driver, command: scheduled, run, report }) : run();
  /** The orphan sweep (cloud backup admission WP12) that starts the window `retireDueLfsObjects` then measures. */
  const markOrphans = async (now: Date): Promise<void> => {
    for await (const outcome of markOrphanedLfsObjects({ database }, { now })) {
      // oxlint-disable-next-line no-await-in-loop -- report with backpressure.
      await writeLine(JSON.stringify({ event: 'revisions_maintenance.lfs_orphans', ...outcome }));
    }
  };

  try {
    switch (command) {
      case 'worker': {
        const stop = new AbortController();
        const stopWorker = (): void => {
          stop.abort();
        };
        process.once('SIGTERM', stopWorker);
        process.once('SIGINT', stopWorker);
        try {
          if (environment.TAU_MAINTENANCE_STANDBY) {
            await holdInStandby({
              signal: stop.signal,
              report,
              checks: {
                /* A release can restart Postgres as this Machine boots: retry a refused
                   connection briefly so it does not exit and fail the deploy's check. */
                database: retryingCheck(async () => client`select 1`, { attempts: 3, retryDelay: 2000 }),
                privateStorage: async () => readMaintenanceLiveness(driver, new Date()),
                publicStorage: async () => driver.headProbeObject(AbortSignal.timeout(5000)),
              },
            });
            break;
          }
          await runMaintenanceWorker({
            signal: stop.signal,
            reportFailure: (lane, error) => {
              report(
                JSON.stringify({
                  event: 'revisions_maintenance.failure',
                  lane,
                  error: error instanceof Error ? error.name : 'MaintenanceError',
                }),
              );
            },
            recover: async () => {
              let details = { pending: 0, oldestPendingAge: 0 };
              await recordMaintenancePass({
                store: driver,
                command: 'recover-projects',
                report,
                details: () => details,
                run: async () => {
                  details = await recoverProjectDeletions({
                    database,
                    store: new S3RepositoryStore(driver),
                    signal: stop.signal,
                  });
                },
              });
            },
            heavy: async () => {
              stop.signal.throwIfAborted();
              await pass('purge-projects', async () => {
                for await (const outcome of purgeDeletedProjects({
                  database,
                  driver,
                  store: new S3RepositoryStore(driver),
                  releasePublicationReferences: releaseDeletedProjectPublicationReferences,
                })) {
                  // oxlint-disable-next-line no-await-in-loop -- report with backpressure.
                  await writeLine(JSON.stringify(outcome));
                  stop.signal.throwIfAborted();
                }
              });
              stop.signal.throwIfAborted();
              await pass('purge', async () => {
                for await (const outcome of purgeTombstonedTenants({ database, driver, report: writeLine })) {
                  // oxlint-disable-next-line no-await-in-loop -- report with backpressure.
                  await writeLine(JSON.stringify(outcome));
                  stop.signal.throwIfAborted();
                }
              });
              stop.signal.throwIfAborted();
              await pass('retire-lfs', async () => {
                await markOrphans(new Date());
                stop.signal.throwIfAborted();
                for await (const outcome of retireDueLfsObjects(
                  { database, store: new S3RepositoryStore(driver), storage: driver },
                  { now: new Date() },
                )) {
                  // oxlint-disable-next-line no-await-in-loop -- report with backpressure.
                  await writeLine(JSON.stringify(outcome));
                  stop.signal.throwIfAborted();
                }
              });
              stop.signal.throwIfAborted();
              await pass('collect-blobs', async () => {
                await collectZeroCountBlobs({ database, driver, report });
              });
              stop.signal.throwIfAborted();
              // Resend delivery events are kept 90 days (email bounce blueprint D6); one bounded batch a day.
              const reaped = await reapExpiredEmailEvents(database, {
                now: new Date(),
                limit: 50_000,
              });
              await writeLine(
                JSON.stringify({
                  event: 'revisions_maintenance.email_events_reaped',
                  ...reaped,
                }),
              );
              stop.signal.throwIfAborted();
              // Tau Desktop's rotated refresh tokens (desktop sign-in DSI-10): dead families whole, expired rows of
              // live ones, never a live family's earliest row (the 90-day cap counts from it); one bounded batch a day.
              const desktopTokens = await pruneDesktopRefreshTokens(database, { now: new Date(), limit: 10_000 });
              await writeLine(
                JSON.stringify({
                  event: 'revisions_maintenance.desktop_refresh_tokens_pruned',
                  ...desktopTokens,
                }),
              );
            },
          });
        } finally {
          process.removeListener('SIGTERM', stopWorker);
          process.removeListener('SIGINT', stopWorker);
        }
        break;
      }
      case 'recover-projects': {
        let details = { pending: 0, oldestPendingAge: 0 };
        await recordMaintenancePass({
          store: driver,
          command: 'recover-projects',
          report,
          details: () => details,
          run: async () => {
            details = await recoverProjectDeletions({ database, store: new S3RepositoryStore(driver) });
          },
        });
        console.log(JSON.stringify(details));
        break;
      }
      case 'purge-projects': {
        const projectId = option(args, 'project');
        if (projectId === undefined && args.length !== 1) {
          throw new Error('Project purge flags require --project');
        }
        await pass('purge-projects', async () => {
          if (projectId === undefined) {
            for await (const outcome of purgeDeletedProjects({
              database,
              driver,
              store: new S3RepositoryStore(driver),
              releasePublicationReferences: releaseDeletedProjectPublicationReferences,
            })) {
              // oxlint-disable-next-line no-await-in-loop -- report with backpressure.
              await writeLine(JSON.stringify(outcome));
            }
          } else {
            const outcome = await purgeDeletedProject({
              database,
              driver,
              store: new S3RepositoryStore(driver),
              releasePublicationReferences: releaseDeletedProjectPublicationReferences,
              projectId: storableProjectId(projectId),
              dryRun: args.includes('--dry-run'),
              ...(option(args, 'confirm-plan') === undefined
                ? {}
                : {
                    confirmation: {
                      ownerId: storableOwnerId(required(args, 'confirm-owner')),
                      projectId: storableProjectId(required(args, 'confirm-project')),
                      fingerprint: required(args, 'confirm-plan'),
                    },
                  }),
            });
            await writeLine(JSON.stringify(outcome));
          }
        });
        break;
      }
      case 'purge': {
        await pass('purge', async () => {
          for await (const outcome of purgeTombstonedTenants({
            database,
            driver,
            report: writeLine,
            dryRun: args.includes('--dry-run'),
            ...(option(args, 'owner') === undefined ? {} : { ownerIds: [required(args, 'owner')] }),
            ...(option(args, 'confirm') === undefined ? {} : { confirmOwnerId: required(args, 'confirm') }),
          })) {
            // oxlint-disable-next-line no-await-in-loop -- backpressure bounds backlog output
            await writeLine(JSON.stringify(outcome));
          }
        });
        break;
      }
      case 'restore': {
        const projectId = required(args, 'project');
        const ownerId = required(args, 'owner');
        const locator = await copiedLocator(projectId, ownerId);
        const copy = copyReader();
        try {
          if (args.includes('--list')) {
            for (const snapshot of await listCopySnapshots({ database, copy, locator })) {
              // oxlint-disable-next-line no-await-in-loop -- backpressure bounds operator output
              await writeLine(JSON.stringify({ event: 'revisions_maintenance.restore_snapshot', ...snapshot }));
            }
            break;
          }
          const generation = optionalInteger(args, 'generation');
          const generationFloor = optionalInteger(args, 'generation-floor');
          const confirmSnapshot = option(args, 'confirm-snapshot');
          const result = await restoreFromCopy({
            database,
            copy,
            primary: new S3RepositoryStore(driver),
            lfs: driver,
            locator,
            operator: option(args, 'operator') ?? 'operator',
            dryRun: args.includes('--dry-run'),
            ...(generation === undefined ? {} : { generation }),
            ...(generationFloor === undefined ? {} : { generationFloor }),
            ...(confirmSnapshot === undefined ? {} : { confirmSnapshot }),
            report,
          });
          console.log(JSON.stringify({ event: 'revisions_maintenance.restore', projectId, ...summary(result) }));
        } finally {
          copy.destroy();
        }
        break;
      }
      case 'restore-owner': {
        const ownerId = required(args, 'owner');
        const copy = copyReader();
        let failed = 0;
        try {
          for (const projectId of await copiedProjects(copy, storableOwnerId(ownerId))) {
            // oxlint-disable-next-line no-await-in-loop -- one repository at a time
            failed += (await restoreOneOfOwner(copy, ownerId, projectId)) ? 0 : 1;
          }
        } finally {
          copy.destroy();
        }
        if (failed > 0) {
          process.exitCode = 1;
        }
        break;
      }
      case 'restore-store': {
        const projectId = required(args, 'project');
        const ownerId = required(args, 'owner');
        await assertProjectActive(database, projectId);
        const [held] = await database
          .select({ storageAccountId: project.storageAccountId })
          .from(project)
          .where(and(eq(project.id, projectId), eq(project.ownerId, ownerId)))
          .limit(1);
        if (held === undefined) {
          throw new Error('Project owner not found');
        }
        if (held.storageAccountId !== null && held.storageAccountId !== driver.account.id) {
          throw new Error('Restore storage account unavailable');
        }
        const primary = new S3RepositoryStore(driver);
        const source = new S3RepositoryStore(driver.forAccount(restoreAccount()));
        const result = await restoreRepository({
          source,
          primary,
          database,
          locator: repositoryLocator({
            ownerId: storableOwnerId(ownerId),
            projectId: storableProjectId(projectId),
            ...(held.storageAccountId === null
              ? {}
              : { accountId: storageAccountIdSchema.parse(held.storageAccountId) }),
          }),
          operator: option(args, 'operator') ?? 'operator',
          report,
        });
        console.log(JSON.stringify(result));
        break;
      }
      case 'retire-lfs': {
        const now = new Date();
        if (args.includes('--dry-run')) {
          /* The same predicate `retireDueLfsObjects` selects on, imported
             rather than restated: nothing is hydrated and nothing is deleted. */
          let cursor: { projectId: string; oid: string } | undefined;
          for (;;) {
            // oxlint-disable-next-line no-await-in-loop -- bounded keyset pages for operator output
            const due = await database
              .select({ projectId: projectGitLfsObject.projectId, oid: projectGitLfsObject.oid })
              .from(projectGitLfsObject)
              .where(
                and(
                  dueCondition(now, lfsRetirementWindowMilliseconds),
                  cursor === undefined
                    ? undefined
                    : or(
                        gt(projectGitLfsObject.projectId, cursor.projectId),
                        and(
                          eq(projectGitLfsObject.projectId, cursor.projectId),
                          gt(projectGitLfsObject.oid, cursor.oid),
                        ),
                      ),
                ),
              )
              .orderBy(asc(projectGitLfsObject.projectId), asc(projectGitLfsObject.oid))
              .limit(500);
            if (due.length === 0) {
              break;
            }
            cursor = due.at(-1)!;
            // oxlint-disable-next-line no-await-in-loop -- backpressure bounds dry-run output
            await writeLine(JSON.stringify(due));
          }
          break;
        }
        await pass('retire-lfs', async () => {
          await markOrphans(now);
          for await (const outcome of retireDueLfsObjects(
            { database, store: new S3RepositoryStore(driver), storage: driver },
            { now },
          )) {
            // oxlint-disable-next-line no-await-in-loop -- backpressure bounds backlog output
            await writeLine(JSON.stringify(outcome));
          }
        });
        break;
      }
      case 'audit-provenance': {
        const store = new S3RepositoryStore(driver);
        const admission = new LeaseAdmission({
          readFreeBytes: async () => {
            const { bavail, bsize } = await statfs(tmpdir());
            return bavail * bsize;
          },
        });
        const locatorOf = (target: AuditTarget) => {
          if (target.storageAccountId !== null && target.storageAccountId !== driver.account.id) {
            /* A backstop: the audit's query is already scoped to this account (M4 review M3). */
            throw new ProjectInAnotherStorageAccountError();
          }
          return repositoryLocator({
            ownerId: storableOwnerId(target.ownerId),
            projectId: storableProjectId(target.projectId),
            ...(target.storageAccountId === null
              ? {}
              : { accountId: storageAccountIdSchema.parse(target.storageAccountId) }),
          });
        };
        const projectOperand = optionalOperand(args, 'project');
        // A project stored under an older id is audited like any other, so the operand reads as a stored name does.
        const projectId = projectOperand === undefined ? undefined : storedProjectIdSchema.parse(projectOperand);
        for await (const line of auditProvenance(
          {
            database,
            hydrate: async (target) => {
              const locator = locatorOf(target);
              const admitted = await hydrateAdmittedLease({
                store,
                locator,
                ownerId: locator.ownerId,
                admission,
              });
              return {
                directory: admitted.lease.directory,
                manifest: admitted.lease.manifest,
                release: async () => admitted.release(),
              };
            },
            readSegment: async (target, key) =>
              new Uint8Array(await buffer(await store.getObject(locatorOf(target), key))),
          },
          { accountId: driver.account.id, ...(projectId === undefined ? {} : { projectId }) },
        )) {
          // oxlint-disable-next-line no-await-in-loop -- backpressure bounds audit output
          await writeLine(JSON.stringify({ event: 'revisions_maintenance.provenance_audit', ...line }));
          if (line.kind === 'summary' && line.failed > 0) {
            process.exitCode = 1;
          }
        }
        break;
      }
      case 'lfs-integrity': {
        const concurrency = parseLfsIntegrityConcurrency(optionalOperand(args, 'concurrency'));
        const stop = new AbortController();
        const stopInventory = (): void => {
          stop.abort();
        };
        process.once('SIGTERM', stopInventory);
        process.once('SIGINT', stopInventory);
        try {
          const summary = await inventoryLfsIntegrity(
            {
              pages: activeLfsReservationPages(database, { accountId: driver.account.id }),
              storage: driver,
              exclusions: async () => lfsIntegrityExclusions(database, { accountId: driver.account.id }),
            },
            { concurrency, report: writeLine, signal: stop.signal },
          );
          if (summary.tenant.different > 0 || summary.sizeMismatch > 0 || summary.errors > 0 || summary.interrupted) {
            process.exitCode = 1;
          }
        } finally {
          process.removeListener('SIGTERM', stopInventory);
          process.removeListener('SIGINT', stopInventory);
        }
        break;
      }
      case 'relocate-lfs': {
        const confirm = args.includes('--confirm');
        const concurrency = parseLfsRelocationConcurrency(optionalOperand(args, 'concurrency'), confirm);
        const after = optionalOperand(args, 'after');
        const projectId = optionalOperand(args, 'project');
        const stop = new AbortController();
        const stopRelocation = (): void => {
          stop.abort();
        };
        process.once('SIGTERM', stopRelocation);
        process.once('SIGINT', stopRelocation);
        try {
          const summary = await relocateLegacyLfsInventory(
            {
              projects: lfsRelocationProjects(
                activeLfsReservationPages(database, {
                  accountId: driver.account.id,
                  ...(after === undefined ? {} : { after }),
                  ...(projectId === undefined ? {} : { projectId: storableProjectId(projectId) }),
                }),
              ),
              storage: driver,
              relocate: async (target) => relocateLegacyLfsObjects({ database, storage: driver }, target),
            },
            { confirm, concurrency, report: writeLine, signal: stop.signal },
          );
          if (summary.failed.length > 0 || summary.interrupted) {
            process.exitCode = 1;
          }
        } finally {
          process.removeListener('SIGTERM', stopRelocation);
          process.removeListener('SIGINT', stopRelocation);
        }
        break;
      }
      case 'collect-blobs': {
        const result = await pass('collect-blobs', async () =>
          collectZeroCountBlobs({
            database,
            driver,
            report,
            confirm: args.includes('--confirm'),
            dryRun: args.includes('--dry-run'),
          }),
        );
        console.log(JSON.stringify(result));
        break;
      }
      case 'mark-erasure': {
        /*
         * The one writer of `erasure`, and it exists only here: a verified
         * erasure request removes the 30-day wait, so it is an operator action
         * by construction rather than by an authorization check (D10, D31).
         */
        const ownerId = required(args, 'owner');
        const live = await liveOwnerIds(database, [ownerId]);
        if (live.size > 0) {
          // The same gate the purge applies: a live account is never given a
          // due tombstone, whatever its erasure paperwork says.
          throw new Error(`'${ownerId}' still has a user row: delete the account before recording its erasure.`);
        }
        const at = new Date();
        const marked = await database
          .update(storageTombstone)
          .set({ erasure: true, purgeAfter: at })
          .where(eq(storageTombstone.ownerId, ownerId))
          .returning({ ownerId: storageTombstone.ownerId, purgeAfter: storageTombstone.purgeAfter });
        if (marked.length === 0) {
          // Never creates a tombstone: the row is written when the account is
          // deleted, and marking one that does not exist would aim the purge at
          // a live tenant.
          throw new Error(`No storage tombstone for '${ownerId}': the account must be deleted before its erasure.`);
        }
        console.log(JSON.stringify(marked));
        break;
      }
      case 'freeze-all': {
        const forSeconds = parseFreezeSeconds(option(args, 'for'));
        const reason = required(args, 'reason');
        if (environment.REDIS_URL === undefined) {
          // The tau-maintenance app holds no Redis (DC4); an API Machine has the URL and this command.
          throw new Error('freeze-all needs REDIS_URL for the in-flight registry: run it from an API Machine');
        }
        const redis = new Redis(environment.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 3 });
        await redis.connect();
        const registry = new RedisInFlightRegistry(redis);
        try {
          console.log(JSON.stringify(await freezeEverything({ database, registry, reason, forSeconds })));
        } finally {
          registry.close();
          await redis.quit();
        }
        break;
      }
      case 'thaw-all': {
        console.log(JSON.stringify(await thawEverything(database)));
        break;
      }
      default: {
        throw new Error(`Unknown command '${command}'\n\n${usage}`);
      }
    }
  } finally {
    await client.end();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Maintenance command failed');
  process.exitCode = 1;
}
