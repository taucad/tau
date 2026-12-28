import { gitVersionMaxBytes, openGitVersion, readGitObjects } from '#git-objects.js';
import { parseGitReference } from '#git-reference.js';
import { ShareError } from '#provider.js';
import type { ShareProvider, ShareProviderDescriptor } from '#provider.js';
import { readBounded } from '#read-bounded.js';
import { repositoryProjectSnapshot } from '#repository-project.js';

/**
 * One exact version of a project, named by its hash.
 *
 * The label names no repository: GitHub answers for any version in a repository's network of forks, so the hash says
 * what the content is and not who published it.
 *
 * @public
 */
export const gitShareProviderDescriptor = {
  id: 'git',
  label: 'Exact version',
  capabilities: ['project.resolve'],
} as const satisfies ShareProviderDescriptor;

/** Opens a `git~` link, and refuses anything but the version it names. @public */
export const gitShareProvider: ShareProvider = {
  descriptor: gitShareProviderDescriptor,
  async resolve({ locator, signal }, context) {
    const { reference } = locator;
    if (locator.providerId !== gitShareProviderDescriptor.id || reference === undefined) {
      throw new ShareError('SHARE_LOCATOR_INVALID', 'This link does not name a version.');
    }
    const target = parseGitReference(reference);
    if (!context.gitVersionUrl) {
      throw new ShareError('SHARE_PROVIDER_UNAVAILABLE', 'Links to one version cannot be opened here.');
    }
    const url = new URL(context.gitVersionUrl);
    url.searchParams.set('reference', reference);
    let response: Response;
    try {
      /* Tau answers for a private project to the people it is shared with, so it has to know who asks. */
      const credentials = target.place.host === 'tau' ? 'include' : 'omit';
      response = await context.fetch(url, { credentials, signal });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw error;
      }
      throw new ShareError('SHARE_PROVIDER_UNAVAILABLE', 'This version could not be reached. Try again.');
    }
    if (response.status === 404) {
      throw new ShareError(
        'SHARE_PROVIDER_UNAVAILABLE',
        target.place.host === 'tau'
          ? 'This version is not in Tau, or its project is not shared with you.'
          : 'This version is not on GitHub, or its repository is private.',
      );
    }
    if (response.status === 413) {
      throw new ShareError('SHARE_ARTIFACT_LIMIT', 'This version is too large to open from a link.');
    }
    if (response.status === 422) {
      throw new ShareError('SHARE_ARTIFACT_INVALID', await response.text());
    }
    if (!response.ok) {
      throw new ShareError('SHARE_PROVIDER_UNAVAILABLE', 'This version could not be loaded. Try again.');
    }
    const objects = await readGitObjects(
      await readBounded(response, { maxBytes: gitVersionMaxBytes, signal }),
      target.version,
    );
    const packed = await context.artifactCodec.pack(repositoryProjectSnapshot(openGitVersion(objects, target)), signal);
    return context.artifactCodec.openArchive(packed.archive, signal);
  },
};
