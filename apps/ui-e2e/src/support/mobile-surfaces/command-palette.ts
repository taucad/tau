import type { MobileSurface } from '#support/mobile-probe.js';
import { sidebarDesktopChanges } from './sidebar.ts';

/** The command palette over Home, opened from the keyboard. Legacy until WP5 migrates it. */
export const commandPaletteSurface: MobileSurface = {
  id: 'command-palette',
  status: 'legacy',
  path: '/',
  scope: 'body',
  /* Under 768px the palette opens from the phone shell, which WP5 describes when it migrates it. */
  widths: { min: 768 },
  states: [
    {
      name: 'open',
      steps: [{ waitFor: '[data-slot="sidebar-inset"]' }, { press: 'ControlOrMeta+k' }],
      ready: '[role="dialog"]',
    },
  ],
  expectations: [],
  sweep: { selector: '[role="dialog"] :is(button, [role="option"], input)', minSweep: 3 },
  intendedDesktopChanges: sidebarDesktopChanges,
};
