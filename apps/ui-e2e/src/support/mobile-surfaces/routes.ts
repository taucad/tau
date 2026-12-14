import type { MobileSurface } from '#support/mobile-probe.js';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { projectCardChanges } from './cards.ts';

/*
 * WP12c's routes: Plugins, Parts, Files, Convert and Import. Each page names the chrome surface once, so its controls
 * are outlined 36px capsules at phone width, a page search is 36px (one phone field height, 2026-12-14, superseding
 * OP33's 44), cards and panel bodies are on the card surface, and bars use `touch-gap-*`. Rule 10's device table
 * keeps a touch tablet at desktop sizes, so sizes and shapes are checked under md only.
 *
 * Desktop: no overlay trigger on these pages was migrated here. Each is a `Button`, which WP2 already lights while its
 * surface is open (D1 shipped with WP2), so the only intended desktop change is D18, the count badge Files draws
 * beside a column's title.
 */

const inset = '[data-slot="sidebar-inset"]';
const rest = { name: 'rest', steps: [], ready: inset } as const;

/** The phone bar's start circle, the sidebar toggle on a top-level page (Rule 6). */
const sidebarToggle = {
  name: 'Phone bar sidebar toggle (Rule 6)',
  selector: '[data-slot="header-bar-start"] [data-slot="sidebar-trigger"]',
  at: 'phone',
  height: 44,
  width: 44,
  minCount: 1,
} as const;

/** A page search field: 36px at phone width, the one field height (2026-12-14). */
const pageSearch = (label: string) =>
  ({
    name: `Page search "${label}" (one field height)`,
    selector: `input[aria-label="${label}"]`,
    at: 'phone',
    height: 36,
    minCount: 1,
  }) as const;

/** Plugins: the kind and Built by Tau filters, the search, and each store row's install control. */
export const pluginsSurface: MobileSurface = {
  id: 'plugins',
  status: 'migrated',
  path: '/plugins',
  scope: inset,
  phoneOnlySizes: true,
  states: [rest],
  expectations: [
    sidebarToggle,
    pageSearch('Search plugins'),
    {
      name: 'Filters (Rule 2)',
      selector: 'main button[aria-pressed]',
      at: 'phone',
      height: 36,
      minCount: 4,
    },
  ],
  sweep: { selector: 'button, a[href], input', minSweep: 6 },
  intendedDesktopChanges: [],
};

/** Parts: the search, the category picker and the clear control. The part cards are WP10's. */
export const partsSurface: MobileSurface = {
  id: 'parts',
  status: 'migrated',
  path: '/parts',
  /* The page is behind the local `partsWarehouse` flag, off by default: the override turns it on. */
  localStorage: { 'tau:flags': JSON.stringify({ partsWarehouse: true }) },
  scope: inset,
  probeExclude: 'main ul[role="list"]',
  phoneOnlySizes: true,
  states: [rest],
  expectations: [
    sidebarToggle,
    pageSearch('Search parts'),
    {
      name: 'Category picker (Rule 2)',
      selector: 'button[aria-label^="Category:"]',
      at: 'phone',
      height: 36,
      minCount: 1,
    },
  ],
  sweep: { selector: 'button, a[href], input', minSweep: 3 },
  masks: ['canvas', 'img'],
  /* The part cards are project cards (D11). */
  intendedDesktopChanges: projectCardChanges,
};

/** Files: each column is a card whose refresh and disconnect controls are 36px; a row's actions are 24px chips. */
export const filesSurface: MobileSurface = {
  id: 'files',
  status: 'migrated',
  path: '/files',
  scope: inset,
  /* R-6: the dashed "Add Workspace" card is a card target, not a control (no slot of its own yet). */
  probeExclude: 'main button.border-dashed',
  phoneOnlySizes: true,
  states: [rest],
  expectations: [
    sidebarToggle,
    {
      name: 'Column refresh (Rule 2)',
      selector: 'button[aria-label="Refresh"]',
      at: 'phone',
      height: 36,
      width: 36,
      minCount: 1,
    },
  ],
  sweep: { selector: 'button, a[href]', minSweep: 2 },
  /* A column's project count: the muted badge (OP44–OP46). */
  intendedDesktopChanges: [{ id: 'D18', selector: 'main [data-slot="badge"]' }],
};

/** Convert: the source drop area keeps its own size; the page's actions are chrome capsules. */
export const convertSurface: MobileSurface = {
  id: 'convert',
  status: 'migrated',
  path: '/convert',
  scope: inset,
  /* R-6: the drop area is a card target that keeps its own size, not a control (no slot of its own yet). */
  probeExclude: '[data-drag-active]',
  phoneOnlySizes: true,
  states: [rest],
  expectations: [sidebarToggle],
  sweep: { selector: 'button, a[href]', minSweep: 1 },
  intendedDesktopChanges: [],
};

/** Import: the repository address form and the upload card's actions, chrome capsules at phone width. */
export const importSurface: MobileSurface = {
  id: 'import',
  status: 'migrated',
  path: '/import',
  scope: inset,
  /* With no API the GitHub picker flips between "Checking GitHub connection…" and its sign-in prompt in both builds,
     so the page is opened signed out and is ready once the prompt shows. */
  signedOut: true,
  /* R-6: a public example row is a card target, not a control (no slot of its own yet). */
  probeExclude: 'section ul.divide-y > li > button',
  phoneOnlySizes: true,
  states: [{ ...rest, ready: `${inset} a[href^="/auth/sign-in"]` }],
  expectations: [
    {
      name: 'Review repository (Rule 2)',
      selector: 'form button[type="submit"]',
      at: 'phone',
      height: 36,
      minCount: 1,
    },
  ],
  sweep: { selector: 'button, a[href], input', minSweep: 3 },
  intendedDesktopChanges: [],
};

/** Every WP12c route surface, in the order the suites probe them. */
export const routeSurfaces: readonly MobileSurface[] = [
  pluginsSurface,
  partsSurface,
  filesSurface,
  convertSurface,
  importSurface,
];
