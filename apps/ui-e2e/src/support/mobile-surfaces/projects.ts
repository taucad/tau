import type { MobileSurface } from '#support/mobile-probe.js';
import { sidebarDesktopChanges } from './sidebar.ts';

/** The Projects list: its toolbar (search, Sort, View mode) and its cards. Legacy until WP6 and WP10 migrate it. */
export const projectsSurface: MobileSurface = {
  id: 'projects',
  status: 'legacy',
  path: '/projects',
  scope: '[data-slot="sidebar-inset"]',
  states: [{ name: 'rest', steps: [], ready: '[data-slot="sidebar-inset"]' }],
  expectations: [],
  sweep: { selector: 'button, a[href], input, [role="combobox"]', minSweep: 3 },
  masks: ['canvas', 'img'],
  intendedDesktopChanges: sidebarDesktopChanges,
};
