/**
 * Slug ↔ `proj_` id resolution for the `/w/{workspaceSlug}/{projectSlug}` route
 * grammar (blueprint D4/D5/D11).
 *
 * Both directions read the discovery listing, which already carries each
 * project's slugs (L1), so an external directory rename corrects itself on the
 * next listing refresh (D8) without any extra bookkeeping. Matching is
 * case-insensitive because the filesystems Tau targets are (F3), and the
 * project slug is the literal directory basename — Tau slugifies only the names
 * it generates.
 */

import type { WorkingCopyId, ProjectId } from '@taucad/project-core/project-id';
import { useEffect, useRef, useState } from 'react';
import { idPrefix } from '@taucad/types/constants';
import { useProjects } from '#hooks/use-projects.js';
import type { ProjectListItem } from '@taucad/project-library/types/project-library.types';
import type { ProjectSlugs } from '@taucad/files-ui/utils/project-url.utils';
import { projectUrl, projectUrlOr } from '@taucad/files-ui/utils/project-url.utils';
import { legacyWorkspaceSlugTombstones } from '@taucad/files-ui/filesystem/handle-store';

const equalsFolded = (a: string, b: string): boolean => a.toLocaleLowerCase() === b.toLocaleLowerCase();
const isWorkspaceId = (value: string): boolean => value.startsWith(`${idPrefix.workspace}_`);
const isProjectId = (value: string): boolean => value.startsWith(`${idPrefix.project}_`);

type RouteProject = Pick<ProjectListItem, 'id' | 'projectId' | 'locator' | 'slugs' | 'lastActivityAt' | 'deletedAt'>;

/**
 * Of the copies a project-id segment names, the one the open table opens (project identity blueprint, the open table):
 * the most recently active one outside Trash, or, when every one is in Trash, the most recently active of those, whose
 * route says so and offers its restore. Listing order never decides.
 */
const openTableChoice = (copies: readonly RouteProject[]): WorkingCopyId | undefined => {
  const recentFirst = copies.toSorted(
    (left, right) => right.lastActivityAt - left.lastActivityAt || left.id.localeCompare(right.id),
  );
  return (recentFirst.find((copy) => copy.deletedAt === undefined) ?? recentFirst[0])?.id;
};

/**
 * Resolve a working copy by slug or by the project id it holds, rejecting ambiguous and old engine slugs. A
 * project-id segment is compared with each row's project id, never its working-copy key, which no URL carries (OQ23);
 * when it names several placed copies in the workspace, the open table's rule chooses one, and the route's canonical
 * correction then shows that copy's own slug URL.
 *
 * When every placed copy the segment names is in Trash while this device has a copy of the project in a folder that is
 * away, and none it cannot read, the segment resolves to nothing, so the route's notice asks as the open table does
 * (`planCloudOpen`): a copy outside Trash may be in that folder (N4).
 *
 * @param listing - `projects`: the listing, the Trash included. `awayCopies` and `unknownCopies`: the rows the listing
 * did not list, as it reports them. `retained`: the copy this project-id segment already resolved to while the route
 * stayed on it, kept while it is still among the matches (the canonical correction is a `replaceState`, so the router
 * keeps the project-id segment, and a listing change that made another copy more recent must not switch the open copy
 * mid-session).
 * @param workspaceSegment - The workspace segment: a slug or a workspace id.
 * @param projectSegment - The project segment: a slug or a project id.
 * @returns The working copy's key, or nothing.
 */
export function resolveProjectRoute(
  {
    projects,
    retained,
    awayCopies = [],
    unknownCopies = [],
  }: Readonly<{
    projects: readonly RouteProject[];
    retained?: WorkingCopyId | undefined;
    awayCopies?: ReadonlyArray<Readonly<{ projectId: ProjectId }>>;
    unknownCopies?: ReadonlyArray<Readonly<{ projectId: ProjectId }>>;
  }>,
  workspaceSegment: string,
  projectSegment: string,
): WorkingCopyId | undefined {
  if (legacyWorkspaceSlugTombstones.some((slug) => equalsFolded(slug, workspaceSegment))) {
    return undefined;
  }

  const matches = projects.filter((candidate) => {
    if (!candidate.slugs) {
      return false;
    }
    const workspaceMatches = isWorkspaceId(workspaceSegment)
      ? candidate.locator.backend === 'webaccess' && candidate.locator.workspaceId === workspaceSegment
      : equalsFolded(candidate.slugs.workspaceSlug, workspaceSegment);
    const projectMatches = isProjectId(projectSegment)
      ? candidate.projectId === projectSegment
      : equalsFolded(candidate.slugs.projectSlug, projectSegment);
    return workspaceMatches && projectMatches;
  });
  if (isProjectId(projectSegment)) {
    if (retained !== undefined && matches.some((candidate) => candidate.id === retained)) {
      return retained;
    }
    const ofProject = (copy: Readonly<{ projectId: ProjectId }>): boolean => copy.projectId === projectSegment;
    if (
      matches.length > 0 &&
      matches.every((candidate) => candidate.deletedAt !== undefined) &&
      awayCopies.some((copy) => ofProject(copy)) &&
      !unknownCopies.some((copy) => ofProject(copy))
    ) {
      return undefined;
    }
    return openTableChoice(matches);
  }
  // A folded slug can name different projects or workspaces. Listing order must never decide which copy's session
  // receives the navigation.
  const [only, ...others] = matches;
  return others.some((candidate) => candidate.id !== only?.id) ? undefined : only?.id;
}

/** Resolution outcome. `resolving` must not render a not-found. */
export type SlugResolution<T> =
  | { readonly status: 'resolving' }
  | { readonly status: 'resolved'; readonly value: T }
  | { readonly status: 'not-found' };

/** Canonical slugs for a project id, for redirects and URL correction. */
export function useProjectSlugs(routeKey: WorkingCopyId | undefined): SlugResolution<ProjectSlugs> {
  // Trashed projects still resolve: the route gate owns the "restore" UI.
  const { projects, isLoading } = useProjects({ scope: 'all' });
  if (isLoading) {
    return { status: 'resolving' };
  }
  const slugs = projects.find((candidate) => candidate.id === routeKey)?.slugs;
  return slugs ? { status: 'resolved', value: slugs } : { status: 'not-found' };
}

/**
 * Canonical project URL for surfaces that hold only an id (usage rows, the
 * files browser). Falls back to the library while discovery has not placed the
 * project — never a legacy `/projects/:id` URL (L1).
 */
export function useProjectUrl(routeKey: WorkingCopyId | undefined): string {
  const slugs = useProjectSlugs(routeKey);
  return projectUrlOr(slugs.status === 'resolved' ? slugs.value : undefined);
}

/** The URL the canonical correction last wrote, and the route it wrote it for. */
type WrittenUrl = Readonly<{ routeKey: WorkingCopyId | undefined; url: string }>;

/**
 * Keep the address bar on the open project's canonical URL (D8). A directory
 * renamed outside Tau changes the slug but not the established project ID, so discovery
 * re-points the config and the next listing refresh lands here.
 *
 * @param routeKey - The open project, once resolved.
 * @param suffix - Path appended to the canonical project URL (e.g. `/preview`).
 * @param from - The path the project was resolved from. When given, the correction writes only while the address
 * bar still shows it, or the URL this hook last wrote (a later rename follows, D8): a person who navigated on before
 * the slugs resolved keeps the URL they went to (I2).
 */
export function useCanonicalProjectUrlCorrection(
  routeKey: WorkingCopyId | undefined,
  suffix = '',
  from?: string,
): ProjectSlugs | undefined {
  const canonical = useProjectSlugs(routeKey);
  const canonicalSlugs = canonical.status === 'resolved' ? canonical.value : undefined;
  const target = canonicalSlugs ? `${projectUrl(canonicalSlugs)}${suffix}` : undefined;
  /* `replaceState` is invisible to the router, so after a write the bar shows this path, not `from`. */
  const written = useRef<WrittenUrl | undefined>(undefined);
  useEffect(() => {
    const shown = globalThis.location.pathname;
    /* Only this project's last write: a bar showing another project's corrected URL is the person's (Back). */
    const wrote = written.current;
    const wroteThis = wrote !== undefined && wrote.routeKey === routeKey && shown === wrote.url;
    if (from !== undefined && shown !== from && !wroteThis) {
      return;
    }
    if (target !== undefined && shown !== target) {
      written.current = { routeKey, url: target };
      globalThis.history.replaceState(
        globalThis.history.state,
        '',
        `${target}${globalThis.location.search}${globalThis.location.hash}`,
      );
    }
  }, [target, from, routeKey]);

  return canonicalSlugs;
}

/** The copy a project-id segment resolved to, kept while the segments stay. */
type KeptRoute = Readonly<{ segments: string; id: WorkingCopyId }>;

/**
 * `proj_` id addressed by slug or id segments in the `/w/` grammar. A project-id segment keeps the copy it resolved to
 * for as long as the segments stay and that copy is still among its matches (N1): the open copy never switches under a
 * session because another copy became more recent.
 */
export function useRouteKeyBySlugs(workspaceSlug: string, projectSlug: string): SlugResolution<WorkingCopyId> {
  const { projects, awayCopies, unknownCopies, isLoading } = useProjects({
    scope: 'all',
  });
  const segments = `${workspaceSlug}/${projectSlug}`;
  const [kept, setKept] = useState<KeptRoute | undefined>();
  const retained = kept?.segments === segments ? kept.id : undefined;
  const routeKey = isLoading
    ? undefined
    : resolveProjectRoute({ projects, retained, awayCopies, unknownCopies }, workspaceSlug, projectSlug);
  if (routeKey !== undefined && isProjectId(projectSlug) && retained !== routeKey) {
    /* Derived state, set in render: the next render reads it before any effect could act on another copy. */
    setKept({ segments, id: routeKey });
  }
  if (isLoading) {
    return { status: 'resolving' };
  }
  return routeKey ? { status: 'resolved', value: routeKey } : { status: 'not-found' };
}
