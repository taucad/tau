import type { MobileSurface } from '#support/mobile-probe.js';
import { sidebarDesktopChangesUnderModal } from './sidebar.ts';

/** The Settings dialog on its General page. Legacy until WP12 migrates it. */
export const settingsSurface: MobileSurface = {
  id: 'settings',
  status: 'legacy',
  path: '/?settings=general',
  scope: '[role="dialog"]',
  states: [{ name: 'general', steps: [], ready: '[role="dialog"]' }],
  expectations: [],
  sweep: { selector: 'button, a[href], [role="switch"], [role="combobox"]', minSweep: 5 },
  intendedDesktopChanges: sidebarDesktopChangesUnderModal,
};
