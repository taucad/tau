import { describe, expect, it } from 'vitest';
import { projectIdSchema, projectToManifest } from '@taucad/types';
import { migratedWorkingCopyId, workingCopyIdSchema } from '@taucad/project-core/project-id';
import {
  UnknownWorkingCopyError,
  projectLibraryEntryToListItem,
  routeIdOf,
  routeIdOrUndefined,
  routeKeysOf,
} from '#types/project-library.types.js';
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

describe('a route key this realm cannot resolve (W7)', () => {
  const minted = 'wc_NeverReadHereAAAAAAAA';

  it('should answer a minted key no row read here holds as an unknown working copy, never a parse failure', () => {
    expect(() => routeKeysOf(minted)).toThrow(UnknownWorkingCopyError);
    expect(() => routeKeysOf('not a key')).toThrow(expect.objectContaining({ routeKey: 'not a key' }));
  });

  it("should still name a migrated row's keys by its project id", () => {
    expect(routeKeysOf('proj_aaaaaaaaaaaaaaaaaaaaa')).toEqual({
      routeId: 'proj_aaaaaaaaaaaaaaaaaaaaa',
      projectId: 'proj_aaaaaaaaaaaaaaaaaaaaa',
    });
  });

  it('should read the working-copy key from the route key alone, with no row', () => {
    expect(routeIdOf(minted)).toBe(minted);
    expect(routeIdOf('proj_aaaaaaaaaaaaaaaaaaaaa')).toBe('proj_aaaaaaaaaaaaaaaaaaaaa');
    expect(() => routeIdOf('not a key')).toThrow(UnknownWorkingCopyError);
  });

  it('should read the working-copy key without a throw, naming none for a key that is neither shape', () => {
    expect(routeIdOrUndefined(minted)).toBe(minted);
    expect(routeIdOrUndefined('proj_aaaaaaaaaaaaaaaaaaaaa')).toBe('proj_aaaaaaaaaaaaaaaaaaaaa');
    expect(routeIdOrUndefined('not a key')).toBeUndefined();
  });
});
