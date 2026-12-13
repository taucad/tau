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
  /** The least height of the sheet's drag target: the grabber row and the header's grab strip under it. */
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
 * A seeded project: the workbench with its composer and viewer on desktop, the phone shell (top bar, docked drawer,
 * nav) under 768px. Migrated by WP7 (WP7a's top bar, WP7b's docked drawers and nav, OP26, OP50): Rules 1–4 and 8 hold
 * at phone width. The viewer toolbar, the composer and the desktop panes are held by their own manifests (`viewer`,
 * `composer`, and WP12a's panes), so this surface's rule checks skip them; a touch tablet keeps desktop sizes (Rule 10).
 */
export const projectSurface: MobileSurface = {
  id: 'project',
  status: 'migrated',
  seed: '/__e2e/chat-attachments',
  scope: 'body',
  /* The composer's editor takes a tap anywhere in its area (`handleEditorAreaClick`), as on Home, where the composer is
     held by its own manifest. */
  probeExclude:
    '[data-slot="viewer-controls"], [data-slot="composer-bar"], [data-chat-composer] [contenteditable="true"], .dv-dockview',
  phoneOnlySizes: true,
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
  /* The composer's bar (WP3). D7: the floating panel's menu and close buttons lose the round corner shape the phone's
   * `max-md:rounded-full` gave them by accident and match the pane buttons beside them (WP7). */
  intendedDesktopChanges: [
    ...openTriggerChanges,
    ...composerBarChanges,
    ...tabListSearchChanges,
    { id: 'D7', selector: '[data-slot="floating-panel-menu-button"]' },
  ],
};
