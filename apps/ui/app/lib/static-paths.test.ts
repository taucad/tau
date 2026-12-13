/**
 * The prerender list and the sitemap list are separate: a prerendered shell is a build artefact, not public content.
 * `/usage` is function-rendered online (adaptive app deployment mode W12); its prerender is only the offline document
 * the build moves off its URL (offline-first course review Q4 A, `scripts/place-static-shells.ts`).
 */
import { expect, it } from 'vitest';
import { listSitemapPaths, listStaticPrerenderPaths } from '#lib/static-paths.js';

it('prerenders /usage for its offline document only, and advertises it nowhere', () => {
  expect(listStaticPrerenderPaths()).toContain('/usage');
  expect(listSitemapPaths()).not.toContain('/usage');
});

it('prerenders every sitemap path', () => {
  expect(listStaticPrerenderPaths()).toStrictEqual(expect.arrayContaining(listSitemapPaths()));
});
