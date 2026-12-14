import type { IntendedDesktopChange, MobileSurface, SurfaceState } from '#support/mobile-probe.js';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { composerBarChanges, composerPickerChanges, tabListSearchChanges } from './composer.ts';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { projectCardChanges, projectControlsChange } from './cards.ts';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { viewerSettingsChanges } from './viewer.ts';
// oxlint-disable-next-line no-restricted-imports -- The Node-only suites load this manifest without browser aliases.
import { panePickerSearchChanges, paneTriggerOpenChanges } from './panes.ts';

/*
 * Rule 8's desktop states (WP2): a trigger opened, with the pointer moved off it, on the pages the other manifests
 * describe at rest. The pixel diff shoots each at rest only (nothing is swept while a surface is open), and the probe
 * does not run them. Only the open trigger, and a row lit by the trigger inside it, may differ: D1 for a plain or
 * filled trigger (a right-clicked sidebar row draws the open ring too), D2 for a solid one. An expanded collapsible is no trigger, so its state must not differ at all.
 */

/** A trigger whose surface is open, as the `trigger-open` variant in `tokens.css` keys it. */
const openTrigger =
  ':is([aria-haspopup]:not([aria-haspopup="false"])[aria-expanded="true"], [role="combobox"][aria-expanded="true"], [data-context-menu-open]):not(input)';
const solid = ':is(.primary-action, .destructive-action)';

export const openTriggerChanges: readonly IntendedDesktopChange[] = [
  { id: 'D1', selector: `${openTrigger}:not(${solid})` },
  { id: 'D1', selector: `[data-slot="paneview-header"]:has(${openTrigger})` },
  /* A floating panel's hover-revealed header actions stay shown while a trigger in them is open (Rule 8), where the
     base build faded them out once the pointer and the focus moved into the portaled menu. */
  { id: 'D1', selector: `[data-slot="floating-panel-content-header-actions"]:has(${openTrigger})` },
  { id: 'D2', selector: `${openTrigger}${solid}` },
];

/** Nothing is swept: hovering or focusing another control would dismiss the open surface. */
const noSweep = { selector: ':not(*)', minSweep: 0 } as const;

/** A state that clicks a trigger and waits for the surface it opens. */
const opened = (
  name: string,
  trigger: string,
  ready = '[data-radix-popper-content-wrapper], [role="dialog"]',
): SurfaceState => ({
  name,
  steps: [{ waitFor: trigger }, { click: trigger }],
  ready,
});

/** A state that opens a workbench pane from the workbench's "Open workbench tab" menu, then a trigger inside it. */
const inPane = (name: string, pane: string, trigger: string): SurfaceState => ({
  name,
  steps: [
    { waitFor: '[aria-label="Open workbench tab"]' },
    { click: '[aria-label="Open workbench tab"]' },
    { click: `[role="menuitem"]:has-text("${pane}")` },
    { waitFor: trigger },
    { click: trigger },
  ],
  ready: '[data-radix-popper-content-wrapper], [role="dialog"]',
});

const sidebarRow = '[data-slot="sidebar"] [data-sidebar="menu-item"]:has(a[href*="chat-attachments-e2e"])';

/** Home, seeded with one project: the sidebar's menus and row, the composer's pickers and the project list's menus. */
export const openTriggersHomeSurface: MobileSurface = {
  id: 'open-triggers-home',
  status: 'legacy',
  seed: '/__e2e/chat-attachments',
  path: '/',
  scope: 'body',
  widths: { min: 1024 },
  states: [
    opened('sidebar-more', '[data-slot="sidebar"] [data-sidebar="menu-button"][aria-haspopup="menu"]'),
    opened('sidebar-account', '[data-slot="sidebar-footer"] [data-slot="dropdown-menu-trigger"]:not([aria-label])'),
    {
      name: 'sidebar-row-context-menu',
      steps: [{ waitFor: sidebarRow }, { click: `${sidebarRow} a`, button: 'right' }],
      ready: '[role="menu"]',
    },
    opened('composer-agent-picker', '[data-slot="sidebar-inset"] [data-slot="agent-trigger"]'),
    opened('composer-add', '[data-slot="sidebar-inset"] :is([aria-label="Add"], [aria-label="Add context"])'),
    /* D10: one Filter control replaces Sort and View mode; the base build opens its Sort menu in the same place. */
    opened('filter', '[data-slot="sidebar-inset"] :is([aria-label="Filter"], [aria-label="Sort"])'),
    opened('card-actions', '[data-slot="sidebar-inset"] [aria-label^="Actions for"]'),
    {
      name: 'sidebar-row-expanded',
      steps: [
        { waitFor: `${sidebarRow} button[aria-label^="Expand"]` },
        { click: `${sidebarRow} button[aria-label^="Expand"]` },
      ],
      ready: `${sidebarRow} button[aria-expanded="true"]`,
    },
  ],
  expectations: [],
  sweep: noSweep,
  masks: ['canvas'],
  /* The composer's bar and its open pickers (WP3); the project list's Filter control and its popover (D10); the
     project cards (D11; a card's open ⋯ is D1). */
  intendedDesktopChanges: [
    ...openTriggerChanges,
    ...composerBarChanges,
    ...composerPickerChanges,
    projectControlsChange,
    ...projectCardChanges,
    { id: 'D10', selector: '[data-radix-popper-content-wrapper]:has([data-picker="data-table-filter"])' },
  ],
};

/** The chat's menu names how long ago the chat was active, which ticks between the two builds' shots. */
const projectMasks = [
  'canvas',
  'output[aria-label="Render-loop submission FPS"]',
  '[role="menu"] dl > dd:first-of-type',
];

/** A seeded project: the chat's menus. */
export const openTriggersProjectSurface: MobileSurface = {
  id: 'open-triggers-project',
  status: 'legacy',
  seed: '/__e2e/chat-attachments',
  scope: 'body',
  widths: { min: 1024 },
  /* The chat's ⋯ is "Chat options" in the base build and "Options" in the branch (D20). */
  states: [
    opened('chat-options', ':is([aria-label="Options"], [aria-label="Chat options"])'),
    opened('open-file', '[aria-label="Open file"]'),
  ],
  expectations: [],
  sweep: noSweep,
  masks: projectMasks,
  /* The composer's bar and its open pickers (WP3); D20: the chat's Options menu gains New chat (WP7, OP53). */
  intendedDesktopChanges: [
    ...openTriggerChanges,
    ...composerBarChanges,
    ...composerPickerChanges,
    { id: 'D20', selector: '[data-radix-popper-content-wrapper]:has([role="menu"])', outset: 36 },
  ],
};

/**
 * A seeded project's workbench panes: their menus and popovers. At 1024px the seeded layout lays the panes under
 * their neighbours in both builds, so a click cannot reach them; they are shot at 1440px.
 */
export const openTriggersPanesSurface: MobileSurface = {
  id: 'open-triggers-panes',
  status: 'legacy',
  seed: '/__e2e/chat-attachments',
  scope: 'body',
  widths: { min: 1440 },
  states: [
    opened('open-workbench-tab', '[aria-label="Open workbench tab"]'),
    opened('pane-header-menu', '[aria-label="Compilation unit actions"]'),
    opened('parameter-groups', '[aria-label="Parameter groups"]'),
    opened('viewer-settings', '[aria-label="Viewer settings"]'),
    /* WP12a's pane triggers that the seeded layout does not show: the pane is opened from the workbench's + first. */
    inPane('console-level-filter', 'Console', '[aria-label="Filter by log level"]'),
    inPane('console-settings', 'Console', '[aria-label="Console settings"]'),
    inPane('telemetry-trace-picker', 'Telemetry', '[aria-label^="Selected trace"]'),
    inPane('telemetry-span-filter', 'Telemetry', '[aria-label="Filter spans"]'),
    {
      name: 'history-branch-chip',
      steps: [
        { waitFor: '[aria-label^="Open History"]' },
        { click: '[aria-label^="Open History"]' },
        { waitFor: '[aria-label^="Branch: "]' },
        { click: '[aria-label^="Branch: "]' },
      ],
      ready: '[data-radix-popper-content-wrapper], [role="dialog"]',
    },
  ],
  expectations: [],
  sweep: noSweep,
  /* The console's log lines and History's revision rows name the time each was written, and Telemetry's metrics,
     render pipeline bars and span durations measure the run, all of which differ between the two builds' runs. Only
     those values are masked where an element holds them alone: the pipeline's heading and frame and the pane chrome
     stay compared. A History version row's time is part of its composed description line, so the row is masked. */
  masks: [
    ...projectMasks,
    '[class~="group/log"] > span > span.shrink-0:first-child',
    '[aria-label*=" · "]',
    '[data-slot="telemetry-unit-content"] :is(dd, .tabular-nums)',
    /* A compilation unit's latest trace duration beside its name. */
    'span.shrink-0.font-mono.text-xs.text-muted-foreground',
    'section[aria-label="Render pipeline"] :is(span.absolute, .font-mono)',
  ],
  /* D24: a switch row's description in a menu (Viewer settings) drops its 80% opacity (WP5, for WP12b). D13: the
   * Parameters entry menu loses its Quick export submenu (WP7, OP31); its Close renderer row names it. */
  intendedDesktopChanges: [
    ...openTriggerChanges,
    {
      id: 'D13',
      selector: '[data-radix-popper-content-wrapper]:has([data-slot="dropdown-menu-item"][data-variant="destructive"])',
      outset: 36,
    },
    { id: 'D24', selector: '[data-radix-popper-content-wrapper] span[id$="-description"]' },
    /* D12: Viewer settings' one reset row at the end of its popover (WP8). */
    ...viewerSettingsChanges,
    ...composerBarChanges,
    ...tabListSearchChanges,
    /* D25: the parameter group picker's search shows only above 8 entries (WP12a, OP91). */
    ...panePickerSearchChanges,
    /* D1 per pane trigger WP12a migrated. */
    ...paneTriggerOpenChanges,
  ],
};

/** The Settings dialog's General page: its theme and accent pickers. */
export const openTriggersSettingsSurface: MobileSurface = {
  id: 'open-triggers-settings',
  status: 'legacy',
  path: '/?settings=general',
  scope: 'body',
  widths: { min: 1024 },
  states: [
    /* The pickers are `FieldTrigger`s, which keep their own slot over the opener's. */
    opened(
      'theme',
      '[role="dialog"] :is([data-slot="popover-trigger"], [data-slot="field-trigger"])',
      '[data-radix-popper-content-wrapper]',
    ),
    opened(
      'accent',
      '[role="dialog"] :is([data-slot="popover-trigger"], [data-slot="field-trigger"]):has-text("Hue")',
      '[data-radix-popper-content-wrapper]',
    ),
  ],
  expectations: [],
  sweep: noSweep,
  intendedDesktopChanges: openTriggerChanges,
};
