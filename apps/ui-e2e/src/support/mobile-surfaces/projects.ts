import type { MobileSurface } from '#support/mobile-probe.js';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load the manifests without browser aliases.
import { projectControlsChange } from './home.ts';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { projectCardChanges } from './cards.ts';

/**
 * The Projects list: the phone bar, its toolbar (search and one Filter control) and New project as the bottom
 * capsule (Rule 7). The cards are WP10's and probed through its manifest.
 */
export const projectsSurface: MobileSurface = {
  id: 'projects',
  status: 'migrated',
  path: '/projects',
  scope: '[data-slot="sidebar-inset"]',
  probeExclude: 'ul[aria-label="Projects"]',
  phoneOnlySizes: true,
  states: [{ name: 'rest', steps: [], ready: '[data-slot="sidebar-inset"]' }],
  expectations: [
    {
      name: 'Phone bar sidebar toggle (Rule 6)',
      selector: '[data-slot="header-bar-start"] [data-slot="sidebar-trigger"]',
      at: 'phone',
      height: 44,
      width: 44,
      minCount: 1,
    },
    {
      name: 'Primary capsule (Rule 7)',
      selector: '[data-slot="page-action-bar"] [data-slot="new-project-link"]',
      at: 'phone',
      height: 44,
      minCount: 1,
    },
    {
      name: 'Toolbar search and Filter',
      selector: '[aria-label="Filter"], input[type="search"]',
      at: 'phone',
      height: 44,
      minCount: 2,
    },
  ],
  sweep: { selector: 'button, a[href], input, [role="combobox"]', minSweep: 3 },
  masks: ['canvas', 'img'],
  intendedDesktopChanges: [projectControlsChange, ...projectCardChanges],
};

/* `DataTable` names its picker `data-table-filter`, which on a phone lands on the drawer's content in place of its own
   `drawer-content` slot. */
const drawer = '[role="dialog"]:is([data-slot="drawer-content"], [data-slot="data-table-filter"])';

/** The Filter control's sheet on a phone (OP90): a `ComboBoxResponsive` drawer, floating at its 50% snap. */
export const projectsFilterSurface: MobileSurface = {
  id: 'projects-filter',
  status: 'migrated',
  path: '/projects',
  scope: drawer,
  widths: { max: 767 },
  states: [
    {
      name: 'filter',
      steps: [
        { waitFor: '[data-slot="sidebar-inset"] [aria-label="Filter"][aria-haspopup="dialog"]' },
        { click: '[data-slot="sidebar-inset"] [aria-label="Filter"][aria-haspopup="dialog"]' },
      ],
      ready: `${drawer}[data-snap]`,
    },
  ],
  expectations: [
    {
      name: 'Filter sheet Close (A4)',
      selector: `${drawer} button[aria-label="Close"]`,
      at: 'phone',
      height: 44,
      width: 44,
      minCount: 1,
    },
    { name: 'Filter sheet row', selector: `${drawer} [role="option"]`, at: 'phone', height: 44, minCount: 4 },
  ],
  sweep: { selector: 'button, [role="option"]', minSweep: 1 },
  intendedDesktopChanges: [],
};
