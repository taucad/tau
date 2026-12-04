/*
 * The project id kind on its own, so the manifest root and the identity record load it without the working-copy
 * kind beside it in `project-id.ts`, which re-exports it as part of `@taucad/project-core/project-id`.
 */
import { idPrefix, idSchema, prefixedIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** The id of a project, as its directory's identity record and the cloud carry it. @public */
export type ProjectId = Id<'ProjectId'>;

/**
 * Validates and brands a project id: `proj_` followed by 21 letters or digits. A working-copy key is refused (I12).
 *
 * @public
 */
export const projectIdSchema: IdSchema<ProjectId> = idSchema(
  prefixedIdFormat({ prefix: idPrefix.project, noun: 'project id' }),
);
