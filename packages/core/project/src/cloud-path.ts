/*
 * Where a Tau Cloud project is, as a URL (route-key cloud identity charter, D1).
 *
 * Every client-side URL that names a cloud project is built here, and each builder takes the project as a branded
 * `ProjectId`. A working copy's route key (`wc_…`) is a device-local key the cloud has never heard of: it is a
 * `WorkingCopyId` or a plain string, and neither compiles here. A caller holding only a route key resolves it first
 * (`cloudProjectOf` in the app's working-copy rows), and a project it cannot resolve sends nothing.
 *
 * Each builder trims the API origin's trailing slashes once and encodes each path segment once.
 */
import type { ProjectId } from '#project-id-schema.js';

const originOf = (apiBaseUrl: string): string => apiBaseUrl.replace(/\/+$/u, '');

const segmentsOf = (segments: readonly string[]): string =>
  segments.map((segment) => `/${encodeURIComponent(segment)}`).join('');

/**
 * A cloud project's API resource: `/v1/projects/<projectId>`, and any path under it.
 *
 * @param apiBaseUrl - Origin the Tau API is reachable at, with or without a trailing slash.
 * @param projectId - The Tau Cloud project, parsed: a working copy's route key does not type-check.
 * @param segments - Path segments under the project, each encoded once (`'git', 'pushes'`; `'collaborators', email`).
 * @returns The URL, without a query string.
 * @public
 *
 * @example <caption>A project's push records</caption>
 * ```typescript
 * import { cloudProjectUrl } from '@taucad/project-core/cloud-path';
 *
 * cloudProjectUrl('https://api.tau.new/', projectId, 'git', 'pushes');
 * // 'https://api.tau.new/v1/projects/proj_…/git/pushes'
 * ```
 */
export const cloudProjectUrl = (apiBaseUrl: string, projectId: ProjectId, ...segments: readonly string[]): string =>
  `${originOf(apiBaseUrl)}/v1/projects/${encodeURIComponent(projectId)}${segmentsOf(segments)}`;

/**
 * A cloud project's git API resource: `/v1/git/<projectId>`, and any path under it (its refs).
 *
 * @param apiBaseUrl - Origin the Tau API is reachable at, with or without a trailing slash.
 * @param projectId - The Tau Cloud project, parsed: a working copy's route key does not type-check.
 * @param segments - Path segments under the repository, each encoded once (`'refs'`).
 * @returns The URL, without a query string.
 * @public
 */
export const cloudGitUrl = (apiBaseUrl: string, projectId: ProjectId, ...segments: readonly string[]): string =>
  `${originOf(apiBaseUrl)}/v1/git/${encodeURIComponent(projectId)}${segmentsOf(segments)}`;

/**
 * A cloud project's smart-HTTP repository, `/v1/git/<projectId>.git`: what a client clones, fetches and pushes, and
 * what a stock `git clone` is given.
 *
 * @param apiBaseUrl - Origin the Tau API is reachable at, with or without a trailing slash.
 * @param projectId - The Tau Cloud project, parsed: a working copy's route key does not type-check.
 * @returns What git clones, fetches and pushes.
 * @public
 */
export const cloudGitRemoteUrl = (apiBaseUrl: string, projectId: ProjectId): string =>
  `${originOf(apiBaseUrl)}/v1/git/${encodeURIComponent(projectId)}.git`;

/**
 * Whether a git remote URL names a cloud project's repository, on any API origin: its path ends in
 * `/v1/git/<projectId>` or `/v1/git/<projectId>.git`, with or without trailing slashes. A directory carried to another
 * device or deployment still names its project's repository, so the origin is not compared.
 *
 * @param remoteUrl - A remote's URL, as git's config holds it.
 * @param projectId - The Tau Cloud project, parsed: a working copy's route key does not type-check.
 * @returns `true` when the URL names that project's repository.
 * @public
 */
export const isCloudGitRemoteOf = (remoteUrl: string, projectId: ProjectId): boolean =>
  remoteUrl
    .replace(/\/+$/u, '')
    .replace(/\.git$/u, '')
    .endsWith(`/v1/git/${encodeURIComponent(projectId)}`);
