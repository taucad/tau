/**
 * The product's virtual route grammar, and the only speller of it inside the
 * filesystem authority (charter D10).
 *
 * `/projects/<id>`, `/checkouts/<id>`, `/previews/<instance>` and
 * `/node_modules` are product shape, not router mechanism: filesystem Core
 * Principle 11 calls virtual routes projections, so the generic router must not
 * know the product's URL grammar. Everything that needs to build or classify
 * one of those routes calls in here, and the import-boundary suite's
 * `route-literals` rule fails any other module that spells one.
 *
 * @module
 */

import type { WorkingCopyId } from '@taucad/types';
import type { PathPolicy } from '#types.js';

/**
 * What one virtual path names.
 *
 * `other` covers every path the product grammar does not claim — the workspace
 * root's own children, a test's `/scratch` mount, and `/projects` with no id.
 *
 * @public
 */
export type RouteKind = 'root' | 'project' | 'checkout' | 'preview' | 'node_modules' | 'other';

/**
 * One classified virtual path.
 *
 * @public
 */
export type ParsedRoute = {
  readonly kind: RouteKind;
  /** Route identity: project id, checkout id or preview instance. Absent for every other kind. */
  readonly id?: string;
  /** Path below the route head, `''` when the path is the route itself. */
  readonly rest: string;
  /** The route head as the path spells it (`/projects/<id>`), for an id-carrying route. */
  readonly head?: string;
};

/** First segment to the kind of the id-carrying routes. */
const idRouteKinds: Readonly<Record<string, RouteKind | undefined>> = Object.freeze({
  projects: 'project',
  checkouts: 'checkout',
  previews: 'preview',
});

/** The boot-owned read-only mount that hosts the bundled `.d.ts` payloads. @public */
export const nodeModulesRoute = '/node_modules';

/**
 * The logical route of one working copy of a project: `/projects/<routeId>`. A route is addressed by its route id and
 * its directory verified against its project id (project identity blueprint W2).
 *
 * @param routeId - The route's working-copy key.
 * @returns Absolute virtual route prefix.
 * @public
 */
export const projectRoute = (routeId: WorkingCopyId): string => `/projects/${routeId}`;

/**
 * The logical route of one linked checkout.
 *
 * @param checkoutId - Logical checkout identity.
 * @returns Absolute virtual route prefix.
 * @public
 */
export const checkoutRoute = (checkoutId: string): string => `/checkouts/${checkoutId}`;

/**
 * Classify one canonical absolute virtual path.
 *
 * A path deeper than its route head keeps that head's kind and id, so
 * `/projects/<id>/src/main.ts` is the same project route its prefix is.
 *
 * @param canonicalPath - Absolute virtual path, already canonicalized.
 * @returns The route this path belongs to.
 * @public
 */
export const parseRoute = (canonicalPath: string): ParsedRoute => {
  const segments = canonicalPath.split('/').filter(Boolean);
  const [head, id] = segments;
  if (head === undefined) {
    return { kind: 'root', rest: '' };
  }
  if (head === 'node_modules') {
    return { kind: 'node_modules', rest: segments.slice(1).join('/') };
  }
  const kind = idRouteKinds[head];
  return kind === undefined || id === undefined
    ? { kind: 'other', rest: '' }
    : { kind, id, rest: segments.slice(2).join('/'), head: `/${head}/${id}` };
};

/**
 * Rebase policy questions from a view root onto the project route they name.
 *
 * Project, checkout, preview and dependency roots already expose project-local
 * spellings. Only the workspace root can receive a route-qualified path whose
 * reserved layout begins below the view root.
 *
 * @public
 * @param policy - Project-relative policy to adapt.
 * @param root - Absolute authority root of the view.
 * @returns The original policy for project-relative roots, otherwise a workspace-root adapter.
 */
export const policyAtRoot = (policy: PathPolicy, root: string): PathPolicy => {
  if (parseRoute(root).kind !== 'root') {
    return policy;
  }
  return {
    classify(path) {
      const route = parseRoute(`/${path}`);
      return policy.classify(
        (route.kind === 'project' || route.kind === 'checkout' || route.kind === 'preview') && route.rest !== ''
          ? route.rest
          : path,
      );
    },
  };
};
