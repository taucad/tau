import type { GithubRepositoryId } from '@taucad/revisions';
import type { RevisionId } from '@taucad/project-core/revision-id';
import { formatGitReference } from '@taucad/share/git-reference';
import { formatShareUrl } from '@taucad/share/locator';
import { ShareError } from '@taucad/share/provider';
import { shareOrigin } from '#lib/share-origin.js';
import { shareProviderRegistry, withBrowserShareProviderContext } from '#lib/share-providers.js';

/**
 * Make a link to one version of a project kept on GitHub.
 *
 * The version is opened through the link first, as the person who receives it will, so a version that is not on
 * GitHub yet gives a reason and not a link that does not open. One in a private repository opens for the people who
 * can read the repository and have connected GitHub.
 *
 * @param repositoryId - The project's repository.
 * @param revisionId - The version, by its commit.
 * @returns The link.
 * @throws {ShareError} When the link would not open.
 */
export const createGitVersionLink = async (
  repositoryId: GithubRepositoryId,
  revisionId: RevisionId,
): Promise<string> => {
  const locator = {
    providerId: 'git',
    reference: formatGitReference({
      place: { host: 'github', repositoryId: Number(repositoryId) },
      version: revisionId,
      root: '',
    }),
  };
  const { resolve } = await shareProviderRegistry.load(locator.providerId);
  if (!resolve) {
    throw new ShareError('SHARE_PROVIDER_UNAVAILABLE', 'Links to one version cannot be made here.');
  }
  await withBrowserShareProviderContext(async (context) => resolve({ locator, secrets: {} }, context));
  return formatShareUrl({ origin: shareOrigin(), locator });
};
