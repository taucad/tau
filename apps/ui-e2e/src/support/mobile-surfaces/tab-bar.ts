import type { MobileSurface } from '#support/mobile-probe.js';

/*
 * WP9's bars. On a phone the project page's bottom tab bar (`MobileWorkbenchNavigation`, the shared `tab-bar.variants`):
 * four 36px destinations with 44px targets that tile along the bar, the current one filled with no border (OP14, Rules
 * 1, 2 and 4). On desktop WP9 changes nothing (no D id).
 */

/** The phone project page's bottom tab bar. */
export const tabBarSurface: MobileSurface = {
  id: 'tab-bar',
  status: 'migrated',
  seed: '/__e2e/chat-attachments',
  scope: 'nav[aria-label="Workbench"]',
  /* The bar renders under md only; from md up the project page is the desktop workbench. */
  widths: { max: 767 },
  states: [{ name: 'rest', steps: [], ready: 'nav[aria-label="Workbench"] [aria-current="page"]' }],
  expectations: [
    {
      name: 'Tab bar destination (OP14)',
      selector: 'nav[aria-label="Workbench"] button',
      at: 'phone',
      height: 36,
      minCount: 4,
    },
  ],
  sweep: { selector: 'button', minSweep: 4 },
  masks: ['canvas'],
  intendedDesktopChanges: [],
};
