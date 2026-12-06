import type { MobileSurface } from '#support/mobile-probe.js';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { projectCardChanges } from './cards.ts';

/*
 * WP9's bars and segmented groups. On a phone the project page's bottom tab bar (`MobileWorkbenchNavigation`, the shared
 * `tab-bar.variants`): four 36px destinations with 44px targets that tile along the bar, the current one filled with no
 * border (OP14, Rules 1, 2 and 4). On desktop WP9 changes nothing (no D id): Community's kernel shelf is swept with
 * each segment hovered and focused, so a segmented-group change that leaks past `md` fails the pixel diff.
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

/** Community's kernel shelf, a segmented group with no surface: unchanged at every width from md up. */
export const segmentedDesktopSurface: MobileSurface = {
  id: 'segmented-desktop',
  status: 'legacy',
  path: '/community',
  scope: '[aria-label="Kernel"]',
  widths: { min: 768 },
  states: [{ name: 'rest', steps: [], ready: '[aria-label="Kernel"] [role="radio"]' }],
  expectations: [],
  sweep: { selector: '[role="radio"]', minSweep: 2 },
  masks: ['canvas'],
  /* Community's examples are project cards (D11). */
  intendedDesktopChanges: projectCardChanges,
};
