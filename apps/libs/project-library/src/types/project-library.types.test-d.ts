import { describe, expectTypeOf, it } from 'vitest';
import type { ProjectId, WorkingCopyId } from '@taucad/types';
import type { ProjectListItem } from '#types/project-library.types.js';

describe('ProjectListItem keys', () => {
  it('should key a row by its working copy and name its project separately', () => {
    expectTypeOf<ProjectListItem['id']>().toEqualTypeOf<WorkingCopyId>();
    expectTypeOf<ProjectListItem['projectId']>().toEqualTypeOf<ProjectId>();
  });

  it('should not let one key stand in for the other', () => {
    expectTypeOf<ProjectListItem['id']>().not.toExtend<ProjectId>();
    expectTypeOf<ProjectListItem['projectId']>().not.toExtend<WorkingCopyId>();
  });
});
