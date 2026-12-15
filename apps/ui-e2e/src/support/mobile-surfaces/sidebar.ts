import type { IntendedDesktopChange, MobileSurface } from '#support/mobile-probe.js';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { composerBarChanges } from './composer.ts';

/*
 * The sidebar (WP4), migrated: the desktop column on Home at 768px and up, and below 768px the push-reveal the page's
 * ☰ opens, with the Search sheet its header opens. Each is seeded with one project, so the Recents list has rows (the
 * rows a sabotaged tint or opacity must fail the pixel diff on, A8).
 */

const sidebar = '[data-slot="sidebar"]';
/** The pinned group of plain rows: New, Search, Projects and More (Rule 11). */
const navGroup = `${sidebar} [data-sidebar-nav="main"]`;
/** The More row: the sidebar's one menu-button row that opens a menu. */
const moreRow = `${sidebar} [data-sidebar="menu-button"][aria-haspopup="menu"]`;

/** The More menu (D5): it opens level with its row, 9px up and 9px right of where it opened, its shadow included. */
const moreMenuChange: IntendedDesktopChange = {
  id: 'D5',
  selector: '[data-slot="dropdown-menu-content"]:has(a[href="/community"])',
  outset: 40,
};

/** The Recents list under the pinned group (D3): 16px higher, since the group is one 28px row with shorter gaps. */
const recents = `${navGroup} + div > *`;

/**
 * What WP4 changes on desktop, wherever the sidebar is drawn: the pinned group's order, its plain New row and its 12px
 * top (D3); the rows' shortcut hints, hidden at rest (D4); and the More menu, level with its row (D5). The Recents list
 * under the group is compared after the group's change in height. The More menu comes first, so its old place over
 * the list is exempt.
 */
const sidebarDesktopChanges: readonly IntendedDesktopChange[] = [
  moreMenuChange,
  { id: 'D3', selector: navGroup },
  { id: 'D3', selector: recents, shift: { dx: 0, dy: -16 } },
  { id: 'D4', selector: `${sidebar} [data-slot="key-shortcut"]` },
];

/**
 * The same changes under a modal dialog that overlaps the sidebar: the dialog's pixels over the moved Recents list do
 * not move with it, so the list is exempt there instead of compared after the move.
 */
const sidebarDesktopChangesUnderModal: readonly IntendedDesktopChange[] = [
  moreMenuChange,
  { id: 'D3', selector: navGroup },
  { id: 'D3', selector: recents },
  { id: 'D4', selector: `${sidebar} [data-slot="key-shortcut"]` },
];

/**
 * A Recents row's context menu opens where the row was pressed, so it moves with the list (D3): its items are compared
 * after the move. Its rounded corners and its shadow (36px below a popover's box) show whatever lies under them, the
 * composer's frame and placeholder beside the sidebar included, which do not move, so the menu's box and its shadow's
 * ring are exempt in both builds. The moved items come first: the first region holding a pixel decides it.
 */
const recentsContextMenuChanges: readonly IntendedDesktopChange[] = [
  {
    id: 'D3',
    selector: '[data-slot="context-menu-content"] :is([role="menuitem"], [role="separator"])',
    shift: { dx: 0, dy: -16 },
  },
  { id: 'D3', selector: '[data-slot="context-menu-content"]', outset: 36 },
];

/** The surfaces whose sidebar sits under a modal dialog that overlaps it. */
const underModal = new Set(['settings', 'dialog', 'open-triggers-settings']);

/**
 * A surface whose page draws the desktop sidebar, with WP4's sidebar changes (D3–D5) added to its own: under a modal
 * dialog the moved Recents list is exempt, and Home's open triggers also move a Recents row's context menu with the
 * list. The pixel diff applies it to every surface it shoots, so each manifest keeps only its own changes.
 *
 * @param surface - A surface the pixel diff shoots.
 * @returns The surface, with the sidebar's changes after its own.
 */
export const withSidebarDesktopChanges = (surface: MobileSurface): MobileSurface => {
  if (surface.id === 'sidebar') {
    return surface;
  }
  const sidebarChanges = underModal.has(surface.id) ? sidebarDesktopChangesUnderModal : sidebarDesktopChanges;
  const contextMenu = surface.id === 'open-triggers-home' ? recentsContextMenuChanges : [];
  return {
    ...surface,
    intendedDesktopChanges: [...surface.intendedDesktopChanges, ...contextMenu, ...sidebarChanges],
  };
};

const seed = '/__e2e/chat-attachments';

/**
 * The desktop sidebar on Home. Its desktop changes are WP4's (D3–D5). At the touch tablets its rows, their actions and
 * the footer draw 36px and reach the 44px pitch under a coarse pointer (Rules 1–3); a fine pointer keeps the 28px rows.
 */
export const sidebarSurface: MobileSurface = {
  id: 'sidebar',
  status: 'migrated',
  seed,
  path: '/',
  scope: sidebar,
  widths: { min: 768 },
  states: [
    { name: 'rest', steps: [], ready: `${sidebar} [data-sidebar="menu-button"]` },
    {
      name: 'more-open',
      /* The More row, found as the merge base draws it too (its group carries no `data-sidebar-nav` there). */
      steps: [{ waitFor: moreRow }, { click: moreRow }],
      ready: '[data-slot="dropdown-menu-content"]',
    },
  ],
  expectations: [
    {
      name: 'Sidebar nav, Recents and footer rows (T15, T16)',
      selector: `${sidebar} :not([aria-label^="Expand"])`,
      at: 'desktop',
      height: 28,
      minCount: 7,
    },
    {
      name: 'Sidebar row disclosure (T17)',
      selector: '[data-sidebar="menu-item"] button[aria-label^="Expand"]',
      at: 'desktop',
      height: 24,
      width: 24,
      minCount: 1,
    },
  ],
  /* The controls inside the D3 and D4 regions are left out of the sweep in both builds, which leaves four. */
  sweep: { selector: 'button, a[href]', minSweep: 4 },
  /* Home's composer shows behind it: its bar's intended changes (WP3). */
  intendedDesktopChanges: [...sidebarDesktopChanges, ...composerBarChanges],
};

const openSidebar = [
  { waitFor: '[data-slot="sidebar-inset"] [data-sidebar="trigger"]' },
  { click: '[data-slot="sidebar-inset"] [data-sidebar="trigger"]' },
] as const;
const phoneSidebar = `${sidebar}[data-mobile="true"]`;

/** The phone sidebar, open over Home: its header, its rows and its bottom bar (Rules 7 and 11, OP39, OP70). */
export const sidebarPhoneSurface: MobileSurface = {
  id: 'sidebar-phone',
  status: 'migrated',
  seed,
  path: '/',
  scope: phoneSidebar,
  widths: { max: 767 },
  states: [{ name: 'open', steps: openSidebar, ready: `${phoneSidebar} [data-slot="sidebar-bottom-bar"]` }],
  expectations: [
    {
      name: 'Phone sidebar rows (Rule 11)',
      selector: `${phoneSidebar} [data-sidebar-nav="main"] :is(a, button)`,
      at: 'phone',
      height: 40,
      minCount: 2,
    },
    {
      name: 'Phone sidebar header and bottom bar controls (Rule 7)',
      selector: `${phoneSidebar} :is([data-slot="sidebar-header-bar"], [data-slot="sidebar-bottom-bar"]) :is(a, button)`,
      at: 'phone',
      height: 44,
      minCount: 4,
    },
  ],
  sweep: { selector: 'button, a[href]', minSweep: 5 },
  intendedDesktopChanges: [],
};

/** The phone Search sheet, opened from the sidebar header's Search (OP95, OP100). */
export const sidebarSearchSurface: MobileSurface = {
  id: 'sidebar-search',
  status: 'migrated',
  seed,
  path: '/',
  scope: '[data-slot="command-palette-sheet"]',
  widths: { max: 767 },
  states: [
    {
      name: 'open',
      steps: [
        ...openSidebar,
        { waitFor: `${phoneSidebar} [data-slot="sidebar-header-bar"] [aria-haspopup="dialog"]` },
        { click: `${phoneSidebar} [data-slot="sidebar-header-bar"] [aria-haspopup="dialog"]` },
      ],
      ready: '[data-slot="command-palette-sheet"] [role="option"]',
    },
  ],
  expectations: [
    {
      name: 'Search sheet Close (OP100)',
      selector: '[data-slot="command-palette-sheet"] button[aria-label="Close"]',
      at: 'phone',
      height: 44,
      minCount: 1,
    },
    {
      name: 'Search sheet field (a header search matches its Close)',
      selector: '[data-slot="command-palette-sheet"] input',
      at: 'phone',
      height: 44,
      minCount: 1,
    },
  ],
  sweep: { selector: 'button, [role="option"], input', minSweep: 2 },
  intendedDesktopChanges: [],
};
