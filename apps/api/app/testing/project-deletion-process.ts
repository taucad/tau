import process from 'node:process';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '@taucad/api-database/schema';
import { requestProjectDeletion } from '@taucad/api-git-core/project-deletion';
import { assertDeletionDatabase } from '@taucad/api-testing';
import { storableProjectId } from '@taucad/api-git-core/project-repository-id';
import { userIdSchema } from '@taucad/types/user-id';

const connection = assertDeletionDatabase(process.env.DATABASE_URL);
const [projectId, userId] = process.argv.slice(2);
if (!projectId || !userId || !process.send) {
  throw new Error('Deletion crash fixture requires project, owner and IPC.');
}
const client = postgres(connection, { max: 1, prepare: false });
const database = drizzle(client, { schema });
await requestProjectDeletion({
  database,
  projectId: storableProjectId(projectId),
  userId: userIdSchema.parse(userId),
  enabled: true,
});
process.send({ state: 'intent-committed' });
// The parent kills this process before any storage fence or graceful shutdown.
setInterval(() => undefined, 1000);
