import type { MobileSurface } from '#support/mobile-probe.js';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { openTriggerChanges } from './open-triggers.ts';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { composerBarChanges, tabListSearchChanges } from './composer.ts';

/**
 * The phone project shell's floors that `mobile-visual-matrix.spec.ts` holds (W1–W11): today's numbers, unchanged by
 * the move here, until WP7 and WP9 migrate the shell.
 */
export const projectPhoneFloors = {
  /** Each top-bar control's least height: the 44px chrome circles and title capsule (WP7, OP27). */
  topBarControl: 44,
  /** Each nav destination's least height: the 36px item of the shared tab bar (WP9, OP14). */
  navDestination: 36,
  /** The grabber's least target height. */
  grabber: 40,
  /** Each project sheet row's least height. */
  projectSheetRow: 40,
  /** The phone portrait viewports the matrix runs. */
  viewports: [
    { width: 320, height: 640 },
    { width: 360, height: 780 },
    { width: 390, height: 844 },
  ],
} as const;

/**
 * A seeded project: the workbench with its composer and viewer on desktop, the phone shell (top bar, sheet, nav)
 * under 768px. Legacy until WP3, WP7 and WP8 migrate it. Today's numbers: the composer bar's controls 28 high (T29,
 * runtime), the viewer toolbar's 28 × 28 (T41), and on a phone the top bar's, nav's, grabber's and project sheet rows'
 * floors of 40 (`mobile-visual-matrix.spec.ts`).
 */
export const projectSurface: MobileSurface = {
  id: 'project',
  status: 'legacy',
  seed: '/__e2e/chat-attachments',
  scope: 'body',
  states: [{ name: 'rest', steps: [], ready: '[data-slot="viewer-controls"], [data-slot="mobile-project-top-bar"]' }],
  expectations: [
    {
      name: 'Composer bar (T29)',
      selector: '[data-slot="composer-bar"] button',
      at: 'desktop',
      height: 28,
      minCount: 2,
    },
    {
      name: 'Viewer toolbar (T41)',
      selector: '[data-slot="viewer-controls"] button',
      at: 'desktop',
      height: 28,
      width: 28,
      minCount: 3,
    },
    {
      name: 'Phone top bar (OP27)',
      selector: '[data-slot="mobile-project-top-bar"] button',
      at: 'phone',
      height: projectPhoneFloors.topBarControl,
      minCount: 3,
    },
  ],
  sweep: { selector: 'button, a[href], [role="tab"], [role="combobox"]', minSweep: 10 },
  /* The scene, and the render loop's FPS readout, which says when the shot was taken. */
  masks: ['canvas', 'output[aria-label="Render-loop submission FPS"]'],
  /* Hovering the Workbench lane's toggle opens its tab list: an open trigger (Rule 8). */
  /* The composer's bar (WP3). */
  intendedDesktopChanges: [...openTriggerChanges, ...composerBarChanges, ...tabListSearchChanges],
};
