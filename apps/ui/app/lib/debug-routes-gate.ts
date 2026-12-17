/**
 * The debug-routes build gate: developer pages that are not product pages (the loader showcases at `/loader` and
 * `/loader/glass`) are routes only on the dev server and in a build made with `TAU_DEBUG_ROUTES` on. Every other
 * build (production, staging, desktop, `tau serve`) leaves them out of the route manifest, so their modules and chunks
 * are not in the output and the URL 404s like any unknown path.
 *
 * Why not `TAU_DEBUG`: that is a runtime switch for diagnostics, and the staging site builds with it on (tau-cloud
 * `stacks/cloud/staging`, which also opts staging into the observability harness), so keying on it would ship these
 * pages to taucad.dev. Why not `NODE_ENV` alone: the ui-e2e tiers that visit these pages run a production build, so
 * they opt in with `TAU_DEBUG_ROUTES=1` in their env fixture (`apps/ui-e2e/project.json`). `react-router dev` runs
 * this config with `NODE_ENV=development`, which is how the dev server includes them by default.
 *
 * Route configuration runs before the app aliases are installed, so this module imports nothing.
 */

/** Route directories under `app/routes` that only a debug-routes build serves, including the field render bench. */
export const debugRouteDirectories: readonly string[] = ['loader', 'loader_.glass', '[__debug].field-bench'];

/**
 * Whether this build serves the debug routes.
 *
 * @param environment - The build's environment (`process.env`).
 * @returns True on the dev server, or when `TAU_DEBUG_ROUTES` is `1` or `true` (case-insensitive).
 */
export const isDebugRoutesBuild = (environment: Readonly<Record<string, string | undefined>>): boolean =>
  environment['NODE_ENV'] === 'development' || /^(1|true)$/iu.test(environment['TAU_DEBUG_ROUTES'] ?? '');

/**
 * The `flatRoutes` `ignoredRouteFiles` globs that drop the debug routes from a build that does not serve them.
 *
 * @param environment - The build's environment (`process.env`).
 * @param routesDirectory - The path from the manifest's app directory to `app/routes`, as its other globs spell it
 *   (`routes` for the web app, `../../app/routes` for the desktop and serve manifests).
 * @returns No globs in a debug-routes build; otherwise one glob per debug route directory.
 */
export const debugRouteIgnores = (
  environment: Readonly<Record<string, string | undefined>>,
  routesDirectory: string,
): string[] =>
  isDebugRoutesBuild(environment)
    ? []
    : // A glob reads `[__debug]` as a character class: escape the brackets of a flat-route segment.
      debugRouteDirectories.map(
        (directory) => `${routesDirectory}/${directory.replaceAll(/[[\]]/gu, String.raw`\$&`)}/**`,
      );
