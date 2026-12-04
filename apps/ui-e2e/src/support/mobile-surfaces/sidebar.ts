import type { MobileSurface } from '#support/mobile-probe.js';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { composerBarChanges } from './composer.ts';

/**
 * The desktop sidebar on Home, seeded with one project so its Recents list has rows (the rows a sabotaged tint or
 * opacity must fail the pixel diff on, A8). Legacy until WP4 migrates it; today's numbers are the audit's T15 (nav
 * rows, 28 high) and T16 (project and chat rows, 28 high).
 */
export const sidebarSurface: MobileSurface = {
  id: 'sidebar',
  status: 'legacy',
  seed: '/__e2e/chat-attachments',
  path: '/',
  scope: '[data-slot="sidebar"]',
  /* Under 768px the sidebar is a sheet the phone shell opens, which WP4 describes when it migrates it. */
  widths: { min: 768 },
  states: [{ name: 'rest', steps: [], ready: '[data-slot="sidebar"] [data-sidebar="menu-button"]' }],
  expectations: [
    {
      name: 'Sidebar nav, Recents and footer rows (T15, T16)',
      selector: '[data-slot="sidebar"] :not([aria-label^="Expand"])',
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
  sweep: { selector: 'button, a[href]', minSweep: 5 },
  /* Home's composer shows behind it: its bar's intended changes (WP3). */
  intendedDesktopChanges: composerBarChanges,
};
