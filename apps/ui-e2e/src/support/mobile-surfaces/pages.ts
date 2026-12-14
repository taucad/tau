import type { MobileSurface } from '#support/mobile-probe.js';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { projectCardChanges } from './cards.ts';

/*
 * WP6's other shell pages: Community, New project and Page not found. Each is migrated with its phone bar (Rule 6),
 * its chrome controls and, where it has one, its primary capsule (Rule 7). Rule 10's device table keeps a touch
 * tablet at desktop sizes, so sizes and shapes are checked under md only.
 */

const inset = '[data-slot="sidebar-inset"]';
const rest = { name: 'rest', steps: [], ready: inset } as const;

/** The phone bar's start circle: the sidebar toggle on a top-level page, Back on a nested one (Rule 6). */
const startCircle = (control: string, name: string) =>
  ({
    name,
    selector: `[data-slot="header-bar-start"] ${control}`,
    at: 'phone',
    height: 44,
    width: 44,
    minCount: 1,
  }) as const;

/**
 * Community: the search field, the Filter control beside it that lists the kernels (OP7; no segmented row, operator
 * ruling of 2026-12-11: no tabs on phones) and the example cards, which are WP10's.
 */

/**
 * D28: the kernel shelf gives way to the Filter control beside search, as Projects filters (D10), at every width. The
 * header gains the control, the shelf's row goes and everything below it moves up by the shelf's height (36px at
 * 1440×900, 64px at 1024×768, where the shelf wrapped): the page's content is the region. The sidebar is unchanged.
 */
const communityFilterChange = { id: 'D28', selector: inset, outset: 4 } as const;
export const communitySurface: MobileSurface = {
  id: 'community',
  status: 'migrated',
  path: '/community',
  scope: inset,
  probeExclude: 'main ul[role="list"]',
  phoneOnlySizes: true,
  states: [rest],
  expectations: [
    startCircle('[data-slot="sidebar-trigger"]', 'Phone bar sidebar toggle (Rule 6)'),
    {
      name: 'Primary capsule (Rule 7)',
      selector: '[data-slot="page-action-bar"] [data-slot="new-project-link"]',
      at: 'phone',
      height: 44,
      minCount: 1,
    },
  ],
  sweep: { selector: 'button, a[href], input', minSweep: 5 },
  masks: ['canvas', 'img'],
  /* The examples are project cards (D11). */
  intendedDesktopChanges: [...projectCardChanges, communityFilterChange],
};

/** New project: Back to Projects, the form's fields and its actions; the kernel picker's rows are rows (Rule 2). */
export const newProjectSurface: MobileSurface = {
  id: 'projects-new',
  status: 'migrated',
  path: '/projects/new',
  scope: inset,
  probeExclude: '[role="radiogroup"]',
  phoneOnlySizes: true,
  states: [rest],
  expectations: [startCircle('[data-slot="page-parent-crumb"]', 'Phone bar Back (Rule 6)')],
  sweep: { selector: 'button, a[href], input, textarea', minSweep: 3 },
  masks: ['canvas', 'img'],
  /* D28: the Description is a `Textarea`, taller than the single-line field it replaced, so the Location block and the
     kernel card under it move down by its growth; the form's card is the changed region. */
  intendedDesktopChanges: [{ id: 'D28 New project Description', selector: 'main [data-slot="card"]' }],
};

/** Page not found: the phone bar and the two ways forward, as chrome capsules. */
export const notFoundSurface: MobileSurface = {
  id: 'not-found',
  status: 'migrated',
  path: '/no-such-page',
  scope: inset,
  phoneOnlySizes: true,
  states: [rest],
  expectations: [
    startCircle('[data-slot="sidebar-trigger"]', 'Phone bar sidebar toggle (Rule 6)'),
    /* Go Back and Go Home; "start over" is an inline text link to the same place, not a capsule. */
    {
      name: 'Ways forward',
      selector: 'main :is(a[data-slot="button"][href="/"], button)',
      at: 'phone',
      height: 44,
      minCount: 2,
    },
  ],
  sweep: { selector: 'button, a[href]', minSweep: 2 },
  /*
   * A base change, not this program's: #3343 (f83472ea7c) gave the `link` button variant the shared text-link look, so
   * the help line's two links draw their new underline against the merge base.
   */
  intendedDesktopChanges: [{ id: 'base #3343 text link', selector: 'main p:has(> a[href])' }],
};
