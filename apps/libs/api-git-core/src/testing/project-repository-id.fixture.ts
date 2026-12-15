/*
 * Project repository ids for tests (testing policy: a fixture parses its kind, never casts). The repository format
 * admits a readable name such as `'p1'` or `'proj_a'` as it is, so a test names the repository it means.
 */
import type { ProjectId } from '@taucad/project-core/project-id';
import { projectRepositoryIdSchema, repositoryIdOfProject } from '#project-repository-id.js';
import type { ProjectRepositoryId } from '#project-repository-id.js';

/**
 * A project repository id, parsed.
 *
 * @param name - A letter or digit, then at most 63 letters, digits, `_` or `-`, such as `'p1'`.
 * @returns The repository id.
 * @throws ZodError - When `name` is not a project repository id: a test that means one never passes such a name.
 */
export const testRepositoryId = (name: string): ProjectRepositoryId => projectRepositoryIdSchema.parse(name);

/**
 * A seeded project as the storage plane names it: the same row, its project id widened to the repository id it is
 * stored under (`repositoryIdOfProject`), for a test that hands the seed to a repository or deletion function.
 *
 * @param seeded - A seed whose project id is a `ProjectId`.
 * @returns The seed, its project id a `ProjectRepositoryId`.
 */
export const repositoryProject = <T extends { readonly projectId: ProjectId }>(
  seeded: T,
): Omit<T, 'projectId'> & { readonly projectId: ProjectRepositoryId } => ({
  ...seeded,
  projectId: repositoryIdOfProject(seeded.projectId),
});
