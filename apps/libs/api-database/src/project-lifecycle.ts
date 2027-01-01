import { GoneException, NotFoundException } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { Database, OwnerLockTransaction } from '#owner-lock.js';
import { projectDeletion } from '#schema/index.js';

type LifecycleDatabase = Pick<Database, 'select'>;
/* Deletion fences a project by the id its rows hold, older id formats included, so neither id is parsed here. */
type StoredProject = (typeof projectDeletion.$inferSelect)['projectId'];
type StoredOwner = (typeof projectDeletion.$inferSelect)['ownerId'];

export async function readProjectDeletion(
  database: LifecycleDatabase,
  projectId: StoredProject,
): Promise<typeof projectDeletion.$inferSelect | undefined> {
  const [row] = await database.select().from(projectDeletion).where(eq(projectDeletion.projectId, projectId)).limit(1);
  return row;
}

/** Intent is the database fence; never answer this check from the access cache. */
export async function assertProjectActive(
  database: LifecycleDatabase,
  projectId: StoredProject,
  userId?: StoredOwner,
): Promise<void> {
  assertNotDeleted(await readProjectDeletion(database, projectId), userId);
}

/**
 * The decision {@link assertProjectActive} makes, for a caller that read the deletion itself.
 *
 * @param deletion - The project's deletion row, if it has one.
 * @param userId - Who asks; anybody but the owner is told the project does not exist.
 * @throws NotFoundException When it is deleted and somebody other than its owner asks.
 * @throws GoneException `PROJECT_DELETED` when it is deleted.
 */
export function assertNotDeleted(
  deletion: Pick<typeof projectDeletion.$inferSelect, 'ownerId'> | undefined,
  userId?: StoredOwner,
): void {
  if (!deletion) {
    return;
  }
  if (userId !== undefined && userId !== deletion.ownerId) {
    throw new NotFoundException('Project not found');
  }
  throw new GoneException({ code: 'PROJECT_DELETED', message: 'This project has been deleted from the cloud.' });
}

/** Existing publication lock key. Acquire the owner lock first when both are needed. */
export async function lockProjectLifecycle(
  transaction: Pick<Database, 'execute'>,
  projectId: StoredProject,
): Promise<void> {
  await transaction.execute(sql`select pg_advisory_xact_lock(hashtextextended(${projectId}, 0))`);
}

export async function assertActiveProjectLocked(
  transaction: OwnerLockTransaction,
  projectId: StoredProject,
  userId?: StoredOwner,
): Promise<void> {
  await lockProjectLifecycle(transaction, projectId);
  await assertProjectActive(transaction, projectId, userId);
}
