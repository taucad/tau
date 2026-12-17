import { describe, expect, it } from 'vitest';
import type { CopyReader } from '#mirror/destination.js';
import { copiedProjects } from '#maintenance/restore-copy.js';
import { testUserId } from '@taucad/types/testing/user-id.fixture';

/** A copy whose version listing holds `keys`, under whatever prefix it is asked for. */
const copyListing = (keys: readonly string[]): CopyReader =>
  ({
    name: 'b2',
    async *listVersions(prefix: string) {
      for (const key of keys.filter((each) => each.startsWith(prefix))) {
        yield { key, versionId: 'v1', bytes: 1, isHideMarker: false };
      }
    },
  }) as unknown as CopyReader;

describe('copiedProjects and key segments that are not project repository ids', () => {
  it('should list the repositories it can parse and set aside only the others', async () => {
    const copy = copyListing([
      'tenants/user_alice/repos/proj_two/manifests/2',
      'tenants/user_alice/repos/proj.dotted/manifests/1',
      'tenants/user_alice/repos/proj_one/manifests/1',
      'tenants/user_alice/repos/_lead/manifests/1',
      'tenants/user_alice/repos/proj_one/packs/a.pack',
    ]);

    expect(await copiedProjects(copy, testUserId('user_alice'))).toStrictEqual(['proj_one', 'proj_two']);
  });
});
