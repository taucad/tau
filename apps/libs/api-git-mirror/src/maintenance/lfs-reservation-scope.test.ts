import { describe, expect, it } from 'vitest';
import type { Database } from '@taucad/api-database/owner-lock';
import { exampleId } from '@taucad/ids/testing';
import { storageAccountIdSchema } from '@taucad/api-object-storage/storage-ids';
import { activeLfsReservationPages } from '#maintenance/lfs-reservation-scope.js';

/** The scope's page size: a full page asks for the next one. */
const pageSize = 500;

type Row = { ownerId: string; projectId: string; oid: string; size: number; finalized: boolean };

const reservation = (projectId: string, index: number): Row => ({
  ownerId: 'user_alice',
  projectId,
  oid: index.toString(16).padStart(64, '0'),
  size: 3,
  finalized: true,
});

/** A database that answers each keyset query with the next of `pages`. */
const pagedDatabase = (pages: ReadonlyArray<readonly Row[]>) => {
  const queue = [...pages];
  let queries = 0;
  const chain = {
    from: () => chain,
    innerJoin: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: async () => {
      queries += 1;
      return queue.shift() ?? [];
    },
  };
  return { database: { select: () => chain } as unknown as Database, queries: () => queries };
};

describe('activeLfsReservationPages and rows whose project is not a project repository id', () => {
  it('should page on past a full page whose rows were all set aside', async () => {
    const setAside = Array.from({ length: pageSize }, (_, index) => reservation('bad.project', index));
    const { database, queries } = pagedDatabase([setAside, [reservation('proj_one', 0)]]);

    const pages = await Array.fromAsync(
      activeLfsReservationPages(database, { accountId: exampleId(storageAccountIdSchema, 'tau-default') }),
    );

    expect(pages).toStrictEqual([[reservation('proj_one', 0)]]);
    expect(queries()).toBe(2);
  });

  it('should set aside only the rows that do not parse within a page', async () => {
    const { database } = pagedDatabase([
      [reservation('proj_one', 1), reservation('../escape', 2), reservation('proj_two', 3)],
    ]);

    const pages = await Array.fromAsync(
      activeLfsReservationPages(database, { accountId: exampleId(storageAccountIdSchema, 'tau-default') }),
    );

    expect(pages).toStrictEqual([[reservation('proj_one', 1), reservation('proj_two', 3)]]);
  });
});
