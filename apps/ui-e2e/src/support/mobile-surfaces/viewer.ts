// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { composerBarChanges } from './composer.ts';
import type { IntendedDesktopChange, MobileSurface, SurfaceState, SurfaceStep } from '#support/mobile-probe.js';

/*
 * WP8's viewer toolbar on a seeded project: the seven tools on the `toolbar` surface (36 px at phone width with a 44 px
 * hit area from the line's 8 px gap, the active tool filled), the trailing More tools capsule a narrow phone frame
 * adds (or, when it leaves out one tool only, that tool's own button in its place), and Viewer settings with its one reset. Desktop draws the tools as before (28 px); its intended changes are
 * D1 (the open Viewer settings trigger) and D12 (the one "Reset viewer settings" row at the end of the popover, which
 * grows to hold it, and the per-setting reset dots gone).
 */

const bar = '[data-slot="viewer-controls"] [data-slot="viewer-controls"]';
const line = `${bar} [role="group"][aria-label="Viewer controls"]`;
/**
 * Whichever the build draws once the stage mounts: the show and hide toggle (a phone's bar starts closed behind it) or,
 * on a build without one, the controls line.
 */
const toggleOrLine: SurfaceStep = { waitFor: `[data-slot="viewer-controls-toggle"]:visible, ${line}:visible` };
/** Opens a closed bar; a desktop bar starts open, and a build without the toggle has nothing to press. */
const showTools: SurfaceStep = {
  click: '[data-slot="viewer-controls-toggle"] button[aria-expanded="false"]',
  ifPresent: true,
};
const sectionView = `${line} button[aria-label="Section view"]`;
const measure = `${line} button[aria-label="Measure"]`;
const viewerSettings = `${line} button[aria-label="Viewer settings"]`;

/** The line's controls row (the view menus and build status lead it in their own group, which WP8 does not draw). */
const toolRow = `${line} > div:last-child`;
/** The tools of the line: buttons that are direct children of its controls row. */
const lineTool = `${toolRow} > button`;

/**
 * D12: Viewer settings' popover, whose last rows are now a separator and "Reset viewer settings", always rendered and
 * disabled at defaults, so the popover is taller by that row; its per-setting reset dots are gone. The popover casts
 * its shadow past its box (`outset`, as WP3's popovers).
 */
export const viewerSettingsChanges: readonly IntendedDesktopChange[] = [
  { id: 'D12', selector: '[data-radix-popper-content-wrapper]:has([data-slot="viewer-settings-reset"])', outset: 36 },
];

/** D1: the Viewer settings trigger while its popover is open keeps its hover fill and draws the open ring (WP2). */
const viewerSettingsOpen: readonly IntendedDesktopChange[] = [
  { id: 'D1', selector: '[data-slot="viewer-controls"] button[aria-label="Viewer settings"][aria-expanded="true"]' },
];

/** A state that presses `trigger` once it is there, and waits for `ready`. */
const pressed = (name: string, triggers: readonly string[], ready: string): SurfaceState => ({
  name,
  steps: [toggleOrLine, showTools, ...triggers.flatMap((trigger) => [{ waitFor: trigger }, { click: trigger }])],
  ready,
});

/** The project viewer's bar: at rest, with a tool active, with the Section and Measure rows open, with settings open. */
export const viewerSurface: MobileSurface = {
  id: 'viewer',
  status: 'migrated',
  seed: '/__e2e/chat-attachments',
  scope: toolRow,
  /* From md up the tools keep their desktop 28 px (Rule 10's touch tablet row): sizes and shapes under md only. */
  phoneOnlySizes: true,
  states: [
    { name: 'rest', steps: [toggleOrLine, showTools], ready: line },
    pressed('section-active', [sectionView], '[data-tool-bar="section"]'),
    // A phone has no Measure, so there the state holds the Section row alone.
    {
      name: 'section-and-measure-rows',
      steps: [
        toggleOrLine,
        showTools,
        { waitFor: sectionView },
        { click: sectionView },
        { click: measure, ifPresent: true },
      ],
      // A desktop bar waits for the Measure row; a phone's (in its dock) for the Section row.
      ready: '[data-tool-bar="measure"], [data-slot="viewer-controls-dock"] [data-tool-bar="section"]',
    },
    pressed('viewer-settings-open', [viewerSettings], '[data-radix-popper-content-wrapper], [role="dialog"]'),
  ],
  expectations: [
    {
      name: 'Viewer tool at phone width (T41, T42, T44)',
      selector: lineTool,
      at: 'phone',
      height: 36,
      width: 36,
      minCount: 4,
    },
    {
      name: 'Viewer tool on desktop (T41)',
      selector: `${lineTool}:not([data-tool])`,
      at: 'desktop',
      height: 28,
      width: 28,
      minCount: 2,
    },
  ],
  sweep: { selector: 'button', minSweep: 4 },
  /* The scene, and the render loop's FPS readout, which says when the shot was taken. */
  masks: ['canvas', 'output[aria-label="Render-loop submission FPS"]'],
  /* The page's composer bar is WP3's. */
  intendedDesktopChanges: [...viewerSettingsOpen, ...viewerSettingsChanges, ...composerBarChanges],
};
