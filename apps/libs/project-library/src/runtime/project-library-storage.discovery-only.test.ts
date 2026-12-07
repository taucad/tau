/**
 * A start with no library database lists from discovery alone (desktop resilient startup R7): with no row store, two
 * directories holding one id still list as two valid copies (project identity I1), each under a key derived from its
 * place for the session and never written anywhere. The conflict card that used to stand for the second copy is gone
 * (audit rows 6 and 30).
 */
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { migratedWorkingCopyId, projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { projectToManifest } from '@taucad/types';
import type { LibraryDiscoveryResult } from '#types/library-discovery.types.js';

const { buildDiscoveryOnlyListing, persistentStorageRootKey } = await import('#runtime/project-library-storage.js');

const projectP = projectIdSchema.parse(`proj_${'p'.repeat(21)}`);
const projectQ = projectIdSchema.parse(`proj_${'q'.repeat(21)}`);
const homeKey = persistentStorageRootKey({ backend: 'opfs' });
const manifest = projectToManifest({ name: 'Gearbox', description: '', tags: [], assets: {} });
const valid = (projectId: typeof projectP, directory: string) =>
  ({
    status: 'valid',
    projectId,
    manifest,
    locator: { backend: 'opfs', storageRootKey: homeKey, relativeDirectory: directory },
  }) as const;

describe('buildDiscoveryOnlyListing (no library database)', () => {
  const twoCopies: LibraryDiscoveryResult = {
    roots: [{ status: 'complete', root: { backend: 'opfs' } }],
    entries: [valid(projectP, 'gearbox'), valid(projectP, 'gearbox-copy'), valid(projectQ, 'lone')],
  };

  it('should list two directories holding one id as two valid copies, each under a key of its own (I1)', async () => {
    const recordFiles = mock<Parameters<typeof buildDiscoveryOnlyListing>[0]>();

    const listing = await buildDiscoveryOnlyListing(recordFiles, twoCopies);

    expect(listing.conflicts).toEqual([]);
    const copies = listing.projects.filter((entry) => entry.projectId === projectP);
    expect(copies.map((entry) => entry.locator.relativeDirectory)).toEqual(['gearbox', 'gearbox-copy']);
    const [first, second] = copies.map((entry) => entry.library.workingCopyId);
    expect(first).not.toBe(second);
    for (const key of [first, second]) {
      expect(workingCopyIdSchema.safeParse(key).success).toBe(true);
      expect(key).not.toBe(migratedWorkingCopyId(projectP));
    }
  });

  it('should give a copy the same key for the session and write nothing anywhere', async () => {
    const recordFiles = mock<Parameters<typeof buildDiscoveryOnlyListing>[0]>();

    const once = await buildDiscoveryOnlyListing(recordFiles, twoCopies);
    const again = await buildDiscoveryOnlyListing(recordFiles, twoCopies);

    expect(again.projects.map((entry) => entry.library.workingCopyId)).toEqual(
      once.projects.map((entry) => entry.library.workingCopyId),
    );
    expect(recordFiles.writeFile).not.toHaveBeenCalled();
  });

  it('should keep the key a lone copy’s project id names, as the route without a database reads it', async () => {
    const recordFiles = mock<Parameters<typeof buildDiscoveryOnlyListing>[0]>();

    const listing = await buildDiscoveryOnlyListing(recordFiles, twoCopies);

    expect(listing.projects.find((entry) => entry.projectId === projectQ)?.library.workingCopyId).toBe(
      migratedWorkingCopyId(projectQ),
    );
  });
});
