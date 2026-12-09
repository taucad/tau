/**
 * This deployment's API base URL on the file-manager worker's name (project identity OQ11). The worker's authority
 * restores a project directory's missing identity record from the remote whose URL is this deployment's repository
 * URL, and the authority knows no origin of its own: the page reads it from its environment and it travels as a name
 * segment, as Home's engine, safe mode and the `trust` option do, so the worker reads it while its module evaluates.
 * Dependency-free, so the worker imports it without the page's environment module.
 *
 * @module
 */

/** The segment's prefix; the URL follows it percent-encoded, so it holds no `:`. */
const repositorySegmentPrefix = 'repository=';

/**
 * A worker name that carries the API base URL: the segment in front, so the name's last segment stays Home's engine.
 *
 * @param name - The worker's name.
 * @param apiBaseUrl - The deployment's API base URL, or `undefined` when the page has none.
 * @returns The name to start the worker with.
 */
export const withRepositoryApiUrlInWorkerName = (name: string, apiBaseUrl: string | undefined): string =>
  apiBaseUrl === undefined ? name : `${repositorySegmentPrefix}${encodeURIComponent(apiBaseUrl)}:${name}`;

/**
 * The API base URL a worker name carries.
 *
 * @param name - The worker's `self.name`.
 * @returns The URL, or `undefined` for a name without one or with one that does not decode.
 */
export const repositoryApiUrlFromWorkerName = (name: string | undefined): string | undefined => {
  const segment = name?.split(':').find((part) => part.startsWith(repositorySegmentPrefix));
  if (segment === undefined) {
    return undefined;
  }
  try {
    return decodeURIComponent(segment.slice(repositorySegmentPrefix.length));
  } catch {
    return undefined;
  }
};
