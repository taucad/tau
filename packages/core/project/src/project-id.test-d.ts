import { describe, expectTypeOf, it } from 'vitest';
import type { IdSchema } from '@taucad/ids';
import {
  generateProjectId,
  generateWorkingCopyId,
  migratedWorkingCopyId,
  projectIdSchema,
  workingCopyIdSchema,
} from '@taucad/project-core/project-id';
import type { ProjectId, WorkingCopyId, workingCopyKeysSchema } from '@taucad/project-core/project-id';
import type { z } from 'zod';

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

  it('should not compare a key with a project id, so no code branches on the key shape', () => {
    // @ts-expect-error TS2367: the two kinds have no overlap.
    void (workingCopyId === projectId); // oxlint-disable-line typescript/no-unnecessary-condition -- the misuse under test
  });
});

describe('the schemas and mints', () => {
  it('should declare each schema as its kind', () => {
    expectTypeOf(projectIdSchema).toEqualTypeOf<IdSchema<ProjectId>>();
    expectTypeOf(workingCopyIdSchema).toEqualTypeOf<IdSchema<WorkingCopyId>>();
    expectTypeOf(projectIdSchema.parse('proj_aaaaaaaaaaaaaaaaaaaaa')).toEqualTypeOf<ProjectId>();
    expectTypeOf(generateProjectId()).toEqualTypeOf<ProjectId>();
    expectTypeOf(generateWorkingCopyId()).toEqualTypeOf<WorkingCopyId>();
  });

  it('should convert a project id to a key only through the named conversion', () => {
    expectTypeOf(migratedWorkingCopyId(projectId)).toEqualTypeOf<WorkingCopyId>();
    // @ts-expect-error The conversion takes a project id, not a working-copy key.
    void migratedWorkingCopyId(workingCopyId);
    // @ts-expect-error The conversion takes a parsed project id, not a plain string.
    void migratedWorkingCopyId('proj_aaaaaaaaaaaaaaaaaaaaa');
  });

  it('should read a stored row as both kinds from plain strings', () => {
    expectTypeOf<z.output<typeof workingCopyKeysSchema>>().toEqualTypeOf<{
      workingCopyId: WorkingCopyId;
      projectId: ProjectId;
    }>();
    expectTypeOf<z.input<typeof workingCopyKeysSchema>>().toEqualTypeOf<{ workingCopyId: string; projectId: string }>();
  });
});
