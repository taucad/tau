import { describe, expect, it } from 'vitest';
import { projectIdSchema } from '@taucad/types';
import { createProjectListItemFixture, migratedProjectListItem } from '#runtime/project-library.fixture.js';

const projectId = 'proj_aaaaaaaaaaaaaaaaaaaaa';

describe('createProjectListItemFixture', () => {
  it('should mint a distinct working-copy key for every row, even of one project', () => {
    const rows = [
      createProjectListItemFixture({ projectId, name: 'One' }),
      createProjectListItemFixture({ projectId, name: 'Two' }),
      createProjectListItemFixture({ projectId: 'proj_bbbbbbbbbbbbbbbbbbbbb', name: 'Three' }),
    ];
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    expect(rows.map((row) => row.projectId)).toEqual([projectId, projectId, 'proj_bbbbbbbbbbbbbbbbbbbbb']);
  });

  it('should mint a key that is never a project id', () => {
    const row = createProjectListItemFixture({ projectId, name: 'One' });
    expect(row.id).not.toBe(projectId);
    expect(projectIdSchema.safeParse(row.id).success).toBe(false);
  });

  it('should refuse a project id that projectIdSchema refuses', () => {
    expect(() => createProjectListItemFixture({ projectId: 'project-1', name: 'One' })).toThrow();
  });

  it('should keep what the test gives it', () => {
    const locator = { backend: 'opfs', storageRootKey: 'opfs:tau', relativeDirectory: '/one' } as const;
    const row = createProjectListItemFixture({ projectId, name: 'One', lastActivityAt: 7, deletedAt: 9, locator });
    expect(row).toMatchObject({ name: 'One', lastActivityAt: 7, deletedAt: 9, locator });
  });
});

describe('migratedProjectListItem', () => {
  it('should be the one row keyed by its project id (OQ3)', () => {
    expect(migratedProjectListItem.id).toBe(migratedProjectListItem.projectId);
    expect(projectIdSchema.safeParse(migratedProjectListItem.id).success).toBe(true);
  });
});
