/**
 * The id GitHub gives a repository, as a project's remote records it (branded ids ID9d). GitHub mints it as a number;
 * a remote keeps it as decimal text in git's config (`remote.<name>.tauRepositoryId`), the page sends it when it picks
 * a repository, and a remote's name and the Sync region's binding are derived from it. Another system's id, so the
 * format is bounded opaque (F2): decimal digits, as every reader has admitted and every writer has written (`String`
 * of GitHub's positive integer id), at most 64 of them. A recorded value of more digits, which no build wrote, reads as
 * absent like any other value that is not one.
 */

import { idSchema, opaqueIdFormat } from '@taucad/ids';
import type { Id, IdSchema } from '@taucad/ids';

/** A GitHub repository's id, as decimal text. @public */
export type GithubRepositoryId = Id<'GithubRepositoryId'>;

/**
 * A GitHub repository id: 1 to 64 decimal digits.
 *
 * @public
 */
export const githubRepositoryIdSchema: IdSchema<GithubRepositoryId> = idSchema(
  opaqueIdFormat({ noun: 'GitHub repository id', maxLength: 64 }).regex(
    /^\d+$/u,
    'A GitHub repository id holds decimal digits only.',
  ),
);

/**
 * A recorded repository id read on its own: a value no reader admitted (not decimal) reads as absent, as it always did.
 *
 * @param value - The stored text, or `undefined` when none is recorded.
 * @returns The id, or `undefined`.
 *
 * @public
 */
export const readGithubRepositoryId = (value: string | undefined): GithubRepositoryId | undefined => {
  const parsed = githubRepositoryIdSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};
