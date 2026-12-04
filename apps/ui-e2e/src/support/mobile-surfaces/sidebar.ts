import type { IntendedDesktopChange, MobileSurface } from '#support/mobile-probe.js';

/*
 * The sidebar (WP4), migrated: the desktop column on Home at 768px and up, and below 768px the push-reveal the page's
 * ☰ opens, with the Search sheet its header opens. Each is seeded with one project, so the Recents list has rows (the
 * rows a sabotaged tint or opacity must fail the pixel diff on, A8).
 */

const sidebar = '[data-slot="sidebar"]';
/** The pinned group of plain rows: New, Search, Projects and More (Rule 11). */
const navGroup = `${sidebar} [data-sidebar-nav="main"]`;

/**
 * What WP4 changes on desktop, wherever the sidebar is drawn: the pinned group's order, its plain New row and its 12px
 * top (D3); the rows' shortcut hints, hidden at rest (D4); and the More menu, level with its row (D5). The Recents list
 * under the group is compared after the group's change in height.
 */
export const sidebarDesktopChanges: readonly IntendedDesktopChange[] = [
  { id: 'D3', selector: navGroup },
  { id: 'D4', selector: `${sidebar} [data-slot="key-shortcut"]` },
  { id: 'D5', selector: '[data-slot="dropdown-menu-content"]:has(a[href="/community"])' },
];

const seed = '/__e2e/chat-attachments';

/** The desktop sidebar on Home. */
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
      steps: [
        { waitFor: `${navGroup} [aria-haspopup="menu"]` },
        { click: `${navGroup} [aria-haspopup="menu"]` },
        { hover: `${sidebar} [data-slot="sidebar-footer"]` },
      ],
      ready: '[data-slot="dropdown-menu-content"]',
    },
  ],
  expectations: [
    {
      name: 'Sidebar nav, Recents and footer rows (T15, T16)',
      selector: `${sidebar} [data-sidebar="menu-button"]`,
      at: 'desktop',
      height: 28,
      minCount: 5,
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
  sweep: { selector: 'button, a[href]', minSweep: 5 },
  intendedDesktopChanges: sidebarDesktopChanges,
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
      selector: `${phoneSidebar} [data-sidebar="menu-button"]`,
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
      name: 'Search sheet field and Close (OP100)',
      selector: '[data-slot="command-palette-sheet"] :is(input, button[aria-label="Close"])',
      at: 'phone',
      height: 44,
      minCount: 2,
    },
  ],
  sweep: { selector: 'button, [role="option"], input', minSweep: 2 },
  intendedDesktopChanges: [],
};
