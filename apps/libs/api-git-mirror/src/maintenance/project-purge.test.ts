import { describe, expect, it } from 'vitest';
import type { Database } from '@taucad/api-database/owner-lock';
import type { RepositoryStore } from '@taucad/api-git-core/store/port';
import type { ObjectStorageService } from '@taucad/api-object-storage';
import { purgeDeletedProjects } from '#maintenance/project-purge.js';

/**
 * A database that answers the pass's keyset query with `pages`, one per call, and finds no receipt for a project it
 * is asked about (`readProjectDeletion`), so a parsed project goes down the ordinary `pending` path.
 */
const pagedDatabase = (pages: ReadonlyArray<ReadonlyArray<{ projectId: string }>>) => {
  const queue = [...pages];
  const keysetQueries: number[] = [];
  const database = {
    select: (columns?: unknown) => ({
      from: () => ({
        where: () =>
          columns === undefined
            ? { limit: async () => [] }
            : {
                orderBy: () => ({
                  limit: async () => {
                    keysetQueries.push(keysetQueries.length);
                    return queue.shift() ?? [];
                  },
                }),
              },
      }),
    }),
  };
  return { database: database as unknown as Database, keysetQueries };
};

/** Neither is reached: a receipt set aside, and one with no due receipt, touch no storage. */
const unusedDriver: Partial<ObjectStorageService> = {};
const unusedStore: Partial<RepositoryStore> = {};

const purge = async (database: Database) =>
  Array.fromAsync(
    purgeDeletedProjects({
      database,
      driver: unusedDriver as ObjectStorageService,
      store: unusedStore as RepositoryStore,
      releasePublicationReferences: async () => 0,
    }),
  );

describe('purgeDeletedProjects and receipts whose project is not a project repository id', () => {
  it('should report each such receipt as pending under its stored projectId and go on with the rest', async () => {
    const { database, keysetQueries } = pagedDatabase([
      [{ projectId: '../escape' }, { projectId: 'proj_one' }, { projectId: 'proj.two' }],
    ]);

    expect(await purge(database)).toStrictEqual([
      { projectId: '../escape', status: 'pending', setAside: true },
      { projectId: 'proj_one', status: 'pending' },
      { projectId: 'proj.two', status: 'pending', setAside: true },
    ]);
    expect(keysetQueries).toHaveLength(2);
  });

  it('should move past a page whose receipts were all set aside', async () => {
    const { database, keysetQueries } = pagedDatabase([[{ projectId: 'a/b' }], [{ projectId: 'proj_three' }]]);

    expect(await purge(database)).toStrictEqual([
      { projectId: 'a/b', status: 'pending', setAside: true },
      { projectId: 'proj_three', status: 'pending' },
    ]);
    expect(keysetQueries).toHaveLength(3);
  });
});
