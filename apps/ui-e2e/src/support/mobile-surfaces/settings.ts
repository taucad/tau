import type { IntendedDesktopChange, MobileSurface, SurfaceState } from '#support/mobile-probe.js';

/*
 * WP12b's Settings: the root list (grouped cards and the header magnifier on a phone, OP21, OP92), General with its
 * Theme choice, Models with its switch rows, and Data controls with its About lines (OP78). On a phone a choice pushes
 * a nested page (OP93); from md up every choice keeps its `Select` (R3-7), so desktop differs only by D1 (an open
 * trigger's ring), D19 (no Suggested in a closed viewer select; inside the list it follows the option's name) and D24
 * (a switch row's description at regular weight).
 */

const dialog = '[role="dialog"]';
const section = (id: string): string => `${dialog} [data-return-focus="section:${id}"]`;

/** A state that opens a Settings section from the list or the desktop navigation. */
const inSection = (id: string, ready: string): SurfaceState => ({
  name: id,
  steps: [{ waitFor: section(id) }, { click: section(id) }],
  ready,
});

/** D1: a Settings choice trigger whose list is open keeps its hover fill and draws the open ring (WP2). */
const openChoice: readonly IntendedDesktopChange[] = [
  { id: 'D1', selector: `${dialog} [data-slot="select-trigger"][aria-expanded="true"]` },
  { id: 'D1', selector: `${dialog} button[aria-haspopup][aria-expanded="true"]` },
];

/** D19: the viewer selects' Suggested leaves the closed trigger and sits right after the option's name in the list. */
const suggestedBadge: readonly IntendedDesktopChange[] = [
  { id: 'D19', selector: `${dialog} [data-slot="select-trigger"]` },
  { id: 'D19', selector: '[data-radix-popper-content-wrapper]:has([data-slot="select-item-label"])', outset: 36 },
];

/** D24: a switch row's description (Models) drops `font-medium`. */
const switchDescription: readonly IntendedDesktopChange[] = [
  { id: 'D24', selector: `${dialog} [data-slot="switch-row"] span[id$="-description"]` },
];

/** The Settings dialog: its General page, Models, Data controls and an open General choice. */
export const settingsSurface: MobileSurface = {
  id: 'settings',
  status: 'migrated',
  path: '/?settings=general',
  scope: dialog,
  /* From md up the dialog keeps its desktop sizes (R3-7, Rule 10): sizes and shapes are checked under md only. */
  phoneOnlySizes: true,
  states: [
    { name: 'general', steps: [], ready: dialog },
    inSection('models', `${dialog} [role="region"][aria-label="Models settings"]`),
    inSection('data-controls', `${dialog} [role="region"][aria-label="Data controls settings"]`),
  ],
  expectations: [
    {
      name: 'Settings header control at phone width (OP27, OP92)',
      selector: `${dialog} [data-slot="settings-sheet-header"] [data-slot="drawer-action"]`,
      at: 'phone',
      height: 44,
      width: 44,
      minCount: 1,
    },
  ],
  sweep: { selector: 'button, a[href], [role="switch"], [role="combobox"]', minSweep: 5 },
  /* Data controls' analytics switches take a state that differs from one build server to the next (as `dialog.ts`). */
  masks: ['[role="region"][aria-label="Data controls settings"] [role="switch"]'],
  intendedDesktopChanges: [...openChoice, ...suggestedBadge, ...switchDescription],
};
