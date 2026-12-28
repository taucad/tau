import { describe, expectTypeOf, it } from 'vitest';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';
import type { Project } from '#types/project.types.js';

describe('Project', () => {
  it('should name its row by the working copy it is, never by the project id', () => {
    expectTypeOf<Project['id']>().toEqualTypeOf<WorkingCopyId>();
    expectTypeOf<Project['id']>().not.toExtend<ProjectId>();
    expectTypeOf<ProjectId>().not.toExtend<Project['id']>();
  });
});
