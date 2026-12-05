import type { MobileSurface } from '#support/mobile-probe.js';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { composerBarChanges } from './composer.ts';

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
  /* Home's composer shows behind it: its bar's intended changes (WP3). */
  intendedDesktopChanges: composerBarChanges,
};
