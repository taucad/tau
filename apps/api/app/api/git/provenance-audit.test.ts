import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  project,
  projectDeletion,
  projectGit,
  projectGitLfsObject,
  storageAccount,
  user,
} from '@taucad/api-database/schema';
import * as schema from '@taucad/api-database/schema';
import { databaseReachable } from '@taucad/api-database/testing/database-reachable';
import { manifestFormat } from '@taucad/api-git-core/store/manifest';
import type { Manifest, PushRecord } from '@taucad/api-git-core/store/manifest';
import { auditProvenance } from '#api/git/provenance-audit.js';
import type { AuditSummaryLine, RepositoryAuditLine } from '#api/git/provenance-audit.js';
import { storageAccountIdSchema } from '@taucad/api-object-storage/storage-ids';
import { generateProjectId } from '@taucad/project-core/project-id';
import { storedProjectIdSchema } from '@taucad/project-core/stored-project-id';
import type { StoredProjectId } from '@taucad/project-core/stored-project-id';

/**
 * WP11 end to end over a real PostgreSQL and real bare repositories (the lease is a local directory): a repository
 * line per active project with a committed push, the push log read across a spilled segment, nothing for a deleted
 * project or one in another storage account, and the summary's orphans of a project whose push never committed,
 * narrowed like the repositories. Nothing is written.
 *
 * Needs a migrated database (`pnpm infra:up`, `pnpm db:migrate`).
 */

const databaseUrl = process.env.DATABASE_URL;
const pusher = 'user_PusherAccountIdA12345';
/* The run's storage account: a default-account project (none recorded) is in it. */
const defaultAccount = storageAccountIdSchema.parse('storage-default');

describe.skipIf(!(await databaseReachable(databaseUrl)))('provenance audit (WP11)', () => {
  let client: postgres.Sql;
  let database: ReturnType<typeof drizzle<typeof schema>>;
  const owners: string[] = [];
  const roots: string[] = [];

  beforeAll(() => {
    client = postgres(databaseUrl, { max: 2 });
    database = drizzle(client, { schema });
  });

  afterAll(async () => {
    if (owners.length > 0) {
      await database.delete(projectDeletion).where(inArray(projectDeletion.ownerId, owners));
      await database.delete(user).where(inArray(user.id, owners));
    }
    await client.end();
    await Promise.all(roots.map(async (root) => rm(root, { recursive: true, force: true })));
  });

  const repository = async (): Promise<{ root: string; tips: string[] }> => {
    const root = await mkdtemp(path.join(tmpdir(), 'tau-audit-'));
    roots.push(root);
    const run = (args: string[]): string =>
      execFileSync(
        'git',
        [
          '-c',
          'author.name=Pusher',
          '-c',
          `author.email=${pusher}@users.noreply.tau.new`,
          '-c',
          'committer.name=Tau',
          '-c',
          'committer.email=noreply@tau.new',
          ...args,
        ],
        { cwd: root, encoding: 'utf8' },
      ).trim();
    run(['init', '--quiet', '--bare']);
    const tree = run(['mktree']);
    const first = run(['commit-tree', tree, '-m', 'Imported']);
    const second = run(['commit-tree', tree, '-p', first, '-m', 'Saved']);
    run(['update-ref', 'refs/heads/main', second]);
    return { root, tips: [first, second] };
  };

  const record = (generation: number, tip: string): PushRecord => ({
    generation,
    committedAt: '2026-11-27T00:00:00.000Z',
    committedBy: pusher,
    refs: [{ ref: 'refs/heads/main', tip }],
  });

  const newProject = async (
    generation: number | undefined,
    deleted = false,
    {
      storageAccountId,
      projectId = generateProjectId(),
    }: { storageAccountId?: string; projectId?: StoredProjectId } = {},
  ): Promise<StoredProjectId> => {
    const ownerId = `user-wp11-${randomBytes(6).toString('hex')}`;
    owners.push(ownerId);
    await database.insert(user).values({ id: ownerId, name: 'WP11', email: `${ownerId}@tau.test` });
    if (storageAccountId !== undefined) {
      await database.insert(storageAccount).values({
        id: storageAccountId,
        ownerId,
        provider: 'minio',
        endpoint: 'http://127.0.0.1:9',
        bucket: 'other',
      });
    }
    await database.insert(project).values({
      id: projectId,
      ownerId,
      name: 'audit',
      ...(storageAccountId === undefined ? {} : { storageAccountId }),
    });
    if (generation !== undefined) {
      await database.insert(projectGit).values({ projectId, generation });
    }
    if (deleted) {
      await database.insert(projectDeletion).values({ projectId, ownerId, requestedBy: ownerId });
    }
    return projectId;
  };

  it('should count each repository across a spilled push log', async () => {
    const committed = await newProject(2);
    const orphaned = await newProject(undefined);
    const { root, tips } = await repository();
    await database.insert(projectGitLfsObject).values([
      { projectId: committed, oid: randomBytes(32).toString('hex'), sizeBytes: 5, finalizedAt: new Date() },
      { projectId: orphaned, oid: randomBytes(32).toString('hex'), sizeBytes: 7, finalizedAt: new Date() },
      { projectId: orphaned, oid: randomBytes(32).toString('hex'), sizeBytes: 9, finalizedAt: null },
    ]);
    const manifest: Manifest = {
      format: manifestFormat,
      incarnation: 'audit',
      generation: 2,
      committedAt: '2026-11-27T00:00:00.000Z',
      committedBy: pusher,
      refs: {},
      packs: [],
      pushes: [record(2, tips[1]!)],
      earlierPushes: 'pushes/1-1-segment.json',
      encryption: 'none',
      tombstone: null,
    };
    const segments: string[] = [];
    const hydrated: string[] = [];
    let released = 0;
    const lines: Array<RepositoryAuditLine | AuditSummaryLine> = [];
    for await (const line of auditProvenance(
      {
        database,
        hydrate: async (target) => {
          hydrated.push(target.projectId);
          return {
            directory: root,
            manifest,
            release: async () => {
              released += 1;
            },
          };
        },
        readSegment: async (_target, key) => {
          segments.push(key);
          return new TextEncoder().encode(JSON.stringify({ previous: null, pushes: [record(1, tips[0]!)] }));
        },
      },
      { accountId: defaultAccount, projectId: committed },
    )) {
      lines.push(line);
    }

    expect(hydrated).toStrictEqual([committed]);
    expect(released).toBe(1);
    expect(segments).toStrictEqual(['pushes/1-1-segment.json']);
    expect(lines[0]).toStrictEqual({
      kind: 'repository',
      projectId: committed,
      generation: 2,
      commits: 2,
      shapes: { git: 2, 'tau/2': 0, 'tau/other': 0 },
      tauWritten: 2,
      pseudonymous: 0,
      namesAccount: 2,
      records: 2,
      recordsWithOmitted: 0,
      omittedRefs: 0,
      missingTips: 0,
      unlisted: 0,
      lfs: { live: 1, marked: 0 },
    });
    const summary = lines.at(-1) as AuditSummaryLine;
    expect(summary).toMatchObject({ kind: 'summary', repositories: 1, failed: 0, commits: 2, unlisted: 0 });
    /* `--project` narrows the orphans too: the committed project has none, and the uncommitted one is not named. */
    expect(summary.orphans).toStrictEqual({ projects: 0, unmarked: 0, marked: 0, unmarkedBytes: 0 });
  });

  it('should skip a deleted project and report a lease that fails by its error name alone', async () => {
    const deleted = await newProject(3, true);
    const failing = await newProject(1);
    const lines: Array<RepositoryAuditLine | AuditSummaryLine> = [];
    for (const projectId of [deleted, failing]) {
      // oxlint-disable-next-line no-await-in-loop -- one audit per project, in order
      for await (const line of auditProvenance(
        {
          database,
          hydrate: async () => {
            throw new TypeError(`no lease for ${projectId} at s3://bucket/secret-key`);
          },
          readSegment: async () => new Uint8Array(),
        },
        { accountId: defaultAccount, projectId },
      )) {
        lines.push(line);
      }
    }

    expect(lines.filter((line) => line.kind === 'repository')).toStrictEqual([
      { kind: 'repository', projectId: failing, generation: 1, error: 'TypeError' },
    ]);
  });

  /* M4 review M3: a project in another storage account is outside the run, neither audited nor failed. */
  it('should skip a project in another storage account, in the repositories and the orphan summary', async () => {
    const otherAccount = `storage-wp11-${randomBytes(6).toString('hex')}`;
    const elsewhere = await newProject(2, false, { storageAccountId: otherAccount });
    const orphanedElsewhere = await newProject(undefined, false, { storageAccountId: `${otherAccount}-b` });
    await database.insert(projectGitLfsObject).values({
      projectId: orphanedElsewhere,
      oid: randomBytes(32).toString('hex'),
      sizeBytes: 11,
      finalizedAt: new Date(),
    });
    const hydrated: string[] = [];
    const lines: Array<RepositoryAuditLine | AuditSummaryLine> = [];
    for (const projectId of [elsewhere, orphanedElsewhere]) {
      // oxlint-disable-next-line no-await-in-loop -- one audit per project, in order
      for await (const line of auditProvenance(
        {
          database,
          hydrate: async (target) => {
            hydrated.push(target.projectId);
            throw new Error('not reached');
          },
          readSegment: async () => new Uint8Array(),
        },
        { accountId: defaultAccount, projectId },
      )) {
        lines.push(line);
      }
    }

    expect(hydrated).toStrictEqual([]);
    expect(lines.filter((line) => line.kind === 'repository')).toStrictEqual([]);
    for (const summary of lines.filter((line): line is AuditSummaryLine => line.kind === 'summary')) {
      expect(summary).toMatchObject({
        repositories: 0,
        failed: 0,
        orphans: { projects: 0, unmarked: 0, marked: 0, unmarkedBytes: 0 },
      });
    }
  });

  it('should audit a project stored under an older id, by that id', async () => {
    const older = storedProjectIdSchema.parse(`legacy-repo_${randomBytes(6).toString('hex')}`);
    await newProject(1, false, { projectId: older });
    await database
      .insert(projectGitLfsObject)
      .values({ projectId: older, oid: randomBytes(32).toString('hex'), sizeBytes: 5, finalizedAt: new Date() });
    const { root, tips } = await repository();
    const manifest: Manifest = {
      format: manifestFormat,
      incarnation: 'audit',
      generation: 1,
      committedAt: '2026-11-27T00:00:00.000Z',
      committedBy: pusher,
      refs: {},
      packs: [],
      pushes: [record(1, tips[1]!)],
      earlierPushes: null,
      encryption: 'none',
      tombstone: null,
    };
    const lines: Array<RepositoryAuditLine | AuditSummaryLine> = [];
    for await (const line of auditProvenance(
      {
        database,
        hydrate: async () => ({ directory: root, manifest, release: async () => undefined }),
        readSegment: async () => new Uint8Array(),
      },
      { accountId: defaultAccount, projectId: older },
    )) {
      lines.push(line);
    }

    expect(lines[0]).toMatchObject({ kind: 'repository', projectId: older, commits: 2, lfs: { live: 1, marked: 0 } });
    expect(lines[1]).toMatchObject({ kind: 'summary', repositories: 1, failed: 0 });
  });

  /* `--project` narrows the orphan summary too (M4 review m8). */
  it('should count only the named project’s orphans when one project is audited', async () => {
    const orphaned = await newProject(undefined);
    await newProject(undefined).then(async (other) =>
      database.insert(projectGitLfsObject).values({
        projectId: other,
        oid: randomBytes(32).toString('hex'),
        sizeBytes: 13,
        finalizedAt: new Date(),
      }),
    );
    await database.insert(projectGitLfsObject).values({
      projectId: orphaned,
      oid: randomBytes(32).toString('hex'),
      sizeBytes: 3,
      finalizedAt: new Date(),
    });
    let summary: AuditSummaryLine | undefined;
    for await (const line of auditProvenance(
      {
        database,
        hydrate: async () => {
          throw new Error('not reached');
        },
        readSegment: async () => new Uint8Array(),
      },
      { accountId: defaultAccount, projectId: orphaned },
    )) {
      summary = line.kind === 'summary' ? line : summary;
    }

    expect(summary?.orphans).toStrictEqual({ projects: 1, unmarked: 1, marked: 0, unmarkedBytes: 3 });
  });
});
