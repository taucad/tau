import { and, eq, exists, lt, notExists, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { DatabaseService } from '@taucad/api-database';
import { lockOwner } from '@taucad/api-database/owner-lock';
import { lockProjectLifecycle, readProjectDeletion } from '@taucad/api-database/project-lifecycle';
import { projectDeletion, projectGit, publication } from '@taucad/api-database/schema';
import { copyPendingOnAdvance } from '@taucad/api-git-mirror/mirror/watermark';
import type { Manifest } from '@taucad/api-git-core/store/manifest';
import type { ProjectId } from '@taucad/project-core/project-id';
import type { UserId } from '@taucad/types/user-id';
import { lfsReachabilityWrites } from '#api/git/lfs-reachability-marks.js';

/** The commit each tag of a manifest names, by the tag's short name. */
const taggedRevisions = (manifest: Manifest): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(manifest.refs).flatMap(([ref, held]) =>
      ref.startsWith('refs/tags/') ? [[ref.slice('refs/tags/'.length), held.peeled ?? held.oid]] : [],
    ),
  );

/**
 * The live publications a manifest leaves stale: its tag names a commit the row does not record, or the row was never
 * materialized.
 *
 * @param projectId - The project.
 * @param manifest - The committed manifest.
 * @returns The condition over `publication`.
 */
const stalePublication = (projectId: ProjectId, manifest: Manifest): SQL => {
  /* Bound once as text: the driver would encode a `jsonb` parameter a second time. */
  const revision = sql`(${JSON.stringify(taggedRevisions(manifest))}::text::jsonb ->> ${publication.tag})`;
  return sql`${publication.projectId} = ${projectId} and ${publication.unpublishedAt} is null and ${revision} is not null
    and (${publication.manifestKey} = '' or ${revision} <> ${publication.revisionId})`;
};

/** What {@link recordCommit} found: recorded, a deleted project (nothing is), or publications to materialize first. */
export type CommitRecord = 'recorded' | 'deleted' | 'publications_stale';

/**
 * Records a committed manifest and the state derived from it in one round trip and one transaction (D19): the
 * generation, the LFS reachability marks, the stored bytes and the derived generation.
 *
 * It is what `recordGeneration` and `derive` of `git.service.ts` write in two transactions, under the same locks in
 * the same order (owner, then project) and the same conditions, which are spelled in the statements because nothing
 * can be decided between them. When a publication is stale only the generation is recorded: the derived generation
 * must not pass a publication that is not materialized, and materializing reads the repository.
 *
 * @param databaseService - The database.
 * @param args - The repository, the committed manifest and the receipt's whole walk of reachable LFS objects.
 * @returns What was found, under the locks.
 */
export const recordCommit = async (
  databaseService: Pick<DatabaseService, 'together'>,
  args: {
    readonly projectId: ProjectId;
    readonly ownerId: UserId;
    readonly manifest: Manifest;
    readonly reachableLfsOids: readonly string[];
  },
): Promise<CommitRecord> => {
  const { projectId, ownerId, manifest } = args;
  const { generation } = manifest;
  const storageBytes = manifest.packs.reduce((total, pack) => total + pack.bytes, 0);
  const stale = stalePublication(projectId, manifest);
  const deleted = sql`(select 1 from ${projectDeletion} where ${projectDeletion.projectId} = ${projectId})`;
  /* False for a slower writer too (review F4): marks and bytes never go backwards. */
  const derivable = and(
    notExists(deleted),
    exists(
      sql`(select 1 from ${projectGit} where ${projectGit.projectId} = ${projectId} and ${projectGit.derivedGeneration} < ${generation})`,
    ),
    notExists(sql`(select 1 from ${publication} where ${stale})`),
  )!;
  const [reachable, unreachable] = lfsReachabilityWrites({
    projectId,
    referenced: args.reachableLfsOids,
    at: new Date(),
    when: derivable,
  });
  const columns = sql.join(
    [projectGit.projectId, projectGit.generation, projectGit.copyPendingSince].map((column) =>
      sql.identifier(column.name),
    ),
    sql`, `,
  );
  const { 2: deletion, 3: waiting } = await databaseService.together([
    async (database) => lockOwner(database, ownerId),
    async (database) => lockProjectLifecycle(database, projectId),
    async (database) => readProjectDeletion(database, projectId),
    async (database) => database.select({ tag: publication.tag }).from(publication).where(stale).limit(1),
    async (database) =>
      database.execute(sql`
        insert into ${projectGit} (${columns})
        select ${projectId}, ${generation}::bigint, now() where ${notExists(deleted)}
        on conflict (${sql.identifier(projectGit.projectId.name)}) do update set
          ${sql.identifier(projectGit.generation.name)} = ${generation}::bigint,
          ${sql.identifier(projectGit.copyPendingSince.name)} = ${copyPendingOnAdvance(generation)},
          ${sql.identifier(projectGit.updatedAt.name)} = now()
        where ${projectGit.generation} < ${generation}::bigint
      `),
    async (database) => reachable?.(database),
    async (database) => unreachable(database),
    async (database) =>
      database
        .update(projectGit)
        .set({
          storageBytes,
          /* `generation` moves with the marker (review F1). */
          generation,
          derivedGeneration: generation,
          copyPendingSince: copyPendingOnAdvance(generation),
          updatedAt: new Date(),
        })
        .where(and(eq(projectGit.projectId, projectId), lt(projectGit.derivedGeneration, generation), derivable)),
  ]);
  return deletion === undefined ? (waiting.length === 0 ? 'recorded' : 'publications_stale') : 'deleted';
};
