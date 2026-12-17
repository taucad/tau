import { describe, expect, it } from 'vitest';
import type { ObjectStorageService } from '@taucad/api-object-storage';
import { planTenantPurge } from '#maintenance/purge.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

/** A driver listing `keys` (each 10 bytes) under whatever prefix it is asked for. */
const listing = (keys: readonly string[]): ObjectStorageService =>
  ({
    async *listObjects(args: { keyPrefix: string }) {
      for (const key of keys.filter((each) => each.startsWith(args.keyPrefix))) {
        yield { key, bytes: 10, modifiedAt: undefined };
      }
    },
  }) as unknown as ObjectStorageService;

describe('planTenantPurge and key segments that are not project repository ids', () => {
  it('should fence only the parsed repositories while still counting every object for the prefix delete', async () => {
    const plan = await planTenantPurge(
      listing([
        'user_alice/repos/proj_one/manifest',
        'user_alice/repos/proj.dotted/manifest',
        'user_alice/repos/_lead/packs/a.pack',
        'user_alice/lfs/proj_one/objects/aa',
        'user_alice/lfs/not.an.id/objects/bb',
      ]),
      testUserId('user_alice'),
    );

    expect(plan).toStrictEqual({
      ownerId: 'user_alice',
      prefixes: ['user_alice/repos/', 'user_alice/lfs/'],
      objects: 5,
      bytes: 50,
      projectIds: ['proj_one'],
      projectIdsTruncated: false,
    });
  });
});
