/**
 * Import route utilities and derived constants.
 */
import { kernelConfigurations, languageFromExtension } from '@taucad/types/constants';
import type { CodeLanguage } from '@taucad/types';
import { normalizeRepositoryFolder, parseGitHubUrl } from '@taucad/publish-ui/lib/github-url';

/**
 * Map of kernel language to file extension.
 * Derived by inverting languageFromExtension.
 */
// oxlint-disable-next-line unicorn/no-array-reduce -- inverting a mapping
const extensionFromLanguage = Object.entries(languageFromExtension).reduce(
  (accumulator, [extension, language]) => {
    accumulator[language] = `.${extension}`;
    return accumulator;
  },
  {} as Record<CodeLanguage, string>,
);

/**
 * Main file names for each kernel (e.g., 'main.scad', 'main.ts').
 * Derived from kernel configurations.
 */
export const kernelMainFiles = kernelConfigurations.map((config) => config.mainFile);

/**
 * Supported file extensions for kernel files.
 */
export const supportedKernelExtensions = [
  ...new Set(kernelConfigurations.map((config) => extensionFromLanguage[config.language])),
];

/**
 * Native CAD files the project runtime opens through `@taucad/cadmpeg`. The import route runs no runtime, so this
 * mirrors the kernel's extensions; `import.utils.test.ts` holds the two lists equal.
 */
export const nativeCadExtensions = [
  '.sldprt',
  '.catpart',
  '.ipt',
  '.iam',
  '.f3d',
  '.f3z',
  '.fcstd',
  '.3dm',
  '.sat',
  '.sab',
  '.smt',
  '.smb',
  '.pvz',
];

/**
 * Assemblies, which place the other files of a project and so stand for all of it.
 */
export const assemblyExtensions = ['.usda'];

/**
 * Extensions a project's main file may have, the likelier first: an assembly, a kernel source, a source that new
 * projects do not offer, or a native CAD file the project opens as a model.
 */
export const mainFileExtensions = [
  ...assemblyExtensions,
  ...supportedKernelExtensions,
  '.field',
  '.circuit.json',
  ...nativeCadExtensions,
];

/**
 * Whether a path can be a project's main file. Native CAD files are often named in capitals (`PART.SLDPRT`).
 */
export const isMainFileCandidate = (path: string): boolean => {
  const lowerPath = path.toLowerCase();
  return mainFileExtensions.some((extension) => lowerPath.endsWith(extension));
};

/**
 * All file extensions accepted for import (kernel files, native CAD files and common project files).
 */
export const importAcceptedExtensions = [...mainFileExtensions, '.json', '.txt', '.md', '.js', '.jsx'];

/**
 * File accept string for HTML file input elements.
 * Includes .zip for archive uploads.
 */
export const importFileAcceptString = ['.zip', ...importAcceptedExtensions].join(',');

/**
 * GitHub repository info parsed from URL.
 */
export type GitHubRepoInfo = {
  owner: string;
  repo: string;
  ref: string;
  /** Repository folder to import, relative to the repository root; empty imports the whole repository. */
  path: string;
  mainFile: string;
};

/**
 * Normalize a GitHub URL from the path.
 * Browser may normalize https:// to https:/ in URL paths.
 */
export function normalizeGitHubUrl(splatPath: string): string {
  let repoUrl = splatPath;

  // Handle various URL formats and normalize to https://github.com/...

  // Handle fully encoded protocol (https%3A%2F%2F or https%3a%2f%2f)
  if (repoUrl.startsWith('https%3A%2F%2F') || repoUrl.startsWith('https%3a%2f%2f')) {
    repoUrl = repoUrl.replace(/^https%3[Aa]%2[Ff]%2[Ff]/, 'https://');
  }

  if (repoUrl.startsWith('http%3A%2F%2F') || repoUrl.startsWith('http%3a%2f%2f')) {
    repoUrl = repoUrl.replace(/^http%3[Aa]%2[Ff]%2[Ff]/, 'http://');
  }

  // Handle partially encoded colon (https%3A// or https%3a//)
  if (repoUrl.startsWith('https%3A//') || repoUrl.startsWith('https%3a//')) {
    repoUrl = repoUrl.replace(/^https%3[Aa]\/\//, 'https://');
  }

  if (repoUrl.startsWith('http%3A//') || repoUrl.startsWith('http%3a//')) {
    repoUrl = repoUrl.replace(/^http%3[Aa]\/\//, 'http://');
  }

  // Fix URL normalization (browser might normalize https:// to https:/)
  if (repoUrl.startsWith('https:/') && !repoUrl.startsWith('https://')) {
    repoUrl = repoUrl.replace('https:/', 'https://');
  }

  if (repoUrl.startsWith('http:/') && !repoUrl.startsWith('http://')) {
    repoUrl = repoUrl.replace('http:/', 'http://');
  }

  // Handle bare domain (github.com/owner/repo) - add https://
  if (repoUrl.startsWith('github.com/')) {
    repoUrl = `https://${repoUrl}`;
  }

  return repoUrl;
}

/**
 * Resolve the import target from the splat segment and query string.
 *
 * Pure URL parsing with no I/O, so both the route's `clientLoader` and its
 * `meta` can call it. `meta` must not depend on loader data: a `clientLoader`
 * route has none during the server render, and `/import/*` is routinely
 * arrived at cold from an external link whose crawler only sees that render.
 *
 * @param splatPath - The `*` route parameter.
 * @param search - The query string, including its leading `?`.
 * @returns The target, or `undefined` when the splat is not a GitHub repo URL. `?ref=` and `?path=`
 *   take precedence over a ref and folder in a `tree/<ref>/<folder>` splat.
 */
export function resolveGitHubImportTarget(splatPath: string, search: string): GitHubRepoInfo | undefined {
  const parameters = new URLSearchParams(search);
  const mainFile = parameters.get('main') ?? '';

  // No splat: the route renders its "enter a repository" form.
  if (!splatPath) {
    return { owner: '', repo: '', ref: 'main', path: '', mainFile: '' };
  }

  const parsed = parseGitHubUrl(normalizeGitHubUrl(splatPath));
  if (parsed === undefined) {
    return undefined;
  }
  return {
    owner: parsed.owner,
    repo: parsed.repo,
    ref: parameters.get('ref') ?? parsed.ref ?? 'main',
    path: normalizeRepositoryFolder(parameters.get('path') ?? parsed.path),
    mainFile,
  };
}

/**
 * What the import route opens: a GitHub repository, the empty form, or the form holding an address it cannot import.
 *
 * @param splatPath - The `*` route parameter.
 * @param search - The query string, including its leading `?`.
 * @returns The target; `rejectedUrl` names an address that is not a GitHub repository.
 */
export function resolveImportRoute(
  splatPath: string,
  search: string,
): GitHubRepoInfo & { readonly rejectedUrl?: string } {
  return (
    resolveGitHubImportTarget(splatPath, search) ?? {
      owner: '',
      repo: '',
      ref: 'main',
      path: '',
      mainFile: '',
      rejectedUrl: normalizeGitHubUrl(splatPath),
    }
  );
}

/**
 * Document title and description for a resolved import target.
 *
 * @param target - The resolved import target.
 * @returns The title and description strings.
 */
export function describeGitHubImport(target: GitHubRepoInfo): { title: string; description: string } {
  const folder = target.path ? `/${target.path}` : '';
  const repo = `${target.owner}/${target.repo}${folder}${target.ref === 'main' ? '' : ` @ ${target.ref}`}`;
  return {
    title: `Import ${repo} from GitHub into Tau`,
    description: `Import ${repo} from GitHub and open it as a Tau project.`,
  };
}

/**
 * Find the best main file from a list of file paths based on kernel configurations.
 */
export function findMainFile(filePaths: string[]): string | undefined {
  // An assembly names the other files. Of several, the one nearest the top holds the rest.
  const [assembly] = filePaths
    .filter((name) => assemblyExtensions.some((extension) => name.toLowerCase().endsWith(extension)))
    .toSorted((left, right) => left.split('/').length - right.split('/').length);
  if (assembly !== undefined) {
    return assembly;
  }

  // Then, try exact matches for kernel main files (e.g., main.scad, main.ts, main.kcl)
  for (const mainFile of kernelMainFiles) {
    const match = filePaths.find((name) => name === mainFile || name.endsWith(`/${mainFile}`));
    if (match) {
      return match;
    }
  }

  // Otherwise, try to find any file with a supported kernel extension, then a native CAD file
  for (const extension of mainFileExtensions) {
    const match = filePaths.find((name) => name.toLowerCase().endsWith(extension));
    if (match) {
      return match;
    }
  }

  // Fall back to first file if nothing matches
  return filePaths[0];
}

/**
 * Hands the held host grants over to a new host pick (W7.4). Only an import the machine will start
 * takes the hold: a pick it refuses, because another import is in review or being created, is let
 * go itself, so the import in progress keeps the grants it is still reading from.
 *
 * @returns Whether the incoming grants are now the held ones.
 */
export function handOverHostGrants(options: {
  readonly accepted: boolean;
  readonly incoming: readonly string[];
  readonly held: string[];
  readonly release: (grants: readonly string[]) => void;
}): boolean {
  if (!options.accepted) {
    options.release(options.incoming);
    return false;
  }
  options.release(options.held.splice(0, options.held.length, ...options.incoming));
  return true;
}
