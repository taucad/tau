// oxlint-disable-next-line eslint/no-restricted-imports -- `react-router.config.ts` imports this module before app aliases are installed.
import { offlineDocumentPaths, staticShellPrerenderPaths } from './route-classes.js';

/**
 * Public, crawlable paths. These are the only entries `sitemap.xml` advertises.
 */
function listPublicStaticPaths(): string[] {
  return ['/manifest.webmanifest', '/robots.txt', '/sitemap.xml'];
}

/** Paths the sitemap advertises. */
export function listSitemapPaths(): string[] {
  return listPublicStaticPaths();
}

/**
 * Paths the React Router build prerenders to static HTML: the public files, one document per
 * static-shell route class (`route-classes.ts`), which the CDN serves for every URL of its class, and each
 * page's offline document, which the build moves off its URL (`scripts/place-static-shells.ts`).
 */
export function listStaticPrerenderPaths(): string[] {
  return [...listPublicStaticPaths(), ...staticShellPrerenderPaths(), ...offlineDocumentPaths];
}
