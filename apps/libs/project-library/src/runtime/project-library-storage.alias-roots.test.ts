/**
 * A row on a root that is one folder with another (project identity OQ10): the pass lists that root's directories under
 * the other root's key, so the listing and a route's view place the row by the key its directory is listed under, as
 * reconciliation does. Otherwise the row's copy vanishes from both.
 */
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { projectIdSchema, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { projectToManifest } from '@taucad/types';
import type { WorkingCopyRow } from '@taucad/files-ui/filesystem/working-copy-row';
import type { LibraryDiscoveryResult } from '#types/library-discovery.types.js';
import type { ProjectLibraryObjectStore } from '#types/project-library-io.types.js';
import { testWorkspaceId } from '@taucad/files-ui/testing/workspace-id.fixture';

const projectP = projectIdSchema.parse(`proj_${'p'.repeat(21)}`);
const copyKey = workingCopyIdSchema.parse(`wc_${'c'.repeat(21)}`);
/* The row was written through the second workspace row; the pass read the folder through the first. */
const aliasRow: WorkingCopyRow = {
  backend: 'webaccess',
  workspaceId: testWorkspaceId('w2'),
  providerBasePath: 'gearbox',
  workingCopyId: copyKey,
  projectId: projectP,
  origin: 'discovered',
};

vi.mock('@taucad/files-ui/filesystem/handle-store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listWorkspaces: async () => [],
  getAllProjectFileSystemConfigs: async () => [aliasRow],
  getProjectFileSystemConfig: async (key: string) => (key === copyKey ? aliasRow : undefined),
}));

const { buildProjectListing, persistentStorageRootKey, routeDiscoveryView } =
  await import('#runtime/project-library-storage.js');

const listedKey = persistentStorageRootKey({ backend: 'webaccess', workspaceId: testWorkspaceId('w1') });
const aliasKey = persistentStorageRootKey({ backend: 'webaccess', workspaceId: testWorkspaceId('w2') });
const manifest = projectToManifest({ name: 'Gearbox', description: '', tags: [], assets: {} });
const discovery = {
  roots: [
    { status: 'complete', root: { backend: 'webaccess', workspaceId: testWorkspaceId('w1') } },
    {
      status: 'inaccessible',
      root: { backend: 'webaccess', workspaceId: testWorkspaceId('w2') },
      reason: 'alias',
      aliasOf: listedKey,
    },
  ],
  entries: [
    {
      status: 'valid',
      projectId: projectP,
      manifest,
      locator: {
        backend: 'webaccess',
        storageRootKey: listedKey,
        workspaceId: testWorkspaceId('w1'),
        relativeDirectory: 'gearbox',
      },
    },
  ],
} as unknown as LibraryDiscoveryResult;

describe('a row on an alias root (OQ10)', () => {
  it('should be keyed apart from the root its directory is listed under', () => {
    expect(aliasKey).not.toBe(listedKey);
  });

  it('should list the row’s copy under its own key', async () => {
    const state = { workingCopyId: copyKey, projectId: projectP, lastActivityAt: 1 };
    const worker = {
      getProjectLibraryStates: async () => [
        { ...state, locator: { storageRootKey: listedKey, relativeDirectory: 'gearbox' } },
      ],
      createProjectLibraryStates: async () => [],
      setProjectLibraryLocators: async () => undefined,
    } as unknown as ProjectLibraryObjectStore;

    /* Every listed copy has its library row, so no file of its own is read. */
    const recordFiles = mock<Parameters<typeof buildProjectListing>[0]['recordFiles']>();
    const listing = await buildProjectListing({ recordFiles, worker }, discovery, () => []);

    expect(listing.projects.map((entry) => entry.library.workingCopyId)).toEqual([copyKey]);
  });

  it('should show the route the row’s own directory', async () => {
    const view = await routeDiscoveryView(discovery, copyKey);

    /* Marked by the route's key, beside the project id the directory holds (W8). */
    expect(view.entries).toEqual([
      expect.objectContaining({ status: 'valid', projectId: projectP, routeKey: copyKey }),
    ]);
  });
});
