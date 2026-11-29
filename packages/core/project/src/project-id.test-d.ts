import { describe, expectTypeOf, it } from 'vitest';
import { assumeProjectId, migratedWorkingCopyId, parseWorkingCopyId } from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId } from '@taucad/project-core/project-id';

declare const projectId: ProjectId;
declare const workingCopyId: WorkingCopyId;

describe('ProjectId and WorkingCopyId', () => {
  it('should not assign to each other implicitly in either direction', () => {
    expectTypeOf<WorkingCopyId>().not.toExtend<ProjectId>();
    expectTypeOf<ProjectId>().not.toExtend<WorkingCopyId>();
    // @ts-expect-error A working-copy key is never a project id.
    const asProject: ProjectId = workingCopyId;
    // @ts-expect-error A project id becomes a key only through migratedWorkingCopyId.
    const asKey: WorkingCopyId = projectId;
    void asProject;
    void asKey;
  });

  it('should not accept a plain string for either', () => {
    expectTypeOf<string>().not.toExtend<ProjectId>();
    expectTypeOf<string>().not.toExtend<WorkingCopyId>();
  });

  it('should still read as strings', () => {
    expectTypeOf<ProjectId>().toExtend<string>();
    expectTypeOf<WorkingCopyId>().toExtend<string>();
  });

  it('should convert a project id to a key only through the named conversion', () => {
    expectTypeOf(migratedWorkingCopyId(projectId)).toEqualTypeOf<WorkingCopyId>();
    // @ts-expect-error The conversion takes a branded project id, not a working-copy key.
    void migratedWorkingCopyId(workingCopyId);
    // @ts-expect-error The conversion takes a branded project id, not a plain string.
    void migratedWorkingCopyId('proj_aaaaaaaaaaaaaaaaaaaaa');
  });

  it('should brand parsed and assumed values', () => {
    expectTypeOf(parseWorkingCopyId('wc_bbbbbbbbbbbbbbbbbbbbb')).toEqualTypeOf<WorkingCopyId>();
    expectTypeOf(assumeProjectId('proj_aaaaaaaaaaaaaaaaaaaaa')).toEqualTypeOf<ProjectId>();
  });
});
