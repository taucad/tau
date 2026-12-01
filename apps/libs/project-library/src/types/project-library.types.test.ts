import { describe, expect, it } from 'vitest';
import { projectToManifest } from '@taucad/types';
import { projectLibraryEntryToListItem } from '#types/project-library.types.js';
import type { ProjectLibraryEntry } from '#types/project-library.types.js';

const entry: ProjectLibraryEntry = {
  projectId: 'proj_aaaaaaaaaaaaaaaaaaaaa',
  manifest: projectToManifest({ name: 'Gearbox', description: '', tags: [], assets: {} }),
  library: { projectId: 'proj_aaaaaaaaaaaaaaaaaaaaa', lastActivityAt: 3 },
  locator: { backend: 'opfs', storageRootKey: 'opfs:tau', relativeDirectory: '/gearbox' },
};

describe('projectLibraryEntryToListItem', () => {
  it('should name the row project by its project id', () => {
    expect(projectLibraryEntryToListItem(entry).projectId).toBe('proj_aaaaaaaaaaaaaaaaaaaaa');
  });

  it('should key every existing row by its project id, the migrated key (OQ3)', () => {
    expect(projectLibraryEntryToListItem(entry).id).toBe('proj_aaaaaaaaaaaaaaaaaaaaa');
  });
});

describe('projectLibraryEntryToListItem at the discovery boundary', () => {
  it('should parse the entry project id, refusing one that is not a project id', () => {
    expect(() => projectLibraryEntryToListItem({ ...entry, projectId: 'p1' })).toThrow();
  });
});
