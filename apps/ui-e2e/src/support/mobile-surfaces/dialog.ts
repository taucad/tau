import type { MobileSurface } from '#support/mobile-probe.js';

/*
 * WP5's dialog chrome: a `Dialog` with a `DialogFooter`, the Cookie preferences dialog opened from Settings' Data
 * controls page. On a phone its Close and its footer's buttons are 44px chrome capsules; on desktop nothing differs,
 * so it carries no intended change and the pixel diff shoots it at every desktop width.
 */

const footerDialog = '[data-slot="dialog-content"]:has([data-slot="dialog-footer"])';

export const dialogSurface: MobileSurface = {
  id: 'dialog',
  /* Legacy: the chrome is WP5's, but the dialog's body (its switches and link) is Settings', which WP12 migrates. */
  status: 'legacy',
  path: '/?settings=data-controls',
  scope: footerDialog,
  states: [
    {
      name: 'cookie-preferences',
      steps: [
        { waitFor: '[role="dialog"] button:has-text("Manage")' },
        { click: '[role="dialog"] button:has-text("Manage")' },
      ],
      ready: footerDialog,
    },
  ],
  expectations: [
    {
      name: 'Dialog Close (chrome circle)',
      selector: `${footerDialog} [data-slot="dialog-close"]`,
      at: 'phone',
      height: 44,
      width: 44,
      minCount: 1,
    },
    {
      name: 'Dialog footer button',
      selector: `${footerDialog} [data-slot="dialog-footer"] button`,
      at: 'phone',
      height: 44,
      minCount: 2,
    },
  ],
  sweep: { selector: 'button, [role="switch"]', minSweep: 2 },
  /* The Data controls switches behind the dialog take a state that differs from one build server to the next. */
  masks: ['[role="switch"]'],
  /* A base change, not this program's: #3343 (f83472ea7c) gave "Learn more" the shared text-link underline, which
     starts a pixel before the link's box. */
  intendedDesktopChanges: [
    { id: 'base #3343 text link', selector: '[data-slot="dialog-description"] a[href]', outset: 2 },
  ],
};
