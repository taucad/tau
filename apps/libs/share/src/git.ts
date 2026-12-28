import { gitVersionMaxBytes, openGitVersion, readGitObjects } from '#git-objects.js';
import { parseGitReference } from '#git-reference.js';
import type { GitReference } from '#git-reference.js';
import { ShareError } from '#provider.js';
import type { ShareProvider, ShareProviderContext, ShareProviderDescriptor } from '#provider.js';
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

/** Where a version is asked for: at the project that keeps it, or for GitHub at the route that reads from there. */
const addressOf = (
  { place, version, root }: GitReference,
  reference: string,
  { gitVersionUrl, projectsUrl }: ShareProviderContext,
): URL | undefined => {
  if (place.host === 'tau') {
    const url =
      projectsUrl === undefined ? undefined : new URL(`${projectsUrl}/${place.projectId}/git/versions/${version}`);
    url?.searchParams.set('folder', root);
    return url;
  }
  const url = gitVersionUrl === undefined ? undefined : new URL(gitVersionUrl);
  url?.searchParams.set('reference', reference);
  return url;
};

/** Opens a `git~` link, and refuses anything but the version it names. @public */
export const gitShareProvider: ShareProvider = {
  descriptor: gitShareProviderDescriptor,
  async resolve({ locator, signal }, context) {
    const { reference } = locator;
    if (locator.providerId !== gitShareProviderDescriptor.id || reference === undefined) {
      throw new ShareError('SHARE_LOCATOR_INVALID', 'This link does not name a version.');
    }
    const target = parseGitReference(reference);
    const url = addressOf(target, reference, context);
    if (url === undefined) {
      throw new ShareError('SHARE_PROVIDER_UNAVAILABLE', 'Links to one version cannot be opened here.');
    }
    const ask = async (address: URL, credentials: RequestCredentials): Promise<Response> => {
      try {
        return await context.fetch(address, { credentials, signal });
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          throw error;
        }
        throw new ShareError('SHARE_PROVIDER_UNAVAILABLE', 'This version could not be reached. Try again.');
      }
    };
    /* Tau answers for a private project to the people it is shared with, so it has to know who asks. */
    let response = await ask(url, target.place.host === 'tau' ? 'include' : 'omit');
    if (response.status === 404 && target.place.host === 'github' && context.privateGitVersionUrl !== undefined) {
      /* Not for everybody: GitHub may still answer one of the person's own accounts. */
      const own = new URL(context.privateGitVersionUrl);
      own.searchParams.set('reference', reference);
      response = await ask(own, 'include');
    }
    if (response.status === 401) {
      throw new ShareError(
        'SHARE_AUTH_REQUIRED',
        target.place.host === 'tau'
          ? 'Sign in to open this version. Its project is kept in Tau.'
          : 'This version is not on GitHub, or its repository is private. To open a private one, sign in and connect GitHub.',
      );
    }
    if (response.status === 404) {
      throw new ShareError(
        'SHARE_PROVIDER_UNAVAILABLE',
        target.place.host === 'tau'
          ? 'This version is not in Tau, or its project is not shared with you.'
          : 'This version is not on GitHub, or its repository is private and none of your connected GitHub accounts can read it.',
      );
    }
    if (response.status === 413) {
      throw new ShareError('SHARE_ARTIFACT_LIMIT', 'This version is too large to open from a link.');
    }
    if (response.status === 422 && target.place.host === 'github') {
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
