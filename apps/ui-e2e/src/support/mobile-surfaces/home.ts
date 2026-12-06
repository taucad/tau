import type { MobileSurface } from '#support/mobile-probe.js';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { composerBarChanges } from './composer.ts';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { projectCardChanges } from './cards.ts';

/**
 * The project list's one Filter control (Sort, View and, in the table, Columns) in place of the Sort and View mode
 * menus (D10): the controls group, which both builds draw, is the region. The group's width changes with it, so the
 * search field beside it may shift; it holds the field too.
 */
export const projectControlsChange = { id: 'D10', selector: '[role="group"][aria-label="Project controls"]' } as const;

/**
 * Controls other packages own and probe through their own manifests: the composer (WP3) and the project cards (WP10).
 * The example cards' cover link spans its card: it is the card's own target, not a control on the size ladder
 * (`cards.ts`), so it is left out as there; the cards' other controls are probed. The desktop sweep still covers them.
 */
export const homeProbeExclude =
  '[data-chat-composer], ul[aria-label="Projects"], [data-project-card] > :is(a[href], button):first-child';

/**
 * Home: the phone bar (the sidebar toggle at the start, Rule 6), the composer and the project list with its search and
 * Filter control, with the sidebar beside it (`sidebar.ts`). Migrated by WP6.
 */
export const homeSurface: MobileSurface = {
  id: 'home',
  status: 'migrated',
  path: '/',
  scope: '[data-slot="sidebar-inset"]',
  probeExclude: homeProbeExclude,
  phoneOnlySizes: true,
  states: [{ name: 'rest', steps: [], ready: '[data-slot="sidebar-inset"]' }],
  expectations: [
    {
      name: 'Home composer bar (T29)',
      selector: '[data-slot="composer-bar"] button',
      at: 'desktop',
      height: 28,
      minCount: 3,
    },
    {
      name: 'Phone bar sidebar toggle (Rule 6)',
      selector: '[data-slot="header-bar-start"] [data-slot="sidebar-trigger"]',
      at: 'phone',
      height: 44,
      width: 44,
      minCount: 1,
    },
  ],
  sweep: { selector: 'button, a[href], [role="combobox"]', minSweep: 5 },
  masks: ['canvas'],
  /* The composer's bar (WP3), the project list's Filter control (D10) and its cards (D11). */
  intendedDesktopChanges: [...composerBarChanges, projectControlsChange, ...projectCardChanges],
};
