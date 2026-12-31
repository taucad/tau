import { z } from 'zod';
import { cloudProjectUrl } from '@taucad/project-core/cloud-path';
import type { RevisionId } from '@taucad/project-core/revision-id';
import { formatGitReference } from '@taucad/share/git-reference';
import type { GitReference } from '@taucad/share/git-reference';
import { formatShareUrl } from '@taucad/share/locator';
import { ShareError } from '@taucad/share/provider';
import { ENV } from '#environment.config.js';
import { shareOrigin } from '#lib/share-origin.js';
import { shareProviderRegistry, withBrowserShareProviderContext } from '#lib/share-providers.js';

/** Where a project's versions are kept: a GitHub repository, or Tau. */
export type GitVersionPlace = GitReference['place'];

const versionNameSchema = z.object({ name: z.string() });

/** The name a link gives a version: GitHub knows it by its commit, and Tau by the SHA-256 name of that commit. */
const nameOf = async (place: GitVersionPlace, revisionId: RevisionId): Promise<string> => {
  if (place.host === 'github') {
    return revisionId;
  }
  const url = new URL(cloudProjectUrl(ENV.TAU_API_URL, place.projectId, 'git', 'versions'));
  url.searchParams.set('commit', revisionId);
  let response: Response;
  try {
    response = await fetch(url, { credentials: 'include' });
  } catch {
    throw new ShareError('SHARE_PROVIDER_UNAVAILABLE', 'Tau Cloud could not be reached. Try again.');
  }
  if (response.status === 404) {
    throw new ShareError(
      'SHARE_PROVIDER_UNAVAILABLE',
      'This version is not in Tau Cloud yet. Try again once it is synced.',
    );
  }
  if (!response.ok) {
    throw new ShareError('SHARE_PROVIDER_UNAVAILABLE', 'Tau Cloud cannot make a link to this version.');
  }
  try {
    return versionNameSchema.parse(await response.json()).name;
  } catch {
    throw new ShareError('SHARE_PROVIDER_UNAVAILABLE', 'Tau Cloud gave an answer this app cannot read. Try again.');
  }
};

/**
 * Make a link to one version of a project kept on GitHub or in Tau.
 *
 * The version is opened through the link first, as the person who receives it will, so a version that is not there
 * yet gives a reason and not a link that does not open. The link is no permission: a private repository's opens for
 * the people who can read it and have connected GitHub, and a Tau project's for the people it is shared with.
 *
 * @param place - Where the project is kept.
 * @param revisionId - The version, by its commit.
 * @returns The link.
 * @throws {ShareError} When the link would not open.
 */
export const createGitVersionLink = async (place: GitVersionPlace, revisionId: RevisionId): Promise<string> => {
  const locator = {
    providerId: 'git',
    reference: formatGitReference({ place, version: await nameOf(place, revisionId), root: '' }),
  };
  const { resolve } = await shareProviderRegistry.load(locator.providerId);
  if (!resolve) {
    throw new ShareError('SHARE_PROVIDER_UNAVAILABLE', 'Links to one version cannot be made here.');
  }
  await withBrowserShareProviderContext(async (context) => resolve({ locator, secrets: {} }, context));
  return formatShareUrl({ origin: shareOrigin(), locator });
};
