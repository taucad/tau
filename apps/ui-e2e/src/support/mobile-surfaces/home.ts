import type { MobileSurface } from '#support/mobile-probe.js';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { composerBarChanges } from './composer.ts';

/**
 * Home: the page's own controls, the composer and the examples, with the sidebar beside it (`sidebar.ts`). Legacy
 * until WP6 migrates it; today's numbers.
 */
export const homeSurface: MobileSurface = {
  id: 'home',
  status: 'legacy',
  path: '/',
  scope: '[data-slot="sidebar-inset"]',
  states: [{ name: 'rest', steps: [], ready: '[data-slot="sidebar-inset"]' }],
  expectations: [
    {
      name: 'Home composer bar (T29)',
      selector: '[data-slot="composer-bar"] button',
      at: 'desktop',
      height: 28,
      minCount: 3,
    },
  ],
  sweep: { selector: 'button, a[href], [role="combobox"]', minSweep: 5 },
  masks: ['canvas'],
  /* The composer's bar (WP3). */
  intendedDesktopChanges: composerBarChanges,
};
