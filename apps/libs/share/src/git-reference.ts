import { base64url } from 'jose';
import { isSafePathSegment, shareArtifactLimits } from '#artifact.js';
import { ShareError } from '#provider.js';

/**
 * One exact version of a Git repository, as a `git~` link names it:
 * `<place>.<version>[.<path>]`.
 *
 * - The place only says where to ask. `github-<repository id>` survives a rename.
 * - The version is the commit's own hash. What arrives is checked against it, so
 *   a wrong or dishonest place can fail to answer but cannot answer with other content.
 * - The path is the project's folder, in base64url, and is absent for the repository's root.
 *
 * @public
 */
export type GitReference = {
  readonly place: { readonly host: 'github'; readonly repositoryId: number };
  /** The commit's name, 40 lowercase hexadecimal characters. */
  readonly version: string;
  /** The project's folder; `''` is the repository's root. */
  readonly root: string;
};

const referencePattern = /^github-(?<id>[1-9]\d{0,15})\.(?<version>[0-9a-f]{40})(?:\.(?<path>[\w-]+))?$/u;
// eslint-disable-next-line @typescript-eslint/naming-convention -- the platform's own option name.
const strictText = { fatal: true, ignoreBOM: true } as const;
const versionPattern = /^[0-9a-f]{40}$/u;

const fail = (): never => {
  throw new ShareError('SHARE_LOCATOR_INVALID', 'This link does not name a version.');
};

/* Git keeps a name's bytes as they are, so the path is not normalized. */
const isRoot = (root: string): boolean => {
  const segments = root === '' ? [] : root.split('/');
  return (
    root.isWellFormed() &&
    new TextEncoder().encode(root).byteLength <= shareArtifactLimits.maxPathBytes &&
    segments.length <= shareArtifactLimits.maxPathDepth &&
    segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..' && isSafePathSegment(segment))
  );
};

/**
 * Write the reference of a `git~` link.
 *
 * @param reference - The place, version and folder to name.
 * @returns The one spelling of that reference.
 * @throws {ShareError} `SHARE_LOCATOR_INVALID` when a part cannot be named.
 * @public
 */
export const formatGitReference = ({ place, version, root }: GitReference): string => {
  if (
    !Number.isSafeInteger(place.repositoryId) ||
    place.repositoryId <= 0 ||
    !versionPattern.test(version) ||
    !isRoot(root)
  ) {
    return fail();
  }
  const path = root === '' ? '' : `.${base64url.encode(new TextEncoder().encode(root))}`;
  return `${place.host}-${String(place.repositoryId)}.${version}${path}`;
};

/**
 * Read the reference of a `git~` link. Each version has one spelling; any other is refused.
 *
 * @param reference - The text after `git~`.
 * @returns The place, version and folder it names.
 * @throws {ShareError} `SHARE_LOCATOR_INVALID` when it is not one.
 * @public
 */
export const parseGitReference = (reference: string): GitReference => {
  const { id, version, path } = referencePattern.exec(reference)?.groups ?? {};
  if (id === undefined || version === undefined) {
    return fail();
  }
  let root = '';
  if (path !== undefined) {
    try {
      root = new TextDecoder('utf-8', strictText).decode(base64url.decode(path));
    } catch {
      return fail();
    }
  }
  const parsed: GitReference = { place: { host: 'github', repositoryId: Number(id) }, version, root };
  return formatGitReference(parsed) === reference ? parsed : fail();
};
