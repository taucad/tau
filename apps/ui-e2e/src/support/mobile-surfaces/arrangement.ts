import type { MobileSurface, SurfaceState } from '#support/mobile-probe.js';

/*
 * The project a desktop arranged (Mobile UI Policy, Rule 14): its saved layout splits the viewer between two models'
 * views and the workbench between utility tabs, a file and a launcher (`?layout=desktop-arrangement` on the
 * project-file-tree seed). A phone shows one thing of each, and the saved layout is byte-equal after the visit. Only
 * the Rule 14 check in `mobile-ui-policy.test.ts` opens it, at phone widths.
 */

const seed = '/__e2e/project-file-tree?main=touch-parameters&layout=desktop-arrangement';
const destination = (name: string): string => `nav[aria-label="Workbench"] button[data-destination="${name}"]`;

/** A state that opens one surface from the All sheet. */
const fromAll = (name: string, label: string, ready: string): SurfaceState => ({
  name,
  steps: [
    { waitFor: destination('all') },
    { click: destination('all') },
    { click: `[data-slot="all-surfaces-grid"] button:has-text("${label}")` },
  ],
  ready,
});

export const desktopArrangementSurface: MobileSurface = {
  id: 'desktop-arrangement',
  status: 'legacy',
  seed,
  scope: 'body',
  widths: { max: 767 },
  states: [
    { name: 'stage', steps: [{ waitFor: destination('all') }], ready: destination('all') },
    {
      name: 'parameters',
      steps: [{ waitFor: destination('parameters') }, { click: destination('parameters') }],
      ready: '[data-slot="parameters-panel-body"]',
    },
    /* Each waits for a model's section, which renders once the model has loaded. */
    fromAll('model-tree', 'Model tree', '[data-slot="model-unit-surface"]'),
    fromAll('kinematics', 'Kinematics', '[data-slot="kinematics-unit-scroller"]'),
    fromAll('editor', 'Editor', '[data-slot="floating-panel-content-header"]'),
  ],
  expectations: [],
  sweep: { selector: 'button', minSweep: 1 },
  intendedDesktopChanges: [],
};
