/**
 * What a listing tells the library about each working copy beyond its directory (project identity blueprint, library
 * presentation): the copy's own cloud connection, which its row's cloud mark reads (OQ7), and the copies whose folders
 * are away, which a cloud row names (OQ5).
 */
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { projectToManifest } from '@taucad/types';
import type { WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import type { LibraryDiscoveryResult } from '#types/library-discovery.types.js';
import type { ProjectLibraryObjectStore } from '#types/project-library-io.types.js';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';
import { journaledWorkspaceIdSchema } from '#types/journal-ids.js';

const projectP = projectIdSchema.parse(`proj_${'p'.repeat(21)}`);
const projectQ = projectIdSchema.parse(`proj_${'q'.repeat(21)}`);
const listedKey = workingCopyIdSchema.parse(`wc_${'l'.repeat(21)}`);
const awayKey = workingCopyIdSchema.parse(`wc_${'a'.repeat(21)}`);

const listedRow: WorkingCopyRow = {
  backend: 'opfs',
  providerBasePath: 'gearbox',
  workingCopyId: listedKey,
  projectId: projectP,
  origin: 'discovered',
  cloudRemote: false,
};
/* In a folder that is not connected: its root contributes no entries to the pass. */
const awayRow: WorkingCopyRow = {
  backend: 'webaccess',
  workspaceId: testWorkspaceId('w9'),
  providerBasePath: 'twin-shaft',
  workingCopyId: awayKey,
  projectId: projectQ,
  origin: 'cloned',
  unsyncedAtClose: true,
};

const rowsRead = vi.fn(async (): Promise<WorkingCopyRow[]> => [listedRow, awayRow]);
vi.mock('@taucad/files-ui/filesystem/handle-store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listWorkspaces: async () => [{ workspaceId: testWorkspaceId('w9'), name: 'Drive' }],
  getWorkspace: async () => undefined,
  getAllProjectFileSystemConfigs: rowsRead,
}));

const { buildProjectListing, persistentStorageRootKey } = await import('#runtime/project-library-storage.js');

const homeKey = persistentStorageRootKey({ backend: 'opfs' });
/* The Drive folder's root, as a pass names it; its handle is never read here. */
const driveRoot = {
  backend: 'webaccess',
  workspaceId: testWorkspaceId('w9'),
  directoryHandle: mock<FileSystemDirectoryHandle>(),
} as const;
const manifest = projectToManifest({ name: 'Gearbox', description: '', tags: [], assets: {} });
const valid = (projectId: typeof projectP, directory: string) =>
  ({
    status: 'valid',
    projectId,
    manifest,
    locator: { backend: 'opfs', storageRootKey: homeKey, relativeDirectory: directory },
  }) as const;

const worker = {
  getProjectLibraryStates: async () => [
    {
      workingCopyId: listedKey,
      projectId: projectP,
      lastActivityAt: 1,
      locator: { storageRootKey: homeKey, relativeDirectory: 'gearbox' },
    },
  ],
  createProjectLibraryStates: async () => [],
  setProjectLibraryLocators: async () => undefined,
} as unknown as ProjectLibraryObjectStore;

describe('persistentStorageRootKey', () => {
  it('should give a journaled workspace no build minted a key of its own, as before', () => {
    expect(
      persistentStorageRootKey({ backend: 'webaccess', workspaceId: journaledWorkspaceIdSchema.parse('old-folder') }),
    ).toBe('webaccess:old-folder');
    expect(
      persistentStorageRootKey({ backend: 'webaccess', workspaceId: journaledWorkspaceIdSchema.parse('other-folder') }),
    ).toBe('webaccess:other-folder');
  });
});

describe('buildProjectListing', () => {
  const discovery: LibraryDiscoveryResult = {
    roots: [{ status: 'complete', root: { backend: 'opfs' } }],
    entries: [valid(projectP, 'gearbox')],
  };

  it('should carry each listed copy’s own cloud remote, as its row stores it (OQ7)', async () => {
    const recordFiles = mock<Parameters<typeof buildProjectListing>[0]['recordFiles']>();

    const listing = await buildProjectListing({ recordFiles, worker }, discovery, () => []);

    expect(listing.projects).toEqual([expect.objectContaining({ projectId: projectP, cloudRemote: false })]);
  });

  it('should name each copy the pass did not list by its place, from the same row read (OQ5)', async () => {
    rowsRead.mockClear();
    const recordFiles = mock<Parameters<typeof buildProjectListing>[0]['recordFiles']>();

    const listing = await buildProjectListing({ recordFiles, worker }, discovery, () => []);

    expect(listing.awayCopies).toEqual([
      { workingCopyId: awayKey, projectId: projectQ, place: 'Drive/twin-shaft', unsyncedAtClose: true },
    ]);
    expect(listing.unknownCopies).toBeUndefined();
    expect(rowsRead).toHaveBeenCalledOnce();
  });

  it('should call a copy away when the pass found its root inaccessible (OQ5)', async () => {
    const recordFiles = mock<Parameters<typeof buildProjectListing>[0]['recordFiles']>();

    const listing = await buildProjectListing(
      { recordFiles, worker },
      {
        ...discovery,
        roots: [...discovery.roots, { status: 'inaccessible', root: driveRoot, reason: 'prompt' }],
      },
      () => [],
    );

    expect(listing.awayCopies).toEqual([
      { workingCopyId: awayKey, projectId: projectQ, place: 'Drive/twin-shaft', unsyncedAtClose: true },
    ]);
    expect(listing.unknownCopies).toBeUndefined();
  });

  it('should call a copy the pass did not list in a root it read unknown, never away', async () => {
    /* Home was read whole, yet its row is not listed: its directory is invalid, blocked, hidden or gone. Why is not
     * known here, so the copy is not "not connected". */
    const homeKey2 = workingCopyIdSchema.parse(`wc_${'h'.repeat(21)}`);
    const homeRow: WorkingCopyRow = {
      backend: 'opfs',
      providerBasePath: 'twin-shaft',
      workingCopyId: homeKey2,
      projectId: projectQ,
      origin: 'discovered',
    };
    /* A folder that is one folder with Home (OQ10): its directories are listed through Home, which was read. */
    const aliasKey = workingCopyIdSchema.parse(`wc_${'s'.repeat(21)}`);
    const aliasRow: WorkingCopyRow = { ...awayRow, workingCopyId: aliasKey, providerBasePath: 'twin-shaft-2' };
    rowsRead.mockResolvedValueOnce([listedRow, homeRow, aliasRow]);
    const recordFiles = mock<Parameters<typeof buildProjectListing>[0]['recordFiles']>();

    const listing = await buildProjectListing(
      { recordFiles, worker },
      {
        ...discovery,
        roots: [
          ...discovery.roots,
          {
            status: 'inaccessible',
            root: driveRoot,
            reason: 'alias',
            aliasOf: homeKey,
          },
        ],
      },
      () => [],
    );

    expect(listing.awayCopies).toBeUndefined();
    expect(listing.unknownCopies).toEqual([
      { workingCopyId: homeKey2, projectId: projectQ, place: 'Home/twin-shaft' },
      { workingCopyId: aliasKey, projectId: projectQ, place: 'Drive/twin-shaft-2', unsyncedAtClose: true },
    ]);
  });

  /* Re-review N2: a copy whose directory the pass read and found invalid by its bytes is marked, so the open may offer
   * another copy beside it when asked; a read that failed is not. */
  it('should mark an unknown copy whose directory the pass read as invalid, and only by its bytes', async () => {
    const invalidKey = workingCopyIdSchema.parse(`wc_${'i'.repeat(21)}`);
    const unreadableKey = workingCopyIdSchema.parse(`wc_${'u'.repeat(21)}`);
    const homeRowAt = (workingCopyId: typeof invalidKey, providerBasePath: string): WorkingCopyRow => ({
      backend: 'opfs',
      providerBasePath,
      workingCopyId,
      projectId: projectQ,
      origin: 'discovered',
    });
    rowsRead.mockResolvedValueOnce([listedRow, homeRowAt(invalidKey, 'broken'), homeRowAt(unreadableKey, 'locked')]);
    const recordFiles = mock<Parameters<typeof buildProjectListing>[0]['recordFiles']>();
    const locatorAt = (relativeDirectory: string) =>
      ({ backend: 'opfs', storageRootKey: homeKey, relativeDirectory }) as const;

    const listing = await buildProjectListing(
      { recordFiles, worker },
      {
        ...discovery,
        entries: [
          ...discovery.entries,
          { status: 'invalid', locator: locatorAt('broken'), issue: { code: 'manifest-invalid-json', message: 'x' } },
          { status: 'invalid', locator: locatorAt('locked'), issue: { code: 'manifest-unreadable', message: 'busy' } },
        ],
      },
      () => [],
    );

    expect(listing.unknownCopies).toEqual([
      { workingCopyId: invalidKey, projectId: projectQ, place: 'Home/broken', invalid: true },
      { workingCopyId: unreadableKey, projectId: projectQ, place: 'Home/locked' },
    ]);
  });
});
