import type { ObjectStorageService, StorageTier } from '@taucad/api-object-storage';
import type { StorageNamespace } from '@taucad/api-object-storage/constants';
import { gitLfsObjectKey } from '#git.constants.js';
import { repositoryLocator } from '#store/locator.js';
import type { ProjectRepositoryId } from '#project-repository-id.js';
import type { UserId } from '@taucad/types/user-id';

/**
 * Where an LFS object's bytes live, and how they get there — the whole of the
 * D24 key layout as plain functions.
 *
 * Deliberately free of any Nest service: the batch endpoint, the retirement
 * pass and the publication materializer all need this answer, and when it lived
 * beside `GitLfsService` the materializer's import closed a cycle through
 * `git.service.ts`. Nothing here may import a service again.
 */

/**
 * Where one large object lives under its owner's tenant prefix (D24), which is
 * what makes purging an account one prefix and moving one to other storage one
 * locator change. The project stays in the key: the reservation, the quota it
 * is counted against and the retirement that deletes it are all per project,
 * and two projects of one owner holding the same `oid` must not share bytes
 * that either of them may retire.
 *
 * Both ids go through `repositoryLocator`, which is where NI14/NI15 put the
 * check: they land verbatim in an object key, so a separator or a traversal is
 * refused there (the owner) or by the project's kind rather than at each call
 * site, and no key can leave its tenant prefix.
 *
 * @param ownerId - The account whose storage holds the object.
 * @param projectId - The project that reserved it.
 * @param oid - git-lfs's own SHA-256 object identity.
 * @returns The key, relative to the `tenants` namespace.
 * @throws RangeError - When the owner id is not a storable identifier.
 */
export const tenantLfsObjectKey = (ownerId: UserId, projectId: ProjectRepositoryId, oid: string): string => {
  const locator = repositoryLocator({ ownerId, projectId });
  return `${locator.ownerId}/lfs/${locator.projectId}/${oid}`;
};

/** A place LFS bytes may be, in the private tier. */
export type LfsObjectLocation = {
  readonly namespace: StorageNamespace;
  readonly key: string;
  readonly tier: StorageTier;
};

/**
 * Where a read looks, in order: the tenant key every upload now lands at, then
 * the pre-D24 per-project key under `blobs/`. The fallback is what keeps data
 * written before the move readable until `relocateLegacyLfsObjects`
 * (`maintenance/lfs-relocation.ts`) has run for that project (W9's handbook step).
 *
 * @param ownerId - The account whose storage holds the object.
 * @param projectId - The project that reserved it.
 * @param oid - git-lfs's own SHA-256 object identity.
 * @returns The tenant location first, the legacy location second.
 */
export const lfsObjectLocations = (
  ownerId: UserId,
  projectId: ProjectRepositoryId,
  oid: string,
): readonly [LfsObjectLocation, LfsObjectLocation] => [
  { namespace: 'tenants', key: tenantLfsObjectKey(ownerId, projectId, oid), tier: 'private' },
  { namespace: 'blobs', key: gitLfsObjectKey(projectId, oid), tier: 'private' },
];

/**
 * Where this project's bytes for `oid` actually are, or `undefined`.
 *
 * The tenant key first, then the legacy one: every upload since D24 lands under
 * the tenant prefix, and a project whose objects predate the move is still
 * served from where its bytes are until the handbook relocates them. Every
 * reader of an LFS object goes through this — the batch endpoint, `verify`, and
 * the publication materializer — so there is one answer to "where are the
 * bytes" rather than one per caller.
 *
 * @param storage - The object-storage driver to read through.
 * @param args - The owner, the project and git-lfs's object identity.
 * @returns The location holding the bytes and their stored length, or `undefined`.
 */
export const resolveLfsObjectLocation = async (
  storage: ObjectStorageService,
  args: {
    readonly ownerId: UserId;
    readonly projectId: ProjectRepositoryId;
    readonly oid: string;
    readonly signal?: AbortSignal;
    readonly checksum?: boolean;
  },
): Promise<{ location: LfsObjectLocation; size: number; etag: string; checksumSha256?: string } | undefined> => {
  for (const location of lfsObjectLocations(args.ownerId, args.projectId, args.oid)) {
    // oxlint-disable-next-line no-await-in-loop -- the legacy key is only read when the tenant key misses
    const stored = await storage.headBlob({
      ...location,
      ...(args.signal === undefined ? {} : { signal: args.signal }),
      ...(args.checksum === true ? { checksum: true } : {}),
    });
    if (stored !== undefined) {
      return {
        location,
        size: stored.size,
        etag: stored.etag,
        ...(stored.checksumSha256 === undefined ? {} : { checksumSha256: stored.checksumSha256 }),
      };
    }
  }
  return undefined;
};
