import type { UIMatch } from 'react-router';

type RouteMatch = Readonly<Pick<UIMatch, 'id'> & { loaderData?: unknown }>;

/**
 * The site's public origin, for a route's `meta`: link previews need absolute URLs, and the root loader is where the
 * server's environment reaches a route.
 *
 * @param matches - `meta`'s `matches`.
 * @returns The origin, or `undefined` where no root loader ran, such as the desktop build.
 */
export const siteOriginOf = (matches: ReadonlyArray<RouteMatch | undefined> | undefined): string | undefined => {
  const rootData = matches?.find((match) => match?.id === 'root')?.loaderData as
    | { env?: { TAU_FRONTEND_URL?: string } }
    | undefined;
  const frontendUrl = rootData?.env?.TAU_FRONTEND_URL;
  return frontendUrl !== undefined && URL.canParse(frontendUrl) ? new URL(frontendUrl).origin : undefined;
};
