import { describe, expectTypeOf, it } from 'vitest';
import type { ProjectId, WorkingCopyId } from '@taucad/types';
import type { ProjectLibraryEntry, ProjectListItem } from '#types/project-library.types.js';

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

/* Project identity blueprint W2: discovery brands the project id where it reads the identity record, so a library
 * entry arrives with the kind and a row needs no parse of its own; a plain string is refused where the entry is built. */
describe('ProjectLibraryEntry project id', () => {
  it('should carry the project id kind from discovery', () => {
    expectTypeOf<ProjectLibraryEntry['projectId']>().toEqualTypeOf<ProjectId>();
    expectTypeOf<string>().not.toExtend<ProjectLibraryEntry['projectId']>();
  });
});
