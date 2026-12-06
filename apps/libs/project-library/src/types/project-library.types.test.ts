import { describe, expect, it } from 'vitest';
import { projectIdSchema, projectToManifest } from '@taucad/types';
import { migratedWorkingCopyId, workingCopyIdSchema } from '@taucad/project-core/project-id';
import { projectLibraryEntryToListItem } from '#types/project-library.types.js';
import type { ProjectLibraryEntry } from '#types/project-library.types.js';

const entry: ProjectLibraryEntry = {
  projectId: projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa'),
  manifest: projectToManifest({ name: 'Gearbox', description: '', tags: [], assets: {} }),
  library: {
    workingCopyId: migratedWorkingCopyId(projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa')),
    projectId: projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa'),
    lastActivityAt: 3,
  },
  locator: { backend: 'opfs', storageRootKey: 'opfs:tau', relativeDirectory: '/gearbox' },
};

describe('projectLibraryEntryToListItem', () => {
  it('should name the row project by its project id', () => {
    expect(projectLibraryEntryToListItem(entry).projectId).toBe('proj_aaaaaaaaaaaaaaaaaaaaa');
  });

  it('should key every existing row by its project id, the migrated key (OQ3)', () => {
    expect(projectLibraryEntryToListItem(entry).id).toBe('proj_aaaaaaaaaaaaaaaaaaaaa');
  });

  it("should key a row by its library row's working copy, so a minted key reaches the list (project identity W5)", () => {
    const workingCopyId = workingCopyIdSchema.parse('wc_W5ListedCopyAAAAAAAAA');
    const minted = { ...entry, library: { ...entry.library, workingCopyId } };

    expect(projectLibraryEntryToListItem(minted)).toMatchObject({ id: workingCopyId, projectId: entry.projectId });
  });
});
