/*
 * The project a stored record names (TypeScript policy § 14; branded ids blueprint). A project id is strict (`proj_` and
 * 21 letters or digits), but records that name one were read as any text before it had a kind: a chat's `resourceId` in
 * `chat.json`, which other devices write too. The record is rewritten whole on every save, so a name the kind refuses is
 * kept as it was written instead of being read as absent. Its own module, so the loaders of the project id alone do not
 * carry it.
 */
import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';
import { z } from 'zod';
import { projectIdSchema } from '#project-id-schema.js';
import type { ProjectId } from '#project-id-schema.js';

/**
 * A project a stored record names by text that is not a project id: 1 to 4096 characters of any kind. It equals no
 * project's id.
 *
 * @public
 */
export type LegacyProjectId = Id<'LegacyProjectId'>;

/** Validates and brands a {@link LegacyProjectId}. @public */
export const legacyProjectIdSchema: IdSchema<LegacyProjectId> = idSchema(
  opaqueIdFormat({ noun: 'stored project id', maxLength: 4096, alphabet: 'any' }),
);

/** The project a stored record names: a project id, or a {@link LegacyProjectId}. @public */
export type StoredProjectId = ProjectId | LegacyProjectId;

/** Reads a {@link StoredProjectId}. For a record that is written back after it is read. @public */
export const storedProjectIdSchema = z.union([projectIdSchema, legacyProjectIdSchema]);
