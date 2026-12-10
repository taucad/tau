import type { IntendedDesktopChange, MobileSurface } from '#support/mobile-probe.js';

/** The composer's bar: + ("Add context"), the model pill, the context meter, the microphone and Send. */
const composerBar = '[data-slot="composer-bar"]';

/**
 * The desktop regions WP3 changes wherever a composer is drawn (blueprint § Intended desktop changes). D6: Send's and
 * Stop's fill and focus outline (`inverse`). D8: the model pill. D9: the mode control leaves the bar. D15: 8px between
 * the controls and the model pill right after the +. All four are inside the bar, so the bar is the region. D1 covers
 * an open trigger in it (`open-triggers.ts`).
 */
export const composerBarChanges: readonly IntendedDesktopChange[] = [
  { id: 'D15', selector: composerBar },
  { id: 'D6', selector: `${composerBar} :is([aria-label="Send"], [aria-label="Stop"])` },
  { id: 'D8', selector: `${composerBar} [data-slot="agent-trigger"]` },
  /* The tooltips of the + (D14: "Add" becomes "Add context") and of the model pill (D8: it moves beside the +). */
  {
    id: 'D14',
    selector: '[data-radix-popper-content-wrapper]:has([data-slot="tooltip-content"]:text-matches("^Add( context)?$"))',
  },
  /* The pill's tooltip text sits in a child of the content, where the anchored match finds it. */
  { id: 'D8', selector: '[data-radix-popper-content-wrapper]:has(:text-matches("^Agent and model:"))' },
];

/** How far a popover's shadow (`0 16px 32px -12px`) reaches past its box: 36px below it, less on the other sides. */
const popoverShadow = 36;

/** D25: the Workbench tab list, whose search shows only above 8 tabs (OP91). Its open popover. */
export const tabListSearchChanges: readonly IntendedDesktopChange[] = [
  {
    id: 'D25',
    selector: '[data-radix-popper-content-wrapper]:has([data-slot="command"]):has-text("Open tabs")',
    outset: popoverShadow,
  },
];

/**
 * The desktop regions of the composer's open pickers. D9 and D14: the + menu's Permission row and its "Add context"
 * name. D22: its Kernel view's More kernels row. D25: its search, which shows only above 8 searchable items (OP91).
 * D17: the model popover's Effort row, its value never truncated, and its muted badge (OP81). Each is the open
 * popover's content.
 */
export const composerPickerChanges: readonly IntendedDesktopChange[] = [
  { id: 'D22', selector: '[data-radix-popper-content-wrapper]:has([data-slot="command"])', outset: popoverShadow },
  {
    id: 'D17',
    selector: '[data-radix-popper-content-wrapper]:has([data-slot="agent-sheet"])',
    outset: popoverShadow,
  },
];

/**
 * The chat composer on Home (WP3, migrated): its bar at rest and with its editor focused, which unfolds the model
 * pill on a phone. Rules 1–3 hold at every touch viewport: 36px filled controls, 8px apart with 44px hit boxes that
 * tile (OP23, D15), circles and capsules drawn round. From 1440px with a fine pointer the controls stay 28px.
 */
export const composerSurface: MobileSurface = {
  id: 'composer',
  status: 'migrated',
  path: '/',
  scope: `[data-slot="sidebar-inset"] ${composerBar}`,
  states: [
    /* The base build names the + "Add" (D14); the ready check runs in both builds. */
    { name: 'rest', steps: [], ready: `${composerBar} :is([aria-label="Add"], [aria-label="Add context"])` },
    {
      name: 'focused',
      steps: [
        { waitFor: '[data-slot="sidebar-inset"] [contenteditable="true"]' },
        { click: '[data-slot="sidebar-inset"] [contenteditable="true"]' },
      ],
      ready: `${composerBar} [data-slot="agent-trigger"]`,
    },
  ],
  expectations: [
    { name: 'Composer controls (D15)', selector: `${composerBar} button`, at: 'phone', height: 36, minCount: 2 },
    { name: 'Composer controls (T29)', selector: `${composerBar} button`, at: 'desktop', height: 28, minCount: 3 },
  ],
  /* The whole bar is D15's region, so the desktop sweep has none of its controls to compare (the probe sizes them). */
  sweep: { selector: 'button', minSweep: 0 },
  masks: ['canvas'],
  intendedDesktopChanges: composerBarChanges,
};
